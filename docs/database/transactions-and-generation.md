---
title: Transactions and generated catalogue
wide: true
description: How atomic writes work, and how the database catalogue is generated.
status: implemented
audience: [beginner, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - packages/adapters-db-mongo/src
    - packages/adapters-db-mongo/scripts/generate-catalogue.ts
    - packages/adapters-db-mongo/scripts/catalogue
    - packages/adapters-db-mongo/catalogue
    - packages/adapters-db-mongo/src/transaction-manager.ts
    - scripts/check-steps-read-inside.mjs
    - scripts/check-saves-whole.mjs
    - packages/adapters-db-mongo/test/transaction.test.ts
    - packages/adapters-db-mongo/test/order-cart-transaction.test.ts
    - packages/core-domain/src/ports/transaction-manager.port.ts
    - apps/api/src/infra/persistence.module.ts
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

A standalone MongoDB process does not provide multi-document transactions. Local and deployed environments run the same replica set, `rs0`, so transaction code runs the same way everywhere.

A single-node replica set provides transactions, not high availability. It needs backups and restore drills as any database does.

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

| Workflow                                                          | Records that commit together                                                                                                                               |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Signup finalisation                                               | The codes used up, customer, password credential, provider identity, consent                                                                               |
| Contact-change confirmation                                       | Proof consumption, identifier change, other sessions ended, audit record                                                                                   |
| Password reset                                                    | Link used up, password, staff PIN held back, every session ended                                                                                           |
| Sign-in                                                           | The account held as it was checked, the session, a staff sign-in's audit record                                                                            |
| Activation and email links                                        | Link used up, status and proven address, terms and offers, the password typed                                                                              |
| A staff account switched off                                      | Status, invitations withdrawn, sessions ended, audit record                                                                                                |
| Edit User                                                         | Names, role, locations, on or off, one audit record for each part                                                                                          |
| Customer soft delete and restore                                  | Status change, provider release, offers, sessions, links and codes ended, audit record                                                                     |
| A customer's sign-in address, by staff                            | Address, offers to the old one, sessions, links and codes ended, audit record                                                                              |
| Admin invite                                                      | Invite, audit record, its email on the waiting list                                                                                                        |
| An order's status, payment or parcel that is told to the customer | The change, and its message on the waiting list                                                                                                            |
| A new sign-in address asked for or set                            | The request or the change, the warning to the old address on the waiting list                                                                              |
| A guest's newsletter request                                      | The consent record, its confirmation email on the waiting list                                                                                             |
| Product save and discontinuation                                  | Product, variants, its questions, the products it offers, redirect for a changed address                                                                   |
| Product deletion                                                  | Product, variants, set, its questions, the products it offers, redirects, drafts, audit record                                                             |
| A set's Build and Price rules                                     | The set, the photos its product shows, audit record                                                                                                        |
| FAQ, customer questions, sharing settings                         | The entry, the answer or the settings with the Brand Kit's X address, audit record                                                                         |
| Category save or deletion                                         | Category, the line of parents of those under it, menu places, HSN of its products, audit record                                                            |
| Draft product from a supplier's bill line                         | Product, its variant, the supplier's code for it, audit record                                                                                             |
| A supplier or a business account                                  | The account, its places and copied names, one audit line per field that changed                                                                            |
| Staff's change of a customer                                      | Name, status, offers, addresses, search words of their orders, audit record                                                                                |
| A page's layout that goes live, now or later                      | Its linked blocks' content as a revision, the schedule, the revision's mark, the layout's pointer, the review answered, audit record                       |
| A Go Live that waits for its pictures                             | Off the waiting list, on the schedule or dropped, audit record                                                                                             |
| A draft, a name, the settings or a saved block of a page          | The record, its hold on the categories and tags it shows, audit record                                                                                     |
| A legal page                                                      | The page, the version it replaces, audit record                                                                                                            |
| A blog post                                                       | The post, the redirect from its old address, its cover's words, its hold on its categories and tags, audit record                                          |
| A blog category or tag deleted                                    | The term, its place on every post, audit record                                                                                                            |
| A mailbox's sign-in, its people, its signature or a saved reply   | The record, for a sign-in its encrypted key too, audit record                                                                                              |
| An Inbox message taken back, or sent by Gmail                     | Its row in the outbox, audit record                                                                                                                        |
| A settings page                                                   | The settings, what follows from them, audit record                                                                                                         |
| The day's exchange rates                                          | Every rate, what the page shows of the fetch, audit record                                                                                                 |
| Review moderation and edit                                        | Review decision, its photos, product rating aggregate, audit record                                                                                        |
| A save on the Media page                                          | The file, folder, link, profile, role or setting, audit record                                                                                             |
| A photo replaced, renamed or given a focal point                  | The point or the words, the run that makes its files again, audit record                                                                                   |
| A Replace put in place                                            | The photo's new files, the list of old ones, the email pictures it leaves, its cuts waiting to be cut again                                                |
| Files deleted for good                                            | A hundred records, their stars and share links, the email pictures they leave, audit record                                                                |
| Shop order placement                                              | Order number, stock reservation, the order, what gift cards and the wallet pay, an address saved with it, its coupon uses held, the order's updated totals |
| A gateway's payment on a shop order                               | The attempt's answer, the payment, its books voucher, the pieces kept, the order placed, its mark for staff, its pieces out of the bag                     |
| A shop order with nothing left to pay                             | The order placed, its coupon uses, its pieces out of the bag                                                                                               |
| A payment held for a person                                       | The reason on the attempt, the mark on its order                                                                                                           |
| An e-invoice or e-way bill number on an order or transfer         | The number, its e-document record, the end of the record it replaces, the activity log's row                                                               |
| A new vehicle, an extension or a cancel of an e-way bill          | The record, the copy on its order or transfer, the by-hand row of the activity log                                                                         |
| Another place an order ships from                                 | The pieces kept there, the order, the transfer requests for the missing ones, audit record                                                                 |
| Credit notes, returns and refund vouchers                         | Document number, stock put back, books voucher, the order's account and the document itself                                                                |
| Payment disputes                                                  | The dispute, its books voucher, the wallet hold and the note on the order                                                                                  |
| Posting a voucher by hand                                         | The voucher with its lines, and deletion of the draft it was posted from                                                                                   |
| The books set up from the templates                               | The chart's groups and ledgers, the installed templates, the turn of the company's kind                                                                    |
| A ledger or a group added, changed or switched off                | The record, audit record                                                                                                                                   |
| Shutting a month, or marking a return filed                       | The locks or the filing, the turn of each month they shut, audit record                                                                                    |
| Locking a month's attendance                                      | Every person's row of the month, the penalties counted, the turn of the month, audit record                                                                |
| Stock transfers                                                   | Document number, the transfer, its log entry and the stock and voucher steps of each stage                                                                 |

Admin orders, payments and payment requests, the wallet, PayPal refunds, cash, banks, TDS, GST set-off, year close, self-invoices, expense bills, fixed assets, counter sales, payroll and purchases follow the same shape. Each opens one unit of work around the document, the counters it uses and, where it posts to the books, its voucher.

The repositories for legal pages, document formats, shipping rule sets and page layouts open their own transaction when a change touches several documents, such as making one version active and ending the previous one. Those for legal pages and page layouts join the one that is open already.

Do not wrap external network calls inside a database transaction. Use durable state, provider idempotency and reconciliation around the local changes. A message that follows a change is written on the waiting list inside the transaction and sent after it; see [Messages that follow a change](../backend/notifications.md#messages-that-follow-a-change).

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
- Read what a step decides on in the step, and save in it what it decides. A read without the session shows the rows as
  they are outside: without what the step has just written, and with nothing to stop somebody else from changing them
  before the step is saved. A read in the step holds a rule only together with a write that the other step makes too: the
  same row, a unique key, or a turn (`CashRepository.takeTurns`), so that the later of the two starts again on what the
  first saved. `pnpm check:steps-read-inside` follows every `withTransaction` of the API to the store methods it calls and
  fails on one whose query carries no session, unless `scripts/reads-outside-steps.json` names the place and says why
  nothing is lost there. It fails too on a `Promise.all` or `allSettled` anywhere in a step of which two parts, or each
  row of a list, ask with the session, however far below; `readEach` (`apps/api/src/infra/read-each.ts`) reads a list
  one after the other.
- Save an operation whole. What one request, one turn of a job or one command saves in several places belongs in one
  transaction: two records, a record and its line in the edit log, a value and its copy elsewhere. Outside one, a server
  that stops between two saves leaves the first without the second. `pnpm check:saves-whole` follows every way through the
  API and fails where one saves twice outside a transaction, or once for each row of a list, unless
  `scripts/saves-not-whole.json` names the function and says why a stop loses nothing there. The places older than
  the check stand there under `toDo` until they are repaired, and nothing new is added to them. A setting and its line are
  saved by `SettingsLog.step` (`apps/api/src/infra/settings-log.ts`). The Release Console's API keeps its own database and
  is read the same way; see [A save](/tooling/release-console/developing-the-console#a-save).
- What another system does (a mail, a payment, a file, a search index) can't be undone with a transaction. Write a queued
  job in the transaction, or claim the item first and send its key with the request, so that a second try does nothing
  twice.
- Hand over after the step exactly the rows the step kept. A job for the image worker is written with
  `WaitingMediaJobs.keep(jobs, context)`, the step gives those rows back, and `WaitingMediaJobs.send(rows)` gets them by
  name once it is done. `pnpm check:saves-whole` then takes the hand-over for a part of the save. Anything else counts as
  a second save ([What is saved in one step](/maintenance/overview#what-is-saved-in-one-step)).
- Join through the ambient session when a port exposes no transaction context. Pass the opaque context only through ports that declare it. Never leak a Mongoose session into core.
- Add a record inside `addingOnce`, which writes the form's once-only key in the same step, so a save sent twice adds one
  record. See [Saves that add something once](../backend/adds-once.md).
- Save a change and its line in the edit log in one step: `withTransaction`, with its context given to the store and to
  the log. A change with no line would stand in the books without who made it.
- A use case in core-domain that saves more than one record takes the transaction manager among its dependencies
  (`OneStepDeps`) and saves inside `inOneStep`. The API and the worker always hand it over; without it, as in a unit test,
  the saves run one by one.
- Ask for a step of its own (`withTransaction(work, { apart: true })`) only for what has to stay when the running step is
  undone. The one use is the ledger made for a role the first time something posts to it (`LedgerService.saveNew`): two
  first uses at the same moment make one, the refused entry leaves it empty in the chart, and the next one uses it. That
  step takes the role's turn (`ledgerRoleTurn`) and looks again who plays the role, so a ledger given the role at that
  moment is used and none is made. Its line in the edit log is saved in that same step. The running step began earlier and
  doesn't see what the other saved.
- Reserve idempotency and correlation data before unsafe retries.
- Treat an unknown commit result as a reconciliation problem.
- Test rollback after every participating write.
- Do not delete accounting or order history to keep numbering gapless. Cancel or void it with an audit state.

## Document numbering

Document numbers come from `DocumentNumbersService`, the one allocator. Nothing else hands out a count: purchase orders, purchase entries, opening stock and stock counts take their numbers from it too. The format of each series is kept in the `orders.numbering` site setting. [Document numbering](../admin/document-numbering.md) describes the settings screen.

### Series, scope and year

- A caller names the document type and gives the document's own date. The date is required. An instant is read as its India day. The date decides the year in the number, so a paper dated 31 March and made on 1 April takes the old year.
- The scope is fixed by the document type, never chosen by the caller, in one table: core `PAPER_KINDS` (`packages/core-domain/src/orders/numbering.ts`). A GST paper (tax invoice, credit note, debit note, delivery challan, receipt voucher, refund voucher, payment voucher, self-invoice) is counted by each GST registration for itself, and the caller must name the registration. Every other series is counted for the company, among them the money receipt (`MR`), the supplier payment (`SP`) and the purchase return note (`PR`). A company with no GST registration counts a registration series for itself.
- Moving a paper between "GST paper" and "ordinary" is a change of its one entry in that table, with a release step that raises the counters it moves to when the series has already issued in the year: the scope, the year, the 16-character check and the allocator's typed call all read the table. Whoever numbers a voucher (`VOUCHER_TYPES`) names its GST registration whichever way the table counts it, so a move changes no caller.
- The year also follows the type, by the same table. GST papers follow GST's financial year, read from the rule set RS-YEARS (`gst_financial_year_start`). Every other paper follows the company's books year (Settings › Company, "Financial year starts in"). No month is written in code. A year that starts in January prints as two digits (`JV/26/000001`).
- Business periods use India financial-year boundaries in IST. Stored timestamps are UTC, so the day of a moment always comes from `istDay` (core `purchasing/fiscal-year.ts`), never from the first ten characters of its text: between midnight and 05:30 in India those still name the day before.
- A location has no series of its own: a GST paper's series belongs to its GST registration.

### The date of a paper

- A paper has one date: the date it prints as its date is the date that decides the year of its number. Which day that is, is the paper's `date` entry in the same table (`PAPER_KINDS`): `own`, the document's own date (a tax invoice, a credit or debit note, a delivery challan, a self-invoice, a journal, a bill), or `issued`, the India day the paper is issued (a receipt voucher, a refund voucher, a payment voucher, a money receipt, a supplier payment; rules 50 to 52 ask for the date of issue).
- Every caller hands the allocator the document's own date, for a money paper the day the money was received or paid as typed, and the allocator applies the table (`paperDay`), so changing a paper's date is a change of its one entry. A receipt or a payment entered later than the money moved prints the day it is issued, with "received on" or "paid on" beside it (`moneyMovedDay`).
- A parcel's delivery challan is dated the day the parcel left, which the server keeps between the order's day and today, and never before the tax invoice whose pieces it carries; a supplementary invoice is dated the day it is made. A shipped day typed earlier than the invoice therefore cannot back-date either paper or its number's year.
- The day also decides the GSTR-1 whose table 13 lists the number. A number whose paper is entered after that return was closed keeps the return that lists it on its register line (`reportedIn`).
- A business set-off's journal is dated and numbered by the day picked for it, which is refused when it is after today (`setoff_on_after_today`).

### Counters and the register

- `sequences` holds one counter per series, scope and year. Its `_id` is `<series>:<year>`, with `@<gstRegistrationId>` after the series for a registration's counter (`DC@<id>:2026-27`). The year is `all` for a series that never restarts.
- `issuedNumbers` is the register of issued numbers. `NumberAllocatorPort.issue` takes the next count and writes the number's line (series, scope, year, count, the number as printed, the document's date, the record it is on, who and when) in the caller's transaction. A document that is refused or fails keeps neither, and the next document takes the same number. The allocator refuses to run outside a transaction.
- The register has one unique key: series, scope, year and count (listed in `once-per.ts`). A line's `_id` is the printed number within its series and scope, so a printed number is also given once. This guards every series in one place. A delivery challan number is kept inside an order's parcel list, on a transfer and on a purchase return, where separate indexes could not see a repeat.
- A counter never hands out a count at or below the highest count the register holds for it. A counter that was moved back or lost carries on above the last number issued.
- `peek` shows the next number without taking it.
- A save that rests on no paper being issued yet, such as a new name that replaces the old one without a question, looks for the papers in its step and then calls `DocumentNumbersService.meetIssuing`. That writes `met`, which nothing reads, on every counter such a paper could take today (`handedCounters` in core: the company's and each registration's, this year's and the one before). A step that is issuing a paper at the same moment writes one of them too, so the later of the two runs again and sees what the other saved. No count moves, and a counter that wasn't there isn't there afterwards. An issuing step has nothing to do for it, but runs again in vain when it read what it copies before the step began.
- The first number a series issues locks its format. A saved numbering record that cannot be read refuses the number. The defaults are never printed in its place.
- A format whose count restarts each year must carry the year in the number, or next year would print this year's numbers again. The rule is the platform's own: rule 46(b) asks only for numbers unique within the financial year. Release migration `0053-number-series-that-repeat` lists every series saved to start again each year with no year in its number that has already issued a number; it changes nothing.
- A running order number cannot be set to start at or below a number already printed after the same prefix.
- The first save of a settings record (`orders.numbering`, `orders.settings`) is one guarded write, so two first saves at once save one; the other is told the record changed.
- Accounting and order history is never deleted to keep numbering gapless. A document is cancelled or voided with an audit state.

### Series by GST registration

- Delivery challans are one series per GST registration (`DC@<gstRegistrationId>`): order parcels, stock transfers and purchase returns all take their `DC/…` number from it, so none repeats under one GSTIN in a financial year. A transfer or a purchase return takes the registration its sending location falls under (`GstLocations.registrationIdAt`: its own, else the home registration).
- Debit notes are one series per GST registration too (`DN@<gstRegistrationId>`): a buyer's debit notes only (an extra charge's supplementary invoice, a debit note that undoes a credit note).
- A purchase return is not in the debit note series: it is sent on its own paper, the Purchase return note, in the `PR` series the company counts. `PurchaseReturn.paper` names the paper a return's number was issued on, and an issued paper is never renumbered or retitled: a return whose paper is `debitNote` keeps its `DN/…` number and its Debit note print. Release migration `0048-purchase-return-note-series` writes `debitNote` on each return sent without a paper.
- A number issued on a company-wide `DN` or `DC` counter is kept as issued.
- A GST voucher is counted by the registration of the place the money was taken or paid at, by the one location rule (`GstLocations.registrationIdAt`: its own, else the home registration): for an order, the place it ships from, else the place the money was taken, else the home registration. A refund voucher takes the registration of the receipt voucher it refunds, read from the register by the receipt's number and its payment (`refundRegistration`), else the registration of the order's place. A self-invoice takes the registration its "Received at" location falls under, and its payment voucher the same one.
- A receipt keeps no unique index of its own: one business receipt's number is copied on purpose onto every order payment it settles. The register guards the series. Refund vouchers, payment vouchers and self-invoices keep one number per GST registration (`{ gstRegistrationId, number }`, in `once-per.ts`).
- Release migration `0049-vouchers-per-registration` carries vouchers issued under one company series to a series per registration: it gives each such voucher its registration, swaps the indexes (the per-registration index first, the old `number_1` dropped by name) and raises each registration's counter of each moved series, year by year, to the company's counter and to the highest number the register holds for the company, so no number of the year is printed again. It runs before the first voucher is counted by registration.

### Money papers

Money papers are numbered by what the money is. A caller of `issue` names the money in place of a type (`{ money: 'order', orderId }`, `{ money: 'counterSale' }`, `{ money: 'reverseChargePayment' }` and the rest) and says where it was taken or paid. One table, core `MONEY_PAPERS`, says which paper each kind takes:

| Money                                                                                                                                | Paper                              |
| ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- |
| On an order with no issued tax invoice (an advance)                                                                                  | Receipt voucher (`RC`, s.31(3)(d)) |
| On an order that has an issued tax invoice, at the counter with its bill, on a business's account, or paid back after a lost dispute | Money receipt (`MR`)               |
| Wallet money, held money and a gift card used on an order                                                                            | Receipt voucher (`RC`)             |
| A payment under reverse charge                                                                                                       | Payment voucher (`PV`, s.31(3)(g)) |
| A payment of a stock bill or an ordinary expense bill, and an advance to a supplier                                                  | Supplier payment (`SP`)            |

Moving a kind of money to another paper is a change of its one entry in that table; a number already issued keeps the paper it was issued on. `issueMoney` also answers the paper and the registration, which a payment voucher keeps (`paper`, `gstRegistrationId`).

### Opening numbers and go-live

- An opening number is for a go-live in the middle of a year. It is the last number another system issued in a series, for the company or one GST registration, in one year; the series continues from the next number. `POST /admin/order-settings/numbering/opening-number` sets it once (permission `setting.edit`, Administrator role only). Until the series issues its first number in that year it can be corrected, higher or lower, only over the number its editor read (`replaces`); after the first number it never changes.
- A series with no opening number starts at 1. Nothing runs on 1 April: a new year's counter starts when its first number is taken.
- The go-live question is answered once on the settings screen: every series starts at 1, or the opening numbers saved are the last numbers the earlier system issued (`POST /admin/order-settings/numbering/opening-confirmed`, refused as `opening_numbers_none_saved` while none is saved). The answer is kept with the formats (`openingConfirmed`: the answer, who, when) and saved over the revision the Administrator read, so a double click saves one. Until it is given, the worklist's **Setup to finish** tab shows a row that opens the screen (`opening_numbers_not_confirmed`).

### What the screens read

- Settings › Document numbering reads `GET /admin/order-settings/numbering`: the formats, an example of each, and where every series stands (`standings`: per GST registration for a series registrations count, and for last year, this year and next year as the series names them, the last number issued, the next number, the opening number with who set it and when, and whether the series has started). The next number is the allocator's own (`NumberAllocatorPort.stands`), never worked out by the screen. Saving a format, setting an opening number and the go-live answer are for the Administrator role (`numbering_super_admin_only`, `opening_number_super_admin_only`).
- The check "the number before this one exists" on a tax invoice's Accounting tab reads the register (`DocumentNumbersService.previousInSeries`): an invoice for stock sent to another GSTIN, kept on its transfer, is in the same series and is not a gap, and the first number after an opening number is the first of the series here.
- GSTR-1 table 13 (documents issued) is read from the register; which paper is listed in which row is the rule set `RS-GSTR1-DOCS` (see [GST returns](../accounts/gst-returns.md)).

### Order numbers and other identifiers

- Order numbers use `ST-YYMM-NNNNNN` by default: the IST year and month of the order's date, then random digits. Random-group and sequenced formats exist too; a sequenced format takes its count and its register line as a series does, in the company's books year of that date.
- Uniqueness is the order's unique index, and for a sequenced format also the register of issued numbers. When either refuses a number (`isOrderNumberClash`), the shop's checkout, the admin's order creation and a counter sale save again under another number, up to five tries: a random format draws new digits, and a sequenced format first moves its counter past the refused count (`skipOrderNumber`, port method `skip`, outside the undone transaction) so the next try takes the following number. An order number is not a GST series, so it may skip one; no GST series is ever skipped. Two copies that skip the same clash move the counter one count.
- Parcel, return and payment-request numbers are children of the order number.
- Identifiers that are not series keep their own once-only rule, each listed in `once-per.ts`:
    - A parcel number and a payment request number (the order number with `/P1`, `/Q1`, a count of the order's own) are unique within their order (`order_parcel_number`, `order_request_number`). Release migration `0054-order-child-number-keys` builds these guarded indexes once no order holds a number twice.
    - A fixed asset's tag is unique, and an asset whose tag was taken a moment before is saved again under the next tag.
    - An ISD invoice number (`ISD<yymm>-<n>`) is given to a recipient once and kept when the month's GSTR-6 is prepared again, never read from the order of the registrations list.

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

The portal publishes a source-only database reference, the Schema Observatory, at `/database/catalogue/`. The generator finds every Mongoose model the adapter exports, without opening a connection, and describes each collection: its place on the cluster map, its fields (inside sub-documents too), defaults, enums and select rules, the collections its id fields point at, where a copied value comes from and how it follows its source, its indexes in plain words, and the API routes and jobs whose code reaches it. Paths with a `Mixed` shape are marked as having no fixed shape. Credential, PIN, token, code, state, nonce and private-contact fields are named but left out of the example document.

The build stops and names what is missing when a collection has no description in `scripts/catalogue/collection-notes.ts` or no cluster, or when an id field cannot be placed. [Database catalogue](/tools/database-catalogue) explains each check.

Regenerate it with:

```bash
pnpm --filter @saha-textile/adapters-db-mongo generate:catalogue -- --output ./catalogue-dist --openapi <openapi.json>
```

Without `--openapi`, routes are listed without links into the API reference. Each collection's sample documents come from `catalogue/sandbox-samples.json`, an export of the API sandbox's demo data; the build refuses one from any database whose name does not end in `_sandbox`.

Each collection also shows its changes since the last release: the fields added, removed or changed since the newest `production-…` release tag, or, before the first release, since dev as it was on 7 Nov 2026. The generator reads the models at that commit from git, in a process of its own, so it needs the history and the release tags (`git fetch --tags`); a checkout without them stops the build. [Database catalogue](/tools/database-catalogue#what-the-last-release-is) explains how.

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

- `InventoryRepository.applyDelta` joins a transaction only when it is given its context. Without one, its stock change is a single conditional update and the ledger row is written after it.
- The accounts families are loose documents, so the catalogue lists only the fields their schemas declare.
- The catalogue does not show request and response mappings, migration history or retention rules: the generator reads neither the contracts nor the release migrations.
