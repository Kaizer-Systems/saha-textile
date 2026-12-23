import type { CompanyProfile, YearTurnover } from '@saha-textile/contracts';

/**
 * DT-03 (owner-approved 12 Dec 2026, corrected on the second pass): the books start day is never empty. It is required
 * at company set-up; an existing company with none gets the day proposed from its books set at once (the day after the
 * opening balances, or else the first day of the month of the earliest entry) and the owner confirms or changes it once.
 * Nothing is ever refused because it is missing. Once set, it never moves after the earliest posted document (other than
 * the opening balances, dated the day before it), and only a super admin moves it earlier.
 */

/** The coded refusal a company set-up meets without a books start day (only at set-up; postings are never refused). */
export const BOOKS_START_NEEDED = 'books_start_needed';

export type BooksStartRefusal = 'books_start_after_first_entry' | 'books_start_earlier_super_admin';

const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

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

/** MC-01: a year's confirmed turnover, or null while it is not confirmed. */
export function turnoverOf(profile: Pick<CompanyProfile, 'yearTurnovers'>, financialYear: string): YearTurnover | null {
	return (profile.yearTurnovers ?? []).find((record) => record.financialYear === financialYear) ?? null;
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
	/** The earliest posted document other than the opening balances. */
	earliestEntryOn: string | null;
	/** The opening balances' day (the day before the books start). */
	openingBalancesOn: string | null;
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
		const after = nextDay(facts.openingBalancesOn);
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
 * DT-03: why a books start day may not be set or moved, or null: never after the earliest posted document, and moving
 * an existing day earlier is the super admin's step. Setting the first day, or the same day again, is anyone's with
 * company.edit.
 */
export function booksStartMoveProblem(input: {
	current: string | null;
	next: string;
	earliestEntryOn: string | null;
	superAdmin: boolean;
}): BooksStartRefusal | null {
	if (input.earliestEntryOn && input.next > input.earliestEntryOn) return 'books_start_after_first_entry';
	if (input.current && input.next < input.current && !input.superAdmin) return 'books_start_earlier_super_admin';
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
