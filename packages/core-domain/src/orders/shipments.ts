import type { Shipment, ShipmentStatus } from '@saha-textile/contracts';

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
}

type ParcelShipment = Pick<Shipment, 'lineIds' | 'status' | 'deliveredOn'>;

/** A parcel's status; parcels saved before OD11 have none and read from their delivery day. */
export function shipmentStatusOf(shipment: Pick<Shipment, 'status' | 'deliveredOn'>): ShipmentStatus {
	return shipment.status ?? (shipment.deliveredOn ? 'delivered' : 'shipped');
}

/** The order's lines a parcel can hold. */
export function parcelLines<T extends ParcelLine>(lines: readonly T[]): (T & { lineId: string })[] {
	return lines.filter((line): line is T & { lineId: string } => !!line.lineId && line.role !== 'bundle');
}

export interface ShipmentProgress {
	/** Items on the order (pieces, by quantity). */
	orderItems: number;
	shippedItems: number;
	deliveredItems: number;
	/** Lines no parcel holds yet. */
	unshippedLineIds: string[];
	/** Parcels not delivered yet. */
	undeliveredShipments: number;
	allShipped: boolean;
	allDelivered: boolean;
}

/** How far the order's parcels have gone: "2 of 5 items shipped". */
export function shipmentProgress(lines: readonly ParcelLine[], shipments: readonly ParcelShipment[]): ShipmentProgress {
	const physical = parcelLines(lines);
	const shippedIn = new Map<string, ShipmentStatus>();
	for (const shipment of shipments) {
		const status = shipmentStatusOf(shipment);
		for (const lineId of shipment.lineIds) shippedIn.set(lineId, status);
	}
	let orderItems = 0;
	let shippedItems = 0;
	let deliveredItems = 0;
	const unshippedLineIds: string[] = [];
	for (const line of physical) {
		orderItems += line.quantity;
		const status = shippedIn.get(line.lineId);
		if (!status) unshippedLineIds.push(line.lineId);
		else {
			shippedItems += line.quantity;
			if (status === 'delivered') deliveredItems += line.quantity;
		}
	}
	const undeliveredShipments = shipments.filter((s) => shipmentStatusOf(s) !== 'delivered').length;
	return {
		orderItems,
		shippedItems,
		deliveredItems,
		unshippedLineIds,
		undeliveredShipments,
		allShipped: unshippedLineIds.length === 0,
		allDelivered: unshippedLineIds.length === 0 && undeliveredShipments === 0 && shipments.length > 0,
	};
}

/** Items in one parcel. */
export function itemsIn(lines: readonly ParcelLine[], lineIds: readonly string[]): number {
	const inParcel = new Set(lineIds);
	return parcelLines(lines).reduce((sum, line) => (inParcel.has(line.lineId) ? sum + line.quantity : sum), 0);
}

/** Why a new parcel can't take these lines: none picked, one not on the order, or one already in a parcel. */
export function parcelProblem(
	lines: readonly ParcelLine[],
	shipments: readonly ParcelShipment[],
	lineIds: readonly string[],
): 'noLines' | 'lineUnknown' | 'lineAlreadyShipped' | null {
	if (!lineIds.length) return 'noLines';
	const physical = new Set(parcelLines(lines).map((line) => line.lineId));
	if (lineIds.some((lineId) => !physical.has(lineId))) return 'lineUnknown';
	const shipped = new Set(shipments.flatMap((shipment) => shipment.lineIds));
	return lineIds.some((lineId) => shipped.has(lineId)) ? 'lineAlreadyShipped' : null;
}

const PARCEL_RANK: Readonly<Record<ShipmentStatus, number>> = { shipped: 0, out_for_delivery: 1, delivered: 2 };

/** A parcel only moves forward: Shipped → Out for delivery → Delivered (Out for delivery may be skipped). */
export function parcelCanMove(from: ShipmentStatus, to: ShipmentStatus): boolean {
	return PARCEL_RANK[to] > PARCEL_RANK[from];
}
