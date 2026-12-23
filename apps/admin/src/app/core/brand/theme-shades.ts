/**
 * Shades of a colour that must carry white words, and the WCAG maths that checks them (owner, 22 Dec 2026, brief
 * "Dropdowns, alerts and screen polish", BD-TOAST: "Darker shades of the same hues, so every line passes 4.5:1").
 *
 * Kept apart from the rest of the admin's colour code on purpose: `theme-color.ts` runs before the app starts
 * (`main.ts`), so whatever it imports loads on every page.
 */

/** WCAG AA for normal-size text. */
export const AA_TEXT = 4.5;

/**
 * The faintest white words the admin draws on a theme fill: a toast's "Who can fix it" line, at 80% strength
 * (`.toast-who` in `public/assets/scss/base/_reset.scss`; the toast colour spec checks that the two agree).
 */
export const FAINTEST_WHITE = 0.8;

const WHITE = '#ffffff';

type Rgb = [number, number, number];

/** `#rrggbb` as its three channels, 0 to 255. */
export function channels(hex: string): Rgb {
	const value = Number.parseInt(hex.slice(1), 16);
	return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

const toHex = (rgb: number[]): string => `#${rgb.map((c) => c.toString(16).padStart(2, '0')).join('')}`;

/** `percent` of the colour and the rest black, in whole channels: CSS `color-mix(in srgb, <hex> <percent>%, #000)`. */
export function mixWithBlack(hex: string, percent: number): string {
	return toHex(channels(hex).map((c) => Math.round((c * percent) / 100)));
}

/** `ink` drawn at `strength` (its opacity, 0 to 1) over `ground`, as the browser paints it: whole channels. */
export function over(ink: string, ground: string, strength: number): string {
	const back = channels(ground);
	return toHex(channels(ink).map((c, i) => Math.round(c * strength + (back[i] as number) * (1 - strength))));
}

/** WCAG relative luminance of `#rrggbb` (0 for black, 1 for white). */
export function luminance(hex: string): number {
	const [r, g, b] = channels(hex).map((value) => {
		const c = value / 255;
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	}) as Rgb;
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast of two `#rrggbb` colours, 1 to 21. */
export function contrast(a: string, b: string): number {
	const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
	return (light + 0.05) / (dark + 0.05);
}

/** True when white words at the faintest strength the admin uses still reach AA on `fill`. */
const carriesWhiteWords = (fill: string): boolean => contrast(over(WHITE, fill, FAINTEST_WHITE), fill) >= AA_TEXT;

/**
 * The colour deep enough to carry white words at every strength the admin draws them on it: the lightest mix of the
 * colour with black, in whole-percent steps down from the colour itself, on which white words at 80% strength still
 * reach 4.5:1 (full-strength words then reach more, and the shade reads as text on white just as well). The hue stays
 * the same. The default theme colour #0da487 gives #096e5a (67%), the shade the owner approved; a colour already deep
 * enough comes back as it is, and every colour passes by 0% (black), so the search always ends.
 */
export function deepShade(hex: string): string {
	let percent = 100;
	while (!carriesWhiteWords(mixWithBlack(hex, percent))) percent--;
	return mixWithBlack(hex, percent);
}
