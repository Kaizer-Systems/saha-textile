import { afterEach, describe, expect, it } from 'vitest';

import { applyThemeColor, restoreThemeColor } from './theme-color';
import { deepShade } from './theme-shades';

const variable = () => document.documentElement.style.getPropertyValue('--theme-color');
const deep = () => document.documentElement.style.getPropertyValue('--theme-deep');
const clear = () => {
	document.documentElement.style.removeProperty('--theme-color');
	document.documentElement.style.removeProperty('--theme-deep');
};

afterEach(() => {
	clear();
	localStorage.clear();
});

describe('admin theme colour', () => {
	it('sets the theme variable and remembers it for the next start', () => {
		applyThemeColor(document, '#7b3fa0');
		expect(variable()).toBe('#7b3fa0');
		clear();
		restoreThemeColor(document);
		expect(variable()).toBe('#7b3fa0');
	});

	it('sets the deep shade with the colour, at start and on every change (BD-TOAST)', () => {
		applyThemeColor(document, '#0da487');
		expect(deep()).toBe('#096e5a');
		applyThemeColor(document, '#f5d000');
		expect(deep()).toBe(deepShade('#f5d000'));
		clear();
		restoreThemeColor(document);
		expect(deep()).toBe(deepShade('#f5d000'));
	});

	it('leaves the stylesheet’s own colour on a first visit, with nothing saved', () => {
		restoreThemeColor(document);
		expect([variable(), deep()]).toEqual(['', '']);
	});

	it('ignores anything that is not a colour', () => {
		applyThemeColor(document, 'red; background: url(x)');
		applyThemeColor(document, undefined);
		expect(variable()).toBe('');
		expect(deep()).toBe('');
		localStorage.setItem('st_admin_theme_color', 'nonsense');
		restoreThemeColor(document);
		expect(variable()).toBe('');
	});

	it('still applies when the browser refuses storage', () => {
		const page = {
			documentElement: document.documentElement,
			defaultView: {
				localStorage: {
					setItem: () => {
						throw new Error('denied');
					},
					getItem: () => {
						throw new Error('denied');
					},
				},
			},
		} as unknown as Document;
		applyThemeColor(page, '#112233');
		expect(variable()).toBe('#112233');
		expect(deep()).toBe('#112233');
		restoreThemeColor(page);
		expect(variable()).toBe('#112233');
	});
});
