import { Address, LEGACY_ORDER_STATUS, normalisePhone } from '@saha-textile/contracts';
import type {
	AdminUser,
	Cart,
	Category,
	Currency,
	Customer,
	Order,
	OrderBuyer,
	Product,
	Promotion,
} from '@saha-textile/contracts';
import { buyerPhoneFrom } from '@saha-textile/core-domain';

import type {
	AdminUserDoc,
	CartDoc,
	CategoryDoc,
	CurrencyDoc,
	CustomerDoc,
	OrderDoc,
	ProductDoc,
	PromotionDoc,
} from './models/index';

function iso(d?: Date): string | undefined {
	return d ? new Date(d).toISOString() : undefined;
}

function isoOrNull(d?: Date | null): string | null {
	return d ? new Date(d).toISOString() : null;
}

/** Maps the persisted lifecycle sub-document to the contract shape, filling defaults. */
function toProductLifecycle(doc: ProductDoc['lifecycle']): Product['lifecycle'] {
	return {
		liveAt: isoOrNull(doc?.liveAt),
		disabledAt: isoOrNull(doc?.disabledAt),
		discontinuedAt: isoOrNull(doc?.discontinuedAt),
		richDataPurgedAt: isoOrNull(doc?.richDataPurgedAt),
		statusReason: doc?.statusReason ?? null,
	};
}

export function toCategory(doc: CategoryDoc): Category {
	return {
		id: doc._id,
		name: doc.name as Category['name'],
		slug: doc.slug,
		parentId: doc.parentId ?? null,
		path: doc.path ?? [],
		ancestors: doc.ancestors ?? [],
		depth: doc.depth ?? 0,
		isBannerCollection: doc.isBannerCollection ?? false,
		displayOrder: doc.displayOrder ?? 0,
		hsnCode: doc.hsnCode ?? null,
		returnable: doc.returnable ?? true,
		...(doc.shipping ? { shipping: { ...doc.shipping } } : {}),
		description: doc.description ?? {},
		seo: doc.seo as Category['seo'],
		media: doc.media as Category['media'],
		updatedAt: iso(doc.updatedAt),
	};
}

export function toProduct(doc: ProductDoc): Product {
	return {
		id: doc._id,
		type: doc.type,
		sku: doc.sku,
		title: doc.title as Product['title'],
		slug: doc.slug,
		description: doc.description as Product['description'],
		shortDescription: doc.shortDescription ?? {},
		imageMode: doc.imageMode ?? 'simple',
		categoryIds: doc.categoryIds ?? [],
		tags: doc.tags ?? [],
		basePriceINR: doc.basePriceINR,
		media: { compound: [], altOverrides: {}, versions: {}, ...(doc.media ?? { gallery: [] }) } as Product['media'],
		attributes: (doc.attributes ?? []) as Product['attributes'],
		optionGroups: (doc.optionGroups ?? []) as Product['optionGroups'],
		variations: (doc.variations ?? []) as Product['variations'],
		addons: (doc.addons ?? []) as Product['addons'],
		relatedProductIds: doc.relatedProductIds ?? [],
		crossSellIds: doc.crossSellIds ?? [],
		upsellIds: doc.upsellIds ?? [],
		seo: doc.seo as Product['seo'],
		ratingsSummary: doc.ratingsSummary ?? { avg: 0, count: 0 },
		status: doc.status,
		lifecycle: toProductLifecycle(doc.lifecycle),
		madeToOrder: doc.madeToOrder ?? false,
		estimatedDeliveryText: (doc.estimatedDeliveryText ?? null) as Product['estimatedDeliveryText'],
		lowStockThreshold: doc.lowStockThreshold ?? null,
		lifetimeUnitsReceived: doc.lifetimeUnitsReceived ?? 0,
		featured: doc.featured ?? false,
		showOnShop: doc.showOnShop !== false,
		freeWith: (doc.freeWith ?? null) as Product['freeWith'],
		faqEnabled: doc.faqEnabled ?? false,
		videos: doc.videos ?? [],
		insightBadges: doc.insightBadges ?? [],
		pinnedBadges: doc.pinnedBadges ?? [],
		hiddenBadges: doc.hiddenBadges ?? [],
		backInStockAt: isoOrNull(doc.backInStockAt),
		replacementTarget: doc.replacementTarget ?? null,
		addonTemplateCode: doc.addonTemplateCode ?? null,
		sareeLengthM: doc.sareeLengthM ?? null,
		blousePieceM: doc.blousePieceM ?? null,
		addonPriceINR: doc.addonPriceINR ?? null,
		onSale: doc.onSale ?? false,
		shippingDefaults: doc.shippingDefaults ?? { weightGrams: null, lengthCm: null, widthCm: null, heightCm: null },
		...(doc.shippingCharges ? { shippingCharges: { ...doc.shippingCharges } } : {}),
		...(doc.freeShipping ? { freeShipping: true } : {}),
		hsnCode: doc.hsnCode ?? null,
		soldBy: doc.soldBy ?? 'piece',
		returnable: doc.returnable ?? null,
		shortestCutTenths: doc.shortestCutTenths ?? null,
		quickLengths: doc.quickLengths ?? [],
		widthInches: doc.widthInches ?? null,
		weightPerMetreGrams: doc.weightPerMetreGrams ?? null,
		createdAt: iso(doc.createdAt),
		updatedAt: iso(doc.updatedAt),
	};
}

export function toCurrency(doc: CurrencyDoc): Currency {
	return {
		code: doc._id,
		symbol: doc.symbol,
		enabled: doc.enabled,
		rateFromINR: doc.rateFromINR,
		paypalActive: doc.paypalActive ?? false,
		paypalPct: doc.paypalPct ?? 0,
		paypalFixed: doc.paypalFixed ?? 0,
		rateSetBy: doc.rateSetBy ?? null,
		rateSetById: doc.rateSetById ?? null,
		rateSetAt: doc.rateSetAt ? new Date(doc.rateSetAt).toISOString() : null,
		updatedAt: iso(doc.updatedAt),
	};
}

export function toPromotion(doc: PromotionDoc): Promotion {
	return {
		id: doc._id,
		name: doc.name,
		type: doc.type,
		value: doc.value,
		scope: doc.scope as Promotion['scope'],
		targetIds: doc.targetIds ?? [],
		couponCode: doc.couponCode ?? null,
		kind: doc.kind as Promotion['kind'],
		stackable: doc.stackable ?? false,
		priority: doc.priority ?? 0,
		startsAt: iso(doc.startsAt),
		endsAt: iso(doc.endsAt),
		conditions: doc.conditions ?? { minCartINR: 0, firstOrderOnly: false },
	};
}

export function toCart(doc: CartDoc): Cart {
	return {
		id: doc._id,
		userId: doc.userId ?? null,
		guestToken: doc.guestToken ?? null,
		currency: doc.currency ?? 'INR',
		lines: (doc.lines ?? []) as Cart['lines'],
		createdAt: iso(doc.createdAt),
		updatedAt: iso(doc.updatedAt),
	};
}

/** An older row's status read in today's words (pending → awaiting_payment, paid → placed, refunded → cancelled). */
const orderStatusOf = (status: unknown): Order['status'] =>
	(typeof status === 'string' && status in LEGACY_ORDER_STATUS
		? LEGACY_ORDER_STATUS[status]
		: status) as Order['status'];

/**
 * An order's buyer as stored, and the one place that knows two shapes of the phone. The till once saved it as the text
 * that was typed, through a cast, where every other writer saves the country's code and the number: such a text is read
 * into that shape here, so no reader meets it. One that can't be read as a number is given as `mobileAsTyped`, and is
 * saved so with the order's next save. Migration 0140 puts the stored ones right.
 */
export function toOrderBuyer(stored: unknown): Order['buyer'] {
	const buyer = stored as (Omit<OrderBuyer, 'mobile'> & { mobile?: OrderBuyer['mobile'] | string }) | undefined;
	return typeof buyer?.mobile === 'string'
		? { ...buyer, ...buyerPhoneFrom(buyer.mobile, normalisePhone) }
		: (buyer as Order['buyer']);
}

/**
 * Fills what an older row lacks and maps its first-list status, without rewriting the row. Not a
 * full parse: a row that predates a field must still read, so a malformed old row is not refused here.
 */
export function toOrder(doc: OrderDoc): Order {
	const row = doc as OrderDoc & Partial<Record<keyof Order, unknown>>;
	const lines = (doc.lines ?? []).map((line) =>
		line && typeof line === 'object'
			? {
					couponINR: 0,
					categoryIds: [],
					held: false,
					// Lines saved before sets existed read as products on their own (bundle builder brief E05).
					role: 'product',
					parentLineId: null,
					set: null,
					// A line saved without options (a staff order of a plain product) reads with none, so every
					// screen that lists a line's options can read them.
					attributes: {},
					addons: [],
					...(line as Record<string, unknown>),
				}
			: line,
	);
	const timeline = (doc.statusTimeline ?? []).map((event) =>
		event && typeof event === 'object'
			? { ...(event as Record<string, unknown>), status: orderStatusOf((event as { status?: unknown }).status) }
			: event,
	);
	return {
		id: doc._id,
		orderNumber: doc.orderNumber,
		userId: doc.userId ?? null,
		currency: doc.currency,
		locale: doc.locale ?? 'en',
		lines: lines as Order['lines'],
		subtotalINR: doc.subtotalINR,
		subtotalPaid: doc.subtotalPaid,
		shipping: doc.shipping as Order['shipping'],
		promotionsApplied: (doc.promotionsApplied ?? []) as Order['promotionsApplied'],
		totalINR: doc.totalINR,
		totalPaid: doc.totalPaid,
		gateway: doc.gateway as Order['gateway'],
		status: orderStatusOf(doc.status),
		statusTimeline: timeline as Order['statusTimeline'],
		channel: (row.channel ?? 'shop') as Order['channel'],
		createdBy: (row.createdBy ?? null) as Order['createdBy'],
		buyer: toOrderBuyer(row.buyer),
		addresses: row.addresses as Order['addresses'],
		currencyRecord: row.currencyRecord as Order['currencyRecord'],
		zone: (row.zone ?? null) as Order['zone'],
		coupons: (row.coupons ?? []) as Order['coupons'],
		// Gift cards bought on the order (brief "Gift cards", 7 Dec 2026); older orders have none.
		giftCards: (row.giftCards ?? []) as Order['giftCards'],
		balance: row.balance as Order['balance'],
		paymentStatus: (row.paymentStatus ?? 'unpaid') as Order['paymentStatus'],
		placedWith: (row.placedWith ?? null) as Order['placedWith'],
		onAccountDueOn: (row.onAccountDueOn ?? null) as Order['onAccountDueOn'],
		holdUntil: (row.holdUntil ?? null) as Order['holdUntil'],
		lastPayAt: (row.lastPayAt ?? null) as Order['lastPayAt'],
		paymentReview: (row.paymentReview ?? null) as Order['paymentReview'],
		openedAt: (row.openedAt ?? null) as Order['openedAt'],
		closedAt: (row.closedAt ?? null) as Order['closedAt'],
		eInvoice: (row.eInvoice ?? null) as Order['eInvoice'],
		eWayBill: (row.eWayBill ?? null) as Order['eWayBill'],
		/** Where the order ships from (accounts brief M1); null = not assigned. */
		shipsFromLocationId: (row.shipsFromLocationId ?? null) as Order['shipsFromLocationId'],
		history: (row.history ?? []) as Order['history'],
		packTicks: (row.packTicks ?? []) as Order['packTicks'],
		parcelState: (row.parcelState ?? null) as Order['parcelState'],
		// Order to Invoice brief: money left from pieces a stock-out note left out, and the parcel a new order made with
		// it travels in; older orders have neither.
		...(row.moneyLeft ? { moneyLeft: row.moneyLeft as Order['moneyLeft'] } : {}),
		// A-46: the payment disputes that hold the order; an order that never had one has none.
		...(row.disputeHolds ? { disputeHolds: row.disputeHolds as Order['disputeHolds'] } : {}),
		// The whole-rupee rule (owner, 19 Dec 2026): set when the order was placed under it; older orders have none.
		...(row.wholeRupees === true ? { wholeRupees: true } : {}),
		...(row.sameParcelAs ? { sameParcelAs: row.sameParcelAs as Order['sameParcelAs'] } : {}),
		// Date rules (Part 9): the day of an order keyed later; every other order has none.
		...(row.orderedOn ? { orderedOn: row.orderedOn as string } : {}),
		// The day the customer asked to have it shipped on or after; none is any day.
		...(row.shipOnOrAfter ? { shipOnOrAfter: row.shipOnOrAfter as string } : {}),
		// B10-PROMO: the promotional gift card money checkout took off the order, and what of it went back on a cancel or a
		// return; read back so a cancel can give it back. Older orders, and orders paid without it, have neither.
		...(row.giftCardDiscounts ? { giftCardDiscounts: row.giftCardDiscounts as Order['giftCardDiscounts'] } : {}),
		...(row.promoBacks ? { promoBacks: row.promoBacks as Order['promoBacks'] } : {}),
		// A counter bill's salesman (Salesman and commission brief): saved with the order and read back, so the bill
		// prints the name, a return finds whose commission to take back, and reports know who sold what. Orders not made
		// at a counter, and counter bills from before salesmen were kept, have none.
		...(row.salesman ? { salesman: row.salesman as Order['salesman'] } : {}),
		// The exchanges made on a counter bill, each under the key its page sent.
		// The buyer as it was before a change of its details the order took: receipts made before still name it so.
		...(row.buyerBefore ? { buyerBefore: row.buyerBefore as Order['buyerBefore'] } : {}),
		...(row.counterExchanges ? { counterExchanges: row.counterExchanges as Order['counterExchanges'] } : {}),
		revision: (row.revision ?? 0) as number,
		createdAt: iso(doc.createdAt),
		updatedAt: iso(doc.updatedAt),
	};
}

/**
 * The parts of a saved address that may be left out and are never null: read from the contract itself, so a part added
 * there is one here. `altMobile` is not among them: there, null is a value ("no second number").
 */
const LEFT_OUT_NEVER_NULL: ReadonlySet<string> = new Set(
	Object.entries(Address.shape)
		.filter(([, part]) => part.safeParse(undefined).success && !part.safeParse(null).success)
		.map(([name]) => name),
);

/**
 * A saved address with the parts it doesn't have left out, on the way in and on the way out. Addresses sit in one array
 * of free-form rows, where the driver writes an `undefined` part as null; a reader then meets a null the contract says
 * cannot be there, and the checkout refused such an address. Every write goes through this, and so does every read, for
 * the rows already stored with one.
 */
export function savedAddressOf<T extends Partial<Address>>(address: T): T {
	return Object.fromEntries(
		Object.entries(address).filter(
			([part, value]) => value !== undefined && !(value === null && LEFT_OUT_NEVER_NULL.has(part)),
		),
	) as T;
}

export function toCustomer(doc: CustomerDoc, identities: Customer['identities'] = []): Customer {
	return {
		id: doc._id,
		email: doc.email ?? null,
		emailVerified: doc.emailVerified ?? false,
		phone: doc.phone ?? null,
		phoneVerified: doc.phoneVerified ?? false,
		status: (doc.status as Customer['status']) ?? 'active',
		activatedAt: isoOrNull(doc.activatedAt),
		displayName: doc.displayName,
		identities,
		addresses: ((doc.addresses ?? []) as Customer['addresses']).map(savedAddressOf),
		contacts: (doc.contacts ?? []) as Customer['contacts'],
		savedSizes: (doc.savedSizes ?? []) as Customer['savedSizes'],
		measurementProfiles: (doc.measurementProfiles ?? []) as Customer['measurementProfiles'],
		guestCartId: doc.guestCartId ?? null,
		preferredLocale: doc.preferredLocale ?? 'en',
		consent: doc.consent as Customer['consent'],
		createdAt: iso(doc.createdAt),
		updatedAt: iso(doc.updatedAt),
	};
}

export function toAdminUser(doc: AdminUserDoc, pinConfigured = false): AdminUser {
	return {
		id: doc._id,
		email: doc.email ?? null,
		emailVerified: doc.emailVerified ?? false,
		username: doc.username ?? null,
		displayName: doc.displayName,
		phone: doc.phone ?? null,
		role: doc.role,
		status: (doc.status as AdminUser['status']) ?? 'active',
		pinConfigured,
		// A preference for a PIN means nothing without a PIN, so nothing reads it that way.
		preferredLoginMethod: pinConfigured
			? ((doc.preferredLoginMethod as AdminUser['preferredLoginMethod']) ?? 'password')
			: 'password',
		adminProfile: doc.adminProfile as AdminUser['adminProfile'],
		lastLoginAt: doc.lastLoginAt ? new Date(doc.lastLoginAt).toISOString() : null,
		createdAt: iso(doc.createdAt),
	};
}
