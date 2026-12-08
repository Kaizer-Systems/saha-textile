/**
 * Gift cards (brief "Gift cards: buying, giving, spending and the books", approved 7 Dec 2026): the rules the shop and the
 * admin show and the server applies the same way. Pure and free of imports, so the browser apps load it as the
 * `@saha-textile/core-domain/gift-cards` subpath.
 */

/** Letters and digits that can't be misread: no 0, 1, I, L, O or U (same as the contracts' alphabet). */
export const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CODE_LENGTH = 16;

/**
 * A new code from random bytes (one byte per character; at least 16). Each byte picks a character by rejection, so every
 * character is equally likely; bytes past 240 are skipped (240 = 8 × 30). Null when too few bytes were usable.
 */
export function codeFromBytes(bytes: Uint8Array): string | null {
	let code = '';
	for (const byte of bytes) {
		if (byte >= 240) continue;
		code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
		if (code.length === CODE_LENGTH) return code;
	}
	return null;
}

/** Four groups of four: `K9TM-4WQ2-HX7B-3PRL`. A shorter, partly typed code is grouped as far as it goes. */
export function formatCode(code: string): string {
	return (code.match(/.{1,4}/g) ?? []).join('-');
}

/** What a typed code reads as: capitals, dashes and spaces gone. Null when it can't be a code at all. */
export function normalizeCode(typed: string): string | null {
	const bare = typed.toUpperCase().replace(/[\s\-–—_.]/g, '');
	if (bare.length !== CODE_LENGTH) return null;
	for (const char of bare) if (!CODE_ALPHABET.includes(char)) return null;
	return bare;
}

/**
 * The code field formats as you type (S5): capitals, a dash after every four, never more than 16 characters. Letters a
 * code can't hold are kept, so the shopper sees what they typed and the server says it doesn't work.
 */
export function codeAsTyped(typed: string): string {
	const bare = typed
		.toUpperCase()
		.replace(/[^A-Z0-9]/g, '')
		.slice(0, CODE_LENGTH);
	const grouped = formatCode(bare);
	// A dash appears as soon as a group of four is full, so the next character starts the next group.
	return bare.length && bare.length % 4 === 0 && bare.length < CODE_LENGTH ? `${grouped}-` : grouped;
}

export const lastFour = (code: string): string => code.slice(-4);

/** Codes are always masked in the admin: "•••• 7Q4R". */
export const maskedCode = (last4: string): string => `•••• ${last4}`;

/* ------------------------------------------------------------------ amounts */

export type GiftCardAmountProblem = 'gift_card_hundreds' | 'gift_card_below_min' | 'gift_card_above_max';

/**
 * Owner, 7 Dec 2026 (message 16): the buyer types any multiple of 100, in whichever currency the shop shows; the
 * card holds its rupee value, which must lie within the settings' from and to.
 */
export function amountProblem(
	amount: number,
	valueINR: number,
	limits: { minINR: number; maxINR: number },
): GiftCardAmountProblem | null {
	if (!Number.isInteger(amount) || amount <= 0 || amount % 100 !== 0) return 'gift_card_hundreds';
	if (valueINR < limits.minINR) return 'gift_card_below_min';
	if (valueINR > limits.maxINR) return 'gift_card_above_max';
	return null;
}

/** The two hundreds around a typed amount, for "Gift cards come in hundreds: try ₹2,500 or ₹2,600." */
export function hundredsAround(amount: number): [number, number] {
	const below = Math.max(100, Math.floor(amount / 100) * 100);
	return [below, below + 100];
}

/* ------------------------------------------------------------------ days */

const DAY_MS = 86_400_000;

const toUtc = (day: string): number => Date.parse(`${day}T00:00:00Z`);
const fromUtc = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export function plusDays(day: string, days: number): string {
	return fromUtc(toUtc(day) + days * DAY_MS);
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysApart(from: string, to: string): number {
	return Math.round((toUtc(to) - toUtc(from)) / DAY_MS);
}

/** The same day `months` later; the 31st of a shorter month lands on its last day (31 Jan + 1 month = 28 Feb). */
export function plusMonths(day: string, months: number): string {
	const [year, month, date] = day.split('-').map(Number) as [number, number, number];
	const index = year * 12 + (month - 1) + months;
	const nextYear = Math.floor(index / 12);
	const nextMonth = (index % 12) + 1;
	const last = new Date(Date.UTC(nextYear, nextMonth, 0)).getUTCDate();
	return `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}-${String(Math.min(date, last)).padStart(2, '0')}`;
}

/** A sold card's last usable day: the day it was bought, `months` later ("Valid for 12 months: until 7 Dec 2027"). */
export function soldCardExpiry(soldOn: string, months: number): string {
	return plusMonths(soldOn, months);
}

/** The Indian calendar day of an instant (IST, UTC+5:30). */
export function indianDay(at: Date): string {
	return new Date(at.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/* ------------------------------------------------------------------ designs */

export interface SeasonWindow {
	from: string;
	to: string;
	everyYear: boolean;
}

/**
 * Whether a design is "first in the shop" on a day. Every year compares month and day only, so a window may run over
 * the year's end (20 Dec – 5 Jan); otherwise the dates are that year's only.
 */
export function inSeason(season: SeasonWindow | null | undefined, day: string): boolean {
	if (!season) return false;
	if (!season.everyYear) return season.from <= day && day <= season.to;
	const md = (value: string) => value.slice(5);
	const [from, to, today] = [md(season.from), md(season.to), md(day)];
	return from <= to ? from <= today && today <= to : today >= from || today <= to;
}

export interface ShopOccasionLike {
	live: boolean;
	position: number;
	season: SeasonWindow | null;
}

export interface ShopDesignLike {
	occasionId: string;
	live: boolean;
	position: number;
	/** Only a design with its art can be chosen. */
	hasArt: boolean;
}

/**
 * The shop's occasions (owner, 7 Dec 2026: occasion first, then one of its designs): live occasions with at least one
 * live design that has its art, those in season first, each group in the admin's order; each with its live designs in
 * order.
 */
export function shopOccasions<O extends ShopOccasionLike & { id: string }, D extends ShopDesignLike>(
	occasions: readonly O[],
	designs: readonly D[],
	day: string,
): { occasion: O; inSeason: boolean; designs: D[] }[] {
	return occasions
		.filter((occasion) => occasion.live)
		.map((occasion) => ({
			occasion,
			inSeason: inSeason(occasion.season, day),
			designs: designs
				.filter((design) => design.occasionId === occasion.id && design.live && design.hasArt)
				.sort((a, b) => a.position - b.position),
		}))
		.filter((group) => group.designs.length > 0)
		.sort((a, b) => Number(b.inSeason) - Number(a.inSeason) || a.occasion.position - b.occasion.position);
}

/** A design's name as the shop and the card print it: the occasion's, then the design's own when it has one. */
export function designLabel(occasionName: string, ownName: string | null | undefined): string {
	const own = (ownName ?? '').trim();
	return own ? `${occasionName} · ${own}` : occasionName;
}
