import { describe, expect, it } from 'vitest';

import { earlierUnfiledPeriod } from '../src/ledger/gst-filing-order';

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
