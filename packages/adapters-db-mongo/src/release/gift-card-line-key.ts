import { randomUUID } from 'node:crypto';

import { AuditLog } from '@saha-textile/contracts';
import type { ReleaseStep } from '@saha-textile/core-domain';

import { SOLD_CARD_LINE_KEY } from '../models/guarded-indexes';
import { GiftCardModel } from '../models/gift-card.model';
import { OrderModel } from '../models/index';
import { MongoAuditLogRepository } from '../repositories/governance.repository';

/** One card of an order line issued twice, as a person needs it to pick the extra one. */
export interface TwiceIssuedCard {
	id: string;
	last4: string;
	status: string;
	createdAt: string;
	/** The account it was added to, if any. */
	heldBy: string | null;
}

/** An order line holding more than one live sold card (MC-11). */
export interface LineIssuedTwice {
	orderId: string;
	orderNumber: string | null;
	lineId: string;
	/** The card the order line names (keep it); null when the order was never marked. */
	keptCardId: string | null;
	/** Every live sold card of the line, oldest first. */
	cards: TwiceIssuedCard[];
}

interface Group {
	_id: { orderId: string; lineId: string };
	orderNumber: string | null;
	cards: TwiceIssuedCard[];
}

/** How many lines the release's own words name; the audit rows hold every one. */
const NAMED = 20;

/**
 * Order lines with more than one live sold card (neither blocked nor refunded: the key's own filter), by order. Reads
 * only: the step never changes or removes a card.
 */
export async function linesIssuedTwice(): Promise<LineIssuedTwice[]> {
	const groups = await GiftCardModel.aggregate<Group>([
		{ $match: SOLD_CARD_LINE_KEY.partialFilterExpression },
		{ $sort: { createdAt: 1, _id: 1 } },
		{
			$group: {
				_id: { orderId: '$orderId', lineId: '$lineId' },
				orderNumber: { $first: '$orderNumber' },
				count: { $sum: 1 },
				cards: {
					$push: {
						id: '$_id',
						last4: '$last4',
						status: '$status',
						createdAt: '$createdAt',
						heldBy: { $ifNull: ['$heldBy.customerId', null] },
					},
				},
			},
		},
		{ $match: { count: { $gt: 1 } } },
		{ $sort: { '_id.orderId': 1, '_id.lineId': 1 } },
	]).exec();
	const out: LineIssuedTwice[] = [];
	for (const group of groups) {
		const order = await OrderModel.findById(group._id.orderId, { giftCards: 1 })
			.lean<{ giftCards?: Array<{ lineId: string; cardId: string | null }> }>()
			.exec();
		const line = (order?.giftCards ?? []).find((candidate) => candidate.lineId === group._id.lineId);
		out.push({
			orderId: group._id.orderId,
			orderNumber: group.orderNumber,
			lineId: group._id.lineId,
			keptCardId: line?.cardId ?? null,
			cards: group.cards,
		});
	}
	return out;
}

/** "ST-2612-000001 line line_gc1: keep ••••7Q4R, block ••••AB12" for each line, the first twenty by name. */
export function describeTwice(lines: readonly LineIssuedTwice[]): string {
	const named = lines.slice(0, NAMED).map((line) => {
		const kept = line.cards.find((card) => card.id === line.keptCardId);
		const extra = line.cards.filter((card) => card !== kept).map((card) => `••••${card.last4}`);
		const keep = kept
			? `keep ••••${kept.last4}, block ${extra.join(', ')}`
			: `the order names none of ${extra.join(', ')}`;
		return `${line.orderNumber ?? line.orderId} line ${line.lineId}: ${keep}`;
	});
	const more = lines.length > NAMED ? `; and ${lines.length - NAMED} more in Governance › Audit` : '';
	return `${named.join('; ')}${more}`;
}

const waiting = (lines: readonly LineIssuedTwice[]): string =>
	`${lines.length} order ${lines.length === 1 ? 'line has' : 'lines have'} more than one live gift card, so the ` +
	`one-card-per-line key waits until a person blocks the extra ${lines.length === 1 ? 'card' : 'cards'} in ` +
	`Customers › Gift cards and reverses ${lines.length === 1 ? 'its' : 'their'} sale journal: ${describeTwice(lines)}`;

/** One warning row per line in Governance › Audit, so the person who cancels the extra card finds the list there. */
async function logTwice(lines: readonly LineIssuedTwice[], at: Date): Promise<void> {
	const audit = new MongoAuditLogRepository();
	for (const line of lines)
		await audit.append(
			AuditLog.parse({
				id: `aud_${randomUUID()}`,
				audience: 'system',
				action: 'giftCard.issued_twice',
				entityType: 'order',
				entityId: line.orderId,
				severity: 'warn',
				retentionTier: 'books',
				metadata: {
					orderNumber: line.orderNumber,
					lineId: line.lineId,
					keptCardId: line.keptCardId,
					cards: line.cards,
				},
				createdAt: at.toISOString(),
			}),
		);
}

/** The key as MongoDB holds it, when it matches its definition; null when it is missing or different. */
async function liveKey(): Promise<'same' | 'different' | null> {
	const live = await GiftCardModel.collection.indexes().catch((error: unknown) => {
		// A database with no gift card yet has no collection to ask.
		if ((error as { code?: number }).code === 26) return [];
		throw error;
	});
	const found = live.find((index) => index.name === SOLD_CARD_LINE_KEY.name);
	if (!found) return null;
	const shape = (index: { key: unknown; unique?: unknown; partialFilterExpression?: unknown }) =>
		JSON.stringify([index.key, Boolean(index.unique), index.partialFilterExpression]);
	return shape(found) === shape({ ...SOLD_CARD_LINE_KEY, unique: true }) ? 'same' : 'different';
}

/**
 * MC-11 (owner, 12 Dec 2026): the unique key that keeps a bought gift card to one per order line. The lines that
 * already hold two live cards are listed first (in the release's words and as warning rows in Governance › Audit), and
 * the key is built only when there are none. While any remain, the release goes on without the key; each release
 * lists them again until a person has blocked the extra cards. Never changes or removes a card.
 */
export function giftCardLineKeyStep(clock: () => Date = () => new Date()): ReleaseStep {
	return {
		key: 'gift-card-line-key',
		label: 'One gift card per order line',
		cadence: 'when-changed',
		needed: async () => {
			const live = await liveKey();
			if (live === 'same') return { needed: false, reason: 'the key is in place' };
			return { needed: true, reason: live ? 'the key differs from its definition' : 'the key is not built yet' };
		},
		run: async () => {
			const twice = await linesIssuedTwice();
			if (twice.length) {
				await logTwice(twice, clock());
				return waiting(twice);
			}
			if ((await liveKey()) === 'different') await GiftCardModel.collection.dropIndex(SOLD_CARD_LINE_KEY.name);
			try {
				await GiftCardModel.collection.createIndex(SOLD_CARD_LINE_KEY.key, {
					name: SOLD_CARD_LINE_KEY.name,
					unique: true,
					partialFilterExpression: SOLD_CARD_LINE_KEY.partialFilterExpression,
				});
			} catch (error) {
				// The release before this one still serves meanwhile, and may issue a second card after the list was read.
				if ((error as { code?: number }).code !== 11000) throw error;
				const late = await linesIssuedTwice();
				await logTwice(late, clock());
				return waiting(late);
			}
			return 'built: no order line has more than one live gift card';
		},
		check: async () => {
			if ((await liveKey()) === 'same')
				return { ok: true, detail: 'every order line has at most one live gift card (key in place)' };
			// Lines issued twice are for a person to put right; the release never stops for them.
			return { ok: true, detail: waiting(await linesIssuedTwice()) };
		},
	};
}
