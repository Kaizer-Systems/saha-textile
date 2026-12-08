import type { PaymentDispute } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/** Payment disputes and chargebacks (30 Nov 2026): one record per gateway and case. */
export interface PaymentDisputeRepository {
	/** Refused with `duplicate_payment_dispute` when the gateway's case already has a record. */
	insert(dispute: PaymentDispute, context?: TransactionContext): Promise<PaymentDispute>;
	get(id: string, context?: TransactionContext): Promise<PaymentDispute | null>;
	findByCase(gateway: string, caseId: string): Promise<PaymentDispute | null>;
	listForOrder(orderId: string): Promise<PaymentDispute[]>;
	/** Drafts and open disputes, oldest first (the staff worklist and the year-end list). */
	listOpen(limit: number): Promise<PaymentDispute[]>;
	/** Wallet brief W20: drafts only (cases PayPal reported, waiting for staff to confirm their figures), oldest first. */
	listDrafts(limit: number): Promise<PaymentDispute[]>;
	/** Wallet brief W20: lost cases whose write-off waits for a super admin, the oldest asked first. */
	listWaitingWriteOffs(limit: number): Promise<PaymentDispute[]>;
	/** Wallet brief W19: lost cases that left the customer owing something, the latest closed first. */
	listLostOwing(limit: number): Promise<PaymentDispute[]>;
	/** Refused with `payment_dispute_changed` when someone saved it since `expectedVersion`; saves version + 1. */
	save(dispute: PaymentDispute, expectedVersion: number, context?: TransactionContext): Promise<PaymentDispute>;
}
