import {
	MongoAdminOrderRepository,
	MongoDocumentNumberingRepository,
	MongoNumberAllocator,
	MongoTransactionManager,
	getMongoose,
	sessionFrom,
} from '@saha-textile/adapters-db-mongo';
import { CheckoutRequest, Coupon, OrderSettings, type CartViewLine, type Order } from '@saha-textile/contracts';
import {
	LAW_YEARS,
	StaleRevisionError,
	type CouponRepository,
	type CustomerRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import type { AddressBookService } from '../src/addresses/address-book.service';
import type { OrderStock } from '../src/admin-orders/order-stock';
import type { CartLinesService } from '../src/cart/cart-lines.service';
import { DocumentNumbersService } from '../src/orders-setup/document-numbers.service';
import { ShopCheckoutService } from '../src/shop-checkout/shop-checkout.service';
import type { ShopPaymentsService } from '../src/shop-checkout/shop-payments.service';
import type { GiftCardsService } from '../src/gift-cards/gift-cards.service';
import type { WalletService } from '../src/wallet/wallet.service';

/**
 * The shop's checkout as one copy of the API runs it, for the suites that race it: the real service over the real order
 * store, transaction manager and order numbers. What it reads (the bag, the address check, delivery charges, the rate,
 * a coupon) is handed in. Its hold on the pieces writes one row inside the order's own transaction, so a transaction
 * that is undone leaves no hold behind, exactly as the stock store's rows would not stay.
 */

export const NOW = new Date('2026-12-24T06:00:00.000Z');
export const HOLDS = 'checkout_race_holds';
export const shopper = (userId: string) => ({
	userId,
	sessionId: 's',
	audience: 'storefront' as const,
	role: null,
	permissions: [],
});

/** What the service reads, as it is "now": a test changes it between the page and Pay. */
export interface World {
	unitPriceINR: number;
	quantity: number;
	deliveryINR: number;
	coupon: { code: string; amountINR: number } | null;
	/** Rates of the other currencies; left out, one costs a rupee and has no mark-up. */
	rates?: Record<string, { rateFromINR: number; markupPercent: number }>;
}

export const line = (world: World): CartViewLine => ({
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

export const address = (city = 'Kolkata') => ({
	fullName: 'Ananya Das',
	line1: '12 Lake Road',
	city,
	state: 'West Bengal',
	subdivisionCode: 'WB',
	postalCode: '700029',
	countryCode: 'IN',
	mobile: { countryCallingCode: '91', number: '9830012345' },
});

export const request = (over: Record<string, unknown> = {}) =>
	CheckoutRequest.parse({
		delivery: { kind: 'new', address: address(), saveAs: null },
		billing: null,
		currency: 'INR',
		couponCodes: [],
		...over,
	});

/** One copy of the API: its own checkout service over the one database. */
export function checkoutCopy(
	/** What it reads, asked for at each read: a test may change it at any moment. */
	worldNow: () => World,
	options: {
		onStart: () => void;
		coupons?: Pick<CouponRepository, 'findByCode' | 'usesBy' | 'heldUses' | 'recordUse'>;
		/** The real stock of the order's pieces; left out, a hold is one row and there is always enough. */
		stock?: Pick<OrderStock, 'route' | 'reserve' | 'keepAgain'>;
		/** The real address check, and the customers whose saved addresses it is given. */
		addressBook?: Pick<AddressBookService, 'check' | 'keepFromOrder' | 'refuseNotOffered'>;
		customers?: Pick<CustomerRepository, 'findById'>;
		/** The real bag; left out, the one line above, always as many as asked for. */
		cart?: Pick<CartLinesService, 'current'>;
		/** The real payments; left out, a payment only starts, and an order with nothing due is placed. */
		payments?: ShopPaymentsService;
		/** The shopper's wallet and gift card balance; left out, they have neither. */
		balances?: { wallet: WalletService; giftCards: GiftCardsService };
	},
): ShopCheckoutService {
	return new ShopCheckoutService(
		(options.cart ?? {
			current: async () => ({
				id: 'cart_1',
				currency: 'INR',
				lines: [line(worldNow())],
				subtotalINR: 0,
				count: 1,
			}),
		}) as never,
		(options.addressBook ?? {
			// The address check's answer for an address in West Bengal, from the country data.
			check: async (input: ReturnType<typeof address>) => ({
				...input,
				line2: '',
				landmark: '',
				gstStateCode: '19',
				country: input.countryCode,
				altMobile: null,
			}),
			keepFromOrder: async () => undefined,
			refuseNotOffered: async () => undefined,
		}) as never,
		{
			tryCart: async () => ({
				status: 'priced',
				zone: 'domestic',
				amountINR: worldNow().deliveryINR,
				lines: [{ lineId: 'line_1', units: worldNow().quantity, discounted: false, route: 'ruleSet' }],
				groups: [],
			}),
		} as never,
		{
			convert: async (_amount: number, code: string) => ({
				currency: code,
				...(worldNow().rates?.[code] ?? { rateFromINR: 1, markupPercent: 0 }),
			}),
			listForShop: async () => [{ code: 'INR' }],
		} as never,
		{
			factsFor: async () => [
				{
					product: { tags: [] },
					facts: {
						categoryPaths: [['cat_saree']],
						currentSaleINR: null,
						regularSellingINR: worldNow().unitPriceINR,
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
		(options.stock ?? {
			route: async (order: object) => ({ ...order, shipsFromLocationId: 'loc_main' }),
			// The hold: one row, written in the order's own transaction.
			reserve: async (order: { id: string }, _lines: unknown, _by: unknown, context: TransactionContext) => {
				await getMongoose()
					.connection.collection(HOLDS)
					.insertOne({ orderId: order.id }, { session: sessionFrom(context) });
			},
			keepAgain: async (order: Order) => order,
		}) as never,
		(options.payments ?? {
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
			// An order made a moment ago: its own request is taking it to the gateway.
			earlier: async (orderId: string) => ({
				kind: 'beingPaid',
				order: await new MongoAdminOrderRepository().findById(orderId),
			}),
			waitingShares: async () => ({ orders: [], walletINR: 0, draws: [] }),
			leftForAnotherCurrency: async () => [],
			balancesOn: async () => ({ wallet: false, giftCards: false }),
			start: async () => {
				options.onStart();
				return { handoff: { kind: 'redirect', url: 'https://gateway.test/pay' } };
			},
		}) as never,
		(options.customers ?? {
			findById: async (id: string) => ({ id, addresses: [], displayName: 'Ananya Das', email: null }),
		}) as never,
		(options.coupons ?? {
			findByCode: async (code: string) => {
				const { coupon } = worldNow();
				return coupon && coupon.code === code
					? Coupon.parse({
							id: 'cpn_1',
							code,
							title: 'Welcome',
							kind: 'amountOff',
							value: coupon.amountINR,
							combines: false,
						})
					: null;
			},
			usesBy: async () => 0,
			heldUses: async () => [],
			recordUse: async () => true,
		}) as never,
		new MongoAdminOrderRepository(),
		{ get: async () => OrderSettings.parse({}) } as never,
		{ getSettings: async () => null } as never,
		new Map([
			['ccavenue', {}],
			['paypal', {}],
		]) as never,
		new MongoTransactionManager(),
		options.balances?.wallet ?? null,
		null,
		null,
		options.balances?.giftCards ?? null,
	);
}
