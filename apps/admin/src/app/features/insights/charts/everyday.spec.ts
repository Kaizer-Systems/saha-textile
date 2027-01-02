import { describe, expect, it } from 'vitest';

import { paintOf, palette, tipRow, type Words } from './base';
import {
	abroadBars,
	ageing,
	bestSellers,
	busyHours,
	colours,
	kindRings,
	kindsByMonth,
	kindsShape,
	MONTH_KINDS,
	monthKindFigures,
	monthKindName,
	monthKinds,
	type MonthKinds,
	monthWithin,
	newReturning,
	payments,
	profitSteps,
	rising,
	salesOverTime,
	spark,
	stockOuts,
	tileMap,
	waterfall,
} from './everyday';

import type { ChartTokens } from '@core/insights/chart-tokens';
import type {
	InsightAbroadResponse,
	InsightAgeingResponse,
	InsightBreakdownRow,
	InsightMeasure,
	InsightProfitResponse,
	InsightRisingResponse,
	InsightSeriesResponse,
	InsightStockOutsResponse,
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

const w = words({ ins_month_9: 'Sep', ins_month_10: 'Oct', ins_month_11: 'Nov' });

const frame = { range: { from: '2026-11-01', to: '2026-11-30' }, compareRange: null, refreshedAt: null };

function row(key: string, value: number, extra: Partial<InsightBreakdownRow> = {}): InsightBreakdownRow {
	return { key, label: key, splitKey: null, splitLabel: null, value, compareValue: null, ...extra };
}

describe('spark', () => {
	it('draws a bare line in the colour with a faint area under it', () => {
		const option = spark(t, [3, 5, 4], '#2a78d6');
		expect(at(option, 'series.0.data')).toEqual([3, 5, 4]);
		expect(at(option, 'series.0.lineStyle.color')).toBe('#2a78d6');
		expect(at(option, 'series.0.areaStyle.color')).toBe('rgba(42, 120, 214, 0.14)');
		expect(at(option, 'tooltip.show')).toBe(false);
		expect(at(option, 'xAxis.show')).toBe(false);
	});
});

describe('salesOverTime (E2)', () => {
	function series(measure: InsightMeasure, extra: Partial<InsightSeriesResponse> = {}): InsightSeriesResponse {
		return {
			...frame,
			measure,
			granularity: 'day',
			points: [
				{ start: '2026-11-01', value: 1200 },
				{ start: '2026-11-02', value: 1500 },
			],
			comparePoints: [{ start: '2026-11-01', value: 1000 }],
			seasons: [{ id: 's1', name: { en: 'Durga Puja', bn: 'দুর্গাপূজা' }, from: '2026-11-01', to: '2026-11-05' }],
			notes: [
				{
					id: 'n1',
					day: '2026-11-02',
					text: 'Sale mail',
					by: 'Owner',
					createdAt: '2026-11-02T10:00:00.000Z',
					mine: true,
				},
			],
			...extra,
		};
	}

	it('draws this period over the grey compare line, with seasons and notes', () => {
		const option = salesOverTime(t, w, series('sales'), 'bn', 'Last year');
		expect(at(option, 'series.0.id')).toBe('cmp');
		expect(at(option, 'series.0.name')).toBe('Last year');
		expect(at(option, 'series.0.data')).toEqual([['2026-11-01', 1000]]);
		expect(at(option, 'series.1.id')).toBe('cur');
		expect(at(option, 'series.1.name')).toBe('ins_series_this_period');
		expect(at(option, 'series.1.data')).toEqual([
			['2026-11-01', 1200],
			['2026-11-02', 1500],
		]);
		expect(at(option, 'series.1.markArea.data')).toEqual([
			[{ name: 'দুর্গাপূজা', xAxis: '2026-11-01' }, { xAxis: '2026-11-05' }],
		]);
		expect(at(option, 'series.1.markLine.data')).toEqual([{ name: 'Sale mail', xAxis: '2026-11-02' }]);
		expect(fn(option, 'series.1.markLine.label.formatter')({ name: 'Sale mail' })).toBe('📌 Sale mail');
	});

	it('lists the compare line in the legend only when there is a compare range', () => {
		expect(at(salesOverTime(t, w, series('sales'), 'en', 'Last year'), 'legend.data')).toEqual([
			'ins_series_this_period',
		]);
		const compared = series('sales', { compareRange: { from: '2025-11-01', to: '2025-11-30' } });
		expect(at(salesOverTime(t, w, compared, 'en', 'Last year'), 'legend.data')).toEqual([
			'ins_series_this_period',
			'Last year',
		]);
	});

	it.each<InsightMeasure>(['sales', 'aov', 'margin', 'discounts', 'gst', 'cost'])(
		'writes %s in rupees',
		(measure) => {
			const option = salesOverTime(t, w, series(measure), 'en', 'Last year');
			expect(fn(option, 'yAxis.axisLabel.formatter')(460_000)).toBe('₹4.6 L');
			const tipText = fn(option, 'tooltip.formatter')([{ seriesId: 'cur', value: ['2026-11-01', 1200] }]);
			expect(tipText).toContain('<b>₹1,200</b>');
		},
	);

	it('writes counted measures as plain numbers', () => {
		const option = salesOverTime(t, w, series('orders'), 'en', 'Last year');
		expect(fn(option, 'yAxis.axisLabel.formatter')(460_000)).toBe('4,60,000');
		expect(fn(option, 'tooltip.formatter')([{ seriesId: 'cur', value: ['2026-11-01', 1200] }])).toBe(
			`<div class="ins-tip-head">1 Nov</div>${tipRow(t.s[0] as string, 'ins_series_this_period', '1,200')}`,
		);
	});

	it('shows nothing in the tooltip without the current point', () => {
		const formatter = fn(salesOverTime(t, w, series('sales'), 'en', 'Last year'), 'tooltip.formatter');
		expect(formatter([])).toBe('');
		expect(formatter([{ seriesId: 'cmp', value: ['2026-11-01', 1000] }])).toBe('');
	});

	it('leaves out the compare row when the compare figure is nothing', () => {
		const formatter = fn(salesOverTime(t, w, series('sales'), 'en', 'Last year'), 'tooltip.formatter');
		const html = formatter([
			{ seriesId: 'cmp', value: ['2026-11-02', 0] },
			{ seriesId: 'cur', value: ['2026-11-02', 1500] },
		]);
		expect(html).toBe(
			`<div class="ins-tip-head">2 Nov</div>${tipRow(t.s[0] as string, 'ins_series_this_period', '₹1,500')}`,
		);
	});

	it('adds the compare row and the change, up or down', () => {
		const formatter = fn(salesOverTime(t, w, series('sales'), 'en', 'Last year'), 'tooltip.formatter');
		const up = formatter([
			{ seriesId: 'cmp', value: ['2026-11-02', 1000] },
			{ seriesId: 'cur', value: ['2026-11-02', 1500] },
		]);
		expect(up).toContain(tipRow(t.ghost, 'Last year', '₹1,000'));
		expect(up).toContain('<div class="ins-tip-change up">+50%</div>');
		const down = formatter([
			{ seriesId: 'cur', value: ['2026-11-02', 800] },
			{ seriesId: 'cmp', value: ['2026-11-02', 1000] },
		]);
		expect(down).toContain('<div class="ins-tip-change down">−20%</div>');
	});
});

describe('bestSellers (E3)', () => {
	const long = {
		en: 'A very long Banarasi silk saree with zari border',
		bn: 'জরি পাড়ের একটি খুব লম্বা বেনারসি সিল্ক শাড়ি',
	};
	const rows = Array.from({ length: 11 }, (_, index) =>
		row(`p${index + 1}`, (index + 1) * 1000, {
			label: index === 10 ? long : { en: `Saree ${index + 1}`, bn: `শাড়ি ${index + 1}` },
			splitKey: index === 0 ? null : index % 2 ? 'k1' : 'k2',
			splitLabel: index % 2 ? { en: 'Banarasi', bn: 'বেনারসি' } : 'Tant',
		}),
	);

	it('keeps the ten best, smallest at the bottom of the list', () => {
		const option = bestSellers(t, w, rows, false, 'en', false);
		const data = at(option, 'series.0.data') as Array<{ value: number; name: string }>;
		expect(data).toHaveLength(10);
		expect(data.map((item) => item.value)).toEqual([
			2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10_000, 11_000,
		]);
		expect(data[0]?.name).toBe('p2');
	});

	it('colours each bar by its kind', () => {
		const option = bestSellers(t, w, rows, false, 'en', false);
		const colours = palette(['', 'k1', 'k2'], t);
		expect(at(option, 'series.0.data.0.itemStyle.color')).toBe(colours.get('k1'));
		expect(at(option, 'series.0.data.1.itemStyle.color')).toBe(colours.get('k2'));
	});

	it('shortens names more on a narrow card', () => {
		const wide = bestSellers(t, w, rows, false, 'en', false);
		const narrow = bestSellers(t, w, rows, false, 'en', true);
		expect((at(wide, 'yAxis.data.9') as string).length).toBe(32);
		expect((at(narrow, 'yAxis.data.9') as string).length).toBe(20);
		expect(at(wide, 'yAxis.axisLabel.width')).toBe(200);
		expect(at(narrow, 'yAxis.axisLabel.width')).toBe(120);
	});

	it('tells rupees in the tooltip and label, or pieces when asked', () => {
		const money = bestSellers(t, w, rows, false, 'bn', false);
		const colours = palette(['', 'k1', 'k2'], t);
		expect(fn(money, 'tooltip.formatter')({ dataIndex: 0 })).toBe(
			`<b>শাড়ি 2</b><br>বেনারসি${tipRow(colours.get('k1') as string, 'ins_sales', '₹2,000')}`,
		);
		expect(fn(money, 'series.0.label.formatter')({ value: 2000 })).toBe('₹2k');
		const pieces = bestSellers(t, w, rows, true, 'en', false);
		expect(fn(pieces, 'tooltip.formatter')({ dataIndex: 1 })).toBe(
			`<b>Saree 3</b><br>Tant${tipRow(colours.get('k2') as string, 'ins_pieces', '3,000')}`,
		);
		expect(fn(pieces, 'series.0.label.formatter')({ value: 12 })).toBe('12 ins_pcs');
	});

	it('paints a row without a kind in the colour kept for no kind', () => {
		const option = bestSellers(t, w, [row('p1', 5, { splitKey: null })], false, 'en', false);
		expect(at(option, 'series.0.data.0.itemStyle.color')).toBe(palette([''], t).get(''));
		expect(fn(option, 'tooltip.formatter')({ dataIndex: 0 })).toContain(
			tipRow(palette([''], t).get('') as string, 'ins_sales', '₹5'),
		);
	});
});

describe('rising (E4)', () => {
	const data: InsightRisingResponse = {
		previous: { from: '2026-11-03', to: '2026-11-16' },
		current: { from: '2026-11-17', to: '2026-11-30' },
		items: [
			{
				productId: 'p1',
				title: { en: 'Tant', bn: 'তাঁত' },
				kindId: null,
				previous: 10,
				current: 20,
				growth: 100,
			},
			{
				productId: 'p2',
				title: { en: 'A long Jamdani saree name for the label' },
				kindId: 'k2',
				previous: 30,
				current: 31,
				growth: 3.3,
			},
		],
	};

	it('scales to the biggest figure and highlights items rising by more than a quarter', () => {
		const option = rising(t, w, data, 'en', false);
		expect(at(option, 'yAxis.max')).toBeCloseTo(33.48);
		expect(at(option, 'xAxis.data')).toEqual(['ins_previous_two_weeks', 'ins_last_two_weeks']);
		expect(at(option, 'series.0.data')).toEqual([10, 20]);
		expect(at(option, 'series.0.lineStyle')).toEqual({ width: 2.2, color: t.s[0] });
		expect(at(option, 'series.0.endLabel.color')).toBe(t.ink);
		expect(at(option, 'series.0.endLabel.fontWeight')).toBe(600);
		expect(at(option, 'series.1.lineStyle')).toEqual({ width: 1.5, color: t.ghost });
		expect(at(option, 'series.1.endLabel.color')).toBe(t.muted);
		expect(at(option, 'series.1.endLabel.fontWeight')).toBe(400);
		expect(at(option, 'grid.right')).toBe(210);
	});

	it('labels each line with its name and growth, shorter on a narrow card', () => {
		expect(fn(rising(t, w, data, 'bn', false), 'series.0.endLabel.formatter')()).toBe('তাঁত  +100%');
		expect(fn(rising(t, w, data, 'en', false), 'series.1.endLabel.formatter')()).toBe(
			'A long Jamdani saree name f…  +3%',
		);
		const narrow = rising(t, w, data, 'en', true);
		expect(fn(narrow, 'series.1.endLabel.formatter')()).toBe('A long Jamdan…  +3%');
		expect(at(narrow, 'grid.right')).toBe(120);
	});

	it('tells both fortnights and the growth in the tooltip', () => {
		const html = fn(rising(t, w, data, 'en', false), 'tooltip.formatter')({ seriesIndex: 0 });
		expect(html).toBe(
			`<b>Tant</b>${tipRow(t.s[0] as string, 'ins_previous_two_weeks', '10 ins_pcs')}${tipRow(t.s[0] as string, 'ins_last_two_weeks', '20 ins_pcs')}<div class="ins-tip-change">+100%</div>`,
		);
	});

	it('keeps a scale when nothing rose', () => {
		expect(at(rising(t, w, { ...data, items: [] }, 'en', false), 'yAxis.max')).toBeCloseTo(1.08);
	});
});

describe('kindsShape (E5)', () => {
	const rows = [
		row('k1', 5000, { label: { en: 'Banarasi', bn: 'বেনারসি' } }),
		row('k2', 3000, { label: '' }),
		row('k3', 900),
		row('k4', 800),
		row('k5', 700),
		row('k6', 600),
	];

	it('draws a donut by default, each kind in its own colour, with the centre text', () => {
		const option = kindsShape(t, rows, 'bn', '₹11k', null);
		const colours = palette(['k1', 'k2', 'k3', 'k4', 'k5', 'k6'], t);
		expect(at(option, 'series.0.type')).toBe('pie');
		expect(at(option, 'series.0.radius')).toEqual(['46%', '74%']);
		expect(at(option, 'series.0.roseType')).toBeUndefined();
		expect(at(option, 'series.0.data.0')).toEqual({
			name: 'বেনারসি',
			key: 'k1',
			value: 5000,
			itemStyle: { color: colours.get('k1'), opacity: 1 },
		});
		expect(at(option, 'series.0.data.1.name')).toBe('k2');
		expect(at(option, 'graphic.0.style.text')).toBe('₹11k');
		expect(at(option, 'graphic.0.style.font')).toBe('600 12px Test Sans');
	});

	it('labels only the slices of five per cent or more', () => {
		const formatter = fn(kindsShape(t, rows, 'en', '', null), 'series.0.label.formatter');
		expect(formatter({ name: 'Banarasi', percent: 12.4 })).toBe('Banarasi\n12%');
		expect(formatter({ name: 'Tant', percent: 4 })).toBe('');
	});

	it('shades one parent colour, fading by rank down to a floor', () => {
		const option = kindsShape(t, rows, 'en', '', '#123456');
		expect(at(option, 'series.0.data.0.itemStyle')).toEqual({ color: '#123456', opacity: 1 });
		expect(at(option, 'series.0.data.1.itemStyle.opacity')).toBeCloseTo(0.85);
		expect(at(option, 'series.0.data.4.itemStyle.opacity')).toBeCloseTo(0.4);
		expect(at(option, 'series.0.data.5.itemStyle.opacity')).toBeCloseTo(0.4);
	});

	it('draws a rose without the centre text', () => {
		const option = kindsShape(t, rows, 'en', 'centre', null, 'rose');
		expect(at(option, 'series.0.radius')).toEqual(['14%', '76%']);
		expect(at(option, 'series.0.roseType')).toBe('area');
		expect(at(option, 'graphic')).toEqual([]);
	});

	it('draws columns with rounded tops and short rupee figures on the axis', () => {
		const option = kindsShape(t, rows, 'en', '', null, 'bar');
		expect(at(option, 'xAxis.data')).toEqual(['Banarasi', 'k2', 'k3', 'k4', 'k5', 'k6']);
		expect(at(option, 'series.0.data.0.itemStyle.borderRadius')).toEqual([4, 4, 0, 0]);
		expect(at(option, 'series.0.id')).toBe('kinds');
		expect(fn(option, 'yAxis.axisLabel.formatter')(460_000)).toBe('₹4.6 L');
	});

	it('draws a treemap of the same pieces', () => {
		const option = kindsShape(t, rows, 'en', '', null, 'treemap');
		expect(at(option, 'series.0.type')).toBe('treemap');
		expect((at(option, 'series.0.data') as unknown[]).length).toBe(6);
	});

	it('names the kind and its rupees in the tooltip', () => {
		const formatter = fn(kindsShape(t, rows, 'en', '', null, 'treemap'), 'tooltip.formatter');
		expect(formatter({ color: '#abcdef', name: 'Banarasi', value: 5000 })).toBe(
			tipRow('#abcdef', 'Banarasi', '₹5,000'),
		);
	});
});

describe('bestSellers as Share % (E3)', () => {
	const rows = [
		row('p1', 3000, { label: 'Saree 1', splitKey: 'k1', splitLabel: 'Banarasi' }),
		row('p2', 1000, { label: 'Saree 2', splitKey: 'k1', splitLabel: 'Banarasi' }),
	];

	it('draws each bar as its share of the whole, in per cent', () => {
		const option = bestSellers(t, w, rows, false, 'en', false, 8000);
		expect(at(option, 'series.0.data.0.value')).toBe(12.5);
		expect(at(option, 'series.0.data.1.value')).toBe(37.5);
		expect(fn(option, 'series.0.label.formatter')({ value: 37.5 })).toBe('37.5%');
		expect(fn(option, 'tooltip.formatter')({ dataIndex: 1 })).toContain('37.5%');
		expect(fn(option, 'tooltip.formatter')({ dataIndex: 1 })).toContain('ins_share_of_sales');
	});

	it('shows no share when the whole is nothing', () => {
		const option = bestSellers(t, w, rows, false, 'en', false, 0);
		expect(at(option, 'series.0.data.0.value')).toBe(0);
	});
});

describe('kindRings (E5)', () => {
	const types = [
		row('c1', 6000, {
			label: { en: 'Katan', bn: 'কাতান' },
			splitKey: 'k1',
			splitLabel: { en: 'Banarasi', bn: 'বেনারসি' },
		}),
		row('c2', 3000, { label: 'Tanchoi', splitKey: 'k1', splitLabel: { en: 'Banarasi', bn: 'বেনারসি' } }),
		row('c3', 4000, { label: '', splitKey: 'k2', splitLabel: '' }),
		row('c4', 100, { label: 'Loose', splitKey: null }),
	];

	it('makes a ring per kind with its types on the ring outside, in the kind colours of the other shapes', () => {
		const option = kindRings(t, types, 'bn');
		const colours = palette(['k1', 'k2', ''], t);
		expect(at(option, 'series.0.type')).toBe('sunburst');
		expect(at(option, 'series.0.id')).toBe('kinds');
		expect(at(option, 'series.0.universalTransition.enabled')).toBe(true);
		const data = at(option, 'series.0.data') as Array<{
			name: string;
			key: string;
			itemStyle: { color: string };
			children: Array<{ name: string; key: string; value: number }>;
		}>;
		expect(data.map((kind) => kind.name)).toEqual(['বেনারসি', 'k2', '']);
		expect(data[0]?.itemStyle.color).toBe(colours.get('k1'));
		expect(data[0]?.children).toEqual([
			{ name: 'কাতান', key: 'c1', value: 6000 },
			{ name: 'Tanchoi', key: 'c2', value: 3000 },
		]);
		expect(data[1]?.children[0]?.name).toBe('c3');
	});

	it('names the path and the rupees in the tooltip', () => {
		const formatter = fn(kindRings(t, types, 'en'), 'tooltip.formatter');
		expect(
			formatter({
				name: 'Katan',
				value: 6000,
				treePathInfo: [{ name: '' }, { name: 'Banarasi' }, { name: 'Katan' }],
			}),
		).toBe('<b>Banarasi › Katan</b><br>₹6,000');
		expect(formatter({ name: 'Banarasi', value: 9000 })).toBe('<b>Banarasi</b><br>₹9,000');
	});
});

describe('stockOuts (E7)', () => {
	const data: InsightStockOutsResponse = {
		from: '2026-11-01',
		to: '2026-11-30',
		items: [
			{
				productId: 'p1',
				variantId: 'v1',
				title: { en: 'Tant', bn: 'তাঁত' },
				runs: [{ from: '2026-11-03', to: '2026-11-05' }],
				missedSales: 46_000,
			},
			{
				productId: 'p2',
				variantId: 'v2',
				title: { en: 'A long Baluchari saree with a temple border' },
				runs: [],
				missedSales: 0,
			},
		],
	};

	it('places each sold-out run on the day axis', () => {
		const option = stockOuts(t, w, data, 'en', false);
		expect(at(option, 'xAxis.max')).toBe(30);
		expect(at(option, 'series.0.data')).toEqual([{ value: [0, 2, 4, '2026-11-03', '2026-11-05'] }]);
		expect(at(option, 'yAxis.1.data')).toEqual(['1× · ₹46k', '0× · ₹0']);
		expect(at(option, 'yAxis.1.name')).toBe('ins_sold_out_missed');
	});

	it('names the days on the axis and calls the last one today', () => {
		const formatter = fn(stockOuts(t, w, data, 'en', false), 'xAxis.axisLabel.formatter');
		expect(formatter(0)).toBe('1 Nov');
		expect(formatter(2)).toBe('3 Nov');
		expect(formatter(30)).toBe('ins_today');
	});

	it('shortens names more on a narrow card', () => {
		expect(at(stockOuts(t, w, data, 'bn', false), 'yAxis.0.data')).toEqual([
			'তাঁত',
			'A long Baluchari saree with…',
		]);
		expect(at(stockOuts(t, w, data, 'en', true), 'yAxis.0.data.1')).toBe('A long Baluchar…');
	});

	it('tells the run in the tooltip, and no name for a row that is not there', () => {
		const formatter = fn(stockOuts(t, w, data, 'en', false), 'tooltip.formatter');
		expect(formatter({ value: [0, 2, 4, '2026-11-03', '2026-11-05'] })).toBe(
			'<b>Tant</b><br>ins_sold_out_from_to(from=3 Nov, to=5 Nov, days=3)',
		);
		expect(formatter({ value: [5, 0, 0, '2026-11-01', '2026-11-01'] })).toBe(
			'<b></b><br>ins_sold_out_from_to(from=1 Nov, to=1 Nov, days=1)',
		);
	});

	it('draws each run as a red bar at least three pixels wide', () => {
		const render = fn(stockOuts(t, w, data, 'en', false), 'series.0.renderItem');
		const values = [0, 2, 4];
		const api = (scale: number) => ({
			value: (index: number) => values[index],
			coord: ([x, y]: [number, number]) => [x * scale, y * 10],
			size: () => [0, 20],
		});
		expect(render({}, api(10))).toEqual({
			type: 'rect',
			shape: { x: 20, y: expect.closeTo(-4.6), width: 30, height: expect.closeTo(9.2), r: 3 },
			style: { fill: t.critical },
		});
		expect(at(render({}, api(0.1)), 'shape.width')).toBe(3);
	});
});

describe('ageing (E8)', () => {
	const data: InsightAgeingResponse = {
		basis: 'cost',
		metres: false,
		rows: [{ kindId: 'k1', label: { en: 'Banarasi', bn: 'বেনারসি' }, values: [1000, 2000, 3000, 4000] }],
	};

	it('stacks the four age buckets on one ramp', () => {
		const option = ageing(t, w, data, 'bn');
		expect((at(option, 'series') as Array<{ name: string }>).map((item) => item.name)).toEqual([
			'ins_age_0_30',
			'ins_age_31_90',
			'ins_age_91_180',
			'ins_age_over_180',
		]);
		expect(at(option, 'series.0.itemStyle.color')).toBe(t.q[1]);
		expect(at(option, 'series.3.itemStyle.color')).toBe(t.q[6]);
		expect(at(option, 'series.2.data')).toEqual([3000]);
		expect(at(option, 'yAxis.data')).toEqual(['বেনারসি']);
	});

	it('writes rupees at cost, or pieces', () => {
		expect(fn(ageing(t, w, data, 'en'), 'xAxis.axisLabel.formatter')(1500)).toBe('₹1.5k');
		expect(fn(ageing(t, w, { ...data, basis: 'pieces' }, 'en'), 'xAxis.axisLabel.formatter')(1500)).toBe(
			'1,500 ins_pcs',
		);
		const fabric = ageing(t, w, { ...data, basis: 'pieces', metres: true }, 'en');
		expect(fn(fabric, 'xAxis.axisLabel.formatter')(1500)).toBe('1,500 ins_pcs_or_m');
	});

	it('lists every bucket in the tooltip under the kind', () => {
		const formatter = fn(ageing(t, w, data, 'en'), 'tooltip.formatter');
		expect(formatter([{ name: 'Banarasi', color: '#abcdef', seriesName: '0–30', value: 1000 }])).toBe(
			`<b>Banarasi</b>${tipRow('#abcdef', '0–30', '₹1k')}`,
		);
		expect(formatter([])).toBe('<b></b>');
	});
});

describe('tileMap (E9)', () => {
	const rows = [
		row('WB', 400, { label: { en: 'West Bengal', bn: 'পশ্চিমবঙ্গ' } }),
		row('DL', 100, { label: '' }),
		row('KA', -5),
		row('ZZ', 50),
	];

	it('places each known State on its tile and leaves out the rest', () => {
		const option = tileMap(t, w, rows, [900, 700], 'WB', 'bn');
		const data = at(option, 'series.0.data') as Array<Record<string, unknown>>;
		expect(data.map((tile) => tile['name'])).toEqual(['WB', 'DL', 'KA']);
		expect(data[0]).toEqual({
			value: [5, 3, 20],
			real: 400,
			name: 'WB',
			full: 'পশ্চিমবঙ্গ',
			label: { color: '#ffffff' },
			itemStyle: { borderColor: t.ink, borderWidth: 3 },
		});
		expect(data[1]?.['full']).toBe('DL');
		expect(data[1]?.['itemStyle']).toBeUndefined();
		expect(data[2]?.['value']).toEqual([2, 5, 0]);
		expect(data[2]?.['label']).toEqual({ color: '#10181b' });
		expect(at(option, 'visualMap.max')).toBe(20);
	});

	it('sizes the grid, borders and labels to the card', () => {
		const big = tileMap(t, w, rows, [1000, 700], null, 'en');
		expect(at(big, 'grid')).toEqual({ left: 50, top: 0, width: 900, height: 700 });
		expect(at(big, 'series.0.itemStyle')).toEqual({
			borderColor: t.surface,
			borderWidth: 8,
			borderRadius: expect.closeTo(14),
		});
		expect(at(big, 'series.0.label.fontSize')).toBe(12);
		const small = tileMap(t, w, rows, [90, 70], null, 'en');
		expect(at(small, 'series.0.itemStyle')).toEqual({ borderColor: t.surface, borderWidth: 2, borderRadius: 3 });
		expect(at(small, 'series.0.label.fontSize')).toBe(8);
	});

	it('labels the tile by its code and tells the full name and rupees in the tooltip', () => {
		const option = tileMap(t, w, rows, [900, 700], null, 'en');
		expect(fn(option, 'series.0.label.formatter')({ data: { name: 'WB' } })).toBe('WB');
		expect(fn(option, 'tooltip.formatter')({ data: { full: 'West Bengal', real: 400 } })).toBe(
			`<b>West Bengal</b>${tipRow(t.q[4] as string, 'ins_sales', '₹400')}`,
		);
	});

	it('keeps a scale with no States', () => {
		expect(at(tileMap(t, w, [], [900, 700], null, 'en'), 'visualMap.max')).toBe(1);
	});
});

describe('abroadBars (E9)', () => {
	const countries = ['US', 'GB', 'AE', 'CA', 'AU', 'SG', 'DE', 'FR', 'JP'];
	const data: InsightAbroadResponse = {
		...frame,
		rows: countries.map((country, index) => ({
			country,
			currency: 'USD',
			sales: (9 - index) * 1000,
			paypalFees: 100,
			markup: 50,
		})),
	};

	it('keeps the top eight countries, biggest at the top', () => {
		const option = abroadBars(t, w, data, 'en');
		expect(at(option, 'yAxis.data')).toHaveLength(8);
		expect(at(option, 'yAxis.data.0')).toBe('France');
		expect(at(option, 'yAxis.data.7')).toBe('United States');
		expect(at(option, 'series.0.data')).toEqual([2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000]);
	});

	it('tells sales, PayPal fees and the markup in the tooltip, and short rupees on the bar', () => {
		const option = abroadBars(t, w, data, 'en');
		const purple = t.s[6] as string;
		expect(fn(option, 'tooltip.formatter')({ dataIndex: 7 })).toBe(
			`<b>United States</b>${tipRow(purple, 'ins_sales', '₹9,000')}${tipRow(purple, 'ins_paypal_fees', '₹100')}${tipRow(purple, 'ins_markup_kept', '₹50')}`,
		);
		expect(fn(option, 'series.0.label.formatter')({ value: 9000 })).toBe('₹9k');
	});
});

describe('busyHours (E10)', () => {
	const rows = [row('0', 5, { splitKey: '10' }), row('6', 12, { splitKey: '21' }), row('3', 99, { splitKey: null })];

	it('places each weekday and hour, leaving out rows without an hour', () => {
		const option = busyHours(t, w, rows);
		expect(at(option, 'series.0.data')).toEqual([
			[10, 0, 5],
			[21, 6, 12],
		]);
		expect(at(option, 'visualMap.max')).toBe(12);
		expect(at(option, 'visualMap.text')).toEqual(['ins_busy', 'ins_quiet']);
	});

	it('names every third hour and every weekday', () => {
		const option = busyHours(t, w, rows);
		const hours = at(option, 'xAxis.data') as string[];
		expect(hours).toHaveLength(24);
		expect(hours.slice(0, 4)).toEqual(['ins_hour_0', '', '', 'ins_hour_3']);
		expect(at(option, 'yAxis.data.6')).toBe('ins_weekday_short_6');
	});

	it('tells the day, hour and orders in the tooltip', () => {
		expect(fn(busyHours(t, w, rows), 'tooltip.formatter')({ value: [9, 2, 7] })).toBe(
			'<b>ins_weekday_2 · 09:00</b><br>ins_orders_count(count=7)',
		);
	});

	it('keeps a scale with no orders', () => {
		expect(at(busyHours(t, w, []), 'visualMap.max')).toBe(1);
	});
});

describe('newReturning (E11)', () => {
	it('stacks first-time and returning buyers per month, with nothing for a missing month', () => {
		const option = newReturning(t, w, [
			row('2026-10', 5, { splitKey: 'new' }),
			row('2026-09', 3, { splitKey: 'returning' }),
			row('2026-10', 2, { splitKey: 'returning' }),
		]);
		expect(at(option, 'xAxis.data')).toEqual(['Sep 26', 'Oct 26']);
		expect(at(option, 'series.0.name')).toBe('ins_first_time_buyers');
		expect(at(option, 'series.0.data')).toEqual([0, 5]);
		expect(at(option, 'series.1.name')).toBe('ins_came_back_again');
		expect(at(option, 'series.1.data')).toEqual([3, 2]);
	});
});

describe('payments (E12)', () => {
	const rows = [row('upi', 7000), row('paytm', 3000)];

	it('names known gateways in words and keeps the code for the rest', () => {
		const option = payments(t, words({ ins_payment_upi: 'UPI' }), rows);
		const colours = palette(['upi', 'paytm'], t);
		expect(at(option, 'series.0.data')).toEqual([
			{ name: 'UPI', key: 'upi', value: 7000, itemStyle: { color: colours.get('upi') } },
			{ name: 'paytm', key: 'paytm', value: 3000, itemStyle: { color: colours.get('paytm') } },
		]);
	});

	it('tells rupees and the share in the tooltip', () => {
		const formatter = fn(payments(t, w, rows), 'tooltip.formatter');
		expect(formatter({ color: '#abcdef', name: 'UPI', value: 7000, percent: 70 })).toBe(
			tipRow('#abcdef', 'UPI', '₹7,000 · 70%'),
		);
	});
});

describe('colours (E13)', () => {
	const rows = [
		row('red', 11_000, { label: { en: 'Red', bn: 'লাল' }, swatch: '#aa0000' }),
		row('blue', 9000, { label: '' }),
		...Array.from({ length: 9 }, (_, index) => row(`c${index}`, index * 100)),
	];

	it('keeps the ten best colours, biggest at the top', () => {
		const option = colours(t, w, rows, 'bn');
		const names = at(option, 'yAxis.data') as string[];
		expect(names).toHaveLength(10);
		expect(names.slice(-2)).toEqual(['blue', 'লাল']);
		expect(names[0]).toBe('c1');
	});

	it('paints a colour with its own swatch, and the others from the palette', () => {
		const option = colours(t, w, rows, 'en');
		const data = at(option, 'series.0.data') as Array<{ name: string; itemStyle: Record<string, unknown> }>;
		const red = data[9];
		const blue = data[8];
		expect(red?.name).toBe('Red');
		expect(red?.itemStyle).toEqual({
			color: '#aa0000',
			borderColor: t.axis,
			borderWidth: 1,
			borderRadius: [0, 4, 4, 0],
		});
		expect(blue?.itemStyle['borderWidth']).toBe(0);
		expect(t.s).toContain(blue?.itemStyle['color']);
	});

	it('paints a value of several colours in all of them', () => {
		const both = { swatch: '#000000', moreSwatches: ['#2e7d32'] };
		const option = colours(t, w, [{ ...rows[0]!, ...both }], 'en');
		expect(at(option, 'series.0.data.0.itemStyle.color')).toEqual(paintOf(both));
	});

	it('describes the chart for screen readers and writes rupees in the tooltip and label', () => {
		const option = colours(t, words({ ins_e13_title: 'Colours that sell' }), rows, 'en');
		expect(at(option, 'aria')).toEqual({
			enabled: true,
			decal: { show: false },
			label: { description: 'Colours that sell' },
		});
		expect(fn(option, 'tooltip.formatter')({ color: '#aa0000', name: 'Red', value: 11_000 })).toBe(
			tipRow('#aa0000', 'Red', '₹11,000'),
		);
		expect(fn(option, 'series.0.label.formatter')({ value: 11_000 })).toBe('₹11k');
	});
});

describe('waterfall (E14)', () => {
	const steps = [
		{ name: 'Paid', value: 1000, total: true },
		{ name: 'Returns\nback', value: -200, note: 'Cancelled & returned' },
		{ name: 'Markup', value: 50 },
		{ name: 'Left', value: 850, total: true },
		{ name: 'Loss', value: -10, total: true },
	];

	it('floats each step on an invisible base: totals from zero, deductions down, additions up', () => {
		const option = waterfall(t, w, steps, 'profit');
		expect(at(option, 'series.0.id')).toBe('profit-below');
		expect(at(option, 'series.0.data')).toEqual([0, 800, 800, 0, 0]);
		expect(at(option, 'series.1.id')).toBe('profit-step');
		expect(at(option, 'series.1.data')).toEqual([
			{ value: 1000, itemStyle: { color: t.s[0], borderRadius: 4 } },
			{ value: 200, itemStyle: { color: t.s[7], borderRadius: 4 } },
			{ value: 50, itemStyle: { color: t.s[2], borderRadius: 4 } },
			{ value: 850, itemStyle: { color: t.s[0], borderRadius: 4 } },
			{ value: -10, itemStyle: { color: t.s[0], borderRadius: 4 } },
		]);
		expect(fn(option, 'yAxis.axisLabel.formatter')(1500)).toBe('₹1.5k');
	});

	it('says whether a step adds or takes away, with its note', () => {
		const formatter = fn(waterfall(t, w, steps, 'profit'), 'tooltip.formatter');
		expect(formatter({ dataIndex: 0 })).toBe('<b>Paid</b><br>₹1,000');
		expect(formatter({ dataIndex: 1 })).toBe(
			'<b>Returns back</b><br>ins_takes_away ₹200<div class="ins-tip-note">Cancelled &amp; returned</div>',
		);
		expect(formatter({ dataIndex: 2 })).toBe('<b>Markup</b><br>ins_adds ₹50');
	});

	it('marks deductions and negative totals with a minus on the label', () => {
		const formatter = fn(waterfall(t, w, steps, 'profit'), 'series.1.label.formatter');
		expect(formatter({ dataIndex: 1, value: 200 })).toBe('−₹200');
		expect(formatter({ dataIndex: 4, value: 10 })).toBe('−₹10');
		expect(formatter({ dataIndex: 0, value: 1000 })).toBe('₹1k');
		expect(formatter({ dataIndex: 99, value: 5 })).toBe('₹5');
	});
});

describe('profitSteps (E14)', () => {
	it('goes from what was paid to the profit through every cost', () => {
		const data: InsightProfitResponse = {
			...frame,
			filtered: false,
			paid: 1000,
			returns: 100,
			priceCuts: 25,
			undelivered: 60,
			gst: 50,
			cost: 300,
			delivery: 15,
			couriers: 40,
			fees: 20,
			packing: 10,
			running: 30,
			profit: 380,
		};
		expect(profitSteps(w, data)).toEqual([
			{ name: 'ins_step_paid', value: 1000, total: true },
			{ name: 'ins_step_returns', value: -100, note: 'ins_step_returns_note' },
			{ name: 'ins_step_price_cuts', value: -25, note: 'ins_step_price_cuts_note' },
			{ name: 'ins_step_undelivered', value: -60, note: 'ins_step_undelivered_note' },
			{ name: 'ins_step_gst', value: -50, note: 'ins_step_gst_note' },
			{ name: 'ins_step_cost', value: -300, note: 'ins_step_cost_note' },
			{ name: 'ins_step_delivery', value: 15, note: 'ins_step_delivery_note' },
			{ name: 'ins_step_couriers', value: -40 },
			{ name: 'ins_step_fees', value: -20, note: 'ins_step_fees_note' },
			{ name: 'ins_step_packing', value: -10 },
			{ name: 'ins_step_running', value: -30, note: 'ins_step_running_note' },
			{ name: 'ins_step_profit', value: 380, total: true },
		]);
		// Dates with no price cut, no parcel that came back or was lost and no delivery charged: none of the steps is drawn.
		expect(profitSteps(w, { ...data, priceCuts: 0, undelivered: 0, delivery: 0 }).map((step) => step.name)).toEqual(
			[
				'ins_step_paid',
				'ins_step_returns',
				'ins_step_gst',
				'ins_step_cost',
				'ins_step_couriers',
				'ins_step_fees',
				'ins_step_packing',
				'ins_step_running',
				'ins_step_profit',
			],
		);
		// Filtered: no couriers and no running costs, and the last step is not called profit.
		const part = { ...data, filtered: true, priceCuts: 0, undelivered: 0, couriers: 0, running: 0, profit: 535 };
		expect(profitSteps(w, part).map((step) => [step.name, step.value])).toEqual([
			['ins_step_paid', 1000],
			['ins_step_returns', -100],
			['ins_step_gst', -50],
			['ins_step_cost', -300],
			['ins_step_delivery', 15],
			['ins_step_fees', -20],
			['ins_step_packing', -10],
			['ins_step_left', 535],
		]);
	});
});

describe('monthKinds (E15)', () => {
	const kind = (month: string, key: string | null, label: string, value: number) =>
		row(month, value, { splitKey: key, splitLabel: key === null ? null : label });

	it('lays out every month of the dates, a quiet one too, with each kind in each month and nothing outside them', () => {
		const laid = monthKinds(
			{ from: '2026-09-15', to: '2026-11-10' },
			[
				kind('2026-09', 'k2', 'Tant', 50),
				kind('2026-09', 'k1', 'Banarasi', 100),
				kind('2026-11', 'k1', 'Banarasi', 300),
				kind('2026-12', 'k1', 'Banarasi', 999),
			],
			'en',
		);
		expect(laid).toEqual({
			months: ['2026-09', '2026-10', '2026-11'],
			kinds: [
				{ key: 'k1', label: 'Banarasi', values: [100, 0, 300] },
				{ key: 'k2', label: 'Tant', values: [50, 0, 0] },
			],
		});
	});

	it('keeps the eight kinds that sold the most, in name order, and adds the rest and unfiled sales up as Other', () => {
		const sold = [
			['kA', 'Zari', 100],
			['kB', 'Tant', 90],
			['kC', 'Silk', 80],
			['kD', '', 70],
			['kE', 'Kantha', 60],
			['kF', 'Jamdani', 50],
			['kG', 'Baluchari', 40],
			['kI', 'Linen', 30],
			['kH', 'Garad', 30],
			['kJ', 'Cotton', 10],
		] as const;
		const laid = monthKinds(
			frame.range,
			[...sold.map(([key, label, value]) => kind('2026-11', key, label, value)), kind('2026-11', null, '', 5)],
			'en',
		);
		expect(laid.kinds).toHaveLength(MONTH_KINDS + 1);
		// A tie goes to the first key: Garad (kH) stays, Linen (kI) folds; a kind without a name sorts by its key.
		expect(laid.kinds.map((band) => band.key)).toEqual(['kG', 'kH', 'kF', 'kE', 'kD', 'kC', 'kB', 'kA', null]);
		expect(laid.kinds.at(-1)).toEqual({ key: null, label: null, values: [45] });
	});

	it('names a band by its kind, its key, or Other', () => {
		const named = words({ ins_other_kinds: 'Other' });
		expect(monthKindName({ key: 'k1', label: { en: 'Banarasi', bn: 'বেনারসি' }, values: [] }, named, 'bn')).toBe(
			'বেনারসি',
		);
		expect(monthKindName({ key: 'k1', label: '', values: [] }, named, 'en')).toBe('k1');
		expect(monthKindName({ key: null, label: null, values: [] }, named, 'en')).toBe('Other');
	});

	it('gives money and pieces as they are, and each band as its per cent of the month, nothing for an empty month', () => {
		const laid: MonthKinds = {
			months: ['2026-10', '2026-11'],
			kinds: [
				{ key: 'k1', label: 'Banarasi', values: [30, 0] },
				{ key: null, label: null, values: [10, 0] },
			],
		};
		expect(monthKindFigures(laid, 'money')).toEqual([
			[30, 0],
			[10, 0],
		]);
		expect(monthKindFigures(laid, 'pieces')).toEqual([
			[30, 0],
			[10, 0],
		]);
		expect(monthKindFigures(laid, 'share')).toEqual([
			[75, 0],
			[25, 0],
		]);
	});

	it('gives a month its own first and last day, cut to the dates picked', () => {
		const range = { from: '2026-11-05', to: '2026-11-20' };
		expect(monthWithin('2026-11', range)).toEqual(range);
		expect(monthWithin('2026-10', { from: '2026-09-01', to: '2026-12-31' })).toEqual({
			from: '2026-10-01',
			to: '2026-10-31',
		});
		expect(monthWithin('2028-02', { from: '2028-01-01', to: '2028-12-31' }).to).toBe('2028-02-29');
	});
});

describe('kindsByMonth (E15)', () => {
	const laid: MonthKinds = {
		months: ['2026-10', '2026-11'],
		kinds: [
			{ key: 'k1', label: 'Banarasi', values: [150_000, 0] },
			{ key: 'k2', label: { en: 'Tant' }, values: [50_000, 40_000] },
			{ key: null, label: null, values: [0, 10_000] },
		],
	};
	const named = words({ ins_month_10: 'Oct', ins_month_11: 'Nov', ins_other_kinds: 'Other', ins_pcs: 'pcs' });
	const series = (option: unknown) =>
		at(option, 'series') as Array<{
			id: string;
			name: string;
			stack: string;
			data: number[];
			itemStyle: { color: string };
			universalTransition: { enabled: boolean };
		}>;

	it('stacks a band per kind in the colour What sells gives it, Other in grey, and keeps every place', () => {
		const option = kindsByMonth(t, named, laid, 'money', 'en');
		const bands = series(option);
		const colours = palette(['k1', 'k2'], t);
		expect(bands.map((band) => band.id)).toEqual(
			Array.from({ length: MONTH_KINDS + 1 }, (_, slot) => `e15_${slot}`),
		);
		expect(bands.slice(0, 3).map((band) => band.name)).toEqual(['Banarasi', 'Tant', 'Other']);
		expect(bands.slice(0, 3).map((band) => band.itemStyle.color)).toEqual([
			colours.get('k1'),
			colours.get('k2'),
			t.ghost,
		]);
		expect(bands[0]?.data).toEqual([150_000, 0]);
		expect(bands.every((band) => band.stack === 'kinds' && band.universalTransition.enabled)).toBe(true);
		// The places without a kind stay, empty and nameless, so a kind that leaves takes its band with it.
		expect(bands.slice(3).every((band) => band.name === '' && band.data.length === 0)).toBe(true);
		expect(bands[3]?.itemStyle.color).toBe(t.ghost);
		expect(at(option, 'legend.data')).toEqual(['Banarasi', 'Tant', 'Other']);
		expect(at(option, 'xAxis.data')).toEqual(['Oct 26', 'Nov 26']);
	});

	it('counts in rupees, pieces, or shares that fill each month to 100%', () => {
		const money = kindsByMonth(t, named, laid, 'money', 'en');
		expect(at(money, 'yAxis.max')).toBeNull();
		expect(fn(money, 'yAxis.axisLabel.formatter')(150_000)).toBe('₹1.5 L');
		const pieces = kindsByMonth(t, named, laid, 'pieces', 'en');
		expect(fn(pieces, 'yAxis.axisLabel.formatter')(1200)).toBe('1,200');
		const share = kindsByMonth(t, named, laid, 'share', 'en');
		expect(at(share, 'yAxis.max')).toBe(100);
		expect(fn(share, 'yAxis.axisLabel.formatter')(40)).toBe('40%');
		expect(series(share)[0]?.data).toEqual([75, 0]);
		expect(series(share)[2]?.data).toEqual([0, 20]);
	});

	it('lists a month’s kinds in the tooltip from the top of the bar down, leaving out the kinds with nothing', () => {
		const colours = palette(['k1', 'k2'], t);
		const money = kindsByMonth(t, named, laid, 'money', 'en');
		expect(fn(money, 'tooltip.formatter')([{ dataIndex: 1 }])).toBe(
			`<div class="ins-tip-head">Nov 26</div>${tipRow(t.ghost, 'Other', '₹10,000')}${tipRow(colours.get('k2') as string, 'Tant', '₹40,000')}`,
		);
		const pieces = kindsByMonth(t, named, laid, 'pieces', 'en');
		expect(fn(pieces, 'tooltip.formatter')([{ dataIndex: 0 }])).toContain('1,50,000 pcs');
		const share = kindsByMonth(t, named, laid, 'share', 'en');
		expect(fn(share, 'tooltip.formatter')([{ dataIndex: 0 }])).toContain('75%');
		expect(fn(share, 'tooltip.formatter')([{ dataIndex: 0 }])).toContain('25%');
	});

	it('draws nothing to point at when there are no months', () => {
		const none = kindsByMonth(t, named, { months: [], kinds: [] }, 'money', 'en');
		expect(fn(none, 'tooltip.formatter')([])).toBe('<div class="ins-tip-head">ins_month_0 </div>');
		expect(series(none).every((band) => band.data.length === 0)).toBe(true);
	});
});
