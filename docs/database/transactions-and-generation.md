---
title: Transactions and Generated Catalogue
wide: true
description: How atomic writes work, and how the database catalogue is generated.
status: implemented
audience: [beginner, backend, operator]
last_verified: '2026-12-23'
source_of_truth:
    - packages/adapters-db-mongo/src
    - packages/adapters-db-mongo/scripts/generate-catalogue.ts
    - packages/adapters-db-mongo/scripts/catalogue
    - packages/adapters-db-mongo/catalogue
    - packages/adapters-db-mongo/src/transaction-manager.ts
    - packages/adapters-db-mongo/test/transaction.test.ts
    - packages/adapters-db-mongo/test/order-cart-transaction.test.ts
    - packages/core-domain/src/ports/transaction-manager.port.ts
    - apps/api/src/infra/persistence.module.ts
    - apps/api/src/orders/orders.service.ts
    - docker/mongo/docker-compose.yml
    - scripts/mongo-up.sh
    - apps/api/src/orders-setup/document-numbers.service.ts
    - apps/api/src/shop-checkout/shop-checkout.service.ts
    - apps/api/src/ledger/ledger.service.ts
    - apps/api/src/returns/returns.service.ts
    - packages/adapters-db-mongo/src/repositories/orders-build.repository.ts
    - packages/core-domain/src/ports/purchasing.repository.ts
---

# Transactions and generated catalogue

This page explains how the platform performs atomic writes and how the database catalogue is generated.

## Why a replica set is required

A standalone MongoDB process does not provide multi-document transactions. Local and deployed environments use the same single-node replica set, `rs0`, so transaction code runs the same way everywhere.

A single-node replica set provides transactions, not high availability. Backups and restore drills are still needed.

## How transactions work

`TransactionManagerPort` describes an atomic unit of work without exposing a Mongoose `ClientSession`. `MongoTransactionManager` implements it with `withTransaction(work)`. Nested calls join the outer session through `AsyncLocalStorage`. The driver's own retry loop handles transient errors, so `work` may run more than once and must repeat safely in memory. An error thrown inside aborts the transaction and reaches the caller unchanged.

```mermaid
sequenceDiagram
    participant UseCase
    participant UoW as TransactionManagerPort
    participant Session as Mongo session
    participant Repos as Session-aware repositories

    UseCase->>UoW: withTransaction(work)
    UoW->>Session: withTransaction
    Session->>Repos: order/payment/inventory/cart/audit writes
    alt all succeed
        Session-->>UoW: commit
        UoW-->>UseCase: result
    else any fail
        Session-->>UoW: abort
        UoW-->>UseCase: translated failure
    end
```

## Transactional workflows

Each workflow below opens one unit of work, and every record named commits or rolls back together.

| Workflow                                  | Records that commit together                                                                |
| ----------------------------------------- | ------------------------------------------------------------------------------------------- |
| Signup finalisation                       | Customer, password credential, provider identity                                            |
| Contact-change confirmation               | Proof consumption, identifier change, audit record                                          |
| Customer soft delete and restore          | Status change, provider release, audit record                                               |
| Admin invite                              | Invite, audit record                                                                        |
| Product save and discontinuation          | Product, variants, redirect for a changed address                                           |
| Review moderation and edit                | Review decision, product rating aggregate                                                   |
| Shop order placement                      | Order number, stock reservation, the order, the wallet spend and the order's updated totals |
| Order creation by the older order route   | Order save, cart removal                                                                    |
| Credit notes, returns and refund vouchers | Document number, stock put back, books voucher, the order's account and the document itself |
| Payment disputes                          | The dispute, its books voucher, the wallet hold and the note on the order                   |
| Posting a voucher by hand                 | The voucher with its lines, and deletion of the draft it was posted from                    |
| Stock transfers                           | Document number, the transfer, its log entry and the stock and voucher steps of each stage  |

Admin orders, payments and payment requests, the wallet, PayPal refunds, cash, banks, TDS, GST set-off, year close, self-invoices, expense bills, fixed assets, counter sales, payroll and purchases follow the same shape. Each opens one unit of work around the document, the counters it uses and, where it posts to the books, its voucher.

The repositories for legal pages, document formats, shipping rule sets and page layouts open their own transaction when a change touches several documents, such as making one version active and ending the previous one.

Do not wrap external network calls inside a database transaction. Use durable state, provider idempotency and reconciliation around the local changes.

## Transaction rules

- Keep the callback bounded and deterministic.
- Do not run parallel operations inside a transaction with `Promise.all`. This holds for code called from inside one
  too: every adapter joins the transaction of the async call stack (`sessionFrom()` falls back to it), so a
  `Promise.all` in a helper puts two operations on the transaction's session. MongoDB refuses two operations sent at
  once as a transaction's first work (`ConflictingOperationInProgress`, or "Only servers in a sharded cluster can start
  a new transaction at the active transaction number"); later ones it happens to queue, which the driver does not
  promise. Await database calls one after the other there. `apps/api/test/transaction-session-replica-set.test.ts`
  checks the set-off, its reversal and the wallet hold on the replica set, and
  `apps/api/test/no-parallel-session-operations.test.ts` reads every source file of apps/api and packages/* and fails,
  with the file and line, on a `Promise.all` or `Promise.allSettled` inside a `withTransaction` / `inTransaction`
  callback, inside a function given a transaction context, or over `sessionFrom()`. A place whose branches provably
  never reach the session is listed there with its reason.
- Join through the ambient session when a port exposes no transaction context. Pass the opaque context only through ports that declare it. Never leak a Mongoose session into core.
- Reserve idempotency and correlation data before unsafe retries.
- Treat an unknown commit result as a reconciliation problem.
- Test rollback after every participating write.
- Do not delete accounting or order history to keep numbering gapless. Cancel or void it with an audit state.

## Document numbering

Document numbers come from `DocumentNumbersService`, the one allocator. Nothing else hands out a count: purchase orders, purchase entries, opening stock and stock counts take their numbers from it too. The format of each series is kept in the `orders.numbering` site setting.

- A caller names the document type and gives the document's own date. The date is required. An instant is read as its India day. The date decides the year in the number, so a paper dated 31 March and made on 1 April still takes the old year.
- The scope is fixed by the document type, never chosen by the caller, in one table: core `PAPER_KINDS` (`packages/core-domain/src/orders/numbering.ts`). A GST paper (tax invoice, credit note, debit note, delivery challan, receipt voucher, refund voucher, payment voucher, self-invoice) is counted by each GST registration for itself, and the caller must name the registration. Every other series is counted for the company, among them the money receipt (`MR`), the supplier payment (`SP`) and the purchase return note (`PR`). A company with no GST registration counts a registration series for itself. Moving a paper between "GST paper" and "ordinary" is a change of its one entry in that table (with a release step that raises the counters it moves to, when the series has already issued in the year): the scope, the year, the 16-character check and the allocator's typed call all read it. Which vouchers are GST papers is open with the chartered accountant; whoever numbers a voucher (`VOUCHER_TYPES`) names its GST registration whichever way the table counts it, so a move changes no caller.
- A paper has one date: the date it prints as its date is the date that decides the year of its number. Which day that is, is the paper's `date` entry in the same table (`PAPER_KINDS`): `own`, the document's own date (a tax invoice, a credit or debit note, a delivery challan, a self-invoice, a journal, a bill), or `issued`, the India day the paper is issued (a receipt voucher, a refund voucher, a payment voucher, a money receipt, a supplier payment; rules 50 to 52 ask for the date of issue). Every caller hands the allocator the document's own date, for a money paper the day the money was received or paid as typed, and the allocator applies the table (`paperDay`), so changing a paper's date is a change of its one entry. A receipt or a payment entered later than the money moved prints the day it is issued, with "received on" or "paid on" beside it (`moneyMovedDay`). The CA is asked to confirm this in round 4.
- A parcel's delivery challan is dated the day the parcel left, which the server keeps between the order's day and today, and never before the tax invoice whose pieces it carries; a supplementary invoice is dated the day it is made. A shipped day typed earlier than the invoice therefore cannot back-date either paper or its number's year. A business set-off's journal is dated and numbered by the day typed for it, which is refused when it is after today (`setoff_on_after_today`).
- The year also follows the type, by the same table. GST papers follow GST's financial year, read from the rule set RS-YEARS (`gst_financial_year_start`). Every other paper follows the company's books year (Settings › Company, "Financial year starts in"). No month is written in code. A year that starts in January prints as two digits (`JV/26/000001`).
- `sequences` holds one counter per series, scope and year. Its `_id` is `<series>:<year>`, with `@<gstRegistrationId>` after the series for a registration's counter (`DC@<id>:2026-27`). The year is `all` for a series that never restarts.
- `issuedNumbers` is the register of issued numbers. `NumberAllocatorPort.issue` takes the next count and writes the number's line (series, scope, year, count, the number as printed, the document's date, the record it is on, who and when) in the caller's transaction. A document that is refused or fails keeps neither, and the next document takes the same number. The allocator refuses to run outside a transaction.
- The register has one unique key: series, scope, year and count (listed in `once-per.ts`). A line's `_id` is the printed number within its series and scope, so a printed number is also given once. This guards every series in one place. A delivery challan number is kept inside an order's parcel list, on a transfer and on a purchase return, where separate indexes could not see a repeat.
- A counter never hands out a count at or below the highest count the register holds for it. A counter that was moved back or lost carries on above the last number issued.
- `peek` shows the next number without taking it.
- The first number a series issues locks its format. A saved numbering record that cannot be read refuses the number. The defaults are never printed in its place.
- A format whose count restarts each year must carry the year in the number, or next year would print this year's numbers again. This is our rule: rule 46(b) asks only for numbers unique within the financial year. A running order number cannot be set to start at or below a number already printed after the same prefix.
- An opening number is for a go-live in the middle of a year. It is the last number another system issued in a series, for the company or one GST registration, in one year. Ours is the next. `POST /admin/order-settings/numbering/opening-number` sets it once (permission `setting.edit`, Administrator role only). Until the series issues its first number in that year it can be corrected, higher or lower, only over the number its editor read (`replaces`); after the first number it never changes. A series with no opening number starts at 1. Nothing runs on 1 April: a new year's counter starts when its first number is taken.
- Settings › Document numbering reads `GET /admin/order-settings/numbering`: the formats, an example of each, and where every series stands (`standings`: per GST registration for a series registrations count, and for last year, this year and next year as the series names them, the last number issued, the next number, the opening number with who set it and when, and whether the series has started). The next number is the allocator's own (`NumberAllocatorPort.stands`), never worked out by the screen. Saving a format, setting an opening number and the go-live answer are for the Administrator role (`numbering_super_admin_only`, `opening_number_super_admin_only`).
- The go-live question is answered once on that screen: every series starts at 1, or the opening numbers saved are the last numbers the earlier system issued (`POST /admin/order-settings/numbering/opening-confirmed`, refused as `opening_numbers_none_saved` while none is saved). The answer is kept with the formats (`openingConfirmed`: the answer, who, when) and saved over the revision the Administrator read, so a double click saves one. Until it is given, the worklist's **Setup to finish** tab shows a row that opens the screen (`opening_numbers_not_confirmed`).
- The check "the number before this one exists" on a tax invoice's Accounting tab reads the register (`DocumentNumbersService.previousInSeries`): an invoice for stock sent to another GSTIN, kept on its transfer, is in the same series and is not a gap, and the first number after an opening number is the first of the series here.
- Identifiers that are not series keep their own once-only rule, each listed in `once-per.ts`: a parcel number and a payment request number (the order number with `/P1`, `/Q1`, a count of the order's own) are unique within their order (`order_parcel_number`, `order_request_number`, guarded indexes built by release step 0054 once no order holds a number twice); a fixed asset's tag is unique, and a new asset whose tag was taken a moment ago is saved again under the next tag; an ISD invoice number (`ISD<yymm>-<n>`) is given to a recipient once and kept when the month's GSTR-6 is prepared again, never read from the order of the registrations list. The per-location number series choice on Settings › Locations was removed (owner, 23 Dec 2026): nothing read it, and a GST paper's series is each GST registration's own.
- The first save of a settings record (`orders.numbering`, `orders.settings`) is one guarded write, so two first saves at once save one; the other is told the record changed.
- Release step 0053 lists every series saved to start again each year with no year in its number that has already issued a number (audit GL-3); it changes nothing.
- GSTR-1 table 13 (documents issued) is read from the register; which paper is listed in which row is the rule set `RS-GSTR1-DOCS` (see [GST returns](../accounts/gst-returns.md)).
- Delivery challans are one series per GST registration (`DC@<gstRegistrationId>`): order parcels, stock transfers and purchase returns all take their `DC/…` number from it, so none repeats under one GSTIN in a financial year (owner, 23 Dec 2026). A transfer or a purchase return takes the registration its sending location falls under (`GstLocations.registrationIdAt`: its own, else the home registration).
- Debit notes are one series per GST registration too (`DN@<gstRegistrationId>`): a buyer's debit notes only (an extra charge's supplementary invoice, a debit note that undoes a credit note). A purchase return is not in it: it is sent on its own paper, the Purchase return note, in the `PR` series the company counts (owner, 23 Dec 2026, "Their own series"; release step 0048). A return sent before keeps its `DN/…` number and its Debit note print (`PurchaseReturn.paper`). Numbers issued before on the unscoped `DN` and `DC` counters keep their numbers.
- Money papers are numbered by what the money is. A caller of `issue` names the money in place of a type (`{ money: 'order', orderId }`, `{ money: 'counterSale' }`, `{ money: 'reverseChargePayment' }` and the rest) and says where it was taken or paid. One table, core `MONEY_PAPERS`, says which paper each kind takes: money on an order with no issued tax invoice is an advance and takes a receipt voucher (`RC`, s.31(3)(d)); money on an order that has one, at the counter with its bill, on a business's account or paid back after a lost dispute takes a money receipt (`MR`); a payment under reverse charge takes a payment voucher (`PV`, s.31(3)(g)); a payment of a stock bill or an ordinary expense bill and an advance to a supplier take a supplier payment (`SP`). Wallet money, held money and a gift card used on an order take a receipt voucher until the CA answers; that answer moves one entry. `issueMoney` also answers the paper and the registration, which a payment voucher keeps (`paper`, `gstRegistrationId`).
- A GST voucher is counted by the registration of the place the money was taken or paid at, by the one location rule (`GstLocations.registrationIdAt`: its own, else the home registration): for an order, the place it ships from, else the place the money was taken, else the home registration. A refund voucher takes the registration of the receipt voucher it refunds, read from the register by the receipt's number and its payment (`refundRegistration`), else the registration of the order's place. A self-invoice takes the registration its "Received at" location falls under, and its payment voucher the same one.
- A receipt keeps no unique index of its own: one business receipt's number is copied on purpose onto every order payment it settles. The register guards the series. Refund vouchers, payment vouchers and self-invoices keep one number per GST registration (`{ gstRegistrationId, number }`, in `once-per.ts`).
- Release step 0049 moved the vouchers from one company series to a series per registration: it gives earlier vouchers their registration, swaps the indexes (the new one first, the old `number_1` dropped by name) and raises each registration's counter of each moved series, year by year, to the company's counter and to the highest number the register holds for the company, so no number of the year is printed again. It must run before the release that counts vouchers by registration issues its first one.
- Order numbers use `ST-YYMM-NNNNNN` by default: the IST year and month, then random digits. Uniqueness is the order's unique index, and the caller retries on a clash. Sequenced and random-group formats exist too. Parcel, return and payment-request numbers are children of the order number.
- Business periods use India financial-year boundaries in IST. Stored timestamps are UTC.
- Accounting and order history is never deleted to keep numbering gapless. A document is cancelled or voided with an audit state.

## Migration discipline

Every persistent shape or index change should state:

1. The forward schema or index change.
2. The compatibility window for old code and data.
3. Backfill or lazy-upgrade behaviour.
4. Deployment order.
5. A verification query or metric.
6. The rollback or roll-forward plan.
7. Retention and backup impact.
8. The generated catalogue change.

A Mongoose schema edit does not migrate existing documents.

## Generated catalogue

The portal publishes a source-only database reference, the Schema Observatory, at `/database/catalogue/`. The generator finds every Mongoose model the adapter exports, without opening a connection, and describes each collection: its place on the cluster map, its fields (inside sub-documents too), defaults, enums and select rules, the collections its id fields point at, its indexes in plain words, and the API routes and jobs whose code reaches it. Paths with a `Mixed` shape are marked as having no fixed shape. Credential, PIN, token, code, state, nonce and private-contact fields are named but left out of the example document.

The build stops and names what is missing when a collection has no description in `scripts/catalogue/collection-notes.ts` or no cluster, or when an id field cannot be placed. [Database catalogue](/tools/database-catalogue) explains each check.

Regenerate it with:

```bash
pnpm --filter @saha-textile/adapters-db-mongo generate:catalogue -- --output ./catalogue-dist --openapi <openapi.json>
```

Without `--openapi`, routes are listed without links into the API reference. Each collection's sample documents come from `catalogue/sandbox-samples.json`, an export of the API sandbox's demo data; the build refuses one from any database whose name does not end in `_sandbox`.

Each collection also shows its changes since the last release: the fields added, removed or changed since the newest `production-…` release tag, or, before the first release, since dev as it was on 7 Nov 2026. The generator reads the models at that commit from git, in a process of its own, so it needs the history and the release tags (`git fetch --tags`); a checkout without them stops the build. [Database catalogue](/tools/database-catalogue#what-the-last-release-is) explains how.

### Planned generation pipeline

```mermaid
flowchart LR
    Models["Mongoose schemas + indexes"] --> Extractor["Database-doc generator"]
    Contracts["Request/response contracts"] --> Extractor
    Migrations["Migration registry"] --> Extractor
    Extractor --> Schema["BSON-aware JSON Schema"]
    Extractor --> MDX["Generated collection MDX"]
    Extractor --> Examples["Sanitized examples"]
    Schema --> Validate["Build/freshness validation"]
    MDX --> Portal["Docusaurus database catalogue"]
    Examples --> Portal
    Validate --> Portal
```

### Collection page content

A complete generated collection page includes:

- Physical name, owning context and purpose.
- A field table with BSON and TypeScript meaning.
- Required, optional, default, enum and validation details.
- Nested shapes, and references versus embedded data.
- Unique, compound, partial and TTL indexes.
- A sanitized example.
- Read and write paths, and actor ownership.
- Request and response mapping.
- Retention, deletion, archive and privacy behaviour.
- Sensitive fields and transaction participation.
- Migration history and source links.

### Generation safety

- Run against source metadata, never production records.
- Keep examples synthetic or rigorously sanitized.
- Never emit hash values, tokens, credentials, addresses, provider payloads or customer data.
- Keep output deterministic, so review diffs stay meaningful.

Do not maintain a schema, validator, field table and index table by hand. Keep hand-written pages focused on business meaning, lifecycle and operations.

## Backup and restore requirements

Database readiness requires:

- Scheduled backups with success records.
- An encrypted copy and a retention rule.
- Periodic restores into an isolated environment.
- Application-level integrity checks after a restore.
- Measured recovery time and data-loss targets.
- Secret rotation and access audit.

A backup that has never been restored is not a recovery plan.

## Limitations

- Stock moves made by `applyDelta` rely on one conditional update, not on a transaction.
- The generator lists 61 models. The accounts families (books, tax documents, banking and cash, payroll, locations, wallet, disputes and Insights) are not in it.
- Generated pages do not show DTO mappings, migration history or retention rules.
- Merging a guest cart into a customer's cart at sign-in does not use a transaction.
