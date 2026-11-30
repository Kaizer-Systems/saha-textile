/**
 * Business Insights B3 (owner, 2026-11-29): the report builder's counts, averages, lowest, highest and distinct
 * alongside sums, date groups (day, week, month, quarter, financial year), and the Columns shelf that turns a
 * grouped list into a pivot. Pure helpers used by `runReport`; a spec without them reads exactly as before.
 */

export type ReportAggregate = 'sum' | 'count' | 'avg' | 'min' | 'max' | 'distinct';
/** B3's new "Report on" sources, read from the Insights summaries, stock, purchases and shipments. */
export type InsightReportDataset =
	'orderLines' | 'orders' | 'customers' | 'returns' | 'stock' | 'purchases' | 'shipments';
export type ReportBucket = 'day' | 'week' | 'month' | 'quarter' | 'fy';

export const REPORT_AGGREGATES: readonly ReportAggregate[] = ['sum', 'count', 'avg', 'min', 'max', 'distinct'];
export const REPORT_BUCKETS: readonly ReportBucket[] = ['day', 'week', 'month', 'quarter', 'fy'];
/** The most columns a pivot spreads its values over; the rest are left out, in their sorted order. */
export const PIVOT_MAX_VALUES = 24;

export const INSIGHT_REPORT_DATASETS: readonly InsightReportDataset[] = [
	'orderLines',
	'orders',
	'customers',
	'returns',
	'stock',
	'purchases',
	'shipments',
];
/**
 * The permission each B3 source also needs, beyond Insights: its rows are the area's own records (order numbers,
 * customers, stock, suppliers), so a reader sees them only where that area is open to them.
 */
export const INSIGHT_REPORT_AREAS: Readonly<Record<InsightReportDataset, string>> = {
	orderLines: 'order.index',
	orders: 'order.index',
	returns: 'order.index',
	shipments: 'order.index',
	customers: 'customer.index',
	stock: 'stock.index',
	purchases: 'purchase.index',
};
/** Fields of the B3 sources that show what goods cost; they stay empty for anyone without `stock.cost`. */
export const REPORT_COST_FIELDS: readonly string[] = ['cost', 'margin', 'marginPercent', 'valueAtCost', 'spent'];

/** Aggregates that read numbers; count and distinct read any value. */
export const NUMERIC_AGGREGATES: readonly ReportAggregate[] = ['sum', 'avg', 'min', 'max'];

/**
 * A day as its group: itself, the Monday that starts its week, `YYYY-MM`, `<fy>-Q<n>` (the financial year runs
 * from April, named by the year it starts) or the financial year. Anything after the date (a time) is ignored.
 */
export function bucketOf(value: string, bucket: ReportBucket): string {
	const day = value.slice(0, 10);
	if (bucket === 'day') return day;
	if (bucket === 'month') return day.slice(0, 7);
	const year = Number(day.slice(0, 4));
	const month = Number(day.slice(5, 7));
	const fy = month >= 4 ? year : year - 1;
	if (bucket === 'fy') return String(fy);
	if (bucket === 'quarter') return `${fy}-Q${Math.floor(((month + 8) % 12) / 3) + 1}`;
	const monday = new Date(`${day}T00:00:00Z`);
	monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
	return monday.toISOString().slice(0, 10);
}

const present = (value: unknown): boolean => value !== null && value !== undefined && value !== '';

/** One figure for a group's values: how many, how many different, the average, the lowest or the highest. */
export function summarise(values: readonly unknown[], aggregate: Exclude<ReportAggregate, 'sum'>): number | null {
	const filled = values.filter(present);
	if (aggregate === 'count') return filled.length;
	if (aggregate === 'distinct') return new Set(filled.map((value) => String(value))).size;
	const numbers = filled.filter((value): value is number => typeof value === 'number');
	if (!numbers.length) return null;
	if (aggregate === 'min') return Math.min(...numbers);
	if (aggregate === 'max') return Math.max(...numbers);
	return numbers.reduce((total, value) => total + value, 0) / numbers.length;
}

/** A value as a pivot column names it; a missing value is "—". */
export const pivotLabel = (value: unknown): string => (present(value) ? String(value) : '—');

/** Pivot column values in order: numbers and dates by value, words alphabetically, at most `PIVOT_MAX_VALUES`. */
export function pivotValues(values: readonly unknown[]): string[] {
	const keys = [...new Set(values.map(pivotLabel))];
	return keys.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).slice(0, PIVOT_MAX_VALUES);
}

/** A pivot column's key: the figure, then the column's value. */
export const pivotKey = (field: string, value: string): string => `${field}@${value}`;
