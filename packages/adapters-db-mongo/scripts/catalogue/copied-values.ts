/**
 * Every value a collection copies from another one, and how the copy follows its source (owner, 19 Dec 2026, brief
 * "Refunds, fees and draft entries" C3).
 *
 * - `sameStep`: written in the transaction that changes the source.
 * - `queue`: a refresh works it out again; the file named asks for it in the source's transaction.
 * - `asIssued`: kept on purpose as it was that day (a posted document keeps the name, GSTIN and address of its day).
 * - `open`: nothing carries a change over yet; `note` says what is wrong. Repaired, its line changes.
 *
 * A path covers everything under it. A stored field whose name looks copied (`looksCopied`) stands here or in
 * `OWN_VALUES`; `test/copied-values.test.ts` stops at a new one that is in neither, so its author says how it follows.
 */
export interface CopiedValue {
	/** The field it is copied or added up from. */
	from: string;
	follows: 'sameStep' | 'queue' | 'asIssued' | 'open';
	/** The file that writes the copy; for a queue, the one that asks for the refresh. */
	by: string;
	/** For a queue: the call in that file that asks for it. */
	asks?: string;
	note?: string;
	/**
	 * The file that carries it over on the day a detail typed ahead begins: a company's, a registration's or a location's
	 * name or address changes by itself that day (`core-domain/src/details`), and no save is there to take its copies along.
	 */
	onItsDay?: string;
}

const API = 'apps/api/src';
const STORE = 'packages/adapters-db-mongo/src/repositories';

const asIssued = (from: string, by: string): CopiedValue => ({ from, follows: 'asIssued', by });
const sameStep = (from: string, by: string): CopiedValue => ({ from, follows: 'sameStep', by });
const queue = (from: string, by: string, asks: string): CopiedValue => ({ from, follows: 'queue', by, asks });
const open = (from: string, by: string, note: string): CopiedValue => ({ from, follows: 'open', by, note });

export const COPIED_VALUES: Readonly<Record<string, CopiedValue>> = {
	// Customers and staff
	// A line of the bell counts as unread again once it holds more than the person had read, so the number stays as read.
	'adminUsers.bellRead.count': asIssued('the bell’s count when it was read', `${STORE}/bell-read.repository.ts`),
	'adminUsers.permissionsVersion': sameStep('roles.permissions', `${STORE}/auth.repository.ts`),
	'authSessions.roleAtLogin': asIssued('adminUsers.role', `${API}/auth/session.service.ts`),
	'customers.identities': sameStep('authIdentities', `${STORE}/customer.repository.ts`),
	// A yes names the address it was given for, so a new email or mobile turns that switch off (`contactChanged`), in the
	// step of the customer's own change and of one by staff.
	'marketingConsents.email': sameStep('customers.email', `${API}/consent/marketing-consent.service.ts`),
	'marketingConsents.sms': sameStep('customers.phone', `${API}/consent/marketing-consent.service.ts`),
	'marketingConsentEvents.destinations': asIssued('customers.email', `${STORE}/marketing-consent.repository.ts`),
	'marketingConsentEvents.admin': asIssued('adminUsers.displayName', `${API}/consent/marketing-consent.service.ts`),
	'documentLocks.holderName': asIssued('adminUsers.displayName', `${API}/ledger/ledger.service.ts`),
	'documentSignatures.savedByName': asIssued(
		'adminUsers.displayName',
		`${API}/documents/document-signatures.service.ts`,
	),
	// The four below are never shown while the account is there: the pages read the name it has now (`adminNames`).
	'insightCharts.ownerName': asIssued('adminUsers.displayName', `${STORE}/insights.repository.ts`),
	'insightBoards.ownerName': asIssued('adminUsers.displayName', `${STORE}/insights.repository.ts`),
	'reportDefinitions.createdByName': asIssued('adminUsers.displayName', `${API}/reports/report-builder.service.ts`),
	'voucherDrafts.createdByName': asIssued('adminUsers.displayName', `${API}/ledger/ledger.service.ts`),
	'oldDaySignOffs.byName': asIssued('adminUsers.displayName', `${API}/cash/cash.service.ts`),
	'employees.salaryHistory.acceptedByName': asIssued('adminUsers.displayName', `${API}/payroll/salary-revisions.ts`),

	// Catalogue, search, pictures
	// The names always; colours, a picture or a second line where the product still has what the attribute had. The products
	// follow part by part (`followAttributeChanges`), each whole in its part's step; one that is saved or copied before its
	// turn takes all of it in its own step (`CatalogService.optionsNamedNow`).
	'products.optionGroups': queue(
		'attributeDefinitions.terms',
		`${API}/catalog/taxonomy.service.ts`,
		'attributeChanges.ask(',
	),
	'products.ratingsSummary': sameStep('reviews.rating', `${API}/media/reviews.service.ts`),
	'ratingAggregates.count': sameStep('reviews.rating', `${API}/media/reviews.service.ts`),
	'products.basePriceINR': sameStep('productVariants.priceINR', `${API}/catalog/catalog.service.ts`),
	'products.onSale': sameStep('productVariants.salePriceINR', `${API}/catalog/catalog.service.ts`),
	// Visitors follow the row for the old address (`seoRedirects`), which is pointed at the replacement's new address.
	'productDrafts.assetIds': sameStep('productDrafts.form', `${STORE}/product-draft.repository.ts`),
	'products.replacementTarget.path': asIssued('products.slug', `${API}/catalog/catalog.service.ts`),
	'categories.path': sameStep('categories.name', `${API}/catalog/taxonomy.service.ts`),
	'categories.ancestors': sameStep('categories.parentId', `${API}/catalog/taxonomy.service.ts`),
	'categories.depth': sameStep('categories.parentId', `${API}/catalog/taxonomy.service.ts`),
	'categoryPlacements.pathCategoryIds': sameStep('categories.parentId', `${API}/catalog/taxonomy.service.ts`),
	'categoryPlacements.pathLabel': asIssued('categories.name', `${API}/catalog/taxonomy.service.ts`),
	'productVariants.stock.held': sameStep('inventoryLedger.heldDelta', `${STORE}/purchasing.repository.ts`),
	'locationStock.held': sameStep('inventoryLedger.heldDelta', `${STORE}/purchasing.repository.ts`),
	'inventoryLedger.balanceAfter': asIssued('productVariants.stock', `${STORE}/purchasing.repository.ts`),
	'inventoryLedger.heldAfter': asIssued('productVariants.stock', `${STORE}/purchasing.repository.ts`),
	'inventoryLedger.referenceNumber': asIssued('the paper that moved it', `${API}/purchasing/stock-writer.ts`),
	'inventoryCostLayers.sourceNumber': asIssued('the paper that brought it', `${STORE}/purchasing.repository.ts`),
	'emailPictures.photoName': asIssued('mediaAssets.displayName', `${API}/media/media-library.service.ts`),
	// Files that go with a record: the record is gone, so nothing renames them, and the worker asks who names each before it goes.
	'waitingMessages.files': asIssued('mediaAssets.derivatives', `${API}/infra/waiting-media-jobs.ts`),
	'shopEvents.saleRecord': asIssued('orders.lines', `${API}/events/event-clock.ts`),
	'shopEvents.launchReport': sameStep('shopEvents.launchList', `${STORE}/shop-event.repository.ts`),
	'productVariants.stock.offWebsite': queue(
		'locations.active',
		`${STORE}/location.repository.ts`,
		'websiteRecount: randomUUID()',
	),
	// Off for good when the product offered is discontinued, which never comes back.
	'productRelations.status': sameStep('products.status', `${API}/catalog/catalog.service.ts`),
	'mediaFolders.bytes': sameStep('mediaAssets', `${API}/media/media-library.service.ts`),
	'mediaFolders.files': sameStep('mediaAssets', `${API}/media/media-library.service.ts`),
	'productBundles.stock': queue(
		'productVariants.stock',
		`${API}/infra/followed-stock-movement.ts`,
		'queue.requestStockMoved(',
	),
	'products.tags': sameStep('productTags', `${API}/catalog/product-tags.service.ts`),
	countriesNotOffered: asIssued('the daily list of countries', `${API}/countries/countries-not-offered.service.ts`),
	legalPageRevisions: asIssued('legalPages', `${STORE}/legal-page.repository.ts`),
	// The rows with a mark, as they were when their file came to count; the rows they come from go then.
	fileImportRows: asIssued('the waiting rows of the import', `${STORE}/file-import.repository.ts`),
	// What the person is told a save was given the first time; the record keeps its number for good.
	'onceKeys.added.number': asIssued('the record that was added', `${STORE}/once-key.repository.ts`),

	// Orders and their papers
	'orders.balance': sameStep('payments, creditNotes, paymentDisputes', `${API}/admin-orders/admin-orders.service.ts`),
	'orders.paymentStatus': sameStep('payments, creditNotes', `${API}/admin-orders/admin-orders.service.ts`),
	'orders.parcelState': sameStep('shipments', `${API}/admin-orders/parcel-end-states.service.ts`),
	'orders.lines.categoryIds': asIssued('products.categoryIds', `${API}/admin-orders/admin-order-create.service.ts`),
	'orders.addresses': asIssued('customers.addresses', `${API}/admin-orders/admin-order-create.service.ts`),
	// An open order takes a business's new name, GSTIN and address only where somebody ticked it, in the step of that save.
	'orders.buyer': asIssued('customers, businesses', `${API}/admin-orders/admin-order-create.service.ts`),
	// Whom to write to, though: an unfinished order of a business follows its accounts contact.
	'orders.buyer.email': sameStep('suppliers.contacts', `${STORE}/orders-build.repository.ts`),
	'orders.buyer.mobile': sameStep('suppliers.contacts', `${STORE}/orders-build.repository.ts`),
	// The buyer a receipt already printed for an order that has taken new details since.
	'orders.buyerBefore': asIssued('orders.buyer', 'packages/core-domain/src/details/party-details.ts'),
	'orders.searchKeys': open(
		'customers.displayName',
		`${API}/admin/admin-customers.service.ts`,
		'A business’s rename is one step, a customer’s is two.',
	),
	'orders.lines.title': asIssued('products.title', `${API}/admin-orders/admin-order-create.service.ts`),
	'orders.lines.sku': asIssued('productVariants.sku', `${API}/admin-orders/admin-order-create.service.ts`),
	// An order is shown with the address its photo has today (`OrderPictures`), looked up by the line's `imageAssetId`.
	'orders.lines.imageUrl': asIssued('mediaAssets.derivatives', `${API}/shop-checkout/shop-checkout.service.ts`),
	'orders.lines.pricing': asIssued('priceZones.rules', `${API}/admin-orders/admin-order-create.service.ts`),
	'orders.lines.leftOut': asIssued('stockOutNotes', `${API}/stock-out-notes/stock-out-notes.service.ts`),
	'orders.lines.swapped': asIssued('stockOutNotes', `${API}/stock-out-notes/stock-out-notes.service.ts`),
	'orders.counterExchanges': asIssued('creditNotes', `${API}/counter/counter-exchange.service.ts`),
	'orders.eWayBill': sameStep('eDocuments', `${API}/admin-orders/admin-orders.service.ts`),
	'orders.giftCardDiscounts': sameStep('giftCardEntries', `${API}/admin-orders/admin-orders.service.ts`),
	'orders.giftCards.refundedAt': sameStep('creditNotes', `${API}/admin-orders/admin-orders.service.ts`),
	'orders.promoBacks': sameStep('orders.giftCardDiscounts', `${API}/admin-orders/admin-orders.service.ts`),
	'orders.history.byName': asIssued('adminUsers.displayName', `${API}/admin-orders/admin-orders.service.ts`),
	'orders.moneyLeft.usedOn': asIssued('orders.orderNumber', `${API}/admin-orders/admin-order-create.service.ts`),
	'orders.sameParcelAs': asIssued('orders.orderNumber', `${API}/admin-orders/admin-order-create.service.ts`),
	'orders.salesman': asIssued('employees.name', `${API}/counter/counter-sales.service.ts`),
	'orders.shipping.ruleSets': asIssued('shippingRuleSets.name', `${API}/admin-orders/admin-order-create.service.ts`),
	'orders.zone': asIssued('priceZones.name', `${API}/admin-orders/admin-order-create.service.ts`),
	'coupons.usedCount': sameStep('couponUses', `${STORE}/orders-build.repository.ts`),
	'customerWallets.balancePaise': sameStep('walletEntries', `${STORE}/wallet.repository.ts`),
	'walletEntries.balanceAfterINR': asIssued('customerWallets.balancePaise', `${STORE}/wallet.repository.ts`),
	'walletEntries.orderNumber': asIssued('orders.orderNumber', `${API}/wallet/wallet.service.ts`),
	'walletEntries.document': asIssued('creditNotes.number', `${API}/wallet/wallet.service.ts`),
	'giftCards.leftINR': sameStep('giftCardLots.leftINR', `${STORE}/gift-card.repository.ts`),
	'giftCards.status': sameStep('giftCardLots', `${API}/gift-cards/gift-cards.service.ts`),
	'giftCards.nextExpiresOn': sameStep('giftCardLots.expiresOn', `${API}/gift-cards/gift-cards.service.ts`),
	'giftCards.boughtBy': asIssued('orders.buyer', `${API}/gift-cards/gift-cards.service.ts`),
	// The admin's list, its search and the card's page read the account's name of now; this one stands for a deleted account.
	'giftCards.heldBy.name': asIssued('customers.displayName', `${API}/gift-cards/gift-cards.service.ts`),
	'giftCards.designName': asIssued('giftCardDesigns.name', `${API}/gift-cards/gift-cards.service.ts`),
	'giftCards.orderNumber': asIssued('orders.orderNumber', `${API}/gift-cards/gift-cards.service.ts`),
	'giftCards.promo': asIssued('adminUsers.displayName', `${API}/gift-cards/gift-cards.service.ts`),
	'orders.giftCards.designName': asIssued('giftCardDesigns.name', `${API}/gift-cards/gift-cards.service.ts`),
	'giftCardEntries.balanceINR': asIssued('giftCardLots.leftINR', `${API}/gift-cards/gift-cards.service.ts`),
	'giftCardEntries.cardBalanceINR': asIssued('giftCards.leftINR', `${API}/gift-cards/gift-cards.service.ts`),
	'giftCardEntries.document': asIssued('creditNotes.number', `${API}/gift-cards/gift-cards.service.ts`),
	'giftCardEntries.orderNumber': asIssued('orders.orderNumber', `${API}/gift-cards/gift-cards.service.ts`),
	'giftCardEntries.voucherNumber': asIssued('journalVouchers.number', `${API}/gift-cards/gift-cards.service.ts`),
	'giftCardLots.leftINR': sameStep('giftCardEntries', `${STORE}/gift-card.repository.ts`),
	'giftCards.fromName': asIssued('orders.giftCards.fromName', `${API}/gift-cards/gift-cards.service.ts`),
	'giftCards.recipientEmail': asIssued('orders.giftCards.recipientEmail', `${API}/gift-cards/gift-cards.service.ts`),
	'giftCards.recipientName': asIssued('orders.giftCards.recipientName', `${API}/gift-cards/gift-cards.service.ts`),
	'giftCardLots.source': asIssued('orders.orderNumber', `${API}/gift-cards/gift-cards.service.ts`),
	'payments.refundedINR': sameStep('payments', `${API}/admin-orders/admin-orders.service.ts`),
	'payments.giftCardDraws': sameStep('giftCardEntries', `${API}/gift-cards/gift-cards.service.ts`),
	'payments.from.orderNumber': asIssued('orders.orderNumber', `${API}/admin-orders/admin-order-create.service.ts`),
	'payments.instrumentName': asIssued('paymentMethods.name', `${API}/payment-methods/payment-methods.service.ts`),
	'payments.methodName': asIssued('paymentMethods.name', `${API}/payment-methods/payment-methods.service.ts`),
	'payments.placeName': asIssued('locations.name', `${API}/admin-orders/admin-orders.service.ts`),
	'paymentMethods.used': sameStep('payments', `${API}/payment-methods/payment-methods.service.ts`),
	'paymentDisputes.orderNumber': asIssued('orders.orderNumber', `${API}/disputes/payment-disputes.service.ts`),
	'paymentDisputes.recoveries': asIssued('payments', `${API}/disputes/payment-disputes.service.ts`),
	'paypalRefunds.against': asIssued('creditNotes.number', `${API}/admin-orders/admin-orders.service.ts`),
	'paypalRefunds.orderNumber': asIssued('orders.orderNumber', `${API}/admin-orders/admin-orders.service.ts`),
	refundVouchers: asIssued(
		'payments.receiptNumber, orders.orderNumber',
		`${API}/admin-orders/admin-orders.service.ts`,
	),
	'refundVouchers.giftCardLots': asIssued('giftCardLots.paidINR', `${API}/returns/refund-vouchers.service.ts`),
	orderReturns: asIssued('orders, taxInvoices', `${API}/returns/returns.service.ts`),
	creditNotes: asIssued('taxInvoices, orders', `${API}/returns/returns.service.ts`),
	'creditNotes.refund': asIssued('giftCardLots.paidINR', `${API}/returns/returns.service.ts`),
	// What the order held for the extra charge when its note was made, for the supplementary invoice's Payment line.
	'debitNotes.paidAhead': asIssued('payments, orders', `${API}/invoicing/books-documents.service.ts`),
	debitNotes: asIssued('taxInvoices, orders', `${API}/invoicing/books-documents.service.ts`),
	// How the order had been paid when its invoice was made, for the invoice's Payment line.
	'taxInvoices.paid': asIssued('payments, orders', `${API}/invoicing/invoices.service.ts`),
	'taxInvoices.credit.settledOn': queue(
		'orders.balance',
		`${STORE}/ledger.repository.ts`,
		"$unset: { 'credit.settledOn': 1 }",
	),
	taxInvoices: asIssued('orders, locations, gstRegistrations, shopDetails', `${API}/invoicing/invoices.service.ts`),
	'stockOutNotes.orderNumber': asIssued('orders.orderNumber', `${API}/stock-out-notes/stock-out-notes.service.ts`),
	'shipments.challans': asIssued('shipments, orders.lines', `${API}/admin-orders/parcel-challans.service.ts`),
	'shipments.extraBilledBy': sameStep('taxInvoices, debitNotes', `${API}/admin-orders/admin-orders.service.ts`),
	billParcelRows: asIssued(
		'shipments, taxInvoices.shippingINR',
		'packages/core-domain/src/invoicing/delivery-bill-rules.ts',
	),
	'settlements.rows': asIssued('orders.orderNumber', `${API}/banks/settlements.service.ts`),
	eDocuments: asIssued('taxInvoices, gstRegistrations', `${API}/edocs/edocs.service.ts`),
	edocCalls: asIssued('eDocuments', `${API}/edocs/edocs.service.ts`),
	commissionEntries: asIssued('orders, employees, commissionRuleSets', `${API}/commission/commission-sale.ts`),
	'commissionEntries.takesBack': asIssued(
		'commissionEntries.paidMonth',
		`${API}/commission/commission-entries.service.ts`,
	),
	'commissionEntries.paidMonth': sameStep('payrollRuns.month', `${API}/commission/commission-payroll.service.ts`),
	'commissionEntries.paidRunId': sameStep('payrollRuns', `${API}/commission/commission-payroll.service.ts`),

	// A category moved and a product filed elsewhere ask too (`categoriesMoved`, `productRefiled`).
	analyticsDailyAggregates: queue(
		'orders, payments, creditNotes',
		`${STORE}/order.repository.ts`,
		'withOrderListed(',
	),
	'paymentRequests.sentTo': asIssued('orders.buyer', `${API}/admin-orders/payment-requests.service.ts`),
	'notificationChannelSettings.usedThisPeriod': sameStep('messageOutbox', `${STORE}/governance.repository.ts`),

	// Purchases, stock papers
	'purchaseOrders.lines': asIssued(
		'products.title, productVariants.sku',
		`${API}/purchasing/purchase-orders.service.ts`,
	),
	'purchaseOrders.shopSnapshot': asIssued('shopDetails', `${API}/purchasing/purchase-orders.service.ts`),
	'purchaseOrders.supplierName': asIssued('suppliers.legalName', `${API}/purchasing/purchase-orders.service.ts`),
	'purchaseOrders.supplierOnPaper': asIssued('suppliers', `${API}/purchasing/purchase-orders.service.ts`),
	// Its rows' `item`: what the posted paper calls each of them.
	openingStocks: asIssued(
		'products.title, productVariants.optionSelections, products.soldBy',
		`${API}/purchasing/opening-stock.service.ts`,
	),
	'purchaseInvoices.lines': asIssued(
		'products.title, productVariants.sku',
		`${API}/purchasing/purchase-entry-builder.ts`,
	),
	'purchaseInvoices.againstCounts': asIssued('stockCounts.number', `${API}/purchasing/purchase-entries.service.ts`),
	'purchaseInvoices.countAgain': asIssued('stockCounts.number', `${API}/purchasing/purchase-entries.service.ts`),
	'purchaseInvoices.businessSetOffs': sameStep('businessSetOffs', `${API}/business-set-off/set-off-bills.ts`),
	'purchaseInvoices.paidINR': sameStep('supplierPayments', `${API}/purchasing/purchase-entries.service.ts`),
	'purchaseInvoices.purchaseOrderNumber': asIssued(
		'purchaseOrders.number',
		`${API}/purchasing/purchase-entry-builder.ts`,
	),
	'purchaseInvoices.supplierGstin': asIssued('suppliers.gstin', `${API}/purchasing/purchase-entries.service.ts`),
	'purchaseInvoices.supplierName': asIssued('suppliers.legalName', `${API}/purchasing/purchase-entries.service.ts`),
	'purchaseInvoices.supplierOnPaper': asIssued('suppliers', `${API}/purchasing/purchase-entries.service.ts`),
	purchaseReturns: asIssued('purchaseInvoices, suppliers', `${API}/purchasing/purchase-returns.service.ts`),
	'purchaseReturns.lines.imageUrl': open(
		'mediaAssets.derivatives',
		`${API}/purchasing/purchase-returns.service.ts`,
		'The address of a replaced photo is gone after 7 days.',
	),
	'supplierReturnNotes.usedPaise': sameStep('purchaseInvoices', `${STORE}/purchasing.repository.ts`),
	supplierBillKeys: sameStep('purchaseInvoices.billNumber', `${STORE}/supplier-bill-register.repository.ts`),
	'stockCounts.lines': asIssued('products.title, productVariants.sku', `${API}/purchasing/stock-counts.service.ts`),
	'stockCounts.lines.imageUrl': open(
		'mediaAssets.derivatives',
		`${API}/purchasing/stock-counts.service.ts`,
		'The address of a replaced photo is gone after 7 days.',
	),
	'stockCounts.posting': sameStep('stockAdjustments.number', `${API}/purchasing/stock-counts.service.ts`),
	'stockCounts.reversal': sameStep('stockAdjustments.number', `${API}/purchasing/stock-count-undo.service.ts`),
	'stockCounts.uncountedGiven': asIssued('adminUsers.displayName', `${API}/purchasing/stock-counts.service.ts`),
	'stockCounts.yearEnd': asIssued('adminUsers.displayName', `${API}/purchasing/stock-counts.service.ts`),
	'stockCounts.zeroLinesConfirmed': asIssued('adminUsers.displayName', `${API}/purchasing/stock-counts.service.ts`),
	stockHolds: asIssued('products.title, productVariants.sku', `${API}/admin-orders/piece-holds.ts`),
	stockTransfers: asIssued('locations, products, orders', `${API}/transfers/transfers.service.ts`),
	'stockTransfers.branchInvoice.lines': asIssued(
		'accountsTemplates.versions',
		`${API}/transfers/transfers.service.ts`,
	),
	'stockTransfers.ewayBillNumber': sameStep('eDocuments', `${API}/transfers/transfers.service.ts`),
	'suppliers.stateName': sameStep('suppliers.stateCode', `${API}/purchasing/suppliers.service.ts`),
	'suppliers.taxType': sameStep('gstRegistrations.stateCode', `${API}/purchasing/home-state-suppliers.ts`),

	// Money, books, payroll
	'employees.bonusPaid.cashOverLimit': asIssued('adminUsers.displayName', `${API}/cash/cash-payments.ts`),
	'expenseClaims.cashOverLimit': asIssued('adminUsers.displayName', `${API}/cash/cash-payments.ts`),
	'paymentVouchers.cashOverLimit': asIssued('adminUsers.displayName', `${API}/cash/cash-payments.ts`),
	'payrollAdvances.cashOverLimit': asIssued('adminUsers.displayName', `${API}/cash/cash-payments.ts`),
	'pettyExpenses.cashOverLimit': asIssued('adminUsers.displayName', `${API}/cash/cash-payments.ts`),
	'supplierPayments.cashOverLimit': asIssued('adminUsers.displayName', `${API}/cash/cash-payments.ts`),
	'ledgerEntries.used': asIssued('orders.orderNumber', `${API}/expense-bills/expense-bills.ts`),
	cashMoveRequests: asIssued('cashBoxes.name, adminUsers.displayName', `${API}/cash/cash-moves.service.ts`),
	'cashSheets.settlement.staffName': asIssued('adminUsers.displayName', `${API}/cash/cash.service.ts`),
	'cashSheets.earlierSettlements.staffName': asIssued('adminUsers.displayName', `${API}/cash/cash.service.ts`),
	'bankLines.note': asIssued('journalVouchers.number', `${API}/banks/banks.service.ts`),
	'expenseBills.paidINR': sameStep('paymentVouchers', `${API}/expense-bills/expense-bills.ts`),
	'expenseBills.businessSetOffs': sameStep('businessSetOffs', `${API}/business-set-off/set-off-bills.ts`),
	'expenseBills.creditNotes': sameStep('expenseBills', `${API}/expense-bills/expense-bills.ts`),
	'expenseBills.creditNotesUndone': sameStep('expenseBills', `${API}/expense-bills/expense-bills.ts`),
	'expenseBills.paymentVouchers': sameStep('paymentVouchers.number', `${API}/expense-bills/expense-bills.ts`),
	'expenseBills.reverseChargeRule': asIssued('accountsTemplates.versions', `${API}/expense-bills/expense-bills.ts`),
	'expenseBills.selfInvoiceNumber': sameStep('selfInvoices.number', `${API}/expense-bills/expense-bills.ts`),
	'expenseBills.supplierGstin': asIssued('suppliers.gstin', `${API}/expense-bills/expense-bills.ts`),
	'expenseBills.supplierName': asIssued('suppliers.legalName', `${API}/expense-bills/expense-bills.ts`),
	'feeInvoices.supplierGstin': asIssued('suppliers.gstin', `${API}/expense-bills/fee-invoices.ts`),
	'feeInvoices.supplierName': asIssued('suppliers.legalName', `${API}/expense-bills/fee-invoices.ts`),
	'selfInvoices.paidINR': sameStep('paymentVouchers', `${API}/self-invoices/self-invoices.service.ts`),
	'selfInvoices.paymentVouchers': sameStep('paymentVouchers.number', `${API}/self-invoices/self-invoices.service.ts`),
	'selfInvoices.businessSetOffs': sameStep('businessSetOffs', `${API}/business-set-off/set-off-bills.ts`),
	'selfInvoices.rule': asIssued('accountsTemplates.versions', `${API}/self-invoices/self-invoices.service.ts`),
	'selfInvoices.supplierAddress': asIssued('suppliers.address', `${API}/self-invoices/self-invoices.service.ts`),
	'selfInvoices.supplierGstin': asIssued('suppliers.gstin', `${API}/self-invoices/self-invoices.service.ts`),
	'selfInvoices.supplierName': asIssued('suppliers.legalName', `${API}/self-invoices/self-invoices.service.ts`),
	'partyOpenings.partyName': asIssued('businesses.legalName', `${API}/party-openings/party-openings.service.ts`),
	'partyOpenings.paidINR': sameStep('paymentVouchers', `${API}/party-openings/opening-bills.ts`),
	'partyOpenings.paymentVouchers': sameStep('paymentVouchers.number', `${API}/party-openings/opening-bills.ts`),
	'partyOpenings.businessSetOffs': sameStep('businessSetOffs', `${API}/business-set-off/set-off-bills.ts`),
	'paymentVouchers.against': asIssued('expenseBills.number', `${API}/expense-bills/expense-bills.ts`),
	'paymentVouchers.paidFromName': asIssued('ledgers.name', `${API}/expense-bills/expense-bills.ts`),
	'paymentVouchers.payeeName': asIssued('suppliers.legalName', `${API}/expense-bills/expense-bills.ts`),
	'paymentVouchers.payeeAddress': asIssued('suppliers.address', `${API}/expense-bills/expense-bills.ts`),
	'expenseClaims.headName': asIssued('ledgers.name', `${API}/cash/claims.service.ts`),
	'expenseClaims.staffName': asIssued('adminUsers.displayName', `${API}/cash/claims.service.ts`),
	'pettyExpenses.headName': asIssued('ledgers.name', `${API}/cash/petty.service.ts`),
	'fixedAssets.disposal': asIssued('journalVouchers.number, taxInvoices', `${API}/assets/assets.service.ts`),
	'fixedAssets.salesTakenBack': asIssued('creditNotes.number', `${API}/assets/assets.service.ts`),
	govCorrections: asIssued('journalVouchers.number', `${API}/gov-corrections/gov-corrections.service.ts`),
	'gstRegistrations.openingCredit.byName': asIssued('adminUsers.displayName', `${API}/gst/gst-opening.service.ts`),
	gstReturnDrafts: asIssued('gstRegistrations, taxInvoices, adminUsers', `${API}/gst/gst-returns.service.ts`),
	'gstReturns.gstin': asIssued('gstRegistrations.gstin', `${API}/gst/gst-returns.service.ts`),
	'gstr2bImports.importedByName': asIssued('adminUsers.displayName', `${API}/gst/gstr2b.service.ts`),
	'journalVouchers.source': asIssued('the paper it books', `${API}/ledger/ledger.service.ts`),
	'journalVouchers.lines.gstRegistrationId': asIssued(
		'locations.gstRegistrationId',
		`${API}/ledger/ledger.service.ts`,
	),
	ledgerEntries: asIssued('orders.orderNumber, expenseBills.number', `${API}/ledger/books-posting.ts`),
	'ledgers.name': {
		...sameStep('bankAccounts.shortName, cashBoxes.name, locations.name', `${API}/cash/cash.service.ts`),
		onItsDay: `${API}/locations/later-details.job.ts`,
	},
	tdsDeductions: asIssued('suppliers.legalName', `${API}/ledger/tds.service.ts`),
	tdsReceivables: asIssued('businesses.legalName', `${API}/ledger/tds.service.ts`),
	'tdsFilings.returns': asIssued('adminUsers.displayName', `${API}/ledger/tds-filing.service.ts`),
	'voucherDrafts.postedNumber': sameStep('journalVouchers.number', `${STORE}/ledger.repository.ts`),
	'employees.advanceDueINR': sameStep('payrollAdvances', `${API}/payroll/payroll-advances.service.ts`),
	'payrollRuns.rows': asIssued('employees, payrollAttendance, expenseClaims', `${API}/payroll/payroll.service.ts`),
	// A month not paid yet takes an employee's new name in the step that saves it; a paid one keeps the name it was paid to.
	'payrollRuns.rows.name': sameStep('employees.name', `${API}/payroll/payroll.service.ts`),
	// The salary, the post and the account a month was paid with: an old payslip printed again says what was paid.
	'payrollRuns.rows.onPayslip': asIssued('employees, locations.name', `${API}/payroll/payroll.service.ts`),

	// The details a paper prints
	// The details that held on the paper's own day, as they were recorded when it was issued, whenever it is printed first.
	documentIssuers: asIssued(
		'companyProfile, shopDetails, gstRegistrations, locations',
		`${API}/documents/document-formats.service.ts`,
	),
	issuedDocuments: asIssued('documentFormats', `${API}/payroll/salary-revisions.ts`),
};

/** Copies kept outside the collections: the search index, and what a running copy of the API holds in memory. */
export const COPIES_OUTSIDE: Readonly<Record<string, CopiedValue>> = {
	'search index: words of a product and its variants': queue(
		'products, productVariants',
		`${API}/catalog/catalog.service.ts`,
		'askForSearch(',
	),
	'search index: category names and addresses': queue(
		'categories.path',
		`${API}/catalog/taxonomy.service.ts`,
		'searchOutbox?.request(',
	),
	'search index: words shoppers use, products shown first': queue(
		'searchDictionary',
		`${API}/catalog/search-terms.service.ts`,
		'askForSearch(',
	),
	'search index: the price in a running sale': queue(
		'shopEvents.sale',
		`${API}/events/event-clock.ts`,
		'askForSearch(',
	),
	'search index: the price in a running sale, by a tag': queue(
		'products.tags',
		`${API}/catalog/product-tags.service.ts`,
		'askForSearch(',
	),
	'search index: stars': queue(
		'products.ratingsSummary',
		`${API}/media/reviews.service.ts`,
		'searchOutbox?.request(',
	),
	'search index: in stock': queue(
		'productVariants.stock',
		`${API}/infra/followed-stock-movement.ts`,
		'queue.requestStockMoved(',
	),
	'memory: sale prices': queue('shopEvents.sale', `${API}/events/sale-price-book.ts`, 'bump(SALE_PRICE_BOOK_TOPIC)'),
	'memory: brand': queue('siteSettings', `${API}/media/brand.service.ts`, 'bump(BRAND_TOPIC)'),
	'memory: languages': queue('languages', `${API}/languages/language-store.ts`, 'bump(LANGUAGES_TOPIC)'),
	'memory: trending searches': queue('products.status', `${API}/catalog/catalog.service.ts`, 'bump(TRENDING_TOPIC)'),
	'memory: search vocabulary': queue(
		'searchDictionary',
		`${API}/catalog/search-vocabulary.service.ts`,
		'bump(SEARCH_VOCABULARY_TOPIC)',
	),
	'memory: countries not offered': queue(
		'countriesNotOffered',
		`${API}/countries/countries-not-offered.service.ts`,
		'bump(COUNTRIES_NOT_OFFERED_TOPIC)',
	),
	'memory: e-document status': queue(
		'edocSettings',
		`${API}/edocs/edocs-order-bridge.ts`,
		'bump(EDOCS_STATUS_TOPIC)',
	),
	'memory: the location stock is taken from': queue(
		'locations',
		`${API}/locations/locations.service.ts`,
		'bump(DEFAULT_STOCK_LOCATION_TOPIC)',
	),
	'memory: old addresses': queue(
		'seoRedirects',
		`${API}/catalog/legacy-redirects-signal.ts`,
		'bump(LEGACY_REDIRECTS_TOPIC)',
	),
	'memory: staff names': queue(
		'adminUsers.displayName',
		`${API}/admin/admin-users.service.ts`,
		'bump(STAFF_NAMES_TOPIC)',
	),
};

/**
 * Names that look copied and are not: the record's own fact, typed or worked out there. A path covers everything under
 * it. A copy never goes here to get past the test: it goes above, with how it follows.
 */
export const OWN_VALUES: Readonly<Record<string, readonly string[]>> = {
	accountsTemplates: ['draft', 'versions'],
	adminInvites: ['firstName'],
	adminUsers: ['displayName', 'email', 'firstName', 'phone'],
	attendanceCalendar: ['paid'],
	authIdentities: ['email'],
	authRateLimits: ['count'],
	bankAccounts: ['bankName', 'shortName'],
	bankImports: ['fileName'],
	bankLayouts: ['columns'],
	bankLines: ['balancePaise'],
	billParcels: ['source'],
	billParcelRows: ['trackingNumber'],
	blogPosts: ['seoTitle', 'title'],
	booksImports: ['fileName'],
	// The numbers are rows of the file itself: how far it is read, its heading, and the row that stopped it.
	fileImports: ['at.number', 'file.name', 'head.number', 'trouble.number'],
	builderPages: ['settings'],
	bundlePriceMethods: ['rules'],
	carts: ['lines.giftCard'],
	cashSheets: ['counts.rows', 'earlierSettlements.recount', 'opening.rows', 'settlement.recount'],
	categories: ['seo'],
	commissionRuleSets: ['testSales'],
	companyProfile: [
		'directors',
		'earlierDeeds',
		'legalName',
		// Its earlier names, by the day each held from.
		'names',
		'nomineeName',
		'otherBusinesses',
		'paidUpCapitalINR',
		'partners',
		'proprietor',
		'shareholders',
		'tradeName',
	],
	contactMessages: ['email', 'phone'],
	contentBlocks: ['images', 'localeImages'],
	couponUses: ['held'],
	coupons: ['onlyForOffersBy', 'title'],
	customers: ['addresses', 'contacts', 'displayName', 'email', 'phone'],
	documentFormats: ['blocks'],
	documentSignatures: ['title'],
	edocSettings: ['gstin', 'keys'],
	employees: ['esiNumber', 'openingPay'],
	expenseBills: ['attachments', 'billNumber'],
	expenseClaims: ['billName'],
	gstRegistrations: ['gstin', 'legalName', 'names', 'tradeName'],
	gstReturns: ['acknowledgement'],
	gstr2bImports: ['gstin', 'lines', 'notRead'],
	insightSettings: ['seasons'],
	inventoryLedger: ['heldDelta'],
	// The company’s details typed for purchase papers beside `companyProfile` and `shopDetails`: three records of their own.
	inventorySettings: ['business', 'heldReminderDays'],
	issuedNumbers: ['count'],
	journalVouchers: ['attachments'],
	ledgerSettings: ['paidByBank', 'paidInCash'],
	legalPages: ['metaTitle', 'title'],
	// Each version is the location as it was from a day on.
	locationVersions: ['address', 'email', 'phone', 'places', 'shifts'],
	locations: ['address', 'email', 'phone', 'places', 'shifts'],
	mailboxes: ['address', 'sendAs'],
	marketingConsents: ['guestEmail'],
	mediaAssets: ['displayName', 'text'],
	orders: ['giftCards.fromName', 'giftCards.recipientEmail', 'giftCards.recipientName', 'lines.held', 'orderNumber'],
	paymentDisputes: ['heldINR'],
	payments: ['abroad', 'receiptNumber'],
	payrollAttendance: ['leaveDifferences', 'rows.paidDays'],
	payrollRules: ['states'],
	payrollRuns: ['paidBeyondEmployment', 'paidInCash'],
	pendingSignups: ['displayName', 'email', 'phone'],
	pettyExpenses: ['gst', 'paidTo'],
	priceZones: ['rules'],
	productBundles: ['pricing'],
	productDrafts: ['title'],
	productQuestions: ['askerEmail', 'askerName'],
	productVariants: ['sku'],
	products: ['attributes', 'freeWith', 'seo', 'sku', 'title', 'variations', 'videos'],
	promotionalSmsHours: ['sourceTitle'],
	purchaseInvoices: ['billAttachment', 'billNumber'],
	reviews: ['title'],
	savedBlocks: ['section'],
	savedReplies: ['title'],
	searchQueryAggregates: ['count'],
	// The products a large save asks search for: ids, taken away once each has its row in the queue.
	searchRequestLists: ['productIds'],
	selfInvoices: ['attachments', 'supplierBillNumber'],
	seoRoutes: ['title'],
	sequences: ['opening'],
	settlements: ['fileName'],
	shipments: ['courierName', 'export', 'trackingNumber'],
	shippingRuleSetVersions: ['body'],
	shippingRuleSets: ['draft', 'testCarts'],
	shopDetails: ['address', 'email', 'gstin', 'legalName', 'phone', 'tradeName'],
	shopEvents: ['title'],
	storeLocations: ['address', 'phone'],
	suppliers: ['address', 'contactName', 'details', 'email', 'gstin', 'legalName', 'phone', 'shortName', 'tradeName'],
	voucherDrafts: ['attachments'],
};

/** A name another record usually has first: a party's or a paper's name and number, an address, a picture. */
const COPIED_NAME =
	/(Name|Number|Title|Phone|Email|Address|Gstin|ImageUrl)$|^(title|sku|gstin|address|phone|email|name|number|imageUrl)$/;
/** An amount or a count added up from other rows, which moves after the record is made. */
const MOVING_NAME = /Balance\w*$|^(balance|left|used|paid|refunded|held)([A-Z]\w*)?$|^count$/;
/** A pointer or the moment something happened, whatever the word before it. */
const POINTER = /(Ids?|At|On|By|Until|Key)$/;

/** The last name of a stored path, a text's languages left out: `title` in `products.title.en`. */
function lastName(key: string): string {
	return key
		.replace(/\.(en|bn)$/, '')
		.split('.')
		.at(-1) as string;
}

/** Whether a field's name is that of an amount that moves after the record is made (`leftINR`, `usedCount`). */
export function movesAfterwards(key: string): boolean {
	const name = lastName(key);
	return MOVING_NAME.test(name) && !POINTER.test(name);
}

/** Whether a stored field's name looks copied. A record's own `name` and `number` are its own. */
export function looksCopied(key: string): boolean {
	const name = lastName(key);
	const itsOwn = /^\w+\.(name|number)(\.(en|bn))?$/.test(key);
	return movesAfterwards(key) || (COPIED_NAME.test(name) && !itsOwn);
}

const FOLLOWS_WORDS: Readonly<Record<CopiedValue['follows'], string>> = {
	sameStep: 'saved with its source',
	queue: 'refreshed when its source changes',
	asIssued: 'kept as it was that day',
	open: 'doesn’t follow its source yet',
};

/**
 * What the catalogue shows beside a field: where it is copied from and how it follows, and the same for each copy inside
 * a field without a fixed shape. An empty path is the collection itself.
 */
export function copyWords(collection: string, path: string): string[] {
	const key = [collection, path.replaceAll('[]', '')].filter(Boolean).join('.');
	return Object.entries(COPIED_VALUES)
		.filter(([copied]) => copied === key || (path !== '' && copied.startsWith(`${key}.`)))
		.map(([copied, { from, follows }]) => {
			const inside = copied.slice(key.length + 1);
			return `${inside ? `${inside} ` : ''}copied from ${from}, ${FOLLOWS_WORDS[follows]}`;
		});
}
