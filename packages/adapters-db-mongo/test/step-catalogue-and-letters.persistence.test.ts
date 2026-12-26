import { describe, expect, it } from 'vitest';

import { takeDemoTagsOffProducts } from '../src/migrations/demo-tags-off-products';
import { listEmailPicturesAtFirstHome, photosStoppedAtEmailFolder } from '../src/migrations/email-pictures-first-home';
import { remakeInsightsRows } from '../src/migrations/insights-credit-rows';
import { listSavedAddressesToCorrect } from '../src/migrations/saved-addresses-to-correct';
import { fillSearchWordNameKeys } from '../src/migrations/search-word-name-keys';
import { workOutEverySetAgain } from '../src/migrations/set-stock-worked-out-again';
import { CustomerModel } from '../src/models/customer.model';
import {
	EmailPictureModel,
	MediaAssetModel,
	OrderModel,
	ProductBundleModel,
	ProductModel,
	SearchTermModel,
} from '../src/models/index';
import { AnalyticsDailyAggregateModel } from '../src/models/search-analytics.model';
import { SearchOutboxModel } from '../src/models/search-outbox.model';

import { hasMongoEnv } from './mongo-test-env';
import { type Doc, allStored, everything, ownDatabase, put, stored } from './own-database';

/** Release steps on the catalogue, search words, saved addresses, email pictures and the Insights rows. */
describe.skipIf(!hasMongoEnv())('catalogue, search, addresses and email pictures', () => {
	ownDatabase('step_catalogue');

	describe('demo tags off products', () => {
		it('takes off every tag that is no tag’s id and leaves the real ones, once', async () => {
			expect(await takeDemoTagsOffProducts()).toBe('no product has a demo tag');
			await put(
				ProductModel,
				{ _id: 'prd_1', slug: 'a', tags: ['groceries', 'ptag_silk', 'my_ptag_x'] },
				{ _id: 'prd_2', slug: 'b', tags: ['fashions'] },
				{ _id: 'prd_real', slug: 'c', tags: ['ptag_silk'] },
				{ _id: 'prd_none', slug: 'd', tags: [] },
			);
			expect(await takeDemoTagsOffProducts()).toBe('demo tags taken off 2 products');
			expect((await allStored(ProductModel)).map((row) => [row['_id'], row['tags']])).toEqual([
				['prd_1', ['ptag_silk']],
				['prd_2', []],
				['prd_none', []],
				['prd_real', ['ptag_silk']],
			]);
			expect(await takeDemoTagsOffProducts()).toBe('no product has a demo tag');
		});
	});

	describe('the stock of every set worked out again', () => {
		it('asks once for each product with a set', async () => {
			expect(await workOutEverySetAgain()).toBe('the stock of 0 sets will be worked out again by the worker');
			expect(await allStored(SearchOutboxModel)).toEqual([]);
			await put(
				ProductBundleModel,
				{ _id: 'bnd_1', productId: 'prd_1' },
				{ _id: 'bnd_1b', productId: 'prd_1' },
				{ _id: 'bnd_2', productId: 'prd_2' },
			);
			expect(await workOutEverySetAgain()).toBe('the stock of 2 sets will be worked out again by the worker');
			const asked = await allStored(SearchOutboxModel);
			expect(
				asked.map((row) => [row['_id'], row['attempts'], row['doneAt'], typeof row['stockMovedMark']]),
			).toEqual([
				['prd_1', 0, null, 'string'],
				['prd_2', 0, null, 'string'],
			]);
		});
	});

	describe('0074: saved addresses checkout would refuse', () => {
		const customer = (id: string, addresses: Doc[], over: Doc = {}): Doc => ({
			_id: id,
			status: 'active',
			addresses,
			...over,
		});
		const whole = { countryCode: 'IN', mobile: { number: '9800000001' } };

		it('counts them by live customer, names up to fifty, and changes nothing', async () => {
			const none = 'every saved address of a live customer has its country code and mobile';
			expect(await listSavedAddressesToCorrect()).toBe(none);
			await put(
				CustomerModel,
				customer('cus_ok', [whole]),
				customer('cus_empty', []),
				customer('cus_gone', [{}], { status: 'deleted' }),
			);
			expect(await listSavedAddressesToCorrect()).toBe(none);
			await put(CustomerModel, customer('cus_1', [whole, { countryCode: null, mobile: { number: '1' } }]));
			expect(await listSavedAddressesToCorrect()).toBe(
				'1 saved address of 1 live customer lack a country code or a mobile; checkout refuses each until it is corrected through the address form: cus_1',
			);
			await put(CustomerModel, customer('cus_2', [{ countryCode: 'IN' }, { mobile: { number: '9' } }]));
			const before = await everything();
			expect(await listSavedAddressesToCorrect()).toBe(
				'3 saved addresses of 2 live customers lack a country code or a mobile; checkout refuses each until it is corrected through the address form: cus_1, cus_2',
			);
			expect(await everything()).toEqual(before);
			await put(
				CustomerModel,
				...Array.from({ length: 50 }, (_, n) => customer(`cus_m${String(n).padStart(2, '0')}`, [{}])),
			);
			expect(await listSavedAddressesToCorrect()).toMatch(
				/^53 saved addresses of 52 live customers .*: cus_1, cus_2, cus_m00, .*cus_m47 and 2 more$/,
			);
		});
	});

	describe('0121: each search word’s name key', () => {
		const word = (id: string, en: string | null, at: number, over: Doc = {}): Doc => ({
			_id: id,
			name: en === null ? undefined : { en },
			spellings: {},
			status: 'live',
			createdAt: new Date(Date.UTC(2026, 11, at)),
			updatedAt: new Date(Date.UTC(2026, 11, at)),
			...over,
		});

		it('gives each word its key, the older of two first, and names the ones that share a name', async () => {
			expect(await fillSearchWordNameKeys()).toBe('gave 0 search words its name key');
			await put(
				SearchTermModel,
				word('w_new', ' Tant  Saree ', 9),
				word('w_old', 'tant saree', 2),
				word('w_other', 'Jamdani', 3),
				word('w_kept', 'Baluchari', 1, { nameKey: 'baluchari' }),
				word('w_same', 'BALUCHARI', 4),
				word('w_unnamed', null, 5),
				word('w_bangla', '', 6),
			);
			expect(await fillSearchWordNameKeys()).toBe(
				'gave 2 search words its name key; 2 search words share a name with an older one, for a person to merge or rename: baluchari (w_same), tant saree (w_new)',
			);
			const key = async (id: string) => (await stored(SearchTermModel, id))?.['nameKey'] ?? null;
			expect(await key('w_old')).toBe('tant saree');
			expect(await key('w_other')).toBe('jamdani');
			for (const id of ['w_new', 'w_same', 'w_unnamed', 'w_bangla']) expect(await key(id)).toBeNull();
			const before = await everything();
			expect(await fillSearchWordNameKeys()).toMatch(/^gave 0 search words its name key; 2 search words share/);
			expect(await everything()).toEqual(before);
		});

		it('leaves the key with the word saved while it ran, and stops on any other refusal', async () => {
			await put(SearchTermModel, word('w_1', 'Jamdani', 1));
			await SearchTermModel.collection.createIndex(
				{ nameKey: 1 },
				{ unique: true, partialFilterExpression: { nameKey: { $type: 'string' } } },
			);
			const update = SearchTermModel.collection.updateOne.bind(SearchTermModel.collection);
			SearchTermModel.collection.updateOne = (async (...args: Parameters<typeof update>) => {
				await put(SearchTermModel, word('w_2', 'Jamdani', 2, { nameKey: 'jamdani' }));
				return update(...args);
			}) as typeof update;
			try {
				expect(await fillSearchWordNameKeys()).toBe(
					'gave 0 search words its name key; 1 search word share a name with an older one, for a person to merge or rename: jamdani (w_1)',
				);
				await SearchTermModel.collection.deleteMany({ _id: 'w_2' } as never);
				SearchTermModel.collection.updateOne = () =>
					Promise.reject(Object.assign(new Error('not authorized'), { code: 13 }));
				await expect(fillSearchWordNameKeys()).rejects.toThrow('not authorized');
			} finally {
				SearchTermModel.collection.updateOne = update;
			}
			expect(await fillSearchWordNameKeys()).toBe('gave 1 search word its name key');
		});
	});

	describe('0061: email pictures at their first address', () => {
		const photo = (id: string, over: Doc = {}): Doc => ({
			_id: id,
			deletedAt: null,
			originalStorageKey: `media/${id}/original.jpg`,
			processing: { state: 'failed', error: 'storage key "email/a.png" is not allowed' },
			derivatives: [],
			...over,
		});

		it('counts what stopped there, what still reads from there, and lists the photos to make again', async () => {
			expect(await listEmailPicturesAtFirstHome()).toBe(
				'0 photos stopped at the email folder (the worker makes them again when it starts); 0 photos read an email picture at the first address (kept where it is); 0 Clean up records at the first address (listed, never deleted by the app)',
			);
			await put(MediaAssetModel, photo('med_1'));
			await put(EmailPictureModel, { _id: 'email/old.png' }, { _id: 'media/new.png' });
			expect(await listEmailPicturesAtFirstHome()).toBe(
				'1 photo stopped at the email folder (the worker makes them again when it starts); 0 photos read an email picture at the first address (kept where it is); 1 Clean up record at the first address (listed, never deleted by the app)',
			);
			await put(
				MediaAssetModel,
				photo('med_2'),
				photo('med_3'),
				photo('med_no_file', { originalStorageKey: null }),
				photo('med_gone', { deletedAt: new Date() }),
				photo('med_other', { processing: { state: 'failed', error: 'too large' } }),
				photo('med_reads', {
					processing: { state: 'ready', error: null },
					derivatives: [{ storageKey: 'media/x.webp' }, { storageKey: 'email/x.png' }],
				}),
			);
			const before = await everything();
			expect(await listEmailPicturesAtFirstHome()).toMatch(
				/^4 photos stopped .*; 1 photo read an email picture /,
			);
			expect(await photosStoppedAtEmailFolder(null, 2)).toEqual(['med_1', 'med_2']);
			expect(await photosStoppedAtEmailFolder('med_2', 2)).toEqual(['med_3']);
			expect(await everything()).toEqual(before);
		});
	});

	describe('the Insights rows made again', () => {
		it('makes the rows of every order, and the same ones on a second run', async () => {
			expect(await remakeInsightsRows()).toMatch(/^the Insights rows of 0 orders were made again \(0 rows\)$/);
			await put(OrderModel, {
				_id: 'ord_1',
				orderNumber: 'ST-1',
				status: 'placed',
				channel: 'online',
				currency: 'INR',
				lines: [
					{
						lineId: 'l1',
						productId: 'prd_1',
						variantId: 'var_1',
						sku: 'SKU-1',
						quantity: 2,
						unitPriceINR: 500,
						lineTotalINR: 1_000,
					},
				],
				subtotalINR: 1_000,
				totalINR: 1_000,
				createdAt: new Date('2026-12-02T06:00:00.000Z'),
				updatedAt: new Date('2026-12-02T06:00:00.000Z'),
			});
			const answer = 'the Insights rows of 1 orders were made again (1 rows)';
			const rows = async () =>
				(await allStored(AnalyticsDailyAggregateModel)).map(({ updatedAt, ...row }) => (void updatedAt, row));
			expect(await remakeInsightsRows()).toBe(answer);
			const made = await rows();
			expect(made).toHaveLength(1);
			expect(made[0]).toMatchObject({
				date: '2026-12-02',
				grain: 'sales',
				key: 'ord_1:l1',
				dims: { orderId: 'ord_1', productId: 'prd_1', channel: 'online', currency: 'INR', month: '2026-12' },
				metrics: { sales: 1_000, pieces: 2, coupon: 0, shipping: 0 },
			});
			expect(await remakeInsightsRows()).toBe(answer);
			expect(await rows()).toEqual(made);
		});
	});
});
