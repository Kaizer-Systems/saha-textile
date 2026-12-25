/**
 * The custom report builder's engine (accounts brief V1): flat rows of one kind of data, the columns picked, filters,
 * groups, totals and a sort. Pure: the API reads the rows for the period, this works them into the table. Money is
 * paise; a percent is a number like 34.5.
 */

import { istDay } from '../purchasing/fiscal-year';
import {
	bucketOf,
	type InsightReportDataset,
	NUMERIC_AGGREGATES,
	pivotKey,
	pivotLabel,
	pivotValues,
	type ReportAggregate,
	type ReportBucket,
	summarise,
} from './report-shape';

export type ReportFieldType = 'text' | 'number' | 'money' | 'date' | 'percent';
export type ReportDatasetKey =
	| 'ledgerLines'
	| 'invoiceLines'
	| 'invoices'
	| 'auditLines'
	// Brief 26 revision 11 (K9): payments by where they were taken, method and machine or QR code.
	| 'payments'
	// Business Insights B3: sources read from the sales summaries, stock, purchases and shipments.
	| InsightReportDataset;
export type ReportValue = string | number | null;
export type ReportRow = Readonly<Record<string, ReportValue>>;

export interface ReportField {
	key: string;
	type: ReportFieldType;
	/** Added up in groups and totals. */
	summable: boolean;
	/** A field worked out from others (after grouping, from their sums), with the fields it needs. */
	derived?: { from: readonly string[]; value: (row: ReportRow) => number | null };
}

const text = (key: string): ReportField => ({ key, type: 'text', summable: false });
const date = (key: string): ReportField => ({ key, type: 'date', summable: false });
const money = (key: string): ReportField => ({ key, type: 'money', summable: true });
const number = (key: string): ReportField => ({ key, type: 'number', summable: true });
/** B3: a number that is never added up (days, an average), only averaged, compared or counted. */
const figure = (key: string): ReportField => ({ key, type: 'number', summable: false });
const ratio = (key: string, top: string, bottom: string): ReportField => ({
	key,
	type: 'percent',
	summable: false,
	derived: {
		from: [top, bottom],
		value: (row) => {
			const a = row[top];
			const b = row[bottom];
			return typeof a === 'number' && typeof b === 'number' && b !== 0 ? Math.round((a / b) * 1000) / 10 : null;
		},
	},
});

/** B3: what an order line and an order are described by, shared by the sales sources. */
const SALE_PLACE = [text('state'), text('city'), text('country'), text('market'), text('channel'), text('payment')];
const SALE_MONEY = [
	money('sales'),
	money('taxable'),
	money('gst'),
	money('discount'),
	money('cost'),
	money('margin'),
	ratio('marginPercent', 'margin', 'taxable'),
];

/** Each kind of data and the fields it offers (V1 "Report on" and "Columns"). */
export const REPORT_DATASETS: Readonly<Record<ReportDatasetKey, readonly ReportField[]>> = {
	/** B3: one row per paid order line in the period, from the sales summaries. */
	orderLines: [
		date('date'),
		text('month'),
		text('weekday'),
		text('hour'),
		text('order'),
		text('customer'),
		text('customerType'),
		text('product'),
		text('kind'),
		text('category'),
		text('fabric'),
		text('colour'),
		text('occasion'),
		...SALE_PLACE,
		text('currency'),
		text('priceBand'),
		text('saleEvent'),
		text('coupon'),
		text('supplier'),
		// A counter bill's salesman: group by it for sales by salesman.
		text('salesman'),
		number('pieces'),
		...SALE_MONEY,
	],
	/** B3: one row per paid order in the period. */
	orders: [
		date('date'),
		text('month'),
		text('weekday'),
		text('hour'),
		text('order'),
		text('customer'),
		text('customerType'),
		...SALE_PLACE,
		text('currency'),
		text('saleEvent'),
		text('coupon'),
		text('salesman'),
		number('lines'),
		number('pieces'),
		...SALE_MONEY,
	],
	/** B3: one row per customer who paid for an order in the period. */
	customers: [
		text('customer'),
		text('customerType'),
		date('firstOrder'),
		date('lastOrder'),
		text('state'),
		text('city'),
		text('country'),
		text('market'),
		number('orders'),
		number('pieces'),
		...SALE_MONEY,
	],
	/** B3: one row per returned line whose goods came back in the period. */
	returns: [
		date('date'),
		text('month'),
		text('order'),
		text('customer'),
		text('product'),
		text('kind'),
		text('category'),
		...SALE_PLACE,
		number('returnedPieces'),
		money('returned'),
	],
	/** B3: one row per tracked variant, as it stands today (the period is not used). */
	stock: [
		text('product'),
		text('sku'),
		text('kind'),
		text('category'),
		text('supplier'),
		number('inStock'),
		number('onOrder'),
		figure('leadDays'),
		money('valueAtCost'),
		date('lastSold'),
	],
	/** B3: one row per supplier with purchase orders or goods received in the period. */
	purchases: [
		text('supplier'),
		number('orderedPieces'),
		number('receivedPieces'),
		number('returnedPieces'),
		ratio('fillPercent', 'receivedPieces', 'orderedPieces'),
		figure('leadDays'),
		number('variants'),
		money('spent'),
	],
	/** B3: one row per shipment delivered in the period. */
	shipments: [
		date('date'),
		text('month'),
		date('shippedOn'),
		text('order'),
		text('country'),
		text('state'),
		text('city'),
		text('postalCode'),
		figure('days'),
		number('shipments'),
	],
	/**
	 * Brief 26 AU2: the audit trail, one row per field changed (one for an action with none): when, who, the module
	 * and action, the record, the field before and after, the size of a numeric change in %, and the reason given.
	 */
	auditLines: [
		date('date'),
		text('month'),
		text('time'),
		text('weekday'),
		text('who'),
		text('module'),
		text('action'),
		text('record'),
		text('field'),
		text('before'),
		text('after'),
		{ key: 'changePercent', type: 'percent', summable: false },
		text('reason'),
		number('changes'),
		// Brief 26 N9-N11: who asked (for approvals), the sign-in's device, network mark and method, and yes/no facts.
		text('askedBy'),
		text('device'),
		text('network'),
		text('method'),
		text('oddHours'),
		text('selfApproved'),
		text('saleLive'),
	],
	/** Revision 11 (K9): one row per payment marked against a payment method, received in the period. */
	payments: [
		date('date'),
		text('month'),
		text('location'),
		text('method'),
		text('instrument'),
		text('reference'),
		number('payments'),
		money('amount'),
	],
	ledgerLines: [
		date('date'),
		text('month'),
		text('voucher'),
		text('voucherKind'),
		text('source'),
		text('ledger'),
		text('group'),
		text('location'),
		text('narration'),
		money('debit'),
		money('credit'),
		money('net'),
	],
	invoiceLines: [
		date('date'),
		text('month'),
		text('document'),
		text('documentKind'),
		text('gstin'),
		text('location'),
		text('buyer'),
		text('buyerGstin'),
		text('state'),
		text('product'),
		text('sku'),
		text('hsn'),
		text('unit'),
		number('quantity'),
		number('ratePercent'),
		money('taxable'),
		money('cgst'),
		money('sgst'),
		money('igst'),
		money('tax'),
		money('total'),
	],
	invoices: [
		date('date'),
		text('month'),
		text('document'),
		text('documentKind'),
		text('gstin'),
		text('location'),
		text('buyer'),
		text('buyerGstin'),
		text('state'),
		text('order'),
		money('taxable'),
		money('tax'),
		money('total'),
		money('cost'),
		money('margin'),
		ratio('marginPercent', 'margin', 'taxable'),
	],
};

export type ReportFilterOp =
	| 'is'
	| 'isNot'
	| 'in'
	| 'contains'
	| 'gt'
	| 'lt'
	| 'between'
	// Brief 26 N9 (approved 2026-11-27): the wider set of tests.
	| 'notIn'
	| 'notContains'
	| 'startsWith'
	| 'endsWith'
	| 'empty'
	| 'notEmpty'
	| 'gte'
	| 'lte'
	| 'notBetween'
	| 'lastDays'
	| 'thisMonth'
	| 'prevMonth'
	| 'timeBetween'
	| 'sameAs'
	| 'notSameAs';

/** N9: one test of a row; `sameAs` and `notSameAs` compare with another field named in `values[0]`. */
export interface ReportCondition {
	field: string;
	op: ReportFilterOp;
	values: readonly string[];
}

/** N9: conditions joined by all, any or none, with groups inside (up to three deep). */
export interface ReportConditionGroup {
	match: 'all' | 'any' | 'none';
	filters: readonly ReportCondition[];
	groups?: readonly ReportConditionGroup[];
}

export interface ReportSpecLike {
	columns: readonly string[];
	filters: readonly ReportCondition[];
	/** N9: how the spec's own conditions join (all when not said, as saved reports read), and its groups. */
	match?: 'all' | 'any' | 'none';
	groups?: readonly ReportConditionGroup[];
	groupBy: readonly string[];
	totals: readonly string[];
	sort: { field: string; direction: 'asc' | 'desc' } | null;
	/** B3: how a grouped column is summed up (a sum when not said). */
	aggregates?: Readonly<Record<string, ReportAggregate>>;
	/** B3: a date column grouped by week, month, quarter or financial year. */
	buckets?: Readonly<Record<string, ReportBucket>>;
	/** B3: the Columns shelf — a column whose values become the table's columns. */
	pivot?: string | null;
}

export interface ReportTable {
	columns: { key: string; type: ReportFieldType }[];
	rows: ReportValue[][];
	/** Per column: the total of a summed column, else null. */
	totals: (number | null)[];
	/** Rows before the limit. */
	count: number;
	truncated: boolean;
}

/** The fields a spec names that its kind of data doesn't have, as `report_field_unknown:<key>`. */
export function specProblems(dataset: ReportDatasetKey, spec: ReportSpecLike): string[] {
	const known = new Set(REPORT_DATASETS[dataset].map((f) => f.key));
	const named = [
		...spec.columns,
		...conditionFields({ match: 'all', filters: spec.filters, groups: spec.groups ?? [] }),
		...spec.groupBy,
		...spec.totals,
	];
	if (spec.sort) named.push(spec.sort.field);
	const aggregates = Object.entries(spec.aggregates ?? {});
	const buckets = Object.keys(spec.buckets ?? {});
	named.push(...aggregates.map(([key]) => key), ...buckets);
	if (spec.pivot) named.push(spec.pivot);
	const unknown = [...new Set(named.filter((key) => !known.has(key)))];
	const summed = spec.totals.filter(
		(key) => known.has(key) && !REPORT_DATASETS[dataset].find((f) => f.key === key)?.summable,
	);
	const typeOf = (key: string) => REPORT_DATASETS[dataset].find((f) => f.key === key)?.type;
	// B3: sums, averages, lowest and highest read numbers; date groups read dates; a pivot spreads a grouped list.
	const notNumber = aggregates.filter(
		([key, aggregate]) =>
			NUMERIC_AGGREGATES.includes(aggregate) && (typeOf(key) === 'text' || typeOf(key) === 'date'),
	);
	const notDate = buckets.filter((key) => known.has(key) && typeOf(key) !== 'date');
	const pivot = !spec.pivot
		? []
		: !spec.groupBy.length
			? ['report_pivot_needs_group']
			: spec.groupBy.includes(spec.pivot)
				? ['report_pivot_in_group']
				: [];
	return [
		...unknown.map((key) => `report_field_unknown:${key}`),
		...summed.map((key) => `report_total_not_summable:${key}`),
		...notNumber.map(([key]) => `report_aggregate_needs_number:${key}`),
		...notDate.map((key) => `report_bucket_needs_date:${key}`),
		...pivot,
	];
}

const comparable = (value: ReportValue, type: ReportFieldType): number | string | null => {
	if (value === null) return null;
	if (type === 'text' || type === 'date') return String(value).toLowerCase();
	return typeof value === 'number' ? value : Number(value);
};

/** N9: every field a group's conditions name, the compared field of `sameAs` included. */
function conditionFields(group: ReportConditionGroup): string[] {
	return [
		...group.filters.flatMap((f) =>
			f.op === 'sameAs' || f.op === 'notSameAs' ? [f.field, f.values[0] ?? ''] : [f.field],
		),
		...(group.groups ?? []).flatMap(conditionFields),
	];
}

const shiftDays = (day: string, n: number) =>
	new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const previousMonth = (day: string) => {
	const [y, m] = day.split('-').map(Number) as [number, number];
	return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
};

/** N9: the tests that read the row's own text or another field, or the day the report is run. */
function passesMore(row: ReportRow, field: ReportField, f: ReportCondition, today: string): boolean | null {
	const raw = row[field.key] ?? null;
	const text = raw === null ? '' : String(raw).toLowerCase();
	const first = (f.values[0] ?? '').toLowerCase();
	switch (f.op) {
		case 'empty':
			return text === '';
		case 'notEmpty':
			return text !== '';
		case 'startsWith':
			return text.startsWith(first);
		case 'endsWith':
			return text.endsWith(first);
		case 'notContains':
			return !text.includes(first);
		case 'lastDays':
			return text !== '' && text >= shiftDays(today, -Math.max(0, Number(f.values[0]) || 0)) && text <= today;
		case 'thisMonth':
			return text.slice(0, 7) === today.slice(0, 7);
		case 'prevMonth':
			return text.slice(0, 7) === previousMonth(today);
		case 'timeBetween': {
			const [from = '', to = ''] = f.values;
			return from <= to ? text >= from && text <= to : text >= from || text <= to;
		}
		case 'sameAs':
		case 'notSameAs': {
			// The compared field is known: specProblems refuses a spec naming one the data lacks.
			const same = text === String(row[f.values[0] as string] ?? '').toLowerCase();
			return f.op === 'sameAs' ? same : !same;
		}
		default:
			return null;
	}
}

/** Whether a row passes one filter; typed values are compared as their type (money in rupees as typed). */
function passes(row: ReportRow, field: ReportField, op: ReportFilterOp, values: readonly string[]): boolean {
	const typed = (raw: string) => {
		if (field.type === 'money') return Math.round(Number(raw) * 100);
		return field.type === 'text' || field.type === 'date' ? raw.toLowerCase() : Number(raw);
	};
	const value = comparable(row[field.key] ?? null, field.type);
	const wanted = values.map(typed);
	switch (op) {
		case 'is':
			return value === wanted[0];
		case 'isNot':
			return value !== wanted[0];
		case 'in':
			return wanted.includes(value as never);
		case 'contains':
			return typeof value === 'string' && value.includes(String(wanted[0] ?? ''));
		case 'gt':
			return value !== null && wanted[0] !== undefined && value > wanted[0];
		case 'lt':
			return value !== null && wanted[0] !== undefined && value < wanted[0];
		case 'between':
		case 'notBetween': {
			const inside =
				value !== null &&
				wanted[0] !== undefined &&
				wanted[1] !== undefined &&
				value >= wanted[0] &&
				value <= wanted[1];
			return op === 'between' ? inside : value !== null && !inside;
		}
		case 'notIn':
			return !wanted.includes(value as never);
		case 'gte':
			return value !== null && wanted[0] !== undefined && value >= wanted[0];
		default:
			// lte
			return value !== null && wanted[0] !== undefined && value <= wanted[0];
	}
}

/**
 * V1: the table for a spec. Without groups each row is a row; with groups each group is one row of its group values
 * and the sums of its summed columns (derived columns worked out again from the sums). Totals add up every summed
 * column over all rows. Sorted by the sort, else by the first group, else as read; cut to `limit` rows.
 */
export function runReport(
	dataset: ReportDatasetKey,
	rows: readonly ReportRow[],
	spec: ReportSpecLike,
	limit: number,
	/** N9: the day the report is run (`YYYY-MM-DD`), for "in the last N days", this month and last month. */
	today = istDay(new Date()),
	/**
	 * Owner lock (12 Dec 2026): the month the company's financial year starts (Settings › Company), for quarter and
	 * financial-year groups; a spec with such a group is refused without it, never grouped by a month written here.
	 */
	yearStartMonth: number | null = null,
): ReportTable {
	const problems = specProblems(dataset, spec);
	if (problems.length) throw new Error(problems[0]);
	const fields = new Map(REPORT_DATASETS[dataset].map((f) => [f.key, f]));
	const field = (key: string) => fields.get(key) as ReportField;
	const test = (row: ReportRow, f: ReportCondition) =>
		passesMore(row, field(f.field), f, today) ?? passes(row, field(f.field), f.op, f.values);
	const matches = (row: ReportRow, group: ReportConditionGroup): boolean => {
		const results = [
			...group.filters.map((f) => test(row, f)),
			...(group.groups ?? []).map((g) => matches(row, g)),
		];
		if (group.match === 'any') return !results.length || results.some(Boolean);
		if (group.match === 'none') return !results.some(Boolean);
		return results.every(Boolean);
	};
	const where: ReportConditionGroup = {
		match: spec.match ?? 'all',
		filters: spec.filters,
		groups: spec.groups ?? [],
	};
	const kept = rows.filter((row) => matches(row, where));
	// B3: a date column grouped by week, month, quarter or financial year reads as its group from here on.
	const buckets = Object.entries(spec.buckets ?? {});
	if (yearStartMonth === null && buckets.some(([, bucket]) => bucket === 'quarter' || bucket === 'fy'))
		throw new Error('report_year_start_missing');
	const rowsIn = buckets.length
		? kept.map((row) => ({
				...row,
				...Object.fromEntries(
					buckets.map(([key, bucket]) => {
						const value = row[key] ?? null;
						return [
							key,
							typeof value === 'string' ? bucketOf(value, bucket, yearStartMonth as number) : value,
						];
					}),
				),
			}))
		: kept;
	const aggregates = spec.aggregates ?? {};
	const aggregateOf = (key: string): ReportAggregate => aggregates[key] ?? 'sum';

	const columns = spec.groupBy.length
		? [
				...spec.groupBy,
				...spec.columns.filter(
					(key) =>
						!spec.groupBy.includes(key) &&
						(field(key).summable || field(key).derived || aggregateOf(key) !== 'sum'),
				),
			]
		: [...spec.columns];
	const withDerived = (row: Record<string, ReportValue>) => {
		for (const key of columns) {
			const derived = field(key).derived;
			if (derived) row[key] = derived.value(row);
		}
		return row;
	};
	/** Grouped columns summed up some other way than a sum (counts, averages, lowest, highest, distinct). */
	const counted = columns.filter(
		(key) => !spec.groupBy.includes(key) && key !== spec.pivot && aggregateOf(key) !== 'sum',
	);
	const sumKeys = new Set<string>([
		...columns.filter((key) => field(key).summable && !counted.includes(key)),
		...spec.totals,
		...columns.flatMap((key) => field(key).derived?.from ?? []),
	]);
	const summed = (values: readonly ReportValue[], key: string) =>
		summarise(values, aggregateOf(key) as Exclude<ReportAggregate, 'sum'>);

	/** Rows folded by the given columns: sums added up, the other figures worked out from each group's values. */
	const fold = (keys: readonly string[]): Record<string, ReportValue>[] => {
		const groups = new Map<string, { row: Record<string, ReportValue>; values: Map<string, ReportValue[]> }>();
		for (const row of rowsIn) {
			const id = JSON.stringify(keys.map((key) => row[key] ?? null));
			const group = groups.get(id) ?? {
				row: Object.fromEntries(keys.map((key) => [key, row[key] ?? null])),
				values: new Map(counted.map((key) => [key, []])),
			};
			// A column the rows are folded by keeps its value; only the others are added up.
			for (const key of sumKeys)
				if (!keys.includes(key)) group.row[key] = Number(group.row[key] ?? 0) + Number(row[key] ?? 0);
			for (const key of counted) (group.values.get(key) as ReportValue[]).push(row[key] ?? null);
			groups.set(id, group);
		}
		return [...groups.values()].map(({ row, values }) => {
			for (const key of counted) row[key] = summed(values.get(key) as ReportValue[], key);
			return withDerived(row);
		});
	};

	let out: Record<string, ReportValue>[];
	let shown = columns;
	/** A pivot column's key back to its figure and the value it is for. */
	const pivotOf = new Map<string, { key: string; value: string }>();
	if (spec.groupBy.length && spec.pivot) {
		const pivot = spec.pivot;
		const cells = fold([...spec.groupBy, pivot]);
		const values = pivotValues(cells.map((cell) => cell[pivot]));
		// The Columns field names the columns; it is never one of the figures spread across them.
		const figures = columns.filter((key) => !spec.groupBy.includes(key) && key !== pivot);
		shown = [...spec.groupBy];
		for (const key of figures)
			for (const value of values) {
				shown.push(pivotKey(key, value));
				pivotOf.set(pivotKey(key, value), { key, value });
			}
		const byGroup = new Map<string, Record<string, ReportValue>>();
		// `fold` gives every cell each group column and each figure, so none is missing here.
		for (const cell of cells) {
			const id = JSON.stringify(spec.groupBy.map((key) => cell[key]));
			const row =
				byGroup.get(id) ?? Object.fromEntries(spec.groupBy.map((key) => [key, cell[key] as ReportValue]));
			for (const key of figures) row[pivotKey(key, pivotLabel(cell[pivot]))] = cell[key] as ReportValue;
			byGroup.set(id, row);
		}
		out = [...byGroup.values()];
	} else if (spec.groupBy.length) {
		out = fold(spec.groupBy);
	} else {
		out = rowsIn.map((row) => withDerived({ ...row }));
	}

	const sortKey = spec.sort?.field ?? spec.groupBy[0] ?? null;
	if (sortKey) {
		const direction = spec.sort?.direction === 'desc' ? -1 : 1;
		const type = field(sortKey).type;
		out.sort((a, b) => {
			const x = comparable(a[sortKey] ?? null, type);
			const y = comparable(b[sortKey] ?? null, type);
			if (x === y) return 0;
			if (x === null) return 1;
			if (y === null) return -1;
			return (x < y ? -1 : 1) * direction;
		});
	}

	// Every summed column and every asked total is in `sumKeys`, so the totals row holds each total shown.
	const totalOf = (subset: readonly ReportRow[], key: string): number | null => {
		const sums: Record<string, ReportValue> = {};
		for (const sumKey of sumKeys) sums[sumKey] = subset.reduce((sum, row) => sum + Number(row[sumKey] ?? 0), 0);
		const derived = field(key).derived;
		if (derived) return derived.value(sums);
		if (counted.includes(key))
			return summed(
				subset.map((row) => row[key] ?? null),
				key,
			);
		return spec.totals.includes(key) || (!spec.totals.length && field(key).summable) ? (sums[key] as number) : null;
	};
	const typeOf = (key: string): ReportFieldType => {
		const base = pivotOf.get(key)?.key ?? key;
		const aggregate = spec.groupBy.includes(base) ? 'sum' : aggregateOf(base);
		return aggregate === 'count' || aggregate === 'distinct' ? 'number' : field(base).type;
	};
	return {
		columns: shown.map((key) => ({ key, type: typeOf(key) })),
		rows: out.slice(0, limit).map((row) => shown.map((key) => row[key] ?? null)),
		totals: shown.map((key) => {
			const cell = pivotOf.get(key);
			if (!cell) return totalOf(rowsIn, key);
			const pivot = spec.pivot as string;
			return totalOf(
				rowsIn.filter((row) => pivotLabel(row[pivot]) === cell.value),
				cell.key,
			);
		}),
		count: out.length,
		truncated: out.length > limit,
	};
}
