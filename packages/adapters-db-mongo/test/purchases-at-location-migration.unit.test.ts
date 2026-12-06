import { beforeEach, describe, expect, it, vi } from 'vitest';

import { placePurchasesAtDefaultLocation } from '../src/migrations/purchases-at-location';

/** Migration 0022 with its models and the locations as in-memory stand-ins: no database. */
const { world, exec, model } = vi.hoisted(() => {
	const world = {
		locations: [] as Array<Record<string, unknown>>,
		settings: null as Record<string, unknown> | null,
		updates: [] as Array<[string, unknown, unknown]>,
		modified: 0,
	};
	const exec = <T>(value: () => T) => ({ exec: async () => value() });
	const model = (name: string) => ({
		updateMany: (filter: unknown, update: unknown) =>
			exec(() => {
				world.updates.push([name, filter, update]);
				return { modifiedCount: world.modified };
			}),
	});
	return { world, exec, model };
});

vi.mock('../src/models/index', () => ({
	PurchaseOrderModel: model('orders'),
	PurchaseInvoiceModel: model('entries'),
	PurchaseReturnModel: model('returns'),
	InventorySettingsModel: {
		findById: () => ({ lean: () => exec(() => world.settings) }),
		updateOne: (filter: unknown, update: unknown) =>
			exec(() => void world.updates.push(['settings', filter, update])),
	},
}));
vi.mock('../src/repositories/location.repository', () => ({
	MongoLocationRepository: class {
		list = async () => world.locations;
	},
}));

const warehouse = (id: string, name: string, over: Record<string, unknown> = {}) => ({
	id,
	name,
	active: true,
	warehouse: true,
	shipsOnline: true,
	createdAt: '2025-03-01T00:00:00.000Z',
	...over,
});

describe('migration 0022: purchases at the default stock location', () => {
	beforeEach(() => {
		world.locations = [];
		world.settings = null;
		world.updates = [];
		world.modified = 0;
	});

	it('does nothing while the business has no warehouse', async () => {
		expect(await placePurchasesAtDefaultLocation()).toBe('no warehouse yet, so no purchases to place');
		expect(world.updates).toEqual([]);
	});

	it('places only the orders, entries and returns that name no location, and sets an unset default', async () => {
		world.locations = [
			warehouse('loc_bar', 'Barasat warehouse'),
			warehouse('loc_mad', 'Madhyamgram store', { shipsOnline: false }),
		];
		world.settings = { _id: 'inventory', defaultDeliverTo: 'Godown' };
		world.modified = 2;
		expect(await placePurchasesAtDefaultLocation()).toBe(
			'placed 2 purchase orders, 2 entries and 2 returns at Barasat warehouse; the default deliver-to is now that location',
		);
		expect(world.updates).toEqual([
			[
				'orders',
				{ $or: [{ deliverToLocationId: { $exists: false } }, { deliverToLocationId: null }] },
				{ $set: { deliverToLocationId: 'loc_bar' } },
			],
			[
				'entries',
				{ $or: [{ locationId: { $exists: false } }, { locationId: null }] },
				{ $set: { locationId: 'loc_bar' } },
			],
			[
				'returns',
				{ $or: [{ locationId: { $exists: false } }, { locationId: null }] },
				{ $set: { locationId: 'loc_bar' } },
			],
			['settings', { _id: 'inventory' }, { $set: { defaultDeliverToLocationId: 'loc_bar' } }],
		]);
	});

	it('keeps a default already chosen, and settings never saved, as they are; a second run changes nothing', async () => {
		world.locations = [warehouse('loc_bar', 'Barasat warehouse')];
		world.settings = { _id: 'inventory', defaultDeliverToLocationId: 'loc_mad' };
		world.modified = 1;
		expect(await placePurchasesAtDefaultLocation()).toBe(
			'placed 1 purchase order, 1 entry and 1 return at Barasat warehouse',
		);
		world.settings = null;
		world.modified = 0;
		expect(await placePurchasesAtDefaultLocation()).toBe(
			'placed 0 purchase orders, 0 entries and 0 returns at Barasat warehouse',
		);
		expect(world.updates.filter(([name]) => name === 'settings')).toEqual([]);
	});
});
