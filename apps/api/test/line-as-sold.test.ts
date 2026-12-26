import type { OrderLine } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { ReturnableAtSale } from '../src/orders/returnable-at-sale';

describe('what every sold line keeps of its product', () => {
	it('is whether it can come back, and that cloth is counted in tenths of a metre', async () => {
		const products: Record<string, object> = {
			p_saree: { returnable: false, soldBy: 'piece', categoryIds: [] },
			p_lining: { returnable: true, soldBy: 'metre', categoryIds: [] },
		};
		const findById = vi.fn(async (id: string) => products[id] ?? null);
		const atSale = new ReturnableAtSale({ findById } as never, { findById: async () => null } as never);
		const line = (productId: string) => ({ productId, sku: productId, quantity: 23 }) as unknown as OrderLine;
		const lines = await atSale.onLines(['p_saree', 'p_lining', 'p_lining', 'p_gone'].map(line));
		expect(lines.map(({ returnable, soldBy }) => [returnable, soldBy])).toEqual([
			[false, undefined],
			[true, 'metre'],
			[true, 'metre'],
			[true, undefined],
		]);
		// Pieces carry no unit at all, and a product is read once however many lines it has.
		expect(lines[0]).not.toHaveProperty('soldBy');
		expect(findById).toHaveBeenCalledTimes(3);
	});
});
