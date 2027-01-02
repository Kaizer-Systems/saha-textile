import type { BadRequestException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { StockTransfer } from '@saha-textile/contracts';
import { HSN_RATES, StockMovementRefusedError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import type { EWayBillChange } from '../src/edocs/edocs.service';
import type { LedgerService } from '../src/ledger/ledger.service';
import { TransfersController } from '../src/transfers/transfers.controller';
import { TransfersModule } from '../src/transfers/transfers.module';
import { TransfersService } from '../src/transfers/transfers.service';
import { dateRulesCopy } from './date-rules-copy';
import { refusedDay } from './date-rules-memory';
import { hsnRateTemplates } from './hsn-rates-memory';
import { mostAtOnce } from './most-at-once';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('tr_problem_');

/** Stock transfers between locations (accounts brief N1–N8). */

const NOW = new Date('2026-11-24T06:00:00.000Z');
const LOCATIONS = [
	{
		id: 'loc_bar',
		name: 'Barasat warehouse',
		address: '12 Jessore Rd',
		city: 'Barasat',
		pin: '700124',
		active: true,
		warehouse: true,
		shipsOnline: true,
		createdAt: '2026-01-01',
		gstRegistrationId: 'reg_wb',
		stateCode: '19',
	},
	{
		id: 'loc_sl',
		name: 'Salt Lake warehouse',
		active: true,
		warehouse: true,
		shipsOnline: false,
		createdAt: '2026-02-01',
		gstRegistrationId: 'reg_wb',
		stateCode: '19',
	},
	{
		id: 'loc_aga',
		name: 'Agartala store',
		active: true,
		warehouse: false,
		shipsOnline: false,
		createdAt: '2026-03-01',
		gstRegistrationId: 'reg_tr',
		stateCode: '16',
	},
	{
		id: 'loc_nogst',
		name: 'Pop-up',
		active: true,
		warehouse: false,
		shipsOnline: false,
		createdAt: '2026-03-01',
		gstRegistrationId: null,
		stateCode: '19',
	},
	// REQUEST-37: a second GSTIN in West Bengal (another business vertical), and an Odisha store with no registration.
	{
		id: 'loc_wb2',
		name: 'Gariahat studio',
		active: true,
		warehouse: false,
		shipsOnline: false,
		createdAt: '2026-04-01',
		gstRegistrationId: 'reg_wb2',
		stateCode: '19',
	},
	{
		id: 'loc_od',
		name: 'Bhubaneswar pop-up',
		active: true,
		warehouse: false,
		shipsOnline: false,
		createdAt: '2026-04-01',
		gstRegistrationId: null,
		stateCode: '21',
	},
	{
		id: 'loc_old',
		name: 'Old',
		active: false,
		warehouse: true,
		shipsOnline: false,
		createdAt: '2025-01-01',
		gstRegistrationId: null,
		stateCode: '19',
	},
];
const REGISTRATIONS = [
	{ id: 'reg_wb', gstin: '19DBYPS6736R1ZZ', stateCode: '19' },
	{ id: 'reg_tr', gstin: '16AAAAA0000A1Z5', stateCode: '16' },
	{ id: 'reg_wb2', gstin: '19DBYPS6736R2ZY', stateCode: '19' },
];
const FACTS: Record<string, Record<string, unknown>> = {
	v_kan: {
		variantId: 'v_kan',
		productId: 'p_kan',
		sku: 'KAN-PB',
		title: { en: 'Kanchipuram Saree' },
		optionsLabel: 'Peacock Blue',
		productType: 'variable',
		soldBy: 'piece',
		hsnCode: '5007',
	},
	v_mul: {
		variantId: 'v_mul',
		productId: 'p_mul',
		sku: 'MUL-WHT',
		title: { bn: 'মলমল' },
		optionsLabel: '',
		productType: 'simple',
		soldBy: 'metre',
		hsnCode: null,
	},
	v_odd: {
		variantId: 'v_odd',
		productId: 'p_odd',
		sku: 'ODD',
		title: {},
		optionsLabel: '',
		productType: 'simple',
		soldBy: 'piece',
		hsnCode: '9503',
	},
	v_set: {
		variantId: 'v_set',
		productId: 'p_set',
		sku: 'SET',
		title: { en: 'Set' },
		productType: 'bundle',
		soldBy: 'piece',
	},
};

function setup(
	options: {
		scope?: { all: boolean; ids: string[]; current?: string | null };
		threshold?: number;
		/** No e-document service at all (none wired): no Rule 138 limit can be read. */
		noEdocs?: boolean;
		permissions?: string[];
		edocs?: unknown;
		/** B7-ED5: the books for the undo's day locked. */
		booksLocked?: boolean;
		/** The GSTIN on Settings › Shop details (none when left out): its registration is the home registration. */
		homeGstin?: string;
		/** What Settings › Date rules holds: twelve months ahead when left out. */
		dates?: Parameters<typeof dateRulesCopy>[0];
		/** The stock store refusing a move: someone took the pieces between the check and it. */
		moveRefused?: Error;
		/** What a location was at a moment; nothing else is known of any when left out. */
		versionAt?: (id: string, at: string) => Promise<object | null>;
	} = {},
) {
	const store = new Map<string, StockTransfer>();
	const moves: Record<string, unknown>[] = [];
	const consumed: [string, number][] = [];
	const created: Record<string, unknown>[] = [];
	const holds: Record<string, unknown>[] = [];
	const posted: {
		lines: { ledger: { role: string }; locationId: string; debitPaise?: number; creditPaise?: number }[];
	}[] = [];
	const issued: [string, string | undefined][] = [];
	const audit: string[] = [];
	const printed: [string, unknown][] = [];
	const sellers: { doc: string; locationId: string | null }[] = [];
	const released: Record<string, unknown>[] = [];
	const ledgerKeys = new Map([
		['dispatch', 'JV/26-27/000237'],
		['undo', 'JV/26-27/000238'],
	]);
	const reversed: [string, Record<string, unknown>][] = [];
	const free: Record<string, Record<string, number>> = {
		v_kan: { loc_bar: 5 },
		v_mul: { loc_bar: 200 },
		v_odd: { loc_bar: 1 },
	};
	const layers: Record<string, unknown[]> = {
		v_kan: [
			{
				id: 'L1',
				quantityRemaining: 1,
				unitCostINR: 4_000,
				receivedAt: '2026-09-01T00:00:00.000Z',
				locationId: null,
			},
			{
				id: 'L2',
				quantityRemaining: 5,
				unitCostINR: 4_200,
				receivedAt: '2026-10-01T00:00:00.000Z',
				locationId: 'loc_bar',
			},
			{
				id: 'L3',
				quantityRemaining: 5,
				unitCostINR: 9_999,
				receivedAt: '2026-08-01T00:00:00.000Z',
				locationId: 'loc_sl',
			},
		],
		v_mul: [
			{
				id: 'M1',
				quantityRemaining: 200,
				unitCostINR: 12,
				receivedAt: '2026-09-01T00:00:00.000Z',
				locationId: 'loc_bar',
			},
		],
		v_odd: [],
	};
	const scope = { current: null, ...(options.scope ?? { all: true, ids: [] }) };
	const service = new TransfersService(
		{
			insert: async (t: StockTransfer) => void store.set(t.id, t),
			get: async (id: string) => store.get(id) ?? null,
			save: async (t: StockTransfer, v: number) => {
				if (store.get(t.id)?.version !== v) throw new Error('transfer_changed');
				const next = { ...t, version: v + 1 };
				store.set(t.id, next);
				return next;
			},
			list: vi.fn(async () => ({ items: [...store.values()], total: store.size, counts: { all: store.size } })),
			inTransit: async (ids: string[]) => (ids.includes('v_kan') ? { v_kan: 2 } : {}),
		} as never,
		{
			move: vi.fn(async (input: Record<string, unknown>) => {
				if (options.moveRefused) throw options.moveRefused;
				moves.push(input);
			}),
			locationStock: async (ids: string[]) =>
				ids.flatMap((variantId) =>
					Object.entries(free[variantId] ?? {}).map(([locationId, onHand]) => ({
						variantId,
						locationId,
						onHand: onHand + 1,
						held: 1,
						reserved: 0,
					})),
				),
			consumeLayer: async (id: string, q: number) => void consumed.push([id, q]),
		} as never,
		{
			listOpenLayers: async (variantId: string) => layers[variantId] ?? [],
			layersByIds: async (ids: readonly string[]) =>
				(Object.values(layers).flat() as { id: string }[]).filter((layer) => ids.includes(layer.id)),
			createLayer: async (layer: Record<string, unknown>) => (created.push(layer), layer),
			releaseFifo: async (input: Record<string, unknown>) => void released.push(input),
		} as never,
		{
			items: async (ids: string[]) => new Map(ids.flatMap((id) => (FACTS[id] ? [[id, FACTS[id]]] : []))),
			list: vi.fn(async () => ({ items: [FACTS['v_kan'], FACTS['v_mul'], FACTS['v_odd']], total: 3 })),
		} as never,
		{ save: async (hold: Record<string, unknown>) => void holds.push(hold) } as never,
		{ list: async () => LOCATIONS, versionAt: options.versionAt ?? (async () => null) } as never,
		{
			getRegistration: async (id: string) => REGISTRATIONS.find((r) => r.id === id) ?? null,
			findRegistrationByGstin: async (gstin: string) => REGISTRATIONS.find((r) => r.gstin === gstin) ?? null,
		} as never,
		{
			findById: async (id: string) => (id === 'ord_1' ? { id: 'ord_1', orderNumber: 'ST-2611-482206' } : null),
		} as never,
		{ append: async (entry: { action: string }) => void audit.push(entry.action) } as never,
		{ withTransaction: (work: (context: object) => Promise<unknown>) => work({}) } as never,
		{ get: async () => ({ eWayBillThresholdINR: options.threshold ?? 50_000 }) } as never,
		{
			sellerOf: async (ref: { doc: string; locationId: string | null }) => (
				sellers.push(ref),
				{ name: 'K.R. Marketing', lines: [] }
			),
			renderActive: vi.fn(
				async (doc: string, data: unknown) => (printed.push([doc, data]), new Uint8Array([37])),
			),
		} as never,
		{ scope: async () => scope } as never,
		{
			issue: async (type: string, on: { gstRegistrationId?: string | null }) => {
				issued.push([type, on.gstRegistrationId ?? undefined]);
				const prefix = { stockTransfer: 'TR', deliveryChallan: 'DC', taxInvoice: 'TI' }[type] as string;
				return `${prefix}/26-27/${String(issued.length).padStart(6, '0')}`;
			},
			preview: async (type: string) => `${type === 'stockTransfer' ? 'TR' : 'DC'}/26-27/000099`,
		} as never,
		{
			post: async (request: (typeof posted)[number]) => (posted.push(request), { id: `jv_${posted.length}` }),
			reverseForDocument: async (id: string, write: Record<string, unknown>) => (
				reversed.push([id, write]),
				{ id: `jv_rev_${id}` }
			),
			dayOpenFor: async () => !options.booksLocked,
			voucherByKey: async (key: string) => {
				const kind = key.split(':').at(-1) as string;
				return ledgerKeys.has(kind) ? { number: ledgerKeys.get(kind) } : null;
			},
		} as never,
		hsnRateTemplates,
		dateRulesCopy(options.dates),
		{ get: async () => (options.homeGstin ? { gstin: options.homeGstin } : null) } as never,
		// Rule 138's limit as the e-document service reads it from RS-GST (owner lock), `threshold` standing in for it.
		(options.noEdocs
			? null
			: {
					eWayBillLimit: vi.fn(async () => options.threshold ?? 50_000),
					onEWayBillChange: () => undefined,
					recordForTransfer: async () => undefined,
					...(options.edocs as object | undefined),
				}) as never,
	);
	const principal = { userId: 'adm_meera', permissions: options.permissions ?? ['transfer.manage'] } as never;
	return {
		service,
		store,
		moves,
		consumed,
		created,
		holds,
		posted,
		issued,
		audit,
		principal,
		layers,
		printed,
		sellers,
		released,
		reversed,
		free,
		ledgerKeys,
	};
}

const ask = (patch: Record<string, unknown> = {}) =>
	({
		fromLocationId: 'loc_bar',
		toLocationId: 'loc_sl',
		lines: [{ variantId: 'v_kan', quantity: 2 }],
		neededBy: '2026-11-25',
		forOrderId: null,
		note: 'Customer in Siliguri',
		...patch,
	}) as never;
const pack = (t: StockTransfer, patch: Record<string, unknown> = {}) =>
	({
		lines: t.lines.map((l) => ({ lineId: l.lineId, packed: l.quantity })),
		sealNumber: 'S-55120',
		boxes: 2,
		photoAssetIds: ['ast_box'],
		vehicle: 'WB 02 AB 1234',
		ewayBillNumber: '',
		// EW6B: the portal's dates, made an hour before and valid till the next day's end (India time).
		ewayBillMadeAt: '2026-11-24T05:00:00.000Z',
		ewayBillValidUntil: '2026-11-25T18:29:00.000Z',
		version: t.version,
		dispatch: true,
		...patch,
	}) as never;

/** Request and approve a transfer; returns it ready to pack. */
async function packing(s: ReturnType<typeof setup>, write = ask()) {
	const t = await s.service.request(write, s.principal, NOW);
	return s.service.decide(t.id, { approve: true, reason: '', version: 0 }, s.principal, NOW);
}

describe('asking for stock (N2)', () => {
	it.each(['request', 'send'] as const)(
		'%s takes a Needed by from today to the planning horizon, or none',
		async (way) => {
			// NOW is 24 Nov 2026 in India, and the company plans two months ahead.
			const s = setup({ dates: { now: { horizonMonths: 2 } } });
			const day = async (neededBy: string | null) =>
				(await s.service[way](ask({ neededBy }), s.principal, NOW)).neededBy;
			const refused = async (neededBy: string) =>
				(await day(neededBy).catch((error: unknown) => error)) as BadRequestException;
			for (const [neededBy, code, boundary] of [
				['2026-11-23', 'date_before_now', '2026-11-24'],
				['2027-01-25', 'date_beyond_horizon', '2027-01-24'],
				// 2027 picked for 2026.
				['2027-11-24', 'date_beyond_horizon', '2027-01-24'],
			] as const)
				expect((await refused(neededBy)).getResponse()).toMatchObject({
					issues: [
						{ code, path: 'neededBy', params: { field: 'transfer.neededBy', sent: neededBy, boundary } },
					],
				});
			expect([s.store.size, s.moves]).toEqual([0, []]);
			expect(await day('2026-11-24')).toBe('2026-11-24');
			expect(await day('2027-01-24')).toBe('2027-01-24');
			expect(await day(null)).toBeNull();
		},
	);

	it('numbers the request with its items as they are now, for an order or for the location', async () => {
		const s = setup();
		const t = await s.service.request(
			ask({
				forOrderId: 'ord_1',
				lines: [
					{ variantId: 'v_kan', quantity: 2 },
					{ variantId: 'v_mul', quantity: 25 },
					{ variantId: 'v_odd', quantity: 1 },
				],
			}),
			s.principal,
			NOW,
		);
		expect(t).toMatchObject({
			number: 'TR/26-27/000001',
			status: 'requested',
			forOrderNumber: 'ST-2611-482206',
			requestedBy: 'adm_meera',
		});
		expect(t.lines.map((l) => [l.title, l.hsn, l.soldBy])).toEqual([
			['Kanchipuram Saree · Peacock Blue', '5007', 'piece'],
			['মলমল', null, 'metre'],
			['ODD', '9503', 'piece'],
		]);
		expect(s.audit).toEqual(['transfer.request']);
		expect((await s.service.request(ask(), undefined, NOW)).forOrderId).toBeNull();
	});

	it('refuses another location’s request, the same place twice, a closed location, a set, an unknown item or order', async () => {
		const s = setup({ scope: { all: false, ids: ['loc_bar'] } });
		await expect(s.service.request(ask(), s.principal, NOW)).rejects.toThrow('location_out_of_scope');
		const all = setup();
		await expect(all.service.request(ask({ toLocationId: 'loc_bar' }), all.principal, NOW)).rejects.toThrow(
			'transfer_same_location',
		);
		await expect(all.service.request(ask({ fromLocationId: 'loc_old' }), all.principal, NOW)).rejects.toThrow(
			'location_unknown',
		);
		await expect(all.service.request(ask({ toLocationId: 'loc_none' }), all.principal, NOW)).rejects.toThrow(
			'location_unknown',
		);
		await expect(
			all.service.request(ask({ lines: [{ variantId: 'v_set', quantity: 1 }] }), all.principal, NOW),
		).rejects.toThrow('transfer_item_unknown');
		await expect(
			all.service.request(ask({ lines: [{ variantId: 'v_none', quantity: 1 }] }), all.principal, NOW),
		).rejects.toThrow('transfer_item_unknown');
		await expect(all.service.request(ask({ forOrderId: 'ord_none' }), all.principal, NOW)).rejects.toThrow(
			'transfer_order_unknown',
		);
	});
});

describe('the sender’s decision', () => {
	it('keeps the pieces for an approved transfer, and rejects only with a reason', async () => {
		const s = setup();
		const approved = await packing(s);
		expect(approved.status).toBe('packing');
		expect(s.moves[0]).toMatchObject({
			variantId: 'v_kan',
			reservedDelta: 2,
			locationId: 'loc_bar',
			reasonCode: 'transfer_kept',
		});
		const other = await s.service.request(ask(), s.principal, NOW);
		await expect(
			s.service.decide(other.id, { approve: false, reason: 'no', version: 0 }, s.principal, NOW),
		).rejects.toThrow('transfer_reason_needed');
		const rejected = await s.service.decide(
			other.id,
			{ approve: false, reason: 'Needed here for Puja', version: 0 },
			s.principal,
			NOW,
		);
		expect([rejected.status, rejected.rejectReason]).toEqual(['rejected', 'Needed here for Puja']);
		await expect(
			s.service.decide(other.id, { approve: true, reason: '', version: 1 }, s.principal, NOW),
		).rejects.toThrow('transfer_not_waiting');
		await expect(
			s.service.decide('tr_none', { approve: true, reason: '', version: 0 }, s.principal, NOW),
		).rejects.toThrow('transfer_not_found');
	});

	it('refuses more than is free at the sender, a location with none of it, or a sender out of reach', async () => {
		const s = setup();
		const many = await s.service.request(ask({ lines: [{ variantId: 'v_kan', quantity: 6 }] }), s.principal, NOW);
		await expect(
			s.service.decide(many.id, { approve: true, reason: '', version: 0 }, s.principal, NOW),
		).rejects.toThrow('transfer_not_enough_stock:KAN-PB');
		const elsewhere = await s.service.request(
			ask({ fromLocationId: 'loc_aga', toLocationId: 'loc_bar' }),
			s.principal,
			NOW,
		);
		await expect(
			s.service.decide(elsewhere.id, { approve: true, reason: '', version: 0 }, s.principal, NOW),
		).rejects.toThrow('transfer_not_enough_stock');
		const scoped = setup({ scope: { all: false, ids: ['loc_sl'] } });
		const mine = await scoped.service.request(ask(), scoped.principal, NOW);
		await expect(
			scoped.service.decide(mine.id, { approve: true, reason: '', version: 0 }, scoped.principal, NOW),
		).rejects.toThrow('location_out_of_scope');
	});

	it('says how many are there when the last pieces go as it is approved, and passes any other failure on', async () => {
		const approve = async (moveRefused: Error) => {
			const s = setup({ moveRefused });
			const t = await s.service.request(ask(), s.principal, NOW);
			return s.service.decide(t.id, { approve: true, reason: '', version: 0 }, s.principal, NOW);
		};
		const here = { locationId: 'loc_bar', onHand: 3, held: 1, reserved: 1 };
		await expect(approve(new StockMovementRefusedError('v_kan', here))).rejects.toMatchObject({
			status: 409,
			response: {
				message: 'transfer_not_enough_stock:KAN-PB',
				issues: [
					{
						params: {
							place: 'Barasat warehouse',
							soldBy: 'piece',
							freeQty: 1,
							onHandQty: 3,
							heldQty: 1,
							reservedQty: 1,
						},
					},
				],
			},
		});
		// Refused for the variant as a whole, or for something else: not this place's own number.
		await expect(approve(new StockMovementRefusedError('v_kan'))).rejects.toThrow(
			'stock movement refused for v_kan',
		);
		await expect(approve(new Error('disk full'))).rejects.toThrow('disk full');
	});

	it('refuses the last pieces from a location no longer kept without naming it', async () => {
		const s = setup();
		const t = await s.service.request(ask(), s.principal, NOW);
		s.store.set(t.id, { ...t, fromLocationId: 'loc_gone' });
		await expect(
			s.service.decide(t.id, { approve: true, reason: '', version: 0 }, s.principal, NOW),
		).rejects.toMatchObject({
			response: { message: 'transfer_not_enough_stock:KAN-PB', issues: [{ params: { place: '', freeQty: 0 } }] },
		});
	});

	it('cancels before it leaves, letting go of what was kept; never after, nor out of reach', async () => {
		const s = setup();
		const asked = await s.service.request(ask(), s.principal, NOW);
		expect(
			(await s.service.cancel(asked.id, { reason: 'Found it here', version: 0 }, s.principal, NOW)).status,
		).toBe('cancelled');
		expect(s.moves).toHaveLength(0);
		const kept = await packing(s);
		await s.service.cancel(kept.id, { reason: 'Order cancelled', version: 1 }, s.principal, NOW);
		expect(s.moves.at(-1)).toMatchObject({ reservedDelta: -2, reasonCode: 'transfer_released' });
		await expect(s.service.cancel(kept.id, { reason: 'again', version: 2 }, s.principal, NOW)).rejects.toThrow(
			'transfer_already_left',
		);
		const far = setup({ scope: { all: false, ids: ['loc_aga'] } });
		far.store.set('t', { ...kept, version: 0 });
		await expect(far.service.cancel('t', { reason: 'nope', version: 0 }, far.principal, NOW)).rejects.toThrow(
			'location_out_of_scope',
		);
	});
});

describe('packing and dispatch (N5)', () => {
	it('saves the checklist as packed so far without moving anything', async () => {
		const s = setup();
		const t = await packing(s);
		const saved = await s.service.pack(
			t.id,
			pack(t, { dispatch: false, lines: [{ lineId: t.lines[0]!.lineId, packed: 9 }], ewayBillNumber: '' }),
			s.principal,
			NOW,
		);
		expect([saved.lines[0]!.packed, saved.ewayBillNumber, saved.status]).toEqual([2, null, 'packing']);
		const untouched = await s.service.pack(t.id, pack(saved, { dispatch: false, lines: [] }), s.principal, NOW);
		expect(untouched.lines[0]!.packed).toBe(2);
		expect(s.audit.slice(-2)).toEqual(['transfer.pack', 'transfer.pack']);
	});

	it('refuses a step from a page opened before somebody else saved the transfer, in words', async () => {
		const s = setup();
		const changed = { status: 409, response: { message: 'transfer_changed' } };
		const asked = await s.service.request(ask(), s.principal, NOW);
		for (const approve of [true, false])
			await expect(
				s.service.decide(asked.id, { approve, reason: 'Needed here', version: 9 }, s.principal, NOW),
			).rejects.toMatchObject(changed);
		const older = await packing(s);
		const kept = await s.service.pack(older.id, pack(older, { dispatch: false }), s.principal, NOW);
		for (const dispatch of [true, false])
			await expect(s.service.pack(older.id, pack(older, { dispatch }), s.principal, NOW)).rejects.toMatchObject(
				changed,
			);
		const { version } = older;
		await expect(
			s.service.cancel(older.id, { reason: 'Not needed', version }, s.principal, NOW),
		).rejects.toMatchObject(changed);
		await s.service.pack(older.id, pack(kept), s.principal, NOW);
		const lines = older.lines.map(({ lineId, quantity }) => ({ lineId, arrived: quantity, damaged: 0, note: '' }));
		await expect(
			s.service.receive(older.id, { lines, short: 'carrier_claim', version }, s.principal, NOW),
		).rejects.toMatchObject(changed);
	});

	it('dispatches within one GSTIN: layers leave oldest first at the sender, a delivery challan, transit in the books', async () => {
		const s = setup();
		const t = await packing(s);
		const sent = await s.service.pack(t.id, pack(t), s.principal, NOW);
		expect(sent).toMatchObject({
			status: 'in_transit',
			challanNumber: 'DC/26-27/000002',
			crossGstin: false,
			valueINR: 8_200,
		});
		// The layer from before locations counts as the default location's (Barasat); Salt Lake's own is left alone.
		expect(s.consumed).toEqual([
			['L1', 1],
			['L2', 1],
		]);
		expect(sent.lines[0]!.drawn.map((d) => d.layerId)).toEqual(['L1', 'L2']);
		expect(s.moves.at(-1)).toMatchObject({
			quantityDelta: -2,
			reservedDelta: -2,
			reasonCode: 'transfer_out',
			locationId: 'loc_bar',
		});
		expect(s.posted[0]!.lines).toEqual([
			{ ledger: { role: 'stock_in_transit' }, locationId: 'loc_bar', debitPaise: 820_000 },
			{ ledger: { role: 'stock_in_hand' }, locationId: 'loc_bar', creditPaise: 820_000 },
		]);
		expect(s.issued.at(-1)).toEqual(['deliveryChallan', 'reg_wb']);
	});

	it('reads no e-way bill limit without the e-document service: Dispatch waits for none, the views show none', async () => {
		const s = setup({ noEdocs: true });
		const t = await packing(s);
		const sent = await s.service.pack(t.id, pack(t), s.principal, NOW);
		expect(sent.status).toBe('in_transit');
		expect(await s.service.view(t.id, s.principal)).toMatchObject({ ewayBillFromINR: null, ewayBillNeeded: false });
		const stock = await s.service.stockByLocation(
			{ chip: 'all', page: 1, pageSize: 20 } as never,
			s.principal,
			NOW,
		);
		expect(stock.ewayBillFromINR).toBeNull();
		// The service's own steps: no record without it, and a location it can't find moves from no State.
		type Steps = {
			recordEWayBill: (this: unknown, t: unknown, by: null, now: Date) => Promise<void>;
			eWayBillLimitFor: (this: unknown, t: unknown, day: string) => Promise<number | null>;
		};
		const steps = TransfersService.prototype as unknown as Steps;
		await expect(steps.recordEWayBill.call({ edocs: null }, t, null, NOW)).resolves.toBeUndefined();
		const limit = vi.fn(async (_day: string, _from: string | null, _to: string | null) => 50_000);
		const lost = { edocs: { eWayBillLimit: limit }, locations: { list: async () => [] } };
		await steps.eWayBillLimitFor.call(lost, { fromLocationId: 'loc_gone', toLocationId: 'loc_gone' }, '2026-11-23');
		expect(limit).toHaveBeenCalledWith('2026-11-23', null, null);
	});

	it('names what keeps Dispatch off, wants the e-way bill above the threshold, and refuses pieces with no cost', async () => {
		const s = setup({ threshold: 5_000 });
		const t = await packing(s);
		await expect(
			s.service.pack(
				t.id,
				pack(t, { sealNumber: '', lines: [{ lineId: t.lines[0]!.lineId, packed: 1 }] }),
				s.principal,
				NOW,
			),
		).rejects.toThrow('transfer_cannot_dispatch:not_all_packed,seal_missing,eway_bill_missing');
		expect(
			(await s.service.pack(t.id, pack(t, { ewayBillNumber: '341012345678' }), s.principal, NOW)).ewayBillNumber,
		).toBe('341012345678');
		const odd = setup();
		const o = await packing(odd, ask({ lines: [{ variantId: 'v_odd', quantity: 1 }] }));
		await expect(odd.service.pack(o.id, pack(o), odd.principal, NOW)).rejects.toThrow('cost_layers_missing:ODD');
		await expect(odd.service.pack(o.id, pack(o, { version: 0 }), odd.principal, NOW)).rejects.toThrow();
		const scoped = setup({ scope: { all: false, ids: ['loc_sl'] } });
		scoped.store.set('t', { ...o, version: 0 });
		await expect(scoped.service.pack('t', pack(o, { version: 0 }), scoped.principal, NOW)).rejects.toThrow(
			'location_out_of_scope',
		);
		await s.service.request(ask(), s.principal, NOW);
		const asked = [...s.store.values()].find((x) => x.status === 'requested') as StockTransfer;
		await expect(s.service.pack(asked.id, pack(asked), s.principal, NOW)).rejects.toThrow('transfer_not_packing');
	});

	it('needs no e-way bill for a consignment of exactly the limit, and one a paisa above it, on a challan and an invoice', async () => {
		// Two sarees cost ₹8,200; a branch invoice adds 5% to them.
		for (const [toLocationId, value] of [
			['loc_sl', 8_200],
			['loc_aga', 8_610],
			['loc_wb2', 8_610],
		] as const) {
			const at = setup({ threshold: value });
			const free = await packing(at, ask({ toLocationId }));
			expect(await at.service.view(free.id, at.principal)).toMatchObject({
				ewayBillFromINR: value,
				ewayValueINR: value,
				ewayBillNeeded: false,
			});
			expect((await at.service.pack(free.id, pack(free), at.principal, NOW)).status).toBe('in_transit');
			// Once it has left, its papers say the same.
			expect((await at.service.view(free.id, at.principal)).ewayBillNeeded).toBe(false);

			const over = setup({ threshold: value - 0.01 });
			const held = await packing(over, ask({ toLocationId }));
			expect((await over.service.view(held.id, over.principal)).ewayBillNeeded).toBe(true);
			await expect(over.service.pack(held.id, pack(held), over.principal, NOW)).rejects.toThrow(
				'transfer_cannot_dispatch:eway_bill_missing',
			);
			const sent = await over.service.pack(
				held.id,
				pack(held, { ewayBillNumber: '341012345678' }),
				over.principal,
				NOW,
			);
			expect((await over.service.view(sent.id, over.principal)).ewayBillNeeded).toBe(true);
		}
	});

	it('judges two lines of one item on the invoice itself, whose second line draws on a dearer layer', async () => {
		const s = setup({ threshold: 8_500 });
		const line = { variantId: 'v_kan', quantity: 1 };
		const t = await packing(s, ask({ toLocationId: 'loc_aga', lines: [line, line] }));
		const { stock } = s.service as unknown as { stock: { consumeLayer: (id: string, q: number) => Promise<void> } };
		stock.consumeLayer = async (id, quantity) => {
			s.layers['v_kan'] = (s.layers['v_kan'] as { id: string; quantityRemaining: number }[]).map((layer) =>
				layer.id === id ? { ...layer, quantityRemaining: layer.quantityRemaining - quantity } : layer,
			);
		};
		// Each alone would take the ₹4,000 layer: ₹8,400 with tax. Together they come to ₹8,610.
		expect(await s.service.view(t.id, s.principal)).toMatchObject({ ewayValueINR: 8_400, ewayBillNeeded: false });
		await expect(s.service.pack(t.id, pack(t), s.principal, NOW)).rejects.toThrow(
			'transfer_cannot_dispatch:eway_bill_missing',
		);
	});

	it('prints the HSN the piece is sold under when it leaves, not the one it was asked for with (R5-08)', async () => {
		const s = setup();
		const t = await packing(s, ask({ toLocationId: 'loc_aga', lines: [{ variantId: 'v_mul', quantity: 10 }] }));
		expect(t.lines[0]!.hsn).toBeNull();
		const mul = FACTS['v_mul']!;
		try {
			mul['hsnCode'] = '5208';
			const sent = await s.service.pack(t.id, pack(t), s.principal, NOW);
			expect([sent.branchInvoice?.taxableINR, sent.branchInvoice?.igstINR]).toEqual([120, 6]);
			// Issued: a later change of the product's code never reaches it.
			mul['hsnCode'] = '5407';
			expect((await s.service.view(t.id, s.principal)).lines[0]!.hsn).toBe('5208');
		} finally {
			mul['hsnCode'] = null;
		}
	});

	it('keeps the code a line was asked for with when its piece is no longer found', async () => {
		const s = setup();
		const t = await packing(s, ask({ toLocationId: 'loc_aga' }));
		const before = (await s.service.view(t.id, s.principal)).ewayValueINR;
		// Two sarees at ₹4,000 and ₹4,200 with 5% on them.
		expect(before).toBe(8_610);
		const kan = FACTS['v_kan']!;
		try {
			delete FACTS['v_kan'];
			expect((await s.service.view(t.id, s.principal)).ewayValueINR).toBe(before);
			const sent = await s.service.pack(t.id, pack(t), s.principal, NOW);
			expect([sent.lines[0]!.hsn, sent.branchInvoice?.igstINR]).toEqual(['5007', 410]);
		} finally {
			FACTS['v_kan'] = kan;
		}
	});

	it('to another GSTIN supplies at cost with IGST on a branch invoice from the sender’s series (N8)', async () => {
		const s = setup();
		const t = await packing(s, ask({ toLocationId: 'loc_aga' }));
		const sent = await s.service.pack(t.id, pack(t), s.principal, NOW);
		expect(sent.crossGstin).toBe(true);
		expect(sent.challanNumber).toBeNull();
		expect(sent.branchInvoice).toMatchObject({
			number: 'TI/26-27/000002',
			fromGstin: '19DBYPS6736R1ZZ',
			toGstin: '16AAAAA0000A1Z5',
			taxableINR: 8_200,
			igstINR: 410,
			totalINR: 8_610,
		});
		expect(s.issued.at(-1)).toEqual(['taxInvoice', 'reg_wb']);
		expect(s.posted[0]!.lines.map((l) => l.ledger.role)).toEqual([
			'branch_account',
			'branch_transfer_sales',
			'output_igst',
			'cost_of_goods_sold',
			'stock_in_hand',
		]);
		const noHsn = setup();
		const m = await packing(noHsn, ask({ toLocationId: 'loc_aga', lines: [{ variantId: 'v_mul', quantity: 10 }] }));
		// Before Dispatch a line it would refuse leaves the e-way bill judged at cost.
		const seen = await noHsn.service.view(m.id, noHsn.principal);
		expect(seen.ewayValueINR).toBe(seen.estimatedValueINR);
		await expect(noHsn.service.pack(m.id, pack(m), noHsn.principal, NOW)).rejects.toThrow(
			'transfer_hsn_missing:MUL-WHT',
		);
		// A location with no GST registration of its own is under the business's one GSTIN.
		const plain = setup();
		const p = await packing(plain, ask({ toLocationId: 'loc_nogst' }));
		expect((await plain.service.pack(p.id, pack(p), plain.principal, NOW)).crossGstin).toBe(false);
	});

	it('numbers the challan from a location with no registration of its own in the series of the GSTIN it falls under (one DC series)', async () => {
		// The pop-up in West Bengal has no registration of its own; its pieces leave on a challan.
		const fromPopUp = async (s: ReturnType<typeof setup>) => {
			s.free['v_kan'] = { loc_nogst: 3 };
			s.layers['v_kan']!.push({
				id: 'L9',
				quantityRemaining: 3,
				unitCostINR: 4_100,
				receivedAt: '2026-10-05T00:00:00.000Z',
				locationId: 'loc_nogst',
			});
			const t = await packing(s, ask({ fromLocationId: 'loc_nogst', toLocationId: 'loc_bar' }));
			return s.service.pack(t.id, pack(t), s.principal, NOW);
		};
		// With the home GSTIN on Shop details, a location in its State falls under it: DC@reg_wb, as parcels and purchase
		// returns under that GSTIN.
		const home = setup({ homeGstin: '19DBYPS6736R1ZZ' });
		expect(await fromPopUp(home)).toMatchObject({ status: 'in_transit', crossGstin: false });
		expect(home.issued.at(-1)).toEqual(['deliveryChallan', 'reg_wb']);
		// Before the shop's GSTIN is saved it falls under none: the series' counter of no registration.
		const none = setup();
		await fromPopUp(none);
		expect(none.issued.at(-1)).toEqual(['deliveryChallan', undefined]);
	});
});

describe('receiving (N6)', () => {
	async function inTransit(s: ReturnType<typeof setup>, write = ask()) {
		const t = await packing(s, write);
		return s.service.pack(t.id, pack(t), s.principal, NOW);
	}

	it('puts what arrived into the receiver’s stock at the cost it left at', async () => {
		const s = setup();
		const t = await inTransit(s);
		const got = await s.service.receive(
			t.id,
			{
				lines: [{ lineId: t.lines[0]!.lineId, arrived: 2, damaged: 0, note: '' }],
				short: 'carrier_claim',
				version: t.version,
			},
			s.principal,
			NOW,
		);
		expect([got.status, got.short]).toEqual(['received', null]);
		expect(
			s.created.map((l) => [l['unitCostINR'], l['quantityReceived'], l['locationId'], l['sourceType']]),
		).toEqual([
			[4_000, 1, 'loc_sl', 'transfer'],
			[4_200, 1, 'loc_sl', 'transfer'],
		]);
		expect(s.moves.at(-1)).toMatchObject({
			quantityDelta: 2,
			heldDelta: 0,
			reasonCode: 'transfer_in',
			locationId: 'loc_sl',
			note: null,
		});
		expect(s.posted.at(-1)!.lines).toEqual([
			{ ledger: { role: 'stock_in_hand' }, locationId: 'loc_sl', debitPaise: 820_000 },
			{ ledger: { role: 'stock_in_transit' }, locationId: 'loc_bar', creditPaise: 820_000 },
		]);
	});

	it('turns a short piece into a claim or loss and holds a damaged one', async () => {
		const s = setup();
		const t = await inTransit(
			s,
			ask({
				lines: [
					{ variantId: 'v_kan', quantity: 2 },
					{ variantId: 'v_mul', quantity: 10 },
				],
			}),
		);
		const [kan, mul] = t.lines;
		const got = await s.service.receive(
			t.id,
			{
				lines: [
					{ lineId: kan!.lineId, arrived: 1, damaged: 1, note: 'stained' },
					{ lineId: mul!.lineId, arrived: 10, damaged: 0, note: '' },
				],
				short: 'transit_loss',
				version: t.version,
			},
			s.principal,
			NOW,
		);
		expect([got.status, got.short, got.lines[0]!.holdId?.startsWith('hold_'), got.lines[1]!.holdId]).toEqual([
			'received_short',
			'transit_loss',
			true,
			null,
		]);
		expect(s.holds[0]).toMatchObject({
			quantity: 1,
			reason: 'damaged',
			note: `Arrived damaged on ${t.number}: stained`,
		});
		// Revision 6, C1: the page reads what was lost and the input tax taken back on it.
		expect([got.shortValueINR, got.lostInputTax]).toEqual([4_200, { cgstINR: 105, sgstINR: 105 }]);
		// Hand-worked: arrived 4,000 (the oldest saree) + 10 x 12; short the 4,200 saree, whose 5% input tax (210) goes
		// back as CGST and SGST (s.17(5)(h)).
		expect(s.posted.at(-1)!.lines).toEqual([
			{ ledger: { role: 'stock_in_hand' }, locationId: 'loc_sl', debitPaise: 412_000 },
			{ ledger: { role: 'transit_loss' }, locationId: 'loc_sl', debitPaise: 420_000 },
			{ ledger: { role: 'stock_in_transit' }, locationId: 'loc_bar', creditPaise: 832_000 },
			{ ledger: { role: 'stock_loss' }, locationId: 'loc_sl', debitPaise: 21_000 },
			{ ledger: { role: 'input_cgst' }, locationId: 'loc_sl', creditPaise: 10_500 },
			{ ledger: { role: 'input_sgst' }, locationId: 'loc_sl', creditPaise: 10_500 },
		]);
		const noNote = setup();
		const n = await inTransit(noNote);
		await noNote.service.receive(
			n.id,
			{
				lines: [{ lineId: n.lines[0]!.lineId, arrived: 2, damaged: 2, note: '' }],
				short: 'carrier_claim',
				version: n.version,
			},
			noNote.principal,
			NOW,
		);
		expect(noNote.holds[0]).toMatchObject({ note: `Arrived damaged on ${n.number}` });
		// A short piece with no HSN can't have its input tax worked out, so the count is refused.
		const bare = setup();
		const m = await inTransit(bare, ask({ lines: [{ variantId: 'v_mul', quantity: 10 }] }));
		await expect(
			bare.service.receive(
				m.id,
				{
					lines: [{ lineId: m.lines[0]!.lineId, arrived: 8, damaged: 0, note: '' }],
					short: 'transit_loss',
					version: m.version,
				},
				bare.principal,
				NOW,
			),
		).rejects.toThrow('transfer_hsn_missing:MUL-WHT');
		// Typed on the product afterwards, the same count is taken: stock on its way is never stuck. Hand-worked: 2 of the 10
		// tenths short, 24 at 5% = 1.20. The line stays as its challan printed it (R5-08).
		const malmal = FACTS['v_mul']!;
		try {
			malmal['hsnCode'] = '5208';
			const got = await bare.service.receive(
				m.id,
				{
					lines: [{ lineId: m.lines[0]!.lineId, arrived: 8, damaged: 0, note: '' }],
					short: 'transit_loss',
					version: m.version,
				},
				bare.principal,
				NOW,
			);
			expect([got.status, got.lostInputTax, got.lines[0]!.hsn]).toEqual([
				'received_short',
				{ cgstINR: 0.6, sgstINR: 0.6 },
				null,
			]);
		} finally {
			malmal['hsnCode'] = null;
		}
		// Nothing arrived: the whole line is lost, and its input tax (5% of 8,200) taken back.
		const none = setup();
		const z = await inTransit(none);
		await none.service.receive(
			z.id,
			{
				lines: [{ lineId: z.lines[0]!.lineId, arrived: 0, damaged: 0, note: '' }],
				short: 'carrier_claim',
				version: z.version,
			},
			none.principal,
			NOW,
		);
		expect(none.moves.filter((m) => m['reasonCode'] === 'transfer_in')).toEqual([]);
		expect(none.posted.at(-1)!.lines.map((l) => [l.ledger.role, l.debitPaise ?? -(l.creditPaise ?? 0)])).toEqual([
			['carrier_claims_receivable', 820_000],
			['stock_in_transit', -820_000],
			['stock_loss', 41_000],
			['input_cgst', -20_500],
			['input_sgst', -20_500],
		]);
	});

	it('takes the receiver’s IGST credit across GSTINs, and refuses a count that is missing or impossible', async () => {
		const s = setup();
		const t = await inTransit(s, ask({ toLocationId: 'loc_aga' }));
		await s.service.receive(
			t.id,
			{
				lines: [{ lineId: t.lines[0]!.lineId, arrived: 2, damaged: 0, note: '' }],
				short: 'carrier_claim',
				version: t.version,
			},
			s.principal,
			NOW,
		);
		expect(s.posted.at(-1)!.lines.map((l) => [l.ledger.role, l.locationId])).toEqual([
			['stock_in_hand', 'loc_aga'],
			['input_igst', 'loc_aga'],
			['branch_account', 'loc_aga'],
		]);
		expect([s.store.get(t.id)!.shortValueINR, s.store.get(t.id)!.lostInputTax]).toEqual([0, null]);
		const bad = setup();
		const b = await inTransit(bad);
		const line = b.lines[0]!.lineId;
		await expect(
			bad.service.receive(b.id, { lines: [], short: 'carrier_claim', version: b.version }, bad.principal, NOW),
		).rejects.toThrow('transfer_count_missing:KAN-PB');
		await expect(
			bad.service.receive(
				b.id,
				{
					lines: [{ lineId: line, arrived: 3, damaged: 0, note: '' }],
					short: 'carrier_claim',
					version: b.version,
				},
				bad.principal,
				NOW,
			),
		).rejects.toThrow('transfer_count_wrong');
		await expect(
			bad.service.receive(
				b.id,
				{
					lines: [{ lineId: line, arrived: 1, damaged: 2, note: '' }],
					short: 'carrier_claim',
					version: b.version,
				},
				bad.principal,
				NOW,
			),
		).rejects.toThrow('transfer_count_wrong');
		const asked = await bad.service.request(ask(), bad.principal, NOW);
		await expect(
			bad.service.receive(asked.id, { lines: [], short: 'carrier_claim', version: 0 }, bad.principal, NOW),
		).rejects.toThrow('transfer_not_in_transit');
		const far = setup({ scope: { all: false, ids: ['loc_bar'] } });
		far.store.set('t', { ...b, version: 0 });
		await expect(
			far.service.receive('t', { lines: [], short: 'carrier_claim', version: 0 }, far.principal, NOW),
		).rejects.toThrow('location_out_of_scope');
	});
});

describe('the lists and the page (N1, N3, N4)', () => {
	it('lists transfers in reach with names and pieces, every location for the owner', async () => {
		const s = setup({ scope: { all: false, ids: ['loc_sl'] } });
		const t = await s.service.request(
			ask({
				lines: [
					{ variantId: 'v_kan', quantity: 2 },
					{ variantId: 'v_mul', quantity: 25 },
				],
			}),
			s.principal,
			NOW,
		);
		s.store.set('ghost', { ...t, id: 'ghost', fromLocationId: 'loc_gone' });
		const list = await s.service.list(
			{ from: '2026-11-01', to: '2026-11-30', chip: 'all', search: '', page: 1, pageSize: 25 },
			s.principal,
		);
		expect(list.items.map((r) => [r.fromName, r.toName, r.pieces])).toEqual([
			['Barasat warehouse', 'Salt Lake warehouse', 3],
			['loc_gone', 'Salt Lake warehouse', 3],
		]);
		const repoList = (s.service as unknown as { repo: { list: ReturnType<typeof vi.fn> } }).repo.list;
		expect(repoList.mock.lastCall?.[0]).toMatchObject({ locationIds: ['loc_sl'] });
		const owner = setup();
		await owner.service.list(
			{ from: '2026-11-01', to: '2026-11-30', chip: 'all', search: '', page: 1, pageSize: 25 },
			owner.principal,
		);
		expect(
			(owner.service as unknown as { repo: { list: ReturnType<typeof vi.fn> } }).repo.list.mock.lastCall?.[0],
		).toMatchObject({ locationIds: null });
	});

	it('shows a transfer with what this person may do now, and what it would cost to send', async () => {
		const s = setup({ threshold: 1_00_000 });
		const t = await s.service.request(ask(), s.principal, NOW);
		expect(await s.service.view(t.id, s.principal)).toMatchObject({
			may: { decide: true, pack: false, receive: false, cancel: true },
			ewayBillFromINR: 1_00_000,
			estimatedValueINR: 8_200,
			crossGstin: false,
		});
		// Before Dispatch it already says which document it will go on: to another State's GSTIN, a branch invoice.
		const cross = await s.service.request(ask({ toLocationId: 'loc_aga' }), s.principal, NOW);
		expect((await s.service.view(cross.id, s.principal)).crossGstin).toBe(true);
		await s.service.decide(t.id, { approve: true, reason: '', version: 0 }, s.principal, NOW);
		const moving = await s.service.pack(
			t.id,
			pack((await s.service.view(t.id, s.principal)) as never),
			s.principal,
			NOW,
		);
		expect((await s.service.view(moving.id, s.principal)).may).toEqual({
			decide: false,
			pack: false,
			receive: true,
			cancel: false,
			// On its way with no e-way bill (under the limit): one can still be entered (EW6C).
			ewayBill: true,
			// B7-ED5: in transit, the sender may cancel it through the pop-up; nothing to send back yet.
			undo: true,
			back: false,
			claim: false,
		});
		expect((await s.service.view(moving.id, s.principal)).estimatedValueINR).toBe(8_200);
		const looker = setup({ permissions: [] });
		const l = await looker.service.request(ask(), looker.principal, NOW);
		expect((await looker.service.view(l.id, looker.principal)).may).toEqual({
			decide: false,
			pack: false,
			receive: false,
			cancel: false,
			ewayBill: false,
			undo: false,
			back: false,
			claim: false,
		});
		expect((await looker.service.view(l.id, undefined)).may.decide).toBe(false);
		const far = setup({ scope: { all: false, ids: ['loc_aga'] } });
		far.store.set('t', t);
		await expect(far.service.view('t', far.principal)).rejects.toThrow('location_out_of_scope');
	});

	it('reads each item’s stock at every location, the chip’s location first, with what is on the way (N1)', async () => {
		const here = setup({ scope: { all: true, ids: [], current: 'loc_sl' } });
		const view = await here.service.stockByLocation(
			{ search: 'kan', chip: 'all', page: 1, pageSize: 25 },
			here.principal,
			NOW,
		);
		expect(view.here).toBe('loc_sl');
		expect(view.locations.map((l) => l.id)).toEqual([
			'loc_sl',
			'loc_bar',
			'loc_aga',
			'loc_nogst',
			'loc_wb2',
			'loc_od',
		]);
		expect(view.items[0]).toMatchObject({
			title: 'Kanchipuram Saree · Peacock Blue',
			byLocation: { loc_bar: { onHand: 6, free: 5 }, loc_sl: { onHand: 0, free: 0 } },
			inTransit: 2,
			total: 8,
		});
		expect(view.items.map((i) => i.title)).toEqual(['Kanchipuram Saree · Peacock Blue', 'মলমল', 'ODD']);
		// Revision 6, C1: Send stock reads each place's State and registration, where this person works, and the limit.
		expect(view.locations[0]).toEqual({
			id: 'loc_sl',
			name: 'Salt Lake warehouse',
			stateCode: '19',
			gstRegistrationId: 'reg_wb',
		});
		expect([view.reach, view.ewayBillFromINR]).toEqual([view.locations.map((l) => l.id), 50_000]);
		const one = setup({ scope: { all: false, ids: ['loc_bar', 'loc_gone'] } });
		expect(
			(await one.service.stockByLocation({ search: '', chip: 'all', page: 1, pageSize: 25 }, one.principal))
				.reach,
		).toEqual(['loc_bar']);
		const nowhere = setup({ scope: { all: true, ids: [], current: 'loc_gone' } });
		expect(
			(
				await nowhere.service.stockByLocation(
					{ search: '', chip: 'low', page: 1, pageSize: 25 },
					nowhere.principal,
				)
			).here,
		).toBeNull();
	});
});

describe('the transfer’s print (N7, N8)', () => {
	it('is a delivery challan within one GSTIN, a branch tax invoice to another, and nothing before it leaves', async () => {
		const s = setup();
		const t = await packing(
			s,
			ask({
				lines: [
					{ variantId: 'v_kan', quantity: 2 },
					{ variantId: 'v_mul', quantity: 10 },
				],
			}),
		);
		await expect(s.service.print(t.id, s.principal)).rejects.toThrow('transfer_not_dispatched');
		const sent = await s.service.pack(t.id, pack(t, { ewayBillNumber: '341012345678' }), s.principal, NOW);
		expect(await s.service.print(sent.id, s.principal)).toEqual({
			bytes: new Uint8Array([37]),
			fileName: 'DC-26-27-000002.pdf',
		});
		const [doc, data] = s.printed[0] as [
			string,
			{
				values: Record<string, string>;
				rows: { cells: Record<string, string> }[];
				parties: { consignee: { lines: string[] } };
			},
		];
		expect(doc).toBe('deliveryChallan');
		expect(data.values).toMatchObject({ transport: 'WB 02 AB 1234, seal S-55120', ewayBill: '341012345678' });
		expect(data.rows.map((r) => r.cells['hsn'])).toEqual(['5007', '']);
		expect(data.parties.consignee.lines).toEqual(['Salt Lake warehouse']);
		const bare = setup();
		const b = await packing(bare);
		const plain = await bare.service.pack(b.id, pack(b, { vehicle: '', sealNumber: 'S-1' }), bare.principal, NOW);
		await bare.service.print(plain.id, bare.principal);
		expect((bare.printed[0]![1] as { values: Record<string, string> }).values).toMatchObject({
			transport: 'seal S-1',
		});
		expect((bare.printed[0]![1] as { values: Record<string, string> }).values['ewayBill']).toBeUndefined();

		const cross = setup();
		const c = await packing(cross, ask({ toLocationId: 'loc_aga' }));
		const gone = await cross.service.pack(c.id, pack(c), cross.principal, NOW);
		expect((await cross.service.print(gone.id, cross.principal)).fileName).toBe('TI-26-27-000002.pdf');
		expect(cross.printed[0]![0]).toBe('taxInvoice');
		// Locations brief §9b: the sender is the supplier, on the challan and on the branch invoice alike.
		expect(s.sellers).toEqual([
			expect.objectContaining({
				doc: 'deliveryChallan',
				id: sent.id,
				locationId: 'loc_bar',
				issuedAt: NOW.toISOString(),
			}),
		]);
		expect(cross.sellers).toEqual([expect.objectContaining({ doc: 'taxInvoice', locationId: 'loc_bar' })]);
		const far = setup({ scope: { all: false, ids: ['loc_nogst'] } });
		far.store.set('t', gone);
		await expect(far.service.print('t', far.principal)).rejects.toThrow('location_out_of_scope');
	});

	it('prints both shops as they were when the goods left, however often either has moved since', async () => {
		const versionAt = vi.fn(async (id: string, at: string) => ({
			...LOCATIONS.find((l) => l.id === id),
			name: `${id} of ${at.slice(0, 10)}`,
			address: `${id} old road`,
			city: 'Kolkata',
			pin: '700001',
		}));
		const s = setup({ versionAt });
		const asked = await packing(s);
		const sent = await s.service.pack(asked.id, pack(asked), s.principal, new Date('2026-11-25T06:30:00.000Z'));
		s.store.set(sent.id, { ...sent, createdAt: '2026-11-20T06:30:00.000Z' });
		await s.service.print(sent.id, s.principal);
		const left = '2026-11-25T06:30:00.000Z';
		expect(versionAt.mock.calls).toEqual([
			['loc_bar', left],
			['loc_sl', left],
		]);
		expect(s.printed[0]![1]).toMatchObject({
			values: { purpose: expect.stringContaining('from loc_bar of 2026-11-25 to our own loc_sl of 2026-11-25') },
			parties: { consignee: { lines: ['loc_sl of 2026-11-25', 'loc_sl old road, Kolkata, 700001'] } },
		});
		// The sender's own details are those of that moment too, not of the day the transfer was asked for.
		expect(s.sellers).toEqual([expect.objectContaining({ locationId: 'loc_bar', issuedAt: left })]);
	});
});

describe('transfer routes', () => {
	it('read behind transfer.index, ask behind transfer.create, act behind transfer.manage, wired into the API', async () => {
		const svc = Object.fromEntries(
			[
				'stockByLocation',
				'list',
				'view',
				'request',
				'send',
				'decide',
				'pack',
				'enterEWayBill',
				'receive',
				'cancel',
				'undoChecks',
				'undo',
				'sendBack',
			].map((m) => [m, vi.fn(async () => m)]),
		) as Record<string, unknown>;
		svc['print'] = vi.fn(async () => ({ bytes: new Uint8Array([37]), fileName: 'DC-1.pdf' }));
		const claims = {
			paid: vi.fn(async () => 'paid'),
			writeOff: vi.fn(async () => 'writeOff'),
			undo: vi.fn(async () => 'claimUndo'),
		};
		const c = new TransfersController(svc as never, claims as never);
		const p = { userId: 'u' } as never;
		expect(await c.stock({} as never, p)).toBe('stockByLocation');
		expect(await c.list({} as never, p)).toBe('list');
		expect(await c.view('t', p)).toBe('view');
		expect(await c.request({} as never, p)).toBe('request');
		expect(await c.send({} as never, p)).toBe('send');
		expect(await c.decide('t', {} as never, p)).toBe('decide');
		expect(await c.pack('t', {} as never, p)).toBe('pack');
		expect(await c.eWayBill('t', {} as never, p)).toBe('enterEWayBill');
		expect(await c.receive('t', {} as never, p)).toBe('receive');
		expect(await c.cancel('t', {} as never, p)).toBe('cancel');
		expect(await c.undoChecks('t', { on: '2026-11-24' }, p)).toBe('undoChecks');
		expect(svc['undoChecks']).toHaveBeenCalledWith('t', '2026-11-24', p);
		expect(await c.undo('t', {} as never, p)).toBe('undo');
		expect(await c.back('t', {} as never, p)).toBe('sendBack');
		expect(await c.claimPaid('t', {} as never, p)).toBe('paid');
		expect(await c.claimWriteOff('t', {} as never, p)).toBe('writeOff');
		expect(await c.claimUndo('t', 'claim_4', {} as never, p)).toBe('claimUndo');
		expect(claims.undo).toHaveBeenCalledWith('t', 'claim_4', {}, p);
		const headers: Record<string, string> = {};
		let sent: unknown = null;
		const reply = {
			header(name: string, value: string) {
				headers[name] = value;
				return this;
			},
			send: (body: unknown) => void (sent = body),
		};
		await c.print('t', reply as never, p);
		expect([headers['Content-Disposition'], sent instanceof Buffer]).toEqual(['inline; filename="DC-1.pdf"', true]);
		const perm = (m: keyof TransfersController) =>
			new Reflector().get(PERMISSIONS_KEY, TransfersController.prototype[m]);
		expect([perm('stock'), perm('list'), perm('view'), perm('print')]).toEqual(Array(4).fill(['transfer.index']));
		expect(perm('request')).toEqual(['transfer.create']);
		expect(
			[perm('send'), perm('decide'), perm('pack'), perm('eWayBill'), perm('receive'), perm('cancel')].concat([
				perm('undoChecks'),
				perm('undo'),
				perm('back'),
			]),
		).toEqual(Array(9).fill(['transfer.manage']));
		expect(Reflect.getMetadata('providers', TransfersModule)).toContain(TransfersService);
	});
});

describe('States and GSTINs (REQUEST-37)', () => {
	it('refuses a move to or from another State when that end has no GST registration there', async () => {
		const s = setup();
		await expect(s.service.request(ask({ toLocationId: 'loc_od' }), s.principal, NOW)).rejects.toThrow(
			'transfer_receiver_unregistered',
		);
		await expect(
			s.service.request(ask({ fromLocationId: 'loc_od', toLocationId: 'loc_bar' }), s.principal, NOW),
		).rejects.toThrow('transfer_sender_unregistered');
		// Within West Bengal a location with no registration of its own still takes the challan path.
		expect((await s.service.request(ask({ toLocationId: 'loc_nogst' }), s.principal, NOW)).status).toBe(
			'requested',
		);
	});

	it('bills another GSTIN in the same State with CGST and SGST, posts both heads, and prints them', async () => {
		const s = setup();
		const t = await packing(s, ask({ toLocationId: 'loc_wb2' }));
		const sent = await s.service.pack(t.id, pack(t), s.principal, NOW);
		// Hand-worked: 2 sarees at cost 4,000 + 4,200 = 8,200; 5% split 2.5% + 2.5% = 205 + 205.
		expect(sent.branchInvoice).toMatchObject({
			fromGstin: '19DBYPS6736R1ZZ',
			toGstin: '19DBYPS6736R2ZY',
			taxableINR: 8_200,
			igstINR: 0,
			cgstINR: 205,
			sgstINR: 205,
			totalINR: 8_610,
			ratePercent: 5,
		});
		expect(s.posted[0]!.lines.map((l) => [l.ledger.role, l.debitPaise ?? -(l.creditPaise ?? 0)])).toEqual([
			['branch_account', 861_000],
			['branch_transfer_sales', -820_000],
			['output_cgst', -20_500],
			['output_sgst', -20_500],
			['cost_of_goods_sold', 820_000],
			['stock_in_hand', -820_000],
		]);
		await s.service.receive(
			sent.id,
			{
				lines: [{ lineId: sent.lines[0]!.lineId, arrived: 2, damaged: 0, note: '' }],
				short: 'carrier_claim',
				version: sent.version,
			},
			s.principal,
			NOW,
		);
		expect(
			s.posted.at(-1)!.lines.map((l) => [l.ledger.role, l.locationId, l.debitPaise ?? -(l.creditPaise ?? 0)]),
		).toEqual([
			['stock_in_hand', 'loc_wb2', 820_000],
			['input_cgst', 'loc_wb2', 20_500],
			['input_sgst', 'loc_wb2', 20_500],
			['branch_account', 'loc_wb2', -861_000],
		]);
		await s.service.print(sent.id, s.principal);
		const [doc, data] = s.printed[0] as [string, { taxHeading: string }];
		expect([doc, data.taxHeading]).toEqual(['taxInvoice', 'CGST + SGST']);
	});

	it('keeps each line’s rate and tax with the invoice, so a rate list corrected later never parts a reprint’s lines from its totals', async () => {
		const s = setup();
		const t = await packing(s, ask({ toLocationId: 'loc_aga' }));
		const sent = await s.service.pack(t.id, pack(t), s.principal, NOW);
		const { lineId } = sent.lines[0]!;
		expect(sent.branchInvoice?.lines).toEqual([{ lineId, ratePercent: 5, igstINR: 410, cgstINR: 0, sgstINR: 0 }]);
		await s.service.print(sent.id, s.principal);
		const corrected = HSN_RATES.entries.map((entry) => ({ ...entry, ratePercent: 12 }));
		const list = vi.spyOn(hsnRateTemplates, 'ruleSetEntries').mockResolvedValue(corrected);
		try {
			await s.service.print(sent.id, s.principal);
			// One from before the lines were kept is worked out from the list as it stands, as ever.
			s.store.set(sent.id, { ...sent, branchInvoice: { ...sent.branchInvoice!, lines: undefined } });
			await s.service.print(sent.id, s.principal);
		} finally {
			list.mockRestore();
		}
		const papers = s.printed.map(([, data]) => data as { rows: { cells: Record<string, string> }[] });
		const taxed = papers.map(({ rows }) => [rows[0]!.cells['gstRate'], rows[0]!.cells['amount']]);
		expect(taxed[1]).toEqual(taxed[0]);
		expect(taxed.map(([rate]) => rate)).toEqual(['5%', '5%', '12%']);
		expect(papers[1]).toEqual(papers[0]);
	});

	it('wants the e-way bill when the branch invoice with its tax is above the limit, though the cost alone is below it', async () => {
		// Cost 8,200 is under 8,500; with 5% IGST the consignment is 8,610.
		const s = setup({ threshold: 8_500 });
		const t = await packing(s, ask({ toLocationId: 'loc_aga' }));
		// The page judges it as Dispatch does, so its check asks for the bill before Dispatch is pressed.
		expect(await s.service.view(t.id, s.principal)).toMatchObject({
			crossGstin: true,
			estimatedValueINR: 8_200,
			ewayValueINR: 8_610,
			ewayBillNeeded: true,
		});
		await expect(s.service.pack(t.id, pack(t), s.principal, NOW)).rejects.toThrow(
			'transfer_cannot_dispatch:eway_bill_missing',
		);
		const fresh = await s.service.pack(t.id, pack(t, { ewayBillNumber: '341012345678' }), s.principal, NOW);
		expect(fresh.branchInvoice?.totalINR).toBe(8_610);
	});
});

describe('sending stock without being asked (revision 6, C1)', () => {
	it('keeps the pieces at once and starts at the stock-out checklist, approved by the sending', async () => {
		const s = setup({ scope: { all: false, ids: ['loc_bar'] } });
		const sent = await s.service.send(ask({ neededBy: null, note: 'For the Puja window' }), s.principal, NOW);
		expect([sent.status, sent.startedBy, sent.timeline.map((step) => [step.status, step.by])]).toEqual([
			'packing',
			'sender',
			[
				['requested', 'adm_meera'],
				['packing', 'adm_meera'],
			],
		]);
		expect(s.moves).toEqual([
			expect.objectContaining({
				variantId: 'v_kan',
				reservedDelta: 2,
				reasonCode: 'transfer_kept',
				locationId: 'loc_bar',
				approverUserId: 'adm_meera',
			}),
		]);
		expect([s.store.get(sent.id)?.status, s.audit]).toEqual(['packing', ['transfer.send']]);
		expect((await s.service.view(sent.id, s.principal)).may).toEqual({
			decide: false,
			pack: true,
			receive: false,
			cancel: true,
			ewayBill: false,
			undo: false,
			back: false,
			claim: false,
		});
		// A request still waits for the sender, and says the receiver asked.
		const asked = await setup().service.request(ask(), s.principal, NOW);
		expect([asked.status, asked.startedBy]).toEqual(['requested', 'receiver']);
	});

	it('refuses a sender out of reach, more than is free there, and another State with no registration', async () => {
		const far = setup({ scope: { all: false, ids: ['loc_sl'] } });
		await expect(far.service.send(ask(), far.principal, NOW)).rejects.toThrow('location_out_of_scope');
		const short = setup();
		await expect(
			short.service.send(ask({ lines: [{ variantId: 'v_kan', quantity: 6 }] }), short.principal, NOW),
		).rejects.toThrow('transfer_not_enough_stock:KAN-PB');
		expect(short.store.size).toBe(0);
		await expect(short.service.send(ask({ toLocationId: 'loc_od' }), short.principal, NOW)).rejects.toThrow(
			'transfer_receiver_unregistered',
		);
	});
});

describe('a transfer’s e-way bill after dispatch (e-way bill actions brief, EW6)', () => {
	const edocsStandIn = () => {
		const listeners: ((change: EWayBillChange) => Promise<void>)[] = [];
		return {
			listeners,
			onEWayBillChange: vi.fn(
				(listener: (change: EWayBillChange) => Promise<void>) => void listeners.push(listener),
			),
			recordForTransfer: vi.fn(async () => undefined),
		};
	};
	const change = (patch: Partial<EWayBillChange> = {}): EWayBillChange => ({
		orderId: null,
		transferId: null,
		action: 'partB',
		ewbNumber: '341012345678',
		validUntil: '2026-11-26T18:29:59.000Z',
		vehicleOrDocumentNo: 'WB26C7781',
		place: 'Barasat',
		remainingKm: null,
		reason: 'breakdown',
		remark: '',
		byHand: true,
		by: 'adm_meera',
		at: '2026-11-25T04:00:00.000Z',
		...patch,
	});

	it('keeps the bill typed at packing as a record once the goods leave, named to the receiving end', async () => {
		const edocs = edocsStandIn();
		const s = setup({ edocs });
		const t = await packing(s, ask({ toLocationId: 'loc_aga' }));
		const sent = await s.service.pack(t.id, pack(t, { ewayBillNumber: '341012345678' }), s.principal, NOW);
		expect(edocs.recordForTransfer).toHaveBeenCalledWith(
			sent,
			{ name: 'Agartala store', gstin: '16AAAAA0000A1Z5' },
			'adm_meera',
			NOW,
		);
		// Within one GSTIN the receiving end has no GSTIN of its own; packing alone records nothing.
		const same = await packing(s);
		await s.service.pack(
			same.id,
			pack(same, { ewayBillNumber: '341012345679', dispatch: false }),
			s.principal,
			NOW,
		);
		expect(edocs.recordForTransfer).toHaveBeenCalledTimes(1);
		const left = await s.service.pack(
			same.id,
			pack({ ...same, version: same.version + 1 }, { ewayBillNumber: '341012345679' }),
			undefined,
			NOW,
		);
		expect(edocs.recordForTransfer).toHaveBeenLastCalledWith(
			left,
			{ name: 'Salt Lake warehouse', gstin: null },
			'system',
			NOW,
		);
		// No bill typed: nothing to record; no e-docs service: nothing either.
		const none = await packing(s);
		await s.service.pack(none.id, pack(none), s.principal, NOW);
		expect(edocs.recordForTransfer).toHaveBeenCalledTimes(2);
		const bare = setup();
		const b = await packing(bare);
		expect(
			(await bare.service.pack(b.id, pack(b, { ewayBillNumber: '341012345670' }), bare.principal, NOW))
				.ewayBillNumber,
		).toBe('341012345670');
	});

	it('keeps the e-way bill’s dates and PDF as typed, and dispatches only with both, in order and not ended (EW6B)', async () => {
		const edocs = edocsStandIn();
		const s = setup({ edocs });
		const t = await packing(s);
		// Save keeps whatever is there, half or whole, so packing can stop half way.
		const half = await s.service.pack(
			t.id,
			pack(t, {
				ewayBillNumber: '341012345678',
				ewayBillMadeAt: undefined,
				ewayBillValidUntil: undefined,
				dispatch: false,
			}),
			s.principal,
			NOW,
		);
		expect([half.ewayBillMadeAt, half.ewayBillValidUntil, half.ewayBillPdfId]).toEqual([null, null, null]);
		const tries: [Record<string, unknown>, string][] = [
			[{ ewayBillValidUntil: null }, 'eway_bill_dates_missing'],
			[
				{ ewayBillMadeAt: '2026-11-22T05:00:00.000Z', ewayBillValidUntil: '2026-11-23T18:29:00.000Z' },
				'eway_bill_ended',
			],
		];
		for (const [patch, code] of tries)
			await expect(
				s.service.pack(t.id, pack(half, { ewayBillNumber: '341012345678', ...patch }), s.principal, NOW),
			).rejects.toThrow(`transfer_cannot_dispatch:${code}`);
		// It was 24 Nov, 11:30 am in India: not made later than now, nor a year on, and its end lies after its making. A save
		// half way says so as Dispatch does.
		const wrong: [Record<string, unknown>, Record<string, unknown>][] = [
			[
				{ ewayBillMadeAt: '2026-11-24T06:01:00.000Z' },
				{ code: 'date_after_today', field: 'transfer.ewayBillMadeAt', path: 'ewayBillMadeAt' },
			],
			[
				{ ewayBillMadeAt: '2027-11-24T05:00:00.000Z', ewayBillValidUntil: '2027-11-25T18:29:00.000Z' },
				{ code: 'date_after_today', field: 'transfer.ewayBillMadeAt', path: 'ewayBillMadeAt' },
			],
			[
				{ ewayBillValidUntil: '2026-11-24T05:00:00.000Z' },
				{ code: 'date_before_start', field: 'transfer.ewayBillValidUntil', path: 'ewayBillValidUntil' },
			],
		];
		for (const [patch, refused] of wrong)
			for (const dispatch of [false, true])
				expect(
					await refusedDay(
						s.service.pack(
							t.id,
							pack(half, { ewayBillNumber: '341012345678', ...patch, dispatch }),
							s.principal,
							NOW,
						),
					),
				).toMatchObject(refused);
		expect(s.store.get(t.id)).toMatchObject({ status: 'packing', ewayBillMadeAt: null, ewayBillValidUntil: null });
		const sent = await s.service.pack(
			t.id,
			pack(half, { ewayBillNumber: '341012345678', ewayBillPdfId: 'ast_ewb_pdf' }),
			s.principal,
			NOW,
		);
		expect(sent).toMatchObject({
			status: 'in_transit',
			ewayBillMadeAt: '2026-11-24T05:00:00.000Z',
			ewayBillValidUntil: '2026-11-25T18:29:00.000Z',
			ewayBillPdfId: 'ast_ewb_pdf',
		});
		expect(edocs.recordForTransfer).toHaveBeenCalledWith(sent, expect.anything(), 'adm_meera', NOW);
		// Under the threshold a number typed anyway still needs its dates (EB-D6).
		const small = await packing(s);
		await expect(
			s.service.pack(
				small.id,
				pack(small, { ewayBillNumber: '341012345670', ewayBillMadeAt: null }),
				s.principal,
				NOW,
			),
		).rejects.toThrow('transfer_cannot_dispatch:eway_bill_dates_missing');
	});

	it('follows Update vehicle, Extend and Cancel on the transfer’s copy, in the audit log', async () => {
		const edocs = edocsStandIn();
		const s = setup({ edocs });
		s.service.onModuleInit();
		const t = await packing(s);
		const sent = await s.service.pack(t.id, pack(t, { ewayBillNumber: '341012345678' }), s.principal, NOW);
		const [listener] = edocs.listeners;
		await listener!(change({ transferId: sent.id }));
		expect(s.store.get(sent.id)).toMatchObject({ ewayBillNumber: '341012345678', vehicle: 'WB26C7781' });
		await listener!(change({ transferId: sent.id, action: 'extend', vehicleOrDocumentNo: null }));
		expect(s.store.get(sent.id)?.vehicle).toBe('WB26C7781');
		await listener!(change({ transferId: sent.id, action: 'cancel', validUntil: null }));
		expect(s.store.get(sent.id)).toMatchObject({ ewayBillNumber: null, vehicle: 'WB26C7781' });
		expect(s.audit.slice(-3)).toEqual([
			'transfer.eway_bill_partB',
			'transfer.eway_bill_extend',
			'transfer.eway_bill_cancel',
		]);
		// An order's bill, or a transfer no longer there, changes no transfer.
		await listener!(change({ orderId: 'ord_1' }));
		await listener!(change({ transferId: 'tr_gone' }));
		expect(s.audit.at(-1)).toBe('transfer.eway_bill_cancel');
		setup().service.onModuleInit();
	});

	it('takes a new bill for goods on their way with none, as packing takes it (EW6C, EB-D8, EB-D9)', async () => {
		const edocs = edocsStandIn();
		const s = setup({ edocs });
		s.service.onModuleInit();
		const t = await packing(s);
		const sent = await s.service.pack(t.id, pack(t, { ewayBillNumber: '341012345678' }), s.principal, NOW);
		expect((await s.service.view(sent.id, s.principal)).may.ewayBill).toBe(false);
		await edocs.listeners[0]!(change({ transferId: sent.id, action: 'cancel', validUntil: null }));
		const bare = await s.service.view(sent.id, s.principal);
		expect(bare.may.ewayBill).toBe(true);
		const write = (patch: Record<string, unknown> = {}) =>
			({
				ewayBillNumber: '341012345679',
				ewayBillMadeAt: '2026-11-24T05:30:00.000Z',
				ewayBillValidUntil: '2026-11-25T18:29:00.000Z',
				vehicle: '',
				version: bare.version,
				...patch,
			}) as never;
		// The same checks as Dispatch.
		for (const [patch, code] of [
			[{ ewayBillMadeAt: '2026-11-24T07:00:00.000Z' }, 'date_after_today'],
			[{ ewayBillValidUntil: '2026-11-24T05:30:00.000Z' }, 'date_before_start'],
		] as const)
			expect(await refusedDay(s.service.enterEWayBill(sent.id, write(patch), s.principal, NOW))).toMatchObject({
				code,
			});
		// The refusal names what the end is measured from, so its words can say "before it was made".
		const endsFirst = write({ ewayBillValidUntil: '2026-11-24T05:30:00.000Z' });
		await expect(s.service.enterEWayBill(sent.id, endsFirst, s.principal, NOW)).rejects.toMatchObject({
			response: { issues: [{ params: { event: 'ewb_made', boundary: '2026-11-24T05:30:00.000Z' } }] },
		});
		await expect(
			s.service.enterEWayBill(
				sent.id,
				write({ ewayBillValidUntil: '2026-11-24T05:45:00.000Z' }),
				s.principal,
				NOW,
			),
		).rejects.toThrow('transfer_eway_bill:eway_bill_ended');
		const entered = await s.service.enterEWayBill(
			sent.id,
			write({ ewayBillPdfId: 'ast_ewb_pdf' }),
			s.principal,
			NOW,
		);
		expect(entered).toMatchObject({
			ewayBillNumber: '341012345679',
			ewayBillMadeAt: '2026-11-24T05:30:00.000Z',
			ewayBillValidUntil: '2026-11-25T18:29:00.000Z',
			ewayBillPdfId: 'ast_ewb_pdf',
			// No vehicle typed: the transfer's stays.
			vehicle: 'WB 02 AB 1234',
		});
		expect(s.audit.at(-1)).toBe('transfer.eway_bill_entered');
		expect(edocs.recordForTransfer).toHaveBeenLastCalledWith(entered, expect.anything(), 'adm_meera', NOW);
		// A bill in place is changed through Update vehicle, Extend or Cancel; a new vehicle replaces the old.
		await expect(s.service.enterEWayBill(sent.id, write(), s.principal, NOW)).rejects.toThrow(
			'transfer_eway_bill_active',
		);
		await edocs.listeners[0]!(change({ transferId: sent.id, action: 'cancel', validUntil: null }));
		const again = await s.service.enterEWayBill(
			sent.id,
			write({ vehicle: 'WB 02 AK 4410', version: entered.version + 1 }),
			s.principal,
			NOW,
		);
		expect([again.vehicle, again.ewayBillPdfId]).toEqual(['WB 02 AK 4410', null]);
		// Only for goods on their way, and only at the sending end.
		const waiting = await packing(s);
		await expect(s.service.enterEWayBill(waiting.id, write(), s.principal, NOW)).rejects.toThrow(
			'transfer_not_in_transit',
		);
		const outside = setup({ scope: { all: false, ids: ['loc_aga'] } });
		outside.store.set(sent.id, s.store.get(sent.id) as StockTransfer);
		await expect(outside.service.enterEWayBill(sent.id, write(), outside.principal, NOW)).rejects.toThrow(
			'location_out_of_scope',
		);
	});
});

describe('turning a transfer round (brief "Refunds, fees and draft entries" B7-ED5)', () => {
	const LATER = new Date('2026-11-26T06:00:00.000Z');
	async function inTransit(s: ReturnType<typeof setup>, write = ask(), packed: Record<string, unknown> = {}) {
		const t = await packing(s, write);
		return s.service.pack(t.id, pack(t, packed), s.principal, NOW);
	}
	async function received(s: ReturnType<typeof setup>) {
		const t = await inTransit(s);
		return s.service.receive(
			t.id,
			{
				lines: [{ lineId: t.lines[0]!.lineId, arrived: 2, damaged: 0, note: '' }],
				short: 'carrier_claim',
				version: t.version,
			},
			s.principal,
			NOW,
		);
	}
	const undo = (t: StockTransfer, patch: Record<string, unknown> = {}) =>
		({
			how: 'never_left',
			on: null,
			vehicle: '',
			reason: 'Dispatched to the wrong store; the parcel never left the warehouse.',
			version: t.version,
			...patch,
		}) as never;

	it('"The goods never left": back onto the layers they left from, free at the sender, the dispatch entry reversed', async () => {
		const s = setup();
		const t = await inTransit(s);
		expect(await s.service.undoChecks(t.id, undefined, s.principal, NOW)).toEqual({
			on: '2026-11-24',
			leftOn: '2026-11-24',
			received: false,
			crossGstin: false,
			eway: 'none',
			ewayCancelUntil: null,
			booksOpen: true,
			dispatchEntry: 'JV/26-27/000237',
			allowed: true,
		});
		const done = await s.service.undo(t.id, undo(t), s.principal, NOW);
		expect(done).toMatchObject({
			status: 'cancelled',
			rejectReason: 'Dispatched to the wrong store; the parcel never left the warehouse.',
			challanNumber: 'DC/26-27/000002',
			undo: { how: 'never_left', on: '2026-11-24', vehicle: '', by: 'adm_meera', voucherId: 'jv_rev_jv_1' },
			voucherIds: ['jv_1', 'jv_rev_jv_1'],
		});
		expect(done.timeline.at(-1)).toMatchObject({ status: 'cancelled', by: 'adm_meera' });
		expect(s.released).toEqual([
			{
				variantId: 'v_kan',
				allocations: [
					{ layerId: 'L1', quantity: 1 },
					{ layerId: 'L2', quantity: 1 },
				],
				on: '2026-11-24',
			},
		]);
		expect(s.moves.at(-1)).toMatchObject({
			quantityDelta: 2,
			heldDelta: 0,
			reasonCode: 'transfer_undone',
			locationId: 'loc_bar',
			on: '2026-11-24',
		});
		expect(s.reversed).toEqual([
			[
				'jv_1',
				{
					date: '2026-11-24',
					reason: 'Dispatched to the wrong store; the parcel never left the warehouse.',
					idempotencyKey: `stockTransfer:${t.id}:undo`,
				},
			],
		]);
		expect(s.audit.at(-1)).toBe('transfer.undo_never_left');
		const page = await s.service.view(t.id, s.principal);
		expect([page.may.undo, page.entries]).toEqual([
			false,
			{ dispatch: 'JV/26-27/000237', undo: 'JV/26-27/000238' },
		]);
		// Once cancelled it can't be turned round again.
		await expect(s.service.undo(t.id, undo(done), s.principal, NOW)).rejects.toThrow('transfer_not_in_transit');
	});

	it('asks the books one thing at a time, since the step has one session', async () => {
		const s = setup();
		const t = await inTransit(s);
		const ledger = Reflect.get(s.service, 'ledger') as Pick<LedgerService, 'dayOpenFor' | 'voucherByKey'>;
		const most = mostAtOnce(ledger, 'dayOpenFor', 'voucherByKey');
		await s.service.undo(t.id, undo(t), s.principal, NOW);
		expect(most()).toBe(1);
	});

	it('"Return to sender" is dated the day they came back, from the day they left to today, with how they came', async () => {
		const s = setup();
		const t = await inTransit(s);
		await expect(s.service.undo(t.id, undo(t, { how: 'returned' }), s.principal, LATER)).rejects.toThrow(
			'transfer_undo_date_needed',
		);
		await expect(
			s.service.undo(t.id, undo(t, { how: 'returned', on: '2026-11-23' }), s.principal, LATER),
		).rejects.toThrow('transfer_undo_date_range');
		await expect(
			s.service.undo(t.id, undo(t, { how: 'returned', on: '2026-11-27' }), s.principal, LATER),
		).rejects.toThrow('transfer_undo_date_range');
		const back = await s.service.undo(
			t.id,
			undo(t, {
				how: 'returned',
				on: '2026-11-25',
				vehicle: 'WB 02 AK 4417',
				reason: 'Store shut; van came back.',
			}),
			s.principal,
			LATER,
		);
		expect(back.undo).toMatchObject({ how: 'returned', on: '2026-11-25', vehicle: 'WB 02 AK 4417' });
		expect(s.moves.at(-1)).toMatchObject({ reasonCode: 'transfer_returned', on: '2026-11-25' });
		expect(s.reversed[0]![1]).toMatchObject({ date: '2026-11-25' });
		expect(s.audit.at(-1)).toBe('transfer.undo_returned');
	});

	it('refuses, here as in the pop-up: anything received, a branch invoice, a live or old e-way bill, locked books, out of reach', async () => {
		const s = setup();
		const got = await received(s);
		await expect(s.service.undo(got.id, undo(got), s.principal, NOW)).rejects.toThrow('transfer_undo_received');
		expect((await s.service.undoChecks(got.id, '2026-11-24', s.principal, NOW)).received).toBe(true);
		const waiting = await packing(s);
		await expect(s.service.undo(waiting.id, undo(waiting), s.principal, NOW)).rejects.toThrow(
			'transfer_not_in_transit',
		);
		const cross = await inTransit(s, ask({ toLocationId: 'loc_aga' }));
		expect((await s.service.undoChecks(cross.id, undefined, s.principal, NOW)).allowed).toBe(false);
		await expect(s.service.undo(cross.id, undo(cross), s.principal, NOW)).rejects.toThrow(
			'transfer_undo_branch_invoice',
		);
		// An e-way bill made at 05:00 can be cancelled until 05:00 the next day: cancel it first; after that, never.
		const billed = await inTransit(s, ask(), { ewayBillNumber: '123456789012' });
		expect(await s.service.undoChecks(billed.id, undefined, s.principal, NOW)).toMatchObject({
			eway: 'live',
			ewayCancelUntil: '2026-11-25T05:00:00.000Z',
			allowed: false,
		});
		await expect(s.service.undo(billed.id, undo(billed), s.principal, NOW)).rejects.toThrow(
			'transfer_undo_eway_live',
		);
		await expect(s.service.undo(billed.id, undo(billed), s.principal, LATER)).rejects.toThrow(
			'transfer_undo_eway_too_old',
		);
		s.store.set(billed.id, { ...billed, ewayBillMadeAt: null });
		expect((await s.service.undoChecks(billed.id, undefined, s.principal, NOW)).eway).toBe('too_old');
		// Cancelled with EW4 (the number cleared, its dates kept), the transfer may be turned round.
		s.store.set(billed.id, { ...billed, ewayBillNumber: null });
		expect(await s.service.undoChecks(billed.id, undefined, s.principal, NOW)).toMatchObject({
			eway: 'none',
			allowed: true,
		});
		// Counted at the receiver though still in transit (never so today): refused all the same.
		s.store.set(waiting.id, {
			...billed,
			id: waiting.id,
			lines: billed.lines.map((l) => ({ ...l, arrived: 1 })),
		});
		await expect(s.service.undo(waiting.id, undo(billed), s.principal, NOW)).rejects.toThrow(
			'transfer_undo_received',
		);
		const locked = setup({ booksLocked: true });
		const shut = await inTransit(locked);
		expect((await locked.service.undoChecks(shut.id, undefined, locked.principal, NOW)).booksOpen).toBe(false);
		await expect(locked.service.undo(shut.id, undo(shut), locked.principal, NOW)).rejects.toThrow(
			'transfer_undo_books_locked',
		);
		const far = setup({ scope: { all: false, ids: ['loc_sl'] } });
		far.store.set('t', shut);
		await expect(far.service.undoChecks('t', undefined, far.principal, NOW)).rejects.toThrow(
			'location_out_of_scope',
		);
		await expect(far.service.undo('t', undo(shut), far.principal, NOW)).rejects.toThrow('location_out_of_scope');
	});

	it('posts nothing to reverse when no dispatch entry was kept, and dates a lost In transit step by the last change', async () => {
		const s = setup();
		const t = await inTransit(s);
		s.store.set(t.id, {
			...t,
			voucherIds: [],
			timeline: t.timeline.filter((step) => step.status !== 'in_transit'),
		});
		expect((await s.service.undoChecks(t.id, undefined, s.principal, NOW)).leftOn).toBe('2026-11-24');
		s.ledgerKeys.clear();
		expect((await s.service.undoChecks(t.id, undefined, s.principal, NOW)).dispatchEntry).toBeNull();
		const done = await s.service.undo(t.id, undo(t), s.principal, NOW);
		expect([done.undo?.voucherId, done.voucherIds, s.reversed]).toEqual([null, [], []]);
		expect((await s.service.view(t.id, s.principal)).entries).toEqual({ dispatch: null, undo: null });
	});

	it('Transfer back offers what came, capped at what is free there now, priced from the receiver’s own layers', async () => {
		const s = setup();
		const got = await received(s);
		// Salt Lake has 2 free now (3 on hand, 1 held); its own layer L3 prices them.
		s.free['v_kan'] = { loc_bar: 5, loc_sl: 2 };
		const page = await s.service.view(got.id, s.principal);
		expect(page.may.back).toBe(true);
		expect(page.back).toEqual({
			route: 'challan',
			nextNumber: 'TR/26-27/000099',
			rates: [],
			lines: [
				{
					lineId: got.lines[0]!.lineId,
					hsn: '5007',
					received: 2,
					free: 2,
					most: 2,
					layers: [{ quantity: 2, unitCostINR: 9_999 }],
				},
			],
		});
		const back = await s.service.sendBack(
			got.id,
			{ lines: [{ lineId: got.lines[0]!.lineId, quantity: 2 }], note: 'Back from TR/26-27/000001' },
			s.principal,
			NOW,
		);
		expect(back).toMatchObject({
			status: 'packing',
			fromLocationId: 'loc_sl',
			toLocationId: 'loc_bar',
			startedBy: 'sender',
			note: 'Back from TR/26-27/000001',
			backOf: { id: got.id, number: got.number },
			lines: [expect.objectContaining({ variantId: 'v_kan', quantity: 2 })],
		});
		expect(s.moves.at(-1)).toMatchObject({ reservedDelta: 2, locationId: 'loc_sl', reasonCode: 'transfer_kept' });
		expect(s.store.get(got.id)!.sentBackBy).toEqual([{ id: back.id, number: back.number }]);
		expect(s.audit.slice(-2)).toEqual(['transfer.send', 'transfer.sent_back']);
		// All of it is on its way back: nothing more can go, until that transfer is cancelled.
		expect((await s.service.view(got.id, s.principal)).back!.lines[0]!.most).toBe(0);
		await expect(
			s.service.sendBack(
				got.id,
				{ lines: [{ lineId: got.lines[0]!.lineId, quantity: 1 }], note: '' },
				s.principal,
				NOW,
			),
		).rejects.toThrow('transfer_back_too_many:KAN-PB');
		s.store.set(back.id, { ...back, status: 'cancelled' });
		s.store.set(got.id, {
			...s.store.get(got.id)!,
			sentBackBy: [...s.store.get(got.id)!.sentBackBy, { id: 'tr_gone', number: 'TR/x' }],
		});
		expect((await s.service.view(got.id, s.principal)).back!.lines[0]!.most).toBe(2);
	});

	it('Transfer back refuses a transfer not received, an unknown line, nothing to send, more than is free, out of reach', async () => {
		const s = setup();
		const moving = await inTransit(s);
		await expect(
			s.service.sendBack(
				moving.id,
				{ lines: [{ lineId: moving.lines[0]!.lineId, quantity: 1 }], note: '' },
				s.principal,
				NOW,
			),
		).rejects.toThrow('transfer_back_not_received');
		expect((await s.service.view(moving.id, s.principal)).back).toBeUndefined();
		const got = await received(s);
		await expect(
			s.service.sendBack(got.id, { lines: [{ lineId: 'trl_none', quantity: 1 }], note: '' }, s.principal, NOW),
		).rejects.toThrow('transfer_item_unknown');
		await expect(
			s.service.sendBack(
				got.id,
				{ lines: [{ lineId: got.lines[0]!.lineId, quantity: 0 }], note: '' },
				s.principal,
				NOW,
			),
		).rejects.toThrow('transfer_back_nothing');
		// Salt Lake has none free: Send stock refuses it as it would any other.
		await expect(
			s.service.sendBack(
				got.id,
				{ lines: [{ lineId: got.lines[0]!.lineId, quantity: 2 }], note: '' },
				s.principal,
				NOW,
			),
		).rejects.toThrow('transfer_not_enough_stock:KAN-PB');
		s.store.set(got.id, { ...got, lines: got.lines.map((l) => ({ ...l, arrived: null })) });
		expect((await s.service.view(got.id, s.principal)).back!.lines[0]).toMatchObject({ received: 0, most: 0 });
		await expect(
			s.service.sendBack(
				got.id,
				{ lines: [{ lineId: got.lines[0]!.lineId, quantity: 1 }], note: '' },
				s.principal,
				NOW,
			),
		).rejects.toThrow('transfer_back_too_many:KAN-PB');
		const far = setup({ scope: { all: false, ids: ['loc_bar'] } });
		far.store.set('t', got);
		await expect(
			far.service.sendBack(
				't',
				{ lines: [{ lineId: got.lines[0]!.lineId, quantity: 1 }], note: '' },
				far.principal,
				NOW,
			),
		).rejects.toThrow('location_out_of_scope');
		expect((await far.service.view('t', far.principal)).may.back).toBe(false);
	});

	it('Transfer back refuses what the receiver’s cost layers can’t carry, as Dispatch would, and offers their cost only (round 10)', async () => {
		const s = setup();
		const got = await received(s);
		// Salt Lake holds 2 free, but its layer L3 has only 1 left: the second piece has no recorded cost there.
		s.free['v_kan'] = { loc_bar: 5, loc_sl: 2 };
		s.layers['v_kan'] = (s.layers['v_kan'] as { id: string }[]).map((layer) =>
			layer.id === 'L3' ? { ...layer, quantityRemaining: 1 } : layer,
		);
		expect((await s.service.view(got.id, s.principal)).back!.lines[0]).toMatchObject({
			most: 2,
			layers: [{ quantity: 1, unitCostINR: 9_999 }],
		});
		const sent = s.audit.length;
		await expect(
			s.service.sendBack(
				got.id,
				{ lines: [{ lineId: got.lines[0]!.lineId, quantity: 2 }], note: '' },
				s.principal,
				NOW,
			),
		).rejects.toThrow('cost_layers_missing:KAN-PB');
		// Nothing was kept or started for it.
		expect([s.audit.length, s.store.get(got.id)!.sentBackBy]).toEqual([sent, []]);
		const back = await s.service.sendBack(
			got.id,
			{ lines: [{ lineId: got.lines[0]!.lineId, quantity: 1 }], note: '' },
			s.principal,
			NOW,
		);
		expect(back.lines).toEqual([expect.objectContaining({ variantId: 'v_kan', quantity: 1 })]);
	});

	it('names the route back as Send stock does: a branch invoice with IGST to another State, CGST and SGST within one', async () => {
		const s = setup();
		const got = await received(s);
		const invoice = {
			number: 'TI/26-27/000001',
			date: '2026-11-24',
			fromGstin: '19DBYPS6736R1ZZ',
			toGstin: '16AAAAA0000A1Z5',
			taxableINR: 8_200,
			igstINR: 410,
			cgstINR: 0,
			sgstINR: 0,
			totalINR: 8_610,
			ratePercent: 5,
		};
		s.store.set(got.id, { ...got, crossGstin: true, branchInvoice: invoice });
		const igst = (await s.service.view(got.id, s.principal)).back!;
		expect([igst.route, igst.lines[0]!.hsn]).toEqual(['igst', '5007']);
		// The rates of its own HSN's chapter in force today, so the pop-up judges the e-way bill limit with the tax; no others.
		expect(igst.rates.map((rate) => [rate.code, rate.ratePercent])).toEqual([['50', 5]]);
		s.store.set(got.id, { ...got, crossGstin: true, branchInvoice: { ...invoice, toGstin: '19DBYPS6736R2ZY' } });
		expect((await s.service.view(got.id, s.principal)).back!.route).toBe('cgst_sgst');
	});
});
