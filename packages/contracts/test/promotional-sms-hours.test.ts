import { describe, expect, it } from 'vitest';

import { CountryHoliday, CountryTimeZones, PromotionalSmsHoursRule, SmsPlace } from '../src/promotional-sms-hours';

describe('an entry of the offer SMS sending hours', () => {
	const everyDay = [1, 2, 3, 4, 5, 6, 7];
	const india = {
		key: 'IN-2018-07-19',
		country: 'in',
		from: '2018-07-19',
		windows: [{ days: everyDay, startMinute: 540, endMinute: 1260 }],
		source: 'TRAI',
	};

	it('is for one country or, without one, the default; open on public holidays and confirmed unless it says', () => {
		expect(PromotionalSmsHoursRule.parse(india)).toEqual({
			...india,
			country: 'IN',
			to: null,
			noPublicHolidays: false,
			uncertain: false,
			note: '',
		});
		const fallback = PromotionalSmsHoursRule.parse({ ...india, key: 'default-2026-12-24', country: null });
		expect(fallback.country).toBeNull();
		// Colombia: weekdays to 19:00, Saturdays to 15:00, no Sundays or public holidays.
		const colombia = {
			...india,
			key: 'CO-2026-12-24',
			country: 'CO',
			windows: [
				{ days: [1, 2, 3, 4, 5], startMinute: 540, endMinute: 1140 },
				{ days: [6], startMinute: 540, endMinute: 900 },
			],
			noPublicHolidays: true,
			uncertain: true,
			note: 'n',
			to: '2026-12-31',
		};
		expect(PromotionalSmsHoursRule.parse(colombia)).toMatchObject({ noPublicHolidays: true, to: '2026-12-31' });
	});

	it('refuses hours that end before they start, a period that ends before it starts, and odd values', () => {
		const refused = (patch: object) => PromotionalSmsHoursRule.safeParse({ ...india, ...patch });
		const window = (patch: object) => ({
			windows: [{ days: everyDay, startMinute: 540, endMinute: 1260, ...patch }],
		});
		expect(refused(window({ startMinute: 1260, endMinute: 540 })).error?.issues[0]?.message).toBe(
			'hours_end_before_start',
		);
		expect(refused({ to: '2018-07-18' }).error?.issues[0]?.message).toBe('hours_to_before_from');
		expect(refused(window({ endMinute: 1441 })).success).toBe(false);
		expect(refused(window({ days: [0] })).success).toBe(false);
		expect(refused(window({ days: [] })).success).toBe(false);
		expect(refused({ windows: [] }).success).toBe(false);
		expect(refused({ key: 'two words' }).success).toBe(false);
		expect(refused({ source: ' ' }).success).toBe(false);
		expect(refused(window({ endMinute: 1440 })).success).toBe(true);
	});
});

describe('a public holiday of a country', () => {
	it('names its country, date, name and source', () => {
		const holiday = { country: 'fr', date: '2026-12-25', name: 'Noël', source: 'service-public.fr' };
		expect(CountryHoliday.parse(holiday)).toEqual({ ...holiday, country: 'FR' });
		expect(CountryHoliday.safeParse({ ...holiday, date: '2026-13-01' }).success).toBe(false);
	});
});

describe('a country’s time zones and the place of one SMS', () => {
	it('names the zones, where they came from and the tz version', () => {
		const row = {
			country: 'us',
			zones: ['America/New_York', 'Pacific/Honolulu'],
			origin: 'tz',
			tzVersion: '2026b',
			source: 'ICU',
			refreshedAt: '2026-12-24T00:00:00.000Z',
		};
		expect(CountryTimeZones.parse(row).country).toBe('US');
		expect(CountryTimeZones.safeParse({ ...row, zones: [] }).success).toBe(false);
		expect(CountryTimeZones.safeParse({ ...row, origin: 'typed' }).success).toBe(false);
		expect(SmsPlace.parse({ country: null, timeZones: [] })).toEqual({ country: null, timeZones: [] });
	});
});
