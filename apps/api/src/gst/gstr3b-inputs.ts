import { Inject, Injectable, Optional } from '@nestjs/common';
import {
	VoucherKind,
	type ExpenseBill,
	type GstCreditWaiting,
	type GstReturnCredit,
	type JournalVoucher,
	type PurchaseEntry,
	type SelfInvoice,
	type TaxRuleEntry,
} from '@saha-textile/contracts';
import {
	blockedHeads,
	creditTotals,
	chargesWithoutInvoice,
	defaultStockLocation,
	expenseUnpaid,
	feeInvoiceUnpaid,
	inputTaxNotListed,
	inwardSupplies,
	nonGstOn,
	oldestOpenYearStart,
	purchaseUnpaid,
	resolveRole,
	restrictedIn2b,
	isdCreditInBooks,
	reversedInBooks,
	unpaidLimitDay,
	monthEnd,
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
import { Gstr2bService, type WorkingMonth } from './gstr2b.service';
import { InputTaxDocuments, type InputTaxLedgers } from './input-tax-documents';
import { LateInputClaims, type LateInputClaim } from './late-input-claims';

const paise = (inr: number) => Math.round(inr * 100);
const addHeads = (a: TaxHeads, b: TaxHeads): TaxHeads => ({
	igst: a.igst + b.igst,
	cgst: a.cgst + b.cgst,
	sgst: a.sgst + b.sgst,
});
const PAGE = 200;

/** What GSTR-3B takes from the books and 2B, beyond the filed GSTR-1. */
export type Gstr3bBooks = Omit<Gstr3bInput, 'gstin' | 'month' | 'gstr1Portal' | 'adjustments'> & {
	/** What the return does to each supplier document's credit, kept with it once approved. */
	credit: GstReturnCredit[];
	/**
	 * Credit in the books the return does not claim, listed: a bill booked late that no 2B gives yet, a provider's charge
	 * whose invoice has not come, and input tax no bill here claims.
	 */
	waiting: GstCreditWaiting[];
};

/**
 * GSTR-3B's inputs for a GSTIN and month (accounts brief G6): reverse-charge self-invoices issued in the month, credit
 * the books took back (s.17(5)(h)), and what the month does to the credit of each supplier's document (core `match2b`),
 * from what the returns before it claimed: 2B's accepted lines, rule 37's 180-day reversals and reclaims, and credit
 * given back on a bill cancelled or changed since. A bill booked late is no exception: it is claimed when a 2B shows its
 * credit available, and waits until then (s.16(2)(aa), rule 36(4)).
 */
@Injectable()
export class Gstr3bInputs {
	constructor(
		@Inject(Gstr2bService) private readonly gstr2b: Pick<Gstr2bService, 'working'>,
		/** Every document that books a supplier's input tax, and the providers' charges still without one. */
		@Inject(InputTaxDocuments) private readonly documents: Pick<InputTaxDocuments, 'of' | 'chargesUncovered'>,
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
		/** Audit A-21: the bills booked late, by the day each claim voucher moved their credit in the books; without it, none. */
		@Optional()
		@Inject(LateInputClaims)
		private readonly lateClaims: Pick<LateInputClaims, 'at' | 'movedFrom'> | null = null,
	) {}

	async collect(gstRegistrationId: string, month: string): Promise<Gstr3bBooks> {
		const first = `${month}-01`;
		const last = monthEnd(month);
		const [places, law, twoB] = await Promise.all([
			this.places.under(gstRegistrationId),
			gstLaw(this.templates),
			this.gstr2b.working(gstRegistrationId, month),
		]);
		const bills = await this.billsUnder(places, twoB.from, last, twoB.standing);
		const [invoices, books, unpaid, late] = await Promise.all([
			this.selfInvoices.issuedForGstin(gstRegistrationId, first, last),
			this.fromBooks(first, last, places.here),
			this.unpaidBills(twoB, last, bills, law),
			this.lateClaims?.at(places.here) ?? [],
		]);
		const charges = books.input ? await this.documents.chargesUncovered(places, books.input, twoB.from, last) : [];
		const { rows, credit, reversals, standing } = twoB.settle(unpaid);
		const totals = creditTotals(credit);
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
			blockedOnBills: totals.blocked,
			twoBImported: twoB.doc !== null,
			itc2b: totals.from2b,
			// Audit C-16 (NB-17), 4(D)(2): credit the month's 2B marks as not available.
			restricted: restrictedIn2b(rows),
			acceptedNotInBooks: rows.filter((r) => r.result === 'only_2b' && r.action === 'accept').length,
			notesAsked: rows.filter((r) => r.tie?.asks).length,
			reversedInBooks: books.reversed,
			changed: totals.changed,
			rule37: totals.unpaid,
			reclaimed: totals.paid,
			// Audit V-04: each bill's part, which table 5.1's interest is suggested on.
			rule37Reversals: reversals,
			isdCredit: books.isd,
			inward: inwardSupplies(inwardLines(bills, places, first, law)),
			credit,
			waiting: [
				...lateWaiting(late, last, standing, twoB),
				...chargesWithoutInvoice(charges),
				...books.notListed,
			],
		};
	}

	/**
	 * Posted bills from two days to the month's end at the GSTIN's locations: purchase entries at the location they were
	 * received at (the default stock location for entries made before "Received at"; audit 2 A-04), expense bills at the
	 * location they are billed to. A bill the GSTIN's returns claimed (`claimed`) stays with it wherever its location went.
	 */
	private async billsUnder(
		places: GstPlaces,
		from: string,
		last: string,
		claimed: Pick<ReadonlyMap<string, TaxHeads>, 'has' | 'size'> = new Map(),
	): Promise<GstBills> {
		if (!places.here.size && !claimed.size) return { entries: [], expense: [] };
		const stock = defaultStockLocation(places.all);
		const [entries, expense] = await Promise.all([
			this.entries.postedBetween(from, last),
			this.expenseBills.list({ status: 'posted', from, to: last }),
		]);
		return {
			entries: entries
				.map((e) => ({ ...e, locationId: e.locationId ?? stock }))
				.filter(
					(e): e is PlacedEntry => !!e.locationId && (places.here.has(e.locationId) || claimed.has(e.id)),
				),
			expense: expense.filter((b) => places.here.has(b.locationId) || claimed.has(b.id)),
		};
	}

	/**
	 * Input tax of the suppliers' documents between two days at a GSTIN's locations, by month (GSTR-9 table 6), as their
	 * GSTR-3Bs claim it: the credit the books took, and the part that is never credit (s.17(5)), which table 7 takes back.
	 * Reverse charge is the self-invoices', read by the caller.
	 */
	async creditTaken(gstRegistrationId: string, from: string, to: string): Promise<Map<string, number>> {
		const byMonth = new Map<string, number>();
		for (const { on, tax, blocked } of await this.taxOfDocuments(gstRegistrationId, from, to)) {
			const amount = tax + blocked.igst + blocked.cgst + blocked.sgst;
			if (amount) byMonth.set(on.slice(0, 7), (byMonth.get(on.slice(0, 7)) ?? 0) + amount);
		}
		return byMonth;
	}

	/**
	 * What each supplier's document put in the books between two days, from every kind that books input tax: each on the
	 * day the books took it (a purchase and a branch invoice the day the goods came in, an expense bill the bill's, a petty
	 * cash bill the day it was paid) and an expense bill's credit notes on theirs, on a bill of an earlier year too, as far
	 * back as credit may still be claimed (review R P10). One whose day's month was shut counts on the first open day its
	 * voucher went to, in that day's year.
	 */
	private async taxOfDocuments(
		gstRegistrationId: string,
		from: string,
		to: string,
	): Promise<{ on: string; tax: number; blocked: TaxHeads }[]> {
		const [places, law] = await Promise.all([this.places.under(gstRegistrationId), gstLaw(this.templates)]);
		const [documents, late, movedTo] = await Promise.all([
			this.documents.of(gstRegistrationId, oldestOpenYearStart(from, law), to),
			this.lateClaims?.at(places.here) ?? [],
			this.lateClaims?.movedFrom(from) ?? new Map<string, string>(),
		]);
		// A-21: a bill booked late took its credit on the day its claim voucher is dated, not on its own day.
		const claimed = new Map<string, { on: string; tax: number }[]>();
		for (const { billId, date, tax } of late)
			claimed.set(billId, [...(claimed.get(billId) ?? []), { on: date, tax: tax.igst + tax.cgst + tax.sgst }]);
		const none: TaxHeads = { igst: 0, cgst: 0, sgst: 0 };
		return documents
			.flatMap(({ booked }) => booked)
			.flatMap(({ on, tax, blocked = none, sourceId }) => {
				const claims = claimed.get(sourceId) ?? [];
				const rest = tax - claims.reduce((sum, one) => sum + one.tax, 0);
				const booked = movedTo.get(sourceId) ?? on;
				return [
					{ on: booked, tax: rest, blocked: none },
					...claims.map((one) => ({ ...one, blocked: none })),
					// The part that is never credit goes with the rest of the document's tax, into the same return.
					{ on: claims.at(-1)?.on ?? booked, tax: 0, blocked },
				];
			})
			.filter(({ on }) => on >= from && on <= to);
	}

	/**
	 * Input tax taken back between two days at a GSTIN's locations (GSTR-9 table 7): what the books took back, and the tax
	 * that is never credit (s.17(5)), which 3B's 4(B)(1) carries, of the month's reverse charge and of its other bills.
	 */
	async reversedFor(gstRegistrationId: string, from: string, to: string): Promise<TaxHeads> {
		const { here } = await this.places.under(gstRegistrationId);
		const [books, invoices, documents] = await Promise.all([
			this.fromBooks(from, to, here),
			this.selfInvoices.issuedForGstin(gstRegistrationId, from, to),
			this.taxOfDocuments(gstRegistrationId, from, to),
		]);
		return documents.reduce(
			(sum, { blocked }) => addHeads(sum, blocked),
			addHeads(books.reversed, await this.blockedReverseCharge(invoices)),
		);
	}

	/**
	 * CA question D7.10 (a): the blocked part (s.17(5)) of the reverse-charge tax on bills whose self-invoices were
	 * issued (an expense bill's blocked lines); 4(B)(1) takes it back, as the books keep it in the expense's cost.
	 */
	private async blockedReverseCharge(invoices: readonly SelfInvoice[]): Promise<TaxHeads> {
		let blocked: TaxHeads = { igst: 0, cgst: 0, sgst: 0 };
		for (const invoice of invoices) {
			const bill = invoice.expenseBillId ? await this.expenseBills.get(invoice.expenseBillId) : null;
			const { blockedTaxINR = 0 } = bill ?? {};
			blocked = addHeads(blocked, blockedHeads({ blockedTaxINR, interState: invoice.interState }));
		}
		return blocked;
	}

	/**
	 * From the month's vouchers at the GSTIN's locations: 4B(1), input tax the books took back; 4A(4), credit an ISD
	 * distributed to it; and the entries that put input tax in the books with no bill here to claim it by (core
	 * `INPUT_TAX_SOURCES`). Nothing before the books are set up.
	 */
	private async fromBooks(
		from: string,
		to: string,
		here: ReadonlySet<string>,
	): Promise<{ reversed: TaxHeads; isd: TaxHeads; notListed: GstCreditWaiting[]; input: InputTaxLedgers | null }> {
		const chart = await this.ledger.chart();
		let ids: Record<keyof TaxHeads, string>;
		try {
			ids = {
				igst: resolveRole(chart.ledgers, 'input_igst').id,
				cgst: resolveRole(chart.ledgers, 'input_cgst').id,
				sgst: resolveRole(chart.ledgers, 'input_sgst').id,
			};
		} catch {
			return {
				reversed: { igst: 0, cgst: 0, sgst: 0 },
				isd: { igst: 0, cgst: 0, sgst: 0 },
				notListed: [],
				input: null,
			};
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
		const standing = vouchers.filter((voucher) => !voucher.reversedById && !voucher.reversalOfId);
		return {
			reversed: reversedInBooks(vouchers, ids, here),
			isd: isdCreditInBooks(vouchers, ids, here),
			notListed: inputTaxNotListed(standing, ids, here),
			input: { chart, heads: ids },
		};
	}

	/**
	 * Rule 37's view of each bill with credit standing on it (claimed, or taken back and not claimed again) whose unpaid
	 * limit (RS-GST `itc_unpaid_days`, by the bill's date) has ended by the month's last day: purchase entries and expense
	 * bills (brief 25 EB2) at the GSTIN's locations. A bill is paid by what reached the supplier and the TDS deducted from
	 * it (audit V-03, CA round 4 J1.1 (a): the TDS is paid to the Government on the supplier's behalf), by an advance set
	 * against it, and lowered by the supplier's credit notes and our debit notes. A bill under reverse charge has no such
	 * credit: its tax is paid to the Government by us, not owed to the supplier (second proviso to s.16(2)). A provider's
	 * fee invoice is watched for the charges it still leaves to pay; a petty cash bill was paid on the spot.
	 */
	private async unpaidBills(
		{ standing, held, documents }: Pick<WorkingMonth, 'standing' | 'held' | 'documents'>,
		last: string,
		bills: GstBills,
		law: readonly TaxRuleEntry[],
	): Promise<Map<string, Rule37Bill>> {
		const limitOf = (id: string, day: string) => {
			const dueOn = standing.has(id) || held.has(id) ? unpaidLimitDay(day, law) : null;
			return dueOn && dueOn <= last ? dueOn : null;
		};
		const due = <T extends { id: string; billDate: string }>(list: readonly T[]) =>
			list.flatMap((bill) => {
				const dueOn = limitOf(bill.id, bill.billDate);
				return dueOn ? [{ bill, dueOn }] : [];
			});
		const expense = due(bills.expense).map(async ({ bill, dueOn }) =>
			expenseUnpaid(bill, await this.vouchers.forDocument('expenseBill', bill.id), dueOn),
		);
		const entries = due(bills.entries).map(async ({ bill, dueOn }) =>
			purchaseUnpaid(bill, await this.payments.forEntry(bill.id), dueOn),
		);
		const fees = documents.flatMap(({ invoice, owed }) => {
			const dueOn = invoice && owed ? limitOf(invoice.id, invoice.date) : null;
			return invoice && owed && dueOn
				? [
						this.vouchers
							.forDocument('expenseBill', owed.id)
							.then((paid) => feeInvoiceUnpaid(invoice, owed, paid, dueOn)),
					]
				: [];
		});
		return new Map((await Promise.all([...entries, ...expense, ...fees])).map((bill) => [bill.entryId, bill]));
	}
}

/**
 * The bills booked late whose credit the books already moved to the input tax ledgers and no return claims yet, because
 * no 2B up to the month gives it: missing there, or there with its line not available, different or not accepted. One
 * whose time to claim is over (s.16(4)) no longer waits: it is on the lost-credit list.
 */
function lateWaiting(
	late: readonly LateInputClaim[],
	last: string,
	standing: ReadonlyMap<string, TaxHeads>,
	{ claimable, in2b, documents }: Pick<WorkingMonth, 'claimable' | 'in2b' | 'documents'>,
): GstCreditWaiting[] {
	const billOf = new Map(documents.flatMap((one) => one.booked.map(({ sourceId }) => [sourceId, one.bill] as const)));
	return late.flatMap((claim) => {
		const bill = billOf.get(claim.billId);
		if (!bill || claim.date > last || !claimable(bill.billDate)) return [];
		const has = standing.get(bill.entryId);
		if (has && has.igst + has.cgst + has.sgst > 0) return [];
		return [
			{
				why: in2b(bill.supplierGstin, bill.billNumber, bill.billDate)
					? ('late_bill_not_accepted' as const)
					: ('late_bill_not_in_2b' as const),
				supplierName: bill.supplierName,
				number: bill.billNumber,
				billId: bill.entryId,
				tax: claim.tax,
			},
		];
	});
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
