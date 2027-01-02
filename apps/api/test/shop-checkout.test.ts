import { OrderSettings, PaymentRoutingSettings, type CheckoutRequest } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { ShopCheckoutService } from '../src/shop-checkout/shop-checkout.service';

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

function harness(
	options: {
		cantShip?: boolean;
		policy?: string;
		gateways?: string[];
		/** One piece at this price instead of two at ₹10,000. */
		pieceINR?: number;
		rate?: { rateFromINR: number; markupPercent: number };
	} = {},
) {
	const svc = new ShopCheckoutService(
		{
			current: async () => ({
				lines: [
					{
						id: 'l1',
						productId: 'p1',
						variationId: null,
						title: 'Kanjivaram saree',
						sku: 'KAN-1',
						quantity: options.pieceINR === undefined ? 2 : 1,
						soldBy: 'piece',
						image: null,
						options: [],
						measurements: [],
						basePriceINR: options.pieceINR ?? 10_000,
						unitPriceINR: options.pieceINR ?? 10_000,
						mrpINR: null,
						lineTotalINR: options.pieceINR ?? 20_000,
						problem: null,
						setHeading: null,
						children: [],
					},
				],
			}),
		} as never,
		{
			refuseNotOffered: async () => undefined,
			check: async (input: { countryCode: string; city: string; postalCode: string; state?: string }) => ({
				...input,
				country: input.countryCode,
				state: input.state ?? '',
				// The address check answers with the State's GST code, from the country data.
				...(input.state
					? { gstStateCode: ({ 'West Bengal': '19' } as Record<string, string>)[input.state] ?? '27' }
					: {}),
			}),
		} as never,
		{
			tryCart: async (request: { delivery: { country: string } }) => ({
				status: options.cantShip ? 'cantShip' : 'priced',
				zone: request.delivery.country === 'IN' ? 'domestic' : 'international',
				amountINR: request.delivery.country === 'IN' ? 200 : 3_800,
				lines: [{ route: options.cantShip ? 'cantShip' : 'ruleSet' }],
				groups: [{ trace: [{ step: 'perUnit', amountINR: 100 }] }],
			}),
		} as never,
		{
			convert: async (_amount: number, code: string) => ({
				currency: code,
				rateFromINR: code === 'INR' ? 1 : (options.rate?.rateFromINR ?? 0.0094),
				markupPercent: code === 'INR' ? 0 : (options.rate?.markupPercent ?? 6),
				amount: 0,
			}),
			listForShop: async () => [{ code: 'INR' }, { code: 'USD' }, { code: 'GBP' }],
		} as never,
		{
			factsFor: async () => [
				{ product: { tags: [] }, facts: { categoryPaths: [['cat_silk']], currentSaleINR: null } },
			],
		} as never,
		{} as never,
		{} as never,
		{ waitingShares: async () => ({ orders: [], walletINR: 0, draws: [] }) } as never,
		{ findById: async () => ({ id: 'cus_1', addresses: [] }) } as never,
		{ findByCode: async () => null } as never,
		{
			countPlacedByCustomer: async () => 1,
			findByCheckoutKey: async () => null,
			listKeepingPieces: async () => [],
		} as never,
		{ get: async () => OrderSettings.parse({}) } as never,
		{
			getSettings: async () => ({
				homeCountry: 'IN',
				abroadPolicy: options.policy ?? 'exportOffIndianInvoice',
				abroadOptions: { askForHomeAddress: true, holdPackingUntilComplete: true },
			}),
		} as never,
		new Map((options.gateways ?? ['ccavenue', 'paypal']).map((id) => [id, {}])) as never,
		{} as never,
	);
	return svc;
}

const principal = { userId: 'cus_1', sessionId: 's', audience: 'storefront', role: null, permissions: [] } as never;
const request = (delivery: string, billing: string | null, currency: string): CheckoutRequest => ({
	buyer: { kind: 'personal' },
	delivery: { kind: 'new', address: address(delivery) as never, saveAs: null },
	billing: billing ? { kind: 'new', address: address(billing) as never, saveAs: null } : null,
	addressInIndia: null,
	currency,
	couponCodes: [],
	useWallet: false,
	expected: null,
});

describe('shop checkout quote (S1–S10, shop01–shop09)', () => {
	it('S1: India to India in ₹, shipping with its reason, Pay on', async () => {
		const quote = await harness().quote(request('IN', null, 'INR'), principal);
		expect(quote).toMatchObject({
			currency: 'INR',
			shipping: { chargeINR: 200, zone: 'domestic' },
			totals: { goods: 20_000, shipping: 200, total: 20_200, totalINR: 20_200 },
			showAddressInIndia: false,
			notes: [],
			currencyPicker: null,
			payBlocked: null,
		});
		expect(quote.shipping.reason).toHaveLength(1);
	});

	it('S8: both abroad in £ asks for the optional address in India and converts with the markup', async () => {
		const quote = await harness().quote(request('GB', null, 'GBP'), principal);
		expect(quote).toMatchObject({
			showAddressInIndia: true,
			shipping: { chargeINR: 3_800, zone: 'international' },
		});
		expect(quote.totals.total).toBe(Math.round(23_800 * 0.0094 * 1.06 * 100) / 100);
	});

	it('converts to the cent, half up (owner money rule, 19 Dec 2026)', async () => {
		const svc = harness({ pieceINR: 850, rate: { rateFromINR: 0.0095, markupPercent: 0 } });
		const quote = await svc.quote(request('GB', null, 'GBP'), principal);
		// ₹850 at 0.0095 is £8.075: £8.08 (the old rounding gave £8.07).
		expect(quote.totals.goods).toBe(8.08);
	});

	it('S2/S4: billed in India paying in US$ gets the quiet "Pay in ₹ instead" note', async () => {
		expect((await harness().quote(request('IN', 'IN', 'USD'), principal)).notes).toEqual(['payFromIndiaInRupees']);
	});

	it('S5/S7: billed abroad paying in ₹ before HDFC takes foreign cards opens the picker with their currency first', async () => {
		expect((await harness().quote(request('IN', 'GB', 'INR'), principal)).currencyPicker).toEqual({ first: 'GBP' });
	});

	it('S9/S10: Pay stays off for a piece that can’t go there, or a shop that sends nowhere abroad', async () => {
		const cant = await harness({ cantShip: true }).quote(request('GB', null, 'GBP'), principal);
		expect(cant.payBlocked).toBe('pieceCannotShip');
		expect(cant.lines[0]?.cannotShipReason).toBe('cantShipThere');
		expect((await harness({ policy: 'indiaOnly' }).quote(request('GB', null, 'GBP'), principal)).payBlocked).toBe(
			'deliveryAbroadNotOffered',
		);
		expect(
			(await harness({ gateways: ['ccavenue'] }).quote(request('GB', null, 'GBP'), principal)).payBlocked,
		).toBe('noGateway');
	});

	it('blocks Pay while the gateway has no bank to pay into (brief 26 revision 8, E2)', async () => {
		const svc = harness();
		(svc as unknown as { routing: unknown }).routing = {
			current: async () => PaymentRoutingSettings.parse({}),
			gatewayReady: async (id: string) => id !== 'ccavenue',
		};
		expect((await svc.quote(request('IN', null, 'INR'), principal)).payBlocked).toBe('noGateway');
		expect((await svc.quote(request('GB', null, 'GBP'), principal)).payBlocked).toBeNull();
	});
});

describe('shop checkout: buying as a business (OD7)', () => {
	const business = (gstin: string | null, taxId: string | null = null) =>
		({ kind: 'business', businessName: 'Rang Mahal', gstin, taxId }) as const;
	const billedIn = (countryCode: string, gstStateCode?: string): CheckoutRequest => ({
		...request('IN', null, 'INR'),
		billing: {
			kind: 'new',
			address: address(countryCode, gstStateCode ? { gstStateCode } : {}) as never,
			saveAs: null,
		},
	});

	it('takes a GSTIN of the billing State, and refuses one of another State or with no State known', async () => {
		const ok = await harness().quote({ ...billedIn('IN', '19'), buyer: business('19AAAAA0000A1ZZ') }, principal);
		expect(ok.payBlocked).toBeNull();
		for (const ask of [
			{ ...billedIn('IN', '27'), buyer: business('19AAAAA0000A1ZZ') },
			{ ...billedIn('IN'), buyer: business('19AAAAA0000A1ZZ') },
		]) {
			await expect(harness().quote(ask, principal)).rejects.toMatchObject({
				response: { issues: [{ code: 'buyer_gstin_state_mismatch', path: 'buyer' }] },
			});
		}
	});

	it('reads the State by the code the address check gives for it, never by the name typed (review A7)', async () => {
		const named = (state: string): CheckoutRequest => ({
			...request('IN', null, 'INR'),
			billing: { kind: 'new', address: address('IN', { state }) as never, saveAs: null },
		});
		const ok = await harness().quote({ ...named('West Bengal'), buyer: business('19AAAAA0000A1ZZ') }, principal);
		expect(ok.payBlocked).toBeNull();
		await expect(
			harness().quote({ ...named('Maharashtra'), buyer: business('19AAAAA0000A1ZZ') }, principal),
		).rejects.toMatchObject({ response: { issues: [{ code: 'buyer_gstin_state_mismatch' }] } });
	});

	it('refuses a GSTIN abroad and a foreign tax ID in India, and takes a tax ID abroad', async () => {
		await expect(
			harness().quote({ ...billedIn('GB'), buyer: business('19AAAAA0000A1ZZ') }, principal),
		).rejects.toMatchObject({ response: { issues: [{ code: 'buyer_gstin_abroad' }] } });
		await expect(
			harness().quote({ ...billedIn('IN', '19'), buyer: business(null, 'GB123456789') }, principal),
		).rejects.toMatchObject({ response: { issues: [{ code: 'buyer_tax_id_in_home_country' }] } });
		expect(
			(await harness().quote({ ...billedIn('GB'), buyer: business(null, 'GB123456789') }, principal))
				.currencyPicker,
		).toEqual({ first: 'GBP' });
	});
});

describe('shop checkout Pay (place)', () => {
	it('Pay again on the same order after its hold ended: the pieces are held again and a new attempt starts', async () => {
		const calls: string[] = [];
		const existing = {
			id: 'ord_1',
			orderNumber: 'ST-2611-482190',
			status: 'awaiting_payment',
			holdUntil: null,
			locale: 'bn',
			revision: 3,
			history: [],
			lines: [{ lineId: 'l1', productId: 'p1', sku: 'S', quantity: 1, held: false }],
			currency: 'INR',
			coupons: [],
			addresses: {
				delivery: { ...address('IN'), country: 'IN' },
				billing: { ...address('IN'), country: 'IN' },
				billingSameAsDelivery: true,
				addressInIndia: null,
				invoice: { needed: false },
			},
		};
		const svc = new ShopCheckoutService(
			{} as never,
			{ check: async (input: { countryCode: string }) => ({ ...input, country: input.countryCode }) } as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{
				keepAgain: async (order: object) => {
					calls.push('reserve');
					return order;
				},
			} as never,
			{
				balancesOn: async () => ({ wallet: false, giftCards: false }),
				placeWhenNothingDue: async (order: object) => order,
				start: async (order: { holdUntil: string; lastPayAt: string }, locale: string) => {
					calls.push(`start:${locale}:${order.holdUntil}:${order.lastPayAt}`);
					return { handoff: { kind: 'redirect', url: 'https://gateway.test' } };
				},
			} as never,
			{ findById: async () => ({ id: 'cus_1', addresses: [] }) } as never,
			{} as never,
			{
				findByIdempotencyKey: async (key: string) =>
					key === 'shop:cus_1:key-0123456789abcdef' ? existing : null,
				findById: async () => existing,
				update: async (order: object) => order,
			} as never,
			{} as never,
			{} as never,
			new Map() as never,
			{ withTransaction: async <T>(work: (context: object) => Promise<T>) => work({}) } as never,
		);
		const handoff = await svc.place(
			{
				...request('IN', null, 'INR'),
				idempotencyKey: 'key-0123456789abcdef',
				// The value the quote on screen carried (a SHA-256 in URL-safe base64).
				seen: 'Nf3oGQ0qVbM1pXk8s2yZc7uHh4tLr9wE6aJdBnCiKxA',
			},
			principal,
			'en',
			new Date('2026-11-20T10:00:00.000Z'),
		);
		expect(handoff).toMatchObject({ orderNumber: 'ST-2611-482190', handoff: { kind: 'redirect' } });
		// Pay pressed again: the hold and the time Pay was last pressed start over.
		expect(calls).toEqual(['reserve', 'start:bn:2026-11-20T10:15:00.000Z:2026-11-20T10:00:00.000Z']);
	});
});

describe('a set at checkout (bundle builder brief E05–E08)', () => {
	type LinesOf = {
		orderLines(
			built: unknown,
			at: string,
			promo: ReadonlyMap<string, number>,
		): import('@saha-textile/contracts').OrderLine[];
	};
	const svc = new ShopCheckoutService(
		...(Array.from({ length: 15 }, () => ({}) as never) as unknown as ConstructorParameters<
			typeof ShopCheckoutService
		>),
	) as unknown as LinesOf;
	const child = (over: Record<string, unknown>) => ({
		role: 'piece',
		key: 'k',
		parentKey: null,
		level: null,
		productId: 'p',
		title: 'Piece',
		sku: 'SKU',
		image: null,
		variantId: null,
		variantLabel: null,
		quantity: 1,
		priceINR: 0,
		mrpINR: null,
		...over,
	});
	const plain = (setHeading: 'components' | null) => ({
		quote: { currency: 'INR' },
		conversion: { rateFromINR: 1, markupPercent: 0 },
		facts: [],
		couponByLine: new Map([['l1', 1000]]),
		view: {
			lines: [
				{
					id: 'l1',
					productId: setHeading ? 'set1' : 'saree1',
					variationId: null,
					title: setHeading ? 'Peacock Blue set' : 'Peacock Blue saree',
					sku: 'BND-0001',
					quantity: 2,
					image: null,
					options: [],
					measurements: [],
					basePriceINR: 44900,
					unitPriceINR: 44900,
					mrpINR: 48400,
					lineTotalINR: 89800,
					setHeading,
					children: setHeading
						? [
								child({
									key: 'a',
									productId: 'p933',
									title: 'Peacock Blue',
									priceINR: 33211.16,
									mrpINR: 35800,
								}),
								child({
									role: 'free',
									key: 'a>petti',
									parentKey: 'a',
									productId: 'pt',
									title: 'Petticoat',
									variantId: 'v-m',
									variantLabel: 'M',
									mrpINR: 799,
								}),
								child({
									key: 'b',
									productId: 'p1086',
									title: 'Off White',
									priceINR: 11688.84,
									mrpINR: 12600,
								}),
							]
						: [
								child({
									role: 'free',
									key: 'product>pt',
									productId: 'pt',
									title: 'Petticoat',
									mrpINR: 799,
								}),
							],
				},
			],
		},
	});

	// The goods are the bag's lines (no gift card among them, brief "Gift cards", 7 Dec 2026).
	const built = (setHeading: 'components' | null) => {
		const shape = plain(setHeading);
		return { ...shape, goods: shape.view.lines };
	};

	it('keeps the set as a line with no money, its pieces and free item beneath carrying it', () => {
		// ₹400 of the ₹1,000 taken off it is promotional gift card money.
		const lines = svc.orderLines(built('components'), '2026-11-22T00:00:00.000Z', new Map([['l1', 40_000]]));
		expect(
			lines.map((line) => [line.lineId, line.role, line.parentLineId, line.quantity, line.lineTotalINR]),
		).toEqual([
			['l1', 'bundle', null, 2, 0],
			['l1~a', 'piece', 'l1', 2, 66422.32],
			['l1~a>petti', 'free', 'l1~a', 2, 0],
			['l1~b', 'piece', 'l1', 2, 23377.68],
		]);
		expect(lines[0]?.set).toEqual({ heading: 'components', priceINR: 44900, separatelyINR: 48400 });
		expect(lines.reduce((sum, line) => sum + line.lineTotalINR, 0)).toBeCloseTo(89800, 2);
		expect(Math.round(lines.reduce((sum, line) => sum + line.couponINR, 0) * 100)).toBe(100000);
		expect(Math.round(lines.reduce((sum, line) => sum + (line.promoINR ?? 0), 0) * 100)).toBe(40_000);
		expect([lines[0]?.promoINR, lines[2]?.promoINR]).toEqual([0, 0]);
		expect(lines[2]).toMatchObject({ variationId: 'v-m', attributes: { Variation: 'M' } });
	});

	it("leaves a product's coupon on its own line, with its free item beneath at ₹0", () => {
		const lines = svc.orderLines(built(null), '2026-11-22T00:00:00.000Z', new Map());
		expect(lines.map((line) => [line.role, line.parentLineId, line.lineTotalINR, line.couponINR])).toEqual([
			['product', null, 89800, 1000],
			['free', 'l1', 0, 0],
		]);
	});
});
