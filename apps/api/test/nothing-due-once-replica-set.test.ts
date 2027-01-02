import {
	CouponModel,
	CouponUseModel,
	MongoAdminOrderRepository,
	MongoCouponRepository,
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
} from '@saha-textile/adapters-db-mongo';
import { Coupon, Order, OrderPayment } from '@saha-textile/contracts';
import { derivePaymentStatus, isPlaceable, orderBalance } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { spendCouponUses } from '../src/admin-orders/coupon-uses';
import { ShopPaymentsService } from '../src/shop-checkout/shop-payments.service';

/**
 * An order with nothing left to pay is placed with no gateway step, once, on the real replica set. Every race is
 * started at one moment, each caller its own service as each API copy has its own, outside any session:
 *
 * - a coupon for the whole price with free delivery (no payment at all): eight presses place the order once, start no
 *   payment attempt, clear the bag once, count the coupon once and say "Order confirmed" once;
 * - the wallet paid it all: the same, by the same rule;
 * - something still due: nothing is written, and the order waits for its payment;
 * - a run after the first changes nothing.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/nothing-due-once-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_nothing_due';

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
const COUPON = 'cpn_whole_price';

const address = {
	fullName: 'Ananya Das',
	line1: '1 Road',
	city: 'Kolkata',
	postalCode: '700001',
	country: 'IN',
	countryCode: 'IN',
};

/** A shop order of one ₹2,500 saree, delivery free, waiting for payment, with `couponINR` taken off by its coupon. */
const order = (id: string, couponINR: number): Order =>
	Order.parse({
		id,
		orderNumber: `ST-2612-${id.slice(-6).padStart(6, '0')}`,
		userId: 'cus_1',
		currency: 'INR',
		locale: 'en',
		lines: [
			{
				lineId: 'line_saree',
				productId: 'p1',
				title: { en: 'Tant saree' },
				sku: 'SAR-1',
				quantity: 1,
				unitPriceINR: 2_500,
				unitPricePaid: 2_500,
				lineTotalINR: 2_500,
				lineTotalPaid: 2_500,
				couponINR,
				held: true,
			},
		],
		subtotalINR: 2_500,
		subtotalPaid: 2_500,
		totalINR: 2_500 - couponINR,
		totalPaid: 2_500 - couponINR,
		status: 'awaiting_payment',
		paymentStatus: 'unpaid',
		channel: 'shop',
		holdUntil: '2026-12-24T05:15:00.000Z',
		buyer: { kind: 'person', customerId: 'cus_1', name: 'Ananya Das' },
		addresses: { billing: address, delivery: address },
		coupons: couponINR
			? [
					{
						couponId: COUPON,
						code: 'WHOLE',
						kind: 'percentOff',
						amountINR: couponINR,
						lines: [],
						combines: false,
					},
				]
			: [],
		balance: orderBalance({
			lineTotalsINR: [2_500],
			couponINR,
			shippingINR: 0,
			payments: [],
			wholeRupees: true,
		}),
		wholeRupees: true,
		revision: 0,
		createdAt: NOW.toISOString(),
		updatedAt: NOW.toISOString(),
	});

describe.skipIf(!hasMongoEnv())('an order with nothing due is placed once (replica set)', () => {
	const orders = new MongoAdminOrderRepository();
	const payments = new MongoOrderPaymentRepository();
	const attempts = new MongoPaymentAttemptRepository();
	const coupons = new MongoCouponRepository();

	const models = [OrderModel, PaymentModel, PaymentAttemptModel, CouponModel, CouponUseModel] as unknown as Array<{
		deleteMany(filter: object): Promise<unknown>;
		syncIndexes(): Promise<unknown>;
	}>;

	/** What happened outside the database, across every copy of one race. */
	const seen = { told: [] as string[], cartSaves: 0, placings: 0, gatewayCalls: 0 };
	const cart = { id: 'cart_1', userId: 'cus_1', lines: [] as { id: string; productId: string }[] };

	/** The order's money by the real rules, read where the caller stands, as `AdminOrdersService.summary` reads it. */
	const summary = async (current: Order) => {
		const balance = orderBalance({
			lineTotalsINR: current.lines.map((line) => line.lineTotalINR),
			couponINR: current.balance?.couponINR ?? 0,
			shippingINR: current.balance?.shippingINR ?? 0,
			payments: await payments.listByOrder(current.id),
			wholeRupees: true,
		});
		const paymentStatus = derivePaymentStatus({
			balance,
			cashOnDelivery: false,
			onAccount: false,
			activeRequest: false,
			pendingAtBank: false,
		});
		return { balance, paymentStatus };
	};

	/** One API copy: its own service on the shared stores. */
	const copy = () =>
		new ShopPaymentsService(
			{
				get: async (id: string) => (await orders.findById(id)) as Order,
				tell: async (before: Order, after: Order) => void seen.told.push(`${before.status}→${after.status}`),
				summary,
				// Places an order whose money is placeable, by a write guarded by its revision, as the real settle does.
				settle: async (current: Order, revision: number, _actor: unknown, _at: string, context: unknown) => {
					const money = await summary(current);
					const place = current.status === 'awaiting_payment' && isPlaceable(money.paymentStatus);
					const saved = await orders.update(
						{ ...current, ...money, status: place ? 'placed' : current.status },
						revision,
						context as never,
					);
					// The order's coupon uses are spent in this same step.
					if (place) await spendCouponUses(coupons, saved, context as never);
					if (place) seen.placings += 1;
					return saved;
				},
			} as never,
			{ reserve: async () => undefined, release: async () => undefined } as never,
			{ issue: async () => 'RC/26-27/000001' } as never,
			{} as never,
			{} as never,
			{ payments: { ccavenue: { returnUrl: 'https://api.test/return' } }, media: { shopOrigin: null } } as never,
			{
				inr: {
					gateway: 'ccavenue',
					createPayment: async () => {
						seen.gatewayCalls += 1;
						throw new Error('no gateway is asked for an order with nothing due');
					},
				},
				paypal: null,
			} as never,
			orders,
			attempts,
			payments,
			{} as never,
			{
				findByUserId: async () => cart,
				save: async (next: typeof cart) => {
					seen.cartSaves += 1;
					return Object.assign(cart, next);
				},
			} as never,
			coupons,
			{} as never,
			new MongoTransactionManager(),
		);

	beforeAll(async () => {
		// Only the five collections this suite writes get their indexes: nothing here waits on the rest of the schema.
		await connectMongo({ autoIndex: false });
		await getMongoose().connection.db?.dropDatabase();
		await Promise.all(models.map((model) => model.syncIndexes()));
	}, 180_000);

	beforeEach(async () => {
		await Promise.all(models.map((model) => model.deleteMany({})));
		Object.assign(seen, { told: [], cartSaves: 0, placings: 0, gatewayCalls: 0 });
		cart.lines = [
			{ id: 'line_saree', productId: 'p1' },
			{ id: 'line_other', productId: 'p9' },
		];
		await coupons.save(
			Coupon.parse({
				id: COUPON,
				code: 'WHOLE',
				title: 'Whole price',
				kind: 'percentOff',
				value: 100,
				totalUses: 1,
			}),
			null,
		);
	});

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	const stored = async (id: string) => (await orders.findById(id)) as Order;
	/** The customer's wallet paid all of it, in the step that made it. */
	const fromTheWallet = (orderId: string) =>
		payments.save(
			OrderPayment.parse({
				id: `pay_${orderId}`,
				orderId,
				method: 'wallet',
				state: 'received',
				amountINR: 2_500,
				currency: 'INR',
				amount: 2_500,
				reference: 'wallet',
				receivedOn: '2026-12-24',
				recordedBy: null,
				recordedAt: NOW.toISOString(),
			}),
		);

	it(
		'places an order its coupon covers whole, once, when eight presses arrive together',
		{ timeout: 120_000 },
		async () => {
			const made = await orders.create(order('ord_free', 2_500), null);
			expect(made.balance).toMatchObject({ totalINR: 0, dueINR: 0, paidINR: 0 });

			const results = await raceAtOnce(8, () => copy().placeWhenNothingDue(made, NOW));
			expect(results.filter((result) => !result.ok)).toEqual([]);
			// Every press is answered the placed order, whichever of them placed it.
			for (const result of results) expect(result.ok && result.value.status).toBe('placed');

			const after = await stored('ord_free');
			expect(after).toMatchObject({ status: 'placed', paymentStatus: 'paid', holdUntil: null });
			expect(after.balance).toMatchObject({ totalINR: 0, dueINR: 0, paidINR: 0 });
			// Placed by one write; no payment, no attempt and no gateway call exist for it.
			expect(seen.placings).toBe(1);
			expect(await PaymentModel.countDocuments({ orderId: 'ord_free' })).toBe(0);
			expect(await PaymentAttemptModel.countDocuments({ orderId: 'ord_free' })).toBe(0);
			expect(seen.gatewayCalls).toBe(0);
			// The steps after placing ran once: the ordered line left the bag, the coupon counted once, one notice.
			expect(seen.cartSaves).toBe(1);
			expect(cart.lines.map((line) => line.id)).toEqual(['line_other']);
			expect(await CouponUseModel.countDocuments({ couponId: COUPON })).toBe(1);
			expect((await CouponModel.findById(COUPON).lean<{ usedCount: number }>())?.usedCount).toBe(1);
			expect(seen.told).toEqual(['awaiting_payment→placed']);

			// A press after it all changes nothing.
			const again = await copy().placeWhenNothingDue(made, NOW);
			expect(again.status).toBe('placed');
			expect(again.revision).toBe(after.revision);
			expect(seen.placings).toBe(1);
			expect(seen.cartSaves).toBe(1);
			expect(seen.told).toHaveLength(1);
			expect(await CouponUseModel.countDocuments({ couponId: COUPON })).toBe(1);
		},
	);

	it('places an order the wallet paid in full, once, by the same rule', { timeout: 120_000 }, async () => {
		const made = await orders.create(order('ord_wallet', 0), null);
		await fromTheWallet('ord_wallet');
		const results = await raceAtOnce(8, () => copy().placeWhenNothingDue(made, NOW));
		expect(results.filter((result) => !result.ok)).toEqual([]);
		const after = await stored('ord_wallet');
		expect(after).toMatchObject({ status: 'placed', paymentStatus: 'paid' });
		expect(after.balance).toMatchObject({ totalINR: 2_500, paidINR: 2_500, dueINR: 0 });
		expect(seen.placings).toBe(1);
		expect(seen.told).toEqual(['awaiting_payment→placed']);
		expect(await PaymentAttemptModel.countDocuments({ orderId: 'ord_wallet' })).toBe(0);
	});

	it(
		'places it at the end of its hold when the server stopped after Pay made it, its pieces still kept',
		{ timeout: 120_000 },
		async () => {
			await orders.create(order('ord_stopped', 0), null);
			await fromTheWallet('ord_stopped');
			await orders.create(order('ord_unpaid', 0), null);
			const rounds = await raceAtOnce(2, () => copy().sweep(new Date('2026-12-24T05:16:00.000Z')));
			expect(rounds.filter((round) => !round.ok)).toEqual([]);

			const placed = await stored('ord_stopped');
			expect(placed).toMatchObject({ status: 'placed', paymentStatus: 'paid', holdUntil: null });
			expect(placed.lines.map((line) => line.held)).toEqual([true]);
			expect(seen).toMatchObject({ placings: 1, told: ['awaiting_payment→placed'] });
			// One with something due lets its pieces go, as ever.
			const waiting = await stored('ord_unpaid');
			expect(waiting).toMatchObject({ status: 'awaiting_payment', holdUntil: null });
			expect(waiting.lines.map((line) => line.held)).toEqual([false]);
		},
	);

	it('never places an order whose pieces went back on sale', { timeout: 120_000 }, async () => {
		const gone = order('ord_gone', 0);
		const made = await orders.create(
			{ ...gone, lines: gone.lines.map((line) => ({ ...line, held: false })) },
			null,
		);
		await fromTheWallet('ord_gone');
		expect((await copy().placeWhenNothingDue(made, NOW)).status).toBe('awaiting_payment');
		expect(await stored('ord_gone')).toMatchObject({ status: 'awaiting_payment', revision: made.revision });
		expect(seen.placings).toBe(0);
	});

	it('leaves an order with something still due exactly as it is', { timeout: 120_000 }, async () => {
		// The coupon takes all but one rupee: ₹1 is due.
		const made = await orders.create(order('ord_due', 2_499), null);
		const results = await raceAtOnce(4, () => copy().placeWhenNothingDue(made, NOW));
		expect(results.filter((result) => !result.ok)).toEqual([]);
		for (const result of results) expect(result.ok && result.value.status).toBe('awaiting_payment');
		const after = await stored('ord_due');
		expect(after).toMatchObject({ status: 'awaiting_payment', revision: made.revision });
		expect(after.balance).toMatchObject({ totalINR: 1, dueINR: 1 });
		expect(seen).toMatchObject({ placings: 0, cartSaves: 0, told: [] });
		expect(await CouponUseModel.countDocuments({ couponId: COUPON })).toBe(0);
	});

	it('never places goods that have no price for nothing', { timeout: 120_000 }, async () => {
		const unpriced = Order.parse({
			...order('ord_unpriced', 0),
			lines: order('ord_unpriced', 0).lines.map((line) => ({
				...line,
				unitPriceINR: 0,
				unitPricePaid: 0,
				lineTotalINR: 0,
				lineTotalPaid: 0,
			})),
			subtotalINR: 0,
			subtotalPaid: 0,
			totalINR: 0,
			totalPaid: 0,
			balance: orderBalance({
				lineTotalsINR: [0],
				couponINR: 0,
				shippingINR: 0,
				payments: [],
				wholeRupees: true,
			}),
		});
		const made = await orders.create(unpriced, null);
		const answered = await copy().placeWhenNothingDue(made, NOW);
		expect(answered.status).toBe('awaiting_payment');
		// And no gateway is asked for a payment of nothing: Pay is refused with its own code.
		await expect(copy().start(made, 'en', NOW)).rejects.toMatchObject({
			response: { issues: [expect.objectContaining({ code: 'nothing_to_pay' })] },
		});
		expect(seen.gatewayCalls).toBe(0);
		expect(await PaymentAttemptModel.countDocuments({ orderId: 'ord_unpriced' })).toBe(0);
	});
});
