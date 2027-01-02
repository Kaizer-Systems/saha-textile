import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
	AA_TEXT,
	FAINTEST_WHITE,
	channels,
	contrast,
	deepShade,
	luminance,
	mixWithBlack,
	over,
} from '../../../core/brand/theme-shades';

/*
 * Every line of every toast reaches WCAG AA (4.5:1) in light and dark mode (owner, 22 Dec 2026, brief "Dropdowns,
 * alerts and screen polish", BD-TOAST: "Darker shades of the same hues, so every line passes 4.5:1"). The colours are
 * read from the stylesheet itself (base/_reset.scss and the named admin colours), so a later change to a toast colour
 * that breaks a line fails here.
 */

const appRoot = resolve(__dirname, '../../../../..');
/** A stylesheet as it is written, with each value it takes from a list of its own (`#{map-get($list, 'name')}`) filled in. */
const scss = (path: string) => {
	const text = readFileSync(resolve(appRoot, 'public/assets/scss', path), 'utf8');
	return text.replace(/#\{map-get\((\$[\w-]+), '([\w-]+)'\)\}/g, (taken: string, list: string, name: string) => {
		const [, entries = ''] = text.split(`\n${list}: (`);
		return new RegExp(`'${name}':\\s*([^,]+),`).exec(entries.split(');')[0] ?? '')?.[1] ?? taken;
	});
};

/** The inside of the first `{ … }` after `head` in `text`, its braces matched. */
function block(text: string, head: RegExp): string {
	const at = text.search(head);
	if (at < 0) throw new Error(`no block ${head}`);
	const open = text.indexOf('{', at);
	let depth = 0;
	for (let i = open; i < text.length; i++) {
		if (text[i] === '{') depth++;
		if (text[i] === '}' && --depth === 0) return text.slice(open + 1, i);
	}
	throw new Error(`unclosed block ${head}`);
}

/** A block's own custom properties (not those of the blocks inside it), comments left out. */
function customProperties(body: string): Record<string, string> {
	let depth = 0;
	let own = '';
	for (const character of body.replace(/(^|\s)\/\/[^\n]*/g, '$1')) {
		if (character === '{') depth++;
		else if (character === '}') depth--;
		else if (depth === 0) own += character;
	}
	return Object.fromEntries(
		[...own.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1] as string, (m[2] ?? '').trim()]),
	);
}

const reset = scss('base/_reset.scss');
const lightToasts = block(reset, /^#toast-container \{/m);
const darkToasts = block(reset, /^body\.dark-only #toast-container \{/m);
const KINDS = ['success', 'error', 'warning', 'info'] as const;
type Kind = (typeof KINDS)[number];
type Mode = 'light' | 'dark';
const rules = (section: string) => ({
	base: customProperties(block(section, /> \.ngx-toastr \{/)),
	kinds: Object.fromEntries(
		KINDS.map((kind) => [kind, customProperties(block(section, new RegExp(`> \\.toast-${kind} \\{`)))]),
	) as Record<Kind, Record<string, string>>,
});
const light = rules(lightToasts);
const dark = rules(darkToasts);
/** The "Who can fix it" line's strength. */
const whoStrength = Number(
	/opacity:\s*([\d.]+)/.exec(block(block(lightToasts, /> \.ngx-toastr \{/), /\.toast-who \{/))?.[1],
);

const DEFAULT_THEME = customProperties(block(scss('utils/_variables.scss'), /^:root \{/m))['--theme-color'] as string;
const namedLight = customProperties(block(scss('utils/_admin-colours.scss'), /^:root \{/m));
const namedDark = customProperties(block(scss('themes/_dark-colours.scss'), /^body\.dark-only \{/m));

/** What paints `--theme-deep`: the stylesheet's fallback before the app starts, then the app's shade of the colour. */
type Deep = 'stylesheet' | 'app';

/** A colour as written in the stylesheet, worked out the way the browser does for the forms the toasts use. */
function colour(value: string, scope: Record<string, string>): string {
	const written = value.trim().toLowerCase();
	if (/^#[0-9a-f]{6}$/.test(written)) return written;
	if (/^#[0-9a-f]{3}$/.test(written)) return `#${[...written.slice(1)].map((c) => c + c).join('')}`;
	const mix = /^color-mix\(in srgb, (.+) (\d+)%, #000\)$/.exec(written);
	if (mix) return mixWithBlack(colour(mix[1] as string, scope), Number(mix[2]));
	const name = /^var\((--[\w-]+)\)$/.exec(written)?.[1];
	if (name && scope[name]) return colour(scope[name] as string, scope);
	throw new Error(`cannot work out the colour ${value}`);
}

/** Each line of one toast, with the colour it is painted in and the colour behind it. */
function toastLines(kind: Kind, mode: Mode, theme: string, deep: Deep) {
	const scope: Record<string, string> = {
		...(mode === 'light' ? namedLight : { ...namedLight, ...namedDark }),
		'--theme-color': theme,
		...(deep === 'app' ? { '--theme-deep': deepShade(theme) } : {}),
		...light.base,
		...light.kinds[kind],
		...(mode === 'dark' ? { ...dark.base, ...dark.kinds[kind] } : {}),
	};
	const paint = (name: string) => colour(scope[name] as string, scope);
	const ground = paint('--toast-fill');
	const text = paint('--toast-text');
	// `inherit` in a custom property leaves it unset, so the line takes the toast's own text colour.
	const own = (name: string) => (scope[name] === 'inherit' ? text : paint(name));
	return {
		ground,
		lines: [
			{ line: 'title and words', ink: text },
			{ line: 'who can fix it', ink: over(text, ground, whoStrength) },
			{ line: 'fix link and action', ink: own('--toast-link') },
			{ line: 'close ×', ink: over(own('--toast-close'), ground, Number(scope['--toast-close-opacity'])) },
		],
	};
}

const measured = (kind: Kind, mode: Mode, theme: string, deep: Deep) => {
	const { ground, lines } = toastLines(kind, mode, theme, deep);
	return lines.map(({ line, ink }) => ({ line, ink, ground, ratio: contrast(ink, ground) }));
};

/** Brand Kit colours a tenant might pick, light ones included, plus a coarse sweep of the whole colour cube. */
const STEPS = ['00', '33', '66', '99', 'cc', 'ff'];
const BRAND_COLOURS = [
	DEFAULT_THEME,
	'#417394',
	'#7b3fa0',
	'#ed1f24',
	'#f5d000',
	'#ff6600',
	'#e91e63',
	'#00bcd4',
	'#8bc34a',
	'#112233',
	...STEPS.flatMap((r) => STEPS.flatMap((g) => STEPS.map((b) => `#${r}${g}${b}`))),
];

const passes = (fill: string) => contrast(over('#ffffff', fill, FAINTEST_WHITE), fill) >= AA_TEXT;

describe('WCAG maths', () => {
	it('measures luminance and contrast as WCAG does', () => {
		expect(channels('#0da487')).toEqual([13, 164, 135]);
		expect(luminance('#ffffff')).toBeCloseTo(1, 10);
		expect(luminance('#000000')).toBe(0);
		expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 10);
		expect(contrast('#ffffff', '#777777')).toBeCloseTo(4.48, 2);
		expect(contrast('#777777', '#ffffff')).toBe(contrast('#ffffff', '#777777'));
	});

	it('mixes with black and paints at a strength in whole channels, as the browser does', () => {
		expect(mixWithBlack('#0da487', 100)).toBe('#0da487');
		expect(mixWithBlack('#0da487', 67)).toBe('#096e5a');
		expect(mixWithBlack('#0da487', 0)).toBe('#000000');
		expect(over('#ffffff', '#000000', 0.8)).toBe('#cccccc');
		expect(over('#ffffff', '#b92323', 0.8)).toBe('#f1d3d3');
	});
});

describe('the deep shade of the theme colour (BD-TOAST)', () => {
	it('gives the approved #096e5a for the default theme colour', () => {
		expect(DEFAULT_THEME).toBe('#0da487');
		expect(deepShade(DEFAULT_THEME)).toBe('#096e5a');
	});

	it('is the lightest whole-percent mix with black that carries white words at 80%, for any colour', () => {
		for (const hex of BRAND_COLOURS) {
			const shade = deepShade(hex);
			expect(passes(shade), `${hex} → ${shade}`).toBe(true);
			let percent = 100;
			while (mixWithBlack(hex, percent) !== shade) percent--;
			if (percent < 100) expect(passes(mixWithBlack(hex, percent + 1)), `${hex} one step lighter`).toBe(false);
		}
	});

	it('leaves a colour already deep enough as it is, and black stays black', () => {
		expect(deepShade('#112233')).toBe('#112233');
		expect(deepShade('#000000')).toBe('#000000');
		expect(passes(deepShade('#ffffff'))).toBe(true);
	});

	it('uses the same faintest strength as the "Who can fix it" line', () => {
		expect(whoStrength).toBe(FAINTEST_WHITE);
	});

	it('the stylesheet fallback, used before the app starts, is the same shade for the default colour', () => {
		expect(colour(namedLight['--theme-deep'] as string, { '--theme-color': DEFAULT_THEME })).toBe(
			deepShade(DEFAULT_THEME),
		);
	});
});

describe('every toast line reaches 4.5:1', () => {
	it('draws all four kinds in both modes', () => {
		for (const mode of [light, dark]) expect(Object.keys(mode.kinds)).toEqual([...KINDS]);
	});

	for (const mode of ['light', 'dark'] as const) {
		for (const kind of KINDS) {
			it(`${kind}, ${mode} mode, today's theme colour, before and after the app sets its shade`, () => {
				for (const deep of ['stylesheet', 'app'] as const) {
					for (const { line, ink, ground, ratio } of measured(kind, mode, DEFAULT_THEME, deep)) {
						expect(ratio, `${line}: ${ink} on ${ground}`).toBeGreaterThanOrEqual(AA_TEXT);
					}
				}
			});

			it(`${kind}, ${mode} mode, with any Brand Kit colour`, () => {
				for (const theme of BRAND_COLOURS) {
					for (const { line, ink, ground, ratio } of measured(kind, mode, theme, 'app')) {
						expect(ratio, `${theme}, ${line}: ${ink} on ${ground}`).toBeGreaterThanOrEqual(AA_TEXT);
					}
				}
			});
		}
	}

	it('fills light-mode toasts in the approved shades and keeps the drawn edges in dark mode', () => {
		const fill = (kind: Kind, theme = DEFAULT_THEME) => toastLines(kind, 'light', theme, 'app').ground;
		expect(fill('success')).toBe('#096e5a');
		expect(fill('success', '#7b3fa0')).toBe(deepShade('#7b3fa0'));
		expect(fill('error')).toBe('#b92323');
		expect(fill('warning')).toBe('#f4b52a');
		expect(fill('info')).toBe('#03679e');
		expect(toastLines('success', 'dark', DEFAULT_THEME, 'app').ground).toBe('#ffffff');
		expect(colour(dark.kinds.success['--toast-side'] as string, { '--theme-color': '#7b3fa0' })).toBe('#7b3fa0');
	});

	it('cannot read a colour form the toasts do not use', () => {
		expect(() => colour('rgb(1 2 3)', {})).toThrow('cannot work out');
		expect(() => colour('var(--nothing)', {})).toThrow('cannot work out');
		expect(() => block('a {}', /^b \{/)).toThrow('no block');
		expect(() => block('a { b {}', /^a \{/)).toThrow('unclosed block');
	});
});
