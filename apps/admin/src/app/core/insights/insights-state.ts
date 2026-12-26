import { computed, Injectable, signal } from '@angular/core';

import type { InsightParams } from './insights.gateway';
import type { InsightCompare, InsightPreset } from '@saha-textile/contracts';

/** The filter bar's fields that narrow every chart (`InsightFilters` in the contracts, less `exclude`). */
export const FILTER_KEYS = [
	'kind',
	'category',
	'product',
	'state',
	'city',
	'country',
	'market',
	'channel',
	'customerType',
	'payment',
	'currency',
	'fabric',
	'colour',
	'occasion',
	'priceBand',
	'saleEvent',
	'coupon',
	'supplier',
] as const;
export type InsightFilterKey = (typeof FILTER_KEYS)[number];

const PRESETS: readonly InsightPreset[] = [
	'today',
	'yesterday',
	'last_7_days',
	'last_30_days',
	'last_90_days',
	'this_month',
	'last_month',
	'this_quarter',
	'this_fy',
	'last_fy',
	'last_12_months',
	'season',
	'custom',
];
const COMPARES: readonly InsightCompare[] = ['last_year', 'previous', 'none'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface InsightDates {
	preset: InsightPreset;
	from: string | null;
	to: string | null;
	season: string | null;
	compare: InsightCompare;
}

/** One chip in the filter bar: a filter, or something left out. */
export interface InsightChip {
	key: InsightFilterKey | 'exclude';
	value: string;
	name: string;
}

/** Where "Make this my default" keeps a person's usual dates, on this device only. */
export const DEFAULT_DATES_KEY = 'saha-textile-insights-dates';

export const START_DATES: InsightDates = {
	preset: 'last_30_days',
	from: null,
	to: null,
	season: null,
	compare: 'last_year',
};

type Query = Record<string, string | null>;

/** Whether what a chart is asked for is narrowed: a filter, or something left out. The dates are not a filter. */
export function isFiltered(params: InsightParams): boolean {
	return FILTER_KEYS.some((key) => !!params[key]) || !!(params['exclude'] as readonly string[] | undefined)?.length;
}

/**
 * What every chart on an Insights page reads (brief "The filter bar"): the dates, the compare choice,
 * the filters and what is left out. The page address holds all of it, so a copied link opens the same
 * view; the names shown on the chips travel with it.
 */
@Injectable()
export class InsightsState {
	readonly dates = signal<InsightDates>(START_DATES);
	readonly filters = signal<Partial<Record<InsightFilterKey, string>>>({});
	readonly exclude = signal<readonly string[]>([]);
	/** Names for the chips, keyed `<key>:<value>`. */
	readonly names = signal<Readonly<Record<string, string>>>({});

	readonly params = computed<InsightParams>(() => {
		const dates = this.dates();
		return {
			preset: dates.preset,
			from: dates.preset === 'custom' ? dates.from : null,
			to: dates.preset === 'custom' ? dates.to : null,
			season: dates.preset === 'season' ? dates.season : null,
			compare: dates.compare,
			...this.filters(),
			exclude: this.exclude(),
		};
	});

	readonly chips = computed<InsightChip[]>(() => {
		const names = this.names();
		const name = (key: string, value: string) => names[`${key}:${value}`] ?? value;
		return [
			...Object.entries(this.filters()).map(([key, value]) => ({
				key: key as InsightFilterKey,
				value: value as string,
				name: name(key, value as string),
			})),
			...this.exclude().map((value) => ({ key: 'exclude' as const, value, name: name('exclude', value) })),
		];
	});

	setDates(dates: Partial<InsightDates>): void {
		this.dates.update((now) => ({ ...now, ...dates }));
	}

	/** Narrows every chart to one value; the same value again takes the filter off. */
	filter(key: InsightFilterKey, value: string, name: string): void {
		if (this.filters()[key] === value) {
			this.unfilter(key);
			return;
		}
		this.filters.update((now) => ({ ...now, [key]: value }));
		this.names.update((now) => ({ ...now, [`${key}:${value}`]: name }));
	}

	unfilter(key: InsightFilterKey): void {
		this.filters.update((now) => Object.fromEntries(Object.entries(now).filter(([k]) => k !== key)));
	}

	/** "Leave this out": `<dimension>:<value>`, at most ten. */
	leaveOut(dim: string, value: string, name: string): void {
		const exclusion = `${dim}:${value}`;
		if (this.exclude().includes(exclusion) || this.exclude().length >= 10) return;
		this.exclude.update((now) => [...now, exclusion]);
		this.names.update((now) => ({ ...now, [`exclude:${exclusion}`]: name }));
	}

	putBack(exclusion: string): void {
		this.exclude.update((now) => now.filter((item) => item !== exclusion));
	}

	removeChip(chip: InsightChip): void {
		if (chip.key === 'exclude') this.putBack(chip.value);
		else this.unfilter(chip.key);
	}

	clear(): void {
		this.filters.set({});
		this.exclude.set([]);
	}

	/** The page address's view of the state; empty values are taken off the address. */
	toQuery(): Query {
		const dates = this.dates();
		const out: Query = {
			preset: dates.preset,
			from: dates.preset === 'custom' ? dates.from : null,
			to: dates.preset === 'custom' ? dates.to : null,
			season: dates.preset === 'season' ? dates.season : null,
			compare: dates.compare,
			exclude: this.exclude().length ? this.exclude().join(',') : null,
		};
		for (const key of FILTER_KEYS) out[key] = this.filters()[key] ?? null;
		const names = Object.entries(this.names()).filter(([id]) =>
			this.chips().some((chip) => `${chip.key}:${chip.value}` === id),
		);
		out['names'] = names.length ? JSON.stringify(Object.fromEntries(names)) : null;
		return out;
	}

	/** Reads a page address; anything malformed falls back to the start (or the person's default dates). */
	fromQuery(read: (key: string) => string | null, fallback: InsightDates = START_DATES): void {
		const preset = read('preset') as InsightPreset | null;
		const compare = read('compare') as InsightCompare | null;
		const from = read('from');
		const to = read('to');
		const dates: InsightDates = preset && PRESETS.includes(preset) ? { ...START_DATES, preset } : { ...fallback };
		if (dates.preset === 'custom' && !(from && to && DAY.test(from) && DAY.test(to) && from <= to))
			Object.assign(dates, { preset: START_DATES.preset });
		if (dates.preset === 'custom') Object.assign(dates, { from, to });
		if (dates.preset === 'season') {
			const season = read('season');
			if (season) dates.season = season;
			else dates.preset = START_DATES.preset;
		}
		if (compare && COMPARES.includes(compare)) dates.compare = compare;
		this.dates.set(dates);
		const filters: Partial<Record<InsightFilterKey, string>> = {};
		for (const key of FILTER_KEYS) {
			const value = read(key);
			if (value) filters[key] = value;
		}
		this.filters.set(filters);
		this.exclude.set(
			(read('exclude') ?? '')
				.split(',')
				.filter((item) => /^[a-zA-Z]+:./.test(item))
				.slice(0, 10),
		);
		this.names.set(readNames(read('names')));
	}
}

function readNames(raw: string | null): Record<string, string> {
	if (!raw) return {};
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
		return Object.fromEntries(
			Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
		);
	} catch {
		return {};
	}
}

/** A person's saved default dates, or the start. */
export function savedDates(storage: Storage | null): InsightDates {
	try {
		const raw = storage?.getItem(DEFAULT_DATES_KEY);
		if (!raw) return START_DATES;
		const parsed = JSON.parse(raw) as Partial<InsightDates>;
		return parsed.preset &&
			PRESETS.includes(parsed.preset) &&
			parsed.preset !== 'custom' &&
			parsed.preset !== 'season'
			? {
					...START_DATES,
					preset: parsed.preset,
					compare: parsed.compare && COMPARES.includes(parsed.compare) ? parsed.compare : START_DATES.compare,
				}
			: START_DATES;
	} catch {
		return START_DATES;
	}
}

export function saveDates(storage: Storage | null, dates: InsightDates): void {
	try {
		storage?.setItem(DEFAULT_DATES_KEY, JSON.stringify({ preset: dates.preset, compare: dates.compare }));
	} catch {
		// Private windows refuse storage; the default then simply is not kept.
	}
}
