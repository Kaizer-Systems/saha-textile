import { ConflictException } from '@nestjs/common';
import { Order, OrderSettings, type AdminCartView, type AdminOrderCreate } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { AdminOrderCreateService } from '../src/admin-orders/admin-order-create.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

/**
 * Create order's payment step takes its method and instrument from Settings › Payment methods (brief 26 revision 9,
 * F4; wallet brief version 3, V3.1–V3.2): a card names its machine, and the payment keeps what was picked.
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
const checked = {
	...kolkata,
	state: 'West Bengal',
	gstStateCode: '19',
	country: 'IN',
	phone: '+91 9830012345',
	altMobile: null,
};

const view = (over: Partial<AdminCartView['lines'][number]> = {}): AdminCartView => ({
	currency: 'INR',
	markupPercent: 0,
	subtotalINR: 40_000,
	subtotal: 40_000,
	lines: [
		{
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
		},
	],
});

const input = (payment: AdminOrderCreate['payment'], key = 'key-0000000000000001'): AdminOrderCreate => ({
	cart: {
		buyer: { kind: 'business', businessId: 'biz_1' },
		currency: 'INR',
		lines: [{ productId: 'p1', variationId: 'v1', quantity: 2, addons: [] }],
	},
	delivery: { kind: 'new', address: kolkata as never, saveAs: null },
	billing: null,
	indianInvoiceAddress: null,
	couponCodes: [],
	payment,
	comment: null,
	idempotencyKey: key,
	useWallet: false,
	expected: null,
});

const tenOff = {
	id: 'cpn_ten',
	code: 'TEN',
	title: '10% off',
	kind: 'percentOff',
	value: 10,
	capINR: null,
	scope: { kind: 'wholeOrder' },
	excludedProductIds: [],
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

function harness(cart = view(), limitINR = 200_000, outstanding = 0, orderSettings: Record<string, unknown> = {}) {
	const created: Order[] = [];
	const reserved: number[] = [];
	const payments: unknown[] = [];
	const saved: Array<[string, unknown]> = [];
	const told: string[] = [];
	const svc = new AdminOrderCreateService(
		{
			price: async () => cart,
			buyerZone: async () => ({ zone: { id: 'zone_w', code: 'WHOLESALE', name: 'Wholesale', version: 3 } }),
		} as never,
		{
			factsFor: async () => [
				{ product: { tags: [] }, facts: { categoryPaths: [['cat_silk']], currentSaleINR: null } },
			],
		} as never,
		{ convert: async () => ({ rateFromINR: 1 }) } as never,
		{
			refuseNotOffered: async () => undefined,
			check: async () => checked,
			add: async (id: string, address: unknown) => void saved.push([id, address]),
		} as never,
		{
			tryCart: async () => ({
				status: 'priced',
				zone: 'domestic',
				amountINR: 200,
				lines: [{ lineId: 'x', route: 'ruleSet' }],
				groups: [{ ruleSetId: 'rs1', ruleSetName: 'Domestic', version: 2, trace: [] }],
			}),
		} as never,
		{ orderNumber: async () => 'ST-2611-482190', issue: async () => 'RC/26-27/000001' } as never,
		{
			route: async (o: object) => ({ ...o, shipsFromLocationId: 'loc_b' }),
			reserve: async (_o: Order, lines: Order['lines']) => reserved.push(lines.length),
		} as never,
		{
			findByIdempotencyKey: async (key: string) =>
				created.find((row) => (row as Order & { key?: string }).key === key) ?? null,
			create: async (order: Order, key: string) => {
				const saved = { ...order, key } as Order;
				created.push(saved);
				return saved;
			},
			countPlacedByCustomer: async () => 0,
		} as never,
		{ save: async (payment: unknown) => payments.push(payment) } as never,
		{ get: async () => OrderSettings.parse(orderSettings) } as never,
		{
			findById: async () => ({
				id: 'biz_1',
				legalName: 'Boutique Nila',
				gstin: '19ABCDE1234F1Z5',
				contacts: [{ id: 'c', name: 'Accounts', email: 'accounts@nila.test', mobile: null, isAccounts: true }],
				addresses: [],
				roles: {
					supplier: false,
					customer: { zoneId: 'zone_w', creditLimitINR: limitINR, creditDays: 30, standing: 'active' },
				},
			}),
		} as never,
		{
			findById: async (id: string) =>
				id === 'cus_1' ? { id: 'cus_1', displayName: 'Kavita Iyer', status: 'active', addresses: [] } : null,
			list: async (query: { q: string; pageSize: number }) => ({
				items: [
					{
						id: 'cus_1',
						displayName: 'Kavita Iyer',
						email: 'kavita@example.test',
						phone: '+91 9831122334',
						status: 'active',
						addresses: [{}, {}],
					},
					{
						id: 'cus_2',
						displayName: '',
						email: 'gone@example.test',
						phone: null,
						status: 'blocked',
						addresses: [],
					},
					{ id: 'cus_3', email: null, phone: '+91 9000000000', status: 'pending', addresses: [] },
				].slice(0, query.pageSize),
				meta: {},
			}),
		} as never,
		{
			balance: async () => outstanding,
		} as never,
		{
			findByCode: async (code: string) => (code === 'TEN' ? tenOff : code === 'FREESHIP' ? freeShip : null),
			listUsable: async () => [tenOff],
			usesBy: async () => 0,
			recordUse: async () => undefined,
		} as never,
		{ getSettings: async () => ({ abroadPolicy: 'exportOffIndianInvoice', homeCountry: 'IN' }) } as never,
		{ withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({}) } as never,
		{
			plan: (_order: unknown, templates: string[]) =>
				templates.map((template) => ({ channel: 'email' as const, template })),
			wait: async () => undefined,
			send: async (order: { orderNumber: string }, templates: string[]) =>
				void told.push(...templates.map((template) => `${order.orderNumber}:${template}`)),
		} as never,
	);
	return { svc, created, reserved, payments, saved, told };
}

const actor = { id: 'adm_1', name: null };
const rights = { belowCost: false, creditOverride: false, keepOpen: true };

const typed = (over: Record<string, unknown> = {}): AdminOrderCreate['payment'] =>
	({
		method: 'manual',
		payment: {
			method: 'card',
			amountINR: 40_200,
			reference: '662104',
			receivedOn: '2026-11-30',
			received: true,
			note: null,
			proofMediaId: null,
			...over,
		},
	}) as AdminOrderCreate['payment'];

/** Payment methods as the server has them: a card method with Pine Labs › Plutus 2 at the Behala store. */
function withMethods(built: ReturnType<typeof harness>) {
	const methods = {
		resolve: vi.fn(
			async (
				_screen: string,
				_place: string | undefined,
				kind: string,
				methodId: string,
				instrumentId?: string,
			) => {
				if (kind === 'upi' && methodId === 'pm_card')
					throw new ConflictException('payment_method_kind_mismatch');
				return {
					methodId,
					instrumentId: instrumentId ?? (kind === 'card' ? 'pm_plutus2' : null),
					methodName: { en: kind === 'card' ? 'Card' : 'UPI', bn: '' },
					instrumentName: kind === 'card' ? 'Pine Labs › Plutus 2' : null,
				};
			},
		),
		markUsed: vi.fn(async () => undefined),
		// Revision 11 (Q-b): where the payment was taken, never where the order ships from.
		placeOf: vi.fn(async (_by: string | null, given: string | null | undefined) => ({
			locationId: given ?? null,
			name: given ? 'Behala store' : null,
		})),
	};
	(built.svc as unknown as { paymentMethods: unknown }).paymentMethods = methods;
	return { ...built, methods };
}

const refusal = (reason: string) => ({ response: { issues: [{ code: 'method_off', params: { reason } }] } });

describe('Create order’s payment from Settings › Payment methods', () => {
	it('keeps the card’s method, machine and names, picked where the payment was taken, and fixes the rows’ kind', async () => {
		const { svc, payments, methods } = withMethods(harness());
		await svc.create(
			input(typed({ methodId: 'pm_card', instrumentId: 'pm_plutus2', placeLocationId: 'loc_g' })),
			actor,
			rights,
		);
		expect(methods.resolve).toHaveBeenCalledWith('recordPayment', 'loc_g', 'card', 'pm_card', 'pm_plutus2');
		expect(payments.at(-1)).toMatchObject({
			method: 'card',
			methodId: 'pm_card',
			instrumentId: 'pm_plutus2',
			methodName: { en: 'Card', bn: '' },
			instrumentName: 'Pine Labs › Plutus 2',
			placeLocationId: 'loc_g',
			placeName: 'Behala store',
		});
		expect(methods.markUsed).toHaveBeenCalledWith(['pm_card', 'pm_plutus2'], {});
	});

	it('passes no store for a payment not taken at one, as Record payment does', async () => {
		const built = withMethods(harness());
		await built.svc.create(input(typed({ method: 'upi', methodId: 'pm_upi' })), actor, rights);
		expect(built.methods.resolve).toHaveBeenCalledWith('recordPayment', undefined, 'upi', 'pm_upi', undefined);
		expect(built.payments.at(-1)).toMatchObject({ methodId: 'pm_upi', instrumentName: null });
	});

	it('keeps a UPI payment typed without a method as before, and lets the methods refuse a wrong pick', async () => {
		const { svc, payments, methods } = withMethods(harness());
		await svc.create(input(typed({ method: 'upi' })), actor, rights);
		expect(methods.resolve).not.toHaveBeenCalled();
		expect(payments.at(-1)).not.toHaveProperty('methodId');
		await expect(
			svc.create(input(typed({ method: 'upi', methodId: 'pm_card' }), 'key-0000000000000002'), actor, rights),
		).rejects.toThrow('payment_method_kind_mismatch');
	});

	it('takes a UPI method’s pick when Payment methods are not wired (older setups keep the typed payment)', async () => {
		const { svc, payments } = harness();
		await svc.create(input(typed({ method: 'upi', methodId: 'pm_upi' })), actor, rights);
		expect(payments.at(-1)).toMatchObject({ method: 'upi' });
		expect(payments.at(-1)).not.toHaveProperty('methodId');
	});

	it('refuses a card with no method, or with no Payment methods to name its machine', async () => {
		const wired = withMethods(harness());
		await expect(wired.svc.create(input(typed()), actor, rights)).rejects.toMatchObject(refusal('switchedOff'));
		const bare = harness();
		await expect(bare.svc.create(input(typed({ methodId: 'pm_card' })), actor, rights)).rejects.toMatchObject(
			refusal('switchedOff'),
		);
		expect(wired.payments).toHaveLength(0);
	});

	it('greys the card on an order not in rupees, and refuses one sent anyway', async () => {
		const gbp = { ...view(), currency: 'GBP', markupPercent: 4 } as AdminCartView;
		const { svc } = withMethods(harness(gbp, 200_000, 0, { manualPaymentCurrency: 'orderCurrency' }));
		const body = input(typed({ methodId: 'pm_card' }));
		const abroad = { ...body, cart: { ...body.cart, currency: 'GBP' } } as AdminOrderCreate;
		const quote = await svc.quote(abroad, rights);
		expect(quote.methodsOff).toContainEqual({
			method: 'card',
			reason: 'foreignCurrency',
		});
		// £/$ links (owner, 1 Dec): a pound order's link lasts the store's hours; a rupee order's has none.
		expect(quote.linkValidHours).toBe(24);
		expect((await harness().svc.quote(input(typed()), rights)).linkValidHours).toBeNull();
		await expect(svc.create(abroad, actor, rights)).rejects.toMatchObject(refusal('foreignCurrency'));
	});

	it('checks a card the same way while other methods are off: one with its machine goes through, one without is refused', async () => {
		// Someone who may not keep an order open sees "keep open" off, and nothing else.
		const noKeepOpen = { ...rights, keepOpen: false };
		const { svc, payments } = withMethods(harness());
		expect((await svc.quote(input(typed({ methodId: 'pm_card' })), noKeepOpen)).methodsOff).toEqual([
			{ method: 'keepOpen', reason: 'noPermission' },
		]);
		await svc.create(input(typed({ methodId: 'pm_card' })), actor, noKeepOpen);
		expect(payments.at(-1)).toMatchObject({ method: 'card', methodId: 'pm_card', instrumentId: 'pm_plutus2' });
		await expect(svc.create(input(typed(), 'key-0000000000000002'), actor, noKeepOpen)).rejects.toMatchObject(
			refusal('switchedOff'),
		);
		expect(payments).toHaveLength(1);
	});
});
