import { StatePayrollRules, type PayrollRulesVersion } from '@saha-textile/contracts';
import { WEST_BENGAL_LEAVE } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { BUILT_IN_PAYROLL_RULES, PayrollRulesService } from '../src/payroll/payroll-rules.service';
import { inSteps } from './steps';

/**
 * Brief 26 B8: a new payroll rules version may not switch off a leave type, or drop a penalty rule set, that something
 * still uses, judged against the version in force before it starts: a penalty rule taking the leave, an extra working
 * day to come giving it as a day off, someone's opening leave of it, or the people a set is chosen for.
 */

const status = (error: unknown) => (error as { status?: number }).status;
const code = (error: unknown) => (error as { response?: { message?: string } }).response?.message;
/** 28 November 2026, India's time. */
const now = new Date('2026-11-28T06:00:00.000Z');

/** Half a day's CL for the third late mark in a month. */
const LATE_RULE = {
	key: 'late',
	name: 'Late marks',
	active: true,
	counts: { events: ['late'], minutes: 15 },
	when: [],
	steps: [
		{
			count: 3,
			window: { kind: 'month' },
			action: { kind: 'leave', leaveKey: 'CL', days: 0.5, thenWithoutPay: true },
		},
	],
	restart: true,
};
const STD = { key: 'std', name: 'Standard', isDefault: true, rules: [] };
const STRICT = { key: 'strict', name: 'Strict', isDefault: false, rules: [] };
/** West Bengal's types (EL, CL, SL, ML, LOP), with some switched off. */
const westBengal = (off: string[], penaltySets: unknown[]) =>
	StatePayrollRules.parse({
		stateCode: '19',
		ptFrequency: 'none',
		leaveTypes: WEST_BENGAL_LEAVE.map((t) => ({ ...t, active: !off.includes(t.key) })),
		penaltySets,
	});
/** The version in force from April: every type on, both sets. */
const APRIL = {
	...BUILT_IN_PAYROLL_RULES,
	id: 'prs_2026-04-01',
	builtIn: false,
	from: '2026-04-01',
	states: [westBengal([], [STD, STRICT])],
} as PayrollRulesVersion;
/** A later version, from February: not the one before a December version. */
const FEBRUARY = { ...APRIL, id: 'prs_2027-02-01', from: '2027-02-01' } as PayrollRulesVersion;
const december = (states: unknown[], from = '2026-12-01') =>
	({ ...BUILT_IN_PAYROLL_RULES, from, note: '', states }) as never;

const person = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	name: id,
	locationId: 'loc_bar',
	ptState: '19',
	leftOn: null,
	penaltySet: undefined,
	openingLeave: undefined,
	...over,
});
const extraDay = (day: string, locationId: string, leaveKey: string) => ({
	locationId,
	day,
	kind: 'extra',
	rules: [
		{ pay: { kind: 'multiple', times: 2 }, who: 'all', employeeIds: [] },
		{ pay: { kind: 'comp_off', leaveKey, days: 1 }, who: 'all', employeeIds: [] },
	],
});

function build(
	options: {
		people?: unknown[] | null;
		locations?: boolean;
		calendar?: Record<string, unknown[]> | null;
	} = {},
) {
	const store = { list: async () => [APRIL, FEBRUARY], insert: vi.fn(async () => undefined) };
	const calendar = { month: vi.fn(async (month: string) => options.calendar?.[month] ?? []) };
	const service = new PayrollRulesService(
		store as never,
		{ list: async () => [] } as never,
		{ append: async () => undefined } as never,
		inSteps,
		options.people === null ? null : ({ list: async () => options.people ?? [] } as never),
		options.locations === false
			? null
			: ({
					list: async () => [
						{ id: 'loc_bar', stateCode: '19' },
						{ id: 'loc_pune', stateCode: '27' },
					],
				} as never),
		options.calendar === null ? null : (calendar as never),
		null,
		// RS-LIMITS' yearly most for professional tax.
		{ limitOn: async () => 2_500, ruleSetEntries: async () => [] } as never,
	);
	return { service, store, calendar };
}
const refused = (service: PayrollRulesService, states: unknown[]) =>
	service.add(december(states), undefined, now).catch((e: unknown) => [status(e), code(e)]);

describe('a leave type switched off while still in use (B8)', () => {
	it('is refused while a penalty rule of the new version takes it', async () => {
		const { service, store } = build();
		const rules = { ...STD, rules: [LATE_RULE] };
		expect(await refused(service, [westBengal(['CL'], [rules, STRICT])])).toEqual([
			409,
			'leave_type_in_use:CL:Late marks|0|0',
		]);
		expect(store.insert).not.toHaveBeenCalled();
	});

	it('is refused while extra working days to come give it as a day off, this month or next', async () => {
		const { service, calendar } = build({
			calendar: {
				'2026-11': [
					extraDay('2026-11-29', 'loc_bar', 'CL'),
					// Past, in another State, at a location gone, and paid only: none count.
					extraDay('2026-11-15', 'loc_bar', 'CL'),
					extraDay('2026-11-30', 'loc_pune', 'CL'),
					extraDay('2026-11-30', 'loc_gone', 'CL'),
					{ ...extraDay('2026-11-30', 'loc_bar', 'CL'), kind: 'closed' },
				],
				'2026-12': [extraDay('2026-12-06', 'loc_bar', 'CL')],
			},
		});
		expect(await refused(service, [westBengal(['CL'], [STD, STRICT])])).toEqual([409, 'leave_type_in_use:CL:|2|0']);
		expect(calendar.month.mock.calls.map(([m]) => m)).toEqual(['2026-11', '2026-12']);
	});

	it('is refused while someone still on the books has opening leave of it, wherever they work', async () => {
		const { service } = build({
			people: [
				person('priya', { openingLeave: [{ typeKey: 'CL', days: 3 }] }),
				// Their location is gone: their saved State counts.
				person('amit', { locationId: 'loc_gone', openingLeave: [{ typeKey: 'CL', days: 1 }] }),
				// Left before today: not counted.
				person('gone', { leftOn: '2026-11-01', openingLeave: [{ typeKey: 'CL', days: 2 }] }),
				// Leaving later: still here.
				person('notice', { leftOn: '2026-12-31', openingLeave: [{ typeKey: 'CL', days: 1 }] }),
			],
		});
		expect(await refused(service, [westBengal(['CL'], [STD, STRICT])])).toEqual([409, 'leave_type_in_use:CL:|0|3']);
	});
});

describe('a penalty set dropped while chosen for someone (B8)', () => {
	it('is refused, naming the people who follow it', async () => {
		const { service } = build({
			people: [
				person('priya', { penaltySet: 'strict' }),
				person('amit', { penaltySet: 'strict' }),
				person('rina', { penaltySet: null }),
			],
		});
		expect(await refused(service, [westBengal([], [STD])])).toEqual([409, 'penalty_set_in_use:strict:priya;amit']);
	});
});

describe('a version nothing stops (B8)', () => {
	it('is added when what it switches off is unused, without the calendar, or without the people and locations', async () => {
		const unused = build({ calendar: null });
		await unused.service.add(december([westBengal(['CL'], [STD, STRICT])]), undefined, now);
		expect(unused.store.insert).toHaveBeenCalledOnce();
		for (const options of [{ people: null }, { locations: false }]) {
			const unchecked = build({
				...options,
				people: options.people === null ? null : [person('priya', { penaltySet: 'strict' })],
			});
			await unchecked.service.add(december([westBengal(['CL'], [STD])]), undefined, now);
			expect(unchecked.store.insert).toHaveBeenCalledOnce();
			expect(unchecked.calendar.month).not.toHaveBeenCalled();
		}
	});

	it('is judged against the built-in rules when no version comes before it', async () => {
		const { service, store } = build({ people: [person('priya', { penaltySet: 'strict' })] });
		// From March 2026, before April's version: the built-in rules had no States, so nothing is in use.
		await service.add(december([westBengal(['CL'], [])], '2026-03-01'), undefined, now);
		expect(store.insert).toHaveBeenCalledOnce();
	});
});
