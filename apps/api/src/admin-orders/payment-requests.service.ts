import { createHash, randomUUID } from 'node:crypto';

import {
	ConflictException,
	HttpException,
	Inject,
	Injectable,
	Logger,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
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
	type RefundVoucher,
} from '@saha-textile/contracts';
import type {
	CreatedPaymentRequest,
	FoundPaymentRequest,
	PaymentRequestPort,
	PaymentRequestStatusReport,
} from '@saha-textile/core-domain';
import {
	checkRequestAmount,
	expectedSettlement,
	foreignAmountFromINR,
	foreignLinkNote,
	greetingName,
	indiaDateTime,
	isRequestActive,
	istDay,
	messageForm,
	orderNoticeKey,
	nextRequestAsk,
	type NotificationPort,
	type NotificationResult,
	orderRate,
	requestExpiry,
	requestExpiryHours,
	type OrderPaymentRepository,
	type OrderSettingsRepository,
	PaymentGatewayError,
	type PaymentRequestReach,
	type PaymentRequestRepository,
	refundsToWallet,
	REQUEST_MAKING_ASK_MS,
	REQUEST_MAKING_GIVE_UP_MS,
	roundMoney,
	type ShipmentRepository,
	type ShopDetailsRepository,
	smsDestination,
	type TransactionContext,
	type TransactionManagerPort,
	type WaitingMessage,
} from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import { APP_CONFIG } from '../config/app-config';
import type { AppConfig } from '../config/app-config';
import type { PaymentRequestPorts } from '../infra/payment-gateway-factory';
import {
	NOTIFICATION_PORT,
	ORDER_PAYMENT_REPOSITORY,
	ORDER_SETTINGS_REPOSITORY,
	PAYMENT_REQUEST_PORTS,
	PAYMENT_REQUEST_REPOSITORY,
	SHIPMENT_REPOSITORY,
	SHOP_DETAILS_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { OrderPictures } from '../orders/order-pictures';
import { AdminOrdersService, type Actor } from './admin-orders.service';
import { BooksPostingService } from '../ledger/books-posting';
import { PaymentRoutingService } from '../fx/payment-routing.service';
import { addingOnce } from '../common/once/adding-once';
import {
	type WaitingList,
	type WaitingMessageOutcome,
	WaitingMessages,
	withoutWaiting,
} from '../infra/waiting-messages';
import { noticeItems, noticeMoney, noticeWaitingId, OrderNoticesService } from './order-notices.service';
import { hashPayToken, payLinkToSend, PayLinks } from './pay-links';
import { paymentLinkRows } from './payment-link-email';

export { hashPayToken };
const minor = (amount: number): number => Math.round(amount * 100);
/** The gateway a currency's payments go through: ₹ → the INR gateway, any other → PayPal. */
const gatewayOf = (currency: string): PaymentRequest['gateway'] => (currency === 'INR' ? 'ccavenue' : 'paypal');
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

const beingMade = () =>
	new ConflictException(
		codedRefusal(
			'request_being_made',
			'A request for this order is still being made; try again shortly',
			'request',
		),
	);

const noLongerDue = (dueINR: number) =>
	new ConflictException(
		codedRefusal('more_than_due', 'This order no longer owes that much; the request was stopped', 'request', {
			dueINR,
		}),
	);

/** Money that came after the order was cancelled is told once it has gone back. */
const REFUNDED = ['refund_processed'];
const refundPlace = (payment: Pick<OrderPayment, 'id'>): string => `refund:${payment.id}`;

/** Our own message about a request: the same template by SMS and by email. */
const REQUEST_TEMPLATE = 'order_payment_link';
const sendsBy = ({ sends }: PaymentRequest, channel: 'sms' | 'email'): number =>
	sends.filter((send) => send.channel === channel).length;
/** A request's `nth` message, the same from every server copy: its place in the order's history. */
const messagePlace = (requestId: string, nth: number): string => `${requestId}:${nth}`;
/** The place of the last message that went on a channel. */
const lastPlace = ({ id, sends }: PaymentRequest, channel: 'sms' | 'email'): string =>
	messagePlace(id, sends.map((send) => send.channel).lastIndexOf(channel) + 1);
/** The message while it waits, under the id by which the order's history finds it. */
const requestMessage = ({ id, orderId }: PaymentRequest, channel: 'sms' | 'email', place: string): WaitingMessage => ({
	id: noticeWaitingId(orderId, REQUEST_TEMPLATE, place),
	kind: 'payment_request',
	recordId: id,
	about: { channel, place },
});

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : 'unknown');

/** The refund of money that came after its order was cancelled can't be made now: the payment is kept and flagged. */
class LateRefundNotMade extends Error {}

/**
 * The refund vouchers' own steps that give late money back (`RefundVouchersService`). Their module imports this one, so
 * the service is looked up by this token when it is needed (bound in ShopCheckoutModule).
 */
export const LATE_REFUNDS = Symbol('LateRefunds');
interface LateRefunds {
	automatic(
		order: Order,
		payment: OrderPayment,
		refund: { reference: string; outcome: 'accepted' | 'unknown'; reason: 'paid_after_cancel' },
		now: Date,
		within: TransactionContext,
	): Promise<RefundVoucher | null>;
	retry(id: string, actorId: string | null, now?: Date): Promise<RefundVoucher>;
}

/**
 * Payment requests (brief pl01–pl05, pr01–pr03, oo07; owner messages 16 and 18): the gateway sends
 * its own request (CCAvenue Quick Invoice by email and SMS, PayPal Invoicing by email) for no more
 * than is due. A request is always in the order's own currency, at the rate and mark-up the order keeps
 * (owner, 25 Dec 2026, replacing K10's rate of the day): an amount told to a customer never moves with the
 * exchange rate. The currency picks the gateway: ₹ goes to the INR gateway and any other to PayPal. Beside it,
 * our forwarding link sahatextile.com/pay/<token> (K1) always points at the order's current request. Check
 * payment status asks the gateway and records each captured payment once; a new request replaces and cancels
 * the old one.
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
	private readonly logger = new Logger('PaymentRequestsService');

	constructor(
		private readonly orders: AdminOrdersService,
		private readonly numbers: DocumentNumbersService,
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
		/** Finds the refund vouchers when late money goes back (`LATE_REFUNDS`). */
		@Optional() @Inject(ModuleRef) private readonly modules: Pick<ModuleRef, 'get'> | null = null,
		/** A split order's parcels, for the email's Extra delivery row. Always wired: a missing provider stops the start. */
		@Inject(SHIPMENT_REPOSITORY)
		private readonly shipments: Pick<ShipmentRepository, 'listByOrder'> | null = null,
		/** The pictures of the email’s lines by their photos; the app always wires it: a missing provider stops the start. */
		@Inject(OrderPictures) private readonly pictures: Pick<OrderPictures, 'today'> | null = null,
		@Inject(WaitingMessages) private readonly waiting: WaitingList = withoutWaiting(),
	) {
		waiting.onSend('payment_request', (message) => this.sendLate(message));
	}

	/**
	 * Our links, worked out from each request's id (see `PayLinks`). Made from the configuration each time it is
	 * asked for: nothing is kept between calls.
	 */
	private get links(): PayLinks {
		return new PayLinks(this.config);
	}

	/**
	 * What a request would be if sent now (oo07, pl05): the gateway the order's currency picks, the amount at the order's
	 * own rate, who the gateway sends it to, and why it can't go, the same checks `create` makes.
	 */
	async preview(orderId: string, query: PaymentRequestPreviewQuery): Promise<PaymentRequestPreview> {
		const order = await this.orders.get(orderId);
		const settings = await this.settings.get();
		const gateway = gatewayOf(order.currency);
		const rate = orderRate(order);
		const dueINR = order.balance?.dueINR ?? 0;
		const amountINR = query.amountINR ?? dueINR;
		const contact = this.contactOf(order);
		const mobile = contact.mobile ? `+${contact.mobile.countryCallingCode} ${contact.mobile.number}` : null;
		const port = this.ports.get(gateway);
		const reach = port?.requestReach(contact) ?? null;
		let problem: PaymentRequestPreviewProblem | null = null;
		if (!settings.adminPaymentMethods.paymentLink) problem = 'method_off';
		else if (!order.balance || dueINR <= 0) problem = 'nothing_due';
		else if (!reach) problem = 'gateway_not_configured';
		else if ((await this.requests.listByOrder(orderId)).some((row) => row.status === 'making'))
			problem = 'being_made';
		else if (!contact.email && !contact.mobile) problem = 'no_contact';
		else if (!reach.email && !reach.sms) problem = UNREACHED[reach.needs];
		else {
			// The whole-rupee rule (owner, 19 Dec 2026): a part amount is whole rupees; all that is due goes as it is.
			const refusal = checkRequestAmount(order.balance, amountINR);
			if (refusal) problem = refusal === 'wholeRupees' ? 'whole_rupees' : 'more_than_due';
		}
		return {
			dueINR,
			amountINR,
			currency: order.currency,
			gateway,
			amount: foreignAmountFromINR(amountINR, rate.rateFromINR, rate.markupPercent),
			...rate,
			sendTo: { email: contact.email, mobile },
			// Our own SMS carries our own link (sahatextile.com/pay/…) to a mobile in any country (owner, 24 Dec 2026).
			smsReachable: smsDestination(mobile) !== null,
			gatewaySms: reach?.sms ?? false,
			validDays: settings.paymentLinkDays,
			foreignLinkHours: settings.foreignLinkHours,
			problem,
		};
	}

	/**
	 * Requests a payment online: the gateway's request, in the place of the one open before it. The answer carries our
	 * link (`ourUrl`), which is not stored. The order must still be as staff saw it (`revision`) when the request is
	 * saved as being made; once the gateway has made it, the order may have changed meanwhile, and only an order that
	 * no longer owes the amount refuses it (then the gateway's new request is stopped too).
	 */
	async create(orderId: string, input: PaymentRequestWrite, actor: Actor, now = new Date()): Promise<PaymentRequest> {
		const asked = await this.ask(orderId, input, actor, now, null, input.revision);
		return this.links.withLink(await this.finish(asked, actor, now));
	}

	/** The second half of a request the gateway has made: kept on the order as it stands, or stopped at the gateway. */
	private async finish(asked: AskedPaymentRequest, actor: Actor, now: Date): Promise<PaymentRequest> {
		try {
			await this.transactions.withTransaction(async (context) => {
				const order = await this.orders.get(asked.order.id);
				await this.keep(asked, order, order.revision, actor, now, context);
			});
		} catch (error) {
			// Not stopped now (the database is away, say): it stays being made here, and the round settles it.
			await this.stopAtGateway([asked.request], now).catch(() => undefined);
			throw error;
		}
		await this.stopAtGateway(asked.replaces, now);
		return asked.request;
	}

	/**
	 * Asks the gateway for a request. It is saved as being made first, so a request the gateway made is always known here,
	 * also when its answer never came or this API stopped: the round then looks it up (`settleMaking`). The caller turns it
	 * into the order's request with `keep` in its own transaction, or stops it with `stopAtGateway`. A £ or $ request is
	 * one price for the store's `foreignLinkHours` (owner, 1 Dec), whatever `validDays` says; a rupee one lasts its days.
	 * It is in the order's own currency at the rate the order keeps, copied onto the request as issued on purpose: the
	 * amount asked never changes afterwards.
	 * `from`: the link a wallet part-pay leaves a rest of (Q2 A): the rest keeps that link's price, with its own hours,
	 * and is marked as its rest (`restOf`), so only the wallet's payment puts it in the link's place.
	 * `revision`: the order as staff saw it, for a request they press for.
	 */
	async ask(
		orderId: string,
		input: Omit<PaymentRequestWrite, 'revision'>,
		actor: Actor,
		now: Date,
		from: Pick<PaymentRequest, 'id' | 'currency' | 'rateFromINR' | 'markupPercent'> | null = null,
		revision: number | null = null,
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
		const { currency, rateFromINR, markupPercent } = from ?? { currency: order.currency, ...orderRate(order) };
		const gateway = gatewayOf(currency);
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
		const amount = foreignAmountFromINR(input.amountINR, rateFromINR, markupPercent);
		const hours = gateway === 'paypal' ? settings.foreignLinkHours : null;
		const validDays = hours ? Math.ceil(hours / 24) : (input.validDays ?? settings.paymentLinkDays);
		const expiresAt = hours ? requestExpiryHours(now, hours) : requestExpiry(now, validDays);
		const making = await this.transactions.withTransaction(async (context) => {
			const seen = await this.orders.get(orderId);
			if (revision !== null && seen.revision !== revision)
				throw new ConflictException(
					codedRefusal('stale_revision', 'Someone else changed this order first', 'revision'),
				);
			const existing = await this.requests.listByOrder(orderId);
			if (existing.some((row) => row.status === 'making')) throw beingMade();
			const number = await this.numbers.childNumber('paymentRequest', order.orderNumber, existing.length + 1);
			// One id for the order's next number: of two presses at the same moment one row is written, and the other press is
			// run again by the database and finds it.
			const id = `req_${createHash('sha256').update(`${orderId}/${number}`).digest('hex').slice(0, 32)}`;
			const request: PaymentRequest = {
				id,
				orderId,
				number,
				gateway,
				currency,
				amount,
				amountINR: input.amountINR,
				rateFromINR,
				markupPercent,
				gatewayRequestId: null,
				gatewayUrl: null,
				// Only the hash of the link's token is kept; the token is worked out from the id whenever it is needed.
				tokenHash: hashPayToken(this.links.token(id)),
				ourUrl: null,
				sentTo: {
					email: contact.email,
					mobile: contact.mobile ? `+${contact.mobile.countryCallingCode} ${contact.mobile.number}` : null,
				},
				expiresAt,
				status: 'making',
				attempts: [],
				sends: [],
				replacedBy: null,
				...(from ? { restOf: from.id } : {}),
				lastCheckedAt: null,
				askAgainAt: new Date(now.getTime() + REQUEST_MAKING_ASK_MS).toISOString(),
				createdBy: actor.id ?? 'unknown',
				createdAt: now.toISOString(),
			};
			await this.requests.save(request, context);
			return { request, replaces: existing.filter((row) => isRequestActive(row, now)) };
		});
		const { request, replaces } = making;
		let created: CreatedPaymentRequest;
		try {
			created = await port.createPaymentRequest({
				reference: request.number,
				orderNumber: order.orderNumber,
				currency,
				amountMinor: minor(amount),
				customer: { name: contact.name, email: contact.email, mobile: contact.mobile },
				validDays,
				...(hours ? { validUntil: expiresAt, note: foreignLinkNote(order.orderNumber, hours, expiresAt) } : {}),
				emailSubject: `Pay for your Saha Textile order ${order.orderNumber}`,
				smsText: null,
				items: [{ name: `Order ${order.orderNumber}`, quantity: 1, unitAmountMinor: minor(amount) }],
			});
		} catch (error) {
			// Refused: the gateway made nothing. No answer, or one that can't be read, says nothing: it stays being made.
			if (error instanceof PaymentGatewayError && ['rejected', 'invalid-request'].includes(error.failure))
				await this.requests.change(request.id, ['making'], { status: 'failed', askAgainAt: null });
			throw error;
		}
		// Kept at once, still being made: whatever happens next, the gateway's request is known by its own id.
		const at = { gatewayRequestId: created.gatewayRequestId, gatewayUrl: created.url };
		await this.requests.change(request.id, null, at);
		return { request: { ...request, ...at, status: 'active', askAgainAt: null }, order, replaces };
	}

	/**
	 * Makes a request the gateway has made (`ask`) the order's own in the caller's transaction, in the place of those
	 * still open, and settles the order again. Refused when the order no longer owes that much (it was paid or
	 * cancelled meanwhile). One of the others that ended meanwhile (paid, or cancelled) keeps its own end.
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
		if (order.status === 'cancelled') throw noLongerDue(0);
		const { gatewayRequestId, gatewayUrl } = request;
		const kept = await this.requests.change(
			request.id,
			['making'],
			{ status: 'active', gatewayRequestId, gatewayUrl, askAgainAt: null },
			context,
		);
		// Ended while the gateway was being asked: the order was cancelled, or was paid another way.
		if (!kept) throw noLongerDue(order.balance?.dueINR ?? 0);
		for (const old of replaces)
			await this.requests.endActive(old.id, { status: 'replaced', replacedBy: request.id }, context);
		const settled = await this.orders.settle(order, revision, actor, now.toISOString(), context, {
			kind: 'paymentRequest',
			detail: {
				number: request.number,
				gateway: request.gateway,
				amountINR: request.amountINR,
				currency: request.currency,
			},
		});
		// Settling ends every request that asks for more than is due, this one too: then there is nothing to send.
		if ((await this.requests.findById(request.id))?.status !== 'active')
			throw noLongerDue(settled.balance?.dueINR ?? 0);
		return settled;
	}

	/**
	 * Our requests ended, so the gateway's own stop working too. One that was still being made ends here first. When the
	 * gateway can't stop it, or doesn't answer, the round asks about it again (`askAgain`): it may still be paid.
	 */
	async stopAtGateway(
		requests: readonly Pick<PaymentRequest, 'id' | 'gateway' | 'gatewayRequestId' | 'expiresAt'>[],
		now = new Date(),
	): Promise<void> {
		for (const { id, gateway, gatewayRequestId, expiresAt } of requests) {
			const port = this.ports.get(gateway);
			const later = nextRequestAsk({ expiresAt }, port?.stopsRequests ?? true, now);
			const ended = await this.requests.change(id, ['making'], { status: 'cancelled', askAgainAt: later });
			// Another copy has made it the order's own link meanwhile: that one stays open.
			if (!ended && (await this.requests.findById(id))?.status === 'active') continue;
			if (!port || !gatewayRequestId) continue;
			const stopped = await port.cancelPaymentRequest(gatewayRequestId).then(
				() => port.stopsRequests,
				() => false,
			);
			await this.requests.change(id, null, { askAgainAt: stopped ? null : later });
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
		const recorded = await this.apply(request, report, actor, now);
		return {
			request: this.links.withLink(await this.requestOf(orderId, requestId)),
			recorded: recorded !== null,
			payment: recorded,
		};
	}

	/**
	 * What the gateway reported, applied: each captured payment recorded once, the request's state, and the order
	 * settled again with its messages. Shared by Check payment status and the round. Returns the payment recorded, or
	 * null. The request was read before the gateway was asked, so only the fields the answer is about are written, and
	 * a request that has ended meanwhile keeps the end it has.
	 *
	 * Money that comes after the order was cancelled goes back at once, as the website does with a late payment (owner,
	 * 30 Nov, Q18 A: "counts as ours, refunded in full"): the payment, its receipt and its refund voucher are one
	 * transaction. When no voucher can be made (a buyer with no wallet, say), the payment is kept all the same and the
	 * order is flagged for staff.
	 */
	private async apply(
		request: PaymentRequest,
		report: PaymentRequestStatusReport,
		actor: Actor,
		now: Date,
	): Promise<OrderPayment | null> {
		const done = await this.record(request, report, actor, now, true).catch((error: unknown) => {
			if (!(error instanceof LateRefundNotMade)) throw error;
			this.logger.warn(`Late payment of ${request.number} kept, not refunded: ${error.message}`);
			return this.record(request, report, actor, now, false);
		});
		const recorded = done.recorded.at(-1) ?? null;
		// pl02: once saved, the payment that placed the order sends Order confirmed; a payment on an
		// order already placed (a part payment on an open order) sends its receipt.
		if (recorded && done.changed) {
			const { before, after, receipt } = done.changed;
			await this.orders.tell(before, after);
			if (receipt.length) await this.notices?.send(after, receipt, { payment: recorded }, recorded.id);
		}
		for (const { payment, voucher } of done.refunds) await this.sendRefund(request.gateway, payment, voucher, now);
		return recorded;
	}

	/** One transaction with everything a report changes here; the money that goes back is asked of its gateway after it. */
	private async record(
		request: PaymentRequest,
		report: PaymentRequestStatusReport,
		actor: Actor,
		now: Date,
		giveBack: boolean,
	): Promise<{
		recorded: OrderPayment[];
		changed: { before: Order; after: Order; receipt: string[] } | null;
		refunds: Array<{ payment: OrderPayment; voucher: RefundVoucher }>;
	}> {
		const at = now.toISOString();
		const { orderId } = request;
		return this.transactions.withTransaction(async (context) => {
			const recorded: OrderPayment[] = [];
			for (const paid of report.payments) {
				if (await this.payments.findByGatewayReference(request.gateway, paid.gatewayReference)) continue;
				const payment = await this.paymentOf(request, paid, actor, now, context);
				await this.payments.save(payment, context);
				await this.books?.paymentReceived(payment, await this.orders.get(orderId), context, actor.id);
				recorded.push(payment);
			}
			await this.requests.addAttempts(
				request.id,
				report.payments.map((paid) => ({
					at: paid.at,
					state: 'captured' as const,
					method: paid.method,
					reason: null,
					gatewayReference: paid.gatewayReference,
				})),
				context,
			);
			const { state } = report;
			const end = state === 'paid' || state === 'cancelled' || state === 'expired' ? state : null;
			await this.requests.change(
				request.id,
				null,
				// Over at the gateway: there is nothing left to ask it about.
				{ lastCheckedAt: at, ...(end ? { askAgainAt: null } : {}) },
				context,
			);
			const ended =
				end && (await this.requests.change(request.id, ['making', 'active'], { status: end }, context));
			const last = recorded.at(-1);
			if (!last && !ended) return { recorded, changed: null, refunds: [] };

			const order = await this.orders.get(orderId);
			if (!last) {
				// Over with no money of its own: the order stops waiting for it, as at a link's own end (`expire`).
				const detail = { number: request.number, [report.state]: true };
				await this.orders.settle(order, order.revision, actor, at, context, { kind: 'paymentRequest', detail });
				return { recorded, changed: null, refunds: [] };
			}
			const late = order.status === 'cancelled';
			const cameINR = roundMoney(recorded.reduce((sum, payment) => sum + payment.amountINR, 0));
			// More than the order still owed: paid ahead, for staff to give back or keep, as the website flags it.
			const flag = late ? (giveBack ? null : 'paidAfterCancel') : this.paidTwice(order, cameINR);
			const receipt = late || order.status === 'awaiting_payment' ? [] : ['payment_receipt'];
			const saved = await this.orders.settle(
				flag ? { ...order, paymentReview: { attemptId: request.number, reason: flag, at } } : order,
				order.revision,
				actor,
				at,
				context,
				{
					kind: 'payment',
					messages: this.notices?.plan(order, receipt, false, last.id) ?? [],
					detail: {
						gateway: request.gateway,
						reference: last.reference,
						amountINR: last.amountINR,
						requestAt: request.createdAt,
					},
				},
			);
			await this.notices?.wait(saved, receipt, { paymentId: last.id }, context, last.id);
			const refunds: Array<{ payment: OrderPayment; voucher: RefundVoucher }> = [];
			if (late && giveBack)
				for (const payment of recorded) {
					const voucher = await this.giveLateBack(saved, payment, now, context);
					refunds.push({ payment, voucher });
					const names = { paymentId: payment.id, refundVoucherId: voucher.id };
					await this.notices?.wait(saved, REFUNDED, names, context, refundPlace(payment));
				}
			return { recorded, changed: { before: order, after: saved, receipt }, refunds };
		});
	}

	/** Why a payment on an order that is placed needs staff: it is more than the order owed. */
	private paidTwice(order: Order, cameINR: number): 'paidTwice' | null {
		return order.status !== 'awaiting_payment' && cameINR > (order.balance?.dueINR ?? cameINR) ? 'paidTwice' : null;
	}

	/** The payment a gateway reports on a request, with its receipt number from the caller's transaction. */
	private async paymentOf(
		request: PaymentRequest,
		paid: PaymentRequestStatusReport['payments'][number],
		actor: Actor,
		now: Date,
		context: TransactionContext,
	): Promise<OrderPayment> {
		const { orderId } = request;
		const share = request.amount > 0 ? paid.amountMinor / 100 / request.amount : 0;
		const amountINR = roundMoney(request.amountINR * share);
		const gateway = {
			id: request.gateway,
			// A request found by our own number only: the gateway named no id of its own.
			attemptId: request.gatewayRequestId ?? request.number,
			reference: paid.gatewayReference,
			requestId: request.id,
		};
		// Brief 26 revision 8 (R8-D2): the agreed charge, card when the way of paying isn't known.
		const agreed = (await this.routing?.current())?.expectedCharges ?? {};
		const paymentId = `pay_${randomUUID()}`;
		// The day in India, not the UTC clock's: a payment at half past midnight is that day's money.
		const paidOn = istDay(paid.at);
		return {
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
				(await this.routing?.feeGstRate(paidOn)) ?? null,
			),
			collector: null,
			collectedBy: null,
			receivedOn: paidOn,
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
			recordedAt: now.toISOString(),
		};
	}

	/** The refund vouchers, found when they are needed; null where they are not composed (a part of the API alone). */
	private get refunds(): LateRefunds | null {
		return this.modules?.get<LateRefunds>(LATE_REFUNDS, { strict: false }) ?? null;
	}

	/**
	 * The refund voucher of one late payment, in the transaction that records it, so of two copies seeing the payment at
	 * once one records it and gives it back. PayPal money goes to the customer's wallet here (owner, 29 Nov); any other
	 * waits for its gateway, asked after the transaction.
	 */
	private async giveLateBack(
		order: Order,
		payment: OrderPayment,
		now: Date,
		context: TransactionContext,
	): Promise<RefundVoucher> {
		try {
			const made = await this.refunds?.automatic(
				order,
				payment,
				{
					reference: `R${String(payment.reference).replace(/[^A-Za-z0-9]/g, '')}`.slice(0, 30),
					outcome: refundsToWallet(payment) ? 'accepted' : 'unknown',
					reason: 'paid_after_cancel',
				},
				now,
				context,
			);
			if (made) return made;
		} catch (error) {
			// A refusal of ours says why no voucher can be made. Anything else is the database's, and is not a refusal.
			if (!(error instanceof HttpException)) throw error;
			throw new LateRefundNotMade(error.message);
		}
		throw new LateRefundNotMade('no refund voucher could be made');
	}

	/**
	 * Asks the gateway for a late payment's refund and tells the buyer once it is done. Best effort: the voucher stands,
	 * and one that is not answered now is asked again by the refund round.
	 */
	private async sendRefund(
		gateway: PaymentRequest['gateway'],
		payment: OrderPayment,
		voucher: RefundVoucher,
		now: Date,
	): Promise<void> {
		try {
			const { refunds } = this;
			const done =
				voucher.status === 'refunded' || !refunds ? voucher : await refunds.retry(voucher.id, null, now);
			// Not answered yet: the message waits for the answer, and goes once the refund round has it.
			if (done.status !== 'refunded') return;
			const order = await this.transactions.withTransaction(async (context) => {
				const current = await this.orders.get(payment.orderId);
				return this.orders.settle(current, current.revision, SYSTEM, now.toISOString(), context, {
					kind: 'payment',
					messages: this.orders.told(current, REFUNDED, refundPlace(payment)),
					detail: {
						refund: done.reference,
						outcome: 'accepted',
						gateway,
						amountINR: done.amountINR,
					},
				});
			});
			await this.notices?.send(order, REFUNDED, { refundedINR: done.amountINR }, refundPlace(payment));
		} catch (error) {
			this.logger.warn(`Refund ${voucher.number} is still to be sent or told: ${reasonOf(error)}`);
		}
	}

	/**
	 * A link at its end (£/$ links: owner, 1 Dec; a rupee link too, audit A-41; the round, every minute): the gateway is
	 * asked once. Paid, the payment is recorded as Check payment status records it. Open at a gateway that stops
	 * requests, its request is cancelled there without an email and the link ends. A payment the gateway is still
	 * processing, a state it can't read, or no answer: that link waits and is asked again next pass (`lastCheckedAt`
	 * moves it to the back of the queue). A gateway that can't stop a request has nothing to wait for: the link ends, and
	 * is asked about for as long as it can still be paid there (`askAgain`).
	 */
	async closeAtEnd(request: PaymentRequest, now = new Date()): Promise<LinkEnd> {
		const port = this.ports.get(request.gateway);
		const id = request.gatewayRequestId;
		if (!port || !id) return 'expired';
		const wait = async (): Promise<LinkEnd> => {
			if (!port.stopsRequests) return 'expired';
			await this.requests.change(request.id, null, { lastCheckedAt: now.toISOString() });
			return 'waiting';
		};
		let report: PaymentRequestStatusReport;
		try {
			report = await port.fetchPaymentRequestStatus(id);
		} catch {
			return wait();
		}
		if (report.state === 'paid' || report.payments.length) {
			await this.apply(request, report, SYSTEM, now);
			return report.state === 'paid' ? 'paid' : 'waiting';
		}
		if (report.state === 'cancelled' || report.state === 'expired') return 'expired';
		if (report.state !== 'open') return wait();
		if (!port.stopsRequests) return 'expired';
		try {
			await port.cancelPaymentRequest(id);
		} catch {
			return wait();
		}
		return 'cancelled';
	}

	/** Marks an active request that ran out as expired, with its order worked out again. False when it ended meanwhile. */
	async expire(request: PaymentRequest, end: 'expired' | 'cancelled', now = new Date()): Promise<boolean> {
		const at = now.toISOString();
		const stops = this.ports.get(request.gateway)?.stopsRequests ?? true;
		return this.transactions.withTransaction(async (context) => {
			const ended = await this.requests.change(
				request.id,
				['active'],
				{
					status: 'expired',
					// A gateway that stops requests has said it is over there, or has just stopped it.
					askAgainAt: stops || !request.gatewayRequestId ? null : nextRequestAsk(request, stops, now),
					...(end === 'cancelled' ? { gatewayCancelled: true } : {}),
				},
				context,
			);
			if (!ended) return false;
			const order = await this.orders.get(request.orderId);
			await this.orders.settle(order, order.revision, SYSTEM, at, context, {
				kind: 'paymentRequest',
				detail: { number: request.number, expired: true },
			});
			return true;
		});
	}

	/**
	 * A request that is no longer active here, or is still being made (the round, by `askAgainAt`): its gateway is asked
	 * what became of it. Money that came is recorded (`apply`: refunded or flagged when the order doesn't owe it), one
	 * that is still open is stopped where the gateway can, and one that can still be paid is asked about again.
	 */
	async askAgain(request: PaymentRequest, now = new Date()): Promise<void> {
		const port = this.ports.get(request.gateway);
		const stops = port?.stopsRequests ?? true;
		let next = nextRequestAsk(request, stops, now);
		try {
			const found = port ? await this.lookUp(port, request) : null;
			if (request.status === 'making') return await this.settleMaking(request, found, stops, now);
			if (found) {
				const known = { ...request, gatewayRequestId: found.gatewayRequestId ?? request.gatewayRequestId };
				await this.apply(known, found.report, SYSTEM, now);
				const { state } = found.report;
				if (state === 'paid' || state === 'cancelled' || state === 'expired') next = null;
				if (state === 'open' && stops && port && known.gatewayRequestId) {
					await port.cancelPaymentRequest(known.gatewayRequestId);
					next = null;
				}
			} else if (port && stops) next = null;
		} catch (error) {
			this.logger.warn(`Request ${request.number} could not be looked up: ${reasonOf(error)}`);
			// Still being made: the buyer may hold a link this order does not show, so it is looked up again soon.
			if (request.status === 'making') next = new Date(now.getTime() + REQUEST_MAKING_ASK_MS).toISOString();
		}
		await this.requests.change(request.id, null, { askAgainAt: next });
	}

	/** What the gateway holds of a request: by its own id, else by our number (its answer never came). */
	private async lookUp(port: PaymentRequestPort, request: PaymentRequest): Promise<FoundPaymentRequest | null> {
		const { gatewayRequestId, gatewayUrl, number, createdAt } = request;
		if (gatewayRequestId)
			return {
				gatewayRequestId,
				url: gatewayUrl,
				report: await port.fetchPaymentRequestStatus(gatewayRequestId),
			};
		const { orderNumber } = await this.orders.get(request.orderId);
		return port.findPaymentRequest({ reference: number, orderNumber, askedAt: createdAt });
	}

	/**
	 * A request left being made (the gateway's answer never came, or this API stopped before it was kept): made there
	 * after all, it becomes the order's request as if the answer had come, or is stopped when the order no longer owes
	 * it; paid there already, its money is recorded. One the gateway shows nothing of is given up after ten minutes. At a
	 * gateway that can't stop a request it is still asked about until such a link would have run out.
	 *
	 * The rest of a wallet payment (`restOf`) is never made the order's here: the wallet's payment does that itself, in
	 * its own transaction, so one still being made belongs to a payment that never happened. It is ended and stopped, and
	 * the link it was the rest of stays as it is.
	 */
	private async settleMaking(
		request: PaymentRequest,
		found: FoundPaymentRequest | null,
		stops: boolean,
		now: Date,
	): Promise<void> {
		if (found?.gatewayRequestId)
			await this.requests.change(request.id, null, {
				gatewayRequestId: found.gatewayRequestId,
				...(found.url ? { gatewayUrl: found.url } : {}),
			});
		if (found?.report.payments.length) {
			await this.apply({ ...request, gatewayRequestId: found.gatewayRequestId }, found.report, SYSTEM, now);
			return;
		}
		const { gatewayRequestId, url } = found ?? {};
		if (request.restOf && gatewayRequestId) {
			// Paid for by the wallet meanwhile, it is the order's own by now, and stays open.
			await this.stopAtGateway([{ ...request, gatewayRequestId }], now);
			return;
		}
		if (gatewayRequestId && url) {
			const order = await this.orders.get(request.orderId);
			const rows = await this.requests.listByOrder(request.orderId);
			const made: PaymentRequest = { ...request, gatewayRequestId, gatewayUrl: url, status: 'active' };
			await this.finish(
				{ request: made, order, replaces: rows.filter((row) => isRequestActive(row, now)) },
				SYSTEM,
				now,
			).catch((error: unknown) => {
				// Refused by the order: it is stopped at the gateway already. Anything else is tried again.
				if (!(error instanceof HttpException)) throw error;
			});
			return;
		}
		const givenUp = now.getTime() - Date.parse(request.createdAt) >= REQUEST_MAKING_GIVE_UP_MS;
		await this.requests.change(
			request.id,
			['making'],
			givenUp
				? { status: 'failed', askAgainAt: stops ? null : nextRequestAsk(request, stops, now) }
				: { askAgainAt: new Date(now.getTime() + REQUEST_MAKING_ASK_MS).toISOString() },
		);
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
			const port = this.ports.get(request.gateway);
			if (port && request.gatewayRequestId) await this.overThere(port, request.gatewayRequestId);
			const stops = port?.stopsRequests ?? true;
			await this.transactions.withTransaction(async (context) => {
				const ended = await this.requests.change(
					request.id,
					['active'],
					{ status: 'cancelled', askAgainAt: port && stops ? null : nextRequestAsk(request, stops, now) },
					context,
				);
				if (!ended) throw notActive();
				const order = await this.orders.get(orderId);
				await this.orders.settle(order, order.revision, actor, now.toISOString(), context, {
					kind: 'paymentRequest',
					detail: { number: request.number, cancelled: true },
				});
			});
		} finally {
			await this.requests.releaseCancel(request.id, holder);
		}
		return this.links.withLink(await this.requestOf(orderId, requestId));
	}

	/** Cancels a request at its gateway. One that refuses, but holds it as over already, was asked before: it is over. */
	private async overThere(port: PaymentRequestPort, gatewayRequestId: string): Promise<void> {
		try {
			await port.cancelPaymentRequest(gatewayRequestId);
		} catch (error) {
			const found = await port.fetchPaymentRequestStatus(gatewayRequestId).catch(() => null);
			if (found?.state !== 'cancelled' && found?.state !== 'expired') throw error;
		}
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
		if (order.status !== 'cancelled' && isRequestActive(current, now) && current.gatewayUrl) {
			return {
				state: 'payable',
				orderNumber: order.orderNumber,
				currency: current.currency,
				amount: current.amount,
				items: order.lines.map((line) => ({
					title: line.title.en,
					quantity: line.quantity,
					...(line.soldBy ? { soldBy: line.soldBy } : {}),
					imageUrl: null,
				})),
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

	/**
	 * Sends our own message about a request, only because staff pressed the button (never automatic). That it was sent is
	 * saved first, on the request and in the order's history, with the message still to go; then it goes, once for the
	 * press. Two people who send it at the same moment send one message.
	 */
	async sendMessage(
		orderId: string,
		requestId: string,
		channel: 'sms' | 'email',
		actor: Actor,
		now = new Date(),
	): Promise<{ request: PaymentRequest; status: NotificationResult['status'] }> {
		const found = await this.activeRequest(orderId, requestId, now);
		const preview = await this.messagePreview(orderId, requestId, channel);
		if (preview.unavailable) {
			throw new ConflictException(
				codedRefusal('message_unavailable', 'This message can’t be sent', 'channel', {
					reason: preview.unavailable,
				}),
			);
		}
		// The link the message carries. A request whose link cannot be built again is given its new token here, before
		// anything is sent, and is read again as stored, so what is saved below never brings the old hash back.
		await payLinkToSend(this.links, this.requests, found);
		const at = now.toISOString();
		// messagePreview names a reason whenever there is nowhere to send to, so `to` is set from here.
		const send = { channel, to: String(preview.to), at, by: actor.id ?? 'unknown' };
		const { id: place } = await addingOnce(
			this.transactions,
			'paymentRequestMessage',
			async (context) => {
				const request = await this.activeRequest(orderId, requestId, now);
				// Somebody else sent it since this request was read: theirs is the message.
				if (sendsBy(request, channel) > sendsBy(found, channel)) return { id: lastPlace(request, channel) };
				const made = messagePlace(requestId, request.sends.length + 1);
				await this.requests.addSend(requestId, send, context);
				const order = await this.orders.get(orderId);
				await this.orders.settle(order, order.revision, actor, at, context, {
					kind: 'message',
					messages: [{ channel, template: REQUEST_TEMPLATE, place: made }],
					detail: { number: request.number },
				});
				await this.waiting.keep(requestMessage(request, channel, made), context);
				return { id: made };
			},
			(message) => message,
		);
		return this.messageSent(orderId, requestId, channel, place, now);
	}

	/**
	 * Sends a request's message that is saved, and says what became of it. The same press again comes here too, with the
	 * message's place: its key in the message outbox sends it once and gives the first one's answer.
	 */
	async messageSent(
		orderId: string,
		requestId: string,
		channel: 'sms' | 'email',
		place: string,
		now = new Date(),
	): Promise<{ request: PaymentRequest; status: NotificationResult['status'] }> {
		const request = await this.activeRequest(orderId, requestId, now);
		const { id } = requestMessage(request, channel, place);
		const status = await this.deliver(request, channel, place).catch((error: unknown) => {
			this.logger.warn(`${id} waits for the next round: ${reasonOf(error)}`);
			return 'queued' as const;
		});
		if (status !== 'queued') await this.waiting.done(id);
		return { request: this.links.withLink(request), status };
	}

	/** A message a stopped server left behind: nothing goes once its request has ended. */
	private async sendLate({ recordId, about }: WaitingMessage): Promise<WaitingMessageOutcome> {
		const request = await this.requests.findById(recordId);
		if (!request || !isRequestActive(request, new Date())) return 'done';
		const status = await this.deliver(request, about['channel'] as 'sms' | 'email', String(about['place']));
		return status === 'queued' ? 'held' : 'done';
	}

	private async deliver(
		request: PaymentRequest,
		channel: 'sms' | 'email',
		place: string,
	): Promise<NotificationResult['status']> {
		const order = await this.orders.get(request.orderId);
		const { status } = await this.notifications.send({
			channel,
			category: 'transactional',
			templateKey: REQUEST_TEMPLATE,
			destination: String(channel === 'sms' ? request.sentTo.mobile : request.sentTo.email),
			variables: {
				// "Hello Ananya": the first name, as the template's note asks.
				name: greetingName(order.buyer?.name),
				order_number: channel === 'sms' ? messageForm(order.orderNumber) : order.orderNumber,
				// What the link asks, in its own currency, and its end in India time, named (as the pay page writes it).
				total: noticeMoney(request.amount, request.currency),
				pay_url: this.links.linkOf(request) ?? '',
				valid_until: `${indiaDateTime(request.expiresAt)} India time`,
				// The email also lists the order (template order_payment_link): its items and money rows as the order
				// holds them, in the order's currency, and how the link's gateway takes the money. The SMS has no room
				// for them. Copied values, kept as issued on purpose: a sent email keeps the order as it was then.
				...(channel === 'email'
					? {
							items: noticeItems((await this.pictures?.today(order)) ?? order),
							...paymentLinkRows(order, request, (await this.shipments?.listByOrder(order.id)) ?? []),
							pays_by: PAYS_BY[request.gateway],
						}
					: {}),
			},
			...(order.userId ? { userId: order.userId } : {}),
			idempotencyKey: orderNoticeKey(order.id, { channel, template: REQUEST_TEMPLATE, place }),
		});
		return status;
	}

	private async activeRequest(orderId: string, requestId: string, now: Date): Promise<PaymentRequest> {
		const request = await this.requestOf(orderId, requestId);
		if (!isRequestActive(request, now))
			throw new ConflictException(
				codedRefusal('request_not_active', 'This request has ended; request payment again first', 'requestId'),
			);
		return request;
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
