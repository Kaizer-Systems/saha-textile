import {
	BookPart,
	Order,
	OrderSettings,
	PeriodLock,
	type AdminCartView,
	type AdminOrderCreate,
	type LedgerEntry,
} from '@saha-textile/contracts';
import type { YearCloseRecord } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AdminOrderCreateService } from '../src/admin-orders/admin-order-create.service';
import { accountHoldOn } from './account-hold-memory';
import { dateRulesOver, refusedDay } from './date-rules-memory';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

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

const business = (creditLimitINR: number) => ({
	id: 'biz_1',
	legalName: 'Boutique Nila',
	gstin: '19ABCDE1234F1Z5',
	contacts: [{ id: 'c', name: 'Accounts', email: 'accounts@nila.test', mobile: null, isAccounts: true }],
	addresses: [],
	roles: {
		supplier: false,
		customer: { zoneId: 'zone_w', creditLimitINR, creditDays: 30, standing: 'active' },
	},
});

function harness(
	cart = view(),
	limitINR = 200_000,
	outstanding = 0,
	orderSettings: Record<string, unknown> = {},
	/** The order customer's own offer switches (consent brief, 23 Dec 2026). */
	offers: { email: boolean; sms: boolean } | null = null,
	/** The date rules' own parts: the check and the audit log. */
	dated: { check: unknown; audit: unknown } | null = null,
) {
	const created: Order[] = [];
	const ledger: LedgerEntry[] = [];
	const reserved: number[] = [];
	const payments: unknown[] = [];
	const saved: unknown[] = [];
	const told: string[] = [];
	const [numbered, routed]: [string[], string[]] = [[], []];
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
			keepFromOrder: async (...kept: unknown[]) => void saved.push(kept),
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
		{
			orderNumber: async (_context: unknown, _at: Date, day: string) => {
				numbered.push(day);
				return 'ST-2611-482190';
			},
			issue: async () => 'RC/26-27/000001',
		} as never,
		{
			route: async (o: object, _context: unknown, day: string) => {
				routed.push(day);
				return { ...o, shipsFromLocationId: null };
			},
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
			findById: async () => business(limitINR),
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
			findByCode: async (code: string) =>
				code === 'TEN'
					? tenOff
					: code === 'FREESHIP'
						? freeShip
						: code === 'NEWS'
							? { ...tenOff, id: 'cpn_news', code: 'NEWS', onlyForOffersBy: { email: true, sms: false } }
							: null,
			listUsable: async () => [tenOff],
			usesBy: async () => 0,
			recordUse: async () => undefined,
		} as never,
		{ getSettings: async () => ({ abroadPolicy: 'exportOffIndianInvoice', homeCountry: 'IN' }) } as never,
		{ withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({}) } as never,
		{
			plan: (_order: unknown, templates: string[], _earlierParcel: boolean, place: string) =>
				templates.map((template) => ({ channel: 'email' as const, template, place })),
			wait: async () => undefined,
			send: async (order: { orderNumber: string }, templates: string[]) =>
				void told.push(...templates.map((template) => `${order.orderNumber}:${template}`)),
		} as never,
		null,
		null,
		null,
		null,
		(offers ? { offersOf: async () => offers } : null) as never,
		null,
		null,
		null,
		null,
		accountHoldOn({ rows: ledger, business: business(limitINR), outstandingINR: outstanding }),
		(dated ? { check: dated.check } : null) as never,
		(dated?.audit ?? null) as never,
	);
	return { svc, created, ledger, reserved, payments, saved, told, numbered, routed };
}

const actor = { id: 'adm_1', name: null };
const rights = { belowCost: false, creditOverride: false, keepOpen: true };

describe('create order (oc01–oc03, ck01–ck08)', () => {
	it('lists a business buyer’s saved addresses for the checkout, and refuses an unknown customer', async () => {
		const { svc } = harness();
		expect(await svc.buyerAddresses({ kind: 'business', businessId: 'biz_1' })).toEqual([]);
		await expect(svc.buyerAddresses({ kind: 'person', customerId: 'cus_x' })).rejects.toMatchObject({
			response: { issues: [{ code: 'customer_missing' }] },
		});
	});

	it('saves a new address to the customer with the order, never on a quote, and says who added it', async () => {
		const { svc, saved } = harness();
		const body: AdminOrderCreate = {
			...input({ method: 'paymentLink' }),
			cart: { ...input({ method: 'paymentLink' }).cart, buyer: { kind: 'person', customerId: 'cus_1' } },
			delivery: { kind: 'new', address: kolkata as never, saveAs: 'Home' },
		};
		await svc.quote(body, rights);
		await svc.quote(body, rights);
		expect(saved).toHaveLength(0);
		await svc.create(body, actor, rights);
		// The address as the order's own check left it, with the name it is saved by, and who places the order.
		const delivery = expect.objectContaining({ line1: checked.line1, state: checked.state }) as unknown;
		expect(saved).toEqual([
			[
				'cus_1',
				[
					{ choice: expect.objectContaining({ kind: 'new', saveAs: 'Home' }) as unknown, address: delivery },
					{ choice: null, address: delivery },
				],
				'adm_1',
			],
		]);
	});

	it('tries an unsaved coupon on a real cart, line by line', async () => {
		const { svc } = harness();
		const { id: _id, enabled: _on, usedCount: _used, ...fields } = tenOff;
		const result = await svc.couponTry({
			coupon: { ...fields, audience: { kind: 'firstOrder' } } as never,
			items: [{ productId: 'p1', variantId: 'v1', quantity: 2 }],
			deliveryINR: 200,
			withCodes: [],
		});
		expect(result).toMatchObject({
			refusal: null,
			applied: { code: 'TEN', amountINR: 4_000 },
			lines: [{ reason: 'applied', amountINR: 4_000, onSale: false }],
			totalBeforeINR: 40_200,
			totalAfterINR: 36_200,
		});
	});

	it('tries a combining coupon together with the others that combine (cp04)', async () => {
		const { svc } = harness();
		const { id: _id, enabled: _on, usedCount: _used, ...fields } = tenOff;
		const result = await svc.couponTry({
			coupon: { ...fields, code: 'WEDDING10' } as never,
			items: [{ productId: 'p1', variantId: 'v1', quantity: 2 }],
			deliveryINR: 100,
			withCodes: ['FREESHIP'],
		});
		expect(result.used.map((row) => row.code)).toEqual(['WEDDING10', 'FREESHIP']);
		expect(result.deliveryOff).toEqual({ code: 'FREESHIP', amountINR: 100 });
		expect(result.lines[0]?.byCoupon).toEqual([{ code: 'WEDDING10', amountINR: 4_000 }]);
		expect(result.totalAfterINR).toBe(36_000);
	});

	it('checks a coupon only for customers who get our offers on the order’s customer, read live', async () => {
		const person = (on: boolean) => harness(view(), 200_000, 0, {}, { email: on, sms: false });
		const body = (buyer: AdminOrderCreate['cart']['buyer']): AdminOrderCreate => ({
			...input({ method: 'paymentLink' }),
			cart: { ...input({ method: 'paymentLink' }).cart, buyer },
			couponCodes: ['NEWS'],
		});
		const refused = await person(false).svc.quote(body({ kind: 'person', customerId: 'cus_1' }), rights);
		expect(refused.couponRefusals).toEqual([{ code: 'NEWS', refusal: 'needsOffers' }]);
		const applied = await person(true).svc.quote(body({ kind: 'person', customerId: 'cus_1' }), rights);
		expect(applied.couponRefusals).toEqual([]);
		// A business has no offer switches.
		const business = await person(true).svc.quote(body({ kind: 'business', businessId: 'biz_1' }), rights);
		expect(business.couponRefusals).toEqual([{ code: 'NEWS', refusal: 'needsOffers' }]);
	});

	it('lists the coupons a checkout can use, with what each would take off', async () => {
		const { svc } = harness();
		expect(await svc.couponOptions(input({ method: 'paymentLink' }), rights)).toEqual([
			expect.objectContaining({ code: 'TEN', wouldTakeINR: 4_000, refusal: null }),
		]);
		expect(await svc.couponOptions({ ...input({ method: 'paymentLink' }), couponCodes: ['TEN'] }, rights)).toEqual(
			[],
		);
	});

	it('finds shop customers for the picker by name, phone or email, leaving out blocked ones', async () => {
		const { svc } = harness();
		expect(await svc.searchCustomers('9831', 10)).toEqual([
			{
				id: 'cus_1',
				name: 'Kavita Iyer',
				email: 'kavita@example.test',
				phone: '+91 9831122334',
				addressCount: 2,
			},
			{ id: 'cus_3', name: '+91 9000000000', email: null, phone: '+91 9000000000', addressCount: 0 },
		]);
	});

	it('keeps the line’s options, stitching at the price charged, measurements, and whether the zone priced them', async () => {
		const stitched = view({
			options: [
				{ code: 'fall', group: 'Fall and pico', value: 'Yes', priceINR: 0, listedPriceINR: 0 },
				{ code: 'blouse', group: 'Blouse stitching', value: 'Padded', priceINR: 1_080, listedPriceINR: 1_200 },
			],
			measurements: [{ code: 'bust', label: 'Bust', value: '36 in' }],
			addOnsZonePriced: true,
		});
		const order = await harness(stitched).svc.create(input({ method: 'keepOpen' }), actor, rights);
		expect(order.lines[0]).toMatchObject({
			attributes: { 'Fall and pico': 'Yes', 'Blouse stitching': 'Padded' },
			addons: [
				{ code: 'blouse', label: 'Blouse stitching', value: 'Padded', priceINR: 1_080 },
				{ code: 'bust', label: 'Bust', value: '36 in' },
			],
			pricing: { addOnsZonePriced: true },
		});
	});

	it('places an order on account: zone snapshot, pieces kept, the account debited with its due date', async () => {
		const { svc, ledger, reserved, told } = harness();
		const order = await svc.create(
			input({ method: 'onAccount', creditOverrideReason: null }),
			actor,
			rights,
			new Date('2026-11-20T06:00:00Z'),
		);
		expect(order).toMatchObject({
			orderNumber: 'ST-2611-482190',
			status: 'placed',
			paymentStatus: 'on_account',
			placedWith: 'onAccount',
			zone: { zoneId: 'zone_w', version: 3 },
			totalINR: 40_200,
			buyer: { kind: 'business', email: 'accounts@nila.test', gstin: '19ABCDE1234F1Z5' },
		});
		expect(order.lines[0]).toMatchObject({
			held: true,
			pricing: { zoneRule: { ruleId: 'r1' }, regularUnitINR: 25_000, addOnsZonePriced: false },
			attributes: {},
			addons: [],
		});
		expect(order.addresses?.invoice).toMatchObject({ source: 'billing', needed: false });
		expect(reserved).toEqual([1]);
		// Placed at once on account: Order confirmed goes once it is saved, and the history says so.
		expect(told).toEqual(['ST-2611-482190:order_confirmed']);
		expect(order.history[0]).toMatchObject({
			kind: 'created',
			messages: [{ channel: 'email', template: 'order_confirmed', place: '1' }],
		});
		expect(ledger[0]).toMatchObject({
			kind: 'orderOnAccount',
			amountINR: 40_200,
			dueOn: '2026-12-20',
			documentNumber: 'ST-2611-482190',
		});
	});

	/** The system was down on Saturday 30 January 2027; the order taken then is keyed on Monday 1 February. */
	describe('an order keyed after the day it was taken', () => {
		const [TAKEN, KEYED] = ['2027-01-30', '2027-02-01'];
		const NOW = new Date(`${KEYED}T05:00:00Z`);
		const parts = () => ({
			check: vi.fn(async () => ({ date: TAKEN, keyedLate: 2, kind: null })),
			audit: { append: vi.fn(async () => undefined) },
		});
		const onAccount = { method: 'onAccount', creditOverrideReason: null } as const;
		const upi = (receivedOn: string): AdminOrderCreate['payment'] => ({
			method: 'manual',
			payment: {
				method: 'upi',
				amountINR: 40_200,
				reference: '402112345678',
				receivedOn,
				received: true,
				note: null,
				proofMediaId: null,
				collector: null,
				collectedBy: null,
			},
		});

		it('is dated that day, its number and its due date with it, while its history says when it was keyed', async () => {
			const dated = parts();
			const { svc, ledger, numbered, routed } = harness(view(), 200_000, 0, {}, null, dated);
			const order = await svc.create({ ...input(onAccount), orderedOn: TAKEN }, actor, rights, NOW);
			expect(order).toMatchObject({
				orderedOn: TAKEN,
				// The first moment of 30 January in India.
				createdAt: '2027-01-29T18:30:00.000Z',
				updatedAt: NOW.toISOString(),
				statusTimeline: [{ status: 'placed', at: NOW.toISOString() }],
				history: [{ kind: 'created', at: NOW.toISOString() }],
				currencyRecord: { pricedAt: NOW.toISOString() },
			});
			expect(numbered).toEqual([TAKEN]);
			// Composition tax is judged by the scheme of the day its invoice can first be made.
			expect(routed).toEqual([KEYED]);
			// 30 days from 30 January 2027: 28 February is the 29th.
			expect(ledger[0]).toMatchObject({ dueOn: '2027-03-01' });
			expect((await svc.quote({ ...input(onAccount), orderedOn: TAKEN }, rights, NOW)).credit?.dueOn).toBe(
				'2027-03-01',
			);
		});

		it('is judged by its day and the person alone, whichever place it goes from', async () => {
			const dated = parts();
			const person = { userId: 'adm_1', mayPost: true };
			const { svc } = harness(view(), 200_000, 0, {}, null, dated);
			for (const dates of [undefined, person])
				await svc.create(
					{ ...input(onAccount), orderedOn: TAKEN, idempotencyKey: `key-${dates ? 'a' : 'b'}` },
					{ ...actor, dates } as never,
					rights,
					NOW,
				);
			expect(dated.check.mock.calls).toEqual(
				[null, person].map((who) => ['order.orderedOn', TAKEN, { person: who, now: NOW, path: 'orderedOn' }]),
			);
		});

		it('is listed in the audit log with its day and how much later it was keyed', async () => {
			const dated = parts();
			const { svc } = harness(view(), 200_000, 0, {}, null, dated);
			const order = await svc.create({ ...input(onAccount), orderedOn: TAKEN }, actor, rights, NOW);
			expect(dated.audit.append.mock.calls).toEqual([
				[
					expect.objectContaining({
						actorUserId: 'adm_1',
						action: 'order.ordered_on',
						entityType: 'order',
						entityId: order.id,
						metadata: { orderNumber: 'ST-2611-482190', date: TAKEN, keyedLate: 2 },
					}),
					// The order's own transaction.
					{},
				],
			]);
		});

		it('goes into a month locked for every part of the books, and into no closed year', async () => {
			const locked = [...BookPart.options].map((part) =>
				PeriodLock.parse({ month: '2027-01', part, state: 'locked' }),
			);
			const rules = dateRulesOver({
				locks: locked,
				years: [{ year: '2025-26', closedAt: '2026-10-05T00:00:00.000Z' } as YearCloseRecord],
			});
			const dated = { ...parts(), check: rules.check.bind(rules) };
			const { svc, created } = harness(view(), 200_000, 0, {}, null, dated);
			const taken = (orderedOn: string) =>
				svc.create({ ...input(onAccount), orderedOn, idempotencyKey: `key-${orderedOn}` }, actor, rights, NOW);
			expect((await taken(TAKEN)).orderedOn).toBe(TAKEN);
			// The year of 31 March 2026 is closed: the first day after it is the first that can be given.
			expect(await refusedDay(taken('2026-03-31'))).toEqual({
				code: 'date_year_closed',
				path: 'orderedOn',
				field: 'order.orderedOn',
				sent: '2026-03-31',
				first: '2026-04-01',
				last: KEYED,
			});
			expect(created).toHaveLength(1);
		});

		it('takes money from its own day on; an order of today from today', async () => {
			const follows = async (orderedOn: string | undefined) => {
				const dated = parts();
				const { svc } = harness(view(), 200_000, 0, {}, null, dated);
				await svc.create({ ...input(upi(TAKEN)), ...(orderedOn ? { orderedOn } : {}) }, actor, rights, NOW);
				return (dated.check.mock.calls as unknown[][]).at(-1);
			};
			const asked = (on: string) => [
				'payment.receivedOn',
				TAKEN,
				{
					person: null,
					record: { follows: [{ event: 'order', on }] },
					now: NOW,
					path: 'payment.payment.receivedOn',
				},
			];
			expect(await follows(TAKEN)).toEqual(asked('2027-01-29T18:30:00.000Z'));
			expect(await follows(undefined)).toEqual(asked(NOW.toISOString()));
		});

		it('dated today is an order of now, with its time, nothing to check and nothing to list', async () => {
			const dated = parts();
			const { svc, numbered } = harness(view(), 200_000, 0, {}, null, dated);
			const order = await svc.create({ ...input(onAccount), orderedOn: KEYED }, actor, rights, NOW);
			expect(order.createdAt).toBe(NOW.toISOString());
			expect(order).not.toHaveProperty('orderedOn');
			expect(numbered).toEqual([KEYED]);
			expect(dated.check).not.toHaveBeenCalled();
			expect(dated.audit.append).not.toHaveBeenCalled();
		});

		it('keeps its day in a copy of the service that has no date rules', async () => {
			const { svc } = harness();
			const order = await svc.create({ ...input(onAccount), orderedOn: TAKEN }, actor, rights, NOW);
			expect(order.orderedOn).toBe(TAKEN);
		});
	});

	it('returns the first order for a repeated key (a double click)', async () => {
		const { svc, created, told } = harness();
		const first = await svc.create(input({ method: 'keepOpen' }), actor, rights);
		const again = await svc.create(input({ method: 'keepOpen' }), actor, rights);
		expect(again.id).toBe(first.id);
		expect(created).toHaveLength(1);
		expect(first).toMatchObject({ status: 'open' });
		// An order kept open tells the customer nothing yet.
		expect(told).toEqual([]);
	});

	it('offers "Keep the order open" only while open orders are on, to staff who may keep them', async () => {
		const allowed = await harness().svc.quote(input({ method: 'keepOpen' }), rights);
		expect(allowed.methodsOff.find((row) => row.method === 'keepOpen')).toBeUndefined();
		const noRight = harness();
		expect(
			(await noRight.svc.quote(input({ method: 'keepOpen' }), { ...rights, keepOpen: false })).methodsOff,
		).toContainEqual({ method: 'keepOpen', reason: 'noPermission' });
		await expect(
			noRight.svc.create(input({ method: 'keepOpen' }), actor, { ...rights, keepOpen: false }),
		).rejects.toMatchObject({ response: { issues: [{ code: 'method_off', params: { reason: 'noPermission' } }] } });
		const switchedOff = harness(view(), 200_000, 0, { openOrders: { enabled: false, remindAfterDays: null } });
		expect((await switchedOff.svc.quote(input({ method: 'keepOpen' }), rights)).methodsOff).toContainEqual({
			method: 'keepOpen',
			reason: 'switchedOff',
		});
		await expect(switchedOff.svc.create(input({ method: 'keepOpen' }), actor, rights)).rejects.toMatchObject({
			response: { issues: [{ code: 'method_off', params: { reason: 'switchedOff' } }] },
		});
		expect(noRight.created).toHaveLength(0);
	});

	it('refuses over the credit limit unless overridden with the permission and a reason (K9)', async () => {
		const over = harness(view(), 30_000, 0);
		await expect(
			over.svc.create(input({ method: 'onAccount', creditOverrideReason: null }), actor, rights),
		).rejects.toMatchObject({
			response: { issues: [{ code: 'method_off', params: { reason: 'overLimit' } }] },
		});
		const allowed = harness(view(), 30_000, 0);
		const order = await allowed.svc.create(
			input({ method: 'onAccount', creditOverrideReason: 'Owner agreed on the phone' }),
			actor,
			{ belowCost: false, creditOverride: true, keepOpen: true },
		);
		expect(order.status).toBe('placed');
	});

	it('records a payment typed at checkout and places the order when it covers the total', async () => {
		const { svc, payments } = harness();
		const order = await svc.create(
			input({
				method: 'manual',
				payment: {
					method: 'upi',
					amountINR: 40_200,
					reference: '402112345678',
					receivedOn: '2026-11-20',
					received: true,
					note: null,
					proofMediaId: null,
					collector: null,
					collectedBy: null,
				},
			}),
			actor,
			rights,
		);
		expect(order).toMatchObject({ status: 'placed', paymentStatus: 'paid' });
		expect(payments).toHaveLength(1);
	});

	it('refuses a line the zone does not price, and a below-cost zone price without the cost permission', async () => {
		const noPrice = harness(view({ problem: 'noZonePrice', zonePrice: { kind: 'noPrice', reason: 'noRule' } }));
		await expect(noPrice.svc.create(input({ method: 'keepOpen' }), actor, rights)).rejects.toMatchObject({
			response: { issues: [{ code: 'cart_problems', params: { skus: 'SAR-1' } }] },
		});
		const cheap = view();
		cheap.lines[0] = {
			...cheap.lines[0],
			zonePrice: { ...(cheap.lines[0]?.zonePrice as object), belowCost: true },
		} as never;
		await expect(harness(cheap).svc.create(input({ method: 'keepOpen' }), actor, rights)).rejects.toMatchObject({
			response: { issues: [{ code: 'zone_price_below_cost' }] },
		});
		await expect(
			harness(cheap).svc.create(input({ method: 'keepOpen' }), actor, { ...rights, belowCost: true }),
		).resolves.toMatchObject({ status: 'open' });
	});
});
