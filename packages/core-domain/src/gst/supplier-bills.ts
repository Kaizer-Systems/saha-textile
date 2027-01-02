import type {
	ExpenseBill,
	PaymentVoucher,
	PurchaseEntry,
	PurchaseReturn,
	StockTransfer,
	SupplierPayment,
} from '@saha-textile/contracts';

import { standingSetOffs } from '../orders/business-set-off';
import { istDay } from '../purchasing/fiscal-year';
import { anyHead, wholeTax, type Rule37Bill } from './credit-moves';
import { noteNumberKey, type BooksBill, type TaxHeads } from './gstr2b-rules';

/**
 * How a document of ours that booked a supplier's GST reads as a bill GSTR-2B may list, and as a bill rule 37 watches.
 * Pure; amounts are paise. The 2B match, GSTR-3B and the release step that replays earlier returns read the same ones.
 */

const paise = (inr: number): number => Math.round(inr * 100);
const taxed = (bill: BooksBill): BooksBill | null => (bill.igst + bill.cgst + bill.sgst > 0 ? bill : null);

/**
 * The first day a bill's credit may be claimed: the later of its own day and the day what it bills was received
 * (s.16(2)(a) and (b); goods in lots, the day of the last lot). Every reader of a bill's credit month takes it from here.
 */
export const creditFromDay = (billDate: string, receivedOn: string): string =>
	receivedOn > billDate ? receivedOn : billDate;

/** A purchase entry, when it claims credit from a supplier with a GSTIN. */
export function purchaseBill(e: PurchaseEntry): BooksBill | null {
	if (!e.itcClaimable || !e.supplierGstin) return null;
	return taxed({
		entryId: e.id,
		entryNumber: e.number ?? '',
		supplierGstin: e.supplierGstin.toUpperCase(),
		supplierName: e.supplierName,
		billNumber: e.billNumber,
		billDate: e.billDate,
		creditFrom: creditFromDay(e.billDate, e.goodsReceivedOn),
		taxable: paise(e.totals.taxableINR),
		igst: paise(e.totals.igstINR),
		cgst: paise(e.totals.cgstINR),
		sgst: paise(e.totals.sgstINR),
	});
}

/**
 * The part of a document's tax that is never credit (s.17(5)), by head: IGST from another State, else half CGST and half
 * SGST, a paisa over to CGST, as the claimable part is split.
 */
export function blockedHeads(of: { blockedTaxINR: number; interState: boolean }): TaxHeads {
	const tax = paise(of.blockedTaxINR);
	const half = of.interState ? 0 : Math.floor(tax / 2);
	return { igst: of.interState ? tax : 0, cgst: of.interState ? 0 : tax - half, sgst: half };
}

/**
 * An expense bill from a supplier with a GSTIN: its claimable tax, and the blocked part beside it, so its line in 2B is
 * compared with all of the bill's tax and claims only what may be claimed. It bills a service, taken as received by the
 * bill's own day.
 * One under reverse charge is marked and carries all the tax we pay on it: its line finds it and claims nothing (NB-09).
 */
export function expenseBill(b: ExpenseBill): BooksBill | null {
	if (!b.supplierGstin) return null;
	const claims: TaxHeads = { igst: paise(b.igstINR), cgst: paise(b.cgstINR), sgst: paise(b.sgstINR) };
	const blocked = blockedHeads(b);
	const whole = wholeTax({ ...claims, blocked });
	// Blocked tax alone is still a bill the 2B may list: it is found there and claims nothing.
	if (!anyHead(whole)) return null;
	return {
		entryId: b.id,
		entryNumber: b.number ?? '',
		supplierGstin: b.supplierGstin.toUpperCase(),
		supplierName: b.supplierName,
		billNumber: b.billNumber,
		billDate: b.billDate,
		creditFrom: b.billDate,
		taxable: paise(b.taxableINR),
		...(b.reverseCharge
			? { ...whole, reverseCharge: true }
			: { ...claims, ...(anyHead(blocked) ? { blocked } : {}) }),
	};
}

/**
 * A branch invoice another GSTIN of the company sent (a supply between two registrations of one PAN, s.25(4)), once its
 * goods arrived, with the tax on what arrived, as the receipt booked it (audit V-16). Two registrations of one PAN carry
 * one legal name.
 */
export function branchInvoiceBill(
	transfer: StockTransfer & { branchInvoice: NonNullable<StockTransfer['branchInvoice']> },
	legalName: string,
): { bill: BooksBill; receivedOn: string } | null {
	const receipt = transfer.timeline.find((s) => s.status === 'received' || s.status === 'received_short');
	if (!receipt) return null;
	const invoice = transfer.branchInvoice;
	const cost = paise(transfer.valueINR);
	const arrived = cost - paise(transfer.shortValueINR);
	const receivedOn = istDay(receipt.at);
	const share = (inr: number) => (cost ? Math.round((paise(inr) * arrived) / cost) : 0);
	return {
		bill: {
			entryId: transfer.id,
			entryNumber: transfer.number,
			supplierGstin: invoice.fromGstin.toUpperCase(),
			supplierName: legalName,
			billNumber: invoice.number,
			billDate: invoice.date,
			creditFrom: creditFromDay(invoice.date, receivedOn),
			taxable: paise(invoice.taxableINR),
			igst: share(invoice.igstINR),
			cgst: share(invoice.cgstINR),
			sgst: share(invoice.sgstINR),
		},
		receivedOn,
	};
}

/**
 * A bill set off against what the same supplier owes us is paid on the set-off's day: rule 37 asks for the value and
 * the tax to be paid to the supplier, and a set-off pays them by letting go of what they owe.
 */
const setOffPayments = (rows: PurchaseEntry['businessSetOffs']): Rule37Bill['payments'] =>
	standingSetOffs(rows).map(({ on, amountINR }) => ({ paidOn: on, paise: paise(amountINR) }));

/**
 * Rule 37's view of a purchase entry: paid by what reached the supplier and the TDS deducted from it (audit V-03, CA
 * round 4 J1.1 (a): the TDS is paid to the Government on the supplier's behalf), lowered by our debit notes.
 */
export function purchaseUnpaid(e: PurchaseEntry, payments: readonly SupplierPayment[], dueOn: string): Rule37Bill {
	return {
		entryId: e.id,
		billDate: e.billDate,
		dueOn,
		totalPaise: paise(e.totals.totalINR),
		creditedPaise: paise(e.creditedINR),
		payments: [
			...payments
				.filter((p) => !p.reversedAt)
				.map((p) => ({ paidOn: p.paidOn, paise: paise(p.amountINR + p.tdsINR) })),
			...setOffPayments(e.businessSetOffs),
		],
	};
}

/**
 * Rule 37's view of an expense bill: paid by its payment vouchers, the advance and the set-offs against it, less credit
 * notes.
 */
export function expenseUnpaid(b: ExpenseBill, vouchers: readonly PaymentVoucher[], dueOn: string): Rule37Bill {
	return {
		entryId: b.id,
		billDate: b.billDate,
		dueOn,
		totalPaise: paise(b.totalINR),
		creditedPaise: paise(b.creditedINR ?? 0),
		payments: [
			...vouchers
				.filter((v) => v.status === 'paid')
				.map((v) => ({ paidOn: v.date, paise: paise(v.amountINR + v.tdsINR) })),
			...(b.setOffs ?? []).map((s) => ({ paidOn: s.date, paise: paise(s.amountINR) })),
			...setOffPayments(b.businessSetOffs),
		],
	};
}

/** The bill of ours a supplier's credit or debit note is on, and our own note to the supplier it settled. */
export interface SupplierNotePair {
	billNumber: string;
	entryId: string;
	entryNumber: string;
	ourNote: string | null;
	/** The part of the note's tax that was never credit (s.17(5)), so the books took none of it back; absent: none. */
	blocked?: TaxHeads;
}

/**
 * The bill each supplier's note is on (core `noteNumberKey` → the pair; audit C-15): by our note to the supplier it
 * settled, whose settlement names the supplier's note, or by the credit notes recorded on an expense bill.
 */
export function supplierNotePairs(
	entries: readonly PurchaseEntry[],
	returns: readonly PurchaseReturn[],
	expenseBills: readonly ExpenseBill[],
): Map<string, SupplierNotePair> {
	const entryById = new Map(entries.map((e) => [e.id, e]));
	const pairs = new Map<string, SupplierNotePair>();
	for (const ret of returns) {
		const e = entryById.get(ret.purchaseEntryId);
		if (!e?.supplierGstin) continue;
		for (const settled of ret.settlements)
			if (settled.how === 'credit_note' && settled.reference)
				pairs.set(noteNumberKey(e.supplierGstin, settled.reference), {
					billNumber: e.billNumber,
					entryId: e.id,
					entryNumber: e.number ?? '',
					ourNote: ret.number,
				});
	}
	for (const b of expenseBills)
		for (const credit of b.supplierGstin ? (b.creditNotes ?? []) : [])
			pairs.set(noteNumberKey(b.supplierGstin as string, credit.number), {
				billNumber: b.billNumber,
				entryId: b.id,
				entryNumber: b.number ?? '',
				ourNote: null,
				...(credit.blockedTaxINR > 0 ? { blocked: blockedHeads({ ...credit, interState: b.interState }) } : {}),
			});
	return pairs;
}
