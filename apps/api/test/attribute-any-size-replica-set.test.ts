import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AttributeChangeModel,
	AttributeDefinitionModel,
	AuditLogModel,
	MongoAttributeChangeRepository,
	MongoProductRepository,
	ProductModel,
	SearchOutboxModel,
} from '@saha-textile/adapters-db-mongo';
import { AdminAttributeWrite } from '@saha-textile/contracts';
import { ATTRIBUTE_PRODUCTS_AT_ONCE } from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { TaxonomyService } from '../src/catalog/taxonomy.service';
import { LanguageStore } from '../src/languages/language-store';
import { composeAttributeFollow } from '../src/worker/attribute-follow';
import { bootOn, canRun, OWNER_ID, service, shutDown } from './accuracy/boot';
import { meanwhile } from './accuracy/meanwhile';
import { saveAttributeAsItIs } from './attribute-as-it-is';

/**
 * An attribute that more products offer than one step can write, on the whole API and the replica set. Its save writes
 * down that they have to follow, in its own step; the first of them follow right after it, the rest with the worker, a
 * part in a step. Two passes at once, one that is stopped, a product saved beside it and a second save of the attribute
 * all end with every product as the attribute is now.
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/attribute-any-size-replica-set.test.ts
 */
const DATABASE = 'saha_textile_attribute_size_test';
const ALL = ATTRIBUTE_PRODUCTS_AT_ONCE * 2 + 200;
const idOf = (at: number) => `p_${String(at).padStart(5, '0')}`;
const LAST = idOf(ALL - 1);

describe.skipIf(!canRun())('an attribute that many products offer', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	const taxonomy = () => service(app, TaxonomyService);
	const colour = (name: string, hex: string) =>
		AdminAttributeWrite.parse({
			expectedUpdatedAt: null,
			code: 'colour',
			label: { en: 'Colour' },
			terms: [{ code: 'red', slug: 'red', label: { en: name }, hex }],
		});
	const save = (name: string, hex: string) => saveAttributeAsItIs(taxonomy(), colour(name, hex), OWNER_ID);
	const pass = () => composeAttributeFollow(() => new Date())();
	/** What the products say of the value, each pair of name and shade with the number of products that have it. */
	const said = async () => {
		const rows = await ProductModel.aggregate<{ _id: string; products: number }>([
			{ $unwind: '$optionGroups' },
			{ $unwind: '$optionGroups.terms' },
			{
				$group: {
					_id: { $concat: ['$optionGroups.terms.label.en', ' ', '$optionGroups.terms.hex'] },
					products: { $sum: 1 },
				},
			},
			{ $sort: { _id: 1 } },
		]).exec();
		return Object.fromEntries(rows.map((row) => [row._id, row.products]));
	};
	const waiting = () => AttributeChangeModel.find().sort({ order: 1 }).lean();
	/** The products asked for, also those the API's own search job has sent since: their rows stay. */
	const asked = () => SearchOutboxModel.countDocuments({});

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		await service(app, LanguageStore).refresh();
	}, 240_000);
	beforeEach(async () => {
		for (const model of [ProductModel, SearchOutboxModel, AttributeChangeModel, AttributeDefinitionModel])
			await model.collection.deleteMany({});
		await save('Red', '#b00020');
		const value = { code: 'red', label: { en: 'Red' }, hex: '#b00020', sortOrder: 0 };
		await ProductModel.insertMany(
			Array.from({ length: ALL }, (_, at) => ({
				_id: idOf(at),
				type: 'simple',
				sku: `SKU-${idOf(at)}`,
				title: { en: idOf(at) },
				slug: `saree-${at}`,
				basePriceINR: 1_500,
				status: 'live',
				optionGroups: [
					{ attributeCode: 'colour', label: { en: 'Colour' }, semanticRole: 'filter_only', terms: [value] },
				],
			})),
		);
	});
	afterEach(() => vi.restoreAllMocks());
	afterAll(() => shutDown(app));

	it('is saved at once, and every product has followed it once, when two passes run at the same moment', async () => {
		await save('Ruby', '#9b111e');
		// The first have followed, each whole: no product has the new name beside the old shade.
		expect(await said()).toEqual({
			'Red #b00020': ALL - ATTRIBUTE_PRODUCTS_AT_ONCE,
			'Ruby #9b111e': ATTRIBUTE_PRODUCTS_AT_ONCE,
		});
		expect(await asked()).toBe(ATTRIBUTE_PRODUCTS_AT_ONCE);
		expect(await waiting()).toMatchObject([{ code: 'colour', after: idOf(ATTRIBUTE_PRODUCTS_AT_ONCE - 1) }]);

		const [one, other] = await Promise.all([pass(), pass()]);
		expect([...one.failed, ...other.failed]).toEqual([]);
		expect(one.products + other.products).toBe(ALL - ATTRIBUTE_PRODUCTS_AT_ONCE);
		expect(await said()).toEqual({ 'Ruby #9b111e': ALL });
		expect(await asked()).toBe(ALL);
		expect(await waiting()).toEqual([]);
		expect(await pass()).toEqual({ products: 0, failed: [] });
	});

	it('goes on where it was when a pass is stopped: what the stopped part wrote is not there', async () => {
		await save('Ruby', '#9b111e');
		const half = await said();
		const stopped = vi
			.spyOn(MongoAttributeChangeRepository.prototype, 'moveOn')
			.mockRejectedValueOnce(new Error('the server stops'));
		expect(await pass()).toEqual({ products: 0, failed: [{ code: 'colour', error: 'Error: the server stops' }] });
		expect(stopped).toHaveBeenCalledOnce();
		expect(await said()).toEqual(half);
		expect(await asked()).toBe(ATTRIBUTE_PRODUCTS_AT_ONCE);
		expect(await pass()).toEqual({ products: ALL - ATTRIBUTE_PRODUCTS_AT_ONCE, failed: [] });
		expect(await said()).toEqual({ 'Ruby #9b111e': ALL });
		expect(await asked()).toBe(ALL);
	});

	it('is not saved, nor its line, when what its products have to follow cannot be written down', async () => {
		const lines = await AuditLogModel.countDocuments({});
		vi.spyOn(MongoAttributeChangeRepository.prototype, 'ask').mockRejectedValueOnce(new Error('the server stops'));
		await expect(save('Ruby', '#9b111e')).rejects.toThrow('the server stops');
		expect((await taxonomy().listAttributes())[0]?.terms[0]?.label).toEqual({ en: 'Red' });
		expect(await AuditLogModel.countDocuments({})).toBe(lines);
		expect(await said()).toEqual({ 'Red #b00020': ALL });
	});

	it('leaves what somebody saves of a product at the same moment, and gives that product its names too', async () => {
		await save('Ruby', '#9b111e');
		// One of the part that is being written: that part runs again, and finds what was saved.
		const other = idOf(ATTRIBUTE_PRODUCTS_AT_ONCE + 5);
		const beside = meanwhile(MongoProductRepository.prototype, 'followAttribute', 'before', () =>
			ProductModel.updateOne(
				{ _id: other },
				{
					$set: { basePriceINR: 2_400, 'optionGroups.0.terms.0.hex': '#111111' },
				},
			).exec(),
		);
		expect(await pass()).toEqual({ products: ALL - ATTRIBUTE_PRODUCTS_AT_ONCE, failed: [] });
		expect(beside.calls()).toBe(3);
		const product = await new MongoProductRepository().findById(other, 'admin');
		expect(product?.basePriceINR).toBe(2_400);
		expect(product?.optionGroups[0]?.terms[0]).toMatchObject({ label: { en: 'Ruby' }, hex: '#111111' });
		expect(await said()).toEqual({ 'Ruby #111111': 1, 'Ruby #9b111e': ALL - 1 });
	});

	it('ends as it was saved last, for each product, when it is saved again while the first change still runs', async () => {
		await ProductModel.updateOne({ _id: LAST }, { $set: { 'optionGroups.0.terms.0.hex': '#111111' } });
		await save('Ruby', '#9b111e');
		await save('Garnet', '#733635');
		// The second save took up the first change, whose next products went to the last name and shade at once.
		expect(await said()).toEqual({
			'Garnet #733635': ATTRIBUTE_PRODUCTS_AT_ONCE,
			'Red #111111': 1,
			'Red #b00020': ALL - ATTRIBUTE_PRODUCTS_AT_ONCE * 2 - 1,
			'Ruby #9b111e': ATTRIBUTE_PRODUCTS_AT_ONCE,
		});
		expect((await waiting()).map((row) => [row.order, row.after])).toEqual([
			[1, idOf(ATTRIBUTE_PRODUCTS_AT_ONCE * 2 - 1)],
			[2, ''],
		]);
		expect(await pass()).toEqual({ products: ALL - ATTRIBUTE_PRODUCTS_AT_ONCE * 2 + ALL, failed: [] });
		// A shade chosen on the product itself stays through both.
		expect(await said()).toEqual({ 'Garnet #111111': 1, 'Garnet #733635': ALL - 1 });
		expect(await waiting()).toEqual([]);
	});

	it('takes one of two saves at the same moment, and every product ends as that one', async () => {
		const { updatedAt } = (await taxonomy().listAttributes())[0]!;
		const forms = [colour('Ruby', '#9b111e'), colour('Garnet', '#733635')];
		const saves = await raceAtOnce(2, (index) =>
			taxonomy().saveAttribute({ ...forms[index]!, expectedUpdatedAt: updatedAt ?? null }, OWNER_ID),
		);
		expect(saves.filter(({ ok }) => ok)).toHaveLength(1);
		const [now] = (await taxonomy().listAttributes())[0]!.terms;
		// Of the one that was refused nothing waits.
		expect((await waiting()).map(({ order }) => order)).toEqual([1]);
		expect((await pass()).failed).toEqual([]);
		expect(await said()).toEqual({ [`${now!.label.en} ${now!.hex}`]: ALL });
	});
});
