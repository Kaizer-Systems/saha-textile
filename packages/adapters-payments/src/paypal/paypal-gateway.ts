import { randomBytes } from 'node:crypto';

import {
	CheckoutPaymentIntent,
	Client,
	Environment,
	OrdersController,
	PaymentsController,
	PaypalExperienceUserAction,
	type CapturedPayment,
	type OAuthToken,
	type Order as PayPalOrder,
} from '@paypal/paypal-server-sdk';
import {
	istDay,
	KeptSignIns,
	PaymentGatewayError,
	type CreatedPaymentRequest,
	type CreatePaymentInput,
	type CreatePaymentRequestInput,
	type KeptSession,
	type PaymentGatewayPort,
	type PaymentIntent,
	type PaymentReport,
	type PaymentRequestPort,
	type FoundPaymentRequest,
	type PaymentRequestReach,
	type PaymentRequestStatusReport,
	type PaymentState,
	type PaymentStatusQuery,
	type RefundInput,
	type RefundRecord,
	type RefundResult,
	type SignInOutcome,
} from '@saha-textile/core-domain';

import { paymentTime } from '../payment-time';

import type { PayPalConfig } from './paypal-config';

/**
 * PayPal behind `PaymentGatewayPort` and `PaymentRequestPort` (orders brief; latest APIs as the owner
 * asked: Orders v2 through `@paypal/paypal-server-sdk` 2.5.0, Invoicing v2 and webhook checks over
 * REST because the SDK does not cover them).
 *
 * - A payment is a PayPal order (intent CAPTURE). The buyer approves on PayPal; the server captures.
 *   `fetchPaymentStatus` captures an approved order (idempotent by our attempt id), so "Check payment
 *   status" and the return page both finish a payment the buyer approved.
 * - A captured payment carries PayPal's own figures (gross, fee, net, rupees received, exchange
 *   rate) from `seller_receivable_breakdown`, kept for the books only.
 * - A payment request is a PayPal invoice: drafted, then sent by PayPal by email (PayPal sends no SMS
 *   and its wording is its own).
 * Credentials live in ES private fields, so logging this object prints none of them.
 */

type Configured = Extract<PayPalConfig, { configured: true }>;

/** What the adapter uses of the SDK's controllers (tests hand in their own). */
export interface PayPalOrdersApi {
	createOrder(args: { body: unknown; paypalRequestId?: string; prefer?: string }): Promise<{ result: PayPalOrder }>;
	getOrder(args: { id: string }): Promise<{ result: PayPalOrder }>;
	captureOrder(args: { id: string; paypalRequestId?: string; prefer?: string }): Promise<{ result: PayPalOrder }>;
}

export interface PayPalPaymentsApi {
	refundCapturedPayment(args: { captureId: string; paypalRequestId?: string; body?: unknown }): Promise<{
		result: { id?: string; status?: string };
	}>;
	/** A capture by its id, with the PayPal order it belongs to (`supplementaryData.relatedIds.orderId`). */
	getCapturedPayment(args: { captureId: string }): Promise<{
		result: { id?: string; supplementaryData?: { relatedIds?: { orderId?: string } } };
	}>;
}

/** A refund as the PayPal order lists it, read loosely: PayPal adds fields over time. */
interface PayPalRefund {
	id?: string;
	status?: string;
	customId?: string;
	amount?: { value?: string };
}

/** PayPal's refund status in the port's words; one we do not know yet is "under review", never "made". */
function refundStateOf(status: string | undefined): RefundRecord['state'] {
	if (status === 'COMPLETED') return 'completed';
	if (status === 'PENDING') return 'pending';
	if (status === 'FAILED') return 'failed';
	if (status === 'CANCELLED') return 'declined';
	return 'review';
}

export interface PayPalGatewayOptions {
	config: Configured;
	fetch?: typeof fetch;
	timeoutMs?: number;
	orders?: PayPalOrdersApi;
	payments?: PayPalPaymentsApi;
	/** Told how PayPal answered each sign-in, for the log and the health check (a status, never a key or a token). */
	onSignIn?: (outcome: SignInOutcome) => void;
}

/**
 * A sign-in made by the SDK, with the token as the SDK reads it. The SDK holds this very object until it has ended, so
 * ending a replaced or refused one makes the SDK ask for the kept one.
 */
interface SdkSession extends KeptSession {
	readonly sdkToken: OAuthToken;
}

/** A session is renewed this long before PayPal ends it. */
const SIGN_IN_MARGIN_MS = 60_000;
/** The answers that say PayPal does not take the keys; any other error is PayPal's own trouble, or too many calls. */
const REFUSED_SIGN_IN: ReadonlySet<number> = new Set([400, 401, 403]);
/** How long a token counts as good when PayPal names no end. */
const DEFAULT_TOKEN_SECONDS = 300;
/** The one PayPal account an adapter signs in to: the key its kept sign-ins are under. */
const ACCOUNT = 'paypal';

/** A token that ended long ago: the SDK refuses to call with it and asks for another one the next time. */
const endedToken = (): OAuthToken => ({ accessToken: '', tokenType: 'Bearer', expiry: BigInt(0) });

/** The HTTP status an SDK or sign-in error carries; null for a call with no answer. */
const statusOf = (error: unknown): number | null => {
	const status = (error as { statusCode?: unknown } | null)?.statusCode;
	return typeof status === 'number' ? status : null;
};

/** Minor units to PayPal's decimal string (launch currencies all have two decimals). */
export const paypalValue = (minor: number): string => (minor / 100).toFixed(2);
/**
 * PayPal's decimal string to minor units, read without float arithmetic. A missing amount is 0; one we cannot read, such
 * as "1,499.00" or "abc", is refused, so it never becomes NaN or 0 on a payment that counts as paid.
 */
function minorOf(value: string | undefined): number {
	if (value === undefined) return 0;
	const match = /^(\d{1,13})(?:\.(\d{1,2}))?$/.exec(value.trim());
	if (!match) throw new PaymentGatewayError('unreadable', 'PayPal sent an amount we cannot read');
	return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}
const numberOrNull = (value: string | undefined): number | null => (value === undefined ? null : Number(value));

function captureState(status: string | undefined): PaymentState {
	switch (status) {
		case 'COMPLETED':
			return 'captured';
		case 'PENDING':
			return 'pending';
		case 'DECLINED':
		case 'FAILED':
			return 'failed';
		case 'REFUNDED':
		case 'PARTIALLY_REFUNDED':
			return 'refunded';
		default:
			return 'review';
	}
}

/** A request body already written as JSON text (the webhook check splices PayPal's own bytes in). */
function isRawBody(body: unknown): body is { raw: string } {
	return typeof body === 'object' && body !== null && typeof (body as { raw?: unknown }).raw === 'string';
}

function firstCapture(order: PayPalOrder): CapturedPayment | null {
	return order.purchaseUnits?.[0]?.payments?.captures?.[0] ?? null;
}

export class PayPalPaymentGateway implements PaymentGatewayPort, PaymentRequestPort {
	readonly gateway = 'paypal' as const;

	readonly #config: Configured;
	readonly #fetch: typeof fetch;
	readonly #timeoutMs: number;
	readonly #orders: PayPalOrdersApi;
	readonly #payments: PayPalPaymentsApi;
	readonly #onSignIn: (outcome: SignInOutcome) => void;
	/** The adapter's own sign-in, for the REST calls the SDK does not cover. */
	readonly #restSignIn = new KeptSignIns();
	/** The SDK's sign-in: made by the SDK, kept here (see `#sdkSession`). */
	readonly #sdkSignIn = new KeptSignIns<SdkSession>();
	/** Null when the controllers were handed in: they bring their own sign-in. */
	readonly #client: Client | null;

	constructor(options: PayPalGatewayOptions) {
		this.#config = options.config;
		this.#fetch = options.fetch ?? fetch;
		this.#timeoutMs = options.timeoutMs ?? 15_000;
		this.#onSignIn = options.onSignIn ?? (() => undefined);
		if (options.orders && options.payments) {
			this.#client = null;
			this.#orders = options.orders;
			this.#payments = options.payments;
		} else {
			const client = new Client({
				clientCredentialsAuthCredentials: {
					oAuthClientId: this.#config.clientId,
					oAuthClientSecret: this.#config.clientSecret,
					// The SDK keeps the promise of its last token: one that rejects would fail every later call, without
					// PayPal being asked again, until a restart. So this one always resolves; a failed sign-in gives a token
					// that has ended, which the SDK refuses for this call and replaces on the next.
					oAuthTokenProvider: () =>
						this.#sdkSession().then(
							(session) => session.sdkToken,
							() => endedToken(),
						),
				},
				environment: this.#config.environment === 'live' ? Environment.Production : Environment.Sandbox,
				timeout: this.#timeoutMs,
			});
			this.#client = client;
			this.#orders = options.orders ?? (new OrdersController(client) as unknown as PayPalOrdersApi);
			this.#payments = options.payments ?? (new PaymentsController(client) as unknown as PayPalPaymentsApi);
		}
	}

	/** A PayPal order the buyer approves on PayPal's page; the attempt id rides as custom id. */
	async createPayment(input: CreatePaymentInput): Promise<PaymentIntent> {
		const body = {
			intent: CheckoutPaymentIntent.Capture,
			purchaseUnits: [
				{
					referenceId: input.attemptId,
					customId: input.attemptId,
					amount: { currencyCode: input.currency, value: paypalValue(input.amountMinor) },
				},
			],
			paymentSource: {
				paypal: {
					experienceContext: {
						userAction: PaypalExperienceUserAction.PayNow,
						shippingPreference: 'NO_SHIPPING',
						returnUrl: input.returnUrl,
						cancelUrl: input.cancelUrl ?? input.returnUrl,
					},
				},
			},
		};
		const result = await this.#call(() =>
			this.#orders.createOrder({ body, paypalRequestId: input.attemptId, prefer: 'return=minimal' }),
		);
		const approve = result.links?.find((link) => link.rel === 'payer-action' || link.rel === 'approve')?.href;
		if (!result.id || !approve)
			throw new PaymentGatewayError('unreadable', 'PayPal order answer could not be read');
		return {
			attemptId: input.attemptId,
			handoff: { kind: 'redirect', url: approve },
			auditRecord: {
				paypal_order_id: result.id,
				currency: input.currency,
				amount: paypalValue(input.amountMinor),
			},
		};
	}

	/** The return from PayPal: `{ attempt, token }` (our attempt id and PayPal's order id). A claim only. */
	async verifyCallback(payload: unknown): Promise<PaymentReport> {
		const body = (payload ?? {}) as Record<string, unknown>;
		const attemptId = typeof body.attempt === 'string' ? body.attempt : '';
		const orderId = typeof body.token === 'string' ? body.token : '';
		if (!/^[\w-]{1,80}$/.test(attemptId) || !/^[A-Z0-9]{5,40}$/.test(orderId)) {
			throw new PaymentGatewayError('unreadable', 'PayPal return could not be read');
		}
		return {
			gateway: this.gateway,
			attemptId,
			gatewayReference: orderId,
			state: 'pending',
			amountMinor: 0,
			currency: '',
			failureReason: null,
			auditRecord: { paypal_order_id: orderId },
		};
	}

	/**
	 * Asks PayPal about an order (`gatewayReference` = PayPal's order id, or a capture id once known).
	 * An approved order is captured here, idempotently, so an approved payment is never left behind.
	 */
	async fetchPaymentStatus(query: PaymentStatusQuery): Promise<PaymentReport | null> {
		const orderId = query.gatewayReference;
		if (!orderId) return null;
		let order = await this.#call(() => this.#orders.getOrder({ id: orderId }));
		if (order.status === 'APPROVED') {
			order = await this.#call(() =>
				this.#orders.captureOrder({
					id: orderId,
					paypalRequestId: `${query.attemptId}-capture`,
					prefer: 'return=representation',
				}),
			);
		}
		const unit = order.purchaseUnits?.[0];
		const attemptId = unit?.customId ?? query.attemptId;
		const capture = firstCapture(order);
		if (!capture) {
			const state: PaymentState = order.status === 'VOIDED' ? 'cancelled' : 'pending';
			// Made and shown to the payer, not approved: PayPal takes nothing before an approval, which is captured above.
			const opened = order.status === 'CREATED' || order.status === 'PAYER_ACTION_REQUIRED';
			return {
				gateway: this.gateway,
				attemptId,
				gatewayReference: orderId,
				state,
				amountMinor: minorOf(unit?.amount?.value),
				currency: unit?.amount?.currencyCode ?? '',
				failureReason: null,
				auditRecord: { paypal_order_id: orderId, status: String(order.status ?? '') },
				...(opened ? { onlyOpened: true as const } : {}),
			};
		}
		const breakdown = capture.sellerReceivableBreakdown;
		return {
			gateway: this.gateway,
			attemptId,
			gatewayReference: capture.id ?? orderId,
			state: captureState(capture.status),
			amountMinor: minorOf(capture.amount?.value),
			currency: capture.amount?.currencyCode ?? '',
			failureReason: capture.statusDetails?.reason ? String(capture.statusDetails.reason) : null,
			auditRecord: {
				paypal_order_id: orderId,
				capture_id: capture.id ?? '',
				status: String(capture.status ?? ''),
			},
			receivable: breakdown
				? {
						grossAmount: Number(breakdown.grossAmount.value),
						grossCurrency: breakdown.grossAmount.currencyCode,
						fee: numberOrNull(breakdown.paypalFee?.value),
						net: numberOrNull(breakdown.netAmount?.value),
						receivableINR:
							breakdown.receivableAmount?.currencyCode === 'INR'
								? Number(breakdown.receivableAmount.value)
								: null,
						exchangeRate: breakdown.exchangeRate?.value
							? {
									sourceCurrency:
										breakdown.exchangeRate.sourceCurrency ?? breakdown.grossAmount.currencyCode,
									targetCurrency: breakdown.exchangeRate.targetCurrency ?? 'INR',
									value: Number(breakdown.exchangeRate.value),
								}
							: null,
					}
				: undefined,
		};
	}

	/** Refunds a capture; our refund reference is PayPal's request id, so a retry can't refund twice. */
	async refundPayment(input: RefundInput): Promise<RefundResult> {
		try {
			const { result } = await this.#sdk(() =>
				this.#payments.refundCapturedPayment({
					captureId: input.gatewayReference,
					paypalRequestId: input.refundReference,
					// Our reference travels as the refund's custom id too, so `fetchRefunds` can name our own refunds.
					body: {
						amount: { currencyCode: input.currency, value: paypalValue(input.amountMinor) },
						customId: input.refundReference,
					},
				}),
			);
			return {
				outcome: 'accepted',
				refundReference: input.refundReference,
				refusalReason: null,
				refusalCode: null,
				auditRecord: { refund_id: result.id ?? '', status: result.status ?? '' },
			};
		} catch (error) {
			const status = statusOf(error);
			if (status === 422 || status === 400) {
				return {
					outcome: 'refused',
					refundReference: input.refundReference,
					refusalReason: 'PayPal refused the refund',
					refusalCode: String(status),
					auditRecord: { status: String(status) },
				};
			}
			throw new PaymentGatewayError('unavailable', 'PayPal refund request failed');
		}
	}

	/**
	 * Every refund on one captured payment, really asked of PayPal (audit verdict, 23 Dec 2026: RR-03). PayPal lists
	 * refunds on the order, not the capture: the capture names its order, and the order lists its refunds, each with our
	 * own reference as its custom id (null for a refund made inside PayPal itself). An empty list therefore means PayPal
	 * was asked and holds none; when PayPal cannot be asked, or its answer names no order, this throws, so an empty hand
	 * is never read as "no refund was made". A reference kept from before captures had ids is the order's own id.
	 */
	async fetchRefunds(gatewayReference: string): Promise<RefundRecord[]> {
		let orderId: string | undefined;
		try {
			const { result } = await this.#sdk(() =>
				this.#payments.getCapturedPayment({ captureId: gatewayReference }),
			);
			orderId = result.supplementaryData?.relatedIds?.orderId;
		} catch (error) {
			if (statusOf(error) !== 404)
				throw new PaymentGatewayError('unavailable', 'PayPal did not answer about the payment');
			orderId = gatewayReference;
		}
		if (!orderId) throw new PaymentGatewayError('unreadable', 'PayPal named no order for the payment');
		const order = await this.#call(() => this.#orders.getOrder({ id: orderId }));
		const refunds = (order.purchaseUnits ?? []).flatMap(
			(unit) => ((unit.payments as { refunds?: PayPalRefund[] } | undefined)?.refunds ?? []) as PayPalRefund[],
		);
		return refunds.map((refund) => ({
			refundReference: refund.customId ?? null,
			amountMinor: minorOf(refund.amount?.value),
			state: refundStateOf(refund.status),
			auditRecord: { refund_id: refund.id ?? '', status: refund.status ?? '' },
		}));
	}

	/* ------------------------------------------------------------------ invoicing v2 (REST) */

	/** PayPal cancels an invoice that was sent, and nobody can pay it after that. */
	readonly stopsRequests = true;

	/**
	 * PayPal sends its invoice by email only (a recipient's `email_address`), and takes no phone, so a mobile of any
	 * country is no help and no hindrance: a request needs an email address.
	 */
	requestReach(customer: Pick<CreatePaymentRequestInput['customer'], 'email' | 'mobile'>): PaymentRequestReach {
		return { email: !!customer.email, sms: false, needs: 'email' };
	}

	async createPaymentRequest(input: CreatePaymentRequestInput): Promise<CreatedPaymentRequest> {
		if (!input.customer.email)
			throw new PaymentGatewayError('invalid-request', 'PayPal invoices need an email address');
		// £/$ links (owner, 1 Dec): due the day the link ends, in India; PayPal keeps an invoice payable past its due
		// date, so our expiry job cancels it at the exact end.
		const due = input.validUntil
			? new Date(Date.parse(input.validUntil) + 5.5 * 3_600_000).toISOString().slice(0, 10)
			: istDay(new Date(Date.now() + input.validDays * 86_400_000));
		const invoice = (invoiceNumber: string) => ({
			detail: {
				invoice_number: invoiceNumber,
				reference: input.orderNumber,
				currency_code: input.currency,
				note: input.note ?? `Order ${input.orderNumber}`,
				payment_term: { due_date: due },
			},
			primary_recipients: [
				{ billing_info: { name: { full_name: input.customer.name }, email_address: input.customer.email } },
			],
			items: input.items.map((item) => ({
				name: item.name.slice(0, 200),
				quantity: String(item.quantity),
				unit_amount: { currency_code: input.currency, value: paypalValue(item.unitAmountMinor) },
			})),
			configuration: { allow_tip: false, tax_calculated_after_discount: true, tax_inclusive: true },
		});
		// PayPal refuses an invoice number it has seen (an earlier try whose save failed here, or the sandbox that
		// development and staging share): one more try with a short suffix, so the request isn't stuck for good.
		let invoiceNumber = input.reference;
		let draft: { id?: string };
		try {
			draft = await this.#rest<{ id?: string }>('POST', '/v2/invoicing/invoices', invoice(invoiceNumber));
		} catch (error) {
			if ((error as PaymentGatewayError).gatewayCode !== 'DUPLICATE_INVOICE_NUMBER') throw error;
			invoiceNumber = `${input.reference}-${randomBytes(3).toString('hex').slice(0, 4).toUpperCase()}`;
			draft = await this.#rest<{ id?: string }>('POST', '/v2/invoicing/invoices', invoice(invoiceNumber));
		}
		if (!draft.id) throw new PaymentGatewayError('unreadable', 'PayPal invoice answer could not be read');
		await this.#rest('POST', `/v2/invoicing/invoices/${encodeURIComponent(draft.id)}/send`, {
			send_to_recipient: true,
			send_to_invoicer: false,
		});
		const sent = await this.#rest<{ detail?: { metadata?: { recipient_view_url?: string } } }>(
			'GET',
			`/v2/invoicing/invoices/${encodeURIComponent(draft.id)}`,
		);
		const url = sent.detail?.metadata?.recipient_view_url;
		if (!url) throw new PaymentGatewayError('unreadable', 'PayPal invoice link could not be read');
		return {
			gatewayRequestId: draft.id,
			url,
			auditRecord: { invoice_id: draft.id, invoice_number: invoiceNumber },
		};
	}

	async fetchPaymentRequestStatus(gatewayRequestId: string): Promise<PaymentRequestStatusReport> {
		const invoice = await this.#rest<{
			status?: string;
			payments?: {
				transactions?: Array<{
					payment_id?: string;
					amount?: { value?: string; currency_code?: string };
					/**
					 * The moment the invoice was paid, in UTC: the answer of "Show invoice details", specification 2.13, at
					 * https://developer.paypal.com/api/invoicing/v2/invoices-get (the 2.6 file on PayPal's GitHub lacks it, so
					 * an answer without it is read by its day).
					 */
					payment_date_time?: string;
					/** The day alone, `yyyy-mm-dd`; its zone is not documented. */
					payment_date?: string;
					method?: string;
				}>;
			};
		}>('GET', `/v2/invoicing/invoices/${encodeURIComponent(gatewayRequestId)}`);
		const readAt = new Date();
		const states: Record<string, PaymentRequestStatusReport['state']> = {
			PAID: 'paid',
			MARKED_AS_PAID: 'paid',
			PARTIALLY_PAID: 'partlyPaid',
			MARKED_AS_PARTIALLY_PAID: 'partlyPaid',
			CANCELLED: 'cancelled',
			SENT: 'open',
			UNPAID: 'open',
			SCHEDULED: 'open',
			DRAFT: 'open',
			// A payment PayPal is still processing: neither paid nor open, so it is never cancelled under it.
			PAYMENT_PENDING: 'pending',
		};
		return {
			gatewayRequestId,
			state: states[invoice.status ?? ''] ?? 'unknown',
			payments: (invoice.payments?.transactions ?? [])
				.filter((row) => row.payment_id)
				.map((row) => ({
					gatewayReference: String(row.payment_id),
					amountMinor: minorOf(row.amount?.value),
					currency: row.amount?.currency_code ?? '',
					at: paymentTime(row.payment_date_time ?? row.payment_date, readAt),
					method: row.method ?? null,
				})),
			auditRecord: { invoice_id: gatewayRequestId, status: invoice.status ?? '' },
		};
	}

	/**
	 * The invoice made for our number since we asked, whose answer never came: PayPal's search by the order number, then
	 * our own number among those found (or that number with the suffix a second try adds). One still a draft was never
	 * sent, so the buyer has nothing: it does not count. An older invoice of the same number is someone else's.
	 */
	async findPaymentRequest(asked: {
		reference: string;
		orderNumber: string;
		askedAt: string;
	}): Promise<FoundPaymentRequest | null> {
		const page = await this.#rest<{
			items?: Array<{
				id?: string;
				status?: string;
				detail?: { invoice_number?: string; metadata?: { create_time?: string } };
			}>;
		}>('POST', '/v2/invoicing/search-invoices?page=1&page_size=100', { reference: asked.orderNumber });
		// PayPal's clock and ours may differ a little.
		const since = Date.parse(asked.askedAt) - 60_000;
		const found = (page.items ?? []).find(({ id, status, detail }) => {
			const number = detail?.invoice_number ?? '';
			const made = Date.parse(detail?.metadata?.create_time ?? '');
			return (
				id &&
				status !== 'DRAFT' &&
				(number === asked.reference || number.startsWith(`${asked.reference}-`)) &&
				made >= since
			);
		});
		if (!found?.id) return null;
		const sent = await this.#rest<{ detail?: { metadata?: { recipient_view_url?: string } } }>(
			'GET',
			`/v2/invoicing/invoices/${encodeURIComponent(found.id)}`,
		);
		return {
			gatewayRequestId: found.id,
			url: sent.detail?.metadata?.recipient_view_url ?? null,
			report: await this.fetchPaymentRequestStatus(found.id),
		};
	}

	async cancelPaymentRequest(gatewayRequestId: string): Promise<void> {
		await this.#rest('POST', `/v2/invoicing/invoices/${encodeURIComponent(gatewayRequestId)}/cancel`, {
			send_to_recipient: false,
			send_to_invoicer: false,
		});
	}

	/**
	 * Webhook check with PayPal (verify-webhook-signature). False when no webhook id is set or a header
	 * is missing. `rawBody` is the request body exactly as PayPal sent it: PayPal checks the signature
	 * over those bytes, so a parsed-and-re-encoded copy can fail on a harmless difference.
	 */
	async verifyWebhook(headers: Readonly<Record<string, string | undefined>>, rawBody: string): Promise<boolean> {
		if (!this.#config.webhookId) return false;
		const fields = {
			auth_algo: headers['paypal-auth-algo'],
			cert_url: headers['paypal-cert-url'],
			transmission_id: headers['paypal-transmission-id'],
			transmission_sig: headers['paypal-transmission-sig'],
			transmission_time: headers['paypal-transmission-time'],
			webhook_id: this.#config.webhookId,
		};
		if (Object.values(fields).some((value) => !value)) return false;
		try {
			JSON.parse(rawBody);
		} catch {
			return false;
		}
		const body = `${JSON.stringify(fields).slice(0, -1)},"webhook_event":${rawBody}}`;
		const answer = await this.#rest<{ verification_status?: string }>(
			'POST',
			'/v1/notifications/verify-webhook-signature',
			{ raw: body },
		);
		return answer.verification_status === 'SUCCESS';
	}

	/**
	 * Disputes on our PayPal account opened since a time (30 Nov 2026), each with its details, which name the capture it
	 * is about. Needs the app's "Customer disputes" feature; without it PayPal refuses the call (rejected).
	 */
	async listDisputes(since: string): Promise<Record<string, unknown>[]> {
		const page = await this.#rest<{ items?: Array<{ dispute_id?: string }> }>(
			'GET',
			`/v1/customer/disputes?start_time=${encodeURIComponent(since)}&page_size=50`,
		);
		const details: Record<string, unknown>[] = [];
		for (const item of page.items ?? [])
			if (item.dispute_id)
				details.push(await this.#rest('GET', `/v1/customer/disputes/${encodeURIComponent(item.dispute_id)}`));
		return details;
	}

	/* ------------------------------------------------------------------ plumbing */

	async #call<T>(work: () => Promise<{ result: T }>): Promise<T> {
		try {
			return (await this.#sdk(work)).result;
		} catch (error) {
			if (error instanceof PaymentGatewayError) throw error;
			const status = statusOf(error);
			if (status && status >= 400 && status < 500)
				throw new PaymentGatewayError('rejected', `PayPal refused the call (${status})`);
			throw new PaymentGatewayError('unavailable', 'PayPal did not answer');
		}
	}

	/**
	 * One SDK call, signed in first: a sign-in that fails is told apart from a call that fails, and the call is not made.
	 * A call answered 401 did nothing at PayPal, whose token had ended early: it signs in again and is made once more.
	 */
	async #sdk<R>(work: () => Promise<R>): Promise<R> {
		if (!this.#client) return work();
		const session = await this.#sdkSession();
		try {
			return await work();
		} catch (error) {
			if (statusOf(error) !== 401) throw error;
			session.sdkToken.expiry = BigInt(0);
			await this.#sdkSession(session.token);
			return work();
		}
	}

	/** The SDK's own sign-in (through its token manager), kept and shared like every other one. */
	#sdkSession(stale?: string): Promise<SdkSession> {
		return this.#sdkSignIn.get(
			ACCOUNT,
			async (former) => {
				let token: OAuthToken;
				try {
					token = await (this.#client as Client).clientCredentialsAuthManager.fetchToken();
				} catch (error) {
					throw this.#signInFailed(statusOf(error));
				}
				if (former) former.sdkToken.expiry = BigInt(0);
				this.#onSignIn({ result: 'signedIn' });
				const seconds = Number(token.expiresIn ?? DEFAULT_TOKEN_SECONDS);
				return { token: token.accessToken, expiresAt: Date.now() + seconds * 1000, sdkToken: token };
			},
			{ marginMs: SIGN_IN_MARGIN_MS, ...(stale === undefined ? {} : { stale }) },
		);
	}

	/** Tells how a sign-in failed, and the error its callers get: refused (the keys) or no usable answer. */
	#signInFailed(status: number | null): PaymentGatewayError {
		const refused = status !== null && REFUSED_SIGN_IN.has(status);
		this.#onSignIn({ result: refused ? 'refused' : 'unavailable', status });
		return refused
			? new PaymentGatewayError('rejected', `PayPal sign-in refused (${status})`)
			: new PaymentGatewayError(
					'unavailable',
					status === null ? 'PayPal sign-in did not answer' : `PayPal sign-in failed (${status})`,
				);
	}

	#accessToken(stale?: string): Promise<KeptSession> {
		return this.#restSignIn.get(ACCOUNT, () => this.#signIn(), {
			marginMs: SIGN_IN_MARGIN_MS,
			...(stale === undefined ? {} : { stale }),
		});
	}

	async #signIn(): Promise<KeptSession> {
		let response: Response;
		try {
			response = await this.#fetch(`${this.#config.apiBase}/v1/oauth2/token`, {
				method: 'POST',
				headers: {
					authorization: `Basic ${Buffer.from(`${this.#config.clientId}:${this.#config.clientSecret}`).toString('base64')}`,
					'content-type': 'application/x-www-form-urlencoded',
				},
				body: 'grant_type=client_credentials',
				signal: AbortSignal.timeout(this.#timeoutMs),
			});
		} catch {
			throw this.#signInFailed(null);
		}
		if (!response.ok) throw this.#signInFailed(response.status);
		const body = (await response.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
		if (!body.access_token) {
			this.#onSignIn({ result: 'unavailable', status: response.status });
			throw new PaymentGatewayError('unreadable', 'PayPal sign-in answer could not be read');
		}
		this.#onSignIn({ result: 'signedIn' });
		return {
			token: body.access_token,
			expiresAt: Date.now() + (body.expires_in ?? DEFAULT_TOKEN_SECONDS) * 1000,
		};
	}

	async #rest<T = Record<string, unknown>>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
		const { token } = await this.#accessToken();
		let response = await this.#send(token, method, path, body);
		// As in `#sdk`: a 401 did nothing at PayPal, so the call signs in again and is made once more.
		if (response.status === 401)
			response = await this.#send((await this.#accessToken(token)).token, method, path, body);
		if (!response.ok) {
			// PayPal's own reason (DUPLICATE_INVOICE_NUMBER, INVALID_PARAMETER_VALUE…), never its whole answer.
			const code = paypalIssue(await response.text().catch(() => ''));
			throw new PaymentGatewayError(
				response.status >= 500 ? 'unavailable' : 'rejected',
				`PayPal refused the call (${response.status}${code ? ` ${code}` : ''})`,
				code,
			);
		}
		const text = await response.text();
		try {
			return (text ? JSON.parse(text) : {}) as T;
		} catch {
			throw new PaymentGatewayError('unreadable', 'PayPal answer could not be read');
		}
	}

	async #send(token: string, method: 'GET' | 'POST', path: string, body: unknown): Promise<Response> {
		try {
			return await this.#fetch(`${this.#config.apiBase}${path}`, {
				method,
				headers: {
					authorization: `Bearer ${token}`,
					'content-type': 'application/json',
					prefer: 'return=representation',
				},
				body: body === undefined ? undefined : isRawBody(body) ? body.raw : JSON.stringify(body),
				signal: AbortSignal.timeout(this.#timeoutMs),
			});
		} catch {
			throw new PaymentGatewayError('unavailable', 'PayPal did not answer');
		}
	}
}

/** The reason PayPal names in a refusal: its first detail's issue, else the error's name; null when it gives none. */
function paypalIssue(text: string): string | null {
	try {
		const body = JSON.parse(text) as { name?: unknown; details?: Array<{ issue?: unknown }> };
		const issue = body.details?.[0]?.issue ?? body.name;
		return typeof issue === 'string' && /^[A-Z0-9_]{1,80}$/.test(issue) ? issue : null;
	} catch {
		return null;
	}
}
