import { join } from 'node:path';
import { Client, Events, GatewayIntentBits, Partials, type MessageCreateOptions } from 'discord.js';
import { commandDefinitions, createCommands } from './commands.ts';
import { loadConfig } from './config.ts';
import { openContent } from './content.ts';
import { openStore } from './db.ts';
import { createOnboarding } from './onboarding.ts';
import { createScheduler } from './scheduler.ts';

const TICK_INTERVAL = 30_000;

const root = join(import.meta.dirname, '..');
const config = loadConfig();
const store = openStore(join(root, 'data', 'bootcamp.db'));
const content = openContent(join(root, 'content'));
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
  partials: [Partials.GuildMember],
});

const post = async (channelId: string, message: MessageCreateOptions) => {
  const channel = await client.channels.fetch(channelId);
  if (!channel?.isSendable()) throw new Error(`cannot post in channel ${channelId}`);
  await channel.send(message);
};

const alert = async (message: string) => {
  console.warn(message);
  await post(config.staffChannelId, {
    content: message.slice(0, 2000),
    allowedMentions: { parse: [] },
  }).catch(console.error);
};

const onboarding = createOnboarding({ store, content, alert });
const scheduler = createScheduler({ ...config, store, content, post, alert });
const commands = createCommands({ config, store, content, onboarding, post });

const catchUpMembers = async () => {
  const guild = await client.guilds.fetch(config.guildId);
  const members = await guild.members.fetch();
  for (const member of members.values()) await onboarding.onboard(member);
};

client.once(Events.ClientReady, async (ready) => {
  const guild = await ready.guilds.fetch(config.guildId);
  await guild.commands.set(commandDefinitions);
  client.on(Events.ShardReady, () => void catchUpMembers().catch(console.error));
  const tick = () => void scheduler.tick(Date.now()).catch(console.error);
  setInterval(tick, TICK_INTERVAL);
  tick();
  console.log(`${ready.user.tag} is online in ${guild.name}`);
  for (const problem of content.problems()) {
    console.warn(`Content: ${problem}`);
  }
  await catchUpMembers();
});

client.on(Events.GuildMemberAdd, async (member) => {
  if (member.guild.id === config.guildId) await onboarding.onboard(member);
});

client.on(Events.GuildMemberUpdate, async (_, member) => {
  if (member.guild.id === config.guildId) await onboarding.onboard(member);
});

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.isChatInputCommand()) await commands.run(interaction);
    if (interaction.isAutocomplete()) await commands.autocomplete(interaction);
  } catch (error) {
    console.error(error);
  }
});

client.on(Events.Error, console.error);

const stop = async () => {
  await client.destroy();
  store.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

store.releaseInterruptedDeliveries();
await client.login(config.token);
