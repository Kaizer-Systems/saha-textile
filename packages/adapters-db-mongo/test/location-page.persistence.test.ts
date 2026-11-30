import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { CashBoxModel, CashSheetModel } from '../src/models/cash.model';
import { InventoryCostLayerModel } from '../src/models/inventory.model';
import { LocationStockModel } from '../src/models/location-stock.model';
import { OrderModel } from '../src/models/order.model';
import { StockTransferModel } from '../src/models/transfer.model';
import { MongoLocationUse } from '../src/repositories/location-use.repository';

import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * A location's page (accounts brief K3, D20): its stock and what it cost, today's cash sheet, its open orders and its
 * transfers, each read where it is kept:
 *   MONGODB_DB_NAME=saha_textile_test node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/location-page.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('a location’s page (integration, rs0)', () => {
	const P = runPrefix('loc_page');
	const id = (name: string) => `${P}${name}`;
	const here = id('loc_gariahat');
	const there = id('loc_barasat');
	const quiet = id('loc_quiet');
	const today = '2098-11-30';
	const use = new MongoLocationUse();
	const models = [
		CashBoxModel,
		CashSheetModel,
		InventoryCostLayerModel,
		LocationStockModel,
		OrderModel,
		StockTransferModel,
	];

	beforeAll(async () => {
		await connectMongo();
		// Stock here: v1 with held and kept pieces, v2 with only on hand, v3 held but none on hand, v4 none left at all.
		await insertRaw(LocationStockModel, {
			_id: id('ls_1'),
			variantId: id('v1'),
			locationId: here,
			onHand: 4,
			held: 1,
			reserved: 1,
		});
		await insertRaw(LocationStockModel, { _id: id('ls_2'), variantId: id('v2'), locationId: here, onHand: 2 });
		await insertRaw(LocationStockModel, { _id: id('ls_3'), variantId: id('v3'), locationId: here, held: 1 });
		await insertRaw(LocationStockModel, { _id: id('ls_4'), variantId: id('v4'), locationId: here, onHand: 0 });
		await insertRaw(LocationStockModel, { _id: id('ls_5'), variantId: id('v1'), locationId: there, onHand: 9 });
		// What it cost: two layers of v1 here (one used up), one of v2 here, and v1 at the other location.
		const layer = (name: string, variant: string, at: string, remaining: number, cost: number) =>
			insertRaw(InventoryCostLayerModel, {
				_id: id(name),
				variantId: id(variant),
				locationId: at,
				unitCostINR: cost,
				quantityReceived: Math.max(remaining, 1),
				quantityRemaining: remaining,
				receivedAt: new Date('2098-11-01T05:00:00.000Z'),
			});
		await layer('cl_1', 'v1', here, 3, 3_120.5);
		await layer('cl_2', 'v1', here, 1, 3_000);
		await layer('cl_3', 'v1', here, 0, 9_999);
		await layer('cl_4', 'v2', here, 2, 6_200);
		await layer('cl_5', 'v1', there, 9, 3_000);
		// Placed before locations (F4): no location on them, so they belong to the default stock location.
		await layer('cl_6', 'v2', null as unknown as string, 1, 1_000);
		await insertRaw(InventoryCostLayerModel, {
			_id: id('cl_7'),
			variantId: id('v2'),
			unitCostINR: 500,
			quantityReceived: 2,
			quantityRemaining: 2,
			receivedAt: new Date('2098-10-01T05:00:00.000Z'),
		});
		// Cash: a box here with today's sheet open and yesterday's closed; a box there with today's closed; none at quiet.
		await insertRaw(CashBoxModel, { _id: id('box_here'), locationId: here, ledgerId: id('led_here') });
		await insertRaw(CashBoxModel, { _id: id('box_there'), locationId: there, ledgerId: id('led_there') });
		await insertRaw(CashBoxModel, { _id: id('box_empty'), locationId: id('loc_new'), ledgerId: id('led_new') });
		const sheet = (name: string, box: string, date: string, status: string) =>
			insertRaw(CashSheetModel, {
				_id: id(name),
				boxId: id(box),
				date,
				status,
				openedAt: `${date}T04:32:00.000Z`,
			});
		await sheet('sh_1', 'box_here', today, 'open');
		await sheet('sh_2', 'box_here', '2098-11-29', 'closed');
		await sheet('sh_3', 'box_there', today, 'closed');
		// Orders shipping from here: two open (one saved before orders kept their day, one with no buyer), one shipped.
		await insertRaw(OrderModel, {
			_id: id('ord_1'),
			orderNumber: `${P}ST-1`,
			status: 'placed',
			shipsFromLocationId: here,
			buyer: { name: 'Roy Boutique' },
			totalINR: 12_480,
			createdAt: new Date('2098-11-29T06:00:00.000Z'),
		});
		await insertRaw(OrderModel, {
			_id: id('ord_2'),
			orderNumber: `${P}ST-2`,
			status: 'packed',
			shipsFromLocationId: here,
			totalINR: 6_200,
		});
		await insertRaw(OrderModel, {
			_id: id('ord_3'),
			orderNumber: `${P}ST-3`,
			status: 'shipped',
			shipsFromLocationId: here,
			totalINR: 1,
			createdAt: new Date('2098-11-30T06:00:00.000Z'),
		});
		// Transfers: a received one (newest), an open one with a metre line, and one saved without lines or number.
		await insertRaw(StockTransferModel, {
			_id: id('tr_1'),
			number: `TR/${P}1`,
			status: 'received',
			fromLocationId: here,
			toLocationId: there,
			lines: [{ soldBy: 'piece', quantity: 2 }],
			createdAt: '2098-11-30T05:00:00.000Z',
		});
		await insertRaw(StockTransferModel, {
			_id: id('tr_2'),
			number: `TR/${P}2`,
			status: 'in_transit',
			fromLocationId: there,
			toLocationId: here,
			lines: [{ soldBy: 'metre', quantity: 55 }, { quantity: 3 }],
			createdAt: '2098-11-28T05:00:00.000Z',
		});
		await insertRaw(StockTransferModel, {
			_id: id('tr_3'),
			status: 'requested',
			fromLocationId: here,
			toLocationId: there,
			createdAt: '2098-11-27T05:00:00.000Z',
		});
	});
	afterAll(async () => {
		await Promise.all(
			models.map((m) => (m as typeof CashBoxModel).deleteMany({ _id: { $regex: `^${P}` } }).exec()),
		);
		await disconnectMongo();
	});

	it('values the stock here from the layers kept here, and nothing where none are kept', async () => {
		// 3 × 3,120.50 + 1 × 3,000 + 2 × 6,200 = 24,761.50
		expect(await use.stockValuePaise(here, false)).toBe(2_476_150);
		expect(await use.stockValuePaise(quiet, false)).toBe(0);
		// The default stock location also holds the layers placed before locations: + 1,000 + 2 × 500.
		expect(await use.stockValuePaise(here, true)).toBeGreaterThanOrEqual(2_476_150 + 200_000);
	});

	it('lists the items held here a page at a time with their cost, narrowed by a search, and none elsewhere', async () => {
		const all = await use.stockLines(here, { page: 1, pageSize: 25, orUnplaced: false });
		expect(all.total).toBe(3);
		expect(all.lines).toEqual([
			{ variantId: id('v1'), onHand: 4, held: 1, reserved: 1, valuePaise: 1_236_150 },
			{ variantId: id('v2'), onHand: 2, held: 0, reserved: 0, valuePaise: 1_240_000 },
			{ variantId: id('v3'), onHand: 0, held: 1, reserved: 0, valuePaise: 0 },
		]);
		const second = await use.stockLines(here, { page: 2, pageSize: 2, orUnplaced: false });
		expect([second.total, second.lines.map((l) => l.variantId)]).toEqual([3, [id('v3')]]);
		const searched = await use.stockLines(here, {
			variantIds: [id('v2'), id('v9')],
			page: 1,
			pageSize: 25,
			orUnplaced: true,
		});
		expect([searched.total, searched.lines.map((l) => [l.variantId, l.valuePaise])]).toEqual([
			1,
			[[id('v2'), 1_440_000]],
		]);
		expect(await use.stockLines(quiet, { page: 1, pageSize: 25, orUnplaced: false })).toEqual({
			lines: [],
			total: 0,
		});
	});

	it('tells today’s cash sheet: open since when, closed, or none', async () => {
		expect(await use.cashToday(here, today)).toEqual({ state: 'open', openedAt: `${today}T04:32:00.000Z` });
		expect(await use.cashToday(there, today)).toEqual({ state: 'closed', openedAt: null });
		expect(await use.cashToday(id('loc_new'), today)).toEqual({ state: 'none', openedAt: null });
		expect(await use.cashToday(quiet, today)).toEqual({ state: 'none', openedAt: null });
	});

	it('lists the open orders shipping from here, newest first', async () => {
		expect(await use.openOrders(here, 10)).toEqual([
			{
				id: id('ord_1'),
				orderNumber: `${P}ST-1`,
				placedAt: '2098-11-29T06:00:00.000Z',
				buyerName: 'Roy Boutique',
				status: 'placed',
				totalINR: 12_480,
			},
			{
				id: id('ord_2'),
				orderNumber: `${P}ST-2`,
				placedAt: '1970-01-01T00:00:00.000Z',
				buyerName: null,
				status: 'packed',
				totalINR: 6_200,
			},
		]);
	});

	it('lists the transfers to or from here, the open ones first, a metre line as one piece', async () => {
		const moves = await use.transfers(here, 10);
		expect(moves.map((m) => [m.id, m.status, m.pieces, m.number])).toEqual([
			[id('tr_2'), 'in_transit', 4, `TR/${P}2`],
			[id('tr_3'), 'requested', 0, null],
			[id('tr_1'), 'received', 2, `TR/${P}1`],
		]);
		expect(moves[0]).toMatchObject({
			fromLocationId: there,
			toLocationId: here,
			createdAt: '2098-11-28T05:00:00.000Z',
		});
		expect(await use.transfers(quiet, 10)).toEqual([]);
	});
});
