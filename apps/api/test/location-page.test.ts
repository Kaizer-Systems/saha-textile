import { NotFoundException } from '@nestjs/common';
import type { AdminUserLocations, Location } from '@saha-textile/contracts';
import type { CompanyRepository, LocationRepository, ShopDetailsRepository } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { LocationsController } from '../src/locations/locations.controller';
import { LocationsService } from '../src/locations/locations.service';

/** A location's page (accounts brief K3, D20 "Books per location"). */

const place = (id: string, patch: Partial<Location> = {}): Location =>
	({
		id,
		name: id === 'loc_grh' ? 'Gariahat store' : 'Barasat warehouse',
		shortCode: id === 'loc_grh' ? 'GRH' : 'BAR',
		warehouse: true,
		store: id === 'loc_grh',
		office: false,
		active: true,
		gstRegistrationId: id === 'loc_grh' ? 'reg_wb' : null,
		// Barasat ships online, so it is the default stock location (F4).
		shipsOnline: id === 'loc_bar',
		createdAt: `2026-11-0${id.length % 9}T00:00:00.000Z`,
		...patch,
	}) as Location;

class MemoryLocations implements Pick<
	LocationRepository,
	'list' | 'get' | 'adminUserLocations' | 'allAdminUserLocations'
> {
	rows = [
		place('loc_grh'),
		place('loc_bar'),
		place('loc_old', { active: false, name: 'Old shop', shortCode: 'OLD' }),
	];
	users: AdminUserLocations[] = [
		{ userId: 'usr_meera', worksAt: ['loc_grh'] } as AdminUserLocations,
		{ userId: 'usr_priya', worksAt: ['loc_grh', 'loc_bar'] } as AdminUserLocations,
		{ userId: 'usr_gone', worksAt: ['loc_grh'] } as AdminUserLocations,
		{ userId: 'usr_anon', worksAt: ['loc_grh'] } as AdminUserLocations,
		{ userId: 'usr_mail', worksAt: ['loc_grh'] } as AdminUserLocations,
		{ userId: 'usr_staff', worksAt: ['loc_bar'] } as AdminUserLocations,
		{ userId: 'usr_look', worksAt: ['loc_bar'], looksAt: ['loc_grh'] } as AdminUserLocations,
	];
	async list() {
		return this.rows;
	}
	async get(id: string) {
		return this.rows.find((r) => r.id === id) ?? null;
	}
	async adminUserLocations(id: string) {
		return this.users.find((u) => u.userId === id) ?? null;
	}
	async allAdminUserLocations() {
		return this.users;
	}
}

const shop = { get: async () => null, save: async () => undefined } as unknown as ShopDetailsRepository;
const company = {
	getRegistration: async (id: string) => (id === 'reg_wb' ? { id, gstin: '19ABCDE1234F1Z5' } : null),
} as unknown as CompanyRepository;
const roles = {
	findByKey: async (key: string) => (key === 'administrator' ? { id: 'role_admin' } : null),
	listAll: async () => [
		{ id: 'role_admin', label: 'Administrator' },
		{ id: 'role_manager', label: 'Location manager' },
		{ id: 'role_cashier', label: 'Cashier' },
	],
} as never;
const held: Record<string, string[]> = {
	usr_owner: ['role_admin'],
	usr_meera: ['role_manager', 'role_retired'],
	usr_priya: ['role_cashier'],
};
const assignments = {
	findActive: async (userId: string, roleId: string) =>
		(held[userId] ?? []).includes(roleId) ? { userId, roleId } : null,
	listActiveForUser: async (userId: string) => (held[userId] ?? []).map((roleId) => ({ userId, roleId })),
} as never;
const users = {
	findById: async (id: string) =>
		({
			usr_meera: { displayName: 'Meera Sharma', email: 'meera@example.test', username: 'meera' },
			usr_priya: { displayName: '', username: 'priya', email: null },
			usr_anon: { username: null, email: null },
			usr_mail: { username: null, email: 'staff@example.test' },
		})[id] ?? null,
} as never;
const use = {
	usage: async () => ({ openSheets: 1, stockUnits: 412, staff: 4, openTransfers: 1, openOrders: 3 }),
	stockValuePaise: async (_id: string, unplaced: boolean) => (unplaced ? 70_000_000 : 62_500_000),
	cashToday: async () => ({ state: 'open', openedAt: '2026-11-30T04:32:00.000Z' }),
	openOrders: async () => [
		{
			id: 'ord_1',
			orderNumber: 'ST-2611-1',
			placedAt: '2026-11-29T06:00:00.000Z',
			buyerName: 'Roy Boutique',
			status: 'placed',
			totalINR: 12_480,
		},
	],
	transfers: async () => [
		{
			id: 'tr_1',
			number: 'TR/26-27/000004',
			fromLocationId: 'loc_bar',
			toLocationId: 'loc_gone',
			status: 'in_transit',
			pieces: 6,
			createdAt: '2026-11-28T05:00:00.000Z',
		},
		{
			id: 'tr_2',
			number: null,
			fromLocationId: 'loc_gone',
			toLocationId: 'loc_grh',
			status: 'received',
			pieces: 1,
			createdAt: '2026-11-20T05:00:00.000Z',
		},
	],
	stockLines: async (_id: string, filter: { variantIds?: readonly string[]; orUnplaced: boolean }) => ({
		lines: [
			{ variantId: 'v_ban', onHand: 4, held: 1, reserved: 0, valuePaise: 1_248_000 },
			{ variantId: 'v_bal', onHand: 2, held: 0, reserved: 1, valuePaise: 1_240_000 },
			{ variantId: 'v_gone', onHand: 1, held: 0, reserved: 0, valuePaise: 0 },
			{ variantId: 'v_plain', onHand: 1, held: 0, reserved: 0, valuePaise: 50_000 },
		].filter((l) => !filter.variantIds || filter.variantIds.includes(l.variantId)),
		total: (filter.variantIds ? filter.variantIds.length : 4) + (filter.orUnplaced ? 100 : 0),
	}),
};
const items = {
	search: async () => [{ variantId: 'v_ban' }],
	items: async () =>
		new Map([
			['v_ban', { sku: 'BAN-3', title: { en: 'Banarasi Silk Saree' }, optionsLabel: 'Royal Blue' }],
			['v_bal', { sku: 'BAL-MRN', title: { bn: 'বালুচরী শাড়ি' }, optionsLabel: '' }],
			['v_plain', { sku: 'PTC-CRM-M', title: {}, optionsLabel: 'M' }],
		]),
} as never;

// The Administrator, as the session guard marks them; staff hold only what their role gives them.
const owner = {
	userId: 'usr_owner',
	administrator: true,
	permissions: ['setting.index', 'location.edit', 'stock.cost'],
} as never;
const staff = { userId: 'usr_staff', administrator: false, permissions: ['setting.index'] } as never;
const service = (withUse = true, withItems = true) =>
	new LocationsService(
		new MemoryLocations() as unknown as LocationRepository,
		shop,
		company,
		roles,
		assignments,
		withUse ? (use as never) : null,
		null,
		null,
		null,
		users,
		withItems ? items : null,
	);

describe('a location’s page (K3)', () => {
	it('shows its four figures, its people by name and role, its open orders and transfers', async () => {
		const page = await service().page('loc_grh', owner, new Date('2026-11-30T06:00:00.000Z'));
		expect(page).toMatchObject({
			location: { id: 'loc_grh', name: 'Gariahat store' },
			gstin: '19ABCDE1234F1Z5',
			stockValuePaise: 62_500_000,
			pieces: 412,
			openOrders: 3,
			cashToday: { state: 'open', openedAt: '2026-11-30T04:32:00.000Z' },
			mayEdit: true,
		});
		// Named as the users list names them: display name, else username, else email, else the id; an unknown
		// role is left out, and someone no longer an admin user is not listed.
		expect(page.people).toEqual([
			{ userId: 'usr_meera', name: 'Meera Sharma', email: 'meera@example.test', roles: ['Location manager'] },
			{ userId: 'usr_priya', name: 'priya', email: null, roles: ['Cashier'] },
			{ userId: 'usr_mail', name: 'staff@example.test', email: 'staff@example.test', roles: [] },
			{ userId: 'usr_anon', name: 'usr_anon', email: null, roles: [] },
		]);
		expect(page.orders.map((o) => o.orderNumber)).toEqual(['ST-2611-1']);
		// A location since removed from the list is named by its id.
		expect(page.transfers[0]).toMatchObject({ fromName: 'Barasat warehouse', toName: 'loc_gone', pieces: 6 });
		expect(page.transfers[1]).toMatchObject({ fromName: 'loc_gone', toName: 'Gariahat store', number: null });
	});

	it('shows a switched-off location with no GSTIN, and nothing counted when its counts can’t be read', async () => {
		const page = await service(false).page('loc_old', undefined);
		expect(page).toMatchObject({
			gstin: null,
			pieces: 0,
			openOrders: 0,
			cashToday: { state: 'none', openedAt: null },
			orders: [],
			transfers: [],
			mayEdit: false,
		});
		// A reader without See stock cost is sent no value at all.
		expect(page).not.toHaveProperty('stockValuePaise');
		expect((await service(false).page('loc_old', owner)).stockValuePaise).toBe(0);
	});

	it('counts the stock placed before locations at the default stock location only (F4)', async () => {
		expect((await service().page('loc_bar', owner)).stockValuePaise).toBe(70_000_000);
		const query = { search: '', page: 1, pageSize: 25 };
		expect((await service().stockHere('loc_bar', query, owner)).total).toBe(104);
	});

	it('shows staff only where they work, an inactive one too, and nothing unknown', async () => {
		expect((await service().page('loc_bar', staff)).mayEdit).toBe(false);
		expect((await service().page('loc_old', staff)).location.active).toBe(false);
		await expect(service().page('loc_grh', staff)).rejects.toBeInstanceOf(NotFoundException);
		await expect(service().page('loc_none', owner)).rejects.toBeInstanceOf(NotFoundException);
	});

	it('opens for someone who may only look there, without what its stock cost', async () => {
		const looking = {
			userId: 'usr_look',
			administrator: false,
			permissions: ['setting.index', 'stock.cost'],
		} as never;
		const seen = await service().page('loc_grh', looking);
		expect([seen.location.id, seen.pieces, seen.stockValuePaise]).toEqual(['loc_grh', 412, null]);
		expect((await service().page('loc_bar', looking)).stockValuePaise).toBe(70_000_000);
	});
});

describe('the stock at a location (K3 Stock tab)', () => {
	it('lists each item held there with what is held, free to sell and its cost, named as the stock list names it', async () => {
		const here = await service().stockHere('loc_grh', { search: '', page: 1, pageSize: 25 }, owner);
		expect(here).toEqual({
			items: [
				{
					variantId: 'v_ban',
					sku: 'BAN-3',
					title: 'Banarasi Silk Saree · Royal Blue',
					onHand: 4,
					held: 1,
					free: 3,
					valuePaise: 1_248_000,
				},
				{
					variantId: 'v_bal',
					sku: 'BAL-MRN',
					title: 'বালুচরী শাড়ি',
					onHand: 2,
					held: 1,
					free: 1,
					valuePaise: 1_240_000,
				},
				{ variantId: 'v_gone', sku: '', title: 'v_gone', onHand: 1, held: 0, free: 1, valuePaise: 0 },
				// An item with no title in any language is named by its SKU.
				{
					variantId: 'v_plain',
					sku: 'PTC-CRM-M',
					title: 'PTC-CRM-M · M',
					onHand: 1,
					held: 0,
					free: 1,
					valuePaise: 50_000,
				},
			],
			total: 4,
		});
	});

	it('narrows to a search’s matches, and is empty without the stock reads', async () => {
		const found = await service().stockHere('loc_grh', { search: 'banarasi', page: 1, pageSize: 25 }, owner);
		expect([found.total, found.items.map((i) => i.variantId)]).toEqual([1, ['v_ban']]);
		const query = { search: '', page: 1, pageSize: 25 };
		expect(await service(false).stockHere('loc_grh', query, owner)).toEqual({ items: [], total: 0 });
		expect(await service(true, false).stockHere('loc_grh', query, owner)).toEqual({ items: [], total: 0 });
		await expect(service().stockHere('loc_grh', query, staff)).rejects.toBeInstanceOf(NotFoundException);
	});
});

describe('the location page routes (K3)', () => {
	it('answers the page and the stock tab for the person asking', async () => {
		const routes = new LocationsController(service(), {} as never);
		expect((await routes.page('loc_grh', owner)).pieces).toBe(412);
		expect((await routes.stock('loc_grh', { search: '', page: 1, pageSize: 25 }, owner)).total).toBe(4);
	});
});
