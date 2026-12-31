import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import type { GstRegistration, GstReturnDraft, GstReturnPrepare, GstSetOff } from '@saha-textile/contracts';
import {
	cmp08,
	defaultStockLocation,
	financialYear,
	gstr3b,
	gstLimitINR,
	gstPercent,
	gstr4,
	gstr6,
	iffReturn,
	isdBooksProblems,
	oldestOpenYearStart,
	isdDistribution,
	isQuarterEnd,
	PaperAmountError,
	parseGstr6a,
	pmt06,
	previousQuarterEnd,
	quarterBooks,
	quarterOf,
	quarterSupplies,
	reportedInIff,
	termsOn,
	monthEnd,
	monthPlus,
	type CompanyRepository,
	type ExpenseBillRepository,
	type CompositionPurchase,
	type GstReturnDraftRepository,
	type GstReturnRepository,
	type PurchaseEntryRepository,
	type SelfInvoiceRepository,
	type Gstr3bInput,
	type TaxHeads,
	type TaxInvoiceRepository,
} from '@saha-textile/core-domain';

import {
	COMPANY_REPOSITORY,
	EXPENSE_BILL_REPOSITORY,
	GST_RETURN_DRAFT_REPOSITORY,
	GST_RETURN_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	SELF_INVOICE_REPOSITORY,
	TAX_INVOICE_REPOSITORY,
} from '../infra/tokens';
import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { gstLaw } from './gst-law-entries';
import { GstLocations } from './gst-locations';
import { Gstr3bInputs, type Gstr3bBooks } from './gstr3b-inputs';

const refuse = (code: string, params?: Record<string, string>) =>
	new BadRequestException(accountsRefusal(code, params));
const paise = (inr: number) => Math.round(inr * 100);
const zero = (): TaxHeads => ({ igst: 0, cgst: 0, sgst: 0 });
const add = (a: TaxHeads, b: TaxHeads): TaxHeads => ({
	igst: a.igst + b.igst,
	cgst: a.cgst + b.cgst,
	sgst: a.sgst + b.sgst,
});

/** GSTR-1 worked out between two days (the returns service's own), leaving out what an IFF already reported. */
export type Gstr1Between = (
	registration: GstRegistration,
	from: string,
	to: string,
	month: string,
	reportedInIff?: ReadonlySet<string>,
) => Promise<{ summary: GstReturnDraft['summary']; problems: GstReturnDraft['problems']; portal: unknown }>;

/** What a prepared return holds besides its status and people. */
export interface SchemeWork {
	summary: GstReturnDraft['summary'];
	problems: GstReturnDraft['problems'];
	portal: Record<string, unknown>;
	setOff: GstSetOff | null;
	inward6a: Record<string, unknown> | null;
	isdShares: GstReturnDraft['isdShares'];
	/** GSTR-3B's own: what it does to each document's credit, and the credit it doesn't claim yet. */
	credit?: GstReturnDraft['credit'];
	waiting?: GstReturnDraft['waiting'];
}

/** A set-off with only cash to pay (PMT-06's deposit, CMP-08's tax): nothing set against credit. */
export const cashOnly = (cash: TaxHeads, reverseChargeCash: TaxHeads): GstSetOff => ({
	liability: cash,
	credit: zero(),
	igstUsed: zero(),
	cgstUsed: { cgst: 0, igst: 0 },
	sgstUsed: { sgst: 0, igst: 0 },
	cash,
	carried: zero(),
	reverseChargeCash,
	deposited: null,
});

/**
 * A quarter's credit list, month by month, and what its last month leaves unclaimed: each month is worked out from the
 * ones before it, so a bill waiting in the first and claimed in the third is not listed.
 */
export const quarterCredit = (months: readonly Gstr3bBooks[]): Pick<Gstr3bBooks, 'credit' | 'waiting'> => ({
	credit: months.flatMap(({ credit }) => credit),
	waiting: months.at(-1)?.waiting ?? [],
});

/**
 * The other kinds of taxpayer's returns (accounts brief G1–G3, G7; owner 25 Nov): QRMP's IFF, quarterly GSTR-1 and
 * GSTR-3B and PMT-06; composition's CMP-08 and GSTR-4; an ISD's GSTR-6. Each is worked out here and kept, checked,
 * approved and filed by the returns service like any other return.
 */
@Injectable()
export class GstSchemesService {
	constructor(
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'listRegistrations'>,
		@Inject(TAX_INVOICE_REPOSITORY) private readonly invoices: Pick<TaxInvoiceRepository, 'listForGstin'>,
		@Inject(GST_RETURN_DRAFT_REPOSITORY) private readonly drafts: Pick<GstReturnDraftRepository, 'find'>,
		@Inject(GST_RETURN_REPOSITORY) private readonly filings: Pick<GstReturnRepository, 'list'>,
		@Inject(SELF_INVOICE_REPOSITORY) private readonly selfInvoices: Pick<SelfInvoiceRepository, 'issuedForGstin'>,
		@Inject(PURCHASE_ENTRY_REPOSITORY) private readonly entries: Pick<PurchaseEntryRepository, 'postedBetween'>,
		@Inject(Gstr3bInputs) private readonly inputs: Pick<Gstr3bInputs, 'collect'>,
		@Inject(EXPENSE_BILL_REPOSITORY) private readonly expenseBills: Pick<ExpenseBillRepository, 'list'>,
		/** Audit V-02: a GSTIN's locations by the one location→registration rule (`GstLocations`). */
		@Inject(GstLocations) private readonly places: Pick<GstLocations, 'under'>,
		/** Owner lock 12 Dec 2026: the IFF limit and PMT-06's fixed-sum share are RS-GST rule data, read by the month. */
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
	) {}

	private async filed(registrationId: string, returnType: string, month: string) {
		return (await this.filings.list()).some(
			(f) => f.gstRegistrationId === registrationId && f.returnType === returnType && f.month === month,
		);
	}

	/** The kind and scheme on the month's first day; refused when the return isn't this GSTIN's. */
	private terms(registration: GstRegistration, month: string) {
		const terms = termsOn(registration, `${month}-01`);
		if (!terms) throw refuse('gst_registration_not_in_force');
		return terms;
	}

	/** The files of the IFFs filed for a quarter's first two months; one only prepared has reported nothing. */
	private async filedIffs(gstRegistrationId: string, quarterEnd: string): Promise<GstReturnDraft['portal'][]> {
		const files: GstReturnDraft['portal'][] = [];
		for (const month of quarterOf(quarterEnd).months.slice(0, 2)) {
			const iff = await this.drafts.find(gstRegistrationId, 'IFF', month);
			if (iff && (await this.filed(gstRegistrationId, 'IFF', month))) files.push(iff.portal);
		}
		return files;
	}

	/** QRMP's quarterly GSTR-1: the quarter's documents, less what the filed IFFs of its first two months reported. */
	async quarterGstr1(registration: GstRegistration, month: string, between: Gstr1Between) {
		if (!isQuarterEnd(month)) throw refuse('gst_return_quarter_end_only');
		const iffs = await this.filedIffs(registration.id, month);
		const reported = new Set(iffs.flatMap((iff) => [...reportedInIff(iff)]));
		return between(registration, `${quarterOf(month).months[0]}-01`, monthEnd(month), month, reported);
	}

	/**
	 * QRMP's quarterly GSTR-3B: the quarter's books added up, set against the quarter's GSTR-1 with the documents its
	 * filed IFFs reported, which that GSTR-1 leaves out; PMT-06 used first. The credit the last 3B carried forward is
	 * used before cash (brief 26 B13), and output tax it carried below nil lowers this quarter's on the same head
	 * (audit 2 C-14), as on a monthly 3B.
	 */
	async quarterGstr3b(
		registration: GstRegistration,
		write: GstReturnPrepare,
		gstr1Portal: Record<string, unknown>,
		carry: Partial<
			Pick<
				Gstr3bInput,
				| 'carriedIn'
				| 'negativeIn'
				| 'interest'
				| 'opening'
				| 'returnRules'
				| 'toReclaim'
				| 'earlierWithoutFigures'
				| 'outwardToo'
				| 'outwardElsewhere'
				| 'lateTax'
			>
		> = {},
	) {
		if (!isQuarterEnd(write.month)) throw refuse('gst_return_quarter_end_only');
		const months = await this.quarterMonths(registration.id, write.month);
		const result = gstr3b({
			gstin: registration.gstin,
			month: write.month,
			gstr1Portal: quarterSupplies(gstr1Portal, await this.filedIffs(registration.id, write.month)),
			...quarterBooks(months),
			adjustments: write.adjustments,
			...carry,
		});
		return {
			...result,
			...quarterCredit(months),
			deposited: await this.quarterDeposits(registration.id, write.month),
		};
	}

	/** A quarter's three months from the books and 2B, each starting from what the one before it did. */
	async quarterMonths(gstRegistrationId: string, quarterEnd: string): Promise<Gstr3bBooks[]> {
		return Promise.all(quarterOf(quarterEnd).months.map((m) => this.inputs.collect(gstRegistrationId, m)));
	}

	/** What the PMT-06 payments of a quarter's first two months put in the GST cash ledger, as posted. */
	async quarterDeposits(gstRegistrationId: string, quarterEnd: string): Promise<TaxHeads> {
		let deposited = zero();
		for (const m of quarterOf(quarterEnd).months.slice(0, 2)) {
			const paid = await this.drafts.find(gstRegistrationId, 'PMT-06', m);
			if (paid?.challanVoucherId && paid.setOff) deposited = add(deposited, paid.setOff.cash);
		}
		return deposited;
	}

	/** Composition's rate for a quarter: the registration's own, else RS-GST's trader rate in force (owner lock). */
	async compositionRate(registration: GstRegistration, month: string): Promise<number> {
		const rate =
			this.terms(registration, month).compositionRatePercent ??
			gstPercent('composition_default_rate', `${month}-01`, await gstLaw(this.templates));
		if (rate === null) throw refuse('composition_rate_missing');
		return rate;
	}

	async work(
		registration: GstRegistration,
		write: GstReturnPrepare,
		existing: GstReturnDraft | null,
		between: Gstr1Between,
	): Promise<SchemeWork> {
		const terms = this.terms(registration, write.month);
		const plain = (r: { summary: SchemeWork['summary']; problems: SchemeWork['problems']; portal: unknown }) => ({
			summary: r.summary,
			problems: r.problems,
			portal: r.portal as Record<string, unknown>,
			setOff: null,
			inward6a: null,
			isdShares: null,
		});
		switch (write.returnType) {
			case 'IFF': {
				if (terms.scheme !== 'qrmp' || isQuarterEnd(write.month)) throw refuse('gst_return_not_for_this_gstin');
				const month = await between(registration, `${write.month}-01`, monthEnd(write.month), write.month);
				const law = await gstLaw(this.templates);
				return plain(
					iffReturn({
						gstin: registration.gstin,
						month: write.month,
						portal: month.portal as Record<string, unknown>,
						limitINR: gstLimitINR('iff_month_limit', `${write.month}-01`, law),
					}),
				);
			}
			case 'PMT-06':
				if (terms.scheme !== 'qrmp' || isQuarterEnd(write.month)) throw refuse('gst_return_not_for_this_gstin');
				return this.pmt06(registration, write, between);
			case 'CMP-08': {
				if (terms.kind !== 'composition') throw refuse('gst_return_not_for_this_gstin');
				return this.cmp08(registration, write.month, await this.compositionRate(registration, write.month));
			}
			case 'GSTR-4': {
				// GSTR-4 is prepared for the GST year's last month (RS-YEARS).
				const year = financialYear(write.month, await gstLaw(this.templates));
				if (terms.kind !== 'composition' || !year || year.lastMonth !== write.month)
					throw refuse('gst_return_not_for_this_gstin');
				return this.gstr4(registration, write.month, year);
			}
			default:
				if (terms.kind !== 'isd') throw refuse('gst_return_not_for_this_gstin');
				return this.gstr6(registration, write, existing);
		}
	}

	private async pmt06(
		registration: GstRegistration,
		write: GstReturnPrepare,
		between: Gstr1Between,
	): Promise<SchemeWork> {
		let lastQuarter: { cash: TaxHeads; monthly: boolean } | null = null;
		let month3b: { cash: TaxHeads; reverseCharge: TaxHeads } | null = null;
		if (write.pmt06Method === 'fixed_sum') {
			const last = previousQuarterEnd(write.month);
			const monthly = termsOn(registration, `${last}-01`)?.scheme !== 'qrmp';
			const draft = await this.drafts.find(registration.id, 'GSTR-3B', last);
			lastQuarter = draft?.setOff
				? { cash: add(draft.setOff.cash, draft.setOff.reverseChargeCash), monthly }
				: null;
		} else {
			const month = await between(registration, `${write.month}-01`, monthEnd(write.month), write.month);
			const books = await this.inputs.collect(registration.id, write.month);
			const worked = gstr3b({
				gstin: registration.gstin,
				month: write.month,
				gstr1Portal: month.portal as Record<string, unknown>,
				...books,
				adjustments: [],
			});
			month3b = { cash: worked.setOff.cash, reverseCharge: worked.reverseChargeCash };
		}
		const law = await gstLaw(this.templates);
		const result = pmt06({
			gstin: registration.gstin,
			month: write.month,
			method: write.pmt06Method,
			lastQuarter,
			month3b,
			fixedSumPercent: gstPercent('pmt06_fixed_sum_percent', `${write.month}-01`, law),
		});
		return {
			summary: result.summary,
			problems: result.problems,
			portal: result.portal,
			setOff: cashOnly(result.deposit, zero()),
			inward6a: null,
			isdShares: null,
		};
	}

	/** CMP-08: the quarter's bills of supply less their credit notes, and the reverse-charge tax on what came in. */
	private async cmp08(registration: GstRegistration, month: string, ratePercent: number): Promise<SchemeWork> {
		if (!isQuarterEnd(month)) throw refuse('gst_return_quarter_end_only');
		const quarter = quarterOf(month);
		const from = `${quarter.months[0]}-01`;
		const to = monthEnd(month);
		const [bills, rcm] = await Promise.all([
			// A bill of supply entered after its own quarter's CMP-08 was closed counts in the one it is paid with.
			this.invoices.listForGstin(registration.gstin, from, to, { take: 'taxIn', months: quarter.months }),
			this.selfInvoices.issuedForGstin(registration.id, from, to),
		]);
		const live = bills.filter((b) => b.status !== 'cancelled');
		const reverseCharge = rcm.reduce(
			(s, r) => ({
				taxable: s.taxable + paise(r.taxableINR),
				records: s.records + 1,
				igst: s.igst + paise(r.igstINR),
				cgst: s.cgst + paise(r.cgstINR),
				sgst: s.sgst + paise(r.sgstINR),
			}),
			{ taxable: 0, records: 0, igst: 0, cgst: 0, sgst: 0 },
		);
		const result = cmp08({
			gstin: registration.gstin,
			quarterEnd: month,
			ratePercent,
			turnoverPaise: live.reduce((s, b) => s + paise(b.taxableINR), 0),
			bills: live.length,
			reverseCharge,
		});
		return {
			summary: result.summary,
			problems: result.problems,
			portal: result.portal,
			setOff: cashOnly(result.tax, {
				igst: reverseCharge.igst,
				cgst: reverseCharge.cgst,
				sgst: reverseCharge.sgst,
			}),
			inward6a: null,
			isdShares: null,
		};
	}

	/** GSTR-4: the year's CMP-08s as prepared, and its purchases (bills and reverse-charge self-invoices). */
	private async gstr4(
		registration: GstRegistration,
		month: string,
		year: { label: string; firstMonth: string },
	): Promise<SchemeWork> {
		const start = `${year.firstMonth}-01`;
		const quarters = [3, 6, 9, 12].map((back) => monthPlus(month, back - 12));
		const cmp = await Promise.all(quarters.map((q) => this.drafts.find(registration.id, 'CMP-08', q)));
		const [entries, rcm, places] = await Promise.all([
			this.entries.postedBetween(start, monthEnd(month)),
			this.selfInvoices.issuedForGstin(registration.id, start, monthEnd(month)),
			this.places.under(registration.id),
		]);
		// Audit 2 A-04: only purchases received at the GSTIN's locations (before "Received at": the default stock one).
		const stock = defaultStockLocation(places.all);
		const purchases: CompositionPurchase[] = [
			...entries
				.filter((e) => places.here.has(e.locationId ?? stock ?? ''))
				.map((e) => ({
					supplierGstin: e.supplierGstin,
					reverseCharge: false,
					taxable: paise(e.totals.taxableINR),
					igst: paise(e.totals.igstINR),
					cgst: paise(e.totals.cgstINR),
					sgst: paise(e.totals.sgstINR),
				})),
			...rcm.map((r) => ({
				// Table 4B for a registered supplier's reverse charge, 4C for any other.
				supplierGstin: r.supplierGstin ?? null,
				reverseCharge: true,
				taxable: paise(r.taxableINR),
				igst: paise(r.igstINR),
				cgst: paise(r.cgstINR),
				sgst: paise(r.sgstINR),
			})),
		];
		const result = gstr4({
			gstin: registration.gstin,
			year: year.label,
			cmp08s: cmp.flatMap((d) => (d ? [d.portal] : [])),
			purchases,
		});
		return { ...result, setOff: null, inward6a: null, isdShares: null };
	}

	/**
	 * GSTR-6: the 6A file (given now, or kept from the last prepare) shared among the company's other regular GSTINs in
	 * the ratio of their turnover in the last financial year, or, when one of them had none, in the last quarter.
	 */
	private async gstr6(
		registration: GstRegistration,
		write: GstReturnPrepare,
		existing: GstReturnDraft | null,
	): Promise<SchemeWork> {
		const file = write.inward6a ?? existing?.inward6a ?? null;
		if (!file) throw refuse('gstr6a_needed');
		let parsed: ReturnType<typeof parseGstr6a>;
		try {
			parsed = parseGstr6a(file);
		} catch (error) {
			throw refuse((error as Error).message, error instanceof PaperAmountError ? error.paper : undefined);
		}
		if (parsed.gstin !== registration.gstin) throw refuse('gstr6a_other_gstin');
		if (parsed.month !== write.month) throw refuse('gstr6a_other_month');
		const day = `${write.month}-01`;
		const others = (await this.company.listRegistrations()).filter((r) => {
			const kind = termsOn(r, day)?.kind;
			return r.id !== registration.id && (kind === 'regular' || kind === 'casual');
		});
		const turnover = async (from: string, to: string) =>
			Promise.all(
				others.map(async (r) =>
					(await this.invoices.listForGstin(r.gstin, from, to))
						.filter((i) => i.status !== 'cancelled')
						.reduce((s, i) => s + paise(i.taxableINR), 0),
				),
			);
		// Rule 39: the recipients' turnover in the financial year before the month's: its twelve months.
		const thisYear = financialYear(write.month, await gstLaw(this.templates));
		if (!thisYear) throw refuse('gst_year_not_in_rules');
		const lastYearEnds = monthPlus(thisYear.lastMonth, -12);
		let weights = await turnover(`${monthPlus(lastYearEnds, -11)}-01`, monthEnd(lastYearEnds));
		if (weights.some((w) => w <= 0)) {
			const last = previousQuarterEnd(write.month);
			weights = await turnover(`${quarterOf(last).months[0]}-01`, monthEnd(last));
		}
		const distribution = isdDistribution({
			isdGstin: registration.gstin,
			isdState: registration.stateCode,
			month: write.month,
			lines: parsed.lines,
			// F9: a recipient's ISD invoice number is the one its saved return already holds; it is given once.
			kept: new Map((existing?.isdShares ?? []).map((share) => [share.registrationId, share.invoiceNumber])),
			recipients: others.map((r, i) => ({
				registrationId: r.id,
				gstin: r.gstin,
				stateCode: r.stateCode,
				turnoverPaise: weights[i] as number,
			})),
		});
		const result = gstr6({
			isdGstin: registration.gstin,
			month: write.month,
			day: monthEnd(write.month),
			lines: parsed.lines,
			distribution,
		});
		// The books hold what the ISD distributes: 6A's invoices are expense bills booked to the ISD (brief 25 EB2).
		const { here } = await this.places.under(registration.id);
		// Bills as far back as their credit may still be claimed (s.16(4), RS-GST).
		const from = oldestOpenYearStart(monthEnd(write.month), await gstLaw(this.templates));
		const booked = (await this.expenseBills.list({ status: 'posted', from, to: monthEnd(write.month) }))
			// Tax we pay under reverse charge is not credit an ISD received (NB-09).
			.filter((bill) => here.has(bill.locationId) && !!bill.supplierGstin && !bill.reverseCharge)
			.map((bill) => ({
				supplierGstin: bill.supplierGstin as string,
				billNumber: bill.billNumber,
				igst: paise(bill.igstINR),
				cgst: paise(bill.cgstINR),
				sgst: paise(bill.sgstINR),
			}));
		return {
			...result,
			problems: [...result.problems, ...isdBooksProblems(parsed.lines, booked)],
			setOff: null,
			inward6a: { ...file },
			isdShares: distribution.shares,
		};
	}
}
