import { describe, expect, it } from 'vitest';

import { biometricPlan, punchInstant, readDay, readTime, type BiometricPerson } from '../src';

/** Brief 26 B1: a store's biometric machine report read into days, against each person's own shift. */

const SHIFT = { start: '10:00', end: '19:00', fullDayHours: 8, graceMinutes: 10, offDays: [0] };
const NIGHT = { start: '22:00', end: '06:00', fullDayHours: 7, graceMinutes: 0, offDays: [0] };
const person = (
	employeeId: string,
	machineId: string,
	shift = SHIFT,
	roll: Partial<Pick<BiometricPerson, 'joinedOn' | 'leftOn'>> = {},
): BiometricPerson => ({
	employeeId,
	name: employeeId.toUpperCase(),
	machineId,
	shift: shift as never,
	joinedOn: '2025-04-01',
	leftOn: null,
	...roll,
});

describe('reading the report’s cells', () => {
	it('reads a day from Excel’s own date or text in the machine’s order', () => {
		expect([
			readDay(new Date('2026-11-07T00:00:00Z'), 'dmy'),
			readDay('07/11/2026', 'dmy'),
			readDay('2026-11-07', 'ymd'),
			readDay('11-07-26', 'mdy'),
			readDay('07/13/2026', 'dmy'),
			readDay('00/11/2026', 'dmy'),
			// A day no calendar has is no day: 31 February was once kept as one of February's.
			readDay('31/02/2026', 'dmy'),
			readDay('29/02/2027', 'dmy'),
			readDay('29/02/2028', 'dmy'),
			readDay('31/04/2026', 'dmy'),
			readDay('7 Nov', 'dmy'),
			readDay(null, 'dmy'),
		]).toEqual([
			'2026-11-07',
			'2026-11-07',
			'2026-11-07',
			'2026-11-07',
			null,
			null,
			null,
			null,
			'2028-02-29',
			null,
			null,
			null,
		]);
	});

	it('reads a time from Excel’s own time or text, in 24 hours or with AM and PM', () => {
		expect([
			readTime(new Date(Date.UTC(1899, 11, 30, 9, 58))),
			readTime('9:58'),
			readTime('09:58:12'),
			readTime('6:05 PM'),
			readTime('12:10 a.m.'),
			readTime('12:30 PM'),
			readTime('25:00'),
			readTime('absent'),
			readTime(undefined),
		]).toEqual(['09:58', '09:58', '09:58', '18:05', '00:10', '12:30', null, null, null]);
	});

	it('places a punch in India’s time, an out after midnight on the next day', () => {
		expect(punchInstant('2026-11-07', '09:58')).toBe('2026-11-07T04:28:00.000Z');
		expect(punchInstant('2026-11-07', '06:02', true)).toBe('2026-11-08T00:32:00.000Z');
	});
});

describe('planning the days to mark', () => {
	const people = [person('amit', '107'), person('priya', '104'), person('nita', '110', NIGHT), person('rina', '120')];
	const plan = (
		rows: Parameters<typeof biometricPlan>[0]['rows'],
		more: Partial<Parameters<typeof biometricPlan>[0]> = {},
	) => biometricPlan({ rows, month: '2026-11', people, saved: new Map(), replaceHand: false, ...more });

	it('marks each day from the first in and last out, late against the shift, and names days with no in or out', () => {
		const result = plan([
			{ machineId: '104', day: '2026-11-07', firstIn: '10:25', lastOut: '13:00' },
			{ machineId: ' 104 ', day: '2026-11-07', firstIn: '10:20', lastOut: '19:05' },
			{ machineId: '104', day: '2026-11-08', firstIn: '09:55', lastOut: '14:30' },
			{ machineId: '107', day: '2026-11-07', firstIn: '10:00', lastOut: null },
			{ machineId: '107', day: '2026-11-09', firstIn: '10:00', lastOut: '10:00' },
			{ machineId: '107', day: '2026-11-10', firstIn: null, lastOut: '19:00' },
			{ machineId: '107', day: '2026-11-11', firstIn: null, lastOut: null },
			{ machineId: '110', day: '2026-11-07', firstIn: '22:00', lastOut: '06:00' },
			{ machineId: '131', day: '2026-11-07', firstIn: '10:00', lastOut: '19:00' },
			{ machineId: '131', day: '2026-11-08', firstIn: '10:00', lastOut: '19:00' },
			{ machineId: '104', day: '2026-10-31', firstIn: '10:00', lastOut: '19:00' },
		]);
		expect(result.days.map((d) => [d.employeeId, d.day, d.status, d.lateMinutes])).toEqual([
			['amit', '2026-11-07', 'incomplete', 0],
			['amit', '2026-11-09', 'incomplete', 0],
			['amit', '2026-11-10', 'incomplete', 0],
			['amit', '2026-11-11', 'absent', 0],
			['nita', '2026-11-07', 'present', 0],
			['priya', '2026-11-07', 'present', 10],
			['priya', '2026-11-08', 'half', 0],
		]);
		expect(result.days.find((d) => d.employeeId === 'nita')?.outAt).toBe('2026-11-08T00:30:00.000Z');
		expect(result.people).toEqual([
			{
				employeeId: 'amit',
				name: 'AMIT',
				machineId: '107',
				days: 4,
				late: 0,
				problems: [
					{ day: '2026-11-07', kind: 'no_out' },
					{ day: '2026-11-09', kind: 'no_out' },
					{ day: '2026-11-10', kind: 'no_in' },
				],
			},
			{ employeeId: 'priya', name: 'PRIYA', machineId: '104', days: 2, late: 1, problems: [] },
			{ employeeId: 'nita', name: 'NITA', machineId: '110', days: 1, late: 0, problems: [] },
		]);
		expect([result.unknown, result.outsideMonth]).toEqual([[{ machineId: '131', days: 2 }], 1]);
	});

	it('marks somebody up to their last day, and gives their number to whoever has it after them', () => {
		const passedOn = [
			person('gone', '130', SHIFT, { leftOn: '2026-11-10' }),
			person('next', '130', SHIFT, { joinedOn: '2026-11-16' }),
		];
		const punch = (day: string) => ({ machineId: '130', day, firstIn: '10:00', lastOut: '19:00' });
		const result = plan(['2026-11-09', '2026-11-10', '2026-11-12', '2026-11-16'].map(punch), { people: passedOn });
		expect(result.days.map((d) => [d.employeeId, d.day])).toEqual([
			['gone', '2026-11-09'],
			['gone', '2026-11-10'],
			['next', '2026-11-16'],
		]);
		expect(result.people.map((p) => [p.employeeId, p.days])).toEqual([
			['gone', 2],
			['next', 1],
		]);
		// Nobody had the number on the 12th.
		expect(result.unknown).toEqual([{ machineId: '130', days: 1 }]);
	});

	it('keeps a day marked by hand unless it is to be replaced, and always replaces one from the machine', () => {
		const rows = [
			{ machineId: '104', day: '2026-11-07', firstIn: '10:00', lastOut: '19:00' },
			{ machineId: '104', day: '2026-11-08', firstIn: '10:00', lastOut: '19:00' },
		];
		const saved = new Map([
			['priya_2026-11-07', { biometric: false }],
			['priya_2026-11-08', { biometric: true }],
		]);
		const kept = plan(rows, { saved });
		expect(kept.days.map((d) => d.day)).toEqual(['2026-11-08']);
		expect(kept.people[0]?.problems).toEqual([{ day: '2026-11-07', kind: 'hand_kept' }]);
		expect(plan(rows, { saved, replaceHand: true }).days).toHaveLength(2);
	});
});
