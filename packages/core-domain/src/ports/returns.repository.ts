import type { CreditNote, DebitNote, OrderReturn, RefundVoucher } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/** Returns (accounts brief B2, B3): changed only through their steps; a save that lost a race is refused. */
export interface OrderReturnRepository {
	insert(entry: OrderReturn, context?: TransactionContext): Promise<void>;
	get(id: string, context?: TransactionContext): Promise<OrderReturn | null>;
	listForOrder(orderId: string): Promise<OrderReturn[]>;
	/** Refused with `return_changed` when someone saved it since `expectedUpdatedAt`. */
	save(entry: OrderReturn, expectedUpdatedAt: string, context?: TransactionContext): Promise<void>;
}

export interface CreditNoteListQuery {
	from: string;
	to: string;
	search: string;
	status: CreditNote['status'] | null;
	/**
	 * Only notes at these locations (the place guard's "every location, or these"): absent or null is every
	 * location, and an EMPTY list is nothing at all, never everything (audit IB-1).
	 */
	locationIds?: readonly string[] | null;
	page: number;
	pageSize: number;
}

/** Asks for the notes that reduce no GST beside those that do (date rules, QG). */
export interface AlsoCommercial {
	commercial: true;
}

/** Credit notes (B4–B11): drafts are edited by version; issued ones change only by cancelling or refunding. */
export interface CreditNoteRepository {
	insert(note: CreditNote, context?: TransactionContext): Promise<void>;
	get(id: string, context?: TransactionContext): Promise<CreditNote | null>;
	listForOrder(orderId: string): Promise<CreditNote[]>;
	listForInvoice(invoiceId: string, context?: TransactionContext): Promise<CreditNote[]>;
	/**
	 * A GSTIN's numbered credit notes dated between two days (GSTR-1 9B). Commercial ones reduce no GST and are left out
	 * here, once for every GST reader; what reads the shop's own figures asks for them.
	 */
	listForGstin(gstin: string, from: string, to: string, also?: AlsoCommercial): Promise<CreditNote[]>;
	list(query: CreditNoteListQuery): Promise<{ items: CreditNote[]; total: number }>;
	/** Refused with `credit_note_changed` when its version moved on; the saved note carries version + 1. */
	save(note: CreditNote, expectedVersion: number, context?: TransactionContext): Promise<CreditNote>;
	/** Deletes a draft; refused with `credit_note_not_draft` for an issued one. */
	deleteDraft(id: string): Promise<void>;
}

/** Debit notes (B5, B9): never edited. */
export interface DebitNoteRepository {
	insert(note: DebitNote, context?: TransactionContext): Promise<void>;
	get(id: string): Promise<DebitNote | null>;
	listForOrder(orderId: string): Promise<DebitNote[]>;
	/** A GSTIN's debit notes dated between two days (GSTR-1 9B); one undoing a commercial credit note only when asked. */
	listForGstin(gstin: string, from: string, to: string, also?: AlsoCommercial): Promise<DebitNote[]>;
}

export interface RefundVoucherListQuery {
	from: string;
	to: string;
	search: string;
	status: RefundVoucher['status'] | null;
	/** Only vouchers at these locations: absent or null is every location, an EMPTY list is nothing (audit IB-1). */
	locationIds?: readonly string[] | null;
	page: number;
	pageSize: number;
}

/** Refund vouchers (C): made with the refund; only their status moves on (a retry, or paid by bank transfer). */
export interface RefundVoucherRepository {
	/**
	 * Refused with `duplicate_refund_voucher` when the payment already has a voucher for the same refund event
	 * (`eventKey`): one refund voucher per payment and refund event.
	 */
	insert(voucher: RefundVoucher, context?: TransactionContext): Promise<void>;
	/** The voucher a payment already has for a refund event, if any. */
	findByEvent(paymentId: string, eventKey: string): Promise<RefundVoucher | null>;
	get(id: string, context?: TransactionContext): Promise<RefundVoucher | null>;
	listForOrder(orderId: string): Promise<RefundVoucher[]>;
	list(query: RefundVoucherListQuery): Promise<{ items: RefundVoucher[]; total: number }>;
	/** Refused with `refund_voucher_changed` when someone saved it since `expectedUpdatedAt`. */
	save(voucher: RefundVoucher, expectedUpdatedAt: string, context?: TransactionContext): Promise<void>;
}
