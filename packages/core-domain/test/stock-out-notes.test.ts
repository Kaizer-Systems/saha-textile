import type { OrderLine, StockOutRow } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	cantGoStock,
	heldMoneyPayment,
	noteCounts,
	noteLines,
	noteOutcomes,
	noteReady,
	noteRows,
	partOfLine,
} from '../src/orders/stock-out-notes';

const line = (lineId: string | undefined, more: Partial<OrderLine> = {}) =>
	({
		lineId,
		sku: `S-${lineId}`,
		quantity: 1,
		role: 'product',
		lineTotalINR: 2100,
		couponINR: 0,
		...more,
	}) as OrderLine;
const row = (rowId: string, lineId: string, more: Partial<StockOutRow> = {}): StockOutRow => ({
	rowId,
	lineId,
	variantId: `v-${lineId}`,
	quantity: 1,
	check: 'good',
	reason: null,
	comment: '',
	photoAssetIds: [],
	outcome: null,
	checkedBy: null,
	checkedAt: null,
	...more,
});

describe('the stock-out note (Order to Invoice brief, approved 22 Dec 2026)', () => {
	it('lists the pieces that go from a place, one still being made included (OS-02)', () => {
		const order = {
			shipsFromLocationId: 'bar',
			lines: [
				line('a'),
				line('b', { fromLocationId: 'mad' }),
				line('set', { role: 'bundle' }),
				line('m', { madeToOrder: true }),
				line(undefined),
			],
		};
		expect(noteLines(order, 'bar').map((l) => l.lineId)).toEqual(['a', 'm']);
		expect(noteLines(order, 'mad').map((l) => l.lineId)).toEqual(['b']);
	});

	it('makes one row per piece, and one for a metre cut', () => {
		const rows = noteRows(
			[line('a', { quantity: 3 }), line('cloth', { quantity: 25 })],
			(l) => l.lineId === 'cloth',
		);
		expect(rows).toEqual([
			{ rowId: 'a~1', lineId: 'a', quantity: 1 },
			{ rowId: 'a~2', lineId: 'a', quantity: 1 },
			{ rowId: 'a~3', lineId: 'a', quantity: 1 },
			{ rowId: 'cloth~1', lineId: 'cloth', quantity: 25 },
		]);
	});

	it('counts checks and is ready only when every piece is decided', () => {
		const rows = [
			row('1', 'a'),
			row('2', 'b'),
			row('3', 'c', { check: 'cant_go', reason: 'damaged', comment: 'Tear near border' }),
		];
		expect(noteCounts(rows)).toEqual({ checked: 3, good: 2, cantGo: 1, of: 3 });
		expect(noteReady(rows)).toBe(true);
		expect(noteReady([row('1', 'a', { check: 'unchecked' })])).toBe(false);
		expect(noteReady([row('1', 'a', { check: 'cant_go' })])).toBe(false);
		expect(noteReady([row('1', 'a', { check: 'cant_go', reason: 'other', comment: ' ' })])).toBe(false);
		expect(noteReady([row('1', 'a', { check: 'cant_go', reason: 'other', comment: 'Wrong colour' })])).toBe(true);
		expect(noteReady([])).toBe(false);
	});

	it('holds a damaged piece, sends one with an unclear fault for a check, and takes a missing one off', () => {
		expect(cantGoStock('damaged')).toBe('hold_damaged');
		expect(cantGoStock('stained')).toBe('hold_damaged');
		expect(cantGoStock('other')).toBe('hold_check');
		expect(cantGoStock('missing')).toBe('remove_missing');
		expect(cantGoStock('wrong_item')).toBe('remove_missing');
	});

	it('works out each line: pieces on the invoice, left out and swapped', () => {
		const outcomes = noteOutcomes([
			row('a~1', 'a'),
			row('a~2', 'a', { check: 'cant_go', reason: 'stained', outcome: 'swap', comment: 'Spot' }),
			row('b~1', 'b'),
			row('b~2', 'b'),
			row('b~3', 'b', { check: 'cant_go', reason: 'damaged', outcome: 'leave_out', comment: 'Pulled thread' }),
		]);
		expect(outcomes).toEqual([
			{
				lineId: 'a',
				invoiced: 2,
				leftOut: [],
				swapped: [{ quantity: 1, reason: 'stained', comment: 'Spot', rowId: 'a~2' }],
			},
			{
				lineId: 'b',
				invoiced: 2,
				leftOut: [{ quantity: 1, reason: 'damaged', comment: 'Pulled thread', rowId: 'b~3' }],
				swapped: [],
			},
		]);
	});

	it('shares a line’s money by quantity to the paisa', () => {
		const three = line('b', { quantity: 3, lineTotalINR: 5400, couponINR: 100.01 });
		expect(partOfLine(three, 2)).toBe(3533.33);
		expect(partOfLine(three, 3)).toBe(5299.99);
		expect(partOfLine(line('x', { couponINR: undefined }), 1)).toBe(2100);
	});
});

describe('held money used on a new order (picture 4)', () => {
	it('is a received rupee payment naming the order it came from', () => {
		expect(
			heldMoneyPayment({
				id: 'pay_2',
				order: { id: 'ord_b' },
				from: { id: 'ord_a', orderNumber: 'ST-2612-257560' },
				amountINR: 2100,
				receiptNumber: 'RC/26-27/000009',
				receivedOn: '2026-12-22',
				recordedBy: 'adm_1',
				at: '2026-12-22T01:00:00.000Z',
			}),
		).toEqual(
			expect.objectContaining({
				orderId: 'ord_b',
				method: 'heldMoney',
				state: 'received',
				amountINR: 2100,
				currency: 'INR',
				amount: 2100,
				reference: 'ST-2612-257560',
				receiptNumber: 'RC/26-27/000009',
				from: { orderId: 'ord_a', orderNumber: 'ST-2612-257560' },
			}),
		);
	});
});
