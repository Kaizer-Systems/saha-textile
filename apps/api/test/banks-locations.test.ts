import { Reflector } from '@nestjs/core';
import type { BankAccount } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { BanksController } from '../src/banks/banks.controller';
import { BanksService } from '../src/banks/banks.service';

/**
 * Bank accounts at locations (brief 26 B6-B8): an account used at any number of locations, booked at the one picked
 * or its first; the accounts a location uses set from its form; money moved between two accounts as one contra; and an
 * account still in use never switched off.
 */

const NOW = new Date('2026-11-28T06:00:00.000Z');
const status = (error: unknown) => (error as { status?: number }).status;
const code = (error: unknown) => (error as { response?: { message?: string } }).response?.message;
const manager = { userId: 'adm_owner', permissions: ['accounts.index', 'accounts.edit'] } as never;

const LOCATIONS = [
	{ id: 'loc_bar', name: 'Barasat', active: true, warehouse: true, shipsOnline: true, createdAt: '2026-01-01' },
	{ id: 'loc_shop', name: 'Gariahat', active: true, warehouse: false, shipsOnline: false, createdAt: '2026-02-01' },
	{ id: 'loc_salt', name: 'Salt Lake', active: true, warehouse: false, shipsOnline: false, createdAt: '2026-03-01' },
];
const account = (id: string, over: Partial<BankAccount> = {}): BankAccount =>
	({
		id,
		kind: 'current',
		ifsc: 'HDFC0001234',
		bankName: 'HDFC Bank',
		branch: 'Barasat',
		holder: 'K.R. Marketing',
		number: '50200012344821',
		shortName: id === 'bank_hdfc' ? 'HDFC' : 'SBI',
		limitINR: null,
		ratePercent: null,
		maturesOn: null,
		locationId: null,
		locationIds: [],
		openingINR: 0,
		openingOn: null,
		chequeFrom: '',
		chequeTo: '',
		upiIds: [],
		active: true,
		ledgerId: `led_${id}`,
		openingVoucherId: null,
		version: 2,
		createdAt: '2026-04-01T00:00:00.000Z',
		updatedAt: '2026-04-01T00:00:00.000Z',
		updatedBy: null,
		...over,
	}) as BankAccount;
const writeOf = (a: BankAccount, over: Record<string, unknown> = {}) => {
	const {
		id: _id,
		ledgerId: _l,
		openingVoucherId: _o,
		version,
		createdAt: _c,
		updatedAt: _u,
		updatedBy: _b,
		...fields
	} = a;
	return { ...fields, version, ...over } as never;
};

interface Transfer {
	date: string;
	source: { type: string; id: string; number: string | null };
	lines: { ledger: { id: string }; debitPaise?: number; creditPaise?: number }[];
}
interface Options {
	/** What the books already hold under the transfer's key. */
	booked?: Record<string, unknown>;
	accounts?: BankAccount[];
	landing?: Record<string, unknown> | null;
	claims?: unknown[] | null;
	locations?: unknown[];
}

function setup(options: Options = {}) {
	const store = new Map((options.accounts ?? []).map((a) => [a.id, a]));
	const saved: { account: BankAccount; version: number }[] = [];
	const ledger = {
		chart: async () => ({
			groups: [
				{ id: 'g_bank', systemKey: 'bank_accounts' },
				{ id: 'g_od', systemKey: 'bank_od' },
			],
			ledgers: [],
		}),
		saveLedger: vi.fn(async () => undefined),
		// The books answer a key they already hold with the voucher it first made (`options.booked`).
		post: vi.fn(async (request: Transfer, _context: unknown, _by: string | null) => ({
			id: 'jv_contra',
			number: 'JV/26-27/000009',
			...(options.booked ?? {
				date: request.date,
				source: request.source,
				lines: request.lines.map((line) => ({
					ledgerId: line.ledger.id,
					debitPaise: line.debitPaise ?? 0,
					creditPaise: line.creditPaise ?? 0,
				})),
			}),
		})),
	};
	const listClaims = vi.fn(async () => ({ items: options.claims ?? [] }));
	const append = vi.fn(async (..._line: unknown[]) => undefined);
	const service = new BanksService(
		{
			list: async () => [...store.values()],
			get: async (id: string) => store.get(id) ?? null,
			insert: vi.fn(),
			save: vi.fn(async (a: BankAccount, v: number, _context?: unknown) => {
				saved.push({ account: a, version: v });
				const next = { ...a, version: v + 1 };
				store.set(a.id, next);
				return next;
			}),
		} as never,
		{ balanceBefore: async () => 0 } as never,
		{ get: async () => (options.landing === undefined ? null : options.landing) } as never,
		{ withTransaction: (work: (context: object) => Promise<unknown>) => work({ session: 'tx' }) } as never,
		{ list: async () => options.locations ?? LOCATIONS } as never,
		ledger as never,
		{ summary: async () => ({}) } as never,
		{ append },
		...(options.claims === null ? [] : [{ listClaims } as never]),
	);
	return { service, store, saved, ledger, listClaims, append };
}

describe('the accounts a person sees', () => {
	it('are those used at their locations and the whole company’s own, every one for the owner or outside a request', async () => {
		const s = setup({
			accounts: [
				account('bank_shop', { locationIds: ['loc_salt', 'loc_shop'] }),
				account('bank_bar', { locationId: 'loc_bar', locationIds: ['loc_bar'] }),
				account('bank_all'),
			],
		});
		const seenBy = async (reach?: object) =>
			(await s.service.choices({ userId: 'adm_x', permissions: [], reach } as never)).items.map((a) => a.id);
		const place = (every: boolean, ids: string[]) => ({ see: { every, ids }, act: { every, ids } });
		expect(await seenBy(place(false, ['loc_shop']))).toEqual(['bank_shop', 'bank_all']);
		expect(await seenBy(place(false, ['loc_bar']))).toEqual(['bank_bar', 'bank_all']);
		expect(await seenBy(place(false, []))).toEqual([]);
		for (const all of [place(true, []), undefined])
			expect(await seenBy(all)).toEqual(['bank_shop', 'bank_bar', 'bank_all']);
	});
});

describe('the locations an account is used at (B6)', () => {
	it('keeps each location once, books at the one picked when it is linked, else at the first', async () => {
		const s = setup({ accounts: [account('bank_hdfc')] });
		const edited = await s.service.edit(
			'bank_hdfc',
			writeOf(account('bank_hdfc'), { locationIds: ['loc_shop', 'loc_bar', 'loc_shop'], locationId: 'loc_bar' }),
			manager,
			NOW,
		);
		expect([edited.locationIds, edited.locationId]).toEqual([['loc_shop', 'loc_bar'], 'loc_bar']);
		// A location picked that it isn't used at: its first.
		const other = await s.service.edit(
			'bank_hdfc',
			writeOf(account('bank_hdfc'), { locationIds: ['loc_salt'], locationId: 'loc_bar', version: 3 }),
			manager,
			NOW,
		);
		expect(other.locationId).toBe('loc_salt');
	});

	it('refuses a location that doesn’t exist', async () => {
		const s = setup({ accounts: [account('bank_hdfc')] });
		const error = await s.service
			.edit('bank_hdfc', writeOf(account('bank_hdfc'), { locationIds: ['loc_gone'] }), manager, NOW)
			.catch((e: unknown) => e);
		expect([status(error), code(error)]).toEqual([400, 'location_unknown']);
	});

	it('names the locations an account is used at, by its id when a location is gone', async () => {
		const s = setup({ accounts: [account('bank_hdfc', { locationIds: ['loc_bar', 'loc_gone'] })] });
		const [row] = (await s.service.list(manager)).items;
		expect(row?.usedAt).toEqual([
			{ id: 'loc_bar', name: 'Barasat' },
			{ id: 'loc_gone', name: 'loc_gone' },
		]);
		expect((await s.service.get('bank_hdfc', manager)).usedAt).toHaveLength(2);
	});

	it('gives a Settings page the accounts to choose from by name, with no number and no figure', async () => {
		const s = setup({ accounts: [account('bank_hdfc', { locationIds: ['loc_bar'] })] });
		expect(await s.service.choices(manager)).toEqual({
			items: [
				{ id: 'bank_hdfc', shortName: account('bank_hdfc').shortName, active: true, locationIds: ['loc_bar'] },
			],
		});
	});
});

describe('switching an account off (B8)', () => {
	const off = (a: BankAccount) => writeOf(a, { active: false, locationIds: a.locationIds });

	it('refuses while it is linked to a location, money lands in it, or approved claims pay from it', async () => {
		const linked = account('bank_hdfc', { locationIds: ['loc_bar'], locationId: 'loc_bar' });
		const s = setup({
			accounts: [linked],
			landing: { receivedByUpi: 'led_bank_hdfc', paidByBank: 'led_bank_hdfc', receivedByGateway: 'led_other' },
			claims: [
				{ payBack: 'bank', bankLedgerId: 'led_bank_hdfc' },
				{ payBack: 'bank', bankLedgerId: 'led_other' },
				{ payBack: 'cash', bankLedgerId: null },
			],
		});
		const error = await s.service.edit('bank_hdfc', off(linked), manager, NOW).catch((e: unknown) => e);
		expect([status(error), code(error)]).toEqual([
			409,
			'bank_account_in_use:linked_to_locations,money_lands_here,claims_pay_from_it',
		]);
		expect(s.listClaims).toHaveBeenCalledWith({
			from: '2020-01-01',
			to: '9999-12-31',
			chip: 'approved',
			search: '',
			locationIds: null,
			page: 1,
			pageSize: 200,
		});
		expect(await s.service.inUse(account('bank_sbi'))).toEqual([]);
	});

	it('switches off an account nothing uses, and one already off; without the claims store, claims aren’t asked', async () => {
		const s = setup({ accounts: [account('bank_sbi')], claims: null });
		expect((await s.service.edit('bank_sbi', off(account('bank_sbi')), manager, NOW)).active).toBe(false);
		// Already off: saved again without asking what uses it.
		const already = setup({ accounts: [account('bank_sbi', { active: false, locationIds: ['loc_bar'] })] });
		await already.service.edit('bank_sbi', off(account('bank_sbi', { locationIds: ['loc_bar'] })), manager, NOW);
		expect(already.listClaims).not.toHaveBeenCalled();
	});
});

describe('the accounts a location uses, from its form (B7)', () => {
	it('adds the location to the accounts ticked and takes it off the rest, leaving the others alone', async () => {
		const s = setup({
			accounts: [
				// Used at Barasat and Gariahat, booked at Gariahat: Gariahat is unticked.
				account('bank_hdfc', { locationIds: ['loc_bar', 'loc_shop'], locationId: 'loc_shop' }),
				// Not used at Gariahat yet: ticked.
				account('bank_sbi', { locationIds: [], locationId: null }),
				// Untouched: not at Gariahat and not ticked.
				account('bank_axis', { locationIds: ['loc_salt'], locationId: 'loc_salt' }),
			],
		});
		const turned = { ticked: ['bank_sbi'], unticked: ['bank_hdfc'] };
		const saved = await s.service.linkLocation('loc_shop', turned, manager, NOW);
		expect(saved.map((a) => [a.id, a.locationIds, a.locationId, a.updatedBy])).toEqual([
			['bank_hdfc', ['loc_bar'], 'loc_bar', 'adm_owner'],
			['bank_sbi', ['loc_shop'], 'loc_shop', 'adm_owner'],
		]);
		expect(s.saved.map((x) => x.version)).toEqual([2, 2]);
		// A line in the edit log for each account turned, in the step that turned it.
		const line = (id: string, diffs: unknown[]) => [
			'adm_owner',
			'bank.account.locations',
			'bankAccount',
			id,
			diffs,
			{ name: account(id).shortName, locationId: 'loc_shop' },
			{ session: 'tx' },
		];
		const lines = [
			line('bank_hdfc', [
				{ field: 'locationId', before: 'loc_shop', after: 'loc_bar' },
				{ field: 'locationIds', before: ['loc_bar', 'loc_shop'], after: ['loc_bar'] },
			]),
			line('bank_sbi', [
				{ field: 'locationId', before: null, after: 'loc_shop' },
				{ field: 'locationIds', before: [], after: ['loc_shop'] },
			]),
		];
		expect(s.append.mock.calls).toEqual(lines);
		// The same ticks sent again find the accounts so, and one that is named in neither list stays as it is.
		expect(await s.service.linkLocation('loc_shop', turned, manager, NOW)).toEqual([]);
		expect(await s.service.linkLocation('loc_salt', { ticked: [], unticked: [] }, manager, NOW)).toEqual([]);
		expect(s.append.mock.calls).toEqual(lines);
	});

	it('refuses an unknown location or account, and saves as no one when no one is signed in', async () => {
		const s = setup({ accounts: [account('bank_hdfc')] });
		const refused = (locationId: string, ids: string[]) =>
			s.service
				.linkLocation(locationId, { ticked: ids, unticked: [] }, manager, NOW)
				.catch((e: unknown) => code(e));
		expect(await refused('loc_gone', [])).toBe('location_unknown');
		expect(await refused('loc_bar', ['bank_gone'])).toBe('bank_account_not_found');
		const gone = s.service.linkLocation('loc_bar', { ticked: [], unticked: ['bank_gone'] }, manager, NOW);
		expect(await gone.catch((e: unknown) => code(e))).toBe('bank_account_not_found');
		const [saved] = await s.service.linkLocation('loc_bar', { ticked: ['bank_hdfc'], unticked: [] }, undefined);
		expect([saved?.updatedBy, s.append.mock.calls.at(-1)?.[0]]).toEqual([null, null]);
	});
});

describe('moving money between two accounts (B6)', () => {
	const transfer = (over: Record<string, unknown> = {}) =>
		({
			fromId: 'bank_hdfc',
			toId: 'bank_sbi',
			amountPaise: 50_000_00,
			date: '2026-11-27',
			reference: 'UTR 9981',
			note: 'Rent float',
			requestKey: 'bank-transfer-1',
			...over,
		}) as never;

	it('posts one contra: the receiving account debited, the paying one credited, where the paying one is booked', async () => {
		const s = setup({
			accounts: [
				account('bank_hdfc', { locationId: 'loc_shop' }),
				account('bank_sbi', { locationId: 'loc_salt' }),
			],
		});
		expect(await s.service.transfer(transfer(), manager)).toMatchObject({ id: 'jv_contra' });
		const [request, context, by] = s.ledger.post.mock.calls[0] as unknown as [
			Record<string, unknown>,
			unknown,
			string,
		];
		expect(request).toMatchObject({
			kind: 'contra',
			date: '2026-11-27',
			narration: 'Transfer from HDFC to SBI · UTR 9981 · Rent float',
			lines: [
				{ ledger: { id: 'led_bank_sbi' }, debitPaise: 50_000_00, locationId: 'loc_shop' },
				{ ledger: { id: 'led_bank_hdfc' }, creditPaise: 50_000_00, locationId: 'loc_shop' },
			],
			source: { type: 'bankTransfer', number: 'UTR 9981' },
		});
		expect(request['idempotencyKey']).toBe('bankTransfer:btr_bank-transfer-1');
		expect([context, by]).toEqual([{ session: 'tx' }, 'adm_owner']);
	});

	it('books at the receiving account, else the default stock location; no reference, no note', async () => {
		const at = async (accounts: BankAccount[]) => {
			const s = setup({ accounts });
			await s.service.transfer(transfer({ reference: '', note: '' }), undefined);
			const [request, , by] = s.ledger.post.mock.calls[0] as unknown as [
				{ narration: string; lines: { locationId: string }[]; source: { number: string | null } },
				unknown,
				string | null,
			];
			return [request.lines[0]?.locationId, request.narration, request.source.number, by];
		};
		expect(await at([account('bank_hdfc'), account('bank_sbi', { locationId: 'loc_salt' })])).toEqual([
			'loc_salt',
			'Transfer from HDFC to SBI',
			null,
			null,
		]);
		expect((await at([account('bank_hdfc'), account('bank_sbi')]))[0]).toBe('loc_bar');
	});

	it('refuses an account missing or switched off, and books nowhere without any location', async () => {
		const refused = async (accounts: BankAccount[], locations?: unknown[]) =>
			setup({ accounts, ...(locations ? { locations } : {}) })
				.service.transfer(transfer(), manager)
				.catch((e: unknown) => [status(e), code(e)]);
		expect(await refused([account('bank_hdfc')])).toEqual([404, 'bank_account_not_found']);
		expect(await refused([account('bank_sbi')])).toEqual([404, 'bank_account_not_found']);
		expect(await refused([account('bank_hdfc', { active: false }), account('bank_sbi')])).toEqual([
			400,
			'bank_account_off',
		]);
		expect(await refused([account('bank_hdfc'), account('bank_sbi', { active: false })])).toEqual([
			400,
			'bank_account_off',
		]);
		expect(await refused([account('bank_hdfc'), account('bank_sbi')], [])).toEqual([400, 'books_need_a_location']);
	});
});

describe('a transfer sent again under its own key', () => {
	const accounts = [account('bank_hdfc', { locationId: 'loc_shop' }), account('bank_sbi')];
	const booked = {
		date: '2026-11-27',
		source: { type: 'bankTransfer', id: 'btr_bank-transfer-1', number: null },
		lines: [
			{ ledgerId: 'led_bank_sbi', debitPaise: 50_000_00, creditPaise: 0 },
			{ ledgerId: 'led_bank_hdfc', debitPaise: 0, creditPaise: 50_000_00 },
		],
	};
	const write = (over: Record<string, unknown> = {}) =>
		({
			fromId: 'bank_hdfc',
			toId: 'bank_sbi',
			amountPaise: 50_000_00,
			date: '2026-11-27',
			reference: '',
			note: '',
			requestKey: 'bank-transfer-1',
			...over,
		}) as never;

	it('is answered with the voucher already booked, and never as if it were a change made meanwhile', async () => {
		const s = setup({ accounts, booked });
		expect(await s.service.transfer(write(), manager)).toMatchObject({ number: 'JV/26-27/000009' });
		for (const over of [
			{ amountPaise: 60_000_00 },
			{ date: '2026-11-28' },
			{ reference: 'UTR 1' },
			{ fromId: 'bank_sbi', toId: 'bank_hdfc' },
		]) {
			const refused = await s.service.transfer(write(over), manager).catch((error: unknown) => error);
			expect([status(refused), code(refused)]).toEqual([409, 'bank_transfer_already_booked']);
		}
	});
});

describe('the bank routes (B6, B7)', () => {
	it('hand transfers and a location’s accounts on, for those who manage the accounts', () => {
		const banks = { transfer: vi.fn(() => 'moved'), linkLocation: vi.fn(() => 'linked') };
		const c = new BanksController(banks as never, {} as never, {} as never);
		const body = {
			fromId: 'bank_hdfc',
			toId: 'bank_sbi',
			amountPaise: 100,
			date: '2026-11-27',
			reference: '',
			note: '',
			requestKey: 'bank-transfer-1',
		};
		expect(c.transfer(body, manager)).toBe('moved');
		expect(banks.transfer).toHaveBeenCalledWith(body, manager);
		const turned = { ticked: ['bank_sbi'], unticked: [] };
		expect(c.linkLocation('loc_shop', turned, manager)).toBe('linked');
		expect(banks.linkLocation).toHaveBeenCalledWith('loc_shop', turned, manager);
		for (const m of ['transfer', 'linkLocation'] as const)
			expect(new Reflector().get(PERMISSIONS_KEY, BanksController.prototype[m])).toEqual(['accounts.edit']);
		expect(Reflect.getMetadata('path', BanksController.prototype.transfer)).toBe('transfer');
		expect(Reflect.getMetadata('path', BanksController.prototype.linkLocation)).toBe('location/:locationId');
	});
});
