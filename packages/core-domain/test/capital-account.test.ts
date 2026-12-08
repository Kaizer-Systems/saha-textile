import { describe, expect, it } from 'vitest';

import { capitalAccountColumns, capitalAccountPlan } from '../src/ledger/capital-account';

/** Revision 6, C3: the owners' funds on the balance sheet as a capital account. */

const books = {
	groups: [
		{ id: 'g_cap', parentId: null, nature: 'equity', systemKey: 'capital_account' },
		{ id: 'g_cap_sub', parentId: 'g_cap', nature: 'equity', systemKey: null },
		{ id: 'g_cur', parentId: null, nature: 'equity', systemKey: 'partners_current' },
		{ id: 'g_other', parentId: null, nature: 'liability', systemKey: 'sundry_creditors' },
	],
	ledgers: [
		{ id: 'cap', groupId: 'g_cap', name: 'Capital', systemKey: 'capital' },
		{ id: 'draw', groupId: 'g_cap', name: 'Drawings', systemKey: 'drawings' },
		{
			id: 'pl',
			groupId: 'g_cap_sub',
			name: 'Profit and loss account',
			systemKey: null,
			roles: ['profit_and_loss'],
		},
		{ id: 'cur1', groupId: 'g_cur', name: 'Partner One current account', systemKey: null },
		{ id: 'sup', groupId: 'g_other', name: 'Suppliers', systemKey: null },
	],
};

describe('which ledgers make the capital account', () => {
	it('is one column over a proprietor’s whole capital group, its drawings marked', () => {
		expect(capitalAccountPlan('proprietorship', books)).toEqual({
			style: 'rows',
			columns: [{ name: '', ledgerIds: ['cap', 'draw', 'pl'], drawingsIds: ['draw'] }],
		});
	});

	it('is a column for each partner’s capital and current account in a firm or an LLP, and none for a company', () => {
		const firm = capitalAccountPlan('partnership', books);
		expect([firm?.style, firm?.columns.map((c) => c.name)]).toEqual([
			'columns',
			['Capital', 'Drawings', 'Profit and loss account', 'Partner One current account'],
		]);
		expect(capitalAccountPlan('llp', books)?.columns).toHaveLength(4);
		expect(capitalAccountPlan('private_limited', books)).toBeNull();
		expect(capitalAccountPlan('private_limited_opc', books)).toBeNull();
	});
});

describe('the year of a capital account', () => {
	it('reads a proprietor’s year as K.R. Marketing’s: capital 4,00,000 + 10,00,000 − loss 10,28,226.24 − drawings 25,000', () => {
		const plan = capitalAccountPlan('proprietorship', books)!;
		const entries = {
			cap: [
				{ voucherId: 'jv_in', debitPaise: 0, creditPaise: 100_000_000 },
				// The year close's sharing voucher moves the loss and drawings into capital, all inside the group.
				{ voucherId: 'jv_share', debitPaise: 102_822_624 + 2_500_000, creditPaise: 0 },
			],
			draw: [
				{ voucherId: 'jv_draw', debitPaise: 2_500_000, creditPaise: 0 },
				{ voucherId: 'jv_share', debitPaise: 0, creditPaise: 2_500_000 },
			],
			pl: [
				{ voucherId: 'jv_share', debitPaise: 0, creditPaise: 102_822_624 },
				{ voucherId: 'jv_close', debitPaise: 102_822_624, creditPaise: 0 },
			],
		};
		const [column] = capitalAccountColumns(plan, {
			opening: { cap: -40_000_000 },
			closing: { cap: -34_677_376, draw: 0, pl: -102_822_624 },
			entries,
			profitVoucherId: 'jv_share',
			closingVoucherId: 'jv_close',
			yearProfitPaise: -102_822_624,
			carriedPaise: 0,
		});
		expect(column).toEqual({
			name: '',
			openingPaise: 40_000_000,
			broughtInPaise: 100_000_000,
			profitPaise: -102_822_624,
			drawingsPaise: 2_500_000,
			otherPaise: 0,
			closingPaise: 34_677_376,
		});
		// Before the year closes: the same figures, the loss and drawings still in their own ledgers.
		const [open] = capitalAccountColumns(plan, {
			opening: { cap: -40_000_000, pl: -500_000 },
			closing: { cap: -140_000_000, draw: 2_500_000, pl: -500_000 },
			entries: { cap: [entries.cap[0]!], draw: [entries.draw[0]!] },
			profitVoucherId: null,
			closingVoucherId: null,
			yearProfitPaise: -102_822_624,
			carriedPaise: 1_000_000,
		});
		expect(open).toMatchObject({
			openingPaise: 40_000_000 + 500_000 + 1_000_000,
			broughtInPaise: 100_000_000,
			drawingsPaise: 2_500_000,
			otherPaise: 0,
			closingPaise: 140_000_000 - 2_500_000 + 500_000 + 1_000_000 - 102_822_624,
		});
	});

	it('gives each partner’s account its share from the sharing voucher, other credits as brought in, debits as drawn', () => {
		const plan = { style: 'columns' as const, columns: [{ name: 'One', ledgerIds: ['cur1'], drawingsIds: [] }] };
		const [one] = capitalAccountColumns(plan, {
			opening: {},
			closing: { cur1: -36_124_741 },
			entries: {
				cur1: [
					{ voucherId: 'jv_share', debitPaise: 4_259_500, creditPaise: 42_384_241 },
					{ voucherId: 'jv_draw', debitPaise: 2_000_000, creditPaise: 0 },
					{ voucherId: 'jv_in', debitPaise: 0, creditPaise: 0 },
				],
			},
			profitVoucherId: 'jv_share',
			closingVoucherId: null,
			yearProfitPaise: 0,
			carriedPaise: 0,
		});
		expect(one).toEqual({
			name: 'One',
			openingPaise: 0,
			broughtInPaise: 0,
			profitPaise: 38_124_741,
			drawingsPaise: 2_000_000,
			otherPaise: 0,
			closingPaise: 36_124_741,
		});
		// An account no entry touched this year, and a year not closed: its balance carried, nothing moved.
		const [still] = capitalAccountColumns(plan, {
			opening: { cur1: -1_000 },
			closing: { cur1: -1_000 },
			entries: {},
			profitVoucherId: null,
			closingVoucherId: null,
			yearProfitPaise: 0,
			carriedPaise: 0,
		});
		expect(still).toMatchObject({ openingPaise: 1_000, profitPaise: 0, otherPaise: 0, closingPaise: 1_000 });
		// A partner whose account has no balance at all yet.
		const [none] = capitalAccountColumns(
			{ style: 'columns', columns: [{ name: 'Two', ledgerIds: ['cur2'], drawingsIds: [] }] },
			{
				opening: {},
				closing: {},
				entries: {},
				profitVoucherId: null,
				closingVoucherId: null,
				yearProfitPaise: 0,
				carriedPaise: 0,
			},
		);
		expect(none).toBeUndefined();
		// Any one figure keeps the column: brought in, the share, or drawings alone.
		const kept = (entries: { voucherId: string; debitPaise: number; creditPaise: number }[]) =>
			capitalAccountColumns(
				{ style: 'columns', columns: [{ name: 'Two', ledgerIds: ['cur2'], drawingsIds: [] }] },
				{
					opening: {},
					closing: {},
					entries: { cur2: entries },
					profitVoucherId: 'jv_share',
					closingVoucherId: null,
					yearProfitPaise: 0,
					carriedPaise: 0,
				},
			).length;
		expect([
			kept([{ voucherId: 'jv_in', debitPaise: 0, creditPaise: 5 }]),
			kept([{ voucherId: 'jv_share', debitPaise: 0, creditPaise: 5 }]),
			kept([{ voucherId: 'jv_out', debitPaise: 5, creditPaise: 0 }]),
		]).toEqual([1, 1, 1]);
	});
});
