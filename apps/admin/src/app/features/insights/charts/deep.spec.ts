import { describe, expect, it } from 'vitest';

import { inrShort, palette, tipRow, type Words } from './base';
import {
	abcXyz,
	abroadCountries,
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
	dumbbell,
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
	seasonWheel,
	segments,
	sellThroughBells,
	suppliers,
	unitSteps,
	visitorFunnel,
} from './deep';

import type { ChartTokens } from '@core/insights/chart-tokens';
import type {
	InsightAbcResponse,
	InsightAbroadResponse,
	InsightBasketResponse,
	InsightBreakdownResponse,
	InsightBreakdownRow,
	InsightBridgeResponse,
	InsightCalendarResponse,
	InsightCohortsResponse,
	InsightCostTreeResponse,
	InsightCountRowsResponse,
	InsightDeliveryResponse,
	InsightDemandResponse,
	InsightEventsResponse,
	InsightFestivalLiftResponse,
	InsightFlowResponse,
	InsightForecastResponse,
	InsightKindValueResponse,
	InsightMatrixResponse,
	InsightOrderValuesResponse,
	InsightPortfolioResponse,
	InsightRepeatGapResponse,
	InsightReorderResponse,
	InsightReturnsByStateResponse,
	InsightRfmResponse,
	InsightSearchMissesResponse,
	InsightSeasonWheelResponse,
	InsightSellThroughResponse,
	InsightSupplierResponse,
	InsightUnitEconomicsResponse,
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

/** Text that reads well on the strongest ramp colour, and on the faintest. */
const ON_DARK = '#ffffff';
const ON_LIGHT = '#10181b';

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

/** The ECharts custom-series api: values from a row, coordinates ten times the value. */
function api(values: number[]) {
	return {
		value: (index: number) => values[index] as number,
		coord: ([x, y]: [number, number]) => [x * 10, y * 10],
		size: () => [0, 20],
	};
}

const frame = { range: { from: '2026-11-01', to: '2026-11-30' }, compareRange: null, refreshedAt: null };

function row(key: string, value: number, extra: Partial<InsightBreakdownRow> = {}): InsightBreakdownRow {
	return { key, label: key, splitKey: null, splitLabel: null, value, compareValue: null, ...extra };
}

function breakdown(rows: InsightBreakdownRow[]): InsightBreakdownResponse {
	return { ...frame, measure: 'sales', dim: 'kind', split: null, rows, total: 0 };
}

/* ======================================================= A · why sales moved ==== */

describe('bridgeSteps (D1)', () => {
	it('names each step by which way it went', () => {
		const up: InsightBridgeResponse = { ...frame, previous: 1000, volume: 100, price: 50, mix: 0, current: 1150 };
		expect(bridgeSteps(w, up)).toEqual([
			{ name: 'ins_d1_last_year', value: 1000, total: true },
			{ name: 'ins_d1_more_pieces', value: 100, note: 'ins_d1_volume_note' },
			{ name: 'ins_d1_higher_prices', value: 50, note: 'ins_d1_price_note' },
			{ name: 'ins_d1_dearer_kinds', value: 0, note: 'ins_d1_mix_note' },
			{ name: 'ins_d1_this_year', value: 1150, total: true },
		]);
		const down = bridgeSteps(w, { ...up, volume: -1, price: -2, mix: -3 });
		expect(down.map((step) => step.name)).toEqual([
			'ins_d1_last_year',
			'ins_d1_fewer_pieces',
			'ins_d1_lower_prices',
			'ins_d1_cheaper_kinds',
			'ins_d1_this_year',
		]);
	});
});

describe('calendar (D2)', () => {
	const data: InsightCalendarResponse = {
		from: '2026-11-01',
		to: '2026-11-30',
		days: [
			{ day: '2026-11-01', sales: 500 },
			{ day: '2026-11-02', sales: 1500 },
		],
	};

	it('draws every day as a square, scaled to the busiest', () => {
		const option = calendar(t, w, data);
		expect(at(option, 'series.0.data')).toEqual([
			['2026-11-01', 500],
			['2026-11-02', 1500],
		]);
		expect(at(option, 'visualMap.max')).toBe(1500);
		expect(at(option, 'calendar.range')).toEqual(['2026-11-01', '2026-11-30']);
		expect(at(calendar(t, w, { ...data, days: [] }), 'visualMap.max')).toBe(1);
	});

	it('names weekdays from Sunday, as ECharts counts, and months from January', () => {
		const option = calendar(t, w, data);
		expect(at(option, 'calendar.dayLabel.nameMap.0')).toBe('ins_weekday_short_6');
		expect(at(option, 'calendar.dayLabel.nameMap.1')).toBe('ins_weekday_short_0');
		expect(at(option, 'calendar.monthLabel.nameMap.0')).toBe('ins_month_1');
		expect(at(option, 'calendar.monthLabel.nameMap.10')).toBe('Nov');
	});

	it('tells the day and its rupees in the tooltip', () => {
		expect(fn(calendar(t, w, data), 'tooltip.formatter')({ value: ['2026-11-02', 1500] })).toBe(
			'<b>2 Nov</b><br>₹1,500',
		);
	});
});

describe('seasonWheel (D3)', () => {
	const months = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, null];
	const data: InsightSeasonWheelResponse = {
		startMonth: 4,
		years: [
			{ fy: 2024, months },
			{ fy: 2025, months },
			{ fy: 2026, months },
		],
	};

	it('rings each financial year, the current one strongest and marked so far', () => {
		const option = seasonWheel(t, w, data);
		expect((at(option, 'series') as Array<{ name: string }>).map((ring) => ring.name)).toEqual([
			'2024–25',
			'2025–26',
			'ins_fy_so_far(fy=2026–27)',
		]);
		expect(at(option, 'series.0.itemStyle.color')).toBe(t.s[2]);
		expect(at(option, 'series.2.itemStyle.color')).toBe(t.s[0]);
		expect(at(option, 'series.2.data')).toEqual(months);
	});

	it('starts the year in the month the API sends: April as today, or a company’s own (owner lock, 12 Dec 2026)', () => {
		const option = seasonWheel(t, w, data);
		expect(at(option, 'angleAxis.data.0')).toBe('ins_month_4');
		expect(at(option, 'angleAxis.data.8')).toBe('ins_month_12');
		expect(at(option, 'angleAxis.data.9')).toBe('ins_month_1');
		const july = seasonWheel(t, w, { ...data, startMonth: 7 });
		expect([at(july, 'angleAxis.data.0'), at(july, 'angleAxis.data.5'), at(july, 'angleAxis.data.6')]).toEqual([
			'ins_month_7',
			'ins_month_12',
			'ins_month_1',
		]);
	});

	it('tells the month, year and rupees in the tooltip', () => {
		const html = fn(
			seasonWheel(t, w, data),
			'tooltip.formatter',
		)({ name: 'Apr', color: '#abcdef', seriesName: '2025–26', value: 1000 });
		expect(html).toBe(`<b>Apr</b>${tipRow('#abcdef', '2025–26', '₹1,000')}`);
	});
});

describe('festivalLift (D4)', () => {
	const data: InsightFestivalLiftResponse = {
		needsSetting: false,
		rows: [{ seasonId: 's1', name: { en: 'Durga Puja', bn: 'দুর্গাপূজা' }, india: 120, abroad: null }],
	};

	it('puts India and abroad side by side for each festival', () => {
		const option = festivalLift(t, w, data, 'bn');
		expect(at(option, 'xAxis.data')).toEqual(['দুর্গাপূজা']);
		expect(at(option, 'series.0.data')).toEqual([120]);
		expect(at(option, 'series.1.data')).toEqual([null]);
		expect(at(option, 'series.0.name')).toBe('ins_orders_in_india');
		expect(at(option, 'series.1.name')).toBe('ins_orders_from_abroad');
	});

	it('writes the lift as a signed share, and a dash where there is none', () => {
		const option = festivalLift(t, w, data, 'en');
		expect(fn(option, 'yAxis.axisLabel.formatter')(50)).toBe('+50%');
		const html = fn(
			option,
			'tooltip.formatter',
		)([
			{ name: 'Durga Puja', color: '#aaaaaa', seriesName: 'India', value: 120 },
			{ name: 'Durga Puja', color: '#bbbbbb', seriesName: 'Abroad', value: null },
		]);
		expect(html).toBe(
			`<b>Durga Puja</b> · ins_d4_more_than_normal${tipRow('#aaaaaa', 'India', '+120%')}${tipRow('#bbbbbb', 'Abroad', '—')}`,
		);
	});
});

describe('forecast (D5)', () => {
	const data: InsightForecastResponse = {
		enough: true,
		weeks: [
			{ start: '2026-11-02', actual: 1000, estimate: null, low: null, high: null },
			{ start: '2026-11-09', actual: 1200, estimate: null, low: 1100, high: null },
			{ start: '2026-11-16', actual: null, estimate: 1300, low: 1100, high: 1500 },
		],
	};

	it('joins the dashed estimate to the last actual week and bands the likely range', () => {
		const option = forecast(t, w, data);
		expect(at(option, 'series.0.data')).toEqual([null, 1100, 1100]);
		expect(at(option, 'series.1.data')).toEqual([null, null, 400]);
		expect(at(option, 'series.1.areaStyle.color')).toBe('rgba(42, 120, 214, 0.16)');
		expect(at(option, 'series.2.data')).toEqual([1000, 1200, null]);
		expect(at(option, 'series.3.data')).toEqual([null, 1200, 1300]);
		expect(at(option, 'legend.data')).toEqual(['ins_actual', 'ins_estimate', 'ins_likely_range']);
		expect(at(option, 'xAxis.data')).toEqual(['2 Nov', '9 Nov', '16 Nov']);
		expect(fn(option, 'yAxis.axisLabel.formatter')(1500)).toBe('₹1.5k');
	});

	it('draws only estimates when nothing has happened yet', () => {
		const ahead = forecast(t, w, {
			enough: true,
			weeks: data.weeks.map((week) => ({ ...week, actual: null, estimate: 900 })),
		});
		expect(at(ahead, 'series.3.data')).toEqual([900, 900, 900]);
	});

	it('tells the actual figure, or the estimate with its range', () => {
		const formatter = fn(forecast(t, w, data), 'tooltip.formatter');
		const head = '<div class="ins-tip-head">ins_week_of(day=2 Nov)</div>';
		expect(formatter([{ dataIndex: 0 }])).toBe(head + tipRow(t.s[0] as string, 'ins_actual', '₹1,000'));
		expect(formatter([{ dataIndex: 2 }])).toBe(
			`<div class="ins-tip-head">ins_week_of(day=16 Nov)</div>${tipRow(t.s[0] as string, 'ins_estimate', '₹1,300')}<div class="ins-tip-note">ins_likely_between(low=₹1.1k, high=₹1.5k)</div>`,
		);
	});
});

describe('eventPayoff (D6)', () => {
	const data: NonNullable<InsightEventsResponse['selected']> = {
		id: 'e1',
		days: [
			{ day: '2026-11-01', actual: 100, expected: 90 },
			{ day: '2026-11-02', actual: 300, expected: 100 },
			{ day: '2026-11-03', actual: 250, expected: null },
			{ day: '2026-11-04', actual: 120, expected: 110 },
		],
		extraSales: 0,
		discounts: 0,
	};
	const event: InsightEventsResponse['events'][number] = {
		id: 'e1',
		name: { en: 'Puja Sale', bn: 'পুজো সেল' },
		kind: 'sale',
		from: '2026-11-02',
		to: '2026-11-03',
	};

	it('shades the days of the event and names it with its dates', () => {
		const option = eventPayoff(t, w, data, event, 'en');
		expect(at(option, 'series.0.markArea.data')).toEqual([
			[{ name: 'Puja Sale (2 Nov – 3 Nov)', xAxis: 1 }, { xAxis: 2 }],
		]);
		expect(at(option, 'series.0.data')).toEqual([100, 300, 250, 120]);
		expect(at(option, 'series.1.data')).toEqual([90, 100, null, 110]);
		expect(at(option, 'xAxis.data.0')).toBe('1 Nov');
		expect(at(option, 'legend.data')).toEqual(['ins_sales', 'ins_d6_expected']);
	});

	it('shades nothing when the event falls after the days drawn', () => {
		const later = eventPayoff(t, w, data, { ...event, from: '2026-12-01', to: '2026-12-05' }, 'bn');
		expect(at(later, 'series.0.markArea.data')).toEqual([]);
	});

	it('lists only the figures there are in the tooltip', () => {
		const html = fn(
			eventPayoff(t, w, data, event, 'en'),
			'tooltip.formatter',
		)([
			{ name: '3 Nov', color: '#aaaaaa', seriesName: 'ins_sales', value: 250 },
			{ name: '3 Nov', color: '#bbbbbb', seriesName: 'ins_d6_expected', value: null },
			{ name: '3 Nov', color: '#cccccc', seriesName: 'ins_d6_expected', value: undefined },
		]);
		expect(html).toBe(`<div class="ins-tip-head">3 Nov</div>${tipRow('#aaaaaa', 'ins_sales', '₹250')}`);
		expect(fn(eventPayoff(t, w, data, event, 'en'), 'yAxis.axisLabel.formatter')(1500)).toBe('₹1.5k');
	});
});

/* ======================================== B · which products earn their place ==== */

type AbcItem = InsightAbcResponse['items'][number];

function abcItem(
	productId: string,
	share: number,
	cumulative: number,
	abc: AbcItem['abc'],
	title: AbcItem['title'] = { en: productId },
): AbcItem {
	return { productId, title, sales: share * 10, share, cumulative, abc, xyz: 'X' };
}

describe('pareto (D7)', () => {
	const items = [
		abcItem('p1', 50, 50, 'A', { en: 'Tant', bn: 'তাঁত' }),
		abcItem('p2', 30, 80, 'A'),
		abcItem('p3', 15, 95, 'C'),
		abcItem('p4', 5, 100, 'C'),
	];
	const data: InsightAbcResponse = { ...frame, items, matrix: [] };

	it('draws bars best first with the running total, and shades only the stretches that have sarees', () => {
		const option = pareto(t, w, data, 'en');
		expect(at(option, 'xAxis.data')).toEqual([1, 2, 3, 4]);
		expect(at(option, 'series.0.data')).toEqual([50, 30, 15, 5]);
		expect(at(option, 'series.1.data')).toEqual([50, 80, 95, 100]);
		expect(at(option, 'series.0.markArea.data')).toEqual([
			[{ name: 'ins_d7_a', xAxis: 0, itemStyle: { color: 'rgba(42, 120, 214, 0.12)' } }, { xAxis: 1 }],
			[{ name: 'C', xAxis: 2, itemStyle: { color: 'rgba(0,0,0,0)' } }, { xAxis: 3 }],
		]);
	});

	it('shades the B stretch in the band colour when there is one', () => {
		const withB = pareto(
			t,
			w,
			{ ...data, items: [abcItem('p1', 70, 70, 'A'), abcItem('p2', 20, 90, 'B'), abcItem('p3', 10, 100, 'C')] },
			'en',
		);
		expect(at(withB, 'series.0.markArea.data.1')).toEqual([
			{ name: 'B', xAxis: 1, itemStyle: { color: t.band } },
			{ xAxis: 1 },
		]);
	});

	it('names the saree and both shares in the tooltip', () => {
		const formatter = fn(pareto(t, w, data, 'bn'), 'tooltip.formatter');
		expect(
			formatter([
				{ dataIndex: 0, color: '#aaaaaa', seriesName: 'Share', value: 50 },
				{ dataIndex: 0, color: '#bbbbbb', seriesName: 'Running', value: 50 },
			]),
		).toBe(`<b>তাঁত</b>${tipRow('#aaaaaa', 'Share', '50.0%')}${tipRow('#bbbbbb', 'Running', '50.0%')}`);
		expect(formatter([{ dataIndex: 9, color: '#aaaaaa', seriesName: 'Share', value: 1 }])).toBe(
			`<b></b>${tipRow('#aaaaaa', 'Share', '1.0%')}`,
		);
	});
});

describe('abcXyz (D8)', () => {
	const data: InsightAbcResponse = {
		...frame,
		items: [],
		matrix: [
			{ abc: 'A', xyz: 'X', count: 4 },
			{ abc: 'C', xyz: 'Z', count: 1 },
		],
	};

	it('fills all nine squares, empty ones with nothing, and picks readable text on each', () => {
		const option = abcXyz(t, w, data);
		const cells = at(option, 'series.0.data') as Array<{ value: number[]; cell: string; label: { color: string } }>;
		expect(cells).toHaveLength(9);
		expect(cells[0]).toEqual({ value: [0, 0, 4], cell: 'AX', label: { color: ON_DARK } });
		expect(cells[1]).toEqual({ value: [1, 0, 0], cell: 'AY', label: { color: ON_LIGHT } });
		expect(cells[8]?.value).toEqual([2, 2, 1]);
		expect(at(option, 'visualMap')).toEqual({
			show: false,
			min: 0,
			max: 4,
			inRange: { color: [t.q[0], t.q[2], t.q[4], t.q[6]] },
		});
		expect(at(option, 'xAxis.data')).toEqual(['ins_d8_col_X', 'ins_d8_col_Y', 'ins_d8_col_Z']);
		expect(at(option, 'yAxis.data')).toEqual(['ins_d8_row_A', 'ins_d8_row_B', 'ins_d8_row_C']);
	});

	it('keeps a scale when no saree is counted', () => {
		expect(at(abcXyz(t, w, { ...data, matrix: [] }), 'visualMap.max')).toBe(1);
	});

	it('tells the square, the count and what to do in the tooltip', () => {
		const html = fn(abcXyz(t, w, data), 'tooltip.formatter')({ data: { cell: 'AX', value: [0, 0, 4] } });
		expect(html).toBe(
			'<b>ins_d8_row_A · ins_d8_col_X</b><br>ins_products_count(count=4)<div class="ins-tip-note">ins_d8_do_AX</div>',
		);
	});

	it('labels each square with its count and the first sentence of the advice, in either language', () => {
		const advice = words({ ins_d8_do_AX: 'Never run out. Keep extra.', ins_d8_do_CZ: 'কম রাখুন। অর্ডারে আনুন' });
		const formatter = fn(abcXyz(t, advice, data), 'series.0.label.formatter');
		expect(formatter({ data: { cell: 'AX', value: [0, 0, 4] } })).toBe('{n|4}\nNever run out');
		expect(formatter({ data: { cell: 'CZ', value: [2, 2, 1] } })).toBe('{n|1}\nকম রাখুন');
	});
});

describe('portfolio (D9)', () => {
	const data: InsightPortfolioResponse = {
		...frame,
		rows: [
			{ kindId: 'k1', label: { en: 'Banarasi', bn: 'বেনারসি' }, growth: 20, marginPct: 40, sales: 400 },
			{ kindId: 'k2', label: 'A very long kind name', growth: -10, marginPct: 20, sales: 100 },
			{ kindId: 'k3', label: 'No growth', growth: null, marginPct: 10, sales: 50 },
			{ kindId: 'k4', label: 'No margin', growth: 5, marginPct: null, sales: 50 },
		],
	};

	it('maps kinds that have both figures, with dashed lines at the averages', () => {
		const option = portfolio(t, w, data, 'bn');
		expect(at(option, 'series.0.data')).toEqual([
			{ name: 'বেনারসি', kindId: 'k1', value: [20, 40, 400] },
			{ name: 'A very long kind name', kindId: 'k2', value: [-10, 20, 100] },
		]);
		expect(at(option, 'series.0.markLine.data')).toEqual([{ xAxis: 5 }, { yAxis: 30 }]);
	});

	it('sizes bubbles by sales and shortens their names', () => {
		const option = portfolio(t, w, data, 'en');
		const size = fn(option, 'series.0.symbolSize');
		expect(size([0, 0, 400])).toBe(52);
		expect(size([0, 0, 100])).toBe(33);
		expect(fn(option, 'series.0.label.formatter')({ name: 'A very long kind name' })).toBe('A very long k…');
	});

	it('names the four corners in their colours', () => {
		const corners = at(portfolio(t, w, data, 'en'), 'graphic') as Array<{
			style: { text: string; fill: string; font: string };
		}>;
		expect(corners.map((corner) => corner.style.text)).toEqual([
			'ins_d9_top_right',
			'ins_d9_top_left',
			'ins_d9_bottom_right',
			'ins_d9_bottom_left',
		]);
		expect(corners.map((corner) => corner.style.fill)).toEqual([t.good, t.muted, t.muted, t.bad]);
		expect(corners[0]?.style.font).toBe('600 11px Test Sans');
	});

	it('tells growth, margin and sales in the tooltip', () => {
		const html = fn(
			portfolio(t, w, data, 'en'),
			'tooltip.formatter',
		)({ data: { name: 'Banarasi', value: [20, 40, 400] } });
		const blue = t.s[0] as string;
		expect(html).toBe(
			`<b>Banarasi</b>${tipRow(blue, 'ins_growth_on_last_year', '+20%')}${tipRow(blue, 'ins_margin', '40%')}${tipRow(blue, 'ins_sales', '₹400')}`,
		);
	});

	it('draws averages at zero when no kind has both figures', () => {
		const empty = portfolio(t, w, { ...frame, rows: [] }, 'en');
		expect(at(empty, 'series.0.markLine.data')).toEqual([{ xAxis: 0 }, { yAxis: 0 }]);
		expect(fn(empty, 'series.0.symbolSize')([0, 0, 1])).toBe(52);
	});
});

describe('dumbbell', () => {
	const rows = [{ name: 'West Bengal', a: 1000, b: 1500 }];
	const names = { a: 'Before', b: 'Now' };

	it('scales to the figures unless a floor is given', () => {
		const free = dumbbell(t, rows, names, inrShort);
		expect(at(free, 'xAxis.min')).toBeUndefined();
		expect(at(free, 'xAxis.scale')).toBe(true);
		const floored = dumbbell(t, rows, names, inrShort, 0);
		expect(at(floored, 'xAxis.min')).toBe(0);
		expect(at(floored, 'xAxis.scale')).toBe(false);
		expect(fn(floored, 'xAxis.axisLabel.formatter')(1500)).toBe('₹1.5k');
	});

	it('lists both ends in the legend and the tooltip', () => {
		const option = dumbbell(t, rows, names, inrShort);
		expect(at(option, 'legend.data')).toEqual(['Before', 'Now']);
		expect(at(option, 'yAxis.data')).toEqual(['West Bengal']);
		expect(at(option, 'series.2.data')).toEqual([[1000, 1500, 0]]);
		expect(fn(option, 'tooltip.formatter')({ value: [1000, 1500, 0] })).toBe(
			`<b>West Bengal</b>${tipRow(t.ghost, 'Before', '₹1k')}${tipRow(t.s[0] as string, 'Now', '₹1.5k')}`,
		);
	});

	it('joins a grey dot to a blue one', () => {
		const shape = fn(dumbbell(t, rows, names, inrShort), 'series.2.renderItem')({}, api([1000, 1500, 0]));
		expect(shape).toEqual({
			type: 'group',
			children: [
				{
					type: 'line',
					shape: { x1: 10_000, y1: 0, x2: 15_000, y2: 0 },
					style: { stroke: t.axis, lineWidth: 3 },
				},
				{
					type: 'circle',
					shape: { cx: 10_000, cy: 0, r: 6 },
					style: { fill: t.ghost, stroke: t.surface, lineWidth: 2 },
				},
				{
					type: 'circle',
					shape: { cx: 15_000, cy: 0, r: 7 },
					style: { fill: t.s[0], stroke: t.surface, lineWidth: 2 },
				},
			],
		});
	});
});

describe('sellThroughBells (D10)', () => {
	const season = { id: 's1', name: { en: 'Puja 2025', bn: 'পুজো ২০২৫' }, from: '2025-09-01', to: '2025-10-31' };
	const data: InsightSellThroughResponse = {
		previous: season,
		current: null,
		rows: [
			{ kindId: 'k1', label: { en: 'Banarasi' }, previous: 40, current: 55.6 },
			{ kindId: 'k2', label: 'Tant', previous: null, current: 10 },
			{ kindId: 'k3', label: 'Jamdani', previous: 10, current: null },
		],
	};

	it('keeps kinds with both seasons and names each season, or says last and this season', () => {
		const option = sellThroughBells(t, w, data, 'bn');
		expect(at(option, 'yAxis.data')).toEqual(['Banarasi']);
		expect(at(option, 'legend.data')).toEqual(['পুজো ২০২৫', 'ins_this_season']);
		expect(at(sellThroughBells(t, w, { ...data, previous: null }, 'en'), 'legend.data')).toEqual([
			'ins_last_season',
			'ins_this_season',
		]);
	});

	it('writes whole percentages', () => {
		expect(fn(sellThroughBells(t, w, data, 'en'), 'xAxis.axisLabel.formatter')(55.6)).toBe('56%');
	});
});

describe('gmroiLollipop (D11)', () => {
	const data: InsightKindValueResponse = {
		...frame,
		rows: [
			{ kindId: 'k1', label: 'Tant', value: 0.8 },
			{ kindId: 'k2', label: { en: 'Banarasi' }, value: 1.25 },
			{ kindId: 'k3', label: 'Unknown', value: null },
		],
	};

	it('sorts kinds best first and leaves out kinds with no figure', () => {
		const option = gmroiLollipop(t, w, data, 'en');
		expect(at(option, 'yAxis.data')).toEqual(['Banarasi', 'Tant']);
		expect(at(option, 'series.0.data')).toEqual([
			[1.25, 0],
			[0.8, 1],
		]);
		expect(fn(option, 'xAxis.axisLabel.formatter')(1.25)).toBe('₹125');
	});

	it('tells what each ₹100 of stock earned, and no name for a row that is not there', () => {
		const formatter = fn(gmroiLollipop(t, w, data, 'en'), 'tooltip.formatter');
		expect(formatter({ value: [1.25, 0] })).toBe('<b>Banarasi</b><br>ins_d11_tip(amount=₹125)');
		expect(formatter({ value: [1, 9] })).toBe('<b></b><br>ins_d11_tip(amount=₹100)');
	});

	it('draws a stick from zero with a dot and the figure at its end', () => {
		const shape = fn(gmroiLollipop(t, w, data, 'en'), 'series.0.renderItem')({}, api([1.25, 0]));
		expect(shape).toEqual({
			type: 'group',
			children: [
				{ type: 'line', shape: { x1: 0, y1: 0, x2: 12.5, y2: 0 }, style: { stroke: t.s[0], lineWidth: 2 } },
				{
					type: 'circle',
					shape: { cx: 12.5, cy: 0, r: 6 },
					style: { fill: t.s[0], stroke: t.surface, lineWidth: 2 },
				},
				{
					type: 'text',
					style: {
						text: '₹125',
						x: 22.5,
						y: 0,
						verticalAlign: 'middle',
						fill: t.ink2,
						font: '11px Test Sans',
					},
				},
			],
		});
	});
});

describe('fabricColour (D12)', () => {
	const data: InsightMatrixResponse = {
		...frame,
		needsSetting: false,
		rows: ['silk', 'cotton'],
		columns: ['red', 'blue'],
		labels: { silk: { en: 'Silk', bn: 'রেশম' }, red: 'Red' },
		cells: [
			{ row: 'silk', column: 'red', value: 90, pieces: 9 },
			{ row: 'cotton', column: 'blue', value: 10, pieces: 1 },
			{ row: 'silk', column: 'blue', value: 50, pieces: 5 },
		],
	};

	it('places each fabric and colour, naming them or keeping the key', () => {
		const option = fabricColour(t, w, data, 'bn');
		expect(at(option, 'xAxis.data')).toEqual(['Red', 'blue']);
		expect(at(option, 'yAxis.data')).toEqual(['রেশম', 'cotton']);
		expect(at(option, 'series.0.data')).toEqual([
			{ value: [0, 0, 90], label: { color: ON_DARK } },
			{ value: [1, 1, 10], label: { color: ON_LIGHT } },
			{ value: [1, 0, 50], label: { color: ON_DARK } },
		]);
		expect(at(option, 'visualMap')).toMatchObject({ min: 0, max: 100 });
		expect(fn(option, 'series.0.label.formatter')({ value: [0, 0, 90] })).toBe('90%');
	});

	it('says buy more above 85%, stop buying below 20%, and nothing between', () => {
		const formatter = fn(fabricColour(t, w, data, 'en'), 'tooltip.formatter');
		expect(formatter({ value: [0, 0, 90] })).toBe(
			'<b>Silk · Red</b><br>ins_d12_sold_share(share=90)<br><b>ins_d12_buy_more</b>',
		);
		expect(formatter({ value: [1, 1, 10] })).toBe(
			'<b>cotton · blue</b><br>ins_d12_sold_share(share=10)<br><b>ins_d12_stop_buying</b>',
		);
		expect(formatter({ value: [1, 0, 50] })).toBe('<b>Silk · blue</b><br>ins_d12_sold_share(share=50)');
	});
});

describe('orderDots (D13)', () => {
	const data: InsightOrderValuesResponse = {
		...frame,
		kinds: [
			{ kindId: 'k1', label: { en: 'Banarasi', bn: 'বেনারসি' }, values: [1200, 0, 3400], median: 2300 },
			{ kindId: 'k2', label: 'Tant', values: [800], median: 800 },
		],
	};

	it('draws a dot per paid order and a bar at the middle order', () => {
		const option = orderDots(t, w, data, 'bn');
		expect(at(option, 'series.0.data')).toEqual([
			[0, 1200],
			[0, 3400],
			[1, 800],
		]);
		expect(at(option, 'series.1.data')).toEqual([
			[0, 2300],
			[1, 800],
		]);
		expect(at(option, 'xAxis.0.data')).toEqual(['বেনারসি', 'Tant']);
		expect(at(option, 'yAxis.type')).toBe('log');
		expect(fn(option, 'yAxis.axisLabel.formatter')(1500)).toBe('₹1.5k');
	});

	it('tells the bill, and marks the middle order', () => {
		const formatter = fn(orderDots(t, w, data, 'en'), 'tooltip.formatter');
		expect(formatter({ seriesIndex: 0, value: [0, 1200] })).toBe('Banarasi: ₹1,200');
		expect(formatter({ seriesIndex: 1, value: [1, 800] })).toBe('<b>ins_middle_order</b><br>Tant: ₹800');
	});
});

describe('basket (D14)', () => {
	const data: InsightBasketResponse = {
		...frame,
		nodes: [
			{ kindId: 'k1', label: { en: 'Banarasi silk sarees', bn: 'বেনারসি' } },
			{ kindId: 'k2', label: '' },
		],
		links: [{ a: 'k1', b: 'k2', orders: 12, confidence: 0.3, lift: 2.345 }],
		orders: 100,
	};

	it('joins kinds bought together, each kind in its colour', () => {
		const option = basket(t, w, data, 'en');
		const colours = palette(['k1', 'k2'], t);
		expect(at(option, 'series.0.data')).toEqual([
			{ name: 'k1', itemStyle: { color: colours.get('k1') } },
			{ name: 'k2', itemStyle: { color: colours.get('k2') } },
		]);
		expect(at(option, 'series.0.links')).toEqual([{ source: 'k1', target: 'k2', value: 12, lift: 2.345 }]);
	});

	it('labels kinds by name, shortened, or by key when they have none', () => {
		const formatter = fn(basket(t, w, data, 'en'), 'series.0.label.formatter');
		expect(formatter({ name: 'k1' })).toBe('Banarasi silk s…');
		expect(formatter({ name: 'k2' })).toBe('k2');
		expect(fn(basket(t, w, data, 'bn'), 'series.0.label.formatter')({ name: 'k1' })).toBe('বেনারসি');
	});

	it('tells how often a pair shares an order, or names a kind', () => {
		const formatter = fn(basket(t, w, data, 'bn'), 'tooltip.formatter');
		expect(
			formatter({ dataType: 'edge', name: '', data: { source: 'k1', target: 'k2', value: 12, lift: 2.345 } }),
		).toBe('<b>বেনারসি + k2</b><br>ins_d14_both(count=12, lift=2.3)');
		expect(formatter({ name: 'k1', data: {} })).toBe('<b>বেনারসি</b>');
		expect(formatter({ dataType: 'node', name: 'k9', data: {} })).toBe('<b>k9</b>');
	});
});

describe('returnReasons (D15)', () => {
	const data: InsightCountRowsResponse = {
		...frame,
		rows: [
			{ key: 'size', label: 'Size', count: 3, share: 30 },
			{ key: 'colour', label: 'Colour', count: 7, share: 70 },
		],
	};

	it('puts the commonest reason first, with the running total', () => {
		const option = returnReasons(t, w, data);
		expect(at(option, 'xAxis.data')).toEqual(['ins_reason_colour', 'ins_reason_size']);
		expect(at(option, 'series.0.data')).toEqual([70, 30]);
		expect(at(option, 'series.0.itemStyle.color')).toBe(t.s[7]);
		expect(at(option, 'series.1.data')).toEqual([70, 100]);
		expect(at(option, 'legend.data')).toEqual(['ins_share_of_returns', 'ins_running_total']);
	});

	it('writes whole percentages in the tooltip', () => {
		const html = fn(
			returnReasons(t, w, data),
			'tooltip.formatter',
		)([{ name: 'Colour', color: '#aaaaaa', seriesName: 'Share', value: 69.6 }]);
		expect(html).toBe(`<b>Colour</b>${tipRow('#aaaaaa', 'Share', '70%')}`);
	});
});

/* ============================================ C · what to restock, and when ==== */

describe('reorder (D16)', () => {
	const data: InsightReorderResponse = {
		variant: null,
		days: ['2026-11-01', '2026-11-02', '2026-11-03'],
		stock: [10, 8, 20],
		reorderPoint: 8.6,
		safetyStock: 3,
		leadDays: 7,
		orders: ['2026-11-02', '2026-10-01'],
		arrivals: ['2026-11-03'],
	};

	it('draws the stock with the order-again line and the safety band', () => {
		const option = reorder(t, w, data);
		expect(at(option, 'series.0.data')).toEqual([10, 8, 20]);
		expect(at(option, 'xAxis.data')).toEqual(['1 Nov', '2 Nov', '3 Nov']);
		expect(at(option, 'series.0.markLine.data.0.yAxis')).toBe(8.6);
		expect(at(option, 'series.0.markLine.data.0.name')).toBe('ins_d16_order_again_at(count=9)');
		expect(at(option, 'series.0.markArea.data')).toEqual([
			[{ yAxis: 0, name: 'ins_safety_stock', itemStyle: { color: t.band } }, { yAxis: 3 }],
		]);
	});

	it('pins orders and arrivals that fall in the range', () => {
		const option = reorder(t, w, data);
		expect(at(option, 'series.0.markPoint.data')).toEqual([
			{ coord: [1, 8], value: 'ins_order', itemStyle: { color: t.s[1], borderColor: t.surface, borderWidth: 2 } },
			{
				coord: [2, 20],
				value: 'ins_arrives',
				itemStyle: { color: t.s[2], borderColor: t.surface, borderWidth: 2 },
			},
		]);
		expect(fn(option, 'series.0.markPoint.label.formatter')({ value: 'ins_order' })).toBe('ins_order');
	});

	it('tells the stock on the day in the tooltip', () => {
		expect(fn(reorder(t, w, data), 'tooltip.formatter')([{ name: '2 Nov', value: 8 }])).toBe(
			`<div class="ins-tip-head">2 Nov</div>${tipRow(t.s[0] as string, 'ins_pieces_in_stock', '8')}`,
		);
	});

	it('names metres for fabric, on the axis, the order-again line and the tooltip', () => {
		const variant = { productId: 'p1', variantId: 'v1', title: { en: 'Mulmul' }, sku: 'M-1' };
		const option = reorder(t, w, { ...data, variant: { ...variant, soldBy: 'metre' } });
		expect(at(option, 'yAxis.name')).toBe('ins_metres');
		expect(at(option, 'series.0.markLine.data.0.name')).toBe('ins_d16_order_again_at_metres(count=9)');
		expect(fn(option, 'tooltip.formatter')([{ name: '2 Nov', value: 42.5 }])).toBe(
			`<div class="ins-tip-head">2 Nov</div>${tipRow(t.s[0] as string, 'ins_metres_in_stock', 'unit_metres(value=42.5)')}`,
		);
	});
});

describe('cover (D17)', () => {
	const data: InsightKindValueResponse = {
		...frame,
		rows: [
			{ kindId: 'k1', label: 'Low', value: 3 },
			{ kindId: 'k2', label: 'Tight', value: 5 },
			{ kindId: 'k3', label: { en: 'Healthy', bn: 'ঠিক আছে' }, value: 8 },
			{ kindId: 'k4', label: 'Too much', value: 20 },
			{ kindId: 'k5', label: 'Unknown', value: null },
		],
	};

	it('colours weeks of stock: red under four, amber under six, orange over fourteen, blue between', () => {
		const option = cover(t, w, data, 'bn');
		const bars = at(option, 'series.0.data') as Array<{
			name: string;
			kindId: string;
			itemStyle: { color: string };
		}>;
		expect(bars.map((bar) => bar.itemStyle.color)).toEqual([t.critical, t.warn, t.s[0], t.serious]);
		expect(bars[2]?.name).toBe('ঠিক আছে');
		expect(at(option, 'yAxis.data')).toEqual(['Low', 'Tight', 'ঠিক আছে', 'Too much']);
		expect(at(option, 'series.0.markArea.data')).toEqual([[{ name: 'ins_d17_healthy', xAxis: 6 }, { xAxis: 10 }]]);
		expect(at(option, 'series.0.markArea.itemStyle.color')).toBe('rgba(12, 163, 12, 0.12)');
	});

	it('marks too little and too much on the label', () => {
		const formatter = fn(cover(t, w, data, 'en'), 'series.0.label.formatter');
		expect(formatter({ value: 3 })).toBe('ins_weeks_short(weeks=3)  ▲ ins_low');
		expect(formatter({ value: 5 })).toBe('ins_weeks_short(weeks=5)');
		expect(formatter({ value: 20 })).toBe('ins_weeks_short(weeks=20)  ▼ ins_too_much');
	});

	it('writes weeks on the axis and in the tooltip', () => {
		const option = cover(t, w, data, 'en');
		expect(fn(option, 'xAxis.axisLabel.formatter')(4)).toBe('ins_weeks_short(weeks=4)');
		expect(fn(option, 'tooltip.formatter')({ name: 'Low', value: 3 })).toBe('<b>Low</b><br>ins_d17_tip(weeks=3)');
	});
});

describe('suppliers (D18)', () => {
	const data: InsightSupplierResponse = {
		...frame,
		rows: [
			{
				supplierId: 's1',
				name: 'Kolkata Weavers Cooperative',
				leadDays: 12,
				sellThrough: 64.4,
				spent: 400_000,
				fillRate: null,
				returnedPieces: 0,
			},
			{
				supplierId: 's2',
				name: 'Tant Ghar',
				leadDays: 5,
				sellThrough: 80,
				spent: null,
				fillRate: null,
				returnedPieces: 0,
			},
			{
				supplierId: 's3',
				name: 'No lead time',
				leadDays: null,
				sellThrough: 50,
				spent: 10,
				fillRate: null,
				returnedPieces: 0,
			},
			{
				supplierId: 's4',
				name: 'No sell-through',
				leadDays: 3,
				sellThrough: null,
				spent: 10,
				fillRate: null,
				returnedPieces: 0,
			},
		],
	};

	it('maps suppliers with both figures, sized by what was spent', () => {
		const option = suppliers(t, w, data);
		expect(at(option, 'series.0.data')).toEqual([
			{ name: 'Kolkata Weavers Cooperative', supplierId: 's1', spent: 400_000, value: [12, 64.4, 400_000] },
			{ name: 'Tant Ghar', supplierId: 's2', spent: null, value: [5, 80, 0] },
		]);
		const size = fn(option, 'series.0.symbolSize');
		expect(size([0, 0, 400_000])).toBe(44);
		expect(size([0, 0, 0])).toBe(10);
		expect(fn(option, 'series.0.label.formatter')({ name: 'Kolkata Weavers Cooperative' })).toBe(
			'Kolkata Weavers C…',
		);
	});

	it('tells days, sell-through and spend, or a dash when the spend is not known', () => {
		const formatter = fn(suppliers(t, w, data), 'tooltip.formatter');
		const blue = t.s[0] as string;
		expect(
			formatter({ data: { name: 'Kolkata Weavers Cooperative', spent: 400_000, value: [12, 64.4, 400_000] } }),
		).toBe(
			`<b>Kolkata Weavers Cooperative</b>${tipRow(blue, 'ins_d18_days', '12')}${tipRow(blue, 'ins_d18_sold', '64%')}${tipRow(blue, 'ins_d18_bought', '₹4 L')}`,
		);
		expect(formatter({ data: { name: 'Tant Ghar', spent: null, value: [5, 80, 0] } })).toContain(
			tipRow(blue, 'ins_d18_bought', '—'),
		);
	});

	it('keeps a size scale with no suppliers', () => {
		expect(fn(suppliers(t, w, { ...frame, rows: [] }), 'series.0.symbolSize')([0, 0, 1])).toBe(44);
	});
});

describe('kindBars (D19)', () => {
	const data: InsightKindValueResponse = {
		...frame,
		rows: [
			{ kindId: 'k1', label: { en: 'Banarasi', bn: 'বেনারসি' }, value: 46_000 },
			{ kindId: 'k2', label: 'Unknown', value: null },
		],
	};

	it('draws a column per kind with a figure, in the kind colour', () => {
		const option = kindBars(t, data, 'Margin', 'bn');
		expect(at(option, 'xAxis.data')).toEqual(['বেনারসি']);
		expect(at(option, 'series.0.data')).toEqual([
			{
				value: 46_000,
				name: 'বেনারসি',
				kindId: 'k1',
				itemStyle: { color: palette(['k1'], t).get('k1'), borderRadius: [4, 4, 0, 0] },
			},
		]);
		expect(fn(option, 'series.0.label.formatter')({ value: 46_000 })).toBe('₹46k');
		expect(fn(option, 'yAxis.axisLabel.formatter')(46_000)).toBe('₹46k');
	});

	it('tells the kind and its rupees under the series name', () => {
		expect(
			fn(
				kindBars(t, data, 'Margin', 'en'),
				'tooltip.formatter',
			)({ name: 'Banarasi', color: '#abcdef', value: 46_000 }),
		).toBe(`<b>Banarasi</b>${tipRow('#abcdef', 'Margin', '₹46,000')}`);
	});
});

/* ================================================== D · who the customers are ==== */

describe('segments (D20)', () => {
	const data: InsightRfmResponse = {
		asOf: '2026-11-30',
		segments: [
			{ key: 'best', customers: 12, sales: 1 },
			{ key: 'quiet', customers: 40, sales: 0 },
			{ key: 'at_risk', customers: 0, sales: 0 },
			{ key: 'nudge', customers: 1234, sales: 0 },
		],
	};

	it('boxes each group that has people, quiet ones in grey', () => {
		expect(at(segments(t, w, data), 'series.0.data')).toEqual([
			{ name: 'ins_seg_best', key: 'best', value: 12, itemStyle: { color: t.s[0] } },
			{ name: 'ins_seg_quiet', key: 'quiet', value: 40, itemStyle: { color: t.ghost } },
			{ name: 'ins_seg_nudge', key: 'nudge', value: 1234, itemStyle: { color: t.s[3] } },
		]);
	});

	it('labels each box with its count and tells what to do in the tooltip', () => {
		const option = segments(t, w, data);
		expect(fn(option, 'series.0.label.formatter')({ name: 'Nudge', value: 1234 })).toBe('Nudge\n{c|1,234}');
		expect(fn(option, 'tooltip.formatter')({ name: 'Nudge', value: 1234, data: { key: 'nudge' } })).toBe(
			'<b>Nudge</b> · ins_customers_count(count=1,234)<div class="ins-tip-note ins-tip-wrap">ins_seg_nudge_do</div>',
		);
	});
});

describe('cohorts (D21)', () => {
	const data: InsightCohortsResponse = {
		cohorts: [
			{ month: '2026-09', customers: 10, retained: [40, null, 10] },
			{ month: '2026-10', customers: 5, retained: [20] },
		],
	};

	it('fills the months that have happened and leaves the rest blank', () => {
		const option = cohorts(t, w, data);
		expect(at(option, 'xAxis.data')).toEqual(['+1', '+2', '+3']);
		expect(at(option, 'yAxis.data')).toEqual(['Sep 26', 'Oct 26']);
		expect(at(option, 'series.0.data')).toEqual([
			{ value: [0, 0, 40], label: { color: ON_DARK } },
			{ value: [2, 0, 10], label: { color: ON_LIGHT } },
			{ value: [0, 1, 20], label: { color: ON_DARK } },
		]);
		expect(at(option, 'visualMap.max')).toBe(40);
	});

	it('tells the cohort, share and gap in the tooltip and labels whole percentages', () => {
		const option = cohorts(t, w, data);
		expect(fn(option, 'tooltip.formatter')({ value: [2, 0, 10] })).toBe(
			'ins_d21_tip(month=Sep 26, share=10, after=3)',
		);
		expect(fn(option, 'series.0.label.formatter')({ value: [0, 0, 39.6] })).toBe('40%');
	});

	it('keeps one column and a scale with no cohorts', () => {
		const empty = cohorts(t, w, { cohorts: [] });
		expect(at(empty, 'xAxis.data')).toEqual(['+1']);
		expect(at(empty, 'visualMap.max')).toBe(1);
	});
});

describe('repeatGap (D22)', () => {
	const data: InsightRepeatGapResponse = {
		buckets: [
			{ key: '0_30', share: 20 },
			{ key: '31_90', share: 50 },
			{ key: 'over_365', share: 30 },
		],
		medianDays: 45.4,
		repeatRate: 0.3,
	};

	it('names each wait and marks the bucket the middle wait falls in', () => {
		const option = repeatGap(t, w, data);
		expect(at(option, 'xAxis.data')).toEqual(['0–30', '31–90', 'ins_one_year_plus']);
		expect(at(option, 'series.0.data')).toEqual([20, 50, 30]);
		expect(at(option, 'series.0.markLine.data.0.xAxis')).toBe(1);
		expect(at(option, 'series.0.markLine.data.0.name')).toBe('ins_d22_middle(days=45)');
	});

	it('marks nothing without a middle wait, or when it falls past every bucket', () => {
		expect(at(repeatGap(t, w, { ...data, medianDays: null }), 'series.0.markLine.data')).toEqual([]);
		const short = { ...data, buckets: data.buckets.slice(0, 2), medianDays: 500 };
		expect(at(repeatGap(t, w, short), 'series.0.markLine.data')).toEqual([]);
	});

	it('tells the share and the wait in the tooltip', () => {
		expect(fn(repeatGap(t, w, data), 'tooltip.formatter')({ name: '31–90', value: 49.6 })).toBe(
			'ins_d22_tip(share=50, days=31–90)',
		);
	});
});

describe('billByState (D23)', () => {
	it('keeps known States that had a bill before, up to ten', () => {
		const data = breakdown([
			row('null', 10, { compareValue: 5 }),
			row('WB', 2000, { label: { en: 'West Bengal', bn: 'পশ্চিমবঙ্গ' }, compareValue: 1500 }),
			row('DL', 900, { label: '', compareValue: 1000 }),
			row('KA', 500, { compareValue: null }),
			row('TN', 500, { compareValue: 0 }),
		]);
		const option = billByState(t, w, data, 'bn');
		expect(at(option, 'yAxis.data')).toEqual(['পশ্চিমবঙ্গ', 'DL']);
		expect(at(option, 'series.2.data')).toEqual([
			[1500, 2000, 0],
			[1000, 900, 1],
		]);
		expect(at(option, 'legend.data')).toEqual(['ins_avg_bill_before', 'ins_avg_bill_now']);
		expect(fn(option, 'xAxis.axisLabel.formatter')(1500)).toBe('₹1.5k');
		const many = breakdown(Array.from({ length: 12 }, (_, index) => row(`S${index}`, 100, { compareValue: 90 })));
		expect(at(billByState(t, w, many, 'en'), 'yAxis.data')).toHaveLength(10);
	});
});

describe('abroadCountries (D24)', () => {
	const countries = ['US', 'GB', 'AE', 'CA', 'AU', 'SG', 'DE', 'FR', 'JP', 'NL', 'IT'];
	const data: InsightAbroadResponse = {
		...frame,
		rows: countries.map((country, index) => ({
			country,
			currency: index === 1 ? null : 'USD',
			sales: 46_000 - index * 1000,
			paypalFees: 1200,
			markup: 800,
		})),
	};

	it('keeps the top ten countries with the currency paid in on top', () => {
		const option = abroadCountries(t, w, data, 'en');
		expect(at(option, 'xAxis.data')).toHaveLength(10);
		expect(at(option, 'xAxis.data.0')).toBe('United States');
		expect(at(option, 'series.0.data.0')).toEqual({ name: 'US', value: 46_000, currency: 'USD' });
		expect(at(option, 'series.0.data.1')).toEqual({ name: 'GB', value: 45_000, currency: '' });
		expect(fn(option, 'series.0.label.formatter')({ data: { currency: 'USD' } })).toBe('USD');
		expect(fn(option, 'yAxis.axisLabel.formatter')(46_000)).toBe('₹46k');
	});

	it('tells the currency when known, then rupees, fees and markup', () => {
		const formatter = fn(abroadCountries(t, w, data, 'en'), 'tooltip.formatter');
		const rows = `${tipRow('#abcdef', 'ins_sales_in_rupees', '₹46,000')}${tipRow('#abcdef', 'ins_paypal_fees', '₹1,200')}${tipRow('#abcdef', 'ins_markup_kept', '₹800')}`;
		expect(formatter({ dataIndex: 0, color: '#abcdef' })).toBe(
			`<b>United States</b> · ins_paid_in(currency=USD)${rows}`,
		);
		expect(formatter({ dataIndex: 1, color: '#abcdef' })).toBe(
			`<b>United Kingdom</b>${tipRow('#abcdef', 'ins_sales_in_rupees', '₹45,000')}${tipRow('#abcdef', 'ins_paypal_fees', '₹1,200')}${tipRow('#abcdef', 'ins_markup_kept', '₹800')}`,
		);
	});
});

/* ================================================= E · where the money goes ==== */

describe('unitSteps (D25)', () => {
	const india: InsightUnitEconomicsResponse = {
		...frame,
		market: 'india',
		orders: 10,
		bill: 3000,
		gst: 150,
		cost: 1500,
		delivery: 0,
		courier: 100,
		courierFrom: 'parcels',
		fees: 60,
		packing: 20,
		markup: 0,
		left: 1170,
	};

	it('goes from the bill to what is left, with Indian courier and fee notes', () => {
		expect(unitSteps(w, india)).toEqual([
			{ name: 'ins_d25_bill', value: 3000, total: true },
			{ name: 'ins_d25_gst', value: -150 },
			{ name: 'ins_d25_cost', value: -1500 },
			{ name: 'ins_d25_courier', value: -100, note: 'ins_d25_courier_india' },
			{ name: 'ins_d25_fees', value: -60, note: 'ins_d25_fees_india' },
			{ name: 'ins_d25_packing', value: -20 },
			{ name: 'ins_d25_left', value: 1170, total: true },
		]);
	});

	it('adds the delivery paid for, and says where the courier cost comes from or that it is hidden', () => {
		const paid = unitSteps(w, { ...india, delivery: 80, courierFrom: 'average', left: 1250 });
		expect(paid.slice(3, 5)).toEqual([
			{ name: 'ins_step_delivery', value: 80, note: 'ins_d25_delivery_note' },
			{ name: 'ins_d25_courier', value: -100, note: 'ins_d25_courier_average' },
		]);
		const hidden = unitSteps(w, { ...india, courier: 0, courierFrom: 'hidden', left: 1270 });
		expect(hidden.map((step) => step.name)).not.toContain('ins_d25_courier');
		expect(hidden.at(-1)).toEqual({ name: 'ins_d25_left_hidden', value: 1270, total: true });
		const without = unitSteps(w, { ...india, courier: 0, courierFrom: 'hidden', fees: 0, left: 1330 });
		expect(without.map((step) => step.name)).not.toContain('ins_d25_fees');
		expect(courierWords(w, india)).toBeNull();
		expect(courierWords(w, { ...india, courierFrom: 'none' })).toBe('ins_d25_courier_none');
	});

	it('adds the markup kept on a foreign order', () => {
		const steps = unitSteps(w, { ...india, market: 'abroad', markup: 200, left: 1370 });
		expect(steps).toHaveLength(8);
		expect(steps[3]?.note).toBe('ins_d25_courier_abroad');
		expect(steps[4]?.note).toBe('ins_d25_fees_abroad');
		expect(steps[6]).toEqual({ name: 'ins_d25_markup', value: 200, note: 'ins_d25_markup_note' });
		expect(steps[7]).toEqual({ name: 'ins_d25_left', value: 1370, total: true });
	});
});

describe('marginHeat (D26)', () => {
	const banarasi = { en: 'Banarasi', bn: 'বেনারসি' };
	const data = breakdown([
		row('k1', 40, { label: banarasi, splitKey: '2026-10' }),
		row('k1', 20, { label: banarasi, splitKey: '2026-09' }),
		row('k2', 30, { label: '', splitKey: '2026-10' }),
	]);

	it('places each kind and month on a ramp from the lowest margin to the highest', () => {
		const option = marginHeat(t, w, data, 'bn');
		expect(at(option, 'xAxis.data')).toEqual(['Sep 26', 'Oct 26']);
		expect(at(option, 'yAxis.data')).toEqual(['বেনারসি', 'k2']);
		expect(at(option, 'series.0.data')).toEqual([
			{ value: [1, 0, 40], label: { color: ON_DARK } },
			{ value: [0, 0, 20], label: { color: ON_LIGHT } },
			{ value: [1, 1, 30], label: { color: ON_DARK } },
		]);
		expect(at(option, 'visualMap')).toMatchObject({ min: 20, max: 40 });
	});

	it('draws one margin at the top of the ramp', () => {
		const single = marginHeat(t, w, breakdown([row('k1', 25, { splitKey: '2026-10' })]), 'en');
		expect(at(single, 'series.0.data.0.label.color')).toBe(ON_DARK);
		expect(at(single, 'visualMap')).toMatchObject({ min: 25, max: 26 });
	});

	it('names the kind and month in the tooltip and labels whole percentages', () => {
		const option = marginHeat(t, w, data, 'en');
		expect(fn(option, 'tooltip.formatter')({ value: [1, 0, 40] })).toBe(
			'<b>Banarasi · Oct 26</b><br>ins_margin 40%',
		);
		expect(fn(option, 'series.0.label.formatter')({ value: [0, 0, 19.6] })).toBe('20%');
	});
});

describe('costs (D27)', () => {
	const data: InsightCostTreeResponse = {
		...frame,
		groups: [
			{
				id: 'g1',
				name: 'Staff',
				value: 500,
				children: [
					{ id: 'c1', name: 'Salaries', value: 400 },
					{ id: 'c2', name: 'Tea', value: 100 },
				],
			},
		],
	};

	it('puts the main heads inside and the details outside', () => {
		expect(at(costs(t, data), 'series.0.data')).toEqual([
			{
				name: 'Staff',
				id: 'g1',
				itemStyle: { color: palette(['g1'], t).get('g1') },
				children: [
					{ name: 'Salaries', id: 'c1', value: 400 },
					{ name: 'Tea', id: 'c2', value: 100 },
				],
			},
		]);
	});

	it('tells the path below the root and the rupees in the tooltip', () => {
		const html = fn(
			costs(t, data),
			'tooltip.formatter',
		)({ treePathInfo: [{ name: '' }, { name: 'Staff' }, { name: 'Salaries & tea' }], value: 400 });
		expect(html).toBe('<b>Staff › Salaries &amp; tea</b><br>₹400');
	});
});

/* ==================================================== F · how orders flow ==== */

describe('flow (D28)', () => {
	const data: InsightFlowResponse = {
		...frame,
		links: [
			{ source: 'placed', target: 'paid', value: 100 },
			{ source: 'paid', target: 'delivered', value: 80 },
			{ source: 'paid', target: 'cancelled', value: 5 },
			{ source: 'placed', target: 'not_paid', value: 10 },
			{ source: 'delivered', target: 'returned', value: 3 },
			{ source: 'paid', target: 'rto', value: 2 },
		],
	};

	it('colours each stage by where it went, blue for the main path', () => {
		const option = flow(t, w, data);
		expect(at(option, 'series.0.data')).toEqual([
			{ name: 'placed', itemStyle: { color: t.s[0], borderWidth: 0 } },
			{ name: 'paid', itemStyle: { color: t.s[0], borderWidth: 0 } },
			{ name: 'delivered', itemStyle: { color: t.s[2], borderWidth: 0 } },
			{ name: 'cancelled', itemStyle: { color: t.s[7], borderWidth: 0 } },
			{ name: 'not_paid', itemStyle: { color: t.ghost, borderWidth: 0 } },
			{ name: 'returned', itemStyle: { color: t.s[1], borderWidth: 0 } },
			{ name: 'rto', itemStyle: { color: t.s[7], borderWidth: 0 } },
		]);
		expect(at(option, 'series.0.links')).toEqual(data.links);
		expect(fn(option, 'series.0.label.formatter')({ name: 'paid' })).toBe('ins_flow_paid');
	});

	it('tells a step and its orders, or names a stage', () => {
		const formatter = fn(flow(t, w, data), 'tooltip.formatter');
		expect(formatter({ dataType: 'edge', name: '', data: { source: 'placed', target: 'paid', value: 1234 } })).toBe(
			'<b>ins_flow_placed → ins_flow_paid</b><br>ins_orders_count(count=1,234)',
		);
		expect(formatter({ name: 'paid', data: {} })).toBe('<b>ins_flow_paid</b>');
	});
});

describe('delivery (D29)', () => {
	const data: InsightDeliveryResponse = {
		...frame,
		zones: [
			{ zone: 'kolkata', count: 40, stats: [1, 2, 3, 4, 6] },
			{ zone: 'abroad', count: 0, stats: null },
			{ zone: 'metro', count: 12, stats: [2, 3, 4, 5, 9] },
		],
	};

	it('draws a box per zone with parcels', () => {
		const option = delivery(t, w, data);
		expect(at(option, 'xAxis.data')).toEqual(['ins_zone_kolkata', 'ins_zone_metro']);
		expect(at(option, 'series.0.data')).toEqual([
			[1, 2, 3, 4, 6],
			[2, 3, 4, 5, 9],
		]);
		expect(at(option, 'yAxis.name')).toBe('ins_days');
	});

	it('tells the parcels and the spread of days in the tooltip', () => {
		expect(fn(delivery(t, w, data), 'tooltip.formatter')({ dataIndex: 1 })).toBe(
			'<b>ins_zone_metro</b> · ins_parcels_count(count=12)<br>ins_d29_tip(low=3, high=5, middle=4, fastest=2, slowest=9)',
		);
	});
});

describe('returnsByState (D30)', () => {
	const data: InsightReturnsByStateResponse = {
		...frame,
		country: 'IN',
		homeCountry: 'IN',
		countries: [{ country: 'IN', orders: 63 }],
		rows: [
			{ state: 'DL', label: '', orders: 10, pieces: 20, returned: 2, undelivered: 1 },
			{
				state: 'WB',
				label: { en: 'West Bengal', bn: 'পশ্চিমবঙ্গ' },
				orders: 50,
				pieces: 0,
				returned: 0,
				undelivered: 0,
			},
			{ state: 'KA', label: 'Karnataka', orders: 3, pieces: 3, returned: 1, undelivered: 1 },
		],
	};

	it('puts the busiest States first with returned and undelivered shares, nothing when there are no sales', () => {
		const option = returnsByState(t, w, data, 'en');
		expect(at(option, 'xAxis.data')).toEqual(['West Bengal', 'DL', 'Karnataka']);
		expect(at(option, 'series.0.data')).toEqual([0, 10, 33.3]);
		expect(at(option, 'series.1.data')).toEqual([0, 10, 33.3]);
		expect(at(option, 'series.0.name')).toBe('ins_d30_returned');
		expect(at(option, 'series.1.name')).toBe('ins_d30_rto');
	});

	it('keeps the top ten States', () => {
		const many = {
			...data,
			rows: Array.from({ length: 12 }, (_, index) => ({
				state: `S${index}`,
				label: '',
				orders: index,
				pieces: 1,
				returned: 0,
				undelivered: 0,
			})),
		};
		expect(at(returnsByState(t, w, many, 'en'), 'xAxis.data.0')).toBe('S11');
		expect(at(returnsByState(t, w, many, 'en'), 'xAxis.data')).toHaveLength(10);
	});

	it('tells each share of orders in the tooltip', () => {
		const html = fn(
			returnsByState(t, w, data, 'en'),
			'tooltip.formatter',
		)([{ name: 'West Bengal', color: '#abcdef', seriesName: 'Returned', value: 10 }]);
		expect(html).toBe(`<b>West Bengal</b>${tipRow('#abcdef', 'Returned', 'ins_share_of_orders(share=10)')}`);
	});
});

/* ===================================== G · what shoppers want that we don't sell ==== */

describe('demand (D31)', () => {
	const item = (index: number): InsightDemandResponse['items'][number] => ({
		productId: `p${index}`,
		title: index ? { en: `Saree ${index}` } : { en: 'A Banarasi saree with a long name', bn: 'তাঁত' },
		score: 72.4 - index,
		parts: { faster: 10, hearts: 20, searches: 30, alerts: 5, soldOut: 7.4 },
	});
	const data: InsightDemandResponse = {
		...frame,
		items: Array.from({ length: 12 }, (_, index) => item(index)),
		searchesReady: true,
	};

	it('stacks the five parts of the score for the top ten sarees', () => {
		const option = demand(t, w, data, 'en');
		const parts = at(option, 'series') as Array<{ name: string; data: number[]; itemStyle: { color: string } }>;
		expect(parts.map((part) => part.name)).toEqual([
			'ins_demand_faster',
			'ins_demand_hearts',
			'ins_demand_searches',
			'ins_demand_alerts',
			'ins_demand_soldOut',
		]);
		expect(parts.map((part) => part.itemStyle.color)).toEqual([t.s[0], t.s[4], t.s[2], t.s[1], t.s[7]]);
		expect(parts[4]?.data).toHaveLength(10);
		expect(parts[4]?.data[0]).toBe(7.4);
		expect(at(option, 'yAxis.data.0')).toBe('A Banarasi saree with a l…');
	});

	it('tells the score and each part in points', () => {
		const html = fn(
			demand(t, w, data, 'bn'),
			'tooltip.formatter',
		)([{ dataIndex: 0, color: '#abcdef', seriesName: 'Faster', value: 9.6 }]);
		expect(html).toBe(
			`<b>তাঁত</b> · ins_demand_score(score=72)${tipRow('#abcdef', 'Faster', 'ins_points(count=10)')}`,
		);
	});
});

describe('searchMisses (D32)', () => {
	const data: InsightSearchMissesResponse = {
		...frame,
		daily: true,
		rows: Array.from({ length: 12 }, (_, index) => ({ query: `q${index + 1}`, count: 12 - index })),
	};

	it('lists the ten commonest searches, biggest at the top', () => {
		const option = searchMisses(t, w, data);
		expect(at(option, 'yAxis.data')).toEqual(['q10', 'q9', 'q8', 'q7', 'q6', 'q5', 'q4', 'q3', 'q2', 'q1']);
		expect(at(option, 'series.0.data.9')).toEqual({ name: 'q1', value: 12 });
		expect(fn(option, 'series.0.label.formatter')({ value: 12 })).toBe('ins_searches_count(count=12)');
	});

	it('escapes what shoppers typed in the tooltip', () => {
		expect(fn(searchMisses(t, w, data), 'tooltip.formatter')({ name: '<b>silk</b>', value: 5 })).toBe(
			'ins_d32_tip(query=&lt;b&gt;silk&lt;/b&gt;, count=5)',
		);
	});
});

describe('visitorFunnel (D33)', () => {
	it('draws the five steps in grey, with no tooltip', () => {
		const option = visitorFunnel(t, w);
		expect(at(option, 'tooltip')).toEqual({ show: false });
		expect(at(option, 'series.0.data')).toEqual([
			{ name: 'ins_d33_step_1', value: 100 },
			{ name: 'ins_d33_step_2', value: 62 },
			{ name: 'ins_d33_step_3', value: 14 },
			{ name: 'ins_d33_step_4', value: 6 },
			{ name: 'ins_d33_step_5', value: 3 },
		]);
		expect(at(option, 'series.0.itemStyle')).toEqual({
			color: t.grid,
			borderColor: t.ghost,
			borderWidth: 1,
			borderType: 'dashed',
		});
	});
});
