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
	isRequestActive,
	walletOwner,
	walletTake,
} from '@saha-textile/core-domain';

import { type Actor, AdminOrdersService } from '../admin-orders/admin-orders.service';
import { OrderNoticesService } from '../admin-orders/order-notices.service';
import { hashPayToken, PaymentRequestsService } from '../admin-orders/payment-requests.service';
import { codedRefusal } from '../common/coded-refusal';
import type { PaymentRequestPorts } from '../infra/payment-gateway-factory';
import { PAYMENT_REQUEST_PORTS, PAYMENT_REQUEST_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { WalletService } from '../wallet/wallet.service';
import { ShopPaymentsService } from './shop-payments.service';

/** The pay page acts for the customer who holds the link; its history reads "System", as the checkout's does. */
const PAY_PAGE: Actor = { id: null, name: 'System' };

/** To the paisa, half away from zero (owner's money rule, 19 Dec 2026). */
const round2 = (value: number): number => roundMoney(value);
const moved = (a: number, b: number) => Math.round(a * 100) !== Math.round(b * 100);

/**
 * Delivery charges brief Q7 (approved 2026-11-30): the pay page offers the customer's wallet with the same step as
 * checkout (wallet brief W1–W3), ticked, and the rest by card, UPI or PayPal. The wallet pays part of the request open
 * now, as the checkout's wallet share does (a received payment with its receipt, the spend, its posting); the rest gets
 * the gateway's own new request, which replaces the old one as staff's "Request online payment" does. When the wallet
 * covers it all, the request is paid and the gateway's own request is cancelled.
 *
 * The link is the key, as for the pay page itself: it goes to the order's billing contact, and the wallet it shows can
 * only pay this same customer's order.
 */
@Injectable()
export class PayPageWalletService {
	constructor(
		@Inject(PAYMENT_REQUEST_REPOSITORY)
		private readonly requests: Pick<PaymentRequestRepository, 'findByTokenHash' | 'listByOrder' | 'save'>,
		@Inject(PAYMENT_REQUEST_PORTS) private readonly ports: PaymentRequestPorts,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(AdminOrdersService) private readonly orders: Pick<AdminOrdersService, 'get' | 'settle' | 'tell'>,
		@Inject(PaymentRequestsService) private readonly paymentRequests: Pick<PaymentRequestsService, 'create'>,
		@Inject(ShopPaymentsService) private readonly payments: Pick<ShopPaymentsService, 'spendWallet'>,
		@Inject(WalletService) private readonly wallet: Pick<WalletService, 'available' | 'balance' | 'holds'>,
		@Optional()
		@Inject(OrderNoticesService)
		private readonly notices: Pick<OrderNoticesService, 'plan' | 'send'> | null = null,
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
		const current = await this.current(token, now);
		if (!current)
			throw new ConflictException(codedRefusal('request_not_active', 'This payment link is no longer open'));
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
		// The rest first: if the gateway can't take a new request, nothing has left the wallet yet. It keeps this link's
		// rate, as the step priced it, with its own hours from now (£/$ links brief Q2 A).
		const restINR = round2(request.amountINR - wallet.takesINR);
		const rest =
			restINR > 0
				? await this.paymentRequests.create(
						order.id,
						{ amountINR: restINR, currency: request.currency, revision: order.revision },
						PAY_PAGE,
						now,
						request,
					)
				: null;
		const done = await this.spend(order.id, request, wallet, rest === null, now);
		if (!rest && request.gatewayRequestId) {
			// The gateway's own request stops working too; a failure here leaves it to expire by itself.
			await this.ports
				.get(request.gateway)
				?.cancelPaymentRequest(request.gatewayRequestId)
				.catch(() => undefined);
		}
		await this.orders.tell(done.before, done.after);
		if (done.receipt.length)
			await this.notices?.send(done.after, done.receipt, { payment: done.payment }, done.payment.id);
		return rest ? { state: 'redirect', url: rest.gatewayUrl ?? '' } : { state: 'paid' };
	}

	/** The newest open request on the link's order, as the pay page shows it; null when none is open. */
	private async current(token: string, now: Date): Promise<{ order: Order; request: PaymentRequest } | null> {
		const found = await this.requests.findByTokenHash(hashPayToken(token));
		if (!found) throw new NotFoundException('That payment link does not exist');
		const request = (await this.requests.listByOrder(found.orderId))
			.filter((row) => isRequestActive(row, now))
			.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
		return request ? { order: await this.orders.get(found.orderId), request } : null;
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
	 * The wallet's share as a payment of its own, in one transaction with the order worked out again (and the request
	 * marked paid when the wallet covered it all). A payment on an order already placed sends its receipt.
	 */
	private async spend(
		orderId: string,
		request: PaymentRequest,
		wallet: CheckoutWallet,
		whole: boolean,
		now: Date,
	): Promise<{ before: Order; after: Order; payment: OrderPayment; receipt: string[] }> {
		const at = now.toISOString();
		return this.transactions.withTransaction(async (context) => {
			const before = await this.orders.get(orderId);
			// In the order's own currency: the request's when they match, else at the order's own rate.
			const takes =
				before.currency === request.currency
					? wallet.takes
					: round2(wallet.takesINR * (before.totalINR > 0 ? before.totalPaid / before.totalINR : 1));
			const payment = await this.payments.spendWallet(before, { takesINR: wallet.takesINR, takes }, context, now);
			if (whole) await this.requests.save({ ...request, status: 'paid' }, context);
			const receipt = before.status !== 'awaiting_payment' ? ['payment_receipt'] : [];
			const after = await this.orders.settle(before, before.revision, PAY_PAGE, at, context, {
				kind: 'payment',
				messages: this.notices?.plan(before, receipt) ?? [],
				detail: { method: 'wallet', amountINR: wallet.takesINR, request: request.number },
			});
			return { before, after, payment, receipt };
		});
	}
}
