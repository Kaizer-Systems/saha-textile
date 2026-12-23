import { randomUUID } from 'node:crypto';

import {
	IssuedNumberModel,
	MongoAdminOrderRepository,
	MongoDocumentNumberingRepository,
	MongoNumberAllocator,
	MongoTransactionManager,
	OrderModel,
	SequenceModel,
	SiteSettingModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import { DEFAULT_DOCUMENT_NUMBERING, Order, type OrderNumberFormat } from '@saha-textile/contracts';
import { COMPANY_NUMBER_SCOPE, LAW_YEARS } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { DocumentNumbersService, isOrderNumberClash } from '../src/orders-setup/document-numbers.service';
import { giftOrder } from './gift-card-store';

/**
 * Audit B-24, part 3 (numbering review, 23 Dec 2026), on the real replica set: an order number that is already given
 * does not stop a sale. The counter sale, Create order and shop checkout each make their order inside one
 * transaction and, when the save is refused because its number is an order's already, skip that number and try
 * again. Here "a sale" is that same loop over the real order store, the real allocator and the real numbering
 * settings, with each copy its own set of services, started together outside any session.
 *
 * - a counting order format whose next number an order already holds (an order numbered before the register): the
 *   sale is saved under the next number, and the counter stays past the number it skipped;
 * - two sales at once at such a clash: both are saved, under two different numbers, neither the one already given;
 * - two copies skipping the same clash move the counter past one count, not two;
 * - a clash on the idempotency key, or any other failure, is not an order-number clash and is not retried;
 * - a format of random digits has no counter to move: the next try simply draws other digits.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/order-number-retry-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_order_number_retry';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const NOW = new Date('2026-12-24T05:00:00.000Z');
/** The books year NOW falls in with the company's default first month, as the number prints it. */
const YEAR = '2026-27';
const COUNTING: OrderNumberFormat = { kind: 'financialYearSequence', prefix: 'SO', separator: '/', digits: 6 };
const numberOf = (count: number) => `SO/26-27/${String(count).padStart(6, '0')}`;
const TRIES = 5;

describe.skipIf(!hasMongoEnv())('an order number already given is skipped, raced on the replica set', () => {
	const key = { series: 'order' as const, scope: COMPANY_NUMBER_SCOPE, year: YEAR };

	/** One copy of the API: its own numbering service over the real settings, counters and register. */
	const copy = () => ({
		orders: new MongoAdminOrderRepository(),
		transactions: new MongoTransactionManager(),
		numbers: new DocumentNumbersService(
			new MongoDocumentNumberingRepository(),
			new MongoNumberAllocator(),
			{ ruleSetEntries: async () => [...LAW_YEARS.entries] },
			{ getProfile: async () => null },
			{ registrationIdAt: async () => null, home: async () => null },
			{ listForOrder: async () => [] },
		),
	});

	const order = (orderNumber: string): Order =>
		Order.parse({ ...giftOrder({ id: `ord_${randomUUID()}` }), orderNumber, giftCards: [] });

	/** A sale as the counter, Create order and checkout make it: number and order in one transaction, retried on a clash. */
	const sale = async (): Promise<Order> => {
		const { orders, transactions, numbers } = copy();
		for (let attempt = 1; ; attempt += 1) {
			try {
				return await transactions.withTransaction(async (context) =>
					orders.create(order(await numbers.orderNumber(context, NOW)), null, context),
				);
			} catch (error) {
				if (!isOrderNumberClash(error) || attempt === TRIES) throw error;
				await numbers.skipOrderNumber(NOW);
			}
		}
	};

	const useFormat = async (format: OrderNumberFormat) => {
		await SiteSettingModel.deleteOne({ _id: 'orders.numbering' });
		await new MongoDocumentNumberingRepository().save({ ...DEFAULT_DOCUMENT_NUMBERING, order: format }, 0);
	};
	const savedNumbers = async () =>
		(await OrderModel.find({}).sort({ orderNumber: 1 }).lean().exec()).map((row) => row.orderNumber);

	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		await Promise.all([OrderModel.syncIndexes(), IssuedNumberModel.syncIndexes()]);
	}, 180_000);

	beforeEach(async () => {
		await Promise.all([OrderModel.deleteMany({}), IssuedNumberModel.deleteMany({}), SequenceModel.deleteMany({})]);
		await useFormat(COUNTING);
	});

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it('saves the sale under the next number when its number is an order’s already', { timeout: 60_000 }, async () => {
		// An order numbered before the register: it holds the first number, and the register has no line for it.
		await copy().orders.create(order(numberOf(1)), null);

		const sold = await sale();
		expect(sold.orderNumber).toBe(numberOf(2));
		expect(await savedNumbers()).toEqual([numberOf(1), numberOf(2)]);
		// The try that was undone left nothing; the try that was kept wrote its one line.
		const lines = await IssuedNumberModel.find({ series: 'order' }).lean().exec();
		expect(lines.map((line) => line.number)).toEqual([numberOf(2)]);
		// The next sale carries on from there, with no clash.
		expect((await sale()).orderNumber).toBe(numberOf(3));
	});

	it('saves both of two sales that meet the same clash at once, under two numbers', { timeout: 60_000 }, async () => {
		await copy().orders.create(order(numberOf(1)), null);

		const two = await raceAtOnce(2, () => sale());
		expect(two.every((result) => result.ok)).toBe(true);
		const numbers = two.map((result) => (result.ok ? result.value.orderNumber : ''));
		expect(new Set(numbers).size).toBe(2);
		expect(numbers).not.toContain(numberOf(1));
		// Three orders, three numbers: nothing was saved twice and nothing overwrote the order that was there.
		const saved = await savedNumbers();
		expect(saved).toHaveLength(3);
		expect(new Set(saved).size).toBe(3);
		expect(saved).toContain(numberOf(1));
		// Every number the two sales kept has its one line in the register.
		const lines = await IssuedNumberModel.find({ series: 'order' }).lean().exec();
		expect(lines.map((line) => line.number).sort()).toEqual([...numbers].sort());
	});

	it('moves the counter past one count when two copies skip the same clash', async () => {
		const allocator = new MongoNumberAllocator();
		expect(await allocator.peek(key)).toBe(1);
		await raceAtOnce(2, () => new MongoNumberAllocator().skip(key));
		expect(await allocator.peek(key)).toBe(2);
		// Skipped again on purpose, it moves again: a skip is always from where the next number would be counted.
		await allocator.skip(key);
		expect(await allocator.peek(key)).toBe(3);
	});

	it('does not take another refusal for an order-number clash', async () => {
		const { orders } = copy();
		await orders.create(order(numberOf(7)), 'key-1');
		const sameNumber = await orders.create(order(numberOf(7)), 'key-2').catch((error: unknown) => error);
		const sameKey = await orders.create(order(numberOf(8)), 'key-1').catch((error: unknown) => error);
		expect(isOrderNumberClash(sameNumber)).toBe(true);
		expect(isOrderNumberClash(sameKey)).toBe(false);
		expect(isOrderNumberClash(new Error('stock_short'))).toBe(false);
	});

	it('has no counter to move for an order number of random digits', async () => {
		await useFormat(DEFAULT_DOCUMENT_NUMBERING.order);
		await copy().numbers.skipOrderNumber(NOW);
		expect(await SequenceModel.countDocuments({})).toBe(0);
		expect((await sale()).orderNumber).toMatch(/^ST-2612-\d{6}$/);
	});
});
