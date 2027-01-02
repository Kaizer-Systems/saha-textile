import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { HttpClient } from '@angular/common/http';
import { PLATFORM_ID, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ReactiveFormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { MenuStore } from '@core/state/menu.store';
import { AddonTemplateService } from '@data-access/services/addon-template.service';
import { AttributeService } from '@data-access/services/attribute.service';
import { BundleService } from '@data-access/services/bundle.service';
import { NotificationService } from '@data-access/services/notification.service';
import { ProductDraftService } from '@data-access/services/product-draft.service';
import { ProductService } from '@data-access/services/product.service';

import { FormProduct } from './form-product';

/**
 * What the product form lets a person change (prices ask Change prices, live state asks Publish), what a new product or
 * bundle takes along when it is made, and what stops a save: an add-on group with no base value.
 */

const h = vi.hoisted(() => ({ sees: [] as (() => boolean)[] }));
vi.mock('@data-access/queries/category.queries', () => ({
	injectCategoriesQuery: (p: () => unknown) => (p(), { data: () => undefined }),
}));
vi.mock('@data-access/queries/tax.queries', () => ({
	injectTaxesQuery: (p: () => unknown) => (p(), { data: () => undefined }),
}));
vi.mock('@core/shipping/shipping.gateway', () => {
	const query = (enabled: () => boolean) => (h.sees.push(enabled), { data: () => undefined });
	return { injectShippingOverviewQuery: query, injectShippingExceptionsQuery: query };
});

const content = {
	title: { en: 'Silk', bn: 'সিল্ক' },
	shortDescription: {},
	description: {},
	metaTitle: {},
	metaDescription: {},
	categoryIds: ['c1'],
	optionGroups: [] as unknown[],
	addonTemplateCode: null,
	imageMode: 'simple',
	gallery: ['m1'],
	compound: [],
	altOverrides: {},
};
const detail = (over: Record<string, unknown> = {}) => ({
	id: 'p1',
	slug: 'silk',
	title: 'Silk',
	sku: 'S1',
	type: 'simple',
	status: 'draft',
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
	featured: false,
	content,
	images: [],
	relatedProductIds: [],
	upsellProductIds: [],
	crossSellProductIds: [],
	videos: [],
	variants: [
		{
			id: 'v1',
			label: 'Silk',
			sku: 'S1',
			mrpINR: null,
			sellingINR: 900,
			quantity: 0,
			weightGrams: null,
			lengthCm: null,
			widthCm: null,
			heightCm: null,
			barcode: null,
			hsnCode: null,
			available: true,
		},
	],
	...over,
});

/** The switch as the form's own template writes it. */
const MADE_TO_ORDER = /<input[^>]*id="made_to_order"[^>]*>/.exec(
	readFileSync(resolve(__dirname, 'form-product.html'), 'utf8'),
)?.[0];

const EVERY_RIGHT = ['product.price', 'product.publish', 'shipping.index'];

function open(options: { product?: unknown; draft?: unknown; rights?: string[] } = {}) {
	const permissions = signal(options.rights ?? EVERY_RIGHT);
	const service = {
		getCatalogProduct: vi.fn(() => of(options.product ?? detail())),
		getReplacementTargets: () => of([]),
		saveCatalogProduct: vi.fn((_id: string, _body: unknown) => of({})),
		createCatalogProduct: vi.fn((_body: unknown) => of({ id: 'p1', slug: 'silk' })),
		goLive: vi.fn(() => of({ live: true, gaps: [] })),
		getBundle: () => of(null),
		saveBundle: () => of({}),
	};
	const bundles = { details: vi.fn((id: string, _details: unknown) => of({ id, slug: 'set' })) };
	const toasts = { showSuccess: vi.fn(), showError: vi.fn() };
	const router = { navigateByUrl: vi.fn(), navigate: vi.fn(() => Promise.resolve(true)) };
	const drafts = {
		list: () => of({ items: [], mine: 0 }),
		get: () => of(options.draft ?? null),
		save: () => of({ id: 'pdr_1', updatedAt: 'u', createdAt: 'c' }),
		discard: () => of(undefined),
	};
	const query: Record<string, string> = options.draft ? { draft: 'pdr_1' } : {};
	h.sees.length = 0;
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: ProductService, useValue: service },
			{ provide: BundleService, useValue: bundles },
			{ provide: Router, useValue: router },
			{ provide: HttpClient, useValue: {} },
			{ provide: PLATFORM_ID, useValue: 'browser' },
			{ provide: AuthStore, useValue: { permissions } },
			{
				provide: ActivatedRoute,
				useValue: {
					params: new BehaviorSubject(options.product ? { id: 'p1' } : {}),
					snapshot: { queryParamMap: { get: (key: string) => query[key] ?? null } },
				},
			},
			{ provide: ProductDraftService, useValue: drafts },
			{ provide: MenuStore, useValue: { setBadge: vi.fn() } },
			{ provide: StockGateway, useValue: { detail: () => throwError(() => new Error('none')) } },
			{ provide: AttributeService, useValue: { getDefinitions: () => of([]) } },
			{ provide: AddonTemplateService, useValue: { list: () => of([]) } },
			{ provide: NotificationService, useValue: toasts },
			{
				provide: TranslocoService,
				useValue: { selectTranslation: () => of({}), translate: (key: string) => key },
			},
		],
	});
	TestBed.overrideComponent(FormProduct, {
		set: { imports: [ReactiveFormsModule], template: `<form [formGroup]="form">${MADE_TO_ORDER}</form>` },
	});
	const fixture = TestBed.createComponent(FormProduct);
	fixture.componentRef.setInput('type', options.product ? 'edit' : 'create');
	fixture.detectChanges();
	TestBed.tick();
	const madeToOrder = () => {
		fixture.detectChanges();
		const { checked, disabled } = fixture.nativeElement.querySelector('#made_to_order') as HTMLInputElement;
		return { checked, greyed: disabled };
	};
	return { page: fixture.componentInstance, service, bundles, toasts, router, permissions, madeToOrder };
}

const settle = async () => {
	for (let i = 0; i < 12; i += 1) await Promise.resolve();
};

afterEach(() => {
	sessionStorage.clear();
	document.body.innerHTML = '';
});

describe('what a person may change on the product form', () => {
	it('keeps prices and live state read only without their right, and opens them when it is given', () => {
		const { page, permissions } = open({ product: detail(), rights: [] });
		const row = () =>
			['mrp', 'price', 'discount', 'quantity'].map((name) => page.variationControl.at(0).get(name)?.enabled);
		const live = () => ['show_on_shop', 'status', 'addon_price_inr'].map((name) => page.form.get(name)?.enabled);
		expect([row(), live()]).toEqual([
			[false, false, false, true],
			[false, false, false],
		]);
		permissions.set(['product.price']);
		TestBed.tick();
		expect([row(), live()]).toEqual([
			[true, true, true, true],
			[false, false, true],
		]);
		permissions.set(['product.publish']);
		TestBed.tick();
		expect([row(), live()]).toEqual([
			[false, false, false, true],
			[true, true, false],
		]);
	});

	it('greys Made to order unless the product is live and stays live', () => {
		expect(open().madeToOrder()).toEqual({ checked: false, greyed: true });
		const { page, madeToOrder } = open({ product: detail({ status: 'live', madeToOrder: true }) });
		expect(madeToOrder()).toEqual({ checked: true, greyed: false });
		page.form.patchValue({ status: 'disabled' });
		expect(madeToOrder()).toEqual({ checked: false, greyed: true });
		page.form.patchValue({ status: 'live' });
		expect(madeToOrder()).toEqual({ checked: false, greyed: false });
	});

	it('saves a greyed Made to order as it was', () => {
		for (const madeToOrder of [true, false]) {
			const made = detail({ madeToOrder, content: { ...content, estimatedDeliveryText: { en: '3 days' } } });
			const { page, service, madeToOrder: box } = open({ product: made });
			expect(box()).toEqual({ checked: madeToOrder, greyed: true });
			page.submit();
			expect(service.saveCatalogProduct.mock.lastCall?.[1]).toMatchObject({ madeToOrder });
		}
	});

	it('greys Made to order when a draft switches the product off', async () => {
		const typed = open({ product: detail({ status: 'live' }) });
		await settle();
		typed.page.form.patchValue({ status: 'disabled' });
		const { page, madeToOrder } = open({
			product: detail({ status: 'live' }),
			draft: {
				id: 'pdr_1',
				kind: 'edit',
				productId: 'p1',
				form: typed.page.snapshot(),
				changes: [{ path: 'raw.status', from: 'live' }],
				updatedAt: 'u',
				createdAt: 'c',
			},
		});
		await settle();
		expect([page.form.getRawValue().status, madeToOrder()]).toEqual(['disabled', { checked: false, greyed: true }]);
	});

	it('reads the shop’s shipping set-up only for someone who may see it', () => {
		const { permissions } = open();
		expect(h.sees.map((sees) => sees())).toEqual([true, true]);
		permissions.set(['product.price']);
		expect(h.sees.map((sees) => sees())).toEqual([false, false]);
	});
});

describe('making a new product or bundle', () => {
	it('starts a discounted product on its MRP and the price after the discount, at the address typed', () => {
		const { page, service } = open();
		page.form.patchValue({
			name: 'Silk',
			sku: 'S1',
			type: 'simple',
			price: '1000',
			discount: 10,
			slug: 'red-silk',
		});
		page.submit();
		expect(service.createCatalogProduct).toHaveBeenCalledWith({
			type: 'simple',
			sku: 'S1',
			title: { en: 'Silk' },
			basePriceINR: 900,
		});
		expect(service.saveCatalogProduct).toHaveBeenCalledWith(
			'p1',
			expect.objectContaining({
				slug: 'red-silk',
				variants: [expect.objectContaining({ mrpINR: 1000, sellingINR: 900 })],
			}),
		);
	});

	it('takes what was typed besides the name into a new bundle, and nothing when only the name was', async () => {
		const named = open();
		named.page.fields.load({ name: { en: 'Wedding set' } });
		named.page.openBuilder();
		expect(named.bundles.details).not.toHaveBeenCalled();
		const full = open();
		full.page.fields.load({
			name: { en: 'Wedding set', bn: 'বিয়ের সেট' },
			short_description: { en: 'Two sarees', bn: ' ' },
		});
		full.page.form.patchValue({ categories: null, tags: ['ptag_1'], is_featured: 1 });
		full.page.openBuilder();
		expect(full.bundles.details).toHaveBeenCalledWith(
			'p1',
			expect.objectContaining({
				title: { en: 'Wedding set', bn: 'বিয়ের সেট' },
				shortDescription: { en: 'Two sarees' },
				categoryIds: [],
				tagChange: { putOn: ['ptag_1'], takeOff: [] },
				featured: true,
				showOnShop: true,
			}),
		);
		expect(full.router.navigate).toHaveBeenCalledWith(['/product/bundle', 'p1']);
	});

	it('still opens the builder when the bundle was made but its details were refused', () => {
		const { page, bundles, router } = open();
		bundles.details.mockReturnValueOnce(throwError(() => new Error('refused')));
		page.fields.load({ name: { en: 'Wedding set' }, description: { en: 'For the big day' } });
		page.openBuilder();
		expect(router.navigate).toHaveBeenCalledWith(['/product/bundle', 'p1']);
	});
});

describe('what the save waits for, and a draft’s tags', () => {
	it('an add-on group with no base value: nothing is saved, and its own box opens', async () => {
		const addOn = (code: string, base: string | null) => ({
			attributeCode: code,
			label: { en: code },
			semanticRole: 'named_add_on',
			displayStyle: 'buttons',
			requiredSelection: false,
			defaultTermCode: base,
			terms: [
				{
					code: 'yes',
					label: { en: 'Yes', bn: 'হ্যাঁ' },
					isBase: base === 'yes',
					addonTemplateIds: [],
					requiresMeasurements: false,
					sortOrder: 0,
				},
			],
		});
		document.body.innerHTML = '<select id="base_0"></select><select id="base_1"></select>';
		const { page, service, toasts } = open({
			product: detail({ content: { ...content, optionGroups: [addOn('pico', 'yes'), addOn('fall', null)] } }),
		});
		page.submit();
		expect(service.saveCatalogProduct).not.toHaveBeenCalled();
		expect(page.tabError).toBe('inventory');
		expect(toasts.showError.mock.calls).toEqual([['base_value_missing']]);
		await vi.waitFor(() => expect(document.activeElement?.id).toBe('base_1'));
	});

	it('a draft’s tags go on a product that has had none', async () => {
		const typed = open({ product: detail() });
		await settle();
		typed.page.selectTagItem(['ptag_1']);
		const { page } = open({
			product: detail(),
			draft: {
				id: 'pdr_1',
				kind: 'edit',
				productId: 'p1',
				form: typed.page.snapshot(),
				changes: [{ path: 'raw.tags', from: [] }],
				updatedAt: 'u',
				createdAt: 'c',
			},
		});
		await settle();
		expect(page.selectedTags).toEqual(['ptag_1']);
	});
});
