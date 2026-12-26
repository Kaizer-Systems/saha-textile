import type { Order, OrderLine } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { piecesKept } from '../src';

const row = (over: Partial<OrderLine>) =>
	({ lineId: 'line_1', productId: 'p1', variationId: null, quantity: 1, held: true, ...over }) as OrderLine;
const order = (...lines: OrderLine[]): Pick<Order, 'lines'> => ({ lines });

describe('the pieces orders keep in stock', () => {
	it('counts every line that keeps pieces, of all the orders, by its product and variation', () => {
		const orders = [
			order(row({ quantity: 2 }), row({ lineId: 'line_2', productId: 'p2', variationId: 'v2' })),
			order(row({ lineId: 'line_9', variationId: undefined })),
		];
		expect(piecesKept(orders)).toEqual([
			{ productId: 'p1', variationId: null, quantity: 2 },
			{ productId: 'p2', variationId: 'v2', quantity: 1 },
			{ productId: 'p1', variationId: null, quantity: 1 },
		]);
	});

	it('leaves out a set’s own line and a line that keeps nothing any more', () => {
		const kept = order(
			row({ held: false, productId: 'set', role: 'bundle' }),
			row({ lineId: 'line_1~a', productId: 'blouse', variationId: 'b1' }),
			row({ lineId: 'line_3', held: false }),
		);
		expect(piecesKept([kept])).toEqual([{ productId: 'blouse', variationId: 'b1', quantity: 1 }]);
		expect(piecesKept([])).toEqual([]);
	});
});
