// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type OpenWith, ShopAnswers, openForm } from '@shared/ui/pick-box/saved-picks.testing';

import { FormProduct } from './form-product';

/**
 * The product form reads more than its product: the categories, the person's drafts, and on a new product the one Save has
 * just made. What isn't there yet, or couldn't be read, takes nothing away from the product and writes over no draft.
 */

const category = (id: string, slug: string, parentId: string | null) => ({
	id,
	slug,
	name: { en: slug },
	description: {},
	seoTitle: {},
	seoDescription: {},
	parentId,
	alsoUnder: [],
	hsnCode: null,
	returnable: true,
	shipping: null,
	image: null,
	icon: null,
	imageVersions: {},
	status: 'live',
});
const CATEGORIES = [category('c1', 'sarees', null), category('c2', 'silk', 'c1'), category('c3', 'gowns', null)];
const product = (change: { categoryIds?: string[] } = {}) => ({
	id: 'one',
	slug: 'silk',
	title: 'Silk',
	sku: 'SKU-1',
	type: 'simple',
	status: 'live',
	shipping: { weightGrams: 500, lengthCm: 1, widthCm: 2, heightCm: 3 },
	shippingCharges: { domesticINR: null, internationalFirstINR: null, internationalFurtherINR: null },
	pinnedBadges: [],
	hiddenBadges: [],
	tags: [],
	content: {
		title: { en: 'Silk' },
		shortDescription: { en: 'Short' },
		description: { en: 'Long' },
		metaTitle: {},
		metaDescription: {},
		estimatedDeliveryText: {},
		sareeLengthM: 5.5,
		blousePieceM: 0.8,
		categoryIds: ['c2'],
		optionGroups: [],
		addonTemplateCode: null,
		imageMode: 'simple',
		gallery: [],
		compound: [],
		altOverrides: {},
		versions: {},
		shareImage: null,
		faqEnabled: false,
		faq: [],
		...change,
	},
	images: [],
	relatedProductIds: [],
	upsellProductIds: [],
	crossSellProductIds: [],
	freeWith: null,
	videos: [],
	variants: [],
});
const DRAFTS = 'catalog/product-drafts';
const draft = (change: object = {}) => ({
	id: 'pdr_1',
	kind: 'edit',
	productId: 'one',
	title: 'Silk',
	form: { v: 1, raw: { weight: 650 }, text: {}, state: {} },
	changes: [{ path: 'raw.weight', from: 500 }],
	toFix: 0,
	updatedAt: '2026-12-30T00:00:00.000Z',
	createdAt: '2026-12-30T00:00:00.000Z',
	...change,
});
const mine = { items: [{ ...draft(), mine: true, changedCount: 1 }], total: 1, mine: 1 };
const none = { items: [], total: 0, mine: 0 };

let shop: ShopAnswers;
beforeEach(() => {
	vi.useFakeTimers();
	shop = new ShopAnswers();
	shop.answers.set('catalog/products/one', product());
	shop.answers.set('catalog/categories', CATEGORIES);
	shop.answers.set(DRAFTS, none);
	shop.answers.set(`${DRAFTS}/pdr_1`, draft());
	shop.answers.set(`POST ${DRAFTS}`, draft());
	shop.answers.set('POST catalog/products', { id: 'one', slug: 'silk' });
});
afterEach(() => {
	vi.useRealTimers();
});

async function open(options: OpenWith = { id: 'one', inputs: { type: 'edit' } }) {
	const form = await openForm(shop, FormProduct, options);
	const words = (part: string) => form.el.querySelector(part)?.textContent?.replace(/\s+/g, ' ').trim();
	return {
		...form,
		line: () => words('app-read-failed'),
		press: async (part: string) => {
			form.el.querySelector<HTMLButtonElement>(part)?.click();
			await form.settle();
		},
		sent: () => shop.sent.map(({ url }) => url),
	};
}

describe('a saree’s lengths', () => {
	const lengths = async () => {
		const { press } = await open();
		await press('#product_btn');
		const { content } = shop.saved<{ content: Record<string, unknown> }>('catalog/products/one');
		return [content['sareeLengthM'], content['blousePieceM']];
	};

	it('stay on it while the categories that would show them can’t be read', async () => {
		shop.refuses.set('catalog/categories', 503);
		expect(await lengths()).toEqual([5.5, 0.8]);
	});

	it('stay on it while the categories are on their way', async () => {
		shop.late.set('catalog/categories', 60_000);
		expect(await lengths()).toEqual([5.5, 0.8]);
	});

	it('are dropped once the categories say that it is no saree', async () => {
		shop.answers.set('catalog/products/one', product({ categoryIds: ['c3'] }));
		expect(await lengths()).toEqual([null, null]);
	});
});

describe('the draft in the address', () => {
	const forms: [string, OpenWith, object][] = [
		['of changes', { id: 'one', inputs: { type: 'edit' }, query: { draft: 'pdr_1' } }, {}],
		[
			'of a new product',
			{ inputs: { type: 'create' }, query: { draft: 'pdr_1' } },
			{ kind: 'new', productId: null },
		],
	];

	it.each(forms)('%s: when it can’t be read the page says so, and Try again opens it', async (_, options, change) => {
		shop.answers.set(`${DRAFTS}/pdr_1`, draft(change));
		shop.refuses.set(`${DRAFTS}/pdr_1`, 503);
		const { page, el, line, press, sent, settle } = await open(options);
		expect([line(), el.querySelector('form')]).toEqual(['draft_unread try_again', null]);
		// Nothing typed beside it takes its place.
		expect(await page.saveDraft()).toBe(false);

		shop.refuses.clear();
		shop.late.set(`${DRAFTS}/pdr_1`, 5000);
		await press('app-read-failed button');
		expect([line(), el.querySelector<HTMLButtonElement>('#product_draft_btn')?.disabled]).toEqual([
			undefined,
			true,
		]);
		await settle(6000);
		expect([page.form.get('weight')?.value, page.draft()?.id]).toEqual([650, 'pdr_1']);
		expect(sent()).toEqual([]);
		await press('#product_draft_btn');
		expect(sent()).toEqual([`${DRAFTS}/pdr_1`]);
	});
});

describe('Save as draft, when the drafts of the product couldn’t be read', () => {
	const typed = async () => {
		shop.refuses.set(DRAFTS, 503);
		const form = await open();
		form.page.form.get('weight')?.setValue(777);
		await form.settle();
		return form;
	};

	it('keeps nothing while they still can’t be read', async () => {
		const { press, sent } = await typed();
		await press('#product_draft_btn');
		expect(sent()).toEqual([]);
	});

	it('shows your earlier draft before a new one takes its place', async () => {
		const { el, press, sent } = await typed();
		expect(el.querySelector('#product_draft_waiting')).toBeNull();
		shop.refuses.clear();
		shop.answers.set(DRAFTS, mine);
		await press('#product_draft_btn');
		expect(sent()).toEqual([]);
		expect(el.querySelector('#product_draft_waiting')?.textContent).toContain('draft_you_have');
		await press('#product_draft_btn');
		expect(sent()).toEqual([DRAFTS]);
	});

	it('keeps it when you have none', async () => {
		const { page, press, sent } = await typed();
		shop.refuses.clear();
		await press('#product_draft_btn');
		expect(sent()).toEqual([DRAFTS]);
		expect(page.draft()?.id).toBe('pdr_1');
	});
});

it('a new product that was made but couldn’t be read back is not made a second time', async () => {
	const { page, el, line, press, sent, settle } = await open({ inputs: { type: 'create' } });
	page.form.patchValue({ name: 'Tant', sku: 'TNT-1', price: 500, description: 'Cotton', weight: 777 });
	await settle();
	shop.refuses.set('catalog/products/one', 503);
	await press('#product_btn');
	expect([line(), el.querySelector('form')]).toEqual(['something_went_wrong_please_try_again try_again', null]);
	expect(sent()).toEqual(['catalog/products']);

	shop.refuses.clear();
	await press('app-read-failed button');
	// Everything typed before it existed is saved onto it.
	expect(sent()).toEqual(['catalog/products', 'catalog/products/one']);
	expect(shop.saved('catalog/products/one')).toMatchObject({
		sku: 'TNT-1',
		shipping: { weightGrams: 777 },
		content: { title: { en: 'Tant' }, description: { en: 'Cotton' } },
	});
});
