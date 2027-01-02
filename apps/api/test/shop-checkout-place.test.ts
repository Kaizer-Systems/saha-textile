import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { Coupon, OrderSettings, type CartViewLine, type CheckoutPlace, type Order } from '@saha-textile/contracts';
import { CouponUsedUpError, DuplicateOrderKeyError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { ShopCheckoutService } from '../src/shop-checkout/shop-checkout.service';
import { EarlierOrderMoved } from '../src/shop-checkout/shop-payments.service';
import { payAsShown } from './pay-as-shown';

const NOW = new Date('2026-11-20T10:00:00.000Z');
const address = (countryCode: string, over: Record<string, unknown> = {}) => ({
	fullName: 'Ananya Das',
	line1: '12 Lake Road',
	city: countryCode === 'IN' ? 'Kolkata' : 'London',
	postalCode: countryCode === 'IN' ? '700029' : 'E1 6AN',
	countryCode,
	mobile: {
		countryCallingCode: countryCode === 'IN' ? '91' : '44',
		number: countryCode === 'IN' ? '9830012345' : '7700900123',
	},
	...over,
});
const cartLine = {
	id: 'l1',
	productId: 'p1',
	variationId: null,
	title: 'Kanjivaram saree',
	sku: '',
	quantity: 2,
	soldBy: 'piece',
	image: { assetId: 'med_1', roles: { card: [{ url: 'https://cdn.example/card.webp' }] } },
	options: [
		{ group: 'Blouse', code: 'blouse', value: 'Stitched', priceDeltaINR: 500 },
		{ group: '', code: 'fall', value: 'Yes', priceDeltaINR: 0 },
	],
	measurements: [{ code: 'bust', label: 'Bust', value: 34, unit: 'in' }],
	basePriceINR: 10_000,
	unitPriceINR: 10_000,
	mrpINR: 12_000,
	lineTotalINR: 20_000,
	problem: null,
	setHeading: null,
	children: [],
};

interface Options {
	/** What the bag says of its one line beside `cartLine`. */
	line?: Partial<CartViewLine>;
	currency?: string;
	existing?: Partial<Order> | null;
	create?: (order: Order) => Promise<Order>;
	findExisting?: (calls: number) => Partial<Order> | null;
	handoff?: boolean;
	cantShip?: boolean;
	groups?: unknown[];
	current?: Partial<Order> | null;
	/** The customer wallet (owner, 29 Nov): its balance, and what the order's wallet payments add up to. */
	walletBalance?: number;
	walletPaidINR?: number;
	/** Wallet brief W23: rupees an open dispute holds, and which dispute. */
	walletHeld?: number;
	walletHolds?: { orderNumber: string; amountINR: number; since: string }[];
	/** The shopper's own unpaid orders that hold a share of their balance, and what the wallet answers first. */
	waiting?: Partial<Order>[];
	spendRefusals?: Error[];
	/** No gateway set up (the test copy has no rupee gateway). */
	noGateways?: boolean;
}

function harness(options: Options = {}) {
	const calls: string[] = [];
	const updated: Order[] = [];
	let lookups = 0;
	const svc = new ShopCheckoutService(
		{ current: async () => ({ lines: [{ ...cartLine, ...options.line }] }) } as never,
		{
			refuseNotOffered: async () => undefined,
			check: async (input: { countryCode: string }) => ({ ...input, country: input.countryCode, state: '' }),
			keepFromOrder: async (_customerId: string, ordered: { choice: { saveAs?: string | null } | null }[]) => {
				for (const { choice } of ordered) if (choice?.saveAs) calls.push(`save:${choice.saveAs}`);
			},
		} as never,
		{
			tryCart: async () => ({
				status: options.cantShip ? 'cantShip' : 'priced',
				zone: 'domestic',
				amountINR: 200,
				lines: [
					{ lineId: 'l1', units: 2, discounted: false, route: options.cantShip ? 'cantShip' : 'ruleSet' },
				],
				groups: options.groups ?? [
					{ ruleSetId: 'rs_1', version: 2, trace: [] },
					{ ruleSetId: null, version: null, trace: [] },
				],
			}),
		} as never,
		{
			convert: async (_amount: number, code: string) => ({
				currency: code,
				rateFromINR: code === 'INR' ? 1 : 0.0094,
				markupPercent: code === 'INR' ? 0 : 6,
				amount: 0,
			}),
			listForShop: async () => [{ code: 'INR' }, { code: 'GBP' }],
		} as never,
		{
			factsFor: async () => [
				{
					product: { tags: [] },
					facts: {
						categoryPaths: [['cat_silk', 'cat_saree']],
						currentSaleINR: 9_500,
						regularSellingINR: 10_000,
					},
				},
			],
		} as never,
		{
			orderNumber: async () => 'ST-2611-000001',
			skipOrderNumber: async () => void calls.push('skipNumber'),
		} as never,
		{
			route: async (o: object) => ({ ...o, shipsFromLocationId: 'loc_main' }),
			reserve: async () => void calls.push('reserve'),
			keepAgain: async (o: object) => {
				calls.push('reserve');
				return o;
			},
		} as never,
		{
			waitingShares: async () => ({ orders: options.waiting ?? [], walletINR: 0, draws: [] }),
			leftForAnotherCurrency: async () => [],
			balancesOn: async () => ({ wallet: false, giftCards: false }),
			earlier: async (id: string) => (calls.push(`earlier:${id}`), { kind: 'gone' }),
			spendWallet: async (_order: Order, share: { takesINR: number }) => {
				const refusal = options.spendRefusals?.shift();
				if (refusal) throw refusal;
				calls.push(`spend:${share.takesINR}`);
				return { id: 'pay_w', method: 'wallet', state: 'received', amountINR: share.takesINR };
			},
			// The order money rule's answer, as this stand-in can give it: what the balances paid against the total.
			placeWhenNothingDue: async (order: Order) => {
				if ((options.walletPaidINR ?? 0) < order.totalINR) return order;
				calls.push('placeWhenNothingDue');
				return { ...order, status: 'placed' };
			},
			start: async (order: Order, locale: string) => {
				calls.push(`start:${locale}`);
				return {
					handoff: options.handoff === false ? null : { kind: 'redirect', url: 'https://gateway.test' },
				};
			},
		} as never,
		{ findById: async () => ({ id: 'cus_1', addresses: [], displayName: null, email: null }) } as never,
		{ findByCode: async () => null } as never,
		{
			findByIdempotencyKey: async () => {
				lookups += 1;
				return options.findExisting ? options.findExisting(lookups) : (options.existing ?? null);
			},
			findByCheckoutKey: async () => null,
			listKeepingPieces: async () => [],
			findById: async () => (options.current === undefined ? null : options.current),
			countPlacedByCustomer: async () => 0,
			create: options.create ?? (async (order: Order) => order),
			update: async (order: Order) => (updated.push(order), order),
		} as never,
		{ get: async () => OrderSettings.parse({}) } as never,
		{ getSettings: async () => null } as never,
		new Map(
			options.noGateways
				? []
				: [
						['ccavenue', {}],
						['paypal', {}],
					],
		) as never,
		{ withTransaction: async <T>(work: (context: object) => Promise<T>) => work({}) } as never,
		(options.walletBalance === undefined
			? null
			: {
					available: async () => options.walletBalance,
					balance: async () => (options.walletBalance ?? 0) + (options.walletHeld ?? 0),
					holds: async () => options.walletHolds ?? [],
				}) as never,
		(options.walletPaidINR === undefined
			? null
			: {
					listByOrder: async () => [
						{ method: 'wallet', state: 'received', amountINR: options.walletPaidINR },
						{ method: 'gateway', state: 'received', amountINR: 99 },
					],
				}) as never,
	);
	return { svc, calls, updated };
}

const principal = { userId: 'cus_1', sessionId: 's', audience: 'storefront', role: null, permissions: [] } as never;
const place = (currency = 'INR', saveAs: string | null = 'Home'): CheckoutPlace =>
	({
		buyer: { kind: 'personal' },
		delivery: { kind: 'new', address: address('IN'), saveAs },
		billing: { kind: 'new', address: address('IN'), saveAs: null },
		addressInIndia: null,
		currency,
		couponCodes: [],
		useWallet: false,
		idempotencyKey: 'key-0123456789abcdef',
	}) as never;
/** What `place()` chooses, as the order it made keeps it. */
const chosen = {
	currency: 'INR',
	coupons: [],
	addresses: {
		delivery: { ...address('IN'), country: 'IN', state: '' },
		billing: { ...address('IN'), country: 'IN', state: '' },
		billingSameAsDelivery: false,
		addressInIndia: null,
		invoice: { needed: false },
	},
};

describe('shop checkout Pay: a new order', () => {
	it('refuses a shopper who is not signed in', async () => {
		await expect(payAsShown(harness().svc, place(), undefined, 'en', NOW)).rejects.toBeInstanceOf(
			UnauthorizedException,
		);
	});

	it('saves a named address, freezes the cart as order lines, holds the pieces and starts the payment', async () => {
		let made: Order | null = null;
		const { svc, calls } = harness({
			create: async (order) => {
				made = order;
				return order;
			},
		});
		const handoff = await payAsShown(svc, place(), principal, 'bn', NOW);
		expect(handoff).toMatchObject({ orderNumber: 'ST-2611-000001', handoff: { kind: 'redirect' } });
		expect(calls).toEqual(['reserve', 'save:Home', 'start:bn']);
		const order = made as unknown as Order;
		expect(order).toMatchObject({
			gateway: 'ccavenue',
			shipsFromLocationId: 'loc_main',
			buyer: { name: 'Ananya Das', email: null },
			// Pay pressed now: still unpaid a day later, the sweep cancels it.
			lastPayAt: NOW.toISOString(),
		});
		expect(order.shipping?.ruleSets).toEqual([{ id: 'rs_1', version: 2, name: '' }]);
		expect(order.currencyRecord).toMatchObject({ source: 'home', inrPerUnit: 1 });
		expect(order.lines[0]).toMatchObject({
			sku: 'p1',
			attributes: { Blouse: 'Stitched', fall: 'Yes' },
			imageUrl: 'https://cdn.example/card.webp',
			// A sale that began after the bag was priced is read beside the line, but ₹10,000 is what is charged.
			pricing: {
				regularUnitINR: 10_000,
				mrpUnitINR: 12_000,
				saleUnitINR: null,
				saleEventId: null,
				discounted: true,
			},
			categoryIds: ['cat_silk', 'cat_saree'],
		});
		expect(order.lines[0]?.addons.map((addon) => addon.code)).toEqual(['blouse', 'bust']);
	});

	it('keeps the sale the bag was priced in on the order line: its regular price, its price and its event', async () => {
		let made: Order | null = null;
		const { svc } = harness({
			line: {
				basePriceINR: 8_000,
				unitPriceINR: 8_500,
				lineTotalINR: 17_000,
				sale: { eventId: 'evt_puja', regularINR: 10_000, saleINR: 8_000 },
			},
			create: async (order) => {
				made = order;
				return order;
			},
		});
		await payAsShown(svc, place(), principal, 'bn', NOW);
		const order = made as unknown as Order;
		expect(order.lines[0]).toMatchObject({
			unitPriceINR: 8_500,
			pricing: { regularUnitINR: 10_000, saleUnitINR: 8_000, saleEventId: 'evt_puja' },
		});
	});

	it('pays in pounds through PayPal, converting with the markup', async () => {
		let made: Order | null = null;
		const { svc } = harness({
			groups: [],
			create: async (order) => {
				made = order;
				return order;
			},
		});
		await payAsShown(svc, place('GBP', null), principal, 'en', NOW);
		const order = made as unknown as Order;
		expect(order).toMatchObject({ gateway: 'paypal', currencyRecord: { source: 'fetch' } });
		expect(order.currencyRecord?.inrPerUnit).toBeCloseTo(106.38, 1);
		expect(order.lines[0]?.unitPricePaid).toBe(Math.round(10_000 * 0.0094 * 1.06 * 100) / 100);
	});

	it('refuses Pay while a piece can’t go there, and when the gateway gives no way to pay', async () => {
		await expect(payAsShown(harness({ cantShip: true }).svc, place(), principal, 'en', NOW)).rejects.toBeInstanceOf(
			ConflictException,
		);
		await expect(payAsShown(harness({ handoff: false }).svc, place(), principal, 'en', NOW)).rejects.toBeInstanceOf(
			ConflictException,
		);
	});

	it('takes another number when the one it took is already used', async () => {
		let tries = 0;
		const { svc, calls } = harness({
			create: async (order) => {
				tries += 1;
				if (tries === 1) throw new DuplicateOrderKeyError('orderNumber');
				return order;
			},
		});
		await payAsShown(svc, place(), principal, 'en', NOW);
		expect(tries).toBe(2);
		expect(calls).toContain('skipNumber');
	});

	it('makes its order when the one another press had made was cancelled in between', async () => {
		let tries = 0;
		const { svc } = harness({
			create: async (order) => {
				tries += 1;
				if (tries === 1) throw new DuplicateOrderKeyError('checkoutKey');
				return order;
			},
		});
		expect((await payAsShown(svc, place(), principal, 'en', NOW)).orderNumber).toBe('ST-2611-000001');
		expect(tries).toBe(2);
	});

	it('answers a double press with the order the first press made, and gives up when there is none', async () => {
		const first = {
			id: 'ord_1',
			orderNumber: 'ST-1',
			status: 'awaiting_payment',
			holdUntil: '2026-11-20T10:10:00.000Z',
			locale: null,
			lines: [{ held: true }],
			...chosen,
			history: [],
			revision: 1,
		};
		const twice = harness({
			findExisting: (calls) => (calls === 1 ? null : (first as never)),
			create: async () => {
				throw new DuplicateOrderKeyError('idempotencyKey');
			},
		});
		expect((await payAsShown(twice.svc, place(), principal, 'en', NOW)).orderNumber).toBe('ST-1');
		const gone = harness({
			create: async () => {
				throw new DuplicateOrderKeyError('idempotencyKey');
			},
		});
		await expect(payAsShown(gone.svc, place(), principal, 'en', NOW)).rejects.toBeInstanceOf(
			DuplicateOrderKeyError,
		);
		const broken = harness({
			create: async () => {
				throw new Error('database down');
			},
		});
		await expect(payAsShown(broken.svc, place(), principal, 'en', NOW)).rejects.toThrow('database down');
	});
});

describe('shop checkout Pay: an order already made', () => {
	const existing = (over: Record<string, unknown>) =>
		({
			id: 'ord_1',
			orderNumber: 'ST-1',
			status: 'awaiting_payment',
			holdUntil: null,
			locale: 'en',
			lines: [{ held: false, soldBy: 'piece' }],
			...chosen,
			history: [],
			revision: 1,
			...over,
		}) as never;

	it('answers a placed order as it stands, and refuses a cancelled one, naming the order in its place', async () => {
		const placed = await harness({ existing: existing({ status: 'placed' }) }).svc.place(
			place(),
			principal,
			'en',
			NOW,
		);
		expect(placed).toMatchObject({ orderNumber: 'ST-1', handoff: { kind: 'none' } });
		const cancelled = (history: unknown[]) =>
			harness({ existing: existing({ status: 'cancelled', history }) }).svc.place(place(), principal, 'en', NOW);
		await expect(cancelled([])).rejects.toMatchObject({
			response: { issues: [{ code: 'order_not_payable', params: { status: 'cancelled' } }] },
		});
		const replaced = (coupon?: string) => [
			{
				id: 'h1',
				at: NOW.toISOString(),
				kind: 'status',
				to: 'cancelled',
				detail: { replacedBy: 'ST-2', ...(coupon ? { coupon } : {}) },
			},
		];
		await expect(cancelled(replaced())).rejects.toMatchObject({
			response: { issues: [{ code: 'piece_order_being_paid', params: { orderNumber: 'ST-2' } }] },
		});
		await expect(cancelled(replaced('TENOFF'))).rejects.toMatchObject({
			response: {
				issues: [{ code: 'coupon_order_being_paid', params: { orderNumber: 'ST-2', coupon: 'TENOFF' } }],
			},
		});
	});

	it('holds the pieces again on the order as it reads now, or as it was when it can’t be read', async () => {
		const reread = harness({ existing: existing({}), current: existing({ revision: 2 }) });
		await reread.svc.place(place(), principal, 'en', NOW);
		expect(reread.calls).toContain('reserve');
		const unread = harness({ existing: existing({}), current: null });
		await unread.svc.place(place(), principal, 'en', NOW);
		expect(unread.calls).toContain('reserve');
		const held = harness({
			existing: existing({}),
			current: existing({ lines: [{ held: true, soldBy: 'piece' }] }),
		});
		await held.svc.place(place(), principal, 'en', NOW);
		expect(held.calls).not.toContain('reserve');
	});

	it('goes no further with it once the shopper chose something else, unless the price is still what they saw', async () => {
		const waiting = () =>
			harness({
				existing: existing({
					holdUntil: '2026-11-20T10:10:00.000Z',
					lines: [{ held: true }],
					totalINR: 20_200,
				}),
			});
		const shown = await waiting().svc.quote(place(), principal, NOW);
		const pay = (h: ReturnType<typeof harness>, over: Partial<CheckoutPlace>) =>
			h.svc.place(
				{
					...place(),
					seen: shown.seen,
					expected: { total: shown.totals.total, walletTakes: 0 },
					...over,
				},
				principal,
				'en',
				NOW,
			);
		const howrah = address('IN', { city: 'Howrah' }) as never;
		const moved = waiting();
		await expect(pay(moved, { delivery: { kind: 'new', address: howrah, saveAs: null } })).rejects.toMatchObject({
			response: {
				issues: [{ code: 'checkout_amount_changed', params: { totalBefore: 20_200, totalAfter: 20_200 } }],
			},
		});
		expect(moved.calls).toEqual([]);
		// "Same as delivery address" ticked since, and a code nobody knows: only the first changes what they saw.
		await expect(pay(waiting(), { billing: null })).rejects.toMatchObject({
			response: { issues: [{ code: 'checkout_amount_changed' }] },
		});
		const typo = waiting();
		expect((await pay(typo, { couponCodes: ['TENOF'] })).orderNumber).toBe('ST-1');
		expect(typo.calls).toEqual(['start:en']);
	});

	it('pays at the time given, or now', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(NOW);
		const live = harness({
			existing: existing({ holdUntil: '2026-11-20T10:10:00.000Z', lines: [{ held: true }] }),
		});
		await expect(live.svc.place(place(), principal, 'en')).resolves.toMatchObject({ orderNumber: 'ST-1' });
		vi.useRealTimers();
	});
});

describe('shop checkout: the customer’s wallet (owner, 29 Nov)', () => {
	const withWallet = (over: Record<string, unknown> = {}) =>
		({ ...(place() as object), useWallet: true, ...over }) as never;

	it('shows the balance and what it takes in rupees, and nothing when unticked or empty', async () => {
		const quote = await harness({ walletBalance: 5_000 }).svc.quote(withWallet(), principal, NOW);
		expect(quote.wallet).toEqual({
			balanceINR: 5_000,
			takesINR: 5_000,
			takes: 5_000,
			inrPerUnit: null,
			toPay: 15_200,
			heldINR: 0,
			holds: [],
		});
		const off = await harness({ walletBalance: 5_000 }).svc.quote(
			{ ...(place() as object) } as never,
			principal,
			NOW,
		);
		expect(off.wallet).toMatchObject({ takesINR: 0, takes: 0 });
		expect((await harness({ walletBalance: 0 }).svc.quote(withWallet(), principal, NOW)).wallet).toBeNull();
		expect((await harness().svc.quote(withWallet(), principal, NOW)).wallet).toBeNull();
	});

	it('shows a wallet a dispute holds whole, greyed, with the dispute named, and takes nothing from it (W23)', async () => {
		const hold = { orderNumber: 'ST-2611-881068', amountINR: 4_680, since: '2026-11-30T04:00:00.000Z' };
		const quote = await harness({ walletBalance: 0, walletHeld: 4_680, walletHolds: [hold] }).svc.quote(
			withWallet(),
			principal,
			NOW,
		);
		expect(quote.wallet).toMatchObject({ balanceINR: 0, takesINR: 0, heldINR: 4_680, holds: [hold] });
	});

	it('takes pounds off at our rate today, with the rate per pound', async () => {
		const quote = await harness({ walletBalance: 5_000 }).svc.quote(
			withWallet({ currency: 'GBP' }),
			principal,
			NOW,
		);
		expect(quote.wallet).toMatchObject({ takesINR: 5_000, takes: 49.82, inrPerUnit: 100.36 });
	});

	it('lets an order the wallet pays in full through with no gateway set up, and only then (W2)', async () => {
		const whole = await harness({ walletBalance: 30_000, noGateways: true }).svc.quote(
			withWallet(),
			principal,
			NOW,
		);
		expect(whole.payBlocked).toBeNull();
		const part = await harness({ walletBalance: 5_000, noGateways: true }).svc.quote(withWallet(), principal, NOW);
		expect(part.payBlocked).toBe('noGateway');
		const unticked = await harness({ walletBalance: 30_000, noGateways: true }).svc.quote(
			{ ...(place() as object) } as never,
			principal,
			NOW,
		);
		expect(unticked.payBlocked).toBe('noGateway');
	});

	it('pays the wallet’s share with the order, and starts the gateway for the rest', async () => {
		const h = harness({ walletBalance: 5_000, walletPaidINR: 5_000 });
		const handoff = await payAsShown(h.svc, withWallet(), principal, 'en', NOW);
		expect(h.calls).toEqual(['reserve', 'spend:5000', 'save:Home', 'start:en']);
		expect(handoff.handoff).toEqual({ kind: 'redirect', url: 'https://gateway.test' });
		// The order's money reads the share at once: ₹5,000 paid, the rest due.
		expect(h.updated.at(-1)?.balance).toMatchObject({ paidINR: 5_000, dueINR: 15_200 });
		expect(h.updated.at(-1)?.paymentStatus).toBe('part_paid');
	});

	it('places an order the wallet pays in full, with nothing to pay at a gateway', async () => {
		const h = harness({ walletBalance: 30_000, walletPaidINR: 20_200 });
		const handoff = await payAsShown(h.svc, withWallet(), principal, 'en', NOW);
		expect(h.calls).toEqual(['reserve', 'spend:20200', 'save:Home', 'placeWhenNothingDue']);
		expect(handoff.handoff).toEqual({ kind: 'none' });
	});

	it('stops Pay when what the wallet pays, or the price, moved since the screen showed it (Q7)', async () => {
		const options: Options = { walletBalance: 5_000, walletPaidINR: 5_000 };
		const h = harness(options);
		const shown = await h.svc.quote(withWallet(), principal, NOW);
		options.walletBalance = 4_000;
		const pay = (over: Record<string, unknown>) =>
			h.svc.place(withWallet({ seen: shown.seen, ...over }), principal, 'en', NOW);
		await expect(pay({ expected: { total: 20_200, walletTakes: 5_000 } })).rejects.toMatchObject({
			response: {
				issues: [
					expect.objectContaining({
						code: 'checkout_amount_changed',
						params: expect.objectContaining({ totalBefore: 20_200, walletTakesAfter: 4_000 }),
					}),
				],
			},
		});
		// A page that sent no figures of its own is refused the same way.
		await expect(pay({})).rejects.toMatchObject({
			response: { issues: [expect.objectContaining({ code: 'checkout_amount_changed' })] },
		});
		expect(h.calls).toEqual([]);
		options.walletBalance = 5_000;
		await pay({});
		expect(h.calls).toContain('spend:5000');
	});

	it('tries again when a balance or an order in the way moved while Pay was on its way', async () => {
		const short = () =>
			new ConflictException({ message: 'Validation failed', issues: [{ code: 'wallet_balance_changed' }] });
		// Nobody holds the missing share: it came back in between.
		const back = harness({ walletBalance: 5_000, walletPaidINR: 5_000, spendRefusals: [short()] });
		await payAsShown(back.svc, withWallet(), principal, 'en', NOW);
		expect(back.calls).toContain('spend:5000');
		// The order that held it ended by itself before it was judged.
		const ended = harness({
			walletBalance: 5_000,
			walletPaidINR: 5_000,
			spendRefusals: [short()],
			waiting: [{ id: 'ord_earlier', orderNumber: 'ST-0', channel: 'shop' }],
		});
		await payAsShown(ended.svc, withWallet(), principal, 'en', NOW);
		expect(ended.calls).toContain('earlier:ord_earlier');
		expect(ended.calls).toContain('spend:5000');
	});
});

describe('shop checkout Pay: another order in the way, and what a line or an address brings', () => {
	/** The shopper's earlier unpaid order, which holds the last piece. */
	const earlier = {
		id: 'ord_0',
		orderNumber: 'ST-0',
		channel: 'shop',
		status: 'awaiting_payment',
		lines: [{ held: true, sku: 'SAR-1' }],
		coupons: [],
	} as unknown as Order;
	const free = (attempts: number) => ({ kind: 'free', order: earlier, attempts });
	const soldOut = () =>
		new ConflictException({
			message: 'Validation failed',
			issues: [{ path: 'lines', code: 'out_of_stock', params: { sku: 'SAR-1' } }],
		});
	/** The order in the way holds the only piece: keeping it works once that order gave it back. */
	const inTheWay = (replace: (attempts: number) => void) => {
		const h = harness();
		const seen = { replaced: [] as number[], judged: 0, created: [] as Order[] };
		const at = { givenBack: false };
		Object.assign(h.svc, {
			stock: {
				route: async (order: object) => order,
				reserve: async () => {
					if (!at.givenBack) throw soldOut();
				},
			},
			orders: {
				findByIdempotencyKey: async () => null,
				findByCheckoutKey: async () => null,
				countPlacedByCustomer: async () => 0,
				listKeepingPieces: async () => [earlier],
				create: async (order: Order) => (seen.created.push(order), order),
			},
			payments: {
				waitingShares: async () => ({ orders: [], walletINR: 0, draws: [] }),
				leftForAnotherCurrency: async () => [],
				earlier: async () => free(++seen.judged),
				replaceWithin: async (one: { attempts: number }) => {
					seen.replaced.push(one.attempts);
					replace(one.attempts);
					at.givenBack = true;
				},
				placeWhenNothingDue: async (order: Order) => order,
				start: async () => ({ handoff: { kind: 'redirect', url: 'https://gateway.test' } }),
			},
		});
		return { ...h, seen };
	};

	it('judges an earlier order again when it moved, and takes its place as it stands then', async () => {
		const h = inTheWay((attempts) => {
			if (attempts === 1) throw new EarlierOrderMoved(earlier);
		});
		const paid = await payAsShown(h.svc, place(), principal, 'en', NOW);
		expect(paid.handoff).toMatchObject({ kind: 'redirect' });
		expect(h.seen).toMatchObject({ judged: 2, replaced: [1, 2] });
		expect(h.seen.created).toHaveLength(1);
		expect(h.seen.created[0]?.history[0]?.detail).toMatchObject({ replaces: 'ST-0' });
	});

	it('names an earlier order that never stops moving, after five tries, and makes none', async () => {
		const h = inTheWay(() => {
			throw new EarlierOrderMoved(earlier);
		});
		await expect(payAsShown(h.svc, place(), principal, 'en', NOW)).rejects.toMatchObject({
			status: 409,
			response: { issues: [{ code: 'piece_order_being_paid', params: { orderNumber: 'ST-0' } }] },
		});
		// The first try found the piece gone; the four after it met the order moving.
		expect(h.seen.replaced).toEqual([1, 2, 3, 4]);
		expect(h.seen.created).toEqual([]);
	});

	it('refuses Pay from an account that is no shopper’s, before anything is read', async () => {
		const h = harness();
		const staff = { ...(principal as object), audience: 'admin' } as never;
		for (const who of [undefined, staff])
			await expect(h.svc.place({ ...place(), seen: 'x' }, who, 'en', NOW)).rejects.toBeInstanceOf(
				UnauthorizedException,
			);
		expect(h.calls).toEqual([]);
	});

	it('starts no payment for an order the shopper’s other tab took the place of meanwhile', async () => {
		const h = harness();
		const start = vi.fn();
		Object.assign((h.svc as unknown as { payments: object }).payments, {
			placeWhenNothingDue: async (order: Order) => ({
				...order,
				status: 'cancelled',
				history: [
					...order.history,
					{
						id: 'h2',
						at: NOW.toISOString(),
						kind: 'status',
						to: 'cancelled',
						detail: { replacedBy: 'ST-2' },
					},
				],
			}),
			start,
		});
		await expect(payAsShown(h.svc, place(), principal, 'en', NOW)).rejects.toMatchObject({
			response: { issues: [{ code: 'piece_order_being_paid', params: { orderNumber: 'ST-2' } }] },
		});
		expect(start).not.toHaveBeenCalled();
	});

	it('speaks the page’s language for an older order that kept none', async () => {
		const old = {
			id: 'ord_1',
			orderNumber: 'ST-1',
			status: 'awaiting_payment',
			holdUntil: '2026-11-20T10:10:00.000Z',
			lines: [{ held: true }],
			totalINR: 20_200,
			...chosen,
			history: [],
			revision: 1,
		};
		const h = harness({ existing: old as never });
		await h.svc.place({ ...place(), seen: 'x' }, principal, 'bn', NOW);
		expect(h.calls).toEqual(['start:bn']);
	});

	it('passes over a coupon use whose order is gone, and tries the use again', async () => {
		const h = harness({ current: null });
		const taken = [new CouponUsedUpError('cpn_ten', 'buyer')];
		const coupon = Coupon.parse({
			id: 'cpn_ten',
			code: 'TEN',
			title: 'TEN',
			kind: 'percentOff',
			value: 10,
			combines: true,
			includeSaleItems: true,
		});
		const recordUse = vi.fn(async () => {
			const refusal = taken.shift();
			if (refusal) throw refusal;
			return true;
		});
		Object.assign(h.svc, {
			coupons: {
				findByCode: async () => coupon,
				usesBy: async () => 0,
				heldUses: async () => ['ord_gone'],
				recordUse,
			},
		});
		const paid = await payAsShown(h.svc, { ...place(), couponCodes: ['TEN'] }, principal, 'en', NOW);
		expect(paid.orderNumber).toBe('ST-2611-000001');
		expect(recordUse).toHaveBeenCalledTimes(2);
		expect(h.calls.filter((call) => call.startsWith('earlier:'))).toEqual([]);
	});

	// The piece in the bag, ₹20,000, is filed in Silk, which stands under Sarees.
	it.each([
		['filed in it', 'cat_silk', false, 2_000],
		['filed under it, its sub-categories included', 'cat_saree', true, 2_000],
		['filed under it, its sub-categories left out', 'cat_saree', false, null],
	])('takes the coupon of a category for a piece %s', async (_name, categoryId, includeSubcategories, amountINR) => {
		const h = harness({});
		const coupon = Coupon.parse({
			id: 'cpn_ten',
			code: 'TEN',
			title: 'TEN',
			kind: 'percentOff',
			value: 10,
			scope: { kind: 'categories', categoryIds: [categoryId], includeSubcategories },
		});
		Object.assign(h.svc, {
			coupons: { findByCode: async () => coupon, usesBy: async () => 0, heldUses: async () => [] },
		});
		const shown = await h.svc.quote({ ...place(), couponCodes: ['TEN'] }, principal, NOW);
		expect(shown.coupons.map((row) => row.amountINR)).toEqual(amountINR === null ? [] : [amountINR]);
		expect(shown.couponRefusals).toEqual(amountINR === null ? [{ code: 'TEN', refusal: 'nothingEligible' }] : []);
	});

	it('keeps on the order that a piece is made to order, and rounds the total to a whole rupee', async () => {
		const made: Order[] = [];
		const h = harness({ create: async (order) => (made.push(order), order) });
		const line = { ...cartLine, madeToOrder: true, unitPriceINR: 10_000.2, lineTotalINR: 20_000.4 };
		const fallPico = {
			role: 'extra',
			key: 'x',
			parentKey: null,
			level: null,
			productId: 'p_fall',
			title: 'Fall and pico',
			sku: 'FALL',
			image: null,
			variantId: 'v_fall',
			variantLabel: null,
			quantity: 1,
			priceINR: 0,
			mrpINR: null,
		};
		const bag = (children: unknown[]) => ({
			cart: { current: async () => ({ lines: [{ ...line, children }] }) },
		});
		Object.assign(h.svc, bag([fallPico]));
		const shown = await h.svc.quote(place(), principal, NOW);
		expect(shown.totals).toMatchObject({ goods: 20_000.4, totalINR: 20_200, roundOffINR: -0.4 });
		await payAsShown(h.svc, place(), principal, 'en', NOW);
		expect(made[0]).toMatchObject({ totalINR: 20_200, lines: [{ madeToOrder: true, held: false }, {}] });
		// Pay carries what comes with the piece too: a bag without it is not what the shopper saw.
		Object.assign(h.svc, bag([]));
		expect((await h.svc.quote(place(), principal, NOW)).seen).not.toBe(shown.seen);
	});

	it('prices a parcel to a country without postal codes with none', async () => {
		const tried: { delivery: unknown }[] = [];
		const h = harness();
		const { shipping } = h.svc as unknown as { shipping: { tryCart: (request: never) => Promise<unknown> } };
		const { tryCart } = shipping;
		shipping.tryCart = async (request: never) => (tried.push(request), tryCart(request));
		const delivery = { kind: 'new', address: address('HK', { postalCode: '' }), saveAs: null } as never;
		await h.svc.quote({ ...place(), delivery }, principal, NOW);
		expect(tried[0]?.delivery).toEqual({ country: 'HK', state: '', pincode: null });
		await h.svc.quote(place(), principal, NOW);
		expect(tried[1]?.delivery).toEqual({ country: 'IN', state: '', pincode: '700029' });
	});
});
