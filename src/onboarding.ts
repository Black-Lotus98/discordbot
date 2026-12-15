import { DiscordAPIError, RESTJSONErrorCodes, type GuildMember } from 'discord.js';
import type { Content } from './content.ts';
import type { Group, Store } from './db.ts';

type Dependencies = {
  store: Store;
  content: Content;
  alert: (message: string) => Promise<void>;
};

const failureReason = (error: unknown) => {
  if (
    error instanceof DiscordAPIError &&
    error.code === RESTJSONErrorCodes.CannotSendMessagesToThisUser
  ) {
    return 'their DMs are closed to server members';
  }
  return error instanceof Error ? error.message : String(error);
};

export const createOnboarding = ({ store, content, alert }: Dependencies) => {
  const groupsOf = (member: GuildMember) =>
    store.groups().filter((group) => member.roles.cache.has(group.role_id));

  const deliver = async (member: GuildMember, group: Group): Promise<boolean> => {
    try {
      const problems = content.onboardingProblems();
      if (problems.length > 0) throw new Error(problems.join('; '));
      await member.send(
        content.welcome({
          name: member.displayName,
          group: group.name,
          startDate: group.start_date,
          channel: `<#${group.channel_id}>`,
        }),
      );
      for (const file of content.documents()) await member.send({ files: [file] });
      store.setDelivery(group.id, member.id, 'sent');
      return true;
    } catch (error) {
      store.setDelivery(group.id, member.id, 'failed');
      await alert(
        `Could not send the **${group.name}** documents to <@${member.id}>: ${failureReason(error)}. Once fixed, run \`/documents resend\`.`,
      );
      return false;
    }
  };

  return {
    groupsOf,
    deliver,
    onboard: async (member: GuildMember) => {
      if (member.user.bot) return;
      for (const group of groupsOf(member)) {
        if (store.claimDelivery(group.id, member.id)) await deliver(member, group);
      }
    },
  };
};

export type Onboarding = ReturnType<typeof createOnboarding>;
