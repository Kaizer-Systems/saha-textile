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
import { type CartLine, CheckoutPlace, Coupon, type ProductVariant } from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { OrderStock } from '../src/admin-orders/order-stock';
import { CartLinesService } from '../src/cart/cart-lines.service';
import { pricedRow, type StockReach, stockFor } from '../src/catalog/catalog-read-model';
import { LocationStockMovement } from '../src/infra/location-stock-movement';
import { NOW, address, checkoutCopy, request, shopper, type World } from './checkout-copy';
import { Bank, paymentsCopy } from './payments-copy';

/**
 * A one-of-a-kind piece and the shopper who holds it, on the real replica set: the real bag, checkout, payments, order
 * steps, routing and stock.
 *
 * - Pay, Back, Pay again on the same checkout: the piece is still in stock for them, Pay stays on and goes back to the
 *   same order with a new attempt; one order, one hold, however many tabs press at once;
 * - another shopper reads "out of stock" meanwhile, in the bag and at the checkout;
 * - a hold that ended is taken again while the piece is free; sold meanwhile, the bag line says so;
 * - a changed checkout reads the piece as sold, unless the order holds a coupon it uses: then it takes its place.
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
const CODE = 'WELCOME500';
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
					const [seen] = stockFor([{ ...row, id: VARIANT }], reach ?? 'website') as [ProductVariant];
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
	const asked = (city: string, codes: string[]) =>
		request({ couponCodes: codes, delivery: { kind: 'new', address: address(city), saveAs: null } });
	const quote = (customer: string, at = NOW, city = 'Kolkata', codes: string[] = []) =>
		checkout().quote(asked(city, codes), shopper(customer), at);
	/** The page as it shows now, and its Pay. */
	const page = async (
		customer: string,
		at = NOW,
		city = 'Kolkata',
		codes: string[] = [],
		buyer: object = { kind: 'personal' },
	) => {
		const shown = await quote(customer, at, city, codes);
		let press = 0;
		return () =>
			checkout().place(
				CheckoutPlace.parse({
					...asked(city, codes),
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
	const refused = async (press: Promise<unknown>) =>
		press.then(
			() => null,
			(error: { getResponse?: () => { issues?: Array<{ code: string; params?: object }> } }) =>
				error.getResponse?.().issues?.[0],
		);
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
	});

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
		const first = await (await page(ASMA, NOW, 'Kolkata', [], business))();

		// The page prices as a person whatever is typed; Pay carries the business.
		expect((await quote(ASMA, minutes(2))).payBlocked).toBeNull();
		const again = { ...business, businessName: 'Rang Mahal' };
		expect((await (await page(ASMA, minutes(2), 'Kolkata', [], again))()).orderId).toBe(first.orderId);

		// Paid for as a person instead, it is another order, and the piece is on this one.
		expect(await refused((await page(ASMA, minutes(3)))())).toMatchObject({ code: 'out_of_stock' });
		expect(await OrderModel.countDocuments({})).toBe(1);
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

	it('reads the piece as sold for a changed checkout', { timeout: 120_000 }, async () => {
		const first = await (await page(ASMA))();

		// Another address: it would be a second order for the one piece.
		const elsewhere = await quote(ASMA, minutes(2), 'Howrah');
		expect(elsewhere.payBlocked).toBe('lineProblem');
		expect(elsewhere.lines[0]).toMatchObject({ problem: 'out_of_stock' });

		// More of it than the order keeps: the line is no longer the one the order was made from.
		bagLine = { ...bagLine, quantity: 2 };
		expect(await lineOf(ASMA)).toMatchObject({ problem: 'out_of_stock' });
		expect((await orders.findById(first.orderId))?.status).toBe('awaiting_payment');
		expect(await reserved()).toBe(1);
	});

	it('gives the piece to a changed checkout that takes the coupon over', { timeout: 120_000 }, async () => {
		await coupons.save(
			Coupon.parse({
				id: 'cpn_welcome',
				code: CODE,
				title: 'Welcome',
				kind: 'amountOff',
				value: 500,
				usesPerCustomer: 1,
				totalUses: 1,
			}),
			null,
		);
		const first = await (await page(ASMA, NOW, 'Kolkata', [CODE]))();

		const press = await page(ASMA, minutes(2), 'Howrah', [CODE]);
		const second = await press();

		expect(second.orderId).not.toBe(first.orderId);
		expect((await orders.findById(first.orderId))?.status).toBe('cancelled');
		expect((await orders.findById(second.orderId))?.status).toBe('awaiting_payment');
		expect(await reserved()).toBe(1);
		expect(
			(await CouponUseModel.find({}).lean<Array<{ orderId: string }>>().exec()).map((use) => use.orderId),
		).toEqual([second.orderId]);
	});
});
