import { LedgerEntry } from '@saha-textile/contracts';
import {
	addDays,
	fromPaise,
	holdLeftPaise,
	holdReleasePaise,
	invoicedPieces,
	invoiceOnAccount,
	undecidedLines,
} from '@saha-textile/core-domain';

import { toOrder } from '../mappers';
import { OrderModel } from '../models/index';
import { TaxInvoiceModel } from '../models/ledger.model';
import { LedgerEntryModel } from '../models/orders-build.model';
import { SupplierModel } from '../models/purchasing.model';

interface InvoiceRow {
	_id: string;
	number: string;
	date: string;
	totalINR: number;
	status: string;
	lines: { lineId: string; quantity: number }[];
	createdAt: string;
}

/**
 * Migration 0045 (OS-09, audit verdict 23 Dec 2026; lead's decision): an order on account is charged from its tax
 * invoices, and its own row in the business's account is only a hold against the credit limit. Orders invoiced before
 * that rule have no invoice rows, so a piece left out by a stock-out note is still owed on the account. For every
 * order on account that is not cancelled, each issued invoice without its rows gets them now (the hold let go of, the
 * invoice charged, due from the invoice's day plus the business's credit days), and an order every piece of which is
 * decided lets go of whatever it still holds. Rows are only appended; no posted document and no earlier row changes.
 *
 * Safe to run twice: each row's id is made from its invoice (or the order, for the last of the hold), so a row that is
 * there is never written again. Copied values: the rows keep the invoice's number, total and due day as issued on
 * purpose.
 */
export async function chargeOnAccountOrdersFromInvoices(now: () => Date = () => new Date()): Promise<string> {
	// `placedWith` is a declared path of the order's schema, so this filter is kept: a business is charged only for an
	// order placed on account, as the invoicing service does (`onAccountBusiness`). A filter on an undeclared path is
	// dropped while strictQuery is on (the connection's setting); `pnpm check:query-fields` refuses one.
	const docs = OrderModel.find({ placedWith: 'onAccount', status: { $ne: 'cancelled' } })
		.sort({ _id: 1 })
		.lean()
		.cursor();
	let orders = 0;
	let rows = 0;
	const at = now().toISOString();
	for await (const doc of docs) {
		const order = toOrder(doc as never);
		const businessId = order.buyer?.kind === 'business' ? (order.buyer.businessId ?? null) : null;
		if (!businessId) continue;
		const invoices = await TaxInvoiceModel.find({ orderId: order.id, status: 'issued' })
			.sort({ createdAt: 1, _id: 1 })
			.lean<InvoiceRow[]>()
			.exec();
		if (!invoices.length) continue;
		const business = await SupplierModel.findById(businessId, { 'roles.customer.creditDays': 1 })
			.lean<{ roles?: { customer?: { creditDays?: number } } }>()
			.exec();
		const creditDays = business?.roles?.customer?.creditDays ?? 0;
		const read = async () =>
			(await LedgerEntryModel.find({ documentId: order.id }).lean().exec()).map((row) =>
				LedgerEntry.parse({ ...row, id: (row as { _id: string })._id }),
			);
		const append = async (entry: LedgerEntry) => {
			const { id, ...rest } = LedgerEntry.parse(entry);
			const done = await LedgerEntryModel.updateOne(
				{ _id: id },
				{ $setOnInsert: { _id: id, ...rest } },
				{ upsert: true },
			).exec();
			rows += done.upsertedCount;
			return done.upsertedCount > 0;
		};
		const base = {
			businessId,
			side: 'receivable' as const,
			reversalOf: null,
			agreement: null,
			at,
			by: 'system',
		};
		let touched = false;
		const seen: InvoiceRow[] = [];
		for (const invoice of invoices) {
			seen.push(invoice);
			if (await LedgerEntryModel.exists({ _id: `led_inv_${invoice._id}` }).exec()) continue;
			const allDecided = undecidedLines(order, invoicedPieces(seen as never)).length === 0;
			const { releaseINR, chargeINR } = invoiceOnAccount({
				holdLeftPaise: holdLeftPaise(await read(), order.id),
				invoiceTotalINR: invoice.totalINR,
				allDecided,
			});
			if (releaseINR > 0)
				touched =
					(await append({
						...base,
						id: `led_hold_${invoice._id}`,
						kind: 'orderHoldRelease',
						amountINR: -releaseINR,
						documentType: 'order',
						documentId: order.id,
						documentNumber: order.orderNumber,
						dueOn: null,
						note: `Tax invoice ${invoice.number}`,
					})) || touched;
			touched =
				(await append({
					...base,
					id: `led_inv_${invoice._id}`,
					kind: 'invoice',
					amountINR: chargeINR,
					documentType: 'taxInvoice',
					documentId: invoice._id,
					documentNumber: invoice.number,
					dueOn: addDays(invoice.date, creditDays),
					note: `Order ${order.orderNumber}`,
				})) || touched;
		}
		// Every piece decided (invoiced or left out): nothing more will be invoiced, so nothing more is held.
		if (!undecidedLines(order, invoicedPieces(invoices as never)).length) {
			const rest = holdReleasePaise({ holdLeftPaise: holdLeftPaise(await read(), order.id), allDecided: true });
			if (rest > 0)
				touched =
					(await append({
						...base,
						id: `led_hold_rest_${order.id}`,
						kind: 'orderHoldRelease',
						amountINR: -fromPaise(rest),
						documentType: 'order',
						documentId: order.id,
						documentNumber: order.orderNumber,
						dueOn: null,
						note: 'Pieces left out',
					})) || touched;
		}
		if (touched) orders += 1;
	}
	return orders
		? `charged ${orders} on-account ${orders === 1 ? 'order' : 'orders'} from ${orders === 1 ? 'its' : 'their'} tax invoices (${rows} account rows added)`
		: 'no on-account order waits for its invoice rows';
}
