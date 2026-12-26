import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { BehaviorSubject, type Observable, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { REPORT_KEYS, ReportsGateway } from '@core/accounts/reports.gateway';
import { shippedWords } from '@core/accounts/shipped-words.testing';
import { AdminRolesGateway } from '@core/admin-roles/admin-roles.gateway';
import { BUILDER_SOURCES, SOURCE_MEASURES } from '@core/insights/insights-constants';
import { DEFAULT_DATES_KEY } from '@core/insights/insights-state';
import { INSIGHT_KEYS, type InsightParams, InsightsGateway } from '@core/insights/insights.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { InsBuilderPage, NOTHING } from './builder-page';
import { InsSavedChart } from './saved-chart';

import type { InsightChartSpec } from '@saha-textile/contracts';

/** Insights › New chart (brief B1): the address, the choices, the ★, saving and putting it on a board. */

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
const access = (cost: boolean) => ({
	tabs: ['overview'],
	cost,
	accounts: false,
	create: true,
	export: true,
	manage: false,
	attributes: [],
	settings,
});

const savedSpec = (over: Partial<InsightChartSpec> = {}): InsightChartSpec => ({
	measure: 'orders',
	second: 'sales',
	dim: 'kind',
	split: 'channel',
	type: 'grouped',
	preset: 'this_month',
	from: null,
	to: null,
	compare: 'previous',
	filters: { state: 'WB', exclude: ['kind:k9'] },
	top: 8,
	...over,
});
const savedChart = (id: string, spec: InsightChartSpec) => ({
	id,
	name: `Chart ${id}`,
	spec,
	openTo: 'roles',
	roleIds: ['r1'],
	ownerId: 'u1',
	ownerName: 'Asha',
	mine: true,
	revision: 4,
	createdAt: '',
	updatedAt: '',
});
const withoutExclude: InsightChartSpec['filters'] = { state: 'WB' };
const charts = {
	items: [
		savedChart('ch0', savedSpec({ measure: 'pieces' })),
		savedChart('ch1', savedSpec()),
		savedChart('ch2', { ...savedSpec({ filters: withoutExclude }), second: undefined }),
	],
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
			name: 'Shared',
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

const breakdown = {
	range: { from: '2026-11-01', to: '2026-11-30' },
	compareRange: null,
	refreshedAt: null,
	measure: 'sales',
	dim: 'month',
	split: null,
	rows: [
		{ key: '2026-10', label: '2026-10', splitKey: null, splitLabel: null, value: 120, compareValue: null },
		{ key: '2026-11', label: '2026-11', splitKey: null, splitLabel: null, value: 180, compareValue: null },
	],
	total: 300,
};

interface Options {
	query?: Record<string, string>;
	preview?: boolean;
	cost?: boolean;
	saveChart?: (id: string | null, body: Record<string, unknown>) => Observable<unknown>;
	boards?: () => Observable<unknown>;
	saveBoard?: (id: string | null, body: Record<string, unknown>) => Observable<unknown>;
	/** B3: whether the person may see Accounts, and how saving a report answers. */
	accounts?: boolean;
	permissions?: string[];
	createReport?: (body: Record<string, unknown>) => Observable<unknown>;
}

function setup(options: Options = {}) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const gateway = {
		access: vi.fn(() => of({ ...access(options.cost ?? false), accounts: options.accounts ?? false })),
		charts: vi.fn(() => of(charts)),
		read: vi.fn((_path: string, _params: InsightParams) => of(breakdown)),
		saveChart: vi.fn(
			options.saveChart ??
				((id: string | null, body: Record<string, unknown>) =>
					of({ id: id ?? 'ch9', name: body['name'], revision: 1 })),
		),
		boards: vi.fn(options.boards ?? (() => of(boards))),
		saveBoard: vi.fn(
			options.saveBoard ??
				((id: string | null, body: Record<string, unknown>) => of({ id: id ?? 'b9', name: body['name'] })),
		),
	};
	const roles = { list: vi.fn(() => of({ items: [{ id: 'r1', key: 'manager', label: 'Store manager' }] })) };
	const reports = {
		create: vi.fn(
			options.createReport ?? ((body: Record<string, unknown>) => of({ id: 'rpt_9', name: body['name'] })),
		),
	};
	/** The active language's words, as Transloco hands them over once loaded. */
	const words = new BehaviorSubject<Record<string, string>>({});
	const transloco = {
		translate: vi.fn((key: string, params?: Record<string, unknown>) =>
			params ? `${key} ${JSON.stringify(params)}` : key,
		),
		langChanges$: new BehaviorSubject('en'),
		getActiveLang: () => 'en',
		selectTranslation: () => words,
	};
	const route = { snapshot: { queryParamMap: convertToParamMap(options.query ?? {}) } };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideRouter([]),
			provideTanStackQuery(client),
			{ provide: ActivatedRoute, useValue: route },
			{ provide: InsightsGateway, useValue: gateway },
			{ provide: AdminRolesGateway, useValue: roles },
			{ provide: ReportsGateway, useValue: reports },
			{ provide: AuthStore, useValue: { permissions: signal(options.permissions ?? ['order.index']) } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: TranslocoService, useValue: transloco },
		],
	});
	TestBed.overrideComponent(InsSavedChart, { set: { imports: [], template: '' } });
	TestBed.overrideComponent(InsBuilderPage, {
		set: options.preview
			? { imports: [InsSavedChart], template: '<app-ins-saved-chart [spec]="spec()" />' }
			: { imports: [], template: '' },
	});
	const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
	const fixture = TestBed.createComponent(InsBuilderPage);
	fixture.detectChanges();
	const invalidate = vi.spyOn(client, 'invalidateQueries');
	return {
		fixture,
		page: fixture.componentInstance,
		gateway,
		roles,
		reports,
		notifier,
		navigate,
		client,
		invalidate,
		transloco,
		words,
	};
}

const at = (box: Partial<DOMRect>) =>
	({ currentTarget: { getBoundingClientRect: () => box } }) as unknown as MouseEvent;

describe('chart builder', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		localStorage.removeItem(DEFAULT_DATES_KEY);
	});

	it('builds the dropdowns again once the words arrive, so a page opened from its address never shows keys', () => {
		const { page, transloco, words } = setup();
		expect(page.splitOptions()[0]).toEqual({ value: NOTHING, label: 'ins_nothing' });
		transloco.translate.mockImplementation((key: string) => `words:${key}`);
		// Nothing has arrived yet: the lists stay as they were drawn.
		expect(page.splitOptions()[0]?.label).toBe('ins_nothing');
		words.next({ ins_nothing: 'Nothing' });
		expect(page.splitOptions()[0]).toEqual({ value: NOTHING, label: 'words:ins_nothing' });
		expect(page.splitOptions().slice(1)).toEqual(
			page.splits().map((dim) => ({ value: dim, label: `words:ins_dim_${dim}` })),
		);
		expect(page.secondOptions()[0]).toEqual({ value: NOTHING, label: 'words:ins_nothing' });
	});

	it('lists the sources, and the numbers each holds', () => {
		expect(BUILDER_SOURCES).toContain('returns');
		expect(SOURCE_MEASURES['orders']).toEqual(['orders', 'aov']);
		expect(SOURCE_MEASURES['stock']).toEqual(['stockPieces', 'stockValue']);
	});

	it('starts from the address: number, its source, grouping, split, type and the chart being edited', () => {
		const { page } = setup({
			query: { measure: 'aov', dim: 'kind', split: 'channel', type: 'bar', chart: 'gone' },
		});
		expect(page.measure()).toBe('aov');
		expect(page.source()).toBe('orders');
		expect(page.dim()).toBe('kind');
		expect(page.split()).toBe('channel');
		expect(page.type()).toBe('bar');
		expect(page.typeChosen()).toBe(true);
		expect(page.chartId()).toBe('gone');

		const customers = setup({ query: { measure: 'newCustomers', split: 'category' } }).page;
		expect(customers.source()).toBe('customers');
		expect(customers.dim()).toBe('month');
		expect(customers.split()).toBe('category');
	});

	it('ignores what the address gets wrong, and a split equal to the grouping', () => {
		const { page } = setup({ query: { measure: 'profit', dim: 'planet', split: 'planet', type: 'radar' } });
		expect(page.measure()).toBe('sales');
		expect(page.source()).toBe('sales');
		expect(page.dim()).toBe('month');
		expect(page.split()).toBeNull();
		expect(page.type()).toBe('area');
		expect(page.typeChosen()).toBe(false);
		expect(page.chartId()).toBeNull();

		const same = setup({ query: { dim: 'kind', split: 'kind' } }).page;
		expect(same.dim()).toBe('kind');
		expect(same.split()).toBeNull();

		const plain = setup().page;
		expect(plain.split()).toBeNull();
		expect(plain.typeChosen()).toBe(false);
	});

	it('fills the builder from a saved chart once it has loaded, and keeps the address when the chart is gone', async () => {
		const { page, gateway } = setup({ query: { chart: 'ch1' } });
		await vi.waitFor(() => expect(page.name()).toBe('Chart ch1'));
		expect(gateway.charts).toHaveBeenCalled();
		expect(page.openTo()).toBe('roles');
		expect(page.roleIds()).toEqual(['r1']);
		expect(page.revision()).toBe(4);
		expect(page.measure()).toBe('orders');
		expect(page.second()).toBe('sales');
		expect(page.dim()).toBe('kind');
		expect(page.split()).toBe('channel');
		expect(page.type()).toBe('grouped');
		expect(page.typeChosen()).toBe(true);
		expect(page.top()).toBe(8);
		expect(page.state.dates()).toMatchObject({ preset: 'this_month', compare: 'previous' });
		expect(page.state.filters()).toEqual({ state: 'WB' });
		expect(page.state.exclude()).toEqual(['kind:k9']);

		const bare = setup({ query: { chart: 'ch2' } }).page;
		await vi.waitFor(() => expect(bare.name()).toBe('Chart ch2'));
		expect(bare.second()).toBeNull();
		expect(bare.state.exclude()).toEqual([]);

		const gone = setup({ query: { chart: 'missing' } });
		await vi.waitFor(() => expect(gone.page.saved.data()).toBeDefined());
		expect(gone.page.name()).toBe('');

		const fresh = setup();
		expect(fresh.gateway.charts).not.toHaveBeenCalled();
	});

	it('offers each source’s numbers, cost figures only with stock cost, and switches the number only when it must', async () => {
		const { page } = setup();
		expect(page.measures()).toEqual(['sales', 'pieces', 'discounts', 'gst']);
		expect(page.others()).toEqual(['pieces', 'discounts', 'gst']);
		expect(page.usable('sales')).toBe(true);
		expect(page.usable('stock')).toBe(true);
		expect(page.usable('costs')).toBe(false);
		page.chooseSource('costs');
		expect(page.source()).toBe('sales');
		page.measure.set('pieces');
		page.chooseSource('sales');
		expect(page.measure()).toBe('pieces');
		page.chooseSource('orders');
		expect(page.source()).toBe('orders');
		expect(page.measure()).toBe('orders');
		page.source.set('stock');
		expect(page.measures()).toEqual(['stockPieces']);

		const costed = setup({ cost: true }).page;
		await vi.waitFor(() => expect(costed.access.isSuccess()).toBe(true));
		expect(costed.measures()).toEqual(SOURCE_MEASURES['sales']);
	});

	it('clears a split that equals the new grouping, and offers splits other than the grouping', () => {
		const { page } = setup({ query: { split: 'channel' } });
		expect(page.splits()).not.toContain('month');
		page.chooseDim('kind');
		expect(page.split()).toBe('channel');
		page.chooseDim('channel');
		expect(page.dim()).toBe('channel');
		expect(page.split()).toBeNull();
		expect(page.splits()).not.toContain('channel');
	});

	it('follows its own ★ until a fitting type is chosen, refuses a misleading one and says why', () => {
		const { page } = setup();
		expect(page.drawn()).toBe('area');
		page.chooseType('tiles');
		expect(page.typeChosen()).toBe(false);
		expect(page.whyNot('tiles')).toBe('ins_type_no_tiles');
		expect(page.whyNot('line')).toBe('ins_type_line');
		page.chooseType('line');
		expect(page.type()).toBe('line');
		expect(page.drawn()).toBe('line');
		page.measure.set('aov');
		page.type.set('area');
		expect(page.drawn()).toBe('area');
		expect(page.allowed()['area']).toBe(false);
		page.measure.set('sales');
		page.type.set('donut');
		expect(page.drawn()).toBe('area');
	});

	it('picks roles one by one', () => {
		const { page } = setup();
		page.toggleRole('r1');
		page.toggleRole('r2');
		expect(page.roleIds()).toEqual(['r1', 'r2']);
		page.toggleRole('r1');
		expect(page.roleIds()).toEqual(['r2']);
	});

	it('loads the roles only when the chart is shared with roles', async () => {
		const { fixture, page, roles } = setup();
		expect(roles.list).not.toHaveBeenCalled();
		page.openTo.set('roles');
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.roleList.data()?.items).toHaveLength(1));
	});

	it('writes the chart as a spec with the page’s filters, custom dates kept', () => {
		const custom = setup({
			query: { preset: 'custom', from: '2026-11-01', to: '2026-11-10', kind: 'k1', exclude: 'state:WB' },
		}).page;
		expect(custom.spec()).toEqual({
			source: 'sales',
			measure: 'sales',
			second: null,
			index100: false,
			conditions: null,
			dim: 'month',
			split: null,
			type: 'area',
			preset: 'custom',
			from: '2026-11-01',
			to: '2026-11-10',
			compare: 'last_year',
			filters: { kind: 'k1', exclude: ['state:WB'] },
			top: 12,
		});
		const plain = setup().page;
		expect(plain.spec()).toMatchObject({ preset: 'last_30_days', from: null, to: null, filters: { exclude: [] } });
	});

	it('says in words what was built, with the second number when there is one', () => {
		const { page } = setup();
		const first = page.sentence();
		expect(first).toContain('ins_b1_sentence');
		expect(first).toContain('ins_preset_last_30_days');
		page.second.set('orders');
		expect(page.sentence()).toBe(
			`${first} ins_b1_second_part ${JSON.stringify({ measure: 'ins_measure_orders' })}`,
		);
		// Both on one chart as 100 = the first period: the sentence says so.
		page.index100.set(true);
		expect(page.sentence()).toBe(
			`${first} ins_b1_second_indexed ${JSON.stringify({ measure: 'ins_measure_orders' })}`,
		);
		// Grouped by something other than time, the one-chart choice does not apply.
		page.chooseDim('kind');
		expect(page.sentence()).toContain('ins_b1_second_part');
	});

	it('needs a name to save, then saves new and saves again with the revision and the roles', async () => {
		const { page, gateway, notifier, invalidate } = setup();
		expect(await page.save()).toBeNull();
		expect(notifier.showError).toHaveBeenCalledWith('ins_name_needed');
		expect(gateway.saveChart).not.toHaveBeenCalled();

		page.name.set(`  ${'n'.repeat(130)}  `);
		page.roleIds.set(['r1']);
		const saved = await page.save();
		expect(saved?.id).toBe('ch9');
		const [id, body] = gateway.saveChart.mock.calls.at(-1) as unknown as [string | null, Record<string, unknown>];
		expect(id).toBeNull();
		expect(body['name']).toBe('n'.repeat(120));
		expect(body['openTo']).toBe('me');
		expect(body['roleIds']).toEqual([]);
		expect(body).not.toHaveProperty('revision');
		expect(page.chartId()).toBe('ch9');
		expect(page.revision()).toBe(1);
		expect(invalidate).toHaveBeenCalledWith({ queryKey: INSIGHT_KEYS.charts });
		expect(notifier.showSuccess).toHaveBeenCalledWith(
			`ins_chart_saved ${JSON.stringify({ name: 'n'.repeat(120) })}`,
		);
		expect(page.saving()).toBe(false);

		page.openTo.set('roles');
		await page.save();
		const [againId, again] = gateway.saveChart.mock.calls.at(-1) as unknown as [
			string | null,
			Record<string, unknown>,
		];
		expect(againId).toBe('ch9');
		expect(again).toMatchObject({ revision: 1, openTo: 'roles', roleIds: ['r1'] });

		const failing = setup({ saveChart: () => throwError(() => new Error('down')) });
		failing.page.name.set('Kinds');
		expect(await failing.page.save()).toBeNull();
		expect(failing.notifier.showError).toHaveBeenCalledWith('ins_save_failed');
		expect(failing.page.saving()).toBe(false);
	});

	it('saves before offering the boards, and says when the boards did not load', async () => {
		const unnamed = setup();
		await unnamed.page.saveToBoard(at({ left: 5, bottom: 50 }));
		expect(unnamed.gateway.boards).not.toHaveBeenCalled();
		expect(unnamed.page.boardMenu()).toBeNull();

		const { page } = setup();
		page.name.set('Kinds');
		await page.saveToBoard(at({ left: 5, bottom: 50 }));
		expect(page.boardMenu()).toEqual({
			x: 5,
			y: 54,
			items: [
				{ key: 'b1', icon: 'ri-layout-grid-line', label: 'ins_board', text: 'Morning' },
				'divider',
				{ key: 'new', icon: 'ri-add-line', label: 'ins_new_board' },
			],
		});

		const failing = setup({ boards: () => throwError(() => new Error('down')) });
		failing.page.name.set('Kinds');
		await failing.page.saveToBoard(at({ left: 5, bottom: 50 }));
		expect(failing.notifier.showError).toHaveBeenCalledWith('ins_load_failed');
		expect(failing.page.boardMenu()).toBeNull();
	});

	it('puts the saved chart on a new or an existing board and opens it, or says it could not', async () => {
		const { page, gateway, navigate, invalidate } = setup();
		page.chartId.set('ch9');
		await page.putOnBoard('new');
		expect(gateway.saveBoard).toHaveBeenLastCalledWith(null, {
			name: 'ins_new_board_name',
			cards: [{ id: expect.stringMatching(/^card-[0-9a-z]+$/), widget: null, chartId: 'ch9', size: 'l' }],
			dates: 'page',
			openTo: 'me',
			roleIds: [],
			home: false,
		});
		expect(invalidate).toHaveBeenCalledWith({ queryKey: INSIGHT_KEYS.boards });
		expect(navigate).toHaveBeenLastCalledWith(['/insights', 'boards'], { queryParams: { board: 'b9' } });

		page.name.set('Kinds');
		await page.saveToBoard(at({ left: 0, bottom: 0 }));
		await page.putOnBoard('b1');
		expect(page.boardMenu()).toBeNull();
		const [id, body] = gateway.saveBoard.mock.calls.at(-1) as unknown as [
			string,
			{ cards: Array<{ chartId: string | null }>; revision: number; name: string },
		];
		expect(id).toBe('b1');
		expect(body.cards.map((card) => card.chartId)).toEqual([null, 'ch9']);
		expect(body).toMatchObject({
			name: 'Morning',
			revision: 3,
			home: true,
			dates: 'page',
			openTo: 'me',
			roleIds: [],
		});
		expect(navigate).toHaveBeenLastCalledWith(['/insights', 'boards'], { queryParams: { board: 'b1' } });

		const failing = setup({ saveBoard: () => throwError(() => new Error('down')) });
		failing.page.chartId.set('ch9');
		await failing.page.putOnBoard('new');
		expect(failing.notifier.showError).toHaveBeenCalledWith('ins_save_failed');
	});

	it('counts the groups from the preview’s answer once it arrives, else the most it may hold', async () => {
		const bare = setup().page;
		bare.chooseDim('kind');
		expect(bare.groups()).toBe(12);
		expect(bare.allowed()['donut']).toBe(false);

		const { page } = setup({ preview: true });
		page.chooseDim('kind');
		expect(page.preview()).toBeDefined();
		expect(page.preview()?.cube()).toBeNull();
		expect(page.groups()).toBe(12);
		await vi.waitFor(() => expect(page.groups()).toBe(2));
		expect(page.allowed()['donut']).toBe(true);
	});

	it('exports the preview’s own numbers, titled by the name or else the sentence', async () => {
		expect(setup().page.exportSource()).toBeNull();

		const { page } = setup({ preview: true });
		expect(page.preview()).toBeDefined();
		await vi.waitFor(() => expect(page.exportSource()).not.toBeNull());
		const source = page.exportSource();
		expect(source).toMatchObject({ fileName: 'insights-chart-month', title: page.sentence(), area: 'other' });
		expect(source?.header).toEqual(['ins_dim_month', 'ins_measure_sales']);
		expect(source?.rows).toEqual([
			['ins_month_10 26', 120],
			['ins_month_11 26', 180],
		]);
		page.name.set('  Monthly sales  ');
		expect(page.exportSource()?.title).toBe('Monthly sales');
	});

	it('starts from the saved default dates, or the start when the browser refuses storage or has none', () => {
		localStorage.setItem(DEFAULT_DATES_KEY, JSON.stringify({ preset: 'last_7_days', compare: 'none' }));
		expect(setup().page.state.dates()).toMatchObject({ preset: 'last_7_days', compare: 'none' });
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
	});

	it('measures the window for the board menu', () => {
		const { page } = setup();
		expect(page.view()).toEqual({ width: window.innerWidth, height: window.innerHeight });
	});

	it('B3: saves the chart as a report in Accounts › Reports once its days are known, then opens it', async () => {
		expect(setup().page.report()).toBeNull();
		const { page, reports, navigate, notifier, invalidate } = setup({ preview: true, accounts: true });
		await page.saveAsReport();
		expect(reports.create).not.toHaveBeenCalled();
		await vi.waitFor(() => expect(page.report()).not.toBeNull());
		expect(page.report()).toMatchObject({
			// The sentence names a report not yet named, cut to a report name's 80 letters.
			name: page.sentence().slice(0, 80),
			spec: { dataset: 'orderLines', columns: ['date', 'sales'], groupBy: ['date'], buckets: { date: 'month' } },
			from: '2026-11-01',
			to: '2026-11-30',
		});
		page.name.set('  Monthly sales  ');
		await page.saveAsReport();
		expect(reports.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'Monthly sales' }));
		expect(invalidate).toHaveBeenCalledWith({ queryKey: REPORT_KEYS.all });
		expect(notifier.showSuccess).toHaveBeenCalledWith('ins_saved_as_report {"name":"Monthly sales"}');
		expect(navigate).toHaveBeenCalledWith(['/accounts/reports/saved', 'rpt_9']);
		expect(page.saving()).toBe(false);
	});

	it('B3: offers Save as report only to those who see Accounts and orders', async () => {
		const both = setup({ accounts: true });
		await vi.waitFor(() => expect(both.page.canReport()).toBe(true));
		const noOrders = setup({ accounts: true, permissions: [] });
		await vi.waitFor(() => expect(noOrders.page.access.isSuccess()).toBe(true));
		expect(noOrders.page.canReport()).toBe(false);
		const noAccounts = setup();
		await vi.waitFor(() => expect(noAccounts.page.access.isSuccess()).toBe(true));
		expect(noAccounts.page.canReport()).toBe(false);
	});

	it('B3: says why a report was not saved', async () => {
		const { page, notifier, navigate, transloco } = setup({
			preview: true,
			accounts: true,
			createReport: () => throwError(() => ({ error: { issues: [{ message: 'report_source_not_allowed' }] } })),
		});
		await vi.waitFor(() => expect(page.report()).not.toBeNull());
		const said = shippedWords('en', /^report_problem_/);
		transloco.translate.mockImplementation((key: string) => said[key] ?? key);
		await page.saveAsReport();
		expect(notifier.showError).toHaveBeenCalledWith(said['report_problem_report_source_not_allowed']);
		expect(navigate).not.toHaveBeenCalled();
		expect(page.saving()).toBe(false);
	});
});

describe('chart builder: every source, conditions, dragging and 100 = the first month', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		localStorage.removeItem(DEFAULT_DATES_KEY);
	});

	it('moves to a source with its own number and grouping, and drops what no longer fits', () => {
		const { page } = setup({ cost: true });
		page.second.set('pieces');
		page.split.set('kind');
		page.chooseSource('stock');
		expect(page.source()).toBe('stock');
		expect(page.measure()).toBe('stockPieces');
		expect(page.second()).toBeNull();
		expect(page.dim()).toBe('kind');
		expect(page.split()).toBeNull();
		expect(page.dims()).toContain('ageBand');
		page.split.set('location');
		page.chooseSource('purchases');
		expect(page.dim()).toBe('kind');
		expect(page.split()).toBeNull();
		page.dim.set('month');
		page.chooseSource('stock');
		expect(page.dim()).toBe('kind');
		page.dim.set('kind');
		page.split.set('kind');
		page.chooseSource('returns');
		expect(page.split()).toBeNull();
		page.measure.set('returnedPieces');
		page.second.set('returnedValue');
		page.chooseSource('returns');
		expect(page.measure()).toBe('returnedPieces');
		expect(page.second()).toBe('returnedValue');
		page.chooseMeasure('returnedValue');
		expect(page.second()).toBeNull();
		page.chooseMeasure('returnedPieces');
		expect(page.measure()).toBe('returnedPieces');
		expect(page.others()).toEqual(['returnedValue']);
	});

	it('names the filter bar fields the chosen source ignores, for the hint under Group by', async () => {
		const { page } = setup({ accounts: true });
		await vi.waitFor(() => expect(page.access.isSuccess()).toBe(true));
		expect(page.unfiltered()).toBe('');
		page.state.filters.set({ state: 'WB', kind: 'k1' });
		page.state.exclude.set(['channel:admin', 'colour:red', 'state:KA']);
		expect(page.unfiltered()).toBe('');
		page.chooseSource('stock');
		expect(page.unfiltered()).toBe('ins_dim_state, ins_dim_channel');
		page.chooseSource('purchases');
		expect(page.unfiltered()).toBe('ins_dim_state, ins_dim_channel');
		page.chooseSource('returns');
		expect(page.unfiltered()).toBe('');
		page.chooseSource('costs');
		expect(page.unfiltered()).toBe('ins_dim_state, ins_dim_kind, ins_dim_channel, ins_dim_colour');
	});

	it('lets running costs in only with the books', async () => {
		expect(setup().page.usable('costs')).toBe(false);
		const { page } = setup({ accounts: true });
		await vi.waitFor(() => expect(page.access.isSuccess()).toBe(true));
		expect(page.usable('costs')).toBe(true);
		page.chooseSource('costs');
		expect(page.measure()).toBe('runningCost');
		expect(page.dim()).toBe('month');
	});

	it('starts from a source in the address, and from the source a number belongs to', () => {
		const returns = setup({ query: { source: 'returns', measure: 'returnedPieces', dim: 'reason' } }).page;
		expect(returns.source()).toBe('returns');
		expect(returns.measure()).toBe('returnedPieces');
		expect(returns.dim()).toBe('reason');
		const stock = setup({ query: { measure: 'stockValue', dim: 'ageBand' } }).page;
		expect(stock.source()).toBe('stock');
		expect(stock.dim()).toBe('ageBand');
		const wrong = setup({ query: { source: 'nowhere', measure: 'runningCost' } }).page;
		expect(wrong.source()).toBe('costs');
		const unknown = setup({ query: { source: 'stock', measure: 'warp' } }).page;
		expect(unknown.source()).toBe('stock');
		expect(unknown.measure()).toBe('sales');
	});

	it('opens "＋ Filter" with one empty test, takes it off again, and sends the filled ones', () => {
		const { page } = setup();
		expect(page.conditionFields().map((field) => field.key)).toContain('hour');
		expect(page.spec().conditions).toBeNull();
		page.openFilter();
		expect(page.conditionsOpen()).toBe(true);
		expect(page.conditions()).toEqual({ match: 'all', filters: [{ field: 'state', op: 'is', values: [''] }] });
		expect(page.spec().conditions).toBeNull();
		page.conditions.set({ match: 'all', filters: [{ field: 'state', op: 'is', values: ['WB'] }] });
		expect(page.spec().conditions).toEqual({
			match: 'all',
			filters: [{ field: 'state', op: 'is', values: ['WB'] }],
		});
		page.openFilter();
		expect(page.conditions()?.filters[0]?.values).toEqual(['WB']);
		page.clearFilter();
		expect(page.conditions()).toBeNull();
		expect(page.conditionsOpen()).toBe(false);
	});

	it('starts conditions clean for another kind of data, and keeps them among sales, orders and customers', () => {
		const { page } = setup();
		page.openFilter();
		page.chooseSource('orders');
		expect(page.conditionsOpen()).toBe(true);
		page.chooseSource('stock');
		expect(page.conditions()).toBeNull();
		expect(page.conditionsOpen()).toBe(false);
	});

	it('offers one chart for both numbers only over time, and sends the choice only then', () => {
		const { page } = setup();
		page.index100.set(true);
		expect(page.canIndex()).toBe(false);
		page.second.set('orders');
		expect(page.canIndex()).toBe(true);
		expect(page.spec().index100).toBe(true);
		page.chooseDim('kind');
		expect(page.canIndex()).toBe(false);
		expect(page.spec().index100).toBe(false);
	});

	it('does with a dropped field what a click on it does, and accepts each kind only on its shelves', () => {
		const { page } = setup();
		const drop = (kind: 'measure' | 'dim', key: string) => ({ item: { data: { kind, key } } }) as never;
		page.second.set('orders');
		page.dropOn('show', drop('measure', 'orders'));
		expect(page.measure()).toBe('orders');
		expect(page.second()).toBeNull();
		page.dropOn('across', drop('dim', 'kind'));
		expect(page.dim()).toBe('kind');
		page.dropOn('split', drop('dim', 'channel'));
		expect(page.split()).toBe('channel');
		page.dropOn('split', drop('dim', 'kind'));
		expect(page.split()).toBeNull();
		page.chooseSplit('market');
		page.chooseSplit(null);
		expect(page.split()).toBeNull();
		// Split by colour and Second number as theme dropdowns, "Nothing" first.
		expect(page.splitOptions()[0]).toEqual({ value: NOTHING, label: 'ins_nothing' });
		expect(page.splitOptions().slice(1)).toEqual(
			page.splits().map((dim) => ({ value: dim, label: `ins_dim_${dim}` })),
		);
		expect(page.secondOptions()).toEqual([
			{ value: NOTHING, label: 'ins_nothing' },
			...page.others().map((measure) => ({ value: measure, label: `ins_measure_${measure}` })),
		]);
		page.pickSplit('channel');
		expect(page.split()).toBe('channel');
		page.pickSplit(['market']);
		expect(page.split()).toBe('channel');
		page.pickSplit(NOTHING);
		expect(page.split()).toBeNull();
		page.pickSecond('pieces');
		expect(page.second()).toBe('pieces');
		page.pickSecond(null);
		expect(page.second()).toBe('pieces');
		page.pickSecond(NOTHING);
		expect(page.second()).toBeNull();
		const field = (kind: string) => ({ data: { kind } }) as never;
		expect(page.acceptsDim(field('dim'))).toBe(true);
		expect(page.acceptsDim(field('measure'))).toBe(false);
		expect(page.acceptsMeasure(field('measure'))).toBe(true);
		expect(page.acceptsMeasure(field('dim'))).toBe(false);
		expect(page.acceptsNothing()).toBe(false);
	});

	it('fills source, conditions and the one-chart choice from a saved chart', async () => {
		const conditions = {
			match: 'any' as const,
			filters: [{ field: 'ledger', op: 'contains' as const, values: ['rent'] }],
		};
		const spec = savedSpec({
			source: 'costs',
			measure: 'runningCost',
			second: null,
			dim: 'month',
			split: null,
			index100: true,
			conditions,
			type: 'line',
		});
		charts.items.push(savedChart('ch7', spec));
		const { page } = setup({ query: { chart: 'ch7' } });
		await vi.waitFor(() => expect(page.name()).toBe('Chart ch7'));
		expect(page.source()).toBe('costs');
		expect(page.conditions()).toEqual(conditions);
		expect(page.conditionsOpen()).toBe(true);
		expect(page.index100()).toBe(true);
		const plain = setup({ query: { chart: 'ch1' } }).page;
		await vi.waitFor(() => expect(plain.name()).toBe('Chart ch1'));
		expect(plain.source()).toBe('sales');
		expect(plain.conditions()).toBeNull();
		expect(plain.conditionsOpen()).toBe(false);
		charts.items.pop();
	});
});
