import { addDays } from '@saha-textile/core-domain';

import { PurchaseInvoiceModel } from '../models/index';
import { supplierInvoiceYears } from '../repositories/purchasing.repository';

/**
 * MC-03 (owner, 12 Dec 2026; CGST rule 46(b)): a supplier's bill number is unique only within a financial year, so the
 * duplicate-bill key of a purchase entry is now its supplier, its normalized bill number and the first day of the GST
 * financial year its bill date falls in (`supplierInvoiceYears`). Entries saved before carry no year: each gets the
 * first day of its bill date's year, one year at a time. The database-indexes step swaps the unique key itself. Only
 * entries still without a year change, so running it again changes nothing; no amount, date or number of any entry is
 * touched.
 */
export async function keyPurchaseBillsByYear(): Promise<string> {
	const yearOf = await supplierInvoiceYears();
	const unkeyed = { billYearFrom: null };
	const [span] = await PurchaseInvoiceModel.aggregate<{ first: string; last: string }>([
		{ $match: unkeyed },
		{ $group: { _id: null, first: { $min: '$billDate' }, last: { $max: '$billDate' } } },
	]).exec();
	if (!span) return 'every purchase entry already carries the financial year of its bill date';
	let keyed = 0;
	for (let year = yearOf(span.first); year.from <= span.last; year = yearOf(addDays(year.to, 1))) {
		const result = await PurchaseInvoiceModel.updateMany(
			{ ...unkeyed, billDate: { $gte: year.from, $lte: year.to } },
			{ $set: { billYearFrom: year.from } },
		).exec();
		keyed += result.modifiedCount;
	}
	return `${keyed} ${keyed === 1 ? 'purchase entry' : 'purchase entries'} keyed by the financial year of the bill date`;
}
