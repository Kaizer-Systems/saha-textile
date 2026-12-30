import type {
	GstReturnDraft,
	GstReturnFiling,
	PaperReturnMonth,
	PaperReturnMonths,
	TaxInvoice,
	TaxRuleEntry,
} from '@saha-textile/contracts';

import { monthsBetween } from '../ledger/ledger-rules';
import { filingMonthOf, type earlierUnfiledPeriod } from '../ledger/gst-filing-order';

import { claimableIn, correctionEndsOn } from './gst-law';
import { returnsFor } from './gst-schemes';
import { gstr1, type Gstr1Input } from './gstr1-rules';
import type { Gstr3bInput } from './gstr3b-rules';

const toPaise = (inr: number): number => Math.round(inr * 100);

/**
 * The returns a sale's paper goes into when it is entered late: a leaf of the paper book keyed after a power cut, an
 * invoice for goods already sent. A paper is reported in the GSTR-1 of its own month, and its tax paid with that month's
 * GSTR-3B, as long as each is still open. Once one is closed the paper goes into the next one that isn't, by s.37(3) and
 * s.39(9), each on its own: GSTR-1 is filed some days before GSTR-3B, and a sale entered between the two still has its
 * tax paid on time.
 */

type TermsOn = Parameters<typeof earlierUnfiledPeriod>[0]['termsOn'];

export interface PaperReturnFacts {
	/** The paper's own day. */
	day: string;
	/** The day it is entered. */
	today: string;
	/** The GSTIN's kind and scheme in a month; null while it isn't registered. */
	termsOn: TermsOn;
	/** The GSTIN's returns that take nothing more: filed, or approved here (an approved return keeps its figures). */
	closed: ReturnType<typeof closedReturns>;
	/** RS-GST's and RS-YEARS' entries. */
	law: readonly TaxRuleEntry[];
	/** The GSTIN's annual returns filed, by GST year (core `annualFiledOn`). */
	annual: ReadonlyMap<string, string>;
}

/**
 * The turn (`CashRepository.takeTurns`) that closing a GSTIN's return and giving a paper its month each take, so
 * neither misses what the other saved.
 */
export const gstReturnTurn = (gstRegistrationId: string): string => `gst-returns:${gstRegistrationId}`;

/** A GSTIN's returns that take nothing more: those marked filed, and those approved here. */
export function closedReturns(
	gstRegistrationId: string,
	filings: readonly GstReturnFiling[],
	drafts: readonly Pick<GstReturnDraft, 'returnType' | 'month' | 'status'>[],
): { returnType: string; month: string; months: readonly string[] }[] {
	return [
		...filings.filter((filing) => filing.gstRegistrationId === gstRegistrationId),
		...drafts
			.filter((draft) => draft.status === 'approved')
			.map(({ returnType, month }) => ({ returnType, month, months: [] })),
	];
}

const later = (a: string, b: string) => (a > b ? a : b);

/** The period of a return that takes the paper, `none` when none may, or undefined for the one of its own day. */
function takenIn(
	returnType: 'GSTR-1' | 'GSTR-3B' | 'CMP-08',
	limit: Parameters<typeof correctionEndsOn>[0],
	facts: PaperReturnFacts,
): PaperReturnMonth | undefined {
	const own = facts.day.slice(0, 7);
	const filed = (period: string) =>
		facts.closed.some((f) => f.returnType === returnType && (f.month === period || f.months.includes(period)));
	for (const month of monthsBetween(own, later(own, facts.today.slice(0, 7)))) {
		const terms = facts.termsOn(month);
		if (!terms || !returnsFor(terms.kind, terms.scheme).some((type) => type === returnType)) continue;
		const period = filingMonthOf(returnType, month, terms.scheme);
		if (filed(period)) continue;
		if (month === own) return undefined;
		const endsOn = correctionEndsOn(limit, facts.day, facts.law, facts.annual);
		return endsOn !== null && (facts.today > endsOn || !claimableIn(period, terms.scheme, endsOn))
			? 'none'
			: period;
	}
	return 'none';
}

/**
 * The months a paper entered on `today` keeps (`PaperReturnMonths`), `{}` when its own month's returns still take it. A
 * composition GSTIN reports no sale paper by paper, only the turnover of its CMP-08; an input service distributor and a
 * day before the GSTIN was registered have no return for a sale at all.
 */
export function paperReturnMonths(facts: PaperReturnFacts): PaperReturnMonths {
	const kind = facts.termsOn(facts.day.slice(0, 7))?.kind;
	if (!kind || kind === 'isd') return {};
	const composition = kind === 'composition';
	const reportedIn = composition ? undefined : takenIn('GSTR-1', 'sales_correction_deadline', facts);
	const taxIn = takenIn(composition ? 'CMP-08' : 'GSTR-3B', 'return_correction_deadline', facts);
	return { ...(reportedIn ? { reportedIn } : {}), ...(taxIn ? { taxIn } : {}) };
}

/** The days and the months a return is worked out for: one month, or a quarter's three. */
export interface ReturnSpan {
	from: string;
	to: string;
	months: readonly string[];
}

/** Whether a return's period takes a paper: by the month kept on it, else by its own day. */
export const takenByReturn = (day: string, month: PaperReturnMonth | undefined, span: ReturnSpan): boolean =>
	month === undefined ? span.from <= day && day <= span.to : span.months.includes(month);

/**
 * What a GSTR-3B counts otherwise than the GSTR-1 of its period, because of papers entered late (`moved`, those that carry
 * a month and touch the period): supplies that GSTR-1 lists whose tax another return pays, supplies another GSTR-1 lists
 * whose tax this one pays, and the late tax itself, with the day each paper's own return was due (`dueOf`).
 */
export function latePapersIn3b(
	{ gstin, month, law }: Pick<Gstr1Input, 'gstin' | 'month' | 'law'>,
	moved: readonly TaxInvoice[],
	span: ReturnSpan,
	dueOf: (day: string) => string | null,
): Pick<Gstr3bInput, 'outwardToo' | 'outwardElsewhere' | 'lateTax'> {
	const papers = moved.filter((paper) => paper.status !== 'cancelled');
	const listed = (paper: TaxInvoice) => takenByReturn(paper.date, paper.reportedIn, span);
	const taxed = (paper: TaxInvoice) => takenByReturn(paper.date, paper.taxIn, span);
	const file = (invoices: readonly TaxInvoice[]) =>
		gstr1({
			gstin,
			month,
			invoices,
			creditNotes: [],
			debitNotes: [],
			originals: new Map(),
			hsnDigits: 4,
			law,
			issued: [],
			documentRows: [],
		}).portal;
	const here = papers.filter((paper) => taxed(paper) && !listed(paper));
	const elsewhere = papers.filter((paper) => listed(paper) && !taxed(paper));
	return {
		...(here.length ? { outwardToo: file(here) } : {}),
		...(elsewhere.length ? { outwardElsewhere: file(elsewhere) } : {}),
		lateTax: papers
			.filter((paper) => paper.taxIn !== undefined && taxed(paper))
			.map((paper) => ({
				dueOn: dueOf(paper.date),
				tax: { igst: toPaise(paper.igstINR), cgst: toPaise(paper.cgstINR), sgst: toPaise(paper.sgstINR) },
			}))
			.filter(({ tax }) => tax.igst + tax.cgst + tax.sgst > 0),
	};
}
