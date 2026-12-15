import { EmbedBuilder, type MessageCreateOptions } from 'discord.js';
import type { Content } from './content.ts';
import type { Group, Meeting, Store } from './db.ts';
import { BOOTCAMP_DAYS, dueDay, dueReminder } from './time.ts';

type Dependencies = {
  store: Store;
  content: Content;
  timezone: string;
  dailyPostTime: string;
  post: (channelId: string, message: MessageCreateOptions) => Promise<void>;
  alert: (message: string) => Promise<void>;
};

export const meetingMessage = (
  group: Group,
  meeting: Pick<Meeting, 'title' | 'location' | 'starts_at'>,
  heading: string,
): MessageCreateOptions => {
  const seconds = Math.floor(meeting.starts_at / 1000);
  return {
    content: `<@&${group.role_id}>`,
    allowedMentions: { roles: [group.role_id] },
    embeds: [
      new EmbedBuilder()
        .setTitle(`${heading}: ${meeting.title}`)
        .setDescription(`<t:${seconds}:F> (<t:${seconds}:R>)\n**Where:** ${meeting.location}`),
    ],
  };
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
    const day = dueDay(group.start_date, now, timezone, dailyPostTime);
    if (day === undefined || day <= group.last_day_posted) return;
    const problem = content.reminderProblem();
    if (problem) throw new Error(`the daily reminder was not posted because ${problem}`);
    await post(group.channel_id, {
      content: `<@&${group.role_id}>`,
      allowedMentions: { roles: [group.role_id] },
      embeds: [
        new EmbedBuilder()
          .setTitle(`Day ${day} of ${BOOTCAMP_DAYS}`)
          .setDescription(content.reminder({ day: String(day), group: group.name })),
      ],
    });
    store.setLastDayPosted(group.id, day);
  };

  const postReminder = async (group: Group, meeting: Meeting, now: number) => {
    const offset = dueReminder(meeting.starts_at, now, meeting.handled_offset);
    if (offset === undefined) return;
    await post(group.channel_id, meetingMessage(group, meeting, 'Reminder'));
    store.setHandledOffset(meeting.id, offset);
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
        for (const group of store.groups()) {
          for (const meeting of meetings.filter(({ group_id }) => group_id === group.id)) {
            await guarded(group, () => postReminder(group, meeting, now));
          }
          await guarded(group, () => postDay(group, now));
        }
      } finally {
        running = false;
      }
    },
  };
};
