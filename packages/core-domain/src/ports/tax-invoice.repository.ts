import type { InvoiceReminder, TaxInvoice } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/** Which invoices on credit to read (`TaxInvoiceRepository.listOnCredit`). */
export interface OnCreditQuery {
	sent: boolean;
	after?: { dueOn: string; id: string } | null;
	locationIds?: readonly string[] | null;
	limit: number;
}

/** Tax invoices (accounts brief D1): written in the dispatch's transaction; never edited, only cancelled. */
export interface TaxInvoiceRepository {
	/** Refused with `duplicate_tax_invoice` for a number already used under the same GSTIN, or a second invoice for a shipment. */
	insert(invoice: TaxInvoice, context?: TransactionContext): Promise<void>;
	get(id: string): Promise<TaxInvoice | null>;
	listForOrder(orderId: string): Promise<TaxInvoice[]>;
	/** A GSTIN's invoices dated between two days, cancelled ones too (GSTR-1, accounts brief G4). */
	listForGstin(gstin: string, from: string, to: string): Promise<TaxInvoice[]>;
	findByShipment(shipmentId: string, context?: TransactionContext): Promise<TaxInvoice | null>;
	/** Ties an invoice issued before dispatch (for its e-way bill or e-invoice) to the parcel that carried it. */
	linkShipment(id: string, shipmentId: string, context?: TransactionContext): Promise<void>;
	list(query: { from: string; to: string; search: string; page: number; pageSize: number }): Promise<{
		items: TaxInvoice[];
		total: number;
	}>;
	cancel(
		id: string,
		cancellation: NonNullable<TaxInvoice['cancellation']>,
		context?: TransactionContext,
	): Promise<void>;
	/**
	 * Issued invoices on credit (`credit.dueOn` set) not yet found settled, earliest due first, at most `limit`.
	 * `sent: true`: those already sent to their buyer (the first send is on the invoice), which a payment reminder
	 * may be due for. `sent: false`: those nobody has sent yet, which the Worklist names. `after`: the last invoice of
	 * the page before, so that rows leaving the list between two pages never hide one. `locationIds`: only invoices
	 * issued at these locations (absent or null: every location).
	 */
	listOnCredit(query: OnCreditQuery): Promise<TaxInvoice[]>;
	/** Records the day the reminder round found nothing left due on an invoice on credit (once; a repeat changes nothing). */
	markCreditSettled(id: string, day: string): Promise<void>;
	/**
	 * A-31: an order's invoices on credit are read by the reminder round again: the "nothing left due" mark is taken
	 * off, because money that had settled them was taken back (a cheque bounced, a receipt entered wrongly). What is
	 * due is never stored; the round works it out again from the order's money.
	 */
	reopenCredit(orderId: string, context?: TransactionContext): Promise<void>;
	/**
	 * Claims one message about an invoice (its first send, a later send, or a payment reminder) by a single guarded
	 * write: true when this call recorded it; false when a message with that key is already there (another API copy,
	 * or an earlier run, has it), when another message already went for the invoice on the same day (`sentOn`), or
	 * when the invoice is no longer issued. The email is sent only by the caller that got true.
	 */
	claimReminder(id: string, reminder: InvoiceReminder): Promise<boolean>;
	/** Gives a claim back when its email did not go, so the next run tries again. */
	releaseReminder(id: string, key: string): Promise<void>;
}
