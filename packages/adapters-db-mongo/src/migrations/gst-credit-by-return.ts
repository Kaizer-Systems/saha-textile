import {
	GstReturnDraft,
	type ExpenseBill,
	type GstCreditWaiting,
	type PurchaseEntry,
	type TaxRuleEntry,
} from '@saha-textile/contracts';
import {
	annualFiledOn,
	billClaimEndsOn,
	branchInvoiceBill,
	claimableIn,
	coveredMonths,
	creditOfApprovedReturn,
	defaultStockLocation,
	expenseBill,
	expenseUnpaid,
	GST_LAW_SET,
	GST_RETURNS_SET,
	GST_YEAR_SET,
	locationsUnder,
	oldestOpenYearStart,
	purchaseBill,
	purchaseUnpaid,
	resolveRole,
	schemeOn,
	supplierNotePairs,
	unpaidLimitDay,
	type BooksBill,
	type CreditByReturn,
	type Rule37Bill,
	type TaxHeads,
} from '@saha-textile/core-domain';

import { GstReturnDraftModel } from '../models/bank.model';
import { JournalVoucherModel } from '../models/ledger.model';
import { PurchaseInvoiceModel, type AggregateDoc } from '../models/purchasing.model';
import { MongoCompanyRepository } from '../repositories/company.repository';
import { MongoExpenseBillRepository } from '../repositories/expense-bill.repository';
import { MongoGstr2bRepository, MongoGstReturnDraftRepository } from '../repositories/gst-draft.repository';
import { MongoGeneralLedgerRepository, MongoGstReturnRepository } from '../repositories/ledger.repository';
import { MongoLocationRepository } from '../repositories/location.repository';
import {
	MongoPurchaseReturnRepository,
	MongoShopDetailsRepository,
	MongoSupplierPaymentRepository,
} from '../repositories/purchasing.repository';
import { MongoPaymentVoucherRepository } from '../repositories/self-invoices.repository';
import { MongoTransferRepository } from '../repositories/transfer.repository';
import { newestRules } from './reverse-charge-bills-to-check';

const rupees = (paise: number): string => `${paise < 0 ? '−' : ''}₹${(Math.abs(paise) / 100).toFixed(2)}`;
const said = (tax: TaxHeads): string => `IGST ${rupees(tax.igst)}, CGST ${rupees(tax.cgst)}, SGST ${rupees(tax.sgst)}`;
const monthEnd = (month: string): string => {
	const [y, m] = month.split('-').map(Number) as [number, number];
	return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
/** Whether a bill was in the books at a moment: posted by then, and not cancelled yet. */
const stoodAt = (at: string, bill: { postedAt: string | null; undoneAt: string | null }): boolean =>
	!!bill.postedAt && bill.postedAt <= at && (!bill.undoneAt || bill.undoneAt > at);

/** Our bills of a GSTIN as they stood at a moment, those cancelled since included. */
async function billsAt(at: string, from: string, to: string, here: ReadonlySet<string>, stock: string | null) {
	const docs = await PurchaseInvoiceModel.find({
		status: { $in: ['posted', 'void'] },
		billDate: { $gte: from, $lte: to },
	})
		.lean<AggregateDoc[]>()
		.exec();
	const entries = docs
		.map(({ _id, ...rest }) => ({ ...rest, id: _id }) as unknown as PurchaseEntry)
		.filter((e) => here.has(e.locationId ?? stock ?? '') && stoodAt(at, { ...e, undoneAt: e.voidedAt }));
	const expense: ExpenseBill[] = (await new MongoExpenseBillRepository().list({ from, to })).filter(
		(b) => here.has(b.locationId) && stoodAt(at, { ...b, undoneAt: b.cancelledAt }),
	);
	return { entries, expense };
}

/** The credit each late bill's claim voucher (`<key>:claim`) moved, by the voucher's day. */
async function lateClaims(billIds: readonly string[]) {
	const { ledgers } = await new MongoGeneralLedgerRepository().chart();
	const docs = await JournalVoucherModel.find({
		'source.id': { $in: billIds },
		idempotencyKey: { $regex: /:claim$/ },
		reversalOfId: null,
	})
		.setOptions({ strictQuery: false })
		.lean<AggregateDoc[]>()
		.exec();
	if (!docs.length) return [];
	const headOf = new Map(
		(['igst', 'cgst', 'sgst'] as const).map((head) => [resolveRole(ledgers, `input_${head}`).id, head]),
	);
	return docs.map((doc) => {
		const tax: TaxHeads = { igst: 0, cgst: 0, sgst: 0 };
		for (const line of doc.lines as { ledgerId: string; debitPaise: number; creditPaise: number }[]) {
			const head = headOf.get(line.ledgerId);
			if (head) tax[head] += line.debitPaise - line.creditPaise;
		}
		return { billId: (doc.source as { id: string }).id, date: doc.date as string, tax };
	});
}

/** Rule 37's view, at that moment, of each bill whose unpaid limit ended by the return's last day. */
async function unpaidAt(
	at: string,
	last: string,
	{ entries, expense }: Awaited<ReturnType<typeof billsAt>>,
	law: readonly TaxRuleEntry[],
): Promise<Map<string, Rule37Bill>> {
	const found = new Map<string, Rule37Bill>();
	const dueBy = (billDate: string) => {
		const dueOn = unpaidLimitDay(billDate, law);
		return dueOn && dueOn <= last ? dueOn : null;
	};
	for (const e of entries.filter((one) => purchaseBill(one))) {
		const dueOn = dueBy(e.billDate);
		if (!dueOn) continue;
		const payments = await new MongoSupplierPaymentRepository().forEntry(e.id);
		// A payment taken back since still counted then.
		const then = payments.map((p) => (p.reversedAt && p.reversedAt > at ? { ...p, reversedAt: null } : p));
		found.set(e.id, purchaseUnpaid(e, then, dueOn));
	}
	for (const b of expense.filter((one) => !one.reverseCharge && expenseBill(one))) {
		const dueOn = dueBy(b.billDate);
		if (!dueOn) continue;
		const vouchers = await new MongoPaymentVoucherRepository().forDocument('expenseBill', b.id);
		const then = vouchers.map((v) => (v.cancelledAt && v.cancelledAt > at ? { ...v, status: 'paid' as const } : v));
		found.set(b.id, expenseUnpaid(b, then, dueOn));
	}
	return found;
}

/**
 * Migration 0103 (review R2-07, R2-04, R2-03). A GSTR-3B now keeps what it did to the credit of each supplier's bill, and
 * the returns after it start from that: a bill is claimed once, credit comes back only as far as it was taken back, and a
 * bill cancelled after it was claimed gives its credit back in the next return. A return approved or filed before has no
 * such list, and the next one would take its bills for unclaimed.
 *
 * This step writes the list of each of them, oldest first, from its bills, its GSTR-2B and the payments as they stood
 * when it was approved, by the rules it was worked out with (core `creditOfApprovedReturn`), and compares the list with
 * the return's own figures. Where the two differ the list is kept as worked out, the difference stands on the return
 * ("credit filed differs") and the return is named here for the accountant.
 *
 * No figure, portal file, voucher, bill or month changes. Safe to run twice: a return with its list is left alone.
 */
export async function keepWhatReturnsClaimed(now = new Date()): Promise<string> {
	const companies = new MongoCompanyRepository();
	const [registrations, locations, shop, filings] = await Promise.all([
		companies.listRegistrations(),
		new MongoLocationRepository().list(),
		new MongoShopDetailsRepository().get(),
		new MongoGstReturnRepository().list(),
	]);
	const law = [...(await newestRules(GST_LAW_SET, now)), ...(await newestRules(GST_YEAR_SET, now))];
	const rules = await newestRules(GST_RETURNS_SET, now);
	const home = registrations.find((row) => row.gstin === shop?.gstin?.trim()) ?? null;
	const stock = defaultStockLocation(locations);
	let filled = 0;
	const differ: string[] = [];
	for (const registration of registrations) {
		const filed = new Set(
			filings
				.filter((f) => f.gstRegistrationId === registration.id && f.returnType === 'GSTR-3B')
				.map((f) => f.month),
		);
		const returns = (await new MongoGstReturnDraftRepository().listForRegistration(registration.id))
			.map((doc) => GstReturnDraft.parse(doc))
			.filter(
				(d) =>
					d.returnType === 'GSTR-3B' &&
					(d.status === 'approved' || d.status === 'filed' || filed.has(d.month)),
			)
			.sort((a, b) => a.month.localeCompare(b.month));
		if (returns.every((d) => d.credit)) continue;
		const here = locationsUnder(registration.id, locations, home);
		const imports = await new MongoGstr2bRepository().listForRegistration(registration.id);
		const annual = annualFiledOn(filings, registration.id, law);
		const earlier: CreditByReturn[] = [];
		for (const draft of returns) {
			const covered = coveredMonths('GSTR-3B', draft.month, schemeOn(registration, draft.month));
			const months = covered.length ? covered : [draft.month];
			if (draft.credit) {
				earlier.push({ months, credit: draft.credit });
				continue;
			}
			const at = draft.approvedAt ?? draft.preparedAt;
			const last = monthEnd(draft.month);
			const from = oldestOpenYearStart(last, law);
			const ours = await billsAt(at, from, last, here, stock);
			const branches = (await new MongoTransferRepository().branchInvoicesTo(registration.gstin, from, last))
				.flatMap((transfer) => branchInvoiceBill(transfer, registration.legalName) ?? [])
				.filter(({ receivedOn }) => receivedOn <= last);
			const bills: BooksBill[] = [
				...ours.entries.flatMap((e) => purchaseBill(e) ?? []),
				...ours.expense.flatMap((b) => expenseBill(b) ?? []),
				...branches.map(({ bill }) => bill),
			];
			const suppliers = [...new Set(ours.entries.map((e) => e.supplierId))];
			const sentBack = [];
			for (const id of suppliers) sentBack.push(...(await new MongoPurchaseReturnRepository().forSupplier(id)));
			const { credit, differs } = creditOfApprovedReturn({
				months,
				earlier,
				draft,
				imports: imports.filter(({ month }) => month <= draft.month),
				bills,
				late: await lateClaims(bills.map(({ entryId }) => entryId)),
				unpaid: await unpaidAt(at, last, ours, law),
				claimable: (billDate, month) =>
					claimableIn(month, schemeOn(registration, month), billClaimEndsOn(billDate, law, annual)),
				noteBill: new Map(
					[...supplierNotePairs(ours.entries, sentBack, ours.expense)].map(([key, pair]) => [
						key,
						pair.entryId,
					]),
				),
				law,
				rules,
			});
			const waiting: GstCreditWaiting[] = differs
				? [{ why: 'credit_not_as_filed', supplierName: '', number: '', billId: null, tax: differs }]
				: [];
			// Its own figures stay as approved: only the list is added, and only where there is none.
			const { modifiedCount } = await GstReturnDraftModel.updateOne(
				{ _id: draft.id, credit: { $exists: false } },
				{ $set: { credit, waiting } },
			)
				.setOptions({ strictQuery: false })
				.exec();
			filled += modifiedCount;
			earlier.push({ months, credit });
			if (differs) differ.push(`${registration.gstin} ${draft.month} (${said(differs)})`);
		}
	}
	if (!filled) return 'every approved GSTR-3B already says what it claimed on each bill';
	const kept = `${filled} approved GSTR-3B ${filled === 1 ? 'return now says' : 'returns now say'} what was claimed on each bill`;
	return differ.length
		? `${kept}. FOR THE ACCOUNTANT: the figures of these differ from what their bills, GSTR-2B and payments give, by the amounts here (a minus: less was filed): ${differ.join('; ')}. Compare each with the return as filed; its bills are taken as claimed as they were worked out`
		: kept;
}
