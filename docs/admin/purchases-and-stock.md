---
title: Purchases and stock
wide: true
description: Suppliers, purchase orders, purchase entries, purchase returns, stock with held pieces and approvals, counts, opening stock, reports, the settings pages (purchases and shop details), the product and category form rules, and fabric sold by the metre in the admin, the API and the shop.
status: implemented
audience: [beginner, frontend, backend]
last_verified: '2027-01-02'
source_of_truth:
    - packages/contracts/src/purchasing.ts
    - packages/contracts/src/shop-details.ts
    - packages/contracts/src/inventory.ts
    - packages/contracts/src/catalog-write.ts
    - packages/contracts/src/cart.ts
    - packages/contracts/src/document-numbering.ts
    - packages/core-domain/src/purchasing
    - packages/core-domain/src/catalog/cart-line.ts
    - packages/adapters-db-mongo/src/repositories/purchasing.repository.ts
    - apps/api/src/purchasing
    - apps/api/src/locations/location-reach.guard.ts
    - packages/adapters-db-mongo/src/migrations/purchases-at-location.ts
    - packages/adapters-db-mongo/src/migrations/website-stock.ts
    - packages/core-domain/src/locations/stock-location.ts
    - apps/api/src/infra/location-stock-movement.ts
    - apps/api/src/catalog/catalog-read-model.ts
    - apps/admin/src/app/shared/components/location-chip
    - apps/api/src/infra/back-in-stock-movement.ts
    - apps/api/src/catalog/catalog.service.ts
    - apps/api/src/catalog/taxonomy.service.ts
    - apps/api/src/cart/cart-lines.service.ts
    - apps/admin/src/app/features/purchasing
    - apps/admin/src/app/shared/data/menu.ts
    - apps/admin/src/app/features/stock
    - apps/admin/src/app/features/setting/purchases
    - apps/admin/src/app/features/setting/shop-details
    - apps/admin/src/app/features/product/form-product
    - apps/storefront/src/app/core/catalog/metre-length.ts
---

# Purchases and stock

Stock is never typed. It moves only through documents: purchase entries, purchase returns, orders, adjustments, holds, counts and a one-time opening stock. Every movement is a ledger row with a reason, a person and, for stock that came in, a cost layer.

## Menus and routes

| Menu                  | Route                                                                  | Permission                                             |
| --------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------ |
| Purchases › Suppliers | `/suppliers`                                                           | `supplier.index`                                       |
| Expense bills         | `/expense-bills`                                                       | `accounts.index` or `expense_bill.create`              |
| Purchase orders       | `/purchase-orders`                                                     | `purchase_order.index`                                 |
| Purchase entries      | `/purchase-entries` (labels at `/purchase-entries/:id/labels`)         | `purchase.index`                                       |
| Purchase returns      | `/purchase-returns`                                                    | `purchase_return.index`                                |
| Opening stock         | `/opening-stock`                                                       | `stock.opening`                                        |
| Stock                 | `/stock`, `/stock/items/:id`, `/stock/held`                            | `stock.index`                                          |
| Approvals             | `/stock/approvals`                                                     | `stock.approve`                                        |
| A stock adjustment    | `/stock/adjustments/:id`                                               | `stock.index`; Reverse `stock.approve` and super admin |
| Stock counts          | `/stock-counts`, `/stock-counts/:id`                                   | `stock_count.count`                                    |
| Reorder and reports   | `/stock/reorder`, `/stock/reports` (`?tab=unpaid`), `/stock/movements` | `stock_report.index`                                   |
| Transfers             | `/transfers`, `/transfers/stock` (Stock by location)                   | `transfer.index`                                       |
| Settings              | `/setting/purchases`                                                   | `setting.index` to read, `setting.edit` to save        |

The Stock menu group and its Approvals item show how many requests wait. The bell lists approvals waiting, decisions on the reader's own requests (opening one marks it seen), late purchase orders the reader made, unpaid bills near the input-credit limit and held stock past its reminder. Both read `GET /admin/stock/alerts`; the API sends each part only to people who may act on it.

## Numbers

Internal numbers come from Settings › Document numbering through `DocumentNumbersService`, one counter per series and year in the `sequences` collection, taken inside the transaction that saves the document: `PE/26-27/000014` (purchase entry, on posting), `PO/…` (purchase order, on creation), `OS/…` (opening stock, on posting), `SC/…` (stock count, on start) and `SA/…` (a stock adjustment, when it is applied, never while it waits). These series count for the company in its books year (Settings › Company), by India's day. The formats to start with are in `packages/contracts/src/document-numbering.ts` ([Document numbering](./document-numbering.md)).

A purchase return is sent on its own paper, the **Purchase return note**, and takes its number (`PR/…`) when it is sent; one sent with goods takes a delivery challan number (`DC/…`) too. Both come from Settings › Document numbering through the one allocator, dated the day the return is sent. The **Purchase return note** series (`DocumentNumbersService.issue('purchaseReturnNote', …)`) is counted for the company in its books year, like purchase orders and purchase entries. The note is the company's own commercial paper to the supplier, not a GST debit note (the GST paper is the supplier's credit note), so it takes no number of the Debit note series that GSTR-1 lists. The **Delivery challan** series (`issue('deliveryChallan', …)`, counter `DC@<gstRegistrationId>`) is counted for the registration the Sent from location falls under (its own, else the home registration; none recorded: the default stock location's), the counter order parcels and stock transfers take, so no `DC/…` number repeats under one GSTIN in a financial year. The return keeps the paper its number was issued on (`paper`) and the registration its challan was counted under (`challanRegistrationId`). A return whose number was issued in the Debit note series (`paper: 'debitNote'`, written by release step 0048) keeps its `DN/…` number and prints as the Debit note it was issued as. The Purchase return note's format (Settings › Document formats) carries the supplier's bill and its date and each line's HSN, taxable value, GST rate and tax, which the supplier needs to raise the credit note. No number is made from `InventorySettings.numberFormats`. It stays in the contract so saved settings still parse, and the release steps that set up the numbering read it.

## Supplier bill numbers

A supplier's bill number has to be unique only within a financial year (CGST rule 46(b)); many suppliers number from 1
again each year. A purchase entry is keyed by its supplier, its bill number with spaces, dashes, slashes and case
ignored (`normalizeBillNumber`), and the GST financial year its bill date falls in: April to March by law (General
Clauses Act s.3(21)), not the books' own year. The year comes from the law key `gst_financial_year_start` of the RS-YEARS
rule set, in the version the company installed, for the bill's date; a bill dated before any GST year falls back to the
books' year from Settings › Company, "Financial year starts". No month is fixed in code. The entry's own unique key
and lookup read it through `supplierInvoiceYears` in the Mongo adapter; the register of supplier papers below reads it
through core's `supplierBillYear`, given the years by the numbering service.

- **Same year.** A second draft, checked or posted entry with the same key is refused `duplicate_bill`, naming the
  first and linking to it. A voided entry frees its number. The unique index on supplier, number key and
  `billYearFrom` (live statuses only) refuses the same bill saved twice at once; `billYearFrom` is the first day of the
  bill's year, written by the adapter on every save.
- **Another year.** The same number from the supplier in another financial year is allowed. The entry carries the
  warning `bill_seen_other_year` ("… bill 1 was also entered in 2026-27 as PE/26-27/000014. Suppliers may number their
  bills from 1 again each financial year: check this is a new bill."; values `entryId`, `billNumber`, `number`,
  `financialYear`), the nearest such entry by bill date, and whoever posts must accept it like any other warning.
- **Lookup.** `PurchaseEntryRepository.findByBill(supplier, number key, own id, bill date)` reads every live entry
  with the number, asking for the index's own statuses so the index answers it, and sorts them with `sameBillByYear`
  into the one in the bill's own year and the nearest from another year (`SupplierBills.seen` in the API).
- **Entries without a year.** Release migration `0028-purchase-bills-by-financial-year` writes `billYearFrom`, the
  first day of the bill date's year, on every entry that lacks it; the database-indexes step replaces the
  `{supplierId, billNumberKey}` key with the one that includes the year. Run both locally with `pnpm local:refresh`.
- **Words.** The form words the warning from its values: the bill, the year it was entered in and that entry's number,
  or that it is a draft (`warn_bill_seen_other_year`, `warn_bill_seen_other_year_draft`).

### One register of supplier papers

A supplier's paper stands in the books as one document, whichever screen it is typed on: a purchase entry, an expense
bill (with the supplier's credit notes and debit notes on it), a provider's fee invoice, a GST bill paid from petty cash,
or a staff claim's bill photo. The register (`supplierBillKeys`, core `purchasing/bill-register.ts`, `BillRegister` in the API) holds every key a
paper has, once (`once-per.ts`):

| Key                                                 | Claimed by                                                                                                     |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `<class>\|supplier:<id>\|<number key>\|<year from>` | A purchase entry, an expense bill, its credit note, a fee invoice; class `bill`, `credit_note` or `debit_note` |
| `<class>\|gstin:<GSTIN>\|<number key>\|<year from>` | The same papers by their GSTIN, and a petty cash GST bill, which names only the GSTIN                          |
| `photo\|file:<asset id>` and `photo\|sha256:<hash>` | The bill photo of a petty cash payment or a staff claim                                                        |

A petty cash GST bill is also keyed under the party that holds its GSTIN, so it meets the purchase entry of the same
bill. A paper with no number has no paper key; its photo covers it.

- **When.** Each document claims its keys in the transaction that saves it (a draft's save, its post, a credit note,
  a petty cash payment, a claim, a fee invoice's match) and frees them in the transaction of its delete, void, cancel,
  credit-note undo, match undo or claim rejection. A changed number or date moves the keys. Petty cash payments have no undo, so their keys stay.
- **Refusal.** A key another document holds is refused before the transaction, `bill_seen_before`, naming the document
  by its number (or as a draft with the bill number); the screens word it (`bill_seen_paper_<kind>`,
  `bill_seen_photo_<kind>`). Two saves at the same moment meet the unique index, and the loser is refused the same way;
  one whose rival let the paper go at that moment is asked to reload (`bill_seen_meanwhile`, 409).
- **Copies.** A register row keeps its holder's kind, id, number and the supplier's number as typed. They are written
  with the holder's own save, rewritten whenever the holder saves its keys again, and removed with it.
- **Papers entered before the register.** Release step `0078-supplier-bill-register` gives them their keys, oldest
  first, and lists each paper entered twice with the document it repeats, for staff to cancel through its own Cancel,
  Void or undo.

### A refused save of a purchase entry

A refused save names what it is about: the box (`supplierId`, `purchaseOrderId`, `billDate`, `goodsReceivedOn`,
`locationId`), a line by its place on the bill counted from 0, or `lines` for the bill as a whole. The form shows the
reason beside that box, under that line or over the lines, and in the toast. The words go at the next change
(`fieldErrors` in `entry-form.ts`). A bill entered already, and a copy someone else saved first, keep their own notices.

### Purchase papers keep their parties as issued

A purchase entry keeps the supplier as it was posted, a purchase return as it was sent, and a purchase order as it was
first sent: legal name, GSTIN and State, address, phone and email (`supplierOnPaper`, written from the supplier record
read in that transaction, kept as issued on purpose and never refreshed). The goods receipt, purchase return note,
debit note, delivery challan and purchase order print it; a paper not issued yet prints the supplier record as it is.
A supplier whose name, GSTIN, PAN, State or address changes is asked about the papers not sent yet: one that was not
ticked keeps the supplier from before (`copied: 'beforeChange'`), and an order already sent can be sent again with the new
details ([When a detail changes](./detail-changes.md)).
Our side prints as it was on the day the entry was posted or the return or order sent (`issuedAt` to `sellerOf`), kept
from the first print. Release step `0079-suppliers-kept-on-purchase-papers` gives papers issued before the block one,
from the supplier record as it stands when it runs (`copied: 'atMigration'`), and lists the papers whose supplier
changed after they were issued.

### Purchase orders sent by email

**Send** emails the order's PDF through a connected mailbox, or downloads it and marks the order sent.

1. The email is finished first: a missing recipient, a mailbox the person may not send from or a file over the size is said before anything is saved.
2. One database step saves the order as sent, its line in the history and the message's row in the mailbox outbox ([Drafts and Undo Send](./inbox-and-mailboxes.md#drafts-and-undo-send)).
3. The message goes right after that step. **Send** pressed twice, or again after a lost answer, sends one message.

When the mailbox refuses the message, the page shows the reason and the order says again what it said before: one sent for the first time is a draft, and one sent before keeps its earlier sending. The same happens when the message is given up later, for example after Gmail was too busy three times. The order's history then says that the email could not be sent. An order that changed in between (cancelled, goods received) stays as it is.

### Purchase orders that wait for goods

An order cannot be cancelled or closed short while a draft or checked purchase entry names it
(`order_has_waiting_entries`, naming the bills; `PurchaseEntryRepository.waitingOnOrder`). Posting an entry reads its
order again in the same transaction and refuses one that is cancelled or closed short (`order_not_open`), so the entry is
posted without the order, or not at all.

### The last price paid

Each line of a purchase entry keeps its price before GST for one piece or metre (`unitPriceExGstINR`, core
`unitPriceBeforeGst`: the line's taxable value over the units it bills, to the paisa), whether the bill printed its prices
with GST or without. The latest posted line of an item that was not free on the bill gives its last price
(`PurchaseEntryRepository.lastPurchases`), which these read:

- the entry's warning that a price is above the last bill by more than Settings allows (`price_jump`);
- **Last cost** in the item picker, the purchase entry, the purchase order and the reorder list;
- the price a new line starts from, and the agreed price of an order made from the reorder list.

An item with no price known reads empty everywhere, never ₹0. An order made from the reorder list keeps such a line with
no agreed price (`agreedPriceINR: null`); the draft is saved, counts the line as nothing in its value, prints `—` for it,
and can't be sent until the price is typed (`agreed_price_missing`).

A purchase order's GST is an estimate: each line takes the rate the item's own HSN has in RS-HSN-RATES on the day the
draft is saved, at its agreed price (`hsnRateOn`). A line with no price or no HSN adds no GST. The supplier's bill sets
the real tax.

Release step `0111-last-prices-paid` gives the lines saved before the price was kept theirs.

## What a supplier is owed

One sum, the balance of the supplier's ledger, is behind every screen that says it (`SupplierDues` in `apps/api/src/purchasing/supplier-dues.ts`, over core `payablePapers` and `supplierOwedINR`):

- **What counts.** Posted purchase entries at their total with GST, posted expense bills at theirs, and issued self-invoices at their value before GST (the tax on a reverse-charge supply is the company's own to pay). Each counts less its payments, the TDS kept back, the supplier's credit notes, advances set against it and set-offs. A self-invoice made for a bill from abroad is that bill's tax document, so only the bill counts.
- **Paid beyond what is owed.** A bill lowered by a debit note after it was paid counts as a minus: the supplier owes that much back.
- **Set-offs recorded only on the business's account**, before set-offs settled bills, are taken off too, and are rows of the statement.
- **Where it is read.** The suppliers list (**We owe**, and the **Owed money** filter), the supplier's page and its statement's last balance, the business list and page, a set-off, and the tiles of Purchase entries. **We owe suppliers** there adds what each supplier is owed; one who owes the company back is not netted against the others. For a person who works at some locations it counts the bills of those locations.
- **Bills from before the books started** count at what was unpaid on that day ([Opening balances](./businesses-and-zones.md#opening-balances)). They are on the statement as **Opening balance**, age from their due day, and are paid from **Record payment**.
- **Unpaid bills** (Stock › Reports) lists every bill with something left on it, self-invoices and opening bills included. Each opens its own page; an opening bill opens the supplier's.

## Paying small suppliers in time

The Micro, Small and Medium Enterprises Development Act 2006 (section 15) gives a buyer a limited time to pay a micro or small supplier, and income tax counts what is unpaid past that time as an expense only in the year it is paid.

### The supplier's registration

**Udyam (MSME) registration** on the supplier form (`/suppliers/new`, `/suppliers/:id/edit`) holds what the supplier answered: **Not asked yet**, **Not registered**, or **Registered** with the Udyam number, the size (micro, small, medium), what they do (makes goods, gives a service, trades) and the days to pay agreed in writing, if any. It is `msme` on the supplier: absent while nobody has asked, null for none. The supplier's page shows it under **Supplier details**, and a change is in the activity with the old and the new answer. A supplier outside India is not asked. The Businesses form does not ask either and leaves the answer as it is.

### The last day of a bill

`payByLaw` (`packages/core-domain/src/purchasing/small-supplier.ts`) counts it from the day the goods or service were taken:

| Agreed in writing             | Last day to pay                                                       |
| ----------------------------- | --------------------------------------------------------------------- |
| Nothing                       | The law's own days: goods taken on 1 November are paid by 16 November |
| Days within the law's most    | Those days                                                            |
| More days than the law's most | The law's most                                                        |

- **The day it counts from** is **Goods received on** for a purchase entry, and the bill's day for an expense bill, a self-invoice and a bill from before the books started.
- **Who it covers.** A micro or small enterprise that makes goods or gives a service. A medium enterprise, a trader and a supplier with no registration are left out. The payment terms on the supplier are not an agreement in writing, so they never move the day.
- **The days, the sizes and the activities** are rule data, `RS-MSME` ([Tax rule sets](../accounts/tax-rule-sets.md#rs-msme-paying-small-suppliers)), looked up by the day the count starts.
- Nothing of it is stored or posted. It is worked out each time it is read, so a corrected registration shows at once on every bill.

### Where it shows

| Place                                              | What it says                                                                                                                                        |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| A purchase entry's page, an expense bill's page    | The bill's last day while anything is left to pay: blue before it, yellow in the last seven days, red after it                                      |
| **Record payment**                                 | The same line for the bill chosen                                                                                                                   |
| The supplier's page                                | The bills past their last day added up, else the first one due. With money owed and nobody having asked about the registration, it says to ask them |
| [Worklist](./worklist.md), Purchases               | A row for each bill in its last seven days or past them, for people who may pay suppliers                                                           |
| Accounts › Reports › **Unpaid to small suppliers** | What was unpaid when a year ended, for the CA ([Unpaid to small suppliers](../accounts/reports-and-report-builder.md#unpaid-to-small-suppliers))    |

Interest on late payment (section 16 of the Act) is not worked out.

## Stock value on a past day

The stock valuation report (`GET /admin/stock-reports/valuation?asOn=`) and the year close read
`StockReadRepository.valuationAsOf`. A day's units are on hand now less every move dated after the day; their value is
what each cost layer held that day, its pieces left now plus every draw on it dated after the day. "Dated"
is the day the books date the thing by, so the report ties to the books' Stock in hand:

- each stock move keeps `docDate` beside `createdAt` (the moment recorded): the writer's `on`, else the India day of
  its `at`; a purchase entry passes its goods-received day and a parcel's sale its shipped day, as their books
  vouchers (the purchase voucher, the parcel's tax invoice) do;
- each cost layer keeps `docDate` (`createLayer(layer, context, on)`), and each draw keeps `on` beside `at`
  (`consumeLayer`, `consumeFifo`, `releaseFifo`);
- a move or layer without `docDate`, or a draw without `on`, counts from the moment it was recorded.

A March bill posted in April is therefore in the 31 March value, as it is in the books.

## Quantities and money

- **Units.** A product is sold by the piece or by the metre (`Product.soldBy`). Every stored quantity is a whole number of its unit: pieces, or tenths of a metre. `2.55 m` is refused; `42.5 m` is stored as `425`.
- **Buckets.** On hand, held (on hand but not for sale), in orders (`reserved`: kept for orders and transfers) and free to sell (on hand − held − in orders). The shop reads only free to sell.
- **Cost.** Before GST for a regular supplier, the full price for composition or unregistered suppliers; freight on a bill is shared across lines by value. Cost and stock value are sent only to holders of `stock.cost`.
- **Sizes the books hold.** One voucher line holds at most `BOOKS_PAISE_MAX` paise (₹1,000 crore, `packages/contracts/src/common.ts`), a technical ceiling shared with the ledger. A purchase entry or order line takes at most `LINE_UNITS_MAX` stock units and `UNIT_PRICE_INR_MAX` a unit, a return line the same units, and a bill's freight and printed total at most the ceiling, so quantity × price stays exact. A purchase entry, a purchase order (with its estimated GST) or an expense bill whose total is more than the ceiling is refused at Save (`bill_too_large`, `order_too_large`, `expense_bill_too_large`).

## Settings › Purchases and stock

`GET` and `POST /admin/settings/inventory`. A save carries the `updatedAt` it was read with (`expectedUpdatedAt`) and is refused `stale_version`, naming who saved first and when, once someone else has saved. Every change is a sentence in the audit log. The page holds:

| Setting                                                               | Who may change it | Notes                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Purchase entry steps: Who may do it                                   | Super admin only  | Make the draft, check goods, post, record payment: anyone with the step's permission, or one role holding it                                                                                                                                    |
| Purchase entry steps: Must be a different person from the step before | Super admin only  | Check, post and payment can each need a person other than the one before                                                                                                                                                                        |
| Books closed up to                                                    | Super admin only  | Reads and sets the month locks of purchases and stock ([Periods and locks](../accounts/periods-and-locks.md#books-closed-up-to)): a month's last day, from the books' first month to the last that is over. An earlier day, or none, asks first |
| Price change warning                                                  | `setting.edit`    | % above the last bill                                                                                                                                                                                                                           |
| Margin floor                                                          | `setting.edit`    | % after GST; lines under it warn                                                                                                                                                                                                                |
| Held stock reminder                                                   | `setting.edit`    | Days before a held row turns yellow and reaches the bell                                                                                                                                                                                        |
| Unpaid bill alert                                                     | `setting.edit`    | Days after the bill date                                                                                                                                                                                                                        |
| Default payment terms                                                 | `setting.edit`    | For a new supplier                                                                                                                                                                                                                              |
| Default delivery place for orders                                     | `setting.edit`    | The location a new purchase order delivers to, and where reorder-list orders go (`defaultDeliverToLocationId`; none: the default stock location)                                                                                                |

"Super admin" is the Administrator role. A change to the step rules or the books-closed date from anyone else is refused (403) and written to the audit log. A step role must hold the step's permission. A step whose role was deleted is closed until the super admin chooses again, so a deleted role never opens a step to everyone. The closed day is not kept with these settings: the page also sends the day it showed (`booksClosedSeen`), and when a lock has moved that day meanwhile, or a page of an older version doesn't send it, a change of it is refused `period_lock_changed` and nothing on the page is saved.

## Purchases at a location

Every purchase names one of the business's locations: a purchase order's **Deliver to** (`deliverToLocationId`), a purchase entry's **Received at** (`locationId`) and a purchase return's **Sent from** (`locationId`). The choices are the reader's active locations that hold stock, from `GET /admin/purchases/places` (`index` or `create` of `purchase`, `purchase_order` or `purchase_return`, or `setting.index`; no stock value). With one location, the choice is filled in and fixed.

| Document        | Where it starts                                                                                                  | What follows from it                                                                                                                                                   |
| --------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Purchase order  | Settings' default delivery place, else the location picked in the header, else the reader's first                | The printed Deliver to: the location's name over its address (`deliverTo`). An order with no location prints the text its `deliverTo` holds.                           |
| Purchase entry  | The order's Deliver to (`receive-draft` fills `locationId`), else the header's location, else the reader's first | On posting, the stock moves, the FIFO cost layers and the journal lines go there. Can change until the entry is posted.                                                |
| Purchase return | The entry's Received at                                                                                          | Only the entry's pieces at that location can go back, whether the entry or a transfer brought them there; sending takes them out there and books the debit note there. |

- **Tax.** A bill's GST follows the GSTIN that receives the goods, the registration the Received at location falls under by the books' one rule (`GstLocations.registrationOf`): its own GST registration when it has one (a store in Tripura gets IGST from a West Bengal supplier), else the home registration, for a location in that registration's State. A location in another State with no registration of its own follows the home registration too. Composition is read on the same GSTIN. Where the company's GSTIN decides and no shop GSTIN is saved, the entry is refused `shop_gstin_needed` ("Save the shop's GSTIN in Settings › Shop details before entering purchases."); no State is assumed.
- **Checks.** The API refuses a location that is inactive or holds no stock (`location_unknown`) and one outside the person's reach (`location_out_of_scope`); an entry with no Received at and no order to take it from is refused `received_at_required`. `GET /admin/purchase-returns/returnable?locationId=` counts on hand, held, in orders and what is left of the entry's pieces at that location, and names pieces that are at another location in its cap reason.
- **Reorder list.** Orders made from the reorder list deliver to the default delivery place, else the default stock location.
- **Records without a location.** Release migration `0022-purchases-at-a-location` gives every order, entry and return that names no location the default stock location, where its stock is counted, and sets the default delivery place to it when none is set.
- **Supplier payments** post at the default stock location, on a day from the books' start to today; the bill's own day is never after today when the entry is posted ([The days a person gives the books](../accounts/general-ledger.md#the-days-a-person-gives-the-books)). A payment dated in a month shut for its part of the books follows the late-document rule: the refusal offers the first open day, the pay pop-up asks "Book it on _day_?" with the reason, and the payment is sent again with `bookOn`; the payment keeps its own day. Holders of Close and lock months post into a month closed for staff. A payment by transfer, UPI or cheque names the bank it leaves when the books have more than one (**Paid from**), and is booked to that bank; its bank shows on the entry's Payments tab, on its voucher and on the print. A supplier's refund on a return names the bank it arrived in the same way (**Received into**). A payment in cash names the cash it leaves where there are several, and above the day's limit for one person asks for an exception or "paid anyway" first ([Cash paid to one person](../accounts/cash.md#cash-paid-to-one-person)).
- **A late entry's page.** A posted entry whose entry in the books is dated another day than the goods were received, or whose input tax waited for the first unfiled return, says so under its title (`PurchaseEntryRead.booked`, read from its vouchers each time the entry is read).
- **A draft keeps the days it is given**, also a day to come or one in a locked month, so staff can write down goods that came ten days ago. Posting judges both days: goods received after today are refused (`received_in_future`), and a shut month offers the first open day.
- **Where a bill goes, in two lines.** Under **Goods received on**, and under a posted entry's title, `PurchaseTwoPlaces` is said in words: **Books**, the day the goods came, with that month's accounts open; **GST credit**, the month whose GSTR-3B claims it, with the reason when an earlier month's return is already filed. The form asks `GET /admin/purchases/entries/two-places` again at each day, supplier and location picked; nothing is stored. A draft's calendar holds every day from the books' start to today, whoever writes it, and the lines are said for all of them; how far back a person may date an entry is judged at **Post to stock** ([Date rules](./date-rules.md#how-a-day-is-judged)).
    - The books' line is left out when the day's month is shut to the person (posting offers the first open day) or before the books are set up. Once that month is shut, the line under a posted entry doesn't call it open.
    - The credit's line is left out when there is none: a supplier who isn't registered as regular, a buying GSTIN under composition, or a bill whose last day to claim is over. A quarterly GSTIN's return is named by its quarter's last month. A bill a return has claimed names that return.

## Pieces moved between locations

A purchase entry's line makes one cost layer where its goods come in. A transfer takes pieces off it and makes layers at
the place they arrive. Those layers keep the entry and the line the pieces were bought on (`purchaseInvoiceId` and
`entryLineId`; core `boughtOnLine`), so the pieces can still go back to their supplier.

- **A return** takes the entry line's pieces from every layer they are in at Sent from, the oldest first
  (`drawEntryPieces`), and keeps which layers it drew on its line.
- **Held pieces** leave from where they are held. Return to supplier on Held pieces opens the form there; another Sent
  from offers nothing.
- **Another GSTIN.** The supplier's credit note goes to the GSTIN on their bill, which took the input tax. From a location
  under another GSTIN nothing can go back until the pieces are transferred to a location of the first.
- **Voiding an entry** needs every piece on the shelf the entry received it at. Pieces transferred away and back are there
  again. Pieces at another location block it (`void_stock_moved`).
- **Copied value.** The entry and line are copied to the new layer when the transfer is received, and to the layer of goods
  a supplier sent back. A posted entry's lines never change, so the copy stays right.
- **Transfers received before the link was kept** get it from release step `0112-transferred-pieces-entry`, worked out
  from the transfer itself. Two layers of one transfer line with the same age, cost, GST rate and pieces that came from
  different entries can't be told apart: they stay without the link and the step names them.

## What a purchase return gives back

A return gives back what the supplier's bill charged for its pieces, in the bill's own figures (core `computeReturnTotals`):

- **Value:** the line's value before GST with its share of the freight.
- **GST:** what the bill charged on both, each at its own rate. It is the same for a buyer who can't claim the GST, such
  as a company under composition: the supplier credits the GST it charged, and the books take it out of the cost the
  goods went in at.
- **In parts:** each part takes its share of what the returns in force left of the line, in every column, and the last
  pieces take all of it. So a line that goes back piece by piece gives back exactly what the bill charged for it.
- **When it is worked out:** on the form, and once more in the transaction that sends the return or writes it off
  (`returnByItsBill`). Returns that were sent, settled or written off count; drafts and cancelled ones do not.

The bill's own round off is not part of any return.

## One supplier credit note for several returns

A supplier may send one credit note for several purchase returns. Settling a return with a credit note
(`POST /admin/purchase-returns/:id/settle`) takes the note's own date (`noteDate`) and the total printed on it
(`noteTotalINR`); each return keeps its own share (`amountINR`).

- **Never beyond its total.** The shares of every return the note settles never come to more than its total (core
  `creditNoteShare`, `credit_note_over_total`). A total typed wrongly is corrected by typing it with a later share, never
  below what is used (`credit_note_below_used`).
- **One note.** A note is known by its supplier, its number however typed, and the GST year of its own date. It is one
  record in `supplierReturnNotes` (its key in `once-per.ts`), written in the settlement's own transaction. When two
  returns take a share at the same moment, the one that lost reads the note again.
- **After a refusal** (a locked month, someone else's change) **Settle** reads the return and the note again and keeps the
  amount as it was typed. When less is left than was typed, the amount comes down to what is left and the pop-up says so.
- **A note that can't be read.** When the check whether the note is used already fails, the pop-up says that it could not
  be checked, and the server still refuses a share beyond the note's total.
- **The pop-up** shows how much of the note is used, on which returns, and what is left.
- **Copied value.** The note's used amount is the sum of the shares kept on its returns, written with each share. Shares
  settled before totals were kept are counted.

The note posts nothing by itself: sending the return already took its amount off what the supplier is owed. The register
of supplier papers does not hold these notes; it holds the credit notes recorded on expense bills.

## What the goods check kept out

Posting an entry puts the whole bill's cost in Stock in hand, and makes a return draft for the damaged pieces and a claim
draft for the missing ones (`origin: 'goods_check'`). Those pieces never entered stock, so until their draft ends, their
cost stands there with no pieces behind it. The draft ends one of two ways (core `kept-out-rules.ts`):

- **Sent** (`purchase_return.send`): the supplier owes their value back.
- **The supplier will not take them back** (`purchase_return.settle`): their cost is written off. The page shows this
  button on the draft, and on a sent one that was cancelled.

**The draft stays.** Its pieces and its location can't be changed (`goods_check_lines_fixed`) and it can't be deleted
(`goods_check_return_stays`). The reason, the note and the photos can change.

**The write-off** (`POST /admin/purchase-returns/:id/write-off`, `PurchaseReturnWriteOffService`) is dated today and moves
no stock:

| Entry (key)                                       | Debit                               | Credit                                       |
| ------------------------------------------------- | ----------------------------------- | -------------------------------------------- |
| `purchaseReturn:<id>:written_off:<write-off>`     | Stock lost, damaged and written off | Stock in hand                                |
| `purchaseReturn:<id>:written_off:<write-off>:itc` | Stock lost, damaged and written off | Input CGST and SGST, or IGST, as on the bill |

- The input tax follows the rule of a stock write-off (`reversesInputTax`). Its entry has the source
  `purchaseItcReversal`, by which GSTR-3B lists it as taken back. A bill whose tax can't be claimed has that tax in the
  cost, so there is no second entry.
- The supplier is still owed the whole bill.
- The return becomes `cancelled` with `writeOff` (the day, the reason, who, the amounts and the entry numbers, kept as on
  that day on purpose) and reads **Written off**.
- Missing pieces that are written off stay claimed: they can't be claimed a second time. A cancelled claim whose pieces
  are on another claim can't be written off (`return_claimed_again`).
- The purchase entry can't be voided while the write-off stands (`void_return_written_off`). Both steps save the entry, so
  of a void and a write-off at the same moment only one goes through.
- Written off before the books were set up, it waits in **Post them**.

**Undo the write-off** (`POST /admin/purchase-returns/:id/write-off/undo`) turns both entries round, dated today, and gives
the return back the status it had. It is refused once the GST return of the write-off's month is filed (`undo_gst_filed`).

**A return typed by hand** for "Damaged on arrival" takes good pieces out of stock. When the goods check's own draft covers
the same line, the form names that draft and asks the person to tick that they have seen it; the API refuses the save
without it (`goods_check_return_open`, `acceptedCheckReturnIds`).

## Cancelling a sent purchase return

A sent purchase return can be cancelled while nothing is settled on it. **Cancel this return** (`purchase_return.send`) sits beside Purchase return note PDF (Debit note PDF on a return sent before the `PR` series, which keeps that paper) and Challan PDF on such a return. The return's page, its total and its row in an entry's list of returns name the paper the same way.

Its pop-up's checks come from `GET /admin/purchase-returns/:id/undo?on=<day>` (`PurchaseReturnUndoService.checks`):

- **Settled with the supplier?** Any settlement refuses it: their credit note, a refund, a later bill or a write-off (`purchase_return_undo_settled`).
- **Books for the day.** The purchases part of that month must be open, with no GSTR-3B or CMP-08 filed for the registration the debit note posted under (`LedgerService.dayOpenFor`). Refused with `purchase_return_undo_books_locked`.
- **The cost layer they left from** must still be there for goods that never left (`purchase_return_undo_layer_gone`).

`POST /admin/purchase-returns/:id/undo` makes the same refusals, and refuses a return that isn't sent (`purchase_return_undo_not_sent`).

- **The goods never left** (today): each line goes back onto the cost layers it left from (`releaseFifo`; the return's line keeps them in `drawn`) at the place it left, held again when it came from a hold: an open hold has this return's pieces added, and one that closed since (returned, released or written off) opens again with only these.
- **Goods sent back by the supplier** (the day they arrived, from the day sent to today, on the admin's date picker; Arrived at, one of the reader's stock locations; courier and docket): an inward move and a `return_restock` layer at the same cost, dated the day they arrived, which keeps the entry and line they were bought on, so they can be returned again. A claim for goods that never came, or the goods check's own pieces, moves no stock, so this answer is greyed for them.

Either way, in one transaction:

1. The debit note's entry (`purchaseReturn:<id>`) is reversed under `purchaseReturn:<id>:cancel` by `LedgerService.reverseForDocument`, so the input tax taken back is claimed again.
2. The entry's `creditedINR` is worked out again without it.
3. The return becomes `cancelled`, with `cancellation`: how, the day, where it arrived, the courier, the reason, who (their name as on that day, kept on purpose) and the reversing entry.
4. The return's note and its challan keep their numbers.

The page then reads Open ₹0, Cancelled, with a red line under the lines saying what was done.

A cancelled return does not count:

- as returned or claimed in what can go back;
- in a purchase entry's void or its "sent returns";
- in the books catch-up (its write-off does);
- in the supplier's year.

The supplier statement keeps its debit note on the day it was sent and gives the total back on the day of the undo (`debit_note_cancelled`).

`purchaseReturn` is in `DOCUMENT_SOURCES`, so its entries show "Change this through its document.". A supplier's refund on a debit note (`purchaseReturn:<id>:refund:<settlement>`) has no undo, so its entry stays editable.

## Who sees which purchase, count and adjustment

A user sees and acts on the documents of the locations in their reach (`LocationsService.scope`: the super admin and anyone who may see all reach every location; others where they work). Records with no location (a count of every location, an adjustment that names none) are visible to everyone.

- **Lists.** Purchase orders (by `deliverToLocationId`), entries and their tiles, returns, stock counts and the Approvals queue keep the reader's locations (`DocumentListFilter.reach`).
- **Records.** The global `LocationReachGuard` answers a record at another location exactly as a missing one (404 with the route's own "… not found"): `admin/purchase-orders/:id`, `admin/purchases/entries/:id` (receipt print included), `admin/purchase-returns/:id` (debit note and challan prints included), `admin/purchase-returns/for-entry/:entryId`, `admin/stock-counts/:id`, `admin/stock/adjustments/:id` and `admin/stock/approvals/:id`, with every route under them.

## The stock list's columns

Stock › All stock (`GET /admin/stock`, `StockService.list`) shows one row per item. The category sits beside the SKU, and under it the page says where pieces are: "1 being checked for an order", and one line for each reason pieces are held ("1 held: at an exhibition").

| Column        | What it counts                                                                                                                                                                                                                        |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| On hand       | Pieces that are ours, wherever they stand, held and being-checked pieces included                                                                                                                                                     |
| Held          | Pieces there and not for sale; `heldBy` adds the open holds up by reason (`StockHoldRepository.openByReason`)                                                                                                                         |
| In orders     | Pieces kept for orders that are not invoiced yet                                                                                                                                                                                      |
| Free to sell  | On hand less held and kept for orders                                                                                                                                                                                                 |
| Sold, to ship | Pieces sold on a tax invoice that no parcel has taken (`soldToShip`). They left On hand on the invoice's day, so they are in none of the other columns, although the pieces are still in the building until the courier collects them |
| Status        | In stock, Low stock, Out of stock or Made to order, by Free to sell. The Low and Out tiles, buttons and the reorder list count the same way                                                                                           |
| Value at cost | On hand at the cost of its layers, for a reader who may see cost                                                                                                                                                                      |
| Last received | The day of the newest cost layer with its age under it, and the oldest piece's age when an older piece is still there (red past 180 days)                                                                                             |

**Free to sell** means the same everywhere in the admin: this list with its tiles and buttons, Stock by location, the reorder list, the Adjust window and its line in the log, Product Stock Report on the home Dashboard, and Running out soon in Insights. The shop's own figure, which its badges and its Back in stock date follow, also leaves out the free pieces at locations whose stock stays off the website (`websiteFreeToSell`).

**Being checked** (`beingChecked`) is the pieces on a started stock-out note (printed, or with a piece marked) that is still open; a piece left out is not counted. They are inside On hand and In orders. **Sold, to ship** is worked out by core's `soldToShip` each time the list is read: for every order that is Placed, Processing, Packed, Shipped or Out for delivery and has a stock-out note that became a tax invoice, the pieces that note sold, less the pieces of the same line already in a parcel. Nothing is stored for either figure, so they cannot differ from the notes and parcels. The **Sold, to ship** button keeps the list to items with such pieces and shows how many pieces there are (a cut of fabric counts as one). The export carries both figures and the oldest piece's age.

Below desktop width (1200 pixels) each row is a small card and nothing scrolls sideways (as every list on the shared table does; see [Forms, tables and CRUD](./forms-tables-and-crud.md#column-widths)).

A hold's reason is one of `HoldReason`: Waiting for supplier, Photoshoot, Store display, Quality check, At an exhibition, With a tailor (all six offered in the Adjust window), Damaged (from a checked return) and Missing from the shelf (from a stock-out note).

A stock count shows the same two figures on its lines while it is open: pieces being checked are still ours and are counted with the shelf, and pieces sold and waiting to ship are left out, because the expected figure does not include them.

## All Stock by location

Stock › All stock has a **Location** choice first in its filter row: All locations (the company's totals) or one active location that holds stock. It starts on the location picked in the header (All locations when the header is on All locations or on a location that holds no stock), and changing it on the page leaves the header as it is. The choices come from `GET /admin/stock/places`: every active location that holds stock, each marked `inReach` when the reader works there. That route needs any of `stock.index`, `stock.adjust`, `stock.hold`, `stock.approve`, `stock_count.count`, `stock_count.create` or `setting.index`, so a Location manager without Settings rights gets the list too.

With a location, `GET /admin/stock?locationId=` answers that location's figures: on hand, held and kept for orders come from its own stock rows (`locationStock`), and Low, Out, Held, Sold to ship, Older than 180 days, the tiles, the export and value at cost follow (being checked and sold, to ship read that location's stock-out notes). An item is listed at a location once it has had stock there. Older than 180 days and value at cost read the cost layers kept there; cost layers that name no location count as the default stock location's. The answer's `scope` says whose figures they are, whether the reader works there (`inReach`) and whether value at cost shows (`seesCost`).

| The reader                             | Quantities | Value at cost (with `stock.cost`) | Changes                            |
| -------------------------------------- | ---------- | --------------------------------- | ---------------------------------- |
| At a location they work at             | Yes        | Yes                               | Adjust, hold, receive, count there |
| At a location they don't work at       | Yes        | No                                | None: view only                    |
| On All locations, working at every one | Yes        | Yes (the company's)               | Adjust asks which location first   |
| On All locations, working at some      | Yes        | No                                | Adjust asks which of theirs first  |

- **View only.** At a location outside the reader's reach the page shows the note "View only. You don't work at _location_: you see its quantities, not its cost, and can't change its stock. To get pieces from it, use **Request stock**." There is no value column or tile, no Export, and each row keeps only its stock history.
- **Actions at the location.** Adjust opens at the chosen location with that location's figures, and sends it as `StockAdjustmentWrite.locationId`. On All locations the popup asks for one of the reader's locations first (filled in when they have one) and then shows its figures and holds. Receive opens a purchase entry with `?location=`; Start a stock count opens Count where on that location.
- **Judged where it happens.** The API refuses or allows a write-off, addition, hold or release on its location's own on hand, held and kept for orders; an item never split by location counts as the default stock location's. A request is judged again as it is approved, on the stock of the place it was asked for: 10 pieces at the warehouse never cover 2 that have left the store.
- **The place's own row has the last word.** Whatever takes pieces out of a place (a write-off, a hold, a count's shortage, a return to a supplier, the void of an entry, a transfer keeping or sending them) moves them with `guardLocation`: in the transaction, the place's `locationStock` row covers the move or refuses it. Two approvals at one moment for the same last pieces: one goes through. The refusal (`stock_short_here`) says how many are there now: "Gariahat store has 0 of ST-TNT-01 free now: 0 on hand, 0 held and 0 kept for orders. Nothing was changed."
- **Holds have a place.** A hold keeps its location (`StockHold.locationId`): an adjustment's, a transfer that arrives damaged at the receiver, a customer return where it came back. A release or a write-off of held pieces happens where its hold is (a hold with no location: the default stock location), and `GET /admin/stock/items/:variantId/holds?locationId=` lists the holds at one location.
- **A hold's pieces leave it once.** The step that takes pieces from a hold (a release, a write-off of held pieces, a return to the supplier) reads the hold inside its transaction and judges it there. Of two at the same moment, the second is refused when the hold is closed (`adjust_hold_closed`, `hold_closed`) or holds fewer pieces than it takes (`adjust_over_hold`, `return_pieces_moved`), and nothing moves. What an item says it holds is always what its open holds add up to.
- **One item's page.** Someone who doesn't work at every location sees the cost layers at their own locations only, and no company value or cost breakdown.
- **Held stock by location.** Stock › Held stock has the same **Location** choice first in its row, starting on the header's location and changed on the page only. `GET /admin/stock/held?locationId=` lists the holds kept there (the default stock location also lists holds with no location), with the counts per reason, and answers `scope` (`locationId`, `inReach`). At a location the reader doesn't work at, the page shows the same view-only note and no Release, Return to supplier or Write off.
- **A link to a location's stock.** `/stock?location=<id>` opens All Stock on that location (the stock panel on an order card links its store names this way).

## Who sees which location

Quantities at every location are open to everyone who may see stock, read-only; a location's documents and every change stay with the people who work there.

- **The header switch** lists every active location. The reader's own are theirs to pick; the rest show greyed with a lock and are never picked, with the hover "You don't have access to this location" (`LocationChip.elsewhere`). Someone who cannot switch sees a fixed chip: their location, with no list.
- **Request stock** offers only the reader's own locations as "for" (the server refuses any other); "from" is any other location.
- **Transfers › Stock by location** shows one column per location, with Request stock and Send stock.

## Stock for the website

The shop sells only free stock at the active locations that hold stock and ship online orders (Settings › Locations › **Ships online orders**, whose help line says so), the locations online orders are sent from. A saree held only at a store that doesn't ship shows Sold out on the shop.

- **The figure.** Each variant keeps `stock.offWebsite`: its free pieces (on hand less held and kept for orders) at every other location. The shop's free to sell is `quantity − held − reserved − offWebsite`, never below nought (`websiteFreeToSell` in core; a shipping location sold below zero means none online, not an error page), used by cards, the product page, the cart, sets and free items, the late-payment check on a shop order, and the Notify Me email.
- **Kept with every move.** Each stock move says whether its location's stock stays off the website (`LocationStockMovement`, which reads the locations on every move), and the variant's `offWebsite` moves in the same update as its totals.
- **Checked as it is taken.** A shop order takes a piece only while the website may still sell it, in the same update that takes it (`guardWebsite` on `StockMovementPort.move`), and only from a place that has it (`guardLocation`). Two shoppers paying for the last online piece at the same moment end with one order, even while a store that doesn't ship has another.
- **A location below zero.** An item with more pieces kept for orders or held at a location than it has there is a row on the [Worklist](./worklist.md) of the people who work there and may adjust stock, until the location has enough again.
- **When a location's switches change.** Turning Ships online orders, Warehouse or Active on or off works every variant's figure out again from its split by location (`StockMovementPort.recountOffWebsite`). The location's save asks for it in the same write, on the location's own row (`WebsiteStockQueue`): the API counts at once and the worker counts again on its next pass, so a count is never lost and a move under way is caught. Each count asks, in its own transaction, for the changed products' search entries and sets.
- **Admin orders** count the website's stock too: free at the locations that ship online orders, as the shop counts it. **Counter sales** count only the counter store's own free stock. See [Counter sales](../accounts/counter.md) and [Admin ordering](../business-flows/admin-ordering-and-zones.md#kept-stock).
- **Back in stock** never starts for pieces freed at a location whose stock stays off the website.
- **Release.** Migration `0023-website-stock-ships-online` places stock that has no location at the default stock location, works the figure out once, and queues the changed products for search. Moves also place that stock before their first move, named or not.

## Settings › Shop details

`GET`, `PUT /admin/settings/shop-details` and `GET /admin/settings/shop-details/impact?gstin=`. The page shows how the shop names itself on business documents. The **phone** and the **email** are typed here; the rest is typed on one page each and shown here as text with the way there ([When a detail changes](./detail-changes.md#each-detail-is-typed-in-one-place)):

| Shown                                     | Changed in                       |
| ----------------------------------------- | -------------------------------- |
| Legal name, trade name, PAN               | **Settings › Company**           |
| GSTIN and its State                       | **Settings › GST registrations** |
| Address (the principal place of business) | **Settings › Locations**         |

One record (`shopDetails`, `_id: 'shop'`) holds the phone, the email, the home registration (`registrationId`) and the principal place (`locationId`). Every read of the shop's details goes through its repository, which adds the names, the GSTIN and the address from where they are typed (`shopDetailsNow`), so a purchase order, a goods receipt and a debit note print what those pages say. Names and addresses print as saved, never translated.

| Who                                                   | What they get                                                                                                                        |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `shop_details.edit` (the Administrator role holds it) | Open boxes, Save and Cancel                                                                                                          |
| `setting.index` without it                            | The same page read only, with a note naming the permission. A `PUT` from them is refused (403) and written to the audit log          |
| One person who needs it without the rest of a role    | A small role holding only `shop_details.edit`, added on the user's page (the Roles block explains this); the same works for any code |

- **Checks.** A phone of 8 to 15 digits, and an email that reads as one. The page checks as it is typed; the API checks again.
- **Home State.** The GSTIN's State is the home State for purchase tax: suppliers in the same State charge CGST + SGST, the rest IGST. Until a GSTIN is saved there is no home State: `homeStateCode` and `homeStateName` are null, the State box is blank, saving a supplier or a purchase entry whose tax depends on it is refused `shop_gstin_needed`, the supplier form's GSTIN line names the State without a tax (`taxType` null from the GSTIN check), and the purchase register's place of supply is blank. When the home registration takes a GSTIN of another State, every registered supplier whose tax type changes is worked out again at once, draft entries take it on their next save, and posted entries never change.
- **Another GSTIN.** The home registration's form on **Settings › GST registrations** asks before it takes another GSTIN, showing old → new, the State ("none" before the first one), which suppliers move between CGST + SGST and IGST (from the impact call), and that documents already sent keep their details. Once papers carry the GSTIN it stays, and the new one is added as another registration. Phone and email never ask.
- **Forms that start from it.** A new business, supplier or location starts its State at the home State read here (`GET /admin/settings/shop-details`, for readers with Settings access); it starts empty while there is none, and an edit keeps its own State.
- **Saving over a newer copy.** Each save carries the `updatedAt` it was read with; a save over a newer copy is refused (409) naming who saved and when.
- **Documents keep what they printed.** A purchase order stores the shop lines it was sent with (`shopSnapshot`); its PDF always prints that copy, and a re-send keeps the first one. Drafts print the details as they are at the time. Until the company is set up, documents print the Brand Kit's shop name.
- **A supplier saved in the same moment.** A supplier's tax type is worked out from the home State inside the supplier's own save, which takes a turn with a change of the home State: whichever is saved second sees the first, so no supplier keeps the tax type of the old State.
- **Edit log.** Each save writes one sentence with the old and the new phone and email. A home State that moves is a line of its own, naming how many suppliers moved.

## Stock adjustments

Adjust stock takes pieces out, adds them, or holds and releases them. A write-off or addition by someone without `stock.approve` waits in Approvals; with it, it applies at once.

- **What happens to removed pieces.** "Written off: input tax credit reversed" (the default) or "Kept, held as damaged". Kept pieces become a hold with the reason Damaged, which never waits and posts nothing. Pieces already held are always written off.
- **The note before saving.** The popup's preview shows the `SA/…` number the adjustment would take and, once the books are set up, its journal voucher number and the input tax it reverses. Nothing is taken until it applies (`DocumentNumbersService.preview`).
- **Where it happens.** An adjustment happens at a location (`StockAdjustmentWrite.locationId`): the one named, else the location picked in the header, else the person's first location that holds stock, else the default stock location. A write-off draws the oldest cost layers at that location only (layers that name no location count as the default stock location's); found pieces come in there; the journal voucher is booked there; a reversal goes back there. A count's corrections do the same at the count's location (every location: the default stock location).
- **When it applies.** In one transaction: the `SA/…` number is taken first (the stock ledger row and an added cost layer carry it), the stock moves, and one journal voucher posts: stock loss against stock in hand at cost for a write-off (the reverse for an addition), plus the input tax taken back for damage, loss, free samples, recounts and other write-offs (s.17(5)(h)). The tax is the cost at the oldest layers times the item's GST rate for its HSN; an HSN with no rate reverses nothing. Before the books are set up the number is taken and nothing posts. The adjustment keeps its number, outcome, input tax reversed, journal voucher and what it changed (on hand before and after, and the cost layers drawn or made with their source documents).
- **Its page.** `/stock/adjustments/:id` shows Details, the edit log (asked, approved or made, the voucher posted, reversed) and What it changed: stock ledger, cost layers, stock reports and input credit. Cost, value and input tax show only with `stock.cost`. Print uses Settings › Document formats › Stock adjustment. Stock history and the Approvals list link to it.
- **One decision at a time.** Approve, Reject and Reverse first take the request inside their transaction (`AdjustmentRequestRepository.claim`: only while it is still pending, or applied and not reversed). Two people (or a double click) at the same moment get one result; the other is refused `already_decided` or `adjustment_already_reversed`, and the stock moves once.
- **Reverse.** A super admin reverses a posted adjustment with a reason: an opposite adjustment with its own `SA/…` number, a voucher reversing the original's, and the original marked reversed (it stays as it was). Written-off pieces come back at the cost they left at, and added ones leave the cost layer the adjustment made, so stock value and the books change by the same amount. A reversal isn't reversed again, and reversing an addition whose pieces have since left is refused (`stock_moved_meanwhile`).

| Route                                       | Permission                      | Does                                   |
| ------------------------------------------- | ------------------------------- | -------------------------------------- |
| `GET /admin/stock/adjustments/:id`          | `stock.index`                   | The adjustment, what it changed, links |
| `POST /admin/stock/adjustments/:id/reverse` | `stock.approve` and super admin | Reverse, with `{ reason }`             |
| `GET /admin/stock/adjustments/:id/pdf`      | `stock.index`                   | The print                              |

## Stock counts: totals

A count's Missing, Found and Net boxes (`StockCount.totals`), the counts in Approvals and the count's approval request (`countSummary`) keep pieces and fabric apart, since a piece and a tenth of a metre never add up: `missingPieces` and `missingTenths`, `foundPieces` and `foundTenths`, `netPieces` and `netTenths` (in the request, `missing` and `found` are pieces, beside `missingTenths` and `foundTenths`). The screens word them by what differs: pieces only ("4"), in metres when only fabric does ("1.5 m"), and side by side when both do ("4 pieces and 1.5 m"). Money is the one total across both. A count's page works its totals out again from its lines, so a count whose stored totals do not split pieces from fabric reads correctly; its posting in the books goes line by line as an `SA/…` stock adjustment (see Stock adjustments).

The line above the review calls a match only an item that was counted and did not differ. With items left uncounted it says how many were counted, how many were not, how many match and how many differ.

## Stock counts by location

A count names where it is taken (`StockCount.locationId`): its expected quantities are that location's
stock, and only that location's movements while counting change them. "Every location" (`null`) counts every location's
stock together. Count where offers the reader's own locations from `GET /admin/stock/places`, starting on the one
All Stock came from, else (for someone who works at only some) the header's or their first; "Every location" only
for someone who works at every one. The API refuses a location outside the starter's reach
(`location_out_of_scope`) and every location from anyone else (`count_place_required`). Accounts › Reports › CARO 3(ii)(a) filters and exports by location
(`?locationId=`). How a year's stock is settled at its close is described in
[Year close](../accounts/year-close.md#the-year-end-stock).

**A list of SKUs** takes any item that holds stock, found by its SKU, its name or a scan. A discontinued item is taken
too, because its pieces may still be on the shelf; purchase entries and purchase orders refuse one. A product with colours
or sizes is picked by the SKU of the piece, a line for each. A bundle has no stock of its own and can't be counted.

Sales during the count are added back to the expected figure, but for a line already counted only what moved before
it was counted (its `countedAt`): a piece sold after the counter saw the shelf left with the sale, so it is no surplus.
A line still waiting for its count adds back everything since the count began.
Saving a counted line again with the same figure, or only its note, keeps when and by whom it was counted; a changed
figure is a new count of the line.

## What moved after a line was counted

On the review, a line shows under it what left or came into stock after it was counted, by the time each move was
recorded. It is not part of the difference: it tells the reviewer why the shelf holds another figure at that moment.

## Reversing a posted count

A super admin can reverse a posted count, with a reason (`POST /admin/stock-counts/:id/reverse`;
`reverse_super_admin_only` for anyone else). In one transaction every difference is turned round where it was
corrected:

- the pieces a shortage took out go back onto the cost layers they were drawn from, and the pieces a surplus added leave
  the layer the count made (`posting.layers`; a count that keeps none puts its pieces back at the cost they left at);
- each voucher the count posted is reversed line for line.

The count stays **Posted** and reads as it was, marked **Reversed**. Its reversal is a record of its own under Stock ›
Approvals, with its own `SA/…` number and a link to the count.

- **Once.** One reversal per count: its request key `count-reversal:<count>` is listed in `once-per.ts`, and the count is
  read again inside the transaction (`count_already_reversed`). A count that found no difference has nothing to reverse
  (`count_changed_nothing`).
- **Pieces moved on.** Pieces the count added and since sold, moved or kept for orders refuse the whole reversal
  (`stock_moved_meanwhile`).
- **Its day.** The day it is made. A count booked to a closing year that is still open is turned round on that year's
  last day, and the input tax its own voucher took back is given back on the day of the reversal, or in the first GST
  month still open. A filed month never changes.
- **Afterwards.** A reversed count settles no year end, is left out of the CARO figures, and is not "what differed last
  time" for a new count.

A count's own entries are turned round only by the count, never one by one on the voucher page.

## Stock counts at the year end

- **None found for the rest**: `POST /admin/stock-counts/:id/zero-lines` counts every line not counted that the
  books expect nothing on as nought, in one logged step, by the person doing it (`zeroLinesConfirmed`: who, when, how
  many). Lines with stock in the books, below nought too, still need counting; with nothing left to confirm it is
  refused `no_empty_lines`. A count of a large catalogue therefore needs no nought typed on each empty line. The open
  count answers how many such lines are left (`emptyLines`, a number only, so a blind count gives nothing away by item).
  The count page shows the button **None found for the rest** while there are any, asks first with that number, and then
  says under the progress bar how many were counted so, by whom and when.
- **Lines not counted**: Finish and Post answer `warning` (`lines_uncounted` with the number). On a count of
  everything near an open year's end (within the distance, see [Year close](../accounts/year-close.md#the-year-end-stock))
  they need a reason (`reason`, refused `count_uncounted_reason` without one), kept as `uncountedReason`; a reason
  given at Finish serves at Post. A count with stocked lines not counted never settles a warehouse at the year end.
  **Done counting** with items left uncounted says how many, and that their stock stays as the books have it, then asks
  why: needed on such a year-end count, optional on any other. The review shows the reason with who gave it and when
  (`uncountedGiven`).
- **What the page asks by**: until it is posted, a count answers `nearYearEnd`, the end of the open year it was taken
  near: the year, its last day, the year after it, how many days between, whether that is within the distance, and
  whether uncounted lines need a reason. It is worked out on each read and never kept.
- **A count after a year's end**: when the count was taken after the end of a year that is still open, Post
  chooses where its differences go (`differencesTo`): the closing year, dated its last day (the default within the
  distance), or the new year. A reason (`yearEndReason`) is needed for the new year within the distance and for the
  closing year beyond it; a choice for any other count is refused `count_not_after_year_end`. The count keeps the choice
  (`yearEnd`: the year, its last day, the year after it, the choice, the reason, who and when). **Approve and post** asks
  it in a pop-up when the count has differences, with the usual choice picked and a reason box for the other one. The
  posted count says where they went.
- **One step each**: "None found for the rest", Done counting and Count again each read the count, save it and write
  their log line in one transaction. Pressed twice they are done once, and a figure somebody saves at the same moment is
  kept or refused, never lost (`stock-count-steps-replica-set.test.ts`).
- **Booked to the closing year**: the stock moves when the count posts, and the books are dated the year's last day:
  the `SA/…` number from that year's series and each item's stock voucher as a year-end adjustment, which may go into a
  month locked or closed for ordinary entries when the person posting holds `accounts.lock` (`yearEnd.mayPostLocked`).
  The input tax taken back on a shortage, at the rates its pieces came in at, is a voucher of its own
  (`purchaseItcReversal`) in the first GST month from the year's end whose return for the location's GSTIN is not
  filed and whose purchases are open: dated the year's last day in its own month, that month's last day, or the count's
  own day. It names the count, and a filed month refuses it, so it never lands in a filed return.

## A bill entered after a stock count

Goods can reach the shelf before their bill is entered. A count posted in between finds them **over**: pieces the books
don't know. When the bill is posted, `LateReceipts` compares its good pieces, item by item, with the posted counts of its
location and of every location, from the day the goods came (core `receiptAgainstCounts`). The day compared is the day the
item's line was counted.

| The count                                              | The bill's pieces                                                                                                                  |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Found some of them over                                | Take the place of those pieces: stock stays as counted, at the bill's cost, and the count's gain on them is turned back            |
| Didn't see them, or not all of them                    | Come into stock. The item goes on **Items to count again** on Stock counts. Nothing is written off unless a person approves a loss |
| Was on the very day the goods came and found some over | Posting asks **Were these … counted?** The day alone can't say which was first. Without an answer it is refused `say_if_counted`   |

- **Before posting.** `GET /admin/purchases/entries/:id/post-preview` gives `counts`: each count the goods meet, what it
  found over, what the bill takes of it, what it didn't see and the gain turned back. `?counted=true` or `false` is the
  answer for goods of the count's own day; `PurchasePost.counted` carries it to the posting.
- **Stock.** The count's cost layer gives the pieces up on the count's own day, and the bill's layer holds them from the
  day the goods came. Pieces sold in between went out at the count's cost: the bill's layer stands in for them from the
  day of posting. A move of the same units with the reason count correction keeps the item's stock ledger true.
- **What found pieces are valued at.** The item's newest known cost (core `latestKnownCostINR`), in the count's review and
  in its posting. Pieces found before any cost was known stand at nothing, and give no cost to pieces found later.
- **Books.** The count's gain is turned back on the count's day (a closing year's last day, while that year is open and
  the person may post there), else on the first open day after it. The sold pieces' difference in cost goes to **Cost of
  goods sold** on the day of posting. Both are entries of the purchase entry, one pair for each count.
- **Kept on both papers.** The entry's `againstCounts` and the count line's `cameWith` name each other and say how many
  pieces and what gain. The count's own figures stay as counted.
- **Voiding the entry** gives the count its pieces and its gain back, dated the day of the void. **Reversing the count**
  takes out only the pieces no bill has taken; a count whose pieces all came with bills is refused
  `count_taken_by_bills`.
- **Items to count again** (`GET /admin/stock-counts/again`) lists each item with the bill and the count that missed it.
  **Count them** opens a count of just those items at that location. A count posted at the location, or of every location,
  that has the item takes it off the list; reversing that count puts it back.
- **One at a time.** Posting a bill that met a count and posting a count take turns, so neither goes by figures the other
  is changing.

## Back in stock

A product that showed Sold out starts its 14-day Back in stock badge the moment a stock move makes it buyable again, whatever the move:

- a purchase entry
- a customer return put back on the shelf
- a count or adjustment that adds pieces
- held pieces released
- an order's or a transfer's kept pieces let go
- stock arriving by transfer

"Sold out" and "buyable" use the shop's own figure: the free pieces (on hand less held and kept for orders) of the product's live variants at the locations whose stock shows on the website ([Stock for the website](#stock-for-the-website)). Pieces freed at another location never start it.

Two moves never start it, because the pieces never left the shop:

- opening stock
- an unpaid checkout's hold ending: a release on an order still waiting for payment that has a hold time, flagged `checkoutHoldEnded`

It also never starts for a product's first stock (no units received before) or for a made-to-order product.

`BackInStockMovement` wraps every stock move, so no route can miss it. It reads the product's variants before the move and outside its transaction, so a count that lowers one colour and raises another is judged on where the product started. It writes the date inside the move's transaction, so a move that rolls back leaves no badge. The Notify Me email is separate: it goes out whenever a variant has free stock, whatever the move.

## Opening stock

`/opening-stock` reads a CSV with the headings SKU, Quantity (pieces, or metres for fabric), Cost each, Received on (`2026-03-14` or `14/03/2026`, up to the day before the books start; empty means that day) and Note, kept in full. `POST /admin/opening-stock/check` sorts every row into Ready, Cost missing, Unknown SKU, Already has stock, Wrong quantity, Date wrong or SKU twice in the sheet, and returns the load's day and the number it would get. A missing cost can be typed in the row. Posting (`POST /admin/opening-stock`, with a request key) is allowed only when every row is ready, once per SKU.

**Its day.** Opening stock is what the shop held when the books started, so a load stands on the day before the books start (`booksStartOn`, Settings › Company), whenever it is keyed: its stock moves, its cost layers and the year its number counts in. The load's list keeps who posted it and when. With no start day set, checking and posting are refused with a sentence that names Settings › Company.

- **Received on** is the day the goods came, by the [date rule](./date-rules.md) `openingStock.receivedOn`: any day up to that day, with no first day. It places the pieces in the ageing bands and in the order they are sold, oldest first. A later day shows as Date wrong: those goods belong on a purchase entry.
- **A branch opened later** gets its goods by a stock transfer or a purchase entry, on their real day. An item that has ever had stock or a movement, at any location, is refused here.
- **When the start moves later or earlier**, every load's day, moves, layers and the rows left blank move with it in the same transaction (`OpeningStockDays`). Numbers already given stay. A start on or before a received day typed on a load is refused, with the number of such rows.
- **A closed or signed-off first year** takes no more opening stock. Month locks don't stop a load. A load posted while the year is being closed is counted in what the close checked, or is refused.
- **Loads keyed before loads had a day of their own** stand on their keying day until a person runs the [opening stock release step](../deployment/release-steps.md#opening-stocks-day).

**Its paper** names each item as it was when the load was posted: the title, the options and the unit are kept on the load's rows (`rows.item`), so a product renamed or sold by another unit later changes no posted paper. A load from before they were kept prints what its items are called today.

Posting moves stock only: it makes no voucher. The load is placed at the default stock location, on its cost layers and its moves alike. Layers and moves saved with no location are placed at the default stock location by migration 0023 and again by the first stock move after every API start (`LocationStockMovement`, `placeUnlocatedStock`), so none stays unplaced.

**Opening stock in the books.** The load's pieces and cost layers come from this page; their value reaches the books only through the opening balances (Accounts › Bring your books in), keyed apart. `GET /admin/opening-stock/books` (`stock.opening` and `stock.cost`) ties the two: every posted load at cost against Stock in hand (every ledger under the Stock-in-hand group) at the end of the day before the books start (`booksStartOn`), with the difference and whether they agree to the paisa. Without a start day nothing is compared.

Each load counts as stock received for its products: posting adds its units (pieces, or tenths of a metre) to the product's `lifetimeUnitsReceived`, in the same transaction, as posting a purchase entry does. Voiding an entry takes its units off again. Two that post at once both count. The shop's badges read that figure. A product that has only ever held one unit shows no "Only N left", and Back in stock starts only for a product that has received units before. A load never sets the back-in-stock date, because the shop always had those pieces.

On a local database, `pnpm --filter @saha-textile/api seed:local-opening-stock -- --i-am-local` moves the demo catalogue's typed stock into opening-stock loads with a demo cost (55% of the selling price unless `--cost-pct` says otherwise). A second run changes nothing.

## Product and category forms

- **Inventory tab.** Sold by (fixed once the product has stock, stock history or orders), the stock figures (on hand, held, free to sell) with Stock history, Adjust and Receive stock for the product and for each variant, and a read-only stock status worked out from free to sell. The form's typed stock box is switched off (`typedStockBox` is `false`), and the API ignores a typed quantity.
- **Metre fields.** Shortest cut (required, 1.0 m for a new metre product), up to four quick lengths with a label in every language (labels count as language to-dos), width in inches, and weight per metre (required; an order line weighs length × this). A metre product's low-stock level is typed in metres and stored in tenths.
- **HSN and Can be returned** sit beside Categories. The first category is the main one. Choosing a different main category refills both; when that replaces a different HSN the popup offers Put back, Enter manually (a box with a tick for Enter and a cross for Esc) and Keep. An HSN has 4, 6 or 8 digits, checked in the form and by the API. While an active GST registration charges tax, a product goes live, and a live product is saved, only with an HSN the GST rate list knows that day (`HsnRateCheck`; [Go Live](../guides/add-a-product-and-put-it-on-sale.md#step-8-go-live) names the code); a category with such a code is saved with a note. "Can be returned" is the theme's switch. It shows the main category's answer, with "Follows Sarees: can be returned." beside it, until someone flips it; then it is the product's own answer ("Set for this product", with a "Follow Sarees again" link that hands it back). The product stores `returnable` as `null` (follow; nothing copied, read from the main category by id), `true` or `false`; an order line freezes the answer at purchase.
- **Category form.** HSN and Can be returned. Changing a saved category's HSN asks whether the products that follow it (their HSN is the category's old code or empty) take the new one; products with their own HSN are named and left alone. `GET /admin/catalog/categories/:id/hsn-impact` returns both groups.

## Fabric sold by the metre in the shop

- Cards show the price per metre (`₹180.00 / m`); a card's Add opens the product popup with a length.
- The product page reads "per metre", offers the quick lengths on the theme's option buttons plus Other, and takes a typed length snapped to 0.1 m with a note. − and + change it by 0.5 m between the shortest cut and what is free to sell. Below the shortest cut the box turns red and buying is off. A line under the box shows length × price.
- The cart, phone cart, mini cart and sticky bar show and edit lengths (`2.5 m`). At the shortest cut the minus removes the line. A metre line counts once in the bag.
- The server prices a metre line as price per metre × length, rounded to the paisa, plus add-ons once per line, and refuses a length below the shortest cut. A piece line holds at most 99.
- Product data for search engines carries a `UnitPriceSpecification` with unit code `MTR`.

## Limitations

- No rule covers a cut that would leave a scrap shorter than the shortest cut.
- A self-invoice has no supplier bill number, and a petty cash payment with no GST bill names no supplier: neither is in the register beyond the bill photo. Each asks why when it looks like one already made ([Self-invoices](../accounts/self-invoices.md#self-invoice), [Petty expenses](../accounts/cash.md#petty-expenses-and-refills)).
