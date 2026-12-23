import { describe, expect, it } from 'vitest';

import { MoneyHeldRow, WorklistRow } from '../src';

/** Order to Invoice round 4 (approved 23 Dec 2026): held money's rows and the Worklist's Orders tab. */
describe('held money rows', () => {
	it('reads a held-money row with its pieces, the part already used and how the buyer paid', () => {
		const row = MoneyHeldRow.parse({
			orderId: 'ord_1',
			orderNumber: 'ST-2612-198433',
			buyerName: 'Ananya Sen',
			amountINR: 300,
			since: '2026-12-09T10:45:00.000Z',
			usedOn: [
				{ orderId: 'ord_2', orderNumber: 'ST-2612-204417', amountINR: 1800, at: '2026-12-11T10:00:00.000Z' },
			],
			pieces: [{ title: 'Blush Pink Georgette Saree', quantity: 1, reason: 'stained', comment: '' }],
			via: null,
		});
		expect(row.usedOn[0]?.amountINR).toBe(1800);
		expect(() => MoneyHeldRow.parse({ ...row, pieces: [{ ...row.pieces[0], reason: 'lost' }] })).toThrow();
	});

	it('takes the Orders tab and its two kinds on the Worklist', () => {
		const row = WorklistRow.parse({
			id: 'money_held:ord_1',
			kind: 'money_held',
			needs: 'check',
			area: 'orders',
			params: { amount: '2,100' },
			askedBy: null,
			since: '2026-12-22T00:52:00.000Z',
			open: { path: ['/order/details', 'ord_1'], query: { show: 'held' } },
			answerable: false,
		});
		expect([row.kind, row.area]).toEqual(['money_held', 'orders']);
		expect(
			WorklistRow.parse({ ...row, id: 'order_waiting:ord_2', kind: 'order_waiting', needs: 'approve' }).kind,
		).toBe('order_waiting');
	});
});
