import type {
	PaymentVoucher,
	PaymentVoucherList,
	PaymentVoucherListQuery,
	SelfInvoice,
	SelfInvoiceList,
	SelfInvoiceListQuery,
} from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/**
 * A list limited to some locations (the place guard's "every location, or these"): absent or null is every
 * location, and an EMPTY list is nothing at all, never everything (audit IB-1). The chips' counts follow it.
 */
export interface AtLocations {
	locationIds?: readonly string[] | null;
}

/** Self-invoices (accounts brief D): drafts are saved by version; once issued, only payment and cancellation move on. */
export interface SelfInvoiceRepository {
	get(id: string, context?: TransactionContext): Promise<SelfInvoice | null>;
	insert(invoice: SelfInvoice, context?: TransactionContext): Promise<void>;
	/** Refused with `self_invoice_changed` when someone saved it since `expectedVersion`; the stored version goes up by one. */
	save(invoice: SelfInvoice, expectedVersion: number, context?: TransactionContext): Promise<SelfInvoice>;
	/** Drafts only. */
	removeDraft(id: string, context?: TransactionContext): Promise<boolean>;
	/** With a transaction, as that transaction sees them: who judges by them issues in it. */
	forSupplier(supplierId: string, context?: TransactionContext): Promise<SelfInvoice[]>;
	/** Issued self-invoices with anything left on them; those made for an expense bill are left out (the bill is owed). */
	openPayables(): Promise<SelfInvoice[]>;
	/**
	 * Issued (not cancelled) self-invoices of a GST registration whose tax counts within the days given (GSTR-3B 3.1(d)):
	 * by `taxOn`, or by its own day on one issued before that was kept.
	 */
	issuedForGstin(gstRegistrationId: string, from: string, to: string): Promise<SelfInvoice[]>;
	/** A7: one page and every chip's count; `dueSoonFrom` is the earliest day received still inside the 30 days. */
	list(query: SelfInvoiceListQuery & { dueSoonFrom: string } & AtLocations): Promise<SelfInvoiceList>;
}

/** Payment vouchers (decision D5): made with the payment, never edited. */
export interface PaymentVoucherRepository {
	get(id: string, context?: TransactionContext): Promise<PaymentVoucher | null>;
	/** Refused with `duplicate_payment_voucher` when the supplier payment already has one. */
	insert(voucher: PaymentVoucher, context?: TransactionContext): Promise<void>;
	forDocument(kind: PaymentVoucher['against']['kind'], id: string): Promise<PaymentVoucher[]>;
	/** Saves a cancelled voucher over the paid one; refused with `payment_voucher_changed` when it is no longer paid. */
	cancel(voucher: PaymentVoucher, context?: TransactionContext): Promise<void>;
	/** A supplier's vouchers (their statement). */
	forSupplier(supplierId: string): Promise<PaymentVoucher[]>;
	/** A6: one page and every chip's count. */
	list(query: PaymentVoucherListQuery & AtLocations): Promise<PaymentVoucherList>;
}
