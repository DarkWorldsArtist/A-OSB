import type { InhibitorResult } from '@/discord/preCommand.js';
import { BadgesEnum, Channel, globalConfig } from '@/lib/constants.js';
import { checkInteractiveEvent } from '@/lib/interactiveEvent.js';
import { minionBuyButton } from '@/lib/sharedComponents.js';

const ECONOMY_RESTRICTED_COMMANDS = new Set(['trade', 'pay', 'gift', 'giveaway', 'ge', 'gamble']);

type InhibitorRunOptions = {
	user: MUser;
	command: AnyCommand;
	interaction: MInteraction;
};
interface Inhibitor {
	name: string;
	run: (options: InhibitorRunOptions) => false | BaseSendableMessage | Promise<BaseSendableMessage | false>;
	silent?: true;
}

const inhibitors: Inhibitor[] = [
	{
		name: 'Restarting',
		run: () => {
			if (globalClient.isShuttingDown || !globalClient.isReady) {
				return { content: 'The bot is currently restarting, please try again later.' };
			}
			return false;
		}
	},
	{
		name: 'hasMinion',
		run: ({ user, command }) => {
			if (!command.attributes?.requiresMinion) return false;

			if (!user.hasMinion) {
				return {
					content: 'You need a minion to use this command.',
					components: [minionBuyButton],
					flags: undefined
				};
			}

			return false;
		}
	},
	{
		name: 'economyRestriction',
		run: async ({ user, command }) => {
			if (!ECONOMY_RESTRICTED_COMMANDS.has(command.name)) return false;
			const restriction = await Cache.getUserRestriction(user.id);
			if (restriction?.economy_locked) {
				return {
					content: 'Your account is currently restricted from trading. Please contact support.'
				};
			}
			return false;
		}
	},
	{
		name: 'minionNotBusy',
		run: async ({ user, command, interaction }) => {
			if (!command.attributes?.requiresMinionNotBusy) return false;

			if (await user.minionIsBusy()) {
				return { content: 'Your minion must not be busy to use this command.' };
			}

			const eventPrompt = await checkInteractiveEvent(user, interaction);
			if (eventPrompt) {
				return eventPrompt;
			}

			return false;
		}
	},
	{
		name: 'disabled',
		run: async ({ command, interaction, user }) => {
			const disabledCommands = await Cache.getDisabledCommands();
			if (
				!globalConfig.adminUserIDs.includes(user.id) &&
				(command.attributes?.enabled === false || disabledCommands.includes(command.name))
			) {
				return { content: 'This command is globally disabled.' };
			}
			if (!interaction.guildId) return false;
			const cachedSettings = await Cache.getGuild(interaction.guildId);
			if (cachedSettings.disabled_commands.includes(command.name)) {
				return { content: 'This command is disabled in this server.' };
			}
			return false;
		}
	},
	{
		name: 'onlyStaffCanUseCommands',
		run: async ({ user, interaction }) => {
			if (!interaction.guildId || !interaction.member || !interaction.channelId) return false;
			// Allow green gem badge holders to run commands in support channel:
			if (interaction.channelId === Channel.HelpAndSupport && user.user.badges.includes(BadgesEnum.GreenGem)) {
				return false;
			}

			// Allow contributors + moderators to use disabled channels in SupportServer
			if (interaction.guildId === globalConfig.supportServerID && user.isModOrAdmin()) {
				return false;
			}

			// Allow guild-moderators to use commands in disabled channels
			const guildSettings = await Cache.getGuild(interaction.guildId);
			if (!guildSettings.staff_only_channels.includes(interaction.channelId)) return false;
			const hasPerms = await globalClient.memberHasPermissions(interaction.member, ['BAN_MEMBERS']);
			if (!hasPerms) {
				return { content: "You need the 'Ban Members' permission to use commands in disabled channels." };
			}
			return false;
		},
		silent: true
	}
];

export async function runInhibitors(opts: InhibitorRunOptions): Promise<undefined | InhibitorResult> {
	for (const { run, silent } of inhibitors) {
		const result = await run(opts);
		if (result !== false) {
			return { reason: result, silent: Boolean(silent) };
		}
	}
}
