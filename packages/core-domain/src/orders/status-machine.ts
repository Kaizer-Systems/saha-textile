import type { AllowedNextStatus, OrderStatus, StatusBlockReason, StatusNeed } from '@saha-textile/contracts';

import { aboveEWayBillLimit } from '../edocs/eway-limit';

/**
 * The order status machine (brief st01–st05, concern K4; owner OD12 cancellation rules).
 *
 * The admin's status menu only shows what this answers: each next status with whether it is
 * allowed, why not, which fields it needs and what the customer will be told. Nothing outside the
 * machine moves an order's status.
 *
 * - Open → Awaiting payment (closed and waiting for money) or Placed (closed and paid / on account),
 *   or Cancelled.
 * - Awaiting payment → Placed (the gateway's confirmation, or staff recording the money), Cancelled.
 * - Placed → Processing → Packed → Shipped → (Out for delivery, from a connected courier only) → Delivered.
 * - Split shipments (OD11): Shipped once the first parcel leaves; Delivered only when every piece is in a parcel and,
 *   marked as a whole, at most one parcel is still on its way (the rest are marked parcel by parcel).
 * - Not delivered is never chosen from the menu: the parcels make it, when every piece has left and each parcel came
 *   back or was lost (`orderStatusFromParcels`). A parcel that came back or was lost beside a delivered one leaves the
 *   order Delivered. A parcel set back to "on the way" makes a Delivered or Not delivered order Shipped again.
 * - Packed needs a complete invoice address when the order needs one. While tax invoices are on, an order becomes Packed
 *   only through its stock-out notes (every piece on a tax invoice or left out), never by the menu's own step (OS-05).
 * - Cancelled: never after Shipped; made-to-order pieces not after Processing; ready pieces not after
 *   Packed (OD12, Processing = Accepted). OS-04 (owner: "after the invoice, always a credit note"): an order whose tax
 *   invoice stands is cancelled only together with its credit note (Cancel and refund), and that way it can still be
 *   cancelled once Packed, as long as no parcel has left. Pieces a stock-out note left out count for nothing here.
 * - A payment dispute or chargeback holds the order from Packed on (A-46): while it is open, and once it is lost until
 *   the order is paid again or staff let it go. A parcel already on its way still ends as it does.
 * - E-invoice / e-way bill before Shipped (`DEC-EDOCS-GATE`, block when required): the IRN on business
 *   orders while the e-invoice switch is on; the e-way bill for goods at or above the threshold.
 */

/** What the machine needs to know about an order. */
export interface StatusMachineOrder {
	status: OrderStatus;
	/** Business orders carry the e-documents block. */
	buyerKind: 'person' | 'business';
	invoiceAddressNeeded: boolean;
	/** Lines still on the order with a piece that may still go (a line left out whole on its note is not listed). */
	lines: ReadonlyArray<{ madeToOrder: boolean }>;
	/** OS-05: tax invoices are on and a piece is neither on a tax invoice nor left out, so Packed waits for its note. */
	invoiceFirst?: boolean;
	/**
	 * Owner, 23 Dec 2026: the Tax invoices switch is off and a piece is neither on a tax invoice nor left out. Packed
	 * then waits for the switch: a goods order is packed only by its stock-out notes' tax invoices, never by ticks.
	 */
	taxInvoicesOff?: boolean;
	/** OS-04: an issued tax invoice stands on the order. */
	invoiced?: boolean;
	/** Money settled enough to place: paid in full, cash on delivery or on account. */
	placeable: boolean;
	hasEInvoice: boolean;
	hasEWayBill: boolean;
	/** Value of the goods in rupees (the e-way bill threshold reads it). */
	goodsINR: number;
	/** Packed waits for every Pack list tick when the order holds a set or free items (brief E08). */
	packListIncomplete?: boolean;
	/** OD11: items in no parcel yet (Delivered waits for them). */
	unshippedItems?: number;
	/**
	 * OD11: parcels still on their way (Delivered as a whole delivers at most the one left; more are marked one by one).
	 * A parcel that came back or was lost is not on its way.
	 */
	undeliveredParcels?: number;
	/** A-46: a payment dispute holds the order (`disputeHoldReason`): it is neither packed nor sent. */
	disputeHold?: 'disputeOpen' | 'disputeLost' | null;
}

export interface StatusMachineSettings {
	outForDeliveryOnlyFromCourier: boolean;
	/** Business orders need the e-invoice IRN before Shipped while this is on (default on). */
	eInvoiceRequired: boolean;
	/**
	 * Goods above this value need the e-way bill number before Shipped (shop orders too): Rule 138's limit from RS-GST for
	 * the movement's day and State (`eWayBillLimitOn`); null with none in force (no e-way bill).
	 */
	eWayBillThresholdINR: number | null;
	/** True when a courier adapter is connected (none now). */
	courierConnected: boolean;
}

/** The order in which statuses run, for "before/after" questions. */
const RANK: Readonly<Record<OrderStatus, number>> = {
	open: 0,
	awaiting_payment: 1,
	placed: 2,
	processing: 3,
	packed: 4,
	shipped: 5,
	out_for_delivery: 6,
	delivered: 7,
	not_delivered: 8,
	cancelled: 99,
};

/** Statuses that can follow each status, before the guards. */
const NEXT: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
	open: ['awaiting_payment', 'placed', 'cancelled'],
	awaiting_payment: ['placed', 'cancelled'],
	placed: ['processing', 'cancelled'],
	processing: ['packed', 'cancelled'],
	packed: ['shipped', 'cancelled'],
	shipped: ['out_for_delivery', 'delivered'],
	out_for_delivery: ['delivered'],
	delivered: [],
	not_delivered: [],
	cancelled: [],
};

/** Everything the menu lists from a status: the next steps, plus later ones shown greyed with a reason. */
const SHOWN: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
	open: ['placed', 'awaiting_payment', 'cancelled'],
	awaiting_payment: ['placed', 'cancelled'],
	placed: ['processing', 'packed', 'cancelled'],
	processing: ['packed', 'shipped', 'cancelled'],
	packed: ['shipped', 'delivered', 'cancelled'],
	shipped: ['out_for_delivery', 'delivered', 'cancelled'],
	out_for_delivery: ['delivered'],
	delivered: [],
	not_delivered: [],
	cancelled: [],
};

/** What the customer is told when an order reaches a status (template names; Communications switches decide channels). */
export const STATUS_MESSAGES: Readonly<Record<OrderStatus, readonly string[]>> = {
	open: [],
	awaiting_payment: [],
	placed: ['order_confirmed'],
	processing: [],
	packed: [],
	shipped: ['order_shipped'],
	out_for_delivery: [],
	delivered: ['order_delivered'],
	// No message of its own: the buyer hears of a parcel that came back or was lost with its credit note and refund.
	not_delivered: [],
	cancelled: ['order_cancelled'],
};

const NEEDS: Readonly<Partial<Record<OrderStatus, readonly StatusNeed[]>>> = {
	shipped: ['courier', 'trackingNumber'],
	delivered: ['deliveredOn'],
	cancelled: ['cancelReason'],
};

/** Whether the goods' value is above Rule 138's limit in force (`aboveEWayBillLimit`; none in force: no e-way bill). */
export function eWayBillGateReached(
	order: Pick<StatusMachineOrder, 'goodsINR'>,
	settings: Pick<StatusMachineSettings, 'eWayBillThresholdINR'>,
): boolean {
	return aboveEWayBillLimit(order.goodsINR, settings.eWayBillThresholdINR);
}

/** Whether this order needs an e-invoice IRN or an e-way bill before it ships. */
export function eDocumentsRequired(order: StatusMachineOrder, settings: StatusMachineSettings): boolean {
	return (settings.eInvoiceRequired && order.buyerKind === 'business') || eWayBillGateReached(order, settings);
}

/** True while a required e-document is missing. */
export function eDocumentsMissing(order: StatusMachineOrder, settings: StatusMachineSettings): boolean {
	const irnMissing = settings.eInvoiceRequired && order.buyerKind === 'business' && !order.hasEInvoice;
	const ewbMissing = eWayBillGateReached(order, settings) && !order.hasEWayBill;
	return irnMissing || ewbMissing;
}

/** Why a status that does not follow `from` can't be chosen. */
function offListReason(to: OrderStatus, from: OrderStatus): StatusBlockReason {
	if (to === 'cancelled') return 'alreadyShipped';
	if (to === 'shipped' || to === 'out_for_delivery') return 'packFirst';
	if (to === 'delivered') return 'shipFirst';
	if (to === 'packed') return from === 'open' || from === 'awaiting_payment' ? 'notPaid' : 'packFirst';
	return 'packFirst';
}

function blockFor(
	to: OrderStatus,
	order: StatusMachineOrder,
	settings: StatusMachineSettings,
	how: MoveOptions = {},
): StatusBlockReason | null {
	const from = order.status;
	// NA-21: an order of gift cards alone has nothing to pack; it is delivered when its last card has gone.
	if (from === 'placed' && to !== 'cancelled' && order.lines.length === 0) return 'giftCardsOnly';
	if (!NEXT[from].includes(to)) return offListReason(to, from);
	if (to === 'placed' && !order.placeable) return 'notPaid';
	if (to === 'placed' && from === 'open' && order.lines.length === 0) return 'closeOpenOrderFirst';
	if ((to === 'packed' || to === 'shipped') && order.disputeHold) return order.disputeHold;
	if (to === 'packed' && order.invoiceAddressNeeded) return 'addInvoiceAddressFirst';
	if (to === 'packed' && order.taxInvoicesOff) return 'taxInvoicesOff';
	if (to === 'packed' && order.invoiceFirst) return 'invoiceFirst';
	if (to === 'packed' && order.packListIncomplete) return 'packListIncomplete';
	if (to === 'out_for_delivery' && settings.outForDeliveryOnlyFromCourier && !settings.courierConnected)
		return 'onlyFromCourier';
	if (to === 'shipped' && eDocumentsMissing(order, settings)) return 'eDocumentsMissing';
	if (to === 'delivered' && (order.unshippedItems ?? 0) > 0) return 'piecesNotShipped';
	if (to === 'delivered' && (order.undeliveredParcels ?? 0) > 1) return 'parcelsNotDelivered';
	// Cancelled follows only statuses before Shipped (NEXT), so a shipped order never gets here.
	if (to === 'cancelled') {
		// OS-04: with a tax invoice standing, only the step that also makes its credit note may cancel; that step may
		// cancel ready pieces once Packed too, since they go back into stock on the note.
		if (order.invoiced && !how.withCreditNote) return 'cancelNeedsCreditNote';
		if (RANK[from] > RANK.processing && order.lines.some((line) => !line.madeToOrder) && !order.invoiced)
			return 'readyPastPacked';
		if (RANK[from] >= RANK.processing && order.lines.some((line) => line.madeToOrder)) {
			// Made-to-order pieces can't be cancelled once accepted (Processing).
			return 'madeToOrderPastProcessing';
		}
	}
	return null;
}

/**
 * The menu for an order: each status it lists, allowed or not, with the fields it needs and what
 * the customer will be told. Out for delivery is left out entirely while it can only come from a
 * courier and none is connected.
 */
export function allowedNextStatuses(order: StatusMachineOrder, settings: StatusMachineSettings): AllowedNextStatus[] {
	const shown = SHOWN[order.status].filter(
		(to) => !(to === 'out_for_delivery' && settings.outForDeliveryOnlyFromCourier && !settings.courierConnected),
	);
	return shown.map((to) => {
		const reason = blockFor(to, order, settings);
		const needs = [...(NEEDS[to] ?? [])];
		if (to === 'shipped' && eDocumentsRequired(order, settings)) needs.push('eDocuments');
		return { to, allowed: reason === null, reason, needs, warning: null, tells: [...STATUS_MESSAGES[to]] };
	});
}

/** How a move is being made. */
export interface MoveOptions {
	/** OS-04: the cancel makes the credit note for every invoiced piece in its own transaction (Cancel and refund). */
	withCreditNote?: boolean;
}

/** Whether one move is allowed (the server checks this on every status change). */
export function canMoveTo(
	order: StatusMachineOrder,
	to: OrderStatus,
	settings: StatusMachineSettings,
	how: MoveOptions = {},
): { allowed: true } | { allowed: false; reason: StatusBlockReason } {
	const reason = blockFor(to, order, settings, how);
	return reason ? { allowed: false, reason } : { allowed: true };
}

/**
 * Whether a step was asked from a status the order (or a parcel) is no longer at: the Update status pop-up sends the
 * status it was opened on, so a tab left open never moves an order on from where it used to be (owner, 23 Dec 2026).
 * Nothing sent (a courier's own message, a caller that asks no step from a page): never stale.
 */
export function movedSince<S extends string>(now: S, openedOn: S | null | undefined): boolean {
	return openedOn !== null && openedOn !== undefined && openedOn !== now;
}

/** True once the order has left the stage where its pieces can still change. */
export function isPastStatus(status: OrderStatus, than: OrderStatus): boolean {
	return status !== 'cancelled' && RANK[status] > RANK[than];
}
