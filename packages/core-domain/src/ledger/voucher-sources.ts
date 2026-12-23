import type { BookPart, VoucherSourceType } from '@saha-textile/contracts';

/**
 * Every source of a voucher, placed once (audit A-15, A-05, NB-01; owner's rules of 23 Dec 2026). The source list is
 * closed (contracts `VOUCHER_SOURCE_TYPES`) and this table is a record over it, so a new kind of posting fails the
 * compile until someone says here which part of the books it belongs to and how it is undone. Nothing is decided from a
 * source's name any more.
 */
export interface VoucherSourceRule {
	/** The part of the books a month lock reads for it (Accounts › Periods and locks). */
	part: BookPart;
	/**
	 * How an entry of this source is changed. `document`: only through the document, return, challan or run that posted
	 * it, whose own state must follow the books, so Edit and Reverse on Accounts › Vouchers are refused and the page
	 * names the document. `by_hand`: a plain book entry with no document state behind it (a bank line, a cash move, a
	 * depreciation run), changed on its own voucher page.
	 */
	undo: 'document' | 'by_hand';
	/**
	 * The posting restates nothing a GST return reported: it settles or carries forward what filed figures already say
	 * (the set-off and its challan, the lapsed-credit write-off, the ISD distribution, the year's closing entries, the
	 * opening balances brought in). A filed return therefore never refuses it, whatever ledgers it touches.
	 */
	outsideGstFiling?: true;
}

const document = (part: BookPart): VoucherSourceRule => ({ part, undo: 'document' });
const byHand = (part: BookPart): VoucherSourceRule => ({ part, undo: 'by_hand' });
const ownPosting = (part: BookPart, undo: VoucherSourceRule['undo']): VoucherSourceRule => ({
	part,
	undo,
	outsideGstFiling: true,
});

/**
 * Where each `document` source's undo lives (apps/api/src), or `owed` where the document has none yet: its entry is
 * locked on the voucher page all the same (owner, 23 Dec 2026: an entry that carries GST or a statutory payment is
 * never changed apart from its document), and its own undo is to be built on `LedgerService.reverseForDocument`.
 * - taxInvoice: corrected only by a credit note against it (returns/returns.service.ts)
 * - creditNote, creditNoteInputTax: cancel or a debit note (returns/returns.service.ts cancel, debitNote)
 * - creditNoteCancel, creditNoteInputTaxCancel, debitNote, debitNoteInputTax: owed (returns/returns.service.ts)
 * - orderPayment: the unpaid sweep voids an order's gift card payments (gift-cards/gift-cards.service.ts returnSpend);
 *   a staff undo of a received payment ("Cheque bounced", audit A-31) is owed
 * - refundVoucher: never edited or cancelled; a refused refund is tried again or paid by hand on the refund voucher
 * - creditNoteRefund: Reverse this refund (returns/returns.service.ts undoRefund)
 * - giftCard: the sale undone (gift-cards/gift-cards.service.ts undoSale)
 * - purchaseEntry: void (purchasing/purchase-entries.service.ts void)
 * - purchaseReturn: cancelled while sent with nothing settled (purchasing/purchase-return-undo.service.ts); a
 *   settlement's refund entry has no undo, so it stays the voucher page's (see `postedByDocument`)
 * - purchaseItcReversal: owed; it belongs to a stock count booked to the closing year (purchasing/stock-counts)
 * - supplierPayment: reverse (purchasing/purchase-entries.service.ts reversePayment)
 * - expenseBill: cancel (expense-bills/expense-bills.ts cancel); expenseBillCreditNote: owed (same file)
 * - feeInvoice: owed (expense-bills/fee-invoices.ts)
 * - selfInvoice, paymentVoucher: cancel (self-invoices/self-invoices.service.ts)
 * - stockAdjustment: reverse (purchasing/stock-adjustment-pages.ts), but not a count's own rows
 * - stockTransfer: cancelled in transit (transfers/transfers.service.ts undo)
 * - payroll, payrollPay, bonus: owed (payroll/payroll.service.ts); statutoryPayment: owed (payroll/statutory-payments.ts)
 * - gstSetOff, gstChallan, compositionTax, isdDistribution: owed (gst/gst-set-off.service.ts; the return's draft must
 *   let the set-off be posted again under a new key once undone)
 * - gstLapsedCredit: owed (gst/gst-lapsed-credit.service.ts)
 * - tdsChallan: owed (ledger/tds.service.ts)
 * - yearClose, profitShare: posted again (ledger/year-close.ts postClosing); import: undone (ledger/books-import.ts)
 */
export const VOUCHER_SOURCES: Readonly<Record<VoucherSourceType, VoucherSourceRule>> = {
	// Sales: what GSTR-1 reports.
	taxInvoice: document('sales'),
	creditNote: document('sales'),
	creditNoteCancel: document('sales'),
	debitNote: document('sales'),
	courierClaim: byHand('journal'),
	// Money: receipts, refunds and gift cards are no supply by themselves (a voucher is neither goods nor services).
	orderPayment: document('money'),
	businessReceipt: byHand('money'),
	refundVoucher: document('money'),
	creditNoteRefund: document('money'),
	paypalRefund: byHand('money'),
	paymentDispute: byHand('money'),
	chargebackRecovery: byHand('money'),
	chargebackWriteOff: byHand('money'),
	giftCard: document('money'),
	giftCardLapse: byHand('money'),
	// Purchases: bills, their notes, self-invoices and what is paid on them.
	purchaseEntry: document('purchases'),
	purchaseReturn: document('purchases'),
	purchaseItcReversal: document('purchases'),
	supplierPayment: document('purchases'),
	expenseBill: document('purchases'),
	expenseBillCreditNote: document('purchases'),
	advanceSetOff: byHand('purchases'),
	prepaidUse: byHand('purchases'),
	feeInvoice: document('purchases'),
	selfInvoice: document('purchases'),
	paymentVoucher: document('purchases'),
	creditNoteInputTax: document('purchases'),
	creditNoteInputTaxCancel: document('purchases'),
	debitNoteInputTax: document('purchases'),
	// Stock
	stockAdjustment: document('stock'),
	stockTransfer: document('stock'),
	// Payroll and its statutory payments
	payroll: document('payroll'),
	payrollPay: document('payroll'),
	payrollAdvance: byHand('payroll'),
	payrollOverpayment: byHand('payroll'),
	payrollOverpaymentSettle: byHand('payroll'),
	bonus: document('payroll'),
	statutoryPayment: document('payroll'),
	// Bank
	bankAccount: byHand('bank'),
	bankLine: byHand('bank'),
	bankTransfer: byHand('bank'),
	bankDeposit: byHand('bank'),
	bankWithdrawal: byHand('bank'),
	settlement: byHand('bank'),
	// Cash
	cashMove: byHand('cash'),
	cashSettlement: byHand('cash'),
	cashSuspenseRelease: byHand('cash'),
	pettyExpense: byHand('cash'),
	pettyRefill: byHand('cash'),
	expenseClaim: byHand('journal'),
	expenseClaimPayment: byHand('cash'),
	// Journals the books make themselves
	commission: byHand('journal'),
	commissionRestore: byHand('journal'),
	commissionTakeBack: byHand('journal'),
	commissionSalesmanChange: byHand('journal'),
	depreciation: byHand('journal'),
	fixedAsset: byHand('journal'),
	govCorrection: byHand('journal'),
	gstSetOff: ownPosting('journal', 'document'),
	gstChallan: ownPosting('journal', 'document'),
	compositionTax: ownPosting('journal', 'document'),
	isdDistribution: ownPosting('journal', 'document'),
	gstLapsedCredit: ownPosting('journal', 'document'),
	tdsChallan: document('journal'),
	yearClose: ownPosting('journal', 'document'),
	profitShare: ownPosting('journal', 'document'),
	import: ownPosting('journal', 'document'),
	convert: ownPosting('journal', 'by_hand'),
};

/** The rule of a source by its stored name; null for a hand-typed voucher or a source retired since. */
export function voucherSourceRule(sourceType: string | null | undefined): VoucherSourceRule | null {
	return sourceType && Object.hasOwn(VOUCHER_SOURCES, sourceType)
		? VOUCHER_SOURCES[sourceType as VoucherSourceType]
		: null;
}

/**
 * The side of the GST returns a ledger feeds, by the roles it plays: output tax and the value of sales feed GSTR-1 and
 * GSTR-3B's outward tables (`sales`); input tax, reverse-charge tax and its credit feed GSTR-3B's input tables
 * (`purchases`). The sides are named as the parts contracts `GST_RETURN_LOCKS` lists for each return, so which return
 * shuts which side stays that one table.
 */
export const GST_LINE_ROLES: Readonly<Record<string, 'sales' | 'purchases'>> = {
	sales: 'sales',
	sales_returns: 'sales',
	output_cgst: 'sales',
	output_sgst: 'sales',
	output_igst: 'sales',
	input_cgst: 'purchases',
	input_sgst: 'purchases',
	input_igst: 'purchases',
	input_gst_rcm: 'purchases',
	rcm_payable: 'purchases',
};

/** The input tax head ledgers a late bill's credit waits outside of until the return that claims it. */
export const INPUT_TAX_HEAD_ROLES: readonly string[] = ['input_cgst', 'input_sgst', 'input_igst'];

/**
 * "GST input awaiting claim" (owner, 23 Dec 2026; audit A-21): where the input tax of a bill booked on its true day
 * waits when that month's return is already filed, until the first unfiled return claims it. Made at first use under
 * Loans and advances; it plays no GST role, so a filed return does not read it.
 */
export const GST_INPUT_AWAITING_CLAIM = {
	role: 'gst_input_awaiting_claim',
	name: 'GST input awaiting claim',
	groupKey: 'loans_and_advances',
} as const;
