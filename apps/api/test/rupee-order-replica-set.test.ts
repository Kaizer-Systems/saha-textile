import {
	CouponModel,
	CouponUseModel,
	CustomerWalletModel,
	InventoryLedgerModel,
	IssuedNumberModel,
	LocationStockModel,
	MongoAdminOrderRepository,
	MongoCouponRepository,
	MongoDocumentNumberingRepository,
	MongoNumberAllocator,
	MongoOrderPaymentRepository,
	MongoPaymentRequestRepository,
	MongoStockMovement,
	MongoTransactionManager,
	MongoWalletRepository,
	OrderModel,
	PaymentModel,
	PaymentRequestModel,
	ProductModel,
	ProductVariantModel,
	RefundVoucherModel,
	SequenceModel,
	WalletEntryModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import { Coupon, Order, OrderSettings } from '@saha-textile/contracts';
import {
	LAW_YEARS,
	foreignAmountFromINR,
	inOrderCurrency,
	orderRate,
	replacedByNewerOrder,
	type PaymentRequestStatusReport,
} from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import type { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { OrderStock } from '../src/admin-orders/order-stock';
import { PaymentRequestsService } from '../src/admin-orders/payment-requests.service';
import { RupeeOrderService } from '../src/admin-orders/rupee-order.service';
import type { GiftCardsService } from '../src/gift-cards/gift-cards.service';
import { LocationStockMovement } from '../src/infra/location-stock-movement';
import { DocumentNumbersService } from '../src/orders-setup/document-numbers.service';
import { WalletService } from '../src/wallet/wallet.service';
import { Bank, paymentsCopy } from './payments-copy';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

/**
 * "Switch to ₹" in the admin, on the real replica set (owner, 25 Dec 2026: "Cancel it and make a new ₹ order"): the real
 * order steps, stock, coupon store, order numbers, payment requests, refund vouchers and wallet. The order is two sarees at
 * ₹10,000 with ₹200 delivery and a coupon of ₹500 that may be used once, in pounds at £1 = ₹114.37 with PayPal's 6%, for a
 * customer billed in India. The shop has exactly two of the saree.
 *
 * - one rupee order stands, for the same rupees; the pieces and the coupon are used once; both histories name each other;
 * - the first order's link stops with it, and money that still lands on it goes back once, in full;
 * - a link paid a moment ago is found out first, and the order stays as it is;
 * - two presses at once make one order;
 * - refused, nothing is changed.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/rupee-order-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_rupee_order';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const ORDER = 'ord_pounds';
const NUMBER = 'ST-2612-000001';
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
const NOW = new Date('2026-12-25T06:00:00.000Z');
const LATER = new Date(NOW.getTime() + 60 * 60_000);
const STAFF = { id: 'adm_1', name: 'Ritu' };
const COUPON = 'cpn_welcome';
const POUND = { rateFromINR: 1 / 114.37, markupPercent: 6 };
const pounds = (inr: number) => foreignAmountFromINR(inr, POUND.rateFromINR, POUND.markupPercent);
/** Goods 20,000 less the coupon's 500, delivery 200. */
const TOTAL = 19_700;

const LINE = {
	lineId: 'l1',
	productId: PRODUCT,
	variationId: VARIANT,
	title: { en: 'Kanjivaram saree' },
	sku: 'KS-1',
	quantity: 2,
	unitPriceINR: 10_000,
	unitPricePaid: pounds(10_000),
	lineTotalINR: 20_000,
	lineTotalPaid: pounds(20_000),
	couponINR: 500,
	locationId: 'loc_main',
	held: true,
};
const ADDRESS = {
	fullName: 'Asma Khatun',
	line1: '12 Lake Road',
	line2: '',
	landmark: '',
	city: 'Kolkata',
	state: 'West Bengal',
	subdivisionCode: 'WB',
	postalCode: '700029',
	countryCode: 'IN',
	country: 'IN',
	gstStateCode: '19',
	mobile: { countryCallingCode: '91', number: '9830012345' },
	altMobile: null,
};
const poundOrder = (over: Record<string, unknown> = {}): Order =>
	Order.parse({
		id: ORDER,
		orderNumber: NUMBER,
		userId: ASMA,
		currency: 'GBP',
		locale: 'en',
		channel: 'admin',
		createdBy: 'adm_9',
		status: 'awaiting_payment',
		statusTimeline: [{ status: 'awaiting_payment', at: NOW.toISOString() }],
		shipsFromLocationId: 'loc_main',
		buyer: {
			kind: 'person',
			customerId: ASMA,
			name: 'Asma Khatun',
			email: 'asma@example.test',
			mobile: { countryCallingCode: '91', number: '9830012345' },
		},
		addresses: {
			billing: ADDRESS,
			delivery: ADDRESS,
			billingSameAsDelivery: true,
			invoice: { source: 'billing', needed: false },
		},
		currencyRecord: {
			code: 'GBP',
			...POUND,
			inrPerUnit: 114.37,
			source: 'fetch',
			rateSetAt: null,
			pricedAt: NOW.toISOString(),
		},
		lines: [LINE],
		coupons: [
			{
				couponId: COUPON,
				code: 'WELCOME500',
				kind: 'amountOff',
				amountINR: 500,
				lines: [],
				combines: false,
				value: 500,
			},
		],
		subtotalINR: 20_000,
		subtotalPaid: pounds(20_000),
		shipping: { value: pounds(200), currency: 'GBP', chargeINR: 200, zone: 'domestic', deliveryCountry: 'IN' },
		totalINR: TOTAL,
		totalPaid: pounds(TOTAL),
		balance: {
			goodsINR: 20_000,
			couponINR: 500,
			shippingINR: 200,
			totalINR: TOTAL,
			paidINR: 0,
			dueINR: TOTAL,
			paidAheadINR: 0,
		},
		wholeRupees: true,
		placedWith: 'paymentLink',
		createdAt: NOW.toISOString(),
		...over,
	});

describe.skipIf(!hasMongoEnv())('an unpaid order in pounds is made again in rupees (replica set)', () => {
	const orders = new MongoAdminOrderRepository();
	const paid = new MongoOrderPaymentRepository();
	const requests = new MongoPaymentRequestRepository();
	const coupons = new MongoCouponRepository();
	const wallets = new MongoWalletRepository();
	/** PayPal's side, one for every copy: what it made, what it stopped, what it was paid. */
	const paypal = {
		made: new Map<string, number>(),
		stopped: [] as string[],
		paid: new Set<string>(),
		down: false,
	};
	const reportOf = (id: string): PaymentRequestStatusReport => ({
		gatewayRequestId: id,
		state: paypal.paid.has(id) ? 'paid' : paypal.stopped.includes(id) ? 'cancelled' : 'open',
		payments: paypal.paid.has(id)
			? [
					{
						gatewayReference: `CAP-${id}`,
						amountMinor: paypal.made.get(id) as number,
						currency: 'GBP',
						at: NOW.toISOString(),
						method: 'PayPal',
					},
				]
			: [],
		auditRecord: {},
	});
	const askPaypal = <T>(answer: () => T) => {
		if (paypal.down) throw new Error('PayPal does not answer');
		return answer();
	};
	const port = {
		gateway: 'paypal',
		stopsRequests: true,
		requestReach: () => ({ email: true, sms: false, needs: 'email' }),
		createPaymentRequest: async ({ amountMinor }: { amountMinor: number }) => {
			const id = `INV2-${paypal.made.size + 1}`;
			paypal.made.set(id, amountMinor);
			return { gatewayRequestId: id, url: `https://paypal.test/${id}`, auditRecord: {} };
		},
		fetchPaymentRequestStatus: async (id: string) => askPaypal(() => reportOf(id)),
		cancelPaymentRequest: async (id: string) => askPaypal(() => void paypal.stopped.push(id)),
	};

	/** One API copy: its own services over the one database and the one gateway. */
	const copy = () => {
		const stock = new OrderStock(
			new LocationStockMovement(new MongoStockMovement(), { list: async () => [PLACE] } as never),
			{
				listForProduct: async () => [{ id: VARIANT, isBaseVariant: true }],
				findById: async () => ProductVariantModel.findById(VARIANT).lean().exec(),
			} as never,
			{} as never,
		);
		Reflect.set(stock, 'locations', { list: async () => [PLACE] });
		Reflect.set(stock, 'routing', { get: async () => ({ mode: 'auto' }) });
		const shop = paymentsCopy({
			bank: new Bank(),
			stock,
			coupons,
			balances: {
				wallet: new WalletService(wallets),
				giftCards: { undoFor: async () => null } as unknown as GiftCardsService,
			},
		});
		const steps = Reflect.get(shop, 'orders') as AdminOrdersService;
		const refunds: unknown = Reflect.get(shop, 'refundVouchers');
		const links = new PaymentRequestsService(
			steps,
			{
				childNumber: async (_kind: string, number: string, n: number) => `${number}/Q${n}`,
				issue: async () => `RC/26-27/${Math.random().toString(36).slice(2)}`,
			} as never,
			requests,
			paid,
			{ get: async () => OrderSettings.parse({}) } as never,
			{ get: async () => null } as never,
			new Map([
				['paypal', port],
				['ccavenue', { ...port, gateway: 'ccavenue' }],
			]) as never,
			new MongoTransactionManager(),
			{
				media: { shopOrigin: 'https://shop.test' },
				cookies: { csrfSecret: 'unit-test-token-key' },
				jwt: { refreshSecret: 'unit-test-refresh-key' },
			} as never,
			{} as never,
			null,
			null,
			null,
			{ get: () => refunds } as never,
		);
		const numbers = new DocumentNumbersService(
			new MongoDocumentNumberingRepository(),
			new MongoNumberAllocator(),
			{ ruleSetEntries: async () => [...LAW_YEARS.entries] },
			{ getProfile: async () => null },
			{ registrationIdAt: async () => null, home: async () => null },
			{ listForOrder: async () => [] },
		);
		const rupees = new RupeeOrderService(orders, paid, requests, coupons, numbers, stock, steps, links);
		return { steps, links, rupees, stock, numbers };
	};

	const stored = async (id = ORDER) => (await orders.findById(id)) as Order;
	const press = async (one = copy(), actor: Parameters<RupeeOrderService['switch']>[2] = STAFF) =>
		(await one.rupees.switch(ORDER, { revision: (await stored()).revision }, actor, NOW)).order;
	const refused = async (work: Promise<unknown>) =>
		work.then(
			() => 'not refused',
			(error: { getResponse?: () => { issues?: Array<{ code: string }> } }) =>
				error.getResponse?.().issues?.[0]?.code ?? error,
		);
	const reserved = async () =>
		(await LocationStockModel.findOne({}).lean<{ reserved: number }>().exec())?.reserved ?? 0;
	const all = async () => {
		const rows = await OrderModel.find({}).lean<Array<{ _id: string }>>().exec();
		return Promise.all(rows.map((row) => stored(row._id)));
	};
	/** The order, saved with its pieces held and its coupon taken, as Create order saves it. */
	const placed = async (over: Record<string, unknown> = {}) => {
		const order = poundOrder(over);
		await new MongoTransactionManager().withTransaction(async (context) => {
			await copy().stock.reserve(order, order.lines, 'adm_9', context, NOW.toISOString(), {
				guardLocation: true,
			});
			await orders.create(order, 'create-0123456789', context);
			await coupons.recordUse(COUPON, `customer:${ASMA}`, ORDER, context, true);
		});
	};
	const sendLink = async (one = copy()) =>
		one.links.create(ORDER, { amountINR: TOTAL, revision: (await stored()).revision }, STAFF, NOW);
	/** Nothing was changed by a refused press: the one order, its pieces, its coupon. */
	const untouched = async () => {
		expect((await all()).map((order) => [order.id, order.status])).toEqual([[ORDER, (await stored()).status]]);
		expect((await stored()).status).not.toBe('cancelled');
		expect(await reserved()).toBe(2);
	};

	const models = [
		CouponModel,
		CouponUseModel,
		CustomerWalletModel,
		InventoryLedgerModel,
		IssuedNumberModel,
		LocationStockModel,
		OrderModel,
		PaymentModel,
		PaymentRequestModel,
		ProductModel,
		ProductVariantModel,
		RefundVoucherModel,
		SequenceModel,
		WalletEntryModel,
	];

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await getMongoose().connection.db?.dropDatabase();
		for (const model of models) await model.createCollection();
		for (const model of [
			OrderModel,
			IssuedNumberModel,
			LocationStockModel,
			PaymentModel,
			PaymentRequestModel,
			RefundVoucherModel,
			WalletEntryModel,
			CouponUseModel,
		])
			await model.syncIndexes();
	}, 60_000);

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	});
	beforeEach(async () => {
		Object.assign(paypal, { made: new Map(), stopped: [], paid: new Set(), down: false });
		await Promise.all(models.map((model) => model.collection.deleteMany({})));
		await ProductModel.collection.insertOne({ _id: PRODUCT, title: { en: 'Kanjivaram saree' } } as never);
		await ProductVariantModel.collection.insertOne({
			_id: VARIANT,
			productId: PRODUCT,
			sku: 'KS-1',
			stock: { tracked: true, quantity: 2, held: 0, reserved: 0, offWebsite: 0 },
		} as never);
		await LocationStockModel.collection.insertOne({
			_id: `${VARIANT}:${PLACE.id}`,
			variantId: VARIANT,
			productId: PRODUCT,
			locationId: PLACE.id,
			onHand: 2,
			held: 0,
			reserved: 0,
			updatedAt: NOW.toISOString(),
		} as never);
		await CustomerWalletModel.create({ _id: ASMA, balancePaise: 0, heldPaise: 0 });
		await coupons.save(
			Coupon.parse({
				id: COUPON,
				code: 'WELCOME500',
				title: 'Welcome',
				kind: 'amountOff',
				value: 500,
				usesPerCustomer: 1,
				totalUses: 1,
			}),
			null,
		);
	}, 60_000);

	/** One rupee order in the first one's place: the same rupees, the only two sarees and the coupon's one use, each once. */
	const madeOnce = async () => {
		const rows = await all();
		expect(rows).toHaveLength(2);
		const first = rows.find((order) => order.id === ORDER) as Order;
		const second = rows.find((order) => order.id !== ORDER) as Order;
		expect(second).toMatchObject({
			userId: ASMA,
			currency: 'INR',
			currencyRecord: { code: 'INR', rateFromINR: 1, markupPercent: 0 },
			channel: 'admin',
			createdBy: STAFF.id,
			shipsFromLocationId: 'loc_main',
			buyer: first.buyer,
			addresses: first.addresses,
			subtotalINR: 20_000,
			subtotalPaid: 20_000,
			shipping: { value: 200, currency: 'INR', chargeINR: 200 },
			totalINR: TOTAL,
			totalPaid: TOTAL,
			balance: { goodsINR: 20_000, couponINR: 500, shippingINR: 200, totalINR: TOTAL, paidINR: 0, dueINR: TOTAL },
			paymentStatus: 'unpaid',
			wholeRupees: true,
			lines: [
				{ sku: 'KS-1', quantity: 2, unitPricePaid: 10_000, lineTotalPaid: 20_000, couponINR: 500, held: true },
			],
		});
		expect(inOrderCurrency(second)(TOTAL)).toBe(TOTAL);
		expect(first).toMatchObject({
			status: 'cancelled',
			closedAt: NOW.toISOString(),
			// What the first order said in pounds is never rewritten.
			currency: 'GBP',
			totalPaid: pounds(TOTAL),
			balance: { dueINR: 0 },
			lines: [{ held: false }],
		});
		expect(orderRate(first)).toEqual(POUND);
		expect(await reserved()).toBe(2);
		expect(await CouponUseModel.find({}).lean().exec()).toEqual([
			expect.objectContaining({ orderId: second.id, held: true }),
		]);
		expect((await CouponModel.findById(COUPON).lean<{ usedCount: number }>().exec())?.usedCount).toBe(1);
		expect(replacedByNewerOrder(first)).toMatchObject({ orderNumber: second.orderNumber });
		expect(first.history.at(-1)).toMatchObject({
			by: STAFF.id,
			to: 'cancelled',
			messages: [],
			detail: { reason: 'paymentNotReceived', replacedBy: second.orderNumber, inRupees: true },
		});
		expect(second.history).toEqual([
			expect.objectContaining({
				kind: 'created',
				by: STAFF.id,
				detail: expect.objectContaining({ replaces: NUMBER }),
			}),
		]);
		return { first, second };
	};

	it('makes the same order in rupees, and the new link asks for them', async () => {
		await placed();
		const answer = await press();
		const { second } = await madeOnce();
		expect(answer.id).toBe(second.id);
		expect(second).toMatchObject({ status: 'awaiting_payment', placedWith: 'paymentLink', openedAt: null });

		const link = await copy().links.create(second.id, { amountINR: TOTAL, revision: second.revision }, STAFF, NOW);
		expect(link).toMatchObject({ gateway: 'ccavenue', currency: 'INR', amount: TOTAL, amountINR: TOTAL });
	});

	it('makes an open order again as an open one', async () => {
		await placed({ status: 'open', placedWith: 'keepOpen', openedAt: '2026-12-01T06:00:00.000Z' });
		await press();
		const { second } = await madeOnce();
		expect(second).toMatchObject({ status: 'open', placedWith: 'keepOpen', openedAt: NOW.toISOString() });
	});

	it('stops the link in pounds, and gives a payment that still lands on it back once, in full', async () => {
		await placed();
		const link = await sendLink();
		expect(link).toMatchObject({ gateway: 'paypal', currency: 'GBP', amount: pounds(TOTAL) });
		await press();
		const { second } = await madeOnce();
		expect(await requests.listByOrder(ORDER)).toEqual([expect.objectContaining({ status: 'cancelled' })]);
		expect(paypal.stopped).toEqual(['INV2-1']);

		// The customer had PayPal's page open and paid all the same.
		paypal.paid.add('INV2-1');
		await copy().links.check(ORDER, link.id, STAFF, LATER);
		await copy().links.check(ORDER, link.id, STAFF, LATER);
		expect(await RefundVoucherModel.find({}).lean().exec()).toEqual([
			expect.objectContaining({ orderId: ORDER, amountINR: TOTAL }),
		]);
		// PayPal money goes to the customer's wallet (owner, 29 Nov 2026), PayPal's 6% that they paid with it.
		expect(await wallets.balance(ASMA)).toBe(20_882);
		expect((await stored()).status).toBe('cancelled');
		expect(await stored(second.id)).toMatchObject({ status: 'awaiting_payment', balance: { dueINR: TOTAL } });
		expect(await reserved()).toBe(2);
	});

	it('finds a payment made a moment ago first: the order stays in pounds, paid', async () => {
		await placed();
		await sendLink();
		paypal.paid.add('INV2-1');
		expect(await refused(press())).toBe('order_not_waiting');
		expect(await stored()).toMatchObject({
			status: 'placed',
			currency: 'GBP',
			balance: { paidINR: TOTAL, dueINR: 0 },
		});
		await untouched();
	});

	it('goes ahead when PayPal gives no answer; its link is asked about again until it is over', async () => {
		await placed();
		await sendLink();
		paypal.down = true;
		await press();
		await madeOnce();
		expect(await requests.listByOrder(ORDER)).toEqual([
			expect.objectContaining({ status: 'cancelled', askAgainAt: expect.any(String) }),
		]);
	});

	it('two presses at once, on two copies, make one order; a later press answers with it', async () => {
		await placed();
		const { revision } = await stored();
		const answers = await raceAtOnce(2, () => copy().rupees.switch(ORDER, { revision }, STAFF, NOW));
		const { second } = await madeOnce();
		expect(answers.map((answer) => answer.ok && answer.value.order.id)).toEqual([second.id, second.id]);
		expect((await press()).id).toBe(second.id);
		await madeOnce();
	});

	it('takes another number when the first one drawn is already given', async () => {
		await placed();
		const one = copy();
		const real = one.numbers.orderNumber.bind(one.numbers);
		let draws = 0;
		one.numbers.orderNumber = async (...asked: Parameters<typeof real>) =>
			++draws === 1 ? NUMBER : real(...asked);
		await press(one);
		expect(draws).toBeGreaterThan(1);
		await madeOnce();
	});

	it('a shop order whose pieces were let go, and sold since, is refused by name and stays as it was', async () => {
		await placed({ channel: 'shop', placedWith: null });
		const order = await stored();
		await new MongoTransactionManager().withTransaction(async (context) => {
			await copy().stock.release(order, order.lines, null, context, NOW.toISOString());
			await orders.update(
				{ ...order, lines: order.lines.map((line) => ({ ...line, held: false })) },
				order.revision,
				context,
			);
		});
		await LocationStockModel.updateOne({}, { $set: { onHand: 1 } }).exec();
		await ProductVariantModel.updateOne({}, { $set: { 'stock.quantity': 1 } }).exec();
		expect(await refused(press())).toBe('out_of_stock');
		expect((await all()).map((row) => [row.id, row.status])).toEqual([[ORDER, 'awaiting_payment']]);
		expect(await reserved()).toBe(0);
	});

	it('is refused, with nothing changed, on a rupee order, on one with money on it, and when it changed meanwhile', async () => {
		await placed();
		expect(await refused(copy().rupees.switch(ORDER, { revision: 99 }, STAFF, NOW))).toBe('stale_revision');
		expect(await refused(press(copy(), { ...STAFF, act: { every: false, ids: ['loc_other'] } as never }))).toBe(
			'location_out_of_scope',
		);
		await untouched();
		const order = await stored();
		await paid.save({
			id: 'pay_1',
			orderId: ORDER,
			method: 'bankTransfer',
			state: 'pending',
			amountINR: 500,
			currency: 'INR',
			amount: 500,
			reference: 'UTR1',
			receivedOn: null,
			recordedBy: STAFF.id,
			recordedAt: NOW.toISOString(),
		} as never);
		expect(await refused(press())).toBe('order_has_money');
		await PaymentModel.deleteMany({}).exec();
		await orders.update({ ...order, currency: 'INR' }, order.revision);
		expect(await refused(press())).toBe('order_in_rupees');
		await untouched();
	});
});
