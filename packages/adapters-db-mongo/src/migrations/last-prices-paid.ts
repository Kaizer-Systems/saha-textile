import { unitPriceBeforeGst } from '@saha-textile/core-domain';
import { PurchaseInvoiceModel, PurchaseOrderModel } from '../models/purchasing.model';

/** A bill line as this step reads it. */
interface BillLine {
	quantity: number;
	soldBy: 'piece' | 'metre';
	taxableINR: number;
	lastCostINR?: number | null;
	unitPriceExGstINR?: number | null;
}

/** An order line as this step reads it. */
interface OrderLine {
	agreedPriceINR: number | null;
	lastCostINR: number | null;
}

/**
 * Migration 0111 (review R5-06). The price before GST of a purchase line was worked out and never kept, so every reader
 * of "last cost" found nothing and showed ₹0: the dearer-than-last-time warning never came, and a draft order made from
 * the re-order list was priced ₹0.
 *
 * Each line of an entry gets its price before GST from its own taxable value and quantity, as an entry saved today
 * does. The ₹0 that stood for "not known" becomes empty, on entries and on orders; and a draft order's line whose price
 * is that same ₹0 becomes a line without a price, for the person who sends it to type. A sent order keeps the price it
 * went out with.
 *
 * Safe to run twice: a line that has its price is left alone, and there is no ₹0 left to empty.
 */
export async function keepLastPricesPaid(): Promise<string> {
	let entries = 0;
	let lines = 0;
	const waiting = PurchaseInvoiceModel.find({
		lines: { $elemMatch: { unitPriceExGstINR: { $exists: false } } },
	})
		.select({ lines: 1 })
		.lean<Array<{ _id: string; lines: BillLine[] }>>()
		.cursor();
	for await (const entry of waiting) {
		const set: Record<string, number | null> = {};
		entry.lines.forEach((line, at) => {
			if (line.unitPriceExGstINR !== undefined) return;
			set[`lines.${at}.unitPriceExGstINR`] = unitPriceBeforeGst(line);
			if (line.lastCostINR === 0) set[`lines.${at}.lastCostINR`] = null;
			lines += 1;
		});
		await PurchaseInvoiceModel.updateOne({ _id: entry._id }, { $set: set }).exec();
		entries += 1;
	}

	let orders = 0;
	let unpriced = 0;
	const drafts = PurchaseOrderModel.find({ 'lines.lastCostINR': 0 })
		.select({ status: 1, lines: 1 })
		.lean<Array<{ _id: string; status: string; lines: OrderLine[] }>>()
		.cursor();
	for await (const order of drafts) {
		const set: Record<string, null> = {};
		order.lines.forEach((line, at) => {
			if (line.lastCostINR !== 0) return;
			set[`lines.${at}.lastCostINR`] = null;
			if (order.status !== 'draft' || line.agreedPriceINR !== 0) return;
			set[`lines.${at}.agreedPriceINR`] = null;
			unpriced += 1;
		});
		await PurchaseOrderModel.updateOne({ _id: order._id }, { $set: set }).exec();
		orders += 1;
	}
	if (!entries && !orders) return 'every purchase line has its price before GST';
	return `purchase entry lines given their price before GST: ${lines} (entries: ${entries}); purchase orders that no longer show ₹0 for a last cost nobody knew: ${orders}; draft order lines waiting for a price to be typed: ${unpriced}`;
}
