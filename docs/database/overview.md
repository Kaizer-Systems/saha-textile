---
title: Database overview
description: How MongoDB is used, what the adapter holds, and where to find database documentation.
status: implemented
audience: [beginner, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - packages/adapters-db-mongo/src
    - packages/contracts/src
    - docker/mongo/docker-compose.yml
    - packages/adapters-db-mongo/src/collection-names.ts
    - packages/adapters-db-mongo/scripts/generate-catalogue.ts
    - docs/_data/portal-manifest.json
    - docs/_data/instruments/schema-nebula.json
---

# Database overview

MongoDB is the platform's system of record. It runs as a self-hosted Docker replica set named `rs0`, so that multi-document transactions are available: one member locally and by default when deployed, three members on three servers when the server layout lists them ([Mongo adapter map](./current-adapter-map#connection-behaviour)).

Applications reach MongoDB only through `packages/adapters-db-mongo`, which implements the repository ports in `packages/core-domain`. This section is for developers who add or change a collection, an index, a repository or a migration, and for anyone who needs to find where a record is kept.

## Pages in this section

| Page                                                                  | What it answers                                                                                       |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| [Mongo adapter map](./current-adapter-map)                            | Where the models, repositories, mappers and seed tools are, and which commands run the local database |
| [Transactions and generated catalogue](./transactions-and-generation) | How atomic writes work, how a migration is written, and how the database catalogue is generated       |
| [Storefront data and search](./storefront-cutover)                    | How the shop's catalogue data, search, old addresses, stock alerts and product relations fit together |
| [Schema Nebula](./schema-nebula)                                      | Which collections exist or are planned, and how they relate, as an interactive map                    |

The [MongoDB catalogue](/tools/database-catalogue) is the generated reference: fields, links, indexes and routes for every collection.

## What the adapter holds

The adapter defines a model for every collection below. [Mongo adapter map](./current-adapter-map) lists each collection by name.

- Catalogue: categories, placements, facets, attributes, products, product tags, variants, bundles and their price methods, relations, drafts, redirects, SEO routes, add-on templates, and the changes of attributes that products have yet to follow.
- Commerce: carts, orders, stock-out notes, promotions, coupons, price zones and currencies.
- Payments and shipments: payments, payment requests and attempts, shipments, payment methods, payment disputes and PayPal refunds.
- Wallet and gift cards: a balance per customer and every entry that moved it; gift cards with their lots, entries, occasions, designs and settings.
- Salesman commission: rule sets and their versions, settings, exceptions and entries.
- Accounts: `customers` and `adminUsers`, as separate populations, with credentials and provider identities.
- Authentication runtime: sessions, challenges, tokens, invites, rate limits, pending signup and contact-change records, and codes and links waiting to be sent.
- Authorization: roles, role assignments, extra permissions and staff ID reservations.
- Governance: audit logs, consent events, consent to offers with its history, terms acceptances, notification settings, communication switches, templates, the message outbox, offer SMS held for the promotional hours, and each country's hours, public holidays, time zones and daily counts.
- Content and media: media assets, roles, profiles, folders and share links, content blocks, site settings, languages, countries we don't offer, FAQ, questions, reviews and rating aggregates.
- Legal pages and the Page Builder: pages, revisions, layouts and saved blocks.
- Inventory and purchasing: the stock ledger, FIFO cost layers, stock by location, transfers, holds, adjustments, counts, suppliers, purchase orders, invoices, returns and document number counters.
- Merchandising: waiting stock alerts, the sent ones kept for the demand count, and weekly insight sets.
- Search: search totals, the admin's search words, the change queue and the nightly check runs.
- Insights: daily aggregates by grain (including `sales` and `returns`), the settings, day notes, saved charts and boards of Business Insights, and the postal places (postal codes and cities with their State and position) that the order globe reads.
- Blog, events, stores and mail: posts, categories and tags; launch and sale events; store locations; connected mailboxes, access lists, saved replies and Contact Us messages.
- Company and locations: the company profile, GST registrations, feature switches, locations and their versions, document formats and signatures, and each issued document's seller details.
- Books: the chart of accounts, vouchers and their lines, locks, drafts, templates, year closes, imports, saved reports, fixed assets, recurring entries, expense bills, self-invoices, payment vouchers and government corrections.
- Tax documents: tax invoices, returns, credit and debit notes, refund vouchers, GST return drafts and filings, and e-invoice and e-way bill records.
- Banking and cash: bank accounts, statements, match rules, settlements, fee invoices, cash boxes and sheets, petty expenses, claims and TDS.
- Payroll: employees, attendance, penalties, calendars, runs, rules, salary templates, increments, filings and advances.
- Release machinery: the record of data migrations that ran and facts a release remembers.
- Shared by every copy: timed-job leases and run records, change signals, the servers' health watches, the shared public certificate, the shop's critical CSS answers, e-document sign-ins and the register of issued document numbers.
- Wishlist: each signed-in customer's saved products.

## Generated catalogue

The catalogue generator imports model metadata without opening a database connection. It describes every collection a model writes to: its fields, defaults, enums and select rules, the collections its id fields point at, its indexes in plain words, the API routes and jobs that use it, and, read from the code history, the fields added, removed or changed since the last release. Fields that are excluded by default, such as hashes and tokens, are named but left out of the example document. The build stops and names any collection without a description or a place on the map, and any id field it cannot place. Do not copy field tables by hand; see [Database catalogue](/tools/database-catalogue).

## Storage enums

Enum values in Mongoose schemas derive from shared contract and domain option sets, not copied lists. Deliberate storage-only differences are documented beside their models.

## Limitations

- Schema Nebula shows 16 planned stars: tax rules, exchange-rate history, gateway configuration and analytics events among them. Returns and refunds are stored in `orderReturns`, `creditNotes` and `refundVouchers`, so the planned `returns` and `refunds` stars have no model under those names. `searchOutbox` has a model but stays on the map as planned, because the map keeps runtime machinery out of its solid stars.
- Some models use `Mixed` nested fields, which the catalogue flags as having no fixed shape. The accounts families are loose documents, so the catalogue lists only the few fields their schemas declare.
- MongoDB integration tests run only with `RUN_DB_IT=1`. `pnpm coverage`, which CI runs, sets it. In a working copy (git worktree) it stops for a workspace with database tests until `MONGODB_HOST` and `MONGODB_PORT` name a test server, because it would otherwise run on the main folder's own.
- Backups run nightly, and before each production deploy, so a total disk loss can lose up to a day of orders. A restore replaces the whole shop database. See [Deploy and recovery](/deployment/deploy-and-recovery#backups).

## Where to go next

- [Contracts, validation, and serialization](../backend/contracts-and-validation): how persistence, request, domain and response shapes differ.
- [Core domain, pricing, and ports](../backend/core-domain-and-ports): the repository ports the adapter implements.
- [Backups and restore](/operations/backups-and-restore): how the database is backed up and brought back.
- [Reference overview](../reference/overview): the other look-up pages.
