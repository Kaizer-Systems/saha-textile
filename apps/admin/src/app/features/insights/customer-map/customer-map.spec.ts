import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom, NEVER, type Observable, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import { INSIGHT_KEYS, type InsightParams, InsightsGateway } from '@core/insights/insights.gateway';
import { InsChart } from '@shared/ui/ins-chart/ins-chart';

import { InsCustomerMap } from './customer-map';

import type { InsightCustomerMapPlace, InsightCustomerMapResponse } from '@saha-textile/contracts';

/** "Our customers, State by State" (Insights, Customers tab): measures, tiles, the side panel and empty states. */

const drawn = vi.hoisted(() => ({ options: [] as unknown[] }));
vi.mock('@core/insights/echarts-loader', () => ({
	loadEcharts: () =>
		Promise.resolve({
			init: () => ({
				on: vi.fn(),
				setOption: vi.fn((option: unknown) => drawn.options.push(option)),
				getOption: vi.fn(() => ({})),
				dispatchAction: vi.fn(),
				resize: vi.fn(),
				dispose: vi.fn(),
				getZr: () => ({ on: vi.fn() }),
			}),
		}),
}));

class ResizeWatch {
	observe(): void {
		// Sizes come from the frame's own output in these tests.
	}
	disconnect(): void {
		// Not used.
	}
}

const EN = {
	ins_cmap_title: 'Our customers, State by State',
	ins_cmap_colour_by: 'Colour by',
	ins_cmap_m_repeat: 'Come back again',
	ins_cmap_m_bill: 'Average bill',
	ins_cmap_m_business: 'Business buyers',
	ins_cmap_m_bangla: 'Shop in {{language}}',
	ins_cmap_sub: '{{customers}} customers · average bill {{bill}}',
	ins_cmap_abroad: 'Abroad',
	ins_cmap_countries: 'Countries',
	ins_cmap_top_cities: 'Top cities',
	ins_cmap_split_new: 'New or coming back',
	ins_cmap_new: 'New',
	ins_cmap_back: 'Back again',
	ins_cmap_say_once: 'Most of {{name}}’s buyers have ordered once.',
	ins_cmap_say_well_abroad: 'Buyers abroad come back well.',
	ins_load_failed: 'These figures could not be loaded.',
	ins_not_allowed: 'Not open to you',
	ins_nothing_to_show: 'Nothing to show for these dates yet.',
	ins_loading: 'Loading…',
	ins_try_again: 'Try again',
};
const BN = { ...EN, ins_cmap_m_repeat: 'আবার কেনেন', ins_cmap_abroad: 'বিদেশ' };

const place = (over: Partial<InsightCustomerMapPlace> = {}): InsightCustomerMapPlace => ({
	key: 'WB',
	label: 'West Bengal',
	customers: 12,
	orders: 14,
	sales: 70_000,
	returning: 2,
	business: 1,
	languages: [{ code: 'en', customers: 12 }],
	signIns: [{ method: 'email_code', customers: 12 }],
	cities: [{ name: 'Kolkata', customers: 9 }],
	...over,
});

const MAP: InsightCustomerMapResponse = {
	range: { from: '2026-11-01', to: '2026-11-30' },
	compareRange: null,
	refreshedAt: null,
	states: [place(), place({ key: 'TR', label: 'Tripura', customers: 3, orders: 3, cities: [] })],
	abroad: place({ key: 'abroad', label: 'abroad', customers: 2, orders: 2, returning: 2, business: 0, cities: [] }),
	countries: [{ country: 'GB', customers: 2 }],
};

beforeEach(() => {
	drawn.options.length = 0;
	vi.stubGlobal('ResizeObserver', ResizeWatch);
});
afterEach(() => {
	vi.unstubAllGlobals();
});

async function mount(answer: () => Observable<InsightCustomerMapResponse>, params: InsightParams = {}) {
	const gateway = { read: vi.fn((_path: string, _params?: InsightParams) => answer()) };
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	TestBed.configureTestingModule({
		imports: [
			InsCustomerMap,
			TranslocoTestingModule.forRoot({
				langs: { en: EN, bn: BN },
				translocoConfig: {
					availableLangs: ['en', 'bn'],
					defaultLang: 'en',
					missingHandler: { logMissingKey: false },
				},
				preloadLangs: false,
			}),
		],
		providers: [provideTanStackQuery(client), { provide: InsightsGateway, useValue: gateway }],
	});
	const fixture = TestBed.createComponent(InsCustomerMap);
	fixture.componentRef.setInput('params', params);
	const settle = async () => {
		for (let i = 0; i < 6; i++) {
			await new Promise((resolve) => setTimeout(resolve, 0));
			await fixture.whenStable();
			fixture.detectChanges();
		}
	};
	fixture.detectChanges();
	await settle();
	const el = fixture.nativeElement as HTMLElement;
	const text = (selector: string) => el.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim();
	const chart = () => fixture.debugElement.query(By.directive(InsChart))?.componentInstance as InsChart;
	return { fixture, map: fixture.componentInstance, el, text, settle, chart, gateway, client };
}

describe('InsCustomerMap', () => {
	it('reads the map for the page’s dates and opens the tile with the most customers', async () => {
		const { map, text, gateway, el } = await mount(() => of(MAP), { preset: 'this_month' });
		expect(gateway.read).toHaveBeenCalledWith('customers/map', { preset: 'this_month' });
		expect(map.data.data()).toEqual(MAP);
		expect(INSIGHT_KEYS.read('customers/map', { preset: 'this_month' })[2]).toBe('customers/map');
		expect(text('h5')).toBe('Our customers, State by State');
		expect(
			[...el.querySelectorAll('.ins-chip[id^="ins_cmap_m_"]')].map((chip) => chip.textContent?.trim()),
		).toEqual(['Come back again', 'Average bill', 'Business buyers', 'Shop in বাংলা']);
		expect(el.querySelector('#ins_cmap_m_repeat')?.getAttribute('aria-pressed')).toBe('true');
		expect(text('#ins_cmap_side h6')).toBe('West Bengal');
		expect(text('#ins_cmap_side .ins-mini')).toBe('12 customers · average bill ₹5,000');
		expect(text('#ins_cmap_split_new .ins-cmap-bar')).toBe('New 83% Back again 17%');
		expect(el.querySelector('#ins_cmap_split_new .ins-cmap-bar')?.getAttribute('aria-label')).toBe(
			'New or coming back: New 83%, Back again 17%',
		);
		expect(text('#ins_cmap_cities')).toBe('Top citiesKolkata');
		expect(el.querySelector('#ins_cmap_countries')).toBeNull();
		expect(text('#ins_cmap_say')).toBe('Most of West Bengal’s buyers have ordered once.');
		expect(text('#ins_cmap_scale')).toBe('17%100%· ins_cmap_dot');
		expect(drawn.options.length).toBeGreaterThan(0);
	});

	it('recolours by the measure picked and opens a tile when it is clicked', async () => {
		const { map, el, text, settle, chart } = await mount(() => of(MAP));
		(el.querySelector('#ins_cmap_m_bill') as HTMLButtonElement).click();
		await settle();
		expect(map.measure()).toBe('bill');
		expect(el.querySelector('#ins_cmap_m_bill')?.classList).toContain('ins-chip-on');
		expect(text('#ins_cmap_scale')).toBe('₹5,000₹35,000· ins_cmap_dot');

		chart().pick.emit({ name: '', value: null, dataIndex: 2, seriesIndex: 0, data: { name: 'abroad' } });
		await settle();
		expect(text('#ins_cmap_side h6')).toBe('Abroad');
		expect(text('#ins_cmap_countries')).toBe('CountriesUnited Kingdom 2');
		expect(el.querySelector('#ins_cmap_cities')).toBeNull();
		expect(text('#ins_cmap_say')).toBe('Buyers abroad come back well.');

		// A pick that names no tile changes nothing.
		map.pick({ name: '', value: null, dataIndex: -1, seriesIndex: 0, data: null });
		expect(map.picked()).toBe('abroad');
	});

	it('follows the frame’s size and the page’s language, once its words have loaded', async () => {
		const { map, chart, settle, el } = await mount(() => of(MAP));
		chart().sized.emit({ width: 630, height: 420 });
		expect(map.size()).toEqual([630, 420]);
		expect(map.height()).toBe(420);
		// A phone: the frame keeps the map's shape instead of empty space above and below.
		chart().sized.emit({ width: 360, height: 420 });
		expect(map.height()).toBe(280);
		chart().sized.emit({ width: 200, height: 280 });
		expect(map.height()).toBe(240);
		// The page turns to বাংলা before its words arrive; they are written again when the file loads.
		const transloco = TestBed.inject(TranslocoService);
		transloco.setActiveLang('bn');
		await settle();
		expect(el.querySelector('#ins_cmap_m_repeat')?.textContent?.trim()).toBe('ins_cmap_m_repeat');
		await firstValueFrom(transloco.load('bn'));
		await settle();
		expect(el.querySelector('#ins_cmap_m_repeat')?.textContent?.trim()).toBe('আবার কেনেন');
		expect(map.tiles().at(-1)?.name).toBe('বিদেশ');
	});

	it('goes back to the busiest tile when the dates leave the opened one empty', async () => {
		let answer = MAP;
		const { map, settle, client } = await mount(() => of(answer));
		map.picked.set('TR');
		expect(map.chosen()).toBe('TR');
		answer = { ...MAP, states: [MAP.states[0] as InsightCustomerMapPlace] };
		await client.invalidateQueries();
		await settle();
		expect(map.chosen()).toBe('WB');
	});

	it('says when there is nothing to show, and while it loads', async () => {
		const empty = await mount(() => of({ ...MAP, states: [], abroad: null, countries: [] }));
		expect(empty.text('.ins-blank')).toBe('Nothing to show for these dates yet.');
		expect(empty.map.side()).toBeNull();
		TestBed.resetTestingModule();
		const loading = await mount(() => NEVER);
		expect(loading.text('.ins-blank')).toBe('Loading…');
	});

	it('offers Try again when the figures fail, and says when they are not open', async () => {
		const failed = await mount(() => throwError(() => new HttpErrorResponse({ status: 500 })));
		expect(failed.text('.ins-blank')).toBe('These figures could not be loaded. Try again');
		(failed.el.querySelector('#ins_cmap_retry') as HTMLButtonElement).click();
		await failed.settle();
		expect((failed.gateway.read as Mock).mock.calls.length).toBe(2);
		TestBed.resetTestingModule();
		const refused = await mount(() => throwError(() => new HttpErrorResponse({ status: 403 })));
		expect(refused.text('.ins-blank')).toBe('Not open to you');
		expect(refused.el.querySelector('#ins_cmap_retry')).toBeNull();
	});
});
