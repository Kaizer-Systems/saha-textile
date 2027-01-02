---
title: Core domain, pricing, and ports
wide: true
description: Dependency direction, business logic, ports and swappability.
status: implemented
audience: [beginner, backend]
last_verified: '2027-01-02'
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
| `catalog/`         | Card price, badges, listing filters, facets, visibility, relations, legacy address resolution, measurements, stock alerts, weekly insights, product tag names, name and address capitals                                                             |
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
| `consent/`         | Consent to offers by email and SMS, the hours an offer SMS may go, and planning a change of them                                                                                                                                                     |
| `countries/`       | The countries we don't offer: the one country and phone-code list, what the API refuses, and the SMS that does not go                                                                                                                                |
| `notifications/`   | When a message limit’s count starts again                                                                                                                                                                                                            |
| `disputes/`        | Payment dispute rules                                                                                                                                                                                                                                |
| `payments/`        | Deciding a payment result from the gateway's reply; payment method rules                                                                                                                                                                             |
| `settlements/`     | Gateway payout and COD remittance matching                                                                                                                                                                                                           |
| `purchasing/`      | Supplier bills, purchase orders and returns, stock rules, fiscal year, labels                                                                                                                                                                        |
| `locations/`       | Location rules and order routing                                                                                                                                                                                                                     |
| `company/`         | Company rules, GST identity, feature use                                                                                                                                                                                                             |
| `ledger/`          | The chart of accounts, journals and money postings, expense bills, books import, year close, TDS, capital accounts and profit share                                                                                                                  |
| `file-imports/`    | Files of any length that are brought in: reading a text file row by row, its heading, the sums, the states of an import, the run that stops and goes on, the check and the undo ([Files of any size](./file-imports.md))                             |
| `invoicing/`       | Tax invoices, credit notes and delivery bills                                                                                                                                                                                                        |
| `gst/`             | GST returns, schedules, annual and monthly figures, the filing calendar                                                                                                                                                                              |
| `cash/`, `bank/`   | Cash handling and moves; bank rules, links and reconciliation                                                                                                                                                                                        |
| `days/`            | Days and times: the day in India at a moment, and exact arithmetic on it; imports nothing, so the browser apps take it too                                                                                                                           |
| `date-rules/`      | Which days each date field may hold, and which entries count as keyed late                                                                                                                                                                           |
| `details/`         | Names, addresses and registrations by the day they hold from: which one a paper of a day prints, former names, and where the shop’s own details come from                                                                                            |
| `balances/`        | Comparing kept balances with the entries they are made of                                                                                                                                                                                            |
| `assets/`          | Fixed asset depreciation, disposals and corrections, their ledgers, and recurring entries                                                                                                                                                            |
| `gov-corrections/` | Corrections asked by a government office: their entries, payments and decision                                                                                                                                                                       |
| `templates/`       | Account templates and report rules; the starting offer SMS hours by country and the public holidays                                                                                                                                                  |
| `reports/`         | The report engine, books reports, cash flow, audit templates                                                                                                                                                                                         |
| `documents/`       | Document formats, specs and signatures                                                                                                                                                                                                               |
| `edocs/`           | E-invoice and e-way bill rules and actions                                                                                                                                                                                                           |
| `sign-ins/`        | Keeping an adapter's sign-in to its provider in a copy's memory: never a failed one, one sign-in for calls at the same moment                                                                                                                        |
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

Each repository has a Mongo implementation in `packages/adapters-db-mongo`. Each one the API injects has a token in `apps/api/src/infra/tokens.ts`; extra permissions and staff ID reservations have theirs in `apps/api/src/access/access.tokens.ts`.

| Area                | Ports                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Catalogue           | `ProductRepository`, `CategoryRepository`, `ProductVariantRepository`, `ProductBundleRepository`, `BundlePriceMethodRepository`, `ProductRelationRepository`, `ProductInsightSetRepository`, `ProductTagRepository`, `ProductDraftRepository`, `CategoryPlacementRepository`, `CategoryFacetConfigRepository`, `AttributeDefinitionRepository`, `AttributeChangeRepository`, `AddonTemplateRepository`, `SeoRedirectRepository`, `SeoRouteRepository`, `StockAlertRepository`, `FaqRepository`, `ProductQuestionRepository`, `ReviewRepository`                                                                           |
| Search              | `SearchAnalyticsRepository`, `SearchTermRepository` (the admin's search words), `SearchOutboxRepository` (changes waiting for the index), `StockMovedQueue` (products whose stock moved, for the sets that hold them)                                                                                                                                                                                                                                                                                                                                                                                                     |
| Inventory           | `InventoryRepository`, `InventoryCostLayerRepository` (FIFO cost layers), `StockReadRepository`, `InventorySettingsRepository`, `WebsiteStockQueue` (recounts a location's save asked for)                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Commerce            | `CartRepository`, `OrderRepository`, `CurrencyRepository`, `PromotionRepository`, `WishlistRepository`, `AdminOrderRepository`, `OrderPaymentRepository`, `PaymentRequestRepository`, `PaymentAttemptRepository`, `ShipmentRepository`, `BusinessRepository`, `LedgerRepository` (a business's two accounts), `PriceZoneRepository`, `CouponRepository`, `DocumentNumberingRepository`, `OrderSettingsRepository`, `WalletRepository`, `PaymentDisputeRepository`, `PaypalRefundRepository`, `ShippingRuleRepository`, `GiftCardRepository`, `GiftCardDesignRepository`, `StockOutNoteRepository`, `CommissionRepository` |
| Returns             | `OrderReturnRepository`, `CreditNoteRepository`, `DebitNoteRepository`, `RefundVoucherRepository`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Accounts            | `CustomerRepository`, `AdminUserRepository` (public account records), `BellReadRepository` (what a person read in the admin's bell)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Authentication      | `CustomerAuthRepository`, `AdminUserAuthRepository`, `AuthSessionRepository`, `OtpChallengeRepository`, `OAuthStateRepository`, `PasswordResetTokenRepository`, `EmailVerificationTokenRepository`, `AdminInviteRepository`, `AuthRateLimitRepository`, `AuthIdentityRepository`, `PendingSignupRepository`, `PendingContactChangeRepository`, `PendingAccountMessageRepository`, `WaitingMessageRepository`                                                                                                                                                                                                              |
| Authorization       | `RoleRepository`, `AdminUserRoleAssignmentRepository`, `AdminUserExtraPermissionRepository`, `StaffIdReservationRepository`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Governance          | `AuditLogRepository`, `OnceKeyRepository` (the one-time keys of saves that add something), `DateRulesRepository`, `KeyedLateRepository`, `OldDayRepository` (entries on a refused day, signed off), `ConsentRepository`, `NotificationSettingsRepository`, `NotificationTemplateRepository`, `MessageOutboxRepository`, `CommunicationSwitchRepository`, `MarketingConsentRepository`, `TermsAcceptanceRepository`, `HeldOfferSmsRepository`, `PromotionalSmsHoursRepository`, `CountryTimeZonesRepository`, `CountryHolidaysRepository`, `PromotionalSmsCountRepository`                                                 |
| Files brought in    | `FileImportRepository` (each import and how far it has come), `FileImportRowRepository` (its rows while they wait)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Media               | `MediaAssetRepository`, `MediaCutRepository`, `MediaRoleRepository`, `MediaProfileRepository`, `MediaFolderRepository`, `MediaFavouriteRepository`, `ShareLinkRepository`, `StorageLedgerRepository`, `MediaBrowseRepository`, `MediaZipRepository`, `EmailPictureRepository`, `WordSpotsRepository`, `ContentBlockRepository`, `SiteSettingsRepository`                                                                                                                                                                                                                                                                  |
| Content             | `BlogPostRepository`, `BlogTermRepository`, `LegalPageRepository`, `PageLayoutRepository`, `SavedBlockRepository`, `PreviewTokenRepository`, `ShopEventRepository`, `StoreLocationRepository`, `LanguageRepository`, `LanguageCoverageRepository`                                                                                                                                                                                                                                                                                                                                                                         |
| Mailboxes           | `MailboxRepository`, `MailboxAccessRepository`, `MailboxTokenStore`, `ContactMessageRepository`, `SavedReplyRepository`, `MailboxOutboxRepository`                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Purchasing          | `SupplierRepository`, `SupplierItemCodeRepository`, `PurchaseOrderRepository`, `PurchaseEntryRepository`, `SupplierPaymentRepository`, `PurchaseReturnRepository`, `StockHoldRepository`, `AdjustmentRequestRepository`, `StockCountRepository`, `OpeningStockRepository`, `NumberAllocatorPort`, `ShopDetailsRepository`, `SupplierBillRegisterPort` (each supplier paper once; declared in `purchasing/bill-register.ts`)                                                                                                                                                                                               |
| Company and ledger  | `CompanyRepository`, `LocationRepository`, `GeneralLedgerRepository`, `PeriodLockRepository`, `DocumentLockRepository`, `GstReturnRepository`, `MoneyLandingRepository`, `BooksImportRepository`, `YearCloseRepository`, `ExpenseBillRepository`, `TaxInvoiceRepository`, `GovCorrectionRepository`, `DocumentIssuerRepository`, `DetailPapersPort` (the papers that carry a changed detail), `PartyOpeningRepository` (opening bills and advances)                                                                                                                                                                       |
| Banks and cash      | `BankRepository`, `BankStatementRepository`, `SettlementRepository`, `CashRepository`, `CashMoveRepository`, `TransferRepository`, `PaymentMethodRepository`                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| GST, TDS, reports   | `GstReturnDraftRepository`, `Gstr2bRepository`, `GstAnnualNoteRepository`, `TdsRepository`, `ReportDefinitionRepository`, `AccountsTemplateRepository`, `TemplateInstallRepository`, `LawUpdatesRepository`, `AccountsListsReader`                                                                                                                                                                                                                                                                                                                                                                                        |
| Bills and assets    | `SelfInvoiceRepository`, `PaymentVoucherRepository`, `BillParcelsRepository`, `BillParcelRowRepository`, `FixedAssetRepository`, `RecurringEntryRepository`                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Payroll             | `EmployeeRepository`, `AttendanceRepository`, `AttendanceDayRepository`, `PenaltyMonthRepository`, `CalendarDayRepository`, `PayrollRunRepository`, `PayrollRulesRepository`, `WageNoticeRepository`, `IncrementPlanRepository`, `SalaryTemplateRepository`, `StatutoryFilingRepository`, `PayrollAdvanceRepository`                                                                                                                                                                                                                                                                                                      |
| Documents           | `DocumentFormatRepository`, `DocumentSignatureRepository`, `IssuedDocumentRepository`, `PaperBookRepository` (the leaves of paper invoice books), `EDocRepository`, `EDocKeyStore`, `EDocSessionStore` (shared sign-ins, sealed)                                                                                                                                                                                                                                                                                                                                                                                          |
| Dashboard, Insights | `DashboardRepository`, `InsightsRepository`, `InsightsGlobeReader` (the order globe's places and orders), `PostalPlaceRepository` (postal codes and cities with their State and position)                                                                                                                                                                                                                                                                                                                                                                                                                                 |

`SandboxStore` is the API sandbox's own storage: what the sandbox would have sent, and taking and putting back its saved copy of the demo data. Its Mongo implementation, `MongoSandboxStore`, refuses any database whose name does not end in `_sandbox`. Its token, `SANDBOX_STORE`, is declared in `apps/api/src/sandbox/sandbox.service.ts` and bound only when the sandbox runs.

### Capability ports

| Port                                                            | Capability                                                                                              | Adapter                                                                                    |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `AuthPort`                                                      | Password hashing and JWT operations                                                                     | `Argon2JwtAuth`                                                                            |
| `OAuthVerifierPort`                                             | Provider token verification                                                                             | Google and Facebook verifiers                                                              |
| `TransactionManagerPort`                                        | Opaque atomic unit of work                                                                              | `MongoTransactionManager`                                                                  |
| `SearchPort`                                                    | Index, remove and search products                                                                       | `MeilisearchSearch`                                                                        |
| `ListingPort`                                                   | Read product listings: from the index, or from MongoDB when the index can't answer                      | `MeilisearchListing`, `MongoListing`, `ResilientListing` over the two                      |
| `NotificationPort`                                              | Deliver or suppress a message                                                                           | `Msg91NotificationAdapter`, `ConsoleNotificationAdapter`, `UnavailableNotificationAdapter` |
| `NotificationSendCheck`, `NotificationReadiness`                | Whether a kind of message may go now, reading only; whether it can reach the provider at all            | The same four adapters `buildNotificationPort` chooses from, sandbox outbox included       |
| `DeliveryReportReader`, `MessageDeliveryRecorder`               | Read a provider's delivery report; write how a message ended on its outbox row                          | `msg91DeliveryReports`, `MongoMessageOutboxRepository`                                     |
| `StoragePort`                                                   | Object storage and signed URLs                                                                          | `SpacesStorageAdapter`, `UnconfiguredStorageAdapter`                                       |
| `DatabaseRoomPort`                                              | How full the database's own disk is, asked before an import goes on                                     | `MongoDatabaseRoom`, used by the worker                                                    |
| `ImageCodecPort`, `ImageCutPort`                                | Decode and encode images; cut a square of a photo                                                       | `SharpImageCodec`                                                                          |
| `ImageAnalysisPort`                                             | Measure a photo                                                                                         | `adapters-image-sharp`                                                                     |
| `ZipArchivePort`                                                | Write `.zip` downloads                                                                                  | `YazlZipArchive`                                                                           |
| `MediaJobQueuePort`                                             | Queue background media work                                                                             | `BullMqMediaJobQueue`                                                                      |
| `DocumentRendererPort`                                          | Draw a document as a PDF                                                                                | `BullMqDocumentRenderer` in the API, `ChromiumDocumentRenderer` in the worker              |
| `QueueStatsPort`                                                | Count queued, active, delayed, failed and completed jobs                                                | `BullMqQueueStats`                                                                         |
| `GiftCardSendQueuePort`, `GiftCardArtPort`                      | Send a gift card at its chosen moment; draw its picture                                                 | `BullMqGiftCardSendQueue`, `SharpGiftCardArt`                                              |
| `JobLeasePort`, `JobRunRepository`, `ChangeSignalPort`          | Leases, run records and change records for any number of copies                                         | Mongo repositories bound in `ClusterModule`                                                |
| `MediaJobPresencePort`, `MediaWaitingWorkPort`                  | Whether a media job is still in the queue; records whose work waits                                     | The media queue and a Mongo repository, used by the worker's safety net                    |
| `BalanceComparisonPort`                                         | Kept balances beside their entries, a page at a time, for the nightly check                             | `MongoBalanceComparison`, used by the worker                                               |
| `StockMovementPort`                                             | Move a variant's stock and write its ledger row                                                         | `MongoStockMovement`, inside the decorators of `apps/api/src/infra`                        |
| `StockEventsPort`                                               | Stock movements by the day they happened                                                                | Mongo                                                                                      |
| `CriticalCssStorePort`                                          | The shop's critical CSS shared by every shop copy                                                       | `MongoCriticalCssStore`                                                                    |
| `OpsCertificateStore`, `ServerWatchPort`, `TimedJobHistoryPort` | The environment's public certificate, sealed; the servers' health watchers; the timed jobs' run history | Mongo                                                                                      |
| `CdnPurgePort`                                                  | Purge CDN URLs                                                                                          | `CloudflareCdnPurge`, `LogOnlyCdnPurgeAdapter`                                             |
| `YouTubePort`                                                   | Read channel uploads, check a video                                                                     | `YouTubeDataApi`, `UnavailableYouTubeAdapter`                                              |
| `PaymentGatewayPort`                                            | Start, verify, enquire and refund a payment                                                             | `CcavenuePaymentGateway`, `PayPalPaymentGateway` (`adapters-payments`)                     |
| `PaymentRequestPort`                                            | A gateway that sends its own payment requests                                                           | `CcavenuePaymentGateway`, `PayPalPaymentGateway`                                           |
| `MailboxPort`                                                   | Read, send and label mail in a mailbox                                                                  | `GmailMailbox` (`adapters-mail-gmail`)                                                     |
| `MailDropPort`                                                  | Place a mail in a mailbox of the shop's domain with a key that may only add mail                        | `GmailMailDrop` (`adapters-mail-gmail`)                                                    |
| `FxRatePort`                                                    | Fetch INR exchange rates                                                                                | `ExchangeRateApiFxAdapter` (`adapters-fx`)                                                 |
| `GeoDataPort`                                                   | Countries and PIN-code lookups                                                                          | `adapters-geo`                                                                             |
| `PhoneNumbersPort`                                              | A number's country, who shares a calling code, a country's area code, the number somebody typed         | `LibphonenumberPhoneCodes` (`adapters-geo`)                                                |
| `PhoneCountryPort`, `TimeZoneDataPort`                          | A number's country; the countries and time zones of the tz data                                         | `LibphonenumberPhoneCountry`, `IntlTimeZoneData` (`adapters-geo`)                          |
| `CountryNotOfferedRepository`, `CountryUseRepository`           | Settings › Countries we don't offer; what saved data uses each country                                  | Mongo                                                                                      |
| `EInvoicePort`, `EWayBillPort`                                  | Generate and cancel e-invoices and e-way bills                                                          | `adapters-gst-edocs` through `EDocGatewayFactory`                                          |
| `LocationUsePort`, `FeatureUsePort`                             | Ask whether a location or an optional feature is in use                                                 | `MongoLocationUse`, `MongoFeatureUse`                                                      |
| `ShippingPort`                                                  | Obtain shipping quotes                                                                                  | None                                                                                       |
| `VideoTranscodePort`                                            | Queue HLS transcoding                                                                                   | None                                                                                       |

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

`packages/core-domain/src/media` owns the image rules: what an upload may be, which sizes a photo gets, how a version is planned, what a Replace keeps and which files a page draws. `MediaService` in the API and the worker call them; neither decides a rule of its own. [Media pipeline](./media-pipeline.md) describes the pipeline end to end: the upload lifecycle and its limits, the size families and fits, versions, Replace, focal point, removal, the timed jobs and the settings. This page keeps what is core's own: the profiles a database starts with and the rule functions by name.

### Image profiles and versions

An image profile (`mediaProfiles`, `MediaProfileRepository`) says what the worker makes for one kind of use. `SEEDED_MEDIA_PROFILES` in `media/profiles.ts` lists the thirteen a database starts with:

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

Stretching is never offered. A profile marked built in can be edited and switched off but not deleted, and each API start puts back one that has gone missing (`reconcileBuiltInProfiles`). The other seeded profiles can be deleted, and a start never adds one of those again.

A photo's **versions** (`MediaAsset.versions`) are its branches: one per profile and fill, with the id `profile.fill` (for example `hero_21x9.crop`), so a photo holds each version once. How versions are made, added, replaced and brought up to date is on [Media pipeline](./media-pipeline.md#image-profiles-and-versions).

### Rule functions

| Rule                                             | Function                                                                  | File                                |
| ------------------------------------------------ | ------------------------------------------------------------------------- | ----------------------------------- |
| What an upload may be, before a byte moves       | `checkIngest`, `checkCaps`                                                | `policy.ts`                         |
| The sizes of a photo uploaded with no version    | `planDerivatives`                                                         | `derivative-plan.ts`                |
| Whether a version can be made, and its fills     | `checkVersionRequest`, `fillsForPhoto`                                    | `version-plan.ts`                   |
| The files of one version                         | `planVersion`                                                             | `version-plan.ts`                   |
| Adding versions to photos already uploaded       | `planAddVersions`                                                         | `version-plan.ts`                   |
| Replace, focal point, a new file name            | `checkReplace`, `replaceMediaAsset`, `keptAfterReplace`, `sweepKeptFiles` | `replace-photo.ts`, `kept-files.ts` |
| Versions made under an older profile             | `olderVersions`                                                           | `replace-photo.ts`                  |
| Where each file is stored                        | `versionStorageKey`, `derivativeStorageKey`, `replacementOriginalKey`     | `storage-keys.ts`                   |
| Which pictures are email pictures, kept for good | `isEmailPictureKey`                                                       | `storage-keys.ts`                   |
| The files a page draws                           | `resolveImage`, `derivativesFor`, `shownDerivatives`, `shownVersionIds`   | `resolve-image.ts`                  |
| Naming the version of files made by purpose      | `assignExistingVersions`                                                  | `profiles.ts`                       |

The checks and plans are pure: they take the photo's facts and the profile and return a plan or a refusal. `replaceMediaAsset` and `sweepKeptFiles` do their work through the storage, image and repository ports. The repository's guarded writes (`addVersions`, `startReplace`, `moveReplace`, `finishReplace`) are what keep two people from making a version or running a Replace twice.

## Search boundary

`SearchPort` is bound to `MeilisearchSearch` in `apps/api/src/search/meilisearch-search.ts`. The index holds what a listing searches, filters and sorts by: ids, words, filter values, ratings and prices. The products and the prices a shopper sees are read back from MongoDB. If the index is down, `GET /catalog/search` answers 503 and never falls back to a MongoDB text query. Product saves reach the index through the `searchOutbox` change queue, written in the same transaction, so a save never waits for search and no change is lost while search is down. The index is versioned (`products_v<SEARCH_INDEX_VERSION>`), built before a release switches, and checked nightly. See [Search index](./search-index.md).

Search counts go through `SearchAnalyticsRepository`, bound to `MongoSearchAnalyticsRepository`. It stores totals only: searches per normalised words and language in `searchQueryAggregates`, and search-result clicks per product per day in `analyticsDailyAggregates`. The ranking for Trending (`rankTrending`) and the word normaliser (`normalizeSearchQuery`) live in core-domain. Search words go through `SearchTermRepository`; `searchVocabulary` turns the live ones and the Storefront settings "show first" categories into index synonyms and per-product words. See [Storefront search](../storefront/search.md).

## Domain test strategy

Pure domain tests need no Nest application, network, MongoDB, wall clock or provider credentials. Inject clocks, identifiers and policies when determinism matters. Test rules, boundary values, rounding, lifecycle transitions, idempotency decisions and failure categories directly.
