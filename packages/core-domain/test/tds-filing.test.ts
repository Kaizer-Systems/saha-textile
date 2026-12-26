import type { TdsChallan, TdsDeduction } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	challansOfReturn,
	changedAfterFiling,
	LAW_YEARS_V2,
	LAW_YEARS_V3,
	standingReturn,
	TDS_DUE_DATES_V2,
	tdsCorrectionUntil,
	tdsReturnOn,
} from '../src';

/**
 * A quarter's TDS return once it is filed (approved "TDS return filed", 26 December 2026), by the approved example: the
 * return of October to December 2026 is filed on 25 January 2027 with 3 deductions, ₹3,000 + ₹4,000 + ₹1,000 = ₹8,000,
 * all paid. On 3 February somebody enters a payment of 20 December to Bengal Carriers with ₹1,000 TDS: the return keeps
 * its ₹8,000, and the ₹1,000 waits for a correction, which is taken until 31 March 2029.
 */

const QUARTER = { from: '2026-10-01', to: '2026-12-31' };
const FILED_ON = '2027-01-25';

const deduction = (id: string, date: string, amountINR: number, over: Partial<TdsDeduction> = {}): TdsDeduction => ({
	id,
	date,
	supplierId: 'sup_1',
	partyName: 'Nabadwip Transport',
	partyPan: 'ABCPK1234F',
	key: 'contractor_other_payment',
	code: '393',
	name: 'Contractor, others',
	baseINR: amountINR * 50,
	ratePercent: 2,
	amountINR,
	noPan: false,
	source: { type: 'expenseBillPayment', id: `pay_${id}`, number: `PV/26-27/${id}` },
	challanId: null,
	reversed: false,
	createdAt: `${date}T06:00:00.000Z`,
	createdBy: 'adm_1',
	...over,
});
const challan = (id: string, month: string, amountINR: number, over: Partial<TdsChallan> = {}): TdsChallan => ({
	id,
	month,
	code: '393',
	amountINR,
	paidOn: `${month}-28`,
	cin: `CIN-${id}`,
	paidFromLedgerId: 'led_hdfc',
	voucherId: `jv_${id}`,
	createdAt: `${month}-28T06:00:00.000Z`,
	createdBy: 'adm_1',
	undone: null,
	...over,
});
const undone = (at: string, by: string | null = 'adm_2') => ({ at, by, reason: 'Entered twice' });
const challanUndone = (at: string) => ({ ...undone(at), on: '2027-01-28', voucherId: 'jv_back' });

const THREE = [
	deduction('oct', '2026-10-12', 3_000),
	deduction('nov', '2026-11-05', 4_000),
	deduction('dec', '2026-12-10', 1_000),
];
const PAID = [
	challan('c_oct', '2026-10', 3_000),
	challan('c_nov', '2026-11', 4_000),
	challan('c_dec', '2026-12', 1_000),
];
/** ₹50,000 to Bengal Carriers on 20 December, entered on 3 February 2027 with ₹1,000 TDS. */
const LATE = deduction('late', '2026-12-20', 1_000, {
	partyName: 'Bengal Carriers',
	createdAt: '2027-02-03T05:00:00.000Z',
	createdBy: 'adm_3',
});

describe('what a TDS return held on the day it was filed', () => {
	it('counts what was entered by the end of that day in India, however late the filing is marked', () => {
		const papers = { deductions: [...THREE, LATE], challans: PAID };
		expect(tdsReturnOn(papers, FILED_ON)).toEqual({
			count: 3,
			amountINR: 8_000,
			deductionIds: ['oct', 'nov', 'dec'],
			challanIds: ['c_oct', 'c_nov', 'c_dec'],
		});
		expect(tdsReturnOn(papers, '2027-02-03')).toMatchObject({ count: 4, amountINR: 9_000 });
		// 11:59 pm on the 25th in India is in; midnight is the 26th.
		const at = (createdAt: string) =>
			tdsReturnOn({ deductions: [{ ...LATE, createdAt }], challans: [] }, FILED_ON).count;
		expect([at('2027-01-25T18:29:59.000Z'), at('2027-01-25T18:30:00.000Z')]).toEqual([1, 0]);
	});

	it('holds what was undone only afterwards, and not what was undone by then or before the moment was kept', () => {
		const [oct, nov, dec] = THREE as [TdsDeduction, TdsDeduction, TdsDeduction];
		const papers = {
			deductions: [
				{ ...oct, reversed: true, undone: undone('2027-01-28T06:00:00.000Z') },
				{ ...nov, reversed: true, undone: undone('2027-01-25T06:00:00.000Z') },
				{ ...dec, reversed: true },
			],
			challans: [
				challan('c_oct', '2026-10', 3_000, { undone: challanUndone('2027-01-28T06:00:00.000Z') }),
				challan('c_nov', '2026-11', 4_000, { undone: challanUndone('2027-01-25T06:00:00.000Z') }),
				challan('c_new', '2026-12', 1_000, { createdAt: '2027-01-26T06:00:00.000Z' }),
			],
		};
		expect(tdsReturnOn(papers, FILED_ON)).toEqual({
			count: 1,
			amountINR: 3_000,
			deductionIds: ['oct'],
			challanIds: ['c_oct'],
		});
		expect(tdsReturnOn(papers, '2027-01-28')).toEqual({
			count: 0,
			amountINR: 0,
			deductionIds: [],
			challanIds: ['c_new'],
		});
	});

	it('takes the challans of its own months and sections: salary TDS has a return of its own', () => {
		const challans = [
			...PAID,
			challan('c_sep', '2026-09', 500),
			challan('c_jan', '2027-01', 500),
			challan('c_salary', '2026-11', 9_000, { code: '392' }),
		];
		expect(challansOfReturn(THREE, challans, QUARTER).map((c) => c.id)).toEqual(['c_oct', 'c_nov', 'c_dec']);
		expect(challansOfReturn([], challans, QUARTER)).toEqual([]);
	});
});

describe('what came after the filing', () => {
	const filed = tdsReturnOn({ deductions: THREE, challans: PAID }, FILED_ON);

	it('nothing, while the quarter is as it was filed', () => {
		expect(changedAfterFiling({ deductions: THREE, challans: PAID }, filed)).toEqual([]);
	});

	it('a payment entered later, a deduction undone and a challan undone, by the moment each happened', () => {
		const [oct, ...rest] = THREE as [TdsDeduction, ...TdsDeduction[]];
		const papers = {
			deductions: [
				{ ...oct, reversed: true, undone: undone('2027-02-05T06:00:00.000Z') },
				...rest,
				LATE,
				// Entered after the filing and undone again: the portal never saw it.
				deduction('twice', '2026-12-22', 700, {
					reversed: true,
					createdAt: '2027-02-04T06:00:00.000Z',
					undone: undone('2027-02-04T07:00:00.000Z'),
				}),
			],
			challans: [
				challan('c_oct', '2026-10', 3_000, { undone: challanUndone('2027-02-01T06:00:00.000Z') }),
				...PAID.slice(1),
				challan('c_new', '2026-12', 700, { undone: challanUndone('2027-02-02T06:00:00.000Z') }),
			],
		};
		expect(changedAfterFiling(papers, filed)).toEqual([
			{
				id: 'c_oct',
				kind: 'challan_undone',
				at: '2027-02-01T06:00:00.000Z',
				number: 'CIN-c_oct',
				day: '2026-10-28',
				partyName: null,
				amountINR: 3_000,
				by: 'adm_2',
			},
			{
				id: 'late',
				kind: 'deduction',
				at: '2027-02-03T05:00:00.000Z',
				number: 'PV/26-27/late',
				day: '2026-12-20',
				partyName: 'Bengal Carriers',
				amountINR: 1_000,
				by: 'adm_3',
			},
			{
				id: 'oct',
				kind: 'deduction_undone',
				at: '2027-02-05T06:00:00.000Z',
				number: 'PV/26-27/oct',
				day: '2026-10-12',
				partyName: 'Nabadwip Transport',
				amountINR: 3_000,
				by: 'adm_2',
			},
		]);
		// The correction of 6 February holds them all, so its list starts empty.
		expect(changedAfterFiling(papers, tdsReturnOn(papers, '2027-02-06'))).toEqual([]);
	});

	it('goes by what stands on the portal: the last correction, else the return', () => {
		const one = { ...filed, receipt: '111111111111111' } as never;
		const two = { ...filed, receipt: '222222222222222' } as never;
		expect(standingReturn({ returns: [one] })).toBe(one);
		expect(standingReturn({ returns: [one, two] })).toBe(two);
	});
});

describe('the last day a correction is taken', () => {
	const until = (quarterEnd: string, years = LAW_YEARS_V3.entries, due = TDS_DUE_DATES_V2.entries) =>
		tdsCorrectionUntil(years, due, quarterEnd);

	it('is two years after the tax year in which the return was due', () => {
		// Due on 31 January 2027, in the tax year that ends on 31 March 2027.
		expect(until('2026-12-31')).toBe('2029-03-31');
		// The last quarter is due after its own year, in May 2027, so it has a year more.
		expect(until('2027-03-31')).toBe('2030-03-31');
	});

	it('is not guessed: none for a quarter of the older Act, or without the rules it is read from', () => {
		expect(until('2025-12-31')).toBeNull();
		expect(until('2026-12-31', LAW_YEARS_V2.entries)).toBeNull();
		expect(until('2026-12-31', LAW_YEARS_V3.entries, [])).toBeNull();
		const limitOnly = LAW_YEARS_V3.entries.filter((entry) => entry.key === 'tds_correction_years');
		expect(until('2026-12-31', limitOnly)).toBeNull();
	});
});
