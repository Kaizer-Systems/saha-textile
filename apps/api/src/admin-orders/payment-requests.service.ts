import { randomUUID } from 'node:crypto';

import { ConflictException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import {
	type Order,
	type OrderPayment,
	type PayPageView,
	type PaymentRequest,
	type PaymentRequestCheck,
	type PaymentRequestPreview,
	type PaymentRequestPreviewProblem,
	type PaymentRequestPreviewQuery,
	type PaymentRequestMessagePreview,
	type PaymentRequestWrite,
} from '@saha-textile/contracts';
import type { PaymentRequestStatusReport } from '@saha-textile/core-domain';
import {
	checkRequestAmount,
	expectedSettlement,
	foreignAmountFromINR,
	foreignLinkNote,
	greetingName,
	indiaDateTime,
	isRequestActive,
	messageForm,
	type NotificationPort,
	type NotificationResult,
	requestExpiry,
	requestExpiryHours,
	type OrderPaymentRepository,
	type OrderSettingsRepository,
	type PaymentRequestReach,
	type PaymentRequestRepository,
	roundMoney,
	type ShopDetailsRepository,
	smsDestination,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import { APP_CONFIG } from '../config/app-config';
import type { AppConfig } from '../config/app-config';
import { CurrencyService } from '../currency/currency.service';
import type { PaymentRequestPorts } from '../infra/payment-gateway-factory';
import {
	NOTIFICATION_PORT,
	ORDER_PAYMENT_REPOSITORY,
	ORDER_SETTINGS_REPOSITORY,
	PAYMENT_REQUEST_PORTS,
	PAYMENT_REQUEST_REPOSITORY,
	SHOP_DETAILS_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { AdminOrdersService, type Actor } from './admin-orders.service';
import { BooksPostingService } from '../ledger/books-posting';
import { PaymentRoutingService } from '../fx/payment-routing.service';
import { noticeItems, noticeMoney, OrderNoticesService } from './order-notices.service';
import { hashPayToken, payLinkToSend, PayLinks } from './pay-links';

export { hashPayToken };
const minor = (amount: number): number => Math.round(amount * 100);
/** How the link's gateway takes the money, in the shop checkout's own words, for the email's "Pay with …". */
const PAYS_BY: Readonly<Record<PaymentRequest['gateway'], string>> = {
	ccavenue: 'card, UPI or net banking',
	paypal: 'PayPal balance or card',
};
/** Who acts when the expiry job records or ends a link. */
const SYSTEM: Actor = { id: null, name: 'System' };
/**
 * How long one copy holds the right to cancel a request at its gateway (`claimCancel`, database clock): well past the
 * gateway's own 15 s answer limit, short enough that a copy which stopped mid-cancel holds nobody up for long.
 */
export const PAYMENT_REQUEST_CANCEL_CLAIM_MS = 60_000;

/**
 * What the expiry job does with a link at its end (owner, 1 Dec): paid (recorded), cancelled at the gateway then ended,
 * ended, or left to be asked again next pass.
 */
export type LinkEnd = 'paid' | 'cancelled' | 'expired' | 'waiting';

/**
 * Payment requests (brief pl01–pl05, pr01–pr03, oo07; owner messages 16 and 18): the gateway sends
 * its own request (CCAvenue Quick Invoice by email and SMS, PayPal Invoicing by email) for no more
 * than is due; ₹ goes to the INR gateway and any other currency to PayPal, each request priced at
 * that day's rate with the markup (K10). Beside it, our forwarding link sahatextile.com/pay/<token>
 * (K1) always points at the order's current request. Check payment status asks the gateway and
 * records each captured payment once; a new request replaces and cancels the old one.
 *
 * Our link is never stored. Its token is worked out from the request's id with a server key (`PayLinks`), the
 * database holds only the token's hash, and every answer to staff here carries the link built again (`ourUrl`).
 * The link and its token are never written to the order's history, the audit trail or a log.
 */
/**
 * Why a gateway can deliver its own request to nobody, by what it needs (`PaymentRequestPort.requestReach`, owner,
 * 24 Dec 2026). We send neither gateway a phone for the payment itself; only CCAvenue's own SMS needs one.
 */
const UNREACHED: Readonly<Record<PaymentRequestReach['needs'], 'needs_email' | 'needs_email_or_indian_mobile'>> = {
	email: 'needs_email',
	emailOrIndianMobile: 'needs_email_or_indian_mobile',
};

const UNREACHED_WORDS: Readonly<Record<'needs_email' | 'needs_email_or_indian_mobile', string>> = {
	needs_email: 'This gateway sends its request by email only; the billing contact has no email address',
	needs_email_or_indian_mobile:
		'This gateway sends its request by email, or by SMS to an Indian mobile only; the billing contact has neither',
};

/** A request the gateway has made and nothing is saved of yet, the order it is for, and the open ones it replaces. */
export interface AskedPaymentRequest {
	request: PaymentRequest;
	order: Order;
	replaces: PaymentRequest[];
}

@Injectable()
export class PaymentRequestsService {
	constructor(
		private readonly orders: AdminOrdersService,
		private readonly numbers: DocumentNumbersService,
		private readonly currency: CurrencyService,
		@Inject(PAYMENT_REQUEST_REPOSITORY) private readonly requests: PaymentRequestRepository,
		@Inject(ORDER_PAYMENT_REPOSITORY) private readonly payments: OrderPaymentRepository,
		@Inject(ORDER_SETTINGS_REPOSITORY) private readonly settings: OrderSettingsRepository,
		@Inject(SHOP_DETAILS_REPOSITORY) private readonly shop: ShopDetailsRepository,
		@Inject(PAYMENT_REQUEST_PORTS) private readonly ports: PaymentRequestPorts,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(APP_CONFIG) private readonly config: AppConfig,
		@Inject(NOTIFICATION_PORT) private readonly notifications: NotificationPort,
		@Optional() @Inject(OrderNoticesService) private readonly notices: OrderNoticesService | null = null,
		/** Received payments in the books, inline (Postings and Convert brief P1); last so older callers keep working. */
		@Optional() @Inject(BooksPostingService) private readonly books: BooksPostingService | null = null,
		/** Brief 26 revision 8 (R8-D2): the gateways' agreed charges; last, as it is optional. */
		@Optional()
		@Inject(PaymentRoutingService)
		private readonly routing: Pick<PaymentRoutingService, 'current' | 'feeGstRate'> | null = null,
	) {}

	/**
	 * Our links, worked out from each request's id (see `PayLinks`). Made from the configuration each time it is
	 * asked for: nothing is kept between calls.
	 */
	private get links(): PayLinks {
		return new PayLinks(this.config);
	}

	/**
	 * What a request would be if sent now (oo07, pl05): the gateway the currency picks, today's rate
	 * with the markup, who the gateway sends it to, and why it can't go, the same checks `create` makes.
	 */
	async preview(orderId: string, query: PaymentRequestPreviewQuery): Promise<PaymentRequestPreview> {
		const order = await this.orders.get(orderId);
		const settings = await this.settings.get();
		const enabled = await this.currency.listEnabled();
		const currencies = enabled
			.map((row) => ({
				code: row.code,
				symbol: row.symbol,
				gateway: row.code === 'INR' ? ('ccavenue' as const) : ('paypal' as const),
			}))
			.map((row) => ({ ...row, ready: this.ports.has(row.gateway) }))
			.sort((a, b) => (a.code === 'INR' ? -1 : b.code === 'INR' ? 1 : a.code.localeCompare(b.code)));
		const code = query.currency.toUpperCase();
		const gateway = code === 'INR' ? 'ccavenue' : 'paypal';
		const dueINR = order.balance?.dueINR ?? 0;
		const amountINR = query.amountINR ?? dueINR;
		const contact = this.contactOf(order);
		const mobile = contact.mobile ? `+${contact.mobile.countryCallingCode} ${contact.mobile.number}` : null;
		const known = enabled.some((row) => row.code === code);
		const port = this.ports.get(gateway);
		const reach = port?.requestReach(contact) ?? null;
		let problem: PaymentRequestPreviewProblem | null = null;
		if (!settings.adminPaymentMethods.paymentLink) problem = 'method_off';
		else if (!order.balance || dueINR <= 0) problem = 'nothing_due';
		else if (!known) problem = 'currency_unknown';
		else if (!reach) problem = 'gateway_not_configured';
		else if (!contact.email && !contact.mobile) problem = 'no_contact';
		else if (!reach.email && !reach.sms) problem = UNREACHED[reach.needs];
		else {
			// The whole-rupee rule (owner, 19 Dec 2026): a part amount is whole rupees; all that is due goes as it is.
			const refusal = checkRequestAmount(order.balance, amountINR);
			if (refusal) problem = refusal === 'wholeRupees' ? 'whole_rupees' : 'more_than_due';
		}
		const conversion = known && amountINR > 0 ? await this.currency.convert(amountINR, code) : null;
		return {
			dueINR,
			amountINR,
			currency: code,
			gateway,
			amount: conversion?.amount ?? 0,
			rateFromINR: conversion?.rateFromINR ?? null,
			markupPercent: conversion?.markupPercent ?? 0,
			sendTo: { email: contact.email, mobile },
			// Our own SMS carries our own link (sahatextile.com/pay/…) to a mobile in any country (owner, 24 Dec 2026).
			smsReachable: smsDestination(mobile) !== null,
			gatewaySms: reach?.sms ?? false,
			validDays: settings.paymentLinkDays,
			foreignLinkHours: settings.foreignLinkHours,
			currencies,
			problem,
		};
	}

	/**
	 * Requests a payment online: the gateway's request, saved in the place of the one open before it. The answer carries
	 * our link (`ourUrl`), which is not stored. When the save is refused (the order changed meanwhile) the gateway's new
	 * request is stopped too, so no link stays that the order knows nothing of.
	 */
	async create(orderId: string, input: PaymentRequestWrite, actor: Actor, now = new Date()): Promise<PaymentRequest> {
		const asked = await this.ask(orderId, input, actor, now);
		try {
			await this.transactions.withTransaction((context) =>
				this.keep(asked, asked.order, input.revision, actor, now, context),
			);
		} catch (error) {
			await this.stopAtGateway([asked.request]);
			throw error;
		}
		await this.stopAtGateway(asked.replaces);
		return this.links.withLink(asked.request);
	}

	/**
	 * Asks the gateway for a request, without saving anything: the caller saves it with `keep` in its own transaction, or
	 * stops it with `stopAtGateway`. A £ or $ request is one price for the store's `foreignLinkHours` (owner, 1 Dec),
	 * whatever `validDays` says; a rupee one lasts its days. `from`: the link a wallet part-pay leaves a rest of (Q2 A):
	 * the rest keeps that link's price, with its own hours.
	 */
	async ask(
		orderId: string,
		input: Omit<PaymentRequestWrite, 'revision'>,
		actor: Actor,
		now: Date,
		from: Pick<PaymentRequest, 'currency' | 'rateFromINR' | 'markupPercent'> | null = null,
	): Promise<AskedPaymentRequest> {
		const order = await this.orders.get(orderId);
		const settings = await this.settings.get();
		if (!settings.adminPaymentMethods.paymentLink) {
			throw new ConflictException(codedRefusal('method_off', 'Payment links are switched off', 'currency'));
		}
		if (!order.balance)
			throw new ConflictException(codedRefusal('nothing_due', 'Nothing is due on this order', 'amountINR'));
		// A request made for the rest of another (`from`: a wallet part-payment on the pay page) keeps that link's own
		// figures; one staff type is whole rupees unless it asks for all that is due (the whole-rupee rule).
		const refusal = checkRequestAmount(order.balance, input.amountINR, from === null);
		if (refusal) {
			throw new ConflictException(
				refusal === 'wholeRupees'
					? codedRefusal('whole_rupees', 'Ask for whole rupees, or for all that is due', 'amountINR', {
							dueINR: order.balance.dueINR,
						})
					: codedRefusal(
							refusal === 'nothingDue' ? 'nothing_due' : 'more_than_due',
							'Ask for no more than is due',
							'amountINR',
							{
								dueINR: order.balance.dueINR,
							},
						),
			);
		}
		const gateway = input.currency.toUpperCase() === 'INR' ? 'ccavenue' : 'paypal';
		const port = this.ports.get(gateway);
		if (!port) {
			throw new ConflictException(
				codedRefusal('gateway_not_configured', 'That gateway is not set up', 'currency', { gateway }),
			);
		}
		const contact = this.contactOf(order);
		if (!contact.email && !contact.mobile) {
			throw new ConflictException(
				codedRefusal('no_contact', 'The billing contact has no email or mobile', 'currency'),
			);
		}
		// A request the gateway can deliver to nobody is refused here, before the gateway is asked (owner, 24 Dec 2026).
		const reach = port.requestReach(contact);
		if (!reach.email && !reach.sms) {
			const code = UNREACHED[reach.needs];
			throw new ConflictException(codedRefusal(code, UNREACHED_WORDS[code], 'currency'));
		}
		const conversion =
			from && gateway === 'paypal' && from.currency === input.currency.toUpperCase()
				? {
						currency: from.currency,
						rateFromINR: from.rateFromINR,
						markupPercent: from.markupPercent,
						amount: foreignAmountFromINR(input.amountINR, from.rateFromINR, from.markupPercent),
					}
				: await this.currency.convert(input.amountINR, input.currency);
		const existing = await this.requests.listByOrder(orderId);
		const number = await this.numbers.childNumber('paymentRequest', order.orderNumber, existing.length + 1);
		const hours = gateway === 'paypal' ? settings.foreignLinkHours : null;
		const validDays = hours ? Math.ceil(hours / 24) : (input.validDays ?? settings.paymentLinkDays);
		const expiresAt = hours ? requestExpiryHours(now, hours) : requestExpiry(now, validDays);
		const created = await port.createPaymentRequest({
			reference: number,
			orderNumber: order.orderNumber,
			currency: conversion.currency,
			amountMinor: minor(conversion.amount),
			customer: { name: contact.name, email: contact.email, mobile: contact.mobile },
			validDays,
			...(hours ? { validUntil: expiresAt, note: foreignLinkNote(order.orderNumber, hours, expiresAt) } : {}),
			emailSubject: `Pay for your Saha Textile order ${order.orderNumber}`,
			smsText: null,
			items: [{ name: `Order ${order.orderNumber}`, quantity: 1, unitAmountMinor: minor(conversion.amount) }],
		});
		const at = now.toISOString();
		const id = `req_${randomUUID()}`;
		const request: PaymentRequest = {
			id,
			orderId,
			number,
			gateway,
			currency: conversion.currency,
			amount: conversion.amount,
			amountINR: input.amountINR,
			rateFromINR: conversion.rateFromINR,
			markupPercent: conversion.markupPercent,
			gatewayRequestId: created.gatewayRequestId,
			gatewayUrl: created.url,
			// Only the hash of the link's token is kept; the token is worked out from the id whenever the link is needed.
			tokenHash: hashPayToken(this.links.token(id)),
			ourUrl: null,
			sentTo: {
				email: contact.email,
				mobile: contact.mobile ? `+${contact.mobile.countryCallingCode} ${contact.mobile.number}` : null,
			},
			expiresAt,
			status: 'active',
			attempts: [],
			sends: [],
			replacedBy: null,
			lastCheckedAt: null,
			createdBy: actor.id ?? 'unknown',
			createdAt: at,
		};
		return { request, order, replaces: existing.filter((row) => isRequestActive(row, now)) };
	}

	/**
	 * Saves a request the gateway has made (`ask`) in the caller's transaction, in the place of those still open, and
	 * settles the order again. One that ended meanwhile (paid, or cancelled) keeps its own end.
	 */
	async keep(
		asked: Pick<AskedPaymentRequest, 'request' | 'replaces'>,
		order: Order,
		revision: number,
		actor: Actor,
		now: Date,
		context: TransactionContext,
	): Promise<Order> {
		const { request, replaces } = asked;
		for (const old of replaces)
			await this.requests.endActive(old.id, { status: 'replaced', replacedBy: request.id }, context);
		await this.requests.save(request, context);
		return this.orders.settle(order, revision, actor, now.toISOString(), context, {
			kind: 'paymentRequest',
			detail: {
				number: request.number,
				gateway: request.gateway,
				amountINR: request.amountINR,
				currency: request.currency,
			},
		});
	}

	/** Our request ended, so the gateway's own stops working too; one it can't stop is left to expire by itself. */
	async stopAtGateway(requests: readonly Pick<PaymentRequest, 'gateway' | 'gatewayRequestId'>[]): Promise<void> {
		for (const { gateway, gatewayRequestId } of requests) {
			if (!gatewayRequestId) continue;
			await this.ports
				.get(gateway)
				?.cancelPaymentRequest(gatewayRequestId)
				.catch(() => undefined);
		}
	}

	/** Check payment status (pl02, pl03): records each captured payment once, then the order is settled again. */
	async check(orderId: string, requestId: string, actor: Actor, now = new Date()): Promise<PaymentRequestCheck> {
		const request = await this.requestOf(orderId, requestId);
		const port = this.ports.get(request.gateway);
		if (!port || !request.gatewayRequestId) {
			throw new ConflictException(
				codedRefusal('gateway_not_configured', 'That gateway is not set up', 'requestId'),
			);
		}
		const report = await port.fetchPaymentRequestStatus(request.gatewayRequestId);
		const recorded = await this.apply(orderId, request, report, actor, now);
		return {
			request: this.links.withLink(await this.requestOf(orderId, requestId)),
			recorded: recorded !== null,
			payment: recorded,
		};
	}

	/**
	 * What the gateway reported, applied: each captured payment recorded once, the request's state, and the order
	 * settled again with its messages. Shared by Check payment status and the expiry job. Returns the payment recorded,
	 * or null.
	 */
	private async apply(
		orderId: string,
		request: PaymentRequest,
		report: PaymentRequestStatusReport,
		actor: Actor,
		now: Date,
	): Promise<OrderPayment | null> {
		const at = now.toISOString();
		let recorded: OrderPayment | null = null;
		let changed: { before: Order; after: Order; receipt: string[] } | null = null;
		await this.transactions.withTransaction(async (context) => {
			for (const paid of report.payments) {
				if (await this.payments.findByGatewayReference(request.gateway, paid.gatewayReference)) continue;
				const share = request.amount > 0 ? paid.amountMinor / 100 / request.amount : 0;
				const amountINR = roundMoney(request.amountINR * share);
				const gateway = {
					id: request.gateway,
					attemptId: request.gatewayRequestId as string,
					reference: paid.gatewayReference,
					requestId: request.id,
				};
				// Brief 26 revision 8 (R8-D2): the agreed charge, card when the way of paying isn't known.
				const agreed = (await this.routing?.current())?.expectedCharges ?? {};
				const paymentId = `pay_${randomUUID()}`;
				const payment: OrderPayment = {
					id: paymentId,
					orderId,
					method: 'gateway',
					state: 'received',
					amountINR,
					currency: paid.currency,
					amount: paid.amountMinor / 100,
					reference: paid.gatewayReference,
					gateway,
					paypal: null,
					expected: expectedSettlement(
						{ amountINR, gateway, paypal: null },
						agreed,
						'card',
						(await this.routing?.feeGstRate(paid.at.slice(0, 10))) ?? null,
					),
					collector: null,
					collectedBy: null,
					receivedOn: paid.at.slice(0, 10),
					// N4: a receipt voucher while the order has no tax invoice (an advance), a money receipt after; a voucher
					// is counted by the GST registration of the place the order ships from, else the home registration.
					receiptNumber: await this.numbers.issue(
						{ money: 'order', orderId },
						{
							date: now,
							locationId: (await this.orders.get(orderId)).shipsFromLocationId ?? null,
							holder: { kind: 'payment', id: paymentId },
							by: actor.id,
						},
						context,
					),
					note: null,
					proofMediaId: null,
					recordedBy: actor.id,
					recordedAt: at,
				};
				await this.payments.save(payment, context);
				await this.books?.paymentReceived(payment, await this.orders.get(orderId), context, actor.id);
				recorded = payment;
			}
			const status: PaymentRequest['status'] =
				report.state === 'paid'
					? 'paid'
					: report.state === 'cancelled'
						? 'cancelled'
						: report.state === 'expired'
							? 'expired'
							: request.status;
			await this.requests.save(
				{
					...request,
					status,
					lastCheckedAt: at,
					attempts: [
						...request.attempts,
						...report.payments.map((paid) => ({
							at: paid.at,
							state: 'captured' as const,
							method: paid.method,
							reason: null,
							gatewayReference: paid.gatewayReference,
						})),
					],
				},
				context,
			);
			if (recorded) {
				const order = await this.orders.get(orderId);
				const receipt = order.status !== 'awaiting_payment' ? ['payment_receipt'] : [];
				const saved = await this.orders.settle(order, order.revision, actor, at, context, {
					kind: 'payment',
					messages: this.notices?.plan(order, receipt) ?? [],
					detail: {
						gateway: request.gateway,
						reference: (recorded as OrderPayment).reference,
						amountINR: (recorded as OrderPayment).amountINR,
						requestAt: request.createdAt,
					},
				});
				changed = { before: order, after: saved, receipt };
			}
		});
		// pl02: once saved, the payment that placed the order sends Order confirmed; a payment on an
		// order already placed (a part payment on an open order) sends its receipt.
		if (changed && recorded) {
			const { before, after, receipt } = changed as { before: Order; after: Order; receipt: string[] };
			const payment = recorded as OrderPayment;
			await this.orders.tell(before, after);
			if (receipt.length) await this.notices?.send(after, receipt, { payment }, payment.id);
		}
		return recorded;
	}

	/**
	 * £/$ links at their end (owner, 1 Dec; the expiry job, every minute): PayPal is asked once. Paid, the payment is
	 * recorded as Check payment status records it. Open, PayPal's request is cancelled without an email and the link
	 * ends. A payment PayPal is still processing, a state it can't read, or PayPal not answering: the link waits and is
	 * asked again next pass (`lastCheckedAt` moves it to the back of the queue). A payment that lands later is still
	 * recorded, never refused. A gateway with no request of its own just ends.
	 */
	async closeAtEnd(request: PaymentRequest, now = new Date()): Promise<LinkEnd> {
		const port = this.ports.get(request.gateway);
		const id = request.gatewayRequestId;
		if (!port || !id) return 'expired';
		const wait = async (): Promise<LinkEnd> => {
			await this.requests.save({ ...request, lastCheckedAt: now.toISOString() });
			return 'waiting';
		};
		let report: PaymentRequestStatusReport;
		try {
			report = await port.fetchPaymentRequestStatus(id);
		} catch {
			return wait();
		}
		if (report.state === 'paid' || report.payments.length) {
			await this.apply(request.orderId, request, report, SYSTEM, now);
			return report.state === 'paid' ? 'paid' : 'waiting';
		}
		if (report.state === 'cancelled' || report.state === 'expired') return 'expired';
		if (report.state !== 'open') return wait();
		try {
			await port.cancelPaymentRequest(id);
		} catch {
			return wait();
		}
		return 'cancelled';
	}

	/**
	 * Cancels a live request at its gateway, then here. The request is claimed first, so the same cancel sent to two API
	 * copies at once calls the gateway once (B1b's race test, 19 Dec 2026): the copy that loses the claim answers as for
	 * a request that is no longer active. The claim is given back at the end either way: a cancel that did not go through
	 * leaves the request active for staff to try again.
	 */
	async cancel(orderId: string, requestId: string, actor: Actor, now = new Date()): Promise<PaymentRequest> {
		const notActive = () =>
			new ConflictException(codedRefusal('request_not_active', 'That request is not active', 'requestId'));
		const found = await this.requestOf(orderId, requestId);
		if (!isRequestActive(found, now)) throw notActive();
		const holder = `cancel_${randomUUID()}`;
		const request = await this.requests.claimCancel(found.id, holder, PAYMENT_REQUEST_CANCEL_CLAIM_MS);
		if (!request) throw notActive();
		try {
			if (request.gatewayRequestId)
				await this.ports.get(request.gateway)?.cancelPaymentRequest(request.gatewayRequestId);
			const order = await this.orders.get(orderId);
			const at = now.toISOString();
			await this.transactions.withTransaction(async (context) => {
				await this.requests.save({ ...request, status: 'cancelled' }, context);
				await this.orders.settle(order, order.revision, actor, at, context, {
					kind: 'paymentRequest',
					detail: { number: request.number, cancelled: true },
				});
			});
		} finally {
			await this.requests.releaseCancel(request.id, holder);
		}
		return this.links.withLink(await this.requestOf(orderId, requestId));
	}

	/**
	 * A request is never for more than is due: once the order owes less than its live request asks (pieces cancelled, a
	 * split's extra charge dropped, delivery charges brief SC6), that request is cancelled; staff can ask again for what
	 * is still due. Null when nothing needed cancelling.
	 */
	async cancelBeyondDue(orderId: string, actor: Actor, now = new Date()): Promise<PaymentRequest | null> {
		const order = await this.orders.get(orderId);
		const live = (await this.requests.listByOrder(orderId)).find((request) => isRequestActive(request, now));
		if (!live || live.amountINR <= (order.balance?.dueINR ?? 0)) return null;
		return this.cancel(orderId, live.id, actor, now);
	}

	/** The shop's pay page (shop10, shop11): our link always shows the order's current request. */
	async payPage(token: string, now = new Date()): Promise<PayPageView> {
		const found = await this.requests.findByTokenHash(hashPayToken(token));
		if (!found) throw new NotFoundException('That payment link does not exist');
		const all = await this.requests.listByOrder(found.orderId);
		const current = all.find((row) => isRequestActive(row, now)) ?? found;
		const order = await this.orders.get(found.orderId);
		if (order.paymentStatus === 'paid' || order.paymentStatus === 'paid_ahead' || current.status === 'paid') {
			return { state: 'paid', orderNumber: order.orderNumber };
		}
		if (isRequestActive(current, now) && current.gatewayUrl) {
			return {
				state: 'payable',
				orderNumber: order.orderNumber,
				currency: current.currency,
				amount: current.amount,
				items: order.lines.map((line) => ({ title: line.title.en, quantity: line.quantity, imageUrl: null })),
				deliveryCity: order.addresses?.delivery.city ?? null,
				deliveryCountry: order.addresses?.delivery.countryCode ?? order.addresses?.delivery.country ?? null,
				expiresAt: current.expiresAt,
				lifeHours:
					current.currency === 'INR'
						? null
						: Math.round((Date.parse(current.expiresAt) - Date.parse(current.createdAt)) / 3_600_000),
				payUrl: current.gatewayUrl,
			};
		}
		const shop = await this.shop.get();
		return {
			state: 'expired',
			orderNumber: order.orderNumber,
			contactPhone: shop?.phone || null,
			contactEmail: shop?.email || null,
		};
	}

	/**
	 * The requests of an order as its own staff read them: each with our link built again. A request whose link can
	 * no longer be built shows none until it is sent again (see `payLinkToSend`).
	 */
	withLinks(requests: readonly PaymentRequest[]): PaymentRequest[] {
		const links = this.links;
		return requests.map((request) => links.withLink(request));
	}

	/**
	 * pr01, pr02: the exact message before Send as SMS / Send as email. Our SMS goes to a mobile in any country (owner,
	 * 24 Dec 2026: "the payment link SMS, which is our own domain thing, that could be sent anywhere"), whatever gateway
	 * the link pays through; a number that cannot take an SMS counts as no mobile. Either channel can be switched off on
	 * Settings › Communications. The link shown is the one the send will carry: a request whose link cannot be built
	 * again shows the new one it is given when sent.
	 */
	async messagePreview(
		orderId: string,
		requestId: string,
		channel: 'sms' | 'email',
	): Promise<PaymentRequestMessagePreview> {
		const request = await this.requestOf(orderId, requestId);
		const order = await this.orders.get(orderId);
		const to = channel === 'sms' ? request.sentTo.mobile : request.sentTo.email;
		let unavailable: PaymentRequestMessagePreview['unavailable'] = null;
		if (channel === 'sms' && !smsDestination(to)) unavailable = 'no_mobile';
		else if (channel === 'email' && !to) unavailable = 'no_email';
		else if (!(await this.notifications.isChannelEnabled(channel, 'transactional'))) {
			unavailable = channel === 'sms' ? 'sms_off' : 'email_off';
		}
		const links = this.links;
		const link = links.linkOf(request) ?? links.fresh(request.id) ?? '';
		const text =
			channel === 'sms'
				? `Saha Textile: please pay for your order ${messageForm(order.orderNumber)} here: ${link} Thank you for shopping with us.`
				: `Pay for your Saha Textile order ${order.orderNumber}`;
		return { channel, to, unavailable, text };
	}

	/** Sends our own message about a request, only because staff pressed the button (never automatic). */
	async sendMessage(
		orderId: string,
		requestId: string,
		channel: 'sms' | 'email',
		actor: Actor,
		now = new Date(),
	): Promise<{ request: PaymentRequest; status: NotificationResult['status'] }> {
		const found = await this.requestOf(orderId, requestId);
		const ended = () =>
			new ConflictException(
				codedRefusal('request_not_active', 'This request has ended; request payment again first', 'requestId'),
			);
		if (!isRequestActive(found, now)) throw ended();
		const preview = await this.messagePreview(orderId, requestId, channel);
		if (preview.unavailable) {
			throw new ConflictException(
				codedRefusal('message_unavailable', 'This message can’t be sent', 'channel', {
					reason: preview.unavailable,
				}),
			);
		}
		// messagePreview names a reason whenever there is nowhere to send to, so `to` is set from here.
		const destination = String(preview.to);
		// The link the message carries. A request whose link cannot be built again is given its new token here, before
		// anything is sent, and is read again as stored, so what is saved below never brings the old hash back.
		const links = this.links;
		const { request, link } = await payLinkToSend(links, this.requests, found);
		if (!isRequestActive(request, now)) throw ended();
		const order = await this.orders.get(orderId);
		const result = await this.notifications.send({
			channel,
			category: 'transactional',
			templateKey: 'order_payment_link',
			destination,
			variables: {
				// "Hello Ananya": the first name, as the template's note asks.
				name: greetingName(order.buyer?.name),
				order_number: channel === 'sms' ? messageForm(order.orderNumber) : order.orderNumber,
				// What the link asks, in its own currency, and its end in India time, named (as the pay page writes it).
				total: noticeMoney(request.amount, request.currency),
				pay_url: link ?? '',
				valid_until: `${indiaDateTime(request.expiresAt)} India time`,
				// The email also lists the order (template order_payment_link): its items, subtotal and shipping as the
				// order holds them, in the order's currency, and how the link's gateway takes the money. The SMS has no
				// room for them. Copied values, kept as issued on purpose: a sent email keeps the order as it was then.
				...(channel === 'email'
					? {
							items: noticeItems(order),
							subtotal: noticeMoney(order.subtotalPaid, order.currency),
							shipping: noticeMoney(
								order.shipping?.value ?? 0,
								order.shipping?.currency ?? order.currency,
							),
							pays_by: PAYS_BY[request.gateway],
						}
					: {}),
			},
			...(order.userId ? { userId: order.userId } : {}),
			idempotencyKey: `${request.id}:${channel}:${request.sends.length + 1}`,
		});
		const at = now.toISOString();
		const sent: PaymentRequest = {
			...request,
			sends: [...request.sends, { channel, to: destination, at, by: actor.id ?? 'unknown' }],
		};
		await this.transactions.withTransaction(async (context) => {
			await this.requests.save(sent, context);
			const fresh = await this.orders.get(orderId);
			await this.orders.settle(fresh, fresh.revision, actor, at, context, {
				kind: 'message',
				messages: [{ channel, template: 'order_payment_link' }],
				detail: { number: request.number, status: result.status },
			});
		});
		return { request: links.withLink(sent), status: result.status };
	}

	private async requestOf(orderId: string, requestId: string): Promise<PaymentRequest> {
		const request = await this.requests.findById(requestId);
		if (!request || request.orderId !== orderId) {
			throw new NotFoundException(codedRefusal('request_missing', 'That request does not exist', 'requestId'));
		}
		return request;
	}

	/** The billing contact: the request goes to the actual billing address's phone and email (owner, message 16). */
	private contactOf(order: Order) {
		const billing = order.addresses?.billing;
		return {
			name: billing?.fullName ?? order.buyer?.name ?? '',
			email: order.buyer?.email ?? null,
			mobile: billing?.mobile ?? order.buyer?.mobile ?? null,
		};
	}
}
