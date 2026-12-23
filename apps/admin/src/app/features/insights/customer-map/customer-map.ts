import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery, keepPreviousData } from '@tanstack/angular-query-experimental';
import { asapScheduler, filter, firstValueFrom, observeOn } from 'rxjs';

import { ChartTokensStore } from '@core/insights/chart-tokens';
import { INSIGHT_KEYS, type InsightParams, InsightsGateway } from '@core/insights/insights.gateway';
import { InsChart, type InsPick } from '@shared/ui/ins-chart/ins-chart';

import {
	CMAP_MEASURES,
	type CmapMeasure,
	type CmapSplit,
	customerMapOption,
	firstTile,
	measureName,
	scaleOf,
	sideOf,
	tilesOf,
} from './customer-map-view';

import type { Words } from '../charts/base';
import type { InsightCustomerMapResponse } from '@saha-textile/contracts';

/**
 * "Our customers, State by State" on the Customers tab of Insights (approved brief section 12): each
 * State a tile coloured by the measure picked (Come back again, Average bill, Business buyers, Shop in
 * বাংলা), a dot for its customers and Abroad as one tile. Clicking a tile (or Enter on it) shows its
 * customers in four splits, its countries (Abroad), top cities and one sentence from the numbers.
 * Customers are placed where their orders were delivered; the page's dates and filters apply.
 */
@Component({
	selector: 'app-ins-customer-map',
	imports: [TranslocoModule, InsChart],
	templateUrl: './customer-map.html',
})
export class InsCustomerMap {
	/** The filter bar: dates and filters, as every Insights read sends them. */
	readonly params = input<InsightParams>({});

	private readonly gateway = inject(InsightsGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly colours = inject(ChartTokensStore);

	readonly measures = CMAP_MEASURES;
	readonly measure = signal<CmapMeasure>('repeat');
	/** The tile clicked; until then (or when the dates leave it empty), the one with most customers. */
	readonly picked = signal<string | null>(null);
	/** The chart frame's size, for square tiles. */
	readonly size = signal<readonly [number, number]>([560, 420]);
	/** The frame's height: the tile map's own shape (9 × 7) on a narrow screen, at most 420 px. */
	readonly height = computed(() => Math.min(420, Math.max(240, Math.round((this.size()[0] * 7) / 9))));
	readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });
	/**
	 * Fires when a language file has loaded: words written in code are redone, as a first visit may draw before
	 * it arrives. After the current render, since a file can load while a template is being drawn.
	 */
	private readonly loaded = toSignal(
		this.transloco.events$.pipe(
			filter((event) => event.type === 'translationLoadSuccess'),
			observeOn(asapScheduler),
		),
	);
	/** The page's language, anew whenever its words arrive (a new object, so every reader redoes its words). */
	private readonly wordsIn = computed(() => ({ lang: this.lang(), loaded: this.loaded() }));
	readonly words: Words = (key, params) => this.transloco.translate(key, params);

	readonly data = injectQuery(() => {
		const params = this.params();
		return {
			queryKey: INSIGHT_KEYS.read('customers/map', params),
			queryFn: () => firstValueFrom(this.gateway.read('customers/map', params)),
			placeholderData: keepPreviousData,
		};
	});

	readonly names = computed(() => {
		this.wordsIn();
		return Object.fromEntries(CMAP_MEASURES.map((item) => [item, measureName(this.words, item)])) as Record<
			CmapMeasure,
			string
		>;
	});

	readonly tiles = computed(() => {
		const data = this.data.data();
		return data ? tilesOf(data, this.words, this.wordsIn().lang) : [];
	});

	readonly chosen = computed(() => {
		const tiles = this.tiles();
		const picked = this.picked();
		return tiles.some((tile) => tile.key === picked) ? picked : firstTile(tiles);
	});

	readonly option = computed(() =>
		customerMapOption(this.colours.tokens(), this.words, this.tiles(), this.measure(), this.chosen(), this.size()),
	);

	readonly scale = computed(() => scaleOf(this.colours.tokens(), this.tiles(), this.measure()));

	readonly side = computed(() => {
		const tile = this.tiles().find((item) => item.key === this.chosen());
		if (!tile) return null;
		// A tile comes from an answer, so the answer is there.
		const data = this.data.data() as InsightCustomerMapResponse;
		return sideOf(this.colours.tokens(), this.words, this.wordsIn().lang, tile, data.countries);
	});

	readonly problem = computed<string | null>(() => {
		const error = this.data.error();
		if (error)
			return error instanceof HttpErrorResponse && error.status === 403 ? 'ins_not_allowed' : 'ins_load_failed';
		return this.data.isSuccess() && !this.tiles().length ? 'ins_nothing_to_show' : null;
	});

	/** A click or Enter on a tile opens it. */
	pick(pick: InsPick): void {
		const key = (pick.data as { name?: string } | null)?.name;
		if (key) this.picked.set(key);
	}

	/** A split bar read aloud: every part with its share. */
	spoken(split: CmapSplit): string {
		return `${split.label}: ${split.parts.map((item) => item.text).join(', ')}`;
	}
}
