import { ApplicationRef, TemplateRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { ReportsGateway } from '@core/accounts/reports.gateway';
import { shippedWords } from '@core/accounts/shipped-words.testing';
import { AdminRolesGateway } from '@core/admin-roles/admin-roles.gateway';
import { ChartTokensStore } from '@core/insights/chart-tokens';
import { InsightsGateway } from '@core/insights/insights.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { accountsRange } from '@features/accounts/accounts-period';

import { ReportBuilderPage } from './report-builder-page';

import type { ReportTable } from '@saha-textile/contracts';

/**
 * Business Insights B3: the report builder's Insights sources, counts and averages beside sums, date groups, the
 * Columns pivot with heat colours, a kind opened into its types, the rows behind a number, and Chart this.
 */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

const field = (key: string, type: string, summable = false) => ({ key, type, summable });
const CATALOGUE = {
	invoices: [field('document', 'text'), field('taxable', 'money', true)],
	invoiceLines: [],
	ledgerLines: [],
	orderLines: [
		field('date', 'date'),
		field('kind', 'text'),
		field('category', 'text'),
		field('order', 'text'),
		field('customer', 'text'),
		field('sales', 'money', true),
		field('pieces', 'number', true),
		field('cost', 'money', true),
		field('marginPercent', 'percent'),
	],
	stock: [field('product', 'text'), field('inStock', 'number', true)],
};
const PIVOT: ReportTable = {
	columns: [
		{ key: 'kind', type: 'text' },
		{ key: 'sales@2026-11', type: 'money' },
		{ key: 'sales@2026-12', type: 'money' },
		{ key: 'customer@2026-11', type: 'number' },
		{ key: 'customer@2026-12', type: 'number' },
	],
	rows: [
		['Banarasi', 185_000, null, 1, null],
		['Tant', 0, 80_000, null, 2],
	],
	totals: [null, 185_000, 80_000, 1, 2],
	count: 2,
	truncated: false,
};
const TYPES: ReportTable = {
	columns: [
		{ key: 'category', type: 'text' },
		{ key: 'sales@2026-11', type: 'money' },
	],
	rows: [['Katan', 185_000]],
	totals: [null, 185_000],
	count: 1,
	truncated: false,
};
const LINES: ReportTable = {
	columns: [
		{ key: 'order', type: 'text' },
		{ key: 'sales', type: 'money' },
	],
	rows: [['ST-1001', 105_000]],
	totals: [null, 105_000],
	count: 70,
	truncated: true,
};

/** Accounts, Insights, what goods cost, and every source's own area. */
const EVERY_AREA = [
	'accounts.index',
	'insights.index',
	'stock.cost',
	'order.index',
	'customer.index',
	'stock.index',
	'purchase.index',
];

interface Options {
	permissions?: string[];
	tabs?: string[];
	data?: string;
	id?: string;
	saved?: unknown;
}

function mount(gateway: Record<string, unknown>, options: Options = {}) {
	TestBed.resetTestingModule();
	document.body.querySelectorAll('.b3-test-modal').forEach((node) => node.remove());
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const calls = {
		catalogue: vi.fn(() => of(CATALOGUE)),
		run: vi.fn(() => of(PIVOT)),
		one: vi.fn(() => of(options.saved)),
		...gateway,
	};
	const insights = { access: vi.fn(() => of({ tabs: options.tabs ?? ['reports'], cost: true })) };
	const opened: Array<{ close: ReturnType<typeof vi.fn> }> = [];
	TestBed.configureTestingModule({
		imports: [
			ReportBuilderPage,
			TranslocoTestingModule.forRoot({
				langs: {
					en: {
						report_field_sales: 'Sales',
						report_field_kind: 'Kind',
						...shippedWords('en', /^report_problem_/),
					},
				},
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(queries),
			provideRouter([]),
			{ provide: ReportsGateway, useValue: calls },
			{ provide: AdminRolesGateway, useValue: { list: vi.fn(() => of({ items: [] })) } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: InsightsGateway, useValue: insights },
			{
				provide: AuthStore,
				useValue: {
					permissions: signal(options.permissions ?? EVERY_AREA),
				},
			},
			{
				provide: ActivatedRoute,
				useValue: {
					paramMap: of(convertToParamMap(options.id ? { id: options.id } : {})),
					queryParamMap: of(convertToParamMap(options.data ? { data: options.data } : {})),
				},
			},
			{
				provide: NgbModal,
				useValue: {
					open: vi.fn((content: TemplateRef<unknown>) => {
						const ref = { close: vi.fn(), dismiss: vi.fn() };
						const view = content.createEmbeddedView({ $implicit: ref });
						TestBed.inject(ApplicationRef).attachView(view);
						view.detectChanges();
						const holder = document.createElement('div');
						holder.className = 'b3-test-modal';
						holder.append(...(view.rootNodes as Node[]));
						document.body.append(holder);
						opened.push(ref);
						return ref;
					}),
				},
			},
		],
	});
	const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
	const fixture = TestBed.createComponent(ReportBuilderPage);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, calls, notifier, navigate, insights, opened };
}

async function builder(gateway: Record<string, unknown> = {}, options: Options = {}) {
	const harness = mount(gateway, options);
	await settle(harness.fixture);
	return harness;
}

const el = (fixture: { nativeElement: HTMLElement }, selector: string) =>
	fixture.nativeElement.querySelector(selector) as HTMLElement | null;
const all = (fixture: { nativeElement: HTMLElement }, selector: string) =>
	[...fixture.nativeElement.querySelectorAll(selector)] as HTMLElement[];
const pick = (control: HTMLElement | null, value: string) => {
	(control as HTMLSelectElement).value = value;
	(control as HTMLSelectElement).dispatchEvent(new Event('change'));
};
const lastRun = (calls: { run: ReturnType<typeof vi.fn> }) =>
	(calls.run.mock.calls.at(-1) as unknown[])[0] as { spec: Record<string, unknown> };

/** A report on order lines, grouped by kind, spread across months. */
async function pivoted(gateway: Record<string, unknown> = {}, options: Options = {}) {
	const harness = await builder(gateway, { data: 'orderLines', ...options });
	const { page, fixture } = harness;
	page.columns.set(['kind', 'date', 'sales', 'customer']);
	page.setGroup(0, 'kind');
	page.setPivot('date');
	page.setBucket('date', 'month');
	page.setAggregate('customer', 'distinct');
	await settle(fixture);
	return harness;
}

describe('the Insights sources', () => {
	it('joins the list for those who see Insights › Reports, and starts on one the library asked for', async () => {
		const { page, fixture, insights } = await builder({}, { data: 'orderLines' });
		expect(insights.access).toHaveBeenCalled();
		expect(page.datasets()).toEqual([
			'invoices',
			'invoiceLines',
			'ledgerLines',
			'orderLines',
			'orders',
			'customers',
			'returns',
			'stock',
			'purchases',
			'shipments',
		]);
		expect(page.dataset()).toBe('orderLines');
		expect(all(fixture, '#report_dataset option')).toHaveLength(10);
		expect(page.fields().map((f) => f.key)).toContain('cost');
	});

	it('offers only the sources whose own area the person may see', async () => {
		const orders = await builder({}, { permissions: ['accounts.index', 'insights.index', 'order.index'] });
		expect(orders.page.datasets()).toEqual([
			'invoices',
			'invoiceLines',
			'ledgerLines',
			'orderLines',
			'orders',
			'returns',
			'shipments',
		]);
		const stock = await builder({}, { permissions: ['accounts.index', 'insights.index', 'stock.index'] });
		expect(stock.page.datasets().slice(3)).toEqual(['stock']);
	});

	it('says why a report from an area the person can’t see shows nothing', async () => {
		const refused = () => throwError(() => ({ error: { issues: [{ message: 'report_area_not_allowed' }] } }));
		const { fixture, page } = await builder({ run: vi.fn(refused) }, { data: 'orderLines' });
		expect(page.previewProblem()).toBe('report_problem_report_area_not_allowed');
		expect(el(fixture, '.alert-warning')?.textContent).toContain('This report reads records you can’t see');
		expect(all(fixture, '.col-xl-5 tbody tr')).toHaveLength(0);
	});

	it('stays out of the list without the Reports tab, and without Insights asks nothing', async () => {
		const closed = await builder({}, { tabs: ['sales'] });
		expect(closed.page.datasets()).toHaveLength(3);
		const none = await builder({}, { permissions: ['accounts.index'] });
		expect(none.insights.access).not.toHaveBeenCalled();
		expect(none.page.datasets()).toHaveLength(3);
	});

	it('offers what goods cost only with stock.cost', async () => {
		const { page } = await builder({}, { data: 'orderLines', permissions: ['accounts.index', 'insights.index'] });
		expect(page.fields().map((f) => f.key)).not.toContain('cost');
		expect(page.fields().map((f) => f.key)).not.toContain('marginPercent');
		page.setDataset('invoices');
		expect(page.fields().map((f) => f.key)).toEqual(['document', 'taxable']);
	});
});

describe('counts, averages and date groups', () => {
	it('sums numbers unless told otherwise, and shows words only when counted', async () => {
		const { page, fixture, calls } = await builder({}, { data: 'orderLines' });
		page.columns.set(['kind', 'customer', 'sales', 'marginPercent', 'date']);
		page.setGroup(0, 'kind');
		await settle(fixture);
		expect(page.figures()).toEqual(['customer', 'sales', 'date']);
		expect(page.numeric('sales')).toBe(true);
		expect(page.numeric('customer')).toBe(false);
		expect(page.shownAggregate('sales')).toBe('sum');
		expect(page.shownAggregate('customer')).toBe('');
		const customer = el(fixture, '#report_agg_customer') as HTMLSelectElement;
		expect([...customer.options].map((o) => o.value)).toEqual(['', 'count', 'distinct']);
		expect([...(el(fixture, '#report_agg_sales') as HTMLSelectElement).options].map((o) => o.value)).toEqual([
			'sum',
			'count',
			'avg',
			'min',
			'max',
			'distinct',
		]);
		pick(customer, 'distinct');
		pick(el(fixture, '#report_agg_sales'), 'avg');
		await settle(fixture);
		expect(page.aggregates()).toEqual({ customer: 'distinct', sales: 'avg' });
		expect(lastRun(calls).spec['aggregates']).toEqual({ customer: 'distinct', sales: 'avg' });
		// Sum, or nothing, takes the choice off.
		page.setAggregate('sales', 'sum');
		page.setAggregate('customer', '');
		expect(page.aggregates()).toEqual({});
	});

	it('groups a grouped date by week, month, quarter or year', async () => {
		const { page, fixture, calls } = await builder({}, { data: 'orderLines' });
		page.columns.set(['date', 'sales']);
		page.setGroup(0, 'date');
		await settle(fixture);
		const bucket = el(fixture, '#report_bucket_0') as HTMLSelectElement;
		expect([...bucket.options].map((o) => o.value)).toEqual(['day', 'week', 'month', 'quarter', 'fy']);
		pick(bucket, 'quarter');
		await settle(fixture);
		expect(lastRun(calls).spec['buckets']).toEqual({ date: 'quarter' });
		page.setBucket('date', 'day');
		expect(page.buckets()).toEqual({});
		page.setBucket('date', '');
		expect(page.buckets()).toEqual({});
	});
});

describe('the Columns pivot', () => {
	it('spreads a grouped list across a column’s values, with two header rows and heat colours', async () => {
		const { page, fixture, calls } = await pivoted();
		expect(page.pivotChoices()).toEqual(['date', 'customer']);
		// The Columns field is not summed up: it names the columns.
		expect(page.figures()).toEqual(['sales', 'customer']);
		page.setAggregate('date', 'count');
		page.setPivot('date');
		expect(page.aggregates()).toEqual({ customer: 'distinct' });
		expect(lastRun(calls).spec).toMatchObject({
			groupBy: ['kind'],
			pivot: 'date',
			buckets: { date: 'month' },
			aggregates: { customer: 'distinct' },
		});
		expect(el(fixture, '#report_bucket_pivot')).not.toBeNull();
		const rows = all(fixture, 'thead tr');
		expect(rows).toHaveLength(2);
		expect(
			[...rows[0]!.querySelectorAll('th')].map((th) => [th.textContent?.trim(), th.getAttribute('colspan')]),
		).toEqual([
			['Kind', null],
			['Sales', '2'],
			['report_field_customer', '2'],
		]);
		expect([...rows[1]!.querySelectorAll('th')].map((th) => th.textContent?.trim())).toEqual([
			'2026-11',
			'2026-12',
			'2026-11',
			'2026-12',
		]);
		expect(page.label('sales@2026-11')).toBe('Sales · 2026-11');
		const q = TestBed.inject(ChartTokensStore).tokens().q;
		expect(page.shade('sales@2026-11', 185_000)?.background).toBe(q[6]);
		expect(page.shade('sales@2026-11', 0)?.background).toBe(q[0]);
		expect(page.shade('customer@2026-12', 2)?.background).toBe(q[6]);
		expect(page.shade('kind', 'Tant')).toBeNull();
		expect(page.shade('sales@2026-12', null)).toBeNull();
		(el(fixture, '#report_plain') as HTMLButtonElement).click();
		expect(page.heat()).toBe(false);
		expect(page.shade('sales@2026-11', 185_000)).toBeNull();
		(el(fixture, '#report_heat') as HTMLButtonElement).click();
		expect(page.heat()).toBe(true);
	});

	it('gives every cell the first colour when a figure has nothing but zeros', async () => {
		const zeros = { ...PIVOT, rows: [['Tant', 0, 0, 0, 0]] };
		const { page } = await pivoted({ run: vi.fn(() => of(zeros)) });
		const q = TestBed.inject(ChartTokensStore).tokens().q;
		expect(page.shade('sales@2026-11', 0)?.background).toBe(q[0]);
	});

	it('clears the pivot when the grouping goes or takes its column, or the column goes', async () => {
		const { page } = await pivoted();
		page.setPivot('');
		expect(page.pivot()).toBeNull();
		page.setPivot('date');
		page.setGroup(1, 'date');
		expect(page.pivot()).toBeNull();
		page.setPivot('customer');
		page.setGroup(0, '');
		expect(page.pivot()).toBeNull();
		page.setGroup(0, 'kind');
		page.setPivot('customer');
		page.removeColumn('customer');
		expect(page.pivot()).toBeNull();
		expect(page.aggregates()).toEqual({});
		page.removeColumn('date');
		expect(page.buckets()).toEqual({});
		page.setPivot('kind');
		page.removeColumn('sales');
		expect(page.pivot()).toBe('kind');
	});

	it('starts afresh on other data, and opens a saved report with its B3 choices', async () => {
		const saved = {
			id: 'rep1',
			name: 'Kinds by month',
			folder: 'Sales',
			spec: {
				dataset: 'orderLines',
				columns: ['kind', 'date', 'sales'],
				filters: [],
				match: 'all',
				groups: [],
				groupBy: ['kind'],
				totals: [],
				sort: null,
				aggregates: { sales: 'avg' },
				buckets: { date: 'month' },
				pivot: 'date',
			},
			periodPreset: null,
			from: '2026-11-01',
			to: '2026-12-31',
			openTo: 'me',
			roleIds: [],
			createdBy: 'u1',
			createdByName: 'Asha',
			createdAt: '2026-11-01T00:00:00.000Z',
			updatedAt: '2026-11-01T00:00:00.000Z',
			version: 0,
		};
		const { page } = await builder({}, { id: 'rep1', saved });
		expect(page.aggregates()).toEqual({ sales: 'avg' });
		expect(page.buckets()).toEqual({ date: 'month' });
		expect(page.pivot()).toBe('date');
		page.open({
			...saved,
			spec: { ...saved.spec, aggregates: undefined, buckets: undefined, pivot: undefined },
		} as never);
		expect([page.aggregates(), page.buckets(), page.pivot()]).toEqual([{}, {}, null]);
		page.setPivot('date');
		page.setDataset('stock');
		expect([page.aggregates(), page.buckets(), page.pivot()]).toEqual([{}, {}, null]);
	});
});

describe('a kind opened into its types', () => {
	it('opens under its row with the types lined up, and folds back', async () => {
		const { page, fixture, calls } = await pivoted();
		expect(page.canOpen()).toBe(true);
		calls.run.mockReturnValueOnce(of(TYPES));
		(el(fixture, '#report_open_0') as HTMLButtonElement).click();
		await settle(fixture);
		expect(lastRun(calls).spec).toMatchObject({
			columns: ['category', 'date', 'sales', 'customer'],
			groupBy: ['category'],
			filters: [{ field: 'kind', op: 'is', values: ['Banarasi'] }],
		});
		expect(page.subRows(['Banarasi'])).toEqual([['Katan', 185_000, null, null, null]]);
		expect(el(fixture, '#report_open_0')?.textContent?.trim()).toBe('▾');
		expect(el(fixture, '#report_open_0')?.getAttribute('aria-expanded')).toBe('true');
		expect(all(fixture, 'td.ins-lvl1').map((td) => td.textContent?.trim())).toEqual(['Katan']);
		(el(fixture, '#report_open_0') as HTMLButtonElement).click();
		await settle(fixture);
		expect(page.subRows(['Banarasi'])).toBeUndefined();
		expect(all(fixture, 'td.ins-lvl1')).toHaveLength(0);
	});

	it('says when the types could not be read, and offers nothing when not grouped by kind', async () => {
		const { page, fixture, calls, notifier } = await pivoted();
		calls.run.mockReturnValueOnce(throwError(() => ({ error: { issues: [{ message: 'report_too_large' }] } })));
		await page.toggleOpen(['Tant']);
		expect(notifier.showError).toHaveBeenCalledWith('Too many entries for one report; pick a shorter period.');
		page.setGroup(0, 'customer');
		await settle(fixture);
		expect(page.canOpen()).toBe(false);
		expect(el(fixture, '#report_open_0')).toBeNull();
	});
});

describe('the rows behind a number', () => {
	const rightClick = (target: Element | null) => {
		const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 60 });
		(target as Element).dispatchEvent(event);
		return event;
	};

	it('opens a menu on a grouped number, then the plain list behind it in a window', async () => {
		const { page, fixture, calls, opened } = await pivoted();
		const cells = all(fixture, 'tbody tr:first-child td');
		expect(rightClick(cells[0] as Element).defaultPrevented).toBe(false);
		expect(rightClick(cells[2] as Element).defaultPrevented).toBe(false);
		expect(page.menu()).toBeNull();
		const event = rightClick(cells[1] as Element);
		expect(event.defaultPrevented).toBe(true);
		expect(page.menu()).toMatchObject({ x: 40, y: 60, key: 'sales@2026-11' });
		await settle(fixture);
		expect(page.view()).toEqual({ width: window.innerWidth, height: window.innerHeight });
		calls.run.mockReturnValueOnce(of(LINES));
		(fixture.nativeElement.querySelector('#ins_menu_behind') as HTMLButtonElement).click();
		await settle(fixture);
		expect(page.menu()).toBeNull();
		expect(lastRun(calls).spec).toMatchObject({
			columns: ['order', 'kind', 'date', 'sales', 'customer'],
			filters: [
				{ field: 'kind', op: 'is', values: ['Banarasi'] },
				{ field: 'date', op: 'between', values: ['2026-11-01', '2026-11-30'] },
			],
			groupBy: [],
		});
		expect(opened).toHaveLength(1);
		const table = document.querySelector('.b3-test-modal #report_behind_table') as HTMLElement;
		expect([...table.querySelectorAll('td')].map((td) => td.textContent?.trim())).toEqual(['ST-1001', '₹1,050.00']);
		expect(document.querySelector('.b3-test-modal small')?.textContent).toContain('report_preview_first');
		(document.querySelector('.b3-test-modal .btn-close') as HTMLButtonElement).click();
		expect(opened[0]?.close).toHaveBeenCalled();
		expect(page.behind()).toBeNull();
	});

	it('puts the order first when the data has one, closes the menu, and says when the rows could not be read', async () => {
		const { page, fixture, calls, notifier } = await pivoted();
		page.columns.set(['kind', 'sales']);
		page.setPivot('');
		await settle(fixture);
		page.menu.set({ x: 1, y: 1, row: ['Tant', 80_000], key: 'sales' });
		calls.run.mockReturnValueOnce(of({ ...LINES, truncated: false }));
		await page.showBehind({} as TemplateRef<unknown>);
		expect(lastRun(calls).spec['columns']).toEqual(['order', 'kind', 'sales']);
		page.closeBehind();
		page.menu.set({ x: 1, y: 1, row: ['Tant', 80_000], key: 'sales' });
		fixture.detectChanges();
		(fixture.nativeElement.querySelector('.ins-ctx-cover') as HTMLElement).click();
		expect(page.menu()).toBeNull();
		page.menu.set({ x: 1, y: 1, row: ['Tant', 80_000], key: 'sales' });
		calls.run.mockReturnValueOnce(throwError(() => ({})));
		await page.showBehind({} as TemplateRef<unknown>);
		expect(notifier.showError).toHaveBeenCalledWith('The report could not be worked out.');
		page.setDataset('stock');
		page.columns.set(['product', 'inStock']);
		page.setGroup(0, 'product');
		page.menu.set({ x: 1, y: 1, row: ['Red Katan', 4], key: 'inStock' });
		calls.run.mockReturnValueOnce(of(LINES));
		await page.showBehind({} as TemplateRef<unknown>);
		expect(lastRun(calls).spec['columns']).toEqual(['product', 'inStock']);
	});

	it('offers no menu on a list that is not grouped', async () => {
		const { page, fixture } = await builder({ run: vi.fn(() => of(LINES)) }, { data: 'orderLines' });
		page.columns.set(['order', 'sales']);
		await settle(fixture);
		rightClick(all(fixture, 'tbody tr:first-child td')[1] as Element);
		expect(page.menu()).toBeNull();
	});
});

describe('Chart this', () => {
	it('sends the report to the chart builder for the same days', async () => {
		const { page, fixture, navigate } = await builder({}, { data: 'orderLines' });
		page.columns.set(['kind', 'sales']);
		page.setGroup(0, 'kind');
		await settle(fixture);
		const button = el(fixture, '#report_chart_this') as HTMLButtonElement;
		expect(button.disabled).toBe(false);
		expect(button.title).toBe('ins_chart_this');
		button.click();
		expect(navigate).toHaveBeenCalledWith(['/insights', 'builder'], {
			queryParams: {
				measure: 'sales',
				dim: 'kind',
				split: null,
				preset: 'custom',
				...accountsRange({ period: 'this_month' }),
			},
		});
	});

	it('is greyed out with the reason when the report cannot be charted', async () => {
		const { page, navigate, fixture } = await builder();
		const button = el(fixture, '#report_chart_this') as HTMLButtonElement;
		expect(button.disabled).toBe(true);
		expect(button.title).toBe('report_chart_this_cannot');
		page.chartThis();
		expect(navigate).not.toHaveBeenCalled();
	});
});
