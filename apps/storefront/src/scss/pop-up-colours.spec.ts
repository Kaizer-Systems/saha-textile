import { resolve } from 'node:path';

import { compile } from 'sass';
import { describe, expect, it } from 'vitest';

/*
 * In dark mode a pop-up list (the phone buy bar's colours, "Share it") has a dark ground under its light words, each at
 * least 4.5:1 (WCAG AA; developer, 2 Jan 2027). Bootstrap's own ground is white, where white words can't be read.
 */

const dark = compile(resolve(__dirname, 'shop-dark.scss'), {
	logger: { warn: () => undefined, debug: () => undefined },
}).css;
const rule = (selector: string): Record<string, string> =>
	Object.fromEntries(
		dark
			.split(new RegExp(`(?:^|\\n)${selector.replace(/\./g, '\\.')} \\{`))
			.slice(1)
			.flatMap((part) => [...(part.split('\n}')[0] as string).matchAll(/(--[\w-]+): ([^;]+);/g)])
			.map((found) => [found[1], found[2]]),
	);

/** The brightness of a colour the shop names, written as `var(--st-…)` or as a hex code. */
const brightness = (value: string): number => {
	const hex = /^var\((--[\w-]+)\)$/.exec(value) ? rule('html.dark')[value.slice(4, -1)] : value;
	return (hex?.slice(1).match(/../g) ?? [])
		.map((part) => parseInt(part, 16) / 255)
		.map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4))
		.reduce((sum, part, at) => sum + part * ([0.2126, 0.7152, 0.0722][at] as number), 0);
};

describe('the shop’s pop-up lists in dark mode', () => {
	const popup = rule('html.dark .popover');

	it.each([
		['a colour’s name and the title "Share it"', popup['--bs-popover-body-color']],
		['how many are left', 'var(--st-text-muted)'],
		['a sold-out colour', 'var(--st-text-unavailable)'],
		['the apps to share with', 'var(--st-text-body)'],
	])('%s can be read on its ground', (_, ink) => {
		const ground = brightness(popup['--bs-popover-bg'] as string);
		expect((brightness(ink as string) + 0.05) / (ground + 0.05)).toBeGreaterThanOrEqual(4.5);
	});
});
