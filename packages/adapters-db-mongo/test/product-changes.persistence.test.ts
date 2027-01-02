import type { Product, ProductOptionGroup } from '@saha-textile/contracts';
import { valueCorrections } from '@saha-textile/core-domain';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { ProductBundleModel, ProductModel } from '../src/models/index';
import { MongoProductBundleRepository } from '../src/repositories/merchandising.repository';
import { MongoProductRepository } from '../src/repositories/product.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';
import { type Doc, ownDatabase, put, stored } from './own-database';
import { sampleProducts } from './sample-products';

/** One thing of a product is changed, and whatever somebody else saved since it was read stays. */
describe.runIf(hasMongoEnv())('a narrow write to a product', () => {
	ownDatabase('product_changes');
	const products = new MongoProductRepository();
	const tx = new MongoTransactionManager();
	const [saree, suit] = sampleProducts as [Product, Product];
	const row = async (id = saree.id) => (await stored(ProductModel as never, id))!;
	const read = async (id = saree.id) => (await products.findById(id, 'admin'))!;
	/** What another person saves after the product was read. */
	const elsewhere = (fields: Doc, id = saree.id) =>
		ProductModel.collection.updateOne(
			{ _id: id } as never,
			{ $set: { ...fields, updatedAt: new Date('2027-01-01T00:00:00.000Z') } } as never,
		);

	// Written inside transactions below: the collection is there before the first one.
	beforeAll(async () => {
		await ProductModel.createCollection();
	});
	beforeEach(async () => {
		await products.save(saree);
		await products.save(suit);
	});

	it('writes what differs and nothing else, also of its days and photos', async () => {
		const before = await read();
		await elsewhere({
			basePriceINR: 9999,
			'lifecycle.statusReason': 'Back from the photo studio',
			'media.versions': { photo_1: 'cropped' },
			tags: ['handmade'],
		});
		const after = await products.change(before, {
			...before,
			status: 'disabled',
			tags: ['never written here'],
			lifecycle: { ...before.lifecycle, disabledAt: '2026-12-29T08:00:00.000Z' },
			media: { ...before.media, gallery: ['spaces://products/saree-001/2.webp'] },
		});
		expect(after).toEqual(await read());
		expect(await row()).toMatchObject({
			status: 'disabled',
			basePriceINR: 9999,
			tags: ['handmade'],
			lifecycle: { statusReason: 'Back from the photo studio', disabledAt: '2026-12-29T08:00:00.000Z' },
			media: { gallery: ['spaces://products/saree-001/2.webp'], versions: { photo_1: 'cropped' } },
		});
		expect((await row(suit.id))['status']).toBe('live');
	});

	it('leaves a field alone that is undefined in the product as it should be', async () => {
		await elsewhere({ hsnCode: '5007' });
		const before = await read();
		await products.change(before, { ...before, hsnCode: undefined as never, featured: true });
		expect(await row()).toMatchObject({ hsnCode: '5007', featured: true });
	});

	it('writes nothing when what it was decided by is different by now', async () => {
		const before = await read();
		const live = { ...before, featured: true };
		await elsewhere({ status: 'disabled' });
		expect(await products.change(before, live, { while: { status: 'live' } })).toBeNull();
		expect(await products.change(before, live, { while: { updatedAt: before.updatedAt } })).toBeNull();
		expect(await products.change(before, live, { while: { hsnCode: '5007' } })).toBeNull();
		expect((await row())['featured']).toBe(false);

		const now = await read();
		const done = await products.change(now, { ...now, featured: true }, { while: { updatedAt: now.updatedAt } });
		expect(done).toMatchObject({ featured: true, status: 'disabled' });
		const again = await products.change(done!, { ...done!, featured: false }, { while: { status: 'disabled' } });
		expect(again?.featured).toBe(false);
	});

	it('answers that a product is gone, and does not bring it back', async () => {
		const before = await read();
		await products.deleteById(saree.id);
		expect(await products.change(before, { ...before, featured: true })).toBeNull();
		await products.addReceived(saree.id, 5);
		expect(await stored(ProductModel as never, saree.id)).toBeNull();
	});

	it('goes back with the step it is part of', async () => {
		const before = await read();
		await expect(
			tx.withTransaction(async (context) => {
				await products.change(before, { ...before, status: 'disabled' }, { context });
				await products.addReceived(saree.id, 5, context);
				throw new Error('the step is refused');
			}),
		).rejects.toThrow('the step is refused');
		expect(await row()).toMatchObject({ status: 'live', lifetimeUnitsReceived: 0 });
	});

	it('adds up the units that come in, whatever the reader had seen', async () => {
		await Promise.all([products.addReceived(saree.id, 6), products.addReceived(saree.id, 4)]);
		await tx.withTransaction((context) => products.addReceived(saree.id, 2, context));
		expect((await row())['lifetimeUnitsReceived']).toBe(12);
		expect((await row(suit.id))['lifetimeUnitsReceived']).toBe(0);
	});

	it('takes the units of a bill taken back off again, and never below nothing', async () => {
		await products.addReceived(saree.id, 6);
		await Promise.all([products.addReceived(saree.id, -2), products.addReceived(saree.id, -1)]);
		expect((await row())['lifetimeUnitsReceived']).toBe(3);
		await products.addReceived(saree.id, -4);
		expect((await row())['lifetimeUnitsReceived']).toBe(0);
		// A product kept from before the count was has none to begin with.
		await elsewhere({ lifetimeUnitsReceived: undefined });
		await products.addReceived(saree.id, 2);
		expect((await row())['lifetimeUnitsReceived']).toBe(2);
	});

	it('leaves the collection that visitors of discontinued products were sent to, with the step or not at all', async () => {
		const sent = (kind: string, path: string) => ({ replacementTarget: { kind, path } });
		await elsewhere(sent('collection', '/collections/silk'));
		await elsewhere(sent('product', '/product/tant'), suit.id);
		await expect(
			tx.withTransaction(async (context) => {
				await products.leaveCollection([saree.id], context);
				throw new Error('the step is refused');
			}),
		).rejects.toThrow('the step is refused');
		expect(await row()).toMatchObject(sent('collection', '/collections/silk'));
		await products.leaveCollection([suit.id]);
		expect(await row()).toMatchObject(sent('collection', '/collections/silk'));
		await products.leaveCollection([saree.id, suit.id]);
		expect((await row())['replacementTarget']).toBeNull();
		expect(await row(suit.id)).toMatchObject(sent('product', '/product/tant'));
	});

	it('sends the visitors of discontinued products to the pages’ new addresses, with the step or not at all', async () => {
		const sent = (path: string) => ({ replacementTarget: { kind: 'collection', path } });
		await elsewhere({ status: 'discontinued', ...sent('/collections/silk') });
		await elsewhere({ status: 'discontinued', ...sent('/collections/tant') }, suit.id);
		const both = async () => [(await row())['replacementTarget'], (await row(suit.id))['replacementTarget']];
		// The two pages change places: neither product is moved there and back.
		const moves = [
			{ from: '/collections/silk', to: '/collections/tant' },
			{ from: '/collections/tant', to: '/collections/silk' },
		];
		await expect(
			tx.withTransaction(async (context) => {
				await products.followReplacements(moves, context);
				throw new Error('the step is refused');
			}),
		).rejects.toThrow('the step is refused');
		const [silk, tant] = [sent('/collections/silk'), sent('/collections/tant')];
		expect(await both()).toMatchObject([silk.replacementTarget, tant.replacementTarget]);
		await products.followReplacements(moves);
		expect(await both()).toMatchObject([tant.replacementTarget, silk.replacementTarget]);
		// One on the shop again, or sent to another page, is left as it is.
		await elsewhere({ status: 'live' });
		await products.followReplacements([{ from: '/collections/tant', to: '/collections/cotton' }]);
		expect(await both()).toMatchObject([tant.replacementTarget, silk.replacementTarget]);
	});

	describe('an attribute gets another name', () => {
		const group = (attributeCode: string, terms: string[], over: Partial<ProductOptionGroup> = {}) =>
			({
				attributeCode,
				label: { en: attributeCode },
				semanticRole: 'filter_only',
				displayStyle: 'rectangle',
				terms: terms.map((code) => ({ code, label: { en: code }, sortOrder: 3 })),
				...over,
			}) as ProductOptionGroup;
		const groups = async (id: string) => (await read(id)).optionGroups;
		const all = { after: '', limit: 10 };

		it('on every product that offers it, and the names alone', async () => {
			await elsewhere({
				optionGroups: [group('weave', ['jacquard']), group('fabric', ['silk', 'kept', 'cotton'])],
			});
			await elsewhere({ optionGroups: [group('weave', ['silk'])] }, suit.id);
			expect(await products.valuesOffered('fabric')).toEqual(['cotton', 'kept', 'silk']);
			expect([await products.anyOffering('fabric'), await products.anyOffering('lining')]).toEqual([true, false]);
			const written = await products.followAttribute(
				{
					code: 'fabric',
					label: { en: 'Cloth', bn: 'কাপড়' },
					terms: [
						{ code: 'cotton', label: { en: 'Handloom cotton' } },
						{ code: 'silk', label: { en: 'Pure silk' } },
						{ code: 'linen', label: { en: 'Linen' } },
					] as never,
				},
				[],
				all,
			);
			expect(written).toEqual([saree.id]);
			expect(await groups(saree.id)).toEqual([
				group('weave', ['jacquard']),
				group('fabric', ['silk', 'kept', 'cotton'], {
					label: { en: 'Cloth', bn: 'কাপড়' },
					terms: [
						{ code: 'silk', label: { en: 'Pure silk' }, sortOrder: 3 },
						{ code: 'kept', label: { en: 'kept' }, sortOrder: 3 },
						{ code: 'cotton', label: { en: 'Handloom cotton' }, sortOrder: 3 },
					] as never,
				}),
			]);
			expect(await groups(suit.id)).toEqual([group('weave', ['silk'])]);
		});

		it('and reads the options of one product as they stand in the running step', async () => {
			const fabric = [group('fabric', ['silk'])];
			await elsewhere({ optionGroups: fabric });
			expect(await products.storedOptionGroups(saree.id)).toEqual(fabric);
			expect(await products.storedOptionGroups('gone')).toBeNull();
			await tx.withTransaction(async (context) => {
				await products.followAttribute({ code: 'fabric', label: { en: 'Cloth' }, terms: [] }, [], all, context);
				expect((await products.storedOptionGroups(saree.id, context))?.[0]?.label).toEqual({ en: 'Cloth' });
			});
		});

		it('when it has no values left', async () => {
			await elsewhere({ optionGroups: [group('fabric', ['silk'])] });
			await products.followAttribute({ code: 'fabric', label: { en: 'Cloth' }, terms: [] }, [], all);
			expect(await groups(saree.id)).toEqual([group('fabric', ['silk'], { label: { en: 'Cloth' } })]);
		});

		it('so many at a time, in id order after the last ones, until none is left', async () => {
			const [first, second] = [saree.id, suit.id].sort() as [string, string];
			for (const id of [first, second]) await elsewhere({ optionGroups: [group('fabric', ['silk'])] }, id);
			const cloth = { code: 'fabric', label: { en: 'Cloth' }, terms: [] };
			const names = async () => [(await groups(first))[0]?.label.en, (await groups(second))[0]?.label.en];
			expect(await products.followAttribute(cloth, [], { after: '', limit: 1 })).toEqual([first]);
			expect(await names()).toEqual(['Cloth', 'fabric']);
			expect(await products.followAttribute(cloth, [], { after: first, limit: 1 })).toEqual([second]);
			expect(await names()).toEqual(['Cloth', 'Cloth']);
			expect(await products.followAttribute(cloth, [], { after: second, limit: 1 })).toEqual([]);
		});

		describe('and a value of it a corrected shade, picture or second line', () => {
			const before = {
				code: 'silk',
				label: { en: 'silk' },
				hex: '#b00020',
				swatchAssetId: 'med_1',
				swatchVersionId: 'cut_1',
				subLabel: { en: 'Soft' },
			};
			const after = {
				code: 'silk',
				label: { en: 'silk' },
				hex: '#c00020',
				swatchAssetId: 'med_2',
				subLabel: { en: 'Soft', bn: 'নরম' },
			};
			const saved = async (value: object, id = saree.id) =>
				elsewhere(
					{
						optionGroups: [
							group('weave', [], { terms: [{ ...before }] as never }),
							group('fabric', [], { terms: [value, { ...before, code: 'cotton' }] as never }),
						],
					},
					id,
				);
			const value = async (id = saree.id) => (await groups(id))[1]?.terms[0];
			const correct = (was: object, becomes: object) =>
				products.followAttribute(
					{ code: 'fabric', label: { en: 'fabric' }, terms: [] },
					valueCorrections([was as never], [becomes as never]),
					all,
				);

			it('that a product still has as it was picked follows, and nothing beside it', async () => {
				await saved({ ...before, sortOrder: 3 });
				await correct(before, after);
				expect(await value()).toEqual({ ...after, sortOrder: 3 });
				// The same value of another attribute, and another value of this one, stay.
				expect((await groups(saree.id))[0]?.terms).toEqual([before]);
				expect((await groups(saree.id))[1]?.terms[1]).toEqual({ ...before, code: 'cotton' });
			});

			it('with every colour of it at once, or none where the product has others of its own', async () => {
				const one = { ...before, hex: '#000000' };
				const two = { ...one, moreHex: ['#2e7d32'] };
				const three = { ...one, moreHex: ['#2e7d32', '#ffffff'] };
				await saved(one);
				await saved({ ...one, moreHex: ['#111111'] }, suit.id);
				await correct(one, two);
				expect(await value()).toEqual(two);
				expect(await value(suit.id)).toEqual({ ...one, moreHex: ['#111111'] });
				await correct(two, three);
				expect(await value()).toEqual(three);
				// The same colours in another order are another swatch.
				await correct({ ...one, moreHex: ['#ffffff', '#2e7d32'] }, one);
				expect(await value()).toEqual(three);
				await correct(three, one);
				expect(await value()).toEqual(one);
			});

			it('that a product chose itself stays, each by itself', async () => {
				await saved({ ...before, hex: '#111111' });
				await saved({ ...before, swatchVersionId: 'cut_own' }, suit.id);
				await correct(before, after);
				expect(await value()).toEqual({ ...after, hex: '#111111' });
				expect(await value(suit.id)).toEqual({
					...after,
					swatchAssetId: 'med_1',
					swatchVersionId: 'cut_own',
				});
			});

			it('that the attribute has for the first time goes where the product has none, and one taken away goes', async () => {
				const bare = { code: 'silk', label: { en: 'silk' } };
				await saved(bare);
				await saved({ ...bare, hex: '#111111' }, suit.id);
				await correct(bare, after);
				expect(await value()).toEqual(after);
				expect(await value(suit.id)).toEqual({ ...after, hex: '#111111' });
				await correct(after, { ...bare, subLabel: { en: 'Soft' } });
				expect(await value()).toEqual({ ...bare, subLabel: { en: 'Soft' } });
				expect(await value(suit.id)).toEqual({ ...bare, hex: '#111111', subLabel: { en: 'Soft' } });
			});

			it('is undone with the step it belongs to', async () => {
				await saved(before);
				await expect(
					tx.withTransaction(async () => {
						await correct(before, after);
						throw new Error('the step is refused');
					}),
				).rejects.toThrow('the step is refused');
				expect(await value()).toEqual(before);
			});
		});
	});

	describe('YouTube no longer plays a video', () => {
		const video = (videoId: string, over: Doc = {}) => ({ videoId, title: videoId, ...over });
		const marks = async (id: string) =>
			((await row(id))['videos'] as Doc[]).map((one) => [one['videoId'], one['unavailableSince']]);
		const monday = '2026-12-21T23:00:00.000Z';
		const later = '2026-12-28T23:00:00.000Z';

		it('marks it on every product that has it, from the first day on, and clears it when it plays again', async () => {
			await elsewhere({ videos: [video('gone'), video('plays', { unavailableSince: null })] });
			await elsewhere({ videos: [video('gone', { unavailableSince: monday }), video('other')] }, suit.id);

			await products.markVideos(['gone'], later);
			expect(await marks(saree.id)).toEqual([
				['gone', later],
				['plays', null],
			]);
			expect(await marks(suit.id)).toEqual([
				['gone', monday],
				['other', undefined],
			]);

			await products.markVideos(['gone', 'other'], null);
			expect(await marks(saree.id)).toEqual([
				['gone', null],
				['plays', null],
			]);
			expect(await marks(suit.id)).toEqual([
				['gone', null],
				['other', undefined],
			]);
			expect((await row(suit.id))['videos']).toMatchObject([{ title: 'gone' }, { title: 'other' }]);
		});
	});

	it('puts a set on the shop and leaves its pieces as they are', async () => {
		const bundles = new MongoProductBundleRepository();
		const set = { productId: saree.id, status: 'draft', levels: [{ code: 'saved meanwhile' }], extras: [] };
		await put(
			ProductBundleModel as never,
			{ _id: 'bundle_1', ...set },
			{ _id: 'bundle_2', ...set, productId: 'p2' },
		);
		await bundles.putLive('bundle_1');
		expect(await stored(ProductBundleModel as never, 'bundle_1')).toMatchObject({ ...set, status: 'live' });
		expect((await stored(ProductBundleModel as never, 'bundle_2'))?.['status']).toBe('draft');
		await expect(
			tx.withTransaction(async (context) => {
				await bundles.putLive('bundle_2', context);
				throw new Error('the step is refused');
			}),
		).rejects.toThrow('the step is refused');
		expect((await stored(ProductBundleModel as never, 'bundle_2'))?.['status']).toBe('draft');
	});
});
