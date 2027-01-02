import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { newZoneRule } from '@core/zones/zone-blocks';
import { type CatalogProductWrite } from '@data-access/interfaces/catalog-product.interface';
import { FormCategory } from '@features/category/form-category/form-category';
import { CouponBuilder, blankCoupon } from '@features/coupon/coupon-builder';
import { FormEvent } from '@features/event/form-event/form-event';
import { FormFaq } from '@features/faq/form-faq/form-faq';
import { FormProduct } from '@features/product/form-product/form-product';
import { FormSearchTerm } from '@features/search-term/form-search-term/form-search-term';
import { ZoneEditor } from '@features/zone/zone-editor';

import { ShopAnswers, openForm } from './saved-picks.testing';

import type { CouponWrite, ShopEventWrite, ZoneRule } from '@saha-textile/contracts';

/**
 * Saved picks stay saved (a sale lost its products with their price rules, a coupon its customers: whatever the picker
 * had no name for was gone after one more pick). Each form is opened with its real picker, touched and saved, and what
 * it sends is read: every pick that was saved is in it, but for the one the person took out.
 */

let shop: ShopAnswers;
beforeEach(() => {
	vi.useFakeTimers();
	shop = new ShopAnswers();
	// Out of stock and in sizes: products no cross-sell picker offers, though each may have been picked before.
	shop.product('p3').stock = 0;
	shop.product('p4').variantCount = 3;
	// On the shop already: no launch offers it any more.
	shop.product('p6').status = 'live';
});
afterEach(() => {
	vi.useRealTimers();
	document.body.innerHTML = '';
});

/** One on every first page, three the pickers leave out, one far down the list, and one whose product was deleted. */
const SAVED = ['p2', 'p3', 'p4', 'p6', 'p120', 'p_gone'];

const product = (change: object = {}) => ({
	id: 'p1',
	slug: 'product-1',
	title: 'Product 1',
	sku: 'SKU-1',
	type: 'variable',
	status: 'live',
	published: false,
	shipping: { weightGrams: 500, lengthCm: 1, widthCm: 2, heightCm: 3 },
	hsnCode: '5007',
	estimatedDeliveryText: null,
	madeToOrder: false,
	lowStockThreshold: 2,
	pinnedBadges: [],
	hiddenBadges: [],
	replacementPath: null,
	addonPriceINR: null,
	featured: true,
	content: content(),
	images: [],
	relatedProductIds: [],
	upsellProductIds: [],
	crossSellProductIds: [],
	freeWith: null,
	videos: [],
	variants: [variant('v1', 'red')],
	...change,
});
const content = (change: object = {}) => ({
	title: { en: 'Silk' },
	shortDescription: { en: 'Short' },
	description: { en: 'Long' },
	metaTitle: {},
	metaDescription: {},
	categoryIds: ['c1'],
	optionGroups: [],
	addonTemplateCode: null,
	imageMode: 'simple',
	gallery: ['m1'],
	compound: [],
	altOverrides: {},
	...change,
});
const variant = (id: string, colour: string) => ({
	id,
	label: colour,
	sku: id.toUpperCase(),
	mrpINR: 100,
	sellingINR: 90,
	quantity: 3,
	weightGrams: 10,
	lengthCm: 1,
	widthCm: 2,
	heightCm: 3,
	barcode: null,
	hsnCode: null,
	available: true,
	optionSelections: [{ attributeCode: 'colour', termCode: colour }],
});
const event = (type: 'sale' | 'launch', picks: string[]) => ({
	id: 'evt_1',
	type,
	name: 'Puja',
	status: 'draft',
	title: { en: 'Puja' },
	message: { en: '' },
	startsAt: null,
	endsAt: null,
	linkHref: null,
	showCountdown: true,
	showPopup: true,
	popupImageSide: 'right',
	popupAssetIds: [],
	imageVersions: {},
	nowLiveDays: 3,
	launch: {
		categoryIds: [],
		tagIds: [],
		productIds: type === 'launch' ? picks : [],
		heldProductIds: type === 'launch' ? ['p120'] : [],
	},
	sale: {
		categories: [],
		tags: [],
		products:
			type === 'sale'
				? picks.map((productId, at) => ({
						productId,
						rule: { kind: 'percent', value: 20 + at, skuPrices: {} },
					}))
				: [],
		includeSets: false,
	},
	revision: 4,
});
const coupon = (change: object) => ({
	...blankCoupon(),
	id: 'cpn_1',
	code: 'WEDDING10',
	title: 'Wedding',
	revision: 2,
	...change,
});

/** One picker of one form: the picks it opens with, and what the form sends of them when it is saved. */
interface Case {
	form: string;
	/** The saved picks, and the names on their chips. */
	saved?: string[];
	chips?: string[];
	/** One more to pick, and one that only a search finds. */
	more?: string;
	found?: string;
	gone?: string;
	fill: (saved: string[]) => void;
	open: () => ReturnType<typeof openForm<never>>;
	save: (page: never) => unknown;
	sent: () => unknown;
}
const withSku = (id: string) => `Product ${id.slice(1)} · SKU-${id.slice(1)}`;
const bare = (id: string) => `Product ${id.slice(1)}`;
const names = (name: (id: string) => string) =>
	SAVED.map((id) => (id === 'p_gone' ? 'scm_pick_gone_product' : name(id)));

const relation = (control: string, field: 'relatedProductIds' | 'upsellProductIds' | 'crossSellProductIds'): Case => ({
	form: `the product form: ${control}`,
	chips: names(bare),
	fill: (saved) => shop.answers.set('catalog/products/p1', product({ [field]: saved })),
	open: () =>
		openForm(shop, FormProduct as never, {
			id: 'p1',
			inputs: { type: 'edit' },
			tab: 'setup',
			picker: `#${control}, [formcontrolname=${control}]`,
		}),
	save: (page: FormProduct) => page.submit(),
	sent: () => shop.saved<CatalogProductWrite>('catalog/products/p1')[field],
});
const eventCase = (type: 'sale' | 'launch'): Case => ({
	form: `the ${type} form: products`,
	chips: names(withSku),
	fill: (saved) => {
		shop.answers.set('events/evt_1', event(type, saved));
		shop.answers.set('events/evt_1/review', { problems: [], items: [], prices: [], recipients: 0 });
	},
	open: () =>
		openForm(shop, FormEvent as never, {
			id: 'evt_1',
			tab: type === 'sale' ? 'event_discounts' : 'event_items',
			picker: `#${type}_products`,
		}),
	save: (page: FormEvent) => page.submit(),
	sent: () => {
		const body = shop.saved<ShopEventWrite>('events/evt_1');
		return type === 'sale' ? body.sale.products.map((line) => line.productId) : body.launch.productIds;
	},
});
const couponCase = (form: string, picker: number, fill: Case['fill'], sent: (body: CouponWrite) => unknown): Case => ({
	form: `the coupon builder: ${form}`,
	chips: names(withSku),
	fill,
	open: () => openForm(shop, CouponBuilder as never, { id: 'cpn_1', tab: 'cpn_tab_items', picker }),
	save: (page: CouponBuilder) => page.save(true),
	sent: () => sent(shop.saved<CouponWrite>('coupons/cpn_1')),
});
const buyerCase = (kind: 'customers' | 'businesses'): Case => {
	const field = kind === 'customers' ? 'customerIds' : 'businessIds';
	const url = kind === 'customers' ? 'orders/customers' : 'businesses/buyers';
	return {
		...couponCase(
			kind,
			0,
			(saved) => {
				shop.answers.set('coupons/cpn_1', coupon({ audience: { kind, [field]: saved } }));
				shop.answers.set(
					url,
					['b1', 'b2', 'b8', 'b9'].map((id) =>
						kind === 'customers'
							? { id, name: `Buyer ${id}`, email: null, phone: null, addressCount: 0 }
							: {
									id,
									name: `Buyer ${id}`,
									tradeName: id === 'b8' ? '' : `Buyer ${id}`,
									legalName: `Buyer ${id}`,
								},
					),
				);
			},
			(body) => (body.audience as Record<string, unknown>)[field],
		),
		saved: ['b1', 'b2', 'b_gone'],
		chips: ['Buyer b1', 'Buyer b2', `pick_gone_${kind === 'customers' ? 'customer' : 'business'}`],
		gone: 'b_gone',
		open: () => openForm(shop, CouponBuilder as never, { id: 'cpn_1', tab: 'cpn_tab_who', picker: 0 }),
	};
};

const CASES: Case[] = [
	eventCase('sale'),
	eventCase('launch'),
	relation('related_products', 'relatedProductIds'),
	relation('upsell_products', 'upsellProductIds'),
	relation('cross_sell_products', 'crossSellProductIds'),
	{
		...relation('free_with_products', 'relatedProductIds'),
		fill: (saved) =>
			shop.answers.set(
				'catalog/products/p1',
				product({
					freeWith: {
						items: saved.map((productId) => ({ productId, variantId: null, quantity: 2 })),
						take: 'all',
						count: null,
						from: null,
						required: true,
					},
				}),
			),
		sent: () =>
			shop.saved<CatalogProductWrite>('catalog/products/p1').freeWith?.items.map((item) => item.productId),
	},
	couponCase(
		'products',
		0,
		(saved) => shop.answers.set('coupons/cpn_1', coupon({ scope: { kind: 'products', productIds: saved } })),
		(body) => (body.scope as { productIds: string[] }).productIds,
	),
	couponCase(
		'left out',
		0,
		(saved) => shop.answers.set('coupons/cpn_1', coupon({ excludedProductIds: saved })),
		(body) => body.excludedProductIds,
	),
	buyerCase('customers'),
	buyerCase('businesses'),
	{
		form: 'the price zone editor: a product rule',
		chips: names(withSku),
		fill: (saved) => {
			const rule = { ...newZoneRule('product'), scope: { tier: 'product', productIds: saved } };
			shop.answers.set('zones/zone_1', {
				id: 'zone_1',
				code: 'WHOLESALE',
				name: 'Wholesale',
				description: '',
				status: 'draft',
				system: false,
				revision: 3,
				rules: [rule],
			});
		},
		open: () => openForm(shop, ZoneEditor as never, { id: 'zone_1', picker: 0 }),
		save: (page: ZoneEditor) => page.save(),
		sent: () =>
			(shop.saved<{ rules: ZoneRule[] }>('zones/zone_1').rules[0]?.scope as { productIds: string[] }).productIds,
	},
	{
		form: 'the FAQ form',
		chips: names(bare),
		fill: (saved) =>
			shop.answers.set('catalog/faq', {
				items: [
					{
						id: 'f1',
						question: { en: 'Q' },
						answer: { en: 'A' },
						status: 'live',
						scope: 'product',
						categoryIds: [],
						productIds: saved,
					},
				],
				total: 1,
			}),
		open: () => openForm(shop, FormFaq as never, { id: 'f1', picker: '#productIds, [formcontrolname=productIds]' }),
		save: (page: FormFaq) => page.submit(),
		sent: () => shop.saved<{ productIds: string[] }>('catalog/faq/f1').productIds,
	},
	{
		form: 'the search word form',
		chips: names(bare),
		fill: (saved) =>
			shop.answers.set('search-terms/s1', {
				term: {
					id: 's1',
					name: { en: 'Puja' },
					spellings: {},
					categoryIds: [],
					productIds: saved,
					status: 'live',
					revision: 1,
				},
				products: saved
					.filter((id) => id !== 'p_gone')
					.map((id) => ({ id, name: shop.product(id).title, image: null })),
			}),
		open: () =>
			openForm(shop, FormSearchTerm as never, {
				id: 's1',
				inputs: { id: 's1' },
				picker: '#products, [formcontrolname=products]',
			}),
		save: (page: FormSearchTerm) => page.submit(),
		sent: () => shop.saved<{ productIds: string[] }>('search-terms/s1').productIds,
	},
];

describe.each(CASES)('saved picks of $form', (row) => {
	const saved = row.saved ?? SAVED;
	const more = row.more ?? (row.saved ? 'b9' : 'p5');
	const found = row.found ?? (row.saved ? 'b8' : 'p77');
	const start = async () => {
		row.fill(saved);
		return row.open();
	};
	const sentBy = async (form: Awaited<ReturnType<typeof start>>) => {
		void row.save(form.page);
		await form.settle();
		return row.sent();
	};

	it('each have a chip with a name, and one that is gone says so', async () => {
		expect((await start()).chips()).toEqual(row.chips);
	});

	it('are all sent back when nothing was touched', async () => {
		expect(await sentBy(await start())).toEqual(saved);
	});

	it('are all sent back with one more picked', async () => {
		const form = await start();
		if (row.saved) await form.search('buyer');
		await form.pick(more);
		expect(await sentBy(form)).toEqual([...saved, more]);
	});

	it('are all sent back but the one that was taken out', async () => {
		const form = await start();
		await form.takeOff((row.chips as string[])[0] as string);
		expect(await sentBy(form)).toEqual(saved.slice(1));
	});

	it('let one that is gone be taken out', async () => {
		const form = await start();
		await form.takeOff((row.chips as string[]).at(-1) as string);
		expect(await sentBy(form)).toEqual(saved.slice(0, -1));
	});

	it('stay through a search that finds none of them, and a pick from it', async () => {
		const form = await start();
		await form.search(row.saved ? 'buyer' : 'product 77');
		await form.pick(found);
		expect.soft(form.errors).toEqual([]);
		expect(await sentBy(form)).toEqual([...saved, found]);
	});

	it('stay when their names can’t be read, which the field says and is then left alone', async () => {
		shop.refusesIds = true;
		const form = await start();
		expect.soft(form.chips()).toContain('scm_pick_name_unread');
		expect.soft(form.picker().box.disabled()).toBe(true);
		expect(await sentBy(form)).toEqual(saved);
	});
});

describe('what a pick carries', () => {
	it('stays with it in a sale: every saved product keeps its price rule when one more is picked', async () => {
		const row = eventCase('sale');
		row.fill(SAVED);
		const form = await row.open();
		await form.pick('p5');
		void row.save(form.page);
		await form.settle();
		const lines = shop.saved<ShopEventWrite>('events/evt_1').sale.products;
		expect(lines.map((line) => `${line.productId} ${line.rule.value}%`)).toEqual([
			'p2 20%',
			'p3 21%',
			'p4 22%',
			'p6 23%',
			'p120 24%',
			'p_gone 25%',
			'p5 10%',
		]);
	});

	it('stays with it in a launch: a product held back is still held back', async () => {
		const row = eventCase('launch');
		row.fill(SAVED);
		const form = await row.open();
		await form.pick('p5');
		void row.save(form.page);
		await form.settle();
		expect(shop.saved<ShopEventWrite>('events/evt_1').launch).toMatchObject({
			productIds: [...SAVED, 'p5'],
			heldProductIds: ['p120'],
		});
	});
});

describe('a product opened straight on its Setup tab', () => {
	it('keeps its picks when the product list answers before the product', async () => {
		shop.answers.set('catalog/products/p1', product({ relatedProductIds: SAVED }));
		shop.late.set('catalog/products/p1', 400);
		const form = await openForm(shop, FormProduct, {
			id: 'p1',
			inputs: { type: 'edit' },
			query: { tab: 'setup' },
			picker: '#related_products, [formcontrolname=related_products]',
		});
		form.page.submit();
		await form.settle();
		expect(shop.saved<CatalogProductWrite>('catalog/products/p1').relatedProductIds).toEqual(SAVED);
	});
});

describe('the values of a product’s option', () => {
	const term = (code: string, change: object = {}) => ({
		code,
		label: { en: code, bn: code },
		isBase: false,
		addonTemplateIds: [],
		requiresMeasurements: false,
		sortOrder: 0,
		...change,
	});
	const fill = () => {
		// Settings › Attributes: "old" was hidden after this product was made, "lost" was taken off the list.
		shop.answers.set('catalog/attributes', [
			{
				id: 'attr_1',
				code: 'colour',
				label: { en: 'Colour', bn: 'রং' },
				defaultRole: 'variation_axis',
				defaultDisplayStyle: 'rectangle',
				valueType: 'term',
				terms: [
					term('red'),
					term('old', { hidden: true }),
					term('green'),
					term('plain', { label: { en: 'plain' } }),
				],
			},
		]);
		shop.answers.set(
			'catalog/products/p1',
			product({
				content: content({
					optionGroups: [
						{
							attributeCode: 'colour',
							label: { en: 'Colour', bn: 'রং' },
							semanticRole: 'variation_axis',
							displayStyle: 'rectangle',
							requiredSelection: true,
							defaultTermCode: null,
							terms: [term('red'), term('old'), term('lost'), term('plain', { label: { en: 'plain' } })],
						},
					],
				}),
				variants: [variant('v1', 'red'), variant('v2', 'old'), variant('v3', 'lost'), variant('v4', 'plain')],
			}),
		);
	};
	const start = () => {
		fill();
		return openForm(shop, FormProduct, {
			id: 'p1',
			inputs: { type: 'edit' },
			tab: 'inventory',
			picker: '#values_0',
		});
	};
	const values = async (form: Awaited<ReturnType<typeof start>>) => {
		form.page.submit();
		await form.settle();
		return shop
			.saved<CatalogProductWrite>('catalog/products/p1')
			.content?.optionGroups[0]?.terms.map((one) => one.code);
	};

	it('all stay when nothing was touched', async () => {
		expect(await values(await start())).toEqual(['red', 'old', 'lost', 'plain']);
	});

	it('all stay when one more is picked: a hidden one, one off the list, and one with no name in this language', async () => {
		const form = await start();
		expect.soft(form.chips()).toEqual(['red', 'old: hidden', 'lost: no longer in Attributes', 'plain']);
		await form.pick('green');
		expect(await values(form)).toEqual(['red', 'old', 'lost', 'plain', 'green']);
	});

	it('all stay when one more is picked while the form is in Bengali', async () => {
		const form = await start();
		form.page.switchLanguage('bn');
		await form.settle();
		// "plain" has no Bengali name: it shows its English one.
		expect.soft(form.chips()).toContain('plain');
		await form.pick('green');
		expect(await values(form)).toEqual(['red', 'old', 'lost', 'plain', 'green']);
	});

	it('a hidden one is not offered to a product that does not have it', async () => {
		const form = await start();
		await form.takeOff('old: hidden');
		expect(form.offered()).not.toContain('old');
		expect(await values(form)).toEqual(['red', 'lost', 'plain']);
	});
});

describe('the categories a category also appears under', () => {
	const category = (id: string, change: object = {}) => ({
		id,
		name: { en: `Category ${id}` },
		description: {},
		seoTitle: {},
		seoDescription: {},
		slug: id,
		parentId: null,
		alsoUnder: [],
		path: id,
		productCount: 0,
		image: null,
		icon: null,
		imageVersions: {},
		hsnCode: null,
		returnable: true,
		shipping: null,
		...change,
	});
	const start = async (late: number) => {
		const rows = [category('c1', { alsoUnder: ['c2', 'c3'] }), category('c2'), category('c3'), category('c4')];
		shop.answers.set('catalog/categories', rows);
		shop.late.set('catalog/categories', late);
		return openForm(shop, FormCategory, {
			id: 'c1',
			inputs: {
				type: 'edit',
				categories: rows.map((row) => ({ id: row.id, name: row.name.en, slug: row.slug })),
			},
			picker: '#also_under',
		});
	};
	const sent = async (form: Awaited<ReturnType<typeof start>>) => {
		form.page.submit();
		await form.settle();
		return shop.sent.at(-1)?.body as { alsoUnder: string[] };
	};

	it.each([0, 400])(
		'all stay, untouched and with one more picked (the category answers after %i ms)',
		async (late) => {
			const form = await start(late);
			expect(form.chips()).toEqual(['Category c2', 'Category c3']);
			expect((await sent(form)).alsoUnder).toEqual(['c2', 'c3']);
			const again = await start(late);
			await again.pick('c4');
			expect((await sent(again)).alsoUnder).toEqual(['c2', 'c3', 'c4']);
		},
	);
});
