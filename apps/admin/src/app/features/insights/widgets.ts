import {
	countryName,
	dayLabel,
	fyName,
	known,
	monthLabel,
	nameIn,
	type Option,
	timeLabel,
	type Words,
} from './charts/base';
import {
	abroadCountries,
	abcXyz,
	basket,
	billByState,
	bridgeSteps,
	calendar,
	cohorts,
	costs,
	courierWords,
	cover,
	delivery,
	demand,
	eventPayoff,
	fabricColour,
	festivalLift,
	flow,
	forecast,
	gmroiLollipop,
	kindBars,
	marginHeat,
	orderDots,
	pareto,
	portfolio,
	reorder,
	repeatGap,
	returnReasons,
	returnsByState,
	searchMisses,
	segments,
	seasonWheel,
	sellThroughBells,
	suppliers,
	unitSteps,
	visitorFunnel,
} from './charts/deep';
import {
	abroadBars,
	ageing,
	bestSellers,
	busyHours,
	colours,
	kindsByMonth,
	type KindShape,
	kindRings,
	kindsShape,
	monthKindFigures,
	monthKindName,
	monthKinds,
	type MonthKindsUnit,
	monthWithin,
	newReturning,
	payments,
	profitSteps,
	rising,
	salesOverTime,
	stockOuts,
	tileMap,
	waterfall,
} from './charts/everyday';

import type { ChartTokens } from '@core/insights/chart-tokens';
import type { InsightFilterKey } from '@core/insights/insights-state';
import type { InsightParams, InsightReadPath, InsightReads } from '@core/insights/insights.gateway';
import type {
	InsightAccessResponse,
	InsightBreakdownResponse,
	InsightBreakdownRow,
	InsightWidget,
} from '@saha-textile/contracts';
import type { InsPick } from '@shared/ui/ins-chart/ins-chart';

/**
 * Every ready-made Insights picture (brief Layers 1 and 2) as one definition: which API answer it
 * reads, its own switches, its picture, its table view (X11) and what a click or right-click on a
 * mark refers to. Tabs, the Deep dive and boards all draw from this list, so a chart is the same
 * wherever it appears.
 */

export interface DrawContext {
	t: ChartTokens;
	w: Words;
	lang: string;
	/** A phone-width card: shorter names, fewer labels. */
	narrow: boolean;
	/** The chart frame's size, for the tile map's square tiles. */
	size: readonly [number, number];
	/** The grey line's name: last year, or the period before. */
	compareName: string;
	/** The card's own switches (`toggles`), by key. */
	local: Readonly<Record<string, string>>;
	/** E5 split into one kind's types (X3). */
	drill: { key: string; name: string; colour: string | null } | null;
	shape: KindShape;
	settings: InsightAccessResponse['settings'] | null;
}

export type ColumnKind = 'text' | 'money' | 'number' | 'percent';
export interface InsightTable {
	columns: Array<{ label: string; kind: ColumnKind }>;
	rows: Array<Array<string | number | null>>;
}

/** What a mark stands for: the filter it would set, and its name. */
export interface MarkTarget {
	key: InsightFilterKey;
	value: string;
	name: string;
	/** The mark's own dates when it is one month of the page's (E15), for Show these orders. */
	range?: { from: string; to: string };
}

export type Readiness =
	'ready' | 'setting' | 'new' | 'after_12_months' | 'with_orders' | 'better_with_couriers' | 'totals_only';

export interface WidgetDef {
	id: InsightWidget;
	/** The deep-dive question group, A to G. */
	group: 'E' | 'A' | 'B' | 'C' | 'D' | 'F' | 'G' | 'M';
	path: InsightReadPath | null;
	/** A picture, the six number tiles (E1), or the running-out list (E6). */
	kind: 'chart' | 'tiles' | 'list';
	height: number;
	ready: Readiness;
	/** Figures that need the stock-cost or Accounts permission as well. */
	needs?: 'cost' | 'accounts' | 'both';
	/** The card's own switches; the first option is the default. */
	toggles?: ReadonlyArray<{ key: string; options: readonly string[] }>;
	/** Best sellers' month-by-month race with its Play button (X8). */
	race?: boolean;
	/** Shapes the "Change chart type" menu offers (X4, X5). */
	shapes?: readonly KindShape[];
	params?: (ctx: DrawContext) => InsightParams;
	/** A word key when the answer cannot be drawn yet (a setting, too little history). */
	blank?: (ctx: DrawContext, data: never) => string | null;
	/** True when the answer holds nothing to draw for these dates. */
	empty?: (data: never) => boolean;
	/** A line beside the title: which saree a one-saree chart follows. */
	subtitle?: (ctx: DrawContext, data: never) => string | null;
	/** Said beside the title while the page is filtered, by a card that a filter does not narrow, or only in part. */
	filtered?: string;
	option?: (ctx: DrawContext, data: never) => Option;
	table: (ctx: DrawContext, data: never) => InsightTable;
	target?: (ctx: DrawContext, data: never, pick: InsPick) => MarkTarget | null;
	/** A second picture beside the first (E9's countries abroad). */
	second?: {
		path: InsightReadPath;
		params?: (ctx: DrawContext) => InsightParams;
		option: (ctx: DrawContext, data: never) => Option;
	};
}

/** The word key of a card that always counts the whole shop. */
const WHOLE_SHOP = 'ins_whole_shop';

/** One definition, typed by the answer it reads, stored without the type. */
function def<P extends InsightReadPath>(
	d: Omit<WidgetDef, 'path' | 'blank' | 'empty' | 'subtitle' | 'option' | 'table' | 'target'> & {
		path: P;
		blank?: (ctx: DrawContext, data: InsightReads[P]) => string | null;
		empty?: (data: InsightReads[P]) => boolean;
		subtitle?: (ctx: DrawContext, data: InsightReads[P]) => string | null;
		option?: (ctx: DrawContext, data: InsightReads[P]) => Option;
		table: (ctx: DrawContext, data: InsightReads[P]) => InsightTable;
		target?: (ctx: DrawContext, data: InsightReads[P], pick: InsPick) => MarkTarget | null;
	},
): WidgetDef {
	return d as unknown as WidgetDef;
}

const col = (w: Words, label: string, kind: ColumnKind = 'text') => ({ label: w(label), kind });

/** A breakdown's rows as a table: the group, the split when there is one, and the figure. */
function breakdownTable(
	ctx: DrawContext,
	data: InsightBreakdownResponse,
	groupLabel: string,
	valueLabel: string,
	kind: ColumnKind,
): InsightTable {
	const name = (dim: string, key: string, label: unknown) =>
		TIME.has(dim) ? timeLabel(dim, key, ctx.w) : nameIn(label, ctx.lang) || key;
	return {
		columns: [
			col(ctx.w, groupLabel),
			...(data.split ? [col(ctx.w, `ins_dim_${data.split}`)] : []),
			col(ctx.w, valueLabel, kind),
		],
		rows: data.rows.map((row) => [
			name(data.dim, row.key, row.label),
			...(data.split ? [name(data.split, String(row.splitKey), row.splitLabel)] : []),
			row.value,
		]),
	};
}

/** E5 draws rings only while the answer holds the types with their kinds; until it does, the old pieces stay. */
function ringsShown(ctx: DrawContext, d: InsightBreakdownResponse): boolean {
	return ctx.shape === 'sunburst' && !ctx.drill && !!d.split;
}

/** E5's kinds as pieces: the answer's own rows, or the types of a rings answer added up by kind. */
function kindRowsOf(ctx: DrawContext, d: InsightBreakdownResponse): InsightBreakdownRow[] {
	if (ctx.drill || !d.split) return d.rows;
	const kinds = new Map<string, InsightBreakdownRow>();
	for (const row of d.rows) {
		const key = row.splitKey ?? '';
		const kind = kinds.get(key);
		if (kind) kind.value += row.value;
		else kinds.set(key, { ...row, key, label: row.splitLabel ?? key, splitKey: null, splitLabel: null });
	}
	return [...kinds.values()].sort((a, b) => b.value - a.value);
}

/** The ten sarees as shares of the whole slice's sales, for E3's Share % view. */
function shareTable(ctx: DrawContext, d: InsightBreakdownResponse): InsightTable {
	const table = breakdownTable(ctx, d, 'ins_dim_product', 'ins_share_of_sales', 'percent');
	return {
		columns: table.columns,
		rows: table.rows.map((row) => [
			...row.slice(0, -1),
			d.total > 0 ? ((row[row.length - 1] as number) / d.total) * 100 : 0,
		]),
	};
}

/** E15's view: Share % from its switch, else money or pieces from the answer on show (the old one while the new loads). */
function monthKindsUnit(ctx: DrawContext, d: InsightBreakdownResponse): MonthKindsUnit {
	if (ctx.local['unit'] === 'share') return 'share';
	return d.measure === 'pieces' ? 'pieces' : 'money';
}

const TIME = new Set(['day', 'week', 'month', 'quarter', 'fy', 'weekday', 'hour']);

/** A breakdown row picked by its place in the drawn list. */
function rowTarget(
	key: InsightFilterKey,
	rows: readonly { key: string; label?: unknown }[],
	index: number,
	lang: string,
): MarkTarget | null {
	const row = rows[index];
	return row ? { key, value: row.key, name: nameIn(row.label, lang) || row.key } : null;
}

/** The kind behind a mark whose data carries `kindId`. */
function kindTarget(pick: InsPick): MarkTarget | null {
	const data = pick.data as { kindId?: string } | null;
	return data?.kindId ? { key: 'kind', value: data.kindId, name: pick.name } : null;
}

export const WIDGETS: readonly WidgetDef[] = [
	/* ======================================================= Layer 1 · Everyday ==== */
	def({
		id: 'E1',
		group: 'E',
		path: 'overview',
		kind: 'tiles',
		height: 0,
		ready: 'ready',
		table: ({ w }, d) => ({
			columns: [
				col(w, 'ins_figure'),
				col(w, 'ins_series_this_period', 'number'),
				col(w, 'ins_compare_column', 'number'),
			],
			rows: (['sales', 'orders', 'aov', 'pieces', 'newCustomers', 'returns'] as const).map((key) => [
				w(`ins_tile_${key}`),
				d.totals[key],
				d.compareTotals ? d.compareTotals[key] : null,
			]),
		}),
	}),
	def({
		id: 'E2',
		group: 'E',
		path: 'series',
		kind: 'chart',
		height: 300,
		ready: 'ready',
		empty: (d) => !d.points.length,
		toggles: [{ key: 'granularity', options: ['auto', 'day', 'week', 'month'] }],
		params: ({ local }) => ({
			measure: 'sales',
			granularity: local['granularity'] === 'auto' ? null : local['granularity'],
		}),
		option: ({ t, w, lang, compareName }, d) => salesOverTime(t, w, d, lang, compareName),
		table: ({ w }, d) => ({
			columns: [
				col(w, 'ins_from_day'),
				col(w, 'ins_series_this_period', 'money'),
				col(w, 'ins_compare_column', 'money'),
			],
			rows: d.points.map((point, index) => [
				dayLabel(point.start, w),
				point.value,
				d.comparePoints[index]?.value ?? null,
			]),
		}),
	}),
	def({
		id: 'E3',
		group: 'E',
		path: 'breakdown',
		kind: 'chart',
		height: 300,
		ready: 'ready',
		empty: (d) => !d.rows.length,
		toggles: [{ key: 'unit', options: ['money', 'pieces', 'share'] }],
		race: true,
		params: ({ local }) => ({
			dim: 'product',
			split: 'kind',
			measure: local['unit'] === 'pieces' ? 'pieces' : 'sales',
			top: 10,
		}),
		option: ({ t, w, lang, narrow, local }, d) =>
			bestSellers(
				t,
				w,
				d.rows,
				local['unit'] === 'pieces',
				lang,
				narrow,
				local['unit'] === 'share' ? d.total : undefined,
			),
		table: (ctx, d) =>
			ctx.local['unit'] === 'share'
				? shareTable(ctx, d)
				: breakdownTable(
						ctx,
						d,
						'ins_dim_product',
						ctx.local['unit'] === 'pieces' ? 'ins_pieces' : 'ins_sales',
						ctx.local['unit'] === 'pieces' ? 'number' : 'money',
					),
		target: ({ lang }, d, pick) => {
			const row = d.rows.find((item) => item.key === pick.name);
			return row ? { key: 'product', value: row.key, name: nameIn(row.label, lang) } : null;
		},
	}),
	def({
		id: 'E4',
		group: 'E',
		path: 'products/rising',
		kind: 'chart',
		height: 320,
		ready: 'ready',
		filtered: WHOLE_SHOP,
		empty: (d) => !d.items.length,
		option: ({ t, w, lang, narrow }, d) => rising(t, w, d, lang, narrow),
		table: ({ w, lang }, d) => ({
			columns: [
				col(w, 'ins_dim_product'),
				col(w, 'ins_previous_two_weeks', 'number'),
				col(w, 'ins_last_two_weeks', 'number'),
				col(w, 'ins_growth', 'percent'),
			],
			rows: d.items.map((item) => [nameIn(item.title, lang), item.previous, item.current, item.growth]),
		}),
		target: ({ lang }, d, pick) => {
			const item = d.items[pick.seriesIndex];
			return item ? { key: 'product', value: item.productId, name: nameIn(item.title, lang) } : null;
		},
	}),
	def({
		id: 'E5',
		group: 'E',
		path: 'breakdown',
		kind: 'chart',
		height: 300,
		ready: 'ready',
		empty: (d) => !d.rows.length,
		shapes: ['donut', 'rose', 'bar', 'treemap', 'sunburst'],
		params: ({ drill, shape }) =>
			drill
				? { dim: 'category', kind: drill.key, measure: 'sales', top: 12 }
				: shape === 'sunburst'
					? { dim: 'category', split: 'kind', measure: 'sales', top: 60 }
					: { dim: 'kind', measure: 'sales', top: 12 },
		option: (ctx, d) =>
			ringsShown(ctx, d)
				? kindRings(ctx.t, d.rows, ctx.lang)
				: kindsShape(
						ctx.t,
						kindRowsOf(ctx, d),
						ctx.lang,
						ctx.drill ? ctx.drill.name : '',
						ctx.drill ? ctx.drill.colour : null,
						ctx.shape === 'sunburst' ? 'donut' : ctx.shape,
					),
		table: (ctx, d) =>
			breakdownTable(ctx, d, ctx.drill || d.split ? 'ins_dim_category' : 'ins_dim_kind', 'ins_sales', 'money'),
		target: (ctx, d, pick) => {
			if (!ringsShown(ctx, d))
				return rowTarget(ctx.drill ? 'category' : 'kind', kindRowsOf(ctx, d), pick.dataIndex, ctx.lang);
			// Rings: a kind's own ring, or one of its types.
			const kind = d.rows.find((row) => nameIn(row.splitLabel, ctx.lang) === pick.name);
			if (kind) return { key: 'kind', value: String(kind.splitKey), name: pick.name };
			const type = d.rows.find((row) => (nameIn(row.label, ctx.lang) || row.key) === pick.name);
			return type ? { key: 'category', value: type.key, name: pick.name } : null;
		},
	}),
	def({
		id: 'E6',
		group: 'E',
		path: 'stock/restock',
		kind: 'list',
		height: 0,
		ready: 'ready',
		filtered: WHOLE_SHOP,
		table: ({ w, lang }, d) => ({
			columns: [
				col(w, 'ins_saree'),
				col(w, 'ins_in_stock', 'number'),
				col(w, 'ins_sells_a_week', 'number'),
				col(w, 'ins_lasts_days', 'number'),
				col(w, 'ins_supplier_takes', 'number'),
				col(w, 'ins_order_qty', 'number'),
				col(w, 'sold_by'),
				col(w, 'ins_supplier'),
			],
			rows: d.rows.map((row) => [
				nameIn(row.title, lang),
				row.inStock,
				row.perWeek,
				row.daysLeft,
				row.leadDays,
				row.suggestQty,
				w(row.soldBy === 'metre' ? 'ins_metres' : 'ins_pieces'),
				row.supplier ? row.supplier.name : '',
			]),
		}),
	}),
	def({
		id: 'E7',
		group: 'E',
		path: 'stock/stock-outs',
		kind: 'chart',
		height: 320,
		ready: 'ready',
		filtered: WHOLE_SHOP,
		empty: (d) => !d.items.length,
		option: ({ t, w, lang, narrow }, d) => stockOuts(t, w, d, lang, narrow),
		table: ({ w, lang }, d) => ({
			columns: [
				col(w, 'ins_dim_product'),
				col(w, 'ins_times_sold_out', 'number'),
				col(w, 'ins_days_sold_out', 'number'),
				col(w, 'ins_missed_sales', 'money'),
			],
			rows: d.items.map((item) => [
				nameIn(item.title, lang),
				item.runs.length,
				item.runs.reduce(
					(total, run) => total + Math.round((Date.parse(run.to) - Date.parse(run.from)) / 86_400_000) + 1,
					0,
				),
				item.missedSales,
			]),
		}),
	}),
	def({
		id: 'E8',
		group: 'E',
		path: 'stock/ageing',
		kind: 'chart',
		height: 300,
		ready: 'ready',
		filtered: WHOLE_SHOP,
		empty: (d) => !d.rows.length,
		subtitle: ({ w }, d) => (d.metres ? w('ins_fabric_in_metres') : null),
		option: ({ t, w, lang }, d) => ageing(t, w, d, lang),
		table: ({ w, lang }, d) => ({
			columns: [
				col(w, 'ins_dim_kind'),
				...['0_30', '31_90', '91_180', 'over_180'].map((key) =>
					col(w, `ins_age_${key}`, d.basis === 'cost' ? 'money' : 'number'),
				),
			],
			rows: d.rows.map((row) => [nameIn(row.label, lang), ...row.values]),
		}),
		target: ({ lang }, d, pick) => {
			const row = d.rows[pick.dataIndex];
			return row ? { key: 'kind', value: row.kindId, name: nameIn(row.label, lang) } : null;
		},
	}),
	def({
		id: 'E9',
		group: 'E',
		path: 'breakdown',
		kind: 'chart',
		height: 320,
		ready: 'ready',
		empty: (d) => !d.rows.length,
		params: () => ({ dim: 'state', measure: 'sales', top: 60 }),
		option: ({ t, w, lang, size }, d) => tileMap(t, w, d.rows, size, null, lang),
		table: (ctx, d) => breakdownTable(ctx, d, 'ins_dim_state', 'ins_sales', 'money'),
		target: ({ lang }, d, pick) => {
			const code = (pick.data as { name?: string } | null)?.name;
			const row = d.rows.find((item) => item.key === code);
			return row ? { key: 'state', value: row.key, name: nameIn(row.label, lang) || row.key } : null;
		},
		second: { path: 'customers/abroad', option: ({ t, w, lang }, d) => abroadBars(t, w, d, lang) },
	}),
	def({
		id: 'E10',
		group: 'E',
		path: 'breakdown',
		kind: 'chart',
		height: 280,
		ready: 'ready',
		empty: (d) => !d.rows.length,
		params: () => ({ dim: 'weekday', split: 'hour', measure: 'orders', top: 60 }),
		option: ({ t, w }, d) => busyHours(t, w, d.rows),
		table: (ctx, d) => breakdownTable(ctx, d, 'ins_dim_weekday', 'ins_orders', 'number'),
	}),
	def({
		id: 'E11',
		group: 'E',
		path: 'breakdown',
		kind: 'chart',
		height: 280,
		ready: 'ready',
		empty: (d) => !d.rows.length,
		params: () => ({ dim: 'month', split: 'customerType', measure: 'orders', top: 60 }),
		option: ({ t, w }, d) => newReturning(t, w, d.rows),
		table: (ctx, d) => ({
			columns: [
				col(ctx.w, 'ins_dim_month'),
				col(ctx.w, 'ins_dim_customerType'),
				col(ctx.w, 'ins_orders', 'number'),
			],
			rows: d.rows.map((row) => [monthLabel(row.key, ctx.w), ctx.w(`ins_customer_${row.splitKey}`), row.value]),
		}),
	}),
	def({
		id: 'E12',
		group: 'E',
		path: 'breakdown',
		kind: 'chart',
		height: 280,
		ready: 'ready',
		empty: (d) => !d.rows.length,
		params: () => ({ dim: 'payment', measure: 'sales', top: 12 }),
		option: ({ t, w }, d) => payments(t, w, d.rows),
		table: ({ w }, d) => ({
			columns: [col(w, 'ins_dim_payment'), col(w, 'ins_sales', 'money')],
			rows: d.rows.map((row) => [known(w, `ins_payment_${row.key}`, row.key), row.value]),
		}),
		target: ({ w }, d, pick) => {
			const key = (pick.data as { key?: string } | null)?.key;
			return key ? { key: 'payment', value: key, name: known(w, `ins_payment_${key}`, key) } : null;
		},
	}),
	def({
		id: 'E13',
		group: 'E',
		path: 'breakdown',
		kind: 'chart',
		height: 300,
		ready: 'setting',
		empty: (d) => !d.rows.length,
		params: () => ({ dim: 'colour', measure: 'sales', top: 10 }),
		blank: ({ settings }) => (settings?.attributeRoles.colour ? null : 'ins_needs_colour_setting'),
		option: ({ t, w, lang }, d) => colours(t, w, d.rows, lang),
		table: (ctx, d) => breakdownTable(ctx, d, 'ins_dim_colour', 'ins_sales', 'money'),
		target: ({ lang }, d, pick) => {
			const ordered = [...d.rows]
				.sort((a, b) => b.value - a.value)
				.slice(0, 10)
				.reverse();
			return rowTarget('colour', ordered, pick.dataIndex, lang);
		},
	}),
	def({
		id: 'E14',
		group: 'E',
		path: 'money/profit',
		kind: 'chart',
		height: 320,
		ready: 'ready',
		needs: 'both',
		params: () => ({ preset: 'last_month' }),
		subtitle: ({ w }, d) => (d.filtered ? w('ins_e14_filtered') : null),
		option: ({ t, w }, d) => waterfall(t, w, profitSteps(w, d), 'e14'),
		table: ({ w }, d) => ({
			columns: [col(w, 'ins_step'), col(w, 'ins_amount', 'money')],
			rows: profitSteps(w, d).map((step) => [step.name.replace(/\n/g, ' '), step.value]),
		}),
	}),
	def({
		id: 'E15',
		group: 'E',
		path: 'breakdown',
		kind: 'chart',
		height: 320,
		ready: 'ready',
		empty: (d) => !d.rows.length,
		toggles: [{ key: 'unit', options: ['money', 'pieces', 'share'] }],
		params: ({ local }) => ({
			dim: 'month',
			split: 'kind',
			measure: local['unit'] === 'pieces' ? 'pieces' : 'sales',
			top: 60,
		}),
		option: (ctx, d) =>
			kindsByMonth(ctx.t, ctx.w, monthKinds(d.range, d.rows, ctx.lang), monthKindsUnit(ctx, d), ctx.lang),
		table: (ctx, d) => {
			const view = monthKinds(d.range, d.rows, ctx.lang);
			const unit = monthKindsUnit(ctx, d);
			const figures = monthKindFigures(view, unit);
			const kind: ColumnKind = unit === 'share' ? 'percent' : unit === 'pieces' ? 'number' : 'money';
			return {
				columns: [
					col(ctx.w, 'ins_dim_month'),
					...view.kinds.map((band) => ({ label: monthKindName(band, ctx.w, ctx.lang), kind })),
				],
				rows: view.months.map((month, index) => [
					monthLabel(month, ctx.w),
					...figures.map((values) => values[index] as number),
				]),
			};
		},
		// A band of one month: its kind (not "Other"), and that month's dates for Show these orders.
		target: (ctx, d, pick) => {
			const view = monthKinds(d.range, d.rows, ctx.lang);
			const band = view.kinds[pick.seriesIndex];
			const month = view.months[pick.dataIndex];
			if (!band?.key || !month) return null;
			return {
				key: 'kind',
				value: band.key,
				name: monthKindName(band, ctx.w, ctx.lang),
				range: monthWithin(month, d.range),
			};
		},
	}),

	/* ===================================================== Layer 2 · Deep dive ==== */
	def({
		id: 'D1',
		group: 'A',
		path: 'sales/bridge',
		kind: 'chart',
		height: 300,
		ready: 'ready',
		empty: (d) => !d.previous && !d.current,
		option: ({ t, w }, d) => waterfall(t, w, bridgeSteps(w, d), 'd1'),
		table: ({ w }, d) => ({
			columns: [col(w, 'ins_step'), col(w, 'ins_amount', 'money')],
			rows: bridgeSteps(w, d).map((step) => [step.name.replace(/\n/g, ' '), step.value]),
		}),
	}),
	def({
		id: 'D2',
		group: 'A',
		path: 'sales/calendar',
		kind: 'chart',
		height: 230,
		ready: 'ready',
		filtered: WHOLE_SHOP,
		empty: (d) => !d.days.length,
		option: ({ t, w }, d) => calendar(t, w, d),
		table: ({ w }, d) => ({
			columns: [col(w, 'ins_day'), col(w, 'ins_sales', 'money')],
			rows: d.days.map((day) => [dayLabel(day.day, w), day.sales]),
		}),
	}),
	def({
		id: 'D3',
		group: 'A',
		path: 'sales/season-wheel',
		kind: 'chart',
		height: 340,
		ready: 'ready',
		filtered: WHOLE_SHOP,
		empty: (d) => !d.years.length,
		option: ({ t, w }, d) => seasonWheel(t, w, d),
		table: ({ w }, d) => ({
			columns: [
				col(w, 'ins_dim_month'),
				...d.years.map((year) => ({ label: fyName(year.fy), kind: 'money' as const })),
			],
			rows: Array.from({ length: 12 }, (_, index) => [
				w(`ins_month_${((index + d.startMonth - 1) % 12) + 1}`),
				...d.years.map((year) => year.months[index] ?? null),
			]),
		}),
	}),
	def({
		id: 'D4',
		group: 'A',
		path: 'sales/festival-lift',
		kind: 'chart',
		height: 280,
		ready: 'setting',
		filtered: WHOLE_SHOP,
		empty: (d) => !d.rows.length,
		blank: (_ctx, d) => (d.needsSetting ? 'ins_needs_seasons' : null),
		option: ({ t, w, lang }, d) => festivalLift(t, w, d, lang),
		table: ({ w, lang }, d) => ({
			columns: [
				col(w, 'ins_season'),
				col(w, 'ins_orders_in_india', 'percent'),
				col(w, 'ins_orders_from_abroad', 'percent'),
			],
			rows: d.rows.map((row) => [nameIn(row.name, lang), row.india, row.abroad]),
		}),
	}),
	def({
		id: 'D5',
		group: 'A',
		path: 'sales/forecast',
		kind: 'chart',
		height: 300,
		ready: 'after_12_months',
		filtered: WHOLE_SHOP,
		blank: (_ctx, d) => (d.enough ? null : 'ins_d5_not_yet'),
		option: ({ t, w }, d) => forecast(t, w, d),
		table: ({ w }, d) => ({
			columns: [
				col(w, 'ins_week'),
				col(w, 'ins_actual', 'money'),
				col(w, 'ins_estimate', 'money'),
				col(w, 'ins_low_estimate', 'money'),
				col(w, 'ins_high_estimate', 'money'),
			],
			rows: d.weeks.map((week) => [dayLabel(week.start, w), week.actual, week.estimate, week.low, week.high]),
		}),
	}),
	def({
		id: 'D6',
		group: 'A',
		path: 'sales/events',
		kind: 'chart',
		height: 300,
		ready: 'ready',
		filtered: WHOLE_SHOP,
		params: ({ local }) => ({ event: local['event'] || null }),
		blank: (_ctx, d) => {
			const selected = d.selected;
			return selected && d.events.some((event) => event.id === selected.id) ? null : 'ins_d6_no_event';
		},
		option: ({ t, w, lang }, d) => {
			const selected = d.selected as NonNullable<typeof d.selected>;
			return eventPayoff(
				t,
				w,
				selected,
				d.events.find((event) => event.id === selected.id) as (typeof d.events)[number],
				lang,
			);
		},
		table: ({ w }, d) => ({
			columns: [col(w, 'ins_day'), col(w, 'ins_sales', 'money'), col(w, 'ins_d6_expected', 'money')],
			rows: (d.selected?.days ?? []).map((day) => [dayLabel(day.day, w), day.actual, day.expected]),
		}),
	}),
	def({
		id: 'D7',
		group: 'B',
		path: 'products/abc',
		kind: 'chart',
		height: 300,
		ready: 'ready',
		empty: (d) => !d.items.length,
		option: ({ t, w, lang }, d) => pareto(t, w, d, lang),
		table: ({ w, lang }, d) => ({
			columns: [
				col(w, 'ins_dim_product'),
				col(w, 'ins_sales', 'money'),
				col(w, 'ins_share_of_sales', 'percent'),
				col(w, 'ins_running_total', 'percent'),
				col(w, 'ins_group'),
			],
			rows: d.items.map((item) => [
				nameIn(item.title, lang),
				item.sales,
				item.share,
				item.cumulative,
				`${item.abc}·${item.xyz}`,
			]),
		}),
		target: ({ lang }, d, pick) => {
			const item = d.items[pick.dataIndex];
			return item ? { key: 'product', value: item.productId, name: nameIn(item.title, lang) } : null;
		},
	}),
	def({
		id: 'D8',
		group: 'B',
		path: 'products/abc',
		kind: 'chart',
		height: 300,
		ready: 'ready',
		empty: (d) => !d.items.length,
		option: ({ t, w }, d) => abcXyz(t, w, d),
		table: ({ w }, d) => ({
			columns: [col(w, 'ins_group'), col(w, 'ins_products', 'number')],
			rows: d.matrix.map((cell) => [`${cell.abc}·${cell.xyz}`, cell.count]),
		}),
	}),
	def({
		id: 'D9',
		group: 'B',
		path: 'products/portfolio',
		kind: 'chart',
		height: 340,
		ready: 'ready',
		empty: (d) => !d.rows.some((row) => row.growth !== null && row.marginPct !== null),
		needs: 'cost',
		option: ({ t, w, lang }, d) => portfolio(t, w, d, lang),
		table: ({ w, lang }, d) => ({
			columns: [
				col(w, 'ins_dim_kind'),
				col(w, 'ins_growth_on_last_year', 'percent'),
				col(w, 'ins_margin', 'percent'),
				col(w, 'ins_sales', 'money'),
			],
			rows: d.rows.map((row) => [nameIn(row.label, lang), row.growth, row.marginPct, row.sales]),
		}),
		target: (_ctx, _d, pick) => kindTarget(pick),
	}),
	def({
		id: 'D10',
		group: 'B',
		path: 'stock/sell-through',
		kind: 'chart',
		height: 300,
		ready: 'ready',
		filtered: WHOLE_SHOP,
		empty: (d) => !d.rows.some((row) => row.previous !== null && row.current !== null),
		option: ({ t, w, lang }, d) => sellThroughBells(t, w, d, lang),
		table: ({ w, lang }, d) => ({
			columns: [
				col(w, 'ins_dim_kind'),
				col(w, 'ins_last_season', 'percent'),
				col(w, 'ins_this_season', 'percent'),
			],
			rows: d.rows.map((row) => [nameIn(row.label, lang), row.previous, row.current]),
		}),
	}),
	def({
		id: 'D11',
		group: 'B',
		path: 'stock/gmroi',
		kind: 'chart',
		height: 300,
		ready: 'ready',
		filtered: 'ins_d11_filtered',
		empty: (d) => !d.rows.some((row) => row.value !== null),
		needs: 'cost',
		option: ({ t, w, lang }, d) => gmroiLollipop(t, w, d, lang),
		table: ({ w, lang }, d) => ({
			columns: [col(w, 'ins_dim_kind'), col(w, 'ins_d11_column', 'money')],
			rows: d.rows.map((row) => [
				nameIn(row.label, lang),
				row.value === null ? null : Math.round(row.value * 100),
			]),
		}),
	}),
	def({
		id: 'D12',
		group: 'B',
		path: 'stock/fabric-colour',
		kind: 'chart',
		height: 320,
		ready: 'setting',
		filtered: WHOLE_SHOP,
		empty: (d) => !d.cells.length,
		blank: (_ctx, d) => (d.needsSetting ? 'ins_needs_fabric_colour_setting' : null),
		option: ({ t, w, lang }, d) => fabricColour(t, w, d, lang),
		table: ({ w, lang }, d) => ({
			columns: [
				col(w, 'ins_dim_fabric'),
				col(w, 'ins_dim_colour'),
				col(w, 'ins_sold_share', 'percent'),
				col(w, 'ins_pieces_or_metres', 'number'),
			],
			rows: d.cells.map((cell) => [
				nameIn(d.labels[cell.row], lang) || cell.row,
				nameIn(d.labels[cell.column], lang) || cell.column,
				cell.value,
				cell.pieces,
			]),
		}),
	}),
	def({
		id: 'D13',
		group: 'B',
		path: 'products/order-values',
		kind: 'chart',
		height: 320,
		ready: 'ready',
		empty: (d) => !d.kinds.length,
		option: ({ t, w, lang }, d) => orderDots(t, w, d, lang),
		table: ({ w, lang }, d) => ({
			columns: [col(w, 'ins_dim_kind'), col(w, 'ins_orders', 'number'), col(w, 'ins_middle_order', 'money')],
			rows: d.kinds.map((kind) => [nameIn(kind.label, lang), kind.values.length, kind.median]),
		}),
	}),
	def({
		id: 'D14',
		group: 'B',
		path: 'products/basket',
		kind: 'chart',
		height: 340,
		ready: 'ready',
		empty: (d) => !d.links.length,
		option: ({ t, w, lang }, d) => basket(t, w, d, lang),
		table: ({ w, lang }, d) => {
			const name = (kindId: string) =>
				nameIn(d.nodes.find((node) => node.kindId === kindId)?.label, lang) || kindId;
			return {
				columns: [
					col(w, 'ins_d14_first'),
					col(w, 'ins_d14_second'),
					col(w, 'ins_orders', 'number'),
					col(w, 'ins_d14_confidence', 'percent'),
					col(w, 'ins_d14_lift', 'number'),
				],
				rows: d.links.map((link) => [
					name(link.a),
					name(link.b),
					link.orders,
					Math.round(link.confidence * 100),
					link.lift,
				]),
			};
		},
	}),
	def({
		id: 'D15',
		group: 'B',
		path: 'products/return-reasons',
		kind: 'chart',
		height: 300,
		ready: 'ready',
		empty: (d) => !d.rows.length,
		option: ({ t, w }, d) => returnReasons(t, w, d),
		table: ({ w }, d) => ({
			columns: [col(w, 'ins_reason'), col(w, 'ins_returns', 'number'), col(w, 'ins_share_of_returns', 'percent')],
			rows: d.rows.map((row) => [w(`ins_reason_${row.key}`), row.count, row.share]),
		}),
	}),
	def({
		id: 'D16',
		group: 'C',
		path: 'stock/reorder',
		kind: 'chart',
		height: 300,
		ready: 'ready',
		filtered: WHOLE_SHOP,
		params: ({ local }) => ({ variant: local['variant'] || null }),
		blank: (_ctx, d) => (d.variant ? null : 'ins_d16_nothing'),
		subtitle: ({ lang }, d) => (d.variant ? nameIn(d.variant.title, lang) : null),
		option: ({ t, w }, d) => reorder(t, w, d),
		table: ({ w }, d) => ({
			columns: [
				col(w, 'ins_day'),
				col(w, d.variant?.soldBy === 'metre' ? 'ins_metres_in_stock' : 'ins_pieces_in_stock', 'number'),
			],
			rows: d.days.map((day, index) => [dayLabel(day, w), d.stock[index] ?? null]),
		}),
	}),
	def({
		id: 'D17',
		group: 'C',
		path: 'stock/cover',
		kind: 'chart',
		height: 300,
		ready: 'ready',
		filtered: WHOLE_SHOP,
		empty: (d) => !d.rows.some((row) => row.value !== null),
		option: ({ t, w, lang }, d) => cover(t, w, d, lang),
		table: ({ w, lang }, d) => ({
			columns: [col(w, 'ins_dim_kind'), col(w, 'ins_weeks_of_stock', 'number')],
			rows: d.rows.map((row) => [nameIn(row.label, lang), row.value]),
		}),
		target: (_ctx, _d, pick) => kindTarget(pick),
	}),
	def({
		id: 'D18',
		group: 'C',
		path: 'stock/suppliers',
		kind: 'chart',
		height: 340,
		ready: 'with_orders',
		filtered: WHOLE_SHOP,
		empty: (d) => !d.rows.some((row) => row.leadDays !== null && row.sellThrough !== null),
		option: ({ t, w }, d) => suppliers(t, w, d),
		table: ({ w }, d) => ({
			columns: [
				col(w, 'ins_supplier'),
				col(w, 'ins_d18_days', 'number'),
				col(w, 'ins_d18_sold', 'percent'),
				col(w, 'ins_d18_bought', 'money'),
				col(w, 'ins_d18_fill', 'percent'),
				col(w, 'ins_d18_returned', 'number'),
			],
			rows: d.rows.map((row) => [
				row.name,
				row.leadDays,
				row.sellThrough,
				row.spent,
				row.fillRate,
				row.returnedPieces,
			]),
		}),
		target: (_ctx, _d, pick) => {
			const data = pick.data as { supplierId?: string } | null;
			return data?.supplierId ? { key: 'supplier', value: data.supplierId, name: pick.name } : null;
		},
	}),
	def({
		id: 'D19',
		group: 'C',
		path: 'stock/missed',
		kind: 'chart',
		height: 280,
		ready: 'ready',
		filtered: WHOLE_SHOP,
		empty: (d) => !d.rows.some((row) => row.value !== null),
		option: ({ w, t, lang }, d) => kindBars(t, d, w('ins_missed_sales'), lang),
		table: ({ w, lang }, d) => ({
			columns: [col(w, 'ins_dim_kind'), col(w, 'ins_missed_sales', 'money')],
			rows: d.rows.map((row) => [nameIn(row.label, lang), row.value]),
		}),
		target: (_ctx, _d, pick) => kindTarget(pick),
	}),
	def({
		id: 'D20',
		group: 'D',
		path: 'customers/rfm',
		kind: 'chart',
		height: 300,
		ready: 'ready',
		filtered: WHOLE_SHOP,
		empty: (d) => !d.segments.some((segment) => segment.customers > 0),
		option: ({ t, w }, d) => segments(t, w, d),
		table: ({ w }, d) => ({
			columns: [col(w, 'ins_customer_group'), col(w, 'ins_customers', 'number'), col(w, 'ins_sales', 'money')],
			rows: d.segments.map((segment) => [w(`ins_seg_${segment.key}`), segment.customers, segment.sales]),
		}),
	}),
	def({
		id: 'D21',
		group: 'D',
		path: 'customers/cohorts',
		kind: 'chart',
		height: 340,
		ready: 'ready',
		filtered: WHOLE_SHOP,
		empty: (d) => !d.cohorts.length,
		option: ({ t, w }, d) => cohorts(t, w, d),
		table: ({ w }, d) => {
			const width = Math.max(0, ...d.cohorts.map((cohort) => cohort.retained.length));
			return {
				columns: [
					col(w, 'ins_first_bought'),
					col(w, 'ins_customers', 'number'),
					...Array.from({ length: width }, (_, index) => ({
						label: `+${index + 1}`,
						kind: 'percent' as const,
					})),
				],
				rows: d.cohorts.map((cohort) => [
					monthLabel(cohort.month, w),
					cohort.customers,
					...Array.from({ length: width }, (_, index) => cohort.retained[index] ?? null),
				]),
			};
		},
	}),
	def({
		id: 'D22',
		group: 'D',
		path: 'customers/repeat-gap',
		kind: 'chart',
		height: 280,
		ready: 'ready',
		filtered: WHOLE_SHOP,
		empty: (d) => !d.buckets.some((bucket) => bucket.share > 0),
		option: ({ t, w }, d) => repeatGap(t, w, d),
		table: ({ w }, d) => ({
			columns: [col(w, 'ins_d22_axis'), col(w, 'ins_share', 'percent')],
			rows: d.buckets.map((bucket) => [
				bucket.key === 'over_365' ? w('ins_one_year_plus') : bucket.key.replace('_', '–'),
				bucket.share,
			]),
		}),
	}),
	def({
		id: 'D23',
		group: 'D',
		path: 'breakdown',
		kind: 'chart',
		height: 320,
		ready: 'ready',
		empty: (d) => !d.rows.some((row) => row.key !== 'null' && (row.compareValue ?? 0) > 0),
		params: () => ({ dim: 'state', measure: 'aov', withCompare: true, compare: 'last_year', top: 10 }),
		option: ({ t, w, lang }, d) => billByState(t, w, d, lang),
		table: ({ w, lang }, d) => ({
			columns: [
				col(w, 'ins_dim_state'),
				col(w, 'ins_avg_bill_before', 'money'),
				col(w, 'ins_avg_bill_now', 'money'),
			],
			rows: d.rows.map((row) => [nameIn(row.label, lang) || row.key, row.compareValue, row.value]),
		}),
	}),
	def({
		id: 'D24',
		group: 'D',
		path: 'customers/abroad',
		kind: 'chart',
		height: 300,
		ready: 'ready',
		empty: (d) => !d.rows.length,
		option: ({ t, w, lang }, d) => abroadCountries(t, w, d, lang),
		table: ({ w, lang }, d) => ({
			columns: [
				col(w, 'ins_dim_country'),
				col(w, 'ins_dim_currency'),
				col(w, 'ins_sales_in_rupees', 'money'),
				col(w, 'ins_paypal_fees', 'money'),
				col(w, 'ins_markup_kept', 'money'),
			],
			rows: d.rows.map((row) => [
				countryName(row.country, lang),
				row.currency ?? '',
				row.sales,
				row.paypalFees,
				row.markup,
			]),
		}),
		target: ({ lang }, d, pick) => {
			const row = d.rows[pick.dataIndex];
			return row ? { key: 'country', value: row.country, name: countryName(row.country, lang) } : null;
		},
	}),
	def({
		id: 'D25',
		group: 'M',
		path: 'money/unit-economics',
		kind: 'chart',
		height: 320,
		ready: 'ready',
		filtered: WHOLE_SHOP,
		needs: 'cost',
		toggles: [{ key: 'market', options: ['india', 'abroad'] }],
		params: ({ local }) => ({ market: local['market'] }),
		subtitle: ({ w }, d) => courierWords(w, d),
		option: ({ t, w }, d) => waterfall(t, w, unitSteps(w, d), 'd25'),
		table: ({ w }, d) => ({
			columns: [col(w, 'ins_step'), col(w, 'ins_amount', 'money')],
			rows: unitSteps(w, d).map((step) => [step.name.replace(/\n/g, ' '), step.value]),
		}),
	}),
	def({
		id: 'D26',
		group: 'M',
		path: 'breakdown',
		kind: 'chart',
		height: 320,
		ready: 'ready',
		empty: (d) => !d.rows.length,
		needs: 'cost',
		params: () => ({ dim: 'kind', split: 'month', measure: 'marginPct', top: 8 }),
		option: ({ t, w, lang }, d) => marginHeat(t, w, d, lang),
		table: (ctx, d) => breakdownTable(ctx, d, 'ins_dim_kind', 'ins_margin', 'percent'),
	}),
	def({
		id: 'D27',
		group: 'M',
		path: 'money/costs',
		kind: 'chart',
		height: 340,
		ready: 'ready',
		filtered: WHOLE_SHOP,
		empty: (d) => !d.groups.length,
		needs: 'accounts',
		option: ({ t }, d) => costs(t, d),
		table: ({ w }, d) => ({
			columns: [col(w, 'ins_cost_head'), col(w, 'ins_cost_detail'), col(w, 'ins_amount', 'money')],
			rows: d.groups.flatMap((group) => group.children.map((child) => [group.name, child.name, child.value])),
		}),
	}),
	def({
		id: 'D28',
		group: 'F',
		path: 'orders/flow',
		kind: 'chart',
		height: 320,
		ready: 'ready',
		filtered: WHOLE_SHOP,
		empty: (d) => !d.links.length,
		option: ({ t, w }, d) => flow(t, w, d),
		table: ({ w }, d) => ({
			columns: [col(w, 'ins_from_step'), col(w, 'ins_to_step'), col(w, 'ins_orders', 'number')],
			rows: d.links.map((link) => [w(`ins_flow_${link.source}`), w(`ins_flow_${link.target}`), link.value]),
		}),
	}),
	def({
		id: 'D29',
		group: 'F',
		path: 'orders/delivery',
		kind: 'chart',
		height: 300,
		ready: 'better_with_couriers',
		filtered: WHOLE_SHOP,
		empty: (d) => !d.zones.some((zone) => zone.stats !== null),
		option: ({ t, w }, d) => delivery(t, w, d),
		table: ({ w }, d) => ({
			columns: [
				col(w, 'ins_zone'),
				col(w, 'ins_parcels', 'number'),
				col(w, 'ins_fastest', 'number'),
				col(w, 'ins_middle_days', 'number'),
				col(w, 'ins_slowest', 'number'),
			],
			rows: d.zones.map((zone) => [
				w(`ins_zone_${zone.zone}`),
				zone.count,
				zone.stats ? zone.stats[0] : null,
				zone.stats ? zone.stats[2] : null,
				zone.stats ? zone.stats[4] : null,
			]),
		}),
	}),
	def({
		id: 'D30',
		group: 'F',
		path: 'orders/returns-by-state',
		kind: 'chart',
		height: 300,
		ready: 'ready',
		// The Country list on the card; without a pick, the filter bar's country, else the company's own.
		params: ({ local }) => (local['country'] ? { country: local['country'] } : {}),
		empty: (d) => !d.rows.length,
		// Sales but not one return or parcel back: said in words, not drawn as empty bars (brief ins-d30).
		blank: (_ctx, d) =>
			d.rows.length > 0 && d.rows.every((row) => !row.returned && !row.undelivered) ? 'ins_d30_none' : null,
		option: ({ t, w, lang }, d) => returnsByState(t, w, d, lang),
		table: ({ w, lang }, d) => ({
			columns: [
				col(w, 'ins_dim_state'),
				col(w, 'ins_orders', 'number'),
				col(w, 'ins_pieces', 'number'),
				col(w, 'ins_d30_returned', 'number'),
				col(w, 'ins_d30_rto', 'number'),
			],
			rows: d.rows.map((row) => [
				nameIn(row.label, lang) || row.state,
				row.orders,
				row.pieces,
				row.returned,
				row.undelivered,
			]),
		}),
	}),
	def({
		id: 'D31',
		group: 'G',
		path: 'demand/board',
		kind: 'chart',
		height: 360,
		ready: 'ready',
		filtered: WHOLE_SHOP,
		empty: (d) => !d.items.length,
		option: ({ t, w, lang }, d) => demand(t, w, d, lang),
		table: ({ w, lang }, d) => ({
			columns: [
				col(w, 'ins_dim_product'),
				col(w, 'ins_demand_score_column', 'number'),
				...(['faster', 'hearts', 'searches', 'alerts', 'soldOut'] as const).map((part) =>
					col(w, `ins_demand_${part}`, 'number'),
				),
			],
			rows: d.items.map((item) => [
				nameIn(item.title, lang),
				item.score,
				item.parts.faster,
				item.parts.hearts,
				item.parts.searches,
				item.parts.alerts,
				item.parts.soldOut,
			]),
		}),
		target: ({ lang }, d, pick) => {
			const item = d.items[pick.dataIndex];
			return item ? { key: 'product', value: item.productId, name: nameIn(item.title, lang) } : null;
		},
	}),
	def({
		id: 'D32',
		group: 'G',
		path: 'demand/search-misses',
		kind: 'chart',
		height: 300,
		ready: 'totals_only',
		filtered: WHOLE_SHOP,
		empty: (d) => !d.rows.length,
		option: ({ t, w }, d) => searchMisses(t, w, d),
		table: ({ w }, d) => ({
			columns: [col(w, 'ins_search_words'), col(w, 'ins_searches', 'number')],
			rows: d.rows.map((row) => [row.query, row.count]),
		}),
	}),
	{
		id: 'D33',
		group: 'G',
		path: null,
		kind: 'chart',
		height: 280,
		ready: 'new',
		option: ({ t, w }: DrawContext) => visitorFunnel(t, w),
		table: ({ w }: DrawContext) => ({
			columns: [col(w, 'ins_step')],
			rows: [1, 2, 3, 4, 5].map((step) => [w(`ins_d33_step_${step}`)]),
		}),
	},
];

export const WIDGET_BY_ID: ReadonlyMap<InsightWidget, WidgetDef> = new Map(
	WIDGETS.map((widget) => [widget.id, widget]),
);

/** The Deep dive's question groups, in the brief's order, with the money group as E. */
export const DEEP_GROUPS: ReadonlyArray<{ key: string; widgets: readonly InsightWidget[] }> = [
	{ key: 'A', widgets: ['D1', 'D2', 'D3', 'D4', 'D5', 'D6'] },
	{ key: 'B', widgets: ['D7', 'D8', 'D9', 'D10', 'D11', 'D12', 'D13', 'D14', 'D15'] },
	{ key: 'C', widgets: ['D16', 'D17', 'D18', 'D19'] },
	{ key: 'D', widgets: ['D20', 'D21', 'D22', 'D23', 'D24'] },
	{ key: 'E', widgets: ['D25', 'D26', 'D27'] },
	{ key: 'F', widgets: ['D28', 'D29', 'D30'] },
	{ key: 'G', widgets: ['D31', 'D32', 'D33'] },
];

/** Each tab's cards and their widths on the 12-column grid (brief "The screen"). */
export interface TabCard {
	id: InsightWidget;
	span: 4 | 6 | 8 | 12;
	/** On the Overview: no plain-words lines, and the map without the countries. */
	compact?: boolean;
}
export const TAB_CARDS: Readonly<
	Record<'overview' | 'sales' | 'products' | 'customers' | 'money', readonly TabCard[]>
> = {
	overview: [
		{ id: 'E2', span: 8, compact: true },
		{ id: 'E5', span: 4, compact: true },
		{ id: 'E3', span: 6, compact: true },
		{ id: 'E9', span: 6, compact: true },
		{ id: 'E6', span: 12, compact: true },
	],
	sales: [
		{ id: 'E2', span: 12 },
		{ id: 'E15', span: 12 },
		{ id: 'E3', span: 6 },
		{ id: 'E12', span: 6 },
		{ id: 'E10', span: 6 },
		{ id: 'E11', span: 6 },
	],
	products: [
		{ id: 'E3', span: 6 },
		{ id: 'E4', span: 6 },
		{ id: 'E5', span: 6 },
		{ id: 'E13', span: 6 },
		{ id: 'E6', span: 12 },
		{ id: 'E7', span: 12 },
		{ id: 'E8', span: 6 },
		{ id: 'D17', span: 6 },
		{ id: 'D16', span: 12 },
	],
	customers: [
		{ id: 'E9', span: 12 },
		{ id: 'E11', span: 6 },
		{ id: 'D20', span: 6 },
		{ id: 'D21', span: 12 },
		{ id: 'D22', span: 6 },
		{ id: 'D23', span: 6 },
		{ id: 'D24', span: 12 },
	],
	money: [
		{ id: 'E14', span: 12 },
		{ id: 'D25', span: 6 },
		{ id: 'D26', span: 6 },
		{ id: 'D27', span: 12 },
	],
};

/** Whether a person may see a widget's figures: cost and Accounts figures need those permissions too. */
export function widgetAllowed(widget: WidgetDef, access: Pick<InsightAccessResponse, 'cost' | 'accounts'>): boolean {
	if (widget.needs === 'cost') return access.cost;
	if (widget.needs === 'accounts') return access.accounts;
	if (widget.needs === 'both') return access.cost && access.accounts;
	return true;
}
