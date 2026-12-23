import { describe, expect, it } from 'vitest';

import { Location, LocationHours, LocationShift } from '../src/locations';

/** A location's open days, hours and named shifts (brief 26 N4). */

const accepted = (input: unknown) => expect(input).toBe(true);
const refused = (input: unknown) => expect(input).toBe(false);
const message = (result: { error?: { issues: { message: string }[] } }) => result.error?.issues[0]?.message;

const sunday = { day: 0, open: false, from: '10:00', to: '19:00' };
const morning = { key: 'AM', name: ' Morning ', start: '08:00', end: '16:00', fullDayHours: 8 };

describe('a location’s day of the week', () => {
	it('is open or closed with its hours, Sunday 0 to Saturday 6', () => {
		expect(LocationHours.parse(sunday)).toEqual(sunday);
		for (const day of [0, 6]) accepted(LocationHours.safeParse({ ...sunday, day }).success);
		for (const day of [-1, 7, 1.5]) refused(LocationHours.safeParse({ ...sunday, day }).success);
		for (const time of ['24:00', '9:00', '10:60'])
			refused(LocationHours.safeParse({ ...sunday, from: time }).success);
		refused(LocationHours.safeParse({ ...sunday, open: undefined }).success);
	});
});

describe('a named shift at a location', () => {
	it('starts with no grace, its key and name trimmed', () => {
		expect(LocationShift.parse({ ...morning, key: ' AM ' })).toEqual({
			...morning,
			name: 'Morning',
			graceMinutes: 0,
		});
		expect(LocationShift.parse({ ...morning, start: '22:00', end: '06:00' }).end).toBe('06:00');
	});

	it('refuses a shift that starts when it ends, and keys, names, hours or grace out of range', () => {
		expect(message(LocationShift.safeParse({ ...morning, end: '08:00' }))).toBe('shift_ends_before_start');
		refused(LocationShift.safeParse({ ...morning, key: '' }).success);
		refused(LocationShift.safeParse({ ...morning, key: 'x'.repeat(9) }).success);
		refused(LocationShift.safeParse({ ...morning, name: 'x'.repeat(41) }).success);
		for (const fullDayHours of [0, 24.5]) refused(LocationShift.safeParse({ ...morning, fullDayHours }).success);
		accepted(LocationShift.safeParse({ ...morning, graceMinutes: 240 }).success);
		for (const graceMinutes of [-1, 241, 2.5])
			refused(LocationShift.safeParse({ ...morning, graceMinutes }).success);
	});
});

describe('hours and shifts on a location', () => {
	const location = {
		id: 'loc_kolkata',
		name: 'Kolkata shop',
		shortCode: 'KOL',
		stateCode: '19',
		createdAt: '2026-11-01T05:00:00.000Z',
		updatedAt: '2026-11-01T05:00:00.000Z',
	};
	const week = (n: number) => Array.from({ length: n }, (_, day) => ({ ...sunday, day, open: day !== 0 }));

	it('reads as before when neither is set', () => {
		const parsed = Location.parse(location);
		expect(parsed).not.toHaveProperty('hours');
		expect(parsed).not.toHaveProperty('shifts');
	});

	it('keeps each day of the week once, up to seven', () => {
		expect(Location.parse({ ...location, hours: week(7) }).hours).toHaveLength(7);
		expect(message(Location.safeParse({ ...location, hours: [sunday, { ...sunday, open: true }] }))).toBe(
			'hours_day_twice',
		);
		refused(Location.safeParse({ ...location, hours: [...week(7), { ...sunday, day: 6 }] }).success);
	});

	it('keeps up to ten shifts, each key once', () => {
		const evening = { ...morning, key: 'PM', name: 'Evening', start: '14:00', end: '22:00' };
		expect(Location.parse({ ...location, shifts: [morning, evening] }).shifts?.map((s) => s.key)).toEqual([
			'AM',
			'PM',
		]);
		expect(message(Location.safeParse({ ...location, shifts: [morning, { ...evening, key: 'AM' }] }))).toBe(
			'shift_key_twice',
		);
		const shifts = (n: number) => Array.from({ length: n }, (_, at) => ({ ...morning, key: `S${at}` }));
		accepted(Location.safeParse({ ...location, shifts: shifts(10) }).success);
		refused(Location.safeParse({ ...location, shifts: shifts(11) }).success);
	});
});
