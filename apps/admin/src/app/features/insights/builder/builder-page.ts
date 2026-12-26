import { type CdkDrag, type CdkDragDrop, DragDropModule } from '@angular/cdk/drag-drop';
import { Component, computed, DOCUMENT, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Data, type Select2UpdateValue } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { refusalSentence } from '@core/accounts/books-refusal';
import { reportFromChart } from '@core/accounts/insight-reports';
import { INSIGHTS_PAGES, pageProblem } from '@core/accounts/page-refusals';
import { REPORT_KEYS, ReportsGateway } from '@core/accounts/reports.gateway';
import { AdminRolesGateway } from '@core/admin-roles/admin-roles.gateway';
import {
	BUILDER_SOURCES,
	CHART_TYPES,
	INSIGHT_COST,
	SOURCE_CONDITION_FIELDS,
	SOURCE_DIMENSIONS,
	SOURCE_FILTERS,
	SOURCE_MEASURES,
	TIME_DIMENSIONS,
} from '@core/insights/insights-constants';
import { FILTER_KEYS, type InsightFilterKey, InsightsState, savedDates } from '@core/insights/insights-state';
import { INSIGHT_KEYS, InsightsGateway } from '@core/insights/insights.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { ExportMenu, type ExportSource } from '@shared/ui/export-menu/export-menu';
import { InsMenu, type InsMenuItem } from '@shared/ui/ins-menu/ins-menu';

import { InsConditions, pruneConditions } from './conditions';
import { InsSavedChart } from './saved-chart';
import { allowedTypes, builderSentence, recommendedType } from '../charts/builder';
import { InsFilterBar } from '../filter-bar/filter-bar';

import type {
	InsightBuilderDimension,
	InsightBuilderMeasure,
	InsightChartSpec,
	InsightChartType,
	InsightConditionGroup,
	InsightOpenTo,
	InsightPreset,
	InsightSource,
} from '@saha-textile/contracts';

/** What a chip dragged from the field list carries: a number to show or a field to group by. */
export interface DraggedField {
	kind: 'measure' | 'dim';
	key: string;
}

const TYPE_ICONS: Readonly<Record<InsightChartType, string>> = {
	bar: 'ri-bar-chart-horizontal-line',
	grouped: 'ri-bar-chart-grouped-line',
	stacked: 'ri-bar-chart-2-line',
	pct: 'ri-percent-line',
	line: 'ri-line-chart-line',
	area: 'ri-landscape-line',
	donut: 'ri-donut-chart-line',
	treemap: 'ri-layout-masonry-line',
	heatmap: 'ri-grid-line',
	tiles: 'ri-map-2-line',
	table: 'ri-table-line',
};

/** The value of "Nothing" in the builder's dropdowns (no split, no second number). */
export const NOTHING = 'nothing';

/**
 * Insights › New chart (brief B1): pick what to count, what to group by and, if you like, what to split
 * by. The builder suggests the clearest chart (★) and greys out the ones that would mislead; every change
 * moves the chart instead of redrawing it, and the sentence under it says in words what was built. Two
 * numbers are drawn side by side, never on two scales (Q8).
 */
@Component({
	selector: 'app-ins-builder-page',
	imports: [
		TranslocoModule,
		RouterLink,
		DragDropModule,
		PageWrapper,
		ExportMenu,
		InsMenu,
		InsFilterBar,
		InsSavedChart,
		InsConditions,
		Select2,
	],
	providers: [InsightsState],
	templateUrl: './builder-page.html',
})
export class InsBuilderPage {
	readonly state = inject(InsightsState);
	private readonly gateway = inject(InsightsGateway);
	private readonly roles = inject(AdminRolesGateway);
	private readonly reports = inject(ReportsGateway);
	private readonly auth = inject(AuthStore);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly client = inject(QueryClient);
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly page = inject(DOCUMENT);

	readonly sources = BUILDER_SOURCES;
	readonly types = CHART_TYPES;
	readonly icons = TYPE_ICONS;
	/** The shelves a field can be dropped on. */
	readonly shelves = ['ins_shelf_across', 'ins_shelf_show', 'ins_shelf_split'];

	readonly source = signal<InsightSource>('sales');
	readonly measure = signal<InsightBuilderMeasure>('sales');
	readonly second = signal<InsightBuilderMeasure | null>(null);
	readonly dim = signal<InsightBuilderDimension>('month');
	readonly split = signal<InsightBuilderDimension | null>(null);
	/** With a second number over time: one chart, both numbers as a share of their first period. */
	readonly index100 = signal(false);
	/** "＋ Filter": conditions on top of the filter bar. */
	readonly conditions = signal<InsightConditionGroup | null>(null);
	readonly conditionsOpen = signal(false);
	readonly type = signal<InsightChartType>('area');
	/** Set once a person picks a type; until then the builder follows its own ★. */
	readonly typeChosen = signal(false);
	readonly top = signal(12);
	readonly chartId = signal<string | null>(null);
	readonly revision = signal<number | undefined>(undefined);
	readonly name = signal('');
	readonly openTo = signal<InsightOpenTo>('me');
	readonly roleIds = signal<string[]>([]);
	readonly saving = signal(false);
	readonly boardMenu = signal<{ x: number; y: number; items: InsMenuItem[] } | null>(null);

	/**
	 * The admin's words once they have loaded, and again after every language switch. The dropdowns' labels are built
	 * from them: following only the language left the keys themselves (`ins_dim_kind`) in a dropdown drawn before the
	 * words arrived, as on a page opened straight from its address (the theme dropdowns of d47c83d92).
	 */
	private readonly loaded = toSignal(this.transloco.selectTranslation(), { initialValue: null });
	private readonly words = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);

	readonly access = injectQuery(() => ({
		queryKey: INSIGHT_KEYS.access,
		queryFn: () => firstValueFrom(this.gateway.access()),
	}));
	readonly roleList = injectQuery(() => ({
		queryKey: ['admin-roles'],
		queryFn: () => firstValueFrom(this.roles.list()),
		enabled: this.openTo() === 'roles',
	}));

	/** Numbers this person may count from the chosen source (cost figures need stock cost). */
	readonly measures = computed(() =>
		SOURCE_MEASURES[this.source()].filter((measure) => this.access.data()?.cost || !INSIGHT_COST.includes(measure)),
	);
	/** The second number: any other of the source's numbers. */
	readonly others = computed(() => this.measures().filter((measure) => measure !== this.measure()));
	/** What the chosen source can be grouped and split by. */
	readonly dims = computed(() => SOURCE_DIMENSIONS[this.source()]);
	readonly splits = computed(() => this.dims().filter((dim) => dim !== this.dim()));
	readonly conditionFields = computed(() => SOURCE_CONDITION_FIELDS[this.source()]);
	/** "Nothing" in the Split by colour and Second number dropdowns. */
	readonly nothing = NOTHING;
	/** Split by colour and Second number as theme dropdowns (brief "Dropdowns, alerts and screen polish"). */
	readonly splitOptions = computed<Select2Data>(() => {
		this.loaded();
		return [
			{ value: NOTHING, label: this.words('ins_nothing') },
			...this.splits().map((dim) => ({ value: dim, label: this.words(`ins_dim_${dim}`) })),
		];
	});
	readonly secondOptions = computed<Select2Data>(() => {
		this.loaded();
		return [
			{ value: NOTHING, label: this.words('ins_nothing') },
			...this.others().map((measure) => ({ value: measure, label: this.words(`ins_measure_${measure}`) })),
		];
	});
	/**
	 * The filter bar's fields (chosen or left out) the chosen source is not described by, by name: its figures
	 * ignore them, and the hint line under "Group by" says which.
	 */
	readonly unfiltered = computed(() => {
		this.loaded();
		const kept: readonly string[] = SOURCE_FILTERS[this.source()];
		const fields = [
			...Object.keys(this.state.filters()),
			...this.state.exclude().map((item) => item.slice(0, item.indexOf(':'))),
		];
		return [...new Set(fields)]
			.filter((field) => !kept.includes(field as InsightFilterKey))
			.map((field) => this.words(`ins_dim_${field}`))
			.join(', ');
	});
	/** Both numbers can share one chart indexed to the first period only along time. */
	readonly canIndex = computed(() => this.second() !== null && TIME_DIMENSIONS.includes(this.dim()));

	readonly choice = computed(() => ({ measure: this.measure(), dim: this.dim(), split: this.split() }));
	/** How many groups the answer holds (the most it can hold until it arrives), for the pie's nine-slice limit. */
	readonly groups = computed(() => this.preview()?.cube()?.dims.length ?? this.top());
	readonly allowed = computed(() => allowedTypes(this.choice(), this.groups()));
	readonly recommended = computed(() => recommendedType(this.choice()));
	/** The type drawn: the person's choice while it fits, else the ★. */
	readonly drawn = computed<InsightChartType>(() =>
		this.typeChosen() && this.allowed()[this.type()] ? this.type() : this.recommended(),
	);

	readonly spec = computed<InsightChartSpec>(() => {
		const dates = this.state.dates();
		const filters = Object.fromEntries(
			FILTER_KEYS.flatMap((key) => (this.state.filters()[key] ? [[key, this.state.filters()[key]]] : [])),
		);
		const conditions = pruneConditions(this.conditions());
		return {
			source: this.source(),
			measure: this.measure(),
			second: this.second(),
			index100: this.canIndex() && this.index100(),
			dim: this.dim(),
			split: this.split(),
			type: this.drawn(),
			preset: dates.preset,
			from: dates.preset === 'custom' ? dates.from : null,
			to: dates.preset === 'custom' ? dates.to : null,
			compare: dates.compare,
			filters: { ...filters, exclude: [...this.state.exclude()] },
			conditions,
			top: this.top(),
		};
	});

	readonly sentence = computed(() => {
		this.loaded();
		const preset = this.state.dates().preset;
		const dates = this.words(`ins_preset_${preset}`);
		const first = builderSentence(this.words, this.choice(), dates);
		const second = this.second();
		// The second number beside the first, or on the same chart when both are drawn as 100 = the first period.
		const part = this.canIndex() && this.index100() ? 'ins_b1_second_indexed' : 'ins_b1_second_part';
		return second
			? `${first} ${this.words(part, { measure: this.words(`ins_measure_${second}`).toLowerCase() })}`
			: first;
	});

	readonly saved = injectQuery(() => ({
		queryKey: INSIGHT_KEYS.charts,
		queryFn: () => firstValueFrom(this.gateway.charts()),
		enabled: this.chartId() !== null,
	}));

	constructor() {
		const read = (key: string) => this.route.snapshot.queryParamMap.get(key);
		this.state.fromQuery(read, savedDates(this.storage()));
		const source = read('source') as InsightSource | null;
		if (source && BUILDER_SOURCES.includes(source)) this.source.set(source);
		const measure = read('measure') as InsightBuilderMeasure | null;
		if (measure) {
			const owner = SOURCE_MEASURES[this.source()].includes(measure)
				? this.source()
				: BUILDER_SOURCES.find((item) => SOURCE_MEASURES[item].includes(measure));
			if (owner) {
				this.source.set(owner);
				this.measure.set(measure);
			}
		}
		const dim = read('dim') as InsightBuilderDimension | null;
		if (dim && this.dims().includes(dim)) this.dim.set(dim);
		const split = read('split') as InsightBuilderDimension | null;
		if (split && split !== this.dim() && (this.dims().includes(split) || split === 'category'))
			this.split.set(split);
		const type = read('type') as InsightChartType | null;
		if (type && CHART_TYPES.includes(type)) {
			this.type.set(type);
			this.typeChosen.set(true);
		}
		this.chartId.set(read('chart'));
		// Editing a saved chart: its choices fill the builder once it has loaded.
		effect(() => {
			const chart = this.saved.data()?.items.find((item) => item.id === this.chartId());
			if (!chart) return;
			untracked(() => this.fill(chart));
		});
	}

	private storage(): Storage | null {
		try {
			return this.page.defaultView?.localStorage ?? null;
		} catch {
			return null;
		}
	}

	private fill(chart: {
		name: string;
		spec: InsightChartSpec;
		openTo: InsightOpenTo;
		roleIds: string[];
		revision: number;
	}): void {
		const spec = chart.spec;
		this.name.set(chart.name);
		this.openTo.set(chart.openTo);
		this.roleIds.set(chart.roleIds);
		this.revision.set(chart.revision);
		this.source.set(spec.source ?? 'sales');
		this.conditions.set(spec.conditions ?? null);
		this.conditionsOpen.set(!!spec.conditions);
		this.index100.set(!!spec.index100);
		this.measure.set(spec.measure);
		this.second.set(spec.second ?? null);
		this.dim.set(spec.dim);
		this.split.set(spec.split);
		this.type.set(spec.type);
		this.typeChosen.set(true);
		this.top.set(spec.top);
		this.state.setDates({ preset: spec.preset, from: spec.from, to: spec.to, compare: spec.compare });
		const { exclude, ...filters } = spec.filters;
		this.state.filters.set(filters);
		this.state.exclude.set(exclude ?? []);
	}

	/** Running costs come from the books, so they need the Accounts permission. */
	usable(source: InsightSource): boolean {
		return source !== 'costs' || !!this.access.data()?.accounts;
	}

	/** Moves to another source: its first number and grouping when the ones chosen don't belong to it. */
	chooseSource(source: InsightSource): void {
		if (!this.usable(source)) return;
		const before = SOURCE_CONDITION_FIELDS[this.source()];
		this.source.set(source);
		const measures = this.measures();
		if (!measures.includes(this.measure())) this.measure.set(measures[0] as InsightBuilderMeasure);
		const second = this.second();
		if (second !== null && !measures.includes(second)) this.second.set(null);
		if (!this.dims().includes(this.dim())) this.dim.set(this.dims()[0] as InsightBuilderDimension);
		if (this.split() !== null && !this.dims().includes(this.split() as InsightBuilderDimension))
			this.split.set(null);
		if (this.split() === this.dim()) this.split.set(null);
		// Conditions name the fields of one kind of data; another kind starts clean.
		if (SOURCE_CONDITION_FIELDS[source] !== before) {
			this.conditions.set(null);
			this.conditionsOpen.set(false);
		}
	}

	chooseMeasure(measure: InsightBuilderMeasure): void {
		this.measure.set(measure);
		if (this.second() === measure) this.second.set(null);
	}

	chooseDim(dim: InsightBuilderDimension): void {
		this.dim.set(dim);
		if (this.split() === dim) this.split.set(null);
	}

	chooseSplit(dim: string | null): void {
		this.split.set(dim && dim !== this.dim() ? (dim as InsightBuilderDimension) : null);
	}

	pickSplit(value: Select2UpdateValue): void {
		if (typeof value === 'string') this.chooseSplit(value === NOTHING ? null : value);
	}

	pickSecond(value: Select2UpdateValue): void {
		if (typeof value === 'string') this.second.set(value === NOTHING ? null : (value as InsightBuilderMeasure));
	}

	/** "＋ Filter": opens the conditions with one empty test ready to fill. */
	openFilter(): void {
		this.conditionsOpen.set(true);
		if (!this.conditions())
			this.conditions.set({
				match: 'all',
				filters: [{ field: (this.conditionFields()[0] as { key: string }).key, op: 'is', values: [''] }],
			});
	}

	clearFilter(): void {
		this.conditions.set(null);
		this.conditionsOpen.set(false);
	}

	/** Drag and drop: a field dropped on a shelf does what a click on it does. */
	readonly acceptsDim = (drag: CdkDrag<DraggedField>) => drag.data.kind === 'dim';
	readonly acceptsMeasure = (drag: CdkDrag<DraggedField>) => drag.data.kind === 'measure';
	readonly acceptsNothing = () => false;

	dropOn(shelf: 'across' | 'show' | 'split', event: CdkDragDrop<unknown, unknown, DraggedField>): void {
		const field = event.item.data;
		if (shelf === 'show') this.chooseMeasure(field.key as InsightBuilderMeasure);
		else if (shelf === 'across') this.chooseDim(field.key as InsightBuilderDimension);
		else this.chooseSplit(field.key);
	}

	chooseType(type: InsightChartType): void {
		if (!this.allowed()[type]) return;
		this.type.set(type);
		this.typeChosen.set(true);
	}

	/** Why a greyed-out type is greyed out, for its hover name. */
	whyNot(type: InsightChartType): string {
		return this.words(this.allowed()[type] ? `ins_type_${type}` : `ins_type_no_${type}`);
	}

	toggleRole(id: string): void {
		this.roleIds.update((ids) => (ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]));
	}

	/** Saves the chart; returns it, or null when it could not be saved. */
	async save(): Promise<{ id: string; name: string } | null> {
		const name = this.name().trim();
		if (!name) {
			this.notifier.showError(this.words('ins_name_needed'));
			return null;
		}
		this.saving.set(true);
		try {
			const saved = await firstValueFrom(
				this.gateway.saveChart(this.chartId(), {
					name: name.slice(0, 120),
					spec: this.spec(),
					openTo: this.openTo(),
					roleIds: this.openTo() === 'roles' ? this.roleIds() : [],
					...(this.revision() === undefined ? {} : { revision: this.revision() }),
				}),
			);
			this.chartId.set(saved.id);
			this.revision.set(saved.revision);
			void this.client.invalidateQueries({ queryKey: INSIGHT_KEYS.charts });
			this.notifier.showSuccess(this.words('ins_chart_saved', { name: saved.name }));
			return saved;
		} catch (error) {
			this.notifier.showError(pageProblem(error, this.transloco, INSIGHTS_PAGES));
			return null;
		} finally {
			this.saving.set(false);
		}
	}

	/** Save to my board: saves the chart, then puts it on a board the person picks. */
	async saveToBoard(event: MouseEvent): Promise<void> {
		const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
		const saved = await this.save();
		if (!saved) return;
		try {
			const boards = await this.client.fetchQuery({
				queryKey: INSIGHT_KEYS.boards,
				queryFn: () => firstValueFrom(this.gateway.boards()),
			});
			const items: InsMenuItem[] = boards.items
				.filter((board) => board.mine)
				.map((board) => ({ key: board.id, icon: 'ri-layout-grid-line', label: 'ins_board', text: board.name }));
			items.push('divider', { key: 'new', icon: 'ri-add-line', label: 'ins_new_board' });
			this.boardMenu.set({ x: box.left, y: box.bottom + 4, items });
		} catch {
			this.notifier.showError(this.words('ins_load_failed'));
		}
	}

	async putOnBoard(key: string): Promise<void> {
		this.boardMenu.set(null);
		const chartId = this.chartId() as string;
		const card = { id: `card-${Date.now().toString(36)}`, widget: null, chartId, size: 'l' as const };
		const boards =
			(
				this.client.getQueryData(INSIGHT_KEYS.boards) as
					| {
							items: Array<{
								id: string;
								name: string;
								cards: never[];
								dates: 'page' | InsightPreset;
								openTo: InsightOpenTo;
								roleIds: string[];
								home: boolean;
								revision: number;
							}>;
					  }
					| undefined
			)?.items ?? [];
		const board = boards.find((item) => item.id === key);
		try {
			const saved = await firstValueFrom(
				board
					? this.gateway.saveBoard(board.id, {
							name: board.name,
							cards: [...board.cards, card],
							dates: board.dates,
							openTo: board.openTo,
							roleIds: board.roleIds,
							home: board.home,
							revision: board.revision,
						})
					: this.gateway.saveBoard(null, {
							name: this.words('ins_new_board_name'),
							cards: [card],
							dates: 'page',
							openTo: 'me',
							roleIds: [],
							home: false,
						}),
			);
			void this.client.invalidateQueries({ queryKey: INSIGHT_KEYS.boards });
			void this.router.navigate(['/insights', 'boards'], { queryParams: { board: saved.id } });
		} catch (error) {
			this.notifier.showError(pageProblem(error, this.transloco, INSIGHTS_PAGES));
		}
	}

	view(): { width: number; height: number } {
		const window = this.page.defaultView as Window;
		return { width: window.innerWidth, height: window.innerHeight };
	}

	readonly preview = viewChild(InsSavedChart);

	/**
	 * B3 "Save as report": the chart as a saved report in Accounts › Reports, for the days it shows. Null until its
	 * figures arrive, or when a report can't say the same thing (a filtered chart, a grouping orders lack).
	 */
	readonly report = computed(() => {
		const range = this.preview()?.first.data()?.range;
		return range ? reportFromChart(this.spec(), this.name().trim() || this.sentence(), range) : null;
	});

	/** Save as report is for those who see Accounts and orders, the area a sales report's rows come from. */
	readonly canReport = computed(
		() => !!this.access.data()?.accounts && this.auth.permissions().includes('order.index'),
	);

	async saveAsReport(): Promise<void> {
		const write = this.report();
		if (!write) return;
		this.saving.set(true);
		try {
			const saved = await firstValueFrom(this.reports.create(write));
			void this.client.invalidateQueries({ queryKey: REPORT_KEYS.all });
			this.notifier.showSuccess(this.words('ins_saved_as_report', { name: saved.name }));
			void this.router.navigate(['/accounts/reports/saved', saved.id]);
		} catch (error) {
			this.notifier.showError(refusalSentence(error, 'report_problem_', this.transloco));
		} finally {
			this.saving.set(false);
		}
	}

	/** Export: the chart's own numbers, one row per group and one column per split. */
	readonly exportSource = (): ExportSource | null => {
		const cube = this.preview()?.cube();
		if (!cube) return null;
		return {
			fileName: `insights-chart-${this.dim()}`,
			title: this.name().trim() || this.sentence(),
			header: [this.words(`ins_dim_${this.dim()}`), ...cube.splits.map((split) => split.name)],
			rows: cube.dims.map((dim, index) => [dim.name, ...cube.values.map((row) => row[index] as number)]),
			area: 'other',
		};
	};
}
