---
title: Fixed assets
description: The asset register, assets the books start with, the ledger each asset sits in, the monthly book depreciation, the asset rules as dated data, and the register tied to the books.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2026-12-24'
search_keywords: fixed assets register depreciation straight line written down value WDV Schedule II residual books start earlier depreciation accumulated depreciation ledger tie opening balances block rate 180 days
source_of_truth:
    - packages/contracts/src/assets.ts
    - packages/core-domain/src/assets/depreciation-rules.ts
    - apps/api/src/assets/assets.service.ts
    - apps/api/src/assets/assets.controller.ts
---

# Fixed assets

Accounts › Fixed assets keeps the register of the business's assets. Each asset sits in a ledger under Fixed assets.
Its book depreciation is posted once a month, months in order, as one journal per month: Depreciation Dr, Accumulated
depreciation Cr, per location.

## Adding an asset

An asset reaches the books in one of two ways (`acquisition`):

- **Already in the books** (`books`): its purchase was posted elsewhere (a purchase entry, an expense bill, the
  opening balances). It is filed in the ledger that holds its cost when one is named (`ledgerId`, refused unless the
  ledger sits under Fixed assets or a group within it, `asset_ledger_not_fixed_assets`), else in its kind's ledger.
- **Post it here** (`post`): Asset Dr against the ledger it was paid from, dated the day it was put to use.

An asset already in the books can be moved to another ledger under Fixed assets by an edit (`assetLedgerId`); one
whose purchase was posted from the register stays in the ledger it was posted to (`asset_ledger_posted`).

A new asset takes the next tag (`FA-0001`, the count of assets plus one). One asset per tag is a unique key, so two
assets saved at the same moment get two tags: the second save is tried again with the next one, up to five times
(`fixed_asset_changed` after that). A tag may skip a number. Cost, residual value, earlier depreciation and sale
proceeds take at most two decimals.

## Assets the books start with

An asset put to use before the books start (Settings › Company) keeps its original cost and date and carries the
depreciation the earlier books charged up to the books' eve (`depreciationBeforeBooksINR`). That
amount is the depreciation taken so far, and these books depreciate it from their own first month. The register
refuses:

| Code                                     | When                                                                                    |
| ---------------------------------------- | --------------------------------------------------------------------------------------- |
| `books_start_not_set`                    | earlier depreciation is given while the company has no books start                      |
| `asset_earlier_depreciation_after_books` | earlier depreciation for an asset first used inside the books                           |
| `asset_earlier_depreciation_above_cost`  | earlier depreciation above cost less residual value                                     |
| `asset_post_before_books`                | "post it here" for an asset used before the books start (it is in the opening balances) |
| `asset_depreciation_posted`              | changing the earlier figure once these books have charged depreciation on the asset     |
| `depreciation_before_books`              | previewing or posting a month before the books start (nothing is depreciated there)     |

## The month's book depreciation

- **Straight line**: (cost − residual) ÷ life in months, every month.
- **Written-down value**: a twelfth of the yearly rate that brings cost to residual over the life in years (Schedule
  II note 2), on cost less what has been taken.
- Nothing before the month put to use, nothing after the month disposed, and never below the residual value: the last
  month takes only what is left above it.

## Locations

The register follows the person's locations through [the place guard](../backend/security-and-identity.md). The list
shows the assets at the locations the person may see, and an asset opens at such a location. Adding one names its
location (`location_needed`), and adding, changing or disposing needs the person to work there
(`403 location_out_of_scope`). The month's depreciation (preview and posting), the tie to the ledgers and the recurring
entries cover the whole company and need every location. The categories are open to anyone with `accounts.index`.

## The asset rules as dated data

The law's figures (Schedule II useful lives and the residual percentage, the Income-tax block rates, the half rate for
an asset used under 180 days in its first year) are dated entries (`ASSET_RULE_SETS`, each with its from and to dates
and its source), read by the asset's own day: the day it was put to use, or the year's first day for tax depreciation.
A change in law is a new entry. `GET /admin/accounts/assets/categories` gives the presets in force today; it opens for
`accounts.index`, and for `expense_bill.create`, because an expense bill's line for equipment names its kind of asset.

## The register against the books

`GET /admin/accounts/assets/ledger-tie?on=` (left out: today) ties the register to the ledgers on a day:

- every ledger under Fixed assets other than the accumulated depreciation ledger, with the cost of the assets filed in
  it (put to use by that day) beside its balance and the difference; a ledger with no asset, such as an opening import
  in another ledger, shows its whole balance as the difference. A disposed asset stays in the register's figure:
  disposing an asset posts nothing, and its sale is entered as a voucher.
- the depreciation taken against the accumulated depreciation ledger: on the books' eve the earlier books' figures
  (the opening check), and from the last month posted onwards everything taken. On a day between, the register keeps
  no month-by-month figure, so this part is left out.
