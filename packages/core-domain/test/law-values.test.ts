import type { TaxRuleEntry } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { kindEffects } from '../src/company/company-rules';
import {
	CARO_LIMITS,
	DOCUMENT_FIELDS,
	DOCUMENT_FIELDS_V2,
	GST_LAW,
	HSN_RATES,
	LABOUR_LAW,
	LABOUR_LAW_V2,
	LAW_YEARS,
	LIMITS_V3,
	STOCK_COUNT_DEFAULTS,
} from '../src/templates/law-packs';
import {
	type CaroFacts,
	caroApplies,
	countWindowFrom,
	daysAfter,
	documentFieldsOn,
	gstYearOf,
	gstYearsBefore,
	hsnRateOn,
	incomeTaxYearOf,
	lawYearOf,
	yearEndLimitDay,
	yearFrom,
} from '../src/templates/law-values';
import { entriesInForce, entryInForce } from '../src/templates/rule-lookup';

/** Owner lock (12 Dec 2026): every law value is dated rule data, read by the document's own date. */

const gst = GST_LAW.entries;
const on = (key: string, day: string) => entryInForce(gst, key, day) as TaxRuleEntry;

describe('GST time limits counted from the document’s year end', () => {
	it('s.16(4): 30 November after the year for bills from 2021-22, the September return’s 20 October before', () => {
		expect(yearEndLimitDay(on('itc_claim_deadline', '2025-06-10'), '2025-06-10', 4)).toBe('2026-11-30');
		expect(yearEndLimitDay(on('itc_claim_deadline', '2026-03-31'), '2026-03-31', 4)).toBe('2026-11-30');
		expect(yearEndLimitDay(on('itc_claim_deadline', '2021-04-01'), '2021-04-01', 4)).toBe('2022-11-30');
		expect(yearEndLimitDay(on('itc_claim_deadline', '2021-03-31'), '2021-03-31', 4)).toBe('2021-10-20');
		expect(entryInForce(gst, 'itc_claim_deadline', '2017-06-30')).toBeNull();
	});

	it('s.34(2): September after the year before 2021-22, 30 November from then', () => {
		expect(yearEndLimitDay(on('credit_note_deadline', '2020-12-01'), '2020-12-01', 4)).toBe('2021-09-30');
		expect(yearEndLimitDay(on('credit_note_deadline', '2025-12-01'), '2025-12-01', 4)).toBe('2026-11-30');
	});

	it('clamps to a shorter month, counts a year starting in another month, and gives nothing without a due', () => {
		const due = (day: number, monthsAfter: number): Pick<TaxRuleEntry, 'due'> => ({
			due: { returnType: 'GSTR-1', scheme: null, day, monthsAfter, states: [], period: null },
		});
		// March's year ends in March; 11 months on is February.
		expect(yearEndLimitDay(due(31, 11), '2023-06-01', 4)).toBe('2025-02-28');
		// A calendar year (January start) ends in December.
		expect(yearEndLimitDay(due(30, 3), '2025-06-01', 1)).toBe('2026-03-30');
		expect(yearEndLimitDay({ due: null }, '2025-06-01', 4)).toBeNull();
	});

	it('rule 37: a bill’s date plus 180 days', () => {
		expect(daysAfter(on('itc_unpaid_days', '2025-04-01'), '2025-04-01')).toBe('2025-09-28');
		expect(daysAfter({ days: null }, '2025-04-01')).toBeNull();
		expect(daysAfter({}, '2025-04-01')).toBeNull();
	});
});

describe('GST lists and figures by date', () => {
	it('lists the non-GST headings and the rates a bill of a day can carry', () => {
		expect(
			entriesInForce(gst, '2025-06-01')
				.filter((e) => e.key === 'non_gst_goods')
				.map((e) => e.code),
		).toEqual(['2709', '2710', '2711', '2203', '2204', '2205', '2206', '2207', '2208']);
		const rates = (day: string) =>
			entriesInForce(gst, day)
				.filter((e) => e.key === 'gst_rate')
				.map((e) => e.ratePercent);
		expect(rates('2025-09-21')).toEqual([0, 0.1, 0.25, 1.5, 3, 5, 12, 6, 18, 28]);
		expect(rates('2025-09-22')).toEqual([0, 0.1, 0.25, 1.5, 3, 5, 6, 18, 28, 40]);
		expect(rates('2017-07-01')).toEqual([0, 0.25, 3, 5, 12, 18, 28]);
	});

	it('B2CL fell from ₹2,50,000 to ₹1,00,000 on 1 August 2024; IFF, PMT-06 and s.50 are data too', () => {
		expect(on('b2cl_invoice_limit', '2024-07-31').limitINR).toBe(250_000);
		expect(on('b2cl_invoice_limit', '2024-08-01').limitINR).toBe(100_000);
		expect(on('iff_month_limit', '2025-01-01')).toMatchObject({ limitINR: 5_000_000, limitPer: 'month' });
		expect(on('pmt06_fixed_sum_percent', '2025-01-01').ratePercent).toBe(35);
		expect(on('interest_late_payment', '2025-01-01').ratePercent).toBe(18);
		expect(on('interest_wrong_itc', '2018-01-01').ratePercent).toBe(18);
		expect(on('b2c_buyer_address_limit', '2025-01-01')).toMatchObject({
			limitINR: 50_000,
			testedOn: 'invoice_date',
		});
		expect(on('ewaybill_value_limit', '2025-01-01').limitINR).toBe(50_000);
		expect(entryInForce(gst, 'self_invoice_days', '2024-10-31')).toBeNull();
		expect(on('self_invoice_days', '2024-11-01').days).toBe(30);
	});
});

/**
 * The code RS-HSN-RATES replaced (G2, 12 Dec 2026: `gstRateFor`, `GARMENT_BAND_INR` and the 22 Sep 2025 date were
 * removed from shipping code), kept here only as the reference the data must equal.
 */
function replacedGstRateFor(hsn: string | null | undefined, unitPriceINR: number, on: string): number | null {
	const chapter = Number((hsn ?? '').slice(0, 2));
	if (!/^\d{4}(\d{2}){0,2}$/.test(hsn ?? '')) return null;
	if (chapter >= 50 && chapter <= 60) return 5;
	if (chapter >= 61 && chapter <= 63) {
		if (on < '2025-09-22') return unitPriceINR <= 1_000 ? 5 : 12;
		return unitPriceINR <= 2_500 ? 5 : 18;
	}
	return null;
}

describe('GST rates by HSN (RS-HSN-RATES) give exactly today’s rates', () => {
	it('matches the replaced gstRateFor for every chapter, price and day around the bands and the 22 September 2025 change', () => {
		const days = ['2017-07-01', '2025-09-21', '2025-09-22', '2026-12-12'];
		const prices = [0, 999.99, 1_000, 1_000.01, 2_499, 2_500, 2_500.01, 10_000];
		const codes = [
			'5007',
			'520812',
			'54075290',
			'6006',
			'6109',
			'62044210',
			'6304',
			'7113',
			'4901',
			'61',
			'610X',
			'',
		];
		for (const day of days)
			for (const price of prices)
				for (const code of codes)
					expect([code, price, day, hsnRateOn(HSN_RATES.entries, code, price, day)]).toEqual([
						code,
						price,
						day,
						replacedGstRateFor(code, price, day),
					]);
		expect(hsnRateOn(HSN_RATES.entries, null, 100, '2026-01-01')).toBeNull();
		expect(hsnRateOn(HSN_RATES.entries, undefined, 100, '2026-01-01')).toBeNull();
		// Before GST there is no rate.
		expect(hsnRateOn(HSN_RATES.entries, '6109', 100, '2017-06-30')).toBeNull();
	});

	it('takes the longest prefix with an entry, and no band means any price', () => {
		const rate = (code: string, ratePercent: number): TaxRuleEntry => ({
			...(HSN_RATES.entries[0] as TaxRuleEntry),
			code,
			ratePercent,
			hsnRate: null,
		});
		expect(hsnRateOn([rate('61', 5), rate('6109', 12)], '610910', 50_000, '2026-01-01')).toBe(12);
		expect(hsnRateOn([rate('61', 5), rate('6109', 12)], '611010', 50_000, '2026-01-01')).toBe(5);
		const banded: TaxRuleEntry = {
			...rate('62', 5),
			hsnRate: { aboveINR: 100, upToINR: 200, priceBasis: 'tax_included_unit_price' },
		};
		expect(hsnRateOn([banded], '6201', 50, '2026-01-01')).toBeNull();
		expect(hsnRateOn([banded], '6201', 150, '2026-01-01')).toBe(5);
		expect(hsnRateOn([banded], '6201', 250, '2026-01-01')).toBeNull();
	});
});

describe('stock count defaults (RS-STOCK)', () => {
	it('gives the window 1 March to 15 April and 30 days for a count worked back or forward', () => {
		const window = entryInForce(STOCK_COUNT_DEFAULTS.entries, 'count_window', '2026-03-31') as TaxRuleEntry;
		expect(countWindowFrom(window)).toEqual({ fromDayOfLastMonth: 1, daysAfterYearEnd: 15 });
		expect(countWindowFrom({ window: null })).toBeNull();
		expect(entryInForce(STOCK_COUNT_DEFAULTS.entries, 'count_roll_days', '2026-03-31')?.days).toBe(30);
	});
});

describe('CARO 2020’s reach (RS-CARO)', () => {
	const facts = (over: Partial<CaroFacts> = {}): CaroFacts => ({
		kind: 'private_limited',
		yearEnd: '2026-03-31',
		paidUpCapitalINR: 200_000_000,
		paidUpAndReservesINR: 300_000_000,
		borrowingsMaxINR: 0,
		revenueINR: 2_000_000_000,
		smallCompanyTurnoverINR: 2_000_000_000,
		...over,
	});
	const caro = (over: Partial<CaroFacts> = {}) =>
		caroApplies(CARO_LIMITS.entries, facts(over), kindEffects(facts(over).kind).caroMayApply);

	it('never asks a kind that is not a company, and leaves out a one person company', () => {
		expect(caro({ kind: 'proprietorship' })).toEqual({ applies: false, basis: 'not_a_company' });
		expect(caro({ kind: 'private_limited_opc' })).toEqual({ applies: false, basis: 'excluded_kind' });
	});

	it('leaves out a small company by the limits in force on the year end', () => {
		// ₹10 crore paid-up and ₹100 crore turnover from 1 December 2025; ₹4 crore and ₹40 crore before.
		const small = { paidUpCapitalINR: 90_000_000, smallCompanyTurnoverINR: 900_000_000 };
		expect(caro(small)).toEqual({ applies: false, basis: 'small_company' });
		expect(caro({ ...small, yearEnd: '2025-03-31' })).toEqual({ applies: true, basis: 'applies' });
	});

	it('leaves out a private company within all three limits, and applies once any is crossed', () => {
		const within = { paidUpAndReservesINR: 10_000_000, borrowingsMaxINR: 10_000_000, revenueINR: 100_000_000 };
		expect(caro(within)).toEqual({ applies: false, basis: 'private_within_limits' });
		expect(caro({ ...within, borrowingsMaxINR: 10_000_001 })).toEqual({ applies: true, basis: 'applies' });
		// Before CARO 2020 began there is no limit to be within.
		expect(caro({ ...within, yearEnd: '2021-03-31' })).toEqual({ applies: true, basis: 'applies' });
		expect(entryInForce(CARO_LIMITS.entries, 'caro_inventory_discrepancy', '2026-03-31')?.ratePercent).toBe(10);
	});
});

describe('the lines GST documents print (RS-DOC-FIELDS)', () => {
	it('requires the seller’s name, address, State and GSTIN, and offers the PAN', () => {
		expect(documentFieldsOn(DOCUMENT_FIELDS.entries, 'gst', '2025-01-01')).toEqual([
			{ line: 'legalName', print: 'locked' },
			{ line: 'address', print: 'locked' },
			{ line: 'state', print: 'locked' },
			{ line: 'gstin', print: 'locked' },
			{ line: 'pan', print: 'ticked' },
		]);
		// The former name is for papers named one by one, none of them a GST document.
		expect(documentFieldsOn(DOCUMENT_FIELDS_V2.entries, 'gst', '2025-01-01')).toHaveLength(5);
		expect(documentFieldsOn(DOCUMENT_FIELDS.entries, 'gst', '2017-06-30')).toEqual([]);
		expect(documentFieldsOn(GST_LAW.entries, 'gst', '2025-01-01')).toEqual([]);
	});
});

describe('the 1961 Act’s limits for FY 2025-26 and earlier (RS-LIMITS v3, F-01)', () => {
	const limit = (key: string, day: string) => entryInForce(LIMITS_V3.entries, key, day)?.limitINR ?? null;

	it('has s.40A(3), s.269ST and s.44AB for back-dated documents, and the 2025 Act’s from 1 April 2026', () => {
		expect(limit('cash_payment_one_person', '2025-06-01')).toBe(10_000);
		expect(limit('cash_payment_transporter', '2025-06-01')).toBe(35_000);
		expect(limit('cash_receipt_one_person', '2017-04-01')).toBe(200_000);
		expect(limit('cash_receipt_one_person', '2017-03-31')).toBeNull();
		expect(limit('tax_audit_turnover_low_cash', '2019-06-01')).toBe(50_000_000);
		expect(limit('tax_audit_turnover_low_cash', '2025-06-01')).toBe(100_000_000);
		expect(entryInForce(LIMITS_V3.entries, 'cash_payment_one_person', '2026-04-01')?.source).toContain('2025');
		expect(limit('tcs_206c1h_seller_turnover', '2025-04-01')).toBeNull();
	});
});

describe('the years the laws count in (RS-YEARS), apart from the books year', () => {
	const years = LAW_YEARS.entries;
	it('counts income tax and GST in April years, whatever the books year', () => {
		expect(incomeTaxYearOf(years, '2026-03-31')).toEqual({
			label: '2025-26',
			from: '2025-04-01',
			to: '2026-03-31',
		});
		expect(incomeTaxYearOf(years, '2026-04-01')?.label).toBe('2026-27');
		expect(gstYearOf(years, '2025-02-28')).toEqual({ label: '2024-25', from: '2024-04-01', to: '2025-03-31' });
		expect(gstYearOf(years, '2017-06-30')).toBeNull();
		// Back to the year GST began in, which the data says; none before it, and none without the data.
		expect(gstYearsBefore(years, '2020-04-01')).toEqual(['2017-18', '2018-19', '2019-20']);
		expect(gstYearsBefore(years, '2018-03-31')).toEqual([]);
		expect([gstYearsBefore(years, '2017-06-30'), gstYearsBefore([], '2026-12-10')]).toEqual([[], []]);
		expect(lawYearOf(years, 'nothing', '2025-01-01')).toBeNull();
		expect(yearFrom('2025-02-10', 1)).toEqual({ label: '2025', from: '2025-01-01', to: '2025-12-31' });
		expect(yearFrom('2024-03-01', 3).to).toBe('2025-02-28');
	});

	it('holds the day the Code on Wages came into force and a company’s fixed books year', () => {
		expect(entryInForce(years, 'code_on_wages_in_force', '2025-11-20')).toBeNull();
		expect(entryInForce(years, 'code_on_wages_in_force', '2025-11-21')).not.toBeNull();
		expect(entryInForce(years, 'company_books_year_start', '2025-01-01', { kind: 'private_limited' })?.month).toBe(
			4,
		);
		expect(entryInForce(years, 'company_books_year_start', '2025-01-01', { kind: 'proprietorship' })).toBeNull();
	});
});

describe('more figures as data', () => {
	it('has the professional tax cap, a gateway fee’s GST rate and e-invoicing’s earlier limits', () => {
		expect(entryInForce(LIMITS_V3.entries, 'professional_tax_year_cap', '2025-01-01')?.limitINR).toBe(2_500);
		expect(hsnRateOn(HSN_RATES.entries, '997158', 100, '2025-01-01')).toBe(18);
		// A bank's own charges: SAC heading 9971 (financial services), 18% from GST's start; nothing before it.
		expect(hsnRateOn(HSN_RATES.entries, '9971', 0, '2025-01-01')).toBe(18);
		expect(hsnRateOn(HSN_RATES.entries, '9971', 0, '2017-06-30')).toBeNull();
		const einvoice = (day: string) => entryInForce(LIMITS_V3.entries, 'einvoice_turnover', day)?.limitINR ?? null;
		expect(einvoice('2020-09-30')).toBeNull();
		expect(einvoice('2020-10-01')).toBe(5_000_000_000);
		expect(einvoice('2022-10-01')).toBe(100_000_000);
		expect(einvoice('2023-08-01')).toBe(50_000_000);
	});
});

describe('the second pass’s law values (Part 9 brief)', () => {
	it('holds GST’s record, export, e-way bill and opt-in limits and the labour law values, each dated', () => {
		const gstOn = (key: string, day: string) => entryInForce(gst, key, day);
		expect(gstOn('records_keep_months', '2025-01-01')?.count).toEqual({ value: 72, unit: 'months' });
		expect(gstOn('export_goods_months', '2025-01-01')?.count?.value).toBe(3);
		expect(gstOn('ewaybill_validity_km', '2020-12-31')?.count?.value).toBe(100);
		expect(gstOn('ewaybill_validity_km', '2021-01-01')?.count?.value).toBe(200);
		expect(gstOn('einvoice_report_days', '2025-01-01')?.days).toBe(30);
		expect(gstOn('composition_opt_in', '2025-01-01')?.count?.unit).toBe('days_before_year_start');
		const labour = LABOUR_LAW.entries;
		expect(entryInForce(labour, 'wage_payment_days', '2025-11-20')).toBeNull();
		expect(entryInForce(labour, 'wage_payment_days', '2025-11-21')?.days).toBe(7);
		expect(entryInForce(labour, 'bonus_payment_months', '2025-11-20')?.source).toContain('Bonus Act');
		expect(entryInForce(labour, 'bonus_payment_months', '2025-11-21')?.source).toContain('Code on Wages');
		expect(entryInForce(labour, 'youngest_working_age', '2025-01-01')?.count).toEqual({ value: 14, unit: 'years' });
		expect(entryInForce(labour, 'adolescent_age_upto', '2025-01-01')?.count?.value).toBe(18);
	});

	it('the pension scheme ends at the Code’s own age, from the day the Code is in force', () => {
		const labour = LABOUR_LAW_V2.entries;
		expect(labour.slice(0, LABOUR_LAW.entries.length)).toEqual(LABOUR_LAW.entries);
		expect(entryInForce(labour, 'pension_scheme_age_upto', '2025-11-20')).toBeNull();
		const inForce = entryInForce(labour, 'pension_scheme_age_upto', '2025-11-21');
		expect(inForce?.count).toEqual({ value: 58, unit: 'years' });
		expect(inForce?.source).toContain('s.2(82)');
		// The scheme of 2026 names how long somebody who puts the pension off may pay on.
		expect(entryInForce(labour, 'pension_put_off_age_upto', '2026-06-28')).toBeNull();
		expect(entryInForce(labour, 'pension_put_off_age_upto', '2026-06-29')?.count?.value).toBe(60);
		// How the month of either birthday is worked is our own reading, and says so.
		expect(entryInForce(labour, 'pension_age_month', '2025-11-21')).toMatchObject({
			code: 'by_days',
			source: expect.stringContaining('No official text found. Our reading'),
		});
	});
});
