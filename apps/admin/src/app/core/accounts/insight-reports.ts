import { yearStartMonth } from '@core/accounts/company-year';
import { BUILDER_DIMENSIONS } from '@core/insights/insights-constants';

import type {
	InsightChartSpec,
	InsightDimension,
	InsightMeasure,
	InsightPreset,
	ReportAggregate,
	ReportBucket,
	ReportDataset,
	ReportDefinitionWriteInput,
	ReportFieldType,
	ReportFilter,
	ReportSpecInput,
	ReportTable,
} from '@saha-textile/contracts';
import type { PeriodPreset } from '@shared/ui/period-picker/period-picker';

/**
 * Business Insights B3: the report builder's sources read from Insights, and the bridge between a report and the
 * Insights chart builder ("Chart this" one way, "Save as report" the other).
 */

/** The sources read from Insights; the API refuses them to anyone without the Insights Reports tab. */
export const INSIGHT_REPORT_SOURCES: readonly ReportDataset[] = [
	'orderLines',
	'orders',
	'customers',
	'returns',
	'stock',
	'purchases',
	'shipments',
];
/** The permission each source also needs (core `INSIGHT_REPORT_AREAS`): its rows are that area's own records. */
export const INSIGHT_REPORT_AREAS: Readonly<Record<string, string>> = {
	orderLines: 'order.index',
	orders: 'order.index',
	returns: 'order.index',
	shipments: 'order.index',
	customers: 'customer.index',
	stock: 'stock.index',
	purchases: 'purchase.index',
};
/** Fields that show what goods cost (core `REPORT_COST_FIELDS`); offered only with `stock.cost`. */
export const REPORT_COST_FIELDS: readonly string[] = ['cost', 'margin', 'marginPercent', 'valueAtCost', 'spent'];
export const REPORT_AGGREGATES: readonly ReportAggregate[] = ['sum', 'count', 'avg', 'min', 'max', 'distinct'];
export const REPORT_BUCKETS: readonly ReportBucket[] = ['day', 'week', 'month', 'quarter', 'fy'];

/** How a column can be summed up: numbers all six ways; words and dates counted; a percent is always worked out. */
export function aggregatesFor(type: ReportFieldType): readonly ReportAggregate[] {
	if (type === 'money' || type === 'number') return REPORT_AGGREGATES;
	if (type === 'percent') return [];
	return ['count', 'distinct'];
}

/* ------------------------------------------------------------------ pivot ---- */

/** A pivot column's key, `<field>@<value>`, as its field and value; a plain column has no value. */
export function pivotPart(key: string): { field: string; value: string | null } {
	const at = key.indexOf('@');
	return at < 0 ? { field: key, value: null } : { field: key.slice(0, at), value: key.slice(at + 1) };
}

export interface PivotHead {
	/** The top header row: a plain column spans both rows, a figure spans its values. */
	top: Array<{ field: string; span: number; plain: boolean }>;
	/** The second row: each pivot column's value. */
	values: string[];
}

/** The two header rows of a pivot table, or null for a plain table. */
export function pivotHead(table: Pick<ReportTable, 'columns'>): PivotHead | null {
	if (!table.columns.some((column) => column.key.includes('@'))) return null;
	const head: PivotHead = { top: [], values: [] };
	for (const column of table.columns) {
		const { field, value } = pivotPart(column.key);
		const last = head.top[head.top.length - 1];
		if (value === null) head.top.push({ field, span: 1, plain: true });
		else if (last && !last.plain && last.field === field) last.span += 1;
		else head.top.push({ field, span: 1, plain: false });
		if (value !== null) head.values.push(value);
	}
	return head;
}

/**
 * ▸ opens a kind into its types: the rows of the same report for one kind, grouped by category, lined up under the
 * parent table's columns (a pivot value the kind never had stays empty).
 */
export function alignRows(
	parent: Pick<ReportTable, 'columns'>,
	sub: ReportTable,
): Array<Array<string | number | null>> {
	const at = new Map(sub.columns.map((column, index) => [column.key === 'category' ? 'kind' : column.key, index]));
	return sub.rows.map((row) =>
		parent.columns.map((column) => {
			const index = at.get(column.key);
			return index === undefined ? null : (row[index] as string | number | null);
		}),
	);
}

/* ------------------------------------------------------------ rows behind ---- */

const dayAfter = (day: string, days: number) => {
	const date = new Date(`${day}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() + days);
	return date.toISOString().slice(0, 10);
};

/**
 * The days a date group covers: a day, a week from Monday, a month, or a quarter or year of the company's books year
 * (owner lock, 12 Dec 2026: from Settings › Company's year start as `/me` sent it; `2026` is the year starting in 2026).
 */
export function bucketRange(value: string, bucket: ReportBucket, startMonth = yearStartMonth()): [string, string] {
	if (bucket === 'day') return [value, value];
	if (bucket === 'week') return [value, dayAfter(value, 6)];
	if (bucket === 'month') return [`${value}-01`, dayAfter(`${dayAfter(`${value}-28`, 4).slice(0, 7)}-01`, -1)];
	const fy = Number(value.slice(0, 4));
	const monthStart = (months: number) =>
		new Date(Date.UTC(fy, startMonth - 1 + months, 1)).toISOString().slice(0, 10);
	if (bucket === 'fy') return [monthStart(0), dayAfter(monthStart(12), -1)];
	const quarter = Number(value.slice(-1));
	return [monthStart((quarter - 1) * 3), dayAfter(monthStart(quarter * 3), -1)];
}

/** A condition that keeps rows whose field reads as a group's value. */
export function groupCondition(field: string, value: string | number | null, bucket?: ReportBucket): ReportFilter {
	if (value === null || value === '' || value === '—') return { field, op: 'empty', values: [] };
	if (bucket) return { field, op: 'between', values: bucketRange(String(value), bucket) };
	return { field, op: 'is', values: [String(value)] };
}

/**
 * A report's conditions with more added that every row must meet: beside its own when they join by all (in a group of
 * their own past ten), else around them, so the report's any / none still reads the same.
 */
export function withConditions(
	spec: Pick<ReportSpecInput, 'filters' | 'match' | 'groups'>,
	conditions: ReportFilter[],
): Required<Pick<ReportSpecInput, 'filters' | 'match' | 'groups'>> {
	const filters = spec.filters ?? [];
	const groups = spec.groups ?? [];
	const match = spec.match ?? 'all';
	if (match !== 'all') return { match: 'all', filters: conditions, groups: [{ match, filters, groups }] };
	if (filters.length + conditions.length <= 10) return { match, filters: [...filters, ...conditions], groups };
	return { match, filters, groups: [...groups, { match: 'all', filters: conditions }] };
}

/**
 * Right-click a number: the same report as a plain list of the rows behind that number (the row's groups and the
 * pivot column's value as conditions), with the order column first when the data has one.
 */
export function behindSpec(
	spec: ReportSpecInput,
	row: ReadonlyArray<string | number | null>,
	key: string,
	offersOrder: boolean,
): ReportSpecInput {
	const groupBy = spec.groupBy ?? [];
	const buckets = spec.buckets ?? {};
	const conditions = groupBy.map((field, index) =>
		groupCondition(field, row[index] as string | number | null, buckets[field]),
	);
	const { value } = pivotPart(key);
	if (spec.pivot && value !== null) conditions.push(groupCondition(spec.pivot, value, buckets[spec.pivot]));
	return {
		dataset: spec.dataset,
		columns: [...(offersOrder && !spec.columns.includes('order') ? ['order'] : []), ...spec.columns].slice(0, 20),
		...withConditions(spec, conditions),
		groupBy: [],
		totals: spec.totals ?? [],
		sort: null,
	};
}

/* ------------------------------------------------------ the chart builder ---- */

const TIME: readonly ReportBucket[] = REPORT_BUCKETS;
/** Report columns that are Insights groupings of the same name. */
const SAME_NAME: readonly InsightDimension[] = [
	'weekday',
	'hour',
	'kind',
	'category',
	'product',
	'state',
	'city',
	'country',
	'market',
	'channel',
	'payment',
	'currency',
	'customerType',
	'priceBand',
	'fabric',
	'colour',
	'occasion',
	'saleEvent',
	'supplier',
];
/** What an orders report can group by (the rest describe lines). */
const ORDER_FIELDS = [
	'date',
	'weekday',
	'hour',
	'customerType',
	'state',
	'city',
	'country',
	'market',
	'channel',
	'payment',
	'currency',
	'saleEvent',
];

/** An Insights grouping as a report column, with its date group. */
export function dimField(dim: InsightDimension): { field: string; bucket: ReportBucket | null } {
	return (TIME as readonly string[]).includes(dim)
		? { field: 'date', bucket: dim as ReportBucket }
		: { field: dim, bucket: null };
}

/** A report column (with its date group) as an Insights grouping, or null when Insights has none. */
export function fieldDim(field: string, bucket: ReportBucket | undefined): InsightDimension | null {
	if (field === 'date') return bucket ?? 'day';
	return (SAME_NAME as readonly string[]).includes(field) ? (field as InsightDimension) : null;
}

interface MeasureField {
	dataset: 'orderLines' | 'orders';
	field: string;
	aggregate: ReportAggregate;
	/** New customers: customers counted on their first orders only. */
	newOnly?: true;
}
/** Each Insights number as a report column and how it is summed up. */
export const MEASURE_FIELDS: Readonly<Record<InsightMeasure, MeasureField>> = {
	sales: { dataset: 'orderLines', field: 'sales', aggregate: 'sum' },
	pieces: { dataset: 'orderLines', field: 'pieces', aggregate: 'sum' },
	discounts: { dataset: 'orderLines', field: 'discount', aggregate: 'sum' },
	gst: { dataset: 'orderLines', field: 'gst', aggregate: 'sum' },
	margin: { dataset: 'orderLines', field: 'margin', aggregate: 'sum' },
	marginPct: { dataset: 'orderLines', field: 'marginPercent', aggregate: 'sum' },
	cost: { dataset: 'orderLines', field: 'cost', aggregate: 'sum' },
	orders: { dataset: 'orderLines', field: 'order', aggregate: 'distinct' },
	customers: { dataset: 'orderLines', field: 'customer', aggregate: 'distinct' },
	newCustomers: { dataset: 'orderLines', field: 'customer', aggregate: 'distinct', newOnly: true },
	aov: { dataset: 'orders', field: 'sales', aggregate: 'avg' },
};

/** "Chart this": the report's first group, first figure and its pivot (or second group) for the chart builder. */
export function chartThisParams(
	spec: ReportSpecInput,
): { measure: InsightMeasure; dim: InsightDimension; split: InsightDimension | null } | null {
	if (spec.dataset !== 'orderLines' && spec.dataset !== 'orders') return null;
	const groupBy = spec.groupBy ?? [];
	const buckets = spec.buckets ?? {};
	const first = groupBy[0];
	const dim = first ? fieldDim(first, buckets[first]) : null;
	if (!dim || !BUILDER_DIMENSIONS.includes(dim)) return null;
	const aggregates = spec.aggregates ?? {};
	const measure = spec.columns
		.filter((column) => !groupBy.includes(column))
		.map((column) =>
			(Object.keys(MEASURE_FIELDS) as InsightMeasure[]).find((key) => {
				const m = MEASURE_FIELDS[key];
				return (
					!m.newOnly &&
					m.dataset === spec.dataset &&
					m.field === column &&
					(aggregates[column] ?? 'sum') === m.aggregate
				);
			}),
		)
		.find((key) => key !== undefined);
	if (!measure) return null;
	const second = spec.pivot ?? groupBy[1] ?? null;
	if (!second) return { measure, dim, split: null };
	const split = fieldDim(second, buckets[second]);
	if (!split || split === dim || !(BUILDER_DIMENSIONS.includes(split) || split === 'category')) return null;
	return { measure, dim, split };
}

/** Insights dates that the report builder also moves with (the rest are saved as their days). */
const MOVING: Partial<Record<InsightPreset, PeriodPreset>> = {
	today: 'today',
	last_7_days: 'last_7_days',
	last_30_days: 'last_30_days',
	this_month: 'this_month',
	last_month: 'last_month',
	this_quarter: 'current_quarter',
	this_fy: 'this_fy',
	last_fy: 'last_fy',
	last_12_months: 'last_12_months',
};

/**
 * "Save as report": the chart as a saved report on order lines (orders for the average bill). Null when a report
 * can't say the same thing: a chart filtered by the filter bar, or a grouping the source lacks.
 */
export function reportFromChart(
	chart: InsightChartSpec,
	name: string,
	range: { from: string; to: string },
): ReportDefinitionWriteInput | null {
	const { exclude, ...filters } = chart.filters;
	if (Object.keys(filters).length || exclude?.length || chart.conditions) return null;
	// Returns, stock, purchases and running costs are not order data: a report on orders can't say the same thing.
	if (!(chart.measure in MEASURE_FIELDS)) return null;
	const m = MEASURE_FIELDS[chart.measure as InsightMeasure];
	const dim = dimField(chart.dim as InsightDimension);
	const split = chart.split ? dimField(chart.split as InsightDimension) : null;
	if (split?.field === dim.field) return null;
	if (m.dataset === 'orders' && [dim, ...(split ? [split] : [])].some((part) => !ORDER_FIELDS.includes(part.field)))
		return null;
	const buckets: Record<string, ReportBucket> = {};
	for (const part of [dim, split]) if (part?.bucket) buckets[part.field] = part.bucket;
	return {
		name: name.slice(0, 80),
		spec: {
			dataset: m.dataset,
			columns: [dim.field, ...(split ? [split.field] : []), m.field],
			filters: m.newOnly ? [{ field: 'customerType', op: 'is', values: ['new'] }] : [],
			groupBy: [dim.field],
			pivot: split?.field ?? null,
			aggregates: m.aggregate === 'sum' ? {} : { [m.field]: m.aggregate },
			buckets,
		},
		periodPreset: MOVING[chart.preset] ?? null,
		from: range.from,
		to: range.to,
	};
}
