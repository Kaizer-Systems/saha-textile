import { type AdminUserLocations, Location, type LocationUpdate, type LocationWrite } from '@saha-textile/contracts';
import type {
	CompanyRepository,
	LocationRepository,
	LocationUse,
	ShopDetailsRepository,
} from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { LocationsService } from '../src/locations/locations.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('location_problem_');

/**
 * Brief 26 B7, B8: a location that needs a bank account, a location switched off only once nothing is open or held
 * there, and a named shift kept while people still work it.
 */

class MemoryLocations implements LocationRepository {
	rows = new Map<string, Location>();
	async list() {
		return [...this.rows.values()];
	}
	async get(id: string) {
		return this.rows.get(id) ?? null;
	}
	async save(l: Location) {
		this.rows.set(l.id, l);
	}
	async adminUserLocations(_userId?: string) {
		return null;
	}
	async saveAdminUserLocations(_v: AdminUserLocations) {}
	async allAdminUserLocations() {
		return [];
	}
	async saveAdminUserPlaces(userId: string, places: Partial<AdminUserLocations>, options: { resetChip: boolean }) {
		const current = (await this.adminUserLocations(userId)) ?? ({ userId } as AdminUserLocations);
		await this.saveAdminUserLocations({
			...current,
			...places,
			...(options.resetChip ? { currentLocationId: null } : {}),
		} as AdminUserLocations);
	}
	async setChip(userId: string, currentLocationId: string | null) {
		const current = (await this.adminUserLocations(userId)) ?? ({ userId } as AdminUserLocations);
		await this.saveAdminUserLocations({ ...current, currentLocationId } as AdminUserLocations);
	}
}

const company = {
	findRegistrationByGstin: async () => null,
	getRegistration: async () => null,
} as unknown as CompanyRepository;
const shop = { get: async () => null, save: async () => undefined } as unknown as ShopDetailsRepository;
// The Administrator, as the session guard marks them.
const admin = {
	userId: 'usr_owner',
	sessionId: 's',
	audience: 'admin',
	role: 'admin',
	administrator: true,
	permissions: ['stock.cost'],
} as never;
const roles = { findByKey: async (key: string) => (key === 'administrator' ? { id: 'role_admin' } : null) } as never;
const assignments = {
	findActive: async (userId: string, roleId: string) =>
		userId === 'usr_owner' && roleId === 'role_admin' ? { userId, roleId } : null,
} as never;

const at = '2026-11-01T05:00:00.000Z';
const write = (patch: Partial<LocationWrite> = {}): LocationWrite => ({
	name: 'Gariahat shop',
	shortCode: 'GRH',
	warehouse: true,
	store: true,
	office: false,
	courierPickup: false,
	shipsOnline: false,
	showOnStoresPage: false,
	storeLocationId: null,
	address: 'Gariahat Road',
	pin: '700029',
	city: 'Kolkata',
	stateCode: '19',
	phone: '',
	openingHours: '',
	shopsEstablishmentNo: '',
	gstRegistrationId: null,
	invoiceIdentity: 'company',
	counterCashBox: false,
	pettyCashFloatINR: 0,
	active: true,
	expectedUpdatedAt: null,
	...patch,
});
/** A change over the copy the form was filled from. */
const over = (patch: Partial<LocationWrite> = {}, copy: string = at): LocationUpdate => ({
	...write(patch),
	expectedUpdatedAt: copy,
});
const place = (id: string, shortCode: string, patch: Partial<LocationWrite> = {}): Location => {
	const { expectedUpdatedAt: _e, ...rest } = write({ shortCode, ...patch });
	return Location.parse({ ...rest, id, createdAt: at, updatedAt: at });
};

const idle: LocationUse = { openSheets: 0, stockUnits: 0, staff: 0, openTransfers: 0, openOrders: 0 };

interface Options {
	use?: LocationUse | null;
	banks?: unknown[] | null;
	boxes?: unknown[] | null;
	people?: unknown[] | null;
}
const build = (options: Options = {}) => {
	const repo = new MemoryLocations();
	const usage = vi.fn(async () => options.use ?? idle);
	// K1's stock value: the default location also counts stock placed before locations (F4).
	const stockValuePaise = vi.fn(async (_id: string, unplaced: boolean) => (unplaced ? 900 : 100));
	const service = new LocationsService(
		repo,
		shop,
		company,
		roles,
		assignments,
		options.use === null ? null : ({ usage, stockValuePaise } as never),
		options.banks === null ? null : ({ list: async () => options.banks ?? [] } as never),
		options.boxes === null ? null : ({ boxes: async () => options.boxes ?? [] } as never),
		options.people === null ? null : ({ list: async () => options.people ?? [] } as never),
	);
	return { service, repo, usage, stockValuePaise };
};

describe('locations that need a bank account (B7)', () => {
	it('marks an active store or a place with an active cash box and no active bank account linked', async () => {
		const h = build({
			banks: [
				{ active: true, locationIds: ['loc_linked'] },
				{ active: false, locationIds: ['loc_store'] },
			],
			boxes: [
				{ active: true, locationId: 'loc_cash' },
				{ active: false, locationId: 'loc_store_off_box' },
			],
		});
		h.repo.rows.set('loc_store', place('loc_store', 'STR'));
		h.repo.rows.set('loc_linked', place('loc_linked', 'LNK'));
		h.repo.rows.set('loc_cash', place('loc_cash', 'CSH', { store: false }));
		h.repo.rows.set('loc_store_off_box', place('loc_store_off_box', 'WHS', { store: false }));
		h.repo.rows.set('loc_closed', place('loc_closed', 'CLS', { active: false }));
		const rows = await h.service.list(admin);
		expect(Object.fromEntries(rows.map((r) => [r.id, r.needsBank]))).toEqual({
			loc_store: true,
			loc_linked: false,
			loc_cash: true,
			loc_store_off_box: false,
			loc_closed: false,
		});
		// K1 (browser check, 2 Dec): each active warehouse's stock value, the first one the default for online orders;
		// a switched-off location shows none.
		expect(rows.map((r) => [r.id, r.stockValuePaise, r.isDefault])).toEqual([
			['loc_store', 900, true],
			['loc_linked', 100, false],
			['loc_cash', 100, false],
			['loc_store_off_box', 100, false],
			['loc_closed', null, false],
		]);
	});

	it('shows no stock value without the stock reads, and none for an office', async () => {
		const h = build({ use: null });
		h.repo.rows.set('loc_store', place('loc_store', 'STR'));
		h.repo.rows.set('loc_office', place('loc_office', 'OFC', { store: false, warehouse: false, office: true }));
		expect((await h.service.list(admin)).map((r) => r.stockValuePaise)).toEqual([null, null]);
		const withReads = build({});
		withReads.repo.rows.set(
			'loc_office',
			place('loc_office', 'OFC', { store: false, warehouse: false, office: true }),
		);
		expect((await withReads.service.list(admin)).map((r) => r.stockValuePaise)).toEqual([null]);
		expect(withReads.stockValuePaise).not.toHaveBeenCalled();
	});

	it('marks only stores when the books keep no bank accounts or cash boxes', async () => {
		const h = build({ banks: null, boxes: null });
		h.repo.rows.set('loc_store', place('loc_store', 'STR'));
		h.repo.rows.set('loc_whs', place('loc_whs', 'WHS', { store: false }));
		expect((await h.service.needingBank([...h.repo.rows.values()])).has('loc_store')).toBe(true);
		expect((await h.service.list(admin)).map((r) => [r.id, r.needsBank])).toEqual([
			['loc_store', true],
			['loc_whs', false],
		]);
	});
});

describe('switching a location off (B8)', () => {
	const busy: LocationUse = { openSheets: 1, stockUnits: 8, staff: 4, openTransfers: 0, openOrders: 3 };
	const refusal = {
		status: 400,
		response: {
			issues: [{ code: 'in_use', params: { open_cash_sheet: 1, stock_held: 8, staff_there: 4, open_orders: 3 } }],
		},
	};

	it('refuses while anything is open or held there, naming each with its count, by the switch or the form', async () => {
		const h = build({ use: busy });
		h.repo.rows.set('loc_1', place('loc_1', 'GRH'));
		await expect(h.service.setActive('loc_1', false, 'usr_owner')).rejects.toMatchObject(refusal);
		await expect(h.service.update('loc_1', over({ active: false }), 'usr_owner')).rejects.toMatchObject(refusal);
		expect(h.usage).toHaveBeenCalledWith('loc_1', expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
		expect(h.repo.rows.get('loc_1')?.active).toBe(true);
	});

	it('switches off once nothing is there, and on, or saves an active one, without asking', async () => {
		const h = build();
		h.repo.rows.set('loc_1', place('loc_1', 'GRH'));
		expect((await h.service.setActive('loc_1', false, 'usr_owner')).active).toBe(false);
		expect(h.usage).toHaveBeenCalledTimes(1);
		const back = await h.service.setActive('loc_1', true, 'usr_owner');
		expect(back.active).toBe(true);
		const renamed = over({ name: 'Gariahat main' }, back.updatedAt);
		expect((await h.service.update('loc_1', renamed, 'usr_owner')).name).toBe('Gariahat main');
		expect(h.usage).toHaveBeenCalledTimes(1);
	});

	it('switches off without asking when nothing reports what is open', async () => {
		const h = build({ use: null });
		h.repo.rows.set('loc_1', place('loc_1', 'GRH'));
		expect((await h.service.setActive('loc_1', false, 'usr_owner')).active).toBe(false);
	});
});

describe('removing a named shift (B8)', () => {
	const morning = { key: 'AM', name: 'Morning', start: '08:00', end: '16:00', fullDayHours: 8, graceMinutes: 0 };
	const evening = { key: 'PM', name: 'Evening', start: '14:00', end: '22:00', fullDayHours: 8, graceMinutes: 0 };
	const person = (name: string, over: Record<string, unknown>) => ({
		name,
		locationId: 'loc_1',
		leftOn: null,
		shiftKey: null,
		...over,
	});

	it('refuses to remove a shift people at the location still work, naming them', async () => {
		const h = build({
			people: [
				person('Priya', { shiftKey: 'PM' }),
				person('Rahul', { shiftKey: 'PM', leftOn: '2999-01-01' }),
				person('Gone', { shiftKey: 'PM', leftOn: '2000-01-01' }),
				person('Elsewhere', { shiftKey: 'PM', locationId: 'loc_2' }),
				person('Morning person', { shiftKey: 'AM' }),
			],
		});
		h.repo.rows.set('loc_1', place('loc_1', 'GRH', { shifts: [morning, evening] }));
		await expect(h.service.update('loc_1', over({ shifts: [morning] }), 'usr_owner')).rejects.toMatchObject({
			status: 400,
			response: { issues: [{ code: 'shift_in_use', params: { shift: 'Evening', people: 'Priya, Rahul' } }] },
		});
	});

	it('removes a shift nobody still there works, and keeps the rest', async () => {
		const h = build({ people: [person('Gone', { shiftKey: 'PM', leftOn: '2000-01-01' }), person('Priya', {})] });
		h.repo.rows.set('loc_1', place('loc_1', 'GRH', { shifts: [morning, evening] }));
		expect((await h.service.update('loc_1', over({ shifts: [morning] }), 'usr_owner')).shifts).toEqual([morning]);
		h.repo.rows.set('loc_2', place('loc_2', 'SLG'));
		expect((await h.service.update('loc_2', over({ shortCode: 'SLG' }), 'usr_owner')).shifts).toBeUndefined();
	});

	it('removes a shift without asking when the books keep no employees', async () => {
		const h = build({ people: null });
		h.repo.rows.set('loc_1', place('loc_1', 'GRH', { shifts: [morning, evening] }));
		expect((await h.service.update('loc_1', over({ shifts: [] }), 'usr_owner')).shifts).toEqual([]);
	});
});

describe('a location that is renamed', () => {
	const renamed = async (given: { cash?: object; books?: object; steps?: object }) => {
		const repo = new MemoryLocations();
		repo.rows.set('loc_1', place('loc_1', 'GRH'));
		const none = null as never;
		const service = new LocationsService(
			repo,
			shop,
			company,
			roles,
			assignments,
			null,
			null,
			(given.cash ?? null) as never,
			...([none, none, none, none, none, none] as const),
			given.steps as never,
			null,
			(given.books ?? null) as never,
		);
		await service.update('loc_1', over({ name: 'Gariahat Market' }), 'usr_owner');
		return repo.rows.get('loc_1')?.name;
	};
	const stores = () => {
		const box = (id: string, locationId: string) => ({
			id,
			name: 'Till',
			ledgerId: `led_${id}`,
			locationId,
			active: true,
		});
		const ledger = (id: string, name: string, active: boolean) => ({ id, name, active, updatedAt: at });
		const ledgers = [ledger('led_a', 'Till · Gariahat shop', false), ledger('led_b', 'Till · Barasat', true)];
		return {
			cash: {
				takeTurns: vi.fn(async () => undefined),
				boxes: vi.fn(async () => [box('a', 'loc_1'), box('b', 'loc_2')]),
			},
			books: {
				ledgersOf: vi.fn(async (ids: readonly string[]) => ledgers.filter(({ id }) => ids.includes(id))),
				changeLedger: vi.fn(async (..._given: unknown[]) => undefined),
			},
		};
	};

	it('renames the ledgers of its own boxes in its step, leaves their switch, and writes a line for each', async () => {
		const { cash, books } = stores();
		const lines: unknown[] = [];
		const steps = {
			step: async (line: object, work: (context: object) => Promise<{ result: unknown }>) => {
				const { result, ...said } = await work({ step: 1 });
				lines.push({ ...line, ...said });
				return result;
			},
		};
		expect(await renamed({ cash, books, steps })).toBe('Gariahat Market');
		expect(cash.takeTurns).toHaveBeenCalledWith(['place-name:loc_1'], null, { step: 1 });
		expect(books.changeLedger.mock.calls).toEqual([
			[
				expect.objectContaining({
					id: 'led_a',
					name: 'Till · Gariahat Market',
					active: false,
					updatedBy: 'usr_owner',
				}),
				at,
				{ step: 1 },
			],
		]);
		expect(lines).toMatchObject([
			{
				action: 'accounts.ledger.update',
				entityId: 'led_a',
				diffs: [{ field: 'name', before: 'Till · Gariahat shop', after: 'Till · Gariahat Market' }],
			},
			{ action: 'settings.location.update', entityId: 'loc_1' },
		]);
	});

	it('has no books to follow it in a service made by hand without them', async () => {
		const { cash, books } = stores();
		for (const given of [{}, { cash }, { cash, books }]) expect(await renamed(given)).toBe('Gariahat Market');
		expect([cash.takeTurns, books.changeLedger].map((call) => call.mock.calls.length)).toEqual([0, 0]);
	});
});
