import { ApplicationCommandType, InteractionType } from '@oldschoolgg/discord';
import type { IChatInputCommandInteraction } from '@oldschoolgg/schemas';
import { DiscordSnowflake } from '@sapphire/snowflake';
import { Items } from 'oldschooljs';

import { type Activity, activity_type_enum, type QueuedTrip } from '@/prisma/main.js';
import { ClueTiers } from '@/lib/clues/clueTiers.js';
import { globalConfig, PerkTier } from '@/lib/constants.js';
import killableMonsters from '@/lib/minions/data/killableMonsters/index.js';
import { OSInteraction } from '@/lib/structures/OSInteraction.js';
import { queuedTripStorage } from '@/lib/util/queuedTripContext.js';
import { repeatTrip, taskCanBeRepeated } from '@/lib/util/repeatStoredTrip.js';

export const DAILY_QUEUE_CAP = 4;

export function describeActivity(activity: { type: activity_type_enum; data?: any }): string {
	const data = (activity.data ?? {}) as Record<string, any>;
	switch (activity.type) {
		case activity_type_enum.MonsterKilling: {
			const mon = killableMonsters.find(m => m.id === data.monsterID);
			return mon ? `${mon.name} (${data.quantity ?? 1}x)` : 'Monster Killing';
		}
		case activity_type_enum.Woodcutting: {
			const log = data.logID ? Items.getItem(data.logID) : null;
			return log ? `${log.name} Woodcutting` : 'Woodcutting';
		}
		case activity_type_enum.Mining: {
			const ore = data.oreID ? Items.getItem(data.oreID) : null;
			return ore ? `${ore.name} Mining` : 'Mining';
		}
		case activity_type_enum.MotherlodeMining:
			return 'Motherlode Mine';
		case activity_type_enum.TitheFarm:
			return 'Tithe Farm';
		case activity_type_enum.Fishing: {
			const fish = data.fishID ? Items.getItem(data.fishID) : null;
			return fish ? `${fish.name} Fishing` : data.fishName ? `${data.fishName} Fishing` : 'Fishing';
		}
		case activity_type_enum.ClueCompletion: {
			const clue = ClueTiers.find(c => c.id === data.clueID);
			return clue ? `${clue.name} Clues` : 'Clue Scrolls';
		}
		case activity_type_enum.Crafting: {
			const item = data.itemID ? Items.getItem(data.itemID) : null;
			return item ? `${item.name} Crafting` : 'Crafting';
		}
		case activity_type_enum.Smithing: {
			const bar = data.smithedBarID ? Items.getItem(data.smithedBarID) : null;
			return bar ? `${bar.name} Smithing` : 'Smithing';
		}
		case activity_type_enum.Smelting: {
			const bar = data.barID ? Items.getItem(data.barID) : null;
			return bar ? `${bar.name} Smelting` : 'Smelting';
		}
		case activity_type_enum.Cooking: {
			const food = data.cookableID ? Items.getItem(data.cookableID) : null;
			return food ? `${food.name} Cooking` : 'Cooking';
		}
		case activity_type_enum.Firemaking: {
			const log = data.burnableID ? Items.getItem(data.burnableID) : null;
			return log ? `${log.name} Firemaking` : 'Firemaking';
		}
		case activity_type_enum.Herblore: {
			const item = data.mixableID ? Items.getItem(data.mixableID) : null;
			return item ? `${item.name} Herblore` : 'Herblore';
		}
		case activity_type_enum.Fletching: {
			const item = data.fletchableName
				? Items.getItem(data.fletchableName)
				: data.fletchableID
					? Items.getItem(data.fletchableID)
					: null;
			return item ? `${item.name} Fletching` : 'Fletching';
		}
		case activity_type_enum.Alching: {
			const item = data.itemID ? Items.getItem(data.itemID) : null;
			return item ? `${item.name} Alching` : 'Alching';
		}
		case activity_type_enum.Runecraft: {
			const rune = data.runeID ? Items.getItem(data.runeID) : null;
			return rune ? `${rune.name} Runecrafting` : 'Runecrafting';
		}
		case activity_type_enum.Raids:
			return 'Chambers of Xeric';
		case activity_type_enum.TheatreOfBlood:
			return 'Theatre of Blood';
		case activity_type_enum.TombsOfAmascut:
			return 'Tombs of Amascut';
		case activity_type_enum.Colosseum:
			return 'Fortis Colosseum';
		case activity_type_enum.Inferno:
			return 'Inferno';
		case activity_type_enum.FightCaves:
			return 'Fight Caves';
		case activity_type_enum.Gauntlet:
			return data.corrupted ? 'Corrupted Gauntlet' : 'The Gauntlet';
		case activity_type_enum.Wintertodt:
			return 'Wintertodt';
		case activity_type_enum.Tempoross:
			return 'Tempoross';
		case activity_type_enum.Zalcano:
			return 'Zalcano';
		case activity_type_enum.Nex:
			return 'Nex';
		case activity_type_enum.Nightmare:
			return data.isPhosani ? "Phosani's Nightmare" : 'The Nightmare';
		default:
			return activity.type;
	}
}

export function getMaxQueueDepth(perkTier: PerkTier): number {
	if (perkTier >= PerkTier.Six) return 4;
	if (perkTier === PerkTier.Five) return 2;
	if (perkTier === PerkTier.Four) return 1;
	return 0;
}

export function getDailyQueueCap(perkTier: PerkTier): number {
	if (perkTier >= PerkTier.Eight) return 6;
	if (perkTier === PerkTier.Seven) return 5;
	return getMaxQueueDepth(perkTier);
}

export function getESTDateKey(date: Date = new Date()): string {
	return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(date);
}

export function getDailyQueuedTripsUsed(user: MUser): number {
	const today = getESTDateKey();
	if (user.user.queued_trips_daily_date !== today) {
		return 0;
	}
	return user.user.queued_trips_daily_count;
}

export function getDailyQueuedTripsRemaining(user: MUser, perkTier?: PerkTier): number {
	const cap = perkTier !== undefined ? getDailyQueueCap(perkTier) : DAILY_QUEUE_CAP;
	return Math.max(0, cap - getDailyQueuedTripsUsed(user));
}

export function createSyntheticInteraction({
	user,
	channelId,
	guildId
}: {
	user: MUser;
	channelId: string;
	guildId?: string | null;
}): OSInteraction {
	const id = DiscordSnowflake.generate().toString();
	const chatInputItx: any = {
		id,
		token: 'synthetic-token',
		application_id: globalConfig.clientID,
		type: InteractionType.ApplicationCommand,
		data: {
			id,
			name: 'queue',
			type: ApplicationCommandType.ChatInput,
			options: []
		},
		channel: { id: channelId },
		channel_id: channelId,
		guild_id: guildId ?? null,
		user: { id: user.id }
	};
	const d: IChatInputCommandInteraction = {
		id,
		token: 'synthetic-token',
		user_id: user.id,
		created_timestamp: Date.now(),
		guild_id: guildId ?? null,
		channel_id: channelId,
		kind: 'ChatInputCommand',
		command_name: 'queue',
		command_type: ApplicationCommandType.ChatInput
	};
	const interaction = new OSInteraction({
		interaction: d,
		rawInteraction: chatInputItx,
		client: globalClient,
		user
	});
	(interaction as any)._deferred = true;
	interaction.defer = async () => {};
	interaction.reply = async (msg: any) => {
		(interaction as any).__response__ = msg;
		return null;
	};
	interaction.replyWithResponse = async (msg: any) => {
		(interaction as any).__response__ = msg;
		return { message_id: id };
	};
	return interaction;
}

export async function queueTrip({
	user,
	activity,
	channelId
}: {
	user: MUser;
	activity: Activity;
	channelId: string;
}): Promise<string> {
	const perkTier = await user.fetchPerkTier();
	const maxDepth = getMaxQueueDepth(perkTier);
	if (maxDepth === 0) {
		return 'Trip queuing is a patron perk (Tier 3: 1 trip, Tier 4: 2 trips, Tier 5: 4 trips).';
	}

	if (!taskCanBeRepeated(activity)) {
		return 'This activity cannot be queued.';
	}

	const currentQueue = await prisma.queuedTrip.findMany({
		where: { user_id: user.id },
		orderBy: { created_at: 'asc' }
	});

	if (currentQueue.length >= maxDepth) {
		return `Your trip queue is currently full (${currentQueue.length}/${maxDepth} trips). Your patron tier allows up to ${maxDepth} queued trips at a time.`;
	}

	const dailyCap = getDailyQueueCap(perkTier);
	const remainingToday = getDailyQueuedTripsRemaining(user, perkTier);
	if (remainingToday <= 0) {
		return `You have already used all ${dailyCap} queued trip${dailyCap === 1 ? '' : 's'} for today. The daily cap resets at midnight EST.`;
	}

	await prisma.queuedTrip.create({
		data: {
			user_id: user.id,
			activity_id: activity.id && activity.id > 0 ? activity.id : null,
			activity_type: activity.type,
			data: activity.data as any,
			channel_id: activity.channel_id ?? BigInt(channelId)
		}
	});

	const newQueueCount = currentQueue.length + 1;
	const desc = describeActivity(activity);
	return `Added **${desc}** to your trip queue! (${newQueueCount}/${maxDepth} in queue, ${remainingToday} daily queued trips remaining today).`;
}

export async function processNextQueuedTrip(userID: string, channelId: string): Promise<void> {
	const user = await mUserFetch(userID);
	const perkTier = await user.fetchPerkTier();
	if (perkTier < PerkTier.Four) return;

	if (await user.minionIsBusy()) return;

	const nextTrip = await prisma.queuedTrip.findFirst({
		where: { user_id: userID },
		orderBy: { created_at: 'asc' }
	});
	if (!nextTrip) return;

	const today = getESTDateKey();
	const dailyUsed = getDailyQueuedTripsUsed(user);
	const targetChannel = nextTrip.channel_id ? nextTrip.channel_id.toString() : channelId;

	if (dailyUsed >= DAILY_QUEUE_CAP) {
		await globalClient.sendMessageOrWebhook(targetChannel, {
			content: `<@${userID}>, you have reached your daily limit of ${DAILY_QUEUE_CAP} queued trips for today (resets at midnight EST). Your remaining queued trips will wait until tomorrow.`
		});
		return;
	}

	await prisma.queuedTrip.delete({ where: { id: nextTrip.id } });

	const activityObj: Activity = {
		id: nextTrip.activity_id ?? 0,
		user_id: BigInt(userID),
		start_date: new Date(),
		finish_date: new Date(),
		duration: 0,
		completed: true,
		group_activity: false,
		type: nextTrip.activity_type,
		channel_id: nextTrip.channel_id,
		data: nextTrip.data,
		all_user_ids: [BigInt(userID)]
	};

	const interaction = createSyntheticInteraction({
		user,
		channelId: targetChannel
	});

	try {
		const response = await queuedTripStorage.run(true, () => repeatTrip(user, interaction, activityObj));
		const isBusyNow = await user.minionIsBusy();

		if (isBusyNow) {
			const currentDailyCount =
				user.user.queued_trips_daily_date === today ? user.user.queued_trips_daily_count : 0;
			const newCount = currentDailyCount + 1;
			await prisma.user.update({
				where: { id: userID },
				data: {
					queued_trips_daily_date: today,
					queued_trips_daily_count: newCount
				}
			});

			const desc = describeActivity({ type: nextTrip.activity_type, data: nextTrip.data });
			const effectiveResponse = (interaction as any).__response__ ?? response;
			let messageContent = '';
			if (typeof effectiveResponse === 'string') {
				messageContent = effectiveResponse;
			} else if (
				typeof effectiveResponse === 'object' &&
				effectiveResponse !== null &&
				'content' in effectiveResponse &&
				typeof (effectiveResponse as any).content === 'string'
			) {
				messageContent = (effectiveResponse as any).content;
			} else {
				messageContent = `${user.minionName} has started a queued trip: ${desc}!`;
			}

			await globalClient.sendMessageOrWebhook(targetChannel, {
				content: `**[Queued Trip ${newCount}/${DAILY_QUEUE_CAP} Today]**\n${messageContent}`
			});
		} else {
			const desc = describeActivity({ type: nextTrip.activity_type, data: nextTrip.data });
			const effectiveResponse = (interaction as any).__response__ ?? response;
			let failReason = 'Insufficient supplies or requirements.';
			if (typeof effectiveResponse === 'string') {
				failReason = effectiveResponse;
			} else if (
				typeof effectiveResponse === 'object' &&
				effectiveResponse !== null &&
				'content' in effectiveResponse &&
				typeof (effectiveResponse as any).content === 'string'
			) {
				failReason = (effectiveResponse as any).content;
			}
			await globalClient.sendMessageOrWebhook(targetChannel, {
				content: `<@${userID}>, your queued trip (**${desc}**) could not be started: ${failReason}\nIt has been removed from your queue. Your daily queued trip allowance was not consumed.`
			});
		}
	} catch (err: any) {
		const desc = describeActivity({ type: nextTrip.activity_type, data: nextTrip.data });
		Logging.logError(err);
		await globalClient.sendMessageOrWebhook(targetChannel, {
			content: `<@${userID}>, an error occurred while launching your queued trip (**${desc}**): ${err?.message ?? err}\nIt has been removed from your queue. Your daily queued trip allowance was not consumed.`
		});
	}
}

export async function getQueueStatus(user: MUser): Promise<{
	trips: QueuedTrip[];
	depthLimit: number;
	dailyCap: number;
	dailyUsed: number;
	dailyRemaining: number;
}> {
	const perkTier = await user.fetchPerkTier();
	const depthLimit = getMaxQueueDepth(perkTier);
	const dailyCap = getDailyQueueCap(perkTier);
	const trips = await prisma.queuedTrip.findMany({
		where: { user_id: user.id },
		orderBy: { created_at: 'asc' }
	});
	const dailyUsed = getDailyQueuedTripsUsed(user);
	const dailyRemaining = getDailyQueuedTripsRemaining(user, perkTier);
	return { trips, depthLimit, dailyCap, dailyUsed, dailyRemaining };
}

export async function clearQueue(user: MUser): Promise<number> {
	const res = await prisma.queuedTrip.deleteMany({
		where: { user_id: user.id }
	});
	return res.count;
}

export async function removeQueuedTrip(user: MUser, index: number): Promise<QueuedTrip | null> {
	const trips = await prisma.queuedTrip.findMany({
		where: { user_id: user.id },
		orderBy: { created_at: 'asc' }
	});
	const target = trips[index];
	if (!target) return null;
	await prisma.queuedTrip.delete({ where: { id: target.id } });
	return target;
}
