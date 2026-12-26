import { firstMomentOf, isRealDay } from '@saha-textile/core-domain/days';

/** Gmail's words that take a day, with the two ways it documents to write one: `2026/11/24` and `11/24/2026`. */
const DAY_TERMS =
	/"[^"]*"|(?<![\w:])(after|before|newer|older):(?:(\d{4})[/-](\d{1,2})[/-](\d{1,2})|(\d{1,2})\/(\d{1,2})\/(\d{4}))(?![\w/-])/gi;

/** The word that goes with a time in seconds: Gmail documents one for `after:` and `before:` only, which say the same. */
const IN_SECONDS: Partial<Record<string, string>> = { newer: 'after', older: 'before' };

/**
 * A search as the API takes it. Gmail's API reads a day in a search as midnight in California, so mail of the morning
 * here would fall on the day before; it takes the time in seconds for any other zone
 * (https://developers.google.com/workspace/gmail/api/guides/filtering). A day therefore goes as the first second of that
 * day in India, `newer:` as `after:` and `older:` as `before:`. Quoted words, and what is not a day, go as they were typed.
 */
export function indiaSearchDays(query: string): string {
	return query.replace(DAY_TERMS, (typed: string, word?: string, ...parts: (string | number | undefined)[]) => {
		const [year, month, date, usMonth, usDate, usYear] = parts;
		const day = [year ?? usYear, month ?? usMonth, date ?? usDate].map((n) => String(n).padStart(2, '0')).join('-');
		if (!word || !isRealDay(day)) return typed;
		return `${IN_SECONDS[word.toLowerCase()] ?? word}:${Date.parse(firstMomentOf(day)) / 1000}`;
	});
}
