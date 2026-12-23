import { describe, expect, it } from 'vitest';

import { inkOn, readChartTokens, withAlpha } from '@core/insights/chart-tokens';

import {
	ABROAD_CODE,
	ABROAD_TILE,
	CMAP_MEASURES,
	type CmapTile,
	customerMapOption,
	firstTile,
	measureName,
	measureOf,
	measureText,
	scaleOf,
	sentenceOf,
	sideOf,
	tilesOf,
} from './customer-map-view';

import type { InsightCustomerMapPlace, InsightCustomerMapResponse } from '@saha-textile/contracts';

/** The customer map's picture and side panel, from the API's answer (Insights, Customers tab). */

const t = readChartTokens(document);
const w = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);

const place = (over: Partial<InsightCustomerMapPlace> = {}): InsightCustomerMapPlace => ({
	key: 'WB',
	label: { en: 'West Bengal', bn: 'পশ্চিমবঙ্গ' },
	customers: 10,
	orders: 16,
	sales: 80_000,
	returning: 4,
	business: 1,
	languages: [
		{ code: 'bn', customers: 6 },
		{ code: 'en', customers: 4 },
	],
	signIns: [
		{ method: 'google', customers: 5 },
		{ method: 'email_code', customers: 5 },
	],
	cities: [
		{ name: 'Kolkata', customers: 7 },
		{ name: 'Howrah', customers: 3 },
	],
	...over,
});

const answer = (over: Partial<InsightCustomerMapResponse> = {}): InsightCustomerMapResponse => ({
	range: { from: '2026-11-01', to: '2026-11-30' },
	compareRange: null,
	refreshedAt: null,
	states: [
		place(),
		place({ key: 'MH', label: 'Maharashtra', customers: 2, orders: 2, sales: 30_000, returning: 0, business: 2 }),
		place({ key: 'ZZ', label: 'Nowhere', customers: 50 }),
		place({ key: 'TR', label: '', customers: 1, orders: 1, sales: 2000 }),
	],
	abroad: place({
		key: 'abroad',
		label: 'abroad',
		customers: 3,
		orders: 3,
		sales: 60_000,
		returning: 0,
		languages: [{ code: 'en', customers: 3 }],
		signIns: [{ method: 'google', customers: 3 }],
		cities: [{ name: 'London', customers: 2 }],
	}),
	countries: [
		{ country: 'GB', customers: 2 },
		{ country: 'US', customers: 1 },
	],
	...over,
});

describe('measures', () => {
	it('reads a share of customers, or the average bill', () => {
		const wb = place();
		expect(measureOf(wb, 'repeat')).toBe(40);
		expect(measureOf(wb, 'bill')).toBe(5000);
		expect(measureOf(wb, 'business')).toBe(10);
		expect(measureOf(wb, 'bangla')).toBe(60);
		expect(measureOf(place({ languages: [{ code: 'en', customers: 10 }] }), 'bangla')).toBe(0);
		expect(CMAP_MEASURES).toEqual(['repeat', 'bill', 'business', 'bangla']);
	});

	it('writes rupees for the bill and a whole percentage for shares', () => {
		expect(measureText('bill', 4999.6)).toBe('₹5,000');
		expect(measureText('repeat', 33.4)).toBe('33%');
		expect(measureName(w, 'bangla')).toBe('ins_cmap_m_bangla {"language":"বাংলা"}');
	});
});

describe('tilesOf', () => {
	it('puts each State on its square, leaves off one the map has none for, and adds Abroad', () => {
		const tiles = tilesOf(answer(), w, 'bn');
		expect(tiles.map((tile) => [tile.key, tile.code, tile.name, tile.x, tile.y, tile.abroad])).toEqual([
			['WB', 'WB', 'পশ্চিমবঙ্গ', 5, 3, false],
			['MH', 'MH', 'Maharashtra', 1, 4, false],
			['TR', 'TR', 'TR', 6, 4, false],
			['abroad', ABROAD_CODE, 'ins_cmap_abroad', ...ABROAD_TILE, true],
		]);
		expect(tilesOf(answer({ abroad: null }), w, 'en').map((tile) => tile.key)).toEqual(['WB', 'MH', 'TR']);
	});

	it('opens first the tile with the most customers', () => {
		expect(firstTile(tilesOf(answer(), w, 'en'))).toBe('WB');
		expect(firstTile([])).toBeNull();
	});
});

describe('the picture', () => {
	const tiles = tilesOf(answer(), w, 'en');

	it('sets the scale from the lowest to the highest figure, at least one apart', () => {
		expect(scaleOf(t, tiles, 'bill')).toEqual({
			lo: '₹2,000',
			hi: '₹20,000',
			steps: [t.q[0], t.q[2], t.q[4], t.q[6]],
		});
		const one = tiles.slice(0, 1);
		expect(scaleOf(t, one, 'repeat')).toMatchObject({ lo: '40%', hi: '41%' });
	});

	it('draws square tiles coloured by the measure, the chosen one outlined, with a dot for customers', () => {
		const option = customerMapOption(t, w, tiles, 'bill', 'MH', [900, 700]) as {
			grid: { left: number; top: number; width: number; height: number };
			visualMap: { min: number; max: number; seriesIndex: number };
			tooltip: { formatter: (p: unknown) => string };
			series: Array<{
				data: Array<Record<string, unknown>>;
				label?: { formatter: (p: unknown) => string };
				symbolOffset?: number[];
			}>;
		};
		expect(option.grid).toEqual({ left: 0, top: 0, width: 900, height: 700 });
		expect(option.visualMap).toMatchObject({ min: 2000, max: 20_000, seriesIndex: 0 });
		const [squares, dots] = option.series;
		expect(squares?.data.map((item) => [item['name'], item['text'], item['itemStyle']])).toEqual([
			['WB', '₹5,000', undefined],
			['MH', '₹15,000', { borderColor: t.ink, borderWidth: 3 }],
			['TR', '₹2,000', undefined],
			['abroad', '₹20,000', undefined],
		]);
		// The lowest bill is the faintest colour, the highest the strongest.
		expect(squares?.data[2]?.['label']).toEqual({ color: inkOn(t.q[0] as string) });
		expect(squares?.data[3]?.['label']).toEqual({ color: inkOn(t.q[6] as string) });
		expect(squares?.label?.formatter({ data: { code: 'AB' } })).toBe('AB');
		expect(dots?.data[0]).toMatchObject({
			name: 'WB',
			symbolSize: (100 * 30) / 56,
			itemStyle: { color: withAlpha(inkOn(t.q[1] as string), 0.8) },
		});
		expect(dots?.data[2]?.['symbolSize']).toBeCloseTo((100 * (4 + 26 * Math.sqrt(0.1))) / 56);
		expect(dots?.symbolOffset?.[1]).toBeCloseTo(14);
		const tip = option.tooltip.formatter({ data: { full: 'West <b>', text: '₹5,000', customers: 1200 } });
		expect(tip).toContain('<b>West &lt;b&gt;</b>');
		expect(tip).toContain('ins_cmap_m_bill');
		expect(tip).toContain('1,200');
	});

	it('keeps tiles square on a narrow frame, small and readable', () => {
		const option = customerMapOption(t, w, tiles, 'repeat', null, [180, 420]) as {
			grid: { top: number; height: number };
			series: Array<{ itemStyle?: { borderWidth: number }; label?: { fontSize: number } }>;
		};
		expect(option.grid).toMatchObject({ top: 140, height: 140 });
		expect(option.series[0]?.itemStyle?.borderWidth).toBe(2);
		expect(option.series[0]?.label?.fontSize).toBe(8);
	});
});

describe('the side panel', () => {
	const tiles = tilesOf(answer(), w, 'en');
	const tile = (key: string) => tiles.find((item) => item.key === key) as CmapTile;

	it('splits a State’s customers four ways, lists its cities and says one thing', () => {
		const side = sideOf(t, w, 'en', tile('WB'), answer().countries);
		expect(side.name).toBe('West Bengal');
		expect(side.sub).toBe('ins_cmap_sub {"customers":"10","bill":"₹5,000"}');
		expect(side.splits.map((split) => [split.key, split.label, split.parts.map((part) => part.text)])).toEqual([
			['new', 'ins_cmap_split_new', ['ins_cmap_new 60%', 'ins_cmap_back 40%']],
			['business', 'ins_cmap_split_business', ['ins_cmap_business 10%', 'ins_cmap_individual 90%']],
			['language', 'ins_cmap_split_language', ['বাংলা 60%', 'English 40%']],
			['sign_in', 'ins_cmap_split_sign_in', ['ins_cmap_sign_google 50%', 'ins_cmap_sign_email_code 50%']],
		]);
		const [newOrBack] = side.splits;
		expect(newOrBack?.parts[0]).toEqual({
			key: 'new',
			text: 'ins_cmap_new 60%',
			share: 60,
			colour: t.s[0],
			ink: inkOn(t.s[0] as string),
		});
		expect(side.splits[2]?.parts.map((part) => part.colour)).toEqual([t.s[4], t.s[0]]);
		expect(side.countries).toEqual([]);
		expect(side.cities).toEqual(['Kolkata', 'Howrah']);
		expect(side.say).toBe('ins_cmap_say_language {"name":"West Bengal","language":"বাংলা"}');
	});

	it('leaves out a part nobody is in, and colours every way of signing in and every language', () => {
		const side = sideOf(
			t,
			w,
			'en',
			{
				...tile('MH'),
				place: place({
					customers: 4,
					returning: 0,
					business: 4,
					languages: [
						{ code: 'en', customers: 2 },
						{ code: 'hi', customers: 1 },
						{ code: 'ta', customers: 1 },
					],
					signIns: [
						{ method: 'facebook', customers: 1 },
						{ method: 'password', customers: 1 },
						{ method: 'none', customers: 2 },
					],
				}),
			},
			[],
		);
		expect(side.splits[0]?.parts.map((part) => part.key)).toEqual(['new']);
		expect(side.splits[1]?.parts.map((part) => part.key)).toEqual(['business']);
		expect(side.splits[2]?.parts.map((part) => [part.text, part.colour])).toEqual([
			['English 50%', t.s[0]],
			['हिन्दी 25%', t.s[6]],
			['தமிழ் 25%', t.s[7]],
		]);
		expect(side.splits[3]?.parts.map((part) => part.colour)).toEqual([t.s[0], t.s[1], t.ghost]);
	});

	it('puts বাংলা first in the language split, whichever has more customers', () => {
		const side = sideOf(
			t,
			w,
			'en',
			{
				...tile('MH'),
				place: place({
					languages: [
						{ code: 'en', customers: 9 },
						{ code: 'bn', customers: 1 },
					],
				}),
			},
			[],
		);
		expect(side.splits[2]?.parts.map((part) => [part.text, part.colour])).toEqual([
			['বাংলা 10%', t.s[4]],
			['English 90%', t.s[0]],
		]);
	});

	it('opens the countries on the Abroad tile', () => {
		const side = sideOf(t, w, 'en', tile('abroad'), answer().countries);
		expect(side.countries).toEqual([
			{ code: 'GB', text: 'United Kingdom 2' },
			{ code: 'US', text: 'United States 1' },
		]);
		expect(side.cities).toEqual(['London']);
		expect(side.say).toBe('ins_cmap_say_once_abroad {"name":"ins_cmap_abroad"}');
	});
});

describe('sentenceOf', () => {
	const say = (over: Partial<InsightCustomerMapPlace>, abroad = false) =>
		sentenceOf(w, place({ languages: [], ...over }), 'Tripura', abroad).split(' ')[0];

	it('picks one fixed sentence from the numbers, in the order drawn', () => {
		expect(say({ returning: 3 })).toBe('ins_cmap_say_once');
		expect(say({ returning: 4, languages: [{ code: 'bn', customers: 5 }] })).toBe('ins_cmap_say_language');
		expect(say({ returning: 4, business: 2 })).toBe('ins_cmap_say_business');
		expect(say({ returning: 4, business: 1 })).toBe('ins_cmap_say_well');
		expect(say({ returning: 4, business: 1 }, true)).toBe('ins_cmap_say_well_abroad');
	});
});
