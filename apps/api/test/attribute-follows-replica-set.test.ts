import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { MongoProductRepository, ProductModel, SearchOutboxModel } from '@saha-textile/adapters-db-mongo';
import { AdminAttributeWrite, Product, type ProductOptionTerm } from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { TaxonomyService } from '../src/catalog/taxonomy.service';
import { LanguageStore } from '../src/languages/language-store';
import { bootOn, canRun, OWNER_ID, service, shutDown } from './accuracy/boot';
import { oneWithItsLine } from './accuracy/line-with-step';

/**
 * What a product copies of an attribute follows it in the step of the attribute's save, on the whole API and the
 * replica set: the names always, a corrected shade, default picture or second line where the product still has what it
 * was given. The search entry is asked for in the same step, and the line of the edit log is written in it.
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/attribute-follows-replica-set.test.ts
 */
const DATABASE = process.env.MONGODB_DB_NAME ?? 'saha_textile_attribute_follows_test';

describe.skipIf(!canRun())('the products that offer an attribute', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	const products = new MongoProductRepository();
	const taxonomy = () => service(app, TaxonomyService);
	const red = {
		code: 'red',
		label: { en: 'Red', bn: 'লাল' },
		hex: '#b00020',
		swatchAssetId: 'med_red',
		swatchVersionId: 'cut_1',
		subLabel: { en: 'Bright' },
	};
	const colour = (value: object, label = { en: 'Colour', bn: 'রং' }) =>
		AdminAttributeWrite.parse({ code: 'colour', label, terms: [{ slug: 'red', ...value }] });
	const corrected = {
		...red,
		label: { en: 'Ruby', bn: 'চুনি' },
		hex: '#9b111e',
		swatchVersionId: 'cut_2',
		subLabel: { en: 'Deep', bn: 'গাঢ়' },
	};
	const offers = (id: string, value: Partial<ProductOptionTerm> | null) =>
		products.save(
			Product.parse({
				id,
				type: 'simple',
				sku: `SKU-${id}`,
				title: { en: id },
				slug: id.replaceAll('_', '-'),
				basePriceINR: 1_500,
				status: 'live',
				optionGroups: value
					? [
							{
								attributeCode: 'colour',
								label: { en: 'Colour', bn: 'রং' },
								semanticRole: 'filter_only',
								displayStyle: 'color_swatch',
								terms: [value],
							},
						]
					: [],
			}),
		);
	const group = async (id: string) => (await products.findById(id, 'admin'))?.optionGroups[0];
	const waiting = async () =>
		(await SearchOutboxModel.find({ doneAt: null }).sort({ _id: 1 }).lean()).map((row) => row._id);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		// Settings › Languages writes its first rows when it is first read: before the tests, not inside a refused save.
		await service(app, LanguageStore).refresh();
	}, 240_000);
	beforeEach(async () => {
		await Promise.all([ProductModel.deleteMany({}), SearchOutboxModel.deleteMany({})]);
		await taxonomy().saveAttribute(colour(red), OWNER_ID);
	});
	afterAll(() => shutDown(app));

	it('take its new names, and each correction they have not decided themselves, all together with the save', async () => {
		await offers('p_as_picked', red);
		await offers('p_own_shade', { ...red, hex: '#111111' });
		await offers('p_own_cut', { ...red, swatchVersionId: 'cut_own' });
		await offers('p_without', null);
		const { done, line } = await oneWithItsLine('catalog.attribute.save', () =>
			taxonomy().saveAttribute(colour(corrected, { en: 'Shade', bn: 'আভা' }), OWNER_ID),
		);
		expect(line).toMatchObject({ actorUserId: OWNER_ID, entityId: done.id, metadata: { code: 'colour' } });
		for (const id of ['p_as_picked', 'p_own_shade', 'p_own_cut'])
			expect((await group(id))?.label).toEqual({ en: 'Shade', bn: 'আভা' });
		expect((await group('p_as_picked'))?.terms).toMatchObject([corrected]);
		expect((await group('p_own_shade'))?.terms).toMatchObject([{ ...corrected, hex: '#111111' }]);
		expect((await group('p_own_cut'))?.terms).toMatchObject([{ ...corrected, swatchVersionId: 'cut_own' }]);
		expect(await group('p_without')).toBeUndefined();
		// This API has no search server, as if it stopped right after the save: the worker finds them in the queue.
		expect(await waiting()).toEqual(['p_as_picked', 'p_own_cut', 'p_own_shade']);
	});

	it('keep a value from being taken off it, and the attribute from being deleted, until none offers it', async () => {
		await offers('p_as_picked', red);
		const without = AdminAttributeWrite.parse({ code: 'colour', label: { en: 'Colour' }, terms: [] });
		await expect(taxonomy().saveAttribute(without, OWNER_ID)).rejects.toMatchObject({
			response: { issues: [{ code: 'attribute_values_in_use', params: { values: 'red' } }] },
		});
		await expect(taxonomy().deleteAttribute('colour', OWNER_ID)).rejects.toMatchObject({
			response: { issues: [{ code: 'attribute_in_use' }] },
		});
		await ProductModel.deleteMany({});
		const { line } = await oneWithItsLine('catalog.attribute.delete', () =>
			taxonomy().deleteAttribute('colour', OWNER_ID),
		);
		expect(line).toMatchObject({ entityId: 'colour', metadata: { code: 'colour' } });
		expect((await taxonomy().listAttributes()).map((row) => row.code)).not.toContain('colour');
	});
});
