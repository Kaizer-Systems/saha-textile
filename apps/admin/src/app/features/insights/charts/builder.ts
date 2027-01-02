import { INSIGHT_RATIO, TIME_DIMENSIONS } from '@core/insights/insights-constants';

import {
	base,
	categoryAxis,
	count,
	countryName,
	escapeHtml,
	inr,
	inrShort,
	known,
	legend,
	nameIn,
	type Option,
	type Paint,
	paintOf,
	palette,
	tip,
	tipRow,
	timeLabel,
	valueAxis,
	type Words,
} from './base';
import { tileMap } from './everyday';

import type { ChartTokens } from '@core/insights/chart-tokens';
import type {
	InsightBreakdownResponse,
	InsightBuilderDimension,
	InsightBuilderMeasure,
	InsightChartType,
	InsightLabel,
} from '@saha-textile/contracts';

/**
 * The chart builder (B1): what to count, what to group by, what to split by and the chart type.
 * It suggests the clearest type (★) and refuses the ones that would mislead: no pie of an average,
 * no stacking of percentages, no tile map of anything but States.
 */
export interface BuilderChoice {
	measure: InsightBuilderMeasure;
	dim: InsightBuilderDimension;
	split: InsightBuilderDimension | null;
	type: InsightChartType;
}

const MONEY: readonly InsightBuilderMeasure[] = [
	'sales',
	'aov',
	'discounts',
	'gst',
	'margin',
	'cost',
	'returnedValue',
	'stockValue',
	'purchaseSpend',
	'runningCost',
];

/** A figure as the measure reads: rupees, a percentage or a count. `short` gives axis-sized rupees. */
export function measureText(measure: InsightBuilderMeasure, value: number, short = false): string {
	if (measure === 'marginPct') return `${Math.round(value)}%`;
	if (MONEY.includes(measure)) return short ? inrShort(value) : inr(value);
	return count(value);
}

const WORDED: Partial<Record<InsightBuilderDimension, string>> = {
	reason: 'ins_reason_',
	ageBand: 'ins_stockage_',
	payment: 'ins_payment_',
	market: 'ins_market_',
	customerType: 'ins_customer_',
	channel: 'ins_channel_',
	priceBand: 'ins_band_',
};

/** The name of one group: a date, a word from the translation files, a country, or the shop's own name. */
export function valueLabel(
	dim: InsightBuilderDimension,
	key: string,
	label: InsightLabel | null,
	w: Words,
	lang: string,
): string {
	if (key === 'null') return w('ins_not_known');
	if (TIME_DIMENSIONS.includes(dim)) return timeLabel(dim, key, w);
	const prefix = WORDED[dim];
	if (prefix) return known(w, `${prefix}${key}`, key);
	if (dim === 'country') return countryName(key, lang);
	return nameIn(label, lang) || key;
}

/** Which chart types fit the choice. */
export function allowedTypes(choice: Omit<BuilderChoice, 'type'>, groups: number): Record<InsightChartType, boolean> {
	const ratio = INSIGHT_RATIO.includes(choice.measure);
	const split = choice.split !== null;
	const time = TIME_DIMENSIONS.includes(choice.dim);
	return {
		bar: true,
		grouped: split,
		stacked: split && !ratio,
		pct: split && !ratio,
		line: true,
		area: !ratio,
		donut: !split && !ratio && !time && groups <= 9,
		treemap: !ratio && !time,
		heatmap: split,
		tiles: choice.dim === 'state' && !split,
		table: true,
	};
}

/** The clearest chart for the choice (★ in the gallery). */
export function recommendedType(choice: Omit<BuilderChoice, 'type'>): InsightChartType {
	const ratio = INSIGHT_RATIO.includes(choice.measure);
	const split = choice.split !== null;
	if (choice.dim === 'state' && !split) return 'tiles';
	if (TIME_DIMENSIONS.includes(choice.dim)) return split ? (ratio ? 'line' : 'stacked') : 'area';
	if (split) return ratio ? 'grouped' : 'stacked';
	return 'bar';
}

/** The answer as a grid: groups across, splits down, one figure in each cell. */
export interface Cube {
	dims: Array<{ key: string; name: string; swatch: Paint | null }>;
	splits: Array<{ key: string | null; name: string }>;
	/** `values[split][group]`. */
	values: number[][];
}

export function toCube(w: Words, data: InsightBreakdownResponse, lang: string): Cube {
	const dims = new Map<string, { key: string; name: string; swatch: Paint | null }>();
	const splits = new Map<string | null, string>();
	for (const row of data.rows) {
		if (!dims.has(row.key))
			dims.set(row.key, {
				key: row.key,
				name: valueLabel(data.dim, row.key, row.label, w, lang),
				swatch: paintOf(row),
			});
		if (!splits.has(row.splitKey)) {
			const name =
				row.splitKey === null
					? data.split
						? w('ins_not_known')
						: w(`ins_measure_${data.measure}`)
					: valueLabel(data.split as InsightBuilderDimension, row.splitKey, row.splitLabel, w, lang);
			splits.set(row.splitKey, name);
		}
	}
	const dimKeys = [...dims.keys()];
	const splitKeys = [...splits.keys()];
	const values = splitKeys.map(() => dimKeys.map(() => 0));
	for (const row of data.rows)
		(values[splitKeys.indexOf(row.splitKey)] as number[])[dimKeys.indexOf(row.key)] = row.value;
	return {
		dims: [...dims.values()],
		splits: splitKeys.map((key) => ({ key, name: splits.get(key) as string })),
		values,
	};
}

/** The sentence under the chart: what was built, in words. */
export function builderSentence(w: Words, choice: Omit<BuilderChoice, 'type'>, dates: string): string {
	return w('ins_b1_sentence', {
		measure: w(`ins_measure_${choice.measure}`),
		dim: w(`ins_dim_${choice.dim}`).toLowerCase(),
		split: choice.split ? w('ins_b1_split_part', { split: w(`ins_dim_${choice.split}`).toLowerCase() }) : '',
		dates: dates.toLowerCase(),
	});
}

const MORPH = { enabled: true, divideShape: 'clone' };

/** The builder's picture for any allowed choice. Every type keeps the same series ids, so a change of type morphs. */
export function builderOption(
	t: ChartTokens,
	w: Words,
	choice: BuilderChoice,
	data: InsightBreakdownResponse,
	lang: string,
	size: readonly [number, number],
): Option {
	const cube = toCube(w, data, lang);
	const show = (value: number) => measureText(choice.measure, value);
	if (choice.type === 'tiles') {
		const option = tileMap(t, w, data.rows, size, null, lang);
		(option['tooltip'] as Option)['formatter'] = (p: { data: { full: string; real: number } }) =>
			`<b>${escapeHtml(p.data.full)}</b><br>${escapeHtml(show(p.data.real))}`;
		return option;
	}
	const colours = palette(
		cube.dims.map((dim) => dim.key),
		t,
	);
	if (choice.type === 'donut' || choice.type === 'treemap') {
		const pieces = cube.dims.map((dim, index) => ({
			name: dim.name,
			value: (cube.values[0] as number[])[index],
			itemStyle: { color: dim.swatch ?? colours.get(dim.key) },
		}));
		const series =
			choice.type === 'donut'
				? {
						id: 'b0',
						type: 'pie',
						radius: ['44%', '74%'],
						itemStyle: { borderColor: t.surface, borderWidth: 2, borderRadius: 4 },
						label: { color: t.ink2, fontSize: 11 },
						labelLine: { lineStyle: { color: t.axis } },
						data: pieces,
						universalTransition: MORPH,
					}
				: {
						id: 'b0',
						type: 'treemap',
						roam: false,
						nodeClick: false,
						breadcrumb: { show: false },
						top: 0,
						left: 0,
						right: 0,
						bottom: 0,
						itemStyle: { borderColor: t.surface, borderWidth: 2 },
						label: { color: '#fff', fontSize: 11 },
						data: pieces,
						universalTransition: MORPH,
					};
		return base(t, {
			tooltip: tip(t, {
				trigger: 'item',
				formatter: (p: { color: Paint; name: string; value: number }) => tipRow(p.color, p.name, show(p.value)),
			}),
			series: [series],
		});
	}
	if (choice.type === 'heatmap') {
		const cells = cube.values.flatMap((row, y) => row.map((value, x) => [x, y, value]));
		const max = Math.max(1, ...cells.map((cell) => cell[2] as number));
		return base(t, {
			grid: { left: 4, right: 8, top: 4, bottom: 4, containLabel: true },
			tooltip: tip(t, {
				trigger: 'item',
				formatter: (p: { value: [number, number, number] }) =>
					`<b>${escapeHtml(`${(cube.dims[p.value[0]] as Cube['dims'][number]).name} · ${(cube.splits[p.value[1]] as Cube['splits'][number]).name}`)}</b><br>${escapeHtml(show(p.value[2]))}`,
			}),
			xAxis: categoryAxis(t, {
				data: cube.dims.map((dim) => dim.name),
				axisLabel: { color: t.muted, fontSize: 10, interval: 0, rotate: cube.dims.length > 6 ? 30 : 0 },
			}),
			yAxis: categoryAxis(t, {
				data: cube.splits.map((split) => split.name),
				axisLabel: { color: t.ink2, fontSize: 10 },
			}),
			visualMap: { show: false, min: 0, max, inRange: { color: [t.q[0], t.q[2], t.q[4], t.q[6]] } },
			series: [
				{
					id: 'b0',
					type: 'heatmap',
					data: cells,
					itemStyle: { borderColor: t.surface, borderWidth: 2, borderRadius: 3 },
					label: {
						show: cells.length <= 40,
						fontSize: 9,
						color: t.ink,
						textBorderColor: t.surface,
						textBorderWidth: 2,
						formatter: (p: { value: [number, number, number] }) =>
							measureText(choice.measure, p.value[2], true),
					},
					universalTransition: MORPH,
				},
			],
		});
	}
	const lines = choice.type === 'line' || choice.type === 'area';
	const stacked =
		choice.type === 'stacked' || choice.type === 'pct' || (choice.type === 'area' && choice.split !== null);
	const across = !lines && cube.dims.length > 6 && !TIME_DIMENSIONS.includes(choice.dim);
	const totals = cube.dims.map((_, index) => cube.values.reduce((total, row) => total + (row[index] as number), 0));
	const splitColours = palette(
		cube.splits.map((split) => String(split.key)),
		t,
	);
	const ownColours = choice.split === null && choice.type === 'bar';
	const flat = choice.type === 'stacked' || choice.type === 'pct';
	const series = cube.splits.map((split, j) => ({
		id: `b${j}`,
		name: split.name,
		type: lines ? 'line' : 'bar',
		stack: stacked ? 'all' : undefined,
		smooth: 0.25,
		symbolSize: 6,
		areaStyle: choice.type === 'area' ? { opacity: choice.split === null ? 0.18 : 0.75 } : undefined,
		barMaxWidth: 36,
		lineStyle: { width: 2 },
		itemStyle: {
			color: choice.split === null ? t.s[0] : splitColours.get(String(split.key)),
			borderRadius: flat ? 0 : across ? [0, 4, 4, 0] : [4, 4, 0, 0],
			borderColor: flat ? t.surface : undefined,
			borderWidth: flat ? 1 : 0,
		},
		data: (cube.values[j] as number[]).map((value, i) => {
			const dim = cube.dims[i] as Cube['dims'][number];
			const itemStyle = ownColours
				? { color: dim.swatch ?? colours.get(dim.key), borderColor: t.axis, borderWidth: dim.swatch ? 1 : 0 }
				: undefined;
			return {
				value: choice.type === 'pct' ? (totals[i] ? (value / (totals[i] as number)) * 100 : 0) : value,
				name: dim.name,
				itemStyle,
			};
		}),
		universalTransition: MORPH,
	}));
	const tipText = (value: number) => (choice.type === 'pct' ? `${value.toFixed(1)}%` : show(value));
	const groupAxis = categoryAxis(t, {
		data: cube.dims.map((dim) => dim.name),
		boundaryGap: !lines,
		inverse: across,
		axisLabel: {
			color: t.muted,
			fontSize: 10,
			interval: 0,
			rotate: !across && cube.dims.length > 6 ? 30 : 0,
			hideOverlap: true,
		},
	});
	const figureAxis = valueAxis(t, {
		max: choice.type === 'pct' ? 100 : undefined,
		// Every figure is written whole, so ticks are whole too: tiny figures never read "₹0, ₹0, ₹1, ₹1".
		minInterval: 1,
		axisLabel: {
			color: t.muted,
			fontSize: 10,
			formatter: (value: number) =>
				choice.type === 'pct' ? `${value}%` : measureText(choice.measure, value, true),
		},
	});
	return base(t, {
		tooltip: tip(t, {
			trigger: lines ? 'axis' : 'item',
			formatter: (raw: Params | Params[]) => {
				const params = ([] as Params[]).concat(raw);
				return `<b>${escapeHtml((params[0] as Params).name)}</b>${params.map((p) => tipRow(p.color, p.seriesName, tipText(p.value))).join('')}`;
			},
		}),
		legend: choice.split === null ? undefined : legend(t, { type: 'scroll' }),
		grid: { left: 4, right: 10, top: choice.split === null ? 12 : 30, bottom: 4, containLabel: true },
		xAxis: across ? figureAxis : groupAxis,
		yAxis: across ? groupAxis : figureAxis,
		series,
	});
}

/** Figures indexed to the first period that has something in it: that period is 100, the ones before it are blank. */
export function indexValues(values: readonly number[]): Array<number | null> {
	const start = values.findIndex((value) => value !== 0);
	if (start < 0) return values.map(() => null);
	const base = values[start] as number;
	return values.map((value, index) => (index < start ? null : Math.round((value / base) * 1000) / 10));
}

/** Each group's figure with every split added together. */
function totalsOf(data: InsightBreakdownResponse): Map<string, number> {
	const out = new Map<string, number>();
	for (const row of data.rows) out.set(row.key, (out.get(row.key) ?? 0) + row.value);
	return out;
}

/**
 * Two numbers on one chart, each as a share of its own first period ("100 = the first month"): one scale for
 * both, so the lines cross or not for what the numbers did, never for where two scales start.
 */
export function indexedOption(
	t: ChartTokens,
	w: Words,
	choice: { dim: InsightBuilderDimension; measure: InsightBuilderMeasure; second: InsightBuilderMeasure },
	first: InsightBreakdownResponse,
	second: InsightBreakdownResponse,
	lang: string,
): Option {
	const parts = [
		{ measure: choice.measure, totals: totalsOf(first) },
		{ measure: choice.second, totals: totalsOf(second) },
	];
	const keys = [...new Set(parts.flatMap((part) => [...part.totals.keys()]))].sort((a, b) =>
		a.localeCompare(b, 'en', { numeric: true }),
	);
	const names = keys.map((key) => valueLabel(choice.dim, key, null, w, lang));
	const series = parts.map((part, index) => {
		const real = keys.map((key) => part.totals.get(key) ?? 0);
		const indexed = indexValues(real);
		return {
			id: `b${index}`,
			name: w(`ins_measure_${part.measure}`),
			type: 'line',
			smooth: 0.25,
			symbolSize: 6,
			lineStyle: { width: 2 },
			itemStyle: { color: t.s[index] },
			data: indexed.map((value, at) => ({ value, name: names[at], real: real[at], measure: part.measure })),
			markLine:
				index === 0
					? {
							silent: true,
							symbol: 'none',
							lineStyle: { color: t.axis, type: 'dashed' },
							label: { color: t.muted, formatter: '100' },
							data: [{ yAxis: 100 }],
						}
					: undefined,
		};
	});
	return base(t, {
		tooltip: tip(t, {
			trigger: 'axis',
			formatter: (raw: IndexedParams | IndexedParams[]) => {
				const params = ([] as IndexedParams[]).concat(raw);
				return `<b>${escapeHtml((params[0] as IndexedParams).name)}</b>${params
					.map((p) =>
						tipRow(
							p.color,
							p.seriesName,
							`${p.value === null ? '–' : p.value.toFixed(1)} · ${measureText(p.data.measure, p.data.real)}`,
						),
					)
					.join('')}`;
			},
		}),
		legend: legend(t, { type: 'scroll' }),
		// Room on the right for the last period's name and the 100 line's own label.
		grid: { left: 4, right: 34, top: 30, bottom: 4, containLabel: true },
		xAxis: categoryAxis(t, {
			data: names,
			boundaryGap: false,
			axisLabel: { color: t.muted, fontSize: 10, interval: 0, hideOverlap: true },
		}),
		yAxis: valueAxis(t, { scale: true, axisLabel: { color: t.muted, fontSize: 10 } }),
		series,
	});
}

interface IndexedParams {
	name: string;
	color: string;
	seriesName: string;
	value: number | null;
	data: { real: number; measure: InsightBuilderMeasure };
}

interface Params {
	name: string;
	color: Paint;
	seriesName: string;
	value: number;
}
