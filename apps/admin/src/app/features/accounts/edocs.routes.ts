import type { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

/** The tabs of Accounts › Vouchers (A1), each a route of the one list page. */
const VOUCHER_LISTS = [
	'receipts',
	'paymentVouchers',
	'contra',
	'journal',
	'creditNotes',
	'debitNotes',
	'refundVouchers',
	'selfInvoices',
	'stockAdjustments',
] as const;

/**
 * Accounts › E-invoices and E-way bills (addendum 2, EI12–EI13), Vouchers (Q3, Q4), Ledgers (Q1, Q2) and Periods and
 * locks (T1, T2), a tax invoice's page (D1, Q5). The Accounts menu grows with D6.
 *
 * A page asks for See the books (the section's default in `routes/content.routes.ts`) unless it says otherwise here:
 * the two e-document lists and a return's page are See orders, and a form asks what the server asks to save it.
 */
export default [
	{
		path: 'e-invoices',
		data: { kind: 'eInvoice', ...asks('order.index') },
		loadComponent: () => import('./edoc-list').then((m) => m.EDocListPage),
	},
	{
		path: 'e-way-bills',
		data: { kind: 'eWayBill', ...asks('order.index') },
		loadComponent: () => import('./edoc-list').then((m) => m.EDocListPage),
	},
	// Accounts › Vouchers (A1–A9): one tab per kind of voucher, ahead of a voucher's own page.
	{ path: 'vouchers', pathMatch: 'full', redirectTo: 'vouchers/receipts' },
	...VOUCHER_LISTS.map((list) => ({
		path: `vouchers/${list}`,
		data: { list },
		loadComponent: () => import('./accounts-list-page').then((m) => m.AccountsListPage),
	})),
	{ path: 'keyed-late', loadComponent: () => import('./keyed-late-page').then((m) => m.KeyedLatePage) },
	{ path: 'overview', loadComponent: () => import('./accounts-overview').then((m) => m.AccountsOverviewPage) },
	// Accounts › Sales and purchases (Q8): tax invoices and purchase bills.
	{ path: 'sales-and-purchases', pathMatch: 'full', redirectTo: 'sales-and-purchases/taxInvoices' },
	...(['taxInvoices', 'purchaseBills'] as const).map((list) => ({
		path: `sales-and-purchases/${list}`,
		data: { list },
		loadComponent: () => import('./accounts-list-page').then((m) => m.AccountsListPage),
	})),
	{
		path: 'day-book',
		data: { list: 'dayBook' },
		loadComponent: () => import('./accounts-list-page').then((m) => m.AccountsListPage),
	},
	{
		path: 'vouchers/new',
		data: asks('accounts.post'),
		loadComponent: () => import('./voucher-form').then((m) => m.VoucherFormPage),
	},
	// Q3: journal vouchers saved as drafts, listed on the vouchers page's own Drafts tab (before `vouchers/:id`).
	{
		path: 'vouchers/drafts',
		data: { tab: 'drafts', ...asks('accounts.post') },
		loadComponent: () => import('./vouchers-list').then((m) => m.VouchersListPage),
	},
	// V-14: the entries dated before the books start (before `vouchers/:id`).
	{
		path: 'vouchers/before-books',
		loadComponent: () => import('./vouchers-before-books').then((m) => m.VouchersBeforeBooksPage),
	},
	// What was saved before the date rules on a day they refuse (before `vouchers/:id`).
	{
		path: 'vouchers/days-to-put-right',
		loadComponent: () => import('./old-days-page').then((m) => m.OldDaysPage),
	},
	{
		path: 'vouchers/drafts/:draftId',
		data: asks('accounts.post'),
		loadComponent: () => import('./voucher-form').then((m) => m.VoucherFormPage),
	},
	// E1: a posted voucher edited into its next version, in the same form.
	{
		path: 'vouchers/:id/edit',
		data: asks('accounts.post'),
		loadComponent: () => import('./voucher-form').then((m) => m.VoucherFormPage),
	},
	{ path: 'vouchers/:id', loadComponent: () => import('./voucher-view').then((m) => m.VoucherViewPage) },
	{ path: 'ledgers', loadComponent: () => import('./chart-of-accounts').then((m) => m.ChartOfAccountsPage) },
	{
		path: 'settlements',
		loadComponent: () => import('./settlements/settlements-page').then((m) => m.SettlementsPage),
	},
	// Split-charge brief MS1 (Q5 A): month-end shipping, charged against paid.
	{
		path: 'shipping',
		loadComponent: () => import('./delivery-bills/shipping-month-page').then((m) => m.ShippingMonthPage),
	},
	{ path: 'banks', loadComponent: () => import('./banks/banks-list').then((m) => m.BanksListPage) },
	{
		path: 'banks/new',
		data: asks('accounts.edit'),
		loadComponent: () => import('./banks/bank-form').then((m) => m.BankFormPage),
	},
	{
		path: 'banks/:id/edit',
		data: asks('accounts.edit'),
		loadComponent: () => import('./banks/bank-form').then((m) => m.BankFormPage),
	},
	{
		path: 'banks/matching-rules',
		loadComponent: () => import('./banks/matching-rules').then((m) => m.MatchingRulesPage),
	},
	{
		path: 'banks/:id/brs',
		loadComponent: () => import('./banks/brs-page').then((m) => m.BrsPage),
	},
	{
		path: 'banks/:id/reconcile',
		loadComponent: () => import('./banks/reconcile-page').then((m) => m.ReconcilePage),
	},
	{
		path: 'banks/:id/import',
		data: asks('accounts.edit'),
		loadComponent: () => import('./banks/statement-import').then((m) => m.StatementImportPage),
	},
	{ path: 'banks/:id', loadComponent: () => import('./banks/bank-page').then((m) => m.BankPage) },
	{ path: 'ledgers/:id', loadComponent: () => import('./ledger-statement').then((m) => m.LedgerStatementPage) },
	{ path: 'periods', loadComponent: () => import('./periods').then((m) => m.PeriodsPage) },
	{ path: 'year-close', loadComponent: () => import('./year-close-page').then((m) => m.YearClosePage) },
	{ path: 'import', loadComponent: () => import('./books-import-page').then((m) => m.BooksImportPage) },
	{ path: 'export', loadComponent: () => import('./books-export-page').then((m) => m.BooksExportPage) },
	// Accounts › GST returns (G3), a return prepared from the books (G4, G6, G8).
	{ path: 'gst/returns', loadComponent: () => import('./gst/gst-returns-page').then((m) => m.GstReturnsPage) },
	{ path: 'gst/returns/3b/:id', loadComponent: () => import('./gst/gstr3b-page').then((m) => m.Gstr3bPage) },
	{ path: 'gst/returns/:id', loadComponent: () => import('./gst/gstr1-page').then((m) => m.Gstr1Page) },
	// Input credit check: GSTR-2B against our purchases (G5).
	{ path: 'gst/2b', loadComponent: () => import('./gst/gstr2b-page').then((m) => m.Gstr2bPage) },
	// Brief 26 B11: input and output tax by month.
	{ path: 'gst/by-month', loadComponent: () => import('./gst/gst-by-month-page').then((m) => m.GstByMonthPage) },
	// GST reports (G7) and GSTR-9 against the books (G9).
	{ path: 'gst/reports', loadComponent: () => import('./gst/gst-reports-page').then((m) => m.GstReportsPage) },
	{ path: 'gst/annual', loadComponent: () => import('./gst/gstr9-page').then((m) => m.Gstr9Page) },
	// Reports (U1–U4) and the report builder (V1, V2).
	// Fixed assets (R1–R4).
	{ path: 'assets', loadComponent: () => import('./assets/assets-register').then((m) => m.AssetsRegisterPage) },
	{
		path: 'assets/depreciation',
		loadComponent: () => import('./assets/depreciation-page').then((m) => m.DepreciationPage),
	},
	// The month a depreciation voucher was posted for.
	{
		path: 'assets/depreciation/:month',
		loadComponent: () => import('./assets/depreciation-page').then((m) => m.DepreciationPage),
	},
	{ path: 'recurring', loadComponent: () => import('./assets/recurring-page').then((m) => m.RecurringPage) },
	{
		path: 'assets/new',
		data: asks('accounts.post'),
		loadComponent: () => import('./assets/asset-form').then((m) => m.AssetFormPage),
	},
	{ path: 'assets/:id', loadComponent: () => import('./assets/asset-form').then((m) => m.AssetFormPage) },
	// Brief 26 B3: TDS payable, challans and the TDS return's working.
	{ path: 'tds', loadComponent: () => import('./tds-payable-page').then((m) => m.TdsPayablePage) },
	{ path: 'reports', loadComponent: () => import('./reports/reports-library').then((m) => m.ReportsLibraryPage) },
	{
		path: 'reports/statement/:kind',
		loadComponent: () => import('./reports/statement-page').then((m) => m.StatementPage),
	},
	{
		path: 'reports/pl-by-location',
		loadComponent: () => import('./reports/pl-by-location-page').then((m) => m.PlByLocationPage),
	},
	{
		path: 'reports/trial-balance',
		loadComponent: () => import('./reports/trial-balance-page').then((m) => m.TrialBalancePage),
	},
	{ path: 'reports/ageing/:side', loadComponent: () => import('./reports/ageing-page').then((m) => m.AgeingPage) },
	{
		path: 'reports/customer-money',
		loadComponent: () => import('./reports/customer-money-page').then((m) => m.CustomerMoneyPage),
	},
	{
		path: 'reports/audit',
		data: asks('accounts.lock'),
		loadComponent: () => import('./reports/audit-page').then((m) => m.AuditPage),
	},
	{ path: 'reports/cash-flow', loadComponent: () => import('./reports/cash-flow-page').then((m) => m.CashFlowPage) },
	{ path: 'reports/ratios', loadComponent: () => import('./reports/cash-flow-page').then((m) => m.RatiosPage) },
	{
		path: 'reports/caro-stock',
		loadComponent: () => import('./reports/caro-stock-page').then((m) => m.CaroStockPage),
	},
	{
		path: 'reports/statutory-dues',
		loadComponent: () => import('./reports/statutory-dues-page').then((m) => m.StatutoryDuesPage),
	},
	{
		path: 'reports/form-3cd-quantities',
		loadComponent: () => import('./reports/form-3cd-page').then((m) => m.Form3cdPage),
	},
	{
		path: 'reports/cash-paid-over-limit',
		loadComponent: () => import('./reports/cash-paid-over-limit-page').then((m) => m.CashPaidOverLimitPage),
	},
	{
		path: 'reports/small-supplier-dues',
		loadComponent: () => import('./reports/small-supplier-dues-page').then((m) => m.SmallSupplierDuesPage),
	},
	{
		path: 'reports/new',
		loadComponent: () => import('./reports/report-builder-page').then((m) => m.ReportBuilderPage),
	},
	{
		path: 'reports/saved/:id',
		loadComponent: () => import('./reports/report-builder-page').then((m) => m.ReportBuilderPage),
	},
	{ path: 'invoices/:id', loadComponent: () => import('./invoice-view').then((m) => m.InvoiceViewPage) },
	{
		path: 'returns/:id',
		data: asks('order.index'),
		loadComponent: () => import('./return-page').then((m) => m.ReturnPage),
	},
	// A credit note and a refund voucher open with See the books or See orders, as their reads on the server do
	// (23 Dec 2026): the person who took the return follows its money without the books.
	{
		path: 'credit-notes/:id',
		data: asks(['accounts.index', 'order.index']),
		loadComponent: () => import('./credit-note-page').then((m) => m.CreditNotePage),
	},
	{
		path: 'refund-vouchers/:id',
		data: asks(['accounts.index', 'order.index']),
		loadComponent: () => import('./refund-voucher-page').then((m) => m.RefundVoucherPage),
	},
	// The lists are tabs of Accounts › Vouchers now (A6, A7).
	{ path: 'self-invoices', pathMatch: 'full', redirectTo: 'vouchers/selfInvoices' },
	{ path: 'payment-vouchers', pathMatch: 'full', redirectTo: 'vouchers/paymentVouchers' },
	{
		path: 'self-invoices/new',
		data: asks('accounts.post'),
		loadComponent: () => import('./self-invoice-form').then((m) => m.SelfInvoiceFormPage),
	},
	{
		path: 'self-invoices/:id/edit',
		data: asks('accounts.post'),
		loadComponent: () => import('./self-invoice-form').then((m) => m.SelfInvoiceFormPage),
	},
	{ path: 'self-invoices/:id', loadComponent: () => import('./self-invoice-page').then((m) => m.SelfInvoicePage) },
	{
		path: 'payment-vouchers/:id',
		loadComponent: () => import('./payment-voucher-page').then((m) => m.PaymentVoucherPage),
	},
	// Accounts › Government corrections (E7b, approved 19 Dec 2026): the register and one correction.
	{
		path: 'gov-corrections',
		loadComponent: () => import('./gov-corrections/gov-corrections-list').then((m) => m.GovCorrectionsListPage),
	},
	{
		path: 'gov-corrections/:id',
		loadComponent: () => import('./gov-corrections/gov-correction-page').then((m) => m.GovCorrectionPage),
	},
] satisfies Routes;
