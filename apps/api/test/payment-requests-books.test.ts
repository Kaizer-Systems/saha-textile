import { Order, OrderSettings, type OrderPayment, type PaymentRequest } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { PAYMENT_REQUEST_CANCEL_CLAIM_MS, PaymentRequestsService } from '../src/admin-orders/payment-requests.service';
import { cancelClaims } from './payment-request-claims';
import { refusalsInWords } from './refusals-in-words';
import { waitingMessagesInMemory, wholeRound } from './waiting-messages-copy';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

/**
 * Payment requests (pl01–pl05, pr01–pr02): every path, and a captured payment posted to the books in the same
 * transaction (Postings and Convert brief P1; a gateway payment is the customer's and is kept, AP-D2).
 */

const base = {
	id: 'ord_1',
	orderNumber: 'ST-2611-482190',
	currency: 'INR',
	lines: [
		{
			lineId: 'l1',
			productId: 'p1',
			title: { en: 'Saree' },
			sku: 'SAR-1',
			quantity: 1,
			unitPriceINR: 1_000,
			unitPricePaid: 1_000,
			lineTotalINR: 1_000,
			lineTotalPaid: 1_000,
		},
	],
	subtotalINR: 1_000,
	subtotalPaid: 1_000,
	totalINR: 1_000,
	totalPaid: 1_000,
	status: 'placed',
	buyer: { kind: 'person', customerId: 'cus_1', name: 'Ananya', email: 'a@example.test' },
	balance: {
		goodsINR: 1_000,
		couponINR: 0,
		shippingINR: 0,
		totalINR: 1_000,
		paidINR: 0,
		dueINR: 1_000,
		paidAheadINR: 0,
	},
};
const orderOf = (o: Record<string, unknown> = {}) => Order.parse({ ...base, ...o });
const NOW = new Date('2026-11-20T06:00:00.000Z');
const settingsOf = (paymentLink: boolean) => {
	const settings = OrderSettings.parse({});
	return { ...settings, adminPaymentMethods: { ...settings.adminPaymentMethods, paymentLink } };
};
const actor = { id: 'adm_1', name: null };

interface Options {
	order?: Order;
	linkOff?: boolean;
	ports?: string[];
	payments?: Array<{ gatewayReference: string; amountMinor: number }>;
	state?: string;
	known?: OrderPayment[];
	channelOff?: boolean;
	noShop?: boolean;
	noOrigin?: boolean;
	noNotices?: boolean;
	noBooks?: boolean;
	cancelFails?: boolean;
	/** The gateway does not say what became of a request. */
	silent?: boolean;
	/** The order changed while the gateway was asked: its save is refused. */
	settleFails?: Error;
	/** The request ends while its new link is being stored (another copy cancelled it). */
	endsOnRekey?: boolean;
	/** What the message sender answers, or throws; "sent" unless told otherwise. */
	sends?: () => Promise<{ status: string }>;
	/** What happens while the page's checks are made, before the step that saves the message. */
	meanwhile?: (requests: PaymentRequest[]) => void;
}

function setup(o: Options = {}) {
	const requests: PaymentRequest[] = [];
	const posted: unknown[][] = [];
	/** What the order's history says of each time it was worked out again. */
	const settled: unknown[] = [];
	const told: string[] = [];
	const noticed: unknown[] = [];
	const order = o.order ?? orderOf();
	/** Every cancel the gateways were asked for, and the database's clock the cancel claims follow. */
	const gatewayCancels: string[] = [];
	const heldAtCancel: Array<{ holder: string; until: number }> = [];
	const time = { ms: NOW.getTime() };
	const waiting = waitingMessagesInMemory();
	const messages: { channel: string; idempotencyKey: string }[] = [];
	const claims = cancelClaims(
		() => requests,
		() => time.ms,
	);
	const port = (gateway: string) => ({
		gateway,
		stopsRequests: true,
		requestReach: () => ({ email: true, sms: false, needs: 'email' }),
		createPaymentRequest: async (input: { reference: string }) => ({
			gatewayRequestId: `qi_${input.reference}`,
			url: `https://pay.example/${requests.length}`,
			auditRecord: {},
		}),
		fetchPaymentRequestStatus: async (id: string) => {
			if (o.silent) throw new Error('no answer');
			return {
				gatewayRequestId: id,
				state: o.state ?? 'paid',
				payments: (o.payments ?? []).map((row) => ({
					...row,
					currency: 'INR',
					at: '2026-11-20T07:00:00.000Z',
					method: 'upi',
				})),
				auditRecord: {},
			};
		},
		cancelPaymentRequest: async (id: string) => {
			gatewayCancels.push(id);
			heldAtCancel.push(...claims.held.values());
			if (o.cancelFails) throw new Error('gateway down');
		},
	});
	const svc = new PaymentRequestsService(
		{
			get: async () => order,
			tell: async () => void told.push('tell'),
			settle: async (...args: unknown[]) => {
				if (o.settleFails) throw o.settleFails;
				settled.push(args[5]);
				return order;
			},
		} as never,
		{
			childNumber: async (_k: string, n: string, i: number) => `${n}/Q${i}`,
			issue: async () => 'RC/26-27/000009',
		} as never,
		{
			listByOrder: async () => requests,
			findById: async (id: string) => requests.find((r) => r.id === id) ?? null,
			findByTokenHash: async () => requests[0] ?? null,
			...claims,
			rekeyToken: async (id: string, _old: string, tokenHash: string) => {
				const at = requests.findIndex((r) => r.id === id);
				requests[at] = {
					...(requests[at] as PaymentRequest),
					tokenHash,
					...(o.endsOnRekey ? { status: 'cancelled' as const } : {}),
				};
			},
			save: async (request: PaymentRequest) => {
				const at = requests.findIndex((r) => r.id === request.id);
				if (at >= 0) requests[at] = request;
				else requests.push(request);
				return request;
			},
		} as never,
		{
			findByGatewayReference: async (_g: string, ref: string) =>
				(o.known ?? []).find((p) => p.reference === ref) ?? null,
			save: async () => undefined,
		} as never,
		{ get: async () => settingsOf(!o.linkOff) } as never,
		{ get: async () => (o.noShop ? null : { phone: '', email: 'wecare@example.test' }) } as never,
		new Map((o.ports ?? ['ccavenue', 'paypal']).map((g) => [g, port(g)])) as never,
		{
			// As the database does: a transaction that fails leaves every request as it was.
			withTransaction: async (work: (context: unknown) => Promise<unknown>) => {
				const before = requests.map((row) => ({ ...row }));
				return work({}).catch((error: unknown) => {
					requests.splice(0, requests.length, ...before);
					throw error;
				});
			},
		} as never,
		{
			media: { shopOrigin: o.noOrigin ? null : 'https://shop.example' },
			cookies: { csrfSecret: 'unit-test-token-key' },
			jwt: { refreshSecret: 'unit-test-refresh-key' },
		} as never,
		{
			isChannelEnabled: async () => {
				o.meanwhile?.(requests);
				return !o.channelOff;
			},
			send: async (message: { channel: string; idempotencyKey: string }) => {
				messages.push(message);
				return { status: 'sent', providerMessageId: 'm', outboxEntryId: 'x', ...(await o.sends?.()) };
			},
		} as never,
		o.noNotices
			? null
			: ({
					plan: () => [{ channel: 'email' }],
					wait: async () => undefined,
					send: async (...args: unknown[]) => void noticed.push(args),
				} as never),
		o.noBooks ? null : ({ paymentReceived: async (...args: unknown[]) => void posted.push(args) } as never),
		undefined,
		undefined,
		undefined,
		undefined,
		waiting.service,
	);
	return {
		svc,
		requests,
		posted,
		settled,
		told,
		noticed,
		claims,
		time,
		gatewayCancels,
		heldAtCancel,
		waiting,
		messages,
	};
}

const refusal = async (work: Promise<unknown>) =>
	((await work.catch((e: unknown) => e)) as { response?: { issues?: { code: string }[] } }).response?.issues?.[0]
		?.code;

describe('a request the order did not take', () => {
	it('is stopped at the gateway again when the order changed meanwhile', async () => {
		const stale = new Error('Someone else changed this order first');
		for (const cancelFails of [false, true]) {
			const { svc, gatewayCancels } = setup({ settleFails: stale, cancelFails });
			await expect(svc.create('ord_1', { amountINR: 500, revision: 0 }, actor, NOW)).rejects.toBe(stale);
			expect(gatewayCancels).toEqual(['qi_ST-2611-482190/Q1']);
		}
	});
});

describe('the preview', () => {
	it('names every reason a request can’t go', async () => {
		expect((await setup({ linkOff: true }).svc.preview('ord_1', {})).problem).toBe('method_off');
		const paid = orderOf({ balance: undefined });
		const nothing = await setup({ order: paid }).svc.preview('ord_1', {});
		expect(nothing).toMatchObject({ problem: 'nothing_due', dueINR: 0, amount: 0, rateFromINR: 1 });
		const noContact = orderOf({ buyer: { kind: 'person', customerId: 'cus_1', name: 'A' } });
		expect((await setup({ order: noContact }).svc.preview('ord_1', {})).problem).toBe('no_contact');
		const nobody = await setup({ order: orderOf({ buyer: undefined }) }).svc.preview('ord_1', {});
		expect(nobody.problem).toBe('no_contact');
		const tooMuch = await setup().svc.preview('ord_1', { amountINR: 5_000 });
		expect(tooMuch.problem).toBe('more_than_due');
		const paise = await setup().svc.preview('ord_1', { amountINR: 500.5 });
		expect(paise.problem).toBe('whole_rupees');
		expect((await setup().svc.preview('ord_1', {})).smsReachable).toBe(false);
	});
});

describe('making a request', () => {
	it('refuses with the link off, nothing due, no gateway or no contact', async () => {
		expect(await refusal(setup({ linkOff: true }).svc.create('ord_1', { amountINR: 1, revision: 0 }, actor))).toBe(
			'method_off',
		);
		expect(
			await refusal(
				setup({ order: orderOf({ balance: undefined }) }).svc.create(
					'ord_1',
					{ amountINR: 1, revision: 0 },
					actor,
				),
			),
		).toBe('nothing_due');
		const settled = orderOf({ balance: { ...base.balance, paidINR: 1_000, dueINR: 0 } });
		expect(await refusal(setup({ order: settled }).svc.create('ord_1', { amountINR: 1, revision: 0 }, actor))).toBe(
			'nothing_due',
		);
		expect(await refusal(setup({ ports: [] }).svc.create('ord_1', { amountINR: 1, revision: 0 }, actor))).toBe(
			'gateway_not_configured',
		);
		const noContact = orderOf({ buyer: { kind: 'person', customerId: 'cus_1', name: 'A' } });
		expect(
			await refusal(setup({ order: noContact }).svc.create('ord_1', { amountINR: 1, revision: 0 }, actor)),
		).toBe('no_contact');
	});

	it('makes one with no shop address, by an unnamed actor, and cancels the one it replaces even when the gateway fails', async () => {
		const { svc, requests } = setup({ noOrigin: true, cancelFails: true });
		const first = await svc.create(
			'ord_1',
			{ amountINR: 500, revision: 0, validDays: 3 },
			{ id: null, name: null } as never,
			NOW,
		);
		expect(first).toMatchObject({ ourUrl: null, createdBy: 'unknown', sentTo: { mobile: null } });
		requests.push({ ...first, id: 'req_old', gatewayRequestId: null } as never);
		await svc.create('ord_1', { amountINR: 400, revision: 0 }, actor, NOW);
		expect(requests.filter((r) => r.status === 'replaced')).toHaveLength(2);
	});
});

describe('checking a request', () => {
	it('records a captured payment, posts it to the books, and sends the receipt for a placed order', async () => {
		const { svc, posted, told, noticed } = setup({ payments: [{ gatewayReference: 'g1', amountMinor: 50_000 }] });
		const request = await svc.create('ord_1', { amountINR: 500, revision: 0 }, actor, NOW);
		const result = await svc.check('ord_1', request.id, actor, NOW);
		expect(result).toMatchObject({ recorded: true, request: { status: 'paid' } });
		expect(posted[0]?.[0]).toMatchObject({ method: 'gateway', state: 'received', amountINR: 500 });
		expect(posted[0]?.slice(1)).toEqual([expect.objectContaining({ id: 'ord_1' }), {}, 'adm_1']);
		expect([told, noticed.length]).toEqual([['tell'], 1]);
	});

	it('keeps what a paid request should bring into a payout, at the agreed card charge (revision 8, R8-D2)', async () => {
		const { svc, posted } = setup({ payments: [{ gatewayReference: 'g1', amountMinor: 50_000 }] });
		// No GST rate agreed on the charge: the law's rate for a payment fee (SAC 997158) on the payment's day.
		const charge = (percent: number) => ({ percent, flatINR: 0, gstPercent: null });
		const agreed = { card: charge(2), upi: charge(0), netBanking: charge(1), wallet: charge(2) };
		const feeGstRate = vi.fn(async (_day: string) => 18);
		(svc as unknown as { routing: unknown }).routing = {
			current: async () => ({ expectedCharges: { ccavenue: agreed, razorpay: agreed } }),
			feeGstRate,
		};
		const request = await svc.create('ord_1', { amountINR: 500, revision: 0 }, actor, NOW);
		await svc.check('ord_1', request.id, actor, NOW);
		// ₹500 at 2%: ₹10 charge and ₹1.80 GST; ₹488.20 expected.
		expect(posted[0]?.[0]).toMatchObject({
			expected: { chargesPaise: 1_000, gstPaise: 180, netPaise: 48_820, source: 'agreed' },
		});
		expect(feeGstRate).toHaveBeenCalledWith(expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
	});

	it('skips a payment already recorded, keeps each state the gateway reports, and works the order out again at an end', async () => {
		for (const state of ['cancelled', 'expired', 'paid', 'open']) {
			const { svc, posted, settled } = setup({
				state,
				payments: [{ gatewayReference: 'g1', amountMinor: 100 }],
				known: [{ reference: 'g1' } as never],
			});
			const request = await svc.create('ord_1', { amountINR: 500, revision: 0 }, actor, NOW);
			settled.length = 0;
			const result = await svc.check('ord_1', request.id, actor, NOW);
			expect(result.recorded).toBe(false);
			expect(result.request.status).toBe(state === 'open' ? 'active' : state);
			expect(posted).toEqual([]);
			const over = { kind: 'paymentRequest', detail: { number: request.number, [state]: true } };
			expect(settled).toEqual(state === 'open' ? [] : [over]);
			// Asked again once it has ended: nothing is left to change.
			await svc.check('ord_1', request.id, actor, NOW);
			expect(settled).toHaveLength(state === 'open' ? 0 : 1);
		}
	});

	it('records with no books, no notices, and no receipt for an order still awaiting payment', async () => {
		const awaiting = orderOf({ status: 'awaiting_payment' });
		const { svc, noticed } = setup({
			order: awaiting,
			noBooks: true,
			noNotices: true,
			payments: [{ gatewayReference: 'g2', amountMinor: 0 }],
		});
		const request = await svc.create('ord_1', { amountINR: 500, revision: 0 }, actor, NOW);
		await svc.check('ord_1', { ...request }.id, actor, NOW);
		expect(noticed).toEqual([]);
		const zero = setup({ payments: [{ gatewayReference: 'g3', amountMinor: 100 }] });
		const free = await zero.svc.create('ord_1', { amountINR: 500, revision: 0 }, actor, NOW);
		zero.requests[0] = { ...free, amount: 0 };
		expect((await zero.svc.check('ord_1', free.id, actor, NOW)).payment?.amountINR).toBe(0);
	});

	it('refuses a request with no gateway set up, and one that is gone', async () => {
		const { svc, requests } = setup();
		const request = await svc.create('ord_1', { amountINR: 500, revision: 0 }, actor, NOW);
		requests[0] = { ...request, gatewayRequestId: null };
		expect(await refusal(svc.check('ord_1', request.id, actor, NOW))).toBe('gateway_not_configured');
		expect(await refusal(svc.check('ord_1', 'req_none', actor, NOW))).toBe('request_missing');
		expect(await refusal(svc.check('ord_other', request.id, actor, NOW))).toBe('request_missing');
	});
});

describe('cancelling, the pay page and messages', () => {
	it('cancels an active request, and refuses one that has ended', async () => {
		const { svc, requests } = setup({ ports: ['ccavenue'] });
		const request = await svc.create('ord_1', { amountINR: 500, revision: 0 }, actor, NOW);
		expect((await svc.cancel('ord_1', request.id, actor, NOW)).status).toBe('cancelled');
		expect(await refusal(svc.cancel('ord_1', request.id, actor, NOW))).toBe('request_not_active');
		requests[0] = { ...request, status: 'active', gatewayRequestId: null, gateway: 'paypal' } as never;
		expect((await svc.cancel('ord_1', request.id, actor, NOW)).status).toBe('cancelled');
	});

	it('claims the request before the gateway: of two cancels at once, one reaches the gateway', async () => {
		const { svc, requests, gatewayCancels, claims, heldAtCancel } = setup({ ports: ['ccavenue'] });
		const request = await svc.create('ord_1', { amountINR: 500, revision: 0 }, actor, NOW);
		const answers = await Promise.allSettled([
			svc.cancel('ord_1', request.id, actor, NOW),
			svc.cancel('ord_1', request.id, actor, NOW),
		]);
		expect(answers.map((answer) => answer.status).sort()).toEqual(['fulfilled', 'rejected']);
		const lost = answers.find((answer) => answer.status === 'rejected');
		expect(await refusal(Promise.reject(lost?.reason))).toBe('request_not_active');
		expect(gatewayCancels).toEqual([request.gatewayRequestId]);
		expect(requests[0]?.status).toBe('cancelled');
		// The claim was held for the set time on the database's clock while the gateway was asked, then given back.
		expect(heldAtCancel).toEqual([
			{ holder: expect.stringMatching(/^cancel_/), until: NOW.getTime() + PAYMENT_REQUEST_CANCEL_CLAIM_MS },
		]);
		expect(claims.held.size).toBe(0);
	});

	it('refuses a cancel while another copy holds the claim, and takes over a claim whose time ran out', async () => {
		const { svc, requests, gatewayCancels, claims, time } = setup({ ports: ['ccavenue'] });
		const request = await svc.create('ord_1', { amountINR: 500, revision: 0 }, actor, NOW);
		// A copy that stopped mid-cancel, after its claim and before the gateway.
		await claims.claimCancel(request.id, 'cancel_stopped', PAYMENT_REQUEST_CANCEL_CLAIM_MS);
		expect(await refusal(svc.cancel('ord_1', request.id, actor, NOW))).toBe('request_not_active');
		expect(gatewayCancels).toEqual([]);
		time.ms += PAYMENT_REQUEST_CANCEL_CLAIM_MS + 1;
		expect((await svc.cancel('ord_1', request.id, actor, NOW)).status).toBe('cancelled');
		expect(gatewayCancels).toEqual([request.gatewayRequestId]);
		expect(requests[0]?.status).toBe('cancelled');
	});

	it('gives the claim back when the gateway refuses the cancel, so staff can try again', async () => {
		const options = { ports: ['ccavenue'], cancelFails: true };
		const { svc, requests, gatewayCancels, claims } = setup(options);
		const request = await svc.create('ord_1', { amountINR: 500, revision: 0 }, actor, NOW);
		await expect(svc.cancel('ord_1', request.id, actor, NOW)).rejects.toThrow('gateway down');
		expect(claims.held.size).toBe(0);
		expect(requests[0]?.status).toBe('active');
		options.cancelFails = false;
		expect((await svc.cancel('ord_1', request.id, actor, NOW)).status).toBe('cancelled');
		expect(gatewayCancels).toEqual([request.gatewayRequestId, request.gatewayRequestId]);
	});

	it('ends here what the gateway already ended for a copy that stopped in between', async () => {
		const pressed = async (given: Options) => {
			const { svc } = setup({ ports: ['ccavenue'], cancelFails: true, ...given });
			const request = await svc.create('ord_1', { amountINR: 500, revision: 0 }, actor, NOW);
			return (await svc.cancel('ord_1', request.id, actor, NOW)).status;
		};
		expect(await pressed({ state: 'cancelled' })).toBe('cancelled');
		expect(await pressed({ state: 'expired' })).toBe('cancelled');
		await expect(pressed({ state: 'open' })).rejects.toThrow('gateway down');
		await expect(pressed({ silent: true })).rejects.toThrow('gateway down');
	});

	it('shows paid, payable or expired with the shop’s contact', async () => {
		const { svc, requests } = setup();
		await expect(svc.payPage('nothing', NOW)).rejects.toThrow('does not exist');
		const request = await svc.create('ord_1', { amountINR: 500, revision: 0 }, actor, NOW);
		expect(await svc.payPage('t', NOW)).toMatchObject({
			state: 'payable',
			deliveryCity: null,
			deliveryCountry: null,
		});
		requests[0] = { ...request, status: 'paid' };
		expect(await svc.payPage('t', NOW)).toMatchObject({ state: 'paid' });
		requests[0] = { ...request, status: 'expired' };
		expect(await svc.payPage('t', NOW)).toMatchObject({
			state: 'expired',
			contactPhone: null,
			contactEmail: 'wecare@example.test',
		});
		const empty = setup({ noShop: true });
		const lone = await empty.svc.create('ord_1', { amountINR: 500, revision: 0 }, actor, NOW);
		empty.requests[0] = { ...lone, gatewayUrl: null } as never;
		expect(await empty.svc.payPage('t', NOW)).toMatchObject({
			state: 'expired',
			contactPhone: null,
			contactEmail: null,
		});
		const paidOrder = setup({ order: orderOf({ paymentStatus: 'paid_ahead' }) });
		await paidOrder.svc.create('ord_1', { amountINR: 500, revision: 0 }, actor, NOW).catch(() => undefined);
		paidOrder.requests.push({ ...request, orderId: 'ord_1' });
		expect(await paidOrder.svc.payPage('t', NOW)).toMatchObject({ state: 'paid' });
	});

	it('gives staff each request with its link, and sends the message even where no link can be built', async () => {
		const { svc, requests } = setup();
		const request = await svc.create('ord_1', { amountINR: 500, revision: 0 }, actor, NOW);
		expect(svc.withLinks(requests).map((row) => row.ourUrl)).toEqual([request.ourUrl]);
		expect(request.ourUrl).toMatch(/^https:\/\/shop\.example\/pay\//);
		const noOrigin = setup({ noOrigin: true });
		const bare = await noOrigin.svc.create('ord_1', { amountINR: 500, revision: 0 }, actor, NOW);
		expect((await noOrigin.svc.messagePreview('ord_1', bare.id, 'email')).unavailable).toBeNull();
		expect(await noOrigin.svc.sendMessage('ord_1', bare.id, 'email', actor, NOW)).toMatchObject({ status: 'sent' });
	});

	it('sends nothing when the request ends while its new link is being stored', async () => {
		const { svc, requests } = setup({ endsOnRekey: true });
		const request = await svc.create('ord_1', { amountINR: 500, revision: 0 }, actor, NOW);
		requests[0] = { ...request, tokenHash: 'kept-from-before' };
		expect(await refusal(svc.sendMessage('ord_1', request.id, 'email', actor, NOW))).toBe('request_not_active');
		expect(requests[0]?.sends).toEqual([]);
	});

	it('says why a message can’t go, and sends one only while the request is active', async () => {
		const { svc, requests } = setup();
		const request = await svc.create('ord_1', { amountINR: 500, revision: 0 }, actor, NOW);
		expect((await svc.messagePreview('ord_1', request.id, 'sms')).unavailable).toBe('no_mobile');
		// Our own SMS goes to a mobile in any country (owner, 24 Dec 2026); a number that cannot take one counts as none.
		requests[0] = { ...request, sentTo: { email: null, mobile: '+44 7700900123' } };
		expect(await svc.messagePreview('ord_1', request.id, 'sms')).toMatchObject({
			to: '+44 7700900123',
			unavailable: null,
		});
		requests[0] = { ...request, sentTo: { email: null, mobile: '+91 12345' } };
		expect((await svc.messagePreview('ord_1', request.id, 'sms')).unavailable).toBe('no_mobile');
		expect((await svc.messagePreview('ord_1', request.id, 'email')).unavailable).toBe('no_email');
		expect(await refusal(svc.sendMessage('ord_1', request.id, 'email', actor, NOW))).toBe('message_unavailable');
		requests[0] = { ...request, sentTo: { email: 'a@example.test', mobile: '+91 9830012345' }, ourUrl: null };
		const sent = await svc.sendMessage('ord_1', request.id, 'sms', { id: null, name: null } as never, NOW);
		expect(sent).toMatchObject({ status: 'sent', request: { sends: [{ channel: 'sms', by: 'unknown' }] } });
		const off = setup({ channelOff: true });
		const r2 = await off.svc.create('ord_1', { amountINR: 500, revision: 0 }, actor, NOW);
		expect((await off.svc.messagePreview('ord_1', r2.id, 'email')).unavailable).toBe('email_off');
		off.requests[0] = { ...r2, sentTo: { email: null, mobile: '+91 9830012345' } };
		expect((await off.svc.messagePreview('ord_1', r2.id, 'sms')).unavailable).toBe('sms_off');
		off.requests[0] = { ...r2, status: 'cancelled' };
		expect(await refusal(off.svc.sendMessage('ord_1', r2.id, 'sms', actor, NOW))).toBe('request_not_active');
		const place = {
			fullName: 'Ananya Das',
			line1: '12 Lake Road',
			city: 'Kolkata',
			postalCode: '700029',
			country: 'IN',
			countryCode: 'IN',
			mobile: { countryCallingCode: '91', number: '9830012345' },
		};
		const user = setup({
			order: orderOf({ userId: 'usr_1', buyer: undefined, addresses: { billing: place, delivery: place } }),
		});
		const r3 = await user.svc.create('ord_1', { amountINR: 500, revision: 0 }, actor, NOW);
		expect((await user.svc.sendMessage('ord_1', r3.id, 'sms', actor, NOW)).status).toBe('sent');
		user.requests[0] = { ...r3, sentTo: { email: 'a@example.test', mobile: null } };
		expect((await user.svc.sendMessage('ord_1', r3.id, 'email', actor, NOW)).status).toBe('sent');
	});
});

describe('our own message about a request, sent once', () => {
	const asked = async (options: Options = {}) => {
		const made = setup(options);
		const request = await made.svc.create('ord_1', { amountINR: 500, revision: 0 }, actor, new Date());
		const press = () => made.svc.sendMessage('ord_1', request.id, 'email', actor);
		/** A minute passes, and the round of another copy looks for what was left. */
		const round = () => {
			for (const row of made.waiting.rows.values()) row.heldUntil = 0;
			return made.waiting.service.round(wholeRound);
		};
		return { ...made, id: request.id, press, round };
	};
	const place = (id: string, nth: number) => `${id}:${nth}`;
	const key = (id: string, nth: number) => `order:ord_1:order_payment_link:email:${place(id, nth)}`;

	it('goes under the key of its press, and the same press again under that same key', async () => {
		const made = await asked();
		expect((await made.press()).request.sends).toHaveLength(1);
		await made.svc.messageSent('ord_1', made.id, 'email', place(made.id, 1));
		expect((await made.press()).request.sends).toHaveLength(2);
		expect(made.messages.map(({ idempotencyKey }) => idempotencyKey)).toEqual([
			key(made.id, 1),
			key(made.id, 1),
			key(made.id, 2),
		]);
		expect(made.waiting.rows.size).toBe(0);
	});

	it('is one message when somebody else sent it while this press was being checked', async () => {
		const theirs = { channel: 'email' as const, to: 'a@example.test', at: NOW.toISOString(), by: 'adm_2' };
		const meanwhile = (requests: PaymentRequest[]) =>
			requests.splice(0, 1, ...requests.slice(0, 1).map((row) => ({ ...row, sends: [...row.sends, theirs] })));
		const made = await asked({ meanwhile });
		expect((await made.press()).request.sends).toEqual([theirs]);
		expect(made.messages.map(({ idempotencyKey }) => idempotencyKey)).toEqual([key(made.id, 1)]);
	});

	it('is the other person’s email still, when an SMS went after it', async () => {
		const sends = (['email', 'sms'] as const).map((channel) => ({
			channel,
			to: channel === 'email' ? 'a@example.test' : '+91 9830012345',
			at: NOW.toISOString(),
			by: 'adm_2',
		}));
		const meanwhile = (requests: PaymentRequest[]) =>
			requests.splice(0, 1, ...requests.slice(0, 1).map((row) => ({ ...row, sends })));
		const made = await asked({ meanwhile });
		expect((await made.press()).request.sends).toEqual(sends);
		// The email's own place, the first, not the SMS's: under the SMS's the email would go a second time.
		expect(made.messages.map(({ idempotencyKey }) => idempotencyKey)).toEqual([key(made.id, 1)]);
	});

	it('waits for the round when it could not be sent, and goes then', async () => {
		const answers = [() => Promise.reject(new Error('the database is away')), async () => ({ status: 'queued' })];
		const made = await asked({ sends: async () => (await answers.shift()?.()) ?? { status: 'sent' } });
		expect(await made.press()).toMatchObject({ status: 'queued', request: { sends: [{ channel: 'email' }] } });
		expect([...made.waiting.rows.values()]).toMatchObject([
			{
				// The id by which the order's history finds it and says "waiting".
				id: `order:ord_1:order_payment_link:${place(made.id, 1)}`,
				kind: 'payment_request',
				recordId: made.id,
				about: { channel: 'email', place: place(made.id, 1) },
			},
		]);
		// Another copy is sending it at this moment; the round after that finds it sent.
		await made.round();
		expect(made.waiting.rows.size).toBe(1);
		await made.round();
		expect([made.messages.length, made.waiting.rows.size]).toEqual([3, 0]);
	});

	it('is not sent late for a request that has ended or is gone', async () => {
		for (const end of [
			(requests: PaymentRequest[]) => Object.assign(requests[0]!, { status: 'cancelled' }),
			(requests: PaymentRequest[]) => requests.splice(0),
		]) {
			const made = await asked({ sends: () => Promise.reject(new Error('the database is away')) });
			await made.press();
			end(made.requests);
			await made.round();
			expect([made.messages.length, made.waiting.rows.size]).toEqual([1, 0]);
		}
	});
});

describe('vi stays imported for spies', () => {
	it('keeps the harness honest', () => {
		expect(typeof vi.fn).toBe('function');
	});
});
