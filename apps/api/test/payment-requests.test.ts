import { Order, OrderSettings, type OrderPayment, type PaymentRequest, Shipment } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { PaymentRequestsService, hashPayToken } from '../src/admin-orders/payment-requests.service';
import type { OrderPictures } from '../src/orders/order-pictures';
import { cancelClaims } from './payment-request-claims';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

const order = Order.parse({
	id: 'ord_1',
	orderNumber: 'ST-2611-482190',
	currency: 'INR',
	lines: [
		{
			lineId: 'l1',
			productId: 'p1',
			title: { en: 'Kanjivaram saree' },
			sku: 'SAR-1',
			quantity: 1,
			unitPriceINR: 30_000,
			unitPricePaid: 30_000,
			lineTotalINR: 30_000,
			lineTotalPaid: 30_000,
		},
	],
	subtotalINR: 30_000,
	subtotalPaid: 30_000,
	totalINR: 30_000,
	totalPaid: 30_000,
	status: 'awaiting_payment',
	buyer: { kind: 'person', customerId: 'cus_1', name: 'Ananya Das', email: 'ananya@example.test' },
	addresses: {
		billing: {
			fullName: 'Ananya Das',
			line1: '12 Lake Road',
			city: 'Kolkata',
			postalCode: '700029',
			country: 'IN',
			countryCode: 'IN',
			mobile: { countryCallingCode: '91', number: '9830012345' },
		},
		delivery: {
			fullName: 'Ananya Das',
			line1: '12 Lake Road',
			city: 'Kolkata',
			postalCode: '700029',
			country: 'IN',
			countryCode: 'IN',
		},
	},
	balance: {
		goodsINR: 30_000,
		couponINR: 0,
		shippingINR: 0,
		totalINR: 30_000,
		paidINR: 0,
		dueINR: 30_000,
		paidAheadINR: 0,
	},
});

function harness(
	gatewayPayments: Array<{ gatewayReference: string; amountMinor: number }> = [],
	stored: { order?: Order; parcels?: Shipment[]; pictures?: Pick<OrderPictures, 'today'> } = {},
) {
	const requests: PaymentRequest[] = [];
	const payments: OrderPayment[] = [];
	const cancelled: string[] = [];
	const settled: string[] = [];
	const sent: Array<{ channel: string; destination: string; templateKey: string }> = [];
	const ccavenue = {
		gateway: 'ccavenue',
		stopsRequests: true,
		requestReach: () => ({ email: true, sms: false, needs: 'email' }),
		createPaymentRequest: async (input: { reference: string; amountMinor: number }) => ({
			gatewayRequestId: `qi_${input.reference}`,
			url: `https://payit.cc/${requests.length}`,
			auditRecord: {},
		}),
		fetchPaymentRequestStatus: async (id: string) => ({
			gatewayRequestId: id,
			state: gatewayPayments.length ? 'paid' : 'open',
			payments: gatewayPayments.map((row) => ({
				...row,
				currency: 'INR',
				at: '2026-11-20T07:00:00.000Z',
				method: 'upi',
			})),
			auditRecord: {},
		}),
		cancelPaymentRequest: async (id: string) => void cancelled.push(id),
	};
	const tells: string[] = [];
	const svc = new PaymentRequestsService(
		{
			get: async () => stored.order ?? order,
			tell: async () => void tells.push('tell'),
			told: () => [],
			settle: async (_o: Order, _r: number, _a: unknown, _at: string, _c: unknown, entry: { kind: string }) => {
				settled.push(entry.kind);
				return order;
			},
		} as never,
		{
			childNumber: async (_k: string, number: string, n: number) => `${number}/Q${n}`,
			issue: async () => 'RC/26-27/000009',
		} as never,
		{
			listByOrder: async () => requests,
			findById: async (id: string) => requests.find((row) => row.id === id) ?? null,
			findByTokenHash: async (hash: string) => requests.find((row) => row.tokenHash === hash) ?? null,
			...cancelClaims(() => requests),
			save: async (request: PaymentRequest) => {
				const index = requests.findIndex((row) => row.id === request.id);
				if (index >= 0) requests[index] = request;
				else requests.push(request);
				return request;
			},
		} as never,
		{
			findByGatewayReference: async (_g: string, ref: string) =>
				payments.find((row) => row.reference === ref) ?? null,
			save: async (payment: OrderPayment) => payments.push(payment),
		} as never,
		{ get: async () => OrderSettings.parse({}) } as never,
		{ get: async () => ({ phone: '+91 33 4000 1234', email: 'wecare@sahatextile.com' }) } as never,
		new Map([['ccavenue', ccavenue]]) as never,
		{ withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({}) } as never,
		{
			media: { shopOrigin: 'https://localhost:4200/' },
			cookies: { csrfSecret: 'unit-test-token-key' },
			jwt: { refreshSecret: 'unit-test-refresh-key' },
		} as never,
		{
			isChannelEnabled: async (channel: string) => channel !== 'whatsapp',
			send: async (message: { channel: string; destination: string; templateKey: string }) => {
				sent.push(message);
				return { status: 'sent', providerMessageId: 'm1', outboxEntryId: 'o1' };
			},
		} as never,
		undefined,
		undefined,
		undefined,
		undefined,
		stored.parcels
			? ({ listByOrder: async (id: string) => (id === 'ord_1' ? stored.parcels : []) } as never)
			: undefined,
		stored.pictures,
	);
	return { svc, requests, payments, cancelled, settled, sent, tells };
}

const actor = { id: 'adm_1', name: null };
const NOW = new Date('2026-11-20T06:00:00.000Z');

describe('payment requests and our pay link (pl01–pl05, oo07, K1)', () => {
	it('asks the INR gateway for no more than is due, and our link shows the current request', async () => {
		const { svc, settled } = harness();
		await expect(svc.create('ord_1', { amountINR: 30_001, revision: 0 }, actor, NOW)).rejects.toMatchObject({
			response: { issues: [{ code: 'more_than_due', params: { dueINR: 30_000 } }] },
		});
		const request = await svc.create('ord_1', { amountINR: 30_000, revision: 0 }, actor, NOW);
		expect(request).toMatchObject({
			number: 'ST-2611-482190/Q1',
			gateway: 'ccavenue',
			gatewayUrl: 'https://payit.cc/1',
			sentTo: { email: 'ananya@example.test', mobile: '+91 9830012345' },
			expiresAt: '2026-11-27T06:00:00.000Z',
		});
		expect(request.ourUrl).toMatch(/^https:\/\/localhost:4200\/pay\/[A-Za-z0-9_-]{32}$/);
		expect(settled).toEqual(['paymentRequest']);
		const token = (request.ourUrl as string).split('/pay/')[1] as string;
		expect(await svc.payPage(token, NOW)).toMatchObject({
			state: 'payable',
			amount: 30_000,
			payUrl: 'https://payit.cc/1',
			deliveryCity: 'Kolkata',
			lifeHours: null,
		});
	});

	it('tells the pay page which items are lengths of cloth', async () => {
		const [saree] = order.lines;
		const lining = { ...saree!, lineId: 'c', title: { en: 'Lining' }, soldBy: 'metre' as const, quantity: 23 };
		const { svc } = harness([], { order: { ...order, lines: [saree!, lining] } });
		const request = await svc.create('ord_1', { amountINR: 30_000, revision: 0 }, actor, NOW);
		const page = await svc.payPage((request.ourUrl as string).split('/pay/')[1] as string, NOW);
		expect(page).toMatchObject({ items: [{ quantity: 1 }, { title: 'Lining', quantity: 23, soldBy: 'metre' }] });
	});

	it('previews a request before it is sent: gateway, the order’s own rate, recipient and why it can’t go', async () => {
		const { svc, requests } = harness();
		const rupees = await svc.preview('ord_1', {});
		expect(rupees).toMatchObject({
			dueINR: 30_000,
			amountINR: 30_000,
			gateway: 'ccavenue',
			amount: 30_000,
			sendTo: { email: 'ananya@example.test', mobile: '+91 9830012345' },
			smsReachable: true,
			validDays: 7,
			problem: null,
		});
		// An order in dollars is asked for in dollars, at the rate it keeps; PayPal isn't set up here.
		const inDollars: Order = {
			...order,
			currency: 'USD',
			currencyRecord: {
				code: 'USD',
				rateFromINR: 1 / 94.1,
				inrPerUnit: 94.1,
				source: 'fetch',
				rateSetAt: null,
				markupPercent: 6,
				pricedAt: '2026-11-01T06:00:00.000Z',
			},
		};
		expect(await harness([], { order: inDollars }).svc.preview('ord_1', { amountINR: 20_000 })).toMatchObject({
			currency: 'USD',
			gateway: 'paypal',
			amount: 225.29,
			rateFromINR: 1 / 94.1,
			markupPercent: 6,
			problem: 'gateway_not_configured',
		});
		expect((await svc.preview('ord_1', { amountINR: 30_001 })).problem).toBe('more_than_due');
		expect(requests).toHaveLength(0);
	});

	it('replaces and cancels the old request, and the old link forwards to the new one', async () => {
		const { svc, requests, cancelled } = harness();
		const first = await svc.create('ord_1', { amountINR: 30_000, revision: 0 }, actor, NOW);
		await svc.create('ord_1', { amountINR: 20_000, revision: 0 }, actor, NOW);
		expect(requests.map((row) => row.status)).toEqual(['replaced', 'active']);
		expect(cancelled).toEqual(['qi_ST-2611-482190/Q1']);
		const oldToken = (first.ourUrl as string).split('/pay/')[1] as string;
		expect(await svc.payPage(oldToken, NOW)).toMatchObject({
			state: 'payable',
			amount: 20_000,
			payUrl: 'https://payit.cc/2',
		});
	});

	it('records a captured payment once, however often staff check', async () => {
		const { svc, payments, settled, tells } = harness([
			{ gatewayReference: '313012345678', amountMinor: 3_000_000 },
		]);
		const request = await svc.create('ord_1', { amountINR: 30_000, revision: 0 }, actor, NOW);
		const first = await svc.check('ord_1', request.id, actor, NOW);
		expect(first).toMatchObject({
			recorded: true,
			request: { status: 'paid' },
			payment: { method: 'gateway', amountINR: 30_000, receiptNumber: 'RC/26-27/000009' },
		});
		const again = await svc.check('ord_1', request.id, actor, NOW);
		expect(again.recorded).toBe(false);
		expect(payments).toHaveLength(1);
		expect(settled).toEqual(['paymentRequest', 'payment']);
		// The payment's messages go once, after the save; a repeated check tells nothing.
		expect(tells).toEqual(['tell']);
	});

	it('shows the expired page with the shop’s contact once a request is cancelled or out of date', async () => {
		const { svc } = harness();
		const request = await svc.create('ord_1', { amountINR: 30_000, revision: 0 }, actor, NOW);
		const token = (request.ourUrl as string).split('/pay/')[1] as string;
		expect(await svc.payPage(token, new Date('2026-12-01T00:00:00.000Z'))).toEqual({
			state: 'expired',
			orderNumber: 'ST-2611-482190',
			contactPhone: '+91 33 4000 1234',
			contactEmail: 'wecare@sahatextile.com',
		});
		await svc.cancel('ord_1', request.id, actor, NOW);
		expect((await svc.payPage(token, NOW)).state).toBe('expired');
		await expect(svc.payPage('not-a-token', NOW)).rejects.toThrow('does not exist');
		expect(hashPayToken(token)).toHaveLength(64);
	});

	it('shows our own SMS before sending, sends only when pressed, and records it (pr01, pr02)', async () => {
		const { svc, sent, settled } = harness();
		const request = await svc.create('ord_1', { amountINR: 30_000, revision: 0 }, actor, NOW);
		const sms = await svc.messagePreview('ord_1', request.id, 'sms');
		expect(sms).toMatchObject({ to: '+91 9830012345', unavailable: null });
		expect(sms.text).toMatch(
			/^Saha Textile: please pay for your order ST2611482190 here: https:\/\/.+ Thank you for shopping with us\.$/,
		);
		const out = await svc.sendMessage('ord_1', request.id, 'sms', actor, NOW);
		expect(out.status).toBe('sent');
		expect(sent).toMatchObject([
			{
				channel: 'sms',
				templateKey: 'order_payment_link',
				destination: '+91 9830012345',
				// The key the order's history finds it by.
				idempotencyKey: `order:ord_1:order_payment_link:sms:${request.id}:1`,
				// Readable for the email: what the link asks, and its end in India time.
				variables: { total: '₹30,000', valid_until: '27 Nov 2026, 11:30 India time' },
			},
		]);
		expect(out.request.sends).toMatchObject([{ channel: 'sms', by: 'adm_1' }]);
		expect(settled).toContain('message');
		// The SMS has no room for the order's lines.
		const { variables } = sent[0] as unknown as { variables: Record<string, unknown> };
		expect(Object.keys(variables)).toEqual(['name', 'order_number', 'total', 'pay_url', 'valid_until']);
	});

	it('sends the email with everything its template reads: the order’s lines, its totals and how to pay', async () => {
		const { svc, sent } = harness();
		const request = await svc.create('ord_1', { amountINR: 30_000, revision: 0 }, actor, NOW);
		expect((await svc.sendMessage('ord_1', request.id, 'email', actor, NOW)).status).toBe('sent');
		expect(sent).toMatchObject([
			{
				channel: 'email',
				templateKey: 'order_payment_link',
				destination: 'ananya@example.test',
				variables: {
					// "Hello Ananya": the first name, as the template's note asks.
					name: 'Ananya',
					order_number: 'ST-2611-482190',
					items: [
						{
							image: '',
							name: 'Kanjivaram saree',
							options: '',
							quantity: '1',
							price: '₹30,000',
							total: '₹30,000',
							note: '',
						},
					],
					subtotal: '₹30,000',
					shipping: '₹0',
					total: '₹30,000',
					pays_by: 'card, UPI or net banking',
					pay_url: request.ourUrl,
					valid_until: '27 Nov 2026, 11:30 India time',
				},
			},
		]);
	});

	it('sends the email with the lines’ photos as they are today', async () => {
		const pictures = {
			today: async (one: Order) => ({
				...one,
				lines: one.lines.map((line) => ({ ...line, imageUrl: 'https://cdn.example.test/new.webp' })),
			}),
		};
		const { svc, sent } = harness([], { pictures });
		const request = await svc.create('ord_1', { amountINR: 30_000, revision: 0 }, actor, NOW);
		await svc.sendMessage('ord_1', request.id, 'email', actor, NOW);
		expect(sent).toMatchObject([{ variables: { items: [{ image: 'https://cdn.example.test/new.webp' }] } }]);
	});

	it('sends the email’s rows for a part payment on a split order: version 1.0 still reads only what it did', async () => {
		// ₹30,000 and ₹150 for a second parcel; ₹10,000 paid, ₹15,000 asked of the ₹20,150 still due.
		const split = Order.parse({
			...order,
			balance: { ...order.balance, shippingINR: 150, totalINR: 30_150, paidINR: 10_000, dueINR: 20_150 },
		});
		const first = Shipment.parse({
			id: 'shp_1',
			orderId: 'ord_1',
			number: 'ST-2611-482190/P1',
			lineIds: ['l1'],
			mode: 'manual',
			courierName: 'DTDC',
			trackingNumber: 'D1',
			shippedOn: '2026-11-19',
			status: 'shipped',
			extraDeliveryINR: 150,
			createdBy: 'adm_1',
			createdAt: '2026-11-19T06:00:00.000Z',
		});
		const { svc, sent } = harness([], { order: split, parcels: [first] });
		const request = await svc.create('ord_1', { amountINR: 15_000, revision: 0 }, actor, NOW);
		await svc.sendMessage('ord_1', request.id, 'email', actor, NOW);
		const { variables } = sent[0] as unknown as { variables: Record<string, unknown> };
		expect(variables).toEqual({
			// What version 1.0 of the template reads, as it was sent before.
			name: 'Ananya',
			order_number: 'ST-2611-482190',
			items: expect.any(Array),
			subtotal: '₹30,000',
			shipping: '₹0',
			total: '₹15,000',
			pays_by: 'card, UPI or net banking',
			pay_url: request.ourUrl,
			valid_until: '27 Nov 2026, 11:30 India time',
			// What version 1.1 adds.
			discount: '',
			extra_delivery: '₹150',
			order_total: '₹30,150',
			paid: '−₹10,000',
			left_later: '₹5,150',
			is_part: true,
		});
	});
});
