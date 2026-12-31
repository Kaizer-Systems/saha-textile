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
	 * petty refill), changed on its own voucher page.
	 */
	undo: 'document' | 'by_hand';
	/**
	 * For a `document` source, how its entry is undone (owner, 23 Dec 2026: every document has its own undo, locked
	 * to it). `undo`: the document's own undo turns the entry round (where it lives is listed under the table).
	 * `next_document`: never undone; it is corrected by the next document of its kind (a tax invoice by a credit
	 * note, a paid payroll by the next run, a return's set-off once filed by the next return): the voucher page says
	 * so. `owed`: its undo is not built yet; the entry is locked all the same.
	 */
	way?: 'undo' | 'next_document' | 'owed';
	/**
	 * The posting restates nothing a GST return reported: it settles or carries forward what filed figures already say
	 * (the set-off and its challan, the lapsed-credit write-off, the ISD distribution, the year's closing entries, the
	 * opening balances brought in). A filed return therefore never refuses it, whatever ledgers it touches.
	 */
	outsideGstFiling?: true;
}

const document = (part: BookPart, way: NonNullable<VoucherSourceRule['way']> = 'undo'): VoucherSourceRule => ({
	part,
	undo: 'document',
	way,
});
const byHand = (part: BookPart): VoucherSourceRule => ({ part, undo: 'by_hand' });
const ownPosting = (
	part: BookPart,
	undo: VoucherSourceRule['undo'],
	way?: VoucherSourceRule['way'],
): VoucherSourceRule => ({
	part,
	undo,
	...(undo === 'document' ? { way: way ?? 'undo' } : {}),
	outsideGstFiling: true,
});

/**
 * How each `document` source's entry is undone, and where (apps/api/src). `way` on its row says which of the three.
 *
 * Its own undo (`undo`):
 * - creditNote, creditNoteInputTax: cancel (returns/returns.service.ts cancel)
 * - creditNoteRefund: Reverse this refund (returns/returns.service.ts undoRefund)
 * - giftCard: the sale undone (gift-cards/gift-cards.service.ts undoSale)
 * - purchaseEntry: void (purchasing/purchase-entries.service.ts void)
 * - purchaseReturn: cancelled while sent with nothing settled (purchasing/purchase-return-undo.service.ts); what the
 *   goods check kept out, written off, by Undo the write-off (purchasing/purchase-return-write-off.service.ts); a
 *   settlement's refund entry has no undo, so it stays the voucher page's (see `postedByDocument`)
 * - supplierPayment: reverse (purchasing/purchase-entries.service.ts reversePayment)
 * - expenseBill: cancel (expense-bills/expense-bills.ts cancel)
 * - advanceSetOff: Undo this set-off, on the bill; prepaidUse: Undo this use, on the supplier's page
 *   (expense-bills/supplier-prepayments.ts undoSetOff, undoUse)
 * - advanceUse: Undo, on the supplier's page (party-openings/advance-uses.service.ts undo)
 * - partyOpening: Undo, on the supplier's or the business's page (party-openings/party-openings.service.ts undo); refused
 *   once something was settled on it, and once the first year of the books is closed
 * - businessSetOff: Undo this set-off, on the business's page (business-set-off/business-set-off.service.ts undo)
 * - expenseBillCreditNote: Undo this credit note (expense-bills/expense-bills.ts undoCreditNote); refused once its
 *   month's GST return is filed
 * - feeInvoice: Undo the match (expense-bills/fee-invoices.ts unmatch); refused while the bill it made stands, and
 *   once its month's GST return is filed
 * - selfInvoice, paymentVoucher: cancel (self-invoices/self-invoices.service.ts)
 * - stockAdjustment: reverse (purchasing/stock-adjustment-pages.ts); a count's own rows, and purchaseItcReversal (the
 *   input tax of a count booked to the closing year): Reverse this count (purchasing/stock-count-undo.service.ts);
 *   refused once the GST return holding its input tax is filed. purchaseItcReversal is also the input tax of a return's
 *   write-off, undone with it
 * - stockTransfer: cancelled in transit (transfers/transfers.service.ts undo); a step on the claim on the carrier for
 *   pieces lost on the way, by its own Undo on the transfer (transfers/transfer-claims.service.ts undo)
 * - payroll: Undo posting, while the run is not paid and nothing stands on it (payroll/payroll.service.ts
 *   undoPosting): no later run, no statutory return of the month filed or paid, no challan for its salary TDS
 * - bonus: Undo one payment of a year's bonus, on the payroll run's page (payroll/payroll.service.ts undoBonus)
 * - payrollAdvance: Undo an advance, on the person's page of Payroll › Advances and loans, while no payroll has taken any
 *   of it back (payroll/payroll-advances.service.ts undo)
 * - statutoryPayment: Undo this payment (payroll/statutory-payments.ts undoPayment)
 * - gstSetOff, gstChallan, compositionTax, isdDistribution: Undo the postings, until the return is marked filed and
 *   while no later return used what it paid in (gst/gst-set-off.service.ts undo); once filed, the next return
 * - tdsChallan: Undo this challan (ledger/tds.service.ts undoChallan)
 * - settlement: Undo this import, on the payout (banks/settlements.service.ts undo); refused while a fee invoice
 *   matched against that month's payouts of the provider stands
 * - orderPayment, businessReceipt: "Cheque bounced" and "Receipt entered wrongly", on the order page for a payment
 *   typed by hand and on the business's account for a receipt (admin-orders/receipt-undo.service.ts, audit A-31);
 *   the unpaid sweep voids an order's gift card payments (gift-cards/gift-cards.service.ts returnSpend)
 * - depreciation: Undo this month, the latest month first (assets/asset-undo.service.ts undoMonth)
 * - fixedAsset: by the entry's key, each on the asset's own page: Undo its purchase, while nothing stands on it
 *   (assets/asset-undo.service.ts undoPurchase); Undo this disposal, or a credit note for a sale whose month is shut
 *   (assets/assets.service.ts); a correction made by mistake is put right by adding the asset again
 * - yearClose, profitShare: posted again (ledger/year-close.ts postClosing); import: undone (ledger/books-import.ts)
 *
 * By hand, but not every entry: a `cashSettlement` that recovered a shortage from a staff member made an advance in their
 * name, so its Edit and Reverse are refused while that advance is there (ledger/ledger.service.ts refuseOwedByStaff).
 *
 * Never undone, corrected by the next document (`next_document`):
 * - taxInvoice: a credit note against it (returns/returns.service.ts)
 * - creditNoteCancel, creditNoteInputTaxCancel: a credit note cancelled by mistake is issued again as a new one
 * - debitNote, debitNoteInputTax: a credit note against the invoice it raised
 * - refundVoucher: never edited or cancelled; a refused refund is tried again or paid by hand on the refund voucher
 * - payrollPay: salaries that left the bank are put right in the next run
 *
 * Not built yet (`owed`), locked all the same:
 * - gstLapsedCredit (gst/gst-lapsed-credit.service.ts)
 */
export const VOUCHER_SOURCES: Readonly<Record<VoucherSourceType, VoucherSourceRule>> = {
	// Sales: what GSTR-1 reports.
	taxInvoice: document('sales', 'next_document'),
	creditNote: document('sales'),
	creditNoteCancel: document('sales', 'next_document'),
	debitNote: document('sales', 'next_document'),
	courierClaim: byHand('journal'),
	// Money: receipts, refunds and gift cards are no supply by themselves (a voucher is neither goods nor services).
	orderPayment: document('money'),
	businessReceipt: document('money'),
	refundVoucher: document('money', 'next_document'),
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
	advanceSetOff: document('purchases'),
	advanceUse: document('purchases'),
	prepaidUse: document('purchases'),
	businessSetOff: document('journal'),
	partyOpening: document('journal'),
	feeInvoice: document('purchases'),
	selfInvoice: document('purchases'),
	paymentVoucher: document('purchases'),
	creditNoteInputTax: document('purchases'),
	creditNoteInputTaxCancel: document('purchases', 'next_document'),
	debitNoteInputTax: document('purchases', 'next_document'),
	// Stock
	stockAdjustment: document('stock'),
	stockTransfer: document('stock'),
	// Payroll and its statutory payments
	payroll: document('payroll'),
	payrollPay: document('payroll', 'next_document'),
	payrollAdvance: document('payroll'),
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
	settlement: document('bank'),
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
	depreciation: document('journal'),
	fixedAsset: document('journal'),
	govCorrection: byHand('journal'),
	gstSetOff: ownPosting('journal', 'document'),
	gstChallan: ownPosting('journal', 'document'),
	compositionTax: ownPosting('journal', 'document'),
	isdDistribution: ownPosting('journal', 'document'),
	gstLapsedCredit: ownPosting('journal', 'document', 'owed'),
	tdsChallan: document('journal'),
	yearClose: ownPosting('journal', 'document'),
	profitShare: ownPosting('journal', 'document'),
	import: ownPosting('journal', 'document'),
	// Read, no longer written: the opening voucher of books whose kind of business was changed before 31 Dec 2026.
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
