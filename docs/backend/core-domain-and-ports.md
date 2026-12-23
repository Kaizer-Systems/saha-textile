---
title: Core Domain, Pricing, and Ports
wide: true
description: Dependency direction, business logic, ports and swappability.
status: implemented
audience: [beginner, backend]
last_verified: '2026-12-23'
source_of_truth:
    - packages/core-domain/src
    - packages/core-domain/src/ports/index.ts
    - packages/contracts/src
    - apps/api/src/infra/tokens.ts
    - apps/api/src/infra/persistence.module.ts
    - packages/adapters-queue-bullmq/src/bullmq-media-queue.ts
    - AGENTS.md
---

# Core domain, pricing, and ports

`packages/core-domain` holds business rules and port interfaces. It knows nothing of NestJS, Fastify, Mongoose, MongoDB, Meilisearch, Spaces or any payment or shipping provider.

## Dependency direction

```mermaid
flowchart BT
    External["Provider SDKs and databases"] --> Adapters["Adapter packages"]
    Adapters --> Ports["Core port interfaces"]
    API["NestJS application/composition"] --> Ports
    API --> Domain["Core rules/use cases"]
    Frontends["Angular applications"] --> HTTP["HTTP contracts"]
    HTTP --> API

    Domain -. must not import .-> External
    Frontends -. must not import .-> Adapters
```

Imports point inward. Runtime calls flow outward only through a port that composition supplies.

## Domain modules

| Folder             | Contains                                                                                                                                                                                                                                             |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth/`            | Password, PIN and signup policy, rate-limit policy, effective permissions, client-address scope                                                                                                                                                      |
| `catalog/`         | Card price, badges, listing filters, facets, visibility, relations, legacy address resolution, measurements, stock alerts, weekly insights, name and address capitals                                                                                |
| `bundle/`          | Bundle checks, price methods and the free-with rules                                                                                                                                                                                                 |
| `media/`           | Ingest policy, derivative plan, asset processing, image resolution, garbage collection, review photos, YouTube feed, storage keys, size roles                                                                                                        |
| `pricing/`         | Money, discounts and PayPal gross-up                                                                                                                                                                                                                 |
| `blog/`            | Go Live gaps, address and excerpt rules, reading time, article HTML cleaning                                                                                                                                                                         |
| `legal/`           | Legal page rules                                                                                                                                                                                                                                     |
| `events/`          | Launch and sale event rules, start and end times, sale price resolution                                                                                                                                                                              |
| `communications/`  | Settings › Communications change rules and the send gate                                                                                                                                                                                             |
| `stores/`          | Store location rules for Contact Us                                                                                                                                                                                                                  |
| `mailbox/`         | Mailbox access rights, folder labels, reply subjects                                                                                                                                                                                                 |
| `page-builder/`    | Who may draft or go live on a page, block and layout checks, the Go Live decision                                                                                                                                                                    |
| `shipping/`        | The shipping rule engine: facts, conditions and charges                                                                                                                                                                                              |
| `fx/`              | Exchange-rate rules                                                                                                                                                                                                                                  |
| `orders/`          | The order status machine, zone pricing, coupons, numbering and which paper each kind of money is written on, shipments, stock-out notes, balances, the whole-rupee rule, refund steps, payment policies, shop payments, open orders, business buyers |
| `wallet/`          | Wallet entry rules                                                                                                                                                                                                                                   |
| `gift-cards/`      | Gift card rules: buying, giving, spending and expiry                                                                                                                                                                                                 |
| `commission/`      | Salesman commission: the rule engine, which rule wins, pay, take-back and statements                                                                                                                                                                 |
| `rule-builder/`    | The conditions, checks and walk shared by every rule builder that keeps its rules in the database                                                                                                                                                    |
| `consent/`         | Consent to offers by email and SMS, and the hours an offer SMS may go                                                                                                                                                                                |
| `disputes/`        | Payment dispute rules                                                                                                                                                                                                                                |
| `payments/`        | Deciding a payment result from the gateway's reply; payment method rules                                                                                                                                                                             |
| `settlements/`     | Gateway payout and COD remittance matching                                                                                                                                                                                                           |
| `purchasing/`      | Supplier bills, purchase orders and returns, stock rules, fiscal year, labels                                                                                                                                                                        |
| `locations/`       | Location rules and order routing                                                                                                                                                                                                                     |
| `company/`         | Company rules, GST identity, feature use                                                                                                                                                                                                             |
| `ledger/`          | The chart of accounts, journals and money postings, expense bills, books import, year close, TDS, capital accounts and profit share                                                                                                                  |
| `invoicing/`       | Tax invoices, credit notes and delivery bills                                                                                                                                                                                                        |
| `gst/`             | GST returns, schedules, annual and monthly figures, the filing calendar                                                                                                                                                                              |
| `cash/`, `bank/`   | Cash handling and moves; bank rules, links and reconciliation                                                                                                                                                                                        |
| `assets/`          | Fixed asset depreciation and recurring entries                                                                                                                                                                                                       |
| `gov-corrections/` | Corrections asked by a government office: their entries, payments and decision                                                                                                                                                                       |
| `templates/`       | Account templates and report rules                                                                                                                                                                                                                   |
| `reports/`         | The report engine, books reports, cash flow, audit templates                                                                                                                                                                                         |
| `documents/`       | Document formats, specs and signatures                                                                                                                                                                                                               |
| `edocs/`           | E-invoice and e-way bill rules and actions                                                                                                                                                                                                           |
| `payroll/`         | Pay rules, statutory deductions, leave and leave requests, attendance and its calendars, penalties, bonus, income tax, salary revisions and arrears, payslip edits                                                                                   |
| `insights/`        | Business Insights measures, periods, sales rows and analysis, the chart builder's facts and conditions, the customer map, and where an order counts on the order globe                                                                               |
| `dashboard/`       | Admin home periods and stock states                                                                                                                                                                                                                  |
| `setup/`           | First-run setup checks                                                                                                                                                                                                                               |
| `release/`         | Release step rules                                                                                                                                                                                                                                   |
| `ports/`           | Repository and provider interfaces                                                                                                                                                                                                                   |

## Pricing functions

| Function            | Responsibility                                         | Guardrails                                                    |
| ------------------- | ------------------------------------------------------ | ------------------------------------------------------------- |
| `roundMoney`        | Round to a set number of decimals, half away from zero | Rejects non-finite input; a negative rounds like its positive |
| `convertFromINR`    | Multiply INR by a stored rate                          | Rejects negative INR and non-positive rates                   |
| `discountAmountINR` | Compute a percentage or fixed discount                 | Caps percentage at 100 and fixed at the price                 |
| `applyDiscountINR`  | Subtract the resolved discount                         | Never below zero                                              |
| `paypalGrossUp`     | Preserve a net amount after fees                       | Percentage must be in `[0,1)`                                 |
| `cardPrice`         | Single price or range for a product card               | Catalogue amounts are tax-inclusive rupees                    |

These functions do not form a checkout engine. Tax, promotion stacking, shipping and exchange-rate staleness are outside them. Stored money has at most two decimals, rounded with `roundMoney`. An order total a buyer is asked for is in whole rupees, with the difference kept as its round off (`wholeRupees` in `orders/whole-rupees.ts`); checkout, Create order, the counter, the tax invoice and the credit note all call it.

## Port inventory

### Repositories

Each repository has a Mongo implementation in `packages/adapters-db-mongo`. A token for each is declared in `apps/api/src/infra/tokens.ts`.

| Area                | Ports                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Catalogue           | `ProductRepository`, `CategoryRepository`, `ProductVariantRepository`, `ProductBundleRepository`, `BundlePriceMethodRepository`, `ProductRelationRepository`, `ProductDraftRepository`, `CategoryPlacementRepository`, `CategoryFacetConfigRepository`, `AttributeDefinitionRepository`, `AddonTemplateRepository`, `SeoRedirectRepository`, `SeoRouteRepository`, `StockAlertRepository`, `FaqRepository`, `ProductQuestionRepository`, `ReviewRepository`                                                                                                               |
| Search              | `SearchAnalyticsRepository`, `SearchTermRepository` (the admin's search words), `SearchOutboxRepository` (changes waiting for the index)                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Inventory           | `InventoryRepository`, `InventoryCostLayerRepository` (FIFO cost layers)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Commerce            | `CartRepository`, `OrderRepository`, `CurrencyRepository`, `PromotionRepository`, `WishlistRepository`, `AdminOrderRepository`, `OrderPaymentRepository`, `PaymentRequestRepository`, `PaymentAttemptRepository`, `ShipmentRepository`, `BusinessRepository`, `PriceZoneRepository`, `CouponRepository`, `DocumentNumberingRepository`, `OrderSettingsRepository`, `WalletRepository`, `PaymentDisputeRepository`, `PaypalRefundRepository`, `ShippingRuleRepository`, `GiftCardRepository`, `GiftCardDesignRepository`, `StockOutNoteRepository`, `CommissionRepository` |
| Returns             | `OrderReturnRepository`, `CreditNoteRepository`, `DebitNoteRepository`, `RefundVoucherRepository`                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Accounts            | `CustomerRepository`, `AdminUserRepository` (public account records)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Authentication      | `CustomerAuthRepository`, `AdminUserAuthRepository`, `AuthSessionRepository`, `OtpChallengeRepository`, `OAuthStateRepository`, `PasswordResetTokenRepository`, `EmailVerificationTokenRepository`, `AdminInviteRepository`, `AuthRateLimitRepository`, `AuthIdentityRepository`, `PendingSignupRepository`, `PendingContactChangeRepository`                                                                                                                                                                                                                             |
| Authorization       | `RoleRepository`, `AdminUserRoleAssignmentRepository`, `AdminUserExtraPermissionRepository`                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Governance          | `AuditLogRepository`, `ConsentRepository`, `NotificationSettingsRepository`, `NotificationTemplateRepository`, `MessageOutboxRepository`, `CommunicationSwitchRepository`, `MarketingConsentRepository`, `TermsAcceptanceRepository`, `HeldOfferSmsRepository`                                                                                                                                                                                                                                                                                                            |
| Media               | `MediaAssetRepository`, `MediaCutRepository`, `MediaRoleRepository`, `MediaProfileRepository`, `MediaFolderRepository`, `MediaFavouriteRepository`, `ShareLinkRepository`, `StorageLedgerRepository`, `MediaBrowseRepository`, `MediaZipRepository`, `EmailPictureRepository`, `WordSpotsRepository`, `ContentBlockRepository`, `SiteSettingsRepository`                                                                                                                                                                                                                  |
| Content             | `BlogPostRepository`, `BlogTermRepository`, `LegalPageRepository`, `PageLayoutRepository`, `SavedBlockRepository`, `PreviewTokenRepository`, `ShopEventRepository`, `StoreLocationRepository`, `LanguageRepository`, `LanguageCoverageRepository`                                                                                                                                                                                                                                                                                                                         |
| Mailboxes           | `MailboxRepository`, `MailboxAccessRepository`, `MailboxTokenStore`, `ContactMessageRepository`, `SavedReplyRepository`, `MailboxOutboxRepository`                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Purchasing          | `SupplierRepository`, `SupplierItemCodeRepository`, `PurchaseOrderRepository`, `PurchaseEntryRepository`, `SupplierPaymentRepository`, `PurchaseReturnRepository`, `StockHoldRepository`, `AdjustmentRequestRepository`, `StockCountRepository`, `OpeningStockRepository`, `NumberAllocatorPort`                                                                                                                                                                                                                                                                          |
| Company and ledger  | `CompanyRepository`, `LocationRepository`, `GeneralLedgerRepository`, `PeriodLockRepository`, `DocumentLockRepository`, `GstReturnRepository`, `MoneyLandingRepository`, `BooksImportRepository`, `YearCloseRepository`, `ExpenseBillRepository`, `TaxInvoiceRepository`, `GovCorrectionRepository`, `DocumentIssuerRepository`                                                                                                                                                                                                                                           |
| Banks and cash      | `BankRepository`, `BankStatementRepository`, `SettlementRepository`, `CashRepository`, `CashMoveRepository`, `TransferRepository`, `PaymentMethodRepository`                                                                                                                                                                                                                                                                                                                                                                                                              |
| GST, TDS, reports   | `GstReturnDraftRepository`, `Gstr2bRepository`, `GstAnnualNoteRepository`, `TdsRepository`, `ReportDefinitionRepository`, `AccountsTemplateRepository`, `TemplateInstallRepository`, `AccountsListsReader`                                                                                                                                                                                                                                                                                                                                                                |
| Bills and assets    | `SelfInvoiceRepository`, `PaymentVoucherRepository`, `BillParcelsRepository`, `FixedAssetRepository`, `RecurringEntryRepository`                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Payroll             | `EmployeeRepository`, `AttendanceRepository`, `AttendanceDayRepository`, `PenaltyMonthRepository`, `CalendarDayRepository`, `PayrollRunRepository`, `PayrollRulesRepository`, `IncrementPlanRepository`, `SalaryTemplateRepository`, `StatutoryFilingRepository`, `PayrollAdvanceRepository`                                                                                                                                                                                                                                                                              |
| Documents           | `DocumentFormatRepository`, `DocumentSignatureRepository`, `IssuedDocumentRepository`, `EDocRepository`, `EDocKeyStore`                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Dashboard, Insights | `DashboardRepository`, `InsightsRepository`, `InsightsGlobeReader` (the order globe's places and orders), `PostalPlaceRepository` (postal codes and cities with their State and position)                                                                                                                                                                                                                                                                                                                                                                                 |

`SandboxStore` is the API sandbox's own storage: what the sandbox would have sent, and taking and putting back its saved copy of the demo data. Its Mongo implementation, `MongoSandboxStore`, refuses any database whose name does not end in `_sandbox`. Its token, `SANDBOX_STORE`, is declared in `apps/api/src/sandbox/sandbox.service.ts` and bound only when the sandbox runs.

### Capability ports

| Port                                                   | Capability                                                                 | Adapter                                                                                    |
| ------------------------------------------------------ | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `AuthPort`                                             | Password hashing and JWT operations                                        | `Argon2JwtAuth`                                                                            |
| `OAuthVerifierPort`                                    | Provider token verification                                                | Google and Facebook verifiers                                                              |
| `TransactionManagerPort`                               | Opaque atomic unit of work                                                 | `MongoTransactionManager`                                                                  |
| `SearchPort`                                           | Index, remove and search products                                          | `MeilisearchSearch`                                                                        |
| `ListingPort`                                          | Read product listings from the index                                       | `MeilisearchListing`                                                                       |
| `NotificationPort`                                     | Deliver or suppress a message                                              | `Msg91NotificationAdapter`, `ConsoleNotificationAdapter`, `UnavailableNotificationAdapter` |
| `NotificationSendCheck`                                | Whether a kind of message may go now, reading only                         | The same four adapters `buildNotificationPort` chooses from, sandbox outbox included       |
| `StoragePort`                                          | Object storage and signed URLs                                             | `SpacesStorageAdapter`, `UnconfiguredStorageAdapter`                                       |
| `ImageCodecPort`                                       | Decode and encode images                                                   | `SharpImageCodec`                                                                          |
| `ImageAnalysisPort`                                    | Measure a photo                                                            | `adapters-image-sharp`                                                                     |
| `ZipArchivePort`                                       | Write `.zip` downloads                                                     | `YazlZipArchive`                                                                           |
| `MediaJobQueuePort`                                    | Queue background media work                                                | `BullMqMediaJobQueue`                                                                      |
| `DocumentRendererPort`                                 | Draw a document as a PDF                                                   | `BullMqDocumentRenderer` in the API, `ChromiumDocumentRenderer` in the worker              |
| `QueueStatsPort`                                       | Count queued, active, delayed, failed and completed jobs                   | `BullMqQueueStats`                                                                         |
| `GiftCardSendQueuePort`, `GiftCardArtPort`             | Send a gift card at its chosen moment; draw its picture                    | `BullMqGiftCardSendQueue`, `SharpGiftCardArt`                                              |
| `JobLeasePort`, `JobRunRepository`, `ChangeSignalPort` | Leases, run records and change records for any number of copies            | Mongo repositories bound in `ClusterModule`                                                |
| `MediaJobPresencePort`, `MediaWaitingWorkPort`         | Whether a media job is still in the queue; records whose work waits        | The media queue and a Mongo repository, used by the worker's safety net                    |
| `StockEventsPort`                                      | Stock movements by the day they happened                                   | Mongo                                                                                      |
| `CriticalCssStorePort`                                 | The shop's critical CSS shared by every shop copy                          | `MongoCriticalCssStore`                                                                    |
| `OpsCertificateStore`, `ServerWatchPort`               | The environment's public certificate, sealed; the servers' health watchers | Mongo                                                                                      |
| `CdnPurgePort`                                         | Purge CDN URLs                                                             | `CloudflareCdnPurge`, `LogOnlyCdnPurgeAdapter`                                             |
| `YouTubePort`                                          | Read channel uploads, check a video                                        | `YouTubeDataApi`, `UnavailableYouTubeAdapter`                                              |
| `PaymentGatewayPort`                                   | Start, verify, enquire and refund a payment                                | `CcavenuePaymentGateway`, `PayPalPaymentGateway` (`adapters-payments`)                     |
| `MailboxPort`                                          | Read, send and label mail in a mailbox                                     | `GmailMailbox` (`adapters-mail-gmail`)                                                     |
| `FxRatePort`                                           | Fetch INR exchange rates                                                   | `ExchangeRateApiFxAdapter` (`adapters-fx`)                                                 |
| `GeoDataPort`                                          | Countries and PIN-code lookups                                             | `adapters-geo`                                                                             |
| `EInvoicePort`, `EWayBillPort`                         | Generate and cancel e-invoices and e-way bills                             | `adapters-gst-edocs` through `EDocGatewayFactory`                                          |
| `LocationUsePort`, `FeatureUsePort`                    | Ask whether a location or an optional feature is in use                    | Implemented inside the API                                                                 |
| `ShippingPort`                                         | Obtain shipping quotes                                                     | None                                                                                       |
| `VideoTranscodePort`                                   | Queue HLS transcoding                                                      | None                                                                                       |

`DuplicateIdentifierError` carries an email or phone unique-index race across the persistence boundary without exposing a Mongo error.

## What belongs in a port

A port names a capability the application needs:

```ts
interface ShippingPort {
	getQuotes(request: ShippingQuoteRequest): Promise<ShippingQuote[]>;
}
```

It must not expose provider tokens, SDK clients, response classes, error payloads or configuration names. An adapter translates those.

## Port design checklist

- Is the interface in domain language?
- Are inputs and outputs stable across plausible providers?
- Does it avoid framework and SDK types?
- Does it express idempotency and correlation where the use case needs them?
- Can errors be translated into retryable categories?
- Can tests supply a deterministic in-memory implementation?
- Does it avoid becoming a general-purpose repository?
- Does transaction context cross only where atomic work requires it?

## Repository versus provider port

- A **repository port** loads and stores facts controlled by this platform.
- A **provider port** calls an external capability such as payment, shipping, messaging, search or storage.

Do not hide a provider call inside a Mongo repository. Do not make provider payloads part of a domain entity.

## Swappability test

To replace MongoDB with PostgreSQL:

1. Create a PostgreSQL adapter implementing the same ports.
2. Map SQL rows to domain values.
3. Change the composition bindings.
4. Run the same port contract tests.

If controllers, Angular clients, checkout rules or core pricing must change, the boundary has leaked.

## Contracts boundary

`packages/contracts` is the single source of shared shapes. Core may use those shapes with `import type` only. The compiled core must contain no contracts or zod import. Value imports from contracts, and all framework, adapter, database and provider imports, are forbidden.

ESLint enforces this rule. A runtime-purity test also compiles the package and rejects emitted imports outside Node built-ins and the package's own modules.

## Media pipeline

`packages/core-domain/src/media` owns image rules. `MediaService` in the API and the worker call them.

1. **Presign.** The API checks the declared type, size and dimensions, creates a `mediaAssets` record and returns a presigned PUT for a private original.
2. **Upload.** The browser sends the file directly to Spaces.
3. **Finalize.** The API queues a `process` job.
4. **Process.** The worker claims the asset, decodes the file, checks the decoded image again, computes a placeholder, renders each size and writes it under a content-hashed key with a one-year immutable cache header.
5. **Status.** The uploader polls until the state is `ready` or `failed`.

Public images are served by the CDN. A private image, such as a review photo awaiting moderation, is reachable only through a short-lived signed URL and is never cached.

Decoding is the real check: a renamed file fails here, and its object is deleted. Each render honours EXIF orientation, drops metadata, converts to sRGB, flattens transparency onto white and sharpens lightly after resizing. Review photos drop their original after processing.

### Ingest rules

| Rule                    | Value                                                                                                                                                                              |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Accepted types          | The types the worker reads (`PHOTO_FORMATS`): JPEG, PNG, WebP, GIF, AVIF, TIFF, SVG, BMP, ICO, JPEG XL, JPEG 2000 and PSD. A customer's review photo: JPEG, PNG, WebP, GIF or AVIF |
| Maximum file size       | 100 MB (a customer's review photo: 25 MB)                                                                                                                                          |
| Maximum image size      | 8192 px long edge, 50 megapixels                                                                                                                                                   |
| Minimum short edge      | 1600 px for product and category images                                                                                                                                            |
| Target shape            | 3:4 product and category, 2:1 blog, 4:3 store, 1:1 avatar and icon                                                                                                                 |
| Review photos           | Five per review. A long edge below 500 px warns                                                                                                                                    |
| Upload URL lifetime     | 15 minutes                                                                                                                                                                         |
| Signed preview lifetime | 10 minutes                                                                                                                                                                         |

An image more than 5% off its target shape receives a warning and is letterboxed on white. `GET /media/upload-rules` publishes these limits to clients.

### Size roles

`SEEDED_MEDIA_ROLES` defines the sizes: `thumb`, `card`, `gallery`, `zoom`, image swatches, `share`, `story`, `feed_square`, `email_thumb`, `review_thumb`, `review_full`, `brand_logo`, `brand_icon`, `site_share`, `banner`, `blog`, `store_photo`, `category_icon` and `avatar`. Operators can edit widths and quality from the admin application. Purposes, shape, fit and format are fixed in code.

Each role fits the image one of five ways: `inside` keeps the source shape, `cover` crops to fill the box, `pad` letterboxes on white, `blur` sets the image over a blurred enlargement of itself, and `story` places it above an empty band for a phone to write into. Two fixed fields adjust a fit: `inset` keeps a white margin inside a padded picture (`site_share` keeps 12%), and `brandStrip` draws the Brand Kit logo in a strip along the foot (`share`). See [Sharing and Brand](../storefront/sharing-and-brand.md).

The worker never upscales: a width the source cannot fill is skipped and reported. Banners skip widths beyond twice their slot's widest display. `share`, `story`, `feed_square` and `email_thumb` apply only to an image that serves as a product's main image (`servesAsPrimary`). Saving a product marks its first photo and queues a reprocess; the demo catalogue seed marks its photos the same way.

Editing a role's widths or quality increases its version. Files are written once: the new settings apply to files made afterwards. The 15-minute `reprocess-stale` job only regenerates files made before photo versions existed (those without a `versionId`); after the release migration there are none.

### Image profiles and versions

An image profile (`mediaProfiles`, `MediaProfileRepository`) says what the worker makes for one kind of use: a shape, or the photo's own shape; the size families it makes (role keys from `mediaRoles`); the fills it offers when a photo's shape differs; the smallest photo it wants (warn or refuse); the largest upload; and the accepted types. `SEEDED_MEDIA_PROFILES` in `media/profiles.ts` lists the thirteen a database starts with:

| Profile             | Shape    | Size families                        | Fills offered                       | Built in |
| ------------------- | -------- | ------------------------------------ | ----------------------------------- | -------- |
| Product 3:4         | 3:4      | thumb, card, gallery, zoom, swatches | White padding, blurred fill, crop   | Yes      |
| Category 3:4        | 3:4      | thumb, card                          | White padding, blurred fill, crop   | Yes      |
| Hero 21:9           | 21:9     | banner                               | Crop, blurred fill, colour bars     | No       |
| Hero 16:9           | 16:9     | banner                               | Crop, blurred fill, colour bars     | No       |
| Phone banner 4:5    | 4:5      | banner                               | Crop, blurred fill                  | No       |
| Banner (keep shape) | Its own  | banner                               | —                                   | Yes      |
| Blog cover 2:1      | 2:1      | blog                                 | Crop, blurred fill                  | Yes      |
| Store photo 4:3     | 4:3      | store_photo                          | Crop, blurred fill, white padding   | Yes      |
| Square 1:1          | 1:1      | avatar, category_icon                | White padding, colour bars, crop    | No       |
| Browser icon 1:1    | 1:1      | brand_icon                           | White background, brand colour      | Yes      |
| Logo (keep shape)   | Its own  | brand_logo                           | —                                   | Yes      |
| Link preview 1.91:1 | 1200:630 | share                                | Blurred fill, made for a main photo | Yes      |
| Swatch cut 1:1      | 1:1      | square swatches                      | Crop                                | Yes      |

Stretching is never offered. A built-in profile can be edited and switched off but not deleted; each API start puts back a built-in profile that has gone missing (`reconcileBuiltInProfiles`) and never re-adds one an admin deleted. `GET /admin/media/profiles` lists them with how many photos hold a version of each.

A photo's **versions** (`MediaAsset.versions`) are its branches: one per profile and fill, with the id `profile.fill` (for example `hero_21x9.crop`), so a photo holds each version once. Each derivative carries the `versionId` it belongs to. Pictures made once per photo (`share`, `story`, `feed_square`, `email_thumb`, `site_share`) and review photos carry none. One version may hold the same role and width as another; within a version the pair is unique. A version records the profile's `version` it was made under; versions are written once, and later profile edits apply to versions made afterwards.

**Making versions.** A Media page photo upload (`POST /admin/media/library/files/presign`, a type in `PHOTO_FORMATS`) sends its size as the browser decoded it and the versions to make, a profile and a fill each. `checkVersionRequest` refuses, before a byte moves, a profile that does not exist, is switched off or is made by itself (the link preview), a fill the photo cannot have (`fillsForPhoto`: “As is” alone when the photo already has the shape, otherwise the profile's fills), a photo below a refusing minimum, over the profile's upload limit, or of a type it does not accept; a warning-only minimum adds `below_recommended_size`. `checkCaps` holds every photo to a type the worker reads, 100 MB (so a full-size JPEG at quality 100 uploads as it is), 8192 px on the long edge and 50 megapixels. The storage check counts the original plus `estimateVersionBytes`: each version at 0.75 bytes for each pixel of the photo, counted up to 2000 × 2667 px (the product zoom), whatever the original's file size, since an original at quality 100 says little about the versions' size. The versions are stored as `making`; finishing the upload queues a `process` job.

The worker re-checks every version against the decoded photo and makes it with `planVersion`: each of the profile's size families at each width, fitted by the fill — White padding and Brand colour pad onto white or the Brand Kit colour, Colour bars pad onto the photo's dominant colour, Blurred fill sets the photo over a blurred enlargement, Crop fills the box, As is keeps the photo whole. A family with its own box (the square swatches inside Product 3:4) keeps its own crop. Nothing is enlarged; banner widths beyond twice the slot are skipped. Files go under the version's folder, `media/{asset}/{profile-fill}/{slug}-{role}-{width}w-{hash}.webp` (`versionStorageKey`). Versions already made are never touched; pictures made once per photo are added only where missing. A version that cannot be made fails alone (`error`: a refusal code, `too_small` or `render_failed`) and its half-made files are deleted. `settleVersions` writes the run field by field, so a version asked for meanwhile stays `making`, and a new `reprocess` job (reason `versions`) picks it up. Every file is upright and carries no location or camera details.

**Adding versions.** `planAddVersions` checks each version asked for against the photo's original size, type and bytes with the same `checkVersionRequest`; one already made or being made is skipped (`already_made`), one that failed goes back to `making` (Retry), and for many photos at once a fill becomes “As is” where the photo already has the profile's shape. `MediaAssetRepository.addVersions` writes them in one guarded update: new ones must still be missing and retried ones still failed, else nothing is written and the caller plans again, so two admins asking at once never make a version twice. `removeVersion` takes a version and its files off a photo unless it is being made; the API refuses the photo's last version and one the website shows while the photo is used.

**Replace.** `checkReplace` refuses a Replace while another runs or versions are being made, and names every version the new photo couldn't make with the same profile and fill. The new original goes to its own key (`replacementOriginalKey`); `startReplace`, `moveReplace` (uploading → queued → making, or failed, each only from the phase before) and `finishReplace` are guarded writes, so a Replace runs once and swaps in one write. `replaceMediaAsset` renders through the same `renderPhoto` as Reprocess, counts the sizes for the progress popup, and stops the whole Replace if any version fails (the new files go, the old photo stays). `keptAfterReplace` lists the old files the new set doesn't use, kept 7 days (`KEEP_REPLACED_DAYS`); `keptAfterSwap` writes the whole kept list at each swap, taking out of earlier entries any file the new set uses again (byte-identical files keep their address, as when a focal point is moved and then reset to centre); `sweepKeptFiles` deletes them once due and never deletes a file the photo shows; `storedKeys` includes them, so deleting a photo for good removes them too.

**Focal point.** `MediaAsset.focal` holds the point (fractions of the upright photo). `planVersion` puts it on Crop files (`ImageRenderSpec.focal`), and the sharp adapter's `focalWindow` extracts the largest window of the box's shape centred on it, clamped to the photo, before resizing. A change runs as a Replace with `reason: 'focal'`: the key is the current original (never deleted, even on failure), only Crop versions are re-rendered, other files are kept as they are, and the old crop files are kept 7 days (`reason: 'focal'`).

**New web file name.** A new `slug` on a photo with versions runs as a Replace with `reason: 'rename'` and the new name on `MediaReplacement.slug`: the key is the current original (never deleted), every version and per-photo picture is rendered again with the new name in its key, `finishReplace` sets `slug` with the new files, and the old files are kept 7 days (`reason: 'rename'`). The API refuses it (`rename_waits`) while versions are being made or a Replace runs, before saving anything.

**Bring older versions up to date.** `olderVersions(asset, profile)` lists a photo's ready versions of that profile whose `profileVersion` is below the profile's and that `checkVersionRequest` still allows. A run is a Replace per photo with `reason: 'refresh'` and `profileKey`: the original stays, only those versions are rendered again (their `profileVersion` moves up), per-photo pictures and other versions are kept, and the old files are kept 7 days (`reason: 'refresh'`); with nothing left to remake the run just ends. The port's `listWithOlderVersions` (paged by id) and `refreshCounts` (older, running, failed) serve the API's preview, start and the tray.

**Email pictures.** The picture order emails show (role `email_thumb`, JPEG 150 and 300 px) is written under its own prefix, `email/{assetId}/{slug}-{width}w-{hash8}.jpg` (`derivativeStorageKey`), and is kept for good so emails already sent keep their pictures. `isEmailPictureKey` knows them by that prefix or, for older ones, by the role in their name; `storedKeys`, `publicKeys`, `keptAfterReplace`, `sweepKeptFiles` and the reprocess clean-up leave them out, so Replace, a focal point, a new name, bringing versions up to date, deleting the photo for good and the clean-up jobs never remove them. Only Clean up › Email pictures deletes them, by hand.

**A place stores its version.** `derivativesFor(asset, versionId)` draws a stored version's files plus the pictures made once per photo for roles it has none of, and falls back to `shownDerivatives` when that version is gone or not ready. `resolveImage` takes the optional `versionId`; products keep theirs in `media.versions` (per asset id).

**What the website draws.** For a page that stores only the photo, `shownDerivatives` gives, for each role, the files of the first ready version (in the order versions were asked for) that has that role, and pictures made once per photo only for roles no version has. `resolveImage`, the website picture for sharing (`websitePicture`) and the Brand Kit strip logo all use it, so adding a version never changes a live page and two versions are never mixed in one `srcset`. `shownVersionIds` names those versions: the ones that count as in use.

The release migration `0001-media-profiles-and-versions` adds the starting profiles and names the version every stored photo already is (`assignExistingVersions`): a product photo letterboxed on white becomes `product_3x4.white`, one already 3:4 becomes `product_3x4.as_is`, every banner becomes `banner_keep_shape.as_is`, a Brand Kit picture becomes `logo_keep_shape.as_is` plus `browser_icon_1x1.white`. No file moves or changes, and the date modified stays. A photo uploaded through the older purpose-based screens (no versions asked for) is still made by `planDerivatives` and named the same way afterwards.

### Deletion

A library delete is refused while anything uses the image. Otherwise the asset is soft-deleted. The daily garbage collection soft-deletes unreferenced assets older than 48 hours, restores any that gained an owner, and removes files 30 days after soft deletion. It runs as a dry run until `MEDIA_GC_LIVE` is true, and each run writes an audit record.

## Search boundary

`SearchPort` is bound to `MeilisearchSearch` in `apps/api/src/search/meilisearch-search.ts`. The index holds ids and words, and prices are read back from MongoDB. If the index is down, `GET /catalog/search` answers 503 and never falls back to a MongoDB text query. Product saves reach the index through the `searchOutbox` change queue, written in the same transaction, so a save never waits for search and no change is lost while search is down. The index is versioned (`products_v<SEARCH_INDEX_VERSION>`), built before a release switches, and checked nightly. See [Search index](./search-index.md).

Search counts go through `SearchAnalyticsRepository`, bound to `MongoSearchAnalyticsRepository`. It stores totals only: searches per normalised words and language in `searchQueryAggregates`, and search-result clicks per product per day in `analyticsDailyAggregates`. The ranking for Trending (`rankTrending`) and the word normaliser (`normalizeSearchQuery`) live in core-domain. Search words go through `SearchTermRepository`; `searchVocabulary` turns the live ones and the Storefront settings "show first" categories into index synonyms and per-product words. See [Storefront search](../storefront/search.md).

## Domain test strategy

Pure domain tests need no Nest application, network, MongoDB, wall clock or provider credentials. Inject clocks, identifiers and policies when determinism matters. Test rules, boundary values, rounding, lifecycle transitions, idempotency decisions and failure categories directly.
