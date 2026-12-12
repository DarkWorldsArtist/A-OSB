import { randomBytes } from 'node:crypto';
import { ButtonBuilder, ButtonStyle, type MInteraction } from '@oldschoolgg/discord';
import { MathRNG } from 'node-rng';

import { BOT_TYPE } from '@/lib/constants.js';
import { queuedTripStorage } from '@/lib/util/queuedTripContext.js';

export interface InteractiveEventState {
	challengeId: string;
	expiresAt: number;
	sentAt?: number;
	targetName?: string;
	expectedNonce?: string;
	choices?: Array<{ nonce: string; label: string }>;
}

const EVENT_ITEMS = [
	'Gold ring',
	'Emerald',
	'Lobster',
	'Rune scimitar',
	'Dragonstone',
	'Law rune',
	'Shark',
	'Coal',
	'Oak logs',
	'Feather',
	'Bucket',
	'Pot'
];

export async function checkInteractiveEvent(
	user: MUser,
	interaction: MInteraction
): Promise<BaseSendableMessage | false> {
	if (
		queuedTripStorage.getStore() === true ||
		(interaction as unknown as { token?: string }).token === 'synthetic-token'
	) {
		return false;
	}

	const ev = await Cache.getInteractiveEvent<InteractiveEventState>(user.id);
	if (!ev || !ev.challengeId) return false;

	const now = Date.now();
	const expiresAt = typeof ev.expiresAt === 'number' && ev.expiresAt > 0 ? ev.expiresAt : now + 120_000;

	if (now > expiresAt) {
		if (ev.sentAt) {
			await Cache.writeInteractiveEventResult(ev.challengeId, {
				challengeId: ev.challengeId,
				userId: user.id,
				botType: BOT_TYPE.toLowerCase(),
				status: 'FAILED_TIMEOUT',
				sentAt: ev.sentAt,
				respondedAt: now,
				responseMs: Math.max(0, now - ev.sentAt)
			});
		}
		await Cache.deleteInteractiveEvent(user.id);
		return false;
	}

	let current = ev;
	if (!current.choices || current.choices.length === 0 || !current.targetName || !current.expectedNonce) {
		const picked = MathRNG.shuffle([...EVENT_ITEMS]).slice(0, 4);
		const targetIdx = Math.floor(Math.random() * picked.length);
		const choices = picked.map(label => ({
			nonce: randomBytes(4).toString('hex'),
			label
		}));
		const target = choices[targetIdx];
		current = {
			challengeId: ev.challengeId,
			expiresAt: now + 120_000,
			sentAt: now,
			targetName: target.label,
			expectedNonce: target.nonce,
			choices
		};
		await Cache.setInteractiveEvent(user.id, current, 130);
	}

	const buttons = current.choices!.map(c =>
		new ButtonBuilder()
			.setCustomId(`RE_${current.challengeId}_${c.nonce}`)
			.setLabel(c.label)
			.setStyle(ButtonStyle.Secondary)
	);

	return {
		content: `🎩 **Mysterious Old Man:** Hold on a moment! Tap **${current.targetName}** below within 2 minutes to continue your adventure.`,
		components: buttons
	};
}

export async function handleInteractiveEventButton(user: MUser, customId: string): Promise<CommandResponse> {
	const parts = customId.split('_');
	if (parts.length !== 3 || parts[0] !== 'RE') {
		return { content: 'Invalid random event response.', ephemeral: true };
	}
	const [, challengeId, nonce] = parts;

	const ev = await Cache.getInteractiveEvent<InteractiveEventState>(user.id);
	if (!ev || ev.challengeId !== challengeId) {
		return {
			content: 'That random event has already expired. Go ahead and run your command!',
			ephemeral: true
		};
	}

	const now = Date.now();
	const responseMs = ev.sentAt ? Math.max(0, now - ev.sentAt) : 0;
	const passed = nonce === ev.expectedNonce;

	await Cache.deleteInteractiveEvent(user.id);
	await Cache.writeInteractiveEventResult(challengeId, {
		challengeId,
		userId: user.id,
		botType: BOT_TYPE.toLowerCase(),
		status: passed ? 'PASSED' : 'FAILED_WRONG',
		sentAt: ev.sentAt ?? now,
		respondedAt: now,
		responseMs,
		selectedNonce: nonce
	});

	if (passed) {
		return {
			content:
				'🎩 **Mysterious Old Man:** Splendid! Thanks for your attention. You can now repeat or start your trip.',
			ephemeral: true
		};
	}

	return {
		content:
			'🎩 **Mysterious Old Man:** Hmm, that was not quite what I asked for! You may continue your adventure now.',
		ephemeral: true
	};
}
