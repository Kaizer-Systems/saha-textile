---
title: Document numbering
wide: true
description: Every number series on one screen — who counts it, the year its count follows, its format with an example, the last number issued and the next — with opening numbers for a go-live in the middle of a year, the go-live question the worklist asks until it is answered, and the paper invoice books a shop writes in while the system is down.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-31'
source_of_truth:
    - packages/contracts/src/document-numbering.ts
    - packages/contracts/src/paper-book.ts
    - packages/core-domain/src/orders/numbering.ts
    - packages/core-domain/src/orders/paper-books.ts
    - packages/core-domain/src/setup/setup-checks.ts
    - apps/api/src/orders-setup/order-settings.service.ts
    - apps/api/src/orders-setup/orders-setup.controller.ts
    - apps/api/src/orders-setup/paper-books.service.ts
    - apps/api/src/orders-setup/paper-books.controller.ts
    - packages/adapters-db-mongo/src/repositories/paper-book.repository.ts
    - apps/api/src/orders-setup/document-numbers.service.ts
    - apps/admin/src/app/core/orders/numbering.gateway.ts
    - apps/admin/src/app/core/orders/paper-books.gateway.ts
    - apps/admin/src/app/features/setting/document-numbering
---

# Document numbering

Settings › Document numbering (`/setting/document-numbering`) shows every numbered document the system issues. It is read with **See Settings pages** (`setting.index`). Changing anything on it needs **Edit Settings
pages** (`setting.edit`) and the **Administrator** role; the page hides the actions from everyone else and the server
refuses them (`numbering_super_admin_only`, `opening_number_super_admin_only`).

How numbers are taken, counted and guarded is described in
[Transactions and generation](../database/transactions-and-generation.md#document-numbering). This page describes
the screen.

## What the screen shows

A table with one row for each document, which becomes one small card for each document on a phone and a tablet:

| Column             | What it holds                                                                                                               |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| Document           | The document's name; a GST document says so under its name.                                                                 |
| Counted by         | **The company**, or **Each GST registration** for a GST document.                                                           |
| Year               | **GST financial year** for a GST document, **Books year** for every other, **Never starts again** for a count that runs on. |
| Example            | The first number of this year in the saved format; "In use: format locked" once the series has issued.                      |
| Last number issued | The last number issued this year; one line for each GST registration when there are several.                                |
| Next number        | The number the next document would get, as the allocator itself answers it.                                                 |

The order number and its parcel, return and payment request numbers are listed with their examples. They are not
series, and the screen offers nothing to edit on them.

Everything on the screen comes from `GET /admin/order-settings/numbering`. The screen works out no example, no next
number and no rule of its own.

## The series

Twenty-six documents have a series of their own. A GST document is counted by each GST registration for itself, in
the GST financial year of the document's own date, and its number fits 16 characters. Every other document is counted
for the company as a whole, in the books year of Settings › Company. Which of the two a document is comes from one
table in core (`PAPER_KINDS` in `packages/core-domain/src/orders/numbering.ts`).

| Document on the screen                          | Starting prefix | Counted by            | Type key               |
| ----------------------------------------------- | --------------- | --------------------- | ---------------------- |
| Tax invoice, bill of supply                     | `TI`            | Each GST registration | `taxInvoice`           |
| Credit note                                     | `CN`            | Each GST registration | `creditNote`           |
| Debit note, supplementary invoice               | `DN`            | Each GST registration | `debitNote`            |
| Receipt voucher (advance)                       | `RC`            | Each GST registration | `receipt`              |
| Refund voucher                                  | `RF`            | Each GST registration | `refundVoucher`        |
| Delivery challan                                | `DC`            | Each GST registration | `deliveryChallan`      |
| Payment voucher (reverse charge)                | `PV`            | Each GST registration | `paymentVoucher`       |
| Self-invoice                                    | `SI`            | Each GST registration | `selfInvoice`          |
| Commercial credit note (after the GST deadline) | `CC`            | The company           | `commercialCreditNote` |
| Commercial debit note                           | `CD`            | The company           | `commercialDebitNote`  |
| Money receipt                                   | `MR`            | The company           | `moneyReceipt`         |
| Supplier payment                                | `SP`            | The company           | `supplierPayment`      |
| Purchase order                                  | `PO`            | The company           | `purchaseOrder`        |
| Purchase entry                                  | `PE`            | The company           | `purchaseEntry`        |
| Purchase return note                            | `PR`            | The company           | `purchaseReturnNote`   |
| Expense bill                                    | `EB`            | The company           | `expenseBill`          |
| Petty cash payment                              | `PC`            | The company           | `pettyExpense`         |
| Staff expense claim                             | `EC`            | The company           | `expenseClaim`         |
| Journal voucher                                 | `JV`            | The company           | `journal`              |
| Stock-out note                                  | `SN`            | The company           | `stockOutNote`         |
| Stock transfer                                  | `TR`            | The company           | `stockTransfer`        |
| Stock adjustment                                | `SA`            | The company           | `stockAdjustment`      |
| Stock count                                     | `SC`            | The company           | `stockCount`           |
| Opening stock                                   | `OS`            | The company           | `openingStock`         |
| Payslip                                         | `PS`            | The company           | `payslip`              |
| Government correction                           | `GC`            | The company           | `govCorrection`        |

Each series starts as its prefix, the year and a count of six digits that starts again each year (`SP/26-27/000001`);
Stock adjustment and Government correction count in four digits.

Three pairs of series split what looks like one paper:

- **A credit note** takes the **Credit note** series (`CN`) while it can lower GST, and the **Commercial credit note** series
  (`CC`) once the last day for that has passed; the debit note undoing one takes `DN` or `CD` the same way
  ([A credit note after the GST deadline](../accounts/returns-and-credit-notes.md#a-credit-note-after-the-gst-deadline)).
- **Money received on an order** takes a **Receipt voucher** (`RC`) while the order has no tax invoice, because it is
  an advance, and a **Money receipt** (`MR`) once it has one
  ([Payment and order lifecycle](../business-flows/payment-and-order-lifecycle.md#document-numbering)).
- **Money paid to a supplier** takes a **Payment voucher** (`PV`) when it pays a supply under reverse charge, and a
  **Supplier payment** (`SP`) for every other payment: a stock bill, an ordinary expense bill or an advance
  ([Self-invoices](../accounts/self-invoices.md)).

The first of each pair is a GST document; the second is an ordinary paper the company counts. A receipt voucher, a
refund voucher, a payment voucher, a money receipt and a supplier payment are dated the day they are issued, and
print the day the money moved beside it when that day differs. Every other document is dated by its own date.

## Changing a format

The pencil on a row opens the document's pop-up. Its first part is the number format: prefix, separator, digits in the
count, whether the count starts again each year, and whether the year is in the number. As the format is typed the
pop-up asks the server how it would print and whether it could be saved (`POST …/numbering/preview`, which saves
nothing), and shows the example and each refusal in words:

- a count that starts again each year must carry the year in the number (`repeats_each_year`);
- a GST document's number fits 16 characters at its longest (`too_long_for_gst`);
- a prefix another series, the order number or a paper invoice book uses, or one that could be read as another's once
  the separators go, is refused (`prefix_clash`, `not_unique_without_separators`);
- a series that has issued a number is locked: its format shows, and cannot change (`locked_after_first_issue`).

**Save format** saves the whole numbering record over the revision the page read, so a save made over someone
else's newer change is refused (`stale_revision`).

## Opening numbers

The second part of the pop-up is the series' opening number, for a business that starts in the middle of a year after
another system issued documents in that series. The Administrator picks the GST registration (for a series each
registration counts) and the year (last year, this year or next year as the series names them), and types the last
number the earlier system issued, with a note. The series continues from the number after it.

- For the registration and year chosen the pop-up shows the last number issued, the next number, and the opening
  number saved with who set it and when.
- Until the series issues its first number in that year the opening number can be corrected, higher or lower. The
  correction is saved only over the number the pop-up read, so two people correcting at once save one.
- Once the series has issued a number in that year the boxes are replaced by a line saying it is locked.
- A series with no opening number starts at 1. Nothing runs on 1 April.

A counter can never be moved below the highest number issued: the allocator reads the register of issued numbers
each time it gives a number.

## The go-live question

The card at the top asks, until it is answered: has another system issued GST documents under this GST number this
financial year? The Administrator answers one of two ways:

- **Every series starts at 1**;
- **The opening numbers saved are right** (offered once at least one opening number is saved).

The answer is kept with the formats, with who gave it and when, and shows on the card afterwards. Until it is given
the worklist's **Setup to finish** tab carries the row "Document numbers: confirm the opening numbers, or that every
series starts at 1, before the first paper is issued", which opens this screen
(`opening_numbers_not_confirmed`, see [Worklist](./worklist.md)).

## Paper invoice books

A shop writes its sales by hand in a printed, numbered book while the system is down. Each book is a number series of
its own, so the system's own series never jump, and every leaf is accounted for: entered as a tax invoice, or marked
cancelled with a reason. Two counters use two books.

The card **Paper invoice books** under the series lists each book: its first and last leaf, its shop with the GSTIN,
and how many leaves are used, cancelled, missing and not used yet. A leaf is **missing** when a later one is already
entered or cancelled. A book shows to the people who may look at its shop.

### Setting a book up

The Administrator role with **Edit Settings pages** adds a book (`POST /admin/paper-books`) and changes one
(`POST /admin/paper-books/:id`):

- **Shop**: a location that is a store, is switched on and falls under a GST registration. The GSTIN printed on the
  book follows from it, and stays with the book when the shop later moves under another registration
  (`shop_without_gstin`).
- **Prefix**: as printed, with its slash or dash. It belongs to that book alone: no number series, no order number and
  no other book may use it, or one that reads the same without the slash or dash (`prefix_used`), or one that begins
  it (`prefix_too_close`). The same rule keeps a series' format away from the books' prefixes.
- **First and last leaf**: as printed, with their zeros. The first is 1 or later (`starts_at_zero`). The last is not
  before the first (`last_before_first`) and has as many digits (`last_leaf_zeros`). The longest number fits GST's 16
  characters (`too_long_for_gst`).

Once a leaf is entered or cancelled, the prefix and the leaves are fixed (`numbers_fixed`), and only a shop with the
same GSTIN can take the book over (`gstin_fixed`). A save over a newer change is refused (`stale_revision`).

### The leaves of a book

The eye opens the book's leaves (`/setting/document-numbering/paper-book/:id`), read with **See Settings pages**,
**See the books** or **Count and run their own cash sheet** (`setting.index`, `accounts.index` or `cash.count`). The
newest leaf comes first, twenty to a page, under four tabs: **All**, **Missing**, **Cancelled** and **Reported
later**.

- A **used** leaf shows its day, buyer and amount, the day in the books and the month of the GST return, which is a later
  one when its own month's was closed before the leaf was entered ([A sale entered
  late](../accounts/gst-returns.md#a-sale-entered-late)). They are read from its tax invoice and that invoice's entry in
  the books each time, not copied.
- A **cancelled** leaf shows the reason, who marked it and when.
- A **missing** leaf names the later leaf that shows it was passed over. Someone who may sell at the counter
  (`order.create` and `cash.count`) at the book's shop enters it ([A sale from a paper
  book](../accounts/counter.md#a-sale-from-a-paper-book)), or marks it cancelled with a reason. Until then the book is a
  row on the [Worklist](./worklist.md) of whoever posts to the books; the row opens this page on **Missing**
  (`?tab=missing`).
- The leaves after the last one written down are one line at the bottom.

A leaf has one line in the database, whichever counter or copy of the API writes it, so it is entered or cancelled
once. A second try is refused, naming the order that has the leaf (`leaf_used`) or saying that it is cancelled
(`leaf_cancelled`). A leaf that is not in the book is refused (`leaf_outside_book`). The cancelled leaf and its audit
row are saved together.

Every leaf entered or cancelled also has its line in the register of issued numbers, written in the same transaction:
series `paperBook`, counted by the book itself, so table 13 of GSTR-1 lists each book as a series of its own. An entered
leaf stands there with the day on the paper and, when it was too late for that month's return, the return that lists it.
A cancelled leaf has no day of its own and stands with the day it was marked.

## Translation keys

The screen's words are in `en.json` and `bn.json` under `dn_*`, and its refusals under `doc_numbering_err_*`. The paper
books' words are under `pbk_*` and `pbl_*`, and their refusals under `pbk_problem_*`.
