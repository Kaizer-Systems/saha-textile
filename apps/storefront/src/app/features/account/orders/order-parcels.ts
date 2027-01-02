import { quantityIn } from '@core/catalog/metre-length';

import type { ShopOrderParcel, ShopOrderView } from '@saha-textile/contracts';

/** A translated phrase: its key and what fills it. */
export interface Phrase {
	key: string;
	params: Record<string, unknown>;
}

/** One parcel block on the order page (OD11 S1–S2), or the parcel still being packed. */
export interface ParcelBlock {
	n: number;
	of: number;
	items: number;
	courierName: string;
	trackingNumber: string;
	trackingUrl: string | null;
	/**
	 * How far it has gone: 0 Shipped, 1 Out for delivery, 2 Delivered; -1 still being packed. A parcel that came back or
	 * was lost went as far as Shipped.
	 */
	at: number;
	status: ShopOrderParcel['status'] | null;
	/** It came back to us or the courier lost it: it never reached the buyer, and its block says so. */
	ended: boolean;
	/** "Shipped 20 Nov", "Delivered 22 Nov", "Came back 24 Nov"; null while it is being packed. */
	day: { key: string; date: string } | null;
}

const STEP: Readonly<Record<ShopOrderParcel['status'], number>> = {
	shipped: 0,
	out_for_delivery: 1,
	delivered: 2,
	returned: 0,
	lost: 0,
};

/** The day a parcel's block shows: delivered, come back or reported lost on its own day, else the day it left. */
function parcelDay(parcel: ShopOrderParcel): { key: string; date: string } {
	if (parcel.deliveredOn) return { key: 'my_order_parcel_delivered_on', date: parcel.deliveredOn };
	if (parcel.endedOn && parcel.status === 'returned')
		return { key: 'my_order_parcel_returned_on', date: parcel.endedOn };
	if (parcel.endedOn && parcel.status === 'lost') return { key: 'my_order_parcel_lost_on', date: parcel.endedOn };
	return { key: 'my_order_parcel_shipped_on', date: parcel.shippedOn };
}

/** Pieces still at the shop once something has shipped. */
export function waitingItems(order: ShopOrderView): number {
	return order.parcels.length ? Math.max(0, order.orderItems - order.shippedItems) : 0;
}

/** The order goes in more than one parcel: several have left, or pieces still wait for one. */
export function isSplit(order: ShopOrderView): boolean {
	return order.parcels.length > 1 || waitingItems(order) > 0;
}

/**
 * One block per parcel, numbered "Parcel 1 of 2", and one more for pieces still being packed. An order in one parcel
 * shows one block, so its tracking is always in the same place.
 */
export function parcelBlocks(order: ShopOrderView): ParcelBlock[] {
	const waiting = waitingItems(order);
	const of = order.parcels.length + (waiting ? 1 : 0);
	const blocks: ParcelBlock[] = order.parcels.map((parcel, index) => ({
		n: index + 1,
		of,
		items: parcel.items,
		courierName: parcel.courierName,
		trackingNumber: parcel.trackingNumber,
		trackingUrl: parcel.trackingUrl,
		at: STEP[parcel.status],
		status: parcel.status,
		ended: parcel.status === 'returned' || parcel.status === 'lost',
		day: parcelDay(parcel),
	}));
	if (waiting) {
		blocks.push({
			n: of,
			of,
			items: waiting,
			courierName: '',
			trackingNumber: '',
			trackingUrl: null,
			at: -1,
			status: null,
			ended: false,
			day: null,
		});
	}
	return blocks;
}

/**
 * Where a line's pieces are, for a split order: "In parcel 1", "Waiting to ship", or the parts of a line that is in
 * several places ("1 in parcel 1 · 1 waiting to ship"). Empty for an order in one parcel.
 */
export function wherePieces(order: ShopOrderView): Record<string, Phrase[]> {
	if (!isSplit(order)) return {};
	const out: Record<string, Phrase[]> = {};
	for (const line of order.lines.filter((row) => row.role !== 'bundle')) {
		const places = order.parcels.flatMap((parcel, index) => {
			const count = parcel.pieces.find((piece) => piece.lineId === line.lineId)?.quantity ?? 0;
			return count ? [{ count, n: index + 1 }] : [];
		});
		// Pieces that couldn't be sent wait for no parcel: the line says so itself (`lineParts`).
		const going = (line.trail ?? [])
			.filter((row) => row.part === 'left_out')
			.reduce((count, row) => count - row.quantity, line.quantity);
		if (!going) continue;
		const left = going - places.reduce((sum, place) => sum + place.count, 0);
		const whole = places.length + (left > 0 ? 1 : 0) === 1;
		// A length of cloth in several places is said in metres ("1.5 m in parcel 1").
		const said = line.soldBy === 'metre' ? 'length' : 'count';
		const inUnits = (count: number) => (line.soldBy === 'metre' ? quantityIn(count, line.soldBy) : count);
		const phrases: Phrase[] = places.map(({ count, n }) =>
			whole
				? { key: 'my_order_where_in', params: { n } }
				: { key: `my_order_where_in_${said}`, params: { count: inUnits(count), n } },
		);
		if (left > 0)
			phrases.push(
				whole
					? { key: 'my_order_where_waiting', params: {} }
					: { key: `my_order_where_waiting_${said}`, params: { count: inUnits(left) } },
			);
		out[line.lineId] = phrases;
	}
	return out;
}

/** The facts chip for a split order: "2 of 5 items shipped · 2 parcels", or delivered once some have arrived. */
export function splitFact(order: ShopOrderView): Phrase | null {
	if (!isSplit(order)) return null;
	const parcels = parcelBlocks(order).length;
	return order.deliveredItems
		? { key: 'my_order_split_delivered', params: { done: order.deliveredItems, total: order.orderItems, parcels } }
		: { key: 'my_order_split_shipped', params: { done: order.shippedItems, total: order.orderItems, parcels } };
}
