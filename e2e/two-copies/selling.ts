import { expect, request, type APIRequestContext } from '@playwright/test';

import {
	AdminApi,
	ensureSahaTextileShipping,
	ensureShopDetails,
	gstinFor,
	indianToday,
	type Json,
} from '../business-setup';
import { withDatabase } from '../database';
import { formKey } from '../form-key';
import { signInCodeStored } from '../support';
import { COPIES, type CopyApi } from './copies';

/**
 * Selling in the races between two API copies (NCOPY-DESIGN §3.4): the shop's setup, shoppers signed in through the API
 * itself, admin orders, and payments taken by the gateway simulator (packages/gateway-simulator), the test-only stand-in
 * for CCAvenue and PayPal named by `E2E_GATEWAY_SIMULATOR_URL`. The races send a gateway's answer to one copy and its
 * twin to the other, so they post to each copy themselves instead of through the simulator, which knows only the front.
 */

export const SIMULATOR = process.env['E2E_GATEWAY_SIMULATOR_URL'] ?? '';
export const NEEDS_SIMULATOR =
	'needs the API copies on the gateway simulator’s settings and E2E_GATEWAY_SIMULATOR_URL (pnpm e2e:stack -- --two-copies runs the races so)';

/** This run's tag, so names and keys never meet an earlier run's. */
export const run = Date.now().toString(36);
/** Names take English letters only, so the run's tag is spelt in letters (3 → d). */
export const word = (text: string) => text.replace(/\d/g, (digit) => 'abcdefghij'[Number(digit)] ?? 'x');
export const key = (label: string) => `race-${label}-${run}-${Math.random().toString(36).slice(2, 10)}`;

export { gstinFor, indianToday };

const listOf = (rows: Json[] | { items: Json[] }): Json[] => (Array.isArray(rows) ? rows : rows.items);

/**
 * The shop able to sell and take money, each step checked first so any spec may run it: Shop details with a West Bengal
 * GSTIN and a warehouse that ships online, Saha Textile's shipping, the books, a bank the gateways pay into, and CCAvenue
 * (₹) and PayPal (other currencies) taking payments into it. A gateway goes on only with its keys, which the copies hold
 * on the simulator's settings: before that round the shop sells without one.
 */
export async function ensureSelling(api: AdminApi): Promise<void> {
	await ensureShopDetails(api);
	await ensureSahaTextileShipping(api, run);
	const chart = await api.ok<{ groups: unknown[] }>('GET', '/admin/accounts/chart');
	if (!chart.groups.length) {
		const books = await api.try('POST', '/admin/accounts/templates/set-up-books');
		expect([200, 409], JSON.stringify(books.body)).toContain(books.status);
	}
	const banks = listOf(await api.ok<Json[] | { items: Json[] }>('GET', '/admin/accounts/banks'));
	const bank: Json =
		banks.find((row) => row['shortName'] === 'Gateway bank e2e') ??
		(await api.ok<Json>('POST', '/admin/accounts/banks', {
			kind: 'current',
			ifsc: 'HDFC0001234',
			bankName: 'HDFC Bank',
			holder: 'K.R. Marketing',
			number: '50200012345678',
			shortName: 'Gateway bank e2e',
		}));
	if (!SIMULATOR) return;
	const routing = await api.ok<{ settings: Json & { paysInto: Record<string, unknown[]> } }>(
		'GET',
		'/admin/payments/routing',
	);
	const { updatedAt: _at, updatedBy: _by, ...settings } = routing.settings;
	const into = [{ bankAccountId: bank.id, from: indianToday() }];
	if (
		settings['activeInrGateway'] !== 'ccavenue' ||
		!settings.paysInto['ccavenue']?.length ||
		!settings.paysInto['paypal']?.length ||
		!settings['paypalTakesNewPayments']
	)
		await api.ok('POST', '/admin/payments/routing', {
			...settings,
			activeInrGateway: 'ccavenue',
			// Its switch reads as off until PayPal has a bank, so it is turned on with the bank.
			paypalTakesNewPayments: true,
			paysInto: {
				...settings.paysInto,
				ccavenue: settings.paysInto['ccavenue']?.length ? settings.paysInto['ccavenue'] : into,
				paypal: settings.paysInto['paypal']?.length ? settings.paysInto['paypal'] : into,
			},
		});
}

/* ------------------------------------------------------------------ the gateway simulator */

/** A control call to the simulator; its JSON answer. */
export async function simulator<T = Json>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
	const answer = await fetch(`${SIMULATOR}${path}`, {
		method,
		headers: body === undefined ? {} : { 'content-type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	expect(answer.status, `${method} ${path}`).toBeLessThan(300);
	return (await answer.json()) as T;
}

export interface SimulatorState {
	refunds: Array<{ gateway: string; reference: string; paymentReference: string; amountMinor: number }>;
	paypal: Record<string, { id: string; requestId: string | null; captureId: string | null; status: string }>;
	ccavenue: Record<string, { orderId: string; tracking: string; apiStatus: string }>;
	transmissions: Record<string, string>;
	/** Messages the stand-in Gmail was handed, one row each time. */
	mail: Array<{ id: string; mailbox: string; messageId: string }>;
	log: Array<{ gateway: string; operation: string; detail: string }>;
}

export const simulatorState = () => simulator<SimulatorState>('GET', '/simulator/state');

/** Our attempt id for a shop order's n-th payment: the order number without its dashes, then `-n`. */
export const attemptIdOf = (orderNumber: string, n = 1) => `${orderNumber.replace(/-/g, '')}-${n}`;

export interface Handoff {
	kind: string;
	url: string;
	fields?: Record<string, string>;
}

/**
 * Pays a CCAvenue handoff at the simulator, planned to succeed, as the shopper's browser would post it; CCAvenue's
 * answer (`encResp` and the order number) that its return and its server notice both carry.
 */
export async function payAtCcavenue(handoff: Handoff, attemptId: string): Promise<Record<string, string>> {
	expect(handoff.kind).toBe('form-post');
	await simulator('POST', '/simulator/plans', { gateway: 'ccavenue', outcome: 'success', match: attemptId });
	const browser = await request.newContext();
	try {
		const page = await browser.post(`${SIMULATOR}${new URL(handoff.url).pathname}`, { form: handoff.fields ?? {} });
		const html = await page.text();
		const encResp = /name="encResp" value="([0-9a-f]+)"/.exec(html)?.[1];
		const orderNo = /name="orderNo" value="([^"]+)"/.exec(html)?.[1];
		expect(encResp && orderNo, `CCAvenue's answer page: ${html.slice(0, 300)}`).toBeTruthy();
		return { encResp: encResp as string, orderNo: orderNo as string };
	} finally {
		await browser.dispose();
	}
}

/** The PayPal order id a PayPal handoff names (`…/checkoutnow?token=<id>`). */
export function paypalOrderOf(handoff: Handoff): string {
	expect(handoff.kind).toBe('redirect');
	const token = new URL(handoff.url).searchParams.get('token');
	expect(token).toBeTruthy();
	return token as string;
}

/** The buyer approves a PayPal order at the simulator (nothing is captured yet). */
export async function approveAtPaypal(orderId: string): Promise<void> {
	const browser = await request.newContext();
	try {
		const answer = await browser.post(`${SIMULATOR}/simulator/paypal/approve/${encodeURIComponent(orderId)}`, {
			form: { outcome: 'approve' },
			maxRedirects: 0,
		});
		expect(answer.status()).toBe(303);
	} finally {
		await browser.dispose();
	}
}

/**
 * A webhook as PayPal sends it, ready to post to a chosen copy. The simulator vouches only for transmissions it signed,
 * so one is signed through it first: `CHECKOUT.ORDER.APPROVED` for this order before the buyer approves, which the copy
 * that gets it answers by asking PayPal and finding the order still waiting for the buyer. The same signature then
 * goes with the real event.
 */
export async function paypalWebhookFor(
	orderId: string,
	attemptId: string,
): Promise<{ body: string; headers: Record<string, string> }> {
	const before = new Set(Object.keys((await simulatorState()).transmissions));
	await simulator('POST', '/simulator/paypal/webhooks', { eventType: 'CHECKOUT.ORDER.APPROVED', orderId });
	const transmissions = (await simulatorState()).transmissions;
	const transmission = Object.keys(transmissions).find((id) => !before.has(id));
	expect(transmission, 'the simulator signed a webhook').toBeTruthy();
	const at = new Date().toISOString();
	return {
		body: JSON.stringify({
			id: `WH-RACE${run.toUpperCase()}`.slice(0, 20),
			event_version: '1.0',
			create_time: at,
			resource_type: 'checkout-order',
			event_type: 'CHECKOUT.ORDER.APPROVED',
			summary: 'An order has been approved by buyer',
			resource: {
				id: orderId,
				status: 'APPROVED',
				intent: 'CAPTURE',
				purchase_units: [{ custom_id: attemptId }],
			},
		}),
		headers: {
			'content-type': 'application/json',
			'paypal-auth-algo': 'SHA256withRSA',
			'paypal-cert-url': `${SIMULATOR}/simulator/paypal/cert.pem`,
			'paypal-transmission-id': transmission as string,
			'paypal-transmission-sig': transmissions[transmission as string] as string,
			'paypal-transmission-time': at,
		},
	};
}

/* ------------------------------------------------------------------ shoppers */

export interface Placed {
	orderId: string;
	orderNumber: string;
	handoff: Handoff;
}

/** A delivery address in Kolkata for a shopper's checkout. */
export const kolkataDelivery = (fullName: string) => ({
	kind: 'new',
	saveAs: null,
	address: {
		fullName,
		line1: '3 Southern Avenue',
		city: 'Kolkata',
		state: 'West Bengal',
		subdivisionCode: 'WB',
		postalCode: '700029',
		countryCode: 'IN',
		mobile: { countryCallingCode: '91', number: '9830012345' },
	},
});

/**
 * A seeded shopper signed in with the one-time code (the stack's fixed 123456), through the first copy; the session
 * opens every copy (sessions live in MongoDB, and its cookies are host cookies of `localhost`).
 */
export class Shopper {
	private constructor(
		readonly email: string,
		private readonly context: APIRequestContext,
		private readonly token: string,
	) {}

	static async signIn(email: string): Promise<Shopper> {
		const context = await request.newContext({ ignoreHTTPSErrors: true });
		const base = COPIES[0] as string;
		const askedAt = new Date();
		const asked = await context.post(`${base}/auth/storefront/login/email-otp/request`, {
			data: { email, purpose: 'login' },
		});
		expect(asked.status()).toBe(202);
		// The code is made after the answer: typed before it is stored, it is refused as a wrong one.
		await signInCodeStored(email, askedAt);
		const signedIn = await context.post(`${base}/auth/storefront/login/email-otp/verify`, {
			data: { email, code: '123456', rememberMe: false },
		});
		expect(signedIn.status(), `${email}: ${await signedIn.text()}`).toBe(200);
		const csrf = (await (await context.get(`${base}/auth/csrf`)).json()) as { csrfToken: string };
		return new Shopper(email, context, csrf.csrfToken);
	}

	/** A call to one copy (the first by default); its status and body. */
	async call(
		method: 'GET' | 'POST' | 'DELETE',
		path: string,
		data?: unknown,
		copy = 0,
	): Promise<{ status: number; body: unknown }> {
		const answer = await this.context.fetch(`${COPIES[copy]}${path}`, {
			method,
			headers: method === 'GET' ? {} : { 'x-csrf-token': this.token, ...formKey() },
			data,
		});
		const text = await answer.text();
		let body: unknown = text;
		try {
			body = text ? JSON.parse(text) : null;
		} catch {
			// not JSON
		}
		return { status: answer.status(), body };
	}

	async ok<T = Json>(method: 'GET' | 'POST' | 'DELETE', path: string, data?: unknown, copy = 0): Promise<T> {
		const answer = await this.call(method, path, data, copy);
		expect(answer.status, `${method} ${path}: ${JSON.stringify(answer.body).slice(0, 500)}`).toBeLessThan(300);
		return answer.body as T;
	}

	/** Empties the bag, so an earlier run's lines don't change the order. */
	async emptyBag(): Promise<void> {
		const cart = (await this.ok<{ lines?: { id: string }[] } | null>('GET', '/cart/current')) ?? { lines: [] };
		for (const line of cart.lines ?? []) await this.ok('DELETE', `/cart/current/lines/${line.id}`);
	}

	/**
	 * A bag of these lines, priced at checkout in `currency`, with these coupons: the order and its gateway handoff. As
	 * the checkout page does, it asks for the quote first and Pay sends back what the quote showed (`seen`, the total
	 * and what the wallet takes): the order is made only when the server comes to the same again.
	 */
	async buy(lines: unknown[], currency: 'INR' | 'USD', couponCodes: string[] = []): Promise<Placed> {
		await this.emptyBag();
		for (const line of lines) await this.ok('POST', '/cart/current/lines', line);
		const asked = {
			buyer: { kind: 'personal' },
			delivery: kolkataDelivery('Race Shopper'),
			billing: null,
			currency,
			couponCodes,
			useWallet: false,
			useGiftCards: false,
		};
		const quote = await this.ok<{ seen: string; totals: { total: number }; wallet: { takes: number } | null }>(
			'POST',
			'/storefront/checkout/quote',
			asked,
		);
		return this.ok<Placed>('POST', '/storefront/checkout/place', {
			...asked,
			seen: quote.seen,
			expected: { total: quote.totals.total, walletTakes: quote.wallet?.takes ?? 0 },
			idempotencyKey: key('place'),
		});
	}

	dispose(): Promise<void> {
		return this.context.dispose();
	}
}

/** One piece of a product with no options (its variation is the product itself). */
export const piece = (productId: string) => ({ productId, variationId: null, quantity: 1 });

/* ------------------------------------------------------------------ orders seen from the admin */

export interface OrderDetail {
	order: Json & { id: string; orderNumber: string; status: string; revision: number };
	payments: Array<Json & { id: string; state: string }>;
	requests?: Array<Json & { id: string; status: string }>;
}

export const orderOf = (copy: CopyApi, orderId: string) => copy.ok<OrderDetail>('GET', `/admin/orders/${orderId}`);

/** A seeded customer with a saved address, whom no other spec buys for. */
export const ADMIN_BUYER = { customerId: 'cus_seed_025', savedAddressId: 'addr_seed_025' };

/** An admin order for one piece of `productId`, placed through `copy`; its id. */
export async function adminOrder(
	copy: CopyApi,
	productId: string,
	payment: Json = { method: 'keepOpen' },
	currency = 'INR',
): Promise<string> {
	const answer = await copy.ok<Json>('POST', '/admin/orders', {
		cart: {
			buyer: { kind: 'person', customerId: ADMIN_BUYER.customerId },
			currency,
			lines: [{ productId, variationId: null, quantity: 1, addons: [] }],
		},
		delivery: { kind: 'saved', savedAddressId: ADMIN_BUYER.savedAddressId },
		billing: null,
		indianInvoiceAddress: null,
		couponCodes: [],
		payment,
		comment: null,
		idempotencyKey: key('order'),
	});
	// The API answers with the order page's data.
	return (answer['order'] as { id: string } | undefined)?.id ?? String(answer['id']);
}

/** Counts rows in the test database. */
export const count = (collection: string, filter: Record<string, unknown>) =>
	withDatabase((db) => db.collection(collection).countDocuments(filter));

/** Cancels an order through `copy` (its pieces go back); the answer's status. */
export async function cancelOrder(
	copy: CopyApi,
	orderId: string,
	reason: 'customerAsked' | 'paymentNotReceived' = 'customerAsked',
): Promise<{ status: number; body: unknown }> {
	const { order } = await orderOf(copy, orderId);
	return copy.call('POST', `/admin/orders/${orderId}/status`, {
		data: {
			to: 'cancelled',
			cancel: { reason, note: null },
			comment: null,
			shipped: null,
			delivered: null,
			lineIds: [],
			revision: order.revision,
		},
	});
}

/**
 * A live gift card design under a live occasion, made for this run. Its art is a stand-in row whose files do not exist
 * (the stack runs no media storage), as the gift card spec does; the bag and the order need only that it has art.
 */
export async function giftCardDesign(api: AdminApi): Promise<string> {
	const occasion = await api.ok('POST', '/admin/gift-card-designs/occasions', {
		name: { en: `Race ${word(run)}`, bn: `রেস ${word(run)}` },
		kind: 'any_time',
		live: true,
	});
	const design = await api.ok('POST', '/admin/gift-card-designs/designs', {
		occasionId: occasion.id,
		name: {},
		textTone: 'light',
		wordsSide: 'left',
		live: true,
	});
	const cdn = 'https://saha-textile-media.sgp1.cdn.digitaloceanspaces.com/e2e/gift-card-art';
	await withDatabase((db) =>
		db.collection('giftCardDesigns').updateOne(
			{ _id: design.id as never },
			{
				$set: {
					art: {
						version: 1,
						assetId: `med_e2e_race_gift_card_${run}`,
						masterKey: `e2e/gift-card-art/race-${run}/master.webp`,
						width: 2048,
						height: 1292,
						sizes: [512, 1024].flatMap((width) =>
							(['avif', 'webp'] as const).map((format) => ({
								width,
								format,
								url: `${cdn}/race-${run}-${width}.${format}`,
								key: `e2e/gift-card-art/race-${run}-${width}.${format}`,
							})),
						),
						at: new Date().toISOString(),
						by: null,
					},
				},
			},
		),
	);
	return design.id as string;
}

/** A ₹1,000 gift card in the bag, sent to its recipient as soon as it is paid. */
export const giftCardLine = (designId: string) => ({
	productId: 'gift-card',
	variationId: designId,
	quantity: 1,
	giftCard: {
		designId,
		amount: 1000,
		currency: 'INR',
		delivery: 'send',
		recipientName: 'Megha',
		recipientContact: `megha.race.${run}@example.test`,
		// Their mobile too (owner, 23 Dec 2026): a card for someone goes by email and, to an Indian mobile, by SMS.
		recipientMobile: { countryCallingCode: '91', number: '9830012345' },
		message: '',
		fromName: 'Sahil',
		sendAt: null,
	},
});

/** A coupon of 10 % off for this run, any number of uses. */
export async function raceCoupon(api: AdminApi): Promise<string> {
	const code = `RACE${run.toUpperCase()}`.slice(0, 24);
	await api.ok('POST', '/admin/coupons', {
		code,
		title: `Race ${word(run)}`,
		kind: 'percentOff',
		value: 10,
		usesPerCustomer: null,
		totalUses: null,
	});
	return code;
}
