import type {
	Business,
	BusinessListQuery,
	Coupon,
	CouponListQuery,
	CouponListResponse,
	DocumentNumberingSettings,
	EDocumentByHandReason,
	EInvoiceRecord,
	EWayBillRecord,
	GeoCountry,
	GeoCountryDetail,
	LedgerEntry,
	LedgerSide,
	Order,
	OrderBuyer,
	OrderListQuery,
	OrderPayment,
	OrderSettings,
	OrderSettingsRead,
	PaymentAttempt,
	PaymentRequest,
	PinLookup,
	PriceZone,
	Shipment,
	ShipmentStatus,
	TaxInvoice,
} from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/**
 * Ports for the orders and checkout build (brief v2.1, approved 2026-11-20). Repositories persist
 * the records; the e-invoice and e-way bill ports have no adapter yet, so the admin falls back to
 * typing the details by hand; `InvoiceDocumentPolicy` is a seam with no implementation chosen (D8.6).
 */

/** Where the messages about an order go. */
export type BuyerContact = Pick<OrderBuyer, 'email' | 'mobile'>;

/** Refused because another save changed the record first (revision check). */
export class StaleRevisionError extends Error {
	constructor(
		readonly entity: string,
		readonly id: string,
		readonly changedBy: string | null = null,
		readonly changedAt: string | null = null,
	) {
		super(`${entity} ${id} was changed by another save`);
		this.name = 'StaleRevisionError';
	}
}

/**
 * Thrown when an order number (or its stripped form) or an idempotency key already exists, or when the same checkout
 * (`checkoutKey`) already made an order that is not cancelled.
 */
export class DuplicateOrderKeyError extends Error {
	constructor(readonly key: 'orderNumber' | 'idempotencyKey' | 'checkoutKey') {
		super(`Duplicate order ${key}`);
		this.name = 'DuplicateOrderKeyError';
	}
}

/** Thrown when a coupon has reached its total uses. */
export class CouponUsedUpError extends Error {
	/** `limit`: the coupon's uses in all, or this buyer's own uses of it. */
	constructor(
		readonly couponId: string,
		readonly limit: 'total' | 'buyer' = 'total',
	) {
		super(`Coupon ${couponId} has no uses left`);
		this.name = 'CouponUsedUpError';
	}
}

/** Thrown when a coupon code is already taken by another coupon. */
export class DuplicateCouponCodeError extends Error {
	constructor(readonly code: string) {
		super(`Coupon code ${code} is taken`);
		this.name = 'DuplicateCouponCodeError';
	}
}

/**
 * Two staff saved a welcome coupon at the same moment: the unique index let one win (consent brief, 23 Dec 2026), and
 * the other is told to reload.
 */
export class WelcomeCouponTakenError extends Error {
	constructor() {
		super('Another coupon became the welcome coupon at the same moment');
		this.name = 'WelcomeCouponTakenError';
	}
}

/** Extra search words and staff attention reasons kept beside an order (never part of the record). */
export interface OrderWriteMeta {
	/** References found elsewhere (tracking numbers, payment references) the order is found by. */
	searchExtras?: readonly string[];
	attention?: readonly string[];
	/**
	 * Shop checkout only, read when the order is created: the key of what the order was made from (core
	 * `checkoutOrderKeyText`, hashed). One order per key until that order is cancelled, whatever its amount, so Pay
	 * pressed in two tabs or taken by two servers makes one order. Kept as issued on purpose: it names the checkout the
	 * order came from and never follows the bag afterwards.
	 */
	checkoutKey?: string;
}

/** Orders as the admin works with them (the shop's reads stay on `OrderRepository`). */
export interface AdminOrderRepository {
	findById(id: string): Promise<Order | null>;
	/** Exact or message form (`ST-48213-90761` or `ST4821390761`). */
	findByNumber(number: string): Promise<Order | null>;
	findByIdempotencyKey(key: string): Promise<Order | null>;
	/**
	 * The shop order this checkout made that is not cancelled, if there is one (`OrderWriteMeta.checkoutKey`): waiting
	 * for payment, or placed already while its lines are still leaving the bag.
	 */
	findByCheckoutKey(key: string): Promise<Order | null>;
	/** The customer's orders that wait for payment and still keep pieces in stock (OD1), newest first; staff's too. */
	listKeepingPieces(customerId: string): Promise<Order[]>;
	/** The customer's own shop orders that wait for payment, newest first; one staff are to look at is left out. */
	listUnpaidOfShopper(customerId: string): Promise<Order[]>;
	/** Saves a new order; refuses a number that already exists (stripped form included). */
	create(
		order: Order,
		idempotencyKey: string | null,
		context?: TransactionContext,
		meta?: OrderWriteMeta,
	): Promise<Order>;
	/** Saves a change when `expectedRevision` still matches, raising the revision. */
	update(order: Order, expectedRevision: number, context?: TransactionContext, meta?: OrderWriteMeta): Promise<Order>;
	/**
	 * Newest first; the list's filter, search and date range applied on the server. `reach` (V-19, owner
	 * 2026-12-06): the store ids the user works for, or null for every store. Orders with no ship-from store yet
	 * stay in every list.
	 */
	list(query: OrderListQuery, reach?: readonly string[] | null): Promise<{ orders: Order[]; total: number }>;
	/** Count per list filter (and `toPack`) for the same search, range and reach. */
	counts(query: OrderListQuery, reach?: readonly string[] | null): Promise<Record<string, number>>;
	/** Orders a business has on account and not settled, oldest first. */
	listOpenOnAccount(
		businessId: string,
	): Promise<Array<{ orderId: string; orderNumber: string; dueINR: number; placedAt: string; dueOn: string | null }>>;
	/**
	 * A customer's orders that are not settled, oldest first (audit A-36): still on their way from the order to the
	 * buyer, or finished while money of the buyer's is still held on them or still to go back. A business account's
	 * orders are not the person's.
	 */
	listUnsettledOfCustomer(customerId: string): Promise<Order[]>;
	/** How many orders a customer has placed (first-order coupons). */
	countPlacedByCustomer(customerId: string): Promise<number>;
	/** Shop orders still waiting for payment whose 15-minute hold has run out (OD1), oldest first. */
	listHoldsEnded(now: Date, limit: number): Promise<Order[]>;
	/**
	 * Shop orders still waiting for payment whose Pay was last pressed at or before `cutoff` (older rows: made by then),
	 * leaving out any staff are to look at, oldest first: the ones the sweep cancels as not paid (owner, 2026-11-27).
	 * `after`: only orders made after it, so the sweep can page past orders it has to leave for now.
	 */
	listUnpaidShopOrders(cutoff: Date, limit: number, after?: string | null): Promise<Order[]>;
	/** Paid orders with a bought gift card not yet issued (brief "Gift cards", 7 Dec 2026), oldest first. */
	listGiftCardsToIssue?(limit: number): Promise<Order[]>;
	/**
	 * Placed orders of gift cards alone: each waits for its last card to go (NA-21). In order of their ids, a page at a
	 * time after `after`.
	 */
	listGiftCardOrdersPlaced?(limit: number, after: string | null): Promise<Order[]>;
	/**
	 * "Customer money we hold" (Order to Invoice brief, picture 20): orders that may still hold the customer's money, oldest
	 * first: money left from pieces a stock-out note left out and not settled yet, or something paid on an order not shipped,
	 * delivered, cancelled or returned (the report then leaves out the ones already invoiced).
	 */
	listHoldingCustomerMoney?(): Promise<Order[]>;
	/**
	 * Where held money waits (Order to Invoice brief, round 4, approved 23 Dec 2026): orders holding money for their buyer
	 * (left over above ₹0, not settled, not cancelled), oldest first; with `ownerId`, only that customer's or business
	 * account's (the wallet's owner: the business account for a business order, else the person's customer account).
	 */
	listMoneyHeld?(filter: { ownerId?: string | null }): Promise<Order[]>;
	/**
	 * Round 4, picture 32: paid orders no place was chosen for yet (routing left them to a manager), oldest first, at most
	 * `limit`.
	 */
	listWaitingForPlace?(limit: number): Promise<Order[]>;
	/**
	 * MC-11: the gift card round's claim on one order until `until`, so two API copies never issue its cards at the same
	 * moment. True for the one caller that took it; false while another copy's claim runs (an ended claim is taken over).
	 */
	claimGiftCardIssue(orderId: string, until: string, now: string): Promise<boolean>;
	/** Gives the claim back once its cards are issued, only while it is still the one taken until `until`. */
	releaseGiftCardIssue(orderId: string, until: string): Promise<void>;
	/**
	 * MC-12 (owner, 12 Dec 2026): marks that the after-placing steps of an order (bag cleared, coupons counted, gift cards
	 * issued, Order confirmed) are being run, with one conditional write. True only for the first caller; every other
	 * settler of the same payment (the gateway's return and its server notice, a second API copy) gets false.
	 */
	markPlacedEffects(orderId: string, at: string): Promise<boolean>;
	/**
	 * Copy check 9 (owner, 19 Dec 2026): a buyer renamed after ordering. Each of their orders keeps the name it was placed
	 * under, as issued, and is found by the new name too (and each of its words): added to the order's own search words,
	 * which later saves keep. Joins the caller's transaction when one is passed.
	 */
	addBuyerSearchName(
		buyer: { customerId: string } | { businessId: string },
		name: string,
		context?: TransactionContext,
	): Promise<void>;
	/**
	 * A business's new email and phone on its orders that aren't finished, where the order still had the old ones: the
	 * messages about them go there from now on. Joins the step that saves the business.
	 */
	moveBuyerContact(
		businessId: string,
		was: BuyerContact,
		is: BuyerContact,
		context?: TransactionContext,
	): Promise<void>;
}

/** What a gateway's answer writes on the attempt it was asked about; a field left out stays as it is stored. */
export type PaymentAttemptAnswer = Pick<PaymentAttempt, 'nextCheckAt' | 'lastCheckedAt' | 'updatedAt'> &
	Partial<Pick<PaymentAttempt, 'state' | 'gatewayReference' | 'failureReason' | 'reviewReason' | 'refund'>>;

/** The shop's payment attempts (one per press of Pay); see `PaymentAttempt`. */
export interface PaymentAttemptRepository {
	findById(id: string): Promise<PaymentAttempt | null>;
	listByOrder(orderId: string): Promise<PaymentAttempt[]>;
	/**
	 * Writes a new attempt, before its gateway is asked. The id counts the order's attempts, so of two presses at the same
	 * moment one writes it: false for the other, and nothing changes.
	 */
	claim(attempt: PaymentAttempt): Promise<boolean>;
	/** The whole attempt, by the press that started it. What a gateway says of it later goes through `answered`. */
	save(attempt: PaymentAttempt, context?: TransactionContext): Promise<PaymentAttempt>;
	/**
	 * Writes what a gateway's answer changes, and nothing else, while the attempt stands in one of the states `from`, and
	 * counts the check. Null when a newer answer has moved it on meanwhile: then nothing is written.
	 */
	answered(
		id: string,
		from: readonly PaymentAttempt['state'][],
		answer: PaymentAttemptAnswer,
		context?: TransactionContext,
	): Promise<PaymentAttempt | null>;
	/** Writes how the refund this attempt asked for ended, and nothing else. */
	refundAnswered(id: string, outcome: NonNullable<PaymentAttempt['refund']>['outcome']): Promise<PaymentAttempt>;
	/** Pending attempts whose next status enquiry is due, oldest first. */
	listDue(now: Date, limit: number): Promise<PaymentAttempt[]>;
}

export interface OrderPaymentRepository {
	listByOrder(orderId: string): Promise<OrderPayment[]>;
	findById(id: string): Promise<OrderPayment | null>;
	/**
	 * C-13: takes these payments for the payout being imported in this transaction: a write on the records every payout
	 * that pays them shares. A second import holding one of them waits, starts again and reads what the first one paid,
	 * so what was paid out is read after this, never before. Nothing of the payment itself changes. "Post them" takes it
	 * too before it posts a payment: `voidPayment` writes the same record, so a payment is never posted while it is
	 * taken back.
	 */
	claimForPayout(paymentIds: readonly string[], context: TransactionContext): Promise<void>;
	/** By the gateway's own payment id: a captured payment is recorded once, however often it is reported. */
	findByGatewayReference(gateway: string, reference: string): Promise<OrderPayment | null>;
	/** Gateway payments that came in between two days (Q10's check for payments no payout has paid). */
	listGatewayReceived(from: string, to: string): Promise<OrderPayment[]>;
	/** Card payments taken at a counter between two days (revision 6, C2: what a card machine's payout clears). */
	listCardReceived(from: string, to: string): Promise<OrderPayment[]>;
	/**
	 * Brief 26 revision 11 (K7, K9): payments marked against a Settings › Payment methods row and received between two
	 * days, at any place, for the day-end by machine and the payments report.
	 */
	listMarkedReceived(from: string, to: string): Promise<OrderPayment[]>;
	/** Never writes the refund cap (`refundClaimedINR`): only `claimRefund` and `releaseRefund` move it. */
	save(payment: OrderPayment, context?: TransactionContext): Promise<OrderPayment>;
	/**
	 * A-31: the payments recorded under a receipt's number (a business receipt's share of each order it settled),
	 * oldest first; joins the caller's transaction.
	 */
	listByReceiptNumber(receiptNumber: string, context?: TransactionContext): Promise<OrderPayment[]>;
	/**
	 * A-31: takes a received payment back ("Cheque bounced", "Receipt entered wrongly") by one guarded write: it goes
	 * to `void` with its mark only while it is still received and no refund has claimed or paid from it. True when
	 * this call did it; false when it no longer stands that way (someone took it back first, or a refund reached it):
	 * nothing is changed then. Two calls at once leave one.
	 */
	voidPayment(
		paymentId: string,
		voided: NonNullable<OrderPayment['voided']>,
		context: TransactionContext,
	): Promise<boolean>;
	/**
	 * One cap per payment, held by the database (audit verdict, 23 Dec 2026: A-76, A-38, RR-01): takes `paise` of the
	 * payment for a refund's intent in one guarded update, so what refunds have claimed never goes above what was paid,
	 * whoever else is refunding the same payment at that moment. False when it would: nothing was taken. Called in the
	 * transaction that saves the intent (a refund voucher "to send", a credit note's refund).
	 */
	claimRefund(paymentId: string, paise: number, context: TransactionContext): Promise<boolean>;
	/** Gives a claim back: a credit note refund the gateway refused, or one that was undone. Never below nothing. */
	releaseRefund(paymentId: string, paise: number, context: TransactionContext): Promise<void>;
	/**
	 * The money of a refund has gone: raises the payment's `refundedINR` by `paise` in one update (never from a copy
	 * read earlier) and marks it Refunded once all of it has gone. The payment as it then stands.
	 */
	settleRefund(paymentId: string, paise: number, context: TransactionContext): Promise<OrderPayment>;
}

/** How a live payment request ends in the shop itself: its money came, or a newer request takes its place. */
export type PaymentRequestEnd = { status: 'paid' } | { status: 'replaced'; replacedBy: string };

/** The fields of a saved request that change after its first save, each write naming only those it means to change. */
export type PaymentRequestChange = Partial<
	Pick<
		PaymentRequest,
		'status' | 'gatewayRequestId' | 'gatewayUrl' | 'lastCheckedAt' | 'askAgainAt' | 'gatewayCancelled'
	>
>;

export interface PaymentRequestRepository {
	listByOrder(orderId: string): Promise<PaymentRequest[]>;
	findById(id: string): Promise<PaymentRequest | null>;
	/** Our forwarding link: looked up by the token's hash, never the token. */
	findByTokenHash(tokenHash: string): Promise<PaymentRequest | null>;
	/**
	 * Gives the request the hash of a new link token, in one guarded write: only while it still has the hash the
	 * caller read (`from`). False when it no longer has: another caller changed it first, and the caller reads the
	 * request again. This and the first save are the only writes of the hash; `save` never changes it, so a save made
	 * from a copy read earlier cannot bring an old link back.
	 */
	rekeyToken(id: string, from: string, to: string): Promise<boolean>;
	findByGatewayRequestId(gateway: string, gatewayRequestId: string): Promise<PaymentRequest | null>;
	/**
	 * The request's first save (and a repair of the whole row). The link (`ourUrl`) is never stored: it is worked out from
	 * the request's id with a server key when an answer needs it. The token's hash is written when the request is first
	 * saved and by `rekeyToken` only. A later change goes through `change`, `addAttempts`, `addSend` or `endActive`: a
	 * save made from a copy read earlier would bring back what another caller has changed since.
	 */
	save(request: PaymentRequest, context?: TransactionContext): Promise<PaymentRequest>;
	/**
	 * Changes these fields alone, in one write, only while the request is in one of the statuses named (`from`; null:
	 * whatever it is). False when it is not, and nothing changes.
	 */
	change(
		id: string,
		from: readonly PaymentRequest['status'][] | null,
		set: PaymentRequestChange,
		context?: TransactionContext,
	): Promise<boolean>;
	/** Adds what the gateway reported to the request's history, each payment (`gatewayReference`) once. */
	addAttempts(id: string, attempts: PaymentRequest['attempts'], context?: TransactionContext): Promise<void>;
	/** Adds one message of ours sent about the request. */
	addSend(id: string, send: PaymentRequest['sends'][number], context?: TransactionContext): Promise<void>;
	/** Active requests whose expiry has passed, for the sweep: never asked first, then the longest since last asked. */
	listExpired(now: Date, limit: number): Promise<PaymentRequest[]>;
	/** Requests no longer active, or still being made, whose gateway is to be asked again by now (`askAgainAt`). */
	listToAskAgain(now: Date, limit: number): Promise<PaymentRequest[]>;
	/**
	 * Takes the right to end this request at its gateway (a cancel, or the pay page's wallet payment), so two API copies
	 * sent the same press call the gateway once (B1b's race test, 19 Dec 2026). One conditional write that only one caller wins: the request must still be
	 * active and nobody else may hold it, unless the holder's `forMs` ran out on the database's clock (a copy that
	 * stopped mid-cancel). The request as claimed, or null when another caller holds it or it is no longer active.
	 */
	claimCancel(id: string, holder: string, forMs: number): Promise<PaymentRequest | null>;
	/** Gives the claim back when the cancel did not go through, so a person can try again; only the holder's own. */
	releaseCancel(id: string, holder: string): Promise<void>;
	/**
	 * Ends a live request in the caller's transaction: `paid`, or `replaced` naming the newer one. One conditional
	 * write that only one caller wins: false when the request is no longer active, and nothing changes. The gateway's own
	 * link is still to be stopped, so the round asks about it next unless the caller has seen to it first.
	 */
	endActive(id: string, end: PaymentRequestEnd, context: TransactionContext): Promise<boolean>;
}

export interface ShipmentRepository {
	listByOrder(orderId: string): Promise<Shipment[]>;
	save(shipment: Shipment, context?: TransactionContext): Promise<Shipment>;
	/**
	 * Saves the parcel only while its stored status is still `was` (a parcel saved before statuses reads Delivered with
	 * a delivery day, Shipped without). False when it has moved on, and nothing is written: of two requests or two API
	 * copies ending one parcel at once, one saves and the other is told.
	 */
	saveIfStatus(shipment: Shipment, was: ShipmentStatus, context?: TransactionContext): Promise<boolean>;
	/** Courier names used before, for the Shipped popup's suggestions. */
	courierNames(limit: number): Promise<string[]>;
	/** Split-charge brief DB1: the parcels with these tracking numbers, as typed or in capitals. */
	findByTrackingNumbers(trackingNumbers: readonly string[]): Promise<Shipment[]>;
	/** MS1: parcels sent between two days (both inclusive), oldest first. */
	listShippedBetween(from: string, to: string): Promise<Shipment[]>;
	findByIds(ids: readonly string[]): Promise<Shipment[]>;
}

/** Businesses: the supplier record of the purchases module with the customer side added. */
export interface BusinessRepository {
	/** Read in the step it is called from, handed in or running. */
	findById(id: string, context?: TransactionContext): Promise<Business | null>;
	list(query: BusinessListQuery): Promise<{ items: Business[]; total: number; counts: Record<string, number> }>;
	/** Name, trade name, phone or GSTIN (the Create order picker). */
	searchBuyers(q: string, limit: number): Promise<Business[]>;
	/** Those of these ids the picker would offer. */
	buyersByIds(ids: readonly string[]): Promise<Business[]>;
	save(business: Business, expectedRevision: number | null, context?: TransactionContext): Promise<Business>;
	countByZone(zoneId: string): Promise<number>;
}

/** The two accounts of a business. Append-only: a mistake is undone by a reversing entry. */
export interface LedgerRepository {
	append(entry: LedgerEntry, context?: TransactionContext): Promise<LedgerEntry>;
	balance(businessId: string, side: LedgerSide): Promise<number>;
	/** Every business with a balance on one side, by its id. */
	balances(side: LedgerSide): Promise<Map<string, number>>;
	list(
		businessId: string,
		side: LedgerSide,
		range: { from?: string; to?: string; page: number; pageSize: number },
	): Promise<{ rows: LedgerEntry[]; total: number; openingINR: number }>;
	findById(id: string): Promise<LedgerEntry | null>;
	/**
	 * Every row written for one document (an order, a tax invoice), oldest first, on either side; joins the caller's
	 * transaction, so rows appended earlier in it are seen (OS-09: what an order still holds of the credit limit).
	 */
	forDocument(documentId: string, context?: TransactionContext): Promise<LedgerEntry[]>;
	/** The row of a business's account that turned this one round, if one did; joins the caller's transaction. */
	findReversalOf(businessId: string, id: string, context?: TransactionContext): Promise<LedgerEntry | null>;
	/**
	 * The set-offs on these businesses' customer accounts and every reversing row there, oldest first; joins the
	 * caller's transaction (core `standingSetOffRows` says which still stand).
	 */
	setOffsOf(businessIds: readonly string[]): Promise<LedgerEntry[]>;
}

export interface PriceZoneRepository {
	list(): Promise<PriceZone[]>;
	findById(id: string): Promise<PriceZone | null>;
	/** Saves with a revision check; a change of the rules raises the version. */
	save(zone: PriceZone, expectedRevision: number | null): Promise<PriceZone>;
	/**
	 * Holds the zone for the save that gives it to a business, in that save's step. Deleting it at the same moment meets
	 * the hold, so whichever comes later runs again with what the other saved. False when the zone is gone or archived.
	 */
	hold(id: string): Promise<boolean>;
	delete(id: string): Promise<void>;
}

export interface CouponRepository {
	list(query: CouponListQuery, now: Date): Promise<CouponListResponse>;
	findById(id: string): Promise<Coupon | null>;
	findByCode(code: string): Promise<Coupon | null>;
	/** Coupons this channel can offer now (the admin checkout's popup). */
	listUsable(channel: 'shop' | 'admin', now: Date): Promise<Coupon[]>;
	/**
	 * Saves with a revision check, joining the caller's transaction. A taken code throws `DuplicateCouponCodeError`; a
	 * second welcome coupon throws `WelcomeCouponTakenError`.
	 */
	save(coupon: Coupon, expectedRevision: number | null): Promise<Coupon>;
	/** The coupon holding the welcome mark, if any (consent brief, 23 Dec 2026). */
	findWelcome(): Promise<Coupon | null>;
	/**
	 * Takes the welcome mark off every coupon but `exceptId`, in the caller's transaction (saving another coupon with the
	 * mark moves it: the old one stays on as an ordinary coupon). Answers the codes it was taken from.
	 */
	clearWelcome(exceptId: string, by: string): Promise<string[]>;
	setEnabled(ids: readonly string[], enabled: boolean, by: string): Promise<string[]>;
	delete(ids: readonly string[]): Promise<string[]>;
	/**
	 * Takes a use for an order (MC-12, B-11): the order's use row is written first and the count raised in the same
	 * transaction, so a use this order already has changes nothing and answers false. Refuses past the coupon's uses in
	 * all or this buyer's own with `CouponUsedUpError`, writing nothing; two orders taking the last use at the same
	 * moment end with one. `held`: the order still waits for payment (core `couponUseWaits`), so the use is not spent yet.
	 */
	recordUse(
		couponId: string,
		buyerKey: string,
		orderId: string,
		context?: TransactionContext,
		held?: boolean,
	): Promise<boolean>;
	/**
	 * The order is placed, so its use is spent, whatever the coupon's limits say by now: a held use is held no longer, and
	 * one let go before the payment landed is counted again (the money was taken at the coupon's price).
	 */
	keepUse(couponId: string, buyerKey: string, orderId: string, context?: TransactionContext): Promise<void>;
	/** Gives the order's use back: its row goes and the count drops, together. False, and nothing changes, with none. */
	releaseUse(couponId: string, orderId: string, context?: TransactionContext): Promise<boolean>;
	/** Every use of this buyer, held ones too. */
	usesBy(couponId: string, buyerKey: string): Promise<number>;
	/** The orders of this buyer that still wait for payment and hold a use, oldest first. */
	heldUses(couponId: string, buyerKey: string): Promise<string[]>;
	usedOnOrders(couponId: string): Promise<boolean>;
}

/** Raised when the saved numbering settings cannot be read: numbers are refused rather than printed from the defaults. */
export class NumberingSettingsUnreadableError extends Error {
	constructor(readonly reason: string) {
		super(`The document numbering settings cannot be read: ${reason}`);
		this.name = 'NumberingSettingsUnreadableError';
	}
}

export interface DocumentNumberingRepository {
	/**
	 * The saved settings; the accepted defaults only while nothing was ever saved. A saved record that no longer reads
	 * throws `NumberingSettingsUnreadableError` (numbering review, 23 Dec 2026): falling back to the defaults would print
	 * other formats with every lock gone.
	 */
	get(): Promise<DocumentNumberingSettings>;
	save(settings: DocumentNumberingSettings, expectedRevision: number): Promise<DocumentNumberingSettings>;
	/** Marks a type locked the first time it issues a number (inside the posting transaction). */
	lock(type: string, context?: TransactionContext): Promise<void>;
}

export interface OrderSettingsRepository {
	/**
	 * The settings for whatever follows them; the starting values only while nothing was ever saved. A saved setting that
	 * cannot be read refuses with `OrderSettingsUnreadableError` when it is used, and only it: selling under the starting
	 * value would be selling under other rules than the owner's.
	 */
	get(): Promise<OrderSettings>;
	/** The same record for the people who look after it: what reads, and the names of what does not. */
	read(): Promise<OrderSettingsRead>;
	/** Saves over the revision read. A record whose revision cannot be read is at revision 0, so it can be put right. */
	save(settings: OrderSettings, expectedRevision: number): Promise<OrderSettings>;
}

/** Country, State and phone data from the repository's own data file. */
export interface GeoDataPort {
	countries(): Promise<GeoCountry[]>;
	country(code: string): Promise<GeoCountryDetail | null>;
	/**
	 * India Post directory; `deliverable` is null while no courier is connected. Null when the PIN
	 * directory is not loaded yet (no data.gov.in key): address checks then skip the PIN checks.
	 */
	pin(pin: string): Promise<PinLookup | null>;
	/** Mobile number lengths for a calling code (from libphonenumber's data). */
	mobileLengths(callingCode: string): Promise<number[] | null>;
	/** Full check of a phone number with libphonenumber's rules. */
	isValidMobile(callingCode: string, number: string): Promise<boolean>;
}

/* ---------------------------------------------------------------------------------------------- */
/* E-invoice and e-way bill (no adapter yet: the admin types the details)                          */
/* ---------------------------------------------------------------------------------------------- */

/**
 * `notConnected` with a `why`: there is a connection, and it could not be used this time (AE7). `raised` names the tax
 * invoice the portal was sent, the one the record is kept against.
 */
export type EDocumentOutcome<T> =
	| { kind: 'notConnected'; why?: EDocumentByHandReason }
	| { kind: 'raised'; record: T; invoice: Pick<TaxInvoice, 'id' | 'number' | 'date' | 'totalINR'> }
	| { kind: 'refused'; message: string };

export interface EInvoicePort {
	readonly connected: boolean;
	raise(order: Order): Promise<EDocumentOutcome<Omit<EInvoiceRecord, 'by' | 'at'>>>;
}

export interface EWayBillPort {
	readonly connected: boolean;
	raise(order: Order): Promise<EDocumentOutcome<Omit<EWayBillRecord, 'by' | 'at'>>>;
}

/** The ports with nothing connected: Raise falls back to the manual popup. */
export const NOT_CONNECTED_EINVOICE: EInvoicePort = { connected: false, raise: async () => ({ kind: 'notConnected' }) };
export const NOT_CONNECTED_EWAYBILL: EWayBillPort = { connected: false, raise: async () => ({ kind: 'notConnected' }) };

/* ---------------------------------------------------------------------------------------------- */
/* Invoice documents (D8.6 open: seam only)                                                        */
/* ---------------------------------------------------------------------------------------------- */

/**
 * How an order paid in a foreign currency with an Indian invoice address is invoiced: which
 * currency, and how many documents (D8.6, open with the owner and the CA). No implementation is
 * chosen: the order keeps both currency records, so any answer can be applied later.
 */
export interface InvoiceDocumentPolicy {
	readonly key: string;
	documentsFor(order: Order): Array<{ kind: 'taxInvoice' | 'receipt'; currency: string }>;
}

/* ---------------------------------------------------------------------------------------------- */
/* Payment requests: the gateway's own (CCAvenue Quick Invoice, PayPal Invoicing v2)              */
/* ---------------------------------------------------------------------------------------------- */

export interface CreatePaymentRequestInput {
	/** Ours, unique per request (`ST-48213-90761/Q1`); sent as the invoice / merchant reference. */
	reference: string;
	orderNumber: string;
	currency: string;
	/** Whole minor units. */
	amountMinor: number;
	customer: { name: string; email: string | null; mobile: { countryCallingCode: string; number: string } | null };
	validDays: number;
	/**
	 * £/$ links (owner, 1 Dec): the moment the request ends; the gateway's due date is that day in India. Absent:
	 * `validDays` from now.
	 */
	validUntil?: string;
	/** What the gateway shows the buyer beside the request; absent: "Order <number>". */
	note?: string;
	/** The gateway's own message wording (CCAvenue lets us pass the SMS text and email subject). */
	emailSubject: string;
	smsText: string | null;
	items: ReadonlyArray<{ name: string; quantity: number; unitAmountMinor: number }>;
}

export interface CreatedPaymentRequest {
	gatewayRequestId: string;
	/** The gateway's own link (payit.cc/…, paypal.com/invoice/…). */
	url: string;
	auditRecord: Readonly<Record<string, string>>;
}

/** A request found at its gateway by our number: its id and link as far as the gateway names them, and what it reports. */
export interface FoundPaymentRequest {
	gatewayRequestId: string | null;
	url: string | null;
	report: PaymentRequestStatusReport;
}

export interface PaymentRequestStatusReport {
	gatewayRequestId: string;
	/** `pending`: a payment the gateway is still processing (PayPal's PAYMENT_PENDING); neither paid nor open. */
	state: 'open' | 'pending' | 'paid' | 'partlyPaid' | 'cancelled' | 'expired' | 'unknown';
	payments: ReadonlyArray<{
		gatewayReference: string;
		amountMinor: number;
		currency: string;
		/** A full time (ISO 8601): an adapter whose gateway writes a day, or a time without its zone, makes it one. */
		at: string;
		method: string | null;
	}>;
	auditRecord: Readonly<Record<string, string>>;
}

/**
 * Where a gateway's own payment request reaches a contact, known before one is made (owner, 24 Dec 2026: a safeguard
 * only where the gateway truly requires it). `email` and `sms`: whether the gateway itself emails its request and texts
 * the mobile. `needs`: what it takes when it reaches neither: an email address (`email`: PayPal Invoicing sends no SMS),
 * or an email address or an Indian mobile (`emailOrIndianMobile`: CCAvenue's Quick Invoice texts 10-digit Indian mobiles
 * only). Our own pay-link SMS is not the gateway's: it carries our own link to a mobile in any country.
 */
export interface PaymentRequestReach {
	email: boolean;
	sms: boolean;
	needs: 'email' | 'emailOrIndianMobile';
}

/** A gateway that sends its own payment requests. */
export interface PaymentRequestPort {
	readonly gateway: 'ccavenue' | 'paypal';
	/**
	 * Whether `cancelPaymentRequest` really stops the gateway's own link. When it can't, the link can be paid until the
	 * days it was made for have run out, whatever happens to the request here.
	 */
	readonly stopsRequests: boolean;
	/** How the gateway's own request would reach this contact; a request it reaches by neither way is refused first. */
	requestReach(customer: Pick<CreatePaymentRequestInput['customer'], 'email' | 'mobile'>): PaymentRequestReach;
	createPaymentRequest(input: CreatePaymentRequestInput): Promise<CreatedPaymentRequest>;
	fetchPaymentRequestStatus(gatewayRequestId: string): Promise<PaymentRequestStatusReport>;
	/** Looks a request up by our own number, for one whose answer never came; null when the gateway shows none. */
	findPaymentRequest(asked: {
		reference: string;
		orderNumber: string;
		askedAt: string;
	}): Promise<FoundPaymentRequest | null>;
	cancelPaymentRequest(gatewayRequestId: string): Promise<void>;
}
