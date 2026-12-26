import { firstMomentOf, isRealDay } from '@saha-textile/core-domain/days';

/** Gmail's words that take a day, with the two ways it documents to write one: `2026/11/24` and `11/24/2026`. */
const DAY_TERMS =
	/"[^"]*"|(?<![\w:])(after|before|newer|older):(?:(\d{4})[/-](\d{1,2})[/-](\d{1,2})|(\d{1,2})\/(\d{1,2})\/(\d{4}))(?![\w/-])/gi;

/**
 * A search as the API takes it. Gmail's API reads a day in a search as midnight in California, so mail of the morning
 * here would fall on the day before; it takes the time in seconds for any other zone
 * (https://developers.google.com/workspace/gmail/api/guides/filtering). A day therefore goes as the first second of that
 * day in India. Quoted words, and what is not a day, go as they were typed.
 */
export function indiaSearchDays(query: string): string {
	return query.replace(DAY_TERMS, (typed: string, word?: string, ...parts: (string | number | undefined)[]) => {
		const [year, month, date, usMonth, usDate, usYear] = parts;
		const day = [year ?? usYear, month ?? usMonth, date ?? usDate].map((n) => String(n).padStart(2, '0')).join('-');
		return word && isRealDay(day) ? `${word}:${Date.parse(firstMomentOf(day)) / 1000}` : typed;
	});
}
