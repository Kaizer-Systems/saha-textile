import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import {
	bankLedgers,
	cashAndBankLedgers,
	ledgersToPayFrom,
	payingLedgerNames,
	readPayingLedgers,
} from './cash-bank-ledgers';

describe('cash and bank ledgers', () => {
	it('keeps active ledgers under cash or a bank, however deep, and nothing without a chart', () => {
		const chart = {
			groups: [
				{ id: 'g_ca', systemKey: 'current_assets', parentId: null },
				{ id: 'g_bank', systemKey: 'bank_accounts', parentId: 'g_ca' },
				{ id: 'g_hdfc', systemKey: null, parentId: 'g_bank' },
				{ id: 'g_exp', systemKey: null, parentId: null },
			],
			ledgers: [
				{ id: 'led_hdfc', groupId: 'g_hdfc', active: true },
				{ id: 'led_old', groupId: 'g_bank', active: false },
				{ id: 'led_rent', groupId: 'g_exp', active: true },
				{ id: 'led_lost', groupId: 'g_gone', active: true },
			],
		};
		expect(cashAndBankLedgers(chart as never).map((l) => l.id)).toEqual(['led_hdfc']);
		expect(cashAndBankLedgers(undefined)).toEqual([]);
	});

	it('keeps only banks for a transfer (D3 Paid from)', () => {
		const chart = {
			groups: [
				{ id: 'g_cash', systemKey: 'cash_in_hand', parentId: null },
				{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null },
			],
			ledgers: [
				{ id: 'led_cash', groupId: 'g_cash', active: true },
				{ id: 'led_hdfc', groupId: 'g_bank', active: true },
			],
		} as never;
		expect(bankLedgers(chart).map((l) => l.id)).toEqual(['led_hdfc']);
		expect(bankLedgers(undefined)).toEqual([]);
	});

	describe('money going out leaves no cash box of a location the person doesn’t work at (R4-18)', () => {
		const chart = (othersCashBoxes?: string[], ids = ['led_bar', 'led_gar', 'led_hdfc']) =>
			({
				groups: [
					{ id: 'g_cash', systemKey: 'cash_in_hand', parentId: null },
					{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null },
				],
				ledgers: ids.map((id) => ({ id, groupId: id === 'led_hdfc' ? 'g_bank' : 'g_cash', active: true })),
				...(othersCashBoxes ? { othersCashBoxes } : {}),
			}) as never;
		const named = ({ payFrom, cash, bank, cashElsewhere }: ReturnType<typeof ledgersToPayFrom>) => [
			...[payFrom, cash, bank].map((ledgers) => ledgers.map(({ id }) => id)),
			cashElsewhere,
		];

		it('lists the boxes the person may use, and says when every cash ledger is another location’s box', () => {
			expect(named(ledgersToPayFrom(chart(['led_gar'])))).toEqual([
				['led_bar', 'led_hdfc'],
				['led_bar'],
				['led_hdfc'],
				false,
			]);
			expect(named(ledgersToPayFrom(chart(['led_bar', 'led_gar'])))).toEqual([
				['led_hdfc'],
				[],
				['led_hdfc'],
				true,
			]);
			// Every location, or a server of before: nothing is left out. Books with no cash ledger hide none.
			for (const open of [chart([]), chart()])
				expect(named(ledgersToPayFrom(open))[1]).toEqual(['led_bar', 'led_gar']);
			expect(named(ledgersToPayFrom(chart([], ['led_hdfc'])))).toEqual([['led_hdfc'], [], ['led_hdfc'], false]);
			expect(named(ledgersToPayFrom(undefined))).toEqual([[], [], [], false]);
		});

		it('tells a pop-up why it has no cash, and offers another location’s box for no money at all', async () => {
			const read = async (reply: unknown, held = ['refund.action']) => {
				const { payFrom, cash, why, whyCash } = await readPayingLedgers({ chart: () => reply } as never, held);
				return [payFrom.length, cash.length, why, whyCash];
			};
			expect(await read(of(chart(['led_bar', 'led_gar'])))).toEqual([1, 0, 'none', 'none_here']);
			expect(await read(of(chart(['led_gar'])))).toEqual([2, 1, 'none', 'none']);
			expect(await read(of(chart([], ['led_hdfc'])))).toEqual([1, 0, 'none', 'none']);
			expect(await read(throwError(() => new Error('down')))).toEqual([0, 0, 'failed', 'failed']);
			expect(await read(of(chart()), ['order.index'])).toEqual([0, 0, 'not_allowed', 'not_allowed']);
		});
	});

	it('names the accounts money is paid from, only for a person who may read them', async () => {
		const chart = vi.fn(() => of({ groups: [], ledgers: [{ id: 'led_sbi', name: 'SBI current' }] }));
		const gateway = { chart } as never;
		expect(await payingLedgerNames(gateway, ['purchase_return.settle'])).toEqual({ led_sbi: 'SBI current' });
		expect(await payingLedgerNames(gateway, ['purchase.index'])).toEqual({});
		expect(chart).toHaveBeenCalledTimes(1);
		const failing = { chart: () => throwError(() => new Error('down')) } as never;
		expect(await payingLedgerNames(failing, ['accounts.index'])).toEqual({});
	});
});
