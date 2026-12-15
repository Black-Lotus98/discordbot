import { EmbedBuilder, type MessageCreateOptions } from 'discord.js';
import { formatText, type Content } from './content.ts';
import type { Group, Meeting, Reminder, Store } from './db.ts';
import { BOOTCAMP_DAYS, dueDay, dueReminder, localStamp } from './time.ts';

const MAX_REMINDER_DELAY = 24 * 60 * 60_000;

type Dependencies = {
  store: Store;
  content: Content;
  timezone: string;
  dailyPostTime: string;
  post: (channelId: string, message: MessageCreateOptions) => Promise<void>;
  alert: (message: string) => Promise<void>;
};

const groupMessage = (group: Group, title: string, description: string): MessageCreateOptions => ({
  content: `<@&${group.role_id}>`,
  allowedMentions: { roles: [group.role_id] },
  embeds: [new EmbedBuilder().setTitle(title).setDescription(description)],
});

export const reminderMessage = (group: Group, message: string) =>
  groupMessage(group, 'Reminder', formatText(message));

export const meetingMessage = (
  group: Group,
  meeting: Pick<Meeting, 'title' | 'location' | 'starts_at'>,
  heading: string,
): MessageCreateOptions => {
  const seconds = Math.floor(meeting.starts_at / 1000);
  return groupMessage(
    group,
    `${heading}: ${meeting.title}`,
    `<t:${seconds}:F> (<t:${seconds}:R>)\n**Where:** ${meeting.location}`,
  );
};

export const createScheduler = (dependencies: Dependencies) => {
  const { store, content, timezone, dailyPostTime, post, alert } = dependencies;
  const alerted = new Set<string>();
  let running = false;

  const alertOnce = async (message: string) => {
    if (alerted.has(message)) return;
    alerted.add(message);
    await alert(message);
  };

  const postDay = async (group: Group, now: number) => {
    if (group.paused) return;
    const day = dueDay(group.start_date, now, timezone, dailyPostTime);
    if (day === undefined || day <= group.last_day_posted) return;
    const problem = content.reminderProblem();
    if (problem) throw new Error(`the daily reminder was not posted because ${problem}`);
    const text = content.reminder({ day: String(day), group: group.name });
    await post(group.channel_id, groupMessage(group, `Day ${day} of ${BOOTCAMP_DAYS}`, text));
    store.setLastDayPosted(group.id, day);
  };

  const postMeetingReminder = async (group: Group, meeting: Meeting, now: number) => {
    const offset = dueReminder(meeting.starts_at, now, meeting.handled_offset);
    if (offset === undefined) return;
    await post(group.channel_id, meetingMessage(group, meeting, 'Reminder'));
    store.setHandledOffset(meeting.id, offset);
  };

  const postScheduledReminder = async (group: Group, reminder: Reminder, now: number) => {
    if (now - reminder.send_at < MAX_REMINDER_DELAY) {
      await post(group.channel_id, reminderMessage(group, reminder.message));
      store.deleteReminder(reminder.id);
      return;
    }
    store.deleteReminder(reminder.id);
    await alert(
      `A reminder for **${group.name}** was not sent because it was over 24 hours late. It was due ${localStamp(reminder.send_at, timezone)}: ${reminder.message}`,
    );
  };

  const guarded = async (group: Group, work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await alertOnce(`Problem posting in **${group.name}**: ${reason}`);
    }
  };

  return {
    tick: async (now: number) => {
      if (running) return;
      running = true;
      try {
        const meetings = store.upcomingMeetings(now);
        const reminders = store.reminders().filter(({ send_at }) => send_at <= now);
        for (const group of store.groups()) {
          for (const meeting of meetings.filter(({ group_id }) => group_id === group.id)) {
            await guarded(group, () => postMeetingReminder(group, meeting, now));
          }
          for (const reminder of reminders.filter(({ group_id }) => group_id === group.id)) {
            await guarded(group, () => postScheduledReminder(group, reminder, now));
          }
          await guarded(group, () => postDay(group, now));
        }
      } finally {
        running = false;
      }
    },
  };
};
