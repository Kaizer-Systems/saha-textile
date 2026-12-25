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
import { CheckoutPlace, type GiftCard, type Order, type PaymentAttempt } from '@saha-textile/contracts';
import { isBalanceShare, replacedByNewerOrder } from '@saha-textile/core-domain';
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
 * A shopper's wallet and gift card balance pay part of an order, and its payment at the bank does not go through, on the
 * real replica set: the real checkout, payments, order steps, wallet, gift cards, refund vouchers, routing and stock.
 * Their wallet holds exactly its share, and their gift card balance a part, some of it promotional.
 *
 * - the page still offers both balances, and Pay goes back to the same order with the same split;
 * - a changed checkout takes the first order's place: its shares go back and are taken again in one step;
 * - two tabs, the unpaid sweep and a late payment at the same moment: no rupee is lost or counted twice;
 * - a first order whose bank is still deciding is left alone, and Pay names it;
 * - a balance spent somewhere else since is shown as it is now;
 * - one checkout pressed in two tabs on the last pieces is one order in both, paid by the balances or not yet paid.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/balance-takeover-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_balance_takeover';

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
const WALLET = 2_000;
const LOADED = 1_500;
const PROMO = 500;

describe.skipIf(!hasMongoEnv())('the balances on a shopper’s own unpaid order (replica set)', () => {
	const coupons = new MongoCouponRepository();
	const orders = new MongoAdminOrderRepository();
	const attempts = new MongoPaymentAttemptRepository();
	const paid = new MongoOrderPaymentRepository();
	const cards = new MongoGiftCardRepository();
	const wallets = new MongoWalletRepository();
	const world: World = { unitPriceINR: 10_000, quantity: 2, deliveryINR: 200, coupon: null };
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
	const asked = (city: string) =>
		request({
			delivery: { kind: 'new', address: address(city), saveAs: null },
			useWallet: true,
			useGiftCards: true,
		});
	/** The shopper's page for one delivery city, priced now; `press` is its Pay, on a copy of its own. */
	const page = async (city: string, at = BACK, tab = '', paying = payments()) => {
		const shown = await checkout().quote(asked(city), shopper(ASMA), at);
		const press = () =>
			checkout(paying).place(
				CheckoutPlace.parse({
					...asked(city),
					expected: { total: shown.totals.total, walletTakes: shown.wallet?.takes ?? 0 },
					seen: shown.seen,
					idempotencyKey: `shop-${city}${tab}-0123456789abcdef`,
				}),
				shopper(ASMA),
				'en',
				at,
			);
		return { shown, press };
	};
	const pay = async (city: string, at = BACK) => (await page(city, at)).press();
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
	const pieces = async (count: number) => {
		await LocationStockModel.updateOne({}, { $set: { onHand: count } }).exec();
		await ProductVariantModel.updateOne({}, { $set: { 'stock.quantity': count } }).exec();
	};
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
		await CustomerWalletModel.create({ _id: ASMA, balancePaise: WALLET * 100, heldPaise: 0 });
		await load('loaded', 'loaded', LOADED);
		await load('promo', 'promotional', PROMO);
		world.quantity = 2;
		world.unitPriceINR = 10_000;
	}, 120_000);

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it.each(['cancelled', 'failed', 'left open'] as const)(
		'goes back to the same order with the same split when its payment was %s',
		{ timeout: 120_000 },
		async (how) => {
			const { shown, press } = await page('Kolkata', NOW);
			expect(shown).toMatchObject({ wallet: { takesINR: WALLET }, giftCards: { takesINR: LOADED + PROMO } });
			const first = await press();
			if (how !== 'left open') await answered(first.orderId, how);
			expect(await money()).toEqual(ALL_ON_ONE_ORDER);

			const again = await page('Kolkata', BACK, '-again');

			// The page is priced as it was: both balances, the same rest to pay.
			expect(again.shown.seen).toBe(shown.seen);
			expect(again.shown.wallet).toEqual(shown.wallet);
			expect(again.shown.giftCards).toEqual(shown.giftCards);
			expect(await again.press()).toMatchObject({ orderId: first.orderId, handoff: { kind: 'redirect' } });
			expect(await standing()).toEqual([first.orderId]);
			expect(await money()).toEqual(ALL_ON_ONE_ORDER);
			// The bank is asked for the rest only, both times.
			const asks = (await attempts.listByOrder(first.orderId)).map((attempt) => attempt.amountMinor);
			expect(asks).toEqual([1_620_000, 1_620_000]);
		},
	);

	it('gives the shares to a changed checkout in one step', { timeout: 120_000 }, async () => {
		const first = await pay('Kolkata', NOW);
		await answered(first.orderId, 'failed');

		const second = await pay('Howrah');

		expect(await standing()).toEqual([second.orderId]);
		expect(await money()).toEqual(ALL_ON_ONE_ORDER);
		expect(await reserved()).toBe(2);
		expect(replacedByNewerOrder(await stored(first.orderId))).toEqual({
			orderNumber: second.orderNumber,
			coupon: null,
			inRupees: false,
		});
		// The wallet's statement: spent on the first, given back by its refund voucher, spent on the second.
		const entries = await WalletEntryModel.find({}).sort({ at: 1 }).lean<Array<Record<string, unknown>>>().exec();
		expect(entries.map((row) => [row['kind'], row['orderId']])).toEqual(
			expect.arrayContaining([
				['spent', first.orderId],
				['refund', first.orderId],
				['spent', second.orderId],
			]),
		);
		expect(entries).toHaveLength(3);
		expect((await stored(second.orderId)).balance).toMatchObject({ dueINR: 16_200 });
	});

	it('ends with one order when two tabs change it in two ways at once', { timeout: 120_000 }, async () => {
		const first = await pay('Kolkata', NOW);
		const tabs = [await page('Howrah'), await page('Siliguri')];

		const two = await raceAtOnce(2, (index: number) => (tabs[index] as { press: () => Promise<unknown> }).press());

		for (const result of two)
			if (!result.ok) expect(issueOf(result.error)).toMatchObject({ code: 'balance_order_being_paid' });
		const left = await standing();
		expect(left).toHaveLength(1);
		expect(left[0]).not.toBe(first.orderId);
		expect(await money()).toEqual(ALL_ON_ONE_ORDER);
	});

	it('meets the unpaid sweep at the same moment', { timeout: 120_000 }, async () => {
		const first = await pay('Kolkata', NOW);
		await answered(first.orderId, 'cancelled');
		const { press } = await page('Howrah', NEXT_DAY);

		const [swept, order] = await raceAtOnce<unknown>(2, (index: number) =>
			index === 0 ? payments().sweep(NEXT_DAY) : press(),
		);

		expect(swept?.ok).toBe(true);
		const [left] = await standing();
		expect(order).toMatchObject({ ok: true, value: { orderId: left } });
		expect((await stored(first.orderId)).status).toBe('cancelled');
		expect(await money()).toEqual(ALL_ON_ONE_ORDER);
	});

	it('gives a payment back that lands on the replaced order, and nothing else', { timeout: 120_000 }, async () => {
		const first = await pay('Kolkata', NOW);
		const second = await pay('Howrah');

		await answered(first.orderId, 'captured');
		await answered(first.orderId, 'captured');

		expect(bank.refunds).toHaveLength(1);
		expect(await standing()).toEqual([second.orderId]);
		expect(await money()).toEqual(ALL_ON_ONE_ORDER);
	});

	it('meets a payment for the first order at the same moment', { timeout: 120_000 }, async () => {
		const first = await pay('Kolkata', NOW);
		const { press } = await page('Howrah');
		const attempt = await attemptOf(first.orderId);
		const told = payments();
		const notice = async () => {
			bank.says.set(attempt.id, { state: 'captured' });
			return told.settle(attempt, undefined, BACK);
		};

		const [landed, order] = await raceAtOnce<unknown>(2, (index: number) => (index === 0 ? notice() : press()));

		expect(landed?.ok).toBe(true);
		expect(await money()).toEqual(ALL_ON_ONE_ORDER);
		if (order?.ok) {
			// The new order was first: only the bank's money went back.
			expect(await standing()).toEqual([(order.value as { orderId: string }).orderId]);
			expect(bank.refunds).toHaveLength(1);
		} else {
			// The money was first: the first order goes ahead with its shares, and nothing is taken for the new one.
			expect(await standing()).toEqual([first.orderId]);
			expect((await stored(first.orderId)).status).toBe('placed');
			expect(bank.refunds).toEqual([]);
			expect(['balance_order_being_paid', 'checkout_amount_changed']).toContain(issueOf(order?.error)?.code);
		}
	});

	it(
		'gives a payment back that lands after the sweep, with promotional money alone',
		{ timeout: 120_000 },
		async () => {
			await CustomerWalletModel.updateOne({}, { $set: { balancePaise: 0 } }).exec();
			await GiftCardLotModel.deleteOne({ _id: 'lot_loaded' }).exec();
			const first = await pay('Kolkata', NOW);
			expect(await paid.listByOrder(first.orderId)).toEqual([]);
			await answered(first.orderId, 'cancelled');
			await payments().sweep(NEXT_DAY);
			expect((await stored(first.orderId)).status).toBe('cancelled');
			expect((await cards.getLot('lot_promo'))?.leftINR).toBe(PROMO);

			// The bank was wrong: the money came after all. The order is short of its promotional money, so it stays cancelled.
			const attempt = await attemptOf(first.orderId);
			await attempts.save({ ...attempt, state: 'pending' });
			await answered(first.orderId, 'captured', NEXT_DAY);

			expect((await stored(first.orderId)).status).toBe('cancelled');
			expect(bank.refunds).toHaveLength(1);
			expect((await cards.getLot('lot_promo'))?.leftINR).toBe(PROMO);
		},
	);

	it.each([
		['its bank is still deciding', { state: 'pending' as const }],
		['the gateway gives no answer', new Error('timeout')],
	])('leaves the first order alone when %s, and names it', { timeout: 120_000 }, async (_when, said) => {
		const first = await pay('Kolkata', NOW);
		const { press } = await page('Howrah');
		bank.says.set((await attemptOf(first.orderId)).id, said);

		expect(await refused(press())).toMatchObject({
			code: 'balance_order_being_paid',
			params: { orderNumber: first.orderNumber },
		});

		expect(await standing()).toEqual([first.orderId]);
		expect(await money()).toEqual(ALL_ON_ONE_ORDER);
	});

	it('shows the balance as it is when it was spent elsewhere since', { timeout: 120_000 }, async () => {
		const { press } = await page('Kolkata', NOW);
		await CustomerWalletModel.updateOne({}, { $set: { balancePaise: 50_000 } }).exec();

		expect(await refused(press())).toMatchObject({ code: 'checkout_amount_changed' });
		expect(await standing()).toEqual([]);
	});

	it.each([
		['with a rest to pay', 10_000],
		['with nothing left to pay', 1_900],
	])(
		'is one order in both tabs when the same checkout is pressed twice at once %s',
		{ timeout: 240_000 },
		async (_what, unitPriceINR) => {
			// The last two pieces, so the tab that comes second finds none free.
			await pieces(2);
			world.unitPriceINR = unitPriceINR;
			const tabs = [await page('Kolkata', NOW, '-one'), await page('Kolkata', NOW, '-two')];

			const two = await raceAtOnce<unknown>(2, (index: number) =>
				(tabs[index] as { press: () => Promise<unknown> }).press(),
			);

			expect(two.map((result) => (result.ok ? null : issueOf(result.error)))).toEqual([null, null]);
			const ids = two.map((result) => (result.ok ? (result.value as { orderId: string }).orderId : null));
			expect(ids[0]).toBe(ids[1]);
			expect(await standing()).toEqual([ids[0]]);
			await money();
		},
	);
});
