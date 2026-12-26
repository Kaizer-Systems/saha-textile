import { signal } from '@angular/core';

/**
 * BN-3 (owner, 8 Nov 2026; for every date in the admin, 5 Dec 2026: "Yes, Bengali names"): month and weekday names
 * follow the admin's language, and digits stay English. A date is written in English as it always was, then, in
 * বাংলা, its month and weekday words are given in Bengali ("Sun, 15 Nov 2026" → "রবি, 15 নভেঃ 2026"): the order,
 * digits and punctuation stay the same, so English is untouched and nothing that reads a date's shape changes.
 *
 * The language is kept here, set by the app as the switcher changes it. A template or a computed value that writes a
 * date reads this signal, so a switch redraws the dates at once.
 */
const language = signal('en');

/** Called by the app whenever the admin's language changes. */
export function setDateLanguage(lang: string): void {
	language.set(lang);
}

/** The admin's language, as the date words read it. */
export function dateLanguage(): string {
	return language();
}

/**
 * English month and weekday words, every way an English date writes them ("November", "Nov", "Sept", "Sep",
 * "Sunday", "Sun"), each with its Bengali word as this browser writes it: one table, so every screen agrees.
 */
const BENGALI = ((): ReadonlyMap<string, string> => {
	const words = new Map<string, string>();
	const add = (day: Date, part: Intl.DateTimeFormatOptions) => {
		const bengali = day.toLocaleString('bn-IN', { ...part, timeZone: 'UTC' });
		for (const english of ['en-US', 'en-GB', 'en-IN'])
			words.set(day.toLocaleString(english, { ...part, timeZone: 'UTC' }), bengali);
	};
	for (let month = 0; month < 12; month += 1) {
		const day = new Date(Date.UTC(2026, month, 15, 12));
		add(day, { month: 'long' });
		add(day, { month: 'short' });
	}
	// 15 Nov 2026 is a Sunday: seven days from it name the week.
	for (let offset = 0; offset < 7; offset += 1) {
		const day = new Date(Date.UTC(2026, 10, 15 + offset, 12));
		add(day, { weekday: 'long' });
		add(day, { weekday: 'short' });
	}
	return words;
})();
// Longest first, so "November" is read before "Nov".
const ENGLISH = new RegExp(`\\b(${[...BENGALI.keys()].sort((a, b) => b.length - a.length).join('|')})\\b`, 'g');

/** A date already written in English, in the admin's language: Bengali month and weekday words in বাংলা. */
export function dateWords(text: string): string {
	return language() === 'bn' ? text.replace(ENGLISH, (word) => BENGALI.get(word) as string) : text;
}

/**
 * A day or a month on its own (`2026-11-15`, `2026-11`) in the words asked for: "November 2026", "15 Nov". It has no
 * time and no zone, so it is read and written in UTC and stays the same day on every computer. A whole date is
 * `shortDate`'s.
 */
export function wordsOfDay(day: string, parts: Intl.DateTimeFormatOptions): string {
	return dateWords(new Date(day).toLocaleDateString('en-GB', { ...parts, timeZone: 'UTC' }));
}
