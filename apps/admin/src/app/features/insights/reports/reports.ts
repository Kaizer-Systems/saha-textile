import { Component, computed, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery, keepPreviousData, QueryClient } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { ChartTokensStore, inkOn } from '@core/insights/chart-tokens';
import { INSIGHT_COST, INSIGHT_MEASURES, INSIGHT_RATIO } from '@core/insights/insights-constants';
import { INSIGHT_KEYS, type InsightParams, InsightsGateway } from '@core/insights/insights.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { ExportMenu, type ExportSource } from '@shared/ui/export-menu/export-menu';

import { type Cube, measureText, toCube } from '../charts/builder';

import type {
	InsightAccessResponse,
	InsightBreakdownResponse,
	InsightDimension,
	InsightMeasure,
} from '@saha-textile/contracts';

/** What the pivot's rows and columns can be. */
export const PIVOT_ROWS: readonly InsightDimension[] = [
	'kind',
	'category',
	'product',
	'state',
	'city',
	'country',
	'payment',
	'channel',
	'customerType',
	'priceBand',
	'fabric',
	'colour',
	'occasion',
	'saleEvent',
	'supplier',
];
export const PIVOT_COLUMNS: readonly InsightDimension[] = [
	'month',
	'week',
	'quarter',
	'fy',
	'weekday',
	'customerType',
	'market',
	'channel',
	'priceBand',
];

/** A pivot row with its total, and its types when opened. */
export interface PivotRow {
	key: string;
	name: string;
	values: number[];
	total: number | null;
	sub: boolean;
}

/** The pivot's rows from an answer: one per group, cells in the column order given. */
export function pivotRows(cube: Cube, columns: ReadonlyArray<string | null>, ratio: boolean, sub = false): PivotRow[] {
	return cube.dims.map((dim, index) => {
		const values = columns.map((column) => {
			const at = cube.splits.findIndex((split) => split.key === column);
			return at < 0 ? 0 : ((cube.values[at] as number[])[index] as number);
		});
		return {
			key: dim.key,
			name: dim.name,
			values,
			total: ratio ? null : values.reduce((total, value) => total + value, 0),
			sub,
		};
	});
}

/**
 * Insights › Reports (brief B3): the sales summaries as a pivot table. Pick the rows, the columns and the
 * number; cells can carry heat colours; a kind opens into its types (▸); "Chart this" sends the same
 * report to the chart builder, and Export writes it as CSV or Excel through the admin's Export menu.
 */
@Component({
	selector: 'app-ins-reports',
	imports: [TranslocoModule, ExportMenu, Select2, Select2OptionDirective],
	templateUrl: './reports.html',
})
export class InsReports {
	private readonly gateway = inject(InsightsGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly colours = inject(ChartTokensStore);
	private readonly client = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly router = inject(Router);

	readonly access = input<InsightAccessResponse | null>(null);
	readonly params = input<InsightParams>({});

	readonly rowChoices = PIVOT_ROWS;
	readonly columnChoices = PIVOT_COLUMNS;
	readonly rowsBy = signal<InsightDimension>('kind');
	readonly columnsBy = signal<InsightDimension | null>('month');
	readonly measure = signal<InsightMeasure>('sales');
	readonly heat = signal(true);
	/** Opened kinds and their types' answers. */
	readonly opened = signal<ReadonlyMap<string, InsightBreakdownResponse>>(new Map());

	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });
	private readonly words = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);

	readonly current = this.measure;
	readonly measures = computed(() =>
		INSIGHT_MEASURES.filter((measure) => this.access()?.cost || !INSIGHT_COST.includes(measure)),
	);
	readonly ratio = computed(() => INSIGHT_RATIO.includes(this.measure()));

	readonly query = computed<InsightParams>(() => ({
		...this.params(),
		dim: this.rowsBy(),
		split: this.columnsBy(),
		measure: this.measure(),
		top: 60,
	}));

	readonly answer = injectQuery(() => {
		const params = this.query();
		return {
			queryKey: INSIGHT_KEYS.read('breakdown', params),
			queryFn: () => firstValueFrom(this.gateway.read('breakdown', params)),
			placeholderData: keepPreviousData,
		};
	});

	readonly cube = computed(() => {
		this.lang();
		const data = this.answer.data();
		return data ? toCube(this.words, data, this.lang()) : null;
	});

	/** The columns in time order (or as the answer gives them). */
	readonly columns = computed(() => this.cube()?.splits ?? []);

	readonly rows = computed<PivotRow[]>(() => {
		const cube = this.cube();
		if (!cube) return [];
		const keys = this.columns().map((split) => split.key);
		const out: PivotRow[] = [];
		for (const row of pivotRows(cube, keys, this.ratio())) {
			out.push(row);
			const sub = this.opened().get(row.key);
			if (sub) out.push(...pivotRows(toCube(this.words, sub, this.lang()), keys, this.ratio(), true));
		}
		return out;
	});

	/** Column totals; none for a ratio, which does not add up. */
	readonly totals = computed<number[] | null>(() => {
		if (this.ratio()) return null;
		const top = this.rows().filter((row) => !row.sub);
		return this.columns().map((_, index) => top.reduce((total, row) => total + (row.values[index] as number), 0));
	});

	readonly highest = computed(() =>
		Math.max(
			1,
			...this.rows()
				.filter((row) => !row.sub)
				.flatMap((row) => row.values),
		),
	);

	setRows(dim: InsightDimension): void {
		this.rowsBy.set(dim);
		this.opened.set(new Map());
		if (this.columnsBy() === dim) this.columnsBy.set(null);
	}

	setColumns(value: string): void {
		this.columnsBy.set(value ? (value as InsightDimension) : null);
		this.opened.set(new Map());
	}

	setMeasure(measure: InsightMeasure): void {
		this.measure.set(measure);
		this.opened.set(new Map());
	}

	/** ▸ opens a kind into its types (the next level of the category tree). */
	async toggle(row: PivotRow): Promise<void> {
		const opened = new Map(this.opened());
		if (opened.has(row.key)) {
			opened.delete(row.key);
			this.opened.set(opened);
			return;
		}
		const params = { ...this.query(), dim: 'category', kind: row.key };
		try {
			const sub = await this.client.fetchQuery({
				queryKey: INSIGHT_KEYS.read('breakdown', params),
				queryFn: () => firstValueFrom(this.gateway.read('breakdown', params)),
			});
			this.opened.set(new Map(this.opened()).set(row.key, sub));
		} catch {
			this.notifier.showError(this.words('ins_load_failed'));
		}
	}

	text(value: number | null): string {
		return value === null ? '—' : measureText(this.measure(), value);
	}

	/** A cell's heat: the one-hue ramp by its share of the biggest cell, and readable ink on it. */
	shade(value: number): { background: string; color: string } | null {
		if (!this.heat()) return null;
		const q = this.colours.tokens().q;
		const fill = q[Math.max(0, Math.min(6, Math.round((value / this.highest()) * 6)))] as string;
		return { background: fill, color: inkOn(fill) };
	}

	/** Chart this: the same report in the chart builder. */
	chartThis(): void {
		void this.router.navigate(['/insights', 'builder'], {
			queryParams: {
				measure: this.measure(),
				dim: this.columnsBy() ?? this.rowsBy(),
				split: this.columnsBy() ? this.rowsBy() : null,
				type: this.columnsBy() ? 'stacked' : 'bar',
			},
		});
	}

	readonly exportSource = (): ExportSource | null => {
		const columns = this.columns();
		const rows = this.rows();
		if (!rows.length) return null;
		const w = this.words;
		return {
			fileName: `insights-report-${this.rowsBy()}-${this.columnsBy() ?? 'total'}`,
			title: w('ins_tab_reports'),
			header: [
				w(`ins_dim_${this.rowsBy()}`),
				...columns.map((column) => column.name),
				...(this.ratio() ? [] : [w('ins_total')]),
			],
			rows: rows.map((row) => [
				row.sub ? `  ${row.name}` : row.name,
				...row.values,
				...(this.ratio() ? [] : [row.total]),
			]),
			area: 'other',
		};
	};
}
