import {
	base,
	categoryAxis,
	count,
	escapeHtml,
	inr,
	inrShort,
	monthLabel,
	NAME_GAP,
	nameIn,
	type Option,
	palette,
	shorten,
	tip,
	tipRow,
	type Words,
} from './base';

import type { ChartTokens } from '@core/insights/chart-tokens';
import type { InsightBreakdownRow, InsightRange } from '@saha-textile/contracts';

/** How many sarees each month's frame shows: that month's own top ten. */
export const RACE_BARS = 10;

/** How long each month stays on screen while the race plays. */
export const RACE_STEP_MS = 1000;

/** One saree in the race: its name, its kind (for the colour) and what it sold in the months it was a best seller. */
export interface RaceRunner {
	key: string;
	label: unknown;
	kindKey: string | null;
	kindLabel: unknown;
	/** Only the months the saree was among that month's top ten. */
	byMonth: ReadonlyMap<string, number>;
}

export interface Race {
	/** `YYYY-MM`, oldest first: every month from the first with sales to the last. */
	months: readonly string[];
	runners: readonly RaceRunner[];
}

/** Every month from the first day's to the last day's, as `YYYY-MM`. */
export function monthsOf(range: InsightRange): string[] {
	const out: string[] = [];
	let year = Number(range.from.slice(0, 4));
	let month = Number(range.from.slice(5, 7));
	const last = range.to.slice(0, 7);
	for (let key = range.from.slice(0, 7); key <= last;) {
		out.push(key);
		month = month === 12 ? 1 : month + 1;
		year = month === 1 ? year + 1 : year;
		key = `${year}-${String(month).padStart(2, '0')}`;
	}
	return out;
}

/**
 * Best sellers month by month (X8): the answer holds each month's own top sarees (`perSplit`), each row naming the
 * saree's kind (`withKind`), so a bar keeps its kind's colour. Every month from the first with sales to the last is a
 * frame (a quiet month between stays, empty), and a saree runs only in the months it made that month's top ten.
 * Runners are listed by what they sold in all, so the chart's row of names stays the same from frame to frame.
 */
export function raceOf(rows: readonly InsightBreakdownRow[]): Race {
	const runners = new Map<string, { row: InsightBreakdownRow; byMonth: Map<string, number>; total: number }>();
	for (const row of rows) {
		const runner = runners.get(row.key) ?? { row, byMonth: new Map<string, number>(), total: 0 };
		runner.byMonth.set(row.splitKey ?? '', row.value);
		runner.total += row.value;
		runners.set(row.key, runner);
	}
	const sold = rows.flatMap((row) => (row.splitKey ? [row.splitKey] : [])).sort();
	return {
		months: sold.length ? monthsOf({ from: `${sold[0]}-01`, to: `${sold.at(-1)}-01` }) : [],
		runners: [...runners.values()]
			.sort((a, b) => b.total - a.total || a.row.key.localeCompare(b.row.key))
			.map(({ row, byMonth }) => ({
				key: row.key,
				label: row.label,
				kindKey: row.kindKey ?? null,
				kindLabel: row.kindLabel ?? null,
				byMonth,
			})),
	};
}

/**
 * One frame of the race: every runner in a fixed row, bars sorted live by ECharts (`realtimeSort`), so a bar that
 * overtakes another slides past it. Only the month's own top ten have a bar, a name and a figure; the others sit
 * at nothing below them, out of sight. `still` (reduced motion) turns every movement off.
 */
export function raceFrame(
	t: ChartTokens,
	w: Words,
	race: Race,
	frame: number,
	pieces: boolean,
	lang: string,
	narrow: boolean,
	still: boolean,
): Option {
	const month = race.months[Math.min(Math.max(frame, 0), race.months.length - 1)] ?? '';
	const colours = palette(
		race.runners.map((runner) => runner.kindKey ?? ''),
		t,
	);
	const runners = race.runners.map((runner) => ({
		runner,
		here: runner.byMonth.has(month),
		name: shorten(nameIn(runner.label, lang) || runner.key, narrow ? 20 : 32),
		value: runner.byMonth.get(month) ?? 0,
	}));
	const names = new Map(runners.flatMap((item) => (item.here ? [[item.runner.key, item.name]] : [])));
	const duration = still ? 0 : 900;
	const labelWidth = narrow ? 120 : 200;
	return base(t, {
		animationDuration: 0,
		animationDurationUpdate: duration,
		animationEasing: 'linear',
		animationEasingUpdate: 'linear',
		// A fixed column for the names, so the bars never shift as sarees come and go, and a strip below for the month.
		grid: { left: labelWidth + NAME_GAP, right: 60, top: 4, bottom: 34 },
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { dataIndex: number }) => {
				const item = runners[p.dataIndex] as (typeof runners)[number];
				if (!item.here) return '';
				const kind = item.runner.kindKey ?? '';
				return `<b>${escapeHtml(nameIn(item.runner.label, lang) || item.runner.key)}</b><br>${escapeHtml(nameIn(item.runner.kindLabel, lang))}${tipRow(colours.get(kind) as string, w(pieces ? 'ins_pieces' : 'ins_sales'), pieces ? count(item.value) : inr(item.value))}`;
			},
		}),
		xAxis: { type: 'value', show: false, max: 'dataMax' },
		yAxis: categoryAxis(t, {
			type: 'category',
			inverse: true,
			max: RACE_BARS - 1,
			data: runners.map((item) => item.runner.key),
			axisLine: { show: false },
			animationDuration: duration,
			animationDurationUpdate: duration,
			axisLabel: {
				color: t.ink2,
				fontSize: 11,
				width: labelWidth,
				overflow: 'truncate',
				formatter: (key: string) => names.get(key) ?? '',
			},
		}),
		series: [
			{
				id: 'race',
				type: 'bar',
				realtimeSort: true,
				barWidth: '62%',
				data: runners.map((item) => ({
					value: item.value,
					name: item.runner.key,
					itemStyle: { color: colours.get(item.runner.kindKey ?? ''), borderRadius: [0, 4, 4, 0] },
					...(item.here ? {} : { label: { show: false } }),
				})),
				label: {
					show: true,
					position: 'right',
					color: t.ink2,
					fontSize: 11,
					valueAnimation: !still,
					formatter: (p: { value: number }) =>
						pieces ? `${count(p.value)} ${w('ins_pcs')}` : inrShort(p.value),
				},
			},
		],
		graphic: [
			{
				type: 'text',
				right: 12,
				bottom: 2,
				style: { text: monthLabel(month, w), font: `700 24px ${t.font}`, fill: t.ghost },
			},
		],
	});
}
