import { LedgerEntry } from '@saha-textile/contracts';
import { fromPaise, toPaise } from '@saha-textile/core-domain';

import { OrderModel } from '../models/index';
import { TaxInvoiceModel } from '../models/ledger.model';
import { LedgerEntryModel } from '../models/orders-build.model';

interface AccountRow {
	_id: string;
	businessId: string;
	side: LedgerEntry['side'];
	amountINR: number;
	documentId: string;
	documentNumber?: string | null;
}

interface OrderRow {
	_id: string;
	orderNumber: string;
	placedWith?: string | null;
}

/**
 * Migration 0063 (24 Dec 2026). Release step 0045 was to charge each business from the tax invoices of its orders on
 * account. Its query filtered on the order's `placedWith`, which the order's schema did not declare, and a filter on
 * an undeclared path is dropped while strictQuery is on: the step walked every order that was not cancelled, and a
 * business that had PAID for an order (or whose order was kept open, never on account) was charged its invoice a
 * second time on its account (`led_inv_<invoice id>`), with a due day.
 *
 * This step finds those rows and takes each one back by a reversing row of its own
 * (`led_undo_inv_<invoice id>`: kind `reversal`, the same amount with the other sign, `reversalOf` the charge), so the
 * business's account comes back to what it owes. Rows are only appended: the charge itself, every other row, every
 * invoice, voucher and order stay as they are, and nothing is written in the books, in a filed month or any other
 * (an account row is not a tax document; the reversing row is dated the moment the step runs).
 *
 * Which rows: an `invoice` row whose id starts `led_inv_`, whose invoice belongs to an order that is not on account
 * today. Only step 0045 can have written one: the invoicing service writes that row for an order on account alone,
 * and an order on account never stops being one. A charge already turned round (by this step or by a person) is left.
 * A row whose invoice or order cannot be read is named for a person and left. A hold let go of for such an order
 * (`led_hold_…`) is named and left too: such an order should hold nothing, so a person looks at what it held.
 *
 * Safe to run twice, and by two runners at once: the reversing row's id is made from its invoice, and it is written
 * only when missing. Copied values: the reversing row keeps the charge's business, amount and invoice number as the
 * charge states them, on purpose (it is the record of taking that row back).
 */
export async function takeBackChargesOfOrdersNotOnAccount(now: () => Date = () => new Date()): Promise<string> {
	const at = now().toISOString();
	const orderOf = async (orderId: string | null | undefined): Promise<OrderRow | null> =>
		orderId ? await OrderModel.findById(orderId, { orderNumber: 1, placedWith: 1 }).lean<OrderRow>().exec() : null;
	const taken: string[] = [];
	const unread: string[] = [];
	let paise = 0;
	const charges = LedgerEntryModel.find({ _id: { $regex: '^led_inv_' }, kind: 'invoice' })
		.sort({ _id: 1 })
		.lean<AccountRow>()
		.cursor();
	for await (const charge of charges) {
		const named = charge.documentNumber ?? charge._id;
		const invoice = await TaxInvoiceModel.findById(charge.documentId, { orderId: 1 })
			.lean<{ orderId?: string | null }>()
			.exec();
		const order = await orderOf(invoice?.orderId);
		if (!order) {
			unread.push(named);
			continue;
		}
		if (order.placedWith === 'onAccount') continue;
		if (await LedgerEntryModel.exists({ reversalOf: charge._id }).exec()) continue;
		const { id, ...rest } = LedgerEntry.parse({
			id: `led_undo_inv_${charge.documentId}`,
			businessId: charge.businessId,
			side: charge.side,
			kind: 'reversal',
			amountINR: -charge.amountINR,
			documentType: 'taxInvoice',
			documentId: charge.documentId,
			documentNumber: charge.documentNumber ?? null,
			dueOn: null,
			note: `Order ${order.orderNumber} is not on account: this invoice's charge is taken back`,
			reversalOf: charge._id,
			agreement: null,
			at,
			by: 'system',
		});
		const done = await LedgerEntryModel.updateOne(
			{ _id: id },
			{ $setOnInsert: { _id: id, ...rest } },
			{ upsert: true },
		).exec();
		if (!done.upsertedCount) continue;
		taken.push(`${named} (order ${order.orderNumber})`);
		paise += toPaise(charge.amountINR);
	}

	const holds: string[] = [];
	const released = LedgerEntryModel.find({ _id: { $regex: '^led_hold_' }, kind: 'orderHoldRelease' })
		.sort({ _id: 1 })
		.lean<AccountRow>()
		.cursor();
	for await (const hold of released) {
		const order = await orderOf(hold.documentId);
		if (order && order.placedWith !== 'onAccount') holds.push(`${order.orderNumber} (${hold.amountINR})`);
	}

	const said = [
		taken.length
			? `took back ${taken.length} invoice ${taken.length === 1 ? 'charge' : 'charges'} (₹${fromPaise(paise).toFixed(2)} in all) that release step 0045 put on a business's account for an order that is not on account: ${taken.join('; ')}`
			: 'no business is charged an invoice of an order that is not on account',
		...(holds.length
			? [
					`these orders are not on account, yet a hold was let go of for them; nothing was changed, look at each business's account: ${holds.join('; ')}`,
				]
			: []),
		...(unread.length
			? [
					`these charges name an invoice or an order that cannot be read; nothing was changed: ${unread.join('; ')}`,
				]
			: []),
	].join('. ');
	return holds.length || unread.length ? `FOR THE ACCOUNTANT: ${said}` : said;
}
