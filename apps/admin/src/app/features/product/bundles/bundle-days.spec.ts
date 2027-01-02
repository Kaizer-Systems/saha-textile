import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { of, throwError } from 'rxjs';
import { expect, it, vi } from 'vitest';

import { dayLimits, pickRange, rangeSaid, refusedDay } from '@core/date-rules/day-limits.testing';
import { BundleService } from '@data-access/services/bundle.service';
import { NotificationService } from '@data-access/services/notification.service';
import { ProductService } from '@data-access/services/product.service';
import { RangeBox } from '@shared/ui/range-box/range-box';

import { BundleBuilder } from './bundle-builder';
import en from '../../../../../public/assets/i18n/en.json';

import type { ProductBundleWrite } from '@saha-textile/contracts';

/** The days a set is sold on (date rules, Part 9): picked, from today on, the last day not before the first, in one box. */

vi.mock('@data-access/queries/category.queries', () => ({ injectCategoriesQuery: () => ({ data: () => undefined }) }));

const TODAY = '2026-12-26';
/** On sale from 1 November to 31 December, both whole days in India. */
const PUJO = { from: '2026-10-31T18:30:00.000Z', to: '2026-12-31T18:29:00.000Z' };
const product = {
	sku: 'BND-0001',
	status: 'live',
	title: { en: 'Pujo set' },
	shortDescription: { en: '' },
	description: { en: '' },
	categoryIds: [],
	tags: [],
	seo: { title: { en: '' }, description: { en: '' } },
	faqEnabled: false,
	faq: [],
};
const pricing = { methodId: 'm', params: {}, rules: [], combine: 'all', capAtSeparately: false, roundTo: 'one' };

async function open(saleWindow: ProductBundleWrite['saleWindow'] = PUJO) {
	const bundle = { levels: [], extras: [], pricing, saleWindow, styledPhoto: null, dearerReason: null };
	const built = { items: [], checks: [], page: null };
	const bundles = {
		builder: () => of({ ...built, product, bundle, methods: [], photos: [] }),
		previewCode: () => of({ code: 'c' }),
		draft: () => of(built),
		details: vi.fn(() => of({})),
		build: vi.fn((_id: string, _draft: ProductBundleWrite) => of(built)),
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: { en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayLimits(TODAY, { first: { on: TODAY, why: 'before_now' }, last: null }).provider,
			{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ id: 'prd_kit' }) } } },
			{ provide: BundleService, useValue: bundles },
			{ provide: ProductService, useValue: {} },
			{ provide: NotificationService, useValue: notifier },
		],
	});
	TestBed.overrideComponent(BundleBuilder, {
		set: { imports: [TranslocoTestingModule, RangeBox], schemas: [NO_ERRORS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(BundleBuilder);
	const page = fixture.componentInstance;
	const shown = async () => {
		fixture.detectChanges();
		await fixture.whenStable();
		fixture.detectChanges();
	};
	page.tab.set('details');
	await shown();
	const at = (selector: string) => (fixture.nativeElement as HTMLElement).querySelector(selector);
	const box = () => at('#bundle_window') as HTMLElement;
	const pick = async (from: string, to = '') => {
		pickRange(box(), from, to);
		await shown();
	};
	const saveOff = () => (at('.title-header button') as HTMLButtonElement).disabled;
	const sent = () => bundles.build.mock.lastCall?.[1].saleWindow;
	return { page, bundles, notifier, box, pick, saveOff, sent };
}

it('keeps the days it was saved with, and an end nobody changed to the minute', async () => {
	// Its first day was once kept from half past twelve at night.
	const { page, box, pick, sent } = await open({ ...PUJO, from: '2026-10-31T19:00:00.000Z' });
	expect(rangeSaid(box())).toEqual({ days: '1 Nov – 31 Dec 2026', times: [], why: undefined });
	expect(box().tagName).toBe('A');
	expect(await page.save()).toBe(true);
	expect(sent()).toEqual({ ...PUJO, from: '2026-10-31T19:00:00.000Z' });
	await pick('2026-11-01', '2027-01-10');
	expect(await page.save()).toBe(true);
	expect(sent()).toEqual({ from: '2026-10-31T19:00:00.000Z', to: '2027-01-10T18:29:00.000Z' });
});

it('is sold from today on and not after its last day, or it can’t be saved', async () => {
	const { page, box, pick, saveOff, sent } = await open(null);
	await pick('2026-12-25', '2027-01-10');
	expect(rangeSaid(box()).why).toContain('Sells from 25 Dec 2026 has already passed.');
	expect(saveOff()).toBe(true);
	await pick('2027-01-10', '2027-01-09');
	expect(rangeSaid(box()).why).toContain('Sells from 10 Jan 2027 is');
	expect(saveOff()).toBe(true);
	await pick('2027-01-10', '2027-01-10');
	expect(saveOff()).toBe(false);
	expect(await page.save()).toBe(true);
	// One whole day in India: an end of 11:59 pm counts to midnight.
	expect(sent()).toEqual({ from: '2027-01-09T18:30:00.000Z', to: '2027-01-10T18:29:00.000Z' });
	// What was just saved stands, whatever the limits say later.
	expect(page.savedDay('from')).toBe('2027-01-10');
});

it('says the API’s refusal of a day in the same words, and its own when it is something else', async () => {
	const { page, bundles, notifier } = await open();
	bundles.build.mockReturnValueOnce(throwError(() => refusedDay('bundle.sellsUntil', '2026-12-01', 'before_now')));
	expect(await page.save()).toBe(false);
	expect(notifier.showError).toHaveBeenLastCalledWith(
		expect.stringContaining('Sells until 1 Dec 2026 has already passed.'),
	);
	bundles.build.mockReturnValueOnce(throwError(() => new Error('down')));
	expect(await page.save()).toBe(false);
	expect(notifier.showError).toHaveBeenLastCalledWith(en.bundle_not_saved);
});
