import { indiaWords, isRealDay } from './india-time.js';

/**
 * What the console's calendar gives: a day in India (`2026-12-28`), or a day and a time there (`2026-12-28T18:00`). The
 * end of a day is `T24:00`, so "to the end of 2 January" never reads as the 3rd.
 */
export type Picked = string;

/** The first and the last day a calendar offers, both included; null where nothing limits it. Always days in India. */
export interface DayLimits {
	first: string | null;
	last: string | null;
}

const PICKED = /^(\d{4}-\d{2}-\d{2})(?:T((?:[01]\d|2[0-3]):[0-5]\d|24:00))?$/;

/** The day and the time of what was picked; the time is empty for a day alone. */
export const pickedParts = (picked: Picked): { day: string; time: string } => ({
	day: picked.slice(0, 10),
	time: picked.slice(11),
});

/** As the console writes it: "Mon, 28 Dec 2026", or "Mon, 28 Dec 2026, 18:00". */
export const pickedWords = (picked: Picked): string => {
	const { day, time } = pickedParts(picked);
	const words = indiaWords(`${day}T00:00:00+05:30`, {
		weekday: 'short',
		day: 'numeric',
		month: 'short',
		year: 'numeric',
	});
	return time ? `${words}, ${time}` : words;
};

/**
 * Why a day, or a first and a last, can't be taken; null when it can. The calendar greys the same days it refuses here,
 * and the console's API asks again with the same limits, by its own clock, whoever sends them.
 */
export function pickedRefused(picked: readonly Picked[], { first, last }: DayLimits): string | null {
	const wrong = picked.find((one) => !isRealDay(PICKED.exec(one)?.[1] ?? ''));
	if (wrong !== undefined) return `${wrong} is not a day.`;
	const [from, to] = picked;
	if (from && to && pickedParts(to).day < pickedParts(from).day) return 'The last day is before the first.';
	if (first && picked.some((one) => pickedParts(one).day < first)) return `Not before ${pickedWords(first)}.`;
	if (last && picked.some((one) => pickedParts(one).day > last)) return `Not after ${pickedWords(last)}.`;
	// Two bare days may be one and the same; with times something has to lie between them.
	if (from && to && pickedParts(from).time && to <= from) return 'The end is not after the start.';
	return null;
}
