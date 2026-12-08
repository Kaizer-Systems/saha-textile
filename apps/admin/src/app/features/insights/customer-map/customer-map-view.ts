import { languageName } from '@saha-textile/core-domain/languages';

import { type ChartTokens, inkOn, withAlpha } from '@core/insights/chart-tokens';
import { STATE_TILES } from '@core/insights/insights-constants';

import {
	base,
	count,
	countryName,
	escapeHtml,
	inr,
	nameIn,
	type Option,
	tip,
	tipRow,
	type Words,
} from '../charts/base';

import type { InsightCustomerMapPlace, InsightCustomerMapResponse, InsightSignInMethod } from '@saha-textile/contracts';

/**
 * The customer map's picture and side panel (Insights, Customers tab; approved brief section 12):
 * each State a tile on the same tile map as "Where orders come from", coloured by the measure picked,
 * with a dot sized by its customers, and Abroad as one more tile. Pure functions of the API's answer.
 */

/** What the tiles are coloured by. */
export type CmapMeasure = 'repeat' | 'bill' | 'business' | 'bangla';
export const CMAP_MEASURES: readonly CmapMeasure[] = ['repeat', 'bill', 'business', 'bangla'];

/** The language "Shop in বাংলা" counts. */
export const CMAP_LANGUAGE = 'bn';

/** Abroad's square on the tile map: the free one at the bottom right. */
export const ABROAD_TILE: readonly [number, number] = [8, 6];
/** Abroad's short name on its tile, as the approved picture draws it. */
export const ABROAD_CODE = 'AB';

/** One tile: a State in India, or Abroad. */
export interface CmapTile {
	key: string;
	/** The short name drawn on the tile. */
	code: string;
	name: string;
	x: number;
	y: number;
	abroad: boolean;
	place: InsightCustomerMapPlace;
}

/** A share in %, of whole customers (a tile always has at least one). */
const share = (part: number, whole: number) => (part / Math.max(1, whole)) * 100;

/** Customers of a place who shop in a language. */
const speaking = (place: InsightCustomerMapPlace, code: string) =>
	place.languages.find((language) => language.code === code)?.customers ?? 0;

/** A place's figure for a measure: a share in %, or the average bill in rupees. */
export function measureOf(place: InsightCustomerMapPlace, measure: CmapMeasure): number {
	switch (measure) {
		case 'repeat':
			return share(place.returning, place.customers);
		case 'bill':
			return place.sales / Math.max(1, place.orders);
		case 'business':
			return share(place.business, place.customers);
		case 'bangla':
			return share(speaking(place, CMAP_LANGUAGE), place.customers);
	}
}

export function measureText(measure: CmapMeasure, value: number): string {
	return measure === 'bill' ? inr(value) : `${Math.round(value)}%`;
}

/** The chip's name for a measure. */
export function measureName(w: Words, measure: CmapMeasure): string {
	return w(`ins_cmap_m_${measure}`, { language: languageName(CMAP_LANGUAGE) });
}

/** Every State with a square on the tile map, then Abroad. A State the map has no square for is left off, as on E9. */
export function tilesOf(data: InsightCustomerMapResponse, w: Words, lang: string): CmapTile[] {
	const states = data.states.flatMap((place): CmapTile[] => {
		const at = STATE_TILES[place.key];
		if (!at) return [];
		const [x, y] = at;
		return [
			{
				key: place.key,
				code: place.key,
				name: nameIn(place.label, lang) || place.key,
				x,
				y,
				abroad: false,
				place,
			},
		];
	});
	if (!data.abroad) return states;
	const [x, y] = ABROAD_TILE;
	return [
		...states,
		{ key: data.abroad.key, code: ABROAD_CODE, name: w('ins_cmap_abroad'), x, y, abroad: true, place: data.abroad },
	];
}

/** The tile opened first: the one with the most customers. */
export function firstTile(tiles: readonly CmapTile[]): string | null {
	return [...tiles].sort((a, b) => b.place.customers - a.place.customers)[0]?.key ?? null;
}

/** The lowest and highest figure on the map, at least 1 apart so one tile alone still has a colour. */
function bounds(tiles: readonly CmapTile[], measure: CmapMeasure): { lo: number; hi: number } {
	const values = tiles.map((tile) => measureOf(tile.place, measure));
	const lo = Math.min(...values);
	return { lo, hi: Math.max(lo + 1, ...values) };
}

/** The ramp colour for a figure: faint for the lowest, strong for the highest. */
function rampColour(t: ChartTokens, ratio: number): string {
	return t.q[Math.min(6, Math.round(Math.max(0, ratio) * 6))] as string;
}

/** The legend under the map: lowest, four steps of the ramp, highest. */
export function scaleOf(
	t: ChartTokens,
	tiles: readonly CmapTile[],
	measure: CmapMeasure,
): { lo: string; hi: string; steps: string[] } {
	const { lo, hi } = bounds(tiles, measure);
	return {
		lo: measureText(measure, lo),
		hi: measureText(measure, hi),
		steps: [0, 2, 4, 6].map((index) => t.q[index] as string),
	};
}

/** The map: square tiles coloured by the measure, the chosen one outlined, a dot for its customers. */
export function customerMapOption(
	t: ChartTokens,
	w: Words,
	tiles: readonly CmapTile[],
	measure: CmapMeasure,
	chosen: string | null,
	size: readonly [number, number],
): Option {
	const { lo, hi } = bounds(tiles, measure);
	const most = Math.max(...tiles.map((tile) => tile.place.customers));
	const [width, height] = size;
	const cell = Math.min(width / 9, height / 7);
	const fills = tiles.map((tile) => rampColour(t, (measureOf(tile.place, measure) - lo) / (hi - lo)));
	return base(t, {
		grid: { left: (width - cell * 9) / 2, top: (height - cell * 7) / 2, width: cell * 9, height: cell * 7 },
		tooltip: tip(t, {
			trigger: 'item',
			formatter: (p: { data: { full: string; text: string; customers: number } }) =>
				`<b>${escapeHtml(p.data.full)}</b>${tipRow(t.q[4] as string, measureName(w, measure), p.data.text)}${tipRow(t.ink2, w('ins_customers'), count(p.data.customers))}`,
		}),
		xAxis: { type: 'category', data: [0, 1, 2, 3, 4, 5, 6, 7, 8], show: false },
		yAxis: { type: 'category', data: [0, 1, 2, 3, 4, 5, 6], show: false, inverse: true },
		visualMap: { show: false, seriesIndex: 0, min: lo, max: hi, dimension: 2, inRange: { color: [...t.q] } },
		series: [
			{
				id: 'tiles',
				type: 'heatmap',
				data: tiles.map((tile, index) => {
					const value = measureOf(tile.place, measure);
					return {
						value: [tile.x, tile.y, value],
						name: tile.key,
						code: tile.code,
						full: tile.name,
						text: measureText(measure, value),
						customers: tile.place.customers,
						label: { color: inkOn(fills[index] as string) },
						itemStyle: chosen === tile.key ? { borderColor: t.ink, borderWidth: 3 } : undefined,
					};
				}),
				itemStyle: {
					borderColor: t.surface,
					borderWidth: Math.max(2, cell * 0.08),
					borderRadius: Math.max(3, cell * 0.14),
				},
				label: {
					show: true,
					position: 'insideTopLeft',
					distance: Math.max(3, cell * 0.12),
					formatter: (p: { data: { code: string } }) => p.data.code,
					fontSize: Math.max(8, Math.min(12, cell * 0.22)),
					fontWeight: 700,
				},
				emphasis: { itemStyle: { borderColor: t.ink, borderWidth: 2 } },
			},
			{
				id: 'dots',
				type: 'scatter',
				silent: true,
				symbolOffset: [0, cell * 0.14],
				data: tiles.map((tile, index) => ({
					value: [tile.x, tile.y],
					name: tile.key,
					symbolSize: (cell * (4 + 26 * Math.sqrt(tile.place.customers / most))) / 56,
					itemStyle: { color: withAlpha(inkOn(fills[index] as string), 0.8) },
				})),
			},
		],
	});
}

/** One part of a split bar. */
export interface CmapPart {
	key: string;
	text: string;
	share: number;
	colour: string;
	ink: string;
}

export interface CmapSplit {
	key: 'new' | 'business' | 'language' | 'sign_in';
	label: string;
	parts: CmapPart[];
}

/** What the side panel shows for the tile picked. */
export interface CmapSide {
	key: string;
	name: string;
	sub: string;
	splits: CmapSplit[];
	countries: Array<{ code: string; text: string }>;
	cities: string[];
	say: string;
}

/** Fixed colours per part, from the eight series colours (slot numbers), so a part keeps its colour everywhere. */
const LANGUAGE_SLOT: Readonly<Record<string, number>> = { en: 0, bn: 4 };
const SIGN_IN_SLOT: Readonly<Record<Exclude<InsightSignInMethod, 'none'>, number>> = {
	google: 6,
	facebook: 0,
	password: 1,
	email_code: 2,
};

function part(key: string, label: string, customers: number, of: number, colour: string): CmapPart {
	const value = Math.round(share(customers, of));
	return { key, text: `${label} ${value}%`, share: value, colour, ink: inkOn(colour) };
}

/** A split's parts, leaving out the ones nobody is in. */
const kept = (parts: CmapPart[]) => parts.filter((item) => item.share > 0);

/**
 * The one sentence under the splits, written from the numbers with fixed sentences, like the
 * plain-words strip: few come back → a reason to come back; mostly বাংলা → write in বাংলা; many
 * businesses → keep their GST invoices handy; else they come back well.
 */
export function sentenceOf(w: Words, place: InsightCustomerMapPlace, name: string, abroad: boolean): string {
	const end = abroad ? '_abroad' : '';
	if (Math.round(measureOf(place, 'repeat')) < 32) return w(`ins_cmap_say_once${end}`, { name });
	if (Math.round(measureOf(place, 'bangla')) > 40)
		return w(`ins_cmap_say_language${end}`, { name, language: languageName(CMAP_LANGUAGE) });
	if (Math.round(measureOf(place, 'business')) > 18) return w(`ins_cmap_say_business${end}`, { name });
	return w(`ins_cmap_say_well${end}`, { name });
}

/** The side panel of a tile: its four splits, countries (Abroad), cities and sentence. */
export function sideOf(
	t: ChartTokens,
	w: Words,
	lang: string,
	tile: CmapTile,
	countries: InsightCustomerMapResponse['countries'],
): CmapSide {
	const place = tile.place;
	const all = place.customers;
	const slot = (index: number) => t.s[index] as string;
	// বাংলা first, then the others as the answer orders them: the split reads the same way on every tile.
	const languages = [
		...place.languages.filter((language) => language.code === CMAP_LANGUAGE),
		...place.languages.filter((language) => language.code !== CMAP_LANGUAGE),
	];
	return {
		key: tile.key,
		name: tile.name,
		sub: w('ins_cmap_sub', { customers: count(all), bill: inr(measureOf(place, 'bill')) }),
		splits: [
			{
				key: 'new',
				label: w('ins_cmap_split_new'),
				parts: kept([
					part('new', w('ins_cmap_new'), all - place.returning, all, slot(0)),
					part('back', w('ins_cmap_back'), place.returning, all, slot(2)),
				]),
			},
			{
				key: 'business',
				label: w('ins_cmap_split_business'),
				parts: kept([
					part('business', w('ins_cmap_business'), place.business, all, slot(3)),
					part('individual', w('ins_cmap_individual'), all - place.business, all, t.ghost),
				]),
			},
			{
				key: 'language',
				label: w('ins_cmap_split_language'),
				parts: kept(
					languages.map((language, index) =>
						part(
							language.code,
							languageName(language.code),
							language.customers,
							all,
							slot(LANGUAGE_SLOT[language.code] ?? 5 + (index % 3)),
						),
					),
				),
			},
			{
				key: 'sign_in',
				label: w('ins_cmap_split_sign_in'),
				parts: kept(
					place.signIns.map((way) =>
						part(
							way.method,
							w(`ins_cmap_sign_${way.method}`),
							way.customers,
							all,
							way.method === 'none' ? t.ghost : slot(SIGN_IN_SLOT[way.method]),
						),
					),
				),
			},
		],
		countries: tile.abroad
			? countries.map((country) => ({
					code: country.country,
					text: `${countryName(country.country, lang)} ${count(country.customers)}`,
				}))
			: [],
		cities: place.cities.map((city) => city.name),
		say: sentenceOf(w, place, tile.name, tile.abroad),
	};
}
