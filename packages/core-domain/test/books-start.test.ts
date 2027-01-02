import type { YearTurnover } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	BOOKS_START_NEEDED,
	booksStartForPosting,
	booksStartMoveProblem,
	booksYearProblem,
	precedingFinancialYear,
	proposeBooksStart,
	turnoverOf,
	turnoverTotals,
	turnoverYears,
	withTurnover,
	yearStartOf,
} from '../src/company/books-start';
import { kindEffects } from '../src/company/company-rules';
import {
	REGISTRATION_LIMITS,
	registrationChecks,
	registrationLimitsFrom,
	termsProblemsBy,
	turnoverChecks,
} from '../src/company/registration-limits';

/** DT-03 books start and MC-01's yearly turnover record (owner-approved 12 Dec 2026). */

describe('the books start day (DT-03)', () => {
	it('proposes the day after the opening balances when nothing posted is earlier', () => {
		expect(proposeBooksStart({ openingBalancesOn: '2025-03-31', earliestEntryOn: '2025-04-01' })).toEqual({
			proposed: '2025-04-01',
			basis: 'opening_balances',
		});
		expect(proposeBooksStart({ openingBalancesOn: '2025-03-31', earliestEntryOn: null })).toEqual({
			proposed: '2025-04-01',
			basis: 'opening_balances',
		});
	});

	it('else the first day of the month of the earliest entry (a stray 1990 bill shows up here)', () => {
		expect(proposeBooksStart({ openingBalancesOn: '2025-03-31', earliestEntryOn: '1990-06-15' })).toEqual({
			proposed: '1990-06-01',
			basis: 'earliest_entry',
		});
		// A mid-year start stays mid-year: no empty months before it.
		expect(proposeBooksStart({ openingBalancesOn: null, earliestEntryOn: '2026-02-10' })).toEqual({
			proposed: '2026-02-01',
			basis: 'earliest_entry',
		});
		expect(proposeBooksStart({ openingBalancesOn: null, earliestEntryOn: null })).toEqual({
			proposed: null,
			basis: 'none',
		});
	});

	it('is never empty for a posting: the day set, else the proposal, else the posting’s month', () => {
		const none = { openingBalancesOn: null, earliestEntryOn: null };
		expect(booksStartForPosting('2025-04-01', none, '2026-01-05')).toBe('2025-04-01');
		expect(booksStartForPosting(null, { ...none, earliestEntryOn: '2025-07-09' }, '2026-01-05')).toBe('2025-07-01');
		expect(booksStartForPosting(null, none, '2026-01-05')).toBe('2026-01-01');
	});

	it('never moves after the earliest posted document, and only the super admin moves it earlier', () => {
		const at = {
			current: '2025-04-01',
			earliestEntryOn: '2025-04-10',
			openingBalancesOn: null,
			superAdmin: false,
		};
		expect(booksStartMoveProblem({ ...at, next: '2025-04-11' })).toBe('books_start_after_first_entry');
		expect(booksStartMoveProblem({ ...at, next: '2025-04-10' })).toBeNull();
		expect(booksStartMoveProblem({ ...at, next: '2025-04-01' })).toBeNull();
		expect(booksStartMoveProblem({ ...at, next: '2024-04-01' })).toBe('books_start_earlier_super_admin');
		expect(booksStartMoveProblem({ ...at, next: '2024-04-01', superAdmin: true })).toBeNull();
		expect(
			booksStartMoveProblem({
				current: null,
				next: '2030-01-01',
				earliestEntryOn: null,
				openingBalancesOn: null,
				superAdmin: false,
			}),
		).toBeNull();
		// The opening balances stay on the eve: the books can't start later than the day after them.
		const eve = { ...at, earliestEntryOn: null, openingBalancesOn: '2025-03-31' };
		expect(booksStartMoveProblem({ ...eve, next: '2025-04-01' })).toBeNull();
		expect(booksStartMoveProblem({ ...eve, next: '2025-04-02' })).toBe('books_start_after_first_entry');
		expect(BOOKS_START_NEEDED).toBe('books_start_needed');
	});

	it('knows the financial year’s first day for April and January years', () => {
		expect(yearStartOf('2026-03-31')).toBe('2025-04-01');
		expect(yearStartOf('2026-04-01')).toBe('2026-04-01');
		expect(yearStartOf('2026-07-01', 1)).toBe('2026-01-01');
	});
});

describe('last year’s turnover (MC-01)', () => {
	const record = (financialYear: string, businessINR: number): YearTurnover => ({
		financialYear,
		businessINR,
		professionINR: 0,
		confirmedAt: '2026-04-02T05:00:00.000Z',
		confirmedBy: 'usr_owner',
		note: '',
	});

	it('reads the year before the payment’s year', () => {
		expect(precedingFinancialYear('2026-04-01', 4)).toBe('2025-26');
		expect(precedingFinancialYear('2026-03-31', 4)).toBe('2024-25');
		expect(precedingFinancialYear('2000-01-15', 4)).toBe('1998-99');
		expect(precedingFinancialYear('2026-07-01', 1)).toBe('2025');
	});

	it('adds business and profession up for a limit on the whole turnover', () => {
		const both = { ...record('2025-26', 2), professionINR: 3 };
		expect(turnoverTotals({ yearTurnovers: [both] })).toEqual([{ financialYear: '2025-26', turnoverINR: 5 }]);
		expect([turnoverTotals({}), turnoverTotals(null)]).toEqual([[], []]);
	});

	it('keeps one figure a year, newest year first, a later confirmation replacing the earlier', () => {
		const profile = { yearTurnovers: [record('2024-25', 1)] };
		const next = withTurnover(profile, record('2025-26', 2));
		expect(next.map((r) => r.financialYear)).toEqual(['2025-26', '2024-25']);
		const again = withTurnover({ yearTurnovers: next }, record('2024-25', 3));
		expect(again.map((r) => [r.financialYear, r.businessINR])).toEqual([
			['2025-26', 2],
			['2024-25', 3],
		]);
		expect(turnoverOf({ yearTurnovers: again }, '2024-25')?.businessINR).toBe(3);
		expect(turnoverOf({ yearTurnovers: again }, '2023-24')).toBeNull();
		expect(turnoverOf({}, '2023-24')).toBeNull();
		expect(withTurnover({}, record('2025-26', 2))).toHaveLength(1);
	});
});

describe('the years Settings › Company shows a turnover for (SA-02)', () => {
	const confirmed = (...years: string[]) =>
		years.map((financialYear) => ({ financialYear }) as unknown as YearTurnover);

	it('goes from the year before the books start to the year before the day’s, newest first', () => {
		expect(turnoverYears({ booksStartOn: '2024-04-01' }, '2026-12-10', 4)).toEqual([
			'2025-26',
			'2024-25',
			'2023-24',
		]);
		expect(turnoverYears({ booksStartOn: '2026-04-01' }, '2026-12-10', 4)).toEqual(['2025-26']);
		// A company whose books follow the calendar year.
		expect(turnoverYears({ booksStartOn: '2025-01-01' }, '2026-12-10', 1)).toEqual(['2025', '2024']);
	});

	it('starts from an older year when one is confirmed, and is that one year alone without a books start', () => {
		const profile = { booksStartOn: '2026-04-01', yearTurnovers: confirmed('2025-26', '2023-24') };
		expect(turnoverYears(profile, '2026-12-10', 4)).toEqual(['2025-26', '2024-25', '2023-24']);
		expect(turnoverYears({ booksStartOn: null }, '2026-12-10', 4)).toEqual(['2025-26']);
		// Books that start later than the day asked about.
		expect(turnoverYears({ booksStartOn: '2028-04-01' }, '2026-12-10', 4)).toEqual(['2025-26']);
	});
});

describe('kind effects for TDS and CARO (one place for kind differences)', () => {
	it('maps each kind to its deductor class, and only companies may fall under CARO', () => {
		expect(
			(['proprietorship', 'partnership', 'llp', 'private_limited_opc', 'private_limited'] as const).map(
				(kind) => [kind, kindEffects(kind).tdsDeductorClass, kindEffects(kind).caroMayApply],
			),
		).toEqual([
			['proprietorship', 'individual_huf', false],
			['partnership', 'firm', false],
			['llp', 'firm', false],
			['private_limited_opc', 'company', true],
			['private_limited', 'company', true],
		]);
	});
});

describe('registration limits from an older installed set', () => {
	it('adds the shipped entries of keys the installed version lacks, and keeps the installed ones', () => {
		const installed = [{ ...REGISTRATION_LIMITS[0], limitINR: 1 } as (typeof REGISTRATION_LIMITS)[number]];
		const merged = registrationLimitsFrom(installed);
		expect(merged.filter((e) => e.key === 'einvoice_turnover').map((e) => e.limitINR)).toEqual([1]);
		expect(merged.some((e) => e.key === 'qrmp_turnover')).toBe(true);
		expect(turnoverChecks(2, '19', '2026-01-01', merged).eInvoice).toBe(true);
	});
});

describe('what a turnover sets for a registration, with its limits (SA-18)', () => {
	const on = (turnoverINR: number, state: string, day = '2026-05-08') =>
		registrationChecks(turnoverINR, state, day, REGISTRATION_LIMITS);

	it('gives each check the limit it was worked out with, and what the entry calls it', () => {
		const checks = on(6_240_000, '19');
		expect(checks.eInvoice).toMatchObject({ key: 'einvoice_turnover', holds: false });
		expect(checks.eInvoice.limitINR).toBeGreaterThan(6_240_000);
		expect(checks.eInvoice.name).toContain('E-invoice');
		expect(checks.quarterly).toMatchObject({ key: 'qrmp_turnover', holds: true });
	});

	it('uses a State’s lower composition limit alone, and tells the others of it', () => {
		const bengal = on(10_000_000, '19').composition;
		const sikkim = on(10_000_000, '11').composition;
		expect([bengal.key, bengal.holds, sikkim.key, sikkim.holds]).toEqual([
			'composition_turnover',
			true,
			'composition_turnover_lower',
			false,
		]);
		expect(bengal.lowerINR).toBe(sikkim.limitINR);
		expect(sikkim.lowerINR).toBeNull();
		// Nothing typed of the GSTIN yet.
		expect(on(10_000_000, '').composition).toEqual(bengal);
	});

	it('holds nothing on a day with no limit in force', () => {
		const before = on(1, '11', '2017-07-01');
		expect(before.composition).toEqual({
			key: 'composition_turnover',
			holds: false,
			limitINR: null,
			name: null,
			lowerINR: null,
		});
		expect(turnoverChecks(1, '11', '2017-07-01')).toMatchObject({ qrmpAllowed: false, compositionAllowed: false });
	});

	it('says what the terms may not have by what the turnover allows', () => {
		const terms = { kind: 'composition', scheme: 'qrmp', compositionRatePercent: null } as const;
		expect(termsProblemsBy(terms, { qrmpAllowed: false, compositionAllowed: false })).toEqual([
			'qrmp_over_limit',
			'composition_over_limit',
			'composition_rate_needed',
		]);
		expect(termsProblemsBy(terms, { qrmpAllowed: true, compositionAllowed: true })).toEqual([
			'composition_rate_needed',
		]);
	});
});

describe('a books year the law fixes', () => {
	it('refuses another month only where the law fixes it and names one', () => {
		expect(booksYearProblem(true, 1, 4)).toBe('books_year_fixed_by_law');
		expect(booksYearProblem(true, 4, 4)).toBeNull();
		expect(booksYearProblem(true, 1, null)).toBeNull();
		expect(booksYearProblem(false, 1, 4)).toBeNull();
		expect(kindEffects('private_limited').booksYearFixedByLaw).toBe(true);
		expect(kindEffects('llp').booksYearFixedByLaw).toBe(false);
	});
});
