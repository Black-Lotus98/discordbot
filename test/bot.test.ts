import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  ChannelType,
  DiscordAPIError,
  type ChatInputCommandInteraction,
  type GuildMember,
  type MessageCreateOptions,
} from 'discord.js';
import { commandDefinitions, createCommands } from '../src/commands.ts';
import { openContent } from '../src/content.ts';
import { openStore } from '../src/db.ts';
import { UserError } from '../src/errors.ts';
import { createOnboarding } from '../src/onboarding.ts';
import { createScheduler } from '../src/scheduler.ts';
import { dueDay, dueReminder, parseFutureTime, parseStartDate } from '../src/time.ts';

const HOUR = 3_600_000;
const at = (text: string) => Date.parse(text);

const setup = () => {
  const root = mkdtempSync(join(tmpdir(), 'bootcamp-'));
  mkdirSync(join(root, 'documents'));
  writeFileSync(join(root, 'welcome.md'), 'Hi {name}, {group} starts {startDate}');
  writeFileSync(join(root, 'documents', 'guide.pdf'), 'pdf');
  writeFileSync(join(root, 'daily-reminder.md'), 'Do day {day}');
  const store = openStore(':memory:');
  store.addGroup({
    name: 'Alpha',
    role_id: 'role-a',
    channel_id: 'channel-a',
    voice_channel_id: 'voice-a',
    invite_url: 'https://discord.gg/a',
    start_date: '2027-01-10',
  });
  const posts: MessageCreateOptions[] = [];
  const alerts: string[] = [];
  const content = openContent(root);
  const alert = async (message: string) => void alerts.push(message);
  const scheduler = createScheduler({
    store,
    content,
    alert,
    timezone: 'Europe/London',
    dailyPostTime: '10:00',
    post: async (_, message) => void posts.push(message),
  });
  return { root, store, content, posts, alerts, scheduler, onboarding: createOnboarding({ store, content, alert }) };
};

const fakeMember = (roles: string[], sent: unknown[], fail = false) =>
  ({
    id: 'user-1',
    displayName: 'Sam',
    user: { bot: false },
    roles: { cache: new Set(roles) },
    send: async (message: unknown) => {
      if (fail) throw new Error('closed');
      sent.push(message);
    },
  }) as unknown as GuildMember;

test('a day is due from the post time until the bootcamp ends', () => {
  const due = (now: string) => dueDay('2027-01-10', at(now), 'Asia/Amman', '10:00');
  assert.equal(due('2027-01-09T12:00Z'), undefined);
  assert.equal(due('2027-01-10T06:59Z'), undefined);
  assert.equal(due('2027-01-10T07:00Z'), 1);
  assert.equal(due('2027-01-30T07:00Z'), 21);
  assert.equal(due('2027-01-31T07:00Z'), undefined);
});

test('dates and meeting times are read in the configured timezone', () => {
  const now = at('2027-01-01T00:00Z');
  assert.equal(parseFutureTime('2027-07-01 18:30', now, 'Europe/London'), at('2027-07-01T17:30Z'));
  assert.equal(parseFutureTime('2027-01-15 18:30', now, 'America/New_York'), at('2027-01-15T23:30Z'));
  assert.throws(() => parseFutureTime('2027-03-28 01:30', now, 'Europe/London'), /clock change/);
  assert.throws(() => parseStartDate('2027-02-30', now, 'Europe/London'), /real date/);
  assert.throws(() => parseStartDate('2026-12-31', now, 'Europe/London'), /past/);
});

test('each reminder is due once', () => {
  const start = at('2027-01-15T18:00Z');
  const fresh = Number.MAX_SAFE_INTEGER;
  assert.equal(dueReminder(start, start - 25 * HOUR, fresh), undefined);
  assert.equal(dueReminder(start, start - 23 * HOUR, fresh), 24 * HOUR);
  assert.equal(dueReminder(start, start - 23 * HOUR, 24 * HOUR), undefined);
  assert.equal(dueReminder(start, start - HOUR / 6, 24 * HOUR), HOUR / 4);
  assert.equal(dueReminder(start, start, 24 * HOUR), undefined);
});

test('after downtime only the current day is posted, once', async () => {
  const { scheduler, posts, store } = setup();
  await scheduler.tick(at('2027-01-12T11:00Z'));
  await scheduler.tick(at('2027-01-12T11:01Z'));
  assert.equal(posts.length, 1);
  assert.match(JSON.stringify(posts[0].embeds), /Day 3 of 21.*Do day 3/);
  assert.equal(store.groups()[0].last_day_posted, 3);
});

test('a missing reminder text alerts staff once and posts when fixed', async () => {
  const { root, scheduler, posts, alerts } = setup();
  const file = join(root, 'daily-reminder.md');
  rmSync(file);
  await scheduler.tick(at('2027-01-10T10:00Z'));
  await scheduler.tick(at('2027-01-10T10:01Z'));
  assert.equal(posts.length, 0);
  assert.equal(alerts.length, 1);
  writeFileSync(file, 'Do day {day}');
  await scheduler.tick(at('2027-01-10T10:02Z'));
  assert.equal(posts.length, 1);
});

test('documents go once to group members only', async () => {
  const { onboarding } = setup();
  const sent: unknown[] = [];
  await onboarding.onboard(fakeMember(['other'], sent));
  assert.equal(sent.length, 0);
  const member = fakeMember(['role-a'], sent);
  await Promise.all([onboarding.onboard(member), onboarding.onboard(member)]);
  assert.equal(sent.length, 2);
  assert.equal(sent[0], 'Hi Sam, Alpha starts 2027-01-10');
});

test('a failed DM alerts staff and can be resent', async () => {
  const { onboarding, alerts, store } = setup();
  const sent: unknown[] = [];
  await onboarding.onboard(fakeMember(['role-a'], sent, true));
  assert.equal(alerts.length, 1);
  assert.deepEqual({ ...store.deliveryCounts(1) }, { sent: 0, failed: 1 });
  assert.equal(await onboarding.deliver(fakeMember(['role-a'], sent), store.groups()[0]), true);
  assert.deepEqual({ ...store.deliveryCounts(1) }, { sent: 1, failed: 0 });
});

test('only Arabic lines get right-to-left markers, after any Markdown prefix', () => {
  const { root, content } = setup();
  writeFileSync(join(root, 'welcome.md'), 'Hi {name}\r\n\r\n# مرحباً {name}\n- **القناة:** {channel}');
  assert.equal(
    content.welcome({ name: 'Sam', channel: '<#1>' }),
    'Hi Sam\n\n# \u200F\u2067مرحباً \u2068Sam\u2069\u2069\n- \u200F\u2067**القناة:** \u2068<#1>\u2069\u2069',
  );
});

test('command definitions are valid', () => {
  assert.deepEqual(
    commandDefinitions.map((command) => command.toJSON().name),
    ['group', 'meeting', 'reminder', 'documents'],
  );
});

const config = {
  token: '',
  guildId: 'guild',
  staffChannelId: 'alerts',
  staffRoleId: 'staff',
  timezone: 'Asia/Amman',
  dailyPostTime: '10:00',
};

const runGroupCreate = async (inviteFails: boolean) => {
  const { store, content, onboarding } = setup();
  const channels: { type: ChannelType; permissionOverwrites: unknown }[] = [];
  const deleted: string[] = [];
  let reply = '';
  const item = (id: string) => ({
    id,
    toString: () => `<#${id}>`,
    delete: async () => void deleted.push(id),
  });
  const guild = {
    client: { user: { id: 'bot' } },
    roles: { everyone: { id: 'everyone' }, create: async () => item('role') },
    channels: {
      create: async (options: (typeof channels)[number]) => {
        channels.push(options);
        return item(options.type === ChannelType.GuildVoice ? 'voice' : 'text');
      },
    },
    invites: {
      create: async () => {
        if (inviteFails) throw new UserError('no invite');
        return { url: 'https://discord.gg/b' };
      },
    },
  };
  await createCommands({ config, store, content, onboarding, post: async () => {} }).run({
    commandName: 'group',
    guild,
    inCachedGuild: () => true,
    deferReply: async () => {},
    editReply: async (text: string) => void (reply = text),
    options: {
      getSubcommand: () => 'create',
      getString: (option: string) => (option === 'name' ? 'Beta' : '2099-01-10'),
    },
  } as unknown as ChatInputCommandInteraction);
  return { store, channels, deleted, reply };
};

test('creating a group makes private text and voice channels', async () => {
  const { store, channels, deleted, reply } = await runGroupCreate(false);
  assert.deepEqual(
    channels.map(({ type }) => type),
    [ChannelType.GuildText, ChannelType.GuildVoice],
  );
  assert.deepEqual(channels[0].permissionOverwrites, channels[1].permissionOverwrites);
  assert.equal(store.groupByName('Beta')?.channel_id, 'text');
  assert.equal(store.groupByName('Beta')?.voice_channel_id, 'voice');
  assert.match(reply, /<#text>.*<#voice>/);
  assert.deepEqual(deleted, []);
});

test('a failed group creation removes everything it made', async () => {
  const { store, deleted, reply } = await runGroupCreate(true);
  assert.deepEqual(deleted, ['voice', 'text', 'role']);
  assert.equal(store.groupByName('Beta'), undefined);
  assert.match(reply, /Not done/);
});

const runGroupDelete = async ({ confirm = 'Alpha', channelId = 'general', errorCode = 0 }) => {
  const { store, content, onboarding } = setup();
  store.claimDelivery(1, 'user-1');
  store.addMeeting({
    group_id: 1,
    title: 'Call',
    location: 'Voice',
    starts_at: at('2099-01-10T10:00Z'),
    handled_offset: 0,
  });
  const deleted: string[] = [];
  let reply = '';
  const remove = async (id: string) => {
    if (errorCode && id === 'voice-a') {
      throw new DiscordAPIError({ code: errorCode, message: 'failed' }, errorCode, 400, 'DELETE', '', {
        body: undefined,
        files: undefined,
      });
    }
    deleted.push(id);
  };
  await createCommands({ config, store, content, onboarding, post: async () => {} }).run({
    commandName: 'group',
    channelId,
    guild: { channels: { delete: remove }, roles: { delete: remove } },
    inCachedGuild: () => true,
    deferReply: async () => {},
    editReply: async (text: string) => void (reply = text),
    options: {
      getSubcommand: () => 'delete',
      getString: (option: string) => (option === 'group' ? 'Alpha' : confirm),
    },
  } as unknown as ChatInputCommandInteraction);
  return { store, deleted, reply };
};

test('deleting a group removes its channels, role and records', async () => {
  const { store, deleted, reply } = await runGroupDelete({});
  assert.deepEqual(deleted, ['voice-a', 'channel-a', 'role-a']);
  assert.equal(store.groups().length, 0);
  assert.equal(store.upcomingMeetings(0).length, 0);
  assert.equal(store.claimDelivery(1, 'user-1'), true);
  assert.match(reply, /^Deleted/);
});

test('a group is not deleted without confirmation or from its own channel', async () => {
  for (const options of [{ confirm: 'alpha' }, { channelId: 'channel-a' }]) {
    const { store, deleted, reply } = await runGroupDelete(options);
    assert.deepEqual(deleted, []);
    assert.equal(store.groups().length, 1);
    assert.match(reply, /Nothing was deleted/);
  }
});

test('group deletion skips missing channels but stops on other errors', async () => {
  const missing = await runGroupDelete({ errorCode: 10003 });
  assert.deepEqual(missing.deleted, ['channel-a', 'role-a']);
  assert.equal(missing.store.groups().length, 0);
  const forbidden = await runGroupDelete({ errorCode: 50013 });
  assert.deepEqual(forbidden.deleted, []);
  assert.equal(forbidden.store.groups().length, 1);
});

test('a database from before voice channels were recorded still opens', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'bootcamp-')), 'old.db');
  const old = new DatabaseSync(path);
  old.exec(`
    CREATE TABLE groups (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      role_id TEXT NOT NULL, channel_id TEXT NOT NULL, invite_url TEXT NOT NULL,
      start_date TEXT NOT NULL, last_day_posted INTEGER NOT NULL DEFAULT 0);
    INSERT INTO groups VALUES (1, 'Old', 'r', 'c', 'u', '2027-01-10', 4);
  `);
  old.close();
  openStore(path).close();
  const [group] = openStore(path).groups();
  assert.equal(group.voice_channel_id, null);
  assert.equal(group.last_day_posted, 4);
  assert.equal(group.paused, 0);
});

const runReminder = async (
  context: ReturnType<typeof setup>,
  subcommand: string,
  values: Record<string, string | number>,
) => {
  let reply = '';
  await createCommands({
    ...context,
    config,
    post: async (_, message) => void context.posts.push(message),
  }).run({
    commandName: 'reminder',
    guild: {},
    inCachedGuild: () => true,
    deferReply: async () => {},
    editReply: async (text: string) => void (reply = text),
    options: {
      getSubcommand: () => subcommand,
      getString: (option: string) => values[option],
      getInteger: (option: string) => values[option],
    },
  } as unknown as ChatInputCommandInteraction);
  return reply;
};

test('a reminder can be sent now with right-to-left markers', async () => {
  const context = setup();
  await runReminder(context, 'send', { group: 'Alpha', message: 'تذكير' });
  assert.equal(context.posts[0].content, '<@&role-a>');
  assert.match(JSON.stringify(context.posts[0].embeds), /\u200F\u2067تذكير\u2069/);
});

test('a reminder can be scheduled, listed and cancelled', async () => {
  const context = setup();
  const values = { group: 'Alpha', message: 'Bring notes', time: '2099-01-10 18:00' };
  assert.match(await runReminder(context, 'schedule', values), /^Scheduled/);
  assert.equal(context.store.reminders()[0].send_at, at('2099-01-10T15:00Z'));
  assert.match(await runReminder(context, 'list', {}), /2099-01-10 18:00 \*\*Alpha\*\*: Bring notes/);
  assert.match(await runReminder(context, 'cancel', { reminder: 1 }), /^Cancelled/);
  assert.equal(context.store.reminders().length, 0);
  assert.match(await runReminder(context, 'cancel', { reminder: 1 }), /Not done/);
  assert.match(
    await runReminder(context, 'schedule', { ...values, time: '2020-01-10 18:00' }),
    /future/,
  );
});

test('a scheduled reminder is sent once, or reported when over a day late', async () => {
  const { store, scheduler, posts, alerts } = setup();
  const sendAt = at('2027-01-05T10:00Z');
  store.addReminder({ group_id: 1, message: 'Bring notes', send_at: sendAt });
  await scheduler.tick(sendAt - 1);
  assert.equal(posts.length, 0);
  await scheduler.tick(sendAt + 23 * HOUR);
  await scheduler.tick(sendAt + 23 * HOUR + 1);
  assert.equal(posts.length, 1);
  store.addReminder({ group_id: 1, message: 'Too late', send_at: sendAt });
  await scheduler.tick(sendAt + 24 * HOUR);
  assert.equal(posts.length, 1);
  assert.match(alerts[0], /Too late/);
  assert.equal(store.reminders().length, 0);
});

test('pausing stops daily reminders and resuming continues from the current day', async () => {
  const context = setup();
  await runReminder(context, 'pause', { group: 'Alpha' });
  await context.scheduler.tick(at('2027-01-12T11:00Z'));
  assert.equal(context.posts.length, 0);
  assert.match(await runReminder(context, 'list', {}), /paused/);
  await runReminder(context, 'resume', { group: 'Alpha' });
  await context.scheduler.tick(at('2027-01-14T11:00Z'));
  assert.equal(context.posts.length, 1);
  assert.match(JSON.stringify(context.posts[0].embeds), /Day 5 of 21/);
});
