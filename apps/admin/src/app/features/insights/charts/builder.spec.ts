import { describe, expect, it } from 'vitest';

import { paintOf, palette, tipRow, type Words } from './base';
import {
	allowedTypes,
	builderOption,
	builderSentence,
	indexedOption,
	indexValues,
	measureText,
	recommendedType,
	toCube,
	valueLabel,
} from './builder';

import type { ChartTokens } from '@core/insights/chart-tokens';
import type {
	InsightBreakdownResponse,
	InsightBreakdownRow,
	InsightChartType,
	InsightMeasure,
} from '@saha-textile/contracts';

const t: ChartTokens = {
	font: 'Test Sans',
	ink: '#111111',
	ink2: '#222222',
	muted: '#333333',
	axis: '#444444',
	grid: '#555555',
	surface: '#ffffff',
	ghost: '#999999',
	band: 'rgba(1, 2, 3, 0.1)',
	ok: '#00aa00',
	bad: '#aa0000',
	s: ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'],
	q: ['#cde2fb', '#9ec5f4', '#6da7ec', '#3987e5', '#256abf', '#184f95', '#0d366b'],
	good: '#0ca30c',
	warn: '#fab219',
	serious: '#ec835a',
	critical: '#d03b3b',
	patterns: false,
};

type Callable = (...args: unknown[]) => unknown;

/** The value at a dotted path inside an option, such as `series.0.label.formatter`. */
function at(option: unknown, path: string): unknown {
	return path.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], option);
}

/** The function at a dotted path, to call it the way ECharts does. */
function fn(option: unknown, path: string): Callable {
	const found = at(option, path);
	expect(typeof found).toBe('function');
	return found as Callable;
}

/** Words that know only the keys given; any other key comes back as itself, with its values. */
function words(found: Record<string, string> = {}): Words {
	return (key, params) =>
		found[key] ??
		(params
			? `${key}(${Object.entries(params)
					.map(([name, value]) => `${name}=${String(value)}`)
					.join(', ')})`
			: key);
}

const w = words({
	ins_month_10: 'Oct',
	ins_month_11: 'Nov',
	ins_market_india: 'India',
	ins_market_abroad: 'Abroad',
	ins_measure_sales: 'Sales',
	ins_dim_kind: 'Kind',
	ins_dim_market: 'Market',
});

const frame = { range: { from: '2026-11-01', to: '2026-11-30' }, compareRange: null, refreshedAt: null };

function row(key: string, value: number, extra: Partial<InsightBreakdownRow> = {}): InsightBreakdownRow {
	return { key, label: key, splitKey: null, splitLabel: null, value, compareValue: null, ...extra };
}

function answer(
	dim: InsightBreakdownResponse['dim'],
	split: InsightBreakdownResponse['split'],
	rows: InsightBreakdownRow[],
	measure: InsightBreakdownResponse['measure'] = 'sales',
): InsightBreakdownResponse {
	return { ...frame, measure, dim, split, rows, total: rows.reduce((total, item) => total + item.value, 0) };
}

/** Two kinds, one with its own swatch. */
const kinds = answer('kind', null, [
	row('k1', 100, { label: { en: 'Banarasi', bn: 'বেনারসি' }, swatch: '#aa0000' }),
	row('k2', 50, { label: 'Tant' }),
]);

/** Two kinds split by market: India and abroad. */
const split = answer('kind', 'market', [
	row('k1', 100, { label: 'Banarasi', splitKey: 'india' }),
	row('k2', 50, { label: 'Tant', splitKey: 'india' }),
	row('k1', 30, { label: 'Banarasi', splitKey: 'abroad' }),
	row('k3', 0, { label: 'Jamdani', splitKey: 'india' }),
]);

/** Seven kinds, enough to lay bars across. */
const seven = answer(
	'kind',
	null,
	Array.from({ length: 7 }, (_, index) => row(`k${index}`, (index + 1) * 10)),
);

function option(type: InsightChartType, data: InsightBreakdownResponse, measure: InsightMeasure = 'sales') {
	return builderOption(t, w, { measure, dim: data.dim, split: data.split, type }, data, 'en', [900, 700]);
}

describe('measureText', () => {
	it('writes a margin share as a whole percentage', () => {
		expect(measureText('marginPct', 23.6)).toBe('24%');
	});

	it.each<InsightMeasure>(['sales', 'aov', 'discounts', 'gst', 'margin', 'cost'])(
		'writes %s in rupees, short when asked',
		(measure) => {
			expect(measureText(measure, 460_000)).toBe('₹4,60,000');
			expect(measureText(measure, 460_000, true)).toBe('₹4.6 L');
		},
	);

	it('writes counted measures as plain numbers', () => {
		expect(measureText('orders', 1234)).toBe('1,234');
		expect(measureText('pieces', 1234, true)).toBe('1,234');
	});
});

describe('valueLabel', () => {
	it('names an unknown group', () => {
		expect(valueLabel('kind', 'null', null, w, 'en')).toBe('ins_not_known');
	});

	it('names a time group by its date', () => {
		expect(valueLabel('month', '2026-11', null, w, 'en')).toBe('Nov 26');
		expect(valueLabel('hour', '9', null, w, 'en')).toBe('09:00');
	});

	it('names worded groups from the translation files, keeping the key when there is no word', () => {
		const known = words({
			ins_payment_upi: 'UPI',
			ins_customer_new: 'New',
			ins_channel_web: 'Website',
			ins_band_under_1500: 'Under ₹1,500',
		});
		expect(valueLabel('payment', 'upi', null, known, 'en')).toBe('UPI');
		expect(valueLabel('payment', 'paytm', null, known, 'en')).toBe('paytm');
		expect(valueLabel('market', 'india', null, w, 'en')).toBe('India');
		expect(valueLabel('customerType', 'new', null, known, 'en')).toBe('New');
		expect(valueLabel('channel', 'web', null, known, 'en')).toBe('Website');
		expect(valueLabel('priceBand', 'under_1500', null, known, 'en')).toBe('Under ₹1,500');
	});

	it('names a country in the page language', () => {
		expect(valueLabel('country', 'US', null, w, 'en')).toBe('United States');
	});

	it("uses the shop's own name, or the key when there is none", () => {
		expect(valueLabel('kind', 'k1', { en: 'Banarasi', bn: 'বেনারসি' }, w, 'bn')).toBe('বেনারসি');
		expect(valueLabel('state', 'WB', 'West Bengal', w, 'en')).toBe('West Bengal');
		expect(valueLabel('kind', 'k1', null, w, 'en')).toBe('k1');
	});
});

describe('allowedTypes', () => {
	it('allows a pie and a treemap of a plain count by kind with few groups', () => {
		expect(allowedTypes({ measure: 'sales', dim: 'kind', split: null }, 5)).toEqual({
			bar: true,
			grouped: false,
			stacked: false,
			pct: false,
			line: true,
			area: true,
			donut: true,
			treemap: true,
			heatmap: false,
			tiles: false,
			table: true,
		});
	});

	it('refuses a pie of more than nine groups', () => {
		expect(allowedTypes({ measure: 'sales', dim: 'kind', split: null }, 10).donut).toBe(false);
	});

	it('refuses areas, pies and treemaps of an average', () => {
		const types = allowedTypes({ measure: 'aov', dim: 'kind', split: null }, 3);
		expect(types.area).toBe(false);
		expect(types.donut).toBe(false);
		expect(types.treemap).toBe(false);
	});

	it('refuses pies and treemaps over time', () => {
		const types = allowedTypes({ measure: 'sales', dim: 'month', split: null }, 3);
		expect(types.donut).toBe(false);
		expect(types.treemap).toBe(false);
		expect(types.area).toBe(true);
	});

	it('allows grouped, stacked, share and heat charts once split, but no pie', () => {
		const types = allowedTypes({ measure: 'sales', dim: 'kind', split: 'market' }, 3);
		expect(types.grouped).toBe(true);
		expect(types.stacked).toBe(true);
		expect(types.pct).toBe(true);
		expect(types.heatmap).toBe(true);
		expect(types.donut).toBe(false);
	});

	it('never stacks percentages', () => {
		const types = allowedTypes({ measure: 'marginPct', dim: 'kind', split: 'market' }, 3);
		expect(types.grouped).toBe(true);
		expect(types.stacked).toBe(false);
		expect(types.pct).toBe(false);
	});

	it('draws the tile map only for States without a split', () => {
		expect(allowedTypes({ measure: 'sales', dim: 'state', split: null }, 3).tiles).toBe(true);
		expect(allowedTypes({ measure: 'sales', dim: 'state', split: 'market' }, 3).tiles).toBe(false);
	});
});

describe('recommendedType', () => {
	it('suggests the tile map for States', () => {
		expect(recommendedType({ measure: 'sales', dim: 'state', split: null })).toBe('tiles');
		expect(recommendedType({ measure: 'sales', dim: 'state', split: 'market' })).toBe('stacked');
	});

	it('suggests an area, stacked area or lines over time', () => {
		expect(recommendedType({ measure: 'sales', dim: 'month', split: null })).toBe('area');
		expect(recommendedType({ measure: 'sales', dim: 'month', split: 'market' })).toBe('stacked');
		expect(recommendedType({ measure: 'aov', dim: 'week', split: 'market' })).toBe('line');
	});

	it('suggests bars, grouped for averages and stacked for counts', () => {
		expect(recommendedType({ measure: 'sales', dim: 'kind', split: null })).toBe('bar');
		expect(recommendedType({ measure: 'sales', dim: 'kind', split: 'market' })).toBe('stacked');
		expect(recommendedType({ measure: 'marginPct', dim: 'kind', split: 'market' })).toBe('grouped');
	});
});

describe('toCube', () => {
	it('lays out groups across and splits down, with nothing where a pair is missing', () => {
		const data = answer('kind', 'market', [
			row('k1', 100, { label: { en: 'Banarasi' }, splitKey: 'india', swatch: '#aa0000' }),
			row('k2', 50, { label: 'Tant', splitKey: 'india' }),
			row('k1', 30, { splitKey: 'abroad' }),
			row('k2', 5, { splitKey: null }),
		]);
		expect(toCube(w, data, 'en')).toEqual({
			dims: [
				{ key: 'k1', name: 'Banarasi', swatch: '#aa0000' },
				{ key: 'k2', name: 'Tant', swatch: null },
			],
			splits: [
				{ key: 'india', name: 'India' },
				{ key: 'abroad', name: 'Abroad' },
				{ key: null, name: 'ins_not_known' },
			],
			values: [
				[100, 50],
				[30, 0],
				[0, 5],
			],
		});
	});

	it('names the only split after the measure when nothing splits', () => {
		expect(toCube(w, kinds, 'bn').splits).toEqual([{ key: null, name: 'Sales' }]);
		expect(toCube(w, kinds, 'bn').dims[0]?.name).toBe('বেনারসি');
	});
});

describe('builderSentence', () => {
	it('says what was built, with the split when there is one', () => {
		expect(builderSentence(w, { measure: 'sales', dim: 'kind', split: 'market' }, 'Last 30 Days')).toBe(
			'ins_b1_sentence(measure=Sales, dim=kind, split=ins_b1_split_part(split=market), dates=last 30 days)',
		);
		expect(builderSentence(w, { measure: 'sales', dim: 'kind', split: null }, 'This Month')).toBe(
			'ins_b1_sentence(measure=Sales, dim=kind, split=, dates=this month)',
		);
	});
});

describe('builderOption: tiles', () => {
	it('draws the tile map and tells the figure the way the measure reads', () => {
		const data = answer('state', null, [row('WB', 460_000, { label: 'West Bengal' }), row('DL', 1000)]);
		const tiles = option('tiles', data);
		expect(at(tiles, 'series.0.id')).toBe('tiles');
		expect((at(tiles, 'series.0.data') as unknown[]).length).toBe(2);
		expect(fn(tiles, 'tooltip.formatter')({ data: { full: 'West & Bengal', real: 460_000 } })).toBe(
			'<b>West &amp; Bengal</b><br>₹4,60,000',
		);
		expect(fn(option('tiles', data, 'orders'), 'tooltip.formatter')({ data: { full: 'Delhi', real: 1234 } })).toBe(
			'<b>Delhi</b><br>1,234',
		);
	});
});

describe('builderOption: donut and treemap', () => {
	it('draws a donut, each kind in its swatch or its palette colour', () => {
		const donut = option('donut', kinds);
		expect(at(donut, 'series.0.id')).toBe('b0');
		expect(at(donut, 'series.0.type')).toBe('pie');
		expect(at(donut, 'series.0.data')).toEqual([
			{ name: 'Banarasi', value: 100, itemStyle: { color: '#aa0000' } },
			{ name: 'Tant', value: 50, itemStyle: { color: palette(['k1', 'k2'], t).get('k2') } },
		]);
		expect(at(donut, 'series.0.universalTransition')).toEqual({ enabled: true, divideShape: 'clone' });
	});

	it('paints a value of several colours in all of them', () => {
		const both = { swatch: '#000000', moreSwatches: ['#2e7d32'] };
		const data = { ...kinds, rows: [row('black-green', 9, both)] };
		expect(at(option('donut', data), 'series.0.data.0.itemStyle.color')).toEqual(paintOf(both));
	});

	it('draws a treemap of the same pieces with the same id, so a change of type morphs', () => {
		const treemap = option('treemap', kinds);
		expect(at(treemap, 'series.0.id')).toBe('b0');
		expect(at(treemap, 'series.0.type')).toBe('treemap');
		expect(at(treemap, 'series.0.data')).toEqual(at(option('donut', kinds), 'series.0.data'));
	});

	it('tells the figure in the tooltip', () => {
		expect(
			fn(option('donut', kinds), 'tooltip.formatter')({ color: '#abcdef', name: 'Banarasi', value: 100 }),
		).toBe(tipRow('#abcdef', 'Banarasi', '₹100'));
	});
});

describe('builderOption: heatmap', () => {
	it('places every cell and scales the colour to the biggest', () => {
		const heat = option('heatmap', split);
		expect(at(heat, 'series.0.data')).toEqual([
			[0, 0, 100],
			[1, 0, 50],
			[2, 0, 0],
			[0, 1, 30],
			[1, 1, 0],
			[2, 1, 0],
		]);
		expect(at(heat, 'visualMap.max')).toBe(100);
		expect(at(heat, 'xAxis.data')).toEqual(['Banarasi', 'Tant', 'Jamdani']);
		expect(at(heat, 'yAxis.data')).toEqual(['India', 'Abroad']);
		expect(at(heat, 'xAxis.axisLabel.rotate')).toBe(0);
		expect(at(heat, 'series.0.label.show')).toBe(true);
	});

	it('names the pair in the tooltip and writes short figures in the cells', () => {
		const heat = option('heatmap', split);
		expect(fn(heat, 'tooltip.formatter')({ value: [1, 0, 50] })).toBe('<b>Tant · India</b><br>₹50');
		expect(fn(heat, 'series.0.label.formatter')({ value: [0, 0, 460_000] })).toBe('₹4.6 L');
	});

	it('tilts long axes and hides cell labels when there are too many cells', () => {
		const many = answer(
			'kind',
			'market',
			Array.from({ length: 7 }, (_, x) =>
				Array.from({ length: 6 }, (__, y) => row(`k${x}`, 0, { splitKey: `m${y}` })),
			).flat(),
		);
		const heat = option('heatmap', many);
		expect(at(heat, 'xAxis.axisLabel.rotate')).toBe(30);
		expect(at(heat, 'series.0.label.show')).toBe(false);
		expect(at(heat, 'visualMap.max')).toBe(1);
	});
});

describe('builderOption: bar without a split', () => {
	it('paints each bar in its kind colour, rounded on top, without a legend', () => {
		const bar = option('bar', kinds);
		expect(at(bar, 'series.0.id')).toBe('b0');
		expect(at(bar, 'series.0.name')).toBe('Sales');
		expect(at(bar, 'series.0.type')).toBe('bar');
		expect(at(bar, 'series.0.stack')).toBeUndefined();
		expect(at(bar, 'series.0.areaStyle')).toBeUndefined();
		expect(at(bar, 'series.0.itemStyle')).toEqual({
			color: t.s[0],
			borderRadius: [4, 4, 0, 0],
			borderColor: undefined,
			borderWidth: 0,
		});
		expect(at(bar, 'series.0.data')).toEqual([
			{ value: 100, name: 'Banarasi', itemStyle: { color: '#aa0000', borderColor: t.axis, borderWidth: 1 } },
			{
				value: 50,
				name: 'Tant',
				itemStyle: { color: palette(['k1', 'k2'], t).get('k2'), borderColor: t.axis, borderWidth: 0 },
			},
		]);
		expect(at(bar, 'legend')).toBeUndefined();
		expect(at(bar, 'grid.top')).toBe(12);
		expect(at(bar, 'tooltip.trigger')).toBe('item');
		expect(at(bar, 'xAxis.type')).toBe('category');
		expect(at(bar, 'xAxis.boundaryGap')).toBe(true);
		expect(at(bar, 'yAxis.type')).toBe('value');
		expect(at(bar, 'yAxis.max')).toBeUndefined();
		expect(at(bar, 'yAxis.minInterval')).toBe(1);
	});

	it('writes short figures on the axis and the full figure in the tooltip', () => {
		const bar = option('bar', kinds);
		expect(fn(bar, 'yAxis.axisLabel.formatter')(460_000)).toBe('₹4.6 L');
		expect(
			fn(bar, 'tooltip.formatter')({ name: 'Banarasi', color: '#abcdef', seriesName: 'Sales', value: 100 }),
		).toBe(`<b>Banarasi</b>${tipRow('#abcdef', 'Sales', '₹100')}`);
	});

	it('lays many groups across, biggest first, rounded on the right', () => {
		const across = option('bar', seven);
		expect(at(across, 'xAxis.type')).toBe('value');
		expect(at(across, 'yAxis.type')).toBe('category');
		expect(at(across, 'yAxis.inverse')).toBe(true);
		expect(at(across, 'yAxis.axisLabel.rotate')).toBe(0);
		expect(at(across, 'series.0.itemStyle.borderRadius')).toEqual([0, 4, 4, 0]);
	});

	it('keeps many time groups upright and tilts their names', () => {
		const days = answer(
			'day',
			null,
			Array.from({ length: 7 }, (_, index) => row(`2026-11-0${index + 1}`, 10)),
		);
		const bar = option('bar', days);
		expect(at(bar, 'xAxis.type')).toBe('category');
		expect(at(bar, 'xAxis.axisLabel.rotate')).toBe(30);
		expect(at(bar, 'xAxis.data.0')).toBe('1 Nov');
	});
});

describe('builderOption: grouped, stacked and share bars', () => {
	it('groups the splits side by side in their own colours, with a legend', () => {
		const grouped = option('grouped', split);
		const colours = palette(['india', 'abroad'], t);
		expect(at(grouped, 'series.0.name')).toBe('India');
		expect(at(grouped, 'series.0.itemStyle.color')).toBe(colours.get('india'));
		expect(at(grouped, 'series.1.itemStyle.color')).toBe(colours.get('abroad'));
		expect(at(grouped, 'series.0.stack')).toBeUndefined();
		expect(at(grouped, 'series.0.data.0')).toEqual({ value: 100, name: 'Banarasi', itemStyle: undefined });
		expect(at(grouped, 'legend.type')).toBe('scroll');
		expect(at(grouped, 'grid.top')).toBe(30);
	});

	it('stacks the splits flat with a thin border', () => {
		const stacked = option('stacked', split);
		expect(at(stacked, 'series.0.stack')).toBe('all');
		expect(at(stacked, 'series.0.itemStyle')).toMatchObject({
			borderRadius: 0,
			borderColor: t.surface,
			borderWidth: 1,
		});
		expect(at(stacked, 'series.1.data.0.value')).toBe(30);
	});

	it('turns each group into shares of a hundred, with nothing for an empty group', () => {
		const pct = option('pct', split);
		expect(at(pct, 'series.0.stack')).toBe('all');
		expect(at(pct, 'series.0.data.0.value')).toBeCloseTo((100 / 130) * 100);
		expect(at(pct, 'series.1.data.0.value')).toBeCloseTo((30 / 130) * 100);
		expect(at(pct, 'series.0.data.1.value')).toBe(100);
		expect(at(pct, 'series.0.data.2.value')).toBe(0);
		expect(at(pct, 'yAxis.max')).toBe(100);
		expect(fn(pct, 'yAxis.axisLabel.formatter')(40)).toBe('40%');
		expect(
			fn(pct, 'tooltip.formatter')({ name: 'Banarasi', color: '#abcdef', seriesName: 'India', value: 76.92 }),
		).toBe(`<b>Banarasi</b>${tipRow('#abcdef', 'India', '76.9%')}`);
	});
});

describe('builderOption: line and area', () => {
	const months = answer('month', 'market', [
		row('2026-10', 100, { splitKey: 'india' }),
		row('2026-11', 120, { splitKey: 'india' }),
		row('2026-11', 40, { splitKey: 'abroad' }),
	]);

	it('draws lines on an axis tooltip, edge to edge', () => {
		const line = option('line', months);
		expect(at(line, 'series.0.type')).toBe('line');
		expect(at(line, 'series.0.stack')).toBeUndefined();
		expect(at(line, 'series.0.areaStyle')).toBeUndefined();
		expect(at(line, 'tooltip.trigger')).toBe('axis');
		expect(at(line, 'xAxis.boundaryGap')).toBe(false);
		expect(at(line, 'xAxis.data')).toEqual(['Oct 26', 'Nov 26']);
		const html = fn(
			line,
			'tooltip.formatter',
		)([
			{ name: 'Nov 26', color: '#aaaaaa', seriesName: 'India', value: 120 },
			{ name: 'Nov 26', color: '#bbbbbb', seriesName: 'Abroad', value: 40 },
		]);
		expect(html).toBe(`<b>Nov 26</b>${tipRow('#aaaaaa', 'India', '₹120')}${tipRow('#bbbbbb', 'Abroad', '₹40')}`);
	});

	it('keeps many groups upright for lines and tilts their names', () => {
		expect(at(option('line', seven), 'xAxis.type')).toBe('category');
		expect(at(option('line', seven), 'xAxis.axisLabel.rotate')).toBe(30);
	});

	it('stacks split areas strongly and fills a single area faintly', () => {
		const stacked = option('area', months);
		expect(at(stacked, 'series.0.stack')).toBe('all');
		expect(at(stacked, 'series.0.areaStyle')).toEqual({ opacity: 0.75 });
		const single = option('area', answer('month', null, [row('2026-10', 100), row('2026-11', 120)]));
		expect(at(single, 'series.0.stack')).toBeUndefined();
		expect(at(single, 'series.0.areaStyle')).toEqual({ opacity: 0.18 });
		expect(at(single, 'series.0.itemStyle.color')).toBe(t.s[0]);
		expect(at(single, 'series.0.data.0.itemStyle')).toBeUndefined();
	});
});

describe('the other sources', () => {
	it('reads their money as rupees and their pieces as counts', () => {
		for (const measure of ['returnedValue', 'stockValue', 'purchaseSpend', 'runningCost'] as const)
			expect(measureText(measure, 1500)).toBe('₹1,500');
		for (const measure of ['returnedPieces', 'stockPieces', 'purchasePieces'] as const)
			expect(measureText(measure, 1500)).toBe('1,500');
	});

	it('words a return reason and a time on the shelf, and leaves a place or a ledger as named', () => {
		const known = words({ ins_reason_wrong_item: 'Wrong item', ins_stockage_0_30: 'Up to 30 days' });
		expect(valueLabel('reason', 'wrong_item', null, known, 'en')).toBe('Wrong item');
		expect(valueLabel('ageBand', '0_30', null, known, 'en')).toBe('Up to 30 days');
		expect(valueLabel('reason', 'odd', null, known, 'en')).toBe('odd');
		expect(valueLabel('location', 'l1', { en: 'Shop' }, known, 'en')).toBe('Shop');
		expect(valueLabel('ledger', 'g1', 'Rent', known, 'en')).toBe('Rent');
	});

	it('gives a split by a source dimension its own name', () => {
		const stock = answer(
			'kind',
			'location',
			[row('k1', 3, { splitKey: 'l1', splitLabel: { en: 'Shop' } })],
			'sales',
		);
		expect(toCube(w, stock, 'en').splits.map((item) => item.name)).toEqual(['Shop']);
	});
});

describe('100 = the first period', () => {
	it('indexes a figure to its first period with something in it, blank before', () => {
		expect(indexValues([50, 100, 25])).toEqual([100, 200, 50]);
		expect(indexValues([0, 40, 60])).toEqual([null, 100, 150]);
		expect(indexValues([0, 0])).toEqual([null, null]);
		expect(indexValues([3, 1])).toEqual([100, 33.3]);
	});

	const first = answer('month', null, [row('2026-10', 100), row('2026-11', 150)], 'sales');
	const second = answer('month', null, [row('2026-11', 8), row('2026-12', 4)], 'orders');
	const picture = indexedOption(t, w, { dim: 'month', measure: 'sales', second: 'orders' }, first, second, 'en');

	it('draws both numbers on one chart with one scale, over every period either one has', () => {
		expect(at(picture, 'xAxis.data')).toEqual(
			['Oct 26', 'Nov 26', 'ins_month_12(…)'].slice(0, 2).concat([expect.any(String) as never]),
		);
		expect((picture as { series: unknown[] }).series).toHaveLength(2);
		expect(at(picture, 'series.0.data.0.value')).toBe(100);
		expect(at(picture, 'series.0.data.1.value')).toBe(150);
		expect(at(picture, 'series.0.data.2.value')).toBe(0);
		expect(at(picture, 'series.1.data.0.value')).toBeNull();
		expect(at(picture, 'series.1.data.1.value')).toBe(100);
		expect(at(picture, 'series.1.data.2.value')).toBe(50);
		expect(at(picture, 'series.0.markLine.data.0.yAxis')).toBe(100);
		expect(at(picture, 'series.1.markLine')).toBeUndefined();
		expect((picture as { yAxis: unknown[] | object }).yAxis).toBeTruthy();
		// Room on the right for the last period's name and the 100 line's label.
		expect(at(picture, 'grid.right')).toBe(34);
	});

	it('says the indexed figure and the real one in the tooltip, and a dash for a blank', () => {
		const html = fn(
			picture,
			'tooltip.formatter',
		)([
			{
				name: 'Oct 26',
				color: '#aaaaaa',
				seriesName: 'Sales',
				value: 100,
				data: { real: 100, measure: 'sales' },
			},
			{
				name: 'Oct 26',
				color: '#bbbbbb',
				seriesName: 'Orders',
				value: null,
				data: { real: 0, measure: 'orders' },
			},
		]);
		expect(html).toBe(
			`<b>Oct 26</b>${tipRow('#aaaaaa', 'Sales', '100.0 · ₹100')}${tipRow('#bbbbbb', 'Orders', '– · 0')}`,
		);
		const single = fn(
			picture,
			'tooltip.formatter',
		)({ name: 'Nov 26', color: '#aaaaaa', seriesName: 'Sales', value: 150, data: { real: 150, measure: 'sales' } });
		expect(single).toBe(`<b>Nov 26</b>${tipRow('#aaaaaa', 'Sales', '150.0 · ₹150')}`);
	});
});
