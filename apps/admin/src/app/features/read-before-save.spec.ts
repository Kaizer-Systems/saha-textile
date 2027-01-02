// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import type { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';

import { ToastrService } from '@damjantonkli/ngx-toastr';
import { BehaviorSubject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AdminCustomersGateway } from '@core/admin-customers/admin-customers.gateway';
import { HttpAdminCustomersGateway } from '@core/admin-customers/http-admin-customers.gateway';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { PICTURE_PLACEHOLDER } from '@core/media/media.gateway';
import { MediaUploads } from '@core/media-library/media-uploads';
import { HttpMediaProfilesGateway } from '@core/media-profiles/http-media-profiles.gateway';
import { MediaProfilesGateway } from '@core/media-profiles/media-profiles.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { type OpenWith, ShopAnswers, openForm } from '@shared/ui/pick-box/saved-picks.testing';

import { AddonTemplate } from './addon-template/addon-template';
import { FormAttribute } from './attribute/form-attribute/form-attribute';
import { FormBlog } from './blog/form-blog/form-blog';
import { FormCategory } from './category/form-category/form-category';
import { FormCustomer } from './customer/form-customer/form-customer';
import { FormEvent } from './event/form-event/form-event';
import { FormFaq } from './faq/form-faq/form-faq';
import { FormPage } from './page/form-page/form-page';
import { PbBuilder } from './page-builder/builder/pb-builder';
import { PriceMethodBuilder } from './product/bundles/price-method-builder';
import { FormProduct } from './product/form-product/form-product';
import { EntryForm } from './purchasing/purchase-entry/entry-form';
import { OrderForm } from './purchasing/purchase-order/order-form';
import { FormSearchTerm } from './search-term/form-search-term/form-search-term';
import { BrandKit } from './setting/brand-kit/brand-kit';
import { ImageProfileForm } from './setting/image-profiles/image-profile-form/image-profile-form';
import { FormStoreLocation } from './setting/stores/form-store-location/form-store-location';
import { FormTag } from './tag/form-tag/form-tag';
import { ProductTagForm } from './tag/product-tag-form/product-tag-form';

/**
 * A form opened for a saved record saves nothing until that record is read. Each one is opened with its real page, as a
 * person has it: a name is typed and Save is pressed. An empty form that saved would write over the record, or add a
 * second one. When the reading failed the page says so in place of the form, and Try again reads it.
 */

interface Opened {
	form: string;
	type: Type<unknown>;
	/** The address the record is read at. */
	read: string;
	answer: unknown;
	/** The list it is read from answers with no such record in it, where the others answer 404. */
	inList?: boolean;
	/** That list, when an empty one isn't `[]`. */
	none?: unknown;
	/** What else the form reads. */
	also?: Record<string, unknown>;
	/** What a person types: a box and its text. */
	typed: Record<string, string>;
	/** What a person picks. */
	pick?: (page: never) => void;
	save: string;
	/** Where it is saved, when that isn't the address it is read at. */
	saved?: string;
	with?: OpenWith;
}

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

const FORMS: Opened[] = [
	{
		form: 'a store',
		type: FormStoreLocation,
		read: 'store-locations/one',
		answer: {
			store: {
				id: 'one',
				name: { en: 'Saha Textile, Barasat' },
				address: { en: 'KB Basu Road' },
				landmark: {},
				pinCode: '700124',
				mapUrl: '',
				phone: '',
				hours: DAYS.map((day) => ({ day, open: false, opens: null, closes: null })),
				photoAssetIds: [],
				imageVersions: {},
				active: true,
			},
			photos: [],
			gaps: [],
		},
		typed: { '#name': 'Barasat', '#address': 'KB Basu Road' },
		save: '#save_store_btn',
	},
	{
		form: 'an image profile',
		type: ImageProfileForm,
		read: 'media/profiles/one',
		answer: {
			profile: {
				key: 'one',
				name: 'Lookbook',
				builtIn: false,
				shape: { width: 3, height: 4 },
				roles: ['one'],
				widths: { one: [480] },
				quality: null,
				fills: ['crop'],
				minSize: null,
				maxBytes: 25 * 1024 * 1024,
				accepts: ['image/jpeg'],
				mainPhotoOnly: false,
				enabled: true,
				version: 1,
			},
			photos: 3,
		},
		typed: { '#profile_name': 'Lookbook tall' },
		save: '#profile_save',
		with: {
			param: 'key',
			providers: [
				{ provide: MediaProfilesGateway, useClass: HttpMediaProfilesGateway },
				{ provide: MediaUploads, useValue: {} },
			],
		},
	},
	{
		form: 'a price method',
		type: PriceMethodBuilder,
		read: 'catalog/bundle-price-methods/one',
		answer: {
			id: 'one',
			code: 'percent_off',
			name: { en: 'Percent off' },
			help: { en: '' },
			inputs: [],
			base: { kind: 'pieces' },
			rules: [],
			combine: 'all',
			active: true,
			sortOrder: 1,
			seeded: false,
			version: 1,
			usedBy: 0,
		},
		typed: { 'input.form-control': 'Ten percent off' },
		save: '[button] button',
	},
	{
		form: 'a customer',
		type: FormCustomer,
		read: 'customers/one',
		answer: {
			id: 'one',
			displayName: 'Asha',
			email: 'asha@example.com',
			phone: '+919000000000',
			status: 'active',
			addresses: [],
			emailVerified: true,
			phoneVerified: true,
		},
		typed: {
			'[formControlName=displayName]': 'Asha Roy',
			'[formControlName=email]': 'asha@example.com',
			'[formControlName=phone]': '9000000001',
		},
		save: '#customer_btn',
		also: { 'geo/countries': { version: '1', countries: [], notOffered: [] } },
		with: {
			inputs: { type: 'edit' },
			providers: [{ provide: AdminCustomersGateway, useClass: HttpAdminCustomersGateway }],
		},
	},
	{
		form: 'a product tag',
		type: ProductTagForm,
		read: 'catalog/tags/one',
		answer: { id: 'one', name: 'Puja', description: '', revision: 4, products: 0, usedIn: [] },
		typed: { '#name': 'Puja 2027' },
		save: '#tag_btn',
	},
	{
		form: 'an attribute',
		type: FormAttribute,
		read: 'catalog/attributes',
		inList: true,
		answer: [
			{
				code: 'one',
				label: { en: 'Fabric' },
				defaultRole: 'variant',
				defaultDisplayStyle: 'chip',
				valueType: 'term',
				terms: [{ code: 'silk', slug: 'silk', label: { en: 'Silk' }, aliases: [], sortOrder: 0 }],
				filterConfig: { visible: true, sortOrder: 0, defaultFacetDisplayStyle: 'checkbox' },
			},
		],
		typed: { '#name': 'Cloth' },
		save: '#attribute_btn',
		with: { inputs: { type: 'edit' } },
	},
	{
		form: 'a category',
		type: FormCategory,
		read: 'catalog/categories',
		inList: true,
		answer: [
			{
				id: 'one',
				slug: 'sarees',
				name: { en: 'Sarees' },
				description: { en: 'Sarees' },
				seoTitle: {},
				seoDescription: {},
				parentId: null,
				alsoUnder: [],
				hsnCode: null,
				returnable: true,
				shipping: null,
				image: null,
				icon: null,
				imageVersions: {},
				status: 'live',
			},
		],
		typed: { '[formControlName=name]': 'Silk sarees', '#slug': 'silk-sarees' },
		save: '#category_btn',
		saved: 'catalog/categories/one',
		with: { inputs: { type: 'edit', categoryType: 'product' } },
	},
	{
		form: 'a blog category',
		type: FormCategory,
		read: 'blog/categories',
		inList: true,
		answer: [{ id: 'one', slug: 'care', name: { en: 'Care' }, description: {}, status: 'live' }],
		typed: { '[formControlName=name]': 'Saree care' },
		save: '#category_btn',
		saved: 'blog/categories/one',
		with: { inputs: { type: 'edit', categoryType: 'post' } },
	},
	{
		form: 'a blog tag',
		type: FormTag,
		read: 'blog/tags',
		inList: true,
		answer: [{ id: 'one', slug: 'care', name: { en: 'Care' }, description: {}, status: 'live' }],
		typed: { '[formControlName=name]': 'Saree care' },
		save: '#tag_btn',
		saved: 'blog/tags/one',
		with: { inputs: { type: 'edit' } },
	},
	{
		form: 'an add-on template',
		type: AddonTemplate,
		read: 'catalog/addon-templates',
		inList: true,
		answer: [{ code: 'one', label: { en: 'Petticoat' }, priceINR: 450, fields: [], sizeGuide: [] }],
		typed: { '#label': 'Cotton petticoat', '#code': 'one' },
		save: '#save-addon',
		with: { url: '/addon-template/edit/one' },
	},
	{
		form: 'a blog post',
		type: FormBlog,
		read: 'blog/posts/one',
		answer: {
			post: {
				id: 'one',
				slug: 'care',
				title: { en: 'Caring for silk' },
				excerpt: {},
				content: {},
				author: {},
				seoTitle: {},
				seoDescription: {},
				categoryIds: [],
				tagIds: [],
				coverAssetId: null,
				shareImageAssetId: null,
				imageVersions: {},
				featured: false,
				sticky: false,
				status: 'live',
				publishedAt: '2026-12-01T00:00:00.000Z',
			},
			cover: null,
			shareImage: null,
		},
		typed: { '#title': 'Caring for silk sarees' },
		save: '#blog_btn',
		with: { inputs: { type: 'edit' } },
	},
	{
		form: 'a purchase order',
		type: OrderForm,
		read: 'purchase-orders/one',
		answer: {
			id: 'one',
			number: 'PO-1',
			status: 'draft',
			version: 3,
			supplierId: 'sup_1',
			supplierName: 'Silk House',
			expectedBy: '2027-01-10',
			deliverToLocationId: 'loc_1',
			noteToSupplier: null,
			internalNote: null,
			lines: [],
		},
		typed: {},
		pick: (page: OrderForm) => {
			page.supplierId.set('sup_1');
			page.deliverToLocationId.set('loc_1');
		},
		save: '#po_save',
		with: { providers: [dayRules('2026-12-31').provider] },
	},
	{
		form: 'a purchase entry',
		type: EntryForm,
		read: 'purchases/entries/one',
		answer: {
			id: 'one',
			status: 'draft',
			version: 2,
			supplierId: 'sup_1',
			purchaseOrderId: null,
			billNumber: 'B-7',
			billDate: '2026-12-20',
			goodsReceivedOn: '2026-12-21',
			locationId: 'loc_1',
			pricesIncludeGst: false,
			freightINR: 0,
			roundOffINR: 0,
			totals: { printedTotalINR: null },
			billAttachment: null,
			lines: [],
		},
		typed: {},
		pick: (page: EntryForm) => {
			page.supplierId.set('sup_1');
			page.billNumber.set('B-7');
			page.billDate.set('2026-12-20');
			page.goodsReceivedOn.set('2026-12-21');
			page.locationId.set('loc_1');
		},
		save: '#pe_save',
		with: { providers: [dayRules('2026-12-31').provider] },
	},
	{
		form: 'an event',
		type: FormEvent,
		read: 'events/one',
		answer: {
			id: 'one',
			type: 'launch',
			name: 'Puja',
			status: 'draft',
			title: { en: 'Puja' },
			message: { en: 'New sarees' },
			startsAt: '2027-01-05T04:30:00.000Z',
			endsAt: null,
			linkHref: '/product/product-77',
			showCountdown: false,
			showPopup: false,
			popupImageSide: 'left',
			popupAssetIds: [],
			imageVersions: {},
			nowLiveDays: 5,
			launch: { categoryIds: [], tagIds: [], productIds: ['p2'], heldProductIds: [] },
			sale: { categories: [], tags: [], products: [], includeSets: false },
			revision: 4,
		},
		typed: { '#name': 'Puja 2027' },
		save: '#event_btn',
		also: { 'events/one/review': { problems: [], items: [], prices: [], recipients: 0 } },
		with: { providers: [dayRules('2026-12-31').provider] },
	},
	{
		form: 'a legal page',
		type: FormPage,
		read: 'pages/one',
		answer: {
			page: {
				slug: 'one',
				title: { en: 'Privacy' },
				content: { en: 'What we keep' },
				metaTitle: {},
				metaDescription: {},
				metaImageAssetId: null,
				metaImageVersionId: null,
				updatedAt: '2026-12-01T00:00:00.000Z',
			},
			metaImageUrl: null,
		},
		typed: { '#title': 'Privacy policy' },
		save: '#page_btn',
	},
	{
		form: 'a question',
		type: FormFaq,
		read: 'catalog/faq',
		inList: true,
		none: { items: [], total: 0 },
		answer: {
			items: [
				{
					id: 'one',
					question: { en: 'Do you ship abroad?' },
					answer: { en: 'Yes' },
					status: 'live',
					scope: 'general',
					categoryIds: [],
					productIds: [],
				},
			],
			total: 1,
		},
		typed: { '[formControlName=title]': 'Do you send parcels abroad?' },
		save: '#faq_btn',
		saved: 'catalog/faq/one',
		with: { inputs: { type: 'edit' } },
	},
	{
		form: 'a search word',
		type: FormSearchTerm,
		read: 'search-terms/one',
		answer: {
			term: {
				id: 'one',
				name: { en: 'Puja' },
				spellings: { en: ['pooja'] },
				categoryIds: [],
				productIds: [],
				status: 'draft',
				revision: 3,
			},
			products: [],
			// What a save answers with: the words other terms have too.
			shared: [],
		},
		typed: { '#name': 'Durga puja' },
		save: '#search_word_btn',
		with: { inputs: { id: 'one' } },
	},
	{
		form: 'a product',
		type: FormProduct,
		read: 'catalog/products/one',
		answer: {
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
				sareeLengthM: null,
				blousePieceM: null,
				categoryIds: ['c1'],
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
			},
			images: [],
			relatedProductIds: [],
			upsellProductIds: [],
			crossSellProductIds: [],
			freeWith: null,
			videos: [],
			variants: [],
		},
		typed: { '#name': 'Silk saree' },
		save: '#product_btn',
		with: { inputs: { type: 'edit' } },
	},
];

const PLACE = {
	id: 'loc_1',
	name: 'Barasat',
	shortCode: 'BAR',
	address: 'KB Basu Road',
	city: 'Barasat',
	stateCode: '19',
	pin: '700124',
	isDefault: true,
};

let shop: ShopAnswers;

beforeEach(() => {
	vi.useFakeTimers();
	shop = new ShopAnswers();
	shop.answers.set('purchases/places', [PLACE]);
});
afterEach(() => {
	vi.useRealTimers();
});

function open(one: Opened) {
	for (const [address, answer] of Object.entries(one.also ?? {})) shop.answers.set(address, answer);
	return openForm(shop, one.type, { id: 'one', ...one.with });
}

/** Opens the form, types into its boxes and presses Save, then sends the form as Enter does. */
async function typeAndSave(one: Opened) {
	const page = await open(one);
	const sent = async () => {
		for (const [box, text] of Object.entries(one.typed)) {
			const field = page.el.querySelector<HTMLInputElement>(box);
			if (!field) throw new Error(`${one.form} has no ${box}`);
			field.value = text;
			field.dispatchEvent(new Event('input'));
			field.dispatchEvent(new Event('change'));
		}
		one.pick?.(page.page as never);
		await page.settle();
		button().click();
		page.el.querySelector('form')?.dispatchEvent(new Event('submit'));
		await page.settle();
		return shop.sent;
	};
	const button = () => {
		const found = page.el.querySelector<HTMLButtonElement>(`button${one.save}, ${one.save} button, ${one.save}`);
		if (!found) throw new Error(`${one.form} has no ${one.save}`);
		return found;
	};
	return { page, button, sent };
}

/** The same record comes back from the save. */
function answers(one: Opened) {
	shop.answers.set(one.read, one.answer);
	if (!one.inList)
		for (const method of ['POST', 'PUT', 'PATCH']) shop.answers.set(`${method} ${one.read}`, one.answer);
}

describe.each(FORMS)('$form', (one) => {
	it('says so in place of the form when its reading failed, and Try again reads it', async () => {
		answers(one);
		shop.refuses.set(one.read, 503);
		const { page, button, sent } = await typeAndSave(one);
		// A record's reading is asked for three times more before it counts as failed.
		await page.settle(10_000);
		const line = () => page.el.querySelector('app-read-failed')?.textContent?.replace(/\s+/g, ' ').trim();
		expect(line()).toBe('something_went_wrong_please_try_again try_again');
		expect(page.el.querySelector('form, .theme-form')).toBeNull();
		expect(page.el.textContent).not.toContain('answer_not_found');
		expect(shop.sent).toEqual([]);

		shop.refuses.clear();
		shop.late.set(one.read, 60_000);
		page.el.querySelector<HTMLButtonElement>('app-read-failed button')?.click();
		await page.settle();
		expect([line(), button().disabled]).toEqual([undefined, true]);
		await page.settle(61_000);
		// What the record itself makes the form ask, such as the choices of its day.
		await page.settle();
		expect([...page.errors, button().disabled]).toEqual([false]);
		expect((await sent())[0]?.url).toBe(one.saved ?? one.read);
	});

	it('saves nothing while it is on its way', async () => {
		shop.answers.set(one.read, one.answer);
		shop.late.set(one.read, 60_000);
		const { button, sent } = await typeAndSave(one);
		expect(button().disabled).toBe(true);
		expect(await sent()).toEqual([]);
	});

	it('says so in place of the form when nobody has it', async () => {
		if (one.inList) shop.answers.set(one.read, one.none ?? []);
		else shop.refuses.set(one.read, 404);
		const page = await open(one);
		expect(page.el.querySelector('app-record-missing')?.textContent?.trim()).toBe('answer_not_found');
		expect(page.el.querySelector('form, .theme-form')).toBeNull();
		expect(shop.sent).toEqual([]);
	});

	it('is saved over its own record once it is read', async () => {
		answers(one);
		const { page, button, sent } = await typeAndSave(one);
		expect(page.errors).toEqual([]);
		expect(button().disabled).toBe(false);
		const [first] = await sent();
		expect(first?.url).toBe(one.saved ?? one.read);
		// Saved by its code in the body, where the address holds none.
		if (one.inList && !one.saved) expect(first?.body).toMatchObject({ code: 'one' });
	});
});

it('opens a purchase draft whose order can’t be read, and says why', async () => {
	const draft = FORMS.find((one) => one.form === 'a purchase entry') as Opened;
	shop.answers.set(draft.read, { ...(draft.answer as object), purchaseOrderId: 'po_1' });
	shop.refuses.set('purchase-orders/po_1', 403);
	const { page, button } = await typeAndSave(draft);
	expect((page.page as EntryForm).billNumber()).toBe('B-7');
	expect(TestBed.inject(NotificationService).showError).toHaveBeenCalledOnce();
	expect(button().disabled).toBe(false);
});

describe('a category whose picture can’t be shown', () => {
	const category = FORMS.find((one) => one.form === 'a category') as Opened;
	const saveAfter = async (pick?: (page: FormCategory) => void) => {
		// The API names no picture it has no address for; the version it was chosen with still comes with the row.
		const [row] = category.answer as Record<string, unknown>[];
		shop.answers.set(category.read, [{ ...row, imageVersions: { gone: 'wide.as_is' } }]);
		const { sent } = await typeAndSave({ ...category, pick: pick as Opened['pick'] });
		return (await sent())[0]?.body as Record<string, unknown>;
	};

	it('keeps it, with its version, when nobody touched it', async () => {
		const body = await saveAfter();
		expect(body).toMatchObject({ name: { en: 'Silk sarees' }, imageVersions: { gone: 'wide.as_is' } });
		// Left out, the API keeps what is saved; null takes it off.
		expect([body['imageId'], body['iconId']]).toEqual([undefined, undefined]);
	});

	it('sends the one that was chosen, and none for the one that was taken off', async () => {
		const body = await saveAfter((page) => {
			page.selectCategoryImage({ id: 'new' } as never);
			page.selectCategoryIcon(null as never);
		});
		expect(body).toMatchObject({ imageId: 'new', iconId: null });
	});

	it('still sends the one that was chosen after the language and the parent changed', async () => {
		const body = await saveAfter((page) => {
			page.selectCategoryImage({ id: 'new', versionId: 'wide.crop' } as never);
			page.switchLanguage('bn');
			page.selectItem(['cat_2']);
		});
		expect(body).toMatchObject({ imageId: 'new', imageVersions: { new: 'wide.crop' }, parentId: 'cat_2' });
		expect(body['iconId']).toBeUndefined();
	});

	it('keeps the next category’s own when one was chosen for the category before it and not saved', async () => {
		const [row] = category.answer as Record<string, unknown>[];
		shop.answers.set(category.read, [row, { ...row, id: 'two', slug: 'gowns', name: { en: 'Gowns' } }]);
		// The tree beside the form opens the next category in the same form.
		const params = new BehaviorSubject({ id: 'one' });
		const { page, el, settle } = await openForm(shop, FormCategory, {
			...category.with,
			providers: [{ provide: ActivatedRoute, useValue: { params } }],
		});
		page.selectCategoryImage({ id: 'new' } as never);
		params.next({ id: 'two' });
		await settle();
		el.querySelector<HTMLButtonElement>('#category_btn')?.click();
		await settle();
		const [first] = shop.sent;
		expect(first).toMatchObject({ url: 'catalog/categories/two', body: { name: { en: 'Gowns' } } });
		expect((first?.body as Record<string, unknown>)['imageId']).toBeUndefined();
	});
});

describe('the Brand Kit, saved whole', () => {
	const kit = { logoAssetId: 'logo', shopName: 'Saha Textile', apps: { android: '', ios: '' } };
	const save = async () => {
		const page = await openForm(shop, BrandKit, { pictures: true });
		const button = page.el.querySelector<HTMLButtonElement>('#save_brand_btn');
		button?.click();
		// And as Enter sends it.
		page.el.querySelector('form')?.dispatchEvent(new Event('submit'));
		await page.settle();
		expect(page.errors).toEqual([]);
		const tiles = [...page.el.querySelectorAll('app-image-upload img')].map((img) => img.getAttribute('src'));
		return { off: button?.disabled, sent: shop.sent, tiles };
	};

	it('sends nothing while it is on its way', async () => {
		shop.answers.set('settings/brand', kit);
		shop.late.set('settings/brand', 60_000);
		const { off, sent } = await save();
		expect(sent).toEqual([]);
		expect(off).toBe(true);
	});

	it('sends nothing when its reading failed', async () => {
		shop.refuses.set('settings/brand', 503);
		expect(await save()).toMatchObject({ off: true, sent: [] });
	});

	it('keeps every logo once it is read, one that can’t be shown too', async () => {
		shop.answers.set('settings/brand', kit);
		shop.refuses.set('media/logo', 404);
		const { off, sent, tiles } = await save();
		expect(off).toBe(false);
		// Its tile stands there with the library's placeholder, to be taken off or kept.
		expect(tiles).toEqual([PICTURE_PLACEHOLDER]);
		expect(sent[0]).toMatchObject({
			url: 'settings/brand',
			body: { logoAssetId: 'logo', shopName: 'Saha Textile' },
		});
	});
});

describe('the Page Builder', () => {
	const openBuilder = () =>
		openForm(shop, PbBuilder, {
			id: 'lay_1',
			providers: [{ provide: ToastrService, useValue: { error: vi.fn() } }],
		});
	const off = (el: HTMLElement) =>
		['#pb_go_live', '#pb_add_section'].map((id) => el.querySelector<HTMLButtonElement>(id)?.disabled);

	it('offers Go Live and Add section once its layout is read', async () => {
		shop.refuses.set('page-builder/layouts/lay_1', 503);
		expect(off((await openBuilder()).el)).toEqual([true, true]);
		shop.refuses.clear();
		shop.answers.set('page-builder/layouts/lay_1', {
			layout: { id: 'lay_1', name: 'Home', pageType: 'home' },
			draft: { id: 'rev_1', number: 1, sections: [] },
			allowedSections: [],
			problems: [],
		});
		shop.answers.set('POST page-builder/layouts/lay_1/lock', { granted: true });
		expect(off((await openBuilder()).el)).toEqual([false, false]);
	});
});
