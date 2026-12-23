import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import {
	type BuyerAsked,
	type CancelAndRefundWrite,
	type MoneyLeftRefundWrite,
	type Order,
	type OrderPayment,
	RefundVoucher,
	type RefundByHand,
	type RefundHowWrite,
	type RefundVoucherReason,
	type RefundWay,
	type WaitingPiecesCancelResult,
	type WaitingPiecesCancelWrite,
} from '@saha-textile/contracts';
import {
	type AdminOrderRepository,
	buyerAskedRecord,
	CUSTOMER_WALLET_LEDGER_NAME,
	defaultStockLocation,
	gatewayRefundReference,
	istDay,
	ledgerClass,
	type LocationRepository,
	leftOutPieces,
	type OrderPaymentRepository,
	PIECES_CANCELLED_REASON,
	promoCarryingPaise,
	promoLeftPaise,
	promoMeasure,
	promoShareOf,
	proRataParts,
	refundablePayments,
	refundInPaymentCurrency,
	refundLedgerRefusal,
	refundLeft,
	refundStatusOf,
	refundsToGiftCard,
	refundsToWallet,
	refundVoucherPosting,
	refundWayRefusal,
	GIFT_CARDS_OUTSTANDING_LEDGER_NAME,
	type RefundVoucherRepository,
	roundMoney,
	type TaxInvoiceRepository,
	type TransactionContext,
	type TransactionManagerPort,
	WALLET_NEEDS_BUYER_REQUEST,
	walletOwner,
	walletRefundAllowed,
} from '@saha-textile/core-domain';

import { accountsRefusal } from '../ledger/accounts-refusal';
import { type Actor, AdminOrdersService, metaOf } from '../admin-orders/admin-orders.service';
import { PaymentRequestsService } from '../admin-orders/payment-requests.service';
import { type CheckoutGateways, gatewayNamed } from '../infra/payment-gateway-factory';
import {
	ADMIN_ORDER_REPOSITORY,
	CHECKOUT_GATEWAYS,
	LOCATION_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	REFUND_VOUCHER_REPOSITORY,
	TAX_INVOICE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { EditLogService } from '../ledger/edit-log';
import { LedgerService } from '../ledger/ledger.service';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { refuseStale } from '../orders-setup/orders-audit';
import { WalletService } from '../wallet/wallet.service';
import { GiftCardsService } from '../gift-cards/gift-cards.service';
import { PaymentMethodsService } from '../payment-methods/payment-methods.service';
import { ReturnsService } from './returns.service';
import { SetOffService } from './set-off.service';

/** To the paisa, half away from zero (owner's money rule, 19 Dec 2026). */
const round2 = (value: number): number => roundMoney(value);
/**
 * Owner, 30 Nov (CA A2.10): a PayPal payment's price carried the order's mark-up (6%). When the shop is the reason the
 * money goes back, the wallet gets that mark-up too: what goes back × the order's mark-up percent. Nothing for a rupee
 * payment, or for money that doesn't go to the wallet.
 */
const markupBack = (order: Order, payment: OrderPayment, how: Refunding, amountINR: number): number =>
	how.how === 'wallet' && payment.method === 'gateway' && payment.gateway?.id === 'paypal'
		? round2((amountINR * (order.currencyRecord?.markupPercent ?? 0)) / 100)
		: 0;

/** What the buyer paid for one piece of a line: its share of the line's total less the line's coupon share. */
export const paidPerPiece = (line: Pick<Order['lines'][number], 'lineTotalINR' | 'couponINR' | 'quantity'>): number =>
	(line.lineTotalINR - (line.couponINR ?? 0)) / line.quantity;

type Refunding =
	| { how: 'gateway' }
	// Paid by hand (brief "Refunds, fees and draft entries" §1): a bank transfer from a cash or bank ledger, UPI back from a
	// bank, or cash from a cash ledger, each with its reference.
	| ({ how: 'bank_transfer' | 'upi' | 'cash' } & RefundByHand)
	// R2: on the card machine it was paid on, with the machine's refund reference; `ledgerId` is that machine's clearing,
	// found when the voucher is made (null: the shared UPI and card clearing).
	| { how: 'card_machine'; reference: string; ledgerId?: string | null }
	// Owner, 7 Dec 2026: a rupee payment goes to the wallet only with the buyer's request, kept here; PayPal money has none.
	| { how: 'wallet'; buyerAsked: BuyerAsked | null }
	// Wallet brief W24: set off against the business account's unpaid tax invoices.
	| { how: 'set_off' }
	// Brief "Gift cards" (7 Dec 2026): a gift card payment comes back to the gift card balance as new lots.
	| { how: 'gift_card' };

/** How a refund was asked: one way for all the rupee money, or (19 Dec 2026) one way per payment. */
type Asked = Refunding | { how: 'each'; ways: ReadonlyMap<string, Refunding> };

/** Paid back by hand from one of our cash or bank ledgers. */
const byHand = (how: Refunding): how is Extract<Refunding, { how: 'bank_transfer' | 'upi' | 'cash' }> =>
	how.how === 'bank_transfer' || how.how === 'upi' || how.how === 'cash';

/** One way back, the buyer's request (if any) stamped with who recorded it and when. */
function wayOf(
	write: Exclude<RefundHowWrite, { how: 'set_off' | 'each' }> | RefundWay,
	actor: Actor,
	now: Date,
): Refunding {
	if (write.how !== 'wallet') return write;
	return {
		how: 'wallet',
		buyerAsked: write.buyerAsked ? buyerAskedRecord(write.buyerAsked, actor.id, now.toISOString()) : null,
	};
}

/** How a write asked the money back: one way, or one per payment (brief "Refunds, fees and draft entries" §1). */
function refundingOf(write: Exclude<RefundHowWrite, { how: 'set_off' }>, actor: Actor, now: Date): Asked {
	if (write.how !== 'each') return wayOf(write, actor, now);
	return { how: 'each', ways: new Map(write.payments.map((p) => [p.paymentId, wayOf(p.way, actor, now)])) };
}

/** Some rupee money goes to the wallet because the buyer asked (the cancel email says so, owner 7 Dec 2026). */
const walletAtRequest = (asked: Asked | null): boolean =>
	asked?.how === 'each'
		? [...asked.ways.values()].some((way) => walletAtRequest(way))
		: asked?.how === 'wallet' && !!asked.buyerAsked;

/**
 * Refund vouchers (accounts brief C, Rule 51): money given back before anything was invoiced. Cancel and refund
 * runs the order's own cancel step unchanged, then gives back each received payment in full, through its gateway
 * (our own reference, so a retry never refunds twice) or by a bank transfer typed in, each with an RF voucher.
 * A voucher is never edited or cancelled; a refused or unanswered gateway refund is tried again or paid by hand.
 */
@Injectable()
export class RefundVouchersService {
	constructor(
		private readonly adminOrders: AdminOrdersService,
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly orders: Pick<AdminOrderRepository, 'findById' | 'update'>,
		@Inject(ORDER_PAYMENT_REPOSITORY)
		private readonly payments: Pick<OrderPaymentRepository, 'listByOrder' | 'findById' | 'save'>,
		@Inject(TAX_INVOICE_REPOSITORY) private readonly invoices: Pick<TaxInvoiceRepository, 'listForOrder'>,
		@Inject(REFUND_VOUCHER_REPOSITORY) private readonly vouchers: RefundVoucherRepository,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(CHECKOUT_GATEWAYS) private readonly gateways: CheckoutGateways,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		private readonly numbers: DocumentNumbersService,
		private readonly ledger: LedgerService,
		private readonly log: EditLogService,
		// OD11 Q2: invoiced pieces cancelled before they left are credited with a price-adjustment note.
		@Optional()
		@Inject(ReturnsService)
		private readonly creditNotes: Pick<ReturnsService, 'priceAdjustment'> | null = null,
		// Owner, 29 Nov: PayPal payments (and the wallet's own share) go back to the customer's wallet, never through PayPal.
		@Optional() @Inject(WalletService) private readonly wallet: Pick<WalletService, 'move'> | null = null,
		// Delivery charges brief SC6: a live payment link asking more than the order still owes is cancelled.
		@Optional()
		@Inject(PaymentRequestsService)
		private readonly requests: Pick<PaymentRequestsService, 'cancelBeyondDue'> | null = null,
		// Wallet brief W24: a cancel's money set off against the business account's unpaid tax invoices.
		@Optional() @Inject(SetOffService) private readonly setOff: Pick<SetOffService, 'view' | 'apply'> | null = null,
		// Gift cards (7 Dec 2026): a gift card payment's refund comes back as new lots; last, like the above.
		@Optional()
		@Inject(GiftCardsService)
		private readonly giftCards: Pick<GiftCardsService, 'refundToCards' | 'givePromoBack'> | null = null,
		// Brief "Refunds, fees and draft entries" §1: a card machine refund goes against that machine's clearing; last.
		@Optional()
		@Inject(PaymentMethodsService)
		private readonly paymentMethods: Pick<PaymentMethodsService, 'landingFor'> | null = null,
	) {}

	/**
	 * Where one payment goes back: the customer's wallet for a PayPal payment or the wallet's own share, whatever was asked;
	 * otherwise as asked. The wallet for a rupee payment needs the buyer's request (owner, 7 Dec 2026), else refused.
	 */
	private howFor(payment: OrderPayment, asked: Asked): Refunding {
		// A gift card payment always comes back to the gift card balance, whatever was asked (7 Dec 2026).
		if (refundsToGiftCard(payment)) return { how: 'gift_card' };
		if (refundsToWallet(payment)) return { how: 'wallet', buyerAsked: null };
		// One way per payment (19 Dec 2026): every rupee payment that gets money back names its own.
		const way = asked.how === 'each' ? asked.ways.get(payment.id) : asked;
		if (!way) throw new BadRequestException(accountsRefusal('refund_payment_way_missing'));
		// The gift card balance takes only gift card money: rupee money still needs its own way back (brief A3).
		if (way.how === 'gift_card')
			throw new BadRequestException(accountsRefusal('refund_gift_card_rest_needs_a_way'));
		if (way.how === 'wallet' && !walletRefundAllowed(payment, way.buyerAsked))
			throw new BadRequestException(accountsRefusal(WALLET_NEEDS_BUYER_REQUEST));
		return way;
	}

	private async order(id: string): Promise<Order> {
		const order = await this.orders.findById(id);
		if (!order) throw new NotFoundException('order_not_found');
		return order;
	}

	async get(id: string): Promise<RefundVoucher> {
		const voucher = await this.vouchers.get(id);
		if (!voucher) throw new NotFoundException('refund_voucher_not_found');
		return voucher;
	}

	listForOrder(orderId: string): Promise<RefundVoucher[]> {
		return this.vouchers.listForOrder(orderId);
	}

	/**
	 * Money paid back by hand leaves from the right kind of ledger (its group, or one above it): a bank transfer from cash
	 * or bank, UPI from a bank, cash from a cash ledger.
	 */
	private async refuseLedger(how: 'bank_transfer' | 'upi' | 'cash', ledgerId: string): Promise<void> {
		const chart = await this.ledger.chart();
		const from = chart.ledgers.find((l) => l.id === ledgerId);
		const refusal = refundLedgerRefusal(how, from ? ledgerClass(from, chart.groups) : 'other');
		if (refusal) throw new BadRequestException(accountsRefusal(refusal));
	}

	/** C1: cancel a paid order that has no tax invoice yet, and give its money back with a voucher for each payment. */
	async cancelAndRefund(orderId: string, write: CancelAndRefundWrite, actor: Actor, now = new Date()) {
		const before = await this.order(orderId);
		const invoiced = (await this.invoices.listForOrder(orderId)).some((i) => i.status === 'issued');
		if (invoiced) throw new ConflictException(accountsRefusal('refund_after_invoice_needs_credit_note'));
		// A payment part given back already (pieces cancelled, OD11 Q2) gives back only what is left.
		const earlier = await this.vouchers.listForOrder(orderId);
		const paid = refundablePayments(await this.payments.listByOrder(orderId)).filter(
			(p) => refundLeft(p, earlier).inrPaise > 0,
		);
		if (!paid.length) throw new ConflictException(accountsRefusal('nothing_to_refund'));
		const asked = write.refund.how === 'set_off' ? null : refundingOf(write.refund, actor, now);
		// W24: checked before anything is cancelled.
		const setOff =
			write.refund.how === 'set_off'
				? await this.setOffPlan(
						orderId,
						paid,
						earlier,
						write.refund.rest ? refundingOf(write.refund.rest, actor, now) : null,
					)
				: null;
		// The rest's route is checked as any refund's is, for the payments it gives back; all of it set off needs no route.
		const route = setOff ? setOff.rest : asked;
		if (route) await this.refuseFor(setOff ? setOff.restPaid : paid, route, before);
		// Every voucher is kept at a location: with none, refused before the order is cancelled, never after it (found by
		// the W24 browser check: the order stayed cancelled with its money neither refunded nor set off).
		await this.locationOf(before);
		await this.adminOrders.changeStatus(
			orderId,
			{
				to: 'cancelled',
				comment: write.comment,
				shipped: null,
				delivered: null,
				cancel: write.cancel,
				lineIds: [],
				revision: write.revision,
			},
			actor,
			now,
			// W24: the cancel email names only what is paid back, not what is set off; a rupee refund to the wallet at
			// the buyer's request says so (owner, 7 Dec 2026).
			{
				...(setOff ? { setOffINR: setOff.setOffINR } : {}),
				...(walletAtRequest(route) ? { toWalletAtRequest: true } : {}),
			},
		);
		const order = await this.order(orderId);
		const made: RefundVoucher[] = [];
		// B10-PROMO: the order's promotional gift card money went back to its cards in the cancel's own step.
		if (setOff) return this.cancelBySetOff(order, paid, earlier, setOff, write, actor, now);
		for (const payment of paid)
			made.push(
				await this.refund(
					order,
					payment,
					this.howFor(payment, asked as Asked),
					'order_cancelled',
					actor,
					now,
					undefined,
					write.cancel.reason === 'customerAsked',
				),
			);
		return made;
	}

	/**
	 * B10-PROMO (owner, 22 Dec 2026: "Give it back to the card as promotional balance, usable until the promotion's own
	 * date; no money entry"): `sharePaise` of the order's promotional money back to its cards (or ended) for pieces
	 * cancelled or left out, in one transaction with the order's record of it. Copied values: the draws' `refundedINR` and `promoBacks` on the order
	 * follow the lots made in that same transaction; the order's revision stops a second copy, the entries' keys a retry.
	 * Nothing is posted: promotional money was a discount on the goods, never money in the books.
	 */
	private async promoBack(
		orderId: string,
		sharePaise: number,
		input: { key: string; reason: 'pieces_cancelled' | 'pieces_left_out'; valuePaise?: number },
		actor: Actor,
		now: Date,
	): Promise<void> {
		if (sharePaise <= 0 || !this.giftCards) return;
		const giftCards = this.giftCards;
		const order = await this.order(orderId);
		await this.tx.withTransaction(async (context) => {
			const given = await giftCards.givePromoBack(order, sharePaise, { ...input, by: actor.id }, context, now);
			const next: Order = {
				...order,
				giftCardDiscounts: given.draws,
				promoBacks: [...(order.promoBacks ?? []), ...given.backs],
			};
			await refuseStale(
				() => this.orders.update(next, order.revision, context, metaOf(next)),
				'Someone else changed this order first',
			);
		});
	}

	/**
	 * Before anything moves: each payment's own destination must work. A gateway refund only for money that came by a
	 * gateway with its reference, a card machine refund only for a card payment, UPI back only for UPI money; money paid
	 * back by hand from the right kind of ledger; the wallet only with a customer account.
	 */
	private async refuseFor(paid: readonly OrderPayment[], refund: Asked, order: Order): Promise<void> {
		const own = paid.map((p) => ({ payment: p, how: this.howFor(p, refund) }));
		// Brief "Gift cards" A3: with no rupee money to choose a way for and a gift card among the payments, the gift card
		// balance is the only way named, as the refund popup shows it; a bank transfer or gateway refund asked for here
		// would never happen.
		const giftCardOnly =
			paid.some((p) => refundsToGiftCard(p)) && paid.every((p) => refundsToGiftCard(p) || refundsToWallet(p));
		if (giftCardOnly && refund.how !== 'gift_card')
			throw new BadRequestException(accountsRefusal('refund_gift_card_goes_back_to_card'));
		// Money bound for the wallet needs a customer account, a person's or a business's (developer, 30 Nov): refused
		// before anything is cancelled, never halfway (a counter sale with no customer has none).
		if (own.some(({ how }) => how.how === 'wallet') && (!walletOwner(order.buyer) || !this.wallet))
			throw new ConflictException(accountsRefusal('refund_wallet_needs_customer'));
		// Brief "Refunds, fees and draft entries" §1: each payment's own way only for its own kind of payment.
		for (const { payment, how } of own) {
			const refusal =
				how.how === 'gateway' || how.how === 'card_machine' || how.how === 'upi'
					? refundWayRefusal(payment, how.how)
					: null;
			if (refusal) throw new BadRequestException(accountsRefusal(refusal));
		}
		for (const { how } of own) if (byHand(how)) await this.refuseLedger(how.how, how.ledgerId);
	}

	/**
	 * OD11 Q2: pieces still waiting for a parcel are cancelled through the order's own step (back on sale, the balance
	 * worked out again). Pieces already on a tax invoice get a price-adjustment credit note draft, refunded from it once
	 * issued; the rest of what was paid ahead comes back now with refund vouchers, payment by payment.
	 */
	async cancelWaitingPieces(
		orderId: string,
		write: WaitingPiecesCancelWrite,
		actor: Actor,
		now = new Date(),
	): Promise<WaitingPiecesCancelResult> {
		// W24 sets off the whole order's money on Cancel and refund only; pieces cancelled after a parcel left go back.
		if (write.refund.how === 'set_off') throw new BadRequestException(accountsRefusal('set_off_not_for_pieces'));
		const asked = refundingOf(write.refund, actor, now);
		const before = await this.order(orderId);
		// Which issued invoice holds each line (a line is invoiced once, with its first parcel).
		const invoiceOf = new Map(
			(await this.invoices.listForOrder(orderId))
				.filter((i) => i.status === 'issued')
				.flatMap((i) => i.lines.map((l) => [l.lineId, i.id] as const)),
		);
		const made = await this.vouchers.listForOrder(orderId);
		const paid = refundablePayments(await this.payments.listByOrder(orderId)).filter(
			(p) => refundLeft(p, made).inrPaise > 0,
		);
		await this.refuseFor(paid, asked, before);
		// Money to give back needs a location to keep its voucher at: refused before any piece is cancelled.
		if (paid.length) await this.locationOf(before);
		const saved = await this.adminOrders.cancelWaiting(orderId, write, actor, now);
		// Pieces already on a tax invoice are credited at what the buyer paid for each (after the line's coupon share),
		// with one note per invoice (review A2, A4).
		const credit = write.pieces.flatMap((piece) => {
			const line = before.lines.find((row) => row.lineId === piece.lineId);
			const invoiceId = invoiceOf.get(piece.lineId);
			return line && invoiceId
				? [{ invoiceId, lineId: piece.lineId, lowerByINR: round2(paidPerPiece(line) * piece.quantity) }]
				: [];
		});
		const notes = [];
		for (const invoiceId of new Set(credit.map((row) => row.invoiceId)))
			if (this.creditNotes)
				notes.push(
					await this.creditNotes.priceAdjustment(
						orderId,
						{
							lines: credit
								.filter((row) => row.invoiceId === invoiceId)
								.map(({ lineId, lowerByINR }) => ({ lineId, lowerByINR })),
							reason: PIECES_CANCELLED_REASON,
							refundTo: 'original_payment',
						},
						actor.id,
						now,
					),
				);
		const creditedINR = credit.reduce((sum, line) => sum + line.lowerByINR, 0);
		const backPaise = Math.max(0, Math.round(((saved.balance?.paidAheadINR ?? 0) - creditedINR) * 100));
		// Wallet brief Q5 A: shared in the proportion the order was paid, each part back where it came from.
		const byId = new Map(paid.map((payment) => [payment.id, payment]));
		const parts = proRataParts(
			paid.map((payment) => ({
				id: payment.id,
				paidPaise: Math.round(payment.amountINR * 100),
				leftPaise: refundLeft(payment, made).inrPaise,
			})),
			backPaise,
		);
		const vouchers = [];
		for (const part of parts) {
			const payment = byId.get(part.id) as OrderPayment;
			vouchers.push(
				await this.refund(
					saved,
					payment,
					this.howFor(payment, asked),
					'line_cancelled',
					actor,
					now,
					part.paise / 100,
					write.cancel.reason === 'customerAsked',
				),
			);
		}
		// B10-PROMO: the promotional share of the pieces not invoiced yet goes back to its cards now, measured on the lines
		// as they were before the cancel; pieces on a tax invoice come back with their credit note's refund.
		const { valuePaise } = promoMeasure(
			before.lines,
			write.pieces.filter((piece) => !invoiceOf.has(piece.lineId)),
		);
		await this.promoBack(
			orderId,
			promoShareOf({
				leftPaise: promoLeftPaise(before.giftCardDiscounts),
				carryingPaise: promoCarryingPaise(before),
				valuePaise,
			}),
			{ key: `order:${orderId}:promo:pieces~${saved.revision}`, reason: 'pieces_cancelled' },
			actor,
			now,
		);
		// SC6: a link still open for more than is now due (a dropped extra charge) stops; best effort, after the money.
		await this.requests?.cancelBeyondDue(orderId, actor, now).catch(() => null);
		return { vouchers, creditNoteId: notes[0]?.id ?? null, creditNoteIds: notes.map((note) => note.id) };
	}

	/**
	 * Order to Invoice brief (picture 3's Held card): money held for pieces a stock-out note left out goes back the way
	 * the buyer chose, shared across the order's payments in the proportion it was paid, each part back where it came
	 * from (PayPal and wallet money to the wallet). The shop's fault, so a PayPal share is never kept. The refund voucher
	 * takes the money out of the buyer's advance; the order's held money is then settled in its History.
	 */
	async giveBackLeft(
		orderId: string,
		write: MoneyLeftRefundWrite,
		actor: Actor,
		now = new Date(),
	): Promise<RefundVoucher[]> {
		const order = await this.order(orderId);
		const left = order.moneyLeft;
		if (!left || left.settledAt || left.amountINR <= 0)
			throw new BadRequestException(accountsRefusal('money_left_none'));
		if (write.revision !== order.revision) throw new ConflictException(accountsRefusal('order_changed'));
		const asked = refundingOf(write.refund, actor, now);
		const made = await this.vouchers.listForOrder(orderId);
		const paid = refundablePayments(await this.payments.listByOrder(orderId)).filter(
			(p) => refundLeft(p, made).inrPaise > 0,
		);
		await this.refuseFor(paid, asked, order);
		await this.locationOf(order);
		const byId = new Map(paid.map((payment) => [payment.id, payment]));
		const parts = proRataParts(
			paid.map((payment) => ({
				id: payment.id,
				paidPaise: Math.round(payment.amountINR * 100),
				leftPaise: refundLeft(payment, made).inrPaise,
			})),
			Math.round(left.amountINR * 100),
		);
		const vouchers = [];
		for (const part of parts) {
			const payment = byId.get(part.id) as OrderPayment;
			vouchers.push(
				await this.refund(
					order,
					payment,
					this.howFor(payment, asked),
					'pieces_left_out',
					actor,
					now,
					part.paise / 100,
					false,
				),
			);
		}
		await this.adminOrders.settleMoneyLeft(orderId, write.refund.how, actor, now);
		// B10-PROMO: pieces left out were never supplied, so, as on a cancel, their promotional share goes back to its
		// cards. The pieces stay on the order's lines, so their value is kept with it.
		const { valuePaise } = promoMeasure(order.lines, leftOutPieces(order.lines));
		await this.promoBack(
			orderId,
			promoShareOf({
				leftPaise: promoLeftPaise(order.giftCardDiscounts),
				carryingPaise: promoCarryingPaise(order),
				valuePaise,
			}),
			{ key: `order:${orderId}:promo:left`, reason: 'pieces_left_out', valuePaise },
			actor,
			now,
		);
		return vouchers;
	}

	/**
	 * Wallet brief W24: before a cancel is set off, what the business account owes on unpaid tax invoices, and how
	 * anything over it goes back. Refused without the service, for PayPal money while its switch is off, when nothing is
	 * owed, and when more was paid than is owed and no `rest` is given.
	 */
	private async setOffPlan(
		orderId: string,
		paid: OrderPayment[],
		earlier: RefundVoucher[],
		rest: Asked | null,
	): Promise<{ owedINR: number; setOffINR: number; rest: Asked | null; restPaid: OrderPayment[] }> {
		if (!this.setOff) throw new ConflictException(accountsRefusal('set_off_unavailable'));
		const view = await this.setOff.view(orderId);
		if (view.blocked) throw new ConflictException(accountsRefusal('set_off_paypal_off'));
		if (!view.rows.length) throw new ConflictException(accountsRefusal('set_off_nothing_owed'));
		const leftPaise = paid.reduce((sum, payment) => sum + refundLeft(payment, earlier).inrPaise, 0);
		const owedPaise = Math.round(view.owedINR * 100);
		if (owedPaise < leftPaise && !rest) throw new BadRequestException(accountsRefusal('set_off_rest_needed'));
		// The payments the rest gives back: what each has left once the set-off has taken its part, payment by payment.
		let owed = owedPaise;
		const restPaid = paid.filter((payment) => {
			const left = refundLeft(payment, earlier).inrPaise;
			const taken = Math.min(left, owed);
			owed -= taken;
			return left > taken;
		});
		return { owedINR: view.owedINR, setOffINR: Math.min(owedPaise, leftPaise) / 100, rest, restPaid };
	}

	/**
	 * W24: each payment's money set off, up to what is owed, on a kept refund voucher (Dr Customer advances, Cr Sundry
	 * debtors, under the voucher's usual key so a later invoice never takes the advance again); the rest of each payment
	 * goes back the way `rest` says.
	 */
	private async cancelBySetOff(
		order: Order,
		paid: OrderPayment[],
		earlier: RefundVoucher[],
		plan: { owedINR: number; setOffINR: number; rest: Asked | null },
		write: CancelAndRefundWrite,
		actor: Actor,
		now: Date,
	): Promise<RefundVoucher[]> {
		const made: RefundVoucher[] = [];
		let owedPaise = Math.round(plan.owedINR * 100);
		const buyerAsked = write.cancel.reason === 'customerAsked';
		for (const payment of paid) {
			const leftPaise = refundLeft(payment, earlier).inrPaise;
			const sharePaise = Math.min(leftPaise, owedPaise);
			owedPaise -= sharePaise;
			if (sharePaise > 0)
				made.push(
					await this.refund(
						order,
						payment,
						{ how: 'set_off' },
						'order_cancelled',
						actor,
						now,
						sharePaise / 100,
						buyerAsked,
					),
				);
			if (leftPaise > sharePaise)
				made.push(
					await this.refund(
						order,
						payment,
						this.howFor(payment, plan.rest as Asked),
						'order_cancelled',
						actor,
						now,
						undefined,
						buyerAsked,
					),
				);
		}
		return made;
	}

	/** Asks the payment's gateway to give it back; null when it gave no answer (or there is no gateway to ask). */
	private async askGateway(payment: OrderPayment, reference: string, amountMinor: number) {
		const port = payment.gateway ? gatewayNamed(this.gateways, payment.gateway.id) : null;
		if (!port || !payment.gateway?.reference) return { outcome: null, refusal: null };
		try {
			const result = await port.refundPayment({
				gatewayReference: payment.gateway.reference,
				refundReference: reference,
				amountMinor,
				currency: payment.currency,
			});
			return { outcome: result.outcome, refusal: result.refusalReason };
		} catch {
			return { outcome: null, refusal: null };
		}
	}

	/** The clearing a card machine payment waited in: the one fixed when it was taken, else its machine's, else none. */
	private async machineClearing(payment: OrderPayment, by: string | null): Promise<string | null> {
		if (payment.ledgerId) return payment.ledgerId;
		const own = await this.paymentMethods?.landingFor(payment.methodId, payment.instrumentId, by);
		return own?.id ?? null;
	}

	private async locationOf(order: Order): Promise<string> {
		const id = order.shipsFromLocationId ?? defaultStockLocation(await this.locations.list());
		if (!id) throw new ConflictException(accountsRefusal('refund_needs_a_location'));
		return id;
	}

	/**
	 * One payment back, with its voucher: what is left on it (all of it, unless part went back before), or `partINR` of
	 * it, the same share in the currency it was paid in (FX8). The books move only once the money has gone.
	 */
	private async refund(
		order: Order,
		payment: OrderPayment,
		how: Refunding,
		reason: RefundVoucherReason,
		actor: Actor,
		now: Date,
		partINR?: number,
		/**
		 * Owner, 30 Nov: the PayPal share (6%) is kept only when the buyer asked to cancel; when the shop stops the sale
		 * (out of stock, fraud, other) or the courier is at fault, the full amount goes back.
		 */
		buyerAsked = false,
	): Promise<RefundVoucher> {
		const locationId = await this.locationOf(order);
		// R2: a card machine refund goes against the clearing the payment waited in (its machine's), else the shared one.
		if (how.how === 'card_machine') how = { ...how, ledgerId: await this.machineClearing(payment, actor.id) };
		const left = refundLeft(payment, await this.vouchers.listForOrder(order.id));
		const rest = partINR === undefined || Math.round(partINR * 100) >= left.inrPaise;
		const amount = rest
			? { inr: left.inrPaise / 100, minor: left.minor }
			: { inr: partINR, minor: refundInPaymentCurrency(payment, partINR).amountMinor };
		// Each refund of a payment has its own reference: the first keeps the one it always had.
		const prefix = left.count ? `RF${left.count + 1}` : 'RF';
		const reference =
			byHand(how) || how.how === 'card_machine'
				? how.reference
				: gatewayRefundReference(
						how.how === 'wallet' ? `W${prefix}` : how.how === 'gift_card' ? `G${prefix}` : prefix,
						payment.id,
					);
		const answer =
			how.how === 'gateway'
				? await this.askGateway(payment, reference, amount.minor)
				: { outcome: 'accepted' as const, refusal: null };
		// Owner, 30 Nov (CA A2.10): the 6% is the PayPal mark-up already in the price. The buyer's own cancel keeps it by
		// refunding the rupee value; when the shop stops the sale, the mark-up goes back to the wallet as well.
		const markupINR = buyerAsked ? 0 : markupBack(order, payment, how, amount.inr);
		return this.tx.withTransaction(async (context) => {
			const done = await this.issue(
				{
					order,
					payment,
					how,
					reason,
					reference,
					answer,
					locationId,
					amount,
					markupINR,
				},
				actor,
				now,
				context,
			);
			// W24: the money set off settles the business account's unpaid invoices in the same step.
			if (how.how === 'set_off')
				await (this.setOff as Pick<SetOffService, 'apply'>).apply(
					order.id,
					done.amountINR,
					order.orderNumber,
					actor,
					context,
					now,
				);
			return done;
		});
	}

	/**
	 * Gift cards decision 3 (a): a bought card's money back to its buyer, within 7 days while nobody has added it. The
	 * card's amount goes back from the order's payments, through the gateway that took it (PayPal money to the wallet),
	 * each with its RF voucher; checked first, so nothing moves when a payment can't take it back that way.
	 */
	async giftCardRefundPlan(
		orderId: string,
		amountINR: number,
	): Promise<{ order: Order; parts: [OrderPayment, number][] }> {
		const order = await this.order(orderId);
		const earlier = await this.vouchers.listForOrder(orderId);
		let left = Math.round(amountINR * 100);
		const parts: [OrderPayment, number][] = [];
		const paid = refundablePayments(await this.payments.listByOrder(orderId)).sort(
			(a, b) => Number(b.method === 'gateway') - Number(a.method === 'gateway'),
		);
		for (const payment of paid) {
			if (left <= 0) break;
			const take = Math.min(left, refundLeft(payment, earlier).inrPaise);
			if (take <= 0) continue;
			const how = this.howFor(payment, { how: 'gateway' });
			if (how.how === 'gateway' && refundWayRefusal(payment, 'gateway'))
				throw new ConflictException(accountsRefusal('gift_card_refund_needs_gateway'));
			parts.push([payment, take / 100]);
			left -= take;
		}
		if (left > 0) throw new ConflictException(accountsRefusal('gift_card_refund_more_than_paid'));
		return { order, parts };
	}

	/** Pays a planned gift card refund back, payment by payment, each with its voucher. */
	async giftCardRefund(
		plan: { order: Order; parts: [OrderPayment, number][] },
		actor: Actor,
		now = new Date(),
	): Promise<RefundVoucher[]> {
		const made: RefundVoucher[] = [];
		for (const [payment, amountINR] of plan.parts)
			made.push(
				await this.refund(
					plan.order,
					payment,
					this.howFor(payment, { how: 'gateway' }),
					'gift_card_refunded',
					actor,
					now,
					amountINR,
					true,
				),
			);
		return made;
	}

	/**
	 * The shop's own refunds (OD1): money paid for pieces that sold out first, or paid after the order was cancelled.
	 * The shop has asked the gateway already; this gives that refund its RF voucher, numbered and posted once the money
	 * has gone. A payment that has its voucher keeps it; with no location to keep one at, none is made.
	 */
	async automatic(
		order: Order,
		payment: OrderPayment,
		refund: {
			reference: string;
			outcome: 'accepted' | 'duplicate' | 'refused' | 'unknown';
			reason: 'sold_out_before_payment' | 'paid_after_cancel' | 'order_cancelled';
		},
		now = new Date(),
		/** The caller's transaction, when the voucher must stand or fall with what it did (a PayPal refund is this). */
		within?: TransactionContext,
	): Promise<RefundVoucher | null> {
		// What is left on the payment goes back: a retry finds nothing left and keeps the voucher it made; a payment
		// part-refunded earlier (pieces cancelled) gives back only the rest.
		const own = (await this.vouchers.listForOrder(order.id)).filter((voucher) => voucher.paymentId === payment.id);
		const left = refundLeft(payment, own);
		const last = own.at(-1);
		if (last && left.inrPaise <= 0) return last;
		const locationId = order.shipsFromLocationId ?? defaultStockLocation(await this.locations.list());
		if (!locationId) return null;
		const answer = { outcome: refund.outcome === 'unknown' ? null : refund.outcome, refusal: null };
		// Sold out first, or paid after the shop cancelled it: our side, so PayPal money goes to the wallet in full,
		// its mark-up too (owner, 30 Nov; CA A2.10).
		const how: Refunding = refundsToGiftCard(payment)
			? { how: 'gift_card' }
			: refundsToWallet(payment)
				? { how: 'wallet', buyerAsked: null }
				: { how: 'gateway' };
		const run = (context: TransactionContext) =>
			this.issue(
				{
					order,
					payment,
					how,
					reason: refund.reason,
					reference: refund.reference,
					answer,
					locationId,
					...(own.length ? { amount: { inr: left.inrPaise / 100, minor: left.minor } } : {}),
					markupINR: markupBack(order, payment, how, own.length ? left.inrPaise / 100 : payment.amountINR),
				},
				{ id: null, name: 'System' },
				now,
				context,
			);
		return within ? run(within) : this.tx.withTransaction(run);
	}

	/** The voucher itself: numbered, settled (posted) when refunded, saved and logged, in the caller's transaction. */
	private async issue(
		input: {
			order: Order;
			payment: OrderPayment;
			how: Refunding;
			reason: RefundVoucherReason;
			reference: string;
			answer: { outcome: 'accepted' | 'duplicate' | 'refused' | null; refusal: string | null };
			locationId: string;
			/** What goes back, in rupees and in the payment's currency (minor units); left out = the whole payment. */
			amount?: { inr: number; minor: number };
			/** The PayPal mark-up given back on top of `amount` (CA A2.10); 0 when none. */
			markupINR: number;
		},
		actor: Actor,
		now: Date,
		context: TransactionContext,
	): Promise<RefundVoucher> {
		const { order, payment, how, reason, reference, answer, locationId } = input;
		const id = `rf_${randomUUID()}`;
		const at = now.toISOString();
		const voucher = RefundVoucher.parse({
			id,
			number: await this.numbers.issue('refundVoucher', { date: now }, context),
			date: istDay(now),
			orderId: order.id,
			orderNumber: order.orderNumber,
			paymentId: payment.id,
			receiptNumber: payment.receiptNumber,
			receiptDate: payment.receivedOn,
			payee: order.buyer?.name ?? order.orderNumber,
			amountINR: round2(input.amount?.inr ?? payment.amountINR),
			markupINR: input.markupINR,
			currency: payment.currency,
			amount: input.amount ? input.amount.minor / 100 : payment.amount,
			how: how.how,
			reference,
			reason,
			// W24: money set off is kept on the business account: nothing paid out.
			status: how.how === 'set_off' ? 'kept' : refundStatusOf(answer.outcome),
			refusal: answer.refusal,
			ledgerId: byHand(how) || how.how === 'card_machine' ? (how.ledgerId ?? null) : null,
			buyerAsked: how.how === 'wallet' ? how.buyerAsked : null,
			locationId,
			createdAt: at,
			createdBy: actor.id,
			updatedAt: at,
		});
		const done = await this.settle(voucher, payment, actor.id, context, order);
		await this.vouchers.insert(done, context);
		await this.log.append(actor.id, 'refundVoucher.issue', 'refundVoucher', id, [], {
			number: done.number,
			order: order.orderNumber,
			reason,
		});
		// Owner, 7 Dec 2026: the buyer's request for the wallet is kept in the voucher's log, for an audit.
		if (done.buyerAsked)
			await this.log.append(actor.id, 'refundVoucher.buyer_asked', 'refundVoucher', id, [], {
				how: done.buyerAsked.how,
				words: done.buyerAsked.words,
			});
		// B7-RF3: a refusal keeps the gateway's words in the log, as the Edit Log's Why (kept as said that day).
		await this.log.append(null, 'refundVoucher.outcome', 'refundVoucher', id, [], {
			status: done.status,
			how: done.how,
			number: done.number,
			...(done.refusal ? { refusal: done.refusal } : {}),
		});
		return done;
	}

	/** Once refunded: the payment reads Refunded and the voucher posts (Customer advance against where it went). */
	private async settle(
		voucher: RefundVoucher,
		paid: OrderPayment,
		actorId: string | null,
		context: TransactionContext,
		order?: Order,
	): Promise<RefundVoucher> {
		if (voucher.status !== 'refunded' && voucher.status !== 'kept') return voucher;
		let payment = paid;
		if (voucher.how === 'wallet') await this.toWallet(voucher, order, actorId, context);
		// A gift card payment: back to the cards it was drawn from, as new lots (dated, once per amount).
		let giftCardLots: RefundVoucher['giftCardLots'];
		if (voucher.how === 'gift_card') {
			const back = await (this.giftCards as Pick<GiftCardsService, 'refundToCards'>).refundToCards(
				payment,
				voucher.amountINR,
				{
					orderId: voucher.orderId,
					orderNumber: voucher.orderNumber,
					document: { type: 'refundVoucher', id: voucher.id, number: voucher.number },
					by: actorId,
				},
				context,
				new Date(voucher.createdAt),
			);
			payment = back.payment;
			giftCardLots = back.lots;
		}
		// The payment reads Refunded once nothing is left on it; a part refund (OD11 Q2) leaves it received.
		// A part refund records what has gone back on the payment, so the order's balance stops counting it and a later
		// cancel gives back only the rest (review A1, 30 Nov).
		const others = (await this.vouchers.listForOrder(voucher.orderId)).filter((v) => v.id !== voucher.id);
		const left = refundLeft(payment, [...others, voucher]).inrPaise;
		await this.payments.save(
			left <= 0
				? { ...payment, state: 'refunded' }
				: { ...payment, refundedINR: (Math.round(payment.amountINR * 100) - left) / 100 },
			context,
		);
		// B7-RF3: a cancelled order's balance follows its payments in this same transaction.
		await this.adminOrders.refundSettled(voucher.orderId, context);
		const posted = await this.ledger.post(
			{
				date: voucher.date,
				narration: `Refund voucher ${voucher.number} · receipt ${voucher.receiptNumber ?? '—'} · ${voucher.orderNumber}`,
				lines: refundVoucherPosting(
					voucher.amountINR,
					voucher.how === 'wallet'
						? { id: await this.walletLedger(actorId) }
						: voucher.how === 'gift_card'
							? { id: await this.giftCardsLedger(actorId) }
							: voucher.how === 'set_off'
								? // W24 (accounts chat): the advance moves onto what the business owes, Cr Sundry debtors.
									{ role: 'debtors_control' }
								: voucher.ledgerId
									? { id: voucher.ledgerId }
									: // A card machine with no clearing of its own: the shared UPI and card clearing.
										{
											role:
												voucher.how === 'card_machine'
													? 'upi_card_clearing'
													: 'gateway_clearing',
										},
					voucher.chargeINR,
					voucher.markupINR > 0
						? { ledger: { id: await this.markupLedger(actorId) }, amountINR: voucher.markupINR }
						: null,
				).map((line) => ({ ...line, locationId: voucher.locationId })),
				source: { type: 'refundVoucher', id: voucher.id, number: voucher.number },
				idempotencyKey: `refundVoucher:${voucher.id}`,
			},
			context,
			actorId,
		);
		return { ...voucher, voucherId: posted.id, ...(giftCardLots ? { giftCardLots } : {}) };
	}

	/** Gift cards outstanding; books set up before CH-COMMON v12 get it at first use (no migration). */
	private giftCardsLedger(by: string | null): Promise<string> {
		return this.ledger.ensureRoleLedger(
			'gift_cards_outstanding',
			GIFT_CARDS_OUTSTANDING_LEDGER_NAME,
			'current_liabilities',
			by,
		);
	}

	/** CA A2.10 (a): "PayPal mark-up refunded", an expense made at first use. */
	private markupLedger(by: string | null): Promise<string> {
		return this.ledger.ensureRoleLedger(
			'paypal_markup_refunded',
			'PayPal mark-up refunded',
			'indirect_expenses',
			by,
		);
	}

	/** The customer wallet's ledger; books set up before it existed get it at first use (no migration). */
	private walletLedger(by: string | null): Promise<string> {
		return this.ledger.ensureRoleLedger('customer_wallet', CUSTOMER_WALLET_LEDGER_NAME, 'current_liabilities', by);
	}

	/** The voucher's money into the customer's wallet, in the voucher's transaction (once: keyed by the voucher). */
	private async toWallet(
		voucher: RefundVoucher,
		order: Order | undefined,
		actorId: string | null,
		context: TransactionContext,
	): Promise<void> {
		const customerId = walletOwner(order?.buyer);
		if (!this.wallet || !customerId) throw new ConflictException(accountsRefusal('refund_wallet_needs_customer'));
		await this.wallet.move(
			{
				customerId,
				kind: 'refund',
				amountINR: round2(voucher.amountINR + voucher.markupINR),
				order: { id: voucher.orderId, number: voucher.orderNumber },
				document: { type: 'refundVoucher', id: voucher.id, number: voucher.number },
				note: voucher.markupINR ? `PayPal mark-up refunded: ₹${voucher.markupINR}` : '',
				by: actorId,
			},
			new Date(voucher.createdAt),
			context,
		);
	}

	/**
	 * A voucher Try again or Pay by bank transfer may act on. Gift card and wallet money goes back to its balance at once,
	 * never through a gateway or by hand (owner's note on B10-RF3), so such a voucher is refused by name whatever its
	 * status says; then one whose money has gone back already.
	 */
	private async open(id: string): Promise<{ voucher: RefundVoucher; payment: OrderPayment }> {
		const voucher = await this.get(id);
		if (voucher.how === 'gift_card' || voucher.how === 'wallet')
			throw new ConflictException(accountsRefusal('refund_voucher_to_balance'));
		if (voucher.status === 'refunded')
			throw new ConflictException(accountsRefusal('refund_voucher_already_refunded'));
		const payment = await this.payments.findById(voucher.paymentId);
		if (!payment) throw new NotFoundException('payment_not_found');
		return { voucher, payment };
	}

	private async update(
		before: RefundVoucher,
		next: RefundVoucher,
		payment: OrderPayment,
		action: string,
		actorId: string | null,
	): Promise<RefundVoucher> {
		return this.tx.withTransaction(async (context) => {
			const done = await this.settle(next, payment, actorId, context);
			await this.vouchers.save(done, before.updatedAt, context).catch((error: Error) => {
				throw new ConflictException(accountsRefusal(error.message));
			});
			// B7-RF3: a retry the gateway refused again keeps its words in the log (the Edit Log's Why).
			await this.log.append(
				actorId,
				action,
				'refundVoucher',
				before.id,
				[{ field: 'status', before: before.status, after: done.status }],
				done.refusal ? { refusal: done.refusal } : undefined,
			);
			return done;
		});
	}

	/** "Failed: try again": the gateway is asked again with the same reference. */
	async retry(id: string, actorId: string | null, now = new Date()): Promise<RefundVoucher> {
		const { voucher, payment } = await this.open(id);
		if (voucher.how !== 'gateway') throw new ConflictException(accountsRefusal('refund_voucher_not_by_gateway'));
		const answer = await this.askGateway(payment, voucher.reference, Math.round(voucher.amount * 100));
		const next = {
			...voucher,
			status: refundStatusOf(answer.outcome),
			refusal: answer.refusal,
			date: istDay(now),
			updatedAt: now.toISOString(),
		};
		return this.update(voucher, next, payment, 'refundVoucher.retry', actorId);
	}

	/** A refund the gateway wouldn't make, paid by bank transfer instead (from a cash or bank ledger, with its UTR). */
	async byHand(id: string, write: RefundByHand, actorId: string | null, now = new Date()): Promise<RefundVoucher> {
		const { voucher, payment } = await this.open(id);
		await this.refuseLedger('bank_transfer', write.ledgerId);
		const next: RefundVoucher = {
			...voucher,
			how: 'bank_transfer',
			reference: write.reference,
			ledgerId: write.ledgerId,
			status: 'refunded',
			refusal: null,
			date: istDay(now),
			updatedAt: now.toISOString(),
		};
		return this.update(voucher, next, payment, 'refundVoucher.by_hand', actorId);
	}

	/** Q11: every print is in the voucher's log. */
	async printed(id: string, actorId: string | null): Promise<void> {
		await this.log.append(actorId, 'refundVoucher.print', 'refundVoucher', id, [], { format: 'pdf' });
	}
}
