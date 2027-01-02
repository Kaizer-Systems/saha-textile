import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AttributeChangeModel,
	AttributeDefinitionModel,
	AuditLogModel,
	MediaAssetModel,
	MongoAttributeChangeRepository,
	MongoProductRepository,
	MongoProductVariantRepository,
	ProductModel,
	SearchOutboxModel,
} from '@saha-textile/adapters-db-mongo';
import {
	AdminAttributeWrite,
	Product,
	ProductBulkWrite,
	ProductMerchandisingWrite,
	type ProductOptionTerm,
	ProductVariant,
} from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CatalogService } from '../src/catalog/catalog.service';
import { ProductBulkService } from '../src/catalog/product-bulk.service';
import { TaxonomyService } from '../src/catalog/taxonomy.service';
import { MEDIA_JOB_QUEUE } from '../src/infra/tokens';
import { LanguageStore } from '../src/languages/language-store';
import { bootOn, canRun, OWNER_ID, service, shutDown } from './accuracy/boot';
import { oneWithItsLine } from './accuracy/line-with-step';

/**
 * What a product copies of an attribute follows it right after the attribute's save, on the whole API and the replica
 * set: the names always, a corrected shade, default picture or second line where the product still has what it was
 * given. The search entry is asked for in the products' step, and the line of the edit log is written in the
 * attribute's. A product's own save takes the names from the attribute too, also from a form that was open while they
 * changed. More products than one step writes: `attribute-any-size-replica-set.test.ts`.
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/attribute-follows-replica-set.test.ts
 */
const DATABASE = 'saha_textile_attribute_follows_test';

describe.skipIf(!canRun())('the products that offer an attribute', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	const products = new MongoProductRepository();
	const jobs = vi.fn(async (_job: unknown) => undefined);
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
		// Where the tests run may have a search server (CI's has): this API is told of none.
		for (const name of ['MEILISEARCH_HOST', 'MEILISEARCH_HOSTS']) vi.stubEnv(name, '');
		app = await bootOn(DATABASE);
		vi.unstubAllEnvs();
		// Settings › Languages writes its first rows when it is first read: before the tests, not inside a refused save.
		await service(app, LanguageStore).refresh();
	}, 240_000);
	beforeEach(async () => {
		// The worker that deletes a cut nothing uses any more is a program of its own.
		jobs.mockClear();
		vi.spyOn(app.get(MEDIA_JOB_QUEUE, { strict: false }), 'enqueue').mockImplementation(jobs);
		await Promise.all([
			ProductModel.deleteMany({}),
			SearchOutboxModel.deleteMany({}),
			AttributeChangeModel.deleteMany({}),
		]);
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

	describe('are saved themselves', () => {
		const blue = { code: 'blue', slug: 'blue', label: { en: 'Blue' }, hex: '#0000aa' };
		const green = { code: 'green', slug: 'green', label: { en: 'Green' } };
		const colours = (...values: object[]) =>
			AdminAttributeWrite.parse({ code: 'colour', label: { en: 'Colour', bn: 'রং' }, terms: values });
		const redNow = { slug: 'red', ...red };
		const ruby = { ...redNow, label: { en: 'Ruby', bn: 'চুনি' } };
		const opened = (id: string) => service(app, CatalogService).adminDetail(id);
		type Form = Awaited<ReturnType<typeof opened>>;
		/** What the product form sends: everything as it was read, with these values of its colour. */
		const send = (form: Form, change: (values: ProductOptionTerm[]) => ProductOptionTerm[], over: object = {}) => {
			const [group] = form.content.optionGroups;
			const optionGroups = [{ ...group, terms: change(group?.terms ?? []) }];
			const body = { ...form, shippingCharges: undefined, metre: undefined, ...over };
			return service(app, CatalogService).updateMerchandising(
				form.id,
				ProductMerchandisingWrite.parse({ ...body, content: { ...form.content, optionGroups } }),
				OWNER_ID,
			);
		};
		const asPicked = (value: { code: string; label: object; hex?: string }) =>
			({
				code: value.code,
				label: value.label,
				...(value.hex ? { hex: value.hex } : {}),
				isBase: false,
				addonTemplateIds: [],
				requiresMeasurements: false,
				sortOrder: 1,
			}) as ProductOptionTerm;
		const values = async (id: string) =>
			(await group(id))?.terms.map((term) => [term.code, term.label.en, term.hex, term.priceDeltaINR]);
		/** Lets another save start once this product's step is about to write, and gives it half a second to finish. */
		const whileSaving = (method: 'change' | 'save', other: () => Promise<unknown>) => {
			let start!: () => void;
			// Begun out here, so that the other save is no part of the step it runs beside.
			const ended = new Promise<void>((go) => (start = go)).then(other).then(
				() => 'saved',
				(error: { response?: { issues?: { code: string }[] } }) => error.response?.issues?.[0]?.code,
			);
			const real = MongoProductRepository.prototype[method] as (...given: unknown[]) => Promise<unknown>;
			vi.spyOn(MongoProductRepository.prototype, method).mockImplementationOnce(async function (
				this: MongoProductRepository,
				...given: unknown[]
			) {
				start();
				await Promise.race([ended, new Promise((go) => setTimeout(go, 500))]);
				return real.apply(this, given);
			} as never);
			return ended;
		};

		beforeEach(async () => {
			await offers('p_red', { ...asPicked(redNow), sortOrder: 0 });
			await ProductModel.updateOne({ _id: 'p_red' }, { $set: { status: 'disabled' } });
			await new MongoProductVariantRepository().save(
				ProductVariant.parse({
					id: 'var_red',
					productId: 'p_red',
					sku: 'SKU-p_red',
					status: 'live',
					optionSelections: [{ attributeCode: 'base', termCode: 'base' }],
					optionSelectionHash: 'base',
					isBaseVariant: true,
					priceINR: 1_500,
				}),
			);
			await taxonomy().saveAttribute(colours(redNow, blue, green), OWNER_ID);
		});
		afterEach(() => vi.restoreAllMocks());

		it('with the names of now, from a form that was open while they changed', async () => {
			const form = await opened('p_red');
			await taxonomy().saveAttribute(colours(ruby, { ...blue, label: { en: 'Sky' }, hex: '#87ceeb' }), OWNER_ID);
			// Nothing said of the options: the names stay as the attribute gave them.
			await send(form, (terms) => terms, { featured: true });
			expect(await values('p_red')).toEqual([['red', 'Ruby', '#b00020', undefined]]);
			await send(form, ([first]) => [{ ...first!, priceDeltaINR: 90 }, asPicked(blue)]);
			expect(await values('p_red')).toEqual([
				['red', 'Ruby', '#b00020', 90],
				['blue', 'Sky', '#87ceeb', undefined],
			]);
			expect((await group('p_red'))?.label).toEqual({ en: 'Colour', bn: 'রং' });
		});

		it('with the corrected shade and second line beside the new name, also before its turn to follow has come', async () => {
			const form = await opened('p_red');
			// The change is written down and waits: the product still has the old name and the old shade.
			vi.spyOn(MongoAttributeChangeRepository.prototype, 'next').mockResolvedValue(null);
			const garnet = { ...ruby, hex: '#733635', subLabel: { en: 'Deep', bn: 'গাঢ়' } };
			await taxonomy().saveAttribute(colours(garnet, blue, green), OWNER_ID);
			expect(await values('p_red')).toEqual([['red', 'Red', '#b00020', undefined]]);
			await send(form, ([first]) => [{ ...first!, priceDeltaINR: 90 }]);
			expect(await values('p_red')).toEqual([['red', 'Ruby', '#733635', 90]]);

			await ProductModel.updateOne(
				{ _id: 'p_red' },
				{ $set: { 'optionGroups.0.terms.0.hex': '#b00020', 'optionGroups.0.terms.0.label': { en: 'Red' } } },
			);
			const { rows } = await service(app, ProductBulkService).duplicate(
				ProductBulkWrite.parse({ ids: ['p_red'], dryRun: false }),
				OWNER_ID,
			);
			expect(await values(rows[0]!.copyId!)).toEqual([['red', 'Ruby', '#733635', 90]]);
		});

		it('with the picture it has now, from a form that still shows one deleted since', async () => {
			const media = (...ids: string[]) =>
				MediaAssetModel.collection.insertMany(ids.map((id) => ({ _id: id, deletedAt: null })) as never);
			const picture = async () => {
				const [term] = (await group('p_red'))?.terms ?? [];
				return [term?.swatchAssetId, term?.swatchVersionId, term?.priceDeltaINR];
			};
			const cut = (id: string) => ({ ...redNow, swatchAssetId: id, swatchVersionId: `${id}_1` });
			await MediaAssetModel.collection.deleteMany({});
			await media('med_first', 'med_own');
			await taxonomy().saveAttribute(colours(cut('med_first'), blue, green), OWNER_ID);
			await ProductModel.updateOne(
				{ _id: 'p_red' },
				{
					$set: {
						'optionGroups.0.terms.0.swatchAssetId': 'med_first',
						'optionGroups.0.terms.0.swatchVersionId': 'med_first_1',
					},
				},
			);
			const form = await opened('p_red');
			// The default picture is cut again and the product follows, so nothing uses the first cut: the worker deletes it.
			await media('med_second');
			await taxonomy().saveAttribute(colours(cut('med_second'), blue, green), OWNER_ID);
			await MediaAssetModel.collection.deleteOne({ _id: 'med_first' as never });
			await send(form, ([first]) => [{ ...first!, priceDeltaINR: 90 }]);
			expect(await picture()).toEqual(['med_second', 'med_second_1', 90]);
			// One that is there is the person's choice.
			await send(form, ([first]) => [{ ...first!, swatchAssetId: 'med_own', swatchVersionId: 'own_1' }]);
			expect(await picture()).toEqual(['med_own', 'own_1', undefined]);
			expect(jobs).toHaveBeenLastCalledWith({ type: 'drop-cut', assetId: 'med_second' });
		});

		it('with the new name of a value that is picked at the same moment', async () => {
			const claims = async () => (await AttributeDefinitionModel.findOne({ code: 'colour' }).lean())?.claims ?? 0;
			const before = await claims();
			const sky = { ...blue, label: { en: 'Sky' } };
			const renamed = whileSaving('change', () =>
				taxonomy().saveAttribute(colours(redNow, sky, green), OWNER_ID),
			);
			await send(await opened('p_red'), (terms) => [...terms, asPicked(blue)]);
			expect(await renamed).toBe('saved');
			expect((await values('p_red'))?.map(([, name]) => name)).toEqual(['Red', 'Sky']);
			expect(await claims()).toBe(before + 1);
		});

		it('and keep a value from being deleted that is picked at the same moment', async () => {
			const deleted = whileSaving('change', () => taxonomy().saveAttribute(colours(redNow, blue), OWNER_ID));
			await send(await opened('p_red'), (terms) => [...terms, asPicked(green)]);
			expect(await deleted).toBe('attribute_values_in_use');
			expect((await taxonomy().listAttributes())[0]?.terms.map((term) => term.code)).toContain('green');
		});

		it('never with a value that was deleted before; it is named, and nothing is saved', async () => {
			const form = await opened('p_red');
			await taxonomy().saveAttribute(colours(redNow, blue), OWNER_ID);
			const lines = await AuditLogModel.countDocuments({});
			await expect(send(form, (terms) => [...terms, asPicked(green)], { featured: true })).rejects.toMatchObject({
				status: 400,
				response: {
					issues: [
						{
							code: 'product_value_missing',
							path: 'optionGroups',
							params: { attribute: 'Colour', value: 'Green' },
						},
					],
				},
			});
			expect(await values('p_red')).toEqual([['red', 'Red', '#b00020', undefined]]);
			expect(await products.findById('p_red', 'admin')).toMatchObject({ featured: false });
			expect(await AuditLogModel.countDocuments({})).toBe(lines);
		});

		it('as they are with a value they have carried for long, until somebody changes it', async () => {
			await AttributeDefinitionModel.updateOne({ code: 'colour' }, { $pull: { terms: { code: 'red' } } });
			await send(await opened('p_red'), (terms) => [...terms, asPicked(blue)], { featured: true });
			expect(await values('p_red')).toEqual([
				['red', 'Red', '#b00020', undefined],
				['blue', 'Blue', '#0000aa', undefined],
			]);
			await expect(
				send(await opened('p_red'), (terms) => terms.map((term) => ({ ...term, priceDeltaINR: 10 }))),
			).rejects.toMatchObject({ response: { issues: [{ params: { attribute: 'Colour', value: 'Red' } }] } });
		});

		it('and copied with the new name of a value that gets it at the same moment', async () => {
			const renamed = whileSaving('save', () => taxonomy().saveAttribute(colours(ruby, blue, green), OWNER_ID));
			const { rows } = await service(app, ProductBulkService).duplicate(
				ProductBulkWrite.parse({ ids: ['p_red'], dryRun: false }),
				OWNER_ID,
			);
			expect(await renamed).toBe('saved');
			expect((await values(rows[0]!.copyId!))?.map(([, name]) => name)).toEqual(['Ruby']);
		});
	});
});
