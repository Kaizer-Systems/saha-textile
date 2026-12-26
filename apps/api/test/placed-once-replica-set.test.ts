import {
	CouponModel,
	CouponUseModel,
	GiftCardEntryModel,
	GiftCardLotModel,
	GiftCardModel,
	MongoAdminOrderRepository,
	MongoCouponRepository,
	MongoGiftCardRepository,
	MongoOrderPaymentRepository,
	MongoPaymentAttemptRepository,
	MongoTransactionManager,
	OrderModel,
	PaymentAttemptModel,
	PaymentModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
	giftCardLineKeyStep,
} from '@saha-textile/adapters-db-mongo';
import { Coupon, Order, type OrderPayment, PaymentAttempt } from '@saha-textile/contracts';
import type { PaymentReport } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { spendCouponUses } from '../src/admin-orders/coupon-uses';
import { ShopPaymentsService } from '../src/shop-checkout/shop-payments.service';
import { giftCardHarness, giftOrder } from './gift-card-store';

/**
 * MC-11 and MC-12 (owner, 12 Dec 2026) on the real replica set, with every race started through `Promise.all` and
 * outside any session:
 *
 * - CCAvenue's return and its server notice settle one payment at the same moment: one payment, the bag cleared once,
 *   the coupon counted once (one use row), one gift card made, one card notice, one sale journal, one Order confirmed;
 * - two API copies issue one order's cards at the same moment: one card, one notice, one journal;
 * - the same with the order claim out of the way (a claim that ran out, a copy of the release before): the store's
 *   one-card-per-line key still leaves one card, and the issuer that lost returns that card without sending or booking.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/placed-once-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_placed_once';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const NOW = new Date('2026-12-12T05:00:00.000Z');
const HOLD = '2026-12-12T05:15:00.000Z';
const COUPON = 'cpn_puja';
const REFERENCE = '313012345678';

/** Gift cards on the real stores: the harness's service with the Mongo repositories and transactions in. */
function realGiftCards(orders: MongoAdminOrderRepository) {
	const made = giftCardHarness();
	Object.assign(made.service, {
		cards: new MongoGiftCardRepository(),
		tx: new MongoTransactionManager(),
		orders,
	});
	return made;
}

describe.skipIf(!hasMongoEnv())('once per order, raced on the replica set', () => {
	const orders = new MongoAdminOrderRepository();
	const attempts = new MongoPaymentAttemptRepository();
	const payments = new MongoOrderPaymentRepository();
	const coupons = new MongoCouponRepository();

	const models = [
		OrderModel,
		PaymentModel,
		PaymentAttemptModel,
		CouponModel,
		CouponUseModel,
		GiftCardModel,
		GiftCardLotModel,
		GiftCardEntryModel,
	] as unknown as Array<{ deleteMany(filter: object): Promise<unknown>; syncIndexes(): Promise<unknown> }>;

	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		await Promise.all(models.map((model) => model.syncIndexes()));
		// The release step builds the one-card-per-line key, as every release does.
		await giftCardLineKeyStep(() => NOW).run();
	}, 180_000);

	beforeEach(async () => {
		await Promise.all(models.map((model) => model.deleteMany({})));
	});

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it(
		'settles a payment whose return and server notice arrive together: every after-placing step runs once',
		{ timeout: 120_000 },
		async () => {
			await coupons.save(
				Coupon.parse({
					id: COUPON,
					code: 'PUJA10',
					title: 'Puja',
					kind: 'amountOff',
					value: 500,
					totalUses: 100,
				}),
				null,
			);
			const order = Order.parse({
				...giftOrder({ id: 'ord_race', status: 'awaiting_payment', paymentStatus: 'unpaid' }),
				holdUntil: HOLD,
				coupons: [
					{ couponId: COUPON, code: 'PUJA10', kind: 'amountOff', amountINR: 0, lines: [], combines: false },
				],
			});
			await orders.create(order, null);
			const attempt = await attempts.save(
				PaymentAttempt.parse({
					id: 'ST2612000001-1',
					orderId: 'ord_race',
					gateway: 'ccavenue',
					currency: 'INR',
					amountMinor: 500_000,
					amountINR: 5_000,
					state: 'pending',
					createdAt: NOW.toISOString(),
					updatedAt: NOW.toISOString(),
				}),
			);
			const report: PaymentReport = {
				gateway: 'ccavenue',
				attemptId: attempt.id,
				gatewayReference: REFERENCE,
				state: 'captured',
				amountMinor: 500_000,
				currency: 'INR',
				failureReason: null,
				auditRecord: {},
			};
			const ccavenue = {
				gateway: 'ccavenue' as const,
				verifyCallback: async () => report,
				fetchPaymentStatus: async () => report,
			};
			const told: string[] = [];
			const cartSaves: unknown[] = [];
			const cart = {
				id: 'cart_1',
				userId: 'cus_buyer',
				lines: [
					{ id: 'line_gc1', productId: 'gift-card', variationId: 'gcd_1' },
					{ id: 'c2', productId: 'p9', variationId: null },
				],
			};
			const adminOrders = {
				get: async (id: string) => (await orders.findById(id)) as Order,
				tell: async (before: Order, after: Order) => void told.push(`${before.status}→${after.status}`),
				// Places the order once its payments cover it, in the settle's own transaction, as AdminOrdersService does.
				settle: async (current: Order, revision: number, _actor: unknown, _at: string, context: unknown) => {
					const paid = (await payments.listByOrder(current.id))
						.filter((row: OrderPayment) => row.state === 'received')
						.reduce((sum: number, row: OrderPayment) => sum + row.amountINR, 0);
					const placed = current.status === 'awaiting_payment' && paid >= current.totalINR;
					const saved = await orders.update(
						{
							...current,
							status: placed ? 'placed' : current.status,
							paymentStatus: placed ? 'paid' : 'unpaid',
						},
						revision,
						context as never,
					);
					if (placed) await spendCouponUses(coupons, saved, context as never);
					return saved;
				},
			};
			const cards = realGiftCards(orders);
			const service = new ShopPaymentsService(
				adminOrders as never,
				{
					reserve: async () => undefined,
					release: async () => undefined,
					unavailableLines: async () => [],
				} as never,
				{ issue: async () => `RC/26-27/${Math.random().toString().slice(2, 8)}` } as never,
				{} as never,
				{} as never,
				{
					payments: { ccavenue: { returnUrl: 'https://api.test/return' } },
					media: { shopOrigin: 'https://shop.test' },
				} as never,
				{ inr: ccavenue, paypal: null } as never,
				orders,
				attempts,
				payments,
				{} as never,
				{
					findByUserId: async () => cart,
					save: async (next: typeof cart) => {
						cartSaves.push(next);
						return Object.assign(cart, next);
					},
				} as never,
				coupons,
				{} as never,
				new MongoTransactionManager(),
				null,
				null,
				null,
				null,
				null,
				null,
				null,
				null,
				cards.service,
			);

			// CCAvenue's return to the browser and its server notice (the round asking), at the same moment.
			const [fromReturn, fromNotice] = await Promise.all([
				service.ccavenueReturn({ encResp: 'x' }, NOW),
				service.settle(attempt, undefined, NOW),
			]);
			expect(fromReturn?.state).toBe('captured');
			expect(fromNotice.state).toBe('captured');

			expect(await PaymentModel.countDocuments({ orderId: 'ord_race' })).toBe(1);
			expect(await OrderModel.findById('ord_race').lean().exec()).toMatchObject({
				status: 'delivered',
				placedEffectsAt: NOW.toISOString(),
			});
			expect(cartSaves).toHaveLength(1);
			expect(cart.lines.map((line) => line.id)).toEqual(['c2']);
			expect((await CouponModel.findById(COUPON).lean<{ usedCount: number }>())?.usedCount).toBe(1);
			expect(await CouponUseModel.countDocuments({ couponId: COUPON })).toBe(1);
			expect(await GiftCardModel.countDocuments({ orderId: 'ord_race' })).toBe(1);
			expect(cards.notices.sendCard).toHaveBeenCalledTimes(1);
			expect(cards.books.giftCardSold).toHaveBeenCalledTimes(1);
			expect(await GiftCardEntryModel.countDocuments({ kind: 'sold', orderId: 'ord_race' })).toBe(1);
			expect(told).toEqual(['awaiting_payment→placed']);
		},
	);

	it(
		'issues one card when two API copies issue the same order at the same moment',
		{ timeout: 120_000 },
		async () => {
			await orders.create(Order.parse(giftOrder({ id: 'ord_two' })), null);
			const one = realGiftCards(orders);
			const two = realGiftCards(orders);
			const [first, second] = await Promise.all([
				one.service.issueForOrder('ord_two', NOW),
				two.service.issueForOrder('ord_two', NOW),
			]);
			// One copy held the order; the other found it claimed and left it.
			expect([first.length, second.length].sort()).toEqual([0, 1]);
			expect(await GiftCardModel.countDocuments({ orderId: 'ord_two' })).toBe(1);
			expect(one.notices.sendCard.mock.calls.length + two.notices.sendCard.mock.calls.length).toBe(1);
			expect(one.books.giftCardSold.mock.calls.length + two.books.giftCardSold.mock.calls.length).toBe(1);
			expect(await GiftCardEntryModel.countDocuments({ kind: 'sold', orderId: 'ord_two' })).toBe(1);
			const saved = (await orders.findById('ord_two')) as Order;
			expect(saved.giftCards?.[0]?.cardId).toBe([...first, ...second][0]?.id);
			// The claim was given back: the next round reaches the order (and finds nothing left to issue).
			expect(await orders.claimGiftCardIssue('ord_two', '2026-12-12T05:10:00.000Z', NOW.toISOString())).toBe(
				true,
			);
		},
	);

	it(
		'leaves one card by the store’s key when two issuers meet with the claim out of the way',
		{ timeout: 120_000 },
		async () => {
			await orders.create(Order.parse(giftOrder({ id: 'ord_key' })), null);
			const one = realGiftCards(orders);
			const two = realGiftCards(orders);
			// Each sees no claim (one that ran out, or a copy of the release before the claim existed).
			const open = Object.assign(new MongoAdminOrderRepository(), {
				claimGiftCardIssue: async () => true,
				releaseGiftCardIssue: async () => undefined,
			});
			for (const made of [one, two]) Object.assign(made.service, { orders: open });
			const [first, second] = await Promise.all([
				one.service.issueForOrder('ord_key', NOW),
				two.service.issueForOrder('ord_key', NOW),
			]);
			// Both answer with the same card: the one made.
			expect(first[0]?.id).toBeDefined();
			expect(second[0]?.id).toBe(first[0]?.id);
			expect(await GiftCardModel.countDocuments({ orderId: 'ord_key' })).toBe(1);
			expect(one.notices.sendCard.mock.calls.length + two.notices.sendCard.mock.calls.length).toBe(1);
			expect(one.books.giftCardSold.mock.calls.length + two.books.giftCardSold.mock.calls.length).toBe(1);
			expect(await GiftCardEntryModel.countDocuments({ kind: 'sold', orderId: 'ord_key' })).toBe(1);
			expect(await GiftCardLotModel.countDocuments({ 'source.orderId': 'ord_key' })).toBe(1);
		},
	);
});
