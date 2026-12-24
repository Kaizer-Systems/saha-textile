import {
	DATA_MIGRATIONS,
	IssuedNumberModel,
	MongoAdminOrderRepository,
	MongoDocumentNumberingRepository,
	MongoNumberAllocator,
	MongoTransactionManager,
	OrderModel,
	SequenceModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
	sessionFrom,
} from '@saha-textile/adapters-db-mongo';
import {
	CheckoutPlace,
	CheckoutRequest,
	Coupon,
	Order,
	OrderSettings,
	type CartViewLine,
} from '@saha-textile/contracts';
import {
	DuplicateOrderKeyError,
	LAW_YEARS,
	StaleRevisionError,
	type TransactionContext,
} from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { DocumentNumbersService } from '../src/orders-setup/document-numbers.service';
import { ShopCheckoutService } from '../src/shop-checkout/shop-checkout.service';
import { giftOrder } from './gift-card-store';

/**
 * Audit B-09, A-43 and the Place half of L-11, on the real replica set: one checkout makes one order, and Pay charges
 * only what the shopper saw.
 *
 * The checkout service here is the real one over the real order store, the real transaction manager and the real
 * order numbers. What it reads (the bag, the address check, delivery charges, the rate) is handed in, so a test can
 * change it between the page and Pay. Its hold on the pieces writes one row inside the order's own transaction, so a
 * transaction that is undone leaves no hold behind, exactly as the stock store's rows would not stay.
 *
 * - two Pay requests at once for one checkout, each with its own request key (two tabs, or two API copies): one
 *   order, one hold, and both are answered with that order;
 * - eight at once, each from its own copy of the service: still one order and one hold;
 * - Back and Pay again later: the order already waiting is used again;
 * - a price that rose, a quantity changed in another tab, a coupon that no longer applies or another delivery address
 *   since the page was priced: Pay is refused with `checkout_amount_changed`, and no order or hold is made;
 * - a Pay with no `seen` value is not a Pay the server reads at all;
 * - an order with nothing to pay (a coupon for the whole price, free delivery): two Pay requests at once make one
 *   order, placed with no gateway step, and a Pay of the same bag after it is placed, before its lines have left the
 *   bag, is answered with that order;
 * - the database itself refuses a second order with the same checkout key while the first stands, waiting for
 *   payment or placed, whoever asks (the key release step 0076 builds);
 * - once the first order is cancelled, the same checkout makes a new order;
 * - business details typed at Pay make another order than the personal one.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/checkout-one-order-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_s21_checkout';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const NOW = new Date('2026-12-24T06:00:00.000Z');
const HOLDS = 'checkout_race_holds';
const CUSTOMER = 'cus_s21_checkout';
const principal = { userId: CUSTOMER, sessionId: 's', audience: 'storefront' as const, role: null, permissions: [] };

/** What the service reads, as it is "now": a test changes it between the page and Pay. */
interface World {
	unitPriceINR: number;
	quantity: number;
	deliveryINR: number;
	coupon: { code: string; amountINR: number } | null;
}

const line = (world: World): CartViewLine => ({
	id: 'line_1',
	productId: 'prd_1',
	slug: 'kanjivaram-saree',
	title: 'Kanjivaram saree',
	image: null,
	sku: 'KS-1',
	variationId: null,
	variantLabel: null,
	quantity: world.quantity,
	soldBy: 'piece',
	shortestCutTenths: null,
	available: null,
	basePriceINR: world.unitPriceINR,
	unitPriceINR: world.unitPriceINR,
	mrpINR: null,
	lineTotalINR: world.unitPriceINR * world.quantity,
	options: [{ code: 'blouse', termCode: 'stitched', group: 'Blouse', value: 'Stitched', priceDeltaINR: 500 }],
	measurements: [{ code: 'bust', label: 'Bust', value: 34, unit: 'in' }],
	addons: [],
	problem: null,
	bundle: null,
	free: [],
	children: [],
	setHeading: null,
	setOnSale: false,
});

const address = (city = 'Kolkata') => ({
	fullName: 'Ananya Das',
	line1: '12 Lake Road',
	city,
	state: 'West Bengal',
	subdivisionCode: 'WB',
	postalCode: '700029',
	countryCode: 'IN',
	mobile: { countryCallingCode: '91', number: '9830012345' },
});

const request = (over: Record<string, unknown> = {}) =>
	CheckoutRequest.parse({
		delivery: { kind: 'new', address: address(), saveAs: null },
		billing: null,
		currency: 'INR',
		couponCodes: [],
		...over,
	});

describe.skipIf(!hasMongoEnv())('one checkout makes one order, raced on the replica set', () => {
	let world: World;
	let starts = 0;

	/** One copy of the API: its own checkout service over the one database. */
	const copy = () =>
		new ShopCheckoutService(
			{
				current: async () => ({
					id: 'cart_1',
					currency: 'INR',
					lines: [line(world)],
					subtotalINR: 0,
					count: 1,
				}),
			} as never,
			{
				// The address check's answer for an address in West Bengal, from the country data.
				check: async (input: ReturnType<typeof address>) => ({
					...input,
					line2: '',
					landmark: '',
					gstStateCode: '19',
					country: input.countryCode,
					altMobile: null,
				}),
				add: async () => undefined,
			} as never,
			{
				tryCart: async () => ({
					status: 'priced',
					zone: 'domestic',
					amountINR: world.deliveryINR,
					lines: [{ lineId: 'line_1', units: world.quantity, discounted: false, route: 'ruleSet' }],
					groups: [],
				}),
			} as never,
			{
				convert: async (_amount: number, code: string) => ({
					currency: code,
					rateFromINR: 1,
					markupPercent: 0,
				}),
				listForShop: async () => [{ code: 'INR' }],
			} as never,
			{
				factsFor: async () => [
					{
						facts: {
							categoryPaths: [['cat_saree']],
							currentSaleINR: null,
							regularSellingINR: world.unitPriceINR,
						},
					},
				],
			} as never,
			new DocumentNumbersService(
				new MongoDocumentNumberingRepository(),
				new MongoNumberAllocator(),
				{ ruleSetEntries: async () => [...LAW_YEARS.entries] },
				{ getProfile: async () => null },
				{ registrationIdAt: async () => null, home: async () => null },
				{ listForOrder: async () => [] },
			),
			{
				route: async (order: object) => ({ ...order, shipsFromLocationId: 'loc_main' }),
				// The hold: one row, written in the order's own transaction.
				reserve: async (order: { id: string }, _lines: unknown, _by: unknown, context: TransactionContext) => {
					await getMongoose()
						.connection.collection(HOLDS)
						.insertOne({ orderId: order.id }, { session: sessionFrom(context) });
				},
			} as never,
			{
				// Nothing left to pay places the order at once, by a write guarded by its revision, as the real service
				// does (`ShopPaymentsService.placeWhenNothingDue`). The bag here keeps its lines, as a real bag does
				// until the steps after placing take them out.
				placeWhenNothingDue: async (order: Order) => {
					if ((order.balance?.dueINR ?? 0) > 0) return order;
					const store = new MongoAdminOrderRepository();
					await store
						.update({ ...order, status: 'placed', paymentStatus: 'paid', holdUntil: null }, order.revision)
						.catch((error: unknown) => {
							// Another press placed it at this moment: its answer is this one's too.
							if (!(error instanceof StaleRevisionError)) throw error;
						});
					return (await store.findById(order.id)) as Order;
				},
				start: async () => {
					starts += 1;
					return { handoff: { kind: 'redirect', url: 'https://gateway.test/pay' } };
				},
			} as never,
			{
				findById: async () => ({ id: CUSTOMER, addresses: [], displayName: 'Ananya Das', email: null }),
			} as never,
			{
				findByCode: async (code: string) =>
					world.coupon && world.coupon.code === code
						? Coupon.parse({
								id: 'cpn_1',
								code,
								title: 'Welcome',
								kind: 'amountOff',
								value: world.coupon.amountINR,
								combines: false,
							})
						: null,
				usesBy: async () => 0,
			} as never,
			new MongoAdminOrderRepository(),
			{ get: async () => OrderSettings.parse({}) } as never,
			{ getSettings: async () => null } as never,
			new Map([
				['ccavenue', {}],
				['paypal', {}],
			]) as never,
			new MongoTransactionManager(),
		);

	/** Pay as the page sends it: the quote on screen gives `seen` and the figures; each press has its own request key. */
	const pressPay = async (shown: Awaited<ReturnType<ShopCheckoutService['quote']>>, key: string, over = {}) =>
		copy().place(
			CheckoutPlace.parse({
				...request(),
				expected: { total: shown.totals.total, walletTakes: 0 },
				seen: shown.seen,
				idempotencyKey: `shop-${key}-0123456789abcdef`,
				...over,
			}),
			principal,
			'en',
			NOW,
		);
	const refusalOf = (error: unknown) =>
		(error as { getResponse?: () => { issues?: Array<{ code?: string }> } }).getResponse?.().issues?.[0]?.code;
	const orders = () => OrderModel.find({}).lean().exec();
	const holds = () => getMongoose().connection.collection(HOLDS).countDocuments({});

	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		await Promise.all([OrderModel.syncIndexes(), IssuedNumberModel.syncIndexes()]);
		// One order per checkout is a guarded key: its release step builds it, as a release does.
		const oneOrderPerCheckout = DATA_MIGRATIONS.find((step) => step.id.startsWith('0076-'));
		expect(await oneOrderPerCheckout?.up()).toBe('one order per checkout: the key was built');
		// The collection exists before any transaction writes to it.
		await getMongoose().connection.createCollection(HOLDS);
	}, 180_000);

	beforeEach(async () => {
		await Promise.all([
			OrderModel.deleteMany({}),
			IssuedNumberModel.deleteMany({}),
			SequenceModel.deleteMany({}),
			getMongoose().connection.collection(HOLDS).deleteMany({}),
		]);
		world = { unitPriceINR: 10_000, quantity: 1, deliveryINR: 200, coupon: null };
		starts = 0;
	});

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it('makes one order and one hold when Pay is pressed in two tabs at once', { timeout: 60_000 }, async () => {
		const shown = await copy().quote(request(), principal, NOW);
		expect(shown.totals.total).toBe(10_200);

		const two = await raceAtOnce(2, (index: number) => pressPay(shown, `tab-${index}`));

		expect(two.map((result) => (result.ok ? 'ok' : refusalOf(result.error)))).toEqual(['ok', 'ok']);
		const answered = two.map((result) => (result.ok ? result.value.orderId : ''));
		expect(new Set(answered).size).toBe(1);
		const saved = await orders();
		expect(saved).toHaveLength(1);
		expect(saved[0]?._id).toBe(answered[0]);
		expect(saved[0]?.status).toBe('awaiting_payment');
		expect(await holds()).toBe(1);
		// Each press starts its own try at the gateway, on the one order.
		expect(starts).toBe(2);
	});

	it('makes one order and one hold when eight copies take the same Pay at once', { timeout: 120_000 }, async () => {
		const shown = await copy().quote(request(), principal, NOW);

		const eight = await raceAtOnce(8, (index: number) => pressPay(shown, `copy-${index}`));

		expect(eight.filter((result) => !result.ok).map((result) => refusalOf(result.error))).toEqual([]);
		expect(new Set(eight.map((result) => (result.ok ? result.value.orderId : ''))).size).toBe(1);
		expect(await orders()).toHaveLength(1);
		expect(await holds()).toBe(1);
	});

	it('uses the order already waiting when Pay is pressed again after Back', { timeout: 60_000 }, async () => {
		const shown = await copy().quote(request(), principal, NOW);
		const first = await pressPay(shown, 'first');
		// The page is priced again after Back: nothing changed, so it shows the same value.
		const again = await copy().quote(request(), principal, NOW);
		expect(again.seen).toBe(shown.seen);

		const second = await pressPay(again, 'second');

		expect(second.orderId).toBe(first.orderId);
		expect(await orders()).toHaveLength(1);
		expect(await holds()).toBe(1);
	});

	/** What changed between the page and Pay: in what the service reads, or in what the request asks for. */
	const changes: ReadonlyArray<readonly [string, (now: World) => void, Record<string, unknown>]> = [
		[
			'a price that rose',
			(now) => {
				now.unitPriceINR = 11_000;
			},
			{},
		],
		[
			'a quantity changed in another tab',
			(now) => {
				now.quantity = 2;
			},
			{},
		],
		[
			'a delivery charge that changed',
			(now) => {
				now.deliveryINR = 350;
			},
			{},
		],
		[
			'another delivery address than the page priced',
			() => undefined,
			{ delivery: { kind: 'new', address: address('Howrah'), saveAs: null } },
		],
	];

	it.each(changes)('charges nothing after %s', { timeout: 60_000 }, async (_name, change, over) => {
		const shown = await copy().quote(request(), principal, NOW);
		change(world);

		const refused = await pressPay(shown, 'changed', over).catch((error: unknown) => error);

		expect(refusalOf(refused)).toBe('checkout_amount_changed');
		expect(await orders()).toHaveLength(0);
		expect(await holds()).toBe(0);
		expect(starts).toBe(0);
	});

	it('charges nothing when a coupon the page showed no longer applies', { timeout: 60_000 }, async () => {
		world.coupon = { code: 'WELCOME', amountINR: 500 };
		const withCoupon = request({ couponCodes: ['WELCOME'] });
		const shown = await copy().quote(withCoupon, principal, NOW);
		expect(shown.totals.total).toBe(9_700);
		world.coupon = null;

		const refused = await pressPay(shown, 'coupon', { couponCodes: ['WELCOME'] }).catch((error: unknown) => error);

		expect(refusalOf(refused)).toBe('checkout_amount_changed');
		expect(await orders()).toHaveLength(0);
		expect(await holds()).toBe(0);
	});

	it('does not read a Pay that carries no seen value or no figures', () => {
		const body = { ...request(), idempotencyKey: 'shop-0123456789abcdef' };
		const valid = 'Nf3oGQ0qVbM1pXk8s2yZc7uHh4tLr9wE6aJdBnCiKxA';
		expect(CheckoutPlace.safeParse(body).success).toBe(false);
		expect(CheckoutPlace.safeParse({ ...body, seen: valid }).error?.issues[0]?.message).toBe(
			'checkout_expected_needed',
		);
		expect(
			CheckoutPlace.safeParse({ ...body, seen: valid, expected: { total: 10_200, walletTakes: 0 } }).success,
		).toBe(true);
	});

	/** A bag of one ₹10,000 saree, a coupon for its whole price and free delivery: nothing is left to pay. */
	const nothingToPay = () => {
		world = { unitPriceINR: 10_000, quantity: 1, deliveryINR: 0, coupon: { code: 'WHOLE', amountINR: 10_000 } };
		return { couponCodes: ['WHOLE'] };
	};

	it(
		'makes one order, placed with no gateway step, when Pay of an order with nothing to pay is pressed in two tabs at once',
		{ timeout: 60_000 },
		async () => {
			const free = nothingToPay();
			const shown = await copy().quote(request(free), principal, NOW);
			expect(shown.totals.total).toBe(0);

			const two = await raceAtOnce(2, (index: number) => pressPay(shown, `free-${index}`, free));

			expect(two.map((result) => (result.ok ? result.value.handoff.kind : refusalOf(result.error)))).toEqual([
				'none',
				'none',
			]);
			expect(new Set(two.map((result) => (result.ok ? result.value.orderId : ''))).size).toBe(1);
			const saved = await orders();
			expect(saved).toHaveLength(1);
			expect(saved[0]?.status).toBe('placed');
			expect(await holds()).toBe(1);
			expect(starts).toBe(0);
		},
	);

	it(
		'answers a Pay of the same bag with the order already placed with nothing to pay, before its lines leave the bag',
		{ timeout: 60_000 },
		async () => {
			const free = nothingToPay();
			const shown = await copy().quote(request(free), principal, NOW);
			const first = await pressPay(shown, 'first', free);
			expect(first.handoff.kind).toBe('none');
			expect((await orders())[0]?.status).toBe('placed');

			// Another tab, still showing the bag: its lines have not left it yet.
			const second = await pressPay(shown, 'second-tab', free);

			expect(second).toEqual(first);
			expect(await orders()).toHaveLength(1);
			expect(await holds()).toBe(1);
			expect(starts).toBe(0);
		},
	);

	it('is refused by the database: a second order with the same checkout key while the first stands', async () => {
		const store = new MongoAdminOrderRepository();
		const waiting = (id: string, orderNumber: string): Order =>
			Order.parse({ ...giftOrder({ id }), orderNumber, giftCards: [], status: 'awaiting_payment' });
		await store.create(waiting('ord_key_1', 'ST-2612-000001'), 'request-1', undefined, {
			checkoutKey: 'checkout-a',
		});
		const secondOf = () =>
			store
				.create(waiting('ord_key_2', 'ST-2612-000002'), 'request-2', undefined, { checkoutKey: 'checkout-a' })
				.catch((error: unknown) => error);

		const second = await secondOf();

		expect(second).toBeInstanceOf(DuplicateOrderKeyError);
		expect((second as DuplicateOrderKeyError).key).toBe('checkoutKey');
		expect((await store.findByCheckoutKey('checkout-a'))?.id).toBe('ord_key_1');
		// Placed (with nothing to pay, or paid): it still holds its checkout.
		await OrderModel.updateOne({ _id: 'ord_key_1' }, { $set: { status: 'placed' } });
		expect(await secondOf()).toBeInstanceOf(DuplicateOrderKeyError);
		expect((await store.findByCheckoutKey('checkout-a'))?.id).toBe('ord_key_1');
		// Another checkout, and orders with no checkout key at all (staff made them), are not held back.
		await store.create(waiting('ord_key_3', 'ST-2612-000003'), 'request-3', undefined, {
			checkoutKey: 'checkout-b',
		});
		await store.create(waiting('ord_key_4', 'ST-2612-000004'), null);
		await store.create(waiting('ord_key_5', 'ST-2612-000005'), null);
		expect(await orders()).toHaveLength(4);
		// Cancelled: the checkout is free again.
		await OrderModel.updateOne({ _id: 'ord_key_1' }, { $set: { status: 'cancelled' } });
		expect(await store.findByCheckoutKey('checkout-a')).toBeNull();
		expect(await secondOf()).toMatchObject({ id: 'ord_key_2' });
		expect((await store.findByCheckoutKey('checkout-a'))?.id).toBe('ord_key_2');
	});

	it(
		'answers with the placed order while it stands, and makes a new order for the same checkout once it is cancelled',
		{ timeout: 60_000 },
		async () => {
			const shown = await copy().quote(request(), principal, NOW);
			const first = await pressPay(shown, 'first');
			await OrderModel.updateOne({ _id: first.orderId }, { $set: { status: 'placed' } });

			const placed = await pressPay(shown, 'second');

			expect(placed).toEqual({
				orderId: first.orderId,
				orderNumber: first.orderNumber,
				handoff: { kind: 'none' },
			});
			expect(await orders()).toHaveLength(1);

			await OrderModel.updateOne({ _id: first.orderId }, { $set: { status: 'cancelled' } });

			const third = await pressPay(shown, 'third');

			expect(third.orderId).not.toBe(first.orderId);
			expect(await orders()).toHaveLength(2);
		},
	);

	it('makes another order for a business than for the person', { timeout: 60_000 }, async () => {
		const shown = await copy().quote(request(), principal, NOW);
		const personal = await pressPay(shown, 'personal');

		const business = await pressPay(shown, 'business', {
			buyer: { kind: 'business', businessName: 'Das Sarees', gstin: null, taxId: null },
		});

		expect(business.orderId).not.toBe(personal.orderId);
		expect(await orders()).toHaveLength(2);
	});
});
