import { Inject, Injectable } from '@nestjs/common';
import { LedgerEntry, type Order, type TaxInvoice } from '@saha-textile/contracts';
import {
	accountMoney,
	accountMoneyRow,
	accountTurn,
	addDays,
	type AdminOrderRepository,
	type BusinessRepository,
	type CashRepository,
	chargedToAccount,
	checkCredit,
	type CreditCheck,
	fromPaise,
	holdLeftPaise,
	holdReleasePaise,
	invoiceOnAccount,
	type LedgerRepository,
	type OrderPaymentRepository,
	type PaymentDisputeRepository,
	type RefundVoucherRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import {
	ADMIN_ORDER_REPOSITORY,
	BUSINESS_REPOSITORY,
	CASH_REPOSITORY,
	LEDGER_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	PAYMENT_DISPUTE_REPOSITORY,
	REFUND_VOUCHER_REPOSITORY,
} from '../infra/tokens';

/** The business an order on account is charged to; null for every other order. */
export const onAccountBusiness = (order: Pick<Order, 'buyer' | 'placedWith'>): string | null =>
	order.placedWith === 'onAccount' && order.buyer?.kind === 'business' ? (order.buyer.businessId ?? null) : null;

/**
 * An order on account in its business's own account (OS-09, audit verdict 23 Dec 2026; lead's decision): the business
 * is charged from its tax invoices, and the order's own row is only a hold against the credit limit, let go of as
 * invoices are made, pieces are left out or the order is cancelled (core rule `account-hold`). Rows are only ever
 * appended, in the caller's transaction.
 *
 * Right with two copies and a retry: each row's id is made from its document (the invoice, or the order for the last
 * of the hold), so a second run of the same step finds the id taken and the database refuses it; what is still held
 * is read inside the transaction, never before it.
 *
 * The money of a business's orders reaches its account here too, and only here (`moneyFollows`; review R1-02): every
 * way of recording a payment or giving it back works the order's money out again through `AdminOrdersService.settle` or
 * `moneyMoved`, and both call it.
 */
@Injectable()
export class AccountHoldService {
	constructor(
		@Inject(LEDGER_REPOSITORY)
		private readonly ledgers: Pick<LedgerRepository, 'append' | 'forDocument' | 'balance'>,
		@Inject(BUSINESS_REPOSITORY) private readonly businesses: Pick<BusinessRepository, 'findById'>,
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly orders: Pick<AdminOrderRepository, 'findById'>,
		@Inject(ORDER_PAYMENT_REPOSITORY) private readonly payments: Pick<OrderPaymentRepository, 'listByOrder'>,
		@Inject(REFUND_VOUCHER_REPOSITORY)
		private readonly refundVouchers: Pick<RefundVoucherRepository, 'listForOrder'>,
		@Inject(PAYMENT_DISPUTE_REPOSITORY) private readonly disputes: Pick<PaymentDisputeRepository, 'listForOrder'>,
		@Inject(CASH_REPOSITORY) private readonly turns: Pick<CashRepository, 'takeTurns'>,
	) {}

	private row(
		order: Pick<Order, 'id' | 'orderNumber'>,
		businessId: string,
		fields: Pick<LedgerEntry, 'id' | 'kind' | 'amountINR' | 'note'> &
			Partial<Pick<LedgerEntry, 'documentType' | 'documentId' | 'documentNumber' | 'dueOn'>>,
		actorId: string | null,
		at: string,
	): LedgerEntry {
		return LedgerEntry.parse({
			businessId,
			side: 'receivable',
			documentType: 'order',
			documentId: order.id,
			documentNumber: order.orderNumber,
			dueOn: null,
			reversalOf: null,
			agreement: null,
			at,
			by: actorId ?? 'unknown',
			...fields,
		});
	}

	/**
	 * The account's turn, taken first in a transaction that reads a business's balance and writes by it: a second one
	 * at the same moment, on any API copy, waits for the first and is run again on what it left.
	 */
	async takeTurn(businessId: string, context: TransactionContext): Promise<void> {
		await this.turns.takeTurns([accountTurn(businessId)], null, context);
	}

	/**
	 * R1-28: whether the business may take this much more on account, read in its turn inside the order's own
	 * transaction, so two orders at the same moment can never both pass on one limit. Null: it does not buy from us.
	 */
	async creditInTurn(
		businessId: string,
		moreINR: number,
		businessAccounts: boolean,
		context: TransactionContext,
	): Promise<CreditCheck | null> {
		await this.takeTurn(businessId, context);
		const customer = (await this.businesses.findById(businessId))?.roles.customer;
		if (!customer) return null;
		return checkCredit({
			standing: customer.standing,
			limitINR: customer.creditLimitINR,
			outstandingINR: Math.max(0, await this.ledgers.balance(businessId, 'receivable')),
			orderINR: moreINR,
			businessAccounts,
		});
	}

	/**
	 * An order goes on account, when it is made or when an open order is closed: the account holds the whole order
	 * against the credit limit, since its tax invoices will charge the whole of it, and is given every payment the order
	 * already has (R1-02), so what is owed is only the rest.
	 */
	async goesOnAccount(
		order: Order,
		terms: { dueOn: string | null; note: string | null },
		actorId: string | null,
		at: string,
		context: TransactionContext,
	): Promise<void> {
		const businessId = onAccountBusiness(order);
		if (!businessId) return;
		const holdINR = order.balance?.totalINR ?? order.totalINR;
		if (holdINR > 0)
			await this.ledgers.append(
				this.row(
					order,
					businessId,
					{
						id: `led_order_${order.id}`,
						kind: 'orderOnAccount',
						amountINR: holdINR,
						dueOn: terms.dueOn,
						note: terms.note,
					},
					actorId,
					at,
				),
				context,
			);
		await this.moneyFollows(order, actorId, at, context);
	}

	/**
	 * R1-02: brings the business's account to what the order's payments, refund vouchers and lost disputes come to now
	 * (core rule `accountMoney`), in the caller's transaction. Only the difference is written, so it may be called
	 * after any change, any number of times. Copied values: a row keeps its paper's number and amount of the day as
	 * issued on purpose; when the paper changes (a payment bounced, a refund sent), this same call, in that change's
	 * transaction, adds the row that turns it.
	 */
	async moneyFollows(order: Order, actorId: string | null, at: string, context: TransactionContext): Promise<void> {
		const businessId = order.buyer?.kind === 'business' ? order.buyer.businessId : null;
		if (!businessId) return;
		// One read after the other: a transaction's session takes one operation at a time.
		const payments = await this.payments.listByOrder(order.id);
		const vouchers = await this.refundVouchers.listForOrder(order.id);
		const disputes = await this.disputes.listForOrder(order.id);
		const accountOrders = new Set<string>();
		for (const id of new Set(payments.flatMap((payment) => (payment.from ? [payment.from.orderId] : [])))) {
			const first = await this.orders.findById(id);
			if (first && chargedToAccount(first)) accountOrders.add(id);
		}
		for (const money of accountMoney({ order, payments, vouchers, disputes, accountOrders })) {
			const written = (await this.ledgers.forDocument(money.documentId, context)).filter(
				(row) => row.documentType === money.documentType && row.businessId === businessId,
			);
			const row = accountMoneyRow(money, written);
			if (row) await this.ledgers.append(this.row(order, businessId, row, actorId, at), context);
		}
	}

	/**
	 * A tax invoice of an order on account: the hold is let go of by the invoice's total (all of it once every piece of
	 * the order is decided), and the account is charged the invoice, due from the invoice's own day plus the business's
	 * credit days. Copied values: the rows keep the invoice's number, total and due day as issued on purpose (a row is a
	 * record of that day); they are written in the invoice's own transaction. The due day is read from the invoice
	 * (`credit.dueOn`), so the account row and the invoice can never state two days.
	 */
	async invoiced(
		order: Order,
		invoice: Pick<TaxInvoice, 'id' | 'number' | 'date' | 'totalINR' | 'credit'>,
		allDecided: boolean,
		actorId: string | null,
		at: string,
		context: TransactionContext,
	): Promise<void> {
		const businessId = onAccountBusiness(order);
		if (!businessId) return;
		const held = holdLeftPaise(await this.ledgers.forDocument(order.id, context), order.id);
		const { releaseINR, chargeINR } = invoiceOnAccount({
			holdLeftPaise: held,
			invoiceTotalINR: invoice.totalINR,
			allDecided,
		});
		if (releaseINR > 0)
			await this.ledgers.append(
				this.row(
					order,
					businessId,
					{
						id: `led_hold_${invoice.id}`,
						kind: 'orderHoldRelease',
						amountINR: -releaseINR,
						note: `Tax invoice ${invoice.number}`,
					},
					actorId,
					at,
				),
				context,
			);
		// The due day is the invoice's own (kept on it when it was made); an invoice from before it was kept is worked
		// out here as before.
		const creditDays = invoice.credit
			? invoice.credit.days
			: ((await this.businesses.findById(businessId))?.roles.customer?.creditDays ?? 0);
		await this.ledgers.append(
			this.row(
				order,
				businessId,
				{
					id: `led_inv_${invoice.id}`,
					kind: 'invoice',
					amountINR: chargeINR,
					documentType: 'taxInvoice',
					documentId: invoice.id,
					documentNumber: invoice.number,
					dueOn: invoice.credit?.dueOn ?? addDays(invoice.date, creditDays),
					note: `Order ${order.orderNumber}`,
				},
				actorId,
				at,
			),
			context,
		);
	}

	/**
	 * Whatever the order still holds is let go of: every piece is decided with nothing more to invoice (pieces left out,
	 * a note closed, waiting pieces cancelled), or the order is cancelled. Nothing is written when nothing is held.
	 */
	async letGo(
		order: Order,
		why: 'pieces_left_out' | 'pieces_cancelled' | 'order_cancelled',
		actorId: string | null,
		at: string,
		context: TransactionContext,
	): Promise<void> {
		const businessId = onAccountBusiness(order);
		if (!businessId) return;
		const held = holdLeftPaise(await this.ledgers.forDocument(order.id, context), order.id);
		const release = holdReleasePaise({ holdLeftPaise: held, allDecided: true });
		if (release <= 0) return;
		await this.ledgers.append(
			this.row(
				order,
				businessId,
				{
					id: `led_hold_rest_${order.id}`,
					kind: 'orderHoldRelease',
					amountINR: -fromPaise(release),
					note:
						why === 'order_cancelled'
							? 'Order cancelled'
							: why === 'pieces_cancelled'
								? 'Pieces cancelled'
								: 'Pieces left out',
				},
				actorId,
				at,
			),
			context,
		);
	}
}
