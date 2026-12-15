const required = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing ${name} in .env`);
  return value;
};

export const loadConfig = () => {
  const config = {
    token: required('DISCORD_TOKEN'),
    guildId: required('GUILD_ID'),
    staffChannelId: required('STAFF_CHANNEL_ID'),
    staffRoleId: required('STAFF_ROLE_ID'),
    timezone: required('TIMEZONE'),
    dailyPostTime: required('DAILY_POST_TIME'),
  };
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(config.dailyPostTime)) {
    throw new Error('DAILY_POST_TIME must look like 10:00');
  }
  try {
    new Intl.DateTimeFormat('en', { timeZone: config.timezone });
  } catch {
    throw new Error('TIMEZONE must be a name such as Europe/London');
  }
  return config;
};

export type Config = ReturnType<typeof loadConfig>;
