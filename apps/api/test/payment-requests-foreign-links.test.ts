import { Order, OrderSettings, type OrderPayment, type PaymentRequest } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { PaymentRequestsService } from '../src/admin-orders/payment-requests.service';
import { cancelClaims } from './payment-request-claims';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

/**
 * £ and $ payment links (owner, 1 Dec 2026; brief U3H8muxAvqH963xkBx7hZe, Q1–Q3 A): one price for the store's
 * `foreignLinkHours`, the rest after a wallet part-pay at the link's price with its own hours, and at the end PayPal
 * asked once by the expiry job.
 */

const order = Order.parse({
	id: 'ord_1',
	orderNumber: 'ST-2611-482190',
	currency: 'USD',
	// The rate the order was placed at and keeps: every link asks for the order's amounts at it.
	currencyRecord: {
		code: 'USD',
		rateFromINR: 1 / 90,
		inrPerUnit: 90,
		source: 'fetch',
		rateSetAt: null,
		markupPercent: 6,
		pricedAt: '2026-11-20T06:00:00.000Z',
	},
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

type Status = { state: string; payments?: Array<{ gatewayReference: string; amountMinor: number }> };

function harness(options: { status?: Status | Error; cancelFails?: boolean; hours?: number; noPort?: boolean } = {}) {
	const requests: PaymentRequest[] = [];
	const payments: OrderPayment[] = [];
	const created: Record<string, unknown>[] = [];
	const cancelled: string[] = [];
	const told: string[] = [];
	const paypal = {
		gateway: 'paypal',
		stopsRequests: true,
		requestReach: () => ({ email: true, sms: false, needs: 'email' }),
		createPaymentRequest: async (input: Record<string, unknown>) => {
			created.push(input);
			return {
				gatewayRequestId: `INV2-${created.length}`,
				url: `https://paypal.test/${created.length}`,
				auditRecord: {},
			};
		},
		fetchPaymentRequestStatus: async (id: string) => {
			const status = options.status ?? { state: 'open' };
			if (status instanceof Error) throw status;
			return {
				gatewayRequestId: id,
				state: status.state,
				payments: (status.payments ?? []).map((row) => ({
					...row,
					currency: 'USD',
					at: '2026-12-02T11:30:00.000Z',
					method: 'PAYPAL',
				})),
				auditRecord: {},
			};
		},
		cancelPaymentRequest: async (id: string) => {
			if (options.cancelFails) throw new Error('PayPal refused');
			cancelled.push(id);
		},
	};
	const svc = new PaymentRequestsService(
		{
			get: async () => order,
			tell: async () => void told.push('tell'),
			settle: async () => order,
		} as never,
		{
			childNumber: async (_k: string, number: string, n: number) => `${number}/Q${n}`,
			issue: async () => 'RC/26-27/000010',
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
		{ get: async () => OrderSettings.parse({ foreignLinkHours: options.hours ?? 24 }) } as never,
		{ get: async () => ({}) } as never,
		new Map(options.noPort ? [] : [['paypal', paypal]]) as never,
		{ withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({}) } as never,
		{
			media: { shopOrigin: 'https://localhost:4200' },
			cookies: { csrfSecret: 'unit-test-token-key' },
			jwt: { refreshSecret: 'unit-test-refresh-key' },
		} as never,
		{} as never,
	);
	return { svc, requests, payments, created, cancelled, told };
}

const actor = { id: 'adm_1', name: null };
const SENT = new Date('2026-12-01T11:41:00.000Z');

describe('pound and dollar links: one price for 24 hours', () => {
	it('is in the order’s own currency at the rate the order keeps, however long after it was placed (25 Dec 2026)', async () => {
		const made = harness();
		const weeksLater = new Date('2027-02-01T06:00:00.000Z');
		const whole = await made.svc.create('ord_1', { amountINR: 30_000, revision: 0 }, actor, weeksLater);
		// ₹30,000 at the order's US$1 = ₹90 with 6%.
		expect(whole).toMatchObject({ currency: 'USD', amount: 353.33, rateFromINR: 1 / 90, markupPercent: 6 });
		expect(made.created[0]).toMatchObject({ currency: 'USD', amountMinor: 35_333 });
		expect(await made.svc.preview('ord_1', {})).toMatchObject({ currency: 'USD', amount: 353.33 });
	});

	it('lasts the store’s hours, whatever days were asked, with PayPal due that day and our note naming the end', async () => {
		const made = harness();
		const link = await made.svc.create('ord_1', { amountINR: 1_500, validDays: 14, revision: 0 }, actor, SENT);
		expect(link).toMatchObject({ gateway: 'paypal', expiresAt: '2026-12-02T11:41:00.000Z', amount: 17.67 });
		// The shop's pay page is told the link's life, so it says "for 24 hours".
		const token = (link.ourUrl as string).split('/pay/')[1] as string;
		expect(await made.svc.payPage(token, SENT)).toMatchObject({ state: 'payable', lifeHours: 24 });
		expect(made.created[0]).toMatchObject({
			validDays: 1,
			validUntil: '2026-12-02T11:41:00.000Z',
			note: expect.stringContaining('open for 24 hours, until 2 Dec 2026, 17:11 India time'),
		});
		// 72 hours is three days to a gateway that counts days.
		const long = harness({ hours: 72 });
		await long.svc.create('ord_1', { amountINR: 1_500, revision: 0 }, actor, SENT);
		expect(long.created[0]).toMatchObject({ validDays: 3, validUntil: '2026-12-04T11:41:00.000Z' });
	});

	it('prices the rest after a wallet part-pay at the link’s own rate, with its own 24 hours (Q2 A)', async () => {
		const made = harness();
		const link = { id: 'req_1', currency: 'USD', rateFromINR: 1 / 80, markupPercent: 6 };
		const { request: rest } = await made.svc.ask(
			'ord_1',
			{ amountINR: 500 },
			actor,
			new Date('2026-12-02T11:00:00.000Z'),
			link,
		);
		// ₹500 at the link's US$1 = ₹80 with 6%: US$6.63, whatever the order's own rate is.
		expect(rest).toMatchObject({ amount: 6.63, rateFromINR: 1 / 80, expiresAt: '2026-12-03T11:00:00.000Z' });
		// So does a link made in another currency, before links followed the order's own.
		const older = await harness().svc.ask('ord_1', { amountINR: 500 }, actor, SENT, { ...link, currency: 'GBP' });
		expect(older.request).toMatchObject({ currency: 'GBP', amount: 6.63, rateFromINR: 1 / 80 });
		// Asked for, and on record as being made: the caller makes it the order's own, in its own transaction.
		expect(made.requests).toMatchObject([
			{ id: rest.id, status: 'making', gatewayRequestId: 'INV2-1', restOf: 'req_1' },
		]);
	});

	it('ends a rest left being made instead of asking the shopper for it, and records one that was paid', async () => {
		const left = async (options: Parameters<typeof harness>[0]) => {
			const made = harness(options);
			const link = await made.svc.create('ord_1', { amountINR: 1_500, revision: 0 }, actor, SENT);
			const at = new Date('2026-12-01T12:00:00.000Z');
			await made.svc.ask('ord_1', { amountINR: 500 }, actor, at, link);
			const rest = made.requests[1] as PaymentRequest;
			await made.svc.askAgain({ ...rest }, new Date('2026-12-01T12:03:00.000Z'));
			return { ...made, statuses: made.requests.map((request) => request.status) };
		};
		const open = await left({});
		expect([open.statuses, open.cancelled]).toEqual([['active', 'cancelled'], ['INV2-2']]);
		expect(open.requests[1]?.askAgainAt).toBeNull();
		// The gateway doesn't stop it now: it is over here all the same, and asked about again.
		const busy = await left({ cancelFails: true });
		expect([busy.statuses, busy.cancelled]).toEqual([['active', 'cancelled'], []]);
		expect(busy.requests[1]?.askAgainAt).not.toBeNull();
		// The buyer paid it from the gateway's own email: the money is theirs on the order.
		const paid = await left({
			status: { state: 'paid', payments: [{ gatewayReference: 'PAY-6', amountMinor: 589 }] },
		});
		expect(paid.statuses).toEqual(['active', 'paid']);
		expect(paid.payments).toMatchObject([{ reference: 'PAY-6', amountINR: 500 }]);
	});

	it('at its end, records a paid link, cancels an open one, and waits on anything it can’t be sure of', async () => {
		const link = async (options: Parameters<typeof harness>[0]) => {
			const made = harness(options);
			const request = await made.svc.create('ord_1', { amountINR: 1_500, revision: 0 }, actor, SENT);
			const END = new Date('2026-12-02T11:42:00.000Z');
			return { made, request, end: await made.svc.closeAtEnd(request, END) };
		};
		const open = await link({ status: { state: 'open' } });
		expect([open.end, open.made.cancelled]).toEqual(['cancelled', ['INV2-1']]);
		const paid = await link({
			status: { state: 'paid', payments: [{ gatewayReference: 'PAY-9', amountMinor: 1767 }] },
		});
		expect(paid.end).toBe('paid');
		expect(paid.made.payments[0]).toMatchObject({ reference: 'PAY-9', amountINR: 1_500, recordedBy: null });
		expect(paid.made.requests[0]?.status).toBe('paid');
		// A payment landing as PayPal reports the request still part paid: recorded, and asked again next pass.
		const part = await link({
			status: { state: 'partlyPaid', payments: [{ gatewayReference: 'PAY-8', amountMinor: 500 }] },
		});
		expect([part.end, part.made.payments.length]).toEqual(['waiting', 1]);
		for (const state of ['pending', 'unknown']) {
			const wait = await link({ status: { state } });
			expect([wait.end, wait.made.cancelled, wait.made.requests[0]?.lastCheckedAt]).toEqual([
				'waiting',
				[],
				'2026-12-02T11:42:00.000Z',
			]);
		}
		const down = await link({ status: new Error('PayPal down') });
		expect(down.end).toBe('waiting');
		const refused = await link({ status: { state: 'open' }, cancelFails: true });
		expect([refused.end, refused.made.requests[0]?.lastCheckedAt]).toEqual(['waiting', '2026-12-02T11:42:00.000Z']);
		for (const state of ['cancelled', 'expired']) expect((await link({ status: { state } })).end).toBe('expired');
	});

	it('records a part payment’s rupee share to the paisa, half up (owner money rule, 19 Dec 2026)', async () => {
		const made = harness({
			status: { state: 'partlyPaid', payments: [{ gatewayReference: 'PAY-7', amountMinor: 11_778 }] },
		});
		// Only what a wallet part-pay leaves is in paise: staff ask for whole rupees.
		const { request } = await made.svc.ask('ord_1', { amountINR: 20_000.01 }, actor, SENT, {
			id: 'req_1',
			currency: 'USD',
			rateFromINR: 1 / 90,
			markupPercent: 6,
		});
		expect(request.amount).toBe(235.56);
		await made.svc.closeAtEnd(request, new Date('2026-12-02T11:42:00.000Z'));
		// Half the US$235.56 link is half its ₹20,000.01: ₹10,000.005, so ₹10,000.01 (the old rounding gave ₹10,000.00).
		expect(made.payments[0]).toMatchObject({ reference: 'PAY-7', amountINR: 10_000.01 });
	});

	it('just ends a request the gateway holds no request of', async () => {
		const made = harness({ noPort: true });
		const request = { gateway: 'paypal', gatewayRequestId: 'INV2-1' } as PaymentRequest;
		expect(await made.svc.closeAtEnd(request)).toBe('expired');
		const none = harness();
		expect(await none.svc.closeAtEnd({ gateway: 'paypal', gatewayRequestId: null } as PaymentRequest)).toBe(
			'expired',
		);
	});

	it('says the hours in the preview', async () => {
		const made = harness({ hours: 36 });
		expect(await made.svc.preview('ord_1', {})).toMatchObject({
			foreignLinkHours: 36,
			validDays: 7,
		});
	});
});
