import type { Location } from '@saha-textile/contracts';
import { StaleVersionError } from '@saha-textile/core-domain';
import { beforeAll, describe, expect, it } from 'vitest';

import { InventoryCostLayerModel, ProductModel, ProductVariantModel } from '../src/models/index';
import { LocationStockModel } from '../src/models/location-stock.model';
import { AdminUserLocationsModel, LocationModel, LocationVersionModel } from '../src/models/locations.model';
import { MongoInventoryCostLayerRepository } from '../src/repositories/inventory.repository';
import { MongoLocationUse } from '../src/repositories/location-use.repository';
import { MongoLocationRepository } from '../src/repositories/location.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';
import { allStored, type Doc, ownDatabase, put, stored } from './own-database';
import { AT, locationRow } from './row-fixtures';

/** Locations as saved, the count of website stock a save asks for, a person's places, and stock below zero at a place. */
const LATER = '2026-12-02T06:00:00.000Z';

describe.skipIf(!hasMongoEnv())('locations, places and shortfalls (integration, rs0)', () => {
	ownDatabase('places');
	const transactions = new MongoTransactionManager();
	const places = new MongoLocationRepository();
	beforeAll(() => LocationModel.createIndexes());

	it('asks for a new count of the website’s stock with the save that needs one, until that very count is done', async () => {
		await put(LocationModel, locationRow('loc_wb', { name: 'Kolkata' }), locationRow('loc_mh', { name: 'Mumbai' }));
		const kolkata = (await places.get('loc_wb')) as Location;
		await places.save({ ...kolkata, phone: '033 2200', updatedAt: LATER }, AT);
		expect(await places.websiteRecounts()).toEqual([]);
		await places.save({ ...kolkata, shipsOnline: true, updatedAt: LATER }, LATER, { recountWebsiteStock: true });
		const [first] = await places.websiteRecounts();
		expect(first).toEqual({ locationId: 'loc_wb', mark: expect.stringMatching(/^[0-9a-f-]{36}$/) });
		await places.save({ ...kolkata, shipsOnline: false, updatedAt: LATER }, LATER, { recountWebsiteStock: true });
		const [second] = await places.websiteRecounts();
		expect(second?.mark).not.toBe(first?.mark);
		// The count that worked from the save before leaves the newer request standing.
		await places.endWebsiteRecount(first!);
		expect(await places.websiteRecounts()).toEqual([second]);
		await places.endWebsiteRecount(second!);
		expect(await places.websiteRecounts()).toEqual([]);
		expect(await stored(LocationModel, 'loc_wb')).not.toHaveProperty('websiteRecount');
		expect(await places.get('loc_wb')).toEqual({ ...kolkata, shipsOnline: false, updatedAt: LATER });
		expect((await allStored(LocationVersionModel)).map((row) => row._id)).toEqual([`loc_wb@${LATER}`]);
		await expect(places.save({ ...kolkata, updatedAt: LATER }, AT)).rejects.toThrow(StaleVersionError);
	});

	it('reads the locations inside the transaction it is handed, and as saved without one', async () => {
		await put(LocationModel, locationRow('loc_wb', { name: 'Kolkata' }), locationRow('loc_mh', { name: 'Mumbai' }));
		const [inside, outside] = await transactions.withTransaction(async (context) => {
			await LocationModel.updateOne(
				{ _id: 'loc_wb' },
				{ $set: { active: false } },
				{ session: (context as unknown as { session: never }).session },
			).exec();
			return [await places.list(context), await places.list()];
		});
		expect(inside.map((place) => [place.id, place.active])).toEqual([
			['loc_wb', false],
			['loc_mh', true],
		]);
		expect(outside.map((place) => [place.id, place.active])).toEqual([
			['loc_wb', true],
			['loc_mh', true],
		]);
	});

	it('saves only the places named, keeps the chosen one unless it is reset, and changes the choice alone', async () => {
		const given = {
			worksAt: ['loc_wb'],
			looksAt: ['loc_mh'],
			homeLocationId: 'loc_wb',
			everyPlace: undefined,
			maySeeAll: true,
			maySwitch: true,
			updatedAt: AT,
		};
		await places.setChip('u1', 'loc_mh', AT);
		expect(await places.adminUserLocations('u1')).toEqual({
			userId: 'u1',
			worksAt: [],
			looksAt: [],
			homeLocationId: null,
			maySwitch: false,
			maySeeAll: false,
			currentLocationId: 'loc_mh',
			updatedAt: AT,
		});
		await transactions.withTransaction((context) =>
			places.saveAdminUserPlaces('u1', given, { resetChip: false }, context),
		);
		expect(await places.adminUserLocations('u1')).toMatchObject({
			worksAt: ['loc_wb'],
			looksAt: ['loc_mh'],
			homeLocationId: 'loc_wb',
			maySeeAll: true,
			maySwitch: true,
			currentLocationId: 'loc_mh',
		});
		await places.setChip('u1', 'loc_wb', LATER);
		expect(await places.adminUserLocations('u1')).toMatchObject({
			worksAt: ['loc_wb'],
			currentLocationId: 'loc_wb',
			updatedAt: LATER,
		});
		await places.saveAdminUserPlaces('u1', { ...given, worksAt: ['loc_mh'] }, { resetChip: true });
		await places.saveAdminUserPlaces('u2', given, { resetChip: false });
		await expect(
			transactions.withTransaction(async (context) => {
				await places.saveAdminUserPlaces('u2', { ...given, worksAt: [] }, { resetChip: true }, context);
				expect((await places.adminUserLocations('u2', context))?.worksAt).toEqual([]);
				throw new Error('the role was not saved');
			}),
		).rejects.toThrow('the role was not saved');
		expect(
			(await allStored(AdminUserLocationsModel)).map((row) => [row._id, row.worksAt, row.currentLocationId]),
		).toEqual([
			['u1', ['loc_mh'], null],
			['u2', ['loc_wb'], undefined],
		]);
	});

	it('names each item with more promised than there is at a place, longest short first, never an uncounted one', async () => {
		const use = new MongoLocationUse();
		const stockAt = (variantId: string, locationId: string, over: Doc): Doc => ({
			_id: `${variantId}:${locationId}`,
			variantId,
			locationId,
			productId: 'p1',
			updatedAt: AT,
			...over,
		});
		const variant = (id: string, productId: string, tracked?: boolean): Doc => ({
			_id: id,
			productId,
			sku: `SKU-${id}`,
			optionSelectionHash: id,
			stock: { tracked, quantity: 0 },
		});
		await put(
			ProductModel,
			{ _id: 'p1', sku: 'P1', slug: 'p1', title: { en: 'Kantha saree' } },
			{ _id: 'p2', sku: 'P2', slug: 'p2', soldBy: 'metre' },
		);
		await put(ProductVariantModel, variant('v1', 'p1'), variant('v2', 'p2', true), variant('v3', 'p1', false));
		await put(
			LocationStockModel,
			stockAt('v1', 'loc_wb', { onHand: 1, held: 2, reserved: 3, updatedAt: LATER }),
			stockAt('v1', 'loc_mh', { onHand: 5, held: 2, reserved: 3 }),
			stockAt('v2', 'loc_wb', { onHand: -2.5 }),
			stockAt('v2', 'loc_mh', { reserved: 1, updatedAt: undefined }),
			stockAt('v3', 'loc_wb', { onHand: -9 }),
			stockAt('gone', 'loc_wb', { onHand: -1 }),
		);
		const saree = { variantId: 'v1', title: 'Kantha saree', sku: 'SKU-v1', soldBy: 'piece' };
		const fabric = { variantId: 'v2', title: 'SKU-v2', sku: 'SKU-v2', soldBy: 'metre' };
		const all = [
			{ ...fabric, locationId: 'loc_mh', short: 1, since: '1970-01-01T00:00:00.000Z' },
			{ ...fabric, locationId: 'loc_wb', short: 2.5, since: AT },
			{ ...saree, locationId: 'loc_wb', short: 4, since: LATER },
		];
		expect(await use.belowZero(null, 10)).toEqual(all);
		expect(await use.belowZero(null, 2)).toEqual(all.slice(0, 2));
		expect(await use.belowZero(['loc_mh'], 10)).toEqual(all.slice(0, 1));
		expect(await use.belowZero([], 10)).toEqual([]);
	});

	it('reads cost layers by id once each, inside a transaction or not', async () => {
		const layers = new MongoInventoryCostLayerRepository();
		const layer = (id: string, over: Doc = {}): Doc => ({
			_id: id,
			variantId: 'v1',
			sourceType: 'purchase_invoice',
			unitCostINR: 450.5,
			quantityReceived: 4,
			quantityRemaining: 0,
			receivedAt: new Date(AT),
			...over,
		});
		await put(
			InventoryCostLayerModel,
			layer('l1'),
			layer('l2', { sourceType: undefined, locationId: 'loc_wb', inputTaxRatePct: 5, sourceNumber: 'PE/1' }),
			layer('l3'),
		);
		expect(await layers.layersByIds([])).toEqual([]);
		const found = await layers.layersByIds(['l2', 'l2', 'gone']);
		expect(found).toEqual([
			{
				id: 'l2',
				variantId: 'v1',
				purchaseInvoiceId: null,
				sourceType: 'purchase_invoice',
				sourceLineId: null,
				entryLineId: null,
				sourceNumber: 'PE/1',
				unitCostINR: 450.5,
				quantityReceived: 4,
				quantityRemaining: 0,
				receivedAt: AT,
				locationId: 'loc_wb',
				inputTaxRatePct: 5,
			},
		]);
		const inside = await transactions.withTransaction((context) => layers.layersByIds(['l1', 'l3'], context));
		expect(inside.map((each) => each.id).sort()).toEqual(['l1', 'l3']);
	});
});
