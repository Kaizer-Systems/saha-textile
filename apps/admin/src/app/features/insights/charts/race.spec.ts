import { describe, expect, it } from 'vitest';

import { type Race, RACE_BARS, raceFrame, raceOf } from './race';

import type { Words } from './base';
import type { ChartTokens } from '@core/insights/chart-tokens';
import type { InsightBreakdownRow } from '@saha-textile/contracts';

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

const w: Words = (key) => (key === 'ins_month_9' ? 'Sep' : key === 'ins_month_10' ? 'Oct' : key);

function at(option: unknown, path: string): unknown {
	return path.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], option);
}
function fn(option: unknown, path: string): (...args: unknown[]) => unknown {
	return at(option, path) as (...args: unknown[]) => unknown;
}

function row(key: string, value: number, extra: Partial<InsightBreakdownRow> = {}): InsightBreakdownRow {
	return { key, label: key, splitKey: null, splitLabel: null, value, compareValue: null, ...extra };
}

const months = [
	row('p1', 500, { label: { en: 'Red Katan Silk Banarasi With A Long Name' }, splitKey: '2026-10' }),
	row('p1', 100, { label: 'p1', splitKey: '2026-09' }),
	row('p1', 50, { label: 'p1', splitKey: '2026-09' }),
	row('p2', 300, { splitKey: '2026-10' }),
	row('p3', 40, { splitKey: null }),
];
const kinds = [
	row('p1', 650, { splitKey: 'k1', splitLabel: { en: 'Banarasi' } }),
	row('p2', 300, { splitKey: 'k2', splitLabel: 'Tant' }),
];

describe('raceOf (E3 race)', () => {
	it('lists the months oldest first and what each saree sold in each', () => {
		const race = raceOf(months, kinds);
		expect(race.months).toEqual(['', '2026-09', '2026-10']);
		const p1 = race.runners.find((runner) => runner.key === 'p1');
		expect(p1?.byMonth.get('2026-09')).toBe(150);
		expect(p1?.kindKey).toBe('k1');
		expect(race.runners.find((runner) => runner.key === 'p3')?.kindKey).toBeNull();
		expect(race.runners.find((runner) => runner.key === 'p3')?.kindLabel).toBeNull();
	});
});

describe('raceFrame (E3 race)', () => {
	const race: Race = raceOf(months.slice(0, 4), kinds);

	it('draws one month with every saree in a fixed row, sorted live, and the month on the chart', () => {
		const option = raceFrame(t, w, race, 0, false, 'en', false, false);
		expect(at(option, 'series.0.id')).toBe('race');
		expect(at(option, 'series.0.realtimeSort')).toBe(true);
		expect(at(option, 'yAxis.max')).toBe(RACE_BARS - 1);
		expect(at(option, 'yAxis.inverse')).toBe(true);
		expect(at(option, 'series.0.data.0.value')).toBe(150);
		expect(at(option, 'series.0.data.1.value')).toBe(0);
		expect(at(option, 'graphic.0.style.text')).toBe('Sep 26');
		expect(at(option, 'animationDurationUpdate')).toBe(900);
		expect(at(option, 'series.0.label.valueAnimation')).toBe(true);
		const next = raceFrame(t, w, race, 1, false, 'en', true, false);
		expect(at(next, 'series.0.data.0.value')).toBe(500);
		expect(at(next, 'graphic.0.style.text')).toBe('Oct 26');
		expect((at(next, 'yAxis.data.0') as string).length).toBe(20);
	});

	it('keeps to the first and last month for a frame out of range, and moves nothing for reduced motion', () => {
		const last = raceFrame(t, w, race, 9, false, 'en', false, true);
		expect(at(last, 'graphic.0.style.text')).toBe('Oct 26');
		const first = raceFrame(t, w, race, -3, false, 'en', false, true);
		expect(at(first, 'graphic.0.style.text')).toBe('Sep 26');
		expect(at(first, 'animationDurationUpdate')).toBe(0);
		expect(at(first, 'series.0.label.valueAnimation')).toBe(false);
	});

	it('writes the money or the pieces in the label and the tooltip, and a saree with no kind in the shared colour', () => {
		const money = raceFrame(t, w, race, 1, false, 'en', false, false);
		expect(fn(money, 'series.0.label.formatter')({ value: 2000 })).toBe('₹2k');
		expect(fn(money, 'tooltip.formatter')({ dataIndex: 0 })).toContain('₹500');
		expect(fn(money, 'tooltip.formatter')({ dataIndex: 0 })).toContain('Banarasi');
		const pieces = raceFrame(t, w, race, 1, true, 'bn', false, false);
		expect(fn(pieces, 'series.0.label.formatter')({ value: 12 })).toBe('12 ins_pcs');
		expect(fn(pieces, 'tooltip.formatter')({ dataIndex: 0 })).toContain('500');
		const bare = raceOf([row('p9', 5, { splitKey: '2026-10' })], []);
		expect(
			fn(raceFrame(t, w, bare, 0, false, 'en', false, false), 'tooltip.formatter')({ dataIndex: 0 }),
		).toContain('₹5');
	});

	it('names a saree by its id when it has no name, and tells a kind-less saree from a month it did not sell in', () => {
		const bare = raceOf(
			[
				row('p7', 5, { label: '', splitKey: '2026-10' }),
				row('p8', 9, { label: '', splitKey: '2026-09', splitLabel: null }),
			],
			[],
		);
		const option = raceFrame(t, w, bare, 0, false, 'en', false, false);
		expect(at(option, 'yAxis.data')).toEqual(['p7', 'p8']);
		expect(at(option, 'series.0.data.0.value')).toBe(0);
		expect(fn(option, 'tooltip.formatter')({ dataIndex: 0 })).toContain('<b>p7</b>');
	});

	it('draws nothing for a race with no months', () => {
		const empty = raceFrame(t, w, { months: [], runners: [] }, 0, false, 'en', false, false);
		expect(at(empty, 'series.0.data')).toEqual([]);
	});
});
