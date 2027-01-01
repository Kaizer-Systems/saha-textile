import { HttpErrorResponse } from '@angular/common/http';
import { ApplicationRef, TemplateRef, signal, type EmbeddedViewRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { ReportsGateway } from '@core/accounts/reports.gateway';
import { shippedWords } from '@core/accounts/shipped-words.testing';
import { AdminRolesGateway } from '@core/admin-roles/admin-roles.gateway';
import { InsightsGateway } from '@core/insights/insights.gateway';
import { downloadCsv } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { accountsRange } from '@features/accounts/accounts-period';
import { choose, chosenIn, isList, isOff, listsNamed, optionsOf } from '@shared/ui/select/select.testing';

import {
	FILTER_OPS,
	REPORT_DATASETS,
	ReportBuilderPage,
	cellText,
	OPS_BY_TYPE,
	VALUELESS_OPS,
	filterValues,
	keptFilter,
	tableCsv,
} from './report-builder-page';

vi.mock('@core/purchasing/purchasing-format', async (original) => ({
	...(await original<typeof import('@core/purchasing/purchasing-format')>()),
	downloadCsv: vi.fn(),
}));

/** The report builder (accounts brief V1, V2): data, period, columns, filters, groups, totals, sort and saving. */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const nobodyHasIt = new HttpErrorResponse({ status: 404 });
const refusal = (code: string) => ({ error: { issues: [{ code, message: code }] } });

const field = (key: string, type: string, summable = false) => ({ key, type, summable });
const CATALOGUE = {
	invoices: [
		field('number', 'text'),
		field('date', 'date'),
		field('customer', 'text'),
		field('city', 'text'),
		field('taxable', 'money', true),
		field('tax', 'money', true),
		field('margin', 'percent'),
		field('lines', 'number', true),
	],
	invoiceLines: [field('product', 'text'), field('qty', 'number', true)],
	ledgerLines: [],
};
const TABLE = {
	columns: [
		{ key: 'number', type: 'text' },
		{ key: 'date', type: 'date' },
		{ key: 'taxable', type: 'money' },
	],
	rows: [
		['INV/26-27/000001', '2026-11-02', 118_000],
		['INV/26-27/000002', null, -5_000],
	],
	totals: [null, null, 113_000],
	count: 250,
	truncated: true,
};
const SAVED = {
	id: 'rep1',
	name: 'Sales by city',
	folder: 'Sales',
	spec: {
		dataset: 'invoices',
		columns: ['city', 'taxable'],
		filters: [{ field: 'city', op: 'in', values: ['Kolkata', 'Barasat'] }],
		groupBy: ['city'],
		totals: ['taxable'],
		sort: { field: 'taxable', direction: 'desc' },
	},
	periodPreset: 'last_month',
	from: '2026-10-01',
	to: '2026-10-31',
	openTo: 'roles',
	roleIds: ['role1'],
	createdBy: 'u1',
	createdByName: 'Asha',
	createdAt: '2026-11-01T00:00:00.000Z',
	updatedAt: '2026-11-01T00:00:00.000Z',
	version: 3,
};

interface Opened {
	close: ReturnType<typeof vi.fn>;
	dismiss: ReturnType<typeof vi.fn>;
	view: EmbeddedViewRef<unknown>;
}

function mount(gateway: Record<string, unknown> = {}, options: { id?: string; data?: string; roles?: unknown[] } = {}) {
	TestBed.resetTestingModule();
	document.body.querySelectorAll('.rb-test-modal').forEach((node) => node.remove());
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const invalidate = vi.spyOn(queries, 'invalidateQueries');
	const opened: Opened[] = [];
	const calls = {
		catalogue: vi.fn(() => of(CATALOGUE)),
		run: vi.fn(() => of(TABLE)),
		one: vi.fn(() => of(SAVED)),
		create: vi.fn(() => of({ ...SAVED, id: 'rep9' })),
		update: vi.fn(() => of(SAVED)),
		remove: vi.fn(() => of(undefined)),
		...gateway,
	};
	TestBed.configureTestingModule({
		imports: [
			ReportBuilderPage,
			TranslocoTestingModule.forRoot({
				langs: { en: { report_folder_default: 'Saved by you', ...shippedWords('en', /^report_problem_/) } },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(queries),
			provideRouter([]),
			{ provide: ReportsGateway, useValue: calls },
			{
				provide: AdminRolesGateway,
				useValue: {
					list: vi.fn(() =>
						of({
							items: options.roles ?? [
								{ id: 'role1', label: 'Accountant' },
								{ id: 'role2', label: 'CA' },
							],
						}),
					),
				},
			},
			{ provide: NotificationService, useValue: notifier },
			// Business Insights B3: no Insights permission here, so the Insights sources stay out of the list.
			{ provide: AuthStore, useValue: { permissions: signal<string[]>([]) } },
			{ provide: InsightsGateway, useValue: { access: vi.fn(() => NEVER) } },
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
						holder.className = 'rb-test-modal';
						holder.append(...(view.rootNodes as Node[]));
						document.body.append(holder);
						opened.push({ ...ref, view });
						return ref;
					}),
				},
			},
		],
	});
	const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
	const fixture = TestBed.createComponent(ReportBuilderPage);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, notifier, invalidate, opened, navigate, calls, queries };
}

async function builder(gateway: Record<string, unknown> = {}, options: Parameters<typeof mount>[1] = {}) {
	const harness = mount(gateway, options);
	await settle(harness.fixture);
	return harness;
}

const el = (fixture: { nativeElement: HTMLElement }, selector: string) =>
	fixture.nativeElement.querySelector(selector) as HTMLElement | null;
const all = (root: { nativeElement: HTMLElement } | Element, selector: string) =>
	[...('nativeElement' in root ? root.nativeElement : root).querySelectorAll(selector)] as HTMLElement[];
const pick = (control: HTMLElement | null | undefined, value: string, event = 'change') => {
	if (isList(control)) return choose(control, value);
	(control as HTMLInputElement).value = value;
	(control as HTMLInputElement).dispatchEvent(new Event(event));
};
const modal = (selector: string) => document.querySelector(`.rb-test-modal ${selector}`) as HTMLElement | null;
const card = (fixture: { nativeElement: HTMLElement }, title: string) =>
	all(fixture, '.card').find((c) => c.querySelector('h5')?.textContent?.includes(title)) as HTMLElement;

describe('a report’s cells and filters', () => {
	it('shows each kind of cell, with a dash for nothing', () => {
		expect(cellText(null, 'text')).toBe('—');
		expect(cellText('', 'money')).toBe('—');
		expect(cellText(118_000, 'money')).toBe('₹1,180.00');
		expect(cellText(-5_000, 'money')).toBe('−₹50.00');
		expect(cellText('2500', 'money')).toBe('₹25.00');
		expect(cellText(12.5, 'percent')).toBe('12.5%');
		expect(cellText('2026-11-02', 'date')).not.toBe('2026-11-02');
		expect(cellText(7, 'number')).toBe('7');
		expect(cellText('Kolkata', 'text')).toBe('Kolkata');
	});

	it('splits “in” and “between” at commas, and keeps any other filter as one value', () => {
		expect(filterValues('in', ' Kolkata, Barasat,, ')).toEqual(['Kolkata', 'Barasat']);
		expect(filterValues('between', '100,200')).toEqual(['100', '200']);
		expect(filterValues('is', ' Kolkata ')).toEqual(['Kolkata']);
		expect(filterValues('contains', 'a,b')).toEqual(['a,b']);
		expect([...REPORT_DATASETS]).toEqual(['invoices', 'invoiceLines', 'ledgerLines']);
		expect(FILTER_OPS).toHaveLength(7);
	});

	it('writes the table as a spreadsheet: money in rupees, nothing kept as nothing, and the totals last', () => {
		expect(tableCsv(TABLE as never, (key) => `[${key}]`, {})).toEqual({
			header: ['[number]', '[date]', '[taxable]'],
			rows: [
				['INV/26-27/000001', '2026-11-02', 1_180],
				['INV/26-27/000002', null, -50],
				[null, null, 1_130],
			],
			cut: { total: { sums: [2] } },
		});
	});

	it('keeps the first grouping’s rows in one file, and adds up in a part only what adds up', () => {
		const table = {
			columns: [
				{ key: 'city', type: 'text' },
				{ key: 'month', type: 'date' },
				{ key: 'taxable', type: 'money' },
				{ key: 'total', type: 'money' },
				{ key: 'marginPct', type: 'percent' },
			],
			rows: [
				['Kolkata', '2026-11', 100, 300, 12.5],
				['Kolkata', '2026-12', 100, 100, 10],
				[null, '2026-12', 50, 50, 5],
			],
			totals: [null, null, 250, 150, 10],
		};
		const cutOf = (spec: Parameters<typeof tableCsv>[2]) => tableCsv(table as never, String, spec).cut;
		expect(cutOf({ groupBy: ['city', 'month'], aggregates: { total: 'avg' } })).toEqual({
			groups: ['Kolkata', 'Kolkata', 'null'],
			total: { sums: [2] },
		});
		expect(cutOf({ groupBy: ['city'], aggregates: {} })).toEqual({ total: { sums: [2, 3] } });
	});
});

describe('starting a new report', () => {
	it('opens on invoices with the first five columns, and previews them for this month', async () => {
		const { fixture, page, calls } = await builder();
		expect(page.dataset()).toBe('invoices');
		expect(page.columns()).toEqual(['number', 'date', 'customer', 'city', 'taxable']);
		expect(calls.run).toHaveBeenLastCalledWith({
			spec: {
				dataset: 'invoices',
				columns: ['number', 'date', 'customer', 'city', 'taxable'],
				filters: [],
				groupBy: [],
				totals: [],
				sort: null,
				match: 'all',
				groups: [],
				// Business Insights B3: sums, no date groups, no Columns field.
				aggregates: {},
				buckets: {},
				pivot: null,
			},
			...accountsRange({ period: 'this_month' }),
			preview: true,
		});
		const preview = card(fixture, 'report_preview');
		expect(all(preview, 'th').map((th) => th.textContent?.trim())).toEqual([
			'report_field_number',
			'report_field_date',
			'report_field_taxable',
		]);
		const rows = all(preview, 'tbody tr');
		expect(rows[1]?.textContent).toContain('—');
		expect(rows[1]?.textContent).toContain('−₹50.00');
		expect(rows[2]?.textContent).toContain('₹1,130.00');
		expect(preview.textContent).toContain('report_preview_first');
		expect(el(fixture, '#report_delete')).toBeNull();
		expect(page.label('city')).toBe('report_field_city');
	});

	it('starts on the data the library asked for, or on invoices for data it does not know', async () => {
		const lines = await builder({}, { data: 'invoiceLines' });
		expect([lines.page.dataset(), lines.page.columns()]).toEqual(['invoiceLines', ['product', 'qty']]);
		const unknown = await builder({}, { data: 'payroll' });
		expect(unknown.page.dataset()).toBe('invoices');
	});

	it('waits for the catalogue, and shows no preview before there are columns', async () => {
		const { fixture, page, calls } = mount({ catalogue: vi.fn(() => NEVER) });
		await settle(fixture);
		expect([page.columns(), page.fields()]).toEqual([[], []]);
		expect(calls.run).not.toHaveBeenCalled();
		expect((el(fixture, '#report_save') as HTMLButtonElement).disabled).toBe(true);
		expect((el(fixture, '#report_export button') as HTMLButtonElement).disabled).toBe(true);
		page.setDataset('invoiceLines');
		page.addFilter();
		expect([page.columns(), page.filters()]).toEqual([[], []]);
	});

	it('says when the preview fails, and when it has no rows', async () => {
		const failed = await builder({ run: vi.fn(() => throwError(() => new Error('down'))) });
		expect(card(failed.fixture, 'report_preview').textContent).toContain('The report could not be worked out.');
		const empty = await builder({
			run: vi.fn(() => of({ ...TABLE, rows: [], totals: [null, null, null], truncated: false })),
		});
		const preview = card(empty.fixture, 'report_preview');
		expect(preview.textContent).toContain('report_no_rows');
		expect(preview.textContent).not.toContain('report_preview_first');
	});
});

describe('choosing what the report shows', () => {
	it('changes the data and starts it afresh, and moves to the period picked', async () => {
		const { fixture, page } = await builder();
		page.filters.set([{ field: 'city', op: 'is', values: ['Kolkata'] }]);
		page.groupBy.set(['city']);
		page.totals.set(['taxable']);
		page.sort.set({ field: 'taxable', direction: 'asc' });
		pick(el(fixture, '#report_dataset'), 'invoiceLines');
		expect([page.dataset(), page.columns(), page.filters(), page.groupBy(), page.totals(), page.sort()]).toEqual([
			'invoiceLines',
			['product', 'qty'],
			[],
			[],
			[],
			null,
		]);
		page.setPeriod({ period: 'custom', from: '2026-10-01', to: '2026-10-15' });
		expect([page.preset(), page.range()]).toEqual([null, { from: '2026-10-01', to: '2026-10-15' }]);
		page.setPeriod({ period: 'last_month' });
		expect([page.preset(), page.range()]).toEqual(['last_month', accountsRange({ period: 'last_month' })]);
	});

	it('adds a column not yet chosen, and removes one from the totals, groups and sort too', async () => {
		const { fixture, page } = await builder();
		const options = () => optionsOf(el(fixture, '#report_add_column')).map((o) => o.value);
		expect(options()).toEqual(['', 'tax', 'margin', 'lines']);
		pick(el(fixture, '#report_add_column'), 'margin');
		page.addColumn('');
		page.addColumn('margin');
		expect(page.columns()).toEqual(['number', 'date', 'customer', 'city', 'taxable', 'margin']);
		await settle(fixture);
		expect(options()).toEqual(['', 'tax', 'lines']);
		// The list starts again for the next column.
		expect(chosenIn(el(fixture, '#report_add_column'))).toBe('');
		page.totals.set(['taxable']);
		page.groupBy.set(['city', 'taxable']);
		page.sort.set({ field: 'taxable', direction: 'asc' });
		page.removeColumn('taxable');
		expect([page.columns().includes('taxable'), page.totals(), page.groupBy(), page.sort()]).toEqual([
			false,
			[],
			['city'],
			null,
		]);
		page.sort.set({ field: 'city', direction: 'asc' });
		(all(fixture, 'button[title="report_remove_column"]')[0] as HTMLButtonElement).click();
		expect(page.columns()[0]).toBe('date');
		expect(page.sort()).toEqual({ field: 'city', direction: 'asc' });
	});

	it('adds, changes, types into and removes filters, and previews only filters with a value', async () => {
		const { fixture, page, calls } = await builder();
		(el(fixture, '#report_add_filter') as HTMLButtonElement).click();
		expect(page.filters()).toEqual([{ field: 'number', op: 'is', values: [''] }]);
		await settle(fixture);
		expect(page.spec().filters).toEqual([]);
		// The first condition's row (the row above it says how the conditions join).
		const row = () =>
			all(card(fixture, 'report_step_filters'), '.d-flex').filter(
				(d) => listsNamed(d, 'report_filter_field').length,
			)[0] as HTMLElement;
		const [fieldSelect, opSelect] = all(row(), 'select2');
		pick(fieldSelect, 'city');
		pick(opSelect, 'in');
		await settle(fixture);
		const values = all(row(), 'input.form-control')[0] as HTMLInputElement;
		expect(values.placeholder).toBe('report_values_commas');
		pick(values, 'Kolkata, Barasat', 'input');
		expect(page.filters()).toEqual([{ field: 'city', op: 'in', values: ['Kolkata', 'Barasat'] }]);
		await settle(fixture);
		expect(calls.run).toHaveBeenLastCalledWith(
			expect.objectContaining({
				spec: expect.objectContaining({
					filters: [{ field: 'city', op: 'in', values: ['Kolkata', 'Barasat'] }],
				}),
			}),
		);
		page.addFilter();
		page.setFilter(0, { op: 'is' });
		expect(page.filters()[1]).toEqual({ field: 'number', op: 'is', values: [''] });
		page.removeFilter(1);
		await settle(fixture);
		expect((all(row(), 'input.form-control')[0] as HTMLInputElement).placeholder).toBe('report_value');
		page.typed(4, 'nothing there');
		expect(page.filters()).toHaveLength(1);
		(all(row(), 'button')[0] as HTMLButtonElement).click();
		expect(page.filters()).toEqual([]);
	});

	it('groups by up to three text or date columns in order, an empty choice ending the list there', async () => {
		const { fixture, page } = await builder();
		const options = (list: HTMLElement | undefined) => optionsOf(list).map((o) => o.value);
		const groupSelects = () => listsNamed(fixture.nativeElement, 'report_group_by');
		expect(groupSelects()).toHaveLength(1);
		expect(options(groupSelects()[0])).toEqual(['', 'number', 'date', 'customer', 'city']);
		pick(groupSelects()[0], 'city');
		page.setGroup(1, 'date');
		page.setGroup(2, 'customer');
		await settle(fixture);
		expect(page.groupBy()).toEqual(['city', 'date', 'customer']);
		expect(groupSelects()).toHaveLength(3);
		page.setGroup(1, '');
		expect(page.groupBy()).toEqual(['city']);
		expect(page.typeOf('nowhere')).toBe('text');
	});

	it('totals summable columns, sorts by a column, and turns the sort off', async () => {
		const { fixture, page } = await builder();
		page.addColumn('lines');
		await settle(fixture);
		expect(page.summable().map((f) => f.key)).toEqual(['taxable', 'lines']);
		const boxes = all(fixture, 'input[type="checkbox"]');
		expect(boxes).toHaveLength(2);
		boxes[0]?.click();
		expect(page.totals()).toEqual(['taxable']);
		page.toggleTotal('lines');
		page.toggleTotal('taxable');
		expect(page.totals()).toEqual(['lines']);
		const sortField = listsNamed(fixture.nativeElement, 'report_sort')[0];
		const sortDirection = listsNamed(fixture.nativeElement, 'report_sort_direction')[0];
		expect(isOff(sortDirection)).toBe(true);
		pick(sortField, 'taxable');
		expect(page.sort()).toEqual({ field: 'taxable', direction: 'desc' });
		await settle(fixture);
		expect(isOff(sortDirection)).toBe(false);
		pick(sortDirection, 'asc');
		expect(page.sort()).toEqual({ field: 'taxable', direction: 'asc' });
		page.setSort('', 'asc');
		expect(page.sort()).toBeNull();
	});
});

describe('a saved report', () => {
	it('opens with its choices once, its moving period worked out for today', async () => {
		let version = 3;
		const one = vi.fn(() => of({ ...SAVED, version: version++ }));
		const { fixture, page } = await builder({ one }, { id: 'rep1' });
		expect(one).toHaveBeenCalledWith('rep1');
		expect([page.dataset(), page.columns(), page.groupBy(), page.totals(), page.sort()]).toEqual([
			'invoices',
			['city', 'taxable'],
			['city'],
			['taxable'],
			{ field: 'taxable', direction: 'desc' },
		]);
		expect(page.filters()).toEqual(SAVED.spec.filters);
		expect(page.filters()[0]?.values).not.toBe(SAVED.spec.filters[0]?.values);
		expect([page.preset(), page.range(), page.moving()]).toEqual([
			'last_month',
			accountsRange({ period: 'last_month' }),
			true,
		]);
		expect([page.name(), page.folder(), page.openTo(), page.roleIds()]).toEqual([
			'Sales by city',
			'Sales',
			'roles',
			['role1'],
		]);
		expect(el(fixture, '#report_delete')).not.toBeNull();
		page.name.set('Changed here');
		await page.definition.refetch();
		await settle(fixture);
		expect(page.name()).toBe('Changed here');
	});

	it('keeps the days saved when its period does not move, and offers no delete for a built-in one', async () => {
		const { fixture, page } = await builder(
			{ one: vi.fn(() => of({ ...SAVED, periodPreset: null, createdBy: null })) },
			{ id: 'rep2' },
		);
		expect([page.preset(), page.range(), page.moving()]).toEqual([
			null,
			{ from: '2026-10-01', to: '2026-10-31' },
			false,
		]);
		expect(el(fixture, '#report_delete')).toBeNull();
	});

	it('deletes it and goes back to the library, or names the refusal', async () => {
		const removed = await builder({}, { id: 'rep1' });
		const dropped = vi.spyOn(removed.queries, 'removeQueries');
		(el(removed.fixture, '#report_delete') as HTMLButtonElement).click();
		await settle(removed.fixture);
		expect(removed.calls.remove).toHaveBeenCalledWith('rep1');
		// The deleted report's query goes first, so the list refresh doesn't fetch it again before leaving.
		expect(dropped).toHaveBeenCalledWith({ queryKey: ['reports', 'saved', 'rep1'] });
		expect(dropped.mock.invocationCallOrder[0]).toBeLessThan(
			removed.invalidate.mock.invocationCallOrder.at(-1) ?? 0,
		);
		expect(removed.invalidate).toHaveBeenCalledWith({ queryKey: ['reports'] });
		expect(removed.notifier.showSuccess).toHaveBeenCalledWith('report_deleted');
		expect(removed.navigate).toHaveBeenCalledWith(['/accounts/reports']);

		const refused = await builder(
			{ remove: vi.fn(() => throwError(() => refusal('report_definition_not_yours'))) },
			{ id: 'rep1' },
		);
		await refused.page.remove();
		expect(refused.notifier.showError).toHaveBeenCalledWith(
			'Only the person who saved it can change or delete it.',
		);
		expect(refused.page.busy()).toBe(false);

		const fresh = await builder();
		await fresh.page.remove();
		expect(fresh.calls.remove).not.toHaveBeenCalled();
	});
});

describe('saving as a template (V2)', () => {
	it('fills the default folder, opens to chosen roles, and saves a new report then opens it', async () => {
		const { fixture, page, opened, calls, notifier, invalidate, navigate } = await builder();
		(el(fixture, '#report_save') as HTMLButtonElement).click();
		expect(page.folder()).toBe('Saved by you');
		const popup = opened[0] as Opened;
		const redraw = () => popup.view.detectChanges();
		const confirm = modal('#report_save_confirm') as HTMLButtonElement;
		expect(confirm.disabled).toBe(true);
		pick(modal('#report_name'), '  November sales  ', 'input');
		redraw();
		expect(confirm.disabled).toBe(false);
		expect(document.querySelectorAll('.rb-test-modal input[type="radio"]')).toHaveLength(3);
		(modal('#report_open_roles') as HTMLInputElement).dispatchEvent(new Event('change'));
		expect(page.openTo()).toBe('roles');
		await settle(fixture);
		redraw();
		expect(confirm.disabled).toBe(true);
		const roles = () =>
			([...document.querySelectorAll('.rb-test-modal input[type="checkbox"]')] as HTMLInputElement[]).filter(
				(box) => box.id !== 'report_moving',
			);
		expect(roles()).toHaveLength(2);
		roles()[0]?.dispatchEvent(new Event('change'));
		roles()[1]?.dispatchEvent(new Event('change'));
		page.toggleRole('role2');
		expect(page.roleIds()).toEqual(['role1']);
		redraw();
		expect(confirm.disabled).toBe(false);
		const moving = modal('#report_moving') as HTMLInputElement;
		expect(moving.disabled).toBe(false);
		confirm.click();
		await settle(fixture);
		expect(calls.create).toHaveBeenCalledWith({
			name: 'November sales',
			folder: 'Saved by you',
			spec: page.spec(),
			periodPreset: 'this_month',
			...accountsRange({ period: 'this_month' }),
			openTo: 'roles',
			roleIds: ['role1'],
		});
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ['reports'] });
		expect(notifier.showSuccess).toHaveBeenCalledWith('report_saved');
		expect(popup.close).toHaveBeenCalled();
		expect(navigate).toHaveBeenCalledWith(['/accounts/reports/saved', 'rep9']);
		(modal('.btn-close') as HTMLButtonElement).click();
		expect(popup.dismiss).toHaveBeenCalled();
	});

	it('keeps the days when the period does not move, and keeps a folder already named', async () => {
		const { fixture, page, opened, calls } = await builder();
		page.setPeriod({ period: 'custom', from: '2026-10-01', to: '2026-10-15' });
		page.folder.set('Mine');
		page.name.set('October first half');
		(el(fixture, '#report_save') as HTMLButtonElement).click();
		expect(page.folder()).toBe('Mine');
		const popup = opened[0] as Opened;
		popup.view.detectChanges();
		expect((modal('#report_moving') as HTMLInputElement).disabled).toBe(true);
		page.setPeriod({ period: 'last_month' });
		popup.view.detectChanges();
		(modal('#report_moving') as HTMLInputElement).dispatchEvent(new Event('change'));
		expect(page.moving()).toBe(false);
		await page.save();
		expect(calls.create).toHaveBeenCalledWith(
			expect.objectContaining({ periodPreset: null, openTo: 'me', roleIds: [], folder: 'Mine' }),
		);
	});

	it('updates a saved report with its version without leaving it, and names a refusal', async () => {
		const saved = await builder({}, { id: 'rep1' });
		await saved.page.save();
		expect(saved.calls.update).toHaveBeenCalledWith(
			'rep1',
			expect.objectContaining({ version: 3, roleIds: ['role1'] }),
		);
		expect(saved.navigate).not.toHaveBeenCalled();

		// One that nobody has is not saved over, and no other is made in its place.
		const gone = await builder({ one: vi.fn(() => throwError(() => nobodyHasIt)) }, { id: 'rep1' });
		await gone.page.save();
		expect(gone.calls.update).not.toHaveBeenCalled();
		expect(gone.calls.create).not.toHaveBeenCalled();

		const refused = await builder({ create: vi.fn(() => throwError(() => refusal('report_roles_needed'))) });
		await refused.page.save();
		expect(refused.notifier.showError).toHaveBeenCalledWith('Pick at least one role.');
		// The sentence of a field check is never put after the page's own word key.
		const checked = await builder({ create: vi.fn(() => throwError(() => refusal('Too long'))) });
		await checked.page.save();
		expect(checked.notifier.showError).toHaveBeenCalledWith('The report could not be worked out.');
		const failed = await builder({ create: vi.fn(() => throwError(() => new Error('down'))) });
		await failed.page.save();
		expect(failed.notifier.showError).toHaveBeenCalledWith('The report could not be worked out.');
		expect(failed.page.busy()).toBe(false);
	});
});

describe('a new report’s first columns, filled once', () => {
	it('leaves the list empty when every column is removed, instead of filling it again', async () => {
		const { fixture, page } = await builder();
		expect(page.columns()).toHaveLength(5);
		for (const key of [...page.columns()]) page.removeColumn(key);
		await settle(fixture);
		await page.catalogue.refetch();
		await settle(fixture);
		expect(page.columns()).toEqual([]);
	});

	it('starts with no columns, and does not loop, when the data asked for has no fields or is not in the catalogue', async () => {
		const empty = await builder(
			{ catalogue: vi.fn(() => of({ ...CATALOGUE, invoiceLines: [] })) },
			{ data: 'invoiceLines' },
		);
		expect([empty.page.dataset(), empty.page.columns()]).toEqual(['invoiceLines', []]);
		const missing = await builder({ catalogue: vi.fn(() => of({ invoiceLines: CATALOGUE.invoiceLines })) });
		expect([missing.page.dataset(), missing.page.columns()]).toEqual(['invoices', []]);
	});

	it('fills nothing for a saved report', async () => {
		const { page } = await builder({ one: vi.fn(() => throwError(() => nobodyHasIt)) }, { id: 'rep1' });
		expect(page.columns()).toEqual([]);
	});
});

describe('downloading the whole report', () => {
	it('runs every row and saves a spreadsheet named after the report, or “report”', async () => {
		const { fixture, page, calls } = await builder({ run: vi.fn(() => of({ ...TABLE, truncated: false })) });
		// EX1: the Export menu runs the report through the same code; the CSV still writes it.
		expect(await page.exportSource()).toMatchObject({ area: 'accounts', total: { sums: [2] } });
		await page.download();
		await settle(fixture);
		const { from, to } = page.range();
		expect(calls.run).toHaveBeenLastCalledWith({ spec: page.spec(), from, to, preview: false });
		expect(vi.mocked(downloadCsv).mock.lastCall).toEqual([
			`report_${from}_${to}.csv`,
			['report_field_number', 'report_field_date', 'report_field_taxable'],
			[
				['INV/26-27/000001', '2026-11-02', 1_180],
				['INV/26-27/000002', null, -50],
				[null, null, 1_130],
			],
			{ total: { sums: [2] } },
		]);
		page.name.set('Sales');
		await page.download();
		expect(vi.mocked(downloadCsv).mock.lastCall?.[0]).toBe(`Sales_${from}_${to}.csv`);
	});

	it('refuses a report of more rows than a run gives, instead of a file with some of them', async () => {
		vi.mocked(downloadCsv).mockClear();
		const { page, notifier } = await builder({ run: vi.fn(() => of({ ...TABLE, truncated: true })) });
		expect(await page.exportSource()).toBeNull();
		await page.download();
		expect(downloadCsv).not.toHaveBeenCalled();
		expect(notifier.showError).toHaveBeenLastCalledWith('Too many entries for one report; pick a shorter period.');
	});

	it('names the refusal when the report cannot run', async () => {
		const run = vi
			.fn()
			.mockReturnValueOnce(of(TABLE))
			.mockReturnValue(throwError(() => refusal('report_field_unknown:colour')));
		const { page, notifier } = await builder({ run });
		await page.download();
		expect(notifier.showError).toHaveBeenCalledWith(
			"A column isn't in this data any more. Remove it and try again.",
		);
		expect(page.busy()).toBe(false);
	});
});

describe('a starting audit report (brief 26 AU2)', () => {
	it('is never changed: saving it makes the person’s own copy and opens it, or names the refusal', async () => {
		const starting = { ...SAVED, id: 'rpt_audit_logins', createdBy: null };
		const { page, calls, navigate, notifier } = await builder(
			{ one: vi.fn(() => of(starting)) },
			{ id: 'rpt_audit_logins' },
		);
		await page.save();
		expect(calls.update).not.toHaveBeenCalled();
		expect(calls.create).toHaveBeenCalledWith(expect.not.objectContaining({ version: expect.anything() }));
		expect(navigate).toHaveBeenCalledWith(['/accounts/reports/saved', 'rep9']);
		expect(notifier.showSuccess).toHaveBeenCalledWith('report_saved');
		calls.create.mockReturnValueOnce(throwError(() => refusal('report_audit_not_allowed')));
		await page.save();
		expect(notifier.showError).toHaveBeenCalledWith('Audit reports need permission to see the audit trail.');
		const builtIn = await builder(
			{ update: vi.fn(() => throwError(() => refusal('report_definition_built_in'))) },
			{ id: 'rep1' },
		);
		await builtIn.page.save();
		expect(builtIn.notifier.showError).toHaveBeenCalledWith(
			'A starting report can’t be changed or deleted; save it as your own copy.',
		);
	});
});

describe('conditions in groups of all, any or none (brief 26 N9)', () => {
	const groupRows = (fixture: { nativeElement: HTMLElement }, gi: number) =>
		all(el(fixture, `#report_group_${gi}`) as HTMLElement, '.d-flex').filter(
			(d) => listsNamed(d, 'report_filter_field').length,
		);

	it('offers each kind of field its own tests, keeps only conditions worth sending, and splits lists at commas', () => {
		expect(OPS_BY_TYPE.date).toEqual([
			'is',
			'gt',
			'lt',
			'between',
			'lastDays',
			'thisMonth',
			'prevMonth',
			'empty',
			'notEmpty',
		]);
		expect(VALUELESS_OPS).toEqual(['empty', 'notEmpty', 'thisMonth', 'prevMonth']);
		expect([
			keptFilter({ field: 'city', op: 'empty', values: [] }),
			keptFilter({ field: 'city', op: 'is', values: [''] }),
			keptFilter({ field: 'city', op: 'is', values: ['Barasat'] }),
		]).toEqual([true, false, true]);
		for (const op of ['in', 'notIn', 'between', 'notBetween', 'timeBetween'] as const)
			expect(filterValues(op, ' a , , b ')).toEqual(['a', 'b']);
		expect(filterValues('contains', ' a, b ')).toEqual(['a, b']);
	});

	it('gives a field the tests of its kind, text for one not known, and a time of day “between two times” too', async () => {
		const { page } = await builder();
		expect([page.opsFor('city'), page.opsFor('taxable'), page.opsFor('date'), page.opsFor('nowhere')]).toEqual([
			OPS_BY_TYPE.text,
			OPS_BY_TYPE.money,
			OPS_BY_TYPE.date,
			OPS_BY_TYPE.text,
		]);
		expect(page.opsFor('time')).toEqual([...OPS_BY_TYPE.text, 'timeBetween']);
		expect([
			page.valueless('empty'),
			page.valueless('is'),
			page.compares('notSameAs'),
			page.compares('is'),
		]).toEqual([true, false, true, false]);
	});

	it('joins the report’s own conditions by all, any or none, compares a field with another, and asks no value of a valueless test', async () => {
		const { fixture, page, calls } = await builder();
		pick(el(fixture, '#report_match'), 'none');
		expect(page.match()).toBe('none');
		(el(fixture, '#report_add_filter') as HTMLButtonElement).click();
		await settle(fixture);
		const row = () =>
			all(card(fixture, 'report_step_filters'), '.d-flex').filter(
				(d) => listsNamed(d, 'report_filter_field').length,
			)[0] as HTMLElement;
		pick(all(row(), 'select2')[1], 'sameAs');
		await settle(fixture);
		const compare = all(row(), 'select2')[2] as HTMLElement;
		// A blank first choice, then every field of the data.
		expect(optionsOf(compare).map((o) => o.value)).toEqual(['', ...CATALOGUE.invoices.map((f) => f.key)]);
		pick(compare, 'customer');
		expect(page.filters()[0]).toEqual({ field: 'number', op: 'sameAs', values: ['customer'] });
		expect(all(row(), 'input.form-control')).toHaveLength(0);
		page.setFilter(0, { op: 'empty', values: [] });
		await settle(fixture);
		expect([all(row(), 'input.form-control').length, all(row(), 'select2').length]).toEqual([0, 2]);
		page.setFilter(0, { op: 'notBetween', values: [''] });
		await settle(fixture);
		expect((all(row(), 'input.form-control')[0] as HTMLInputElement).placeholder).toBe('report_values_commas');
		page.setFilter(0, { op: 'empty', values: [] });
		await settle(fixture);
		expect(calls.run).toHaveBeenLastCalledWith(
			expect.objectContaining({
				spec: expect.objectContaining({
					match: 'none',
					filters: [{ field: 'number', op: 'empty', values: [] }],
				}),
			}),
		);
	});

	it('adds groups of conditions with their own join, edits and removes their conditions, and drops an empty group', async () => {
		const { fixture, page } = await builder();
		(el(fixture, '#report_add_group') as HTMLButtonElement).click();
		await settle(fixture);
		expect(page.groups()).toEqual([{ match: 'any', filters: [{ field: 'number', op: 'is', values: [''] }] }]);
		// A group with nothing typed yet is left out of the report.
		expect(page.spec().groups).toEqual([]);
		const groupSelect = all(el(fixture, '#report_group_0') as HTMLElement, 'select2')[0] as HTMLElement;
		expect(chosenIn(groupSelect)).toBe('any');
		pick(groupSelect, 'all');
		(el(fixture, '#report_group_add_filter_0') as HTMLButtonElement).click();
		await settle(fixture);
		const [first, second] = groupRows(fixture, 0) as [HTMLElement, HTMLElement];
		pick(all(first, 'select2')[0], 'city');
		pick(all(first, 'select2')[1], 'in');
		await settle(fixture);
		const values = all(groupRows(fixture, 0)[0] as HTMLElement, 'input.form-control')[0] as HTMLInputElement;
		expect(values.placeholder).toBe('report_values_commas');
		pick(values, 'Kolkata, Barasat', 'input');
		pick(all(second, 'select2')[1], 'notSameAs');
		await settle(fixture);
		pick(all(groupRows(fixture, 0)[1] as HTMLElement, 'select2')[2], 'customer');
		expect(page.groups()[0]).toEqual({
			match: 'all',
			filters: [
				{ field: 'city', op: 'in', values: ['Kolkata', 'Barasat'] },
				{ field: 'number', op: 'notSameAs', values: ['customer'] },
			],
		});
		page.setGroupFilter(0, 1, { op: 'thisMonth', values: [] });
		await settle(fixture);
		expect(all(groupRows(fixture, 0)[1] as HTMLElement, 'input.form-control')).toHaveLength(0);
		page.setGroupFilter(0, 1, { op: 'is', values: [''] });
		await settle(fixture);
		expect((all(groupRows(fixture, 0)[1] as HTMLElement, 'input.form-control')[0] as HTMLInputElement).placeholder).toBe(
			'report_value',
		);
		page.addGroup();
		expect(page.spec().groups).toEqual([
			{ match: 'all', filters: [{ field: 'city', op: 'in', values: ['Kolkata', 'Barasat'] }] },
		]);
		// Unknown groups and conditions are left alone.
		page.typedIn(9, 0, 'x');
		page.typedIn(0, 9, 'x');
		expect(page.groups()).toHaveLength(2);
		const removeFilter = all(groupRows(fixture, 0)[1] as HTMLElement, 'button').at(-1) as HTMLButtonElement;
		expect(removeFilter.title).toBe('report_remove_filter');
		removeFilter.click();
		expect(page.groups()[0]?.filters).toHaveLength(1);
		await settle(fixture);
		const removeGroup = el(fixture, '#report_group_1 button[title="report_remove_group"]') as HTMLButtonElement;
		removeGroup.click();
		expect(page.groups()).toHaveLength(1);
	});

	it('keeps a group that holds only groups of its own, and adds nothing to a dataset without fields', async () => {
		const { page } = await builder();
		page.groups.set([
			{
				match: 'none',
				filters: [],
				groups: [{ match: 'any', filters: [{ field: 'city', op: 'empty', values: [] }] }],
			},
		]);
		expect(page.spec().groups).toHaveLength(1);
		page.setDataset('ledgerLines');
		expect([page.match(), page.groups()]).toEqual(['all', []]);
		page.addGroup();
		page.groups.set([{ match: 'any', filters: [] }]);
		page.addGroupFilter(0);
		expect(page.groups()).toEqual([{ match: 'any', filters: [] }]);
	});

	it('opens a saved report with its join and its groups (copied), or all and none for one saved before groups', async () => {
		const groups = [
			{ match: 'any' as const, filters: [{ field: 'city', op: 'is' as const, values: ['Barasat'] }] },
		];
		const saved = await builder(
			{ one: vi.fn(() => of({ ...SAVED, spec: { ...SAVED.spec, match: 'any', groups } })) },
			{ id: 'rep1' },
		);
		expect([saved.page.match(), saved.page.groups()]).toEqual(['any', groups]);
		expect(saved.page.groups()[0]).not.toBe(groups[0]);
		const older = await builder({}, { id: 'rep1' });
		expect([older.page.match(), older.page.groups()]).toEqual(['all', []]);
	});
});
