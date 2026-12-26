import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { bankLedgers, cashAndBankLedgers, payingLedgerNames } from './cash-bank-ledgers';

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
