import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type {
	GstAnnual,
	GstAnnualNoteWrite,
	GstAnnualQuery,
	GstRegistration,
	GstReturnDraft,
	GstReturnFiling,
	GstYears,
} from '@saha-textile/contracts';
import {
	GSTR1_EXPORT_TABLES,
	GSTR1_SUPPLY_TABLES,
	GST_YEAR_SET,
	addDays,
	annualRows,
	coveredMonths,
	filingHeldBy,
	fyMonths,
	gstPeriodProblem,
	gstYearOf,
	iffBeyond,
	istDay,
	quarterOf,
	tablesTotal,
	termsOn,
	type CompanyRepository,
	type GstAnnualNoteRepository,
	type GstReturnDraftRepository,
	type GstReturnRepository,
	type SelfInvoiceRepository,
	monthEnd,
} from '@saha-textile/core-domain';

import {
	COMPANY_REPOSITORY,
	GST_ANNUAL_NOTE_REPOSITORY,
	GST_RETURN_DRAFT_REPOSITORY,
	GST_RETURN_REPOSITORY,
	SELF_INVOICE_REPOSITORY,
} from '../infra/tokens';
import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { gstLaw } from './gst-law-entries';
import { GstReturnsService } from './gst-returns.service';
import { Gstr3bInputs } from './gstr3b-inputs';

const paise = (inr: number) => Math.round(inr * 100);
const heads = (t: { igst: number; cgst: number; sgst: number }) => t.igst + t.cgst + t.sgst;

/** How many years gone by the screens offer. */
const PAST_YEARS = 3;

/**
 * GSTR-9 against the books (accounts brief G9) and each month's returns against the books (G7 "Books to returns"):
 * the year's filed GSTR-1 and GSTR-3B beside the same figures worked out from the books, with the accountant's note on
 * each difference.
 */
@Injectable()
export class GstAnnualService {
	constructor(
		@Inject(GstReturnsService) private readonly returns: Pick<GstReturnsService, 'gstr1Between'>,
		@Inject(Gstr3bInputs) private readonly inputs: Pick<Gstr3bInputs, 'reversedFor' | 'creditTaken'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getRegistration' | 'getProfile'>,
		@Inject(GST_RETURN_DRAFT_REPOSITORY)
		private readonly drafts: Pick<GstReturnDraftRepository, 'listForRegistration'>,
		@Inject(GST_RETURN_REPOSITORY) private readonly filings: Pick<GstReturnRepository, 'list'>,
		@Inject(GST_ANNUAL_NOTE_REPOSITORY) private readonly notes: GstAnnualNoteRepository,
		@Inject(SELF_INVOICE_REPOSITORY) private readonly selfInvoices: Pick<SelfInvoiceRepository, 'issuedForGstin'>,
		/** The GST financial year's months come from RS-YEARS (owner lock 12 Dec 2026). */
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
	) {}

	/**
	 * Input credit the books took, by month: purchases, expense bills and branch invoices received at the GSTIN's
	 * locations (audit V-05, V-16, audit 2 A-04), and reverse charge.
	 */
	private async creditByMonth(gstRegistrationId: string, from: string, to: string): Promise<Map<string, number>> {
		const byMonth = await this.inputs.creditTaken(gstRegistrationId, from, to);
		for (const s of await this.selfInvoices.issuedForGstin(gstRegistrationId, from, to))
			if (s.date) {
				// The month whose return holds its tax (audit C4-1.11).
				const month = (s.taxOn ?? s.date).slice(0, 7);
				byMonth.set(month, (byMonth.get(month) ?? 0) + paise(s.taxINR));
			}
		return byMonth;
	}

	/**
	 * GST's financial year today falls in and the three before it, newest first, from the law years rule set (RS-YEARS
	 * `gst_financial_year_start`, each read by a day of its own): what the annual return and the by-month page offer.
	 * Refused when no year is in force today; a year the rules do not reach back to is left out.
	 */
	async years(now = new Date()): Promise<GstYears> {
		const law = await this.templates.ruleSetEntries(GST_YEAR_SET);
		const current = gstYearOf(law, istDay(now));
		if (!current) throw new BadRequestException(accountsRefusal('gst_year_not_in_rules'));
		const past: GstYears['past'] = [];
		for (let year = gstYearOf(law, addDays(current.from, -1)); year && past.length < PAST_YEARS;) {
			past.push(year);
			year = gstYearOf(law, addDays(year.from, -1));
		}
		return { current, past };
	}

	/** The GSTIN and the twelve months of the year asked for: refused when either is not one the books know. */
	private async asked(query: GstAnnualQuery) {
		const registration = await this.company.getRegistration(query.gstRegistrationId);
		if (!registration) throw new NotFoundException(accountsRefusal('gst_registration_unknown'));
		const months = fyMonths(query.year, await gstLaw(this.templates));
		if (months.length !== 12) throw new BadRequestException(accountsRefusal('gst_year_not_in_rules'));
		return { registration, months };
	}

	async view(query: GstAnnualQuery, now = new Date()): Promise<GstAnnual> {
		const { registration, months } = await this.asked(query);
		const from = `${months[0]}-01`;
		const to = monthEnd(months[11] as string);
		const [drafts, filings, saved, credit, reversed, booksYear] = await Promise.all([
			this.drafts.listForRegistration(registration.id),
			this.filings.list(),
			this.notes.get(registration.id, query.year),
			this.creditByMonth(registration.id, from, to),
			this.inputs.reversedFor(registration.id, from, to),
			this.returns.gstr1Between(registration, from, to, months[11] as string, undefined, 'day'),
		]);
		const own = filings.filter((f) => f.gstRegistrationId === registration.id);
		const filed = (draft: GstReturnDraft) =>
			own.some((f) => f.returnType === draft.returnType && f.month === draft.month);
		const ofYear = drafts.filter((d) => months.includes(d.month) && filed(d));
		const gstr1 = ofYear.filter((d) => d.returnType === 'GSTR-1');
		const gstr3b = ofYear.filter((d) => d.returnType === 'GSTR-3B');
		// A quarterly filer's returns hold three months, so they stand beside three months of the books, on one line.
		const periods = months
			.map((month) => {
				const scheme = termsOn(registration, `${quarterOf(month).last}-01`)?.scheme ?? null;
				const covered = coveredMonths('GSTR-3B', month, scheme);
				return covered.length ? covered : [month];
			})
			.filter((covered, index) => covered.at(-1) === months[index]);
		// Its IFFs report what the quarter's GSTR-1 leaves out: the two together are what was filed. A month that has a
		// GSTR-1 of its own has no IFF.
		const iffs = ofYear
			.filter((d) => d.returnType === 'IFF')
			.flatMap((d) => {
				const quarter = periods.find((covered) => covered.slice(0, -1).includes(d.month))?.at(-1);
				if (!quarter) return [];
				return [{ quarter, ...iffBeyond(d.portal, gstr1.find((one) => one.month === quarter)?.portal ?? {}) }];
			});
		const rows = annualRows({
			gstr1: [...gstr1, ...iffs],
			gstr3b,
			books: {
				summary: booksYear.summary,
				portal: booksYear.portal as unknown as Record<string, unknown>,
				inputCredit: [...credit.values()].reduce((sum, v) => sum + v, 0),
				reversed: heads(reversed),
			},
		});
		const supplyTables = [...GSTR1_SUPPLY_TABLES, ...GSTR1_EXPORT_TABLES];
		const monthChecks = await Promise.all(
			periods.map(async (covered) => {
				const month = covered.at(-1) as string;
				const one = gstr1.find((d) => d.month === month);
				const three = gstr3b.find((d) => d.month === month);
				const books = await this.returns.gstr1Between(registration, `${covered[0]}-01`, monthEnd(month), month);
				const filedTax = (summaries: readonly { summary: GstReturnDraft['summary'] }[]) =>
					summaries.reduce((sum, { summary }) => sum + tablesTotal(summary, supplyTables).tax, 0);
				return {
					month,
					gstr1Tax: one ? filedTax([one, ...iffs.filter(({ quarter }) => quarter === month)]) : null,
					gstr3bTax: three ? tablesTotal(three.summary, ['3.1a', '3.1b']).tax : null,
					booksTax: filedTax([books]),
					gstr3bCredit: three ? tablesTotal(three.summary, ['4A']).tax : null,
					booksCredit: covered.reduce((sum, m) => sum + (credit.get(m) ?? 0), 0),
				};
			}),
		);
		return {
			gstin: registration.gstin,
			year: query.year,
			rows: rows.map((row) => ({ ...row, note: saved?.notes[row.table] ?? '' })),
			months: monthChecks,
			filing: this.filingOf(registration, months, own, istDay(now)),
			version: saved?.version ?? 0,
		};
	}

	/** SB-16: the year's GSTR-9 as marked filed, and whether it can be marked, or taken back, today. */
	private filingOf(
		registration: GstRegistration,
		months: readonly string[],
		own: readonly GstReturnFiling[],
		today: string,
	): GstAnnual['filing'] {
		const month = months[11] as string;
		const filing = own.find((f) => f.returnType === 'GSTR-9' && f.month === month);
		return {
			month,
			arn: filing?.arn ?? null,
			filedOn: filing?.filedOn ?? null,
			// Only a regular GSTIN files it: one that was composition all year files the yearly GSTR-4 instead.
			canMark:
				!filing &&
				today > monthEnd(month) &&
				months.some((one) => termsOn(registration, monthEnd(one))?.kind === 'regular'),
			canTakeBack: !!filing && !filingHeldBy(filing, own),
		};
	}

	/** G9 "Explained": why a table differs from the books, for a year both the GSTIN and the books know. */
	async note(write: GstAnnualNoteWrite, now = new Date()): Promise<GstAnnual> {
		const { registration, months } = await this.asked(write);
		const problem = gstPeriodProblem({
			from: months[0] as string,
			to: months[11] as string,
			today: istDay(now),
			terms: registration.terms,
			booksStartMonth: (await this.company.getProfile())?.booksStartOn?.slice(0, 7) ?? null,
		});
		if (problem) throw new BadRequestException(accountsRefusal(problem));
		const saved = await this.notes.get(write.gstRegistrationId, write.year);
		if ((saved?.version ?? 0) !== write.version) throw new ConflictException(accountsRefusal('gst_annual_changed'));
		try {
			await this.notes.save(
				write.gstRegistrationId,
				write.year,
				{ ...(saved?.notes ?? {}), [write.table]: write.note },
				saved ? saved.version : null,
			);
		} catch (error) {
			if (error instanceof Error && error.message === 'gst_annual_changed')
				throw new ConflictException(accountsRefusal('gst_annual_changed'));
			throw error;
		}
		return this.view({ gstRegistrationId: write.gstRegistrationId, year: write.year });
	}
}
