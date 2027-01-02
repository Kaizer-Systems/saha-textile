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
	type CreditNote,
	type MoneyLeftRefundWrite,
	type Order,
	type OrderPayment,
	RefundVoucher,
	type RefundByHand,
	type RefundHowWrite,
	type RefundVoucherReason,
	type RefundVoucherStatus,
	type RefundVoucherView,
	type RefundWay,
	type WaitingPiecesCancelResult,
	type WaitingPiecesCancelWrite,
} from '@saha-textile/contracts';
import {
	type AdminOrderRepository,
	buyerAskedRecord,
	creditNotesTook,
	CUSTOMER_WALLET_LEDGER_NAME,
	defaultStockLocation,
	gatewayRefundReference,
	istDay,
	ledgerClass,
	type LedgerRef,
	type LocationRepository,
	leftOutPieces,
	type OrderMoney,
	type OrderPaymentRepository,
	payByBankRefusal,
	PIECES_CANCELLED_REASON,
	promoCarryingPaise,
	promoLeftPaise,
	promoMeasure,
	promoShareOf,
	proRataParts,
	refundablePayments,
	refundEvent,
	refundInPaymentCurrency,
	refundLedgerRefusal,
	refundLeft,
	refundPart,
	type RefundLookup,
	refundLookup,
	refundsToGiftCard,
	refundsToWallet,
	refundVoucherActions,
	refundVoucherPosting,
	refundWayRefusal,
	statusAfterAsking,
	statusAfterLookup,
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

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { CashPayments } from '../cash/cash-payments';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { BooksPostingService } from '../ledger/books-posting';
import { type Actor, AdminOrdersService } from '../admin-orders/admin-orders.service';
import { orderMoved, refuseIfMoved } from '../admin-orders/order-moved';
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
import { WalletService } from '../wallet/wallet.service';
import { GiftCardsService } from '../gift-cards/gift-cards.service';
import { PaymentMethodsService } from '../payment-methods/payment-methods.service';
import { isCashBox, refuseOthersCashBox } from './refund-cash-box';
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

/** The order's refunds so far: its refund vouchers, and its credit notes with what their refunds took of each payment. */
interface Refunded {
	vouchers: readonly RefundVoucher[];
	creditNotes: readonly CreditNote[];
}

/**
 * One refund to make: a payment, its way back, how much (in rupees and in the payment's own currency), the refund event
 * it belongs to, and whether the buyer chose it (so a PayPal mark-up is kept).
 */
interface Intent {
	payment: OrderPayment;
	how: Refunding;
	amount: { inr: number; minor: number };
	eventKey: string;
	reason: RefundVoucherReason;
	buyerAsked: boolean;
}

const toPaise = (rupees: number): number => Math.round(rupees * 100);

/**
 * Where a "not sent" credit note's money goes: an order on account was never paid for, so the note is kept on the
 * business's account (it takes the invoice off what the business owes); any other order's goes back the way it came.
 */
const creditTo = (order: Pick<Order, 'placedWith' | 'buyer'>): 'customer_account' | 'original_payment' =>
	order.placedWith === 'onAccount' && order.buyer?.businessId ? 'customer_account' : 'original_payment';

/** A voucher's own time stamp always moves on, so a save over the copy read can never match a later copy. */
const stamp = (before: Pick<RefundVoucher, 'updatedAt'>, now: Date): string =>
	new Date(Math.max(now.getTime(), Date.parse(before.updatedAt) + 1)).toISOString();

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
 * Refund vouchers (accounts brief C, Rule 51): money given back before anything was invoiced.
 *
 * Intent first, then the gateway, then the answer (audit verdict, 23 Dec 2026: RR-01 to RR-05, A-76, A-38, A-50):
 * 1. The intent. In ONE transaction with the order's own change (the cancel, the pieces cancelled, the held money
 *    claimed) each payment's refund is saved as a voucher "to send", under its refund event's key (one voucher per
 *    payment and event), and takes its part of the payment's cap by a guarded update. How much goes back is the order
 *    money rule's figure, read inside that transaction. If any of it fails, nothing happened.
 * 2. The gateway. Only then is each voucher sent, one by one: its gateway is asked with the voucher's own reference
 *    (a retry never refunds twice), or its entry is posted. Nothing is asked of a gateway before its voucher exists.
 * 3. The answer is saved on that voucher alone, in its own transaction (owner, 22 Dec 2026: each saved on its own, so
 *    one gateway's failure never undoes another's success), over the copy that was read.
 * A voucher that stopped anywhere says where (to send, waiting for the gateway, refused) and is resumed from its own
 * row: sent, asked again, or paid by bank transfer once the gateway has answered that it made no refund. A second
 * voucher is never made for the same refund. A voucher is never edited or cancelled.
 */
@Injectable()
export class RefundVouchersService {
	constructor(
		private readonly adminOrders: AdminOrdersService,
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly orders: Pick<AdminOrderRepository, 'findById' | 'update'>,
		@Inject(ORDER_PAYMENT_REPOSITORY)
		private readonly payments: Pick<
			OrderPaymentRepository,
			'listByOrder' | 'findById' | 'save' | 'claimRefund' | 'settleRefund'
		>,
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
		private readonly creditNotes: Pick<ReturnsService, 'priceAdjustment' | 'notSent' | 'issue'> | null = null,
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
		/** The gateway's own clearing, which its refunds come out of; last. Not optional where the app wires it. */
		@Inject(BooksPostingService)
		private readonly books: Pick<BooksPostingService, 'gatewayMoney'> | null = null,
		/** R4-18: whose cash box a person may pay out of; last. Not optional where the app wires it: without it cash is refused. */
		@Inject(CashPayments)
		private readonly cash: Pick<CashPayments, 'leaves'> | null = null,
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
		if (!order) throw new NotFoundException(accountsRefusal('order_not_found'));
		return order;
	}

	async get(id: string): Promise<RefundVoucher> {
		const voucher = await this.vouchers.get(id);
		if (!voucher) throw new NotFoundException(accountsRefusal('refund_voucher_not_found'));
		return voucher;
	}

	/** A voucher as its page reads it: with what may be done to it now. */
	async view(id: string): Promise<RefundVoucherView> {
		const voucher = await this.get(id);
		return { ...voucher, actions: refundVoucherActions(voucher) };
	}

	listForOrder(orderId: string): Promise<RefundVoucher[]> {
		return this.vouchers.listForOrder(orderId);
	}

	/**
	 * Money paid back by hand leaves from the right kind of ledger (its group, or one above it): a bank transfer from cash
	 * or bank, UPI from a bank, cash from a cash ledger. Out of a cash box only at a location the person works at (R4-18).
	 */
	private async refuseLedger(
		how: 'bank_transfer' | 'upi' | 'cash',
		ledgerId: string,
		actorId: string | null,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<void> {
		const chart = await this.ledger.chart();
		const from = chart.ledgers.find((l) => l.id === ledgerId);
		const refusal = refundLedgerRefusal(how, from ? ledgerClass(from, chart.groups) : 'other');
		if (refusal) throw new BadRequestException(accountsRefusal(refusal));
		await refuseOthersCashBox(this.cash, chart, ledgerId, actorId, principal);
	}

	/**
	 * C1: cancel a paid order none of which has left, and give its money back with a voucher for each payment.
	 * The cancel, the vouchers "to send" and the payments' caps are one transaction; the vouchers are then sent one by one.
	 * A-74: bought gift cards that can still be undone are undone in that transaction and refunded with the rest; a card
	 * someone has added or spent is kept, and its money is not refunded.
	 *
	 * OS-04 (audit verdict, 23 Dec 2026; owner: "after the invoice, always a credit note"): an order whose tax invoice
	 * is made but which no parcel has taken is cancelled here too. In the cancel's own transaction each of its invoices
	 * gets a "not sent" credit note for every piece still on it, with its delivery charge, issued at once: the goods go
	 * back into stock at the cost the invoice recorded. The note's money goes back from the note (Refund now, the credit
	 * note's own refund path); only what no note covers gets refund vouchers here. The result names the notes.
	 */
	async cancelAndRefund(
		orderId: string,
		write: CancelAndRefundWrite,
		actor: Actor,
		now = new Date(),
		principal?: AuthenticatedPrincipal,
	) {
		const before = await this.order(orderId);
		// A pop-up left open after the order moved on hears that first (owner, 23 Dec 2026); the cancel step checks it
		// again inside its own transaction.
		refuseIfMoved(before.status, write.from, orderMoved);
		const invoices = (await this.invoices.listForOrder(orderId)).filter((i) => i.status === 'issued');
		// A set-off is worked out on the order's payments; with a credit note in the way it is made from the note.
		if (invoices.length && (write.refund.how === 'set_off' || !this.creditNotes))
			throw new ConflictException(accountsRefusal('refund_after_invoice_needs_credit_note'));
		// A payment part given back already (pieces cancelled, OD11 Q2) gives back only what is left.
		const paid = this.open(await this.adminOrders.moneyOf(before));
		// An invoiced order on credit has nothing to refund yet still needs this step: only it makes the credit note.
		if (!paid.length && !invoices.length) throw new ConflictException(accountsRefusal('nothing_to_refund'));
		const asked = write.refund.how === 'set_off' ? null : refundingOf(write.refund, actor, now);
		// W24: checked before anything is cancelled.
		const setOff =
			write.refund.how === 'set_off'
				? await this.setOffPlan(
						orderId,
						paid,
						write.refund.rest ? refundingOf(write.refund.rest, actor, now) : null,
					)
				: null;
		// The rest's route is checked as any refund's is, for the payments it gives back; all of it set off needs no route.
		const route = setOff ? setOff.rest : asked;
		if (route)
			await this.refuseFor(
				setOff ? setOff.restPaid : paid.map(({ payment }) => payment),
				route,
				before,
				actor.id,
				principal,
			);
		// Every voucher is kept at a location: with none, refused before the order is cancelled, never after it (found by
		// the W24 browser check: the order stayed cancelled with its money neither refunded nor set off).
		await this.locationOf(before);
		const buyerAsked = write.cancel.reason === 'customerAsked';
		let made: RefundVoucher[] = [];
		await this.adminOrders.changeStatus(
			orderId,
			{
				to: 'cancelled',
				from: write.from,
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
			// The intent: in the cancel's own transaction, after its gift cards are undone. What goes back is what the
			// cancelled order owes back by the rule (all it holds, less a gift card it can no longer take back).
			async (context, cancelled) => {
				// OS-04: the credit notes first, so their money counts as on its way back and gets no voucher.
				for (const invoice of invoices) {
					const note = await (this.creditNotes as Pick<ReturnsService, 'notSent'>).notSent(
						orderId,
						{
							invoiceId: invoice.id,
							// Every piece still on the invoice: the note's own rule takes off what earlier notes credited.
							pieces: invoice.lines.map((line) => ({ lineId: line.lineId, quantity: line.quantity })),
							delivery: true,
							refundTo: creditTo(before),
						},
						actor.id,
						now,
					);
					await (this.creditNotes as Pick<ReturnsService, 'issue'>).issue(
						note.id,
						note.version,
						actor.id,
						now,
					);
				}
				const worked = await this.adminOrders.moneyOf(cancelled);
				const shares = this.shares(worked, toPaise(worked.money.toRefundINR));
				let owedPaise = setOff ? toPaise(setOff.owedINR) : 0;
				const intents: Intent[] = [];
				for (const { payment, amount } of shares) {
					// W24: each payment's money is set off first, up to what is owed; the rest goes back the way asked.
					const setOffPaise = Math.min(toPaise(amount.inr), owedPaise);
					owedPaise -= setOffPaise;
					const restPaise = toPaise(amount.inr) - setOffPaise;
					// In the payment's own currency the two parts add up to the share exactly.
					const setOffMinor =
						restPaise > 0 ? refundInPaymentCurrency(payment, setOffPaise / 100).amountMinor : amount.minor;
					if (setOffPaise > 0)
						intents.push({
							payment,
							how: { how: 'set_off' },
							amount: { inr: setOffPaise / 100, minor: setOffMinor },
							eventKey: refundEvent.cancelSetOff(orderId),
							reason: 'order_cancelled',
							buyerAsked,
						});
					if (restPaise > 0)
						intents.push({
							payment,
							how: this.howFor(payment, route as Asked),
							amount:
								setOffPaise > 0
									? { inr: restPaise / 100, minor: Math.max(0, amount.minor - setOffMinor) }
									: amount,
							eventKey: refundEvent.cancel(orderId),
							reason: 'order_cancelled',
							buyerAsked,
						});
				}
				made = await this.saveIntents(cancelled, intents, actor, now, context);
			},
			{ withCreditNote: invoices.length > 0 },
		);
		// B10-PROMO: the order's promotional gift card money went back to its cards in the cancel's own step.
		return this.sendAll(made, actor.id, now);
	}

	/** The payments that can still give money back, each with what is left on it by the rule (and the database's cap). */
	private open(worked: {
		money: OrderMoney;
		payments: readonly OrderPayment[];
	}): { payment: OrderPayment; leftPaise: number }[] {
		const refundable = refundablePayments(worked.payments);
		return worked.money.payments.flatMap((row) => {
			const payment = refundable.find((one) => one.id === row.id);
			return payment && row.leftINR > 0 ? [{ payment, leftPaise: toPaise(row.leftINR) }] : [];
		});
	}

	/**
	 * `paise` of a payment in rupees and in its own currency (FX8): the same share of what was paid, never a new rate, and
	 * the last part whatever the order's vouchers and credit notes left of it (`refundPart`).
	 */
	private part(
		payment: OrderPayment,
		{ vouchers, creditNotes }: Refunded,
		paise: number,
	): { inr: number; minor: number } {
		const left = refundLeft(payment, [...vouchers, ...creditNotesTook(payment, creditNotes)]);
		return { inr: paise / 100, minor: refundPart(payment, paise, left).amountMinor };
	}

	/**
	 * `backPaise` shared over the payments that still have money (wallet brief Q5 A): in the proportion the order was
	 * paid, each part capped at what is left on its payment, the whole of a payment when it takes all that is left.
	 */
	private shares(
		worked: { money: OrderMoney; payments: readonly OrderPayment[] } & Refunded,
		backPaise: number,
	): { payment: OrderPayment; amount: { inr: number; minor: number } }[] {
		const open = this.open(worked);
		const byId = new Map(open.map((row) => [row.payment.id, row.payment]));
		return proRataParts(
			open.map(({ payment, leftPaise }) => ({
				id: payment.id,
				paidPaise: toPaise(payment.amountINR),
				leftPaise,
			})),
			backPaise,
		).map((share) => {
			const payment = byId.get(share.id) as OrderPayment;
			return { payment, amount: this.part(payment, worked, share.paise) };
		});
	}

	/**
	 * Step 1, the intent: each refund saved as a voucher "to send" in the caller's transaction, numbered, under its event
	 * key, with its part of the payment's cap taken by the guarded update. Refused, undoing the caller's whole step, when
	 * a payment has not that much left (`refund_more_than_payment`) or already has a voucher for this event
	 * (`refund_already_started`: a second press or a second copy). Nothing is asked of any gateway here.
	 * Copied values: the voucher keeps the order's number, the payee's name and the receipt's number and date as issued
	 * on purpose; the payment's cap moves in this same transaction.
	 */
	private async saveIntents(
		order: Order,
		intents: readonly Intent[],
		actor: Actor,
		now: Date,
		context: TransactionContext,
	): Promise<RefundVoucher[]> {
		if (!intents.length) return [];
		const locationId = await this.locationOf(order);
		const at = now.toISOString();
		const made: RefundVoucher[] = [];
		for (const intent of intents) {
			const { payment, amount, reason } = intent;
			// R2: a card machine refund goes against the clearing the payment waited in (its machine's), else the shared one.
			const how: Refunding =
				intent.how.how === 'card_machine'
					? { ...intent.how, ledgerId: await this.machineClearing(payment, actor.id) }
					: intent.how;
			if (!(await this.payments.claimRefund(payment.id, toPaise(amount.inr), context)))
				throw new ConflictException(accountsRefusal('refund_more_than_payment'));
			const id = `rf_${randomUUID()}`;
			// The voucher's own id is its reference at the gateway, so asking again can never refund twice.
			const reference =
				byHand(how) || how.how === 'card_machine'
					? how.reference
					: gatewayRefundReference(
							how.how === 'wallet'
								? 'W'
								: how.how === 'gift_card'
									? 'G'
									: how.how === 'set_off'
										? 'S'
										: '',
							id,
						);
			// N4: a refund voucher is a GST paper (s.31(3)(e), rule 51), counted by the GST registration of the receipt
			// voucher it refunds, else of the order's place.
			const gstRegistrationId = await this.numbers.refundRegistration(
				{ number: payment.receiptNumber, paymentId: payment.id },
				locationId,
			);
			const voucher = RefundVoucher.parse({
				id,
				number: await this.numbers.issue(
					'refundVoucher',
					{ date: now, gstRegistrationId, holder: { kind: 'refundVoucher', id }, by: actor.id },
					context,
				),
				// Copied value: the registration is kept as issued on purpose.
				gstRegistrationId,
				date: istDay(now),
				orderId: order.id,
				orderNumber: order.orderNumber,
				paymentId: payment.id,
				eventKey: intent.eventKey,
				receiptNumber: payment.receiptNumber,
				receiptDate: payment.receivedOn,
				payee: order.buyer?.name ?? order.orderNumber,
				amountINR: round2(amount.inr),
				// Owner, 30 Nov (CA A2.10): the 6% is the PayPal mark-up already in the price. The buyer's own cancel keeps
				// it by refunding the rupee value; when the shop stops the sale, the mark-up goes back to the wallet too.
				markupINR: intent.buyerAsked ? 0 : markupBack(order, payment, how, amount.inr),
				currency: payment.currency,
				amount: amount.minor / 100,
				how: how.how,
				reference,
				reason,
				status: 'to_send',
				ledgerId: byHand(how) || how.how === 'card_machine' ? (how.ledgerId ?? null) : null,
				buyerAsked: how.how === 'wallet' ? how.buyerAsked : null,
				locationId,
				createdAt: at,
				createdBy: actor.id,
				updatedAt: at,
			});
			await this.vouchers.insert(voucher, context).catch((error: Error) => {
				if (error.message === 'duplicate_refund_voucher')
					throw new ConflictException(accountsRefusal('refund_already_started'));
				throw error;
			});
			await this.log.append(actor.id, 'refundVoucher.issue', 'refundVoucher', id, [], {
				number: voucher.number,
				order: order.orderNumber,
				reason,
			});
			// Owner, 7 Dec 2026: the buyer's request for the wallet is kept in the voucher's log, for an audit.
			if (voucher.buyerAsked)
				await this.log.append(actor.id, 'refundVoucher.buyer_asked', 'refundVoucher', id, [], {
					how: voucher.buyerAsked.how,
					words: voucher.buyerAsked.words,
				});
			made.push(voucher);
		}
		return made;
	}

	/**
	 * Steps 2 and 3 for the vouchers one request made, one by one. A voucher that cannot be sent now (its gateway is
	 * down, the books refuse the entry) stays as it is, to be resumed from its own row: it never undoes another's
	 * success, and the request still answers with every voucher as it stands.
	 */
	private async sendAll(
		made: readonly RefundVoucher[],
		actorId: string | null,
		now: Date,
	): Promise<RefundVoucherView[]> {
		const out: RefundVoucherView[] = [];
		for (const voucher of made) {
			const next = await this.send(voucher, actorId, now).catch((error: unknown) =>
				this.stopped(voucher, error, now),
			);
			// Each comes back with what may be done to it now, so the result pop-up offers exactly that.
			out.push({ ...next, actions: refundVoucherActions(next) });
		}
		return out;
	}

	/**
	 * A voucher whose send failed in our own step keeps why on its row, so its page says where it stopped. Best effort:
	 * the voucher as it stands is returned whether or not the note could be saved.
	 */
	private async stopped(voucher: RefundVoucher, error: unknown, now: Date): Promise<RefundVoucher> {
		const current = await this.get(voucher.id);
		if (current.status !== 'to_send') return current;
		const why = (error instanceof Error ? error.message : String(error)).slice(0, 300);
		const next: RefundVoucher = { ...current, stoppedWhy: why, updatedAt: stamp(current, now) };
		return this.vouchers
			.save(next, current.updatedAt)
			.then(() => next)
			.catch(() => this.get(voucher.id));
	}

	/**
	 * Step 2 and 3 for one voucher: its gateway is asked with the voucher's own reference (never inside a transaction),
	 * or, for money that needs no gateway, it is simply due to be posted; then the answer is saved on it. "Duplicate"
	 * means the gateway already holds this reference, so its own refund list says what became of it; no answer is never
	 * read as a refusal.
	 */
	private async send(voucher: RefundVoucher, actorId: string | null, now: Date): Promise<RefundVoucher> {
		if (voucher.how !== 'gateway')
			return this.answer(voucher, { status: voucher.how === 'set_off' ? 'kept' : 'refunded' }, actorId, now);
		const payment = await this.payment(voucher.paymentId);
		const asked = await this.askGateway(payment, voucher.reference, toPaise(voucher.amount));
		const found = asked.outcome === 'duplicate' ? await this.lookup(payment, voucher.reference) : null;
		return this.answer(
			voucher,
			{ status: statusAfterAsking(asked.outcome, found), refusal: asked.refusal, askedAt: now.toISOString() },
			actorId,
			now,
		);
	}

	/**
	 * Step 3, the answer, on this voucher alone and in its own transaction: once refunded (or set off) the money moves
	 * (wallet, gift card lots, set-off, the payment's refunded total, the books), the voucher is saved over the copy that
	 * was read (two copies answering at once: one saves, the other's whole step is undone), and the order's summary is
	 * worked out again. A refusal keeps the gateway's words in the log, as the Edit Log's Why (B7-RF3).
	 */
	private async answer(
		before: RefundVoucher,
		change: Partial<RefundVoucher> & { status: RefundVoucherStatus },
		actorId: string | null,
		now: Date,
		action = 'refundVoucher.outcome',
	): Promise<RefundVoucher> {
		const next: RefundVoucher = {
			...before,
			refusal: null,
			stoppedWhy: null,
			...change,
			date: istDay(now),
			updatedAt: stamp(before, now),
		};
		return this.tx.withTransaction(async (context) => {
			const gone = next.status === 'refunded' || next.status === 'kept';
			const done = gone ? await this.settle(next, actorId, context, now) : next;
			await this.vouchers.save(done, before.updatedAt, context).catch((error: Error) => {
				throw new ConflictException(accountsRefusal(error.message));
			});
			if (gone) await this.adminOrders.moneyMoved(done.orderId, context, now);
			await this.log.append(
				actorId,
				action,
				'refundVoucher',
				before.id,
				[{ field: 'status', before: before.status, after: done.status }],
				{
					status: done.status,
					how: done.how,
					number: done.number,
					...(done.refusal ? { refusal: done.refusal } : {}),
				},
			);
			return done;
		});
	}

	private async payment(id: string): Promise<OrderPayment> {
		const payment = await this.payments.findById(id);
		if (!payment) throw new NotFoundException(accountsRefusal('payment_not_found'));
		return payment;
	}

	/**
	 * What the gateway's own refund list says about one of our refunds. "Unknown" whenever the gateway could not really
	 * be asked (none set up, no answer, an answer that cannot be read): an empty hand is never read as "no refund".
	 */
	private async lookup(payment: OrderPayment, reference: string): Promise<RefundLookup> {
		const port = payment.gateway ? gatewayNamed(this.gateways, payment.gateway.id) : null;
		if (!port || !payment.gateway?.reference) return 'unknown';
		try {
			return refundLookup(await port.fetchRefunds(payment.gateway.reference), reference);
		} catch {
			return 'unknown';
		}
	}

	/**
	 * B10-PROMO (owner, 22 Dec 2026: "Give it back to the card as promotional balance, usable until the promotion's own
	 * date; no money entry"): `sharePaise` of the order's promotional money back to its cards (or ended) for pieces
	 * cancelled or left out, inside the caller's transaction, which saves what this returns on the order with its own
	 * change (RR-08: no longer a later step of its own that could be lost). Copied values: the draws' `refundedINR` and
	 * `promoBacks` on the order follow the lots made in that same transaction; the entries' keys stop a retry.
	 * Nothing is posted: promotional money was a discount on the goods, never money in the books.
	 */
	private async promoBack(
		order: Order,
		sharePaise: number,
		input: Omit<Parameters<GiftCardsService['givePromoBack']>[2], 'by' | 'round'>,
		actor: Actor,
		now: Date,
		context: TransactionContext,
	): Promise<Pick<Order, 'giftCardDiscounts' | 'promoBacks'> | undefined> {
		if (sharePaise <= 0 || !this.giftCards) return undefined;
		const given = await this.giftCards.givePromoBack(order, sharePaise, { ...input, by: actor.id }, context, now);
		return { giftCardDiscounts: given.draws, promoBacks: [...(order.promoBacks ?? []), ...given.backs] };
	}

	/**
	 * Before anything moves: each payment's own destination must work. A gateway refund only for money that came by a
	 * gateway with its reference, a card machine refund only for a card payment, UPI back only for UPI money; money paid
	 * back by hand from the right kind of ledger, and from a cash box of the person's own locations; the wallet only with a
	 * customer account.
	 */
	private async refuseFor(
		paid: readonly OrderPayment[],
		refund: Asked,
		order: Order,
		actorId: string | null,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<void> {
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
		for (const { how } of own) if (byHand(how)) await this.refuseLedger(how.how, how.ledgerId, actorId, principal);
	}

	/**
	 * OD11 Q2: pieces still waiting for a parcel are cancelled through the order's own step (the balance worked out
	 * again); what was paid ahead for pieces on no invoice comes back now with refund vouchers, payment by payment.
	 *
	 * OS-03 (audit verdict, 23 Dec 2026): a piece its stock-out note's tax invoice already sold gets a "not sent" credit
	 * note, issued in the cancel's own transaction: the piece goes back into stock at the place it was sold from, at the
	 * cost the invoice recorded (Dr Stock in hand, Cr Cost of goods sold), and its money goes back from the note
	 * (Refund now). A piece an older invoice billed before its parcel was sold (an order from before stock-out notes) is
	 * still kept for the order: the cancel lets go of it and it gets a price-adjustment draft, as before.
	 */
	async cancelWaitingPieces(
		orderId: string,
		write: WaitingPiecesCancelWrite,
		actor: Actor,
		now = new Date(),
		principal?: AuthenticatedPrincipal,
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
		const paid = this.open(await this.adminOrders.moneyOf(before)).map(({ payment }) => payment);
		await this.refuseFor(paid, asked, before, actor.id, principal);
		// Money to give back needs a location to keep its voucher at: refused before any piece is cancelled.
		if (paid.length) await this.locationOf(before);
		// OS-03: pieces the invoice sold out of stock (nothing is kept for the order any more), by invoice.
		const soldPieces = write.pieces.flatMap((piece) => {
			const line = before.lines.find((row) => row.lineId === piece.lineId);
			const invoiceId = invoiceOf.get(piece.lineId);
			return line && invoiceId && !line.held
				? [{ invoiceId, lineId: piece.lineId, quantity: piece.quantity }]
				: [];
		});
		// Pieces on an older invoice and still kept for the order are credited at what the buyer paid for each (after the
		// line's coupon share), with one note per invoice (review A2, A4). NA-30: each line says how many pieces it cancels.
		const credit = write.pieces.flatMap((piece) => {
			const line = before.lines.find((row) => row.lineId === piece.lineId);
			const invoiceId = invoiceOf.get(piece.lineId);
			return line && invoiceId && line.held
				? [
						{
							invoiceId,
							lineId: piece.lineId,
							lowerByINR: round2(paidPerPiece(line) * piece.quantity),
							piecesCancelled: piece.quantity,
						},
					]
				: [];
		});
		const notes: { id: string; number: string | null; pieces: WaitingPiecesCancelWrite['pieces'] }[] = [];
		let made: RefundVoucher[] = [];
		// One transaction: the pieces leave the lines, their credit notes are drafted, the vouchers are saved "to send"
		// with the payments' caps, and the order's money is worked out. A second press on the same revision changes nothing.
		await this.adminOrders.cancelWaiting(orderId, write, actor, now, async (context, shrunk) => {
			notes.length = 0;
			// OS-03: issued at once, so the pieces are back in stock and out of Cost of goods sold with the cancel.
			for (const invoiceId of new Set(soldPieces.map((row) => row.invoiceId)))
				if (this.creditNotes) {
					const pieces = soldPieces
						.filter((row) => row.invoiceId === invoiceId)
						.map(({ lineId, quantity }) => ({ lineId, quantity }));
					const note = await this.creditNotes.notSent(
						orderId,
						{
							invoiceId,
							pieces,
							// A parcel has left: the delivery was supplied.
							delivery: false,
							refundTo: creditTo(before),
						},
						actor.id,
						now,
					);
					const { number } = await this.creditNotes.issue(note.id, note.version, actor.id, now);
					notes.push({ id: note.id, number, pieces });
				}
			for (const invoiceId of new Set(credit.map((row) => row.invoiceId)))
				if (this.creditNotes) {
					const lines = credit
						.filter((row) => row.invoiceId === invoiceId)
						.map(({ lineId, lowerByINR, piecesCancelled }) => ({ lineId, lowerByINR, piecesCancelled }));
					const { id, number } = await this.creditNotes.priceAdjustment(
						orderId,
						{ lines, reason: PIECES_CANCELLED_REASON, refundTo: 'original_payment' },
						actor.id,
						now,
					);
					const pieces = lines.map(({ lineId, piecesCancelled }) => ({ lineId, quantity: piecesCancelled }));
					notes.push({ id, number, pieces });
				}
			// RR-05: what goes back now is what the order owes back with no document yet, by the rule: the pieces of this
			// press that were not invoiced. Earlier presses' money is on its vouchers or notes, whatever became of them.
			const worked = await this.adminOrders.moneyOf(shrunk);
			made = await this.saveIntents(
				shrunk,
				this.shares(worked, toPaise(worked.money.toRefundINR)).map(({ payment, amount }) => ({
					payment,
					how: this.howFor(payment, asked),
					amount,
					eventKey: refundEvent.pieces(orderId, write.revision),
					reason: 'line_cancelled' as const,
					buyerAsked: write.cancel.reason === 'customerAsked',
				})),
				actor,
				now,
				context,
			);
			// B10-PROMO: the promotional share of every piece goes back to its cards now, measured on the lines as they
			// were before the cancel. Pieces on a tax invoice get theirs named for their credit note, so undoing that note
			// takes back exactly it; the note's own refund gives none.
			const onNotes = new Set(notes.flatMap((note) => note.pieces.map((piece) => piece.lineId)));
			const shares = [
				{
					pieces: write.pieces.filter((piece) => !onNotes.has(piece.lineId)),
					input: { key: `order:${orderId}:promo:pieces~${write.revision}` },
				},
				...notes.map(({ id, number, pieces }) => ({
					pieces,
					input: {
						key: `creditNote:${id}:promo~0`,
						document: { type: 'creditNote' as const, id, number },
					},
				})),
			];
			let promo: Pick<Order, 'giftCardDiscounts' | 'promoBacks'> = {};
			let carryingPaise = promoCarryingPaise(before);
			for (const { pieces, input } of shares) {
				const order = { ...before, ...promo };
				const { valuePaise } = promoMeasure(before.lines, pieces);
				const leftPaise = promoLeftPaise(order.giftCardDiscounts);
				const sharePaise = promoShareOf({ leftPaise, carryingPaise, valuePaise });
				const given = { ...input, reason: 'pieces_cancelled' as const, valuePaise };
				promo = (await this.promoBack(order, sharePaise, given, actor, now, context)) ?? promo;
				carryingPaise -= valuePaise;
			}
			return promo;
		});
		const vouchers = await this.sendAll(made, actor.id, now);
		// SC6: a link still open for more than is now due (a dropped extra charge) stops; best effort, after the money.
		await this.requests?.cancelBeyondDue(orderId, actor, now).catch(() => null);
		return { vouchers, creditNoteId: notes[0]?.id ?? null, creditNoteIds: notes.map((note) => note.id) };
	}

	/**
	 * Order to Invoice brief (picture 3's Held card): money held for pieces a stock-out note left out goes back the way
	 * the buyer chose, shared across the order's payments in the proportion it was paid, each part back where it came
	 * from (PayPal and wallet money to the wallet). The shop's fault, so a PayPal share is never kept.
	 *
	 * OS-07, OS-08, NA-31: the held record is claimed, the vouchers are saved "to send" and the payments' caps are taken
	 * in one transaction, over the order's revision, so it cannot race "use on a new order" or a second press; what is
	 * held is the rule's own figure there. The vouchers are then sent one by one; one that fails is resumed from its row.
	 */
	async giveBackLeft(
		orderId: string,
		write: MoneyLeftRefundWrite,
		actor: Actor,
		now = new Date(),
		principal?: AuthenticatedPrincipal,
	): Promise<RefundVoucherView[]> {
		const order = await this.order(orderId);
		const left = order.moneyLeft;
		if (!left || left.settledAt) throw new BadRequestException(accountsRefusal('money_left_none'));
		if (write.revision !== order.revision) throw new ConflictException(accountsRefusal('order_changed'));
		const asked = refundingOf(write.refund, actor, now);
		await this.refuseFor(
			this.open(await this.adminOrders.moneyOf(order)).map(({ payment }) => payment),
			asked,
			order,
			actor.id,
			principal,
		);
		await this.locationOf(order);
		let made: RefundVoucher[] = [];
		await this.adminOrders.giveHeldBack(
			orderId,
			{ revision: write.revision, how: write.refund.how },
			actor,
			now,
			async (context, fresh, heldINR) => {
				const worked = await this.adminOrders.moneyOf(fresh);
				const shares = this.shares(worked, toPaise(heldINR));
				// Held money is never more than the order's payments still hold; if they cannot give it all back, stop.
				if (shares.reduce((sum, share) => sum + toPaise(share.amount.inr), 0) !== toPaise(heldINR))
					throw new ConflictException(accountsRefusal('refund_more_than_payment'));
				made = await this.saveIntents(
					fresh,
					shares.map(({ payment, amount }) => ({
						payment,
						how: this.howFor(payment, asked),
						amount,
						eventKey: refundEvent.held(orderId, left.since),
						reason: 'pieces_left_out' as const,
						buyerAsked: false,
					})),
					actor,
					now,
					context,
				);
				// OS-18 (audit verdict, 23 Dec 2026): the promotional share of pieces left out goes back to its cards when
				// the stock-out note is decided, whatever happens to the held money. An order whose note was decided before
				// that (no give-back on record for left-out pieces) still gets it here, once.
				if ((fresh.promoBacks ?? []).some((back) => back.reason === 'pieces_left_out' && !back.undoneAt))
					return undefined;
				const { valuePaise } = promoMeasure(fresh.lines, leftOutPieces(fresh.lines));
				return this.promoBack(
					fresh,
					promoShareOf({
						leftPaise: promoLeftPaise(fresh.giftCardDiscounts),
						carryingPaise: promoCarryingPaise(fresh),
						valuePaise,
					}),
					{ key: `order:${orderId}:promo:left`, reason: 'pieces_left_out', valuePaise },
					actor,
					now,
					context,
				);
			},
		);
		return this.sendAll(made, actor.id, now);
	}

	/**
	 * Wallet brief W24: before a cancel is set off, what the business account owes on unpaid tax invoices, and how
	 * anything over it goes back. Refused without the service, for PayPal money while its switch is off, when nothing is
	 * owed, and when more was paid than is owed and no `rest` is given.
	 */
	private async setOffPlan(
		orderId: string,
		paid: readonly { payment: OrderPayment; leftPaise: number }[],
		rest: Asked | null,
	): Promise<{ owedINR: number; setOffINR: number; rest: Asked | null; restPaid: OrderPayment[] }> {
		if (!this.setOff) throw new ConflictException(accountsRefusal('set_off_unavailable'));
		const view = await this.setOff.view(orderId);
		if (view.blocked) throw new ConflictException(accountsRefusal('set_off_paypal_off'));
		if (!view.rows.length) throw new ConflictException(accountsRefusal('set_off_nothing_owed'));
		const leftPaise = paid.reduce((sum, row) => sum + row.leftPaise, 0);
		const owedPaise = toPaise(view.owedINR);
		if (owedPaise < leftPaise && !rest) throw new BadRequestException(accountsRefusal('set_off_rest_needed'));
		// The payments the rest gives back: what each has left once the set-off has taken its part, payment by payment.
		let owed = owedPaise;
		const restPaid = paid
			.filter((row) => {
				const taken = Math.min(row.leftPaise, owed);
				owed -= taken;
				return row.leftPaise > taken;
			})
			.map(({ payment }) => payment);
		return { owedINR: view.owedINR, setOffINR: Math.min(owedPaise, leftPaise) / 100, rest, restPaid };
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
	 * Gift cards decision 3 (a): a bought card's money back to its buyer, within 7 days while nobody has added it. The
	 * card's amount goes back from the order's payments, through the gateway that took it (PayPal money to the wallet),
	 * each with its RF voucher; checked first, so nothing moves when a payment can't take it back that way.
	 */
	async giftCardRefundPlan(
		orderId: string,
		amountINR: number,
	): Promise<{ order: Order; parts: [OrderPayment, number][] }> {
		const order = await this.order(orderId);
		return { order, parts: this.giftCardParts(await this.adminOrders.moneyOf(order), amountINR) };
	}

	/** The card's amount over the order's payments, gateway payments first, each up to what is left on it. */
	private giftCardParts(
		worked: { money: OrderMoney; payments: readonly OrderPayment[] },
		amountINR: number,
	): [OrderPayment, number][] {
		let left = toPaise(amountINR);
		const parts: [OrderPayment, number][] = [];
		const open = this.open(worked).sort(
			(a, b) => Number(b.payment.method === 'gateway') - Number(a.payment.method === 'gateway'),
		);
		for (const { payment, leftPaise } of open) {
			if (left <= 0) break;
			const take = Math.min(left, leftPaise);
			const how = this.howFor(payment, { how: 'gateway' });
			if (how.how === 'gateway' && refundWayRefusal(payment, 'gateway'))
				throw new ConflictException(accountsRefusal('gift_card_refund_needs_gateway'));
			parts.push([payment, take / 100]);
			left -= take;
		}
		if (left > 0) throw new ConflictException(accountsRefusal('gift_card_refund_more_than_paid'));
		return parts;
	}

	/**
	 * The intent of a gift card given back to its buyer, in the caller's transaction (which undoes the card's sale and
	 * works the order's money out again): one voucher "to send" per payment, under the card's own event key, so the same
	 * card can never be given back twice. `sendGiftCardRefund` then sends them.
	 */
	async giftCardIntents(
		order: Order,
		cardId: string,
		amountINR: number,
		actor: Actor,
		now: Date,
		context: TransactionContext,
	): Promise<RefundVoucher[]> {
		const worked = await this.adminOrders.moneyOf(order);
		return this.saveIntents(
			order,
			this.giftCardParts(worked, amountINR).map(([payment, partINR]) => ({
				payment,
				how: this.howFor(payment, { how: 'gateway' }),
				amount: this.part(payment, worked, toPaise(partINR)),
				eventKey: refundEvent.giftCard(cardId),
				reason: 'gift_card_refunded' as const,
				buyerAsked: true,
			})),
			actor,
			now,
			context,
		);
	}

	/** Sends the vouchers a gift card's give-back saved, one by one; one that fails waits on its own row. */
	sendGiftCardRefund(made: readonly RefundVoucher[], actor: Actor, now = new Date()): Promise<RefundVoucherView[]> {
		return this.sendAll(made, actor.id, now);
	}

	/**
	 * The shop's own refunds (OD1): money paid for pieces that sold out first, or paid after the order was cancelled.
	 * The shop has asked the gateway already, with its own reference; this gives that refund its RF voucher, under that
	 * reference as its event key, so the same refund reported twice (a webhook again, a second check of the attempt)
	 * keeps the one voucher it has. The voucher takes its part of the payment's cap; with no location to keep it at, or
	 * nothing left on the payment, none is made. Its status is the gateway's answer as the shop got it.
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
		const eventKey = refundEvent.automatic(refund.reference);
		const run = async (context: TransactionContext): Promise<RefundVoucher | null> => {
			const kept = await this.vouchers.findByEvent(payment.id, eventKey);
			if (kept) return kept;
			// What is left on the payment goes back: a payment part-refunded earlier (pieces cancelled) gives the rest.
			const own = (await this.vouchers.listForOrder(order.id)).filter((v) => v.paymentId === payment.id);
			const left = refundLeft(payment, own);
			if (left.inrPaise <= 0) return own.at(-1) ?? null;
			const locationId = order.shipsFromLocationId ?? defaultStockLocation(await this.locations.list());
			if (!locationId) return null;
			if (!(await this.payments.claimRefund(payment.id, left.inrPaise, context))) return own.at(-1) ?? null;
			// Sold out first, or paid after the shop cancelled it: our side, so PayPal money goes to the wallet in full,
			// its mark-up too (owner, 30 Nov; CA A2.10).
			const how: Refunding = refundsToGiftCard(payment)
				? { how: 'gift_card' }
				: refundsToWallet(payment)
					? { how: 'wallet', buyerAsked: null }
					: { how: 'gateway' };
			const id = `rf_${randomUUID()}`;
			const at = now.toISOString();
			const status: RefundVoucherStatus =
				refund.outcome === 'accepted' || refund.outcome === 'duplicate'
					? 'refunded'
					: refund.outcome === 'refused'
						? 'failed'
						: 'waiting_for_gateway';
			// N4: counted by the GST registration of the receipt voucher it refunds, else of the order's place.
			const gstRegistrationId = await this.numbers.refundRegistration(
				{ number: payment.receiptNumber, paymentId: payment.id },
				locationId,
			);
			const voucher = RefundVoucher.parse({
				id,
				number: await this.numbers.issue(
					'refundVoucher',
					{ date: now, gstRegistrationId, holder: { kind: 'refundVoucher', id }, by: null },
					context,
				),
				// Copied value: the registration is kept as issued on purpose.
				gstRegistrationId,
				date: istDay(now),
				orderId: order.id,
				orderNumber: order.orderNumber,
				paymentId: payment.id,
				eventKey,
				receiptNumber: payment.receiptNumber,
				receiptDate: payment.receivedOn,
				payee: order.buyer?.name ?? order.orderNumber,
				amountINR: left.inrPaise / 100,
				markupINR: markupBack(order, payment, how, left.inrPaise / 100),
				currency: payment.currency,
				amount: left.minor / 100,
				how: how.how,
				reference: refund.reference,
				reason: refund.reason,
				status,
				locationId,
				createdAt: at,
				createdBy: null,
				updatedAt: at,
				...(how.how === 'gateway' ? { askedAt: at } : {}),
			});
			const done = status === 'refunded' ? await this.settle(voucher, null, context, now, order) : voucher;
			await this.vouchers.insert(done, context);
			await this.adminOrders.moneyMoved(order.id, context, now);
			await this.log.append(null, 'refundVoucher.issue', 'refundVoucher', id, [], {
				number: done.number,
				order: order.orderNumber,
				reason: refund.reason,
			});
			await this.log.append(null, 'refundVoucher.outcome', 'refundVoucher', id, [], {
				status: done.status,
				how: done.how,
				number: done.number,
			});
			return done;
		};
		return within ? run(within) : this.tx.withTransaction(run);
	}

	/**
	 * The money of a refunded (or set-off) voucher moves, in the caller's transaction: to the wallet, back to the gift
	 * cards as new lots, or onto what the business owes; the payment's refunded total rises by one update (never from a
	 * copy read earlier) and it reads Refunded once nothing is left; the voucher posts (Customer advance against where
	 * the money went) under its own key, so it can post once only.
	 */
	private async settle(
		voucher: RefundVoucher,
		actorId: string | null,
		context: TransactionContext,
		now: Date,
		known?: Order,
	): Promise<RefundVoucher> {
		const order = known ?? (await this.order(voucher.orderId));
		if (voucher.how === 'wallet') await this.toWallet(voucher, order, actorId, context);
		// W24: the money set off settles the business account's unpaid invoices in the same step.
		if (voucher.how === 'set_off')
			await (this.setOff as Pick<SetOffService, 'apply'>).apply(
				order.id,
				voucher.amountINR,
				order.orderNumber,
				{ id: actorId, name: null },
				context,
				now,
			);
		// A gift card payment: back to the cards it was drawn from, as new lots (dated, once per amount).
		let giftCardLots: RefundVoucher['giftCardLots'];
		if (voucher.how === 'gift_card') {
			const back = await (this.giftCards as Pick<GiftCardsService, 'refundToCards'>).refundToCards(
				await this.payment(voucher.paymentId),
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
			// Its draws record what came back; the refunded total itself is raised below, from the stored figure.
			await this.payments.save(back.payment, context);
			giftCardLots = back.lots;
		}
		// A part refund records what has gone back on the payment, so a later cancel gives back only the rest (review A1,
		// 30 Nov); a cancelled PayPal order's kept charge is settled with it.
		await this.payments.settleRefund(
			voucher.paymentId,
			toPaise(voucher.amountINR) + toPaise(voucher.chargeINR),
			context,
		);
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
									: voucher.how === 'card_machine'
										? // A card machine with no clearing of its own: the shared UPI and card clearing.
											{ role: 'upi_card_clearing' }
										: await this.gatewayMoney(voucher.paymentId, actorId),
					voucher.chargeINR,
					voucher.markupINR > 0
						? { ledger: { id: await this.markupLedger(actorId) }, amountINR: voucher.markupINR }
						: null,
				).map((line) => ({ ...line, locationId: voucher.locationId })),
				source: { type: 'refundVoucher', id: voucher.id, number: voucher.number },
				idempotencyKey: `refundVoucher:${voucher.id}`,
				// No person is waiting on this posting: when its month is shut it moves to the first open day by itself.
				late: 'automatic',
			},
			context,
			actorId,
		);
		return { ...voucher, voucherId: posted.id, ...(giftCardLots ? { giftCardLots } : {}) };
	}

	/** Where the gateway that took a payment keeps the shop's money: its refund comes out of there (audit A-10). */
	private async gatewayMoney(paymentId: string, by: string | null): Promise<LedgerRef> {
		const { gateway } = await this.payment(paymentId);
		return (await this.books?.gatewayMoney(gateway?.id, by)) ?? { role: 'gateway_clearing' };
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
		const amountINR = round2(voucher.amountINR + voucher.markupINR);
		await this.wallet.move(
			{
				customerId,
				kind: 'refund',
				amountINR,
				from: [{ paymentId: voucher.paymentId, amountINR }],
				order: { id: voucher.orderId, number: voucher.orderNumber },
				document: { type: 'refundVoucher', id: voucher.id, number: voucher.number },
				note: voucher.markupINR ? `PayPal mark-up refunded: ₹${voucher.markupINR}` : '',
				by: actorId,
			},
			new Date(voucher.createdAt),
			context,
		);
	}

	/** Why nothing can be done to a voucher from its page, in the server's own words. */
	private nothingToDo(voucher: RefundVoucher): ConflictException {
		if (voucher.status === 'refunded' || voucher.status === 'kept')
			return new ConflictException(accountsRefusal('refund_voucher_already_refunded'));
		// Gift card and wallet money goes back to its balance, set-off stays on the account: never through a gateway or
		// by hand (owner's note on B10-RF3; RR-04).
		if (voucher.how === 'set_off') return new ConflictException(accountsRefusal('refund_voucher_set_off'));
		if (voucher.how === 'gift_card' || voucher.how === 'wallet')
			return new ConflictException(accountsRefusal('refund_voucher_to_balance'));
		return new ConflictException(accountsRefusal('refund_voucher_not_by_gateway'));
	}

	/**
	 * The voucher's own resume button ("Send it" / "Ask the gateway again"). A voucher still to send is sent. A refusal
	 * is tried again with the same reference. A voucher waiting for the gateway's answer first has the gateway's own
	 * refund list read: a refund the gateway made is recorded, one it did not make is recorded as refused, one it is
	 * still deciding keeps waiting; only when the gateway holds none (or cannot say) is the refund asked for again, with
	 * the same reference. It never makes a second voucher. One still to send out of a cash box is sent only by somebody of
	 * the box's own location (R4-18), whoever asked for it: the cash leaves now.
	 */
	async retry(
		id: string,
		actorId: string | null,
		now = new Date(),
		principal?: AuthenticatedPrincipal,
	): Promise<RefundVoucherView> {
		const voucher = await this.get(id);
		const actions = refundVoucherActions(voucher);
		const done = async (): Promise<RefundVoucher> => {
			if (actions.includes('send')) {
				if (voucher.ledgerId)
					await refuseOthersCashBox(
						this.cash,
						await this.ledger.chart(),
						voucher.ledgerId,
						actorId,
						principal,
					);
				return this.send(voucher, actorId, now);
			}
			if (!actions.includes('ask_gateway')) throw this.nothingToDo(voucher);
			if (voucher.status === 'failed') return this.send(voucher, actorId, now);
			const read = statusAfterLookup(await this.lookup(await this.payment(voucher.paymentId), voucher.reference));
			if (read === 'refunded' || read === 'failed')
				return this.answer(
					voucher,
					{ status: read, askedAt: now.toISOString() },
					actorId,
					now,
					'refundVoucher.retry',
				);
			return this.send(voucher, actorId, now);
		};
		const next = await done();
		return { ...next, actions: refundVoucherActions(next) };
	}

	/**
	 * Paid by bank transfer instead (from a cash or bank ledger, with its UTR). Allowed only once the gateway has answered
	 * that it made no refund, or, for a voucher still to send or waiting, when the gateway's own refund list is read now
	 * and holds no such refund (owner's rule: bank transfer never on an unanswered gateway refund; RR-03). Never for a
	 * set-off voucher (RR-04), or wallet or gift card money. The voucher keeps the reference the gateway was asked with.
	 */
	async byHand(
		id: string,
		write: RefundByHand,
		actorId: string | null,
		now = new Date(),
		principal?: AuthenticatedPrincipal,
	): Promise<RefundVoucherView> {
		const voucher = await this.get(id);
		const unanswered =
			voucher.how === 'gateway' && (voucher.status === 'to_send' || voucher.status === 'waiting_for_gateway');
		const found = unanswered ? await this.lookup(await this.payment(voucher.paymentId), voucher.reference) : null;
		const refusal = payByBankRefusal(voucher, found);
		if (refusal) throw new ConflictException(accountsRefusal(refusal));
		await this.refuseLedger('bank_transfer', write.ledgerId, actorId, principal);
		const next = await this.answer(
			voucher,
			{
				how: 'bank_transfer',
				reference: write.reference,
				ledgerId: write.ledgerId,
				status: 'refunded',
				...(voucher.how === 'gateway' ? { gatewayReference: voucher.reference } : {}),
			},
			actorId,
			now,
			'refundVoucher.by_hand',
		);
		return { ...next, actions: refundVoucherActions(next) };
	}

	/**
	 * Whether sending this refund takes cash out of a box. Only a person at the box knows that the cash was handed over
	 * (R4-18), so a refund whose server stopped waits for "Send it now" then, and no timed round sends it.
	 */
	async leavesCashBox(voucher: Pick<RefundVoucher, 'ledgerId'>): Promise<boolean> {
		return !!voucher.ledgerId && isCashBox(await this.ledger.chart(), voucher.ledgerId);
	}

	/** Q11: every print is in the voucher's log. */
	async printed(id: string, actorId: string | null): Promise<void> {
		await this.log.append(actorId, 'refundVoucher.print', 'refundVoucher', id, [], { format: 'pdf' });
	}
}
