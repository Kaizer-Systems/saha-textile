import { describe, expect, it, vi } from 'vitest';

import type { DemoOrderPlan, DemoPayment, DemoStep } from '../src/sandbox/demo-orders-plan';
import { type DemoAnswer, DemoOrdersRun, DemoStepRefused, hsnForCategory } from '../src/sandbox/demo-orders-run';

type Handler = (body: unknown, path: string) => DemoAnswer | unknown;

/**
 * A scripted admin API for the run: each route answers what the real one would, as far as the run reads it. A test
 * changes a route by giving its own handler; an answer with `status` is sent as it is, anything else as 200.
 */
function scriptedAdmin(overrides: Record<string, Handler> = {}) {
	const calls: Array<{ method: string; path: string; body: unknown }> = [];
	let orders = 0;
	const order = (id: string) => ({
		order: {
			id,
			orderNumber: `ST-${id}`,
			revision: 3,
			totalINR: 5000,
			currency: 'INR',
			lines: [{ lineId: 'l1' }, { lineId: 'l2' }],
		},
		payments: [{ state: 'received' }],
		requests: [{ id: 'req_1' }],
	});
	const routes: Record<string, Handler> = {
		'GET /admin/company': () => ({ legalName: 'Demo shop', booksStartOn: null, updatedAt: null }),
		'PUT /admin/company': () => ({}),
		'GET /admin/opening-stock': () => [],
		'POST /admin/opening-stock/check': (body) => ({
			rows: (body as { rows: Array<{ sku: string }> }).rows.map((row) => ({
				sku: row.sku,
				result: row.sku.startsWith('REFUSED') ? 'unknown_sku' : 'ready',
			})),
		}),
		'POST /admin/opening-stock': () => ({ number: 'OS/25-26/000001', totalValueINR: 219450.5 }),
		'POST /admin/accounts/import': () => ({ id: 'imp_1' }),
		'GET /admin/company/registrations': () => [],
		'POST /admin/company/registrations': () => ({ id: 'gst_1' }),
		'GET /admin/company/features': () => ({
			rows: [
				{ key: 'locations', on: true },
				{ key: 'payroll', on: false },
			],
			updatedAt: null,
		}),
		'PUT /admin/company/features': () => ({}),
		'GET /admin/locations': () => [],
		'POST /admin/locations': () => ({ id: 'loc_1' }),
		'GET /admin/accounts/banks': () => ({ items: [] }),
		'POST /admin/accounts/banks': () => ({ id: 'bank_1', ledgerId: 'led_bank' }),
		'GET /admin/payment-methods': () => ({
			rows: [
				{ id: 'pm_upi', paysInto: [], version: 0 },
				{ id: 'pm_card', paysInto: [{}], version: 2 },
			],
		}),
		'POST /admin/payment-methods/pm_upi/bank': () => ({}),
		'GET /admin/payments/routing': () => ({
			settings: {
				revision: 0,
				paypalTakesNewPayments: false,
				paysInto: { ccavenue: [], razorpay: [], paypal: [] },
			},
		}),
		'POST /admin/payments/routing': () => ({}),
		'GET /admin/fx': () => ({ currencies: [{ code: 'GBP', enabled: true }] }),
		'POST /admin/fx/currencies/AED': () => ({}),
		'POST /admin/fx/currencies/SGD': () => ({}),
		'POST /admin/fx/currencies/CAD': () => ({}),
		'GET /admin/shipping/overview': () => ({ settings: null }),
		'POST /admin/shipping/rule-sets': (body) => ({ ruleSet: { id: `rs_${(body as { use: string }).use}` } }),
		'GET /admin/shipping/rule-sets/rs_domestic': () => ({ ruleSet: { name: 'D', use: 'domestic', revision: 0 } }),
		'GET /admin/shipping/rule-sets/rs_international': () => ({
			ruleSet: { name: 'I', use: 'international', revision: 0 },
		}),
		'POST /admin/shipping/rule-sets/rs_domestic': () => ({ ruleSet: { revision: 1 } }),
		'POST /admin/shipping/rule-sets/rs_international': () => ({ ruleSet: { revision: 1 } }),
		'POST /admin/shipping/rule-sets/rs_domestic/activate': () => ({ outcome: 'activated' }),
		'POST /admin/shipping/rule-sets/rs_international/activate': () => ({ outcome: 'activated' }),
		'POST /admin/shipping/settings': () => ({}),
		'GET /admin/catalog/categories': () => [
			{
				id: 'cat_silk',
				name: { en: 'Katan Banarasi' },
				productCount: 4,
				hsnCode: null,
				slug: 's',
				parentId: null,
				alsoUnder: [],
				updatedAt: '2025-04-01T04:00:00.000Z',
			},
			{ id: 'cat_done', name: { en: 'Cotton' }, productCount: 4, hsnCode: '5208' },
			{ id: 'cat_empty', name: { en: 'Empty' }, productCount: 0, hsnCode: null },
		],
		'POST /admin/catalog/categories/cat_silk': () => ({ id: 'cat_silk' }),
		'GET /admin/businesses?pageSize=100': () => ({ items: [{ id: 'biz_bose', legalName: 'Bose Handloom House' }] }),
		'POST /admin/businesses': (body) => ({ business: { id: `biz_${(body as { stateCode: string }).stateCode}` } }),
		'GET /admin/customers?pageSize=200&sort=createdAt': () => ({
			items: [
				{ id: 'cus_2', displayName: 'Rhea Gupta', phone: '+919000000070' },
				{ id: 'cus_1', phone: null },
			],
		}),
		'POST /admin/orders/cart': (body) => ({
			lines: (body as { lines: Array<{ productId: string }> }).lines.map((line) => ({
				productId: line.productId,
				problem: line.productId === 'prd_off' ? 'unavailable' : null,
			})),
		}),
		'POST /admin/orders/checkout/quote': () => ({ totals: { totalINR: 5100 } }),
		'POST /admin/orders': () => {
			orders += 1;
			return order(`ord_${orders}`);
		},
		'GET /admin/orders/:id': (_body, path) => order(path.split('/').pop() as string),
		'POST /admin/orders/:id/requests': () => ({}),
		'POST /admin/orders/:id/requests/req_1/check': () => ({}),
		'POST /admin/orders/:id/status': () => ({}),
		'PUT /admin/orders/:id/pack-ticks': () => ({}),
		'PUT /admin/orders/:id/invoice-address': () => ({}),
		'GET /admin/orders/:id/returns': () => ({
			returnable: [
				{ lineId: 'l0', returnable: false },
				{ lineId: 'l1', returnable: true },
			],
			returns: [{ id: 'ret_1', lines: [{ lineId: 'l1' }] }],
		}),
		'POST /admin/orders/:id/returns': () => ({}),
		'POST /admin/returns/ret_1/step': () => ({}),
		'POST /admin/returns/ret_1/check': () => ({}),
		'POST /admin/returns/ret_1/credit-note': () => ({ id: 'cn_1' }),
		'GET /admin/accounts/credit-notes/cn_1': () => ({ version: 4 }),
		'POST /admin/accounts/credit-notes/cn_1/issue': () => ({}),
		'GET /admin/accounts/credit-notes/cn_1/refund-split': () => ({ restINR: 5000 }),
		'POST /admin/accounts/credit-notes/cn_1/refund': () => ({}),
		'POST /admin/orders/:id/cancel-and-refund': () => ({}),
		'POST /admin/businesses/:id/receipts': () => ({}),
		...overrides,
	};
	const keyOf = (method: string, path: string) => {
		if (routes[`${method} ${path}`]) return `${method} ${path}`;
		const general = path
			.replace(/^\/admin\/orders\/ord_[^/]+/, '/admin/orders/:id')
			.replace(/^\/admin\/businesses\/biz_[^/]+\/receipts$/, '/admin/businesses/:id/receipts');
		return `${method} ${general}`;
	};
	const api = {
		calls,
		signIn: vi.fn(async () => undefined),
		call: vi.fn(async (method: string, path: string, body?: unknown): Promise<DemoAnswer> => {
			calls.push({ method, path, body });
			const handler = routes[keyOf(method, path)];
			if (!handler) return { status: 404, json: { error: `${method} ${path}` } };
			const answer = handler(body, path);
			return answer && typeof answer === 'object' && 'status' in answer && 'json' in answer
				? (answer as DemoAnswer)
				: { status: 200, json: answer };
		}),
	};
	return api;
}

const cards = (items: unknown[]) => ({ 'GET /admin/orders/cards?pageSize=60&page=1&currency=INR': () => ({ items }) });
const card = (productId: string, stock = 5, extra: object = {}) => ({
	productId,
	hasVariants: false,
	soldBy: 'piece',
	stock,
	...extra,
});

const at = (day: number, hour = 10) => new Date(Date.UTC(2025, 9, day, hour)).toISOString();

function plan(n: number, payment: DemoPayment, steps: DemoStep[], extra: Partial<DemoOrderPlan> = {}): DemoOrderPlan {
	return {
		n,
		market: payment === 'paypal' ? 'abroad' : 'india',
		countryCode: payment === 'paypal' ? 'US' : 'IN',
		currency: payment === 'paypal' ? 'USD' : 'INR',
		place: {
			city: 'Kolkata',
			state: 'West Bengal',
			subdivisionCode: 'WB',
			postalCode: '700029',
			street: 'Lake Road',
		},
		house: 12,
		indianInvoice: null,
		invoiceAtCheckout: false,
		buyer: 0.1,
		business: null,
		lines: [{ pick: 0, quantity: 1 }],
		payment,
		outcome: 'delivered',
		steps: steps.map((step, index) => ({ step, at: at(1 + n, 10 + index) })),
		...extra,
	};
}

describe('the demo orders run: setting the shop up', () => {
	it('adds only what is missing, through the Settings routes, at the start of the books', async () => {
		const api = scriptedAdmin();
		const clock = { set: vi.fn() };
		const said: string[] = [];
		await new DemoOrdersRun(api, clock, 7, (line) => said.push(line)).setUp();
		expect(clock.set).toHaveBeenCalledWith('2025-04-01T04:30:00.000Z');
		const posted = api.calls.filter((call) => call.method !== 'GET').map((call) => `${call.method} ${call.path}`);
		expect(posted).toEqual([
			'PUT /admin/company',
			'POST /admin/company/registrations',
			'PUT /admin/company/features',
			'POST /admin/locations',
			'POST /admin/accounts/banks',
			'POST /admin/payment-methods/pm_upi/bank',
			'POST /admin/payments/routing',
			'POST /admin/fx/currencies/AED',
			'POST /admin/fx/currencies/SGD',
			'POST /admin/fx/currencies/CAD',
			'POST /admin/shipping/rule-sets',
			'POST /admin/shipping/rule-sets/rs_domestic',
			'POST /admin/shipping/rule-sets/rs_domestic/activate',
			'POST /admin/shipping/rule-sets',
			'POST /admin/shipping/rule-sets/rs_international',
			'POST /admin/shipping/rule-sets/rs_international/activate',
			'POST /admin/shipping/settings',
			'POST /admin/catalog/categories/cat_silk',
			'POST /admin/businesses',
			'POST /admin/businesses',
		]);
		const features = api.calls.find((call) => call.path === '/admin/company/features' && call.method === 'PUT');
		expect(features?.body).toEqual({
			on: { locations: true, payroll: false },
			expectedUpdatedAt: null,
		});
		expect(
			api.calls.find((call) => call.path === '/admin/locations' && call.method === 'POST')?.body,
		).toMatchObject({
			gstRegistrationId: 'gst_1',
		});
		expect(api.calls.find((call) => call.path === '/admin/catalog/categories/cat_silk')?.body).toMatchObject({
			hsnCode: '5007',
			updateProductsHsn: true,
			expectedUpdatedAt: '2025-04-01T04:00:00.000Z',
		});
		expect(said).toEqual(['The demo shop is set up.']);
	});

	it('changes nothing when the shop is already set up', async () => {
		const api = scriptedAdmin({
			'GET /admin/company': () => ({ booksStartOn: '2025-04-01', updatedAt: '2025-04-01T04:00:00.000Z' }),
			'GET /admin/opening-stock': () => [{ number: 'OS/24-25/000001', postedAt: '2025-04-01T04:30:00.000Z' }],
			'GET /admin/company/registrations': () => [{ id: 'gst_1' }],
			'GET /admin/company/features': () => ({
				rows: ['locations', 'exports', 'business_accounts', 'paypal', 'tax_invoices'].map((key) => ({
					key,
					on: true,
				})),
				updatedAt: null,
			}),
			'GET /admin/locations': () => ({ items: [{ id: 'loc_1' }] }),
			'GET /admin/accounts/banks': () => [{ id: 'bank_1', ledgerId: 'led_bank' }],
			'GET /admin/payment-methods': () => ({ rows: [{ id: 'pm_card', paysInto: [{}], version: 1 }] }),
			'GET /admin/payments/routing': () => ({
				settings: { revision: 1, paypalTakesNewPayments: true, paysInto: { paypal: [{}] } },
			}),
			'GET /admin/fx': () => ({
				currencies: ['GBP', 'AED', 'SGD', 'CAD'].map((code) => ({ code, enabled: true })),
			}),
			'GET /admin/shipping/overview': () => ({
				settings: { abroadPolicy: 'exportOffIndianInvoice', revision: 2 },
			}),
			'GET /admin/catalog/categories': () => ({ items: [] }),
			'GET /admin/businesses?pageSize=100': () => ({
				items: ['Bose Handloom House', 'Mehta Saree Emporium', 'Iyer Silks'].map((legalName, index) => ({
					id: `biz_${index}`,
					legalName,
				})),
			}),
		});
		await new DemoOrdersRun(api, { set: vi.fn() }).setUp();
		expect(api.calls.filter((call) => call.method !== 'GET')).toEqual([]);
	});

	it('saves the shipping settings over the revision it read, and a business without an id as given', async () => {
		const api = scriptedAdmin({
			'GET /admin/shipping/overview': () => ({ settings: { abroadPolicy: 'indiaOnly', revision: 5 } }),
			'GET /admin/payments/routing': () => ({
				settings: { revision: 1, paypalTakesNewPayments: true, paysInto: {} },
			}),
			'POST /admin/businesses': () => ({}),
		});
		await new DemoOrdersRun(api, { set: vi.fn() }).setUp();
		expect(api.calls.find((call) => call.path === '/admin/shipping/settings')?.body).toMatchObject({ revision: 5 });
		expect(api.calls.some((call) => call.path === '/admin/payments/routing' && call.method === 'POST')).toBe(true);
	});

	it('starts the books on 1 April 2025, then loads the typed stock for the day before, refused rows given back', async () => {
		const api = scriptedAdmin();
		const typed = Array.from({ length: 401 }, (_, index) => ({
			sku: index === 3 ? 'REFUSED-3' : index === 400 ? 'REFUSED-400' : `SKU-${index}`,
			quantity: 2,
			sellingINR: 1000,
		}));
		const typedStock = { take: vi.fn(async () => typed), giveBack: vi.fn(async () => undefined) };
		const said: string[] = [];
		await new DemoOrdersRun(api, { set: vi.fn() }, 7, (line) => said.push(line), typedStock).setUp();
		const posts = api.calls.filter((call) => call.method === 'POST' && call.path === '/admin/opening-stock');
		expect(posts).toHaveLength(1);
		// The load needs the start, so the company is saved before the first check.
		const paths = api.calls.map((call) => `${call.method} ${call.path}`);
		expect(paths.indexOf('PUT /admin/company')).toBeLessThan(paths.indexOf('POST /admin/opening-stock/check'));
		expect(api.calls.find((call) => call.method === 'PUT' && call.path === '/admin/company')?.body).toMatchObject({
			profile: { legalName: 'Demo shop', kind: 'private_limited', booksStartOn: '2025-04-01' },
			expectedUpdatedAt: null,
		});
		const body = posts[0]?.body as { rows: Array<Record<string, unknown>>; requestKey: string };
		expect(body.requestKey).toBe('sandbox-demo-opening-2025-04-01-0');
		expect(body.rows).toHaveLength(399);
		expect(body.rows[0]).toEqual({
			row: 2,
			sku: 'SKU-0',
			quantity: 2,
			unitCostINR: 550,
			receivedOn: null,
			note: 'Demo opening stock',
		});
		expect(typedStock.giveBack.mock.calls).toEqual([[['REFUSED-3']], [['REFUSED-400']]]);
		expect(said[0]).toBe('Opening stock for books from 2025-04-01: 399 SKUs (2 refused).');
		expect(api.calls.find((call) => call.path === '/admin/accounts/import')?.body).toEqual({
			source: 'template_csv',
			start: 'date',
			startOn: '2025-04-01',
			fileName: 'demo-opening-stock.csv',
			text: 'Ledger,Group,Debit,Credit\nStock in hand,Stock-in-Hand,219450.50,\nCapital,Capital Account,,219450.50\n',
			locationId: 'loc_1',
			choices: [],
		});
		expect(said[1]).toBe(
			'Opening balances as at the day before 2025-04-01: stock in hand ₹219450.50 against capital.',
		);

		const none = scriptedAdmin();
		const nothing = { take: vi.fn(async () => []), giveBack: vi.fn() };
		const quiet: string[] = [];
		await new DemoOrdersRun(none, { set: vi.fn() }, 7, (line) => quiet.push(line), nothing).setUp();
		expect(quiet).toEqual(['The demo shop is set up.']);
		expect(none.calls.some((call) => call.path === '/admin/accounts/import')).toBe(false);
	});

	it('stops when opening stock was loaded after the books begin, so nothing is sold before its stock', async () => {
		const api = scriptedAdmin({
			'GET /admin/opening-stock': () => [{ number: 'OS/26-27/000001', postedAt: '2026-12-03T08:00:00.000Z' }],
		});
		await expect(new DemoOrdersRun(api, { set: vi.fn() }).setUp()).rejects.toThrow(
			'Opening stock OS/26-27/000001 was posted on 2026-12-03, after the books begin',
		);
	});

	it('names an HSN code by what a category holds', () => {
		expect(hsnForCategory('Katan Banarasi')).toBe('5007');
		expect(hsnForCategory('Tant cotton')).toBe('5208');
		expect(hsnForCategory('Georgette')).toBe('5407');
	});
});

describe('the demo orders run: products and buyers', () => {
	it('reads every page of products, leaving out sets, bundles, metres, empty shelves and what cannot be ordered', async () => {
		const first = Array.from({ length: 60 }, (_, index) => card(`prd_${index}`));
		const api = scriptedAdmin({
			'GET /admin/orders/cards?pageSize=60&page=1&currency=INR': () => ({ items: first }),
			'GET /admin/orders/cards?pageSize=60&page=2&currency=INR': () => ({
				items: [
					card('prd_off'),
					card('prd_set', 5, { hasVariants: true }),
					card('prd_metre', 5, { soldBy: 'metre' }),
					card('prd_bundle', 5, { isBundle: true }),
					card('prd_none', 0),
					card('prd_unknown', 5, { stock: null }),
				],
			}),
		});
		const run = new DemoOrdersRun(api, { set: vi.fn() });
		await run.load();
		const priced = api.calls.filter((call) => call.path === '/admin/orders/cart');
		expect(priced).toHaveLength(2);
		const asked = (priced[1]?.body as { lines: Array<{ productId: string }> }).lines;
		expect(asked).toHaveLength(21);
		expect(asked.at(-1)).toEqual({ productId: 'prd_off', quantity: 1, variationId: null, addons: [] });
		// What the cart refused is never picked: the last pick lands on the last product it kept.
		const result = await run.run([plan(1, 'upi', ['create'], { lines: [{ pick: 0.9999, quantity: 1 }] })]);
		expect(result.placed).toBe(1);
		expect(api.calls.find((call) => call.path === '/admin/orders' && call.method === 'POST')?.body).toMatchObject({
			cart: { lines: [{ productId: 'prd_59' }] },
		});
	});

	it('stops at once when the demo data has no customers or no products', async () => {
		const api = scriptedAdmin({ ...cards([]) });
		await expect(new DemoOrdersRun(api, { set: vi.fn() }).load()).rejects.toThrow(
			'The demo data has no customers or no products',
		);
		const none = scriptedAdmin({
			...cards([card('prd_1')]),
			'GET /admin/customers?pageSize=200&sort=createdAt': () => ({ items: [] }),
		});
		await expect(new DemoOrdersRun(none, { set: vi.fn() }).load()).rejects.toThrow('no customers');
	});
});

describe('the demo orders run: each order, step by step', () => {
	async function ready(overrides: Record<string, Handler> = {}, products = [card('prd_1', 9), card('prd_2', 1)]) {
		const api = scriptedAdmin({ ...cards(products), ...overrides });
		const clock = { set: vi.fn() };
		const said: string[] = [];
		const run = new DemoOrdersRun(api, clock, 7, (line) => said.push(line));
		await run.setUp();
		await run.load();
		api.calls.length = 0;
		return { api, clock, run, said };
	}

	it('places a UPI order to the door and takes it back, each step at its moment through the admin routes', async () => {
		const { api, clock, run } = await ready();
		const result = await run.run([
			plan(
				1,
				'upi',
				['create', 'process', 'pack', 'ship', 'deliver', 'returnAsked', 'returnReceived', 'returnRefunded'],
				{
					outcome: 'returned',
					lines: [
						{ pick: 0, quantity: 1 },
						{ pick: 0.9, quantity: 1 },
					],
				},
			),
		]);
		expect(result).toEqual({ placed: 1, outcomes: { returned: 1 }, failures: [] });
		expect(clock.set).toHaveBeenCalledWith(at(2, 10));
		const create = api.calls.find((call) => call.path === '/admin/orders' && call.method === 'POST')
			?.body as Record<string, unknown>;
		expect(create).toMatchObject({
			cart: {
				buyer: { kind: 'person', customerId: 'cus_1' },
				currency: 'INR',
				lines: [
					{ productId: 'prd_1', quantity: 1 },
					{ productId: 'prd_2', quantity: 1 },
				],
			},
			delivery: {
				kind: 'new',
				address: {
					fullName: 'Demo Customer',
					line1: '12 Lake Road',
					postalCode: '700029',
					mobile: { countryCallingCode: '91', number: '9000000000' },
				},
			},
			indianInvoiceAddress: null,
			idempotencyKey: 'sandbox-demo-7-1',
			payment: { method: 'manual', payment: { method: 'upi', amountINR: 5100, receivedOn: '2025-10-02' } },
		});
		const steps = api.calls
			.filter((call) => call.method !== 'GET')
			.map((call) => `${call.method} ${call.path.replace('ord_1', ':id')}`);
		expect(steps).toEqual([
			'POST /admin/orders/checkout/quote',
			'POST /admin/orders',
			'POST /admin/orders/:id/status',
			'PUT /admin/orders/:id/pack-ticks',
			'PUT /admin/orders/:id/pack-ticks',
			'POST /admin/orders/:id/status',
			'POST /admin/orders/:id/status',
			'POST /admin/orders/:id/status',
			'POST /admin/orders/:id/returns',
			'POST /admin/returns/ret_1/step',
			'POST /admin/returns/ret_1/check',
			'POST /admin/returns/ret_1/credit-note',
			'POST /admin/accounts/credit-notes/cn_1/issue',
			'POST /admin/accounts/credit-notes/cn_1/refund',
		]);
		const statuses = api.calls.filter((call) => call.path.endsWith('/status')).map((call) => call.body);
		expect(statuses[2]).toMatchObject({
			to: 'shipped',
			shipped: { courierName: 'Blue Dart', shippedOn: '2025-10-02' },
		});
		expect(statuses[3]).toMatchObject({ to: 'delivered', delivered: { deliveredOn: '2025-10-02' } });
		expect(api.calls.at(-1)?.body).toMatchObject({ how: 'by_hand', method: 'upi', ledgerId: 'led_bank' });
	});

	it('pays a foreign order by PayPal request, adds its Indian invoice address before packing, and refunds to the wallet', async () => {
		const { api, run } = await ready({
			'GET /admin/accounts/credit-notes/cn_1/refund-split': () => ({ restINR: 0 }),
		});
		const place = {
			city: 'Kolkata',
			state: 'West Bengal',
			subdivisionCode: 'WB',
			postalCode: '700016',
			street: 'Park Street',
		};
		await run.run([
			plan(
				1,
				'paypal',
				[
					'create',
					'requestPayment',
					'checkPayment',
					'process',
					'pack',
					'ship',
					'deliver',
					'returnAsked',
					'returnReceived',
					'returnRefunded',
				],
				{
					indianInvoice: place,
				},
			),
			plan(2, 'paypal', ['create', 'process'], { indianInvoice: place, invoiceAtCheckout: true }),
		]);
		const create = api.calls
			.filter((call) => call.path === '/admin/orders' && call.method === 'POST')
			.map((call) => call.body as Record<string, unknown>);
		expect(create[0]).toMatchObject({
			payment: { method: 'paymentLink', validDays: 7 },
			indianInvoiceAddress: null,
			cart: { currency: 'USD' },
		});
		expect(create[1]).toMatchObject({ indianInvoiceAddress: { countryCode: 'IN', postalCode: '700016' } });
		expect(api.calls.find((call) => call.path.endsWith('/requests'))?.body).toEqual({
			amountINR: 5000,
			validDays: 7,
			revision: 3,
		});
		expect(api.calls.some((call) => call.path.endsWith('/requests/req_1/check'))).toBe(true);
		expect(api.calls.find((call) => call.path.endsWith('/invoice-address'))?.body).toMatchObject({
			address: { countryCode: 'IN', postalCode: '700016' },
			revision: 3,
		});
		expect(
			api.calls.find((call) => call.path.endsWith('/status') && (call.body as { to: string }).to === 'shipped')
				?.body,
		).toMatchObject({
			shipped: { courierName: 'FedEx' },
		});
		expect(api.calls.find((call) => call.path.endsWith('/refund'))?.body).toEqual({ how: 'wallet' });
	});

	it('pays by card and by bank transfer, sells to a business on account and settles it with a receipt', async () => {
		const { api, run } = await ready();
		await run.run([
			plan(1, 'card', ['create']),
			plan(2, 'bankTransfer', ['create', 'cancel']),
			plan(3, 'onAccount', ['create', 'settleOnAccount'], { business: 1 }),
		]);
		const bodies = api.calls
			.filter((call) => call.path === '/admin/orders' && call.method === 'POST')
			.map((call) => call.body as Record<string, unknown>);
		expect(bodies[0]).toMatchObject({
			payment: { method: 'manual', payment: { method: 'card', methodId: 'pm_card' } },
		});
		expect(bodies[1]).toMatchObject({ payment: { method: 'manual', payment: { method: 'bankTransfer' } } });
		expect(bodies[2]).toMatchObject({
			payment: { method: 'onAccount' },
			cart: { buyer: { kind: 'business', businessId: 'biz_24' } },
		});
		expect(api.calls.find((call) => call.path.endsWith('/cancel-and-refund'))?.body).toMatchObject({
			cancel: { reason: 'customerAsked' },
			revision: 3,
			refund: { how: 'bank_transfer', ledgerId: 'led_bank' },
		});
		const receipt = api.calls.find((call) => call.path.endsWith('/receipts'));
		expect(receipt?.path).toBe('/admin/businesses/biz_24/receipts');
		expect(receipt?.body).toMatchObject({
			method: 'bankTransfer',
			amountINR: 5000,
			allocations: [{ orderId: 'ord_3', amountINR: 5000 }],
		});
	});

	it('cancels an unpaid order with its reason, a PayPal one as payment not received', async () => {
		const unpaid = (_body: unknown, path: string) => ({
			order: {
				id: path.split('/').pop(),
				orderNumber: 'ST-1',
				revision: 1,
				totalINR: 10,
				currency: 'INR',
				lines: [],
			},
			payments: [{ state: 'pending' }],
			requests: [],
		});
		const { api, run } = await ready({ 'GET /admin/orders/:id': unpaid });
		await run.run([
			plan(1, 'paypal', ['create', 'cancel']),
			plan(3, 'onAccount', ['create', 'cancel'], { business: 2 }),
		]);
		const cancels = api.calls.filter((call) => call.path.endsWith('/status')).map((call) => call.body);
		expect(cancels).toEqual([
			{ to: 'cancelled', revision: 1, cancel: { reason: 'paymentNotReceived' } },
			{ to: 'cancelled', revision: 1, cancel: { reason: 'customerAsked' } },
		]);
	});

	it('writes a refused step down, stops that order there, and carries on with the others', async () => {
		const { api, run, said } = await ready({
			'POST /admin/orders/:id/status': () => ({ status: 409, json: { error: 'packFirst' } }),
			'GET /admin/orders/:id/returns': () => ({ returnable: [{ lineId: 'l1', returnable: false }], returns: [] }),
		});
		api.call.mockImplementationOnce(async () => ({ status: 401, json: null }));
		const result = await run.run([
			plan(1, 'upi', ['create', 'process', 'pack']),
			plan(2, 'upi', ['create', 'returnAsked']),
			plan(3, 'upi', ['create'], { lines: [{ pick: 0, quantity: 50 }] }),
		]);
		expect(result.placed).toBe(0);
		expect(result.failures).toEqual([
			{
				n: 1,
				step: 'process',
				status: 409,
				message: expect.stringContaining('POST /admin/orders/ord_1/status: 409'),
			},
			{ n: 2, step: 'returnAsked', status: 0, message: 'Nothing on this order can come back.' },
			{ n: 3, step: 'create', status: 0, message: 'No product left in stock for this order.' },
		]);
		expect(api.signIn).toHaveBeenCalled();
		expect(new DemoStepRefused(400, { a: 1 }, 'POST /x').name).toBe('DemoStepRefused');
		expect(said).toEqual(['The demo shop is set up.']);
	});

	it('runs steps at the same moment in order number, then in their own order, and refunds a card by bank transfer', async () => {
		const { api, run } = await ready({ 'GET /admin/locations': () => null });
		const same = '2025-10-05T05:00:00.000Z';
		const card = plan(2, 'card', [
			'create',
			'process',
			'pack',
			'ship',
			'deliver',
			'returnAsked',
			'returnReceived',
			'returnRefunded',
		]);
		card.steps = card.steps.map((step) => ({ ...step, at: same }));
		const upi = plan(1, 'upi', ['create']);
		upi.steps = [{ step: 'create', at: same }];
		await run.run([card, upi]);
		const created = api.calls.filter((call) => call.path === '/admin/orders' && call.method === 'POST');
		expect((created[0]?.body as { idempotencyKey: string }).idempotencyKey).toBe('sandbox-demo-7-1');
		expect((created[1]?.body as { idempotencyKey: string }).idempotencyKey).toBe('sandbox-demo-7-2');
		expect(api.calls.at(-1)?.body).toMatchObject({ how: 'by_hand', method: 'bank_transfer' });
	});

	it('signs in again once when the CSRF token is refused, and gives up on any other 403', async () => {
		const { api, run } = await ready();
		api.call.mockImplementationOnce(async () => ({
			status: 403,
			json: { error: { code: 'forbidden', reason: 'csrf_rejected' } },
		}));
		const signIns = api.signIn.mock.calls.length;
		expect((await run.run([plan(1, 'upi', ['create'])])).placed).toBe(1);
		expect(api.signIn.mock.calls.length).toBe(signIns + 2);
		api.call.mockImplementationOnce(async () => ({ status: 403, json: { error: { code: 'forbidden' } } }));
		const refused = await run.run([plan(2, 'upi', ['create'])]);
		expect(refused.failures.at(-1)).toMatchObject({ n: 2, step: 'create', status: 403 });
	});

	it('asks once more after a server error, and gives up after a second one', async () => {
		const { api, run } = await ready();
		api.call.mockImplementationOnce(async () => ({ status: 503, json: null }));
		expect((await run.run([plan(1, 'upi', ['create'])])).placed).toBe(1);
		api.call.mockImplementationOnce(async () => ({ status: 500, json: null }));
		api.call.mockImplementationOnce(async () => ({ status: 500, json: 'again' }));
		const second = await run.run([plan(2, 'upi', ['create'])]);
		expect(second.failures.at(-1)).toMatchObject({ n: 2, step: 'create', status: 500 });
	});

	it('says how far it has got every 250 steps', async () => {
		const { run, said } = await ready({}, [card('prd_1', 999)]);
		const many = Array.from({ length: 250 }, (_, index) => plan(index + 1, 'upi', ['create']));
		await run.run(many);
		expect(said.at(-1)).toBe('250 of 250 steps done.');
	});
});
