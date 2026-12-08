import type { PaypalRefund } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/** "Refunded in PayPal" records (wallet brief W11): one per PayPal transaction, and one per document settled. */
export interface PaypalRefundRepository {
	/** Refused with `duplicate_paypal_refund` when the transaction or the document already has a record. */
	insert(record: PaypalRefund, context?: TransactionContext): Promise<PaypalRefund>;
	listForOrder(orderId: string): Promise<PaypalRefund[]>;
}
