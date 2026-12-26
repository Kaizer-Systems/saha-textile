import { isDateValue } from '@saha-textile/core-domain/date-rules';
import { daysBetween } from '@saha-textile/core-domain/days';

import type { DateGrain } from '@saha-textile/contracts';

/**
 * A date typed by hand, read the way India writes it: the day first, never the month first. "5/8/26" is 5 August.
 * Read: 5/8/26, 05-08-2026, 5.8.2026, 5 Aug, 5 aug 26, 5 August 2026, 2026-08-05, and the box's own words
 * ("Wed, 5 Aug 2026 · 11:00 am"), in English or Bengali. Pure; what may be chosen is judged afterwards.
 */
export interface TypedAround {
	/** Today in India, `YYYY-MM-DD`. */
	today: string;
	/** The first and the last day that may be chosen, or null: a year left out or cut to two digits is taken inside them. */
	first: string | null;
	last: string | null;
}

const MONTHS: ReadonlyMap<string, number> = (() => {
	const names = new Map<string, number>();
	for (let month = 0; month < 12; month += 1)
		for (const locale of ['en-GB', 'en-US', 'bn-IN'])
			for (const width of ['long', 'short'] as const)
				names.set(
					new Date(Date.UTC(2026, month, 15))
						.toLocaleDateString(locale, { month: width, timeZone: 'UTC' })
						.toLowerCase(),
					month + 1,
				);
	return names;
})();

const pad = (value: number) => String(value).padStart(2, '0');

/** The month a word names: "Aug", "aug.", "August", "আগস্ট"; also its first letters, when only one month starts so. */
function monthOf(word: string): number | null {
	const name = word.toLowerCase().replace(/\.$/, '');
	const exact = MONTHS.get(name);
	if (exact) return exact;
	const starts = new Set(
		[...MONTHS].filter(([known]) => name.length >= 3 && known.startsWith(name)).map(([, m]) => m),
	);
	return starts.size === 1 ? ([...starts][0] as number) : null;
}

/** A two-digit year this far ahead is the last century's: "98" is 1998 long before it is 2098. */
const YEARS_AHEAD = 20;
/** A day with no year is taken at its word this close to today, though the limits refuse it: a slip is then seen. */
const NEAR_DAYS = 31;

/**
 * The year of a day typed with two digits or none. Two digits: the latest inside the limits, so a birth in "98" is 1998.
 * None: the such day nearest to today inside the limits, so "28 Dec" typed in January is last year's, and "5 Aug" for a
 * plan is the next one; but "28 Dec" typed on the 26th stays this year's and is refused, never quietly a year older.
 */
function yearFor(typed: string | undefined, monthDay: string, { today, first, last }: TypedAround): number {
	if (typed?.length === 4) return Number(typed);
	const now = Number(today.slice(0, 4));
	const inside = (year: number) =>
		(first === null || `${year}-${monthDay}` >= first) && (last === null || `${year}-${monthDay}` <= last);
	if (typed) {
		const years = [2000 + Number(typed), 1900 + Number(typed)].filter((year) => year <= now + YEARS_AHEAD);
		return years.find(inside) ?? (years[0] as number);
	}
	const away = (year: number) => Math.abs(daysBetween(today, `${year}-${monthDay}`));
	const years = [now, now - 1, now + 1].sort((a, b) => away(a) - away(b));
	return years.find((year) => away(year) <= NEAR_DAYS || inside(year)) ?? now;
}

/** "11:00 am", "11.30", "11 pm", "23:59" at the end of a text: minutes of the day, and the text before it. */
function takeTime(text: string): { rest: string; time: string | null } | null {
	const match = /(?:^|[\s,·T])(\d{1,2})(?:[:.](\d{2}))?\s*([ap])\.?m\.?$|(?:^|[\s,·T])(\d{1,2}):(\d{2})$/i.exec(text);
	if (!match) return { rest: text, time: null };
	const half = match[3]?.toLowerCase();
	let hour = Number(match[1] ?? match[4]);
	const minute = Number(match[2] ?? match[5] ?? 0);
	if (half ? hour < 1 || hour > 12 : hour > 23) return null;
	if (minute > 59) return null;
	if (half) hour = (hour % 12) + (half === 'p' ? 12 : 0);
	return { rest: text.slice(0, match.index).replace(/[\s,·]+$/, ''), time: `${pad(hour)}:${pad(minute)}` };
}

function dayOfText(text: string, around: TypedAround): string | null {
	const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text);
	if (iso) return `${iso[1]}-${pad(Number(iso[2]))}-${pad(Number(iso[3]))}`;
	const numbers = /^(\d{1,2})[-/. ](\d{1,2})(?:[-/. ](\d{4}|\d{2}))?$/.exec(text);
	const words = /^(\d{1,2})[-/. ]*([^\d\s,/-]+)(?:[-/., ]*(\d{4}|\d{2}))?$/.exec(text);
	const [, day, , year] = numbers ?? words ?? [];
	const month = numbers ? Number(numbers[2]) : words ? monthOf(words[2] as string) : null;
	if (!day || !month) return null;
	const monthDay = `${pad(month)}-${pad(Number(day))}`;
	return `${yearFor(year, monthDay, around)}-${monthDay}`;
}

function monthOfText(text: string): string | null {
	const iso = /^(\d{4})[-/.](\d{1,2})$/.exec(text);
	if (iso) return `${iso[1]}-${pad(Number(iso[2]))}`;
	const typed = /^(\d{1,2})[-/. ](\d{4}|\d{2})$/.exec(text) ?? /^([^\d\s]+)[-/., ]*(\d{4}|\d{2})$/.exec(text);
	if (!typed) return null;
	const month = /^\d/.test(typed[1] as string) ? Number(typed[1]) : monthOf(typed[1] as string);
	const year = typed[2] as string;
	return month ? `${year.length === 4 ? year : `20${year}`}-${pad(month)}` : null;
}

function yearOfText(text: string): string | null {
	const year = /^(\d{4})(?:[-/ ](?:\d{2})?(\d{2}))?$/.exec(text);
	if (!year) return null;
	const next = pad((Number(year[1]) + 1) % 100);
	return year[2] === undefined || year[2] === next ? `${year[1]}-${next}` : null;
}

/**
 * The value a typed text means, as the browser's own boxes hold it: `2026-08-05`, `2026-08-05T11:00` in India's time (the
 * time is null when none was typed: the box puts its own), `2026-08`, `2026-27`. Null when it reads as no date.
 */
export function typedDate(
	typed: string,
	grain: DateGrain,
	around: TypedAround,
): { value: string; time: string | null } | null {
	// Bengali digits as the same numbers, and the weekday in front ("Fri, ") left out.
	const plain = typed
		.replace(/[০-৯]/g, (digit) => String(digit.charCodeAt(0) - 0x09e6))
		.trim()
		.replace(/\s+/g, ' ')
		.replace(/^[^\d,]+,\s*/, '');
	if (grain === 'month' || grain === 'year') {
		const value = grain === 'month' ? monthOfText(plain) : yearOfText(plain);
		return value && isDateValue(value, grain) ? { value, time: null } : null;
	}
	const taken = grain === 'moment' ? takeTime(plain) : { rest: plain, time: null };
	const value = taken && dayOfText(taken.rest, around);
	return value && isDateValue(value, 'day') ? { value, time: taken.time } : null;
}
