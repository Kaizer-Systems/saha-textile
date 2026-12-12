import { describe, expect, it } from 'vitest';

import { type CaroCountLine, caroClasses, ledgersUnderGroups, mostOwed } from '../src/reports/caro-stock';

/** RS-CARO `caro_inventory_discrepancy` as the data gives it (the caller reads it on the year's last day). */
const LINE = 10;

/**
 * CARO 2020 clause 3(ii)(a): physical verification of stock, with discrepancies of 10% or more in aggregate for a class
 * of inventory reported. Pieces and fabric by the metre (kept in tenths) are separate classes and never add together.
 */

const piece = (expected: number | null, counted: number | null, valueINR: number | null = null): CaroCountLine => ({
	soldBy: 'piece',
	expected,
	counted,
	valueINR,
});
const metre = (expected: number | null, counted: number | null, valueINR: number | null = null): CaroCountLine => ({
	soldBy: 'metre',
	expected,
	counted,
	valueINR,
});

describe('stock verification under CARO 3(ii)(a)', () => {
	it('draws the line where the rule data puts it, and flags nothing with none in force', () => {
		expect(caroClasses([piece(100, 95)], 5)[0]?.reportable).toBe(true);
		expect(caroClasses([piece(100, 95)], LINE)[0]?.reportable).toBe(false);
		expect(caroClasses([piece(100, 50), piece(0, 2)], null).map((c) => c.reportable)).toEqual([false]);
	});

	it('reports pieces 10% short, and not metres 2.5% short, each class on its own', () => {
		expect(
			caroClasses(
				[piece(60, 55, -1_250.5), metre(120, 117, -45), piece(40, 35, null), metre(80, 78, -30.25)],
				LINE,
			),
		).toEqual([
			{
				soldBy: 'piece',
				bookQty: 100,
				countedQty: 90,
				differenceQty: -10,
				percent: 10,
				differenceINR: -1_250.5,
				reportable: true,
			},
			{
				soldBy: 'metre',
				bookQty: 200,
				countedQty: 195,
				differenceQty: -5,
				percent: 2.5,
				differenceINR: -75.25,
				reportable: false,
			},
		]);
	});

	it('reports a surplus as well as a shortage', () => {
		expect(caroClasses([piece(100, 112, 3_600)], LINE)[0]).toMatchObject({
			differenceQty: 12,
			percent: 12,
			reportable: true,
		});
	});

	it('nets shortages against surpluses within a class', () => {
		expect(caroClasses([piece(50, 40), piece(50, 58)], LINE)[0]).toMatchObject({
			differenceQty: -2,
			percent: 2,
			reportable: false,
		});
	});

	it('keeps the share to one decimal, just under the line not reported', () => {
		expect(caroClasses([piece(3, 2)], LINE)[0]?.percent).toBe(33.3);
		expect(caroClasses([piece(1_000, 901)], LINE)[0]).toMatchObject({ percent: 9.9, reportable: false });
	});

	it('reports any difference where the books held nothing, with no share', () => {
		expect(caroClasses([piece(0, 3, 900)], LINE)).toEqual([
			{
				soldBy: 'piece',
				bookQty: 0,
				countedQty: 3,
				differenceQty: 3,
				percent: null,
				differenceINR: 900,
				reportable: true,
			},
		]);
		expect(caroClasses([metre(0, 0)], LINE)[0]).toMatchObject({ percent: null, reportable: false });
	});

	it('leaves out lines not counted or not in the books, and a class with none left', () => {
		expect(caroClasses([piece(10, null), piece(null, 4), metre(20, 20)], LINE)).toEqual([
			{
				soldBy: 'metre',
				bookQty: 20,
				countedQty: 20,
				differenceQty: 0,
				percent: 0,
				differenceINR: 0,
				reportable: false,
			},
		]);
		expect(caroClasses([], LINE)).toEqual([]);
	});

	it('adds the value of the difference to the paisa', () => {
		expect(caroClasses([piece(10, 9, 10.126), piece(10, 9, 0.004)], LINE)[0]?.differenceINR).toBe(10.13);
	});

	it('judges the 10% line on the share itself, not the share as rounded for the screen', () => {
		// 249 short of 2,500 is 9.96%: shown as 10.0, still under the line.
		expect(caroClasses([piece(2_500, 2_251)], LINE)[0]).toMatchObject({ percent: 10, reportable: false });
		expect(caroClasses([piece(2_500, 2_250)], LINE)[0]).toMatchObject({ percent: 10, reportable: true });
	});
});

describe('CARO’s applicability figures from the books', () => {
	it('finds the ledgers under the groups named by system key, however deep, and none under a group that is gone', () => {
		const chart = {
			groups: [
				{ id: 'g_cap', parentId: null, systemKey: 'share_capital' },
				{ id: 'g_cap_eq', parentId: 'g_cap', systemKey: null },
				{ id: 'g_other', parentId: null, systemKey: 'current_assets' },
				{ id: 'g_lost', parentId: 'g_gone', systemKey: null },
			],
			ledgers: [
				{ id: 'led_equity', groupId: 'g_cap_eq' },
				{ id: 'led_cap', groupId: 'g_cap' },
				{ id: 'led_cash', groupId: 'g_other' },
				{ id: 'led_lost', groupId: 'g_lost' },
			],
		};
		expect(ledgersUnderGroups(chart, ['share_capital'])).toEqual(['led_equity', 'led_cap']);
		expect(ledgersUnderGroups(chart, [])).toEqual([]);
	});

	it('finds the most owed at the end of any day, never below nought', () => {
		// ₹50 lakh owed at the start; ₹80 lakh more drawn on 10 June, ₹1.2 crore repaid on 1 July.
		const lines = [
			{ date: '2026-06-10', debitPaise: 0, creditPaise: 800_000_000 },
			{ date: '2026-07-01', debitPaise: 1_200_000_000, creditPaise: 0 },
			{ date: '2026-06-10', debitPaise: 100_000_000, creditPaise: 0 },
		];
		expect(mostOwed(-500_000_000, lines)).toBe(1_200_000_000);
		expect(mostOwed(100, [])).toBe(0);
	});
});
