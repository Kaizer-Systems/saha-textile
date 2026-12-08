import { Component, computed, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery, keepPreviousData } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { ChartTokensStore } from '@core/insights/chart-tokens';
import { FACT_SOURCES, TIME_DIMENSIONS } from '@core/insights/insights-constants';
import { INSIGHT_KEYS, type InsightParams, InsightsGateway } from '@core/insights/insights.gateway';
import { InsChart } from '@shared/ui/ins-chart/ins-chart';

import { allowedTypes, builderOption, indexedOption, recommendedType, toCube } from '../charts/builder';

import type { Option } from '../charts/base';
import type { InsightBuilderMeasure, InsightChartSpec } from '@saha-textile/contracts';

/** The query a built chart sends: its own choices and filters, and the dates of the page or board. */
export function specParams(
	spec: InsightChartSpec,
	measure: InsightBuilderMeasure,
	dates: InsightParams | null,
): InsightParams {
	const own = dates ?? { preset: spec.preset, from: spec.from, to: spec.to, compare: spec.compare };
	const source = spec.source ?? 'sales';
	return {
		...spec.filters,
		...own,
		measure,
		dim: spec.dim,
		split: spec.split,
		top: spec.top,
		// Returns, stock, purchases and running costs are read through their own route, which asks which one.
		source: (FACT_SOURCES as readonly string[]).includes(source) ? source : undefined,
		conditions: spec.conditions ? JSON.stringify(spec.conditions) : undefined,
	};
}

/** Whether the chart looks at something the sales summaries don't hold, so its figures come from their own read. */
export const readsOwnSource = (spec: InsightChartSpec): boolean =>
	(FACT_SOURCES as readonly string[]).includes(spec.source ?? 'sales');

/** Whether the chart is one picture of both numbers, each indexed to its first period. */
export const isIndexed = (spec: InsightChartSpec): boolean =>
	!!spec.index100 && !!spec.second && TIME_DIMENSIONS.includes(spec.dim);

/**
 * A chart built in the chart builder (B1), drawn on a board or as the builder's preview. Its second
 * number, when there is one, is a chart of its own beside the first: never a second scale (Q8).
 */
@Component({
	selector: 'app-ins-saved-chart',
	imports: [TranslocoModule, InsChart],
	template: `
		<div class="ins-pictures">
			@for (picture of pictures(); track $index) {
				<app-ins-chart
					[option]="picture"
					[height]="height()"
					[label]="label()"
					[replace]="true"
					[loading]="first.isFetching()"
					(sized)="size.set([$event.width, $event.height])"
				/>
			} @empty {
				<div class="ins-blank">
					{{
						(first.isError() ? 'ins_load_failed' : empty() ? 'ins_nothing_to_show' : 'ins_loading')
							| transloco
					}}
				</div>
			}
		</div>
	`,
})
export class InsSavedChart {
	private readonly gateway = inject(InsightsGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly colours = inject(ChartTokensStore);

	readonly spec = input.required<InsightChartSpec>();
	/** The page's or board's dates; none keeps the chart's own. */
	readonly dates = input<InsightParams | null>(null);
	readonly height = input(280);
	readonly label = input('');

	readonly size = signal<readonly [number, number]>([640, 280]);
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });

	private read(params: InsightParams) {
		const path = readsOwnSource(this.spec()) ? 'source-breakdown' : 'breakdown';
		return {
			queryKey: INSIGHT_KEYS.read(path, params),
			queryFn: () => firstValueFrom(this.gateway.read(path, params)),
			placeholderData: keepPreviousData,
		};
	}

	readonly first = injectQuery(() => this.read(specParams(this.spec(), this.spec().measure, this.dates())));

	readonly second = injectQuery(() => {
		const second = this.spec().second ?? null;
		return {
			...this.read(specParams(this.spec(), second ?? this.spec().measure, this.dates())),
			enabled: second !== null,
		};
	});

	/** The answer came, and holds nothing for these dates and filters: the preview says so instead of drawing axes. */
	readonly empty = computed(() => this.first.data()?.rows.length === 0);

	readonly pictures = computed<Option[]>(() => {
		this.lang();
		const spec = this.spec();
		const w = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);
		const t = this.colours.tokens();
		const out: Option[] = [];
		if (this.empty()) return out;
		const first = this.first.data();
		const both = this.second.data();
		if (isIndexed(spec) && first && both) {
			// One picture, one scale: both numbers as a share of their own first period.
			return [
				indexedOption(
					t,
					w,
					{ dim: spec.dim, measure: spec.measure, second: spec.second as InsightBuilderMeasure },
					first,
					both,
					this.lang(),
				),
			];
		}
		if (first)
			out.push(
				builderOption(
					t,
					w,
					{ measure: spec.measure, dim: spec.dim, split: spec.split, type: spec.type },
					first,
					this.lang(),
					this.size(),
				),
			);
		const second = this.second.data();
		if (spec.second && second) {
			// The second number takes the same type unless that would mislead for it (a pie of an average).
			const choice = { measure: spec.second, dim: spec.dim, split: spec.split };
			const type = allowedTypes(choice, new Set(second.rows.map((row) => row.key)).size)[spec.type]
				? spec.type
				: recommendedType(choice);
			out.push(builderOption(t, w, { ...choice, type }, second, this.lang(), this.size()));
		}
		return out;
	});

	readonly cube = computed(() => {
		const first = this.first.data();
		return first ? toCube((key, params) => this.transloco.translate(key, params), first, this.lang()) : null;
	});
}
