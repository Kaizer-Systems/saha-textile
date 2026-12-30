#!/usr/bin/env node
/**
 * Every refusal the API can send has words in the admin (in the shop, where a shopper reads it), in both languages. Every
 * folder of `apps/api/src` is read, so a new one is checked from its first refusal; a folder no entry of `SCREENS` covers is
 * a finding.
 *
 * These services refuse a step with a code (`accountsRefusal('bank_account_off')`), never a sentence; the screen turns
 * the code into a word key (`bank_problem_bank_account_off`). A code with no words reaches the person raw, or as
 * "That didn't go through", which tells them nothing. This check reads every code the services can throw and asks, for
 * the screen that shows it, whether the words are there:
 *
 *   no-words        a code with no words in en.json or bn.json under the key its screen builds
 *   not-listed      the screen keeps a list of the codes it has words for, and the code is not on it
 *   unreadable      a refusal whose code the check cannot read (a value typed as plain text with no entry in `ELSEWHERE`)
 *   no-screen       a file no entry of `SCREENS` covers
 *   not-sent        a code thrown as plain text (`new NotFoundException('voucher_not_found')`) or as a bare
 *                   `{ code: 'voucher_not_found' }`: the API answers it with its general sentence, so the screen never
 *                   learns the code
 *
 * How a code is read. TypeScript's own type checker gives the type of the code handed to `accountsRefusal`,
 * `codedRefusal` or `refusalIssue`, or to a helper that passes its parameter on to them (`refuse('…')`), or the `code`
 * of its parameter (`refuseProblem(problem)`), so a code that comes out of a function whose return type lists its
 * answers is read as well, each part of a template text included. A code made of
 * plain text that another file decides (an error a core function throws) is looked up in `ELSEWHERE`, which names that
 * function: its own texts are read, so a code added there is checked too. The codes of the request checks
 * (`message: 'settlement_store_needed'` in `packages/contracts`) are read from the files a screen's entry names.
 *
 *   pnpm check:refusal-words                      exits 1 on any finding (in `pnpm lint`)
 *   node scripts/check-refusal-words.mjs --list   every code read: file, function, code, word key
 *
 * No build is needed: the workspace's packages are read from source.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ts = createRequire(join(ROOT, 'package.json'))('typescript');

const API = 'apps/api/src';
const CORE = 'packages/core-domain/src';
const CONTRACTS = 'packages/contracts/src';
const ADMIN = 'apps/admin/src/app';
const SHOP = 'apps/storefront/src/app';
export const WORDS = ['apps/admin/public/assets/i18n/en.json', 'apps/admin/public/assets/i18n/bn.json'];
/** The shop's own words, for the refusals a shopper reads. */
export const SHOP_WORDS = ['apps/storefront/public/assets/i18n/en.json', 'apps/storefront/public/assets/i18n/bn.json'];
const MAKERS = new Set(['accountsRefusal', 'codedRefusal', 'refusalIssue']);

/**
 * Which screen shows a file's refusals, and the word key it builds. The first entry that fits is used. `by`: only what
 * these functions of the file throw (a document's undo shows its refusals in its own pop-up). `strip`: text the screen
 * takes off the code first. `also`: the prefix the screen tries when its own has no words for a code. `listed`: the
 * screen's own list of the codes it has words for (file, name). `named`: the screen's own map of the codes whose key is
 * not built from the prefix (file, name). `papers`: the screen says a code of an order's papers (its tax invoice, returns,
 * credit notes, refunds and disputes) as every order page does (`paperKey`). `contracts`: request checks the same screen
 * shows, by the start of their code. `words`: the word files the screen reads, when they are not the admin's. `without`:
 * the codes the screen answers with more than one line of words, or with none, each entry saying how.
 */
export const SCREENS = [
	// `orderProblem` (core/orders/order-refusal.ts) on every page and pop-up of an order; the pop-ups that ask for a
	// payment, switch an order to ₹ or close an open one give it their own prefix, and taking a receipt back is an undo.
	{ file: 'admin-orders/receipt-undo.service.ts', prefix: 'undo_problem_' },
	{ file: 'admin-orders/rupee-order.service.ts', prefix: 'ord_rupees_problem_' },
	{
		file: 'admin-orders/payment-requests.service.ts',
		by: ['ask', 'beingMade', 'noLongerDue'],
		prefix: 'ord_request_problem_',
		also: 'ord_problem_',
		named: [`${ADMIN}/core/orders/order-refusal.ts`, 'ORDER_NAMED'],
	},
	{
		file: 'admin-orders/open-orders.service.ts',
		by: ['close'],
		prefix: 'ord_close_problem_',
		also: 'ord_problem_',
		named: [`${ADMIN}/core/orders/order-refusal.ts`, 'ORDER_NAMED'],
	},
	{
		file: 'admin-orders/',
		prefix: 'ord_problem_',
		named: [`${ADMIN}/core/orders/order-refusal.ts`, 'ORDER_NAMED'],
	},
	{
		file: 'date-rules/',
		prefix: 'date_refused_',
		strip: /^date_/,
		named: [`${ADMIN}/core/date-rules/date-refusal.ts`, 'DATE_NAMED'],
	},
	// The same on the pages of an order's papers; the pop-up that reverses a credit note's refund says its own first, and
	// what an undone gift card gives back is asked for on the card's page.
	{
		file: 'returns/refund-vouchers.service.ts',
		by: ['giftCardParts'],
		prefix: 'gc_refusal_',
		named: [`${ADMIN}/core/gift-cards/gift-card-refusal.ts`, 'GIFT_CARD_NAMED'],
	},
	{
		file: 'returns/returns.service.ts',
		by: ['undoRefund'],
		prefix: 'cn_undo_problem_',
		papers: true,
	},
	...['returns/', 'disputes/', 'invoicing/', 'documents/order-documents.controller.ts'].map((file) => ({
		file,
		prefix: 'ord_problem_',
		named: [`${ADMIN}/core/orders/order-refusal.ts`, 'ORDER_NAMED'],
		papers: true,
	})),
	// Settings › Document formats: what a layout's own check finds is listed above the page (`LAYOUT_PROBLEMS`), any other
	// refusal is said as `DOCUMENT_FORMATS_PAGES` (core/accounts/page-refusals.ts) says it.
	{
		file: 'documents/document-formats.service.ts',
		by: ['check'],
		prefix: 'docf_problem_',
		listed: [`${ADMIN}/features/setting/document-formats/format-builder/format-builder.ts`, 'LAYOUT_PROBLEMS'],
	},
	{
		file: 'documents/',
		prefix: 'docf_problem_',
		named: [`${ADMIN}/core/accounts/page-refusals.ts`, 'DOCUMENT_FORMATS_NAMED'],
	},
	// Settings › Mailboxes and the Inbox (`MAILBOXES_PAGES`). A label or a conversation the page itself forgot to send is
	// no refusal a person meets, and the contact form's links are the shop's.
	{
		file: 'mailboxes/',
		prefix: 'mbx_problem_',
		named: [`${ADMIN}/core/accounts/page-refusals.ts`, 'MAILBOXES_NAMED'],
		contracts: { files: ['mailbox.ts'], start: /^(label_name_|criteria_|action_|message_|end_before_)/ },
	},
	{ file: 'banks/settlements.service.ts', by: ['undo', 'refuseFeeInvoiced', 'get'], prefix: 'undo_problem_' },
	{
		file: 'banks/settlements.service.ts',
		prefix: 'stl_problem_',
		contracts: { files: ['settlements.ts'], start: /^settlement_/ },
	},
	{
		file: 'banks/',
		prefix: 'bank_problem_',
		named: [`${ADMIN}/features/accounts/banks/bank-form.ts`, 'BANK_WORDS'],
		listed: [`${ADMIN}/features/accounts/banks/bank-form.ts`, 'BANK_CODES'],
		contracts: { files: ['bank.ts', 'bank-reconcile.ts', 'bank-statement.ts'], start: /^bank_/ },
	},
	{
		file: 'cash/',
		prefix: 'cash_problem_',
		named: [`${ADMIN}/core/cash/cash-refusal.ts`, 'CASH_NAMED'],
		listed: [`${ADMIN}/core/cash/cash-refusal.ts`, 'CASH_CODES'],
	},
	// `setOffProblem` (features/business/business-setoff-words.ts): a set-off between a business's two accounts.
	{ file: 'business-set-off/business-set-off.service.ts', by: ['refuseHeld'], prefix: 'undo_problem_' },
	{
		file: 'business-set-off/',
		prefix: 'biz_',
		contracts: { files: ['business.ts'], start: /^setoff_/ },
	},
	// `openingProblem` (features/business/opening-words.ts): opening balances and money paid ahead.
	{ file: 'party-openings/party-openings.service.ts', by: ['keepImport'], prefix: 'import_problem_' },
	{ file: 'party-openings/', prefix: 'po_problem_' },
	{ file: 'gst/gst-set-off.service.ts', by: ['undo'], prefix: 'undo_problem_' },
	{
		file: 'gst/',
		prefix: 'gst_problem_',
		strip: /^gst_/,
		listed: [`${ADMIN}/features/accounts/gst/gst-returns-page.ts`, 'GST_PROBLEMS'],
	},
	{ file: 'ledger/tds.service.ts', by: ['undoChallan'], prefix: 'undo_problem_' },
	{ file: 'ledger/tds.service.ts', prefix: 'tds_problem_' },
	{ file: 'ledger/tds-filing.service.ts', prefix: 'tds_problem_' },
	// Signing off asks for its reason in the purchases' own window (`ReasonPopup`), which says why it was refused.
	{ file: 'ledger/old-days.ts', prefix: 'pur_problem_' },
	{ file: 'ledger/books-import.ts', prefix: 'import_problem_' },
	{ file: 'ledger/year-close.ts', prefix: 'year_close_problem_' },
	{ file: 'ledger/year-end-stock.ts', prefix: 'year_close_problem_' },
	{ file: 'ledger/convert.ts', prefix: 'cv_problem_' },
	{ file: 'ledger/roles.ts', prefix: 'ar_problem_' },
	{ file: 'ledger/template-updates.ts', prefix: 'at_problem_' },
	{ file: 'ledger/report-preview.ts', prefix: 'at_problem_' },
	{ file: 'ledger/accounts-prints.ts', prefix: 'al_problem_' },
	// Marking a return filed and taking a filing back are asked on the GST pages.
	{
		file: 'ledger/ledger.service.ts',
		by: ['markFiled'],
		prefix: 'gst_problem_',
		strip: /^gst_/,
		listed: [`${ADMIN}/features/accounts/gst/gst-returns-page.ts`, 'GST_PROBLEMS'],
	},
	{ file: 'ledger/ledger.service.ts', by: ['takeBackFiling', 'reverseForDocument'], prefix: 'undo_problem_' },
	{
		file: 'ledger/ledger.service.ts',
		by: ['lockPeriods'],
		prefix: 'accounts_reopen_',
		named: [`${ADMIN}/features/accounts/periods.ts`, 'LOCK_REFUSALS'],
	},
	{
		file: 'ledger/books-catch-up.ts',
		prefix: 'cu_',
		named: [`${ADMIN}/features/accounts/catch-up-card.ts`, 'CATCH_UP_WORDS'],
	},
	{
		file: 'ledger/money-landing.ts',
		prefix: 'ml_',
		named: [`${ADMIN}/features/accounts/money-landing-card.ts`, 'LANDING_WORDS'],
	},
	// Vouchers, drafts, the chart of accounts and a document's lock (`ledgerRefusal` in the admin).
	{
		file: 'ledger/',
		prefix: 'accounts_refused_',
		named: [`${ADMIN}/core/accounts/books-refusal.ts`, 'LEDGER_REFUSALS'],
	},
	// The shop: the gift card page, "Add a gift card" with the card's own link, and paying with cards at checkout.
	{
		file: 'gift-cards/gift-card-catalogue.service.ts',
		by: ['price', 'checkMobile', 'rupeesOf'],
		prefix: 'gc_refusal_',
		words: SHOP_WORDS,
	},
	{
		file: 'gift-cards/gift-cards.service.ts',
		by: ['add', 'wrong', 'linkView'],
		prefix: 'gc_add_',
		words: SHOP_WORDS,
	},
	{ file: 'gift-cards/gift-card-pictures.service.ts', by: ['opened'], prefix: 'gc_add_', words: SHOP_WORDS },
	{
		file: 'gift-cards/gift-cards.service.ts',
		by: ['take'],
		prefix: 'chk_gc_',
		strip: /^gift_card_/,
		words: SHOP_WORDS,
	},
	// Money given back to a card is taken off it again only while a credit note's refund is reversed.
	{
		file: 'gift-cards/gift-cards.service.ts',
		by: ['takeBackRefund', 'takeBackPromo'],
		prefix: 'cn_undo_problem_',
		papers: true,
	},
	// `giftCardRefusal` (core/gift-cards/gift-card-refusal.ts) on the admin's gift card pages.
	{
		file: 'gift-cards/gift-card-pictures.service.ts',
		by: ['artSave'],
		prefix: 'gc_refusal_',
		named: [`${ADMIN}/core/gift-cards/gift-card-refusal.ts`, 'PICTURE_NAMED'],
	},
	{
		file: 'gift-cards/',
		prefix: 'gc_refusal_',
		named: [`${ADMIN}/core/gift-cards/gift-card-refusal.ts`, 'GIFT_CARD_NAMED'],
		contracts: { files: ['gift-cards.ts'], start: /^gift_card_(hundreds|min_|chip_|season_|occasion_)/ },
	},
	// `payrollRefusal` (features/payroll/payroll-format.ts) on every payroll page, and the worklist's answers.
	{ file: 'payroll/payroll-advances.service.ts', by: ['undo'], prefix: 'undo_problem_' },
	{ file: 'payroll/payroll.service.ts', by: ['undoBonus', 'undoPosting'], prefix: 'undo_problem_' },
	{ file: 'payroll/statutory-payments.ts', by: ['undoPayment'], prefix: 'undo_problem_' },
	{
		file: 'payroll/',
		prefix: 'payroll_problem_',
		contracts: { files: ['payroll.ts', 'attendance-calendars.ts', 'leave-requests.ts'], start: /_/ },
	},
	// Settings › Document numbering (its page keeps a list); a number refused while a document is posted is the books' to
	// say, on whatever page posts it.
	{
		file: 'orders-setup/order-settings.service.ts',
		by: ['administratorOnly', 'saveNumbering', 'confirmOpening', 'setOpeningNumber'],
		prefix: 'doc_numbering_err_',
		listed: [`${ADMIN}/core/orders/numbering.gateway.ts`, 'KNOWN_REFUSALS'],
	},
	// The paper invoice books beside the number series, and a book's leaves (`pageProblem`, core/accounts/page-refusals.ts).
	{
		file: 'orders-setup/paper-books.service.ts',
		prefix: 'pbk_problem_',
		named: [`${ADMIN}/core/accounts/page-refusals.ts`, 'PAPER_BOOKS_NAMED'],
		contracts: { files: ['paper-book.ts'], start: /^(prefix|leaf)_/ },
	},
	// `pageProblem` (core/accounts/page-refusals.ts) on the pages of businesses, price zones, coupons and order settings.
	{
		file: 'orders-setup/',
		prefix: 'setup_problem_',
		also: 'pur_problem_',
		named: [`${ADMIN}/core/accounts/page-refusals.ts`, 'SETUP_NAMED'],
	},
	// A record that isn't there or belongs to a location the person doesn't have: `placedRecordKey` on any screen without
	// words of its own.
	{
		file: 'locations/place-resolvers.ts',
		prefix: 'location_problem_',
		named: [`${ADMIN}/shared/util/place-refusal.ts`, 'PLACED_RECORD_WORDS'],
	},
	{
		file: 'locations/',
		prefix: 'location_problem_',
		named: [`${ADMIN}/core/accounts/page-refusals.ts`, 'LOCATIONS_NAMED'],
	},
	{ file: 'insights/insights-report-sources.ts', prefix: 'report_problem_' },
	{ file: 'insights/', prefix: 'ins_problem_', named: [`${ADMIN}/core/accounts/page-refusals.ts`, 'INSIGHTS_NAMED'] },
	{
		file: 'page-builder/',
		prefix: 'pb_refused_',
		named: [`${ADMIN}/core/accounts/page-refusals.ts`, 'PAGE_BUILDER_NAMED'],
	},
	{
		file: 'stock-out-notes/',
		prefix: 'sn_problem_',
		named: [`${ADMIN}/features/order/details/order-stock-out-notes.ts`, 'NOTE_ERRORS'],
		papers: true,
	},
	{ file: 'accounts-templates/', prefix: 'at_problem_' },
	// The asset register (`assetProblem`), its undos (`askUndo`), and an asset taken out with the bill that bought it.
	{ file: 'assets/asset-undo.service.ts', prefix: 'undo_problem_' },
	{ file: 'assets/assets.service.ts', by: ['undoDay', 'undoDisposal'], prefix: 'undo_problem_' },
	{
		file: 'assets/assets.service.ts',
		by: ['cancelWithBill'],
		prefix: 'eb_problem_',
		named: [`${ADMIN}/core/purchasing/purchase-refusal.ts`, 'PURCHASE_NAMED'],
	},
	{ file: 'assets/recurring.service.ts', prefix: 'recurring_problem_' },
	{ file: 'assets/', prefix: 'assets_problem_' },
	{
		file: 'reports/',
		prefix: 'report_problem_',
		named: [`${ADMIN}/core/accounts/page-refusals.ts`, 'REPORTS_NAMED'],
	},
	// Products › Tags: the pop-up of a tag still in use, which names the sale, launch or coupon that uses it.
	{ file: 'catalog/product-tags.service.ts', by: ['inUse'], prefix: '', strip: /^product_/ },
	{
		file: 'catalog/search-terms.service.ts',
		prefix: 'search_word_',
		named: [`${ADMIN}/features/search-term/form-search-term/form-search-term.ts`, 'SAVE_REFUSALS'],
	},
	{ file: 'catalog/catalog-search.controller.ts', prefix: '', words: SHOP_WORDS },
	// The save of a set (`setRefusalKey` in core/catalog/set-refusal.ts), said by the admin's one toast.
	{ file: 'catalog/', prefix: 'prod_problem_', contracts: { files: ['product-bundle.ts'], start: /^bundle_/ } },
	// Export ▾ on every list (`exportRefusal`).
	{
		file: 'exports/',
		prefix: 'export_problem_',
		named: [`${ADMIN}/shared/ui/export-menu/export-source.ts`, 'EXPORT_NAMED'],
		contracts: { files: ['exports.ts'], start: /^export_/ },
	},
	// `transferProblem` (core/transfers/transfers.gateway.ts), and the till's `counterProblemKey`, which says a refusal
	// of the cash box or its day's sheet as the cash screens do.
	{
		file: 'transfers/',
		prefix: 'tr_problem_',
		named: [`${ADMIN}/core/transfers/transfers.gateway.ts`, 'TRANSFER_NAMED'],
		listed: [`${ADMIN}/core/transfers/transfers.gateway.ts`, 'TRANSFER_CODES'],
	},
	// A leaf of a paper book, refused at the till in the words of the book's own page (`counterProblem`).
	{
		file: 'counter/counter-sales.service.ts',
		by: ['onPaper'],
		prefix: 'pbk_problem_',
		named: [`${ADMIN}/core/accounts/page-refusals.ts`, 'PAPER_BOOKS_NAMED'],
	},
	{
		file: 'counter/',
		prefix: 'counter_problem_',
		also: 'cash_problem_',
		named: [`${ADMIN}/core/counter/counter-refusal.ts`, 'COUNTER_NAMED'],
		listed: [`${ADMIN}/core/counter/counter-refusal.ts`, 'COUNTER_CODES'],
	},
	// The undo's own pop-up (`askUndo`): a supplier's credit note, a set-off, a prepaid use, a matched fee invoice.
	...['undoCreditNote', 'undoSetOff', 'undoUse', 'unmatch'].map((by) => ({
		file: 'expense-bills/',
		by: [by],
		prefix: 'undo_problem_',
	})),
	{ file: 'expense-bills/fee-invoices.ts', prefix: 'accounts_problem_' },
	{
		file: 'expense-bills/',
		prefix: 'eb_problem_',
		also: 'pur_problem_',
		named: [`${ADMIN}/core/purchasing/purchase-refusal.ts`, 'PURCHASE_NAMED'],
	},
	{
		file: 'self-invoices/',
		prefix: 'si_problem_',
		also: 'pur_problem_',
		named: [`${ADMIN}/core/purchasing/purchase-refusal.ts`, 'PURCHASE_NAMED'],
	},
	// `purchaseRefusal` (core/purchasing/purchase-refusal.ts) on every purchases and stock page; the pop-ups that undo a
	// step give it their own prefix.
	// Settings › Company, where the books' start is moved.
	{
		file: 'purchasing/opening-stock-days.ts',
		by: ['refuseMove'],
		prefix: 'co_problem_',
		listed: [`${ADMIN}/features/setting/company/company-profile.ts`, 'COMPANY_REFUSALS'],
	},
	{ file: 'purchasing/purchase-return-undo.service.ts', prefix: 'pr_problem_' },
	{ file: 'purchasing/purchase-return-write-off.service.ts', prefix: 'pr_problem_' },
	{ file: 'purchasing/stock-adjustment-pages.ts', prefix: 'sa_problem_' },
	{ file: 'purchasing/stock-count-undo.service.ts', prefix: 'count_problem_' },
	{
		file: 'purchasing/',
		prefix: 'pur_problem_',
		named: [`${ADMIN}/core/purchasing/purchase-refusal.ts`, 'PURCHASE_NAMED'],
		contracts: { files: ['inventory.ts', 'purchasing.ts'], start: /_/ },
	},
	// Users, Roles and an invitation (`refusalKey` in core/admin-users/refusals.ts); Settings › Notifications.
	...['admin/admin-users.service.ts', 'admin/roles.service.ts', 'auth/admin-invite.service.ts'].map((file) => ({
		file,
		prefix: 'ur_refused_',
		listed: [`${ADMIN}/core/admin-users/refusals.ts`, 'USER_ROLE_REFUSALS'],
	})),
	{
		file: 'admin/admin-notifications.service.ts',
		prefix: 'ntpl_',
		named: [`${ADMIN}/features/setting/notification-settings/notification-settings.ts`, 'SWITCH_REFUSALS'],
	},
	// `commissionProblemKey` (core/commission/commission.gateway.ts); what a payroll run finds changed is said there.
	{ file: 'commission/commission-payroll.service.ts', prefix: 'payroll_problem_' },
	{
		file: 'commission/',
		prefix: 'scm_err_',
		named: [`${ADMIN}/core/commission/commission.gateway.ts`, 'COMMISSION_PROBLEMS'],
	},
	// A save over someone else's (`staleSaveText`), and a saved setting nobody can read, said the same on every screen.
	{ file: 'common/coded-refusal.ts', prefix: 'ship_err_' },
	{
		file: 'common/http-exception.filter.ts',
		prefix: '',
		named: [`${ADMIN}/data-access/services/error.service.ts`, 'CODED_WORDS'],
	},
	// Settings › Company, its registrations and its features; the policy of the asset register; the books brought in.
	{ file: 'company/company.service.ts', by: ['startBooksFor'], prefix: 'import_problem_' },
	{ file: 'company/company.service.ts', by: ['saveAssetFirstMonth'], prefix: 'assets_problem_' },
	{
		file: 'company/company.service.ts',
		by: ['saveRegistration'],
		prefix: 'co_problem_',
		listed: [`${ADMIN}/features/setting/company/gst-registrations.ts`, 'REGISTRATION_REFUSALS'],
	},
	{
		file: 'company/company.service.ts',
		by: ['saveFeatures'],
		prefix: 'co_problem_',
		listed: [`${ADMIN}/features/setting/company/feature-switches.ts`, 'FEATURE_REFUSALS'],
	},
	{
		file: 'company/',
		prefix: 'co_problem_',
		listed: [`${ADMIN}/features/setting/company/company-profile.ts`, 'COMPANY_REFUSALS'],
	},
	{
		file: 'countries/',
		prefix: 'cno_error_',
		named: [`${ADMIN}/features/setting/countries-not-offered/countries-not-offered.ts`, 'REFUSAL_KEYS'],
	},
	{
		file: 'delivery-bills/',
		prefix: 'bp_problem_',
		named: [`${ADMIN}/features/accounts/delivery-bills/delivery-words.ts`, 'DELIVERY_NAMED'],
	},
	// Settings › E-invoice and e-way bills says a code by itself; the actions of an e-way bill say why one is closed by
	// its reason, and anything else by its code.
	{
		file: 'edocs/ewb-actions.service.ts',
		by: ['open'],
		prefix: 'ewb_why_',
		strip: /^ewb_[a-zA-Z]+_closed:/,
		also: 'ewb_problem_',
	},
	{
		file: 'edocs/ewb-actions.service.ts',
		prefix: 'ewb_problem_',
		named: [`${ADMIN}/shared/ui/ewb-actions/ewb-actions.ts`, 'EWB_NAMED'],
	},
	{ file: 'edocs/', prefix: '' },
	{
		file: 'events/offer-sms-hours.service.ts',
		prefix: 'sms_hours_problem_',
		listed: [`${ADMIN}/features/setting/offer-sms-hours/hours-words.ts`, 'REFUSALS'],
	},
	{
		file: 'events/',
		prefix: 'event_problem_',
		named: [`${ADMIN}/features/event/form-event/form-event.ts`, 'EVENT_NAMED'],
	},
	{ file: 'fx/', prefix: 'fx_err_', listed: [`${ADMIN}/features/currency/currency.ts`, 'FX_REFUSALS'] },
	{ file: 'gov-corrections/', prefix: 'govc_problem_' },
	// The Release Console reads these routes; a job it names that no server runs is a job it no longer lists.
	{ file: 'ops/', prefix: '', without: ['timed_job_not_found'] },
	{ file: 'payment-methods/', prefix: 'pm_refused_' },
	// The order page's Ships from card, and Settings › Order routing.
	{ file: 'routing/order-routing.service.ts', prefix: 'ships_from_' },
	{
		file: 'routing/order-ships-from.service.ts',
		by: ['order'],
		prefix: 'ord_problem_',
		named: [`${ADMIN}/core/orders/order-refusal.ts`, 'ORDER_NAMED'],
	},
	{
		file: 'routing/',
		prefix: 'ships_from_',
		named: [`${ADMIN}/features/order/details/order-ships-from.ts`, 'ERRORS'],
	},
	{
		file: 'shipping/',
		prefix: 'ship_err_',
		listed: [`${ADMIN}/core/shipping/shipping.gateway.ts`, 'KNOWN_PROBLEMS'],
	},
	// The shop's checkout and its pay page. A price that is refused says why; another order of the shopper that holds the
	// piece, the coupon or the balance is named.
	{
		file: 'shop-checkout/shop-checkout.service.ts',
		by: ['build', 'address', 'refusal'],
		prefix: 'chk_',
		words: SHOP_WORDS,
		named: [`${SHOP}/features/shop/checkout/checkout.ts`, 'QUOTE_REFUSALS'],
		// Said beside the business details, by the rule they break (`buyerRefused`).
		without: ['buyer_gstin_abroad', 'buyer_tax_id_in_home_country', 'buyer_gstin_state_mismatch'],
	},
	{
		file: 'shop-checkout/',
		prefix: 'chk_',
		words: SHOP_WORDS,
		// Pay reads the bag and the price again, and says what is no longer so where it belongs: the reason Pay is off,
		// the line, the new amount (checkout-refusals.spec.ts). With nothing wrong any more, it asks to try again.
		without: [
			'attempt_missing',
			'checkout_amount_changed',
			'nothing_to_pay',
			'order_not_payable',
			'pay_blocked',
			'payment_not_started',
			'refund_voucher_not_made',
			'request_not_active',
			'wallet_balance_changed',
			'wallet_unavailable',
		],
	},
];

/**
 * Refusals whose code another file decides: where its codes are. `from`: `file#function`, whose returned, collected and
 * thrown texts are read. `codes`: a code thrown by a repository, which no function's type can show.
 */
export const ELSEWHERE = {
	'banks/reconcile.service.ts#saveRule': { from: [`${CORE}/bank/reconcile-rules.ts#ruleProblem`] },
	'cash/cash-moves.service.ts#decide': { from: [`${CORE}/cash/cash-moves.ts#moveApprovalProblem`] },
	'cash/cash.service.ts#counted': { from: [`${CORE}/cash/cash-rules.ts#countOf`] },
	'cash/cash.service.ts#settle': { from: [`${CORE}/cash/cash-rules.ts#settlementProblem`] },
	'disputes/payment-disputes.service.ts#landsBy': {
		from: [`${CORE}/ledger/money-postings.ts#bankLanding`],
	},
	'disputes/payment-disputes.service.ts#roleLedger': {
		prefix: 'voucher_problem:',
		from: [`${CORE}/ledger/roles.ts#resolveRole`],
	},
	'reports/report-builder.service.ts#run': { from: [`${CORE}/reports/report-engine.ts#specProblems`] },
	'reports/report-builder.service.ts#checkSpec': { from: [`${CORE}/reports/report-engine.ts#specProblems`] },
	'gov-corrections/gov-corrections.service.ts#record': {
		from: [`${CORE}/gov-corrections/gov-correction-rules.ts#correctionProblems`],
	},
	'gov-corrections/gov-corrections.service.ts#edit': {
		from: [`${CORE}/gov-corrections/gov-correction-rules.ts#correctionProblems`],
	},
	'gov-corrections/gov-corrections.service.ts#pay': {
		from: [`${CORE}/gov-corrections/gov-correction-rules.ts#paymentProblems`],
	},
	'gov-corrections/gov-corrections.service.ts#decide': {
		from: [`${CORE}/gov-corrections/gov-correction-rules.ts#decisionProblems`],
	},
	'gov-corrections/gov-corrections.service.ts#save': { codes: ['gov_correction_changed'] },
	'gst/gst-returns.service.ts#filedOutside': { from: [`${CORE}/ledger/gst-filing-order.ts#markFiledProblem`] },
	'gst/gst-returns.service.ts#step': { from: [`${CORE}/ledger/gst-filing-order.ts#markFiledProblem`] },
	'gst/gst-returns.service.ts#prepare': { from: [`${CORE}/ledger/gst-filing-order.ts#gstPeriodProblem`] },
	'gst/gst-annual.service.ts#note': { from: [`${CORE}/ledger/gst-filing-order.ts#gstPeriodProblem`] },
	'ledger/ledger.service.ts#byRole': { prefix: 'voucher_problem:', from: [`${CORE}/ledger/roles.ts#resolveRole`] },
	'ledger/ledger.service.ts#markFiled': { from: [`${CORE}/ledger/gst-filing-order.ts#markFiledProblem`] },
	'gst/gst-schemes.service.ts#gstr6': { from: [`${CORE}/gst/gst-schemes.ts#parseGstr6a`] },
	'gst/gstr2b.service.ts#import': { from: [`${CORE}/gst/gstr2b-rules.ts#parseGstr2b`] },
	'ledger/books-posting.ts#lands': {
		from: [`${CORE}/ledger/money-postings.ts#bankLanding`, `${CORE}/ledger/money-postings.ts#supplierPaymentFrom`],
	},
	'ledger/convert.ts#convert': { from: [`${CORE}/ledger/convert.ts#convertProblems`] },
	'ledger/year-close.ts#mayWork': { from: [`${CORE}/ledger/year-close.ts#yearRefusal`] },
	'gst/gst-returns.service.ts#outsideWork': {
		prefix: 'gst_filed_',
		from: [`${CORE}/gst/filed-outside.ts#creditUsed`],
	},
	'ledger/year-close.ts#postClosing': {
		prefix: 'profit_plan_',
		from: [`${CORE}/ledger/profit-share.ts#shareProfit`],
	},
	'ledger/money-landing.ts#save': { codes: ['money_landing_changed'] },
	'ledger/tds.service.ts#markIn26as': { codes: ['tds_receivable_unknown'] },
	'returns/refund-vouchers.service.ts#answer': { codes: ['refund_voucher_changed'] },
	'returns/returns.service.ts#deleteDraft': { codes: ['credit_note_not_draft'] },
	'self-invoices/self-invoices.service.ts#build': {
		from: [`${CORE}/invoicing/self-invoice-rules.ts#selfInvoiceProblems`],
	},
	'self-invoices/self-invoices.service.ts#pay': {
		from: [`${CORE}/invoicing/self-invoice-rules.ts#selfInvoicePaymentDayProblem`],
	},
	'self-invoices/self-invoices.service.ts#cancel': {
		from: [`${CORE}/invoicing/self-invoice-rules.ts#selfInvoiceCancelProblems`],
		codes: ['self_invoice_from_bill', 'self_invoice_set_off'],
	},
	'self-invoices/self-invoices.service.ts#cancelPaymentVoucher': {
		from: [`${CORE}/invoicing/self-invoice-rules.ts#paymentVoucherCancelProblems`],
		codes: ['payment_voucher_advance_used'],
	},
	...Object.fromEntries(
		['add', 'edit'].map((by) => [
			`payment-methods/payment-methods.service.ts#${by}`,
			{
				from: ['methodWriteRefusal', 'placeRefusal'].map(
					(name) => `${CORE}/payments/payment-methods.ts#${name}`,
				),
			},
		]),
	),
	'payroll/payroll-rules.service.ts#stillUsed': { from: [`${CORE}/payroll/rules-in-use.ts#rulesInUseCode`] },
};

/** Every `.ts` file of the API, tests left out. */
export function serviceFiles(root = ROOT) {
	const out = [];
	const walk = (dir) => {
		for (const name of readdirSync(join(root, dir)).sort()) {
			const path = `${dir}/${name}`;
			if (statSync(join(root, path)).isDirectory()) walk(path);
			else if (name.endsWith('.ts') && !/\.(test|spec|d)\.ts$/.test(name)) out.push(path);
		}
	};
	walk(API);
	return out;
}

/** The API's own compiler settings, with every workspace package read from its source. */
function programFor(root, files) {
	const config = ts.getParsedCommandLineOfConfigFile(
		join(root, 'apps/api/tsconfig.json'),
		{},
		{ ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined },
	);
	const paths = {};
	for (const name of readdirSync(join(root, 'packages'))) {
		const index = join(root, 'packages', name, 'src/index.ts');
		if (existsSync(index)) paths[`@saha-textile/${name}`] = [index];
	}
	const { rootDir: _rootDir, ...options } = config?.options ?? {};
	return ts.createProgram(
		files.map((file) => join(root, file)),
		{ ...options, noEmit: true, skipLibCheck: true, composite: false, incremental: false, paths },
	);
}

const parsed = new Map();
/** One file read on its own, with the parents the search below needs. */
function sourceOf(root, file) {
	const path = join(root, file);
	if (!parsed.has(path))
		parsed.set(path, ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true));
	return parsed.get(path);
}

const each = (node, visit) => {
	visit(node);
	ts.forEachChild(node, (child) => each(child, visit));
};

/** The texts an expression can be, as far as it is written out: a template's parts that aren't are `{}`. */
function textsOf(node) {
	if (!node) return [];
	if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
	if (ts.isTemplateExpression(node))
		return [node.head.text + node.templateSpans.map((span) => `{}${span.literal.text}`).join('')];
	if (ts.isConditionalExpression(node)) return [...textsOf(node.whenTrue), ...textsOf(node.whenFalse)];
	if (ts.isParenthesizedExpression(node)) return textsOf(node.expression);
	return [];
}

/** The codes one function gives: what it returns, adds to a list (`problems.push('…')`), refuses with or throws. */
export function codesGivenBy(place, root = ROOT) {
	const [file, name] = place.split('#');
	const source = sourceOf(root, file);
	const codes = [];
	each(source, (node) => {
		if (!ts.isFunctionDeclaration(node) || node.name?.text !== name) return;
		each(node, (inner) => {
			if (ts.isReturnStatement(inner)) codes.push(...textsOf(inner.expression));
			if (ts.isNewExpression(inner) && inner.expression.getText(source) === 'Error')
				codes.push(...textsOf(inner.arguments?.[0]));
			if (ts.isCallExpression(inner)) {
				const called = inner.expression.getText(source);
				if (/\.(push|add)$/.test(called) || called === 'refused') codes.push(...textsOf(inner.arguments[0]));
			}
		});
	});
	return codes;
}

/** Every refusal the files can throw: file (below `apps/api/src`), function, line, code (null when it can't be read). */
export function refusalsThrown(files = serviceFiles(), root = ROOT) {
	const program = programFor(root, files);
	const checker = program.getTypeChecker();
	const symbolOf = (node) => {
		const symbol = checker.getSymbolAtLocation(node);
		return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
	};
	const calledName = ({ expression }) =>
		ts.isPropertyAccessExpression(expression) ? expression.name : ts.isIdentifier(expression) ? expression : null;
	const symbolOfFunction = (fn) => {
		if (fn.name) return symbolOf(fn.name);
		const { parent } = fn;
		return parent && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)
			? symbolOf(parent.name)
			: undefined;
	};
	/** The parameter an identifier is: its function and its place among the parameters. */
	const parameterOf = (node) => {
		const declared = ts.isIdentifier(node) ? symbolOf(node)?.valueDeclaration : undefined;
		return declared && ts.isParameter(declared)
			? { fn: declared.parent, index: declared.parent.parameters.indexOf(declared) }
			: null;
	};

	const calls = [];
	for (const file of files) {
		const source = program.getSourceFile(join(root, file));
		each(source, (node) => {
			if (ts.isCallExpression(node)) calls.push({ file: file.slice(API.length + 1), source, call: node });
		});
	}
	// A helper that hands its own parameter on (`const refuse = (code) => new …(accountsRefusal(code))`) is read where
	// it is called.
	const helpers = new Map();
	const codeOf = (call) => {
		const name = calledName(call);
		if (!name) return undefined;
		const helper = MAKERS.has(name.text) ? { index: 0, member: null } : helpers.get(symbolOf(name));
		const node = helper && call.arguments[helper.index];
		return node ? { node, member: helper.member } : undefined;
	};
	// `{ node, member }`: the code itself, or the thing whose `member` is the code.
	const helperOf = ({ node, member }) => {
		const part = !member && ts.isPropertyAccessExpression(node) ? node.name.text : member;
		const parameter = parameterOf(part && !member ? node.expression : node);
		return parameter ? { index: parameter.index, member: part, symbol: symbolOfFunction(parameter.fn) } : null;
	};
	for (let grew = true; grew;) {
		grew = false;
		for (const { call } of calls) {
			const code = codeOf(call);
			const helper = code ? helperOf(code) : null;
			if (!helper?.symbol || helpers.has(helper.symbol)) continue;
			helpers.set(helper.symbol, { index: helper.index, member: helper.member });
			grew = true;
		}
	}

	const typed = (type) => {
		if (type.isUnion()) return type.types.flatMap(typed);
		if (type.isStringLiteral()) return [type.value];
		return type.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null) ? [] : [null];
	};
	const memberType = (node, member) => {
		const property = checker.getTypeAtLocation(node).getProperty(member);
		return property ? checker.getTypeOfSymbolAtLocation(property, node) : null;
	};
	const read = (node) => {
		if (ts.isParenthesizedExpression(node)) return read(node.expression);
		if (ts.isConditionalExpression(node)) return [...read(node.whenTrue), ...read(node.whenFalse)];
		if (!ts.isTemplateExpression(node)) return typed(checker.getTypeAtLocation(node));
		return node.templateSpans.reduce(
			(texts, span) => {
				const parts = typed(checker.getTypeAtLocation(span.expression));
				const words = parts.length && !parts.includes(null) ? parts : ['{}'];
				return texts.flatMap((text) => words.map((word) => text + word + span.literal.text));
			},
			[node.head.text],
		);
	};

	const found = [];
	for (const { file, source, call } of calls) {
		const code = codeOf(call);
		if (!code || helpers.has(helperOf(code)?.symbol)) continue;
		let fn = call.parent;
		while (fn && !(ts.isFunctionLike(fn) && symbolOfFunction(fn))) fn = fn.parent;
		const by = fn ? symbolOfFunction(fn).name : '';
		const line = source.getLineAndCharacterOfPosition(call.getStart(source)).line + 1;
		const type = code.member ? memberType(code.node, code.member) : null;
		const codes = code.member ? (type ? typed(type) : [null]) : read(code.node);
		for (const one of new Set(codes)) found.push({ file, by, line, code: one, text: code.node.getText(source) });
	}
	return found;
}

/** What an exception is given: its text, or the `code` of a bare `{ code: '…' }`. */
function thrownText(node) {
	const code =
		node && ts.isObjectLiteralExpression(node) ? node.properties.find((p) => p.name?.text === 'code') : null;
	return textsOf(code ? code.initializer : node);
}

/**
 * The codes thrown as plain text or as a bare `{ code }`, which never leave the API: `HttpExceptionFilter` sends only a
 * refusal's issues.
 */
export function plainCodes(files = serviceFiles(), root = ROOT) {
	return files.flatMap((file) => {
		const source = sourceOf(root, file);
		const found = [];
		each(source, (node) => {
			if (!ts.isNewExpression(node) || !/Exception$/.test(node.expression.getText(source))) return;
			for (const code of thrownText(node.arguments?.[0]))
				if (/^[a-z0-9]+(_[a-z0-9]+)+(:|$)/.test(code))
					found.push({
						file: file.slice(API.length + 1),
						by: '',
						line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
						code,
						key: null,
						problem: 'not-sent',
					});
		});
		return found;
	});
}

/** A code with a part the check can't read: all of it, or what comes before its value. */
const isOpen = (code) => code === null || /^(voucher_problem:)?[^:]*\{\}/.test(code);

/** A refusal with its code read elsewhere put in place of the one this file can't show. */
export function resolved(refusal, root = ROOT, elsewhere = ELSEWHERE) {
	if (!isOpen(refusal.code)) return [refusal];
	const entry = elsewhere[`${refusal.file}#${refusal.by}`];
	if (!entry) return [refusal];
	const codes = [...(entry.codes ?? []), ...(entry.from ?? []).flatMap((place) => codesGivenBy(place, root))];
	return codes.map((code) => ({ ...refusal, code: (entry.prefix ?? '') + code }));
}

/** The cash limits and an empty cash box: refusals of the books whose words name the figures sent with them. */
const BOOKS_NAMED = {
	cash_receipt_over_limit: 'books_cash_over_limit',
	cash_payment_over_limit: 'books_cash_payment_over_limit',
	cash_exception_not_offered: 'books_cash_exception_not_offered',
	payment_needs_a_cash_ledger: 'books_payment_needs_a_cash_ledger',
	payment_needs_a_bank_ledger: 'books_payment_needs_a_bank_ledger',
	payment_choose_bank_ledger: 'books_payment_choose_bank_ledger',
	cash_box_below_zero: 'cash_problem_cash_box_below_zero',
	cash_sheet_shut: 'books_cash_sheet_shut_out',
	cash_sheet_shut_ask: 'books_cash_sheet_shut_ask_out',
	number_already_issued: 'doc_numbering_err_number_already_issued',
	number_year_unknown: 'doc_numbering_err_number_year_unknown',
	numbering_settings_unreadable: 'doc_numbering_err_numbering_settings_unreadable',
	series_full: 'doc_numbering_err_series_full',
};

/** The words the books' own refusals have on every screen (`booksRefusalKey` in the admin's `books-refusal.ts`). */
function booksKey(code) {
	const role = /^voucher_problem:role_(not_mapped|ambiguous)(:|$)/.exec(code);
	if (role) return `books_role_${role[1]}`;
	const voucher = /^voucher_problem:([a-z_]+)$/.exec(code);
	if (voucher) return `accounts_problem_${voucher[1]}`;
	const landing = /^money_lands_not_set:([a-z_]+)$/.exec(code);
	if (landing) return `books_no_bank_${landing[1]}`;
	if (code === 'books_need_a_location') return code;
	return BOOKS_NAMED[code] ?? null;
}

/**
 * The words an order's pages have for a code of its papers (`invoiceProblemKey`, `returnProblemKey` and `refundProblemKey`
 * in the admin, asked by `orderWords`).
 */
function paperKey(code) {
	// A piece's SKU stands behind the reason, joined to it where the service adds it only when it knows one.
	const [name, reason] = code.replace(/\{\}/g, '').split(':');
	if (name === 'invoice_problem') return `inv_problem_${reason}`;
	if (name === 'credit_note_problem') return `ret_problem_${reason}`;
	if (name === 'credit_note_refund_undo_refused') return `cn_undo_problem_${reason}`;
	if (/^(return|credit_note|payment_dispute|paypal_refund)_/.test(name)) return `ret_problem_${name}`;
	return /^(nothing_to_refund$|refund_|set_off_)/.test(name) ? `rf_problem_${name}` : null;
}

/** The entry of `SCREENS` a refusal is shown by. */
const screenOf = ({ file, by }, screens) =>
	screens.find((screen) => file.startsWith(screen.file) && (!screen.by || screen.by.includes(by)));

/** What one constant of an admin file is given. */
function constantOf([file, name], root) {
	const source = sourceOf(root, file);
	let value = null;
	each(source, (node) => {
		if (ts.isVariableDeclaration(node) && node.name.getText(source) === name) value = node.initializer ?? null;
	});
	if (!value) throw new Error(`check-refusal-words: ${file} has no ${name}`);
	return value;
}

/** The codes a screen's own list holds: the texts of `const NAME = new Set([…])`. */
export function listedCodes(place, root = ROOT) {
	const codes = new Set();
	each(constantOf(place, root), (inner) => ts.isStringLiteral(inner) && codes.add(inner.text));
	return codes;
}

/** A screen's own map of codes to word keys: `const NAME = { code: 'key' }`. */
export function namedKeys(place, root = ROOT) {
	const value = constantOf(place, root);
	const pairs = ts.isObjectLiteralExpression(value) ? value.properties.filter(ts.isPropertyAssignment) : [];
	return new Map(pairs.map(({ name, initializer }) => [name.text, textsOf(initializer)[0]]));
}

/** The request checks whose refusals a screen shows: the `message` texts of the contract files it names. */
function contractRefusals(screen, root) {
	return screen.contracts.files.flatMap((file) => {
		const refusals = [];
		const source = sourceOf(root, `${CONTRACTS}/${file}`);
		each(source, (node) => {
			if (!ts.isPropertyAssignment(node) || node.name.getText(source) !== 'message') return;
			for (const code of textsOf(node.initializer))
				if (screen.contracts.start.test(code))
					refusals.push({
						file: `${CONTRACTS}/${file}`,
						by: '',
						line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
						code,
						screen,
					});
		});
		return refusals;
	});
}

/** Each refusal with the word key its screen builds, and what is wrong with it. */
export function judge(refusals, { root = ROOT, screens = SCREENS, elsewhere = ELSEWHERE, words } = {}) {
	const wordsOf = (files) => files.map((file) => JSON.parse(readFileSync(join(root, file), 'utf8')));
	const said = words ?? wordsOf(WORDS);
	const ownWords = new Map(screens.filter((s) => s.words).map((s) => [s, wordsOf(s.words)]));
	const lists = new Map(screens.filter((s) => s.listed).map((s) => [s, listedCodes(s.listed, root)]));
	const maps = new Map(screens.filter((s) => s.named).map((s) => [s, namedKeys(s.named, root)]));
	const all = [
		...refusals.flatMap((refusal) => resolved(refusal, root, elsewhere)),
		...screens.filter((screen) => screen.contracts).flatMap((screen) => contractRefusals(screen, root)),
	];
	return all.map((refusal) => {
		const screen = refusal.screen ?? screenOf(refusal, screens);
		const at = { file: refusal.file, by: refusal.by, line: refusal.line, code: refusal.code };
		if (isOpen(refusal.code)) return { ...at, code: refusal.text, key: null, problem: 'unreadable' };
		if (!screen) return { ...at, key: null, problem: 'no-screen' };
		const inWords = (key) => (ownWords.get(screen) ?? said).every((language) => language[key]);
		// What follows a colon is a value (an amount, a period), put into the words or left out.
		const code = refusal.code.split(':')[0];
		if (screen.without?.includes(code)) return { ...at, key: null, problem: null };
		// A screen's own map may name a reason with its code (`counter_line_problem:out_of_stock`).
		const names = maps.get(screen);
		const named = names?.get(refusal.code.replace(/:\{\}$/, '')) ?? names?.get(code);
		const first = `${screen.prefix}${screen.strip ? code.replace(screen.strip, '') : code}`;
		const paper = screen.papers && !inWords(first) ? paperKey(refusal.code) : null;
		const own = named ?? paper ?? (screen.also && !inWords(first) ? `${screen.also}${code}` : first);
		// An undo has words of its own for a refusal of the books (`undo_problem_voucher_problem_period_locked`).
		const whole = `${screen.prefix}${(screen.strip ? refusal.code.replace(screen.strip, '') : refusal.code).replace(/:/g, '_')}`;
		const general = booksKey(refusal.code);
		const books = general !== own && (inWords(own) || inWords(whole)) ? null : general;
		const key = books ?? (inWords(own) ? own : inWords(whole) ? whole : own);
		if (!inWords(key)) return { ...at, key, problem: 'no-words', words: screen.words ?? WORDS };
		const listed = lists.get(screen);
		if (listed && !books && !named && own === first && !listed.has(code))
			return { ...at, key, problem: 'not-listed', list: `${screen.listed[1]} in ${screen.listed[0]}` };
		return { ...at, key, problem: null };
	});
}

const SAYS = {
	'no-words': (one) => `no words: add "${one.key}" to ${one.words.join(' and ')}`,
	'not-listed': (one) => `its words are there, but the screen doesn't use them: add it to ${one.list}`,
	unreadable: () => "the code can't be read: type it, or name the function that decides it in ELSEWHERE",
	'no-screen': () => 'no entry of SCREENS says which screen shows it',
	'not-sent': () =>
		'thrown as plain text or a bare { code }, so the screen never gets it: throw accountsRefusal(code)',
};

function main() {
	const judged = [...judge(refusalsThrown()), ...plainCodes()];
	if (process.argv.includes('--list')) {
		for (const one of judged) console.log([one.file, one.by, one.code, one.key ?? '-'].join('\t'));
		return;
	}
	const wrong = judged.filter((one) => one.problem);
	if (!wrong.length) {
		console.log(
			`check-refusal-words: OK (${judged.length} refusals of ${new Set(judged.map(({ file }) => file.split('/')[0])).size} areas, each in words)`,
		);
		return;
	}
	const seen = new Set();
	console.error('check-refusal-words: refusals a person would read as a code, or not at all:');
	for (const one of wrong) {
		const line = `  ${one.file}:${one.line} ${one.code}: ${SAYS[one.problem](one)}`;
		if (!seen.has(line)) console.error(line);
		seen.add(line);
	}
	process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
