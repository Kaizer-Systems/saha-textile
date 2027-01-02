import {
	INSIGHT_WIDGETS,
	type InsightAccessResponse,
	type InsightBreakdownResponse,
	type InsightBreakdownRow,
	type InsightWidget,
} from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { readChartTokens } from '@core/insights/chart-tokens';

import {
	DEEP_GROUPS,
	type DrawContext,
	type InsightTable,
	type MarkTarget,
	TAB_CARDS,
	WIDGET_BY_ID,
	widgetAllowed,
	WIDGETS,
	type WidgetDef,
} from './widgets';

import type { Option, Words } from './charts/base';
import type { InsightParams, InsightReadPath, InsightReads } from '@core/insights/insights.gateway';
import type { InsPick } from '@shared/ui/ins-chart/ins-chart';

/**
 * The registry of ready-made Insights pictures (brief Layers 1 and 2). Every definition is run with
 * a realistic answer from its API path, so each switch, blank, empty check, table and click target
 * is exercised as the page would use it.
 */

/* ------------------------------------------------------------------ samples ---- */

const frame = {
	range: { from: '2026-11-01', to: '2026-11-30' },
	compareRange: { from: '2025-11-01', to: '2025-11-30' },
	refreshedAt: '2026-11-30T02:00:00.000Z',
};

const totals = (sales: number) => ({
	sales,
	orders: 120,
	aov: Math.round(sales / 120),
	pieces: 150,
	customers: 90,
	newCustomers: 40,
	discounts: 8_000,
	returns: 3,
	margin: null,
});

const settings: InsightAccessResponse['settings'] = {
	seasons: [],
	attributeRoles: { fabric: 'fabric', colour: 'colour', occasion: null },
	kindLevel: 1,
	demandWeights: { faster: 25, hearts: 25, searches: 25, alerts: 25, soldOut: 25 },
	packingPerOrder: 40,
	tabAccess: [],
	revision: 1,
	updatedAt: null,
	updatedBy: null,
};

function row(
	key: string,
	label: InsightBreakdownRow['label'],
	value: number,
	extra: Partial<InsightBreakdownRow> = {},
): InsightBreakdownRow {
	return { key, label, splitKey: null, splitLabel: null, value, compareValue: null, ...extra };
}

function breakdown(
	dim: InsightBreakdownResponse['dim'],
	split: InsightBreakdownResponse['split'],
	rows: InsightBreakdownRow[],
	measure: InsightBreakdownResponse['measure'] = 'sales',
): InsightBreakdownResponse {
	return { ...frame, measure, dim, split, rows, total: rows.reduce((sum, item) => sum + item.value, 0) };
}

/** One realistic answer for every API path the widgets read. */
const SAMPLE: InsightReads = {
	overview: { ...frame, totals: totals(460_000), compareTotals: totals(400_000), granularity: 'day', spark: [] },
	series: {
		...frame,
		measure: 'sales',
		granularity: 'day',
		points: [
			{ start: '2026-11-01', value: 12_000 },
			{ start: '2026-11-02', value: 15_000 },
		],
		comparePoints: [{ start: '2026-11-01', value: 10_000 }],
		seasons: [],
		notes: [],
	},
	breakdown: breakdown('kind', null, [row('k1', { en: 'Banarasi', bn: 'বেনারসি' }, 90_000), row('k2', '', 40_000)]),
	'source-breakdown': breakdown('kind', null, [row('k1', 'Banarasi', 12)], 'stockPieces'),
	'stock/restock': {
		rows: [
			{
				productId: 'p1',
				variantId: 'v1',
				title: { en: 'Red Banarasi' },
				sku: 'RB-1',
				soldBy: 'piece',
				inStock: 2,
				perWeek: 3,
				daysLeft: 5,
				leadDays: 10,
				reorderPoint: 6,
				suggestQty: 12,
				supplier: { id: 's1', name: 'Kolkata Looms' },
				status: 'critical',
			},
			{
				productId: 'p2',
				variantId: 'v2',
				title: { en: 'Blue Jamdani' },
				sku: 'BJ-1',
				soldBy: 'metre',
				inStock: 9,
				perWeek: 2,
				daysLeft: null,
				leadDays: 7,
				reorderPoint: 4,
				suggestQty: 6,
				supplier: null,
				status: 'ok',
			},
		],
		refreshedAt: null,
	},
	'stock/stock-outs': {
		from: '2026-09-01',
		to: '2026-11-30',
		items: [
			{
				productId: 'p1',
				variantId: 'v1',
				title: { en: 'Red Banarasi' },
				runs: [
					{ from: '2026-11-03', to: '2026-11-05' },
					{ from: '2026-11-20', to: '2026-11-20' },
				],
				missedSales: 18_000,
			},
		],
	},
	'stock/ageing': {
		basis: 'cost',
		metres: false,
		rows: [{ kindId: 'k1', label: { en: 'Banarasi' }, values: [10_000, 5_000, 2_000, 1_000] }],
	},
	'stock/cover': {
		...frame,
		rows: [
			{ kindId: 'k1', label: { en: 'Banarasi' }, value: 6 },
			{ kindId: 'k2', label: 'Tant', value: null },
		],
	},
	'stock/sell-through': {
		previous: { id: 's0', name: { en: 'Puja 2025' }, from: '2025-10-01', to: '2025-10-31' },
		current: { id: 's1', name: { en: 'Puja 2026' }, from: '2026-10-01', to: '2026-10-31' },
		rows: [{ kindId: 'k1', label: { en: 'Banarasi' }, previous: 40, current: 55 }],
	},
	'stock/fabric-colour': {
		...frame,
		needsSetting: false,
		rows: ['silk', 'cotton'],
		columns: ['red', 'blue'],
		labels: { silk: { en: 'Silk' }, red: 'Red' },
		cells: [
			{ row: 'silk', column: 'red', value: 30, pieces: 12 },
			{ row: 'cotton', column: 'blue', value: 10, pieces: 4 },
		],
	},
	'stock/gmroi': {
		...frame,
		rows: [
			{ kindId: 'k1', label: { en: 'Banarasi' }, value: 1.234 },
			{ kindId: 'k2', label: 'Tant', value: null },
		],
	},
	'stock/missed': { ...frame, rows: [{ kindId: 'k1', label: { en: 'Banarasi' }, value: 18_000 }] },
	'stock/reorder': {
		variant: { productId: 'p1', variantId: 'v1', title: { en: 'Red Banarasi' }, sku: 'RB-1', soldBy: 'piece' },
		days: ['2026-11-28', '2026-11-29', '2026-11-30'],
		stock: [8, 6],
		reorderPoint: 5,
		safetyStock: 2,
		leadDays: 10,
		orders: ['2026-11-29'],
		arrivals: [],
	},
	'stock/suppliers': {
		...frame,
		rows: [
			{
				supplierId: 's1',
				name: 'Kolkata Looms',
				leadDays: 9,
				sellThrough: 62,
				spent: 120_000,
				fillRate: 95,
				returnedPieces: 2,
			},
		],
	},
	'products/abc': {
		...frame,
		items: [
			{
				productId: 'p1',
				title: { en: 'Red Banarasi' },
				sales: 90_000,
				share: 60,
				cumulative: 60,
				abc: 'A',
				xyz: 'X',
			},
			{
				productId: 'p2',
				title: { en: 'Blue Jamdani' },
				sales: 60_000,
				share: 40,
				cumulative: 100,
				abc: 'B',
				xyz: 'Z',
			},
		],
		matrix: [
			{ abc: 'A', xyz: 'X', count: 1 },
			{ abc: 'B', xyz: 'Z', count: 1 },
		],
	},
	'products/rising': {
		previous: { from: '2026-11-03', to: '2026-11-16' },
		current: { from: '2026-11-17', to: '2026-11-30' },
		items: [{ productId: 'p1', title: { en: 'Red Banarasi' }, kindId: 'k1', previous: 4, current: 9, growth: 125 }],
	},
	'products/portfolio': {
		...frame,
		rows: [{ kindId: 'k1', label: { en: 'Banarasi' }, growth: 12, marginPct: 34, sales: 90_000 }],
	},
	'products/basket': {
		...frame,
		nodes: [
			{ kindId: 'k1', label: { en: 'Banarasi' } },
			{ kindId: 'k2', label: 'Tant' },
		],
		links: [
			{ a: 'k1', b: 'k2', orders: 14, confidence: 0.256, lift: 1.8 },
			{ a: 'k1', b: 'k9', orders: 3, confidence: 0.1, lift: 1.1 },
		],
		orders: 120,
	},
	'products/order-values': {
		...frame,
		kinds: [{ kindId: 'k1', label: { en: 'Banarasi' }, values: [3_000, 4_500, 9_000], median: 4_500 }],
	},
	'products/return-reasons': { ...frame, rows: [{ key: 'size', label: 'Size', count: 3, share: 60 }] },
	'sales/bridge': { ...frame, previous: 400_000, volume: 40_000, price: -10_000, mix: 30_000, current: 460_000 },
	'sales/calendar': { from: '2026-11-01', to: '2026-11-30', days: [{ day: '2026-11-01', sales: 12_000 }] },
	'sales/season-wheel': {
		startMonth: 4,
		years: [
			{ fy: 2025, months: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120] },
			{ fy: 2026, months: [15, 25, 35, 45, 55, 65, 75, 85, null, null, null, null] },
		],
	},
	'sales/festival-lift': {
		needsSetting: false,
		rows: [{ seasonId: 's1', name: { en: 'Durga Puja' }, india: 180, abroad: null }],
	},
	'sales/forecast': {
		enough: true,
		weeks: [
			{ start: '2026-11-23', actual: 90_000, estimate: null, low: null, high: null },
			{ start: '2026-11-30', actual: null, estimate: 95_000, low: 80_000, high: 110_000 },
		],
	},
	'sales/events': {
		events: [{ id: 'e1', name: { en: 'Puja Sale' }, kind: 'sale', from: '2026-10-10', to: '2026-10-12' }],
		selected: {
			id: 'e1',
			days: [
				{ day: '2026-10-09', actual: 9_000, expected: 9_500 },
				{ day: '2026-10-10', actual: 21_000, expected: null },
			],
			extraSales: 11_500,
			discounts: 2_000,
		},
	},
	'customers/rfm': {
		asOf: '2026-11-30',
		segments: [
			{ key: 'best', customers: 12, sales: 200_000 },
			{ key: 'quiet', customers: 0, sales: 0 },
		],
	},
	'customers/cohorts': {
		cohorts: [
			{ month: '2026-09', customers: 40, retained: [30, 20] },
			{ month: '2026-10', customers: 25, retained: [null] },
		],
	},
	'customers/repeat-gap': {
		buckets: [
			{ key: '0_30', share: 40 },
			{ key: 'over_365', share: 5 },
		],
		medianDays: 45,
		repeatRate: 32,
	},
	'customers/abroad': {
		...frame,
		rows: [
			{ country: 'US', currency: 'USD', sales: 80_000, paypalFees: 3_000, markup: 4_000 },
			{ country: 'GB', currency: null, sales: 20_000, paypalFees: 800, markup: 1_000 },
		],
	},
	// The customer map is its own card on the Customers tab, not a widget.
	'customers/map': { ...frame, states: [], abroad: null, countries: [] },
	'money/unit-economics': {
		...frame,
		market: 'india',
		orders: 120,
		bill: 3_800,
		gst: 180,
		cost: 2_000,
		delivery: 90,
		courier: 120,
		courierFrom: 'parcels',
		fees: 70,
		packing: 40,
		markup: 0,
		left: 1_480,
	},
	'money/profit': {
		...frame,
		filtered: false,
		paid: 460_000,
		returns: 9_000,
		priceCuts: 2_000,
		undelivered: 3_000,
		gst: 22_000,
		cost: 240_000,
		delivery: 6_000,
		couriers: 14_000,
		fees: 8_000,
		packing: 4_800,
		running: 60_000,
		// 460,000 less every step above it, and the delivery paid for added
		profit: 103_200,
	},
	'money/costs': {
		...frame,
		groups: [
			{
				id: 'g1',
				name: 'Shop',
				value: 60_000,
				children: [
					{ id: 'c1', name: 'Rent', value: 40_000 },
					{ id: 'c2', name: 'Power', value: 20_000 },
				],
			},
		],
	},
	'orders/flow': { ...frame, links: [{ source: 'paid', target: 'delivered', value: 100 }] },
	'orders/delivery': {
		...frame,
		zones: [
			{ zone: 'kolkata', count: 40, stats: [1, 2, 2, 3, 5] },
			{ zone: 'abroad', count: 0, stats: null },
		],
	},
	'orders/returns-by-state': {
		...frame,
		country: 'IN',
		homeCountry: 'IN',
		countries: [{ country: 'IN', orders: 70 }],
		rows: [
			{ state: 'WB', label: 'West Bengal', orders: 60, pieces: 70, returned: 2, undelivered: 1 },
			{ state: 'MH', label: '', orders: 10, pieces: 11, returned: 0, undelivered: 0 },
		],
	},
	'demand/board': {
		...frame,
		items: [
			{
				productId: 'p1',
				title: { en: 'Red Banarasi' },
				score: 78,
				parts: { faster: 20, hearts: 15, searches: 18, alerts: 10, soldOut: 15 },
			},
		],
		searchesReady: true,
	},
	'demand/search-misses': { ...frame, daily: true, rows: [{ query: 'kantha stitch', count: 14 }] },
};

/** Breakdowns as each widget asks for them. */
const BREAKDOWN: Partial<Record<InsightWidget, InsightBreakdownResponse>> = {
	E3: breakdown('product', 'kind', [
		row('p1', { en: 'Red Banarasi' }, 90_000, { splitKey: 'k1', splitLabel: { en: 'Banarasi' } }),
		row('p2', '', 40_000, { splitKey: 'k2', splitLabel: '' }),
	]),
	E9: breakdown('state', null, [row('WB', 'West Bengal', 200_000), row('MH', '', 50_000), row('ZZ', 'Nowhere', 10)]),
	E10: breakdown(
		'weekday',
		'hour',
		[row('0', '0', 42, { splitKey: '10', splitLabel: '10' }), row('6', '6', 9, { splitKey: null })],
		'orders',
	),
	E11: breakdown(
		'month',
		'customerType',
		[row('2026-10', '2026-10', 30, { splitKey: 'new' }), row('2026-10', '2026-10', 20, { splitKey: 'returning' })],
		'orders',
	),
	E12: breakdown('payment', null, [row('upi', 'upi', 300_000), row('card', 'card', 160_000)]),
	E13: breakdown('colour', null, [
		row('red', { en: 'Red' }, 5_000, { swatch: '#c0392b' }),
		row('blue', { en: 'Blue' }, 9_000),
	]),
	E15: breakdown('month', 'kind', [
		row('2026-11', '2026-11', 90_000, { splitKey: 'k1', splitLabel: { en: 'Banarasi', bn: 'বেনারসি' } }),
		row('2026-11', '2026-11', 10_000),
	]),
	D23: breakdown(
		'state',
		null,
		[row('WB', 'West Bengal', 4_200, { compareValue: 3_900 }), row('MH', '', 3_000, { compareValue: 3_100 })],
		'aov',
	),
	D26: breakdown(
		'kind',
		'month',
		[
			row('k1', { en: 'Banarasi' }, 34, { splitKey: '2026-10' }),
			row('k1', { en: 'Banarasi' }, 36, { splitKey: '2026-11' }),
		],
		'marginPct',
	),
};

/* ------------------------------------------------------------------ helpers ---- */

const words: Words = (key) => key;
const tokens = readChartTokens(document);

function ctx(over: Partial<DrawContext> = {}): DrawContext {
	return {
		t: tokens,
		w: words,
		lang: 'en',
		narrow: false,
		size: [540, 320],
		compareName: 'Last year',
		local: {},
		drill: null,
		shape: 'donut',
		settings,
		...over,
	};
}

function pick(over: Partial<InsPick> = {}): InsPick {
	return { name: '', value: 0, dataIndex: 0, seriesIndex: 0, data: null, ...over };
}

function widget(id: InsightWidget): WidgetDef {
	return WIDGET_BY_ID.get(id) as WidgetDef;
}

/** The answer a widget reads by default. */
function sampleFor(id: InsightWidget): unknown {
	const def = widget(id);
	return BREAKDOWN[id] ?? (def.path ? SAMPLE[def.path] : null);
}

/** A copy of a widget's sample with some fields replaced. */
function variant<P extends InsightReadPath>(path: P, over: Partial<InsightReads[P]>): InsightReads[P] {
	return { ...SAMPLE[path], ...over };
}

type Loose<R> = (...args: unknown[]) => R;
const fn = <R>(value: unknown) => value as Loose<R>;

const params = (id: InsightWidget, c = ctx()) => fn<InsightParams>(widget(id).params)(c);
const blank = (id: InsightWidget, data: unknown = sampleFor(id), c = ctx()) =>
	fn<string | null>(widget(id).blank)(c, data);
const empty = (id: InsightWidget, data: unknown = sampleFor(id)) => fn<boolean>(widget(id).empty)(data);
const subtitle = (id: InsightWidget, data: unknown = sampleFor(id), c = ctx()) =>
	fn<string | null>(widget(id).subtitle)(c, data);
const option = (id: InsightWidget, data: unknown = sampleFor(id), c = ctx()) => fn<Option>(widget(id).option)(c, data);
const table = (id: InsightWidget, data: unknown = sampleFor(id), c = ctx()) =>
	fn<InsightTable>(widget(id).table)(c, data);
const target = (id: InsightWidget, p: InsPick, data: unknown = sampleFor(id), c = ctx()) =>
	fn<MarkTarget | null>(widget(id).target)(c, data, p);

/** Every table row is as wide as its columns. */
function expectSquare(result: InsightTable): void {
	for (const line of result.rows) expect(line).toHaveLength(result.columns.length);
}

/* -------------------------------------------------------------------- specs ---- */

describe('the widget registry', () => {
	it('defines every ready-made chart a board can hold, once, in the brief order', () => {
		expect(WIDGETS.map((item) => item.id)).toEqual([...INSIGHT_WIDGETS]);
		expect(WIDGET_BY_ID.size).toBe(INSIGHT_WIDGETS.length);
	});

	it('marks the cards the filters do not narrow, and the one they narrow in part', () => {
		const whole = WIDGETS.filter((item) => item.filtered === 'ins_whole_shop').map((item) => item.id);
		expect(whole.join(' ')).toBe(
			'E4 E6 E7 E8 D2 D3 D4 D5 D6 D10 D12 D16 D17 D18 D19 D20 D21 D22 D25 D27 D28 D29 D31 D32',
		);
		expect(WIDGETS.filter((item) => item.filtered && !whole.includes(item.id)).map((item) => item.id)).toEqual([
			'D11',
		]);
	});

	it('places every deep-dive and tab card on a defined widget', () => {
		const ids = [
			...DEEP_GROUPS.flatMap((group) => group.widgets),
			...Object.values(TAB_CARDS).flatMap((cards) => cards.map((card) => card.id)),
		];
		for (const id of ids) expect(WIDGET_BY_ID.has(id)).toBe(true);
		expect(DEEP_GROUPS.flatMap((group) => group.widgets)).toEqual(
			INSIGHT_WIDGETS.filter((id) => id.startsWith('D')),
		);
	});

	it('runs every definition with a realistic answer: params, blank, empty, subtitle, picture, table, target and the second picture', () => {
		for (const def of WIDGETS) {
			const data = sampleFor(def.id);
			const c = ctx({
				local: Object.fromEntries(
					(def.toggles ?? []).map((toggle) => [toggle.key, toggle.options[0] as string]),
				),
			});
			if (def.params) expect(typeof def.params(c)).toBe('object');
			if (def.blank) expect(fn<string | null>(def.blank)(c, data)).toBeNull();
			if (def.empty) expect(fn<boolean>(def.empty)(data)).toBe(false);
			// A card says something under its title, or nothing.
			if (def.subtitle) expect(['string', 'object']).toContain(typeof fn<string | null>(def.subtitle)(c, data));
			if (def.option) expect(fn<Option>(def.option)(c, data)).toEqual(expect.any(Object));
			const result = fn<InsightTable>(def.table)(c, data);
			expect(result.columns.length).toBeGreaterThan(0);
			expectSquare(result);
			if (def.target) fn<MarkTarget | null>(def.target)(c, data, pick());
			if (def.second)
				expect(fn<Option>(def.second.option)(c, SAMPLE[def.second.path])).toEqual(expect.any(Object));
		}
	});

	it('heads the stock column in pieces, or in metres for a fabric sold by the metre', () => {
		const def = WIDGETS.find((one) => one.id === 'D16');
		const sample = sampleFor('D16') as { variant: object };
		const heads = (soldBy: string) =>
			fn<InsightTable>(def?.table)(ctx(), { ...sample, variant: { ...sample.variant, soldBy } }).columns.map(
				(column) => column.label,
			);
		expect(heads('piece')[1]).toContain('ins_pieces_in_stock');
		expect(heads('metre')[1]).toContain('ins_metres_in_stock');
	});

	it('marks a widget empty when its answer holds nothing for these dates', () => {
		const none: Partial<Record<InsightWidget, unknown>> = {
			E2: variant('series', { points: [] }),
			E3: breakdown('product', 'kind', []),
			E4: variant('products/rising', { items: [] }),
			E5: breakdown('kind', null, []),
			E7: variant('stock/stock-outs', { items: [] }),
			E8: variant('stock/ageing', { rows: [] }),
			E9: breakdown('state', null, []),
			E10: breakdown('weekday', 'hour', []),
			E11: breakdown('month', 'customerType', []),
			E12: breakdown('payment', null, []),
			E13: breakdown('colour', null, []),
			E15: breakdown('month', 'kind', []),
			D1: variant('sales/bridge', { previous: 0, current: 0 }),
			D2: variant('sales/calendar', { days: [] }),
			D3: variant('sales/season-wheel', { years: [] }),
			D4: variant('sales/festival-lift', { rows: [] }),
			D7: variant('products/abc', { items: [] }),
			D8: variant('products/abc', { items: [] }),
			D9: variant('products/portfolio', {
				rows: [
					{ kindId: 'k1', label: 'A', growth: null, marginPct: 30, sales: 1 },
					{ kindId: 'k2', label: 'B', growth: 10, marginPct: null, sales: 1 },
				],
			}),
			D10: variant('stock/sell-through', {
				rows: [
					{ kindId: 'k1', label: 'A', previous: null, current: 4 },
					{ kindId: 'k2', label: 'B', previous: 4, current: null },
				],
			}),
			D11: variant('stock/gmroi', { rows: [{ kindId: 'k1', label: 'A', value: null }] }),
			D12: variant('stock/fabric-colour', { cells: [] }),
			D13: variant('products/order-values', { kinds: [] }),
			D14: variant('products/basket', { links: [] }),
			D15: variant('products/return-reasons', { rows: [] }),
			D17: variant('stock/cover', { rows: [{ kindId: 'k1', label: 'A', value: null }] }),
			D18: variant('stock/suppliers', {
				rows: [
					{
						supplierId: 's1',
						name: 'A',
						leadDays: null,
						sellThrough: 4,
						spent: null,
						fillRate: null,
						returnedPieces: 0,
					},
					{
						supplierId: 's2',
						name: 'B',
						leadDays: 4,
						sellThrough: null,
						spent: null,
						fillRate: null,
						returnedPieces: 0,
					},
				],
			}),
			D19: variant('stock/missed', { rows: [{ kindId: 'k1', label: 'A', value: null }] }),
			D20: variant('customers/rfm', { segments: [{ key: 'best', customers: 0, sales: 0 }] }),
			D21: variant('customers/cohorts', { cohorts: [] }),
			D22: variant('customers/repeat-gap', { buckets: [{ key: '0_30', share: 0 }] }),
			D23: breakdown(
				'state',
				null,
				[
					row('null', 'Unknown', 10, { compareValue: 900 }),
					row('WB', 'West Bengal', 10, { compareValue: null }),
					row('MH', 'Maharashtra', 10, { compareValue: 0 }),
				],
				'aov',
			),
			D24: variant('customers/abroad', { rows: [] }),
			D26: breakdown('kind', 'month', [], 'marginPct'),
			D27: variant('money/costs', { groups: [] }),
			D28: variant('orders/flow', { links: [] }),
			D29: variant('orders/delivery', { zones: [{ zone: 'abroad', count: 0, stats: null }] }),
			D30: variant('orders/returns-by-state', { rows: [] }),
			D31: variant('demand/board', { items: [] }),
			D32: variant('demand/search-misses', { rows: [] }),
		};
		const checked = WIDGETS.filter((def) => def.empty).map((def) => def.id);
		expect(Object.keys(none).sort()).toEqual([...checked].sort());
		for (const [id, data] of Object.entries(none)) expect(empty(id as InsightWidget, data)).toBe(true);
	});

	it('counts a sales bridge with only one side as something to draw', () => {
		expect(empty('D1', variant('sales/bridge', { previous: 100, current: 0 }))).toBe(false);
		expect(empty('D1', variant('sales/bridge', { previous: 0, current: 100 }))).toBe(false);
	});
});

describe('Layer 1 · Everyday', () => {
	it('E1 tiles: this period and the compare column, or no compare', () => {
		expect(table('E1')).toEqual({
			columns: [
				{ label: 'ins_figure', kind: 'text' },
				{ label: 'ins_series_this_period', kind: 'number' },
				{ label: 'ins_compare_column', kind: 'number' },
			],
			rows: [
				['ins_tile_sales', 460_000, 400_000],
				['ins_tile_orders', 120, 120],
				['ins_tile_aov', 3_833, 3_333],
				['ins_tile_pieces', 150, 150],
				['ins_tile_newCustomers', 40, 40],
				['ins_tile_returns', 3, 3],
			],
		});
		expect(table('E1', variant('overview', { compareTotals: null })).rows.map((line) => line[2])).toEqual([
			null,
			null,
			null,
			null,
			null,
			null,
		]);
	});

	it('E2 sales over time: the granularity switch, and a compare column that may run short', () => {
		expect(params('E2', ctx({ local: { granularity: 'auto' } }))).toEqual({ measure: 'sales', granularity: null });
		expect(params('E2', ctx({ local: { granularity: 'week' } }))).toEqual({
			measure: 'sales',
			granularity: 'week',
		});
		expect(table('E2').rows).toEqual([
			['1 ins_month_11', 12_000, 10_000],
			['2 ins_month_11', 15_000, null],
		]);
	});

	it('E3 best sellers: money or pieces, split by kind, and a click on a saree', () => {
		expect(params('E3', ctx({ local: { unit: 'money' } }))).toEqual({
			dim: 'product',
			split: 'kind',
			measure: 'sales',
			top: 10,
		});
		expect(params('E3', ctx({ local: { unit: 'pieces' } }))).toEqual({
			dim: 'product',
			split: 'kind',
			measure: 'pieces',
			top: 10,
		});
		expect(option('E3', undefined, ctx({ local: { unit: 'pieces' }, narrow: true }))).toEqual(expect.any(Object));
		const money = table('E3', undefined, ctx({ local: { unit: 'money' } }));
		expect(money.columns).toEqual([
			{ label: 'ins_dim_product', kind: 'text' },
			{ label: 'ins_dim_kind', kind: 'text' },
			{ label: 'ins_sales', kind: 'money' },
		]);
		expect(money.rows).toEqual([
			['Red Banarasi', 'Banarasi', 90_000],
			['p2', 'k2', 40_000],
		]);
		expect(table('E3', undefined, ctx({ local: { unit: 'pieces' } })).columns[2]).toEqual({
			label: 'ins_pieces',
			kind: 'number',
		});
		expect(target('E3', pick({ name: 'p1' }))).toEqual({ key: 'product', value: 'p1', name: 'Red Banarasi' });
		expect(target('E3', pick({ name: 'p404' }))).toBeNull();
	});

	it('E3 as Share %: the same ten sarees as per cent of the whole, with a table that follows', () => {
		const share = ctx({ local: { unit: 'share' } });
		expect(params('E3', share)).toMatchObject({ measure: 'sales', top: 10 });
		const bars = option('E3', undefined, share) as { series: Array<{ data: Array<{ value: number }> }> };
		expect(bars.series[0]?.data.map((item) => Math.round(item.value))).toEqual([31, 69]);
		const shown = table('E3', undefined, share);
		expect(shown.columns[2]).toEqual({ label: 'ins_share_of_sales', kind: 'percent' });
		expect(shown.rows.map((line) => Math.round(line[2] as number))).toEqual([69, 31]);
		// A whole of nothing has no shares.
		const nothing = { ...(sampleFor('E3') as InsightBreakdownResponse), total: 0 };
		expect(table('E3', nothing, share).rows.map((line) => line[2])).toEqual([0, 0]);
		const flat = option('E3', nothing, share) as { series: Array<{ data: Array<{ value: number }> }> };
		expect(flat.series[0]?.data.map((item) => item.value)).toEqual([0, 0]);
		expect(widget('E3').toggles?.[0]?.options).toEqual(['money', 'pieces', 'share']);
		expect(widget('E3').race).toBe(true);
	});

	it('E4 rising: a click on a line picks its saree', () => {
		expect(table('E4').rows).toEqual([['Red Banarasi', 4, 9, 125]]);
		expect(target('E4', pick({ seriesIndex: 0 }))).toEqual({ key: 'product', value: 'p1', name: 'Red Banarasi' });
		expect(target('E4', pick({ seriesIndex: 3 }))).toBeNull();
	});

	it('E5 kinds: the whole shop, or one kind split into its types', () => {
		const drill = { key: 'k1', name: 'Banarasi', colour: '#2a78d6' };
		expect(params('E5')).toEqual({ dim: 'kind', measure: 'sales', top: 12 });
		expect(params('E5', ctx({ drill }))).toEqual({ dim: 'category', kind: 'k1', measure: 'sales', top: 12 });
		expect(option('E5', undefined, ctx({ drill, shape: 'bar' }))).toEqual(expect.any(Object));
		expect(option('E5', undefined, ctx({ shape: 'treemap' }))).toEqual(expect.any(Object));
		expect(table('E5')).toEqual({
			columns: [
				{ label: 'ins_dim_kind', kind: 'text' },
				{ label: 'ins_sales', kind: 'money' },
			],
			rows: [
				['Banarasi', 90_000],
				['k2', 40_000],
			],
		});
		expect(table('E5', undefined, ctx({ drill })).columns[0]?.label).toBe('ins_dim_category');
		expect(target('E5', pick({ dataIndex: 0 }), undefined, ctx({ lang: 'bn' }))).toEqual({
			key: 'kind',
			value: 'k1',
			name: 'বেনারসি',
		});
		expect(target('E5', pick({ dataIndex: 1 }), undefined, ctx({ drill }))).toEqual({
			key: 'category',
			value: 'k2',
			name: 'k2',
		});
		expect(target('E5', pick({ dataIndex: 7 }))).toBeNull();
	});

	it('E5 as rings: the types of every kind on one answer, and a click on a ring', () => {
		const rings = ctx({ shape: 'sunburst' });
		expect(widget('E5').shapes).toContain('sunburst');
		expect(params('E5', rings)).toEqual({ dim: 'category', split: 'kind', measure: 'sales', top: 60 });
		expect(params('E5', ctx({ shape: 'sunburst', drill: { key: 'k1', name: 'B', colour: null } }))).toMatchObject({
			dim: 'category',
			kind: 'k1',
		});
		const types = breakdown('category', 'kind', [
			row('c1', { en: 'Katan' }, 60_000, { splitKey: 'k1', splitLabel: { en: 'Banarasi' } }),
			row('c2', { en: 'Tanchoi' }, 30_000, { splitKey: 'k1', splitLabel: { en: 'Banarasi' } }),
			row('c3', '', 40_000, { splitKey: 'k2', splitLabel: '' }),
		]);
		const tree = (option('E5', types, rings) as { series: Array<{ type: string; data: unknown[] }> }).series[0];
		expect(tree?.type).toBe('sunburst');
		expect(tree?.data).toHaveLength(2);
		expect(table('E5', types, rings).columns.map((column) => column.label)).toEqual([
			'ins_dim_category',
			'ins_dim_kind',
			'ins_sales',
		]);
		expect(target('E5', pick({ name: 'Banarasi' }), types, rings)).toEqual({
			key: 'kind',
			value: 'k1',
			name: 'Banarasi',
		});
		expect(target('E5', pick({ name: 'Tanchoi' }), types, rings)).toEqual({
			key: 'category',
			value: 'c2',
			name: 'Tanchoi',
		});
		expect(target('E5', pick({ name: 'c3' }), types, rings)).toEqual({ key: 'category', value: 'c3', name: 'c3' });
		expect(target('E5', pick({ name: 'Nothing' }), types, rings)).toBeNull();
		// While the types load, the kinds stay as they were; when kinds are asked for but the types arrive, they add up.
		const flat = option('E5', undefined, rings) as { series: Array<{ type: string }> };
		expect(flat.series[0]?.type).toBe('pie');
		const sums = option('E5', types, ctx({ shape: 'treemap' })) as {
			series: Array<{ data: Array<{ name: string; value: number }> }>;
		};
		expect(sums.series[0]?.data).toEqual([
			expect.objectContaining({ name: 'Banarasi', value: 90_000 }),
			expect.objectContaining({ name: 'k2', value: 40_000 }),
		]);
		const loose = breakdown('category', 'kind', [
			row('c4', { en: 'Loose' }, 100, { splitKey: null, splitLabel: null }),
		]);
		expect(
			(option('E5', loose, ctx({ shape: 'treemap' })) as { series: Array<{ data: Array<{ name: string }> }> })
				.series[0]?.data[0]?.name,
		).toBe('');
		const merged = breakdown('category', 'kind', [
			row('c4', 'A', 100, { splitKey: null }),
			row('c5', 'B', 50, { splitKey: null }),
		]);
		expect(
			(option('E5', merged, ctx({ shape: 'treemap' })) as { series: Array<{ data: Array<{ value: number }> }> })
				.series[0]?.data[0]?.value,
		).toBe(150);
		expect(target('E5', pick({ dataIndex: 1 }), types, ctx({ shape: 'donut' }))).toEqual({
			key: 'kind',
			value: 'k2',
			name: 'k2',
		});
	});

	it('E6 running out: the supplier, or a blank when there is none', () => {
		expect(table('E6').rows).toEqual([
			['Red Banarasi', 2, 3, 5, 10, 12, 'ins_pieces', 'Kolkata Looms'],
			['Blue Jamdani', 9, 2, null, 7, 6, 'ins_metres', ''],
		]);
	});

	it('E7 sold out often: how often and for how many days', () => {
		expect(table('E7').rows).toEqual([['Red Banarasi', 2, 4, 18_000]]);
	});

	it('E8 not selling: rupees at cost or pieces, and a click on a kind', () => {
		expect(
			table('E8')
				.columns.slice(1)
				.map((column) => column.kind),
		).toEqual(['money', 'money', 'money', 'money']);
		const pieces = table('E8', variant('stock/ageing', { basis: 'pieces' }));
		expect(pieces.columns.slice(1).map((column) => column.kind)).toEqual(['number', 'number', 'number', 'number']);
		expect(pieces.rows).toEqual([['Banarasi', 10_000, 5_000, 2_000, 1_000]]);
		expect(subtitle('E8')).toBeNull();
		expect(subtitle('E8', variant('stock/ageing', { basis: 'pieces', metres: true }))).toBe('ins_fabric_in_metres');
		expect(target('E8', pick({ dataIndex: 0 }))).toEqual({ key: 'kind', value: 'k1', name: 'Banarasi' });
		expect(target('E8', pick({ dataIndex: 2 }))).toBeNull();
	});

	it('E9 India and abroad: the tile map, a click on a State, and the countries beside it', () => {
		expect(params('E9')).toEqual({ dim: 'state', measure: 'sales', top: 60 });
		expect(table('E9').rows).toEqual([
			['West Bengal', 200_000],
			['MH', 50_000],
			['Nowhere', 10],
		]);
		expect(target('E9', pick({ data: { name: 'WB' } }))).toEqual({
			key: 'state',
			value: 'WB',
			name: 'West Bengal',
		});
		expect(target('E9', pick({ data: { name: 'MH' } }))).toEqual({ key: 'state', value: 'MH', name: 'MH' });
		expect(target('E9', pick({ data: { name: 'GA' } }))).toBeNull();
		expect(target('E9', pick({ data: null }))).toBeNull();
		const second = widget('E9').second;
		expect(second?.path).toBe('customers/abroad');
		expect(second?.params).toBeUndefined();
	});

	it('E10 busy days and hours: weekday and hour names', () => {
		expect(params('E10')).toEqual({ dim: 'weekday', split: 'hour', measure: 'orders', top: 60 });
		const result = table('E10');
		expect(result.columns.map((column) => column.label)).toEqual(['ins_dim_weekday', 'ins_dim_hour', 'ins_orders']);
		expect(result.rows).toEqual([
			['ins_weekday_0', '10:00', 42],
			['ins_weekday_6', 'null:00', 9],
		]);
	});

	it('E11 new and returning: month and customer type', () => {
		expect(params('E11')).toEqual({ dim: 'month', split: 'customerType', measure: 'orders', top: 60 });
		expect(table('E11').rows).toEqual([
			['ins_month_10 26', 'ins_customer_new', 30],
			['ins_month_10 26', 'ins_customer_returning', 20],
		]);
	});

	it('E12 how people pay: gateway names, and a click on a slice', () => {
		const named: Words = (key) => (key === 'ins_payment_upi' ? 'UPI' : key);
		expect(params('E12')).toEqual({ dim: 'payment', measure: 'sales', top: 12 });
		expect(table('E12', undefined, ctx({ w: named })).rows).toEqual([
			['UPI', 300_000],
			['card', 160_000],
		]);
		expect(target('E12', pick({ data: { key: 'upi' } }), undefined, ctx({ w: named }))).toEqual({
			key: 'payment',
			value: 'upi',
			name: 'UPI',
		});
		expect(target('E12', pick({ data: { key: 'cod' } }))).toEqual({ key: 'payment', value: 'cod', name: 'cod' });
		expect(target('E12', pick({ data: {} }))).toBeNull();
		expect(target('E12', pick({ data: null }))).toBeNull();
	});

	it('E13 colours: waits for the colour setting, and a click picks a bar in drawn order', () => {
		expect(params('E13')).toEqual({ dim: 'colour', measure: 'sales', top: 10 });
		expect(blank('E13', undefined, ctx({ settings: null }))).toBe('ins_needs_colour_setting');
		expect(
			blank(
				'E13',
				undefined,
				ctx({ settings: { ...settings, attributeRoles: { ...settings.attributeRoles, colour: null } } }),
			),
		).toBe('ins_needs_colour_setting');
		expect(blank('E13')).toBeNull();
		expect(table('E13').rows).toEqual([
			['Red', 5_000],
			['Blue', 9_000],
		]);
		expect(target('E13', pick({ dataIndex: 0 }))).toEqual({ key: 'colour', value: 'red', name: 'Red' });
		expect(target('E13', pick({ dataIndex: 1 }))).toEqual({ key: 'colour', value: 'blue', name: 'Blue' });
		expect(target('E13', pick({ dataIndex: 2 }))).toBeNull();
	});

	it('E14 profit: last month, step by step', () => {
		expect(params('E14')).toEqual({ preset: 'last_month' });
		// Only a filtered answer says what it leaves out.
		expect(widget('E14').subtitle?.(ctx(), SAMPLE['money/profit'] as never)).toBeNull();
		expect(widget('E14').subtitle?.(ctx(), { ...SAMPLE['money/profit'], filtered: true } as never)).toBe(
			'ins_e14_filtered',
		);
		expect(table('E14', undefined, ctx({ w: (key) => `${key}\nline` })).rows[0]).toEqual([
			'ins_step_paid line',
			460_000,
		]);
		const rows = table('E14').rows;
		expect(rows).toHaveLength(12);
		// Money given back for a lower price and for parcels that never arrived: steps of their own, after the returns.
		expect(rows.slice(1, 4)).toEqual([
			['ins_step_returns', -9_000],
			['ins_step_price_cuts', -2_000],
			['ins_step_undelivered', -3_000],
		]);
		expect(rows.at(-1)).toEqual(['ins_step_profit', 103_200]);
		// The steps add up to the profit.
		expect(rows.slice(0, -1).reduce((sum, [, value]) => sum + Number(value), 0)).toBe(103_200);
	});

	it('E15 kinds, month by month: the months split by kind, in rupees, pieces or each kind’s share of its month', () => {
		expect(params('E15', ctx({ local: { unit: 'money' } }))).toEqual({
			dim: 'month',
			split: 'kind',
			measure: 'sales',
			top: 60,
		});
		expect(params('E15', ctx({ local: { unit: 'pieces' } }))).toMatchObject({ measure: 'pieces' });
		expect(params('E15', ctx({ local: { unit: 'share' } }))).toMatchObject({ measure: 'sales' });
		expect(widget('E15').toggles?.[0]).toEqual({ key: 'unit', options: ['money', 'pieces', 'share'] });
		expect(TAB_CARDS.sales.map((card) => card.id).slice(0, 2)).toEqual(['E2', 'E15']);
		const money = table('E15', undefined, ctx({ local: { unit: 'money' }, w: (key) => `[${key}]` }));
		expect(money.columns).toEqual([
			{ label: '[ins_dim_month]', kind: 'text' },
			{ label: 'Banarasi', kind: 'money' },
			{ label: '[ins_other_kinds]', kind: 'money' },
		]);
		expect(money.rows).toEqual([['[ins_month_11] 26', 90_000, 10_000]]);
		// While a pieces answer is on show, it is counted as pieces whatever was asked last.
		const pieces = { ...(sampleFor('E15') as InsightBreakdownResponse), measure: 'pieces' as const };
		expect(table('E15', pieces, ctx({ local: { unit: 'money' } })).columns[1]?.kind).toBe('number');
		const share = table('E15', pieces, ctx({ local: { unit: 'share' } }));
		expect(share.columns[1]?.kind).toBe('percent');
		expect(share.rows).toEqual([['ins_month_11 26', 90, 10]]);
		const drawn = option('E15', undefined, ctx({ local: { unit: 'share' } })) as {
			series: Array<{ data: number[] }>;
		};
		expect(drawn.series[0]?.data).toEqual([90]);
	});

	it('E15: a band of one month stands for its kind and that month’s dates; Other and empty places for nothing', () => {
		expect(target('E15', pick({ seriesIndex: 0, dataIndex: 0 }), undefined, ctx({ lang: 'bn' }))).toEqual({
			key: 'kind',
			value: 'k1',
			name: 'বেনারসি',
			range: { from: '2026-11-01', to: '2026-11-30' },
		});
		expect(target('E15', pick({ seriesIndex: 1, dataIndex: 0 }))).toBeNull();
		expect(target('E15', pick({ seriesIndex: 5, dataIndex: 0 }))).toBeNull();
		expect(target('E15', pick({ seriesIndex: 0, dataIndex: 3 }))).toBeNull();
	});
});

describe('Layer 2 · Deep dive', () => {
	it('D1 sales bridge and D2 calendar', () => {
		expect(table('D1').rows).toHaveLength(5);
		expect(table('D1').rows[0]).toEqual(['ins_d1_last_year', 400_000]);
		expect(table('D2').rows).toEqual([['1 ins_month_11', 12_000]]);
	});

	it('D3 season wheel: April first, each financial year a column, months not yet run blank', () => {
		const result = table('D3');
		expect(result.columns.map((column) => column.label)).toEqual(['ins_dim_month', '2025–26', '2026–27']);
		expect(result.rows).toHaveLength(12);
		expect(result.rows[0]).toEqual(['ins_month_4', 10, 15]);
		expect(result.rows[11]).toEqual(['ins_month_3', 120, null]);
		expect(table('D3', { startMonth: 4, years: [{ fy: 2026, months: [1] }] }).rows[1]).toEqual([
			'ins_month_5',
			null,
		]);
		// The company's own first month, sent with the rings (owner lock, 12 Dec 2026).
		expect(table('D3', { ...(sampleFor('D3') as object), startMonth: 7 }).rows[0]?.[0]).toBe('ins_month_7');
	});

	it('D4 festival lift waits for seasons', () => {
		expect(blank('D4', variant('sales/festival-lift', { needsSetting: true }))).toBe('ins_needs_seasons');
		expect(blank('D4')).toBeNull();
		expect(table('D4').rows).toEqual([['Durga Puja', 180, null]]);
	});

	it('D5 forecast waits for a year of history', () => {
		expect(blank('D5', variant('sales/forecast', { enough: false }))).toBe('ins_d5_not_yet');
		expect(blank('D5')).toBeNull();
		expect(table('D5').rows[1]).toEqual(['30 ins_month_11', null, 95_000, 80_000, 110_000]);
	});

	it('D6 sale payoff: the picked event, and a blank without one', () => {
		expect(params('D6', ctx({ local: { event: 'e1' } }))).toEqual({ event: 'e1' });
		expect(params('D6', ctx({ local: { event: '' } }))).toEqual({ event: null });
		expect(params('D6')).toEqual({ event: null });
		expect(blank('D6')).toBeNull();
		expect(blank('D6', variant('sales/events', { selected: null }))).toBe('ins_d6_no_event');
		const gone = variant('sales/events', { events: [] });
		expect(blank('D6', gone)).toBe('ins_d6_no_event');
		expect(table('D6').rows).toEqual([
			['9 ins_month_10', 9_000, 9_500],
			['10 ins_month_10', 21_000, null],
		]);
		expect(table('D6', variant('sales/events', { selected: null })).rows).toEqual([]);
	});

	it('D7 ABC and D8 ABC·XYZ: groups, and a click on a saree', () => {
		expect(table('D7').rows[1]).toEqual(['Blue Jamdani', 60_000, 40, 100, 'B·Z']);
		expect(target('D7', pick({ dataIndex: 1 }))).toEqual({ key: 'product', value: 'p2', name: 'Blue Jamdani' });
		expect(target('D7', pick({ dataIndex: 5 }))).toBeNull();
		expect(table('D8').rows).toEqual([
			['A·X', 1],
			['B·Z', 1],
		]);
	});

	it('D9 portfolio, D17 cover and D19 missed sales: a click on a kind', () => {
		for (const id of ['D9', 'D17', 'D19'] as const) {
			expect(target(id, pick({ name: 'Banarasi', data: { kindId: 'k1' } }))).toEqual({
				key: 'kind',
				value: 'k1',
				name: 'Banarasi',
			});
			expect(target(id, pick({ data: { value: 3 } }))).toBeNull();
			expect(target(id, pick({ data: null }))).toBeNull();
		}
		expect(table('D9').rows).toEqual([['Banarasi', 12, 34, 90_000]]);
		expect(table('D17').rows).toEqual([
			['Banarasi', 6],
			['Tant', null],
		]);
		expect(table('D19').rows).toEqual([['Banarasi', 18_000]]);
	});

	it('D10 sell-through and D11 return on stock', () => {
		expect(table('D10').rows).toEqual([['Banarasi', 40, 55]]);
		expect(table('D11').rows).toEqual([
			['Banarasi', 123],
			['Tant', null],
		]);
	});

	it('D12 fabric and colour: waits for the setting, and names fall back to the codes', () => {
		expect(blank('D12', variant('stock/fabric-colour', { needsSetting: true }))).toBe(
			'ins_needs_fabric_colour_setting',
		);
		expect(blank('D12')).toBeNull();
		expect(table('D12').rows).toEqual([
			['Silk', 'Red', 30, 12],
			['cotton', 'blue', 10, 4],
		]);
	});

	it('D13 order values, D14 bought together and D15 return reasons', () => {
		expect(table('D13').rows).toEqual([['Banarasi', 3, 4_500]]);
		expect(table('D14').rows).toEqual([
			['Banarasi', 'Tant', 14, 26, 1.8],
			['Banarasi', 'k9', 3, 10, 1.1],
		]);
		expect(table('D15').rows).toEqual([['ins_reason_size', 3, 60]]);
	});

	it('D16 reorder: one saree followed, or nothing to follow', () => {
		expect(params('D16', ctx({ local: { variant: 'v1' } }))).toEqual({ variant: 'v1' });
		expect(params('D16')).toEqual({ variant: null });
		expect(blank('D16')).toBeNull();
		expect(blank('D16', variant('stock/reorder', { variant: null }))).toBe('ins_d16_nothing');
		expect(subtitle('D16')).toBe('Red Banarasi');
		expect(subtitle('D16', variant('stock/reorder', { variant: null }))).toBeNull();
		expect(table('D16').rows).toEqual([
			['28 ins_month_11', 8],
			['29 ins_month_11', 6],
			['30 ins_month_11', null],
		]);
	});

	it('D18 suppliers: a click on a supplier', () => {
		expect(table('D18').rows).toEqual([['Kolkata Looms', 9, 62, 120_000, 95, 2]]);
		expect(target('D18', pick({ name: 'Kolkata Looms', data: { supplierId: 's1' } }))).toEqual({
			key: 'supplier',
			value: 's1',
			name: 'Kolkata Looms',
		});
		expect(target('D18', pick({ data: { name: 'x' } }))).toBeNull();
		expect(target('D18', pick({ data: null }))).toBeNull();
	});

	it('D20 customer groups, D21 cohorts and D22 repeat gap', () => {
		expect(table('D20').rows).toEqual([
			['ins_seg_best', 12, 200_000],
			['ins_seg_quiet', 0, 0],
		]);
		const cohorts = table('D21');
		expect(cohorts.columns.map((column) => column.label)).toEqual([
			'ins_first_bought',
			'ins_customers',
			'+1',
			'+2',
		]);
		expect(cohorts.rows).toEqual([
			['ins_month_9 26', 40, 30, 20],
			['ins_month_10 26', 25, null, null],
		]);
		expect(table('D21', { cohorts: [] }).columns).toHaveLength(2);
		expect(table('D22').rows).toEqual([
			['0–30', 40],
			['ins_one_year_plus', 5],
		]);
	});

	it('D23 average bill by State: last year against now', () => {
		expect(params('D23')).toEqual({
			dim: 'state',
			measure: 'aov',
			withCompare: true,
			compare: 'last_year',
			top: 10,
		});
		expect(table('D23').rows).toEqual([
			['West Bengal', 3_900, 4_200],
			['MH', 3_100, 3_000],
		]);
	});

	it('D24 abroad: currency or a blank, and a click on a country', () => {
		const result = table('D24');
		expect(result.rows[0]?.[1]).toBe('USD');
		expect(result.rows[1]?.[1]).toBe('');
		expect(result.rows[1]?.slice(2)).toEqual([20_000, 800, 1_000]);
		expect(target('D24', pick({ dataIndex: 0 }))).toEqual({
			key: 'country',
			value: 'US',
			name: result.rows[0]?.[0],
		});
		expect(target('D24', pick({ dataIndex: 4 }))).toBeNull();
	});

	it('D25 per order, D26 margin by month and D27 costs', () => {
		expect(params('D25', ctx({ local: { market: 'abroad' } }))).toEqual({ market: 'abroad' });
		expect(table('D25').rows.length).toBeGreaterThan(0);
		// It says so when the courier cost is not this market's own bills.
		const unit = SAMPLE['money/unit-economics'];
		expect(widget('D25').subtitle?.(ctx(), unit as never)).toBeNull();
		expect(widget('D25').subtitle?.(ctx(), { ...unit, courierFrom: 'average' } as never)).toBe(
			'ins_d25_courier_average',
		);
		expect(params('D26')).toEqual({ dim: 'kind', split: 'month', measure: 'marginPct', top: 8 });
		expect(table('D26')).toEqual({
			columns: [
				{ label: 'ins_dim_kind', kind: 'text' },
				{ label: 'ins_dim_month', kind: 'text' },
				{ label: 'ins_margin', kind: 'percent' },
			],
			rows: [
				['Banarasi', 'ins_month_10 26', 34],
				['Banarasi', 'ins_month_11 26', 36],
			],
		});
		expect(table('D27').rows).toEqual([
			['Shop', 'Rent', 40_000],
			['Shop', 'Power', 20_000],
		]);
	});

	it('D28 order flow, D29 delivery days and D30 returns by State', () => {
		expect(table('D28').rows).toEqual([['ins_flow_paid', 'ins_flow_delivered', 100]]);
		expect(table('D29').rows).toEqual([
			['ins_zone_kolkata', 40, 1, 2, 5],
			['ins_zone_abroad', 0, null, null, null],
		]);
		expect(table('D30').rows).toEqual([
			['West Bengal', 60, 70, 2, 1],
			['MH', 10, 11, 0, 0],
		]);
		// The card's Country list asks for its pick; without one the filter bar's country, or the company's own, stands.
		expect(params('D30')).toEqual({});
		expect(params('D30', ctx({ local: { country: 'GB' } }))).toEqual({ country: 'GB' });
		// Sales with no return and no parcel back: words instead of empty bars (ins-d30).
		const quiet = { state: 'WB', label: 'West Bengal', orders: 4, pieces: 5, returned: 0, undelivered: 0 };
		expect(blank('D30', { rows: [quiet] })).toBe('ins_d30_none');
		expect(blank('D30', { rows: [quiet, { ...quiet, state: 'MH', undelivered: 1 }] })).toBeNull();
		expect(blank('D30', { rows: [quiet, { ...quiet, state: 'MH', returned: 2 }] })).toBeNull();
		expect(blank('D30', { rows: [] })).toBeNull();
	});

	it('D31 demand: parts of the score, and a click on a saree', () => {
		expect(table('D31').rows).toEqual([['Red Banarasi', 78, 20, 15, 18, 10, 15]]);
		expect(target('D31', pick({ dataIndex: 0 }))).toEqual({ key: 'product', value: 'p1', name: 'Red Banarasi' });
		expect(target('D31', pick({ dataIndex: 1 }))).toBeNull();
	});

	it('D32 searches that found nothing, and D33 the visitor funnel without an answer to read', () => {
		expect(table('D32').rows).toEqual([['kantha stitch', 14]]);
		expect(widget('D33').path).toBeNull();
		expect(option('D33', null)).toEqual(expect.any(Object));
		expect(table('D33', null).rows).toEqual([
			['ins_d33_step_1'],
			['ins_d33_step_2'],
			['ins_d33_step_3'],
			['ins_d33_step_4'],
			['ins_d33_step_5'],
		]);
	});
});

describe('widgetAllowed', () => {
	const access = (cost: boolean, accounts: boolean) => ({ cost, accounts });

	it('needs the stock-cost permission for cost figures', () => {
		expect(widgetAllowed(widget('D9'), access(true, false))).toBe(true);
		expect(widgetAllowed(widget('D9'), access(false, true))).toBe(false);
	});

	it('needs the Accounts permission for Accounts figures', () => {
		expect(widgetAllowed(widget('D27'), access(false, true))).toBe(true);
		expect(widgetAllowed(widget('D27'), access(true, false))).toBe(false);
	});

	it('needs both for figures that read both', () => {
		expect(widgetAllowed(widget('E14'), access(true, true))).toBe(true);
		expect(widgetAllowed(widget('E14'), access(true, false))).toBe(false);
		expect(widgetAllowed(widget('E14'), access(false, true))).toBe(false);
	});

	it('lets everyone see the rest', () => {
		expect(widgetAllowed(widget('E2'), access(false, false))).toBe(true);
	});
});
