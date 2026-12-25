import { randomUUID } from 'node:crypto';

import { ConflictException, Inject, Injectable } from '@nestjs/common';
import type { LedgerEntry, SetOffChoices } from '@saha-textile/contracts';
import {
	invoiceDues,
	paymentUndoRefusal,
	roundMoney,
	type AdminOrderRepository,
	type OrderPaymentRepository,
	type TaxInvoiceRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { type Actor, AdminOrdersService } from '../admin-orders/admin-orders.service';
import { codedRefusal } from '../common/coded-refusal';
import { ADMIN_ORDER_REPOSITORY, ORDER_PAYMENT_REPOSITORY, TAX_INVOICE_REPOSITORY } from '../infra/tokens';

/** What a business owes us, order by order, on the day a set-off is dated. */
export interface CustomerSide {
	orders: SetOffChoices['orders'];
	leftOut: SetOffChoices['leftOut'];
	/** The part of its orders still to pay that no tax invoice asks for yet: it holds the credit limit, no more. */
	notInvoicedINR: number;
}

/** A set-off's part of one order, as the set-off keeps it. */
export type OrderShare = NonNullable<LedgerEntry['setOff']>['orders'][number];

/**
 * The customer side of a set-off: the orders on account whose tax invoices are unpaid (an order not invoiced yet has put
 * nothing in Sundry debtors), and the set-off kept on each as a payment of its own. The order's one settling rule works
 * its balance out again, so its page, the invoice's due, the reminders and Due now all follow.
 */
@Injectable()
export class SetOffOrders {
	constructor(
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly open: Pick<AdminOrderRepository, 'listOpenOnAccount'>,
		@Inject(TAX_INVOICE_REPOSITORY)
		private readonly invoices: Pick<TaxInvoiceRepository, 'listForOrder' | 'reopenCredit'>,
		@Inject(ORDER_PAYMENT_REPOSITORY)
		private readonly payments: Pick<OrderPaymentRepository, 'findById' | 'voidPayment'>,
		@Inject(AdminOrdersService)
		private readonly orders: Pick<AdminOrdersService, 'get' | 'moneyOf' | 'settleFromReceipt' | 'settle'>,
	) {}

	/**
	 * What the business owes us on tax invoices dated by `on`, the oldest invoice first. An order in another currency is
	 * left out: it is owed in that currency, and a set-off settles rupees.
	 */
	async unpaid(businessId: string, on: string): Promise<CustomerSide> {
		const side: CustomerSide = { orders: [], leftOut: [], notInvoicedINR: 0 };
		let notInvoiced = 0;
		// One order after the other: these reads join the caller's transaction, which takes one operation at a time.
		for (const row of await this.open.listOpenOnAccount(businessId)) {
			const order = await this.orders.get(row.orderId);
			const { money } = await this.orders.moneyOf(order);
			const issued = (await this.invoices.listForOrder(order.id))
				.filter((invoice) => invoice.status === 'issued')
				.sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number));
			const dues = invoiceDues({ dueINR: money.dueINR, worthINR: money.worthINR, invoices: issued });
			const owing = issued.filter((invoice) => (dues.get(invoice.id) as number) > 0);
			const dueOf = (list: typeof owing) =>
				roundMoney(list.reduce((sum, invoice) => sum + (dues.get(invoice.id) as number), 0));
			notInvoiced += money.dueINR - dueOf(owing);
			const inTime = owing.filter((invoice) => invoice.date <= on);
			const [first] = inTime;
			const abroad = order.currency !== 'INR';
			if (abroad || !first) {
				if (owing.length)
					side.leftOut.push({
						id: order.id,
						number: order.orderNumber,
						why: abroad ? 'currency' : 'after_day',
					});
				continue;
			}
			side.orders.push({
				orderId: order.id,
				orderNumber: order.orderNumber,
				invoiceNumbers: inTime.map((invoice) => invoice.number),
				date: first.date,
				dueOn: first.credit?.dueOn ?? row.dueOn,
				leftINR: dueOf(inTime),
			});
		}
		side.orders.sort(
			(a, b) =>
				a.date.localeCompare(b.date) ||
				(a.invoiceNumbers[0] as string).localeCompare(b.invoiceNumbers[0] as string),
		);
		return { ...side, notInvoicedINR: roundMoney(notInvoiced) };
	}

	/** Keeps the set-off's part of one order as its payment, with the set-off's number as its reference. */
	async settle(
		order: { orderId: string; orderNumber: string },
		amountINR: number,
		setOff: { number: string; on: string },
		actor: Actor,
		context: TransactionContext,
		now: Date,
	): Promise<OrderShare> {
		const paymentId = `pay_${randomUUID()}`;
		await this.orders.settleFromReceipt(
			order.orderId,
			{
				id: paymentId,
				amountINR,
				// Never a receipt: no money came in, so the register, the cash limit and Insights leave it out.
				receiptNumber: null,
				reference: setOff.number,
				receivedOn: setOff.on,
				method: 'setOff',
			},
			actor,
			context,
			now,
		);
		return { ...order, paymentId, amountINR };
	}

	/**
	 * Why the set-off's payments can't be taken back, or null: one a refund has reached has gone out again (or stayed on
	 * the business's account through a return), and would leave that refund with no payment under it.
	 */
	async undoRefusal(shares: readonly OrderShare[]): Promise<ConflictException | null> {
		for (const share of shares) {
			const payment = await this.payments.findById(share.paymentId);
			const why = payment ? paymentUndoRefusal(payment, 'setOff') : 'payment_not_received';
			if (why)
				return new ConflictException(
					codedRefusal(`setoff_${why}`, 'A payment of this set-off can’t be taken back', 'documentId', {
						order: share.orderNumber,
					}),
				);
		}
		return null;
	}

	/** Takes the payment back by one guarded write and works the order's money out again: its invoice is due as before. */
	async undo(
		share: OrderShare,
		undone: { on: string; reason: string; voucherId: string | null },
		actor: Actor,
		context: TransactionContext,
		now: Date,
	): Promise<void> {
		const at = now.toISOString();
		const voided = { why: 'entered_wrongly' as const, ...undone, at, by: actor.id };
		if (!(await this.payments.voidPayment(share.paymentId, voided, context)))
			throw new ConflictException(
				codedRefusal('setoff_payment_changed', 'An order this set-off settled has changed', 'documentId', {
					order: share.orderNumber,
				}),
			);
		const order = await this.orders.get(share.orderId);
		await this.orders.settle(order, order.revision, actor, at, context, {
			kind: 'payment',
			comment: undone.reason,
			detail: { undone: voided.why, method: 'setOff', amountINR: -share.amountINR, on: undone.on },
		});
		// What an invoice on credit still owes is worked out from the order's money, never stored: it is read again.
		await this.invoices.reopenCredit(share.orderId, context);
	}
}
