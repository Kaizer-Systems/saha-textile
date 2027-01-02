import {
	MongoAdminOrderRepository,
	MongoOrderPaymentRepository,
	MongoPaymentAttemptRepository,
	OrderModel,
	PaymentAttemptModel,
	PaymentModel,
	PaymentRequestModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import { Order, PaymentAttempt } from '@saha-textile/contracts';
import type { PaymentReport } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { shopper } from './checkout-copy';
import { Bank, paymentsCopy } from './payments-copy';

/**
 * A gateway's answer that was on its way while a newer one was saved, on the real replica set with two API copies: the
 * shopper's return page asks, the gateway says what it knows at that moment, and before that answer is saved its server
 * notice has settled the payment. The older answer changes nothing: a paid attempt stays paid, a refund stays on it.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_late_answer_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/late-payment-answer-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME ??= 'saha_textile_late_answer_test';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const NOW = new Date('2026-12-23T05:00:00.000Z');
const NEXT_DAY = new Date('2026-12-24T05:30:00.000Z');
const ATTEMPT_ID = 'ST2612000071-1';
const address = {
	fullName: 'Priya Sharma',
	line1: '10 Sample Street',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700016',
	country: 'IN',
};

describe.skipIf(!hasMongoEnv())('a gateway’s answer that arrives after a newer one (replica set)', () => {
	const orders = new MongoAdminOrderRepository();
	const attempts = new MongoPaymentAttemptRepository();
	const models = [OrderModel, PaymentModel, PaymentAttemptModel, PaymentRequestModel] as unknown as Array<{
		deleteMany(filter: object): Promise<unknown>;
		syncIndexes(): Promise<unknown>;
	}>;
	const stock = {
		release: async () => undefined,
		keepAgain: async (order: Order) => order,
		unavailableLines: async () => [],
	};
	const copy = (bank: Bank) =>
		paymentsCopy({
			bank,
			stock: stock as never,
			coupons: { keepUse: async () => undefined, releaseUse: async () => true } as never,
		});
	const stored = async () => (await attempts.findById(ATTEMPT_ID)) as PaymentAttempt;
	const page = async (bank: Bank) => (await copy(bank).outcomeFor(ATTEMPT_ID, shopper('cus_1'))).result;

	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.dropDatabase();
		await Promise.all(models.map((model) => model.syncIndexes()));
	}, 180_000);
	afterAll(async () => {
		await getMongoose().connection.dropDatabase();
		await disconnectMongo();
	});
	beforeEach(async () => {
		await Promise.all(models.map((model) => model.deleteMany({})));
		await orders.create(
			Order.parse({
				id: 'ord_1',
				orderNumber: 'ST-2612-000071',
				userId: 'cus_1',
				currency: 'INR',
				lines: [
					{
						lineId: 'a',
						productId: 'p_a',
						title: { en: 'Maroon Temple Border Semi Crepe Saree' },
						sku: 'ST-a',
						quantity: 1,
						unitPriceINR: 1_850,
						unitPricePaid: 1_850,
						lineTotalINR: 1_850,
						lineTotalPaid: 1_850,
						held: true,
					},
				],
				subtotalINR: 1_850,
				subtotalPaid: 1_850,
				totalINR: 1_850,
				totalPaid: 1_850,
				status: 'awaiting_payment',
				channel: 'shop',
				holdUntil: '2026-12-23T05:10:00.000Z',
				buyer: { kind: 'person', customerId: 'cus_1', name: 'Priya Sharma' },
				addresses: { billing: address, delivery: address },
				shipsFromLocationId: 'loc_bar',
				balance: {
					goodsINR: 1_850,
					couponINR: 0,
					shippingINR: 0,
					totalINR: 1_850,
					paidINR: 0,
					dueINR: 1_850,
					paidAheadINR: 0,
				},
				createdAt: '2026-12-23T04:55:00.000Z',
			}),
			null,
		);
		await attempts.save(
			PaymentAttempt.parse({
				id: ATTEMPT_ID,
				orderId: 'ord_1',
				gateway: 'ccavenue',
				currency: 'INR',
				amountMinor: 185_000,
				amountINR: 1_850,
				state: 'pending',
				nextCheckAt: NOW.toISOString(),
				createdAt: '2026-12-23T04:55:00.000Z',
				updatedAt: '2026-12-23T04:55:00.000Z',
			}),
		);
	});

	/** Asks while the gateway still says `then`; its answer comes back once another copy has settled `now`. */
	const answeredLate = async (then: Partial<PaymentReport>): Promise<{ late: PaymentAttempt; bank: Bank }> => {
		const bank = new Bank();
		bank.says.set(ATTEMPT_ID, { state: 'captured' });
		const slow = new Bank();
		slow.says.set(ATTEMPT_ID, then);
		const said = slow.answer.bind(slow);
		const asked = await stored();
		slow.answer = async (id) => {
			const answer = await said(id);
			await copy(bank).settle(asked, undefined, NOW);
			return answer;
		};
		return { late: await copy(slow).settle(asked, undefined, NOW), bank };
	};

	it.each(['failed', 'cancelled', 'pending'] as const)('"%s" leaves a paid attempt paid', async (state) => {
		const { late, bank } = await answeredLate({ state, gatewayReference: null });
		expect((await orders.findById('ord_1'))?.status).toBe('placed');
		for (const attempt of [late, await stored()])
			expect(attempt).toMatchObject({
				state: 'captured',
				gatewayReference: `ref-${ATTEMPT_ID}`,
				nextCheckAt: null,
			});
		expect(await page(bank)).toBe('paid');
		// Nothing is left for the timed check to put right.
		await copy(bank).sweep(NEXT_DAY);
		expect(await page(bank)).toBe('paid');
	});

	describe('a final answer, when the server stops before the order has followed it', () => {
		const flagged = () =>
			OrderModel.updateOne(
				{ _id: 'ord_1' },
				{
					$set: {
						paymentReview: { attemptId: ATTEMPT_ID, reason: 'paymentNotFinal', at: NOW.toISOString() },
					},
				},
			);
		const order = async () => (await orders.findById('ord_1')) as Order;
		const bankSays = (state: PaymentReport['state']) => {
			const bank = new Bank();
			bank.says.set(ATTEMPT_ID, { state });
			return bank;
		};
		const asked = (bank: Bank) => stored().then((attempt) => copy(bank).settle(attempt, undefined, NOW));

		it('not paid: kept with the pieces that go back and the flag that comes off, or not at all', async () => {
			await flagged();
			const before = await order();
			const bank = bankSays('failed');
			vi.spyOn(stock, 'release').mockRejectedValueOnce(new Error('the server stopped'));
			await expect(asked(bank)).rejects.toThrow('the server stopped');
			expect(await stored()).toMatchObject({ state: 'pending' });
			expect(await order()).toMatchObject({ revision: before.revision, holdUntil: before.holdUntil });

			expect(await asked(bank)).toMatchObject({ state: 'failed', nextCheckAt: null });
			const after = await order();
			expect(after).toMatchObject({ status: 'awaiting_payment', holdUntil: null, paymentReview: null });
			expect(after.lines.map((line) => line.held)).toEqual([false]);
		});

		it('given back by the gateway itself: kept with the flag that comes off, or not at all', async () => {
			await flagged();
			const bank = bankSays('refunded');
			vi.spyOn(MongoAdminOrderRepository.prototype, 'update').mockRejectedValueOnce(
				new Error('the server stopped'),
			);
			await expect(asked(bank)).rejects.toThrow('the server stopped');
			expect(await stored()).toMatchObject({ state: 'pending' });
			expect((await order()).paymentReview).toMatchObject({ reason: 'paymentNotFinal' });

			expect(await asked(bank)).toMatchObject({ state: 'refunded', nextCheckAt: null });
			expect((await order()).paymentReview).toBeNull();
		});
	});

	it('"pending" leaves the refund of a payment that came after the order was cancelled', async () => {
		await OrderModel.updateOne({ _id: 'ord_1' }, { $set: { status: 'cancelled', holdUntil: null } });
		const { late, bank } = await answeredLate({ state: 'pending' });
		for (const attempt of [late, await stored()])
			expect(attempt).toMatchObject({ state: 'captured', refund: { outcome: 'accepted' }, nextCheckAt: null });
		expect(await page(bank)).toBe('refunded');
		await copy(bank).sweep(NEXT_DAY);
		expect(await new MongoOrderPaymentRepository().listByOrder('ord_1')).toHaveLength(1);
		expect(bank.refunds).toHaveLength(1);
		const refunds = (await orders.findById('ord_1'))?.history.filter(
			(row) => row.detail?.['outcome'] === 'unknown',
		);
		expect(refunds).toHaveLength(1);
	});
});
