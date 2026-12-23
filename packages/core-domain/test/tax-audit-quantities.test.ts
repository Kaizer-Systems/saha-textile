import { describe, expect, it } from 'vitest';

import { clause35Rows, taxAuditApplies } from '../src/reports/tax-audit-quantities';

/** Form 3CD clause 35: the quantities of goods traded, and whether a tax audit applies on RS-LIMITS's limits. */

describe('whether a tax audit applies (s.44AB, RS-LIMITS)', () => {
	it('reads the turnover against the lower limit, the higher one turning on the cash share between them', () => {
		expect(taxAuditApplies(9_000_000, 10_000_000, 100_000_000)).toBe('no');
		expect(taxAuditApplies(10_000_000, 10_000_000, 100_000_000)).toBe('no');
		expect(taxAuditApplies(25_000_000, 10_000_000, 100_000_000)).toBe('depends_on_cash_share');
		expect(taxAuditApplies(150_000_000, 10_000_000, 100_000_000)).toBe('yes');
		expect(taxAuditApplies(25_000_000, 10_000_000, null)).toBe('yes');
		expect(taxAuditApplies(25_000_000, null, null)).toBe('no_rule_data');
	});
});

describe('the quantities of goods traded (clause 35)', () => {
	const items = new Map([
		['v1', { productId: 'p_saree', title: 'Banarasi saree', soldBy: 'piece' as const }],
		['v2', { productId: 'p_saree', title: 'Banarasi saree', soldBy: 'piece' as const }],
		['v3', { productId: 'p_cloth', title: 'Cotton cloth', soldBy: 'metre' as const }],
	]);
	const move = (variantId: string, source: string, inUnits: number, outUnits = 0) => ({
		variantId,
		source,
		inUnits,
		outUnits,
	});

	it('adds an item’s variants up, each source to its column, shortages and excesses apart', () => {
		const rows = clause35Rows({
			items,
			opening: new Map([
				['v1', 10],
				['v2', 5],
				['v3', 400],
				['v_gone', 9],
			]),
			closing: new Map([
				['v1', 12],
				['v2', 3],
				['v3', 250],
				['v_gone', 10],
			]),
			movements: [
				move('v1', 'purchase_invoice', 20),
				move('v1', 'purchase_return', 0, 2),
				move('v1', 'order_placed', 0, 18),
				move('v1', 'order_cancelled', 3),
				move('v1', 'return_restocked', 1),
				move('v2', 'stock_count', 1, 3),
				move('v2', 'manual_adjustment', 0, 1),
				move('v2', 'opening_stock', 1),
				move('v3', 'order_placed', 0, 150),
				move('v3', 'transfer', 40, 40),
				move('v3', 'hold', 0, 0),
				move('v3', 'system_migration', 0, 5),
				move('v_gone', 'purchase_invoice', 1),
			],
		});
		expect(rows).toEqual(
			[
				{
					productId: 'p_saree',
					title: 'Banarasi saree',
					soldBy: 'piece',
					opening: 15,
					openingLoaded: 1,
					purchases: 20,
					purchaseReturns: 2,
					sales: 15,
					salesReturns: 1,
					shortage: 4,
					excess: 1,
					other: 0,
					closing: 15,
				},
				{
					productId: 'p_cloth',
					title: 'Cotton cloth',
					soldBy: 'metre',
					opening: 400,
					openingLoaded: 0,
					purchases: 0,
					purchaseReturns: 0,
					sales: 150,
					salesReturns: 0,
					shortage: 0,
					excess: 0,
					other: -5,
					closing: 250,
				},
			].sort((a, b) => a.title.localeCompare(b.title)),
		);
		// Two items of one name keep their own rows.
		const twins = clause35Rows({
			items: new Map([
				['a', { productId: 'p_b', title: 'Saree', soldBy: 'piece' as const }],
				['b', { productId: 'p_a', title: 'Saree', soldBy: 'piece' as const }],
			]),
			opening: new Map([
				['a', 1],
				['b', 1],
			]),
			closing: new Map(),
			movements: [],
		});
		expect(twins.map((r) => r.productId)).toEqual(['p_a', 'p_b']);
	});
});
