import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { BehaviorSubject, NEVER, type Observable, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChartTokensStore } from '@core/insights/chart-tokens';
import { INSIGHT_MEASURES } from '@core/insights/insights-constants';
import { type InsightParams, InsightsGateway } from '@core/insights/insights.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { InsReports, PIVOT_COLUMNS, PIVOT_ROWS, pivotRows } from './reports';

/** Insights › Reports (brief B3): the pivot table, its heat colours, opened kinds and Export. */

const frame = { range: { from: '2026-10-01', to: '2026-11-30' }, compareRange: null, refreshedAt: null };
const row = (key: string, name: string, splitKey: string | null, value: number) => ({
	key,
	label: { en: name },
	splitKey,
	splitLabel: null,
	value,
	compareValue: null,
});

const byKind = {
	...frame,
	measure: 'sales',
	dim: 'kind',
	split: 'month',
	rows: [
		row('k1', 'Sarees', '2026-10', 100),
		row('k1', 'Sarees', '2026-11', 200),
		row('k2', 'Dupattas', '2026-10', 50),
	],
	total: 350,
};
const silk = {
	...frame,
	measure: 'sales',
	dim: 'category',
	split: 'month',
	rows: [row('c1', 'Silk', '2026-11', 150)],
	total: 150,
};

interface Options {
	read?: (path: string, params: InsightParams) => Observable<unknown>;
}

function setup(options: Options = {}) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const gateway = {
		read: vi.fn(
			options.read ??
				((_path: string, params: InsightParams) => of(params['dim'] === 'category' ? silk : byKind)),
		),
	};
	const transloco = {
		translate: vi.fn((key: string, params?: Record<string, unknown>) =>
			params ? `${key} ${JSON.stringify(params)}` : key,
		),
		langChanges$: new BehaviorSubject('en'),
		getActiveLang: () => 'en',
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideRouter([]),
			provideTanStackQuery(client),
			{ provide: InsightsGateway, useValue: gateway },
			{ provide: NotificationService, useValue: notifier },
			{ provide: TranslocoService, useValue: transloco },
		],
	});
	TestBed.overrideComponent(InsReports, { set: { imports: [], template: '' } });
	const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
	const fixture = TestBed.createComponent(InsReports);
	fixture.componentRef.setInput('params', { preset: 'this_fy', compare: 'none' });
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, gateway, notifier, navigate, client };
}

const loaded = (page: InsReports) => vi.waitFor(() => expect(page.rows().length).toBeGreaterThan(0));

describe('Reports pivot', () => {
	afterEach(() => vi.restoreAllMocks());

	it('offers the rows and columns the brief lists', () => {
		expect(PIVOT_ROWS[0]).toBe('kind');
		expect(PIVOT_COLUMNS).toContain('month');
	});

	it('builds rows from an answer, with a nought for a column the answer lacks and no total for a ratio', () => {
		const cube = {
			dims: [{ key: 'k1', name: 'Sarees', swatch: null }],
			splits: [{ key: 'a', name: 'A' }],
			values: [[7]],
		};
		expect(pivotRows(cube, ['a', 'missing'], false)).toEqual([
			{ key: 'k1', name: 'Sarees', values: [7, 0], total: 7, sub: false },
		]);
		expect(pivotRows(cube, ['a'], true, true)).toEqual([
			{ key: 'k1', name: 'Sarees', values: [7], total: null, sub: true },
		]);
	});

	it('hides the cost measures from a person without stock cost', () => {
		const { fixture, page } = setup();
		expect(page.measures()).not.toContain('margin');
		expect(page.measures()).not.toContain('cost');
		fixture.componentRef.setInput('access', { cost: true });
		expect(page.measures()).toEqual(INSIGHT_MEASURES);
		expect(page.current).toBe(page.measure);
	});

	it('reads the report and draws the pivot with column totals and heat', async () => {
		const { page, gateway } = setup();
		expect(page.cube()).toBeNull();
		expect(page.rows()).toEqual([]);
		expect(page.exportSource()).toBeNull();
		await loaded(page);
		expect(gateway.read).toHaveBeenCalledWith('breakdown', {
			preset: 'this_fy',
			compare: 'none',
			dim: 'kind',
			split: 'month',
			measure: 'sales',
			top: 60,
		});
		expect(page.columns().map((column) => column.key)).toEqual(['2026-10', '2026-11']);
		expect(page.rows()).toEqual([
			{ key: 'k1', name: 'Sarees', values: [100, 200], total: 300, sub: false },
			{ key: 'k2', name: 'Dupattas', values: [50, 0], total: 50, sub: false },
		]);
		expect(page.totals()).toEqual([150, 200]);
		expect(page.highest()).toBe(200);
		expect(page.text(null)).toBe('—');
		expect(page.text(1500)).toContain('1,500');
		const q = TestBed.inject(ChartTokensStore).tokens().q;
		expect(page.shade(200)?.background).toBe(q[6]);
		expect(page.shade(0)?.background).toBe(q[0]);
		expect(page.shade(200)?.color).toMatch(/^#/);
		page.heat.set(false);
		expect(page.shade(200)).toBeNull();
	});

	it('opens a kind into its types, closes it again, and says when the types did not load', async () => {
		const { page, gateway } = setup();
		await loaded(page);
		await page.toggle(page.rows()[0] as never);
		expect(gateway.read).toHaveBeenLastCalledWith(
			'breakdown',
			expect.objectContaining({ dim: 'category', kind: 'k1', split: 'month' }),
		);
		expect(page.rows().map((item) => [item.name, item.sub, item.values])).toEqual([
			['Sarees', false, [100, 200]],
			['Silk', true, [0, 150]],
			['Dupattas', false, [50, 0]],
		]);
		expect(page.totals()).toEqual([150, 200]);
		expect(page.highest()).toBe(200);
		const source = page.exportSource();
		expect(source).toMatchObject({
			fileName: 'insights-report-kind-month',
			title: 'ins_tab_reports',
			area: 'other',
		});
		expect(source?.header).toEqual(['ins_dim_kind', 'ins_month_10 26', 'ins_month_11 26', 'ins_total']);
		expect(source?.rows).toEqual([
			['Sarees', 100, 200, 300],
			['  Silk', 0, 150, 150],
			['Dupattas', 50, 0, 50],
		]);
		await page.toggle(page.rows()[0] as never);
		expect(page.rows().some((item) => item.sub)).toBe(false);

		const failing = setup({
			read: (_path, params) => (params['dim'] === 'category' ? throwError(() => new Error('down')) : of(byKind)),
		});
		await loaded(failing.page);
		await failing.page.toggle(failing.page.rows()[0] as never);
		expect(failing.notifier.showError).toHaveBeenCalledWith('ins_load_failed');
		expect(failing.page.opened().size).toBe(0);
	});

	it('leaves totals off a ratio, and exports without the total column', async () => {
		const { page, gateway } = setup();
		await loaded(page);
		page.setMeasure('aov');
		expect(page.ratio()).toBe(true);
		expect(page.totals()).toBeNull();
		await vi.waitFor(() =>
			expect(gateway.read).toHaveBeenLastCalledWith('breakdown', expect.objectContaining({ measure: 'aov' })),
		);
		expect(page.rows()[0]?.total).toBeNull();
		const source = page.exportSource();
		expect(source?.header).toEqual(['ins_dim_kind', 'ins_month_10 26', 'ins_month_11 26']);
		expect(source?.rows[0]).toEqual(['Sarees', 100, 200]);
	});

	it('clears the columns when the rows take the same choice, and closes opened kinds on every change', async () => {
		const { page } = setup();
		await loaded(page);
		await page.toggle(page.rows()[0] as never);
		page.setRows('category');
		expect(page.rowsBy()).toBe('category');
		expect(page.columnsBy()).toBe('month');
		expect(page.opened().size).toBe(0);
		page.setRows('month');
		expect(page.columnsBy()).toBeNull();
		page.setColumns('week');
		expect(page.columnsBy()).toBe('week');
		page.setColumns('');
		expect(page.columnsBy()).toBeNull();
		page.setMeasure('orders');
		expect(page.measure()).toBe('orders');
	});

	it('sends the report to the chart builder, stacked by the columns or as plain bars', async () => {
		const { page, navigate } = setup({ read: () => NEVER });
		page.chartThis();
		expect(navigate).toHaveBeenLastCalledWith(['/insights', 'builder'], {
			queryParams: { measure: 'sales', dim: 'month', split: 'kind', type: 'stacked' },
		});
		page.setColumns('');
		page.chartThis();
		expect(navigate).toHaveBeenLastCalledWith(['/insights', 'builder'], {
			queryParams: { measure: 'sales', dim: 'kind', split: null, type: 'bar' },
		});
	});

	it('names the export after the rows alone when there are no columns', async () => {
		const plain = { ...byKind, split: null, rows: [row('k1', 'Sarees', null, 300)] };
		const { page } = setup({ read: () => of(plain) });
		page.setColumns('');
		await loaded(page);
		expect(page.exportSource()?.fileName).toBe('insights-report-kind-total');
		expect(page.exportSource()?.header).toEqual(['ins_dim_kind', 'ins_measure_sales', 'ins_total']);
	});
});
