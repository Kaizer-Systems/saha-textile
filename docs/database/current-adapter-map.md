---
title: Mongo adapter map
description: Mongoose models, repositories, mappers, seed tools and local replica-set commands.
search_keywords: 'mongo rs0 replica set connection uri directConnection seed list MONGODB_HOSTS models indexes repositories'
status: implemented
audience: [beginner, backend, operator]
last_verified: '2026-12-31'
source_of_truth:
    - packages/adapters-db-mongo/src/models
    - packages/adapters-db-mongo/src/repositories
    - packages/adapters-db-mongo/src/collection-names.ts
    - packages/adapters-db-mongo/src/mappers.ts
    - packages/adapters-db-mongo/src/once-per.ts
    - packages/adapters-db-mongo/src/release/database-steps.ts
    - packages/adapters-db-mongo/src/migrations
    - packages/adapters-db-mongo/src/transaction-manager.ts
    - packages/adapters-db-mongo/src/config.ts
    - packages/adapters-db-mongo/src/connection.ts
    - packages/adapters-db-mongo/src/seed
    - packages/adapters-db-mongo/test/integration.test.ts
    - packages/adapters-db-mongo/test/auth-persistence.test.ts
    - packages/adapters-db-mongo/test/collection-names.test.ts
    - docker/mongo/docker-compose.yml
    - scripts/mongo-up.sh
    - apps/api/src/release-steps.ts
---

# Mongo adapter map

This page maps the models, repositories and mappers in `packages/adapters-db-mongo`, and lists the local commands for the replica set.

## Model inventory

| Family                   | Physical collections                                                                                                                                                                                                                                                                                                                                                                          | Used by                                                                                                                                                    |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Catalogue                | `categories`, `products`, `productVariants`, `categoryPlacements`, `categoryFacetConfigs`, `attributeDefinitions`, `attributeChanges`, `productBundles`, `bundlePriceMethods`, `productRelations`, `productDrafts`, `productTags`                                                                                                                                                             | Public catalogue, admin product form and Drafts screen                                                                                                     |
| Catalogue operations     | `addonTemplates`, `seoRedirects`, `seoRoutes`                                                                                                                                                                                                                                                                                                                                                 | Admin catalogue routes and storefront head data                                                                                                            |
| Merchandising            | `stockAlerts`, `sentStockAlerts`, `productInsightSets`                                                                                                                                                                                                                                                                                                                                        | Stock alert route and weekly worker jobs                                                                                                                   |
| Commerce                 | `carts`, `orders`, `promotions`, `currencies`, `coupons`, `couponUses`, `priceZones`, `stockOutNotes`, `ledgerEntries`                                                                                                                                                                                                                                                                        | Cart, order, stock-out note, promotion, coupon and currency routes; a business's two accounts                                                              |
| Payments and shipments   | `payments`, `paymentRequests`, `paymentAttempts`, `shipments`, `paymentMethods`, `paymentDisputes`, `paypalRefunds`                                                                                                                                                                                                                                                                           | Checkout, payment requests, disputes and PayPal refunds                                                                                                    |
| Wallet and gift cards    | `customerWallets`, `walletEntries`, `giftCards`, `giftCardLots`, `giftCardEntries`, `giftCardOccasions`, `giftCardDesigns`, `giftCardSettings`, `giftCardWrongCodes`                                                                                                                                                                                                                          | A customer's wallet balance and every move of it; gift cards, their lots, entries and designs                                                              |
| Accounts                 | `customers`, `adminUsers`                                                                                                                                                                                                                                                                                                                                                                     | Storefront and admin                                                                                                                                       |
| Credentials and identity | `passwordCredentials`, `pinCredentials`, `authIdentities`                                                                                                                                                                                                                                                                                                                                     | Sign-in and identity linking                                                                                                                               |
| Auth runtime             | `authSessions`, `otpChallenges`, `oauthStates`, `passwordResetTokens`, `emailVerificationTokens`, `adminInvites`, `authRateLimits`, `pendingSignups`, `pendingContactChanges`, `pendingAccountMessages`, `waitingMessages`                                                                                                                                                                    | Session, recovery, signup and contact flows                                                                                                                |
| Authorization            | `roles`, `adminUserRoleAssignments`, `adminUserExtraPermissions`, `staffIdReservations`                                                                                                                                                                                                                                                                                                       | Admin authority routes                                                                                                                                     |
| Privacy                  | `consentEvents`, `marketingConsents`, `marketingConsentEvents`, `termsAcceptances`                                                                                                                                                                                                                                                                                                            | Consent routes, offers by email and SMS, the terms box                                                                                                     |
| Governance               | `auditLogs`, `keyedLateMarks`, `notificationChannelSettings`, `communicationSwitches`, `notificationTemplates`, `messageOutbox`, `heldOfferSms`, `countryTimeZones`, `promotionalSmsHours`, `countryHolidays`, `promotionalSmsCounts`                                                                                                                                                         | Audit, notification settings, MSG91 adapter                                                                                                                |
| Media and settings       | `mediaAssets`, `mediaRoles`, `mediaProfiles`, `mediaFolders`, `mediaFavourites`, `mediaShareLinks`, `mediaZips`, `emailPictures`, `storageReservations`, `contentBlocks`, `siteSettings`, `languages`, `countriesNotOffered`                                                                                                                                                                  | Media library, banners, YouTube settings, Languages                                                                                                        |
| Legal pages and layouts  | `legalPages`, `legalPageRevisions`, `builderPages`, `pageLayouts`, `pageLayoutRevisions`, `savedBlocks`, `previewCodes`, `criticalCssAnswers`                                                                                                                                                                                                                                                 | Admin › Pages and the Page Builder; one-minute preview codes; the critical CSS every shop copy shares                                                      |
| Content                  | `faqEntries`, `productQuestions`, `reviews`, `ratingAggregates`                                                                                                                                                                                                                                                                                                                               | FAQ, questions and reviews                                                                                                                                 |
| Inventory                | `inventoryLedger`, `inventoryCostLayers`, `locationStock`, `stockTransfers`, `stockHolds`, `stockAdjustments`, `stockCounts`, `openingStocks`, `inventorySettings`                                                                                                                                                                                                                            | Purchases and stock, and transfers between locations                                                                                                       |
| Purchasing               | `suppliers`, `supplierItemCodes`, `purchaseOrders`, `purchaseInvoices`, `supplierBillKeys`, `supplierPayments`, `purchaseReturns`, `supplierReturnNotes`, `partyOpenings`, `sequences`, `issuedNumbers`, `paperBooks`, `paperLeaves`, `shopDetails`                                                                                                                                           | Purchases and stock screens and document numbering                                                                                                         |
| Search                   | `searchQueryAggregates`, `searchDictionary`, `searchOutbox`, `searchRequestLists`, `searchChecks`                                                                                                                                                                                                                                                                                             | Search totals, admin search words and index upkeep                                                                                                         |
| Insights                 | `analyticsDailyAggregates`, `insightOrderChanges`, `insightSettings`, `insightNotes`, `insightCharts`, `insightBoards`, `postalPlaces`                                                                                                                                                                                                                                                        | Business Insights                                                                                                                                          |
| Blog                     | `blogPosts`, `blogCategories`, `blogTags`                                                                                                                                                                                                                                                                                                                                                     | Admin blog screens and the shop's blog                                                                                                                     |
| Events                   | `shopEvents`                                                                                                                                                                                                                                                                                                                                                                                  | Launch and sale events and their sale prices                                                                                                               |
| Stores                   | `storeLocations`                                                                                                                                                                                                                                                                                                                                                                              | Settings › Stores and Contact Us                                                                                                                           |
| Mailboxes                | `mailboxes`, `mailboxAccess`, `contactMessages`, `mailboxOutbox`, `savedReplies`                                                                                                                                                                                                                                                                                                              | Settings › Mailboxes, the admin inbox and Contact Us                                                                                                       |
| Shipping                 | `shippingRuleSets`, `shippingRuleSetVersions`, `shippingExceptions`, `shippingProviderConfigs`                                                                                                                                                                                                                                                                                                | Shipping rule sets, where they apply, and zone settings                                                                                                    |
| Company and locations    | `companyProfile`, `gstRegistrations`, `featureSwitches`, `locations`, `adminUserLocations`, `documentFormats`, `documentSignatures`, `locationVersions`, `documentIssuers`                                                                                                                                                                                                                    | Settings › Company, Registrations, Features, Locations and Document formats                                                                                |
| Books                    | `accountGroups`, `ledgers`, `journalVouchers`, `journalLines`, `periodLocks`, `oldDaySignOffs`, `documentLocks`, `voucherDrafts`, `ledgerSettings`, `accountsTemplates`, `templateInstalls`, `yearCloses`, `booksImports`, `reportDefinitions`, `fixedAssets`, `recurringEntries`, `expenseBills`, `billParcels`, `deliveryListColumns`, `selfInvoices`, `paymentVouchers`, `issuedDocuments` | The accounts screens                                                                                                                                       |
| Tax documents            | `taxInvoices`, `orderReturns`, `creditNotes`, `debitNotes`, `refundVouchers`, `gstReturns`, `gstReturnDrafts`, `gstr2bImports`, `gstAnnualNotes`, `edocSettings`, `eDocuments`, `edocCalls`, `edocKeys`, `govCorrections`, `edocSessions`                                                                                                                                                     | Invoices, returns, GST returns, government corrections and e-documents                                                                                     |
| Banking and cash         | `bankAccounts`, `bankLayouts`, `bankLines`, `bankImports`, `bankMatchRules`, `settlements`, `feeInvoices`, `cashSettings`, `cashBoxes`, `cashSheets`, `cashSheetLines`, `cashMoveRequests`, `cashTurns`, `pettyExpenses`, `expenseClaims`, `tdsDeductions`, `tdsChallans`, `tdsFilings`, `tdsReceivables`                                                                                     | Banks, cash and TDS screens                                                                                                                                |
| Payroll                  | `employees`, `payrollAttendance`, `attendanceDays`, `attendancePenalties`, `attendanceCalendar`, `payrollRuns`, `payrollRules`, `wageNotices`, `salaryTemplates`, `incrementPlans`, `statutoryFilings`, `statutoryPayments`, `payrollAdvances`, `commissionRuleSets`, `commissionRuleSetVersions`, `commissionSettings`, `commissionExceptions`, `commissionEntries`                          | Payroll screens and salesman commission                                                                                                                    |
| Release machinery        | `releaseMigrations`, `releaseMarkers`                                                                                                                                                                                                                                                                                                                                                         | The release-steps runner                                                                                                                                   |
| Shared by every copy     | `jobLeases`, `jobRuns`, `changeSignals`, `serverWatches`, `sharedCertificates`, `onceKeys`                                                                                                                                                                                                                                                                                                    | Timed jobs and locks, change signals, the servers' health watchers and the shared public certificate ([Many copies of the API](../backend/many-copies.md)) |
| Wishlist                 | `wishlistItems`                                                                                                                                                                                                                                                                                                                                                                               | A signed-in customer's saved products                                                                                                                      |

The accounts families (company and locations, books, tax documents, banking and cash, payroll) are stored as loose documents: the schema names only the id, the unique keys and the fields that indexes use, and the contracts in `packages/contracts/src` give each document its shape on the way out.

### Declared collection names

Every schema passes an explicit `collection` option. `packages/adapters-db-mongo/src/collection-names.ts` is the single declaration, checked by `test/collection-names.test.ts`. The test fails when a model's physical name differs from its declared name, and when a collection with a model has no node on [Schema Nebula](./schema-nebula). Collections that are machinery rather than shop data (rate limits, pending signups and contact changes, account messages waiting to be sent, search queue and checks, the order changes Insights has still to work out, the turns steps take, the once-only keys of done saves, the keys of supplier papers already in the books and what is used of each supplier credit note, release records, upload reservations, the Undo Send queue and the count of wrong gift card codes) are listed as runtime-only and have no node. `pnpm mongo:align-collections` moves data from inferred names to declared names. It is idempotent, refuses to merge when both names hold data, and never runs at startup.

The sandbox's outbox (`sandboxOutbox`) has no model. It exists only in a sandbox database, whose name ends in `_sandbox`, and `MongoSandboxStore` (`repositories/sandbox-store.ts`) checks that name before every outbox write, export or restore, so it can never touch the shop's database.

## Repository pattern

```text
find/read → lean document → mapper → contract-shaped value
save/upsert → strip public id → findByIdAndUpdate($set) → mapper
```

- `AuthIdentityRepository` is the only provider-link writer.
- Repositories that write inside a unit of work accept an optional transaction context and join its session. See [Transactions](./transactions-and-generation).
- The accounts repositories (ledger, cash, banks, payroll, returns, wallet and the rest) read and write loose documents shaped by the contracts.
- Signup repositories join one ambient transaction for the customer, credential and provider identity.
- Contact confirmation joins proof consumption, the identifier write and the audit record.

## Query behaviour

- Product listing supports category, tag (never with the public audience), status, search, pagination and newest-first sorting, with a `CatalogAudience` that defaults to public. Public reads resolve to `live`, and public callers cannot widen the filter. A page's product row by tag asks with the admin audience for live products the shop shows, and the answer leaves the tags out.
- The category tree returns a flat sort by depth and display order. Consumers rebuild the hierarchy. A step that writes from the tree passes its transaction context and reads inside itself; without one the read never joins a step, since caches read the tree too.
- Active promotions use a start and end window with priority sorting.
- Credential lookups explicitly request hidden hashes, and public mapping returns none of them.
- Customer email and phone unique-index races become `DuplicateIdentifierError`.
- Customer address writes use one MongoDB statement, so concurrent edits cannot lose data.
- Session, challenge and token repositories select hidden hashes only inside verification paths.
- Order listing is scoped by `userId`.
- The admin order list and its counts keep only orders that go from a location the reader may see, whether the order's main location or a line's own, and orders with no location yet; a reader who has every location sees them all, and a reader with no location sees none.
- A voucher's idempotency key is unique, so the same posting cannot be written twice.
- Ledger reads by account, location or GSTIN use `journalLines`, one row per voucher line, not the voucher documents.

## Inventory rules

Stock lives on variants, and `locationStock` splits it by location (`_id` is `<variantId>:<locationId>`). `applyDelta` moves stock with one conditional update, so two writers cannot both spend the same units, and a decrease that would go below zero is refused unless the variant is untracked or allows backorder. Each move appends a ledger row with its `balanceAfter`. The ledger has no update path: a mistake is corrected with a new row. `stockHolds` keeps pieces held back with a reason and a status, and `stockTransfers` records moves between locations.

A manual adjustment needs a reason code, and `other` also needs a note. FIFO cost layers are consumed oldest first, and a sale with too few costed units fails rather than costing the rest at zero. Cost data is never customer-facing.

## Index rules

| Collection                                    | Rule                                                                                                                                                                                                                                                                |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `customers`                                   | Email and phone are unique among statuses other than `deleted`. A soft delete keeps the previous status in `statusBeforeDelete` and the time in `deletedAt`                                                                                                         |
| `adminUserRoleAssignments`                    | One active row per operator and role. A revoked role can be granted again                                                                                                                                                                                           |
| `otpChallenges`                               | One unconsumed challenge per identifier and purpose                                                                                                                                                                                                                 |
| `adminInvites`                                | One open invite per address. Accepted invites have no TTL and stay as records                                                                                                                                                                                       |
| `categoryPlacements`                          | A joined `pathKey` is unique, and each category has one canonical placement                                                                                                                                                                                         |
| `reviews`                                     | One review per product, customer and order                                                                                                                                                                                                                          |
| `messageOutbox`                               | One row per idempotency key                                                                                                                                                                                                                                         |
| `blogPosts`, `blogCategories`, `blogTags`     | The address (`slug`) is unique                                                                                                                                                                                                                                      |
| `mailboxes`                                   | One row per mailbox address                                                                                                                                                                                                                                         |
| `wishlistItems`                               | The id is `customerId:productId`, so saving twice is one row                                                                                                                                                                                                        |
| `contactMessages`                             | A TTL index deletes each message twelve months after it arrives                                                                                                                                                                                                     |
| `pendingAccountMessages`                      | One row per sign-in code or reset link asked for and not sent yet, the address sealed; deleted once sent, and by a TTL index once its time for sending is over                                                                                                      |
| `waitingMessages`                             | One row per message or image-worker job that follows a change and waits: ids, or names of files that go, never a text; written in the change's own transaction. A message is deleted once sent, or by a TTL index after 3 days; a job by the worker once it is done |
| `mailboxOutbox`                               | One row per queued Inbox message or purchase order email, claimed in one atomic step; a TTL index deletes each row seven days after it was written                                                                                                                  |
| `searchOutbox`                                | One row per product waiting for a search refresh, with a mark while the sets holding it wait after a stock move. A TTL index deletes finished rows after 14 days, so a new index can replay recent changes                                                          |
| `searchRequestLists`                          | The product ids of one ask that reaches more than 500 products, 5,000 to a row; the worker turns them into `searchOutbox` rows and deletes the list                                                                                                                 |
| `searchChecks`                                | A TTL index deletes each nightly check run after 90 days                                                                                                                                                                                                            |
| `attributeChanges`                            | One row per saved change of an attribute that products have yet to follow, with the last product that has; written in the attribute's own transaction and deleted after the last part. Indexed by attribute and order                                               |
| `insightOrderChanges`                         | One row per change of an order's money or goods, or of its category's place, added in the change's own transaction and deleted by the Insights refresh that works the order out again; indexed by order                                                             |
| `journalVouchers`                             | A repeated idempotency key is refused. A reversal is found by the voucher it reverses, and a voucher by its source document                                                                                                                                         |
| `journalLines`                                | Indexed by ledger, GSTIN and location with the date, and by voucher                                                                                                                                                                                                 |
| `ledgers`, `accountGroups`                    | A system key is unique where it is set                                                                                                                                                                                                                              |
| `taxInvoices`                                 | A number is unique within its GSTIN, a shipment has at most one invoice, and an order line has at most one issued invoice                                                                                                                                           |
| `stockOutNotes`                               | One open note per order and place                                                                                                                                                                                                                                   |
| `creditNotes`, `debitNotes`                   | A number is unique within its GSTIN once issued. A draft credit note has no number                                                                                                                                                                                  |
| `refundVouchers`                              | One per payment and refund event, and the number is unique within its GST registration                                                                                                                                                                              |
| `eDocuments`                                  | At most one active e-invoice or e-way bill of each kind per document                                                                                                                                                                                                |
| `selfInvoices`, `paymentVouchers`             | A number is unique within its GST registration once issued. A payment voucher is unique per supplier payment                                                                                                                                                        |
| `cashSheets`                                  | One sheet per box and day, and at most one open sheet per box                                                                                                                                                                                                       |
| `cashTurns`                                   | One short row per [turn](../maintenance/any-number-of-copies.md#turns) steps take one after the other, raised in the step's own transaction; a TTL index removes a day's row a week later                                                                           |
| `cashSheetLines`                              | One line per voucher and box                                                                                                                                                                                                                                        |
| `bankLines`                                   | One row per bank account and key                                                                                                                                                                                                                                    |
| `feeInvoices`                                 | One per payment method and month                                                                                                                                                                                                                                    |
| `paymentDisputes`                             | One per gateway and case                                                                                                                                                                                                                                            |
| `paypalRefunds`                               | One per PayPal transaction, and one per document settled                                                                                                                                                                                                            |
| `walletEntries`                               | One per document and kind (`key`), so a retry never moves a wallet twice                                                                                                                                                                                            |
| `marketingConsents`, `marketingConsentEvents` | One consent record per customer and one per guest email; one history row per request                                                                                                                                                                                |
| `adminUserExtraPermissions`, `adminUsers`     | One live extra permission per person and permission; one account per staff ID                                                                                                                                                                                       |
| `heldOfferSms`                                | One held offer SMS per send key                                                                                                                                                                                                                                     |
| `promotionalSmsCounts`                        | One row per mobile number (its hash is the `_id`), read and written in one step                                                                                                                                                                                     |
| `locations`, `gstRegistrations`               | The location's short code and the registration's GSTIN are unique                                                                                                                                                                                                   |
| `stockTransfers`                              | The number is unique                                                                                                                                                                                                                                                |
| `paymentMethods`                              | A system key is unique where it is set                                                                                                                                                                                                                              |
| `documentFormats`                             | One active format per document type                                                                                                                                                                                                                                 |
| `onceKeys`                                    | One row per person, route and form key, written in the step of the record the save adds, so a save sent twice adds one record; a TTL index removes it seven days later                                                                                              |
| `supplierBillKeys`                            | One row per key a supplier paper holds (supplier, number and year), so the same paper is refused on whichever screen it is typed                                                                                                                                    |
| `supplierReturnNotes`                         | One row per supplier credit note that settles purchase returns: its total and how much of it is used                                                                                                                                                                |
| `countryTimeZones`                            | One row per country, by its ISO code                                                                                                                                                                                                                                |
| `promotionalSmsHours`                         | One row per dated entry of the sending hours, by its own key                                                                                                                                                                                                        |
| `countryHolidays`                             | The id is `country:date`, so a holiday is listed once; indexed by country and date                                                                                                                                                                                  |

Every "once per" rule (one invoice per shipment, one refund voucher per payment and the rest) is a unique index listed in `packages/adapters-db-mongo/src/once-per.ts`.

### Partial indexes and the lookups they answer

Many unique keys hold only the documents where the key is a text, such as an order's request key. MongoDB uses a partial index for a query only when it can tell from the query that every match lies in the index. Two rules follow:

- **The filter is `IS_TEXT`** (`packages/adapters-db-mongo/src/models/is-text.ts`), which reads "from the empty text on". A lookup by a text then uses the index. A filter by the type (`$type: 'string'`) holds the same documents, but a plain lookup reads the whole collection past it.
- **A filter with a second condition is repeated in the query.** A customer's email and phone are unique among the statuses that hold them, so the lookups name those statuses with `$in`. "Not deleted" finds the same customers by reading every one of them.

`test/lookups-use-their-index.persistence.test.ts` fills every collection, sends each lookup through its repository and asks MongoDB how many documents it read. Add a new lookup by a key there.

Sessions expire on their absolute limit. Audit logs, consent events, the stock ledger and the books have no TTL.

## Mapper boundary

Mappers translate:

- Mongo `_id` to public `id`, or to `code` for currencies.
- Mongoose `Date` to ISO strings.
- Adapter documents to contract-shaped objects, without secret hashes.

Nested `Mixed` fields are cast, not parsed. Values are often returned as broad public contracts rather than operation-specific responses.

## Connection behaviour

`buildMongoConfig` accepts a pre-encoded `MONGODB_URI`, which must include `replicaSet=rs0`, or assembles a URI from `MONGODB_HOST` and `MONGODB_PORT` (or the seed list `MONGODB_HOSTS`), `MONGODB_REPLICA_SET` and `MONGODB_DB_NAME`. Credentials are percent-encoded at runtime. With one member the query string is `replicaSet=rs0&directConnection=true&retryWrites=true&retryReads=true&w=majority&serverSelectionTimeoutMS=30000`. With `MONGODB_HOSTS` listing more than one member (`host:port,host:port`, `[ipv6]:port` too), every member is named as a seed and `directConnection` is left out, so the driver finds the primary and follows a new one after an election; a seed list of one member is the same as one host. Reads stay on the primary; server selection waits up to 30 seconds, longer than an election. Local development runs without authentication unless `MONGO_AUTH=on` is set in `docker/mongo/.env`, which starts the container with logins, a replica-set keyfile and an administrator. Deployed profiles set both username and password; setting only one is rejected. The test login `saha_textile_tests` can open only a database whose name ends in `_it`, `_e2e` or `_test`, so a run that forgets `MONGODB_DB_NAME` cannot reach the working database.

```text
Local: Docker Desktop → MongoDB 9.0.4 single-node replica set (rs0)
Deployed: private Docker network → MongoDB 9.0.4 replica set (rs0), one member, or three on three servers
```

### Local replica-set lifecycle

Run these from the repository root:

| Command             | Effect                                                           |
| ------------------- | ---------------------------------------------------------------- |
| `pnpm mongo:up`     | Start `rs0` and wait until healthy (`rs.initiate` is idempotent) |
| `pnpm mongo:status` | Show Compose state and replica-set status                        |
| `pnpm mongo:down`   | Stop the container and keep the data volume                      |
| `pnpm mongo:wipe`   | Stop and delete the data volume (destructive)                    |

The definition is in `docker/mongo/docker-compose.yml`. The default host port is `27017`. A `MONGO_HOST_PORT` override in a gitignored `docker/mongo/.env` moves only the host-side port. The host connection string is `mongodb://127.0.0.1:27017/saha_textile_local?replicaSet=rs0&directConnection=true`.

## Seed and migration tools

| Command (in `@saha-textile/adapters-db-mongo`) | Effect                                                                                                                                                       |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `seed`                                         | Base categories, currencies, a promotion and 70 sample customers                                                                                             |
| `seed:demo-catalogue`                          | The demo catalogue, placements, variants, templates and old addresses. Refuses a database whose name lacks `local` and is not a throwaway `_e2e` database    |
| `seed:showcase-catalogue`                      | The 1,000-product showcase catalogue, replacing the demo products by id. Refuses a database without `local` in its name. Rebuild the search index afterwards |
| `seed:system-roles`                            | System roles. Run after adding a permission                                                                                                                  |
| `reconcile:indexes`                            | Bring database indexes in line with the models. Drops any index a model does not declare, and has a dry run                                                  |
| `align:collections`                            | Move data to declared collection names                                                                                                                       |
| `split:admin-users`                            | Move operators out of `customers` and rewrite their ids                                                                                                      |
| `extract:credentials`                          | Move embedded hashes into the credential collections                                                                                                         |
| `rename:admin-user-permissions`                | Rewrite retired permission codes in stored grants                                                                                                            |
| `migrate:french-to-bengali`                    | Count stored French text and addresses; with `-- --write`, fill Bengali and remove French. See [Languages and Bengali text](/maintenance/languages)          |
| `category:places`                              | Put the line of parents right for categories under a moved one, as release step `0149` does. `-- --dry-run` names what would change and writes nothing       |
| `ratings:recompute`                            | Recompute every product's rating from its approved reviews. Safe to re-run; rebuild the search index afterwards                                              |
| `align:filter-values`                          | Local only: make the showcase catalogue's filter values agree with product titles and attribute lists                                                        |

Old-address rows are in `src/seed/legacy-addresses.ts`. The seed writes only approved rows, and an unapproved row fails the seed. The first administrator is created by a [separate command](/api/route-inventory#admin-authentication-routes), not by seed data.

### Release migrations

`src/migrations` also holds data migrations that the release-steps runner (`apps/api/src/release-steps.ts`) applies in order on every release, after the system roles and the database indexes. Each migration has an id, a half (`expand` or `contract`) and a result, and the runner records it once in `releaseMigrations`, so running a release twice changes nothing. `releaseMarkers` holds facts a release remembers, such as the last search version built and the map version whose postal places are loaded (`postal-places:<version>`).

## Integration tests

Integration suites connect to `rs0` and cover repositories, transactions, identity and authority persistence, catalogue structure, inventory, media, governance, content, and the accounts families. They run only when `RUN_DB_IT=1` and MongoDB configuration is present. They do not start the replica set, so run `pnpm mongo:up` first.

## Model review checklist

For every model, verify:

1. Domain ownership and retention.
2. Field types, nullability and defaults.
3. Nested schemas instead of unjustified `Mixed`.
4. Unique, compound, partial and TTL indexes.
5. Concurrency and version strategy.
6. Sensitive-field selection and encryption.
7. Domain and response mapping.
8. Transaction participation.
9. Migration history and compatibility.
10. Backup, restore, archive and erasure behaviour.
11. Generated catalogue output and sanitized examples.
12. Tests against the real replica set.

## What MongoDB is authoritative for

MongoDB is authoritative for durable platform facts. Meilisearch is a derived index. Browser caches are a convenience. Spaces stores media objects. Provider systems report external facts, which are verified and reconciled into platform records.
