import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { NgbOffcanvas } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_DATES_KEY, InsightsState } from '@core/insights/insights-state';
import { InsightsGateway } from '@core/insights/insights.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import {
	COMPARE_CHOICES,
	DATE_CHIPS,
	FILTER_FIELDS,
	type FilterField,
	InsFilterBar,
	InsFilterField,
	minutesAgo,
} from './filter-bar';

import type { InsightAccessResponse, InsightBreakdownResponse } from '@saha-textile/contracts';

/**
 * The Insights filter bar (brief "The filter bar"): ready-made dates and the owner's latest three
 * seasons, a custom range, Compare with, More filters in a side panel (from the bottom on a phone),
 * "Updated N min ago" and "Make this my default"; and each More filters field, whose choices are the
 * values the sales of the dates picked hold, with their names.
 */

const EN = {
	ins_preset_last_30_days: 'Last 30 days',
	ins_preset_this_month: 'This month',
	ins_preset_season: 'Season',
	ins_month_11: 'Nov',
	ins_default_saved: 'Kept as your default',
	ins_payment_upi: 'UPI',
	ins_band_under_1500: 'Under ₹1,500',
	ins_market_india: 'India',
	ins_market_abroad: 'Abroad',
	ins_dim_kind: 'Kind',
	ins_any: 'Any',
	ins_updated_now: 'Updated just now',
	ins_updated_ago: 'Updated {{minutes}} min ago',
};
const BN = { ins_preset_last_30_days: 'গত ৩০ দিন', ins_month_11: 'নভেম্বর' };

const SEASONS = [
	{ id: 'puja_2024', name: { en: 'Puja 2024', bn: 'পুজো ২০২৪' }, from: '2024-10-01', to: '2024-10-20' },
	{ id: 'puja_2026', name: { en: 'Puja 2026', bn: 'পুজো ২০২৬' }, from: '2026-10-10', to: '2026-10-30' },
	{ id: 'puja_2025', name: { en: 'Puja 2025', bn: 'পুজো ২০২৫' }, from: '2025-09-20', to: '2025-10-10' },
	{ id: 'puja_2023', name: { en: 'Puja 2023', bn: 'পুজো ২০২৩' }, from: '2023-10-12', to: '2023-10-30' },
];

function access(roles: Partial<InsightAccessResponse['settings']['attributeRoles']> = {}): InsightAccessResponse {
	return {
		tabs: ['overview'],
		cost: true,
		accounts: true,
		create: true,
		export: true,
		manage: true,
		attributes: [],
		settings: {
			seasons: SEASONS,
			attributeRoles: { fabric: null, colour: null, occasion: null, ...roles },
			kindLevel: 1,
			demandWeights: { faster: 25, hearts: 25, searches: 25, alerts: 25, soldOut: 25 },
			packingPerOrder: 0,
			tabAccess: [],
			revision: 1,
			updatedAt: null,
			updatedBy: null,
		},
	};
}

const transloco = () =>
	TranslocoTestingModule.forRoot({
		langs: { en: EN, bn: BN },
		translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: 'en', missingHandler: { logMissingKey: false } },
		preloadLangs: true,
	});

async function settle<T>(fixture: ComponentFixture<T>): Promise<void> {
	for (let i = 0; i < 5; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
}

/** Sets one of the window's own values for a test, and gives back how to undo it. */
function windowValue(name: 'innerWidth' | 'localStorage', value: unknown): () => void {
	const view = document.defaultView as Window;
	const before = Object.getOwnPropertyDescriptor(view, name);
	Object.defineProperty(view, name, { configurable: true, get: () => value });
	return () => {
		if (before) Object.defineProperty(view, name, before);
		else Reflect.deleteProperty(view, name);
	};
}

const undo: Array<() => void> = [];
afterEach(() => {
	while (undo.length) undo.pop()?.();
	vi.restoreAllMocks();
	localStorage.removeItem(DEFAULT_DATES_KEY);
});

describe('minutesAgo', () => {
	const now = Date.parse('2026-11-30T06:00:00.000Z');

	it('is nothing before the first refresh', () => {
		expect(minutesAgo(null, now)).toBeNull();
		expect(minutesAgo(undefined, now)).toBeNull();
	});

	it('counts whole minutes, never below none', () => {
		expect(minutesAgo('2026-11-30T05:55:20.000Z', now)).toBe(5);
		expect(minutesAgo('2026-11-30T06:00:00.000Z', now)).toBe(0);
		// A server clock a little ahead reads as just now.
		expect(minutesAgo('2026-11-30T06:02:00.000Z', now)).toBe(0);
	});
});

describe('InsFilterBar', () => {
	async function bar(options: { access?: InsightAccessResponse | null; refreshedAt?: string | null } = {}) {
		const offcanvas = { open: vi.fn(), dismiss: vi.fn() };
		const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
		TestBed.configureTestingModule({
			imports: [InsFilterBar, transloco()],
			providers: [
				InsightsState,
				{ provide: NgbOffcanvas, useValue: offcanvas },
				{ provide: NotificationService, useValue: notifier },
			],
		});
		const fixture = TestBed.createComponent(InsFilterBar);
		const component = fixture.componentInstance;
		let changed = 0;
		component.changed.subscribe(() => changed++);
		if (options.access !== undefined) fixture.componentRef.setInput('access', options.access);
		if (options.refreshedAt !== undefined) fixture.componentRef.setInput('refreshedAt', options.refreshedAt);
		fixture.componentRef.setInput('now', Date.parse('2026-11-30T06:00:00.000Z'));
		fixture.detectChanges();
		await settle(fixture);
		const el = fixture.nativeElement as HTMLElement;
		const state = TestBed.inject(InsightsState);
		const click = async (selector: string) => {
			(el.querySelector(selector) as HTMLElement).click();
			await settle(fixture);
		};
		return { fixture, bar: component, el, state, offcanvas, notifier, click, changed: () => changed };
	}

	it('offers the ready-made dates and compare choices in the brief’s order', async () => {
		const { bar: component, el } = await bar();
		expect(component.chips).toBe(DATE_CHIPS);
		expect(component.compares).toBe(COMPARE_CHOICES);
		expect([...el.querySelectorAll('[id^="ins_preset_"]')].map((chip) => chip.id)).toEqual(
			DATE_CHIPS.map((preset) => `ins_preset_${preset}`),
		);
		expect(el.querySelector('#ins_preset_last_30_days')?.getAttribute('aria-pressed')).toBe('true');
	});

	it('shows no seasons and none of the attribute fields before access is read', async () => {
		const { bar: component } = await bar();
		expect(component.seasons()).toEqual([]);
		expect(component.fields().map((field) => field.key)).toEqual(
			FILTER_FIELDS.filter((field) => !field.role).map((field) => field.key),
		);
	});

	it('shows the latest three seasons, newest first, in the page’s language', async () => {
		const { fixture, bar: component, el } = await bar({ access: access() });
		expect(component.seasons()).toEqual([
			{ id: 'puja_2026', name: 'Puja 2026' },
			{ id: 'puja_2025', name: 'Puja 2025' },
			{ id: 'puja_2024', name: 'Puja 2024' },
		]);
		expect(el.querySelector('#ins_season_puja_2023')).toBeNull();
		TestBed.inject(TranslocoService).setActiveLang('bn');
		await settle(fixture);
		expect(component.seasons()[0]?.name).toBe('পুজো ২০২৬');
		expect(component.datesName()).toBe('গত ৩০ দিন');
	});

	it('shows an attribute field only once Settings › Insights names that attribute', async () => {
		const { bar: component } = await bar({ access: access({ fabric: 'fabric' }) });
		const keys = component.fields().map((field) => field.key);
		expect(keys).toContain('fabric');
		expect(keys).not.toContain('colour');
		expect(keys).not.toContain('occasion');
		expect(keys).toContain('kind');
	});

	it('says how long ago the figures were brought up to date, or nothing before the first time', async () => {
		const never = await bar();
		expect(never.bar.minutes()).toBeNull();
		TestBed.resetTestingModule();
		const now = await bar({ refreshedAt: '2026-11-30T06:00:00.000Z' });
		expect(now.bar.minutes()).toBe(0);
		expect(now.el.querySelector('.ins-fresh')?.textContent).toContain('Updated just now');
		TestBed.resetTestingModule();
		const earlier = await bar({ refreshedAt: '2026-11-30T05:48:00.000Z' });
		expect(earlier.bar.minutes()).toBe(12);
		expect(earlier.el.querySelector('.ins-fresh')?.textContent).toContain('Updated 12 min ago');
	});

	it('names the dates: a ready-made choice, a custom range, a season, or a season no longer listed', async () => {
		const { fixture, bar: component, state, el } = await bar({ access: access() });
		expect(component.datesName()).toBe('Last 30 days');
		state.setDates({ preset: 'custom', from: '2026-11-01', to: '2026-11-15' });
		await settle(fixture);
		expect(component.datesName()).toBe('1 Nov – 15 Nov');
		expect(el.querySelector('#ins_phone_dates')?.textContent).toContain('1 Nov – 15 Nov');
		state.setDates({ preset: 'season', season: 'puja_2025' });
		expect(component.datesName()).toBe('Puja 2025');
		state.setDates({ preset: 'season', season: 'puja_2019' });
		expect(component.datesName()).toBe('Season');
	});

	it('sets a ready-made date, clearing any range or season, and says so', async () => {
		const { state, click, changed } = await bar();
		state.setDates({ preset: 'custom', from: '2026-11-01', to: '2026-11-15' });
		await click('#ins_preset_this_month');
		expect(state.dates()).toEqual({
			preset: 'this_month',
			from: null,
			to: null,
			season: null,
			compare: 'last_year',
		});
		expect(changed()).toBe(1);
	});

	it('sets a season', async () => {
		const { state, click, changed, el } = await bar({ access: access() });
		await click('#ins_season_puja_2026');
		expect(state.dates()).toMatchObject({ preset: 'season', season: 'puja_2026', from: null, to: null });
		expect(el.querySelector('#ins_season_puja_2026')?.getAttribute('aria-pressed')).toBe('true');
		expect(changed()).toBe(1);
	});

	it('sets a custom range, and ignores anything the picker sends that is not one', async () => {
		const { bar: component, state, changed } = await bar();
		component.setCustom({ period: 'last_30_days' });
		expect(changed()).toBe(0);
		expect(state.dates().preset).toBe('last_30_days');
		component.setCustom({ period: 'custom', from: '2026-10-01', to: '2026-10-31' });
		expect(state.dates()).toMatchObject({ preset: 'custom', from: '2026-10-01', to: '2026-10-31', season: null });
		expect(changed()).toBe(1);
	});

	it('sets what to compare with', async () => {
		const { state, click, changed, el } = await bar();
		await click('#ins_compare_previous');
		expect(state.dates().compare).toBe('previous');
		expect(el.querySelector('#ins_compare_previous')?.classList.contains('active')).toBe(true);
		expect(changed()).toBe(1);
	});

	it('takes a filter chip off and says so', async () => {
		const { fixture, state, click, changed, el } = await bar();
		state.filter('kind', 'saree', 'Saree');
		await settle(fixture);
		expect(el.querySelector('#ins_phone_filters')?.textContent).toContain('(1)');
		expect(el.querySelector('.ins-chip-filter')?.textContent).toContain('Saree');
		await click('#ins_chip_remove_kind');
		expect(state.chips()).toHaveLength(0);
		expect(changed()).toBe(1);
	});

	it('opens More filters from the side on a wide screen and from the bottom on a phone, and closes it', async () => {
		const { bar: component, offcanvas, click } = await bar();
		undo.push(windowValue('innerWidth', 1280));
		await click('#ins_more_filters');
		expect(offcanvas.open).toHaveBeenLastCalledWith(component.panel(), {
			position: 'end',
			panelClass: 'ins-panel',
			ariaLabelledBy: 'ins_panel_title',
		});
		undo.push(windowValue('innerWidth', 390));
		await click('#ins_phone_dates');
		expect(offcanvas.open).toHaveBeenLastCalledWith(component.panel(), {
			position: 'bottom',
			panelClass: 'ins-panel',
			ariaLabelledBy: 'ins_panel_title',
		});
		component.closePanel();
		expect(offcanvas.dismiss).toHaveBeenCalled();
	});

	it('keeps the dates and compare choice as this person’s default on this device', async () => {
		const { state, click, notifier } = await bar();
		state.setDates({ preset: 'this_month', compare: 'previous' });
		await click('#ins_make_default');
		expect(JSON.parse(localStorage.getItem(DEFAULT_DATES_KEY) as string)).toEqual({
			preset: 'this_month',
			compare: 'previous',
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('Kept as your default');
	});

	it('still says so where the browser keeps nothing', async () => {
		const { bar: component, notifier } = await bar();
		undo.push(windowValue('localStorage', undefined));
		component.makeDefault();
		expect(notifier.showSuccess).toHaveBeenCalledWith('Kept as your default');
	});
});

describe('InsFilterField', () => {
	const breakdown = (rows: Array<{ key: string; label: unknown }>): InsightBreakdownResponse =>
		({
			rows: rows.map((row) => ({ ...row, splitKey: null, splitLabel: null, value: 100, compareValue: null })),
		}) as unknown as InsightBreakdownResponse;

	async function field(key: FilterField['key'], answer: InsightBreakdownResponse = breakdown([])) {
		const gateway = { read: vi.fn(() => of(answer)) };
		TestBed.configureTestingModule({
			imports: [InsFilterField, transloco()],
			providers: [
				InsightsState,
				provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
				{ provide: InsightsGateway, useValue: gateway },
			],
		});
		const fixture = TestBed.createComponent(InsFilterField);
		fixture.componentRef.setInput('field', FILTER_FIELDS.find((item) => item.key === key) as FilterField);
		fixture.detectChanges();
		await settle(fixture);
		const el = fixture.nativeElement as HTMLElement;
		const state = TestBed.inject(InsightsState);
		const options = () =>
			[...el.querySelectorAll('option')].map((option) => [option.value, option.textContent?.trim()]);
		return { fixture, field: fixture.componentInstance, el, state, gateway, options };
	}

	it('lists a fixed field’s own choices without asking the API', async () => {
		const { field: component, gateway, options, el } = await field('market');
		expect(gateway.read).not.toHaveBeenCalled();
		expect(component.choices()).toEqual([
			{ value: 'india', name: 'India' },
			{ value: 'abroad', name: 'Abroad' },
		]);
		expect(options()).toEqual([
			['', 'Any'],
			['india', 'India'],
			['abroad', 'Abroad'],
		]);
		expect(el.querySelector('label')?.textContent).toContain('ins_dim_market');
	});

	it('shows a text box for the coupon, filtering on what is typed and clearing when emptied', async () => {
		const { el, state, gateway, field: component } = await field('coupon');
		expect(gateway.read).not.toHaveBeenCalled();
		expect(component.choices()).toEqual([]);
		const box = el.querySelector('input#ins_filter_coupon') as HTMLInputElement;
		box.value = 'PUJA10';
		box.dispatchEvent(new Event('change'));
		expect(state.filters()).toEqual({ coupon: 'PUJA10' });
		expect(state.chips()).toEqual([{ key: 'coupon', value: 'PUJA10', name: 'PUJA10' }]);
		box.value = '';
		box.dispatchEvent(new Event('change'));
		expect(state.filters()).toEqual({});
	});

	it('reads the values the sales hold, with this field’s own filter off and the others on', async () => {
		const answer = breakdown([
			{ key: 'null', label: null },
			{ key: 'saree', label: { en: 'Saree', bn: 'শাড়ি' } },
			{ key: 'k_9', label: null },
		]);
		const { field: component, gateway, options } = await field('kind', answer);
		expect(gateway.read).toHaveBeenCalledWith(
			'breakdown',
			expect.objectContaining({ kind: null, dim: 'kind', top: 60, measure: 'sales', preset: 'last_30_days' }),
		);
		// The row with no value is left out; a row without a name shows its key.
		expect(component.choices()).toEqual([
			{ value: 'saree', name: 'Saree' },
			{ value: 'k_9', name: 'k_9' },
		]);
		expect(options()).toEqual([
			['', 'Any'],
			['saree', 'Saree'],
			['k_9', 'k_9'],
		]);
	});

	it('names payment ways by their words, and keeps an unknown way’s own key', async () => {
		const { field: component } = await field(
			'payment',
			breakdown([
				{ key: 'upi', label: 'upi' },
				{ key: 'wallet_x', label: 'wallet_x' },
			]),
		);
		expect(component.choices()).toEqual([
			{ value: 'upi', name: 'UPI' },
			{ value: 'wallet_x', name: 'wallet_x' },
		]);
	});

	it('names countries in the page’s language', async () => {
		const { field: component } = await field('country', breakdown([{ key: 'GB', label: 'GB' }]));
		expect(component.choices()).toEqual([
			{ value: 'GB', name: new Intl.DisplayNames(['en'], { type: 'region' }).of('GB') },
		]);
	});

	it('filters to the picked choice under its shown name, and marks it picked', async () => {
		const { fixture, el, state } = await field('kind', breakdown([{ key: 'saree', label: { en: 'Saree' } }]));
		const select = el.querySelector('select') as HTMLSelectElement;
		select.value = 'saree';
		select.dispatchEvent(new Event('change'));
		expect(state.chips()).toEqual([{ key: 'kind', value: 'saree', name: 'Saree' }]);
		await settle(fixture);
		expect((el.querySelector('option[value="saree"]') as HTMLOptionElement).selected).toBe(true);
	});

	it('uses the value as the name when no option is selected', async () => {
		const { field: component, state } = await field('kind');
		component.pick({
			value: 'k_7',
			selectedOptions: [] as unknown as HTMLCollectionOf<HTMLOptionElement>,
		} as HTMLSelectElement);
		expect(state.chips()).toEqual([{ key: 'kind', value: 'k_7', name: 'k_7' }]);
	});

	it('takes the filter off for Any, and leaves it alone when the same value comes again', async () => {
		const { field: component, state } = await field('kind');
		component.choose('saree', 'Saree');
		const filter = vi.spyOn(state, 'filter');
		component.choose('saree', 'Saree');
		expect(filter).not.toHaveBeenCalled();
		expect(state.filters()).toEqual({ kind: 'saree' });
		component.choose('', '');
		expect(state.filters()).toEqual({});
	});
});
