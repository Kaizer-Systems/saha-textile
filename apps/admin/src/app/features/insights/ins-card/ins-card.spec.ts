import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, type Observable, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import { refusedDay } from '@core/date-rules/day-limits.testing';
import { ChartTokensStore } from '@core/insights/chart-tokens';
import { InsightsState } from '@core/insights/insights-state';
import { INSIGHT_KEYS, type InsightParams, InsightsGateway } from '@core/insights/insights.gateway';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { dayAt, InsCard, RESTOCK_ROWS, TILES, tileChange } from './ins-card';
import { count, inr, inrShort } from '../charts/base';

import type { DrawContext, WidgetDef } from '../widgets';
import type { InsightAccessResponse, InsightRestockRow } from '@saha-textile/contracts';
import type { InsMenuOpen } from '@shared/ui/ins-chart/ins-chart';

/**
 * One Insights card (brief "The screen", X1–X14): E1's tiles, E6's running-out list, or a picture with
 * its switches, table view and download, full screen, the ⋯ and right-click menus (filter, leave out,
 * split, compare, chart type, add to a board, copy, picture, explain), zoomed dates for the whole page,
 * timeline notes, and the plain-words lines. The widget list is stood in for by a small one whose
 * definitions reach each kind of card; ECharts by a recording chart.
 */

type Handler = (params?: unknown) => void;
interface ChartFake {
	handlers: Record<string, Handler>;
	zr: Record<string, Handler>;
	on: Mock;
	setOption: Mock;
	getOption: Mock;
	dispatchAction: Mock;
	convertFromPixel: Mock;
	containPixel: Mock;
	getDataURL: Mock;
	resize: Mock;
	dispose: Mock;
	getZr: () => { on: (name: string, handler: Handler) => void };
}

interface Breakdown {
	rows: Array<{ key: string; label: string; value: number }>;
	total?: number;
}
interface Series {
	points: Array<{ start: string; value: number }>;
	notes?: Array<{ id: string; day: string; text: string; mine: boolean }>;
}

const drawn = vi.hoisted(() => ({ charts: [] as unknown[] }));

vi.mock('@core/insights/echarts-loader', () => ({
	loadEcharts: () =>
		Promise.resolve({
			init: () => {
				const chart = chartFake();
				drawn.charts.push(chart);
				return chart;
			},
		}),
}));

/** A widget list with one definition per kind of card the real list holds. */
const registry = vi.hoisted(() => {
	const breakdownTable = (_ctx: DrawContext, d: Breakdown) => ({
		columns: [
			{ label: 'Group', kind: 'text' },
			{ label: 'Sales', kind: 'money' },
		],
		rows: d.rows.map((row) => [row.label, row.value]),
	});
	const bars = (_ctx: DrawContext, d: Breakdown) => ({
		series: [{ type: 'bar', data: d.rows.map((row) => ({ name: row.key, value: row.value })) }],
	});
	const list: Array<Record<string, unknown>> = [
		{
			id: 'E1',
			group: 'E',
			path: 'overview',
			kind: 'tiles',
			height: 0,
			ready: 'ready',
			table: () => ({ columns: [{ label: 'Figure', kind: 'text' }], rows: [] }),
		},
		{
			id: 'E2',
			group: 'E',
			path: 'series',
			kind: 'chart',
			height: 300,
			ready: 'ready',
			toggles: [{ key: 'granularity', options: ['auto', 'day', 'week'] }],
			params: ({ local }: DrawContext) => ({
				measure: 'sales',
				granularity: local['granularity'] === 'auto' ? null : local['granularity'],
			}),
			empty: (d: Series) => !d.points.length,
			option: (ctx: DrawContext, d: Series) => ({
				series: [
					{ type: 'line', name: ctx.compareName, data: d.points.map((point) => [point.start, point.value]) },
				],
			}),
			table: ({ w }: DrawContext, d: Series) => ({
				columns: [
					{ label: w('ins_from_day'), kind: 'text' },
					{ label: 'Sales', kind: 'money' },
					{ label: 'Share', kind: 'percent' },
					{ label: 'Orders', kind: 'number' },
				],
				rows: d.points.map((point, index) => [point.start, point.value, 12.34, index ? null : 1234]),
			}),
		},
		{
			id: 'E3',
			group: 'E',
			path: 'breakdown',
			kind: 'chart',
			height: 300,
			ready: 'ready',
			race: true,
			option: bars,
			table: breakdownTable,
			target: (_ctx: DrawContext, d: Breakdown, pick: { name: string }) => {
				const row = d.rows.find((item) => item.key === pick.name);
				return row ? { key: 'product', value: row.key, name: row.label } : null;
			},
		},
		{
			id: 'E5',
			group: 'E',
			path: 'breakdown',
			kind: 'chart',
			height: 300,
			ready: 'ready',
			shapes: ['donut', 'bar'],
			params: ({ drill, shape }: DrawContext) =>
				drill
					? { dim: 'category', kind: drill.key }
					: shape === 'bar'
						? { dim: 'kind', top: 20 }
						: { dim: 'kind' },
			empty: (d: Breakdown) => !d.rows.length,
			option: ({ shape, drill }: DrawContext, d: Breakdown) => ({
				series: [
					{
						type: shape === 'bar' ? 'bar' : 'pie',
						name: drill ? drill.name : '',
						data: d.rows.map((row) => ({ name: row.label, value: row.value })),
					},
				],
			}),
			table: breakdownTable,
			target: ({ drill }: DrawContext, d: Breakdown, pick: { dataIndex: number }) => {
				const row = d.rows[pick.dataIndex];
				return row
					? { key: drill || pick.dataIndex === 1 ? 'category' : 'kind', value: row.key, name: row.label }
					: null;
			},
		},
		{
			id: 'E6',
			group: 'E',
			path: 'stock/restock',
			kind: 'list',
			height: 0,
			ready: 'ready',
			table: () => ({ columns: [{ label: 'Saree', kind: 'text' }], rows: [] }),
		},
		{
			id: 'E9',
			group: 'E',
			path: 'breakdown',
			kind: 'chart',
			height: 320,
			ready: 'ready',
			params: () => ({ dim: 'state', top: 60 }),
			option: bars,
			table: breakdownTable,
			target: (_ctx: DrawContext, d: Breakdown, pick: { name: string }) => {
				const row = d.rows.find((item) => item.key === pick.name);
				return row ? { key: 'state', value: row.key, name: row.label } : null;
			},
			second: {
				path: 'customers/abroad',
				params: () => ({ top: 10 }),
				option: (_ctx: DrawContext, d: { countries: Array<{ code: string; sales: number }> }) => ({
					series: [{ type: 'bar', data: d.countries.map((country) => country.sales) }],
				}),
			},
		},
		{
			id: 'E13',
			group: 'E',
			path: 'breakdown',
			kind: 'chart',
			height: 300,
			ready: 'setting',
			params: () => ({ dim: 'colour' }),
			blank: ({ settings }: DrawContext) => (settings?.attributeRoles.colour ? null : 'ins_needs_colour_setting'),
			option: bars,
			table: breakdownTable,
		},
		{
			id: 'E15',
			group: 'E',
			path: 'breakdown',
			kind: 'chart',
			height: 320,
			ready: 'ready',
			toggles: [{ key: 'unit', options: ['money', 'pieces', 'share'] }],
			params: () => ({ dim: 'month', split: 'kind' }),
			option: bars,
			table: breakdownTable,
			target: (_ctx: DrawContext, d: Breakdown, pick: { dataIndex: number }) => {
				const row = d.rows[pick.dataIndex];
				return row
					? { key: 'kind', value: row.key, name: row.label, range: { from: '2026-10-01', to: '2026-10-31' } }
					: null;
			},
		},
		{
			id: 'D30',
			group: 'F',
			path: 'orders/returns-by-state',
			kind: 'chart',
			height: 300,
			ready: 'ready',
			params: ({ local }: DrawContext) => (local['country'] ? { country: local['country'] } : {}),
			option: () => ({ series: [{ type: 'bar', data: [1, 2] }] }),
			table: () => ({ columns: [{ label: 'State', kind: 'text' }], rows: [] }),
		},
		{
			id: 'D16',
			group: 'C',
			path: 'stock/sell-through',
			kind: 'chart',
			height: 280,
			ready: 'ready',
			filtered: 'ins_whole_shop',
			subtitle: (_ctx: DrawContext, d: { variant: { title: string } | null }) =>
				d.variant ? d.variant.title : null,
			table: () => ({ columns: [{ label: 'Week', kind: 'text' }], rows: [] }),
		},
		{
			id: 'D6',
			group: 'A',
			path: 'sales/events',
			kind: 'chart',
			height: 280,
			ready: 'ready',
			params: ({ local }: DrawContext) => ({ event: local['event'] || null }),
			option: () => ({ series: [{ type: 'line', data: [1, 2] }] }),
			table: () => ({ columns: [{ label: 'Day', kind: 'text' }], rows: [] }),
		},
		{
			id: 'D33',
			group: 'G',
			path: null,
			kind: 'chart',
			height: 280,
			ready: 'new',
			option: () => ({ series: [{ type: 'funnel', data: [5, 4, 3] }] }),
			table: () => ({ columns: [{ label: 'Step', kind: 'text' }], rows: [['Visit'], ['Cart']] }),
		},
	];
	return new Map(list.map((def) => [def['id'] as string, def])) as unknown as Map<string, WidgetDef>;
});

vi.mock('../widgets', () => ({ WIDGET_BY_ID: registry }));

function chartFake(): ChartFake {
	const handlers: Record<string, Handler> = {};
	const zr: Record<string, Handler> = {};
	return {
		handlers,
		zr,
		on: vi.fn((name: string, handler: Handler) => {
			handlers[name] = handler;
		}),
		setOption: vi.fn(),
		getOption: vi.fn(() => ({})),
		dispatchAction: vi.fn(),
		convertFromPixel: vi.fn(() => 0),
		containPixel: vi.fn(() => true),
		getDataURL: vi.fn(() => 'data:image/png;base64,cGljdHVyZQ=='),
		resize: vi.fn(),
		dispose: vi.fn(),
		getZr: () => ({
			on: (name: string, handler: Handler) => {
				zr[name] = handler;
			},
		}),
	};
}

class ResizeWatch {
	constructor(readonly callback: ResizeObserverCallback) {}
	observe(): void {
		// The card's size comes from the frame's own output in these tests.
	}
	unobserve(): void {
		// Not used.
	}
	disconnect(): void {
		// Not used.
	}
}

const EN = {
	ins_compare_previous: 'the period before',
	ins_compare_last_year: 'last year',
	ins_copied: 'Copied {{text}}',
	ins_explain_share: '{{name}}: {{value}}, {{share}}% of the total',
	ins_explain_value: '{{name}}: {{value}}',
	ins_added_to_board: 'Added to {{name}}',
	ins_new_board_name: 'My board',
	ins_menu_add_board: 'Add to a board',
	ins_load_failed: 'Could not load',
	ins_save_failed: 'Could not save',
	date_refused_before_books: '{{sent}} is before the books start ({{day}}).',
	ins_order_failed: 'Could not order',
	ins_not_allowed: 'Not allowed',
	ins_nothing_to_show: 'Nothing to show for these dates',
	ins_needs_colour_setting: 'Name the colour attribute first',
	ins_loading: 'Loading…',
	ins_e2_title: 'Sales over time',
	ins_month_11: 'Nov',
	ins_vs_last_year: 'vs last year',
	ins_vs_before: 'vs before',
	ins_try_again: 'Try again',
};

const totals = (sales: number, returns: number) => ({
	sales,
	orders: 40,
	aov: 3000,
	pieces: 55,
	customers: 30,
	newCustomers: 12,
	discounts: 0,
	returns,
	margin: null,
});
const OVERVIEW = {
	totals: totals(120_000, 2000),
	compareTotals: totals(100_000, 2500),
	granularity: 'day',
	spark: [
		{ start: '2026-11-01', sales: 1000, orders: 2, pieces: 3, newCustomers: 1, returns: 0, aov: 500 },
		{ start: '2026-11-02', sales: 1400, orders: 3, pieces: 4, newCustomers: 0, returns: 200, aov: 466 },
	],
};
const SERIES: Series = {
	points: [
		{ start: '2026-11-01', value: 1500 },
		{ start: '2026-11-02', value: 2500 },
	],
	notes: [
		{ id: 'n1', day: '2026-11-02', text: 'Puja sale', mine: true },
		{ id: 'n2', day: '2026-11-01', text: 'Rain all day', mine: false },
	],
};
const BREAKDOWN: Breakdown = {
	rows: [
		{ key: 'saree', label: 'Saree', value: 6000 },
		{ key: 'lehenga', label: 'Lehenga', value: 400 },
	],
	total: 10_000,
};
const PRODUCTS: Breakdown = { rows: [{ key: 'p_1', label: 'Red Katan Silk', value: 5000 }] };
const restockRow = (index: number, over: Partial<InsightRestockRow> = {}): InsightRestockRow => ({
	productId: `p${index}`,
	variantId: `v${index}`,
	title: { en: `Saree ${index}` },
	sku: `SKU-${index}`,
	soldBy: 'piece',
	inStock: 2,
	perWeek: 1,
	daysLeft: index % 2 ? null : 9,
	leadDays: 14,
	reorderPoint: 4,
	suggestQty: 4,
	supplier: { id: 's1', name: 'Banaras Silk Weavers' },
	status: index % 2 ? 'ok' : 'critical',
	...over,
});
const RESTOCK = { rows: Array.from({ length: RESTOCK_ROWS + 1 }, (_, index) => restockRow(index)), refreshedAt: null };
const ABROAD = { countries: [{ code: 'GB', sales: 900 }] };
const SELL_THROUGH = { variant: { title: 'Red Katan Silk' } };

const ANSWERS: Record<string, unknown> = {
	'orders/returns-by-state': {
		country: 'IN',
		homeCountry: 'IN',
		countries: [
			{ country: 'IN', orders: 40 },
			{ country: 'GB', orders: 3 },
			{ country: 'BD', orders: 1 },
		],
		rows: [],
	},
	'sales/events': {
		events: [
			{ id: 'evt_puja', name: { en: 'Puja sale' } },
			{ id: 'evt_eid', name: 'Eid sale' },
		],
		selected: { id: 'evt_puja' },
	},
	overview: OVERVIEW,
	series: SERIES,
	breakdown: BREAKDOWN,
	'stock/restock': RESTOCK,
	'customers/abroad': ABROAD,
	'stock/sell-through': SELL_THROUGH,
};

const BOARD = {
	id: 'b1',
	name: 'Puja',
	cards: [{ id: 'c0', widget: 'E2', chartId: null, size: 'm' }],
	dates: 'page',
	openTo: 'me',
	roleIds: [],
	ownerId: 'u1',
	ownerName: 'Owner',
	mine: true,
	home: false,
	revision: 3,
	createdAt: '2026-11-01T00:00:00.000Z',
	updatedAt: '2026-11-01T00:00:00.000Z',
};
const SHARED_BOARD = { ...BOARD, id: 'b2', name: 'Shop floor', mine: false };

function access(over: Partial<InsightAccessResponse> = {}, colour: string | null = null): InsightAccessResponse {
	return {
		tabs: ['overview'],
		cost: true,
		accounts: true,
		create: true,
		export: true,
		manage: false,
		attributes: [],
		settings: {
			seasons: [],
			attributeRoles: { fabric: null, colour, occasion: null },
			kindLevel: 1,
			demandWeights: { faster: 25, hearts: 25, searches: 25, alerts: 25, soldOut: 25 },
			packingPerOrder: 0,
			tabAccess: [],
			revision: 1,
			updatedAt: null,
			updatedBy: null,
		},
		...over,
	};
}

const pick = (over: Partial<InsMenuOpen> = {}): InsMenuOpen => ({
	name: '',
	value: undefined,
	dataIndex: 0,
	seriesIndex: 0,
	data: null,
	x: 40,
	y: 60,
	...over,
});

beforeEach(() => {
	drawn.charts.length = 0;
	vi.stubGlobal('ResizeObserver', ResizeWatch);
	vi.stubGlobal(
		'matchMedia',
		vi.fn(() => ({ matches: true })),
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	Reflect.deleteProperty(navigator, 'clipboard');
});

type Answer = unknown | (() => Observable<unknown>);

async function card(
	options: {
		widget: string;
		answers?: Record<string, Answer>;
		access?: InsightAccessResponse | null;
		params?: InsightParams;
		compact?: boolean;
		board?: boolean;
		state?: boolean;
		permissions?: string[];
	} = { widget: 'E2' },
) {
	const answers: Record<string, Answer> = { ...ANSWERS, ...options.answers };
	const gateway = {
		read: vi.fn((path: string, _params?: InsightParams) => {
			const answer = answers[path];
			return typeof answer === 'function' ? (answer as () => Observable<unknown>)() : of(answer);
		}),
		boards: vi.fn(() => of({ items: [BOARD, SHARED_BOARD] })),
		saveBoard: vi.fn((id: string | null, input: { name: string }) =>
			of({ ...BOARD, id: id ?? 'b9', name: input.name }),
		),
		addNote: vi.fn((input: { day: string; text: string }) =>
			of({ id: 'n3', ...input, by: 'Owner', createdAt: '2026-11-30T00:00:00.000Z', mine: true }),
		),
		deleteNote: vi.fn((_id: string) => of(undefined)),
	};
	const stock = { reorderToOrders: vi.fn((_lines: unknown[]) => of([{ id: 'po1' }] as unknown[])) };
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	TestBed.configureTestingModule({
		imports: [
			InsCard,
			TranslocoTestingModule.forRoot({
				langs: { en: EN },
				translocoConfig: {
					availableLangs: ['en'],
					defaultLang: 'en',
					missingHandler: { logMissingKey: false },
				},
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideHttpClient(),
			provideHttpClientTesting(),
			provideTanStackQuery(client),
			{ provide: InsightsGateway, useValue: gateway },
			{ provide: StockGateway, useValue: stock },
			{ provide: AuthStore, useValue: { permissions: signal(options.permissions ?? []) } },
			{ provide: NotificationService, useValue: notifier },
			...(options.state ? [InsightsState] : []),
		],
	});
	const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
	const fixture = TestBed.createComponent(InsCard);
	const component = fixture.componentInstance;
	const tabs: string[] = [];
	let removed = 0;
	component.openTab.subscribe((tab) => tabs.push(tab));
	component.removed.subscribe(() => removed++);
	fixture.componentRef.setInput('widget', options.widget);
	if (options.params) fixture.componentRef.setInput('params', options.params);
	if (options.access !== undefined) fixture.componentRef.setInput('access', options.access);
	if (options.compact) fixture.componentRef.setInput('compact', true);
	if (options.board) fixture.componentRef.setInput('board', true);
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
	const click = async (selector: string) => {
		(el.querySelector(selector) as HTMLElement).click();
		await settle();
	};
	const keys = () => (component.menu()?.items ?? []).map((item) => (item === 'divider' ? '—' : item.key));
	const chooseFrom = async (open: InsMenuOpen, key: string) => {
		component.openMarkMenu(open);
		await component.chose(key);
		await settle();
	};
	const echart = () => drawn.charts.at(-1) as ChartFake;
	const state = options.state ? TestBed.inject(InsightsState) : null;
	return {
		fixture,
		card: component,
		el,
		text,
		click,
		settle,
		keys,
		chooseFrom,
		echart,
		gateway,
		stock,
		notifier,
		navigate,
		client,
		state,
		tabs,
		removed: () => removed,
	};
}

describe('tileChange', () => {
	it('is nothing without a figure to compare with', () => {
		expect(tileChange(10, null, false)).toBeNull();
		expect(tileChange(10, undefined, false)).toBeNull();
		expect(tileChange(10, 0, false)).toBeNull();
	});

	it('shows the rise or fall in whole percent, and whether it is good news', () => {
		expect(tileChange(120, 100, false)).toEqual({ text: '▲ 20%', good: true });
		expect(tileChange(80, 100, false)).toEqual({ text: '▼ 20%', good: false });
		expect(tileChange(100, 100, false)).toEqual({ text: '▲ 0%', good: true });
	});

	it('reads less as better where less is better (money returned)', () => {
		expect(tileChange(120, 100, true)).toEqual({ text: '▲ 20%', good: false });
		expect(tileChange(80, 100, true)).toEqual({ text: '▼ 20%', good: true });
		expect(tileChange(100, 100, true)).toEqual({ text: '▲ 0%', good: true });
	});
});

describe('dayAt', () => {
	it('gives the local day a time-axis value falls on', () => {
		expect(dayAt(new Date(2026, 10, 5).getTime())).toBe('2026-11-05');
		expect(dayAt(new Date(2026, 0, 31, 23, 0).getTime() - 12 * 3_600_000)).toBe('2026-01-31');
	});
});

describe('InsCard', () => {
	describe('E1 tiles', () => {
		it('shows the six tiles with their change on the compare range, and opens the tab behind one', async () => {
			const { card: component, el, click, tabs, fixture, settle } = await card({ widget: 'E1' });
			expect(component.tiles().map((tile) => [tile.key, tile.value, tile.change])).toEqual([
				['sales', 120_000, { text: '▲ 20%', good: true }],
				['orders', 40, { text: '▲ 0%', good: true }],
				['aov', 3000, { text: '▲ 0%', good: true }],
				['pieces', 55, { text: '▲ 0%', good: true }],
				['newCustomers', 12, { text: '▲ 0%', good: true }],
				['returns', 2000, { text: '▼ 20%', good: true }],
			]);
			expect(component.tiles()[0]?.spark).toEqual([1000, 1400]);
			expect(component.tiles().map((tile) => tile.tab)).toEqual(TILES.map((tile) => tile.tab));
			expect(el.querySelectorAll('.ins-tile')).toHaveLength(6);
			expect(el.querySelector('#ins_tile_sales .ins-change')?.textContent).toContain('vs last year');
			// The spark lines draw too, one per tile.
			expect(drawn.charts).toHaveLength(6);
			await click('#ins_tile_returns');
			await click('#ins_tile_pieces');
			expect(tabs).toEqual(['money', 'products']);
			fixture.componentRef.setInput('params', { compare: 'previous' });
			await settle();
			expect(el.querySelector('#ins_tile_sales .ins-change')?.textContent).toContain('vs before');
		});

		it('shows no change without a compare range', async () => {
			const { card: component, el } = await card({
				widget: 'E1',
				answers: { overview: { ...OVERVIEW, compareTotals: null } },
			});
			expect(component.tiles().every((tile) => tile.change === null)).toBe(true);
			expect(el.querySelector('.ins-change')).toBeNull();
		});

		it('says it is loading until the figures come, or what went wrong', async () => {
			const waiting = await card({ widget: 'E1', answers: { overview: () => NEVER } });
			expect(waiting.card.tiles()).toEqual([]);
			expect(waiting.text('.ins-blank')).toBe('Loading…');
			TestBed.resetTestingModule();
			const failed = await card({
				widget: 'E1',
				answers: { overview: () => throwError(() => new Error('down')) },
			});
			expect(failed.text('.ins-blank')).toBe('Could not load');
		});

		it('draws a tile’s spark line in the series colour, or the warning colour where less is better', async () => {
			const { card: component } = await card({ widget: 'E1' });
			const t = TestBed.inject(ChartTokensStore).tokens();
			const line = (inverse: boolean) =>
				(
					component.sparkOption([1, 2, 3], inverse)['series'] as Array<{
						data: number[];
						lineStyle: { color: string };
					}>
				)[0];
			expect(line(false)?.lineStyle.color).toBe(t.s[0]);
			expect(line(true)?.lineStyle.color).toBe(t.s[7]);
			expect(line(true)?.data).toEqual([1, 2, 3]);
		});
	});

	describe('E6 running-out list', () => {
		it('lists fifteen sarees with Order buttons and a link to the whole reorder list', async () => {
			const { card: component, el } = await card({
				widget: 'E6',
				permissions: ['stock_report.index', 'purchase_order.create'],
			});
			expect(component.restock()).toHaveLength(RESTOCK_ROWS);
			expect(component.restockMore()).toBe(true);
			expect(component.canOrder()).toBe(true);
			expect(el.querySelectorAll('.ins-table tbody tr')).toHaveLength(RESTOCK_ROWS);
			expect(el.querySelectorAll('.ins-table thead th')).toHaveLength(7);
			expect(el.querySelector('#ins_order_v0')).not.toBeNull();
			expect(el.querySelector('#ins_open_reorder_list')).not.toBeNull();
			expect(el.querySelector('tbody td a')?.textContent?.trim()).toBe('Saree 0');
			expect(el.querySelector('.ins-status-ok')?.textContent?.trim()).toBe('ins_not_selling_now');
		});

		it('shows five sarees on the Overview, without the stock figures or the link', async () => {
			const { card: component, el } = await card({
				widget: 'E6',
				compact: true,
				permissions: ['stock_report.index', 'purchase_order.create'],
			});
			expect(component.restock()).toHaveLength(5);
			expect(component.restockMore()).toBe(false);
			expect(el.querySelectorAll('.ins-table thead th')).toHaveLength(2);
			expect(el.querySelector('#ins_open_reorder_list')).toBeNull();
		});

		it('offers Order only to someone who may read stock and raise purchase orders', async () => {
			const { card: component, el } = await card({ widget: 'E6', permissions: ['stock_report.index'] });
			expect(component.canOrder()).toBe(false);
			expect(el.querySelector('#ins_order_v0')).toBeNull();
		});

		it('says it is loading, then that nothing is running out', async () => {
			const waiting = await card({ widget: 'E6', answers: { 'stock/restock': () => NEVER } });
			expect(waiting.card.restockMore()).toBe(false);
			expect(waiting.card.restock()).toEqual([]);
			expect(waiting.text('.table-responsive + .ins-blank')).toBe('Loading…');
			TestBed.resetTestingModule();
			const none = await card({ widget: 'E6', answers: { 'stock/restock': { rows: [], refreshedAt: null } } });
			expect(none.text('.table-responsive + .ins-blank')).toBe('ins_e6_none');
		});

		it('raises a draft purchase order with the supplier and the suggested quantity, and opens it', async () => {
			const {
				card: component,
				click,
				stock,
				navigate,
			} = await card({ widget: 'E6', permissions: ['stock_report.index', 'purchase_order.create'] });
			await click('#ins_order_v0');
			expect(stock.reorderToOrders).toHaveBeenCalledWith([{ variantId: 'v0', quantity: 4, supplierId: 's1' }]);
			expect(navigate).toHaveBeenCalledWith(['/purchase-orders', 'po1', 'edit']);
			// No supplier yet, and nothing suggested: one piece, the supplier picked on the order.
			await component.order(restockRow(3, { supplier: null, suggestQty: 0 }));
			expect(stock.reorderToOrders).toHaveBeenLastCalledWith([{ variantId: 'v3', quantity: 1 }]);
			// 460 m of fabric is 4,600 tenths on the order, as stock counts it.
			await component.order(restockRow(4, { supplier: null, soldBy: 'metre', suggestQty: 460 }));
			expect(stock.reorderToOrders).toHaveBeenLastCalledWith([{ variantId: 'v4', quantity: 4600 }]);
		});

		it('opens nothing when no draft comes back, and says so when the order fails', async () => {
			const { card: component, stock, navigate, notifier } = await card({ widget: 'E6' });
			stock.reorderToOrders.mockReturnValueOnce(of([]));
			await component.order(restockRow(0));
			expect(navigate).not.toHaveBeenCalled();
			stock.reorderToOrders.mockReturnValueOnce(throwError(() => new Error('stock locked')));
			await component.order(restockRow(0));
			expect(notifier.showError).toHaveBeenCalledWith('Could not order');
		});
	});

	describe('E2 sales over time', () => {
		it('reads the series with its own switches over the page’s filters', async () => {
			const {
				card: component,
				gateway,
				click,
			} = await card({
				widget: 'E2',
				params: { preset: 'last_30_days', compare: 'previous', measure: 'orders' },
			});
			expect(component.choices()).toEqual({ granularity: 'auto' });
			expect(component.query()).toEqual({
				preset: 'last_30_days',
				compare: 'previous',
				measure: 'sales',
				granularity: null,
			});
			expect(gateway.read).toHaveBeenCalledWith('series', component.query());
			expect(component.context().compareName).toBe('the period before');
			await click('#ins_e2_day');
			expect(component.choices()).toEqual({ granularity: 'day' });
			expect(gateway.read).toHaveBeenLastCalledWith('series', {
				preset: 'last_30_days',
				compare: 'previous',
				measure: 'sales',
				granularity: 'day',
			});
		});

		it('draws the picture and names the grey line after the compare range', async () => {
			const { card: component, echart } = await card({ widget: 'E2' });
			expect(component.context().compareName).toBe('last year');
			expect(component.option()).toEqual({
				series: [
					{
						type: 'line',
						name: 'last year',
						data: [
							['2026-11-01', 1500],
							['2026-11-02', 2500],
						],
					},
				],
			});
			expect(echart().setOption).toHaveBeenCalledWith(component.option(), { notMerge: false });
			expect(component.blank()).toBeNull();
			expect(component.subtitle()).toBeNull();
			expect(component.secondOption()).toBeNull();
		});

		it('shows the figures as a table, each in its own format, ready to export', async () => {
			const { card: component, el, click } = await card({ widget: 'E2', access: access() });
			await click('#ins_table_toggle');
			expect(component.showTable()).toBe(true);
			const cells = [...el.querySelectorAll('.ins-table-view tbody tr')].map((row) =>
				[...row.querySelectorAll('td')].map((cell) => cell.textContent?.trim()),
			);
			expect(cells).toEqual([
				['2026-11-01', inr(1500), '12.3%', count(1234)],
				['2026-11-02', inr(2500), '12.3%', '—'],
			]);
			expect(el.querySelector('app-export-menu')).not.toBeNull();
			expect(component.exportSource()).toEqual({
				fileName: expect.stringMatching(/^e2-\d{4}-\d{2}-\d{2}$/),
				title: 'Sales over time',
				header: ['ins_from_day', 'Sales', 'Share', 'Orders'],
				rows: component.table()?.rows,
				kinds: { 0: 'text', 1: 'money', 2: 'number', 3: 'number' },
				area: 'other',
			});
			await click('#ins_table_toggle');
			expect(el.querySelector('.ins-table-view')).toBeNull();
		});

		it('offers no export without the export permission', async () => {
			const { el, click } = await card({ widget: 'E2', access: access({ export: false }) });
			await click('#ins_table_toggle');
			expect(el.querySelector('.ins-table-view')).not.toBeNull();
			expect(el.querySelector('app-export-menu')).toBeNull();
		});

		it('says there is nothing to show for dates without sales', async () => {
			const { card: component, text } = await card({ widget: 'E2', answers: { series: { points: [] } } });
			expect(component.blank()).toBe('ins_nothing_to_show');
			expect(component.option()).toBeNull();
			expect(component.notes()).toEqual([]);
			expect(text('.ins-blank')).toBe('Nothing to show for these dates');
		});

		it('has nothing to draw, tabulate or export while the first answer is on its way', async () => {
			const { card: component } = await card({ widget: 'E2', answers: { series: () => NEVER } });
			expect(component.blank()).toBeNull();
			expect(component.option()).toBeNull();
			expect(component.table()).toBeNull();
			expect(component.exportSource()).toBeNull();
			expect(component.notes()).toEqual([]);
		});

		it('lists the timeline notes, and lets the writer take one off', async () => {
			const { card: component, el, click, gateway, notifier } = await card({ widget: 'E2' });
			expect(component.notes().map((note) => note.id)).toEqual(['n1', 'n2']);
			expect([...el.querySelectorAll('.ins-notes li b')].map((day) => day.textContent?.trim())).toEqual([
				'2 Nov',
				'1 Nov',
			]);
			expect(el.querySelector('#ins_note_delete_n2')).toBeNull();
			const reads = gateway.read.mock.calls.length;
			await click('#ins_note_delete_n1');
			expect(gateway.deleteNote).toHaveBeenCalledWith('n1');
			// The figures are read again with the note gone.
			expect(gateway.read.mock.calls.length).toBeGreaterThan(reads);
			gateway.deleteNote.mockReturnValueOnce(throwError(() => new Error('gone')));
			await click('#ins_note_delete_n1');
			expect(notifier.showError).toHaveBeenCalledWith('Could not save');
		});

		it('keeps the notes off the Overview', async () => {
			const { el } = await card({ widget: 'E2', compact: true });
			expect(el.querySelector('.ins-notes')).toBeNull();
			expect(el.querySelector('.ins-plain')).toBeNull();
		});

		it('adds a note on the day clicked after “Add a note”', async () => {
			const {
				card: component,
				el,
				text,
				click,
				echart,
				gateway,
				settle,
			} = await card({ widget: 'E2', access: access() });
			expect(component.canNote()).toBe(true);
			await click('#ins_add_note');
			expect(component.placing()).toBe(true);
			// While waiting for the day, a hint says what to do and who will see the note (ins-note).
			expect(text('#ins_add_note')).toBe('📌 ins_click_a_day');
			expect(text('#ins_note_hint')).toBe('ins_note_hint_lead ins_note_hint_rest cancel');
			echart().convertFromPixel.mockReturnValueOnce(new Date(2026, 10, 2).getTime());
			echart().zr['click']?.({ offsetX: 100, offsetY: 50 });
			await settle();
			expect(component.placing()).toBe(false);
			expect(el.querySelector('#ins_note_hint')).toBeNull();
			expect(component.noteDay()).toBe('2026-11-02');
			const box = el.querySelector('#ins_note_text') as HTMLInputElement;
			// The words box takes the cursor at once.
			expect(document.activeElement).toBe(box);
			box.value = '   ';
			await click('#ins_note_save');
			expect(gateway.addNote).not.toHaveBeenCalled();
			box.value = `  ${'Puja sale starts '.repeat(10)}`;
			await click('#ins_note_save');
			expect(gateway.addNote).toHaveBeenCalledWith({
				day: '2026-11-02',
				text: 'Puja sale starts '.repeat(10).trim().slice(0, 140),
			});
			expect(component.noteDay()).toBeNull();
			expect(el.querySelector('.ins-note-form')).toBeNull();
		});

		it('keeps the note open and says so when it cannot be saved, and closes it on Cancel', async () => {
			const {
				card: component,
				el,
				click,
				gateway,
				notifier,
				settle,
			} = await card({ widget: 'E2', access: access() });
			gateway.addNote.mockReturnValueOnce(throwError(() => new Error('down')));
			component.placeAt(new Date(2026, 10, 1).getTime());
			await settle();
			component.saveNote('Diwali');
			await settle();
			expect(notifier.showError).toHaveBeenCalledWith('Could not save');
			expect(component.noteDay()).toBe('2026-11-01');
			// A day the API refuses is said with its reason.
			const early = refusedDay('insightNote.day', '2026-11-01', 'before_books', { first: '2026-11-15' });
			gateway.addNote.mockReturnValueOnce(throwError(() => early));
			component.saveNote('Diwali');
			await settle();
			expect(notifier.showError).toHaveBeenLastCalledWith(expect.stringContaining('is before the books start'));
			const cancel = [...el.querySelectorAll('.ins-note-form button')].at(-1) as HTMLButtonElement;
			cancel.click();
			await settle();
			expect(component.noteDay()).toBeNull();
			await click('#ins_add_note');
			await click('#ins_add_note');
			expect(component.placing()).toBe(false);
			// Cancel in the hint bar stops picking a day.
			await click('#ins_add_note');
			await click('#ins_note_hint_cancel');
			expect(component.placing()).toBe(false);
			expect(el.querySelector('#ins_note_hint')).toBeNull();
		});

		it('offers notes only to someone who may add them', async () => {
			const { card: component, el } = await card({ widget: 'E2', access: access({ create: false }) });
			expect(component.canNote()).toBe(false);
			expect(el.querySelector('#ins_add_note')).toBeNull();
		});

		it('offers a zoomed range’s dates to the whole page', async () => {
			const { card: component, echart, click, state, settle } = await card({ widget: 'E2', state: true });
			const from = new Date(2026, 10, 3).getTime();
			const to = new Date(2026, 10, 9).getTime();
			echart().getOption.mockReturnValue({ dataZoom: [{ startValue: from, endValue: to }] });
			echart().handlers['datazoom']?.();
			await settle();
			expect(component.zoomed()).toEqual({ from: '2026-11-03', to: '2026-11-09' });
			await click('#ins_use_zoom');
			expect(state?.dates()).toMatchObject({ preset: 'custom', from: '2026-11-03', to: '2026-11-09' });
			expect(component.zoomed()).toBeNull();
			component.zoomTo({ start: to, end: from });
			expect(component.zoomed()).toBeNull();
		});

		it('lets go of a zoom on a board, which has no filter bar', async () => {
			const { card: component } = await card({ widget: 'E2', board: true });
			component.zoomTo({ start: new Date(2026, 10, 3).getTime(), end: new Date(2026, 10, 4).getTime() });
			component.useZoom();
			expect(component.zoomed()).toBeNull();
		});
	});

	describe('E5 sales by kind', () => {
		it('splits a kind into its types on a click, then filters the page to a type', async () => {
			const {
				card: component,
				echart,
				el,
				click,
				gateway,
				state,
				settle,
			} = await card({ widget: 'E5', state: true });
			expect(component.choices()).toEqual({});
			echart().handlers['click']?.({
				name: 'Saree',
				value: 6000,
				dataIndex: 0,
				seriesIndex: 0,
				data: { itemStyle: { color: '#2a78d6' } },
			});
			await settle();
			expect(component.drill()).toEqual({ key: 'saree', name: 'Saree', colour: '#2a78d6' });
			expect(component.replace()).toBe(false);
			expect(gateway.read).toHaveBeenLastCalledWith('breakdown', { dim: 'category', kind: 'saree' });
			expect(el.querySelector('#ins_back')).not.toBeNull();
			component.picked(pick({ dataIndex: 1 }));
			expect(state?.filters()).toEqual({ category: 'lehenga' });
			await click('#ins_back');
			expect(component.drill()).toBeNull();
		});

		it('does nothing for a click that is on no mark', async () => {
			const { card: component, state } = await card({ widget: 'E5', state: true });
			component.picked(pick({ dataIndex: 9 }));
			expect(component.drill()).toBeNull();
			expect(state?.filters()).toEqual({});
		});

		it('offers every line a kind can take in its right-click menu, titled with its figure', async () => {
			const {
				card: component,
				echart,
				keys,
				settle,
				el,
			} = await card({ widget: 'E5', state: true, access: access() });
			echart().handlers['contextmenu']?.({
				name: 'Saree',
				value: 6000,
				dataIndex: 0,
				event: { event: { clientX: 40, clientY: 60, preventDefault: () => undefined } },
			});
			await settle();
			expect(keys()).toEqual([
				'filter',
				'leave_out',
				'split',
				'compare',
				'shape_donut',
				'shape_bar',
				'table',
				'—',
				'board',
				'copy',
				'picture',
				'explain',
			]);
			const shapes = (component.menu()?.items ?? []).filter(
				(item) => item !== 'divider' && item.key.startsWith('shape_'),
			);
			expect(shapes.map((item) => item !== 'divider' && item.disabled)).toEqual([true, false]);
			expect(component.menu()).toMatchObject({
				kind: 'mark',
				title: `Saree · ${inrShort(6000)}`,
				x: 40,
				y: 60,
				target: { key: 'kind', value: 'saree', name: 'Saree' },
			});
			expect(el.querySelector('app-ins-menu #ins_menu_split')).not.toBeNull();
			(el.querySelector('.ins-ctx-cover') as HTMLElement).click();
			await settle();
			expect(component.menu()).toBeNull();
		});

		it('splits from the menu with the mark’s colour, and offers no split once split', async () => {
			const { card: component, keys, chooseFrom } = await card({ widget: 'E5', state: true });
			await chooseFrom(pick({ name: 'Saree', value: 6000, data: { itemStyle: { color: '#eb6834' } } }), 'split');
			expect(component.drill()).toEqual({ key: 'saree', name: 'Saree', colour: '#eb6834' });
			component.openMarkMenu(pick({ dataIndex: 0 }));
			expect(keys()).not.toContain('split');
			component.drill.set(null);
			await chooseFrom(pick({ dataIndex: 1 }), 'split');
			expect(component.drill()).toEqual({ key: 'lehenga', name: 'Lehenga', colour: null });
		});

		it('changes the chart type from either menu, replacing the picture', async () => {
			const { card: component, click, keys, echart, settle } = await card({ widget: 'E5', access: access() });
			component.showTable.set(true);
			await click('#ins_more');
			expect(keys()).toEqual(['board', 'shape_donut', 'shape_bar', 'picture']);
			await component.chose('shape_bar');
			await settle();
			expect(component.shape()).toBe('bar');
			expect(component.replace()).toBe(true);
			expect(component.showTable()).toBe(false);
			expect(echart().setOption).toHaveBeenLastCalledWith(
				{ series: [{ type: 'bar', name: '', data: expect.any(Array) }] },
				{ notMerge: true },
			);
			// The shape reaches the card's own params, so a shape that reads more (rings) asks for it.
			expect(component.query()).toMatchObject({ dim: 'kind', top: 20 });
			component.openMarkMenu(pick({ dataIndex: 0 }));
			const bar = component.menu()?.items.find((item) => item !== 'divider' && item.key === 'shape_bar');
			expect(bar).toMatchObject({ disabled: true });
		});

		it('explains a mark’s share of the whole', async () => {
			const { chooseFrom, notifier } = await card({ widget: 'E5' });
			await chooseFrom(pick({ name: 'Saree', value: 6000, dataIndex: 0 }), 'explain');
			expect(notifier.showSuccess).toHaveBeenCalledWith(`Saree: ${inrShort(6000)}, 60% of the total`);
		});
	});

	describe('E3 best sellers', () => {
		it('opens the product, filters to it, leaves it out, compares it and shows the table from the menu', async () => {
			const {
				card: component,
				keys,
				chooseFrom,
				navigate,
				state,
			} = await card({ widget: 'E3', state: true, answers: { breakdown: PRODUCTS } });
			const mark = pick({ name: 'p_1', value: [3, 5000] });
			component.openMarkMenu(mark);
			expect(keys()).toEqual([
				'open_product',
				'filter',
				'leave_out',
				'compare',
				'table',
				'—',
				'copy',
				'picture',
				'explain',
			]);
			expect(component.menu()?.title).toBe(`Red Katan Silk · ${inrShort(5000)}`);
			await chooseFrom(mark, 'open_product');
			expect(navigate).toHaveBeenCalledWith(['/product', 'edit', 'p_1']);
			await chooseFrom(mark, 'filter');
			expect(state?.filters()).toEqual({ product: 'p_1' });
			await chooseFrom(mark, 'leave_out');
			expect(state?.exclude()).toEqual(['product:p_1']);
			await chooseFrom(mark, 'compare');
			expect(navigate).toHaveBeenLastCalledWith(['/insights', 'builder'], {
				queryParams: { dim: 'month', split: 'product', measure: 'sales', type: 'line' },
			});
			await chooseFrom(mark, 'table');
			expect(component.showTable()).toBe(true);
			expect(component.menu()).toBeNull();
		});

		it('filters the page to the product picked by a click', async () => {
			const { card: component, state } = await card({
				widget: 'E3',
				state: true,
				answers: { breakdown: PRODUCTS },
			});
			component.picked(pick({ name: 'p_1' }));
			expect(state?.filters()).toEqual({ product: 'p_1' });
		});

		it('leaves the filter lines out without a filter bar, and a click then does nothing', async () => {
			const { card: component, keys } = await card({ widget: 'E3', answers: { breakdown: PRODUCTS } });
			expect(component.state).toBeNull();
			component.openMarkMenu(pick({ name: 'p_1' }));
			expect(keys()).toEqual(['open_product', 'compare', 'table', '—', 'copy', 'picture', 'explain']);
			component.picked(pick({ name: 'p_1' }));
			expect(component.drill()).toBeNull();
		});

		it('offers only the general lines on a mark that stands for nothing, titled with its own name', async () => {
			const { card: component, keys } = await card({ widget: 'E3', answers: { breakdown: PRODUCTS } });
			component.openMarkMenu(pick({ name: 'Other', value: 800 }));
			expect(keys()).toEqual(['table', '—', 'copy', 'picture', 'explain']);
			expect(component.menu()?.title).toBe('Other');
			component.openMarkMenu(pick({ name: 'Other', value: 'many' }));
			expect(component.menu()?.title).toBe('Other');
		});

		it('copies a mark’s figure in rupees, or its name, and still shows it when the clipboard refuses', async () => {
			const writeText = vi.fn(() => Promise.resolve());
			Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
			const { chooseFrom, notifier } = await card({ widget: 'E3', answers: { breakdown: PRODUCTS } });
			await chooseFrom(pick({ name: 'p_1', value: 5000 }), 'copy');
			expect(writeText).toHaveBeenLastCalledWith(inr(5000));
			expect(notifier.showSuccess).toHaveBeenLastCalledWith(`Copied ${inr(5000)}`);
			await chooseFrom(pick({ name: 'p_1', value: [1, 1234] }), 'copy');
			expect(writeText).toHaveBeenLastCalledWith(inr(1234));
			await chooseFrom(pick({ name: 'Other' }), 'copy');
			expect(writeText).toHaveBeenLastCalledWith('Other');
			writeText.mockImplementationOnce(() => Promise.reject(new Error('denied')));
			await chooseFrom(pick({ name: 'p_1', value: 900 }), 'copy');
			expect(notifier.showSuccess).toHaveBeenLastCalledWith(inr(900));
		});

		it('explains a mark’s figure where the answer has no total, or its name alone', async () => {
			const { chooseFrom, notifier } = await card({ widget: 'E3', answers: { breakdown: PRODUCTS } });
			await chooseFrom(pick({ name: 'p_1', value: 5000 }), 'explain');
			expect(notifier.showSuccess).toHaveBeenLastCalledWith(`Red Katan Silk: ${inrShort(5000)}`);
			await chooseFrom(pick({ name: 'Other', value: 'many' }), 'explain');
			expect(notifier.showSuccess).toHaveBeenLastCalledWith('Other: —');
		});
	});

	describe('Show these orders (X2)', () => {
		it('opens the orders list on the page dates and the product, for someone who may see orders', async () => {
			const range = { from: '2026-11-01', to: '2026-11-30' };
			const {
				card: component,
				keys,
				chooseFrom,
				navigate,
			} = await card({
				widget: 'E3',
				permissions: ['order.index'],
				answers: { breakdown: { ...PRODUCTS, range } },
			});
			component.openMarkMenu(pick({ name: 'p_1' }));
			expect(keys()).toEqual([
				'open_product',
				'show_orders',
				'compare',
				'table',
				'—',
				'copy',
				'picture',
				'explain',
			]);
			await chooseFrom(pick({ name: 'p_1' }), 'show_orders');
			expect(navigate).toHaveBeenLastCalledWith(['/order'], {
				queryParams: { from: '2026-11-01', to: '2026-11-30', productId: 'p_1', label: 'Red Katan Silk' },
			});
		});

		it('opens it on one State, and without dates when the answer carries none', async () => {
			const {
				card: component,
				chooseFrom,
				navigate,
			} = await card({
				widget: 'E9',
				permissions: ['order.index'],
			});
			component.openMarkMenu(pick({ name: 'saree' }));
			expect(component.menu()?.items).toContainEqual(expect.objectContaining({ key: 'show_orders' }));
			await chooseFrom(pick({ name: 'saree' }), 'show_orders');
			expect(navigate).toHaveBeenLastCalledWith(['/order'], { queryParams: { state: 'saree', label: 'Saree' } });
		});

		it('is not offered without the orders permission', async () => {
			const { card: component, keys } = await card({ widget: 'E3', answers: { breakdown: PRODUCTS } });
			component.openMarkMenu(pick({ name: 'p_1' }));
			expect(keys()).not.toContain('show_orders');
		});

		it('is not offered on a mark that is neither a product nor a State', async () => {
			const { card: component, keys } = await card({ widget: 'E5', permissions: ['order.index'] });
			component.openMarkMenu(pick({ dataIndex: 0 }));
			expect(keys()).not.toContain('show_orders');
		});

		it('opens it on a kind and the one month its band stands for (E15)', async () => {
			const {
				card: component,
				keys,
				chooseFrom,
				navigate,
			} = await card({
				widget: 'E15',
				permissions: ['order.index'],
				answers: { breakdown: { ...BREAKDOWN, range: { from: '2026-09-15', to: '2026-11-10' } } },
			});
			component.openMarkMenu(pick({ dataIndex: 0 }));
			expect(keys()).toContain('show_orders');
			await chooseFrom(pick({ dataIndex: 0 }), 'show_orders');
			expect(navigate).toHaveBeenLastCalledWith(['/order'], {
				queryParams: { from: '2026-10-01', to: '2026-10-31', kindId: 'saree', label: 'Saree' },
			});
		});
	});

	describe('a card whose answer failed to load', () => {
		it('has no mark to point at, so a click or right-click stands for nothing', async () => {
			const {
				card: component,
				keys,
				state,
			} = await card({
				widget: 'E3',
				state: true,
				answers: { breakdown: () => throwError(() => new HttpErrorResponse({ status: 500 })) },
			});
			component.picked(pick({ name: 'p_1' }));
			expect(state?.filters()).toEqual({});
			component.openMarkMenu(pick({ name: 'p_1' }));
			expect(keys()).toEqual(['table', '—', 'copy', 'picture', 'explain']);
		});
	});

	describe('E3 Share % words and a click on a type', () => {
		it('takes the plain-words lines of the view on show', async () => {
			const { card: component } = await card({ widget: 'E3', answers: { breakdown: PRODUCTS } });
			expect(component.plain('tells')).toBe('ins_e3_tells');
			component.setLocal('unit', 'share');
			expect(component.plain('do')).toBe('ins_e3_do_share');
		});

		it('keeps one pair of lines for every view of Kinds, month by month', async () => {
			const { card: component } = await card({ widget: 'E15' });
			component.setLocal('unit', 'share');
			expect(component.plain('tells')).toBe('ins_e15_tells');
			expect(component.plain('do')).toBe('ins_e15_do');
		});

		it('filters the page, and does not split, on a click that stands for a type', async () => {
			const { card: component, state } = await card({ widget: 'E5', state: true });
			component.picked(pick({ dataIndex: 1 }));
			expect(component.drill()).toBeNull();
			expect(state?.filters()).toEqual({ category: 'lehenga' });
		});
	});

	describe('E3 race (X8)', () => {
		const MONTHS = ['2026-09', '2026-10', '2026-11'].flatMap((month, index) => [
			{
				key: 'p_1',
				label: 'Red Katan Silk',
				splitKey: month,
				splitLabel: month,
				value: 100 * (index + 1),
				kindKey: 'k1',
				kindLabel: 'Banarasi',
			},
			{
				key: 'p_2',
				label: 'Blue Tant',
				splitKey: month,
				splitLabel: month,
				value: 300 - 100 * index,
				kindKey: 'k2',
				kindLabel: 'Tant',
			},
		]);

		async function race() {
			vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
			const made = await card({ widget: 'E3', answers: { breakdown: PRODUCTS } });
			made.gateway.read.mockImplementation((_path: string, params?: InsightParams) =>
				params?.['split'] === 'month' ? of({ rows: MONTHS, total: 0 }) : of(PRODUCTS),
			);
			return made;
		}
		afterEach(() => vi.useRealTimers());

		it('plays month by month, can pause and resume, stops on the last month and restarts from the first', async () => {
			const { card: component, click, settle, echart, el, gateway } = await race();
			component.setLocal('unit', 'pieces');
			await click('#ins_race_play');
			expect(component.raceAt()).toBe(0);
			expect(component.racePlaying()).toBe(true);
			expect(component.replace()).toBe(true);
			expect(el.querySelector('#ins_race_pause')).not.toBeNull();
			expect(gateway.read).toHaveBeenCalledWith(
				'breakdown',
				expect.objectContaining({
					dim: 'product',
					split: 'month',
					measure: 'pieces',
					top: 10,
					perSplit: true,
					withKind: true,
				}),
			);
			expect((echart().setOption.mock.calls.at(-1)?.[0] as { series: Array<{ id: string }> }).series[0]?.id).toBe(
				'race',
			);
			vi.advanceTimersByTime(1000);
			await settle();
			expect(component.raceAt()).toBe(1);
			expect(component.replace()).toBe(false);
			await click('#ins_race_pause');
			expect(component.racePlaying()).toBe(false);
			vi.advanceTimersByTime(5000);
			expect(component.raceAt()).toBe(1);
			await click('#ins_race_play');
			vi.advanceTimersByTime(1000);
			await settle();
			expect(component.raceAt()).toBe(2);
			expect(component.racePlaying()).toBe(false);
			await click('#ins_race_play');
			expect(component.raceAt()).toBe(0);
			expect(component.racePlaying()).toBe(true);
		});

		it('waits while the months load, and goes back to the ordinary chart on Back to the chart', async () => {
			const { card: component, click, settle, el } = await race();
			component.playRace();
			vi.advanceTimersByTime(3000);
			expect(component.raceAt()).toBe(0);
			expect(component.race()).toBeNull();
			await settle();
			await click('#ins_race_stop');
			expect(component.raceAt()).toBeNull();
			expect(component.racePlaying()).toBe(false);
			expect(component.replace()).toBe(true);
			expect(el.querySelector('#ins_race_stop')).toBeNull();
		});

		it('stops its clock when the card goes', async () => {
			const { card: component, click, fixture } = await race();
			await click('#ins_race_play');
			fixture.destroy();
			vi.advanceTimersByTime(5000);
			expect(component.raceAt()).toBe(0);
		});

		it('says in one line what Play does, beside the button', async () => {
			const { text } = await card({ widget: 'E3' });
			expect(text('#ins_race_hint')).toBe('ins_race_hint');
		});

		it('has no Play button on a card that does not ask for a race', async () => {
			const plain = await card({ widget: 'E5' });
			expect(plain.el.querySelector('#ins_race_play')).toBeNull();
		});
	});

	describe('menus and boards', () => {
		it('offers Add to a board in the ⋯ menu, under the button', async () => {
			const {
				card: component,
				click,
				keys,
				el,
			} = await card({ widget: 'E3', access: access(), answers: { breakdown: PRODUCTS } });
			const more = el.querySelector('#ins_more') as HTMLElement;
			vi.spyOn(more, 'getBoundingClientRect').mockReturnValue({ right: 600, bottom: 120 } as DOMRect);
			await click('#ins_more');
			expect(keys()).toEqual(['board', 'picture']);
			expect(component.menu()).toMatchObject({ kind: 'card', x: 370, y: 124, title: '', target: null });
		});

		it('offers only the picture in the ⋯ menu to someone who cannot make boards', async () => {
			const { click, keys } = await card({ widget: 'E3', answers: { breakdown: PRODUCTS } });
			await click('#ins_more');
			expect(keys()).toEqual(['picture']);
		});

		it('offers Remove, and not Add to a board, on a board', async () => {
			const {
				card: component,
				click,
				keys,
				removed,
				settle,
			} = await card({ widget: 'E5', board: true, access: access() });
			await click('#ins_more');
			expect(keys()).toEqual(['remove', 'shape_donut', 'shape_bar', 'picture']);
			await component.chose('remove');
			await settle();
			expect(removed()).toBe(1);
			component.openMarkMenu(pick({ dataIndex: 0 }));
			expect(keys()).not.toContain('board');
		});

		it('adds the card to one of this person’s own boards', async () => {
			const {
				card: component,
				click,
				keys,
				gateway,
				notifier,
				settle,
			} = await card({ widget: 'E5', access: access() });
			await click('#ins_more');
			await component.chose('board');
			await settle();
			expect(keys()).toEqual(['b1', '—', 'new']);
			expect(component.menu()).toMatchObject({ kind: 'boards', title: 'Add to a board' });
			expect(component.menu()?.items[0]).toMatchObject({ text: 'Puja', label: 'ins_board' });
			await component.chose('b1');
			expect(gateway.saveBoard).toHaveBeenCalledWith('b1', {
				name: 'Puja',
				cards: [
					BOARD.cards[0],
					{ id: expect.stringMatching(/^card-/), widget: 'E5', chartId: null, size: 'm' },
				],
				dates: 'page',
				openTo: 'me',
				roleIds: [],
				home: false,
				revision: 3,
			});
			expect(notifier.showSuccess).toHaveBeenCalledWith('Added to Puja');
			expect(component.menu()).toBeNull();
		});

		it('adds the card to a new board', async () => {
			const { card: component, gateway, notifier, chooseFrom } = await card({ widget: 'E5', access: access() });
			await chooseFrom(pick({ dataIndex: 0 }), 'board');
			await component.chose('new');
			expect(gateway.saveBoard).toHaveBeenCalledWith(null, {
				name: 'My board',
				cards: [{ id: expect.stringMatching(/^card-/), widget: 'E5', chartId: null, size: 'm' }],
				dates: 'page',
				openTo: 'me',
				roleIds: [],
				home: false,
			});
			expect(notifier.showSuccess).toHaveBeenCalledWith('Added to My board');
		});

		it('makes a new board when the boards it was offered are no longer known', async () => {
			const { card: component, gateway } = await card({ widget: 'E5', access: access() });
			component.menu.set({ ...pick(), kind: 'boards', title: '', items: [], target: null });
			await component.chose('b1');
			expect(gateway.saveBoard).toHaveBeenCalledWith(null, expect.objectContaining({ name: 'My board' }));
		});

		it('says so when the board cannot be saved, or the boards cannot be read', async () => {
			const {
				card: component,
				gateway,
				notifier,
				chooseFrom,
				client,
			} = await card({ widget: 'E5', access: access() });
			await chooseFrom(pick({ dataIndex: 0 }), 'board');
			gateway.saveBoard.mockReturnValueOnce(throwError(() => new Error('conflict')));
			await component.chose('b1');
			expect(notifier.showError).toHaveBeenCalledWith('Could not save');
			client.removeQueries({ queryKey: INSIGHT_KEYS.boards });
			gateway.boards.mockReturnValueOnce(throwError(() => new Error('down')));
			await chooseFrom(pick({ dataIndex: 0 }), 'board');
			expect(notifier.showError).toHaveBeenCalledWith('Could not load');
			expect(component.menu()).toBeNull();
		});

		it('downloads the picture as a PNG on the card’s background', async () => {
			const links: Array<{ href: string; download: string }> = [];
			vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
				links.push({ href: this.href, download: this.download });
			});
			const { card: component, click, echart } = await card({ widget: 'E2' });
			await click('#ins_more');
			await component.chose('picture');
			expect(echart().getDataURL).toHaveBeenCalledWith({
				pixelRatio: 2,
				backgroundColor: TestBed.inject(ChartTokensStore).tokens().surface,
			});
			expect(links).toEqual([
				{
					href: 'data:image/png;base64,cGljdHVyZQ==',
					download: expect.stringMatching(/^e2-\d{4}-\d{2}-\d{2}\.png$/),
				},
			]);
		});

		it('names the picture and the table’s file by the day in India', async () => {
			const names: string[] = [];
			vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
				names.push(this.download);
			});
			const { card: component, click } = await card({ widget: 'E2', access: access() });
			// 01:30 on 1 April, still 31 March in UTC.
			vi.useFakeTimers({ now: new Date('2027-03-31T20:00:00.000Z'), toFake: ['Date'] });
			component.download();
			vi.useRealTimers();
			await click('#ins_table_toggle');
			vi.useFakeTimers({ now: new Date('2027-03-31T20:00:00.000Z'), toFake: ['Date'] });
			expect([...names, component.exportSource()?.fileName]).toEqual(['e2-2027-04-01.png', 'e2-2027-04-01']);
			vi.useRealTimers();
		});

		it('downloads nothing while the table shows, or before a picture is drawn', async () => {
			const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
			const table = await card({ widget: 'E2' });
			await table.click('#ins_table_toggle');
			expect(table.card.chart()).toBeUndefined();
			table.card.download();
			TestBed.resetTestingModule();
			const plain = await card({ widget: 'D16' });
			expect(plain.card.chart()).toBeDefined();
			plain.card.download();
			expect(click).not.toHaveBeenCalled();
		});
	});

	describe('problems and blanks', () => {
		it('says the figures are not allowed, without a retry', async () => {
			const {
				card: component,
				text,
				el,
			} = await card({
				widget: 'E2',
				answers: { series: () => throwError(() => new HttpErrorResponse({ status: 403 })) },
			});
			expect(component.problem()).toBe('ins_not_allowed');
			expect(text('.ins-blank')).toBe('Not allowed');
			expect(el.querySelector('.ins-blank button')).toBeNull();
		});

		it('says the figures could not be read, with a retry', async () => {
			let calls = 0;
			const {
				card: component,
				el,
				gateway,
				settle,
			} = await card({
				widget: 'E2',
				answers: {
					series: () => (calls++ ? of(SERIES) : throwError(() => new HttpErrorResponse({ status: 500 }))),
				},
			});
			expect(component.problem()).toBe('ins_load_failed');
			(el.querySelector('.ins-blank button') as HTMLButtonElement).click();
			await settle();
			expect(gateway.read).toHaveBeenCalledTimes(2);
			expect(component.problem()).toBeNull();
		});

		it('asks for the colour setting before drawing colours', async () => {
			const unset = await card({ widget: 'E13', access: access() });
			expect(unset.card.blank()).toBe('ins_needs_colour_setting');
			expect(unset.card.option()).toBeNull();
			expect(unset.text('.ins-blank')).toBe('Name the colour attribute first');
			expect(unset.text('.ins-badge')).toBe('ins_ready_setting');
			expect(unset.el.querySelector('.ins-plain-note')).not.toBeNull();
			TestBed.resetTestingModule();
			const none = await card({ widget: 'E13' });
			expect(none.card.context().settings).toBeNull();
			expect(none.card.blank()).toBe('ins_needs_colour_setting');
			TestBed.resetTestingModule();
			const set = await card({ widget: 'E13', access: access({}, 'colour') });
			expect(set.card.blank()).toBeNull();
			expect(set.card.option()).not.toBeNull();
		});

		it('says beside the title when a filter does not narrow the card', async () => {
			const lines = (el: HTMLElement) =>
				[...el.querySelectorAll('.ins-card-head .ins-mini')].map((line) => line.textContent.trim());
			const plain = await card({ widget: 'D16', params: { preset: 'last_30_days', exclude: [] } });
			expect(plain.card.filterNote()).toBeNull();
			TestBed.resetTestingModule();
			const whole = await card({ widget: 'D16', params: { state: 'IN-WB', exclude: [] } });
			expect(lines(whole.el)).toEqual(['Red Katan Silk', 'ins_whole_shop']);
			TestBed.resetTestingModule();
			const without = await card({ widget: 'D16', params: { exclude: ['kind:banarasi'] } });
			expect(without.card.filterNote()).toBe('ins_whole_shop');
			TestBed.resetTestingModule();
			const follows = await card({ widget: 'E3', params: { state: 'IN-WB' } });
			expect(follows.card.filterNote()).toBeNull();
		});

		it('names the saree a one-saree chart follows beside the title', async () => {
			const named = await card({ widget: 'D16' });
			expect(named.card.subtitle()).toBe('Red Katan Silk');
			expect(named.text('.ins-mini')).toBe('Red Katan Silk');
			expect(named.card.option()).toBeNull();
			expect(named.card.blank()).toBeNull();
			expect(named.el.querySelector('.ins-how')).not.toBeNull();
			TestBed.resetTestingModule();
			const none = await card({ widget: 'D16', answers: { 'stock/sell-through': { variant: null } } });
			expect(none.card.subtitle()).toBeNull();
			TestBed.resetTestingModule();
			const waiting = await card({ widget: 'D16', answers: { 'stock/sell-through': () => NEVER } });
			expect(waiting.card.subtitle()).toBeNull();
		});

		it('draws a picture that reads nothing from the API at once', async () => {
			const { card: component, gateway } = await card({ widget: 'D33' });
			expect(gateway.read).not.toHaveBeenCalled();
			expect(component.option()).toEqual({ series: [{ type: 'funnel', data: [5, 4, 3] }] });
			expect(component.table()?.rows).toEqual([['Visit'], ['Cart']]);
			expect(component.blank()).toBeNull();
		});
	});

	describe('E9 map with countries abroad', () => {
		it('draws the countries beside the map, with their own choices', async () => {
			const { card: component, gateway, el } = await card({ widget: 'E9', params: { preset: 'this_month' } });
			expect(gateway.read).toHaveBeenCalledWith('customers/abroad', { preset: 'this_month', top: 10 });
			expect(component.secondOption()).toEqual({ series: [{ type: 'bar', data: [900] }] });
			expect(el.querySelectorAll('app-ins-chart')).toHaveLength(2);
			expect(el.querySelector('.ins-second')).not.toBeNull();
		});

		it('shows the map alone on the Overview', async () => {
			const { card: component, gateway, el } = await card({ widget: 'E9', compact: true });
			expect(gateway.read).not.toHaveBeenCalledWith('customers/abroad', expect.anything());
			expect(component.secondOption()).toBeNull();
			expect(el.querySelectorAll('app-ins-chart')).toHaveLength(1);
		});

		it('leaves the map alone when a click on it stands for nothing', async () => {
			const { card: component, keys } = await card({ widget: 'E9', state: true });
			component.picked(pick({ name: 'WB' }));
			expect(component.state?.filters()).toEqual({});
			component.openMarkMenu(pick({ name: 'WB', value: 6000 }));
			expect(keys()).toEqual(['table', '—', 'copy', 'picture', 'explain']);
		});
	});

	describe('the rest of the card', () => {
		it('goes full screen and back', async () => {
			const { card: component, click, el } = await card({ widget: 'E2' });
			await click('#ins_full');
			expect(component.full()).toBe(true);
			expect(el.querySelector('.ins-card-full')).not.toBeNull();
			await click('#ins_full');
			expect(component.full()).toBe(false);
		});

		it('writes each table cell in its column’s format', async () => {
			const { card: component } = await card({ widget: 'D33' });
			expect(component.cell(null, 'money')).toBe('—');
			expect(component.cell('Saree', 'money')).toBe('Saree');
			expect(component.cell(1234.5, 'money')).toBe(inr(1234.5));
			expect(component.cell(12.345, 'percent')).toBe('12.3%');
			expect(component.cell(12345, 'number')).toBe(count(12345));
			expect(component.cell(7, 'text')).toBe('7');
		});

		it('formats figures for the tiles and labels', async () => {
			const { card: component } = await card({ widget: 'D33' });
			expect(component.money(1500)).toBe(inr(1500));
			expect(component.short(150_000)).toBe(inrShort(150_000));
			expect(component.whole(1500)).toBe(count(1500));
			expect(component.day('2026-11-05')).toBe('5 Nov');
			expect(component.name({ en: 'Saree' })).toBe('Saree');
		});

		it('keeps the tiles, the list and the notes to the cards that have them', async () => {
			const { card: component } = await card({ widget: 'E5', access: access() });
			expect(component.tiles()).toEqual([]);
			expect(component.restock()).toEqual([]);
			expect(component.notes()).toEqual([]);
			expect(component.canNote()).toBe(false);
			expect(component.key()).toBe('e5');
		});

		it('keeps the card’s frame size for the pictures', async () => {
			const { card: component } = await card({ widget: 'D33' });
			expect(component.context().narrow).toBe(false);
			component.size.set([390, 260]);
			expect(component.context()).toMatchObject({ narrow: true, size: [390, 260] });
			expect(component.view()).toEqual({
				width: (document.defaultView as Window).innerWidth,
				height: (document.defaultView as Window).innerHeight,
			});
		});
	});
});

describe('the card’s plain line and the sale event list (brief "Dropdowns, alerts and screen polish")', () => {
	it('puts what the report shows under its title, on a tab and on a board alike', async () => {
		const { text, el } = await card({ widget: 'E2' });
		expect(text('#ins_e2 .ins-what')).toBe('ins_e2_what');
		expect(el.querySelector('#ins_e2')?.classList.contains('card-hover')).toBe(true);
		TestBed.resetTestingModule();
		const board = await card({ widget: 'E2', board: true });
		expect(board.text('#ins_e2 .ins-what')).toBe('ins_e2_what');
		expect(board.el.querySelector('#ins_race_hint')).toBeNull();
	});

	it('offers the sale events as the theme dropdown and reads another only when a new one is picked', async () => {
		const { card: component, el, gateway, settle } = await card({ widget: 'D6' });
		expect(el.querySelector('select2#ins_d6_event')).not.toBeNull();
		expect(component.eventOptions().map((option) => ({ ...option, id: undefined }))).toEqual([
			{ value: 'evt_puja', label: 'Puja sale', id: undefined },
			{ value: 'evt_eid', label: 'Eid sale', id: undefined },
		]);
		expect(component.eventChosen()).toBe('evt_puja');
		component.pickEvent('evt_puja');
		component.pickEvent(['evt_eid']);
		expect(component.local()['event']).toBeUndefined();
		component.pickEvent('evt_eid');
		await settle();
		expect(component.local()['event']).toBe('evt_eid');
		expect(gateway.read).toHaveBeenLastCalledWith('sales/events', expect.objectContaining({ event: 'evt_eid' }));
	});

	it('has no sale events on another card, and none chosen before the answer comes', async () => {
		const other = await card({ widget: 'E2' });
		expect(other.card.eventOptions()).toEqual([]);
		expect(other.card.eventChosen()).toBeNull();
		TestBed.resetTestingModule();
		const waiting = await card({ widget: 'D6', answers: { 'sales/events': () => NEVER } });
		expect(waiting.card.eventOptions()).toEqual([]);
		expect(waiting.card.eventChosen()).toBeNull();
		TestBed.resetTestingModule();
		const empty = await card({ widget: 'D6', answers: { 'sales/events': { selected: null } } });
		expect(empty.card.eventOptions()).toEqual([]);
		expect(empty.card.eventChosen()).toBeNull();
	});
});

describe('the country of Returns and undelivered (brief "Dropdowns, alerts and screen polish", ins-d30)', () => {
	const READ = 'orders/returns-by-state';

	it('lists the company’s own country first and chosen, then the others with their orders', async () => {
		const { card: component, text } = await card({ widget: 'D30' });
		expect(text('#ins_d30_country_label')).toBe('ins_dim_country');
		expect(component.countryOptions()).toMatchObject([
			{ value: 'IN', label: 'India', data: { note: 'ins_d30_own_country' } },
			{ value: 'GB', label: 'United Kingdom', data: { note: 'cno_orders_other' } },
			{ value: 'BD', label: 'Bangladesh', data: { note: 'cno_orders_other' } },
		]);
		// The closed box names the country alone; the list says which is the company's and how many orders the others have.
		expect(text('#ins_d30_country .select2-selection__rendered')).toBe('India');
		const rows = [...document.querySelectorAll('#ins_d30_country .select2-results__option')];
		expect(rows.map((row) => row.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
			'India · ins_d30_own_country',
			'United Kingdom · cno_orders_other',
			'Bangladesh · cno_orders_other',
		]);
		// A row is a flex box: name and note are one run of words in it, and the note is never broken.
		for (const row of rows) expect(row.querySelector('span > small')?.className).toContain('text-nowrap');
	});

	it('reads another country only when a new one is picked, until the filter bar names one', async () => {
		const { card: component, fixture, gateway, settle } = await card({ widget: 'D30' });
		component.pickCountry('IN');
		component.pickCountry(['GB']);
		expect(component.countryPicked()).toBeNull();
		component.pickCountry('GB');
		// Chosen at once, while the States are still being read.
		expect(component.countryChosen()).toBe('GB');
		await settle();
		expect(gateway.read).toHaveBeenLastCalledWith(READ, expect.objectContaining({ country: 'GB' }));
		// Other dates keep the pick; the filter bar naming a country takes its place.
		fixture.componentRef.setInput('params', { preset: 'last_month' });
		await settle();
		expect(gateway.read).toHaveBeenLastCalledWith(READ, { preset: 'last_month', country: 'GB' });
		fixture.componentRef.setInput('params', { country: 'BD' });
		await settle();
		expect(gateway.read).toHaveBeenLastCalledWith(READ, { country: 'BD' });
	});

	it('has no countries on another card, and none chosen before the answer comes', async () => {
		const other = await card({ widget: 'D6' });
		expect(other.card.countryOptions()).toEqual([]);
		expect(other.el.querySelector('#ins_d30_country')).toBeNull();
		TestBed.resetTestingModule();
		const waiting = await card({ widget: 'D30', answers: { [READ]: () => NEVER } });
		expect([waiting.card.countryOptions(), waiting.card.countryChosen()]).toEqual([[], null]);
	});
});
