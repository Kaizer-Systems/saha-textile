import { randomUUID } from 'node:crypto';

import {
	ConflictException,
	Inject,
	Injectable,
	Logger,
	NotFoundException,
	Optional,
	ServiceUnavailableException,
} from '@nestjs/common';
import {
	OrderSettings,
	PaymentGateway,
	PaymentRoutingSettings,
	type CheckoutConfirm,
	type CheckoutPaymentOutcome,
	type GiftCardDraw,
	type Order,
	type OrderPayment,
	type PaymentAttempt,
	type RefundVoucher,
} from '@saha-textile/contracts';
import {
	type AdminOrderRepository,
	attemptIdFor,
	attemptStatesBefore,
	type CartRepository,
	type CouponRepository,
	CUSTOMER_WALLET_LEDGER_NAME,
	decidePaymentResult,
	drawsToReturn,
	expectedSettlement,
	holdIsLive,
	isBalanceShare,
	isPlaceable,
	moneyAllowsCancel,
	type MoneyOn,
	nextAttemptCheck,
	type OrderPaymentRepository,
	type OrderSettingsRepository,
	type PaymentAttemptAnswer,
	type PaymentAttemptRepository,
	paymentPopup,
	type PaymentReport,
	type PaymentRequestRepository,
	type RecordedMoneyOn,
	recordedMoneyOn,
	refundEvent,
	refundsToWallet,
	routePaymentGateway,
	type ShippingRuleRepository,
	type TransactionContext,
	type TransactionManagerPort,
	walletOwner,
	walletPayment,
	istDay,
} from '@saha-textile/core-domain';

import { historyEntry, metaOf, type Actor, AdminOrdersService } from '../admin-orders/admin-orders.service';
import { BooksPostingService } from '../ledger/books-posting';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LedgerService } from '../ledger/ledger.service';
import { WalletService } from '../wallet/wallet.service';
import { GiftCardsService } from '../gift-cards/gift-cards.service';
import { RefundVouchersService } from '../returns/refund-vouchers.service';
import { isDisputeEvent, paypalDisputeNotice, type PayPalDisputeEvent } from '../disputes/paypal-dispute-notice';
import { PaymentDisputesService } from '../disputes/payment-disputes.service';
import { giveCouponUsesBack, letCouponUsesGo } from '../admin-orders/coupon-uses';
import { OrderNoticesService } from '../admin-orders/order-notices.service';
import { OrderStock } from '../admin-orders/order-stock';
import { PaymentRequestsService } from '../admin-orders/payment-requests.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { codedRefusal } from '../common/coded-refusal';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { CurrencyService } from '../currency/currency.service';
import { gatewayNamed, type CheckoutGateways } from '../infra/payment-gateway-factory';
import {
	ADMIN_ORDER_REPOSITORY,
	CART_REPOSITORY,
	CHECKOUT_GATEWAYS,
	COUPON_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	ORDER_SETTINGS_REPOSITORY,
	PAYMENT_ATTEMPT_REPOSITORY,
	PAYMENT_REQUEST_REPOSITORY,
	SHIPPING_RULE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { keepsStock } from '../orders/order-tree';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { DEFAULT_SHIPPING_SETTINGS } from '../shipping/shipping-admin.service';
import { PaymentRoutingService, gatewayRoutingOf } from '../fx/payment-routing.service';
import { lookAgain } from './look-again';
import { savedMeanwhile, shortSku } from './pay-refusals';

const SYSTEM: Actor = { id: null, name: 'System' };
const PAID = new Set<PaymentAttempt['state']>(['authorized', 'captured']);
/** The flags an attempt leaves on its order that its own final answer takes off again. */
const UNTIL_ANSWERED = new Set(['paymentNotRecorded', 'paymentNotFinal', 'refundVoucherNotMade']);
/** Whether the order still carries the flag this attempt left on it until its final answer. */
const flaggedUntilAnswered = ({ paymentReview: review }: Order, attempt: PaymentAttempt): boolean =>
	review?.attemptId === attempt.id && UNTIL_ANSWERED.has(review.reason);

/** A PayPal webhook event, as far as this code reads it. */
interface PayPalEvent {
	event_type?: string;
	resource?: {
		id?: string;
		custom_id?: string;
		purchase_units?: Array<{ custom_id?: string }>;
		supplementary_data?: { related_ids?: { order_id?: string } };
		invoice?: { id?: string };
	};
}

/**
 * The shop's payment after Pay (OD1 `DEC-STOCK-RESERVE`; shipping brief shop04/shop05; lifecycle page
 * "Judging a gateway's answer"):
 *
 * - each press of Pay is an attempt with its own id; the browser goes to the gateway's page;
 * - every answer (the browser's return, CCAvenue's echo, PayPal's webhook, the sweep) only asks the
 *   gateway directly and lets core `decidePaymentResult` judge; the return is a claim, never proof;
 * - paid within the 15-minute hold: the payment is recorded and the order placed; paid after the hold
 *   ended: the pieces are kept again if they are all still free, otherwise the whole payment is
 *   refunded and the sold lines named (OD1; backorders, OD2, are not built yet, so none apply);
 * - failed or cancelled: the hold is let go at once; the shopper is back at checkout with the popup;
 * - a `review` decision changes nothing: the attempt keeps its state, the order is flagged for staff,
 *   and the enquiry keeps running (a CCAvenue return can come 5–10 minutes before its status record).
 */
/** What went wrong, for the log: an error's message, else "unknown". */
export function reasonOf(error: unknown): string {
	return error instanceof Error ? error.message : 'unknown';
}

const notStarted = () =>
	new ServiceUnavailableException(
		codedRefusal('payment_not_started', 'The payment could not start; please try again', 'pay'),
	);

/** Whether this happened less than a minute ago: a press that recent is still this one's double. */
const withinTheMinute = (at: string | null | undefined, now: Date): boolean =>
	now.getTime() - new Date(at ?? 0).getTime() < 60_000;

/** Thrown inside a payment's save when the order was cancelled after it was read: the save is undone. */
class OrderCancelledMeanwhile extends Error {
	constructor() {
		super('The order was cancelled before the payment was saved');
	}
}

const lastCancel = (order: Order) =>
	order.history.findLast((entry) => entry.kind === 'status' && entry.to === 'cancelled');

/**
 * Cancelled by the sweep because it was not paid in time (owner, 2026-11-27), not by a person. An order whose place the
 * shopper's newer order took (`replacedByNewerOrder`) is not one of these: its pieces and its coupon went to the newer order, so a
 * payment that still lands on it is given back and never opens it again.
 */
export function cancelledAsUnpaid(order: Order): boolean {
	const last = lastCancel(order);
	return last?.detail['reason'] === 'notPaid' && last.detail['auto'] === true;
}

/** The coupons an unpaid order hands to the newer one that takes its place, as one text for the history; null for none. */
function sharedCoupons(order: Pick<Order, 'coupons'>, codes: readonly string[]): string | null {
	const asked = new Set(codes.map((code) => code.trim().toUpperCase()));
	return (
		order.coupons
			.map((row) => row.code)
			.filter((code) => asked.has(code.toUpperCase()))
			.join(', ') || null
	);
}

/** What a checkout was short of when Pay asked the shopper's own orders for it. */
export type ShortOf =
	| { kind: 'piece' }
	| { kind: 'coupon'; code: string }
	/** Their wallet or gift card balance. */
	| { kind: 'balance' };

/**
 * Pay's refusal when another order of the shopper has what this checkout needs, and is paid or may be at this moment.
 * It names that order, and the coupon when that is what was needed: without the coupon, or without the balance, this
 * checkout can be paid for as well.
 */
export function ownOrderBeingPaid(orderNumber: string, short: ShortOf): ConflictException {
	switch (short.kind) {
		case 'coupon':
			return new ConflictException(
				codedRefusal(
					'coupon_order_being_paid',
					'That coupon is on another of your orders, which is being paid',
					'request',
					{ coupon: short.code, orderNumber },
				),
			);
		case 'balance':
			return new ConflictException(
				codedRefusal(
					'balance_order_being_paid',
					'Your balance is on another of your orders, which is being paid',
					'request',
					{ orderNumber },
				),
			);
		case 'piece':
			return new ConflictException(
				codedRefusal(
					'piece_order_being_paid',
					'A piece in your bag is on another of your orders, which is being paid',
					'request',
					{ orderNumber },
				),
			);
	}
}

/** What the shopper's wallet and gift card balance paid on their own unpaid shop orders. */
export interface WaitingShares {
	/** The orders it is on. */
	orders: Order[];
	walletINR: number;
	/** Gift card money by lot, promotional money included. */
	draws: GiftCardDraw[];
}

/** An unpaid order as it stood once every gateway had answered. */
interface Judged {
	order: Order;
	/** How many payment attempts it had. */
	attempts: number;
	money: MoneyOn;
	/** The attempt a gateway may have money for (`atGateway`). */
	attemptId: string | null;
}

/**
 * The shopper's earlier order, unpaid and with no money on its way: a newer order may take its place. What their own
 * wallet or gift card balance paid on it goes back in the same step.
 */
export interface FreeOrder {
	kind: 'free';
	/** As it was read once every gateway had answered. */
	order: Order;
	/** How many payment attempts it had then. */
	attempts: number;
}

/** How the shopper's earlier order stands, asked when it holds a piece or a coupon their new order needs. */
export type EarlierOrder =
	| FreeOrder
	/** Paid, or money for it may be on its way: it is left alone. `unanswered`: its gateway could not be asked just now. */
	| { kind: 'beingPaid'; order: Order; unanswered: boolean }
	/** Cancelled meanwhile, so it holds nothing. */
	| { kind: 'gone' };

/**
 * Thrown inside the new order's step when the earlier order moved after it was judged: the step is undone, and Pay judges
 * the order again. An order that keeps moving is named as one being paid.
 */
export class EarlierOrderMoved extends ConflictException {
	readonly orderId: string;

	constructor(order: Order) {
		super(ownOrderBeingPaid(order.orderNumber, { kind: 'piece' }).getResponse());
		this.orderId = order.id;
	}
}

/**
 * The gateway that takes a NEW payment in a currency, as Settings › Payment method has it now (owner OD20; audit
 * IB-4): the shop's own currency goes to the INR gateway that is switched on, every other currency to the gateway for
 * foreign currencies while it takes new payments. Null when the one for this currency is switched off, or is a
 * gateway no adapter is built for: Pay then stays off, it never falls through to another gateway.
 *
 * Only new payments are routed. A payment already started is settled, refunded and answered by the gateway its own
 * attempt names (`gatewayNamed(attempt.gateway)`), whatever the switches say afterwards.
 *
 * Read from the saved settings each time: nothing is kept in this process, so every API copy routes alike. With no
 * routing service wired (unit tests), the settings are the ones a new shop starts with.
 */
export async function gatewayForNewPayment(
	currency: string,
	routing: Pick<PaymentRoutingService, 'current'> | null,
): Promise<PaymentGateway | null> {
	const settings = await routingNow(routing);
	const route = routePaymentGateway(currency, gatewayRoutingOf(settings));
	if ('problem' in route) return null;
	const built = PaymentGateway.safeParse(route.gateway);
	return built.success ? built.data : null;
}

/** Settings › Payment method as saved now. */
async function routingNow(routing: Pick<PaymentRoutingService, 'current'> | null): Promise<PaymentRoutingSettings> {
	return routing ? routing.current() : PaymentRoutingSettings.parse({});
}

@Injectable()
export class ShopPaymentsService {
	private readonly logger = new Logger('ShopPayments');

	constructor(
		private readonly orders: AdminOrdersService,
		private readonly stock: OrderStock,
		private readonly numbers: DocumentNumbersService,
		private readonly requests: PaymentRequestsService,
		private readonly currency: CurrencyService,
		@Inject(APP_CONFIG) private readonly config: AppConfig,
		@Inject(CHECKOUT_GATEWAYS) private readonly gateways: CheckoutGateways,
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly orderRepo: AdminOrderRepository,
		@Inject(PAYMENT_ATTEMPT_REPOSITORY) private readonly attempts: PaymentAttemptRepository,
		@Inject(ORDER_PAYMENT_REPOSITORY) private readonly payments: OrderPaymentRepository,
		@Inject(PAYMENT_REQUEST_REPOSITORY) private readonly paymentRequests: PaymentRequestRepository,
		@Inject(CART_REPOSITORY) private readonly carts: CartRepository,
		@Inject(COUPON_REPOSITORY) private readonly coupons: CouponRepository,
		@Inject(SHIPPING_RULE_REPOSITORY) private readonly shippingRules: ShippingRuleRepository,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Optional() @Inject(OrderNoticesService) private readonly notices: OrderNoticesService | null = null,
		/** Received payments in the books, inline (Postings and Convert brief P1); last so older callers keep working. */
		@Optional() @Inject(BooksPostingService) private readonly books: BooksPostingService | null = null,
		/** The shop's own refunds get their RF voucher (accounts brief C, D6); last for the same reason. */
		@Optional() @Inject(RefundVouchersService) private readonly refundVouchers: RefundVouchersService | null = null,
		/** How long a shop order may wait for payment before it is cancelled (Settings › Orders); last, like the two above. */
		@Optional()
		@Inject(ORDER_SETTINGS_REPOSITORY)
		private readonly orderSettings: OrderSettingsRepository | null = null,
		/** The customer wallet as a way to pay (owner, 29 Nov); last, like the ones above. */
		@Optional() @Inject(WalletService) private readonly wallet: Pick<WalletService, 'move'> | null = null,
		@Optional()
		@Inject(LedgerService)
		private readonly ledger: Pick<LedgerService, 'ensureRoleLedger'> | null = null,
		/** Brief 26 revision 8 (E2): a gateway takes payments only once it has a bank to pay into; last, like the above. */
		@Optional()
		@Inject(PaymentRoutingService)
		private readonly routing: Pick<PaymentRoutingService, 'gatewayReady' | 'current' | 'feeGstRate'> | null = null,
		// Payment disputes (30 Nov 2026): PayPal's dispute and reversal notices make drafts for staff to confirm; last.
		@Optional()
		@Inject(PaymentDisputesService)
		private readonly disputes: Pick<PaymentDisputesService, 'draft'> | null = null,
		// Gift cards (7 Dec 2026): issued once their order is paid; an order never paid gives its gift card money back.
		@Optional()
		@Inject(GiftCardsService)
		private readonly giftCards: Pick<GiftCardsService, 'issueForOrder' | 'returnSpend'> | null = null,
	) {}

	/* ------------------------------------------------------------------ the customer's wallet */

	/**
	 * The customer wallet's share of a new order (owner, 29 Nov): a received payment of its own (a tender, never a discount)
	 * with its receipt, the spend on the customer's wallet, and its posting (the wallet's ledger to Customer advances),
	 * all in the order's own transaction. A balance spent elsewhere meanwhile stops Pay with `wallet_balance_changed`.
	 */
	async spendWallet(
		order: Order,
		share: { takesINR: number; takes: number },
		context: TransactionContext,
		now: Date,
	): Promise<OrderPayment> {
		const customerId = walletOwner(order.buyer);
		if (!this.wallet || !this.ledger || !customerId)
			throw new ConflictException(codedRefusal('wallet_unavailable', 'The wallet is not available', 'wallet'));
		const ledgerId = await this.ledger.ensureRoleLedger(
			'customer_wallet',
			CUSTOMER_WALLET_LEDGER_NAME,
			'current_liabilities',
			null,
		);
		const paymentId = `pay_${randomUUID()}`;
		const payment = walletPayment({
			id: paymentId,
			order,
			share,
			// N4: which paper wallet money takes is one entry of core `MONEY_PAPERS`; a voucher is counted by the GST
			// registration of the place the order ships from, else the home registration.
			receiptNumber: await this.numbers.issue(
				{ money: 'walletSpend' },
				{
					date: now,
					locationId: order.shipsFromLocationId ?? null,
					holder: { kind: 'payment', id: paymentId },
					by: null,
				},
				context,
			),
			ledgerId,
			receivedOn: istDay(now),
			recordedBy: null,
			at: now.toISOString(),
		});
		await this.payments.save(payment, context);
		await this.wallet
			.move(
				{
					customerId,
					kind: 'spent',
					amountINR: share.takesINR,
					order: { id: order.id, number: order.orderNumber },
					document: { type: 'payment', id: payment.id, number: payment.receiptNumber },
					by: customerId,
				},
				now,
				context,
			)
			.catch((error: Error) => {
				if (error.message !== 'wallet_balance_short') throw error;
				throw new ConflictException(
					codedRefusal('wallet_balance_changed', 'Your wallet balance changed; please check again', 'wallet'),
				);
			});
		await this.books?.paymentReceived(payment, order, context, null);
		return payment;
	}

	/**
	 * Nothing is left to pay: the order is placed now, with no gateway step, as a gateway payment would place it. One
	 * rule for every such order, read from the order's own money (the order money rule and its payment status, through
	 * `AdminOrdersService.summary`): the wallet or the gift card balance paid it all, or its discounts took its whole
	 * price (a coupon for the whole price with free delivery, promotional gift card money). An order with something
	 * still due is answered as it stands, untouched, and the caller starts its gateway payment.
	 *
	 * Once, whoever asks. The order is read again inside the transaction and placed by a write guarded by its
	 * revision, so a second press, another tab or another API copy at the same moment either is run again by the
	 * database and finds the order placed, or is refused as stale and reads it again here. The bag is emptied in the
	 * step that places it; gift cards and "Order confirmed" follow from the one call that placed it.
	 */
	async placeWhenNothingDue(order: Order, now: Date): Promise<Order> {
		const at = now.toISOString();
		let placed = false;
		try {
			await this.transactions.withTransaction(async (context) => {
				placed = false;
				const current = await this.orders.get(order.id);
				if (current.status !== 'awaiting_payment') return;
				// Its pieces went back on sale meanwhile (the hold ended): Pay keeps them again first.
				if (current.lines.some((line) => keepsStock(line) && !line.held)) return;
				const { paymentStatus, balance } = await this.orders.summary(current, now);
				if (!paymentStatus || !isPlaceable(paymentStatus)) return;
				const kept: Order = {
					...current,
					holdUntil: null,
					lines: current.lines.map((line) => ({
						...line,
						held: line.role !== 'bundle' && !line.madeToOrder,
					})),
				};
				// What paid it, for the order's history: the balances' own payments, or nothing at all.
				const paidINR = balance?.paidINR ?? 0;
				const settled = await this.orders.settle(kept, kept.revision, SYSTEM, at, context, {
					kind: 'payment',
					detail: paidINR > 0 ? { method: 'wallet', amountINR: paidINR } : { nothingDue: true },
				});
				placed = await this.placedWithin(settled, at, context);
			});
		} catch (error) {
			// Another press or API copy changed the order at this moment. When it placed the order, that is this
			// call's answer too; anything else is a real failure.
			if ((await this.orders.get(order.id)).status === 'awaiting_payment') throw error;
		}
		const after = await this.orders.get(order.id);
		if (placed) await this.afterPlaced(order, after);
		return after;
	}

	/** What the gateway still has to take: the order less the wallet's and gift cards' shares (in rupees and its currency). */
	private async stillDue(order: Order): Promise<{ inr: number; amount: number }> {
		const wallet = (await this.payments.listByOrder(order.id)).filter(isBalanceShare);
		const inr = wallet.reduce((sum, p) => sum + Math.round(p.amountINR * 100), 0);
		const own = wallet.reduce((sum, p) => sum + Math.round(p.amount * 100), 0);
		const total = order.currency === 'INR' ? order.totalINR : order.totalPaid;
		return {
			inr: (Math.round(order.totalINR * 100) - inr) / 100,
			amount: (Math.round(total * 100) - (order.currency === 'INR' ? inr : own)) / 100,
		};
	}

	/* ------------------------------------------------------------------ starting a payment */

	/**
	 * The gateway that takes a new payment in this currency: the one Settings › Payment method routes it to
	 * (`gatewayForNewPayment`), once its keys are set and (revision 8, E2) it has a bank to pay into.
	 */
	private async readyGateway(currency: string) {
		const gatewayId = await gatewayForNewPayment(currency, this.routing);
		const port = gatewayId ? gatewayNamed(this.gateways, gatewayId) : null;
		if (!gatewayId || !port || !this.routing) return port;
		return (await this.routing.gatewayReady(gatewayId)) ? port : null;
	}

	/**
	 * A new attempt for an order waiting for payment, and the hand-off to the gateway. A press within a minute of the
	 * last one answers with the same hand-off, so a double click can't start two payments. The attempt's row is written
	 * before the gateway is asked and only one press writes it, so of two at the same moment (two tabs, two API copies)
	 * one asks the gateway and the other answers with what that one was given.
	 */
	async start(order: Order, locale: string, now = new Date()): Promise<PaymentAttempt> {
		const previous = await this.attempts.listByOrder(order.id);
		const last = previous[previous.length - 1];
		if (last?.state === 'pending' && withinTheMinute(last.createdAt, now)) return this.startedBy(last);
		// The customer wallet's share is paid already; the gateway takes the rest.
		const due = await this.stillDue(order);
		const amount = due.amount;
		// A gateway is never asked for nothing. An order with nothing due is placed by `placeWhenNothingDue` before
		// this is reached; one that the money rule does not place with nothing due (its goods have no price) is not
		// for a gateway either.
		if (!(Math.round(amount * 100) > 0)) {
			throw new ConflictException(codedRefusal('nothing_to_pay', 'There is nothing to pay on this order', 'pay'));
		}
		const port = await this.readyGateway(order.currency);
		if (!port) {
			throw new ConflictException(codedRefusal('pay_blocked', 'Pay is off', 'currency', { reason: 'noGateway' }));
		}
		const at = now.toISOString();
		const attempt: PaymentAttempt = {
			id: attemptIdFor(order.orderNumber, previous.length + 1),
			orderId: order.id,
			gateway: port.gateway,
			currency: order.currency,
			amountMinor: Math.round(amount * 100),
			amountINR: due.inr,
			state: 'pending',
			gatewayOrderId: null,
			gatewayReference: null,
			handoff: null,
			failureReason: null,
			reviewReason: null,
			refund: null,
			checks: 0,
			// The check table's first step always exists, so a new attempt always has its first check.
			nextCheckAt: (nextAttemptCheck(now, 0) as Date).toISOString(),
			lastCheckedAt: null,
			createdAt: at,
			updatedAt: at,
		};
		const { returnUrl, cancelUrl } = this.returnUrls(attempt, locale);
		if (!(await this.attempts.claim(attempt))) return this.startedBy(attempt);
		try {
			const intent = await port.createPayment({
				attemptId: attempt.id,
				amountMinor: attempt.amountMinor,
				currency: attempt.currency,
				returnUrl,
				cancelUrl,
			});
			attempt.handoff = intent.handoff;
			attempt.gatewayOrderId = intent.auditRecord['paypal_order_id'] ?? null;
		} catch (error) {
			// The shopper can press Pay again on the same order; the pieces stay held meanwhile.
			await this.attempts.save({
				...attempt,
				state: 'failed',
				failureReason: 'The payment could not start',
				nextCheckAt: null,
			});
			this.logger.warn(`Payment for ${order.orderNumber} could not start: ${reasonOf(error)}`);
			throw notStarted();
		}
		return this.attempts.save(attempt);
	}

	/** The attempt another press has started, once the gateway has answered that press. */
	private async startedBy(attempt: Pick<PaymentAttempt, 'id'>): Promise<PaymentAttempt> {
		const started = await lookAgain(async () => {
			const row = await this.attempts.findById(attempt.id);
			return row?.handoff || row?.state === 'failed' ? row : null;
		});
		if (!started?.handoff) throw notStarted();
		return started;
	}

	/**
	 * Where the gateway sends the shopper back. CCAvenue posts to the one registered address on the API
	 * host (`CCAVENUE_RETURN_URL`), which then sends the browser to the shop; PayPal returns straight to
	 * the shop's return page, which asks this API.
	 */
	private returnUrls(attempt: PaymentAttempt, locale: string): { returnUrl: string; cancelUrl: string } {
		if (attempt.gateway === 'ccavenue') {
			const registered = this.config.payments.ccavenue.returnUrl;
			if (!registered) throw new ServiceUnavailableException('The INR gateway has no return address');
			return { returnUrl: registered, cancelUrl: registered };
		}
		const page = this.resultPage(attempt.id, locale);
		return { returnUrl: page, cancelUrl: `${page}&cancelled=1` };
	}

	/** The shop page that shows how a payment ended. */
	resultPage(attemptId: string, locale: string): string {
		const shop = this.config.media.shopOrigin?.replace(/\/$/, '');
		if (!shop) throw new ServiceUnavailableException('SHOP_ORIGIN is not set');
		return `${shop}/${locale}/checkout/payment-return?attempt=${encodeURIComponent(attemptId)}`;
	}

	/* ------------------------------------------------------------------ answers from the gateway */

	/** CCAvenue's post to the return address: a claim, judged beside a status enquiry. */
	async ccavenueReturn(form: unknown, now = new Date()): Promise<PaymentAttempt | null> {
		const port = this.gateways.inr;
		if (!port || port.gateway !== 'ccavenue') return null;
		let claim: PaymentReport;
		try {
			claim = await port.verifyCallback(form);
		} catch {
			return null;
		}
		const attempt = await this.attempts.findById(claim.attemptId);
		return attempt ? this.settle(attempt, claim, now) : null;
	}

	/** PayPal's webhook: identifies the attempt (or our payment request); the status enquiry decides. */
	async paypalWebhook(
		headers: Readonly<Record<string, string | undefined>>,
		rawBody: string,
		now = new Date(),
	): Promise<'handled' | 'ignored' | 'unverified'> {
		const port = this.gateways.paypal;
		if (!port || !(await port.verifyWebhook(headers, rawBody).catch(() => false))) return 'unverified';
		const event = JSON.parse(rawBody) as PayPalEvent;
		const type = event.event_type ?? '';
		const resource = event.resource ?? {};
		if (isDisputeEvent(type)) {
			// A dispute or chargeback: a draft on its order, never a change to the payment here (staff confirm it).
			const notice = paypalDisputeNotice(event as PayPalDisputeEvent, now);
			if (!notice || !this.disputes) return 'ignored';
			return (await this.disputes.draft(notice, now)) ? 'handled' : 'ignored';
		}
		if (type.startsWith('INVOICING.INVOICE.') && resource.invoice?.id) {
			const request = await this.paymentRequests.findByGatewayRequestId('paypal', resource.invoice.id);
			if (!request) return 'ignored';
			await this.requests.check(request.orderId, request.id, SYSTEM, now);
			return 'handled';
		}
		const attemptId =
			type === 'CHECKOUT.ORDER.APPROVED' ? resource.purchase_units?.[0]?.custom_id : resource.custom_id;
		const paypalOrderId =
			type === 'CHECKOUT.ORDER.APPROVED' ? resource.id : resource.supplementary_data?.related_ids?.order_id;
		if (!attemptId) return 'ignored';
		const attempt = await this.attempts.findById(attemptId);
		if (!attempt || attempt.gateway !== 'paypal') return 'ignored';
		if (paypalOrderId && attempt.gatewayOrderId && paypalOrderId !== attempt.gatewayOrderId) return 'ignored';
		await this.settle(attempt, undefined, now);
		return 'handled';
	}

	/** The shop's return page (PayPal's return or cancel, or after CCAvenue): the shopper's own attempts only. */
	async confirm(
		attemptId: string,
		input: CheckoutConfirm,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<CheckoutPaymentOutcome> {
		let { attempt, order } = await this.owned(attemptId, principal);
		if (input.cancelled && attempt.state === 'pending') {
			// The shopper pressed Cancel at the gateway: let the hold go now (OD1). The attempt itself
			// changes only on the gateway's word; a payment that still arrives follows the late rule.
			order = await this.releaseHold(order, attempt, 'cancelledAtGateway', now);
			return this.outcome(attempt, order, 'cancelled');
		}
		attempt = await this.settle(attempt, undefined, now);
		return this.outcome(attempt, await this.orders.get(attempt.orderId));
	}

	/** How an attempt ended, for the shop's return page. */
	async outcomeFor(
		attemptId: string,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<CheckoutPaymentOutcome> {
		const { attempt, order } = await this.owned(attemptId, principal);
		return this.outcome(attempt, order);
	}

	/**
	 * Asks the gateway about one attempt and applies core's decision. Safe to repeat: the same answer
	 * decides `duplicate`, and a payment is recorded once by its gateway reference.
	 */
	async settle(attempt: PaymentAttempt, claim: PaymentReport | undefined, now = new Date()): Promise<PaymentAttempt> {
		return (await this.ask(attempt, claim, now)).attempt;
	}

	/**
	 * `settle`, also saying whether the gateway left the question unanswered (it could not be reached), and what it
	 * answered (`status`: null when it holds no record; left out when no answer came or no gateway is built for it).
	 */
	private async ask(
		attempt: PaymentAttempt,
		claim: PaymentReport | undefined,
		now: Date,
	): Promise<{ attempt: PaymentAttempt; unanswered: boolean; status?: PaymentReport | null }> {
		const port = gatewayNamed(this.gateways, attempt.gateway);
		if (!port) return { attempt, unanswered: false };
		let status: PaymentReport | null;
		try {
			status = await port.fetchPaymentStatus({
				attemptId: attempt.id,
				gatewayReference: attempt.gateway === 'paypal' ? attempt.gatewayOrderId : attempt.gatewayReference,
			});
		} catch (error) {
			this.logger.warn(`Status of ${attempt.id} could not be read: ${reasonOf(error)}`);
			return { attempt: await this.unmovedBy(attempt, now), unanswered: true };
		}
		return { attempt: await this.decide(attempt, status, claim, now), unanswered: false, status };
	}

	/** Applies core's decision on the gateway's answer to one attempt. */
	private async decide(
		attempt: PaymentAttempt,
		status: PaymentReport | null,
		claim: PaymentReport | undefined,
		now: Date,
	): Promise<PaymentAttempt> {
		// PayPal's return carries only its order id, not a state: identification, not a claim.
		const decision = decidePaymentResult(
			{
				attemptId: attempt.id,
				amountMinor: attempt.amountMinor,
				currency: attempt.currency,
				state: attempt.state,
				gatewayReference: attempt.gatewayReference,
			},
			status,
			attempt.gateway === 'ccavenue' ? claim : undefined,
		);
		switch (decision.kind) {
			case 'pending':
			case 'duplicate':
				return this.unmovedBy(attempt, now);
			case 'review':
				return this.review(attempt, decision.reason, now);
			case 'apply': {
				// decidePaymentResult answers a pending status with `pending`, never with `apply`: nothing is asked again.
				const next: PaymentAttempt = {
					...attempt,
					...this.asked(attempt, now),
					state: decision.state,
					gatewayReference: decision.gatewayReference ?? attempt.gatewayReference,
					failureReason: status?.failureReason?.slice(0, 300) ?? attempt.failureReason,
					reviewReason: null,
					nextCheckAt: null,
				};
				if (PAID.has(decision.state)) return this.paid(next, status as PaymentReport, now);
				if (decision.state === 'failed' || decision.state === 'cancelled') return this.unpaid(next, now);
				const moved = await this.transactions.withTransaction(async (context) => {
					const saved = await this.move(next, context);
					if (saved) await this.unflaggedWithin(await this.orders.get(next.orderId), next, context);
					return saved;
				});
				return moved ?? this.asItStands(next);
			}
		}
	}

	/** What every status enquiry leaves on an attempt: when it was asked, and when to ask again (it stops after two days). */
	private asked(attempt: PaymentAttempt, now: Date): PaymentAttemptAnswer {
		const at = now.toISOString();
		return {
			lastCheckedAt: at,
			updatedAt: at,
			nextCheckAt:
				attempt.state === 'pending'
					? (nextAttemptCheck(new Date(attempt.createdAt), attempt.checks + 1)?.toISOString() ?? null)
					: null,
		};
	}

	/**
	 * The attempt as it stands now, for an answer that came after a newer one was saved (the return page, the server
	 * notice and the timed check may ask at the same moment). The older answer changes nothing.
	 */
	private async asItStands(attempt: Pick<PaymentAttempt, 'id'>): Promise<PaymentAttempt> {
		// An attempt is never deleted.
		return (await this.attempts.findById(attempt.id)) as PaymentAttempt;
	}

	/** An enquiry that moves nothing: counted, while the attempt still stands as it was asked about. */
	private async unmovedBy(attempt: PaymentAttempt, now: Date): Promise<PaymentAttempt> {
		return (
			(await this.attempts.answered(attempt.id, [attempt.state], this.asked(attempt, now))) ??
			this.asItStands(attempt)
		);
	}

	/**
	 * Saves the answer that moves an attempt to `next`: the answer's own fields, while the stored attempt may still make
	 * that move. Null when a newer answer has moved it on; then nothing is saved.
	 */
	private move(
		next: PaymentAttempt,
		context?: TransactionContext,
		refund?: NonNullable<PaymentAttempt['refund']>,
	): Promise<PaymentAttempt | null> {
		const { state, reviewReason, nextCheckAt, lastCheckedAt, updatedAt, gatewayReference, failureReason } = next;
		return this.attempts.answered(
			next.id,
			attemptStatesBefore(state),
			{
				state,
				reviewReason,
				nextCheckAt,
				lastCheckedAt,
				updatedAt,
				// Left out when neither this answer nor an earlier one gave it, so one saved meanwhile stays.
				...(gatewayReference ? { gatewayReference } : {}),
				...(failureReason ? { failureReason } : {}),
				...(refund ? { refund } : {}),
			},
			context,
		);
	}

	/** `review`: change nothing, flag the order for staff, keep asking (the record may just be late). */
	private async review(attempt: PaymentAttempt, reason: string, now: Date): Promise<PaymentAttempt> {
		// The reason on the attempt and the flag on its order are one step: staff see the flag, never the attempt alone.
		const saved = await this.transactions.withTransaction(async (context) => {
			const answer = { ...this.asked(attempt, now), reviewReason: reason };
			const moved = await this.attempts.answered(attempt.id, [attempt.state], answer, context);
			if (moved) await this.flagWithin(await this.orders.get(attempt.orderId), attempt.id, reason, now, context);
			return moved;
		});
		if (!saved) return this.asItStands(attempt);
		this.logger.warn(`Attempt ${attempt.id} needs a person: ${reason}`);
		return saved;
	}

	private async flag(orderId: string, attemptId: string, reason: string, now: Date): Promise<void> {
		await this.flagAsRead(await this.orders.get(orderId), attemptId, reason, now);
	}

	/** The flag on the order as it was read: one that changed since is left as it is. */
	private async flagAsRead(order: Order, attemptId: string, reason: string, now: Date): Promise<void> {
		await this.flagWithin(order, attemptId, reason, now).catch(() => undefined);
	}

	/** The flag on the order, in the step of what it tells about when there is one: it is saved, or nothing is. */
	private async flagWithin(
		order: Order,
		attemptId: string,
		reason: string,
		now: Date,
		context?: TransactionContext,
	): Promise<void> {
		if (order.paymentReview?.attemptId === attemptId && order.paymentReview.reason === reason) return;
		const next: Order = { ...order, paymentReview: { attemptId, reason, at: now.toISOString() } };
		await this.orderRepo.update(next, order.revision, context, metaOf(next));
	}

	/* ------------------------------------------------------------------ paid */

	private async paid(attempt: PaymentAttempt, status: PaymentReport, now: Date): Promise<PaymentAttempt> {
		try {
			try {
				return await this.paidAsFound(attempt, status, now);
			} catch (error) {
				// Staff cancelled the order between reading it and saving the payment (on this API copy or another): the
				// save was undone, so the payment now takes the cancelled order's way, read afresh: refunded in full
				// (wallet brief v4 Q18 A), or kept again after the not-paid cancel (OD1). A cancelled order never meets
				// this again.
				if (!(error instanceof OrderCancelledMeanwhile)) throw error;
				return await this.paidAsFound(attempt, status, now);
			}
		} catch (error) {
			// The gateway holds the buyer's money and this side could not save it. The attempt stays as it was, so the
			// sweep asks the gateway again and records the payment when it can; until then the order says so under
			// Needs attention, never only a line in the log. A refusal that named its own reason on the order keeps it.
			await this.notRecorded(attempt, now);
			throw error;
		}
	}

	/** Runs a payment's save again when someone saved the order at that moment: it was undone, and reads it afresh. */
	private async overSaves<T>(save: () => Promise<T>): Promise<T> {
		for (let retry = 0; ; retry += 1) {
			try {
				return await save();
			} catch (error) {
				if (retry === 4 || !savedMeanwhile(error)) throw error;
			}
		}
	}

	/** Flags the order of a paid attempt whose payment could not be saved, unless this attempt is flagged already. */
	private async notRecorded(attempt: PaymentAttempt, now: Date): Promise<void> {
		try {
			const order = await this.orders.get(attempt.orderId);
			if (order.paymentReview?.attemptId === attempt.id) return;
			await this.flag(attempt.orderId, attempt.id, 'paymentNotRecorded', now);
		} catch (error) {
			this.logger.warn(
				`Attempt ${attempt.id} paid but not recorded, and its order could not be flagged: ${reasonOf(error)}`,
			);
		}
	}

	/** The attempt has its final answer: the flag it left on its order until then comes off, in the answer's own step. */
	private async unflaggedWithin(order: Order, attempt: PaymentAttempt, context?: TransactionContext): Promise<Order> {
		if (!flaggedUntilAnswered(order, attempt)) return order;
		const next: Order = { ...order, paymentReview: null };
		return this.orderRepo.update(next, order.revision, context, metaOf(next));
	}

	private async paidAsFound(attempt: PaymentAttempt, status: PaymentReport, now: Date): Promise<PaymentAttempt> {
		const order = await this.orders.get(attempt.orderId);
		const reference = attempt.gatewayReference ?? attempt.id;
		if (order.status === 'cancelled') {
			// Cancelled as not paid, then paid after all (owner, 2026-11-27): OD1, as for a payment after the hold.
			// Its wallet share already went back to the wallet: the order can't be paid again as it was, so this money
			// goes back too (reopening would leave the order short of the share and cancel it again). So did promotional
			// gift card money, which is a discount on the order and no payment.
			const shareBack =
				!!order.giftCardDiscounts?.length ||
				(await this.payments.listByOrder(order.id)).some(
					(p) =>
						(p.method === 'wallet' && p.state === 'refunded') ||
						(p.method === 'giftCard' && p.state === 'void'),
				);
			if (cancelledAsUnpaid(order) && !shareBack)
				return this.keepAgainOrRefund(attempt, status, order, reference, now, true);
			return this.refund(attempt, status, order, [], 'orderCancelled', now);
		}
		if (
			order.status === 'awaiting_payment' &&
			!holdIsLive(order.holdUntil, now) &&
			!order.lines.some((l) => l.held)
		) {
			return this.keepAgainOrRefund(attempt, status, order, reference, now, false);
		}
		return this.record(attempt, status, order, reference, now, false);
	}

	/**
	 * Paid after the hold ended (OD1): the pieces are kept again if every one is still free and the order goes ahead
	 * (`reopen`: out of the not-paid cancel); otherwise the whole payment is refunded and the sold lines named. Only "out
	 * of stock" means a piece has sold: after anything else that stops the save the attempt stays as it was, and the
	 * sweep tries again.
	 */
	private async keepAgainOrRefund(
		attempt: PaymentAttempt,
		status: PaymentReport,
		order: Order,
		reference: string,
		now: Date,
		reopen: boolean,
	): Promise<PaymentAttempt> {
		const soldOut = await this.stock.unavailableLines(order);
		if (soldOut.length) return this.refund(attempt, status, order, soldOut, 'soldOutBeforePayment', now);
		try {
			return await this.record(attempt, status, order, reference, now, true, reopen);
		} catch (error) {
			const sku = shortSku(error);
			if (sku === null) throw error;
			const sold = order.lines.filter((line) => line.sku === sku).map((line) => line.lineId ?? line.sku);
			return this.refund(attempt, status, order, sold, 'soldOutBeforePayment', now);
		}
	}

	/** Records the payment once, keeps the pieces when asked, and places the order (settle). */
	private async record(
		attempt: PaymentAttempt,
		status: PaymentReport,
		order: Order,
		reference: string,
		now: Date,
		reserveAgain: boolean,
		reopen = false,
	): Promise<PaymentAttempt> {
		const at = now.toISOString();
		const placedBefore = order.status !== 'awaiting_payment' && !reopen;
		// The order another payment with this gateway reference belongs to, when it is not this one (below).
		let onAnotherOrder: string | null = null;
		let placed = false;
		// What follows from the payment is in its step: a server that stops leaves it unrecorded, to be asked about again.
		const follow = async (paid: Order, context: TransactionContext) => {
			await this.flagAfterPaid(paid, attempt, placedBefore, now, context);
			if (!placedBefore) placed = await this.placedWithin(paid, at, context);
		};
		const save = async (context: TransactionContext) => {
			onAnotherOrder = null;
			placed = false;
			// A newer answer has settled this attempt: its payment, its order and what follows are that answer's.
			const savedAttempt = await this.move(attempt, context);
			if (!savedAttempt) return null;
			// The order as it is now, before the payment is saved: staff may have cancelled it since it was read.
			let current = await this.orders.get(order.id);
			// A gateway reference is recorded once. Found on another order, it is not this payment: nothing is saved here,
			// and this order is flagged for a person, because the gateway says this attempt is paid and no payment of it
			// is on this order. Found on this order, it is this payment reported again: nothing more to save, unless the
			// order still waits for it. Then a refund was begun and the server stopped after recording the payment
			// (`refund`); the pieces are free again, so the order goes ahead with the payment it has.
			const recorded = await this.payments.findByGatewayReference(attempt.gateway, reference);
			if (recorded && recorded.orderId !== order.id) {
				onAnotherOrder = recorded.orderId;
				await this.flagWithin(current, attempt.id, 'referenceOnAnotherOrder', now, context);
				return savedAttempt;
			}
			if (recorded && current.status !== 'awaiting_payment' && current.status !== 'cancelled') {
				await follow(current, context);
				return savedAttempt;
			}
			if (current.status === 'cancelled') {
				// Never onto a cancelled order: undone here, and paid() sends it the cancelled order's way.
				if (!reopen) throw new OrderCancelledMeanwhile();
				// Cancelled as not paid, paid now with every piece free: it waits for this payment again, which places it.
				current = { ...current, status: 'awaiting_payment', closedAt: null };
			}
			if (!recorded) {
				const payment = await this.paymentOf(attempt, status, reference, now, context);
				await this.payments.save(payment, context);
				// The customer has paid: kept even when the books can't take it (AP-D2), for Post them.
				await this.books?.paymentReceived(payment, order, context, null);
			}
			if (current.status === 'awaiting_payment') {
				if (reserveAgain) current = await this.stock.keepAgain(current, null, context, at);
				current = {
					...current,
					holdUntil: null,
					lines: current.lines.map((line) => ({
						...line,
						held: line.role !== 'bundle' && !line.madeToOrder,
					})),
				};
			}
			const settled = await this.orders.settle(current, current.revision, SYSTEM, at, context, {
				kind: 'payment',
				detail: {
					gateway: attempt.gateway,
					reference,
					attempt: attempt.id,
					amountINR: attempt.amountINR,
					...(reopen ? { afterCancel: true } : {}),
				},
			});
			await follow(settled, context);
			return savedAttempt;
		};
		const saved = await this.overSaves(() => this.transactions.withTransaction(save));
		if (!saved) return this.asItStands(attempt);
		if (onAnotherOrder) {
			this.logger.warn(
				`Attempt ${attempt.id} is paid at ${attempt.gateway} under a reference already recorded on order ${onAnotherOrder}`,
			);
		}
		if (placed) await this.afterPlaced(order, await this.orders.get(order.id));
		return saved;
	}

	/**
	 * The order's flag for a person once a payment is on it: "Paid twice" when the order was paid already and money now
	 * lies over, and off again for what this attempt had left there until its answer. In the payment's own step.
	 */
	private async flagAfterPaid(
		order: Order,
		attempt: PaymentAttempt,
		placedBefore: boolean,
		now: Date,
		context: TransactionContext,
	): Promise<void> {
		const paidAhead = placedBefore && (order.balance?.paidAheadINR ?? 0) > 0;
		if (paidAhead && order.paymentReview?.reason !== 'paidTwice') {
			await this.flagWithin(order, attempt.id, 'paidTwice', now, context);
			return;
		}
		await this.unflaggedWithin(order, attempt, context);
	}

	private async paymentOf(
		attempt: PaymentAttempt,
		status: PaymentReport,
		reference: string,
		now: Date,
		context: TransactionContext,
	): Promise<OrderPayment> {
		const receivable = status.receivable;
		const paymentId = `pay_${randomUUID()}`;
		const payment: OrderPayment = {
			id: paymentId,
			orderId: attempt.orderId,
			method: 'gateway',
			state: 'received',
			amountINR: attempt.amountINR,
			currency: attempt.currency,
			amount: attempt.amountMinor / 100,
			reference,
			gateway: { id: attempt.gateway, attemptId: attempt.id, reference, requestId: null },
			paypal: receivable
				? {
						grossAmount: receivable.grossAmount,
						grossCurrency: receivable.grossCurrency,
						paypalFee: receivable.fee,
						netAmount: receivable.net,
						receivableINR: receivable.receivableINR,
						exchangeRate: receivable.exchangeRate,
						source: 'capture',
					}
				: null,
			collector: null,
			collectedBy: null,
			receivedOn: istDay(now),
			// N4: a receipt voucher while the order has no tax invoice (an advance, as money paid at checkout is), a money
			// receipt after; a voucher is counted by the GST registration of the place the order ships from, else home's.
			receiptNumber: await this.numbers.issue(
				{ money: 'order', orderId: attempt.orderId },
				{
					date: now,
					locationId: (await this.orders.get(attempt.orderId)).shipsFromLocationId ?? null,
					holder: { kind: 'payment', id: paymentId },
					by: null,
				},
				context,
			),
			note: null,
			proofMediaId: null,
			recordedBy: null,
			recordedAt: now.toISOString(),
		};
		// Brief 26 revision 8 (R8-D2): what it should bring into a payout, from the gateway's record or agreed charge.
		const agreed = (await this.routing?.current())?.expectedCharges ?? {};
		const feeGstRate = (await this.routing?.feeGstRate(istDay(now))) ?? null;
		return { ...payment, expected: expectedSettlement(payment, agreed, status.wayOfPaying ?? 'card', feeGstRate) };
	}

	/**
	 * MC-12 (owner, 12 Dec 2026): the order is placed, by this settler or by another at the same moment (CCAvenue's return
	 * and its server notice, a second API copy). The one whose conditional write marks the order empties the bag, in the
	 * step that placed it, and runs what follows (`afterPlaced`); every other gets false here, so each runs once. False
	 * too while the money doesn't place it yet.
	 */
	private async placedWithin(order: Order, at: string, context: TransactionContext): Promise<boolean> {
		if (order.status !== 'placed' || !(await this.orderRepo.markPlacedEffects(order.id, at))) return false;
		await this.takeFromBag(order, context);
		return true;
	}

	/** After the step that placed the order: its gift cards, and Order confirmed. */
	private async afterPlaced(before: Order, after: Order): Promise<void> {
		// Its gift cards are issued now (and sent, unless they wait for their day); a failure is left for the round.
		if (after.giftCards?.length)
			await this.giftCards?.issueForOrder(after.id).catch((error: unknown) => {
				this.logger.warn(`Gift cards on ${after.orderNumber} not issued yet: ${reasonOf(error)}`);
			});
		await this.orders.tell(before, after);
	}

	/**
	 * The lines of a placed order leave the shopper's bag, in the step that placed it, as its coupon uses are spent there
	 * (`AdminOrdersService.settle`), whoever recorded the money. A bag line is known by its
	 * own id, which the order's line keeps from the moment it was made (`lineId`), so exactly the lines that were
	 * ordered go, however the product or its variation is named on either side; a line added since stays.
	 */
	private async takeFromBag(order: Order, context: TransactionContext): Promise<void> {
		const customerId = order.buyer?.customerId ?? order.userId;
		if (customerId) {
			const cart = await this.carts.findByUserId(customerId);
			if (cart) {
				const named = (line: { productId: string; variationId?: string | null }) =>
					`${line.productId}:${line.variationId ?? ''}`;
				const ordered = new Set(order.lines.flatMap((line) => (line.lineId ? [line.lineId] : [])));
				// An order line from before lines kept their bag line's id is found by what it names, as it always was.
				const orderedByName = new Set(order.lines.filter((line) => !line.lineId).map(named));
				const cards = new Set((order.giftCards ?? []).map((card) => card.lineId));
				const kept = cart.lines.filter(
					(line) => !ordered.has(line.id) && !orderedByName.has(named(line)) && !cards.has(line.id),
				);
				if (kept.length !== cart.lines.length) await this.carts.save({ ...cart, lines: kept }, context);
			}
		}
	}

	/**
	 * Paid, but the pieces can't be kept (OD1): the payment is recorded, the order is cancelled with the sold lines
	 * named, and the whole payment goes back. Since the audit verdict of 23 Dec 2026 (RR-02, RR-03 on this path) the
	 * refund follows the one refund path:
	 *
	 * 1. Intent: in ONE transaction the attempt, the cancelled order and the refund voucher are saved, the voucher under
	 *    this refund's own event key with the payment's cap taken. PayPal and wallet money goes to the wallet in that
	 *    same transaction (no gateway is asked, so its voucher is refunded there and then).
	 * 2. Only then is the gateway asked, with the reference the voucher keeps (a retry can never refund twice).
	 * 3. The answer is saved on that voucher alone: the payment's refunded total, the books and the order's summary
	 *    follow it. "Duplicate" is read from the gateway's own refund list, never taken as refunded; no answer waits.
	 *
	 * Two answers for one attempt at the same moment (the return and the webhook, two API copies): the intent's
	 * transaction writes the attempt's own refund record, so one saves the intent and the other, run again by the
	 * database after the first has finished, finds the attempt already being refunded and leaves it to the first. A
	 * refund the gateway refuses or does not answer is flagged for staff and stays on its voucher, which the timed
	 * re-ask and the voucher's own page resume.
	 */
	private async refund(
		attempt: PaymentAttempt,
		status: PaymentReport,
		order: Order,
		soldOutLineIds: string[],
		reason: 'soldOutBeforePayment' | 'orderCancelled',
		now: Date,
	): Promise<PaymentAttempt> {
		const at = now.toISOString();
		const reference = attempt.gatewayReference ?? attempt.id;
		const refundReference = `R${attempt.id.replace(/[^A-Za-z0-9]/g, '')}`.slice(0, 30);
		const eventKey = refundEvent.automatic(refundReference);
		let payment = await this.payments.findByGatewayReference(attempt.gateway, reference);
		if (!payment) {
			payment = await this.transactions.withTransaction(async (context) => {
				const row = await this.paymentOf(attempt, status, reference, now, context);
				await this.payments.save(row, context);
				// The money came in before it goes back: its receipt posts here, the refund voucher reverses it.
				await this.books?.paymentReceived(row, order, context, null);
				return row;
			});
		}
		const savedPayment = payment;
		// Owner, 29 Nov: PayPal money is never sent back through PayPal; its refund voucher puts it in the customer's
		// wallet, inside the intent's own transaction, so a payment never reads Refunded (and the shopper is never told
		// so) without the money in the wallet. Every other payment waits for its gateway's answer.
		const toWallet = refundsToWallet(savedPayment);
		const outcomeAsked = toWallet ? 'accepted' : 'unknown';
		const voucherReason = reason === 'soldOutBeforePayment' ? 'sold_out_before_payment' : 'paid_after_cancel';
		const told = reason === 'soldOutBeforePayment' ? 'order_refunded_sold_out' : 'refund_processed';
		const place = `refund:${attempt.id}`;
		let intent: { attempt: PaymentAttempt; voucher: RefundVoucher | null };
		try {
			intent = await this.transactions.withTransaction(async (context) => {
				// Read here, in the transaction: another answer for this attempt may have saved its refund already, or
				// recorded its payment on the order (every piece was free after all).
				const stored = await this.asItStands(attempt);
				const next = stored.refund
					? null
					: await this.move(attempt, context, {
							reference: refundReference,
							outcome: outcomeAsked,
							soldOutLineIds,
							at,
						});
				if (!next) return { attempt: stored, voucher: null };
				const current = await this.orders.get(order.id);
				const cancelled: Order =
					current.status === 'awaiting_payment'
						? {
								...current,
								status: 'cancelled',
								holdUntil: null,
								statusTimeline: [...current.statusTimeline, { status: 'cancelled', at }],
								history: [
									...current.history,
									historyEntry(SYSTEM, at, 'status', {
										from: current.status,
										to: 'cancelled',
										// A gateway refund is told once its gateway has answered (step 3).
										messages:
											toWallet && reason === 'soldOutBeforePayment'
												? this.orders.told(current, ['order_refunded_sold_out'], place)
												: [],
										detail: { reason, soldOutLines: soldOutLineIds.join(',') },
									}),
								],
							}
						: current;
				await this.orders.settle(cancelled, current.revision, SYSTEM, at, context, {
					kind: 'payment',
					// Already cancelled: the refund's own message is listed here (a cancel made here lists it on the cancel).
					messages: cancelled === current && toWallet ? this.orders.told(current, [told], place) : [],
					detail: {
						refund: refundReference,
						outcome: outcomeAsked,
						attempt: attempt.id,
						gateway: attempt.gateway,
						amountINR: attempt.amountINR,
						// Cancelled earlier as not paid: this row names what sold (a cancel made here names it itself).
						...(cancelled === current && soldOutLineIds.length
							? { soldOutLines: soldOutLineIds.join(',') }
							: {}),
					},
				});
				// Never placed, so its coupon uses come back with the cancel; one already given back changes nothing.
				await giveCouponUsesBack(this.coupons, cancelled, 0, context);
				// The intent, on the order as this step left it (a read here would see the copy from before the
				// transaction): the voucher under this refund's own key, with the payment's cap taken; the order's summary
				// is worked out again with it. Wallet money is refunded here; a gateway's waits to be asked.
				const voucher = await this.voucherWithin(
					cancelled,
					savedPayment,
					{ reference: refundReference, outcome: outcomeAsked, reason: voucherReason },
					now,
					context,
				);
				// The order ends cancelled: its wallet share goes back to the wallet in the same step.
				if (cancelled.status === 'cancelled') await this.sharesBack(cancelled, now, context);
				// The message waits with its voucher: it goes once the money has gone back, whichever answer says so.
				if (voucher?.eventKey === eventKey) {
					const names = { attemptId: attempt.id, refundVoucherId: voucher.id };
					await this.notices?.wait(cancelled, [told], names, context, place);
				}
				return { attempt: next, voucher };
			});
		} catch (error) {
			await this.flag(order.id, attempt.id, 'refundVoucherNotMade', now);
			throw error;
		}
		// Another answer for this attempt was saved first: the refund, or the payment on its order, is that answer's.
		if (!intent.voucher) return intent.attempt;
		let saved = intent.attempt;
		// Steps 2 and 3, on the voucher's own row: the gateway's refund list is read for this reference, the refund is
		// asked for when the gateway holds none, and the answer is saved on the voucher. A voucher made for another
		// refund of this payment (nothing was left for this one) is never sent from here.
		const refunds = this.refundVouchers;
		let voucher: RefundVoucher = intent.voucher;
		if (voucher.eventKey === eventKey && voucher.status !== 'refunded' && refunds) {
			const made = voucher;
			voucher = await refunds.retry(made.id, null, now).catch((error: unknown) => {
				this.logger.warn(`Refund of ${attempt.id} could not be sent: ${reasonOf(error)}`);
				// As it stands now: the timed re-ask or a person may have answered it at this very moment.
				return refunds.get(made.id).catch(() => made);
			});
		}
		const refunded = voucher.eventKey === eventKey && voucher.status === 'refunded';
		const outcome: NonNullable<PaymentAttempt['refund']>['outcome'] = refunded
			? 'accepted'
			: voucher.status === 'failed'
				? 'refused'
				: 'unknown';
		if (outcome !== outcomeAsked) saved = await this.attempts.refundAnswered(saved.id, outcome);
		if (!refunded) {
			await this.flag(order.id, attempt.id, 'refundNotConfirmed', now);
			return saved;
		}
		// OD1: sold before the money arrived → "Sorry, it sold out" with the full refund; a payment that reached an
		// order already cancelled → "Refund processed".
		const after = await this.orders.get(order.id);
		await this.unflaggedWithin(after, attempt).catch(() => undefined);
		if (!toWallet) await this.refundTold(after, attempt, refundReference, told, place, now);
		await this.notices?.send(after, [told], { soldOutLineIds, refundedINR: attempt.amountINR }, place);
		return saved;
	}

	/**
	 * The order's History says the gateway gave the money back and what the shopper was told, once the gateway has
	 * answered (the intent's own row was written before it was asked). Best effort: the refund itself stands on its
	 * voucher; an order someone changed at that moment keeps the voucher's log as the record.
	 */
	private async refundTold(
		order: Order,
		attempt: PaymentAttempt,
		refundReference: string,
		told: string,
		place: string,
		now: Date,
	): Promise<void> {
		const at = now.toISOString();
		await this.transactions
			.withTransaction(async (context) => {
				const current = await this.orders.get(order.id);
				await this.orders.settle(current, current.revision, SYSTEM, at, context, {
					kind: 'payment',
					messages: this.orders.told(current, [told], place),
					detail: {
						refund: refundReference,
						outcome: 'accepted',
						attempt: attempt.id,
						gateway: attempt.gateway,
						amountINR: attempt.amountINR,
					},
				});
			})
			.catch((error: unknown) => {
				this.logger.warn(`Refund of ${attempt.id} not written in the order's history: ${reasonOf(error)}`);
			});
	}

	/* ------------------------------------------------------------------ not paid */

	private async unpaid(attempt: PaymentAttempt, now: Date): Promise<PaymentAttempt> {
		// A payment the bank or gateway refused gets "Your payment didn't go through" with the way back
		// to checkout; a shopper who pressed Cancel on the gateway's page already saw the currency
		// choice on our return page, so nothing is sent for that.
		const tells = attempt.state === 'failed' ? ['payment_not_completed'] : [];
		const place = `failed:${attempt.id}`;
		// The answer, the message, the pieces and coupon uses that go back, and the flag that comes off are one step.
		const answered = await this.transactions.withTransaction(async (context) => {
			const saved = await this.move(attempt, context);
			if (!saved) return null;
			const current = await this.orders.get(attempt.orderId);
			if (current.status === 'awaiting_payment')
				await this.notices?.wait(current, tells, { attemptId: attempt.id }, context, place);
			const released = await this.releaseHold(current, attempt, attempt.state, now);
			return { saved, order: await this.unflaggedWithin(released, attempt, context) };
		});
		if (!answered) return this.asItStands(attempt);
		const { saved, order } = answered;
		if (order.status === 'awaiting_payment') await this.notices?.send(order, tells, {}, place);
		return saved;
	}

	/**
	 * OD1: the hold goes the moment a payment fails or is cancelled, or when its 15 minutes run out. The order's coupon
	 * uses are held with its pieces and go back with them (B-11), so a checkout left behind never uses a coupon up; an
	 * order of made-to-order pieces keeps none on the shelf, and lets go of its coupon uses alone.
	 */
	async releaseHold(order: Order, attempt: PaymentAttempt | null, why: string, now: Date): Promise<Order> {
		const kept = (row: Order) => row.lines.some((line) => line.held);
		if (order.status !== 'awaiting_payment' || (!kept(order) && !order.coupons.length)) return order;
		const at = now.toISOString();
		return this.transactions.withTransaction(async (context) => {
			const current = await this.orders.get(order.id);
			if (current.status !== 'awaiting_payment') return current;
			await letCouponUsesGo(this.coupons, current, context);
			if (!kept(current)) return current;
			await this.stock.release(current, current.lines, null, context, at);
			const next: Order = {
				...current,
				holdUntil: null,
				lines: current.lines.map((line) => ({ ...line, held: false })),
				history: [
					...current.history,
					historyEntry(SYSTEM, at, 'payment', {
						detail: { hold: 'released', why, attempt: attempt?.id ?? null },
					}),
				],
			};
			return this.orderRepo.update(next, current.revision, context, metaOf(next));
		});
	}

	/* ------------------------------------------------------------------ the sweep */

	/**
	 * One pass of the shop's payment sweep: pending attempts whose next enquiry is due are asked again,
	 * holds whose 15 minutes ran out are let go, after one last enquiry so a payment made in the last
	 * seconds still lands on its held pieces (an order with nothing left to pay is placed), and orders still
	 * unpaid a day after Pay are cancelled (owner, 2026-11-27). A failure on one never stops the rest.
	 */
	async sweep(now = new Date(), batch = 25): Promise<{ checked: number; released: number; cancelled: number }> {
		let checked = 0;
		let released = 0;
		let cancelled = 0;
		for (const attempt of await this.attempts.listDue(now, batch)) {
			try {
				await this.settle(attempt, undefined, now);
				checked += 1;
			} catch (error) {
				this.logger.warn(`Attempt ${attempt.id}: ${reasonOf(error)}`);
			}
		}
		for (const order of await this.orderRepo.listHoldsEnded(now, batch)) {
			try {
				for (const attempt of await this.attempts.listByOrder(order.id)) {
					if (attempt.state === 'pending') await this.settle(attempt, undefined, now);
				}
				let current = await this.orders.get(order.id);
				// Paid whole from a balance, or with nothing to pay, and the server stopped before Pay placed it: placed
				// now, while its pieces are still kept.
				if (current.status === 'awaiting_payment') current = await this.placeWhenNothingDue(current, now);
				if (current.status === 'awaiting_payment' && !holdIsLive(current.holdUntil, now)) {
					await this.releaseHold(current, null, 'holdEnded', now);
					if (current.holdUntil && !current.lines.some((line) => line.held)) {
						// Nothing was held (made-to-order only): just clear the time.
						await this.orderRepo.update({ ...current, holdUntil: null }, current.revision);
					}
					released += 1;
				}
			} catch (error) {
				this.logger.warn(`Hold on ${order.orderNumber}: ${reasonOf(error)}`);
			}
		}
		const hours = ((await this.orderSettings?.get()) ?? OrderSettings.parse({})).cancelUnpaidShopOrdersAfterHours;
		if (hours !== null) {
			const cutoff = new Date(now.getTime() - hours * 3_600_000);
			// Page past orders left for now (the gateway gave no answer), oldest first, so they never hold back newer
			// ones (review B12); at most ten pages a round.
			let after: string | null = null;
			for (let page = 0; page < 10; page += 1) {
				const orders = await this.orderRepo.listUnpaidShopOrders(cutoff, batch, after);
				for (const order of orders) {
					try {
						if (await this.cancelUnpaid(order, hours, cutoff, now)) cancelled += 1;
					} catch (error) {
						this.logger.warn(`Unpaid ${order.orderNumber}: ${reasonOf(error)}`);
					}
				}
				const next = orders.length < batch ? undefined : orders.at(-1)?.createdAt;
				if (!next) break;
				after = next;
			}
		}
		return { checked, released, cancelled };
	}

	/**
	 * A shop order still unpaid `hours` after Pay (owner, 2026-11-27: "Cancel after 24 hours"): the gateway is asked
	 * once more about every attempt, and a payment it has after all settles the order instead. Otherwise the order is
	 * cancelled, reason "Not paid", and nothing is sent to the shopper; its pieces went back on sale when the hold
	 * ended. A later payment follows OD1 (`paid`).
	 *
	 * Never with money on it or on its way (core's `MoneyOn`): an order with a payment recorded waits for staff and stands on
	 * "Customer money we hold" (one only expected, on "Needs attention"); one whose bank is still deciding is put on
	 * "Needs attention"; one with a payment link waits until the link ends; one the gateway gave no answer for is asked
	 * again next round. It waits too when Pay was pressed again inside the day, and while staff are to look at a payment.
	 */
	private async cancelUnpaid(order: Order, hours: number, cutoff: Date, now: Date): Promise<boolean> {
		if (order.paymentReview) return false;
		const attempts = await this.attempts.listByOrder(order.id);
		if (attempts.some((attempt) => new Date(attempt.createdAt) > cutoff)) return false;
		const judged = await this.judge(order.id, attempts, now);
		if (judged.order.status !== 'awaiting_payment' || judged.order.paymentReview) return false;
		if (judged.attemptId) await this.flagAsRead(judged.order, judged.attemptId, 'paymentNotFinal', now);
		if (!moneyAllowsCancel(judged.money)) return false;
		return this.transactions.withTransaction(async (context) => {
			const current = await this.unmoved(judged);
			if (!current) return false;
			await this.cancelWithin(current, { reason: 'notPaid', auto: true, hours }, context, now);
			return true;
		});
	}

	/* ------------------------------------------------------------------ money on an unpaid order */

	/** What is recorded here of an order's money: the part of core's `MoneyOn` that needs no gateway. */
	private async recordedOn(orderId: string): Promise<RecordedMoneyOn> {
		const payments = await this.payments.listByOrder(orderId);
		return recordedMoneyOn(payments, await this.paymentRequests.listByOrder(orderId));
	}

	/**
	 * How an unpaid order stands, asked before it is cancelled: what is recorded on it, then every gateway about its
	 * attempts (a payment one of them has settles the order). The order is read last, so it carries what the answers
	 * changed. Asked outside any transaction; `unmoved` makes sure inside one that nothing came in since.
	 */
	private async judge(orderId: string, attempts: readonly PaymentAttempt[], now: Date): Promise<Judged> {
		let money: MoneyOn = await this.recordedOn(orderId);
		let attemptId: string | null = null;
		// With money recorded or a link out, no answer of a gateway changes what happens: none is asked.
		if (moneyAllowsCancel(money)) {
			for (const attempt of attempts) {
				const said = await this.atGateway(attempt, now);
				if (said === 'atGateway') attemptId ??= attempt.id;
				if (said === 'unanswered') money = said;
			}
			if (attemptId) money = 'atGateway';
		}
		return { order: await this.orders.get(orderId), attempts: attempts.length, money, attemptId };
	}

	/** Whether a gateway has money for this attempt or may still get it, once it has been asked; null when it has none. */
	private async atGateway(
		attempt: PaymentAttempt,
		now: Date,
	): Promise<Extract<MoneyOn, 'atGateway' | 'unanswered'> | null> {
		// A refunded attempt's money is settled either way: its payment says what is left of it.
		if (attempt.state === 'refunded' || attempt.refund) return null;
		// Another press is at the gateway with it now: the shopper is on their way there, and there is nothing to ask yet.
		if (attempt.state === 'pending' && !attempt.handoff && withinTheMinute(attempt.createdAt, now))
			return 'atGateway';
		if (PAID.has(attempt.state)) return 'atGateway';
		const { attempt: asked, unanswered, status } = await this.ask(attempt, undefined, now);
		if (unanswered) return 'unanswered';
		if (PAID.has(asked.state)) return 'atGateway';
		// Still pending is no answer by itself: a bank may be deciding, or no gateway is built to ask. No record at all
		// means the shopper never got as far as the gateway's page, and `onlyOpened` is the gateway's own word that they
		// did no more than open it.
		return asked.state === 'pending' && status !== null && !status?.onlyOpened ? 'atGateway' : null;
	}

	/**
	 * Inside the cancel's transaction: the judged order as it is now, or null when it was paid, pressed again or changed
	 * since. A write to it at this very moment makes the database run the whole step again, which then sees it.
	 */
	private async unmoved(judged: Pick<Judged, 'order' | 'attempts'>): Promise<Order | null> {
		const current = await this.orders.get(judged.order.id);
		const attempts = await this.attempts.listByOrder(current.id);
		if (current.revision !== judged.order.revision || attempts.length !== judged.attempts) return null;
		return moneyAllowsCancel(await this.recordedOn(current.id)) ? current : null;
	}

	/** The cancel of an unpaid order, inside the caller's transaction and over the copy read in it. */
	private async cancelWithin(
		current: Order,
		detail: Record<string, string | number | boolean>,
		context: TransactionContext,
		now: Date,
	): Promise<void> {
		const at = now.toISOString();
		// Anything still kept goes back on sale (for the sweep, the 15-minute hold normally let it go long ago).
		const held = current.lines.filter((line) => line.held);
		if (held.length) await this.stock.release(current, held, null, context, at);
		const next: Order = {
			...current,
			status: 'cancelled',
			holdUntil: null,
			closedAt: at,
			lines: current.lines.map((line) => ({ ...line, held: false })),
			statusTimeline: [...current.statusTimeline, { status: 'cancelled', at }],
			history: [
				...current.history,
				historyEntry(SYSTEM, at, 'status', { from: current.status, to: 'cancelled', detail }),
			],
		};
		await this.orderRepo.update(next, current.revision, context, metaOf(next));
		// A coupon use still held goes back with the cancel; one let go with the hold is not given back twice.
		await giveCouponUsesBack(this.coupons, next, 0, context);
		// Its wallet share goes back in the same step: a failure undoes the cancel with it.
		await this.sharesBack(next, now, context);
	}

	/* ------------------------------------------------------------------ a newer order takes its place */

	/**
	 * How the shopper's own earlier shop order stands, when it holds a piece or a coupon their new order needs (Back from
	 * the payment page, another address, Pay again; owner, 2026-12-24). The sweep's own question about its money decides
	 * (`judge`): it is `free` only with no money on it and none that may be on its way. A share their own wallet or gift
	 * card balance paid is no such money: it goes back to the balance with the cancel. Asked outside any transaction;
	 * `replaceWithin` checks nothing moved since.
	 */
	async earlier(orderId: string, now: Date): Promise<EarlierOrder> {
		const { order, attempts, money } = await this.judge(orderId, await this.attempts.listByOrder(orderId), now);
		if (order.status === 'cancelled') return { kind: 'gone' };
		if (!moneyAllowsCancel(money) || order.status !== 'awaiting_payment' || order.paymentReview)
			return { kind: 'beingPaid', order, unanswered: money === 'unanswered' };
		// Pay pressed on it within the minute and no attempt yet: another request is starting its payment now.
		if (!attempts && withinTheMinute(order.lastPayAt, now)) return { kind: 'beingPaid', order, unanswered: false };
		return { kind: 'free', order, attempts };
	}

	/**
	 * The shopper's own unpaid orders that the new one takes the place of because they changed the currency (owner, 25 Dec
	 * 2026: "New order, first cancelled at once"): made from this bag (they share one of its lines, whose ids an order
	 * keeps) in another currency than `currency`. They are cancelled in the new order's own step (`replaceWithin`), so
	 * their pieces, coupon uses and balance shares are free at that moment, not when the unpaid sweep comes round.
	 *
	 * One that is paid, or may be at this moment, stops Pay and is named: the bag would be paid for twice. One whose
	 * gateway can't be asked just now stays as it is for the sweep, so a gateway that is down never stops the shopper from
	 * paying at the other one.
	 */
	async leftForAnotherCurrency(
		customerId: string,
		currency: string,
		bag: ReadonlySet<string | undefined>,
		now: Date,
	): Promise<FreeOrder[]> {
		const free: FreeOrder[] = [];
		for (const order of await this.orderRepo.listUnpaidOfShopper(customerId)) {
			const shared = [...order.lines, ...(order.giftCards ?? [])].some((line) => bag.has(line.lineId));
			if (order.currency === currency || !shared) continue;
			const standing = await this.earlier(order.id, now);
			if (standing.kind === 'free') free.push(standing);
			if (standing.kind === 'beingPaid' && !standing.unanswered)
				throw ownOrderBeingPaid(order.orderNumber, { kind: 'piece' });
		}
		return free;
	}

	/**
	 * The shopper's new order takes the place of an earlier one found `free`, inside the new order's own transaction:
	 * the earlier order is cancelled as not paid, naming the new one, and its pieces and coupon uses are free for it.
	 * Undone with `EarlierOrderMoved` when it was paid, pressed again or changed since; a write to it at this very
	 * moment makes the database run the whole step again, which then sees it. A payment that still lands on it later is
	 * refunded (`cancelledAsUnpaid`), so the piece is sold once and the coupon used once.
	 */
	async replaceWithin(
		earlier: FreeOrder,
		by: { orderNumber: string; couponCodes: readonly string[] },
		context: TransactionContext,
		now: Date,
	): Promise<void> {
		const current = await this.unmoved(earlier);
		if (!current) throw new EarlierOrderMoved(earlier.order);
		const coupon = sharedCoupons(current, by.couponCodes);
		await this.cancelWithin(
			current,
			{ reason: 'notPaid', replacedBy: by.orderNumber, ...(coupon ? { coupon } : {}) },
			context,
			now,
		);
	}

	/**
	 * What the shopper's wallet and gift card balance paid on their own shop orders that wait for payment, with no other
	 * money on them. Pressing Pay takes a balance's share at once, so after a payment that was refused, cancelled or left
	 * open the money stands on that order. It is still theirs: the quote counts it with the balance, as it counts the
	 * pieces and the coupon that order keeps, and Pay goes back to the order or takes the share from it in one step.
	 */
	async waitingShares(customerId: string): Promise<WaitingShares> {
		const waiting: WaitingShares = { orders: [], walletINR: 0, draws: [] };
		let walletPaise = 0;
		for (const order of await this.orderRepo.listUnpaidOfShopper(customerId)) {
			const payments = await this.payments.listByOrder(order.id);
			const links = await this.paymentRequests.listByOrder(order.id);
			if (!moneyAllowsCancel(recordedMoneyOn(payments, links))) continue;
			const wallet = payments
				.filter((payment) => payment.method === 'wallet' && isBalanceShare(payment))
				.reduce((sum, payment) => sum + Math.round(payment.amountINR * 100), 0);
			const draws = drawsToReturn(order, payments);
			if (!wallet && !draws.length) continue;
			waiting.orders.push(order);
			waiting.draws.push(...draws);
			walletPaise += wallet;
		}
		return { ...waiting, walletINR: walletPaise / 100 };
	}

	/** Which of the shopper's balances paid a share of this order; promotional gift card money came off its price. */
	async balancesOn(order: Order): Promise<{ wallet: boolean; giftCards: boolean }> {
		const shares = (await this.payments.listByOrder(order.id)).filter(isBalanceShare);
		return {
			wallet: shares.some((share) => share.method === 'wallet'),
			giftCards: shares.some((share) => share.method === 'giftCard') || !!order.giftCardDiscounts?.length,
		};
	}

	/**
	 * A cancelled shop order gives its wallet share back to the wallet, in full, each with its own RF voucher, inside
	 * the caller's transaction (a share is never left spent on a cancelled order).
	 */
	private async sharesBack(order: Order, now: Date, context: TransactionContext): Promise<void> {
		// Its gift card money goes back to the same lots, with their own dates: it was never a sale (7 Dec 2026).
		await this.giftCards?.returnSpend(order, context, now);
		const shares = (await this.payments.listByOrder(order.id)).filter(
			(p) => p.method === 'wallet' && p.state === 'received',
		);
		for (const share of shares)
			await this.voucherWithin(
				order,
				share,
				{ reference: `W${share.id}`, outcome: 'accepted', reason: 'order_cancelled' },
				now,
				context,
			);
	}

	/** An RF voucher that must be made in this transaction; refused (undoing the step) when it can't be. */
	private async voucherWithin(
		order: Order,
		payment: OrderPayment,
		refund: Parameters<RefundVouchersService['automatic']>[2],
		now: Date,
		context: TransactionContext,
	): Promise<RefundVoucher> {
		const made = await this.refundVouchers?.automatic(order, payment, refund, now, context);
		if (!made) throw new ConflictException(accountsRefusal('refund_voucher_not_made'));
		return made;
	}

	async localeOf(attempt: PaymentAttempt): Promise<string> {
		return (await this.orderRepo.findById(attempt.orderId))?.locale ?? 'en';
	}

	/* ------------------------------------------------------------------ the shopper's view */

	private async owned(
		attemptId: string,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<{ attempt: PaymentAttempt; order: Order }> {
		const attempt = principal?.audience === 'storefront' ? await this.attempts.findById(attemptId) : null;
		const order = attempt ? await this.orderRepo.findById(attempt.orderId) : null;
		const owner = order?.buyer?.customerId ?? order?.userId ?? null;
		// Someone else's attempt reads as missing, so ids can't be probed.
		if (!attempt || !order || !principal || owner !== principal.userId) {
			throw new NotFoundException(codedRefusal('attempt_missing', 'That payment was not found', 'attempt'));
		}
		return { attempt, order };
	}

	private async outcome(
		attempt: PaymentAttempt,
		order: Order,
		forced?: CheckoutPaymentOutcome['result'],
	): Promise<CheckoutPaymentOutcome> {
		const result: CheckoutPaymentOutcome['result'] =
			forced ??
			(attempt.refund
				? 'refunded'
				: PAID.has(attempt.state)
					? 'paid'
					: attempt.state === 'failed'
						? 'failed'
						: attempt.state === 'cancelled'
							? 'cancelled'
							: 'pending');
		let popup: CheckoutPaymentOutcome['popup'] = null;
		let firstCurrency: string | null = null;
		if (result === 'failed' || result === 'cancelled') {
			const settings = (await this.shippingRules.getSettings()) ?? DEFAULT_SHIPPING_SETTINGS;
			const billing = order.addresses?.billing;
			const chosen = paymentPopup({
				gateway: attempt.gateway,
				state: result,
				failureReason: attempt.failureReason,
				billingCountry: billing?.countryCode ?? billing?.country ?? settings.homeCountry,
				homeCountry: settings.homeCountry,
				// What the shop sells: with rupees alone (PayPal's keys missing) a refused card abroad gets the retry message.
				enabled: (await this.currency.listForShop()).map((row) => row.code),
				popups: (await routingNow(this.routing)).popups,
			});
			popup = chosen.popup;
			firstCurrency = chosen.firstCurrency;
		}
		return {
			orderId: order.id,
			orderNumber: order.orderNumber,
			result,
			popup,
			firstCurrency,
			soldOutLineIds: attempt.refund?.soldOutLineIds ?? [],
		};
	}
}
