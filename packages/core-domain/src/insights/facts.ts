import { type InsightConditionTree, conditionsPass } from './conditions';

const daysBetween = (from: string, to: string) =>
	Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * Facts for the chart builder's returns, stock, purchases and running-costs sources: one row per thing counted
 * (a cost layer on the shelf, a purchase line, a month of one expense ledger), carrying what it can be grouped
 * by and the figures it adds. Grouping and conditions are worked out here, so the database adapter only reads.
 */
export interface InsightFact {
	/** The day it counts on: when the stock arrived, the bill's day, the month an expense was booked (its first day). */
	day: string | null;
	/** Category ids from the top of the tree down to the product's. */
	path: string[];
	/** What it can be grouped by, as ids (a product, a supplier, a location, a ledger group). */
	dims: Record<string, string | null>;
	/** What conditions read besides the day: names a person would type. */
	attrs: Record<string, string | number | null>;
	/** The figures it adds, by measure. */
	values: Record<string, number>;
}

/** How long stock has been on the shelf, in the bands the builder groups by. */
export const INSIGHT_AGE_BANDS = ['0_30', '31_90', '91_180', 'over_180'] as const;
export type InsightAgeBand = (typeof INSIGHT_AGE_BANDS)[number];

export function ageBandOf(days: number): InsightAgeBand {
	if (days <= 30) return '0_30';
	if (days <= 90) return '31_90';
	return days <= 180 ? '91_180' : 'over_180';
}

export interface InsightFactGroup {
	key: string | null;
	split: string | null;
	value: number;
}

export interface InsightFactQuery {
	measure: string;
	dim: string;
	split: string | null;
	/** Today in India, for ages. */
	today: string;
	/** Which level of the category tree is a "kind" (1 = top). */
	kindLevel: number;
	conditions?: InsightConditionTree | null;
	/** The condition fields that hold numbers. */
	numeric: ReadonlySet<string>;
	/** The filter bar's choices this source is described by (the rest are left out before they get here). */
	filters?: Readonly<Record<string, string>>;
	/** The filter bar's "leave out" items, `<field>:<value>`, of fields this source is described by. */
	exclude?: readonly string[];
}

/** What a fact says about itself: its attributes, its month and, for stock, its age. */
function readFact(fact: InsightFact, today: string): (field: string) => string | number | null {
	const age = fact.day ? daysBetween(fact.day, today) : null;
	return (field) => {
		if (field === 'month') return fact.day ? fact.day.slice(0, 7) : null;
		if (field === 'ageDays') return age;
		if (field === 'ageBand') return age === null ? null : ageBandOf(age);
		return fact.attrs[field] ?? null;
	};
}

/** The group a fact falls in for one grouping, or null when it has none. */
export function factKey(fact: InsightFact, dim: string, query: Pick<InsightFactQuery, 'today' | 'kindLevel'>) {
	switch (dim) {
		case 'day':
			return fact.day;
		case 'month':
			return fact.day ? fact.day.slice(0, 7) : null;
		case 'kind':
			return fact.path.length ? (fact.path[Math.min(query.kindLevel, fact.path.length) - 1] as string) : null;
		case 'category':
			return fact.path.length ? (fact.path[fact.path.length - 1] as string) : null;
		case 'ageBand':
			return fact.day ? ageBandOf(daysBetween(fact.day, query.today)) : null;
		default:
			return fact.dims[dim] ?? null;
	}
}

/** Whether a fact is described by one filter bar value: within a type of saree, or that exact kind, saree or term. */
function factHolds(fact: InsightFact, field: string, value: string, query: InsightFactQuery): boolean {
	return field === 'category' ? fact.path.includes(value) : factKey(fact, field, query) === value;
}

/** A fact stays when it holds every filter bar choice and none of the values left out. */
function factPassesFilters(fact: InsightFact, query: InsightFactQuery): boolean {
	for (const [field, value] of Object.entries(query.filters ?? {}))
		if (!factHolds(fact, field, value, query)) return false;
	return !(query.exclude ?? []).some((item) => {
		const at = item.indexOf(':');
		return factHolds(fact, item.slice(0, at), item.slice(at + 1), query);
	});
}

/** The facts that pass the filter bar and the conditions, added up by group (and split). */
export function foldFacts(facts: readonly InsightFact[], query: InsightFactQuery): InsightFactGroup[] {
	const groups = new Map<string, InsightFactGroup>();
	for (const fact of facts) {
		if (!factPassesFilters(fact, query)) continue;
		if (query.conditions && !conditionsPass(query.conditions, readFact(fact, query.today), query.numeric)) continue;
		const key = factKey(fact, query.dim, query);
		const split = query.split ? factKey(fact, query.split, query) : null;
		const id = JSON.stringify([key, split]);
		const group = groups.get(id) ?? { key, split, value: 0 };
		group.value += fact.values[query.measure] ?? 0;
		groups.set(id, group);
	}
	return [...groups.values()];
}
