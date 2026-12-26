/**
 * The Release Console's clock is India's, wherever it runs and whoever opens it: its server may stand in Singapore, its
 * containers keep UTC, and a phone abroad keeps its own time. Every day and hour the console shows or takes goes through
 * here, so a figure, its alert and a line of a container's log can be set side by side. A name a machine makes (a
 * release's folder, a snapshot, a day's activity file) keeps UTC and is never shown as a time.
 *
 * The console's image holds its own three packages only, so these stand beside the shop's `@saha-textile/core-domain/days`
 * (the same rule: India is 5 hours 30 minutes ahead of UTC all year); `india-time.test.ts` holds the two together.
 */
export const INDIA_TIME_ZONE = 'Asia/Kolkata';

const AHEAD_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

type Moment = Date | string | number;

/** India's calendar and clock at a moment as ISO text, or "—" when it is not one. */
function written(at: Moment): string {
	const t = new Date(at).getTime();
	return Number.isNaN(t) ? '—' : new Date(t + AHEAD_MS).toISOString();
}

/** India's calendar and clock at a moment as ISO text (`2026-12-07T09:30:05.000Z` reads half past nine). */
export const indiaIso = (at: Moment): string => written(at);

/** The day in India at a moment: `2026-12-07`. */
export const indiaDay = (at: Moment): string => written(at).slice(0, 10);

/** Today in India. Read it when it is needed: one kept in a field is yesterday's after midnight. */
export const todayInIndia = (now: Date = new Date()): string => indiaDay(now);

/** India's clock at a moment: `09:30`, or `09:30:05` with its seconds. */
export const indiaClock = (at: Moment, seconds = false): string => {
	const text = written(at);
	return text === '—' ? text : text.slice(11, seconds ? 19 : 16);
};

/** A moment in India's time, in the shape a screen asks for ("7 Dec", "7 Dec 2026, 9:30 am"). */
export const indiaWords = (at: Moment, options: Intl.DateTimeFormatOptions, locale = 'en-GB'): string =>
	new Date(at).toLocaleString(locale, { ...options, timeZone: INDIA_TIME_ZONE });

/** The first moment of a day in India (`2026-12-07`), as an ISO time. */
export const indiaDayStart = (day: string): string => new Date(Date.parse(`${day}T00:00:00Z`) - AHEAD_MS).toISOString();

/** The last second of a day in India, for a key good through that day and for GitHub, which counts whole seconds. */
export const indiaDayEnd = (day: string): string =>
	new Date(Date.parse(`${day}T00:00:00Z`) - AHEAD_MS + DAY_MS - 1000).toISOString();

/** Whether a text is a day the calendar has: `2028-02-29` is, `2027-02-29` and `2027-2-9` are not. */
export const isRealDay = (day: string): boolean => {
	const at = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00Z`) : Number.NaN;
	return !Number.isNaN(at) && new Date(at).toISOString().startsWith(day);
};

/** The day some days later, or earlier. */
export const dayPlus = (day: string, days: number): string =>
	new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** The same day some months later, or earlier; a day the month doesn't have is its last day (31 January to 28 February). */
export function dayPlusMonths(day: string, months: number): string {
	const at = Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1 + months;
	const month = (n: number) => `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`;
	const same = `${month(at)}-${day.slice(8, 10)}`;
	const last = dayPlus(`${month(at + 1)}-01`, -1);
	return same < last ? same : last;
}
