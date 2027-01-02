import { LEGACY_ORDER_STATUS, OrderStatus } from '@saha-textile/contracts';

import { COLLECTION_NAMES } from '../collection-names';

/**
 * A unique index MongoDB can only build once the data allows it, so it is never declared on a schema: neither an API
 * start (`autoIndex`) nor the release's index step may fail on rows a person still has to put right. Its own release
 * step lists those rows first and builds the index only when there are none; until then the release goes on without
 * it. The index step neither builds nor drops a guarded index.
 */
export interface GuardedIndex {
	collection: string;
	name: string;
	key: Readonly<Record<string, 1>>;
	partialFilterExpression: Readonly<Record<string, unknown>>;
}

/**
 * MC-11 (owner, 12 Dec 2026): one live sold gift card per order line. A blocked or refunded card no longer counts, so
 * cancelling the extra card of a line issued twice (Customers › Gift cards › Block) lets the key be built.
 */
export const SOLD_CARD_LINE_KEY: GuardedIndex = {
	collection: COLLECTION_NAMES.GiftCard,
	name: 'sold_card_order_line',
	key: { orderId: 1, lineId: 1 },
	partialFilterExpression: { kind: 'sold', blocked: null, refundedAt: null },
};

/**
 * OS-05 (audit verdict, 23 Dec 2026): a line is invoiced once. One issued tax invoice per order line; a cancelled
 * invoice no longer counts. Two copies making an invoice for the same line at the same moment end with one invoice:
 * the other's insert is refused by this key, whatever each of them read before.
 */
export const INVOICED_LINE_KEY: GuardedIndex = {
	collection: COLLECTION_NAMES.TaxInvoice,
	name: 'issued_invoice_order_line',
	key: { orderId: 1, 'lines.lineId': 1 },
	partialFilterExpression: { status: 'issued' },
};

/**
 * Numbering review (23 Dec 2026, N8): a parcel's number (`ST-2612-482190/P1`) and a payment request's (`/Q1`) are the
 * order number and a count of the order's own. Each is given once within its order. The count is read before the save;
 * the save itself sits in the order's own guarded update, and this key is the database's word for the same rule.
 * Release step 0054 builds each once no order holds a number twice.
 */
export const ORDER_PARCEL_NUMBER_KEY: GuardedIndex = {
	collection: COLLECTION_NAMES.Shipment,
	name: 'order_parcel_number',
	key: { orderId: 1, number: 1 },
	partialFilterExpression: { number: { $type: 'string' } },
};

export const ORDER_REQUEST_NUMBER_KEY: GuardedIndex = {
	collection: COLLECTION_NAMES.PaymentRequest,
	name: 'order_request_number',
	key: { orderId: 1, number: 1 },
	partialFilterExpression: { number: { $type: 'string' } },
};

/** The key release step 0056 built before a challan named its line: one per month, section and CIN. */
export const TDS_CHALLAN_KEY_OF_SECTION = 'tds_challan_month_section_cin';

/**
 * A TDS challan stands once for its month, section, line, payees and CIN (the CIN as it is compared: `cinKey`, core
 * `challanCinKey`): a bank challan paying two lines of a section is recorded once for each. One that was undone no longer counts, so a challan recorded wrongly can be recorded again after
 * its undo. Two clicks, a retry or two copies of the API end with one challan and one payment entry: the second
 * insert is refused by this key and its entry leaves with its transaction. Release step 0056 fills `cinKey` on the
 * challans recorded before it was kept and builds the key once no month and section holds a CIN twice; step 0138
 * builds it where the older key of the whole section stands (`TDS_CHALLAN_KEY_OF_SECTION`), and drops that one.
 */
export const TDS_CHALLAN_KEY: GuardedIndex = {
	collection: COLLECTION_NAMES.TdsChallan,
	name: 'tds_challan_month_section_line_cin',
	key: { month: 1, code: 1, line: 1, payee: 1, cinKey: 1 },
	partialFilterExpression: { cinKey: { $type: 'string' }, undone: null },
};

/**
 * One login is linked to at most one employee. My attendance, a person's own calendar and their leave find the
 * employee by the login, so a login on two employees would answer for whichever is read first. The payroll service
 * refuses a login another employee already has; this key is the database's word for the same rule, so two saves at
 * the same moment end with one link and the other refused. Release step 0069 lists a login already linked to two
 * employees for a person and builds the key once there is none.
 */
export const EMPLOYEE_LOGIN_KEY: GuardedIndex = {
	collection: COLLECTION_NAMES.Employee,
	name: 'employee_login',
	key: { userId: 1 },
	partialFilterExpression: { userId: { $type: 'string' } },
};

/** Every stored order status but a cancelled one, older stored values included (`LEGACY_ORDER_STATUS`). */
export const STANDING_ORDER_STATUSES: readonly string[] = [
	...OrderStatus.options,
	...Object.keys(LEGACY_ORDER_STATUS),
].filter((status) => (LEGACY_ORDER_STATUS[status] ?? status) !== 'cancelled');

/**
 * One shop order per checkout, whatever its amount. Pay pressed in two tabs, pressed again after Back, or taken by two
 * API copies ends with one order, because the second insert meets this key. The checkout's key names the bag's own
 * lines, so the key holds from Pay until the order is cancelled: an order placed with nothing to pay, or paid, keeps it
 * while its lines are still leaving the bag, and a second Pay of that bag is answered with that order. Only a cancelled
 * order leaves it, so a bag whose order was cancelled can be bought again. Release step 0076 builds it once no checkout
 * holds two standing orders.
 */
export const CHECKOUT_ORDER_KEY: GuardedIndex = {
	collection: COLLECTION_NAMES.Order,
	name: 'shop_order_per_checkout',
	key: { checkoutKey: 1 },
	partialFilterExpression: { checkoutKey: { $type: 'string' }, status: { $in: STANDING_ORDER_STATUSES } },
};

/**
 * A-44 (audit): one payment has one payment dispute still to be decided, a draft or an open one, since each takes its
 * money out of the gateway's in the books. A case won or lost no longer counts, so a later one for the rest of the
 * payment can be recorded. Release step 0156 names the payments with two and builds the key once there are none.
 */
export const OPEN_DISPUTE_KEY: GuardedIndex = {
	collection: COLLECTION_NAMES.PaymentDispute,
	name: 'open_dispute_per_payment',
	key: { paymentId: 1 },
	partialFilterExpression: { status: { $in: ['draft', 'open'] } },
};

export const GUARDED_INDEXES: readonly GuardedIndex[] = [
	SOLD_CARD_LINE_KEY,
	INVOICED_LINE_KEY,
	ORDER_PARCEL_NUMBER_KEY,
	ORDER_REQUEST_NUMBER_KEY,
	TDS_CHALLAN_KEY,
	EMPLOYEE_LOGIN_KEY,
	CHECKOUT_ORDER_KEY,
	OPEN_DISPUTE_KEY,
];

/** The guarded index names of one collection. */
export function guardedIndexNames(collection: string, list: readonly GuardedIndex[] = GUARDED_INDEXES): Set<string> {
	return new Set(list.filter((index) => index.collection === collection).map((index) => index.name));
}
