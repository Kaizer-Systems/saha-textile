import { daysBetween, invoiceDueOn } from '@saha-textile/core-domain';

import { OrderModel } from '../models/index';
import { TaxInvoiceModel } from '../models/ledger.model';
import { LedgerEntryModel } from '../models/orders-build.model';
import { SupplierModel } from '../models/purchasing.model';

interface InvoiceRow {
	_id: string;
	date: string;
}

/**
 * Migration 0058 (Order to Invoice brief, picture 18; lead's go, 24 Dec 2026): a tax invoice of an order on account
 * keeps its credit days and the day its money is due (`credit { days, dueOn }`). Invoices issued before that was kept
 * have none, so their card shows no due day and they get no payment reminder. Each such invoice gets it now:
 *
 * - from its own row in the business's account (`led_inv_<invoice id>`, written the day the invoice was made, or by
 *   migration 0045): the row's due day, and the days between the invoice's date and it;
 * - with no such row, from the invoice's date plus the business's credit days as they are today.
 *
 * Copied value: the due day is kept as issued on purpose (the invoice's own terms of its day; a later change to the
 * business's credit days never moves it), and it is copied from the account row that already states it, so the two
 * cannot differ. Only the missing `credit` is added: no amount, tax, number, date or status of an invoice changes, in
 * a filed month or any other.
 *
 * Safe to run twice: each write is conditional on the invoice still having no `credit`, so a second run, or two
 * runners at once, change nothing more.
 */
export async function fillInvoiceCreditDueDays(): Promise<string> {
	// `placedWith` is not a declared path of the order's schema, and a filter on an undeclared path is dropped while
	// strictQuery is on (the connection's setting), so the query says so here and the loop checks the order again.
	const orders = OrderModel.find({ placedWith: 'onAccount' }, { _id: 1, buyer: 1, placedWith: 1 })
		.setOptions({ strictQuery: false })
		.sort({ _id: 1 })
		.lean<{ _id: string; placedWith?: string | null; buyer?: { kind?: string; businessId?: string | null } }>()
		.cursor();
	let filled = 0;
	let fromAccount = 0;
	for await (const order of orders) {
		const businessId =
			order.placedWith === 'onAccount' && order.buyer?.kind === 'business'
				? (order.buyer.businessId ?? null)
				: null;
		if (!businessId) continue;
		const invoices = await TaxInvoiceModel.find(
			{ orderId: order._id, status: 'issued', credit: { $exists: false } },
			{ _id: 1, date: 1 },
		)
			.setOptions({ strictQuery: false })
			.lean<InvoiceRow[]>()
			.exec();
		if (!invoices.length) continue;
		const business = await SupplierModel.findById(businessId, { 'roles.customer.creditDays': 1 })
			.lean<{ roles?: { customer?: { creditDays?: number } } }>()
			.exec();
		const daysToday = business?.roles?.customer?.creditDays ?? 0;
		for (const invoice of invoices) {
			const row = await LedgerEntryModel.findById(`led_inv_${invoice._id}`, { dueOn: 1 })
				.lean<{ dueOn?: string | null }>()
				.exec();
			const credit = row?.dueOn
				? { days: Math.max(0, daysBetween(invoice.date, row.dueOn)), dueOn: row.dueOn }
				: { days: daysToday, dueOn: invoiceDueOn(invoice.date, daysToday) };
			const done = await TaxInvoiceModel.updateOne(
				{ _id: invoice._id, credit: { $exists: false } },
				{ $set: { credit } },
				{ strict: false },
			)
				.setOptions({ strictQuery: false })
				.exec();
			filled += done.modifiedCount;
			if (done.modifiedCount && row?.dueOn) fromAccount += 1;
		}
	}
	return filled
		? `${filled} tax invoices on credit given their due day (${fromAccount} from the business account's own row, ${filled - fromAccount} from the business's credit days)`
		: 'every tax invoice on credit already has its due day';
}
