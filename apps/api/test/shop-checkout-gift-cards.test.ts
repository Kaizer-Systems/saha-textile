import { OrderSettings, type CheckoutPlace, type Order } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { ShopCheckoutService } from '../src/shop-checkout/shop-checkout.service';
import { payAsShown } from './pay-as-shown';

/**
 * Gift cards at checkout (brief "Gift cards", 7 Dec 2026): cards in the bag never ship, take coupons or go on an invoice
 * but count in the total; the gift card balance goes first (switched off with a card in the bag), then the wallet.
 */

const NOW = new Date('2026-12-07T05:00:00.000Z');
const address = {
	fullName: 'Priya Sharma',
	line1: '14 Lake Gardens',
	city: 'Kolkata',
	postalCode: '700045',
	countryCode: 'IN',
	mobile: { countryCallingCode: '91', number: '9000000001' },
};
const goods = {
	id: 'l1',
	productId: 'p1',
	variationId: null,
	title: 'Peacock Blue Kantha',
	sku: 'S1',
	quantity: 1,
	soldBy: 'piece',
	image: null,
	options: [],
	measurements: [],
	basePriceINR: 5_900,
	unitPriceINR: 5_900,
	mrpINR: null,
	lineTotalINR: 5_900,
	problem: null,
	setHeading: null,
	children: [],
};
const giftLine = (over: Record<string, unknown> = {}) => ({
	...goods,
	id: 'lgc',
	productId: 'gift-card',
	variationId: 'gcd_1',
	title: 'Gift card',
	sku: 'GIFT-CARD',
	unitPriceINR: 5_000,
	basePriceINR: 5_000,
	lineTotalINR: 5_000,
	giftCard: {
		designId: 'gcd_1',
		occasionId: 'gco_1',
		designName: 'Durga Puja',
		textTone: 'light',
		amount: 5_000,
		currency: 'INR',
		amountINR: 5_000,
		delivery: 'send',
		recipientName: 'Riya',
		recipientContact: 'riya@example.com',
		recipientMobile: { countryCallingCode: '91', number: '9830012345' },
		fromName: 'Ananya',
		message: '',
		sendAt: null,
		...over,
	},
});

interface Options {
	lines?: unknown[];
	/** What the gift card plan says (left out: no gift card service). */
	plan?: { view: unknown; draws: unknown[]; promoPaise: number } | 'auto';
	take?: { payment: unknown; discounts: unknown[] };
	wallet?: number;
	noGateways?: boolean;
	paidByTenders?: { method: string; amountINR: number }[];
}

function harness(options: Options = {}) {
	const orderCard = vi.fn(async (lineId: string, choice: { amount: number; currency: string }) => ({
		lineId,
		amountINR: choice.currency === 'INR' ? choice.amount : 8_000,
		amount: choice.amount,
		currency: choice.currency,
	}));
	const made: Order[] = [];
	const updated: Order[] = [];
	const planned: unknown[] = [];
	const giftCards =
		options.plan === undefined
			? null
			: {
					plan: vi.fn(
						async (
							_customerId: string,
							input: { giftCardInBag: boolean; use: boolean; duePaise: number },
						) => {
							planned.push(input);
							if (options.plan !== 'auto') return options.plan;
							return {
								view: {
									balanceINR: 3_700,
									takesINR: input.giftCardInBag || !input.use ? 0 : 3_200,
									takes: 0,
									draws: [],
									blocked: input.giftCardInBag ? 'giftCardInBag' : null,
								},
								draws: [],
								promoPaise: 0,
							};
						},
					),
					take: vi.fn(async () => options.take ?? { payment: null, discounts: [] }),
				};
	const svc = new ShopCheckoutService(
		{ current: async () => ({ lines: options.lines ?? [goods] }) } as never,
		{
			refuseNotOffered: async () => undefined,
			check: async (input: { countryCode: string }) => ({ ...input, country: input.countryCode, state: '' }),
			keepFromOrder: async () => undefined,
		} as never,
		{
			tryCart: vi.fn(async () => ({
				status: 'priced',
				zone: 'domestic',
				amountINR: 45,
				lines: [{ lineId: 'l1', units: 1, discounted: false, route: 'ruleSet' }],
				groups: [],
			})),
		} as never,
		{
			convert: async (_amount: number, code: string) => ({
				currency: code,
				rateFromINR: code === 'INR' ? 1 : 0.0118,
				markupPercent: code === 'INR' ? 0 : 6,
				amount: 0,
			}),
			listForShop: async () => [{ code: 'INR' }, { code: 'USD' }],
		} as never,
		{
			factsFor: vi.fn(async (rows: unknown[]) =>
				rows.map(() => ({
					product: { tags: [] },
					facts: { categoryPaths: [], currentSaleINR: null, regularSellingINR: 5_900 },
				})),
			),
		} as never,
		{ orderNumber: async () => 'ST-2612-000001' } as never,
		{
			route: async (o: object) => ({ ...o, shipsFromLocationId: 'loc_main' }),
			reserve: async () => undefined,
		} as never,
		{
			waitingShares: async () => ({ orders: [], walletINR: 0, draws: [] }),
			leftForAnotherCurrency: async () => [],
			spendWallet: async (_order: Order, share: { takesINR: number }) => ({
				id: 'pay_w',
				method: 'wallet',
				state: 'received',
				amountINR: share.takesINR,
			}),
			// The order money rule's answer, as this stand-in can give it: what the balances paid against the total.
			placeWhenNothingDue: async (order: Order) => {
				const paid = (options.paidByTenders ?? []).reduce((sum, tender) => sum + tender.amountINR, 0);
				return paid > 0 && paid >= order.totalINR ? { ...order, status: 'placed' } : order;
			},
			start: async () => ({ handoff: { kind: 'redirect', url: 'https://gateway.test' } }),
		} as never,
		{ findById: async () => ({ id: 'cus_1', addresses: [], displayName: 'Priya', email: null }) } as never,
		{ findByCode: async () => null } as never,
		{
			findByIdempotencyKey: async () => null,
			findByCheckoutKey: async () => null,
			listKeepingPieces: async () => [],
			findById: async () => null,
			countPlacedByCustomer: async () => 1,
			create: async (order: Order) => (made.push(order), order),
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
		(options.wallet === undefined
			? null
			: {
					available: async () => options.wallet,
					balance: async () => options.wallet,
					holds: async () => [],
				}) as never,
		(options.paidByTenders
			? { listByOrder: async () => options.paidByTenders?.map((p) => ({ ...p, state: 'received' })) }
			: null) as never,
		null as never,
		giftCards as never,
		{ orderCard } as never,
	);
	return { svc, made, updated, giftCards, planned, orderCard };
}

const principal = { userId: 'cus_1', sessionId: 's', audience: 'storefront', role: null, permissions: [] } as never;
const request = (over: Record<string, unknown> = {}) =>
	({
		buyer: { kind: 'personal' },
		delivery: { kind: 'new', address, saveAs: null },
		billing: null,
		addressInIndia: null,
		currency: 'INR',
		couponCodes: [],
		useWallet: false,
		expected: null,
		...over,
	}) as never;
const place = (over: Record<string, unknown> = {}): CheckoutPlace =>
	request({ idempotencyKey: 'key-0123456789abcdef', ...over }) as never;

describe('a gift card in the bag at checkout', () => {
	it('counts it in the total, never in shipping or coupons, and switches the gift card balance off', async () => {
		const made = harness({ lines: [goods, giftLine()], plan: 'auto' });
		const quote = await made.svc.quote(request({ useGiftCards: true }), principal, NOW);
		expect(quote.lines.map((l) => [l.lineId, l.lineTotal, l.giftCard?.designName ?? null])).toEqual([
			['l1', 5_900, null],
			['lgc', 5_000, 'Durga Puja'],
		]);
		expect(quote.totals).toMatchObject({ goods: 5_900, shipping: 45, total: 10_945, totalINR: 10_945 });
		expect(quote.giftCards).toMatchObject({ blocked: 'giftCardInBag', takesINR: 0 });
		expect(made.planned[0]).toMatchObject({
			giftCardInBag: true,
			use: true,
			duePaise: 1_094_500,
			goodsPaise: 590_000,
		});
	});

	it('quotes a bag of gift cards alone with no delivery, and a card bought in dollars at what was typed', async () => {
		const alone = harness({ lines: [giftLine()], plan: 'auto' });
		const quote = await alone.svc.quote(request(), principal, NOW);
		expect(quote.shipping).toMatchObject({ charge: 0, chargeINR: 0 });
		expect(quote.totals.total).toBe(5_000);
		expect(alone.planned[0]).toMatchObject({ use: false });
		const dollars = harness({
			lines: [giftLine({ currency: 'USD', amount: 100, amountINR: 7_995.2 }), giftLine()],
		});
		const usd = await dollars.svc.quote(request({ currency: 'USD' }), principal, NOW);
		expect(usd.lines.map((l) => l.lineTotal)).toEqual([100, Math.round(5_000 * 0.0118 * 1.06 * 100) / 100]);
		expect(usd.giftCards).toBeNull();
	});

	it('places the order with the cards apart from its lines, counted in its money', async () => {
		const made = harness({ lines: [goods, giftLine()] });
		const handoff = await payAsShown(made.svc, place(), principal, 'en', NOW);
		expect(handoff.handoff.kind).toBe('redirect');
		const order = made.made[0] as Order;
		expect(order.lines.map((l) => l.lineId)).toEqual(['l1']);
		expect(order.giftCards).toEqual([{ lineId: 'lgc', amountINR: 5_000, amount: 5_000, currency: 'INR' }]);
		// The bag line's mobile goes to the card with its email (owner, 23 Dec 2026, question h).
		expect(made.orderCard).toHaveBeenCalledWith(
			'lgc',
			expect.objectContaining({
				recipientContact: 'riya@example.com',
				recipientMobile: { countryCallingCode: '91', number: '9830012345' },
			}),
		);
		expect(order).toMatchObject({
			subtotalINR: 5_900,
			totalINR: 10_945,
			balance: { giftCardsINR: 5_000, totalINR: 10_945 },
		});
		// A bag of goods alone keeps no gift card list.
		const plain = harness();
		await payAsShown(plain.svc, place(), principal, 'en', NOW);
		expect(plain.made[0]).not.toHaveProperty('giftCards');
	});

	it('places a bag of gift cards alone, which has no shipping quote (found by the gift card browser test, 12 Dec)', async () => {
		const alone = harness({ lines: [giftLine()] });
		const handoff = await payAsShown(alone.svc, place(), principal, 'en', NOW);
		expect(handoff.handoff.kind).toBe('redirect');
		const order = alone.made[0] as Order;
		expect(order.lines).toEqual([]);
		expect(order.shipping).toMatchObject({ chargeINR: 0, ruleSets: [], pieces: [] });
		expect(order).toMatchObject({ totalINR: 5_000, balance: { giftCardsINR: 5_000, totalINR: 5_000 } });
	});
});

describe('the gift card balance at Pay', () => {
	const draws = [
		{ lot: { id: 'lot_1', kind: 'loaded' }, paise: 300_000 },
		{ lot: { id: 'lot_p', kind: 'promotional' }, paise: 20_000 },
	];

	it('takes the balance first (a payment for the sold money, the promotional money a discount on the goods), then the wallet', async () => {
		const made = harness({
			wallet: 500,
			plan: {
				view: { balanceINR: 3_700, takesINR: 3_200, takes: 3_200, draws: [], blocked: null },
				draws,
				promoPaise: 20_000,
			},
			take: {
				payment: { id: 'pay_gc', method: 'giftCard', state: 'received', amountINR: 3_000 },
				discounts: [{ lotId: 'lot_p', lotKind: 'promotional', amountINR: 200 }],
			},
		});
		const quote = await made.svc.quote(request({ useGiftCards: true, useWallet: true }), principal, NOW);
		expect(quote.wallet).toMatchObject({ takesINR: 500, toPay: 5_945 - 3_200 - 500 });
		await payAsShown(
			made.svc,
			place({
				useGiftCards: true,
				useWallet: true,
				expected: { total: 5_945, walletTakes: 500, giftCardTakes: 3_200 },
			}),
			principal,
			'en',
			NOW,
		);
		expect(made.giftCards?.take).toHaveBeenCalledWith(expect.anything(), draws, { soldTakes: 3_000 }, {}, NOW);
		const order = made.made[0] as Order;
		expect(order.lines[0]).toMatchObject({ couponINR: 200, promoINR: 200 });
		expect(order).toMatchObject({ totalINR: 5_745, totalPaid: 5_745, balance: { couponINR: 200 } });
		expect(made.updated[0]).toMatchObject({
			giftCardDiscounts: [{ lotId: 'lot_p' }],
			balance: { paidINR: 3_500, dueINR: 2_245 },
		});
	});

	it('keeps promotional money alone on the order, with no payment', async () => {
		const made = harness({
			plan: {
				view: { balanceINR: 200, takesINR: 200, takes: 200, draws: [], blocked: null },
				draws: [draws[1]],
				promoPaise: 20_000,
			},
			take: { payment: null, discounts: [{ lotId: 'lot_p', lotKind: 'promotional', amountINR: 200 }] },
		});
		await payAsShown(
			made.svc,
			place({ useGiftCards: true, expected: { total: 5_945, walletTakes: 0, giftCardTakes: 200 } }),
			principal,
			'en',
			NOW,
		);
		expect(made.updated[0]).toMatchObject({ giftCardDiscounts: [{ lotId: 'lot_p' }], balance: { paidINR: 0 } });
	});

	it('says on every line what promotional money paid of it, 0 included, and on none of an order that used none', async () => {
		const free = { ...goods, id: 'l2', basePriceINR: 0, unitPriceINR: 0, lineTotalINR: 0 };
		const lines = [goods, free];
		const made = harness({
			lines,
			plan: {
				view: { balanceINR: 200, takesINR: 200, takes: 200, draws: [], blocked: null },
				draws: [draws[1]],
				promoPaise: 20_000,
			},
			take: { payment: null, discounts: [{ lotId: 'lot_p', lotKind: 'promotional', amountINR: 200 }] },
		});
		const shown = { total: 5_945, walletTakes: 0, giftCardTakes: 200 };
		await payAsShown(made.svc, place({ useGiftCards: true, expected: shown }), principal, 'en', NOW);
		expect(made.made[0]?.lines.map(({ couponINR, promoINR }) => [couponINR, promoINR])).toEqual([
			[200, 200],
			[0, 0],
		]);
		const none = harness({ lines });
		await payAsShown(none.svc, place(), principal, 'en', NOW);
		expect(none.made[0]?.lines.filter((line) => 'promoINR' in line)).toEqual([]);
	});

	it('refuses Pay when the gift card take moved since the screen showed it', async () => {
		const planOf = (takesINR: number) => ({
			view: { balanceINR: 3_700, takesINR, takes: takesINR, draws: [], blocked: null },
			draws,
			promoPaise: 0,
		});
		const options: Options = { plan: planOf(3_200) };
		const made = harness(options);
		const shown = await made.svc.quote(request({ useGiftCards: true }), principal, NOW);
		options.plan = planOf(1_000);
		await expect(
			made.svc.place(place({ useGiftCards: true, seen: shown.seen }), principal, 'en', NOW),
		).rejects.toMatchObject({
			response: { issues: [expect.objectContaining({ code: 'checkout_amount_changed' })] },
		});
		expect(made.made).toEqual([]);
	});

	it('needs no gateway when the balances pay it all, and places it at once', async () => {
		const covered = harness({
			noGateways: true,
			plan: {
				view: { balanceINR: 6_000, takesINR: 5_945, takes: 5_945, draws: [], blocked: null },
				draws: [draws[0]],
				promoPaise: 0,
			},
			take: { payment: { id: 'pay_gc', method: 'giftCard', state: 'received', amountINR: 5_945 }, discounts: [] },
			paidByTenders: [{ method: 'giftCard', amountINR: 5_945 }],
		});
		const quote = await covered.svc.quote(request({ useGiftCards: true }), principal, NOW);
		expect(quote.payBlocked).toBeNull();
		const handoff = await payAsShown(
			covered.svc,
			place({ useGiftCards: true, expected: { total: 5_945, walletTakes: 0, giftCardTakes: 5_945 } }),
			principal,
			'en',
			NOW,
		);
		expect(handoff.handoff).toEqual({ kind: 'none' });
		const short = harness({ noGateways: true, plan: 'auto' });
		expect((await short.svc.quote(request({ useGiftCards: true }), principal, NOW)).payBlocked).toBe('noGateway');
	});
});
