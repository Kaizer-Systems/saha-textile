import type { DocumentNumberingSettings, OrderNumberFormat, SeriesFormat } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	COMPANY_NUMBER_SCOPE,
	HANDED_SERIES,
	MONEY_PAPERS,
	handedCounters,
	moneyMovedDay,
	moneyPaper,
	numberingExamples,
	openingNumberProblem,
	orderFormatProblems,
	orderMoneyNature,
	orderYearOf,
	paperDay,
	parseSeriesNumber,
	seriesFormatProblems,
	seriesScope,
	seriesScopeKind,
	seriesYearOf,
	yearNamedBy,
	seriesYearsOpen,
	type NumberingYears,
} from '../src/orders/numbering';
import { LAW_YEARS } from '../src/templates/law-packs';

/** Which paper, which scope and which year a number is taken in (numbering review, 23 Dec 2026; chunk N4). */

/** GST years from April, books years from January: the two can name one day differently. */
const years: NumberingYears = {
	gstYears: LAW_YEARS.entries,
	booksStartMonth: 1,
};
const format: SeriesFormat = { prefix: 'JV', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' };
const randomOrder = { kind: 'yearMonthRandom', prefix: 'ST', separator: '-', randomDigits: 6 } as OrderNumberFormat;
const settings = {
	order: randomOrder,
	parcel: { letter: 'P', separator: '/' },
	return: { letter: 'R', separator: '/' },
	paymentRequest: { letter: 'Q', separator: '/' },
	series: { taxInvoice: { ...format, prefix: 'TI' }, journal: format },
	lockedTypes: [],
} as unknown as DocumentNumberingSettings;

describe('a paper’s day', () => {
	it('is its own, or the day it is issued for a money paper, which then says when the money moved', () => {
		expect(paperDay('taxInvoice', '2026-11-02', '2026-11-05')).toBe('2026-11-02');
		expect(moneyMovedDay('taxInvoice', '2026-11-02', '2026-11-05')).toBeNull();
		expect(paperDay('receipt', '2026-11-02', '2026-11-05')).toBe('2026-11-05');
		expect(moneyMovedDay('receipt', '2026-11-02', '2026-11-05')).toBe('2026-11-02');
		expect(moneyMovedDay('receipt', '2026-11-05', '2026-11-05')).toBeNull();
	});
});

describe('the counters of the papers that go out of the house', () => {
	const series = Object.fromEntries(
		HANDED_SERIES.map((type) => [type, format]),
	) as DocumentNumberingSettings['series'];
	const named = (of: string, registrations: string[] = [], formats = series) =>
		handedCounters(formats, registrations, '2026-11-20', { ...years, booksStartMonth: 4 })
			.filter((key) => key.series === of)
			.map(({ scope, year }) => `${scope} ${year}`);

	it('are the company’s and each registration’s, of this year and the one before', () => {
		expect(named('taxInvoice', ['gst_wb', 'gst_br'])).toEqual([
			'company 2026-27',
			'company 2025-26',
			'gst_wb 2026-27',
			'gst_wb 2025-26',
			'gst_br 2026-27',
			'gst_br 2025-26',
		]);
		expect(named('payslip', ['gst_wb'])).toEqual(['company 2026-27', 'company 2025-26']);
		expect(named('purchaseOrder')).toEqual([]);
		for (const type of HANDED_SERIES) expect(named(type)).toHaveLength(2);
	});

	it('are one for ever where a series never restarts, and none for a year GST has no rule for', () => {
		const never = { ...series, moneyReceipt: { ...series.moneyReceipt, reset: 'never' as const } };
		expect(new Set(named('moneyReceipt', [], never))).toEqual(new Set(['company all']));
		const none = handedCounters(series, [], '2026-11-20', { gstYears: [], booksStartMonth: 4 });
		expect(none.map((key) => key.series)).not.toContain('taxInvoice');
		expect(none.map((key) => key.series)).toContain('moneyReceipt');
	});
});

describe('the scope of a series', () => {
	it('is each GST registration’s own for a GST paper, and the company’s for every other', () => {
		expect(seriesScopeKind('taxInvoice')).toBe('gstRegistration');
		expect(seriesScopeKind('journal')).toBe('company');
		expect(seriesScope('taxInvoice', 'gst_wb')).toBe('gst_wb');
		expect(seriesScope('taxInvoice', null)).toBe(COMPANY_NUMBER_SCOPE);
		expect(seriesScope('journal', 'gst_wb')).toBe(COMPANY_NUMBER_SCOPE);
	});

	it('writes money on an order as an advance before its invoice, and against the invoice after', () => {
		expect(orderMoneyNature(false)).toBe('orderAdvance');
		expect(orderMoneyNature(true)).toBe('orderInvoiced');
		expect(moneyPaper('orderAdvance')).toBe('receipt');
		expect(moneyPaper('orderInvoiced')).toBe('moneyReceipt');
		// A voucher GST asks for is counted by registration; a plain paper for the money by the company.
		expect(new Map(Object.values(MONEY_PAPERS).map((paper) => [paper, seriesScopeKind(paper)]))).toEqual(
			new Map([
				['receipt', 'gstRegistration'],
				['paymentVoucher', 'gstRegistration'],
				['moneyReceipt', 'company'],
				['supplierPayment', 'company'],
			]),
		);
	});
});

describe('the year a number is taken in', () => {
	it('is GST’s for a GST paper and the books’ for the rest and for orders', () => {
		expect(seriesYearOf('taxInvoice', '2027-02-10', years)).toBe('2026-27');
		expect(seriesYearOf('journal', '2027-02-10', years)).toBe(orderYearOf('2027-02-10', years));
		expect(orderYearOf('2027-02-10', years)).not.toBe('2026-27');
	});

	it('is none for a GST paper dated before GST, so no year is guessed', () => {
		expect(seriesYearOf('taxInvoice', '2017-06-30', years)).toBeNull();
	});

	it('offers last year, this year and next year, without a year GST does not know, or one count for all', () => {
		expect(seriesYearsOpen('taxInvoice', { reset: 'fy' }, '2026-11-05', years)).toEqual([
			'2025-26',
			'2026-27',
			'2027-28',
		]);
		expect(seriesYearsOpen('taxInvoice', { reset: 'fy' }, '2017-11-05', years)).toEqual(['2017-18', '2018-19']);
		expect(seriesYearsOpen('journal', { reset: 'never' }, '2026-11-05', years)).toEqual(['all']);
	});

	it('is read back in full from the two digits a number carries', () => {
		expect(yearNamedBy('26-27', '2026-11-05')).toBe('2026-27');
	});
});

describe('reading a number', () => {
	it.each([
		['TI/26-27/000012', { prefix: 'TI', year: '26-27', count: 12 }],
		['JV/26/000001', { prefix: 'JV', year: '26', count: 1 }],
		['JV-000007', { prefix: 'JV', year: null, count: 7 }],
		['TI-26-27-000012', { prefix: 'TI', year: '26-27', count: 12 }],
	])('reads %s', (number, parts) => expect(parseSeriesNumber(number)).toEqual(parts));

	it.each(['', 'TI', '000012', 'ti/26-27/000012', 'TOOLONG/1', 'TI/26-27/12A', 'TI/2026/000012', 'TI/26-27/000000'])(
		'reads nothing in "%s"',
		(number) => expect(parseSeriesNumber(number)).toBeNull(),
	);
});

describe('what may be set in Settings', () => {
	it('names a count that restarts each year without the year in it, unless the series is locked', () => {
		const yearless: SeriesFormat = { ...format, includeFinancialYear: false, reset: 'fy' };
		expect(seriesFormatProblems('journal', yearless, settings, null)).toEqual(['repeats_each_year']);
		expect(seriesFormatProblems('journal', yearless, { ...settings, lockedTypes: ['journal'] }, yearless)).toEqual(
			[],
		);
	});

	it('starts a running order number above every number printed before', () => {
		const running = {
			kind: 'runningNumber',
			prefix: 'ST',
			separator: '-',
			digits: 6,
			start: 1_001,
		} as OrderNumberFormat;
		expect(orderFormatProblems(running, 1, null)).toEqual([]);
		expect(orderFormatProblems(running, 1, 1_000)).toEqual([]);
		expect(orderFormatProblems(running, 1, 1_001)).toEqual(['order_start_below_issued']);
		expect(orderFormatProblems(randomOrder, 1, 5_000)).toEqual([]);
	});

	const facts = {
		type: 'taxInvoice' as const,
		format,
		gstRegistrationId: 'gst_wb',
		registrationKnown: true,
		year: '2026-27',
		yearsOpen: ['2025-26', '2026-27', '2027-28'],
		lastNumber: 120,
	};

	it('sets an opening number for one of the company’s registrations, a year in reach and a count that fits', () => {
		expect(openingNumberProblem(facts)).toBeNull();
		expect(openingNumberProblem({ ...facts, gstRegistrationId: null })).toBe('registration_required');
		expect(openingNumberProblem({ ...facts, registrationKnown: false })).toBe('registration_unknown');
		expect(openingNumberProblem({ ...facts, year: '2024-25' })).toBe('opening_year_unknown');
		expect(openingNumberProblem({ ...facts, lastNumber: 10 ** format.digits - 1 })).toBe('opening_number_too_long');
		expect(openingNumberProblem({ ...facts, lastNumber: 10 ** format.digits - 2 })).toBeNull();
	});

	it('names no registration for a series the company counts as a whole', () => {
		expect(openingNumberProblem({ ...facts, type: 'journal' })).toBe('registration_not_used');
		expect(openingNumberProblem({ ...facts, type: 'journal', gstRegistrationId: null })).toBeNull();
	});

	it('shows each row’s example in the year of its own kind of paper', () => {
		const each = numberingExamples(settings, (type) => (type === 'journal' ? '2026' : '2026-27'));
		expect(each['journal']).toContain('26/');
		expect(each['taxInvoice']).toContain('26-27/');
		const one = numberingExamples(settings, '2026-27');
		expect([one['taxInvoice'], one['journal']]).toEqual(['TI/26-27/000001', 'JV/26-27/000001']);
	});
});
