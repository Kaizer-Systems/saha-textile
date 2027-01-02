import type { StatutoryReturn, TdsPayableRow } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	FIRST_USE_ROLES,
	LATE_PAYMENT_LEDGERS,
	lateContributions,
	statutoryDues,
	statutoryPaymentPosting,
	tanMissing,
	TDS_DUE_DATES,
} from '../src';

/**
 * Audit fixes F-19, V-06 and V-20 (12 Dec 2026): paying statutory returns, the employees' money paid late, the TAN,
 * and one list of due days.
 */

const ret = (over: Partial<StatutoryReturn>): StatutoryReturn => ({
	kind: 'pf',
	stateCode: null,
	period: '2026-11',
	periodTo: '2026-11',
	due: '2026-12-15',
	amountPaise: 100_000,
	status: 'ready',
	filedOn: null,
	reference: '',
	...over,
});
const payable = (over: Partial<TdsPayableRow>): TdsPayableRow => ({
	month: '2026-11',
	code: '194-I',
	line: null,
	payee: null,
	unplaced: false,
	deductedINR: 2_000,
	dueOn: '2026-12-07',
	paidINR: 0,
	challans: [],
	...over,
});

describe('paying a statutory return (F-19)', () => {
	it('clears the payable, puts interest and damages on their own ledgers, and the bank pays the lot', () => {
		expect(
			statutoryPaymentPosting({
				amountPaise: 642_200,
				payable: { id: 'led_pf' },
				bank: { id: 'led_hdfc' },
				interest: { id: 'led_int', paise: 8_250 },
				damages: { id: 'led_dmg', paise: 2_640 },
			}),
		).toEqual([
			{ ledger: { id: 'led_pf' }, debitPaise: 642_200 },
			{ ledger: { id: 'led_int' }, debitPaise: 8_250 },
			{ ledger: { id: 'led_dmg' }, debitPaise: 2_640 },
			{ ledger: { id: 'led_hdfc' }, creditPaise: 653_090 },
		]);
		expect(
			statutoryPaymentPosting({
				amountPaise: 28_000,
				payable: { id: 'led_pt' },
				bank: { id: 'led_hdfc' },
				interest: null,
				damages: null,
			}),
		).toEqual([
			{ ledger: { id: 'led_pt' }, debitPaise: 28_000 },
			{ ledger: { id: 'led_hdfc' }, creditPaise: 28_000 },
		]);
		// A challan of interest alone, paid after the return: no payable line.
		expect(
			statutoryPaymentPosting({
				amountPaise: 0,
				payable: { id: 'led_pf' },
				bank: { id: 'led_hdfc' },
				interest: { id: 'led_int', paise: 1_000 },
				damages: null,
			}),
		).toEqual([
			{ ledger: { id: 'led_int' }, debitPaise: 1_000 },
			{ ledger: { id: 'led_hdfc' }, creditPaise: 1_000 },
		]);
	});

	it('makes its interest and damages ledgers at first use, under indirect expenses', () => {
		expect(LATE_PAYMENT_LEDGERS.interest).toEqual({
			role: 'late_payment_interest',
			name: 'Interest on late statutory payments',
			group: 'indirect_expenses',
		});
		expect([FIRST_USE_ROLES.has('late_payment_interest'), FIRST_USE_ROLES.has('late_payment_damages')]).toEqual([
			true,
			true,
		]);
	});

	it('lists the employees’ PF and ESI with the days late, until today when unpaid, leaving out months with none', () => {
		const rows = lateContributions(
			[
				{ kind: 'pf', period: '2026-11', due: '2026-12-15', employeesSharePaise: 290_000, paidOn: null },
				{
					kind: 'pf',
					period: '2026-10',
					due: '2026-11-15',
					employeesSharePaise: 280_000,
					paidOn: '2026-11-20',
				},
				{ kind: 'esi', period: '2026-10', due: '2026-11-15', employeesSharePaise: 5_000, paidOn: '2026-11-01' },
				{ kind: 'esi', period: '2026-11', due: '2026-12-15', employeesSharePaise: 0, paidOn: null },
			],
			'2027-01-20',
		);
		expect(rows.map((r) => [r.kind, r.period, r.daysLate])).toEqual([
			['esi', '2026-10', 0],
			['pf', '2026-10', 5],
			['pf', '2026-11', 36],
		]);
	});
});

describe('the TAN (V-06)', () => {
	const RULES = TDS_DUE_DATES.entries;

	it('is missing from the month of the first TDS under a TAN, applied for by the TAN-APPLY entry for that month', () => {
		expect(tanMissing(null, '2026-11', RULES)).toEqual({ since: '2026-11', applyBy: '2026-12-30' });
		expect(tanMissing(undefined, '2026-11', RULES)?.since).toBe('2026-11');
		expect(tanMissing('CALK12345E', '2026-11', RULES)).toBeNull();
		// No TDS under a TAN (nothing deducted, or only 194M, 194-IB or 194-IA, paid by PAN): no TAN asked for.
		expect(tanMissing(null, null, RULES)).toBeNull();
		// No rule installed: the month is still named, with no day made up.
		expect(tanMissing(null, '2026-11', [])).toEqual({ since: '2026-11', applyBy: null });
	});
});

describe('one list of statutory due days (V-20)', () => {
	it('lists what is not done, by due day: overdue, due within the days asked, or later', () => {
		const rows = statutoryDues(
			{
				gst: [
					{
						gstin: '19DBYPS6736R1ZZ',
						rows: [
							{ returnType: 'GSTR-1', period: '2026-12', dueOn: '2027-01-11', status: 'not_started' },
							{ returnType: 'GSTR-3B', period: '2026-12', dueOn: '2027-01-20', status: 'filed' },
							{ returnType: 'GSTR-9', period: '2025-26', dueOn: '2026-12-31', status: 'approved' },
						],
					},
				],
				tds: [
					payable({ month: '2026-12', dueOn: '2027-01-07', deductedINR: 2_000, paidINR: 1_200 }),
					payable({ month: '2026-11', deductedINR: 2_000, paidINR: 2_000 }),
					payable({ month: '2026-10', deductedINR: 0, paidINR: 500 }),
				],
				payroll: [
					ret({ kind: 'pf', period: '2026-12', due: '2027-01-15' }),
					ret({ kind: 'esi', period: '2026-12', due: '2027-01-15', paidOn: '2027-01-02' }),
					ret({ kind: 'pt', stateCode: '19', period: '2026-12', due: '2027-01-21', amountPaise: 28_000 }),
					ret({ kind: 'lwf', stateCode: '19', period: '2026-12', due: '2027-01-15', status: 'filed' }),
					// Part paid by its first challan (which filed it): what is still owed stays listed.
					ret({ kind: 'pf', period: '2026-11', status: 'filed', paidPaise: 60_000 }),
					ret({
						kind: 'tds',
						form: '138',
						period: '2026-10',
						periodTo: '2026-12',
						due: '2027-01-31',
						amountPaise: 7_000,
					}),
					ret({ kind: 'tds', period: '2027-01', periodTo: '2027-03', due: '2027-05-31', status: 'later' }),
				],
			},
			'2027-01-08',
			7,
		);
		expect(rows.map((r) => [r.area, r.kind, r.period, r.of, r.due, r.owedPaise, r.status])).toEqual([
			['payroll', 'pf', '2026-11', null, '2026-12-15', 40_000, 'overdue'],
			['gst', 'GSTR-9', '2025-26', '19DBYPS6736R1ZZ', '2026-12-31', null, 'overdue'],
			['tds', 'tds_payment', '2026-12', '194-I', '2027-01-07', 80_000, 'overdue'],
			['gst', 'GSTR-1', '2026-12', '19DBYPS6736R1ZZ', '2027-01-11', null, 'soon'],
			['payroll', 'pf', '2026-12', null, '2027-01-15', 100_000, 'soon'],
			['payroll', 'pt', '2026-12', '19', '2027-01-21', 28_000, 'later'],
			['payroll', 'tds', '2026-10', null, '2027-01-31', null, 'later'],
		]);
		// The return of salary TDS carries its name; nothing else has one.
		expect(rows.filter((r) => 'form' in r).map((r) => [r.kind, r.form])).toEqual([['tds', '138']]);
	});

	it('gives a month and section one line: what each of its rows owes, less what older challans have left without a row', () => {
		const line = (code: string) => ({ code, name: code });
		const due = (tds: TdsPayableRow[]) =>
			statutoryDues({ gst: [], tds, payroll: [] }, '2026-12-08', 7).map((r) => [r.period, r.of, r.owedPaise]);
		const rent = payable({ code: '393', line: line('1009'), deductedINR: 6_000 });
		const contractor = payable({ code: '393', line: line('1024'), payee: 'company', deductedINR: 800 });
		expect(due([rent, contractor])).toEqual([['2026-11', '393', 680_000]]);
		// A row paid by more than it holds (its deduction was reversed after) pays nothing of the other row.
		expect(due([rent, { ...contractor, deductedINR: 0, paidINR: 800 }])).toEqual([['2026-11', '393', 600_000]]);
		// ₹2,200 of a challan recorded for the whole section has no row: the section owes that much less.
		const left = payable({ code: '393', unplaced: true, deductedINR: 0, paidINR: 2_200 });
		expect(due([rent, { ...contractor, paidINR: 800 }, left])).toEqual([['2026-11', '393', 380_000]]);
		expect(due([{ ...rent, deductedINR: 2_200 }, left])).toEqual([]);
	});

	it('gives a section one line for each of its due days: property is not due with the contractor', () => {
		const due = (tds: TdsPayableRow[]) =>
			statutoryDues({ gst: [], tds, payroll: [] }, '2026-12-08', 7).map((r) => [r.due, r.owedPaise, r.status]);
		const property = payable({ code: '393', deductedINR: 60_000, dueOn: '2026-12-30' });
		const contractor = payable({ code: '393', deductedINR: 800, dueOn: '2026-12-07' });
		expect(due([property, contractor])).toEqual([
			['2026-12-07', 80_000, 'overdue'],
			['2026-12-30', 6_000_000, 'later'],
		]);
		expect(due([property, { ...contractor, paidINR: 800 }])).toEqual([['2026-12-30', 6_000_000, 'later']]);
		// ₹1,000 of an older challan without a row pays the earliest day first: ₹800, then ₹200 of the property's.
		const left = payable({ code: '393', unplaced: true, deductedINR: 0, paidINR: 1_000, dueOn: '2026-12-07' });
		expect(due([property, contractor, left])).toEqual([['2026-12-30', 5_980_000, 'later']]);
	});
});
