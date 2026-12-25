import {
	CouponModel,
	CouponUseModel,
	InventoryLedgerModel,
	IssuedNumberModel,
	LocationStockModel,
	MongoAdminOrderRepository,
	MongoCouponRepository,
	MongoOrderPaymentRepository,
	MongoPaymentAttemptRepository,
	MongoStockMovement,
	OrderModel,
	PaymentModel,
	PaymentAttemptModel,
	PaymentRequestModel,
	ProductModel,
	ProductVariantModel,
	SequenceModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import { CheckoutPlace, Coupon, OrderPayment, type Order, type PaymentAttempt } from '@saha-textile/contracts';
import { replacedByNewerOrder } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { OrderStock } from '../src/admin-orders/order-stock';
import { LocationStockMovement } from '../src/infra/location-stock-movement';
import { cancelledAsUnpaid } from '../src/shop-checkout/shop-payments.service';
import { NOW, address, checkoutCopy, request, shopper, type World } from './checkout-copy';
import { Bank, paymentsCopy } from './payments-copy';

/**
 * A shopper goes back from the payment page, changes the address and pays again with the coupon their first order still
 * holds, on the real replica set: the real checkout, payments, order steps, coupon store, routing and stock. The
 * coupon may be used once; the bag holds two pieces and the shop has pieces to spare, so it is the coupon that two orders
 * can't share. With three pieces the first order holds both, and the new one still takes its place in one step.
 *
 * - the new order takes the first one's place in one step: the coupon and the pieces;
 * - pieces that went to someone else meanwhile stop it, and the first order stays as it was;
 * - two tabs doing it at once end with one order holding the use and the pieces;
 * - money that lands on the first order afterwards is given back, and the coupon has one use; the same when the money
 *   and the new order land at the same moment, whichever is first;
 * - money that lands on it after it was found unpaid: it goes ahead, and Pay names it;
 * - a first order that may already be paid is left alone, and Pay names it: paid while the gateway was asked, a bank
 *   still deciding, no answer from the gateway, a payment recorded on it, its own payment starting at this moment;
 * - an order staff made for the shopper is never cancelled by the shop.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/coupon-takeover-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_coupon_takeover';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const COUPON = 'cpn_welcome';
const CODE = 'WELCOME500';
const ASMA = 'cus_asma';
const VARIANT = 'var_1';
const PRODUCT = 'prd_1';
const PLACE = {
	id: 'loc_main',
	name: 'Main warehouse',
	active: true,
	warehouse: true,
	shipsOnline: true,
	createdAt: '2026-01-01T00:00:00.000Z',
	city: '',
	pin: '',
	stateCode: '19',
	gstRegistrationId: null,
};
/** Two minutes after the first Pay: the shopper is back, with the 15-minute hold still on. */
const BACK = new Date(NOW.getTime() + 2 * 60_000);

describe.skipIf(!hasMongoEnv())('a coupon follows the shopper’s new order (replica set)', () => {
	const coupons = new MongoCouponRepository();
	const orders = new MongoAdminOrderRepository();
	const attempts = new MongoPaymentAttemptRepository();
	const world: World = { unitPriceINR: 10_000, quantity: 2, deliveryINR: 200, coupon: null };
	let bank: Bank;
	/** The shop has this many pieces, on the product's row and on the shelf. */
	const pieces = async (count: number) => {
		await LocationStockModel.updateOne({}, { $set: { onHand: count } }).exec();
		await ProductVariantModel.updateOne({}, { $set: { 'stock.quantity': count } }).exec();
	};

	/** One API copy's order stock over the shared rows. */
	const stock = () => {
		const service = new OrderStock(
			new LocationStockMovement(new MongoStockMovement(), { list: async () => [PLACE] } as never),
			{
				listForProduct: async () => [{ id: VARIANT, isBaseVariant: true }],
				findById: async () => ProductVariantModel.findById(VARIANT).lean().exec(),
			} as never,
			{} as never,
		);
		Reflect.set(service, 'locations', { list: async () => [PLACE] });
		Reflect.set(service, 'routing', { get: async () => ({ mode: 'auto' }) });
		return service;
	};
	const payments = () => paymentsCopy({ bank, stock: stock(), coupons });
	const checkout = (paying = payments(), keeping = stock()) =>
		checkoutCopy(() => world, { onStart: () => undefined, coupons, stock: keeping, payments: paying });
	/** The shopper's page for one delivery city, priced now; `press` is its Pay, on a copy of its own. */
	const page = async (city: string, at = BACK, paying = payments(), keeping = stock()) => {
		const asked = request({
			couponCodes: [CODE],
			delivery: { kind: 'new', address: address(city), saveAs: null },
		});
		const shown = await checkout().quote(asked, shopper(ASMA), at);
		return () =>
			checkout(paying, keeping).place(
				CheckoutPlace.parse({
					...asked,
					expected: { total: shown.totals.total, walletTakes: 0 },
					seen: shown.seen,
					idempotencyKey: `shop-${city}-0123456789abcdef`,
				}),
				shopper(ASMA),
				'en',
				at,
			);
	};
	const pay = async (city: string, at = BACK) => (await page(city, at))();
	const stored = async (id: string) => (await orders.findById(id)) as Order;
	const attemptOf = async (orderId: string) => (await attempts.listByOrder(orderId)).at(-1) as PaymentAttempt;
	const uses = () => CouponUseModel.find({}).lean<Array<{ orderId: string; held: boolean }>>().exec();
	const reserved = async () =>
		(await LocationStockModel.findOne({}).lean<{ reserved: number }>().exec())?.reserved ?? 0;
	const refusal = (error: unknown) =>
		(
			error as { getResponse?: () => { issues?: Array<{ code: string; params?: Record<string, unknown> }> } }
		).getResponse?.().issues?.[0];
	const refused = async (press: Promise<unknown>) =>
		refusal(
			await press.then(
				() => null,
				(error: unknown) => error,
			),
		);
	/** The gateway tells the shop an attempt was paid, as its return or its notice does. */
	const paidLate = async (orderId: string, at = BACK) => {
		const attempt = await attemptOf(orderId);
		bank.says.set(attempt.id, { state: 'captured' });
		return payments().settle(attempt, undefined, at);
	};
	/** One use of the coupon, two pieces kept, and one order that isn't cancelled: the end of every case here. */
	const oneOrderHasBoth = async (orderId: string, held: boolean) => {
		expect(await uses()).toEqual([expect.objectContaining({ orderId, held })]);
		expect((await CouponModel.findById(COUPON).lean<{ usedCount: number }>().exec())?.usedCount).toBe(1);
		expect(await reserved()).toBe(2);
		expect(await OrderModel.countDocuments({ status: { $ne: 'cancelled' } })).toBe(1);
	};

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await getMongoose().connection.db?.dropDatabase();
		await Promise.all([
			OrderModel.syncIndexes(),
			IssuedNumberModel.syncIndexes(),
			LocationStockModel.syncIndexes(),
			CouponModel.syncIndexes(),
			CouponUseModel.syncIndexes(),
			PaymentModel.syncIndexes(),
			PaymentAttemptModel.syncIndexes(),
		]);
		for (const model of [
			InventoryLedgerModel,
			PaymentRequestModel,
			ProductModel,
			ProductVariantModel,
			SequenceModel,
		])
			await model.createCollection();
	}, 180_000);

	beforeEach(async () => {
		bank = new Bank();
		world.unitPriceINR = 10_000;
		await Promise.all(
			[
				CouponModel,
				CouponUseModel,
				InventoryLedgerModel,
				IssuedNumberModel,
				LocationStockModel,
				OrderModel,
				PaymentModel,
				PaymentAttemptModel,
				PaymentRequestModel,
				ProductModel,
				ProductVariantModel,
				SequenceModel,
			].map((model) => model.collection.deleteMany({})),
		);
		await coupons.save(
			Coupon.parse({
				id: COUPON,
				code: CODE,
				title: 'Welcome',
				kind: 'amountOff',
				value: 500,
				usesPerCustomer: 1,
				totalUses: 1,
			}),
			null,
		);
		await ProductModel.collection.insertOne({ _id: PRODUCT, title: { en: 'Kanjivaram saree' } } as never);
		await ProductVariantModel.collection.insertOne({
			_id: VARIANT,
			productId: PRODUCT,
			sku: 'KS-1',
			stock: { tracked: true, quantity: 5, held: 0, reserved: 0, offWebsite: 0 },
		} as never);
		await LocationStockModel.collection.insertOne({
			_id: `${VARIANT}:${PLACE.id}`,
			variantId: VARIANT,
			productId: PRODUCT,
			locationId: PLACE.id,
			onHand: 5,
			held: 0,
			reserved: 0,
			updatedAt: NOW.toISOString(),
		} as never);
	}, 120_000);

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it.each([
		['with pieces to spare', 5],
		['when the first order has its last pieces too', 3],
	])(
		'moves the coupon and the pieces to the new order in one step %s',
		{ timeout: 120_000 },
		async (_when, count) => {
			await pieces(count);
			const first = await pay('Kolkata', NOW);

			const second = await pay('Howrah');

			await oneOrderHasBoth(second.orderId, true);
			const earlier = await stored(first.orderId);
			expect(earlier).toMatchObject({ status: 'cancelled', holdUntil: null });
			expect(earlier.lines.every((line) => !line.held)).toBe(true);
			expect(replacedByNewerOrder(earlier)).toEqual({
				orderNumber: second.orderNumber,
				coupon: CODE,
				inRupees: false,
			});
			expect(cancelledAsUnpaid(earlier)).toBe(false);
			expect((await stored(second.orderId)).addresses?.delivery.city).toBe('Howrah');

			// The first request sent again names the order that has the coupon now.
			expect(await refused(pay('Kolkata', NOW))).toMatchObject({
				code: 'coupon_order_being_paid',
				params: { coupon: CODE, orderNumber: second.orderNumber },
			});
		},
	);

	it('leaves the first order as it was when the pieces went to someone else', { timeout: 120_000 }, async () => {
		const first = await pay('Kolkata', NOW);
		const press = await page('Howrah');
		// Stores sold the others and miscounted one: even with the first order's own, one is free.
		await pieces(1);

		expect(await refused(press())).toMatchObject({ code: 'out_of_stock' });
		expect((await stored(first.orderId)).status).toBe('awaiting_payment');
		await oneOrderHasBoth(first.orderId, true);

		// The price moves at that moment too: the shopper is still told the pieces are gone.
		const keeping = stock();
		const keep = keeping.reserve.bind(keeping);
		keeping.reserve = async (...args: Parameters<typeof keep>) => {
			world.unitPriceINR = 11_000;
			return keep(...args);
		};
		const pressed = await page('Siliguri', BACK, payments(), keeping);
		expect(await refused(pressed())).toMatchObject({ code: 'out_of_stock' });
		await oneOrderHasBoth(first.orderId, true);
	});

	it('ends with one order when two tabs do it at once', { timeout: 120_000 }, async () => {
		const first = await pay('Kolkata', NOW);
		const tabs = [await page('Howrah'), await page('Siliguri')];

		const two = await raceAtOnce(2, (index: number) => (tabs[index] as () => Promise<unknown>)());

		// A tab that lost its place is told which order has the coupon; none fails in any other way.
		for (const result of two)
			if (!result.ok) expect(refusal(result.error)).toMatchObject({ code: 'coupon_order_being_paid' });
		const open = await OrderModel.find({ status: 'awaiting_payment' }).lean<Array<{ _id: string }>>().exec();
		expect(open).toHaveLength(1);
		expect(open[0]?._id).not.toBe(first.orderId);
		await oneOrderHasBoth(open[0]?._id as string, true);
	});

	it('gives money that lands on the first order back, and counts one use', { timeout: 120_000 }, async () => {
		const first = await pay('Kolkata', NOW);
		const second = await pay('Howrah');

		// Its payment page was still open, and was paid; the gateway says so twice (the return and the notice).
		await paidLate(first.orderId);
		await paidLate(first.orderId);

		expect((await stored(first.orderId)).status).toBe('cancelled');
		expect(bank.refunds).toHaveLength(1);
		expect(await new MongoOrderPaymentRepository().listByOrder(first.orderId)).toHaveLength(1);
		await oneOrderHasBoth(second.orderId, true);

		// The new order is paid: the use is spent, once.
		await paidLate(second.orderId);
		expect((await stored(second.orderId)).status).toBe('placed');
		await oneOrderHasBoth(second.orderId, false);
	});

	it('keeps one use when the money and the new order land at once', { timeout: 120_000 }, async () => {
		const first = await pay('Kolkata', NOW);
		const press = await page('Howrah');
		const attempt = await attemptOf(first.orderId);
		// The bank says "only opened" to the new order's question and "paid" to the notice's, at the same moment.
		const told = payments();
		const notice = async () => {
			bank.says.set(attempt.id, { state: 'captured' });
			return told.settle(attempt, undefined, BACK);
		};

		const [money, order] = await raceAtOnce<unknown>(2, (index: number) => (index === 0 ? notice() : press()));

		expect(money?.ok).toBe(true);
		const earlier = await stored(first.orderId);
		if (order?.ok) {
			// The new order was first: the money went back.
			expect(earlier.status).toBe('cancelled');
			expect(bank.refunds).toHaveLength(1);
			await oneOrderHasBoth((order.value as { orderId: string }).orderId, true);
		} else {
			// The money was first: the first order goes ahead and nothing is charged for the new one. Pay names it; when
			// it was placed before Pay asked, its coupon is spent and its pieces are sold, and Pay says one of those.
			expect(earlier.status).toBe('placed');
			expect(bank.refunds).toEqual([]);
			expect(['coupon_order_being_paid', 'checkout_amount_changed', 'out_of_stock']).toContain(
				refusal(order?.error)?.code,
			);
			await oneOrderHasBoth(first.orderId, false);
		}
	});

	it('names the first order when its money lands after it was found unpaid', { timeout: 120_000 }, async () => {
		const first = await pay('Kolkata', NOW);
		// The gateway answers "only opened"; the money lands before the new order's transaction starts.
		const copy = payments();
		const judge = copy.earlier.bind(copy);
		let judged = 0;
		copy.earlier = async (orderId, now) => {
			const answer = await judge(orderId, now);
			judged += 1;
			if (judged === 1) await paidLate(first.orderId);
			return answer;
		};
		const press = await page('Howrah', BACK, copy);

		expect(await refused(press())).toMatchObject({
			code: 'coupon_order_being_paid',
			params: { coupon: CODE, orderNumber: first.orderNumber },
		});
		expect((await stored(first.orderId)).status).toBe('placed');
		await oneOrderHasBoth(first.orderId, false);
	});

	it.each([
		['the gateway says it is paid', { state: 'captured' as const }],
		['its bank is still deciding', { state: 'pending' as const }],
		['the gateway gives no answer', new Error('timeout')],
	])('leaves the first order alone when %s, and names it', { timeout: 120_000 }, async (_when, said) => {
		const first = await pay('Kolkata', NOW);
		const press = await page('Howrah');
		bank.says.set((await attemptOf(first.orderId)).id, said);

		expect(await refused(press())).toEqual(
			expect.objectContaining({
				code: 'coupon_order_being_paid',
				params: { coupon: CODE, orderNumber: first.orderNumber },
			}),
		);
		expect((await stored(first.orderId)).status).not.toBe('cancelled');
		await oneOrderHasBoth(first.orderId, !('state' in said && said.state === 'captured'));
	});

	it('leaves it alone with a payment recorded on it, or its own payment starting', { timeout: 120_000 }, async () => {
		const first = await pay('Kolkata', NOW);
		const press = await page('Howrah');
		const attempt = await attemptOf(first.orderId);
		await new MongoOrderPaymentRepository().save(
			OrderPayment.parse({
				id: 'pay_upi',
				orderId: first.orderId,
				method: 'upi',
				state: 'received',
				amountINR: 100,
				currency: 'INR',
				amount: 100,
				reference: null,
				gateway: null,
				paypal: null,
				collector: null,
				collectedBy: null,
				receivedOn: '2026-12-24',
				receiptNumber: 'RV/26-27/000999',
				note: null,
				proofMediaId: null,
				recordedBy: null,
				recordedAt: NOW.toISOString(),
			}),
		);
		expect(await refused(press())).toMatchObject({ code: 'coupon_order_being_paid' });

		// No attempt yet, and Pay pressed on it this minute: another tab is on its way to the gateway.
		await PaymentModel.collection.deleteMany({});
		await PaymentAttemptModel.collection.deleteMany({});
		expect((await payments().earlier(first.orderId, NOW)).kind).toBe('beingPaid');
		// Left like that for longer (the server stopped in between), it is free to replace.
		expect((await payments().earlier(first.orderId, BACK)).kind).toBe('free');
		await attempts.save(attempt);
		await oneOrderHasBoth(first.orderId, true);
	});

	it('never cancels an order staff made for the shopper', { timeout: 120_000 }, async () => {
		const first = await pay('Kolkata', NOW);
		const press = await page('Howrah');
		await OrderModel.updateOne({ _id: first.orderId }, { $set: { channel: 'admin' } }).exec();

		expect(await refused(press())).toMatchObject({
			code: 'coupon_on_waiting_order',
			params: { coupon: CODE, orderNumber: first.orderNumber },
		});
		expect((await stored(first.orderId)).status).toBe('awaiting_payment');
		await oneOrderHasBoth(first.orderId, true);
	});
});
