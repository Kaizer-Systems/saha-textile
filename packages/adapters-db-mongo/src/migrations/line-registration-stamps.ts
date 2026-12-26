import { filingMonths } from '@saha-textile/contracts';
import { registrationOfLocation } from '@saha-textile/core-domain';

import { JournalLineModel, JournalVoucherModel } from '../models/ledger.model';
import { MongoCompanyRepository } from '../repositories/company.repository';
import { MongoGstReturnRepository } from '../repositories/ledger.repository';
import { MongoLocationRepository } from '../repositories/location.repository';
import { MongoShopDetailsRepository } from '../repositories/purchasing.repository';

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/**
 * Migration 0055 (audit NB-16, 23 Dec 2026). Every voucher line carries the GST registration its location's business
 * falls under, and a filed return locks by that stamp. Until now the stamp was the location's own link, so a location
 * with no link of its own (which the returns count under the home registration of its State, audit V-02) was stamped
 * with none, and a filed GSTR-1 or GSTR-3B did not lock its vouchers. New lines are stamped by the one rule (core
 * `registrationOfLocation`); this step gives the same stamp to the lines saved before.
 *
 * For each location that falls under a registration by the rule, every line at that location whose stamp is empty takes
 * that registration, in the lines collection and in its voucher's own copy of the lines. Nothing else is written: no
 * amount, date, ledger, number or narration changes, and a line that already has a stamp is never touched (it keeps the
 * registration of its day, as issued). A line of a month whose return is filed gains only the missing stamp, which is
 * what makes that filed return lock it; those months are counted and named in the answer for the accountant to look at.
 *
 * Copied value: the stamp is a copy of the rule's answer, kept as issued on purpose once written.
 *
 * Safe to run twice: a second run finds no empty stamp at those locations and writes nothing.
 */
export async function stampLinesWithTheirRegistration(): Promise<string> {
	const company = new MongoCompanyRepository();
	const [locations, shop, filings] = await Promise.all([
		new MongoLocationRepository().list(),
		new MongoShopDetailsRepository().get(),
		new MongoGstReturnRepository().list(),
	]);
	const gstin = shop?.gstin?.trim();
	const homeRow = gstin ? await company.findRegistrationByGstin(gstin) : null;
	const home = homeRow ? { id: homeRow.id, stateCode: homeRow.stateCode } : null;
	const filed = new Set(filings.flatMap((f) => filingMonths(f).map((month) => `${f.gstRegistrationId}:${month}`)));

	const placed = locations.map((location) => ({ location, registration: registrationOfLocation(location, home) }));
	// Counted before anything is stamped: a voucher with lines at two locations is written to twice, and is one voucher.
	const vouchers = await JournalVoucherModel.countDocuments({
		lines: {
			$elemMatch: {
				locationId: { $in: placed.filter((row) => row.registration).map((row) => row.location.id) },
				gstRegistrationId: null,
			},
		},
	}).exec();

	let lines = 0;
	let none = 0;
	const filedMonths = new Map<string, number>();
	for (const { location, registration } of placed) {
		const empty = { locationId: location.id, gstRegistrationId: null };
		if (!registration) {
			// A location in another State with no registration of its own falls under none: its lines stay unstamped.
			none += await JournalLineModel.countDocuments(empty).exec();
			continue;
		}
		const months = (await JournalLineModel.aggregate([
			{ $match: empty },
			{ $group: { _id: { $substrCP: ['$date', 0, 7] }, lines: { $sum: 1 } } },
		]).exec()) as Array<{ _id: string; lines: number }>;
		for (const row of months)
			if (filed.has(`${registration}:${row._id}`))
				filedMonths.set(row._id, (filedMonths.get(row._id) ?? 0) + row.lines);
		lines += (await JournalLineModel.updateMany(empty, { $set: { gstRegistrationId: registration } }).exec())
			.modifiedCount;
		// The voucher's own copy of its lines follows in the same step.
		await JournalVoucherModel.updateMany(
			{ lines: { $elemMatch: empty } },
			{ $set: { 'lines.$[line].gstRegistrationId': registration } },
			{ arrayFilters: [{ 'line.locationId': location.id, 'line.gstRegistrationId': null }] },
		).exec();
	}
	const inFiled = [...filedMonths.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([month, count]) => `${month} (${count})`)
		.join(', ');
	return (
		`stamped ${plural(lines, 'voucher line')} in ${plural(vouchers, 'voucher')} with the GST registration their location falls under; ` +
		`${plural(none, 'line stays', 'lines stay')} unstamped at locations that fall under no registration; ` +
		(inFiled
			? `lines now locked by a return already filed, by month, for the accountant to review: ${inFiled}`
			: 'none of them lies in a month whose return is filed')
	);
}
