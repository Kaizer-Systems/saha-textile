import { describe, expect, it } from 'vitest';

import {
	adjustmentRefusal,
	ageingBandOf,
	fifoDraw,
	latestKnownCostINR,
	layersValue,
	oldestPieceDays,
	onHandValue,
	reorderSuggestion,
	soldByChangeProblem,
	stepperStep,
	type CostLayerFact,
} from '../src/purchasing/stock-rules';

const facts = { onHand: 10, held: 2, reserved: 3 };
const refusal = (over: Partial<Parameters<typeof adjustmentRefusal>[0]>) =>
	adjustmentRefusal({ action: 'add', quantity: 1, facts, soldBy: 'piece', hold: null, tracked: true, ...over });
const layer = (id: string, receivedAt: string, quantityRemaining: number, unitCostINR = 100): CostLayerFact => ({
	id,
	receivedAt,
	quantityRemaining,
	unitCostINR,
});

describe('what pieces found over are valued at', () => {
	const from = (sourceType: string, day: string, unitCostINR: number) => ({
		sourceType,
		receivedAt: day,
		unitCostINR,
	});

	it('takes the newest cost, and passes pieces found before any cost was known', () => {
		const bill = from('purchase_invoice', '2026-05-12', 1_200);
		const found = from('manual_adjustment', '2026-05-13', 0);
		expect(latestKnownCostINR([bill, found])).toBe(1_200);
		expect(latestKnownCostINR([bill, found, from('manual_adjustment', '2026-05-14', 1_250)])).toBe(1_250);
		// Goods billed at nothing are known to have cost nothing.
		expect(latestKnownCostINR([bill, from('purchase_invoice', '2026-05-20', 0)])).toBe(0);
		expect(latestKnownCostINR([found])).toBe(0);
		expect(latestKnownCostINR([])).toBe(0);
	});
});

describe('stock adjustments: what is refused', () => {
	it('refuses untracked items and quantities of nothing', () => {
		expect(refusal({ tracked: false })).toEqual({
			code: 'adjust_untracked',
			detail: 'This item does not keep stock.',
		});
		expect(refusal({ quantity: 0 })).toEqual({
			code: 'adjust_quantity_zero',
			detail: 'The quantity must be more than 0.',
		});
	});

	const closed = { code: 'adjust_hold_closed', detail: 'That hold is no longer open.' };
	const over = {
		code: 'adjust_over_hold',
		detail: 'Only 2 is held there.',
		values: { heldQty: 2, soldBy: 'piece' },
	};

	it('releases only from an open hold, no more than it holds', () => {
		expect(refusal({ action: 'release' })).toEqual(closed);
		expect(refusal({ action: 'release', hold: { quantity: 2, status: 'closed' } })).toEqual(closed);
		expect(refusal({ action: 'release', quantity: 3, hold: { quantity: 2, status: 'open' } })).toEqual(over);
		expect(refusal({ action: 'release', quantity: 2, hold: { quantity: 2, status: 'open' } })).toBeNull();
	});

	it('holds only what is free', () => {
		expect(refusal({ action: 'hold', quantity: 9 })).toEqual({
			code: 'adjust_hold_over_free',
			detail: 'Only 5 is free to hold.',
			values: { freeQty: 5, soldBy: 'piece' },
		});
		expect(refusal({ action: 'hold', quantity: 5 })).toBeNull();
	});

	it('removes from an open hold within it, or from free stock', () => {
		expect(refusal({ action: 'remove', hold: { quantity: 2, status: 'void' } })).toEqual(closed);
		expect(refusal({ action: 'remove', quantity: 3, hold: { quantity: 2, status: 'open' } })).toEqual(over);
		expect(refusal({ action: 'remove', quantity: 2, hold: { quantity: 2, status: 'open' } })).toBeNull();
		expect(refusal({ action: 'remove', quantity: 4 })).toBeNull();
	});

	it('says what keeps the rest: paid orders, held pieces, or only what is in stock', () => {
		expect(refusal({ action: 'remove', quantity: 90, soldBy: 'metre' })).toEqual({
			code: 'adjust_orders_need',
			detail: 'Only 0.5 m can come out: paid orders need 0.3 m.',
			values: { freeQty: 5, reservedQty: 3, soldBy: 'metre' },
		});
		expect(refusal({ action: 'remove', quantity: 9, facts: { onHand: 10, held: 2, reserved: 0 } })).toEqual({
			code: 'adjust_held_first',
			detail: 'Only 8 is free; release held pieces first or write off from Held stock.',
			values: { freeQty: 8, heldQty: 2, soldBy: 'piece' },
		});
		expect(refusal({ action: 'remove', quantity: 1, facts: { onHand: 0, held: 0, reserved: 0 } })).toEqual({
			code: 'adjust_over_stock',
			detail: 'Only 0 is in stock.',
			values: { freeQty: 0, soldBy: 'piece' },
		});
	});
});

describe('stock value and age', () => {
	it('stops drawing once enough is taken, and values what is left newest first', () => {
		const layers = [
			layer('old', '2026-01-01', 5, 100),
			layer('new', '2026-06-01', 5, 120),
			layer('empty', '2026-02-01', 0),
		];
		expect(fifoDraw(layers, 3, 'piece')).toMatchObject({ valueINR: 300, uncosted: 0, parts: [{ layerId: 'old' }] });
		expect(fifoDraw(layers, 25, 'metre').breakdown).toBe('0.5 m at ₹1,000 / m + 0.5 m at ₹1,200 / m');
		expect(onHandValue(layers, 3)).toEqual({ valueINR: 360, uncosted: 0 });
		expect(layersValue(layers)).toBe(1100);
	});

	it('counts the oldest open layer’s age, whatever order the layers come in', () => {
		const layers = [
			layer('b', '2026-06-01', 1),
			layer('a', '2026-01-01T10:00:00Z', 1),
			layer('c', '2026-08-01', 1),
		];
		expect(oldestPieceDays(layers, '2026-01-11')).toBe(10);
		expect(oldestPieceDays([layer('x', '2026-01-01', 0)], '2026-01-11')).toBeNull();
	});

	it('places every age in its band', () => {
		expect([0, 90, 91, 365, 366, 2000].map(ageingBandOf)).toEqual([0, 0, 1, 2, 3, 3]);
	});
});

describe('reorders, steppers and sold-by changes', () => {
	it('suggests half-metre steps for fabric, at least a metre', () => {
		expect(reorderSuggestion({ free: 0, lowLevel: null, soldLast60: 60, soldBy: 'metre' })).toMatchObject({
			listed: true,
			suggested: 45,
		});
		expect(reorderSuggestion({ free: 500, lowLevel: null, soldLast60: 6, soldBy: 'metre' }).suggested).toBe(10);
	});

	it('steps metres by half a metre and pieces by one', () => {
		expect(stepperStep('metre')).toBe(5);
		expect(stepperStep('piece')).toBe(1);
	});

	it('keeps sold-by while stock, history or orders count in it, and lets an unused product change', () => {
		const change = (over: Partial<Parameters<typeof soldByChangeProblem>[0]>) =>
			soldByChangeProblem({
				from: 'piece',
				to: 'metre',
				hasStock: false,
				hasMovements: false,
				hasOrders: false,
				...over,
			});
		expect(change({ to: 'piece' })).toBeNull();
		expect(change({})).toBeNull();
		expect(change({ hasStock: true })?.detail).toBe('Sold by stays piece: it has stock, all counted in that unit.');
		expect(change({ hasMovements: true })?.detail).toMatch(/it has stock history/);
		expect(change({ from: 'metre', to: 'piece', hasOrders: true })?.detail).toBe(
			'Sold by stays metre: it has orders, all counted in that unit.',
		);
	});
});
