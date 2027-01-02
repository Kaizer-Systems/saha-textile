import { randomUUID } from 'node:crypto';

import {
	type AdminGiftCardFilter,
	GiftCard,
	GiftCardDesign,
	GiftCardEntry,
	GiftCardLot,
	GiftCardOccasion,
	GiftCardSettings,
} from '@saha-textile/contracts';
import {
	GiftCardLineIssuedError,
	type GiftCardDesignRepository,
	type GiftCardListQuery,
	type GiftCardRepository,
	type GiftCardSecret,
	type GiftCardTileSums,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { CustomerModel } from '../models/customer.model';
import {
	GiftCardDesignModel,
	GiftCardEntryModel,
	GiftCardLotModel,
	GiftCardModel,
	GiftCardOccasionModel,
	GiftCardSettingModel,
	GiftCardWrongCodeModel,
} from '../models/gift-card.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { sessionFrom } from '../transaction-manager';

const toPaise = (rupees: number): number => Math.round(rupees * 100);
/** For `.session()` and find-and-update, which take null; `create` and `updateOne` take the session or nothing. */
const session = (context?: TransactionContext) => sessionFrom(context) ?? null;

/** The code's hash and sealed copy never leave the store. */
function cardOf(doc: AggregateDoc): GiftCard {
	const { _id, codeHash: _hash, codeSealed: _sealed, leftPaise, ...rest } = doc;
	return GiftCard.parse({ ...rest, id: _id, leftINR: Number(leftPaise) / 100 });
}

function lotOf(doc: AggregateDoc): GiftCardLot {
	const { _id, amountPaise, leftPaise, ...rest } = doc;
	return GiftCardLot.parse({
		...rest,
		id: _id,
		amountINR: Number(amountPaise) / 100,
		leftINR: Number(leftPaise) / 100,
	});
}

function entryOf(doc: AggregateDoc): GiftCardEntry {
	const { _id, amountPaise: _paise, ...rest } = doc;
	return GiftCardEntry.parse({ ...rest, id: _id });
}

/** MongoDB's refusal of a second live sold card for one order line (`SOLD_CARD_LINE_KEY`, MC-11). */
function lineKeyClash(error: unknown): boolean {
	const refusal = error as { code?: number; keyPattern?: Record<string, unknown> };
	return refusal.code === 11000 && 'lineId' in (refusal.keyPattern ?? {});
}

/** A typed search, matched as plain text. */
const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The admin list's filters as queries; "expiring soon" is an active card whose next lot ends within 30 days. */
function filterQuery(filter: AdminGiftCardFilter, soonUntil: string): Record<string, unknown> {
	switch (filter) {
		case 'all':
			return {};
		case 'not_added':
			return { status: { $in: ['not_added', 'scheduled'] } };
		case 'expiring_soon':
			return { status: 'active', nextExpiresOn: { $ne: null, $lte: soonUntil } };
		default:
			return { status: filter };
	}
}

const FILTERS: readonly AdminGiftCardFilter[] = [
	'all',
	'not_added',
	'active',
	'expiring_soon',
	'used_up',
	'expired',
	'blocked',
];

/**
 * Gift cards in Mongo (brief "Gift cards", 7 Dec 2026). Money sits in paise. A lot's money moves only by a conditional
 * `$inc` that never takes it below nothing, and the card's own `leftPaise` moves with it in the same transaction, so a
 * card always reads the sum of its lots.
 */
export class MongoGiftCardRepository implements GiftCardRepository {
	/** A second live sold card for one order line breaks `SOLD_CARD_LINE_KEY` (MC-11) and is refused by name. */
	async insertCard(card: GiftCard, secret: GiftCardSecret, context?: TransactionContext): Promise<GiftCard> {
		const { id, leftINR: _left, ...rest } = card;
		try {
			await GiftCardModel.create([{ _id: id, ...rest, leftPaise: 0, ...secret }], {
				session: sessionFrom(context),
			});
		} catch (error) {
			// A sold card always names its order and line, which is what the key holds.
			if (lineKeyClash(error)) throw new GiftCardLineIssuedError(card.orderId as string, card.lineId as string);
			throw error;
		}
		return { ...card, leftINR: 0 };
	}

	async getCard(id: string, context?: TransactionContext): Promise<GiftCard | null> {
		const doc = await GiftCardModel.findById(id).session(session(context)).lean<AggregateDoc>().exec();
		return doc ? cardOf(doc) : null;
	}

	async findByCodeHash(hash: string, context?: TransactionContext): Promise<GiftCard | null> {
		const doc = await GiftCardModel.findOne({ codeHash: hash })
			.session(session(context))
			.lean<AggregateDoc>()
			.exec();
		return doc ? cardOf(doc) : null;
	}

	/** Writes everything but the money (moved only with a lot) and the code; only from a copy read in this transaction. */
	async saveCard(card: GiftCard, context?: TransactionContext): Promise<GiftCard> {
		const { id, leftINR: _left, ...rest } = card;
		const doc = await GiftCardModel.findOneAndUpdate(
			{ _id: id },
			{ $set: rest },
			{ new: true, session: session(context) },
		)
			.lean<AggregateDoc>()
			.exec();
		if (!doc) throw new Error('gift_card_not_found');
		return cardOf(doc);
	}

	async stopCard(
		id: string,
		blocked: NonNullable<GiftCard['blocked']>,
		context?: TransactionContext,
	): Promise<GiftCard | null> {
		const doc = await GiftCardModel.findOneAndUpdate(
			{ _id: id, blocked: null, refundedAt: null },
			{ $set: { blocked, updatedAt: blocked.at } },
			{ returnDocument: 'after', session: session(context) },
		)
			.lean<AggregateDoc>()
			.exec();
		return doc ? cardOf(doc) : null;
	}

	async markCardSent(id: string, at: string, context?: TransactionContext): Promise<void> {
		await GiftCardModel.updateOne(
			{ _id: id, sentAt: null },
			{ $set: { sentAt: at, updatedAt: at } },
			{ session: sessionFrom(context) },
		).exec();
	}

	async markCardRefunded(id: string, at: string, context?: TransactionContext): Promise<boolean> {
		const written = await GiftCardModel.updateOne(
			{ _id: id, heldBy: null, refundedAt: null },
			{ $set: { refundedAt: at, updatedAt: at } },
			{ session: sessionFrom(context) },
		).exec();
		return written.matchedCount > 0;
	}

	async saveCardState(
		id: string,
		{ status, nextExpiresOn, updatedAt }: Pick<GiftCard, 'status' | 'nextExpiresOn' | 'updatedAt'>,
		context: TransactionContext,
	): Promise<GiftCard> {
		const doc = await GiftCardModel.findByIdAndUpdate(
			id,
			{ $set: { status, nextExpiresOn, updatedAt } },
			{ returnDocument: 'after', session: session(context) },
		)
			.lean<AggregateDoc>()
			.exec();
		if (!doc) throw new Error('gift_card_not_found');
		return cardOf(doc);
	}

	async sealedCode(id: string): Promise<string | null> {
		const doc = await GiftCardModel.findById(id, { codeSealed: 1 }).lean<AggregateDoc>().exec();
		return typeof doc?.['codeSealed'] === 'string' ? doc['codeSealed'] : null;
	}

	/** The accounts that hold a card and are named like this today. Read from the cards: far fewer hold one than have an account. */
	private async holdersNamed(text: RegExp): Promise<string[]> {
		const found = await GiftCardModel.aggregate<{ _id: string }>([
			{ $match: { 'heldBy.customerId': { $type: 'string' } } },
			{ $group: { _id: '$heldBy.customerId' } },
			{
				$lookup: {
					from: CustomerModel.collection.name,
					localField: '_id',
					foreignField: '_id',
					pipeline: [{ $match: { displayName: text, status: { $ne: 'deleted' } } }, { $project: { _id: 1 } }],
					as: 'account',
				},
			},
			{ $match: { 'account.0': { $exists: true } } },
			{ $project: { _id: 1 } },
		]).exec();
		return found.map((account) => account._id);
	}

	async listCards(query: GiftCardListQuery): Promise<{ items: GiftCard[]; total: number }> {
		const search = query.search.trim();
		const text = search ? new RegExp(escape(search), 'i') : null;
		// A holder is found by the name their account has now, and by the one the card was added under.
		const named = text ? await this.holdersNamed(text) : [];
		const filter = {
			...filterQuery(query.filter, query.soonUntil),
			...(text
				? {
						$or: [
							{ last4: text },
							{ 'boughtBy.name': text },
							{ 'heldBy.name': text },
							{ 'heldBy.customerId': { $in: named } },
							{ orderNumber: text },
						],
					}
				: {}),
		};
		const [docs, total] = await Promise.all([
			GiftCardModel.find(filter)
				.sort({ createdAt: -1, _id: -1 })
				.skip((query.page - 1) * query.pageSize)
				.limit(query.pageSize)
				.lean<AggregateDoc[]>()
				.exec(),
			GiftCardModel.countDocuments(filter).exec(),
		]);
		return { items: docs.map(cardOf), total };
	}

	async countCards(
		query: Pick<GiftCardListQuery, 'today' | 'soonUntil'>,
	): Promise<Record<AdminGiftCardFilter, number>> {
		const counts = await Promise.all(
			FILTERS.map((filter) => GiftCardModel.countDocuments(filterQuery(filter, query.soonUntil)).exec()),
		);
		return Object.fromEntries(FILTERS.map((filter, index) => [filter, counts[index]])) as Record<
			AdminGiftCardFilter,
			number
		>;
	}

	async cardsForOrder(orderId: string, context?: TransactionContext): Promise<GiftCard[]> {
		const docs = await GiftCardModel.find({ orderId })
			.sort({ createdAt: 1, _id: 1 })
			.session(session(context))
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(cardOf);
	}

	async cardsHeldBy(customerId: string, context?: TransactionContext): Promise<GiftCard[]> {
		const docs = await GiftCardModel.find({ 'heldBy.customerId': customerId })
			.sort({ addedAt: -1, _id: -1 })
			.session(session(context))
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(cardOf);
	}

	async dueToSend(now: string, limit: number): Promise<GiftCard[]> {
		const docs = await GiftCardModel.find({
			kind: 'sold',
			delivery: 'send',
			sentAt: null,
			refundedAt: null,
			blocked: null,
			// The card always goes by email (owner, 22–23 Dec 2026): a card with no email address to go to (one bought with
			// only a mobile number, 7–22 Dec 2026) can never be sent, so it is left out instead of taking a place in every
			// round.
			recipientEmail: { $nin: [null, ''] },
			$or: [{ sendAt: null }, { sendAt: { $lte: now } }],
		})
			.sort({ createdAt: 1, _id: 1 })
			.limit(limit)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(cardOf);
	}

	async staleStatuses(today: string, limit: number): Promise<GiftCard[]> {
		const docs = await GiftCardModel.find({
			status: { $in: ['active', 'not_added', 'scheduled'] },
			nextExpiresOn: { $ne: null, $lt: today },
		})
			.limit(limit)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(cardOf);
	}

	async insertLot(lot: GiftCardLot, context?: TransactionContext): Promise<GiftCardLot> {
		const { id, amountINR, leftINR, ...rest } = lot;
		const s = sessionFrom(context);
		await GiftCardLotModel.create(
			[{ _id: id, ...rest, amountPaise: toPaise(amountINR), leftPaise: toPaise(leftINR) }],
			{ session: s },
		);
		await GiftCardModel.updateOne(
			{ _id: lot.cardId },
			{ $inc: { leftPaise: toPaise(leftINR) } },
			{ session: s },
		).exec();
		return lot;
	}

	async getLot(id: string, context?: TransactionContext): Promise<GiftCardLot | null> {
		const doc = await GiftCardLotModel.findById(id).session(session(context)).lean<AggregateDoc>().exec();
		return doc ? lotOf(doc) : null;
	}

	async lotsOfCard(cardId: string, context?: TransactionContext): Promise<GiftCardLot[]> {
		const docs = await GiftCardLotModel.find({ cardId })
			.sort({ createdAt: 1, _id: 1 })
			.session(session(context))
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(lotOf);
	}

	async lotsOfCustomer(customerId: string, context?: TransactionContext): Promise<GiftCardLot[]> {
		const docs = await GiftCardLotModel.find({ customerId })
			.sort({ expiresOn: 1, addedOn: 1, createdAt: 1 })
			.session(session(context))
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(lotOf);
	}

	async takeFromLot(lotId: string, paise: number, context?: TransactionContext): Promise<boolean> {
		const s = sessionFrom(context);
		const lot = await GiftCardLotModel.findOneAndUpdate(
			{ _id: lotId, leftPaise: { $gte: paise } },
			{ $inc: { leftPaise: -paise } },
			{ new: true, session: s ?? null },
		)
			.lean<AggregateDoc>()
			.exec();
		if (!lot) return false;
		await GiftCardModel.updateOne({ _id: lot['cardId'] }, { $inc: { leftPaise: -paise } }, { session: s }).exec();
		return true;
	}

	async giveToLot(lotId: string, paise: number, context?: TransactionContext): Promise<void> {
		const s = sessionFrom(context);
		const lot = await GiftCardLotModel.findOneAndUpdate(
			{ _id: lotId },
			{ $inc: { leftPaise: paise } },
			{ new: true, session: s ?? null },
		)
			.lean<AggregateDoc>()
			.exec();
		if (!lot) throw new Error('gift_card_lot_not_found');
		await GiftCardModel.updateOne({ _id: lot['cardId'] }, { $inc: { leftPaise: paise } }, { session: s }).exec();
	}

	async assignLots(cardId: string, customerId: string, context?: TransactionContext): Promise<void> {
		await GiftCardLotModel.updateMany(
			{ cardId },
			{ $set: { customerId } },
			{ session: sessionFrom(context) },
		).exec();
	}

	async lapseLot(lotId: string, day: string, context?: TransactionContext): Promise<number> {
		const s = sessionFrom(context);
		const before = await GiftCardLotModel.findOneAndUpdate(
			{ _id: lotId, leftPaise: { $gt: 0 } },
			{ $set: { leftPaise: 0, lapsedOn: day } },
			{ new: false, session: s ?? null },
		)
			.lean<AggregateDoc>()
			.exec();
		if (!before) return 0;
		const paise = Number(before['leftPaise']);
		await GiftCardModel.updateOne(
			{ _id: before['cardId'] },
			{ $inc: { leftPaise: -paise } },
			{ session: s },
		).exec();
		return paise;
	}

	async markReminded(lotId: string, days: number): Promise<void> {
		await GiftCardLotModel.updateOne(
			{ _id: lotId },
			{ $addToSet: { reminded: days }, $set: { reminderHeld: null } },
		).exec();
	}

	async holdReminder(lotId: string, held: NonNullable<GiftCardLot['reminderHeld']>): Promise<void> {
		await GiftCardLotModel.updateOne({ _id: lotId }, { $set: { reminderHeld: held } }).exec();
	}

	async lapseDue(today: string, limit: number): Promise<GiftCardLot[]> {
		const docs = await GiftCardLotModel.find({ leftPaise: { $gt: 0 }, expiresOn: { $lt: today } })
			.sort({ expiresOn: 1, _id: 1 })
			.limit(limit)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(lotOf);
	}

	async remindable(
		round: { days: number; from: string; to: string },
		today: string,
		limit: number,
		after: Pick<GiftCardLot, 'id' | 'expiresOn'> | null,
	): Promise<GiftCardLot[]> {
		const docs = await GiftCardLotModel.find({
			customerId: { $ne: null },
			leftPaise: { $gt: 0 },
			expiresOn: { $gte: round.from, $lte: round.to },
			reminded: { $ne: round.days },
			'reminderHeld.on': { $ne: today },
			...(after
				? {
						$or: [
							{ expiresOn: { $gt: after.expiresOn } },
							{ expiresOn: after.expiresOn, _id: { $gt: after.id } },
						],
					}
				: {}),
		})
			.sort({ expiresOn: 1, _id: 1 })
			.limit(limit)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(lotOf);
	}

	async findEntryByKey(key: string, context?: TransactionContext): Promise<GiftCardEntry | null> {
		const doc = await GiftCardEntryModel.findOne({ key }).session(session(context)).lean<AggregateDoc>().exec();
		return doc ? entryOf(doc) : null;
	}

	async insertEntry(entry: GiftCardEntry, context?: TransactionContext): Promise<GiftCardEntry> {
		const { id, ...rest } = entry;
		await GiftCardEntryModel.create([{ _id: id, ...rest, amountPaise: toPaise(entry.amountINR) }], {
			session: sessionFrom(context),
		}).catch((error: unknown) => {
			if ((error as { code?: number }).code === 11000)
				throw new Error('duplicate_gift_card_entry', { cause: error });
			throw error;
		});
		return entry;
	}

	async entriesOfCard(cardId: string): Promise<GiftCardEntry[]> {
		const docs = await GiftCardEntryModel.find({ cardId }).sort({ at: 1, _id: 1 }).lean<AggregateDoc[]>().exec();
		return docs.map(entryOf);
	}

	async entriesOfOrder(orderId: string): Promise<GiftCardEntry[]> {
		const docs = await GiftCardEntryModel.find({ orderId }).sort({ at: 1, _id: 1 }).lean<AggregateDoc[]>().exec();
		return docs.map(entryOf);
	}

	async entriesOfCustomer(
		customerId: string,
		query: { cardId?: string; page: number; pageSize: number },
	): Promise<{ items: GiftCardEntry[]; total: number }> {
		const filter = query.cardId ? { customerId, cardId: query.cardId } : { customerId };
		const [docs, total] = await Promise.all([
			GiftCardEntryModel.find(filter)
				.sort({ at: -1, _id: -1 })
				.skip((query.page - 1) * query.pageSize)
				.limit(query.pageSize)
				.lean<AggregateDoc[]>()
				.exec(),
			GiftCardEntryModel.countDocuments(filter).exec(),
		]);
		return { items: docs.map(entryOf), total };
	}

	async outstandingPaiseBefore(instant: string): Promise<number> {
		const [row] = await GiftCardEntryModel.aggregate<{ paise: number }>([
			{ $match: { promotional: { $ne: true }, at: { $lt: instant } } },
			{ $group: { _id: null, paise: { $sum: '$amountPaise' } } },
		]).exec();
		return row?.paise ?? 0;
	}

	async tileSums(since: { lapsed: string; sold: string }): Promise<GiftCardTileSums> {
		const [lapsed, sold, promotional] = await Promise.all([
			GiftCardEntryModel.aggregate<{ paise: number }>([
				{ $match: { kind: 'expired', promotional: { $ne: true }, at: { $gte: since.lapsed } } },
				{ $group: { _id: null, paise: { $sum: '$amountPaise' } } },
			]).exec(),
			GiftCardEntryModel.aggregate<{ paise: number; cards: number }>([
				{ $match: { kind: 'sold', at: { $gte: since.sold } } },
				{ $group: { _id: null, paise: { $sum: '$amountPaise' }, cards: { $sum: 1 } } },
			]).exec(),
			GiftCardEntryModel.countDocuments({ kind: 'promo_issued', at: { $gte: since.sold } }).exec(),
		]);
		return {
			lapsedPaise: Math.abs(lapsed[0]?.paise ?? 0),
			soldPaise: sold[0]?.paise ?? 0,
			soldCards: sold[0]?.cards ?? 0,
			promotionalCards: promotional,
		};
	}

	async soldByOccasion(): Promise<Record<string, number>> {
		const rows = await GiftCardModel.aggregate<{ _id: string; cards: number }>([
			{ $match: { kind: 'sold', occasionId: { $type: 'string' } } },
			{ $group: { _id: '$occasionId', cards: { $sum: 1 } } },
		]).exec();
		return Object.fromEntries(rows.map((row) => [row._id, row.cards]));
	}

	async expiringBetween(fromDay: string, toDay: string): Promise<{ paise: number; cards: number }> {
		const [row] = await GiftCardLotModel.aggregate<{ paise: number; cards: string[] }>([
			{
				$match: {
					kind: { $ne: 'promotional' },
					leftPaise: { $gt: 0 },
					expiresOn: { $gte: fromDay, $lte: toDay },
				},
			},
			{ $group: { _id: null, paise: { $sum: '$leftPaise' }, cards: { $addToSet: '$cardId' } } },
		]).exec();
		return { paise: row?.paise ?? 0, cards: row?.cards.length ?? 0 };
	}

	async wrongCodesSince(customerId: string, since: string): Promise<string[]> {
		const docs = await GiftCardWrongCodeModel.find({ customerId, at: { $gte: since } })
			.sort({ at: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((doc) => String(doc['at']));
	}

	async addWrongCode(customerId: string, at: string): Promise<void> {
		const expireAt = new Date(Date.parse(at) + 2 * 3_600_000);
		await GiftCardWrongCodeModel.create({ _id: `gcw_${randomUUID()}`, customerId, at, expireAt });
	}
}

const SETTINGS_ID = 'giftCards';

function designOf(doc: AggregateDoc): GiftCardDesign {
	const { _id, ...rest } = doc;
	return GiftCardDesign.parse({ ...rest, id: _id });
}

function occasionOf(doc: AggregateDoc): GiftCardOccasion {
	const { _id, ...rest } = doc;
	return GiftCardOccasion.parse({ ...rest, id: _id });
}

/** Settings join a transaction only when the caller hands its context over (see `role.repository.ts`). */
const within = (context?: TransactionContext) => (context ? sessionFrom(context) : undefined);

/** Sets each document's position to its place in `ids`. */
async function reorder(
	target: typeof GiftCardDesignModel,
	ids: readonly string[],
	context?: TransactionContext,
): Promise<void> {
	await target.bulkWrite(
		ids.map((id, position) => ({ updateOne: { filter: { _id: id }, update: { $set: { position } } } })),
		{ session: within(context) },
	);
}

/** The gift card product's occasions and their designs, and Settings › Gift cards, in Mongo. */
export class MongoGiftCardDesignRepository implements GiftCardDesignRepository {
	async listOccasions(context?: TransactionContext): Promise<GiftCardOccasion[]> {
		const docs = await GiftCardOccasionModel.find({})
			.sort({ position: 1, _id: 1 })
			.session(within(context) ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(occasionOf);
	}

	async getOccasion(id: string, context?: TransactionContext): Promise<GiftCardOccasion | null> {
		const doc = await GiftCardOccasionModel.findById(id)
			.session(within(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? occasionOf(doc) : null;
	}

	async insertOccasion(occasion: GiftCardOccasion, context?: TransactionContext): Promise<GiftCardOccasion> {
		const { id, ...rest } = occasion;
		await GiftCardOccasionModel.create([{ _id: id, ...rest }], { session: within(context) });
		return occasion;
	}

	async saveOccasion(occasion: GiftCardOccasion, context?: TransactionContext): Promise<GiftCardOccasion> {
		const { id, ...rest } = occasion;
		await GiftCardOccasionModel.replaceOne({ _id: id }, rest, { session: within(context) }).exec();
		return occasion;
	}

	reorderOccasions(ids: readonly string[], context?: TransactionContext): Promise<void> {
		return reorder(GiftCardOccasionModel, ids, context);
	}

	async list(occasionId?: string, context?: TransactionContext): Promise<GiftCardDesign[]> {
		const docs = await GiftCardDesignModel.find(occasionId ? { occasionId } : {})
			.sort({ position: 1, _id: 1 })
			.session(within(context) ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(designOf);
	}

	async get(id: string, context?: TransactionContext): Promise<GiftCardDesign | null> {
		const doc = await GiftCardDesignModel.findById(id)
			.session(within(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? designOf(doc) : null;
	}

	async insert(design: GiftCardDesign, context?: TransactionContext): Promise<GiftCardDesign> {
		const { id, ...rest } = design;
		await GiftCardDesignModel.create([{ _id: id, ...rest }], { session: within(context) });
		return design;
	}

	async save(design: GiftCardDesign, context?: TransactionContext): Promise<GiftCardDesign> {
		const { id, ...rest } = design;
		await GiftCardDesignModel.replaceOne({ _id: id }, rest, { session: within(context) }).exec();
		return design;
	}

	async namesFile(key: string): Promise<boolean> {
		const places = ['art', 'history'].flatMap((art) => [`${art}.assetId`, `${art}.masterKey`, `${art}.sizes.key`]);
		return !!(await GiftCardDesignModel.exists({ $or: places.map((place) => ({ [place]: key })) }));
	}

	reorder(ids: readonly string[], context?: TransactionContext): Promise<void> {
		return reorder(GiftCardDesignModel, ids, context);
	}

	async settings(context?: TransactionContext): Promise<GiftCardSettings | null> {
		const doc = await GiftCardSettingModel.findById(SETTINGS_ID)
			.session(within(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		if (!doc) return null;
		const { _id: _id, ...rest } = doc;
		return GiftCardSettings.parse(rest);
	}

	async saveSettings(settings: GiftCardSettings, context?: TransactionContext): Promise<GiftCardSettings> {
		await GiftCardSettingModel.replaceOne({ _id: SETTINGS_ID }, settings, {
			upsert: true,
			session: within(context),
		}).exec();
		return settings;
	}
}
