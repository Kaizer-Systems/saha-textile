import { NgTemplateOutlet } from '@angular/common';
import { HTTP_INTERCEPTORS, provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { NO_ERRORS_SCHEMA, PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, convertToParamMap } from '@angular/router';

import { TranslocoModule, TranslocoTestingModule } from '@jsverse/transloco';
import { BUNDLE_CATEGORY_MAX, BUNDLE_TAKE_MAX } from '@saha-textile/contracts/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { speak } from '@core/accounts/cash-short.testing';
import { setDateLanguage } from '@core/i18n/date-language';
import { GlobalErrorHandlerInterceptor } from '@core/interceptors/global-error-handler.interceptor';
import { NotificationService } from '@data-access/services/notification.service';
import { ProductService } from '@data-access/services/product.service';

import { BundleBuilder } from './bundle-builder';

import type { ProductBundleWrite } from '@saha-textile/contracts';

vi.mock('@data-access/queries/category.queries', () => ({ injectCategoriesQuery: () => ({ data: () => undefined }) }));

/** The set page as staff see it: its own template, the real sentences, and the admin's one toast. */

const set = (over: Partial<ProductBundleWrite> = {}): ProductBundleWrite =>
	({
		levels: [
			{
				code: 'l1',
				label: { en: 'Saree', bn: 'শাড়ি' },
				take: 1,
				source: { kind: 'items' },
				priceMode: 'difference',
				items: ['silk', 'cotton'].map((productId) => ({
					productId,
					variantId: null,
					quantity: 1,
					priceInSetINR: null,
				})),
			},
		],
		extras: [],
		pricing: { methodId: '', params: {}, rules: [], combine: 'all', capAtSeparately: false, roundTo: 'one' },
		saleWindow: null,
		styledPhoto: null,
		dearerReason: null,
		...over,
	}) as ProductBundleWrite;

const notifier = { showSuccess: vi.fn(), showError: vi.fn() };

function open(lang: 'en' | 'bn', bundle = set()) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: { en: {}, bn: {} },
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: 'en' },
			}),
		],
		providers: [
			provideHttpClient(withInterceptorsFromDi()),
			provideHttpClientTesting(),
			{ provide: HTTP_INTERCEPTORS, useClass: GlobalErrorHandlerInterceptor, multi: true },
			{ provide: PLATFORM_ID, useValue: 'server' },
			{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ id: 'prd_1' }) } } },
			{ provide: ProductService, useValue: {} },
			{ provide: NotificationService, useValue: notifier },
		],
	});
	TestBed.overrideComponent(BundleBuilder, {
		set: { imports: [FormsModule, NgTemplateOutlet, TranslocoModule], schemas: [NO_ERRORS_SCHEMA] },
	});
	const words = speak(lang);
	const fixture = TestBed.createComponent(BundleBuilder);
	const page = fixture.componentInstance;
	page.view.set({ product: { status: 'draft', sku: 'BND-1' }, methods: [] } as never);
	page.draft.set(bundle);
	page.details.set({ title: { en: 'Wedding set' }, tags: [] } as never);
	fixture.detectChanges();
	const http = TestBed.inject(HttpTestingController);
	/** The API's answer to a request check that failed, as its one filter writes it. */
	const refuse = (address: string, message: string) =>
		http
			.expectOne((request) => request.url.endsWith(address))
			.flush(
				{ error: { code: 'validation_failed', message: 'x', issues: [{ path: ['pricing'], message }] } },
				{ status: 400, statusText: 'Bad Request' },
			);
	const element = fixture.nativeElement as HTMLElement;
	const type = (at: number, value: string) => {
		const box = element.querySelectorAll<HTMLInputElement>('input[type="number"]')[at]!;
		box.value = value;
		box.dispatchEvent(new Event('change'));
		fixture.detectChanges();
		const now = element.querySelectorAll<HTMLInputElement>('input[type="number"]')[at]!;
		return {
			red: now.classList.contains('is-invalid'),
			most: now.max,
			said: [...element.querySelectorAll('.invalid-feedback')].map((line) => line.textContent?.trim()),
		};
	};
	return { page, http, refuse, type, words };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.clearAllMocks();
	setDateLanguage('en');
});

describe('a set worked out again after a change', () => {
	it('says nothing when the half-made set is refused', async () => {
		const { page, refuse } = open('en');
		page.setPricing({ roundTo: 'ten' });
		await vi.advanceTimersByTimeAsync(300);
		refuse('/bundle/draft', 'bundle_method_needed');
		await vi.advanceTimersByTimeAsync(0);
		expect(notifier.showError).not.toHaveBeenCalled();
	});
});

describe('a save of a set that is refused', () => {
	it.each([
		[
			'en',
			'bundle_method_needed',
			'No price method is switched on. Switch one on in Products › Bundle price methods.',
		],
		['en', 'bundle_take_range', `A level lets the shopper take 1 to ${BUNDLE_TAKE_MAX}.`],
		['en', 'bundle_takes_too_many', 'A level can’t take more than it holds.'],
		[
			'bn',
			'bundle_method_needed',
			'কোনো দামের পদ্ধতি চালু নেই। পণ্য › বান্ডেলের দামের পদ্ধতি পেজে একটি চালু করুন।',
		],
		['bn', 'bundle_take_range', `একটি ধাপ থেকে ক্রেতা 1 থেকে ${BUNDLE_TAKE_MAX}টি নিতে পারেন।`],
		['bn', 'bundle_takes_too_many', 'একটি ধাপে যতগুলো আছে, তার চেয়ে বেশি নেওয়া যায় না।'],
	] as const)('says why in the reader’s language (%s, %s)', async (lang, code, said) => {
		const { page, http, refuse, words } = open(lang);
		const saved = page.save();
		http.expectOne((request) => request.url.endsWith('/bundle/details')).flush({ id: 'prd_1', slug: 'set' });
		await vi.advanceTimersByTimeAsync(0);
		refuse('/bundle/build', code);
		expect(await saved).toBe(false);
		expect(notifier.showError.mock.calls).toEqual([[said], [words['bundle_not_saved']]]);
	});

	it.each([
		['en', 'Not saved. A bundle can’t hold another bundle. Take it out and save again.'],
		['bn', 'সেভ হয়নি। একটা বান্ডেলের ভেতরে আরেকটা বান্ডেল রাখা যায় না। সেটা সরিয়ে আবার সেভ করুন।'],
	] as const)('says once what is wrong with the set (%s)', async (lang, said) => {
		const { page, http } = open(lang);
		const saved = page.save();
		http.expectOne((request) => request.url.endsWith('/bundle/details')).flush({ id: 'prd_1', slug: 'set' });
		await vi.advanceTimersByTimeAsync(0);
		const issue = { path: ['levels'], message: 'A bundle may not contain a bundle', code: 'set_inside_a_set' };
		http.expectOne((request) => request.url.endsWith('/bundle/build')).flush(
			{ error: { code: 'validation_failed', message: 'x', issues: [issue] } },
			{ status: 400, statusText: 'Bad Request' },
		);
		expect(await saved).toBe(false);
		expect(notifier.showError.mock.calls).toEqual([[said]]);
	});
});

describe('a level’s number boxes', () => {
	it.each(['en', 'bn'] as const)('name a number the save would refuse, before the save (%s)', (lang) => {
		const { type, words } = open(lang);
		const range = words['prod_problem_bundle_take_range']!.replace('{{max}}', String(BUNDLE_TAKE_MAX));
		expect(type(0, '30')).toEqual({ red: true, most: '2', said: [range] });
		expect(type(0, '3')).toEqual({ red: true, most: '2', said: [words['prod_problem_bundle_takes_too_many']] });
		expect(type(0, '2')).toEqual({ red: false, most: '2', said: [] });
	});

	it('names how many products a category may fill the level with', () => {
		const [level] = set().levels;
		const { type } = open(
			'en',
			set({ levels: [{ ...level!, items: [], source: { kind: 'category', categoryId: 'c1', limit: 12 } }] }),
		);
		expect(type(1, String(BUNDLE_CATEGORY_MAX + 1))).toEqual({
			red: true,
			most: String(BUNDLE_CATEGORY_MAX),
			said: [`A level filled from a category offers 1 to ${BUNDLE_CATEGORY_MAX} products.`],
		});
		expect(type(1, '8').said).toEqual([]);
	});
});
