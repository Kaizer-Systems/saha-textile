import type { OrderLine, ParcelPiece, Shipment, ShipmentStatus } from '@saha-textile/contracts';

import { roundMoney } from '../pricing/money';

/**
 * Split shipments (owner OD11, 27 Nov). An order ships as one parcel by default; staff may split it into several,
 * each with its own status. The order keeps one status as a whole; it becomes Delivered only when every piece has
 * shipped and every parcel is delivered. Staff and a connected courier move a parcel through the same rule, so the
 * manual path and the courier path converge.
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
	/** Parcels not delivered yet. */
	undeliveredShipments: number;
	allShipped: boolean;
	allDelivered: boolean;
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
	const undeliveredShipments = shipments.filter((s) => shipmentStatusOf(s) !== 'delivered').length;
	return {
		orderItems,
		shippedItems,
		deliveredItems,
		unshippedLineIds,
		leftByLine,
		undeliveredShipments,
		allShipped: unshippedLineIds.length === 0,
		allDelivered: unshippedLineIds.length === 0 && undeliveredShipments === 0 && shipments.length > 0,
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

const PARCEL_RANK: Readonly<Record<ShipmentStatus, number>> = { shipped: 0, out_for_delivery: 1, delivered: 2 };

/** A parcel only moves forward: Shipped → Out for delivery → Delivered (Out for delivery may be skipped). */
export function parcelCanMove(from: ShipmentStatus, to: ShipmentStatus): boolean {
	return PARCEL_RANK[to] > PARCEL_RANK[from];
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
		...(tax ? { tax } : {}),
	};
}
