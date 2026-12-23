import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { BooksExportService, TrialBalanceController } from '../src/reports/books-export';
import { ReportsModule } from '../src/reports/reports.module';

/**
 * A closed year's trial balance (FY 2025-26 audit V-18): on the year's last day it reads the books before their
 * closing, so the profit voucher is left out as the closing entries are, and the day never mixes before and after.
 * Any other day reads as before. The screen's trial balance takes the same figures as the export.
 */

const owner = { userId: 'adm_owner', permissions: ['accounts.index'] } as never;
const CHART = {
	groups: [
		{ id: 'g_inc', parentId: null, systemKey: 'sales_accounts', name: 'Sales accounts' },
		{ id: 'g_cap', parentId: null, systemKey: 'capital_account', name: 'Capital account' },
	],
	ledgers: [
		{ id: 'led_sales', name: 'Sales', groupId: 'g_inc', nature: 'income', systemKey: null, roles: [] },
		{
			id: 'led_pl',
			name: 'Profit and loss account',
			groupId: 'g_cap',
			nature: 'equity',
			systemKey: null,
			roles: ['profit_and_loss'],
		},
		{ id: 'led_capital', name: 'Capital', groupId: 'g_cap', nature: 'equity', systemKey: null, roles: ['capital'] },
	],
};
/** The year's ₹600 of sales, moved to capital by the profit voucher on 31 March. */
const PROFIT = {
	id: 'jv_profit',
	reversedById: null,
	lines: [
		{ ledgerId: 'led_pl', locationId: 'loc_bar', debitPaise: 60_000, creditPaise: 0 },
		{ ledgerId: 'led_capital', locationId: 'loc_bar', debitPaise: 0, creditPaise: 60_000 },
	],
};

function build(options: { record?: unknown; voucher?: unknown; years?: boolean } = {}) {
	const ledger = {
		chart: async () => CHART,
		balancesAtLocations: vi.fn(async (day: string) =>
			day === '2026-03-31' ? { led_sales: -60_000, led_pl: 60_000, led_capital: -160_000 } : {},
		),
	};
	const years = {
		get: vi.fn(async () => (options.record === undefined ? { profitVoucherId: 'jv_profit' } : options.record)),
	};
	const books = { getVoucher: vi.fn(async () => (options.voucher === undefined ? PROFIT : options.voucher)) };
	const service = new BooksExportService(
		books as never,
		ledger as never,
		{} as never,
		{ append: vi.fn(async () => undefined) } as never,
		options.years === false ? null : (years as never),
	);
	return { service, ledger, years, books };
}

describe('a closed year’s last day (V-18)', () => {
	it('leaves the year’s profit voucher out, so the day reads before closing', async () => {
		const { service, ledger } = build();
		expect(await service.trialBalance({ on: '2026-03-31', locationId: 'loc_bar' }, owner)).toEqual({
			on: '2026-03-31',
			balances: { led_sales: -60_000, led_pl: 60_000, led_capital: -160_000 },
			beforeClosing: true,
		});
		expect(ledger.balancesAtLocations.mock.calls[0]).toEqual(['2026-03-31', owner, ['loc_bar'], PROFIT.lines]);
		// The year before's eve: nothing carried.
		expect(ledger.balancesAtLocations.mock.calls[1]).toEqual(['2025-03-31', owner, ['loc_bar']]);
		const file = await service.export(
			{ format: 'trial_balance_csv', from: '2026-03-31', to: '2026-03-31' } as never,
			owner,
		);
		expect(file.text.split('\n')[0]).toBe('Ledger,Group,Debit,Credit');
		expect(ledger.balancesAtLocations.mock.calls[2]).toEqual(['2026-03-31', owner, [], PROFIT.lines]);
	});

	it('reads every other day, a year without a profit voucher, or one reversed, as the books stand', async () => {
		const other = build();
		expect((await other.service.trialBalance({ on: '2026-03-30' }, owner)).beforeClosing).toBe(false);
		expect(other.years.get).not.toHaveBeenCalled();
		for (const options of [
			{ record: null },
			{ record: { profitVoucherId: null } },
			{ voucher: null },
			{ voucher: { ...PROFIT, reversedById: 'jv_undo' } },
			{ years: false },
		]) {
			const { service, ledger } = build(options);
			expect((await service.trialBalance({ on: '2026-03-31' }, owner)).beforeClosing).toBe(false);
			expect(ledger.balancesAtLocations.mock.calls[0]).toEqual(['2026-03-31', owner, [], []]);
		}
	});
});

describe('the trial balance route (U4)', () => {
	it('hands the day to the service with accounts.index, and is part of the reports module', () => {
		const exports = { trialBalance: vi.fn((...args: unknown[]) => ['trialBalance', ...args]) };
		const c = new TrialBalanceController(exports as never);
		expect([c.trialBalance({ on: '2026-03-31' }, owner), c.trialBalance({ on: '2026-03-31' })]).toEqual([
			['trialBalance', { on: '2026-03-31' }, owner],
			['trialBalance', { on: '2026-03-31' }, undefined],
		]);
		expect(new Reflector().get(PERMISSIONS_KEY, TrialBalanceController.prototype.trialBalance)).toEqual([
			'accounts.index',
		]);
		expect(Reflect.getMetadata('controllers', ReportsModule)).toContain(TrialBalanceController);
	});
});
