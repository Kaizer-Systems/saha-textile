import { type ChartTokens, inkOn, withAlpha } from '@core/insights/chart-tokens';
import { STATE_TILES } from '@core/insights/insights-constants';

import {
	base,
	categoryAxis,
	count,
	countryName,
	dayLabel,
	escapeHtml,
	inr,
	inrShort,
	known,
	legend,
	monthLabel,
	NAME_GAP,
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
import { monthsOf } from './race';

import type {
	InsightAbroadResponse,
	InsightAgeingResponse,
	InsightBreakdownRow,
	InsightProfitResponse,
	InsightRange,
	InsightRisingResponse,
	InsightSeriesResponse,
	InsightStockOutsResponse,
} from '@saha-textile/contracts';

/* ----------------------------------------------------------- E1 spark ---- */

export function spark(t: ChartTokens, values: readonly number[], colour: string): Option {
	return {
		animation: true,
		grid: { left: 0, right: 0, top: 2, bottom: 2 },
		tooltip: { show: false },
		xAxis: { type: 'category', show: false, boundaryGap: false },
		yAxis: { type: 'value', show: false, min: 'dataMin' },
		series: [
			{
				id: 'spark',
				type: 'line',
				data: values,
				showSymbol: false,
				smooth: 0.3,
				lineStyle: { width: 1.5, color: colour },
				areaStyle: { color: withAlpha(colour, 0.14) },
			},
		],
	};
}

/* ------------------------------------------------- E2 sales over time ---- */

/** `compareName` names the grey line (last year, or the period before). */
export function salesOverTime(
	t: ChartTokens,
	w: Words,
	data: InsightSeriesResponse,
	lang: string,
	compareName: string,
): Option {
	const money =
		data.measure === 'sales' ||
		data.measure === 'aov' ||
		data.measure === 'margin' ||
		data.measure === 'discounts' ||
		data.measure === 'gst' ||
		data.measure === 'cost';
	const show = (value: number) => (money ? inr(value) : count(value));
	const now = w('ins_series_this_period');
	const before = compareName;
	return base(t, {
		grid: { left: 4, right: 12, top: 30, bottom: 34, containLabel: true },
		legend: legend(t, { data: data.compareRange ? [now, before] : [now] }),
		// X6: drag the handles, scroll or pinch to zoom into dates; the card offers them for the whole page.
		dataZoom: [
			{ type: 'inside', filterMode: 'none' },
			{
				type: 'slider',
				height: 16,
				bottom: 4,
				filterMode: 'none',
				borderColor: t.grid,
				fillerColor: withAlpha(t.s[0] as string, 0.12),
				handleStyle: { color: t.surface, borderColor: t.axis },
				textStyle: { color: t.muted, fontSize: 10 },
				dataBackground: { lineStyle: { color: t.axis }, areaStyle: { color: t.grid } },
			},
		],
		tooltip: tip(t, {
			trigger: 'axis',
			axisPointer: { type: 'line', lineStyle: { color: t.axis } },
			formatter: (params: Array<{ seriesId: string; value: [string, number] }>) => {
				const current = params.find((p) => p.seriesId === 'cur');
				const compare = params.find((p) => p.seriesId === 'cmp');
				if (!current) return '';
				let html = `<div class="ins-tip-head">${escapeHtml(dayLabel(current.value[0], w))}</div>${tipRow(t.s[0] as string, now, show(current.value[1]))}`;
				if (compare && compare.value[1]) {
					const change = (current.value[1] / compare.value[1] - 1) * 100;
					html += tipRow(t.ghost, before, show(compare.value[1]));
					html += `<div class="ins-tip-change ${change >= 0 ? 'up' : 'down'}">${percent(change)}</div>`;
				}
				return html;
			},
		}),
		xAxis: {
			type: 'time',
			axisLine: { lineStyle: { color: t.axis } },
			axisTick: { show: false },
			axisLabel: { color: t.muted, fontSize: 11, hideOverlap: true },
			splitLine: { show: false },
		},
		yAxis: valueAxis(t, {
			axisLabel: {
				color: t.muted,
				fontSize: 11,
				formatter: (value: number) => (money ? inrShort(value) : count(value)),
			},
		}),
		series: [
			{
				id: 'cmp',
				name: before,
				type: 'line',
				data: data.comparePoints.map((p) => [p.start, p.value]),
				showSymbol: false,
				smooth: 0.25,
				lineStyle: { width: 1.5, color: t.ghost },
				itemStyle: { color: t.ghost },
				z: 1,
			},
			{
				id: 'cur',
				name: now,
				type: 'line',
				data: data.points.map((p) => [p.start, p.value]),
				showSymbol: false,
				smooth: 0.25,
				lineStyle: { width: 2.2, color: t.s[0] },
				itemStyle: { color: t.s[0] },
				areaStyle: {
					color: {
						type: 'linear',
						x: 0,
						y: 0,
						x2: 0,
						y2: 1,
						colorStops: [
							{ offset: 0, color: withAlpha(t.s[0] as string, 0.16) },
							{ offset: 1, color: 'rgba(0,0,0,0)' },
						],
					},
				},
				markArea: {
					silent: true,
					itemStyle: { color: t.band },
					label: { color: t.muted, fontSize: 10, position: 'insideTop' },
					data: data.seasons.map((season) => [
						{ name: nameIn(season.name, lang), xAxis: season.from },
						{ xAxis: season.to },
					]),
				},
				markLine: {
					silent: true,
					symbol: 'none',
					lineStyle: { color: t.axis, type: 'solid' },
					label: {
						formatter: (p: { name: string }) => `📌 ${p.name}`,
						color: t.muted,
						fontSize: 10,
						position: 'insideEndTop',
					},
					data: data.notes.map((note) => ({ name: note.text, xAxis: note.day })),
				},
				z: 2,
			},
		],
	});
}

/* ----------------------------------------------------- E3 best sellers ---- */

/**
 * E3. `shareOf` set (the Share % switch, X9) draws each saree as its share of that whole in per cent instead of its
 * money or pieces: every bar moves to its new length rather than being redrawn.
 */
export function bestSellers(
	t: ChartTokens,
	w: Words,
	rows: readonly InsightBreakdownRow[],
	pieces: boolean,
	lang: string,
	narrow: boolean,
	shareOf?: number,
): Option {
	const colours = palette(
		rows.map((row) => row.splitKey ?? ''),
		t,
	);
	const items = [...rows]
		.sort((a, b) => b.value - a.value)
		.slice(0, 10)
		.reverse();
	const share = shareOf !== undefined;
	const shown = (value: number) => (share ? (shareOf > 0 ? (value / shareOf) * 100 : 0) : value);
	const figure = (value: number) =>
		share ? `${Math.round(shown(value) * 10) / 10}%` : pieces ? count(value) : inr(value);
	const labelWidth = narrow ? 120 : 200;
	return base(t, {
		// A fixed column for the names: measured room clipped long names on the left.
		grid: { left: labelWidth + NAME_GAP, right: 60, top: 4, bottom: 4 },
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { dataIndex: number }) => {
				const row = items[p.dataIndex] as InsightBreakdownRow;
				return `<b>${escapeHtml(nameIn(row.label, lang))}</b><br>${escapeHtml(nameIn(row.splitLabel, lang))}${tipRow(colours.get(row.splitKey ?? '') as string, w(share ? 'ins_share_of_sales' : pieces ? 'ins_pieces' : 'ins_sales'), figure(row.value))}`;
			},
		}),
		xAxis: { type: 'value', show: false },
		yAxis: categoryAxis(t, {
			data: items.map((row) => shorten(nameIn(row.label, lang), narrow ? 20 : 32)),
			axisLine: { show: false },
			axisLabel: { color: t.ink2, fontSize: 11, width: labelWidth, overflow: 'truncate' },
		}),
		series: [
			{
				id: 'best',
				type: 'bar',
				barWidth: '62%',
				data: items.map((row) => ({
					value: shown(row.value),
					name: row.key,
					itemStyle: { color: colours.get(row.splitKey ?? ''), borderRadius: [0, 4, 4, 0] },
				})),
				label: {
					show: true,
					position: 'right',
					color: t.ink2,
					fontSize: 11,
					formatter: (p: { value: number }) =>
						share
							? `${Math.round(p.value * 10) / 10}%`
							: pieces
								? `${count(p.value)} ${w('ins_pcs')}`
								: inrShort(p.value),
				},
			},
		],
	});
}

/* ------------------------------------------------------ E4 rising ---- */

export function rising(t: ChartTokens, w: Words, data: InsightRisingResponse, lang: string, narrow: boolean): Option {
	const max = Math.max(1, ...data.items.map((item) => Math.max(item.previous, item.current)));
	return base(t, {
		grid: { left: 70, right: narrow ? 120 : 210, top: 26, bottom: 10 },
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { seriesIndex: number }) => {
				const item = data.items[p.seriesIndex] as InsightRisingResponse['items'][number];
				return `<b>${escapeHtml(nameIn(item.title, lang))}</b>${tipRow(t.s[0] as string, w('ins_previous_two_weeks'), `${count(item.previous)} ${w('ins_pcs')}`)}${tipRow(t.s[0] as string, w('ins_last_two_weeks'), `${count(item.current)} ${w('ins_pcs')}`)}<div class="ins-tip-change">${percent(item.growth)}</div>`;
			},
		}),
		xAxis: categoryAxis(t, {
			data: [w('ins_previous_two_weeks'), w('ins_last_two_weeks')],
			boundaryGap: false,
			axisLine: { show: false },
		}),
		yAxis: valueAxis(t, { show: false, max: max * 1.08 }),
		series: data.items.map((item) => {
			const up = item.growth > 25;
			const colour = up ? (t.s[0] as string) : t.ghost;
			return {
				type: 'line',
				data: [item.previous, item.current],
				symbolSize: 8,
				lineStyle: { width: up ? 2.2 : 1.5, color: colour },
				itemStyle: { color: colour },
				endLabel: {
					show: true,
					formatter: () => `${shorten(nameIn(item.title, lang), narrow ? 14 : 28)}  ${percent(item.growth)}`,
					color: up ? t.ink : t.muted,
					fontSize: 11,
					fontWeight: up ? 600 : 400,
				},
				labelLayout: { moveOverlap: 'shiftY' },
				emphasis: { focus: 'series' },
			};
		}),
	});
}

/* ------------------------------------------- E5 what sells, by kind ---- */

/** The shapes E5 can take (X4, X5); the same pieces travel into the new shape. */
export type KindShape = 'donut' | 'rose' | 'bar' | 'treemap' | 'sunburst';

export function kindsShape(
	t: ChartTokens,
	rows: readonly InsightBreakdownRow[],
	lang: string,
	centre: string,
	parentColour: string | null,
	shape: KindShape = 'donut',
): Option {
	const colours = palette(
		rows.map((row) => row.key),
		t,
	);
	const pieces = rows.map((row, index) => ({
		name: nameIn(row.label, lang) || row.key,
		key: row.key,
		value: row.value,
		itemStyle: {
			color: parentColour ?? colours.get(row.key),
			opacity: parentColour ? 1 - Math.min(index, 4) * 0.15 : 1,
		},
	}));
	const morph = { enabled: true, divideShape: 'split' };
	const tooltip = tip(t, {
		trigger: 'item',
		formatter: (p: { color: string; name: string; value: number }) => tipRow(p.color, p.name, inr(p.value)),
	});
	if (shape === 'bar') {
		return base(t, {
			grid: { left: 4, right: 8, top: 22, bottom: 4, containLabel: true },
			tooltip,
			xAxis: categoryAxis(t, {
				data: pieces.map((piece) => piece.name),
				axisLabel: { color: t.muted, fontSize: 10, interval: 0, rotate: 30 },
			}),
			yAxis: valueAxis(t, { axisLabel: { color: t.muted, fontSize: 11, formatter: inrShort } }),
			series: [
				{
					id: 'kinds',
					type: 'bar',
					barWidth: '58%',
					data: pieces.map((piece) => ({
						...piece,
						itemStyle: { ...piece.itemStyle, borderRadius: [4, 4, 0, 0] },
					})),
					universalTransition: morph,
				},
			],
		});
	}
	if (shape === 'treemap') {
		return base(t, {
			tooltip,
			series: [
				{
					id: 'kinds',
					type: 'treemap',
					roam: false,
					nodeClick: false,
					breadcrumb: { show: false },
					top: 0,
					left: 0,
					right: 0,
					bottom: 0,
					itemStyle: { borderColor: t.surface, borderWidth: 2, gapWidth: 2 },
					label: { color: '#fff', fontSize: 11 },
					data: pieces,
					universalTransition: morph,
				},
			],
		});
	}
	const rose = shape === 'rose';
	return base(t, {
		tooltip,
		series: [
			{
				id: 'kinds',
				type: 'pie',
				radius: rose ? ['14%', '76%'] : ['46%', '74%'],
				roseType: rose ? 'area' : undefined,
				center: ['50%', '54%'],
				itemStyle: { borderColor: t.surface, borderWidth: 2, borderRadius: 4 },
				label: {
					color: t.ink2,
					fontSize: 11,
					alignTo: 'edge',
					edgeDistance: 4,
					formatter: (p: { name: string; percent: number }) =>
						p.percent >= 5 ? `${p.name}\n${Math.round(p.percent)}%` : '',
				},
				labelLine: { lineStyle: { color: t.axis } },
				data: pieces,
				universalTransition: morph,
			},
		],
		graphic: rose
			? []
			: [
					{
						type: 'text',
						left: 'center',
						top: '50%',
						style: { text: centre, fill: t.ink2, font: `600 12px ${t.font}`, align: 'center' },
					},
				],
	});
}

/**
 * E5 as rings (X5): each kind is an inner ring, split into its types on the ring outside it; a ring's width is its
 * sales. The rows are the types, each carrying its kind (`splitKey`), and a kind keeps the colour it has in the
 * other shapes. The pieces share the picture's `kinds` id, so switching shape morphs one into the other.
 */
export function kindRings(t: ChartTokens, rows: readonly InsightBreakdownRow[], lang: string): Option {
	const colours = palette(
		rows.map((row) => row.splitKey ?? ''),
		t,
	);
	const kinds = new Map<
		string,
		{ name: string; key: string; itemStyle: { color: string | undefined }; children: Option[] }
	>();
	for (const row of rows) {
		const key = row.splitKey ?? '';
		const kind = kinds.get(key) ?? {
			name: nameIn(row.splitLabel, lang) || key,
			key,
			itemStyle: { color: colours.get(key) },
			children: [],
		};
		kind.children.push({ name: nameIn(row.label, lang) || row.key, key: row.key, value: row.value });
		kinds.set(key, kind);
	}
	return base(t, {
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { name: string; value: number; treePathInfo?: Array<{ name: string }> }) =>
				`<b>${escapeHtml(
					(p.treePathInfo ?? [])
						.slice(1)
						.map((node) => node.name)
						.join(' › ') || p.name,
				)}</b><br>${inr(p.value)}`,
		}),
		series: [
			{
				id: 'kinds',
				type: 'sunburst',
				radius: ['16%', '92%'],
				center: ['50%', '52%'],
				data: [...kinds.values()],
				itemStyle: { borderColor: t.surface, borderWidth: 2, borderRadius: 4 },
				label: { color: '#fff', fontSize: 10, minAngle: 9 },
				levels: [
					{},
					{ label: { rotate: 'tangential', fontSize: 11 } },
					{ label: { fontSize: 9 }, itemStyle: { opacity: 0.85 } },
				],
				universalTransition: { enabled: true, divideShape: 'split' },
			},
		],
	});
}

/* --------------------------------------------- E7 bring back often ---- */

export function stockOuts(
	t: ChartTokens,
	w: Words,
	data: InsightStockOutsResponse,
	lang: string,
	narrow: boolean,
): Option {
	const start = Date.parse(`${data.from}T00:00:00Z`);
	const dayOf = (day: string) => Math.round((Date.parse(`${day}T00:00:00Z`) - start) / 86_400_000);
	const total = dayOf(data.to) + 1;
	const marks = data.items.flatMap((item, row) =>
		item.runs.map((run) => ({ value: [row, dayOf(run.from), dayOf(run.to), run.from, run.to] })),
	);
	const label = (day: number) => dayLabel(new Date(start + day * 86_400_000).toISOString().slice(0, 10), w);
	return base(t, {
		grid: { left: 4, right: 4, top: 24, bottom: 4, containLabel: true },
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { value: [number, number, number, string, string] }) =>
				`<b>${escapeHtml(nameIn(data.items[p.value[0]]?.title, lang))}</b><br>${escapeHtml(w('ins_sold_out_from_to', { from: dayLabel(p.value[3], w), to: dayLabel(p.value[4], w), days: p.value[2] - p.value[1] + 1 }))}`,
		}),
		xAxis: valueAxis(t, {
			min: 0,
			max: total,
			interval: 15,
			axisLabel: {
				color: t.muted,
				fontSize: 10,
				formatter: (value: number) => (value >= total ? w('ins_today') : label(value)),
			},
		}),
		yAxis: [
			categoryAxis(t, {
				data: data.items.map((item) => shorten(nameIn(item.title, lang), narrow ? 16 : 28)),
				inverse: true,
				axisLabel: { color: t.ink2, fontSize: 11 },
				splitLine: { show: true, lineStyle: { color: t.grid } },
			}),
			categoryAxis(t, {
				data: data.items.map((item) => `${item.runs.length}× · ${inrShort(item.missedSales)}`),
				inverse: true,
				position: 'right',
				name: w('ins_sold_out_missed'),
				nameLocation: 'start',
				nameTextStyle: { color: t.muted, fontSize: 10, align: 'right' },
				axisLine: { show: false },
				axisLabel: { color: t.ink2, fontSize: 11, fontWeight: 600 },
			}),
		],
		series: [
			{
				type: 'custom',
				encode: { x: [1, 2], y: 0 },
				data: marks,
				renderItem: (
					_params: unknown,
					api: {
						value(index: number): number;
						coord(point: [number, number]): [number, number];
						size(point: [number, number]): [number, number];
					},
				) => {
					const row = api.value(0);
					const from = api.coord([api.value(1), row]);
					const to = api.coord([api.value(2) + 1, row]);
					const height = api.size([0, 1])[1] * 0.46;
					return {
						type: 'rect',
						shape: {
							x: from[0],
							y: from[1] - height / 2,
							width: Math.max(3, to[0] - from[0]),
							height,
							r: 3,
						},
						style: { fill: t.critical },
					};
				},
			},
		],
	});
}

/* ---------------------------------------------------- E8 not selling ---- */

export function ageing(t: ChartTokens, w: Words, data: InsightAgeingResponse, lang: string): Option {
	const ramp = [t.q[1], t.q[3], t.q[5], t.q[6]];
	const buckets = ['0_30', '31_90', '91_180', 'over_180'].map((key) => w(`ins_age_${key}`));
	const unit = data.metres ? 'ins_pcs_or_m' : 'ins_pcs';
	const show = (value: number) => (data.basis === 'cost' ? inrShort(value) : `${count(value)} ${w(unit)}`);
	return base(t, {
		grid: { left: 4, right: 12, top: 30, bottom: 4, containLabel: true },
		legend: legend(t),
		tooltip: tip(t, {
			trigger: 'axis',
			axisPointer: { type: 'shadow' },
			formatter: (params: Array<{ name: string; color: string; seriesName: string; value: number }>) =>
				`<b>${escapeHtml(params[0]?.name ?? '')}</b>${params.map((p) => tipRow(p.color, p.seriesName, show(p.value))).join('')}`,
		}),
		xAxis: valueAxis(t, { axisLabel: { color: t.muted, fontSize: 10, formatter: show } }),
		yAxis: categoryAxis(t, {
			data: data.rows.map((row) => nameIn(row.label, lang)),
			inverse: true,
			axisLabel: { color: t.ink2, fontSize: 11 },
		}),
		series: buckets.map((name, index) => ({
			name,
			type: 'bar',
			stack: 'age',
			barWidth: '60%',
			itemStyle: { color: ramp[index], borderColor: t.surface, borderWidth: 1 },
			data: data.rows.map((row) => row.values[index]),
		})),
	});
}

/* ------------------------------------------------ E9 India and abroad ---- */

export function tileMap(
	t: ChartTokens,
	w: Words,
	rows: readonly InsightBreakdownRow[],
	size: readonly [number, number],
	selected: string | null,
	lang: string,
): Option {
	const known = rows.filter((row) => STATE_TILES[row.key]);
	const max = Math.sqrt(Math.max(1, ...known.map((row) => row.value)));
	const [width, height] = size;
	const cell = Math.min(width / 9, height / 7);
	const ramp = (ratio: number) => t.q[Math.min(6, Math.round(Math.max(0, ratio) * 6))] as string;
	return base(t, {
		grid: { left: (width - cell * 9) / 2, top: (height - cell * 7) / 2, width: cell * 9, height: cell * 7 },
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { data: { full: string; real: number } }) =>
				`<b>${escapeHtml(p.data.full)}</b>${tipRow(t.q[4] as string, w('ins_sales'), inr(p.data.real))}`,
		}),
		xAxis: { type: 'category', data: [0, 1, 2, 3, 4, 5, 6, 7, 8], show: false },
		yAxis: { type: 'category', data: [0, 1, 2, 3, 4, 5, 6], show: false, inverse: true },
		visualMap: { show: false, min: 0, max, dimension: 2, inRange: { color: [...t.q] } },
		series: [
			{
				id: 'tiles',
				type: 'heatmap',
				data: known.map((row) => {
					const [x, y] = STATE_TILES[row.key] as readonly [number, number];
					const root = Math.sqrt(Math.max(0, row.value));
					return {
						value: [x, y, root],
						real: row.value,
						name: row.key,
						full: nameIn(row.label, lang) || row.key,
						label: { color: inkOn(ramp(root / max)) },
						itemStyle: selected === row.key ? { borderColor: t.ink, borderWidth: 3 } : undefined,
					};
				}),
				itemStyle: {
					borderColor: t.surface,
					borderWidth: Math.max(2, cell * 0.08),
					borderRadius: Math.max(3, cell * 0.14),
				},
				label: {
					show: true,
					formatter: (p: { data: { name: string } }) => p.data.name,
					fontSize: Math.max(8, Math.min(12, cell * 0.3)),
					fontWeight: 600,
				},
				emphasis: { itemStyle: { borderColor: t.ink, borderWidth: 2 } },
			},
		],
	});
}

export function abroadBars(t: ChartTokens, w: Words, data: InsightAbroadResponse, lang: string): Option {
	const rows = [...data.rows].slice(0, 8).reverse();
	return base(t, {
		grid: { left: 4, right: 52, top: 4, bottom: 4, containLabel: true },
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { dataIndex: number }) => {
				const row = rows[p.dataIndex] as InsightAbroadResponse['rows'][number];
				return `<b>${escapeHtml(countryName(row.country, lang))}</b>${tipRow(t.s[6] as string, w('ins_sales'), inr(row.sales))}${tipRow(t.s[6] as string, w('ins_paypal_fees'), inr(row.paypalFees))}${tipRow(t.s[6] as string, w('ins_markup_kept'), inr(row.markup))}`;
			},
		}),
		xAxis: { type: 'value', show: false },
		yAxis: categoryAxis(t, {
			data: rows.map((row) => countryName(row.country, lang)),
			axisLine: { show: false },
			axisLabel: { color: t.ink2, fontSize: 11 },
		}),
		series: [
			{
				type: 'bar',
				barWidth: '58%',
				data: rows.map((row) => row.sales),
				itemStyle: { color: t.s[6], borderRadius: [0, 4, 4, 0] },
				label: {
					show: true,
					position: 'right',
					color: t.ink2,
					fontSize: 10,
					formatter: (p: { value: number }) => inrShort(p.value),
				},
			},
		],
	});
}

/* --------------------------------------------- E10 busy days and hours ---- */

export function busyHours(t: ChartTokens, w: Words, rows: readonly InsightBreakdownRow[]): Option {
	const data = rows
		.filter((row) => row.splitKey !== null)
		.map((row) => [Number(row.splitKey), Number(row.key), row.value]);
	const max = Math.max(1, ...data.map((cell) => cell[2] as number));
	const hour = (h: number) => (h % 3 === 0 ? w(`ins_hour_${h}`) : '');
	return base(t, {
		grid: { left: 4, right: 8, top: 4, bottom: 40, containLabel: true },
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { value: [number, number, number] }) =>
				`<b>${escapeHtml(w(`ins_weekday_${p.value[1]}`))} · ${String(p.value[0]).padStart(2, '0')}:00</b><br>${escapeHtml(w('ins_orders_count', { count: p.value[2] }))}`,
		}),
		xAxis: categoryAxis(t, {
			data: Array.from({ length: 24 }, (_, h) => hour(h)),
			axisLabel: { color: t.muted, fontSize: 10, interval: 0 },
		}),
		yAxis: categoryAxis(t, {
			data: Array.from({ length: 7 }, (_, d) => w(`ins_weekday_short_${d}`)),
			inverse: true,
		}),
		visualMap: {
			min: 0,
			max,
			orient: 'horizontal',
			left: 'center',
			bottom: 0,
			itemHeight: 140,
			itemWidth: 10,
			text: [w('ins_busy'), w('ins_quiet')],
			textStyle: { color: t.muted, fontSize: 10 },
			inRange: { color: [t.q[0], t.q[2], t.q[4], t.q[6]] },
			calculable: false,
		},
		series: [{ type: 'heatmap', data, itemStyle: { borderColor: t.surface, borderWidth: 2, borderRadius: 3 } }],
	});
}

/* -------------------------------------------- E11 new and returning ---- */

export function newReturning(t: ChartTokens, w: Words, rows: readonly InsightBreakdownRow[]): Option {
	const months = [...new Set(rows.map((row) => row.key))].sort();
	const value = (month: string, type: string) =>
		rows.find((row) => row.key === month && row.splitKey === type)?.value ?? 0;
	return base(t, {
		grid: { left: 4, right: 8, top: 30, bottom: 4, containLabel: true },
		legend: legend(t),
		tooltip: tip(t, { trigger: 'axis', axisPointer: { type: 'shadow' } }),
		xAxis: categoryAxis(t, { data: months.map((month) => monthLabel(month, w)) }),
		yAxis: valueAxis(t),
		series: [
			{
				name: w('ins_first_time_buyers'),
				type: 'bar',
				stack: 'c',
				barWidth: '56%',
				data: months.map((month) => value(month, 'new')),
				itemStyle: { color: t.s[0], borderColor: t.surface, borderWidth: 1 },
			},
			{
				name: w('ins_came_back_again'),
				type: 'bar',
				stack: 'c',
				data: months.map((month) => value(month, 'returning')),
				itemStyle: { color: t.s[1], borderRadius: [4, 4, 0, 0], borderColor: t.surface, borderWidth: 1 },
			},
		],
	});
}

/* --------------------------------------------------- E12 how people pay ---- */

export function payments(t: ChartTokens, w: Words, rows: readonly InsightBreakdownRow[]): Option {
	const colours = palette(
		rows.map((row) => row.key),
		t,
	);
	return base(t, {
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { color: string; name: string; value: number; percent: number }) =>
				tipRow(p.color, p.name, `${inr(p.value)} · ${p.percent}%`),
		}),
		legend: legend(t, { orient: 'vertical', left: 0, top: 'middle' }),
		series: [
			{
				type: 'pie',
				radius: ['48%', '74%'],
				center: ['66%', '50%'],
				itemStyle: { borderColor: t.surface, borderWidth: 2, borderRadius: 4 },
				label: { show: true, formatter: '{d}%', color: t.ink2, fontSize: 11 },
				labelLine: { length: 4, length2: 4, lineStyle: { color: t.axis } },
				data: rows.map((row) => ({
					name: known(w, `ins_payment_${row.key}`, row.key),
					key: row.key,
					value: row.value,
					itemStyle: { color: colours.get(row.key) },
				})),
			},
		],
	});
}

/* ---------------------------------------------- E13 colours that sell ---- */

export function colours(t: ChartTokens, w: Words, rows: readonly InsightBreakdownRow[], lang: string): Option {
	const items = [...rows]
		.sort((a, b) => b.value - a.value)
		.slice(0, 10)
		.reverse();
	const fallback = palette(
		items.map((row) => row.key),
		t,
	);
	return base(t, {
		grid: { left: 4, right: 50, top: 4, bottom: 4, containLabel: true },
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { color: string; name: string; value: number }) => tipRow(p.color, p.name, inr(p.value)),
		}),
		xAxis: { type: 'value', show: false },
		yAxis: categoryAxis(t, {
			data: items.map((row) => nameIn(row.label, lang) || row.key),
			axisLine: { show: false },
			axisLabel: { color: t.ink2, fontSize: 11 },
		}),
		series: [
			{
				type: 'bar',
				barWidth: '64%',
				data: items.map((row) => ({
					name: nameIn(row.label, lang) || row.key,
					value: row.value,
					itemStyle: {
						color: row.swatch ?? fallback.get(row.key),
						borderColor: t.axis,
						borderWidth: row.swatch ? 1 : 0,
						borderRadius: [0, 4, 4, 0],
					},
				})),
				label: {
					show: true,
					position: 'right',
					color: t.ink2,
					fontSize: 10,
					formatter: (p: { value: number }) => inrShort(p.value),
				},
			},
		],
		aria: { enabled: true, decal: { show: t.patterns }, label: { description: w('ins_e13_title') } },
	});
}

/* -------------------------------------------------- waterfalls (E14) ---- */

export interface Step {
	name: string;
	value: number;
	total?: boolean;
	note?: string;
}

/** From one total to another through additions (aqua) and deductions (red); totals blue. */
export function waterfall(t: ChartTokens, w: Words, steps: readonly Step[], id: string): Option {
	let running = 0;
	const below: number[] = [];
	const bars: Array<{ value: number; itemStyle: object; negative: boolean }> = [];
	for (const step of steps) {
		if (step.total) {
			below.push(0);
			bars.push({ value: step.value, itemStyle: { color: t.s[0], borderRadius: 4 }, negative: step.value < 0 });
			running = step.value;
			continue;
		}
		running += step.value;
		below.push(step.value < 0 ? running : running - step.value);
		bars.push({
			value: Math.abs(step.value),
			itemStyle: { color: step.value < 0 ? t.s[7] : t.s[2], borderRadius: 4 },
			negative: step.value < 0,
		});
	}
	return base(t, {
		grid: { left: 4, right: 8, top: 24, bottom: 4, containLabel: true },
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { dataIndex: number }) => {
				const step = steps[p.dataIndex] as Step;
				const verb = step.total ? '' : step.value < 0 ? `${w('ins_takes_away')} ` : `${w('ins_adds')} `;
				return `<b>${escapeHtml(step.name.replace(/\n/g, ' '))}</b><br>${escapeHtml(verb + inr(Math.abs(step.value)))}${step.note ? `<div class="ins-tip-note">${escapeHtml(step.note)}</div>` : ''}`;
			},
		}),
		xAxis: categoryAxis(t, {
			data: steps.map((step) => step.name),
			axisLabel: { color: t.muted, fontSize: 10, interval: 0, lineHeight: 13 },
		}),
		yAxis: valueAxis(t, { axisLabel: { color: t.muted, fontSize: 10, formatter: inrShort } }),
		series: [
			{
				id: `${id}-below`,
				type: 'bar',
				stack: 'w',
				silent: true,
				itemStyle: { color: 'transparent' },
				emphasis: { disabled: true },
				tooltip: { show: false },
				data: below,
			},
			{
				id: `${id}-step`,
				type: 'bar',
				stack: 'w',
				barWidth: '58%',
				data: bars.map(({ negative: _negative, ...bar }) => bar),
				label: {
					show: true,
					position: 'top',
					color: t.ink2,
					fontSize: 10,
					formatter: (p: { dataIndex: number; value: number }) =>
						`${bars[p.dataIndex]?.negative ? '−' : ''}${inrShort(p.value)}`,
				},
			},
		],
	});
}

/** E14's steps. With a filter on, couriers and running costs are left out (the card says so) and the last step names it. */
export function profitSteps(w: Words, data: InsightProfitResponse): Step[] {
	/** Price cuts and parcels not delivered are shown in dates that had some; most have none. */
	const some = (value: number, key: string): Step[] =>
		value ? [{ name: w(key), value: -value, note: w(`${key}_note`) }] : [];
	return [
		{ name: w('ins_step_paid'), value: data.paid, total: true },
		{ name: w('ins_step_returns'), value: -data.returns, note: w('ins_step_returns_note') },
		...some(data.priceCuts, 'ins_step_price_cuts'),
		...some(data.undelivered, 'ins_step_undelivered'),
		{ name: w('ins_step_gst'), value: -data.gst, note: w('ins_step_gst_note') },
		{ name: w('ins_step_cost'), value: -data.cost, note: w('ins_step_cost_note') },
		...(data.delivery
			? [{ name: w('ins_step_delivery'), value: data.delivery, note: w('ins_step_delivery_note') }]
			: []),
		...(data.filtered ? [] : [{ name: w('ins_step_couriers'), value: -data.couriers }]),
		{ name: w('ins_step_fees'), value: -data.fees, note: w('ins_step_fees_note') },
		{ name: w('ins_step_packing'), value: -data.packing },
		...(data.filtered
			? []
			: [{ name: w('ins_step_running'), value: -data.running, note: w('ins_step_running_note') }]),
		{ name: w(data.filtered ? 'ins_step_left' : 'ins_step_profit'), value: data.profit, total: true },
	];
}

/* --------------------------------------- E15 kinds, month by month ---- */

/** How many kinds E15 draws on their own; past these, the smaller kinds add up to "Other". */
export const MONTH_KINDS = 8;

/** What E15 counts in (X9): money, pieces, or each kind's share of its month. */
export type MonthKindsUnit = 'money' | 'pieces' | 'share';

/** One band of E15's stacked bars: a kind, or "Other" (key null), with its figure in each month. */
export interface MonthKind {
	key: string | null;
	label: unknown;
	values: number[];
}

/** E15's answer laid out for drawing. */
export interface MonthKinds {
	/** `YYYY-MM`: every month of the dates picked, a quiet one too. */
	months: string[];
	/** The bands from the bottom of each bar up: the kinds in name order, then "Other". */
	kinds: MonthKind[];
}

/**
 * E15's months and kinds, from a breakdown by month split by kind. The eight kinds that sold the most over the dates
 * keep a band of their own; the smaller kinds, and sales no kind holds, add up to "Other". The bands are in name
 * order, so a kind stays at the same height in the stack whatever the switch shows, with "Other" on top.
 */
export function monthKinds(range: InsightRange, rows: readonly InsightBreakdownRow[], lang: string): MonthKinds {
	const months = monthsOf(range);
	const at = new Map(months.map((month, index) => [month, index]));
	const sold = new Map<string | null, MonthKind & { total: number }>();
	for (const row of rows) {
		const index = at.get(row.key);
		if (index === undefined) continue;
		const kind = sold.get(row.splitKey) ?? {
			key: row.splitKey,
			label: row.splitLabel,
			values: months.map(() => 0),
			total: 0,
		};
		kind.values[index] = (kind.values[index] as number) + row.value;
		kind.total += row.value;
		sold.set(row.splitKey, kind);
	}
	const named = [...sold.values()]
		.filter((kind) => kind.key !== null)
		.sort((a, b) => b.total - a.total || String(a.key).localeCompare(String(b.key)));
	const unkinded = sold.get(null);
	const rest = [...named.slice(MONTH_KINDS), ...(unkinded ? [unkinded] : [])];
	const name = (kind: MonthKind) => nameIn(kind.label, lang) || String(kind.key);
	const kept = named
		.slice(0, MONTH_KINDS)
		.sort((a, b) => name(a).localeCompare(name(b), lang))
		.map(({ key, label, values }) => ({ key, label, values }));
	const other = rest.length
		? [
				{
					key: null,
					label: null,
					values: months.map((_, index) =>
						rest.reduce((sum, kind) => sum + (kind.values[index] as number), 0),
					),
				},
			]
		: [];
	return { months, kinds: [...kept, ...other] };
}

/** A band's name: the kind's own, or "Other". */
export function monthKindName(kind: MonthKind, w: Words, lang: string): string {
	return kind.key === null ? w('ins_other_kinds') : nameIn(kind.label, lang) || kind.key;
}

/** Each band's figures as drawn: money or pieces as they are, or each kind's per cent of its month's whole. */
export function monthKindFigures(data: MonthKinds, unit: MonthKindsUnit): number[][] {
	if (unit !== 'share') return data.kinds.map((kind) => kind.values);
	const wholes = data.months.map((_, index) =>
		data.kinds.reduce((sum, kind) => sum + (kind.values[index] as number), 0),
	);
	return data.kinds.map((kind) =>
		kind.values.map((value, index) => {
			const whole = wholes[index] as number;
			return whole > 0 ? (value / whole) * 100 : 0;
		}),
	);
}

/** The first and last day of one month within the dates picked (the page may start or end mid-month). */
export function monthWithin(month: string, range: InsightRange): InsightRange {
	const year = Number(month.slice(0, 4));
	const last = new Date(Date.UTC(year, Number(month.slice(5, 7)), 0)).getUTCDate();
	const from = `${month}-01`;
	const to = `${month}-${String(last).padStart(2, '0')}`;
	return { from: from < range.from ? range.from : from, to: to > range.to ? range.to : to };
}

/**
 * E15 (X9): the months as stacked bars, one band per kind, counted in money, pieces, or each kind's share of its month
 * (every bar then reaches 100%). The kinds take their colours the way "What sells, by kind" gives them (the same
 * colours whenever the shop sells eight kinds or fewer), and "Other" is the palette's grey. Each place in the stack is
 * one series with a fixed id, empty when there are fewer kinds: the bands keep their places from one switch to the
 * next, so every bar grows or shrinks to its new height rather than being redrawn, and a kind that leaves takes its
 * band with it.
 */
export function kindsByMonth(t: ChartTokens, w: Words, data: MonthKinds, unit: MonthKindsUnit, lang: string): Option {
	const colours = palette(
		data.kinds.flatMap((kind) => (kind.key === null ? [] : [kind.key])),
		t,
	);
	const figures = monthKindFigures(data, unit);
	const name = (kind: MonthKind) => monthKindName(kind, w, lang);
	const colour = (kind: MonthKind) => (kind.key === null ? t.ghost : (colours.get(kind.key) as string));
	const shown = (value: number) =>
		unit === 'share'
			? `${Math.round(value * 10) / 10}%`
			: unit === 'pieces'
				? `${count(value)} ${w('ins_pcs')}`
				: inr(value);
	return base(t, {
		grid: { left: 4, right: 8, top: 52, bottom: 4, containLabel: true },
		legend: legend(t, { type: 'scroll', data: data.kinds.map(name) }),
		tooltip: tip(t, {
			trigger: 'axis',
			axisPointer: { type: 'shadow' },
			formatter: (points: Array<{ dataIndex: number }>) => {
				const index = points[0]?.dataIndex ?? 0;
				const bands = data.kinds
					.map((kind, slot) => ({ kind, value: (figures[slot] as number[])[index] as number }))
					.filter((band) => band.value > 0)
					.reverse();
				return `<div class="ins-tip-head">${escapeHtml(monthLabel(data.months[index] ?? '', w))}</div>${bands
					.map((band) => tipRow(colour(band.kind), name(band.kind), shown(band.value)))
					.join('')}`;
			},
		}),
		xAxis: categoryAxis(t, { data: data.months.map((month) => monthLabel(month, w)) }),
		yAxis: valueAxis(t, {
			max: unit === 'share' ? 100 : null,
			axisLabel: {
				color: t.muted,
				fontSize: 11,
				formatter: (value: number) =>
					unit === 'share' ? `${value}%` : unit === 'pieces' ? count(value) : inrShort(value),
			},
		}),
		series: Array.from({ length: MONTH_KINDS + 1 }, (_, slot) => {
			const kind = data.kinds[slot];
			return {
				id: `e15_${slot}`,
				name: kind ? name(kind) : '',
				type: 'bar',
				stack: 'kinds',
				barWidth: '58%',
				itemStyle: { color: kind ? colour(kind) : t.ghost, borderColor: t.surface, borderWidth: 1 },
				data: figures[slot] ?? [],
				universalTransition: { enabled: true },
			};
		}),
	});
}
