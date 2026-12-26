/**
 * Days and times, one rule for the whole system.
 *
 * - A moment is kept as an instant (`2027-03-31T20:30:00.000Z`), the same one everywhere in the world.
 * - A day is kept as text (`2027-04-01`) and is always the day in India: the books, the papers and the law count India's
 *   days, wherever the server stands and whatever clock the reader's computer keeps.
 * - India's clock is 5 hours 30 minutes ahead of UTC all year and never changes, so everything here is exact arithmetic
 *   on UTC. Nothing in this file reads the computer's own time zone, and nothing that uses it should.
 *
 * Every app and package takes these from here: the server and core from the root entry, the browser apps from the light
 * entry `@saha-textile/core-domain/days`, which imports nothing. `pnpm check:days` refuses the shapes these replace.
 */

/** India's time zone, for `Intl` and for the database's own day operators. */
export const INDIA_TIME_ZONE = 'Asia/Kolkata';

const INDIA_OFFSET_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

const two = (value: number): string => String(value).padStart(2, '0');
const utcOf = (day: string): number => Date.parse(`${day}T00:00:00Z`);
const dayOfUtc = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/* ------------------------------------------------------------ a moment as India reads it */

/** The day in India at a moment, `YYYY-MM-DD`. */
export function istDay(at: Date | string): string {
	return dayOfUtc(new Date(at).getTime() + INDIA_OFFSET_MS);
}

/** Today in India. Read it when it is needed: one kept in a field is yesterday's after midnight. */
export function todayInIndia(now: Date = new Date()): string {
	return istDay(now);
}

/** The clock in India at a moment, `HH:MM` (24 hours). */
export function indiaClockOf(at: Date | string): string {
	return new Date(new Date(at).getTime() + INDIA_OFFSET_MS).toISOString().slice(11, 16);
}

/** The day and clock in India at a moment as a spreadsheet reads them, `YYYY-MM-DD HH:MM:SS`, for an exported file. */
export function indiaStampOf(at: Date | string): string {
	return new Date(new Date(at).getTime() + INDIA_OFFSET_MS).toISOString().slice(0, 19).replace('T', ' ');
}

/* ------------------------------------------------------------ a day in India as moments */

/** The moment a clock in India reads `time` (`HH:MM`) on a day, as an ISO time. */
export function indiaMoment(day: string, time: string): string {
	return new Date(Date.parse(`${day}T${time}:00Z`) - INDIA_OFFSET_MS).toISOString();
}

/** The first moment of a day in India, as an ISO time. */
export function firstMomentOf(day: string): string {
	return new Date(utcOf(day) - INDIA_OFFSET_MS).toISOString();
}

/**
 * The first moment after a day in India, as an ISO time. A day ends just before it: ask for less than this, never for up
 * to 23:59:59, which leaves out the day's last second.
 */
export function firstMomentAfter(day: string): string {
	return new Date(utcOf(day) + DAY_MS - INDIA_OFFSET_MS).toISOString();
}

/**
 * The last moment inside a day in India, for an entry that belongs at the day's end (a lapse, a receipt dated back) and
 * for a figure "as at" that day. Never the end of a range: that is `firstMomentAfter`.
 */
export function lastMomentOf(day: string): string {
	return new Date(utcOf(day) + DAY_MS - INDIA_OFFSET_MS - 1).toISOString();
}

/**
 * The instants that bound a run of India days: the first moment of `from` and the first moment after `to`, as ISO
 * times, so a stored instant is in those days when it is at or after the first and before the second.
 */
export function istDayBounds(from: string, to: string): [firstMoment: string, afterLastMoment: string] {
	return [firstMomentOf(from), firstMomentAfter(to)];
}

/* ------------------------------------------------------------ an end typed by a person */

const MINUTE_MS = 60_000;
/** Whether a clock in India reads 59 minutes past the hour. */
const lastMinute = (ms: number): boolean => Math.floor((ms + INDIA_OFFSET_MS) / MINUTE_MS) % 60 === 59;
const minuteStart = (ms: number): number => Math.floor(ms / MINUTE_MS) * MINUTE_MS;

/**
 * The first moment a sale, a coupon or anything else with an end no longer counts. An end is kept as it was typed, to
 * the minute. "11:59 pm" (any end at 59 minutes past) is how people write the end of the hour, so the whole of that
 * minute still counts and it ends at midnight; any other time ("6:00 pm"), and an end the program set itself to the
 * millisecond ("End now"), is the moment itself. Something counts while `now < endMoment(end)`; every place that reads
 * an end asks this, so the price, the cart, the order, the countdown and the lists all stop together.
 */
export function endMoment(end: Date | string): Date {
	const at = new Date(end).getTime();
	const second = at % MINUTE_MS;
	// `23:59:59` is how some forms kept the same end.
	const typed = lastMinute(at) && (second === 0 || second === 59_000);
	return new Date(typed ? minuteStart(at) + MINUTE_MS : at);
}

/**
 * The same rule for a database query over ends typed by people: an end counts at `now` when it is at or after this
 * moment (`$gte`), and is over when it is before it (`$lt`).
 */
export function earliestOpenEnd(now: Date): Date {
	const at = now.getTime();
	return new Date(lastMinute(at) ? minuteStart(at) : at + 1);
}

/** The last day in India on which something with this end still counts: an end at midnight belongs to the day before it. */
export function lastDayOf(end: Date | string): string {
	return istDay(new Date(endMoment(end).getTime() - 1));
}

/* ------------------------------------------------------------ counting in days */

/** Adds whole days to a calendar day. */
export function addDays(day: string, days: number): string {
	return dayOfUtc(utcOf(day) + days * DAY_MS);
}

export const dayBefore = (day: string): string => addDays(day, -1);
export const dayAfter = (day: string): string => addDays(day, 1);

/** Whole days from `from` to `to` (negative when `to` is earlier). Both days counted, it is one more. */
export function daysBetween(from: string, to: string): number {
	return Math.round((utcOf(to) - utcOf(from)) / DAY_MS);
}

/* ------------------------------------------------------------ counting in months and years */

const monthIndex = (month: string): number => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
const monthAt = (index: number): string =>
	`${String(Math.floor(index / 12)).padStart(4, '0')}-${two((index % 12) + 1)}`;

/** A month (`YYYY-MM`) some months later, or earlier. */
export function monthPlus(month: string, count: number): string {
	return monthAt(monthIndex(month) + count);
}

/** The last day of a month, given the month (`YYYY-MM`) or any day in it. */
export function monthEnd(dayOrMonth: string): string {
	return addDays(`${monthPlus(dayOrMonth, 1)}-01`, -1);
}

/** How many days a month has, given the month or any day in it. */
export function daysInMonth(dayOrMonth: string): number {
	return Number(monthEnd(dayOrMonth).slice(8, 10));
}

/** A day of a month by its number, the month's last day when it is shorter: the 31st of April is the 30th. */
export function dayOfMonth(month: string, day: number): string {
	const last = monthEnd(month);
	const wanted = `${month.slice(0, 7)}-${two(day)}`;
	return wanted < last ? wanted : last;
}

/**
 * The same day some months later, or earlier. A day the month doesn't have is its last day: 31 January and a month is
 * 28 February, or 29 in a leap year; 29 February and twelve months is 28 February.
 */
export function addMonths(day: string, months: number): string {
	return dayOfMonth(monthPlus(day, months), Number(day.slice(8, 10)));
}

/**
 * The day a year earlier, for a figure beside the year before: the last day of a month stays its last day, so
 * 28 February 2029 is set beside 29 February 2028 and a February is always compared with a whole one. For a period's last
 * day only: its first day needs no such care and is taken with `addMonths(day, -12)`.
 */
export function yearBefore(day: string): string {
	return day === monthEnd(day) ? monthEnd(monthPlus(day, -12)) : addMonths(day, -12);
}

/** Whether a period is one whole year to its last day: 1 April to 31 March, 1 March 2028 to 28 February 2029. */
export function wholeYear(from: string, to: string): boolean {
	return to === dayBefore(addMonths(from, 12));
}

/** Whether text is a day the calendar has. `Date.parse` is no test of it: it reads 31 February as 3 March. */
export function isRealDay(text: string): boolean {
	const [, month, day] = /^\d{4}-(\d{2})-(\d{2})$/.exec(text) ?? [];
	return !!month && month >= '01' && month <= '12' && !!day && day >= '01' && text <= monthEnd(text);
}

/** A day the way the Government's portals write one, day first: `dd-mm-yyyy`, or `dd/mm/yyyy` with a slash. */
export function dayMonthYear(day: string, between: '-' | '/'): string {
	return day.split('-').reverse().join(between);
}

/** A day written day first (`dd-mm-yyyy` or `dd/mm/yyyy`) as `YYYY-MM-DD`; null for anything the calendar doesn't have. */
export function readDayMonthYear(text: string): string | null {
	const [, day, month, year] = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(text) ?? [];
	const read = `${year}-${month}-${day}`;
	return isRealDay(read) ? read : null;
}
