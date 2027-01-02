import {
	Business,
	Coupon,
	DEFAULT_DOCUMENT_NUMBERING,
	DocumentNumberingSettings,
	LedgerEntry,
	OrderPayment,
	OrderSettings,
	PaymentAttempt,
	PaymentRequest,
	PURCHASED_ORDER_STATUSES,
	PURCHASED_STORED_ORDER_STATUSES,
	PriceZone,
	Shipment,
	readOrderSettings,
	type ShipmentStatus,
	type BusinessListQuery,
	type CouponListQuery,
	type CouponListResponse,
	type LedgerSide,
	type Order,
	type OrderBuyer,
	type OrderListQuery,
	type OrderSettingsRead,
} from '@saha-textile/contracts';
import {
	CouponUsedUpError,
	DuplicateCouponCodeError,
	DuplicateOrderKeyError,
	GstinTakenError,
	NumberingSettingsUnreadableError,
	StaleRevisionError,
	WelcomeCouponTakenError,
	normalizeForSearch,
	orderSettingsInUse,
	supplierSideMissing,
	earliestOpenEnd,
	firstMomentAfter,
	firstMomentOf,
	type AdminOrderRepository,
	type BuyerContact,
	type BusinessRepository,
	type CouponRepository,
	type DocumentNumberingRepository,
	type LedgerRepository,
	type OrderPaymentRepository,
	type OrderSettingsRepository,
	type PaymentAttemptAnswer,
	type PaymentAttemptRepository,
	type PaymentRequestEnd,
	type PaymentRequestChange,
	type PaymentRequestRepository,
	type PriceZoneRepository,
	type ShipmentRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';
import type { QueryFilter } from 'mongoose';

import { toOrder } from '../mappers';
import {
	CategoryModel,
	CouponModel,
	CouponUseModel,
	LedgerEntryModel,
	OrderModel,
	PaymentAttemptModel,
	PaymentModel,
	PaymentRequestModel,
	PriceZoneModel,
	STANDING_ORDER_STATUSES,
	ShipmentModel,
	SiteSettingModel,
	SupplierModel,
	isGstinClash,
	type OrderDoc,
	type OrdersBuildDoc,
} from '../models/index';
import { MongoTransactionManager, sessionFrom } from '../transaction-manager';
import { writeSetting } from './write-setting';
import { orderChanged, withOrderListed } from './insight-order-changes';

type FilterQuery<T> = QueryFilter<T>;

/**
 * Mongo adapters for the orders and checkout build (brief v2.1, approved 2026-11-20). Records are
 * stored in their contract's shape with `_id` for `id` and parsed with zod on read; every change
 * names the revision it was made from, and a save over a newer one is refused (`StaleRevisionError`).
 */

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function toDoc<T extends { id: string }>(value: T): OrdersBuildDoc {
	const { id, ...rest } = value;
	return { _id: id, ...rest };
}

function fromDoc(doc: OrdersBuildDoc | null): Record<string, unknown> | null {
	if (!doc) return null;
	const { _id, ...rest } = doc;
	return { id: _id, ...rest };
}

/* ---------------------------------------------------------------------------------------------- */
/* Orders                                                                                          */
/* ---------------------------------------------------------------------------------------------- */

/** The search words of a buyer's phone: its number with and without its country's code, or the text as it was typed. */
export function buyerPhoneKeys({ mobile, mobileAsTyped }: Pick<OrderBuyer, 'mobile' | 'mobileAsTyped'>): string[] {
	const words = mobile ? [mobile.number, `${mobile.countryCallingCode}${mobile.number}`] : [mobileAsTyped ?? ''];
	return words.map((word) => normalizeForSearch(word)).filter((word) => word.length >= 2);
}

/** Search words an order is found by: its number in every form, the buyer, extra references. */
export function orderSearchKeys(order: Order, extra: readonly string[] = []): string[] {
	const keys = new Set<string>();
	const add = (text: string | null | undefined): void => {
		const key = normalizeForSearch(text ?? '');
		if (key.length >= 2) keys.add(key);
	};
	add(order.orderNumber);
	add(order.orderNumber.replace(/^[A-Za-z]+/, ''));
	const buyer = order.buyer;
	if (buyer) {
		add(buyer.name);
		for (const word of buyer.name.split(/\s+/)) add(word);
		if (buyer.email) {
			add(buyer.email);
			add(buyer.email.split('@')[0]);
		}
		for (const word of buyerPhoneKeys(buyer)) add(word);
		add(buyer.gstin);
	}
	// The name and GSTIN it was placed under still find it.
	for (const { name, gstin } of order.buyerBefore ?? [])
		for (const word of [name, ...name.split(/\s+/), gstin]) add(word);
	for (const text of extra) add(text);
	return [...keys];
}

export interface OrderWriteMeta {
	searchExtras?: readonly string[];
	attention?: readonly string[];
	/** Shop checkout: the key of what the order was made from, written when the order is created (see the port). */
	checkoutKey?: string;
}

function orderSetFields(
	order: Order,
	meta: OrderWriteMeta,
	existingExtras: readonly string[],
): Record<string, unknown> {
	const { id, ...rest } = order;
	void id;
	const extras = [...new Set([...existingExtras, ...(meta.searchExtras ?? [])])];
	return {
		...rest,
		orderNumberKey: normalizeForSearch(order.orderNumber),
		searchKeys: orderSearchKeys(order, extras),
		searchExtras: extras,
		attention: [...(meta.attention ?? (order.addresses?.invoice.needed ? ['invoiceAddressNeeded'] : []))],
	};
}

/** An order of gift cards alone: nothing to pack or ship; it waits only for its cards to go (NA-21). */
const GIFT_CARDS_ALONE = { 'lines.0': { $exists: false }, 'giftCards.0': { $exists: true } } as const;

const STATUS_BY_FILTER: Readonly<Record<string, readonly string[]>> = {
	open: ['open'],
	awaitingPayment: ['awaiting_payment', 'pending'],
	placed: ['placed', 'paid'],
	processing: ['processing'],
	packed: ['packed'],
	shipped: ['shipped', 'out_for_delivery'],
	delivered: ['delivered'],
	notDelivered: ['not_delivered'],
	cancelled: ['cancelled', 'refunded'],
};

/** A kind's categories: the kind itself and every category under it (each category's path runs root to self). */
async function kindCategories(kindId: string | undefined): Promise<string[] | null> {
	if (!kindId) return null;
	const rows = await CategoryModel.find({ path: kindId }, { _id: 1 }).lean<Array<{ _id: string }>>().exec();
	return rows.map((row) => row._id);
}

/**
 * `kinds` (from `kindCategories`) keeps orders with a line in one of those categories, read the way Insights files a
 * sale under a kind: the line's main category, or its first category when it names no main one.
 */
function baseOrderFilter(query: OrderListQuery, kinds: readonly string[] | null): FilterQuery<OrderDoc> {
	const filter: FilterQuery<OrderDoc> = {};
	if (kinds)
		filter.lines = {
			$elemMatch: {
				$or: [
					{ mainCategoryId: { $in: [...kinds] } },
					{ mainCategoryId: null, 'categoryIds.0': { $in: [...kinds] } },
				],
			},
		};
	if (query.payment) filter.paymentStatus = query.payment;
	if (query.channel) filter.channel = query.channel;
	if (query.buyerKind) filter['buyer.kind'] = query.buyerKind;
	if (query.currency) filter.currency = query.currency;
	if (query.from || query.to) {
		const range: Record<string, Date> = {};
		if (query.from) range.$gte = new Date(firstMomentOf(query.from));
		if (query.to) range.$lt = new Date(firstMomentAfter(query.to));
		filter.createdAt = range;
	}
	if (query.productId) filter['lines.productId'] = query.productId;
	if (query.state)
		filter.$or = [
			{ 'addresses.delivery.subdivisionCode': query.state },
			{ 'addresses.delivery.state': query.state },
		];
	// Insights › the order globe › Open all in Orders: where the order ships to, as its delivery address holds it.
	if (query.country) filter['addresses.delivery.countryCode'] = { $in: query.country.split(',') };
	if (query.city) filter['addresses.delivery.city'] = { $regex: `^${escapeRegex(query.city)}$`, $options: 'i' };
	if (query.postalCode)
		filter['addresses.delivery.postalCode'] = { $regex: `^${escapeRegex(query.postalCode)}`, $options: 'i' };
	if (query.q) {
		const key = normalizeForSearch(query.q);
		if (key) filter.searchKeys = { $regex: `^${escapeRegex(key)}` };
	}
	return filter;
}

function withListFilter(base: FilterQuery<OrderDoc>, listFilter: string): FilterQuery<OrderDoc> {
	if (listFilter === 'all') return base;
	if (listFilter === 'needsAttention') return { ...base, 'attention.0': { $exists: true } };
	// OD11 version 5: some pieces still wait after a parcel left; some delivered while the order isn't yet.
	if (listFilter === 'partShipped')
		return { ...base, status: { $in: ['shipped', 'out_for_delivery'] }, 'parcelState.waiting': { $gt: 0 } };
	if (listFilter === 'partDelivered')
		return {
			...base,
			status: { $in: ['shipped', 'out_for_delivery'] },
			'parcelState.delivered': { $gt: 0 },
		};
	return { ...base, status: { $in: [...(STATUS_BY_FILTER[listFilter] ?? [])] } };
}

/**
 * V-19, and Users and Roles round 3: only orders that go from one of the person's locations, and those with no
 * location yet; null reach is every location. An order split between locations is every one of its locations'
 * order (OS-10), so a line's own location counts beside the order's main one. An EMPTY reach is nothing at all
 * (audit IB-1): an order with no location yet is seen only by someone who has at least one location.
 */
function withinReach(
	filter: FilterQuery<OrderDoc>,
	reach: readonly string[] | null | undefined,
): FilterQuery<OrderDoc> {
	if (!reach) return filter;
	if (!reach.length) return { $and: [filter, { _id: { $in: [] } }] };
	const ids = [...reach];
	return {
		$and: [
			filter,
			{
				$or: [
					{ shipsFromLocationId: { $in: ids } },
					{ 'lines.fromLocationId': { $in: ids } },
					{ shipsFromLocationId: null },
				],
			},
		],
	};
}

/**
 * Reads that may run inside a use case's transaction join it (the session on the async call stack),
 * so a payment saved earlier in the same transaction is counted when the order is settled again.
 * Outside a transaction this is null and the read is an ordinary one.
 */
const joined = () => sessionFrom() ?? null;
/** Every stored status of an order that has neither reached its buyer, come back, nor been cancelled. */
const UNFINISHED_ORDER_STATUSES = STANDING_ORDER_STATUSES.filter(
	(status) => status !== 'delivered' && status !== 'not_delivered',
);

/** An order no more messages are sent about. */
const FINISHED_ORDERS = ['delivered', 'cancelled'];
const samePhone = (a: BuyerContact['mobile'], b: BuyerContact['mobile']): boolean =>
	a?.countryCallingCode === b?.countryCallingCode && a?.number === b?.number;

export class MongoAdminOrderRepository implements AdminOrderRepository {
	/**
	 * Copy check 9: the new name and each of its words join the buyer's orders' search words (`searchExtras`, which every
	 * later save folds back into `searchKeys`). The order's own buyer name stays as it was placed.
	 */
	async addBuyerSearchName(
		buyer: { customerId: string } | { businessId: string },
		name: string,
		context?: TransactionContext,
	): Promise<void> {
		const words = [...new Set([name, ...name.split(/\s+/)])].filter((word) => normalizeForSearch(word).length >= 2);
		if (!words.length) return;
		const filter =
			'customerId' in buyer ? { 'buyer.customerId': buyer.customerId } : { 'buyer.businessId': buyer.businessId };
		await OrderModel.updateMany(
			filter,
			{
				$addToSet: {
					searchExtras: { $each: words },
					searchKeys: { $each: [...new Set(words.map((word) => normalizeForSearch(word)))] },
				},
			},
			{ session: sessionFrom(context) },
		).exec();
	}

	async moveBuyerContact(
		businessId: string,
		was: BuyerContact,
		is: BuyerContact,
		context?: TransactionContext,
	): Promise<void> {
		const session = sessionFrom(context);
		const unfinished = { 'buyer.businessId': businessId, status: { $nin: FINISHED_ORDERS } };
		// The new ones join the search words, as a new name does.
		const words = [is.email, is.email?.split('@')[0]].filter((word) => word !== undefined && word !== null);
		const found = [
			...new Set([...words.map((word) => normalizeForSearch(word)), ...buyerPhoneKeys({ mobile: is.mobile })]),
		].filter((word) => word.length >= 2);
		const moved = {
			$inc: { revision: 1 },
			$addToSet: { searchExtras: { $each: found }, searchKeys: { $each: found } },
		};
		if (was.email !== is.email)
			await OrderModel.updateMany(
				{ ...unfinished, 'buyer.email': was.email },
				{ $set: { 'buyer.email': is.email }, ...moved },
				{ session },
			).exec();
		if (samePhone(was.mobile, is.mobile)) return;
		const toPhone = { $set: { 'buyer.mobile': is.mobile }, ...moved };
		if (!was.mobile) {
			await OrderModel.updateMany({ ...unfinished, 'buyer.mobile': null }, toPhone, { session }).exec();
			return;
		}
		const { countryCallingCode, number } = was.mobile;
		await OrderModel.updateMany(
			{
				...unfinished,
				'buyer.mobile.countryCallingCode': countryCallingCode,
				'buyer.mobile.number': number,
			},
			toPhone,
			{ session },
		).exec();
		// The billing address's own phone goes first for a message: it moves only where it was the same one.
		if (is.mobile)
			await OrderModel.updateMany(
				{
					...unfinished,
					'addresses.billing.mobile.countryCallingCode': countryCallingCode,
					'addresses.billing.mobile.number': number,
				},
				{ $set: { 'addresses.billing.mobile': is.mobile }, ...moved },
				{ session },
			).exec();
	}

	async findById(id: string): Promise<Order | null> {
		const doc = await OrderModel.findById(id).session(joined()).lean<OrderDoc>().exec();
		return doc ? toOrder(doc) : null;
	}

	async findByNumber(number: string): Promise<Order | null> {
		const doc = await OrderModel.findOne({
			$or: [{ orderNumber: number }, { orderNumberKey: normalizeForSearch(number) }],
		})
			.session(joined())
			.lean<OrderDoc>()
			.exec();
		return doc ? toOrder(doc) : null;
	}

	async findByIdempotencyKey(key: string): Promise<Order | null> {
		const doc = await OrderModel.findOne({ idempotencyKey: key }).session(joined()).lean<OrderDoc>().exec();
		return doc ? toOrder(doc) : null;
	}

	/**
	 * Any order of the checkout but a cancelled one, the orders its key holds (`CHECKOUT_ORDER_KEY`): once that order
	 * is cancelled the same checkout may make a new one. `checkoutKey` and `status` are declared on the schema.
	 */
	async findByCheckoutKey(key: string): Promise<Order | null> {
		const doc = await OrderModel.findOne({
			// The type and the statuses as `CHECKOUT_ORDER_KEY` has them, so Pay reads the one order and not all of them.
			checkoutKey: { $eq: key, $type: 'string' },
			status: { $in: [...STANDING_ORDER_STATUSES] },
		})
			.session(joined())
			.lean<OrderDoc>()
			.exec();
		return doc ? toOrder(doc) : null;
	}

	async listKeepingPieces(customerId: string): Promise<Order[]> {
		const docs = await OrderModel.find({
			'buyer.customerId': customerId,
			status: 'awaiting_payment',
			'lines.held': true,
		})
			.sort({ createdAt: -1 })
			.lean<OrderDoc[]>()
			.exec();
		return docs.map(toOrder);
	}

	async listUnsettledOfCustomer(customerId: string): Promise<Order[]> {
		const docs = await OrderModel.find({
			'buyer.customerId': customerId,
			// A business's order and its money are the business account's, whoever placed it.
			'buyer.kind': { $ne: 'business' },
			$or: [
				{ status: { $in: UNFINISHED_ORDER_STATUSES } },
				{ 'balance.onItsWayINR': { $gt: 0 } },
				{ 'balance.paidAheadINR': { $gt: 0 } },
				{ 'balance.heldINR': { $gt: 0 } },
			],
		})
			.sort({ createdAt: 1, _id: 1 })
			.session(joined())
			.lean<OrderDoc[]>()
			.exec();
		return docs.map(toOrder);
	}

	async listUnpaidOfShopper(customerId: string): Promise<Order[]> {
		const docs = await OrderModel.find({
			'buyer.customerId': customerId,
			status: 'awaiting_payment',
			channel: 'shop',
			attention: { $ne: 'paymentReview' },
		})
			.sort({ createdAt: -1 })
			.lean<OrderDoc[]>()
			.exec();
		return docs.map(toOrder);
	}

	async create(
		order: Order,
		idempotencyKey: string | null,
		context?: TransactionContext,
		meta: OrderWriteMeta = {},
	): Promise<Order> {
		const fields = orderSetFields(order, meta, []);
		try {
			// The Insights rows are a copy of the order: it is listed for their refresh in this same write.
			await withOrderListed(context, async (session) => {
				await OrderModel.create(
					[
						{
							_id: order.id,
							...fields,
							...(idempotencyKey ? { idempotencyKey } : {}),
							// The checkout's key: written here only, kept as issued (it never follows the bag afterwards).
							...(meta.checkoutKey ? { checkoutKey: meta.checkoutKey } : {}),
						},
					],
					{ session },
				);
				return { answer: undefined, orderId: order.id };
			});
		} catch (error) {
			const duplicate = error as { code?: number; keyPattern?: Record<string, unknown> };
			if (duplicate?.code === 11000) {
				const key = Object.keys(duplicate.keyPattern ?? {})[0];
				throw new DuplicateOrderKeyError(
					key === 'idempotencyKey' || key === 'checkoutKey' ? key : 'orderNumber',
				);
			}
			throw error;
		}
		const saved = await OrderModel.findById(order.id)
			.session(sessionFrom(context) ?? null)
			.lean<OrderDoc>()
			.exec();
		return toOrder(saved as OrderDoc);
	}

	async update(
		order: Order,
		expectedRevision: number,
		context?: TransactionContext,
		meta: OrderWriteMeta = {},
	): Promise<Order> {
		const session = sessionFrom(context);
		const current = await OrderModel.findById(order.id)
			.session(session ?? null)
			.lean<OrderDoc & { searchExtras?: string[] }>()
			.exec();
		if (!current) throw new Error(`Order ${order.id} does not exist`);
		const fields = orderSetFields({ ...order, revision: expectedRevision + 1 }, meta, current.searchExtras ?? []);
		// The Insights rows are a copy of the order: it is listed for their refresh in this same write.
		const matched = await withOrderListed(context, async (within) => {
			const result = await OrderModel.updateOne(
				{ _id: order.id, revision: expectedRevision === 0 ? { $in: [0, null] } : expectedRevision },
				{ $set: fields },
				{ session: within },
			).exec();
			return { answer: result.matchedCount, orderId: result.matchedCount ? order.id : null };
		});
		if (matched === 0) {
			const latest = toOrder(current);
			const last = latest.history.at(-1);
			throw new StaleRevisionError(
				'order',
				order.id,
				last?.byName ?? last?.by ?? null,
				last?.at ?? latest.updatedAt ?? null,
			);
		}
		const saved = await OrderModel.findById(order.id)
			.session(session ?? null)
			.lean<OrderDoc>()
			.exec();
		return toOrder(saved as OrderDoc);
	}

	async list(query: OrderListQuery, reach?: readonly string[] | null): Promise<{ orders: Order[]; total: number }> {
		const filter = withinReach(
			withListFilter(baseOrderFilter(query, await kindCategories(query.kindId)), query.filter),
			reach,
		);
		const skip = (query.page - 1) * query.pageSize;
		const [docs, total] = await Promise.all([
			OrderModel.find(filter)
				.sort({ createdAt: -1, _id: -1 })
				.skip(skip)
				.limit(query.pageSize)
				.lean<OrderDoc[]>()
				.exec(),
			OrderModel.countDocuments(filter).exec(),
		]);
		return { orders: docs.map(toOrder), total };
	}

	async counts(query: OrderListQuery, reach?: readonly string[] | null): Promise<Record<string, number>> {
		const base = withinReach(baseOrderFilter(query, await kindCategories(query.kindId)), reach);
		const filters = ['all', 'needsAttention', 'partShipped', 'partDelivered', ...Object.keys(STATUS_BY_FILTER)];
		const counts = await Promise.all(
			filters.map((name) => OrderModel.countDocuments(withListFilter(base, name)).exec()),
		);
		// Promise.all answers one count per filter, in order.
		const out: Record<string, number> = Object.fromEntries(
			filters.map((name, index) => [name, counts[index] as number]),
		);
		// ol02: the Needs attention tile's line counts each stored reason.
		const reasons = ['invoiceAddressNeeded', 'requestExpiredUnpaid', 'pendingAtBank', 'paymentReview'] as const;
		const reasonCounts = await Promise.all(
			reasons.map((reason) => OrderModel.countDocuments({ ...base, attention: reason }).exec()),
		);
		reasons.forEach((reason, index) => {
			out[`attention:${reason}`] = reasonCounts[index] as number;
		});
		out.toPack = await OrderModel.countDocuments({
			...base,
			status: { $in: ['placed', 'paid', 'processing'] },
			$nor: [GIFT_CARDS_ALONE],
		}).exec();
		return out;
	}

	async listOpenOnAccount(
		businessId: string,
	): Promise<
		Array<{ orderId: string; orderNumber: string; dueINR: number; placedAt: string; dueOn: string | null }>
	> {
		// R1-12: only what the account charges. An order paid by link, bank or cash is settled on its own page.
		const docs = await OrderModel.find({
			'buyer.businessId': businessId,
			placedWith: 'onAccount',
			'balance.dueINR': { $gt: 0 },
			status: { $ne: 'cancelled' },
		})
			.sort({ createdAt: 1 })
			.session(joined())
			.lean<Array<OrderDoc & { balance?: { dueINR?: number }; onAccountDueOn?: string | null }>>()
			.exec();
		return docs.map((doc) => ({
			orderId: doc._id,
			orderNumber: doc.orderNumber,
			// The query only finds orders with something due.
			dueINR: Number((doc.balance as { dueINR: number }).dueINR),
			placedAt: (doc.createdAt ?? new Date(0)).toISOString(),
			dueOn: doc.onAccountDueOn ?? null,
		}));
	}

	async listHoldsEnded(now: Date, limit: number): Promise<Order[]> {
		const docs = await OrderModel.find({
			status: 'awaiting_payment',
			holdUntil: { $type: 'string', $lte: now.toISOString() },
		})
			.sort({ holdUntil: 1 })
			.limit(limit)
			.lean<OrderDoc[]>()
			.exec();
		return docs.map(toOrder);
	}

	async listUnpaidShopOrders(cutoff: Date, limit: number, after: string | null = null): Promise<Order[]> {
		const docs = await OrderModel.find({
			status: 'awaiting_payment',
			channel: 'shop',
			...(after ? { createdAt: { $gt: new Date(after) } } : {}),
			// One staff are to look at waits for them, so it never holds a place in the round.
			attention: { $ne: 'paymentReview' },
			$or: [
				{ lastPayAt: { $type: 'string', $lte: cutoff.toISOString() } },
				// Made before Pay was timed: counted from when the order was made.
				{ lastPayAt: null, createdAt: { $lte: cutoff } },
			],
		})
			.sort({ createdAt: 1 })
			.limit(limit)
			.lean<OrderDoc[]>()
			.exec();
		return docs.map(toOrder);
	}

	async listGiftCardsToIssue(limit: number): Promise<Order[]> {
		const docs = await OrderModel.find({
			status: { $in: [...PURCHASED_ORDER_STATUSES] },
			giftCards: { $elemMatch: { cardId: null, refundedAt: null } },
		})
			.sort({ createdAt: 1 })
			.limit(limit)
			.lean<OrderDoc[]>()
			.exec();
		return docs.map(toOrder);
	}

	async listGiftCardOrdersPlaced(limit: number, after: string | null): Promise<Order[]> {
		const docs = await OrderModel.find({
			...GIFT_CARDS_ALONE,
			status: 'placed',
			...(after ? { _id: { $gt: after } } : {}),
		})
			.sort({ _id: 1 })
			.limit(limit)
			.lean<OrderDoc[]>()
			.exec();
		return docs.map(toOrder);
	}

	/**
	 * "Customer money we hold" (Order to Invoice brief, picture 20): orders that may still hold the customer's money,
	 * oldest first: money left that isn't settled yet, or something paid on an order not shipped yet. A placed order of
	 * gift cards alone isn't one: its cards were sold when they were issued, and their money is Gift cards outstanding.
	 */
	async listHoldingCustomerMoney(): Promise<Order[]> {
		const docs = await OrderModel.find({
			$or: [
				{ 'moneyLeft.amountINR': { $gt: 0 }, 'moneyLeft.settledAt': null },
				{
					status: { $in: ['open', 'awaiting_payment', 'placed', 'processing', 'packed'] },
					'balance.paidINR': { $gt: 0 },
					$nor: [{ ...GIFT_CARDS_ALONE, status: 'placed' }],
				},
			],
		})
			.sort({ createdAt: 1 })
			.lean<OrderDoc[]>()
			.exec();
		return docs.map(toOrder);
	}

	/**
	 * Round 4 (approved 23 Dec 2026): orders holding money for their buyer, oldest first, read through the partial index
	 * on held money; with an owner, only theirs (the wallet's owner, as `walletOwner` reads it).
	 */
	async listMoneyHeld(filter: { ownerId?: string | null }): Promise<Order[]> {
		const owner = filter.ownerId
			? {
					$or: [
						{ 'buyer.kind': 'business', 'buyer.businessId': filter.ownerId },
						{ 'buyer.kind': { $ne: 'business' }, 'buyer.customerId': filter.ownerId },
					],
				}
			: {};
		const docs = await OrderModel.find({
			'moneyLeft.amountINR': { $gt: 0 },
			'moneyLeft.settledAt': null,
			status: { $ne: 'cancelled' },
			...owner,
		})
			.sort({ 'moneyLeft.since': 1 })
			.lean<OrderDoc[]>()
			.exec();
		return docs.map(toOrder);
	}

	/** Round 4, picture 32: paid orders with no place chosen yet, oldest first. */
	async listWaitingForPlace(limit: number): Promise<Order[]> {
		const docs = await OrderModel.find({
			status: { $in: ['placed', 'processing'] },
			channel: { $ne: 'counter' },
			shipsFromLocationId: null,
			// Gift cards go by email: an order of them alone never waits for a place.
			$nor: [GIFT_CARDS_ALONE],
		})
			.sort({ createdAt: 1 })
			.limit(limit)
			.lean<OrderDoc[]>()
			.exec();
		return docs.map(toOrder);
	}

	/** MC-11: a conditional write, so of two rounds reaching one order at once only one gets it. */
	async claimGiftCardIssue(orderId: string, until: string, now: string): Promise<boolean> {
		const result = await OrderModel.updateOne(
			{ _id: orderId, $or: [{ giftCardIssueClaimUntil: null }, { giftCardIssueClaimUntil: { $lte: now } }] },
			{ $set: { giftCardIssueClaimUntil: until } },
		).exec();
		return result.matchedCount === 1;
	}

	async releaseGiftCardIssue(orderId: string, until: string): Promise<void> {
		await OrderModel.updateOne(
			{ _id: orderId, giftCardIssueClaimUntil: until },
			{ $set: { giftCardIssueClaimUntil: null } },
		).exec();
	}

	/**
	 * MC-12: set once, by a conditional write beside the record (never part of it, so no save of the order clears it).
	 * Joins the caller's transaction when there is one.
	 */
	async markPlacedEffects(orderId: string, at: string): Promise<boolean> {
		const result = await OrderModel.updateOne(
			{ _id: orderId, placedEffectsAt: null },
			{ $set: { placedEffectsAt: at } },
			{ session: sessionFrom() },
		).exec();
		return result.matchedCount === 1;
	}

	async countPlacedByCustomer(customerId: string): Promise<number> {
		return OrderModel.countDocuments({
			$or: [{ 'buyer.customerId': customerId }, { userId: customerId }],
			status: { $in: [...PURCHASED_STORED_ORDER_STATUSES] },
		}).exec();
	}
}

/* ---------------------------------------------------------------------------------------------- */
/* Payments, requests, shipments                                                                   */
/* ---------------------------------------------------------------------------------------------- */

/** The payment's amount in whole paise, as the database works it out for the refund cap. */
const AMOUNT_PAISE = { $round: [{ $multiply: ['$amountINR', 100] }, 0] };
/** What refund intents have claimed of the payment, in whole paise; a payment never refunded has none. */
const CLAIMED_PAISE = { $ifNull: ['$refundClaimedPaise', 0] };
/** What has gone back on the payment, in whole paise: all of a Refunded payment, else its own figure. */
const REFUNDED_PAISE = {
	$cond: [
		{ $eq: ['$state', 'refunded'] },
		AMOUNT_PAISE,
		{ $round: [{ $multiply: [{ $ifNull: ['$refundedINR', 0] }, 100] }, 0] },
	],
};

/**
 * A stored payment as the contract reads it. The refund cap is kept in whole paise (`refundClaimedPaise`), so adding to
 * it is exact; the contract shows it in rupees (`refundClaimedINR`).
 */
function paymentOf(doc: OrdersBuildDoc | null): OrderPayment | null {
	const plain = fromDoc(doc);
	if (!plain) return null;
	const { refundClaimedPaise, ...rest } = plain as { refundClaimedPaise?: number };
	return OrderPayment.parse(
		typeof refundClaimedPaise === 'number' ? { ...rest, refundClaimedINR: refundClaimedPaise / 100 } : rest,
	);
}

export class MongoOrderPaymentRepository implements OrderPaymentRepository {
	async listByOrder(orderId: string): Promise<OrderPayment[]> {
		const docs = await PaymentModel.find({ orderId })
			.sort({ recordedAt: 1 })
			.session(joined())
			.lean<OrdersBuildDoc[]>()
			.exec();
		return docs.map((doc) => paymentOf(doc) as OrderPayment);
	}

	async findById(id: string): Promise<OrderPayment | null> {
		return paymentOf(await PaymentModel.findById(id).session(joined()).lean<OrdersBuildDoc>().exec());
	}

	async claimForPayout(paymentIds: readonly string[], context: TransactionContext): Promise<void> {
		if (!paymentIds.length) return;
		// One order of ids for every import, so two files holding the same payments never wait for each other in a ring.
		await PaymentModel.updateMany(
			{ _id: { $in: [...paymentIds].sort() } },
			{ $inc: { payoutsRevision: 1 } },
			{ session: sessionFrom(context) },
		).exec();
	}

	async findByGatewayReference(gateway: string, reference: string): Promise<OrderPayment | null> {
		return paymentOf(
			await PaymentModel.findOne({ gatewayKey: `${gateway}:${reference}` })
				.session(joined())
				.lean<OrdersBuildDoc>()
				.exec(),
		);
	}

	async listByReceiptNumber(receiptNumber: string, context?: TransactionContext): Promise<OrderPayment[]> {
		const docs = await PaymentModel.find({ receiptNumber })
			.setOptions({ strictQuery: false })
			.sort({ recordedAt: 1 })
			.session(sessionFrom(context) ?? null)
			.lean<OrdersBuildDoc[]>()
			.exec();
		return docs.map((doc) => paymentOf(doc) as OrderPayment);
	}

	/**
	 * A-31: the claim that takes a payment back once. Only a payment still received, with nothing refunded and nothing
	 * a refund has claimed, goes to `void` with its mark; anything else is left as it is.
	 */
	async voidPayment(
		paymentId: string,
		voided: NonNullable<OrderPayment['voided']>,
		context: TransactionContext,
	): Promise<boolean> {
		const none = (field: string) => ({ $or: [{ [field]: { $exists: false } }, { [field]: null }, { [field]: 0 }] });
		const result = await PaymentModel.updateOne(
			{ _id: paymentId, state: 'received', $and: [none('refundClaimedPaise'), none('refundedINR')] },
			{ $set: { state: 'void', voided } },
			{ session: sessionFrom(context), strict: false },
		)
			// The refund figures are not declared paths: without this the guard on them would be dropped from the filter.
			.setOptions({ strictQuery: false })
			.exec();
		if (result.modifiedCount !== 1) return false;
		// How the order was paid, in the Insights rows, is a copy of its payments: the order is listed for their refresh.
		const taken = await PaymentModel.findById(paymentId, { orderId: 1 })
			.session(sessionFrom(context) ?? null)
			.lean<{ orderId?: string }>()
			.exec();
		await orderChanged(taken?.orderId, sessionFrom(context));
		return true;
	}

	/**
	 * One cap per payment (A-76, A-38): the claim is taken only while claimed + this refund stays within the amount paid,
	 * in one conditional update, so two copies refunding the same payment at once cannot both pass.
	 */
	async claimRefund(paymentId: string, paise: number, context: TransactionContext): Promise<boolean> {
		if (!Number.isInteger(paise) || paise <= 0) return false;
		const result = await PaymentModel.updateOne(
			{ _id: paymentId, $expr: { $lte: [{ $add: [CLAIMED_PAISE, paise] }, AMOUNT_PAISE] } },
			{ $inc: { refundClaimedPaise: paise } },
			{ session: sessionFrom(context) },
		).exec();
		return result.modifiedCount === 1;
	}

	async releaseRefund(paymentId: string, paise: number, context: TransactionContext): Promise<void> {
		if (!Number.isInteger(paise) || paise <= 0) return;
		await PaymentModel.updateOne(
			{ _id: paymentId },
			[{ $set: { refundClaimedPaise: { $max: [0, { $subtract: [CLAIMED_PAISE, paise] }] } } }],
			{ session: sessionFrom(context), updatePipeline: true },
		).exec();
	}

	/**
	 * Raises what has gone back by `paise` from the stored figure itself (never from a copy read earlier), capped at the
	 * amount paid, and marks the payment Refunded once all of it has gone. Copied value: `refundedINR` and the state follow
	 * the refund that moved them in this same transaction.
	 */
	async settleRefund(paymentId: string, paise: number, context: TransactionContext): Promise<OrderPayment> {
		const gone = { $min: [AMOUNT_PAISE, { $add: [REFUNDED_PAISE, paise] }] };
		const doc = await PaymentModel.findOneAndUpdate(
			{ _id: paymentId },
			[
				{ $set: { refundedGonePaise: gone } },
				{
					$set: {
						refundedINR: { $divide: ['$refundedGonePaise', 100] },
						state: { $cond: [{ $gte: ['$refundedGonePaise', AMOUNT_PAISE] }, 'refunded', '$state'] },
					},
				},
				{ $unset: 'refundedGonePaise' },
			],
			{ new: true, session: sessionFrom(context), updatePipeline: true },
		)
			.lean<OrdersBuildDoc>()
			.exec();
		const payment = paymentOf(doc);
		if (!payment) throw new Error('payment_not_found');
		await orderChanged(payment.orderId, sessionFrom(context));
		return payment;
	}

	async listGatewayReceived(from: string, to: string): Promise<OrderPayment[]> {
		return this.receivedBy('gateway', from, to);
	}

	async listCardReceived(from: string, to: string): Promise<OrderPayment[]> {
		return this.receivedBy('card', from, to);
	}

	async listMarkedReceived(from: string, to: string): Promise<OrderPayment[]> {
		return this.receivedBy(null, from, to);
	}

	/** One method's payments received between two days, or (null) those marked against a payment method row. */
	private async receivedBy(method: 'gateway' | 'card' | null, from: string, to: string): Promise<OrderPayment[]> {
		const docs = await PaymentModel.find({
			...(method ? { method } : { methodId: { $type: 'string' } }),
			state: { $in: ['received', 'refunded', 'partRefunded'] },
			receivedOn: { $gte: from, $lte: to },
		})
			// `receivedOn` isn't in the payment schema; without this, Mongoose would drop it from the filter.
			.setOptions({ strictQuery: false })
			.sort({ receivedOn: 1, _id: 1 })
			.session(joined())
			.lean<OrdersBuildDoc[]>()
			.exec();
		return docs.map((doc) => paymentOf(doc) as OrderPayment);
	}

	async save(payment: OrderPayment, context?: TransactionContext): Promise<OrderPayment> {
		const parsed = OrderPayment.parse(payment);
		// The refund cap is the database's own figure: a save from a copy read earlier never writes it back.
		const { _id, refundClaimedINR, ...rest } = toDoc(parsed) as OrdersBuildDoc & { refundClaimedINR?: number };
		void refundClaimedINR;
		const gatewayKey = parsed.gateway?.reference ? `${parsed.gateway.id}:${parsed.gateway.reference}` : null;
		// How the order was paid and what the gateway kept, in the Insights rows, are a copy of its payments: the order
		// is listed for their refresh in this same write.
		return withOrderListed(context, async (session) => {
			await PaymentModel.updateOne(
				{ _id },
				{
					$set: {
						...rest,
						gatewayKey,
						referenceKey: parsed.reference ? normalizeForSearch(parsed.reference) : null,
					},
				},
				{ upsert: true, session },
			).exec();
			return { answer: parsed, orderId: parsed.orderId };
		});
	}
}

export class MongoPaymentAttemptRepository implements PaymentAttemptRepository {
	async findById(id: string): Promise<PaymentAttempt | null> {
		const doc = fromDoc(await PaymentAttemptModel.findById(id).session(joined()).lean<OrdersBuildDoc>().exec());
		return doc ? PaymentAttempt.parse(doc) : null;
	}

	async listByOrder(orderId: string): Promise<PaymentAttempt[]> {
		const docs = await PaymentAttemptModel.find({ orderId })
			.sort({ createdAt: 1 })
			.session(joined())
			.lean<OrdersBuildDoc[]>()
			.exec();
		return docs.map((doc) => PaymentAttempt.parse(fromDoc(doc)));
	}

	async claim(attempt: PaymentAttempt): Promise<boolean> {
		const { _id, ...rest } = toDoc(PaymentAttempt.parse(attempt));
		const result = await PaymentAttemptModel.updateOne({ _id }, { $setOnInsert: rest }, { upsert: true })
			.exec()
			.catch((error: unknown) => {
				// Two upserts of one id at the same instant: the database lets the other one in.
				if ((error as { code?: number }).code !== 11000) throw error;
				return null;
			});
		return result?.upsertedCount === 1;
	}

	async save(attempt: PaymentAttempt, context?: TransactionContext): Promise<PaymentAttempt> {
		const parsed = PaymentAttempt.parse(attempt);
		const { _id, ...rest } = toDoc(parsed);
		await PaymentAttemptModel.updateOne(
			{ _id },
			{ $set: rest },
			{ upsert: true, session: sessionFrom(context) },
		).exec();
		return parsed;
	}

	async answered(
		id: string,
		from: readonly PaymentAttempt['state'][],
		answer: PaymentAttemptAnswer,
		context?: TransactionContext,
	): Promise<PaymentAttempt | null> {
		const doc = await PaymentAttemptModel.findOneAndUpdate(
			{ _id: id, state: { $in: [...from] } },
			{ $set: answer, $inc: { checks: 1 } },
			{ returnDocument: 'after', session: sessionFrom(context) },
		)
			.lean<OrdersBuildDoc>()
			.exec();
		return doc ? PaymentAttempt.parse(fromDoc(doc)) : null;
	}

	async refundAnswered(
		id: string,
		outcome: NonNullable<PaymentAttempt['refund']>['outcome'],
	): Promise<PaymentAttempt> {
		const doc = await PaymentAttemptModel.findOneAndUpdate(
			{ _id: id },
			{ $set: { 'refund.outcome': outcome } },
			{ returnDocument: 'after', session: joined() },
		)
			.lean<OrdersBuildDoc>()
			.exec();
		return PaymentAttempt.parse(fromDoc(doc));
	}

	async listDue(now: Date, limit: number): Promise<PaymentAttempt[]> {
		const docs = await PaymentAttemptModel.find({
			state: 'pending',
			nextCheckAt: { $type: 'string', $lte: now.toISOString() },
		})
			.sort({ nextCheckAt: 1 })
			.limit(limit)
			.lean<OrdersBuildDoc[]>()
			.exec();
		return docs.map((doc) => PaymentAttempt.parse(fromDoc(doc)));
	}
}

/**
 * A stored payment request as the port hands it out. The link is never read from the database: a row written before
 * links were worked out may still hold one until release step 0073 has blanked it, and it must not leave with the
 * request.
 */
function requestOf(doc: OrdersBuildDoc | null): PaymentRequest | null {
	const plain = fromDoc(doc);
	return plain ? PaymentRequest.parse({ ...plain, ourUrl: null }) : null;
}

export class MongoPaymentRequestRepository implements PaymentRequestRepository {
	async listByOrder(orderId: string): Promise<PaymentRequest[]> {
		const docs = await PaymentRequestModel.find({ orderId })
			.sort({ createdAt: 1 })
			.session(joined())
			.lean<OrdersBuildDoc[]>()
			.exec();
		return docs.map((doc) => requestOf(doc) as PaymentRequest);
	}

	async findById(id: string): Promise<PaymentRequest | null> {
		return requestOf(await PaymentRequestModel.findById(id).session(joined()).lean<OrdersBuildDoc>().exec());
	}

	async findByTokenHash(tokenHash: string): Promise<PaymentRequest | null> {
		return requestOf(
			await PaymentRequestModel.findOne({ tokenHash }).session(joined()).lean<OrdersBuildDoc>().exec(),
		);
	}

	async rekeyToken(id: string, from: string, to: string): Promise<boolean> {
		const result = await PaymentRequestModel.updateOne(
			{ _id: id, tokenHash: from },
			{ $set: { tokenHash: to, ourUrl: null } },
		).exec();
		return result.modifiedCount === 1;
	}

	async findByGatewayRequestId(gateway: string, gatewayRequestId: string): Promise<PaymentRequest | null> {
		return requestOf(
			await PaymentRequestModel.findOne({ gatewayKey: `${gateway}:${gatewayRequestId}` })
				.session(joined())
				.lean<OrdersBuildDoc>()
				.exec(),
		);
	}

	async save(request: PaymentRequest, context?: TransactionContext): Promise<PaymentRequest> {
		// The link is never stored, whatever the caller holds: it is worked out from the id when an answer needs it.
		const parsed = PaymentRequest.parse({ ...request, ourUrl: null });
		const { _id, tokenHash, ...rest } = toDoc(parsed);
		const gatewayKey = parsed.gatewayRequestId ? `${parsed.gateway}:${parsed.gatewayRequestId}` : null;
		await PaymentRequestModel.updateOne(
			{ _id },
			// The token's hash is written with the request's first save only (`rekeyToken` is the one later write), so a
			// save from a copy read before a new token was given cannot put the old hash back.
			{ $set: { ...rest, gatewayKey }, $setOnInsert: { tokenHash } },
			{ upsert: true, session: sessionFrom(context) },
		).exec();
		return parsed;
	}

	async listExpired(now: Date, limit: number): Promise<PaymentRequest[]> {
		// Not asked yet first, then the longest waiting: a link PayPal keeps open can't hold up the others (owner, 1 Dec).
		const docs = await PaymentRequestModel.find({ status: 'active', expiresAt: { $lte: now.toISOString() } })
			.sort({ lastCheckedAt: 1, expiresAt: 1 })
			.limit(limit)
			.lean<OrdersBuildDoc[]>()
			.exec();
		return docs.map((doc) => requestOf(doc) as PaymentRequest);
	}

	async listToAskAgain(now: Date, limit: number): Promise<PaymentRequest[]> {
		const docs = await PaymentRequestModel.find({
			status: { $ne: 'active' },
			askAgainAt: { $type: 'string', $lte: now.toISOString() },
		})
			.sort({ askAgainAt: 1 })
			.limit(limit)
			.lean<OrdersBuildDoc[]>()
			.exec();
		return docs.map((doc) => requestOf(doc) as PaymentRequest);
	}

	async change(
		id: string,
		from: readonly PaymentRequest['status'][] | null,
		set: PaymentRequestChange,
		context?: TransactionContext,
	): Promise<boolean> {
		const session = sessionFrom(context);
		const { gatewayRequestId } = set;
		// `gatewayKey` is worked out from the gateway and its own id: it is written with the id, in this same write. A
		// request's gateway never changes, so reading it first is safe.
		const row = gatewayRequestId
			? await PaymentRequestModel.findById(id)
					.session(session ?? null)
					.lean<OrdersBuildDoc>()
					.exec()
			: null;
		const result = await PaymentRequestModel.updateOne(
			{ _id: id, ...(from ? { status: { $in: [...from] } } : {}) },
			{ $set: { ...set, ...(row ? { gatewayKey: `${String(row['gateway'])}:${gatewayRequestId}` } : {}) } },
			{ session },
		).exec();
		return result.matchedCount === 1;
	}

	async addAttempts(id: string, attempts: PaymentRequest['attempts'], context?: TransactionContext): Promise<void> {
		for (const attempt of attempts) {
			const { gatewayReference } = attempt;
			await PaymentRequestModel.updateOne(
				{ _id: id, ...(gatewayReference ? { 'attempts.gatewayReference': { $ne: gatewayReference } } : {}) },
				{ $push: { attempts: attempt } },
				{ session: sessionFrom(context) },
			).exec();
		}
	}

	async addSend(id: string, send: PaymentRequest['sends'][number], context?: TransactionContext): Promise<void> {
		await PaymentRequestModel.updateOne(
			{ _id: id },
			{ $push: { sends: send } },
			{ session: sessionFrom(context) },
		).exec();
	}

	async claimCancel(id: string, holder: string, forMs: number): Promise<PaymentRequest | null> {
		const doc = await PaymentRequestModel.findOneAndUpdate(
			{
				_id: id,
				status: 'active',
				// Nobody holds it, or the holder's time ran out (database clock): a copy that stopped never blocks for ever.
				$or: [{ cancelClaimUntil: null }, { $expr: { $lt: ['$cancelClaimUntil', '$$NOW'] } }],
			},
			[{ $set: { cancelClaimBy: holder, cancelClaimUntil: { $add: ['$$NOW', forMs] } } }],
			{ returnDocument: 'after', updatePipeline: true },
		)
			.lean<OrdersBuildDoc>()
			.exec();
		return requestOf(doc);
	}

	async releaseCancel(id: string, holder: string): Promise<void> {
		await PaymentRequestModel.updateOne(
			{ _id: id, cancelClaimBy: holder },
			{ $set: { cancelClaimBy: null, cancelClaimUntil: null } },
		).exec();
	}

	async endActive(id: string, end: PaymentRequestEnd, context: TransactionContext): Promise<boolean> {
		const result = await PaymentRequestModel.updateOne(
			{ _id: id, status: 'active' },
			{ $set: { ...end, askAgainAt: new Date().toISOString() } },
			{ session: sessionFrom(context) },
		).exec();
		return result.modifiedCount === 1;
	}
}

export class MongoShipmentRepository implements ShipmentRepository {
	async listByOrder(orderId: string): Promise<Shipment[]> {
		const docs = await ShipmentModel.find({ orderId })
			.sort({ createdAt: 1 })
			.session(joined())
			.lean<OrdersBuildDoc[]>()
			.exec();
		return docs.map((doc) => Shipment.parse(fromDoc(doc)));
	}

	async save(shipment: Shipment, context?: TransactionContext): Promise<Shipment> {
		const parsed = Shipment.parse(shipment);
		const { _id, ...rest } = toDoc(parsed);
		await ShipmentModel.updateOne(
			{ _id },
			{ $set: { ...rest, trackingKey: normalizeForSearch(parsed.trackingNumber) } },
			{ upsert: true, session: sessionFrom(context) },
		).exec();
		return parsed;
	}

	/**
	 * The guarded save a parcel's end and its correction go through: the filter names the status the caller read, so the
	 * write lands only while the parcel is still there. A parcel saved before statuses has none: it reads Delivered
	 * with a delivery day and Shipped without, as `shipmentStatusOf` reads it. `status` and `deliveredOn` are declared
	 * on the schema, so the filter is never dropped.
	 */
	async saveIfStatus(shipment: Shipment, was: ShipmentStatus, context?: TransactionContext): Promise<boolean> {
		const parsed = Shipment.parse(shipment);
		const { _id, ...rest } = toDoc(parsed);
		const still: QueryFilter<OrdersBuildDoc> =
			was === 'shipped'
				? { $or: [{ status: 'shipped' }, { status: null, deliveredOn: null }] }
				: was === 'delivered'
					? { $or: [{ status: 'delivered' }, { status: null, deliveredOn: { $ne: null } }] }
					: { status: was };
		const result = await ShipmentModel.updateOne(
			{ _id, ...still },
			{ $set: { ...rest, trackingKey: normalizeForSearch(parsed.trackingNumber) } },
			{ session: sessionFrom(context) },
		).exec();
		return result.matchedCount === 1;
	}

	async courierNames(limit: number): Promise<string[]> {
		const names = (await ShipmentModel.distinct('courierName').exec()) as string[];
		return names
			.filter(Boolean)
			.sort((a, b) => a.localeCompare(b))
			.slice(0, limit);
	}

	async findByTrackingNumbers(trackingNumbers: readonly string[]): Promise<Shipment[]> {
		const keys = [...new Set(trackingNumbers.map((tracking) => normalizeForSearch(tracking)).filter(Boolean))];
		if (!keys.length) return [];
		const docs = await ShipmentModel.find({ trackingKey: { $in: keys } })
			.lean<OrdersBuildDoc[]>()
			.exec();
		return docs.map((doc) => Shipment.parse(fromDoc(doc)));
	}

	async listShippedBetween(from: string, to: string): Promise<Shipment[]> {
		const docs = await ShipmentModel.find({ shippedOn: { $gte: from, $lte: to } })
			.sort({ shippedOn: 1, createdAt: 1 })
			.lean<OrdersBuildDoc[]>()
			.exec();
		return docs.map((doc) => Shipment.parse(fromDoc(doc)));
	}

	async findByIds(ids: readonly string[]): Promise<Shipment[]> {
		if (!ids.length) return [];
		const docs = await ShipmentModel.find({ _id: { $in: [...ids] } })
			.lean<OrdersBuildDoc[]>()
			.exec();
		return docs.map((doc) => Shipment.parse(fromDoc(doc)));
	}
}

/* ---------------------------------------------------------------------------------------------- */
/* Businesses (the supplier record with the customer side)                                         */
/* ---------------------------------------------------------------------------------------------- */

/** A stored supplier row read as a business; older rows are suppliers only. */
export function toBusiness(doc: OrdersBuildDoc): Business {
	const row = doc as Record<string, unknown> & OrdersBuildDoc;
	const contacts =
		(row.contacts as unknown[] | undefined) ??
		(row.contactName || row.phone || row.email
			? [
					{
						id: `${doc._id}_contact`,
						// A row without a legal name fails Business.parse below whatever the contact is called.
						name: String(row.contactName ?? row.legalName),
						role: '',
						email: (row.email as string | null) ?? null,
						mobile: null,
						isAccounts: true,
					},
				]
			: []);
	return Business.parse({
		id: doc._id,
		legalName: row.legalName,
		tradeName: (row.tradeName as string | undefined) ?? (row.shortName as string | undefined) ?? '',
		businessType: row.businessType ?? 'other',
		kind: row.kind ?? null,
		gstin: row.gstin ?? null,
		pan: row.pan ?? null,
		stateCode: row.stateCode ?? '',
		stateName: row.stateName ?? '',
		// Every supplier row is saved with its address; an empty one could never pass the contract anyway.
		registeredAddress: row.address,
		abroad: row.abroad ?? null,
		addresses: row.addresses ?? [],
		contacts: contacts.map((contact) => ({
			...(contact as object),
			name: String((contact as { name?: unknown }).name || row.legalName),
		})),
		roles: row.roles ?? { supplier: true, customer: null },
		// The supplier's own fields, read only when all of them were saved (nothing is assumed for a missing one).
		supplier:
			supplierSideMissing(row).length === 0
				? { paymentTermsDays: row.paymentTermsDays, usesItemCodes: row.usesItemCodes, taxType: row.taxType }
				: null,
		setOff: row.setOff ?? { mode: 'never' },
		active: row.active ?? true,
		notes: row.notes ?? null,
		...(row.details ? { details: row.details } : {}),
		revision: row.businessRevision ?? 0,
		createdAt: row.createdAt ?? new Date(0).toISOString(),
		updatedAt: row.updatedAt ?? new Date(0).toISOString(),
	});
}

/** A business Create order offers: there, switched on, and a buyer. */
const BUYS_FROM_US = { deletedAt: null, active: { $ne: false }, 'roles.customer': { $type: 'object' } } as const;

export class MongoBusinessRepository implements BusinessRepository {
	async findById(id: string, context?: TransactionContext): Promise<Business | null> {
		const doc = await SupplierModel.findOne({ _id: id, deletedAt: null })
			.session(sessionFrom(context) ?? null)
			.lean<OrdersBuildDoc>()
			.exec();
		return doc ? toBusiness(doc) : null;
	}

	async list(
		query: BusinessListQuery,
	): Promise<{ items: Business[]; total: number; counts: Record<string, number> }> {
		const base: FilterQuery<OrdersBuildDoc> = { deletedAt: null };
		if (query.standing) base['roles.customer.standing'] = query.standing;
		if (query.zoneId) base['roles.customer.zoneId'] = query.zoneId;
		if (query.q) {
			const pattern = new RegExp(escapeRegex(query.q), 'i');
			base.$or = [
				{ legalName: pattern },
				{ shortName: pattern },
				{ tradeName: pattern },
				{ gstin: pattern },
				{ phone: pattern },
			];
		}
		const roleFilter = (role: string): FilterQuery<OrdersBuildDoc> => {
			const customer = { 'roles.customer': { $type: 'object' } };
			const supplier = { 'roles.supplier': { $ne: false } };
			if (role === 'customer') return { ...base, ...customer };
			if (role === 'supplier') return { ...base, ...supplier };
			if (role === 'both') return { ...base, ...customer, ...supplier };
			return base;
		};
		const filter = roleFilter(query.role);
		const skip = (query.page - 1) * query.pageSize;
		// The standing filters' own counts ignore the standing chosen now (bz01: Credit on hold, Blocked).
		const anyStanding: FilterQuery<OrdersBuildDoc> = { ...base };
		delete anyStanding['roles.customer.standing'];
		const [docs, total, all, customer, supplier, both, creditOnHold, blocked] = await Promise.all([
			SupplierModel.find(filter)
				.sort({ legalName: 1, _id: 1 })
				.skip(skip)
				.limit(query.pageSize)
				.lean<OrdersBuildDoc[]>()
				.exec(),
			SupplierModel.countDocuments(filter).exec(),
			SupplierModel.countDocuments(roleFilter('all')).exec(),
			SupplierModel.countDocuments(roleFilter('customer')).exec(),
			SupplierModel.countDocuments(roleFilter('supplier')).exec(),
			SupplierModel.countDocuments(roleFilter('both')).exec(),
			SupplierModel.countDocuments({ ...anyStanding, 'roles.customer.standing': 'creditOnHold' }).exec(),
			SupplierModel.countDocuments({ ...anyStanding, 'roles.customer.standing': 'blocked' }).exec(),
		]);
		return {
			items: docs.map(toBusiness),
			total,
			counts: { all, customer, supplier, both, creditOnHold, blocked },
		};
	}

	async searchBuyers(q: string, limit: number): Promise<Business[]> {
		const text = q.trim();
		const pattern = new RegExp(escapeRegex(text), 'i');
		const digits = text.replace(/\D/g, '');
		const or: FilterQuery<OrdersBuildDoc>[] = [
			{ legalName: pattern },
			{ shortName: pattern },
			{ tradeName: pattern },
			{ gstin: new RegExp(`^${escapeRegex(text.toUpperCase())}`) },
		];
		if (digits.length >= 4) {
			or.push(
				{ phone: new RegExp(escapeRegex(digits)) },
				{ 'contacts.mobile.number': new RegExp(escapeRegex(digits)) },
			);
		}
		const docs = await SupplierModel.find({ ...BUYS_FROM_US, $or: or })
			.sort({ legalName: 1 })
			.limit(limit)
			.lean<OrdersBuildDoc[]>()
			.exec();
		return docs.map(toBusiness);
	}

	async buyersByIds(ids: readonly string[]): Promise<Business[]> {
		const docs = await SupplierModel.find({ ...BUYS_FROM_US, _id: { $in: [...ids] } })
			.lean<OrdersBuildDoc[]>()
			.exec();
		return docs.map(toBusiness);
	}

	async save(business: Business, expectedRevision: number | null, context?: TransactionContext): Promise<Business> {
		const parsed = Business.parse(business);
		const session = sessionFrom(context);
		const accounts = parsed.contacts.find((contact) => contact.isAccounts) ?? parsed.contacts[0];
		// The supplier fields the purchases module reads stay in step with the business.
		const set: Record<string, unknown> = {
			legalName: parsed.legalName,
			shortName: parsed.tradeName,
			tradeName: parsed.tradeName,
			businessType: parsed.businessType,
			gstin: parsed.gstin,
			pan: parsed.pan,
			stateCode: parsed.stateCode,
			stateName: parsed.stateName,
			address: parsed.registeredAddress,
			abroad: parsed.abroad,
			addresses: parsed.addresses,
			contacts: parsed.contacts,
			contactName: accounts?.name ?? null,
			phone: accounts?.mobile ? `+${accounts.mobile.countryCallingCode} ${accounts.mobile.number}` : null,
			email: accounts?.email ?? null,
			roles: parsed.roles,
			// The party's GST kind, and the supplier's own fields while it has them: the same fields the Suppliers form
			// writes, so the purchases module reads one complete record whichever form saved it. A business that stops
			// selling to us keeps the terms it had (its old bills still read them); they are never blanked here.
			...(parsed.kind ? { kind: parsed.kind } : {}),
			...(parsed.supplier ?? {}),
			setOff: parsed.setOff,
			active: parsed.active,
			notes: parsed.notes,
			...(parsed.details ? { details: parsed.details } : {}),
			businessRevision: (expectedRevision ?? -1) + 1,
			updatedAt: parsed.updatedAt,
			deletedAt: null,
		};
		try {
			if (expectedRevision === null) {
				await SupplierModel.updateOne(
					{ _id: parsed.id },
					{ $set: { ...set, createdAt: parsed.createdAt } },
					{ upsert: true, session },
				).exec();
			} else {
				const result = await SupplierModel.updateOne(
					{
						_id: parsed.id,
						businessRevision: expectedRevision === 0 ? { $in: [0, null] } : expectedRevision,
					},
					{ $set: set },
					{ session },
				).exec();
				if (result.matchedCount === 0) throw new StaleRevisionError('business', parsed.id);
			}
		} catch (error) {
			// Two saves of one GSTIN at once: the one-party-per-GSTIN index lets one through; the other is told so.
			if (isGstinClash(error)) throw new GstinTakenError(parsed.gstin);
			throw error;
		}
		return { ...parsed, revision: (expectedRevision ?? -1) + 1 };
	}

	async countByZone(zoneId: string): Promise<number> {
		return SupplierModel.countDocuments({ deletedAt: null, 'roles.customer.zoneId': zoneId })
			.session(joined())
			.exec();
	}
}

/* ---------------------------------------------------------------------------------------------- */
/* Ledgers                                                                                         */
/* ---------------------------------------------------------------------------------------------- */

export class MongoLedgerRepository implements LedgerRepository {
	async append(entry: LedgerEntry, context?: TransactionContext): Promise<LedgerEntry> {
		const parsed = LedgerEntry.parse(entry);
		await LedgerEntryModel.create([toDoc(parsed)], { session: sessionFrom(context) });
		return parsed;
	}

	async balance(businessId: string, side: LedgerSide): Promise<number> {
		const [row] = await LedgerEntryModel.aggregate<{ total: number }>([
			{ $match: { businessId, side } },
			{ $group: { _id: null, total: { $sum: '$amountINR' } } },
		])
			.session(joined())
			.exec();
		return Math.round((row?.total ?? 0) * 100) / 100;
	}

	async balances(side: LedgerSide): Promise<Map<string, number>> {
		const rows = await LedgerEntryModel.aggregate<{ _id: string; total: number }>([
			{ $match: { side } },
			{ $group: { _id: '$businessId', total: { $sum: '$amountINR' } } },
		]).exec();
		return new Map(
			rows
				.map(({ _id, total }) => [_id, Math.round(total * 100) / 100] as const)
				.filter(([, total]) => total !== 0),
		);
	}

	async list(
		businessId: string,
		side: LedgerSide,
		range: { from?: string; to?: string; page: number; pageSize: number },
	): Promise<{ rows: LedgerEntry[]; total: number; openingINR: number }> {
		const at: Record<string, string> = {};
		if (range.from) at.$gte = firstMomentOf(range.from);
		if (range.to) at.$lt = firstMomentAfter(range.to);
		const filter: FilterQuery<OrdersBuildDoc> = { businessId, side, ...(Object.keys(at).length ? { at } : {}) };
		const skipped = (range.page - 1) * range.pageSize;
		const [docs, total, opening, earlier] = await Promise.all([
			LedgerEntryModel.find(filter)
				.sort({ at: 1, _id: 1 })
				.skip(skipped)
				.limit(range.pageSize)
				.lean<OrdersBuildDoc[]>()
				.exec(),
			LedgerEntryModel.countDocuments(filter).exec(),
			range.from
				? LedgerEntryModel.aggregate<{ total: number }>([
						{ $match: { businessId, side, at: { $lt: firstMomentOf(range.from) } } },
						{ $group: { _id: null, total: { $sum: '$amountINR' } } },
					]).exec()
				: Promise.resolve([] as Array<{ total: number }>),
			// A later page opens on the balance the pages before it closed on.
			skipped
				? LedgerEntryModel.aggregate<{ total: number }>([
						{ $match: filter },
						{ $sort: { at: 1, _id: 1 } },
						{ $limit: skipped },
						{ $group: { _id: null, total: { $sum: '$amountINR' } } },
					]).exec()
				: Promise.resolve([] as Array<{ total: number }>),
		]);
		const openingINR = Math.round(((opening[0]?.total ?? 0) + (earlier[0]?.total ?? 0)) * 100) / 100;
		return { rows: docs.map((doc) => LedgerEntry.parse(fromDoc(doc))), total, openingINR };
	}

	async findById(id: string): Promise<LedgerEntry | null> {
		const doc = fromDoc(await LedgerEntryModel.findById(id).lean<OrdersBuildDoc>().exec());
		return doc ? LedgerEntry.parse(doc) : null;
	}

	async findReversalOf(businessId: string, id: string, context?: TransactionContext): Promise<LedgerEntry | null> {
		const doc = fromDoc(
			await LedgerEntryModel.findOne({ businessId, reversalOf: id })
				.session(sessionFrom(context) ?? null)
				.lean<OrdersBuildDoc>()
				.exec(),
		);
		return doc ? LedgerEntry.parse(doc) : null;
	}

	async setOffsOf(businessIds: readonly string[]): Promise<LedgerEntry[]> {
		const docs = await LedgerEntryModel.find({
			businessId: { $in: [...businessIds] },
			side: 'receivable',
			kind: { $in: ['setOff', 'reversal'] },
		})
			.sort({ at: 1, _id: 1 })
			.session(joined())
			.lean<OrdersBuildDoc[]>()
			.exec();
		return docs.map((doc) => LedgerEntry.parse(fromDoc(doc)));
	}

	async forDocument(documentId: string, context?: TransactionContext): Promise<LedgerEntry[]> {
		const docs = await LedgerEntryModel.find({ documentId })
			.sort({ at: 1, _id: 1 })
			.session(sessionFrom(context) ?? null)
			.lean<OrdersBuildDoc[]>()
			.exec();
		return docs.map((doc) => LedgerEntry.parse(fromDoc(doc)));
	}
}

/* ---------------------------------------------------------------------------------------------- */
/* Settings kept as typed site settings, with a revision check                                     */
/* ---------------------------------------------------------------------------------------------- */

export class MongoDocumentNumberingRepository implements DocumentNumberingRepository {
	async get(): Promise<DocumentNumberingSettings> {
		const doc = await SiteSettingModel.findById('orders.numbering').lean<{ value?: unknown }>().exec();
		// Nothing saved yet: the accepted table. A saved record that no longer reads is refused, never replaced by the
		// defaults, which would print other formats with every lock gone (numbering review, 23 Dec 2026).
		if (!doc?.value) return DEFAULT_DOCUMENT_NUMBERING;
		const parsed = DocumentNumberingSettings.safeParse(doc.value);
		if (!parsed.success) throw new NumberingSettingsUnreadableError(parsed.error.message);
		return parsed.data;
	}

	async save(settings: DocumentNumberingSettings, expectedRevision: number): Promise<DocumentNumberingSettings> {
		return writeSetting('orders.numbering', DocumentNumberingSettings.parse(settings), expectedRevision);
	}

	async lock(type: string, context?: TransactionContext): Promise<void> {
		const exists = await SiteSettingModel.exists({ _id: 'orders.numbering' })
			.session(sessionFrom(context) ?? null)
			.exec();
		if (!exists) {
			await SiteSettingModel.updateOne(
				{ _id: 'orders.numbering' },
				{ $setOnInsert: { value: { ...DEFAULT_DOCUMENT_NUMBERING, lockedTypes: [type] } } },
				{ upsert: true, session: sessionFrom(context) },
			).exec();
			return;
		}
		await SiteSettingModel.updateOne(
			{ _id: 'orders.numbering' },
			{ $addToSet: { 'value.lockedTypes': type } },
			{ session: sessionFrom(context) },
		).exec();
	}
}

export class MongoOrderSettingsRepository implements OrderSettingsRepository {
	async get(): Promise<OrderSettings> {
		return orderSettingsInUse(await this.read());
	}

	async read(): Promise<OrderSettingsRead> {
		const doc = await SiteSettingModel.findById('orders.settings').lean<{ value?: unknown }>().exec();
		return readOrderSettings(doc?.value);
	}

	async save(settings: OrderSettings, expectedRevision: number): Promise<OrderSettings> {
		return writeSetting('orders.settings', OrderSettings.parse(settings), expectedRevision);
	}
}

/* ---------------------------------------------------------------------------------------------- */
/* Zones                                                                                           */
/* ---------------------------------------------------------------------------------------------- */

export class MongoPriceZoneRepository implements PriceZoneRepository {
	async list(): Promise<PriceZone[]> {
		const docs = await PriceZoneModel.find({}).sort({ code: 1 }).lean<OrdersBuildDoc[]>().exec();
		return docs.map((doc) => PriceZone.parse(fromDoc(doc)));
	}

	async findById(id: string): Promise<PriceZone | null> {
		const doc = fromDoc(await PriceZoneModel.findById(id).session(joined()).lean<OrdersBuildDoc>().exec());
		return doc ? PriceZone.parse(doc) : null;
	}

	async save(zone: PriceZone, expectedRevision: number | null): Promise<PriceZone> {
		const parsed = PriceZone.parse(zone);
		const next = { ...parsed, revision: (expectedRevision ?? -1) + 1 };
		const { _id, ...rest } = toDoc(next);
		if (expectedRevision === null) {
			await PriceZoneModel.create([{ _id, ...rest }], { session: sessionFrom() });
			return next;
		}
		const result = await PriceZoneModel.updateOne(
			{ _id, revision: expectedRevision },
			{ $set: rest },
			{ session: sessionFrom() },
		).exec();
		if (result.matchedCount === 0) throw new StaleRevisionError('zone', parsed.id);
		return next;
	}

	async hold(id: string): Promise<boolean> {
		// Nothing of the zone itself changed, so its revision and the time of its last change stay.
		const held = await PriceZoneModel.updateOne(
			{ _id: id, status: { $ne: 'archived' } },
			{ $inc: { claims: 1 } },
			{ session: sessionFrom() },
		).exec();
		return held.matchedCount > 0;
	}

	async delete(id: string): Promise<void> {
		await PriceZoneModel.deleteOne({ _id: id, system: { $ne: true } }, { session: sessionFrom() }).exec();
	}
}

/* ---------------------------------------------------------------------------------------------- */
/* Coupons                                                                                         */
/* ---------------------------------------------------------------------------------------------- */

const couponFromDoc = (doc: OrdersBuildDoc): Coupon => {
	const raw = fromDoc(doc) as Record<string, unknown>;
	delete raw.deletedAt;
	return Coupon.parse(raw);
};

/** One use row per coupon and order: the id itself is the once-only key. */
const useIdOf = (couponId: string, orderId: string): string => `${couponId}:${orderId}`;

export class MongoCouponRepository implements CouponRepository {
	async list(query: CouponListQuery, now: Date): Promise<CouponListResponse> {
		const open = earliestOpenEnd(now).toISOString();
		const base: FilterQuery<OrdersBuildDoc> = { deletedAt: null };
		if (query.q) {
			const pattern = new RegExp(escapeRegex(query.q), 'i');
			base.$or = [{ code: pattern }, { title: pattern }];
		}
		if (query.welcome) base.newsletterWelcome = true;
		const expired = { validUntil: { $ne: null, $lt: open } };
		const notExpired = { $or: [{ validUntil: null }, { validUntil: { $gte: open } }] };
		const byFilter = (name: string): FilterQuery<OrdersBuildDoc> => {
			if (name === 'on') return { $and: [base, { enabled: true }, notExpired] };
			if (name === 'off') return { $and: [base, { enabled: false }] };
			if (name === 'expired') return { $and: [base, expired] };
			return base;
		};
		const filter = byFilter(query.filter);
		const skip = (query.page - 1) * query.pageSize;
		const [docs, total, all, on, off, expiredCount] = await Promise.all([
			CouponModel.find(filter).sort({ code: 1 }).skip(skip).limit(query.pageSize).lean<OrdersBuildDoc[]>().exec(),
			CouponModel.countDocuments(filter).exec(),
			CouponModel.countDocuments(byFilter('all')).exec(),
			CouponModel.countDocuments(byFilter('on')).exec(),
			CouponModel.countDocuments(byFilter('off')).exec(),
			CouponModel.countDocuments(byFilter('expired')).exec(),
		]);
		return {
			items: docs.map((doc) => {
				const coupon = couponFromDoc(doc);
				return {
					id: coupon.id,
					code: coupon.code,
					title: coupon.title,
					kind: coupon.kind,
					value: coupon.value,
					capINR: coupon.capINR,
					combines: coupon.combines,
					enabled: coupon.enabled,
					usedCount: coupon.usedCount,
					totalUses: coupon.totalUses,
					validFrom: coupon.validFrom,
					validUntil: coupon.validUntil,
					newsletterWelcome: coupon.newsletterWelcome,
					appliesTo: coupon.scope.kind,
					expired: !!coupon.validUntil && coupon.validUntil < open,
				};
			}),
			total,
			counts: { all, on, off, expired: expiredCount },
		};
	}

	async findById(id: string): Promise<Coupon | null> {
		const doc = await CouponModel.findOne({ _id: id, deletedAt: null }).lean<OrdersBuildDoc>().exec();
		return doc ? couponFromDoc(doc) : null;
	}

	async findByCode(code: string): Promise<Coupon | null> {
		const doc = await CouponModel.findOne({ code: code.trim().toUpperCase(), deletedAt: null })
			.lean<OrdersBuildDoc>()
			.exec();
		return doc ? couponFromDoc(doc) : null;
	}

	async listUsable(channel: 'shop' | 'admin', now: Date): Promise<Coupon[]> {
		const nowIso = now.toISOString();
		const docs = await CouponModel.find({
			deletedAt: null,
			enabled: true,
			[`channels.${channel}`]: true,
			$and: [
				{ $or: [{ validFrom: null }, { validFrom: { $lte: nowIso } }] },
				{ $or: [{ validUntil: null }, { validUntil: { $gte: earliestOpenEnd(now).toISOString() } }] },
			],
		})
			.sort({ code: 1 })
			.lean<OrdersBuildDoc[]>()
			.exec();
		return docs.map(couponFromDoc);
	}

	async save(coupon: Coupon, expectedRevision: number | null): Promise<Coupon> {
		const parsed = Coupon.parse(coupon);
		const next = { ...parsed, revision: (expectedRevision ?? -1) + 1 };
		const { _id, ...rest } = toDoc(next);
		const session = sessionFrom();
		try {
			if (expectedRevision === null) {
				await CouponModel.create([{ _id, ...rest, deletedAt: null }], { session });
				return next;
			}
			const result = await CouponModel.updateOne(
				{ _id, revision: expectedRevision, deletedAt: null },
				{ $set: rest },
				{ session },
			).exec();
			if (result.matchedCount === 0) throw new StaleRevisionError('coupon', parsed.id);
			return next;
		} catch (error) {
			const duplicate = error as { code?: number; keyPattern?: Record<string, unknown> };
			if (duplicate?.code === 11000) {
				if (duplicate.keyPattern && 'newsletterWelcome' in duplicate.keyPattern)
					throw new WelcomeCouponTakenError();
				throw new DuplicateCouponCodeError(parsed.code);
			}
			throw error;
		}
	}

	async findWelcome(): Promise<Coupon | null> {
		const doc = await CouponModel.findOne({ newsletterWelcome: true, deletedAt: null }, null, { session: joined() })
			.lean<OrdersBuildDoc>()
			.exec();
		return doc ? couponFromDoc(doc) : null;
	}

	async clearWelcome(exceptId: string, by: string): Promise<string[]> {
		const session = sessionFrom();
		const docs = await CouponModel.find(
			{ newsletterWelcome: true, deletedAt: null, _id: { $ne: exceptId } },
			{ _id: 1, code: 1 },
			{ session },
		)
			.lean<OrdersBuildDoc[]>()
			.exec();
		if (docs.length) {
			await CouponModel.updateMany(
				{ _id: { $in: docs.map((doc) => doc._id) } },
				{
					$set: { newsletterWelcome: false, updatedBy: by, updatedAt: new Date().toISOString() },
					$inc: { revision: 1 },
				},
				{ session },
			).exec();
		}
		return docs.map((doc) => String(doc.code));
	}

	async setEnabled(ids: readonly string[], enabled: boolean, by: string): Promise<string[]> {
		const docs = await CouponModel.find({ _id: { $in: [...ids] }, deletedAt: null }, { _id: 1 })
			.session(sessionFrom() ?? null)
			.lean<OrdersBuildDoc[]>()
			.exec();
		const found = docs.map((doc) => doc._id);
		if (found.length) {
			await CouponModel.updateMany(
				{ _id: { $in: found } },
				{ $set: { enabled, updatedBy: by, updatedAt: new Date().toISOString() }, $inc: { revision: 1 } },
				{ session: sessionFrom() },
			).exec();
		}
		return found;
	}

	async delete(ids: readonly string[]): Promise<string[]> {
		const docs = await CouponModel.find({ _id: { $in: [...ids] }, deletedAt: null }, { _id: 1 })
			.session(sessionFrom() ?? null)
			.lean<OrdersBuildDoc[]>()
			.exec();
		const found = docs.map((doc) => doc._id);
		if (found.length) {
			await CouponModel.updateMany(
				{ _id: { $in: found } },
				{ $set: { deletedAt: new Date().toISOString(), enabled: false } },
				{ session: sessionFrom() },
			).exec();
		}
		return found;
	}

	/**
	 * MC-12: the order's use row first, then the count, in one transaction (the caller's, else one of its own). A use
	 * already counted for this order is found by its row and changes nothing; two settlers writing the row at the same
	 * moment conflict, and the one MongoDB retries finds the other's row. Past the limit, the error undoes the row.
	 *
	 * Every use writes the coupon itself, so two uses of one coupon never pass each other: the later one conflicts and is
	 * run again after the first has finished. The buyer's own rows are therefore counted after that write, when every
	 * use before this one is there to be read; no key of its own is needed for the limit per customer.
	 */
	async recordUse(
		couponId: string,
		buyerKey: string,
		orderId: string,
		context?: TransactionContext,
		held = false,
	): Promise<boolean> {
		const session = sessionFrom(context);
		if (!session)
			return new MongoTransactionManager().withTransaction((own) =>
				this.recordUse(couponId, buyerKey, orderId, own, held),
			);
		const id = useIdOf(couponId, orderId);
		if (await CouponUseModel.exists({ _id: id }).session(session).exec()) return false;
		await CouponUseModel.create([{ _id: id, couponId, buyerKey, orderId, at: new Date().toISOString(), held }], {
			session,
		});
		const updated = await CouponModel.findOneAndUpdate(
			{ _id: couponId, $or: [{ totalUses: null }, { $expr: { $lt: ['$usedCount', '$totalUses'] } }] },
			{ $inc: { usedCount: 1 } },
			{ session },
		)
			.lean<OrdersBuildDoc & { usesPerCustomer?: unknown }>()
			.exec();
		if (!updated) throw new CouponUsedUpError(couponId);
		// Read by the coupon's own shape, as the quote reads it: a coupon saved without the field has its default.
		const perBuyer = Coupon.shape.usesPerCustomer.parse(updated.usesPerCustomer);
		if (perBuyer !== null) {
			const theirs = await CouponUseModel.countDocuments({ couponId, buyerKey }).session(session).exec();
			if (theirs > perBuyer) throw new CouponUsedUpError(couponId, 'buyer');
		}
		return true;
	}

	/** Placed: the held row is spent in place, with no write to the coupon; a row let go earlier is counted again. */
	async keepUse(couponId: string, buyerKey: string, orderId: string, context?: TransactionContext): Promise<void> {
		const session = sessionFrom(context);
		if (!session)
			return new MongoTransactionManager().withTransaction((own) =>
				this.keepUse(couponId, buyerKey, orderId, own),
			);
		const id = useIdOf(couponId, orderId);
		const kept = await CouponUseModel.updateOne({ _id: id }, { $set: { held: false } }, { session }).exec();
		if (kept.matchedCount) return;
		await CouponUseModel.create(
			[{ _id: id, couponId, buyerKey, orderId, at: new Date().toISOString(), held: false }],
			{ session },
		);
		await CouponModel.updateOne({ _id: couponId }, { $inc: { usedCount: 1 } }, { session }).exec();
	}

	/** The row first: a second release finds none and leaves the count alone, so a use comes back once. */
	async releaseUse(couponId: string, orderId: string, context?: TransactionContext): Promise<boolean> {
		const session = sessionFrom(context);
		if (!session)
			return new MongoTransactionManager().withTransaction((own) => this.releaseUse(couponId, orderId, own));
		const gone = await CouponUseModel.deleteOne({ _id: useIdOf(couponId, orderId) }, { session }).exec();
		if (!gone.deletedCount) return false;
		await CouponModel.updateOne(
			{ _id: couponId, usedCount: { $gt: 0 } },
			{ $inc: { usedCount: -1 } },
			{ session },
		).exec();
		return true;
	}

	async heldUses(couponId: string, buyerKey: string): Promise<string[]> {
		const rows = await CouponUseModel.find({ couponId, buyerKey, held: true }, { orderId: 1 })
			.sort({ at: 1, _id: 1 })
			.lean<Array<{ orderId: string }>>()
			.exec();
		return rows.map((row) => row.orderId);
	}

	async usesBy(couponId: string, buyerKey: string): Promise<number> {
		return CouponUseModel.countDocuments({ couponId, buyerKey }).exec();
	}

	async usedOnOrders(couponId: string): Promise<boolean> {
		return Boolean(await CouponUseModel.exists({ couponId }).exec());
	}
}
