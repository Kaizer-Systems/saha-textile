import {
	CouponModel,
	CouponUseModel,
	InventoryLedgerModel,
	IssuedNumberModel,
	LocationStockModel,
	MongoAdminOrderRepository,
	MongoCouponRepository,
	MongoPaymentAttemptRepository,
	MongoStockMovement,
	OrderModel,
	PaymentAttemptModel,
	PaymentModel,
	PaymentRequestModel,
	ProductModel,
	ProductVariantModel,
	SequenceModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import {
	type CartLine,
	CheckoutPlace,
	type Order,
	type PaymentAttempt,
	type ProductVariant,
} from '@saha-textile/contracts';
import { piecesKept, replacedByNewerOrder } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { OrderStock } from '../src/admin-orders/order-stock';
import { CartLinesService } from '../src/cart/cart-lines.service';
import { pricedRow, type StockReach, stockFor } from '../src/catalog/catalog-read-model';
import { LocationStockMovement } from '../src/infra/location-stock-movement';
import { shopOrderView } from '../src/orders/shop-order-view';
import { NOW, address, checkoutCopy, request, shopper, type World } from './checkout-copy';
import { Bank, paymentsCopy } from './payments-copy';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

/**
 * A one-of-a-kind piece and the shopper who holds it, on the real replica set: the real bag, checkout, payments, order
 * steps, routing and stock.
 *
 * - Pay, Back, Pay again on the same checkout: the piece is still in stock for them, Pay stays on and goes back to the
 *   same order with a new attempt; one order, one hold, however many tabs press at once;
 * - another shopper reads "out of stock" meanwhile, in the bag and at the checkout;
 * - a hold that ended is taken again while the piece is free; sold meanwhile, the bag line says so;
 * - a changed checkout takes the unpaid order's place and its piece in one step, which no other shopper gets in between;
 * - an order that is paid, or may be, is named instead and left as it is, and so is one staff made;
 * - money that still lands on the replaced order goes back in full, and that order stays cancelled.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/own-hold-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_own_hold';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const [ASMA, RIYA] = ['cus_asma', 'cus_riya'];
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
const MODELS = [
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
];

describe.skipIf(!hasMongoEnv())('the piece a shopper’s own unpaid order keeps (replica set)', () => {
	const coupons = new MongoCouponRepository();
	const orders = new MongoAdminOrderRepository();
	const world: World = { unitPriceINR: 10_000, quantity: 1, deliveryINR: 200, coupon: null };
	let bank: Bank;
	let bagLine: CartLine;
	/** Free pieces a catalogue read that is behind still answers with, so Pay goes on to the stock itself; null: as it is. */
	let behind: number | null = null;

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
	/** The shopper's bag: the one line, read from the product's own stock row as the catalogue reads it. */
	const bag = () =>
		new CartLinesService(
			{
				findByUserId: async (userId: string) => ({
					id: `cart_${userId}`,
					userId,
					guestToken: null,
					currency: 'INR',
					lines: [bagLine],
				}),
			} as never,
			{} as never,
			{
				cartRead: async (_id: string, reach?: StockReach) => {
					const row = (await ProductVariantModel.findById(VARIANT)
						.lean()
						.exec()) as unknown as ProductVariant;
					const stockNow = behind === null ? row.stock : { ...row.stock, quantity: behind, reserved: 0 };
					const read = { ...row, id: VARIANT, stock: stockNow };
					const [seen] = stockFor([read], reach ?? 'website') as [ProductVariant];
					const { quantity, buyable } = pricedRow(seen, false);
					return {
						slug: 'kanjivaram-saree',
						title: 'Kanjivaram saree',
						page: {
							slug: 'kanjivaram-saree',
							title: 'Kanjivaram saree',
							madeToOrder: false,
							soldBy: 'piece',
							metre: null,
							selected: { sku: 'KS-1', sellingINR: 10_000, mrpINR: null, quantity, buyable },
							gallery: [],
							optionGroups: [],
							variants: [],
							measurements: null,
							bundle: null,
							freeWith: null,
						},
					};
				},
			} as never,
			{} as never,
			orders,
		);
	const checkout = () =>
		checkoutCopy(() => world, {
			onStart: () => undefined,
			coupons,
			stock: stock(),
			payments: payments(),
			cart: bag(),
		});
	const lineOf = async (customer: string) => (await bag().current({ principal: shopper(customer) })).lines[0];
	const asked = (city: string) =>
		request({ couponCodes: [], delivery: { kind: 'new', address: address(city), saveAs: null } });
	const quote = (customer: string, at = NOW, city = 'Kolkata') =>
		checkout().quote(asked(city), shopper(customer), at);
	/** The page as it shows now, and its Pay. */
	const page = async (customer: string, at = NOW, city = 'Kolkata', buyer: object = { kind: 'personal' }) => {
		const shown = await quote(customer, at, city);
		let press = 0;
		return () =>
			checkout().place(
				CheckoutPlace.parse({
					...asked(city),
					buyer,
					expected: { total: shown.totals.total, walletTakes: 0 },
					seen: shown.seen,
					idempotencyKey: `shop-${customer}-${city}-${at.getTime()}-${(press += 1)}`,
				}),
				shopper(customer),
				'en',
				at,
			);
	};
	const reserved = async () =>
		(await LocationStockModel.findOne({}).lean<{ reserved: number }>().exec())?.reserved ?? 0;
	const issueOf = (error: unknown) =>
		(error as { getResponse?: () => { issues?: Array<{ code: string; params?: object }> } }).getResponse?.()
			.issues?.[0];
	const refused = async (press: Promise<unknown>) =>
		press.then(
			() => null,
			(error: unknown) => issueOf(error),
		);
	const attemptOf = async (orderId: string) =>
		(await new MongoPaymentAttemptRepository().listByOrder(orderId)).at(-1) as PaymentAttempt;
	/** The gateway tells the shop an attempt was paid, as its return or its notice does. */
	const paidLate = async (orderId: string, at: Date) => {
		const attempt = await attemptOf(orderId);
		bank.says.set(attempt.id, { state: 'captured' });
		return payments().settle(attempt, undefined, at);
	};
	const stored = async (id: string) => (await orders.findById(id)) as Order;
	/** The one order that isn't cancelled holds the one piece: the end of every case where nobody paid. */
	const heldOnlyBy = async (orderId: string) => {
		const open = await OrderModel.find({ status: { $ne: 'cancelled' } })
			.lean<Array<{ _id: string }>>()
			.exec();
		expect(open.map((order) => String(order._id))).toEqual([orderId]);
		expect(piecesKept([await stored(orderId)])).toEqual([{ productId: PRODUCT, variationId: null, quantity: 1 }]);
		expect(await reserved()).toBe(1);
	};
	const soldElsewhere = async () => {
		await LocationStockModel.updateOne({}, { $set: { onHand: 0 } }).exec();
		await ProductVariantModel.updateOne({}, { $set: { 'stock.quantity': 0 } }).exec();
	};

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await getMongoose().connection.db?.dropDatabase();
		for (const model of MODELS) await model.createCollection();
		for (const model of [OrderModel, IssuedNumberModel, LocationStockModel, CouponModel, CouponUseModel])
			await model.syncIndexes();
	}, 180_000);

	beforeEach(async () => {
		behind = null;
		bank = new Bank();
		bagLine = {
			id: 'line_1',
			productId: PRODUCT,
			variationId: null,
			quantity: 1,
			addons: [],
			bundle: null,
			free: [],
		};
		await Promise.all(MODELS.map((model) => model.collection.deleteMany({})));
		await ProductModel.collection.insertOne({ _id: PRODUCT, title: { en: 'Kanjivaram saree' } } as never);
		await ProductVariantModel.collection.insertOne({
			_id: VARIANT,
			productId: PRODUCT,
			sku: 'KS-1',
			status: 'live',
			isBaseVariant: true,
			priceINR: 10_000,
			stock: { tracked: true, quantity: 1, held: 0, reserved: 0, offWebsite: 0 },
		} as never);
		await LocationStockModel.collection.insertOne({
			_id: `${VARIANT}:${PLACE.id}`,
			variantId: VARIANT,
			productId: PRODUCT,
			locationId: PLACE.id,
			onHand: 1,
			held: 0,
			reserved: 0,
			updatedAt: NOW.toISOString(),
		} as never);
	}, 120_000);

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it('goes back to the same order on Pay, Back, Pay again', { timeout: 120_000 }, async () => {
		const first = await (await page(ASMA))();

		// Back on the page: the piece is still theirs, and Pay is on.
		expect(await lineOf(ASMA)).toMatchObject({ problem: null, available: 1 });
		const shown = await quote(ASMA, minutes(2));
		expect(shown.payBlocked).toBeNull();
		expect(shown.lines[0]).toMatchObject({ problem: null, available: 1 });

		// For everyone else it is sold.
		expect(await lineOf(RIYA)).toMatchObject({ problem: 'out_of_stock', available: 0 });
		expect((await quote(RIYA, minutes(2))).payBlocked).toBe('lineProblem');
		expect(await refused((await page(RIYA, minutes(2)))())).toMatchObject({
			code: 'pay_blocked',
			params: { reason: 'lineProblem' },
		});

		const second = await (await page(ASMA, minutes(2)))();
		expect(second.orderId).toBe(first.orderId);
		expect(await OrderModel.countDocuments({})).toBe(1);
		expect(await reserved()).toBe(1);
		expect(await new MongoPaymentAttemptRepository().listByOrder(first.orderId)).toHaveLength(2);
	});

	it('goes back to a business’s order once its details are typed again', { timeout: 120_000 }, async () => {
		const business = { kind: 'business', businessName: 'Rang Mahal ', gstin: null, taxId: null };
		const first = await (await page(ASMA, NOW, 'Kolkata', business))();

		// The page prices as a person whatever is typed; Pay carries the business.
		expect((await quote(ASMA, minutes(2))).payBlocked).toBeNull();
		const again = { ...business, businessName: 'Rang Mahal' };
		expect((await (await page(ASMA, minutes(2), 'Kolkata', again))()).orderId).toBe(first.orderId);

		// Paid for as a person instead, it is another order, which takes this one's place.
		const person = await (await page(ASMA, minutes(3)))();
		expect(person.orderId).not.toBe(first.orderId);
		await heldOnlyBy(person.orderId);
	});

	it('stays one order and one hold when two tabs press Pay again at once', { timeout: 120_000 }, async () => {
		const first = await (await page(ASMA))();
		const tabs = [await page(ASMA, minutes(1)), await page(ASMA, minutes(2))];

		const two = await raceAtOnce(2, (index: number) => (tabs[index] as () => Promise<{ orderId: string }>)());

		expect(two.map((result) => (result.ok ? result.value.orderId : result.error))).toEqual([
			first.orderId,
			first.orderId,
		]);
		expect(await OrderModel.countDocuments({})).toBe(1);
		expect(await reserved()).toBe(1);
	});

	it('keeps the piece again when the hold ended, and says when it sold', { timeout: 120_000 }, async () => {
		const first = await (await page(ASMA))();
		await payments().sweep(minutes(16));
		expect(await reserved()).toBe(0);

		const press = await page(ASMA, minutes(17));
		expect((await press()).orderId).toBe(first.orderId);
		expect(await reserved()).toBe(1);

		// It ends once more, and the piece sells before the shopper presses Pay.
		await payments().sweep(minutes(33));
		const late = await page(ASMA, minutes(34));
		await soldElsewhere();
		expect(await refused(late())).toMatchObject({ code: 'out_of_stock', params: { sku: 'KS-1' } });
		expect(await lineOf(ASMA)).toMatchObject({ problem: 'out_of_stock' });
		expect((await quote(ASMA, minutes(34))).lines[0]).toMatchObject({ problem: 'out_of_stock' });
	});

	it('gives the piece to the shopper’s changed checkout, in one step', { timeout: 120_000 }, async () => {
		const first = await (await page(ASMA))();

		// Another address: the piece is still theirs to see and to pay for.
		const shown = await quote(ASMA, minutes(2), 'Howrah');
		expect(shown.payBlocked).toBeNull();
		expect(shown.lines[0]).toMatchObject({ problem: null, available: 1 });
		const second = await (await page(ASMA, minutes(2), 'Howrah'))();

		await heldOnlyBy(second.orderId);
		const [earlier, newer] = [await stored(first.orderId), await stored(second.orderId)];
		expect(newer.addresses?.delivery.city).toBe('Howrah');
		// Each order's history names the other, and the shopper reads it was replaced, not that they failed to pay.
		expect(replacedByNewerOrder(earlier)).toMatchObject({ orderNumber: second.orderNumber, coupon: null });
		expect(newer.history[0]).toMatchObject({ kind: 'created', detail: { replaces: first.orderNumber } });
		expect(shopOrderView(earlier)).toMatchObject({
			status: 'cancelled',
			cancelReason: null,
			replacedByOrder: second.orderNumber,
		});

		// Back to the first address: the same rule the other way round.
		const third = await (await page(ASMA, minutes(4)))();
		await heldOnlyBy(third.orderId);
		expect(replacedByNewerOrder(await stored(second.orderId))?.orderNumber).toBe(third.orderNumber);
	});

	it('changes nothing when the shopper wants more than there is', { timeout: 120_000 }, async () => {
		const first = await (await page(ASMA))();

		bagLine = { ...bagLine, quantity: 2 };
		expect(await lineOf(ASMA)).toMatchObject({ problem: 'limited', available: 1 });
		expect(await refused((await page(ASMA, minutes(2)))())).toMatchObject({ code: 'out_of_stock' });
		await heldOnlyBy(first.orderId);
	});

	it('goes back to an order whose hold ended, though a newer one has the piece', { timeout: 120_000 }, async () => {
		const first = await (await page(ASMA))();
		await payments().sweep(minutes(16));
		const second = await (await page(ASMA, minutes(17), 'Howrah'))();
		expect((await stored(first.orderId)).status).toBe('awaiting_payment');

		const again = await (await page(ASMA, minutes(19)))();

		expect(again.orderId).toBe(first.orderId);
		await heldOnlyBy(first.orderId);
		expect((await stored(first.orderId)).history.at(-1)).toMatchObject({
			kind: 'payment',
			detail: { replaces: second.orderNumber },
		});
	});

	it('ends with one order when two tabs change it in two ways at once', { timeout: 120_000 }, async () => {
		const first = await (await page(ASMA))();
		const tabs = [await page(ASMA, minutes(2), 'Howrah'), await page(ASMA, minutes(2), 'Siliguri')];

		const two = await raceAtOnce(2, (index: number) => (tabs[index] as () => Promise<unknown>)());

		// A tab that lost its place is told which order has the piece; none fails in any other way.
		for (const result of two)
			if (!result.ok) expect(issueOf(result.error)).toMatchObject({ code: 'piece_order_being_paid' });
		const open = await OrderModel.find({ status: 'awaiting_payment' }).lean<Array<{ _id: string }>>().exec();
		expect(open).toHaveLength(1);
		expect(open[0]?._id).not.toBe(first.orderId);
		await heldOnlyBy(String(open[0]?._id));
	});

	it('never lets another shopper have the piece in between', { timeout: 120_000 }, async () => {
		const first = await (await page(ASMA))();
		const changed = await page(ASMA, minutes(2), 'Howrah');
		// Riya's read still says one is free, so her Pay goes on to the stock itself: only that can stop her.
		behind = 1;
		const riya = await page(RIYA, minutes(2));

		const [asma, other] = await raceAtOnce<unknown>(2, (index: number) => (index === 0 ? changed() : riya()));

		expect(asma?.ok).toBe(true);
		expect(other?.ok).toBe(false);
		expect(issueOf((other as { error: unknown }).error)).toMatchObject({ code: 'out_of_stock' });
		const mine = ((asma as { value: unknown }).value as { orderId: string }).orderId;
		expect(mine).not.toBe(first.orderId);
		await heldOnlyBy(mine);
	});

	it('gives back money that lands on the replaced order', { timeout: 120_000 }, async () => {
		const first = await (await page(ASMA))();
		const second = await (await page(ASMA, minutes(2), 'Howrah'))();

		// Its payment page was still open, and was paid; the gateway says so twice (the return and the notice).
		await paidLate(first.orderId, minutes(3));
		await paidLate(first.orderId, minutes(3));

		expect((await stored(first.orderId)).status).toBe('cancelled');
		expect(bank.refunds).toHaveLength(1);
		await heldOnlyBy(second.orderId);

		await paidLate(second.orderId, minutes(4));
		expect((await stored(second.orderId)).status).toBe('placed');
		expect(bank.refunds).toHaveLength(1);
	});

	it.each([
		['the gateway says it is paid', { state: 'captured' as const }],
		['its bank is still deciding', { state: 'pending' as const }],
		['the gateway gives no answer', new Error('timeout')],
	])('names the first order and leaves it alone when %s', { timeout: 120_000 }, async (_when, said) => {
		const first = await (await page(ASMA))();
		const press = await page(ASMA, minutes(2), 'Howrah');
		bank.says.set((await attemptOf(first.orderId)).id, said);

		expect(await refused(press())).toEqual(
			expect.objectContaining({
				code: 'piece_order_being_paid',
				params: { orderNumber: first.orderNumber },
			}),
		);
		expect((await stored(first.orderId)).status).not.toBe('cancelled');
		await heldOnlyBy(first.orderId);
	});

	it('names an order staff made for the shopper, and never cancels it', { timeout: 120_000 }, async () => {
		const first = await (await page(ASMA))();
		const press = await page(ASMA, minutes(2), 'Howrah');
		await OrderModel.updateOne({ _id: first.orderId }, { $set: { channel: 'admin' } }).exec();
		// The shop never takes that order's place, so its piece reads as sold and Pay is off.
		expect(await refused(press())).toMatchObject({ code: 'pay_blocked' });
		// A read that is behind goes on to the stock itself, which has none.
		behind = 1;

		expect(await refused(press())).toMatchObject({
			code: 'piece_on_waiting_order',
			params: { orderNumber: first.orderNumber },
		});
		await heldOnlyBy(first.orderId);
	});
});
