import type { Order, OrderLine, OrderStatus, ParcelPiece, Shipment, ShipmentStatus } from '@saha-textile/contracts';

import { roundMoney } from '../pricing/money';

/**
 * Split shipments (owner OD11, 27 Nov). An order ships as one parcel by default; staff may split it into several,
 * each with its own status. Staff and a connected courier move a parcel through the same rule, so the manual path
 * and the courier path converge.
 *
 * A parcel ends in one of three ways: delivered (with the buyer), returned (it came back to us undelivered) or lost
 * (the courier lost it, or damaged it on the way). The order keeps one status as a whole, worked out from its parcels
 * (`orderStatusFromParcels`): once every piece has left and no parcel is still on its way, the order is Delivered when
 * at least one parcel reached the buyer, and Not delivered when none did.
 */

/** A line as the parcels count it: sets' own lines carry nothing (their pieces are lines of their own). */
export interface ParcelLine {
	lineId?: string | undefined;
	quantity: number;
	role?: string | undefined;
	/** Pieces left out on a stock-out note (Order to Invoice brief): they never ship. */
	leftOut?: readonly { quantity: number }[] | undefined;
}

type ParcelShipment = Pick<Shipment, 'lineIds' | 'status' | 'deliveredOn'> & { pieces?: readonly ParcelPiece[] };

/** A parcel's status; parcels saved before OD11 have none and read from their delivery day. */
export function shipmentStatusOf(shipment: Pick<Shipment, 'status' | 'deliveredOn'>): ShipmentStatus {
	return shipment.status ?? (shipment.deliveredOn ? 'delivered' : 'shipped');
}

/** The ways a parcel ends without reaching the buyer. */
export type ParcelEndState = Extract<ShipmentStatus, 'returned' | 'lost'>;

/** The parcel came back to us or was lost: it never reached the buyer and goes no further. */
export function parcelEnded(status: ShipmentStatus): status is ParcelEndState {
	return status === 'returned' || status === 'lost';
}

/** The parcel is still with the courier: neither delivered, nor come back, nor lost. */
export function parcelOnTheWay(status: ShipmentStatus): status is 'shipped' | 'out_for_delivery' {
	return status === 'shipped' || status === 'out_for_delivery';
}

/** The order's lines a parcel can hold, each counted without its left-out pieces (a line left out whole holds none). */
export function parcelLines<T extends ParcelLine>(lines: readonly T[]): (T & { lineId: string })[] {
	return lines
		.filter((line): line is T & { lineId: string } => !!line.lineId && line.role !== 'bundle')
		.map((line) => {
			const out = (line.leftOut ?? []).reduce((sum, piece) => sum + piece.quantity, 0);
			return out ? { ...line, quantity: line.quantity - out } : line;
		})
		.filter((line) => line.quantity > 0);
}

/**
 * A parcel's pieces: how many of each line it holds. Parcels saved before quantities were recorded hold their lines
 * whole; a line the order no longer has counts for nothing.
 */
export function piecesOf(
	lines: readonly ParcelLine[],
	shipment: Pick<ParcelShipment, 'lineIds' | 'pieces'>,
): ParcelPiece[] {
	const quantities = new Map(parcelLines(lines).map((line) => [line.lineId, line.quantity]));
	const pieces = shipment.pieces?.length
		? shipment.pieces
		: shipment.lineIds.map((lineId) => ({ lineId, quantity: quantities.get(lineId) ?? 0 }));
	return pieces.filter((piece) => quantities.has(piece.lineId) && piece.quantity > 0);
}

export interface ShipmentProgress {
	/** Items on the order (pieces, by quantity). */
	orderItems: number;
	shippedItems: number;
	deliveredItems: number;
	/** Lines with pieces no parcel holds yet. */
	unshippedLineIds: string[];
	/** Pieces of each line still waiting for a parcel. */
	leftByLine: Record<string, number>;
	/** Parcels still on their way: not delivered, not come back, not lost. */
	undeliveredShipments: number;
	/** Parcels that came back or were lost. */
	endedShipments: number;
	allShipped: boolean;
	/** Every piece has left, no parcel is still on its way, and at least one parcel reached the buyer. */
	allDelivered: boolean;
	/** Every piece has left, no parcel is still on its way, and none reached the buyer (each came back or was lost). */
	noneDelivered: boolean;
}

/** How far the order's parcels have gone: "2 of 5 items shipped". */
export function shipmentProgress(lines: readonly ParcelLine[], shipments: readonly ParcelShipment[]): ShipmentProgress {
	const physical = parcelLines(lines);
	const shipped = new Map<string, number>();
	const delivered = new Map<string, number>();
	for (const shipment of shipments) {
		const done = shipmentStatusOf(shipment) === 'delivered';
		for (const piece of piecesOf(lines, shipment)) {
			shipped.set(piece.lineId, (shipped.get(piece.lineId) ?? 0) + piece.quantity);
			if (done) delivered.set(piece.lineId, (delivered.get(piece.lineId) ?? 0) + piece.quantity);
		}
	}
	let orderItems = 0;
	let shippedItems = 0;
	let deliveredItems = 0;
	const unshippedLineIds: string[] = [];
	const leftByLine: Record<string, number> = {};
	for (const line of physical) {
		const sent = Math.min(line.quantity, shipped.get(line.lineId) ?? 0);
		orderItems += line.quantity;
		shippedItems += sent;
		deliveredItems += Math.min(sent, delivered.get(line.lineId) ?? 0);
		leftByLine[line.lineId] = line.quantity - sent;
		if (sent < line.quantity) unshippedLineIds.push(line.lineId);
	}
	const statuses = shipments.map((s) => shipmentStatusOf(s));
	const undeliveredShipments = statuses.filter(parcelOnTheWay).length;
	const endedShipments = statuses.filter(parcelEnded).length;
	const closed = unshippedLineIds.length === 0 && undeliveredShipments === 0 && shipments.length > 0;
	return {
		orderItems,
		shippedItems,
		deliveredItems,
		unshippedLineIds,
		leftByLine,
		undeliveredShipments,
		endedShipments,
		allShipped: unshippedLineIds.length === 0,
		allDelivered: closed && endedShipments < shipments.length,
		noneDelivered: closed && endedShipments === shipments.length,
	};
}

/**
 * The order's status as its parcels make it. Only an order that has shipped is touched (an order with no parcel, or
 * one not yet shipped or cancelled, keeps its status):
 *
 * - every piece has left and no parcel is on its way: Delivered when at least one parcel reached the buyer (a parcel
 *   that came back or was lost beside it does not hold the order open), Not delivered when none did;
 * - otherwise something is still to come, so an order that read Delivered or Not delivered is Shipped again (a parcel
 *   set back to "on the way"), and an order on its way stays as it is.
 */
export function orderStatusFromParcels(
	status: OrderStatus,
	lines: readonly ParcelLine[],
	shipments: readonly ParcelShipment[],
): OrderStatus {
	const shipped =
		status === 'shipped' || status === 'out_for_delivery' || status === 'delivered' || status === 'not_delivered';
	if (!shipped || !shipments.length) return status;
	const progress = shipmentProgress(lines, shipments);
	if (progress.allDelivered) return 'delivered';
	if (progress.noneDelivered) return 'not_delivered';
	return status === 'delivered' || status === 'not_delivered' ? 'shipped' : status;
}

/**
 * What an order's parcels change on it once one of them moved, ended or was set back: its status as they now make it,
 * the step in its timeline, and the day it closed (none once it is open again). Null when its status stays.
 */
export function orderMovedByParcels(
	order: Pick<Order, 'status' | 'statusTimeline'> & { lines: readonly ParcelLine[] },
	shipments: readonly ParcelShipment[],
	at: string,
): Pick<Order, 'status' | 'statusTimeline' | 'closedAt'> | null {
	const status = orderStatusFromParcels(order.status, order.lines, shipments);
	if (status === order.status) return null;
	return {
		status,
		closedAt: status === 'delivered' || status === 'not_delivered' ? at : null,
		statusTimeline: [...order.statusTimeline, { status, at }],
	};
}

/**
 * OD11 version 5 (approved 29 Nov 2026): what the orders list filters Part shipped and Part delivered by, kept on the
 * order: pieces still waiting for a parcel, and pieces delivered. Null before the first parcel, so an order that hasn't
 * shipped is in neither filter.
 */
export function parcelStateOf(
	lines: readonly ParcelLine[],
	shipments: readonly ParcelShipment[],
): { waiting: number; delivered: number } | null {
	if (!shipments.length) return null;
	const progress = shipmentProgress(lines, shipments);
	return { waiting: progress.orderItems - progress.shippedItems, delivered: progress.deliveredItems };
}

/** Items in one parcel. */
export function itemsIn(lines: readonly ParcelLine[], shipment: Pick<ParcelShipment, 'lineIds' | 'pieces'>): number {
	return piecesOf(lines, shipment).reduce((sum, piece) => sum + piece.quantity, 0);
}

/**
 * The pieces a new parcel takes: the counts given; else the named lines with every piece still waiting; else every
 * piece still waiting (one parcel, the default). Lines given with 0 are left out.
 */
export function parcelPieces(
	lines: readonly ParcelLine[],
	shipments: readonly ParcelShipment[],
	picked: { lineIds?: readonly string[] | undefined; pieces?: readonly ParcelPiece[] | undefined },
): ParcelPiece[] {
	if (picked.pieces) return picked.pieces.filter((piece) => piece.quantity > 0);
	const left = shipmentProgress(lines, shipments).leftByLine;
	// Lines named whole keep a line with nothing left, so it is refused as already in a parcel.
	if (picked.lineIds) return picked.lineIds.map((lineId) => ({ lineId, quantity: left[lineId] ?? 0 }));
	return Object.entries(left).flatMap(([lineId, quantity]) => (quantity > 0 ? [{ lineId, quantity }] : []));
}

/**
 * Why a new parcel can't take these pieces: none picked, a line not on the order, or more of a line than is still
 * waiting (already in a parcel).
 */
export function parcelProblem(
	lines: readonly ParcelLine[],
	shipments: readonly ParcelShipment[],
	pieces: readonly ParcelPiece[],
): 'noLines' | 'lineUnknown' | 'lineAlreadyShipped' | null {
	if (!pieces.length) return 'noLines';
	const left = shipmentProgress(lines, shipments).leftByLine;
	if (pieces.some((piece) => !(piece.lineId in left))) return 'lineUnknown';
	const wanted = new Map<string, number>();
	for (const piece of pieces) wanted.set(piece.lineId, (wanted.get(piece.lineId) ?? 0) + piece.quantity);
	const tooMany = [...wanted].some(([lineId, quantity]) => {
		const here = left[lineId] as number;
		return here === 0 || quantity > here;
	});
	return tooMany ? 'lineAlreadyShipped' : null;
}

const PARCEL_RANK: Readonly<Record<'shipped' | 'out_for_delivery' | 'delivered', number>> = {
	shipped: 0,
	out_for_delivery: 1,
	delivered: 2,
};

/**
 * A parcel only moves forward: Shipped → Out for delivery → Delivered (Out for delivery may be skipped), and from
 * either step on the way it may end as come back or lost. A parcel that has ended (delivered, come back, lost) moves
 * nowhere: a wrong mark is put right by `parcelBackOnWay`, with a reason.
 */
export function parcelCanMove(from: ShipmentStatus, to: ShipmentStatus): boolean {
	if (!parcelOnTheWay(from)) return false;
	return parcelEnded(to) || PARCEL_RANK[to] > PARCEL_RANK[from];
}

/** What marks a parcel as come back or lost: the status, the day, and the line in its own history. */
export function parcelEndedAs(
	shipment: Shipment,
	to: ParcelEndState,
	on: { day: string; at: string; note: string | null },
): Shipment {
	return {
		...shipment,
		status: to,
		endedOn: on.day,
		events: [...shipment.events, { at: on.at, status: to, note: on.note }],
	};
}

/**
 * A parcel marked delivered, come back or lost by mistake goes back to "on the way": it reads Shipped again, its
 * delivery day and proof are taken off, and what it was marked as is kept on it with the reason. Null for a parcel
 * that is on its way already (nothing to put right).
 */
export function parcelBackOnWay(
	shipment: Shipment,
	why: { at: string; by: string | null; reason: string },
): Shipment | null {
	const from = shipmentStatusOf(shipment);
	if (parcelOnTheWay(from)) return null;
	return {
		...shipment,
		status: 'shipped',
		deliveredOn: null,
		endedOn: null,
		pod: null,
		corrections: [
			...shipment.corrections,
			{
				at: why.at,
				by: why.by,
				from,
				reason: why.reason,
				deliveredOn: shipment.deliveredOn,
				endedOn: shipment.endedOn,
				pod: shipment.pod,
			},
		],
		events: [...shipment.events, { at: why.at, status: 'shipped', note: why.reason }],
	};
}

/**
 * Why a parcel can't be set back to "on the way" yet: a credit note made for the parcel still stands (it gave the
 * buyer's money back, or will), or the buyer's return of pieces from it does. Each is undone first, on its own page.
 * A return made before returns named their parcel counts when it holds a line of this parcel.
 */
export function parcelBackOnWayProblem(
	shipment: Pick<Shipment, 'id' | 'lineIds'> & { pieces?: readonly ParcelPiece[] },
	standing: {
		/** The order's credit notes that still stand (`creditNoteStands`). */
		notes: ReadonlyArray<{ shipmentId: string | null }>;
		/** The order's returns that are not cancelled. */
		returns: ReadonlyArray<{ shipmentId: string | null; lines: ReadonlyArray<{ lineId: string }> }>;
	},
): 'parcel_has_credit_note' | 'parcel_has_return' | null {
	if (standing.notes.some((note) => note.shipmentId === shipment.id)) return 'parcel_has_credit_note';
	const held = new Set(shipment.pieces?.length ? shipment.pieces.map((piece) => piece.lineId) : shipment.lineIds);
	const returned = standing.returns.some((entry) =>
		entry.shipmentId ? entry.shipmentId === shipment.id : entry.lines.some((line) => held.has(line.lineId)),
	);
	return returned ? 'parcel_has_return' : null;
}

/** A share of an amount, to the paisa, half away from zero (owner's money rule, 19 Dec 2026). */
const share = (amount: number, part: number, whole: number): number => roundMoney((amount * part) / whole);

/**
 * OD11 Q2: a line keeps `quantity` of its pieces after the rest, still waiting for a parcel, were cancelled. Its money,
 * coupon and tax shrink by the same share; its unit prices stay. Null when no piece is left (the line goes).
 */
export function shrinkLine(line: OrderLine, quantity: number): OrderLine | null {
	if (quantity <= 0) return null;
	const tax = line.tax
		? {
				...line.tax,
				taxableINR: line.tax.taxableINR === null ? null : share(line.tax.taxableINR, quantity, line.quantity),
				taxINR: line.tax.taxINR === null ? null : share(line.tax.taxINR, quantity, line.quantity),
			}
		: undefined;
	return {
		...line,
		quantity,
		lineTotalINR: share(line.lineTotalINR, quantity, line.quantity),
		lineTotalPaid: share(line.lineTotalPaid, quantity, line.quantity),
		couponINR: share(line.couponINR, quantity, line.quantity),
		...(line.promoINR === undefined ? {} : { promoINR: share(line.promoINR, quantity, line.quantity) }),
		...(tax ? { tax } : {}),
	};
}
