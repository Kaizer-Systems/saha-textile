import type { Order } from '@saha-textile/contracts';
import {
	orderMovedByParcels,
	parcelEndedAs,
	parcelOnTheWay,
	parcelStateOf,
	shipmentStatusOf,
	StaleRevisionError,
	type ParcelEndState,
} from '@saha-textile/core-domain';

import { toOrder } from '../mappers';
import { OrderModel, type OrderDoc } from '../models/order.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { CreditNoteModel } from '../models/returns.model';
import { MongoAdminOrderRepository, MongoShipmentRepository } from '../repositories/orders-build.repository';

interface ParcelNote {
	_id: string;
	kind: 'undelivered' | 'lost_in_transit';
	status: string;
	number?: string | null;
	date: string;
	orderId: string;
	shipmentId: string;
}

/**
 * Migration 0082 (audit A-37, C4-3.12). A parcel that came back undelivered, or that the courier lost, has an end of
 * its own (`returned`, `lost`), and the order's status is worked out from its parcels: Delivered when another parcel
 * reached the buyer, Not delivered when none did. Before, the "came back" and "lost" steps only drafted the credit
 * note, so the parcel stayed "Shipped" and its order stayed "Shipped" for good.
 *
 * This step puts the orders already written right. For each credit note of a parcel that still stands, neither cancelled nor undone by a debit note (the note
 * for a parcel come back, or for one lost or damaged by the courier):
 *  - a parcel still on its way is marked `returned` or `lost`, dated the day its note was made (the nearest day known),
 *    by the same guarded save the app uses, so a parcel that moved meanwhile is left as it is;
 *  - the order's status, the copy of its parcels' progress the list filters by, and a line in its History are then
 *    worked out by the app's own rule and saved through the order's own save, over the revision read. That save also
 *    tells the Insights refresh the order changed.
 *  - a parcel marked DELIVERED that has a "came back" note is not guessed at: it is named for a person, who either
 *    sets the parcel back to Shipped on the order page (the delivery was the mistake) or cancels the note.
 *
 * Nothing issued is edited: no credit note, tax invoice, voucher, payment or month, filed or not. A parcel the buyer
 * received damaged keeps "Delivered".
 *
 * Safe to run twice, and by two runners at once: a parcel already marked is skipped, the parcel's save lands only
 * while it is still on its way, and the order's save lands only over the revision read (an order someone saved
 * meanwhile is counted and picked up by the next run).
 */
export async function markParcelsThatCameBackOrWereLost(now = new Date()): Promise<string> {
	const shipments = new MongoShipmentRepository();
	const orders = new MongoAdminOrderRepository();
	const at = now.toISOString();
	// `kind`, `shipmentId` and `debitNoteId` are fields of the note's own document, not declared on its loose schema: the filter is
	// kept by saying so here.
	const notes = await CreditNoteModel.find({
		kind: { $in: ['undelivered', 'lost_in_transit'] },
		shipmentId: { $type: 'string' },
		status: { $ne: 'cancelled' },
		// Undone by a debit note (its GST month was filed): the note stays issued, but it no longer says where the
		// parcel is.
		debitNoteId: null,
	})
		.setOptions({ strictQuery: false })
		.sort({ _id: 1 })
		.lean<AggregateDoc[]>()
		.exec();
	let marked = 0;
	let moved = 0;
	let busy = 0;
	const toCheck: string[] = [];
	const orderIds = new Set<string>();
	for (const note of notes as unknown as ParcelNote[]) {
		const parcels = await shipments.listByOrder(note.orderId);
		const parcel = parcels.find((row) => row.id === note.shipmentId);
		if (!parcel) continue;
		const was = shipmentStatusOf(parcel);
		const to: ParcelEndState = note.kind === 'undelivered' ? 'returned' : 'lost';
		if (was === 'delivered' && note.kind === 'undelivered') {
			toCheck.push(
				`${parcel.number} (marked delivered, with a "came back" credit note ${note.number ?? 'in draft'})`,
			);
			continue;
		}
		// Every other order of such a note is worked out below, one whose parcel an earlier run marked included.
		orderIds.add(note.orderId);
		if (!parcelOnTheWay(was)) continue;
		const ended = parcelEndedAs(parcel, to, {
			day: note.date,
			at,
			note: `Marked from its credit note ${note.number ?? '(draft)'} by release step 0082`,
		});
		if (await shipments.saveIfStatus(ended, was)) marked += 1;
	}
	for (const orderId of orderIds) {
		const doc = await OrderModel.findById(orderId).lean<OrderDoc>().exec();
		if (!doc) continue;
		const order = toOrder(doc);
		const parcels = await shipments.listByOrder(orderId);
		const reached = orderMovedByParcels(order, parcels, at);
		// This step only ends orders: one that reads Delivered beside a parcel still on its way is left as it is.
		if (!reached?.closedAt) continue;
		const next: Order = {
			...order,
			...reached,
			// A copy of the parcels' progress for the list's filters, written with the status it belongs to.
			parcelState: parcelStateOf(order.lines, parcels),
			history: [
				...order.history,
				{
					at,
					by: null,
					byName: null,
					kind: 'status',
					from: order.status,
					to: reached.status,
					comment: 'Worked out from its parcels by release step 0082',
					messages: [],
					detail: {},
				},
			],
		};
		try {
			// The order's own save: over the revision read, with the reasons it waits on staff kept as they are.
			await orders.update(next, order.revision, undefined, doc.attention ? { attention: doc.attention } : {});
			moved += 1;
		} catch (error) {
			if (!(error instanceof StaleRevisionError)) throw error;
			busy += 1;
		}
	}
	const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
	const parts = [
		marked
			? `${plural(marked, 'parcel', 'parcels')} marked come back or lost from ${marked === 1 ? 'its' : 'their'} credit notes`
			: 'no parcel on its way has a "came back" or "lost" credit note',
		moved
			? `${plural(moved, 'order', 'orders')} now read Delivered or Not delivered as their parcels make them`
			: 'no order needed its status worked out again',
	];
	if (busy) parts.push(`${plural(busy, 'order was', 'orders were')} saved by someone meanwhile: run this step again`);
	if (toCheck.length)
		parts.push(
			`for a person to look at, nothing changed: ${toCheck.slice(0, 50).join('; ')}${toCheck.length > 50 ? `; and ${toCheck.length - 50} more` : ''}`,
		);
	return parts.join('; ');
}
