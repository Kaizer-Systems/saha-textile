import type { ReleaseStep } from '@saha-textile/core-domain';
import { dispatchWay, invoicedPieces, undecidedLines } from '@saha-textile/core-domain';

import { toOrder } from '../mappers';
import { OrderModel } from '../models/index';
import { TaxInvoiceModel } from '../models/ledger.model';
import { StockOutNoteModel } from '../models/stock-out-note.model';

/** An order under way that a person should know about when the Order to Invoice flow goes live (OS-26). */
export interface OrderUnderWay {
	orderId: string;
	orderNumber: string;
	/**
	 * `no_place`: paid and waiting to be checked, with no place to go from, so it has no stock-out note until someone
	 * assigns one. `older_way`: packed or part shipped with pieces that were never on a stock-out note, so those pieces
	 * are sold and invoiced as their parcel leaves (the way orders went before stock-out notes).
	 */
	why: 'no_place' | 'older_way';
	pieces: number;
}

/** How many orders the release's own words name. */
const NAMED = 20;

/**
 * Orders under way that the Order to Invoice flow treats specially (audit verdict, 23 Dec 2026: OS-05, OS-26). Reads
 * only; nothing is changed.
 */
export async function ordersUnderWay(): Promise<OrderUnderWay[]> {
	const rows: OrderUnderWay[] = [];
	const docs = OrderModel.find({ status: { $in: ['placed', 'processing', 'packed', 'shipped', 'out_for_delivery'] } })
		.sort({ _id: 1 })
		.lean()
		.cursor();
	for await (const doc of docs) {
		const order = toOrder(doc as never);
		const physical = order.lines.filter((line) => !!line.lineId && line.role !== 'bundle');
		if (!physical.length) continue;
		if (order.status === 'placed' || order.status === 'processing') {
			const unplaced = physical.filter((line) => !(line.fromLocationId ?? order.shipsFromLocationId));
			if (unplaced.length)
				rows.push({
					orderId: order.id,
					orderNumber: order.orderNumber,
					why: 'no_place',
					pieces: unplaced.reduce((sum, line) => sum + line.quantity, 0),
				});
			continue;
		}
		const invoices = await TaxInvoiceModel.find({ orderId: order.id }, { status: 1, lines: 1 })
			.lean<{ status: 'issued' | 'cancelled'; lines: { lineId: string; quantity: number }[] }[]>()
			.exec();
		const invoiced = invoicedPieces(invoices);
		const open = undecidedLines(order, invoiced);
		if (!open.length) continue;
		const notes = await StockOutNoteModel.find({ orderId: order.id, status: { $ne: 'cancelled' } }, { rows: 1 })
			.lean<{ rows: { lineId: string }[] }[]>()
			.exec();
		const older = open.filter((line) => dispatchWay(line, invoiced, notes as never) === 'at_dispatch');
		if (older.length)
			rows.push({
				orderId: order.id,
				orderNumber: order.orderNumber,
				why: 'older_way',
				pieces: older.reduce((sum, line) => sum + line.quantity, 0),
			});
	}
	return rows;
}

/** The list in the release's own words, the first twenty of each kind by number. */
export function describeOrdersUnderWay(rows: readonly OrderUnderWay[]): string {
	const part = (why: OrderUnderWay['why'], words: string) => {
		const found = rows.filter((row) => row.why === why);
		if (!found.length) return null;
		const named = found.slice(0, NAMED).map((row) => row.orderNumber);
		const more = found.length > NAMED ? ` and ${found.length - NAMED} more` : '';
		return `${found.length} ${words}: ${named.join(', ')}${more}`;
	};
	const parts = [
		part('no_place', 'paid and waiting for a place to go from (assign one, and its stock-out note is made)'),
		part(
			'older_way',
			'packed or part shipped with pieces never on a stock-out note (those pieces are sold and invoiced as their parcel leaves)',
		),
	].filter((words): words is string => !!words);
	return parts.length ? parts.join('; ') : 'no order under way needs a look';
}

/**
 * Lists, at every release and without changing anything, the orders under way that need a person's eye now that every
 * order is checked on a stock-out note and invoiced before it leaves. The release never stops for them.
 */
export function orderToInvoiceCheckStep(): ReleaseStep {
	return {
		key: 'order-to-invoice-check',
		label: 'Orders under way and the stock-out note',
		cadence: 'every-release',
		needed: async () => ({ needed: true, reason: 'list orders with no place, and orders going the older way' }),
		run: async () => describeOrdersUnderWay(await ordersUnderWay()),
		check: async () => ({ ok: true, detail: describeOrdersUnderWay(await ordersUnderWay()) }),
	};
}
