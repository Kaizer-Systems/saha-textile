import type { ExpenseBill, PettyExpense } from '@saha-textile/contracts';
import {
	BLOCKED_CREDIT_SET,
	istDay,
	repeatedRows,
	reverseChargeUnanswered,
	usuallyBlocked,
} from '@saha-textile/core-domain';

import { BillParcelsModel } from '../models/bill-parcels.model';
import { MongoCashRepository } from '../repositories/cash.repository';
import { MongoExpenseBillRepository } from '../repositories/expense-bill.repository';
import { MongoGeneralLedgerRepository } from '../repositories/ledger.repository';
import { LinkWithRows } from './parcel-rows-of-their-own';
import { newestRules, rulesReader } from './reverse-charge-bills-to-check';

const PETTY_PAGE = 200;

/**
 * Parcels two rows of standing courier bills charge for with no reason given (A-53), by the card's own rule. It reads the rows
 * inside each link, where they stood when this step was written: a later one (0152) makes them records of their own.
 */
async function parcelsChargedTwice(posted: ReadonlyMap<string, ExpenseBill>): Promise<string[]> {
	const docs = await BillParcelsModel.find({ expenseBillId: { $in: [...posted.keys()] }, mode: 'itemised' })
		.lean()
		.exec();
	const links = docs.map((doc) => {
		const { expenseBillId, rows } = LinkWithRows.parse(doc);
		const plain = rows.flatMap(({ shipmentId, reason, trackingNumber }) =>
			shipmentId && !reason ? [{ id: trackingNumber, shipmentId }] : [],
		);
		return { expenseBillId, plain };
	});
	const charges = links.flatMap(({ expenseBillId, plain }) =>
		plain.map(({ shipmentId }) => ({
			shipmentId,
			expenseBillId,
			plain: plain.filter((row) => row.shipmentId === shipmentId).length,
		})),
	);
	const nameOf = (id: string) => posted.get(id)?.number ?? id;
	return links.flatMap(({ expenseBillId, plain }) => {
		const rows = repeatedRows(plain, charges, expenseBillId).map(({ row }) => row);
		return rows.length ? [`${nameOf(expenseBillId)} (${[...new Set(rows)].join(', ')})`] : [];
	});
}

async function everyPettyExpense(now: Date): Promise<PettyExpense[]> {
	const cash = new MongoCashRepository();
	const all: PettyExpense[] = [];
	for (let page = 1; ; page += 1) {
		const { items, total } = await cash.listPetty({
			from: '',
			to: istDay(now),
			search: '',
			boxIds: null,
			page,
			pageSize: PETTY_PAGE,
		});
		all.push(...items);
		if (page * PETTY_PAGE >= total) return all;
	}
}

/**
 * Migration 0097. Three checks the forms make now were not made on papers already saved, and this step names what they
 * would have stopped, for a person to look at:
 * - A-53: a parcel a courier charged for twice, on two bills or twice in one list, with no reason given;
 * - A-71: a petty cash GST bill whose tax was claimed on a head the GST law usually allows no credit on;
 * - A-03: a posted bill at 0% from a supplier with no GSTIN, for a service on which the buyer pays the GST.
 *
 * It changes nothing: a second charge may be right, a claim may stand on an exception, which services and heads are on
 * the lists waits for the CA, and the month may be filed; so no bill, voucher, self-invoice or return is touched.
 *
 * Safe to run twice: it only reads.
 */
export async function listBillsToCheck(now = new Date()): Promise<string> {
	const chart = await new MongoGeneralLedgerRepository().chart();
	const posted = new Map((await new MongoExpenseBillRepository().list({ status: 'posted' })).map((b) => [b.id, b]));
	const parcels = await parcelsChargedTwice(posted);

	const rulesOn = await rulesReader(chart, now, null);
	const noGst: string[] = [];
	for (const bill of posted.values()) {
		if (bill.supplierGstin || bill.reverseCharge) continue;
		const line = reverseChargeUnanswered(bill.lines, rulesOn(bill.billDate, bill.locationId));
		if (line) noGst.push(`${bill.number ?? bill.id} (${bill.supplierName}, ${bill.billDate}: ${line.what})`);
	}

	const blocked = await newestRules(BLOCKED_CREDIT_SET, now);
	const keyOf = new Map(chart.ledgers.map((ledger) => [ledger.id, ledger.systemKey]));
	const claimed: string[] = [];
	for (const paid of await everyPettyExpense(now)) {
		// `credit` is on every bill paid since the form asks; one without it had its tax claimed whatever the head.
		if (!paid.gst || paid.gst.credit) continue;
		if (!(paid.gst.cgstPaise + paid.gst.sgstPaise + paid.gst.igstPaise)) continue;
		if (usuallyBlocked(blocked, keyOf.get(paid.headLedgerId) ?? null, paid.gst.billDate))
			claimed.push(`${paid.number} (${paid.headName}, ${paid.gst.billDate})`);
	}

	const said = [
		parcels.length ? `courier bills charging for a parcel twice with no reason: ${parcels.sort().join('; ')}` : '',
		claimed.length
			? `petty cash bills whose GST was claimed on a head that usually allows no credit: ${claimed.sort().join('; ')}`
			: '',
		noGst.length
			? `bills with no GST from a supplier without a GSTIN, for a service on the reverse-charge list: ${noGst.sort().join('; ')}`
			: '',
	].filter(Boolean);
	if (!said.length) return 'no courier bill, petty cash bill or unregistered supplier’s bill waits for a check';
	return `FOR A PERSON, to look at with the CA: ${said.join('. Also ')}. Nothing was changed`;
}
