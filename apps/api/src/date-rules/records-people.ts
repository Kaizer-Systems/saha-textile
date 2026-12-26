import { Inject, Injectable } from '@nestjs/common';
import {
	type DateFieldId,
	type Employee,
	type EMPLOYEE_DATE_FIELDS,
	type EmployeeDayRules,
	FinancialYear,
	type PAY_CHANGE_DATE_FIELDS,
} from '@saha-textile/contracts';
import {
	beside,
	type DateRecordFacts,
	dayAfter,
	employeeDays,
	type EmployeeRepository,
	financialYearMonths,
	financialYearOf,
	istDay,
	monthEnd,
	type PayrollAdvanceRepository,
	type PayrollRunRepository,
} from '@saha-textile/core-domain';

import { EMPLOYEE_REPOSITORY, PAYROLL_ADVANCE_REPOSITORY, PAYROLL_RUN_REPOSITORY } from '../infra/tokens';
import type { DateReader } from './date-records';
import { DateRulesSettingsService } from './date-rules-settings.service';

type PersonField = Extract<DateFieldId, (typeof EMPLOYEE_DATE_FIELDS)[number]>;
type PayChangeField = Extract<DateFieldId, (typeof PAY_CHANGE_DATE_FIELDS)[number]>;
export type PersonDays = Pick<
	Employee,
	'joinedOn' | 'joinedOnApproximate' | 'leftOn' | 'dateOfBirth' | 'taxDeclarations' | 'openingLeave'
>;
/** One day of a person's record that a save changes: which it is, where it stands in the request, and what limits it. */
export interface PersonDay {
	field: PersonField;
	value: string;
	path: string;
	record: DateRecordFacts;
}

/**
 * Income tax is declared for the financial year that runs, ahead for the next one, and for the last one while its March
 * is open: a payroll not approved yet is worked out afresh, so a joiner's papers or a late proof still change its tax.
 */
export function taxYearFacts(today: string, lastMarchOpen: boolean): DateRecordFacts {
	const running = financialYearOf(today);
	return {
		first: [{ on: lastMarchOpen ? beside(running, 'year', -1) : running, why: 'before_now' }],
		last: [{ on: beside(running, 'year', 1), why: 'beyond_next_year' }],
	};
}

/** An income-tax regime is chosen before the year it is for ends; null for text that is no year. */
export const regimeFacts = (year: string | undefined): DateRecordFacts | null =>
	FinancialYear.safeParse(year).success
		? { precedes: [{ event: 'taxYearEnd', on: monthEnd(financialYearMonths(year as string).at(-1) as string) }] }
		: null;

/** A pay change starts after the one before it, or after the joining day, and never past the leaving day. */
export function payFromFacts(person: Pick<Employee, 'joinedOn' | 'leftOn' | 'salaryHistory'>): DateRecordFacts {
	const last = person.salaryHistory?.at(-1)?.from;
	return {
		first: [
			{
				on: dayAfter(last ?? person.joinedOn),
				why: 'before_event',
				event: last ? 'afterPayChange' : 'afterJoining',
			},
		],
		precedes: [{ event: 'leaving', on: person.leftOn }],
	};
}

/**
 * The days of a person on the payroll. A joining, a leaving and a birth limit one another in the form itself, whose boxes
 * the admin gives them to (core `employeeDays`); a calendar's own read brings what only the server knows: the first pay
 * change and the first advance, before which nobody can have joined later. A save judges all of it at once (`daysOf`).
 */
@Injectable()
export class PeopleDateRecords {
	readonly readers: Readonly<Record<PersonField | PayChangeField, DateReader>>;

	constructor(
		@Inject(EMPLOYEE_REPOSITORY) private readonly people: Pick<EmployeeRepository, 'get'>,
		@Inject(PAYROLL_ADVANCE_REPOSITORY) private readonly advances: Pick<PayrollAdvanceRepository, 'list'>,
		@Inject(DateRulesSettingsService) private readonly rules: Pick<DateRulesSettingsService, 'workingAges'>,
		@Inject(PAYROLL_RUN_REPOSITORY) private readonly runs: Pick<PayrollRunRepository, 'get'>,
	) {
		const form = { ask: ['payroll.edit'], enter: 'payroll.edit', place: null } as const;
		const inTheForm: DateReader = { ...form, read: async () => ({}) };
		this.readers = {
			'employee.joinedOn': {
				...form,
				read: async ({ record }) => {
					if (!record) return {};
					const person = await this.people.get(record);
					return person && this.paidFrom(person);
				},
			},
			'employee.leftOn': inTheForm,
			'employee.dateOfBirth': inTheForm,
			'employee.taxYear': { ...form, read: async () => this.taxYears(istDay(new Date())) },
			'employee.regimeChosenOn': {
				...form,
				read: async ({ record }) => regimeFacts(record),
			},
			'employee.leaveAsOf': inTheForm,
			// A cycle is about many people: each one's own days are judged on their row when it is accepted.
			'payChange.from': {
				...form,
				read: async ({ about }) => {
					if (!about) return {};
					const person = await this.people.get(about);
					return person && payFromFacts(person);
				},
			},
			'payChange.joinedBefore': { ...form, ask: ['payroll.index', 'payroll.edit'], read: async () => ({}) },
		};
	}

	/** What the employee form judges its days by. */
	async dayRules(now = new Date()): Promise<EmployeeDayRules> {
		return { today: istDay(now), ...(await this.rules.workingAges()) };
	}

	/** The days a save changes, each with what limits it; one sent as it was saved passes whatever the limits say now. */
	async daysOf(before: Employee | null, sent: PersonDays, now: Date): Promise<PersonDay[]> {
		const near = employeeDays(sent, await this.rules.workingAges(), istDay(now));
		const taxYears = await this.taxYears(istDay(now));
		const paid = before && (await this.paidFrom({ ...before, joinedOnApproximate: sent.joinedOnApproximate }));
		const days: (Omit<PersonDay, 'value'> & { value: string | null; saved: string | null | undefined })[] = [
			{
				field: 'employee.joinedOn',
				value: sent.joinedOn,
				saved: before?.joinedOn,
				path: 'joinedOn',
				record: {
					...near.joinedOn,
					precedes: [...(near.joinedOn.precedes ?? []), ...(paid?.precedes ?? [])],
				},
			},
			{
				field: 'employee.leftOn',
				value: sent.leftOn,
				saved: before?.leftOn,
				path: 'leftOn',
				record: near.leftOn,
			},
			{
				field: 'employee.dateOfBirth',
				value: sent.dateOfBirth,
				saved: before?.dateOfBirth,
				path: 'dateOfBirth',
				record: near.dateOfBirth,
			},
			...sent.taxDeclarations.flatMap(({ year, chosenOn }, at) => {
				const saved = before?.taxDeclarations.find((one) => one.year === year);
				return [
					{
						field: 'employee.taxYear' as const,
						value: year,
						saved: saved?.year,
						path: `taxDeclarations.${at}.year`,
						record: taxYears,
					},
					{
						field: 'employee.regimeChosenOn' as const,
						value: chosenOn,
						saved: saved?.chosenOn,
						path: `taxDeclarations.${at}.chosenOn`,
						// What is no year at all was refused just before.
						record: regimeFacts(year) ?? {},
					},
				];
			}),
			...(sent.openingLeave ?? []).map(({ typeKey, asOf }, at) => ({
				field: 'employee.leaveAsOf' as const,
				value: asOf,
				saved: before?.openingLeave?.find((one) => one.typeKey === typeKey)?.asOf,
				path: `openingLeave.${at}.asOf`,
				record: {},
			})),
		];
		return days.flatMap(({ value, saved, ...day }) =>
			value === null || value === saved ? [] : [{ ...day, value }],
		);
	}

	/** An approved run is final, posted or not: no route takes it back to a draft. */
	private async taxYears(today: string): Promise<DateRecordFacts> {
		const run = await this.runs.get(`${financialYearOf(today).slice(0, 4)}-03`);
		return taxYearFacts(today, !run || run.status === 'draft');
	}

	/** The first pay change and the first advance that stands; a joining day only guessed holds back no advance. */
	private async paidFrom(person: Employee): Promise<DateRecordFacts> {
		const given = (await this.advances.list(person.id)).filter(({ undone }) => !undone).map((a) => a.givenOn);
		return {
			precedes: [
				{ event: 'payChange', on: person.salaryHistory?.[1]?.from },
				{ event: 'advance', on: person.joinedOnApproximate ? null : given.sort()[0] },
			],
		};
	}
}
