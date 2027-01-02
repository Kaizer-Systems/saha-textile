import type { CompanyProfile, YearTurnover } from '@saha-textile/contracts';
import { dayAfter } from '../days/days';
import { booksStartDays } from './company-days';

/**
 * DT-03 (owner-approved 12 Dec 2026, corrected on the second pass): the books start day is never empty. It is required
 * at company set-up; an existing company with none gets the day proposed from its books set at once (the day after the
 * opening balances, or else the first day of the month of the earliest entry) and the owner confirms or changes it once.
 * No posting is ever refused because it is missing. Once set, it never moves after the earliest posted document (other than
 * the opening balances, dated the day before it), and only a super admin moves it earlier.
 */

/** The coded refusal a company set-up meets without a books start day (only at set-up; postings are never refused). */
export const BOOKS_START_NEEDED = 'books_start_needed';

export type BooksStartRefusal = 'books_start_after_first_entry' | 'books_start_earlier_super_admin';

/** The first day of the financial year a day falls in, for a year starting in `yearStartMonth` (4: April). */
export function yearStartOf(day: string, yearStartMonth = 4): string {
	const [year, month] = day.split('-').map(Number) as [number, number];
	const start = month >= yearStartMonth ? year : year - 1;
	return `${start}-${String(yearStartMonth).padStart(2, '0')}-01`;
}

/**
 * MC-01: the financial year before the one a day falls in (the year a TDS duty's turnover test reads), as `2025-26`,
 * for a year starting in `yearStartMonth`: the company's own setting, which the caller passes; none is assumed here.
 */
export function precedingFinancialYear(day: string, yearStartMonth: number): string {
	const start = Number(yearStartOf(day, yearStartMonth).slice(0, 4)) - 1;
	return yearStartMonth === 1 ? String(start) : `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/**
 * SA-02: the years Settings › Company shows a turnover row for on a day, newest first: from the year before the one the
 * books start in, or the oldest year confirmed if that is earlier, up to the year before the day's. Without a day the
 * books start, and for books that start later than the day, the year before the day's alone.
 */
export function turnoverYears(
	profile: Pick<CompanyProfile, 'yearTurnovers' | 'booksStartOn'>,
	day: string,
	yearStartMonth: number,
): string[] {
	const last = precedingFinancialYear(day, yearStartMonth);
	const oldest = [
		...(profile.booksStartOn ? [precedingFinancialYear(profile.booksStartOn, yearStartMonth)] : []),
		...(profile.yearTurnovers ?? []).map((record) => record.financialYear),
	].sort()[0];
	const years = [last];
	for (let on = yearStartOf(day, yearStartMonth); oldest !== undefined && (years.at(-1) as string) > oldest;) {
		on = `${Number(on.slice(0, 4)) - 1}${on.slice(4)}`;
		years.push(precedingFinancialYear(on, yearStartMonth));
	}
	return years;
}

/** MC-01: a year's confirmed turnover, or null while it is not confirmed. */
export function turnoverOf(profile: Pick<CompanyProfile, 'yearTurnovers'>, financialYear: string): YearTurnover | null {
	return (profile.yearTurnovers ?? []).find((record) => record.financialYear === financialYear) ?? null;
}

/** Each confirmed year with its whole turnover, business and profession together, as the e-invoice limits read it. */
export function turnoverTotals(
	profile: Pick<CompanyProfile, 'yearTurnovers'> | null,
): { financialYear: string; turnoverINR: number }[] {
	return (profile?.yearTurnovers ?? []).map(({ financialYear, businessINR, professionINR }) => ({
		financialYear,
		turnoverINR: businessINR + professionINR,
	}));
}

/** MC-01: the yearly records with one year confirmed (replacing that year's earlier figure), newest year first. */
export function withTurnover(profile: Pick<CompanyProfile, 'yearTurnovers'>, record: YearTurnover): YearTurnover[] {
	return [
		record,
		...(profile.yearTurnovers ?? []).filter((each) => each.financialYear !== record.financialYear),
	].sort((a, b) => b.financialYear.localeCompare(a.financialYear));
}

/** What the books say about where they start: the earliest posted document and the opening balances' day. */
export interface BooksFacts {
	/**
	 * The earliest day the books hold besides their opening balances. A bank account's own opening balance counts on
	 * the day after its day: it is what the account held when that day closed.
	 */
	earliestEntryOn: string | null;
	/** The opening balances' day (the day before the books start). */
	openingBalancesOn: string | null;
}

/**
 * Whether the kind of business stays as it is: once the books are set up, or once a company whose details were saved
 * holds an entry or balances brought in. A business never becomes another kind in the middle of its books (developer, 31
 * Dec 2026): those books are closed, and the new company starts in a new system with its own. Until then the kind is
 * chosen, and a slip put right; the first choice is free whatever stands in the books, since nobody has said it yet.
 */
export function kindStays(company: { saved: boolean; booksSetUp: boolean } & BooksFacts): boolean {
	const { saved, booksSetUp, earliestEntryOn, openingBalancesOn } = company;
	return booksSetUp || (saved && (earliestEntryOn !== null || openingBalancesOn !== null));
}

/**
 * The turn (`CashRepository.takeTurns`) a save that changes the kind of business takes, and the set-up of the books for
 * it, each in the transaction that saves it: of the two at the same moment, one is whole first and the other starts
 * again on it. So the books are never set up for one kind while the company is saved as another.
 */
export const COMPANY_KIND_TURN = 'companyKind';

/** One kind and source of posted vouchers, with the first and the last day they stand on. */
export interface PostedDays {
	kind: string;
	sourceType: string | null;
	first: string;
	last: string;
}

/**
 * Whether vouchers of a kind and source are the books' opening balances: those brought in from another program (an
 * import posts them as a journal), or an opening entry (books whose kind of business was changed before 31 Dec 2026 hold
 * one). A bank account's own opening balance is an opening entry too, but only of that account, entered whenever the
 * account is added, so it says nothing about the day the books start.
 */
export function isBooksOpening(kind: string, sourceType: string | null): boolean {
	return sourceType === 'import' || (kind === 'opening' && sourceType !== 'bankAccount');
}

/** The books' own facts, from the days its posted vouchers stand on (those undone on their own day left out). */
export function booksFactsOf(posted: readonly PostedDays[]): BooksFacts {
	const facts: BooksFacts = { earliestEntryOn: null, openingBalancesOn: null };
	for (const row of posted) {
		if (isBooksOpening(row.kind, row.sourceType)) {
			if (!facts.openingBalancesOn || row.last > facts.openingBalancesOn) facts.openingBalancesOn = row.last;
			continue;
		}
		const day = row.kind === 'opening' ? dayAfter(row.first) : row.first;
		if (!facts.earliestEntryOn || day < facts.earliestEntryOn) facts.earliestEntryOn = day;
	}
	return facts;
}

/**
 * DT-03 (second pass, 12 Dec 2026): the day set for a company with no books start: the day after the opening balances
 * when nothing posted is earlier than it, else the first day of the MONTH of the earliest entry (never the start of its
 * financial year: a mid-year start would pull empty months into GST, payroll and year-close checks); none for empty
 * books. A first posting on empty books starts them on its month's first day (`booksStartForPosting`).
 */
export function proposeBooksStart(facts: BooksFacts): {
	proposed: string | null;
	basis: 'opening_balances' | 'earliest_entry' | 'none';
} {
	if (facts.openingBalancesOn) {
		const after = dayAfter(facts.openingBalancesOn);
		if (!facts.earliestEntryOn || facts.earliestEntryOn >= after)
			return { proposed: after, basis: 'opening_balances' };
	}
	if (facts.earliestEntryOn) return { proposed: `${facts.earliestEntryOn.slice(0, 7)}-01`, basis: 'earliest_entry' };
	return { proposed: null, basis: 'none' };
}

/**
 * DT-03: the books start a posting of `day` reads: the day set, else the one proposed from the books, else (the very
 * first posting) the first day of the posting's month. Never empty, so nothing is ever refused for want of it.
 */
export function booksStartForPosting(booksStartOn: string | null, facts: BooksFacts, day: string): string {
	return booksStartOn ?? proposeBooksStart(facts).proposed ?? `${day.slice(0, 7)}-01`;
}

/**
 * DT-03: why a books start day may not be set or moved, or null: never after the earliest posted document, nor later
 * than the day after the opening balances (they would be left before the books), and moving an existing day earlier is
 * the super admin's step. Setting the first day, or the same day again, is anyone's with company.edit.
 */
export function booksStartMoveProblem(
	input: { current: string | null; next: string; superAdmin: boolean } & BooksFacts,
): BooksStartRefusal | null {
	const { follows, precedes } = booksStartDays(input);
	if (precedes.some(({ on }) => on && input.next > on)) return 'books_start_after_first_entry';
	if (follows.some(({ on }) => on && input.next < on)) return 'books_start_earlier_super_admin';
	return null;
}

/**
 * A company's books year is fixed by law (kind effects' `booksYearFixedByLaw`; the month from RS-YEARS'
 * `company_books_year_start`): a books year starting in another month is refused. Null when it fits or the law names
 * no month.
 */
export function booksYearProblem(
	fixedByLaw: boolean,
	startMonth: number,
	lawMonth: number | null,
): 'books_year_fixed_by_law' | null {
	return fixedByLaw && lawMonth !== null && startMonth !== lawMonth ? 'books_year_fixed_by_law' : null;
}
