import { NotFoundException } from '@nestjs/common';
import { type AdminUserLocations, Location, type LocationUpdate, type LocationWrite } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { LocationsController } from '../src/locations/locations.controller';
import { LocationsService } from '../src/locations/locations.service';

/**
 * A location someone can only look at (Users and Roles round 3): it opens, without what its stock cost. Beside it: a
 * warehouse that still holds stock, where a person works, and a website recount that fails with something other than
 * an error.
 */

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
/** Works at Barasat and can only look at Gariahat; Howrah is not theirs at all. */
const BINA = { userId: 'usr_bina', worksAt: ['loc_bar'], looksAt: ['loc_grh'] } as unknown as AdminUserLocations;
const bina = { userId: 'usr_bina', administrator: false, permissions: ['setting.index', 'stock.cost'] } as never;
const clerk = { userId: 'usr_bina', administrator: false, permissions: ['setting.index'] } as never;

function build(stockSplit: object | null = null) {
	const rows = new Map(
		[place('loc_bar', 'BAR'), place('loc_grh', 'GRH'), place('loc_hwh', 'HWH')].map((row) => [row.id, row]),
	);
	const repo = {
		list: async () => [...rows.values()],
		get: async (id: string) => rows.get(id) ?? null,
		save: vi.fn(async (row: Location) => void rows.set(row.id, row)),
		adminUserLocations: async (id: string) => (id === BINA.userId ? BINA : null),
		allAdminUserLocations: async () => [BINA],
		setChip: vi.fn(async () => undefined),
	};
	const use = {
		usage: vi.fn(async () => ({ openSheets: 0, stockUnits: 7, staff: 0, openTransfers: 0, openOrders: 0 })),
		stockValuePaise: vi.fn(async () => 5_000_00),
		cashToday: async () => ({ state: 'none', openedAt: null }),
		openOrders: async () => [],
		transfers: async () => [],
		stockLines: async () => ({
			lines: [{ variantId: 'v_1', onHand: 3, held: 1, reserved: 1, valuePaise: 900_00 }],
			total: 1,
		}),
	};
	const none = null as never;
	const service = new LocationsService(
		repo as never,
		{ get: async () => null } as never,
		{ getRegistration: async () => null } as never,
		{ findByKey: async () => null, listAll: async () => [] } as never,
		{ findActive: async () => null, listActiveForUser: async () => [] } as never,
		use as never,
		none,
		none,
		none,
		none,
		{
			items: async () => new Map([['v_1', { sku: 'BAN-1', title: { en: 'Banarasi' }, optionsLabel: '' }]]),
		} as never,
		stockSplit as never,
	);
	return { service, repo, use, rows };
}
const TAB = { search: '', page: 1, pageSize: 25 };

describe('a location the reader can only look at', () => {
	it('opens with its pieces but not what they cost, which follows where the reader works', async () => {
		const { service, use } = build();
		expect(await service.page('loc_grh', bina)).toMatchObject({
			location: { id: 'loc_grh' },
			pieces: 7,
			stockValuePaise: null,
		});
		expect(use.stockValuePaise).not.toHaveBeenCalled();
		expect((await service.page('loc_bar', bina)).stockValuePaise).toBe(5_000_00);
	});

	it('lists its stock without a value, and without the column for a reader who may see no cost', async () => {
		const { service } = build();
		const line = { variantId: 'v_1', sku: 'BAN-1', title: 'Banarasi', onHand: 3, held: 2, free: 1 };
		expect((await service.stockHere('loc_grh', TAB, bina)).items).toEqual([{ ...line, valuePaise: null }]);
		expect((await service.stockHere('loc_bar', TAB, bina)).items).toEqual([{ ...line, valuePaise: 900_00 }]);
		expect((await service.stockHere('loc_grh', TAB, clerk)).items).toEqual([line]);
	});

	it('one with no access does not exist for them, also when nobody is signed in', async () => {
		const { service } = build();
		await expect(service.page('loc_hwh', bina)).rejects.toBeInstanceOf(NotFoundException);
		await expect(service.page('loc_grh', undefined)).rejects.toBeInstanceOf(NotFoundException);
	});

	it('may be picked in the header, and one with no access may not', async () => {
		const { service, repo } = build();
		await service.setChip(bina, 'loc_grh');
		expect(repo.setChip).toHaveBeenCalledWith('usr_bina', 'loc_grh');
		await expect(service.setChip(bina, 'loc_hwh')).rejects.toMatchObject({
			response: { issues: [{ code: 'location_switch_refused' }] },
		});
		expect(repo.setChip).toHaveBeenCalledOnce();
	});
});

describe('where a person works', () => {
	it('is their own record, and nowhere for someone never set', async () => {
		const { service } = build();
		expect(await service.adminUserLocations('usr_bina')).toBe(BINA);
		expect(await service.adminUserLocations('usr_new')).toMatchObject({ userId: 'usr_new', worksAt: [] });
	});

	it('is saved with the request it came by, for the audit row', async () => {
		const save = vi.fn(async () => BINA);
		const routes = new LocationsController({} as never, { save } as never);
		const body = { worksAt: ['loc_bar'] } as never;
		await routes.saveAdminUserLocations(
			'usr_bina',
			body,
			{ userId: 'usr_owner' } as never,
			{ id: 'req_7' } as never,
		);
		expect(save).toHaveBeenCalledWith('usr_owner', 'usr_bina', body, 'req_7');
	});
});

describe('changing a location that holds stock', () => {
	it('does not stop being a warehouse while pieces are there', async () => {
		const { service, repo, use } = build();
		const office = over({ warehouse: false, store: false, office: true });
		await expect(service.update('loc_grh', office, 'usr_owner')).rejects.toMatchObject({
			status: 400,
			response: { issues: [{ code: 'used_cannot_stop_holding_stock' }] },
		});
		expect(use.usage).toHaveBeenCalledWith('loc_grh', expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
		expect(repo.save).not.toHaveBeenCalled();
		use.usage.mockResolvedValue({ openSheets: 0, stockUnits: 0, staff: 0, openTransfers: 0, openOrders: 0 });
		expect((await service.update('loc_grh', office, 'usr_owner')).warehouse).toBe(false);
	});

	it('is saved though the website’s recount fails with a bare text: the worker counts it again', async () => {
		const recountOffWebsite = vi.fn(async () => {
			throw 'connection reset';
		});
		const { service, rows } = build({ recountOffWebsite });
		const warn = vi.spyOn((service as unknown as { logger: { warn(text: string): void } }).logger, 'warn');
		warn.mockImplementation(() => undefined);
		await service.update('loc_grh', over({ shipsOnline: true, courierPickup: true }), 'usr_owner');
		expect(rows.get('loc_grh')?.shipsOnline).toBe(true);
		expect(recountOffWebsite).toHaveBeenCalledOnce();
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('waits for the worker: connection reset'));
	});
});
