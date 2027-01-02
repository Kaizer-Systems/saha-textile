import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { NAMED_COLOURS, type WordIn, nameOfColours } from './colour-names';

const WORDS: Record<string, Record<string, string>> = Object.fromEntries(
	['en', 'bn'].map((locale) => [
		locale,
		JSON.parse(readFileSync(`public/assets/i18n/${locale}.json`, 'utf8')) as Record<string, string>,
	]),
);
const word: WordIn = (key, params, locale) =>
	WORDS[locale]?.[key]?.replace(/\{\{(\w+)\}\}/g, (_, name: string) => params[name] as string);

const both = (colours: string[], others: Parameters<typeof nameOfColours>[1] = []) => [
	nameOfColours(colours, others, 'en', word),
	nameOfColours(colours, others, 'bn', word),
];

describe('the name a value’s colours propose', () => {
	it('is one word for one colour, in each language', () => {
		expect(both(['#000000'])).toEqual(['Black', 'কালো']);
		expect(both(['#ffffff'])).toEqual(['White', 'সাদা']);
	});

	it('has a word in both languages for every colour it knows, and each colour is the nearest to itself', () => {
		const english = Object.values(NAMED_COLOURS).map((hex) => both([hex]));
		expect(english.flat().filter((name) => !name)).toEqual([]);
		expect(new Set(english.map(([name]) => name)).size).toBe(Object.keys(NAMED_COLOURS).length);
	});

	it('joins two to four colours in the order of the circle, as each language writes it', () => {
		expect(both(['#000000', '#2e7d32'])).toEqual(['Black and green', 'কালো ও সবুজ']);
		expect(both(['#2e7d32', '#000000'])).toEqual(['Green and black', 'সবুজ ও কালো']);
		expect(both(['#000000', '#2e7d32', '#d32f2f'])).toEqual(['Black, green and red', 'কালো, সবুজ ও লাল']);
		expect(both(['#000000', '#2e7d32', '#d32f2f', '#87ceeb'])).toEqual([
			'Black, green, red and sky blue',
			'কালো, সবুজ, লাল ও আকাশি',
		]);
	});

	it('calls a colour beside the known ones by the nearest to the eye', () => {
		expect(both(['#0a0a0a'])[0]).toBe('Black');
		expect(both(['#1b8a2f'])[0]).toBe('Green');
		expect(both(['#e02020'])[0]).toBe('Red');
		expect(both(['#fafafa', '#101010'])[0]).toBe('White and black');
	});

	it('takes the attribute’s own word for a colour that one of its values has, and only that one', () => {
		const own = [
			{ hex: '#0A0A0A', label: { en: 'Kajal', bn: 'কাজল' } },
			{ hex: '#2e7d32', moreHex: ['#000000'], label: { en: 'Forest and night' } },
		];
		expect(both(['#0a0a0a', '#2e7d32'], own)).toEqual(['Kajal and green', 'কাজল ও সবুজ']);
	});

	it('proposes nothing in a language that misses a word, so that no name is half written', () => {
		const own = [{ hex: '#0a0a0a', label: { en: 'Kajal', bn: ' ' } }];
		expect(both(['#0a0a0a', '#2e7d32'], own)).toEqual(['Kajal and green', undefined]);
		expect(both(['#2e7d32', '#0a0a0a'], [{ hex: '#0a0a0a', label: { en: 'Kajal' } }])[1]).toBeUndefined();
		expect(nameOfColours(['#000000'], [], 'hi', word)).toBeUndefined();
	});
});
