import {
	CouponModel,
	CouponUseModel,
	DATA_MIGRATIONS,
	IssuedNumberModel,
	MongoAdminOrderRepository,
	MongoCouponRepository,
	MongoTransactionManager,
	OrderModel,
	SequenceModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import { CheckoutPlace, Coupon, Order, OrderSettings } from '@saha-textile/contracts';
import { NOT_CONNECTED_EINVOICE, NOT_CONNECTED_EWAYBILL } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { letCouponUsesGo, spendCouponUses } from '../src/admin-orders/coupon-uses';
import { HOLDS, NOW, address, checkoutCopy, request, shopper, type World } from './checkout-copy';

/**
 * A coupon's use is taken with the order, spent when the order is placed and given back when it is cancelled, on the
 * real replica set: the real checkout and staff order services over the real order and coupon stores.
 *
 * - the last use of a coupon, taken by two shoppers' checkouts at once: one order at the coupon's price, the other
 *   Pay stops with the price as it is now;
 * - a once-per-customer coupon, two different checkouts of one shopper at once: one order, and the other Pay names it;
 * - Back and Pay again: the page still offers the coupon its own waiting order holds, and the order has one use;
 * - the hold ended: the use is free for another shopper, and the first order's Pay takes it again only if it is there;
 * - a payment that lands after the hold is counted, past the limit;
 * - staff cancelling the unpaid order from two API copies at once give the use back once; a paid order cancelled whole
 *   before dispatch gives it back too.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/coupon-uses-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_coupon_uses';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const COUPON = 'cpn_puja';
const CODE = 'PUJA500';
const LATE = new Date(NOW.getTime() + 60 * 60_000);
const ASMA = 'cus_asma';
const RIYA = 'cus_riya';

describe.skipIf(!hasMongoEnv())('a coupon use from Pay to the end of its order (replica set)', () => {
	const coupons = new MongoCouponRepository();
	const orders = new MongoAdminOrderRepository();
	const transactions = new MongoTransactionManager();
	let world: World;

	const checkout = () => checkoutCopy(() => world, { onStart: () => undefined, coupons });
	const withCoupon = (over: Record<string, unknown> = {}) => request({ couponCodes: [CODE], ...over });
	const pay = async (customer: string, key: string, over: Record<string, unknown> = {}, at = NOW) => {
		const shown = await checkout().quote(withCoupon(over), shopper(customer), at);
		return { shown, press: (now = at) => pressPay(customer, key, shown, over, now) };
	};
	const pressPay = (
		customer: string,
		key: string,
		shown: Awaited<ReturnType<ReturnType<typeof checkout>['quote']>>,
		over: Record<string, unknown> = {},
		now = NOW,
	) =>
		checkout().place(
			CheckoutPlace.parse({
				...withCoupon(over),
				expected: { total: shown.totals.total, walletTakes: 0 },
				seen: shown.seen,
				idempotencyKey: `shop-${key}-0123456789abcdef`,
			}),
			shopper(customer),
			'en',
			now,
		);
	const issueOf = (error: unknown) =>
		(
			error as { getResponse?: () => { issues?: Array<{ code: string; params?: Record<string, unknown> }> } }
		).getResponse?.().issues?.[0];
	const uses = () => CouponUseModel.find({}).lean<Array<{ orderId: string; held: boolean }>>().exec();
	const counted = async () => (await CouponModel.findById(COUPON).lean<{ usedCount: number }>().exec())?.usedCount;
	const limit = (over: Partial<Coupon>) =>
		coupons.save(
			Coupon.parse({ id: COUPON, code: CODE, title: 'Puja', kind: 'amountOff', value: 500, ...over }),
			null,
		);
	const stored = async (id: string) => (await orders.findById(id)) as Order;

	/** One copy of the staff side: the real order steps, over the same stores. */
	const staff = () => {
		const service = new AdminOrdersService(
			orders,
			{ listByOrder: async () => [] } as never,
			{ listByOrder: async () => [] } as never,
			{ listByOrder: async () => [], courierNames: async () => [] } as never,
			{ get: async () => OrderSettings.parse({}) } as never,
			{ findById: async () => null } as never,
			{ balance: async () => 0, append: async () => undefined } as never,
			NOT_CONNECTED_EINVOICE,
			NOT_CONNECTED_EWAYBILL,
			{} as never,
			{} as never,
			transactions,
			{ release: async () => undefined } as never,
		);
		Reflect.set(service, 'coupons', coupons);
		return service;
	};
	const cancel = (order: Order) =>
		staff().changeStatus(
			order.id,
			{
				to: 'cancelled',
				from: order.status,
				comment: null,
				shipped: null,
				delivered: null,
				cancel: { reason: 'customerAsked', note: null },
				revision: order.revision,
			} as never,
			{ id: 'adm_1', name: 'Staff' },
			NOW,
		);

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await getMongoose().connection.db?.dropDatabase();
		await Promise.all([
			OrderModel.syncIndexes(),
			IssuedNumberModel.syncIndexes(),
			CouponModel.syncIndexes(),
			CouponUseModel.syncIndexes(),
		]);
		await DATA_MIGRATIONS.find((step) => step.id.startsWith('0076-'))?.up();
		await getMongoose().connection.createCollection(HOLDS);
		await SequenceModel.createCollection();
	}, 180_000);

	beforeEach(async () => {
		await Promise.all([
			OrderModel.deleteMany({}),
			IssuedNumberModel.deleteMany({}),
			SequenceModel.deleteMany({}),
			CouponModel.deleteMany({}),
			CouponUseModel.deleteMany({}),
			getMongoose().connection.collection(HOLDS).deleteMany({}),
		]);
		world = { unitPriceINR: 10_000, quantity: 1, deliveryINR: 200, coupon: null };
	});

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it('gives the last use of a coupon to one of two checkouts pressed at once', { timeout: 120_000 }, async () => {
		await limit({ totalUses: 1 });
		const [asma, riya] = [await pay(ASMA, 'asma'), await pay(RIYA, 'riya')];
		expect([asma.shown.totals.total, riya.shown.totals.total]).toEqual([9_700, 9_700]);

		const two = await raceAtOnce(2, (index: number) => (index === 0 ? asma : riya).press());

		const won = two.filter((result) => result.ok);
		const lost = two.find((result) => !result.ok);
		expect(won).toHaveLength(1);
		// The other Pay charges nothing and shows the price as it is now, without the coupon.
		expect(issueOf(lost && !lost.ok && lost.error)).toMatchObject({
			code: 'checkout_amount_changed',
			params: { totalBefore: 9_700, totalAfter: 10_200 },
		});
		expect(await OrderModel.countDocuments({})).toBe(1);
		expect(await getMongoose().connection.collection(HOLDS).countDocuments({})).toBe(1);
		expect(await uses()).toEqual([expect.objectContaining({ held: true })]);
		expect(await counted()).toBe(1);
	});

	it('gives a once-per-customer coupon to one of two checkouts of one shopper', { timeout: 120_000 }, async () => {
		await limit({ usesPerCustomer: 1 });
		const home = await pay(ASMA, 'home');
		const office = await pay(ASMA, 'office', {
			delivery: { kind: 'new', address: address('Howrah'), saveAs: null },
		});

		const two = await raceAtOnce(2, (index: number) => (index === 0 ? home : office).press());

		const won = two.flatMap((result) => (result.ok ? [result.value] : []));
		const lost = two.find((result) => !result.ok);
		expect(won).toHaveLength(1);
		expect(issueOf(lost && !lost.ok && lost.error)).toMatchObject({
			code: 'coupon_order_being_paid',
			params: { coupon: CODE, orderNumber: won[0]?.orderNumber },
		});
		expect(await OrderModel.countDocuments({})).toBe(1);
		expect(await counted()).toBe(1);
	});

	it('still offers the coupon after Back, and Pay again keeps one use', { timeout: 60_000 }, async () => {
		await limit({ totalUses: 1, usesPerCustomer: 1 });
		const first = await pay(ASMA, 'first');
		const made = await first.press();

		const again = await pay(ASMA, 'again');
		expect(again.shown.seen).toBe(first.shown.seen);
		expect((await again.press()).orderId).toBe(made.orderId);
		expect(await uses()).toHaveLength(1);
		expect(await counted()).toBe(1);
		// Another shopper is not offered it while it is held.
		expect((await pay(RIYA, 'riya')).shown.totals.total).toBe(10_200);
	});

	it('frees the use when the hold ends, and takes it again only while it is free', { timeout: 60_000 }, async () => {
		await limit({ totalUses: 1 });
		const asma = await pay(ASMA, 'asma');
		const made = await asma.press();
		const letGo = async () => {
			const order = await stored(made.orderId);
			await transactions.withTransaction(async (context) => {
				await letCouponUsesGo(coupons, order, context);
				await orders.update(
					{ ...order, holdUntil: null, lines: order.lines.map((line) => ({ ...line, held: false })) },
					order.revision,
					context,
				);
			});
		};
		await letGo();
		expect(await counted()).toBe(0);

		// Pressed again while it is free: the same order takes its pieces and the use again.
		expect((await asma.press(LATE)).orderId).toBe(made.orderId);
		expect(await uses()).toEqual([expect.objectContaining({ orderId: made.orderId, held: true })]);

		// Let go again, and another shopper takes the last use: the first order's Pay shows today's price.
		await letGo();
		await (await pay(RIYA, 'riya', {}, LATE)).press();
		const refused = await asma.press(LATE).catch((error: unknown) => error);
		expect(issueOf(refused)).toMatchObject({ code: 'checkout_amount_changed', params: { totalAfter: 10_200 } });
		expect(await counted()).toBe(1);

		// Its earlier gateway page is paid after all: the money was taken at the coupon's price, so the use counts.
		const paid = await stored(made.orderId);
		await transactions.withTransaction((context) => spendCouponUses(coupons, paid, context));
		expect(await counted()).toBe(2);
		expect((await uses()).find((use) => use.orderId === made.orderId)).toMatchObject({ held: false });
	});

	it('gives the use back once when two copies cancel the unpaid order', { timeout: 120_000 }, async () => {
		await limit({ totalUses: 1, usesPerCustomer: 1 });
		const made = await (await pay(ASMA, 'asma')).press();
		const order = await stored(made.orderId);

		const two = await raceAtOnce(2, () => cancel(order));

		expect(two.filter((result) => result.ok)).toHaveLength(1);
		expect(await stored(made.orderId)).toMatchObject({ status: 'cancelled' });
		expect(await uses()).toEqual([]);
		expect(await counted()).toBe(0);
		// Free for its shopper again, on a new order for the same bag.
		const next = await pay(ASMA, 'next');
		expect(next.shown.totals.total).toBe(9_700);
		expect((await next.press()).orderId).not.toBe(made.orderId);
	});

	it('gives a paid order’s use back on a whole cancel before dispatch', { timeout: 60_000 }, async () => {
		await limit({ totalUses: 1 });
		const made = await (await pay(ASMA, 'asma')).press();
		const order = await stored(made.orderId);
		const placed = await transactions.withTransaction(async (context) => {
			const saved = await orders.update({ ...order, status: 'placed' }, order.revision, context);
			await spendCouponUses(coupons, saved, context);
			return saved;
		});
		expect(await uses()).toEqual([expect.objectContaining({ held: false })]);

		await cancel(placed);

		expect(await uses()).toEqual([]);
		expect(await counted()).toBe(0);
	});
});
