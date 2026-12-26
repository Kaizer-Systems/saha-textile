import type { Employee } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { PayrollReturnsService } from '../src/payroll/payroll-returns.service';
import { BUILT_IN_PAYROLL_RULES, rulesOf } from '../src/payroll/payroll-rules.service';

/**
 * Brief 26 B13: below ESI's headcount, the run still deducts ESI from those within its wage limit who have it on, so
 * the schemes say ESI is voluntary, as they do for PF; someone over the limit with ESI on changes nothing.
 */

/** Paid `each` rupees of basic and as much special allowance a month. */
const employee = (id: string, each: number, over: Partial<Employee> = {}) =>
	({
		id,
		name: id,
		code: '',
		locationId: 'loc_bar',
		joinedOn: '2025-04-01',
		leftOn: null,
		pfOn: false,
		esiOn: false,
		structure: { basic: each, da: 0, hra: 0, special: each, conveyance: 0, other: 0 },
		...over,
	}) as Employee;

async function esi(people: Employee[]) {
	const unused = {} as never;
	const service = new PayrollReturnsService(
		unused,
		{ list: async () => people } as never,
		unused,
		unused,
		unused,
		{
			forMonth: async () => rulesOf(BUILT_IN_PAYROLL_RULES),
			usedBy: async () => rulesOf(BUILT_IN_PAYROLL_RULES),
		} as never,
		unused,
		unused,
	);
	const line = (await service.schemes('2026-11')).find((l) => l.scheme === 'esi');
	return [line?.headcount, line?.eligible, line?.status];
}

describe('ESI in the schemes below its headcount (B13)', () => {
	it('is voluntary once someone within the wage limit has ESI on', async () => {
		// Meera's ₹32,000 is over the ₹21,000 limit; Priya's ₹18,000 is within it.
		const meera = employee('emp_meera', 16_000, { esiOn: true });
		expect(await esi([meera, employee('emp_priya', 9_000, { esiOn: true })])).toEqual([2, 1, 'voluntary']);
	});

	it('is not yet due while only someone over the limit has it on', async () => {
		const meera = employee('emp_meera', 16_000, { esiOn: true });
		expect(await esi([meera, employee('emp_priya', 9_000)])).toEqual([2, 1, 'not_yet']);
	});
});
