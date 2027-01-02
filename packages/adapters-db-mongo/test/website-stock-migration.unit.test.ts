import { beforeEach, describe, expect, it, vi } from 'vitest';

import { keepStoreStockOffTheWebsite } from '../src/migrations/website-stock';

/** Migration 0023 with the locations, the stock moves and the search queue as in-memory stand-ins: no database. */
const { world } = vi.hoisted(() => ({
	world: {
		locations: [] as Array<Record<string, unknown>>,
		placedAt: [] as string[],
		placed: 0,
		recounted: [] as string[][],
		counted: { variants: 0, productIds: [] as string[] },
		queued: [] as string[][],
		/** True while the release step's transaction is open. */
		inStep: false,
	},
}));

vi.mock('../src/transaction-manager', () => ({
	MongoTransactionManager: class {
		withTransaction = async (work: () => Promise<unknown>) => {
			world.inStep = true;
			try {
				return await work();
			} finally {
				world.inStep = false;
			}
		};
	},
}));

vi.mock('../src/repositories/location.repository', () => ({
	MongoLocationRepository: class {
		list = async () => world.locations;
	},
}));
vi.mock('../src/repositories/purchasing.repository', () => ({
	MongoStockMovement: class {
		placeUnlocatedStock = async (id: string) => {
			world.placedAt.push(id);
			return { variants: world.placed, ledgerRows: 0, layers: 0 };
		};
		recountOffWebsite = async (ids: string[]) => {
			expect(world.inStep).toBe(true);
			world.recounted.push(ids);
			return world.counted;
		};
	},
}));
vi.mock('../src/repositories/search-outbox.repository', () => ({
	MongoSearchOutboxRepository: class {
		request = async (ids: string[]) => {
			expect(world.inStep).toBe(true);
			world.queued.push(ids);
		};
	},
}));

const place = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	active: true,
	warehouse: true,
	shipsOnline: false,
	createdAt: '2025-03-01T00:00:00.000Z',
	...over,
});

describe('migration 0023: stock for the website ships online', () => {
	beforeEach(() => {
		world.locations = [];
		world.placedAt = [];
		world.placed = 0;
		world.recounted = [];
		world.counted = { variants: 0, productIds: [] };
		world.queued = [];
	});

	it('with no warehouse places nothing and keeps nothing off the website', async () => {
		expect(await keepStoreStockOffTheWebsite()).toBe(
			'0 variants now keep stock off the website, 0 products queued for search',
		);
		expect(world.placedAt).toEqual([]);
		expect(world.recounted).toEqual([[]]);
		expect(world.queued).toEqual([]);
	});

	it('places stock without a location at the default location, then keeps store stock off the website', async () => {
		world.locations = [place('bar', { shipsOnline: true }), place('mad'), place('kan')];
		world.placed = 1;
		world.counted = { variants: 1, productIds: ['prd_1'] };
		expect(await keepStoreStockOffTheWebsite()).toBe(
			'placed 1 variant without a location; 1 variant now keep stock off the website, 1 product queued for search',
		);
		expect(world.placedAt).toEqual(['bar']);
		expect(world.recounted).toEqual([['mad', 'kan']]);
		expect(world.queued).toEqual([['prd_1']]);
		world.placed = 2;
		world.counted = { variants: 3, productIds: ['prd_1', 'prd_2'] };
		expect(await keepStoreStockOffTheWebsite()).toBe(
			'placed 2 variants without a location; 3 variants now keep stock off the website, 2 products queued for search',
		);
	});
});
