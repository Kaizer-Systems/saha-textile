import { randomUUID } from 'node:crypto';

import { ConflictException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import type {
	CheckoutWallet,
	Order,
	OrderPayment,
	PaymentRequest,
	PayPageWallet,
	PayPageWalletPay,
	PayPageWalletResult,
} from '@saha-textile/contracts';
import {
	type PaymentRequestRepository,
	roundMoney,
	type TransactionManagerPort,
	foreignAmountFromINR,
	inCurrencyPaid,
	isRequestActive,
	walletOwner,
	walletTake,
} from '@saha-textile/core-domain';

import { type Actor, AdminOrdersService } from '../admin-orders/admin-orders.service';
import { OrderNoticesService } from '../admin-orders/order-notices.service';
import {
	type AskedPaymentRequest,
	hashPayToken,
	PAYMENT_REQUEST_CANCEL_CLAIM_MS,
	PaymentRequestsService,
} from '../admin-orders/payment-requests.service';
import { codedRefusal } from '../common/coded-refusal';
import { PAYMENT_REQUEST_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { WalletService } from '../wallet/wallet.service';
import { lookAgain } from './look-again';
import { ShopPaymentsService } from './shop-payments.service';

/** The pay page acts for the customer who holds the link; its history reads "System", as the checkout's does. */
const PAY_PAGE: Actor = { id: null, name: 'System' };

/** To the paisa, half away from zero (owner's money rule, 19 Dec 2026). */
const round2 = (value: number): number => roundMoney(value);
const moved = (a: number, b: number) => Math.round(a * 100) !== Math.round(b * 100);
const notOpen = () =>
	new ConflictException(codedRefusal('request_not_active', 'This payment link is no longer open', 'request'));

/** The answer that opens a request at its gateway; one with no page of its own sends the shopper back to our pay page. */
const opened = (request: PaymentRequest): PayPageWalletResult => ({ state: 'redirect', url: request.gatewayUrl ?? '' });

/**
 * Delivery charges brief Q7 (approved 2026-11-30): the pay page offers the customer's wallet with the same step as
 * checkout (wallet brief W1–W3), ticked, and the rest by card, UPI or PayPal. The wallet pays part of the request open
 * now, as the checkout's wallet share does (a received payment with its receipt, the spend, its posting); the rest gets
 * the gateway's own new request, which replaces the old one as staff's "Request online payment" does. When the wallet
 * covers it all, the request is paid and the gateway's own request is cancelled.
 *
 * One link is paid once, however often Pay is pressed and on however many API copies:
 *
 * - a press first claims the link (the claim a cancel takes too), so a second one waits for it, and the gateway makes
 *   one request for the rest;
 * - the end of the link, the wallet's spend, its payment and the new request for the rest are one transaction, which
 *   starts with a guarded write of the link: a claim that ran out still never spends twice;
 * - a press that finds the link paid by an earlier one gives that one's answer.
 *
 * The link is the key, as for the pay page itself: it goes to the order's billing contact, and the wallet it shows can
 * only pay this same customer's order.
 */
@Injectable()
export class PayPageWalletService {
	constructor(
		@Inject(PAYMENT_REQUEST_REPOSITORY)
		private readonly requests: Pick<
			PaymentRequestRepository,
			'findByTokenHash' | 'findById' | 'listByOrder' | 'claimCancel' | 'releaseCancel' | 'endActive'
		>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(AdminOrdersService) private readonly orders: Pick<AdminOrdersService, 'get' | 'settle' | 'tell'>,
		@Inject(PaymentRequestsService)
		private readonly paymentRequests: Pick<PaymentRequestsService, 'ask' | 'keep' | 'stopAtGateway'>,
		@Inject(ShopPaymentsService) private readonly payments: Pick<ShopPaymentsService, 'spendWallet'>,
		@Inject(WalletService) private readonly wallet: Pick<WalletService, 'available' | 'balance' | 'holds'>,
		@Optional()
		@Inject(OrderNoticesService)
		private readonly notices: Pick<OrderNoticesService, 'plan' | 'send' | 'wait'> | null = null,
	) {}

	/** The wallet step for the request this link opens now; none when the link has no open request. */
	async view(token: string, now = new Date()): Promise<PayPageWallet> {
		const current = await this.current(token, now);
		return { wallet: current ? await this.price(current.order, current.request) : null };
	}

	/**
	 * Pay with the wallet ticked. What the screen showed must still hold: a link's rate never moves (owner, 1 Dec), but
	 * the wallet can change while the page is open (spent elsewhere, or held by a dispute), and staff can replace the
	 * link. Else nothing is taken and `checkout_amount_changed` carries the new figures for the page's popup. Every
	 * refusal here is the page's own (path `request`): it answers in the shopper's language, so the shop's error toast
	 * stays out of it.
	 */
	async pay(token: string, input: PayPageWalletPay, now = new Date()): Promise<PayPageWalletResult> {
		const open = await this.current(token, now);
		const holder = `wallet_${randomUUID()}`;
		const claimed = open && (await this.claim(open.request.id, holder)) ? open.request.id : null;
		try {
			return await this.payOnce(token, input, claimed, now);
		} finally {
			if (claimed) await this.requests.releaseCancel(claimed, holder);
		}
	}

	/**
	 * Takes the right to end this link. A press that finds another one paying it waits until that one is done, so it can
	 * answer what that one did. False when the link ended meanwhile, or the other press is still not done.
	 */
	private async claim(requestId: string, holder: string): Promise<boolean> {
		const claimed = await lookAgain(async () => {
			if (await this.requests.claimCancel(requestId, holder, PAYMENT_REQUEST_CANCEL_CLAIM_MS)) return true;
			return (await this.requests.findById(requestId))?.status === 'active' ? null : false;
		});
		return claimed ?? false;
	}

	/** The press itself, once it has its claim (`claimed`: the link it claimed), over everything read again. */
	private async payOnce(
		token: string,
		input: PayPageWalletPay,
		claimed: string | null,
		now: Date,
	): Promise<PayPageWalletResult> {
		const current = await this.current(token, now);
		if (!current || moved(input.expected.amount, current.request.amount)) {
			const earlier = await this.paidEarlier(token, input, now);
			if (earlier) return earlier;
		}
		if (!current || current.request.id !== claimed) throw notOpen();
		const { order, request } = current;
		const wallet = await this.price(order, request);
		if (!wallet || wallet.takesINR <= 0)
			throw new ConflictException(codedRefusal('wallet_unavailable', 'The wallet is not available'));
		if (moved(input.expected.amount, request.amount) || moved(input.expected.walletTakes, wallet.takes))
			throw new ConflictException(
				codedRefusal(
					'checkout_amount_changed',
					'The amount changed; please check it and pay again',
					'request',
					{
						totalBefore: input.expected.amount,
						totalAfter: request.amount,
						walletTakesBefore: input.expected.walletTakes,
						walletTakesAfter: wallet.takes,
						inrPerUnitAfter: wallet.inrPerUnit ?? 0,
					},
				),
			);
		// The gateway is asked for the rest first: if it can't take a new request, nothing has left the wallet yet. It keeps
		// this link's rate, as the step priced it, with its own hours from now (£/$ links brief Q2 A). It is saved with the
		// wallet's spend; when that fails, it is stopped again and this link stays as it was.
		const restINR = round2(request.amountINR - wallet.takesINR);
		const rest =
			restINR > 0
				? await this.paymentRequests.ask(order.id, { amountINR: restINR }, PAY_PAGE, now, request)
				: null;
		let done: Awaited<ReturnType<PayPageWalletService['spend']>>;
		try {
			done = await this.spend(order.id, request, wallet, rest, now);
		} catch (error) {
			if (rest) await this.paymentRequests.stopAtGateway([rest.request]);
			throw error;
		}
		await this.paymentRequests.stopAtGateway(rest ? rest.replaces : [request]);
		await this.orders.tell(done.before, done.after);
		if (done.receipt.length)
			await this.notices?.send(done.after, done.receipt, { payment: done.payment }, done.payment.id);
		return rest ? opened(rest.request) : { state: 'paid' };
	}

	/**
	 * What an earlier press of this same Pay did, when the page showed a link the wallet has paid since: the same answer,
	 * and nothing is taken again. The link is the newest one that asked the amount the page showed, and the order's
	 * history names the links its wallet payments were for. A rest that was asked again since is followed to the link
	 * open now. Null when the figures moved for another reason, or nothing is open for the rest any more.
	 */
	private async paidEarlier(token: string, input: PayPageWalletPay, now: Date): Promise<PayPageWalletResult | null> {
		const { order, requests } = await this.linkOrder(token);
		const shown = requests.findLast((row) => !moved(row.amount, input.expected.amount));
		const byWallet = order.history.some(
			({ detail }) => detail['method'] === 'wallet' && detail['request'] === shown?.number,
		);
		let link = byWallet ? shown : undefined;
		while (link?.status === 'replaced') {
			const { replacedBy } = link;
			link = requests.find((row) => row.id === replacedBy);
		}
		if (link?.status === 'paid') return { state: 'paid' };
		return link && isRequestActive(link, now) ? opened(link) : null;
	}

	/** The newest open request on the link's order, as the pay page shows it; null when none is open. */
	private async current(token: string, now: Date): Promise<{ order: Order; request: PaymentRequest } | null> {
		const { order, requests } = await this.linkOrder(token);
		const request = requests
			.filter((row) => isRequestActive(row, now))
			.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
		return request ? { order, request } : null;
	}

	/** The order a link belongs to, with every request made for it. */
	private async linkOrder(token: string): Promise<{ order: Order; requests: PaymentRequest[] }> {
		const found = await this.requests.findByTokenHash(hashPayToken(token));
		if (!found) throw new NotFoundException('That payment link does not exist');
		return {
			order: await this.orders.get(found.orderId),
			requests: await this.requests.listByOrder(found.orderId),
		};
	}

	/**
	 * The step's figures for one request: the wallet takes the smaller of what can be spent and what the request asks.
	 * Everything is priced at the link's own rate, the one it was sent at (£/$ links brief, owner 1 Dec: one price for
	 * its 24 hours), never today's: the rest, as the new request for it will be, and the rate the line under the wallet
	 * names. In £ or $ the wallet's share is what the request asks less that rest, so the lines always add up to the
	 * amount the link promised.
	 */
	private async price(order: Order, request: PaymentRequest): Promise<CheckoutWallet | null> {
		const owner = walletOwner(order.buyer);
		if (!owner) return null;
		const [balanceINR, wholeINR, holds] = await Promise.all([
			this.wallet.available(owner),
			this.wallet.balance(owner),
			this.wallet.holds(owner),
		]);
		if (wholeINR <= 0) return null;
		const takesINR = walletTake(balanceINR, request.amountINR);
		const { rateFromINR, markupPercent } = request;
		const rupees = request.currency === 'INR';
		const rest = foreignAmountFromINR(round2(request.amountINR - takesINR), rateFromINR, markupPercent);
		const toPay = takesINR > 0 ? rest : request.amount;
		return {
			balanceINR,
			takesINR,
			takes: rupees ? takesINR : round2(Math.max(0, request.amount - toPay)),
			inrPerUnit: rupees ? null : round2(1 / (rateFromINR * (1 + markupPercent / 100))),
			toPay,
			heldINR: round2(Math.max(0, wholeINR - balanceINR)),
			holds,
		};
	}

	/**
	 * The wallet's share as a payment of its own, in one transaction with the end of the link (paid, or replaced by the
	 * request for the rest, which is saved here) and the order worked out again. The link's end is a guarded write and
	 * comes first: when it has ended since, nothing is taken. A payment on an order already placed sends its receipt.
	 */
	private async spend(
		orderId: string,
		request: PaymentRequest,
		wallet: CheckoutWallet,
		rest: AskedPaymentRequest | null,
		now: Date,
	): Promise<{ before: Order; after: Order; payment: OrderPayment; receipt: string[] }> {
		const at = now.toISOString();
		return this.transactions.withTransaction(async (context) => {
			const before = await this.orders.get(orderId);
			const ended = await this.requests.endActive(
				request.id,
				rest ? { status: 'replaced', replacedBy: rest.request.id } : { status: 'paid' },
				context,
			);
			if (!ended) throw notOpen();
			// In the order's own currency: the request's when they match, else at the order's own rate.
			const takes = before.currency === request.currency ? wallet.takes : inCurrencyPaid(before)(wallet.takesINR);
			const payment = await this.payments.spendWallet(before, { takesINR: wallet.takesINR, takes }, context, now);
			const asked = rest
				? await this.paymentRequests.keep(rest, before, before.revision, PAY_PAGE, now, context)
				: before;
			const receipt = before.status !== 'awaiting_payment' ? ['payment_receipt'] : [];
			const after = await this.orders.settle(asked, asked.revision, PAY_PAGE, at, context, {
				kind: 'payment',
				messages: this.notices?.plan(before, receipt, false, payment.id) ?? [],
				detail: { method: 'wallet', amountINR: wallet.takesINR, request: request.number },
			});
			await this.notices?.wait(after, receipt, { paymentId: payment.id }, context, payment.id);
			return { before, after, payment, receipt };
		});
	}
}
