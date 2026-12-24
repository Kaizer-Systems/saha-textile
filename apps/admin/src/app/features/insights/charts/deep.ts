import { type ChartTokens, inkOn, withAlpha } from '@core/insights/chart-tokens';

import {
	base,
	categoryAxis,
	count,
	countryName,
	dayLabel,
	escapeHtml,
	fyName,
	inr,
	inrShort,
	legend,
	measured,
	monthLabel,
	nameIn,
	type Option,
	palette,
	percent,
	shorten,
	tip,
	tipRow,
	valueAxis,
	type Words,
} from './base';

import type { Step } from './everyday';
import type {
	InsightAbcResponse,
	InsightAbroadResponse,
	InsightBasketResponse,
	InsightBreakdownResponse,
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
	InsightLabel,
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

/**
 * Layer 2 of Business Insights: the Deep dive pictures D1–D33, each fed by its own API answer.
 * Words come from the admin's translation files; names of kinds, sarees and States from the shop's data.
 */

interface Api {
	value(index: number): number;
	coord(point: [number, number]): [number, number];
	size(point: [number, number]): [number, number];
}

/** The ramp position of a value between a low and a high, as a colour. */
function rampColour(t: ChartTokens, value: number, low: number, high: number): string {
	const ratio = high > low ? (value - low) / (high - low) : 1;
	return t.q[Math.max(0, Math.min(6, Math.round(ratio * 6)))] as string;
}

function heatRange(t: ChartTokens, low: number, high: number): Option {
	return {
		show: false,
		min: low,
		max: Math.max(high, low + 1),
		inRange: { color: [t.q[0], t.q[2], t.q[4], t.q[6]] },
	};
}

/* ======================================================= A · why sales moved ==== */

/** D1: last year → volume → price → mix → this year. Each step is named by which way it went. */
export function bridgeSteps(w: Words, d: InsightBridgeResponse): Step[] {
	return [
		{ name: w('ins_d1_last_year'), value: d.previous, total: true },
		{
			name: w(d.volume >= 0 ? 'ins_d1_more_pieces' : 'ins_d1_fewer_pieces'),
			value: d.volume,
			note: w('ins_d1_volume_note'),
		},
		{
			name: w(d.price >= 0 ? 'ins_d1_higher_prices' : 'ins_d1_lower_prices'),
			value: d.price,
			note: w('ins_d1_price_note'),
		},
		{
			name: w(d.mix >= 0 ? 'ins_d1_dearer_kinds' : 'ins_d1_cheaper_kinds'),
			value: d.mix,
			note: w('ins_d1_mix_note'),
		},
		{ name: w('ins_d1_this_year'), value: d.current, total: true },
	];
}

/** D2: every day of the range as a square. */
export function calendar(t: ChartTokens, w: Words, d: InsightCalendarResponse): Option {
	const max = Math.max(1, ...d.days.map((day) => day.sales));
	return base(t, {
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { value: [string, number] }) =>
				`<b>${escapeHtml(dayLabel(p.value[0], w))}</b><br>${inr(p.value[1])}`,
		}),
		visualMap: {
			min: 0,
			max,
			orient: 'horizontal',
			left: 'center',
			bottom: 0,
			itemHeight: 160,
			itemWidth: 10,
			text: [w('ins_busy'), w('ins_quiet')],
			textStyle: { color: t.muted, fontSize: 10 },
			inRange: { color: [t.q[0], t.q[2], t.q[4], t.q[6]] },
			calculable: false,
		},
		calendar: {
			range: [d.from, d.to],
			top: 22,
			left: 34,
			right: 8,
			bottom: 44,
			cellSize: ['auto', 'auto'],
			itemStyle: { color: t.grid, borderColor: t.surface, borderWidth: 2 },
			splitLine: { show: false },
			// ECharts counts Sunday as 0; the admin's weekday words count Monday as 0.
			dayLabel: {
				color: t.muted,
				fontSize: 10,
				firstDay: 1,
				nameMap: Array.from({ length: 7 }, (_, day) => w(`ins_weekday_short_${(day + 6) % 7}`)),
			},
			monthLabel: {
				color: t.muted,
				fontSize: 10,
				nameMap: Array.from({ length: 12 }, (_, month) => w(`ins_month_${month + 1}`)),
			},
			yearLabel: { show: false },
		},
		series: [
			{
				type: 'heatmap',
				coordinateSystem: 'calendar',
				data: d.days.map((day) => [day.day, day.sales]),
				itemStyle: { borderRadius: 2 },
			},
		],
	});
}

/**
 * D3: the twelve months around a circle from the books year's first month (Settings › Company, sent with the rings;
 * owner lock 12 Dec 2026), one ring of bars per financial year.
 */
export function seasonWheel(t: ChartTokens, w: Words, d: InsightSeasonWheelResponse): Option {
	const last = d.years.length - 1;
	return base(t, {
		legend: legend(t, { top: 0, left: 'center' }),
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { name: string; color: string; seriesName: string; value: number }) =>
				`<b>${escapeHtml(p.name)}</b>${tipRow(p.color, p.seriesName, inr(p.value))}`,
		}),
		polar: { radius: ['14%', '78%'], center: ['50%', '56%'] },
		angleAxis: {
			type: 'category',
			data: Array.from({ length: 12 }, (_, index) => w(`ins_month_${((index + d.startMonth - 1) % 12) + 1}`)),
			startAngle: 90,
			axisLine: { lineStyle: { color: t.axis } },
			axisLabel: { color: t.ink2, fontSize: 11 },
			axisTick: { show: false },
		},
		radiusAxis: {
			axisLabel: { show: false },
			axisLine: { show: false },
			axisTick: { show: false },
			splitLine: { lineStyle: { color: t.grid } },
		},
		series: d.years.map((year, index) => ({
			name: index === last ? w('ins_fy_so_far', { fy: fyName(year.fy) }) : fyName(year.fy),
			type: 'bar',
			coordinateSystem: 'polar',
			data: year.months,
			barGap: '6%',
			itemStyle: { color: t.s[last - index] },
		})),
	});
}

/** D4: how much busier each festival is than a normal day, India and abroad. */
export function festivalLift(t: ChartTokens, w: Words, d: InsightFestivalLiftResponse, lang: string): Option {
	const show = (value: unknown) => (typeof value === 'number' ? percent(value) : '—');
	return base(t, {
		grid: { left: 4, right: 8, top: 30, bottom: 4, containLabel: true },
		legend: legend(t),
		tooltip: tip(t, {
			trigger: 'axis',
			axisPointer: { type: 'shadow' },
			formatter: (params: Array<{ name: string; color: string; seriesName: string; value: unknown }>) =>
				`<b>${escapeHtml((params[0] as { name: string }).name)}</b> · ${escapeHtml(w('ins_d4_more_than_normal'))}${params.map((p) => tipRow(p.color, p.seriesName, show(p.value))).join('')}`,
		}),
		xAxis: categoryAxis(t, {
			data: d.rows.map((row) => nameIn(row.name, lang)),
			axisLabel: { color: t.muted, fontSize: 10, interval: 0 },
		}),
		yAxis: valueAxis(t, { axisLabel: { color: t.muted, fontSize: 11, formatter: show } }),
		series: [
			{
				name: w('ins_orders_in_india'),
				type: 'bar',
				barGap: '8%',
				data: d.rows.map((row) => row.india),
				itemStyle: { color: t.s[0], borderRadius: [4, 4, 0, 0] },
			},
			{
				name: w('ins_orders_from_abroad'),
				type: 'bar',
				data: d.rows.map((row) => row.abroad),
				itemStyle: { color: t.s[1], borderRadius: [4, 4, 0, 0] },
			},
		],
	});
}

/** D5: what happened (solid), the estimate (dashed) and the likely range (band). */
export function forecast(t: ChartTokens, w: Words, d: InsightForecastResponse): Option {
	const lastActual = d.weeks.reduce((last, week, index) => (week.actual === null ? last : index), -1);
	const band = withAlpha(t.s[0] as string, 0.16);
	return base(t, {
		grid: { left: 4, right: 10, top: 30, bottom: 4, containLabel: true },
		legend: legend(t, { data: [w('ins_actual'), w('ins_estimate'), w('ins_likely_range')] }),
		tooltip: tip(t, {
			trigger: 'axis',
			formatter: (params: Array<{ dataIndex: number }>) => {
				const week = d.weeks[
					(params[0] as { dataIndex: number }).dataIndex
				] as InsightForecastResponse['weeks'][number];
				const head = `<div class="ins-tip-head">${escapeHtml(w('ins_week_of', { day: dayLabel(week.start, w) }))}</div>`;
				if (week.actual !== null) return head + tipRow(t.s[0] as string, w('ins_actual'), inr(week.actual));
				const note = w('ins_likely_between', {
					low: inrShort(week.low as number),
					high: inrShort(week.high as number),
				});
				return `${head}${tipRow(t.s[0] as string, w('ins_estimate'), inr(week.estimate as number))}<div class="ins-tip-note">${escapeHtml(note)}</div>`;
			},
		}),
		xAxis: categoryAxis(t, {
			data: d.weeks.map((week) => dayLabel(week.start, w)),
			boundaryGap: false,
			axisLabel: { color: t.muted, fontSize: 10, hideOverlap: true },
		}),
		yAxis: valueAxis(t, { axisLabel: { color: t.muted, fontSize: 11, formatter: inrShort } }),
		series: [
			{
				id: 'low',
				type: 'line',
				data: d.weeks.map((week) => week.low),
				stack: 'band',
				symbol: 'none',
				lineStyle: { opacity: 0 },
				tooltip: { show: false },
			},
			{
				id: 'band',
				name: w('ins_likely_range'),
				type: 'line',
				data: d.weeks.map((week) => (week.low === null || week.high === null ? null : week.high - week.low)),
				stack: 'band',
				symbol: 'none',
				lineStyle: { opacity: 0 },
				areaStyle: { color: band },
				itemStyle: { color: band },
			},
			{
				id: 'actual',
				name: w('ins_actual'),
				type: 'line',
				data: d.weeks.map((week) => week.actual),
				symbol: 'none',
				lineStyle: { width: 2.2, color: t.s[0] },
				itemStyle: { color: t.s[0] },
			},
			{
				id: 'estimate',
				name: w('ins_estimate'),
				type: 'line',
				data: d.weeks.map((week, index) => (index === lastActual ? week.actual : week.estimate)),
				symbol: 'none',
				lineStyle: { width: 2, color: t.s[0], type: [6, 4] },
				itemStyle: { color: t.s[0] },
			},
		],
	});
}

/** D6: sales around a sale event against what was expected without it. */
export function eventPayoff(
	t: ChartTokens,
	w: Words,
	d: NonNullable<InsightEventsResponse['selected']>,
	event: InsightEventsResponse['events'][number],
	lang: string,
): Option {
	const first = d.days.findIndex((day) => day.day >= event.from);
	const last = d.days.reduce((end, day, index) => (day.day <= event.to ? index : end), first);
	const name = `${nameIn(event.name, lang)} (${dayLabel(event.from, w)} – ${dayLabel(event.to, w)})`;
	return base(t, {
		grid: { left: 4, right: 10, top: 30, bottom: 4, containLabel: true },
		legend: legend(t, { data: [w('ins_sales'), w('ins_d6_expected')] }),
		tooltip: tip(t, {
			trigger: 'axis',
			formatter: (
				params: Array<{ name: string; color: string; seriesName: string; value: number | null | undefined }>,
			) =>
				`<div class="ins-tip-head">${escapeHtml((params[0] as { name: string }).name)}</div>${params
					.filter((p) => typeof p.value === 'number')
					.map((p) => tipRow(p.color, p.seriesName, inr(p.value as number)))
					.join('')}`,
		}),
		xAxis: categoryAxis(t, {
			data: d.days.map((day) => dayLabel(day.day, w)),
			boundaryGap: false,
			axisLabel: { color: t.muted, fontSize: 10, hideOverlap: true },
		}),
		yAxis: valueAxis(t, { axisLabel: { color: t.muted, fontSize: 11, formatter: inrShort } }),
		series: [
			{
				name: w('ins_sales'),
				type: 'line',
				data: d.days.map((day) => day.actual),
				symbol: 'none',
				smooth: 0.2,
				lineStyle: { width: 2.2, color: t.s[0] },
				itemStyle: { color: t.s[0] },
				markArea: {
					silent: true,
					itemStyle: { color: t.band },
					label: { color: t.muted, fontSize: 10 },
					data: first < 0 ? [] : [[{ name, xAxis: first }, { xAxis: last }]],
				},
			},
			{
				name: w('ins_d6_expected'),
				type: 'line',
				data: d.days.map((day) => day.expected),
				symbol: 'none',
				lineStyle: { width: 1.6, color: t.ghost, type: [5, 4] },
				itemStyle: { color: t.ghost },
			},
		],
	});
}

/* ======================================== B · which products earn their place ==== */

/** D7: sarees best first, with the running total and the A, B and C stretches. */
export function pareto(t: ChartTokens, w: Words, d: InsightAbcResponse, lang: string): Option {
	const items = d.items;
	const a = items.filter((item) => item.abc === 'A').length;
	const b = items.filter((item) => item.abc === 'B').length;
	const stretches = [
		{ name: w('ins_d7_a'), from: 0, to: a - 1, colour: withAlpha(t.s[0] as string, 0.12) },
		{ name: 'B', from: a, to: a + b - 1, colour: t.band },
		{ name: 'C', from: a + b, to: items.length - 1, colour: 'rgba(0,0,0,0)' },
	].filter((stretch) => stretch.to >= stretch.from);
	return base(t, {
		grid: { left: 4, right: 10, top: 30, bottom: 24, containLabel: true },
		legend: legend(t, { data: [w('ins_share_of_sales'), w('ins_running_total')] }),
		tooltip: tip(t, {
			trigger: 'axis',
			formatter: (params: Array<{ dataIndex: number; color: string; seriesName: string; value: number }>) =>
				`<b>${escapeHtml(nameIn(items[(params[0] as { dataIndex: number }).dataIndex]?.title, lang))}</b>${params.map((p) => tipRow(p.color, p.seriesName, `${p.value.toFixed(1)}%`)).join('')}`,
		}),
		xAxis: categoryAxis(t, {
			data: items.map((_, index) => index + 1),
			name: w('ins_d7_axis'),
			nameLocation: 'middle',
			nameGap: 22,
			nameTextStyle: { color: t.muted, fontSize: 10 },
			axisLabel: { color: t.muted, fontSize: 10 },
		}),
		yAxis: valueAxis(t, { max: 100, axisLabel: { color: t.muted, fontSize: 11, formatter: '{value}%' } }),
		series: [
			{
				name: w('ins_share_of_sales'),
				type: 'bar',
				data: items.map((item) => item.share),
				barWidth: '64%',
				itemStyle: { color: t.s[0], borderRadius: [3, 3, 0, 0] },
				markArea: {
					silent: true,
					label: { color: t.muted, fontSize: 11, fontWeight: 600, position: 'insideTop' },
					data: stretches.map((stretch) => [
						{ name: stretch.name, xAxis: stretch.from, itemStyle: { color: stretch.colour } },
						{ xAxis: stretch.to },
					]),
				},
			},
			{
				name: w('ins_running_total'),
				type: 'line',
				data: items.map((item) => item.cumulative),
				symbolSize: 5,
				lineStyle: { width: 2, color: t.s[1] },
				itemStyle: { color: t.s[1] },
			},
		],
	});
}

const ABC = ['A', 'B', 'C'] as const;
const XYZ = ['X', 'Y', 'Z'] as const;

/** D8: how many sarees sit in each of the nine ABC × XYZ squares, with how to stock them. */
export function abcXyz(t: ChartTokens, w: Words, d: InsightAbcResponse): Option {
	const counts = new Map(d.matrix.map((cell) => [`${cell.abc}${cell.xyz}`, cell.count]));
	const max = Math.max(1, ...d.matrix.map((cell) => cell.count));
	const data = ABC.flatMap((abc, y) =>
		XYZ.map((xyz, x) => {
			const value = counts.get(`${abc}${xyz}`) ?? 0;
			return {
				value: [x, y, value],
				cell: `${abc}${xyz}`,
				label: { color: inkOn(rampColour(t, value, 0, max)) },
			};
		}),
	);
	const advice = (cell: string) => w(`ins_d8_do_${cell}`);
	return base(t, {
		grid: { left: 4, right: 8, top: 4, bottom: 4, containLabel: true },
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { data: { cell: string; value: [number, number, number] } }) =>
				`<b>${escapeHtml(`${w(`ins_d8_row_${p.data.cell[0]}`)} · ${w(`ins_d8_col_${p.data.cell[1]}`)}`)}</b><br>${escapeHtml(w('ins_products_count', { count: p.data.value[2] }))}<div class="ins-tip-note">${escapeHtml(advice(p.data.cell))}</div>`,
		}),
		xAxis: categoryAxis(t, {
			data: XYZ.map((xyz) => w(`ins_d8_col_${xyz}`)),
			position: 'top',
			axisLabel: { color: t.ink2, fontSize: 11, interval: 0 },
			axisLine: { show: false },
		}),
		yAxis: categoryAxis(t, {
			data: ABC.map((abc) => w(`ins_d8_row_${abc}`)),
			inverse: true,
			axisLabel: { color: t.ink2, fontSize: 11 },
			axisLine: { show: false },
		}),
		visualMap: heatRange(t, 0, max),
		series: [
			{
				type: 'heatmap',
				data,
				itemStyle: { borderColor: t.surface, borderWidth: 3, borderRadius: 6 },
				label: {
					show: true,
					fontSize: 11,
					lineHeight: 15,
					formatter: (p: { data: { cell: string; value: [number, number, number] } }) =>
						`{n|${p.data.value[2]}}\n${advice(p.data.cell).split(/[.।]/)[0]}`,
					rich: { n: { fontSize: 18, fontWeight: 700, lineHeight: 22 } },
				},
			},
		],
	});
}

/** D9: kinds on a growth (right) and margin (up) map; bubble size is sales; dashed lines are the averages. */
export function portfolio(t: ChartTokens, w: Words, d: InsightPortfolioResponse, lang: string): Option {
	const points = d.rows.filter((row) => row.growth !== null && row.marginPct !== null) as Array<{
		kindId: string;
		label: InsightLabel;
		growth: number;
		marginPct: number;
		sales: number;
	}>;
	const avg = (values: number[]) => values.reduce((total, value) => total + value, 0) / Math.max(1, values.length);
	const biggest = Math.max(1, ...points.map((point) => point.sales));
	const corner = (text: string, place: Option, colour: string) => ({
		type: 'text',
		...place,
		style: { text, fill: colour, font: `600 11px ${t.font}` },
	});
	return base(t, {
		grid: { left: 8, right: 24, top: 34, bottom: 30, containLabel: true },
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { data: { name: string; value: [number, number, number] } }) =>
				`<b>${escapeHtml(p.data.name)}</b>${tipRow(t.s[0] as string, w('ins_growth_on_last_year'), percent(p.data.value[0]))}${tipRow(t.s[0] as string, w('ins_margin'), `${p.data.value[1].toFixed(0)}%`)}${tipRow(t.s[0] as string, w('ins_sales'), inrShort(p.data.value[2]))}`,
		}),
		xAxis: valueAxis(t, {
			scale: true,
			name: w('ins_d9_x'),
			nameLocation: 'middle',
			nameGap: 24,
			nameTextStyle: { color: t.muted, fontSize: 11 },
			axisLabel: { color: t.muted, fontSize: 10, formatter: '{value}%' },
			splitLine: { show: false },
		}),
		yAxis: valueAxis(t, {
			scale: true,
			name: w('ins_d9_y'),
			nameTextStyle: { color: t.muted, fontSize: 11 },
			axisLabel: { color: t.muted, fontSize: 10, formatter: '{value}%' },
			splitLine: { show: false },
		}),
		series: [
			{
				type: 'scatter',
				data: points.map((point) => ({
					name: nameIn(point.label, lang),
					kindId: point.kindId,
					value: [point.growth, point.marginPct, point.sales],
				})),
				symbolSize: (value: [number, number, number]) => 14 + 38 * Math.sqrt(value[2] / biggest),
				itemStyle: { color: withAlpha(t.s[0] as string, 0.3), borderColor: t.s[0], borderWidth: 1.5 },
				label: {
					show: true,
					formatter: (p: { name: string }) => shorten(p.name, 14),
					position: 'top',
					color: t.ink2,
					fontSize: 11,
				},
				labelLayout: { hideOverlap: false, moveOverlap: 'shiftY' },
				markLine: {
					silent: true,
					symbol: 'none',
					lineStyle: { color: t.axis, type: [4, 4] },
					label: { show: false },
					data: [{ xAxis: avg(points.map((p) => p.growth)) }, { yAxis: avg(points.map((p) => p.marginPct)) }],
				},
			},
		],
		graphic: [
			corner(w('ins_d9_top_right'), { right: 30, top: 38 }, t.good),
			corner(w('ins_d9_top_left'), { left: 60, top: 38 }, t.muted),
			corner(w('ins_d9_bottom_right'), { right: 30, bottom: 50 }, t.muted),
			corner(w('ins_d9_bottom_left'), { left: 60, bottom: 50 }, t.bad),
		],
	});
}

export interface DumbbellRow {
	name: string;
	a: number;
	b: number;
}

/** Two values per row joined by a line: before (grey) and after (blue). */
export function dumbbell(
	t: ChartTokens,
	rows: readonly DumbbellRow[],
	names: { a: string; b: string },
	show: (value: number) => string,
	min?: number,
): Option {
	return base(t, {
		grid: { left: 4, right: 30, top: 28, bottom: 4, containLabel: true },
		legend: legend(t, { data: [names.a, names.b] }),
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { value: [number, number, number] }) =>
				`<b>${escapeHtml((rows[p.value[2]] as DumbbellRow).name)}</b>${tipRow(t.ghost, names.a, show(p.value[0]))}${tipRow(t.s[0] as string, names.b, show(p.value[1]))}`,
		}),
		xAxis: valueAxis(t, {
			min,
			scale: min === undefined,
			axisLabel: { color: t.muted, fontSize: 10, formatter: show },
		}),
		yAxis: categoryAxis(t, {
			data: rows.map((row) => row.name),
			inverse: true,
			axisLabel: { color: t.ink2, fontSize: 11 },
		}),
		series: [
			{ name: names.a, type: 'scatter', data: [], itemStyle: { color: t.ghost } },
			{ name: names.b, type: 'scatter', data: [], itemStyle: { color: t.s[0] } },
			{
				type: 'custom',
				data: rows.map((row, index) => [row.a, row.b, index]),
				encode: { x: [0, 1], y: 2 },
				renderItem: (_params: unknown, api: Api) => {
					const from = api.coord([api.value(0), api.value(2)]);
					const to = api.coord([api.value(1), api.value(2)]);
					return {
						type: 'group',
						children: [
							{
								type: 'line',
								shape: { x1: from[0], y1: from[1], x2: to[0], y2: to[1] },
								style: { stroke: t.axis, lineWidth: 3 },
							},
							{
								type: 'circle',
								shape: { cx: from[0], cy: from[1], r: 6 },
								style: { fill: t.ghost, stroke: t.surface, lineWidth: 2 },
							},
							{
								type: 'circle',
								shape: { cx: to[0], cy: to[1], r: 7 },
								style: { fill: t.s[0], stroke: t.surface, lineWidth: 2 },
							},
						],
					};
				},
			},
		],
	});
}

/** D10: share of each kind's season stock that sold, last season against this one. */
export function sellThroughBells(t: ChartTokens, w: Words, d: InsightSellThroughResponse, lang: string): Option {
	const rows = d.rows
		.filter((row) => row.previous !== null && row.current !== null)
		.map((row) => ({ name: nameIn(row.label, lang), a: row.previous as number, b: row.current as number }));
	const names = {
		a: nameIn(d.previous?.name, lang) || w('ins_last_season'),
		b: nameIn(d.current?.name, lang) || w('ins_this_season'),
	};
	return dumbbell(t, rows, names, (value) => `${Math.round(value)}%`);
}

/** D11: what each ₹100 of stock (at cost) earned in margin. */
export function gmroiLollipop(t: ChartTokens, w: Words, d: InsightKindValueResponse, lang: string): Option {
	const rows = d.rows.filter((row) => row.value !== null).sort((x, y) => (y.value as number) - (x.value as number));
	const per100 = (ratio: number) => `₹${Math.round(ratio * 100)}`;
	return base(t, {
		grid: { left: 4, right: 36, top: 8, bottom: 4, containLabel: true },
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { value: [number, number] }) =>
				`<b>${escapeHtml(nameIn(rows[p.value[1]]?.label, lang))}</b><br>${escapeHtml(w('ins_d11_tip', { amount: per100(p.value[0]) }))}`,
		}),
		xAxis: valueAxis(t, { min: 0, axisLabel: { color: t.muted, fontSize: 10, formatter: per100 } }),
		yAxis: categoryAxis(t, {
			data: rows.map((row) => nameIn(row.label, lang)),
			inverse: true,
			axisLabel: { color: t.ink2, fontSize: 11 },
		}),
		series: [
			{
				type: 'custom',
				data: rows.map((row, index) => [row.value, index]),
				encode: { x: 0, y: 1 },
				renderItem: (_params: unknown, api: Api) => {
					const start = api.coord([0, api.value(1)]);
					const end = api.coord([api.value(0), api.value(1)]);
					return {
						type: 'group',
						children: [
							{
								type: 'line',
								shape: { x1: start[0], y1: start[1], x2: end[0], y2: end[1] },
								style: { stroke: t.s[0], lineWidth: 2 },
							},
							{
								type: 'circle',
								shape: { cx: end[0], cy: end[1], r: 6 },
								style: { fill: t.s[0], stroke: t.surface, lineWidth: 2 },
							},
							{
								type: 'text',
								style: {
									text: per100(api.value(0)),
									x: end[0] + 10,
									y: end[1],
									verticalAlign: 'middle',
									fill: t.ink2,
									font: `11px ${t.font}`,
								},
							},
						],
					};
				},
			},
		],
	});
}

/** D12: share of stock sold for each fabric (rows) and colour (columns). */
export function fabricColour(t: ChartTokens, w: Words, d: InsightMatrixResponse, lang: string): Option {
	const label = (key: string) => nameIn(d.labels[key], lang) || key;
	const data = d.cells.map((cell) => ({
		value: [d.columns.indexOf(cell.column), d.rows.indexOf(cell.row), cell.value],
		label: { color: inkOn(rampColour(t, cell.value, 0, 100)) },
	}));
	return base(t, {
		grid: { left: 4, right: 8, top: 4, bottom: 4, containLabel: true },
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { value: [number, number, number] }) => {
				const verdict = p.value[2] > 85 ? 'ins_d12_buy_more' : p.value[2] < 20 ? 'ins_d12_stop_buying' : null;
				return `<b>${escapeHtml(`${label(d.rows[p.value[1]] as string)} · ${label(d.columns[p.value[0]] as string)}`)}</b><br>${escapeHtml(w('ins_d12_sold_share', { share: p.value[2] }))}${verdict ? `<br><b>${escapeHtml(w(verdict))}</b>` : ''}`;
			},
		}),
		xAxis: categoryAxis(t, {
			data: d.columns.map(label),
			position: 'top',
			axisLabel: { color: t.ink2, fontSize: 10, interval: 0 },
			axisLine: { show: false },
		}),
		yAxis: categoryAxis(t, {
			data: d.rows.map(label),
			inverse: true,
			axisLabel: { color: t.ink2, fontSize: 11 },
			axisLine: { show: false },
		}),
		visualMap: heatRange(t, 0, 100),
		series: [
			{
				type: 'heatmap',
				data,
				itemStyle: { borderColor: t.surface, borderWidth: 2, borderRadius: 4 },
				label: {
					show: true,
					formatter: (p: { value: [number, number, number] }) => `${p.value[2]}%`,
					fontSize: 10,
				},
			},
		],
	});
}

/** D13: every order's bill as a dot (spread sideways), with the middle order as a bar. */
export function orderDots(t: ChartTokens, w: Words, d: InsightOrderValuesResponse, lang: string): Option {
	const names = d.kinds.map((kind) => nameIn(kind.label, lang));
	const dots = d.kinds.flatMap((kind, index) =>
		kind.values.filter((value) => value > 0).map((value) => [index, value]),
	);
	return base(t, {
		grid: { left: 4, right: 8, top: 24, bottom: 4, containLabel: true },
		legend: legend(t, { data: [w('ins_one_order'), w('ins_middle_order')] }),
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { seriesIndex: number; value: [number, number] }) =>
				`${p.seriesIndex ? `<b>${escapeHtml(w('ins_middle_order'))}</b><br>` : ''}${escapeHtml(names[p.value[0]] as string)}: ${inr(p.value[1])}`,
		}),
		xAxis: [
			categoryAxis(t, {
				data: names,
				jitter: 34,
				jitterOverlap: false,
				axisLabel: { color: t.ink2, fontSize: 11 },
			}),
			categoryAxis(t, { data: names, show: false }),
		],
		yAxis: valueAxis(t, { type: 'log', axisLabel: { color: t.muted, fontSize: 10, formatter: inrShort } }),
		series: [
			{
				name: w('ins_one_order'),
				type: 'scatter',
				data: dots,
				symbolSize: 6,
				itemStyle: { color: t.s[0], opacity: 0.6 },
			},
			{
				name: w('ins_middle_order'),
				type: 'scatter',
				xAxisIndex: 1,
				data: d.kinds.map((kind, index) => [index, kind.median]),
				symbol: 'rect',
				symbolSize: [34, 3],
				itemStyle: { color: t.ink },
				z: 5,
			},
		],
	});
}

/** D14: kinds that often share an order, joined by bands as thick as how often. */
export function basket(t: ChartTokens, w: Words, d: InsightBasketResponse, lang: string): Option {
	const names = new Map(d.nodes.map((node) => [node.kindId, nameIn(node.label, lang) || node.kindId]));
	const colours = palette(
		d.nodes.map((node) => node.kindId),
		t,
	);
	const name = (kindId: string) => names.get(kindId) ?? kindId;
	return base(t, {
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: {
				dataType?: string;
				name: string;
				data: { source: string; target: string; value: number; lift: number };
			}) =>
				p.dataType === 'edge'
					? `<b>${escapeHtml(`${name(p.data.source)} + ${name(p.data.target)}`)}</b><br>${escapeHtml(w('ins_d14_both', { count: p.data.value, lift: p.data.lift.toFixed(1) }))}`
					: `<b>${escapeHtml(name(p.name))}</b>`,
		}),
		series: [
			{
				type: 'chord',
				radius: ['64%', '72%'],
				center: ['50%', '52%'],
				padAngle: 3,
				minAngle: 6,
				label: {
					show: true,
					color: t.ink2,
					fontSize: 11,
					formatter: (p: { name: string }) => shorten(name(p.name), 16),
				},
				lineStyle: { opacity: 0.32, color: 'source' },
				emphasis: { focus: 'adjacency', lineStyle: { opacity: 0.7 } },
				data: d.nodes.map((node) => ({ name: node.kindId, itemStyle: { color: colours.get(node.kindId) } })),
				links: d.links.map((link) => ({ source: link.a, target: link.b, value: link.orders, lift: link.lift })),
			},
		],
	});
}

/** A Pareto of counted reasons: bars biggest first and the running total. */
function paretoCounts(
	t: ChartTokens,
	w: Words,
	rows: Array<{ name: string; share: number }>,
	barName: string,
	colour: string,
): Option {
	let running = 0;
	const cumulative = rows.map((row) => (running += row.share));
	return base(t, {
		grid: { left: 4, right: 10, top: 30, bottom: 4, containLabel: true },
		legend: legend(t, { data: [barName, w('ins_running_total')] }),
		tooltip: tip(t, {
			trigger: 'axis',
			formatter: (params: Array<{ name: string; color: string; seriesName: string; value: number }>) =>
				`<b>${escapeHtml((params[0] as { name: string }).name)}</b>${params.map((p) => tipRow(p.color, p.seriesName, `${Math.round(p.value)}%`)).join('')}`,
		}),
		xAxis: categoryAxis(t, {
			data: rows.map((row) => row.name),
			axisLabel: { color: t.muted, fontSize: 10, interval: 0, width: 72, overflow: 'break' },
		}),
		yAxis: valueAxis(t, { max: 100, axisLabel: { color: t.muted, fontSize: 11, formatter: '{value}%' } }),
		series: [
			{
				name: barName,
				type: 'bar',
				barWidth: '56%',
				data: rows.map((row) => row.share),
				itemStyle: { color: colour, borderRadius: [4, 4, 0, 0] },
			},
			{
				name: w('ins_running_total'),
				type: 'line',
				data: cumulative,
				symbolSize: 6,
				lineStyle: { width: 2, color: t.s[0] },
				itemStyle: { color: t.s[0] },
			},
		],
	});
}

/** D15: return reasons, most first, with the running total. */
export function returnReasons(t: ChartTokens, w: Words, d: InsightCountRowsResponse): Option {
	const rows = [...d.rows]
		.sort((x, y) => y.count - x.count)
		.map((row) => ({ name: w(`ins_reason_${row.key}`), share: row.share }));
	return paretoCounts(t, w, rows, w('ins_share_of_returns'), t.s[7] as string);
}

/* ============================================ C · what to restock, and when ==== */

/** D16: one saree's stock, the order-again line, safety stock and when orders went out and arrived. */
export function reorder(t: ChartTokens, w: Words, d: InsightReorderResponse): Option {
	const metres = d.variant?.soldBy === 'metre';
	const at = (day: string) => d.days.indexOf(day);
	const pin = (day: string, word: string, colour: string) => ({
		coord: [at(day), d.stock[at(day)]],
		value: word,
		itemStyle: { color: colour, borderColor: t.surface, borderWidth: 2 },
	});
	return base(t, {
		grid: { left: 4, right: 12, top: 34, bottom: 4, containLabel: true },
		tooltip: tip(t, {
			trigger: 'axis',
			formatter: (params: Array<{ name: string; value: number }>) => {
				const first = params[0] as { name: string; value: number };
				return `<div class="ins-tip-head">${escapeHtml(first.name)}</div>${tipRow(t.s[0] as string, w(metres ? 'ins_metres_in_stock' : 'ins_pieces_in_stock'), measured(w, first.value, metres ? 'metre' : 'piece'))}`;
			},
		}),
		xAxis: categoryAxis(t, {
			data: d.days.map((day) => dayLabel(day, w)),
			boundaryGap: false,
			axisLabel: { color: t.muted, fontSize: 10, hideOverlap: true },
		}),
		yAxis: valueAxis(t, {
			name: w(metres ? 'ins_metres' : 'ins_pieces'),
			nameTextStyle: { color: t.muted, fontSize: 10 },
		}),
		series: [
			{
				type: 'line',
				data: d.stock,
				symbol: 'none',
				lineStyle: { width: 2, color: t.s[0] },
				areaStyle: { color: withAlpha(t.s[0] as string, 0.12) },
				markLine: {
					silent: true,
					symbol: 'none',
					data: [
						{
							yAxis: d.reorderPoint,
							name: w(metres ? 'ins_d16_order_again_at_metres' : 'ins_d16_order_again_at', {
								count: Math.round(d.reorderPoint),
							}),
							lineStyle: { color: t.s[1], width: 1.5, type: 'solid' },
							label: { formatter: '{b}', position: 'insideStartBottom', color: t.ink2, fontSize: 10 },
						},
					],
				},
				markArea: {
					silent: true,
					data: [
						[
							{ yAxis: 0, name: w('ins_safety_stock'), itemStyle: { color: t.band } },
							{ yAxis: d.safetyStock },
						],
					],
					label: { color: t.muted, fontSize: 10, position: 'insideBottomLeft' },
				},
				markPoint: {
					symbol: 'circle',
					symbolSize: 10,
					label: {
						show: true,
						position: 'top',
						fontSize: 10,
						color: t.ink2,
						formatter: (p: { value: string }) => p.value,
					},
					data: [
						...d.orders
							.filter((day) => at(day) >= 0)
							.map((day) => pin(day, w('ins_order'), t.s[1] as string)),
						...d.arrivals
							.filter((day) => at(day) >= 0)
							.map((day) => pin(day, w('ins_arrives'), t.s[2] as string)),
					],
				},
			},
		],
	});
}

/** D17: weeks each kind's stock lasts; the green band is healthy. */
export function cover(t: ChartTokens, w: Words, d: InsightKindValueResponse, lang: string): Option {
	const rows = d.rows.filter((row) => row.value !== null) as Array<{
		kindId: string;
		label: InsightLabel;
		value: number;
	}>;
	const colour = (weeks: number) => (weeks < 4 ? t.critical : weeks < 6 ? t.warn : weeks > 14 ? t.serious : t.s[0]);
	const mark = (weeks: number) => (weeks < 4 ? `  ▲ ${w('ins_low')}` : weeks > 14 ? `  ▼ ${w('ins_too_much')}` : '');
	return base(t, {
		grid: { left: 4, right: 90, top: 8, bottom: 4, containLabel: true },
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { name: string; value: number }) =>
				`<b>${escapeHtml(p.name)}</b><br>${escapeHtml(w('ins_d17_tip', { weeks: p.value }))}`,
		}),
		xAxis: valueAxis(t, {
			axisLabel: {
				color: t.muted,
				fontSize: 10,
				formatter: (value: number) => w('ins_weeks_short', { weeks: value }),
			},
		}),
		yAxis: categoryAxis(t, {
			data: rows.map((row) => nameIn(row.label, lang)),
			inverse: true,
			axisLabel: { color: t.ink2, fontSize: 11 },
		}),
		series: [
			{
				type: 'bar',
				barWidth: '56%',
				data: rows.map((row) => ({
					value: row.value,
					name: nameIn(row.label, lang),
					kindId: row.kindId,
					itemStyle: { color: colour(row.value), borderRadius: [0, 4, 4, 0] },
				})),
				label: {
					show: true,
					position: 'right',
					color: t.ink2,
					fontSize: 10,
					formatter: (p: { value: number }) => `${w('ins_weeks_short', { weeks: p.value })}${mark(p.value)}`,
				},
				markArea: {
					silent: true,
					itemStyle: { color: withAlpha(t.good, 0.12) },
					label: { color: t.good, fontSize: 10, position: 'insideTop' },
					data: [[{ name: w('ins_d17_healthy'), xAxis: 6 }, { xAxis: 10 }]],
				},
			},
		],
	});
}

/** D18: suppliers by delivery days (left is faster) and how well their goods sell (up); size is money spent. */
export function suppliers(t: ChartTokens, w: Words, d: InsightSupplierResponse): Option {
	const rows = d.rows.filter((row) => row.leadDays !== null && row.sellThrough !== null);
	const biggest = Math.max(1, ...rows.map((row) => row.spent ?? 0));
	return base(t, {
		grid: { left: 8, right: 20, top: 20, bottom: 30, containLabel: true },
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { data: { name: string; spent: number | null; value: [number, number, number] } }) =>
				`<b>${escapeHtml(p.data.name)}</b>${tipRow(t.s[0] as string, w('ins_d18_days'), String(p.data.value[0]))}${tipRow(t.s[0] as string, w('ins_d18_sold'), `${Math.round(p.data.value[1])}%`)}${tipRow(t.s[0] as string, w('ins_d18_bought'), p.data.spent === null ? '—' : inrShort(p.data.spent))}`,
		}),
		xAxis: valueAxis(t, {
			scale: true,
			name: w('ins_d18_x'),
			nameLocation: 'middle',
			nameGap: 24,
			nameTextStyle: { color: t.muted, fontSize: 10 },
			splitLine: { show: false },
		}),
		yAxis: valueAxis(t, {
			scale: true,
			name: w('ins_d18_y'),
			nameTextStyle: { color: t.muted, fontSize: 10 },
			axisLabel: { color: t.muted, fontSize: 10, formatter: '{value}%' },
			splitLine: { show: false },
		}),
		series: [
			{
				type: 'scatter',
				data: rows.map((row) => ({
					name: row.name,
					supplierId: row.supplierId,
					spent: row.spent,
					value: [row.leadDays, row.sellThrough, row.spent ?? 0],
				})),
				symbolSize: (value: [number, number, number]) => 10 + 34 * Math.sqrt(value[2] / biggest),
				itemStyle: { color: withAlpha(t.s[0] as string, 0.3), borderColor: t.s[0], borderWidth: 1.5 },
				label: {
					show: true,
					formatter: (p: { name: string }) => shorten(p.name, 18),
					position: 'right',
					color: t.ink2,
					fontSize: 10,
				},
				labelLayout: { moveOverlap: 'shiftY' },
			},
		],
	});
}

/** One rupee figure per kind as columns, each kind in its own colour (D19). */
export function kindBars(t: ChartTokens, d: InsightKindValueResponse, seriesName: string, lang: string): Option {
	const rows = d.rows.filter((row) => row.value !== null);
	const colours = palette(
		rows.map((row) => row.kindId),
		t,
	);
	return base(t, {
		grid: { left: 4, right: 8, top: 22, bottom: 4, containLabel: true },
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { name: string; color: string; value: number }) =>
				`<b>${escapeHtml(p.name)}</b>${tipRow(p.color, seriesName, inr(p.value))}`,
		}),
		xAxis: categoryAxis(t, {
			data: rows.map((row) => nameIn(row.label, lang)),
			axisLabel: { color: t.muted, fontSize: 10, interval: 0, rotate: 30 },
		}),
		yAxis: valueAxis(t, { axisLabel: { color: t.muted, fontSize: 11, formatter: inrShort } }),
		series: [
			{
				type: 'bar',
				barWidth: '58%',
				data: rows.map((row) => ({
					value: row.value,
					name: nameIn(row.label, lang),
					kindId: row.kindId,
					itemStyle: { color: colours.get(row.kindId), borderRadius: [4, 4, 0, 0] },
				})),
				label: {
					show: true,
					position: 'top',
					color: t.ink2,
					fontSize: 10,
					formatter: (p: { value: number }) => inrShort(p.value),
				},
				universalTransition: { enabled: true, divideShape: 'clone' },
			},
		],
	});
}

/* ================================================== D · who the customers are ==== */

const SEGMENT_COLOUR = { best: 0, loyal: 2, new: 6, nudge: 3, at_risk: 7 } as const;

/** D20: six customer groups as boxes sized by how many people. */
export function segments(t: ChartTokens, w: Words, d: InsightRfmResponse): Option {
	return base(t, {
		tooltip: tip(t, {
			formatter: (p: { name: string; value: number; data: { key: string } }) =>
				`<b>${escapeHtml(p.name)}</b> · ${escapeHtml(w('ins_customers_count', { count: count(p.value) }))}<div class="ins-tip-note ins-tip-wrap">${escapeHtml(w(`ins_seg_${p.data.key}_do`))}</div>`,
		}),
		series: [
			{
				type: 'treemap',
				roam: false,
				nodeClick: false,
				breadcrumb: { show: false },
				top: 0,
				left: 0,
				right: 0,
				bottom: 0,
				itemStyle: { borderColor: t.surface, borderWidth: 2, gapWidth: 2 },
				label: {
					show: true,
					color: '#fff',
					fontSize: 12,
					fontWeight: 600,
					formatter: (p: { name: string; value: number }) => `${p.name}\n{c|${count(p.value)}}`,
					rich: { c: { fontSize: 11, fontWeight: 400, color: '#fff' } },
				},
				data: d.segments
					.filter((segment) => segment.customers > 0)
					.map((segment) => ({
						name: w(`ins_seg_${segment.key}`),
						key: segment.key,
						value: segment.customers,
						itemStyle: { color: segment.key === 'quiet' ? t.ghost : t.s[SEGMENT_COLOUR[segment.key]] },
					})),
			},
		],
	});
}

/** D21: of the customers who first bought in a month, the share who bought again N months later. */
export function cohorts(t: ChartTokens, w: Words, d: InsightCohortsResponse): Option {
	const width = Math.max(1, ...d.cohorts.map((cohort) => cohort.retained.length));
	const cells = d.cohorts.flatMap((cohort, y) =>
		cohort.retained.flatMap((value, x) => (value === null ? [] : [{ x, y, value }])),
	);
	const max = Math.max(1, ...cells.map((cell) => cell.value));
	const names = d.cohorts.map((cohort) => monthLabel(cohort.month, w));
	return base(t, {
		grid: { left: 4, right: 8, top: 24, bottom: 4, containLabel: true },
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { value: [number, number, number] }) =>
				escapeHtml(
					w('ins_d21_tip', {
						month: names[p.value[1]],
						share: Math.round(p.value[2]),
						after: p.value[0] + 1,
					}),
				),
		}),
		xAxis: categoryAxis(t, {
			data: Array.from({ length: width }, (_, index) => `+${index + 1}`),
			position: 'top',
			name: w('ins_d21_axis'),
			nameLocation: 'middle',
			nameGap: 20,
			nameTextStyle: { color: t.muted, fontSize: 10 },
			axisLine: { show: false },
		}),
		yAxis: categoryAxis(t, {
			data: names,
			inverse: true,
			axisLine: { show: false },
			axisLabel: { color: t.ink2, fontSize: 10 },
		}),
		visualMap: heatRange(t, 0, max),
		series: [
			{
				type: 'heatmap',
				data: cells.map((cell) => ({
					value: [cell.x, cell.y, cell.value],
					label: { color: inkOn(rampColour(t, cell.value, 0, max)) },
				})),
				itemStyle: { borderColor: t.surface, borderWidth: 2, borderRadius: 3 },
				label: {
					show: true,
					fontSize: 9,
					formatter: (p: { value: [number, number, number] }) => `${Math.round(p.value[2])}%`,
				},
			},
		],
	});
}

/** D22: how long people wait between their first and second order. */
export function repeatGap(t: ChartTokens, w: Words, d: InsightRepeatGapResponse): Option {
	const name = (key: string) => (key === 'over_365' ? w('ins_one_year_plus') : key.replace('_', '–'));
	const limits = d.buckets.map((bucket) =>
		bucket.key === 'over_365' ? Number.POSITIVE_INFINITY : Number(bucket.key.split('_')[1]),
	);
	const middle = d.medianDays === null ? -1 : limits.findIndex((limit) => (d.medianDays as number) <= limit);
	return base(t, {
		grid: { left: 4, right: 8, top: 16, bottom: 24, containLabel: true },
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { name: string; value: number }) =>
				escapeHtml(w('ins_d22_tip', { share: Math.round(p.value), days: p.name })),
		}),
		xAxis: categoryAxis(t, {
			data: d.buckets.map((bucket) => name(bucket.key)),
			name: w('ins_d22_axis'),
			nameLocation: 'middle',
			nameGap: 26,
			nameTextStyle: { color: t.muted, fontSize: 10 },
			axisLabel: { color: t.muted, fontSize: 10, interval: 0 },
		}),
		yAxis: valueAxis(t, { axisLabel: { color: t.muted, fontSize: 10, formatter: '{value}%' } }),
		series: [
			{
				type: 'bar',
				barWidth: '88%',
				data: d.buckets.map((bucket) => bucket.share),
				itemStyle: { color: t.s[0], borderRadius: [4, 4, 0, 0] },
				markLine: {
					silent: true,
					symbol: 'none',
					data:
						middle < 0
							? []
							: [
									{
										xAxis: middle,
										name: w('ins_d22_middle', { days: Math.round(d.medianDays as number) }),
										label: { formatter: '{b}', color: t.ink2, fontSize: 10 },
										lineStyle: { color: t.s[1], type: 'solid' },
									},
								],
				},
			},
		],
	});
}

/** D23: average bill per State, last year (grey) and now (blue). */
export function billByState(t: ChartTokens, w: Words, d: InsightBreakdownResponse, lang: string): Option {
	const rows = d.rows
		.filter((row) => row.key !== 'null' && (row.compareValue ?? 0) > 0)
		.slice(0, 10)
		.map((row) => ({ name: nameIn(row.label, lang) || row.key, a: row.compareValue as number, b: row.value }));
	return dumbbell(t, rows, { a: w('ins_avg_bill_before'), b: w('ins_avg_bill_now') }, inrShort);
}

/** D24: foreign sales by country in rupees, with the currency paid in on top. */
export function abroadCountries(t: ChartTokens, w: Words, d: InsightAbroadResponse, lang: string): Option {
	const rows = d.rows.slice(0, 10);
	return base(t, {
		grid: { left: 4, right: 8, top: 22, bottom: 4, containLabel: true },
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { dataIndex: number; color: string }) => {
				const row = rows[p.dataIndex] as InsightAbroadResponse['rows'][number];
				const paid = row.currency ? ` · ${escapeHtml(w('ins_paid_in', { currency: row.currency }))}` : '';
				return `<b>${escapeHtml(countryName(row.country, lang))}</b>${paid}${tipRow(p.color, w('ins_sales_in_rupees'), inr(row.sales))}${tipRow(p.color, w('ins_paypal_fees'), inr(row.paypalFees))}${tipRow(p.color, w('ins_markup_kept'), inr(row.markup))}`;
			},
		}),
		xAxis: categoryAxis(t, {
			data: rows.map((row) => countryName(row.country, lang)),
			axisLabel: { color: t.muted, fontSize: 10, interval: 0 },
		}),
		yAxis: valueAxis(t, { axisLabel: { color: t.muted, fontSize: 10, formatter: inrShort } }),
		series: [
			{
				type: 'bar',
				barWidth: '56%',
				data: rows.map((row) => ({ name: row.country, value: row.sales, currency: row.currency ?? '' })),
				itemStyle: { color: t.s[6], borderRadius: [4, 4, 0, 0] },
				label: {
					show: true,
					position: 'top',
					color: t.ink2,
					fontSize: 10,
					formatter: (p: { data: { currency: string } }) => p.data.currency,
				},
			},
		],
	});
}

/* ================================================= E · where the money goes ==== */

/** D25: one average order from the bill down to what is left. */
/** What D25 says beside its title when the courier cost is not this market's own bills, or is not there at all. */
export function courierWords(w: Words, d: InsightUnitEconomicsResponse): string | null {
	return d.courierFrom === 'parcels' ? null : w(`ins_d25_courier_${d.courierFrom}`);
}

export function unitSteps(w: Words, d: InsightUnitEconomicsResponse): Step[] {
	const abroad = d.market === 'abroad';
	const hidden = d.courierFrom === 'hidden';
	const steps: Step[] = [
		{ name: w('ins_d25_bill'), value: d.bill, total: true },
		{ name: w('ins_d25_gst'), value: -d.gst },
		{ name: w('ins_d25_cost'), value: -d.cost },
		...(d.delivery ? [{ name: w('ins_step_delivery'), value: d.delivery, note: w('ins_d25_delivery_note') }] : []),
		...(hidden
			? []
			: [
					{
						name: w('ins_d25_courier'),
						value: -d.courier,
						note: courierWords(w, d) ?? w(abroad ? 'ins_d25_courier_abroad' : 'ins_d25_courier_india'),
					},
				]),
		// India's gateway charges stand in the books, so they go with the courier's when those are hidden.
		...(hidden && !d.fees
			? []
			: [
					{
						name: w('ins_d25_fees'),
						value: -d.fees,
						note: w(abroad ? 'ins_d25_fees_abroad' : 'ins_d25_fees_india'),
					},
				]),
		{ name: w('ins_d25_packing'), value: -d.packing },
	];
	if (abroad) steps.push({ name: w('ins_d25_markup'), value: d.markup, note: w('ins_d25_markup_note') });
	steps.push({ name: w(hidden ? 'ins_d25_left_hidden' : 'ins_d25_left'), value: d.left, total: true });
	return steps;
}

/** D26: margin % for each kind (rows) and month (columns). */
export function marginHeat(t: ChartTokens, w: Words, d: InsightBreakdownResponse, lang: string): Option {
	const kinds = [...new Set(d.rows.map((row) => row.key))];
	const months = [...new Set(d.rows.map((row) => row.splitKey as string))].sort();
	const names = new Map(d.rows.map((row) => [row.key, nameIn(row.label, lang) || row.key]));
	const values = d.rows.map((row) => row.value);
	const low = Math.min(...values);
	const high = Math.max(...values);
	return base(t, {
		grid: { left: 4, right: 8, top: 4, bottom: 4, containLabel: true },
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { value: [number, number, number] }) =>
				`<b>${escapeHtml(`${names.get(kinds[p.value[1]] as string)} · ${monthLabel(months[p.value[0]] as string, w)}`)}</b><br>${escapeHtml(w('ins_margin'))} ${Math.round(p.value[2])}%`,
		}),
		xAxis: categoryAxis(t, {
			data: months.map((month) => monthLabel(month, w)),
			position: 'top',
			axisLine: { show: false },
		}),
		yAxis: categoryAxis(t, {
			data: kinds.map((kind) => names.get(kind)),
			inverse: true,
			axisLine: { show: false },
			axisLabel: { color: t.ink2, fontSize: 11 },
		}),
		visualMap: heatRange(t, low, high),
		series: [
			{
				type: 'heatmap',
				data: d.rows.map((row) => ({
					value: [months.indexOf(row.splitKey as string), kinds.indexOf(row.key), row.value],
					label: { color: inkOn(rampColour(t, row.value, low, high)) },
				})),
				itemStyle: { borderColor: t.surface, borderWidth: 2, borderRadius: 3 },
				label: {
					show: true,
					fontSize: 10,
					formatter: (p: { value: [number, number, number] }) => `${Math.round(p.value[2])}%`,
				},
			},
		],
	});
}

/** D27: running costs, the main heads inside and the details outside. */
export function costs(t: ChartTokens, d: InsightCostTreeResponse): Option {
	const colours = palette(
		d.groups.map((group) => group.id),
		t,
	);
	return base(t, {
		tooltip: tip(t, {
			formatter: (p: { treePathInfo: Array<{ name: string }>; value: number }) =>
				`<b>${escapeHtml(
					p.treePathInfo
						.slice(1)
						.map((step) => step.name)
						.join(' › '),
				)}</b><br>${inr(p.value)}`,
		}),
		series: [
			{
				type: 'sunburst',
				radius: ['18%', '90%'],
				itemStyle: { borderColor: t.surface, borderWidth: 2, borderRadius: 3 },
				label: { color: '#fff', fontSize: 10, minAngle: 10 },
				levels: [
					{},
					{ label: { rotate: 'tangential', fontSize: 11, fontWeight: 600 } },
					{ itemStyle: { opacity: 0.82 }, label: { fontSize: 9 } },
				],
				data: d.groups.map((group) => ({
					name: group.name,
					id: group.id,
					itemStyle: { color: colours.get(group.id) },
					children: group.children.map((child) => ({ name: child.name, id: child.id, value: child.value })),
				})),
			},
		],
	});
}

/* ==================================================== F · how orders flow ==== */

/** D28: orders from placed to delivered, and where the rest went. */
export function flow(t: ChartTokens, w: Words, d: InsightFlowResponse): Option {
	const colour: Record<string, string> = {
		not_paid: t.ghost,
		cancelled: t.s[7] as string,
		delivered: t.s[2] as string,
		returned: t.s[1] as string,
		rto: t.s[7] as string,
	};
	const nodes = [...new Set(d.links.flatMap((link) => [link.source, link.target]))];
	const name = (key: string) => w(`ins_flow_${key}`);
	return base(t, {
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: {
				dataType?: string;
				name: string;
				data: { source: string; target: string; value: number };
			}) =>
				p.dataType === 'edge'
					? `<b>${escapeHtml(`${name(p.data.source)} → ${name(p.data.target)}`)}</b><br>${escapeHtml(w('ins_orders_count', { count: count(p.data.value) }))}`
					: `<b>${escapeHtml(name(p.name))}</b>`,
		}),
		series: [
			{
				type: 'sankey',
				left: 4,
				right: 110,
				top: 8,
				bottom: 8,
				nodeGap: 12,
				nodeWidth: 12,
				draggable: false,
				emphasis: { focus: 'adjacency' },
				label: { color: t.ink2, fontSize: 11, formatter: (p: { name: string }) => name(p.name) },
				lineStyle: { color: 'gradient', opacity: 0.32, curveness: 0.5 },
				data: nodes.map((key) => ({ name: key, itemStyle: { color: colour[key] ?? t.s[0], borderWidth: 0 } })),
				links: d.links.map((link) => ({ source: link.source, target: link.target, value: link.value })),
			},
		],
	});
}

/** D29: delivery days per zone as box plots. */
export function delivery(t: ChartTokens, w: Words, d: InsightDeliveryResponse): Option {
	const zones = d.zones.filter((zone) => zone.stats !== null);
	return base(t, {
		grid: { left: 4, right: 8, top: 12, bottom: 4, containLabel: true },
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { dataIndex: number }) => {
				const zone = zones[p.dataIndex] as InsightDeliveryResponse['zones'][number];
				const [fastest, low, middle, high, slowest] = zone.stats as [number, number, number, number, number];
				return `<b>${escapeHtml(w(`ins_zone_${zone.zone}`))}</b> · ${escapeHtml(w('ins_parcels_count', { count: zone.count }))}<br>${escapeHtml(w('ins_d29_tip', { low, high, middle, fastest, slowest }))}`;
			},
		}),
		xAxis: categoryAxis(t, {
			data: zones.map((zone) => w(`ins_zone_${zone.zone}`)),
			axisLabel: { color: t.muted, fontSize: 10, interval: 0 },
		}),
		yAxis: valueAxis(t, { name: w('ins_days'), nameTextStyle: { color: t.muted, fontSize: 10 } }),
		series: [
			{
				type: 'boxplot',
				data: zones.map((zone) => zone.stats),
				boxWidth: ['30%', '55%'],
				itemStyle: { color: withAlpha(t.s[0] as string, 0.16), borderColor: t.s[0], borderWidth: 1.5 },
			},
		],
	});
}

/** D30: returned and undelivered shares of each State's orders. */
export function returnsByState(t: ChartTokens, w: Words, d: InsightReturnsByStateResponse, lang: string): Option {
	const rows = [...d.rows].sort((x, y) => y.orders - x.orders).slice(0, 10);
	const share = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : 0);
	return base(t, {
		grid: { left: 4, right: 8, top: 30, bottom: 4, containLabel: true },
		legend: legend(t),
		tooltip: tip(t, {
			trigger: 'axis',
			axisPointer: { type: 'shadow' },
			formatter: (params: Array<{ name: string; color: string; seriesName: string; value: number }>) =>
				`<b>${escapeHtml((params[0] as { name: string }).name)}</b>${params.map((p) => tipRow(p.color, p.seriesName, w('ins_share_of_orders', { share: p.value }))).join('')}`,
		}),
		xAxis: categoryAxis(t, {
			data: rows.map((row) => nameIn(row.label, lang) || row.state),
			axisLabel: { color: t.muted, fontSize: 10, interval: 0, rotate: 25 },
		}),
		yAxis: valueAxis(t, { axisLabel: { color: t.muted, fontSize: 10, formatter: '{value}%' } }),
		series: [
			{
				name: w('ins_d30_returned'),
				type: 'bar',
				stack: 'r',
				barWidth: '54%',
				data: rows.map((row) => share(row.returned, row.pieces)),
				itemStyle: { color: t.s[1], borderColor: t.surface, borderWidth: 1 },
			},
			{
				name: w('ins_d30_rto'),
				type: 'bar',
				stack: 'r',
				data: rows.map((row) => share(row.undelivered, row.orders)),
				itemStyle: { color: t.s[7], borderRadius: [4, 4, 0, 0], borderColor: t.surface, borderWidth: 1 },
			},
		],
	});
}

/* ===================================== G · what shoppers want that we don't sell ==== */

const DEMAND_PARTS = ['faster', 'hearts', 'searches', 'alerts', 'soldOut'] as const;
const DEMAND_COLOUR = [0, 4, 2, 1, 7];

/** D31: each saree's demand score and where it comes from. */
export function demand(t: ChartTokens, w: Words, d: InsightDemandResponse, lang: string): Option {
	const items = d.items.slice(0, 10);
	return base(t, {
		grid: { left: 4, right: 30, top: 52, bottom: 4, containLabel: true },
		legend: legend(t),
		tooltip: tip(t, {
			trigger: 'axis',
			axisPointer: { type: 'shadow' },
			formatter: (params: Array<{ dataIndex: number; color: string; seriesName: string; value: number }>) => {
				const item = items[
					(params[0] as { dataIndex: number }).dataIndex
				] as InsightDemandResponse['items'][number];
				return `<b>${escapeHtml(nameIn(item.title, lang))}</b> · ${escapeHtml(w('ins_demand_score', { score: Math.round(item.score) }))}${params.map((p) => tipRow(p.color, p.seriesName, w('ins_points', { count: Math.round(p.value) }))).join('')}`;
			},
		}),
		xAxis: valueAxis(t, { axisLabel: { color: t.muted, fontSize: 10 } }),
		yAxis: categoryAxis(t, {
			data: items.map((item) => shorten(nameIn(item.title, lang), 26)),
			inverse: true,
			axisLabel: { color: t.ink2, fontSize: 11 },
		}),
		series: DEMAND_PARTS.map((part, index) => ({
			name: w(`ins_demand_${part}`),
			type: 'bar',
			stack: 'd',
			barWidth: '58%',
			data: items.map((item) => item.parts[part]),
			itemStyle: { color: t.s[DEMAND_COLOUR[index] as number], borderColor: t.surface, borderWidth: 1 },
		})),
	});
}

/** D32: what shoppers typed that matched no saree. */
export function searchMisses(t: ChartTokens, w: Words, d: InsightSearchMissesResponse): Option {
	const rows = d.rows.slice(0, 10).reverse();
	return base(t, {
		grid: { left: 4, right: 90, top: 4, bottom: 4, containLabel: true },
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { name: string; value: number }) =>
				escapeHtml(w('ins_d32_tip', { query: p.name, count: p.value })),
		}),
		xAxis: { type: 'value', show: false },
		yAxis: categoryAxis(t, {
			data: rows.map((row) => row.query),
			axisLine: { show: false },
			axisLabel: { color: t.ink2, fontSize: 11 },
		}),
		series: [
			{
				type: 'bar',
				barWidth: '60%',
				data: rows.map((row) => ({ name: row.query, value: row.count })),
				itemStyle: { color: t.s[3], borderRadius: [0, 4, 4, 0] },
				label: {
					show: true,
					position: 'right',
					color: t.ink2,
					fontSize: 10,
					formatter: (p: { value: number }) => w('ins_searches_count', { count: p.value }),
				},
			},
		],
	});
}

/** D33: drawn grey, because the shop does not count visits. */
export function visitorFunnel(t: ChartTokens, w: Words): Option {
	return base(t, {
		tooltip: { show: false },
		series: [
			{
				type: 'funnel',
				left: '12%',
				right: '12%',
				top: 8,
				bottom: 8,
				minSize: '18%',
				sort: 'descending',
				gap: 3,
				silent: true,
				label: { show: true, position: 'inside', color: t.ink2, fontSize: 11, formatter: '{b}' },
				itemStyle: { color: t.grid, borderColor: t.ghost, borderWidth: 1, borderType: 'dashed' },
				data: [100, 62, 14, 6, 3].map((value, index) => ({ name: w(`ins_d33_step_${index + 1}`), value })),
			},
		],
	});
}
