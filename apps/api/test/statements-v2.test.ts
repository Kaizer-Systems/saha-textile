import { Reflector } from '@nestjs/core';
import {
	CompanyProfile,
	type FinancialStatement,
	type PlByLocation,
	type StatementCompany,
} from '@saha-textile/contracts';
import { ourBlocks } from '@saha-textile/core-domain';
import ExcelJS from 'exceljs';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import {
	byLocationDocument,
	financialYear,
	headerLines,
	inr,
	lineWords,
	longDay,
	noteWords,
	partnersTable,
	shortDay,
	statementDocument,
	statementFooter,
	statementHtml,
	statementWorkbook,
} from '../src/reports/statement-documents';
import { StatementFilesService } from '../src/reports/statement-files.service';
import { StatementsController } from '../src/reports/statements.controller';
import { yearStartMonthOf } from '../src/common/company-year';
import { StatementsService } from '../src/reports/statements.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('report_problem_', 'import_problem_');

/**
 * Statements brief v2 (owner, 7 Dec 2026): one company profit and loss for a period, a balance sheet with its checks,
 * the business's header, notes numbered across both, and the statements as a real PDF and a real Excel file.
 */

const owner = { userId: 'adm_1', permissions: ['accounts.index'] } as never;
const group = (id: string, nature: string, parentId: string | null = null, roles: string[] = []) => ({
	id,
	systemKey: id,
	name: id,
	parentId,
	nature,
	roles,
});
const ledgerOf = (id: string, groupId: string, nature: string, roles: string[] = []) => ({
	id,
	systemKey: id,
	name: `Ledger ${id}`,
	groupId,
	nature,
	roles,
});
const CHART = {
	groups: [
		group('capital_account', 'equity'),
		group('bank_od', 'liability'),
		group('suspense_account', 'liability'),
		group('bank_accounts', 'asset'),
		group('sales_accounts', 'income'),
		group('indirect_expenses', 'expense'),
	],
	ledgers: [
		ledgerOf('capital', 'capital_account', 'equity'),
		ledgerOf('difference', 'suspense_account', 'liability', ['opening_balance_difference']),
		ledgerOf('hdfc', 'bank_accounts', 'asset'),
		ledgerOf('sbi', 'bank_accounts', 'asset'),
		ledgerOf('sales', 'sales_accounts', 'income'),
		ledgerOf('rent', 'indirect_expenses', 'expense'),
	],
};
const groups = (...keys: string[]) => keys.map((key) => ({ kind: 'group', key }));
const content = (lines: unknown[]) => ({ kind: 'report', columns: 'thisAndLast', notes: true, level: null, lines });
const PL = {
	code: 'RP-NCE-PL',
	name: 'Profit and loss account (non-corporate)',
	version: 1,
	content: content([
		{ key: 'income', label: 'Income', parentKey: null, sources: [] },
		{ key: 'revenue', label: 'Revenue', parentKey: 'income', sources: groups('sales_accounts') },
		{ key: 'expenses', label: 'Expenses', parentKey: null, sources: [] },
		{ key: 'other', label: 'Other expenses', parentKey: 'expenses', sources: groups('indirect_expenses') },
		{
			key: 'profit',
			label: 'Profit (loss) for the year',
			parentKey: null,
			sources: groups('sales_accounts', 'indirect_expenses'),
		},
	]),
};
const BS = {
	code: 'RP-NCE-BS-PROP',
	name: 'Balance sheet (non-corporate, proprietorship)',
	version: 5,
	content: content([
		{ key: 'funds', label: 'Funds and liabilities', parentKey: null, sources: [] },
		{ key: 'owners', label: "Owner's funds", parentKey: 'funds', sources: groups('capital_account') },
		{ key: 'year', label: 'Profit', parentKey: 'owners', sources: groups('sales_accounts', 'indirect_expenses') },
		{ key: 'borrowings', label: 'Borrowings', parentKey: 'funds', sources: groups('bank_od') },
		{ key: 'other', label: 'Other current liabilities', parentKey: 'funds', sources: groups('suspense_account') },
		{ key: 'assets', label: 'Assets', parentKey: null, sources: [] },
		{ key: 'bank', label: 'Cash and bank balances', parentKey: 'assets', sources: groups('bank_accounts') },
	]),
};
/** The books' first year: HDFC overdrawn by ₹400 on 31 March 2026, ₹100 apart in the opening balances. */
const BALANCES: Record<string, Record<string, number>> = {
	'2026-03-31': { capital: -1_000, hdfc: -40_000, sbi: 140_000, sales: -200_000, rent: 100_000 },
	'2025-03-31': { capital: -1_000, sbi: 900, difference: 100 },
	'2024-03-31': {},
	'2025-09-30': { capital: -1_000, sbi: 1_000, sales: -50_000, rent: 50_000 },
};
const PROFILE = {
	kind: 'proprietorship',
	legalName: 'Ananya Sen',
	tradeName: 'K.R. Marketing',
	pan: 'DBYPS6736R',
	cin: null,
	llpin: null,
	booksStartOn: '2025-04-01',
	proprietor: { name: 'Ananya Sen', pan: 'DBYPS6736R', openingCapitalINR: 0 },
	partners: [],
	directors: [],
};
const SHOP = {
	legalName: 'Ananya Sen',
	tradeName: 'K.R. Marketing',
	gstin: '19DBYPS6736R1ZZ',
	address: '11/1A, K.B. Bose Road\nBarasat, North 24 Parganas',
	city: 'Barasat',
	pin: '700124',
};
const REGISTRATIONS = [
	{ id: 'reg_tr', gstin: '16DBYPS6736R1Z5', stateCode: '16', active: true },
	{ id: 'reg_wb', gstin: '19DBYPS6736R1ZZ', stateCode: '19', active: true },
	{ id: 'reg_br', gstin: '10DBYPS6736R1ZZ', stateCode: '10', active: false },
];
/** Locations brief §9b: a location's own details, printed on its statement. */
const BARASAT = {
	id: 'loc_bar',
	name: 'Barasat warehouse',
	shortCode: 'BAR',
	active: true,
	address: '11/1A, K.B. Bose Road\nNear the station',
	city: 'Barasat',
	pin: '700124',
	stateCode: '19',
	gstRegistrationId: 'reg_wb',
};

function build(
	options: {
		layouts?: unknown[];
		profile?: unknown;
		shop?: unknown;
		registrations?: unknown[];
		locations?: unknown[];
		record?: (year: string) => unknown;
		evaluate?: unknown;
	} = {},
) {
	const ledger = {
		chart: async () => CHART,
		balancesAtLocations: vi.fn(async (day: string) => BALANCES[day] ?? {}),
		entries: vi.fn(async () => []),
	};
	const templates = {
		installedReports: async () => options.layouts ?? [PL, BS],
		installUnlockedReports: vi.fn(),
		kind: async () => 'proprietorship',
	};
	const locations = {
		list: vi.fn(async () => options.locations ?? [BARASAT]),
	};
	const years = { get: vi.fn(async (year: string) => options.record?.(year) ?? null) };
	const company = {
		getProfile: async () => ('profile' in options ? options.profile : PROFILE),
		listRegistrations: async () => options.registrations ?? REGISTRATIONS,
	};
	const shop = { get: async () => ('shop' in options ? options.shop : SHOP) };
	const service = new StatementsService(
		ledger as never,
		templates as never,
		locations as never,
		years as never,
		company as never,
		shop as never,
		null,
		null,
		options.evaluate ? ({ evaluate: options.evaluate } as never) : null,
	);
	return { service, ledger };
}

describe('the business on a statement’s header', () => {
	it('names the proprietor and PAN, the address on one line and every active GSTIN, the principal place first', async () => {
		expect(await build().service.header(PROFILE as never)).toEqual({
			tradeName: 'K.R. Marketing',
			legalName: 'Ananya Sen',
			kind: 'proprietorship',
			pan: 'DBYPS6736R',
			cin: null,
			llpin: null,
			people: [{ name: 'Ananya Sen', role: 'proprietor' }],
			address: '11/1A, K.B. Bose Road, Barasat, North 24 Parganas, West Bengal 700124',
			place: 'Barasat',
			gstins: [
				{ gstin: '19DBYPS6736R1ZZ', state: 'West Bengal' },
				{ gstin: '16DBYPS6736R1Z5', state: 'Tripura' },
			],
			// §9: the shop's phone and email (none saved here); §9b: the whole business, no location of its own.
			phone: '',
			email: '',
			here: null,
		});
	});

	it('prints a location’s own address, State and GSTIN on its statement (locations brief §9b)', async () => {
		const { service } = build({ shop: { ...SHOP, phone: '+91 33 0000 0000', email: 'wecare@saha-textile.test' } });
		const header = await service.header(PROFILE as never, BARASAT as never);
		expect(header).toMatchObject({ phone: '+91 33 0000 0000', email: 'wecare@saha-textile.test' });
		expect(header.here).toEqual({
			address: '11/1A, K.B. Bose Road, Near the station, Barasat, West Bengal 700124',
			gstin: '19DBYPS6736R1ZZ',
			state: 'West Bengal',
			place: 'Barasat',
		});
		const here = async (location: Record<string, unknown>) =>
			(await service.header(PROFILE as never, { ...BARASAT, ...location } as never)).here;
		// The city already in its lines is not repeated; a registration in another State names that State.
		expect(await here({ address: 'Barasat Main Road', gstRegistrationId: 'reg_tr' })).toEqual({
			address: 'Barasat Main Road, West Bengal 700124',
			gstin: '16DBYPS6736R1Z5',
			state: 'Tripura',
			place: 'Barasat',
		});
		// No registration of its own: no GSTIN, the location's State; a State code the list doesn't know reads as is.
		expect(await here({ gstRegistrationId: null, stateCode: '99', city: '', pin: '' })).toEqual({
			address: '11/1A, K.B. Bose Road, Near the station, 99',
			gstin: null,
			state: '99',
			place: '',
		});
		expect(
			await (
				await build({ registrations: [{ id: 'reg_x', gstin: '99X', stateCode: '99', active: true }] })
			).service.header(PROFILE as never, { ...BARASAT, gstRegistrationId: 'reg_x' } as never),
		).toMatchObject({ here: { gstin: '99X', state: '99' } });
	});

	it('starts from Shop details until the company is saved, and from its GSTIN when none is registered', async () => {
		const { service } = build({ registrations: [] });
		const shop = { ...SHOP, address: '12 Lake Road', tradeName: '', gstin: '19DBYPS6736R1ZZ' };
		const header = await build({ shop, registrations: [] }).service.header(null);
		expect(header).toMatchObject({
			tradeName: 'Ananya Sen',
			kind: 'proprietorship',
			pan: 'DBYPS6736R',
			people: [{ name: 'Ananya Sen', role: 'proprietor' }],
			address: '12 Lake Road, Barasat, West Bengal 700124',
			gstins: [{ gstin: '19DBYPS6736R1ZZ', state: 'West Bengal' }],
		});
		// A State the list doesn't know reads its code, an unknown GSTIN's State nothing.
		expect(
			(await build({ registrations: [{ gstin: '99X', stateCode: '99', active: true }] }).service.header(null))
				.gstins,
		).toEqual([{ gstin: '99X', state: '99' }]);
		expect(
			(await build({ shop: { ...SHOP, gstin: '99ABCDE1234F1Z5' }, registrations: [] }).service.header(null))
				.gstins,
		).toEqual([{ gstin: '99ABCDE1234F1Z5', state: '' }]);
		expect(await service.header({ ...PROFILE, pan: null, proprietor: null } as never)).toMatchObject({
			pan: 'DBYPS6736R',
		});
		// No GSTIN yet: the address has no State, and there is no GSTIN line.
		expect(
			await build({ shop: { ...SHOP, gstin: null, city: '' }, registrations: [] }).service.header(
				PROFILE as never,
			),
		).toMatchObject({
			address: '11/1A, K.B. Bose Road, Barasat, North 24 Parganas, 700124',
			gstins: [],
			pan: 'DBYPS6736R',
		});
		// Nothing saved anywhere: no names, no address, no GSTIN, nobody to sign.
		expect(await build({ shop: null, registrations: [] }).service.header(null)).toEqual({
			tradeName: '',
			legalName: '',
			kind: 'proprietorship',
			pan: null,
			cin: null,
			llpin: null,
			people: [],
			address: '',
			place: '',
			gstins: [],
			phone: '',
			email: '',
			here: null,
		});
	});

	it('has a firm’s partners, an LLP’s designated partners (or all), and a company’s directors sign', async () => {
		const { service } = build();
		const partners = [
			{ name: 'A Sen', designated: true },
			{ name: 'B Sen', designated: false },
		];
		const people = async (profile: Record<string, unknown>) =>
			(await service.header({ ...PROFILE, ...profile } as never)).people;
		expect(await people({ kind: 'partnership', partners })).toEqual([
			{ name: 'A Sen', role: 'partner' },
			{ name: 'B Sen', role: 'partner' },
		]);
		expect(await people({ kind: 'llp', partners })).toEqual([{ name: 'A Sen', role: 'designatedPartner' }]);
		expect(await people({ kind: 'llp', partners: [partners[1]] })).toEqual([{ name: 'B Sen', role: 'partner' }]);
		expect(await people({ kind: 'llp', partners: undefined })).toEqual([]);
		expect(await people({ kind: 'partnership', partners: undefined })).toEqual([]);
		expect(await people({ kind: 'private_limited', directors: [{ name: 'C Sen' }] })).toEqual([
			{ name: 'C Sen', role: 'director' },
		]);
		expect(await people({ kind: 'private_limited_opc', directors: undefined })).toEqual([]);
		expect(await people({ proprietor: null, legalName: '' })).toEqual([{ name: 'Ananya Sen', role: 'proprietor' }]);
	});
});

describe('profit and loss for a period, a balance sheet as at a day (U2)', () => {
	it('reads the year to its last day, blank the year before the books started, loss taken to capital', async () => {
		const { service } = build();
		const pl = await service.statement('profitLoss', { from: '2025-04-01', to: '2026-03-31' }, owner);
		expect(pl).toMatchObject({
			kind: 'profitLoss',
			from: '2025-04-01',
			to: '2026-03-31',
			compare: { from: '2024-04-01', to: '2025-03-31', blank: true },
			booksStartOn: '2025-04-01',
			location: null,
		});
		expect(pl.lines.map((l) => [l.kind, l.words, l.note, l.thisPaise, l.lastPaise])).toEqual([
			['heading', null, null, null, null],
			['line', null, 1, 200_000, null],
			['total', 'totalOf', null, 200_000, null],
			['heading', null, null, null, null],
			['line', null, 2, 100_000, null],
			['total', 'totalOf', null, 100_000, null],
			['grand', 'profitYearCapital', null, 100_000, null],
		]);
	});

	it('checks the open gift card lots against Gift cards outstanding on the whole business’s balance sheet', async () => {
		const made = build();
		const lots = vi.fn(async () => 500_000);
		Object.assign(made.service, { giftCards: { outstandingPaiseBefore: lots } });
		const bs = await made.service.statement('balanceSheet', { asAt: '2026-03-31' }, owner);
		expect(lots).toHaveBeenCalledWith('2026-03-31T18:30:00.000Z');
		expect(bs.checks.at(-1)).toEqual({
			kind: 'giftCardsApart',
			column: 'this',
			paise: 0,
			line: null,
			cleared: null,
			lotsPaise: 500_000,
		});
		// No gift card ledger and no lots: nothing to say; a location's balance sheet never checks.
		lots.mockResolvedValueOnce(0);
		expect(
			(await made.service.statement('balanceSheet', { asAt: '2026-03-31' }, owner)).checks.some((c) =>
				c.kind.startsWith('giftCards'),
			),
		).toBe(false);
		const there = await made.service.statement(
			'balanceSheet',
			{ asAt: '2026-03-31', locationId: 'loc_bar' },
			owner,
		);
		expect(there.checks.some((c) => c.kind.startsWith('giftCards'))).toBe(false);
		expect(lots).toHaveBeenCalledTimes(2);
	});

	it('moves the overdrawn bank to borrowings, checks both sides and numbers its notes after the profit and loss', async () => {
		const bs = await build().service.statement('balanceSheet', { asAt: '2026-03-31' }, owner);
		expect(bs.compare).toEqual({ from: '2025-03-31', to: '2025-03-31', blank: false });
		expect(bs.lines.map((l) => [l.key, l.note, l.thisPaise, l.lastPaise, l.warn])).toEqual([
			['funds', null, null, null, []],
			['owners', 3, 101_000, 1_000, []],
			['borrowings', 4, 40_000, 0, []],
			['other', null, 0, -100, ['last']],
			['funds:total', null, 141_000, 900, []],
			['assets', null, null, null, []],
			['bank', 5, 140_000, 900, []],
			['assets:total', null, 140_000, 900, []],
		]);
		expect(bs.notes[1]?.rows).toEqual([
			{ ledgerId: 'hdfc', label: 'Ledger hdfc', words: 'overdraft', paise: 40_000 },
		]);
		expect(bs.checks).toEqual([
			{ kind: 'unbalanced', column: 'this', paise: 1_000, line: null, cleared: null },
			{ kind: 'openingDifference', column: 'last', paise: 100, line: 'Other current liabilities', cleared: true },
		]);
	});

	it('reads a part of a year as a period, compared with nothing, at one location', async () => {
		const { service, ledger } = build();
		const half = await service.statement(
			'profitLoss',
			{ from: '2025-04-01', to: '2025-09-30', compare: 'none', locationId: 'loc_bar' },
			owner,
		);
		expect(half).toMatchObject({
			compare: null,
			lastAsAt: null,
			location: { id: 'loc_bar', name: 'Barasat warehouse' },
		});
		expect(half.lines.at(-1)?.words).toBe('profitPeriodCapital');
		expect(ledger.balancesAtLocations).toHaveBeenCalledWith('2025-09-30', owner, ['loc_bar']);
		// A location the person can't see reads as no location.
		const elsewhere = await service.statement('balanceSheet', { to: '2026-03-31', locationId: 'loc_far' }, owner);
		expect(elsewhere.location).toBeNull();
		await expect(
			service.statement('profitLoss', { from: '2026-04-02', to: '2026-04-01' }, owner),
		).rejects.toMatchObject({ response: { message: 'report_period_backwards' } });
	});

	it('blanks a balance sheet’s compared day before the books’ opening, numbers from 1 with no profit layout', async () => {
		const early = await build().service.statement('balanceSheet', { asAt: '2025-03-31' }, owner);
		expect(early.compare).toEqual({ from: '2024-03-31', to: '2024-03-31', blank: true });
		const alone = await build({
			layouts: [BS],
			profile: { ...PROFILE, booksStartOn: null, kind: 'partnership' },
		}).service.statement('balanceSheet', { asAt: '2026-03-31' }, owner);
		expect(alone.notes[0]?.number).toBe(1);
		expect(alone.compare?.blank).toBe(false);
		const firm = await build({ profile: null }).service.statement('profitLoss', { to: '2026-03-31' }, owner);
		expect(firm.lines.at(-1)?.words).toBe('profitYearCapital');
	});

	it('says in the notes what the year’s close settled by a person’s word (A-27, C-19)', async () => {
		const mark = (reason: string) => ({
			reason,
			by: 'adm_owner',
			byName: 'Ananya Sen',
			at: '2026-04-20T05:00:00Z',
		});
		const row = (locationId: string, name: string, patch: object) => ({
			locationId,
			name,
			how: 'counted_on_year_end',
			countId: null,
			countNumber: null,
			countedOn: null,
			daysFromYearEnd: null,
			mark: null,
			notCountedItems: null,
			...patch,
		});
		const settled = [
			row('loc_bar', 'Barasat warehouse', { how: 'not_counted', mark: mark('Shut for repairs') }),
			row('loc_salt', 'Salt Lake store', {
				how: 'worked_back',
				countId: 'cnt_9',
				countNumber: 'SC/9',
				countedOn: '2026-05-20',
				daysFromYearEnd: 50,
				mark: mark('Counters on leave'),
			}),
			row('loc_godown', 'Godown', { countedOn: '2026-03-31', daysFromYearEnd: 0 }),
		];
		const payrollOutside = {
			'2025-05': mark('Paid by the old software'),
			'2025-04': mark('Paid by the old software'),
			'2025-12': mark('Paid in cash'),
		};
		const locations = [
			BARASAT,
			{ ...BARASAT, id: 'loc_salt', name: 'Salt Lake store', warehouse: true },
			{ ...BARASAT, id: 'loc_godown', name: 'Godown', warehouse: true },
		];
		const closed = build({
			locations,
			record: () => ({ closedAt: '2026-06-01T05:00:00Z', stockBasis: settled, payrollOutside }),
		}).service;
		const asAt = (service: typeof closed, day: string, locationId?: string) =>
			service.statement('balanceSheet', { asAt: day, ...(locationId ? { locationId } : {}) }, owner);

		const sheet = await asAt(closed, '2026-03-31');
		const stock = sheet.notes.at(-1);
		expect(stock).toMatchObject({ kind: 'stockCount', rows: [], paise: 0 });
		expect(stock?.number).toBe((sheet.notes[0]?.number ?? 0) + sheet.notes.length - 1);
		const document = statementDocument(sheet, true);
		expect(document.notes.at(-1)).toEqual({
			number: stock?.number,
			title: 'Stock count at the year end',
			rows: [
				{
					label: 'Stock at Barasat warehouse was not physically counted at the year end. Reason: Shut for repairs',
					paise: null,
				},
				{
					label: 'Stock at Salt Lake store was counted on 20 May 2026 (SC/9), 50 days after the year end, and worked back to it. Reason: Counters on leave',
					paise: null,
				},
			],
			totalLabel: null,
			paise: 0,
		});
		expect(statementHtml(document, '')).toContain('<tr><td>Stock at Barasat warehouse was not physically');
		// A location's own balance sheet has its own warehouse's line; a day inside the year has none.
		expect((await asAt(closed, '2026-03-31', 'loc_salt')).notes.at(-1)?.texts).toHaveLength(1);
		expect((await asAt(closed, '2025-12-31')).notes.some((n) => n.kind === 'stockCount')).toBe(false);

		// The profit and loss account for the year, and for a part of it that holds only some of the months.
		const year = await closed.statement('profitLoss', { from: '2025-04-01', to: '2026-03-31' }, owner);
		expect(
			statementDocument(year, true)
				.notes.at(-1)
				?.rows.map((r) => r.label),
		).toEqual([
			'Payroll for Apr 2025, May 2025 was paid outside the accounting software. Reason: Paid by the old software',
			'Payroll for Dec 2025 was paid outside the accounting software. Reason: Paid in cash',
		]);
		const part = await closed.statement('profitLoss', { from: '2025-05-01', to: '2025-06-30' }, owner);
		expect(part.notes.at(-1)?.texts?.map((t) => t.months)).toEqual([['2025-05']]);

		// While the year is open the marks on its record are worked out now, and nothing is read without one.
		const evaluate = vi.fn(async () => ({ stock: { locations: settled } }));
		const open = (record: object) => build({ locations, evaluate, record: () => ({ closedAt: null, ...record }) });
		await asAt(open({}).service, '2026-03-31');
		expect(evaluate).not.toHaveBeenCalled();
		const marked = await asAt(open({ stockNotCounted: { '*': mark('Shut for repairs') } }).service, '2026-03-31');
		expect(marked.notes.at(-1)?.texts).toHaveLength(2);
		expect(evaluate).toHaveBeenCalledTimes(1);
	});

	it('takes the year’s boundaries from Settings › Company, never 1 April in code (owner lock, 12 Dec 2026)', async () => {
		// Settings › Company's year start; until the profile is saved, the setting's own default.
		expect(yearStartMonthOf({ financialYearStartMonth: 7 })).toBe(7);
		expect(yearStartMonthOf(null)).toBe(CompanyProfile.parse({}).financialYearStartMonth);
		// The profile's own default year until it is saved, and on a saved profile that keeps it.
		const unsaved = await build({ profile: null }).service.statement('profitLoss', { to: '2026-03-31' }, owner);
		expect([unsaved.from, unsaved.financialYear]).toEqual([
			'2025-04-01',
			{ from: '2025-04-01', to: '2026-03-31', label: '2025-26' },
		]);
		// A calendar-year company: profit and loss opens on 1 January, the balance sheet compares with 31 December
		// and counts its own column from 1 January.
		const calendar = build({ profile: { ...PROFILE, financialYearStartMonth: 1 } });
		const pl = await calendar.service.statement('profitLoss', { to: '2026-03-31' }, owner);
		expect(pl).toMatchObject({
			from: '2026-01-01',
			// The same days a year back lie before the books (1 April 2025): blank.
			compare: { from: '2025-01-01', to: '2025-03-31', blank: true },
			financialYear: { from: '2026-01-01', to: '2026-12-31', label: '2026' },
		});
		const bs = await calendar.service.statement('balanceSheet', { asAt: '2026-03-31' }, owner);
		expect(bs).toMatchObject({
			compare: { from: '2025-12-31', to: '2025-12-31', blank: false },
			lastAsAt: '2025-12-31',
			financialYear: { from: '2026-01-01', to: '2026-12-31', label: '2026' },
		});
		expect(calendar.ledger.balancesAtLocations).toHaveBeenCalledWith('2025-12-31', owner, []);
		expect(calendar.ledger.balancesAtLocations).toHaveBeenCalledWith('2024-12-31', owner, []);
		// A year from July whose books start with it: the first year's compared column is blank, and named its own.
		const july = build({ profile: { ...PROFILE, financialYearStartMonth: 7, booksStartOn: '2025-07-01' } });
		const first = await july.service.statement('profitLoss', { to: '2026-06-30' }, owner);
		expect(first).toMatchObject({
			from: '2025-07-01',
			compare: { from: '2024-07-01', to: '2025-06-30', blank: true },
			financialYear: { from: '2025-07-01', to: '2026-06-30', label: '2025-26' },
		});
		expect(first.lines.at(-1)?.words).toMatch(/Year/);
		expect(statementDocument(first, false).footer).toBe('K.R. Marketing · Profit and loss account, FY 2025-26');
		// Its balance sheet as at the books' first year-end compares with the opening day, which is not blank.
		const sheet = await july.service.statement('balanceSheet', { asAt: '2026-06-30' }, owner);
		expect(sheet.compare).toEqual({ from: '2025-06-30', to: '2025-06-30', blank: false });
		expect(await july.service.financialYear('2026-07-01')).toEqual({
			from: '2026-07-01',
			to: '2027-06-30',
			label: '2026-27',
		});
		// A calendar year is named by its one year; the default April year's whole year is not one there.
		const december = await calendar.service.statement(
			'profitLoss',
			{ from: '2026-01-01', to: '2026-12-31' },
			owner,
		);
		expect(statementDocument(december, true)).toMatchObject({
			title: 'PROFIT AND LOSS ACCOUNT FOR THE YEAR ENDED 31 DECEMBER 2026',
			footer: 'K.R. Marketing · Profit and loss account, FY 2026',
		});
		const april = await calendar.service.statement('profitLoss', { from: '2025-04-01', to: '2026-03-31' }, owner);
		expect(statementDocument(april, true).footer).toBe(
			'K.R. Marketing · Profit and loss account, 1 Apr 2025 – 31 Mar 2026',
		);
	});

	it('sets a year that ends on 28 February beside the whole leap year before it', async () => {
		// A company whose year starts in March: 1 March 2028 to 28 February 2029 is one whole year.
		const march = build({ profile: { ...PROFILE, financialYearStartMonth: 3 } });
		const year = await march.service.statement('profitLoss', { from: '2028-03-01', to: '2029-02-28' }, owner);
		expect(year.compare).toEqual({ from: '2027-03-01', to: '2028-02-29', blank: false });
		// What was booked on 29 February 2028 is in last year's column, and in no gap between the two.
		expect(march.ledger.balancesAtLocations).toHaveBeenCalledWith('2028-02-29', owner, []);
		expect(march.ledger.balancesAtLocations).not.toHaveBeenCalledWith('2028-02-28', owner, []);
		expect(statementDocument(year, true)).toMatchObject({
			title: 'PROFIT AND LOSS ACCOUNT FOR THE YEAR ENDED 28 FEBRUARY 2029',
			footer: 'K.R. Marketing · Profit and loss account, FY 2028-29',
		});
		// The leap year itself is set beside the 28 days before it, and a February beside a February.
		const leap = await march.service.statement('profitLoss', { from: '2027-03-01', to: '2028-02-29' }, owner);
		expect(leap.compare).toMatchObject({ from: '2026-03-01', to: '2027-02-28' });
		const february = await march.service.statement('profitLoss', { from: '2029-02-01', to: '2029-02-28' }, owner);
		expect(february.compare).toMatchObject({ from: '2028-02-01', to: '2028-02-29' });
	});
});

const COMPANY: StatementCompany = {
	tradeName: 'K.R. Marketing',
	legalName: 'Ananya Sen',
	kind: 'proprietorship',
	pan: 'DBYPS6736R',
	cin: null,
	llpin: null,
	people: [{ name: 'Ananya Sen', role: 'proprietor' }],
	address: '11/1A, K.B. Bose Road, Barasat, West Bengal 700124',
	place: 'Barasat',
	gstins: [
		{ gstin: '19DBYPS6736R1ZZ', state: 'West Bengal' },
		{ gstin: '16DBYPS6736R1Z5', state: 'Tripura' },
	],
	phone: '',
	email: '',
	here: null,
};
const STATEMENT = {
	kind: 'balanceSheet',
	from: '2026-03-31',
	to: '2026-03-31',
	compare: { from: '2025-03-31', to: '2025-03-31', blank: false },
	booksStartOn: '2025-04-01',
	financialYear: { from: '2025-04-01', to: '2026-03-31', label: '2025-26' },
	location: null,
	company: COMPANY,
	lines: [
		{
			key: 'funds',
			kind: 'heading',
			label: "Owner's funds and liabilities",
			words: null,
			depth: 0,
			note: null,
			thisPaise: null,
			lastPaise: null,
			warn: [],
		},
		{
			key: 'owners',
			kind: 'line',
			label: "Owner's funds",
			words: null,
			depth: 1,
			note: 5,
			thisPaise: -448_258_367,
			lastPaise: 137_849_307,
			warn: [],
		},
		{
			key: 'deep',
			kind: 'line',
			label: 'Deep',
			words: null,
			depth: 3,
			note: null,
			thisPaise: 1,
			lastPaise: null,
			warn: [],
		},
		{
			key: 'funds:total',
			kind: 'grand',
			label: "Owner's funds and liabilities",
			words: 'total',
			depth: 0,
			note: null,
			thisPaise: 175_236_927,
			lastPaise: 0,
			warn: [],
		},
	],
	notes: [
		{
			number: 5,
			key: 'owners',
			title: "Owner's funds",
			kind: 'capital',
			rows: [
				{ ledgerId: null, label: '', words: 'capitalOpening', paise: 137_849_307 },
				{ ledgerId: null, label: '', words: 'capitalLoss', paise: -593_607_674 },
			],
			paise: -448_258_367,
			openingOn: '2025-04-01',
		},
		{
			number: 6,
			key: 'borrowings',
			title: 'Borrowings',
			kind: 'ledgers',
			rows: [{ ledgerId: 'hdfc', label: 'HDFC CA', words: 'overdraft', paise: 448_542_309 }],
			paise: 448_542_309,
			openingOn: null,
		},
	],
	checks: [],
	problems: [],
} as unknown as FinancialStatement;

describe('the words a statement document writes', () => {
	it('writes amounts in Indian grouping with a loss in brackets, and days and years as statements do', () => {
		expect([inr(448_258_367), inr(-593_607_674), inr(-1), inr(0), inr(0, true), inr(null), inr(99_999)]).toEqual([
			'44,82,583.67',
			'(59,36,076.74)',
			'(0.01)',
			'0.00',
			'—',
			'—',
			'999.99',
		]);
		expect([shortDay('2026-03-31'), longDay('2026-03-31')]).toEqual(['31 Mar 2026', '31 March 2026']);
		// Owner lock (12 Dec 2026): named as the company's own year, whatever month it starts in.
		const april = { from: '2025-04-01', to: '2026-03-31', label: '2025-26' };
		expect([
			financialYear('2025-04-01', '2026-03-31', april),
			financialYear('2026-04-01', '2026-05-02', april),
		]).toEqual(['FY 2025-26', null]);
		expect(financialYear('2025-04-02', '2026-03-31', april)).toBeNull();
		expect(financialYear('2025-04-01', '2026-03-30', april)).toBeNull();
		expect(
			financialYear('2025-07-01', '2026-06-30', { from: '2025-07-01', to: '2026-06-30', label: '2025-26' }),
		).toBe('FY 2025-26');
		expect(financialYear('2026-01-01', '2026-12-31', { from: '2026-01-01', to: '2026-12-31', label: '2026' })).toBe(
			'FY 2026',
		);
		expect(
			financialYear('2025-04-01', '2026-03-31', { from: '2026-01-01', to: '2026-12-31', label: '2026' }),
		).toBeNull();
	});

	it('names who owns the business by its kind, with the PAN, address and GSTINs', () => {
		expect(headerLines(COMPANY)).toEqual([
			'Proprietor: Ananya Sen · PAN DBYPS6736R',
			'11/1A, K.B. Bose Road, Barasat, West Bengal 700124',
			'GSTIN 19DBYPS6736R1ZZ (West Bengal) · 16DBYPS6736R1Z5 (Tripura)',
		]);
		const of = (patch: Partial<StatementCompany>) => headerLines({ ...COMPANY, ...patch })[0];
		expect(
			of({
				kind: 'partnership',
				people: [
					{ name: 'A', role: 'partner' },
					{ name: 'B', role: 'partner' },
				],
			}),
		).toBe('Partners: A, B · PAN DBYPS6736R');
		expect(of({ kind: 'llp', llpin: 'AAA-0001' })).toBe('LLPIN AAA-0001 · PAN DBYPS6736R');
		expect(of({ kind: 'llp', llpin: null, pan: null })).toBe('');
		expect(of({ kind: 'private_limited', cin: 'U12345WB2020PTC123456' })).toBe(
			'CIN U12345WB2020PTC123456 · PAN DBYPS6736R',
		);
		expect(of({ kind: 'private_limited_opc', cin: null })).toBe('PAN DBYPS6736R');
		expect(of({ kind: 'private_limited', cin: null })).toBe('PAN DBYPS6736R');
		expect(of({ kind: 'proprietorship', people: [] })).toBe('PAN DBYPS6736R');
		expect(of({ kind: 'partnership', people: [] })).toBe('PAN DBYPS6736R');
		expect(headerLines({ ...COMPANY, gstins: [] })[2]).toBe('');
	});

	it('writes the totals, the result and the note rows in words', () => {
		expect([
			lineWords('Income', 'totalOf'),
			lineWords('x', 'total'),
			lineWords('Sales', null),
			lineWords('', 'lossYearCapital'),
			lineWords('', 'profitPeriod'),
		]).toEqual([
			'Total income',
			'Total',
			'Sales',
			'Loss for the year, taken to the capital account',
			'Profit for the period',
		]);
		const row = (words: string | null, label = 'HDFC CA') =>
			noteWords({ ledgerId: null, label, words, paise: 0 } as never, '2025-04-01');
		expect(
			[
				'overdraft',
				'yearProfit',
				'yearLoss',
				'capitalOpening',
				'capitalBroughtIn',
				'capitalProfit',
				'capitalLoss',
				'capitalDrawings',
				'capitalOther',
				null,
			].map((w) => row(w)),
		).toEqual([
			'Bank overdraft: HDFC CA (overdrawn)',
			'Profit for the year',
			'Loss for the year',
			'As on 1 Apr 2025',
			'Add: capital brought in',
			'Add: profit for the year',
			'Less: loss for the year',
			'Less: drawings',
			'Other entries',
			'HDFC CA',
		]);
	});
});

describe('a statement as a document', () => {
	it('draws a balance sheet: header, title, columns as at each day, notes with a capital account', () => {
		const doc = statementDocument(STATEMENT, true);
		expect(doc).toMatchObject({
			sheet: 'Balance sheet',
			title: 'BALANCE SHEET AS AT 31 MARCH 2026',
			unit: 'All amounts in ₹',
			columns: [
				{ title: 'As at 31 Mar 2026', heading: ['As at', '31 Mar 2026'] },
				{ title: 'As at 31 Mar 2025', heading: ['As at', '31 Mar 2025'] },
			],
			noted: true,
			notesSheet: 'BS notes',
			notesTitle: 'NOTES TO THE BALANCE SHEET',
			notesUnit: 'All amounts in ₹, as at 31 March 2026',
			notesColumn: 'As at 31 Mar 2026',
			footer: 'K.R. Marketing · Balance sheet as at 31 Mar 2026',
			fileName: 'balance-sheet-2026-03-31',
		});
		expect(doc.rows[3]).toEqual({ label: 'Total', note: null, values: [175_236_927, 0], kind: 'grand', depth: 0 });
		expect(doc.notes.map((n) => [n.totalLabel, n.rows.map((r) => r.label)])).toEqual([
			['As on 31 Mar 2026', ['As on 1 Apr 2025', 'Less: loss for the year']],
			['Total', ['Bank overdraft: HDFC CA (overdrawn)']],
		]);
		const html = statementHtml(doc, '/*fonts*/');
		for (const text of [
			'/*fonts*/',
			'<h1>K.R. MARKETING</h1>',
			'<p>Proprietor: Ananya Sen · PAN DBYPS6736R</p>',
			'<h2>BALANCE SHEET AS AT 31 MARCH 2026</h2>',
			'<th>As at<br>31 Mar 2026</th>',
			'<tr class="g"><td colspan="4">Owner&#39;s funds and liabilities</td></tr>',
			'<tr class="d1"><td>Owner&#39;s funds</td><td class="n">5</td><td>(44,82,583.67)</td><td>13,78,493.07</td></tr>',
			'<tr class="d2"><td>Deep</td>',
			'<tr class="gr"><td>Total</td><td class="n"></td><td>17,52,369.27</td><td>0.00</td></tr>',
			'<b>For K.R. Marketing</b>',
			'Ananya Sen, Proprietor',
			'Place: Barasat',
			'<h3>Note 5 · Owner&#39;s funds</h3>',
			'<tr class="t"><td>As on 31 Mar 2026</td><td>(44,82,583.67)</td></tr>',
			'size: A4 portrait',
		])
			expect(html).toContain(text);
		expect(statementFooter(doc)).toContain(
			'K.R. Marketing · Balance sheet as at 31 Mar 2026</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span>',
		);
	});

	it('draws profit and loss for a year or a period, blank the year before, at a location, without notes', () => {
		const pl = {
			...STATEMENT,
			kind: 'profitLoss',
			from: '2025-04-01',
			to: '2026-03-31',
			compare: { from: '2024-04-01', to: '2025-03-31', blank: true },
			location: { id: 'loc_bar', name: 'Barasat warehouse' },
		} as FinancialStatement;
		const year = statementDocument(pl, false);
		expect(year).toMatchObject({
			sheet: 'Profit and loss',
			title: 'PROFIT AND LOSS ACCOUNT FOR THE YEAR ENDED 31 MARCH 2026',
			unit: 'All amounts in ₹ · the first year of these books, so there are no figures for the year before · Barasat warehouse only',
			sheetUnit: 'All amounts in ₹ · the first year of these books · Barasat warehouse only',
			columns: [
				{ title: 'Year ended 31 Mar 2026', heading: ['Year ended', '31 Mar 2026'] },
				{ title: 'Year ended 31 Mar 2025', heading: ['Year ended', '31 Mar 2025'] },
			],
			noted: false,
			notesTitle: 'NOTES TO THE PROFIT AND LOSS ACCOUNT',
			notesUnit: 'All amounts in ₹, year ended 31 March 2026',
			footer: 'K.R. Marketing · Profit and loss account, FY 2025-26 · Barasat warehouse only',
			fileName: 'profit-and-loss-2025-04-01-to-2026-03-31',
		});
		// §9: the document keeps its notes; with Show notes off the PDF draws neither the Note column nor the notes.
		expect(year.notes.length).toBeGreaterThan(0);
		const html = statementHtml(year, '');
		expect(html).not.toContain('class="n"');
		expect(html).not.toContain('NOTES TO');
		const period = statementDocument(
			{
				...pl,
				from: '2026-04-01',
				to: '2026-05-02',
				compare: null,
				location: null,
				company: { ...COMPANY, kind: 'llp' },
			},
			true,
		);
		expect(period).toMatchObject({
			title: 'STATEMENT OF PROFIT AND LOSS FOR THE PERIOD FROM 1 APRIL 2026 TO 2 MAY 2026',
			unit: 'All amounts in ₹',
			columns: [{ title: '1 Apr 2026 – 2 May 2026', heading: ['1 Apr 2026 –', '2 May 2026'] }],
			notesTitle: 'NOTES TO THE STATEMENT OF PROFIT AND LOSS',
			notesUnit: 'All amounts in ₹, period from 1 April 2026 to 2 May 2026',
			footer: 'K.R. Marketing · Statement of profit and loss, 1 Apr 2026 – 2 May 2026',
		});
		const firstSheet = statementDocument(
			{ ...STATEMENT, compare: { from: '2024-03-31', to: '2024-03-31', blank: true } },
			true,
		);
		expect([firstSheet.unit, firstSheet.sheetUnit]).toEqual([
			'All amounts in ₹ · the books start on 1 Apr 2025, so there are no figures as at 31 Mar 2024',
			'All amounts in ₹ · the books start on 1 Apr 2025',
		]);
		// Nobody to sign and no place yet: a signatory line and a blank place.
		const unsigned = statementHtml(
			statementDocument({ ...STATEMENT, company: { ...COMPANY, people: [], place: '' } }, true),
			'',
		);
		expect(unsigned).toContain('Authorised signatory');
		expect(unsigned).toContain('Place: ____________');
	});

	const BY_LOCATION: PlByLocation = {
		from: '2025-04-01',
		to: '2026-03-31',
		code: 'RP-NCE-PL',
		name: 'Profit and loss',
		locations: [
			{ id: 'a', name: 'Barasat warehouse', shortCode: 'BAR' },
			{ id: 'b', name: 'No code', shortCode: '' },
		],
		rows: [
			{ key: 'income', label: 'Income', depth: 0, side: 'credit', byLocation: { a: 100 }, totalPaise: 100 },
			{
				key: 'revenue',
				label: 'Revenue',
				depth: 1,
				side: 'credit',
				byLocation: { a: 100, b: 0 },
				totalPaise: 100,
			},
			{
				key: 'profit',
				label: 'Profit (loss) for the year',
				depth: 0,
				side: 'credit',
				byLocation: { a: -5, b: 0 },
				totalPaise: -5,
			},
		],
		problems: [],
		financialYear: { from: '2025-04-01', to: '2026-03-31', label: '2025-26' },
	};

	it('draws profit and loss by location: a column per location, the top lines or every line, dashes for nothing', () => {
		const top = byLocationDocument(BY_LOCATION, COMPANY, false);
		expect(top).toMatchObject({
			title: 'PROFIT AND LOSS BY LOCATION FOR THE YEAR ENDED 31 MARCH 2026',
			columns: [
				{ title: 'BAR · Barasat warehouse', heading: ['BAR', 'Barasat warehouse'] },
				{ title: 'No code · No code', heading: ['No code', 'No code'] },
				{ title: 'Total', heading: ['Total', ''] },
			],
			footer: 'K.R. Marketing · Profit and loss by location, FY 2025-26',
			landscape: false,
			fileName: 'pl-by-location-2025-04-01-to-2026-03-31',
		});
		// §9: every line is in the document; the lines under a section are marked, for Show notes (and Excel) to add.
		expect(top.rows.map((r) => [r.label, r.kind, r.bold, r.detail, r.values])).toEqual([
			['Income', 'line', true, false, [100, 0, 100]],
			['Revenue', 'line', false, true, [100, 0, 100]],
			['Profit (loss) for the year', 'grand', true, false, [-5, 0, -5]],
		]);
		const all = byLocationDocument(
			{
				...BY_LOCATION,
				from: '2026-04-01',
				to: '2026-05-02',
				locations: [...BY_LOCATION.locations, ...BY_LOCATION.locations, BY_LOCATION.locations[0] as never],
			},
			COMPANY,
			true,
		);
		expect(all).toMatchObject({
			landscape: true,
			footer: 'K.R. Marketing · Profit and loss by location, 1 Apr 2026 – 2 May 2026',
		});
		expect(all.title).toBe('PROFIT AND LOSS BY LOCATION FOR THE PERIOD FROM 1 APRIL 2026 TO 2 MAY 2026');
		expect(all.rows.map((r) => r.kind)).toEqual(['line', 'line', 'grand']);
		const html = statementHtml(top, '');
		expect(html).toContain('<tr class="d0 b"><td>Income</td><td>1.00</td><td>—</td><td>1.00</td></tr>');
		expect(html).not.toContain('<td>Revenue</td>');
		expect(statementHtml(all, '')).toContain('<tr class="d1"><td>Revenue</td>');
		expect(html).toContain('<th>Total</th>');
		expect(html).not.toContain('As per our report');
		expect(statementHtml(all, '')).toContain('size: A4 landscape');
		// One top line only: it is not a result line.
		expect(
			byLocationDocument({ ...BY_LOCATION, rows: [BY_LOCATION.rows[0] as never] }, COMPANY, false).rows[0]?.kind,
		).toBe('line');
	});

	it('adds a firm’s partners’ capital and current accounts after the notes, in the PDF and as a sheet', async () => {
		const column = (name: string, otherPaise: number) => ({
			name,
			openingPaise: 10_000,
			broughtInPaise: 5_000,
			profitPaise: -2_000,
			drawingsPaise: 1_000,
			otherPaise,
			closingPaise: 12_000 + otherPaise,
		});
		const firm = {
			...STATEMENT,
			notes: [],
			capitalAccount: {
				style: 'columns',
				underKey: 'partners',
				replaces: [],
				openingOn: '2025-04-01',
				columns: [column('A Sen', 0), column('B Sen', 500)],
			},
		} as unknown as FinancialStatement;
		const doc = statementDocument(firm, true);
		expect(doc.partners).toEqual({
			columns: ['A Sen', 'B Sen'],
			rows: [
				{ label: 'Balance as on 1 Apr 2025', values: [10_000, 10_000], bold: false },
				{ label: 'Add: capital brought in', values: [5_000, 5_000], bold: false },
				{ label: 'Add: the year’s share, less TDS', values: [-2_000, -2_000], bold: false },
				{ label: 'Less: drawings', values: [-1_000, -1_000], bold: false },
				{ label: 'Other entries', values: [0, 500], bold: false },
				{ label: 'Balance as on 31 Mar 2026', values: [12_000, 12_500], bold: true },
			],
		});
		const html = statementHtml(doc, '');
		expect(html).toContain('NOTES TO THE BALANCE SHEET');
		expect(html).toContain('<h3>Partners’ capital and current accounts</h3>');
		expect(html).toContain('<tr class="t"><td>Balance as on 31 Mar 2026</td><td>120.00</td><td>125.00</td></tr>');
		expect(html).toContain('<tr class=""><td>Less: drawings</td><td>(10.00)</td><td>(10.00)</td></tr>');
		const book = new ExcelJS.Workbook();
		await book.xlsx.load(Buffer.from(await statementWorkbook(doc)) as never);
		expect(book.worksheets.map((w) => w.name)).toEqual(['Balance sheet', 'Partners accounts']);
		const sheet = book.getWorksheet('Partners accounts') as ExcelJS.Worksheet;
		expect(sheet.getRow(9).values).toEqual([undefined, 'Particulars', 'A Sen', 'B Sen']);
		expect(sheet.getRow(15).values).toEqual([undefined, 'Balance as on 31 Mar 2026', 120, 125]);
		expect(sheet.getCell('A15').font).toMatchObject({ bold: true });
		// Only one partner with nothing else posted: no Other entries; and without notes, no table.
		const one = partnersTable({
			...firm,
			capitalAccount: { ...firm.capitalAccount, columns: [column('A Sen', 0)] },
		} as never);
		expect(one?.rows.map((r) => r.label)).not.toContain('Other entries');
		// §9: the document keeps them; with Show notes off the PDF and the workbook leave them out.
		const quiet = statementDocument(firm, false);
		expect(quiet.partners).not.toBeNull();
		expect(statementHtml(quiet, '')).not.toContain('Partners’ capital');
		const bare = new ExcelJS.Workbook();
		await bare.xlsx.load(Buffer.from(await statementWorkbook(quiet)) as never);
		expect(bare.worksheets.map((w) => w.name)).toEqual(['Balance sheet']);
		expect(partnersTable(STATEMENT)).toBeNull();
	});

	it('makes the workbook: header rows 1–7 merged, headings and filters on row 9, frozen, numbers from row 10', async () => {
		const read = async (bytes: Uint8Array) => {
			const book = new ExcelJS.Workbook();
			await book.xlsx.load(Buffer.from(bytes) as never);
			return book;
		};
		const book = await read(await statementWorkbook(statementDocument(STATEMENT, true)));
		expect(book.worksheets.map((w) => w.name)).toEqual(['Balance sheet', 'BS notes']);
		const sheet = book.getWorksheet('Balance sheet') as ExcelJS.Worksheet;
		expect(sheet.getCell('A1').value).toBe('K.R. MARKETING');
		expect(sheet.getCell('A1').font).toMatchObject({ bold: true, size: 16 });
		expect(sheet.getCell('A6').font).toMatchObject({ bold: true, size: 12 });
		expect(sheet.getCell('A7').font).toMatchObject({ italic: true });
		expect(sheet.model.merges).toEqual(['A1:D1', 'A2:D2', 'A3:D3', 'A4:D4', 'A6:D6', 'A7:D7']);
		expect(sheet.views[0]).toMatchObject({ state: 'frozen', ySplit: 9 });
		expect(sheet.autoFilter).toBe('A9:D13');
		expect(sheet.pageSetup).toMatchObject({ paperSize: 9, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '9:9' });
		expect(sheet.getRow(9).values).toEqual([
			undefined,
			'Particulars',
			'Note',
			'As at 31 Mar 2026',
			'As at 31 Mar 2025',
		]);
		expect(sheet.getRow(10).values).toEqual([undefined, "Owner's funds and liabilities"]);
		expect(sheet.getCell('A10').font).toMatchObject({ bold: true });
		expect(sheet.getRow(11).values).toEqual([undefined, "Owner's funds", 5, -4482583.67, 1378493.07]);
		expect(sheet.getCell('C11').numFmt).toBe('#,##0.00;(#,##0.00);"–"');
		expect(sheet.getCell('A11').alignment).toMatchObject({ indent: 1 });
		expect(sheet.getCell('B11').alignment).toMatchObject({ horizontal: 'center' });
		expect(sheet.getCell('C13').border).toMatchObject({ bottom: { style: 'double' } });
		const notes = book.getWorksheet('BS notes') as ExcelJS.Worksheet;
		expect([10, 11, 12, 13].map((n) => notes.getRow(n).values)).toEqual([
			[undefined, 5, "Owner's funds", 'As on 1 Apr 2025', 1378493.07],
			[undefined, 5, "Owner's funds", 'Less: loss for the year', -5936076.74],
			[undefined, 5, "Owner's funds", 'As on 31 Mar 2026', -4482583.67],
			[undefined, 6, 'Borrowings', 'Bank overdraft: HDFC CA (overdrawn)', 4485423.09],
		]);
		expect(notes.getCell('C12').border).toMatchObject({ top: { style: 'thin' } });
		// Without notes, and for P&L by location (landscape, its top lines bold and its total ruled), one sheet.
		const plain = await read(await statementWorkbook(statementDocument(STATEMENT, false)));
		expect(plain.worksheets.map((w) => w.name)).toEqual(['Balance sheet']);
		const places = await read(
			await statementWorkbook(
				byLocationDocument(
					{ ...BY_LOCATION, locations: Array(5).fill(BY_LOCATION.locations[0]) },
					COMPANY,
					false,
				),
			),
		);
		const byPlace = places.getWorksheet('Profit and loss by location') as ExcelJS.Worksheet;
		expect(byPlace.pageSetup.orientation).toBe('landscape');
		expect(byPlace.getCell('A10').font).toMatchObject({ bold: true });
		expect(byPlace.getCell('A11').border).toMatchObject({ bottom: { style: 'double' } });
		const pl = statementDocument(
			{ ...STATEMENT, lines: [{ ...STATEMENT.lines[3], kind: 'total' }] } as never,
			true,
		);
		const totals = (await read(await statementWorkbook(pl))).getWorksheet('Balance sheet') as ExcelJS.Worksheet;
		expect(totals.getCell('A10').border).toEqual({ top: { style: 'thin' } });
	});
});

describe('the PDF and Excel buttons', () => {
	const setup = () => {
		const statements = {
			statement: vi.fn(async () => STATEMENT),
			plByLocation: vi.fn(async () => ({ ...STATEMENT_PL_BY_LOCATION })),
			financialYear: vi.fn(async () => ({ from: '2026-07-01', to: '2027-06-30', label: '2026-27' })),
		};
		const documents = {
			renderPage: vi.fn(async (page: { html: (f: string) => string }) =>
				new TextEncoder().encode(page.html('@font')),
			),
			// §9: each file is drawn with the statement's active format of its output.
			activeFormatOf: vi.fn(
				async (doc: 'profitAndLoss' | 'balanceSheet' | 'plByLocation', output: 'pdf' | 'xlsx') => ({
					blocks: ourBlocks(doc, output),
				}),
			),
		};
		const audit = { append: vi.fn(async () => undefined) };
		return {
			service: new StatementFilesService(statements as never, documents as never, audit as never),
			statements,
			documents,
			audit,
		};
	};
	const STATEMENT_PL_BY_LOCATION = {
		from: '2025-04-01',
		to: '2026-03-31',
		code: 'RP-NCE-PL',
		name: 'P&L',
		locations: [],
		rows: [{ key: 'income', label: 'Income', depth: 0, side: 'credit', byLocation: {}, totalPaise: 1 }],
		problems: [],
		company: COMPANY,
		financialYear: { from: '2025-04-01', to: '2026-03-31', label: '2025-26' },
	};

	it('prints the statement through the documents’ renderer and logs the export', async () => {
		const { service, statements, documents, audit } = setup();
		const at = new Date('2026-05-03T05:00:00Z');
		const pdf = await service.statement('balanceSheet', 'pdf', { asAt: '2026-03-31', notes: 'no' }, owner, at);
		expect(statements.statement).toHaveBeenCalledWith('balanceSheet', { asAt: '2026-03-31' }, owner);
		expect(pdf).toMatchObject({ fileName: 'balance-sheet-2026-03-31.pdf', contentType: 'application/pdf' });
		expect(new TextDecoder().decode(pdf.data)).toContain('@font');
		expect(documents.renderPage).toHaveBeenCalledWith(
			expect.objectContaining({
				title: 'BALANCE SHEET AS AT 31 MARCH 2026',
				author: 'K.R. Marketing',
				landscape: false,
			}),
		);
		expect(audit.append).toHaveBeenCalledWith(
			expect.objectContaining({
				actorUserId: 'adm_1',
				action: 'accounts.export',
				entityId: 'balance-sheet-2026-03-31.pdf',
				metadata: {
					title: 'BALANCE SHEET AS AT 31 MARCH 2026',
					format: 'pdf',
					rows: 4,
					filters: 'All amounts in ₹',
				},
				createdAt: '2026-05-03T05:00:00.000Z',
			}),
		);
		const xlsx = await service.statement('balanceSheet', 'xlsx', {}, undefined);
		expect(xlsx.contentType).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
		expect([...xlsx.data.slice(0, 2)]).toEqual([0x50, 0x4b]);
		expect(audit.append).toHaveBeenLastCalledWith(expect.objectContaining({ actorUserId: null }));
		expect(documents.activeFormatOf.mock.calls).toEqual([
			['balanceSheet', 'pdf'],
			['balanceSheet', 'xlsx'],
		]);
		await service.statement('profitLoss', 'pdf', {}, owner);
		expect(documents.activeFormatOf).toHaveBeenLastCalledWith('profitAndLoss', 'pdf');
	});

	it('previews a format being made with the real statement: the first page, or the sheet, and its file (§9)', async () => {
		const { service, statements, documents } = setup();
		const pdf = await service.preview('balanceSheet', 'pdf', ourBlocks('balanceSheet', 'pdf'));
		expect(statements.statement).toHaveBeenLastCalledWith('balanceSheet', {}, undefined);
		expect(pdf.html).toContain('pv-foot');
		expect(pdf.html).not.toContain('NOTES TO');
		expect((await pdf.file()).fileName).toBe('balance-sheet-2026-03-31.pdf');
		expect(documents.renderPage).toHaveBeenCalledOnce();
		const sheet = await service.preview('profitAndLoss', 'xlsx', ourBlocks('profitAndLoss', 'xlsx'));
		expect(statements.statement).toHaveBeenLastCalledWith('profitLoss', {}, undefined);
		expect(sheet.html).toContain('class="tabs"');
		const workbook = await sheet.file();
		expect(workbook.contentType).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
		// P&L by location: this financial year to today in India, the year as Settings › Company sets it (owner lock,
		// 12 Dec 2026): here a company whose year starts in July.
		vi.useFakeTimers({ now: new Date('2027-02-10T20:00:00Z'), toFake: ['Date'] });
		try {
			await service.preview('plByLocation', 'pdf', ourBlocks('plByLocation', 'pdf'));
			expect(statements.financialYear).toHaveBeenLastCalledWith('2027-02-11');
			expect(statements.plByLocation).toHaveBeenLastCalledWith(
				{ from: '2026-07-01', to: '2027-02-11' },
				undefined,
			);
			await service.preview('plByLocation', 'xlsx', ourBlocks('plByLocation', 'xlsx'));
			expect(statements.plByLocation).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it('makes P&L by location’s files with every line when asked', async () => {
		const { service, statements, documents } = setup();
		const file = await service.byLocation('pdf', { from: '2025-04-01', to: '2026-03-31', notes: 'yes' }, owner);
		expect(statements.plByLocation).toHaveBeenCalledWith({ from: '2025-04-01', to: '2026-03-31' }, owner);
		expect(file.fileName).toBe('pl-by-location-2025-04-01-to-2026-03-31.pdf');
		expect(new TextDecoder().decode(file.data)).toContain('PROFIT AND LOSS BY LOCATION');
		expect(documents.activeFormatOf).toHaveBeenLastCalledWith('plByLocation', 'pdf');
	});

	it('sends each file from its route, with accounts.index', async () => {
		const files = {
			statement: vi.fn(async () => ({
				fileName: 'a.pdf',
				contentType: 'application/pdf',
				data: new Uint8Array([1]),
			})),
			byLocation: vi.fn(async () => ({ fileName: 'b.xlsx', contentType: 'x', data: new Uint8Array([2]) })),
		};
		const sent: unknown[] = [];
		const reply = {
			header: vi.fn(function (this: unknown, name: string, value: string) {
				sent.push([name, value]);
				return reply;
			}),
			send: vi.fn((body: unknown) => sent.push(body)),
		};
		const c = new StatementsController({} as never, {} as never, files as never);
		await c.statementFile('profitLoss', 'pdf', { from: '2025-04-01', to: '2026-03-31' }, reply as never, owner);
		expect(files.statement).toHaveBeenCalledWith(
			'profitLoss',
			'pdf',
			{ from: '2025-04-01', to: '2026-03-31' },
			owner,
		);
		await c.plByLocationFile('xlsx', { from: '2025-04-01', to: '2026-03-31' }, reply as never);
		expect(files.byLocation).toHaveBeenCalledWith('xlsx', { from: '2025-04-01', to: '2026-03-31' }, undefined);
		expect(sent).toEqual([
			['Content-Type', 'application/pdf'],
			['Content-Disposition', 'attachment; filename="a.pdf"'],
			['Cache-Control', 'no-store'],
			Buffer.from([1]),
			['Content-Type', 'x'],
			['Content-Disposition', 'attachment; filename="b.xlsx"'],
			['Cache-Control', 'no-store'],
			Buffer.from([2]),
		]);
		const perm = (m: keyof StatementsController) =>
			new Reflector().get(PERMISSIONS_KEY, StatementsController.prototype[m]);
		expect([perm('statementFile'), perm('plByLocationFile')]).toEqual([['accounts.index'], ['accounts.index']]);
	});
});
