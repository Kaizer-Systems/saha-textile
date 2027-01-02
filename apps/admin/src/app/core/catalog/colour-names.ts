import type { AttributeDefinitionTerm } from '@saha-textile/contracts';

/**
 * The colours people call by a name, white and black first, as "+" offers them. A colour picked beside one of them is
 * called by the nearest, and one without a hue only by white, silver, grey or black. Each has its word in every language
 * file (`colour_name_black`).
 */
export const NAMED_COLOURS: Readonly<Record<string, string>> = {
	white: '#ffffff',
	black: '#000000',
	red: '#d32f2f',
	green: '#2e7d32',
	blue: '#1f4e96',
	yellow: '#fdd835',
	orange: '#f57c00',
	pink: '#f48fb1',
	purple: '#7b1fa2',
	brown: '#795548',
	grey: '#9e9e9e',
	maroon: '#800000',
	navy_blue: '#0b1f4b',
	sky_blue: '#87ceeb',
	turquoise: '#26c6c6',
	bottle_green: '#0b3d2e',
	olive: '#808000',
	mustard: '#c99a1a',
	gold: '#d4af37',
	silver: '#c0c0c0',
	cream: '#fff5dc',
	beige: '#d9c7a3',
	peach: '#ffcba4',
	magenta: '#c2185b',
	lavender: '#b39ddb',
};

/** One word of a language file, filled in; undefined while that language's words aren't there. */
export type WordIn = (key: string, params: Record<string, string>, locale: string) => string | undefined;

type Named = Pick<AttributeDefinitionTerm, 'hex' | 'moreHex' | 'label'>;

const parts = (hex: string): [number, number, number] => [
	Number.parseInt(hex.slice(1, 3), 16),
	Number.parseInt(hex.slice(3, 5), 16),
	Number.parseInt(hex.slice(5, 7), 16),
];

/** How far apart two colours look: nearer to the eye than plain distance, as it weighs red and blue by how red they are. */
function apart(one: string, other: string): number {
	const [r1, g1, b1] = parts(one);
	const [r2, g2, b2] = parts(other);
	const red = (r1 + r2) / 2;
	return (2 + red / 256) * (r1 - r2) ** 2 + 4 * (g1 - g2) ** 2 + (2 + (255 - red) / 256) * (b1 - b2) ** 2;
}

/**
 * Whether the eye sees no hue in a colour: a black, a grey or a white. Measured as CIELAB does, by how light the colour is
 * and how far it stands from the grey of that lightness. On a light colour a tint is seen sooner than on a dark one, so a
 * cream isn't a white, while a charcoal is still a black.
 */
function hueless(hex: string): boolean {
	const [r, g, b] = parts(hex).map((part) =>
		part > 10 ? ((part / 255 + 0.055) / 1.055) ** 2.4 : part / 255 / 12.92,
	) as [number, number, number];
	const seen = (light: number) => (light > 0.008856 ? Math.cbrt(light) : 7.787 * light + 16 / 116);
	const x = seen((0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047);
	const y = seen(0.2126729 * r + 0.7151522 * g + 0.072175 * b);
	const z = seen((0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883);
	const lightness = 116 * y - 16;
	return Math.hypot(500 * (x - y), 200 * (y - z)) <= (lightness > 70 ? 5 : 12.5);
}

/** A colour without a hue is called by the nearest name without one: plain distance puts #1b1b1b beside bottle green. */
function nearest(hex: string): string {
	const names = Object.entries(NAMED_COLOURS).filter((one) => !hueless(hex) || hueless(one[1]));
	return names.reduce((best, one) => (apart(hex, one[1]) < apart(hex, best[1]) ? one : best))[0];
}

const alike = (one: string, other: string | undefined): boolean => one.toLowerCase() === other?.toLowerCase();

/**
 * The name a value's colours propose in one language: "Black", "Black and green", "Black, green and red". A colour is
 * called what the attribute's own value of just that colour is called (`others`), else by the nearest named colour.
 * Nothing when a word is missing in that language.
 */
export function nameOfColours(
	colours: readonly string[],
	others: readonly Named[],
	locale: string,
	word: WordIn,
): string | undefined {
	const names = colours.map((hex, at) => {
		const own = others.find((value) => alike(hex, value.hex) && !value.moreHex);
		const name = own ? own.label[locale]?.trim() : word(`colour_name_${nearest(hex)}`, {}, locale);
		return at ? name?.toLocaleLowerCase(locale) : name;
	});
	const known = names.flatMap((name) => name || []);
	if (known.length < names.length) return undefined;
	const last = known.pop() as string;
	return known.length ? word('colour_names_joined', { before: known.join(', '), last }, locale) : last;
}
