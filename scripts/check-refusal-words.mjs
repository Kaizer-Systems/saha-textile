#!/usr/bin/env node
/**
 * Every refusal the API sends has a code, and words in the admin (in the shop, where a shopper reads it), in both
 * languages. Every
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
 *   a-sentence      a refusal thrown as an English sentence, or with nothing (`new ConflictException('Already used')`):
 *                   the API answers it with its general sentence, so nobody learns the reason
 *   check-sentence  a request check (`packages/contracts`) with an English sentence, which reaches the reader as written,
 *                   whatever their language
 *   not-used        an entry of the list below that nothing needs any more
 *
 * What says nothing more on purpose (sign-in, a try too many, an address only a machine asks for) stands with its reason
 * in `scripts/refusal-words-allowlist.json`: `api` for the exceptions, `checks` for the request checks.
 *
 * How a code is read. TypeScript's own type checker gives the type of the code handed to `accountsRefusal`,
 * `codedRefusal`, `domainRefusal`, `mediaRefusal` or `refusalIssue`, or to a helper that passes its parameter on to them (`refuse('…')`), or the `code`
 * of its parameter (`refuseProblem(problem)`), so a code that comes out of a function whose return type lists its
 * answers is read as well, each part of a template text included. An issue written by hand (`{ path, message, code }`) is
 * read the same way, and a code that is the row of a list (`codes.map((code) => ({ path, message, code }))`) from the
 * list. What a page says in words made of more than the code stands in `SAID_BY_PAGE`, with the page. A code made of
 * plain text that another file decides (an error a core function throws) is looked up in `ELSEWHERE`, which names that
 * function: its own texts are read, so a code added there is checked too. The codes of the request checks
 * (`message: 'settlement_store_needed'` in `packages/contracts`) are read from the files a screen's entry names. What an
 * exception is given is read by its type as well, so a sentence kept in a constant or made by a function is seen.
 *
 *   pnpm check:refusal-words                      exits 1 on any finding (in `pnpm lint`)
 *   node scripts/check-refusal-words.mjs --list   every code read: file, function, code, word key
 *   node scripts/check-refusal-words.mjs --sentences   every sentence read, the ones that stay included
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
/** What makes a refusal with a code, and the place of the code among its arguments. */
const MAKERS = new Map([
	['accountsRefusal', 0],
	['codedRefusal', 0],
	['domainRefusal', 0],
	['mediaRefusal', 1],
	['refusalIssue', 0],
]);
const ALLOWED = 'scripts/refusal-words-allowlist.json';

/**
 * The refusals every page says the same way, by `refused_<code>`: the admin's list, for a code its screen has no words of
 * its own for, and the shop's.
 */
export const SAID = {
	admin: [`${ADMIN}/shared/util/said-refusals.ts`, 'SAID_REFUSALS'],
	adminNamed: [`${ADMIN}/shared/util/said-refusals.ts`, 'SAID_NAMED'],
	shop: [`${SHOP}/shared/util/shop-refusals.ts`, 'SAID_REFUSALS'],
};
/** What the shop says on every page (`saidRefusal`): the cart, the address pop-up, the checkout, a failed call's notice. */
const SHOP_SAYS = { prefix: 'refused_', words: SHOP_WORDS, listed: SAID.shop, named: [SAID.shop[0], 'SAID_NAMED'] };
/**
 * Files whose refusals a shopper reads too, beside someone in the admin: their codes need the shop's words as well, apart
 * from those an entry of `SCREENS` already looks up there.
 */
const SHOPPER_TOO = [
	...[
		'addresses/address-book.service.ts',
		'common/once/once.interceptor.ts',
		'consent/marketing-consent.service.ts',
		'countries/country-offer.ts',
		'media/reviews.service.ts',
	].map((file) => ({ file, ...SHOP_SAYS })),
	{ file: 'auth/password-policy.ts', prefix: '', words: SHOP_WORDS },
];

/** A bill, a note or a bill photo another document holds already, by the kind of that document (`billSeenKey`). */
const BILL_SEEN = [
	...['purchaseEntry', 'purchaseEntry_draft', 'expenseBill', 'expenseBill_draft', 'expenseBillCreditNote'],
	...['feeInvoice', 'pettyExpense', 'partyOpening'],
].map((holder) => `bill_seen_paper_${holder}`);

/**
 * Codes that a page turns into words of its own, made of more than the code: which fields are still empty, which picture
 * of which section, whose bill it is. By the service's file, then the page that does it (its file names each code) and the
 * words it says each with, which are looked up in both languages like any other.
 */
export const SAID_BY_PAGE = {
	// Go Live of a page layout: the pop-up reads its checks again, and each says its own problem with "Go to it".
	'page-builder/page-go-live.service.ts': {
		page: `${ADMIN}/features/page-builder/builder/pb-go-live.ts`,
		codes: {
			block_gone: ['pb_problem_block_gone'],
			budget: ['pb_budget_over'],
			duplicate_id: ['pb_problem_duplicate_id'],
			empty: ['pb_problem_empty'],
			link_gone: ['pb_links_todo_one', 'pb_links_todo_other'],
			not_allowed: ['pb_problem_not_allowed'],
			page_settings: ['pb_page_settings'],
			phone_picture: ['pb_phone_todo'],
			picture_missing: ['pb_problem_picture_missing'],
			picture_not_ready: ['pb_problem_picture_not_ready'],
			shape: ['pb_problem_shape'],
			show_days: ['pb_days_todo_one', 'pb_days_todo_other'],
			words: ['pb_go_live_held'],
			words_unreadable: ['pb_words_todo_one', 'pb_words_todo_other'],
		},
	},
	// The fields still empty in a language the shop shows, each opening its box.
	'page-builder/page-builder.service.ts': {
		page: `${ADMIN}/features/page-builder/pb-page-settings.ts`,
		codes: { page_settings_incomplete: ['pb_settings_refused'] },
	},
	'legal/legal-pages.service.ts': {
		page: `${ADMIN}/features/page/form-page/form-page.ts`,
		codes: { legal_page_incomplete: ['page_save_refused'] },
	},
	'blog/blog-admin.service.ts': {
		page: `${ADMIN}/core/catalog/go-live-report.ts`,
		codes: { go_live_blocked: ['blog_go_live_blocked'] },
	},
	// Settings › Brand Kit › Loading animations.
	'media/brand.service.ts': {
		page: `${ADMIN}/features/setting/brand-kit/brand-loaders/brand-loaders.ts`,
		codes: {
			loader_file_not_svg: ['loader_file_not_svg'],
			loader_file_not_webp: ['loader_file_not_webp'],
			loader_file_too_big: ['loader_file_too_big'],
		},
	},
	// On every page that takes a supplier's paper.
	'purchasing/bill-register.ts': {
		page: `${ADMIN}/core/purchasing/bill-seen.ts`,
		codes: {
			bill_seen_before: [...BILL_SEEN, 'bill_seen_photo_pettyExpense', 'bill_seen_photo_expenseClaim'],
			bill_seen_meanwhile: ['bill_seen_meanwhile'],
		},
	},
};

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
		named: [`${ADMIN}/core/accounts/lock-refusal.ts`, 'LOCK_REFUSALS'],
	},
	// The same locks, set from "Books closed up to" on Settings › Purchases and stock.
	{
		file: 'ledger/closed-up-to.ts',
		prefix: 'accounts_reopen_',
		named: [`${ADMIN}/core/accounts/lock-refusal.ts`, 'LOCK_REFUSALS'],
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
		by: ['refuse'],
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
		// A picture whose words are still being measured only waits: the pop-up offers to go live by itself once it is done.
		without: ['words_unmeasured'],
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
	// A new email or phone number, and a full wishlist, which the shop says by the code itself.
	{ file: 'storefront/contact-change.service.ts', prefix: '', words: SHOP_WORDS },
	{ file: 'wishlist/', prefix: '', also: 'refused_', words: SHOP_WORDS },
	// A gift card that comes to the cart incomplete: the gift card page itself says so.
	{ file: 'cart/cart-lines.service.ts', by: ['addGiftCard'], prefix: 'gc_refusal_', words: SHOP_WORDS },
	...['cart/', 'storefront/'].map((file) => ({ file, ...SHOP_SAYS })),
	// The save of a set (`setRefusalKey` in core/catalog/set-refusal.ts), said by the admin's one toast.
	{ file: 'catalog/', prefix: 'prod_problem_', contracts: { files: ['product-bundle.ts'], start: /^bundle_/ } },
	// Export ▾ on every list (`exportRefusal`).
	{
		file: 'exports/',
		prefix: 'export_problem_',
		named: [`${ADMIN}/shared/ui/export-menu/export-source.ts`, 'EXPORT_NAMED'],
		contracts: { files: ['exports.ts'], start: /^export_/ },
	},
	// An export or an import of books that waited its longest: Export ▾ and the import's page say that it didn't go through
	// and to try again (`export_problem_failed`, `import_problem_failed`).
	{ file: 'common/large-requests.ts', prefix: '', without: ['large_request_waited'] },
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
	// Users, Roles, an invitation and a PIN (`refusalKey` in core/admin-users/refusals.ts); Settings › Notifications.
	...[
		'admin/admin-users.service.ts',
		'admin/roles.service.ts',
		'auth/admin-invite.service.ts',
		'auth/pin-policy.ts',
	].map((file) => ({
		file,
		prefix: 'ur_refused_',
		listed: [`${ADMIN}/core/admin-users/refusals.ts`, 'USER_ROLE_REFUSALS'],
	})),
	{ file: 'access/', prefix: 'ur_refused_', listed: [`${ADMIN}/core/admin-users/refusals.ts`, 'USER_ROLE_REFUSALS'] },
	// Signing in, signing up and an account's own links say a code by itself, in the admin and in the shop.
	{ file: 'auth/admin-auth.controller.ts', prefix: '' },
	// A password on Account › Security and on an invitation; the shop's own words for it are under the code itself.
	{ file: 'auth/password-policy.ts', prefix: 'refused_' },
	{ file: 'auth/', prefix: '', words: SHOP_WORDS },
	// The shop's offers: the page a personal link opens, the newsletter box, an account's switches (one with no address
	// says so beside it), and the words and terms a sign-up shows.
	{
		file: 'consent/marketing-consent.service.ts',
		by: ['invalid', 'oneClick', 'resume', 'stale', 'undo'],
		prefix: '',
		words: SHOP_WORDS,
		named: [`${SHOP}/features/page/offers-links/offers-links.ts`, 'PROBLEM_WORDS'],
	},
	{
		file: 'consent/marketing-consent.service.ts',
		by: ['currentTerms', 'setFromAccount', 'termsShown', 'wording'],
		prefix: '',
		words: SHOP_WORDS,
		without: ['offers_no_address'],
	},
	{
		file: 'consent/newsletter.service.ts',
		by: ['subscribe'],
		prefix: '',
		words: SHOP_WORDS,
		named: [`${SHOP}/core/consent/newsletter-signup.ts`, 'REFUSAL_WORDS'],
	},
	{
		file: 'consent/newsletter.service.ts',
		prefix: '',
		words: SHOP_WORDS,
		named: [`${SHOP}/features/page/offers-links/offers-links.ts`, 'PROBLEM_WORDS'],
	},
	// Settings › Languages and Settings › Communications, whose page offers no message the API doesn't know.
	{
		file: 'languages/',
		prefix: 'lang_error_',
		named: [`${ADMIN}/features/setting/languages/languages.ts`, 'REFUSAL_KEYS'],
	},
	{
		file: 'communications/',
		prefix: 'comm_error_',
		named: [`${ADMIN}/features/setting/communications/communications.ts`, 'REFUSAL_KEYS'],
		without: ['unknown_use'],
	},
	// Settings › Image profiles; a shopper's review and its photos; then the Media pages (`MEDIA_PAGES`).
	{
		file: 'media/media-profiles.service.ts',
		prefix: 'profile_error_',
		listed: [`${ADMIN}/core/media-profiles/profile-refusal.ts`, 'PROFILE_REFUSALS'],
	},
	{
		file: 'media/reviews.service.ts',
		by: ['presignPhoto', 'refuseSecond', 'submit', 'update', 'save'],
		prefix: 'refused_',
		words: SHOP_WORDS,
		named: [`${SHOP}/core/media/review-refusal.ts`, 'REVIEW_REFUSALS'],
	},
	{
		file: 'media/',
		prefix: 'media_refused_',
		named: [`${ADMIN}/core/accounts/page-refusals.ts`, 'MEDIA_NAMED'],
	},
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
	// A form that was saved already, on whatever screen it is.
	{
		file: 'common/once/',
		prefix: 'refused_',
		named: [`${ADMIN}/data-access/services/error.service.ts`, 'CODED_WORDS'],
	},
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
		by: ['sameRegistration', 'saveRegistration'],
		prefix: 'co_problem_',
		also: 'gst_problem_',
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
	// An address or a mobile number, and a country we don't offer, on every form that takes one.
	...['addresses/', 'countries/country-offer.ts'].map((file) => ({
		file,
		prefix: 'refused_',
		named: [`${ADMIN}/data-access/services/error.service.ts`, 'CODED_WORDS'],
	})),
	{
		file: 'countries/',
		prefix: 'cno_error_',
		named: [`${ADMIN}/features/setting/countries-not-offered/countries-not-offered.ts`, 'REFUSAL_KEYS'],
	},
	// A file that is brought in, whatever its kind.
	{ file: 'file-imports/', prefix: 'file_import_problem_' },
	{
		file: 'delivery-bills/',
		prefix: 'bp_problem_',
		named: [`${ADMIN}/features/accounts/delivery-bills/delivery-words.ts`, 'DELIVERY_NAMED'],
	},
	// The window that asks what kind of change a new name, GSTIN or address is.
	{
		file: 'details/',
		prefix: 'chg_problem_',
		listed: [`${ADMIN}/shared/components/detail-change/detail-change-popup.ts`, 'ANSWER_REFUSALS'],
	},
	// Settings › E-invoice and e-way bills says a code by itself; the actions of an e-way bill say why one is closed by
	// its reason, and anything else by its code.
	{
		file: 'edocs/ewb-actions.service.ts',
		by: ['open', 'saved'],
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
		named: SHOP_SAYS.named,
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
	// Every publishing check of a template, each in core's own function.
	'accounts-templates/accounts-templates.service.ts#publish': {
		codes: ['template_no_draft'],
		from: [
			`${CORE}/templates/rules.ts#publishProblems`,
			`${CORE}/templates/rules.ts#ruleSetProblems`,
			`${CORE}/templates/rules.ts#listProblems`,
			`${CORE}/templates/rules.ts#mergeCharts`,
			`${CORE}/templates/report-rules.ts#reportProblems`,
		],
	},
	'banks/reconcile.service.ts#keepRule': { from: [`${CORE}/bank/reconcile-rules.ts#ruleProblem`] },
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
	'self-invoices/self-invoices.service.ts#suppliedBy': {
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

const programs = new Map();
/** The API's own compiler settings, with every workspace package read from its source; made once for the same files. */
function programFor(root, files) {
	const asked = [root, ...files].join('\n');
	if (!programs.has(asked)) programs.set(asked, newProgram(root, files));
	return programs.get(asked);
}

function newProgram(root, files) {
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

/** The function, method or named arrow function a place of a file is in; '' outside any. */
function placeOf(node) {
	for (let up = node.parent; up; up = up.parent) {
		if (ts.isConstructorDeclaration(up)) return 'constructor';
		const named = ts.isArrowFunction(up) || ts.isFunctionExpression(up) ? up.parent : up;
		if ((ts.isFunctionLike(up) || named !== up) && named.name && ts.isIdentifier(named.name))
			return named.name.text;
	}
	return '';
}

/** The codes one function gives: what it returns, adds to a list (`problems.push('…')`), refuses with or throws. */
export function codesGivenBy(place, root = ROOT) {
	const [file, name] = place.split('#');
	const source = sourceOf(root, file);
	const codes = [];
	const kept = new Map();
	// A list handed back may be written out, or made with a code for each row: `[...rows.map((key) => `gone:${key}`), ...own]`.
	const textsIn = (node) => {
		if (!node) return [];
		if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap(textsIn);
		if (ts.isSpreadElement(node) || ts.isParenthesizedExpression(node)) return textsIn(node.expression);
		if (ts.isConditionalExpression(node)) return [...textsIn(node.whenTrue), ...textsIn(node.whenFalse)];
		if (ts.isIdentifier(node)) return textsIn(kept.get(node.text));
		const row = ts.isCallExpression(node) && /\.map$/.test(node.expression.getText(source)) && node.arguments[0];
		return row && ts.isArrowFunction(row) ? textsIn(row.body) : textsOf(node);
	};
	each(source, (node) => {
		if (!ts.isFunctionDeclaration(node) || node.name?.text !== name) return;
		each(node, (inner) => {
			if (ts.isVariableDeclaration(inner)) kept.set(inner.name.getText(source), inner.initializer);
			if (ts.isReturnStatement(inner)) codes.push(...textsIn(inner.expression));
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

/**
 * The code of an issue written by hand (`{ path, message, code }`), as `HttpExceptionFilter` sends it on; none for any
 * other node, such as a line of a log that has more to it, or a finding of a zod schema (`addIssue`).
 */
function codeOfIssue(node) {
	if (!ts.isObjectLiteralExpression(node) || /\.addIssue$/.test(node.parent.expression?.getText() ?? '')) return null;
	const given = new Map(node.properties.map((property) => [property.name?.getText(), property]));
	const isIssue = ['path', 'message'].every((name) => given.has(name));
	const hasMore = [...given.keys()].some((name) => name && !['path', 'message', 'code', 'params'].includes(name));
	const code = isIssue && !hasMore ? given.get('code') : null;
	return code ? (ts.isPropertyAssignment(code) ? code.initializer : code.name) : null;
}

/** The list whose row an identifier is, in a function handed to its `map` or `flatMap`. */
function listOfRow(fn) {
	const call = fn && fn.parent && ts.isCallExpression(fn.parent) && fn.parent.arguments[0] === fn ? fn.parent : null;
	const called = call && ts.isPropertyAccessExpression(call.expression) ? call.expression : null;
	return called && /^(map|flatMap)$/.test(called.name.text) ? called.expression : null;
}

/** Every refusal the files can throw: file (below `apps/api/src`), function, line, code (null when it can't be read). */
export function refusalsThrown(files = serviceFiles(), root = ROOT) {
	const program = programFor(root, files);
	const checker = program.getTypeChecker();
	const symbolOf = (node) => {
		// `{ code }` names the property; the value is the variable of that name.
		const symbol = ts.isShorthandPropertyAssignment(node.parent ?? node)
			? checker.getShorthandAssignmentValueSymbol(node.parent)
			: checker.getSymbolAtLocation(node);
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
		// What is caught says nothing by its type: its code is read where `instanceof` has named its class.
		return declared &&
			ts.isParameter(declared) &&
			!(checker.getTypeAtLocation(declared).flags & ts.TypeFlags.Unknown)
			? { fn: declared.parent, index: declared.parent.parameters.indexOf(declared) }
			: null;
	};

	const calls = [];
	for (const file of files) {
		const source = program.getSourceFile(join(root, file));
		const at = { file: file.slice(API.length + 1), source };
		each(source, (node) => {
			if (ts.isCallExpression(node)) calls.push({ ...at, call: node });
			const code = codeOfIssue(node);
			if (code) calls.push({ ...at, call: node, code });
		});
	}
	// A code that is the row of a list (`codes.map((code) => ({ path, message, code }))`) is read from the list.
	const rowOf = (code) => {
		const row = parameterOf(code);
		const list = row && listOfRow(row.fn);
		return list ? { node: list, member: null, each: true } : { node: code, member: null };
	};
	// A helper that hands its own parameter on (`const refuse = (code) => new …(accountsRefusal(code))`) is read where
	// it is called.
	const helpers = new Map();
	const codeOf = ({ call, code }) => {
		if (code) return rowOf(code);
		const name = calledName(call);
		if (!name) return undefined;
		const helper = MAKERS.has(name.text)
			? { index: MAKERS.get(name.text), member: null }
			: helpers.get(symbolOf(name));
		const node = helper && call.arguments[helper.index];
		return node ? { node, member: helper.member, each: helper.each } : undefined;
	};
	// `{ node, member, each }`: the code itself, the thing whose `member` is the code, or the list of them (`each`).
	const helperOf = ({ node, member, each: rows }) => {
		const part = !member && ts.isPropertyAccessExpression(node) ? node.name.text : member;
		const parameter = parameterOf(part && !member ? node.expression : node);
		return parameter
			? { index: parameter.index, member: part, each: rows, symbol: symbolOfFunction(parameter.fn) }
			: null;
	};
	for (let grew = true; grew;) {
		grew = false;
		for (const call of calls) {
			const code = codeOf(call);
			const helper = code ? helperOf(code) : null;
			if (!helper?.symbol || helpers.has(helper.symbol)) continue;
			helpers.set(helper.symbol, { index: helper.index, member: helper.member, each: helper.each });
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

	/** The codes of a list: of each of its parts where it is written out, else by what its type says it holds. */
	const readRows = (node) => {
		if (ts.isParenthesizedExpression(node) || ts.isSpreadElement(node)) return readRows(node.expression);
		if (ts.isConditionalExpression(node)) return [...readRows(node.whenTrue), ...readRows(node.whenFalse)];
		if (ts.isArrayLiteralExpression(node))
			return node.elements.flatMap((part) => (ts.isSpreadElement(part) ? readRows(part) : read(part)));
		const made = ts.isCallExpression(node) && ts.isArrowFunction(node.arguments[0] ?? node) && node.arguments[0];
		if (made && listOfRow(made) && ts.isExpression(made.body)) return read(made.body);
		const declared = ts.isIdentifier(node) ? symbolOf(node)?.valueDeclaration : undefined;
		if (declared && ts.isVariableDeclaration(declared) && declared.initializer)
			return readRows(declared.initializer);
		const row = checker.getIndexTypeOfType(checker.getTypeAtLocation(node), ts.IndexKind.Number);
		return row ? typed(row) : [null];
	};

	const found = [];
	for (const { file, source, ...made } of calls) {
		const { call } = made;
		const code = codeOf(made);
		if (!code || helpers.has(helperOf(code)?.symbol)) continue;
		let fn = call.parent;
		while (fn && !(ts.isFunctionLike(fn) && symbolOfFunction(fn))) fn = fn.parent;
		const by = fn ? symbolOfFunction(fn).name : '';
		const line = source.getLineAndCharacterOfPosition(call.getStart(source)).line + 1;
		const type = code.member ? memberType(code.node, code.member) : null;
		const codes = code.each ? readRows(code.node) : code.member ? (type ? typed(type) : [null]) : read(code.node);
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

/** Whether a value of this type carries `issues`, which the API sends on; every part of a union must. */
const hasIssues = (type) => (type.isUnion() ? type.types.every(hasIssues) : !!type.getProperty('issues'));

/**
 * The refusals thrown as an English sentence, or with nothing: `HttpExceptionFilter` answers each with the general
 * sentence of its status. `text` is the sentence, or in <> what stands in its place.
 */
export function plainSentences(files = serviceFiles(), root = ROOT) {
	const program = programFor(root, files);
	const checker = program.getTypeChecker();
	return files.flatMap((file) => {
		const source = program.getSourceFile(join(root, file));
		const found = [];
		each(source, (node) => {
			if (!ts.isNewExpression(node) || !/Exception$/.test(node.expression.getText(source))) return;
			const given = node.arguments?.[0];
			if (given && hasIssues(checker.getTypeAtLocation(given))) return;
			// A code by itself is `plainCodes`' to name.
			if (thrownText(given).some((text) => /^[a-z0-9]+(_[a-z0-9]+)+(:|$)/.test(text))) return;
			const texts = given ? textsOf(given) : [''];
			for (const text of texts.length ? texts : [`<${given.getText(source).replace(/\s+/g, ' ').slice(0, 80)}>`])
				found.push({
					file: file.slice(API.length + 1),
					kind: node.expression.getText(source),
					by: placeOf(node),
					line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
					code: text,
					key: null,
					problem: 'a-sentence',
				});
		});
		return found;
	});
}

/** The zod steps whose last argument is what they say when they refuse. */
const CHECKS = /^(regex|refine|min|max|length|gt|gte|lt|lte|multipleOf|startsWith|endsWith|includes)$/;
/** A code, a part the check can't read and a value behind a colon included (`gstin_check_digit:{}`). */
const CODE = /^[a-z0-9]+(_[a-z0-9{}]+)+(:\{\})?$/;

/** What every request check of `packages/contracts` says when it refuses: file, line, text. */
export function requestChecks(root = ROOT) {
	if (!existsSync(join(root, CONTRACTS))) return [];
	const names = readdirSync(join(root, CONTRACTS), { recursive: true }).map(String).sort();
	return names
		.filter((name) => name.endsWith('.ts') && !/\.(test|spec|d)\.ts$/.test(name))
		.flatMap((name) => {
			const source = sourceOf(root, `${CONTRACTS}/${name}`);
			const found = [];
			each(source, (node) => {
				const isMessage = ts.isPropertyAssignment(node) && /^(message|error)$/.test(node.name.getText(source));
				const isCheck =
					ts.isCallExpression(node) &&
					ts.isPropertyAccessExpression(node.expression) &&
					CHECKS.test(node.expression.name.text) &&
					node.arguments.length > 1;
				const said = isMessage ? node.initializer : isCheck ? node.arguments.at(-1) : null;
				const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
				for (const text of textsOf(said))
					found.push({ file: `${CONTRACTS}/${name}`, by: '', line, code: text });
			});
			return found;
		});
}

/** The request checks said as an English sentence: anything but a code. */
export const checkSentences = (root = ROOT) =>
	requestChecks(root)
		.filter(({ code }) => !CODE.test(code))
		.map((one) => ({ ...one, key: null, problem: 'check-sentence' }));

/** The request checks every page says the same way, apart from the ones a screen's own entry reads. */
const sharedChecks = (everywhere, screens, root) =>
	requestChecks(root).filter(
		({ file, code }) =>
			everywhere.has(code) &&
			!screens.some(
				({ contracts }) =>
					contracts?.files.some((name) => file === `${CONTRACTS}/${name}`) && contracts.start.test(code),
			),
	);

const oneOf = (allowed, value) => allowed === undefined || [allowed].flat().includes(value);

/**
 * The sentences that stay general on purpose, taken out by their entry of the list; an entry, or one name or text of it,
 * that nothing needs any more is a finding of its own. An entry of `api` says as much as it needs to: `file` (a folder
 * ends in /), `kind` of exception, `by` (function), `text`. One of `checks` names its file and texts.
 */
export function notAllowed(found, { api = [], checks = [] }) {
	const inFile = (allowed, file) => !allowed || (allowed.endsWith('/') ? file.startsWith(allowed) : file === allowed);
	const covers = (entry, one) =>
		one.problem === 'check-sentence'
			? !!entry.texts && one.file === `${CONTRACTS}/${entry.file}` && entry.texts.includes(one.code)
			: !entry.texts &&
				inFile(entry.file, one.file) &&
				oneOf(entry.kind, one.kind) &&
				oneOf(entry.by, one.by) &&
				oneOf(entry.text, one.code);
	const unused = [...api, ...checks].flatMap((entry) => {
		const hers = found.filter((one) => covers(entry, one));
		const parts = [
			...(entry.texts ?? []).map((text) => [text, (one) => one.code === text]),
			...[entry.by ?? []].flat().map((name) => [name, (one) => one.by === name]),
		];
		const gone = parts.filter(([, is]) => !hers.some(is)).map(([part]) => part);
		if (hers.length && !gone.length) return [];
		const what = gone.length ? gone.join(', ') : (entry.text ?? entry.kind ?? '');
		return [
			{
				file: ALLOWED,
				by: '',
				line: 1,
				code: `${entry.file ?? 'every file'}: ${what}`,
				key: null,
				problem: 'not-used',
			},
		];
	});
	return [...found.filter((one) => ![...api, ...checks].some((entry) => covers(entry, one))), ...unused];
}

/** A code with a part the check can't read: all of it, or what comes before its value. */
const isOpen = (code) => code === null || /^(voucher_problem:)?[^:]*\{\}/.test(code);

/** A refusal with its code read elsewhere put in place of the one this file can't show. */
export function resolved(refusal, root = ROOT, elsewhere = ELSEWHERE) {
	if (!isOpen(refusal.code)) return [refusal];
	const entry = elsewhere[`${refusal.file}#${refusal.by}`];
	if (!entry) return [refusal];
	const given = (entry.from ?? []).map((place) => codesGivenBy(place, root));
	// A function named here that gives no code the check can read is gone, or written in a way it doesn't know.
	if (given.some((codes) => !codes.length)) return [refusal];
	return [...(entry.codes ?? []), ...given.flat()].map((code) => ({ ...refusal, code: (entry.prefix ?? '') + code }));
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
	opening_year_closed: 'po_problem_opening_year_closed',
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
export function judge(
	refusals,
	{ root = ROOT, screens = SCREENS, elsewhere = ELSEWHERE, pages = SAID_BY_PAGE, words } = {},
) {
	const wordsOf = (files) => files.map((file) => JSON.parse(readFileSync(join(root, file), 'utf8')));
	const said = words ?? wordsOf(WORDS);
	const thrown = refusals.flatMap((refusal) => resolved(refusal, root, elsewhere));
	const forShoppers = thrown.flatMap((refusal) => {
		const screen = SHOPPER_TOO.find(({ file }) => file === refusal.file);
		return screen && screenOf(refusal, screens)?.words !== SHOP_WORDS ? [{ ...refusal, screen }] : [];
	});
	const shown = [...screens, ...new Set(forShoppers.map(({ screen }) => screen))];
	const ownWords = new Map(shown.filter((s) => s.words).map((s) => [s, wordsOf(s.words)]));
	const lists = new Map(shown.filter((s) => s.listed).map((s) => [s, listedCodes(s.listed, root)]));
	const maps = new Map(shown.filter((s) => s.named).map((s) => [s, namedKeys(s.named, root)]));
	// The key of each refusal every page says the same way.
	const hasSaid = existsSync(join(root, SAID.admin[0]));
	const everywhere = new Map([
		...(hasSaid ? [...listedCodes(SAID.admin, root)].map((code) => [code, `refused_${code}`]) : []),
		...(hasSaid ? namedKeys(SAID.adminNamed, root) : []),
	]);
	const all = [
		...thrown,
		...screens.filter((screen) => screen.contracts).flatMap((screen) => contractRefusals(screen, root)),
		...sharedChecks(everywhere, screens, root),
		...forShoppers,
	];
	return all.map((refusal) => {
		const screen = refusal.screen ?? screenOf(refusal, screens);
		const at = { file: refusal.file, by: refusal.by, line: refusal.line, code: refusal.code };
		if (isOpen(refusal.code)) return { ...at, code: refusal.text, key: null, problem: 'unreadable' };
		// What every page says the same way, where the screen has no words of its own for it.
		const shared = everywhere.get(refusal.code);
		const isShared = !screen?.words && everywhere.has(refusal.code);
		const sharedWords = said.every((language) => language[shared])
			? { ...at, key: shared, problem: null }
			: { ...at, key: shared, problem: 'no-words', words: WORDS };
		const page = refusal.screen ? undefined : pages[refusal.file];
		const keys = page?.codes[refusal.code];
		if (keys) {
			const key = keys.find((one) => !said.every((language) => language[one]));
			if (key) return { ...at, key, problem: 'no-words', words: WORDS };
			return readFileSync(join(root, page.page), 'utf8').includes(refusal.code)
				? { ...at, key: keys[0], problem: null }
				: { ...at, key: keys[0], problem: 'not-listed', list: page.page };
		}
		if (!screen) return isShared ? sharedWords : { ...at, key: null, problem: 'no-screen' };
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
		if (!inWords(key) && isShared) return sharedWords;
		if (!inWords(key)) return { ...at, key, problem: 'no-words', words: screen.words ?? WORDS };
		const listed = lists.get(screen);
		if (listed && !books && !named && own === first && !listed.has(code))
			return { ...at, key, problem: 'not-listed', list: `${screen.listed[1]} in ${screen.listed[0]}` };
		return { ...at, key, problem: null };
	});
}

/** The codes of `SAID_BY_PAGE` that its file throws no more. */
export const goneFromPages = (refusals, pages = SAID_BY_PAGE) =>
	Object.entries(pages).flatMap(([file, { codes }]) =>
		Object.keys(codes)
			.filter((code) => !refusals.some((one) => one.file === file && one.code === code))
			.map((code) => ({ file, by: '', line: 1, code: `SAID_BY_PAGE: ${code}`, key: null, problem: 'not-used' })),
	);

const SAYS = {
	'no-words': (one) => `no words: add "${one.key}" to ${one.words.join(' and ')}`,
	'not-listed': (one) => `its words are there, but the screen doesn't use them: add it to ${one.list}`,
	unreadable: () => "the code can't be read: type it, or name the function that decides it in ELSEWHERE",
	'no-screen': () => 'no entry of SCREENS says which screen shows it',
	'not-sent': () =>
		'thrown as plain text or a bare { code }, so the screen never gets it: throw accountsRefusal(code)',
	'a-sentence': () =>
		`an English sentence, or nothing, so the API answers in general and the reason is lost: throw codedRefusal('its_code', …) with words in both languages, or say in ${ALLOWED} why it stays general`,
	'check-sentence': () =>
		`a request check's English sentence, read as written in Bengali too: send a code with words in both languages, or say in ${ALLOWED} why nobody meets it`,
	'not-used': () => 'nothing needs this any more: take it out of the list',
};

function main() {
	const allowed = JSON.parse(readFileSync(join(ROOT, ALLOWED), 'utf8'));
	const sentences = [...plainSentences(), ...checkSentences()];
	const thrown = refusalsThrown();
	const judged = [...judge(thrown), ...goneFromPages(thrown), ...plainCodes(), ...notAllowed(sentences, allowed)];
	if (process.argv.includes('--sentences')) {
		for (const one of sentences)
			console.log([one.file, one.line, one.kind ?? 'check', one.by, one.code].join('\t'));
		return;
	}
	if (process.argv.includes('--list')) {
		for (const one of judged) console.log([one.file, one.by, one.code, one.key ?? '-'].join('\t'));
		return;
	}
	const wrong = judged.filter((one) => one.problem);
	if (!wrong.length) {
		console.log(
			`check-refusal-words: OK (${judged.length} refusals of ${new Set(judged.map(({ file }) => file.split('/')[0])).size} areas, each in words; ${sentences.length} sentences stay general on purpose)`,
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
