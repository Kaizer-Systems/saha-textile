import { randomUUID } from 'node:crypto';

import { ConflictException, Inject, Injectable } from '@nestjs/common';
import type { BusinessSetOffShare, SetOffChoices } from '@saha-textile/contracts';
import {
	invoiceDues,
	openingLeft,
	roundMoney,
	type AdminOrderRepository,
	type OrderPaymentRepository,
	type TaxInvoiceRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { type Actor, AdminOrdersService } from '../admin-orders/admin-orders.service';
import { type OrderShare, shareHeld, takeShareBack } from '../admin-orders/order-shares';
import { codedRefusal } from '../common/coded-refusal';
import { ADMIN_ORDER_REPOSITORY, ORDER_PAYMENT_REPOSITORY, TAX_INVOICE_REPOSITORY } from '../infra/tokens';
import { OpeningBills } from '../party-openings/opening-bills';

/** What a business owes us, order by order, on the day a set-off is dated. */
export interface CustomerSide {
	orders: SetOffChoices['orders'];
	leftOut: SetOffChoices['leftOut'];
	/** The part of its orders still to pay that no tax invoice asks for yet: it holds the credit limit, no more. */
	notInvoicedINR: number;
}

/**
 * The customer side of a set-off: the orders on account whose tax invoices are unpaid (an order not invoiced yet has put
 * nothing in Sundry debtors) and its bills still unpaid when the books started, and the set-off kept on each: on an order
 * as a payment of its own. The order's one settling rule works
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
		@Inject(OpeningBills) private readonly openings: Pick<OpeningBills, 'unpaid' | 'settle' | 'unsettle'>,
	) {}

	/**
	 * What the business owes us on its opening bills and on tax invoices dated by `on`, the oldest first. An order in another currency is
	 * left out: it is owed in that currency, and a set-off settles rupees.
	 */
	async unpaid(businessId: string, on: string): Promise<CustomerSide> {
		const side: CustomerSide = { orders: [], leftOut: [], notInvoicedINR: 0 };
		for (const opening of await this.openings.unpaid(businessId, 'receivable'))
			side.orders.push({
				orderId: opening.id,
				orderNumber: opening.number,
				invoiceNumbers: [opening.number],
				date: opening.date,
				dueOn: opening.dueOn,
				leftINR: openingLeft(opening),
				opening: true,
			});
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

	/** Keeps the set-off's part of one of the customer's opening bills. */
	async settleOpening(
		opening: { id: string; number: string },
		amountINR: number,
		setOff: { id: string; number: string; on: string },
		context: TransactionContext,
		now: Date,
	): Promise<{ id: string; number: string; amountINR: number }> {
		const share = { setOffId: setOff.id, number: setOff.number, date: setOff.on, amountINR };
		await this.openings.settle(opening.id, share, now.toISOString(), context);
		return { ...opening, amountINR };
	}

	/** Takes it off the opening bill again. */
	async undoOpening(
		id: string,
		setOffId: string,
		undone: NonNullable<BusinessSetOffShare['undone']>,
		context: TransactionContext,
	): Promise<void> {
		await this.openings.unsettle(id, setOffId, undone, undone.at, context);
	}

	/** Why the set-off's payments can't be taken back, or null: a refund has reached one of them. */
	async undoRefusal(shares: readonly OrderShare[]): Promise<ConflictException | null> {
		const held = await shareHeld({ payments: this.payments }, shares);
		return held
			? new ConflictException(
					codedRefusal(`setoff_${held.why}`, 'A payment of this set-off can’t be taken back', 'documentId', {
						order: held.orderNumber,
					}),
				)
			: null;
	}

	/** Takes the payment back by one guarded write and works the order's money out again: its invoice is due as before. */
	async undo(
		share: OrderShare,
		undone: { on: string; reason: string; voucherId: string | null },
		actor: Actor,
		context: TransactionContext,
		now: Date,
	): Promise<void> {
		const from = { payments: this.payments, orders: this.orders, invoices: this.invoices };
		if (!(await takeShareBack(from, share, undone, actor, context, now)))
			throw new ConflictException(
				codedRefusal('setoff_payment_changed', 'An order this set-off settled has changed', 'documentId', {
					order: share.orderNumber,
				}),
			);
	}
}
