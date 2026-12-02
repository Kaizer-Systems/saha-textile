import { FILTER_KEYS, type InsightFilterKey } from './insights-state';

import type {
	InsightBuilderDimension,
	InsightBuilderMeasure,
	InsightChartType,
	InsightDimension,
	InsightFactSource,
	InsightMeasure,
	InsightPreset,
	InsightSource,
	InsightTab,
	InsightWidget,
} from '@saha-textile/contracts';

/**
 * Business Insights lists the admin needs at run time. The admin takes only types from the contracts
 * (a runtime import breaks the Vite dev build), so these copies are held equal to the contracts by
 * `insights-constants.spec.ts`.
 */
export const INSIGHT_TABS: readonly InsightTab[] = [
	'overview',
	'sales',
	'products',
	'customers',
	'money',
	'deep',
	'boards',
	'reports',
];

export const INSIGHT_PRESETS: readonly InsightPreset[] = [
	'last_7_days',
	'last_30_days',
	'this_month',
	'last_month',
	'this_fy',
	'last_fy',
];

export const INSIGHT_MEASURES: readonly InsightMeasure[] = [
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
];
export const INSIGHT_RATIO: readonly InsightBuilderMeasure[] = ['aov', 'marginPct'];
export const INSIGHT_COST: readonly InsightBuilderMeasure[] = [
	'margin',
	'marginPct',
	'cost',
	'stockValue',
	'purchaseSpend',
];

/** What the chart builder offers to group and split by (the time groups first). */
export const BUILDER_DIMENSIONS: readonly InsightDimension[] = [
	'month',
	'week',
	'day',
	'weekday',
	'hour',
	'kind',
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
	'saleEvent',
	'supplier',
];
export const TIME_DIMENSIONS: readonly InsightBuilderDimension[] = [
	'day',
	'week',
	'month',
	'quarter',
	'fy',
	'weekday',
	'hour',
];
export const BUILDER_SPLITS: readonly InsightDimension[] = [
	'kind',
	'customerType',
	'market',
	'channel',
	'payment',
	'priceBand',
];

export const CHART_TYPES: readonly InsightChartType[] = [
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
];

export const PRICE_BANDS = ['under_1500', '1500_3000', '3000_5000', '5000_8000', 'over_8000'] as const;

export const WIDGETS: readonly InsightWidget[] = [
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
];

/** Tile positions [column, row] for the tile map of India: every State the same size, roughly where it sits. */
export const STATE_TILES: Readonly<Record<string, readonly [number, number]>> = {
	JK: [3, 0],
	LA: [4, 0],
	PB: [2, 1],
	HP: [3, 1],
	UK: [4, 1],
	UT: [4, 1],
	RJ: [1, 2],
	HR: [2, 2],
	DL: [3, 2],
	UP: [4, 2],
	BR: [5, 2],
	SK: [6, 2],
	AR: [8, 2],
	GJ: [0, 3],
	MP: [2, 3],
	CT: [3, 3],
	CG: [3, 3],
	JH: [4, 3],
	WB: [5, 3],
	ML: [6, 3],
	AS: [7, 3],
	NL: [8, 3],
	MH: [1, 4],
	TG: [2, 4],
	TS: [2, 4],
	OD: [4, 4],
	OR: [4, 4],
	TR: [6, 4],
	MZ: [7, 4],
	MN: [8, 4],
	GA: [1, 5],
	KA: [2, 5],
	AP: [3, 5],
	KL: [2, 6],
	TN: [3, 6],
	PY: [4, 6],
	AN: [6, 6],
};

/** What the chart builder can look at ("Look at"). */
export const BUILDER_SOURCES: readonly InsightSource[] = [
	'sales',
	'orders',
	'stock',
	'purchases',
	'customers',
	'returns',
	'costs',
];
/** Sources read through their own route, not from the sales summaries. */
export const FACT_SOURCES: readonly InsightFactSource[] = ['returns', 'stock', 'purchases', 'costs'];

/** The numbers each source offers. */
export const SOURCE_MEASURES: Readonly<Record<InsightSource, readonly InsightBuilderMeasure[]>> = {
	sales: ['sales', 'pieces', 'discounts', 'gst', 'margin', 'marginPct', 'cost'],
	orders: ['orders', 'aov'],
	customers: ['customers', 'newCustomers'],
	returns: ['returnedValue', 'returnedPieces'],
	stock: ['stockPieces', 'stockValue'],
	purchases: ['purchaseSpend', 'purchasePieces'],
	costs: ['runningCost'],
};

/** What each source can be grouped and split by. */
export const SOURCE_DIMENSIONS: Readonly<Record<InsightSource, readonly InsightBuilderDimension[]>> = {
	sales: BUILDER_DIMENSIONS,
	orders: BUILDER_DIMENSIONS,
	customers: BUILDER_DIMENSIONS,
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

/** What goods on the shelf or bought in are described by. */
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
 * The filter bar's fields each source is narrowed by. Sales, orders, customers and returns know everything a sale is
 * described by; stock and purchases know only the goods; running costs know none. The builder names the rest.
 */
export const SOURCE_FILTERS: Readonly<Record<InsightSource, readonly InsightFilterKey[]>> = {
	sales: FILTER_KEYS,
	orders: FILTER_KEYS,
	customers: FILTER_KEYS,
	returns: FILTER_KEYS,
	stock: GOODS_FILTERS,
	purchases: GOODS_FILTERS,
	costs: [],
};

/** A field a "＋ Filter" condition can test, and whether its values are numbers. */
export interface ConditionField {
	key: string;
	numeric: boolean;
}
const PLACE: readonly ConditionField[] = [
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
const SALES_FIELDS: readonly ConditionField[] = [
	...PLACE,
	{ key: 'month', numeric: false },
	{ key: 'weekday', numeric: true },
	{ key: 'hour', numeric: true },
];
/** What conditions can test, by source. */
export const SOURCE_CONDITION_FIELDS: Readonly<Record<InsightSource, readonly ConditionField[]>> = {
	sales: SALES_FIELDS,
	orders: SALES_FIELDS,
	customers: SALES_FIELDS,
	returns: [...PLACE, { key: 'reason', numeric: false }],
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

/** The tests a condition offers on a word and on a number. */
export const TEXT_TESTS = [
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
] as const;
export const NUMBER_TESTS = [
	'is',
	'isNot',
	'in',
	'notIn',
	'gt',
	'gte',
	'lt',
	'lte',
	'between',
	'notBetween',
	'empty',
	'notEmpty',
] as const;
