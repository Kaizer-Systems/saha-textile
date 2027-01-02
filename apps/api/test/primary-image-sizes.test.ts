import { MediaAsset, Product, ProductMerchandisingWrite, ProductVariant } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import { CatalogService } from '../src/catalog/catalog.service';
import { changeThrough } from './change-through';
import { mediaJobsInMemory, withItsRow } from './waiting-messages-copy';

type ProductRow = z.output<typeof Product>;

const product = (gallery: string[]): ProductRow =>
	Product.parse({
		id: 'prd_saree',
		type: 'simple',
		sku: 'SR-1',
		title: { en: 'Red Banarasi Saree' },
		slug: 'red-banarasi-saree',
		basePriceINR: 9000,
		status: 'draft',
		media: { gallery, compound: [], altOverrides: {} },
	});

const asset = (id: string, servesAsPrimary: boolean, state: 'ready' | 'queued' = 'ready') =>
	MediaAsset.parse({
		id,
		kind: 'image',
		purpose: 'product',
		originalFormat: 'image/jpeg',
		originalByteSize: 1000,
		width: 1200,
		height: 1600,
		slug: id.replace('_', '-'),
		servesAsPrimary,
		processing: { state },
	});

function harness(gallery: string[], assets: z.output<typeof MediaAsset>[], refused = false) {
	let saved = product(gallery);
	const store = new Map(assets.map((row) => [row.id, row]));
	const jobs: unknown[] = [];
	const change = changeThrough((row: ProductRow) => (saved = row));
	const variant = ProductVariant.parse({
		id: 'var_1',
		productId: 'prd_saree',
		sku: 'SR-1',
		status: 'live',
		optionSelections: [{ attributeCode: 'size', termCode: 'free' }],
		optionSelectionHash: 'size:free',
		priceINR: 9000,
		stock: { quantity: 1 },
	});
	const none = undefined as never;
	const photos = {
		findById: async (id: string) => store.get(id) ?? null,
		findManyByIds: async (ids: string[]) => ids.flatMap((id) => store.get(id) ?? []),
	};
	const follows = mediaJobsInMemory({ enqueue: async (job: unknown) => void jobs.push(job) }, photos);
	const catalog = new CatalogService(
		{
			findById: async () => saved,
			findBySlug: async () => saved,
			change: async (...given: Parameters<typeof change>) => {
				if (refused) throw new Error('the database did not answer');
				return change(...given);
			},
		} as never,
		{ findById: async () => null } as never,
		{ listForProduct: async () => [variant], save: async (row: unknown) => row } as never,
		none,
		none,
		none,
		none,
		none,
		none,
		photos as never,
		none,
		none,
		none,
		none,
		none,
		none,
		follows.service,
	);
	const save = () =>
		catalog.updateMerchandising(
			'prd_saree',
			ProductMerchandisingWrite.parse({
				sku: 'SR-1',
				status: 'disabled',
				featured: false,
				madeToOrder: false,
				estimatedDeliveryText: null,
				lowStockThreshold: null,
				pinnedBadges: [],
				hiddenBadges: [],
				addonPriceINR: null,
				shipping: { weightGrams: 600, lengthCm: null, widthCm: null, heightCm: null },
				hsnCode: '5007',
				variants: [
					{
						id: 'var_1',
						sku: 'SR-1',
						quantity: 1,
						available: true,
						mrpINR: null,
						sellingINR: 9000,
						weightGrams: null,
						lengthCm: null,
						widthCm: null,
						heightCm: null,
						barcode: null,
						hsnCode: null,
					},
				],
			}),
		);
	return { save, jobs, catalog, waits: follows.waiting.rows };
}

describe('main-photo sizes on product save', () => {
	it('asks the worker for them for the first photo alone, whether it is ready or still being made', async () => {
		for (const state of ['ready', 'queued'] as const) {
			const { save, jobs } = harness(
				['med_one', 'med_two'],
				[asset('med_one', false, state), asset('med_two', false)],
			);
			await save();
			expect(jobs).toEqual([withItsRow({ type: 'reprocess', assetId: 'med_one', reason: 'primary' })]);
		}
	});

	it('asks for nothing when the product could not be saved', async () => {
		const { save, jobs, waits } = harness(['med_one'], [asset('med_one', false)], true);
		await expect(save()).rejects.toThrow('the database did not answer');
		expect([jobs, waits.size]).toEqual([[], 0]);
	});

	it('leaves a photo already marked alone', async () => {
		const { save, jobs } = harness(['med_one'], [asset('med_one', true)]);
		await save();
		expect(jobs).toEqual([]);
	});

	it('does nothing for a product with no photos, or one whose photo is gone', async () => {
		for (const gallery of [[], ['med_gone']]) {
			const { save, jobs } = harness(gallery, []);
			await save();
			expect(jobs).toEqual([]);
		}
	});
});

describe('swatch cuts left behind by a save (owner, 22 Nov 2026)', () => {
	it('sends each swatch picture a save dropped to the worker, and none when the values keep theirs', async () => {
		const run = harness(['med_a'], [asset('med_a', true)]);
		await run.save();
		expect(run.jobs.some((job) => (job as { type: string }).type === 'drop-cut')).toBe(false);
		const before = ['med_cut1', 'med_keep', undefined];
		const waiting = await run.catalog.keepLeftBehindSwatches(before, ['med_keep'], undefined);
		expect(run.jobs).toEqual([]);
		await run.catalog.sendMediaJobs(waiting);
		expect(run.jobs).toEqual([withItsRow({ type: 'drop-cut', assetId: 'med_cut1' })]);
		// Its row stays until the worker says that the cut has gone.
		expect(run.waits.size).toBe(1);
	});
});
