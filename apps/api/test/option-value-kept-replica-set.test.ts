import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AttributeDefinitionModel, ProductModel, ProductVariantModel } from '@saha-textile/adapters-db-mongo';
import { type AdminProductDetail, ProductMerchandisingWrite } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CartLinesService } from '../src/cart/cart-lines.service';
import { CatalogPublicService } from '../src/catalog/catalog-public.service';
import { CatalogService } from '../src/catalog/catalog.service';
import { bootOn, canRun, OWNER_ID, service, shutDown } from './accuracy/boot';
import { oneStore } from './accuracy/one-store';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';

/**
 * What a value costs that leaves a product's options while its pieces are still on the shelf, and what brings it back:
 * the product form's own save on the whole API and the replica set.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_option_value_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/option-value-kept-replica-set.test.ts
 */
const DATABASE = process.env.MONGODB_DB_NAME ?? 'saha_textile_option_value_test';
const { productId, hsn } = CATALOGUE.kurta;
const SLUG = 'acc-kurta';
const RED = 'var_opt_red';
const BLUE = 'var_opt_blue';

type Colour = AdminProductDetail['content']['optionGroups'][number]['terms'][number];

describe.skipIf(!canRun())('an option value of a product with stock', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;

	const opened = () => service(app, CatalogService).adminDetail(productId);
	/** What the product form sends for what it has open: everything as it was read, and what a person changed. */
	const saved = async (form: AdminProductDetail) => {
		const write = ProductMerchandisingWrite.parse({ ...form, shippingCharges: undefined, metre: undefined });
		await service(app, CatalogService).updateMerchandising(productId, write, OWNER_ID);
	};
	/** The open form with these values of its colour, and this said of the blue variant. */
	const changed = (form: AdminProductDetail, colours: readonly Colour[], blueIsAvailable: boolean) => ({
		...form,
		content: {
			...form.content,
			optionGroups: form.content.optionGroups.map((group) => ({ ...group, terms: [...colours] })),
		},
		variants: form.variants.map((row) => (row.id === BLUE ? { ...row, available: blueIsAvailable } : row)),
	});
	const blueRow = () => ProductVariantModel.findById(BLUE).lean<Record<string, unknown>>().exec();
	/** Whether a shopper can put the blue one in a cart. */
	const sellsBlue = async () => {
		const page = await service(app, CatalogPublicService).page(SLUG);
		const added = await service(app, CartLinesService)
			.add({ productId, variationId: BLUE, quantity: 1 }, {})
			.then(
				({ view }) => (view.lines[0]?.available ?? 0) > 0,
				() => false,
			);
		expect(page.variants.some((row) => row.id === BLUE && row.buyable)).toBe(added);
		return added;
	};

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		await oneStore(app, '2026-04-01');
		await addCatalogue();
		const term = (code: string, en: string, more: object = {}) => ({ code, slug: code, label: { en }, ...more });
		// Blue was hidden in Settings › Attributes: no new product offers it, the ones that have it keep it.
		await AttributeDefinitionModel.collection.insertOne({
			_id: 'att_color' as never,
			code: 'color',
			label: { en: 'Colour' },
			terms: [term('red', 'Red'), term('blue', 'Blue', { hidden: true })],
		});
		const option = (code: string, en: string, sortOrder: number) => ({
			code,
			label: { en },
			isBase: false,
			addonTemplateIds: [],
			requiresMeasurements: false,
			sortOrder,
		});
		await ProductModel.updateOne(
			{ _id: productId },
			{
				$set: {
					media: { gallery: [], compound: [], altOverrides: {}, versions: {} },
					optionGroups: [
						{
							attributeCode: 'color',
							label: { en: 'Colour' },
							semanticRole: 'variation_axis',
							displayStyle: 'rectangle',
							requiredSelection: false,
							defaultTermCode: null,
							terms: [option('red', 'Red', 0), option('blue', 'Blue', 1)],
						},
					],
				},
			},
		);
		await ProductVariantModel.deleteMany({ productId });
		const variant = (_id: string, colour: string, isBaseVariant: boolean) => ({
			_id,
			productId,
			sku: `ACC-KRT-${colour.toUpperCase()}`,
			status: 'live',
			optionSelections: [{ attributeCode: 'color', termCode: colour }],
			optionSelectionHash: `color:${colour}`,
			isBaseVariant,
			priceINR: 3_200,
			compareAtPriceINR: 3_200,
			salePriceINR: 2_900,
			taxProfile: { hsnCode: hsn, taxClassId: null },
			stock: { tracked: true, quantity: 5, held: 0, reserved: 0, lowStockThreshold: null, allowBackorder: false },
		});
		await ProductVariantModel.collection.insertMany([
			variant(RED, 'red', true),
			variant(BLUE, 'blue', false),
		] as never[]);
	}, 240_000);
	afterAll(() => shutDown(app));

	it('is sold while it is on the product, also once it is hidden in Settings › Attributes', async () => {
		await saved(await opened());
		expect(await sellsBlue()).toBe(true);
	});

	it('takes its pieces off the shop when a save leaves it out, and brings them back with the value and Available', async () => {
		const before = await opened();
		const both = before.content.optionGroups[0]?.terms ?? [];

		// The save without blue: its variant is switched off. The pieces, the price and the row itself stay.
		await saved(changed(before, both.slice(0, 1), true));
		expect(await blueRow()).toMatchObject({
			status: 'disabled',
			priceINR: 3_200,
			salePriceINR: 2_900,
			stock: { quantity: 5 },
		});
		expect(await sellsBlue()).toBe(false);
		// The trace the list of suspects looks for: switched off, pieces on hand, and a value the product does not have.
		const without = await opened();
		expect(without.content.optionGroups[0]?.terms.map((row) => row.code)).toEqual(['red']);
		expect(without.variants.find((row) => row.id === BLUE)).toMatchObject({
			label: 'Blue',
			available: false,
			quantity: 5,
		});

		// The value alone, put on the product again, does not sell them: the variant is still set to Not available.
		await saved(changed(without, both, false));
		expect(await blueRow()).toMatchObject({ status: 'disabled', stock: { quantity: 5 } });
		expect(await sellsBlue()).toBe(false);

		// Set to Available as well, the same variant sells its five pieces at its own price.
		await saved(changed(await opened(), both, true));
		expect(await blueRow()).toMatchObject({ status: 'live', priceINR: 3_200, salePriceINR: 2_900 });
		expect(await sellsBlue()).toBe(true);

		// Left out again: one save brings back both, for the form lists the variant all along.
		await saved(changed(await opened(), both.slice(0, 1), true));
		expect(await sellsBlue()).toBe(false);
		await saved(changed(await opened(), both, true));
		expect(await blueRow()).toMatchObject({ status: 'live', stock: { quantity: 5 } });
		expect(await sellsBlue()).toBe(true);
		expect(await ProductVariantModel.countDocuments({ productId })).toBe(2);
	});
});
