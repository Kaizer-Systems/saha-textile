import {
	LedgerEntryModel,
	MongoAdminOrderRepository,
	MongoCashRepository,
	MongoLedgerRepository,
	MongoOrderPaymentRepository,
	MongoShipmentRepository,
	MongoTransactionManager,
	OrderModel,
	PaymentModel,
	SupplierModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import { Order, OrderSettings } from '@saha-textile/contracts';
import { NOT_CONNECTED_EINVOICE, NOT_CONNECTED_EWAYBILL, orderBalance } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { BusinessReceiptsService } from '../src/admin-orders/business-receipts.service';
import { CashReceiptLimit } from '../src/cash/cash-receipt-limit';
import { BusinessesService } from '../src/orders-setup/businesses.service';

/**
 * The limit on cash from one person where staff take it on an order and where a business pays into its account, on the
 * real replica set. Each copy is its own services over the same test database, let go together outside any session; the
 * order, payment, account and cash stores and the transactions are the real ones.
 *
 * - staff cash on one order and a cash receipt on the same business's account, at the same moment, that together reach
 *   the limit: one is taken, and nothing of the other is written;
 * - part payments of one order on two days that together reach it: refused, whichever way the first one came;
 * - the limit is the one in force on the day the cash was received; a receipt entered wrongly was never received.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_cash_limit_test -- pnpm --filter @saha-textile/api exec vitest run test/cash-limit-once-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_cash_limit_test';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const NOW = new Date('2031-05-20T06:00:00.000Z');
const TODAY = '2031-05-20';
const EARLIER = '2031-05-12';
/** The test's rule data: no limit in force before 2030, ₹2,00,000 from then. */
const limitOn = async (_key: string, day: string) => (day < '2030-01-01' ? null : 200_000);
const BUSINESS = {
	id: 'biz_1',
	legalName: 'Bose Textiles',
	gstin: '19ABCDE1234F1Z5',
	pan: 'ABCDE1234F',
	roles: { supplier: false, customer: {} },
};
const actor = (index = 0) => ({ id: `adm_${index}`, name: `Counter ${index + 1}` });

const address = {
	fullName: 'Bose Textiles',
	line1: '5 Lake Road',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700029',
	country: 'IN',
};
const order = (id: string, totalINR: number): Order =>
	Order.parse({
		id,
		orderNumber: `ST-3105-${id}`,
		currency: 'INR',
		lines: [
			{
				lineId: 'l1',
				productId: 'p1',
				title: { en: 'Kanjivaram saree' },
				sku: 'SAR-1',
				quantity: 1,
				unitPriceINR: totalINR,
				unitPricePaid: totalINR,
				lineTotalINR: totalINR,
				lineTotalPaid: totalINR,
			},
		],
		subtotalINR: totalINR,
		subtotalPaid: totalINR,
		totalINR,
		totalPaid: totalINR,
		status: 'placed',
		paymentStatus: 'on_account',
		placedWith: 'onAccount',
		channel: 'admin',
		buyer: {
			kind: 'business',
			businessId: BUSINESS.id,
			name: BUSINESS.legalName,
			mobile: { countryCallingCode: '91', number: '9830012345' },
			gstin: BUSINESS.gstin,
		},
		addresses: { billing: address, delivery: address },
		balance: orderBalance({ lineTotalsINR: [totalINR], couponINR: 0, shippingINR: 0, payments: [] }),
		createdAt: '2031-05-10T05:00:00.000Z',
	});

let numbered = 0;

/** One API copy: its own services over the shared database. */
function copy() {
	const tx = new MongoTransactionManager();
	const orders = new MongoAdminOrderRepository();
	const accounts = new MongoLedgerRepository();
	const limit = new CashReceiptLimit(new MongoCashRepository(), { limitOn } as never);
	const numbers = { childNumber: async () => 'x', issue: async () => `RC/${(numbered += 1)}` };
	// The parts recording a payment touches; the limit is set as the app wires it, by its own name.
	const adminOrders = new (AdminOrdersService as unknown as new (...parts: unknown[]) => AdminOrdersService)(
		orders,
		new MongoOrderPaymentRepository(),
		{ listByOrder: async () => [] },
		new MongoShipmentRepository(),
		{ get: async () => OrderSettings.parse({}) },
		{ findById: async () => BUSINESS },
		accounts,
		NOT_CONNECTED_EINVOICE,
		NOT_CONNECTED_EWAYBILL,
		numbers,
		{ check: async (input: object) => input },
		tx,
		{ release: async () => undefined, sell: async () => new Map() },
	);
	(adminOrders as unknown as { cashReceipts: CashReceiptLimit }).cashReceipts = limit;
	const businesses = new BusinessesService(
		{ findById: async () => BUSINESS } as never,
		accounts,
		{} as never,
		tx,
		numbers as never,
	);
	const receipts = new BusinessReceiptsService(
		businesses,
		adminOrders,
		orders,
		tx,
		{ businessReceipt: async () => undefined } as never,
		null,
		null,
		null,
		limit,
	);
	return { adminOrders, receipts, accounts };
}

describe.skipIf(!hasMongoEnv())('the limit on cash from one person, on orders and on a business’s account', () => {
	const stores = [OrderModel, PaymentModel, LedgerEntryModel, SupplierModel];
	const orders = new MongoAdminOrderRepository();
	const staffCash = async (by: ReturnType<typeof copy>, orderId: string, amountINR: number, receivedOn = TODAY) =>
		by.adminOrders.recordPayment(
			orderId,
			{
				method: 'cashOnDelivery',
				amountINR,
				reference: 'Raju',
				receivedOn,
				received: true,
				note: null,
				proofMediaId: null,
				collector: 'staff',
				collectedBy: 'Raju',
				revision: ((await orders.findById(orderId)) as Order).revision ?? 0,
			} as never,
			actor(),
			NOW,
		);
	const accountCash = (by: ReturnType<typeof copy>, orderId: string, amountINR: number, receivedOn = TODAY) =>
		by.receipts.record(
			BUSINESS.id,
			{
				method: 'cash',
				amountINR,
				reference: 'CASH-1',
				receivedOn,
				note: null,
				allocations: [{ orderId, amountINR }],
			} as never,
			actor(1),
		);
	const over = (test: 'day' | 'order', takenINR: number) => ({
		response: {
			issues: [{ code: 'cash_receipt_over_limit', params: { limitINR: 200_000, takenINR, test } }],
		},
	});

	beforeAll(async () => {
		await connectMongo();
		if (getMongoose().connection.name !== 'saha_textile_cash_limit_test') throw new Error('not the test database');
		for (const model of stores) await model.createCollection();
	}, 180_000);
	beforeEach(async () => {
		for (const model of stores) await model.collection.deleteMany({});
		await SupplierModel.collection.insertOne({
			_id: BUSINESS.id as never,
			gstin: BUSINESS.gstin,
			pan: BUSINESS.pan,
		});
		await orders.create(order('ord_a', 250_000), null);
		await orders.create(order('ord_b', 250_000), null);
	});
	afterAll(async () => {
		await disconnectMongo();
	});

	it('takes one of two at the same moment that together reach the limit, and writes nothing of the other', async () => {
		const copies = [copy(), copy()];
		const results = await raceAtOnce<unknown>(2, (index) =>
			index ? accountCash(copies[1]!, 'ord_b', 120_000) : staffCash(copies[0]!, 'ord_a', 120_000),
		);
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		const lost = results.find((result) => !result.ok);
		expect((lost as { error: unknown }).error).toMatchObject(over('day', 120_000));
		const taken = await new MongoCashRepository().cashReceivedOn(TODAY);
		expect(taken.map((row) => row.paise)).toEqual([12_000_000]);
		// One payment on one order, and one receipt row on the account, whichever won.
		expect(await PaymentModel.countDocuments({}).exec()).toBe(1);
		expect(await LedgerEntryModel.countDocuments({ kind: 'receipt' }).exec()).toBe(1);
	});

	it('adds up one order’s cash over two days, staff cash and account receipts alike', async () => {
		const one = copy();
		await accountCash(one, 'ord_a', 120_000, EARLIER);
		await expect(staffCash(one, 'ord_a', 80_000)).rejects.toMatchObject(over('order', 120_000));
		await expect(accountCash(one, 'ord_a', 80_000)).rejects.toMatchObject(over('order', 120_000));
		// Another order on another day is another transaction, and a rupee under the limit is taken.
		await accountCash(one, 'ord_b', 80_000);
		await staffCash(one, 'ord_a', 79_999, '2031-05-19');
	});

	it('reads the limit in force on the day the cash came, and leaves out a receipt entered wrongly', async () => {
		const one = copy();
		await staffCash(one, 'ord_a', 250_000, '2029-12-31');
		const wrong = await accountCash(one, 'ord_b', 150_000);
		await expect(staffCash(one, 'ord_b', 60_000)).rejects.toMatchObject(over('day', 150_000));
		// Taken back as entered wrongly: its share is void and its account row turned round.
		await PaymentModel.updateOne(
			{ receiptNumber: wrong.documentNumber as string },
			{ $set: { state: 'void' } },
		).exec();
		await one.accounts.append({
			...wrong,
			id: 'led_wrong',
			kind: 'receiptReversed',
			amountINR: 150_000,
			reversalOf: wrong.id,
		});
		await staffCash(one, 'ord_b', 60_000);
	});
});
