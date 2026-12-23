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

/**
 * NC (owner, 5 Dec 2026): the linking words of an address line, written small anywhere in the line, even first. A
 * phrase of several words counts only with spaces between its words ("next to", "in front of").
 */
export const ADDRESS_LINKING_WORDS: readonly string[] =
	// One string split on "|", not an array of quoted words: core's purity test reads a quoted word that follows
	// the word "from" in the built file as an import.
	'near|opposite|opp|beside|behind|next to|in front of|of|the|and|at|by|on|in|to|from|via|after|before'.split('|');

const LINKING_PHRASES = ADDRESS_LINKING_WORDS.map((phrase) => phrase.split(' '));
/** A word: letters, marks, digits and apostrophes ("d'souza", "2b", "প্রিয়া"). */
const WORD = /[\p{L}\p{M}\p{N}'’]+/gu;
/** Where the names rule starts a word: the start of the line, or after a space, - , . / or (. */
const WORD_START = /[\s\-,./(]/u;

interface Word {
	readonly at: number;
	readonly text: string;
}

/** Whether the linking phrase starts at word `i`: its words in order, case aside, with only spaces between them. */
function phraseAt(text: string, words: readonly Word[], i: number, phrase: readonly string[]): boolean {
	let end = 0;
	return phrase.every((part, j) => {
		const word = words[i + j];
		if (word?.text.toLowerCase() !== part) return false;
		const joined = j === 0 || /^\s+$/u.test(text.slice(end, word.at));
		end = word.at + word.text.length;
		return joined;
	});
}

/**
 * NC (owner, 5 Dec 2026): the address mode, for an address line (building, street, area, landmark, city) when the field
 * is left. Each word starts with a capital as in `titleCaseWords`, except the linking words above, which are written
 * small anywhere, even first, also when a phone's keyboard typed them with a capital ("near city centre mall" → "near
 * City Centre Mall", "Next To The Post Office" → "next to the Post Office"). A word typed all in capitals ("SBI",
 * "ATM", "GPO"), a number and a word in Bengali or another script without small letters stay as typed; only the first
 * letter of a word ever goes up, and nothing is added or rewritten ("opp sbi atm" → "opp Sbi Atm").
 */
export function addressCaseWords(text: string): string {
	const words: Word[] = [...text.matchAll(WORD)].map((match) => ({ at: match.index, text: match[0] }));
	const linking = new Set<number>();
	words.forEach((_, i) => {
		for (const phrase of LINKING_PHRASES)
			if (phraseAt(text, words, i, phrase)) phrase.forEach((_part, j) => linking.add(i + j));
	});
	let out = '';
	let from = 0;
	words.forEach((word, i) => {
		out += text.slice(from, word.at);
		from = word.at + word.text.length;
		if (!/\p{Ll}/u.test(word.text)) out += word.text;
		else if (linking.has(i)) out += word.text.toLowerCase();
		else if (word.at > 0 && !WORD_START.test(text.charAt(word.at - 1))) out += word.text;
		else out += word.text.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
	});
	return out + text.slice(from);
}
