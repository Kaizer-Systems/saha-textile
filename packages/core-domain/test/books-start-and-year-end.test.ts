import type { AccountGroup, JournalLine, Ledger } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { beforeBooksStart, movesNothing, voucherProblems } from '../src/ledger/ledger-rules';
import { bankYearState, payrollMonths, withoutVoucher, yearRefusal, yearSpan } from '../src/ledger/year-close';

/**
 * Audit fixes for the year end (FY 2025-26 audit V-14, V-15, V-17, V-18; audit 2 B-07, C-19, DT-03, DT-06): nothing is
 * dated before the books start but their opening; a bank is reconciled by its statement or its confirmed balance; the
 * year-end count is a full one; every payroll month counts; a year is worked on once it is over and inside the books;
 * a voucher's lines can be taken back out of balances.
 */

const at = '2026-11-23T00:00:00.000Z';
const group: AccountGroup = {
	id: 'g_exp',
	systemKey: 'indirect_expenses',
	roles: [],
	name: 'Expenses',
	parentId: null,
	nature: 'expense',
	tradingAccount: false,
	order: 0,
	createdAt: at,
	updatedAt: at,
};
const ledger = (id: string): Ledger => ({
	id,
	systemKey: null,
	roles: [],
	name: id,
	groupId: 'g_exp',
	nature: 'expense',
	handPosting: true,
	active: true,
	createdAt: at,
	updatedAt: at,
	updatedBy: null,
});
const line = (ledgerId: string, debitPaise: number, creditPaise: number): JournalLine => ({
	ledgerId,
	locationId: 'loc_bar',
	debitPaise,
	creditPaise,
	narration: '',
	gstRegistrationId: null,
});

describe('nothing before the books start (V-14, DT-03)', () => {
	const START = '2025-04-01';

	it('lets every day through when no start is set, and every day from the start', () => {
		expect(beforeBooksStart({ kind: 'journal', date: '2019-01-01' }, null)).toBe(false);
		expect(beforeBooksStart({ kind: 'journal', date: '2019-01-01' }, undefined)).toBe(false);
		expect(beforeBooksStart({ kind: 'journal', date: START }, START)).toBe(false);
		expect(beforeBooksStart({ kind: 'payment', date: '2026-06-15' }, START)).toBe(false);
	});

	it('takes the opening on the books’ eve only: an opening entry or an import, never any other voucher', () => {
		expect(beforeBooksStart({ kind: 'opening', date: '2025-03-31' }, START)).toBe(false);
		expect(beforeBooksStart({ kind: 'journal', date: '2025-03-31' }, START, 'import')).toBe(false);
		expect(beforeBooksStart({ kind: 'journal', date: '2025-03-31' }, START)).toBe(true);
		expect(beforeBooksStart({ kind: 'document', date: '2025-03-31' }, START, 'depreciation')).toBe(true);
		// Before the eve, not even an opening.
		expect(beforeBooksStart({ kind: 'opening', date: '2025-03-30' }, START)).toBe(true);
		expect(beforeBooksStart({ kind: 'journal', date: '2021-10-31' }, START, 'import')).toBe(true);
	});

	it('is a voucher problem the API refuses with', () => {
		const context = {
			ledgers: new Map([ledger('rent'), ledger('fees')].map((l) => [l.id, l])),
			groups: [group],
			locationIds: new Set(['loc_bar']),
			locks: [],
			byHand: true,
			mayPostWhenClosed: true,
			booksStartOn: START,
		};
		const voucher = (date: string) => ({
			kind: 'journal' as const,
			date,
			lines: [line('rent', 100, 0), line('fees', 0, 100)],
		});
		expect(voucherProblems(voucher('2021-10-31'), context)).toEqual(['before_books_start']);
		expect(voucherProblems(voucher('2025-04-30'), context)).toEqual([]);
		expect(voucherProblems(voucher('2021-10-31'), { ...context, booksStartOn: null })).toEqual([]);
	});
});

describe('a year-end adjustment (A-27 second-pass review)', () => {
	it('goes into a month locked or closed for ordinary entries, which refuses anything else', () => {
		const voucher = {
			kind: 'journal' as const,
			date: '2027-03-31',
			lines: [line('rent', 100, 0), line('fees', 0, 100)],
		};
		const context = (state: 'locked' | 'closed_for_staff') => ({
			ledgers: new Map([ledger('rent'), ledger('fees')].map((l) => [l.id, l])),
			groups: [group],
			locationIds: new Set(['loc_bar']),
			locks: [
				{
					month: '2027-03',
					part: 'journal' as const,
					state,
					reason: '',
					by: null,
					at,
					closedThrough: null,
				} as never,
			],
			byHand: false,
			mayPostWhenClosed: false,
		});
		expect(voucherProblems(voucher, context('locked'))).toEqual(['period_locked']);
		expect(voucherProblems(voucher, context('closed_for_staff'))).toEqual(['period_closed_for_staff']);
		expect(voucherProblems(voucher, { ...context('locked'), yearEndAdjustment: true })).toEqual([]);
		expect(voucherProblems(voucher, { ...context('closed_for_staff'), yearEndAdjustment: true })).toEqual([]);
	});
});

describe('a hand journal that moves nothing (V-18 side point)', () => {
	const context = {
		ledgers: new Map([ledger('cash'), ledger('fees')].map((l) => [l.id, l])),
		groups: [group],
		locationIds: new Set(['loc_bar', 'loc_shop']),
		locks: [],
		byHand: true,
		mayPostWhenClosed: true,
	};

	it('refuses cash debited and credited the same amount at the same place, typed by hand only', () => {
		const voucher = {
			kind: 'journal' as const,
			date: '2026-04-30',
			lines: [line('cash', 100, 0), line('cash', 0, 100)],
		};
		expect(voucherProblems(voucher, context)).toEqual(['moves_nothing']);
		expect(voucherProblems(voucher, { ...context, byHand: false })).toEqual([]);
	});

	it('lets one ledger move between locations, and any voucher that moves a ledger', () => {
		expect(movesNothing([line('cash', 100, 0), { ...line('cash', 0, 100), locationId: 'loc_shop' }])).toBe(false);
		expect(movesNothing([line('cash', 100, 0), line('fees', 0, 100)])).toBe(false);
		expect(movesNothing([])).toBe(false);
	});
});

describe('payroll months that need a run (C-19)', () => {
	const months = yearSpan('2026-27', 4).months;

	it('wants every month someone was on the rolls, a single day being enough', () => {
		expect(payrollMonths(months, [{ joinedOn: '2025-06-01', leftOn: null }])).toEqual(months);
		expect(
			payrollMonths(months, [
				{ joinedOn: '2026-08-31', leftOn: '2026-10-01' },
				{ joinedOn: '2027-03-31', leftOn: null },
			]),
		).toEqual(['2026-08', '2026-09', '2026-10', '2027-03']);
		expect(payrollMonths(months, [{ joinedOn: '2027-04-01', leftOn: null }])).toEqual([]);
		expect(payrollMonths(months, [])).toEqual([]);
	});
});

describe('a bank account at the year’s end (V-15, B-07)', () => {
	const YEAR_END = '2026-03-31';
	const base = {
		active: true,
		booksPaise: 0,
		lastStatementOn: null,
		lines: [] as { status: string }[],
		yearEnd: YEAR_END,
		confirmedPaise: null,
	};
	const accepted = { status: 'accepted' };

	it('leaves out an account switched off with nothing in it', () => {
		expect(bankYearState({ ...base, active: false })).toBe('left_out');
		expect(bankYearState({ ...base, active: false, booksPaise: 5_000 })).toBe('open');
	});

	it('is reconciled by a statement with lines in the year, to its last day, every line accepted', () => {
		expect(bankYearState({ ...base, lastStatementOn: YEAR_END, lines: [accepted] })).toBe('reconciled');
		expect(bankYearState({ ...base, lastStatementOn: '2026-04-05', lines: [accepted, accepted] })).toBe(
			'reconciled',
		);
		expect(bankYearState({ ...base, lastStatementOn: YEAR_END, lines: [accepted, { status: 'suggested' }] })).toBe(
			'open',
		);
		// B-07: a statement that starts after the year has nothing of the year in it.
		expect(bankYearState({ ...base, lastStatementOn: '2026-05-06', lines: [] })).toBe('open');
		expect(bankYearState({ ...base, lastStatementOn: '2026-03-15', lines: [accepted] })).toBe('open');
	});

	it('is confirmed when the statement balance the accountant confirmed agrees with the books', () => {
		// An idle account: no lines at all, ₹10,000 on both sides; an overdraft owed is negative on both.
		expect(bankYearState({ ...base, booksPaise: 1_000_000, confirmedPaise: 1_000_000 })).toBe('confirmed');
		expect(bankYearState({ ...base, booksPaise: -250_000, confirmedPaise: -250_000, lines: [accepted] })).toBe(
			'confirmed',
		);
		expect(bankYearState({ ...base, booksPaise: 1_000_000, confirmedPaise: 999_900 })).toBe('open');
		expect(bankYearState({ ...base, booksPaise: 0, confirmedPaise: 0, lines: [{ status: 'unmatched' }] })).toBe(
			'open',
		);
	});
});

describe('which years may be worked on (DT-06)', () => {
	it('refuses a year ended before the books start, and one not over yet', () => {
		expect(yearRefusal('1991-03-31', '2025-04-01', '2026-12-12')).toBe('year_before_books');
		expect(yearRefusal('2025-03-31', '2025-04-01', '2026-12-12')).toBe('year_before_books');
		expect(yearRefusal('2027-03-31', '2025-04-01', '2026-12-12')).toBe('year_not_over');
		expect(yearRefusal('2100-03-31', null, '2026-12-12')).toBe('year_not_over');
	});

	it('lets a finished year inside the books through, from its last day', () => {
		expect(yearRefusal('2026-03-31', '2025-04-01', '2026-04-20')).toBeNull();
		expect(yearRefusal('2026-03-31', '2025-04-01', '2026-03-31')).toBeNull();
		expect(yearRefusal('2026-03-31', null, '2026-12-12')).toBeNull();
	});
});

describe('balances with a voucher taken back out (V-18)', () => {
	const profitVoucher = [
		{ ledgerId: 'pl', locationId: 'loc_bar', debitPaise: 0, creditPaise: 5_000 },
		{ ledgerId: 'capital', locationId: 'loc_bar', debitPaise: 5_000, creditPaise: 0 },
		{ ledgerId: 'drawings', locationId: 'loc_shop', debitPaise: 0, creditPaise: 700 },
		{ ledgerId: 'capital', locationId: 'loc_shop', debitPaise: 700, creditPaise: 0 },
	];
	const balances = { pl: -5_000, capital: -94_300, drawings: 0, cash: 100_000 };

	it('takes every line back out when every location is read', () => {
		expect(withoutVoucher(balances, profitVoucher, { every: true })).toEqual({
			pl: 0,
			capital: -100_000,
			drawings: 700,
			cash: 100_000,
		});
	});

	it('takes back out only the lines at the locations read, and leaves the balances given untouched', () => {
		expect(withoutVoucher({ capital: -2_000 }, profitVoucher, { every: false, ids: ['loc_shop'] })).toEqual({
			capital: -2_700,
			drawings: 700,
		});
		expect(balances.capital).toBe(-94_300);
	});
});

describe('the reversal of an entry older than the books', () => {
	it('is taken on the books’ eve alone, and only for an entry that is older', () => {
		const reversal = (date: string, undoes: string) =>
			beforeBooksStart({ kind: 'journal', date, undoes }, '2025-04-01');
		expect(reversal('2025-03-31', '2025-02-10')).toBe(false);
		expect(reversal('2025-03-30', '2025-02-10')).toBe(true);
		expect(reversal('2025-03-31', '2025-04-10')).toBe(true);
	});
});
