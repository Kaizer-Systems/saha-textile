import { describe, expect, it, vi } from 'vitest';

import { DATA_MIGRATIONS } from '../src/release/data-migrations';

/** Each listed step hands over to its migration; the migrations themselves are tested on the database. */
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
vi.mock('../src/migrations/variant-picture-version', () => ({
	fillVariantPictureVersions: step('fillVariantPictureVersions'),
}));
vi.mock('../src/migrations/starter-template-sources', () => ({
	fitStarterTemplateSources: step('fitStarterTemplateSources'),
}));
vi.mock('../src/migrations/website-stock', () => ({
	keepStoreStockOffTheWebsite: step('keepStoreStockOffTheWebsite'),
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
			'followFirstSendForPaymentReminders',
		]);
		expect(new Set(DATA_MIGRATIONS.map((row) => row.id)).size).toBe(DATA_MIGRATIONS.length);
	});
});
