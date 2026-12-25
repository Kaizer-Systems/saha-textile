import {
	CouponModel,
	CouponUseModel,
	CustomerWalletModel,
	GiftCardEntryModel,
	GiftCardLotModel,
	GiftCardModel,
	InventoryLedgerModel,
	IssuedNumberModel,
	LocationStockModel,
	MongoAdminOrderRepository,
	MongoCouponRepository,
	MongoGiftCardRepository,
	MongoOrderPaymentRepository,
	MongoPaymentAttemptRepository,
	MongoStockMovement,
	MongoTransactionManager,
	MongoWalletRepository,
	OrderModel,
	PaymentAttemptModel,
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
import { CheckoutPlace, Coupon, type GiftCard, type Order, type PaymentAttempt } from '@saha-textile/contracts';
import { inOrderCurrency, isBalanceShare, replacedByNewerOrder } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { OrderStock } from '../src/admin-orders/order-stock';
import type { GiftCardsService } from '../src/gift-cards/gift-cards.service';
import { LocationStockMovement } from '../src/infra/location-stock-movement';
import { WalletService } from '../src/wallet/wallet.service';
import { NOW, address, checkoutCopy, request, shopper, type World } from './checkout-copy';
import { giftCardHarness } from './gift-card-store';
import { Bank, paymentsCopy } from './payments-copy';

/**
 * A shopper changes the currency after Pay, on the real replica set: the real checkout, payments, order steps, coupon store,
 * wallet, gift cards, refund vouchers, routing and stock (owner, 25 Dec 2026: "New order, first cancelled at once"). The bag
 * is two sarees at ₹10,000 with ₹200 delivery, a coupon of ₹500 that may be used once, ₹2,000 in the wallet and ₹2,000 of
 * gift cards, ₹500 of it promotional. £1 = ₹114.37, and other currencies carry PayPal's 6%.
 *
 * - from rupees to pounds and back: one order stands, the same rupee total, its foreign total from that order's own rate,
 *   the pieces and the coupon used once, no rupee of the balances lost or counted twice;
 * - the new order is paid in full; money that lands on the first one afterwards goes back in full;
 * - a first order that is paid, or whose bank is still deciding, stops Pay and is named;
 * - a gateway that gives no answer never stops the shopper from paying at the other one;
 * - two tabs changing it at once end with one order;
 * - another bag's order, and the same bag's in the same currency, stay as they are.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/currency-switch-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_currency_switch';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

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
const minutes = (count: number) => new Date(NOW.getTime() + count * 60_000);
/** Two minutes after the first Pay: the shopper is back, with the 15-minute hold still on. */
const BACK = minutes(2);
/** A day and an hour after it: the unpaid sweep cancels what is still not paid. */
const NEXT_DAY = minutes(25 * 60);
const COUPON = 'cpn_welcome';
const CODE = 'WELCOME500';
/** £1 = ₹114.37 and US$1 = ₹90, both with PayPal's 6%. */
const RATES = {
	GBP: { rateFromINR: 1 / 114.37, markupPercent: 6 },
	USD: { rateFromINR: 1 / 90, markupPercent: 6 },
};
/** Goods 20,000 less the coupon's 500, delivery 200, less 500 of promotional gift card money. */
const TOTAL_INR = 19_200;
/** Less the wallet's 2,000 and the loaded card's 1,500: what the gateway is asked for. */
const DUE_INR = 15_700;
/** The same two at the pound's rate: 19,200 × 1.06 ÷ 114.37 and 15,700 × 1.06 ÷ 114.37. */
const TOTAL_GBP = 177.95;
const DUE_GBP = 145.51;
const WALLET = 2_000;
const LOADED = 1_500;
const PROMO = 500;

describe.skipIf(!hasMongoEnv())('a shopper changes the currency after Pay (replica set)', () => {
	const coupons = new MongoCouponRepository();
	const orders = new MongoAdminOrderRepository();
	const attempts = new MongoPaymentAttemptRepository();
	const paid = new MongoOrderPaymentRepository();
	const cards = new MongoGiftCardRepository();
	const wallets = new MongoWalletRepository();
	const world: World = { unitPriceINR: 10_000, quantity: 2, deliveryINR: 200, coupon: null, rates: RATES };
	let bank: Bank;

	/** One API copy's wallet and gift cards over the shared rows. */
	const balances = () => {
		const { service } = giftCardHarness();
		Object.assign(service, {
			cards,
			payments: paid,
			orders,
			tx: new MongoTransactionManager(),
			numbers: { issue: async () => `RC/26-27/${Math.random()}` },
		});
		return { wallet: new WalletService(wallets), giftCards: service as GiftCardsService };
	};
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
	const payments = () => paymentsCopy({ bank, stock: stock(), coupons, balances: balances() });
	const checkout = (paying = payments()) =>
		checkoutCopy(() => world, {
			onStart: () => undefined,
			coupons,
			stock: stock(),
			payments: paying,
			balances: balances(),
		});
	const asked = (currency: string, city: string) =>
		request({
			currency,
			couponCodes: [CODE],
			delivery: { kind: 'new', address: address(city), saveAs: null },
			useWallet: true,
			useGiftCards: true,
		});
	/** The shopper's page in one currency, priced now; `press` is its Pay, on a copy of its own. */
	const page = async (currency: string, at = BACK, city = 'Kolkata') => {
		const shown = await checkout().quote(asked(currency, city), shopper(ASMA), at);
		const press = () =>
			checkout().place(
				CheckoutPlace.parse({
					...asked(currency, city),
					expected: { total: shown.totals.total, walletTakes: shown.wallet?.takes ?? 0 },
					seen: shown.seen,
					idempotencyKey: `shop-${currency}-${city}-${at.getTime()}-0123456789`,
				}),
				shopper(ASMA),
				'en',
				at,
			);
		return { shown, press };
	};
	const pay = async (currency: string, at = BACK, city = 'Kolkata') => (await page(currency, at, city)).press();
	/** Pay by a shopper who uses no coupon and no balance: with sarees to spare, their new order is short of nothing. */
	const payPlainly = async (currency: string, at: Date, city = 'Kolkata') => {
		const wanted = { ...asked(currency, city), couponCodes: [], useWallet: false, useGiftCards: false };
		const shown = await checkout().quote(wanted, shopper(ASMA), at);
		return checkout().place(
			CheckoutPlace.parse({
				...wanted,
				expected: { total: shown.totals.total, walletTakes: 0 },
				seen: shown.seen,
				idempotencyKey: `shop-${currency}-${city}-plain-0123456789`,
			}),
			shopper(ASMA),
			'en',
			at,
		);
	};
	const stored = async (id: string) => (await orders.findById(id)) as Order;
	const attemptOf = async (orderId: string) => (await attempts.listByOrder(orderId)).at(-1) as PaymentAttempt;
	/** The gateway tells the shop how an attempt ended, as its return or its notice does. */
	const answered = async (orderId: string, state: 'captured' | 'cancelled' | 'failed', at = BACK) => {
		const attempt = await attemptOf(orderId);
		bank.says.set(attempt.id, { state });
		return payments().settle(attempt, undefined, at);
	};
	const issueOf = (error: unknown) =>
		(
			error as { getResponse?: () => { issues?: Array<{ code: string; params?: Record<string, unknown> }> } }
		).getResponse?.().issues?.[0];
	const refused = async (press: Promise<unknown>) =>
		issueOf(
			await press.then(
				() => null,
				(error: unknown) => error,
			),
		);
	const reserved = async () =>
		(await LocationStockModel.findOne({}).lean<{ reserved: number }>().exec())?.reserved ?? 0;
	const standing = async () =>
		(
			await OrderModel.find({ status: { $ne: 'cancelled' } })
				.lean<Array<{ _id: string }>>()
				.exec()
		).map((row) => row._id);
	/**
	 * Where every rupee of the balances is: in the wallet, on the cards, or on an order that is not cancelled. Nothing is
	 * on a cancelled order, and the whole always comes to what the shopper had.
	 */
	const money = async () => {
		const on = { wallet: 0, cards: 0 };
		for (const row of await OrderModel.find({}).lean<Array<{ _id: string }>>().exec()) {
			const order = await stored(row._id);
			const shares = (await paid.listByOrder(order.id)).filter(isBalanceShare);
			if (order.status === 'cancelled') {
				expect(shares).toEqual([]);
				continue;
			}
			for (const share of shares) on[share.method === 'wallet' ? 'wallet' : 'cards'] += share.amountINR;
			for (const draw of order.giftCardDiscounts ?? []) on.cards += draw.amountINR;
		}
		const wallet = await wallets.balance(ASMA);
		const left = (await cards.lotsOfCustomer(ASMA)).reduce((sum, lot) => sum + lot.leftINR, 0);
		expect(on.wallet + wallet).toBe(WALLET);
		expect(on.cards + left).toBe(LOADED + PROMO);
		return { on, wallet, cards: left };
	};
	const ALL_ON_ONE_ORDER = { on: { wallet: WALLET, cards: LOADED + PROMO }, wallet: 0, cards: 0 };
	/**
	 * The end of every switch: this order alone stands, in this currency, for the same rupees as before; its foreign amounts
	 * are those rupees at the rate it keeps; it has the pieces, the coupon's one use and both balances, each once.
	 */
	const standsAlone = async (orderId: string, currency: 'INR' | 'GBP', held = true) => {
		expect(await standing()).toEqual([orderId]);
		expect(await reserved()).toBe(2);
		expect(await CouponUseModel.find({}).lean().exec()).toEqual([expect.objectContaining({ orderId, held })]);
		expect((await CouponModel.findById(COUPON).lean<{ usedCount: number }>().exec())?.usedCount).toBe(1);
		expect(await money()).toEqual(ALL_ON_ONE_ORDER);
		const order = await stored(orderId);
		expect(order).toMatchObject({
			currency,
			totalINR: TOTAL_INR,
			totalPaid: currency === 'GBP' ? TOTAL_GBP : TOTAL_INR,
			currencyRecord: {
				code: currency,
				...(currency === 'GBP' ? RATES.GBP : { rateFromINR: 1, markupPercent: 0 }),
			},
		});
		const own = inOrderCurrency(order);
		expect(order.totalPaid).toBe(own(order.totalINR));
		for (const line of order.lines) expect(line.lineTotalPaid).toBe(own(line.lineTotalINR));
		return order;
	};
	/** The first order: cancelled as not paid, naming the one that took its place, with nothing left on it. */
	const gaveWay = async (orderId: string, to: { orderNumber: string }) => {
		const order = await stored(orderId);
		expect(order).toMatchObject({ status: 'cancelled', holdUntil: null });
		expect(order.lines.every((line) => !line.held)).toBe(true);
		expect(replacedByNewerOrder(order)).toEqual({ orderNumber: to.orderNumber, coupon: CODE, inRupees: false });
	};
	const card = (id: string, kind: GiftCard['kind'], leftINR: number): GiftCard => ({
		id,
		last4: '7Q4R',
		kind,
		status: 'active',
		amountINR: leftINR,
		currency: 'INR',
		amount: leftINR,
		designId: 'gd_puja',
		occasionId: 'go_puja',
		designVersion: 1,
		designName: { en: 'Durga Puja', bn: 'দুর্গাপূজা' },
		textTone: 'light',
		wordsSide: 'left',
		orderId: null,
		orderNumber: null,
		lineId: null,
		boughtBy: null,
		promo: null,
		delivery: 'send',
		recipientName: 'Asma',
		recipientEmail: null,
		recipientMobile: null,
		message: '',
		fromName: '',
		sendAt: null,
		sentAt: null,
		heldBy: { customerId: ASMA, name: 'Asma' },
		addedAt: NOW.toISOString(),
		soldOn: '2026-12-01',
		expiresOn: '2027-12-01',
		nextExpiresOn: '2027-12-01',
		leftINR,
		blocked: null,
		refundedAt: null,
		createdAt: '2026-12-01T05:00:00.000Z',
		updatedAt: '2026-12-01T05:00:00.000Z',
	});
	const load = async (id: string, kind: 'loaded' | 'promotional', amountINR: number) => {
		await cards.insertCard(card(id, kind === 'loaded' ? 'sold' : 'promotional', amountINR), {
			codeHash: `hash_${id}`,
			codeSealed: `sealed_${id}`,
		} as never);
		await cards.insertLot({
			id: `lot_${id}`,
			cardId: id,
			customerId: ASMA,
			kind,
			amountINR,
			leftINR: amountINR,
			expiresOn: '2027-12-01',
			addedOn: '2026-12-01',
			why: { rule: 'validity', months: 12 },
			source: { orderId: null, orderNumber: null, document: null },
			reminded: [],
			lapsedOn: null,
			createdAt: '2026-12-01T05:00:00.000Z',
		} as never);
	};

	const models = [
		CouponModel,
		CouponUseModel,
		CustomerWalletModel,
		GiftCardEntryModel,
		GiftCardLotModel,
		GiftCardModel,
		InventoryLedgerModel,
		IssuedNumberModel,
		LocationStockModel,
		OrderModel,
		PaymentAttemptModel,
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
			PaymentAttemptModel,
			RefundVoucherModel,
			WalletEntryModel,
			GiftCardEntryModel,
		])
			await model.syncIndexes();
	}, 180_000);

	beforeEach(async () => {
		bank = new Bank();
		await Promise.all(models.map((model) => model.collection.deleteMany({})));
		await ProductModel.collection.insertOne({ _id: PRODUCT, title: { en: 'Kanjivaram saree' } } as never);
		await ProductVariantModel.collection.insertOne({
			_id: VARIANT,
			productId: PRODUCT,
			sku: 'KS-1',
			stock: { tracked: true, quantity: 9, held: 0, reserved: 0, offWebsite: 0 },
		} as never);
		await LocationStockModel.collection.insertOne({
			_id: `${VARIANT}:${PLACE.id}`,
			variantId: VARIANT,
			productId: PRODUCT,
			locationId: PLACE.id,
			onHand: 9,
			held: 0,
			reserved: 0,
			updatedAt: NOW.toISOString(),
		} as never);
		await CustomerWalletModel.create({ _id: ASMA, balancePaise: WALLET * 100, heldPaise: 0 });
		await load('loaded', 'loaded', LOADED);
		await load('promo', 'promotional', PROMO);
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
	}, 120_000);

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it.each([
		['rupees', 'INR', 'pounds', 'GBP'],
		['pounds', 'GBP', 'rupees', 'INR'],
	] as const)(
		'from %s (%s) to %s (%s): the first order ends at once, and the new one is paid in full',
		{ timeout: 120_000 },
		async (_from, from, _to, to) => {
			const first = await pay(from, NOW);
			await standsAlone(first.orderId, from);
			const { shown, press } = await page(to);
			// The page counts the pieces, the coupon and the balances the first order keeps as the shopper's own.
			expect(shown).toMatchObject({
				totals: { totalINR: TOTAL_INR + PROMO },
				coupons: [{ code: CODE, amountINR: 500 }],
				wallet: { takesINR: WALLET },
				giftCards: { takesINR: LOADED + PROMO },
			});

			const second = await press();

			await standsAlone(second.orderId, to);
			await gaveWay(first.orderId, second);
			// The other gateway is asked for the rest, in the new currency.
			const attempt = await attemptOf(second.orderId);
			expect(attempt).toMatchObject({
				gateway: to === 'GBP' ? 'paypal' : 'ccavenue',
				currency: to,
				amountMinor: Math.round((to === 'GBP' ? DUE_GBP : DUE_INR) * 100),
				amountINR: DUE_INR,
			});

			// Paid: nothing is due, the coupon's use is spent, and the pieces are kept once.
			await answered(second.orderId, 'captured');
			const placed = await standsAlone(second.orderId, to, false);
			expect(placed).toMatchObject({
				status: 'placed',
				paymentStatus: 'paid',
				balance: { totalINR: TOTAL_INR, paidINR: TOTAL_INR, dueINR: 0, paidAheadINR: 0 },
			});
			expect((await paid.listByOrder(second.orderId)).find((row) => row.method === 'gateway')).toMatchObject({
				state: 'received',
				currency: to,
				amount: to === 'GBP' ? DUE_GBP : DUE_INR,
				amountINR: DUE_INR,
			});
		},
	);

	it('gives a payment that lands on the first order afterwards back in full', { timeout: 120_000 }, async () => {
		const first = await pay('INR', NOW);
		const second = await pay('GBP');

		// Its payment page was still open in another tab, and was paid; the gateway says so twice.
		await answered(first.orderId, 'captured');
		await answered(first.orderId, 'captured');

		expect(bank.refunds).toHaveLength(1);
		const [late] = (await paid.listByOrder(first.orderId)).filter((row) => row.method === 'gateway');
		expect(late).toMatchObject({ state: 'refunded', currency: 'INR', amount: DUE_INR, amountINR: DUE_INR });
		expect((await stored(first.orderId)).status).toBe('cancelled');
		await standsAlone(second.orderId, 'GBP');
	});

	it('ends the first order at once also when the new one is short of nothing', { timeout: 120_000 }, async () => {
		const first = await payPlainly('INR', NOW);
		expect(await reserved()).toBe(2);

		const second = await payPlainly('GBP', BACK);

		// Seven sarees were free: the first order's two are back on sale at this moment, not a day later.
		expect(await standing()).toEqual([second.orderId]);
		expect(await reserved()).toBe(2);
		expect(replacedByNewerOrder(await stored(first.orderId))).toEqual({
			orderNumber: second.orderNumber,
			coupon: null,
			inRupees: false,
		});
	});

	it('there and back again: only the last order stands', { timeout: 120_000 }, async () => {
		const first = await pay('INR', NOW);
		const second = await pay('GBP');
		const third = await pay('INR', minutes(4));

		expect(new Set([first.orderId, second.orderId, third.orderId]).size).toBe(3);
		await gaveWay(first.orderId, second);
		await gaveWay(second.orderId, third);
		await standsAlone(third.orderId, 'INR');
	});

	it(
		'stops and names a first order that is paid, or whose bank is still deciding',
		{ timeout: 120_000 },
		async () => {
			const first = await pay('INR', NOW);
			const named = { code: 'piece_order_being_paid', params: { orderNumber: first.orderNumber } };
			const { press } = await page('GBP');
			bank.says.set((await attemptOf(first.orderId)).id, { state: 'pending' });

			expect(await refused(press())).toMatchObject(named);
			await standsAlone(first.orderId, 'INR');

			// The bank says yes while the gateway is asked: the first order is placed, and there is no second one.
			bank.says.set((await attemptOf(first.orderId)).id, { state: 'captured' });
			expect(await refused(press())).toMatchObject(named);
			expect((await standsAlone(first.orderId, 'INR', false)).status).toBe('placed');
		},
	);

	it(
		'goes ahead when the first gateway gives no answer, and the sweep ends that order',
		{ timeout: 120_000 },
		async () => {
			const first = await payPlainly('GBP', NOW);
			const attempt = await attemptOf(first.orderId);
			bank.says.set(attempt.id, new Error('PayPal is down'));

			const second = await payPlainly('INR', BACK);

			expect((await standing()).sort()).toEqual([first.orderId, second.orderId].sort());
			expect(await reserved()).toBe(4);
			await answered(second.orderId, 'captured');
			// PayPal is back the next day: nobody paid there.
			bank.says.delete(attempt.id);
			expect(await payments().sweep(NEXT_DAY)).toMatchObject({ cancelled: 1 });
			expect(await standing()).toEqual([second.orderId]);
			expect(await reserved()).toBe(2);
		},
	);

	it('ends with one order when two tabs change it at once', { timeout: 120_000 }, async () => {
		const first = await pay('INR', NOW);
		const tabs = [await page('GBP'), await page('USD')];

		const two = await raceAtOnce(2, (index: number) => (tabs[index] as { press: () => Promise<unknown> }).press());

		// The tab that lost is told which order has its pieces, its coupon or its balance; none fails another way.
		for (const result of two) if (!result.ok) expect(issueOf(result.error)?.code).toMatch(/_order_being_paid$/);
		const left = await standing();
		expect(left).toHaveLength(1);
		expect(left[0]).not.toBe(first.orderId);
		expect((await stored(left[0] as string)).currency).not.toBe('INR');
		expect(await reserved()).toBe(2);
		expect(await money()).toEqual(ALL_ON_ONE_ORDER);
	});

	it('leaves another bag’s order alone, and one in the same currency', { timeout: 120_000 }, async () => {
		const first = await payPlainly('GBP', NOW);
		// The shopper paid for that bag some other way, or emptied it: its line is not in this bag.
		await OrderModel.updateOne({ _id: first.orderId }, { $set: { 'lines.0.lineId': 'line_older' } }).exec();
		const second = await payPlainly('INR', BACK);
		const third = await payPlainly('INR', minutes(4), 'Howrah');

		expect((await standing()).sort()).toEqual([first.orderId, second.orderId, third.orderId].sort());
	});
});
