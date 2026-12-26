import { Injectable } from '@nestjs/common';
import type { ATTENDANCE_DATE_FIELDS, DateFieldId, Employee } from '@saha-textile/contracts';
import type { DateRecordFacts } from '@saha-textile/core-domain';

import type { DateReader } from './date-records';

export type AttendanceField = Extract<DateFieldId, (typeof ATTENDANCE_DATE_FIELDS)[number]>;

/** Nobody's attendance lies outside the days they were employed. */
export const onTheRoll = (person: Pick<Employee, 'joinedOn' | 'leftOn'>): DateRecordFacts => ({
	follows: [{ event: 'joining', on: person.joinedOn }],
	precedes: [{ event: 'leaving', on: person.leftOn }],
});

/**
 * Days of attendance. The attendance calendars draw their own limits, sent with each person's days, so a read here says
 * only what holds for everybody: it never tells when somebody joined or left.
 */
@Injectable()
export class AttendanceDateRecords {
	readonly readers: Readonly<Record<AttendanceField, DateReader>>;

	constructor() {
		const mine: DateReader = {
			ask: ['attendance.use'],
			enter: 'attendance.edit',
			place: null,
			read: async () => ({}),
		};
		const others: DateReader = { ...mine, ask: ['attendance.index'] };
		this.readers = {
			'attendance.askedDay': mine,
			'attendance.leaveDay': mine,
			'attendance.changedDay': others,
			'attendance.leaveDayFor': others,
			'attendance.calendarDay': { ...mine, ask: ['attendance.edit'] },
			'attendance.month': others,
		};
	}
}
