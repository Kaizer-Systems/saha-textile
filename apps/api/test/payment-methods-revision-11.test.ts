import 'reflect-metadata';

import type { PaymentMethodNode, PaymentMethodRowView, PaymentMethodWrite } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { EVERYONE_SETS_UP, PaymentMethodsService, shownToStore } from '../src/payment-methods/payment-methods.service';
import { dayChecks, dayRefusal } from './day-checks';
import { inSteps, STEP } from './steps';

/** Brief 26 revision 11 (approved 30 Nov): payment methods by location; and revision 10, H9's fee settings. */

const NOW = new Date('2026-11-30T06:30:00.000Z');
const AT = NOW.toISOString();
const TAKEN = { counter: true, recordPayment: true, businessReceipt: true };
const hdfc = [{ bankAccountId: 'bank_hdfc', from: '2026-11-01' }];
const node = (over: Partial<PaymentMethodNode> & Pick<PaymentMethodNode, 'id' | 'kind'>): PaymentMethodNode => ({
	parentId: null,
	systemKey: null,
	name: { en: over.id, bn: '' },
	order: 0,
	on: true,
	takenAt: null,
	usedAt: null,
	provider: null,
	merchantId: null,
	terminalId: null,
	upiId: null,
	paysInto: [],
	charges: null,
	gateway: null,
	used: false,
	version: 0,
	createdAt: AT,
	updatedAt: AT,
	updatedBy: null,
	...over,
});
const at = (...locationIds: string[]) => ({ online: false, locationIds });
/** Card at all locations; Pine Labs shared by Behala and Gariahat; a machine at each; Gariahat's is the default. */
const ROWS: PaymentMethodNode[] = [
	node({ id: 'pm_card', kind: 'card', takenAt: TAKEN, systemKey: 'card', paysInto: hdfc }),
	node({
		id: 'pm_pine',
		kind: 'card',
		parentId: 'pm_card',
		usedAt: at('loc_b', 'loc_g'),
		feeInvoicesFrom: 'sup_pine',
	}),
	node({
		id: 'pm_p1',
		kind: 'card',
		parentId: 'pm_pine',
		usedAt: at('loc_g'),
		defaultAt: ['loc_g', 'loc_gone'],
		terminalId: '8812',
	}),
	node({
		id: 'pm_p2',
		kind: 'card',
		parentId: 'pm_pine',
		usedAt: at('loc_b'),
		terminalId: '8813',
		chargesLedgerId: 'led_mdr',
		used: true,
		version: 3,
	}),
	node({ id: 'pm_upi', kind: 'upi', takenAt: TAKEN, systemKey: 'upi', paysInto: hdfc, order: 1 }),
	node({ id: 'pm_inv', kind: 'upi', parentId: 'pm_upi', usedAt: { online: true, locationIds: [] } }),
];
const LOCATIONS = [
	{ id: 'loc_b', name: 'Behala store', active: true, store: true },
	{ id: 'loc_g', name: 'Gariahat store', active: true, store: true },
	{ id: 'loc_shut', name: 'Old shop', active: false, store: true },
];

/** A-52: the chart the charges ledger is checked against, and the suppliers on the books. */
const ledgerRow = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	groupId: 'grp_indirect',
	active: true,
	nature: 'expense',
	handPosting: true,
	...over,
});
const CHART = {
	groups: [
		{ id: 'grp_indirect', parentId: null, systemKey: 'indirect_expenses' },
		{ id: 'grp_app', parentId: null, systemKey: 'appropriation' },
	],
	ledgers: [
		ledgerRow('led_rent'),
		ledgerRow('led_mdr'),
		ledgerRow('led_bank', { nature: 'asset' }),
		ledgerRow('led_old', { active: false }),
		ledgerRow('led_control', { handPosting: false }),
		ledgerRow('led_share', { groupId: 'grp_app' }),
	],
};
const SUPPLIERS: Record<string, { active: boolean }> = {
	sup_other: { active: true },
	sup_closed: { active: false },
};

function setup(
	options: {
		chip?: { maySeeAll: boolean; choices: { id: string }[] };
		scope?: { all: boolean; ids: string[]; current: string | null };
		noScopes?: boolean;
		noSuppliers?: boolean;
		/** With the date rules: the last day the row took a payment. */
		taken?: string;
	} = {},
) {
	let rows = ROWS.map((r) => ({ ...r }));
	const repo = {
		list: vi.fn(async () => rows.map((r) => ({ ...r }))),
		insert: vi.fn(async (made: PaymentMethodNode[]) => {
			rows = [...rows, ...made];
		}),
		save: vi.fn(async (row: PaymentMethodNode, version: number) => {
			rows = rows.map((r) => (r.id === row.id ? { ...row, version: version + 1 } : r));
			return row;
		}),
		hold: vi.fn(async () => undefined),
		remove: vi.fn(async (id: string) => {
			rows = rows.filter((r) => r.id !== id);
		}),
		lastTaken: vi.fn(async () => options.taken ?? null),
	};
	const scopes = {
		chip: vi.fn(async () => options.chip ?? { maySeeAll: true, choices: [] }),
		scope: vi.fn(async () => options.scope ?? { all: true, ids: [], current: null }),
	};
	const audit = { append: vi.fn(async () => undefined) };
	const service = new PaymentMethodsService(
		repo as never,
		{ list: async () => [{ id: 'bank_sbi', ledgerId: 'led_sbi', shortName: 'SBI', active: true }] } as never,
		{ list: async () => LOCATIONS } as never,
		{ get: async () => ({}) } as never,
		{ ensureRoleLedger: async () => 'led_x', chart: async () => CHART } as never,
		inSteps,
		audit as never,
		(options.noScopes ? null : scopes) as never,
		(options.noSuppliers ? null : { findById: async (id: string) => SUPPLIERS[id] ?? null }) as never,
		null,
		options.taken ? dayChecks() : null,
	);
	// The set-up rows are already there, so no seeding happens.
	vi.spyOn(service, 'rows').mockImplementation(async () => rows.map((r) => ({ ...r })));
	return { service, repo, scopes, audit, current: () => rows };
}

const person = { userId: 'adm_meera' } as never;
const manager = { maySeeAll: false, choices: [{ id: 'loc_b' }] };
const add = (over: Partial<PaymentMethodWrite>): PaymentMethodWrite => ({
	parentId: 'pm_card',
	kind: 'card',
	name: { en: 'Plutus 3', bn: '' },
	on: true,
	takenAt: null,
	usedAt: at('loc_b'),
	provider: null,
	merchantId: null,
	terminalId: '8814',
	upiId: null,
	charges: null,
	firstBank: null,
	...over,
});

describe('who sets up (L3)', () => {
	it('lets owners and admins set up everything, a store manager only their stores', async () => {
		expect(await setup({ noScopes: true }).service.who(person)).toBe(EVERYONE_SETS_UP);
		expect(await setup().service.who(undefined)).toBe(EVERYONE_SETS_UP);
		expect(await setup().service.who(person)).toBe(EVERYONE_SETS_UP);
		expect(await setup({ chip: manager }).service.who(person)).toEqual({ full: false, locationIds: ['loc_b'] });
	});

	it('shows a store manager the methods and only their stores’ rows, each under the nearest row they see', async () => {
		const { service } = setup();
		const full = await service.view(NOW, EVERYONE_SETS_UP);
		expect(full.scoped).toBe(false);
		expect(full.places?.map((p) => p.id)).toEqual(['loc_b', 'loc_g']);
		expect(full.rows.find((r) => r.id === 'pm_p1')).toMatchObject({
			mayEdit: true,
			defaultPlaces: ['Gariahat store', 'loc_gone'],
		});
		const mine = await service.view(NOW, { full: false, locationIds: ['loc_b'] });
		expect(mine.scoped).toBe(true);
		expect(mine.places).toEqual([{ id: 'loc_b', name: 'Behala store', store: true }]);
		expect(mine.rows.map((r) => [r.id, r.parentId, r.depth, r.mayEdit])).toEqual([
			['pm_card', null, 0, false],
			['pm_p2', 'pm_card', 1, true],
			['pm_upi', null, 0, false],
		]);
	});

	it('keeps a row under its parent when both are the person’s, and unknown places by their id', () => {
		const row = (id: string, parentId: string | null, depth: number, mayEdit: boolean) =>
			({ id, parentId, depth, mayEdit }) as PaymentMethodRowView;
		// A row listed before the row it sits under still sits one level below it.
		expect(shownToStore([row('a', 'm', 1, true), row('m', null, 0, false)]).map((r) => [r.id, r.depth])).toEqual([
			['a', 1],
			['m', 0],
		]);
		// A hidden row with no level above leaves its row at the top.
		expect(
			shownToStore([row('h', null, 1, false), row('c', 'h', 2, true)]).map((r) => [r.id, r.parentId, r.depth]),
		).toEqual([['c', null, 0]]);
		expect(
			shownToStore([
				row('m', null, 0, false),
				row('a', 'm', 1, true),
				row('b', 'a', 2, true),
				row('gone', 'x', 1, true),
			]).map((r) => [r.id, r.parentId, r.depth]),
		).toEqual([
			['m', null, 0],
			['a', 'm', 1],
			['b', 'a', 2],
			['gone', null, 0],
		]);
	});

	it('lets a store manager add a machine inside a method at their store, never a method, Online or elsewhere', async () => {
		const scoped = { full: false, locationIds: ['loc_b'] };
		const { service, current } = setup();
		await service.add(add({}), 'adm_meera', NOW, scoped);
		expect(current().find((r) => r.name.en === 'Plutus 3')).toMatchObject({
			parentId: 'pm_card',
			usedAt: at('loc_b'),
		});
		await expect(service.add(add({ parentId: null, takenAt: TAKEN }), null, NOW, scoped)).rejects.toThrow(
			'payment_method_owner_only',
		);
		await expect(service.add(add({ usedAt: at('loc_g') }), null, NOW, scoped)).rejects.toThrow(
			'payment_method_not_your_store',
		);
		await expect(
			service.add(add({ usedAt: { online: true, locationIds: ['loc_b'] }, terminalId: null }), null, NOW, scoped),
		).rejects.toThrow('payment_method_not_your_store');
		// Inside a row shared with another store: not theirs to change.
		await expect(service.add(add({ parentId: 'pm_pine' }), null, NOW, scoped)).rejects.toThrow(
			'payment_method_not_your_store',
		);
		// Inside their own machine's row is theirs (refused only for what the rules refuse).
		await expect(service.add(add({ parentId: 'pm_p2' }), null, NOW, scoped)).resolves.toBeDefined();
		await expect(service.add(add({ usedAt: null }), null, NOW, scoped)).rejects.toThrow(
			'payment_method_place_needed',
		);
	});

	it('lets a store manager change only their stores’ rows, a row shown under a nearer one staying where it is', async () => {
		const scoped = { full: false, locationIds: ['loc_b'] };
		const { service, current } = setup();
		const edit = (id: string, over: Partial<PaymentMethodWrite>, version = 0) =>
			service.edit(id, { ...add(over), version }, null, NOW, scoped);
		await expect(
			edit('pm_card', { parentId: null, takenAt: TAKEN, name: { en: 'Card', bn: 'কার্ড' } }),
		).rejects.toThrow('payment_method_owner_only');
		await expect(edit('pm_p1', { parentId: 'pm_pine', usedAt: at('loc_b') })).rejects.toThrow(
			'payment_method_not_your_store',
		);
		// Shown under Card (its provider row is shared), saved back under Card: it stays inside Pine Labs.
		await edit('pm_p2', { parentId: 'pm_card', name: { en: 'Plutus 2 (counter)', bn: '' }, terminalId: '8813' }, 3);
		expect(current().find((r) => r.id === 'pm_p2')).toMatchObject({
			parentId: 'pm_pine',
			name: { en: 'Plutus 2 (counter)' },
		});
		// Moving it inside a row of another store is refused; an owner's save to another parent moves it.
		await expect(edit('pm_p2', { parentId: 'pm_p1', terminalId: '8813' }, 4)).rejects.toThrow(
			'payment_method_not_your_store',
		);
		await service.edit('pm_p2', { ...add({ parentId: 'pm_card', terminalId: '8813' }), version: 4 }, null, NOW);
		expect(current().find((r) => r.id === 'pm_p2')?.parentId).toBe('pm_card');
	});

	it('lets a store manager change the bank of, or remove, only a row at their own stores, and answers with their own view', async () => {
		const behala = { full: false, locationIds: ['loc_b'] };
		const { service, current, audit } = setup();
		await service.add(add({}), 'adm_meera', NOW, behala);
		const mine = current().find((r) => r.name.en === 'Plutus 3') as PaymentMethodNode;
		audit.append.mockClear();
		const before = JSON.stringify(current());
		const bank = (version: number) => ({ bankAccountId: 'bank_sbi', from: '2026-12-01', version });
		// The method itself; a row shared with another store; another store's machine; a row used online.
		for (const [id, why] of [
			['pm_card', 'payment_method_owner_only'],
			['pm_pine', 'payment_method_not_your_store'],
			['pm_p1', 'payment_method_not_your_store'],
			['pm_inv', 'payment_method_not_your_store'],
		] as const) {
			await expect(service.setBank(id, bank(0), 'adm_meera', NOW, behala)).rejects.toThrow(why);
			await expect(service.clearBank(id, 0, 'adm_meera', NOW, behala)).rejects.toThrow(why);
			await expect(service.remove(id, 'adm_meera', NOW, behala)).rejects.toThrow(why);
		}
		expect(JSON.stringify(current())).toBe(before);
		expect(audit.append).not.toHaveBeenCalled();
		// Their own machine: changed, and the answer holds the methods and their own rows only.
		const own = ['pm_card', 'pm_p2', mine.id, 'pm_upi'];
		const set = await service.setBank(mine.id, bank(0), 'adm_meera', NOW, behala);
		expect(set.scoped).toBe(true);
		expect(set.rows.map((r) => r.id)).toEqual(own);
		expect(set.rows.find((r) => r.id === mine.id)?.bank).toBeNull(); // from 1 December, not today
		expect((await service.clearBank(mine.id, 1, 'adm_meera', NOW, behala)).rows.map((r) => r.id)).toEqual(own);
		expect((await service.remove(mine.id, 'adm_meera', NOW, behala)).rows.map((r) => r.id)).toEqual([
			'pm_card',
			'pm_p2',
			'pm_upi',
		]);
	});
});

describe('defaults and moves (Q-d, Q-e)', () => {
	it('makes a machine its store’s default and clears the one there before', async () => {
		const { service, current } = setup();
		await service.add(add({ usedAt: at('loc_g'), isDefault: true }), null, NOW);
		const made = current().find((r) => r.name.en === 'Plutus 3');
		expect(made?.defaultAt).toEqual(['loc_g']);
		expect(current().find((r) => r.id === 'pm_p1')?.defaultAt).toEqual(['loc_gone']);
		// A method itself is never a store's default.
		await service.add(
			add({
				parentId: null,
				takenAt: TAKEN,
				name: { en: 'Meal card', bn: 'মিল কার্ড' },
				isDefault: true,
				usedAt: at('loc_b'),
				firstBank: hdfc[0] ?? null,
			}),
			null,
			NOW,
		);
		expect(current().find((r) => r.name.en === 'Meal card')?.defaultAt).toBeUndefined();
		// A method used everywhere names no place.
		await service.add(
			add({
				parentId: null,
				takenAt: TAKEN,
				name: { en: 'Cheque', bn: 'চেক' },
				kind: 'cash',
				usedAt: null,
				terminalId: null,
			}),
			null,
			NOW,
		);
		expect(current().find((r) => r.name.en === 'Cheque')?.usedAt).toBeNull();
	});

	it('moves a used machine from a day, keeping its old store for what came before; a day is needed', async () => {
		const { service, current } = setup();
		const edit = (over: Partial<PaymentMethodWrite> & { movesOn?: string }) =>
			service.edit(
				'pm_p2',
				{
					...add({ parentId: 'pm_pine', name: { en: 'Plutus 2', bn: '' }, terminalId: '8813', ...over }),
					version: 3,
					...(over.movesOn ? { movesOn: over.movesOn } : {}),
				},
				null,
				NOW,
			);
		await expect(edit({ usedAt: at('loc_g') })).rejects.toThrow('payment_method_move_day_needed');
		await edit({ usedAt: at('loc_g'), movesOn: '2026-12-15', isDefault: true });
		expect(current().find((r) => r.id === 'pm_p2')).toMatchObject({
			usedAt: at('loc_g'),
			placesBefore: [{ usedAt: at('loc_b'), until: '2026-12-15' }],
			defaultAt: ['loc_g'],
		});
		// Its payments of 29 November were taken at the old store, so it moves on the 30th at the earliest.
		const ruled = setup({ taken: '2026-11-29' });
		const move = (movesOn: string) =>
			ruled.service.edit(
				'pm_p2',
				{
					...add({
						parentId: 'pm_pine',
						name: { en: 'Plutus 2', bn: '' },
						terminalId: '8813',
						usedAt: at('loc_g'),
					}),
					version: 3,
					movesOn,
				},
				null,
				NOW,
			);
		await expect(move('2026-11-29')).rejects.toMatchObject(dayRefusal('date_before_event'));
		expect(ruled.repo.save).not.toHaveBeenCalled();
		await move('2026-11-30');
		expect(
			ruled
				.current()
				.find((r) => r.id === 'pm_p2')
				?.placesBefore?.at(-1)?.until,
		).toBe('2026-11-30');
		// Saving a method moves nothing and keeps no default.
		await service.edit(
			'pm_card',
			{
				...add({
					parentId: null,
					takenAt: TAKEN,
					name: { en: 'Card', bn: 'কার্ড' },
					usedAt: null,
					isDefault: true,
				}),
				version: 0,
			},
			null,
			NOW,
		);
		expect(current().find((r) => r.id === 'pm_card')?.defaultAt).toBeUndefined();
	});
});

describe('where a payment is taken (Q-b, K3)', () => {
	it('uses the store sent, the chip’s store when none is, and not at a store otherwise', async () => {
		const owner = setup();
		expect(await owner.service.placeOf('adm_1', 'loc_b')).toEqual({ locationId: 'loc_b', name: 'Behala store' });
		expect(await owner.service.placeOf('adm_1', undefined)).toEqual({ locationId: null, name: null });
		expect(await owner.service.placeOf('adm_1', null)).toEqual({ locationId: null, name: null });
		expect(await owner.service.placeOf(null, 'loc_g')).toEqual({ locationId: 'loc_g', name: 'Gariahat store' });
		const staff = setup({ scope: { all: false, ids: ['loc_b'], current: 'loc_b' } });
		expect(await staff.service.placeOf('adm_meera', undefined)).toEqual({
			locationId: 'loc_b',
			name: 'Behala store',
		});
		expect(await setup({ noScopes: true }).service.placeOf('adm_1', undefined)).toEqual({
			locationId: null,
			name: null,
		});
	});

	it('refuses a closed or unknown store, and one the person doesn’t work at', async () => {
		await expect(setup().service.placeOf('adm_1', 'loc_shut')).rejects.toThrow('payment_place_unknown');
		await expect(setup().service.placeOf('adm_1', 'loc_gone')).rejects.toThrow('payment_place_unknown');
		const staff = setup({ scope: { all: false, ids: ['loc_b'], current: 'loc_b' } });
		await expect(staff.service.placeOf('adm_meera', 'loc_g')).rejects.toThrow('payment_place_not_yours');
	});
});

describe('a provider’s fee invoices and charges (H9)', () => {
	it('keeps who invoices a provider and where its charges go, read from the nearest level that has them', async () => {
		const { service, current, audit } = setup();
		await service.setFees(
			'pm_p1',
			{ feeInvoicesFrom: 'sup_other', chargesLedgerId: 'led_rent', version: 0 },
			'adm_1',
			NOW,
		);
		expect(current().find((r) => r.id === 'pm_p1')).toMatchObject({
			feeInvoicesFrom: 'sup_other',
			chargesLedgerId: 'led_rent',
		});
		expect(audit.append).toHaveBeenCalledWith(
			expect.objectContaining({ action: 'paymentMethod.fees', entityId: 'pm_p1' }),
			STEP,
		);
		expect(await service.feesOf('pm_p1')).toEqual({ supplierId: 'sup_other', chargesLedgerId: 'led_rent' });
		expect(await service.feesOf('pm_p2')).toEqual({ supplierId: 'sup_pine', chargesLedgerId: 'led_mdr' });
		expect(await service.feesOf('pm_inv')).toEqual({ supplierId: null, chargesLedgerId: null });
		await expect(
			service.setFees('pm_p1', { feeInvoicesFrom: null, chargesLedgerId: null, version: 1 }, null, NOW, {
				full: false,
				locationIds: ['loc_g'],
			}),
		).rejects.toThrow('payment_method_owner_only');
	});

	it('takes only an expense ledger a bill could book to, and an active supplier (audit 2, A-52)', async () => {
		const { service } = setup();
		const fees = (chargesLedgerId: string | null, feeInvoicesFrom: string | null = null) =>
			service.setFees('pm_p1', { feeInvoicesFrom, chargesLedgerId, version: 0 }, 'adm_1', NOW);
		for (const ledger of ['led_bank', 'led_old', 'led_control', 'led_share', 'led_nope'])
			await expect(fees(ledger)).rejects.toThrow('payment_method_charges_ledger_not_expense');
		for (const supplier of ['sup_closed', 'sup_nope'])
			await expect(fees(null, supplier)).rejects.toThrow('payment_method_fee_supplier_unknown');
		await expect(fees(null, null)).resolves.toBeDefined();
		const unchecked = setup({ noSuppliers: true });
		await expect(
			unchecked.service.setFees(
				'pm_p1',
				{ feeInvoicesFrom: 'sup_any', chargesLedgerId: null, version: 0 },
				null,
				NOW,
			),
		).resolves.toBeDefined();
	});
});

describe('the lists on a day, at open stores', () => {
	it('marks the store’s default and leaves out what is at a closed store', async () => {
		const { service } = setup();
		const { methods } = await service.choices({ screen: 'counter', locationId: 'loc_g' }, NOW);
		expect(methods.find((m) => m.id === 'pm_card')?.instruments).toEqual([
			expect.objectContaining({ id: 'pm_p1', isDefault: true }),
		]);
	});
});
