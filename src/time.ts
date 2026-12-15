import { UserError } from './errors.ts';

export const BOOTCAMP_DAYS = 21;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
export const REMINDER_OFFSETS = [15 * MINUTE, DAY];

export const localStamp = (epoch: number, timezone: string): string =>
  new Intl.DateTimeFormat('sv-SE', {
    timeZone: timezone,
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(epoch);

export const parseDate = (value: string): string => {
  const epoch = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00Z`) : NaN;
  if (Number.isNaN(epoch) || new Date(epoch).toISOString().slice(0, 10) !== value) {
    throw new UserError('Use a real date in the form YYYY-MM-DD, for example 2027-01-15.');
  }
  return value;
};

export const parseStartDate = (value: string, now: number, timezone: string): string => {
  const date = parseDate(value);
  if (date < localStamp(now, timezone).slice(0, 10)) {
    throw new UserError('The start date cannot be in the past.');
  }
  return date;
};

export const parseMeetingTime = (value: string, now: number, timezone: string): number => {
  const match = /^(\S+) (([01]\d|2[0-3]):[0-5]\d)$/.exec(value.trim());
  if (!match) throw new UserError('Use the form YYYY-MM-DD HH:MM, for example 2027-01-15 18:30.');
  const stamp = `${parseDate(match[1])} ${match[2]}`;
  const asUtc = (text: string) => Date.parse(`${text.replace(' ', 'T')}Z`);
  const wanted = asUtc(stamp);
  const offsetAt = (epoch: number) => asUtc(localStamp(epoch, timezone)) - epoch;
  const guess = wanted - offsetAt(wanted);
  const epoch = wanted - offsetAt(guess);
  if (localStamp(epoch, timezone) !== stamp) {
    throw new UserError('That time is skipped by a clock change. Pick another time.');
  }
  if (epoch <= now) throw new UserError('The meeting time must be in the future.');
  return epoch;
};

export const dueDay = (
  startDate: string,
  now: number,
  timezone: string,
  postTime: string,
): number | undefined => {
  const [date, time] = localStamp(now, timezone).split(' ');
  const day = (Date.parse(`${date}T00:00Z`) - Date.parse(`${startDate}T00:00Z`)) / DAY + 1;
  return time >= postTime && day >= 1 && day <= BOOTCAMP_DAYS ? day : undefined;
};

export const dueReminder = (
  startsAt: number,
  now: number,
  handledOffset: number,
): number | undefined =>
  startsAt <= now
    ? undefined
    : REMINDER_OFFSETS.find((offset) => startsAt - now <= offset && offset < handledOffset);
