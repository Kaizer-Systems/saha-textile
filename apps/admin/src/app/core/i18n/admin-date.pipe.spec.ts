import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it } from 'vitest';

import { AdminDatePipe } from './admin-date.pipe';
import { setDateLanguage } from './date-language';

const pipe = () => TestBed.runInInjectionContext(() => new AdminDatePipe());

/** The admin's date pipe: Angular's formats, with month and weekday words in the admin's language (BN-3). */
describe('the admin’s date pipe', () => {
	afterEach(() => setDateLanguage('en'));

	it('writes nothing for no date, and Angular’s format otherwise, with its default and a zone', () => {
		const date = pipe();
		expect([date.transform(null), date.transform(undefined), date.transform('')]).toEqual([null, null, null]);
		expect(date.transform('2026-11-15T08:35:00Z', 'd MMM y, h:mm a', '+0530')).toBe('15 Nov 2026, 2:05 PM');
		expect(date.transform(new Date('2026-11-15T08:35:00Z'), 'EEE, d MMM', '+0530')).toBe('Sun, 15 Nov');
		expect(date.transform(Date.UTC(2026, 10, 15, 12), undefined, 'UTC')).toBe('Nov 15, 2026');
		expect(date.transform('2026-11-15T12:00:00Z', 'MMMM y', 'UTC', 'en-US')).toBe('November 2026');
		// Without a zone, India's: 20:00 in UTC is already the next day there.
		expect(date.transform('2026-07-15T20:00:00Z', 'd MMM y')).toBe('16 Jul 2026');
	});

	it('follows a language switch at once, and works a date out again only when something changed', () => {
		const date = pipe();
		const first = date.transform('2026-11-15T12:00:00Z', 'EEEE, d MMMM y', 'UTC');
		expect(first).toBe('Sunday, 15 November 2026');
		expect(date.transform('2026-11-15T12:00:00Z', 'EEEE, d MMMM y', 'UTC')).toBe(first);
		setDateLanguage('bn');
		expect(date.transform('2026-11-15T12:00:00Z', 'EEEE, d MMMM y', 'UTC')).toBe('রবিবার, 15 নভেম্বর 2026');
		expect(date.transform('2026-11-15T12:00:00Z', 'd MMM y', 'UTC')).toBe('15 নভেঃ 2026');
	});
});
