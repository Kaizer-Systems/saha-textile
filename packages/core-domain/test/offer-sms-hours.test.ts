import type { CountryHoliday, PromotionalSmsHoursRule, SmsPlace } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	type TypedSmsHours,
	planSmsHours as planned,
	smsDay,
	smsDaylightSaving,
	smsHolidayList,
	smsHoursLocked,
	smsNextStretch,
	smsStretchesOn,
	smsZoneGroups,
} from '../src/consent/offer-sms-hours';
import { smsHoursStart } from '../src/consent/offer-sms-hours-days';
import { DATE_FIELDS, dateBounds } from '../src/date-rules/index';
import { COUNTRY_HOLIDAYS } from '../src/templates/country-holidays';
import { PROMOTIONAL_SMS_HOURS, ZoneClocks } from '../src/templates/promotional-hours';
import { startingHours } from '../src/templates/promotional-hours-by-country';

const RULES = PROMOTIONAL_SMS_HOURS;
const TODAY = '2026-12-24';
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
const hours = (startMinute: number, endMinute: number, days = EVERY_DAY) => ({ days, startMinute, endMinute });

const typed = (patch: Partial<TypedSmsHours> = {}): TypedSmsHours => ({
	country: 'KE',
	from: '2027-01-10',
	to: null,
	windows: [hours(480, 1080)],
	noPublicHolidays: false,
	changes: null,
	basis: 'law',
	source: 'A new rule',
	link: 'https://example.org/rule',
	...patch,
});
/** The plan with the limits of its two days as the API reads them on that day. */
const planSmsHours = (
	write: TypedSmsHours,
	rules: readonly PromotionalSmsHoursRule[],
	today: string,
	administrator: boolean,
) => {
	const facts = {
		now: `${today}T06:30:00.000Z`,
		booksStartOn: null,
		yearStartMonth: 4,
		years: [],
		locks: [],
		filedGst: [],
		settings: {
			horizonMonths: 12,
			claimBackDays: 90,
			staffBackDays: 7,
			attendanceStaffBackDays: 7,
			attendanceManagerBackDays: 30,
		},
		accountant: false,
		mayPostWhenClosed: false,
		recordsKeptFrom: null,
	};
	return planned(write, rules, today, administrator, {
		from: dateBounds(DATE_FIELDS['smsHours.from'], facts, smsHoursStart(write, rules, today)),
		to: dateBounds(DATE_FIELDS['smsHours.to'], facts),
	});
};
/** The rows after a save, as the store would hold them. */
const saved = (rules: readonly PromotionalSmsHoursRule[], write: TypedSmsHours, today = TODAY) => {
	const plan = planSmsHours(write, rules, today, true);
	expect(plan.problems).toEqual([]);
	return [
		...rules
			.filter((rule) => rule.key !== plan.removes)
			.map((rule) => {
				const end = plan.ends.find((one) => one.key === rule.key);
				if (end) expect(end.was).toBe(rule.to);
				return end ? { ...rule, to: end.to } : rule;
			}),
		plan.rule,
	];
};
const datesOf = (rules: readonly PromotionalSmsHoursRule[], country: string) =>
	rules
		.filter((rule) => rule.country === country)
		.sort((a, b) => a.from.localeCompare(b.from))
		.map((rule) => [rule.from, rule.to]);

describe('new hours for a country', () => {
	it('are a new dated row, what we send cut to the default, and the row before ends the day before', () => {
		const plan = planSmsHours(typed(), RULES, TODAY, false);
		expect(plan.problems).toEqual([]);
		expect(plan.ends).toEqual([{ key: 'KE-2026-12-24', was: null, to: '2027-01-09' }]);
		expect(plan.removes).toBeNull();
		expect(plan.rule).toEqual(
			startingHours({
				key: 'KE-2027-01-10',
				country: 'KE',
				from: '2027-01-10',
				windows: [hours(540, 1080)],
				allowed: [hours(480, 1080)],
				note: '',
				source: 'A new rule',
				basis: 'law',
				ruleSince: '2027-01-10',
				sourceLink: 'https://example.org/rule',
			}),
		);
	});

	it('for a country with no row of its own may start in the past, when the rule took effect', () => {
		const plan = planSmsHours(typed({ country: 'ES', from: '2023-10-10' }), RULES, TODAY, false);
		expect(plan).toMatchObject({ problems: [], ends: [], rule: { key: 'ES-2023-10-10', locked: false } });
	});

	it('keep a daily limit of the country, and what is typed but not yet said is left empty', () => {
		const plan = planSmsHours(
			{ ...typed({ country: 'VN' }), basis: undefined, source: undefined, link: undefined },
			RULES,
			TODAY,
			false,
		);
		expect(plan.rule).toMatchObject({ dailyLimit: 3, basis: null, source: '', sourceLink: null });
		// A row that has not started keeps it too, although no row is in force on the new start.
		const once = saved(RULES, typed({ country: 'VN', from: '2027-02-01' }));
		const twice = planSmsHours(
			typed({ country: 'VN', from: '2027-03-01', changes: 'VN-2027-02-01' }),
			once,
			TODAY,
			true,
		);
		expect(twice.rule.dailyLimit).toBe(3);
	});

	it('put between two rows end where the later one starts', () => {
		const later = saved(RULES, typed({ from: '2027-03-01' }));
		expect(datesOf(saved(later, typed({ from: '2027-02-01' })), 'KE')).toEqual([
			['2026-12-24', '2027-01-31'],
			['2027-02-01', '2027-02-28'],
			['2027-03-01', null],
		]);
	});

	it('replace a row that has not started yet when the change was opened from it, and the row before follows', () => {
		const later = saved(RULES, typed({ from: '2027-03-01' }));
		const moved = saved(later, typed({ from: '2027-04-01', changes: 'KE-2027-03-01' }));
		expect(datesOf(moved, 'KE')).toEqual([
			['2026-12-24', '2027-03-31'],
			['2027-04-01', null],
		]);
		// Changed into a season, the row before it goes on.
		const season = saved(later, typed({ from: '2027-03-01', to: '2027-03-31', changes: 'KE-2027-03-01' }));
		expect(datesOf(season, 'KE')).toEqual([
			['2026-12-24', null],
			['2027-03-01', '2027-03-31'],
		]);
	});

	it('opened from the row in force never change that row’s hours, only its last day', () => {
		const plan = planSmsHours(typed({ changes: 'KE-2026-12-24' }), RULES, TODAY, false);
		expect(plan).toMatchObject({ problems: [], removes: null, ends: [{ key: 'KE-2026-12-24', to: '2027-01-09' }] });
	});

	it('are refused with the reason', () => {
		const problems = (patch: Partial<TypedSmsHours>, administrator = false, rules = RULES) =>
			planSmsHours(typed(patch), rules, TODAY, administrator).problems;
		// India's hours are set by law: only the Administrator role adds a row, and that row is locked too.
		expect(smsHoursLocked('IN', RULES)).toBe(true);
		expect(smsHoursLocked('KE', RULES)).toBe(false);
		expect(problems({ country: 'IN' })).toEqual(['administrator_only']);
		const india = planSmsHours(typed({ country: 'IN', windows: [hours(480, 1320)] }), RULES, TODAY, true);
		expect(india).toMatchObject({
			problems: [],
			rule: { locked: true, windows: [hours(480, 1320)] },
			ends: [{ key: 'IN-2026-12-25', to: '2027-01-09' }],
		});
		expect(problems({ from: TODAY })).toEqual(['same_start']);
		expect(problems({ from: '2026-12-01' })).toEqual(['starts_in_past']);
		expect(problems({ changes: 'KE-2020-01-01' })).toEqual(['row_gone']);
		expect(problems({ changes: 'IN-2026-12-25' })).toEqual(['row_gone']);
		expect(problems({ to: '2027-01-09' })).toEqual(['ends_before_start']);
		expect(problems({ country: 'ES', from: '2026-01-01', to: '2026-12-23' })).toEqual(['ended_already']);
		expect(problems({ country: 'ES', from: '2026-01-01', to: TODAY })).toEqual([]);
		expect(problems({ windows: [] })).toEqual(['no_hours_left']);
		expect(problems({ windows: [hours(0, 540)] })).toEqual(['no_hours_left']);
		expect(problems({ country: null, to: '2027-03-01' })).toEqual(['default_no_end']);
	});
});

describe('the first day new hours may start on', () => {
	const today = { first: [{ on: TODAY, why: 'before_now' }] };

	it('is today where the country, or the default, has hours; any day for a country’s first ones', () => {
		expect(smsHoursStart({ country: 'KE', changes: null }, RULES, TODAY)).toEqual(today);
		expect(smsHoursStart({ country: null, changes: null }, RULES, TODAY)).toEqual(today);
		expect(smsHoursStart({ country: 'ES', changes: null }, RULES, TODAY)).toEqual({});
	});

	it('looks past the row the change was opened from, until that one has started', () => {
		const first = saved(RULES, typed({ country: 'ES', from: '2027-02-01' }));
		const change = { country: 'ES', changes: 'ES-2027-02-01' };
		expect(smsHoursStart(change, first, TODAY)).toEqual({});
		expect(smsHoursStart({ ...change, changes: null }, first, TODAY)).toEqual(today);
		expect(smsHoursStart(change, first, '2027-02-01')).toEqual({
			first: [{ on: '2027-02-01', why: 'before_now' }],
		});
	});
});

describe('a season: hours with a last day', () => {
	const season = typed({ from: '2027-05-01', to: '2027-05-31' });

	it('goes over the year-round row, which stays as it is', () => {
		const plan = planSmsHours(season, RULES, TODAY, false);
		expect(plan).toMatchObject({ problems: [], ends: [], rule: { key: 'KE-2027-05-01-season', season: '' } });
	});

	it('keeps its name when it is changed, before it starts or while it lasts; another in the way is refused', () => {
		const ramadan = { country: 'SA', changes: 'SA-2027-ramadan', windows: [hours(780, 1200)] };
		const early = planSmsHours(typed({ ...ramadan, from: '2027-02-08', to: '2027-03-10' }), RULES, TODAY, false);
		expect(early).toMatchObject({
			problems: [],
			removes: 'SA-2027-ramadan',
			rule: { season: 'Ramadan' },
			ends: [],
		});
		const during = planSmsHours(
			typed({ ...ramadan, from: '2027-02-20', to: '2027-03-10' }),
			RULES,
			'2027-02-19',
			false,
		);
		expect(during).toMatchObject({
			problems: [],
			removes: null,
			ends: [{ key: 'SA-2027-ramadan', was: '2027-03-09', to: '2027-02-19' }],
			rule: { season: 'Ramadan' },
		});
		const across = planSmsHours(
			typed({ country: 'SA', from: '2027-03-09', to: '2027-03-20' }),
			RULES,
			TODAY,
			false,
		);
		expect(across.problems).toEqual(['season_overlap']);
		const after = planSmsHours(typed({ country: 'SA', from: '2027-03-10', to: '2027-03-20' }), RULES, TODAY, false);
		expect(after.problems).toEqual([]);
		const before = planSmsHours(
			typed({ country: 'SA', from: '2027-01-01', to: '2027-02-06' }),
			RULES,
			TODAY,
			false,
		);
		expect(before.problems).toEqual([]);
		// A season stored with no last day is in the way of every later one.
		const endless = [startingHours({ ...early.rule, from: '2027-01-01', to: null })];
		expect(planSmsHours(season, endless, TODAY, true).problems).toEqual([]);
		expect(planSmsHours({ ...season, country: 'SA' }, endless, TODAY, true).problems).toEqual(['season_overlap']);
	});
});

describe('the default for every country without a row', () => {
	it('changes from a date, and what every country gets follows it from that day', () => {
		const rules = saved(RULES, typed({ country: null, windows: [hours(600, 1200)] }));
		expect(rules.at(-1)).toMatchObject({ key: 'default-2027-01-10', basis: 'owner', allowed: null });
		const place: SmsPlace = { country: 'KZ', timeZones: ['Asia/Almaty'] };
		expect(smsDay(place, '2027-01-09', rules, []).sending).toEqual([hours(540, 1260)]);
		expect(smsDay(place, '2027-01-10', rules, []).sending).toEqual([hours(600, 1200)]);
	});
});

describe('the public holiday lists (dated rule data)', () => {
	it('hold the eight countries whose hours skip them, from 25 Dec 2026 to the end of 2027, each date once', () => {
		const counts = new Map<string, number>();
		for (const holiday of COUNTRY_HOLIDAYS) counts.set(holiday.country, (counts.get(holiday.country) ?? 0) + 1);
		expect(Object.fromEntries(counts)).toEqual({ US: 16, FR: 12, BR: 11, CO: 20, ZA: 16, EG: 19, QA: 13, JO: 16 });
		const skipping = new Set(RULES.filter((rule) => rule.noPublicHolidays).map((rule) => rule.country));
		expect([...skipping]).toEqual([...counts.keys()]);
		expect(new Set(COUNTRY_HOLIDAYS.map((one) => `${one.country}:${one.date}`)).size).toBe(COUNTRY_HOLIDAYS.length);
		for (const one of COUNTRY_HOLIDAYS) {
			expect(new Date(`${one.date}T00:00:00Z`).toISOString().slice(0, 10)).toBe(one.date);
			expect(one.date > '2026-12-24' && one.date < '2028-01-01').toBe(true);
			expect(one.source).toContain('https://');
		}
		const expected = COUNTRY_HOLIDAYS.filter((one) => one.expected);
		expect([...new Set(expected.map((one) => one.country))]).toEqual(['EG', 'QA', 'JO']);
		expect(expected).toHaveLength(33);
	});

	it('say how many dates each year has and the first year with none', () => {
		const list = (country: string, today: string) =>
			smsHolidayList(
				country,
				COUNTRY_HOLIDAYS.filter((one) => one.country === country),
				today,
			);
		expect(list('CO', TODAY)).toEqual({
			country: 'CO',
			years: [
				{ year: 2026, dates: 1, expected: 0 },
				{ year: 2027, dates: 19, expected: 0 },
			],
			missingYear: null,
		});
		// Egypt has no holiday left in the last week of 2026; its list reaches 2027.
		expect(list('EG', TODAY)).toEqual({
			country: 'EG',
			years: [{ year: 2027, dates: 19, expected: 11 }],
			missingYear: null,
		});
		expect(list('CO', '2027-01-01').missingYear).toBe(2028);
		// A day asked about beyond the list names the first year without one.
		const colombia = COUNTRY_HOLIDAYS.filter((one) => one.country === 'CO');
		expect(smsHolidayList('CO', colombia, TODAY, '2027-12-31').missingYear).toBeNull();
		expect(smsHolidayList('CO', colombia, TODAY, '2028-01-03').missingYear).toBe(2028);
		expect(smsHolidayList('ES', [], TODAY)).toEqual({ country: 'ES', years: [], missingYear: 2026 });
		const mixed: CountryHoliday[] = ['2028-01-01', '2027-01-01'].map((date) => ({
			country: 'ES',
			date,
			name: 'New Year',
			source: 's',
			expected: false,
		}));
		expect(smsHolidayList('ES', mixed, TODAY).years.map((one) => one.year)).toEqual([2027, 2028]);
	});
});

describe('the zones of a country on a day', () => {
	const clocks = new ZoneClocks();

	it('are grouped by their clock, the furthest ahead first; an unknown zone is left out', () => {
		const zones = [
			'Pacific/Honolulu',
			'America/Detroit',
			'America/New_York',
			'America/Phoenix',
			'Mars/Olympus_Mons',
		];
		expect(smsZoneGroups(zones, '2026-12-24', clocks)).toEqual([
			{ zones: ['America/Detroit', 'America/New_York'], offsetMinutes: -300 },
			{ zones: ['America/Phoenix'], offsetMinutes: -420 },
			{ zones: ['Pacific/Honolulu'], offsetMinutes: -600 },
		]);
		expect(smsZoneGroups(['Asia/Calcutta'], '2026-12-24', clocks)[0]?.offsetMinutes).toBe(330);
	});

	it('keep daylight saving or not, by the tz data of that year', () => {
		expect(smsDaylightSaving(['America/Bogota'], '2026-12-24', clocks)).toBe(false);
		expect(smsDaylightSaving(['America/Phoenix', 'America/New_York'], '2026-12-24', clocks)).toBe(true);
		// Morocco sets its clock back only for the weeks of Ramadan.
		expect(smsDaylightSaving(['Africa/Casablanca'], '2026-12-24', clocks)).toBe(true);
	});
});

describe('when offer SMS go to a country on a day', () => {
	const US: SmsPlace = { country: 'US', timeZones: ['America/New_York', 'America/Chicago', 'Pacific/Honolulu'] };
	const holidaysOf = (country: string) => COUNTRY_HOLIDAYS.filter((one) => one.country === country);

	it('is every zone’s hours at once, and the next day with none is named', () => {
		const day = smsDay(US, '2026-12-24', RULES, holidaysOf('US'));
		expect(day).toEqual({
			ownHours: true,
			sending: [hours(540, 1140, [1, 2, 3, 4, 5, 6])],
			noPublicHolidays: true,
			dailyLimit: null,
			stretches: [{ from: '2026-12-24T19:00:00.000Z', to: '2026-12-25T00:00:00.000Z' }],
			closed: null,
			nextClosed: { date: '2026-12-25', reason: 'holiday', holiday: { name: 'Christmas Day', expected: false } },
			nextOpening: null,
		});
	});

	it('says why there is none, and when the next opens', () => {
		expect(smsDay(US, '2026-12-25', RULES, holidaysOf('US'))).toMatchObject({
			stretches: [],
			closed: { date: '2026-12-25', reason: 'holiday' },
			nextClosed: { date: '2026-12-27', reason: 'weekday', holiday: null },
			nextOpening: '2026-12-26T19:00:00.000Z',
		});
		const none = (place: SmsPlace, day = '2026-12-24', rules = RULES) =>
			smsDay(place, day, rules, []).closed?.reason;
		expect(none({ country: 'XK', timeZones: [] })).toBe('no_zone');
		expect(none({ country: 'GB', timeZones: ['Europe/London'] }, '2026-12-23')).toBe('no_hours');
		expect(none({ country: 'ZZ', timeZones: ['Etc/GMT', 'Etc/GMT-12'] })).toBe('no_overlap');
		expect(smsDay({ country: 'ZZ', timeZones: ['Mars/Olympus_Mons'] }, TODAY, RULES, [])).toMatchObject({
			stretches: [],
			closed: { reason: 'no_overlap' },
			nextOpening: null,
		});
		expect(smsDay({ country: 'GB', timeZones: ['Europe/London'] }, '2026-12-23', RULES, [])).toMatchObject({
			ownHours: false,
			sending: [],
			noPublicHolidays: false,
			dailyLimit: null,
		});
	});

	it('keeps a break, joins hours that touch, and follows daylight saving', () => {
		const day = (country: string, zone: string, date: string) =>
			smsDay({ country, timeZones: [zone] }, date, RULES, []);
		expect(day('TW', 'Asia/Taipei', TODAY)).toMatchObject({
			stretches: [
				{ from: '2026-12-24T01:00:00.000Z', to: '2026-12-24T04:30:00.000Z' },
				{ from: '2026-12-24T05:30:00.000Z', to: '2026-12-24T13:00:00.000Z' },
			],
			nextClosed: null,
		});
		expect(day('GB', 'Europe/London', '2027-07-01')).toMatchObject({
			ownHours: false,
			stretches: [{ from: '2027-07-01T08:00:00.000Z', to: '2027-07-01T20:00:00.000Z' }],
		});
		expect(day('VN', 'Asia/Ho_Chi_Minh', TODAY).dailyLimit).toBe(3);
		// The first stretch from a day on: Friday is Christmas, Saturday is open, Sunday is not allowed.
		const christmas = new Set(['2026-12-25']);
		expect(smsNextStretch(US, '2026-12-25', RULES, christmas, new ZoneClocks())?.from.toISOString()).toBe(
			'2026-12-26T19:00:00.000Z',
		);
		const never: SmsPlace = { country: 'ZZ', timeZones: ['Etc/GMT', 'Etc/GMT-12'] };
		expect(smsNextStretch(never, '2026-12-25', RULES, christmas, new ZoneClocks())).toBeNull();
		// Open all day long in two zones: the whole day, not cut at the other zone's midnight.
		const allDay = [startingHours({ ...(RULES[2] as PromotionalSmsHoursRule), windows: [hours(0, 1440)] })];
		const place: SmsPlace = { country: 'ZZ', timeZones: ['Etc/GMT', 'Etc/GMT-1'] };
		expect(smsStretchesOn(place, '2027-01-05', allDay, new Set(), new ZoneClocks())).toEqual([
			{ from: new Date('2027-01-05T00:00:00Z'), to: new Date('2027-01-06T00:00:00Z') },
		]);
	});
});
