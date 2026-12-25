import { describe, expect, it } from 'vitest';

import { filingHeldBy, filingMonthOf, markFiledProblem } from '../src/ledger/gst-filing-order';

/** Marking a GST return filed, and taking the mark back: the latest first (audit 2 C-18). */

const regular = (scheme: 'monthly' | 'qrmp') => () => ({ kind: 'regular' as const, scheme });
const filing = (returnType: string, month: string) => ({ returnType, month, months: [month] });

describe('marking a period filed', () => {
	const july = {
		returnType: 'GSTR-3B',
		month: '2026-07',
		filedOn: '2026-08-20',
		today: '2026-08-20',
		booksStartMonth: '2026-07',
		termsOn: regular('monthly'),
		filings: [],
	};

	it('is right once the month is over, on a day between its end and today', () => {
		expect(markFiledProblem(july)).toBeNull();
		expect(markFiledProblem({ ...july, filedOn: '2026-08-01' })).toBeNull();
		expect(markFiledProblem({ ...july, filedOn: '2026-07-31' })).toBe('gst_filed_before_period_end');
		expect(markFiledProblem({ ...july, filedOn: '2026-08-21' })).toBe('gst_filed_in_future');
		expect(markFiledProblem({ ...july, filedOn: '2026-07-31', today: '2026-07-31' })).toBe(
			'gst_period_not_over:2026-07',
		);
	});

	it('is not for a return the GSTIN does not file, a yearly one apart', () => {
		expect(markFiledProblem({ ...july, returnType: 'CMP-08' })).toBe('gst_return_not_for_this_gstin');
		expect(
			markFiledProblem({
				...july,
				returnType: 'GSTR-9',
				month: '2027-03',
				filedOn: '2027-12-01',
				today: '2027-12-01',
			}),
		).toBeNull();
		expect(
			markFiledProblem({
				...july,
				returnType: 'GSTR-4',
				month: '2027-03',
				filedOn: '2027-06-01',
				today: '2027-06-01',
			}),
		).toBeNull();
		// Not registered yet in that month: nothing says the return is not its own.
		expect(markFiledProblem({ ...july, termsOn: () => null })).toBeNull();
	});

	it('files a quarterly return under its quarter’s last month', () => {
		const quarter = { ...july, termsOn: regular('qrmp'), filedOn: '2026-10-20', today: '2026-10-20' };
		expect(filingMonthOf('GSTR-3B', '2026-07', 'qrmp')).toBe('2026-09');
		expect(filingMonthOf('GSTR-3B', '2026-07', 'monthly')).toBe('2026-07');
		expect(markFiledProblem(quarter)).toBe('gst_filing_quarter_month:2026-09');
		expect(markFiledProblem({ ...quarter, month: '2026-09' })).toBeNull();
	});

	it('takes a PMT-06 paid while its month runs, never before it', () => {
		const paid = { ...july, returnType: 'PMT-06', termsOn: regular('qrmp') };
		expect(markFiledProblem({ ...paid, filedOn: '2026-07-25' })).toBeNull();
		expect(markFiledProblem({ ...paid, filedOn: '2026-06-30' })).toBe('gst_filed_before_period_end');
	});

	it('names the earlier period that comes first', () => {
		expect(markFiledProblem({ ...july, booksStartMonth: '2026-06' })).toBe('gst_earlier_period_unfiled:2026-06');
		expect(
			markFiledProblem({ ...july, booksStartMonth: '2026-06', filings: [filing('GSTR-3B', '2026-06')] }),
		).toBeNull();
	});
});

describe('taking a filing back', () => {
	it('is held by a later period of the same return', () => {
		const filings = ['2026-06', '2026-07', '2026-08'].map((month) => filing('GSTR-3B', month));
		expect(filingHeldBy({ returnType: 'GSTR-3B', month: '2026-06' }, filings)).toEqual({
			returnType: 'GSTR-3B',
			month: '2026-08',
		});
		expect(filingHeldBy({ returnType: 'GSTR-3B', month: '2026-08' }, filings)).toBeNull();
	});

	it('is held by a return worked out from it, the last made first', () => {
		const filings = [filing('GSTR-1', '2027-03'), filing('GSTR-3B', '2027-03'), filing('GSTR-9', '2027-03')];
		expect(filingHeldBy({ returnType: 'GSTR-1', month: '2027-03' }, filings)?.returnType).toBe('GSTR-9');
		expect(filingHeldBy({ returnType: 'GSTR-1', month: '2027-03' }, filings.slice(0, 2))?.returnType).toBe(
			'GSTR-3B',
		);
		expect(filingHeldBy({ returnType: 'GSTR-9', month: '2027-03' }, filings)).toBeNull();
	});
});
