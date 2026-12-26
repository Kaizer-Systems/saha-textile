import type { Employee, EmployeeDayRules, PayrollAdvance } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { EmployeeDayRulesController } from '../src/date-rules/date-rules.controller';
import { PersonDaysCheck } from '../src/date-rules/person-days';
import { payFromFacts, PeopleDateRecords, type PersonDays } from '../src/date-rules/records-people';
import { dateRulesOver, refusedDay } from './date-rules-memory';

/** A person's own days (date rules, Part 9): joined, left, born, the tax regime chosen, the opening leave's day. */

/** 10:30 in the morning of 26 December 2026 in India. */
const NOW = new Date('2026-12-26T05:00:00.000Z');
const AGES: Omit<EmployeeDayRules, 'today'> = {
	youngest: [{ from: '2016-07-30', to: null, years: 14 }],
	adult: [{ from: '2016-07-30', to: null, years: 18 }],
	own: null,
};
/** Asha: joined on 1 June 2025, first pay change from 1 April 2026, first advance that stands on 3 March 2026. */
const ASHA = {
	id: 'emp_asha',
	joinedOn: '2025-06-01',
	leftOn: null,
	dateOfBirth: '1990-05-03',
	taxDeclarations: [{ year: '2026-27', regime: 'new', chosenOn: '2026-04-05' }],
	openingLeave: [{ typeKey: 'EL', asOf: '2026-04-01' }],
	salaryHistory: [{ from: '2025-06-01' }, { from: '2026-04-01' }, { from: '2026-10-01' }],
} as unknown as Employee;
const NEW: PersonDays = { joinedOn: '2026-12-26', leftOn: null, dateOfBirth: null, taxDeclarations: [] };
const advance = (givenOn: string, undone: object | null = null) => ({ givenOn, undone }) as PayrollAdvance;

function setup(over: { advances?: PayrollAdvance[]; own?: number } = {}) {
	const records = new PeopleDateRecords(
		{ get: async (id) => (id === ASHA.id ? ASHA : null) },
		{ list: async () => over.advances ?? [advance('2026-08-10'), advance('2026-03-03')] },
		{ workingAges: async () => ({ ...AGES, own: over.own ?? null }) },
	);
	const check = new PersonDaysCheck(records, dateRulesOver());
	const save = (before: Employee | null, sent: Partial<PersonDays>) =>
		refusedDay(check.check(before, { ...(before ?? NEW), ...sent }, null, NOW));
	return { records, save };
}

describe('what a calendar asks of a person’s days', () => {
	it('a joining day: it can’t pass what the person was already paid on', async () => {
		const joined = setup().records.readers['employee.joinedOn'];
		expect(joined.ask).toEqual(['payroll.edit']);
		expect(await joined.read({})).toEqual({});
		expect(await joined.read({ record: 'emp_gone' })).toBeNull();
		expect(await joined.read({ record: ASHA.id })).toEqual({
			precedes: [
				{ event: 'payChange', on: '2026-04-01' },
				{ event: 'advance', on: '2026-03-03' },
			],
		});
	});

	it('an advance undone holds nothing back, nor does any for a joining day only guessed', async () => {
		const mistaken = setup({ advances: [advance('2026-03-03', { on: '2026-03-04' })] }).records;
		const read = await mistaken.readers['employee.joinedOn'].read({ record: ASHA.id });
		expect(read?.precedes?.[1]).toEqual({ event: 'advance', on: undefined });
		expect(await setup().save(ASHA, { joinedOn: '2026-03-20' })).toMatchObject({ last: '2026-03-03' });
		expect(await setup().save(ASHA, { joinedOn: '2026-03-20', joinedOnApproximate: true })).toBe('taken');
		// The first pay change still holds.
		expect(await setup().save(ASHA, { joinedOn: '2026-04-02', joinedOnApproximate: true })).toMatchObject({
			code: 'date_after_event',
			last: '2026-04-01',
		});
	});

	it('leaving, birth and leave have their limits in the form; the regime ends with its year', async () => {
		const { readers } = setup().records;
		for (const id of ['leftOn', 'dateOfBirth', 'leaveAsOf'] as const)
			expect(await readers[`employee.${id}`].read({ record: ASHA.id })).toEqual({});
		const regime = readers['employee.regimeChosenOn'];
		expect(await regime.read({ record: '2026-27' })).toEqual({
			precedes: [{ event: 'taxYearEnd', on: '2027-03-31' }],
		});
		expect([await regime.read({ record: 'emp_asha' }), await regime.read({})]).toEqual([null, null]);
	});

	it('a pay change: after the last one, or after the joining day before any; a cycle for many asks nobody', async () => {
		const { readers } = setup().records;
		const from = readers['payChange.from'];
		expect(await from.read({})).toEqual({});
		expect(await from.read({ about: 'emp_gone' })).toBeNull();
		expect(await from.read({ about: ASHA.id })).toEqual({
			first: [{ on: '2026-10-02', why: 'before_event', event: 'afterPayChange' }],
			precedes: [{ event: 'leaving', on: null }],
		});
		expect(payFromFacts({ joinedOn: '2026-12-01', leftOn: '2027-01-31' })).toEqual({
			first: [{ on: '2026-12-02', why: 'before_event', event: 'afterJoining' }],
			precedes: [{ event: 'leaving', on: '2027-01-31' }],
		});
		expect(await readers['payChange.joinedBefore'].read({})).toEqual({});
	});

	it('the form reads the ages for work and India’s day in one go', async () => {
		const { records } = setup({ own: 18 });
		// Half past midnight in India is still the evening before in London.
		expect(await records.dayRules(new Date('2026-12-26T19:00:00.000Z'))).toEqual({
			...AGES,
			today: '2026-12-27',
			own: 18,
		});
		const dayRules = vi.spyOn(records, 'dayRules').mockResolvedValue({ today: '2026-12-26' } as never);
		expect(await new EmployeeDayRulesController(records).get()).toEqual({ today: '2026-12-26' });
		expect(dayRules).toHaveBeenCalledWith();
	});
});

describe('a person’s record saved by a script', () => {
	it('refuses someone too young on the joining day, by the law and by the company’s own age', async () => {
		// 13 years old: 14 on 10 February 2027.
		expect(await setup().save(null, { joinedOn: '2027-01-01', dateOfBirth: '2013-02-10' })).toEqual({
			code: 'date_under_age',
			path: 'joinedOn',
			field: 'employee.joinedOn',
			sent: '2027-01-01',
			first: '2027-02-10',
			last: '2027-12-26',
		});
		const sixteen = { joinedOn: '2027-01-01', dateOfBirth: '2010-05-03' };
		expect(await setup().save(null, sixteen)).toBe('taken');
		// 18 only on 3 May 2028, past the year plans go: no day works yet.
		expect(await setup({ own: 18 }).save(null, sixteen)).toMatchObject({
			code: 'date_under_age',
			first: undefined,
			last: undefined,
		});
	});

	it('refuses a joining after leaving, and a leaving before joining, each by the day that is changed', async () => {
		const { save } = setup({ advances: [] });
		expect(await save(null, { joinedOn: '2026-12-01', leftOn: '2026-11-30' })).toMatchObject({
			code: 'date_after_event',
			path: 'joinedOn',
			last: '2026-11-30',
		});
		expect(await save(ASHA, { leftOn: '2025-05-31' })).toMatchObject({
			code: 'date_before_event',
			path: 'leftOn',
			first: '2025-06-01',
		});
		// A notice to the end of January, given today.
		expect(await save(ASHA, { leftOn: '2027-01-31' })).toBe('taken');
		expect(await save(ASHA, { leftOn: '2029-01-31' })).toMatchObject({ code: 'date_beyond_horizon' });
	});

	it('refuses a birth too late, a regime chosen tomorrow or after its year, and leave counted on a day to come', async () => {
		const { save } = setup();
		// 14 on 1 June 2025.
		expect(await save(ASHA, { dateOfBirth: '2027-01-01' })).toMatchObject({
			path: 'dateOfBirth',
			last: '2011-06-01',
		});
		const chosen = (year: string, chosenOn: string) =>
			({ ...ASHA.taxDeclarations[0], year, chosenOn }) as PersonDays['taxDeclarations'][0];
		expect(await save(ASHA, { taxDeclarations: [chosen('2026-27', '2026-12-27')] })).toMatchObject({
			code: 'date_after_today',
			path: 'taxDeclarations.0.chosenOn',
		});
		const late = [...ASHA.taxDeclarations, chosen('2025-26', '2026-04-01')];
		expect(await save(ASHA, { taxDeclarations: late })).toMatchObject({
			code: 'date_after_event',
			path: 'taxDeclarations.1.chosenOn',
			last: '2026-03-31',
		});
		const leave = (asOf: string) => [{ typeKey: 'CL', asOf }] as PersonDays['openingLeave'];
		expect(await save(ASHA, { openingLeave: leave('2099-01-01') })).toMatchObject({
			code: 'date_after_today',
			path: 'openingLeave.0.asOf',
		});
		expect(await save(null, { openingLeave: leave('2026-12-26') })).toBe('taken');
	});

	it('never refuses what the save leaves as it was, however young the person was', async () => {
		// 13 on the joining day, and gone before joining: old faults, untouched by a new phone number.
		const young = { ...ASHA, dateOfBirth: '2012-05-03', leftOn: '2025-01-01' };
		expect(await setup().save(young, {})).toBe('taken');
		// The birth date put right from a slip, with the joining day left alone.
		expect(await setup().save(young, { dateOfBirth: '1992-05-03' })).toBe('taken');
		expect(await setup().save(young, { dateOfBirth: '2012-05-04' })).toMatchObject({ path: 'dateOfBirth' });
	});
});
