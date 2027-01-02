import { Component, computed, DOCUMENT, effect, inject, signal, type TemplateRef } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom, map } from 'rxjs';

import { refusalSentence, refusalWords } from '@core/accounts/books-refusal';
import {
	INSIGHT_REPORT_AREAS,
	INSIGHT_REPORT_SOURCES,
	REPORT_BUCKETS,
	REPORT_COST_FIELDS,
	aggregatesFor,
	alignRows,
	behindSpec,
	chartThisParams,
	pivotHead,
	pivotPart,
	withConditions,
} from '@core/accounts/insight-reports';
import { REPORT_KEYS, ReportsGateway } from '@core/accounts/reports.gateway';
import { AdminRolesGateway } from '@core/admin-roles/admin-roles.gateway';
import { ChartTokensStore, inkOn } from '@core/insights/chart-tokens';
import { INSIGHT_KEYS, InsightsGateway } from '@core/insights/insights.gateway';
import { ExportRefusal } from '@core/lists/every-row';
import { downloadCsv, shortDate } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { askAgain, openedByQuery } from '@core/state/opened-record';
import { NotificationService } from '@data-access/services/notification.service';
import { rupees } from '@features/accounts/ledger-helpers';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { WholeNumbersPipe } from '@shared/pipes/whole-numbers.pipe';
import { ExportMenu, type CsvWriter, type ExportCut, type ExportSource } from '@shared/ui/export-menu/export-menu';
import { InsMenu, type InsMenuItem } from '@shared/ui/ins-menu/ins-menu';
import {
	ACCOUNTS_PRESETS,
	PeriodPicker,
	type PeriodChoice,
	type PeriodPreset,
} from '@shared/ui/period-picker/period-picker';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { RecordMissing } from '@shared/ui/record-missing/record-missing';

import { accountsRange } from '../accounts-period';

import type {
	ReportAggregate,
	ReportBucket,
	ReportDataset,
	ReportDefinition,
	ReportFieldType,
	ReportFilter,
	ReportMatch,
	ReportSpecInput,
	ReportTable,
} from '@saha-textile/contracts';

export const REPORT_DATASETS: readonly ReportDataset[] = ['invoices', 'invoiceLines', 'ledgerLines'];
export const FILTER_OPS: readonly ReportFilter['op'][] = ['is', 'isNot', 'in', 'contains', 'gt', 'lt', 'between'];

/** Brief 26 N9 (approved 2026-11-27): the tests each kind of field offers. */
export const OPS_BY_TYPE: Readonly<Record<ReportFieldType, readonly ReportFilter['op'][]>> = {
	text: [
		'is',
		'isNot',
		'in',
		'notIn',
		'contains',
		'notContains',
		'startsWith',
		'endsWith',
		'empty',
		'notEmpty',
		'sameAs',
		'notSameAs',
	],
	number: ['is', 'isNot', 'gt', 'gte', 'lt', 'lte', 'between', 'notBetween', 'empty', 'notEmpty'],
	money: ['is', 'isNot', 'gt', 'gte', 'lt', 'lte', 'between', 'notBetween', 'empty', 'notEmpty'],
	percent: ['is', 'isNot', 'gt', 'gte', 'lt', 'lte', 'between', 'notBetween', 'empty', 'notEmpty'],
	date: ['is', 'gt', 'lt', 'between', 'lastDays', 'thisMonth', 'prevMonth', 'empty', 'notEmpty'],
};
/** N9: tests that need no value typed. */
export const VALUELESS_OPS: readonly ReportFilter['op'][] = ['empty', 'notEmpty', 'thisMonth', 'prevMonth'];
/** N9: tests that take several values, typed with commas between. */
const LIST_OPS: readonly ReportFilter['op'][] = ['in', 'notIn', 'between', 'notBetween', 'timeBetween'];

/** N9: a group of conditions as the builder edits it (deeper groups kept as they were saved). */
export interface GroupForm {
	match: ReportMatch;
	filters: ReportFilter[];
	groups?: GroupForm[];
}

/** N9: a condition worth sending: one that needs no value, or has one. */
export const keptFilter = (f: ReportFilter) => VALUELESS_OPS.includes(f.op) || f.values.some((v) => v !== '');

/** A cell as the table shows it. */
export function cellText(value: string | number | null, type: ReportFieldType): string {
	if (value === null || value === '') return '—';
	if (type === 'money') return `${Number(value) < 0 ? '−' : ''}${rupees(Number(value))}`;
	if (type === 'percent') return `${value}%`;
	if (type === 'date') return shortDate(String(value));
	return String(value);
}

/** A filter's typed values: several for "in" and "between", split at commas; one otherwise. */
export function filterValues(op: ReportFilter['op'], typed: string): string[] {
	return LIST_OPS.includes(op)
		? typed
				.split(',')
				.map((v) => v.trim())
				.filter(Boolean)
		: [typed.trim()];
}

/** The table as a spreadsheet file: money in rupees, everything else as shown. */
export function tableCsv(
	table: ReportTable,
	label: (key: string) => string,
	spec: Pick<ReportSpecInput, 'groupBy' | 'aggregates'>,
): { header: string[]; rows: (string | number | null)[][]; cut: ExportCut } {
	const out = (value: string | number | null, type: ReportFieldType) =>
		value === null ? null : type === 'money' ? Number(value) / 100 : value;
	return {
		header: table.columns.map((c) => label(c.key)),
		rows: [
			...table.rows.map((row) => row.map((v, i) => out(v, (table.columns[i] as { type: ReportFieldType }).type))),
			table.totals.map((v, i) => out(v, (table.columns[i] as { type: ReportFieldType }).type)),
		],
		cut: {
			// Under several groupings the rows of the first one stay together.
			...((spec.groupBy ?? []).length > 1 ? { groups: table.rows.map((row) => String(row[0])) } : {}),
			// A percentage, an average or a highest value of a part is not the sum of its rows.
			total: {
				sums: table.columns.flatMap(({ key, type }, i) =>
					table.totals[i] !== null && type !== 'percent' && (spec.aggregates?.[key] ?? 'sum') === 'sum'
						? [i]
						: [],
				),
			},
		},
	};
}

/**
 * The report builder (accounts brief V1, V2): pick the data and period, the columns, filters, groups, totals and sort;
 * the preview follows. Save as template keeps the choices (never the figures), who can open it and whether the period
 * moves. A saved report opens here with its choices.
 */
@Component({
	selector: 'app-report-builder-page',
	imports: [
		WholeNumbersPipe,
		PageWrapper,
		TranslocoModule,
		FormsModule,
		PeriodPicker,
		ExportMenu,
		InsMenu,
		ReadFailed,
		RecordMissing,
		Select2,
		Select2OptionDirective,
	],
	templateUrl: './report-builder-page.html',
})
export class ReportBuilderPage {
	private readonly gateway = inject(ReportsGateway);
	private readonly roles = inject(AdminRolesGateway);
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly modals = inject(NgbModal);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);
	private readonly auth = inject(AuthStore);
	private readonly insights = inject(InsightsGateway);
	private readonly colours = inject(ChartTokensStore);
	private readonly page = inject(DOCUMENT);

	/** B3: the sales, stock, purchase and shipment sources join the list for those who see Insights › Reports. */
	readonly insightAccess = injectQuery(() => ({
		queryKey: INSIGHT_KEYS.access,
		queryFn: () => firstValueFrom(this.insights.access()),
		enabled: this.auth.permissions().includes('insights.index'),
	}));
	readonly datasets = computed<readonly ReportDataset[]>(() => {
		if (!this.insightAccess.data()?.tabs.includes('reports')) return REPORT_DATASETS;
		// Each source also needs its own area (orders, customers, stock or purchases).
		const mine = this.auth.permissions();
		return [
			...REPORT_DATASETS,
			...INSIGHT_REPORT_SOURCES.filter((d) => mine.includes(INSIGHT_REPORT_AREAS[d] as string)),
		];
	});
	readonly aggregatesFor = aggregatesFor;
	readonly bucketChoices = REPORT_BUCKETS;
	readonly ops = FILTER_OPS;
	/** N9: how the report's own conditions join, and its groups. */
	readonly match = signal<ReportMatch>('all');
	readonly groups = signal<GroupForm[]>([]);
	readonly matches: readonly ReportMatch[] = ['all', 'any', 'none'];

	/** N9: the tests a field offers, by its kind; a time of day also offers "between two times". */
	opsFor(key: string): readonly ReportFilter['op'][] {
		const type = this.fields().find((f) => f.key === key)?.type ?? 'text';
		return key === 'time' ? [...OPS_BY_TYPE.text, 'timeBetween'] : OPS_BY_TYPE[type];
	}

	readonly valueless = (op: ReportFilter['op']) => VALUELESS_OPS.includes(op);
	readonly compares = (op: ReportFilter['op']) => op === 'sameAs' || op === 'notSameAs';

	addGroup(): void {
		const first = this.fields()[0];
		if (first)
			this.groups.update((list) => [
				...list,
				{ match: 'any', filters: [{ field: first.key, op: 'is', values: [''] }] },
			]);
	}

	removeGroup(index: number): void {
		this.groups.update((list) => list.filter((_, i) => i !== index));
	}

	private patchGroup(index: number, change: (g: GroupForm) => GroupForm): void {
		this.groups.update((list) => list.map((g, i) => (i === index ? change(g) : g)));
	}

	setGroupMatch(index: number, match: ReportMatch): void {
		this.patchGroup(index, (g) => ({ ...g, match }));
	}

	addGroupFilter(index: number): void {
		const first = this.fields()[0];
		if (first)
			this.patchGroup(index, (g) => ({
				...g,
				filters: [...g.filters, { field: first.key, op: 'is', values: [''] }],
			}));
	}

	setGroupFilter(index: number, at: number, patch: Partial<ReportFilter>): void {
		this.patchGroup(index, (g) => ({
			...g,
			filters: g.filters.map((f, i) => (i === at ? { ...f, ...patch } : f)),
		}));
	}

	removeGroupFilter(index: number, at: number): void {
		this.patchGroup(index, (g) => ({ ...g, filters: g.filters.filter((_, i) => i !== at) }));
	}

	typedIn(index: number, at: number, text: string): void {
		const filter = this.groups()[index]?.filters[at];
		if (filter) this.setGroupFilter(index, at, { values: filterValues(filter.op, text) });
	}
	readonly presets = ACCOUNTS_PRESETS;
	readonly cell = cellText;
	readonly id = toSignal(this.route.paramMap.pipe(map((p) => p.get('id'))), { initialValue: null });
	private readonly asked = toSignal(this.route.queryParamMap.pipe(map((p) => p.get('data'))), { initialValue: null });

	readonly dataset = signal<ReportDataset>('invoices');
	readonly columns = signal<string[]>([]);
	readonly filters = signal<ReportFilter[]>([]);
	readonly groupBy = signal<string[]>([]);
	readonly totals = signal<string[]>([]);
	readonly sort = signal<{ field: string; direction: 'asc' | 'desc' } | null>(null);
	/** B3: how each value column is summed up (sum when not set), date groups, and the Columns shelf. */
	readonly aggregates = signal<Record<string, ReportAggregate>>({});
	readonly buckets = signal<Record<string, ReportBucket>>({});
	readonly pivot = signal<string | null>(null);
	readonly heat = signal(true);
	readonly preset = signal<PeriodPreset | null>('this_month');
	readonly range = signal(accountsRange({ period: 'this_month' }));
	readonly busy = signal(false);
	private loaded = false;
	/** A new report's first columns are filled once: removing them all later leaves the list empty. */
	private started = false;

	readonly catalogue = injectQuery(() => ({
		queryKey: REPORT_KEYS.catalogue,
		queryFn: () => firstValueFrom(this.gateway.catalogue()),
	}));
	readonly definition = injectQuery(() => ({
		queryKey: REPORT_KEYS.one(this.id() ?? ''),
		queryFn: () => firstValueFrom(this.gateway.one(this.id() as string)),
		enabled: !!this.id(),
		retry: askAgain,
	}));
	/** The saved report in the address: the builder's own starting choices must not be saved over it. */
	readonly savedReport = openedByQuery(() => !!this.id(), this.definition);
	readonly fields = computed(() => {
		const fields = this.catalogue.data()?.[this.dataset()] ?? [];
		// B3: what goods cost is offered only to those who may see it (the API leaves it empty for anyone else).
		return INSIGHT_REPORT_SOURCES.includes(this.dataset()) && !this.auth.permissions().includes('stock.cost')
			? fields.filter((f) => !REPORT_COST_FIELDS.includes(f.key))
			: fields;
	});
	readonly summable = computed(() => this.fields().filter((f) => f.summable && this.columns().includes(f.key)));
	readonly spec = computed<ReportSpecInput>(() => ({
		dataset: this.dataset(),
		columns: this.columns(),
		filters: this.filters().filter(keptFilter),
		match: this.match(),
		groups: this.groups()
			.map((g) => ({ ...g, filters: g.filters.filter(keptFilter) }))
			.filter((g) => g.filters.length || g.groups?.length),
		groupBy: this.groupBy(),
		totals: this.totals(),
		sort: this.sort(),
		aggregates: this.aggregates(),
		buckets: this.buckets(),
		pivot: this.pivot(),
	}));
	/** Why the preview could not be worked out, in the person's words (a shared report from an area they can't see). */
	readonly previewProblem = computed(
		() => refusalWords(this.preview.error(), 'report_problem_', (key) => this.transloco.translate(key)).key,
	);
	readonly preview = injectQuery(() => {
		const run = { spec: this.spec(), ...this.range(), preview: true };
		return {
			queryKey: REPORT_KEYS.run(run),
			queryFn: () => firstValueFrom(this.gateway.run(run)),
			enabled: this.columns().length > 0,
		};
	});

	// Save as template (V2).
	readonly name = signal('');
	readonly folder = signal('');
	readonly openTo = signal<'me' | 'roles' | 'all'>('me');
	readonly roleIds = signal<string[]>([]);
	readonly moving = signal(true);
	private saveModal: NgbModalRef | null = null;
	readonly roleList = injectQuery(() => ({
		queryKey: ['admin-roles'],
		queryFn: () => firstValueFrom(this.roles.list()),
		enabled: this.openTo() === 'roles',
	}));

	constructor() {
		// A new report starts on the data asked for (from the library), with its first columns, once.
		effect(() => {
			const fields = this.catalogue.data();
			if (!fields || this.id() || this.started) return;
			this.started = true;
			const asked = this.asked();
			if (asked && ([...REPORT_DATASETS, ...INSIGHT_REPORT_SOURCES] as readonly string[]).includes(asked))
				this.dataset.set(asked as ReportDataset);
			this.columns.set((fields[this.dataset()] ?? []).slice(0, 5).map((f) => f.key));
		});
		// A saved report opens with its choices; a moving period is worked out again for today.
		effect(() => {
			const d = this.definition.data();
			if (!d || this.loaded) return;
			this.loaded = true;
			this.open(d);
		});
	}

	open(d: ReportDefinition): void {
		this.dataset.set(d.spec.dataset);
		this.columns.set([...d.spec.columns]);
		this.filters.set(d.spec.filters.map((f) => ({ ...f, values: [...f.values] })));
		this.match.set(d.spec.match ?? 'all');
		this.groups.set(structuredClone(d.spec.groups ?? []) as GroupForm[]);
		this.groupBy.set([...d.spec.groupBy]);
		this.totals.set([...d.spec.totals]);
		this.sort.set(d.spec.sort);
		this.aggregates.set({ ...(d.spec.aggregates ?? {}) });
		this.buckets.set({ ...(d.spec.buckets ?? {}) });
		this.pivot.set(d.spec.pivot ?? null);
		this.preset.set((d.periodPreset as PeriodPreset | null) ?? null);
		this.range.set(
			d.periodPreset ? accountsRange({ period: d.periodPreset as PeriodPreset }) : { from: d.from, to: d.to },
		);
		this.name.set(d.name);
		this.folder.set(d.folder);
		this.openTo.set(d.openTo);
		this.roleIds.set([...d.roleIds]);
		this.moving.set(!!d.periodPreset);
	}

	/** A column's name; a pivot column is its figure and the value it is for. */
	label(key: string): string {
		const { field, value } = pivotPart(key);
		const name = this.transloco.translate(`report_field_${field}`);
		return value === null ? name : `${name} · ${value}`;
	}

	typeOf(key: string): ReportFieldType {
		return this.fields().find((f) => f.key === key)?.type ?? 'text';
	}

	setPeriod(choice: PeriodChoice): void {
		this.preset.set(choice.period === 'custom' ? null : choice.period);
		this.range.set(accountsRange(choice));
	}

	setDataset(dataset: ReportDataset): void {
		this.dataset.set(dataset);
		this.columns.set((this.catalogue.data()?.[dataset] ?? []).slice(0, 5).map((f) => f.key));
		this.filters.set([]);
		this.match.set('all');
		this.groups.set([]);
		this.groupBy.set([]);
		this.totals.set([]);
		this.sort.set(null);
		this.aggregates.set({});
		this.buckets.set({});
		this.pivot.set(null);
		this.opened.set(new Map());
	}

	addColumn(key: string): void {
		if (key && !this.columns().includes(key)) this.columns.update((list) => [...list, key]);
	}

	removeColumn(key: string): void {
		this.columns.update((list) => list.filter((k) => k !== key));
		this.totals.update((list) => list.filter((k) => k !== key));
		this.groupBy.update((list) => list.filter((k) => k !== key));
		if (this.sort()?.field === key) this.sort.set(null);
		this.aggregates.update(({ [key]: _gone, ...rest }) => rest);
		this.buckets.update(({ [key]: _gone, ...rest }) => rest);
		if (this.pivot() === key) this.pivot.set(null);
	}

	addFilter(): void {
		const first = this.fields()[0];
		if (first) this.filters.update((list) => [...list, { field: first.key, op: 'is', values: [''] }]);
	}

	setFilter(index: number, patch: Partial<ReportFilter>): void {
		this.filters.update((list) => list.map((f, i) => (i === index ? { ...f, ...patch } : f)));
	}

	removeFilter(index: number): void {
		this.filters.update((list) => list.filter((_, i) => i !== index));
	}

	typed(index: number, text: string): void {
		const filter = this.filters()[index];
		if (filter) this.setFilter(index, { values: filterValues(filter.op, text) });
	}

	/** Group by up to three fields, in order; an empty choice ends the list there. */
	setGroup(index: number, key: string): void {
		this.groupBy.update((list) => (key ? [...list.slice(0, index), key] : list.slice(0, index)));
		if (!this.groupBy().length || this.groupBy().includes(this.pivot() ?? '')) this.pivot.set(null);
		this.opened.set(new Map());
	}

	/* ---------------------------------------------------------------- B3 ---- */

	/** Value columns and how each can be summed up. */
	readonly figures = computed(() =>
		this.columns().filter(
			(c) => !this.groupBy().includes(c) && c !== this.pivot() && aggregatesFor(this.typeOf(c)).length,
		),
	);
	/** Columns the Columns shelf can spread over: words and dates not already grouped. */
	readonly pivotChoices = computed(() =>
		this.columns().filter((c) => !this.groupBy().includes(c) && ['text', 'date'].includes(this.typeOf(c))),
	);

	/** Sum is the default: choosing it (or nothing) takes the choice off. */
	setAggregate(key: string, aggregate: string): void {
		this.aggregates.update(({ [key]: _old, ...rest }) =>
			aggregate && aggregate !== 'sum' ? { ...rest, [key]: aggregate as ReportAggregate } : rest,
		);
	}

	/** A day is the default: choosing it takes the date group off. */
	setBucket(key: string, bucket: string): void {
		this.buckets.update(({ [key]: _old, ...rest }) =>
			bucket && bucket !== 'day' ? { ...rest, [key]: bucket as ReportBucket } : rest,
		);
	}

	/** Money and numbers add up unless told otherwise; words and dates show nothing when grouped unless counted. */
	numeric(key: string): boolean {
		return ['money', 'number'].includes(this.typeOf(key));
	}

	shownAggregate(key: string): string {
		return this.aggregates()[key] ?? (this.numeric(key) ? 'sum' : '');
	}

	/** The type rows opened under a kind's row, if it is open. */
	subRows(row: ReadonlyArray<string | number | null>): Array<Array<string | number | null>> | undefined {
		return this.opened().get(String(row[0]));
	}

	/** The Columns field spreads the figures; it is never one of them. */
	setPivot(key: string): void {
		this.pivot.set(key || null);
		this.aggregates.update(({ [key]: _old, ...rest }) => rest);
		this.opened.set(new Map());
	}

	/** The pivot table's two header rows, or null for a plain table. */
	readonly head = computed(() => {
		const table = this.preview.data();
		return table ? pivotHead(table) : null;
	});

	/** The largest number of each figure across its pivot columns, for the heat colours. */
	private readonly highest = computed(() => {
		const table = this.preview.data();
		const out = new Map<string, number>();
		table?.columns.forEach((column, index) => {
			const { field, value } = pivotPart(column.key);
			if (value === null) return;
			for (const row of table.rows)
				out.set(field, Math.max(out.get(field) ?? 0, Math.abs(Number(row[index] ?? 0))));
		});
		return out;
	});

	/** A pivot cell's heat: the one-hue ramp by its share of its figure's largest cell, with readable ink. */
	shade(key: string, value: string | number | null): { background: string; color: string } | null {
		const { field, value: column } = pivotPart(key);
		if (!this.heat() || column === null || typeof value !== 'number') return null;
		const top = this.highest().get(field) || 1;
		const fill = this.colours.tokens().q[
			Math.max(0, Math.min(6, Math.round((Math.abs(value) / top) * 6)))
		] as string;
		return { background: fill, color: inkOn(fill) };
	}

	/** ▸ opens a kind into its types, when the report is grouped by kind first and the data has types. */
	readonly canOpen = computed(() => this.groupBy()[0] === 'kind' && this.fields().some((f) => f.key === 'category'));
	readonly opened = signal(new Map<string, Array<Array<string | number | null>>>());

	async toggleOpen(row: ReadonlyArray<string | number | null>): Promise<void> {
		const kind = String(row[0]);
		const opened = new Map(this.opened());
		if (opened.delete(kind)) {
			this.opened.set(opened);
			return;
		}
		const spec = this.spec();
		const run = {
			spec: {
				...spec,
				columns: spec.columns.map((c) => (c === 'kind' ? 'category' : c)),
				groupBy: ['category', ...this.groupBy().slice(1)],
				...withConditions(spec, [{ field: 'kind', op: 'is', values: [kind] }]),
			},
			...this.range(),
			preview: true,
		};
		try {
			const sub = await firstValueFrom(this.gateway.run(run));
			this.opened.set(new Map(this.opened()).set(kind, alignRows(this.preview.data() as ReportTable, sub)));
		} catch (error) {
			this.problem(error);
		}
	}

	/** Right-click a number: a menu offering the rows behind it. */
	readonly menu = signal<{ x: number; y: number; row: ReadonlyArray<string | number | null>; key: string } | null>(
		null,
	);
	readonly menuItems: InsMenuItem[] = [{ key: 'behind', icon: 'ri-list-check-2', label: 'report_rows_behind' }];
	readonly behind = signal<ReportTable | null>(null);
	private behindModal: NgbModalRef | null = null;

	openMenu(event: MouseEvent, row: ReadonlyArray<string | number | null>, index: number): void {
		const table = this.preview.data() as ReportTable;
		if (!this.groupBy().length || index < this.groupBy().length || typeof row[index] !== 'number') return;
		event.preventDefault();
		this.menu.set({ x: event.clientX, y: event.clientY, row, key: (table.columns[index] as { key: string }).key });
	}

	view(): { width: number; height: number } {
		const window = this.page.defaultView as Window;
		return { width: window.innerWidth, height: window.innerHeight };
	}

	async showBehind(template: TemplateRef<unknown>): Promise<void> {
		const menu = this.menu() as NonNullable<ReturnType<typeof this.menu>>;
		this.menu.set(null);
		const offersOrder = this.fields().some((f) => f.key === 'order');
		const run = { spec: behindSpec(this.spec(), menu.row, menu.key, offersOrder), ...this.range(), preview: true };
		try {
			this.behind.set(await firstValueFrom(this.gateway.run(run)));
			this.behindModal = this.modals.open(template, { size: 'xl', scrollable: true });
		} catch (error) {
			this.problem(error);
		}
	}

	closeBehind(): void {
		this.behindModal?.close();
		this.behind.set(null);
	}

	/** "Chart this": the same report in the Insights chart builder, for the same days. */
	readonly chartable = computed(() => chartThisParams(this.spec()));

	chartThis(): void {
		const params = this.chartable();
		if (!params) return;
		void this.router.navigate(['/insights', 'builder'], {
			queryParams: { ...params, preset: 'custom', ...this.range() },
		});
	}

	private problem(error: unknown): void {
		this.notifier.showError(refusalSentence(error, 'report_problem_', this.transloco));
	}

	toggleTotal(key: string): void {
		this.totals.update((list) => (list.includes(key) ? list.filter((k) => k !== key) : [...list, key]));
	}

	setSort(field: string, direction: 'asc' | 'desc'): void {
		this.sort.set(field ? { field, direction } : null);
	}

	toggleRole(id: string): void {
		this.roleIds.update((list) => (list.includes(id) ? list.filter((r) => r !== id) : [...list, id]));
	}

	openSave(template: TemplateRef<unknown>): void {
		if (!this.folder()) this.folder.set(this.transloco.translate('report_folder_default'));
		this.saveModal = this.modals.open(template, { centered: true });
	}

	async save(): Promise<void> {
		if (this.savedReport.waiting()) return;
		const write = {
			name: this.name().trim(),
			folder: this.folder().trim(),
			spec: this.spec(),
			periodPreset: this.moving() ? this.preset() : null,
			...this.range(),
			openTo: this.openTo(),
			roleIds: this.openTo() === 'roles' ? this.roleIds() : [],
		};
		this.busy.set(true);
		try {
			// A starting report (brief 26 AU2, no maker) is never changed: saving it makes the person's own copy.
			const opened = this.definition.data();
			const own = opened?.createdBy === null ? undefined : opened;
			const saved = await firstValueFrom(
				own ? this.gateway.update(own.id, { ...write, version: own.version }) : this.gateway.create(write),
			);
			await this.queries.invalidateQueries({ queryKey: REPORT_KEYS.all });
			this.notifier.showSuccess(this.transloco.translate('report_saved'));
			this.saveModal?.close();
			if (!own) void this.router.navigate(['/accounts/reports/saved', saved.id]);
		} catch (error) {
			this.problem(error);
		} finally {
			this.busy.set(false);
		}
	}

	async remove(): Promise<void> {
		const id = this.id();
		if (!id) return;
		this.busy.set(true);
		try {
			await firstValueFrom(this.gateway.remove(id));
			// The deleted report's own query would be fetched again (and fail, with retries) before leaving: drop it.
			this.queries.removeQueries({ queryKey: REPORT_KEYS.one(id) });
			await this.queries.invalidateQueries({ queryKey: REPORT_KEYS.all });
			this.notifier.showSuccess(this.transloco.translate('report_deleted'));
			void this.router.navigate(['/accounts/reports']);
		} catch (error) {
			this.problem(error);
		} finally {
			this.busy.set(false);
		}
	}

	/** EX1: the whole report for the Export menu, run by the same code as its CSV. */
	readonly exportSource = async (): Promise<ExportSource | null> => {
		let out: ExportSource | null = null;
		await this.download((fileName, header, rows, cut) => {
			out = {
				fileName,
				title: this.name() || this.transloco.translate('reports_title'),
				header,
				rows,
				area: 'accounts',
				...cut,
			};
		});
		return out;
	};

	/** Runs the whole report and saves it as a spreadsheet file; one of more rows than a run gives (5,000) is refused. */
	async download(save: CsvWriter = downloadCsv): Promise<void> {
		this.busy.set(true);
		try {
			const table = await firstValueFrom(
				this.gateway.run({ spec: this.spec(), ...this.range(), preview: false }),
			);
			if (table.truncated) throw new ExportRefusal('report_too_large');
			const { header, rows, cut } = tableCsv(table, (key) => this.label(key), this.spec());
			save(`${this.name() || 'report'}_${this.range().from}_${this.range().to}.csv`, header, rows, cut);
		} catch (error) {
			this.problem(error);
		} finally {
			this.busy.set(false);
		}
	}
}
