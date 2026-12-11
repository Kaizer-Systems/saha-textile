import { describe, expect, it } from 'vitest';

import {
	financialYearStart,
	panOf,
	salaryTdsCode,
	salaryTdsDeductions,
	supplierPaymentPosting,
	tdsChallanPosting,
	tdsChoiceFor,
	tdsChoices,
	tdsDueOn,
	tdsNeedsTan,
	tdsPayableRows,
	tdsQuote,
	TDS_DUE_DATES,
	TDS_SECTIONS_V2,
	tdsEntriesOf,
} from '../src';

/** The TDS due-date rules as shipped (RS-TDS-DUE v1). */
const DUE = TDS_DUE_DATES.entries;
const dueOn = (month: string) => tdsDueOn(DUE, 'TDS-PAYMENT', month) as string;

/** Brief 26 B2, B3: TDS on payments, from the TDS sections rule set. */

/** RS-TDS v2 for a company on 20 Nov 2026: the sections it deducts under, and 206AA's no-PAN rate (MC-01 shape). */
const DAY = '2026-11-20';
const SCOPE = { kind: 'private_limited' as const, deductor: 'company' as const };
const entries = tdsEntriesOf(TDS_SECTIONS_V2.entries, 'deduct', DAY, SCOPE);
const NO_PAN = tdsEntriesOf(TDS_SECTIONS_V2.entries, 'higher_rate', DAY, SCOPE).find((e) => e.key === 'no_pan_rate');
const FACTS = { noPanRatePercent: NO_PAN?.ratePercent ?? null };
const choice = (key: string) => tdsChoiceFor(entries, key, FACTS) as NonNullable<ReturnType<typeof tdsChoiceFor>>;
const quote = (key: string, baseINR: number, more: { noPan?: boolean; year?: number; month?: number } = {}) =>
	tdsQuote(choice(key), {
		baseINR,
		noPan: more.noPan ?? false,
		paidThisYearINR: more.year ?? 0,
		paidThisMonthINR: more.month ?? 0,
	});

describe('the sections offered (B2)', () => {
	it('offers each section once, with every limit it counts against', () => {
		const contractor = choice('contractor_other_year');
		expect(contractor).toMatchObject({
			key: 'contractor_other_payment',
			code: '393',
			ratePercent: 2,
			onExcess: false,
		});
		expect(contractor.limits).toEqual([
			{ per: 'payment', limitINR: 30_000 },
			{ per: 'year', limitINR: 100_000 },
		]);
		// 194Q taxes only the excess, and has its own no-PAN rate: the entry's terms, never its key.
		expect(choice('purchase_of_goods')).toMatchObject({ onExcess: true, noPanRatePercent: 5 });
		expect(choice('professional_fees')).toMatchObject({ noPanRatePercent: 20, deductAt: 'payment_or_credit' });
		expect(tdsChoiceFor(entries, 'nothing')).toBeNull();
		// An entry without TDS terms (an older rule set): every figure as it stands, no no-PAN rate unless given.
		const bare = { key: 'k', name: 'No limit', code: 'X', ratePercent: 1, limitINR: null, limitPer: null };
		expect(tdsChoices([bare])[0]).toEqual({
			key: 'k',
			name: 'No limit',
			code: 'X',
			ratePercent: 1,
			limits: [],
			onExcess: false,
			noPanRatePercent: null,
			deductAt: 'payment_or_credit',
		});
		// MC-01: each choice carries the company's duty under it when one is given.
		const under = { liable: false, basis: 'turnover_not_above' };
		expect(
			tdsChoices([bare], { noPanRatePercent: 20, dutyOf: (key) => (key === 'k' ? under : undefined) })[0],
		).toMatchObject({ duty: under, noPanRatePercent: 20 });
	});

	it('finds the PAN on the payee, else inside their GSTIN', () => {
		expect([
			panOf({ pan: 'ABCDE1234F', gstin: '19ZZZZZ9999Z1Z5' }),
			panOf({ pan: null, gstin: '19ABCDE1234F1Z5' }),
			panOf({}),
		]).toEqual(['ABCDE1234F', 'ABCDE1234F', '']);
	});
});

describe('whether TDS applies, and how much (B2)', () => {
	it('applies above a single payment’s limit, or once the year’s payments cross theirs, on the whole bill', () => {
		expect(quote('contractor_other_payment', 84_746)).toMatchObject({
			applies: true,
			crossed: 'payment',
			amountINR: 1_695,
		});
		expect(quote('contractor_other_payment', 20_000)).toMatchObject({
			applies: false,
			crossed: null,
			taxedINR: 0,
			amountINR: 0,
		});
		expect(quote('contractor_other_payment', 20_000, { year: 85_000 })).toMatchObject({
			applies: true,
			crossed: 'year',
			amountINR: 400,
		});
	});

	it('counts the month for rent, and taxes only the part above the year’s limit for purchases of goods', () => {
		expect(quote('rent_building', 30_000, { month: 25_000 })).toMatchObject({ crossed: 'month', amountINR: 3_000 });
		expect(quote('purchase_of_goods', 1_000_000, { year: 4_500_000 })).toMatchObject({
			taxedINR: 500_000,
			amountINR: 500,
		});
		expect(quote('purchase_of_goods', 1_000_000, { year: 6_000_000 })).toMatchObject({ taxedINR: 1_000_000 });
	});

	it('deducts once a year (194-IB): nothing before the last payment, then the year’s rent, never more than that payment', () => {
		const ib = { ...choice('professional_fees'), deductAt: 'year_or_tenancy_end' as const, ratePercent: 2 };
		const input = { baseINR: 60_000, noPan: false, paidThisYearINR: 540_000, paidThisMonthINR: 0 };
		expect(tdsQuote(ib, input)).toEqual({
			applies: false,
			crossed: 'year',
			ratePercent: 2,
			taxedINR: 0,
			amountINR: 0,
			noPan: false,
			deferred: true,
		});
		expect(tdsQuote(ib, { ...input, finalPayment: true })).toMatchObject({ taxedINR: 600_000, amountINR: 12_000 });
		// The year's 2% above the last payment: no more than that payment (the proviso).
		expect(
			tdsQuote(ib, { ...input, baseINR: 5_000, paidThisYearINR: 1_000_000, finalPayment: true }).amountINR,
		).toBe(5_000);
	});

	it('takes 20% without a PAN (5% for purchases of goods), and always applies a section with no limits', () => {
		expect(quote('professional_fees', 60_000, { noPan: true })).toMatchObject({
			ratePercent: 20,
			amountINR: 12_000,
			noPan: true,
		});
		expect(quote('purchase_of_goods', 100_000, { year: 5_000_000, noPan: true }).ratePercent).toBe(5);
		// No no-PAN rate in the rules: none is guessed here (the API refuses such a payment).
		const unrated = { ...choice('professional_fees'), noPanRatePercent: null };
		expect(
			tdsQuote(unrated, { baseINR: 60_000, noPan: true, paidThisYearINR: 0, paidThisMonthINR: 0 }).ratePercent,
		).toBe(10);
		const open = { key: 'k', name: 'Open', code: 'X', ratePercent: 1, limits: [], onExcess: true };
		expect(tdsQuote(open, { baseINR: 1_000, noPan: false, paidThisYearINR: 0, paidThisMonthINR: 0 })).toMatchObject(
			{
				applies: true,
				taxedINR: 1_000,
				amountINR: 10,
			},
		);
	});
});

describe('postings, due dates and quarters (B2, B3)', () => {
	it('settles the bill with what is paid and the TDS, which waits in TDS payable for its challan', () => {
		expect(supplierPaymentPosting(98_305, { id: 'led_hdfc' }, 1_695)).toEqual([
			{ ledger: { role: 'creditors_control' }, debitPaise: 10_000_000 },
			{ ledger: { id: 'led_hdfc' }, creditPaise: 9_830_500 },
			{ ledger: { role: 'tds_payable' }, creditPaise: 169_500 },
		]);
		expect(supplierPaymentPosting(500, { role: 'cash' })).toHaveLength(2);
		expect(tdsChallanPosting(1_695, { id: 'led_hdfc' })).toEqual([
			{ ledger: { role: 'tds_payable' }, debitPaise: 169_500 },
			{ ledger: { id: 'led_hdfc' }, creditPaise: 169_500 },
		]);
	});

	it('is due as the TDS due-date rules say (7th, March’s by 30 April), and a yearly limit counts from the year’s start', () => {
		expect([
			tdsDueOn(DUE, 'TDS-PAYMENT', '2026-11'),
			tdsDueOn(DUE, 'TDS-PAYMENT', '2026-12'),
			tdsDueOn(DUE, 'TDS-PAYMENT', '2027-03'),
		]).toEqual(['2026-12-07', '2027-01-07', '2027-04-30']);
		expect([
			financialYearStart('2026-11-28'),
			financialYearStart('2027-02-01'),
			financialYearStart('2027-04-01'),
		]).toEqual(['2026-04-01', '2026-04-01', '2027-04-01']);
	});

	it('deposits under a TAN unless the rule says the section is paid by PAN (194M, 194-IB, 194-IA)', () => {
		expect([
			tdsNeedsTan(undefined),
			tdsNeedsTan(null),
			tdsNeedsTan({ tds: null }),
			tdsNeedsTan({ tds: { tanNeeded: true } as never }),
			tdsNeedsTan({ tds: { tanNeeded: false } as never }),
		]).toEqual([true, true, true, true, false]);
	});

	it('lists each month and section with what was deducted, due and paid, newest first', () => {
		const rows = tdsPayableRows(
			[
				{ date: '2026-11-03', code: '194C', amountINR: 1_695, reversed: false },
				{ date: '2026-11-20', code: '194C', amountINR: 300, reversed: false },
				{ date: '2026-11-21', code: '194C', amountINR: 999, reversed: true },
				{ date: '2026-10-05', code: '194J', amountINR: 5_000, reversed: false },
				{ date: '2026-11-07', code: '194J', amountINR: 100, reversed: false },
			],
			[{ month: '2026-10', code: '194J', cin: '0510308', paidOn: '2026-11-06', amountINR: 5_000 }],
			dueOn,
		);
		expect(rows.map((r) => [r.month, r.code, r.deductedINR, r.dueOn, r.paidINR, r.challans.length])).toEqual([
			['2026-11', '194C', 1_995, '2026-12-07', 0, 0],
			['2026-11', '194J', 100, '2026-12-07', 0, 0],
			['2026-10', '194J', 5_000, '2026-11-07', 5_000, 1],
		]);
	});
});

describe('salary TDS on TDS payable (REQUEST-37)', () => {
	const run = (month: string, status: 'draft' | 'approved' | 'posted' | 'paid', tds: number[]) => ({
		month,
		status,
		rows: tds.map((tdsPaise) => ({ tdsPaise })) as never,
	});

	it('names section 392 from April 2026 and 192 before it', () => {
		expect(salaryTdsCode('2026-03')).toBe('192');
		expect(salaryTdsCode('2026-04')).toBe('392');
		expect(salaryTdsCode('2027-01')).toBe('392');
	});

	it('takes each posted or paid run’s TDS as one deduction of its month, leaving out drafts, approvals and nothing', () => {
		const deductions = salaryTdsDeductions([
			run('2026-03', 'paid', [1_200_00, 300_50]),
			run('2026-09', 'posted', [7_345_00, 0]),
			run('2026-10', 'approved', [7_345_00]),
			run('2026-11', 'draft', [7_345_00]),
			run('2026-08', 'paid', [0, 0]),
		]);
		expect(deductions).toEqual([
			{ date: '2026-03-01', code: '192', amountINR: 1_500.5, reversed: false },
			{ date: '2026-09-01', code: '392', amountINR: 7_345, reversed: false },
		]);
		expect(
			tdsPayableRows(
				deductions,
				[{ month: '2026-09', code: '392', cin: 'C1', paidOn: '2026-10-07', amountINR: 7_345 }],
				dueOn,
			),
		).toEqual([
			{
				month: '2026-09',
				code: '392',
				deductedINR: 7_345,
				dueOn: '2026-10-07',
				paidINR: 7_345,
				challans: [{ cin: 'C1', paidOn: '2026-10-07', amountINR: 7_345 }],
			},
			{ month: '2026-03', code: '192', deductedINR: 1_500.5, dueOn: '2026-04-30', paidINR: 0, challans: [] },
		]);
	});
});
