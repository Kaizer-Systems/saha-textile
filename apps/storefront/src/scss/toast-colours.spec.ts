import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { compile } from 'sass';
import { describe, expect, it } from 'vitest';

/*
 * Every line of every toast reaches WCAG AA (4.5:1) in light and dark mode, as in the admin (owner, 22 Dec 2026,
 * BD-TOAST; for the shop: developer, 2 Jan 2027, small brief, item 1). Light mode is read from the compiled theme,
 * because that is what a shopper's browser gets; dark mode from the shop's own dark rules.
 */

const root = resolve(__dirname, '../..');
const light = compile(resolve(__dirname, 'app.scss'), {
	loadPaths: [resolve(root, 'node_modules')],
	quietDeps: true,
	logger: { warn: () => undefined, debug: () => undefined },
}).css;
const dark = compile(resolve(__dirname, 'shop-dark.scss'), {
	logger: { warn: () => undefined, debug: () => undefined },
}).css;

const KINDS = ['success', 'warning', 'error', 'info'] as const;
type Kind = (typeof KINDS)[number];

/** What one rule of a compiled stylesheet declares; empty when it isn't there. */
const declared = (css: string, selector: string): Record<string, string> => {
	const block = css.split(`\n${selector} {`)[1]?.split('\n}')[0] ?? '';
	return Object.fromEntries(
		[...block.matchAll(/\n\s+([\w-]+): ([^;\n]+(?:;(?!\n)[^;\n]*)*);/g)].map((m) => [m[1], m[2]]),
	);
};
const toast = (kind: Kind, mode: 'light' | 'dark'): Record<string, string> => ({
	...declared(light, '#toast-container > .ngx-toastr'),
	...declared(light, `#toast-container > .toast-${kind}`),
	...(mode === 'dark' ? declared(dark, 'html.dark #toast-container > .ngx-toastr') : {}),
	...(mode === 'dark' ? declared(dark, `html.dark #toast-container > .toast-${kind}`) : {}),
});

/** A colour as the toasts write it, `var()` followed, as red, green and blue. */
function colour(value: string, scope: Record<string, string>): number[] {
	const name = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
	if (name) return colour(scope[name] as string, scope);
	const hex = value.slice(1);
	return (hex.length === 3 ? [...hex].map((c) => c + c) : (hex.match(/../g) as string[])).map((c) => parseInt(c, 16));
}
const luminance = (rgb: number[]) =>
	rgb
		.map((c) => c / 255)
		.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
		.reduce((sum, c, i) => sum + c * ([0.2126, 0.7152, 0.0722][i] as number), 0);
const contrast = (a: number[], b: number[]) => {
	const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
	return (high + 0.05) / (low + 0.05);
};
const over = (ink: number[], ground: number[], strength: number) =>
	ink.map((c, i) => c * strength + (ground[i] as number) * (1 - strength));

describe('the shop’s toasts', () => {
	for (const mode of ['light', 'dark'] as const) {
		it.each(KINDS)(`${mode} mode, %s: its words and its × reach 4.5:1`, (kind) => {
			const scope = toast(kind, mode);
			const ground = colour(scope['--toast-fill'] as string, scope);
			const words = colour(scope['--toast-text'] as string, scope);
			// `inherit` in a custom property leaves it unset, so the × takes the toast's own text colour.
			const close =
				scope['--toast-close'] === 'inherit' ? words : colour(scope['--toast-close'] as string, scope);
			expect(contrast(words, ground)).toBeGreaterThanOrEqual(4.5);
			expect(
				contrast(over(close, ground, Number(scope['--toast-close-opacity'])), ground),
			).toBeGreaterThanOrEqual(4.5);
		});
	}

	it('are filled in the approved shades in light mode, and white cards with a coloured edge in dark mode', () => {
		const painted = (mode: 'light' | 'dark', name: string) =>
			KINDS.map((kind) => colour(toast(kind, mode)[name] as string, toast(kind, mode)).join());
		const shades = (...hexes: string[]) => hexes.map((hex) => colour(hex, {}).join());
		expect(painted('light', '--toast-fill')).toEqual(shades('#096e5a', '#f4b52a', '#b92323', '#03679e'));
		expect(painted('light', '--toast-side')).toEqual(painted('light', '--toast-fill'));
		expect(painted('dark', '--toast-fill')).toEqual(shades('#fff', '#fff', '#fff', '#fff'));
		expect(painted('dark', '--toast-side')).toEqual(shades('#0da487', '#e8a317', '#e03e3e', '#0369a1'));
	});

	it('look as the admin’s do: the two apps share no code, so the two stylesheets are compared', () => {
		const admin = readFileSync(resolve(root, '../admin/public/assets/scss/base/_reset.scss'), 'utf8');
		for (const mode of ['light', 'dark'] as const) {
			for (const kind of KINDS) expect(admin).toContain(`--toast-icon: ${toast(kind, mode)['--toast-icon']}`);
		}
		const box = declared(light, '#toast-container > .ngx-toastr');
		for (const name of ['width', 'padding', 'border-radius', 'background-position', 'box-shadow']) {
			expect(admin).toContain(`${name}: ${box[name]};`);
		}
	});
});
