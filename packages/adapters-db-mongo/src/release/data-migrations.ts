import type { DataMigration } from '@saha-textile/core-domain';

import { chargeOnAccountOrdersFromInvoices } from '../migrations/account-hold-catch-up';
import { takeBackChargesOfOrdersNotOnAccount } from '../migrations/account-hold-not-on-account';
import { keepChallansAndImportsOnce } from '../migrations/accounts-once-keys';
import { listBillsToCheck } from '../migrations/bills-to-check';
import { keepBonusesPaidInOneEntry } from '../migrations/bonus-paid-in-one-entry';
import { closedDayToMonthLocks } from '../migrations/closed-day-to-month-locks';
import { listCountriesNotOnMsg91 } from '../migrations/countries-not-offered';
import { compareBooksStartWithImport } from '../migrations/books-start-with-import';
import { convertBundlesToLevels, seedBundlePriceMethods, showProductsOnShop } from '../migrations/bundles-v2';
import { seedDocumentFormatsStep } from '../migrations/document-formats';
import { listEmailPicturesAtFirstHome } from '../migrations/email-pictures-first-home';
import { approveEmailsMsg91Approved } from '../migrations/emails-approved-at-msg91';
import { keepOneLoginPerEmployee } from '../migrations/employee-login-key';
import { keepOneOpenDisputePerPayment } from '../migrations/open-dispute-key';
import { giveSeeWithExtras } from '../migrations/extras-with-see';
import { fillEmailTemplateIds } from '../migrations/email-template-ids';
import { startNewDatabaseWithFeaturesOn } from '../migrations/features-at-start';
import { writeLaunchCurrencySymbols } from '../migrations/fx-launch-symbols';
import { fillInvoiceCreditDueDays } from '../migrations/invoice-credit-due-days';
import { approveInvoiceEmails } from '../migrations/invoice-emails-approved';
import { keepLastPricesPaid } from '../migrations/last-prices-paid';
import { linkTransferredPieces } from '../migrations/transferred-pieces-entry';
import { remakeInsightsRows } from '../migrations/insights-credit-rows';
import { seedLegalPages } from '../migrations/legal-pages';
import { splitMessageTemplatesByChannel } from '../migrations/message-templates-per-channel';
import { fillMsg91SmsTemplateIds } from '../migrations/msg91-sms-template-ids';
import { addNewsletterConfirmTemplate } from '../migrations/newsletter-confirm-template';
import { fillNewsletterConfirmTemplateId } from '../migrations/newsletter-confirm-template-id';
import { settleOfferSmsHours } from '../migrations/offer-sms-hours-settled';
import { setOwnerOrderNumberFormat } from '../migrations/order-number-format';
import { prepareOrdersBusinessesAndZones } from '../migrations/orders-businesses-zones';
import { giveMailboxAccessRights } from '../migrations/mailbox-rights';
import { keepWhatCreditNoteRefundsGaveBack } from '../migrations/credit-note-gave-back';
import { holdOrdersOfOpenDisputes } from '../migrations/dispute-holds';
import { bringAccountsToTheirOrdersMoney } from '../migrations/account-money-catch-up';
import { upgradeDocumentFormatsForSignatures } from '../migrations/document-formats-signatures';
import { addPaymentVoucherTdsFields } from '../migrations/payment-voucher-tds-fields';
import { takePayPalShareOutOfPolicies } from '../migrations/paypal-refund-words';
import { cancelVouchersOfReversedPayments } from '../migrations/payment-vouchers-of-reversed-payments';
import { givePayrollExpenseRoles } from '../migrations/payroll-expense-roles';
import { bringPfCeilingToPayrollRules } from '../migrations/pf-ceiling-sept-2026';
import {
	listPenaltyMonthsOnNamedShifts,
	listSalaryPaymentsBookedAtOneLocation,
	listTaxAdjustmentsHeldAsOtherDeductions,
} from '../migrations/payroll-records-to-check';
import { listReceiptsReversedApartFromTheirOrders } from '../migrations/receipts-reversed-apart';
import {
	addCardWidth600,
	addProfileSizes,
	addSwatchV2Width360,
	raiseProfileUploadLimit,
	seedProfilesAndNameVersions,
	widenProfileTypes,
} from '../migrations/media-versions';
import { giveParcelRowsRecords } from '../migrations/parcel-rows-of-their-own';
import { keyPurchaseBillsByYear } from '../migrations/purchase-bill-years';
import { fillSupplierBillRegister } from '../migrations/supplier-bill-keys';
import { listSuppliersToComplete } from '../migrations/suppliers-to-complete';
import { keepSuppliersOnPapers } from '../migrations/suppliers-on-papers';
import { placePurchasesAtDefaultLocation } from '../migrations/purchases-at-location';
import { addReceiptTdsRows } from '../migrations/receipt-tds-rows';
import { addReceiptTdsRowsLeftOut } from '../migrations/receipt-tds-rows-left-out';
import { refundVouchersPerEvent } from '../migrations/refund-voucher-per-event';
import { replaceResubmittedSmsTemplateIds } from '../migrations/resubmitted-sms-template-ids';
import { fillRegisterOfIssuedNumbers } from '../migrations/issued-numbers-fill';
import { keepPurchaseNumberSeries } from '../migrations/purchase-number-series';
import { givePurchaseReturnsTheirOwnSeries } from '../migrations/purchase-return-note-series';
import { countVouchersPerRegistration } from '../migrations/vouchers-per-registration';
import { seedPremadeShippingRuleSets } from '../migrations/shipping-premade';
import { seedPremadeCommissionRuleSets } from '../migrations/commission-premade';
import { fillCounterBillLineCategories } from '../migrations/counter-bill-line-categories';
import { blankStoredPayLinks } from '../migrations/pay-links-not-stored';
import { listAdvancesReadWrongly } from '../migrations/advances-read-wrongly';
import { listDebtsLeftOnAdvances } from '../migrations/debts-left-on-advances';
import { keepWhatReturnsClaimed } from '../migrations/gst-credit-by-return';
import { givePayoutsTheirReferences } from '../migrations/payout-holds';
import { listPlannedReversalsNotMade } from '../migrations/planned-reversals-to-check';
import { moveStuckRecurringEntriesOn } from '../migrations/recurring-entries-stuck';
import { listReverseChargeBillsToCheck } from '../migrations/reverse-charge-bills-to-check';
import { listSavedAddressesToCorrect } from '../migrations/saved-addresses-to-correct';
import { workOutEverySetAgain } from '../migrations/set-stock-worked-out-again';
import { followFirstSendForPaymentReminders } from '../migrations/payment-reminder-schedule';
import { markParcelsThatCameBackOrWereLost } from '../migrations/parcel-end-states';
import { keepPayPalFeeAndExchangeApart } from '../migrations/paypal-fee-and-exchange';
import { keepOneOrderPerCheckout } from '../migrations/checkout-order-key';
import { keepCheckoutKeyAndCouponUsesInStep } from '../migrations/coupon-uses-follow-orders';
import { addSalesmanToStarterTaxInvoices } from '../migrations/tax-invoice-salesman-line';
import { fitStarterTemplateSources } from '../migrations/starter-template-sources';
import { printDocumentsAtTheirLocation } from '../migrations/documents-own-location';
import { giveFixedAssetLedgersTheirRoles } from '../migrations/fixed-asset-ledgers';
import { listNumberSeriesThatRepeat } from '../migrations/number-series-that-repeat';
import { keepOrderChildNumbersOnce } from '../migrations/order-child-number-keys';
import { moveStatementsIntoFormats } from '../migrations/statement-formats';
import { stampLinesWithTheirRegistration } from '../migrations/line-registration-stamps';
import { keepOnlyWaitingStockAlerts } from '../migrations/stock-alerts-waiting-only';
import { readCounterPhonesAsNumbers } from '../migrations/counter-phones-as-numbers';
import { counterSalesSayPaid } from '../migrations/counter-sales-say-paid';
import { listPhotosOfDrafts } from '../migrations/photos-of-product-drafts';
import { markCustomersWhoFinished } from '../migrations/customers-who-finished';
import { putCategoryPlacesRight } from '../migrations/category-places';
import { reportChallansInNoReturn } from '../migrations/challans-in-no-return';
import { nameShopDetailsPlaces } from '../migrations/shop-details-from-their-places';
import { listAdvancesOffTheirEntries } from '../migrations/staff-advances-off-their-entries';
import { tieChallansToTheirLines } from '../migrations/tds-challans-by-line';
import { tieTdsDeductions } from '../migrations/tds-deductions-tied';
import { seedTodaysHomePage } from '../migrations/todays-home-page';
import { carryStepsMovedByThePlaceGuard } from '../migrations/users-and-roles-moves';
import { fillSearchWordNameKeys } from '../migrations/search-word-name-keys';
import { listSetOffsOutsideBooks } from '../migrations/set-offs-outside-the-books';
import { takeDemoTagsOffProducts } from '../migrations/demo-tags-off-products';
import { bringOpenedOrdersToTheirOwnFigures } from '../migrations/open-orders-own-figures';
import { fillVariantPictureVersions } from '../migrations/variant-picture-version';
import { preparePeopleForUsersAndRoles, prepareRolesForUsersAndRoles } from '../migrations/users-and-roles';
import { updateWalletRefundPolicy } from '../migrations/wallet-refund-policy';
import { keepStoreStockOffTheWebsite } from '../migrations/website-stock';

/**
 * Every data migration, in id order. The release-steps runner applies each one once per
 * database and records it in `releaseMigrations`.
 *
 * Rules for adding one:
 * - id `NNNN-short-name`, next number, never renamed after release;
 * - `expand` first (add the new shape, keep the old, so a rollback still reads the data), then a
 *   later release's `contract` removes the old shape;
 * - `up()` must be safe on a database where it already ran, and says how many records it touched.
 *
 * The scripts that ran by hand before this ledger existed (`align:collections`,
 * `split:admin-users`, `rename:admin-user-permissions`, `extract:credentials`,
 * `migrate:french-to-bengali`, `align:filter-values`, `ratings:recompute`) are not listed: no
 * deployed database exists yet and the first one is built by first-run setup, so none of them
 * has a server database to convert.
 */
export const DATA_MIGRATIONS: readonly DataMigration[] = [
	{
		id: '0001-media-profiles-and-versions',
		description:
			'Image profiles (media step 2): the starting profiles, and every photo’s files named under the version they already are; nothing is remade',
		half: 'expand',
		up: () => seedProfilesAndNameVersions(),
	},
	{
		id: '0002-media-profile-sizes',
		description:
			'Image profiles (media step 2c): each stored profile gets its sizes and quality, so Settings can edit them',
		half: 'expand',
		up: () => addProfileSizes(),
	},
	{
		id: '0003-legal-pages',
		description:
			'Legal pages (Legal Pages brief): the four pages, exactly as the shop showed them, written once into the database; a stored page is never overwritten',
		half: 'expand',
		up: () => seedLegalPages(),
	},
	{
		id: '0004-media-photo-types',
		description:
			'Photo types (media step 5): built-in image profiles still taking only JPEG and PNG take every type the worker reads; a list an admin changed stays',
		half: 'expand',
		up: () => widenProfileTypes(),
	},
	{
		id: '0005-page-builder-todays-home',
		description:
			'Page Builder (step 2): Home’s first layout, “Today’s home page”, made from today’s live home banners and fixed sections and put on Home’s schedule; the shop keeps its fixed home page until the builder’s renderer is switched on',
		half: 'expand',
		up: () => seedTodaysHomePage(),
	},
	{
		id: '0006-media-card-600',
		description:
			'Product-card size (shop speed round 4): built-in image profiles still on the seeded card sizes gain a 600 px size and a new version, so "Bring older versions up to date" adds it to existing photos; sizes an admin changed stay',
		half: 'expand',
		up: () => addCardWidth600(),
	},
	{
		id: '0007-mailbox-rights',
		description:
			'Mailbox rights (admin Inbox upgrade): each access row gets its seven-right list; Read stays Read, Read-and-send becomes Read, Send, Organise and Bin; nobody gains Delete forever, Labels or Settings',
		half: 'expand',
		up: () => giveMailboxAccessRights(),
	},
	{
		id: '0008-shipping-premade-rule-sets',
		description:
			'Shipping rule sets (shipping rules brief): the seven locked pre-made rule sets, each with an active version 1, written once; a stored one is never overwritten; zone settings are left for Shipping › Overview',
		half: 'expand',
		up: () => seedPremadeShippingRuleSets(),
	},
	{
		id: '0009-fx-launch-currency-symbols',
		description:
			'Exchange rates (shipping rules brief fx01): the launch currencies written as the brief writes them (US$, C$, A$, S$, NZ$); only a stored bare "$" changes',
		half: 'expand',
		up: () => writeLaunchCurrencySymbols(),
	},
	{
		id: '0010-orders-businesses-zones-numbering',
		description:
			'Orders and checkout (brief approved 2026-11-20): every supplier becomes a business with the supplier role (same record); the RETAIL zone is written; document numbers start from the accepted table, keeping the format of any purchases series that already issued numbers',
		half: 'expand',
		up: () => prepareOrdersBusinessesAndZones(),
	},
	{
		id: '0011-order-number-format',
		description:
			'Order numbers (OD18 Final, 2026-11-20): a numbering setting still on the interim ST-#####-##### shape moves to ST-YYMM-NNNNNN; a format staff chose is kept',
		half: 'expand',
		up: () => setOwnerOrderNumberFormat(),
	},
	{
		id: '0012-media-swatch-v2-360',
		description:
			'Image V2 swatch (product page brief section 8): built-in image profiles still on the seeded 120 and 240 px Image V2 swatch sizes gain 360 px and a new version, so "Bring older versions up to date" adds it to existing photos; sizes an admin changed stay',
		half: 'expand',
		up: () => addSwatchV2Width360(),
	},
	{
		id: '0013-bundle-price-methods',
		description:
			'Bundle price methods (bundle builder brief, approved 2026-11-22): the five methods shown in the brief (One fixed price, Pieces added up, Pieces % off, Pieces ₹ off, Buy more save more) written once; a method stored under the same code is never overwritten',
		half: 'expand',
		up: () => seedBundlePriceMethods(),
	},
	{
		id: '0014-bundles-to-levels',
		description:
			'Bundles (bundle builder brief): each bundle in the old Bundle tab shape gains levels, extras and a price method; fixed kits become one level per piece, choice groups one choice level, optional components extras; the old fields stay for a rollback',
		half: 'expand',
		up: () => convertBundlesToLevels(),
	},
	{
		id: '0015-products-show-on-shop',
		description:
			'Show on shop (bundle builder brief D5): products saved before the switch existed get it on, so nothing leaves the shop',
		half: 'expand',
		up: () => showProductsOnShop(),
	},
	{
		id: '0016-document-formats',
		description:
			'Document formats (bundle builder brief F): our "Saha Textile standard" format for all 17 documents, switched on, and the tax invoice\'s Compact and Counter receipt, switched off',
		half: 'expand',
		up: () => seedDocumentFormatsStep(),
	},
	{
		id: '0017-payment-voucher-tds-fields',
		description:
			'Payment voucher prints (brief 26 revision 6, C4): every payment voucher format gains Bill amount and TDS deducted above the amount paid; they print only when TDS was deducted',
		half: 'expand',
		up: () => addPaymentVoucherTdsFields(),
	},
	{
		id: '0018-payroll-expense-roles',
		description:
			"Company profit and loss (owner, 29 Nov 2026): payroll's expense ledgers made before now gain their roles, so the statement lists them under employee benefits and other expenses",
		half: 'expand',
		up: () => givePayrollExpenseRoles(),
	},
	{
		id: '0019-wallet-refund-policy',
		description:
			"Wallet brief P1, P2 (approved 29 and 30 Nov 2026): the refund page and the shipping page's part for orders abroad say how refunds work now, PayPal-paid orders back to the wallet with the 6% mark-up kept on a cancel by choice; a page staff have edited is left as they wrote it",
		half: 'expand',
		up: () => updateWalletRefundPolicy(),
	},
	{
		id: '0020-document-formats-signatures',
		description:
			'Payroll documents brief (approved 2 Dec 2026): saved document formats gain the heading’s phone and email ticks, the payslip’s income tax rows, the computer-made line, the letter’s own words and the return note’s signature block',
		half: 'expand',
		up: () => upgradeDocumentFormatsForSignatures(),
	},
	{
		id: '0021-media-upload-100-mb',
		description:
			'Photo uploads (owner, 2 Dec 2026): the starting image profiles still on the 25 MB upload limit take 100 MB, so a full-size JPEG at quality 100 uploads as it is; a limit an admin changed, and profiles an admin made, stay',
		half: 'expand',
		up: () => raiseProfileUploadLimit(),
	},
	{
		id: '0022-purchases-at-a-location',
		description:
			'Purchases at a location (brief "Locations, refunds and money from abroad" §1, decision 2, approved 7 Dec 2026): purchase orders, entries and returns made before it get the default stock location, where their stock is already counted, and so does the default deliver-to; an old order keeps its Deliver to text for the print',
		half: 'expand',
		up: () => placePurchasesAtDefaultLocation(),
	},
	{
		id: '0023-website-stock-ships-online',
		description:
			'Stock for the website (brief "Locations, refunds and money from abroad" §2, decision 4 Option A, approved 7 Dec 2026): stock with no location yet goes to the default stock location, and each variant keeps its free stock at locations that do not ship online orders off the website; the products that change are queued for search',
		half: 'expand',
		up: () => keepStoreStockOffTheWebsite(),
	},
	{
		id: '0024-statements-in-document-formats',
		description:
			'Statements in the Document formats builder (brief "Locations, refunds and money from abroad" §9, 9.1, approved 7 Dec 2026): every saved format makes a PDF, and the profit and loss account, the balance sheet and P&L by location get our starter formats, one PDF and one Excel each, switched on',
		half: 'expand',
		up: () => moveStatementsIntoFormats(),
	},
	{
		id: '0025-documents-at-their-own-location',
		description:
			'Every document prints its own location (brief "Locations, refunds and money from abroad" §9b, 9.2, approved 7 Dec 2026): saved formats get the seller lines (location, GST registration, company) in place of their one seller tick and a jurisdiction tick in the footer; each location keeps its details as they are now as its first version, so documents issued before print as they did',
		half: 'expand',
		up: () => printDocumentsAtTheirLocation(),
	},
	{
		id: '0026-receipt-tds-rows',
		description:
			"Business receipts with TDS (audit F-15, 12 Dec 2026): each receipt where the customer deducted TDS gets the row that takes the TDS off the customer's account, as the receipt's voucher already took it off Debtors, so the account and its statement stop showing it as owed",
		half: 'expand',
		up: () => addReceiptTdsRows(),
	},
	{
		id: '0027-variant-picture-version',
		description:
			'Variant pictures (audit 2 A-32, approved 12 Dec 2026): a variant picture set before 17 Nov 2026 gets its version key as "no version chosen", the value a picture saved today without a chosen version stores, so the admin product page opens for it; a version that is set is never changed',
		half: 'expand',
		up: () => fillVariantPictureVersions(),
	},
	{
		id: '0028-purchase-bills-by-financial-year',
		description:
			"Same supplier bill (MC-03, approved 12 Dec 2026; CGST rule 46(b)): each purchase entry saved before gets the first day of its bill date's financial year, by the company's financial year setting, so a supplier that numbers from 1 again each year is no longer refused as a duplicate; the database-indexes step swaps the unique key to supplier, bill number and year",
		half: 'expand',
		up: () => keyPurchaseBillsByYear(),
	},
	{
		id: '0029-starter-template-sources-fit',
		description:
			"Accounts templates (19 Dec 2026): a starter version saved with a source or notes longer than a template keeps (CH-COMMON v13's first source) takes the shipped starter's own words, so the library, the chart and postings read again",
		half: 'expand',
		up: () => fitStarterTemplateSources(),
	},
	{
		id: '0030-email-template-ids',
		description:
			'MSG91 email template IDs (owner, 22 Dec 2026): each email message template with no ID yet is sent as `saha_textile_email_<key>`, the name its template is registered under at MSG91; an ID already set is kept',
		half: 'expand',
		up: () => fillEmailTemplateIds(),
	},
	{
		id: '0031-message-templates-per-channel',
		description:
			'Message templates per channel (templates brief question f, approved 23 Dec 2026): a message can have an SMS row and an email row (unique on message and channel in place of message alone); an MSG91 ID typed into the old "MSG91 Flow ID (SMS)" field moves to the MSG91 SMS template ID; every message gets the rows it lacks with the IDs registered on the DLT portal and at MSG91 on 23 Dec. Safe to run twice: rows are added only where missing, only empty IDs are filled, and a stored status or value is never changed',
		half: 'expand',
		up: () => splitMessageTemplatesByChannel(),
	},
	{
		id: '0032-stock-alerts-waiting-only',
		description:
			'Back in stock (owner, 23 Dec 2026: "once that check is met and reminder is sent, the entry is removed from that list"): each back-in-stock request already emailed moves from the waiting list to the sent list, which keeps only its product, variant and dates for the Insights demand count, so its customer can ask for the item again; the empty "notified" date leaves the waiting requests. Safe to run twice: a request already moved keeps its sent row, and nothing is left to move or tidy',
		half: 'expand',
		up: () => keepOnlyWaitingStockAlerts(),
	},
	{
		id: '0033-newsletter-confirm-template',
		description:
			'Marketing consent (consent brief, approved 23 Dec 2026): the email row of the newsletter’s "confirm your email" message for guests, as a draft with no MSG91 template ID until that template is registered. Safe to run twice: a row already there keeps everything set',
		half: 'expand',
		up: () => addNewsletterConfirmTemplate(),
	},
	{
		id: '0034-newsletter-confirm-template-id',
		description:
			'Marketing consent: the newsletter confirmation email row added by 0033 takes the MSG91 template registered for it on 23 Dec 2026 (saha_textile_email_newsletter_confirm, waiting for approval), and a draft becomes "pending approval"; staff mark it approved once MSG91 approves. Safe to run twice: only a row whose ID is still empty changes, and a status staff chose is kept',
		half: 'expand',
		up: () => fillNewsletterConfirmTemplateId(),
	},
	{
		id: '0035-commission-premade-rule-sets',
		description:
			'Salesman and commission (brief decided 23 Dec 2026, picture b1): the locked pre-made commission rule sets, each with an active version 1, written once; a stored one is never overwritten; Sales commission stays off until someone with payroll.post turns it on',
		half: 'expand',
		up: () => seedPremadeCommissionRuleSets(),
	},
	{
		id: '0036-tax-invoice-salesman-line',
		description:
			'Salesman and commission (R3-3): our three tax invoice formats (standard, compact, counter receipt) gain the Salesman line in Document details, ticked, after Order date; it prints on counter bills and is left out on others. A format that has it is left alone',
		half: 'expand',
		up: () => addSalesmanToStarterTaxInvoices(),
	},
	{
		id: '0037-refund-voucher-per-event',
		description:
			'Refunds (audit verdict, 23 Dec 2026: RR-01, A-76): one refund voucher per payment and refund event. Drops the old one-voucher-per-payment index by name, gives every earlier voucher its own event key (legacy:<id>), builds the new unique key, and gives each payment already refunded its refund cap (what its vouchers add up to, never above the amount paid). Safe to run twice: a voucher with a key and a payment with a cap are left alone',
		half: 'expand',
		up: () => refundVouchersPerEvent(),
	},
	{
		id: '0038-purchase-number-series',
		description:
			'Document numbers (numbering review, 23 Dec 2026, N2): purchase entries, purchase orders, opening stock and stock counts are numbered from Settings › Document numbering’s series by the one allocator, on the counters they always used. A series that has issued numbers takes the format it issued them with (from the purchase settings, which are no longer read) and is locked; one that has issued none and still holds the first table’s digits (PO 4, PE 5, SC 3) takes six. Safe to run twice: a locked series is left alone',
		half: 'expand',
		up: () => keepPurchaseNumberSeries(),
	},
	{
		id: '0039-issued-numbers-register',
		description:
			'Document numbers (numbering review, 23 Dec 2026, N1): the register of issued numbers is filled from every paper numbered before it existed (invoices, notes, vouchers, receipts, challans on parcels, transfers and purchase returns, purchase papers, journals, payslips and the rest), one line per number, so a series carries on above its papers. Changes no paper, no counter and no line already there, and lists every number found on two papers for a person to look at. Safe to run twice: a line already there is left as it is',
		half: 'expand',
		up: () => fillRegisterOfIssuedNumbers(),
	},
	{
		id: '0041-resubmitted-sms-template-ids',
		description:
			'MSG91 templates (owner, 23 Dec 2026): the five SMS the DLT portal rejected as promotional and that were re-submitted the same day with new words (gift card received, gift card reminder, question answered, back in stock, account activation) take their new DLT template IDs. Only an SMS row still holding its own rejected ID changes; status and the MSG91 SMS template ID stay. Safe to run twice: a row with the new ID, or with an ID staff set, is left alone',
		half: 'expand',
		up: () => replaceResubmittedSmsTemplateIds(),
	},
	{
		id: '0043-users-and-roles-roles',
		description:
			'Users and Roles (approved 22 Dec 2026; the two approvals of 23 Dec): each role made before keeps its steps as permissions are split (a role holding "Change order status", "Edit orders", "Edit products", a books permission, "Close and lock months" or "Edit media" gains the permissions split from it, once, marked on the role); permissions nothing uses yet leave every role but the system ones; the starting roles (Store manager, Accountant, Auditor, Counter staff, Godown and packing, Purchases, Content and marketing, Customer support) are added by key only where no role has that key. Nobody loses a step. Safe to run twice: a marked role gains nothing more, and a role that exists is never touched',
		half: 'expand',
		up: () => prepareRolesForUsersAndRoles(),
	},
	{
		id: '0044-users-and-roles-people',
		description:
			"Users and Roles: a permission list held on a person becomes extras; a person with exactly one role takes that role's level, only ever downwards (people with no role, several, or a role above their level are listed and left as they are); accounts with a first name and surname get their staff ID through the one reservation, and the rest are listed as waiting; invitations sent before the build, which carry no role, are withdrawn with an audit row and listed to send again. Nobody gains or loses access. Safe to run twice: each write is conditional on what it changes",
		half: 'expand',
		up: () => preparePeopleForUsersAndRoles(),
	},
	{
		id: '0045-on-account-orders-charged-from-invoices',
		description:
			'Order to Invoice (audit verdict, 23 Dec 2026: OS-09): an order on account is charged to its business from its tax invoices, and its own account row is only a hold against the credit limit. Every on-account order invoiced before that rule gets its rows now: for each issued tax invoice the hold let go of and the invoice charged (due from the invoice day plus the credit days), and an order every piece of which is on an invoice or left out lets go of what it still holds, so a piece left out is no longer owed. Rows are only added; no posted document and no earlier row changes. Safe to run twice: each row has its invoice’s (or order’s) own id and is written only when missing',
		half: 'expand',
		up: () => chargeOnAccountOrdersFromInvoices(),
	},
	{
		id: '0047-users-and-roles-moved-steps',
		description:
			'Users and Roles on the server, the place guard and the new permissions (23 Dec 2026): steps that moved onto another permission are carried to the roles made before, once, marked on the role, by the same step as migration 0043: a role holding "Edit orders" gains "Make e-invoices and e-way bills" (an order\'s e-invoice and e-way bill), one holding the cash sheet gains "Create order" and "Returns and exchanges" (a counter sale and a counter exchange), one holding "Add products" gains "Change prices" (a new product\'s price). It then lists the roles that hold "Edit customers" or the cash sheet without "Give money back", which a gift card\'s money back and a counter exchange that hands money back now also ask for: that permission is never given by a release step. Nobody else loses a step. Safe to run twice: a marked role gains nothing more, and the list only reads',
		half: 'expand',
		up: () => carryStepsMovedByThePlaceGuard(),
	},
	{
		id: '0048-purchase-return-note-series',
		description:
			'Document numbers (numbering review, 23 Dec 2026, N3; owner: "Their own series"): a purchase return is sent on its own paper, the Purchase return note, in its own PR series which the company counts. Every return already sent is marked as issued on the Debit note paper, so it keeps its DN number and its Debit note print; every saved Purchase return note format gains the supplier’s bill and each line’s HSN, taxable value, GST rate and tax (no return ever printed on it before); the PR series takes six digits while it still holds the first table’s four and has issued nothing. No number, date or amount of a sent return changes. Safe to run twice: a return that says its paper, a format that has the fields and a series on six digits are left alone',
		half: 'expand',
		up: () => givePurchaseReturnsTheirOwnSeries(),
	},
	{
		id: '0049-vouchers-per-registration',
		description:
			'Document numbers (numbering review, 23 Dec 2026, N4; audit A-02): a receipt voucher, a refund voucher, a payment voucher under reverse charge and a self-invoice are counted by each GST registration for itself. Refund vouchers and payment vouchers made before keep the registration they were issued under (and a payment voucher its paper); one number per registration replaces the unique rule on the number alone on refund vouchers, payment vouchers and self-invoices (the new index first, the old one dropped by name after); each registration’s counter of each moved series is raised, year by year, to the company’s counter and to the highest number the register holds for the company, so no number of the year is printed again, with one registration as with several; and issued self-invoices under a registration other than their location’s are listed for a person, never changed. Must run before the release that counts vouchers by registration issues its first one (it is an expand step). Safe to run twice: a paper that has its registration, an index already there and a counter already raised are left alone',
		half: 'expand',
		up: () => countVouchersPerRegistration(),
	},
	{
		id: '0053-number-series-that-repeat',
		description:
			'Document numbers (numbering review, 23 Dec 2026, N6; audit GL-3): lists every series saved to start again each year with no year in its number that has already issued a number. Such a series is locked on that format and its first number of the next year would repeat this year’s, which the register of issued numbers refuses, so the owner is told before the year turns. Nothing is changed: no format, lock, counter or paper. Safe to run twice: it only reads',
		half: 'expand',
		up: () => listNumberSeriesThatRepeat(),
	},
	{
		id: '0054-order-child-number-keys',
		description:
			'Document numbers (numbering review, 23 Dec 2026, N8): a parcel number and a payment request number (the order number with /P1, /Q1) are given once within their order, by a unique key on the order and the number, on parcels and on payment requests. Each collection is read first: an order holding a number twice is named for a person and that key waits (nothing is renumbered); otherwise the key is built by name. Safe to run twice: a key in place is left alone, and a key that waited is tried again',
		half: 'expand',
		up: () => keepOrderChildNumbersOnce(),
	},
	{
		id: '0055-line-registration-stamps',
		description:
			'The books’ locks (audit NB-16, 23 Dec 2026): every voucher line carries the GST registration its location falls under, and a filed return locks by that stamp. Lines saved before were stamped with the location’s own link only, so a location with no link of its own, which the returns count under the home registration of its State, had no stamp and a filed return did not lock its vouchers. Each such line, and its voucher’s own copy of it, takes the registration the one rule gives its location. No amount, date, ledger or number changes; a line that has a stamp keeps it; a line of a filed month gains only the missing stamp, and those months are named in the answer for the accountant. Safe to run twice: a second run finds no empty stamp to fill',
		half: 'expand',
		up: () => stampLinesWithTheirRegistration(),
	},
	{
		id: '0056-accounts-once-keys',
		description:
			'Accounts (24 Dec 2026): a TDS challan stands once for its month, section and CIN, and the same opening balances are brought in once, each by a unique key, so a second click, a retry or a second copy of the API makes nothing more. Each challan recorded before takes the CIN as it is compared (letters and digits, capitals) from its own CIN, which is never edited afterwards. The standing challans are then read: a month and section holding a CIN twice was recorded twice and paid TDS payable from the bank twice; those are named for a person, who undoes the extra one on Accounts › TDS payable, and the key waits; otherwise the key is built by name. Standing books imports with the same start day, location and total are listed for a person, who undoes the extra one on Accounts › Import. No challan, import, voucher or amount is changed or undone here, in a filed month or any other. Safe to run twice: a challan with its key, and a key in place, are left alone; a key that waited is tried again; the listing only reads',
		half: 'expand',
		up: () => keepChallansAndImportsOnce(),
	},
	{
		id: '0058-invoice-credit-due-days',
		description:
			'Order to Invoice (picture 18, 24 Dec 2026): a tax invoice of an order on account keeps its credit days and the day its money is due. Each issued invoice of an order on account that has none gets it: the due day its own row in the business’s account already states (and the days from the invoice’s date to it), else the invoice’s date plus the business’s credit days of today. The due day is kept as issued from then on. Only the missing due day is added: no amount, tax, number, date or status of an invoice changes, in a filed month or any other. Safe to run twice: an invoice that has its due day is never written again',
		half: 'expand',
		up: () => fillInvoiceCreditDueDays(),
	},
	{
		id: '0059-features-at-start',
		description:
			'Settings › Features (24 Dec 2026): a new database starts with Tax invoices on, so a new shop can invoice, pack and sell at the counter from its first order. A database is new when Settings › Features was never saved, no GST registration was added and no order exists; only then is the Features record written with that switch on. A database in use is never changed: one with Tax invoices off keeps it off, and Worklist › Setup to finish goes on asking an administrator. Safe to run twice: the record is written only when it is missing',
		half: 'expand',
		up: () => startNewDatabaseWithFeaturesOn(),
	},
	{
		id: '0060-receipts-reversed-apart-from-their-orders',
		description:
			'Receipts (audit A-31, 24 Dec 2026): a receipt is now taken back on its own document, by "Cheque bounced" or "Receipt entered wrongly", which turn its entry round and put its orders back to due together. Before, the only way was Reverse on the voucher’s page, which left the order paid and the customer’s account clear. This step lists every order payment and business receipt whose entry was reversed that way while its order or account still counts the money, for the accountant to put right on the document. Nothing is changed: no voucher, payment, order, account row or month, filed or not. Safe to run twice: it only reads',
		half: 'expand',
		up: () => listReceiptsReversedApartFromTheirOrders(),
	},
	{
		id: '0061-email-pictures-first-home',
		description:
			'Email pictures (the picture an order email shows of a product) are written in their own folder inside media, media/email. They were first written in the bucket’s email folder, which holds the email logos placed by hand and where storage refuses every write, so the making of a product’s main photo stopped there. This step counts what that left: photos whose making stopped (the worker makes them again when the new release starts, never before, because the old worker would stop at the same folder), photos that read an email picture at the first address (kept where it is, so an email already sent keeps its picture), and Clean up records at the first address (listed, never deleted by the app). Nothing is changed. Safe to run twice: it only reads',
		half: 'expand',
		up: () => listEmailPicturesAtFirstHome(),
	},
	{
		id: '0063-charges-of-orders-not-on-account',
		description:
			'Business accounts (24 Dec 2026): step 0045 was to charge a business from the tax invoices of its orders on account, but its filter on how the order was placed was dropped by the database layer (the order’s schema did not declare that field), so it charged every invoiced order of a business that was not cancelled, paid ones too. This step finds each invoice charge on a business’s account whose order is not on account and takes it back with a reversing row of its own, so the account comes back to what the business owes. Rows are only added: no charge, invoice, voucher, order or earlier row changes, nothing is written in the books, in a filed month or any other. A hold let go of for such an order, and a charge whose invoice or order cannot be read, are named for a person and left. Safe to run twice: the reversing row has its invoice’s own id and is written only when missing, and a charge already turned round is left',
		half: 'expand',
		up: () => takeBackChargesOfOrdersNotOnAccount(),
	},
	{
		id: '0064-receipt-tds-rows-left-out',
		description:
			'Business receipts with TDS (24 Dec 2026): step 0026 was to give each receipt where the customer deducted TDS the row that takes the TDS off the customer’s account, but its question “has this receipt its TDS row?” lost its filter on the kind of row (the account row’s schema did not declare it), so every receipt answered yes and no row was added. This step adds the row to each receipt whose TDS stands and that has none, as a receipt recorded today writes it (the receipt’s own document, number and moment, the section in the note); a receipt taken back as entered wrongly gets none. The books take their TDS leg for these receipts at the API’s next start, by their own rules for locked and filed months. Only that row is added. Safe to run twice: a receipt that has its TDS row is left alone, and the row has its receipt’s own id',
		half: 'expand',
		up: () => addReceiptTdsRowsLeftOut(),
	},
	{
		id: '0067-salary-payments-booked-at-one-location',
		description:
			'Payroll (24 Dec 2026): marking a run paid books the net pay location by location, as posting the run credited Salary payable. A run paid before was booked whole at the location of its first person, so with people at more than one location Salary payable is right in total but does not come to nothing at each location. This step lists every such paid month with the amount each other location still shows, for the accountant to move with a journal. Nothing is changed: no voucher, run, ledger or month, filed or not. Safe to run twice: it only reads',
		half: 'expand',
		up: () => listSalaryPaymentsBookedAtOneLocation(),
	},
	{
		id: '0068-penalty-months-on-named-shifts',
		description:
			'Attendance penalties (24 Dec 2026): early outs and short hours are measured against the shift a person’s days are marked by (their own times, else their location’s named shift, else the store shift of the payroll rules). Months locked before measured a person on a location’s named shift against the store shift, so where the two differ a locked month may have taken leave or pay wrongly, or missed a penalty. This step lists the locked penalty months of everyone on a named shift, for a person to look at and correct on Payroll › Attendance › Penalties. Nothing is changed: no penalty, leave balance, attendance or run. Safe to run twice: it only reads',
		half: 'expand',
		up: () => listPenaltyMonthsOnNamedShifts(),
	},
	{
		id: '0069-employee-login-key',
		description:
			'Payroll (24 Dec 2026): one login is linked to at most one employee, by a unique key on the employees’ login, so two saves at the same moment end with one link. The employees are read first: a login already linked to more than one employee is named for a person, who takes it off all but the right one on Payroll › Employees, and the key waits (nothing is unlinked); otherwise the key is built by name. Safe to run twice: a key in place is left alone, and a key that waited is tried again',
		half: 'expand',
		up: () => keepOneLoginPerEmployee(),
	},
	{
		id: '0070-tax-adjustments-held-as-other-deductions',
		description:
			'Payroll (24 Dec 2026): a "Tax adjustment" added to a payslip is income tax, credited to TDS payable when the run is posted and counted in the salary TDS, the TDS return and Form 16. A run posted before credited it to Other salary deductions payable. This step lists each posted or paid month whose payroll voucher holds a tax adjustment there, with the amount, for the accountant to move with a journal before that month’s TDS is deposited. Nothing is changed: no voucher, run, ledger or month, filed or not. Safe to run twice: it only reads',
		half: 'expand',
		up: () => listTaxAdjustmentsHeldAsOtherDeductions(),
	},
	{
		id: '0071-counter-bill-line-categories',
		description:
			'Counter bills (24 Dec 2026): a bill’s lines carry the categories of their products, which reports by kind of product and a commission rule on a category read. The counter first wrote every line with an empty list. This step gives each such line the categories its product has today (the sale day’s were never kept) and the first of them as its main category, and from then on they stay as written, as on every other order. Only those two fields of those lines are written: no price, quantity, tax, total, status, invoice, voucher or month changes. A line whose product is gone or has no category stays empty and is counted. Safe to run twice: only a line whose list is still empty is written',
		half: 'expand',
		up: () => fillCounterBillLineCategories(),
	},
	{
		id: '0072-payment-reminders-follow-first-send',
		description:
			'Payment reminders for a tax invoice on credit (24 Dec 2026): they follow the day the invoice was first sent to its buyer, by the settings a weekly gap, the days before the due day, the due day and the gap past it. Order settings saved with the first three numbers (days before, days after, repeat) lose them and take the starting value of each new number they lack; what the three were is said, not carried over, and the sending hours stay as saved. The message also gets the email row it is sent through, naming the MSG91 template registered for it and waiting for approval; its switch in Settings › Communications is not touched. No invoice, order, payment or month changes, and nothing is sent. Safe to run twice: the settings are written only while they hold an old number, and the row only when the message has none on email',
		half: 'expand',
		up: () => followFirstSendForPaymentReminders(),
	},
	{
		id: '0073-pay-links-not-stored',
		description:
			'Payment links (24 Dec 2026): a payment request stored its whole link, sahatextile.com/pay/ and a token, beside the hash of that token, so whoever could read the database or a backup could open an order’s pay page. The link is no longer stored: the app works its token out from the request’s id with a server key and keeps only the hash. This step blanks the link on every request that still holds one and says how many, and how many of them are on a request still open. Only that field is written: the hash, amount, status and history of a request stay, so a link a customer already holds opens until it ends. A request written before cannot have its link built again; it gets a new one the first time staff send it again, and the stored one stops opening then. A release rolled back after this step shows no link of ours on those requests and sends none until payment is requested again. Safe to run twice: only a request that still holds a link is written',
		half: 'contract',
		up: () => blankStoredPayLinks(),
	},
	{
		id: '0074-saved-addresses-to-correct',
		description:
			'Saved addresses (24 Dec 2026): every write of a saved address is checked against the country data, the older add and change routes included, and checkout checks a saved address again when it is used. Addresses saved before those checks may hold only a typed State name and one phone string, with no country code and no mobile; checkout refuses them until they are corrected through the address form. This step lists the live customers holding such addresses, by id with how many addresses, and writes nothing: a State is never worked out from a typed name, so each address is corrected on use, by the shopper under My Addresses or by staff on the customer’s page. No customer, order, invoice or month changes. Safe to run twice: it only reads',
		half: 'expand',
		up: () => listSavedAddressesToCorrect(),
	},
	{
		id: '0075-paypal-fee-and-exchange',
		description:
			'PayPal payments (24 Dec 2026): a PayPal payment keeps what it should bring into a payout. PayPal takes the buyer’s currency, keeps its fee and credits the rest in rupees at its own rate, so its fee and what its rate made of the money are two different figures. Payments recorded before kept them as one "charges" figure, which read as nothing whenever PayPal credited more rupees than the order was worth. This step works the expected figures out again for every PayPal payment from the capture figures the payment itself keeps (PayPal’s fee, the net it converted, the rupees it credited): the fee in rupees at PayPal’s own rate, and the rest as an exchange gain or loss. Only those expected figures are written: no amount, state, receipt, refund, voucher or month changes, and a payout already imported keeps the charges it was checked against. Safe to run twice: a payment already right is left alone, and the figures depend only on what the payment keeps',
		half: 'expand',
		up: () => keepPayPalFeeAndExchangeApart(),
	},
	{
		id: '0076-one-order-per-checkout',
		description:
			'Shop checkout (24 Dec 2026): one checkout makes one order, whatever its amount, until that order is cancelled. The key that kept it held only orders awaiting payment, so an order placed at once with nothing to pay (a coupon for the whole price, or the wallet or a gift card paying it all) left it in the same moment, and a second Pay of the same bag from another tab could make a second order before the bag was cleared. This step reads the shop orders that are not cancelled first: where one checkout holds more than one, those orders are named for a person, who cancels the one that should not stand on its order page, and the key waits (no order is changed). Otherwise it drops the old key and builds the new one by name. Safe to run twice: a key in place is left alone, a key that waited is tried again, and a key built under another list of statuses is built again',
		half: 'expand',
		up: () => keepOneOrderPerCheckout(),
	},
	{
		id: '0077-suppliers-to-complete',
		description:
			'Businesses that sell to us (24 Dec 2026): the Businesses form saved a business marked "sells to us" without the supplier’s own details (its GST kind, payment terms, item codes and tax type), so no purchase or expense bill could be entered for it. The form saves them now, and a party without them is no longer read as a supplier: every screen that needs one says so in words. This step lists the businesses already saved that way, by name with what each lacks, for staff to open under Businesses and save once. It changes nothing: no kind, term or tax type is assumed for any business, and no bill, order, payment or month is touched. Safe to run twice: it only reads',
		half: 'expand',
		up: () => listSuppliersToComplete(),
	},
	{
		id: '0078-supplier-bill-register',
		description:
			'Supplier papers (24 Dec 2026): a supplier’s bill, a supplier’s credit note and a bill photo are each held once in a register of supplier papers, so the same paper cannot stand as two documents, whichever kind they are (a purchase entry, an expense bill, a GST bill paid from petty cash, a staff claim). Documents written before the register hold no key. This step gives each of them its keys, oldest first: live purchase entries, expense bills that are not cancelled with the credit notes that stand on them, petty cash bills and photos, and the photos of claims that are not rejected. A document whose paper an older one already holds is a paper entered twice: it gets no key and is listed with the document it repeats, for staff to cancel through its own Cancel, Void or undo. Only register rows are written: no document, amount, number, voucher or month changes. Safe to run twice: a document that holds its keys is left as it is, and the papers entered twice are listed again',
		half: 'expand',
		up: () => fillSupplierBillRegister(),
	},
	{
		id: '0079-suppliers-kept-on-purchase-papers',
		description:
			'Purchase papers (24 Dec 2026): a purchase entry keeps the supplier as it was posted, a purchase return as it was sent and a purchase order as it was first sent (legal name, GSTIN and State, address, phone, email), and their goods receipt, return note, challan and order print it, whatever the supplier record says later; our own side prints as it was on the day the paper was issued. Papers issued before printed the supplier record as it is today. This step gives each of them the supplier block from the record as it stands on the day it runs, marked as copied then, and lists the papers whose supplier was changed after they were issued, for staff to compare with the copy the supplier holds. Only that block is written, and only on a paper without one: no amount, number, line, status, voucher or month changes, and a block written at issue is never replaced. Safe to run twice: a paper with its block is left as it is, and the papers to compare are listed again',
		half: 'expand',
		up: () => keepSuppliersOnPapers(),
	},
	{
		id: '0082-parcels-that-came-back-or-were-lost',
		description:
			'Parcels (24 Dec 2026): a parcel that came back undelivered, or that the courier lost or damaged on the way, has an end of its own, and the order’s status is worked out from its parcels: Delivered when another parcel reached the buyer, Not delivered when none did. Before, the parcel and its order stayed Shipped for good. This step puts the orders already written right: each parcel still on its way that has a credit note for a parcel come back or lost (neither cancelled nor undone by a debit note) is marked so, dated the day its note was made, and its order’s status, the parcel counts the list filters by and a line in its History are worked out by the app’s own rule and saved through the order’s own save. A parcel marked delivered that has a "came back" credit note is not guessed at: it is named for a person, who sets the parcel back to Shipped on the order page or cancels the note. Nothing issued is edited: no credit note, tax invoice, voucher, payment or month, filed or not. Safe to run twice: a parcel already marked is skipped, a parcel’s save lands only while it is still on its way, and an order’s save lands only over the revision read (an order saved by someone meanwhile is counted, for the next run)',
		half: 'expand',
		up: () => markParcelsThatCameBackOrWereLost(),
	},
	{
		id: '0083-insights-rows-with-credit-notes',
		description:
			'Business Insights (24 Dec 2026): profit takes off every credit note once, with its GST and the cost of pieces that came back, from summary rows of their own, and the summaries follow a list of changed orders written with each change of an order, payment, return, note, refund voucher or dispute. Orders summarised before have no credit note rows, and an order placed long before its return or refund still shows its old figures. This step makes the summary rows of every order again, through the Insights refresh itself. Only the summaries are written, a copy that can be made again at any time: no order, payment, return, note, voucher or month changes. Safe to run twice: the same rows are written by the same ids; a run that stops half-way leaves the rest listed for the next refresh',
		half: 'expand',
		up: () => remakeInsightsRows(),
	},
	{
		id: '0084-set-stock-worked-out-again',
		description:
			'Sets (24 Dec 2026): the stock of a set is worked out from its pieces and kept on it. After an order sold or kept a piece, the sets holding it were worked out again from a timer in the memory of the API copy that took the order: a copy that stopped first, or an order slow to save, left the set showing pieces already sold, and a set with a level filled from a category was never worked out for a piece of that category. The request is written with the order now, and the worker does it. This step puts every set on the same queue once, so sets left wrong before are put right on the worker’s next passes. Only requests are written: no set, product, price, stock or order changes here. Safe to run twice: a set asked for again is worked out again to the same figure',
		half: 'expand',
		up: () => workOutEverySetAgain(),
	},
	{
		id: '0086-see-with-every-extra',
		description:
			'Users and Roles (24 Dec 2026): an extra permission comes with its module’s See, as a tick on a role does. An extra given alone (Edit without See) opened a page whose own list the server refused. The server gives the See with every extra; this step does the same for the extras given before. Each person who holds an extra whose module’s See neither their role nor another extra gives is given that See as an extra of its own, with no giver, and one audit row per person names the Sees given and the extras they came for. Only extras are added and the person’s permission version moves: no role, level, location or other record changes, and nobody loses anything. Safe to run twice, and with two runners at once: each See is one write on the live row the database keeps unique per person and permission, and a person already complete is not written',
		half: 'expand',
		up: () => giveSeeWithExtras(),
	},
	{
		id: '0087-msg91-sms-template-ids',
		description:
			'SMS templates (owner, 24 Dec 2026): the 20 SMS approved on the DLT portal on 23 Dec and added to MSG91 since get the template ID MSG91 gave them, so they can be sent; before, each of these messages failed as "Provider template id missing". MSG91 has verified all 20, the two offers (sale, new collection) on 25 Dec, so each is marked approved. Only the ID and a waiting status are written, on the SMS rows of Settings › Notifications: an ID staff entered, a row given another DLT template and a disabled message stay as they are. The five SMS the DLT portal rejected get nothing. Safe to run twice: a row that has an ID is left alone',
		half: 'expand',
		up: () => fillMsg91SmsTemplateIds(),
	},
	{
		id: '0088-fixed-asset-ledgers',
		description:
			'Fixed assets (24 Dec 2026): the ledger of each kind of asset and Accumulated depreciation are found by a role, not by their name, so renaming one no longer makes the next depreciation run open a second. This step gives each ledger of that name under Fixed assets its role, beside any it plays; two active ledgers of one name are not guessed at but named for the accountant. It then lists, for a person to answer on the asset’s page, the assets marked disposed while a disposal posted nothing (post it now, or name the journal that holds it) and the written-down-value assets with no residual value (give one, or move the asset to straight line), which hold the month’s depreciation. Only a ledger’s roles are written: no name, voucher, amount, asset or month changes. Safe to run twice: a role some ledger plays is left alone, and the lists are read again',
		half: 'expand',
		up: () => giveFixedAssetLedgersTheirRoles(),
	},
	{
		id: '0090-tds-deductions-tied-to-challans',
		description:
			'TDS (24 Dec 2026): the quarter’s 26Q names the challan that paid each deduction. A deduction was matched to a challan only at the moment one was recorded, so one entered after its challan, or left waiting when another was reversed, stayed with none though its tax was paid. The match is now worked out again with every challan and deduction of the month and section. This step works it out once for those already there, by the same rule: the oldest first, as far as the money paid reaches; a deduction that has its challan keeps it. Only that link is written: no deduction, challan, amount, voucher, month or return changes. Safe to run twice: a deduction that has its challan is left alone',
		half: 'expand',
		up: () => tieTdsDeductions(),
	},
	{
		id: '0094-emails-approved-at-msg91',
		description:
			'Email templates (owner, 24 Dec 2026: "check once before approving"): the newsletter, the newsletter confirmation and the two offer emails (sale, new collection) are marked approved. Their MSG91 templates were checked that day: approved, in use, and the same text we registered. Until now their rows still said waiting for approval, and an offer or newsletter is sent only from an approved row. Only that status is written, on the email rows of Settings › Notifications: a disabled message, a row given another template and the offers’ SMS rows stay as they are, and nothing is sent by this step. Safe to run twice: a row that is no longer waiting is left alone',
		half: 'expand',
		up: () => approveEmailsMsg91Approved(),
	},
	{
		id: '0095-checkout-key-and-coupon-uses',
		description:
			'Checkout and coupons (24 Dec 2026). First, the key that keeps one order per checkout is built again where it was built under an earlier list of order statuses: a key keeps the list it was built with, so an order that ended Not delivered was outside it. Second, a coupon use follows its order: it is held while the order waits for payment, spent once the order is placed, and given back when the whole order is cancelled before any parcel left. This step reads every use beside its order: one on an order still waiting for payment is marked held, one on an order cancelled before any parcel left is given back to the coupon and to its buyer (the use row goes and the coupon’s count drops by one, together). Uses of placed, delivered, returned and Not delivered orders stay. No order, amount, document or month changes. Safe to run twice: a key in place is left alone, and a use already marked or given back is not met again',
		half: 'expand',
		up: () => keepCheckoutKeyAndCouponUsesInStep(),
	},
	{
		id: '0096-books-start-with-import',
		description:
			'Books start day (24 Dec 2026): opening balances brought in from another program sit on the day before the books start. A company that brought them in with no start day set was given the first day of that month, a month early, and the right day could not be set afterwards. The day is worked out rightly now and can be moved. This step compares the day on Settings › Company with the start day typed on the import that stands, or with the day the books themselves give, and names one that differs for a person to correct there. It changes nothing: no day, voucher, return or month. Safe to run twice: it only reads',
		half: 'expand',
		up: () => compareBooksStartWithImport(),
	},
	{
		id: '0097-bills-to-check',
		description:
			'Bills saved before their checks (24 Dec 2026). The forms ask three things now that they did not ask before: a reason for a parcel a courier charges for twice, a reason for claiming the GST of a petty cash bill on a head that usually allows no credit (food and drink), and whether a bill at 0% from a supplier without a GSTIN is for a service on which the buyer pays the GST (rent, a goods transporter). This step names the papers already saved that those questions would have stopped, for a person to look at with the CA. It changes nothing: a second charge or a claim may be right, the lists wait for the CA, and the month may be filed, so no bill, voucher, self-invoice or return is touched. Safe to run twice: it only reads',
		half: 'expand',
		up: () => listBillsToCheck(),
	},
	{
		id: '0098-planned-reversals-to-check',
		description:
			'Planned reversals (24 Dec 2026): a voucher may name the day it reverses itself ("Reverse on"), and nothing posted that reversal, so an accrual counted twice. The timed job "Planned reversals" posts it now, on the day named or, when that month is locked, on the first open day after it; on its first round it reverses every voucher whose day has gone by. This step names those vouchers before that, and says which of them somebody seems to have undone by hand meanwhile, for a person to reverse the entry typed by hand. It changes nothing: no voucher, ledger or month. Safe to run twice: it only reads',
		half: 'expand',
		up: () => listPlannedReversalsNotMade(),
	},
	{
		id: '0100-reverse-charge-bills-to-check',
		description:
			'Reverse charge (24 Dec 2026): on a few services the buyer pays the GST whoever supplies them (a goods transporter, an advocate). Such a bill from a supplier with a GSTIN shows no GST, and it could be entered only at 0%, so the GST we owe on it was never booked and never reached GSTR-3B. The bill form asks about such a line now, and posting books that GST with its self-invoice. This step names the bills already posted at 0% whose service is on the list on the bill’s date, and petty cash payments on such a head, for a person to check with the CA. It changes nothing: which services are on the list waits for the CA, and the month may be filed, so no bill, voucher, self-invoice or return is touched. Safe to run twice: it only reads',
		half: 'expand',
		up: () => listReverseChargeBillsToCheck(),
	},
	{
		id: '0103-gst-returns-say-what-they-claimed',
		description:
			'GSTR-3B (24 Dec 2026): each return now keeps what it did to the credit of every supplier’s bill, and the ones after it start from that, so a bill is claimed once, the 180-day rule gives back only what it took, and a bill cancelled after it was claimed gives its credit back in the next return. A return approved or filed before has no such list, and the next one would take its bills for unclaimed. This step writes it for each, oldest first, from its bills, its GSTR-2B and the payments as they stood when it was approved, by the rules it was worked out with, and compares it with the return’s own figures. Where they differ the bills are kept as worked out, the difference is shown on the return and the return is named here for the accountant. No figure, file for the portal, voucher, bill or month changes. A GSTR-3B prepared but not approved yet asks to be prepared again. Safe to run twice: a return with its list is left alone',
		half: 'expand',
		up: () => keepWhatReturnsClaimed(),
	},
	{
		id: '0104-payouts-known-by-gateway-and-bank',
		description:
			'Payouts (24 Dec 2026): a payout was known by the name typed for its provider, so one file imported as "CCAvenue" and again as "CC Avenue" was booked twice. A payout is known by its gateway or its provider’s row in Settings › Payment methods, and by the bank account it reached, each with its own reference, and one payout only may hold each. This step gives the payouts already saved theirs, the oldest first. One whose reference an older payout already holds is the same payout booked twice: it is named, for a person to check against the bank’s statement. Only the gateway, the row and the references are written: no payout’s money, day or rows, no voucher and no month changes. Safe to run twice: a payout that has its references is left alone',
		half: 'expand',
		up: () => givePayoutsTheirReferences(),
	},
	{
		id: '0105-advances-read-wrongly',
		description:
			'Receipts taken back (24 Dec 2026): after "Cheque bounced" or "Payment entered wrongly", the order’s next tax invoice, debit note or receipt still counted the money that had gone back, so Customer advances went below nothing and the customer’s debt was missing from Debtors. Whether a receipt counts is read from its own voucher now. This step adds up again each order that had a receipt taken back and names every entry that read the advance wrongly, with the amount, for the accountant. It changes nothing: no voucher, invoice, order or month. Safe to run twice: it only reads',
		half: 'expand',
		up: () => listAdvancesReadWrongly(),
	},
	{
		id: '0108-insights-rows-in-metres-and-own-gst',
		description:
			'Business Insights (24 Dec 2026): a summary row keeps what was sold in pieces or, for fabric, in metres; the GST its tax invoice charged, or will charge; the delivery the buyer paid for; and which customer’s order was their first, also after an earlier one was cancelled. Rows made before hold none of this, so fabric counted by the tenth of a metre, a sale abroad lost a GST nobody charged, and what one order leaves missed the delivery paid for. This step makes the summary rows of every order again, through the Insights refresh itself. Only the summaries are written, a copy that can be made again at any time: no order, payment, invoice, note, voucher or month changes. Safe to run twice: the same rows are written by the same ids; a run that stops half-way leaves the rest listed for the next refresh',
		half: 'expand',
		up: () => remakeInsightsRows(),
	},
	{
		id: '0109-countries-not-offered',
		description:
			'Countries we don’t offer (24 Dec 2026): MSG91’s allowed SMS list has no row for 19 of the shop’s 245 countries, so no SMS can reach them. This step puts the 19 on the new page Settings › Countries we don’t offer, each with its ISO code, its calling code and the note “Not on MSG91’s SMS country list”; the page leaves them out of every country and phone-code list of the shop and the admin. Saved addresses, accounts and orders are not touched. Safe to run twice: a row is written only where the country has none, and a country taken off the list keeps its row, so it never comes back',
		half: 'expand',
		up: () => listCountriesNotOnMsg91(),
	},
	{
		id: '0110-offer-sms-hours-settled',
		description:
			'Offer SMS hours (owner, 24 Dec 2026: the stricter reading for all seven uncertain countries). The hours that decide when a sale or new collection SMS may go to each country were put in this morning. This step brings a database that holds them to what a new one starts with: customers in India get offer SMS from 10:00 to 21:00 instead of 09:00 to 21:00, and in Sri Lanka until 19:00 instead of 20:00, both from 25 December 2026 as new dated entries (the ones before end on the 24th); Saudi Arabia gets its Ramadan hours for 2027 (12:00 to 20:00, 7 February to 9 March); Israel, Kuwait, Mexico and Pakistan get an entry with the hours they already had; and the public holidays until the end of 2027 are added for the eight countries whose hours skip them, so offer SMS stop going out there on those days. Each entry also gets what Settings › Offer SMS hours shows of it: what the rules allow, on what basis, and from which source. An SMS already waiting goes by the new hours. An entry a person changed is left as it is, with its country, and named; nothing is sent by this step. Safe to run twice: an entry already brought up to date is left alone',
		half: 'expand',
		up: () => settleOfferSmsHours(),
	},
	{
		id: '0111-last-prices-paid',
		description:
			'Purchases (24 Dec 2026): the price before GST of a bill’s line was worked out and never kept, so the last cost of every item read ₹0: the warning that a bill is dearer than last time never came, and a draft order made from the re-order list was priced ₹0. This step gives each entry’s line that price from its own taxable value and quantity, empties the ₹0 that stood for "not known" on entries and orders, and leaves a draft order’s line priced at that ₹0 for a person to price. A sent order keeps the price it went out with. No total, cost into stock, voucher or month changes. Safe to run twice: a line that has its price is left alone',
		half: 'expand',
		up: () => keepLastPricesPaid(),
	},
	{
		id: '0112-transferred-pieces-entry',
		description:
			'Stock transfers (24 Dec 2026): receiving a transfer made cost layers that no longer said which purchase entry the pieces were bought on, so pieces moved between two locations could not go back to their supplier. Each such layer takes the entry and line of the layer its pieces left, worked out from the transfer itself; two that can not be told apart stay as they are and are named. Safe to run twice',
		half: 'expand',
		up: () => linkTransferredPieces(),
	},
	{
		id: '0113-recurring-entries-that-stood-still',
		description:
			'Rent and recurring entries (24 Dec 2026): an entry changed on the day its draft was made was put back on that same day, and made nothing from then on, because that day’s draft was there already. This step moves each such entry to its next day still to come and keeps the days that went by meanwhile on the entry, for a person to make each draft on Accounts › Rent and recurring entries or let it go. It makes no draft itself, and touches no voucher and no month. Safe to run twice: an entry that is ahead of its last draft is left alone',
		half: 'expand',
		up: () => moveStuckRecurringEntriesOn(),
	},
	{
		id: '0114-vouchers-of-reversed-payments',
		description:
			'Payment vouchers (24 Dec 2026): a supplier’s payment reversed on the purchase entry’s page left the voucher issued with it saying "Paid", so it stayed on the voucher list and in the year’s TDS total, and could not be cancelled afterwards. This step cancels each such voucher with the day, the person and the reason of its payment’s reversal; the payment, the bill, its TDS and the books were put right by the reversal and are not touched. A voucher whose entry was reversed by itself on Accounts › Vouchers while its bill still shows the payment is only named, for a person to cancel on its own page. No month changes. Safe to run twice: a cancelled voucher is left alone',
		half: 'expand',
		up: () => cancelVouchersOfReversedPayments(),
	},
	{
		id: '0115-what-credit-note-refunds-gave-back',
		description:
			'Credit notes (24 Dec 2026): a credit note first lowers what its order owes, so its refund may give back less than the note’s total. Readers counted the total: a second return on the order was refused its refund, and "The buyer returned the money" put more into the bank than had left it. A refund keeps what it really gave back now, by way, and every reader counts that. This step fills it for the refunds settled before, from their own entries: the rupees each took from Customers, and a part set off as it is written on the refund. A note kept on a business buyer’s account is filled where nobody ever paid on its order, or where the order was fully paid before its only note. Where the documents do not prove the amount the note is named for a person and is still read by its total. No money, voucher, note or month changes. Safe to run twice: a refund that has its amount is left alone',
		half: 'expand',
		up: () => keepWhatCreditNoteRefundsGaveBack(),
	},
	{
		id: '0117-accounts-follow-their-orders-money',
		description:
			'Businesses on account (24 Dec 2026): only a payment typed on an order that was on account already lowered the business’s account. One made while the order was still open, through our payment link, from the wallet or from held money did not, so the account, its reminders and its statement asked for money already paid; and a payment taken back never came on again. This step reads every order of a business with its payments, refunds and lost disputes, and adds to the account only the difference between what they come to and the rows they have there. An order closed to account after a part payment held too little of the credit limit: while pieces still wait for their invoice, its hold is raised by what was paid before. The answer names each order with its amount, so an entry somebody made by hand to correct it can be taken back. Rows are only added: no payment, invoice, order, voucher in the books or month changes. Safe to run twice: a paper whose rows are right gets none',
		half: 'expand',
		up: () => bringAccountsToTheirOrdersMoney(),
	},
	{
		id: '0121-search-word-name-keys',
		description:
			'Search words (24 Dec 2026): one word for each English name. Each word saved before gets its English name as a key, oldest first. Two that already share a name both go on finding their products; the older keeps the name, and the newer is named here for a person to merge or rename, since its next save is refused. Safe to run twice: a word with its key is left alone',
		half: 'expand',
		up: () => fillSearchWordNameKeys(),
	},
	{
		id: '0124-orders-held-by-open-disputes',
		description:
			'Payment disputes (24 Dec 2026): a dispute or chargeback holds its order, so nothing of it is checked on a stock-out note, invoiced, packed or sent while the case is open. Each order whose dispute was waiting to be confirmed or open before gets its hold here; staff can let one go on the order’s page, with the reason. No money, voucher, dispute, status or month changes. Safe to run twice: an order that has the hold is left alone',
		half: 'expand',
		up: () => holdOrdersOfOpenDisputes(),
	},
	{
		id: '0128-bonus-paid-in-one-entry',
		description:
			'Payroll (24 Dec 2026): a year’s bonus was paid in one entry for everyone, with nothing kept on the people paid. It is paid in parts now, and what is left to pay, the year’s income tax, the salary TDS return and Form 16 read each person’s own payments, so such a year read as not paid and could be paid again in full. This step gives each person their part of every such entry that stands, worked out from the entry and the year’s payroll runs. An entry that was reversed counts nothing. Where the runs do not give the entry’s own amounts any more, or the entry was edited, the year is named for the accountant and stays refused. The next payroll of the year the bonus was paid in counts it in the year’s income tax. No entry, run or month changes. Safe to run twice: a year already kept is left alone',
		half: 'expand',
		up: () => keepBonusesPaidInOneEntry(),
	},
	{
		id: '0129-demo-tags-off-products',
		description:
			'Product tags (25 Dec 2026): the demo catalogue kept the theme’s own tag names on products, with no tag behind them. Tags are staff’s own names now, made on Products › Tags, and a product holds their ids. This step takes the old names off every product, so no filter, sale, launch or coupon meets one. Tags made by staff stay. Safe to run twice: a product without an old name is left alone',
		half: 'expand',
		up: () => takeDemoTagsOffProducts(),
	},
	{
		id: '0130-open-orders-own-figures',
		description:
			'Open orders (25 Dec 2026): an order kept open while a buyer collects pieces kept the totals it was opened with, so the orders list, the shop’s order page, the dashboard and the customer’s page showed less than it came to; and in pounds or another currency each piece added, and the delivery at closing, was saved with its rupee figure. This step works the order’s own totals, those pieces and that delivery out again from the rupees the order holds, at the rate and mark-up it was opened at. What was asked, paid, due or owed back does not change, and no invoice, note, voucher, payment or month is touched; an invoiced order’s own totals are put right too. Names each order with its total before and after. Safe to run twice: an order whose figures are right is left alone',
		half: 'expand',
		up: () => bringOpenedOrdersToTheirOwnFigures(),
	},
	{
		id: '0131-invoice-emails-approved',
		description:
			'Invoice emails (owner, 25 Dec 2026: both on from the start). MSG91 has approved the template of the payment reminder and the new version of the tax invoice’s, so both emails start switched on in Settings › Communications. The payment reminder’s row in Settings › Notifications still said waiting for approval and is marked approved here; the tax invoice’s said approved already. No switch is written: only one a person changed is stored, and it stays as that person left it; one switched off is named. Nothing is sent by this step. After it, the tax invoice still goes only when staff press Send tax invoice; an unpaid invoice on credit that staff sent before gets the one reminder its days are in, never the ones it missed, and an invoice nobody has sent gets none. Safe to run twice: a row that is no longer waiting is left alone',
		half: 'expand',
		up: () => approveInvoiceEmails(),
	},
	{
		id: '0132-set-offs-outside-the-books',
		description:
			'Set-off between a business’s two accounts (25 Dec 2026): a set-off is entered in the books now (Sundry creditors against Sundry debtors) and settles the bills and invoices it names. One recorded before changed only the business’s two accounts, so its bills and orders still ask for the money and the books hold both sides whole. This step lists each one that stands, with its number, day, amount and business, in the release’s words and in Governance › Audit; a person undoes it on the business’s page and records it again. It posts nothing and changes no account, bill, order or month. Run twice, it lists them again',
		half: 'expand',
		up: () => listSetOffsOutsideBooks(),
	},
	{
		id: '0137-debts-left-on-advances',
		description:
			'Bounced cheques (26 Dec 2026): a payment taken back ("Cheque bounced" or "Payment entered wrongly") after its order’s tax invoice had used the money left what the customer owes again on Customer advances, below nothing, and nothing owed on Customers. A payment taken back owes the invoice again on Customers in its own step now. This step names each order where an older one still stands, with the amount, and says apart what is short for another reason. It changes nothing: no voucher, order, payment or month. Post them on Accounts › Periods and locks books each one, once. Safe to run twice: it only reads',
		half: 'expand',
		up: () => listDebtsLeftOnAdvances(),
	},
	{
		id: '0138-tds-challans-by-line',
		description:
			'TDS challans (26 Dec 2026): two payments under one section number (rent and a contractor, both 393) shared one total and any challan of the month, so with two challans the 26Q could name the wrong one for each. A challan is recorded for its line of the section and its payees now, company payees apart from others, and pays only those. The once-only key counts the line and payees too: the new key is built, then the older one dropped. Each challan recorded before that can’t be placed on one line with certainty is named with what it was matched to; a person undoes it on Accounts › TDS payable and records it again for its line. No challan, deduction, voucher, amount, month or return changes. Safe to run twice: a key in place is left alone, and the listing only reads',
		half: 'expand',
		up: () => tieChallansToTheirLines(),
	},
	{
		id: '0139-staff-advances-off-their-entries',
		description:
			'Staff advances (26 Dec 2026): the entry of an advance could be reversed or edited on Accounts › Vouchers while payroll went on taking the advance back from the salary. An advance is undone on Payroll › Advances and loans now, record and books together, and its entry is refused on the voucher page. Each advance that stands and whose entry was reversed, or stands at another amount, is named by the entry’s number, day and amount, never by whose it is. It changes nothing: no advance, voucher, amount or payroll. Safe to run twice: it only reads',
		half: 'expand',
		up: () => listAdvancesOffTheirEntries(),
	},
	{
		id: '0140-counter-phones-as-numbers',
		description:
			'Counter bills (26 Dec 2026): the till saved the buyer’s phone as the text that was typed, where an order keeps the country’s code and the number, so the bill’s order page stopped drawing, a search found it by the word "undefined" and not by its phone, and its e-invoice left the phone out. The till saves the number now. This step reads the phone of each bill saved before the same way and puts its search words right. A phone that can’t be read as a number stays as typed, and its bill is named by its order number for a person to look at. Nothing else of an order changes: no amount, invoice, voucher, customer or month. Nothing is sent. Safe to run twice: a phone kept as a number is left alone',
		half: 'expand',
		up: () => readCounterPhonesAsNumbers(),
	},
	{
		id: '0146-policies-without-paypal-share',
		description:
			'Refund & Returns and Shipping Policy (26 Dec 2026): their lines about orders paid through PayPal say what a customer gets back, and no longer name the 6% in PayPal prices. A cancel by choice still gives back the order’s price in rupees, and a cancel by the shop, or a fault of the shop or the courier, everything paid: no refund changes. Only a line that still reads as step 0019 wrote it is replaced, in English and in Bengali, so a page staff have edited keeps their words, and one that still names a 6% is named here for a person to read. The version replaced is kept. Safe to run twice: a line already replaced is not there to replace',
		half: 'expand',
		up: () => takePayPalShareOutOfPolicies(),
	},
	{
		id: '0147-pf-ceiling-in-payroll-rules',
		description:
			'Payroll rules (26 Dec 2026): the Provident Fund’s wage ceiling is ₹25,000 a month from 17 September 2026 (S.O. 5109(E)), and at most ₹2,083 of the employer’s share goes to the pension scheme. The built-in rules have it, but the company’s own versions are copies made before it. This step adds a version from 17 September, a copy of the one in force that day with only the ceiling, the pension share’s most and the note changed, when that one still holds ₹15,000 and ₹1,250. A later version still on those figures is put right when no approved payroll has used it; one that was used, or that holds a lower ceiling somebody typed, is named for a person and never changed. Each change has its row in Governance › Audit. No payroll, payslip, voucher, return or month changes: a payroll already approved keeps the wages its PF was worked on, and a draft is prepared again before it is approved. Safe to run twice: a version already right is left alone',
		half: 'expand',
		up: () => bringPfCeilingToPayrollRules(),
	},
	{
		id: '0148-challans-in-no-return',
		description:
			'Delivery challans of parcels (26 Dec 2026): a challan is dated the day its parcel left, so one whose parcel was keyed after that month’s GSTR-1 was closed stood in a table 13 already filed and in no later one. A challan is told its return as it is issued now. This step tells the ones issued before: each goes into the first GSTR-1 of its GSTIN that is still open, and is named with that month. One goes into none when the last day for a paper entered late has passed, and is named for the accountant. No challan, number, parcel, order, voucher or return changes: a draft that gets one says that its figures changed and is prepared again. Safe to run twice: a challan told its return is left alone',
		half: 'expand',
		up: () => reportChallansInNoReturn(),
	},
	{
		id: '0149-categories-under-moved-parents',
		description:
			'Categories under a moved one (27 Dec 2026): a category given another parent took its new place, but those under it kept the line of the old one, so their products went on taking the delivery charges, zone prices and sales of the parent the branch had left. A category’s save takes those under it along now. This step works out the line of every category from its parent alone and writes only the ones that say something else. Prices change with it: each corrected category is named with its old and its new line, and with how many of its live products have another delivery charge, zone price or sale price. The search entries of its products and the Insights rows of the orders that sold from it are asked for in the same transaction. Named for a person and never changed: categories standing under one another in a circle, one whose parent is not there, and a place in the menu that is not where its category says. No product, charge, zone, sale, order or menu place is written. Safe to run twice: a line already right is left alone',
		half: 'expand',
		up: () => putCategoryPlacesRight(),
	},
	{
		id: '0150-closed-day-to-month-locks',
		description:
			'Books closed up to (26 Dec 2026): the day in Settings › Purchases and stock was a lock of its own beside Accounts › Periods and locks, and refused what the month locks let onto the first open day. The box now sets and reads the ordinary month locks of purchases and stock. This step turns the day already saved into those locks: every month from the start of the books up to it, that isn’t locked yet, with a row in Governance › Audit. A day inside a month closes the months before it, and the days left open are named here. The saved day stays for a rollback; no entry, bill, stock or amount changes. Safe to run twice: a lock that stands is left alone',
		half: 'expand',
		up: () => closedDayToMonthLocks(),
	},
	{
		id: '0151-counter-sales-say-paid',
		description:
			'Counter sales (31 Dec 2026): the order of a sale at the till said "paid 0" and its whole total as due, beside its status "Paid", because its summary was worked out without its payments. The till works it out with them now. This step puts the orders already stored right: paid is the total and nothing is due, wherever the payments that came in come to the total. A sale with a return or a refund had its summary worked out again from the payments and is left alone. One whose payments don’t come to its total is named for a person. No payment, invoice, voucher, stock or day changes. Safe to run twice: an order that says it is paid is left alone',
		half: 'expand',
		up: () => counterSalesSayPaid(),
	},
	{
		id: '0152-parcel-rows-of-their-own',
		description:
			'Couriers’ bills (2 Jan 2027): the rows of a delivery partner’s list stood inside the bill’s link, 5,000 at most. Each is a record of its own now, so a bill takes a list of any length. This step writes the rows of every bill already matched as records, in their order and with their parcel, amount, reason and note, and names on the link the list that counts. The rows inside the link stay for a rollback; nothing reads them. No bill, voucher, parcel, order or amount changes. Safe to run twice: a link whose rows are records already is left alone',
		half: 'expand',
		up: () => giveParcelRowsRecords(),
	},
	{
		id: '0153-parcel-rows-saved-meanwhile',
		description:
			'Couriers’ bills (2 Jan 2027): step 0152 once more, when the release before has stopped. A bill matched with that release after step 0152 has its rows inside its link again; they become records and take the place of those the first step wrote for it. Until then the new release shows such a bill as it was and refuses a change of it, so nothing is lost. No bill, voucher, parcel, order or amount changes. Safe to run twice: a link whose rows are records already is left alone',
		half: 'contract',
		up: () => giveParcelRowsRecords(),
	},
	{
		id: '0156-open-dispute-key',
		description:
			'Payment disputes (audit A-44): one payment could have two cases open at once, and each took the whole payment out of the books. Reads the draft and open cases: a payment with more than one is named with its order and its cases for a person, and the unique key waits; with none, the key is built. No dispute, entry or order changes. Safe to run twice: a key in place is left alone',
		half: 'expand',
		up: () => keepOneOpenDisputePerPayment(),
	},
	{
		id: '0158-shop-details-from-their-places',
		description:
			'Shop details (2 Jan 2027): the names, the GSTIN and the address on Settings › Shop details were typed a second time there, beside Settings › Company, the GST registrations and the locations, and papers could print the older of the two. Only the phone and the email are typed there now; the rest is read where it is typed. This step writes down by their ids the home registration and the location that is the principal place of business, found as before by the GSTIN and the PIN code typed there, so they stay the same when either changes. What was typed there stays on the record for a rollback; a detail that reads otherwise in its own place is named here for a person, since papers made from now on carry that one. No paper, registration, location, supplier or tax type changes. Safe to run twice: a record that names both is left alone',
		half: 'expand',
		up: () => nameShopDetailsPlaces(),
	},
	{
		id: '0159-photos-of-product-drafts',
		description:
			'Product drafts (2 Jan 2027): a draft keeps the form as it is, with the pictures of its variants in places no lookup could name, so Media said that such a photo is used nowhere, and it could go to the Trash and be deleted for good. A draft lists the photos it holds beside its form now, in the same save. This step writes the list for the drafts saved before. Nothing else of a draft changes, not even the day it was saved, and no photo is touched: one that lies in the Trash already stays there and is no longer deleted for good while a draft names it. Safe to run twice: a list that is right is left alone',
		half: 'expand',
		up: () => listPhotosOfDrafts(),
	},
	{
		id: '0160-customers-who-finished',
		description:
			'Customers who finished signing up (2 Jan 2027): staff could set an account to Disabled and then to Active although its customer never opened the activation link, and so never accepted the terms. An account keeps the moment its customer finished now, and staff make only such an account active. This step writes the moment for the accounts from before: the day of their answer to the terms, or else of the password they set, the Google or Facebook account they came with, or a sign-in. An account that is active with none of them counts as finished on the day it was made, so nobody who can sign in is locked out. It says how many there are of each kind, and how many never finished; they get a new link before they can be active. Nothing else of an account changes, not its status either. Safe to run twice: an account with a moment is left alone',
		half: 'expand',
		up: () => markCustomersWhoFinished(),
	},
];
