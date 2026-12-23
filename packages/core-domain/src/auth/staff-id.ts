/**
 * The staff ID (Users and Roles round 2, approved 22 Dec 2026; the owner's own example is `pamo4004`): the first two
 * letters of the surname, the first two of the first name, and four random digits. Lower case, English letters only.
 * It is shown on the Users list, the person's page and the audit trail, and it is a sign-in name beside the email.
 * An ID is given once, never changed and never reused, even after the person leaves.
 *
 * Pure: the letters come from here, the digits from a random source the caller passes in, and uniqueness from the
 * reservation the adapter keeps (one key per ID, shared by invitations and accounts).
 */

/** How many letters and digits an ID has. */
const LETTERS = 4;
const HALF = 2;
/** The digits run from 1000 to 9999, so an ID never starts its number with a zero. */
const FIRST_NUMBER = 1000;
const NUMBERS = 9000;
/** Fills a name shorter than four letters in all ("Li U" gives `uli` + this). */
const FILL = 'x';

export const STAFF_ID_PATTERN = /^[a-z]{4}\d{4}$/;

/** A name's English letters in lower case: accents are taken off ("José" reads "jose"), anything else is left out. */
function lettersOf(name: string): string {
	return name
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z]/g, '');
}

/**
 * The four letters of a person's ID, or null when the two names together hold no English letter at all (a name
 * typed in another script needs its English spelling first).
 *
 * - "Moulik" + "Patra" gives `pamo`.
 * - A one-letter part is topped up from the other part: "A" + "Sen" gives `sena`.
 * - A single name (no surname, or no first name) gives its first four letters.
 * - Fewer than four letters in all are filled with `x`.
 */
export function staffIdLetters(firstName: string, surname: string): string | null {
	const first = lettersOf(firstName);
	const last = lettersOf(surname);
	if (!first && !last) return null;
	let fromLast = last.slice(0, HALF);
	let fromFirst = first.slice(0, HALF);
	// A short part is topped up from the letters the other part has left.
	if (fromLast.length < HALF) fromFirst = first.slice(0, LETTERS - fromLast.length);
	if (fromFirst.length < HALF) fromLast = last.slice(0, LETTERS - fromFirst.length);
	return (fromLast + fromFirst).padEnd(LETTERS, FILL);
}

/**
 * One candidate ID. `random` returns a whole number from 0 up to, not including, its argument, from the system's
 * secure generator; the caller tries again with a new number while the reservation says the ID is taken.
 */
export function staffIdCandidate(letters: string, random: (below: number) => number): string {
	return `${letters}${FIRST_NUMBER + random(NUMBERS)}`;
}

/** How many numbers the caller tries before giving up with a worded refusal. */
export const STAFF_ID_TRIES = 20;
