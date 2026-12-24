import type { AccountsTemplate, ChartOfAccounts, GstTaxpayerKind, TaxRuleSetContent } from '@saha-textile/contracts';
import {
	entriesInForce,
	istDay,
	latestVersion,
	registrationOfLocation,
	reverseChargeCovers,
	reverseChargeFallsOn,
	type ReverseChargeRule,
	reverseChargeUnanswered,
	rcmChoiceOf,
	rolesOf,
	starterTemplates,
	termsOn,
} from '@saha-textile/core-domain';

import { MongoCashRepository } from '../repositories/cash.repository';
import { MongoCompanyRepository } from '../repositories/company.repository';
import { MongoExpenseBillRepository } from '../repositories/expense-bill.repository';
import { MongoAccountsTemplateRepository, MongoGeneralLedgerRepository } from '../repositories/ledger.repository';
import { MongoLocationRepository } from '../repositories/location.repository';
import { MongoShopDetailsRepository } from '../repositories/purchasing.repository';

const LIST = 'RS-RCM';
const PETTY_PAGE = 200;

/** A tax rule set as this release knows it: the library's newest version, or the starter's when that is newer. */
export async function newestRules(code: string, now: Date) {
	const starter = starterTemplates(now.toISOString()).find((row) => row.code === code) as AccountsTemplate;
	const kept = await new MongoAccountsTemplateRepository().findByCode(code);
	const [ours, theirs] = [latestVersion(starter), kept?.versions.length ? latestVersion(kept) : null];
	// A tax rule set's every version holds tax rules.
	return ((theirs && theirs.version > ours.version ? theirs : ours).content as TaxRuleSetContent).entries;
}

/** The rules of a day that put the GST on us for such a supplier, each with the ledgers playing its role. */
type RulesOn = (day: string, locationId: string) => (ReverseChargeRule & { name: string })[];

/** `gstin`: the supplier's; any GSTIN reads the same, for the rules ask only whether the supplier has one. */
export async function rulesReader(chart: ChartOfAccounts, now: Date, gstin: string | null): Promise<RulesOn> {
	const companies = new MongoCompanyRepository();
	const [entries, profile, registrations, locations, shop] = await Promise.all([
		newestRules(LIST, now),
		companies.getProfile(),
		companies.listRegistrations(),
		new MongoLocationRepository().list(),
		new MongoShopDetailsRepository().get(),
	]);
	// The API's own readings: the kind until it is set, and the registration a location falls under.
	const kind = profile?.kind ?? 'proprietorship';
	const home = registrations.find((row) => row.gstin === shop?.gstin?.trim()) ?? null;
	const buyerAt = (locationId: string, day: string): GstTaxpayerKind | null => {
		const location = locations.find((row) => row.id === locationId);
		const under = location ? registrationOfLocation(location, home) : null;
		const registration = registrations.find((row) => row.id === under);
		return registration ? (termsOn(registration, day)?.kind ?? null) : null;
	};
	return (day, locationId) => {
		const buyer = buyerAt(locationId, day);
		return entriesInForce(entries, day, { kind }).flatMap((entry) => {
			const choice = rcmChoiceOf(entry, { code: LIST, version: 0 });
			if (!choice || !reverseChargeFallsOn(entry, buyer) || !reverseChargeCovers(choice, gstin)) return [];
			const plays = chart.ledgers.filter((ledger) => rolesOf(ledger).includes(choice.expenseRole));
			const { key, name, code, ratePercent } = choice;
			return [{ key, name, code, ratePercent, ledgerIds: plays.map((ledger) => ledger.id) }];
		});
	};
}

/**
 * Migration 0100 (audit NB-09). A bill with no GST on it from a supplier who has a GSTIN, for a service on which the
 * buyer pays the GST whoever supplies it (a goods transporter, an advocate), could be entered only at 0%, so that GST
 * was never booked and never reached GSTR-3B. The bill form asks about such a line now. This step names the bills
 * already posted that way, and petty cash payments on such a head, for a person to check with the CA.
 *
 * It changes nothing: which services are on the list still waits for the CA, a line may be exempt, and the month may be
 * filed; so no bill, voucher, self-invoice or return is touched.
 *
 * Safe to run twice: it only reads.
 */
export async function listReverseChargeBillsToCheck(now = new Date()): Promise<string> {
	const chart = await new MongoGeneralLedgerRepository().chart();
	const rulesOn = await rulesReader(chart, now, 'registered');
	const found: string[] = [];
	for (const bill of await new MongoExpenseBillRepository().list({ status: 'posted' })) {
		if (!bill.supplierGstin || bill.reverseCharge) continue;
		const line = reverseChargeUnanswered(bill.lines, rulesOn(bill.billDate, bill.locationId));
		if (line) found.push(`${bill.number ?? bill.id} (${bill.supplierName}, ${bill.billDate}: ${line.what})`);
	}
	const cash = new MongoCashRepository();
	for (let page = 1; ; page += 1) {
		const { items, total } = await cash.listPetty({
			from: '',
			to: istDay(now),
			search: '',
			boxIds: null,
			page,
			pageSize: PETTY_PAGE,
		});
		for (const paid of items) {
			if (!paid.gst || paid.gst.ratePercent) continue;
			const rules = rulesOn(paid.gst.billDate, paid.locationId);
			if (rules.some((rule) => rule.ledgerIds.includes(paid.headLedgerId)))
				found.push(
					`${paid.number} (${paid.gst.supplierName || paid.paidTo}, ${paid.gst.billDate}: ${paid.headName})`,
				);
		}
		if (page * PETTY_PAGE >= total) break;
	}
	if (!found.length) return 'no bill from a supplier with a GSTIN waits for a reverse-charge check';
	return `FOR A PERSON: ${found.length} ${found.length === 1 ? 'bill' : 'bills'} with no GST from a supplier with a GSTIN, for a service on the reverse-charge list, to be checked with the CA: ${found.join('; ')}. Nothing was changed`;
}
