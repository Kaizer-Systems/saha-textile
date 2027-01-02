import { describe, expect, it, vi } from 'vitest';

import { openingStockData, stockCountData } from '../src/documents/record-prints';
import { StockPrints } from '../src/purchasing/stock-prints';

// The print builders belong to the documents chunk; here only what StockPrints hands them is checked.
vi.mock('../src/documents/record-prints', () => ({
	openingStockData: vi.fn(() => ({ doc: 'openingStock' })),
	stockCountData: vi.fn(() => ({ doc: 'stockCount' })),
}));
vi.mock('../src/documents/document-previews', () => ({
	previewDocument: () => ({ seller: { name: 'Saha Textile', lines: [] } }),
}));

const seller = { name: 'Saha Textile', lines: [] };
const formats = {
	sellerOf: vi.fn(async () => seller),
	renderActive: vi.fn(async () => new Uint8Array([1])),
};
const count = { id: 'sc_1', number: 'SC/26-27/000001', locationId: 'loc_gar', postedAt: null as string | null };
const load = {
	id: 'os_1',
	number: 'OS/26-27/000001',
	postedAt: '2026-11-19T05:00:00.000Z',
	rows: [{ sku: 'SAR-1' }, { sku: 'SAR-2' }, { sku: 'SAR-3' }],
};
const prints = (loads: unknown[] = [load]) =>
	new StockPrints(
		{
			bySku: async (skus: string[]) =>
				new Map(
					[
						[
							'SAR-1',
							{ sku: 'SAR-1', title: { en: 'Baluchari' }, optionsLabel: 'maroon', soldBy: 'piece' },
						],
						['SAR-2', { sku: 'SAR-2', title: { bn: 'বালুচরী' }, optionsLabel: '', soldBy: 'piece' }],
						['SAR-3', { sku: 'SAR-3', title: {}, optionsLabel: '', soldBy: 'metre' }],
					].filter(([sku]) => skus.includes(sku as string)) as never,
				),
		} as never,
		{ list: async () => loads } as never,
		{ get: async () => count } as never,
		formats as never,
	);

describe('stock prints', () => {
	it('prints the count as the reader may see it, named by its number', async () => {
		const file = await prints().countSheet('sc_1', undefined);
		expect(file.fileName).toBe('stock-count-SC-26-27-000001.pdf');
		expect(stockCountData).toHaveBeenCalledWith(count, seller);
		expect(formats.renderActive).toHaveBeenLastCalledWith('stockCount', { doc: 'stockCount' });
		// Locations brief §9b: the count's own location; a sheet printed while counting is no posted paper.
		const sheet = { doc: 'stockCount', id: 'sc_1', locationId: 'loc_gar' };
		expect(formats.sellerOf).toHaveBeenLastCalledWith({ ...sheet, issuedAt: null });
		count.postedAt = '2026-11-20T05:00:00.000Z';
		await prints().countSheet('sc_1', undefined);
		count.postedAt = null;
		expect(formats.sellerOf).toHaveBeenLastCalledWith({ ...sheet, issuedAt: '2026-11-20T05:00:00.000Z' });
	});

	it('prints an opening-stock load with its own location, or the default one for a load that kept none (§9b)', async () => {
		await prints([{ ...load, locationId: 'loc_mad' }]).openingStock('os_1', undefined);
		expect(formats.sellerOf).toHaveBeenLastCalledWith({
			doc: 'openingStock',
			id: 'os_1',
			locationId: 'loc_mad',
			issuedAt: load.postedAt,
		});
		await prints().openingStock('os_1', undefined);
		expect(formats.sellerOf).toHaveBeenLastCalledWith({
			doc: 'openingStock',
			id: 'os_1',
			locationId: null,
			issuedAt: load.postedAt,
		});
	});

	it('names each opening-stock item in English, another language or by its SKU, with cost only for stock.cost', async () => {
		const file = await prints().openingStock('os_1', { permissions: ['stock.cost'] } as never);
		expect(file.fileName).toBe('opening-stock-OS-26-27-000001.pdf');
		expect(openingStockData).toHaveBeenLastCalledWith(
			load,
			new Map([
				['SAR-1', { title: 'Baluchari · maroon', soldBy: 'piece' }],
				['SAR-2', { title: 'বালুচরী', soldBy: 'piece' }],
				['SAR-3', { title: 'SAR-3', soldBy: 'metre' }],
			]),
			true,
			seller,
		);
		await prints().openingStock('os_1', undefined);
		expect(vi.mocked(openingStockData).mock.lastCall?.[2]).toBe(false);
	});

	it('names an item as the load kept it, and asks today only for one from before it was kept', async () => {
		const item = { title: 'Baluchari, as it was', optionsLabel: 'red', soldBy: 'metre' };
		const kept = { ...load, rows: [{ sku: 'SAR-1', item }, { sku: 'SAR-2' }] };
		await prints([kept]).openingStock('os_1', undefined);
		expect(vi.mocked(openingStockData).mock.lastCall?.[1]).toEqual(
			new Map([
				['SAR-1', { title: 'Baluchari, as it was · red', soldBy: 'metre' }],
				['SAR-2', { title: 'বালুচরী', soldBy: 'piece' }],
			]),
		);
	});

	it('says a load it can’t find is missing', async () => {
		await expect(prints([]).openingStock('os_9', undefined)).rejects.toThrow('Opening stock not found');
	});
});
