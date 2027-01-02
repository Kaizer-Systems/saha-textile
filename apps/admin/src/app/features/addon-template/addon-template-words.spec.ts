import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import bn from '../../../../public/assets/i18n/bn.json';
import en from '../../../../public/assets/i18n/en.json';

/** A measurement's boxes stand without a label of their own: the word inside each one says what goes there. */

const page = readFileSync('src/app/features/addon-template/addon-template.html', 'utf8');
const keys = [...page.matchAll(/\[placeholder\]="'(\w+)' \| transloco"/g)].map(([, key]) => key as string);

describe("the words in a measurement's number boxes", () => {
	it.each([
		['English', en, ['Minimum', 'Maximum', 'Step']],
		['বাংলা', bn, ['সর্বনিম্ন', 'সর্বোচ্চ', 'ধাপ']],
	])('names the smallest number, the largest and the step in %s', (_language, words, expected) => {
		expect(keys.map((key) => (words as unknown as Record<string, string>)[key])).toEqual(expected);
	});
});
