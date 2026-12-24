import { Inject, Injectable, Optional } from '@nestjs/common';
import {
	VoucherKind,
	type ExpenseBill,
	type JournalVoucher,
	type PurchaseEntry,
	type SelfInvoice,
	type TaxRuleEntry,
} from '@saha-textile/contracts';
import {
	claimFrom2b,
	defaultStockLocation,
	inwardSupplies,
	nonGstOn,
	oldestOpenYearStart,
	resolveRole,
	restrictedIn2b,
	isdCreditInBooks,
	reversedInBooks,
	rule37,
	unpaidLimitDay,
	type GeneralLedgerRepository,
	type Gstr3bInput,
	type ExpenseBillRepository,
	type InwardLine,
	type PaymentVoucherRepository,
	type PurchaseEntryRepository,
	type Rule37Bill,
	type SelfInvoiceRepository,
	type SupplierPaymentRepository,
	type TaxHeads,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import {
	EXPENSE_BILL_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	PAYMENT_VOUCHER_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	SELF_INVOICE_REPOSITORY,
	SUPPLIER_PAYMENT_REPOSITORY,
} from '../infra/tokens';
import { gstLaw } from './gst-law-entries';
import { GstLocations, type GstPlaces } from './gst-locations';
import { Gstr2bService } from './gstr2b.service';
import { LateInputClaims } from './late-input-claims';

const paise = (inr: number) => Math.round(inr * 100);
const addHeads = (a: TaxHeads, b: TaxHeads): TaxHeads => ({
	igst: a.igst + b.igst,
	cgst: a.cgst + b.cgst,
	sgst: a.sgst + b.sgst,
});
const PAGE = 200;

/** What GSTR-3B takes from the books and 2B, beyond the filed GSTR-1. */
export type Gstr3bBooks = Omit<Gstr3bInput, 'gstin' | 'month' | 'gstr1Portal' | 'adjustments'>;

/**
 * GSTR-3B's inputs for a GSTIN and month (accounts brief G6): reverse-charge self-invoices issued in the month, credit
 * from 2B's accepted lines, credit the books took back (s.17(5)(h)), and rule 37's 180-day reversals and reclaims.
 */
@Injectable()
export class Gstr3bInputs {
	constructor(
		@Inject(Gstr2bService) private readonly gstr2b: Pick<Gstr2bService, 'rows' | 'receivedBranchInvoices'>,
		@Inject(SELF_INVOICE_REPOSITORY) private readonly selfInvoices: Pick<SelfInvoiceRepository, 'issuedForGstin'>,
		@Inject(GENERAL_LEDGER_REPOSITORY)
		private readonly ledger: Pick<GeneralLedgerRepository, 'chart' | 'listVouchers'>,
		/** Audit V-02: a GSTIN's locations by the one location→registration rule (`GstLocations`). */
		@Inject(GstLocations) private readonly places: Pick<GstLocations, 'under'>,
		@Inject(PURCHASE_ENTRY_REPOSITORY) private readonly entries: Pick<PurchaseEntryRepository, 'postedBetween'>,
		@Inject(SUPPLIER_PAYMENT_REPOSITORY) private readonly payments: Pick<SupplierPaymentRepository, 'forEntry'>,
		@Inject(EXPENSE_BILL_REPOSITORY) private readonly expenseBills: Pick<ExpenseBillRepository, 'list' | 'get'>,
		@Inject(PAYMENT_VOUCHER_REPOSITORY) private readonly vouchers: Pick<PaymentVoucherRepository, 'forDocument'>,
		/** Owner lock 12 Dec 2026: rule 37's days, the non-GST headings and the s.16(4) look-back are RS-GST rule data. */
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
		/** Audit A-21: the credit of bills booked late, by the month each claim voucher moved it; without it, none. */
		@Optional()
		@Inject(LateInputClaims)
		private readonly lateClaims: Pick<LateInputClaims, 'at'> | null = null,
	) {}

	async collect(gstRegistrationId: string, month: string): Promise<Gstr3bBooks> {
		const first = `${month}-01`;
		const [y, m] = month.split('-').map(Number) as [number, number];
		const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
		const [places, law] = await Promise.all([this.places.under(gstRegistrationId), gstLaw(this.templates)]);
		const bills = await this.billsUnder(places, oldestOpenYearStart(last, law), last);
		const [invoices, twoB, books, rule, late] = await Promise.all([
			this.selfInvoices.issuedForGstin(gstRegistrationId, first, last),
			this.gstr2b.rows(gstRegistrationId, month),
			this.fromBooks(first, last, places.here),
			this.rule37(month, last, bills, law),
			this.lateClaims?.at(places.here) ?? [],
		]);
		// A-21: a late bill's credit counts in the return of the month its claim voucher is dated, once: there, and
		// never through any month's 2B. s.16(4) still goes by the bill's own date: only a bill inside the claimable
		// window read above (`oldestOpenYearStart`, RS-GST) counts.
		const claimable = new Set([...bills.entries.map((e) => e.id), ...bills.expense.map((b) => b.id)]);
		const lateClaims = late
			.filter((claim) => claim.date >= first && claim.date <= last && claimable.has(claim.billId))
			.reduce((sum, claim) => addHeads(sum, claim.tax), { igst: 0, cgst: 0, sgst: 0 });
		return {
			selfInvoices: invoices.map((s) => ({
				taxable: paise(s.taxableINR),
				igst: paise(s.igstINR),
				cgst: paise(s.cgstINR),
				sgst: paise(s.sgstINR),
				// Revision 10, H2: claimed in 4(A)(2).
				importOfServices: !!s.importOfServices,
			})),
			blockedReverseCharge: await this.blockedReverseCharge(invoices),
			twoBImported: twoB.doc !== null,
			// A late bill's own 2B line adds nothing: core `match2b` counts its claim voucher instead (A-21).
			itc2b: claimFrom2b(twoB.rows, new Set(late.map((claim) => claim.billId))),
			// Audit C-16 (NB-17), 4(D)(2): credit the month's 2B marks as not available.
			restricted: restrictedIn2b(twoB.rows),
			lateClaims,
			acceptedNotInBooks: twoB.rows.filter((r) => r.result === 'only_2b' && r.action === 'accept').length,
			reversedInBooks: books.reversed,
			rule37: rule.reversed,
			reclaimed: rule.reclaimed,
			// Audit V-04: each bill's part, which table 5.1's interest is suggested on.
			rule37Reversals: rule.reversals,
			isdCredit: books.isd,
			inward: inwardSupplies(inwardLines(bills, places, first, law)),
		};
	}

	/**
	 * Posted bills from two days to the month's end at the GSTIN's locations: purchase entries at the location they were
	 * received at (the default stock location for entries made before "Received at"; audit 2 A-04), expense bills at the
	 * location they are billed to.
	 */
	private async billsUnder(places: GstPlaces, from: string, last: string): Promise<GstBills> {
		if (!places.here.size) return { entries: [], expense: [] };
		const stock = defaultStockLocation(places.all);
		const [entries, expense] = await Promise.all([
			this.entries.postedBetween(from, last),
			this.expenseBills.list({ status: 'posted', from, to: last }),
		]);
		return {
			entries: entries
				.map((e) => ({ ...e, locationId: e.locationId ?? stock }))
				.filter((e): e is PlacedEntry => !!e.locationId && places.here.has(e.locationId)),
			expense: expense.filter((b) => places.here.has(b.locationId)),
		};
	}

	/**
	 * Input credit the books took between two days at a GSTIN's locations, by month (GSTR-9 table 6): purchase entries
	 * with credit by their bill's day (audit 2 A-04: at the location they were received at), expense bills' claimable
	 * tax less their credit notes' (audit V-05) — a note by its own day, on a bill of an earlier year too, as far back as
	 * credit may still be claimed (review R P10) — and branch invoices received from another GSTIN of the company, on
	 * the day the goods came in (audit V-16). Reverse charge is the self-invoices', read by the caller.
	 */
	async creditTaken(gstRegistrationId: string, from: string, to: string): Promise<Map<string, number>> {
		const [places, law] = await Promise.all([this.places.under(gstRegistrationId), gstLaw(this.templates)]);
		const [bills, branches, late] = await Promise.all([
			this.billsUnder(places, oldestOpenYearStart(from, law), to),
			this.gstr2b.receivedBranchInvoices(gstRegistrationId, from, to),
			this.lateClaims?.at(places.here) ?? [],
		]);
		// A-21: a bill booked late took its credit on the day its claim voucher is dated, not on its bill's day.
		const claimedLate = new Set(late.map((claim) => claim.billId));
		const byMonth = new Map<string, number>();
		const add = (day: string, amount: number) =>
			byMonth.set(day.slice(0, 7), (byMonth.get(day.slice(0, 7)) ?? 0) + amount);
		const tax = (t: { igstINR: number; cgstINR: number; sgstINR: number }) =>
			paise(t.igstINR + t.cgstINR + t.sgstINR);
		const inYear = (day: string) => day >= from && day <= to;
		for (const e of bills.entries)
			if (e.itcClaimable && inYear(e.billDate) && !claimedLate.has(e.id)) add(e.billDate, tax(e.totals));
		for (const claim of late.filter((c) => inYear(c.date)))
			add(claim.date, claim.tax.igst + claim.tax.cgst + claim.tax.sgst);
		for (const b of bills.expense.filter((x) => !x.reverseCharge)) {
			if (inYear(b.billDate) && !claimedLate.has(b.id)) add(b.billDate, tax(b));
			for (const note of (b.creditNotes ?? []).filter((n) => inYear(n.date))) add(note.date, -tax(note));
		}
		for (const { bill, receivedOn } of branches.filter((b) => b.receivedOn <= to))
			add(receivedOn, bill.igst + bill.cgst + bill.sgst);
		return byMonth;
	}

	/** Input tax the books took back between two days at a GSTIN's locations (GSTR-9 table 7). */
	async reversedFor(gstRegistrationId: string, from: string, to: string): Promise<TaxHeads> {
		const { here } = await this.places.under(gstRegistrationId);
		const [books, invoices] = await Promise.all([
			this.fromBooks(from, to, here),
			this.selfInvoices.issuedForGstin(gstRegistrationId, from, to),
		]);
		// D7.10 (a): 3B's 4(B)(1) carries the blocked reverse-charge tax, so the year's reversals do too (table 7).
		return addHeads(books.reversed, await this.blockedReverseCharge(invoices));
	}

	/**
	 * CA question D7.10 (a): the blocked part (s.17(5)) of the reverse-charge tax on bills whose self-invoices were
	 * issued (an expense bill's blocked lines); 4(B)(1) takes it back, as the books keep it in the expense's cost.
	 */
	private async blockedReverseCharge(invoices: readonly SelfInvoice[]): Promise<TaxHeads> {
		const blocked: TaxHeads = { igst: 0, cgst: 0, sgst: 0 };
		for (const invoice of invoices) {
			const bill = invoice.expenseBillId ? await this.expenseBills.get(invoice.expenseBillId) : null;
			const tax = paise(bill?.blockedTaxINR ?? 0);
			if (invoice.interState) blocked.igst += tax;
			else {
				const half = Math.round(tax / 2);
				blocked.cgst += half;
				blocked.sgst += tax - half;
			}
		}
		return blocked;
	}

	/**
	 * From the month's vouchers at the GSTIN's locations: 4B(1), input tax the books took back, and 4A(4), credit an ISD
	 * distributed to it; nothing before the books are set up.
	 */
	private async fromBooks(
		from: string,
		to: string,
		here: ReadonlySet<string>,
	): Promise<{ reversed: TaxHeads; isd: TaxHeads }> {
		const chart = await this.ledger.chart();
		let ids: Record<keyof TaxHeads, string>;
		try {
			ids = {
				igst: resolveRole(chart.ledgers, 'input_igst').id,
				cgst: resolveRole(chart.ledgers, 'input_cgst').id,
				sgst: resolveRole(chart.ledgers, 'input_sgst').id,
			};
		} catch {
			return { reversed: { igst: 0, cgst: 0, sgst: 0 }, isd: { igst: 0, cgst: 0, sgst: 0 } };
		}
		const vouchers: JournalVoucher[] = [];
		for (let page = 1; ; page += 1) {
			const found = await this.ledger.listVouchers({
				from,
				to,
				kinds: VoucherKind.options,
				search: '',
				page,
				pageSize: PAGE,
			});
			vouchers.push(...found.items);
			if (vouchers.length >= found.total || !found.items.length) break;
		}
		return { reversed: reversedInBooks(vouchers, ids, here), isd: isdCreditInBooks(vouchers, ids, here) };
	}

	/**
	 * Rule 37 over bills whose unpaid limit (RS-GST `itc_unpaid_days`, by the bill's date) has ended by the month's last
	 * day: purchase entries and expense bills (brief 25 EB2) at the GSTIN's locations, on their claimable tax. A bill is paid by what reached the supplier and the TDS
	 * deducted from it (audit V-03, CA round 4 J1.1 (a): the TDS is paid to the Government on the supplier's behalf),
	 * by an advance set against it, and lowered by the supplier's credit notes and our debit notes. A bill under reverse
	 * charge is left out: its tax is paid to the Government by us, not owed to the supplier (second proviso to s.16(2)).
	 */
	private async rule37(month: string, last: string, bills: GstBills, law: readonly TaxRuleEntry[]) {
		const dueBy = (billDate: string) => {
			const dueOn = unpaidLimitDay(billDate, law);
			return dueOn !== null && dueOn <= last ? dueOn : null;
		};
		const due = bills.entries.flatMap((e) => {
			const dueOn = e.itcClaimable && e.supplierGstin ? dueBy(e.billDate) : null;
			return dueOn ? [{ e, dueOn }] : [];
		});
		const expense = bills.expense.flatMap((b) => {
			const credit = b.supplierGstin && !b.reverseCharge ? b.cgstINR + b.sgstINR + b.igstINR : 0;
			const dueOn = credit > 0 ? dueBy(b.billDate) : null;
			return dueOn ? [{ b, dueOn }] : [];
		});
		const expenseBills: Rule37Bill[] = await Promise.all(
			expense.map(async ({ b, dueOn }) => ({
				entryId: b.id,
				billDate: b.billDate,
				dueOn,
				totalPaise: paise(b.totalINR),
				creditedPaise: paise(b.creditedINR ?? 0),
				tax: { igst: paise(b.igstINR), cgst: paise(b.cgstINR), sgst: paise(b.sgstINR) },
				payments: [
					...(await this.vouchers.forDocument('expenseBill', b.id))
						.filter((v) => v.status === 'paid')
						.map((v) => ({ paidOn: v.date, paise: paise(v.amountINR + v.tdsINR) })),
					...(b.setOffs ?? []).map((s) => ({ paidOn: s.date, paise: paise(s.amountINR) })),
				],
			})),
		);
		const entries: Rule37Bill[] = await Promise.all(
			due.map(async ({ e, dueOn }) => ({
				entryId: e.id,
				billDate: e.billDate,
				dueOn,
				totalPaise: paise(e.totals.totalINR),
				creditedPaise: paise(e.creditedINR),
				tax: { igst: paise(e.totals.igstINR), cgst: paise(e.totals.cgstINR), sgst: paise(e.totals.sgstINR) },
				payments: (await this.payments.forEntry(e.id))
					.filter((p) => !p.reversedAt)
					.map((p) => ({ paidOn: p.paidOn, paise: paise(p.amountINR + p.tdsINR) })),
			})),
		);
		return rule37([...entries, ...expenseBills], month);
	}
}

/** A purchase entry with the location it counts at. */
type PlacedEntry = PurchaseEntry & { locationId: string };

/** A GSTIN's posted purchase entries and expense bills over the days read. */
interface GstBills {
	entries: PlacedEntry[];
	expense: ExpenseBill[];
}

/**
 * Audit V-04, table 5: the month's bills' lines with no GST, from the month's first day: a composition supplier's
 * purchase whole, purchase and expense lines at 0% (exempt, nil rated, or outside GST by their code, RS-GST
 * `non_gst_goods` on the bill's date). A bill under reverse charge (from abroad, or on the list) is in 3.1(d), not here.
 */
function inwardLines(bills: GstBills, places: GstPlaces, first: string, law: readonly TaxRuleEntry[]): InwardLine[] {
	const stateOf = new Map(places.all.map((l) => [l.id, l.stateCode]));
	const lines: InwardLine[] = [];
	for (const e of bills.entries.filter((x) => x.billDate >= first)) {
		const interState = e.supplierStateCode !== stateOf.get(e.locationId);
		const composition = e.supplierKind === 'composition';
		if (composition)
			lines.push({ taxable: paise(e.totals.taxableINR), ratePct: 0, nonGst: false, interState, composition });
		else
			for (const l of e.lines)
				lines.push({
					taxable: paise(l.taxableINR),
					ratePct: l.gstRatePct,
					nonGst: nonGstOn(l.hsnOnBill ?? l.productHsn ?? '', e.billDate, law),
					interState,
					composition,
				});
	}
	for (const b of bills.expense.filter((x) => x.billDate >= first && !x.reverseCharge))
		for (const l of b.lines)
			lines.push({
				taxable: paise(l.taxableINR),
				ratePct: l.gstRatePct,
				nonGst: nonGstOn(l.sac, b.billDate, law),
				interState: b.interState,
				composition: false,
			});
	return lines;
}
