import type { Product, ProductTag } from '@saha-textile/contracts';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { AddonTemplateModel } from '../src/models/merchandising.model';
import {
	BuilderPageModel,
	CouponModel,
	PageLayoutModel,
	PageLayoutRevisionModel,
	ProductModel,
	ProductTagModel,
	ProductVariantModel,
	SavedBlockModel,
	ShopEventModel,
} from '../src/models/index';
import { layoutsNaming } from '../src/repositories/layouts-naming';
import { MongoProductTagRepository } from '../src/repositories/product-tag.repository';
import { MongoProductRepository } from '../src/repositories/product.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';
import { allStored, type Doc, ownDatabase, put, stored } from './own-database';
import { AT, NOW, now } from './row-fixtures';
import { sampleProducts } from './sample-products';

/** The catalogue's tags: the list people edit, the products under each, and the sales and coupons that name one. */
describe.skipIf(!hasMongoEnv())('product tags (integration, rs0)', () => {
	ownDatabase('product_tags');
	beforeAll(async () => {
		await ProductTagModel.createIndexes();
	}, 60_000);
	afterEach(() => vi.restoreAllMocks());
	const tags = new MongoProductTagRepository();
	const products = new MongoProductRepository();
	const transactions = new MongoTransactionManager();
	const tag = (id: string, name: string, description = ''): ProductTag => ({ id, name, description, revision: 0 });
	const row = (id: string, name: string, over: Doc = {}): Doc => ({
		_id: id,
		name,
		nameKey: name.toLowerCase().replaceAll(' ', ''),
		description: '',
		revision: 1,
		claims: 0,
		...over,
	});
	const product = (id: string, over: Doc = {}): Doc => ({ _id: id, slug: id, sku: id.toUpperCase(), ...over });
	const tagsOf = async () => (await allStored(ProductModel)).map((one) => [one['_id'], one['tags']]);

	it('adds a tag once under its name however it is spaced, and saves only over the revision read', async () => {
		const added = await tags.save(tag('t1', 'Pure Silk'), null);
		expect(added).toMatchObject({
			saved: true,
			tag: { id: 't1', name: 'Pure Silk', description: '', revision: 1 },
		});
		expect(await tags.save(tag('t2', 'pure  SILK'), null)).toEqual({ saved: false, reason: 'name_taken' });
		await tags.save(tag('t2', 'Tant'), null);
		expect(await tags.save(tag('t2', 'PureSilk'), 1)).toEqual({ saved: false, reason: 'name_taken' });
		expect(await tags.save(tag('t2', 'Tant', 'Cotton of Bengal'), 0)).toEqual({ saved: false, reason: 'stale' });
		expect(await tags.save(tag('t2', 'Tant', 'Cotton of Bengal'), 1)).toMatchObject({
			saved: true,
			tag: { id: 't2', description: 'Cotton of Bengal', revision: 2 },
		});
		expect(await tags.findById('t2')).toMatchObject({ name: 'Tant', revision: 2, updatedAt: expect.any(String) });
		expect(await tags.findById('none')).toBeNull();

		// A second save under one id is not a name taken, and any refusal of the server is passed on.
		await expect(tags.save(tag('t1', 'Jamdani'), null)).rejects.toMatchObject({ code: 11000 });
		vi.spyOn(ProductTagModel.prototype, 'save').mockRejectedValueOnce({ code: 11000 });
		await expect(tags.save(tag('t3', 'Jamdani'), null)).rejects.toEqual({ code: 11000 });
	});

	it('adds and changes a tag in the step it is called in, so that a step given up leaves neither', async () => {
		await put(ProductTagModel, row('t1', 'Tant'));
		const step = transactions.withTransaction(async () => {
			expect(await tags.save(tag('t2', 'Muslin'), null)).toMatchObject({ saved: true });
			expect(await tags.save(tag('t1', 'Tant cotton'), 1)).toMatchObject({ saved: true });
			throw new Error('given up');
		});
		await expect(step).rejects.toThrow('given up');
		expect((await allStored(ProductTagModel)).map((one) => [one['_id'], one['name']])).toEqual([['t1', 'Tant']]);
	});

	it('lists by words in the name or description, in the order asked, and finds tags by their names', async () => {
		await put(
			ProductTagModel,
			row('t1', 'Silk 10', { description: 'Heavy' }),
			row('t2', 'Silk 2', { description: 'Light' }),
			row('t3', 'silk 1', { description: 'heavy border' }),
			row('t4', 'C++ (test)', { createdAt: new Date(AT), updatedAt: new Date(NOW) }),
		);
		const list = async (over: Doc = {}) => {
			const { items, total } = await tags.list({
				sort: 'name',
				direction: 'asc',
				page: 1,
				pageSize: 10,
				...over,
			} as never);
			return [items.map((one) => one.name), total];
		};
		// Numbers in names count as numbers.
		expect(await list()).toEqual([['C++ (test)', 'silk 1', 'Silk 2', 'Silk 10'], 4]);
		expect(await list({ direction: 'desc', pageSize: 2 })).toEqual([['Silk 10', 'Silk 2'], 4]);
		expect(await list({ pageSize: 3, page: 2 })).toEqual([['Silk 10'], 4]);
		expect(await list({ search: ' heavy silk ' })).toEqual([['silk 1', 'Silk 10'], 2]);
		expect(await list({ search: 'c++ (' })).toEqual([['C++ (test)'], 1]);
		expect((await tags.findById('t4'))?.createdAt).toBe(AT);
		expect(await tags.options()).toEqual([
			{ id: 't4', name: 'C++ (test)' },
			{ id: 't3', name: 'silk 1' },
			{ id: 't2', name: 'Silk 2' },
			{ id: 't1', name: 'Silk 10' },
		]);
		// By name only, every word of it.
		expect((await tags.idsNamed('silk 1')).sort()).toEqual(['t1', 't3']);
		expect(await tags.idsNamed('heavy')).toEqual([]);
		expect(await tags.idsNamed('  ')).toEqual([]);
	});

	it('holds the tags still there while something that names them is saved', async () => {
		await put(ProductTagModel, row('t1', 'Silk'), row('t2', 'Tant'));
		expect(await transactions.withTransaction(async () => tags.hold(['t2', 'gone', 't1', 't2']))).toEqual([
			't2',
			't1',
		]);
		expect((await allStored(ProductTagModel)).map((one) => one['claims'])).toEqual([1, 1]);
		expect(await tags.hold([])).toEqual([]);
	});

	it('counts the products of each tag, puts tags on and off one product, and removes a tag everywhere', async () => {
		await put(ProductTagModel, row('t1', 'Silk'), row('t2', 'Tant'));
		await put(
			ProductModel,
			product('p1', { tags: ['t1', 't2'] }),
			product('p2', { tags: ['t2'] }),
			product('p3', { tags: [] }),
		);
		expect(await tags.productCounts(['t1', 't2', 't9'])).toEqual(
			new Map([
				['t1', 1],
				['t2', 2],
			]),
		);
		expect(await tags.productCounts([])).toEqual(new Map());

		expect(await tags.changeOnProduct('p2', { putOn: ['t1', 't1', 't2'], takeOff: [] })).toBe(true);
		expect(await tags.changeOnProduct('p2', { putOn: ['t1'], takeOff: ['t9'] })).toBe(false);
		expect(await tags.changeOnProduct('p1', { putOn: [], takeOff: ['t1'] })).toBe(true);
		expect(await tags.changeOnProduct('p3', { putOn: ['t2'], takeOff: ['t1'] })).toBe(true);
		expect(await tags.changeOnProduct('gone', { putOn: ['t2'], takeOff: [] })).toBe(false);
		expect(await tagsOf()).toEqual([
			['p1', ['t2']],
			['p2', ['t2', 't1']],
			['p3', ['t2']],
		]);

		expect(await transactions.withTransaction(async () => tags.remove('t2'))).toBe(3);
		expect(await tagsOf()).toEqual([
			['p1', []],
			['p2', ['t1']],
			['p3', []],
		]);
		expect((await tags.options()).map((one) => one.id)).toEqual(['t1']);
	});

	it('names the sales, launches and coupons that still need a tag', async () => {
		const event = (id: string, type: string, status: string, over: Doc = {}): Doc => ({
			_id: id,
			type,
			status,
			name: `Event ${id}`,
			...(type === 'sale'
				? { sale: { tags: [{ tagId: 't1' }, { tagId: 't1' }, { tagId: 't2' }] }, launch: {} }
				: { launch: { tagIds: ['t1'] }, sale: {} }),
			launchReport: null,
			...over,
		});
		await put(
			ShopEventModel,
			event('e1', 'sale', 'live'),
			event('e2', 'sale', 'ended'),
			event('e3', 'launch', 'scheduled'),
			// A launch that ran has read its tags already; one going live still reads them.
			event('e4', 'launch', 'live', { launchReport: { products: 3 } }),
			event('e5', 'launch', 'live'),
			event('e6', 'sale', 'draft', { sale: { tags: [{ tagId: 't9' }] } }),
		);
		const coupon = (id: string, over: Doc = {}): Doc => ({
			_id: id,
			code: id.toUpperCase(),
			scope: { tagIds: ['t2'] },
			validUntil: null,
			deletedAt: null,
			...over,
		});
		await put(
			CouponModel,
			coupon('puja10', { scope: { tagIds: ['t2', 't1'] } }),
			// Over at its end itself; one that ends a moment later still counts.
			coupon('now', { validUntil: NOW }),
			coupon('today', { validUntil: new Date(Date.parse(NOW) + 1).toISOString() }),
			coupon('over', { validUntil: '2026-12-24T05:59:59.000Z' }),
			coupon('binned', { deletedAt: AT }),
		);
		expect(await tags.uses(['t1', 't2', 't3'], now())).toEqual(
			new Map([
				[
					't1',
					[
						{ kind: 'sale', id: 'e1', name: 'Event e1' },
						{ kind: 'launch', id: 'e3', name: 'Event e3' },
						{ kind: 'launch', id: 'e5', name: 'Event e5' },
						{ kind: 'coupon', id: 'puja10', name: 'PUJA10' },
					],
				],
				[
					't2',
					[
						{ kind: 'sale', id: 'e1', name: 'Event e1' },
						{ kind: 'coupon', id: 'puja10', name: 'PUJA10' },
						{ kind: 'coupon', id: 'today', name: 'TODAY' },
					],
				],
			]),
		);
		// Asked of one tag, the answer names that one only.
		const ofSecond = await tags.uses(['t2'], now());
		expect([...ofSecond.keys()]).toEqual(['t2']);
		expect(ofSecond.get('t2')?.map((use) => use.id)).toEqual(['e1', 'puja10', 'today']);
		expect(await tags.uses([], now())).toEqual(new Map());
		// A coupon that ends at 11:59 pm needs its tag to the end of that minute.
		await put(CouponModel, coupon('night', { scope: { tagIds: ['t3'] }, validUntil: '2026-12-26T18:29:00.000Z' }));
		const ofThird = async (moment: string) => (await tags.uses(['t3'], new Date(moment))).get('t3')?.length ?? 0;
		expect([await ofThird('2026-12-26T18:29:59.999Z'), await ofThird('2026-12-26T18:30:00.000Z')]).toEqual([1, 0]);
	});

	describe('the layouts of a page with a product row by a tag', () => {
		const LATER = '2027-01-10T18:30:00.000Z';
		const rowOf = (source: string, ...sourceIds: string[]): Doc => ({ type: 'product_row', source, sourceIds });
		const linkedTo = (id: string, section: Doc): Doc => ({ ...section, block: { id, linked: true } });
		const layout = (id: string, name: string, draftRevisionId: string | null, over: Doc = {}): Doc => ({
			_id: id,
			pageType: 'home',
			target: 'page',
			name,
			draftRevisionId,
			...over,
		});
		const revision = (id: string, layoutId: string, ...sections: Doc[]): Doc => ({
			_id: id,
			layoutId,
			number: Number(id.replace(/\D/g, '')),
			sections,
		});
		const entry = (revisionId: string, layoutId: string, from: string, until: string | null = null): Doc => ({
			revisionId,
			layoutId,
			from: new Date(from),
			until: until && new Date(until),
			by: null,
		});
		const usedBy = async (...ids: string[]) =>
			new Map([...(await tags.uses(ids, now()))].map(([id, uses]) => [id, uses.map((use) => use.name)]));

		it('names each by what its draft, the shop now, a later switch or a waiting Go Live shows', async () => {
			await put(
				PageLayoutModel,
				layout('l_draft', 'Winter', 'r1'),
				layout('l_live', 'Puja', 'r3'),
				layout('l_later', 'Spring', 'r5'),
				layout('l_waits', 'Eid', 'r7', { pageType: 'about' }),
				layout('l_back', 'Monsoon', 'r9', { pageType: 'about' }),
				layout('l_over', 'Diwali', 'r11'),
				layout('l_new', 'Blank', null),
			);
			await put(
				PageLayoutRevisionModel,
				revision('r1', 'l_draft', { type: 'newsletter' }, rowOf('tag', 't1', 't2')),
				// What shoppers see still has the row; the draft has it no more.
				revision('r2', 'l_live', rowOf('tag', 't1')),
				revision('r3', 'l_live', rowOf('category', 't1')),
				revision('r4', 'l_later', rowOf('tag', 't1')),
				revision('r5', 'l_later'),
				revision('r6', 'l_waits', rowOf('tag', 't1')),
				revision('r7', 'l_waits', rowOf('new_arrivals')),
				revision('r8', 'l_back', rowOf('tag', 't1')),
				revision('r9', 'l_back', rowOf('picked', 't1')),
				// Over, and only History still holds it.
				revision('r10', 'l_over', rowOf('tag', 't1')),
				revision('r11', 'l_over', rowOf('tag', 't9')),
			);
			await put(
				BuilderPageModel,
				{
					_id: 'home:page',
					pageType: 'home',
					schedule: [
						entry('r10', 'l_over', '2026-10-01T00:00:00.000Z'),
						entry('r2', 'l_live', '2026-11-01T00:00:00.000Z'),
						entry('r4', 'l_later', LATER, '2027-02-10T18:29:00.000Z'),
					],
				},
				{
					_id: 'about:page',
					pageType: 'about',
					pending: [
						{
							entry: { revisionId: 'r6', layoutId: 'l_waits', from: LATER, until: LATER, by: null },
							handBack: { revisionId: 'r8', layoutId: 'l_back' },
							requestedAt: AT,
						},
						{
							entry: { revisionId: 'r7', layoutId: 'l_waits', from: LATER, until: null, by: null },
							handBack: null,
							requestedAt: AT,
						},
					],
				},
			);
			expect(await usedBy('t1', 't2', 't3')).toEqual(
				new Map([
					['t1', ['Eid', 'Monsoon', 'Puja', 'Spring', 'Winter']],
					['t2', ['Winter']],
				]),
			);
			expect((await tags.uses(['t2'], now())).get('t2')).toEqual([
				{ kind: 'page', id: 'l_draft', name: 'Winter', pageType: 'home' },
			]);
			// The same question for the other kinds of row.
			expect(await layoutsNaming('category', ['t1', 'none'], now())).toEqual([
				{ id: 'l_live', name: 'Puja', pageType: 'home', ids: ['t1'], shown: false },
			]);
			expect(await layoutsNaming('picked', ['t1'], now())).toMatchObject([{ id: 'l_back' }]);
			expect(await layoutsNaming('picked', [], now())).toEqual([]);
		});

		it('reads a linked section as its saved block stands now', async () => {
			await put(
				SavedBlockModel,
				{ _id: 'b_new', name: 'New row', section: rowOf('tag', 't1') },
				{ _id: 'b_off', name: 'Old row', section: rowOf('tag', 't2') },
			);
			await put(
				PageLayoutModel,
				layout('l_1', 'Puja', 'r1'),
				layout('l_2', 'Winter', 'r2'),
				layout('l_3', 'Spring', 'r3'),
			);
			await put(
				PageLayoutRevisionModel,
				revision('r1', 'l_1', linkedTo('b_new', rowOf('new_arrivals'))),
				revision('r2', 'l_2', linkedTo('b_off', rowOf('tag', 't1'))),
				// Its block is gone: the section stays as it was last drawn.
				revision('r3', 'l_3', linkedTo('b_gone', rowOf('tag', 't1'))),
			);
			expect(await usedBy('t1', 't2')).toEqual(
				new Map([
					['t1', ['Puja', 'Spring']],
					['t2', ['Winter']],
				]),
			);
			// Shoppers see Winter as it went live: that counts beside the draft.
			await put(BuilderPageModel, {
				_id: 'home:page',
				pageType: 'home',
				schedule: [entry('r2', 'l_2', '2026-11-01T00:00:00.000Z')],
			});
			expect(await usedBy('t1', 't2')).toEqual(
				new Map([
					['t1', ['Puja', 'Spring', 'Winter']],
					['t2', ['Winter']],
				]),
			);
		});

		it('keeps such a tag from being deleted, inside the delete’s own transaction', async () => {
			await put(ProductTagModel, row('t1', 'Puja 2027'));
			await put(PageLayoutModel, layout('l_1', 'Puja', 'r1'));
			await put(PageLayoutRevisionModel, revision('r1', 'l_1', rowOf('tag', 't1')));
			expect(await transactions.withTransaction(async () => (await tags.uses(['t1'], now())).get('t1'))).toEqual([
				{ kind: 'page', id: 'l_1', name: 'Puja', pageType: 'home' },
			]);
		});
	});

	describe('what the catalogue answers beside them', () => {
		const saree = sampleProducts[0] as Product;
		const save = (id: string, over: Partial<Product> = {}) =>
			products.save({ ...saree, id, slug: id, sku: id.toUpperCase(), tags: [], ...over });
		const ids = (rows: Product[]) => rows.map((one) => one.id);

		it('finds by tag for the admin only, and never writes the tags of a product already there', async () => {
			await save('p1', { tags: ['t1'] });
			await save('p2', { tags: ['t2'], title: { en: 'Dhakai Jamdani' } });
			await save('p1', { tags: ['t9'], title: { en: 'Banarasi' } });
			expect((await stored(ProductModel, 'p1'))?.['tags']).toEqual(['t1']);
			const found = async (filter: Doc) => ids((await products.list(filter as never)).items).sort();
			expect(await found({ audience: 'admin', tagIds: ['t1'] })).toEqual(['p1']);
			expect(await found({ tagIds: ['t1'] })).toEqual(['p1', 'p2']);
			expect(await found({ audience: 'admin', search: 'jamdani', searchTagIds: ['t1'] })).toEqual(['p1', 'p2']);
			expect(await found({ audience: 'admin', search: 'jamdani', searchTagIds: [] })).toEqual(['p2']);
			expect(await found({ search: 'jamdani', searchTagIds: ['t1'] })).toEqual(['p2']);
			expect(await products.storedCategoryIds('p1')).toEqual(['cat_pure_silk']);
			expect(await products.storedCategoryIds('gone')).toEqual([]);
		});

		it('answers a page’s row by tag with what a shopper may see, newest first', async () => {
			await put(
				ProductModel,
				product('old', { tags: ['t1'], status: 'live', createdAt: new Date(AT), updatedAt: new Date(NOW) }),
				product('new', {
					tags: ['t2', 't1'],
					status: 'live',
					createdAt: new Date(NOW),
					updatedAt: new Date(NOW),
				}),
				product('hidden', { tags: ['t1'], status: 'live', showOnShop: false }),
				product('draft', { tags: ['t1'], status: 'draft' }),
				product('other', { tags: ['t2'], status: 'live' }),
			);
			const row = { audience: 'admin', status: 'live', shop: 'shown', tagIds: ['t1'] } as const;
			expect(ids((await products.list(row)).items)).toEqual(['new', 'old']);
			expect((await products.list({ ...row, tagIds: ['gone'] })).items).toEqual([]);
		});

		it('counts the products on a measurement form, and names live ones whose form is gone', async () => {
			const madeToMeasure = [
				{ code: 'blouse', label: { en: 'Blouse' }, role: 'stitching', terms: [{ requiresMeasurements: true }] },
			];
			await put(AddonTemplateModel, { _id: 'at1', code: 'blouse-form' });
			for (const [id, over] of [
				['p1', { addonTemplateCode: 'blouse-form' }],
				['p2', { addonTemplateCode: 'blouse-form', status: 'draft' }],
				['p3', { addonTemplateCode: 'blouse-form', status: 'discontinued' }],
				['p4', { addonTemplateCode: 'lost-form' }],
				['p5', { addonTemplateCode: 'lost-form', status: 'draft' }],
				['p6', { addonTemplateCode: 'lost-form', optionGroups: [] }],
				['p7', { addonTemplateCode: 'lost-form' }],
			] as const) {
				await save(id);
				await ProductModel.collection.updateOne(
					{ _id: id } as never,
					{ $set: { optionGroups: madeToMeasure, ...over } } as never,
				);
			}
			expect(await products.usingAddonTemplate('blouse-form')).toEqual({ count: 2, skus: ['P1', 'P2'] });
			expect(await products.usingAddonTemplate('none')).toEqual({ count: 0, skus: [] });
			expect(ids(await products.listLiveWithoutAddonTemplate(10))).toEqual(['p4', 'p7']);
			expect(ids(await products.listLiveWithoutAddonTemplate(1))).toEqual(['p4']);
		});

		it('reads every HSN code in use once, and the live products a code reaches', async () => {
			await save('p1', { hsnCode: '5007' });
			await save('p2', { hsnCode: null });
			await save('p3', { hsnCode: null, categoryIds: ['cat_tant'] });
			await save('p4', { hsnCode: '5208', status: 'draft' });
			await save('p5', { hsnCode: '5007', type: 'bundle' });
			await put(
				ProductVariantModel,
				{ _id: 'v3', productId: 'p3', taxProfile: { hsnCode: '6206' } },
				{ _id: 'v1', productId: 'p1', taxProfile: { hsnCode: '5007' } },
				{ _id: 'v2', productId: 'p2', taxProfile: { hsnCode: null } },
			);
			expect((await products.liveHsnCodes()).sort()).toEqual(['5007', '6206']);
			const under = async (codes: string[], categoryIds: string[], limit = 10) =>
				ids(await products.listLiveUnderHsn({ codes, categoryIds, limit }));
			expect(await under(['5007'], [])).toEqual(['p1']);
			// A product with no code of its own takes its main category's.
			expect(await under(['5007'], ['cat_pure_silk'])).toEqual(['p1', 'p2']);
			expect(await under(['5007'], ['cat_pure_silk'], 1)).toEqual(['p1']);
			expect(await under(['6206'], [])).toEqual(['p3']);
			expect(await under(['5208'], [])).toEqual([]);
		});
	});
});
