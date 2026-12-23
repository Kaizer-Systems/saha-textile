import type { TaxRuleEntry } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	annualFiledOn,
	billClaimEndsOn,
	claimPeriodOf,
	claimableIn,
	creditNoteDeadline,
	gstLimitINR,
	gstPercent,
	gstRatesOn,
	itcClaimDeadline,
	itcClaimEndsOn,
	lastClaimPeriod,
	nonGstOn,
	oldestOpenYearStart,
	rateNotInForce,
	rateNotInForceWords,
	schemeOn,
	unpaidLimitDay,
} from '../src/gst/gst-law';
import { GST_LAW, LAW_YEARS } from '../src/templates/law-packs';

/**
 * GST's law values read from dated rule data (owner lock 12 Dec 2026): each by the date the law tests, every boundary
 * followed by the entry in force on each side of it, and nothing known when no entry is in force.
 */

/** RS-GST's entries with RS-YEARS' (the GST financial year), as the API reads them. */
const LAW = [...GST_LAW.entries, ...LAW_YEARS.entries];
const entry = (over: Partial<TaxRuleEntry> & Pick<TaxRuleEntry, 'key' | 'from'>): TaxRuleEntry => ({
	name: over.key,
	code: '',
	ratePercent: 0,
	expenseRole: null,
	kinds: null,
	to: null,
	source: 'test',
	caReview: 'pending',
	limitINR: null,
	limitPer: null,
	due: null,
	days: null,
	window: null,
	tds: null,
	field: null,
	hsnRate: null,
	...over,
});

describe('the s.16(4) time limit, by the supplier’s invoice date', () => {
	it('is the due date of September’s return for bills to March 2021, and 30 November after the year from April 2021', () => {
		expect(itcClaimDeadline('2021-03-31', LAW)).toBe('2021-10-20');
		expect(itcClaimDeadline('2021-04-01', LAW)).toBe('2022-11-30');
		expect(itcClaimDeadline('2026-04-01', LAW)).toBe('2027-11-30');
		expect(itcClaimDeadline('2027-03-31', LAW)).toBe('2027-11-30');
		// Before GST, or with no entry at all: no limit is known.
		expect(itcClaimDeadline('2017-06-30', LAW)).toBeNull();
		expect(itcClaimDeadline('2026-04-01', [])).toBeNull();
	});

	it('ends on the annual return’s filing day when that is earlier', () => {
		expect(itcClaimEndsOn('2026-05-10', LAW, '2027-10-15')).toBe('2027-10-15');
		expect(itcClaimEndsOn('2026-05-10', LAW, '2027-12-20')).toBe('2027-11-30');
		expect(itcClaimEndsOn('2026-05-10', LAW)).toBe('2027-11-30');
		expect(itcClaimEndsOn('2026-05-10', [], '2027-10-15')).toBeNull();
	});
});

describe('a GSTIN’s scheme and its annual returns', () => {
	const terms = (from: string, scheme: 'monthly' | 'qrmp') => ({ from, scheme }) as never;

	it('files quarterly only in months its terms say QRMP', () => {
		const switched = { terms: [terms('2026-10-01', 'qrmp'), terms('2026-04-01', 'monthly')] };
		expect(schemeOn(switched, '2026-09')).toBe('monthly');
		expect(schemeOn(switched, '2026-10')).toBe('qrmp');
		expect(schemeOn(switched, '2026-03')).toBe('monthly');
		expect(schemeOn(null, '2026-10')).toBe('monthly');
	});

	it('reads the GSTIN’s own GSTR-9 by its year, and ends a bill’s credit on it when that came first', () => {
		const filings = [
			{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-9', month: '2027-03', filedOn: '2027-10-15' },
			{ gstRegistrationId: 'reg_tr', returnType: 'GSTR-9', month: '2027-03', filedOn: '2027-09-01' },
			{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-3B', month: '2027-03', filedOn: '2027-04-20' },
			// A month no GST year covers is left out.
			{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-9', month: '2016-03', filedOn: '2016-10-01' },
		];
		const annual = annualFiledOn(filings, 'reg_wb', LAW);
		expect([...annual]).toEqual([['2026-27', '2027-10-15']]);
		expect(billClaimEndsOn('2026-08-05', LAW, annual)).toBe('2027-10-15');
		expect(billClaimEndsOn('2027-08-05', LAW, annual)).toBe('2028-11-30');
	});
});

describe('the last return that can claim a bill (audit 2 C-07)', () => {
	it('names a month’s claim period: the month, or under QRMP its quarter’s last month', () => {
		expect(claimPeriodOf('2027-10', 'monthly')).toBe('2027-10');
		expect(['2027-07', '2027-08', '2027-09'].map((m) => claimPeriodOf(m, 'qrmp'))).toEqual([
			'2027-09',
			'2027-09',
			'2027-09',
		]);
	});

	it('is the last period over before the day credit ends: October monthly, July–September quarterly', () => {
		expect(lastClaimPeriod('2027-11-30', 'monthly')).toBe('2027-10');
		expect(lastClaimPeriod('2027-11-30', 'qrmp')).toBe('2027-09');
		// An annual return filed on 31 October: October is not over, so September; a quarter ending in September.
		expect(lastClaimPeriod('2027-10-31', 'monthly')).toBe('2027-09');
		expect(lastClaimPeriod('2027-10-01', 'qrmp')).toBe('2027-09');
		expect(lastClaimPeriod('2027-07-15', 'qrmp')).toBe('2027-06');
	});

	it('lets a month’s return claim a bill up to that period, and any month when no limit is known', () => {
		expect(claimableIn('2027-10', 'monthly', '2027-11-30')).toBe(true);
		expect(claimableIn('2027-11', 'monthly', '2027-11-30')).toBe(false);
		expect(claimableIn('2027-09', 'qrmp', '2027-11-30')).toBe(true);
		expect(claimableIn('2027-10', 'qrmp', '2027-11-30')).toBe(false);
		expect(claimableIn('2030-01', 'monthly', null)).toBe(true);
	});
});

describe('how far back bills may still be claimed', () => {
	it('reaches back to every year whose s.16(4) day is not past', () => {
		// On 15 November 2027, 2026-27's bills are claimable to 30 November 2027; 2025-26's ended in 2026.
		expect(oldestOpenYearStart('2027-11-15', LAW)).toBe('2026-04-01');
		expect(oldestOpenYearStart('2027-12-01', LAW)).toBe('2027-04-01');
		expect(oldestOpenYearStart('2027-04-10', LAW)).toBe('2026-04-01');
		// With no s.16(4) entry, only the day's own year; with no GST year either, only the day.
		expect(oldestOpenYearStart('2027-04-10', LAW_YEARS.entries)).toBe('2027-04-01');
		expect(oldestOpenYearStart('2027-04-10', [])).toBe('2027-04-10');
		// GST's first year has no year before it.
		expect(oldestOpenYearStart('2017-08-01', LAW)).toBe('2017-04-01');
	});
});

describe('the s.34(2) credit-note limit, by the original invoice’s financial year', () => {
	it('is September after the year to March 2021 and 30 November from April 2021, or the annual return if earlier', () => {
		expect(creditNoteDeadline('2021-02-10', LAW)).toBe('2021-09-30');
		expect(creditNoteDeadline('2026-11-18', LAW)).toBe('2027-11-30');
		expect(creditNoteDeadline('2027-02-10', LAW)).toBe('2027-11-30');
		expect(creditNoteDeadline('2027-04-01', LAW)).toBe('2028-11-30');
		expect(creditNoteDeadline('2027-04-01', LAW, '2028-09-01')).toBe('2028-09-01');
		expect(creditNoteDeadline('2027-04-01', [])).toBeNull();
	});
});

describe('rule 37’s unpaid limit, by the bill’s date', () => {
	it('counts the entry’s days from the bill’s date, and follows a changed number of days from its own date', () => {
		expect(unpaidLimitDay('2025-12-12', LAW)).toBe('2026-06-10');
		expect(unpaidLimitDay('2017-06-30', LAW)).toBeNull();
		const changed = [
			entry({ key: 'itc_unpaid_days', from: '2017-07-01', to: '2026-12-31', days: 180 }),
			entry({ key: 'itc_unpaid_days', from: '2027-01-01', days: 90 }),
		];
		expect(unpaidLimitDay('2026-12-31', changed)).toBe('2027-06-29');
		expect(unpaidLimitDay('2027-01-01', changed)).toBe('2027-04-01');
	});
});

describe('goods outside GST and the rates a bill can carry', () => {
	it('reads non-GST goods by heading on the bill’s day, and a heading taken off from its own day', () => {
		expect(nonGstOn('27101944', '2026-05-01', LAW)).toBe(true);
		expect(nonGstOn('2208', '2026-05-01', LAW)).toBe(true);
		expect(nonGstOn('27160000', '2026-05-01', LAW)).toBe(false);
		expect(nonGstOn('', '2026-05-01', LAW)).toBe(false);
		const moved = [
			entry({ key: 'non_gst_goods', code: '2711', from: '2017-07-01', to: '2027-03-31' }),
			entry({ key: 'other', code: '2711', from: '2017-07-01' }),
		];
		expect(nonGstOn('27112100', '2027-03-31', moved)).toBe(true);
		expect(nonGstOn('27112100', '2027-04-01', moved)).toBe(false);
	});

	it('lists the rates in force on a day, and every rate the set lists with no day', () => {
		const rates = [
			entry({ key: 'gst_rate', code: '12', ratePercent: 12, from: '2017-07-01', to: '2025-09-21' }),
			entry({ key: 'gst_rate', code: '40', ratePercent: 40, from: '2025-09-22' }),
			entry({ key: 'gst_rate', code: '5', ratePercent: 5, from: '2017-07-01' }),
			entry({ key: 'gst_rate', code: '0', ratePercent: 0, from: '2017-07-01' }),
			entry({ key: 'interest_wrong_itc', ratePercent: 18, from: '2017-07-01' }),
		];
		expect(gstRatesOn('2025-09-21', rates)).toEqual([0, 5, 12]);
		expect(gstRatesOn('2025-09-22', rates)).toEqual([0, 5, 40]);
		expect(gstRatesOn(null, rates)).toEqual([0, 5, 12, 40]);
		// The starter set holds 12% to 21 September 2025 and 40% from the next day.
		expect(gstRatesOn('2025-09-21', LAW)).toContain(12);
		expect(gstRatesOn('2025-09-22', LAW)).not.toContain(12);
		expect(gstRatesOn('2025-09-22', LAW)).toContain(40);
		// 1.5% (cut and polished diamonds) from 18 July 2022 only (Notification 06/2022-CT(R)).
		expect(gstRatesOn('2022-07-17', LAW)).not.toContain(1.5);
		expect(gstRatesOn('2022-07-18', LAW)).toContain(1.5);
	});
});

describe('a bill line’s rate on the supplier’s invoice date', () => {
	it('is refused when RS-GST does not put it in force that day, with the rates that would work', () => {
		expect(rateNotInForce(12, '2025-09-21', LAW)).toBeNull();
		const problem = rateNotInForce(12, '2025-09-22', LAW);
		expect(problem).toMatchObject({ rate: 12, day: '2025-09-22' });
		expect(problem?.inForce).toContain(40);
		expect(rateNotInForceWords({ rate: 12, day: '2025-09-22', inForce: [0, 5, 18] })).toBe(
			"12% isn't a GST rate on 2025-09-22. Rates in force that day: 0%, 5%, 18%.",
		);
		expect(rateNotInForceWords({ rate: 5, day: '2017-06-30', inForce: [] })).toBe(
			"5% isn't a GST rate on 2017-06-30. Rates in force that day: none.",
		);
	});
});

describe('limits and percentages by date', () => {
	it('reads the B2CL limit on each side of 1 August 2024, the IFF limit and the PMT-06 and interest percentages', () => {
		expect(gstLimitINR('b2cl_invoice_limit', '2024-07-31', LAW)).toBe(250_000);
		expect(gstLimitINR('b2cl_invoice_limit', '2024-08-01', LAW)).toBe(100_000);
		expect(gstLimitINR('iff_month_limit', '2026-05-01', LAW)).toBe(5_000_000);
		expect(gstLimitINR('iff_month_limit', '2020-12-01', LAW)).toBeNull();
		expect(gstPercent('pmt06_fixed_sum_percent', '2026-05-01', LAW)).toBe(35);
		expect(gstPercent('interest_wrong_itc', '2026-05-01', LAW)).toBe(18);
		expect(gstPercent('interest_wrong_itc', '2017-06-30', LAW)).toBeNull();
	});
});
