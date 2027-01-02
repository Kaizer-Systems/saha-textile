import { yearStartMonth } from '@core/accounts/company-year';

import type { ChartTokens } from '@core/insights/chart-tokens';

/**
 * Shared pieces of every Insights picture: recessive axes and grid, one tooltip style, short rupee
 * figures in lakh and crore, and HTML-safe labels (names come from the shop's own data).
 */
export type Option = Record<string, unknown>;

/** Translates a key with values, in the page's language. */
export type Words = (key: string, params?: Record<string, unknown>) => string;

const indian = new Intl.NumberFormat('en-IN');

export function inr(value: number): string {
	return `₹${indian.format(Math.round(value))}`;
}

/** ₹4.6 L, ₹1.2 Cr, ₹950 — figures for axes and labels. */
export function inrShort(value: number): string {
	const size = Math.abs(value);
	const sign = value < 0 ? '−' : '';
	const trim = (text: string) => text.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
	if (size >= 1e7) return `${sign}₹${trim((size / 1e7).toFixed(2))} Cr`;
	if (size >= 1e5) return `${sign}₹${trim((size / 1e5).toFixed(1))} L`;
	if (size >= 1e3) return `${sign}₹${trim((size / 1e3).toFixed(1))}k`;
	return `${sign}₹${Math.round(size)}`;
}

export function count(value: number): string {
	return indian.format(Math.round(value));
}

/** A quantity as Insights answers give it: "7", or "42.5 m" for fabric, whose figures come in metres. */
export function measured(w: Words, value: number, soldBy: 'piece' | 'metre'): string {
	return soldBy === 'metre' ? w('unit_metres', { value: value.toFixed(1) }) : String(value);
}

export function percent(value: number, digits = 0): string {
	return `${value >= 0 ? '+' : '−'}${Math.abs(value).toFixed(digits)}%`;
}

export function escapeHtml(text: string): string {
	return text.replace(
		/[&<>"']/g,
		(c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
	);
}

/** What a bar or a slice is painted with: one colour, or a value's several in equal parts from left to right. */
export type Paint =
	string | { type: 'linear'; x: 0; y: 0; x2: 1; y2: 0; colorStops: { offset: number; color: string }[] };

/** A colour row's own paint; null for a row without a colour of its own. */
export function paintOf({ swatch, moreSwatches = [] }: { swatch?: string; moreSwatches?: string[] }): Paint | null {
	if (!swatch || !moreSwatches.length) return swatch ?? null;
	const colours = [swatch, ...moreSwatches];
	const colorStops = colours.flatMap((color, at) => [
		{ offset: at / colours.length, color },
		{ offset: (at + 1) / colours.length, color },
	]);
	return { type: 'linear', x: 0, y: 0, x2: 1, y2: 0, colorStops };
}

const cssOf = (paint: Paint): string =>
	typeof paint === 'string'
		? paint
		: `linear-gradient(90deg,${paint.colorStops.map(({ offset, color }) => `${color} ${offset * 100}%`).join(',')})`;

/** A tooltip row: a short line of the series colour, the name, then the value. */
export function tipRow(paint: Paint, name: string, value: string): string {
	return `<div class="ins-tip-row"><span class="ins-tip-key" style="background:${cssOf(paint)}"></span><span>${escapeHtml(name)}</span><b>${escapeHtml(value)}</b></div>`;
}

export function base(t: ChartTokens, option: Option): Option {
	return {
		backgroundColor: 'transparent',
		textStyle: { fontFamily: t.font, color: t.ink2 },
		animationDuration: 800,
		animationDurationUpdate: 700,
		animationEasingUpdate: 'cubicInOut',
		aria: { enabled: true, decal: { show: t.patterns } },
		tooltip: tip(t),
		...option,
	};
}

export function tip(t: ChartTokens, extra: Option = {}): Option {
	return {
		backgroundColor: t.surface,
		borderColor: t.axis,
		borderWidth: 1,
		padding: [8, 10],
		textStyle: { color: t.ink, fontSize: 12, fontFamily: t.font },
		extraCssText: 'box-shadow:0 6px 18px rgba(0,0,0,.14);border-radius:8px;',
		confine: true,
		...extra,
	};
}

export function categoryAxis(t: ChartTokens, extra: Option = {}): Option {
	return {
		type: 'category',
		axisLine: { lineStyle: { color: t.axis } },
		axisTick: { show: false },
		axisLabel: { color: t.muted, fontSize: 11 },
		...extra,
	};
}

export function valueAxis(t: ChartTokens, extra: Option = {}): Option {
	return {
		type: 'value',
		axisLine: { show: false },
		axisTick: { show: false },
		splitLine: { lineStyle: { color: t.grid } },
		axisLabel: { color: t.muted, fontSize: 11 },
		...extra,
	};
}

export function legend(t: ChartTokens, extra: Option = {}): Option {
	return {
		textStyle: { color: t.ink2, fontSize: 11 },
		itemWidth: 12,
		itemHeight: 8,
		itemGap: 16,
		icon: 'roundRect',
		top: 0,
		left: 0,
		...extra,
	};
}

/** A shop name in the page's language: Bengali when there is one, else English. */
export function nameIn(label: unknown, lang: string): string {
	if (label && typeof label === 'object') {
		const names = label as Record<string, string>;
		return names[lang] || names['en'] || '';
	}
	return typeof label === 'string' ? label : '';
}

/** Room between a fixed column of names and its bars: the axis label's own margin and a little air. */
export const NAME_GAP = 24;

/** Short text for an axis, ending in … when cut. */
export function shorten(text: string, size: number): string {
	return text.length > size ? `${text.slice(0, size - 1)}…` : text;
}

/**
 * A colour per kind that follows the kind, not its rank: each kind hashes to one of the eight slots,
 * and a kind whose slot is taken in this view takes the next free one. Past eight, grey.
 */
export function palette(keys: readonly string[], t: ChartTokens): Map<string, string> {
	const out = new Map<string, string>();
	const taken = new Set<number>();
	for (const key of [...new Set(keys)].sort()) {
		let slot = [...key].reduce((total, char) => (total * 31 + char.charCodeAt(0)) % 8, 7);
		let tries = 0;
		while (taken.has(slot) && tries < 8) {
			slot = (slot + 1) % 8;
			tries += 1;
		}
		if (tries === 8) {
			out.set(key, t.ghost);
			continue;
		}
		taken.add(slot);
		out.set(key, t.s[slot] as string);
	}
	return out;
}

/** A word from the translation files, or the fallback when there is none (a gateway the words don't name). */
export function known(w: Words, key: string, fallback: string): string {
	const text = w(key);
	return text === key ? fallback : text;
}

/** `29 Nov` from `2026-11-29`. */
export function dayLabel(day: string, w: Words): string {
	return `${Number(day.slice(8, 10))} ${w(`ins_month_${Number(day.slice(5, 7))}`)}`;
}

/** `Nov 26` from `2026-11`. */
export function monthLabel(month: string, w: Words): string {
	return `${w(`ins_month_${Number(month.slice(5, 7))}`)} ${month.slice(2, 4)}`;
}

/**
 * `2026–27` from the year a financial year starts, or `2026` when the company's books year is the calendar year
 * (owner lock, 12 Dec 2026: Settings › Company's year start as `/me` sent it).
 */
export function fyName(fy: number, startMonth = yearStartMonth()): string {
	return startMonth === 1 ? String(fy) : `${fy}–${String(fy + 1).slice(2)}`;
}

/** A country's name in the page's language, from its two-letter code. */
export function countryName(code: string, lang: string): string {
	try {
		return new Intl.DisplayNames([lang], { type: 'region' }).of(code) as string;
	} catch {
		return code;
	}
}

/** The name of a time group's key: a day, week, month, quarter, financial year, weekday or hour. */
export function timeLabel(dim: string, key: string, w: Words): string {
	switch (dim) {
		case 'day':
			return dayLabel(key, w);
		case 'week':
			return w('ins_week_of', { day: dayLabel(key, w) });
		case 'month':
			return monthLabel(key, w);
		case 'quarter':
			return `${key.slice(5)} ${fyName(Number(key.slice(0, 4)))}`;
		case 'fy':
			return fyName(Number(key));
		case 'weekday':
			return w(`ins_weekday_${key}`);
		default:
			return `${key.padStart(2, '0')}:00`;
	}
}
