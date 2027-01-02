/**
 * Physical MongoDB collection names.
 *
 * ## Why this file exists
 *
 * Mongoose derives a collection name from the model name when `collection` is omitted:
 * `AuthSession` becomes `authsessions`, `MessageOutbox` becomes `messageoutboxes`. Every
 * multiword model in this adapter therefore landed on a lowercase, sometimes wrongly
 * pluralized physical name that does NOT match the ratified Schema Nebula graph
 * (`docs/_data/instruments/schema-nebula.json`) or the auth architecture's
 * §7 collection list (as amended by `DEC-ACCOUNT-SEPARATION`). The auth delivery matrix
 * records physical-name alignment as **RECONCILE FIRST**.
 *
 * Each schema now passes `collection: '<name>'` explicitly, and this module is the single
 * declaration those literals are checked against. A model whose physical name drifts from
 * the locked graph fails `test/collection-names.test.ts` — the name is an interface with
 * the database, migrations, MCP tooling, MongoDB Compass and the generated catalogue, not
 * an implementation detail Mongoose may choose for us.
 *
 * ## Two names that are deliberately singular
 *
 * `inventoryLedger` and `messageOutbox` are singular in the ratified graph. Mongoose would
 * have produced `inventoryledgers` / `messageoutboxes`. The graph wins.
 *
 * ## `authRateLimits` is not a graph node
 *
 * Authentication rate limiting is mandatory, but the auth architecture (§7 closing note)
 * keeps its backing an adapter/runtime concern rather than a locked Schema Nebula node.
 * It gets an explicit, consistent name here so its physical identity is still reviewed —
 * it simply must never be counted as one of the 67 stars.
 */

/** Model class name → ratified physical collection name. */
export const COLLECTION_NAMES = {
	// --- Catalog -------------------------------------------------------------
	Category: 'categories',
	CategoryPlacement: 'categoryPlacements',
	CategoryFacetConfig: 'categoryFacetConfigs',
	StockAlert: 'stockAlerts',
	/** Back-in-stock requests whose email went, kept for Business Insights' demand count (owner, 2026-12-23). */
	SentStockAlert: 'sentStockAlerts',
	ProductInsightSet: 'productInsightSets',
	AttributeDefinition: 'attributeDefinitions',
	AttributeChange: 'attributeChanges',
	Product: 'products',
	ProductVariant: 'productVariants',
	ProductBundle: 'productBundles',
	/** The "Set price is" list for bundles, made in the method builder (owner, 2026-11-22). */
	BundlePriceMethod: 'bundlePriceMethods',
	ProductRelation: 'productRelations',
	// --- Commerce ------------------------------------------------------------
	Cart: 'carts',
	Order: 'orders',
	Promotion: 'promotions',
	Currency: 'currencies',
	// --- Identity, auth, authorization ---------------------------------------
	/** Storefront shoppers — Schema Nebula `customers` (`DEC-ACCOUNT-SEPARATION`). */
	Customer: 'customers',
	/** Back-office operators — Schema Nebula `adminUsers` (`DEC-ACCOUNT-SEPARATION`). */
	AdminUser: 'adminUsers',
	/** Password hashes — auth §7.3 (extracted from account docs). */
	PasswordCredential: 'passwordCredentials',
	/** Admin PIN hashes + lockout — auth §7.3A. */
	PinCredential: 'pinCredentials',
	/** Login identity links — auth §7.2. */
	AuthIdentity: 'authIdentities',
	AuthSession: 'authSessions',
	OtpChallenge: 'otpChallenges',
	OAuthState: 'oauthStates',
	PasswordResetToken: 'passwordResetTokens',
	EmailVerificationToken: 'emailVerificationTokens',
	AdminInvite: 'adminInvites',
	Role: 'roles',
	AdminUserRoleAssignment: 'adminUserRoleAssignments',
	/** Users and Roles (23 Dec 2026): a person's extra permissions, each with who gave it and when. */
	AdminUserExtraPermission: 'adminUserExtraPermissions',
	/** Users and Roles: one record per staff ID ever given, to an invitation or an account; never deleted. */
	StaffIdReservation: 'staffIdReservations',
	/** Adapter/runtime abuse counters — intentionally NOT a Schema Nebula node. */
	AuthRateLimit: 'authRateLimits',
	/** Which data migrations ran on this database (release-steps runner). */
	ReleaseMigration: 'releaseMigrations',
	/** Leases on timed jobs and release work, one copy at a time (droplet brief round 3, R3-A). */
	JobLease: 'jobLeases',
	/** The servers' health watchers' reports and the rotation they set (droplet brief R3-E d). */
	ServerWatch: 'serverWatches',
	/** Finished runs of timed jobs: who ran what, from when to when (database clock); kept 14 days. */
	JobRun: 'jobRuns',
	/** Change records every copy follows to drop what changed (owner pick R3-B d). */
	ChangeSignal: 'changeSignals',
	/** The environment's public certificate, its key sealed, handed between edges (F-CERT-ONCE). */
	SharedCertificate: 'sharedCertificates',
	/** The shop's critical CSS answers, shared by every shop copy (F-SHARED-CSS); rebuilt from pages, kept a month. */
	CriticalCss: 'criticalCssAnswers',
	/** Facts a release remembers, such as the last search version built. */
	ReleaseMarker: 'releaseMarkers',
	/** Products whose search entry waits to be refreshed (search change queue). */
	SearchOutbox: 'searchOutbox',
	/** The products of a large ask, until the worker has put each on the search change queue. */
	SearchRequestList: 'searchRequestLists',
	/** Runs of the nightly search check. */
	SearchCheck: 'searchChecks',
	/**
	 * Verified-but-not-yet-created signups (`DEC-SIGNUP-VERIFICATION`) — intentionally NOT a
	 * Schema Nebula node. A row lives 15–30 minutes, holds no business record, is referenced
	 * by nothing, and is deleted by TTL; it exists so a real customer can be born.
	 */
	PendingSignup: 'pendingSignups',
	/**
	 * Started-but-unproven changes of email or phone — intentionally NOT a Schema Nebula node,
	 * for the same reasons as `pendingSignups`. A row lives 15–30 minutes and exists so that an
	 * account's recovery channel can only move once somebody has proven the new one.
	 */
	PendingContactChange: 'pendingContactChanges',
	/**
	 * Sign-in codes and reset links asked for and not sent yet — intentionally NOT a Schema Nebula node,
	 * for the same reasons as `pendingSignups`. A row lives seconds, minutes at most, and exists so
	 * that a server that stops after answering loses no message.
	 */
	PendingAccountMessage: 'pendingAccountMessages',
	/**
	 * Messages that follow a change (an order placed, somebody invited), written in the change's step — intentionally
	 * NOT a Schema Nebula node, for the same reasons as `pendingAccountMessages`. A row lives seconds, three days at most.
	 */
	WaitingMessage: 'waitingMessages',
	// --- Governance, privacy, notifications ----------------------------------
	AuditLog: 'auditLogs',
	/** Who has seen a line of Accounts › Keyed late, keyed by the audit line's id. */
	KeyedLateMark: 'keyedLateMarks',
	ConsentEvent: 'consentEvents',
	/** Offers by email and SMS: one record per person (consent brief, approved 23 Dec 2026). */
	MarketingConsent: 'marketingConsents',
	/** Every yes and no to offers, add-only: the proof. */
	MarketingConsentEvent: 'marketingConsentEvents',
	/** Every tick of the terms box, with the Terms and Privacy page versions agreed to; add-only. */
	TermsAcceptance: 'termsAcceptances',
	NotificationChannelSettings: 'notificationChannelSettings',
	NotificationTemplate: 'notificationTemplates',
	MessageOutbox: 'messageOutbox',
	/** Offer SMS batched for each person's own sending window, one per send key (owner, 23 and 24 Dec 2026). */
	HeldOfferSms: 'heldOfferSms',
	/** Every country with its IANA time zones, loaded from the tz data (owner, 24 Dec 2026). */
	CountryTimeZones: 'countryTimeZones',
	/** The offer SMS sending hours by country, dated rule data (owner, 24 Dec 2026). */
	PromotionalSmsHours: 'promotionalSmsHours',
	/** Each country's public holidays, dated, for the sending hours that allow nothing on them (24 Dec 2026). */
	CountryHoliday: 'countryHolidays',
	/** The promotional SMS a number got in the last 24 hours, where a country limits them (owner, 24 Dec 2026). */
	PromotionalSmsCount: 'promotionalSmsCounts',
	// --- Media and inventory -------------------------------------------------
	MediaAsset: 'mediaAssets',
	/** Editable size ladder (owner log § Media, `mediaRoles` locked 2026-08-23). */
	MediaRole: 'mediaRoles',
	/** Image profiles (media build step 2, Settings › Image profiles). */
	MediaProfile: 'mediaProfiles',
	InventoryLedger: 'inventoryLedger',
	InventoryCostLayer: 'inventoryCostLayers',
	Supplier: 'suppliers',
	SupplierItemCode: 'supplierItemCodes',
	/** The register of supplier papers already in the books: one row per key a document holds. */
	SupplierBillKey: 'supplierBillKeys',
	/** One supplier credit note settling purchase returns: its total and how much of it is used. */
	SupplierReturnNote: 'supplierReturnNotes',
	PurchaseOrder: 'purchaseOrders',
	PurchaseInvoice: 'purchaseInvoices',
	SupplierPayment: 'supplierPayments',
	PurchaseReturn: 'purchaseReturns',
	StockHold: 'stockHolds',
	StockAdjustment: 'stockAdjustments',
	StockCount: 'stockCounts',
	OpeningStock: 'openingStocks',
	InventorySettings: 'inventorySettings',
	/** Settings › Shop details (purchases brief R3-1): the shop's own name, GSTIN and address on documents. */
	ShopDetails: 'shopDetails',
	/** Settings › Company, Registrations and Features (accounts brief J, CT, G1–G2). */
	CompanyProfile: 'companyProfile',
	GstRegistration: 'gstRegistrations',
	FeatureSwitches: 'featureSwitches',
	EDocSettings: 'edocSettings',
	EDocument: 'eDocuments',
	EDocCall: 'edocCalls',
	EDocKeys: 'edocKeys',
	/** The GST e-document sign-ins every API copy shares (A-08); machinery, removed when the token ends. */
	EDocSession: 'edocSessions',
	Location: 'locations',
	/** Locations brief §9b (7 Dec 2026): each save of a location, so documents print its details as they were. */
	LocationVersion: 'locationVersions',
	AdminUserLocations: 'adminUserLocations',
	/** The general ledger (accounts brief Q, T, D10). */
	AccountGroup: 'accountGroups',
	Ledger: 'ledgers',
	JournalVoucher: 'journalVouchers',
	JournalLine: 'journalLines',
	PeriodLock: 'periodLocks',
	DocumentLock: 'documentLocks',
	VoucherDraft: 'voucherDrafts',
	GstReturn: 'gstReturns',
	/** Entries on a day the date rules refuse that can't be undone, signed off with a reason: one per entry. */
	OldDaySignOff: 'oldDaySignOffs',
	TaxInvoice: 'taxInvoices',
	/** Returns, credit notes and debit notes (accounts brief B). */
	OrderReturn: 'orderReturns',
	CreditNote: 'creditNotes',
	DebitNote: 'debitNotes',
	RefundVoucher: 'refundVouchers',
	/** The customer wallet (owner, 29 Nov 2026): a balance per customer and every entry that moved it. */
	CustomerWallet: 'customerWallets',
	WalletEntry: 'walletEntries',
	/**
	 * Gift cards (brief "Gift cards", 7 Dec 2026): cards, their dated lots, every move (the statement), the gift card
	 * product's occasions and their designs, Settings › Gift cards, and wrong codes tried (adding pauses after 5 in an
	 * hour).
	 */
	GiftCard: 'giftCards',
	GiftCardLot: 'giftCardLots',
	GiftCardEntry: 'giftCardEntries',
	GiftCardOccasion: 'giftCardOccasions',
	GiftCardDesign: 'giftCardDesigns',
	GiftCardSetting: 'giftCardSettings',
	GiftCardWrongCode: 'giftCardWrongCodes',
	/** Refunds staff made inside PayPal, recorded for the books (wallet brief W11). */
	PaypalRefund: 'paypalRefunds',
	/** Payment disputes and chargebacks (30 Nov 2026). */
	PaymentDispute: 'paymentDisputes',
	/** Delivery partners' bills linked to parcels, and their list headings (split-charge brief DB1–DB2, 30 Nov 2026). */
	BillParcels: 'billParcels',
	/** One row of a partner's list, or a parcel picked by hand, each a record of its own (2 Jan 2027). */
	BillParcelRow: 'billParcelRows',
	DeliveryListColumns: 'deliveryListColumns',
	AccountsTemplate: 'accountsTemplates',
	TemplateInstall: 'templateInstalls',
	SelfInvoice: 'selfInvoices',
	PaymentVoucher: 'paymentVouchers',
	/** What customers and suppliers owed, or had paid ahead, when the books started, bill by bill (25 Dec 2026). */
	PartyOpening: 'partyOpenings',
	/** Corrections filed with, or demanded by, the government (E7, 19 Dec 2026). */
	GovCorrection: 'govCorrections',
	LedgerSetting: 'ledgerSettings',
	/** Cash (accounts brief O): settings, boxes, sheets and their lines, petty expenses, staff claims. */
	CashSetting: 'cashSettings',
	CashBox: 'cashBoxes',
	CashSheet: 'cashSheets',
	/** Brief 26 B5: deposits and cash moves waiting for a second person. */
	CashMoveRequest: 'cashMoveRequests',
	/** Turns taken by the cash rules, so two payments at once are judged one after the other (machinery). */
	CashTurn: 'cashTurns',
	/** Brief 26 B2, B3: TDS deducted on payments, and the challans that paid it. */
	TdsDeduction: 'tdsDeductions',
	TdsChallan: 'tdsChallans',
	/** A quarter's TDS return marked filed, with its corrections: one document per quarter. */
	TdsFiling: 'tdsFilings',
	/** Brief 26 revision 10, H7: TDS customers deducted from what they paid us. */
	TdsReceivable: 'tdsReceivables',
	CashSheetLine: 'cashSheetLines',
	PettyExpense: 'pettyExpenses',
	ExpenseClaim: 'expenseClaims',
	/** Stock transfers between locations (accounts brief N). */
	StockTransfer: 'stockTransfers',
	/** Order to Invoice brief: an order's stock-out notes, one open per order and place. */
	StockOutNote: 'stockOutNotes',
	/** Bank accounts beside their ledgers (accounts brief BA). */
	BankAccount: 'bankAccounts',
	PaymentMethod: 'paymentMethods',
	BankLayout: 'bankLayouts',
	BankLine: 'bankLines',
	BankImport: 'bankImports',
	/** The rules that suggest matches for statement lines (BA10). */
	BankMatchRule: 'bankMatchRules',
	/** Gateway payouts and courier COD remittances (accounts brief Q10). */
	Settlement: 'settlements',
	/** Brief 26 revision 10, H8: providers' monthly fee invoices. */
	FeeInvoice: 'feeInvoices',
	/** GST returns prepared from the books, before and after approval (accounts brief G4). */
	GstReturnDraft: 'gstReturnDrafts',
	/** GSTR-2B files imported from the portal, with what was done on IMS for each line (accounts brief G5). */
	Gstr2bImport: 'gstr2bImports',
	/** Why each GSTR-9 table differs from the books, per registration and year (accounts brief G9). */
	GstAnnualNote: 'gstAnnualNotes',
	/** Reports saved from the builder: choices, never figures (accounts brief V2). */
	ReportDefinition: 'reportDefinitions',
	/** The fixed asset register (accounts brief R1–R4). */
	FixedAsset: 'fixedAssets',
	/** Rent and recurring entries, made on their day as drafts (accounts brief R5). */
	RecurringEntry: 'recurringEntries',
	/** Payroll (accounts brief S): employees with sealed personal numbers, attendance, runs. */
	Employee: 'employees',
	PayrollAttendance: 'payrollAttendance',
	AttendanceDay: 'attendanceDays',
	/** Brief 26 PN3: one person's month of penalty corrections, `<employeeId>_<month>`. */
	PenaltyMonth: 'attendancePenalties',
	/** Brief 26 N6, N7: days marked on a location's calendar, `<locationId>_<day>`. */
	CalendarDay: 'attendanceCalendar',
	PayrollRun: 'payrollRuns',
	/** Dated payroll rule versions (S1), salary structure templates (S4), returns marked filed (S7), advances (S9). */
	PayrollRules: 'payrollRules',
	/** A State's minimum-wage notice, `wn_<State>_<starting day>`; it may start in a month already paid. */
	WageNotice: 'wageNotices',
	SalaryTemplate: 'salaryTemplates',
	/** Brief 26 SR3: increment plans saved by name. */
	IncrementPlan: 'incrementPlans',
	StatutoryFiling: 'statutoryFilings',
	/** F-19 (audit, 12 Dec 2026): monthly returns' payments, keyed like their filings. */
	StatutoryPayment: 'statutoryPayments',
	PayrollAdvance: 'payrollAdvances',
	/** A financial year's close: checks confirmed, the closing voucher, who closed it (accounts brief T3). */
	YearClose: 'yearCloses',
	/** Books brought in from another program (accounts brief I1). */
	BooksImport: 'booksImports',
	/** A file brought in, and how far that is; its rows wait in a collection of its own, `importRows_<id>`. */
	FileImport: 'fileImports',
	/** The rows with something marked in them, of the files that count. */
	FileImportRow: 'fileImportRows',
	/** Brief 25 EB1: bills for services and expenses. */
	ExpenseBill: 'expenseBills',
	/** Stock split by location (accounts brief F4). */
	LocationStock: 'locationStock',
	/** Settings › Document formats (bundle builder brief F, 2026-11-22): one active format per document. */
	DocumentFormat: 'documentFormats',
	/** Brief 26 N12: documents as issued (salary revision letters), with their format and figures. */
	IssuedDocument: 'issuedDocuments',
	/** Payroll documents brief PD6 (2 Dec 2026): signatures saved for document formats, the files kept private. */
	DocumentSignature: 'documentSignatures',
	/** Locations brief §9b (7 Dec 2026): each issued document's seller details, kept as they were that day. */
	DocumentIssuer: 'documentIssuers',
	Sequence: 'sequences',
	/** The register of issued numbers (numbering review, 23 Dec 2026): one line per document number given out. */
	IssuedNumber: 'issuedNumbers',
	/** Paper invoice books for sales while the system is down, and one line per leaf entered or cancelled. */
	PaperBook: 'paperBooks',
	PaperLeaf: 'paperLeaves',
	/** The once-only keys of saves that add something (31 Dec 2026): a form saved twice adds one record. */
	OnceKey: 'onceKeys',
	// --- Content -------------------------------------------------------------
	FaqEntry: 'faqEntries',
	ProductQuestion: 'productQuestions',
	Review: 'reviews',
	RatingAggregate: 'ratingAggregates',
	ContentBlock: 'contentBlocks',
	BlogPost: 'blogPosts',
	BlogCategory: 'blogCategories',
	BlogTag: 'blogTags',
	/** Launch and sale events (owner log § launch and sale events, 2026-11-09). */
	ShopEvent: 'shopEvents',
	/** The shop's physical stores, shown as cards on Contact Us. */
	StoreLocation: 'storeLocations',
	/** The Media page (step 1): folders, stars, share links. */
	MediaFolder: 'mediaFolders',
	MediaFavourite: 'mediaFavourites',
	MediaShareLink: 'mediaShareLinks',
	/** Email pictures whose photo was deleted or replaced, kept for good for emails already sent (step 3f). */
	EmailPicture: 'emailPictures',
	/** Folder downloads as .zip while they are made and for the 24 hours their link works (media step 5). */
	MediaZip: 'mediaZips',
	/** The four legal pages and every earlier version of them (Legal Pages brief, 2026-11-16). */
	LegalPage: 'legalPages',
	LegalPageRevision: 'legalPageRevisions',
	/** Unfinished product-form work, kept apart from products (product bulk actions brief § 7, 2026-11-19). */
	ProductDraft: 'productDrafts',
	/** Page Builder: each page's schedule, its layouts, their append-only revisions, saved blocks (2026-11-17). */
	BuilderPage: 'builderPages',
	PageLayout: 'pageLayouts',
	PageLayoutRevision: 'pageLayoutRevisions',
	SavedBlock: 'savedBlocks',
	/** One-minute preview codes with no layout record (the bundle builder's); machinery, removed by its own expiry. */
	PreviewCode: 'previewCodes',
	/** Bytes held for running uploads; machinery, removed by its own expiry. */
	StorageReservation: 'storageReservations',
	/** Settings › Languages: every language ever added, English included (step 0d, 2026-11-15). */
	Language: 'languages',
	/** Settings › Countries we don't offer: left out of every country and phone-code list (owner, 24 Dec 2026). */
	CountryNotOffered: 'countriesNotOffered',
	/** Settings › Communications: message × channel switches an operator changed. */
	CommunicationSwitch: 'communicationSwitches',
	/** Gmail mailboxes connected in the admin, who may open them, and Contact Us messages. */
	Mailbox: 'mailboxes',
	MailboxAccess: 'mailboxAccess',
	ContactMessage: 'contactMessages',
	/** Inbox messages waiting out Undo Send; machinery, removed by its own expiry (2026-11-19). */
	MailboxOutbox: 'mailboxOutbox',
	/** Inbox saved replies: shared per mailbox, or one admin user's own (2026-11-19). */
	SavedReply: 'savedReplies',
	/** Shipping (brief approved 2026-11-19): rule sets, the versions made active, exceptions, zone settings. */
	ShippingRuleSet: 'shippingRuleSets',
	ShippingRuleSetVersion: 'shippingRuleSetVersions',
	ShippingException: 'shippingExceptions',
	ShippingProviderConfig: 'shippingProviderConfigs',
	/**
	 * Salesman and commission (brief decided 23 Dec 2026): commission rule sets, the versions made active, Where
	 * commission rules apply (one settings document), exceptions, and the entries each counter sale earns.
	 */
	CommissionRuleSet: 'commissionRuleSets',
	CommissionRuleSetVersion: 'commissionRuleSetVersions',
	CommissionSettings: 'commissionSettings',
	CommissionException: 'commissionExceptions',
	CommissionEntry: 'commissionEntries',
	/** Orders and checkout (brief approved 2026-11-20): payments, payment requests, shipments. */
	Payment: 'payments',
	PaymentRequest: 'paymentRequests',
	/** One press of Pay at the shop checkout; the gateway's answers are judged against it. */
	PaymentAttempt: 'paymentAttempts',
	Shipment: 'shipments',
	/** A business's two accounts (receivable and payable), append-only. */
	LedgerEntry: 'ledgerEntries',
	/** Zones for business customers (DEC-B2B-ZONES) and coupons (DEC-PROMO-STACK). */
	PriceZone: 'priceZones',
	Coupon: 'coupons',
	CouponUse: 'couponUses',
	/** Typed site settings: home hero layout, YouTube rail settings and cache. */
	SiteSetting: 'siteSettings',
	SeoRedirect: 'seoRedirects',
	SeoRoute: 'seoRoutes',
	AddonTemplate: 'addonTemplates',
	// --- Search and analytics ------------------------------------------------
	/** The admin's search words — catalog plan §7.16. */
	SearchTerm: 'searchDictionary',
	/** Staff's tags on products, never shown to a shopper (owner, 25 Dec 2026). */
	ProductTag: 'productTags',
	/** Search totals per normalised words and language — catalog plan §7.18. */
	SearchQueryAggregate: 'searchQueryAggregates',
	/** Daily figures per grain and key — catalog plan §7.38. */
	AnalyticsDailyAggregate: 'analyticsDailyAggregates',
	/** Business Insights (owner, 2026-11-29): settings and summary state, day notes, saved charts, boards. */
	InsightSetting: 'insightSettings',
	InsightNote: 'insightNotes',
	InsightChart: 'insightCharts',
	InsightBoard: 'insightBoards',
	/** Orders whose money or goods changed since Business Insights last summarised them; emptied by its refresh. */
	InsightOrderChange: 'insightOrderChanges',
	/** The order globe's postal-places reference: postal codes and cities with their State and position (owner, 2026-12-02). */
	PostalPlace: 'postalPlaces',
	// --- Customer lists ------------------------------------------------------
	/** A signed-in customer's saved products (owner decision 2026-11-08). */
	WishlistItem: 'wishlistItems',
} as const satisfies Record<string, string>;

export type ModelName = keyof typeof COLLECTION_NAMES;

/**
 * Collections deliberately outside the ratified data model.
 *
 * MACHINERY, not domain data. A rate-limit counter and a half-finished signup are scaffolding
 * that exists so real records can be written safely; putting either into the governed 67-node
 * graph would make that graph LESS truthful, not more, by promoting a runtime concern to the
 * same standing as an order or a customer.
 *
 * Absence from the graph is a classification here, never a shortcut. Anything that is genuinely
 * part of the data model belongs in the Schema Nebula graph, not in a debt list.
 */
const RUNTIME_ONLY_COLLECTIONS = [
	'authRateLimits',
	'pendingSignups',
	'pendingContactChanges',
	'pendingAccountMessages',
	'waitingMessages',
	'releaseMigrations',
	'searchOutbox',
	'searchRequestLists',
	'searchChecks',
	'attributeChanges',
	'insightOrderChanges',
	'cashTurns',
	'releaseMarkers',
	'storageReservations',
	'mailboxOutbox',
	'giftCardWrongCodes',
	'supplierBillKeys',
	'supplierReturnNotes',
	'onceKeys',
] as const;

/**
 * Implemented collections the Schema Nebula map has not caught up with. Empty while every model's collection has a
 * node; a collection added without a node is listed here until its node is added.
 */
export const GRAPH_RECONCILIATION_OWED: readonly string[] = [];

/** Every collection the Schema Nebula assertion must skip, whatever the reason. */
export const NON_GRAPH_COLLECTIONS: readonly string[] = [...RUNTIME_ONLY_COLLECTIONS, ...GRAPH_RECONCILIATION_OWED];

/**
 * Physical names these collections used to resolve to, before explicit naming.
 *
 * Only entries whose Mongoose default DIFFERED from the ratified name appear here; that is
 * exactly the set a deployed or local database may still hold data under. Consumed by
 * `migrations/align-collection-names.ts`.
 *
 * The explicit operator-only names `userRoleAssignments` and `userLocations` also need
 * alignment. The role join has both an old Mongoose default and an old explicit name, so
 * both spellings map to the same collection.
 */
export const LEGACY_COLLECTION_NAMES: Readonly<Record<string, string>> = {
	users: 'customers',
	userroleassignments: 'adminUserRoleAssignments',
	userRoleAssignments: 'adminUserRoleAssignments',
	userLocations: COLLECTION_NAMES.AdminUserLocations,
	authsessions: 'authSessions',
	otpchallenges: 'otpChallenges',
	oauthstates: 'oauthStates',
	passwordresettokens: 'passwordResetTokens',
	emailverificationtokens: 'emailVerificationTokens',
	admininvites: 'adminInvites',
	authratelimits: 'authRateLimits',
	auditlogs: 'auditLogs',
	consentevents: 'consentEvents',
	notificationchannelsettings: 'notificationChannelSettings',
	notificationtemplates: 'notificationTemplates',
	messageoutboxes: 'messageOutbox',
	categoryplacements: 'categoryPlacements',
	categoryfacetconfigs: 'categoryFacetConfigs',
	stockalerts: 'stockAlerts',
	productinsightsets: 'productInsightSets',
	attributedefinitions: 'attributeDefinitions',
	productvariants: 'productVariants',
	productbundles: 'productBundles',
	productrelations: 'productRelations',
	mediaassets: 'mediaAssets',
	inventoryledgers: 'inventoryLedger',
	inventorycostlayers: 'inventoryCostLayers',
	faqentries: 'faqEntries',
	productquestions: 'productQuestions',
	ratingaggregates: 'ratingAggregates',
};
