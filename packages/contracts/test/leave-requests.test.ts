import { describe, expect, it } from 'vitest';

import { LEAVE_MAX_DAYS, LeaveFormView, LeaveRequestWrite } from '../src/leave-requests';
import { AttendanceDay, DayChange } from '../src/payroll';

/** Section 15 (L A): what a leave request sends, and what the leave form reads. */
describe('the leave forms’ shapes (L A)', () => {
	it('takes a type, days each whole or a half, and why (empty when not given)', () => {
		expect(
			LeaveRequestWrite.parse({
				leaveKey: ' CL ',
				days: [
					{ day: '2026-12-14', part: 'full' },
					{ day: '2026-12-16', part: 'first' },
				],
			}),
		).toEqual({
			leaveKey: 'CL',
			days: [
				{ day: '2026-12-14', part: 'full' },
				{ day: '2026-12-16', part: 'first' },
			],
			reason: '',
		});
	});

	it('refuses a day twice, no days, too many days, and a part it does not know', () => {
		const day = { day: '2026-12-14', part: 'full' };
		expect(LeaveRequestWrite.safeParse({ leaveKey: 'CL', days: [day, day] }).error?.issues[0]?.message).toBe(
			'leave_days_repeated',
		);
		expect(LeaveRequestWrite.safeParse({ leaveKey: 'CL', days: [] }).success).toBe(false);
		const many = Array.from({ length: LEAVE_MAX_DAYS + 1 }, (_, i) => ({
			day: new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10),
			part: 'full',
		}));
		expect(LeaveRequestWrite.safeParse({ leaveKey: 'CL', days: many }).success).toBe(false);
		expect(LeaveRequestWrite.safeParse({ leaveKey: 'CL', days: [{ ...day, part: 'evening' }] }).success).toBe(
			false,
		);
	});

	it('keeps a half day’s half on a change and on a day, and leaves it out when none was given', () => {
		const change = { status: 'half', leaveKey: 'CL', reason: 'Bank work', halfOf: 'first' };
		expect(DayChange.parse(change).halfOf).toBe('first');
		expect('halfOf' in DayChange.parse({ status: 'leave', reason: 'Fever' })).toBe(false);
		const day = AttendanceDay.parse({
			id: 'e_2026-12-16',
			employeeId: 'e',
			day: '2026-12-16',
			locationId: 'loc',
			status: 'half',
			halfOf: 'second',
			pending: { ...change, askedBy: 'adm', askedAt: '2026-12-02T05:35:00.000Z' },
		});
		expect([day.halfOf, day.pending?.halfOf]).toEqual(['second', 'first']);
	});

	it('reads the form: the person, who answers, the types with their rules and balance, the requests', () => {
		const form = LeaveFormView.parse({
			employee: { id: 'e', name: 'Rina Das', code: 'ST-002', locationId: 'loc', locationName: 'Gariahat store' },
			today: '2026-12-02',
			open: { first: '2026-11-25', last: null },
			outcome: 'self',
			approvers: [{ name: 'Subhajit Mondal', role: 'Store manager' }],
			types: [
				{
					key: 'CL',
					name: 'Casual leave',
					paid: 'full',
					given: 'kept',
					onRequestDays: null,
					halfDays: true,
					noticeDays: null,
					countOffsBetween: false,
					canGoNegative: false,
					taken: 4,
					waiting: 2,
					left: 6,
				},
			],
			requests: [
				{
					id: 'e_2026-12-18',
					leaveKey: 'CL',
					askedAt: '2026-12-02T05:35:00.000Z',
					mine: true,
					days: [
						{ day: '2026-12-18', part: 'full' },
						{ day: '2026-12-19', part: 'second' },
					],
				},
			],
		});
		expect(form.types[0]?.given).toBe('kept');
		expect(LeaveFormView.safeParse({ ...form, outcome: 'maybe' }).success).toBe(false);
	});
});
