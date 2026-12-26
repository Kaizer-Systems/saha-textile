import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { BehaviorSubject, type Observable, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChartTokensStore } from '@core/insights/chart-tokens';
import { DEFAULT_DATES_KEY } from '@core/insights/insights-state';
import { INSIGHT_KEYS, InsightsGateway } from '@core/insights/insights.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { InsightsPage, SPAN_CLASS } from './insights-page';

/** Admin › Insights: the tabs, the address, the Overview's reads and "＋ Add to my board". */

const settings = {
	seasons: [],
	attributeRoles: { fabric: null, colour: null, occasion: null },
	kindLevel: 1,
	demandWeights: { faster: 25, hearts: 25, searches: 25, alerts: 25, soldOut: 25 },
	packingPerOrder: 0,
	tabAccess: [],
	revision: 1,
	updatedAt: null,
	updatedBy: null,
};

const access = (over: Record<string, unknown> = {}) => ({
	tabs: ['boards', 'deep', 'sales', 'overview'],
	cost: false,
	accounts: false,
	create: true,
	export: true,
	manage: false,
	attributes: [],
	settings,
	...over,
});

const totals = {
	sales: 1000,
	orders: 10,
	aov: 100,
	pieces: 12,
	customers: 8,
	newCustomers: 3,
	discounts: 50,
	returns: 1,
	margin: null,
};
const overview = {
	range: { from: '2026-11-01', to: '2026-11-30' },
	compareRange: { from: '2025-11-01', to: '2025-11-30' },
	refreshedAt: null,
	totals,
	compareTotals: { ...totals, sales: 800, orders: 7 },
	granularity: 'day',
	spark: [],
};
const restock = { rows: [], refreshedAt: null };
const rising = {
	previous: { from: '2026-10-01', to: '2026-10-31' },
	current: { from: '2026-11-01', to: '2026-11-30' },
	items: [],
};

const boards = {
	items: [
		{
			id: 'b1',
			name: 'Morning',
			cards: [{ id: 'c0', widget: 'E2', chartId: null, size: 'm' }],
			dates: 'page',
			openTo: 'me',
			roleIds: [],
			home: true,
			mine: true,
			revision: 3,
		},
		{
			id: 'b2',
			name: 'Shared with me',
			cards: [],
			dates: 'page',
			openTo: 'all',
			roleIds: [],
			home: false,
			mine: false,
			revision: 1,
		},
	],
};

interface Options {
	tab?: string;
	query?: Record<string, string>;
	access?: () => Observable<unknown>;
	boards?: () => Observable<unknown>;
	saveBoard?: (id: string | null, body: { name: string }) => Observable<unknown>;
}

function setup(options: Options = {}) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const gateway = {
		access: vi.fn(options.access ?? (() => of(access()))),
		read: vi.fn((path: string) => of(path === 'overview' ? overview : path === 'stock/restock' ? restock : rising)),
		boards: vi.fn(options.boards ?? (() => of(boards))),
		saveBoard: vi.fn(
			options.saveBoard ??
				((id: string | null, body: { name: string }) => of({ id: id ?? 'b_new', name: body.name })),
		),
	};
	const transloco = {
		translate: vi.fn((key: string, params?: Record<string, unknown>) =>
			params ? `${key} ${JSON.stringify(params)}` : key,
		),
		langChanges$: new BehaviorSubject('en'),
		getActiveLang: () => 'en',
	};
	const paramMap = new BehaviorSubject(convertToParamMap(options.tab ? { tab: options.tab } : {}));
	const route = { snapshot: { queryParamMap: convertToParamMap(options.query ?? {}) }, paramMap };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideRouter([]),
			provideTanStackQuery(client),
			{ provide: ActivatedRoute, useValue: route },
			{ provide: InsightsGateway, useValue: gateway },
			{ provide: NotificationService, useValue: notifier },
			{ provide: TranslocoService, useValue: transloco },
		],
	});
	TestBed.overrideComponent(InsightsPage, { set: { imports: [], template: '' } });
	const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
	const fixture = TestBed.createComponent(InsightsPage);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, gateway, notifier, navigate, client, route, paramMap };
}

const button = (box: Partial<DOMRect>) =>
	({ currentTarget: { getBoundingClientRect: () => box } }) as unknown as MouseEvent;

describe('Insights page', () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		localStorage.removeItem(DEFAULT_DATES_KEY);
	});

	it('gives each card width its grid classes', () => {
		expect(SPAN_CLASS[12]).toBe('col-12');
		expect(SPAN_CLASS[4]).toBe('col-12 col-md-6 col-xl-4');
	});

	it('reads the saved default dates, then the tabs, the Overview and its plain-words strip', async () => {
		localStorage.setItem(DEFAULT_DATES_KEY, JSON.stringify({ preset: 'this_month', compare: 'previous' }));
		const { fixture, page, gateway, navigate, route } = setup();
		expect(page.state.dates().preset).toBe('this_month');
		expect(page.state.dates().compare).toBe('previous');
		expect(page.tab()).toBe('overview');
		expect(page.tabs()).toEqual([]);
		expect(page.cards()).toEqual([]);
		expect(page.deepCards()).toEqual([]);
		expect(page.denied()).toBe(false);
		expect(page.summary()).toBeNull();
		expect(navigate).toHaveBeenCalledWith([], {
			relativeTo: route,
			queryParams: page.state.toQuery(),
			replaceUrl: true,
		});

		await vi.waitFor(() => expect(page.access.isSuccess()).toBe(true));
		expect(page.tabs()).toEqual(['overview', 'sales', 'deep', 'boards']);
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.rising.data()).toEqual(rising));
		await vi.waitFor(() => expect(page.overview.data()).toEqual(overview));
		await vi.waitFor(() => expect(page.restock.data()).toEqual(restock));
		expect(gateway.read.mock.calls.map((call) => call[0]).sort()).toEqual([
			'overview',
			'products/rising',
			'stock/restock',
		]);
		expect(page.say().length).toBeGreaterThan(0);
		expect(page.say()[0]?.tone).toBe('good');
		expect(page.cards().map((card) => card.id)).toEqual(['E2', 'E5', 'E3', 'E9', 'E6']);
		const groupB = page.deepCards().find((group) => group.key === 'B');
		expect(groupB?.widgets).not.toContain('D9');
		expect(groupB?.widgets).not.toContain('D11');
		expect(page.denied()).toBe(false);
	});

	it('keeps the tab named in the address when the person may open it, and shows each tab’s permitted cards', async () => {
		const money = setup({
			tab: 'money',
			access: () => of(access({ tabs: ['money'], cost: true, accounts: true })),
		});
		await vi.waitFor(() => expect(money.page.access.isSuccess()).toBe(true));
		money.fixture.detectChanges();
		expect(money.page.cards().map((card) => card.id)).toEqual(['E14', 'D25', 'D26', 'D27']);
		expect(money.navigate).not.toHaveBeenCalledWith(['/insights', 'money'], expect.anything());

		const deep = setup({ tab: 'deep' });
		await vi.waitFor(() => expect(deep.page.access.isSuccess()).toBe(true));
		expect(deep.page.cards()).toEqual([]);
	});

	it('refuses the page on a 403 or when no tab is open to the person, but not on other failures', async () => {
		const forbidden = setup({ access: () => throwError(() => new HttpErrorResponse({ status: 403 })) });
		await vi.waitFor(() => expect(forbidden.page.access.isError()).toBe(true));
		expect(forbidden.page.denied()).toBe(true);

		const down = setup({ access: () => throwError(() => new HttpErrorResponse({ status: 500 })) });
		await vi.waitFor(() => expect(down.page.access.isError()).toBe(true));
		expect(down.page.denied()).toBe(false);

		const broken = setup({ access: () => throwError(() => new Error('offline')) });
		await vi.waitFor(() => expect(broken.page.access.isError()).toBe(true));
		expect(broken.page.denied()).toBe(false);

		const none = setup({ access: () => of(access({ tabs: [] })) });
		await vi.waitFor(() => expect(none.page.access.isSuccess()).toBe(true));
		expect(none.page.denied()).toBe(true);
	});

	it('sends an address naming a closed tab to the person’s first tab, and goes between tabs with the filters', async () => {
		const { fixture, page, navigate } = setup({
			tab: 'reports',
			query: { preset: 'last_7_days', kind: 'k1' },
			access: () => of(access({ tabs: ['sales', 'deep'] })),
		});
		expect(page.state.dates().preset).toBe('last_7_days');
		expect(page.state.filters()).toEqual({ kind: 'k1' });
		await vi.waitFor(() => expect(page.access.isSuccess()).toBe(true));
		fixture.detectChanges();
		expect(navigate).toHaveBeenCalledWith(['/insights', 'sales'], { queryParams: page.state.toQuery() });

		page.go('overview');
		expect(navigate).toHaveBeenLastCalledWith(['/insights', 'overview'], { queryParams: page.state.toQuery() });
	});

	it('moves the clock every minute and stops it when the page closes', () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		const { fixture, page } = setup({ access: () => of(access()) });
		page.now.set(0);
		vi.advanceTimersByTime(60_000);
		expect(page.now()).toBeGreaterThan(0);
		fixture.destroy();
		page.now.set(0);
		vi.advanceTimersByTime(120_000);
		expect(page.now()).toBe(0);
	});

	it('opens without saved dates when the browser refuses storage or has none', () => {
		localStorage.setItem(DEFAULT_DATES_KEY, JSON.stringify({ preset: 'this_month', compare: 'previous' }));
		const view = document.defaultView as Window;
		const own = Object.getOwnPropertyDescriptor(view, 'localStorage');
		const withStorage = (get: () => Storage | null) => {
			Object.defineProperty(view, 'localStorage', { configurable: true, get });
			try {
				return setup().page.state.dates().preset;
			} finally {
				if (own) Object.defineProperty(view, 'localStorage', own);
				else delete (view as unknown as Record<string, unknown>)['localStorage'];
			}
		};
		expect(
			withStorage(() => {
				throw new Error('storage refused');
			}),
		).toBe('last_30_days');
		expect(withStorage(() => null)).toBe('last_30_days');
		expect(localStorage.getItem(DEFAULT_DATES_KEY)).toContain('this_month');
	});

	it('passes the patterns switch to the chart colours', () => {
		const { page } = setup();
		const set = vi.spyOn(TestBed.inject(ChartTokensStore), 'setPatterns');
		page.setPatterns(true);
		expect(set).toHaveBeenCalledWith(true);
		page.setPatterns(false);
		expect(set).toHaveBeenLastCalledWith(false);
	});

	it('exports the six figures with the compare figures, or blanks when there is nothing to compare', async () => {
		const { page, client } = setup();
		await vi.waitFor(() => expect(page.overview.data()).toEqual(overview));
		const source = page.summary();
		expect(source).toMatchObject({ fileName: 'insights-2026-11-01-2026-11-30', title: 'ins_title', area: 'other' });
		expect(source?.header).toEqual(['ins_figure', 'ins_series_this_period', 'ins_compare_column']);
		expect(source?.rows[0]).toEqual(['ins_tile_sales', 1000, 800]);
		expect(source?.filters).toEqual([{ label: 'ins_dates', period: { from: '2026-11-01', to: '2026-11-30' } }]);

		client.setQueryData(INSIGHT_KEYS.read('overview', page.state.params()), { ...overview, compareTotals: null });
		await vi.waitFor(() => expect(page.overview.data()?.compareTotals).toBeNull());
		expect(page.summary()?.rows[1]).toEqual(['ins_tile_orders', 10, null]);
	});

	it('lists the person’s own boards and a new board under ＋ Add to my board, or says the boards did not load', async () => {
		const { page, gateway } = setup();
		await page.openBoardMenu(button({ right: 600, bottom: 80 }));
		expect(gateway.boards).toHaveBeenCalled();
		expect(page.boardMenu()).toEqual({
			x: 360,
			y: 84,
			items: [
				{ key: 'b1', icon: 'ri-layout-grid-line', label: 'ins_board', text: 'Morning' },
				'divider',
				{ key: 'new', icon: 'ri-add-line', label: 'ins_new_board' },
			],
		});

		const failing = setup({ boards: () => throwError(() => new Error('down')) });
		await failing.page.openBoardMenu(button({ right: 600, bottom: 80 }));
		expect(failing.notifier.showError).toHaveBeenCalledWith('ins_load_failed');
		expect(failing.page.boardMenu()).toBeNull();
	});

	it('adds the tab’s cards to an existing board or a new one, and the Deep dive’s groups from that tab', async () => {
		const { page, gateway, notifier } = setup();
		await vi.waitFor(() => expect(page.access.isSuccess()).toBe(true));
		await page.addTabToBoard('new');
		expect(gateway.saveBoard).toHaveBeenLastCalledWith(null, {
			name: 'ins_tab_overview',
			cards: ['E2', 'E5', 'E3', 'E9', 'E6'].map((widget, index) =>
				expect.objectContaining({
					id: expect.stringMatching(new RegExp(`^card-[0-9a-z]+-${index}$`)),
					widget,
					chartId: null,
					size: 'm',
				}),
			),
			dates: 'page',
			openTo: 'me',
			roleIds: [],
			home: false,
		});
		expect(notifier.showSuccess).toHaveBeenLastCalledWith(
			`ins_added_to_board ${JSON.stringify({ name: 'ins_tab_overview' })}`,
		);

		await page.openBoardMenu(button({ right: 600, bottom: 80 }));
		await page.addTabToBoard('b1');
		expect(page.boardMenu()).toBeNull();
		const [id, body] = gateway.saveBoard.mock.calls.at(-1) as unknown as [
			string,
			{ cards: Array<{ widget: string }>; revision: number; name: string; home: boolean },
		];
		expect(id).toBe('b1');
		expect(body.cards.map((card) => card.widget)).toEqual(['E2', 'E2', 'E5', 'E3', 'E9', 'E6']);
		expect(body).toMatchObject({
			name: 'Morning',
			revision: 3,
			home: true,
			dates: 'page',
			openTo: 'me',
			roleIds: [],
		});

		const deep = setup({ tab: 'deep' });
		await vi.waitFor(() => expect(deep.page.access.isSuccess()).toBe(true));
		await deep.page.addTabToBoard('new');
		const [, deepBody] = deep.gateway.saveBoard.mock.calls.at(-1) as unknown as [
			null,
			{ name: string; cards: Array<{ widget: string }> },
		];
		expect(deepBody.name).toBe('ins_tab_deep');
		expect(deepBody.cards.map((card) => card.widget)).toEqual(
			deep.page.deepCards().flatMap((group) => group.widgets),
		);
		expect(deepBody.cards.map((card) => card.widget)).not.toContain('D9');
	});

	it('says when the tab could not be added to a board', async () => {
		const { page, notifier } = setup({ saveBoard: () => throwError(() => new Error('down')) });
		await page.addTabToBoard('new');
		expect(notifier.showError).toHaveBeenCalledWith('ins_save_failed');
		expect(notifier.showSuccess).not.toHaveBeenCalled();
	});

	it('measures the window for the board menu', () => {
		const { page } = setup();
		expect(page.view()).toEqual({ width: window.innerWidth, height: window.innerHeight });
	});
});
