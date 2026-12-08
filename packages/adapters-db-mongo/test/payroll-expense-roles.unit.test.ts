import { beforeEach, describe, expect, it, vi } from 'vitest';

import { givePayrollExpenseRoles } from '../src/migrations/payroll-expense-roles';

/** Migration 0018 with in-memory stand-ins for the chart's groups and ledgers: no database. */
const world = vi.hoisted(() => ({
	group: null as { _id: string } | null,
	ledgers: [] as Array<{ _id: string; groupId: string; name: string; systemKey: string | null; roles?: string[] }>,
	filters: [] as unknown[],
}));
const exec = <T>(value: () => T) => ({ exec: async () => value() });

vi.mock('../src/models/index', () => ({
	AccountGroupModel: { findOne: () => ({ lean: () => exec(() => world.group) }) },
	LedgerModel: {
		exists: (filter: { roles: string }) =>
			exec(() => world.ledgers.find((l) => l.roles?.includes(filter.roles)) ?? null),
		updateOne: (filter: { groupId: string; name: string }, update: { $set: { roles: string[] } }) =>
			exec(() => {
				world.filters.push(filter);
				const found = world.ledgers.find(
					(l) =>
						l.groupId === filter.groupId &&
						l.name === filter.name &&
						l.systemKey === null &&
						!l.roles?.length,
				);
				if (found) found.roles = update.$set.roles;
				return { modifiedCount: found ? 1 : 0 };
			}),
	},
}));

describe('migration 0018: payroll’s expense ledgers gain their roles (owner, 29 Nov 2026)', () => {
	beforeEach(() => {
		world.group = { _id: 'grp_ind' };
		world.filters = [];
		world.ledgers = [
			{ _id: 'led_sal', groupId: 'grp_ind', name: 'Salaries and wages', systemKey: null, roles: [] },
			{ _id: 'led_pf', groupId: 'grp_ind', name: 'Employer PF contribution', systemKey: null },
			{
				_id: 'led_bonus_new',
				groupId: 'grp_ind',
				name: 'Bonus (2027)',
				systemKey: null,
				roles: ['bonus_expense'],
			},
			{ _id: 'led_bonus', groupId: 'grp_ind', name: 'Bonus', systemKey: null, roles: [] },
			{ _id: 'led_grat', groupId: 'grp_other', name: 'Gratuity', systemKey: null, roles: [] },
		];
	});

	it('gives each one found as payroll made it its role, once, and leaves a role some ledger plays alone', async () => {
		expect(await givePayrollExpenseRoles()).toBe('gave 2 payroll expense ledgers a role');
		expect(world.ledgers.map((l) => [l._id, l.roles])).toEqual([
			['led_sal', ['payroll_salaries']],
			['led_pf', ['employer_pf']],
			['led_bonus_new', ['bonus_expense']],
			['led_bonus', []],
			['led_grat', []],
		]);
		expect(world.filters[0]).toEqual({
			groupId: 'grp_ind',
			name: 'Salaries and wages',
			systemKey: null,
			$or: [{ roles: { $exists: false } }, { roles: { $size: 0 } }],
		});
		world.ledgers.push({ _id: 'led_esi', groupId: 'grp_ind', name: 'Employer ESI contribution', systemKey: null });
		expect(await givePayrollExpenseRoles()).toBe('gave 1 payroll expense ledger a role');
		expect(await givePayrollExpenseRoles()).toBe('gave 0 payroll expense ledgers a role');
	});

	it('does nothing in books with no chart yet', async () => {
		world.group = null;
		expect(await givePayrollExpenseRoles()).toBe('no chart yet, so no payroll ledgers to give roles to');
		expect(world.filters).toEqual([]);
	});
});
