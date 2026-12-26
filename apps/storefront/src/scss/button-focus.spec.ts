import { resolve } from 'node:path';

import { compile } from 'sass';
import { describe, expect, it } from 'vitest';

/**
 * Bootstrap draws a button reached with the Tab key in its `hover` colours, which the shop's own kinds never named. So
 * Buy now lost its fill and stood in white words on a white page, and nothing showed where a person without a mouse
 * was. This reads the compiled theme, because that is what a shopper's browser gets.
 */
describe('a button reached with the Tab key', () => {
	const compiled = (file: string) =>
		compile(resolve(__dirname, file), {
			loadPaths: [resolve(__dirname, '../../node_modules')],
			quietDeps: true,
			logger: { warn: () => undefined, debug: () => undefined },
		}).css;
	const light = compiled('app.scss');
	const dark = compiled('dark.scss');

	const declaration = (css: string, selector: string, property: string) => {
		const from = css.indexOf(`\n${selector} {`);
		const block = from < 0 ? '' : css.slice(css.indexOf('{', from) + 1, css.indexOf('}', from));
		return new RegExp(`(?:^|\\s)${property}: ([^;]+);`).exec(block)?.[1];
	};

	it('wears the ring the shop’s options wear', () => {
		expect(declaration(light, '.btn:focus-visible', 'outline')).toBe('2px solid var(--st-accent-text)');
		expect(declaration(light, '.btn:focus-visible', 'outline-offset')).toBe('2px');
		// The bar of the open bag has the shop colour itself.
		expect(declaration(light, '.item-section .item-button:focus-visible', 'outline-color')).toBe('#ffffff');
	});

	it.each([
		['.btn.bg-theme', 'background-color', 'var(--theme-color)'],
		['.st-measure-btn', 'border-color', 'var(--theme-color)'],
		['.st-measure-btn', 'background-color', 'var(--st-surface)'],
		['.st-measure-btn', 'color', 'var(--theme-color)'],
		['.btn-theme-outline', 'border-color', 'var(--theme-color)'],
		['.btn-theme-outline', 'color', 'var(--theme-color)'],
	])('%s keeps its %s, unless the cursor is over it', (kind, property, value) => {
		expect(declaration(light, `${kind}:focus-visible:not(:hover)`, property)).toBe(value);
	});

	it('keeps the fill and the white words of a sheet’s saving button, under the cursor too', () => {
		const both = '.st-sheet-save:hover, .st-sheet-save:focus-visible';
		expect(declaration(light, both, 'background-color')).toBe('var(--theme-color)');
		expect(declaration(light, both, 'color')).toBe('#fff');
	});

	it('keeps the red button’s words white in dark mode too', () => {
		expect(declaration(light, '.btn-animation:focus-visible', 'color')).toBe('#ffffff !important');
		expect(declaration(dark, '.dark .btn-animation:focus-visible', 'color')).toBe('#ffffff !important');
	});
});
