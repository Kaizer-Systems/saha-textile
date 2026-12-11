import { randomBytes } from 'node:crypto';

import type { Faults } from './faults.ts';
import { wait } from './faults.ts';
import type { Answer, Incoming } from './http.ts';
import { formOf, json, objectOf, page, seeOther, text, withQuery } from './http.ts';
import { choicePage, closedPage, messagePage } from './pages.ts';
import type { PayPalKeys } from './settings.ts';
import type { PayPalOrderRecord, PayPalOutcome, Plan, StateStore } from './state.ts';

/**
 * PayPal's REST API as the adapter speaks to it: sign-in, Orders v2 (create, approve on the payer page, read,
 * capture), capture refunds, webhook signature checks, disputes and Invoicing v2. Names and shapes follow PayPal's
 * own JSON; money is the foreign amount, with the rupees PayPal would credit worked out from the simulator's rates.
 */

const id = (prefix: string, length = 12): string =>
	`${prefix}${randomBytes(length).toString('hex').toUpperCase().slice(0, length)}`;

const money = (currency: string, value: number): { currency_code: string; value: string } => ({
	currency_code: currency,
	value: value.toFixed(2),
});

const round2 = (value: number): number => Math.round(value * 100) / 100;

const unprocessable = (issue: string): Answer =>
	json(422, { name: 'UNPROCESSABLE_ENTITY', details: [{ issue }], message: issue });

const notFound = (): Answer => json(404, { name: 'RESOURCE_NOT_FOUND', details: [{ issue: 'INVALID_RESOURCE_ID' }] });

interface UnitInput {
	custom_id?: string;
	reference_id?: string;
	amount?: { currency_code?: string; value?: string };
}

export interface PayPalDeps {
	keys: PayPalKeys;
	store: StateStore;
	faults: Faults;
	address: () => string;
	rates: () => Record<string, number>;
	fee: () => { percent: number; fixed: number };
	webhookUrl: () => string | null;
	post: (url: string, body: string, type: string, headers: Record<string, string>) => Promise<number>;
}

export class PayPalSimulator {
	readonly #deps: PayPalDeps;

	constructor(deps: PayPalDeps) {
		this.#deps = deps;
	}

	/** Every PayPal call but sign-in needs a token this simulator handed out. */
	#signedIn(request: Incoming): boolean {
		const token = /^Bearer (.+)$/.exec(request.headers['authorization'] ?? '')?.[1];
		return !!token && this.#deps.store.state.tokens.includes(token);
	}

	/** The faults asked for on an operation: waits, then an error answer when one is set. */
	async #fault(operation: string): Promise<{ answer: Answer | null; loseAnswer: boolean }> {
		const fault = this.#deps.faults.take('paypal', operation);
		if (fault) await wait(fault.delayMs);
		if (fault?.status) return { answer: json(fault.status, { name: 'INTERNAL_SERVER_ERROR' }), loseAnswer: false };
		return { answer: null, loseAnswer: fault?.loseAnswer === true };
	}

	async handle(request: Incoming): Promise<Answer | null> {
		const { method, path } = request;
		if (method === 'POST' && path === '/v1/oauth2/token') return this.#token(request);
		const routes: Array<[string, RegExp, string, (match: RegExpExecArray) => Answer]> = [
			['POST', /^\/v2\/checkout\/orders$/, 'createOrder', () => this.#createOrder(request)],
			['GET', /^\/v2\/checkout\/orders\/([^/]+)$/, 'getOrder', (m) => this.#getOrder(m[1] as string)],
			[
				'POST',
				/^\/v2\/checkout\/orders\/([^/]+)\/capture$/,
				'captureOrder',
				(m) => this.#capture(m[1] as string),
			],
			[
				'POST',
				/^\/v2\/payments\/captures\/([^/]+)\/refund$/,
				'refund',
				(m) => this.#refund(m[1] as string, request),
			],
			['POST', /^\/v1\/notifications\/verify-webhook-signature$/, 'verifyWebhook', () => this.#verify(request)],
			['GET', /^\/v1\/customer\/disputes$/, 'disputes', () => this.#disputes()],
			['GET', /^\/v1\/customer\/disputes\/([^/]+)$/, 'disputes', (m) => this.#dispute(m[1] as string)],
			['POST', /^\/v2\/invoicing\/invoices$/, 'invoices', () => this.#createInvoice(request)],
			[
				'POST',
				/^\/v2\/invoicing\/invoices\/([^/]+)\/send$/,
				'invoices',
				(m) => this.#sendInvoice(m[1] as string),
			],
			[
				'POST',
				/^\/v2\/invoicing\/invoices\/([^/]+)\/cancel$/,
				'invoices',
				(m) => this.#cancelInvoice(m[1] as string),
			],
			['GET', /^\/v2\/invoicing\/invoices\/([^/]+)$/, 'invoices', (m) => this.#getInvoice(m[1] as string)],
		];
		for (const [verb, pattern, operation, run] of routes) {
			const match = method === verb ? pattern.exec(path) : null;
			if (!match) continue;
			if (!this.#signedIn(request)) return json(401, { error: 'invalid_token' });
			const fault = await this.#fault(operation);
			if (fault.answer) return fault.answer;
			this.#deps.store.log('paypal', operation, path);
			const answer = run(match);
			this.#deps.store.save();
			return fault.loseAnswer ? text(502, 'Bad gateway') : answer;
		}
		return null;
	}

	async #token(request: Incoming): Promise<Answer> {
		const fault = await this.#fault('token');
		if (fault.answer) return fault.answer;
		const { clientId, clientSecret } = this.#deps.keys;
		const expected = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
		if (request.headers['authorization'] !== expected) return json(401, { error: 'invalid_client' });
		const token = id('A21AA', 40);
		const tokens = this.#deps.store.state.tokens;
		tokens.push(token);
		if (tokens.length > 100) tokens.splice(0, tokens.length - 100);
		this.#deps.store.save();
		return json(200, { access_token: token, token_type: 'Bearer', expires_in: 32_400 });
	}

	/* ------------------------------------------------------------------ orders */

	#createOrder(request: Incoming): Answer {
		const store = this.#deps.store;
		const requestId = request.headers['paypal-request-id'] ?? null;
		const repeat = requestId ? Object.values(store.state.paypal).find((o) => o.requestId === requestId) : undefined;
		if (repeat) return json(200, this.#minimal(repeat));
		const body = objectOf(request.body);
		const unit = (body?.['purchase_units'] as UnitInput[] | undefined)?.[0];
		const context = (body?.['payment_source'] as { paypal?: { experience_context?: Record<string, string> } })
			?.paypal?.experience_context;
		const value = Number(unit?.amount?.value);
		if (!unit?.amount?.currency_code || !(value > 0) || !context?.['return_url'])
			return json(400, { name: 'INVALID_REQUEST', details: [{ issue: 'MISSING_REQUIRED_PARAMETER' }] });
		const order: PayPalOrderRecord = {
			id: id('', 17),
			requestId,
			customId: unit.custom_id ?? unit.reference_id ?? '',
			currency: unit.amount.currency_code,
			value: value.toFixed(2),
			returnUrl: context['return_url'],
			cancelUrl: context['cancel_url'] ?? context['return_url'],
			status: 'PAYER_ACTION_REQUIRED',
			captureAs: 'COMPLETED',
			captureId: null,
			captureStatus: null,
			createdAt: new Date().toISOString(),
			paidOutIn: null,
		};
		store.state.paypal[order.id] = order;
		return json(201, this.#minimal(order));
	}

	#minimal(order: PayPalOrderRecord): Record<string, unknown> {
		const address = this.#deps.address();
		return {
			id: order.id,
			status: order.status,
			links: [
				{ rel: 'self', href: `${address}/v2/checkout/orders/${order.id}`, method: 'GET' },
				{ rel: 'payer-action', href: `${address}/checkoutnow?token=${order.id}`, method: 'GET' },
			],
		};
	}

	/** The order as PayPal shows it, with its capture and PayPal's own figures once captured. */
	#full(order: PayPalOrderRecord): Record<string, unknown> {
		const unit: Record<string, unknown> = {
			reference_id: order.customId,
			custom_id: order.customId,
			amount: { currency_code: order.currency, value: order.value },
		};
		if (order.captureId) {
			const gross = Number(order.value);
			const fee = this.#deps.fee();
			const paypalFee = round2((gross * fee.percent) / 100 + fee.fixed);
			const net = round2(gross - paypalFee);
			const rate = this.#deps.rates()[order.currency] ?? 80;
			unit['payments'] = {
				captures: [
					{
						id: order.captureId,
						status: order.captureStatus,
						amount: { currency_code: order.currency, value: order.value },
						custom_id: order.customId,
						final_capture: true,
						...(order.captureStatus === 'PENDING' ? { status_details: { reason: 'PENDING_REVIEW' } } : {}),
						seller_receivable_breakdown: {
							gross_amount: money(order.currency, gross),
							paypal_fee: money(order.currency, paypalFee),
							net_amount: money(order.currency, net),
							receivable_amount: money('INR', round2(net * rate)),
							exchange_rate: {
								source_currency: order.currency,
								target_currency: 'INR',
								value: String(rate),
							},
						},
					},
				],
			};
		}
		return { id: order.id, status: order.status, intent: 'CAPTURE', purchase_units: [unit] };
	}

	#getOrder(orderId: string): Answer {
		const order = this.#deps.store.state.paypal[orderId];
		return order ? json(200, this.#full(order)) : notFound();
	}

	#capture(orderId: string): Answer {
		const order = this.#deps.store.state.paypal[orderId];
		if (!order) return notFound();
		if (order.status === 'COMPLETED') return json(201, this.#full(order));
		if (order.status !== 'APPROVED') return unprocessable('ORDER_NOT_APPROVED');
		if (order.captureAs === 'DECLINED') return unprocessable('INSTRUMENT_DECLINED');
		order.status = 'COMPLETED';
		order.captureId = id('', 17);
		order.captureStatus = order.captureAs;
		this.#deps.store.log('paypal', 'captured', `${order.id} ${order.captureId} ${order.captureStatus}`);
		return json(201, this.#full(order));
	}

	#refund(captureId: string, request: Incoming): Answer {
		const store = this.#deps.store;
		const order = Object.values(store.state.paypal).find((entry) => entry.captureId === captureId);
		if (!order) return notFound();
		const requestId = request.headers['paypal-request-id'] ?? id('REQ');
		const repeat = store.state.refunds.find(
			(refund) => refund.gateway === 'paypal' && refund.reference === requestId,
		);
		if (repeat) return json(201, { id: repeat.id, status: repeat.status });
		if (order.captureStatus !== 'COMPLETED') return unprocessable('CAPTURE_NOT_COMPLETED');
		const asked = (objectOf(request.body)?.['amount'] as { value?: string } | undefined)?.value;
		const paidMinor = Math.round(Number(order.value) * 100);
		const left = paidMinor - store.refundedOn('paypal', captureId);
		const amountMinor = asked === undefined ? left : Math.round(Number(asked) * 100);
		if (!(amountMinor > 0) || amountMinor > left) return unprocessable('REFUND_AMOUNT_EXCEEDED');
		const refund = {
			gateway: 'paypal' as const,
			id: id('', 17),
			reference: requestId,
			paymentReference: captureId,
			amountMinor,
			status: 'COMPLETED',
			at: new Date().toISOString(),
		};
		store.state.refunds.push(refund);
		return json(201, { id: refund.id, status: refund.status });
	}

	/* ------------------------------------------------------------------ the payer's page */

	/** `/checkoutnow?token=…`: a planned payment ends at once, else the approval page. */
	approvalPage(request: Incoming): Answer {
		const order = this.#deps.store.state.paypal[request.query.get('token') ?? ''];
		if (!order) return page(messagePage('Error', 'This PayPal order does not exist.'));
		if (order.status !== 'PAYER_ACTION_REQUIRED') return this.#back(order, 'approve');
		const plan = this.#deps.store.takePlan('paypal', order.customId);
		if (plan) return this.decide(order.id, plan);
		return page(
			choicePage(
				'PayPal test payment',
				[`Order ${order.customId}`, `Amount ${order.currency} ${order.value}`],
				`/simulator/paypal/approve/${encodeURIComponent(order.id)}`,
				[
					{ value: 'approve', label: 'Approve' },
					{ value: 'approvePending', label: 'Approve (payment held for review)' },
					{ value: 'approveDeclined', label: 'Approve (card declined at capture)' },
					{ value: 'cancel', label: 'Cancel and return' },
					{ value: 'abandon', label: 'Close without returning' },
				],
			),
		);
	}

	/** A button on the approval page. */
	choose(orderId: string, request: Incoming): Answer {
		const outcome = formOf(request.body)['outcome'] as PayPalOutcome | undefined;
		return this.decide(orderId, { gateway: 'paypal', outcome: outcome ?? 'abandon' } as Plan);
	}

	decide(orderId: string, plan: Pick<Plan, 'outcome'>): Answer {
		const store = this.#deps.store;
		const order = store.state.paypal[orderId];
		if (!order || order.status !== 'PAYER_ACTION_REQUIRED')
			return page(messagePage('Error', 'This PayPal order is not waiting for the payer.'));
		const outcome = plan.outcome as PayPalOutcome;
		store.log('paypal', 'payer', `${order.id} ${outcome}`);
		if (outcome === 'abandon') {
			store.save();
			return page(closedPage());
		}
		if (outcome === 'cancel') {
			store.save();
			return this.#back(order, 'cancel');
		}
		order.status = 'APPROVED';
		order.captureAs =
			outcome === 'approvePending' ? 'PENDING' : outcome === 'approveDeclined' ? 'DECLINED' : 'COMPLETED';
		store.save();
		return this.#back(order, 'approve');
	}

	/** Back to the shop the way PayPal returns: `token` (PayPal's order id) and, once approved, `PayerID`. */
	#back(order: PayPalOrderRecord, how: 'approve' | 'cancel'): Answer {
		if (how === 'cancel') return seeOther(withQuery(order.cancelUrl, { token: order.id }));
		return seeOther(withQuery(order.returnUrl, { token: order.id, PayerID: 'LOCALPAYER01' }));
	}

	/** A test finishes a capture PayPal held for review: COMPLETED or DECLINED. */
	settleCapture(captureId: string, status: string): PayPalOrderRecord | null {
		const order = Object.values(this.#deps.store.state.paypal).find((entry) => entry.captureId === captureId);
		if (!order) return null;
		order.captureStatus = status;
		this.#deps.store.log('paypal', 'settleCapture', `${captureId} ${status}`);
		this.#deps.store.save();
		return order;
	}

	/* ------------------------------------------------------------------ webhooks and disputes */

	/** The API asks whether a webhook came from PayPal: yes for those this simulator sent, to this webhook id. */
	#verify(request: Incoming): Answer {
		const body = objectOf(request.body);
		const transmission = String(body?.['transmission_id'] ?? '');
		const signature = this.#deps.store.state.transmissions[transmission];
		const good =
			body?.['webhook_id'] === this.#deps.keys.webhookId &&
			!!signature &&
			signature === body?.['transmission_sig'] &&
			typeof body?.['webhook_event'] === 'object';
		return json(200, { verification_status: good ? 'SUCCESS' : 'FAILURE' });
	}

	/** Sends a webhook to the API, signed the way the simulator will vouch for; the API's HTTP status. */
	async sendWebhook(eventType: string, resource: Record<string, unknown>): Promise<{ status: number; id: string }> {
		const url = this.#deps.webhookUrl();
		if (!url) throw new Error('No PayPal webhook address is set (--paypal-webhook-url)');
		const store = this.#deps.store;
		const event = {
			id: id('WH-', 17),
			event_version: '1.0',
			create_time: new Date().toISOString(),
			resource_type: eventType.split('.')[1]?.toLowerCase() ?? 'event',
			event_type: eventType,
			summary: `Gateway simulator: ${eventType}`,
			resource,
		};
		const transmission = id('', 24);
		const signature = id('', 40);
		store.state.transmissions[transmission] = signature;
		store.log('paypal', 'webhook', `${eventType} ${event.id}`);
		store.save();
		const status = await this.#deps
			.post(url, JSON.stringify(event), 'application/json', {
				'paypal-auth-algo': 'SHA256withRSA',
				'paypal-cert-url': `${this.#deps.address()}/simulator/paypal/cert.pem`,
				'paypal-transmission-id': transmission,
				'paypal-transmission-sig': signature,
				'paypal-transmission-time': event.create_time,
			})
			.catch(() => 0);
		return { status, id: event.id };
	}

	/** The resource PayPal sends with an event about a payment or capture. */
	paymentResource(eventType: string, orderId: string): Record<string, unknown> | null {
		const order = this.#deps.store.state.paypal[orderId];
		return order ? this.resourceOf(eventType, order) : null;
	}

	resourceOf(eventType: string, order: PayPalOrderRecord): Record<string, unknown> {
		if (eventType === 'CHECKOUT.ORDER.APPROVED') return this.#full(order);
		return {
			id: order.captureId,
			status: order.captureStatus,
			custom_id: order.customId,
			amount: { currency_code: order.currency, value: order.value },
			supplementary_data: { related_ids: { order_id: order.id } },
			links: [{ rel: 'up', href: `${this.#deps.address()}/v2/checkout/orders/${order.id}`, method: 'GET' }],
		};
	}

	/** Opens a dispute (or chargeback) on a capture, as PayPal lists it and as its webhook carries it. */
	openDispute(
		captureId: string,
		value: string | null,
		reason: string,
		chargeback: boolean,
	): Record<string, unknown> | null {
		const store = this.#deps.store;
		const order = Object.values(store.state.paypal).find((entry) => entry.captureId === captureId);
		if (!order) return null;
		const dispute = {
			id: id('PP-D-', 8),
			captureId,
			currency: order.currency,
			value: value ?? order.value,
			reason,
			stage: chargeback ? ('CHARGEBACK' as const) : ('INQUIRY' as const),
			createdAt: new Date().toISOString(),
		};
		store.state.disputes.push(dispute);
		store.save();
		return this.#disputeResource(dispute.id);
	}

	#disputeResource(disputeId: string): Record<string, unknown> | null {
		const dispute = this.#deps.store.state.disputes.find((entry) => entry.id === disputeId);
		if (!dispute) return null;
		return {
			dispute_id: dispute.id,
			create_time: dispute.createdAt,
			reason: dispute.reason,
			status: 'OPEN',
			dispute_life_cycle_stage: dispute.stage,
			dispute_amount: { currency_code: dispute.currency, value: dispute.value },
			disputed_transactions: [{ seller_transaction_id: dispute.captureId }],
		};
	}

	#disputes(): Answer {
		const items = this.#deps.store.state.disputes.map((dispute) => ({
			dispute_id: dispute.id,
			create_time: dispute.createdAt,
			status: 'OPEN',
		}));
		return json(200, { items });
	}

	#dispute(disputeId: string): Answer {
		const resource = this.#disputeResource(disputeId);
		return resource ? json(200, resource) : notFound();
	}

	/* ------------------------------------------------------------------ invoicing v2 */

	#createInvoice(request: Incoming): Answer {
		const store = this.#deps.store;
		const body = objectOf(request.body);
		const detail = body?.['detail'] as { invoice_number?: string; currency_code?: string } | undefined;
		const items = body?.['items'] as Array<{ quantity?: string; unit_amount?: { value?: string } }> | undefined;
		const configuration = body?.['configuration'] as
			{ partial_payment?: { allow_partial_payment?: boolean } } | undefined;
		const number = detail?.invoice_number ?? '';
		if (!number || !detail?.currency_code) return json(400, { name: 'INVALID_REQUEST' });
		if (
			Object.values(store.state.invoices).some(
				(invoice) => invoice.gateway === 'paypal' && invoice.number === number,
			)
		)
			return unprocessable('DUPLICATE_INVOICE_NUMBER');
		const total = (items ?? []).reduce(
			(sum, item) => sum + Number(item.quantity ?? '1') * Number(item.unit_amount?.value ?? '0'),
			0,
		);
		const invoiceId = id('INV2-', 16);
		store.state.invoices[invoiceId] = {
			gateway: 'paypal',
			id: invoiceId,
			number,
			currency: detail.currency_code,
			amount: total.toFixed(2),
			partial: configuration?.partial_payment?.allow_partial_payment === true,
			status: 'DRAFT',
			payments: [],
			createdAt: new Date().toISOString(),
		};
		return json(201, { id: invoiceId, status: 'DRAFT' });
	}

	#sendInvoice(invoiceId: string): Answer {
		const invoice = this.#deps.store.state.invoices[invoiceId];
		if (!invoice || invoice.gateway !== 'paypal') return notFound();
		if (invoice.status === 'DRAFT') invoice.status = 'SENT';
		return json(202, {});
	}

	#cancelInvoice(invoiceId: string): Answer {
		const invoice = this.#deps.store.state.invoices[invoiceId];
		if (!invoice || invoice.gateway !== 'paypal') return notFound();
		if (invoice.status === 'PAID') return unprocessable('CANT_CANCEL_PAID_INVOICE');
		invoice.status = 'CANCELLED';
		return { status: 204, type: 'application/json', body: '' };
	}

	#getInvoice(invoiceId: string): Answer {
		const invoice = this.#deps.store.state.invoices[invoiceId];
		if (!invoice || invoice.gateway !== 'paypal') return notFound();
		return json(200, {
			id: invoice.id,
			status: invoice.status,
			detail: {
				invoice_number: invoice.number,
				currency_code: invoice.currency,
				metadata: { recipient_view_url: `${this.#deps.address()}/simulator/paypal/invoices/${invoice.id}` },
			},
			amount: { currency_code: invoice.currency, value: invoice.amount },
			payments: {
				transactions: invoice.payments.map((payment) => ({
					payment_id: payment.reference,
					amount: { currency_code: invoice.currency, value: payment.amount },
					payment_date: payment.at.slice(0, 10),
					method: 'PAYPAL',
				})),
			},
		});
	}

	/**
	 * The payer pays a PayPal invoice (its page's button, or a test). As on PayPal, a payer pays the whole amount unless
	 * the invoice allows part payment (ours never does: `paypal-gateway.ts` sends no `partial_payment`); a test that
	 * wants another state says so with `status` (MARKED_AS_PARTIALLY_PAID: a part payment recorded by hand in PayPal;
	 * PAYMENT_PENDING).
	 */
	payInvoice(invoiceId: string, value: string | null, status: string | null): 'paid' | 'missing' | 'wholeOnly' {
		const store = this.#deps.store;
		const invoice = store.state.invoices[invoiceId];
		if (!invoice || invoice.gateway !== 'paypal') return 'missing';
		const amount = value ?? invoice.amount;
		const short = Number(amount) < Number(invoice.amount);
		if (short && !invoice.partial && !status) return 'wholeOnly';
		invoice.payments.push({
			reference: id('PAYID-', 16),
			amount,
			status: 'COMPLETED',
			at: new Date().toISOString(),
		});
		invoice.status = status ?? (short ? 'PARTIALLY_PAID' : 'PAID');
		store.log('paypal', 'invoicePaid', invoiceId);
		store.save();
		return 'paid';
	}
}
