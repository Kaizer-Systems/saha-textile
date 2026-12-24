import { ConflictException } from '@nestjs/common';
import { Order, OrderSettings, type PaymentRequest } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { PaymentRequestsService } from '../src/admin-orders/payment-requests.service';
import { cancelClaims } from './payment-request-claims';

const NOW = new Date('2026-11-20T06:00:00.000Z');
const balance = {
	goodsINR: 30_000,
	couponINR: 0,
	shippingINR: 0,
	totalINR: 30_000,
	paidINR: 0,
	dueINR: 30_000,
	paidAheadINR: 0,
};
const order = (over: Record<string, unknown> = {}) =>
	Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2611-482190',
		currency: 'INR',
		lines: [],
		subtotalINR: 30_000,
		subtotalPaid: 30_000,
		totalINR: 30_000,
		totalPaid: 30_000,
		status: 'awaiting_payment',
		buyer: { kind: 'person', customerId: 'cus_1', name: 'Ananya Das', email: 'ananya@example.test' },
		balance,
		...over,
	});
const allMethods = { paymentLink: true, upi: true, bankTransfer: true, cashOnDelivery: true, onAccount: true };

interface Options {
	order?: Order;
	paymentLink?: boolean;
	enabled?: Array<{ code: string; symbol: string }>;
	shopOrigin?: string | null;
	requests?: PaymentRequest[];
	/** Bind a PayPal port too (its invoice goes by email only). */
	paypal?: boolean;
}

type Contact = { email: string | null; mobile: { countryCallingCode: string } | null };

function harness(options: Options = {}) {
	const saved: PaymentRequest[] = [];
	const rows = [...(options.requests ?? [])];
	// As the adapters say (`requestReach`): CCAvenue emails, and texts an Indian mobile only; PayPal emails only.
	const ccavenue = {
		gateway: 'ccavenue',
		stopsRequests: true,
		requestReach: (contact: Contact) => ({
			email: !!contact.email,
			sms: contact.mobile?.countryCallingCode === '91',
			needs: 'emailOrIndianMobile',
		}),
		createPaymentRequest: async () => ({ gatewayRequestId: 'qi_1', url: 'https://payit.cc/1', auditRecord: {} }),
	};
	const paypal = {
		gateway: 'paypal',
		requestReach: (contact: Contact) => ({ email: !!contact.email, sms: false, needs: 'email' }),
	};
	const svc = new PaymentRequestsService(
		{ get: async () => options.order ?? order(), settle: async () => options.order ?? order() } as never,
		{ childNumber: async (_k: string, number: string, n: number) => `${number}/Q${n}` } as never,
		{
			listEnabled: async () => options.enabled ?? [{ code: 'INR', symbol: '₹' }],
			convert: async (amountINR: number, code: string) => ({
				currency: code,
				amount: amountINR,
				rateFromINR: 1,
				markupPercent: 0,
				amountINR,
			}),
		} as never,
		{
			listByOrder: async () => rows,
			findById: async (id: string) => rows.find((row) => row.id === id) ?? null,
			...cancelClaims(() => rows),
			save: async (request: PaymentRequest) => {
				saved.push(request);
				rows.push(request);
			},
		} as never,
		{} as never,
		{
			get: async () =>
				OrderSettings.parse({
					adminPaymentMethods: { ...allMethods, paymentLink: options.paymentLink ?? true },
				}),
		} as never,
		{ get: async () => null } as never,
		new Map<string, unknown>([
			['ccavenue', ccavenue],
			...(options.paypal ? [['paypal', paypal] as const] : []),
		]) as never,
		{ withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({}) } as never,
		{
			media: { shopOrigin: options.shopOrigin === undefined ? 'https://shop.example/' : options.shopOrigin },
			cookies: { csrfSecret: 'unit-test-token-key' },
			jwt: { refreshSecret: 'unit-test-refresh-key' },
		} as never,
		null as never,
	);
	return { svc, saved, rows };
}

const preview = (options: Options, query: Record<string, unknown> = {}) =>
	harness(options).svc.preview('ord_1', { currency: 'INR', ...query } as never);

describe('payment request preview: the problems, in order', () => {
	it('lists rupees first, then the other currencies by code', async () => {
		const result = await preview({
			enabled: [
				{ code: 'USD', symbol: '$' },
				{ code: 'INR', symbol: '₹' },
				{ code: 'EUR', symbol: '€' },
			],
		});
		expect(result.currencies.map((row) => row.code)).toEqual(['INR', 'EUR', 'USD']);
		expect(result.problem).toBeNull();
	});

	it('says links are off, nothing is due, the currency is unknown, the gateway is missing, or nobody can be reached', async () => {
		expect((await preview({ paymentLink: false })).problem).toBe('method_off');
		expect((await preview({ order: { ...order(), balance: undefined } as unknown as Order })).problem).toBe(
			'nothing_due',
		);
		expect((await preview({}, { currency: 'jpy' })).problem).toBe('currency_unknown');
		expect(
			(
				await preview(
					{
						enabled: [
							{ code: 'INR', symbol: '₹' },
							{ code: 'EUR', symbol: '€' },
						],
					},
					{ currency: 'EUR' },
				)
			).problem,
		).toBe('gateway_not_configured');
		const unreachable = order({ buyer: { kind: 'person', name: 'Ananya Das' } });
		const result = await preview({ order: unreachable });
		expect(result).toMatchObject({
			problem: 'no_contact',
			sendTo: { email: null, mobile: null },
			smsReachable: false,
		});
	});

	it('shows a mobile from the buyer when the billing address has none, and our SMS goes abroad too', async () => {
		const abroad = order({
			buyer: { kind: 'person', name: 'Ananya', mobile: { countryCallingCode: '44', number: '7700900123' } },
		});
		expect(await preview({ order: abroad })).toMatchObject({
			sendTo: { email: null, mobile: '+44 7700900123' },
			smsReachable: true,
		});
	});
});

describe('a request the gateway can deliver to nobody (owner, 24 Dec 2026)', () => {
	const abroadOnly = order({
		buyer: { kind: 'person', name: 'Ananya', mobile: { countryCallingCode: '44', number: '7700900123' } },
	});
	const indianOnly = order({
		buyer: { kind: 'person', name: 'Ananya', mobile: { countryCallingCode: '91', number: '9830012345' } },
	});
	const both = {
		enabled: [
			{ code: 'INR', symbol: '₹' },
			{ code: 'GBP', symbol: '£' },
		],
		paypal: true,
	};
	const write = (over: Record<string, unknown> = {}) =>
		({ currency: 'INR', amountINR: 1000, revision: 0, validDays: null, ...over }) as never;
	const actor = { id: null, name: null };

	it('names what the gateway needs before Send, while our own SMS still reaches the mobile abroad', async () => {
		// Rupees: CCAvenue texts an Indian mobile only, so a foreign mobile with no email reaches nobody.
		expect(await preview({ order: abroadOnly })).toMatchObject({
			problem: 'needs_email_or_indian_mobile',
			smsReachable: true,
			gatewaySms: false,
		});
		// An Indian mobile alone will do for CCAvenue, which texts it its request.
		expect(await preview({ order: indianOnly })).toMatchObject({ problem: null, gatewaySms: true });
		// Pounds: PayPal emails only, so a mobile of any country is not enough.
		expect((await preview({ ...both, order: indianOnly }, { currency: 'GBP' })).problem).toBe('needs_email');
		expect(await preview({ ...both }, { currency: 'GBP' })).toMatchObject({ problem: null, gatewaySms: false });
	});

	it('refuses to make it, before the gateway is asked', async () => {
		await expect(harness({ order: abroadOnly }).svc.create('ord_1', write(), actor, NOW)).rejects.toMatchObject({
			response: { issues: [{ code: 'needs_email_or_indian_mobile' }] },
		});
		await expect(
			harness({ ...both, order: indianOnly }).svc.create('ord_1', write({ currency: 'GBP' }), actor, NOW),
		).rejects.toMatchObject({ response: { issues: [{ code: 'needs_email' }] } });
	});
});

describe('creating a payment request: the refusals and missing parts', () => {
	const write = (over: Record<string, unknown> = {}) =>
		({ currency: 'INR', amountINR: 1000, revision: 0, validDays: null, ...over }) as never;
	const actor = { id: null, name: null };

	it('refuses when links are off, nothing is due, the amount is wrong, the gateway is missing or nobody can be reached', async () => {
		await expect(harness({ paymentLink: false }).svc.create('ord_1', write(), actor, NOW)).rejects.toBeInstanceOf(
			ConflictException,
		);
		await expect(
			harness({ order: { ...order(), balance: undefined } as unknown as Order }).svc.create(
				'ord_1',
				write(),
				actor,
				NOW,
			),
		).rejects.toBeInstanceOf(ConflictException);
		const nothingDue = order({ balance: { ...balance, paidINR: 30_000, dueINR: 0 } });
		await expect(harness({ order: nothingDue }).svc.create('ord_1', write(), actor, NOW)).rejects.toMatchObject({
			response: { issues: [{ code: 'nothing_due' }] },
		});
		await expect(harness().svc.create('ord_1', write({ amountINR: 99_000 }), actor, NOW)).rejects.toMatchObject({
			response: { issues: [{ code: 'more_than_due' }] },
		});
		await expect(harness().svc.create('ord_1', write({ currency: 'usd' }), actor, NOW)).rejects.toBeInstanceOf(
			ConflictException,
		);
		const unreachable = order({ buyer: { kind: 'person', name: 'Ananya Das' } });
		await expect(harness({ order: unreachable }).svc.create('ord_1', write(), actor, NOW)).rejects.toBeInstanceOf(
			ConflictException,
		);
	});

	it('makes a request with no link of ours when the shop’s address is unknown, by an unknown staff member', async () => {
		const { svc, saved } = harness({ shopOrigin: null });
		const request = await svc.create('ord_1', write(), actor, NOW);
		expect(request).toMatchObject({
			ourUrl: null,
			createdBy: 'unknown',
			sentTo: { email: 'ananya@example.test', mobile: null },
		});
		expect(saved.map((row) => row.id)).toEqual([request.id]);
	});

	it('can’t check a request the gateway never took', async () => {
		const request = {
			id: 'req_1',
			orderId: 'ord_1',
			gateway: 'ccavenue',
			gatewayRequestId: null,
			status: 'active',
			expiresAt: '2026-12-01T00:00:00.000Z',
		} as never;
		await expect(
			harness({ requests: [request] }).svc.check('ord_1', 'req_1', { id: 'adm_1', name: null }, NOW),
		).rejects.toBeInstanceOf(ConflictException);
	});
});

describe('a request never asks more than is due (delivery charges brief SC6)', () => {
	const live = (amountINR: number) =>
		({
			id: 'req_1',
			orderId: 'ord_1',
			number: 'ST-2611-482190/Q1',
			gateway: 'ccavenue',
			gatewayRequestId: null,
			status: 'active',
			amountINR,
			expiresAt: '2026-12-01T00:00:00.000Z',
		}) as never;
	const actor = { id: 'adm_1', name: null };

	it('cancels a live request asking more than the order now owes, and leaves the others', async () => {
		const owesLess = order({ balance: { ...balance, paidINR: 29_850, dueINR: 150 } });
		const asksMore = harness({ order: owesLess, requests: [live(300)] });
		expect(await asksMore.svc.cancelBeyondDue('ord_1', actor, NOW)).toMatchObject({ id: 'req_1' });
		expect(asksMore.rows).toMatchObject([{ id: 'req_1', status: 'cancelled' }]);
		const within = harness({ order: owesLess, requests: [live(150)] });
		expect(await within.svc.cancelBeyondDue('ord_1', actor, NOW)).toBeNull();
		expect(await harness().svc.cancelBeyondDue('ord_1', actor, NOW)).toBeNull();
		// An order saved before it kept a balance owes nothing the request can be measured against: it goes.
		const noBalance = harness({
			order: { ...order(), balance: undefined } as unknown as Order,
			requests: [live(1)],
		});
		expect(await noBalance.svc.cancelBeyondDue('ord_1', actor, NOW)).toMatchObject({ id: 'req_1' });
	});
});
