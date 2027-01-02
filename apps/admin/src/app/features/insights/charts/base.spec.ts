import { describe, expect, it } from 'vitest';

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
	known,
	legend,
	monthLabel,
	nameIn,
	paintOf,
	palette,
	percent,
	shorten,
	timeLabel,
	tip,
	tipRow,
	valueAxis,
	type Words,
} from './base';

import type { ChartTokens } from '@core/insights/chart-tokens';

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

const months = words({ ins_month_4: 'Apr', ins_month_9: 'Sep', ins_month_11: 'Nov', ins_weekday_0: 'Monday' });

describe('inr', () => {
	it('rounds to whole rupees and groups digits the Indian way', () => {
		expect(inr(123456.7)).toBe('₹1,23,457');
		expect(inr(0)).toBe('₹0');
	});
});

describe('inrShort', () => {
	it('writes crore with up to two places and trims trailing zeros', () => {
		expect(inrShort(12_345_678)).toBe('₹1.23 Cr');
		expect(inrShort(12_000_000)).toBe('₹1.2 Cr');
		expect(inrShort(10_000_000)).toBe('₹1 Cr');
	});

	it('writes lakh and thousands with one place', () => {
		expect(inrShort(460_000)).toBe('₹4.6 L');
		expect(inrShort(100_000)).toBe('₹1 L');
		expect(inrShort(1_500)).toBe('₹1.5k');
		expect(inrShort(2_000)).toBe('₹2k');
	});

	it('writes small figures as whole rupees', () => {
		expect(inrShort(950.4)).toBe('₹950');
	});

	it('puts a minus sign before a negative figure', () => {
		expect(inrShort(-15_000_000)).toBe('−₹1.5 Cr');
		expect(inrShort(-2_000)).toBe('−₹2k');
		expect(inrShort(-950)).toBe('−₹950');
	});
});

describe('count', () => {
	it('rounds and groups the Indian way', () => {
		expect(count(123456.6)).toBe('1,23,457');
	});
});

describe('percent', () => {
	it('signs the change and keeps the asked places', () => {
		expect(percent(12.345)).toBe('+12%');
		expect(percent(0)).toBe('+0%');
		expect(percent(-3.54, 1)).toBe('−3.5%');
	});
});

describe('escapeHtml', () => {
	it('escapes every character that could open markup', () => {
		expect(escapeHtml(`<a href="x">Tom & Jerry's</a>`)).toBe(
			'&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&#39;s&lt;/a&gt;',
		);
	});
});

describe('paintOf', () => {
	it('is the one colour of a row, nothing without one, and equal parts of several from left to right', () => {
		expect(paintOf({})).toBeNull();
		expect(paintOf({ swatch: '#000000' })).toBe('#000000');
		expect(paintOf({ swatch: '#000000', moreSwatches: ['#2e7d32'] })).toEqual({
			type: 'linear',
			x: 0,
			y: 0,
			x2: 1,
			y2: 0,
			colorStops: [
				{ offset: 0, color: '#000000' },
				{ offset: 0.5, color: '#000000' },
				{ offset: 0.5, color: '#2e7d32' },
				{ offset: 1, color: '#2e7d32' },
			],
		});
	});
});

describe('tipRow', () => {
	it('draws the key of a value of several colours in all of them', () => {
		const both = paintOf({ swatch: '#000000', moreSwatches: ['#2e7d32'] }) as string;
		expect(tipRow(both, 'Black and green', '₹1')).toContain(
			'style="background:linear-gradient(90deg,#000000 0%,#000000 50%,#2e7d32 50%,#2e7d32 100%)"',
		);
	});

	it('draws the colour key, the escaped name and the escaped value', () => {
		expect(tipRow('#2a78d6', '<Silk>', '₹1 & up')).toBe(
			'<div class="ins-tip-row"><span class="ins-tip-key" style="background:#2a78d6"></span><span>&lt;Silk&gt;</span><b>₹1 &amp; up</b></div>',
		);
	});
});

describe('base', () => {
	it('sets the shared look and lets the chart add its own parts', () => {
		const option = base(t, { series: [{ id: 'one' }] });
		expect(option['backgroundColor']).toBe('transparent');
		expect(option['textStyle']).toEqual({ fontFamily: 'Test Sans', color: '#222222' });
		expect(option['aria']).toEqual({ enabled: true, decal: { show: false } });
		expect(option['tooltip']).toEqual(tip(t));
		expect(option['series']).toEqual([{ id: 'one' }]);
	});

	it('shows the patterns when the person has switched them on, and a chart may replace the tooltip', () => {
		const option = base({ ...t, patterns: true }, { tooltip: { show: false } });
		expect(option['aria']).toEqual({ enabled: true, decal: { show: true } });
		expect(option['tooltip']).toEqual({ show: false });
	});
});

describe('tip', () => {
	it('uses the surface and axis colours, and takes extra settings', () => {
		const plain = tip(t);
		expect(plain['backgroundColor']).toBe('#ffffff');
		expect(plain['borderColor']).toBe('#444444');
		expect(plain['textStyle']).toEqual({ color: '#111111', fontSize: 12, fontFamily: 'Test Sans' });
		expect(plain['confine']).toBe(true);
		const extra = tip(t, { trigger: 'axis', confine: false });
		expect(extra['trigger']).toBe('axis');
		expect(extra['confine']).toBe(false);
	});
});

describe('categoryAxis', () => {
	it('is a quiet category axis that takes extra settings', () => {
		expect(categoryAxis(t)).toEqual({
			type: 'category',
			axisLine: { lineStyle: { color: '#444444' } },
			axisTick: { show: false },
			axisLabel: { color: '#333333', fontSize: 11 },
		});
		expect(categoryAxis(t, { data: ['a'], inverse: true })).toMatchObject({
			type: 'category',
			data: ['a'],
			inverse: true,
		});
	});
});

describe('valueAxis', () => {
	it('is a value axis with grid lines that takes extra settings', () => {
		expect(valueAxis(t)).toEqual({
			type: 'value',
			axisLine: { show: false },
			axisTick: { show: false },
			splitLine: { lineStyle: { color: '#555555' } },
			axisLabel: { color: '#333333', fontSize: 11 },
		});
		expect(valueAxis(t, { max: 100 })).toMatchObject({ type: 'value', max: 100 });
	});
});

describe('legend', () => {
	it('places a small legend top left and takes extra settings', () => {
		expect(legend(t)).toEqual({
			textStyle: { color: '#222222', fontSize: 11 },
			itemWidth: 12,
			itemHeight: 8,
			itemGap: 16,
			icon: 'roundRect',
			top: 0,
			left: 0,
		});
		expect(legend(t, { left: 'center', type: 'scroll' })).toMatchObject({ left: 'center', type: 'scroll', top: 0 });
	});
});

describe('nameIn', () => {
	const label = { en: 'Banarasi', bn: 'বেনারসি' };

	it('reads the name in the page language', () => {
		expect(nameIn(label, 'bn')).toBe('বেনারসি');
		expect(nameIn(label, 'en')).toBe('Banarasi');
	});

	it('falls back to English, then to nothing', () => {
		expect(nameIn({ en: 'Tant' }, 'bn')).toBe('Tant');
		expect(nameIn({}, 'bn')).toBe('');
	});

	it('keeps a plain text as it is and reads anything else as no name', () => {
		expect(nameIn('Kolkata', 'bn')).toBe('Kolkata');
		expect(nameIn(undefined, 'en')).toBe('');
		expect(nameIn(null, 'en')).toBe('');
		expect(nameIn(42, 'en')).toBe('');
	});
});

describe('shorten', () => {
	it('cuts a long text with an ellipsis and leaves a short one alone', () => {
		expect(shorten('Banarasi silk saree', 10)).toBe('Banarasi …');
		expect(shorten('Tant', 10)).toBe('Tant');
		expect(shorten('abcde', 5)).toBe('abcde');
	});
});

describe('palette', () => {
	it('gives a kind the slot its name hashes to, whatever else is on the chart', () => {
		// 'a' hashes to slot 2: (7 × 31 + 97) mod 8.
		expect(palette(['a'], t).get('a')).toBe(t.s[2]);
		expect(palette(['z', 'a', 'a'], t).get('a')).toBe(t.s[2]);
		expect(palette(['a', 'a'], t).size).toBe(1);
	});

	it('moves a kind whose slot is taken to the next free one', () => {
		// 'i' hashes to slot 2 as well; 'a' sorts first and keeps it.
		const colours = palette(['i', 'a'], t);
		expect(colours.get('a')).toBe(t.s[2]);
		expect(colours.get('i')).toBe(t.s[3]);
	});

	it('paints the ninth kind grey once all eight slots are taken', () => {
		const keys = ['k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7', 'k8', 'k9'];
		const colours = palette(keys, t);
		expect(colours.get('k9')).toBe(t.ghost);
		expect(new Set(keys.slice(0, 8).map((key) => colours.get(key)))).toEqual(new Set(t.s));
	});
});

describe('known', () => {
	it('returns the word when the files have it, and the fallback when they do not', () => {
		const w = words({ ins_payment_upi: 'UPI' });
		expect(known(w, 'ins_payment_upi', 'upi')).toBe('UPI');
		expect(known(w, 'ins_payment_paytm', 'paytm')).toBe('paytm');
	});
});

describe('dayLabel', () => {
	it('writes the day without a leading zero and the month as a word', () => {
		expect(dayLabel('2026-11-29', months)).toBe('29 Nov');
		expect(dayLabel('2026-04-05', months)).toBe('5 Apr');
	});
});

describe('monthLabel', () => {
	it('writes the month as a word and the short year', () => {
		expect(monthLabel('2026-11', months)).toBe('Nov 26');
	});
});

describe('fyName', () => {
	it('writes the financial year from April to March', () => {
		expect(fyName(2026)).toBe('2026–27');
		expect(fyName(2099)).toBe('2099–00');
		// Owner lock (12 Dec 2026): a company whose books year is the calendar year names one year.
		expect(fyName(2026, 1)).toBe('2026');
		expect(fyName(2026, 7)).toBe('2026–27');
	});
});

describe('countryName', () => {
	it('names the country in the page language', () => {
		expect(countryName('US', 'en')).toBe('United States');
		expect(countryName('US', 'bn')).toBe('মার্কিন যুক্তরাষ্ট্র');
	});

	it('keeps the code when it is not a country', () => {
		expect(countryName('1', 'en')).toBe('1');
	});
});

describe('timeLabel', () => {
	it('names every time group', () => {
		expect(timeLabel('day', '2026-11-29', months)).toBe('29 Nov');
		expect(timeLabel('week', '2026-11-24', months)).toBe('ins_week_of(day=24 Nov)');
		expect(timeLabel('month', '2026-09', months)).toBe('Sep 26');
		expect(timeLabel('quarter', '2026-Q3', months)).toBe('Q3 2026–27');
		expect(timeLabel('fy', '2026', months)).toBe('2026–27');
		expect(timeLabel('weekday', '0', months)).toBe('Monday');
	});

	it('writes an hour as a clock time', () => {
		expect(timeLabel('hour', '7', months)).toBe('07:00');
		expect(timeLabel('hour', '18', months)).toBe('18:00');
	});
});
