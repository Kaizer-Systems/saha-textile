import {
	base,
	categoryAxis,
	count,
	escapeHtml,
	inr,
	inrShort,
	monthLabel,
	nameIn,
	type Option,
	palette,
	shorten,
	tip,
	tipRow,
	type Words,
} from './base';

import type { ChartTokens } from '@core/insights/chart-tokens';
import type { InsightBreakdownRow } from '@saha-textile/contracts';

/** How many sarees the race shows at a time. */
export const RACE_BARS = 10;

/** How long each month stays on screen while the race plays. */
export const RACE_STEP_MS = 1000;

/** One saree in the race: its name, its kind (for the colour) and what it sold in each month. */
export interface RaceRunner {
	key: string;
	label: unknown;
	kindKey: string | null;
	kindLabel: unknown;
	byMonth: ReadonlyMap<string, number>;
}

export interface Race {
	/** `YYYY-MM`, oldest first. */
	months: readonly string[];
	runners: readonly RaceRunner[];
}

/**
 * Best sellers month by month (X8): the answer is the top sarees of the dates picked, each split by month, and
 * `kinds` is the same sarees split by kind, so a bar keeps its kind's colour. The race ranks these sarees again in
 * every month.
 */
export function raceOf(months: readonly InsightBreakdownRow[], kinds: readonly InsightBreakdownRow[]): Race {
	const kindOf = new Map(kinds.map((row) => [row.key, row]));
	const runners = new Map<string, { row: InsightBreakdownRow; byMonth: Map<string, number> }>();
	const seen = new Set<string>();
	for (const row of months) {
		const month = row.splitKey ?? '';
		seen.add(month);
		const runner = runners.get(row.key) ?? { row, byMonth: new Map<string, number>() };
		runner.byMonth.set(month, (runner.byMonth.get(month) ?? 0) + row.value);
		runners.set(row.key, runner);
	}
	return {
		months: [...seen].sort(),
		runners: [...runners.values()].map(({ row, byMonth }) => ({
			key: row.key,
			label: row.label,
			kindKey: kindOf.get(row.key)?.splitKey ?? null,
			kindLabel: kindOf.get(row.key)?.splitLabel ?? null,
			byMonth,
		})),
	};
}

/**
 * One frame of the race: every saree in a fixed row, bars sorted live by ECharts (`realtimeSort`), so a bar that
 * overtakes another slides past it. `still` (reduced motion) turns every movement off.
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
		name: shorten(nameIn(runner.label, lang) || runner.key, narrow ? 20 : 32),
		value: runner.byMonth.get(month) ?? 0,
	}));
	const duration = still ? 0 : 900;
	return base(t, {
		animationDuration: 0,
		animationDurationUpdate: duration,
		animationEasing: 'linear',
		animationEasingUpdate: 'linear',
		grid: { left: 10, right: 60, top: 4, bottom: 4, containLabel: true },
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { dataIndex: number }) => {
				const item = runners[p.dataIndex] as (typeof runners)[number];
				const kind = item.runner.kindKey ?? '';
				return `<b>${escapeHtml(nameIn(item.runner.label, lang) || item.runner.key)}</b><br>${escapeHtml(nameIn(item.runner.kindLabel, lang))}${tipRow(colours.get(kind) as string, w(pieces ? 'ins_pieces' : 'ins_sales'), pieces ? count(item.value) : inr(item.value))}`;
			},
		}),
		xAxis: { type: 'value', show: false, max: 'dataMax' },
		yAxis: categoryAxis(t, {
			type: 'category',
			inverse: true,
			max: RACE_BARS - 1,
			data: runners.map((item) => item.name),
			axisLine: { show: false },
			animationDuration: duration,
			animationDurationUpdate: duration,
			axisLabel: { color: t.ink2, fontSize: 11, width: narrow ? 120 : 200, overflow: 'truncate' },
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
				right: 70,
				bottom: 14,
				style: { text: monthLabel(month, w), font: `700 26px ${t.font}`, fill: t.ghost },
			},
		],
	});
}
