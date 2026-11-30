import { Component, computed, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery, keepPreviousData } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { ChartTokensStore } from '@core/insights/chart-tokens';
import { INSIGHT_KEYS, type InsightParams, InsightsGateway } from '@core/insights/insights.gateway';
import { InsChart } from '@shared/ui/ins-chart/ins-chart';

import { allowedTypes, builderOption, recommendedType, toCube } from '../charts/builder';

import type { Option } from '../charts/base';
import type { InsightChartSpec, InsightMeasure } from '@saha-textile/contracts';

/** The query a built chart sends: its own choices and filters, and the dates of the page or board. */
export function specParams(
	spec: InsightChartSpec,
	measure: InsightMeasure,
	dates: InsightParams | null,
): InsightParams {
	const own = dates ?? { preset: spec.preset, from: spec.from, to: spec.to, compare: spec.compare };
	return { ...spec.filters, ...own, measure, dim: spec.dim, split: spec.split, top: spec.top };
}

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
				<div class="ins-blank">{{ (first.isError() ? 'ins_load_failed' : 'ins_loading') | transloco }}</div>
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

	readonly first = injectQuery(() => {
		const params = specParams(this.spec(), this.spec().measure, this.dates());
		return {
			queryKey: INSIGHT_KEYS.read('breakdown', params),
			queryFn: () => firstValueFrom(this.gateway.read('breakdown', params)),
			placeholderData: keepPreviousData,
		};
	});

	readonly second = injectQuery(() => {
		const second = this.spec().second ?? null;
		const params = specParams(this.spec(), second ?? this.spec().measure, this.dates());
		return {
			queryKey: INSIGHT_KEYS.read('breakdown', params),
			queryFn: () => firstValueFrom(this.gateway.read('breakdown', params)),
			enabled: second !== null,
			placeholderData: keepPreviousData,
		};
	});

	readonly pictures = computed<Option[]>(() => {
		this.lang();
		const spec = this.spec();
		const w = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);
		const t = this.colours.tokens();
		const out: Option[] = [];
		const first = this.first.data();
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
