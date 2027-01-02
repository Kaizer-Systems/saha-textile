import { Reflector } from '@nestjs/core';
import type { BankAccount } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { BanksController } from '../src/banks/banks.controller';
import { BanksModule } from '../src/banks/banks.module';
import { BanksService, chipOf } from '../src/banks/banks.service';
import { dayChecks, dayRefusal } from './day-checks';

/** Bank accounts (accounts brief BA1–BA3). */

const NOW = new Date('2026-11-24T06:00:00.000Z');
const write = (patch: Record<string, unknown> = {}) =>
	({
		kind: 'current',
		ifsc: 'HDFC0001234',
		bankName: 'HDFC Bank',
		branch: 'Barasat',
		holder: 'K.R. Marketing',
		number: '50200012344821',
		shortName: 'HDFC Bank · Barasat',
		limitINR: null,
		ratePercent: null,
		maturesOn: null,
		locationId: 'loc_bar',
		locationIds: [],
		openingINR: 3_12_000,
		openingOn: '2026-11-01',
		chequeFrom: '000401',
		chequeTo: '000450',
		upiIds: ['shop@hdfcbank'],
		active: true,
		...patch,
	}) as never;

interface SetupOptions {
	groups?: string[];
	locations?: unknown[];
	landing?: Record<string, unknown> | null;
	/** The books start on this day and their first year is closed: no opening balance before it goes in. */
	finalBefore?: string;
	/** Ledgers the chart has already; those named in `inUse` have entries. */
	chart?: unknown[];
	inUse?: string[];
	/** What the store throws when an account is added or changed. */
	saveFails?: Error;
	/** How often the database runs a step: again after somebody else saved what it writes, and nothing of a first try stays. */
	runs?: number;
}

function setup(options: SetupOptions = {}) {
	const store = new Map<string, BankAccount>();
	const posted: {
		kind: string;
		date: string;
		lines: { ledger: unknown; locationId: string; debitPaise?: number; creditPaise?: number }[];
		/** The ledgers the same step made, which the chart doesn't show yet. */
		made?: readonly unknown[];
	}[] = [];
	const ledgers: unknown[][] = [];
	const service = new BanksService(
		{
			list: async () => [...store.values()],
			get: async (id: string) => store.get(id) ?? null,
			insert: async (a: BankAccount) => {
				if (options.saveFails) throw options.saveFails;
				store.set(a.id, a);
			},
			save: async (a: BankAccount, v: number) => {
				if (options.saveFails) throw options.saveFails;
				if (store.get(a.id)?.version !== v) throw new Error('bank_account_changed');
				const next = { ...a, version: v + 1 };
				store.set(a.id, next);
				return next;
			},
		} as never,
		{
			balanceBefore: async (ledgerId: string) => (ledgerId === 'led_1' ? 31_200_000 : -3_00_00_000),
			ledgersIn: async (groupIds: string[]) =>
				(options.chart ?? []).filter((one) => groupIds.includes((one as { groupId: string }).groupId)),
			ledgerInUse: async (ledgerId: string) => !!options.inUse?.includes(ledgerId),
		} as never,
		{
			get: async () =>
				options.landing === undefined
					? { receivedByGateway: 'led_1', paidByBank: 'led_1', receivedByUpi: null }
					: options.landing,
		} as never,
		{
			withTransaction: async (work: (context: object) => Promise<unknown>) => {
				for (let run = 1; run < (options.runs ?? 1); run += 1) {
					await work({});
					store.clear();
					for (const rows of [ledgers, posted]) rows.length = 0;
				}
				return work({});
			},
		} as never,
		{
			list: async () =>
				options.locations ?? [
					{ id: 'loc_bar', active: true, warehouse: true, shipsOnline: true, createdAt: '2026-01-01' },
				],
		} as never,
		{
			chart: async () => ({
				groups: (options.groups ?? ['bank_accounts', 'bank_od']).map((key) => ({
					id: `g_${key}`,
					systemKey: key,
				})),
				ledgers: options.chart ?? [],
			}),
			addLedgerIn: vi.fn(
				async (_step: unknown, w: { name: string; group: { id: string } }) => (
					ledgers.push(['add', w.name, w.group.id]),
					{ id: `led_${ledgers.length}` }
				),
			),
			saveLedger: vi.fn(
				async (id: string, w: { name: string; groupId: string; active: boolean }) =>
					void ledgers.push(['save', id, w.name, w.groupId, w.active]),
			),
			post: vi.fn(
				async (request: (typeof posted)[number], _step: unknown, _by: unknown, made: readonly unknown[]) => (
					posted.push({ ...request, made }),
					{ id: `jv_${posted.length}` }
				),
			),
			refuseOpeningOnceFinal: async (on: string) => {
				if (options.finalBefore && on < options.finalBefore) throw new Error('opening_year_closed');
			},
		} as never,
		{
			summary: async () =>
				Object.fromEntries(
					[...store.keys()].slice(0, 1).map((id) => [id, { lastDate: '2026-11-28', toMatch: 6 }]),
				),
		} as never,
		null,
		dayChecks(),
	);
	return { service, store, posted, ledgers, options };
}

/** A refusal the page has words for. */
const refusal = (code: string) => ({ status: 409, response: { message: code } });
const manager = { userId: 'adm_owner', permissions: ['accounts.index', 'accounts.edit'] } as never;
const clerk = { userId: 'adm_clerk', permissions: ['accounts.index'] } as never;

describe('adding a bank account (BA2)', () => {
	it('makes its ledger under Bank accounts and posts the opening balance on its day, at its location', async () => {
		const s = setup();
		const account = await s.service.add(write(), manager, NOW);
		expect(account).toMatchObject({
			ledgerId: 'led_1',
			openingVoucherId: 'jv_1',
			updatedBy: 'adm_owner',
			version: 0,
		});
		expect(s.ledgers).toEqual([['add', 'HDFC Bank · Barasat', 'g_bank_accounts']]);
		expect(s.posted[0]).toMatchObject({ kind: 'opening', date: '2026-11-01', made: [{ id: 'led_1' }] });
		expect(s.posted[0]!.lines).toEqual([
			{ ledger: { id: 'led_1' }, locationId: 'loc_bar', debitPaise: 31_200_000 },
			{ ledger: { role: 'opening_balance_difference' }, locationId: 'loc_bar', creditPaise: 31_200_000 },
		]);
	});

	it('puts a cash credit under the overdraft group with its borrowed balance, at the default location', async () => {
		const s = setup();
		await s.service.add(
			write({ kind: 'cash_credit', locationId: null, openingINR: -30_00_000, limitINR: 40_00_000 }),
			undefined,
			NOW,
		);
		expect(s.ledgers[0]).toEqual(['add', 'HDFC Bank · Barasat', 'g_bank_od']);
		expect(s.posted[0]!.lines[1]).toEqual({
			ledger: { id: 'led_1' },
			locationId: 'loc_bar',
			creditPaise: 30_00_00_000,
		});
		const empty = setup();
		expect(
			(await empty.service.add(write({ openingINR: 0, openingOn: null, locationId: null }), manager, NOW))
				.openingVoucherId,
		).toBeNull();
		expect(empty.posted).toHaveLength(0);
	});

	it('has one ledger and one opening, however often the database runs the step', async () => {
		const s = setup({ runs: 2 });
		const account = await s.service.add(write(), manager, NOW);
		expect(account).toMatchObject({ ledgerId: 'led_1' });
		expect([s.store.size, s.ledgers.length, s.posted.length]).toEqual([1, 1, 1]);
		// The second answer to the same form: the account as it is saved.
		expect(await s.service.account(account.id)).toBe(account);
		await expect(s.service.account('bank_gone')).rejects.toThrow('bank_account_not_found');
	});

	it('takes a ledger of its name that a refused save left empty: none with entries, an account or a job of its own', async () => {
		const ledger = (id: string, patch: object = {}) => ({
			id,
			systemKey: null,
			name: ' HDFC BANK · barasat',
			groupId: 'g_bank_accounts',
			active: true,
			...patch,
		});
		const s = setup({
			chart: [
				ledger('led_system', { systemKey: 'bank' }),
				ledger('led_other', { groupId: 'g_bank_od' }),
				ledger('led_off', { active: false }),
				ledger('led_name', { name: 'HDFC Bank' }),
				ledger('led_used'),
				ledger('led_left'),
			],
			inUse: ['led_used'],
		});
		const add = async (patch: object) => (await s.service.add(write(patch as never), manager, NOW)).ledgerId;
		expect([await add({}), s.ledgers]).toEqual(['led_left', []]);
		// Taken by now, so another account of the same name gets its own; so does one that is not in use.
		expect(await add({ number: '50200099887766' })).toBe('led_1');
		const off = setup({ chart: [ledger('led_left')] });
		expect((await off.service.add(write({ active: false }), manager, NOW)).ledgerId).toBe('led_1');
	});

	it('takes no opening balance from before books whose first year is closed, but one on a later day, or none', async () => {
		const s = setup({ finalBefore: '2026-04-01' });
		const eve = { openingOn: '2026-03-31' };
		await expect(s.service.add(write(eve), manager, NOW)).rejects.toThrow('opening_year_closed');
		expect([s.store.size, s.ledgers, s.posted]).toEqual([0, [], []]);
		await s.service.add(write({ ...eve, openingINR: 0 }), manager, NOW);
		await s.service.add(write({ number: '50200099887766' }), manager, NOW);
		expect([s.store.size, s.posted.map((voucher) => voucher.date)]).toEqual([2, ['2026-11-01']]);
	});

	it('refuses an opening with no date or nowhere to post it, and a chart without the group', async () => {
		await expect(setup().service.add(write({ openingOn: null }), manager, NOW)).rejects.toThrow(
			'bank_opening_needs_date',
		);
		await expect(setup({ locations: [] }).service.add(write({ locationId: null }), manager, NOW)).rejects.toThrow(
			'books_need_a_location',
		);
		await expect(
			setup({ groups: ['bank_accounts'] }).service.add(write({ kind: 'overdraft' }), manager, NOW),
		).rejects.toThrow('role_not_mapped:bank_od');
	});
});

describe('the day a loan falls due or a deposit matures', () => {
	const deposit = (patch: Record<string, unknown>) =>
		write({ kind: 'fixed_deposit', openingOn: '2026-11-01', ...patch });

	it('is the day it was opened or any day after it, years ahead too', async () => {
		const s = setup({ groups: ['bank_accounts', 'bank_od', 'deposits'] });
		await expect(s.service.add(deposit({ maturesOn: '2026-10-31' }), manager, NOW)).rejects.toMatchObject(
			dayRefusal('date_before_event'),
		);
		expect([s.store.size, s.posted, s.ledgers]).toEqual([0, [], []]);
		for (const maturesOn of ['2026-11-01', '2031-11-01'])
			expect(await s.service.add(deposit({ maturesOn }), manager, NOW)).toMatchObject({ maturesOn });
	});

	it('is not asked again of one saved so before, only of a new day', async () => {
		const s = setup();
		const { id } = await s.service.add(write({ maturesOn: '2027-11-01' }), manager, NOW);
		s.store.set(id, { ...(s.store.get(id) as BankAccount), maturesOn: '2026-10-01' });
		const again = (maturesOn: string, version: number) =>
			s.service.edit(id, { ...(write({ maturesOn }) as object), version } as never, manager, NOW);
		expect(await again('2026-10-01', 0)).toMatchObject({ maturesOn: '2026-10-01' });
		await expect(again('2026-10-02', 1)).rejects.toMatchObject(dayRefusal('date_before_event'));
	});
});

describe('the bank accounts list and an account (BA1, BA3)', () => {
	it('lists with the balance in the books, what lands there, chip counts, and the number whole only to a manager', async () => {
		const s = setup();
		await s.service.add(write(), manager, NOW);
		await s.service.add(
			write({
				kind: 'fixed_deposit',
				number: '99887766',
				shortName: 'HDFC FD',
				openingINR: 0,
				openingOn: null,
				ratePercent: 7.1,
			}),
			manager,
			NOW,
		);
		await s.service.add(
			write({ kind: 'overdraft', number: '11223344', shortName: 'ICICI OD', openingINR: 0, openingOn: null }),
			manager,
			NOW,
		);
		const seen = await s.service.list(manager);
		expect(seen.counts).toEqual({ all: 3, current: 1, credit: 1, deposits: 1 });
		expect(seen.manage).toBe(true);
		expect(seen.items[0]).toMatchObject({
			numberShown: '50200012344821',
			balancePaise: 31_200_000,
			lands: ['receivedByGateway', 'paidByBank'],
		});
		const masked = await s.service.list(clerk);
		expect([masked.manage, masked.items[0]!.number, masked.items[0]!.numberShown]).toEqual([
			false,
			'•••• 4821',
			'•••• 4821',
		]);
		expect((await s.service.list(undefined)).items[1]!.balancePaise).toBe(-3_00_00_000);
		const id = [...s.store.keys()][0] as string;
		expect((await s.service.get(id, clerk)).numberShown).toBe('•••• 4821');
		await expect(s.service.get('bank_none', clerk)).rejects.toThrow('bank_account_not_found');
		const noLanding = setup({ landing: null });
		await noLanding.service.add(write(), manager, NOW);
		expect((await noLanding.service.list(manager)).items[0]!.lands).toEqual([]);
		expect(
			['current', 'savings', 'cash_credit', 'overdraft', 'fixed_deposit', 'credit_card'].map((k) =>
				chipOf(k as never),
			),
		).toEqual(['current', 'current', 'credit', 'credit', 'deposits', 'credit']);
	});

	it('names the bank from an IFSC', () => {
		expect(setup().service.ifsc(' sbin0001234 ')).toEqual({ ifsc: 'SBIN0001234', bankName: 'State Bank of India' });
	});
});

describe('changing a bank account (BA2)', () => {
	it('saves its details and its ledger’s name and group, but never its posted opening', async () => {
		const s = setup();
		const account = await s.service.add(write(), manager, NOW);
		const saved = await s.service.edit(
			account.id,
			{ ...(write() as object), shortName: 'HDFC main', kind: 'savings', version: 0 } as never,
			manager,
			NOW,
		);
		expect([saved.shortName, saved.version, saved.updatedBy]).toEqual(['HDFC main', 1, 'adm_owner']);
		expect(s.ledgers.at(-1)).toEqual(['save', 'led_1', 'HDFC main', 'g_bank_accounts', true]);
		await expect(
			s.service.edit(account.id, { ...(write() as object), openingINR: 1, version: 1 } as never, manager, NOW),
		).rejects.toThrow('bank_opening_is_posted');
		await expect(
			s.service.edit(
				account.id,
				{ ...(write() as object), openingOn: '2026-10-01', version: 1 } as never,
				manager,
				NOW,
			),
		).rejects.toThrow('bank_opening_is_posted');
		await expect(
			s.service.edit('bank_none', { ...(write() as object), version: 0 } as never, undefined),
		).rejects.toThrow('bank_account_not_found');
		expect(
			(await s.service.edit(account.id, { ...(write() as object), version: 1 } as never, undefined)).updatedBy,
		).toBeNull();
		// Somebody saved it since it was opened: refused, and its ledger keeps its name.
		const named = s.ledgers.length;
		await expect(
			s.service.edit(
				account.id,
				{ ...(write() as object), shortName: 'Late', version: 1 } as never,
				manager,
				NOW,
			),
		).rejects.toMatchObject(refusal('bank_account_changed'));
		expect(s.ledgers).toHaveLength(named);
	});

	it('says that its IFSC and number are in the books already, added or changed, and passes a fault of the store on', async () => {
		const s = setup();
		const { id } = await s.service.add(write(), manager, NOW);
		const pressed = (saveFails: Error) => {
			s.options.saveFails = saveFails;
			return [
				s.service.add(write(), manager, NOW),
				s.service.edit(id, { ...(write() as object), version: 0 } as never, manager, NOW),
			];
		};
		for (const save of pressed(new Error('bank_account_exists')))
			await expect(save).rejects.toMatchObject(refusal('bank_account_exists'));
		const fault = new Error('the disk is full');
		for (const save of pressed(fault)) await expect(save).rejects.toBe(fault);
	});
});

describe('bank routes', () => {
	it('read behind accounts.index, change behind accounts.edit, wired into the API', async () => {
		const svc = {
			list: vi.fn(async () => 'list'),
			choices: vi.fn(async () => 'choices'),
			ifsc: vi.fn(() => 'ifsc'),
			get: vi.fn(async () => 'get'),
			add: vi.fn(async () => 'add'),
			edit: vi.fn(async () => 'edit'),
		};
		const c = new BanksController(svc as never, {} as never, {} as never);
		const p = manager;
		expect([
			await c.list(p),
			c.ifsc({ code: 'HDFC' }),
			await c.get('b', p),
			await c.add({} as never, p),
			await c.edit('b', {} as never, p),
		]).toEqual(['list', 'ifsc', 'get', 'add', 'edit']);
		const perm = (m: keyof BanksController) => new Reflector().get(PERMISSIONS_KEY, BanksController.prototype[m]);
		expect([perm('ifsc'), perm('get')]).toEqual(Array(2).fill(['accounts.index']));
		// Settings pages choose an account by its name: they are never given the list with numbers and balances.
		expect(perm('list')).toEqual([['accounts.index', 'setting.index']]);
		expect(await c.list({ userId: 'adm_1', permissions: ['setting.index'] } as never)).toBe('choices');
		expect(await c.list()).toBe('choices');
		expect([perm('add'), perm('edit')]).toEqual(Array(2).fill(['accounts.edit']));
		expect(Reflect.getMetadata('providers', BanksModule)).toContain(BanksService);
	});
});
