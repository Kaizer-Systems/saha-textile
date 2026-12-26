import { BadRequestException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { StatementsController } from '../src/reports/statements.controller';
import { isLayoutFor, StatementsService } from '../src/reports/statements.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('report_problem_', 'import_problem_');

/** The financial statements (accounts brief U2, U3): as at a day, last year beside it, and profit by location. */

const refusal = (code: string) => ({ response: { message: code } });
const owner = { userId: 'adm_1', permissions: ['accounts.index'] } as never;

const CHART = {
	groups: [],
	ledgers: [
		{ id: 'led_sales', name: 'Sales', groupId: 'g', nature: 'income', systemKey: 'sales', roles: [] },
		{ id: 'led_rent', name: 'Rent', groupId: 'g', nature: 'expense', systemKey: 'rent', roles: [] },
		{ id: 'led_cash', name: 'Cash', groupId: 'g', nature: 'asset', systemKey: 'cash', roles: [] },
	],
};
/** A layout of three lines: income, expenses and cash. */
const layout = (code: string, columns: 'thisYear' | 'thisAndLast' = 'thisAndLast') => ({
	code,
	name: `Layout ${code}`,
	version: 2,
	content: {
		kind: 'report',
		columns,
		notes: false,
		level: null,
		lines: [
			{ key: 'income', label: 'Income', parentKey: null, sources: [{ kind: 'ledger', key: 'sales' }] },
			{ key: 'expenses', label: 'Expenses', parentKey: null, sources: [{ kind: 'ledger', key: 'rent' }] },
			{ key: 'cash', label: 'Cash', parentKey: null, sources: [{ kind: 'ledger', key: 'cash' }] },
		],
	},
});
const LAYOUTS = [layout('RP-APPROP'), layout('RP-SCH3-PL'), layout('RP-SCH3-BS')];

/** Balances by day and the locations asked for (debit positive). */
const BALANCES: Record<string, Record<string, number>> = {
	'2026-11-30|': { led_sales: -500_000, led_rent: 120_000, led_cash: 380_000 },
	'2026-03-31|': { led_sales: -200_000, led_rent: 50_000, led_cash: 150_000 },
	'2025-03-31|': { led_sales: -20_000, led_rent: 5_000, led_cash: 15_000 },
	'2025-11-30|': { led_sales: -150_000, led_rent: 40_000, led_cash: 110_000 },
	'2026-11-30|loc_bar': { led_sales: -300_000, led_rent: 100_000, led_cash: 200_000 },
	'2026-03-31|loc_bar': { led_sales: -100_000, led_rent: 40_000 },
	'2026-11-30|loc_shop': { led_sales: -200_000, led_rent: 20_000 },
	'2026-03-31|loc_shop': { led_sales: -100_000, led_rent: 10_000 },
};

/** A location's own address (locations brief §9b: a location's statement prints it). */
const PLACE = {
	address: '11/1A, K.B. Bose Road',
	city: 'Barasat',
	pin: '700124',
	stateCode: '19',
	gstRegistrationId: null,
};
function build(
	options: {
		layouts?: unknown[];
		/** The layouts recording the unlocked ones adds (V-13). */
		installs?: unknown[];
		kind?: string;
		chart?: unknown;
		year?: unknown;
		entries?: Record<string, unknown[]>;
		balances?: Record<string, Record<string, number>>;
		profile?: unknown;
		registrations?: unknown[];
		shop?: unknown;
	} = {},
) {
	const balances = options.balances ?? BALANCES;
	const ledger = {
		chart: async () => options.chart ?? CHART,
		balancesAtLocations: vi.fn(
			async (day: string, _principal: unknown, only: readonly string[]) =>
				balances[`${day}|${only.join(',')}`] ?? {},
		),
		entries: vi.fn(
			async (id: string, _from: string, _to: string, _p: unknown, _only: readonly string[]) =>
				(options.entries ?? {})[id] ?? [],
		),
	};
	const years = { get: vi.fn(async (_year: string) => options.year ?? null) };
	const locations = {
		list: vi.fn(async () => [
			{ ...PLACE, id: 'loc_bar', name: 'Barasat', shortCode: 'BAR', active: true },
			{ ...PLACE, id: 'loc_shop', name: 'Shop', shortCode: 'SHP', active: true },
			{ ...PLACE, id: 'loc_old', name: 'Old godown', shortCode: 'OLD', active: false },
		]),
	};
	let layouts = options.layouts ?? LAYOUTS;
	const templates = {
		installedReports: async () => layouts,
		installUnlockedReports: vi.fn(async () => {
			layouts = [...layouts, ...(options.installs ?? [])];
		}),
		kind: async () => options.kind ?? 'private_limited',
	};
	const company = {
		getProfile: vi.fn(async () => options.profile ?? null),
		listRegistrations: vi.fn(async () => options.registrations ?? []),
	};
	const shop = { get: vi.fn(async () => options.shop ?? null) };
	const service = new StatementsService(
		ledger as never,
		templates as never,
		locations as never,
		years as never,
		company as never,
		shop as never,
	);
	return { service, ledger, locations, years, templates, company, shop };
}

describe('which installed layout a statement uses', () => {
	it('takes -BS layouts for the balance sheet and -PL ones for profit and loss', () => {
		for (const code of ['RP-SCH3-BS', 'RP-NCE-BS-PROP', 'RP-LLP-BS']) {
			expect(isLayoutFor('balanceSheet', code)).toBe(true);
			expect(isLayoutFor('profitLoss', code)).toBe(false);
		}
		expect(isLayoutFor('profitLoss', 'RP-SCH3-PL')).toBe(true);
		expect(isLayoutFor('balanceSheet', 'RP-SCH3-PL')).toBe(false);
		expect(isLayoutFor('balanceSheet', 'RP-APPROP')).toBe(false);
		expect(isLayoutFor('profitLoss', 'RP-APPROP')).toBe(false);
	});
});

describe('a statement as at a day (U2)', () => {
	it('works the installed layout out on the books: the year to a day beside the same days a year before', async () => {
		const { service, ledger } = build();
		const pl = await service.statement('profitLoss', { asAt: '2026-11-30' }, owner, '2026-12-01');
		expect(pl).toMatchObject({
			asAt: '2026-11-30',
			from: '2026-04-01',
			to: '2026-11-30',
			lastAsAt: '2025-11-30',
			compare: { from: '2025-04-01', to: '2025-11-30', blank: false },
			code: 'RP-SCH3-PL',
			name: 'Layout RP-SCH3-PL',
			version: 2,
			problems: [],
		});
		// The period's movement for income and expenses, the balance for cash; the same months a year before.
		expect(pl.rows.map((r) => [r.key, r.thisYearPaise, r.lastYearPaise])).toEqual([
			['income', 300_000, 130_000],
			['expenses', 70_000, 35_000],
			['cash', 380_000, 110_000],
		]);
		expect(ledger.balancesAtLocations).toHaveBeenCalledWith('2025-03-31', owner, []);
		const bs = await service.statement('balanceSheet', { asAt: '2026-11-30' }, owner, '2026-12-01');
		expect(bs.code).toBe('RP-SCH3-BS');
		// A balance sheet beside last year-end, as before.
		expect(bs.rows.map((r) => [r.key, r.thisYearPaise, r.lastYearPaise])).toEqual([
			['income', 300_000, 180_000],
			['expenses', 70_000, 45_000],
			['cash', 380_000, 150_000],
		]);
		// A company shows its share capital as it is: no capital account, and profit and loss never has one.
		expect([bs.capitalAccount, pl.capitalAccount]).toEqual([null, null]);
		expect(ledger.entries).not.toHaveBeenCalled();
	});

	it('reads today when no day is given, one location when asked, and only this year for a one-column layout', async () => {
		const { service, ledger } = build({ layouts: [layout('RP-NCE-PL', 'thisYear')] });
		const today = await service.statement('profitLoss', { locationId: 'loc_bar' }, owner, '2027-02-10');
		expect(today).toMatchObject({
			asAt: '2027-02-10',
			lastAsAt: null,
			compare: null,
			location: { id: 'loc_bar', name: 'Barasat' },
		});
		// February falls in the year from April before it.
		expect(ledger.balancesAtLocations).toHaveBeenCalledWith('2027-02-10', owner, ['loc_bar']);
		expect(ledger.balancesAtLocations).toHaveBeenCalledWith('2026-03-31', owner, ['loc_bar']);
		expect(today.rows.every((r) => r.lastYearPaise === null)).toBe(true);
		const now = await service.statement('profitLoss', {}, undefined);
		expect(now.asAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
	});

	it('records the unlocked layouts for P&L by location too, with or without a signed-in person (audit V-13)', async () => {
		const { service, templates } = build({ layouts: [], installs: LAYOUTS });
		await service.plByLocation({ from: '2026-04-01', to: '2026-11-30' }, undefined);
		expect(templates.installUnlockedReports).toHaveBeenCalledWith(null);
	});

	it('records the layouts the kind unlocks when none fits yet, then prints (audit V-13)', async () => {
		const { service, templates } = build({ layouts: [], installs: LAYOUTS });
		await expect(service.statement('balanceSheet', {}, owner)).resolves.toBeDefined();
		expect(templates.installUnlockedReports).toHaveBeenCalledWith('adm_1');
		const anonymous = build({ layouts: [], installs: LAYOUTS });
		await anonymous.service.statement('profitLoss', {}, undefined);
		expect(anonymous.templates.installUnlockedReports).toHaveBeenCalledWith(null);
	});

	it('refuses a statement whose layout isn’t installed', async () => {
		const refused = build({ layouts: [layout('RP-APPROP')] }).service.statement('balanceSheet', {}, owner);
		await expect(refused).rejects.toBeInstanceOf(BadRequestException);
		await expect(refused).rejects.toMatchObject(refusal('statement_not_installed'));
	});
});

describe('the owners’ funds as a capital account (revision 6, C3)', () => {
	const group = (id: string, systemKey: string, nature: string) => ({
		id,
		parentId: null,
		systemKey,
		nature,
		roles: [],
	});
	const ledgerOf = (id: string, groupId: string, nature: string, systemKey: string | null = null) => ({
		id,
		name: id,
		groupId,
		nature,
		systemKey,
		roles: [],
	});
	const BOOKS = {
		groups: [
			group('g_cap', 'capital_account', 'equity'),
			group('g_cur', 'partners_current', 'equity'),
			group('g_sales', 'sales_accounts', 'income'),
			group('g_exp', 'indirect_expenses', 'expense'),
			group('g_cash', 'cash_in_hand', 'asset'),
			group('g_spare', 'investments', 'asset'),
		],
		ledgers: [
			ledgerOf('cap', 'g_cap', 'equity', 'capital'),
			ledgerOf('draw', 'g_cap', 'equity', 'drawings'),
			ledgerOf('sales', 'g_sales', 'income'),
			ledgerOf('salaries', 'g_exp', 'expense'),
			ledgerOf('cash', 'g_cash', 'asset'),
			ledgerOf('spare', 'g_spare', 'asset', 'spare'),
		],
	};
	const groups = (...keys: string[]) => keys.map((key) => ({ kind: 'group', key }));
	const BS = {
		code: 'RP-NCE-BS-PROP',
		name: 'Balance sheet',
		version: 1,
		content: {
			kind: 'report',
			columns: 'thisYear',
			notes: false,
			level: null,
			lines: [
				{ key: 'funds', label: 'Funds', parentKey: null, sources: [] },
				{ key: 'owners_funds', label: "Owner's funds", parentKey: 'funds', sources: groups('capital_account') },
				{
					key: 'year_profit',
					label: 'Profit (loss) for the year',
					parentKey: 'owners_funds',
					sources: groups('sales_accounts', 'indirect_expenses'),
				},
				{ key: 'heading', label: 'A heading', parentKey: 'owners_funds', sources: [] },
				// Lines that read other things are kept: a ledger, and a group that isn't income or expense.
				{
					key: 'spare_note',
					label: 'Spare',
					parentKey: 'owners_funds',
					sources: [{ kind: 'ledger', key: 'spare' }],
				},
				{ key: 'mixed', label: 'Mixed', parentKey: 'owners_funds', sources: groups('investments') },
				{ key: 'cash', label: 'Cash', parentKey: null, sources: groups('cash_in_hand') },
			],
		},
	};
	// Hand-worked: capital 4,000 on 1 April, 10,000 brought in, 250 drawn, a loss of 10,280: owner's funds 3,470.
	const YEAR = {
		'2027-03-31|': { cap: -1_400_000, draw: 25_000, sales: -50_000, salaries: 1_078_000, cash: 347_000 },
		'2026-03-31|': { cap: -400_000, cash: 400_000 },
		'2027-03-31|loc_bar': { cap: -1_400_000, cash: 1_400_000 },
	};

	it('reads a proprietor’s capital account under the owner’s funds, in place of the year’s profit line', async () => {
		const { service, ledger, years } = build({
			balances: YEAR,
			layouts: [BS],
			kind: 'proprietorship',
			chart: BOOKS,
			year: { profitVoucherId: 'jv_share', closingVoucherId: 'jv_close' },
			entries: {
				cap: [{ voucherId: 'jv_in', debitPaise: 0, creditPaise: 1_000_000 }],
				draw: [{ voucherId: 'jv_d', debitPaise: 25_000, creditPaise: 0 }],
			},
		});
		const bs = await service.statement('balanceSheet', { asAt: '2027-03-31' }, owner, '2027-04-20');
		expect(bs.capitalAccount).toEqual({
			style: 'rows',
			underKey: 'owners_funds',
			replaces: ['year_profit'],
			openingOn: '2026-04-01',
			columns: [
				{
					name: '',
					openingPaise: 400_000,
					broughtInPaise: 1_000_000,
					profitPaise: -1_028_000,
					drawingsPaise: 25_000,
					otherPaise: 0,
					closingPaise: 347_000,
				},
			],
		});
		expect(bs.problems).toEqual([]);
		// The owner's funds line holds the same 3,470 the capital account ends at.
		expect(bs.rows.find((r) => r.key === 'owners_funds')?.thisYearPaise).toBe(347_000);
		expect(years.get).toHaveBeenCalledWith('2026-27');
		expect(ledger.entries).toHaveBeenCalledWith('cap', '2026-04-01', '2027-03-31', owner, []);
	});

	it('gives a firm a column per partner’s account, a year not closed yet, and none without partners’ ledgers', async () => {
		const FIRM = { ...BS, code: 'RP-NCE-BS-FIRM', content: { ...BS.content, lines: BS.content.lines.slice(0, 2) } };
		const firm = build({ balances: YEAR, layouts: [FIRM], kind: 'partnership', chart: BOOKS });
		const bs = await firm.service.statement('balanceSheet', { asAt: '2027-03-31', locationId: 'loc_bar' }, owner);
		expect([
			bs.capitalAccount?.style,
			bs.capitalAccount?.replaces,
			bs.capitalAccount?.columns.map((c) => c.name),
			// The drawings ledger held and moved nothing at Barasat, so it has no column.
		]).toEqual(['columns', [], ['cap']]);
		expect(firm.ledger.entries).toHaveBeenCalledWith('cap', '2026-04-01', '2027-03-31', owner, ['loc_bar']);
		const bare = build({ balances: YEAR, layouts: [FIRM], kind: 'llp', chart: { ...BOOKS, ledgers: [] } });
		expect((await bare.service.statement('balanceSheet', { asAt: '2027-03-31' }, owner)).capitalAccount).toBeNull();
		// A layout with no line for the owners' capital has nothing to explain.
		const plain = build({
			balances: YEAR,
			layouts: [layout('RP-NCE-BS-PROP')],
			kind: 'proprietorship',
			chart: BOOKS,
		});
		expect(
			(await plain.service.statement('balanceSheet', { asAt: '2027-03-31' }, owner)).capitalAccount,
		).toBeNull();
	});
});

describe('profit and loss by location (U3)', () => {
	it('gives each active location its own column and the total from every location together', async () => {
		const { service, locations } = build();
		const report = await service.plByLocation({ from: '2026-04-01', to: '2026-11-30' }, owner);
		expect(locations.list).toHaveBeenCalledWith(owner);
		expect(report).toMatchObject({
			from: '2026-04-01',
			to: '2026-11-30',
			code: 'RP-SCH3-PL',
			name: 'Layout RP-SCH3-PL',
			locations: [
				{ id: 'loc_bar', name: 'Barasat', shortCode: 'BAR' },
				{ id: 'loc_shop', name: 'Shop', shortCode: 'SHP' },
			],
			problems: [],
			company: { tradeName: '', kind: 'proprietorship', people: [] },
			// Owner lock (12 Dec 2026): the company's own financial year the period ends in (the setting's default here).
			financialYear: { from: '2026-04-01', to: '2027-03-31', label: '2026-27' },
		});
		const calendar = build({ profile: { financialYearStartMonth: 1 } });
		expect(
			(await calendar.service.plByLocation({ from: '2026-01-01', to: '2026-11-30' }, owner)).financialYear,
		).toEqual({ from: '2026-01-01', to: '2026-12-31', label: '2026' });
		expect(report.rows.map((r) => [r.key, r.depth, r.side, r.byLocation, r.totalPaise])).toEqual([
			['income', 0, 'credit', { loc_bar: 200_000, loc_shop: 100_000 }, 300_000],
			['expenses', 0, 'debit', { loc_bar: 60_000, loc_shop: 10_000 }, 70_000],
			['cash', 0, 'debit', { loc_bar: 200_000, loc_shop: 0 }, 380_000],
		]);
	});

	it('refuses a period that ends before it starts', async () => {
		await expect(
			build().service.plByLocation({ from: '2026-12-01', to: '2026-11-30' }, owner),
		).rejects.toMatchObject(refusal('report_period_backwards'));
	});
});

describe('cash flow and ratios for a period', () => {
	/** Cash, sales, debtors and capital: the shop sold ₹2,440 in the period and is still owed ₹1,000 of it. */
	const chart = {
		groups: [
			{ id: 'g_cash', systemKey: 'cash_in_hand', parentId: null, nature: 'asset' },
			{ id: 'g_sales', systemKey: 'sales_accounts', parentId: null, nature: 'income' },
			{ id: 'g_debtors', systemKey: 'sundry_debtors', parentId: null, nature: 'asset' },
			{ id: 'g_capital', systemKey: 'capital_account', parentId: null, nature: 'equity' },
		],
		ledgers: [
			{ id: 'led_cash', systemKey: 'cash', groupId: 'g_cash' },
			{ id: 'led_sales', systemKey: 'sales', groupId: 'g_sales' },
			{ id: 'led_debtors', systemKey: null, groupId: 'g_debtors' },
			{ id: 'led_capital', systemKey: 'capital', groupId: 'g_capital' },
		],
	};
	const balances: Record<string, Record<string, number>> = {
		'2026-03-31': { led_cash: 50_000, led_capital: -50_000 },
		'2026-11-30': { led_cash: 194_000, led_sales: -244_000, led_debtors: 100_000, led_capital: -50_000 },
	};
	const period = { from: '2026-04-01', to: '2026-11-30' };
	const setup = () => {
		const ledger = {
			chart: async () => chart,
			balancesAtLocations: vi.fn(
				async (day: string, _principal: unknown, _only: readonly string[]) => balances[day] ?? {},
			),
		};
		return {
			service: new StatementsService(
				ledger as never,
				{} as never,
				{} as never,
				{} as never,
				{} as never,
				{} as never,
			),
			ledger,
		};
	};

	it('works the cash flow out from the balances the day before the period and on its last day, at every location', async () => {
		const { service, ledger } = setup();
		const flow = await service.cashFlow(period, owner);
		expect(ledger.balancesAtLocations).toHaveBeenCalledWith('2026-03-31', owner, []);
		expect(ledger.balancesAtLocations).toHaveBeenCalledWith('2026-11-30', owner, []);
		expect(flow).toMatchObject({
			from: '2026-04-01',
			to: '2026-11-30',
			openingCash: 50_000,
			closingCash: 194_000,
			netChange: 144_000,
			sections: { operating: 144_000, investing: 0, financing: 0 },
		});
	});

	it('works the ratios out over the period’s days, both days counted', async () => {
		const { values } = await setup().service.ratios(period, owner);
		// 1 April to 30 November is 244 days: ₹1,000 owed on ₹2,440 of sales is 100 days of sales.
		expect(values.debtorDays).toBe(100);
		expect(values.grossMargin).toBe(100);
		expect(values.currentRatio).toBeNull();
	});

	it('refuses a period that ends before it starts', async () => {
		const backwards = { from: '2026-12-01', to: '2026-11-30' };
		await expect(setup().service.cashFlow(backwards, owner)).rejects.toMatchObject(
			refusal('report_period_backwards'),
		);
		await expect(setup().service.ratios(backwards, owner)).rejects.toMatchObject(
			refusal('report_period_backwards'),
		);
	});
});

describe('the statement routes', () => {
	it('hand each call to its service; the audit report needs accounts.lock, the rest accounts.index', () => {
		const statements = {
			statement: vi.fn((...args: unknown[]) => ['statement', ...args]),
			plByLocation: vi.fn((...args: unknown[]) => ['plByLocation', ...args]),
			cashFlow: vi.fn((...args: unknown[]) => ['cashFlow', ...args]),
			ratios: vi.fn((...args: unknown[]) => ['ratios', ...args]),
		};
		const books = {
			ageing: vi.fn((...args: unknown[]) => ['ageing', ...args]),
			auditReport: vi.fn((...args: unknown[]) => ['auditReport', ...args]),
		};
		const c = new StatementsController(statements as never, books as never, {} as never);
		const period = { from: '2026-04-01', to: '2026-11-30' };
		const audit = { ...period, chip: 'all', page: 1, pageSize: 50 } as const;
		expect([
			c.statement('profitLoss', { asAt: '2026-11-30' }, owner),
			c.statement('balanceSheet', {}),
			c.plByLocation(period, owner),
			c.plByLocation(period),
			c.ageing('suppliers', { asAt: '2026-03-31' }),
			c.audit(audit),
			c.cashFlow(period, owner),
			c.cashFlow(period),
			c.ratios(period, owner),
			c.ratios(period),
		]).toEqual([
			['statement', 'profitLoss', { asAt: '2026-11-30' }, owner],
			['statement', 'balanceSheet', {}, undefined],
			['plByLocation', period, owner],
			['plByLocation', period, undefined],
			['ageing', 'suppliers', { asAt: '2026-03-31' }],
			['auditReport', audit],
			['cashFlow', period, owner],
			['cashFlow', period, undefined],
			['ratios', period, owner],
			['ratios', period, undefined],
		]);
		const perm = (m: keyof StatementsController) =>
			new Reflector().get(PERMISSIONS_KEY, StatementsController.prototype[m]);
		expect([
			perm('statement'),
			perm('plByLocation'),
			perm('ageing'),
			perm('audit'),
			perm('cashFlow'),
			perm('ratios'),
		]).toEqual([
			['accounts.index'],
			['accounts.index'],
			['accounts.index'],
			['accounts.lock'],
			['accounts.index'],
			['accounts.index'],
		]);
	});
});
