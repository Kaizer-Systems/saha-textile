import { describe, expect, it } from 'vitest';

import {
	checkLeave,
	leaveEarliest,
	leaveMost,
	partDays,
	pickable,
	type LeaveFacts,
	type LeavePick,
	type LeaveTerms,
} from '../src/payroll/leave-requests';

/** Section 15 (L A): what a leave request counts, skips and is stopped by, as P13 and P13b draw each check. */
const FACTS: LeaveFacts = {
	today: '2026-12-02',
	roll: { joinedOn: '2019-03-11', leftOn: null },
	open: { first: null, last: null },
	offDays: ['2026-12-06', '2026-12-13', '2026-12-20', '2026-12-25', '2026-12-27'],
	asked: ['2026-12-18', '2026-12-19'],
	lockedMonths: ['2026-11'],
};
const CL: LeaveTerms = { halfDays: true, noticeDays: null, countOffsBetween: false, most: 4 };
const pick = (day: string, part: LeavePick['part'] = 'full'): LeavePick => ({ day, part });

describe('the most a type may still ask', () => {
	it('is the days on request less what waits, else what is left less what waits, else nothing limits it', () => {
		expect(leaveMost({ onRequestDays: 182, left: null, waiting: 14, canGoNegative: false })).toBe(168);
		expect(leaveMost({ onRequestDays: null, left: 6, waiting: 2, canGoNegative: false })).toBe(4);
		expect(leaveMost({ onRequestDays: null, left: null, waiting: 0, canGoNegative: false })).toBeNull();
		expect(leaveMost({ onRequestDays: null, left: 3, waiting: 0, canGoNegative: true })).toBeNull();
	});

	it('counts a whole day as 1 and a half as 0.5, and the notice from today', () => {
		expect([partDays('full'), partDays('first'), partDays('second')]).toEqual([1, 0.5, 0.5]);
		expect(leaveEarliest('2026-12-02', 7)).toBe('2026-12-09');
		expect(leaveEarliest('2026-12-02', null)).toBeNull();
		expect(leaveEarliest('2026-12-02', 0)).toBeNull();
	});

	it('lets a day be picked only on the roll, outside a locked month and with nothing waiting', () => {
		expect(pickable('2026-12-14', FACTS)).toBe(true);
		expect(pickable('2026-12-18', FACTS)).toBe(false);
		expect(pickable('2026-11-30', FACTS)).toBe(false);
		expect(pickable('2019-03-10', FACTS)).toBe(false);
		expect(pickable('2027-01-04', { ...FACTS, roll: { joinedOn: '2019-03-11', leftOn: '2026-12-31' } })).toBe(
			false,
		);
	});
});

describe('how far leave reaches (date rules)', () => {
	// Nothing locked, so only how far back and ahead leave may be asked for counts.
	const near: LeaveFacts = { ...FACTS, lockedMonths: [], open: { first: '2026-11-25', last: '2027-12-02' } };

	it('a day too far back or ahead can’t be picked; the first and the last day can', () => {
		expect(['2026-11-24', '2026-11-25', '2027-12-02', '2027-12-03'].map((day) => pickable(day, near))).toEqual([
			false,
			true,
			true,
			false,
		]);
	});

	it('a request holding one is stopped by it, with the days that would work', () => {
		expect(checkLeave(CL, [pick('2026-11-24'), pick('2026-11-25')], near)).toMatchObject({
			problems: ['leave_too_far_back'],
			open: { first: '2026-11-25', last: '2027-12-02' },
		});
		expect(checkLeave(CL, [pick('2027-12-03')], near).problems).toEqual(['leave_too_far_ahead']);
		expect(checkLeave(CL, [pick('2026-11-25'), pick('2027-12-02')], near).problems).toEqual([]);
	});
});

describe('a request checked (P13, P13b)', () => {
	it('within the balance: two days and a half counted, 1.5 left after', () => {
		const c = checkLeave(CL, [pick('2026-12-16', 'first'), pick('2026-12-14'), pick('2026-12-15')], FACTS);
		expect(c.counted.map((p) => p.day)).toEqual(['2026-12-14', '2026-12-15', '2026-12-16']);
		expect(c).toMatchObject({ days: 2.5, leftAfter: 1.5, state: 'ok', problems: [], skipped: [], earliest: null });
	});

	it('exactly at the limit, and over it by how much', () => {
		expect(
			checkLeave(
				CL,
				['14', '15', '16', '17'].map((d) => pick(`2026-12-${d}`)),
				FACTS,
			),
		).toMatchObject({
			days: 4,
			leftAfter: 0,
			state: 'limit',
			problems: [],
		});
		const over = checkLeave(
			CL,
			['14', '15', '16', '17', '18', '19'].map((d) => pick(`2026-12-${d}`)),
			{ ...FACTS, asked: [] },
		);
		expect(over).toMatchObject({ days: 6, leftAfter: -2, state: 'over', problems: ['leave_not_enough'] });
	});

	it('a half day on a type taken in whole days', () => {
		const el = { ...CL, halfDays: false, most: 20.5 };
		expect(checkLeave(el, [pick('2026-12-14', 'second')], FACTS).problems).toEqual(['leave_no_half_days']);
	});

	it('inside the notice period', () => {
		const el = { ...CL, halfDays: false, noticeDays: 7, most: 20.5 };
		const c = checkLeave(el, [pick('2026-12-04')], FACTS);
		expect(c).toMatchObject({ earliest: '2026-12-09', problems: ['leave_notice'] });
		expect(checkLeave(el, [pick('2026-12-09')], FACTS).problems).toEqual([]);
	});

	it('weekly offs and holidays skipped, or counted by a type that counts them', () => {
		const skipped = checkLeave(
			CL,
			['24', '25', '26', '27'].map((d) => pick(`2026-12-${d}`)),
			FACTS,
		);
		expect(skipped).toMatchObject({ days: 2, skipped: ['2026-12-25', '2026-12-27'], offsCounted: [] });
		const ml = { halfDays: false, noticeDays: null, countOffsBetween: true, most: 182 };
		const days = Array.from({ length: 14 }, (_, i) =>
			pick(new Date(Date.UTC(2026, 11, 21 + i)).toISOString().slice(0, 10)),
		);
		const counted = checkLeave(ml, days, FACTS);
		expect(counted).toMatchObject({ days: 14, skipped: [], offsCounted: ['2026-12-25', '2026-12-27'] });
		expect(checkLeave(CL, [pick('2026-12-25')], FACTS)).toMatchObject({
			days: 0,
			problems: ['leave_no_working_days'],
		});
	});

	it('overlaps a request already made', () => {
		const c = checkLeave(CL, [pick('2026-12-18'), pick('2026-12-19'), pick('2026-12-21')], FACTS);
		expect(c).toMatchObject({ overlap: ['2026-12-18', '2026-12-19'], problems: ['leave_overlap'] });
	});

	it('a locked month, and days off the roll', () => {
		expect(checkLeave(CL, [pick('2026-11-30')], FACTS).problems).toEqual(['attendance_locked']);
		const gone = { ...FACTS, roll: { joinedOn: '2026-12-10', leftOn: '2026-12-20' } };
		expect(checkLeave(CL, [pick('2026-12-08')], gone).problems).toEqual(['leave_not_employed']);
		expect(checkLeave(CL, [pick('2026-12-22')], gone).problems).toEqual(['leave_not_employed']);
	});

	it('nothing picked, and a type without a limit', () => {
		expect(checkLeave(CL, [], FACTS)).toMatchObject({ state: 'none', days: 0, problems: [] });
		expect(checkLeave({ ...CL, most: null }, [pick('2026-12-14')], FACTS)).toMatchObject({
			state: 'ok',
			leftAfter: null,
		});
	});
});
