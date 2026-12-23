import { afterEach, describe, expect, it } from 'vitest';

import { dateLanguage, dateWords, setDateLanguage } from './date-language';

/** BN-3 for every date in the admin (owner, 5 Dec 2026: "Yes, Bengali names"): Bengali month and weekday words, English digits. */
describe('a date in the admin’s language', () => {
	afterEach(() => setDateLanguage('en'));

	it('leaves an English date exactly as it was written', () => {
		expect(dateLanguage()).toBe('en');
		expect(dateWords('Sun, 15 Nov 2026')).toBe('Sun, 15 Nov 2026');
	});

	it('gives month and weekday words in Bengali in বাংলা, every way English writes them, digits and shape kept', () => {
		setDateLanguage('bn');
		expect(dateLanguage()).toBe('bn');
		expect(dateWords('Sun, 15 Nov 2026')).toBe('রবি, 15 নভেঃ 2026');
		expect(dateWords('November 2026')).toBe('নভেম্বর 2026');
		expect(dateWords('Sunday, 15 November 2026, 2:05 pm')).toBe('রবিবার, 15 নভেম্বর 2026, 2:05 pm');
		// en-GB's "Sept" and en-US's "Sep" are both September.
		expect([dateWords('1 Sept 2026'), dateWords('Sep 1, 2026')]).toEqual(['1 সেপ্টেঃ 2026', 'সেপ্টেঃ 1, 2026']);
		expect(dateWords('15 May 2026')).toBe('15 মে 2026');
		// Only whole words: a number or a word that merely starts like a month stays.
		expect(dateWords('15/11/2026 · Monsoon')).toBe('15/11/2026 · Monsoon');
	});
});
