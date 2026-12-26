import type { OrderLine } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { ReturnableAtSale } from '../src/orders/returnable-at-sale';

/** Owner decision H2: an order line freezes at purchase whether the buyer may return it. */

const line = (lineId: string, productId: string, over: Partial<OrderLine> = {}) =>
	({ lineId, productId, sku: lineId, quantity: 1, ...over }) as OrderLine;

function setup(products: Record<string, { returnable: boolean | null; categoryIds: string[] }>) {
	const findProduct = vi.fn(async (id: string) => products[id] ?? null);
	const service = new ReturnableAtSale(
		{ findById: findProduct } as never,
		{
			findById: async (id: string) => (id === 'cat_blouse' ? { returnable: false } : { returnable: true }),
		} as never,
	);
	return { service, findProduct };
}

describe('whether the buyer may return a line, frozen as it is sold', () => {
	it('gives each line its own product’s answer: the product’s word first, else its category’s', async () => {
		const { service } = setup({
			p_saree: { returnable: null, categoryIds: ['cat_saree'] },
			p_blouse: { returnable: null, categoryIds: ['cat_blouse'] },
			p_sale: { returnable: false, categoryIds: ['cat_saree'] },
		});
		const lines = await service.onLines([line('a', 'p_saree'), line('b', 'p_blouse'), line('c', 'p_sale')]);
		expect(lines.map((row) => [row.lineId, row.returnable])).toEqual([
			['a', true],
			['b', false],
			['c', false],
		]);
	});

	it('reads a product once however many of its lines are sold', async () => {
		const { service, findProduct } = setup({ p_saree: { returnable: false, categoryIds: [] } });
		const lines = await service.onLines([line('a', 'p_saree'), line('b', 'p_saree', { role: 'free' })]);
		expect(lines.map((row) => row.returnable)).toEqual([false, false]);
		expect(findProduct.mock.calls).toEqual([['p_saree', 'admin']]);
	});

	it('answers for a product deleted meanwhile as for one that says nothing', async () => {
		const { service } = setup({ p_plain: { returnable: null, categoryIds: [] } });
		const [gone, plain] = await service.onLines([line('a', 'p_gone'), line('b', 'p_plain')]);
		expect(gone?.returnable).toBe(plain?.returnable);
	});
});
