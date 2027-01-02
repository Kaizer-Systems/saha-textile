/**
 * The admin page of each document that undoes or corrects its own entry (E3, the allow-list in core's
 * `DOCUMENT_SOURCES`): by the document's id, or a page with no id. A supplier payment opens from its purchase entry,
 * whose id the voucher doesn't carry, so it has none.
 */
const DOCUMENT_PAGES: Readonly<Record<string, { page: string; byId: boolean }>> = {
	paymentVoucher: { page: '/accounts/payment-vouchers', byId: true },
	stockAdjustment: { page: '/stock/adjustments', byId: true },
	selfInvoice: { page: '/accounts/self-invoices', byId: true },
	purchaseEntry: { page: '/purchase-entries', byId: true },
	giftCard: { page: '/gift-cards', byId: true },
	expenseBill: { page: '/expense-bills', byId: true },
	// The bill the advance was set against; a recharge's use opens from its supplier, whose id the voucher doesn't carry.
	advanceSetOff: { page: '/expense-bills', byId: true },
	// A business's two accounts set off against each other: its page is named by the entry's own words.
	businessSetOff: { page: '/businesses', byId: false },
	// Both carry the business's own id, which is its supplier page's too.
	partyOpening: { page: '/businesses', byId: true },
	advanceUse: { page: '/suppliers', byId: true },
	yearClose: { page: '/accounts/year-close', byId: false },
	profitShare: { page: '/accounts/year-close', byId: false },
	import: { page: '/accounts/import', byId: false },
	creditNote: { page: '/accounts/credit-notes', byId: true },
	creditNoteInputTax: { page: '/accounts/credit-notes', byId: true },
	taxInvoice: { page: '/accounts/invoices', byId: true },
	refundVoucher: { page: '/accounts/refund-vouchers', byId: true },
	// B7-ED5: each landed with its own undo.
	stockTransfer: { page: '/transfers', byId: true },
	purchaseReturn: { page: '/purchase-returns', byId: true },
	creditNoteRefund: { page: '/accounts/credit-notes', byId: true },
	// NB-01 (owner, 23 Dec 2026): entries that carry GST or a statutory payment change only with their document.
	creditNoteCancel: { page: '/accounts/credit-notes', byId: true },
	creditNoteInputTaxCancel: { page: '/accounts/credit-notes', byId: true },
	gstSetOff: { page: '/accounts/gst/returns/3b', byId: true },
	gstChallan: { page: '/accounts/gst/returns', byId: false },
	compositionTax: { page: '/accounts/gst/returns', byId: false },
	isdDistribution: { page: '/accounts/gst/returns', byId: false },
	tdsChallan: { page: '/accounts/tds', byId: false },
	// C-13: an imported payout is undone from its own view on that page.
	settlement: { page: '/accounts/settlements', byId: false },
	payroll: { page: '/payroll/runs', byId: false },
	payrollPay: { page: '/payroll/runs', byId: false },
	bonus: { page: '/payroll/runs', byId: false },
	// The person's page holds its undo; the entry carries the advance's id, and its own words name the person.
	payrollAdvance: { page: '/payroll/advances', byId: false },
	// A month's depreciation opens its month; an asset's purchase, sale, scrapping or correction opens the asset.
	depreciation: { page: '/accounts/assets/depreciation', byId: true },
	fixedAsset: { page: '/accounts/assets', byId: true },
};

/** The link to a voucher's document, when the admin has a page for that kind of document. */
export function documentLink(source: { type: string; id: string } | null): string[] | null {
	const target = source ? DOCUMENT_PAGES[source.type] : undefined;
	if (!target || !source) return null;
	return target.byId ? [target.page, source.id] : [target.page];
}
