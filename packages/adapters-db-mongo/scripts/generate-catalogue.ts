import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { type Schema, type SchemaType } from 'mongoose';

import {
	AdminInviteModel,
	AdminUserModel,
	AttributeDefinitionModel,
	AuditLogModel,
	AuthIdentityModel,
	AuthRateLimitModel,
	AuthSessionModel,
	CartModel,
	CategoryFacetConfigModel,
	CategoryModel,
	CategoryPlacementModel,
	ConsentEventModel,
	ContentBlockModel,
	CurrencyModel,
	CustomerModel,
	EmailVerificationTokenModel,
	FaqEntryModel,
	InventoryCostLayerModel,
	InventoryLedgerModel,
	MediaAssetModel,
	MediaRoleModel,
	MessageOutboxModel,
	NotificationChannelSettingsModel,
	NotificationTemplateModel,
	ProductInsightSetModel,
	StockAlertModel,
	OAuthStateModel,
	OtpChallengeModel,
	OrderModel,
	PasswordCredentialModel,
	PasswordResetTokenModel,
	PendingContactChangeModel,
	PendingSignupModel,
	PinCredentialModel,
	ProductBundleModel,
	ProductModel,
	ProductQuestionModel,
	ProductRelationModel,
	ProductVariantModel,
	PromotionModel,
	RatingAggregateModel,
	ReviewModel,
	RoleModel,
	SiteSettingModel,
	AdminUserRoleAssignmentModel,
	AddonTemplateModel,
	AnalyticsDailyAggregateModel,
	BlogCategoryModel,
	BlogPostModel,
	BlogTagModel,
	ContactMessageModel,
	MailboxModel,
	MailboxAccessModel,
	SearchQueryAggregateModel,
	SearchTermModel,
	SeoRedirectModel,
	SeoRouteModel,
	ShopEventModel,
	StoreLocationModel,
	WishlistItemModel,
	ReleaseMarkerModel,
	ReleaseMigrationModel,
	SearchCheckModel,
	SearchOutboxModel,
	BundlePriceMethodModel,
	MediaProfileModel,
	LegalPageModel,
	LegalPageRevisionModel,
	ProductDraftModel,
	ShippingExceptionModel,
	ShippingProviderConfigModel,
	ShippingRuleSetModel,
	ShippingRuleSetVersionModel,
	BuilderPageModel,
	PageLayoutModel,
	PageLayoutRevisionModel,
	SavedBlockModel,
	MailboxOutboxModel,
	SavedReplyModel,
	CommunicationSwitchModel,
	LanguageModel,
	EmailPictureModel,
	MediaFavouriteModel,
	MediaFolderModel,
	MediaShareLinkModel,
	MediaZipModel,
	StorageReservationModel,
	DocumentFormatModel,
	InventorySettingsModel,
	OpeningStockModel,
	PurchaseInvoiceModel,
	PurchaseOrderModel,
	PurchaseReturnModel,
	SequenceModel,
	ShopDetailsModel,
	StockAdjustmentModel,
	StockCountModel,
	StockHoldModel,
	SupplierItemCodeModel,
	SupplierModel,
	SupplierPaymentModel,
	CouponModel,
	CouponUseModel,
	LedgerEntryModel,
	PaymentAttemptModel,
	PaymentModel,
	PaymentRequestModel,
	PriceZoneModel,
	ShipmentModel,
	CompanyProfileModel,
	FeatureSwitchesModel,
	GstRegistrationModel,
	EDocCallModel,
	EDocKeysModel,
	EDocSettingsModel,
	EDocumentModel,
	AdminUserLocationsModel,
	LocationModel,
	AccountGroupModel,
	AccountsTemplateModel,
	DocumentLockModel,
	GstReturnModel,
	JournalLineModel,
	JournalVoucherModel,
	LedgerModel,
	LedgerSettingModel,
	PeriodLockModel,
	TaxInvoiceModel,
	TemplateInstallModel,
	VoucherDraftModel,
	CreditNoteModel,
	DebitNoteModel,
	OrderReturnModel,
	RefundVoucherModel,
	PaymentVoucherModel,
	SelfInvoiceModel,
	CashBoxModel,
	CashMoveRequestModel,
	CashSettingModel,
	CashSheetLineModel,
	CashSheetModel,
	ExpenseClaimModel,
	PettyExpenseModel,
	TdsChallanModel,
	TdsDeductionModel,
	TdsReceivableModel,
	StockTransferModel,
	AttendanceDayModel,
	BankAccountModel,
	BankImportModel,
	BankLayoutModel,
	BankLineModel,
	BankMatchRuleModel,
	BooksImportModel,
	CalendarDayModel,
	DocumentSignatureModel,
	EmployeeModel,
	ExpenseBillModel,
	FeeInvoiceModel,
	FixedAssetModel,
	GstAnnualNoteModel,
	GstReturnDraftModel,
	Gstr2bImportModel,
	IncrementPlanModel,
	IssuedDocumentModel,
	PayrollAdvanceModel,
	PayrollAttendanceModel,
	PayrollRulesModel,
	PayrollRunModel,
	PenaltyMonthModel,
	RecurringEntryModel,
	ReportDefinitionModel,
	SalaryTemplateModel,
	SettlementModel,
	StatutoryFilingModel,
	YearCloseModel,
	PaymentMethodModel,
	LocationStockModel,
	PaymentDisputeModel,
	PaypalRefundModel,
	CustomerWalletModel,
	WalletEntryModel,
	InsightBoardModel,
	InsightChartModel,
	InsightNoteModel,
	InsightSettingModel,
	BillParcelsModel,
	DeliveryListColumnsModel,
} from '../src/models/index';
import * as modelExports from '../src/models/index';

type CatalogueModel = {
	modelName: string;
	collection: { collectionName: string };
	schema: Schema;
};

const packageRoot = resolve(process.cwd());
const repositoryRoot = resolve(packageRoot, '../..');

const modelSources: Array<{
	model: CatalogueModel;
	source: string;
	context: string;
	purpose: string;
}> = [
	{
		model: CategoryModel,
		source: 'packages/adapters-db-mongo/src/models/category.model.ts',
		context: 'Catalogue',
		purpose: 'Current category hierarchy and presentation metadata.',
	},
	{
		model: ProductModel,
		source: 'packages/adapters-db-mongo/src/models/product.model.ts',
		context: 'Catalogue',
		purpose: 'Current product, price, merchandising, and variation scaffold.',
	},
	{
		model: PromotionModel,
		source: 'packages/adapters-db-mongo/src/models/promotion.model.ts',
		context: 'Commerce',
		purpose: 'Current promotion eligibility and coupon scaffold.',
	},
	{
		model: OrderModel,
		source: 'packages/adapters-db-mongo/src/models/order.model.ts',
		context: 'Orders',
		purpose: 'Current order totals, lifecycle, and payment-gateway scaffold.',
	},
	{
		model: CurrencyModel,
		source: 'packages/adapters-db-mongo/src/models/currency.model.ts',
		context: 'Currency',
		purpose: 'Current INR-derived currency and PayPal gross-up configuration.',
	},
	{
		model: CartModel,
		source: 'packages/adapters-db-mongo/src/models/cart.model.ts',
		context: 'Cart',
		purpose: 'Current guest or user cart and line scaffold.',
	},
	{
		model: CustomerModel,
		source: 'packages/adapters-db-mongo/src/models/customer.model.ts',
		context: 'Identity',
		purpose: 'Storefront customer profile, consent, and address scaffold (credentials extracted).',
	},
	{
		model: AdminUserModel,
		source: 'packages/adapters-db-mongo/src/models/admin-user.model.ts',
		context: 'Identity',
		purpose: 'Back-office operator profile and coarse role (credentials extracted).',
	},
	{
		model: PasswordCredentialModel,
		source: 'packages/adapters-db-mongo/src/models/credential.model.ts',
		context: 'Identity',
		purpose: 'Argon2id password hashes for customers and admin users (select:false secrets).',
	},
	{
		model: PinCredentialModel,
		source: 'packages/adapters-db-mongo/src/models/credential.model.ts',
		context: 'Identity',
		purpose: 'Admin PIN hashes and lockout counters (select:false secrets).',
	},
	{
		model: AuthIdentityModel,
		source: 'packages/adapters-db-mongo/src/models/credential.model.ts',
		context: 'Identity',
		purpose: 'External OAuth identity links for a subject (no provider secrets).',
	},
	{
		model: AuthSessionModel,
		source: 'packages/adapters-db-mongo/src/models/auth-session.model.ts',
		context: 'Identity',
		purpose: 'Current rotating, session-bound refresh and CSRF persistence capability.',
	},
	{
		model: OtpChallengeModel,
		source: 'packages/adapters-db-mongo/src/models/auth-challenge.model.ts',
		context: 'Identity',
		purpose: 'Current hash-only, single-use OTP challenge persistence capability.',
	},
	{
		model: OAuthStateModel,
		source: 'packages/adapters-db-mongo/src/models/auth-challenge.model.ts',
		context: 'Identity',
		purpose: 'Current hash-only OAuth state, nonce, and PKCE persistence capability.',
	},
	{
		model: PasswordResetTokenModel,
		source: 'packages/adapters-db-mongo/src/models/auth-token.model.ts',
		context: 'Identity',
		purpose: 'Current hash-only, single-use password-reset token persistence capability.',
	},
	{
		model: EmailVerificationTokenModel,
		source: 'packages/adapters-db-mongo/src/models/auth-token.model.ts',
		context: 'Identity',
		purpose: 'Current hash-only, single-use email-verification token persistence capability.',
	},
	{
		model: AdminInviteModel,
		source: 'packages/adapters-db-mongo/src/models/auth-token.model.ts',
		context: 'Identity',
		purpose: 'Current hash-only admin-invite and acceptance-audit persistence capability.',
	},
	{
		model: AuthRateLimitModel,
		source: 'packages/adapters-db-mongo/src/models/auth-rate-limit.model.ts',
		context: 'Identity',
		purpose: 'Current atomic, TTL-expiring auth rate-limit counter capability.',
	},
	{
		model: PendingSignupModel,
		source: 'packages/adapters-db-mongo/src/models/pending-signup.model.ts',
		context: 'Identity',
		purpose: 'Short-lived server-held verification state used before a customer account is created.',
	},
	{
		model: PendingContactChangeModel,
		source: 'packages/adapters-db-mongo/src/models/pending-contact-change.model.ts',
		context: 'Identity',
		purpose: 'Short-lived server-held verification state for a customer email or phone change.',
	},
	{
		model: RoleModel,
		source: 'packages/adapters-db-mongo/src/models/rbac.model.ts',
		context: 'Authorization',
		purpose: 'Reusable permission bundles constrained to a coarse audience role.',
	},
	{
		model: AdminUserRoleAssignmentModel,
		source: 'packages/adapters-db-mongo/src/models/rbac.model.ts',
		context: 'Authorization',
		purpose: 'Auditable user-to-role grants with one active assignment per role.',
	},
	{
		model: ConsentEventModel,
		source: 'packages/adapters-db-mongo/src/models/consent.model.ts',
		context: 'Privacy',
		purpose: 'Append-only user and guest consent history.',
	},
	{
		model: CategoryPlacementModel,
		source: 'packages/adapters-db-mongo/src/models/catalog-structure.model.ts',
		context: 'Catalogue',
		purpose: 'Category placement paths, canonical placement, and visibility.',
	},
	{
		model: CategoryFacetConfigModel,
		source: 'packages/adapters-db-mongo/src/models/catalog-structure.model.ts',
		context: 'Catalogue',
		purpose: 'Category-scoped storefront facet configuration.',
	},
	{
		model: AttributeDefinitionModel,
		source: 'packages/adapters-db-mongo/src/models/catalog-structure.model.ts',
		context: 'Catalogue',
		purpose: 'Canonical attribute definitions and option display policy.',
	},
	{
		model: ProductVariantModel,
		source: 'packages/adapters-db-mongo/src/models/product-variant.model.ts',
		context: 'Catalogue',
		purpose: 'First-class SKU variants and purchasable option combinations.',
	},
	{
		model: ProductBundleModel,
		source: 'packages/adapters-db-mongo/src/models/merchandising.model.ts',
		context: 'Merchandising',
		purpose: 'Bundle components and nesting evidence.',
	},
	{
		model: ProductRelationModel,
		source: 'packages/adapters-db-mongo/src/models/merchandising.model.ts',
		context: 'Merchandising',
		purpose: 'Typed product relations and automatic visibility pausing.',
	},
	{
		model: MediaAssetModel,
		source: 'packages/adapters-db-mongo/src/models/media.model.ts',
		context: 'Media',
		purpose: 'Reference-counted media assets and soft-delete lifecycle.',
	},
	{
		model: MediaRoleModel,
		source: 'packages/adapters-db-mongo/src/models/media.model.ts',
		context: 'Media',
		purpose:
			'Editable image size ladder: seeded roles plus operator roles, versioned so edits mark derivatives stale.',
	},
	{
		model: ContentBlockModel,
		source: 'packages/adapters-db-mongo/src/models/content-block.model.ts',
		context: 'Media',
		purpose: 'Banners by page position and slot, with per-viewport images and per-locale text.',
	},
	{
		model: SiteSettingModel,
		source: 'packages/adapters-db-mongo/src/models/content-block.model.ts',
		context: 'Media',
		purpose: 'Typed site settings, one document per key: home hero layout and the YouTube rail.',
	},
	{
		model: InventoryLedgerModel,
		source: 'packages/adapters-db-mongo/src/models/inventory.model.ts',
		context: 'Inventory',
		purpose: 'Atomic stock movements and immutable quantity evidence.',
	},
	{
		model: InventoryCostLayerModel,
		source: 'packages/adapters-db-mongo/src/models/inventory.model.ts',
		context: 'Inventory',
		purpose: 'FIFO receipt, consume, and release cost layers.',
	},
	{
		model: AuditLogModel,
		source: 'packages/adapters-db-mongo/src/models/governance.model.ts',
		context: 'Governance',
		purpose: 'Append-only operational and security audit evidence.',
	},
	{
		model: NotificationChannelSettingsModel,
		source: 'packages/adapters-db-mongo/src/models/governance.model.ts',
		context: 'Notifications',
		purpose: 'Per-channel and category notification policy.',
	},
	{
		model: StockAlertModel,
		source: 'packages/adapters-db-mongo/src/models/stock-alert.model.ts',
		context: 'Notifications',
		purpose: 'Back-in-stock requests, one per customer and variant.',
	},
	{
		model: ProductInsightSetModel,
		source: 'packages/adapters-db-mongo/src/models/stock-alert.model.ts',
		context: 'Catalog',
		purpose: 'Weekly saved analytics behind the bestseller and trending badges.',
	},
	{
		model: NotificationTemplateModel,
		source: 'packages/adapters-db-mongo/src/models/governance.model.ts',
		context: 'Notifications',
		purpose: 'Versioned transactional and marketing message templates.',
	},
	{
		model: MessageOutboxModel,
		source: 'packages/adapters-db-mongo/src/models/governance.model.ts',
		context: 'Notifications',
		purpose: 'Idempotent notification delivery outbox and recorded result.',
	},
	{
		model: FaqEntryModel,
		source: 'packages/adapters-db-mongo/src/models/content.model.ts',
		context: 'Content',
		purpose: 'Scoped FAQ entries for product and category resolution.',
	},
	{
		model: ProductQuestionModel,
		source: 'packages/adapters-db-mongo/src/models/content.model.ts',
		context: 'Content',
		purpose: 'Moderated product questions with private asker contact.',
	},
	{
		model: ReviewModel,
		source: 'packages/adapters-db-mongo/src/models/content.model.ts',
		context: 'Content',
		purpose: 'Verified-purchase product reviews and moderation state.',
	},
	{
		model: RatingAggregateModel,
		source: 'packages/adapters-db-mongo/src/models/content.model.ts',
		context: 'Content',
		purpose: 'Approved-review rating totals and distribution.',
	},
	{
		model: AddonTemplateModel,
		source: 'packages/adapters-db-mongo/src/models/merchandising.model.ts',
		context: 'Merchandising',
		purpose: 'Reusable add-on templates (for example blouse stitching) offered on products.',
	},
	{
		model: AnalyticsDailyAggregateModel,
		source: 'packages/adapters-db-mongo/src/models/search-analytics.model.ts',
		context: 'Analytics',
		purpose: 'Daily totals the admin dashboard reads; counts only, no visitor data.',
	},
	{
		model: BlogCategoryModel,
		source: 'packages/adapters-db-mongo/src/models/blog.model.ts',
		context: 'Content',
		purpose: 'Blog categories, per language, with their own live or draft status.',
	},
	{
		model: BlogPostModel,
		source: 'packages/adapters-db-mongo/src/models/blog.model.ts',
		context: 'Content',
		purpose: 'Blog posts per language, with cover, categories, tags, publish date and Go Live state.',
	},
	{
		model: BlogTagModel,
		source: 'packages/adapters-db-mongo/src/models/blog.model.ts',
		context: 'Content',
		purpose: 'Blog tags, per language, with their own live or draft status.',
	},
	{
		model: ContactMessageModel,
		source: 'packages/adapters-db-mongo/src/models/mailbox.model.ts',
		context: 'Mailboxes',
		purpose: 'Contact Us messages from the shop, kept for the admin inbox.',
	},
	{
		model: MailboxModel,
		source: 'packages/adapters-db-mongo/src/models/mailbox.model.ts',
		context: 'Mailboxes',
		purpose: 'Connected Gmail mailboxes the admin inbox reads and sends from.',
	},
	{
		model: MailboxAccessModel,
		source: 'packages/adapters-db-mongo/src/models/mailbox.model.ts',
		context: 'Mailboxes',
		purpose: 'Which staff can read or send from each mailbox.',
	},
	{
		model: SearchQueryAggregateModel,
		source: 'packages/adapters-db-mongo/src/models/search-analytics.model.ts',
		context: 'Analytics',
		purpose: 'Search words and how often they were used or found nothing; totals only.',
	},
	{
		model: SearchTermModel,
		source: 'packages/adapters-db-mongo/src/models/search-dictionary.model.ts',
		context: 'Search',
		purpose: 'Search dictionary: synonyms and spellings the shop search understands.',
	},
	{
		model: SeoRedirectModel,
		source: 'packages/adapters-db-mongo/src/models/merchandising.model.ts',
		context: 'Content',
		purpose: 'Old addresses that redirect to their new pages.',
	},
	{
		model: SeoRouteModel,
		source: 'packages/adapters-db-mongo/src/models/seoRoute.model.ts',
		context: 'Content',
		purpose: 'Shop addresses and the page each one serves.',
	},
	{
		model: ShopEventModel,
		source: 'packages/adapters-db-mongo/src/models/shop-event.model.ts',
		context: 'Merchandising',
		purpose: 'Launch and sale events: setup, schedule, state, popup and the record kept after a sale.',
	},
	{
		model: StoreLocationModel,
		source: 'packages/adapters-db-mongo/src/models/store-location.model.ts',
		context: 'Content',
		purpose: 'Physical stores shown on Contact Us, with address, hours and map.',
	},
	{
		model: WishlistItemModel,
		source: 'packages/adapters-db-mongo/src/models/wishlist-item.model.ts',
		context: 'Customers',
		purpose: 'Products a signed-in customer saved to their wishlist.',
	},
	{
		model: ReleaseMarkerModel,
		source: 'packages/adapters-db-mongo/src/models/release-migration.model.ts',
		context: 'Releases',
		purpose: 'One marker value recording which release steps have run.',
	},
	{
		model: ReleaseMigrationModel,
		source: 'packages/adapters-db-mongo/src/models/release-migration.model.ts',
		context: 'Releases',
		purpose: 'One data migration that ran during a release, with its result and how long it took.',
	},
	{
		model: SearchCheckModel,
		source: 'packages/adapters-db-mongo/src/models/search-outbox.model.ts',
		context: 'Search',
		purpose: 'One check comparing the search index with the database, listing missing and extra entries.',
	},
	{
		model: SearchOutboxModel,
		source: 'packages/adapters-db-mongo/src/models/search-outbox.model.ts',
		context: 'Search',
		purpose: 'One pending change waiting to be sent to the search index, with its retry count.',
	},
	{
		model: BundlePriceMethodModel,
		source: 'packages/adapters-db-mongo/src/models/merchandising.model.ts',
		context: 'Merchandising',
		purpose: 'One way of pricing a bundle, with its inputs, rules and version.',
	},
	{
		model: MediaProfileModel,
		source: 'packages/adapters-db-mongo/src/models/media.model.ts',
		context: 'Media',
		purpose: 'One image profile: the sizes, quality and upload limits applied to a kind of photo.',
	},
	{
		model: LegalPageModel,
		source: 'packages/adapters-db-mongo/src/models/legal-page.model.ts',
		context: 'Content',
		purpose: 'One legal page, such as terms or privacy, with its text and search-engine details.',
	},
	{
		model: LegalPageRevisionModel,
		source: 'packages/adapters-db-mongo/src/models/legal-page.model.ts',
		context: 'Content',
		purpose: 'One earlier saved version of a legal page.',
	},
	{
		model: ProductDraftModel,
		source: 'packages/adapters-db-mongo/src/models/product-draft.model.ts',
		context: 'Catalogue',
		purpose: 'One unfinished product or edit saved as a draft, with the form values and what is left to fix.',
	},
	{
		model: ShippingExceptionModel,
		source: 'packages/adapters-db-mongo/src/models/shipping.model.ts',
		context: 'Shipping',
		purpose: 'One product or category with its own domestic and international shipping charge.',
	},
	{
		model: ShippingProviderConfigModel,
		source: 'packages/adapters-db-mongo/src/models/shipping.model.ts',
		context: 'Shipping',
		purpose: 'The shipping provider settings, kept as one revisioned document.',
	},
	{
		model: ShippingRuleSetModel,
		source: 'packages/adapters-db-mongo/src/models/shipping.model.ts',
		context: 'Shipping',
		purpose: 'One named set of shipping rules, with its active version and working draft.',
	},
	{
		model: ShippingRuleSetVersionModel,
		source: 'packages/adapters-db-mongo/src/models/shipping.model.ts',
		context: 'Shipping',
		purpose: 'One activated version of a shipping rule set.',
	},
	{
		model: BuilderPageModel,
		source: 'packages/adapters-db-mongo/src/models/page-layout.model.ts',
		context: 'Page builder',
		purpose: 'One page the builder controls, with its schedule, settings and pending change.',
	},
	{
		model: PageLayoutModel,
		source: 'packages/adapters-db-mongo/src/models/page-layout.model.ts',
		context: 'Page builder',
		purpose: 'One page layout with its draft and last live revision.',
	},
	{
		model: PageLayoutRevisionModel,
		source: 'packages/adapters-db-mongo/src/models/page-layout.model.ts',
		context: 'Page builder',
		purpose: 'One saved revision of a page layout, with its sections.',
	},
	{
		model: SavedBlockModel,
		source: 'packages/adapters-db-mongo/src/models/page-layout.model.ts',
		context: 'Page builder',
		purpose: 'One page section saved by name so it can be reused.',
	},
	{
		model: MailboxOutboxModel,
		source: 'packages/adapters-db-mongo/src/models/mailbox.model.ts',
		context: 'Mailboxes',
		purpose: 'One outgoing inbox message waiting to be sent, with its send time and status.',
	},
	{
		model: SavedReplyModel,
		source: 'packages/adapters-db-mongo/src/models/mailbox.model.ts',
		context: 'Mailboxes',
		purpose: 'One saved reply that staff can insert into an inbox message.',
	},
	{
		model: CommunicationSwitchModel,
		source: 'packages/adapters-db-mongo/src/models/communication-switch.model.ts',
		context: 'Notifications',
		purpose: 'One on or off switch for a message channel and its use.',
	},
	{
		model: LanguageModel,
		source: 'packages/adapters-db-mongo/src/models/language.model.ts',
		context: 'Languages',
		purpose: 'One language of the admin or the shop, with when it was added, switched or removed.',
	},
	{
		model: EmailPictureModel,
		source: 'packages/adapters-db-mongo/src/models/media-library.model.ts',
		context: 'Media',
		purpose: 'One picture used in emails, with its size and how often it was sent.',
	},
	{
		model: MediaFavouriteModel,
		source: 'packages/adapters-db-mongo/src/models/media-library.model.ts',
		context: 'Media',
		purpose: 'One file or folder a person marked as a favourite.',
	},
	{
		model: MediaFolderModel,
		source: 'packages/adapters-db-mongo/src/models/media-library.model.ts',
		context: 'Media',
		purpose: 'One folder in the media library, with its parent, path, file count and size.',
	},
	{
		model: MediaShareLinkModel,
		source: 'packages/adapters-db-mongo/src/models/media-library.model.ts',
		context: 'Media',
		purpose: 'One share link to a media file, with its expiry, optional password and open count.',
	},
	{
		model: MediaZipModel,
		source: 'packages/adapters-db-mongo/src/models/media-library.model.ts',
		context: 'Media',
		purpose: 'One download bundle of media files, with its progress and expiry.',
	},
	{
		model: StorageReservationModel,
		source: 'packages/adapters-db-mongo/src/models/media-library.model.ts',
		context: 'Media',
		purpose: 'One short-lived claim on storage space made while an upload is under way.',
	},
	{
		model: DocumentFormatModel,
		source: 'packages/adapters-db-mongo/src/models/purchasing.model.ts',
		context: 'Documents',
		purpose: 'One printable layout for a kind of document, with its paper, blocks and version.',
	},
	{
		model: InventorySettingsModel,
		source: 'packages/adapters-db-mongo/src/models/purchasing.model.ts',
		context: 'Stock',
		purpose: 'The stock settings, kept as one document.',
	},
	{
		model: OpeningStockModel,
		source: 'packages/adapters-db-mongo/src/models/purchasing.model.ts',
		context: 'Stock',
		purpose: 'One opening stock entry that loads starting quantities.',
	},
	{
		model: PurchaseInvoiceModel,
		source: 'packages/adapters-db-mongo/src/models/purchasing.model.ts',
		context: 'Purchasing',
		purpose: 'One supplier bill, with its status, payment status and lines.',
	},
	{
		model: PurchaseOrderModel,
		source: 'packages/adapters-db-mongo/src/models/purchasing.model.ts',
		context: 'Purchasing',
		purpose: 'One order placed with a supplier, with its status and expected date.',
	},
	{
		model: PurchaseReturnModel,
		source: 'packages/adapters-db-mongo/src/models/purchasing.model.ts',
		context: 'Purchasing',
		purpose: 'One return of goods to a supplier, with its status.',
	},
	{
		model: SequenceModel,
		source: 'packages/adapters-db-mongo/src/models/purchasing.model.ts',
		context: 'Purchasing',
		purpose: 'One running counter used to number documents.',
	},
	{
		model: ShopDetailsModel,
		source: 'packages/adapters-db-mongo/src/models/purchasing.model.ts',
		context: 'Purchasing',
		purpose: 'The shop details printed on documents, kept as one document.',
	},
	{
		model: StockAdjustmentModel,
		source: 'packages/adapters-db-mongo/src/models/purchasing.model.ts',
		context: 'Stock',
		purpose: 'One request to correct the stock of a variant, with who asked and its status.',
	},
	{
		model: StockCountModel,
		source: 'packages/adapters-db-mongo/src/models/purchasing.model.ts',
		context: 'Stock',
		purpose: 'One physical stock count, with its status and start time.',
	},
	{
		model: StockHoldModel,
		source: 'packages/adapters-db-mongo/src/models/purchasing.model.ts',
		context: 'Stock',
		purpose: 'One quantity of a variant set aside, with the reason and its status.',
	},
	{
		model: SupplierItemCodeModel,
		source: 'packages/adapters-db-mongo/src/models/purchasing.model.ts',
		context: 'Purchasing',
		purpose: 'The code a supplier uses for an item, mapped to a variant.',
	},
	{
		model: SupplierModel,
		source: 'packages/adapters-db-mongo/src/models/purchasing.model.ts',
		context: 'Purchasing',
		purpose: 'One supplier, with its tax details, contacts and active state.',
	},
	{
		model: SupplierPaymentModel,
		source: 'packages/adapters-db-mongo/src/models/purchasing.model.ts',
		context: 'Purchasing',
		purpose: 'One payment made to a supplier against a bill.',
	},
	{
		model: CouponModel,
		source: 'packages/adapters-db-mongo/src/models/orders-build.model.ts',
		context: 'Commerce',
		purpose: 'One coupon code, with its channels, validity dates and use count.',
	},
	{
		model: CouponUseModel,
		source: 'packages/adapters-db-mongo/src/models/orders-build.model.ts',
		context: 'Commerce',
		purpose: 'One use of a coupon by a buyer on an order.',
	},
	{
		model: LedgerEntryModel,
		source: 'packages/adapters-db-mongo/src/models/orders-build.model.ts',
		context: 'Orders',
		purpose: 'One amount owed or paid for a business, linked to a document.',
	},
	{
		model: PaymentAttemptModel,
		source: 'packages/adapters-db-mongo/src/models/orders-build.model.ts',
		context: 'Orders',
		purpose: 'One attempt to collect payment for an order, with its state and next check.',
	},
	{
		model: PaymentModel,
		source: 'packages/adapters-db-mongo/src/models/orders-build.model.ts',
		context: 'Orders',
		purpose: 'One payment recorded against an order, with its method and state.',
	},
	{
		model: PaymentRequestModel,
		source: 'packages/adapters-db-mongo/src/models/orders-build.model.ts',
		context: 'Orders',
		purpose: 'One request for a customer to pay an order, with its expiry and status.',
	},
	{
		model: PriceZoneModel,
		source: 'packages/adapters-db-mongo/src/models/orders-build.model.ts',
		context: 'Orders',
		purpose: 'One price zone, with its code and status.',
	},
	{
		model: ShipmentModel,
		source: 'packages/adapters-db-mongo/src/models/orders-build.model.ts',
		context: 'Orders',
		purpose: 'One parcel shipped for an order, with its courier and tracking key.',
	},
	{
		model: CompanyProfileModel,
		source: 'packages/adapters-db-mongo/src/models/company.model.ts',
		context: 'Company',
		purpose: 'The company details, kept as one document.',
	},
	{
		model: FeatureSwitchesModel,
		source: 'packages/adapters-db-mongo/src/models/company.model.ts',
		context: 'Company',
		purpose: 'The accounts feature switches, kept as one document.',
	},
	{
		model: GstRegistrationModel,
		source: 'packages/adapters-db-mongo/src/models/company.model.ts',
		context: 'Company',
		purpose: 'One GST registration, with its GSTIN.',
	},
	{
		model: EDocCallModel,
		source: 'packages/adapters-db-mongo/src/models/edocs.model.ts',
		context: 'Tax documents',
		purpose: 'One call made to the e-invoice or e-way bill service, with its time and GSTIN.',
	},
	{
		model: EDocKeysModel,
		source: 'packages/adapters-db-mongo/src/models/edocs.model.ts',
		context: 'Tax documents',
		purpose: 'The stored keys for the e-invoice and e-way bill service.',
	},
	{
		model: EDocSettingsModel,
		source: 'packages/adapters-db-mongo/src/models/edocs.model.ts',
		context: 'Tax documents',
		purpose: 'The e-invoice and e-way bill settings, kept as one document.',
	},
	{
		model: EDocumentModel,
		source: 'packages/adapters-db-mongo/src/models/edocs.model.ts',
		context: 'Tax documents',
		purpose: 'One e-invoice or e-way bill for a document, with its status and GSTIN.',
	},
	{
		model: AdminUserLocationsModel,
		source: 'packages/adapters-db-mongo/src/models/locations.model.ts',
		context: 'Locations',
		purpose: 'The locations one staff member may work in.',
	},
	{
		model: LocationModel,
		source: 'packages/adapters-db-mongo/src/models/locations.model.ts',
		context: 'Locations',
		purpose: 'One business location, with its short code.',
	},
	{
		model: AccountGroupModel,
		source: 'packages/adapters-db-mongo/src/models/ledger.model.ts',
		context: 'Accounts',
		purpose: 'One group of ledgers in the chart of accounts.',
	},
	{
		model: AccountsTemplateModel,
		source: 'packages/adapters-db-mongo/src/models/ledger.model.ts',
		context: 'Accounts',
		purpose: 'One ready-made chart of accounts template, with its code.',
	},
	{
		model: DocumentLockModel,
		source: 'packages/adapters-db-mongo/src/models/ledger.model.ts',
		context: 'Accounts',
		purpose: 'One lock showing a person is editing an accounts document.',
	},
	{
		model: GstReturnModel,
		source: 'packages/adapters-db-mongo/src/models/ledger.model.ts',
		context: 'Tax documents',
		purpose: 'One GST return record.',
	},
	{
		model: JournalLineModel,
		source: 'packages/adapters-db-mongo/src/models/ledger.model.ts',
		context: 'Accounts',
		purpose: 'One debit or credit line of a journal voucher, for a ledger and location.',
	},
	{
		model: JournalVoucherModel,
		source: 'packages/adapters-db-mongo/src/models/ledger.model.ts',
		context: 'Accounts',
		purpose: 'One journal voucher, with its number, date and kind.',
	},
	{
		model: LedgerModel,
		source: 'packages/adapters-db-mongo/src/models/ledger.model.ts',
		context: 'Accounts',
		purpose: 'One ledger account, with its group.',
	},
	{
		model: LedgerSettingModel,
		source: 'packages/adapters-db-mongo/src/models/ledger.model.ts',
		context: 'Accounts',
		purpose: 'The ledger settings, kept as one document.',
	},
	{
		model: PeriodLockModel,
		source: 'packages/adapters-db-mongo/src/models/ledger.model.ts',
		context: 'Accounts',
		purpose: 'The date up to which accounts are closed to changes.',
	},
	{
		model: TaxInvoiceModel,
		source: 'packages/adapters-db-mongo/src/models/ledger.model.ts',
		context: 'Tax documents',
		purpose: 'One tax invoice issued for an order, with its number and GSTIN.',
	},
	{
		model: TemplateInstallModel,
		source: 'packages/adapters-db-mongo/src/models/ledger.model.ts',
		context: 'Accounts',
		purpose: 'The record of an accounts template that was installed.',
	},
	{
		model: VoucherDraftModel,
		source: 'packages/adapters-db-mongo/src/models/ledger.model.ts',
		context: 'Accounts',
		purpose: 'One voucher saved as a draft before posting.',
	},
	{
		model: CreditNoteModel,
		source: 'packages/adapters-db-mongo/src/models/returns.model.ts',
		context: 'Tax documents',
		purpose: 'One credit note issued to a customer, with its GSTIN.',
	},
	{
		model: DebitNoteModel,
		source: 'packages/adapters-db-mongo/src/models/returns.model.ts',
		context: 'Tax documents',
		purpose: 'One debit note issued, with its GSTIN and number.',
	},
	{
		model: OrderReturnModel,
		source: 'packages/adapters-db-mongo/src/models/returns.model.ts',
		context: 'Orders',
		purpose: 'One return of goods on an order.',
	},
	{
		model: RefundVoucherModel,
		source: 'packages/adapters-db-mongo/src/models/returns.model.ts',
		context: 'Tax documents',
		purpose: 'One refund voucher issued against a payment.',
	},
	{
		model: PaymentVoucherModel,
		source: 'packages/adapters-db-mongo/src/models/self-invoices.model.ts',
		context: 'Tax documents',
		purpose: 'One payment voucher for a purchase from an unregistered supplier.',
	},
	{
		model: SelfInvoiceModel,
		source: 'packages/adapters-db-mongo/src/models/self-invoices.model.ts',
		context: 'Tax documents',
		purpose: 'One invoice the business raises for itself for a supplier who issues none.',
	},
	{
		model: CashBoxModel,
		source: 'packages/adapters-db-mongo/src/models/cash.model.ts',
		context: 'Cash',
		purpose: 'One cash box, tied to a ledger and a location.',
	},
	{
		model: CashMoveRequestModel,
		source: 'packages/adapters-db-mongo/src/models/cash.model.ts',
		context: 'Cash',
		purpose: 'One request to move cash between boxes, with its status.',
	},
	{
		model: CashSettingModel,
		source: 'packages/adapters-db-mongo/src/models/cash.model.ts',
		context: 'Cash',
		purpose: 'The cash settings, kept as one document.',
	},
	{
		model: CashSheetLineModel,
		source: 'packages/adapters-db-mongo/src/models/cash.model.ts',
		context: 'Cash',
		purpose: 'One line on a cash sheet, for a voucher and box.',
	},
	{
		model: CashSheetModel,
		source: 'packages/adapters-db-mongo/src/models/cash.model.ts',
		context: 'Cash',
		purpose: 'One cash sheet for a box and day, open or closed.',
	},
	{
		model: ExpenseClaimModel,
		source: 'packages/adapters-db-mongo/src/models/cash.model.ts',
		context: 'Cash',
		purpose: 'One staff expense claim, with its number and status.',
	},
	{
		model: PettyExpenseModel,
		source: 'packages/adapters-db-mongo/src/models/cash.model.ts',
		context: 'Cash',
		purpose: 'One small expense paid from a cash box.',
	},
	{
		model: TdsChallanModel,
		source: 'packages/adapters-db-mongo/src/models/cash.model.ts',
		context: 'Tax documents',
		purpose: 'One tax-deducted-at-source challan for a month and code.',
	},
	{
		model: TdsDeductionModel,
		source: 'packages/adapters-db-mongo/src/models/cash.model.ts',
		context: 'Tax documents',
		purpose: 'One tax deducted at source from a payment, linked to its source document.',
	},
	{
		model: TdsReceivableModel,
		source: 'packages/adapters-db-mongo/src/models/cash.model.ts',
		context: 'Tax documents',
		purpose: 'One tax deducted by a customer that is owed back to the business.',
	},
	{
		model: StockTransferModel,
		source: 'packages/adapters-db-mongo/src/models/transfer.model.ts',
		context: 'Stock',
		purpose: 'One transfer of stock between two locations.',
	},
	{
		model: AttendanceDayModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Payroll',
		purpose: 'The attendance of one employee for one day.',
	},
	{
		model: BankAccountModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Banking',
		purpose: 'One bank account, tied to a ledger.',
	},
	{
		model: BankImportModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Banking',
		purpose: 'One imported bank statement.',
	},
	{
		model: BankLayoutModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Banking',
		purpose: 'The statement layout of one bank, matched once.',
	},
	{
		model: BankLineModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Banking',
		purpose: 'One line of a bank statement, with its match status.',
	},
	{
		model: BankMatchRuleModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Banking',
		purpose: 'One rule used to match statement lines to entries.',
	},
	{
		model: BooksImportModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Accounts',
		purpose: 'One import of books from another accounts program.',
	},
	{
		model: CalendarDayModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Payroll',
		purpose: 'One calendar day with its working or holiday status for a location.',
	},
	{
		model: DocumentSignatureModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Documents',
		purpose: 'One saved signature placed on printed documents.',
	},
	{
		model: EmployeeModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Payroll',
		purpose: 'One employee.',
	},
	{
		model: ExpenseBillModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Accounts',
		purpose: 'One bill for an expense.',
	},
	{
		model: FeeInvoiceModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Banking',
		purpose: 'One monthly fee invoice from a payment method.',
	},
	{
		model: FixedAssetModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Accounts',
		purpose: 'One fixed asset, with its tag.',
	},
	{
		model: GstAnnualNoteModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Tax documents',
		purpose: 'One note kept for the annual GST return.',
	},
	{
		model: GstReturnDraftModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Tax documents',
		purpose: 'One GST return draft for a registration, return type and month.',
	},
	{
		model: Gstr2bImportModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Tax documents',
		purpose: 'One GSTR-2B import for a registration and month.',
	},
	{
		model: IncrementPlanModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Payroll',
		purpose: 'One salary increment plan saved by name.',
	},
	{
		model: IssuedDocumentModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Payroll',
		purpose: 'One document issued to an employee, with its issue time.',
	},
	{
		model: PayrollAdvanceModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Payroll',
		purpose: 'One advance paid to an employee.',
	},
	{
		model: PayrollAttendanceModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Payroll',
		purpose: 'The attendance of one employee for a payroll month.',
	},
	{
		model: PayrollRulesModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Payroll',
		purpose: 'One version of the payroll rules.',
	},
	{
		model: PayrollRunModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Payroll',
		purpose: 'One payroll run for a month.',
	},
	{
		model: PenaltyMonthModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Payroll',
		purpose: 'The attendance penalties of one employee for a month, with corrections.',
	},
	{
		model: RecurringEntryModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Accounts',
		purpose: 'One entry that repeats on a schedule.',
	},
	{
		model: ReportDefinitionModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Accounts',
		purpose: 'One saved report definition.',
	},
	{
		model: SalaryTemplateModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Payroll',
		purpose: 'One salary structure template.',
	},
	{
		model: SettlementModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Banking',
		purpose: 'One payout settlement from a payment provider, with its rows.',
	},
	{
		model: StatutoryFilingModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Payroll',
		purpose: 'One statutory return marked as filed.',
	},
	{
		model: YearCloseModel,
		source: 'packages/adapters-db-mongo/src/models/bank.model.ts',
		context: 'Accounts',
		purpose: 'One financial year close.',
	},
	{
		model: PaymentMethodModel,
		source: 'packages/adapters-db-mongo/src/models/payment-method.model.ts',
		context: 'Banking',
		purpose: 'One way of taking payment, with its system key.',
	},
	{
		model: LocationStockModel,
		source: 'packages/adapters-db-mongo/src/models/location-stock.model.ts',
		context: 'Stock',
		purpose: 'The quantity of one variant held at one location.',
	},
	{
		model: PaymentDisputeModel,
		source: 'packages/adapters-db-mongo/src/models/payment-dispute.model.ts',
		context: 'Orders',
		purpose: 'One dispute raised on a payment for an order.',
	},
	{
		model: PaypalRefundModel,
		source: 'packages/adapters-db-mongo/src/models/paypal-refund.model.ts',
		context: 'Orders',
		purpose: 'One PayPal refund for an order.',
	},
	{
		model: CustomerWalletModel,
		source: 'packages/adapters-db-mongo/src/models/wallet.model.ts',
		context: 'Customers',
		purpose: 'The wallet of one customer, with its balance.',
	},
	{
		model: WalletEntryModel,
		source: 'packages/adapters-db-mongo/src/models/wallet.model.ts',
		context: 'Customers',
		purpose: 'One credit or debit on the wallet of a customer.',
	},
	{
		model: InsightBoardModel,
		source: 'packages/adapters-db-mongo/src/models/insights.model.ts',
		context: 'Insights',
		purpose: 'One saved board of charts owned by a staff member.',
	},
	{
		model: InsightChartModel,
		source: 'packages/adapters-db-mongo/src/models/insights.model.ts',
		context: 'Insights',
		purpose: 'One saved chart owned by a staff member.',
	},
	{
		model: InsightNoteModel,
		source: 'packages/adapters-db-mongo/src/models/insights.model.ts',
		context: 'Insights',
		purpose: 'One note attached to a day in the insights charts.',
	},
	{
		model: InsightSettingModel,
		source: 'packages/adapters-db-mongo/src/models/insights.model.ts',
		context: 'Insights',
		purpose: 'The insights settings, kept as one document.',
	},
	{
		model: BillParcelsModel,
		source: 'packages/adapters-db-mongo/src/models/bill-parcels.model.ts',
		context: 'Accounts',
		purpose: 'The parcels listed on one expense bill for a month.',
	},
	{
		model: DeliveryListColumnsModel,
		source: 'packages/adapters-db-mongo/src/models/bill-parcels.model.ts',
		context: 'Accounts',
		purpose: 'The columns chosen for the delivery list.',
	},
];

function readArgument(name: string): string | undefined {
	const index = process.argv.indexOf(name);
	return index >= 0 ? process.argv[index + 1] : undefined;
}

function printableDefault(value: unknown): unknown {
	if (typeof value === 'function') {
		return '<generated>';
	}
	if (value instanceof Date) {
		return value.toISOString();
	}
	return value;
}

function enumValues(options: Record<string, unknown>): unknown[] {
	const values = options.enum;
	return Array.isArray(values) ? values.filter((value) => typeof value !== 'undefined') : [];
}

function arrayElementType(schemaType: SchemaType): string | undefined {
	const candidate = schemaType as SchemaType & { caster?: SchemaType };
	return candidate.caster?.instance;
}

function syntheticValue(path: string, type: string, values: unknown[], defaultValue: unknown): unknown {
	if (path === '_id') return '<document-id>';
	if (typeof defaultValue !== 'undefined' && defaultValue !== '<generated>') return defaultValue;
	if (values.length > 0) return values[0];
	switch (type) {
		case 'Array':
			return [];
		case 'Boolean':
			return false;
		case 'Date':
			return '2026-01-01T00:00:00.000Z';
		case 'Mixed':
			return '<shape pending>';
		case 'Number':
			return 0;
		default:
			return `<${path}>`;
	}
}

function compileModel(entry: (typeof modelSources)[number]) {
	const fields = Object.entries(entry.model.schema.paths)
		.filter(([path]) => path !== '__v')
		.map(([path, schemaType]) => {
			const options = schemaType.options as Record<string, unknown>;
			const values = enumValues(options);
			const defaultValue = printableDefault(options.default);
			const elementType = arrayElementType(schemaType);
			return {
				path,
				type: schemaType.instance,
				elementType,
				required: Boolean(options.required),
				select: options.select === false ? 'excluded-by-default' : 'included',
				default: defaultValue,
				enum: values,
				temporaryShape:
					schemaType.instance === 'Mixed' || (schemaType.instance === 'Array' && elementType === 'Mixed'),
				sensitive: options.select === false,
			};
		});

	const example = Object.fromEntries(
		fields
			.filter((field) => !field.sensitive)
			.map((field) => [field.path, syntheticValue(field.path, field.type, field.enum, field.default)]),
	);

	const indexes = entry.model.schema.indexes().map(([keys, options]) => ({
		keys,
		options,
	}));
	const leakedSensitivePaths = fields
		.filter((field) => field.sensitive && Object.hasOwn(example, field.path))
		.map((field) => field.path);
	if (leakedSensitivePaths.length > 0) {
		throw new Error(
			`${entry.model.modelName} synthetic preview contains sensitive fields: ${leakedSensitivePaths.join(', ')}`,
		);
	}

	return {
		model: entry.model.modelName,
		collection: entry.model.collection.collectionName,
		context: entry.context,
		purpose: entry.purpose,
		source: entry.source,
		status: 'current-model',
		fields,
		indexes,
		example,
		limitations: [
			...new Set(
				fields
					.filter((field) => field.temporaryShape)
					.map((field) => `${field.path} uses a temporary Mixed shape.`),
			),
		],
	};
}

async function generate(): Promise<void> {
	const outputDirectory = resolve(readArgument('--output') ?? resolve(packageRoot, 'catalogue-dist'));
	const assetDirectory = resolve(packageRoot, 'catalogue');
	const sharedTheme = resolve(repositoryRoot, 'apps/developer-portal/src/css/nextgen-theme.css');
	const models = modelSources.map(compileModel);
	const exportedModelNames = Object.entries(modelExports)
		.filter(
			([name, value]) =>
				name.endsWith('Model') && typeof value === 'function' && 'schema' in value && 'collection' in value,
		)
		.map(([, value]) => (value as CatalogueModel).modelName)
		.sort();
	const documentedModelNames = modelSources.map((entry) => entry.model.modelName).sort();
	if (JSON.stringify(exportedModelNames) !== JSON.stringify(documentedModelNames)) {
		throw new Error(
			`Catalogue model coverage drift: exported=${exportedModelNames.join(', ')} documented=${documentedModelNames.join(', ')}`,
		);
	}
	const payload = {
		schemaVersion: 1,
		generatedAt: new Date().toISOString().slice(0, 10),
		status: 'scaffolded-current-evidence',
		sourcePolicy: 'Mongoose source metadata only; no database connection or record access.',
		counts: {
			currentModels: models.length,
			fields: models.reduce((total, model) => total + model.fields.length, 0),
			indexes: models.reduce((total, model) => total + model.indexes.length, 0),
			temporaryShapes: models.reduce(
				(total, model) => total + model.fields.filter((field) => field.temporaryShape).length,
				0,
			),
		},
		models,
	};

	await mkdir(outputDirectory, { recursive: true });
	await Promise.all([
		cp(resolve(assetDirectory, 'index.html'), resolve(outputDirectory, 'index.html')),
		cp(resolve(assetDirectory, 'app.js'), resolve(outputDirectory, 'app.js')),
		cp(resolve(assetDirectory, 'styles.css'), resolve(outputDirectory, 'styles.css')),
		cp(sharedTheme, resolve(outputDirectory, 'nextgen-theme.css')),
		writeFile(resolve(outputDirectory, 'catalogue.json'), `${JSON.stringify(payload, null, 2)}\n`, 'utf8'),
	]);

	const generatedIndex = await readFile(resolve(outputDirectory, 'index.html'), 'utf8');
	if (!generatedIndex.includes('Schema Observatory')) {
		throw new Error('Generated catalogue shell is missing its Schema Observatory identity.');
	}
	process.stdout.write(
		`Generated current-model MongoDB catalogue: ${payload.counts.currentModels} models, ${payload.counts.fields} fields, ${payload.counts.indexes} indexes\n`,
	);
}

void generate();
