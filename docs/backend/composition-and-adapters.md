---
title: Composition root and adapters
wide: true
description: NestJS module wiring, dependency-injection tokens, adapters, the background worker and deployment hardening.
status: implemented
audience: [beginner, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/api/src/app.module.ts
    - apps/api/src/config/app-config.ts
    - apps/api/src/config/deployment-hardening.ts
    - apps/api/src/config/boot-failure.ts
    - apps/api/src/infra
    - apps/api/src/worker
    - apps/api/src/worker.ts
    - apps/api/src/fx/fx.module.ts
    - apps/api/src/geo/geo.module.ts
    - apps/api/src/admin-orders/admin-orders.module.ts
    - apps/api/src/edocs/edoc-gateways.ts
    - packages/adapters-db-mongo/src
    - packages/adapters-queue-bullmq/src
    - packages/adapters-payments/src
    - packages/adapters-gst-edocs/src
    - packages/core-domain/src/ports
---

# Composition root and adapters

Composition is the only place where abstract capabilities become concrete implementations. The API does this in `AppModule` and the global `PersistenceModule`. The worker does the same in `apps/api/src/worker/media-worker.ts`.

## Module graph

`AppModule.forRoot(config)` imports one module per area. `ConfigModule` and `PersistenceModule` come first, then `ClusterModule` (leases, timed jobs, start-up tasks, change signals and shared limits, see [Many copies of the API](./many-copies.md)); every other module consumes what they provide.

```mermaid
flowchart TD
    App["AppModule"] --> Config["ConfigModule"]
    App --> Persistence["PersistenceModule"]
    App --> Shop["Shop: Catalog, Currency, Promotions, CartLines, Orders, ShopCheckout, Wishlist, Wallet, GiftCards, Geo, Addresses"]
    App --> Identity["Identity: Auth, Admin, Security, Storefront, Privacy, Consent"]
    App --> Content["Content: Media, Blog, LegalPages, PageBuilder, Events, StoreLocations, Languages, Countries, Communications, DeliveryReports, Mailboxes"]
    App --> Orders["Orders: AdminOrders, OrdersSetup, BusinessSetOff, OrderRouting, OrderShipsFrom, StockOutNotes, Returns, Disputes, Shipping, Fx"]
    App --> Stock["Stock: Purchasing, Locations, DeliveryBills, Transfers"]
    App --> Accounts["Accounts: Company, DateRules, AccountsTemplatesRoutes, PartyOpenings, Ledger, Banks, Cash, Counter, SelfInvoices, ExpenseBills, GovCorrections, Assets, Gst, GstSetOff, GstReports, Reports, Documents, Payroll, Exports"]
    App --> Files["FileImportsModule"]
    App --> Insights["InsightsModule"]
    App --> Cluster["ClusterModule"]
    App --> Ops["HealthModule, OpsModule, CriticalCssModule"]
    App -. "sandbox mode only" .-> Sandbox["SandboxModule"]

    Persistence --> MongoRepos["Mongo repositories"]
    Persistence --> Notifications["NotificationPort factory (MSG91 | console | unavailable | sandbox outbox)"]
    Persistence --> Transaction["MongoTransactionManager"]
    Persistence --> AuthAdapter["Argon2JwtAuth"]
    Persistence --> MongoConnection["Mongo connection lifecycle"]
    Persistence --> Payments["INR payment gateway factory (CCAvenue | unavailable)"]
    Persistence --> Mail["MailboxPort factory (Gmail | unavailable)"]
    Persistence --> Queues["BullMQ queues: media, documents, queue stats"]
```

`AppModule.forRoot(config)` takes validated configuration (read from the environment when none is passed) and passes it to every module, so a test can compose the application with values that are not in the environment. `SandboxModule` and its routes are imported only when `SANDBOX_MODE=true` ([API sandbox](/api/sandbox)). `apps/api/src/bootstrap.ts` builds the application without opening a port. `main.ts` adds only the listener.

`PersistenceModule` binds repositories and external adapters. The feature modules consume them. Some modules bind a port of their own:

| Module                          | Binds                                                                                                                                                                                                                                                                                               |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FxModule`                      | `FX_RATE_PORT` as `ExchangeRateApiFxAdapter` (key from `config.fx.exchangeRateApiKey`); exports `PaymentRoutingService`                                                                                                                                                                             |
| `GeoModule`                     | `GEO_DATA_PORT` from `buildGeoData` (`@saha-textile/adapters-geo`), fed by `STORAGE_PORT`                                                                                                                                                                                                           |
| `AdminOrdersModule`             | `CHECKOUT_GATEWAYS` and `PAYMENT_REQUEST_PORTS` (CCAvenue and PayPal gateways), and `EINVOICE_PORT` and `EWAYBILL_PORT` through `EDocsOrderBridge`                                                                                                                                                  |
| `EDocsModule`                   | `EDOC_REPOSITORY` and `EDOC_KEY_STORE` (the sealed keys); `EDocGatewayFactory`: the stored keys of an automatic path pick the adapter in `@saha-textile/adapters-gst-edocs` (direct IRP, direct e-way bill, Masters India); `EDOC_SESSIONS` shares one sign-in per path and GSTIN across every copy |
| `ClusterModule`                 | `JOB_LEASES`, `JOB_RUNS` and `CHANGE_SIGNAL_PORT` as their Mongo repositories; `SHARED_COUNTER_STORE` as `RedisCounterStore`                                                                                                                                                                        |
| `GiftCardsModule`               | `GIFT_CARD_SEND_QUEUE` as `BullMqGiftCardSendQueue`, `GIFT_CARD_ART` as `SharpGiftCardArt`                                                                                                                                                                                                          |
| `CriticalCssModule`             | `CRITICAL_CSS_STORE` as `MongoCriticalCssStore`                                                                                                                                                                                                                                                     |
| `DeliveryReportsModule`         | `DELIVERY_REPORT_READER`, which reads the shop's own report shape and then MSG91's; `MESSAGE_DELIVERY_RECORDER` as `MongoMessageOutboxRepository`                                                                                                                                                   |
| `PayrollModule`, `AccessModule` | The payroll repositories; the extra permissions and staff ID reservations                                                                                                                                                                                                                           |
| `OpsModule`                     | `OPS_CERTIFICATE_STORE`, the sealed store of the environment's public certificate; `SERVER_WATCH` and `TIMED_JOB_HISTORY` as their Mongo repositories                                                                                                                                               |

## Dependency-injection bindings

Tokens are declared in `apps/api/src/infra/tokens.ts`. There is one token for each repository, reader or port. Four areas keep a token file beside their own module: the cluster helpers (`infra/cluster/cluster-tokens.ts`), staff access (`access/access.tokens.ts`), gift cards (`gift-cards/gift-card-tokens.ts`) and the shop's critical CSS (`critical-css/critical-css.tokens.ts`). A port that one area alone uses is declared in the file that uses it, such as `FX_RATE_PORT`, `EDOC_SESSIONS` and `DELIVERY_REPORT_READER`.

| Token family                                                   | Implementation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Catalogue repositories                                         | Mongo repositories for products, variants, drafts, product tags, categories, placements, attributes, redirects, routes, stock alerts, FAQ, questions, relations, bundles and bundle price methods, add-on templates, search words                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Commerce repositories                                          | Currencies, promotions, carts, orders, admin orders, order payments, payment requests and attempts, shipments, businesses, price zones, coupons, document numbering, order settings, wallets, returns, credit notes, refund vouchers, PayPal refunds, payment disputes, stock-out notes, salesman commission                                                                                                                                                                                                                                                                                                                                                                                                   |
| Account repositories                                           | `MongoCustomerRepository`, `MongoAdminUserRepository`, `MongoBellReadRepository`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Auth repositories                                              | Sessions, credentials, OTP, OAuth state, provider identities, pending signup and contact change, reset, verification, invite and rate-limit repositories, and the codes and links waiting to be sent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Authorization repositories                                     | `MongoRoleRepository`, `MongoAdminUserRoleAssignmentRepository`; extra permissions and staff ID reservations                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Saves and what follows them                                    | `ONCE_KEY_REPOSITORY` (the one-time keys of saves that add something, [Saves that add something once](./adds-once.md)) and `WAITING_MESSAGE_REPOSITORY` (messages written in the step of a save and sent after it)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Files brought in                                               | `FILE_IMPORT_REPOSITORY` and `FILE_IMPORT_ROW_REPOSITORY`: each import and its waiting rows ([Files of any size](./file-imports.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Governance repositories                                        | `MongoAuditLogRepository`, `MongoConsentRepository`, notification settings, templates and outbox, Communications switches, consent to offers and its history, terms acceptances, offer SMS held for the promotional hours, and each country's hours, public holidays, time zones and daily counts                                                                                                                                                                                                                                                                                                                                                                                                              |
| Media repositories                                             | Media assets, roles and profiles, folders, favourites, share links, the storage ledger, zip jobs, swatch cuts, email pictures, content blocks, site settings, reviews                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Content repositories                                           | Blog posts, categories and tags, legal pages, page layouts, saved blocks and preview tokens, shop events and the sale price book, store locations, languages and language coverage, countries we don't offer and what uses them, wishlist, search analytics                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Mailbox repositories                                           | `MAILBOX_REPOSITORY`, `MAILBOX_ACCESS_REPOSITORY`, `CONTACT_MESSAGE_REPOSITORY`, `MAILBOX_OUTBOX_REPOSITORY`, `SAVED_REPLY_REPOSITORY`; `MAILBOX_TOKEN_STORE` keeps refresh tokens encrypted with the configured key                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Purchasing and stock                                           | Suppliers and their item codes, purchase orders, entries, supplier payments and returns, stock holds, adjustment requests, counts, opening stock, cost layers, stock movement, stock reads and stock movements by day, inventory and shop-details settings, the number allocator                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Accounts repositories                                          | Company, locations, the general ledger, period and document locks, tax invoices, GST returns and drafts, annual notes and GSTR-2B, TDS, cash and cash moves, banks and bank statements, settlements, transfers, self-invoices, payment vouchers, expense bills, the supplier bill register, delivery-bill parcels, fixed assets, government corrections, recurring entries, year close, books import, money landing, payment methods, accounts templates and lists, report definitions, the law-updates setting, each issued document's seller details, the papers that carry a detail somebody changes (`DETAIL_PAPERS`), the date rules and the entries keyed late, paper invoice books, balances brought in |
| Payroll repositories                                           | Employees, increment plans, attendance and attendance days, penalty months, calendar days, payroll runs, rules, minimum-wage notices, salary templates, statutory filings and advances, issued documents                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Documents                                                      | `DOCUMENT_FORMAT_REPOSITORY`, `DOCUMENT_SIGNATURE_REPOSITORY`; `DOCUMENT_RENDERER` is `BullMqDocumentRenderer`, which asks the worker for a PDF and waits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Insights                                                       | `INSIGHTS_REPOSITORY`, `DASHBOARD_REPOSITORY`, `INSIGHTS_GLOBE_REPOSITORY` and `POSTAL_PLACE_REPOSITORY` (the order globe)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `TRANSACTION_MANAGER`                                          | `MongoTransactionManager`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `AUTH_PORT`                                                    | `Argon2JwtAuth`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `SEARCH_PORT`, `LISTING_PORT`                                  | `MeilisearchSearch` and `MeilisearchListing` (`apps/api/src/search`); `SEARCH_OUTBOX` holds product changes waiting for the index                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `NOTIFICATION_PORT`                                            | `Msg91NotificationAdapter` when `NOTIFICATION_PROVIDER=msg91` and `MSG91_AUTH_KEY` is set. With the key blank on a strict deployment, `UnavailableNotificationAdapter`; otherwise `ConsoleNotificationAdapter`. Every adapter sends through `CommunicationSendGate`, which obeys the Settings › Communications switches, and refuses an SMS to a number of a country on Settings › Countries we don't offer (`CountryOffer`)                                                                                                                                                                                                                                                                                   |
| `PHONE_NUMBERS_PORT`, `TIME_ZONE_DATA_PORT`, `SMS_SEND_WINDOW` | `LibphonenumberPhoneCodes` and `IntlTimeZoneData` from `@saha-textile/adapters-geo`; core's `SmsSendWindow`, which answers when an offer SMS may reach a number                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `STORAGE_PORT`                                                 | `SpacesStorageAdapter` when Spaces credentials are set, otherwise `UnconfiguredStorageAdapter`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `MEDIA_JOB_QUEUE`                                              | `BullMqMediaJobQueue` on Redis                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `QUEUE_STATS`                                                  | `BullMqQueueStats`, the job counts the `/ops` routes read                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `CDN_PURGE`                                                    | `CloudflareCdnPurge` when zone and token are set, otherwise `LogOnlyCdnPurgeAdapter`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `YOUTUBE_PORT`                                                 | `YouTubeDataApi` when `YOUTUBE_API_KEY` is set, otherwise `UnavailableYouTubeAdapter`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `INR_PAYMENT_GATEWAY`                                          | `CcavenuePaymentGateway` when CCAvenue is configured, otherwise `UnavailablePaymentGateway`. PayPal comes from `buildPayPalGateway`, which returns null when its keys are missing or do not fit `DEPLOY_ENV`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `MAILBOX_PORT`                                                 | `GmailMailbox` when the Google client and its redirect address are set, otherwise `UnavailableMailboxAdapter`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `MAIL_DROP`                                                    | `GmailMailDrop` when the Contact Us key and its address are set, otherwise null: messages then need a connected mailbox                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `READINESS_PROBES`                                             | Redis (required), search and PayPal's sign-in (reported only) for `/health/ready`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

`OAuthService` builds `GoogleIdTokenVerifier` and `FacebookTokenVerifier` from `@saha-textile/adapters-auth`. The worker adds `SharpImageCodec` from `@saha-textile/adapters-image-sharp`, `YazlZipArchive` from `@saha-textile/adapters-archive-zip` and `ChromiumDocumentRenderer` from `@saha-textile/adapters-pdf-chromium`.

An unconfigured adapter fails at the point of use with a clear message. It never pretends the operation succeeded.

`STOCK_MOVEMENT` is a chain of decorators around `MongoStockMovement`: `FollowedStockMovement` (`apps/api/src/infra/followed-stock-movement.ts`) asks, in each move's transaction, for what follows it (the product's search entry and the sets holding it), `LocationStockMovement` records each move's location, and `BackInStockMovement` (`apps/api/src/infra/back-in-stock-movement.ts`) starts a product's Back in stock badge when a move makes a sold-out product buyable again.

In sandbox mode (`SANDBOX_MODE=true`) nothing leaves the process: `NOTIFICATION_PORT` is `SandboxNotificationOutbox`, and `EDocGatewayFactory` returns the sandbox's e-invoice and e-way bill outboxes for every automatic path. Messages and e-documents are kept in the sandbox's outbox instead of being sent.

## Adapter packages

| Package                        | Provides                                                                           |
| ------------------------------ | ---------------------------------------------------------------------------------- |
| `adapters-db-mongo`            | Models, mappers, repositories, migrations, seeds, `MongoTransactionManager`        |
| `adapters-auth`                | Google ID-token and Facebook token verification                                    |
| `adapters-notifications-msg91` | SMS and email through MSG91                                                        |
| `adapters-storage-spaces`      | DigitalOcean Spaces storage                                                        |
| `adapters-cdn-cloudflare`      | Cloudflare cache purge                                                             |
| `adapters-image-sharp`         | Image decoding, resizing and analysis                                              |
| `adapters-archive-zip`         | `.zip` downloads from the Media page                                               |
| `adapters-pdf-chromium`        | PDF drawing in Chromium, in the worker; a long paper in parts, joined into one PDF |
| `adapters-queue-bullmq`        | Media queue, both document queues, gift card send queue and queue counts           |
| `adapters-youtube`             | YouTube Data API                                                                   |
| `adapters-mail-gmail`          | Gmail mailboxes                                                                    |
| `adapters-payments`            | CCAvenue (gateway, Quick Invoice, merchant API) and PayPal                         |
| `adapters-fx`                  | ExchangeRate-API                                                                   |
| `adapters-geo`                 | Countries and PIN-code data, the country of a phone number, time zones             |
| `adapters-gst-edocs`           | E-invoice and e-way bill: direct IRP, direct e-way bill, Masters India             |

Meilisearch has no package of its own; its adapter lives in `apps/api/src/search`.

## Background worker

The worker is the same image as the API, started with `apps/api/src/worker.ts`. `composeMediaWorker` consumes three BullMQ queues.

| Queue                         | Work                                                                                                    |
| ----------------------------- | ------------------------------------------------------------------------------------------------------- |
| `saha-textile-media`          | Photo processing and the scheduled jobs below, at the configured concurrency                            |
| `saha-textile-documents`      | PDFs, one at a time, in one Chromium that opens on the first PDF and closes after a minute without work |
| `saha-textile-long-documents` | PDFs too long for one go, drawn in parts by the same Chromium; the others go between two parts          |

On-demand media jobs: `process`, `reprocess`, `replace`, `cut`, `drop-cut`, `delete-media` (only jobs an older version left), `delete-objects`, `purge`, `youtube-refresh`, `zip`, `word-spots` and `page-warm`.

Every worker start registers the schedules again (idempotently) in the `Asia/Kolkata` time zone:

| Job                    | Schedule         | Work                                                                                                                                                       |
| ---------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search-outbox`        | Every 30 seconds | Counts the website's stock again after a location's switch, works out the stock of sets whose pieces moved, then sends waiting search changes to the index |
| `attribute-changes`    | Every 30 seconds | Lets the products of a changed attribute follow it, 500 at a time, and asks search for them                                                                |
| `page-go-live-waiting` | Every minute     | Page Builder Go Lives waiting for pictures                                                                                                                 |
| `insights-refresh`     | Every 2 minutes  | Rewrites the Insights daily summaries of orders changed since the last run                                                                                 |
| `reprocess-stale`      | Every 15 minutes | Finishes reprocessing after an image size ladder edit                                                                                                      |
| `stock-alerts`         | Every 15 minutes | Sends back-in-stock alerts                                                                                                                                 |
| `fx-fetch-due`         | Every 15 minutes | Fetches the day's exchange rates when the time set in Admin › Currencies has passed                                                                        |
| `zip-sweep`            | Every hour       | Deletes `.zip` downloads past 24 hours, and cancelled or failed ones                                                                                       |
| `insights-nightly`     | 02:30 daily      | Works out the last 35 days of Insights summaries again and drops deleted orders                                                                            |
| `search-check`         | 03:00 daily      | Compares the database with the search index and queues any difference                                                                                      |
| `gc`                   | 03:30 daily      | Media garbage collection                                                                                                                                   |
| `trash-purge`          | 03:45 daily      | Deletes what has been in the Media page's Trash for 30 days                                                                                                |
| `upload-sweep`         | 03:50 daily      | Removes uploads still waiting for their bytes a day after they started, and pictures of gift card designs no save took                                     |
| `cut-sweep`            | 03:52 daily      | Deletes swatch cuts nothing uses, made over a day ago                                                                                                      |
| `kept-files-sweep`     | 03:55 daily      | Deletes files kept after a Replace once their 7 days are over                                                                                              |
| `youtube-refresh`      | 00:00 daily      | Refreshes the YouTube rail                                                                                                                                 |
| `spaces-check`         | 04:15 daily      | Finds pictures the website uses with files gone, and files no record knows; counts Media folders again whose files or size are wrong                       |
| `page-builder-nightly` | 04:30 daily      | Page Builder nightly check and History upkeep                                                                                                              |
| `balance-check`        | 05:00 daily      | Compares kept balances with their entries and names what differs; corrects nothing                                                                         |
| `weekly-insight`       | Monday 04:00     | The weekly insight                                                                                                                                         |
| `product-videos-check` | Monday 04:30     | Product video check                                                                                                                                        |

Two timed jobs run beside the queues, each under its own lease: `worker-safety-net`, and `worker-file-imports`, which every 2 seconds goes on with the files that are brought in, a batch at a time ([Queues and the worker](./queues-and-worker.md)).

At start the worker also puts the seeded image sizes right, sends back to be made the photos that stopped at the email picture folder, and replays search changes taken while the index was being built or switched.

## Mongo adapter responsibilities

The adapter owns:

- Connection configuration and the Mongoose lifecycle.
- Models with declared physical collection names, and their indexes.
- Conversion from Mongoose documents to contract-shaped values.
- A transaction manager that exposes only an opaque context and uses `AsyncLocalStorage`, so nested transactions join the outer one, unless one is asked for `apart`.
- Translation of unique-index races into `DuplicateIdentifierError`.
- Single-statement customer address writes.
- One write path for provider identities, `AuthIdentityRepository`.
- Migrations, seed tools and index reconciliation.

It keeps provider details such as `_id`, Mongoose query syntax, sessions, BSON dates and schema options out of core.

## Model-to-domain mapping

```mermaid
flowchart LR
    Model["Mongoose schema/model"] --> Query["Lean document"]
    Query --> Mapper["Adapter mapper"]
    Mapper --> Domain["Validated domain/contract value"]
    Domain --> UseCase["Application use case"]

    UseCase --> Repo["Repository port"]
    Repo --> WriteMapper["Persistence mapping"]
    WriteMapper --> Model
```

Read mappers handle ids and dates explicitly. Nested `Mixed` values are cast without runtime validation. Secret fields such as password and PIN hashes stay inside the adapter.

## Provider adapter pattern

For payment, notifications, exchange rates, storage, search, e-documents and media processing:

1. Keep provider configuration on the server.
2. Expose a core capability port.
3. Translate domain input into the provider request.
4. Verify the provider's response, signature or status.
5. Map provider failures to stable application error categories.
6. Redact provider payloads from responses and logs.
7. Store the correlation data that reconciliation needs.
8. Bind the adapter in composition.

## Development, sandbox, and live adapters

| Kind                 | Use                                     | Not to be mistaken for                |
| -------------------- | --------------------------------------- | ------------------------------------- |
| Test implementation  | Deterministic checks of a port contract | Provider compatibility                |
| Unconfigured adapter | Explicitly unavailable local behaviour  | A working integration                 |
| Sandbox adapter      | The provider's real sandbox protocol    | Live credentials or capture           |
| Live adapter         | The production integration              | Permission for unsafe console actions |

A live adapter requires current provider documentation, credentials, webhook verification, reconciliation, failure testing and an approved rollout.

## Configuration boundary

`apps/api/src/config/app-config.ts` validates runtime values with zod when the process starts. A half-set credential group, such as Spaces or Cloudflare, stops startup with a message naming the missing variables. A blank value counts as unset, and a switch that is not `true`, `false`, `1` or `0` stops startup too.

Four secrets have a `_PREVIOUS` companion that the API still accepts while a key rotates: the access and refresh signing secrets (`JWT_ACCESS_SECRET_PREVIOUS`, `JWT_REFRESH_SECRET_PREVIOUS`), `CSRF_SECRET_PREVIOUS` and `MAILBOX_TOKEN_KEY_PREVIOUS`; the keys for e-document credentials (`EDOC_KEYS_KEY`) and for the shared public certificate (`OPS_SEAL_KEY`) have one too. The API accepts a previous key for 30 days after a planned change. For the mailbox, e-document and certificate keys, a `_PREVIOUS` value without its current key stops startup.

Cookie names default to `st_access`, `st_refresh`, `st_csrf`, `st_guest` and `st_signup`. Admin sessions use `st_admin_access`, `st_admin_refresh` and `st_admin_csrf`. All variables are listed in the [environment catalogue](/engineering-live-context/environment-variables).

### Deployment hardening

`apps/api/src/config/deployment-hardening.ts` runs when the API or worker starts. A strict deployment is `DEPLOY_ENV=staging`, `development` or `production`, or `NODE_ENV=production` with `DEPLOY_ENV` unset. In a strict deployment the process lists every unsafe setting and exits with code 1 if any of these apply:

- A JWT or CSRF secret is missing, a placeholder, shorter than 64 characters, repetitive, or shared with another secret.
- `COOKIE_SECURE` is off, or CORS is unset, uses a wildcard, uses HTTP or names a local origin.
- `TRUST_PROXY` or `CLIENT_IP_HEADER` is unset.
- The notification provider is not `msg91` or its key is missing (except in sandbox mode, which sends no messages), or `OTP_LOCAL_FIXED_CODE` is set.
- Facebook credentials are half set.
- MongoDB has no credentials, Redis has no password, or Spaces and its HTTPS CDN URL are not configured.
- `MEILISEARCH_HOST` is unset, or `MEILISEARCH_API_KEY` is missing, a placeholder or shorter than 16 characters.
- CCAvenue is configured with a production host on staging, or with a test host in production.
- `MSG91_RECEIPT_TOKEN`, `OPS_TOKEN`, `OPS_CONSOLE_TOKEN` or `SHOP_SERVER_TOKEN` is set and is weak.

`DEPLOY_ENV=staging` or `production` on a build whose `NODE_ENV` is not `production` is refused as well. The refusal names variables and rules only, never a value, and prints no stack trace (`apps/api/src/config/boot-failure.ts`), so container logs stay free of secrets.

A release may leave `MSG91_AUTH_KEY`, `SPACES_KEY`, `SPACES_SECRET` and `SPACES_BUCKET` blank on purpose by naming them in `RELEASE_ALLOWED_BLANK`. The API then starts and the service refuses its own work (no message is sent, no file is stored). No other variable may be named there.

The local stack sets `DEPLOY_ENV=local` to opt out.

Sandbox mode has a start check of its own, which runs before these rules on every machine. A process started with `SANDBOX_MODE=true` refuses to start unless its database name ends in `_sandbox`, `SANDBOX_SNAPSHOT_FILE` is set, `DEPLOY_ENV` is not `production`, the live-only keys (`MSG91_AUTH_KEY`, `GOOGLE_MAIL_CLIENT_SECRET`, `GOOGLE_CONTACT_MAIL_KEY`, `CLOUDFLARE_PURGE_TOKEN`, `RESEND_API_KEY`) are blank, PayPal runs in its sandbox and CCAvenue points at its test hosts (`apps/api/src/config/sandbox-mode.ts`).

## Connection lifecycle and readiness

A failed MongoDB connection at startup is logged and does not stop the process. `/health/live` keeps answering and `/health/ready` returns `503` until MongoDB and Redis are available. Search and PayPal's sign-in are reported in the readiness reply but do not fail it.

## Adding an adapter safely

1. Read the owning port and use case.
2. Check the provider's current official protocol and version.
3. Add configuration with zod, and keep it out of the browser.
4. Implement mapping and error translation inside the adapter package.
5. Add unit tests with a controlled transport.
6. Add sandbox or integration tests behind explicit environment gates.
7. Add the composition binding.
8. Add readiness checks only for dependencies that traffic requires.
9. Update the docs and OpenAPI side effects.
10. Confirm that no SDK type reached core.

## Adapter review questions

- Can the provider be replaced without changing controllers, domain code or Angular?
- Are timeouts, retries and backoff explicit?
- Is a retry safe, or protected by idempotency?
- Are credentials, raw payloads and personal data redacted?
- Is the provider's id stored where reconciliation needs it?
- Does failure leave an auditable state instead of guessing success?
- Can a derived system be rebuilt from authoritative records?

## Limitations

- `PersistenceModule` also binds non-persistence adapters, such as `AuthPort` and storage.
- Nested `Mixed` fields are not validated at runtime when read.
