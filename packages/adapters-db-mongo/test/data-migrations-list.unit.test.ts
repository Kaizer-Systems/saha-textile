import { describe, expect, it, vi } from 'vitest';

import { DATA_MIGRATIONS } from '../src/release/data-migrations';

/**
 * Each listed step hands over to its migration; the migrations themselves are tested on the database. A new step adds
 * two lines here: its module's stand-in, and its function at its place in the expected order.
 */
const { calls, step } = vi.hoisted(() => {
	const calls: string[] = [];
	return { calls, step: (name: string) => async () => void calls.push(name) };
});

vi.mock('../src/migrations/bundles-v2', () => ({
	convertBundlesToLevels: step('convertBundlesToLevels'),
	seedBundlePriceMethods: step('seedBundlePriceMethods'),
	showProductsOnShop: step('showProductsOnShop'),
}));
vi.mock('../src/migrations/document-formats', () => ({ seedDocumentFormatsStep: step('seedDocumentFormatsStep') }));
vi.mock('../src/migrations/countries-not-offered', () => ({
	listCountriesNotOnMsg91: step('listCountriesNotOnMsg91'),
}));
vi.mock('../src/migrations/email-template-ids', () => ({ fillEmailTemplateIds: step('fillEmailTemplateIds') }));
vi.mock('../src/migrations/fx-launch-symbols', () => ({
	writeLaunchCurrencySymbols: step('writeLaunchCurrencySymbols'),
}));
vi.mock('../src/migrations/legal-pages', () => ({ seedLegalPages: step('seedLegalPages') }));
vi.mock('../src/migrations/message-templates-per-channel', () => ({
	splitMessageTemplatesByChannel: step('splitMessageTemplatesByChannel'),
}));
vi.mock('../src/migrations/newsletter-confirm-template', () => ({
	addNewsletterConfirmTemplate: step('addNewsletterConfirmTemplate'),
}));
vi.mock('../src/migrations/newsletter-confirm-template-id', () => ({
	fillNewsletterConfirmTemplateId: step('fillNewsletterConfirmTemplateId'),
}));
vi.mock('../src/migrations/offer-sms-hours-settled', () => ({
	settleOfferSmsHours: step('settleOfferSmsHours'),
}));
vi.mock('../src/migrations/order-number-format', () => ({
	setOwnerOrderNumberFormat: step('setOwnerOrderNumberFormat'),
}));
vi.mock('../src/migrations/orders-businesses-zones', () => ({
	prepareOrdersBusinessesAndZones: step('prepareOrdersBusinessesAndZones'),
}));
vi.mock('../src/migrations/mailbox-rights', () => ({ giveMailboxAccessRights: step('giveMailboxAccessRights') }));
vi.mock('../src/migrations/payment-voucher-tds-fields', () => ({
	addPaymentVoucherTdsFields: step('addPaymentVoucherTdsFields'),
}));
vi.mock('../src/migrations/payment-reminder-schedule', () => ({
	followFirstSendForPaymentReminders: step('followFirstSendForPaymentReminders'),
}));
vi.mock('../src/migrations/payroll-expense-roles', () => ({
	givePayrollExpenseRoles: step('givePayrollExpenseRoles'),
}));
vi.mock('../src/migrations/media-versions', () => ({
	addCardWidth600: step('addCardWidth600'),
	addProfileSizes: step('addProfileSizes'),
	addSwatchV2Width360: step('addSwatchV2Width360'),
	raiseProfileUploadLimit: step('raiseProfileUploadLimit'),
	seedProfilesAndNameVersions: step('seedProfilesAndNameVersions'),
	widenProfileTypes: step('widenProfileTypes'),
}));
vi.mock('../src/migrations/purchase-bill-years', () => ({ keyPurchaseBillsByYear: step('keyPurchaseBillsByYear') }));
vi.mock('../src/migrations/purchases-at-location', () => ({
	placePurchasesAtDefaultLocation: step('placePurchasesAtDefaultLocation'),
}));
vi.mock('../src/migrations/receipt-tds-rows', () => ({ addReceiptTdsRows: step('addReceiptTdsRows') }));
vi.mock('../src/migrations/statement-formats', () => ({
	moveStatementsIntoFormats: step('moveStatementsIntoFormats'),
}));
vi.mock('../src/migrations/stock-alerts-waiting-only', () => ({
	keepOnlyWaitingStockAlerts: step('keepOnlyWaitingStockAlerts'),
}));
vi.mock('../src/migrations/documents-own-location', () => ({
	printDocumentsAtTheirLocation: step('printDocumentsAtTheirLocation'),
}));
vi.mock('../src/migrations/shipping-premade', () => ({
	seedPremadeShippingRuleSets: step('seedPremadeShippingRuleSets'),
}));
vi.mock('../src/migrations/commission-premade', () => ({
	seedPremadeCommissionRuleSets: step('seedPremadeCommissionRuleSets'),
}));
vi.mock('../src/migrations/tax-invoice-salesman-line', () => ({
	addSalesmanToStarterTaxInvoices: step('addSalesmanToStarterTaxInvoices'),
}));
vi.mock('../src/migrations/refund-voucher-per-event', () => ({
	refundVouchersPerEvent: step('refundVouchersPerEvent'),
}));
vi.mock('../src/migrations/purchase-number-series', () => ({
	keepPurchaseNumberSeries: step('keepPurchaseNumberSeries'),
}));
vi.mock('../src/migrations/issued-numbers-fill', () => ({
	fillRegisterOfIssuedNumbers: step('fillRegisterOfIssuedNumbers'),
}));
vi.mock('../src/migrations/resubmitted-sms-template-ids', () => ({
	replaceResubmittedSmsTemplateIds: step('replaceResubmittedSmsTemplateIds'),
}));
vi.mock('../src/migrations/account-hold-catch-up', () => ({
	chargeOnAccountOrdersFromInvoices: step('chargeOnAccountOrdersFromInvoices'),
}));
vi.mock('../src/migrations/users-and-roles', () => ({
	prepareRolesForUsersAndRoles: step('prepareRolesForUsersAndRoles'),
	preparePeopleForUsersAndRoles: step('preparePeopleForUsersAndRoles'),
}));
vi.mock('../src/migrations/todays-home-page', () => ({ seedTodaysHomePage: step('seedTodaysHomePage') }));
vi.mock('../src/migrations/document-formats-signatures', () => ({
	upgradeDocumentFormatsForSignatures: step('upgradeDocumentFormatsForSignatures'),
}));
vi.mock('../src/migrations/wallet-refund-policy', () => ({
	updateWalletRefundPolicy: step('updateWalletRefundPolicy'),
}));
vi.mock('../src/migrations/pf-ceiling-sept-2026', () => ({
	bringPfCeilingToPayrollRules: step('bringPfCeilingToPayrollRules'),
}));
vi.mock('../src/migrations/paypal-refund-words', () => ({
	takePayPalShareOutOfPolicies: step('takePayPalShareOutOfPolicies'),
}));
vi.mock('../src/migrations/variant-picture-version', () => ({
	fillVariantPictureVersions: step('fillVariantPictureVersions'),
}));
vi.mock('../src/migrations/starter-template-sources', () => ({
	fitStarterTemplateSources: step('fitStarterTemplateSources'),
}));
vi.mock('../src/migrations/website-stock', () => ({
	keepStoreStockOffTheWebsite: step('keepStoreStockOffTheWebsite'),
}));
vi.mock('../src/migrations/users-and-roles-moves', () => ({
	carryStepsMovedByThePlaceGuard: step('carryStepsMovedByThePlaceGuard'),
}));
vi.mock('../src/migrations/purchase-return-note-series', () => ({
	givePurchaseReturnsTheirOwnSeries: step('givePurchaseReturnsTheirOwnSeries'),
}));
vi.mock('../src/migrations/vouchers-per-registration', () => ({
	countVouchersPerRegistration: step('countVouchersPerRegistration'),
}));
vi.mock('../src/migrations/number-series-that-repeat', () => ({
	listNumberSeriesThatRepeat: step('listNumberSeriesThatRepeat'),
}));
vi.mock('../src/migrations/order-child-number-keys', () => ({
	keepOrderChildNumbersOnce: step('keepOrderChildNumbersOnce'),
}));
vi.mock('../src/migrations/line-registration-stamps', () => ({
	stampLinesWithTheirRegistration: step('stampLinesWithTheirRegistration'),
}));
vi.mock('../src/migrations/accounts-once-keys', () => ({
	keepChallansAndImportsOnce: step('keepChallansAndImportsOnce'),
}));
vi.mock('../src/migrations/invoice-credit-due-days', () => ({
	fillInvoiceCreditDueDays: step('fillInvoiceCreditDueDays'),
}));
vi.mock('../src/migrations/features-at-start', () => ({
	startNewDatabaseWithFeaturesOn: step('startNewDatabaseWithFeaturesOn'),
}));
vi.mock('../src/migrations/receipts-reversed-apart', () => ({
	listReceiptsReversedApartFromTheirOrders: step('listReceiptsReversedApartFromTheirOrders'),
}));
vi.mock('../src/migrations/email-pictures-first-home', () => ({
	listEmailPicturesAtFirstHome: step('listEmailPicturesAtFirstHome'),
}));
vi.mock('../src/migrations/account-hold-not-on-account', () => ({
	takeBackChargesOfOrdersNotOnAccount: step('takeBackChargesOfOrdersNotOnAccount'),
}));
vi.mock('../src/migrations/receipt-tds-rows-left-out', () => ({
	addReceiptTdsRowsLeftOut: step('addReceiptTdsRowsLeftOut'),
}));
vi.mock('../src/migrations/payroll-records-to-check', () => ({
	listSalaryPaymentsBookedAtOneLocation: step('listSalaryPaymentsBookedAtOneLocation'),
	listPenaltyMonthsOnNamedShifts: step('listPenaltyMonthsOnNamedShifts'),
	listTaxAdjustmentsHeldAsOtherDeductions: step('listTaxAdjustmentsHeldAsOtherDeductions'),
}));
vi.mock('../src/migrations/employee-login-key', () => ({
	keepOneLoginPerEmployee: step('keepOneLoginPerEmployee'),
}));
vi.mock('../src/migrations/counter-bill-line-categories', () => ({
	fillCounterBillLineCategories: step('fillCounterBillLineCategories'),
}));
vi.mock('../src/migrations/pay-links-not-stored', () => ({
	blankStoredPayLinks: step('blankStoredPayLinks'),
}));
vi.mock('../src/migrations/saved-addresses-to-correct', () => ({
	listSavedAddressesToCorrect: step('listSavedAddressesToCorrect'),
}));
vi.mock('../src/migrations/paypal-fee-and-exchange', () => ({
	keepPayPalFeeAndExchangeApart: step('keepPayPalFeeAndExchangeApart'),
}));
vi.mock('../src/migrations/checkout-order-key', () => ({
	keepOneOrderPerCheckout: step('keepOneOrderPerCheckout'),
}));
vi.mock('../src/migrations/suppliers-to-complete', () => ({
	listSuppliersToComplete: step('listSuppliersToComplete'),
}));
vi.mock('../src/migrations/supplier-bill-keys', () => ({
	fillSupplierBillRegister: step('fillSupplierBillRegister'),
}));
vi.mock('../src/migrations/suppliers-on-papers', () => ({
	keepSuppliersOnPapers: step('keepSuppliersOnPapers'),
}));
vi.mock('../src/migrations/parcel-end-states', () => ({
	markParcelsThatCameBackOrWereLost: step('markParcelsThatCameBackOrWereLost'),
}));
vi.mock('../src/migrations/insights-credit-rows', () => ({
	remakeInsightsRows: step('remakeInsightsRows'),
}));
vi.mock('../src/migrations/set-stock-worked-out-again', () => ({
	workOutEverySetAgain: step('workOutEverySetAgain'),
}));
vi.mock('../src/migrations/extras-with-see', () => ({
	giveSeeWithExtras: step('giveSeeWithExtras'),
}));
vi.mock('../src/migrations/msg91-sms-template-ids', () => ({
	fillMsg91SmsTemplateIds: step('fillMsg91SmsTemplateIds'),
}));
vi.mock('../src/migrations/fixed-asset-ledgers', () => ({
	giveFixedAssetLedgersTheirRoles: step('giveFixedAssetLedgersTheirRoles'),
}));
vi.mock('../src/migrations/tds-deductions-tied', () => ({
	tieTdsDeductions: step('tieTdsDeductions'),
}));
vi.mock('../src/migrations/emails-approved-at-msg91', () => ({
	approveEmailsMsg91Approved: step('approveEmailsMsg91Approved'),
}));
vi.mock('../src/migrations/coupon-uses-follow-orders', () => ({
	keepCheckoutKeyAndCouponUsesInStep: step('keepCheckoutKeyAndCouponUsesInStep'),
}));
vi.mock('../src/migrations/bills-to-check', () => ({ listBillsToCheck: step('listBillsToCheck') }));
vi.mock('../src/migrations/planned-reversals-to-check', () => ({
	listPlannedReversalsNotMade: step('listPlannedReversalsNotMade'),
}));
vi.mock('../src/migrations/books-start-with-import', () => ({
	compareBooksStartWithImport: step('compareBooksStartWithImport'),
}));
vi.mock('../src/migrations/gst-credit-by-return', () => ({
	keepWhatReturnsClaimed: step('keepWhatReturnsClaimed'),
}));
vi.mock('../src/migrations/payout-holds', () => ({
	givePayoutsTheirReferences: step('givePayoutsTheirReferences'),
}));
vi.mock('../src/migrations/advances-read-wrongly', () => ({
	listAdvancesReadWrongly: step('listAdvancesReadWrongly'),
}));
vi.mock('../src/migrations/tds-challans-by-line', () => ({
	tieChallansToTheirLines: step('tieChallansToTheirLines'),
}));
vi.mock('../src/migrations/debts-left-on-advances', () => ({
	listDebtsLeftOnAdvances: step('listDebtsLeftOnAdvances'),
}));
vi.mock('../src/migrations/staff-advances-off-their-entries', () => ({
	listAdvancesOffTheirEntries: step('listAdvancesOffTheirEntries'),
}));
vi.mock('../src/migrations/challans-in-no-return', () => ({
	reportChallansInNoReturn: step('reportChallansInNoReturn'),
}));
vi.mock('../src/migrations/category-places', () => ({
	putCategoryPlacesRight: step('putCategoryPlacesRight'),
}));
vi.mock('../src/migrations/counter-phones-as-numbers', () => ({
	readCounterPhonesAsNumbers: step('readCounterPhonesAsNumbers'),
}));
vi.mock('../src/migrations/reverse-charge-bills-to-check', () => ({
	listReverseChargeBillsToCheck: step('listReverseChargeBillsToCheck'),
}));
vi.mock('../src/migrations/last-prices-paid', () => ({
	keepLastPricesPaid: step('keepLastPricesPaid'),
}));
vi.mock('../src/migrations/transferred-pieces-entry', () => ({
	linkTransferredPieces: step('linkTransferredPieces'),
}));
vi.mock('../src/migrations/recurring-entries-stuck', () => ({
	moveStuckRecurringEntriesOn: step('moveStuckRecurringEntriesOn'),
}));
vi.mock('../src/migrations/payment-vouchers-of-reversed-payments', () => ({
	cancelVouchersOfReversedPayments: step('cancelVouchersOfReversedPayments'),
}));
vi.mock('../src/migrations/dispute-holds', () => ({
	holdOrdersOfOpenDisputes: step('holdOrdersOfOpenDisputes'),
}));
vi.mock('../src/migrations/credit-note-gave-back', () => ({
	keepWhatCreditNoteRefundsGaveBack: step('keepWhatCreditNoteRefundsGaveBack'),
}));
vi.mock('../src/migrations/account-money-catch-up', () => ({
	bringAccountsToTheirOrdersMoney: step('bringAccountsToTheirOrdersMoney'),
}));
vi.mock('../src/migrations/search-word-name-keys', () => ({
	fillSearchWordNameKeys: step('fillSearchWordNameKeys'),
}));
vi.mock('../src/migrations/bonus-paid-in-one-entry', () => ({
	keepBonusesPaidInOneEntry: step('keepBonusesPaidInOneEntry'),
}));
vi.mock('../src/migrations/demo-tags-off-products', () => ({
	takeDemoTagsOffProducts: step('takeDemoTagsOffProducts'),
}));
vi.mock('../src/migrations/open-orders-own-figures', () => ({
	bringOpenedOrdersToTheirOwnFigures: step('bringOpenedOrdersToTheirOwnFigures'),
}));
vi.mock('../src/migrations/invoice-emails-approved', () => ({
	approveInvoiceEmails: step('approveInvoiceEmails'),
}));
vi.mock('../src/migrations/set-offs-outside-the-books', () => ({
	listSetOffsOutsideBooks: step('listSetOffsOutsideBooks'),
}));
vi.mock('../src/migrations/closed-day-to-month-locks', () => ({
	closedDayToMonthLocks: step('closedDayToMonthLocks'),
}));
vi.mock('../src/migrations/open-dispute-key', () => ({
	keepOneOpenDisputePerPayment: step('keepOneOpenDisputePerPayment'),
}));
vi.mock('../src/migrations/counter-sales-say-paid', () => ({
	counterSalesSayPaid: step('counterSalesSayPaid'),
}));
vi.mock('../src/migrations/shop-details-from-their-places', () => ({
	nameShopDetailsPlaces: step('nameShopDetailsPlaces'),
}));
vi.mock('../src/migrations/parcel-rows-of-their-own', () => ({
	giveParcelRowsRecords: step('giveParcelRowsRecords'),
}));
vi.mock('../src/migrations/photos-of-product-drafts', () => ({
	listPhotosOfDrafts: step('listPhotosOfDrafts'),
}));
vi.mock('../src/migrations/customers-who-finished', () => ({
	markCustomersWhoFinished: step('markCustomersWhoFinished'),
}));

describe('the release data migrations list', () => {
	it('runs each step’s own migration, in the listed order', async () => {
		for (const migration of DATA_MIGRATIONS) await migration.up();
		expect(calls).toEqual([
			'seedProfilesAndNameVersions',
			'addProfileSizes',
			'seedLegalPages',
			'widenProfileTypes',
			'seedTodaysHomePage',
			'addCardWidth600',
			'giveMailboxAccessRights',
			'seedPremadeShippingRuleSets',
			'writeLaunchCurrencySymbols',
			'prepareOrdersBusinessesAndZones',
			'setOwnerOrderNumberFormat',
			'addSwatchV2Width360',
			'seedBundlePriceMethods',
			'convertBundlesToLevels',
			'showProductsOnShop',
			'seedDocumentFormatsStep',
			'addPaymentVoucherTdsFields',
			'givePayrollExpenseRoles',
			'updateWalletRefundPolicy',
			'upgradeDocumentFormatsForSignatures',
			'raiseProfileUploadLimit',
			'placePurchasesAtDefaultLocation',
			'keepStoreStockOffTheWebsite',
			'moveStatementsIntoFormats',
			'printDocumentsAtTheirLocation',
			'addReceiptTdsRows',
			'fillVariantPictureVersions',
			'keyPurchaseBillsByYear',
			'fitStarterTemplateSources',
			'fillEmailTemplateIds',
			'splitMessageTemplatesByChannel',
			'keepOnlyWaitingStockAlerts',
			'addNewsletterConfirmTemplate',
			'fillNewsletterConfirmTemplateId',
			'seedPremadeCommissionRuleSets',
			'addSalesmanToStarterTaxInvoices',
			'refundVouchersPerEvent',
			'keepPurchaseNumberSeries',
			'fillRegisterOfIssuedNumbers',
			'replaceResubmittedSmsTemplateIds',
			'prepareRolesForUsersAndRoles',
			'preparePeopleForUsersAndRoles',
			'chargeOnAccountOrdersFromInvoices',
			'carryStepsMovedByThePlaceGuard',
			'givePurchaseReturnsTheirOwnSeries',
			'countVouchersPerRegistration',
			'listNumberSeriesThatRepeat',
			'keepOrderChildNumbersOnce',
			'stampLinesWithTheirRegistration',
			'keepChallansAndImportsOnce',
			'fillInvoiceCreditDueDays',
			'startNewDatabaseWithFeaturesOn',
			'listReceiptsReversedApartFromTheirOrders',
			'listEmailPicturesAtFirstHome',
			'takeBackChargesOfOrdersNotOnAccount',
			'addReceiptTdsRowsLeftOut',
			'listSalaryPaymentsBookedAtOneLocation',
			'listPenaltyMonthsOnNamedShifts',
			'keepOneLoginPerEmployee',
			'listTaxAdjustmentsHeldAsOtherDeductions',
			'fillCounterBillLineCategories',
			'followFirstSendForPaymentReminders',
			'blankStoredPayLinks',
			'listSavedAddressesToCorrect',
			'keepPayPalFeeAndExchangeApart',
			'keepOneOrderPerCheckout',
			'listSuppliersToComplete',
			'fillSupplierBillRegister',
			'keepSuppliersOnPapers',
			'markParcelsThatCameBackOrWereLost',
			'remakeInsightsRows',
			'workOutEverySetAgain',
			'giveSeeWithExtras',
			'fillMsg91SmsTemplateIds',
			'giveFixedAssetLedgersTheirRoles',
			'tieTdsDeductions',
			'approveEmailsMsg91Approved',
			'keepCheckoutKeyAndCouponUsesInStep',
			'compareBooksStartWithImport',
			'listBillsToCheck',
			'listPlannedReversalsNotMade',
			'listReverseChargeBillsToCheck',
			'keepWhatReturnsClaimed',
			'givePayoutsTheirReferences',
			'listAdvancesReadWrongly',
			'remakeInsightsRows',
			'listCountriesNotOnMsg91',
			'settleOfferSmsHours',
			'keepLastPricesPaid',
			'linkTransferredPieces',
			'moveStuckRecurringEntriesOn',
			'cancelVouchersOfReversedPayments',
			'keepWhatCreditNoteRefundsGaveBack',
			'bringAccountsToTheirOrdersMoney',
			'fillSearchWordNameKeys',
			'holdOrdersOfOpenDisputes',
			'keepBonusesPaidInOneEntry',
			'takeDemoTagsOffProducts',
			'bringOpenedOrdersToTheirOwnFigures',
			'approveInvoiceEmails',
			'listSetOffsOutsideBooks',
			'listDebtsLeftOnAdvances',
			'tieChallansToTheirLines',
			'listAdvancesOffTheirEntries',
			'readCounterPhonesAsNumbers',
			'takePayPalShareOutOfPolicies',
			'bringPfCeilingToPayrollRules',
			'reportChallansInNoReturn',
			'putCategoryPlacesRight',
			'closedDayToMonthLocks',
			'counterSalesSayPaid',
			// Before the change-over, and once more after it.
			'giveParcelRowsRecords',
			'giveParcelRowsRecords',
			'keepOneOpenDisputePerPayment',
			'nameShopDetailsPlaces',
			'listPhotosOfDrafts',
			'markCustomersWhoFinished',
		]);
		expect(new Set(DATA_MIGRATIONS.map((row) => row.id)).size).toBe(DATA_MIGRATIONS.length);
	});
});
