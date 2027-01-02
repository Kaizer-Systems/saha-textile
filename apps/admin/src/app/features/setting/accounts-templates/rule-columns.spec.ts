import { TestBed } from '@angular/core/testing';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { afterEach, describe, expect, it } from 'vitest';

import { speak } from '@core/accounts/cash-short.testing';
import { setDateLanguage } from '@core/i18n/date-language';
import { translateCount } from '@shared/pipes/language.pipes';

import { bandWords, columnsOf, limitWords, statesWords, valueWords, whoNotes, whoWords } from './rule-columns';

import type { RuleWords } from './rule-columns';
import type { TaxRuleEntry } from '@saha-textile/contracts';

/** SA-05: a tax rule set's columns follow what it lists, and each value reads in its own unit, in the admin's own words. */

const entry = (over: Partial<TaxRuleEntry> = {}): TaxRuleEntry => ({
	key: 'rule',
	name: 'A rule',
	code: '',
	ratePercent: 0,
	expenseRole: null,
	kinds: null,
	from: '2017-07-01',
	to: null,
	source: '',
	caReview: 'pending',
	limitINR: null,
	limitPer: null,
	due: null,
	...over,
});

function words(lang: 'en' | 'bn' = 'en'): RuleWords {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [TranslocoTestingModule.forRoot({ langs: { en: {}, bn: {} } })],
	});
	speak(lang);
	const transloco = TestBed.inject(TranslocoService);
	return {
		say: (key, params) => transloco.translate(key, params ?? {}),
		count: (key, count) => translateCount(transloco, key, count),
	};
}

afterEach(() => setDateLanguage('en'));

describe('the columns of a rule set’s table', () => {
	it('follow its list', () => {
		expect(columnsOf('lawValues')).toEqual(['name', 'value', 'force', 'tested', 'states', 'source']);
		expect(columnsOf('hsnRates')).toEqual(['name', 'code', 'rate', 'band', 'force', 'tested', 'source']);
		expect(columnsOf('documentFields')).toEqual(['name', 'documents', 'line', 'printed', 'force', 'source']);
		expect(columnsOf('tds')).toContain('who');
		expect(columnsOf('reverseCharge')).toContain('roles');
	});

	it('are the name, the dates and the source for a list the page does not know', () => {
		expect(columnsOf('something_new')).toEqual(['name', 'force', 'source']);
	});
});

describe('a law value in its own unit', () => {
	const due = { returnType: 'GSTR-3B', scheme: null, day: 30, monthsAfter: 8, states: [], period: null } as const;
	const value = (over: Partial<TaxRuleEntry>, lang: 'en' | 'bn' = 'en') => valueWords(entry(over), words(lang));

	it('a due day, or days after the period', () => {
		expect(value({ due: { ...due, states: [] } })).toBe('Day 30, 8 month(s) after · GSTR-3B');
		expect(value({ due: { ...due, states: [], daysAfter: 30 } })).toBe('Within 30 days from the end of the period');
	});

	it('days, months, years and other counts, one and many', () => {
		expect([value({ days: 180 }), value({ days: 1 })]).toEqual(['180 days', '1 day']);
		const count = (amount: number, unit: NonNullable<TaxRuleEntry['count']>['unit']) =>
			value({ count: { value: amount, unit } });
		expect(count(72, 'months')).toBe('72 months');
		expect(count(1, 'years')).toBe('1 year');
		expect(count(2, 'working_days')).toBe('2 working days');
		expect(count(200, 'km_per_day')).toBe('200 km a day');
		expect(count(1, 'return_periods')).toBe('1 return period');
		expect(count(30, 'days_before_year_start')).toBe('30 days before the year starts');
		expect(value({ days: 180 }, 'bn')).toBe('180 দিন');
	});

	it('the month a year starts in, a window around its end, and a row of a return’s table', () => {
		expect(value({ month: 4 })).toBe('The year starts in April');
		expect(value({ month: 4 }, 'bn')).toBe('বছর শুরু এপ্রিল মাসে');
		expect(value({ window: { fromDayOfLastMonth: 25, daysAfterYearEnd: 7 } })).toBe(
			'From day 25 of the year’s last month to 7 days after the year ends',
		);
		expect(value({ tableRow: 1, code: 'taxInvoice' })).toBe('Row 1 · taxInvoice');
	});

	it('a rate, nought included, and a rate with the amount it holds up to', () => {
		expect(value({ ratePercent: 12, code: '12' })).toBe('12%');
		expect(value({ ratePercent: 0, code: '0' })).toBe('0%');
		expect(value({ ratePercent: 90, limitINR: 300_000, limitPer: 'year' })).toBe('90% · ₹3,00,000 a year');
	});

	it('an amount, an HSN, another code as it is written, or a dash for what only holds from a day', () => {
		expect(value({ limitINR: 250_000 })).toBe('₹2,50,000');
		expect(value({ code: '2709' })).toBe('HSN 2709');
		expect(value({ code: 'micro' })).toBe('micro');
		expect(value({ code: '1023', challan: { companyPan: null } })).toBe('1023');
		expect(value({})).toBe('—');
	});
});

describe('the other cells', () => {
	it('a limit with what it counts', () => {
		const w = words();
		expect(limitWords({ limitINR: 30_000, limitPer: 'payment' }, w)).toBe('₹30,000 a payment');
		expect(limitWords({ limitINR: 2_500_000, limitPer: null }, w)).toBe('₹25,00,000');
		expect(limitWords({ limitINR: null, limitPer: null }, w)).toBe('—');
	});

	it('the States a value is for: its own, its due date’s, or every State', () => {
		const w = words();
		const due = { returnType: 'GSTR-3B', scheme: null, day: 22, monthsAfter: 1, period: null } as const;
		expect(statesWords(entry({ states: ['05', '12'] }), w)).toBe('05, 12');
		expect(statesWords(entry({ states: [], due: { ...due, states: ['27'] } }), w)).toBe('27');
		expect(statesWords(entry({ due: { ...due, states: [] } }), w)).toBe('Every State');
		expect(statesWords(entry(), w)).toBe('Every State');
	});

	it('the price a rate holds for', () => {
		const w = words();
		const band = (aboveINR: number | null, upToINR: number | null) =>
			bandWords(entry({ hsnRate: { aboveINR, upToINR, priceBasis: 'tax_included_unit_price' } }), w);
		expect(band(null, 2_500)).toBe('up to ₹2,500 a piece, tax included');
		expect(band(2_500, null)).toBe('above ₹2,500 a piece, tax included');
		expect(band(1_000, 2_500)).toBe('above ₹1,000 and up to ₹2,500 a piece, tax included');
		expect([band(null, null), bandWords(entry(), w)]).toEqual(['Any price', 'Any price']);
	});

	it('who deducts, when, and what else the section says', () => {
		const w = words();
		const terms = {
			effect: 'deduct',
			deductors: ['firm', 'company'],
			test: { test: 'always' },
			onExcess: false,
			noPanRatePercent: null,
			form: '26Q',
			tanNeeded: true,
			deductAt: 'payment_or_credit',
		} as const;
		const plain = entry({ tds: { ...terms, deductors: ['firm', 'company'] } });
		expect([whoWords(plain, w), whoNotes(plain, w)]).toEqual(['Firms and LLPs, Companies: always', []]);
		const limits = ['tds_deductor_turnover_business'];
		const own = entry({
			tds: {
				...terms,
				deductors: ['individual_huf'],
				test: { test: 'prev_year_turnover_above', limits },
				onExcess: true,
				noPanRatePercent: 5,
				deductAt: 'year_or_tenancy_end',
			},
		});
		expect(whoWords(own, w)).toBe('Individuals and HUFs: above last year’s turnover limits');
		expect(whoNotes(own, w)).toEqual([
			'once a year, or when the tenancy ends',
			'on the part above the limit',
			'5% without a PAN',
		]);
		// An entry written before the terms were kept: deducted by every class, always.
		expect([whoWords(entry(), w), whoNotes(entry(), w)]).toEqual(['All: always', []]);
	});
});
