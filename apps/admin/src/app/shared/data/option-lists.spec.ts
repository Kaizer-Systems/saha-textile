import { describe, expect, it } from 'vitest';

import { countryCodes } from './country-code';
import * as homePage from './home-page';
import * as themeOption from './theme-option';

/** The fixed lists the theme's select boxes offer. */

const drawn = (flag: string) =>
	countryCodes
		.filter((option) => (option.data as { class: string }).class === flag)
		.map((option) => {
			const box = document.createElement('div');
			box.innerHTML = option.label;
			return {
				value: option.value,
				flag: box.querySelector('.country .iti-flag')?.classList.contains(flag),
				code: box.querySelector('.country .dial-code')?.textContent,
			};
		});

describe('the dial code list', () => {
	it('draws each country as its flag and its code, without the stray spaces some codes are kept with', () => {
		expect(drawn('ae')[0]).toEqual({ value: '971', flag: true, code: '+971' });
		// Kept as "+358 ".
		expect(drawn('ax')).toEqual([{ value: '358', flag: true, code: '+358' }]);
	});

	it('gives every entry a value, a flag and a code', () => {
		expect(countryCodes.length).toBeGreaterThan(200);
		for (const option of countryCodes) {
			const { class: flag } = option.data as { class: string };
			expect(option.value).toMatch(/^\d+$/);
			expect(drawn(flag).every((entry) => entry.flag && entry.code?.includes(String(entry.value)))).toBe(true);
		}
	});
});

describe('the option lists', () => {
	it.each([...Object.entries(homePage), ...Object.entries(themeOption)])(
		'%s offers each choice once, each with words to read',
		(_name, options) => {
			const list = options as unknown as { value: string; label?: string; name?: string }[];
			expect(list.length).toBeGreaterThan(1);
			expect(new Set(list.map((option) => option.value)).size).toBe(list.length);
			for (const option of list) expect(option.label ?? option.name).toMatch(/\S/);
		},
	);
});
