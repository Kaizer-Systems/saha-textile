/*
 * Brief 26 B10, browser-safe: the shop and the admin import it from `@saha-textile/core-domain/title-case` (an ES
 * module), never from contracts, whose CommonJS build the browser cannot load.
 */

/**
 * Brief 26 B10: a name or an address line starting each word with a capital when the field is left ("priya das" →
 * "Priya Das", "12 lake road, salt lake" → "12 Lake Road, Salt Lake"). Only the first letter of a word changes, so
 * "McDonald", "D'Souza" and "IIT" stay as typed; words begin after a space, a hyphen, a comma, a full stop or a slash.
 */
export function titleCaseWords(text: string): string {
	return text.replace(
		/(^|[\s\-,./(])(\p{Ll})/gu,
		(_, before: string, letter: string) => before + letter.toUpperCase(),
	);
}
