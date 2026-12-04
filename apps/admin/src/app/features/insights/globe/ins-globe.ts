import { Component, computed, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { asapScheduler, filter, observeOn } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { InsightsGlobeGateway } from '@core/insights/insights-globe.gateway';
import { type AtlasPlace, type AtlasRange, mapFiles } from '@shared/ui/order-atlas/order-atlas';
import { OrderAtlasComponent } from '@shared/ui/order-atlas/order-atlas.component';
import { PeriodPicker, type PeriodChoice } from '@shared/ui/period-picker/period-picker';

import { GLOBE_PRESETS, type GlobePreset, globeFormat, globeLabels, globeSource, ordersScope } from './globe-words';
import { known } from '../charts/base';

import type { InsightParams } from '@core/insights/insights.gateway';
import type { AtlasOrderRow } from '@shared/ui/order-atlas/order-list-panel';

/** The page's own date fields, which the card's chips replace. */
const PAGE_DATES = new Set(['preset', 'from', 'to', 'season', 'compare']);

/**
 * Insights dashboard › "Where orders come from": the order globe as a large card (owner-approved brief,
 * section 11). Orders count where they ship to; the page's filter bar applies at every level; the dates are
 * the card's own chips, with Custom range on the admin's range picker. A row opens its order; Open all opens
 * Admin › Orders narrowed to the place and the dates.
 */
@Component({
	selector: 'app-ins-globe',
	imports: [TranslocoModule, PeriodPicker, OrderAtlasComponent],
	templateUrl: './ins-globe.html',
})
export class InsGlobe {
	/** The page's filter bar (its own dates are left out: the card has its own). */
	readonly params = input.required<InsightParams>();
	/** Turns animation off whatever the system says (tests). */
	readonly reducedMotion = input<boolean | undefined>(undefined);

	private readonly gateway = inject(InsightsGlobeGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly router = inject(Router);

	readonly presets = GLOBE_PRESETS;
	readonly preset = signal<GlobePreset>('last_30_days');
	readonly custom = signal<{ from: string; to: string } | null>(null);
	readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });
	/**
	 * Fires when a language file has loaded: the globe's words are written in code, and a first visit may draw
	 * the card before the file arrives. After the current render, since a file can load while a template is drawn.
	 */
	private readonly loaded = toSignal(
		this.transloco.events$.pipe(
			filter((event) => event.type === 'translationLoadSuccess'),
			observeOn(asapScheduler),
		),
	);
	/** The page's language, anew whenever its words arrive. */
	private readonly wordsIn = computed(() => ({ lang: this.lang(), loaded: this.loaded() }));

	private readonly words = (key: string, values?: Record<string, unknown>) => this.transloco.translate(key, values);
	/** New words only when they read differently: a file that changes nothing never rebuilds the globe. */
	readonly labels = computed(
		() => {
			this.wordsIn();
			return globeLabels(this.words);
		},
		{ equal: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
	);
	readonly format = computed(() => {
		this.labels();
		return globeFormat(this.words);
	});
	readonly maps = mapFiles(runtimeConfig.mapsUrl);

	/** The query of every read: the filter bar's fields with the card's dates. */
	private readonly query = computed<InsightParams>(() => {
		const filters = Object.fromEntries(Object.entries(this.params()).filter(([key]) => !PAGE_DATES.has(key)));
		const custom = this.custom();
		return this.preset() === 'custom' && custom
			? { ...filters, preset: 'custom', from: custom.from, to: custom.to, compare: 'none' }
			: { ...filters, preset: this.preset(), compare: 'none' };
	});

	readonly range = computed<AtlasRange>(() => {
		this.labels();
		const query = this.query();
		const custom = this.custom();
		const label =
			this.preset() === 'custom' && custom
				? `${this.format().day(custom.from)} – ${this.format().day(custom.to)}`
				: this.transloco.translate(`ins_preset_${this.preset()}`);
		return { key: JSON.stringify(query), from: String(query['from'] ?? ''), to: String(query['to'] ?? ''), label };
	});

	/** The dates the API resolved last, and each place's countries, for Open all. */
	private lastRange = { from: '', to: '' };
	private readonly countries = new Map<string, string[]>();

	readonly source = globeSource(
		this.gateway,
		() => this.query(),
		{
			status: (status) => known(this.words, `ord_status_${status}`, status),
			walkIn: () => this.words('ins_globe_walk_in'),
		},
		(answer) => {
			this.lastRange = answer.range;
			if (answer.path)
				this.countries.set(answer.path.map((place) => place.key).join('/'), answer.countries ?? []);
		},
	);

	pick(preset: GlobePreset): void {
		this.preset.set(preset);
	}

	setCustom(choice: PeriodChoice): void {
		this.custom.set({ from: choice.from as string, to: choice.to as string });
		this.preset.set('custom');
	}

	openOrder(row: AtlasOrderRow): void {
		void this.router.navigate(['/order/details', row.id]);
	}

	openAll({ path }: { path: readonly AtlasPlace[] }): void {
		const countries = this.countries.get(path.map((place) => place.key).join('/')) ?? [];
		void this.router.navigate(['/order'], { queryParams: ordersScope(path, this.lastRange, countries) });
	}
}
