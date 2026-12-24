import { describe, expect, it } from 'vitest';

import {
	CountryHoliday,
	CountryTimeZones,
	OfferSmsHoursDraft,
	OfferSmsHoursWrite,
	OfferSmsWhenQuery,
	OfferSmsZoneWrite,
	PartialIsoDate,
	PromotionalSmsHoursRule,
	SmsPlace,
	SourceLink,
} from '../src/promotional-sms-hours';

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
			// An entry written before Settings › Offer SMS hours: what it rests on was only in its source.
			allowed: null,
			basis: null,
			ruleSince: null,
			sourceTitle: null,
			sourceDate: null,
			sourceLink: null,
			season: null,
			locked: false,
			dailyLimit: null,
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
		expect(refused({ dailyLimit: 0 }).success).toBe(false);
		expect(refused({ allowed: [] }).success).toBe(false);
	});

	it('gives a source’s own date as a day, a month or a year, and its page only as a web address', () => {
		for (const date of ['2018', '2018-07', '2018-07-19']) expect(PartialIsoDate.parse(date)).toBe(date);
		for (const date of ['18', '2018-13', '2018-07-32', '19 July 2018'])
			expect(PartialIsoDate.safeParse(date).success).toBe(false);
		expect(SourceLink.safeParse('https://www.trai.gov.in/rules').success).toBe(true);
		for (const link of ['javascript:alert(1)', 'data:text/html,x', 'www.trai.gov.in'])
			expect(SourceLink.safeParse(link).success).toBe(false);
	});
});

describe('what Settings › Offer SMS hours sends', () => {
	const draft = {
		country: 'co',
		from: '2027-01-01',
		to: null,
		windows: [{ days: [1], startMinute: 480, endMinute: 1140 }],
		noPublicHolidays: true,
	};

	it('hours as they are typed may have no day yet; to save them they need a basis and a source', () => {
		expect(OfferSmsHoursDraft.parse(draft)).toEqual({ ...draft, country: 'CO', changes: null });
		expect(OfferSmsHoursDraft.safeParse({ ...draft, windows: [] }).success).toBe(true);
		expect(OfferSmsHoursWrite.safeParse(draft).success).toBe(false);
		const write = { ...draft, basis: 'law', source: 'Law 2300 of 2023', link: null };
		expect(OfferSmsHoursWrite.safeParse(write).success).toBe(true);
		expect(OfferSmsHoursWrite.safeParse({ ...write, source: '  ' }).error?.issues[0]?.message).toBe(
			'source_required',
		);
	});

	it('the check asks for one country and one day; a zone is named for one country', () => {
		expect(OfferSmsWhenQuery.parse({ country: 'us', day: '2026-12-24' }).country).toBe('US');
		expect(OfferSmsWhenQuery.safeParse({ country: 'US', day: 'today' }).success).toBe(false);
		expect(OfferSmsZoneWrite.parse({ country: 'xk', zone: ' Europe/Belgrade ' })).toEqual({
			country: 'XK',
			zone: 'Europe/Belgrade',
		});
	});
});

describe('a public holiday of a country', () => {
	it('names its country, date, name and source', () => {
		const holiday = { country: 'fr', date: '2026-12-25', name: 'Noël', source: 'service-public.fr' };
		expect(CountryHoliday.parse(holiday)).toEqual({ ...holiday, country: 'FR', expected: false });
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
