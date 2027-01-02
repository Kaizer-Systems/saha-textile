import { describe, expect, it } from 'vitest';

import { earlierUnfiledPeriod, gstPeriodProblem, markFiledProblem } from '../src/ledger/gst-filing-order';

/** Audit 2 C-18: a GST return's periods are marked filed in order, from the month the books start. */

const monthly = () => ({ kind: 'regular' as const, scheme: 'monthly' as const });
const filing = (returnType: string, month: string, months: string[] = []) => ({ returnType, month, months });

describe('marking GST returns filed in period order (C-18)', () => {
	it('names the earliest earlier month of the same return not marked filed, from the books start', () => {
		const base = { returnType: 'GSTR-3B', month: '2026-07', booksStartMonth: '2026-04', termsOn: monthly };
		expect(earlierUnfiledPeriod({ ...base, filings: [filing('GSTR-3B', '2026-04')] })).toBe('2026-05');
		// Another return's filings and periods before the books start never count.
		expect(
			earlierUnfiledPeriod({
				...base,
				filings: [filing('GSTR-1', '2026-04'), filing('GSTR-1', '2026-05'), filing('GSTR-1', '2026-06')],
			}),
		).toBe('2026-04');
		expect(
			earlierUnfiledPeriod({
				...base,
				filings: ['2026-04', '2026-05', '2026-06'].map((m) => filing('GSTR-3B', m)),
			}),
		).toBeNull();
	});

	it('reads a quarterly return by its quarters, and starts without a books start from the first filing', () => {
		const qrmp = () => ({ kind: 'regular' as const, scheme: 'qrmp' as const });
		const base = { returnType: 'GSTR-3B', booksStartMonth: '2026-05', termsOn: qrmp };
		// Books from May: April–June's quarter is due; filing October–December's quarter waits for July–September.
		expect(
			earlierUnfiledPeriod({
				...base,
				month: '2026-12',
				filings: [filing('GSTR-3B', '2026-06', ['2026-04', '2026-05', '2026-06'])],
			}),
		).toBe('2026-09');
		expect(earlierUnfiledPeriod({ ...base, month: '2026-06', filings: [] })).toBeNull();
		const noStart = { ...base, booksStartMonth: null, termsOn: monthly };
		expect(earlierUnfiledPeriod({ ...noStart, month: '2026-09', filings: [] })).toBeNull();
		expect(earlierUnfiledPeriod({ ...noStart, month: '2026-09', filings: [filing('GSTR-3B', '2026-06')] })).toBe(
			'2026-07',
		);
	});

	it('skips months before the registration or with returns it does not file, and optional or yearly returns', () => {
		const termsOn = (month: string) =>
			month < '2026-06'
				? null
				: month < '2026-08'
					? { kind: 'composition' as const, scheme: 'monthly' as const }
					: monthly();
		const base = { booksStartMonth: '2026-04', termsOn };
		expect(earlierUnfiledPeriod({ ...base, returnType: 'GSTR-3B', month: '2026-09', filings: [] })).toBe('2026-08');
		expect(earlierUnfiledPeriod({ ...base, returnType: 'GSTR-3B', month: '2026-08', filings: [] })).toBeNull();
		for (const returnType of ['IFF', 'PMT-06', 'GSTR-9', 'GSTR-4'])
			expect(earlierUnfiledPeriod({ ...base, returnType, month: '2026-12', filings: [] })).toBeNull();
	});

	it('looks back across a new calendar year, and reads a month before the registration as unregistered', () => {
		const base = { returnType: 'GSTR-1', booksStartMonth: '2026-12', termsOn: monthly };
		expect(earlierUnfiledPeriod({ ...base, month: '2027-01', filings: [] })).toBe('2026-12');
		const late = (month: string) => (month >= '2027-02' ? monthly() : null);
		expect(earlierUnfiledPeriod({ ...base, termsOn: late, month: '2027-01', filings: [] })).toBeNull();
	});
});

describe('why nothing can be worked out for a period', () => {
	const ask = (from: string, to = from, over: Partial<Parameters<typeof gstPeriodProblem>[0]> = {}) =>
		gstPeriodProblem({
			from,
			to,
			today: '2026-12-26',
			terms: [{ from: '2027-04-01' }, { from: '2025-10-15' }],
			booksStartMonth: null,
			...over,
		});

	it('takes the running month, a quarter or a year already begun, and any time since the GSTIN’s own month', () => {
		for (const [from, to] of [
			['2026-12', '2026-12'],
			['2026-10', '2026-12'],
			['2026-04', '2027-03'],
			// Registered on the 15th of October, inside that month and that year.
			['2025-10', '2025-10'],
			['2025-04', '2026-03'],
		] as const)
			expect(ask(from, to), from).toBeNull();
		expect(ask('2020-01', '2020-01', { terms: [] })).toBeNull();
	});

	it('refuses one still to come, or one that ended before the GSTIN or the books', () => {
		expect(ask('2027-01')).toBe('gst_period_not_begun:2027-01');
		expect(ask('2027-04', '2028-03')).toBe('gst_period_not_begun:2027-04');
		expect(ask('2025-09')).toBe('gst_period_before_registration:2025-10');
		expect(ask('2024-04', '2025-03')).toBe('gst_period_before_registration:2025-10');
		const books = { booksStartMonth: '2026-04' };
		expect(ask('2025-04', '2026-03', books)).toBe('gst_period_before_books:2026-04');
		expect(ask('2026-04', '2027-03', books)).toBeNull();
		// India's 1 January.
		expect(ask('2027-01', '2027-01', { today: '2027-01-01' })).toBeNull();
	});
});

describe('why a period can’t be marked filed; the day it is marked with is a date rule’s', () => {
	const ask = (over: Partial<Parameters<typeof markFiledProblem>[0]> = {}) =>
		markFiledProblem({
			returnType: 'GSTR-3B',
			month: '2026-11',
			today: '2026-12-01',
			booksStartMonth: '2026-11',
			terms: [{ from: '2026-10-15' }],
			termsOn: monthly,
			filings: [],
			...over,
		});

	it('from the day after the period’s last, in order', () => {
		expect(ask()).toBeNull();
		expect(ask({ today: '2026-11-30' })).toBe('gst_period_not_over:2026-11');
		expect(ask({ booksStartMonth: '2026-10' })).toBe('gst_earlier_period_unfiled:2026-10');
	});

	it('only a return this GSTIN files, a quarterly one under its quarter’s last month', () => {
		const composition = () => ({ kind: 'composition' as const, scheme: 'monthly' as const });
		expect(ask({ termsOn: composition })).toBe('gst_return_not_for_this_gstin');
		const qrmp = () => ({ kind: 'regular' as const, scheme: 'qrmp' as const });
		expect(ask({ termsOn: qrmp })).toBe('gst_filing_quarter_month:2026-12');
		// A year's return is on no month's list, and a month the GSTIN has no terms for is read month by month.
		expect(ask({ returnType: 'GSTR-9', month: '2026-03', terms: [{ from: '2025-07-01' }] })).toBeNull();
		expect(ask({ termsOn: () => null, terms: [] })).toBeNull();
	});

	it('never for a month, a quarter or a year that ended before the GSTIN was registered', () => {
		const changed = [{ from: '2027-04-01' }, { from: '2026-10-15' }];
		const since = 'gst_period_before_registration:2026-10';
		expect(ask({ month: '2026-09', terms: changed })).toBe(since);
		expect(ask({ returnType: 'PMT-06', month: '2026-08', terms: changed })).toBe(since);
		expect(ask({ returnType: 'GSTR-9', month: '2026-03', terms: changed })).toBe(since);
		// Registered on the 15th, it files for that whole month.
		expect(ask({ month: '2026-10', booksStartMonth: null, terms: changed })).toBeNull();
	});
});
