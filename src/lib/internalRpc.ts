import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { type GearSetupType, GearSetupTypes } from '@oldschoolgg/gear';
import { removeFromArr, uniqueArr } from '@oldschoolgg/toolkit';
import { isValidDiscordSnowflake } from '@oldschoolgg/util';
import { Bank, type ItemBank } from 'oldschooljs';

import { modifyUserBusy, userIsBusy } from '@/lib/cache.js';
import { BOT_TYPE } from '@/lib/constants.js';
import { GrandExchange } from '@/lib/grandExchange.js';
import { unEquipAllCommand } from '@/lib/minions/functions/unequipAllCommand.js';
import { unequipPet } from '@/lib/minions/functions/unequipPet.js';
import { migrateUser } from '@/lib/util/migrateUser.js';
import { userQueueFn } from '@/lib/util/userQueues.js';
import { cancelUsersListings } from '@/mahoji/lib/abstracted_commands/cancelGEListingCommand.js';

const SKILL_COLUMNS = [
	'skills_agility',
	'skills_cooking',
	'skills_fishing',
	'skills_mining',
	'skills_smithing',
	'skills_woodcutting',
	'skills_firemaking',
	'skills_runecraft',
	'skills_crafting',
	'skills_prayer',
	'skills_fletching',
	'skills_farming',
	'skills_herblore',
	'skills_thieving',
	'skills_hunter',
	'skills_construction',
	'skills_attack',
	'skills_defence',
	'skills_strength',
	'skills_ranged',
	'skills_magic',
	'skills_hitpoints',
	'skills_slayer'
] as const;

const GEAR_COLUMNS = [
	'gear_melee',
	'gear_range',
	'gear_mage',
	'gear_misc',
	'gear_skilling',
	'gear_wildy',
	'gear_fashion',
	'gear_other'
] as const;

function sendJson(res: ServerResponse, status: number, body: unknown) {
	const json = JSON.stringify(body, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
	res.writeHead(status, {
		'Content-Type': 'application/json',
		'Cache-Control': 'no-store'
	});
	res.end(json);
}

async function readRawBody(req: IncomingMessage): Promise<string> {
	const chunks: Buffer[] = [];
	let total = 0;
	for await (const chunk of req) {
		const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		total += buf.length;
		if (total > 5 * 1024 * 1024) {
			throw new Error('Request body too large');
		}
		chunks.push(buf);
	}
	return Buffer.concat(chunks).toString('utf8');
}

function verifyHmac(
	secret: string,
	method: string,
	pathname: string,
	rawBody: string,
	timestampHeader: string | undefined,
	signatureHeader: string | undefined
): boolean {
	if (!timestampHeader || !signatureHeader) return false;
	const ts = Number(timestampHeader);
	if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 30_000) return false;

	const expected = createHmac('sha256', secret)
		.update(`${timestampHeader}.${method}.${pathname}.${rawBody}`)
		.digest('hex');

	const expectedBuf = Buffer.from(expected, 'utf8');
	const providedBuf = Buffer.from(signatureHeader, 'utf8');
	if (expectedBuf.length !== providedBuf.length) return false;
	return timingSafeEqual(expectedBuf, providedBuf);
}

function bankFromRecord(input?: Record<string, number> | null): Bank | undefined {
	if (!input || typeof input !== 'object') return undefined;
	const bank = new Bank();
	for (const [rawId, rawQty] of Object.entries(input)) {
		const itemId = Number(rawId);
		const qty = Math.floor(Number(rawQty));
		if (!Number.isInteger(itemId) || itemId <= 0 || !Number.isFinite(qty) || qty <= 0) {
			throw new Error(`Invalid item entry: ${rawId}=${rawQty}`);
		}
		bank.add(itemId, qty);
	}
	return bank.length > 0 ? bank : undefined;
}

function assertValidUserId(userId: unknown): string {
	if (typeof userId !== 'string' || !isValidDiscordSnowflake(userId)) {
		throw new Error('Invalid userId');
	}
	return userId;
}

async function handleRequest(req: IncomingMessage, res: ServerResponse, secret: string) {
	const method = req.method ?? 'GET';
	const url = new URL(req.url ?? '/', 'http://127.0.0.1');
	const pathname = url.pathname;
	const rawBody = method === 'GET' || method === 'HEAD' ? '' : await readRawBody(req);

	const ts = req.headers['x-rpc-timestamp'];
	const sig = req.headers['x-rpc-signature'];
	if (
		!verifyHmac(
			secret,
			method,
			pathname,
			rawBody,
			Array.isArray(ts) ? ts[0] : ts,
			Array.isArray(sig) ? sig[0] : sig
		)
	) {
		return sendJson(res, 401, { error: 'Unauthorized' });
	}

	const body = rawBody ? (JSON.parse(rawBody) as Record<string, any>) : {};

	if (method === 'GET' && pathname === '/rpc/health') {
		const settings = await ClientSettings.fetch({ grand_exchange_is_locked: true });
		return sendJson(res, 200, {
			ok: true,
			botType: BOT_TYPE,
			uptimeSec: Math.round(process.uptime()),
			isReady: globalClient.isReady,
			isShuttingDown: globalClient.isShuttingDown,
			geLocked: Boolean(settings?.grand_exchange_is_locked || GrandExchange.locked)
		});
	}

	if (method !== 'POST') {
		return sendJson(res, 405, { error: 'Method not allowed' });
	}

	switch (pathname) {
		case '/rpc/bank/transact': {
			const userId = assertValidUserId(body.userId);
			const itemsToAdd = bankFromRecord(body.itemsToAdd);
			const itemsToRemove = bankFromRecord(body.itemsToRemove);
			if (!itemsToAdd && !itemsToRemove) {
				return sendJson(res, 400, { error: 'No itemsToAdd or itemsToRemove provided' });
			}
			const user = await mUserFetch(userId);
			const result = await user.transactItems({
				itemsToAdd,
				itemsToRemove,
				collectionLog: Boolean(body.collectionLog),
				dontAddToTempCL: true,
				neverUpdateHistory: true
			});
			return sendJson(res, 200, {
				ok: true,
				gp: result.newUser.GP.toString(),
				bank: result.newUser.bank
			});
		}

		case '/rpc/gear/unequip': {
			const userId = assertValidUserId(body.userId);
			const user = await mUserFetch(userId);
			const setups: GearSetupType[] = body.all
				? [...GearSetupTypes]
				: Array.isArray(body.setups)
					? body.setups.filter((s: unknown): s is GearSetupType =>
							GearSetupTypes.includes(s as GearSetupType)
						)
					: [];
			const results: string[] = [];
			for (const setup of setups) {
				const msg = await unEquipAllCommand(user, setup, true);
				if (typeof msg === 'string') results.push(msg);
			}
			if (body.pet) {
				results.push(await unequipPet(user));
			}
			await user.sync();
			return sendJson(res, 200, { ok: true, results });
		}

		case '/rpc/ge/cancel': {
			const userId = assertValidUserId(body.userId);
			const user = await mUserFetch(userId);
			await cancelUsersListings(user);
			return sendJson(res, 200, { ok: true });
		}

		case '/rpc/ge/lock': {
			const locked = Boolean(body.locked);
			await ClientSettings.update({ grand_exchange_is_locked: locked });
			GrandExchange.locked = locked;
			return sendJson(res, 200, { ok: true, locked });
		}

		case '/rpc/command/toggle': {
			if (typeof body.path !== 'string' || body.path.length === 0 || body.path.length > 100) {
				return sendJson(res, 400, { error: 'Invalid path' });
			}
			const commandName = body.path.split(':')[0];
			const disabled = Boolean(body.disabled);
			const current = await Cache.getDisabledCommands();
			const alreadyDisabled = current.includes(commandName);
			let changed = false;
			if (disabled && !alreadyDisabled) {
				await Cache.setDisabledCommands([...current, commandName]);
				changed = true;
			} else if (!disabled && alreadyDisabled) {
				await Cache.setDisabledCommands(current.filter(c => c !== commandName));
				changed = true;
			}
			return sendJson(res, 200, { ok: true, changed, path: commandName, disabled });
		}

		case '/rpc/activity/cancel': {
			const userId = assertValidUserId(body.userId);
			await ActivityManager.cancelActivity(userId);
			let clearedQueue = 0;
			if (body.clearQueue) {
				const resDel = await prisma.queuedTrip.deleteMany({ where: { user_id: userId } });
				clearedQueue = resDel.count;
			}
			if (userIsBusy(userId)) {
				modifyUserBusy({ type: 'unlock', userID: userId, reason: 'internal_rpc_cancel' });
			}
			return sendJson(res, 200, { ok: true, clearedQueue });
		}

		case '/rpc/user/update': {
			const userId = assertValidUserId(body.userId);
			const updated = await userQueueFn(userId, async () => {
				const user = await mUserFetch(userId);
				await user.sync();

				let nextBits = [...user.bitfield];
				if (Array.isArray(body.bitfieldAdd)) {
					for (const b of body.bitfieldAdd) {
						if (Number.isInteger(b) && !nextBits.includes(b)) nextBits.push(b);
					}
				}
				if (Array.isArray(body.bitfieldRemove)) {
					for (const b of body.bitfieldRemove) {
						nextBits = removeFromArr(nextBits, b);
					}
				}

				let nextBadges = [...user.user.badges];
				if (Array.isArray(body.badgesAdd)) {
					for (const b of body.badgesAdd) {
						if (Number.isInteger(b) && !nextBadges.includes(b)) nextBadges.push(b);
					}
				}
				if (Array.isArray(body.badgesRemove)) {
					for (const b of body.badgesRemove) {
						nextBadges = removeFromArr(nextBadges, b);
					}
				}

				const updateData: Record<string, unknown> = {
					bitfield: uniqueArr(nextBits),
					badges: uniqueArr(nextBadges)
				};
				if (typeof body.ironman === 'boolean') {
					updateData.minion_ironman = body.ironman;
				}
				await user.update(updateData as any);
				await Promise.all([
					Cache.resetPerkTier(userId),
					Cache.resetUsername(userId),
					Cache.getRoboChimpUser(userId, true)
				]);
				return { bitfield: updateData.bitfield, badges: updateData.badges, ironman: user.user.minion_ironman };
			});
			return sendJson(res, 200, { ok: true, ...updated });
		}

		case '/rpc/user/restore': {
			const userId = assertValidUserId(body.userId);
			const scope = body.scope as 'bank_gp' | 'gear' | 'stats_cl' | 'full';
			if (!['bank_gp', 'gear', 'stats_cl', 'full'].includes(scope)) {
				return sendJson(res, 400, { error: 'Invalid scope' });
			}
			const snapshot = body.snapshot as Record<string, any> | undefined;
			if (!snapshot || typeof snapshot !== 'object' || !snapshot.user) {
				return sendJson(res, 400, { error: 'Invalid snapshot payload' });
			}

			const outcome = await userQueueFn(userId, async () => {
				const [activeActivities, activeGeListings, activeGiveaways] = await Promise.all([
					prisma.activity.count({ where: { completed: false, all_user_ids: { has: BigInt(userId) } } }),
					prisma.gEListing.count({
						where: {
							user_id: userId,
							cancelled_at: null,
							fulfilled_at: null,
							quantity_remaining: { gt: 0 }
						}
					}),
					prisma.giveaway.count({ where: { user_id: userId, completed: false } })
				]);

				if (activeActivities > 0 || activeGeListings > 0 || activeGiveaways > 0) {
					return {
						conflict: true as const,
						activeActivities,
						activeGeListings,
						activeGiveaways
					};
				}

				const snapUser = snapshot.user as Record<string, any>;
				const userPatch: Record<string, unknown> = {};

				if (scope === 'bank_gp' || scope === 'full') {
					if (snapUser.GP !== undefined) userPatch.GP = BigInt(snapUser.GP);
					if (snapUser.bank !== undefined) userPatch.bank = snapUser.bank as ItemBank;
				}
				if (scope === 'gear' || scope === 'full') {
					for (const col of GEAR_COLUMNS) {
						if (col in snapUser) userPatch[col] = snapUser[col] ?? null;
					}
					if ('blowpipe' in snapUser) userPatch.blowpipe = snapUser.blowpipe;
					if ('minion_equippedPet' in snapUser) {
						userPatch.minion_equippedPet = snapUser.minion_equippedPet ?? null;
					}
				}
				if (scope === 'stats_cl' || scope === 'full') {
					for (const col of SKILL_COLUMNS) {
						if (snapUser[col] !== undefined) userPatch[col] = BigInt(snapUser[col]);
					}
					if (snapUser.QP !== undefined) userPatch.QP = Number(snapUser.QP);
					if (snapUser.collectionLogBank !== undefined) {
						userPatch.collectionLogBank = snapUser.collectionLogBank;
					}
					if (snapUser.temp_cl !== undefined) userPatch.temp_cl = snapUser.temp_cl;
					if (Array.isArray(snapUser.cl_array)) userPatch.cl_array = snapUser.cl_array;
				}
				if (scope === 'full') {
					if (Array.isArray(snapUser.bitfield)) userPatch.bitfield = snapUser.bitfield;
					if (Array.isArray(snapUser.badges)) userPatch.badges = snapUser.badges;
					if (typeof snapUser.minion_ironman === 'boolean') {
						userPatch.minion_ironman = snapUser.minion_ironman;
					}
					if (snapUser.sacrificedValue !== undefined) {
						userPatch.sacrificedValue = BigInt(snapUser.sacrificedValue);
					}
				}

				await prisma.$transaction(async tx => {
					if (Object.keys(userPatch).length > 0) {
						await tx.user.update({
							where: { id: userId },
							data: userPatch as any
						});
					}

					if ((scope === 'gear' || scope === 'full') && Array.isArray(snapshot.gearPresets)) {
						await tx.gearPreset.deleteMany({ where: { user_id: userId } });
						if (snapshot.gearPresets.length > 0) {
							await tx.gearPreset.createMany({
								data: snapshot.gearPresets.map((p: Record<string, any>) => ({
									user_id: userId,
									name: p.name,
									two_handed: p.two_handed ?? null,
									body: p.body ?? null,
									cape: p.cape ?? null,
									feet: p.feet ?? null,
									hands: p.hands ?? null,
									head: p.head ?? null,
									legs: p.legs ?? null,
									neck: p.neck ?? null,
									ring: p.ring ?? null,
									shield: p.shield ?? null,
									weapon: p.weapon ?? null,
									ammo: p.ammo ?? null,
									ammo_qty: p.ammo_qty ?? null,
									times_equipped: p.times_equipped ?? 0,
									pinned_setup: p.pinned_setup ?? null
								}))
							});
						}
					}

					if ((scope === 'stats_cl' || scope === 'full') && snapshot.minigames) {
						const { id: _id, user_id: _uid, ...mgFields } = snapshot.minigames as Record<string, any>;
						await tx.minigame.upsert({
							where: { user_id: userId },
							create: { user_id: userId, ...mgFields },
							update: mgFields
						});
					}

					if ((scope === 'stats_cl' || scope === 'full') && snapshot.userStats) {
						const rawStats = { ...(snapshot.userStats as Record<string, any>) };
						delete rawStats.user_id;
						for (const [k, v] of Object.entries(rawStats)) {
							if (
								typeof v === 'string' &&
								/^-?\d+$/.test(v) &&
								(k.startsWith('gp_') ||
									k === 'sell_gp' ||
									k === 'total_gp_traded' ||
									k === 'ash_sanctifier_prayer_xp' ||
									k.endsWith('_timestamp'))
							) {
								rawStats[k] = BigInt(v);
							}
						}
						await tx.userStats.upsert({
							where: { user_id: BigInt(userId) },
							create: { user_id: BigInt(userId), ...rawStats } as any,
							update: rawStats as any
						});
					}

					if (scope === 'full' && snapshot.poh) {
						const { user_id: _pohUid, ...pohFields } = snapshot.poh as Record<string, any>;
						await tx.playerOwnedHouse.upsert({
							where: { user_id: userId },
							create: { user_id: userId, ...pohFields },
							update: pohFields
						});
					}

					if (scope === 'full' && Array.isArray(snapshot.stashUnits)) {
						await tx.stashUnit.deleteMany({ where: { user_id: BigInt(userId) } });
						if (snapshot.stashUnits.length > 0) {
							await tx.stashUnit.createMany({
								data: snapshot.stashUnits.map((s: Record<string, any>) => ({
									stash_id: Number(s.stash_id),
									user_id: BigInt(userId),
									items_contained: Array.isArray(s.items_contained) ? s.items_contained : [],
									has_built: Boolean(s.has_built)
								}))
							});
						}
					}
				});

				await Promise.all([Cache.resetPerkTier(userId), Cache.resetUsername(userId)]);
				return { conflict: false as const };
			});

			if (outcome.conflict) {
				return sendJson(res, 409, {
					error: 'ESCROW_ACTIVE',
					activeActivities: outcome.activeActivities,
					activeGeListings: outcome.activeGeListings,
					activeGiveaways: outcome.activeGiveaways
				});
			}

			return sendJson(res, 200, { ok: true, scope });
		}

		case '/rpc/user/migrate': {
			const sourceUserId = assertValidUserId(body.sourceUserId);
			const destUserId = assertValidUserId(body.destUserId);
			const result = await migrateUser(sourceUserId, destUserId);
			return sendJson(res, 200, { ok: result === true, result });
		}

		default:
			return sendJson(res, 404, { error: 'Not found' });
	}
}

let rpcServerStarted = false;

export function startInternalRpcServer(): void {
	if (rpcServerStarted) return;
	const portStr = process.env.INTERNAL_RPC_PORT;
	const secret = process.env.INTERNAL_RPC_SECRET;
	if (!portStr || !secret) return;

	const port = Number(portStr);
	if (!Number.isInteger(port) || port <= 0) return;

	rpcServerStarted = true;
	const server = createServer((req, res) => {
		handleRequest(req, res, secret).catch(err => {
			Logging.logError(err as Error);
			if (!res.headersSent) {
				sendJson(res, 500, { error: err instanceof Error ? err.message : 'Internal server error' });
			}
		});
	});

	server.listen(port, '127.0.0.1', () => {
		Logging.logDebug(`Internal RPC listening on 127.0.0.1:${port}`);
	});
}
