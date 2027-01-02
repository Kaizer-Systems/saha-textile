import { Inject, Injectable } from '@nestjs/common';
import type { AttendanceDay, Employee, PenaltyMonth } from '@saha-textile/contracts';
import {
	daysOfMonth,
	earlyMinutes,
	monthPenalties,
	penaltiesTaken,
	penaltySetFor,
	personShift,
	settlePenalties,
	shiftToWork,
	shortMinutes,
	type AttendanceDayRepository,
	type LocationRepository,
	type PenaltyDay,
	type PenaltyFired,
	type PenaltyMonthRepository,
	type PenaltySet,
	type Shift,
} from '@saha-textile/core-domain';

import { ATTENDANCE_DAY_REPOSITORY, LOCATION_REPOSITORY, PENALTY_MONTH_REPOSITORY } from '../infra/tokens';
import { PayrollRulesService } from './payroll-rules.service';

/** The April that starts the financial year a month falls in, the start of a rule's "in the year". */
export const yearStartOf = (month: string) => {
	const [y, m] = month.split('-').map(Number) as [number, number];
	return `${m >= 4 ? y : y - 1}-04-01`;
};

/** PN1: a marked working day as the penalty rules read it; days off, holidays and leave are not working days. */
export function penaltyDay(d: AttendanceDay, shift: Shift): PenaltyDay | null {
	if (d.status !== 'present' && d.status !== 'half' && d.status !== 'incomplete' && d.status !== 'absent')
		return null;
	// On half a day of leave only the other half was theirs to work.
	const hours = shiftToWork(d, shift);
	return {
		day: d.day,
		lateMinutes: d.inAt ? d.lateMinutes : 0,
		earlyMinutes: d.outAt ? earlyMinutes(d.outAt, hours) : 0,
		shortMinutes: shortMinutes(d.inAt, d.outAt, hours),
		incomplete: d.status === 'incomplete',
		absent: d.status === 'absent' && !d.leaveKey,
	};
}

/**
 * Penalty leave worked out (brief 26 PN1-PN3; approved 2026-11-27): each person's set (their own, none, or their
 * State's default) over their working days from the financial year's start, against the shift they work (their own
 * times, else their location's named shift, else their store's); the month's corrections applied; and what is taken,
 * settled against the leave left.
 */
@Injectable()
export class PenaltiesService {
	constructor(
		@Inject(ATTENDANCE_DAY_REPOSITORY) private readonly days: Pick<AttendanceDayRepository, 'range'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(PayrollRulesService) private readonly rules: Pick<PayrollRulesService, 'forMonth'>,
		@Inject(PENALTY_MONTH_REPOSITORY) readonly store: PenaltyMonthRepository,
	) {}

	/** The month's rules a person follows: their shift and their penalty set. */
	async ruleOf(e: Employee, month: string): Promise<{ shift: Shift; set: PenaltySet | null }> {
		// One after the other, here and in `taken`: a step that counts a locked month again reads them, one read at a time.
		const { states, shifts } = await this.rules.forMonth(month);
		const locations = await this.locations.list();
		const stateCode = locations.find((l) => l.id === e.locationId)?.stateCode;
		const state = states.find((s) => s.stateCode === stateCode);
		return {
			// The clock the person's days are marked by (their own times, their location's named shift, the store's).
			shift: personShift(
				e,
				locations.find((l) => l.id === e.locationId),
				shifts,
			),
			set: penaltySetFor(state?.penaltySets, e.penaltySet),
		};
	}

	/** PN1: what the person's rules give for the month (warnings included), from their days so far. */
	async fired(e: Employee, month: string): Promise<{ set: PenaltySet | null; fired: PenaltyFired[] }> {
		const { shift, set } = await this.ruleOf(e, month);
		if (!set) return { set, fired: [] };
		const yearStart = yearStartOf(month);
		const from = e.joinedOn > yearStart ? e.joinedOn : yearStart;
		const records = await this.days.range(e.id, from, daysOfMonth(month).at(-1) as string);
		const working = records.flatMap((d) => {
			const day = penaltyDay(d, shift);
			return day ? [day] : [];
		});
		return { set, fired: monthPenalties(set, e, working, month, yearStart) };
	}

	/** PN3: the month's penalties after its applied corrections, settled against the leave left. */
	async taken(
		e: Employee,
		month: string,
		left: (leaveKey: string) => number | null,
	): Promise<{ record: PenaltyMonth | null; leaveByType: Record<string, number>; withoutPay: number }> {
		const { fired } = await this.fired(e, month);
		const record = await this.store.get(e.id, month);
		const applied = (record?.corrections ?? []).filter((c) => c.status === 'applied');
		const settled = settlePenalties(penaltiesTaken(fired, applied), left);
		return { record, ...settled };
	}
}
