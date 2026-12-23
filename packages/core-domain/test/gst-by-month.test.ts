import { describe, expect, it } from 'vitest';

import { gstByMonth } from '../src';

/** Brief 26 B11: a GSTIN's input and output tax by month, from its GST ledgers. */

const line = (voucherId: string, date: string, debitPaise: number, creditPaise: number) => ({
	voucherId,
	date,
	debitPaise,
	creditPaise,
});
const none = { cgst: [], sgst: [], igst: [] };

describe('GST by month', () => {
	it('counts tax charged less credit notes, credit taken and reversed, cash paid and credit carried, by head', () => {
		const rows = gstByMonth({
			months: ['2026-10', '2026-11'],
			output: {
				cgst: [
					line('inv1', '2026-10-05', 0, 9_000),
					line('cn1', '2026-10-20', 1_000, 0),
					line('so1', '2026-11-20', 8_000, 0),
				],
				sgst: [line('inv1', '2026-10-05', 0, 9_000), line('so1', '2026-11-20', 8_000, 0)],
				igst: [line('inv2', '2026-11-03', 0, 5_000)],
			},
			input: {
				cgst: [
					line('pe1', '2026-10-02', 6_000, 0),
					line('rev1', '2026-10-30', 0, 500),
					line('so1', '2026-11-20', 0, 5_500),
				],
				sgst: [line('pe1', '2026-10-02', 6_000, 0), line('so1', '2026-11-20', 0, 6_000)],
				igst: [],
			},
			setOff: new Set(['so1', 'ch1']),
			inputOpening: { cgst: 100, sgst: 0, igst: 0 },
			in2b: { '2026-10': { cgst: 5_900, sgst: 6_000, igst: 0 }, '2026-11': null },
		});
		expect(rows).toEqual([
			{
				month: '2026-10',
				output: { cgst: 8_000, sgst: 9_000, igst: 0, total: 17_000 },
				input: { cgst: 6_000, sgst: 6_000, igst: 0, total: 12_000 },
				reversed: { cgst: 500, sgst: 0, igst: 0, total: 500 },
				paidInCashPaise: 0,
				carried: { cgst: 5_600, sgst: 6_000, igst: 0, total: 11_600 },
				in2b: { cgst: 5_900, sgst: 6_000, igst: 0, total: 11_900 },
			},
			{
				month: '2026-11',
				output: { cgst: 0, sgst: 0, igst: 5_000, total: 5_000 },
				input: { cgst: 0, sgst: 0, igst: 0, total: 0 },
				reversed: { cgst: 0, sgst: 0, igst: 0, total: 0 },
				// ₹160 of set-off against ₹115 of credit used: ₹45 paid in cash.
				paidInCashPaise: 4_500,
				carried: { cgst: 100, sgst: 0, igst: 0, total: 100 },
				in2b: null,
			},
		]);
	});

	it('is a row of nothing for a month with no entries and no 2B', () => {
		expect(
			gstByMonth({
				months: ['2026-12'],
				output: none,
				input: none,
				setOff: new Set(),
				inputOpening: { cgst: 0, sgst: 0, igst: 0 },
				in2b: {},
			})[0],
		).toMatchObject({ output: { total: 0 }, paidInCashPaise: 0, in2b: null });
	});
});
