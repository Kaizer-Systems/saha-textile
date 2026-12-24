import type { PromotionalSmsHoursRule, SmsPlace } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	PROMOTIONAL_SMS_HOURS,
	PROMOTIONAL_WINDOW_SEARCH_DAYS,
	ZoneClocks,
	cutWindows,
	nextPromotionalWindow,
	promotionalHoursOn,
	promotionalWindowOpen,
	sendingWindowsOn,
	stretchesOn,
} from '../src/templates/promotional-hours';
import { startingHours } from '../src/templates/promotional-hours-by-country';

const at = (iso: string) => new Date(iso);
const iso = (date: Date | null) => date?.toISOString() ?? null;
const RULES = PROMOTIONAL_SMS_HOURS;

const INDIA: SmsPlace = { country: 'IN', timeZones: ['Asia/Calcutta'] };
const UK: SmsPlace = { country: 'GB', timeZones: ['Europe/London'] };
const US: SmsPlace = {
	country: 'US',
	timeZones: [
		'America/New_York',
		'America/Chicago',
		'America/Denver',
		'America/Phoenix',
		'America/Los_Angeles',
		'America/Anchorage',
		'America/Adak',
		'Pacific/Honolulu',
	],
};

const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
const rule = (patch: Partial<PromotionalSmsHoursRule>): PromotionalSmsHoursRule =>
	startingHours({
		key: 'r',
		country: null,
		from: '2026-01-01',
		windows: [{ days: EVERY_DAY, startMinute: 9 * 60, endMinute: 21 * 60 }],
		note: '',
		source: 'test',
		...patch,
	});
/** A rule's windows with their weekdays Monday first. */
const sorted = (windows: PromotionalSmsHoursRule['windows']) =>
	windows.map((window) => ({ ...window, days: [...window.days].sort((a, b) => a - b) }));
const byKey = (key: string) => RULES.find((one) => one.key === key) as PromotionalSmsHoursRule;

describe('the starting sending hours (dated rule data)', () => {
	it('are 09:00–21:00 for India until 24 Dec 2026 and 10:00–21:00 from 25 Dec, and 09:00–21:00 local elsewhere', () => {
		expect(byKey('IN-2018-07-19')).toMatchObject({
			country: 'IN',
			from: '2018-07-19',
			to: '2026-12-24',
			windows: [{ days: EVERY_DAY, startMinute: 540, endMinute: 1260 }],
			locked: true,
		});
		// The owner's choice of 24 Dec 2026, until MSG91 answers what its DLT route enforces.
		expect(byKey('IN-2026-12-25')).toMatchObject({
			from: '2026-12-25',
			to: null,
			windows: [{ days: EVERY_DAY, startMinute: 600, endMinute: 1260 }],
			locked: true,
		});
		expect(byKey('IN-2026-12-25').note).toMatch(/Owner's choice of 24 Dec 2026.*until MSG91 says/);
		expect(byKey('default-2026-12-24')).toMatchObject({
			country: null,
			from: '2026-12-24',
			windows: [{ days: EVERY_DAY, startMinute: 540, endMinute: 1260 }],
			allowed: null,
			basis: 'owner',
		});
	});

	it('hold the countries with hours of their own from the research of 24 Dec 2026, each sourced and dated', () => {
		const countries = RULES.filter((one) => one.country && one.country !== 'IN');
		expect(countries.map((one) => one.country)).toEqual([
			'US',
			'FR',
			'IT',
			'BR',
			'CO',
			'CL',
			'ZA',
			'EG',
			'SA',
			'SA',
			'AE',
			'QA',
			'JO',
			'OM',
			'KZ',
			'MY',
			'TH',
			'VN',
			'TW',
			'CN',
			'KR',
			'PH',
			'MW',
			'KE',
			'NG',
			'LK',
			'LK',
			'BD',
			'KH',
			'IL',
			'KW',
			'MX',
			'PK',
		]);
		const later = countries.filter((one) => one.key !== `${one.country}-2026-12-24`);
		expect(later.map((one) => one.key)).toEqual(['SA-2027-ramadan', 'LK-2026-12-25']);
		expect(countries.filter((one) => !later.includes(one)).every((one) => one.from === '2026-12-24')).toBe(true);
		expect(countries.every((one) => one.source.includes('http') && one.sourceTitle && one.basis)).toBe(true);
		// Each stored window is what we send by it: its rules cut to the default.
		for (const one of countries) expect(sendingWindowsOn(one, one.from, RULES)).toEqual(sorted(one.windows));
		// The owner chose the stricter reading of the seven uncertain countries on 24 Dec 2026, so none is uncertain.
		expect(RULES.filter((one) => one.uncertain)).toEqual([]);
		const chosen = RULES.filter((one) => one.note.startsWith("Owner's choice of 24 Dec 2026"));
		expect(chosen.map((one) => one.country)).toEqual(['IN', 'CL', 'AE', 'QA', 'MY', 'CN', 'LK']);
		expect(byKey('AE-2026-12-24').windows).toEqual([{ days: EVERY_DAY, startMinute: 540, endMinute: 1080 }]);
		expect(byKey('CN-2026-12-24').windows).toEqual([{ days: [1, 2, 3, 4, 5], startMinute: 540, endMinute: 1260 }]);
		expect(byKey('LK-2026-12-24').to).toBe('2026-12-24');
		expect(byKey('LK-2026-12-25').windows).toEqual([{ days: EVERY_DAY, startMinute: 540, endMinute: 1140 }]);
		// At most three promotional SMS a day, by the rules of these two.
		expect(RULES.filter((one) => one.dailyLimit !== null).map((one) => [one.country, one.dailyLimit])).toEqual([
			['VN', 3],
			['BD', 3],
		]);
		expect(RULES.filter((one) => one.noPublicHolidays).map((one) => one.country)).toEqual([
			'US',
			'FR',
			'BR',
			'CO',
			'ZA',
			'EG',
			'QA',
			'JO',
		]);
	});

	it('use a country’s own entry in force that day, else the default in force that day, else none', () => {
		const rules = [rule({ key: 'gb', country: 'GB', to: '2026-12-31' }), rule({ key: 'all' })];
		expect(promotionalHoursOn('GB', '2026-12-31', rules)?.key).toBe('gb');
		expect(promotionalHoursOn('GB', '2027-01-01', rules)?.key).toBe('all');
		expect(promotionalHoursOn('FR', '2026-12-31', rules)?.key).toBe('all');
		expect(promotionalHoursOn(null, '2026-12-31', rules)?.key).toBe('all');
		expect(promotionalHoursOn('FR', '2025-12-31', rules)).toBeNull();
		// India before 24 Dec 2026 still has its own TRAI entry; another country had none.
		expect(promotionalHoursOn('IN', '2026-12-23', RULES)?.key).toBe('IN-2018-07-19');
		expect(promotionalHoursOn('GB', '2026-12-23', RULES)).toBeNull();
	});

	it('send only in the afternoon and evening in Saudi Arabia in Ramadan 2027, one day of margin on each side', () => {
		const ramadan = byKey('SA-2027-ramadan');
		expect(ramadan).toMatchObject({ from: '2027-02-07', to: '2027-03-09', season: 'Ramadan' });
		const SA: SmsPlace = { country: 'SA', timeZones: ['Asia/Riyadh'] };
		const open = (moment: string) => promotionalWindowOpen(SA, at(moment), RULES);
		expect(open('2027-02-06T07:00:00Z')).toBe(true); // 10:00, the day before the margin
		expect(open('2027-02-07T08:59:00Z')).toBe(false); // 11:59
		expect(open('2027-02-07T09:00:00Z')).toBe(true); // 12:00
		expect(open('2027-03-09T17:00:00Z')).toBe(false); // 20:00
		expect(open('2027-03-10T06:00:00Z')).toBe(true); // 09:00, the year-round hours again
	});

	it('put a season before a year-round entry that started later', () => {
		const rules = [
			rule({ key: 'season', country: 'SA', from: '2027-02-01', to: '2027-03-31', season: '' }),
			rule({ key: 'newer', country: 'SA', from: '2027-02-10' }),
		];
		expect(promotionalHoursOn('SA', '2027-02-10', rules)?.key).toBe('season');
		expect(promotionalHoursOn('SA', '2027-02-10', [...rules].reverse())?.key).toBe('season');
		expect(promotionalHoursOn('SA', '2027-04-01', rules)?.key).toBe('newer');
	});

	it('let a dated season override a country’s open-ended entry for its own dates (example dates)', () => {
		const season = rule({
			key: 'season',
			country: 'SA',
			from: '2027-02-08',
			to: '2027-03-09',
			windows: [{ days: EVERY_DAY, startMinute: 720, endMinute: 1200 }],
		});
		const rules = [
			season,
			rule({ key: 'base', country: 'SA', from: '2026-12-24' }),
			rule({ key: 'twin', country: 'SA', from: '2026-12-24' }),
		];
		expect(promotionalHoursOn('SA', '2027-02-10', rules)?.key).toBe('season');
		expect(promotionalHoursOn('SA', '2027-03-10', rules)?.key).toBe('base');
		const SA: SmsPlace = { country: 'SA', timeZones: ['Asia/Riyadh'] };
		// 10:00 Riyadh time in the season is too early; 12:00 opens.
		expect(promotionalWindowOpen(SA, at('2027-02-10T07:00:00Z'), rules)).toBe(false);
		expect(promotionalWindowOpen(SA, at('2027-02-10T09:00:00Z'), rules)).toBe(true);
	});
});

describe('the window of an Indian mobile: 09:00–21:00 India time until 24 Dec 2026, then 10:00–21:00', () => {
	it('is open from 09:00 to 20:59 India time', () => {
		expect(promotionalWindowOpen(INDIA, at('2026-12-23T03:29:00Z'), RULES)).toBe(false); // 08:59
		expect(promotionalWindowOpen(INDIA, at('2026-12-23T03:30:00Z'), RULES)).toBe(true); // 09:00
		expect(promotionalWindowOpen(INDIA, at('2026-12-23T15:29:59Z'), RULES)).toBe(true); // 20:59:59
		expect(promotionalWindowOpen(INDIA, at('2026-12-23T15:30:00Z'), RULES)).toBe(false); // 21:00
	});

	it('goes at once inside, at the same day’s 09:00 before, and the next day’s 09:00 after', () => {
		const noon = at('2026-12-23T06:30:00Z');
		expect(nextPromotionalWindow(INDIA, noon, RULES)).toEqual({ at: noon, skippedDays: [] });
		expect(iso(nextPromotionalWindow(INDIA, at('2026-12-23T01:30:00Z'), RULES).at)).toBe(
			'2026-12-23T03:30:00.000Z',
		);
		expect(iso(nextPromotionalWindow(INDIA, at('2026-12-23T16:30:00Z'), RULES).at)).toBe(
			'2026-12-24T03:30:00.000Z',
		);
		expect(iso(nextPromotionalWindow(INDIA, at('2026-12-23T19:00:00Z'), RULES).at)).toBe(
			'2026-12-24T03:30:00.000Z',
		);
	});

	it('opens at 10:00 from 25 Dec 2026: shut at 09:59, open at 10:00, shut at 21:00', () => {
		expect(promotionalWindowOpen(INDIA, at('2026-12-25T03:30:00Z'), RULES)).toBe(false); // 09:00
		expect(promotionalWindowOpen(INDIA, at('2026-12-25T04:29:59Z'), RULES)).toBe(false); // 09:59:59
		expect(promotionalWindowOpen(INDIA, at('2026-12-25T04:30:00Z'), RULES)).toBe(true); // 10:00
		expect(promotionalWindowOpen(INDIA, at('2026-12-25T15:29:59Z'), RULES)).toBe(true); // 20:59:59
		expect(promotionalWindowOpen(INDIA, at('2026-12-25T15:30:00Z'), RULES)).toBe(false); // 21:00
		// A sale published in the evening of the 24th waits for 10:00 on the 25th.
		expect(iso(nextPromotionalWindow(INDIA, at('2026-12-24T16:30:00Z'), RULES).at)).toBe(
			'2026-12-25T04:30:00.000Z',
		);
	});
});

describe('the window of a UK mobile: 09:00–21:00 London time, with British Summer Time', () => {
	it('opens at 09:00 GMT in winter and 09:00 BST (08:00 UTC) in summer', () => {
		expect(iso(nextPromotionalWindow(UK, at('2026-12-24T07:00:00Z'), RULES).at)).toBe('2026-12-24T09:00:00.000Z');
		expect(iso(nextPromotionalWindow(UK, at('2027-07-01T06:00:00Z'), RULES).at)).toBe('2027-07-01T08:00:00.000Z');
		expect(promotionalWindowOpen(UK, at('2027-07-01T19:59:00Z'), RULES)).toBe(true); // 20:59 BST
		expect(promotionalWindowOpen(UK, at('2027-07-01T20:00:00Z'), RULES)).toBe(false); // 21:00 BST
	});

	it('had no hours before the default began, so a send then waits for 24 Dec', () => {
		expect(promotionalWindowOpen(UK, at('2026-12-23T12:00:00Z'), RULES)).toBe(false);
		expect(nextPromotionalWindow(UK, at('2026-12-23T12:00:00Z'), RULES)).toEqual({
			at: at('2026-12-24T09:00:00Z'),
			skippedDays: [],
		});
	});
});

describe('a country with several zones: only while every zone is inside its hours', () => {
	it('in the USA in winter, Monday to Saturday: 09:00 Hawaii (19:00 UTC) to 19:00 New York (00:00 UTC)', () => {
		expect(iso(nextPromotionalWindow(US, at('2026-12-24T12:00:00Z'), RULES).at)).toBe('2026-12-24T19:00:00.000Z');
		expect(promotionalWindowOpen(US, at('2026-12-24T18:59:00Z'), RULES)).toBe(false);
		expect(promotionalWindowOpen(US, at('2026-12-24T23:59:00Z'), RULES)).toBe(true);
		expect(promotionalWindowOpen(US, at('2026-12-25T00:00:00Z'), RULES)).toBe(false);
		// Saturday is open; Sunday is not, so Saturday night waits for Monday.
		expect(promotionalWindowOpen(US, at('2026-12-26T23:30:00Z'), RULES)).toBe(true);
		expect(nextPromotionalWindow(US, at('2026-12-27T00:30:00Z'), RULES)).toEqual({
			at: at('2026-12-28T19:00:00Z'),
			skippedDays: ['2026-12-27'],
		});
	});

	it('in the USA in summer, with daylight saving in some zones and not in Hawaii: 19:00 to 23:00 UTC', () => {
		expect(iso(nextPromotionalWindow(US, at('2027-07-01T12:00:00Z'), RULES).at)).toBe('2027-07-01T19:00:00.000Z');
		expect(promotionalWindowOpen(US, at('2027-07-01T22:59:00Z'), RULES)).toBe(true);
		expect(promotionalWindowOpen(US, at('2027-07-01T23:00:00Z'), RULES)).toBe(false);
	});

	it('in Russia, from Kaliningrad (UTC+2) to Kamchatka (UTC+12), about two hours a day: 07:00 to 09:00 UTC', () => {
		const RU: SmsPlace = {
			country: 'RU',
			timeZones: [
				'Europe/Kaliningrad',
				'Europe/Moscow',
				'Asia/Yekaterinburg',
				'Asia/Vladivostok',
				'Asia/Kamchatka',
			],
		};
		// 09:00 in Kaliningrad opens it; 21:00 in Kamchatka (10:00–12:00 Moscow time) closes it.
		expect(promotionalWindowOpen(RU, at('2026-12-24T06:59:00Z'), RULES)).toBe(false);
		expect(promotionalWindowOpen(RU, at('2026-12-24T07:00:00Z'), RULES)).toBe(true);
		expect(promotionalWindowOpen(RU, at('2026-12-24T08:59:00Z'), RULES)).toBe(true);
		expect(promotionalWindowOpen(RU, at('2026-12-24T09:00:00Z'), RULES)).toBe(false);
		expect(iso(nextPromotionalWindow(RU, at('2026-12-24T10:00:00Z'), RULES).at)).toBe('2026-12-25T07:00:00.000Z');
	});

	it('skips every day when the zones never share an hour, and says it found none', () => {
		// Twelve hours apart: one zone's 09:00 is the other's 21:00.
		const apart: SmsPlace = { country: 'ZZ', timeZones: ['Etc/GMT', 'Etc/GMT-12'] };
		expect(promotionalWindowOpen(apart, at('2026-12-24T22:00:00Z'), RULES)).toBe(false);
		expect(nextPromotionalWindow(apart, at('2026-12-24T22:00:00Z'), RULES)).toEqual({ at: null, skippedDays: [] });
	});
});

describe('a country’s own weekdays, hours by weekday, gaps and public holidays', () => {
	const FR: SmsPlace = { country: 'FR', timeZones: ['Europe/Paris'] };
	const CO: SmsPlace = { country: 'CO', timeZones: ['America/Bogota'] };
	const TW: SmsPlace = { country: 'TW', timeZones: ['Asia/Taipei'] };

	it('skips a public holiday of its own list, and a weekday it does not allow, naming the skipped days', () => {
		// Thursday 24 Dec, 22:00 Paris: with Christmas Day on France's list, Saturday 09:00 Paris.
		const christmas = new Set(['2026-12-25']);
		expect(nextPromotionalWindow(FR, at('2026-12-24T21:00:00Z'), RULES, new ZoneClocks(), christmas)).toEqual({
			at: at('2026-12-26T08:00:00Z'),
			skippedDays: ['2026-12-25'],
		});
		// With no holidays entered yet, Friday 09:00 Paris.
		expect(iso(nextPromotionalWindow(FR, at('2026-12-24T21:00:00Z'), RULES).at)).toBe('2026-12-25T08:00:00.000Z');
		// Saturday 26 Dec, 22:00 Paris: Sunday is not allowed, so Monday 09:00 Paris.
		expect(nextPromotionalWindow(FR, at('2026-12-26T21:00:00Z'), RULES)).toEqual({
			at: at('2026-12-28T08:00:00Z'),
			skippedDays: ['2026-12-27'],
		});
		// The UK's entry (the default) does not close on holidays.
		expect(promotionalWindowOpen(UK, at('2026-12-25T12:00:00Z'), RULES, new ZoneClocks(), christmas)).toBe(true);
	});

	it('keeps each weekday’s own hours: Colombia’s Saturday ends at 15:00', () => {
		expect(promotionalWindowOpen(CO, at('2026-12-26T19:59:00Z'), RULES)).toBe(true); // Sat 14:59
		expect(nextPromotionalWindow(CO, at('2026-12-26T20:30:00Z'), RULES)).toEqual({
			at: at('2026-12-28T14:00:00Z'),
			skippedDays: ['2026-12-27'],
		});
		expect(promotionalWindowOpen(CO, at('2026-12-28T23:59:00Z'), RULES)).toBe(true); // Mon 18:59
	});

	it('waits out a gap in the day: Taiwan’s 12:30–13:30', () => {
		expect(promotionalWindowOpen(TW, at('2026-12-24T04:29:00Z'), RULES)).toBe(true); // 12:29
		expect(nextPromotionalWindow(TW, at('2026-12-24T04:45:00Z'), RULES)).toEqual({
			at: at('2026-12-24T05:30:00Z'),
			skippedDays: [],
		});
	});

	it('finds an entry that starts after the days searched, and ignores another country’s', () => {
		const later = [
			rule({ key: 'late', from: '2027-03-01' }),
			rule({ key: 'other', country: 'DE', from: '2027-02-01' }),
		];
		expect(iso(nextPromotionalWindow(UK, at('2026-12-24T12:00:00Z'), later).at)).toBe('2027-03-01T09:00:00.000Z');
		expect(PROMOTIONAL_WINDOW_SEARCH_DAYS).toBe(14);
		expect(nextPromotionalWindow(UK, at('2026-12-24T12:00:00Z'), [])).toEqual({ at: null, skippedDays: [] });
	});
});

describe('a place with no known zone', () => {
	it('is never open (fail closed)', () => {
		const none: SmsPlace = { country: null, timeZones: [] };
		const unknown: SmsPlace = { country: 'GB', timeZones: ['Mars/Olympus_Mons'] };
		expect(promotionalWindowOpen(none, at('2026-12-24T12:00:00Z'), RULES)).toBe(false);
		expect(promotionalWindowOpen(unknown, at('2026-12-24T12:00:00Z'), RULES)).toBe(false);
		expect(nextPromotionalWindow(none, at('2026-12-24T12:00:00Z'), RULES).at).toBeNull();
		expect(nextPromotionalWindow(unknown, at('2026-12-24T12:00:00Z'), RULES).at).toBeNull();
	});
});

describe('a zone’s clock', () => {
	it('reads the local date, minute and weekday, and finds the moment of a local time across a change of offset', () => {
		const clocks = new ZoneClocks();
		expect(clocks.read(at('2026-12-24T18:30:00Z'), 'Asia/Calcutta')).toEqual({
			date: '2026-12-25',
			minute: 0,
			weekday: 5,
			offsetMs: 330 * 60_000,
		});
		expect(clocks.read(at('2026-12-24T00:00:00Z'), 'Nowhere/Here')).toBeNull();
		// London starts summer time at 01:00 UTC on 28 Mar 2027; 09:00 that day is 08:00 UTC.
		expect(iso(clocks.moment('2027-03-28', 9 * 60, 'Europe/London'))).toBe('2027-03-28T08:00:00.000Z');
		// 01:30 does not exist that day in London: the moment read after the change is used.
		expect(iso(clocks.moment('2027-03-28', 90, 'Europe/London'))).toBe('2027-03-28T01:30:00.000Z');
	});
});

describe('what we send: a country’s rules inside the default', () => {
	const daily = (startMinute: number, endMinute: number, days = EVERY_DAY) => ({ days, startMinute, endMinute });

	it('is the hours both allow, weekday by weekday, with every break kept', () => {
		expect(cutWindows([daily(420, 1140)], [daily(540, 1260)])).toEqual([daily(540, 1140)]);
		// Colombia: weekdays 07:00–19:00, Saturday 08:00–15:00.
		expect(cutWindows([daily(420, 1140, [1, 2, 3, 4, 5]), daily(480, 900, [6])], [daily(540, 1260)])).toEqual([
			daily(540, 1140, [1, 2, 3, 4, 5]),
			daily(540, 900, [6]),
		]);
		// Two stretches a day, against a default with a break of its own.
		expect(cutWindows([daily(480, 750), daily(810, 1320)], [daily(540, 900), daily(960, 1260)])).toEqual([
			daily(540, 750),
			daily(810, 900),
			daily(960, 1260),
		]);
		expect(cutWindows([daily(0, 480)], [daily(540, 1260)])).toEqual([]);
		// Stretches that touch or overlap are one.
		expect(stretchesOn([daily(600, 720), daily(540, 660), daily(720, 800), daily(560, 580)], 1)).toEqual([
			[540, 800],
		]);
		expect(stretchesOn([daily(540, 700), daily(540, 600)], 1)).toEqual([[540, 700]]);
	});

	it('follows the default of the day itself; the default, a row set by law and an older row are used as written', () => {
		const windows = [daily(480, 1320)];
		const country = rule({ key: 'c', country: 'KZ', windows, allowed: windows });
		const rules = [
			rule({ key: 'd1', to: '2026-12-31' }),
			rule({ key: 'd2', from: '2027-01-01', windows: [daily(600, 1200)] }),
			country,
		];
		expect(sendingWindowsOn(country, '2026-12-31', rules)).toEqual([daily(540, 1260)]);
		expect(sendingWindowsOn(country, '2027-01-01', rules)).toEqual([daily(600, 1200)]);
		// No default in force that day: the country's own hours.
		expect(sendingWindowsOn(country, '2025-12-31', rules)).toEqual(windows);
		expect(sendingWindowsOn({ ...country, locked: true }, '2027-01-01', rules)).toEqual(windows);
		expect(sendingWindowsOn({ ...country, allowed: null }, '2027-01-01', rules)).toEqual(windows);
		expect(sendingWindowsOn(rules[1] as PromotionalSmsHoursRule, '2027-01-01', rules)).toEqual([daily(600, 1200)]);
	});
});
