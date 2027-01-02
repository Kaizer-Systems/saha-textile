import { ConflictException } from '@nestjs/common';
import {
	OrderSettings,
	type AdminCartView,
	type AdminOrderCreate,
	type LedgerEntry,
	type Order,
	type OrderPayment,
} from '@saha-textile/contracts';
import { DuplicateOrderKeyError, StaleRevisionError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AdminOrderCreateService } from '../src/admin-orders/admin-order-create.service';
import { accountHoldOn } from './account-hold-memory';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

/**
 * Create order: every path the older tests leave, and a payment typed at checkout posted to the books with the order
 * (Postings and Convert brief P1).
 */

const kolkata = {
	fullName: 'Boutique Nila',
	line1: '12 Lake Road',
	city: 'Kolkata',
	subdivisionCode: 'WB',
	postalCode: '700029',
	countryCode: 'IN',
	mobile: { countryCallingCode: '91', number: '9830012345' },
};
const london = {
	fullName: 'Nila Kensington',
	line1: '4 Earls Court Road',
	city: 'London',
	subdivisionCode: null,
	postalCode: 'W8 6EJ',
	countryCode: 'GB',
	mobile: { countryCallingCode: '44', number: '7700900123' },
};
const checkedOf = (address: Record<string, unknown>) => ({
	...address,
	state: address.countryCode === 'IN' ? 'West Bengal' : null,
	gstStateCode: address.countryCode === 'IN' ? (address.subdivisionCode === 'AS' ? '18' : '19') : null,
	country: address.countryCode,
	phone: null,
	altMobile: null,
});

const cartLine = (over: Partial<AdminCartView['lines'][number]> = {}): AdminCartView['lines'][number] => ({
	lineId: 'line_1',
	productId: 'p1',
	variationId: 'v1',
	title: 'Kanjivaram saree',
	sku: 'SAR-1',
	quantity: 2,
	soldBy: 'piece',
	imageUrl: null,
	unitPriceINR: 20_000,
	unitPrice: 20_000,
	lineTotal: 40_000,
	lineTotalINR: 40_000,
	mrpINR: null,
	zonePrice: {
		kind: 'priced',
		unitPriceINR: 20_000,
		retailUnitPriceINR: 25_000,
		rule: { tier: 'allProducts', ruleId: 'r1', ruleName: 'Wholesale' },
		belowCost: false,
		addOns: null,
	},
	problem: null,
	options: [],
	measurements: [],
	addOnsZonePriced: false,
	children: [],
	setHeading: null,
	setOnSale: false,
	...over,
});
const cart = (lines = [cartLine()], over: Partial<AdminCartView> = {}): AdminCartView => ({
	currency: 'INR',
	markupPercent: 0,
	subtotalINR: lines.reduce((sum, line) => sum + line.lineTotalINR, 0),
	subtotal: lines.reduce((sum, line) => sum + line.lineTotal, 0),
	lines,
	...over,
});
const secondLine = cartLine({
	lineId: 'line_2',
	productId: 'p2',
	variationId: 'v2',
	sku: 'SAR-2',
	quantity: 1,
	unitPriceINR: 10_000,
	unitPrice: 10_000,
	lineTotal: 10_000,
	lineTotalINR: 10_000,
});

const tenOff = {
	id: 'cpn_ten',
	code: 'TEN',
	title: '10% off',
	kind: 'percentOff',
	value: 10,
	capINR: null,
	scope: { kind: 'wholeOrder' },
	excludedProductIds: [] as string[],
	includeSaleItems: false,
	minOrderINR: 0,
	audience: { kind: 'everyone' },
	channels: { shop: true, admin: true },
	usesPerCustomer: null,
	totalUses: null,
	validFrom: null,
	validUntil: null,
	combines: true,
	usableOnZonePrices: true,
	enabled: true,
	usedCount: 0,
};
const freeShip = {
	...tenOff,
	id: 'cpn_free',
	code: 'FREESHIP',
	title: 'Free delivery',
	kind: 'freeDelivery',
	value: 0,
};
const small = { ...tenOff, id: 'cpn_small', code: 'SMALL', title: '₹100 off', kind: 'amountOff', value: 100 };
const big = { ...tenOff, id: 'cpn_big', code: 'BIG', minOrderINR: 10_000_000 };
const gone = { ...tenOff, id: 'cpn_gone', code: 'GONE' };

const business = (over: Record<string, unknown> = {}, terms: Record<string, unknown> = {}) => ({
	id: 'biz_1',
	legalName: 'Boutique Nila',
	gstin: '19ABCDE1234F1Z5',
	contacts: [{ id: 'c', name: 'Accounts', email: 'accounts@nila.test', mobile: null, isAccounts: true }],
	addresses: [{ id: 'adr_b', ...checkedOf(kolkata) }],
	roles: {
		supplier: false,
		customer: { zoneId: 'zone_w', creditLimitINR: 200_000, creditDays: 30, standing: 'active', ...terms },
	},
	...over,
});
const person = {
	id: 'cus_1',
	displayName: null,
	email: null,
	status: 'active',
	addresses: [
		{ id: 'adr_1', ...checkedOf(kolkata) },
		// An older saved address: no country code, state or PIN code stored.
		{
			...checkedOf(kolkata),
			id: 'adr_old',
			countryCode: undefined,
			state: undefined,
			postalCode: '',
			mobile: null,
		},
	],
};

const shippingResult = (over: Record<string, unknown> = {}) => ({
	status: 'priced',
	zone: 'domestic',
	amountINR: 200,
	lines: [{ lineId: 'line_1', route: 'ruleSet', units: 1, discounted: true }],
	groups: [{ ruleSetId: 'rs1', ruleSetName: 'Domestic', version: 2, trace: [{ step: 'flat' }] }],
	...over,
});

interface Options {
	cart?: AdminCartView;
	facts?: Array<{ categoryPaths: string[][]; currentSaleINR: number | null }>;
	customerList?: unknown[];
	business?: unknown;
	coupons?: Record<string, unknown>;
	usable?: unknown[];
	shipping?: unknown;
	shippingSettings?: unknown;
	orderSettings?: Record<string, unknown>;
	rateFromINR?: number;
	firstOrders?: number;
	zone?: unknown;
	createFails?: Array<'orderNumber' | 'idempotencyKey' | Error>;
	firstByKey?: Order | null;
	notices?: boolean;
	books?: boolean;
	/** The customer's wallet (owner, 29 Nov): its balance, and how a spend answers. */
	walletBalance?: number;
	walletMove?: () => Promise<unknown>;
	/** Order to Invoice brief, picture 4: the order whose held money is used, and how saving it answers. */
	held?: Order | null;
	updateFails?: Error;
}

function harness(options: Options = {}) {
	const created: Order[] = [];
	const ledger: LedgerEntry[] = [];
	const payments: OrderPayment[] = [];
	const saved: unknown[] = [];
	const uses: string[] = [];
	const tried: unknown[] = [];
	const fails = [...(options.createFails ?? [])];
	let lookups = 0;
	const books = { paymentReceived: vi.fn(async () => null) };
	const moves: unknown[] = [];
	const walletOwners: string[] = [];
	const updates: Order[] = [];
	const skipped: Date[] = [];
	const svc = new AdminOrderCreateService(
		{
			price: async () => options.cart ?? cart(),
			buyerZone: async () => ({
				zone:
					options.zone === undefined
						? { id: 'zone_w', code: 'WHOLESALE', name: 'Wholesale', version: 3 }
						: options.zone,
			}),
		} as never,
		{
			factsFor: async (rows: unknown[]) =>
				rows.map((_row, index) => ({
					product: { tags: [] },
					facts: options.facts?.[index] ?? { categoryPaths: [['cat_silk']], currentSaleINR: null },
				})),
		} as never,
		{ convert: async () => ({ rateFromINR: options.rateFromINR ?? 1 }) } as never,
		{
			refuseNotOffered: async () => undefined,
			check: async (address: Record<string, unknown>) => checkedOf(address),
			keepFromOrder: async (...kept: unknown[]) => void saved.push(kept),
		} as never,
		{
			tryCart: async (request: unknown) => {
				tried.push(request);
				if (options.shipping instanceof Error) throw options.shipping;
				return options.shipping ?? shippingResult();
			},
		} as never,
		{
			orderNumber: async () => 'ST-2611-482190',
			skipOrderNumber: async (at: Date) => void skipped.push(at),
			issue: async () => 'RC/26-27/000001',
		} as never,
		{
			route: async (o: object) => ({ ...o, shipsFromLocationId: 'loc_1' }),
			reserve: async () => undefined,
		} as never,
		{
			findByIdempotencyKey: async () => (lookups++ === 0 ? null : (options.firstByKey ?? null)),
			create: async (order: Order) => {
				const fail = fails.shift();
				if (fail === 'orderNumber' || fail === 'idempotencyKey') throw new DuplicateOrderKeyError(fail);
				if (fail) throw fail;
				created.push(order);
				return order;
			},
			countPlacedByCustomer: async () => options.firstOrders ?? 0,
			findById: async (id: string) => (options.held?.id === id ? options.held : null),
			update: async (next: Order) => {
				if (options.updateFails) throw options.updateFails;
				updates.push(next);
				return next;
			},
		} as never,
		{ save: async (row: OrderPayment) => void payments.push(row) } as never,
		{ get: async () => OrderSettings.parse(options.orderSettings ?? {}) } as never,
		{ findById: async () => (options.business === undefined ? business() : options.business) } as never,
		{
			findById: async (id: string) => (id === 'cus_1' ? person : null),
			list: async () => ({ items: options.customerList ?? [], meta: {} }),
		} as never,
		{
			balance: async () => 0,
		} as never,
		{
			findByCode: async (code: string) =>
				(options.coupons ?? { TEN: tenOff, FREESHIP: freeShip, SMALL: small, BIG: big })[code] ?? null,
			listUsable: async () => options.usable ?? [tenOff],
			usesBy: async () => 0,
			recordUse: async (id: string) => void uses.push(id),
		} as never,
		{
			getSettings: async () =>
				options.shippingSettings === undefined
					? { abroadPolicy: 'exportOffIndianInvoice', homeCountry: 'IN' }
					: options.shippingSettings,
		} as never,
		{ withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({ tx: 1 }) } as never,
		options.notices
			? ({
					plan: (_order: unknown, templates: string[]) =>
						templates.map((template) => ({ channel: 'email' as const, template })),
					wait: async () => undefined,
					send: async () => undefined,
				} as never)
			: null,
		options.books ? (books as never) : null,
		(options.walletBalance === undefined
			? null
			: {
					available: async (owner: string) => (walletOwners.push(owner), options.walletBalance),
					move: async (input: unknown) =>
						options.walletMove ? options.walletMove() : (moves.push(input), input),
				}) as never,
		(options.walletBalance === undefined ? null : { ensureRoleLedger: async () => 'led_wallet' }) as never,
	);
	Object.assign(svc, {
		accountHold: accountHoldOn({
			rows: ledger,
			business: options.business === undefined ? business() : options.business,
			payments: () => payments,
		}),
	});
	return { svc, created, ledger, payments, saved, uses, tried, books, moves, walletOwners, updates, skipped };
}

const toBusiness = { kind: 'business' as const, businessId: 'biz_1' };
const toPerson = { kind: 'person' as const, customerId: 'cus_1' };
const input = (
	payment: AdminOrderCreate['payment'],
	over: Partial<AdminOrderCreate> & { buyer?: AdminOrderCreate['cart']['buyer'] } = {},
): AdminOrderCreate => {
	const { buyer, ...rest } = over;
	return {
		cart: {
			buyer: buyer ?? toBusiness,
			currency: 'INR',
			lines: [
				{ productId: 'p1', variationId: 'v1', quantity: 2, addons: [] },
				{ productId: 'p2', variationId: 'v2', quantity: 1, addons: [] },
			],
		},
		delivery: { kind: 'new', address: kolkata as never, saveAs: null },
		billing: null,
		indianInvoiceAddress: null,
		couponCodes: [],
		payment,
		comment: null,
		idempotencyKey: 'key-0000000000000001',
		useWallet: false,
		expected: null,
		...rest,
	};
};
const link = { method: 'paymentLink' as const };
const keepOpen = { method: 'keepOpen' as const };
const typed = (received: boolean): AdminOrderCreate['payment'] => ({
	method: 'manual',
	payment: {
		method: 'upi',
		amountINR: 40_200,
		reference: '402112345678',
		receivedOn: '2026-11-20',
		received,
		note: null,
		proofMediaId: null,
		collector: null,
		collectedBy: null,
	},
});
const actor = { id: 'adm_1', name: null };
const rights = { belowCost: false, creditOverride: false, keepOpen: true };
const NOW = new Date('2026-11-20T06:00:00.000Z');
const tryFields = (() => {
	const { id: _id, enabled: _enabled, usedCount: _used, ...fields } = tenOff;
	return fields;
})();

describe('create order: pickers and coupon lists', () => {
	it('names a customer by name, email, phone or id, leaving out blocked ones', async () => {
		const { svc } = harness({
			customerList: [
				{
					id: 'c1',
					displayName: ' ',
					email: 'e@example.test',
					phone: '+91 1',
					status: 'active',
					addresses: [],
				},
				{ id: 'c2', displayName: null, email: null, phone: '+91 2', status: 'pending', addresses: [{}] },
				{ id: 'c3', displayName: null, email: null, phone: null, status: 'active', addresses: [] },
				{ id: 'c4', displayName: 'Gone', email: null, phone: null, status: 'blocked', addresses: [] },
			],
		});
		expect((await svc.searchCustomers('x', 10)).map((row) => row.name)).toEqual(['e@example.test', '+91 2', 'c3']);
	});

	it('lists the coupons a checkout can use, what each takes off first, then the refused with why', async () => {
		const { svc } = harness({
			cart: cart([cartLine(), secondLine]),
			usable: [tenOff, big, small, gone, freeShip],
		});
		const options = await svc.couponOptions(input(link, { couponCodes: ['ten'] }), rights, NOW);
		expect(options.map((row) => [row.code, row.wouldTakeINR, row.refusal])).toEqual([
			['FREESHIP', 200, null],
			['SMALL', 100, null],
			['BIG', 0, 'belowMinimum'],
			['GONE', 0, 'unknown'],
		]);
	});

	it('lists a person’s saved addresses', async () => {
		expect((await harness().svc.buyerAddresses(toPerson)).map((row) => row.id)).toEqual(['adr_1', 'adr_old']);
	});
});

describe('Try it on the coupon builder', () => {
	const items = [
		{ productId: 'p1', variantId: 'v1', quantity: 2 },
		{ productId: 'p2', variantId: 'v2', quantity: 1 },
	];

	it('tries a lone coupon alone, and with the others only those switched on, combining and not itself', async () => {
		const coupons = {
			OFF: { ...freeShip, id: 'cpn_off', code: 'OFF', enabled: false },
			LONE: { ...freeShip, id: 'cpn_lone', code: 'LONE', combines: false },
			TRY: { ...freeShip, id: 'cpn_try', code: 'TRY' },
			FREESHIP: freeShip,
		};
		const { svc } = harness({ cart: cart([cartLine(), secondLine]), coupons });
		const alone = await svc.couponTry({
			coupon: { ...tryFields, code: 'TRY', combines: false } as never,
			items,
			deliveryINR: 100,
			withCodes: ['FREESHIP'],
		});
		expect(alone.used.map((row) => row.code)).toEqual(['TRY']);
		expect(alone.deliveryOff).toBeNull();
		const together = await svc.couponTry({
			coupon: { ...tryFields, code: 'TRY' } as never,
			items,
			deliveryINR: 100,
			withCodes: ['NOPE', 'OFF', 'LONE', 'TRY', 'FREESHIP'],
		});
		expect(together.used).toEqual([
			{ code: 'TRY', amountINR: 5_000 },
			{ code: 'FREESHIP', amountINR: 100 },
		]);
		expect(together.deliveryOff).toEqual({ code: 'FREESHIP', amountINR: 100 });
	});

	it('prices the delivery itself when none is given, and counts none when it can’t', async () => {
		const base = { coupon: tryFields as never, items, deliveryINR: 0, withCodes: [] };
		const priced = harness({ shipping: shippingResult({ amountINR: 150 }), shippingSettings: null });
		expect((await priced.svc.couponTry(base)).deliveryINR).toBe(150);
		expect(priced.tried[0]).toMatchObject({ delivery: { country: 'IN', state: null, pincode: null } });
		for (const shipping of [
			shippingResult({ amountINR: null }),
			shippingResult({ status: 'cantShip' }),
			new Error('rules down'),
		]) {
			expect((await harness({ shipping }).svc.couponTry(base)).deliveryINR).toBe(0);
		}
	});

	it('says, line by line, why a coupon took nothing or left a line out', async () => {
		const { svc } = harness({
			cart: cart([cartLine({ zonePrice: null }), { ...secondLine, zonePrice: null, setOnSale: true }]),
			facts: [
				{ categoryPaths: [['cat_silk'], ['cat_silk']], currentSaleINR: null },
				{ categoryPaths: [], currentSaleINR: 9_000 },
			],
		});
		const refused = await svc.couponTry({
			coupon: { ...tryFields, minOrderINR: 10_000_000 } as never,
			items,
			deliveryINR: 100,
			withCodes: [],
		});
		expect(refused.refusal).toBe('belowMinimum');
		expect(refused.applied).toBeNull();
		expect(refused.lines.map((row) => [row.reason, row.amountINR, row.onSale])).toEqual([
			['applied', 0, false],
			['onSale', 0, true],
		]);
		const partly = await svc.couponTry({
			coupon: { ...tryFields, excludedProductIds: ['p2'], includeSaleItems: true } as never,
			items,
			deliveryINR: 100,
			withCodes: [],
		});
		expect(partly.lines.map((row) => [row.reason, row.amountINR, row.byCoupon])).toEqual([
			['applied', 4_000, [{ code: 'TEN', amountINR: 4_000 }]],
			['excluded', 0, []],
		]);
	});

	// Silk stands under Sarees: the first piece is filed in Silk, the second in Sarees itself.
	const silkAndSaree = {
		cart: cart([cartLine({ zonePrice: null }), { ...secondLine, zonePrice: null }]),
		facts: [
			{ categoryPaths: [['cat_silk', 'cat_saree']], currentSaleINR: null },
			{ categoryPaths: [['cat_saree']], currentSaleINR: null },
		],
	};
	const forSarees = (includeSubcategories: boolean) => ({
		scope: { kind: 'categories', categoryIds: ['cat_saree'], includeSubcategories },
	});

	it.each([
		[true, 'applied', 4_000],
		[false, 'notInScope', 0],
	])('says of a piece under the coupon’s category, sub-categories included %s: %s', async (subs, reason, took) => {
		const result = await harness(silkAndSaree).svc.couponTry({
			coupon: { ...tryFields, ...forSarees(subs) } as never,
			items,
			deliveryINR: 0,
			withCodes: [],
		});
		expect(result.lines.map((row) => [row.reason, row.amountINR])).toEqual([
			[reason, took],
			['applied', 1_000],
		]);
	});

	it('gives a staff order’s coupon to what is filed in its category itself when sub-categories are left out', async () => {
		const direct = { ...tenOff, code: 'DIRECT', ...forSarees(false) };
		const quoted = (options: Options) =>
			harness({ ...options, coupons: { DIRECT: direct } }).svc.quote(
				input(link, { couponCodes: ['DIRECT'] }),
				rights,
				NOW,
			);
		const both = await quoted(silkAndSaree);
		expect(both.coupons[0]?.lines.map((row) => row.reason)).toEqual(['notInScope', 'applied']);
		const under = await quoted({
			cart: cart([cartLine({ zonePrice: null })]),
			facts: silkAndSaree.facts.slice(0, 1),
		});
		expect(under).toMatchObject({ coupons: [], couponRefusals: [{ code: 'DIRECT', refusal: 'nothingEligible' }] });
	});
});

describe('the checkout quote', () => {
	it('invoices a person to the State their parcel goes to; a GST number keeps the billing address (CA B1.1, B1.4)', async () => {
		const guwahati = { ...kolkata, city: 'Guwahati', subdivisionCode: 'AS', postalCode: '781024' };
		const away = {
			delivery: { kind: 'new' as const, address: guwahati as never, saveAs: null },
			billing: { kind: 'new' as const, address: kolkata as never, saveAs: null },
		};
		const forPerson = await harness({ zone: null }).svc.quote(
			input(link, { ...away, buyer: toPerson }),
			rights,
			NOW,
		);
		expect(forPerson.invoiceAddress).toEqual({ source: 'delivery', needed: false });
		const forBusiness = await harness().svc.quote(input(link, away), rights, NOW);
		expect(forBusiness.invoiceAddress).toEqual({ source: 'billing', needed: false });
	});

	it('invoices to the delivery address in India, or the address in India given at checkout, or asks for one', async () => {
		const abroadBilling = await harness().svc.quote(
			input(link, { billing: { kind: 'new', address: london as never, saveAs: null } }),
			rights,
			NOW,
		);
		expect(abroadBilling.invoiceAddress).toEqual({ source: 'delivery', needed: false });
		// Our SMS goes abroad too (owner, 24 Dec 2026): a London mobile brings no warning.
		expect(abroadBilling.warnings).toEqual([]);
		const abroad = { delivery: { kind: 'new' as const, address: london as never, saveAs: null } };
		const given = await harness({ shipping: shippingResult({ zone: 'international' }) }).svc.quote(
			input(link, { ...abroad, indianInvoiceAddress: kolkata as never }),
			rights,
			NOW,
		);
		expect(given.invoiceAddress).toEqual({ source: 'addressInIndia', needed: false });
		const order = await harness().svc.create(
			input(keepOpen, { ...abroad, indianInvoiceAddress: kolkata as never }),
			actor,
			rights,
			NOW,
		);
		expect(order.addresses?.invoice).toMatchObject({ source: 'addressInIndia', address: { city: 'Kolkata' } });
		expect(order.addresses?.addressInIndia).toMatchObject({ city: 'Kolkata', savedAddressId: null });
		const asked = await harness().svc.quote(input(link, abroad), rights, NOW);
		expect(asked.invoiceAddress).toEqual({ source: 'none', needed: true });
	});

	it('refuses a place the shop does not send to', async () => {
		for (const [abroadPolicy, reason] of [
			['indiaOnly', 'deliveryAbroadRefused'],
			['standardExport', 'standardExportNotBuilt'],
		]) {
			const { svc } = harness({ shippingSettings: { abroadPolicy, homeCountry: 'IN' } });
			await expect(
				svc.quote(
					input(link, { delivery: { kind: 'new', address: london as never, saveAs: null } }),
					rights,
					NOW,
				),
			).rejects.toMatchObject({ response: { issues: [{ code: 'delivery_not_allowed', params: { reason } }] } });
		}
		// Without its own shipping settings the shop uses the defaults.
		expect((await harness({ shippingSettings: null }).svc.quote(input(link), rights, NOW)).totals.goodsINR).toBe(
			40_000,
		);
	});

	it('prices another currency at the day’s rate with PayPal, and turns rupee-only methods off when set to', async () => {
		const usd = cart([cartLine()], { currency: 'USD', markupPercent: 5 });
		const quote = await harness({ cart: usd, rateFromINR: 0.012 }).svc.quote(input(link), rights, NOW);
		expect(quote).toMatchObject({ currency: 'USD', gateway: 'paypal', warnings: ['indiaBillingForeignCurrency'] });
		expect(quote.totals.total).toBe(506.52);
		expect(quote.methodsOff.filter((row) => row.reason === 'foreignCurrency')).toEqual([]);
		const strict = await harness({
			cart: usd,
			rateFromINR: 0.012,
			orderSettings: { manualPaymentCurrency: 'orderCurrency', warnIndiaBillingForeignCurrency: false },
		}).svc.quote(input(link), rights, NOW);
		expect(strict.methodsOff.filter((row) => row.reason === 'foreignCurrency').map((row) => row.method)).toEqual([
			'upi',
			'bankTransfer',
			'card',
			'cashOnDelivery',
		]);
		expect(strict.warnings).toEqual([]);
		// The server refuses a typed UPI payment there too, not only the screen (accounts chat's review, 30 Nov).
		await expect(
			harness({
				cart: usd,
				rateFromINR: 0.012,
				orderSettings: { manualPaymentCurrency: 'orderCurrency', warnIndiaBillingForeignCurrency: false },
			}).svc.create(input(typed(true)), actor, rights, NOW),
		).rejects.toMatchObject({
			response: { issues: [{ code: 'method_off', params: { reason: 'foreignCurrency' } }] },
		});
		const order = await harness({ cart: usd, rateFromINR: 0.012 }).svc.create(input(keepOpen), actor, rights, NOW);
		expect(order.currencyRecord).toMatchObject({ code: 'USD', source: 'fetch', inrPerUnit: 83.33 });
		expect(order.lines[0]?.lineTotalPaid).toBe(504);
		const unrated = await harness({ cart: usd, rateFromINR: 0 }).svc.create(input(keepOpen), actor, rights, NOW);
		expect(unrated.currencyRecord?.inrPerUnit).toBeNull();
	});

	it('refuses a blocked business and one that doesn’t buy from us, and a person can’t pay on account', async () => {
		await expect(
			harness({ business: business({}, { standing: 'blocked' }) }).svc.quote(input(link), rights, NOW),
		).rejects.toMatchObject({ response: { issues: [{ code: 'business_blocked' }] } });
		await expect(
			harness({ business: business({ roles: { supplier: true, customer: null } }) }).svc.quote(
				input(link),
				rights,
				NOW,
			),
		).rejects.toMatchObject({ response: { issues: [{ code: 'not_a_customer' }] } });
		await expect(harness({ business: null }).svc.quote(input(link), rights, NOW)).rejects.toMatchObject({
			response: { issues: [{ code: 'not_a_customer' }] },
		});
		const personal = await harness({ zone: null }).svc.quote(input(link, { buyer: toPerson }), rights, NOW);
		expect(personal.methodsOff).toContainEqual({ method: 'onAccount', reason: 'notABusiness' });
		expect(personal.credit).toBeNull();
	});

	it('lists the rule sets with their trace, the pieces that can’t go, and methods switched off', async () => {
		const methods = OrderSettings.parse({}).adminPaymentMethods;
		const { svc } = harness({
			cart: cart([cartLine(), secondLine]),
			shipping: shippingResult({
				lines: [
					{ lineId: 'u1', route: 'ruleSet', units: 2, discounted: false },
					{ lineId: 'u2', route: 'cantShip', units: 1, discounted: false },
				],
				groups: [
					{ ruleSetId: 'rs1', ruleSetName: null, version: 2, trace: [{ a: 1 }, { b: 2 }] },
					{ ruleSetId: null, ruleSetName: null, version: null, trace: [] },
					{ ruleSetId: 'rs3', ruleSetName: 'Old', version: null, trace: [] },
				],
			}),
			orderSettings: { adminPaymentMethods: { ...methods, upi: false } },
		});
		const quote = await svc.quote(input(link), rights, NOW);
		expect(quote.shipping.ruleSets).toEqual([{ id: 'rs1', version: 2, name: '' }]);
		expect(quote.shipping.trace).toEqual(['{"a":1}', '{"b":2}']);
		expect(quote.shipping.cannotShip).toEqual([{ lineId: 'line_2', reason: 'cantShip' }]);
		expect(quote.methodsOff).toContainEqual({ method: 'upi', reason: 'switchedOff' });
		await expect(svc.create(input(link), actor, rights, NOW)).rejects.toMatchObject({
			response: { issues: [{ code: 'cannot_ship', params: { skus: 'SAR-2' } }] },
		});
	});

	it('takes the coupons typed once each, refuses unknown ones, and knows a person’s first order', async () => {
		const { usedCount: _used, ...uncounted } = freeShip;
		const first = harness({ coupons: { TEN: tenOff, FREESHIP: uncounted } });
		const quote = await first.svc.quote(
			input(link, { buyer: toPerson, couponCodes: ['nope', 'ten', 'TEN', 'freeship'] }),
			rights,
			NOW,
		);
		expect(quote.coupons.map((row) => row.code)).toEqual(['TEN', 'FREESHIP']);
		expect(quote.couponRefusals).toEqual([{ code: 'NOPE', refusal: 'unknown' }]);
		expect(quote.totals).toMatchObject({ couponINR: 4_000, shippingINR: 0, totalINR: 36_000 });
		const later = harness({ firstOrders: 2, shipping: shippingResult({ status: 'unpriced', amountINR: null }) });
		const again = await later.svc.quote(input(link, { buyer: toPerson, couponCodes: ['TEN'] }), rights, NOW);
		expect(again.totals).toMatchObject({ shippingINR: 0, totalINR: 36_000 });
	});
});

describe('placing the order', () => {
	it('posts a payment typed at checkout to the books with the order, and one on its way without a receipt', async () => {
		const { svc, payments, books, created } = harness({ books: true });
		await svc.create(input(typed(true)), actor, rights, NOW);
		expect(books.paymentReceived).toHaveBeenCalledWith(payments[0], created[0], { tx: 1 }, 'adm_1', {
			keepCustomerPayment: true,
			party: created[0]?.buyer?.name,
		});
		const waiting = harness({ books: true });
		await waiting.svc.create(input(typed(false)), actor, rights, NOW);
		expect(waiting.payments[0]).toMatchObject({ state: 'pending', receivedOn: null, receiptNumber: null });
		expect(waiting.created[0]?.paymentStatus).toBe('pending_at_bank');
	});

	it('hands the books the day accepted for a shut month, for the payment typed alone, and the person’s right there', async () => {
		const { payment } = typed(true) as { payment: object };
		const paid = { method: 'manual', payment: { ...payment, amountINR: 1_000, bookOn: '2026-11-18' } } as never;
		const h = harness({ walletBalance: 500, books: true });
		await h.svc.create(
			input(paid, { buyer: toPerson, useWallet: true } as never),
			{ ...actor, mayPostWhenClosed: true },
			rights,
			NOW,
		);
		expect(h.payments.map(({ method }) => method)).toEqual(['upi', 'wallet']);
		const how = { keepCustomerPayment: true, mayPostWhenClosed: true, party: h.created[0]?.buyer?.name };
		expect(h.books.paymentReceived.mock.calls.map((call) => (call as unknown[])[4])).toEqual([
			{ ...how, bookOn: '2026-11-18' },
			// The wallet's own entry is of today, and so never keyed late.
			{ ...how, bookOn: null, stamp: null },
		]);
	});

	it('takes a new order number when one is taken, and gives up after five tries', async () => {
		const retried = harness({ createFails: ['orderNumber', 'orderNumber'] });
		expect((await retried.svc.create(input(keepOpen), actor, rights, NOW)).status).toBe('open');
		// Each clash moves a counting format past the number that was taken.
		expect(retried.skipped).toEqual([NOW, NOW]);
		const stuck = harness({ createFails: Array(5).fill('orderNumber') });
		await expect(stuck.svc.create(input(keepOpen), actor, rights, NOW)).rejects.toBeInstanceOf(
			DuplicateOrderKeyError,
		);
	});

	it('returns the first order for a key saved twice at once, and passes other failures on', async () => {
		const first = { id: 'ord_first' } as Order;
		expect(
			await harness({ createFails: ['idempotencyKey'], firstByKey: first }).svc.create(
				input(keepOpen),
				actor,
				rights,
				NOW,
			),
		).toBe(first);
		await expect(
			harness({ createFails: ['idempotencyKey'] }).svc.create(input(keepOpen), actor, rights, NOW),
		).rejects.toBeInstanceOf(DuplicateOrderKeyError);
		await expect(
			harness({ createFails: [new Error('database down')] }).svc.create(input(keepOpen), actor, rights, NOW),
		).rejects.toThrow('database down');
	});

	it('records a person’s order: saved addresses, the name from the address, a coupon used and a new address saved', async () => {
		const { svc, uses, saved, created } = harness({ zone: null });
		const order = await svc.create(
			input(link, {
				buyer: toPerson,
				delivery: { kind: 'saved', savedAddressId: 'adr_old' },
				billing: { kind: 'new', address: { ...kolkata, mobile: null } as never, saveAs: 'Office' },
				couponCodes: ['TEN'],
			}),
			actor,
			rights,
			NOW,
		);
		expect(order.buyer).toMatchObject({ kind: 'person', name: 'Boutique Nila', email: null, mobile: null });
		expect(order.zone).toBeNull();
		expect(order.shipping?.deliveryCountry).toBe('IN');
		expect(order.lines[0]?.couponINR).toBe(4_000);
		expect(uses).toEqual(['cpn_ten']);
		expect(saved).toEqual([
			[
				'cus_1',
				[
					{ choice: { kind: 'saved', savedAddressId: 'adr_old' }, address: order.addresses?.delivery },
					{
						choice: expect.objectContaining({ kind: 'new', saveAs: 'Office' }) as unknown,
						address: order.addresses?.billing,
					},
				],
				actor.id,
			],
		]);
		expect(created).toHaveLength(1);
		await expect(
			svc.quote(input(link, { buyer: toPerson, delivery: { kind: 'saved', savedAddressId: 'adr_x' } }), rights),
		).rejects.toMatchObject({ response: { issues: [{ code: 'address_missing' }] } });
		await expect(
			harness().svc.quote(input(link, { billing: { kind: 'saved', savedAddressId: 'adr_b' } }), rights, NOW),
		).resolves.toMatchObject({ invoiceAddress: { source: 'billing' } });
	});

	it('records a business with no accounts contact, on account by an unnamed actor, without notices', async () => {
		const noAccounts = harness({
			business: business({ contacts: [{ id: 'c', name: 'Owner', email: 'owner@nila.test', mobile: null }] }),
		});
		const order = await noAccounts.svc.create(
			input({ method: 'onAccount', creditOverrideReason: null }),
			{ id: null, name: null },
			rights,
			NOW,
		);
		expect(order.buyer).toMatchObject({ email: 'owner@nila.test', mobile: kolkata.mobile });
		expect(order.history[0]?.messages).toEqual([]);
		expect(noAccounts.ledger[0]).toMatchObject({ by: 'unknown', note: null, dueOn: '2026-12-20' });
		const nobody = harness({ business: business({ contacts: [] }) });
		const bare = await nobody.svc.create(
			input(link, { delivery: { kind: 'new', address: { ...kolkata, mobile: null } as never, saveAs: null } }),
			actor,
			rights,
			NOW,
		);
		expect(bare.buyer).toMatchObject({ email: null, mobile: null });
	});

	it('keeps each line’s regular price, MRP only above the price, and no zone rule for retail or unpriced lines', async () => {
		const { svc } = harness({
			cart: cart([
				cartLine({ zonePrice: null, mrpINR: 25_000, setOnSale: true }),
				{
					...secondLine,
					mrpINR: 9_000,
					zonePrice: {
						kind: 'priced',
						unitPriceINR: 10_000,
						retailUnitPriceINR: 10_000,
						rule: { tier: 'retail', ruleId: 'r0', ruleName: 'Retail' },
						belowCost: false,
						addOns: null,
					},
				},
			]),
			facts: [
				{ categoryPaths: [], currentSaleINR: null },
				{ categoryPaths: [], currentSaleINR: 9_500 },
			],
			shipping: shippingResult({ lines: [] }),
		});
		const order = await svc.create(input(keepOpen), actor, rights, NOW);
		expect(order.lines.map((row) => row.pricing)).toMatchObject([
			{ regularUnitINR: 20_000, mrpUnitINR: 25_000, zoneRule: null, discounted: false },
			{ regularUnitINR: 10_000, mrpUnitINR: null, zoneRule: null, discounted: false },
		]);
	});
	it('keeps the sale each line was priced in, and lets a coupon see it: never a sale read beside the price', async () => {
		const sale = { eventId: 'evt_puja', regularINR: 25_000, saleINR: 20_000 };
		const { svc } = harness({
			cart: cart([cartLine({ zonePrice: null, sale }), { ...secondLine, zonePrice: null }]),
			facts: [
				{ categoryPaths: [], currentSaleINR: null },
				// A sale that began after the second line was priced at its own ₹10,000.
				{ categoryPaths: [], currentSaleINR: 9_500 },
			],
			shipping: shippingResult({ lines: [] }),
		});
		const order = await svc.create(input(keepOpen, { couponCodes: ['TEN'] }), actor, rights, NOW);
		expect(order.lines.map((row) => row.pricing)).toMatchObject([
			{ regularUnitINR: 25_000, saleUnitINR: 20_000, saleEventId: 'evt_puja' },
			{ regularUnitINR: 10_000, saleUnitINR: null, saleEventId: null },
		]);
		// 10% off what is not on sale: the second line alone, ₹1,000.
		expect(order.lines.map((row) => row.couponINR)).toEqual([0, 1_000]);
	});
	it('records a set as its own line with its pieces beneath, billed to an older saved address', async () => {
		const { svc } = harness({
			zone: null,
			cart: cart([
				cartLine({
					zonePrice: null,
					setHeading: 'components',
					children: [
						{
							role: 'piece',
							key: 'blouse',
							parentKey: null,
							level: null,
							productId: 'p9',
							title: 'Blouse',
							sku: 'BL-1',
							image: null,
							variantId: null,
							variantLabel: null,
							quantity: 1,
							priceINR: 20_000,
							mrpINR: null,
						},
					],
				}),
			]),
		});
		const order = await svc.create(
			input(keepOpen, { buyer: toPerson, billing: { kind: 'saved', savedAddressId: 'adr_old' } }),
			{ id: 'adm_2', name: null },
			rights,
			NOW,
		);
		expect(order.lines.find((row) => row.lineId === 'line_1~blouse')).toMatchObject({
			productId: 'p9',
			addedBy: 'adm_2',
		});
		expect(order.addresses?.billing).toMatchObject({ savedAddressId: 'adr_old', country: 'IN' });
	});
});

describe('admin checkout: the customer’s wallet (owner, 29 Nov)', () => {
	const withWallet = (over: Record<string, unknown> = {}) =>
		input({ method: 'keepOpen' }, { buyer: toPerson, useWallet: true, ...over } as never);

	it('shows the buyer’s balance and what it takes, a person’s or a business’s, and none empty or unticked', async () => {
		const person = harness({ walletBalance: 3_000 });
		const quote = await person.svc.quote(withWallet(), rights);
		expect(quote.wallet).toMatchObject({ balanceINR: 3_000, takesINR: 3_000, takes: 3_000, inrPerUnit: null });
		expect(quote.wallet?.toPay).toBe(quote.totals.total - 3_000);
		expect(person.walletOwners).toEqual(['cus_1']);
		// Developer, 30 Nov: the wallet belongs to the customer account, so a business spends its own.
		const business = harness({ walletBalance: 3_000 });
		expect((await business.svc.quote(withWallet({ buyer: toBusiness }), rights)).wallet).toMatchObject({
			balanceINR: 3_000,
			takesINR: 3_000,
		});
		expect(business.walletOwners).toEqual(['biz_1']);
		expect((await harness({ walletBalance: 0 }).svc.quote(withWallet(), rights)).wallet).toBeNull();
		expect(
			(await harness({ walletBalance: 3_000 }).svc.quote(withWallet({ useWallet: false }), rights)).wallet,
		).toMatchObject({
			takesINR: 0,
		});
		expect((await harness().svc.quote(withWallet(), rights)).wallet).toBeNull();
		const usd = cart([cartLine()], { currency: 'USD', markupPercent: 5 });
		const dollars = await harness({ cart: usd, rateFromINR: 0.012, walletBalance: 1_000 }).svc.quote(
			withWallet(),
			rights,
		);
		expect(dollars.wallet).toMatchObject({ takesINR: 1_000, takes: 12.6, inrPerUnit: 79.37 });
	});

	it('pays the wallet’s share with the order, posted and spent once, and places an order it pays in full', async () => {
		const h = harness({ walletBalance: 1_000_000, books: true });
		const order = await h.svc.create(
			input({ method: 'paymentLink' }, { buyer: toPerson, useWallet: true } as never),
			actor,
			rights,
		);
		expect(h.payments).toEqual([
			expect.objectContaining({ method: 'wallet', ledgerId: 'led_wallet', recordedBy: 'adm_1' }),
		]);
		expect(h.moves).toEqual([expect.objectContaining({ kind: 'spent', by: 'adm_1' })]);
		expect(h.books.paymentReceived).toHaveBeenCalledOnce();
		expect(order.status).toBe('placed');
	});

	it('spends a business account’s own wallet on its order (developer, 30 Nov)', async () => {
		const h = harness({ walletBalance: 1_000_000, books: true });
		await h.svc.create(
			input({ method: 'paymentLink' }, { buyer: toBusiness, useWallet: true } as never),
			actor,
			rights,
		);
		expect(h.walletOwners).toEqual(['biz_1']);
		expect(h.moves).toEqual([expect.objectContaining({ kind: 'spent', customerId: 'biz_1' })]);
	});

	it('takes a typed payment for at most what is left after the wallet’s share (review B10)', async () => {
		const quoted = await harness({ walletBalance: 3_000 }).svc.quote(withWallet(), rights);
		const rest = quoted.totals.total - 3_000;
		const pay = (amountINR: number) =>
			harness({ walletBalance: 3_000 }).svc.create(
				input(
					{
						...typed(true),
						payment: { ...(typed(true) as { payment: object }).payment, amountINR },
					} as never,
					{
						buyer: toPerson,
						useWallet: true,
					} as never,
				),
				actor,
				rights,
			);
		await expect(pay(rest + 1)).rejects.toMatchObject({
			response: { issues: [expect.objectContaining({ code: 'payment_over_rest', params: { restINR: rest } })] },
		});
		expect((await pay(rest)).status).toBe('placed');
	});

	it('stops Place order when the figures moved, or the balance was spent meanwhile, and passes on anything else', async () => {
		await expect(
			harness({ walletBalance: 3_000 }).svc.create(
				withWallet({ expected: { total: 1, walletTakes: 3_000 } }),
				actor,
				rights,
			),
		).rejects.toMatchObject({
			response: { issues: [expect.objectContaining({ code: 'checkout_amount_changed' })] },
		});
		const h = harness({ walletBalance: 3_000 });
		const quoted = await h.svc.quote(withWallet(), rights);
		await expect(
			harness({ walletBalance: 3_000 }).svc.create(
				withWallet({ expected: { total: quoted.totals.total, walletTakes: 2_000 } }),
				actor,
				rights,
			),
		).rejects.toBeInstanceOf(ConflictException);
		await expect(
			harness({
				walletBalance: 3_000,
				walletMove: async () => Promise.reject(new Error('wallet_balance_short')),
			}).svc.create(withWallet({ expected: { total: quoted.totals.total, walletTakes: 3_000 } }), actor, rights),
		).rejects.toMatchObject({
			response: { issues: [expect.objectContaining({ code: 'wallet_balance_changed' })] },
		});
		await expect(
			harness({ walletBalance: 3_000, walletMove: async () => Promise.reject(new Error('db down')) }).svc.create(
				withWallet(),
				actor,
				rights,
			),
		).rejects.toThrow('db down');
	});
});

describe('Use it for another item (Order to Invoice brief, picture 4)', () => {
	const heldOrder = (
		left: Partial<NonNullable<Order['moneyLeft']>> | null = {},
		over: Record<string, unknown> = {},
	): Order =>
		({
			id: 'ord_a',
			orderNumber: 'ST-2612-257560',
			revision: 4,
			currency: 'INR',
			buyer: { kind: 'person', customerId: 'cus_1', businessId: null },
			history: [],
			// One piece still in no parcel, going to the address the new order goes to.
			lines: [{ lineId: 'line_a', quantity: 1 }],
			addresses: { delivery: checkedOf(kolkata), invoice: { needed: false } },
			moneyLeft:
				left === null
					? null
					: { amountINR: 2_100, since: '2026-12-22T00:44:00.000Z', choice: 'hold', settledAt: null, ...left },
			...over,
		}) as unknown as Order;
	const fromHeld = (over: Record<string, unknown> = {}) =>
		input(link, {
			buyer: toPerson,
			heldFrom: { orderId: 'ord_a', sameParcel: true },
			...over,
		} as never);
	const refused = (code: string) => ({ response: { issues: [expect.objectContaining({ code })] } });

	it('uses the held money first, in the first order’s parcel, then the wallet on the rest', async () => {
		const quote = await harness({ held: heldOrder(), walletBalance: 1_000 }).svc.quote(
			fromHeld({ useWallet: true }),
			rights,
		);
		// Same parcel: no second delivery charge.
		expect([quote.shipping.chargeINR, quote.totals.totalINR]).toEqual([0, 40_000]);
		expect(quote.held).toEqual({
			orderId: 'ord_a',
			orderNumber: 'ST-2612-257560',
			availableINR: 2_100,
			takesINR: 2_100,
			toPayINR: 36_900,
			sameParcel: true,
			sameParcelPossible: true,
		});
		expect(quote.wallet).toMatchObject({ takesINR: 1_000, toPay: 36_900 });
		// Unticked: delivery is charged as usual.
		const own = await harness({ held: heldOrder() }).svc.quote(
			fromHeld({ heldFrom: { orderId: 'ord_a', sameParcel: false } }),
			rights,
		);
		expect([own.shipping.chargeINR, own.held?.sameParcel, own.held?.toPayINR]).toEqual([200, false, 38_100]);
		// Its last piece already left, or it goes to another address: a parcel of its own, whatever the screen asks.
		for (const over of [{ lines: [] }, { addresses: { invoice: { needed: false } } }]) {
			const apart = await harness({ held: heldOrder({}, over) }).svc.quote(fromHeld(), rights);
			expect([apart.shipping.chargeINR, apart.held?.sameParcel, apart.held?.sameParcelPossible]).toEqual([
				200,
				false,
				false,
			]);
		}
		// More held than the new order costs: it takes only the total, and nothing is left to pay.
		const big = await harness({ held: heldOrder({ amountINR: 100_000 }) }).svc.quote(fromHeld(), rights);
		expect(big.held).toMatchObject({ takesINR: 40_000, toPayINR: 0 });
		expect((await harness().svc.quote(input(link), rights)).held).toBeNull();
	});

	it('refuses money no longer held, another buyer’s, or for an order not in rupees', async () => {
		const quote = (held: Order | null, over: Record<string, unknown> = {}, more: Options = {}) =>
			harness({ held, ...more }).svc.quote(fromHeld(over), rights);
		await expect(quote(null)).rejects.toMatchObject(refused('held_money_none'));
		await expect(quote(heldOrder(null))).rejects.toMatchObject(refused('held_money_none'));
		await expect(quote(heldOrder({ settledAt: '2026-12-22T01:00:00.000Z' }))).rejects.toMatchObject(
			refused('held_money_none'),
		);
		await expect(quote(heldOrder({ amountINR: 0 }))).rejects.toMatchObject(refused('held_money_none'));
		await expect(quote(heldOrder({}, { status: 'cancelled' }))).rejects.toMatchObject(refused('held_money_none'));
		await expect(
			quote(heldOrder({}, { buyer: { kind: 'person', customerId: 'cus_9', businessId: null } })),
		).rejects.toMatchObject(refused('held_money_other_buyer'));
		await expect(quote(heldOrder({}, { buyer: null }))).rejects.toMatchObject(refused('held_money_other_buyer'));
		await expect(quote(heldOrder(), { buyer: toBusiness })).rejects.toMatchObject(
			refused('held_money_other_buyer'),
		);
		await expect(
			quote(
				heldOrder(),
				{},
				{ cart: cart([cartLine()], { currency: 'USD', markupPercent: 5 }), rateFromINR: 0.012 },
			),
		).rejects.toMatchObject(refused('held_money_rupees_only'));
	});

	it('pays with the held money on the new order and takes it off the first, settled once nothing is left', async () => {
		const h = harness({ held: heldOrder(), books: true });
		const order = await h.svc.create(
			fromHeld({ expected: { total: 40_000, walletTakes: 0, heldTakes: 2_100 } }),
			actor,
			rights,
			NOW,
		);
		const payment = h.payments[0] as OrderPayment;
		expect(h.payments).toEqual([
			expect.objectContaining({
				method: 'heldMoney',
				amountINR: 2_100,
				from: { orderId: 'ord_a', orderNumber: 'ST-2612-257560' },
				receiptNumber: 'RC/26-27/000001',
				recordedBy: 'adm_1',
			}),
		]);
		expect(h.books.paymentReceived).toHaveBeenCalledOnce();
		expect(order.sameParcelAs).toEqual({ orderId: 'ord_a', orderNumber: 'ST-2612-257560' });
		expect(order.history[0]?.detail).toMatchObject({ heldFrom: 'ST-2612-257560' });
		expect(order.status).toBe('awaiting_payment');
		expect(h.updates).toHaveLength(1);
		expect(h.updates[0]?.moneyLeft).toEqual({
			amountINR: 0,
			since: '2026-12-22T00:44:00.000Z',
			choice: 'different_item',
			settledAt: NOW.toISOString(),
			usedOn: [
				{
					orderId: order.id,
					orderNumber: 'ST-2611-482190',
					paymentId: payment.id,
					amountINR: 2_100,
					at: NOW.toISOString(),
				},
			],
		});
		expect(h.updates[0]?.history.at(-1)).toMatchObject({
			kind: 'moneyLeft',
			detail: { amountINR: 2_100, how: 'different_item', order: 'ST-2611-482190' },
		});
	});

	it('leaves the rest held when the new item costs less, and a business uses its own', async () => {
		const earlier = {
			orderId: 'ord_b',
			orderNumber: 'ST-2612-100001',
			paymentId: 'pay_b',
			amountINR: 500,
			at: '2026-12-22T00:50:00.000Z',
		};
		const h = harness({
			held: heldOrder(
				{ amountINR: 100_000, usedOn: [earlier] },
				{ buyer: { kind: 'business', customerId: null, businessId: 'biz_1' } },
			),
		});
		const order = await h.svc.create(
			fromHeld({ buyer: toBusiness, expected: { total: 40_000, walletTakes: 0, heldTakes: 40_000 } }),
			actor,
			rights,
			NOW,
		);
		expect(h.updates[0]?.moneyLeft).toMatchObject({ amountINR: 60_000, choice: 'hold', settledAt: null });
		expect(h.updates[0]?.moneyLeft?.usedOn).toEqual([earlier, expect.objectContaining({ orderId: order.id })]);
		// Paid in full by the held money.
		expect(order.status).toBe('placed');
	});

	it('stops Place order when the held money’s share moved, a typed payment covers more than the rest, or the first order changed', async () => {
		await expect(
			harness({ held: heldOrder() }).svc.create(
				fromHeld({ expected: { total: 40_000, walletTakes: 0, heldTakes: 1_000 } }),
				actor,
				rights,
			),
		).rejects.toMatchObject({
			response: {
				issues: [
					expect.objectContaining({
						code: 'checkout_amount_changed',
						params: expect.objectContaining({ heldTakesBefore: 1_000, heldTakesAfter: 2_100 }),
					}),
				],
			},
		});
		await expect(
			harness({ held: heldOrder() }).svc.create(
				fromHeld({ payment: typed(true), expected: { total: 40_000, walletTakes: 0, heldTakes: 2_100 } }),
				actor,
				rights,
			),
		).rejects.toMatchObject(refused('payment_over_rest'));
		await expect(
			harness({ held: heldOrder(), updateFails: new StaleRevisionError('order', 'ord_a') }).svc.create(
				fromHeld({ expected: { total: 40_000, walletTakes: 0, heldTakes: 2_100 } }),
				actor,
				rights,
			),
		).rejects.toBeInstanceOf(ConflictException);
	});

	it('makes no held-money payment for an order that costs nothing', async () => {
		const free = cartLine({ unitPriceINR: 0, unitPrice: 0, lineTotal: 0, lineTotalINR: 0 });
		const h = harness({ held: heldOrder(), cart: cart([free]) });
		const order = await h.svc.create(
			fromHeld({ expected: { total: 0, walletTakes: 0, heldTakes: 0 } }),
			actor,
			rights,
			NOW,
		);
		expect([h.payments, h.updates, order.sameParcelAs]).toEqual([
			[],
			[],
			{ orderId: 'ord_a', orderNumber: 'ST-2612-257560' },
		]);
	});
});

describe('where a cart would go from (Order to Invoice brief, picture 11)', () => {
	const asked = { buyer: toPerson, currency: 'INR', lines: [] } as never;
	const planned = (plan: unknown, names: Record<string, string> = {}, view = cart([cartLine(), secondLine])) => {
		const h = harness({ cart: view });
		const planNow = vi.fn(async (_order: Pick<Order, 'lines'>) => ({
			plan,
			names: new Map(Object.entries(names)),
		}));
		Object.assign(h.svc, { stock: { planNow } });
		return { ...h, planNow };
	};

	it('names the place of each line and the places together, a place without a name by its id', async () => {
		const h = planned(
			{ places: ['loc_1', 'loc_2'], lines: { line_1: 'loc_1', line_2: 'loc_2' } },
			{ loc_1: 'Kolkata shop' },
		);
		expect(await h.svc.cartPlaces(asked, NOW)).toEqual({
			lines: [
				{ lineId: 'line_1', locationId: 'loc_1', locationName: 'Kolkata shop' },
				{ lineId: 'line_2', locationId: 'loc_2', locationName: null },
			],
			places: [
				{ id: 'loc_1', name: 'Kolkata shop' },
				{ id: 'loc_2', name: 'loc_2' },
			],
		});
		// Planned from the lines Place order would save; nothing is saved.
		expect(h.planNow.mock.calls[0]?.[0].lines).toMatchObject([
			{ lineId: 'line_1', productId: 'p1', quantity: 2, addedAt: NOW.toISOString() },
			{ lineId: 'line_2', productId: 'p2', quantity: 1 },
		]);
		expect([h.created, h.payments]).toEqual([[], []]);
	});

	it('gives every line the one place that holds it all, and no place at all without a plan', async () => {
		const one = await planned({ places: ['loc_1'], lines: {} }, { loc_1: 'Kolkata shop' }).svc.cartPlaces(asked);
		expect(one.lines.map((line) => line.locationName)).toEqual(['Kolkata shop', 'Kolkata shop']);
		expect(one.places).toEqual([{ id: 'loc_1', name: 'Kolkata shop' }]);
		expect(await planned(null).svc.cartPlaces(asked)).toEqual({
			lines: [
				{ lineId: 'line_1', locationId: null, locationName: null },
				{ lineId: 'line_2', locationId: null, locationName: null },
			],
			places: [],
		});
	});
});

describe('what is asked again while the order is placed', () => {
	const heldBy = (rule: () => number) => ({
		orderMoney: { moneyOf: async () => ({ money: { heldINR: rule() } }), summary: async () => null },
	});
	const first = {
		id: 'ord_a',
		orderNumber: 'ST-2612-257560',
		revision: 4,
		currency: 'INR',
		buyer: { kind: 'person', customerId: 'cus_1', businessId: null },
		history: [],
		lines: [{ lineId: 'line_a', quantity: 1 }],
		addresses: { delivery: checkedOf(kolkata), invoice: { needed: false } },
		// The order's own copy of what is held is older than its payments.
		moneyLeft: { amountINR: 9_000, since: '2026-12-22T00:44:00.000Z', choice: 'hold', settledAt: null },
	} as unknown as Order;
	const fromHeld = (expected: AdminOrderCreate['expected']) =>
		input(link, { buyer: toPerson, heldFrom: { orderId: 'ord_a', sameParcel: true }, expected } as never);

	it('takes held money by the order money rule, and refuses it when less is held by the time it is saved', async () => {
		const h = harness({ held: first });
		Object.assign(
			h.svc,
			heldBy(() => 2_100),
		);
		const expected = { total: 40_000, walletTakes: 0, heldTakes: 2_100 };
		expect((await h.svc.quote(fromHeld(null), rights)).held).toMatchObject({
			availableINR: 2_100,
			takesINR: 2_100,
		});
		await h.svc.create(fromHeld(expected), actor, rights, NOW);
		expect(h.updates[0]?.moneyLeft).toMatchObject({ amountINR: 0, settledAt: NOW.toISOString() });
		// ₹2,100 when it was priced, ₹900 inside the transaction: a refund went out in between.
		const late = harness({ held: first });
		const left = [2_100, 900];
		Object.assign(
			late.svc,
			heldBy(() => left.shift() as number),
		);
		await expect(late.svc.create(fromHeld(expected), actor, rights, NOW)).rejects.toMatchObject({
			status: 409,
			response: { issues: [{ code: 'held_money_none', path: 'heldFrom' }] },
		});
		expect(late.updates).toEqual([]);
	});

	it('refuses an order on account when the account’s limit was used by another order meanwhile (R1-28)', async () => {
		const onAccount = (reason: string | null) => input({ method: 'onAccount', creditOverrideReason: reason });
		const usedUp = () => {
			const h = harness();
			const asked: unknown[][] = [];
			Object.assign(h.svc, {
				accountHold: {
					creditInTurn: async (...turn: unknown[]) => (asked.push(turn), { refusal: 'overLimit' }),
					goesOnAccount: async () => undefined,
					moneyFollows: async () => undefined,
				},
			});
			return { ...h, asked };
		};
		const h = usedUp();
		await expect(h.svc.create(onAccount(null), actor, rights, NOW)).rejects.toMatchObject({
			status: 409,
			response: { issues: [{ code: 'method_off', path: 'payment', params: { reason: 'overLimit' } }] },
		});
		expect(h.created).toEqual([]);
		expect(h.asked).toEqual([['biz_1', 40_200, expect.any(Boolean), { tx: 1 }]]);
		// Someone who may approve it once gave the reason: it goes through.
		const approved = await usedUp().svc.create(
			onAccount('Agreed on the phone'),
			actor,
			{ ...rights, creditOverride: true },
			NOW,
		);
		expect(approved.status).toBe('placed');
	});

	it('counts cash our staff hold toward the limit on cash from one person, and a courier’s not yet (A-65)', async () => {
		const cash = (over: Record<string, unknown>) =>
			input(
				{
					method: 'manual',
					payment: { ...(typed(true) as { payment: object }).payment, method: 'cashOnDelivery', ...over },
				} as never,
				{ buyer: toPerson },
			);
		const place = async (over: Record<string, unknown>, refuseOver = vi.fn(async () => undefined)) => {
			const h = harness();
			Object.assign(h.svc, { cashReceipts: { refuseOver } });
			await h.svc.create(cash(over), actor, rights, NOW);
			const [payment] = h.payments;
			return {
				asked: refuseOver.mock.calls,
				kept: [payment?.collector, payment?.collectedBy, payment?.receivedOn],
			};
		};
		const byStaff = await place({ collectedBy: 'Counter desk' });
		expect(byStaff.kept).toEqual(['staff', 'Counter desk', '2026-11-20']);
		expect(byStaff.asked).toEqual([
			[
				expect.objectContaining({
					day: '2026-11-20',
					cashINR: 40_200,
					buyer: expect.objectContaining({ customerId: 'cus_1' }),
					orders: [{ orderId: expect.stringMatching(/^ord_/), cashINR: 40_200 }],
				}),
				{ tx: 1 },
			],
		]);
		expect(await place({ collector: 'courier' })).toEqual({ asked: [], kept: ['courier', null, '2026-11-20'] });
		expect(await place({ received: false })).toEqual({ asked: [], kept: ['staff', null, null] });
		const over = vi.fn(async () => {
			throw new ConflictException('cash_limit');
		});
		await expect(place({}, over as never)).rejects.toThrow('cash_limit');
	});

	it('numbers the wallet’s and the held money’s papers without a place while the order has none to go from', async () => {
		const asked: Array<{ locationId: unknown }> = [];
		const h = harness({ held: first, walletBalance: 1_000 });
		Object.assign(h.svc, {
			...heldBy(() => 2_100),
			stock: { route: async (order: Order) => order, reserve: async () => undefined },
			numbers: {
				orderNumber: async () => 'ST-2611-482190',
				issue: async (_paper: unknown, on: { locationId: unknown }) => (asked.push(on), `RV/${asked.length}`),
			},
		});
		await h.svc.create({ ...fromHeld(null), useWallet: true }, actor, rights, NOW);
		expect(h.payments.map((payment) => [payment.method, payment.amountINR, payment.receiptNumber])).toEqual([
			['wallet', 1_000, 'RV/1'],
			['heldMoney', 2_100, 'RV/2'],
		]);
		expect(asked.map((on) => on.locationId)).toEqual([null, null]);
	});

	it('rounds the total to a whole rupee and shows the paise as the round off', async () => {
		const odd = cartLine({
			unitPriceINR: 20_000.3,
			unitPrice: 20_000.3,
			lineTotal: 40_000.6,
			lineTotalINR: 40_000.6,
		});
		const quote = await harness({ cart: cart([odd]) }).svc.quote(input(link), rights);
		expect(quote.totals).toMatchObject({ goodsINR: 40_000.6, totalINR: 40_201, total: 40_201, roundOffINR: 0.4 });
		expect((await harness().svc.quote(input(link), rights)).totals).not.toHaveProperty('roundOffINR');
	});
});
