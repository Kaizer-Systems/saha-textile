import type { AccountGroup, ChartOfAccounts, ChartTemplateContent, Ledger } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { addChartItems } from '../src/ledger/chart-additions';

/**
 * A chart template's groups and ledgers added to books that lack them (AT7): nothing of the company's is renamed, and a
 * ledger it already keeps under a template ledger's name takes that ledger's role.
 */

const AT = '2026-12-26T06:00:00.000Z';
const BEFORE = '2026-04-01T06:00:00.000Z';
const STEP = { session: 'install' };

const content = {
	kind: 'chart',
	groups: [
		{ key: 'expenses', name: 'Expenses', parentKey: null, nature: 'expense', tradingAccount: false, roles: [] },
		{ key: 'travel', name: 'Travel', parentKey: 'expenses', nature: 'expense', tradingAccount: false, roles: [] },
		{ key: 'fares', name: 'Fares', parentKey: 'travel', nature: 'expense', tradingAccount: false, roles: [] },
	],
	ledgers: [
		{ key: 'postage', name: 'Postage', groupKey: 'expenses', handPosting: true, roles: ['postage'] },
		{ key: 'train_fares', name: 'Train fares', groupKey: 'fares', handPosting: true, roles: [] },
	],
} as unknown as ChartTemplateContent;

const chart = {
	groups: [{ id: 'grp_own', systemKey: 'expenses', name: 'Our expenses', nature: 'expense' }],
	ledgers: [
		{
			id: 'led_own',
			systemKey: null,
			name: ' postage ',
			groupId: 'grp_own',
			nature: 'expense',
			active: true,
			handPosting: true,
			roles: ['courier'],
			updatedAt: BEFORE,
		},
	],
} as unknown as ChartOfAccounts;

describe('adding what a chart template has and the books lack', () => {
	it('adds the groups under their parents, the ledgers in them, and gives our own ledger the template’s role', async () => {
		const saveGroup = vi.fn(async (_group: AccountGroup, _context: unknown) => undefined);
		const addLedgers = vi.fn(async (_ledgers: readonly Ledger[], _context: unknown) => undefined);
		const changeLedger = vi.fn(async (_ledger: Ledger, _before: string, _context: unknown) => undefined);
		const books = { saveGroup, addLedgers, changeLedger };
		const added = await addChartItems(books as never, content, chart, AT, STEP);
		expect(added).toEqual(['Travel', 'Fares', 'Train fares']);
		expect(saveGroup.mock.calls.map(([group]) => [group.id, group.parentId, group.order])).toEqual([
			['grp_travel', 'grp_own', 1],
			['grp_fares', 'grp_travel', 2],
		]);
		expect(addLedgers.mock.calls.map(([made]) => made.map(({ id, groupId }) => [id, groupId]))).toEqual([
			[['led_train_fares', 'grp_fares']],
		]);
		// Ours is saved over the version it was read at, its name as we wrote it.
		expect(changeLedger.mock.calls.map(([ledger, before]) => [ledger.id, ledger.groupId, before])).toEqual([
			['led_own', 'grp_own', BEFORE],
		]);
		// All of it with the step it is part of.
		for (const save of [saveGroup, addLedgers, changeLedger])
			for (const call of save.mock.calls as unknown[][]) expect(call.at(-1)).toBe(STEP);
		const own = changeLedger.mock.calls[0]?.[0];
		expect(own).toMatchObject({ name: ' postage ', updatedAt: AT });
		expect(own?.roles).toEqual(expect.arrayContaining(['courier', 'postage']));
	});
});
