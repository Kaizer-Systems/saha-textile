import { Component, computed, DOCUMENT, inject, input, output, type TemplateRef, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbOffcanvas } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { PRICE_BANDS } from '@core/insights/insights-constants';
import { type InsightFilterKey, InsightsState, saveDates } from '@core/insights/insights-state';
import { INSIGHT_KEYS, InsightsGateway } from '@core/insights/insights.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { PeriodPicker, type PeriodChoice } from '@shared/ui/period-picker/period-picker';

import { countryName, dayLabel, known, nameIn } from '../charts/base';

import type { InsightAccessResponse, InsightCompare, InsightPreset } from '@saha-textile/contracts';

/** The ready-made dates, in the brief's order. */
export const DATE_CHIPS: readonly InsightPreset[] = [
	'today',
	'yesterday',
	'last_7_days',
	'last_30_days',
	'this_month',
	'last_month',
	'this_quarter',
	'this_fy',
	'last_fy',
];
export const COMPARE_CHOICES: readonly InsightCompare[] = ['last_year', 'previous', 'none'];

/** A More filters field: where its choices come from. */
export interface FilterField {
	key: InsightFilterKey;
	/** Fixed choices (word keys by value), or none to read them from the sales of the dates picked. */
	fixed?: Readonly<Record<string, string>>;
	/** A text box instead of a list. */
	text?: boolean;
	/** Shown only when Settings › Insights names the attribute. */
	role?: 'fabric' | 'colour' | 'occasion';
}

export const FILTER_FIELDS: readonly FilterField[] = [
	{ key: 'kind' },
	{ key: 'category' },
	{ key: 'fabric', role: 'fabric' },
	{ key: 'colour', role: 'colour' },
	{ key: 'occasion', role: 'occasion' },
	{ key: 'priceBand', fixed: Object.fromEntries(PRICE_BANDS.map((band) => [band, `ins_band_${band}`])) },
	{ key: 'state' },
	{ key: 'city' },
	{ key: 'country' },
	{ key: 'market', fixed: { india: 'ins_market_india', abroad: 'ins_market_abroad' } },
	{ key: 'customerType', fixed: { new: 'ins_customer_new', returning: 'ins_customer_returning' } },
	{ key: 'payment' },
	{ key: 'currency' },
	{ key: 'channel', fixed: { shop: 'ins_channel_shop', admin: 'ins_channel_admin', counter: 'ins_channel_counter' } },
	{ key: 'saleEvent' },
	{ key: 'coupon', text: true },
	{ key: 'supplier' },
];

/** Minutes since the summaries were refreshed, for "Updated N min ago". */
export function minutesAgo(refreshedAt: string | null | undefined, now: number): number | null {
	if (!refreshedAt) return null;
	return Math.max(0, Math.round((now - Date.parse(refreshedAt)) / 60_000));
}

/**
 * One choice list of More filters: the values the shop's sales hold for the dates picked, with their
 * names, read when the panel opens.
 */
@Component({
	selector: 'app-ins-filter-field',
	imports: [TranslocoModule],
	template: `
		<label
			class="form-label"
			[for]="'ins_filter_' + field().key"
		>
			{{ 'ins_dim_' + field().key | transloco }}
		</label>
		@if (field().text) {
			<input
				class="form-control"
				[id]="'ins_filter_' + field().key"
				[value]="state.filters()[field().key] ?? ''"
				(change)="choose($any($event.target).value, $any($event.target).value)"
			/>
		} @else {
			<select
				class="form-select"
				[id]="'ins_filter_' + field().key"
				(change)="pick($any($event.target))"
			>
				<option value="">{{ 'ins_any' | transloco }}</option>
				@for (choice of choices(); track choice.value) {
					<option
						[value]="choice.value"
						[selected]="state.filters()[field().key] === choice.value"
					>
						{{ choice.name }}
					</option>
				}
			</select>
		}
	`,
})
export class InsFilterField {
	readonly state = inject(InsightsState);
	private readonly gateway = inject(InsightsGateway);
	private readonly transloco = inject(TranslocoService);
	readonly field = input.required<FilterField>();
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });

	/** The other filters stay on, so the choices are what is left; this field's own filter is not applied. */
	readonly values = injectQuery(() => {
		const field = this.field();
		const params = { ...this.state.params(), [field.key]: null, dim: field.key, top: 60, measure: 'sales' };
		return {
			queryKey: INSIGHT_KEYS.read('breakdown', params),
			queryFn: () => firstValueFrom(this.gateway.read('breakdown', params)),
			enabled: !field.fixed && !field.text,
		};
	});

	readonly choices = computed(() => {
		const field = this.field();
		const w = (key: string) => this.transloco.translate(key);
		if (field.fixed) return Object.entries(field.fixed).map(([value, word]) => ({ value, name: w(word) }));
		const lang = this.lang();
		return (this.values.data()?.rows ?? [])
			.filter((row) => row.key !== 'null')
			.map((row) => ({
				value: row.key,
				name:
					field.key === 'payment'
						? known(w, `ins_payment_${row.key}`, row.key)
						: field.key === 'country'
							? countryName(row.key, lang)
							: nameIn(row.label, lang) || row.key,
			}));
	});

	pick(select: HTMLSelectElement): void {
		this.choose(select.value, select.selectedOptions[0]?.text.trim() ?? select.value);
	}

	choose(value: string, name: string): void {
		const key = this.field().key;
		if (!value) this.state.unfilter(key);
		else if (this.state.filters()[key] !== value) this.state.filter(key, value, name);
	}
}

/**
 * The filter bar (brief "The filter bar"): one row above the charts that filters everything below it.
 * Ready-made dates and the owner's festival seasons as chips, a custom range through the admin's period
 * picker, Compare with, the chips of what is filtered or left out, More filters in a side panel, and
 * when the figures were last brought up to date. On a phone it folds to one row that opens the panel.
 */
@Component({
	selector: 'app-ins-filter-bar',
	imports: [TranslocoModule, PeriodPicker, InsFilterField],
	templateUrl: './filter-bar.html',
})
export class InsFilterBar {
	readonly state = inject(InsightsState);
	private readonly offcanvas = inject(NgbOffcanvas);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly page = inject(DOCUMENT);

	readonly access = input<InsightAccessResponse | null>(null);
	readonly refreshedAt = input<string | null>(null);
	/** For tests; the page passes the time it last read. */
	readonly now = input<number>(Date.now());
	readonly changed = output<void>();

	readonly panel = viewChild.required<TemplateRef<unknown>>('panel');
	readonly chips = DATE_CHIPS;
	readonly compares = COMPARE_CHOICES;

	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });

	/** The owner's seasons, the latest three. */
	readonly seasons = computed(() => {
		const lang = this.lang();
		return [...(this.access()?.settings.seasons ?? [])]
			.sort((a, b) => b.from.localeCompare(a.from))
			.slice(0, 3)
			.map((season) => ({ id: season.id, name: nameIn(season.name, lang) }));
	});

	readonly fields = computed(() => {
		const roles = this.access()?.settings.attributeRoles;
		return FILTER_FIELDS.filter((field) => !field.role || !!roles?.[field.role]);
	});

	readonly minutes = computed(() => minutesAgo(this.refreshedAt(), this.now()));

	/** The dates as one phrase, for the phone row and the custom chip. */
	readonly datesName = computed(() => {
		this.lang();
		const dates = this.state.dates();
		const w = (key: string) => this.transloco.translate(key);
		if (dates.preset === 'custom')
			return `${dayLabel(dates.from as string, w)} – ${dayLabel(dates.to as string, w)}`;
		if (dates.preset === 'season')
			return this.seasons().find((season) => season.id === dates.season)?.name ?? w('ins_preset_season');
		return w(`ins_preset_${dates.preset}`);
	});

	setPreset(preset: InsightPreset): void {
		this.state.setDates({ preset, from: null, to: null, season: null });
		this.changed.emit();
	}

	setSeason(id: string): void {
		this.state.setDates({ preset: 'season', season: id, from: null, to: null });
		this.changed.emit();
	}

	setCustom(choice: PeriodChoice): void {
		if (choice.period !== 'custom') return;
		this.state.setDates({ preset: 'custom', from: choice.from as string, to: choice.to as string, season: null });
		this.changed.emit();
	}

	setCompare(compare: InsightCompare): void {
		this.state.setDates({ compare });
		this.changed.emit();
	}

	openPanel(): void {
		this.offcanvas.open(this.panel(), {
			position: this.narrow() ? 'bottom' : 'end',
			panelClass: 'ins-panel',
			ariaLabelledBy: 'ins_panel_title',
		});
	}

	closePanel(): void {
		this.offcanvas.dismiss();
	}

	private narrow(): boolean {
		return (this.page.defaultView as Window).innerWidth < 576;
	}

	makeDefault(): void {
		saveDates(this.page.defaultView?.localStorage ?? null, this.state.dates());
		this.notifier.showSuccess(this.transloco.translate('ins_default_saved'));
	}
}
