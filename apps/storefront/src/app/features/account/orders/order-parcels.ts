import type { ShopOrderView } from '@saha-textile/contracts';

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
	/** How far it has gone: 0 Shipped, 1 Out for delivery, 2 Delivered; -1 still being packed. */
	at: number;
	status: 'shipped' | 'out_for_delivery' | 'delivered' | null;
	/** "Shipped 20 Nov" or "Delivered 22 Nov"; null while it is being packed. */
	day: { key: string; date: string } | null;
}

const STEP: Readonly<Record<'shipped' | 'out_for_delivery' | 'delivered', number>> = {
	shipped: 0,
	out_for_delivery: 1,
	delivered: 2,
};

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
		day: parcel.deliveredOn
			? { key: 'my_order_parcel_delivered_on', date: parcel.deliveredOn }
			: { key: 'my_order_parcel_shipped_on', date: parcel.shippedOn },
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
		const left = line.quantity - places.reduce((sum, place) => sum + place.count, 0);
		const whole = places.length + (left > 0 ? 1 : 0) === 1;
		const phrases: Phrase[] = places.map(({ count, n }) =>
			whole
				? { key: 'my_order_where_in', params: { n } }
				: { key: 'my_order_where_in_count', params: { count, n } },
		);
		if (left > 0)
			phrases.push(
				whole
					? { key: 'my_order_where_waiting', params: {} }
					: { key: 'my_order_where_waiting_count', params: { count: left } },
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
