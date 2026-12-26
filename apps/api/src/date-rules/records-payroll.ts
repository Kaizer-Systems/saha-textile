import { Inject, Injectable } from '@nestjs/common';
import {
	type Employee,
	type PAYROLL_MONEY_DATE_FIELDS,
	type PAYROLL_RULES_DATE_FIELDS,
	type PayrollAdvance,
	type PayrollRun,
	YearMonth,
} from '@saha-textile/contracts';
import {
	type DateRecordFacts,
	dayAfter,
	type EmployeeRepository,
	financialYearMonths,
	monthEnd,
	oldestOpenAdvanceDay,
	type PayrollAdvanceRepository,
	type PayrollRunRepository,
} from '@saha-textile/core-domain';

import { EMPLOYEE_REPOSITORY, PAYROLL_ADVANCE_REPOSITORY, PAYROLL_RUN_REPOSITORY } from '../infra/tokens';
import type { DateReader } from './date-records';

/** A month's salaries leave on or after its first day: pay can go out before the month is over. */
export const salaryPaidFacts = (month: string): DateRecordFacts => ({
	follows: [{ event: 'payMonth', on: `${month}-01` }],
});

/** A year's bonus is paid from the year's first day on: a part can go out before the year is over, at Puja say. */
export const bonusPaidFacts = (year: string): DateRecordFacts => ({
	follows: [{ event: 'bonusYear', on: `${financialYearMonths(year)[0] as string}-01` }],
});

/** A challan pays its return on or after the first day of the return's (first) month. */
export const statutoryPaidFacts = (period: string): DateRecordFacts => ({
	follows: [{ event: 'returnStart', on: `${period}-01` }],
});

/** A return is filed on or after the last day it covers: `periodTo`, its last month. */
export const statutoryFiledFacts = (periodTo: string): DateRecordFacts => ({
	follows: [{ event: 'returnEnd', on: monthEnd(periodTo) }],
});

type Joined = Pick<Employee, 'joinedOn' | 'joinedOnApproximate'>;
/** A joining day only guessed limits nothing. */
const joining = (person: Joined) =>
	({ event: 'joining', on: person.joinedOnApproximate ? null : person.joinedOn }) as const;

/** An advance is given on or after the joining day. */
export const staffMoneyFacts = (person: Joined): DateRecordFacts => ({ follows: [joining(person)] });

/**
 * It is paid back on or after the day it was given, the oldest one still owed when there are several: money can't come
 * back before it went out. What no advance on file explains keeps the joining day as its first.
 */
export const staffRepaidFacts = (
	person: Joined & Pick<Employee, 'advanceDueINR'>,
	advances: readonly PayrollAdvance[],
): DateRecordFacts => ({
	follows: [
		joining(person),
		{ event: 'advance', on: oldestOpenAdvanceDay(advances, Math.round(person.advanceDueINR * 100)) },
	],
});

/** New rules start after the last month whose payroll is approved: what was paid keeps the rules it was paid by. */
export const rulesFromFacts = (runs: readonly Pick<PayrollRun, 'month' | 'status'>[]): DateRecordFacts => {
	const approved = runs.filter(({ status }) => status !== 'draft').map(({ month }) => month);
	const last = approved.sort().at(-1);
	return { follows: [{ event: 'afterApprovedMonth', on: last ? dayAfter(monthEnd(last)) : null }] };
};

/** A version's holidays are of the time it is in force, from its first day on. */
export const holidayFacts = (from: string): DateRecordFacts => ({ follows: [{ event: 'rulesStart', on: from }] });

const YEAR = /^\d{4}-\d{2}$/;

/**
 * Payroll's money. The record is what the page has open: the run's month, the bonus year, a return's first month (paid)
 * or last month (filed), the person an advance is for. Payroll is run for the whole company, so no place narrows it.
 */
@Injectable()
export class PayrollDateRecords {
	readonly readers: Readonly<
		Record<(typeof PAYROLL_MONEY_DATE_FIELDS | typeof PAYROLL_RULES_DATE_FIELDS)[number], DateReader>
	>;

	constructor(
		@Inject(EMPLOYEE_REPOSITORY) people: Pick<EmployeeRepository, 'get'>,
		@Inject(PAYROLL_ADVANCE_REPOSITORY) advances: Pick<PayrollAdvanceRepository, 'list'>,
		@Inject(PAYROLL_RUN_REPOSITORY) runs: Pick<PayrollRunRepository, 'list'>,
	) {
		const step = { ask: ['payroll.post'], enter: 'payroll.post', place: null } as const;
		// Only somebody who may lock the books adds a version of the rules.
		const rules = { ask: ['accounts.lock'], enter: 'accounts.lock', place: null } as const;
		const ofMonth = (factsOf: (month: string) => DateRecordFacts): DateReader => ({
			...step,
			read: async ({ record }) => (YearMonth.safeParse(record).success ? factsOf(record as string) : null),
		});
		const ofPerson = (factsOf: (person: Employee) => DateRecordFacts | Promise<DateRecordFacts>): DateReader => ({
			...step,
			read: async ({ record }) => {
				const person = record ? await people.get(record) : null;
				return person && factsOf(person);
			},
		});
		this.readers = {
			'payroll.paidOn': ofMonth(salaryPaidFacts),
			'payroll.bonusPaidOn': {
				...step,
				read: async ({ record }) => (record && YEAR.test(record) ? bonusPaidFacts(record) : null),
			},
			'payroll.statutoryPaidOn': ofMonth(statutoryPaidFacts),
			'payroll.statutoryFiledOn': ofMonth(statutoryFiledFacts),
			'payroll.advanceGivenOn': ofPerson(staffMoneyFacts),
			'payroll.advanceSettledOn': ofPerson(async (person) =>
				staffRepaidFacts(person, await advances.list(person.id)),
			),
			'payrollRules.from': { ...rules, read: async () => rulesFromFacts(await runs.list()) },
			'payrollRules.wagesFrom': { ...rules, read: async () => ({}) },
			'payrollRules.noticeDated': { ...rules, read: async () => ({}) },
			// The version's own first day stands in the same form.
			'payrollRules.holiday': { ...rules, read: async () => ({}) },
			'payrollRules.triedJoiningOn': { ...rules, read: async () => ({}) },
		};
	}
}
