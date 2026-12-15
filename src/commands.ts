import {
  ChannelType,
  DiscordAPIError,
  MessageFlags,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  SlashCommandBuilder,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
  type Guild,
  type MessageCreateOptions,
  type SlashCommandStringOption,
} from 'discord.js';
import type { Config } from './config.ts';
import type { Content } from './content.ts';
import type { Store } from './db.ts';
import { UserError } from './errors.ts';
import type { Onboarding } from './onboarding.ts';
import { meetingMessage, reminderMessage } from './scheduler.ts';
import {
  BOOTCAMP_DAYS,
  dueReminder,
  localStamp,
  parseFutureTime,
  parseStartDate,
} from './time.ts';

type Dependencies = {
  config: Config;
  store: Store;
  content: Content;
  onboarding: Onboarding;
  post: (channelId: string, message: MessageCreateOptions) => Promise<void>;
};

const MAX_REPLY_LENGTH = 2000;

const ignoreMissing = (error: unknown) => {
  const missing =
    error instanceof DiscordAPIError &&
    (error.code === RESTJSONErrorCodes.UnknownChannel ||
      error.code === RESTJSONErrorCodes.UnknownRole);
  if (!missing) throw error;
};

const groupOption = (option: SlashCommandStringOption) =>
  option.setName('group').setDescription('Bootcamp group').setRequired(true).setAutocomplete(true);

const messageOption = (option: SlashCommandStringOption) =>
  option.setName('message').setDescription('Reminder text').setRequired(true).setMaxLength(1500);

const timeOption = (option: SlashCommandStringOption) =>
  option.setName('time').setDescription('As YYYY-MM-DD HH:MM').setRequired(true);

const shorten = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length - 1)}…` : text;

const dateOption = (option: SlashCommandStringOption) =>
  option.setName('date').setDescription('Day 1, as YYYY-MM-DD').setRequired(true);

export const commandDefinitions = [
  new SlashCommandBuilder()
    .setName('group')
    .setDescription('Manage bootcamp groups')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((command) =>
      command
        .setName('create')
        .setDescription('Create a group with its role, private text and voice channels, and invite link')
        .addStringOption((option) =>
          option.setName('name').setDescription('Group name').setRequired(true).setMaxLength(80),
        )
        .addStringOption(dateOption),
    )
    .addSubcommand((command) =>
      command.setName('list').setDescription('Show groups, progress and invite links'),
    )
    .addSubcommand((command) =>
      command
        .setName('start-date')
        .setDescription('Change the start date of a group that has not started')
        .addStringOption(groupOption)
        .addStringOption(dateOption),
    )
    .addSubcommand((command) =>
      command
        .setName('delete')
        .setDescription('Permanently delete a group, its channels, messages and role')
        .addStringOption(groupOption)
        .addStringOption((option) =>
          option
            .setName('confirm')
            .setDescription('Type the group name again to confirm')
            .setRequired(true),
        ),
    ),
  new SlashCommandBuilder()
    .setName('meeting')
    .setDescription('Manage group meetings')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((command) =>
      command
        .setName('create')
        .setDescription('Announce a meeting and schedule its reminders')
        .addStringOption(groupOption)
        .addStringOption((option) =>
          option.setName('title').setDescription('Topic').setRequired(true).setMaxLength(200),
        )
        .addStringOption(timeOption)
        .addStringOption((option) =>
          option
            .setName('where')
            .setDescription('Meeting link or voice channel')
            .setRequired(true)
            .setMaxLength(500),
        ),
    )
    .addSubcommand((command) =>
      command
        .setName('cancel')
        .setDescription('Cancel a meeting and tell the group')
        .addIntegerOption((option) =>
          option
            .setName('meeting')
            .setDescription('Upcoming meeting')
            .setRequired(true)
            .setAutocomplete(true),
        ),
    ),
  new SlashCommandBuilder()
    .setName('reminder')
    .setDescription('Manage group reminders')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((command) =>
      command
        .setName('send')
        .setDescription('Post a reminder to a group now')
        .addStringOption(groupOption)
        .addStringOption(messageOption),
    )
    .addSubcommand((command) =>
      command
        .setName('schedule')
        .setDescription('Post a reminder to a group once, at a set time')
        .addStringOption(groupOption)
        .addStringOption(timeOption)
        .addStringOption(messageOption),
    )
    .addSubcommand((command) =>
      command.setName('list').setDescription('Show scheduled reminders and paused groups'),
    )
    .addSubcommand((command) =>
      command
        .setName('cancel')
        .setDescription('Cancel a scheduled reminder')
        .addIntegerOption((option) =>
          option
            .setName('reminder')
            .setDescription('Scheduled reminder')
            .setRequired(true)
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((command) =>
      command
        .setName('pause')
        .setDescription("Stop a group's daily reminder")
        .addStringOption(groupOption),
    )
    .addSubcommand((command) =>
      command
        .setName('resume')
        .setDescription("Restart a group's daily reminder")
        .addStringOption(groupOption),
    ),
  new SlashCommandBuilder()
    .setName('documents')
    .setDescription('Manage starter documents')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((command) =>
      command
        .setName('resend')
        .setDescription('Send the welcome message and documents to a creator again')
        .addUserOption((option) =>
          option.setName('creator').setDescription('Creator').setRequired(true),
        ),
    ),
];

export const createCommands = ({ config, store, content, onboarding, post }: Dependencies) => {
  const findGroup = (name: string) => {
    const group = store.groupByName(name);
    if (!group) throw new UserError(`There is no group called "${name}".`);
    return group;
  };

  const createGroup = async (guild: Guild, name: string, date: string) => {
    if (store.groupByName(name)) throw new UserError(`A group called "${name}" already exists.`);
    const startDate = parseStartDate(date, Date.now(), config.timezone);
    const created: { delete: () => Promise<unknown> }[] = [];
    try {
      const role = await guild.roles.create({ name, permissions: [] });
      created.unshift(role);
      const permissionOverwrites = [
        { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
        ...[role.id, config.staffRoleId, guild.client.user.id].map((id) => ({
          id,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.EmbedLinks,
            PermissionFlagsBits.ReadMessageHistory,
          ],
        })),
      ];
      const channel = await guild.channels.create({
        name,
        type: ChannelType.GuildText,
        permissionOverwrites,
      });
      created.unshift(channel);
      const voiceChannel = await guild.channels.create({
        name,
        type: ChannelType.GuildVoice,
        permissionOverwrites,
      });
      created.unshift(voiceChannel);
      const invite = await guild.invites.create(channel, {
        maxAge: 0,
        maxUses: 0,
        unique: true,
        roles: [role],
      });
      store.addGroup({
        name,
        role_id: role.id,
        channel_id: channel.id,
        voice_channel_id: voiceChannel.id,
        invite_url: invite.url,
        start_date: startDate,
      });
      return { channel, voiceChannel, invite, startDate };
    } catch (error) {
      for (const item of created) await item.delete().catch(console.error);
      throw error;
    }
  };

  const handlers: Record<
    string,
    (interaction: ChatInputCommandInteraction, guild: Guild) => Promise<string>
  > = {
    'group create': async ({ options }, guild) => {
      const name = options.getString('name', true).trim();
      const { channel, voiceChannel, invite, startDate } = await createGroup(
        guild,
        name,
        options.getString('date', true),
      );
      const problems = content.problems();
      const warning = problems.length
        ? `\n\n**Fix before sharing the link:**\n${problems.map((problem) => `- ${problem}`).join('\n')}`
        : '';
      return `Created ${channel} and the voice channel ${voiceChannel} for **${name}**. Day 1 is ${startDate} at ${config.dailyPostTime} (${config.timezone}).\nInvite link: ${invite.url}${warning}`;
    },
    'group list': async () =>
      store
        .groups()
        .map((group) => {
          const { sent, failed } = store.deliveryCounts(group.id);
          return `**${group.name}** <#${group.channel_id}>: starts ${group.start_date}, day ${group.last_day_posted}/${BOOTCAMP_DAYS} posted, documents sent to ${sent}, failed for ${failed}${group.paused ? ', daily reminder paused' : ''}\n${group.invite_url}`;
        })
        .join('\n\n') || 'No groups yet. Create one with `/group create`.',
    'group start-date': async ({ options }) => {
      const group = findGroup(options.getString('group', true));
      if (group.last_day_posted > 0) throw new UserError(`**${group.name}** has already started.`);
      const date = parseStartDate(options.getString('date', true), Date.now(), config.timezone);
      store.setStartDate(group.id, date);
      return `**${group.name}** now starts on ${date}.`;
    },
    'group delete': async ({ options, channelId }, guild) => {
      const group = findGroup(options.getString('group', true));
      if (options.getString('confirm', true).trim() !== group.name) {
        throw new UserError(`To confirm, type **${group.name}** exactly. Nothing was deleted.`);
      }
      const channelIds = [group.voice_channel_id, group.channel_id].filter((id) => id !== null);
      if (channelIds.includes(channelId)) {
        throw new UserError('Run this from a channel outside the group. Nothing was deleted.');
      }
      for (const id of channelIds) await guild.channels.delete(id).catch(ignoreMissing);
      await guild.roles.delete(group.role_id).catch(ignoreMissing);
      store.deleteGroup(group.id);
      const voiceNote = group.voice_channel_id
        ? ''
        : ' If it had a voice channel, delete that by hand.';
      return `Deleted **${group.name}**. Its creators are still in the server.${voiceNote}`;
    },
    'meeting create': async ({ options }) => {
      const group = findGroup(options.getString('group', true));
      const now = Date.now();
      const startsAt = parseFutureTime(options.getString('time', true), now, config.timezone);
      const meeting = {
        group_id: group.id,
        title: options.getString('title', true),
        location: options.getString('where', true),
        starts_at: startsAt,
        handled_offset:
          dueReminder(startsAt, now, Number.MAX_SAFE_INTEGER) ?? Number.MAX_SAFE_INTEGER,
      };
      await post(group.channel_id, meetingMessage(group, meeting, 'New meeting'));
      store.addMeeting(meeting);
      return `Announced in <#${group.channel_id}>. Reminders go out 24 hours and 15 minutes before.`;
    },
    'meeting cancel': async ({ options }) => {
      const id = options.getInteger('meeting', true);
      const meeting = store.upcomingMeetings(Date.now()).find((item) => item.id === id);
      const group = store.groups().find((item) => item.id === meeting?.group_id);
      if (!meeting || !group) throw new UserError('That meeting is not upcoming.');
      store.deleteMeeting(id);
      await post(group.channel_id, meetingMessage(group, meeting, 'Cancelled'));
      return `Cancelled **${meeting.title}** and told the group.`;
    },
    'reminder send': async ({ options }) => {
      const group = findGroup(options.getString('group', true));
      await post(group.channel_id, reminderMessage(group, options.getString('message', true)));
      return `Sent to <#${group.channel_id}>.`;
    },
    'reminder schedule': async ({ options }) => {
      const group = findGroup(options.getString('group', true));
      const sendAt = parseFutureTime(options.getString('time', true), Date.now(), config.timezone);
      store.addReminder({
        group_id: group.id,
        message: options.getString('message', true),
        send_at: sendAt,
      });
      return `Scheduled for **${group.name}** at ${localStamp(sendAt, config.timezone)} (${config.timezone}).`;
    },
    'reminder list': async () => {
      const groups = store.groups();
      const scheduled = store.reminders().map((reminder) => {
        const group = groups.find(({ id }) => id === reminder.group_id);
        return `${localStamp(reminder.send_at, config.timezone)} **${group?.name}**: ${shorten(reminder.message, 100)}`;
      });
      const paused = groups
        .filter((group) => group.paused)
        .map((group) => `**${group.name}**: daily reminder paused`);
      return [...scheduled, ...paused].join('\n') || 'No scheduled reminders or paused groups.';
    },
    'reminder cancel': async ({ options }) => {
      const id = options.getInteger('reminder', true);
      const reminder = store.reminders().find((item) => item.id === id);
      if (!reminder) throw new UserError('That reminder is no longer scheduled.');
      store.deleteReminder(id);
      return `Cancelled: ${shorten(reminder.message, 100)}`;
    },
    'reminder pause': async ({ options }) => {
      const group = findGroup(options.getString('group', true));
      store.setPaused(group.id, true);
      return `Paused the daily reminder for **${group.name}**. The day count continues, and meeting and scheduled reminders are still sent.`;
    },
    'reminder resume': async ({ options }) => {
      const group = findGroup(options.getString('group', true));
      store.setPaused(group.id, false);
      return `Resumed the daily reminder for **${group.name}**, from the current day.`;
    },
    'documents resend': async ({ options }, guild) => {
      const member = await guild.members.fetch(options.getUser('creator', true).id);
      const groups = onboarding.groupsOf(member);
      if (groups.length === 0) throw new UserError(`${member} is not in a bootcamp group.`);
      const results = [];
      for (const group of groups) {
        const sent = await onboarding.deliver(member, group);
        results.push(`**${group.name}**: ${sent ? 'sent' : 'failed, see the staff channel'}`);
      }
      return results.join('\n');
    },
  };

  return {
    run: async (interaction: ChatInputCommandInteraction) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const handler =
        handlers[`${interaction.commandName} ${interaction.options.getSubcommand()}`];
      try {
        if (!interaction.inCachedGuild()) throw new UserError('Use this in the server.');
        const reply = await handler(interaction, interaction.guild);
        await interaction.editReply(reply.slice(0, MAX_REPLY_LENGTH));
      } catch (error) {
        if (!(error instanceof UserError)) console.error(error);
        const reason = error instanceof Error ? error.message : String(error);
        await interaction.editReply(`Not done: ${reason}`.slice(0, MAX_REPLY_LENGTH));
      }
    },
    autocomplete: async (interaction: AutocompleteInteraction) => {
      const focused = interaction.options.getFocused(true);
      const groups = store.groups();
      const choice = (item: { id: number; group_id: number }, time: number, text: string) => {
        const group = groups.find(({ id }) => id === item.group_id);
        const name = `${localStamp(time, config.timezone)} ${group?.name}: ${text}`;
        return { name: shorten(name, 100), value: item.id };
      };
      const choicesFor: Record<string, () => { name: string; value: string | number }[]> = {
        group: () => groups.map(({ name }) => ({ name, value: name })),
        meeting: () =>
          store
            .upcomingMeetings(Date.now())
            .map((meeting) => choice(meeting, meeting.starts_at, meeting.title)),
        reminder: () =>
          store.reminders().map((reminder) => choice(reminder, reminder.send_at, reminder.message)),
      };
      const choices = choicesFor[focused.name]();
      const query = String(focused.value).toLowerCase();
      await interaction.respond(
        choices.filter(({ name }) => name.toLowerCase().includes(query)).slice(0, 25),
      );
    },
  };
};
