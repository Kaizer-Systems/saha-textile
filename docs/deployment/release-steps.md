---
title: Release steps
description: The checks and refreshes every release runs before the apps switch, their JSON events, and how to run them locally.
status: implemented
audience: [operator, backend]
last_verified: '2026-12-24'
source_of_truth:
    - apps/api/src/release-steps.ts
    - apps/api/src/infra/cluster/release-lease.ts
    - packages/core-domain/src/release/release-steps.ts
    - packages/adapters-db-mongo/src/release/database-steps.ts
    - packages/adapters-db-mongo/src/release/data-migrations.ts
    - apps/api/src/search/search-release.ts
    - apps/api/src/insights/postal-places-release.ts
    - apps/api/src/accounts-templates/template-installs-release.ts
    - packages/adapters-db-mongo/src/release/postal-places-marker.ts
    - packages/adapters-db-mongo/src/release/gift-card-line-key.ts
    - packages/adapters-db-mongo/src/release/coupon-counts.ts
    - packages/adapters-db-mongo/src/release/refund-money-check.ts
    - packages/adapters-db-mongo/src/release/invoiced-line-key.ts
    - packages/adapters-db-mongo/src/release/order-to-invoice-check.ts
    - packages/adapters-db-mongo/src/models/guarded-indexes.ts
    - docker/production/bin/deploy.sh
    - package.json
---

# Release steps

One runner does every refresh a release needs, in order, before the new apps take traffic. A deploy runs it from the new release's image while the old release keeps serving. The first failed step stops the deploy before the switch.

## The steps

| Step (`step`)                                        | Runs          | What it does                                                                                                                                                                                                                                   |
| ---------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| System roles and permissions (`system-roles`)        | every release | Adds missing system roles and permissions, then checks them: the Administrator role holds every permission, and a database that has admin accounts has at least one active Administrator. Never overwrites changes made in admin.              |
| Database indexes (`database-indexes`)                | when changed  | Creates indexes that the models declare and the database lacks, then checks them.                                                                                                                                                              |
| Data migrations (`data-migrations`)                  | once each     | Runs each migration missing from the `releaseMigrations` ledger and records it there.                                                                                                                                                          |
| One gift card per order line (`gift-card-line-key`)  | when changed  | Builds the unique key that keeps a bought gift card to one per order line, only once no line holds two live cards. Lines that do are listed for a person and the release goes on without the key (see below). Never changes a card.            |
| Coupon use counts (`coupon-counts`)                  | every release | Sets a coupon's stored use count back to the number of its use rows where the two differ, each change logged in Governance › Audit (see below).                                                                                                |
| Refunds tie with payments (`refund-money-check`)     | every release | Lists the orders whose refunds do not tie with their payments. Changes nothing and never stops the release (see below).                                                                                                                        |
| One tax invoice per order line (`invoiced-line-key`) | when changed  | Builds the unique key that keeps an order line to one issued tax invoice, only once no line is on two. Lines that are get listed for a person and the release goes on without the key (see below). Never changes an invoice.                   |
| Orders under way (`order-to-invoice-check`)          | every release | Lists the orders under way that need a person's look before they leave. Changes nothing and never stops the release (see below).                                                                                                               |
| Law rule sets and templates (`accounts-templates`)   | every release | Installs new law rule sets and newer law versions that change no recorded document; leaves the others waiting for a person (see [How rule sets and templates install](../accounts/accounts-templates.md#how-rule-sets-and-templates-install)). |
| Postal places (`postal-places`)                      | when changed  | Deploys only. Loads the order globe's postal places once per map version (see below).                                                                                                                                                          |
| Search index (`search-index`)                        | every release | See [Search index](../backend/search-index.md#search-at-release-time).                                                                                                                                                                         |

### Data migrations

A data migration changes stored data once. Each one is an entry in `packages/adapters-db-mongo/src/release/data-migrations.ts` with an id such as `0001-media-profiles-and-versions`, which is its key in the `releaseMigrations` ledger, and a `description` that says what it changes and why a second run changes nothing. Write each change in two halves across two releases (add, then remove), so the previous release keeps working if a rollback is needed.

The file holds every migration. The ones below bring stored data to rules that other pages describe:

| Migration                                                                                                                           | What it does                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0022-purchases-at-a-location`                                                                                                      | Gives purchase orders, entries and returns that name no location the default stock location, and sets the purchase settings' default delivery place to it when none is set ([Purchases at a location](../admin/purchases-and-stock.md#purchases-at-a-location)).                                                                                                                                  |
| `0023-website-stock-ships-online`                                                                                                   | Places stock that has no location at the default stock location and works out each variant's free stock kept off the website, queueing the changed products for search ([Stock for the website](../admin/purchases-and-stock.md#stock-for-the-website)).                                                                                                                                          |
| `0027-variant-picture-version`                                                                                                      | Writes `media.primaryVersionId: null` on variant pictures that have no version key, so the admin product page opens for them. A version that is set is never changed ([Adding a stored field](../backend/contracts-and-validation.md#adding-a-stored-field)).                                                                                                                                     |
| `0029-starter-template-sources-fit`                                                                                                 | Gives a starter accounts template version whose source or notes are longer than a template keeps the shipped starter's own words, so the library, the chart and postings read it. A version that fits, or one no starter ships, is left alone ([Accounts templates](../accounts/accounts-templates.md)).                                                                                          |
| `0030-email-template-ids`                                                                                                           | Gives each email message template with no MSG91 email template ID the ID `saha_textile_email_<key>`, the name its template is registered under at MSG91. An ID already set, and SMS and WhatsApp rows, are left alone ([Email templates › Sending](../business-flows/email-templates.md#sending)).                                                                                                |
| `0032-stock-alerts-waiting-only`                                                                                                    | Moves each back-in-stock request already emailed (`notifiedAt` set) from `stockAlerts` to `sentStockAlerts`, which keeps its product, variant and dates for the Insights demand count, so its customer can ask for the item again. It also drops the empty `notifiedAt` from the waiting requests ([Stock alerts](../database/storefront-cutover.md#stock-alerts) on Storefront data and search). |
| `0037-refund-voucher-per-event`                                                                                                     | Builds the unique key of one refund voucher per payment and refund event in place of the key of one voucher per payment, and gives each refunded payment its refund cap ([Refund vouchers](../accounts/refund-vouchers.md)).                                                                                                                                                                      |
| `0038-purchase-number-series`, `0039-issued-numbers-register`, `0048-purchase-return-note-series`, `0049-vouchers-per-registration` | Move purchase papers onto the document numbering series, fill the register of issued numbers from every paper already numbered, give purchase returns their own series and count vouchers per GST registration. No issued paper is renumbered.                                                                                                                                                    |
| `0043-users-and-roles-roles`, `0044-users-and-roles-people`, `0047-users-and-roles-moved-steps`                                     | Carry roles and people saved under an undivided permission onto the permissions split from it, once per role ([Users, roles and audit](../admin/users-roles-and-audit.md)).                                                                                                                                                                                                                       |
| `0045-on-account-orders-charged-from-invoices`                                                                                      | Charges each on-account order to its business from its issued tax invoices.                                                                                                                                                                                                                                                                                                                       |
| `0053-number-series-that-repeat`                                                                                                    | Changes nothing: lists each series that starts again every year with no year in its number.                                                                                                                                                                                                                                                                                                       |
| `0054-order-child-number-keys`                                                                                                      | Builds the guarded keys `order_parcel_number` and `order_request_number`, which keep a parcel number and a payment request number to once within their order. An order that holds a number twice is named for a person and that key waits.                                                                                                                                                        |
| `0055-line-registration-stamps`                                                                                                     | Stamps voucher lines with the GST registration their location falls under.                                                                                                                                                                                                                                                                                                                        |
| `0056-accounts-once-keys`                                                                                                           | Gives each earlier TDS challan its CIN key and builds the guarded key `tds_challan_month_section_cin` (one standing challan per month, section and CIN); a CIN held twice is named for a person and the key waits. Lists books imports that stand twice. Changes no challan, import or voucher ([TDS](../accounts/tds.md#a-challan-is-recorded-once)).                                            |
| `0058-invoice-credit-due-days`                                                                                                      | Gives each issued tax invoice of an order on account that has none its credit days and due day, from its own row in the business's account, else from the invoice's date plus the business's credit days ([Tax invoices](../accounts/tax-invoices.md#an-invoice-on-credit-and-its-reminders)). Nothing else on an invoice changes.                                                                |
| `0059-features-at-start`                                                                                                            | Writes the Settings › Features record with **Tax invoices** on in a new database: one where Features was never saved, no GST registration was added and no order exists. A database in use is left as it is ([Tax invoices](../accounts/tax-invoices.md)).                                                                                                                                        |
| `0061-email-pictures-first-home`                                                                                                    | Changes nothing: counts the photos whose making stopped at the `email/` folder, the photos that read an email picture at the first layout's address and the Clean up records there ([Media pipeline](../backend/media-pipeline.md#pictures-made-once-per-photo)). The worker sends the stopped photos back to be made when it starts.                                                             |
| `0063-charges-of-orders-not-on-account`                                                                                             | Takes back, with a reversing row of its own, each invoice charge on a business's account whose order is not on account, so the account states what the business owes. Rows are only added; a hold let go of for such an order, and a charge whose invoice or order cannot be read, are named for a person and left.                                                                               |
| `0064-receipt-tds-rows-left-out`                                                                                                    | Adds the TDS row to the account of each business receipt whose TDS stands and that has none; a receipt taken back as entered wrongly gets none ([Businesses and zones](../admin/businesses-and-zones.md)).                                                                                                                                                                                        |
| `0067-salary-payments-booked-at-one-location`                                                                                       | Changes nothing: lists each paid payroll month whose people worked at more than one location and whose payment voucher sits at one location, with the amount each other location's Salary payable still shows, for the accountant to move with a journal ([Payroll runs and payslips](../payroll/payroll-runs-and-payslips.md#what-mark-paid-writes)).                                            |
| `0068-penalty-months-on-named-shifts`                                                                                               | Changes nothing: lists the locked penalty months of everyone who works a named shift of their location, whose early outs and short hours were measured against the store shift of the payroll rules, for a person to look at and correct on Payroll › Attendance › Penalties ([Attendance and leave](../payroll/attendance-and-leave.md#penalties)).                                              |
| `0069-employee-login-key`                                                                                                           | Reads the employees: a login linked to more than one employee is named for a person, who takes it off all but the right one on Payroll › Employees, and the key waits. With none, builds the unique key "one login is linked to at most one employee" ([Employees and pay](../payroll/employees-and-pay.md#the-employee-record)).                                                                 |
| `0070-tax-adjustments-held-as-other-deductions`                                                                                     | Changes nothing: lists each posted or paid payroll month whose voucher holds a payslip's tax adjustment in Other salary deductions payable, with the amount, for the accountant to move to TDS payable with a journal before that month's TDS is deposited ([Payroll runs and payslips](../payroll/payroll-runs-and-payslips.md#editing-payslips)).                                               |
| `0071-counter-bill-line-categories`                                                                                                 | Gives each counter bill line whose list of categories is empty the categories its product has today, and the first of them as its main category, so reports by kind of product and commission rules on a category count those bills. Nothing else is written. A line whose product is gone or has no category stays empty and is counted. Safe to run twice: only a line still empty is written   |

### Gift cards and coupon counts

These two steps keep a gift card's issue and a coupon's use to once per order.

**One gift card per order line.** The key `sold_card_order_line` on `giftCards` is unique on order and line for live sold cards (neither blocked nor refunded). It is a guarded index (`packages/adapters-db-mongo/src/models/guarded-indexes.ts`): no schema declares it, so neither an API start nor the database index step can fail on old rows, and the index step never drops it. The step first lists every order line that already holds more than one live sold card. When there are none, it builds the key. When there are some, it names each line in its output, with the card the order keeps and the extra ones, and writes a warning row per line in Governance › Audit (`giftCard.issued_twice`, on the order). The release then goes on without the key. To clear a line, block the extra card in Customers › Gift cards (reason: issued twice) and reverse its sale journal. The next release builds the key. A second card that the serving release makes while the key is being built is reported the same way.

**Coupon use counts.** The step reads every coupon's stored count and its use rows (one per order that used it) in one transaction, then reads them again two seconds later. Only a difference that holds across both reads counts, because the release still serving may have counted a use a moment before writing its row. Each correction is a conditional write, so a coupon used meanwhile is left for the next release. Each one writes a warning row in Governance › Audit (`coupon.count_corrected`, with the count before and after). The check reports any difference left and never stops the release.

### Refunds, invoices and orders under way

These three steps read and report. None of them changes an order, a payment or a posted document, and none stops the release.

**Refunds tie with payments.** The step lists each order where the refunds add up to more than was paid, one payment was refunded more than it paid, a payment reads as refunded with no refund voucher, or a cancelled order's payment still has money with no refund voucher. Its output names the first 20 with the amounts paid and refunded, and each one gets a warning row in Governance › Audit (`refund.money_check`, on the order). It runs at every release, so a fault made by the release still serving during the switch is listed by the next one.

**One tax invoice per order line.** The key `issued_invoice_order_line` on tax invoices is unique on order and line for issued invoices; a cancelled invoice does not count. It is a guarded index like the gift card key. The step first lists every order line on more than one issued invoice. When there are none, it builds the key. When there are some, it names them in its output and writes a warning row per line in Governance › Audit (`taxInvoice.line_invoiced_twice`), and the release goes on without the key; making an invoice still checks for an earlier one inside its own transaction. A line billed twice is put right by a person with a credit note, and the next release builds the key.

**Orders under way.** The step lists two kinds of order, the first 20 of each by number: paid orders with pieces that have no location to go from (assign one, and the stock-out note is made), and packed or part-shipped orders with pieces that were never on a stock-out note (those pieces are sold and invoiced as their parcel leaves).

### Postal places

The Insights order globe places orders with the `postalPlaces` reference. A deploy loads it from the environment's own Spaces bucket:

1. It reads `maps/order-atlas/manifest.json`, which names the current map version.
2. When the `releaseMarkers` entry `postal-places:<version>` already records that version and the reference has places, the step is skipped.
3. Otherwise it streams `maps/order-atlas/<version>/postal-places.ndjson.gz` (private) from the bucket and replaces each country's places. Then it records the version and how many places were stored. A full load of about 1.1 million places takes about a minute.

If the bucket has no map files, or the environment has no Spaces settings, the step says so and the release goes ahead with the reference unchanged. Upload the files with `scripts/geo/upload-order-atlas.mjs`, and the next deploy loads them. A load that starts and fails stops the release, and the next deploy tries again. Orders already in the sales summaries are placed by the nightly refresh for the last 35 days; for older orders, use **Rebuild the figures** in Settings › Insights.

## Running it

| Where                 | Command                                                                                              |
| --------------------- | ---------------------------------------------------------------------------------------------------- |
| Deploy                | `node dist/release-steps.js --postal-places --release <id>`, called by `deploy.sh` before the switch |
| A development machine | `pnpm local:refresh`                                                                                 |
| The local stack       | `pnpm stack:up` runs the same steps                                                                  |
| From the API package  | `pnpm --filter @saha-textile/api release:steps`                                                      |

Options:

- `--json` prints one JSON event per line, for tools such as the Release Console.
- `--without-search` leaves the search step out, for a computer with no search engine running.
- `--postal-places` adds the postal places step. Only deploys pass it, so local runs and test stacks never load the 13 MB file. On a development machine, `pnpm --filter @saha-textile/api postal-places:load` loads it from the map build.
- `--release <id>` names the release that the law rule sets step records its installs against. Deploys pass the release folder's name (`yyyymmdd-hhmmss-<commit>`); without it the id is `local-<yyyymmdd-hhmmss>`.

The runner exits with code 1 at the first failed step.

## One runner at a time

Two runners must never work on one database at once: two servers deploying on their own, or a restart beside a deploy,
would otherwise run a migration twice. Every caller runs this same script, and the script makes a second runner
impossible:

- **The `release` lease.** Before its first step the runner takes the `release` row in `jobLeases` with a conditional
  write on the database's clock, and renews it every 40 seconds (it lapses after 2 minutes if the runner stops). A second
  runner meanwhile stops at once, changing nothing, with:
  `Another release-steps run holds the release lock (<holder>, until <time>). Nothing was changed; run again once it has finished.`
  The holder is `release-steps:<host>:<process>:<random>`; in a deploy the host is the one-off container's id.
- **Each step checks the lease is still its own.** If a renewal finds the lease taken over, the next step fails with
  `The release lock was lost`, and the deploy stops before the switch.
- **Each data migration is claimed.** Its row in `releaseMigrations` is inserted as `running` (with the runner and the
  lease token) before its work starts; the id is unique, so a second claimer fails. It becomes `done` with its result, or
  `failed` with the error, and a failed migration runs again in the next release. A row with no `status` counts as
  done.
- **A migration left `running`** means a runner stopped part way, and its work may be half done. The step stops with
  `migration <id> was left running by <holder> since <time>: check what it changed, then set its status to "done" (or delete its row) in releaseMigrations, and run the release again`.
  Check the migration's effect on the data first; delete the row to have it run again (migrations are written to be safe
  on a database they already ran on), or set `status: "done"` if its work is complete.
- After a successful run the runner raises the change topic `release`, so start-up tasks marked `lease` run once for the
  new release ([Many copies of the API](../backend/many-copies.md#start-up-tasks)).

## JSON events

With `--json`, every line is one event:

```json
{
	"type": "release-step",
	"step": "database-indexes",
	"label": "Database indexes",
	"cadence": "when-changed",
	"phase": "done",
	"detail": "2 created",
	"at": "2026-11-10T07:39:55.635Z",
	"ms": 412
}
```

| Field     | Meaning                                                   |
| --------- | --------------------------------------------------------- |
| `phase`   | `start`, `run`, `check`, `done`, `skip` or `fail`         |
| `cadence` | `every-release`, `when-changed` or `once`                 |
| `detail`  | What the step found or did, in plain words                |
| `at`      | When the event happened                                   |
| `ms`      | Time since the step started, on `done`, `skip` and `fail` |
