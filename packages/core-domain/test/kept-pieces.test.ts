import type { Order, OrderLine } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { piecesKeptFor } from '../src';

const row = (over: Partial<OrderLine>) =>
	({ lineId: 'line_1', productId: 'p1', variationId: null, quantity: 1, held: true, ...over }) as OrderLine;
const order = (...lines: OrderLine[]): Pick<Order, 'lines'> => ({ lines });
const bagLine = (id: string, quantity = 1, variationId: string | null = null) => ({ id, variationId, quantity });

describe('the pieces an unpaid order keeps for the bag it was made from', () => {
	it('counts a line as it was, by its product and variation', () => {
		const kept = order(row({ quantity: 2 }), row({ lineId: 'line_2', productId: 'p2', variationId: 'v2' }));
		expect(piecesKeptFor(kept, [bagLine('line_1', 2), bagLine('line_2', 1, 'v2')])).toEqual([
			{ productId: 'p1', variationId: null, quantity: 2 },
			{ productId: 'p2', variationId: 'v2', quantity: 1 },
		]);
	});

	it('leaves out a line that changed, left the bag, or keeps nothing any more', () => {
		const kept = order(
			row({}),
			row({ lineId: 'line_2', variationId: 'v2' }),
			row({ lineId: 'line_3' }),
			row({ lineId: 'line_4', held: false }),
		);
		const bag = [bagLine('line_1', 2), bagLine('line_2', 1, 'v9'), bagLine('line_4')];
		expect(piecesKeptFor(kept, bag)).toEqual([]);
	});

	it('counts a set by its pieces and a product with its free item, not by the set’s own line', () => {
		const kept = order(
			row({ held: false, productId: 'set', role: 'bundle' }),
			row({ lineId: 'line_1~a', productId: 'blouse', variationId: 'b1' }),
			row({ lineId: 'line_1~a~free', productId: 'pin', variationId: undefined }),
			row({ lineId: null, productId: 'p9' }),
		);
		expect(piecesKeptFor(kept, [bagLine('line_1')])).toEqual([
			{ productId: 'blouse', variationId: 'b1', quantity: 1 },
			{ productId: 'pin', variationId: null, quantity: 1 },
		]);
		expect(piecesKeptFor(kept, [bagLine('line_1', 3)])).toEqual([]);
	});
});
