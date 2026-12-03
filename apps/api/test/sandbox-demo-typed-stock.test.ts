import { describe, expect, it, vi } from 'vitest';

import { typedStockOn, type TypedStockModels } from '../src/sandbox/demo-typed-stock';

const query = <T>(value: T) => ({ lean: () => ({ exec: async () => value }), exec: async () => value });

function models(variants: unknown[], products: unknown[], ledger: string[] = [], layers: string[] = []) {
	const writes: Array<{ filter: object; update: object }> = [];
	const write = (filter: object, update: object) => {
		writes.push({ filter, update });
		return { exec: async () => undefined };
	};
	const given: TypedStockModels = {
		variants: { find: vi.fn(() => query(variants)) as never, updateMany: write, updateOne: write },
		products: { find: vi.fn(() => query(products)) as never },
		ledger: { distinct: vi.fn(() => query(ledger)) as never },
		layers: { distinct: vi.fn(() => query(layers)) as never },
	};
	return { given, writes };
}

describe('the demo catalogue’s typed stock (brief 16.5)', () => {
	it('takes typed quantities off undocumented variants, in metres for fabric, and gives refused ones back', async () => {
		const { given, writes } = models(
			[
				{
					_id: 'v1',
					productId: 'p1',
					sku: 'SAREE-1',
					priceINR: 5000,
					salePriceINR: 4500,
					stock: { quantity: 4, held: 1 },
				},
				{ _id: 'v2', productId: 'p2', sku: 'FABRIC-1', priceINR: 800, stock: { quantity: 25 } },
				{ _id: 'v3', productId: 'p3', sku: 'BUNDLE-1', priceINR: 9000, stock: { quantity: 2 } },
				{ _id: 'v4', productId: 'p1', sku: 'SOLD-1', priceINR: 5000, stock: { quantity: 3 } },
				{ _id: 'v5', productId: 'p1', sku: 'LAYER-1', priceINR: 5000, stock: { quantity: 3 } },
				{ _id: 'v6', productId: 'p9', sku: 'NO-PRODUCT', priceINR: 100 },
			],
			[
				{ _id: 'p1', soldBy: 'piece' },
				{ _id: 'p2', soldBy: 'metre' },
				{ _id: 'p3', type: 'bundle' },
			],
			['v4'],
			['v5'],
		);
		const stock = typedStockOn(given);
		expect(await stock.take()).toEqual([
			{ sku: 'SAREE-1', quantity: 4, sellingINR: 4500 },
			{ sku: 'FABRIC-1', quantity: 2.5, sellingINR: 800 },
			{ sku: 'NO-PRODUCT', quantity: 0, sellingINR: 100 },
		]);
		expect(writes[0]).toEqual({
			filter: { _id: { $in: ['v1', 'v2', 'v6'] } },
			update: { $set: { 'stock.quantity': 0, 'stock.held': 0 } },
		});
		await stock.giveBack(['SAREE-1', 'NO-PRODUCT', 'UNKNOWN']);
		expect(writes.slice(1)).toEqual([
			{ filter: { _id: 'v1' }, update: { $set: { 'stock.quantity': 4, 'stock.held': 1 } } },
			{ filter: { _id: 'v6' }, update: { $set: { 'stock.quantity': 0, 'stock.held': 0 } } },
		]);
	});

	it('changes nothing when every variant already has its documents', async () => {
		const { given, writes } = models(
			[{ _id: 'v1', productId: 'p1', sku: 'S', priceINR: 1, stock: { quantity: 1 } }],
			[],
			['v1'],
		);
		expect(await typedStockOn(given).take()).toEqual([]);
		expect(writes).toEqual([]);
	});
});
