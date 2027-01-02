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

	describe('a colour without a hue never gets a hue’s name', () => {
		const names = (colours: string) => [...new Set(colours.split(' ').map((hex) => both([hex])[0]))];

		it('calls the near blacks black, a charcoal and a hint of colour included', () => {
			expect(names('#0a0a0a #111111 #1b1b1b #222222 #2b2b2b #333333 #404040 #4c4c4c')).toEqual(['Black']);
			expect(names('#1b1b1f #141e1a #1a2421 #101820 #1c1917 #28282b #353839 #36454f')).toEqual(['Black']);
		});

		it('calls the greys grey or silver, cool and warm ones included', () => {
			expect(names('#555555 #696969 #808080 #9a9a9a #a9a9a9')).toEqual(['Grey']);
			expect(names('#54585a #5a5a6e #615e5c #6b7280 #4b5563 #7d7a75 #848482 #708090')).toEqual(['Grey']);
			expect(names('#b0b0b0 #c8c8c8 #d3d3d3 #dcdcdc #bfb9b0')).toEqual(['Silver']);
		});

		it('calls the near whites white', () => {
			expect(names('#e6e6e6 #eeeeee #f0f0f0 #f5f5f5 #fafafa')).toEqual(['White']);
			expect(names('#fffafa #f8f8ff #f0f8ff #f5fffa #faf9f6 #fffff0')).toEqual(['White']);
		});

		it('holds for every grey there is, and for each with a hint of red, green or blue', () => {
			const two = (part: number) => part.toString(16).padStart(2, '0');
			const all = Array.from({ length: 252 }, (_, level) =>
				[
					[0, 0, 0],
					[4, 0, 0],
					[0, 4, 0],
					[0, 0, 4],
					[4, 4, 0],
					[0, 4, 4],
					[4, 0, 4],
				].map((hint) => `#${hint.map((more) => two(level + more)).join('')}`),
			).flat();
			expect(names(all.join(' ')).sort()).toEqual(['Black', 'Grey', 'Silver', 'White']);
		});

		it('leaves the dark and the pale hues their own names', () => {
			expect(names('#0a3d2f #123524 #1b3022')).toEqual(['Bottle green']);
			expect(names('#00203f #191970 #000080')).toEqual(['Navy blue']);
			expect(names('#4b0000')).toEqual(['Maroon']);
			expect(names('#5c4033')).toEqual(['Brown']);
			expect(names('#faf0e6 #fdf5e6 #fff8e7 #f5f5dc')).toEqual(['Cream']);
			expect(names('#e6d3b3')).toEqual(['Beige']);
		});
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
