import { readFileSync } from 'node:fs';

import { HttpErrorResponse } from '@angular/common/http';

import { addDays } from '@saha-textile/core-domain/days';
import { describe, expect, it } from 'vitest';

import {
	acrossZonesWords,
	cityOf,
	clock,
	clockName,
	closedWords,
	countryName,
	dayNames,
	dayWords,
	daysWords,
	groupName,
	holidaysReach,
	hoursSentence,
	inForce,
	minuteOf,
	momentWords,
	offsetWords,
	refusalKey,
	rowName,
	sendLines,
	stretchWords,
	widest,
	zoneId,
	zonesWords,
} from './hours-words';

import type { OfferSmsHoursRow, SmsSendingWindow } from '@saha-textile/contracts';

/** The admin's own English words, as the page shows them. */
const words = JSON.parse(readFileSync('public/assets/i18n/en.json', 'utf8')) as Record<string, string>;
const t = (key: string, params: Record<string, unknown> = {}) =>
	(words[key] ?? key).replace(/{{(\w+)}}/g, (_all, name: string) => String(params[name]));

const WEEK = [1, 2, 3, 4, 5, 6, 7];
const hours = (days: number[], start: string, end: string): SmsSendingWindow => ({
	days,
	startMinute: minuteOf(start) as number,
	endMinute: minuteOf(end) as number,
});
const COLOMBIA = [hours([1, 2, 3, 4, 5], '09:00', '19:00'), hours([6], '09:00', '15:00')];
const TAIWAN = [hours(WEEK, '13:30', '21:00'), hours(WEEK, '09:00', '12:30')];

const row = (rule: Record<string, unknown>, more: Record<string, unknown> = {}) =>
	({
		rule: { country: 'CO', from: '2026-12-24', to: null, season: null, ruleSince: null, ...rule },
		state: 'in_force',
		acrossZones: null,
		zone: null,
		...more,
	}) as unknown as OfferSmsHoursRow;

describe('the words of Offer SMS hours', () => {
	it('reads and writes minutes and dates', () => {
		expect([0, 540, 1290, 1440].map(clock)).toEqual(['00:00', '09:00', '21:30', '24:00']);
		expect([minuteOf('09:30'), minuteOf(''), minuteOf('9')]).toEqual([570, null, null]);
		// A source gives a day, only a month, or only a year.
		expect(['2026-12-24', '2025-02', '2011'].map((date) => dayWords(date))).toEqual([
			'24 Dec 2026',
			'Feb 2025',
			'2011',
		]);
		expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
		expect(countryName('US', 'en')).toBe('United States');
		expect(countryName('IN', 'bn')).toBe('ভারত');
	});

	it('names the weekdays in runs, also past Sunday', () => {
		expect(dayNames(WEEK, t)).toBe('Every day');
		expect(dayNames([1, 2, 3, 4, 5, 6], t)).toBe('Mon–Sat');
		expect(dayNames([6, 7, 1, 2, 3, 4], t)).toBe('Sat–Thu');
		expect(dayNames([1, 2, 3, 5], t)).toBe('Mon–Wed, Fri');
		expect(dayNames([6, 7], t)).toBe('Sat, Sun');
		expect(dayNames([], t)).toBe('');
	});

	it('puts the days with the same hours together', () => {
		expect(sendLines(COLOMBIA, t)).toEqual(['Mon–Fri 09:00–19:00', 'Sat 09:00–15:00']);
		expect(sendLines(TAIWAN, t)).toEqual(['09:00–12:30, 13:30–21:00']);
		expect(hoursSentence(COLOMBIA, t)).toBe('Mon–Fri 09:00–19:00, Sat 09:00–15:00');
		expect(widest(COLOMBIA)).toBe('09:00–19:00');
	});

	it('says the days, a break they all have, and public holidays', () => {
		expect(daysWords(COLOMBIA, true, t)).toBe('Mon–Sat, not on public holidays');
		expect(daysWords(TAIWAN, false, t)).toBe('Every day (not 12:30–13:30)');
		expect(daysWords([], false, t)).toBe('');
	});

	it('says since when a row is in force: the rule’s own date, or the day it was checked', () => {
		expect(inForce(row({ ruleSince: '2023-10-10' }), t)).toEqual({ from: '10 Oct 2023', to: null });
		expect(inForce(row({}), t)).toEqual({ from: 'checked 24 Dec 2026', to: null });
		// A season and an ended row show the days they are for.
		expect(inForce(row({ season: 'Ramadan', from: '2027-02-07', to: '2027-03-09' }), t)).toEqual({
			from: '7 Feb 2027',
			to: '9 Mar 2027',
		});
		expect(inForce(row({ to: '2026-12-30' }, { state: 'ended' }), t)).toEqual({
			from: '24 Dec 2026',
			to: '30 Dec 2026',
		});
	});

	it('names a row by its country, its season, or as the default', () => {
		expect(rowName(row({}).rule, 'en', t)).toBe('Colombia');
		expect(rowName(row({ country: 'SA', season: 'Ramadan' }).rule, 'en', t)).toBe('Saudi Arabia · Ramadan');
		expect(rowName(row({ country: 'SA', season: '' }).rule, 'en', t)).toBe('Saudi Arabia · set dates');
		expect(rowName(row({ country: null }).rule, 'en', t)).toBe('Every other country');
	});

	it('names zones by their cities and clocks, as they are called now', () => {
		expect(cityOf('America/Kentucky/Louisville')).toBe('Louisville');
		expect(cityOf('America/New_York')).toBe('New York');
		expect(zoneId('Asia/Calcutta')).toBe('Asia/Kolkata');
		expect(clockName('America/New_York', 'en')).toBe('Eastern Time');
		expect(clockName('Asia/Dhaka', 'bn')).toMatch(/[ঀ-৿]/);
		// The city itself before the counties the table lists under a State; more than four end in "…".
		const eastern = ['America/Indiana/Marengo', 'America/New_York', 'America/Detroit', 'America/Indiana/Vevay'];
		expect(groupName({ zones: eastern, offsetMinutes: -300 }, 'en')).toBe(
			'Eastern Time: New York, Detroit, Marengo, Vevay',
		);
		expect(groupName({ zones: [...eastern, 'America/Indiana/Winamac'], offsetMinutes: -300 }, 'en')).toMatch(/ …$/);
		expect([330, -300, 0].map(offsetWords)).toEqual(['UTC+05:30', 'UTC−05:00', 'UTC+00:00']);
	});

	it('writes a stretch on a clock, with the date when it is not the day asked for', () => {
		const us = { from: '2026-12-24T19:00:00.000Z', to: '2026-12-25T00:00:00.000Z' };
		expect(stretchWords(us, -300, '2026-12-24', t)).toBe('14:00 – 19:00');
		expect(stretchWords(us, 330, '2026-12-24', t)).toBe('00:30 – 05:30 (25 Dec)');
		expect(
			stretchWords({ from: '2026-12-24T08:00:00.000Z', to: '2026-12-24T20:00:00.000Z' }, 330, '2026-12-24', t),
		).toBe('13:30 – 01:30 (into 25 Dec)');
		// The end of a day is its 24:00.
		expect(stretchWords(us, 0, '2026-12-24', t)).toBe('19:00 – 24:00');
		expect(momentWords('2026-12-26T04:30:00.000Z', 330)).toBe('10:00, 26 Dec');
	});

	it('writes the hours of a country with several clocks on the first and the last of them', () => {
		const across = {
			from: '2026-12-24T19:00:00.000Z',
			to: '2026-12-25T00:00:00.000Z',
			zones: ['America/New_York', 'America/Denver', 'America/Adak'],
		};
		expect(acrossZonesWords(row({}, { acrossZones: across }), 'en', t)).toBe(
			'All zones at once: 14:00–19:00 Eastern Time (09:00–14:00 Hawaii-Aleutian Time)',
		);
		expect(acrossZonesWords(row({}), 'en', t)).toBe('');
	});

	it('says a country’s zones, where they come from and whether its clocks change', () => {
		const one = (zone: string, offsetMinutes: number) => [{ zones: [zone], offsetMinutes }];
		expect(zonesWords({ groups: one('America/Bogota', -300), daylightSaving: false, setByHand: false }, t)).toBe(
			'Time zone from the standard table: America/Bogota (UTC−05:00, no daylight saving).',
		);
		expect(zonesWords({ groups: one('Europe/Belgrade', 60), daylightSaving: true, setByHand: true }, t)).toBe(
			'Time zone set on this page: Europe/Belgrade (UTC+01:00, with daylight saving).',
		);
		const two = [...one('America/Santiago', -180), ...one('Pacific/Easter', -300)];
		expect(zonesWords({ groups: two, daylightSaving: true, setByHand: false }, t)).toBe(
			'Time zones from the standard table: 2 names, 2 different times today (with daylight saving).',
		);
		expect(zonesWords({ groups: [], daylightSaving: false, setByHand: true }, t)).toBe(
			'No time zone is known for this country, so no offer SMS go there.',
		);
	});

	it('says how far a holiday list reaches, and the first year it does not', () => {
		const years = [
			{ year: 2026, dates: 1, expected: 0 },
			{ year: 2027, dates: 19, expected: 11 },
		];
		expect(holidaysReach({ country: 'JO', years, missingYear: null }, t)).toBe(
			'1 in 2026, 19 in 2027 (11 by the moon, so expected)',
		);
		expect(holidaysReach({ country: 'JO', years: years.slice(0, 1), missingYear: 2027 }, t)).toBe(
			'1 in 2026, no list yet for 2027, so SMS go on its holidays that year',
		);
	});

	it('says why a day has none', () => {
		const date = '2026-12-25';
		const holiday = { name: 'Christmas Day', expected: false };
		expect(closedWords({ date, reason: 'holiday', holiday }, t)).toBe(
			'Friday 25 Dec: none (Christmas Day, a public holiday).',
		);
		expect(closedWords({ date, reason: 'holiday', holiday: { name: 'Eid', expected: true } }, t)).toContain(
			'depends on the moon',
		);
		for (const reason of ['weekday', 'no_zone', 'no_hours', 'no_overlap'] as const)
			expect(closedWords({ date, reason, holiday: null }, t)).toMatch(/^Friday 25 Dec: none \(.+\)\.$/);
	});

	it('gives each refusal its own sentence, and every other fault the plain one', () => {
		const refused = (error: unknown) => refusalKey(new HttpErrorResponse({ status: 409, error }));
		expect(refused({ error: { issues: [{ code: 'same_start' }] } })).toBe('sms_hours_problem_same_start');
		expect(refused({ error: { issues: [{ code: 'other' }] } })).toBe('lang_error_not_saved');
		expect(refused(null)).toBe('lang_error_not_saved');
		expect(refusalKey(new Error('offline'))).toBe('lang_error_not_saved');
		for (const code of [
			'administrator_only',
			'starts_in_past',
			'ended_already',
			'season_overlap',
			'default_no_end',
			'no_hours_left',
			'ends_before_start',
			'row_gone',
			'zone_unknown',
			'zone_from_table',
		])
			expect(words[refused({ error: { issues: [{ code }] } })]).toBeTruthy();
	});
});
