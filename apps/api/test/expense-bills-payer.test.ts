import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY, type AuthenticatedPrincipal } from '../src/auth/session.guard';
import { ExpenseBillsController } from '../src/expense-bills/expense-bills';

import type { ExpenseBill } from '@saha-textile/contracts';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('eb_problem_', 'pur_problem_', 'undo_problem_');

/** A bill with only what the list decides by; the rest of its shape travels through untouched. */
const bill = (id: string, over: Partial<ExpenseBill> = {}) =>
	({
		id,
		locationId: 'loc_a',
		status: 'posted',
		totalINR: 5900,
		paidINR: 0,
		creditedINR: 0,
		...over,
	}) as ExpenseBill;

const BILLS = [
	bill('owed'),
	bill('part_paid', { paidINR: 5000 }),
	bill('paid', { paidINR: 5900 }),
	bill('credited', { paidINR: 4000, creditedINR: 1900 }),
	bill('elsewhere', { locationId: 'loc_b' }),
];

const person = (permissions: string[], see = ['loc_a', 'loc_b'], act = ['loc_a']) =>
	({
		userId: 'adm_1',
		permissions,
		reach: { see: { every: false, ids: see }, act: { every: false, ids: act } },
	}) as unknown as AuthenticatedPrincipal;

const routes = () => {
	const list = vi.fn(async () => BILLS);
	return { list, controller: new ExpenseBillsController({ list } as never, {} as never) };
};

describe('the expense bills a person reads', () => {
	it('gives someone who only records payments the posted bills still owed, where they work', async () => {
		const { list, controller } = routes();
		const seen = await controller.list(
			{ supplierId: 'sup_1', status: 'draft' },
			person(['purchase.payment', 'supplier.index']),
		);
		expect(seen.map((row) => row.id)).toEqual(['owed', 'part_paid']);
		// Drafts, cancelled and paid bills are never read for them, whatever the request asked for.
		expect(list).toHaveBeenCalledWith({ supplierId: 'sup_1', status: 'posted' });
	});

	it('gives whoever sees the accounts or enters bills what they asked for, where they see', async () => {
		for (const permission of ['accounts.index', 'expense_bill.create']) {
			const { list, controller } = routes();
			const seen = await controller.list({ status: 'posted' }, person([permission, 'purchase.payment']));
			expect(seen.map((row) => row.id)).toEqual(BILLS.map((row) => row.id));
			expect(list).toHaveBeenCalledWith({ status: 'posted' });
		}
	});

	it('gives nobody signed in nothing, and is open to those three permissions only', async () => {
		expect(await routes().controller.list({})).toEqual([]);
		expect(new Reflector().get(PERMISSIONS_KEY, ExpenseBillsController.prototype.list)).toEqual([
			['accounts.index', 'expense_bill.create', 'purchase.payment'],
		]);
	});
});
