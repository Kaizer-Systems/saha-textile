import type { LedgerEntry } from '@saha-textile/contracts';
import {
	type OrderPaymentRepository,
	paymentUndoRefusal,
	type TaxInvoiceRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import type { Actor, AdminOrdersService } from './admin-orders.service';

/** One order's part of a set-off, or of account money put on orders, as the document that made it keeps it. */
export type OrderShare = NonNullable<LedgerEntry['setOff']>['orders'][number];

/** What taking such a part back needs. */
export interface OrderShareSources {
	payments: Pick<OrderPaymentRepository, 'findById' | 'voidPayment'>;
	orders: Pick<AdminOrdersService, 'get' | 'settle'>;
	invoices: Pick<TaxInvoiceRepository, 'reopenCredit'>;
}

/**
 * The first of these payments that can't be taken back, with why, or null: one a refund has reached has gone out again,
 * and would leave that refund with no payment under it.
 */
export async function shareHeld(
	from: Pick<OrderShareSources, 'payments'>,
	shares: readonly OrderShare[],
): Promise<{ orderNumber: string; why: NonNullable<ReturnType<typeof paymentUndoRefusal>> } | null> {
	for (const share of shares) {
		const payment = await from.payments.findById(share.paymentId);
		const why = payment ? paymentUndoRefusal(payment, 'setOff') : ('payment_not_received' as const);
		if (why) return { orderNumber: share.orderNumber, why };
	}
	return null;
}

/**
 * Takes one back by its guarded write and works the order's money out again: its invoice is due as before. False when
 * the payment no longer stands as it was, and nothing was written.
 */
export async function takeShareBack(
	from: OrderShareSources,
	share: OrderShare,
	undone: { on: string; reason: string; voucherId: string | null },
	actor: Actor,
	context: TransactionContext,
	now: Date,
): Promise<boolean> {
	const at = now.toISOString();
	const voided = { why: 'entered_wrongly' as const, ...undone, at, by: actor.id };
	if (!(await from.payments.voidPayment(share.paymentId, voided, context))) return false;
	const order = await from.orders.get(share.orderId);
	await from.orders.settle(order, order.revision, actor, at, context, {
		kind: 'payment',
		comment: undone.reason,
		detail: { undone: voided.why, method: 'setOff', amountINR: -share.amountINR, on: undone.on },
	});
	// What an invoice on credit still owes is worked out from the order's money, never stored: it is read again.
	await from.invoices.reopenCredit(share.orderId, context);
	return true;
}
