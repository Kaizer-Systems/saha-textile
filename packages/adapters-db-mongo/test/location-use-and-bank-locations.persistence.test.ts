import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { BankAccountModel, EmployeeModel } from '../src/models/bank.model';
import { CashBoxModel, CashSheetModel } from '../src/models/cash.model';
import { LocationStockModel } from '../src/models/location-stock.model';
import { OrderModel } from '../src/models/order.model';
import { StockTransferModel } from '../src/models/transfer.model';
import { MongoBankRepository } from '../src/repositories/bank.repository';
import { MongoLocationUse } from '../src/repositories/location-use.repository';

import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * What is still open or held at a location before it is switched off, and bank accounts used at locations (brief 26
 * B6, B8):
 *   MONGODB_DB_NAME=saha_textile_test node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/location-use-and-bank-locations.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('location use and bank account locations (integration, rs0)', () => {
	const P = runPrefix('loc_use');
	const id = (name: string) => `${P}${name}`;
	const here = id('loc_kolkata');
	const there = id('loc_siliguri');
	const today = '2098-11-28';
	const use = new MongoLocationUse();
	const banks = new MongoBankRepository();
	const models = [
		CashBoxModel,
		CashSheetModel,
		LocationStockModel,
		EmployeeModel,
		StockTransferModel,
		OrderModel,
		BankAccountModel,
	];

	beforeAll(async () => {
		await connectMongo();
		// Cash: one open sheet at this location's box, a closed one, and an open one at the other location's box.
		await insertRaw(CashBoxModel, { _id: id('box_here'), locationId: here, ledgerId: id('led_box_here') });
		await insertRaw(CashBoxModel, { _id: id('box_there'), locationId: there, ledgerId: id('led_box_there') });
		await insertRaw(CashSheetModel, {
			_id: id('sheet_open'),
			date: '2098-11-28',
			boxId: id('box_here'),
			status: 'open',
		});
		await insertRaw(CashSheetModel, {
			_id: id('sheet_closed'),
			date: '2098-11-27',
			boxId: id('box_here'),
			status: 'closed',
		});
		await insertRaw(CashSheetModel, {
			_id: id('sheet_there'),
			date: '2098-11-28',
			boxId: id('box_there'),
			status: 'open',
		});
		// Stock: 5 and 3 pieces here; the other location is short by 4 in all.
		await insertRaw(LocationStockModel, { _id: id('ls_1'), variantId: id('v1'), locationId: here, onHand: 5 });
		await insertRaw(LocationStockModel, { _id: id('ls_2'), variantId: id('v2'), locationId: here, onHand: 3 });
		await insertRaw(LocationStockModel, { _id: id('ls_3'), variantId: id('v1'), locationId: there, onHand: -4 });
		// Staff: still here with no leaving day, none recorded, leaving today or later; one who left yesterday.
		await insertRaw(EmployeeModel, { _id: id('emp_1'), locationId: here, leftOn: null });
		await insertRaw(EmployeeModel, { _id: id('emp_2'), locationId: here });
		await insertRaw(EmployeeModel, { _id: id('emp_3'), locationId: here, leftOn: today });
		await insertRaw(EmployeeModel, { _id: id('emp_4'), locationId: here, leftOn: '2098-12-31' });
		await insertRaw(EmployeeModel, { _id: id('emp_5'), locationId: here, leftOn: '2098-11-27' });
		await insertRaw(EmployeeModel, { _id: id('emp_6'), locationId: there, leftOn: null });
		// Transfers on their way from or to here, and finished or elsewhere.
		const transfer = (name: string, status: string, from: string, to: string) =>
			insertRaw(StockTransferModel, {
				_id: id(name),
				number: `TR/${P}${name}`,
				status,
				fromLocationId: from,
				toLocationId: to,
			});
		await transfer('tr_1', 'requested', here, there);
		await transfer('tr_2', 'packing', there, here);
		await transfer('tr_3', 'in_transit', here, there);
		await transfer('tr_4', 'received', here, there);
		await transfer('tr_5', 'cancelled', there, here);
		await transfer('tr_6', 'in_transit', there, there);
		// Orders shipping from here not yet shipped, and ones shipped or from elsewhere.
		const order = (name: string, status: string, from: string) =>
			insertRaw(OrderModel, { _id: id(name), orderNumber: `${P}${name}`, status, shipsFromLocationId: from });
		await order('ord_1', 'placed', here);
		await order('ord_2', 'processing', here);
		await order('ord_3', 'packed', here);
		await order('ord_4', 'shipped', here);
		await order('ord_5', 'placed', there);
	});
	afterAll(async () => {
		await Promise.all(
			models.map((m) => (m as typeof CashBoxModel).deleteMany({ _id: { $regex: `^${P}` } }).exec()),
		);
		await disconnectMongo();
	});

	it('counts what is still open or held at a location, and nothing of another’s', async () => {
		expect(await use.usage(here, today)).toEqual({
			openSheets: 1,
			stockUnits: 8,
			staff: 4,
			openTransfers: 3,
			openOrders: 3,
		});
	});

	it('counts another location by its own, its stock short of nothing read as none', async () => {
		expect(await use.usage(there, today)).toEqual({
			openSheets: 1,
			stockUnits: 0,
			staff: 1,
			openTransfers: 4,
			openOrders: 1,
		});
	});

	it('finds nothing at a location with no boxes, stock, staff, transfers or orders', async () => {
		expect(await use.usage(id('loc_empty'), today)).toEqual({
			openSheets: 0,
			stockUnits: 0,
			staff: 0,
			openTransfers: 0,
			openOrders: 0,
		});
	});

	it('reads a bank account’s locations, one saved before them at its one location, and none at none', async () => {
		const account = (name: string, over: Record<string, unknown>) =>
			insertRaw(BankAccountModel, {
				_id: id(name),
				ledgerId: id(`led_${name}`),
				kind: 'current',
				ifsc: 'HDFC0001234',
				bankName: 'HDFC Bank',
				holder: 'K.R. Marketing',
				number: `${P.split('_').at(-2)?.toUpperCase()}${name.length}${name.charCodeAt(5)}`,
				shortName: `${P}${name}`,
				createdAt: '2098-11-01T05:00:00.000Z',
				updatedAt: '2098-11-01T05:00:00.000Z',
				...over,
			});
		await account('bank_many', { locationIds: [here, there] });
		await account('bank_old', { locationId: here });
		await account('bank_none', {});
		await account('bank_both', { locationIds: [there], locationId: here });
		expect((await banks.get(id('bank_many')))?.locationIds).toEqual([here, there]);
		expect((await banks.get(id('bank_old')))?.locationIds).toEqual([here]);
		expect((await banks.get(id('bank_none')))?.locationIds).toEqual([]);
		expect((await banks.get(id('bank_both')))?.locationIds).toEqual([there]);
		const listed = (await banks.list()).filter((b) => b.id.startsWith(P));
		expect(listed.map((b) => [b.id, b.locationIds])).toEqual(
			expect.arrayContaining([
				[id('bank_old'), [here]],
				[id('bank_none'), []],
			]),
		);
	});
});
