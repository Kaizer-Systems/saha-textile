import type { TaxRuleEntry } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	financialYearMonths,
	starterTemplates,
	TDS_DUE_DATES,
	TDS_DUE_RULE_SET,
	tdsDueOn,
	tdsReturnPeriod,
	tdsReturnPeriods,
} from '../src';

/**
 * Owner lock (12 Dec 2026): no law value in code. The TDS payment day, the quarterly TDS return day and rule 114A's TAN
 * window are dated entries of RS-TDS-DUE, read for the period they are for.
 */

const DUE = TDS_DUE_DATES.entries;
const rule = (key: string, due: Partial<NonNullable<TaxRuleEntry['due']>>, from: string, to: string | null = null) =>
	({
		key,
		name: key,
		code: '',
		ratePercent: 0,
		expenseRole: null,
		kinds: null,
		from,
		to,
		source: 'test',
		caReview: 'pending',
		limitINR: null,
		limitPer: null,
		due: { returnType: 'TDS-PAYMENT', scheme: null, day: 7, monthsAfter: 1, states: [], period: null, ...due },
	}) as TaxRuleEntry;

describe('the TDS due-date rules as shipped (RS-TDS-DUE v1)', () => {
	it('is a library rule set with the 1961 Rules’ entries to 31 March 2026 and the 2025 Act’s from 1 April 2026', () => {
		const template = starterTemplates('2026-12-12T00:00:00.000Z').find((t) => t.code === TDS_DUE_RULE_SET);
		expect(template?.versions.map((v) => v.version)).toEqual([1]);
		expect(DUE.filter((e) => e.to === '2026-03-31').map((e) => e.key)).toEqual([
			'tds_payment_1961',
			'tds_payment_march_1961',
			'tds_return_1961',
			'tds_return_q4_1961',
			'tan_apply_1961',
		]);
		expect(DUE.filter((e) => e.from === '2026-04-01' && e.to === null)).toHaveLength(5);
		expect(DUE.every((e) => e.source.length > 0 && e.caReview === 'pending')).toBe(true);
	});

	it('pays a month’s TDS by the 7th of the next month, March’s by 30 April, under both Acts', () => {
		expect(
			['2025-11', '2025-12', '2026-03', '2026-04', '2027-03'].map((m) => tdsDueOn(DUE, 'TDS-PAYMENT', m)),
		).toEqual(['2025-12-07', '2026-01-07', '2026-04-30', '2026-05-07', '2027-04-30']);
	});

	it('files a quarter’s return by the end of the month after it, January–March’s by 31 May', () => {
		expect(['2026-06', '2026-09', '2026-12', '2027-03'].map((m) => tdsDueOn(DUE, 'TDS-RETURN', m))).toEqual([
			'2026-07-31',
			'2026-10-31',
			'2027-01-31',
			'2027-05-31',
		]);
	});

	it('gives a month from the end of the month tax was first deducted to apply for a TAN (rule 114A)', () => {
		expect(
			['2025-07', '2025-11', '2025-12', '2027-01', '2028-01'].map((m) => tdsDueOn(DUE, 'TAN-APPLY', m)),
		).toEqual(['2025-08-31', '2025-12-30', '2026-01-31', '2027-02-28', '2028-02-29']);
	});
});

describe('reading a dated rule', () => {
	// A change in the law: from April 2027 a month's TDS falls due on the 10th; the 7th stays for the months before.
	const CHANGED = [
		rule('pay_7', { day: 7 }, '2010-04-01', '2027-03-31'),
		rule('pay_10', { day: 10 }, '2027-04-01'),
		rule('pay_march', { day: 30, months: [3] }, '2010-04-01'),
	];

	it('follows the entry in force for each period: before the change the old day, after it the new', () => {
		expect(['2027-02', '2027-03', '2027-04', '2027-05'].map((m) => tdsDueOn(CHANGED, 'TDS-PAYMENT', m))).toEqual([
			'2027-03-07',
			'2027-04-30',
			'2027-05-10',
			'2027-06-10',
		]);
	});

	it('takes a one-off extension for its period first, and nothing where no rule is in force', () => {
		const extended = [...CHANGED, rule('ext', { day: 15, period: '2027-05' }, '2027-06-01')];
		expect([tdsDueOn(extended, 'TDS-PAYMENT', '2027-05'), tdsDueOn(extended, 'TDS-PAYMENT', '2027-06')]).toEqual([
			'2027-06-15',
			'2027-07-10',
		]);
		// Two extensions for one period: the later one stands.
		const twice = [...extended, rule('ext_again', { day: 20, period: '2027-05' }, '2027-06-10')];
		expect(tdsDueOn(twice, 'TDS-PAYMENT', '2027-05')).toBe('2027-06-20');
		expect(tdsDueOn(CHANGED, 'TDS-PAYMENT', '2009-05')).toBeNull();
		expect(tdsDueOn(CHANGED, 'TAN-APPLY', '2027-05')).toBeNull();
		expect(tdsDueOn([{ ...CHANGED[0], due: null } as TaxRuleEntry], 'TDS-PAYMENT', '2027-01')).toBeNull();
	});
});

describe('the TDS return periods (owner lock: no quarters in code)', () => {
	it('groups a financial year into the quarters the return rules close on, under both Acts', () => {
		expect(financialYearMonths('2025-26')).toEqual([
			'2025-04',
			'2025-05',
			'2025-06',
			'2025-07',
			'2025-08',
			'2025-09',
			'2025-10',
			'2025-11',
			'2025-12',
			'2026-01',
			'2026-02',
			'2026-03',
		]);
		for (const year of ['2025-26', '2026-27'])
			expect(
				(tdsReturnPeriods(DUE, financialYearMonths(year)) ?? []).map((p) => [p.from, p.to, p.months.length]),
			).toEqual([
				[`${year.slice(0, 4)}-04`, `${year.slice(0, 4)}-06`, 3],
				[`${year.slice(0, 4)}-07`, `${year.slice(0, 4)}-09`, 3],
				[`${year.slice(0, 4)}-10`, `${year.slice(0, 4)}-12`, 3],
				[`${Number(year.slice(0, 4)) + 1}-01`, `${Number(year.slice(0, 4)) + 1}-03`, 3],
			]);
		expect(tdsReturnPeriod(DUE, '2027-02')).toEqual({ from: '2027-01', to: '2027-03' });
		expect(tdsReturnPeriod(DUE, '2026-12')).toEqual({ from: '2026-10', to: '2026-12' });
	});

	it('follows a changed rule: half-yearly returns from April 2028, a monthly one where a rule names no month', () => {
		const half = [
			...DUE.map((e) => (e.due?.returnType === 'TDS-RETURN' && e.to === null ? { ...e, to: '2028-03-31' } : e)),
			rule('half_yearly', { returnType: 'TDS-RETURN', day: 31, monthsAfter: 1, months: [9, 3] }, '2028-04-01'),
		];
		expect(tdsReturnPeriod(half, '2028-01')).toEqual({ from: '2028-01', to: '2028-03' });
		expect(tdsReturnPeriod(half, '2028-05')).toEqual({ from: '2028-04', to: '2028-09' });
		expect(tdsReturnPeriod(half, '2028-11')).toEqual({ from: '2028-10', to: '2029-03' });
		// One return a year, closing in March: the period is the twelve months to March.
		const yearly = [
			rule('yearly', { returnType: 'TDS-RETURN', day: 31, monthsAfter: 2, months: [3] }, '2029-04-01'),
		];
		expect(tdsReturnPeriod(yearly, '2029-07')).toEqual({ from: '2029-04', to: '2030-03' });
		const monthly = [rule('monthly', { returnType: 'TDS-RETURN', day: 15, monthsAfter: 1 }, '2030-04-01')];
		expect(tdsReturnPeriod(monthly, '2030-07')).toEqual({ from: '2030-07', to: '2030-07' });
		// A one-off extension is not a period of its own.
		const extension = rule('ext', { returnType: 'TDS-RETURN', day: 15, period: '2030-07' }, '2030-08-01');
		expect(tdsReturnPeriod([...monthly, extension], '2030-08')).toEqual({ from: '2030-08', to: '2030-08' });
	});

	it('is nothing where no return rule is in force', () => {
		expect(tdsReturnPeriod(DUE, '2009-05')).toBeNull();
		expect(tdsReturnPeriods(DUE, ['2009-12', '2010-04'])).toBeNull();
		expect(tdsReturnPeriods([], [])).toEqual([]);
	});
});
