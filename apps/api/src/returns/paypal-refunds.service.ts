import { randomUUID } from 'node:crypto';

import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
	type CreditNoteRefund,
	type MoneyLanding,
	type Order,
	type OrderPayment,
	PaypalRefund,
	type PaypalRefundWrite,
} from '@saha-textile/contracts';
import {
	type AdminOrderRepository,
	type CreditNoteRepository,
	CUSTOMER_WALLET_LEDGER_NAME,
	defaultStockLocation,
	firstMomentOf,
	gaveBackINR,
	ledgerClass,
	type LocationRepository,
	type MoneyLandingRepository,
	noteGaveBack,
	type OrderPaymentRepository,
	paypalRefundDifference,
	paypalRefundPosting,
	paypalRefundRate,
	type PaypalRefundRepository,
	receiptLanding,
	refundLeft,
	type RefundVoucherRepository,
	type TransactionContext,
	type TransactionManagerPort,
	walletOwner,
} from '@saha-textile/core-domain';

import {
	ADMIN_ORDER_REPOSITORY,
	CREDIT_NOTE_REPOSITORY,
	LOCATION_REPOSITORY,
	MONEY_LANDING_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	PAYPAL_REFUND_REPOSITORY,
	REFUND_VOUCHER_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { DateRulesService } from '../date-rules/date-rules.service';
import { afterPaymentFacts, paypalPaymentOf } from '../date-rules/records-money';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { BooksPostingService } from '../ledger/books-posting';
import { EditLogService } from '../ledger/edit-log';
import { LedgerService } from '../ledger/ledger.service';
import { WalletService } from '../wallet/wallet.service';
import { refuseWhileRefundIsSent, ReturnsService } from './returns.service';

const refuse = (code: string) => new ConflictException(accountsRefusal(code));
/** What the record settles: the rupees owed, the side of the books they sit on, and what changes once settled. */
interface Owed {
	owedINR: number;
	number: string | null;
	locationId: string;
	/** The customer's wallet gives the money up (it went there first, and is now paid in PayPal instead). */
	fromWallet: boolean;
	owedFrom: { role: string } | { id: string } | 'wallet';
	settle: (record: PaypalRefund, by: string | null, context: TransactionContext) => Promise<void>;
}

/**
 * "Refunded in PayPal" (wallet brief W11, approved 29 Nov 2026; CA A2.5 (a); Q3 accounts.post; Q4 refund, dispute or
 * chargeback). Staff record a refund they made inside PayPal; nothing is sent to PayPal or the customer. The record
 * settles one document once: an issued credit note still due (the customer's debt), or one already paid to the wallet;
 * a refund voucher that went to the wallet; or a cancelled order's PayPal payment still held (their advance). Money that
 * went to the wallet first comes out of it again, so the customer is never refunded twice.
 */
@Injectable()
export class PaypalRefundsService {
	constructor(
		@Inject(PAYPAL_REFUND_REPOSITORY) private readonly records: PaypalRefundRepository,
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly orders: Pick<AdminOrderRepository, 'findById'>,
		@Inject(ORDER_PAYMENT_REPOSITORY)
		private readonly payments: Pick<OrderPaymentRepository, 'listByOrder' | 'claimRefund' | 'settleRefund'>,
		@Inject(CREDIT_NOTE_REPOSITORY) private readonly notes: Pick<CreditNoteRepository, 'get'>,
		@Inject(REFUND_VOUCHER_REPOSITORY)
		private readonly vouchers: Pick<RefundVoucherRepository, 'get' | 'listForOrder'>,
		@Inject(MONEY_LANDING_REPOSITORY) private readonly landing: Pick<MoneyLandingRepository, 'get'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		private readonly ledger: LedgerService,
		private readonly wallet: WalletService,
		private readonly log: EditLogService,
		private readonly creditNotes: ReturnsService,
		/** Brief 26 revision 8: PayPal's own clearing once it has a bank (the accounts side's helper). */
		@Inject(BooksPostingService) private readonly books: Pick<BooksPostingService, 'gatewayClearing'>,
		/** The date rules (Part 9): which days money may be given. The app always wires them: a missing provider stops the start. */
		@Inject(DateRulesService)
		private readonly dates: Pick<DateRulesService, 'check'> | null = null,
	) {}

	listForOrder(orderId: string): Promise<PaypalRefund[]> {
		return this.records.listForOrder(orderId);
	}

	async record(
		orderId: string,
		write: PaypalRefundWrite,
		actorId: string | null,
		now = new Date(),
	): Promise<PaypalRefund> {
		const order = await this.orders.findById(orderId);
		if (!order) throw new NotFoundException(accountsRefusal('order_not_found'));
		const payment = paypalPaymentOf(await this.payments.listByOrder(orderId));
		if (!payment) throw refuse('paypal_refund_no_paypal_payment');
		const owed = await this.owed(order, payment, write.against);
		// Whoever records it posts by hand already, so nobody's rights change its day.
		const stamp = await this.dates?.check('paypalRefund.date', write.date, {
			person: null,
			record: afterPaymentFacts(payment),
			now,
		});
		const owner = owed.fromWallet ? walletOwner(order.buyer) : null;
		if (owed.fromWallet && !owner) throw refuse('refund_wallet_needs_customer');
		const takenFrom = await this.takenFrom(write, actorId);
		const owedFrom =
			owed.owedFrom === 'wallet'
				? {
						id: await this.ledger.ensureRoleLedger(
							'customer_wallet',
							CUSTOMER_WALLET_LEDGER_NAME,
							'current_liabilities',
							actorId,
						),
					}
				: owed.owedFrom;
		const id = `ppr_${randomUUID()}`;
		const at = now.toISOString();
		return this.tx.withTransaction(async (context) => {
			const voucher = await this.ledger.post(
				{
					date: write.date,
					narration: `Refunded in PayPal ${write.transactionId} · ${order.orderNumber} · ${write.reason}`,
					lines: paypalRefundPosting({
						owedINR: owed.owedINR,
						owedFrom,
						rupeesDebitedINR: write.rupeesDebitedINR,
						takenFrom,
						feeINR: write.feeINR,
						feeGstINR: write.feeGstINR,
					}).map((line) => ({ ...line, locationId: owed.locationId })),
					source: { type: 'paypalRefund', id, number: write.transactionId },
					idempotencyKey: `paypalRefund:${write.against.type}:${write.against.id}`,
					stamp,
					about: { party: order.buyer?.name, reason: write.reason },
					// No person is waiting on this posting: when its month is shut it moves to the first open day by itself.
					late: 'automatic',
				},
				context,
				actorId,
			);
			const record = PaypalRefund.parse({
				...write,
				id,
				orderId,
				orderNumber: order.orderNumber,
				paymentId: payment.id,
				currency: payment.currency,
				rate: paypalRefundRate(write.amount, write.rupeesDebitedINR),
				against: { ...write.against, number: owed.number },
				owedINR: owed.owedINR,
				differenceINR: paypalRefundDifference(write.rupeesDebitedINR, owed.owedINR),
				locationId: owed.locationId,
				voucherId: voucher.id,
				createdAt: at,
				createdBy: actorId,
			});
			await this.records.insert(record, context).catch((error: unknown) => {
				throw (error as Error).message === 'duplicate_paypal_refund' ? refuse('paypal_refund_recorded') : error;
			});
			if (owner)
				await this.wallet
					.move(
						{
							customerId: owner,
							kind: 'paid_in_paypal',
							amountINR: owed.owedINR,
							order: { id: orderId, number: order.orderNumber },
							document: { type: 'paypalRefund', id, number: write.transactionId },
							from: [{ paymentId: payment.id, amountINR: owed.owedINR }],
							note: write.reason,
							by: actorId,
						},
						now,
						context,
					)
					.catch((error: unknown) => {
						throw (error as Error).message === 'wallet_balance_short'
							? refuse('paypal_refund_wallet_spent')
							: error;
					});
			await owed.settle(record, actorId, context);
			await this.log.append(
				actorId,
				'paypalRefund.record',
				'order',
				orderId,
				[],
				{
					kind: record.kind,
					transactionId: record.transactionId,
					against: `${record.against.type}:${record.against.id}`,
					number: record.against.number,
					owedINR: record.owedINR,
					rupeesDebitedINR: record.rupeesDebitedINR,
				},
				context,
			);
			return record;
		});
	}

	/**
	 * Where PayPal took the money: PayPal's own clearing once it has a bank (brief 26 revision 8), else where Where money
	 * lands puts gateway money; or the bank ledger it debited.
	 */
	private async takenFrom(
		write: PaypalRefundWrite,
		actorId: string | null,
	): Promise<{ role: string } | { id: string }> {
		if (write.takenFrom === 'paypal_balance') {
			const own = await this.books.gatewayClearing('paypal', actorId);
			if (own) return own;
			const landing: MoneyLanding = await this.landing.get();
			return receiptLanding('gateway', landing) as { role: string } | { id: string };
		}
		const chart = await this.ledger.chart();
		const bank = chart.ledgers.find((l) => l.id === write.bankLedgerId);
		if (!bank || ledgerClass(bank, chart.groups) !== 'bank')
			throw new BadRequestException(accountsRefusal('paypal_refund_needs_bank'));
		return { id: bank.id };
	}

	private async owed(order: Order, payment: OrderPayment, against: PaypalRefundWrite['against']): Promise<Owed> {
		if (against.type === 'creditNote') {
			const note = await this.notes.get(against.id);
			if (!note || note.orderId !== order.id || note.status !== 'issued' || note.debitNoteId)
				throw refuse('paypal_refund_not_open');
			refuseWhileRefundIsSent(note);
			if (note.refund?.paidInPaypal) throw refuse('paypal_refund_recorded');
			const due = note.refund?.status === 'due';
			const wallet = note.refund?.method === 'wallet' ? note.refund : null;
			if (!due && !wallet) throw refuse('paypal_refund_not_open');
			// What this note's refund may give back now, or what it really gave to the wallet: a note first lowers what the
			// order owes, so either can be less than its total. A refund saved before that was kept names its amount.
			const back = noteGaveBack(wallet);
			const owedINR = due
				? await this.creditNotes.refundableINR(note)
				: back
					? gaveBackINR(back, ['wallet'])
					: (wallet?.amount ?? note.totalINR);
			if (owedINR <= 0) throw refuse('credit_note_refund_nothing_received');
			return {
				owedINR,
				number: note.number,
				locationId: note.locationId,
				fromWallet: !due,
				owedFrom: due ? { role: 'debtors_control' } : 'wallet',
				settle: async (record, by, context) => {
					if (!due) {
						await this.creditNotes.walletPaidInPaypal(
							note,
							{
								recordId: record.id,
								transactionId: record.transactionId,
								voucherId: record.voucherId,
								amountINR: record.owedINR,
								on: record.date,
							},
							context,
						);
						return;
					}
					const refund: CreditNoteRefund = {
						status: 'paid',
						// PayPal's own day, as the books have it: money that comes back later is never before it.
						paidAt: firstMomentOf(record.date),
						paidBy: by,
						method: 'paypal',
						reference: record.transactionId,
						voucherId: record.voucherId,
						paymentId: payment.id,
						currency: record.currency,
						amount: record.amount,
						wallet: null,
						buyerAsked: null,
					};
					await this.creditNotes.paidElsewhere(
						note,
						refund,
						{ way: 'paypal', amountINR: record.owedINR },
						by,
						new Date(record.createdAt),
						context,
					);
				},
			};
		}
		if (against.type === 'refundVoucher') {
			const voucher = await this.vouchers.get(against.id);
			// The voucher must be this PayPal payment's own (a wallet share's voucher is not money PayPal holds; B9).
			if (
				!voucher ||
				voucher.orderId !== order.id ||
				voucher.paymentId !== payment.id ||
				voucher.how !== 'wallet' ||
				voucher.status !== 'refunded'
			)
				throw refuse('paypal_refund_not_open');
			return {
				owedINR: voucher.amountINR,
				number: voucher.number,
				locationId: voucher.locationId,
				fromWallet: true,
				owedFrom: 'wallet',
				settle: async () => undefined,
			};
		}
		// A cancelled order whose PayPal payment is still held (nothing given back on it yet): the customer's advance.
		const leftPaise = refundLeft(payment, await this.vouchers.listForOrder(order.id)).inrPaise;
		if (against.id !== order.id || order.status !== 'cancelled' || payment.state !== 'received' || leftPaise <= 0)
			throw refuse('paypal_refund_not_open');
		const locationId = defaultStockLocation(await this.locations.list());
		if (!locationId) throw new BadRequestException(accountsRefusal('books_need_a_location'));
		return {
			owedINR: leftPaise / 100,
			number: order.orderNumber,
			locationId,
			fromWallet: false,
			owedFrom: { role: 'customer_advances' },
			settle: async (_record, _by, context) => {
				// The payment was read before this step, and a refund voucher may have taken from it since. So this takes its
				// part of the payment's cap by the one guarded update, like every other refund: with less left than was owed
				// a moment ago nothing is recorded, and the order is opened again with today's figures. The payment's
				// refunded total then rises from the stored figure in this same transaction, never from the copy above.
				if (!(await this.payments.claimRefund(payment.id, leftPaise, context)))
					throw refuse('paypal_refund_not_open');
				await this.payments.settleRefund(payment.id, leftPaise, context);
			},
		};
	}
}
