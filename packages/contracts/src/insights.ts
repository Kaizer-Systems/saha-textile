import { z } from 'zod';

import { HexColour, MoreHexColours } from './attribute';
import { I18nString, Id, IsoDateTime } from './common';
import { OrderChannel } from './order';
import { INSIGHT_SEASON_MAX_DAYS } from './values';

/**
 * Business Insights (Admin › Insights): the shapes of the summaries, charts, boards, notes and settings
 * the Insights API reads and writes.
 *
 * Every figure is in rupees. Days are calendar days in India. A range is inclusive at both ends.
 */

/** No request reads more than this many days, so no page load can walk every row. */
export const INSIGHTS_MAX_RANGE_DAYS = 800;
/** The most rows a breakdown returns. */
export const INSIGHTS_MAX_ROWS = 60;

/** A calendar day in India, `YYYY-MM-DD`. */
export const InsightDay = z.iso.date();
export type InsightDay = z.infer<typeof InsightDay>;

export const InsightPreset = z.enum([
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
]);
export type InsightPreset = z.infer<typeof InsightPreset>;

export const InsightCompare = z.enum(['last_year', 'previous', 'none']);
export type InsightCompare = z.infer<typeof InsightCompare>;

export const InsightMarket = z.enum(['india', 'abroad']);
export type InsightMarket = z.infer<typeof InsightMarket>;

export const InsightCustomerType = z.enum(['new', 'returning']);
export type InsightCustomerType = z.infer<typeof InsightCustomerType>;

/** The tabs of the Insights page. The Administrator sees all; other roles see the ones Settings › Insights gives them. */
export const InsightTab = z.enum(['overview', 'sales', 'products', 'customers', 'money', 'deep', 'boards', 'reports']);
export type InsightTab = z.infer<typeof InsightTab>;

/** What a sales figure can be grouped by. */
export const InsightDimension = z.enum([
	'day',
	'week',
	'month',
	'quarter',
	'fy',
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
]);
export type InsightDimension = z.infer<typeof InsightDimension>;

/** What can be counted. `margin`, `marginPct` and `cost` also need `stock.cost`. */
export const InsightMeasure = z.enum([
	'sales',
	'orders',
	'pieces',
	'aov',
	'customers',
	'newCustomers',
	'discounts',
	'gst',
	'margin',
	'marginPct',
	'cost',
]);
export type InsightMeasure = z.infer<typeof InsightMeasure>;

/** Measures that are ratios: they never stack and never make a pie. */
export const INSIGHT_RATIO_MEASURES: readonly InsightMeasure[] = ['aov', 'marginPct'];
/** Measures that reveal cost: `stock.cost` is needed to read them. */
export const INSIGHT_COST_MEASURES: readonly InsightMeasure[] = ['margin', 'marginPct', 'cost'];

/** The price bands used everywhere a price band is shown. Upper bound exclusive, rupees per piece, or per metre of fabric. */
export const INSIGHT_PRICE_BANDS = [
	{ key: 'under_1500', below: 1500 },
	{ key: '1500_3000', below: 3000 },
	{ key: '3000_5000', below: 5000 },
	{ key: '5000_8000', below: 8000 },
	{ key: 'over_8000', below: null },
] as const;

const commaList = (item: z.ZodType<string>, max: number) =>
	z.preprocess(
		(value) => (typeof value === 'string' ? value.split(',').filter(Boolean) : value),
		z.array(item).max(max),
	);

/** "Leave this out": `<dimension>:<value>`. */
export const InsightExclusion = z.string().regex(/^[a-zA-Z]+:[^,]+$/, 'must read <dimension>:<value>');

/** The filter bar. Every chart on the page reads the same slice. */
export const InsightFilters = z.object({
	kind: Id.optional(),
	category: Id.optional(),
	product: Id.optional(),
	state: z.string().min(1).max(12).optional(),
	city: z.string().min(1).max(80).optional(),
	country: z.string().length(2).optional(),
	market: InsightMarket.optional(),
	channel: OrderChannel.optional(),
	customerType: InsightCustomerType.optional(),
	payment: z.string().min(1).max(40).optional(),
	currency: z.string().length(3).optional(),
	fabric: z.string().min(1).max(80).optional(),
	colour: z.string().min(1).max(80).optional(),
	occasion: z.string().min(1).max(80).optional(),
	priceBand: z.enum(INSIGHT_PRICE_BANDS.map((band) => band.key) as [string, ...string[]]).optional(),
	saleEvent: Id.optional(),
	coupon: z.string().min(1).max(60).optional(),
	supplier: Id.optional(),
	exclude: commaList(InsightExclusion, 10).optional(),
});
export type InsightFilters = z.infer<typeof InsightFilters>;

/** The filter bar's fields, less `exclude`. */
export const INSIGHT_FILTER_KEYS = [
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
] as const satisfies ReadonlyArray<Exclude<keyof InsightFilters, 'exclude'>>;
export type InsightFilterKey = (typeof INSIGHT_FILTER_KEYS)[number];

function daysBetween(from: string, to: string): number {
	return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

const RangeFields = z.object({
	preset: InsightPreset.default('last_30_days'),
	from: InsightDay.optional(),
	to: InsightDay.optional(),
	season: Id.optional(),
	compare: InsightCompare.default('last_year'),
});

function checkRange(query: z.infer<typeof RangeFields>, ctx: z.RefinementCtx): void {
	if (query.preset === 'season' && !query.season) {
		ctx.addIssue({ code: 'custom', message: 'pick a season', path: ['season'] });
	}
	if (query.preset !== 'custom') return;
	if (!query.from || !query.to) {
		ctx.addIssue({ code: 'custom', message: 'a custom range needs a start and an end', path: ['from'] });
		return;
	}
	if (query.from > query.to) {
		ctx.addIssue({ code: 'custom', message: 'the start must not be after the end', path: ['from'] });
		return;
	}
	if (daysBetween(query.from, query.to) > INSIGHTS_MAX_RANGE_DAYS) {
		ctx.addIssue({
			code: 'custom',
			message: `a range can cover at most ${INSIGHTS_MAX_RANGE_DAYS} days`,
			path: ['to'],
		});
	}
}

/** `?preset=…&compare=…` plus the filter bar's fields. */
export const InsightQuery = RangeFields.extend(InsightFilters.shape).superRefine(checkRange);
export type InsightQuery = z.infer<typeof InsightQuery>;

/** A resolved range: days in India, both ends included. */
export const InsightRange = z.object({ from: InsightDay, to: InsightDay });
export type InsightRange = z.infer<typeof InsightRange>;

export const InsightGranularity = z.enum(['day', 'week', 'month']);
export type InsightGranularity = z.infer<typeof InsightGranularity>;

/** A name shown on a chart: a text, or a name kept in every language. */
export const InsightLabel = z.union([z.string(), I18nString]);
export type InsightLabel = z.infer<typeof InsightLabel>;

/** Range, compare range and how fresh the figures are, on every answer. */
export const InsightFrame = z.object({
	range: InsightRange,
	compareRange: InsightRange.nullable(),
	refreshedAt: IsoDateTime.nullable(),
});
export type InsightFrame = z.infer<typeof InsightFrame>;

/* ---------------------------------------------------------------- overview ---- */

export const InsightTotals = z.object({
	sales: z.number(),
	orders: z.number(),
	aov: z.number(),
	pieces: z.number(),
	customers: z.number(),
	newCustomers: z.number(),
	discounts: z.number(),
	returns: z.number(),
	/** Present with `stock.cost` only. */
	margin: z.number().nullable(),
});
export type InsightTotals = z.infer<typeof InsightTotals>;

export const InsightSparkPoint = z.object({
	start: InsightDay,
	sales: z.number(),
	orders: z.number(),
	pieces: z.number(),
	newCustomers: z.number(),
	returns: z.number(),
	aov: z.number(),
});
export type InsightSparkPoint = z.infer<typeof InsightSparkPoint>;

export const InsightOverviewResponse = InsightFrame.extend({
	totals: InsightTotals,
	compareTotals: InsightTotals.nullable(),
	granularity: InsightGranularity,
	spark: z.array(InsightSparkPoint),
});
export type InsightOverviewResponse = z.infer<typeof InsightOverviewResponse>;

/* ------------------------------------------------------------------ series ---- */

export const InsightSeriesQuery = RangeFields.extend(InsightFilters.shape)
	.extend({ measure: InsightMeasure.default('sales'), granularity: InsightGranularity.optional() })
	.superRefine(checkRange);
export type InsightSeriesQuery = z.infer<typeof InsightSeriesQuery>;

export const InsightSeasonBand = z.object({ id: Id, name: I18nString, from: InsightDay, to: InsightDay });
export type InsightSeasonBand = z.infer<typeof InsightSeasonBand>;

export const InsightNote = z.object({
	id: Id,
	day: InsightDay,
	text: z.string().min(1).max(140),
	by: z.string(),
	createdAt: IsoDateTime,
	/** True when the reader wrote it (they may take it off). */
	mine: z.boolean(),
});
export type InsightNote = z.infer<typeof InsightNote>;

export const InsightSeriesResponse = InsightFrame.extend({
	measure: InsightMeasure,
	granularity: InsightGranularity,
	points: z.array(z.object({ start: InsightDay, value: z.number() })),
	/** The compare range's points, moved onto this range's dates. */
	comparePoints: z.array(z.object({ start: InsightDay, value: z.number() })),
	seasons: z.array(InsightSeasonBand),
	notes: z.array(InsightNote),
});
export type InsightSeriesResponse = z.infer<typeof InsightSeriesResponse>;

/* ------------------------------------------------------------------ sources ---- */

/** The kinds of data the chart builder looks at ("Look at"). */
export const INSIGHT_SOURCES = ['sales', 'orders', 'stock', 'purchases', 'customers', 'returns', 'costs'] as const;
export const InsightSource = z.enum(INSIGHT_SOURCES);
export type InsightSource = z.infer<typeof InsightSource>;

/** Sources that are not read from the sales summaries: each has its own read. */
export const INSIGHT_FACT_SOURCES = ['returns', 'stock', 'purchases', 'costs'] as const;
export const InsightFactSource = z.enum(INSIGHT_FACT_SOURCES);
export type InsightFactSource = z.infer<typeof InsightFactSource>;

/** What can be counted in returns, stock, purchases and running costs. */
export const InsightSourceMeasure = z.enum([
	'returnedPieces',
	'returnedValue',
	'stockPieces',
	'stockValue',
	'purchaseSpend',
	'purchasePieces',
	'runningCost',
]);
export type InsightSourceMeasure = z.infer<typeof InsightSourceMeasure>;

/** What returns, stock, purchases and running costs can be grouped by, besides the dimensions sales share. */
export const InsightSourceDimension = z.enum(['reason', 'location', 'ageBand', 'ledgerGroup', 'ledger']);
export type InsightSourceDimension = z.infer<typeof InsightSourceDimension>;

/** Anything the chart builder can count or group by, whichever data it looks at. */
export const InsightBuilderMeasure = z.union([InsightMeasure, InsightSourceMeasure]);
export type InsightBuilderMeasure = z.infer<typeof InsightBuilderMeasure>;
export const InsightBuilderDimension = z.union([InsightDimension, InsightSourceDimension]);
export type InsightBuilderDimension = z.infer<typeof InsightBuilderDimension>;

/** The numbers each non-sales source offers. */
export const INSIGHT_SOURCE_MEASURES: Readonly<Record<InsightFactSource, readonly InsightSourceMeasure[]>> = {
	returns: ['returnedValue', 'returnedPieces'],
	stock: ['stockPieces', 'stockValue'],
	purchases: ['purchaseSpend', 'purchasePieces'],
	costs: ['runningCost'],
};
/** What each non-sales source can be grouped and split by. */
export const INSIGHT_SOURCE_DIMENSIONS: Readonly<Record<InsightFactSource, readonly InsightBuilderDimension[]>> = {
	returns: [
		'month',
		'day',
		'kind',
		'category',
		'product',
		'state',
		'country',
		'market',
		'channel',
		'payment',
		'customerType',
		'priceBand',
		'fabric',
		'colour',
		'occasion',
		'supplier',
		'reason',
	],
	stock: ['kind', 'category', 'product', 'supplier', 'location', 'ageBand'],
	purchases: ['month', 'day', 'supplier', 'kind', 'category', 'product'],
	costs: ['month', 'ledgerGroup', 'ledger'],
};
/** What the goods on the shelf or bought in are described by: their kind and type, the saree, its terms, price and supplier. */
const GOODS_FILTERS: readonly InsightFilterKey[] = [
	'kind',
	'category',
	'product',
	'fabric',
	'colour',
	'occasion',
	'priceBand',
	'supplier',
];
/**
 * The filter bar's fields each non-sales source is narrowed by. A return keeps everything its sale is described by;
 * stock and purchases know only the goods; running costs come from the books and know none. The rest are left out.
 */
export const INSIGHT_SOURCE_FILTERS: Readonly<Record<InsightFactSource, readonly InsightFilterKey[]>> = {
	returns: INSIGHT_FILTER_KEYS,
	stock: GOODS_FILTERS,
	purchases: GOODS_FILTERS,
	costs: [],
};
/** Source numbers that reveal what goods cost (need `stock.cost`). */
export const INSIGHT_SOURCE_COST_MEASURES: readonly InsightSourceMeasure[] = ['stockValue', 'purchaseSpend'];
/** The source dimensions that run along time. */
export const INSIGHT_SOURCE_TIME_DIMENSIONS: readonly InsightBuilderDimension[] = ['month', 'day'];

/** A field a condition may test, and whether its values are numbers. */
export interface InsightConditionField {
	key: string;
	numeric: boolean;
}
const place: InsightConditionField[] = [
	{ key: 'state', numeric: false },
	{ key: 'city', numeric: false },
	{ key: 'country', numeric: false },
	{ key: 'market', numeric: false },
	{ key: 'channel', numeric: false },
	{ key: 'payment', numeric: false },
	{ key: 'currency', numeric: false },
	{ key: 'customerType', numeric: false },
	{ key: 'priceBand', numeric: false },
];
const sales: InsightConditionField[] = [
	...place,
	{ key: 'month', numeric: false },
	{ key: 'weekday', numeric: true },
	{ key: 'hour', numeric: true },
];
/** What a "＋ Filter" condition can test, by source. */
export const INSIGHT_CONDITION_FIELDS: Readonly<Record<InsightSource, readonly InsightConditionField[]>> = {
	sales,
	orders: sales,
	customers: sales,
	returns: [...place, { key: 'reason', numeric: false }],
	stock: [
		{ key: 'supplier', numeric: false },
		{ key: 'location', numeric: false },
		{ key: 'ageBand', numeric: false },
		{ key: 'ageDays', numeric: true },
	],
	purchases: [
		{ key: 'supplier', numeric: false },
		{ key: 'month', numeric: false },
	],
	costs: [
		{ key: 'ledgerGroup', numeric: false },
		{ key: 'ledger', numeric: false },
		{ key: 'month', numeric: false },
	],
};

/** The tests a builder condition offers. */
export const INSIGHT_CONDITION_OPS = [
	'is',
	'isNot',
	'in',
	'notIn',
	'contains',
	'notContains',
	'startsWith',
	'endsWith',
	'empty',
	'notEmpty',
	'gt',
	'gte',
	'lt',
	'lte',
	'between',
	'notBetween',
] as const;
export const InsightConditionOp = z.enum(INSIGHT_CONDITION_OPS);
export type InsightConditionOp = z.infer<typeof InsightConditionOp>;
/** Most levels a condition group nests. */
export const INSIGHT_CONDITION_DEPTH = 3;

export const InsightCondition = z.object({
	field: z.string().trim().min(1).max(40),
	op: InsightConditionOp,
	values: z.array(z.string().max(80)).max(50),
});
export type InsightCondition = z.infer<typeof InsightCondition>;

/** Conditions joined by all, any or none, with groups inside (the Accounts report builder's shape). */
export interface InsightConditionGroup {
	match: 'all' | 'any' | 'none';
	filters: InsightCondition[];
	groups?: InsightConditionGroup[];
}
const conditionDepth = (group: InsightConditionGroup): number =>
	1 + Math.max(0, ...(group.groups ?? []).map(conditionDepth));
export const InsightConditionGroup: z.ZodType<InsightConditionGroup> = z.lazy(() =>
	z.object({
		match: z.enum(['all', 'any', 'none']),
		filters: z.array(InsightCondition).max(10),
		groups: z.array(InsightConditionGroup).max(10).optional(),
	}),
);
/** A condition tree no more than three groups deep. */
export const InsightConditions = InsightConditionGroup.refine(
	(group) => conditionDepth(group) <= INSIGHT_CONDITION_DEPTH,
	{
		message: 'conditions nest at most three deep',
	},
);
/** `?conditions=` carries the tree as JSON. */
export const InsightConditionsParam = z.preprocess((value) => {
	if (typeof value !== 'string') return value;
	try {
		return JSON.parse(value);
	} catch {
		return null;
	}
}, InsightConditions);

/* --------------------------------------------------------------- breakdown ---- */

/** A yes/no switch read from a query string (`true` or `1`); off unless sent. */
const queryFlag = z
	.preprocess((value) => value === true || value === 'true' || value === '1', z.boolean())
	.default(false);

export const InsightBreakdownQuery = RangeFields.extend(InsightFilters.shape)
	.extend({
		measure: InsightMeasure.default('sales'),
		dim: InsightDimension,
		split: InsightDimension.optional(),
		top: z.coerce.number().int().min(1).max(INSIGHTS_MAX_ROWS).default(12),
		withCompare: queryFlag,
		/** Each split keeps its own top groups (a month's own best sellers), not the top of all splits together. */
		perSplit: queryFlag,
		/** Each row also names its group's kind of saree, so a race keeps every bar in its kind's colour. */
		withKind: queryFlag,
		/** The chart builder's "＋ Filter", on top of the filter bar. */
		conditions: InsightConditionsParam.optional(),
	})
	.superRefine(checkRange)
	.superRefine((query, ctx) => {
		if (query.split && query.split === query.dim) {
			ctx.addIssue({ code: 'custom', message: 'split by something other than the grouping', path: ['split'] });
		}
	});
export type InsightBreakdownQuery = z.infer<typeof InsightBreakdownQuery>;

/** The chart builder's read for returns, stock, purchases and running costs. */
export const InsightSourceBreakdownQuery = RangeFields.extend(InsightFilters.shape)
	.extend({
		source: InsightFactSource,
		measure: InsightSourceMeasure,
		dim: InsightBuilderDimension,
		split: InsightBuilderDimension.optional(),
		top: z.coerce.number().int().min(1).max(INSIGHTS_MAX_ROWS).default(12),
		conditions: InsightConditionsParam.optional(),
	})
	.superRefine(checkRange)
	.superRefine((query, ctx) => {
		if (!INSIGHT_SOURCE_MEASURES[query.source].includes(query.measure)) {
			ctx.addIssue({ code: 'custom', message: 'this source does not hold that number', path: ['measure'] });
		}
		const dims = INSIGHT_SOURCE_DIMENSIONS[query.source];
		if (!dims.includes(query.dim)) {
			ctx.addIssue({ code: 'custom', message: 'this source cannot be grouped by that', path: ['dim'] });
		}
		if (query.split && !dims.includes(query.split)) {
			ctx.addIssue({ code: 'custom', message: 'this source cannot be split by that', path: ['split'] });
		}
		if (query.split && query.split === query.dim) {
			ctx.addIssue({ code: 'custom', message: 'split by something other than the grouping', path: ['split'] });
		}
	});
export type InsightSourceBreakdownQuery = z.infer<typeof InsightSourceBreakdownQuery>;

export const InsightBreakdownRow = z.object({
	key: z.string(),
	label: InsightLabel,
	splitKey: z.string().nullable(),
	splitLabel: InsightLabel.nullable(),
	value: z.number(),
	compareValue: z.number().nullable(),
	/** A colour row's own swatch, so the bar is painted in that colour (E13). */
	swatch: HexColour.optional(),
	/** The other colours of a value of several: the bar is painted in all of them. */
	moreSwatches: MoreHexColours.optional(),
	/** The group's kind of saree, when asked for (`withKind`). */
	kindKey: z.string().nullable().optional(),
	kindLabel: InsightLabel.nullable().optional(),
});
export type InsightBreakdownRow = z.infer<typeof InsightBreakdownRow>;

export const InsightBreakdownResponse = InsightFrame.extend({
	measure: InsightBuilderMeasure,
	dim: InsightBuilderDimension,
	split: InsightBuilderDimension.nullable(),
	rows: z.array(InsightBreakdownRow),
	/** The whole slice's figure, for shares. */
	total: z.number(),
});
export type InsightBreakdownResponse = z.infer<typeof InsightBreakdownResponse>;

/* -------------------------------------------------------------- stock and buying ---- */

export const InsightStockStatus = z.enum(['critical', 'warn', 'ok']);
export type InsightStockStatus = z.infer<typeof InsightStockStatus>;

export const InsightRestockRow = z.object({
	productId: Id,
	variantId: Id,
	title: I18nString,
	sku: z.string(),
	/** `inStock`, `perWeek`, `reorderPoint` and `suggestQty` are pieces, or metres of fabric sold by the metre. */
	soldBy: z.enum(['piece', 'metre']),
	/** What is free to sell: on hand, less held, less kept for orders, which are counted as sold already. */
	inStock: z.number(),
	perWeek: z.number(),
	daysLeft: z.number().nullable(),
	leadDays: z.number(),
	reorderPoint: z.number(),
	suggestQty: z.number(),
	supplier: z.object({ id: Id, name: z.string() }).nullable(),
	status: InsightStockStatus,
});
export type InsightRestockRow = z.infer<typeof InsightRestockRow>;

export const InsightRestockResponse = z.object({
	rows: z.array(InsightRestockRow),
	refreshedAt: IsoDateTime.nullable(),
});
export type InsightRestockResponse = z.infer<typeof InsightRestockResponse>;

export const InsightStockOutsResponse = z.object({
	from: InsightDay,
	to: InsightDay,
	items: z.array(
		z.object({
			productId: Id,
			variantId: Id,
			title: I18nString,
			runs: z.array(z.object({ from: InsightDay, to: InsightDay })),
			missedSales: z.number(),
		}),
	),
});
export type InsightStockOutsResponse = z.infer<typeof InsightStockOutsResponse>;

export const INSIGHT_AGE_BUCKETS = ['0_30', '31_90', '91_180', 'over_180'] as const;
export const InsightAgeingResponse = z.object({
	/** Rupees at cost with `stock.cost`; without it pieces, or metres of fabric. */
	basis: z.enum(['cost', 'pieces']),
	/** With `pieces`: some of the values are metres of fabric. */
	metres: z.boolean(),
	rows: z.array(z.object({ kindId: z.string(), label: InsightLabel, values: z.array(z.number()).length(4) })),
});
export type InsightAgeingResponse = z.infer<typeof InsightAgeingResponse>;

export const InsightKindValueResponse = InsightFrame.extend({
	rows: z.array(z.object({ kindId: z.string(), label: InsightLabel, value: z.number().nullable() })),
});
export type InsightKindValueResponse = z.infer<typeof InsightKindValueResponse>;

export const InsightSellThroughResponse = z.object({
	previous: InsightSeasonBand.nullable(),
	current: InsightSeasonBand.nullable(),
	rows: z.array(
		z.object({
			kindId: z.string(),
			label: InsightLabel,
			previous: z.number().nullable(),
			current: z.number().nullable(),
		}),
	),
});
export type InsightSellThroughResponse = z.infer<typeof InsightSellThroughResponse>;

export const InsightMatrixResponse = InsightFrame.extend({
	needsSetting: z.boolean(),
	rows: z.array(z.string()),
	columns: z.array(z.string()),
	labels: z.record(z.string(), InsightLabel),
	/** `pieces` sold: pieces, or metres of fabric. */
	cells: z.array(z.object({ row: z.string(), column: z.string(), value: z.number(), pieces: z.number() })),
});
export type InsightMatrixResponse = z.infer<typeof InsightMatrixResponse>;

export const InsightReorderQuery = z.object({ variant: Id.optional() });
export type InsightReorderQuery = z.infer<typeof InsightReorderQuery>;

export const InsightReorderResponse = z.object({
	/** `stock`, `reorderPoint` and `safetyStock` are pieces, or metres when it is sold by the metre. */
	variant: z
		.object({
			productId: Id,
			variantId: Id,
			title: I18nString,
			sku: z.string(),
			soldBy: z.enum(['piece', 'metre']),
		})
		.nullable(),
	days: z.array(InsightDay),
	stock: z.array(z.number()),
	reorderPoint: z.number(),
	safetyStock: z.number(),
	leadDays: z.number(),
	orders: z.array(InsightDay),
	arrivals: z.array(InsightDay),
});
export type InsightReorderResponse = z.infer<typeof InsightReorderResponse>;

export const InsightSupplierResponse = InsightFrame.extend({
	rows: z.array(
		z.object({
			supplierId: Id,
			name: z.string(),
			leadDays: z.number().nullable(),
			sellThrough: z.number().nullable(),
			spent: z.number().nullable(),
			fillRate: z.number().nullable(),
			/** Pieces, or metres of fabric. */
			returnedPieces: z.number(),
		}),
	),
});
export type InsightSupplierResponse = z.infer<typeof InsightSupplierResponse>;

/* ---------------------------------------------------------------- products ---- */

export const InsightAbcResponse = InsightFrame.extend({
	items: z.array(
		z.object({
			productId: Id,
			title: I18nString,
			sales: z.number(),
			share: z.number(),
			cumulative: z.number(),
			abc: z.enum(['A', 'B', 'C']),
			xyz: z.enum(['X', 'Y', 'Z']),
		}),
	),
	matrix: z.array(z.object({ abc: z.enum(['A', 'B', 'C']), xyz: z.enum(['X', 'Y', 'Z']), count: z.number() })),
});
export type InsightAbcResponse = z.infer<typeof InsightAbcResponse>;

export const InsightRisingResponse = z.object({
	previous: InsightRange,
	current: InsightRange,
	items: z.array(
		z.object({
			productId: Id,
			title: I18nString,
			kindId: z.string().nullable(),
			previous: z.number(),
			current: z.number(),
			growth: z.number(),
		}),
	),
});
export type InsightRisingResponse = z.infer<typeof InsightRisingResponse>;

export const InsightPortfolioResponse = InsightFrame.extend({
	rows: z.array(
		z.object({
			kindId: z.string(),
			label: InsightLabel,
			growth: z.number().nullable(),
			marginPct: z.number().nullable(),
			sales: z.number(),
		}),
	),
});
export type InsightPortfolioResponse = z.infer<typeof InsightPortfolioResponse>;

export const InsightBasketResponse = InsightFrame.extend({
	nodes: z.array(z.object({ kindId: z.string(), label: InsightLabel })),
	links: z.array(
		z.object({ a: z.string(), b: z.string(), orders: z.number(), confidence: z.number(), lift: z.number() }),
	),
	orders: z.number(),
});
export type InsightBasketResponse = z.infer<typeof InsightBasketResponse>;

export const InsightOrderValuesResponse = InsightFrame.extend({
	kinds: z.array(
		z.object({ kindId: z.string(), label: InsightLabel, values: z.array(z.number()), median: z.number() }),
	),
});
export type InsightOrderValuesResponse = z.infer<typeof InsightOrderValuesResponse>;

export const InsightCountRowsResponse = InsightFrame.extend({
	rows: z.array(z.object({ key: z.string(), label: InsightLabel, count: z.number(), share: z.number() })),
});
export type InsightCountRowsResponse = z.infer<typeof InsightCountRowsResponse>;

/* ------------------------------------------------------------------- sales ---- */

export const InsightBridgeResponse = InsightFrame.extend({
	previous: z.number(),
	volume: z.number(),
	price: z.number(),
	mix: z.number(),
	current: z.number(),
});
export type InsightBridgeResponse = z.infer<typeof InsightBridgeResponse>;

export const InsightCalendarResponse = z.object({
	from: InsightDay,
	to: InsightDay,
	days: z.array(z.object({ day: InsightDay, sales: z.number() })),
});
export type InsightCalendarResponse = z.infer<typeof InsightCalendarResponse>;

export const InsightSeasonWheelResponse = z.object({
	/** The month the company's books year starts (Settings › Company): each ring's first month (owner lock, 12 Dec 2026). */
	startMonth: z.number().int().min(1).max(12),
	years: z.array(z.object({ fy: z.number().int(), months: z.array(z.number().nullable()).length(12) })),
});
export type InsightSeasonWheelResponse = z.infer<typeof InsightSeasonWheelResponse>;

export const InsightFestivalLiftResponse = z.object({
	needsSetting: z.boolean(),
	rows: z.array(
		z.object({ seasonId: Id, name: I18nString, india: z.number().nullable(), abroad: z.number().nullable() }),
	),
});
export type InsightFestivalLiftResponse = z.infer<typeof InsightFestivalLiftResponse>;

export const InsightForecastResponse = z.object({
	enough: z.boolean(),
	weeks: z.array(
		z.object({
			start: InsightDay,
			actual: z.number().nullable(),
			estimate: z.number().nullable(),
			low: z.number().nullable(),
			high: z.number().nullable(),
		}),
	),
});
export type InsightForecastResponse = z.infer<typeof InsightForecastResponse>;

export const InsightEventsQuery = z.object({ event: Id.optional() });
export type InsightEventsQuery = z.infer<typeof InsightEventsQuery>;

export const InsightEventsResponse = z.object({
	events: z.array(z.object({ id: Id, name: I18nString, kind: z.string(), from: InsightDay, to: InsightDay })),
	selected: z
		.object({
			id: Id,
			days: z.array(z.object({ day: InsightDay, actual: z.number(), expected: z.number().nullable() })),
			extraSales: z.number(),
			discounts: z.number(),
		})
		.nullable(),
});
export type InsightEventsResponse = z.infer<typeof InsightEventsResponse>;

/* --------------------------------------------------------------- customers ---- */

export const InsightRfmSegment = z.enum(['best', 'loyal', 'new', 'nudge', 'at_risk', 'quiet']);
export type InsightRfmSegment = z.infer<typeof InsightRfmSegment>;

export const InsightRfmResponse = z.object({
	asOf: InsightDay,
	segments: z.array(z.object({ key: InsightRfmSegment, customers: z.number(), sales: z.number() })),
});
export type InsightRfmResponse = z.infer<typeof InsightRfmResponse>;

export const InsightCohortsResponse = z.object({
	cohorts: z.array(z.object({ month: z.string(), customers: z.number(), retained: z.array(z.number().nullable()) })),
});
export type InsightCohortsResponse = z.infer<typeof InsightCohortsResponse>;

export const InsightRepeatGapResponse = z.object({
	buckets: z.array(z.object({ key: z.string(), share: z.number() })),
	medianDays: z.number().nullable(),
	repeatRate: z.number(),
});
export type InsightRepeatGapResponse = z.infer<typeof InsightRepeatGapResponse>;

export const InsightAbroadResponse = InsightFrame.extend({
	rows: z.array(
		z.object({
			country: z.string(),
			currency: z.string().nullable(),
			sales: z.number(),
			paypalFees: z.number(),
			markup: z.number(),
		}),
	),
});
export type InsightAbroadResponse = z.infer<typeof InsightAbroadResponse>;

/* ------------------------------------------------------------------- money ---- */

export const InsightUnitEconomicsQuery = RangeFields.extend({ market: InsightMarket.default('india') }).superRefine(
	checkRange,
);
export type InsightUnitEconomicsQuery = z.infer<typeof InsightUnitEconomicsQuery>;

export const InsightUnitEconomicsResponse = InsightFrame.extend({
	market: InsightMarket,
	orders: z.number(),
	bill: z.number(),
	gst: z.number(),
	cost: z.number(),
	/** Delivery the customer paid for, before GST. */
	delivery: z.number(),
	courier: z.number(),
	/**
	 * Where `courier` comes from: the couriers' bills for this market's own `parcels`; one `average` over all orders,
	 * when no bill names a parcel of this market; `none` in the books for these dates; or `hidden` from a person who
	 * can't see Accounts. In the last two it is 0.
	 */
	courierFrom: z.enum(['parcels', 'average', 'none', 'hidden']),
	/**
	 * What being paid costs: PayPal's fees as each payment holds them, and for India the books' other gateway charges
	 * for these dates over its orders (left out, like `courier`, for a person who can't see Accounts).
	 */
	fees: z.number(),
	packing: z.number(),
	markup: z.number(),
	left: z.number(),
});
export type InsightUnitEconomicsResponse = z.infer<typeof InsightUnitEconomicsResponse>;

/**
 * Profit, step by step. Everything given back comes from the credit notes issued in the dates picked, each taken off
 * once: `returns` for goods that came back, `priceCuts` for a price agreed lower after the sale, `undelivered` for
 * parcels that never reached the buyer (less what couriers paid for the ones they lost). `gst` and `cost` are already
 * less the GST and the cost that went back with them, so the steps add up to `profit` exactly.
 *
 * `filtered`: the filter bar picks out part of the shop. The books keep couriers and running costs for the whole shop
 * only, so both are 0 here and `profit` is what that part left before them; payment charges are read from its payments.
 */
export const InsightProfitResponse = InsightFrame.extend({
	filtered: z.boolean(),
	paid: z.number(),
	returns: z.number(),
	priceCuts: z.number(),
	undelivered: z.number(),
	gst: z.number(),
	cost: z.number(),
	/** Delivery customers paid for, before GST, less what was given back: the one step that adds. */
	delivery: z.number(),
	couriers: z.number(),
	fees: z.number(),
	packing: z.number(),
	running: z.number(),
	profit: z.number(),
});
export type InsightProfitResponse = z.infer<typeof InsightProfitResponse>;

export const InsightCostTreeResponse = InsightFrame.extend({
	groups: z.array(
		z.object({
			id: z.string(),
			name: z.string(),
			value: z.number(),
			children: z.array(z.object({ id: z.string(), name: z.string(), value: z.number() })),
		}),
	),
});
export type InsightCostTreeResponse = z.infer<typeof InsightCostTreeResponse>;

/* ------------------------------------------------------------------ orders ---- */

export const InsightFlowResponse = InsightFrame.extend({
	links: z.array(z.object({ source: z.string(), target: z.string(), value: z.number() })),
});
export type InsightFlowResponse = z.infer<typeof InsightFlowResponse>;

export const InsightDeliveryResponse = InsightFrame.extend({
	zones: z.array(
		z.object({
			zone: z.enum(['kolkata', 'rest_of_bengal', 'metro', 'rest_of_india', 'north_east', 'abroad']),
			count: z.number(),
			stats: z.tuple([z.number(), z.number(), z.number(), z.number(), z.number()]).nullable(),
		}),
	),
});
export type InsightDeliveryResponse = z.infer<typeof InsightDeliveryResponse>;

export const InsightReturnsByStateResponse = InsightFrame.extend({
	/** The country whose States the rows are: the one asked for, else the company's own (Settings › Shipping). */
	country: z.string(),
	homeCountry: z.string(),
	/** The company's own country first, then every other country with orders in these dates, most orders first. */
	countries: z.array(z.object({ country: z.string(), orders: z.number() })),
	/** Orders and pieces sold per State; returned pieces; orders that came back undelivered. */
	rows: z.array(
		z.object({
			state: z.string(),
			label: InsightLabel,
			orders: z.number(),
			pieces: z.number(),
			returned: z.number(),
			undelivered: z.number(),
		}),
	),
});
export type InsightReturnsByStateResponse = z.infer<typeof InsightReturnsByStateResponse>;

/* ------------------------------------------------------------------ demand ---- */

export const InsightDemandResponse = InsightFrame.extend({
	items: z.array(
		z.object({
			productId: Id,
			title: I18nString,
			score: z.number(),
			parts: z.object({
				faster: z.number(),
				hearts: z.number(),
				searches: z.number(),
				alerts: z.number(),
				soldOut: z.number(),
			}),
		}),
	),
	searchesReady: z.boolean(),
});
export type InsightDemandResponse = z.infer<typeof InsightDemandResponse>;

export const InsightSearchMissesResponse = InsightFrame.extend({
	daily: z.boolean(),
	rows: z.array(z.object({ query: z.string(), count: z.number() })),
});
export type InsightSearchMissesResponse = z.infer<typeof InsightSearchMissesResponse>;

/* ---------------------------------------------------------------- settings ---- */

export const InsightSeason = z.object({ id: Id, name: I18nString, from: InsightDay, to: InsightDay });
export type InsightSeason = z.infer<typeof InsightSeason>;

export const InsightDemandWeights = z.object({
	faster: z.number().min(0).max(100),
	hearts: z.number().min(0).max(100),
	searches: z.number().min(0).max(100),
	alerts: z.number().min(0).max(100),
	soldOut: z.number().min(0).max(100),
});
export type InsightDemandWeights = z.infer<typeof InsightDemandWeights>;

export const DEFAULT_INSIGHT_DEMAND_WEIGHTS: InsightDemandWeights = {
	faster: 25,
	hearts: 25,
	searches: 25,
	alerts: 25,
	soldOut: 25,
};

export const InsightSettings = z.object({
	seasons: z.array(InsightSeason).max(200),
	attributeRoles: z.object({
		fabric: z.string().nullable(),
		colour: z.string().nullable(),
		occasion: z.string().nullable(),
	}),
	/** Which level of the category tree counts as a "kind" (1 = the top level). */
	kindLevel: z.number().int().min(1).max(4),
	demandWeights: InsightDemandWeights,
	packingPerOrder: z.number().min(0).max(100_000),
	tabAccess: z.array(z.object({ roleId: Id, tabs: z.array(InsightTab).max(8) })).max(100),
	revision: z.number().int().nonnegative(),
	updatedAt: IsoDateTime.nullable(),
	updatedBy: z.string().nullable(),
});
export type InsightSettings = z.infer<typeof InsightSettings>;

export const SaveInsightSettingsRequest = InsightSettings.omit({ updatedAt: true, updatedBy: true }).superRefine(
	(settings, ctx) => {
		settings.seasons.forEach((season, index) => {
			if (season.from > season.to) {
				ctx.addIssue({
					code: 'custom',
					message: 'a season must not end before it starts',
					path: ['seasons', index, 'to'],
				});
			}
			if (daysBetween(season.from, season.to) > INSIGHT_SEASON_MAX_DAYS) {
				ctx.addIssue({
					code: 'custom',
					message: 'a season can cover at most a year',
					path: ['seasons', index, 'to'],
				});
			}
		});
		const ids = new Set<string>();
		settings.seasons.forEach((season, index) => {
			if (ids.has(season.id))
				ctx.addIssue({ code: 'custom', message: 'two seasons share an id', path: ['seasons', index, 'id'] });
			ids.add(season.id);
		});
	},
);
export type SaveInsightSettingsRequest = z.infer<typeof SaveInsightSettingsRequest>;

/** What this person may see and do on the Insights page. */
export const InsightAccessResponse = z.object({
	tabs: z.array(InsightTab),
	cost: z.boolean(),
	accounts: z.boolean(),
	create: z.boolean(),
	export: z.boolean(),
	manage: z.boolean(),
	attributes: z.array(z.object({ code: z.string(), name: I18nString })),
	settings: InsightSettings,
});
export type InsightAccessResponse = z.infer<typeof InsightAccessResponse>;

/* ------------------------------------------------- notes, charts and boards ---- */

export const CreateInsightNoteRequest = z.object({ day: InsightDay, text: z.string().trim().min(1).max(140) });
export type CreateInsightNoteRequest = z.infer<typeof CreateInsightNoteRequest>;

export const InsightNotesResponse = z.object({ items: z.array(InsightNote) });
export type InsightNotesResponse = z.infer<typeof InsightNotesResponse>;

export const InsightChartType = z.enum([
	'bar',
	'grouped',
	'stacked',
	'pct',
	'line',
	'area',
	'donut',
	'treemap',
	'heatmap',
	'tiles',
	'table',
]);
export type InsightChartType = z.infer<typeof InsightChartType>;

/** A chart someone built in the chart builder. */
export const InsightChartSpec = z.object({
	/** What it looks at; sales when not said (charts saved before the other sources existed). */
	source: InsightSource.optional(),
	measure: InsightBuilderMeasure,
	/** A second number drawn as its own chart beside the first, never on a second scale. */
	second: InsightBuilderMeasure.nullable().optional(),
	/** With a second number over time: both indexed to their first period (= 100) on one chart. */
	index100: z.boolean().optional(),
	dim: InsightBuilderDimension,
	split: InsightBuilderDimension.nullable(),
	type: InsightChartType,
	preset: InsightPreset,
	from: InsightDay.nullable(),
	to: InsightDay.nullable(),
	compare: InsightCompare,
	filters: InsightFilters.omit({ exclude: true }).extend({ exclude: z.array(InsightExclusion).max(10).optional() }),
	/** "＋ Filter": conditions on top of the filter bar. */
	conditions: InsightConditions.nullable().optional(),
	top: z.number().int().min(1).max(INSIGHTS_MAX_ROWS),
});
export type InsightChartSpec = z.infer<typeof InsightChartSpec>;

export const InsightOpenTo = z.enum(['me', 'roles', 'all']);
export type InsightOpenTo = z.infer<typeof InsightOpenTo>;

export const InsightSavedChart = z.object({
	id: Id,
	name: z.string().min(1).max(120),
	spec: InsightChartSpec,
	openTo: InsightOpenTo,
	roleIds: z.array(Id).max(50),
	ownerId: Id,
	ownerName: z.string(),
	mine: z.boolean(),
	revision: z.number().int().nonnegative(),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
});
export type InsightSavedChart = z.infer<typeof InsightSavedChart>;

export const SaveInsightChartRequest = z.object({
	name: z.string().trim().min(1).max(120),
	spec: InsightChartSpec,
	openTo: InsightOpenTo.default('me'),
	roleIds: z.array(Id).max(50).default([]),
	revision: z.number().int().nonnegative().optional(),
});
export type SaveInsightChartRequest = z.infer<typeof SaveInsightChartRequest>;

export const InsightChartsResponse = z.object({ items: z.array(InsightSavedChart) });
export type InsightChartsResponse = z.infer<typeof InsightChartsResponse>;

/** Ready-made charts a board can hold, by widget id: E1–E15 Everyday, D1–D33 Deep dive. */
export const INSIGHT_WIDGETS = [
	'E1',
	'E2',
	'E3',
	'E4',
	'E5',
	'E6',
	'E7',
	'E8',
	'E9',
	'E10',
	'E11',
	'E12',
	'E13',
	'E14',
	'E15',
	'D1',
	'D2',
	'D3',
	'D4',
	'D5',
	'D6',
	'D7',
	'D8',
	'D9',
	'D10',
	'D11',
	'D12',
	'D13',
	'D14',
	'D15',
	'D16',
	'D17',
	'D18',
	'D19',
	'D20',
	'D21',
	'D22',
	'D23',
	'D24',
	'D25',
	'D26',
	'D27',
	'D28',
	'D29',
	'D30',
	'D31',
	'D32',
	'D33',
] as const;
export const InsightWidget = z.enum(INSIGHT_WIDGETS);
export type InsightWidget = z.infer<typeof InsightWidget>;

export const InsightCardSize = z.enum(['s', 'm', 'l', 'xl']);
export type InsightCardSize = z.infer<typeof InsightCardSize>;

export const InsightBoardCard = z.object({
	id: Id,
	widget: InsightWidget.nullable(),
	chartId: Id.nullable(),
	size: InsightCardSize,
});
export type InsightBoardCard = z.infer<typeof InsightBoardCard>;

export const InsightBoard = z.object({
	id: Id,
	name: z.string().min(1).max(80),
	cards: z.array(InsightBoardCard).max(40),
	/** `page` follows the page's dates; a preset fixes the board's own. */
	dates: z.union([z.literal('page'), InsightPreset]),
	openTo: InsightOpenTo,
	roleIds: z.array(Id).max(50),
	ownerId: Id,
	ownerName: z.string(),
	mine: z.boolean(),
	home: z.boolean(),
	revision: z.number().int().nonnegative(),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
});
export type InsightBoard = z.infer<typeof InsightBoard>;

export const SaveInsightBoardRequest = z
	.object({
		name: z.string().trim().min(1).max(80),
		cards: z.array(InsightBoardCard).max(40),
		dates: z.union([z.literal('page'), InsightPreset]).default('page'),
		openTo: InsightOpenTo.default('me'),
		roleIds: z.array(Id).max(50).default([]),
		home: z.boolean().default(false),
		revision: z.number().int().nonnegative().optional(),
	})
	.superRefine((board, ctx) => {
		board.cards.forEach((card, index) => {
			if ((card.widget === null) === (card.chartId === null)) {
				ctx.addIssue({
					code: 'custom',
					message: 'a card holds one ready-made chart or one saved chart',
					path: ['cards', index],
				});
			}
		});
	});
export type SaveInsightBoardRequest = z.infer<typeof SaveInsightBoardRequest>;

export const InsightBoardsResponse = z.object({ items: z.array(InsightBoard) });
export type InsightBoardsResponse = z.infer<typeof InsightBoardsResponse>;

export const InsightRebuildResponse = z.object({ orders: z.number(), rows: z.number(), refreshedAt: IsoDateTime });
export type InsightRebuildResponse = z.infer<typeof InsightRebuildResponse>;
