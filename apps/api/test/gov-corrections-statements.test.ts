import type { GovCorrection } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { StatementsService } from '../src/reports/statements.service';

/**
 * Government corrections in the statements (E9, E10, 19 Dec 2026): the prior-period line's note names the period
 * each amount belongs to, and a balance sheet whose layout has the note lists the demands under appeal on its day.
 */

const owner = { userId: 'adm_1', permissions: ['accounts.index'] } as never;
const group = (id: string, nature: string, parentId: string | null = null) => ({
	id,
	systemKey: id,
	name: id,
	parentId,
	nature,
	roles: [],
});
const ledgerOf = (id: string, groupId: string, nature: string) => ({
	id,
	systemKey: id,
	name: `Ledger ${id}`,
	groupId,
	nature,
	roles: [],
});
const CHART = {
	groups: [
		group('capital_account', 'equity'),
		group('loans_and_advances', 'asset'),
		group('bank_accounts', 'asset'),
		group('sales_accounts', 'income'),
		group('indirect_expenses', 'expense'),
		group('prior_period_items', 'expense', 'indirect_expenses'),
	],
	ledgers: [
		ledgerOf('capital', 'capital_account', 'equity'),
		ledgerOf('protest', 'loans_and_advances', 'asset'),
		ledgerOf('hdfc', 'bank_accounts', 'asset'),
		ledgerOf('sales', 'sales_accounts', 'income'),
		ledgerOf('rent', 'indirect_expenses', 'expense'),
		ledgerOf('gst_ep', 'prior_period_items', 'expense'),
	],
};
const groups = (...keys: string[]) => keys.map((key) => ({ kind: 'group', key }));
const content = (lines: unknown[], over: Record<string, unknown> = {}) => ({
	kind: 'report',
	columns: 'thisYear',
	notes: true,
	level: null,
	lines,
	...over,
});
const PL = {
	code: 'RP-NCE-PL',
	name: 'Profit and loss account (non-corporate)',
	version: 2,
	content: content([
		{ key: 'income', label: 'Income', parentKey: null, sources: groups('sales_accounts') },
		{ key: 'expenses', label: 'Expenses', parentKey: null, sources: [] },
		{
			key: 'other',
			label: 'Other expenses',
			parentKey: 'expenses',
			sources: groups('indirect_expenses'),
			except: groups('prior_period_items'),
		},
		{
			key: 'prior',
			label: 'Prior-period items',
			parentKey: 'expenses',
			sources: groups('prior_period_items'),
			noteRows: 'periods',
		},
		// A line in a loop is never placed: it reads nothing.
		{ key: 'loop_a', label: 'Loop', parentKey: 'loop_b', sources: [], noteRows: 'periods' },
		{ key: 'loop_b', label: 'Loop', parentKey: 'loop_a', sources: [] },
		{ key: 'profit', label: 'Profit', parentKey: null, sources: groups('sales_accounts', 'indirect_expenses') },
	]),
};
const BS = (over: Record<string, unknown> = { contingentNote: 'Contingent liabilities' }) => ({
	code: 'RP-NCE-BS-PROP',
	name: 'Balance sheet',
	version: 6,
	content: content(
		[
			{
				key: 'funds',
				label: 'Funds',
				parentKey: null,
				sources: groups('capital_account', 'sales_accounts', 'indirect_expenses'),
			},
			{ key: 'assets', label: 'Assets', parentKey: null, sources: groups('loans_and_advances', 'bank_accounts') },
		],
		over,
	),
});
const correction = (over: Partial<GovCorrection>): GovCorrection => ({
	id: 'gc_1',
	number: 'GC/26-27/0001',
	tax: 'income_tax',
	form: 'assessment_order',
	period: { kind: 'year', year: '2023-24' },
	returnType: null,
	foundBy: 'department',
	order: { date: '2026-11-12', reference: '' },
	whatWasWrong: 'Cash deposits not explained',
	demand: { taxPaise: 12_000_000, interestPaise: 4_320_000, lateFeePaise: 0, penaltyPaise: 6_000_000 },
	status: 'under_appeal',
	appeal: { filedOn: '2026-12-05', note: '' },
	locationId: 'loc_kol',
	payments: [],
	decision: null,
	version: 0,
	createdAt: '2026-11-14T10:00:00.000Z',
	createdBy: null,
	updatedAt: '2026-11-14T10:00:00.000Z',
	updatedBy: null,
	...over,
});
const DRC03 = correction({
	id: 'gc_2',
	number: 'GC/26-27/0002',
	tax: 'gst',
	form: 'drc03',
	period: { kind: 'month', month: '2025-10' },
	returnType: 'GSTR-1',
	order: null,
	appeal: null,
	status: 'paid',
	payments: [
		{
			id: 'gcp_1',
			kind: 'settle',
			against: 'demand',
			split: { taxPaise: 1_800_000, interestPaise: 0, lateFeePaise: 0, penaltyPaise: 0 },
			refundInterestPaise: 0,
			challan: 'CPIN 1',
			paidOn: '2026-11-20',
			bankLedgerId: 'hdfc',
			journalVoucherId: 'jv_1',
			journalNumber: 'JV/26-27/000300',
			narration: 'Paid with the DRC-03 for Oct 2025 (GC/26-27/0002)',
			lines: [
				{
					ledgerId: 'gst_ep',
					role: 'gst_earlier_periods',
					locationId: 'loc_kol',
					debitPaise: 1_800_000,
					creditPaise: 0,
				},
				{ ledgerId: 'hdfc', role: 'bank', locationId: 'loc_kol', debitPaise: 0, creditPaise: 1_800_000 },
			],
			at: '2026-11-20T10:00:00.000Z',
			by: null,
		},
	],
});
const BALANCES: Record<string, Record<string, number>> = {
	'2026-12-31': { capital: -1_000_000, sales: -5_000_000, rent: 1_000_000, gst_ep: 2_000_000, hdfc: 3_000_000 },
};

function build(layouts: unknown[], corrections: GovCorrection[] | null) {
	const forStatements = vi.fn(async () => corrections ?? []);
	const service = new StatementsService(
		{
			chart: async () => CHART,
			balancesAtLocations: async (day: string) => BALANCES[day] ?? {},
			entries: async () => [],
		} as never,
		{
			installedReports: async () => layouts,
			installUnlockedReports: vi.fn(),
			kind: async () => 'proprietorship',
		} as never,
		{ list: async () => [{ id: 'loc_kol', name: 'Kolkata warehouse', active: true }] } as never,
		{ get: async () => null } as never,
		{
			getProfile: async () => ({
				kind: 'proprietorship',
				booksStartOn: '2025-04-01',
				financialYearStartMonth: 4,
			}),
			listRegistrations: async () => [],
		} as never,
		{ get: async () => null } as never,
		null,
		corrections ? ({ forStatements } as never) : null,
	);
	return { service, forStatements };
}

describe('the prior-period note (E9)', () => {
	it('names the period and correction behind each amount, and anything else as other entries', async () => {
		const { service } = build([PL, BS()], [DRC03]);
		const pl = await service.statement(
			'profitLoss',
			{ from: '2026-04-01', to: '2026-12-31', compare: 'none' } as never,
			owner,
		);
		const note = pl.notes.find((n) => n.key === 'prior');
		expect(note?.rows).toEqual([
			{ ledgerId: null, label: 'Oct 2025 · GSTR-1 · GC/26-27/0002', words: null, paise: 1_800_000 },
			{ ledgerId: null, label: 'Other entries', words: null, paise: 200_000 },
		]);
		expect(pl.lines.find((l) => l.key === 'other')?.thisPaise).toBe(1_000_000);
		expect(pl.notes.some((n) => n.kind === 'contingent')).toBe(false);
	});

	it('reads only the chosen location’s amounts', async () => {
		const { service } = build([PL, BS()], [DRC03]);
		const pl = await service.statement(
			'profitLoss',
			{ from: '2026-04-01', to: '2026-12-31', compare: 'none', locationId: 'loc_far' } as never,
			owner,
		);
		expect(pl.notes.find((n) => n.key === 'prior')?.rows).toEqual([
			{ ledgerId: null, label: 'Other entries', words: null, paise: 2_000_000 },
		]);
	});
});

describe('the contingent liabilities note (E10)', () => {
	it('lists each demand under appeal on the balance sheet’s day, after the other notes', async () => {
		const { service } = build([PL, BS()], [correction({}), DRC03]);
		const bs = await service.statement('balanceSheet', { asAt: '2026-12-31', compare: 'none' } as never, owner);
		expect(bs.notes.at(-1)).toMatchObject({
			key: 'contingent',
			kind: 'contingent',
			title: 'Contingent liabilities',
			paise: 22_320_000,
			rows: [
				{
					label: 'GC/26-27/0001 · Income tax, FY 2023-24: assessment order of 12 Nov 2026, under appeal',
					paise: 22_320_000,
				},
			],
		});
	});

	it('reads the register only when a layout asks for it', async () => {
		const { service, forStatements } = build(
			[{ ...PL, content: content(PL.content.lines.slice(0, 3)) }, BS({})],
			[correction({})],
		);
		const bs = await service.statement('balanceSheet', { asAt: '2026-12-31', compare: 'none' } as never, owner);
		expect(bs.notes.some((n) => n.kind === 'contingent')).toBe(false);
		expect(forStatements).not.toHaveBeenCalled();
		const without = build([PL, BS()], null);
		const plain = await without.service.statement(
			'balanceSheet',
			{ asAt: '2026-12-31', compare: 'none' } as never,
			owner,
		);
		expect(plain.notes.some((n) => n.kind === 'contingent')).toBe(false);
	});
});
