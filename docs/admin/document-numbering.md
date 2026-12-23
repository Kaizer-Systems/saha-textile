---
title: Settings › Document numbering
wide: true
description: Every number series on one screen — who counts it, the year its count follows, its format with an example, the last number issued and the next — with opening numbers for a go-live in the middle of a year, and the go-live question the worklist asks until it is answered.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-23'
source_of_truth:
    - packages/contracts/src/document-numbering.ts
    - packages/core-domain/src/orders/numbering.ts
    - packages/core-domain/src/setup/setup-checks.ts
    - apps/api/src/orders-setup/order-settings.service.ts
    - apps/api/src/orders-setup/orders-setup.controller.ts
    - apps/api/src/orders-setup/document-numbers.service.ts
    - apps/admin/src/app/core/orders/numbering.gateway.ts
    - apps/admin/src/app/features/setting/document-numbering
---

# Settings › Document numbering

The screen at `/setting/document-numbering` (menu: Settings › Document numbering) shows every numbered document the
system issues. It is read with **See Settings pages** (`setting.index`). Changing anything on it needs **Edit Settings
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

## Changing a format

The pencil on a row opens the document's pop-up. Its first part is the number format: prefix, separator, digits in the
count, whether the count starts again each year, and whether the year is in the number. As the format is typed the
pop-up asks the server how it would print and whether it could be saved (`POST …/numbering/preview`, which saves
nothing), and shows the example and each refusal in words:

- a count that starts again each year must carry the year in the number (`repeats_each_year`);
- a GST document's number fits 16 characters at its longest (`too_long_for_gst`);
- a prefix another series uses, or one that could be read as another's once the separators go, is refused
  (`prefix_clash`, `not_unique_without_separators`);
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

## Translation keys

The screen's words are in `en.json` and `bn.json` under `dn_*`, and its refusals under `doc_numbering_err_*`.
