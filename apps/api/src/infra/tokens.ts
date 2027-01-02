/** Dependency-injection tokens binding core-domain ports to infra adapters. */
export const PRODUCT_REPOSITORY = Symbol('ProductRepository');
export const PRODUCT_VARIANT_REPOSITORY = Symbol('ProductVariantRepository');
export const SEO_REDIRECT_REPOSITORY = Symbol('SeoRedirectRepository');
export const SEO_ROUTE_REPOSITORY = Symbol('SeoRouteRepository');
export const STOCK_ALERT_REPOSITORY = Symbol('StockAlertRepository');
export const FAQ_REPOSITORY = Symbol('FaqRepository');
export const PRODUCT_QUESTION_REPOSITORY = Symbol('ProductQuestionRepository');
export const PRODUCT_RELATION_REPOSITORY = Symbol('ProductRelationRepository');
export const PRODUCT_BUNDLE_REPOSITORY = Symbol('ProductBundleRepository');
/** Products › Bundle price methods (bundle builder brief, 2026-11-22). */
export const BUNDLE_PRICE_METHOD_REPOSITORY = Symbol('BundlePriceMethodRepository');
/** Reads a bundle's items against their live products: shop page, builder, cart, checkout and stock. */
export const BUNDLE_READER = Symbol('BundleReader');
/** Refreshes bundles' worked-out stock after a piece's stock moves. */
export const SEARCH_PORT = Symbol('SearchPort');
/** The search change queue (outbox). */
export const SEARCH_OUTBOX = Symbol('SearchOutboxRepository');
export const READINESS_PROBES = Symbol('ReadinessProbes');
export const LISTING_PORT = Symbol('ListingPort');
export const ADDON_TEMPLATE_REPOSITORY = Symbol('AddonTemplateRepository');
export const CATEGORY_REPOSITORY = Symbol('CategoryRepository');
export const CATEGORY_PLACEMENT_REPOSITORY = Symbol('CategoryPlacementRepository');
export const ATTRIBUTE_DEFINITION_REPOSITORY = Symbol('AttributeDefinitionRepository');
export const ATTRIBUTE_CHANGE_REPOSITORY = Symbol('AttributeChangeRepository');
export const CURRENCY_REPOSITORY = Symbol('CurrencyRepository');
export const PROMOTION_REPOSITORY = Symbol('PromotionRepository');
export const CART_REPOSITORY = Symbol('CartRepository');
export const ORDER_REPOSITORY = Symbol('OrderRepository');
export const DASHBOARD_REPOSITORY = Symbol('DashboardRepository');
export const INSIGHTS_REPOSITORY = Symbol('InsightsRepository');
/** The order globe's reads, and the postal-places reference behind it (Insights › the order globe). */
export const INSIGHTS_GLOBE_REPOSITORY = Symbol('InsightsGlobeReader');
export const POSTAL_PLACE_REPOSITORY = Symbol('PostalPlaceRepository');
export const CUSTOMER_REPOSITORY = Symbol('CustomerRepository');
export const ADMIN_USER_REPOSITORY = Symbol('AdminUserRepository');
/** What each person read in the admin's bell. */
export const BELL_READ_REPOSITORY = Symbol('BellReadRepository');
export const AUTH_PORT = Symbol('AuthPort');
export const TRANSACTION_MANAGER = Symbol('TransactionManagerPort');
export const AUTH_SESSION_REPOSITORY = Symbol('AuthSessionRepository');
export const CUSTOMER_AUTH_REPOSITORY = Symbol('CustomerAuthRepository');
export const PENDING_SIGNUP_REPOSITORY = Symbol('PendingSignupRepository');
export const PENDING_CONTACT_CHANGE_REPOSITORY = Symbol('PendingContactChangeRepository');
export const PENDING_ACCOUNT_MESSAGE_REPOSITORY = Symbol('PendingAccountMessageRepository');
export const WAITING_MESSAGE_REPOSITORY = Symbol('WaitingMessageRepository');
export const AUTH_IDENTITY_REPOSITORY = Symbol('AuthIdentityRepository');
export const ADMIN_USER_AUTH_REPOSITORY = Symbol('AdminUserAuthRepository');
export const OTP_CHALLENGE_REPOSITORY = Symbol('OtpChallengeRepository');
export const PASSWORD_RESET_TOKEN_REPOSITORY = Symbol('PasswordResetTokenRepository');
export const EMAIL_VERIFICATION_TOKEN_REPOSITORY = Symbol('EmailVerificationTokenRepository');
export const ADMIN_INVITE_REPOSITORY = Symbol('AdminInviteRepository');
export const AUTH_RATE_LIMIT_REPOSITORY = Symbol('AuthRateLimitRepository');
export const OAUTH_STATE_REPOSITORY = Symbol('OauthStateRepository');
export const NOTIFICATION_PORT = Symbol('NotificationPort');
export const STORAGE_PORT = Symbol('StoragePort');
/** The INR gateway role. Which vendor fills it is decided only where this token is bound. */
export const INR_PAYMENT_GATEWAY = Symbol('InrPaymentGateway');
export const NOTIFICATION_SETTINGS_REPOSITORY = Symbol('NotificationSettingsRepository');
export const NOTIFICATION_TEMPLATE_REPOSITORY = Symbol('NotificationTemplateRepository');
export const MESSAGE_OUTBOX_REPOSITORY = Symbol('MessageOutboxRepository');
export const CONSENT_REPOSITORY = Symbol('ConsentRepository');
/** Offers by email and SMS: one record per person and its add-only history (consent brief, 23 Dec 2026). */
export const MARKETING_CONSENT_REPOSITORY = Symbol('MarketingConsentRepository');
/** Every tick of the terms box, add-only. */
export const TERMS_ACCEPTANCE_REPOSITORY = Symbol('TermsAcceptanceRepository');
/** Offer SMS batched for each person's own sending window (owner, 23 and 24 Dec 2026). */
export const HELD_OFFER_SMS_REPOSITORY = Symbol('HeldOfferSmsRepository');
/** Every country with its IANA time zones, for the offer SMS window (owner, 24 Dec 2026). */
export const COUNTRY_TIME_ZONES_REPOSITORY = Symbol('CountryTimeZonesRepository');
/** The offer SMS sending hours by country, dated rule data (owner, 24 Dec 2026). */
export const PROMOTIONAL_SMS_HOURS_REPOSITORY = Symbol('PromotionalSmsHoursRepository');
/** Each country's public holidays, for the sending hours that allow nothing on them (empty until entered). */
export const COUNTRY_HOLIDAYS_REPOSITORY = Symbol('CountryHolidaysRepository');
/** How many promotional SMS a number got in 24 hours, for the countries that limit them (Vietnam, Bangladesh). */
export const PROMOTIONAL_SMS_COUNT_REPOSITORY = Symbol('PromotionalSmsCountRepository');
/** The countries and zones of the tz data this copy's Node ships. */
export const TIME_ZONE_DATA_PORT = Symbol('TimeZoneDataPort');
/** The offer SMS sending window: per country hours, all of a country's zones, daylight saving from the tz data. */
export const SMS_SEND_WINDOW = Symbol('SmsSendWindow');
export const AUDIT_LOG_REPOSITORY = Symbol('AuditLogRepository');
export const ROLE_REPOSITORY = Symbol('RoleRepository');
export const ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY = Symbol('AdminUserRoleAssignmentRepository');
export const MEDIA_ASSET_REPOSITORY = Symbol('MediaAssetRepository');
export const MEDIA_ROLE_REPOSITORY = Symbol('MediaRoleRepository');
export const MEDIA_PROFILE_REPOSITORY = Symbol('MediaProfileRepository');
/** Email pictures whose photo is gone, kept for good (media step 3f). */
export const EMAIL_PICTURE_REPOSITORY = Symbol('EmailPictureRepository');
/** The four legal pages and their earlier versions (Legal Pages brief). */
export const LEGAL_PAGE_REPOSITORY = Symbol('LegalPageRepository');
export const PRODUCT_DRAFT_REPOSITORY = Symbol('ProductDraftRepository');
/** Page Builder: pages' schedules, layouts and their revisions; saved blocks (2026-11-17). */
export const PAGE_LAYOUT_REPOSITORY = Symbol('PageLayoutRepository');
/** Preview codes and sessions (Page Builder step 6), kept on the layout records by the same adapter. */
export const PREVIEW_TOKEN_REPOSITORY = Symbol('PreviewTokenRepository');
export const SAVED_BLOCK_REPOSITORY = Symbol('SavedBlockRepository');
export const CONTENT_BLOCK_REPOSITORY = Symbol('ContentBlockRepository');
export const SITE_SETTINGS_REPOSITORY = Symbol('SiteSettingsRepository');
export const DATE_RULES_REPOSITORY = Symbol('DateRulesRepository');
/** Accounts › Keyed late: the audit log's lines of entries keyed late, and who has seen them. */
export const KEYED_LATE_REPOSITORY = Symbol('KeyedLateRepository');
export const SEARCH_ANALYTICS_REPOSITORY = Symbol('SearchAnalyticsRepository');
export const SEARCH_TERM_REPOSITORY = Symbol('SearchTermRepository');
/** Staff's tags on products, for staff only. */
export const PRODUCT_TAG_REPOSITORY = Symbol('ProductTagRepository');
export const REVIEW_REPOSITORY = Symbol('ReviewRepository');
export const MEDIA_JOB_QUEUE = Symbol('MediaJobQueuePort');
export const CDN_PURGE = Symbol('CdnPurgePort');
export const YOUTUBE_PORT = Symbol('YouTubePort');
export const BLOG_POST_REPOSITORY = Symbol('BlogPostRepository');
export const SHOP_EVENT_REPOSITORY = Symbol('ShopEventRepository');
/** Running sale prices in memory, laid over shop reads (owner log § launch and sale events). */
export const SALE_PRICE_BOOK = Symbol('SalePriceBook');
export const BLOG_CATEGORY_REPOSITORY = Symbol('BlogCategoryRepository');
export const BLOG_TAG_REPOSITORY = Symbol('BlogTagRepository');
export const STORE_LOCATION_REPOSITORY = Symbol('StoreLocationRepository');
export const SHIPPING_RULE_REPOSITORY = Symbol('ShippingRuleRepository');
/** Salesman and commission brief (23 Dec 2026): rule sets, Where commission rules apply, exceptions and entries. */
export const COMMISSION_REPOSITORY = Symbol('CommissionRepository');
export const COMMUNICATION_SWITCH_REPOSITORY = Symbol('CommunicationSwitchRepository');
export const LANGUAGE_REPOSITORY = Symbol('LanguageRepository');
export const COUNTRY_NOT_OFFERED_REPOSITORY = Symbol('CountryNotOfferedRepository');
export const COUNTRY_USE_REPOSITORY = Symbol('CountryUseRepository');
/** The Media page (step 1). */
export const MEDIA_FOLDER_REPOSITORY = Symbol('MediaFolderRepository');
export const MEDIA_FAVOURITE_REPOSITORY = Symbol('MediaFavouriteRepository');
export const SHARE_LINK_REPOSITORY = Symbol('ShareLinkRepository');
export const STORAGE_LEDGER_REPOSITORY = Symbol('StorageLedgerRepository');
export const MEDIA_ZIP_REPOSITORY = Symbol('MediaZipRepository');
export const MEDIA_BROWSE_REPOSITORY = Symbol('MediaBrowseRepository');
/** A photo's swatch cuts (brief P11): the media repository's own lookup. */
export const MEDIA_CUT_REPOSITORY = Symbol('MediaCutRepository');
export const LANGUAGE_COVERAGE_REPOSITORY = Symbol('LanguageCoverageRepository');
/** Gmail mailboxes in the admin and Contact Us delivery (owner log § stores, Contact Us and Gmail mailboxes). */
export const MAILBOX_PORT = Symbol('MailboxPort');
/** The add-only way into Gmail for Contact Us messages; null on a server without its key. */
export const MAIL_DROP = Symbol('MailDropPort');
export const MAILBOX_REPOSITORY = Symbol('MailboxRepository');
export const MAILBOX_ACCESS_REPOSITORY = Symbol('MailboxAccessRepository');
export const MAILBOX_TOKEN_STORE = Symbol('MailboxTokenStore');
export const CONTACT_MESSAGE_REPOSITORY = Symbol('ContactMessageRepository');
export const MAILBOX_OUTBOX_REPOSITORY = Symbol('MailboxOutboxRepository');
export const SAVED_REPLY_REPOSITORY = Symbol('SavedReplyRepository');
export const WISHLIST_REPOSITORY = Symbol('WishlistRepository');
/** Purchases and stock (brief revision 2, accepted 2026-11-15). */
export const SUPPLIER_REPOSITORY = Symbol('SupplierRepository');
export const SUPPLIER_ITEM_CODE_REPOSITORY = Symbol('SupplierItemCodeRepository');
export const PURCHASE_ORDER_REPOSITORY = Symbol('PurchaseOrderRepository');
export const PURCHASE_ENTRY_REPOSITORY = Symbol('PurchaseEntryRepository');
export const SUPPLIER_PAYMENT_REPOSITORY = Symbol('SupplierPaymentRepository');
export const PURCHASE_RETURN_REPOSITORY = Symbol('PurchaseReturnRepository');
export const STOCK_HOLD_REPOSITORY = Symbol('StockHoldRepository');
export const ADJUSTMENT_REQUEST_REPOSITORY = Symbol('AdjustmentRequestRepository');
export const STOCK_COUNT_REPOSITORY = Symbol('StockCountRepository');
export const OPENING_STOCK_REPOSITORY = Symbol('OpeningStockRepository');
export const NUMBER_ALLOCATOR = Symbol('NumberAllocatorPort');
export const INVENTORY_SETTINGS_REPOSITORY = Symbol('InventorySettingsRepository');
export const SHOP_DETAILS_REPOSITORY = Symbol('ShopDetailsRepository');
/** Company setup (accounts brief J, CT, G1–G2). */
export const COMPANY_REPOSITORY = Symbol('CompanyRepository');
export const EDOC_REPOSITORY = Symbol('EDocRepository');
export const EDOC_KEY_STORE = Symbol('EDocKeyStore');
export const LOCATION_REPOSITORY = Symbol('LocationRepository');
/** Brief 26 B8: what is still open or held at a location. */
export const LOCATION_USE = Symbol('LocationUsePort');
export const DETAIL_PAPERS = Symbol('DetailPapersPort');
/** Accounts brief J3: how many records use each feature switch. */
export const FEATURE_USE = Symbol('FeatureUsePort');
/** The general ledger (accounts brief Q, T, D10). */
export const GENERAL_LEDGER_REPOSITORY = Symbol('GeneralLedgerRepository');
export const PERIOD_LOCK_REPOSITORY = Symbol('PeriodLockRepository');
export const DOCUMENT_LOCK_REPOSITORY = Symbol('DocumentLockRepository');
export const GST_RETURN_REPOSITORY = Symbol('GstReturnRepository');
export const OLD_DAY_REPOSITORY = Symbol('OldDayRepository');
export const TAX_INVOICE_REPOSITORY = Symbol('TaxInvoiceRepository');
/** Returns, credit notes and debit notes (accounts brief B). */
export const ORDER_RETURN_REPOSITORY = Symbol('OrderReturnRepository');
export const CREDIT_NOTE_REPOSITORY = Symbol('CreditNoteRepository');
export const DEBIT_NOTE_REPOSITORY = Symbol('DebitNoteRepository');
export const REFUND_VOUCHER_REPOSITORY = Symbol('RefundVoucherRepository');
/** The customer wallet (owner, 29 Nov 2026). */
export const WALLET_REPOSITORY = Symbol('WalletRepository');
/** Gift cards, their lots and statement; the gift card product's occasions, designs and settings (7 Dec 2026). */
export const GIFT_CARD_REPOSITORY = Symbol('GiftCardRepository');
export const GIFT_CARD_DESIGN_REPOSITORY = Symbol('GiftCardDesignRepository');
/** Refunds staff made inside PayPal, recorded for the books (wallet brief W11). */
export const PAYPAL_REFUND_REPOSITORY = Symbol('PaypalRefundRepository');
/** Payment disputes and chargebacks (30 Nov 2026). */
export const PAYMENT_DISPUTE_REPOSITORY = Symbol('PaymentDisputeRepository');
/** Delivery partners' bills linked to parcels (split-charge brief DB1–DB2). */
export const BILL_PARCELS_REPOSITORY = Symbol('BillParcelsRepository');
export const BILL_PARCEL_ROW_REPOSITORY = Symbol('BillParcelRowRepository');
/** Accounts templates and what the books were installed from (accounts templates T2). */
export const ACCOUNTS_TEMPLATE_REPOSITORY = Symbol('AccountsTemplateRepository');
export const TEMPLATE_INSTALL_REPOSITORY = Symbol('TemplateInstallRepository');
/** RI: the company's "Law updates that change no recorded document" setting. */
export const LAW_UPDATES_REPOSITORY = Symbol('LawUpdatesRepository');
/** Accounts › Vouchers and the Day book read over every document (accounts brief A). */
export const ACCOUNTS_LISTS_READER = Symbol('AccountsListsReader');
/** Self-invoices and payment vouchers (accounts brief D). */
export const SELF_INVOICE_REPOSITORY = Symbol('SelfInvoiceRepository');
export const PARTY_OPENING_REPOSITORY = Symbol('PartyOpeningRepository');
/** Accounts › Government corrections (E7, 19 Dec 2026). */
export const GOV_CORRECTION_REPOSITORY = Symbol('GovCorrectionRepository');
/** Cash boxes, sheets, petty expenses and claims (accounts brief O). */
export const CASH_REPOSITORY = Symbol('CashRepository');
/** Brief 26 B5: deposits and cash moves waiting for a second person. */
export const CASH_MOVE_REPOSITORY = Symbol('CashMoveRepository');
/** Brief 26 B2, B3: TDS deducted on payments and its challans. */
export const TDS_REPOSITORY = Symbol('TdsRepository');
export const TRANSFER_REPOSITORY = Symbol('TransferRepository');
/** Order to Invoice brief: stock-out notes. */
export const STOCK_OUT_NOTE_REPOSITORY = Symbol('StockOutNoteRepository');
export const BANK_REPOSITORY = Symbol('BankRepository');
/** Brief 26 revision 9: Settings › Payment methods. */
export const PAYMENT_METHOD_REPOSITORY = Symbol('PaymentMethodRepository');
/** The paper invoice books and their leaves (date rules, version 2, 26 Dec 2026). */
export const PAPER_BOOK_REPOSITORY = Symbol('PaperBookRepository');
export const ONCE_KEY_REPOSITORY = Symbol('OnceKeyRepository');
export const FILE_IMPORT_REPOSITORY = Symbol('FileImportRepository');
export const FILE_IMPORT_ROW_REPOSITORY = Symbol('FileImportRowRepository');
export const BANK_STATEMENT_REPOSITORY = Symbol('BankStatementRepository');
export const SETTLEMENT_REPOSITORY = Symbol('SettlementRepository');
export const GST_RETURN_DRAFT_REPOSITORY = Symbol('GstReturnDraftRepository');
export const GSTR2B_REPOSITORY = Symbol('Gstr2bRepository');
export const GST_ANNUAL_NOTE_REPOSITORY = Symbol('GstAnnualNoteRepository');
export const REPORT_DEFINITION_REPOSITORY = Symbol('ReportDefinitionRepository');
export const FIXED_ASSET_REPOSITORY = Symbol('FixedAssetRepository');
export const RECURRING_ENTRY_REPOSITORY = Symbol('RecurringEntryRepository');
export const EMPLOYEE_REPOSITORY = Symbol('EmployeeRepository');
/** Brief 26 SR3: increment plans saved by name. */
export const INCREMENT_PLAN_REPOSITORY = Symbol('IncrementPlanRepository');
export const ATTENDANCE_REPOSITORY = Symbol('AttendanceRepository');
export const ATTENDANCE_DAY_REPOSITORY = Symbol('AttendanceDayRepository');
export const PENALTY_MONTH_REPOSITORY = Symbol('PenaltyMonthRepository');
export const CALENDAR_DAY_REPOSITORY = Symbol('CalendarDayRepository');
export const ISSUED_DOCUMENT_REPOSITORY = Symbol('IssuedDocumentRepository');
export const PAYROLL_RUN_REPOSITORY = Symbol('PayrollRunRepository');
export const PAYROLL_RULES_REPOSITORY = Symbol('PayrollRulesRepository');
/** The States' minimum-wage notices, which may start in a month already paid. */
export const WAGE_NOTICE_REPOSITORY = Symbol('WageNoticeRepository');
export const SALARY_TEMPLATE_REPOSITORY = Symbol('SalaryTemplateRepository');
export const STATUTORY_FILING_REPOSITORY = Symbol('StatutoryFilingRepository');
export const PAYROLL_ADVANCE_REPOSITORY = Symbol('PayrollAdvanceRepository');
export const YEAR_CLOSE_REPOSITORY = Symbol('YearCloseRepository');
export const EXPENSE_BILL_REPOSITORY = Symbol('ExpenseBillRepository');
/** The register of supplier papers already in the books (one document per supplier paper). */
export const SUPPLIER_BILL_REGISTER = Symbol('SupplierBillRegister');
export const BOOKS_IMPORT_REPOSITORY = Symbol('BooksImportRepository');
export const PAYMENT_VOUCHER_REPOSITORY = Symbol('PaymentVoucherRepository');
/** Where money lands (Postings and Convert brief AP-D1). */
export const MONEY_LANDING_REPOSITORY = Symbol('MoneyLandingRepository');
export const STOCK_MOVEMENT = Symbol('StockMovementPort');
export const STOCK_READ_REPOSITORY = Symbol('StockReadRepository');
/** A-27: stock movements by the day they happened. */
export const STOCK_EVENTS = Symbol('StockEventsPort');
export const INVENTORY_COST_LAYER_REPOSITORY = Symbol('InventoryCostLayerRepository');
/** Business documents as PDF (owner decision 2026-11-17: Chromium through Playwright). */
export const DOCUMENT_RENDERER = Symbol('DocumentRendererPort');
export const DOCUMENT_FORMAT_REPOSITORY = Symbol('DocumentFormatRepository');
/** Payroll documents brief PD6 (2 Dec 2026): signatures saved for document formats. */
export const DOCUMENT_SIGNATURE_REPOSITORY = Symbol('DocumentSignatureRepository');
/** Locations brief §9b: each issued document's seller details as kept. */
export const DOCUMENT_ISSUER_REPOSITORY = Symbol('DocumentIssuerRepository');
/** Read-only counts of the background queues, for the operations address (`/ops`). */
export const QUEUE_STATS = Symbol('QueueStatsPort');
/** Orders and checkout (brief approved 2026-11-20). */
export const ADMIN_ORDER_REPOSITORY = Symbol('AdminOrderRepository');
export const ORDER_PAYMENT_REPOSITORY = Symbol('OrderPaymentRepository');
export const PAYMENT_REQUEST_REPOSITORY = Symbol('PaymentRequestRepository');
export const PAYMENT_ATTEMPT_REPOSITORY = Symbol('PaymentAttemptRepository');
export const SHIPMENT_REPOSITORY = Symbol('ShipmentRepository');
export const BUSINESS_REPOSITORY = Symbol('BusinessRepository');
export const LEDGER_REPOSITORY = Symbol('LedgerRepository');
export const PRICE_ZONE_REPOSITORY = Symbol('PriceZoneRepository');
export const COUPON_REPOSITORY = Symbol('CouponRepository');
export const DOCUMENT_NUMBERING_REPOSITORY = Symbol('DocumentNumberingRepository');
export const ORDER_SETTINGS_REPOSITORY = Symbol('OrderSettingsRepository');
export const GEO_DATA_PORT = Symbol('GeoDataPort');
/** Which country a mobile number belongs to, and the code that tells countries sharing one apart (core `PhoneNumbersPort`). */
export const PHONE_NUMBERS_PORT = Symbol('PhoneNumbersPort');
export const EINVOICE_PORT = Symbol('EInvoicePort');
export const EWAYBILL_PORT = Symbol('EWayBillPort');
/** The gateways' own payment requests, by gateway (CCAvenue Quick Invoice, PayPal Invoicing). */
export const PAYMENT_REQUEST_PORTS = Symbol('PaymentRequestPorts');
export const CHECKOUT_GATEWAYS = Symbol('CheckoutGateways');
