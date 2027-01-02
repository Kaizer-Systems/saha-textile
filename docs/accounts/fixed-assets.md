---
title: Fixed assets
description: The asset register, assets the books start with, the ledger each asset sits in, the book depreciation and taking a month of it back, the first month's policy, selling or scrapping an asset, an asset entered by mistake, the asset rules as dated data, and the register tied to the books.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: undo this month undo its purchase first month by days yearly depreciation register against the books fixed assets register sell scrap dispose disposal profit loss on sale undo disposal entered by mistake depreciation straight line written down value WDV Schedule II residual books start earlier depreciation accumulated depreciation ledger tie opening balances block rate 180 days
source_of_truth:
    - packages/contracts/src/assets.ts
    - packages/core-domain/src/assets/depreciation-rules.ts
    - packages/core-domain/src/assets/disposal-rules.ts
    - packages/core-domain/src/assets/asset-ledgers.ts
    - apps/api/src/assets/assets.service.ts
    - apps/api/src/assets/asset-undo.service.ts
    - apps/api/src/assets/depreciation-runs.ts
    - apps/api/src/assets/assets.controller.ts
    - apps/admin/src/app/features/accounts/assets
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
- **Post it here** (`post`): Asset Dr against the ledger it was paid from, dated the day it was put to use. That may not be
  a [cash box of a location the person doesn't work at](./cash.md).

The day it was put to use is never after today (`date_after_today`), here or on an expense bill's line.

Each kind's ledger, and Accumulated depreciation, is found by the role it plays (`fixed_asset_computers`,
`accumulated_depreciation`), never by its name, so either can be renamed. A ledger the chart lacks is made the first
time something posts to it.

An asset already in the books can be moved to another ledger under Fixed assets by an edit (`assetLedgerId`); one
whose purchase was posted from the register stays in the ledger it was posted to (`asset_ledger_posted`).

A new asset takes the next tag (`FA-0001`, the count of assets plus one). One asset per tag is a unique key, so two
assets saved at the same moment get two tags: the second save is tried again with the next one, up to five times
(`fixed_asset_changed` after that). An asset on an expense bill is saved with the bill: when its tag was taken at that moment the bill stays a draft, and posts on the next press. A tag may skip a number. The form carries a key made when it opened (`requestKey`) and
the asset's id is `fa_<key>`, so a form sent twice adds one asset with one entry; sent again with other details it is
refused with the first one's tag (`asset_already_added`). Cost, residual value, earlier depreciation and sale
proceeds take at most two decimals.

## Assets the books start with

An asset put to use before the books start (Settings › Company) keeps its original cost and date and carries the
depreciation the earlier books charged up to the books' eve (`depreciationBeforeBooksINR`). That
amount is the depreciation taken so far, and these books depreciate it from their own first month.

The form asks two questions of such an asset, and the API refuses it until both are answered. Leaving the figure empty
is not the same as nil: without it, the whole value would be depreciated a second time.

- **Depreciation before the books start**: 0 when the earlier books charged nothing.
- **Ledger that holds its cost**: the ledger under Fixed assets the opening balances hold it in.

An asset already in the register without the figure holds the month's depreciation, its own sale or scrapping and its
own correction until it is filled in, and the refusal names its tag. An asset an expense bill brings in
with a day of use before the books start goes in with 0, because the bill is the first any books hear of it. The register refuses:

| Code                                     | When                                                                                    |
| ---------------------------------------- | --------------------------------------------------------------------------------------- |
| `books_start_not_set`                    | earlier depreciation is given while the company has no books start                      |
| `asset_earlier_depreciation_after_books` | earlier depreciation for an asset first used inside the books                           |
| `asset_earlier_depreciation_above_cost`  | earlier depreciation above cost less residual value                                     |
| `asset_earlier_depreciation_needed`      | an asset used before the books start that doesn't say what was charged on it            |
| `asset_cost_ledger_needed`               | adding one without the ledger that holds its cost                                       |
| `asset_post_before_books`                | "post it here" for an asset used before the books start (it is in the opening balances) |
| `asset_depreciation_posted`              | changing the earlier figure once these books have charged depreciation on the asset     |
| `depreciation_before_books`              | previewing or posting a month before the books start (nothing is depreciated there)     |

## The month's book depreciation

- **Straight line**: (cost − residual) ÷ life in months, every month.
- **Written-down value**: a twelfth of the yearly rate that brings cost to residual over the life (Schedule II), on the
  book value the books' year opened with, so a full year takes the whole yearly rate. The year is the company's own
  (Settings › Company, "Financial year starts"). The method has no rate for an asset with no residual value: saving one
  is refused (`asset_wdv_needs_residual`), and a register that holds one keeps the month from posting, with its tag,
  until it has a residual value or moves to straight line.
- Nothing before the month put to use. The month an asset is first used is charged by the
  [first month's policy](#the-first-month-of-use).
- The last month of the life takes all that is left above the residual value, so the asset ends its life there.
- An asset with **Run: yearly** is charged once, in the last month of the company's own year, for every month since the
  last charge (`chargedByRun`). The other months leave it out, and closing them doesn't wait for it. Sold or scrapped
  in between, it is charged for those months with its disposal.

The run is one journal, dated the month's last day, so a month can be posted from that day on; one still running is
refused (`date_not_ended`). Each asset keeps what every month charged it (`charges`), with the
month whose run posted it when that is a later one (`chargedIn`). An asset that joins the register after its first
months were posted is charged for them in the next run, and its row says from which month.

### The first month of use

**First month of use** on the Depreciation page chooses what an asset's first month is charged:

- **The whole month**: what applies until a choice is saved.
- **Its days from the day put to use**, that day included. The life then ends one month later, in a month that takes the
  days the first one left out.

A choice (`PUT /admin/company/asset-first-month`, `company.edit`) holds for the assets put to use from its day on, which
is today or later (`asset_first_month_past`). Assets put to use before it keep the policy of their day. The choices are
kept on the company profile (`assetFirstMonth`) and in its History; the register reads them each time it works out a
month and copies none onto an asset.

### Undo this month

**Undo this month** (`POST /admin/accounts/assets/depreciation/:month/undo`, `accounts.post`, with a reason) turns the
month's journal round on its own day and puts each asset it charged back as it stood before, in one transaction. The
month can be posted again, under a key of its own (`depreciation:<month>:<run>`). When the journal is already reversed
and the register still counts the month, the undo puts the register right and posts nothing. It is refused:

| Code                             | When                                                                                                |
| -------------------------------- | --------------------------------------------------------------------------------------------------- |
| `depreciation_undo_latest_first` | a later month is posted: the latest goes first                                                      |
| `depreciation_undo_month_locked` | the month is locked, or closed for staff and the person doesn't hold `accounts.lock`                |
| `depreciation_undo_asset_gone`   | an asset the month charged has since been sold, scrapped or corrected                               |
| `depreciation_undo_unknown`      | the register can't say exactly what the month charged on an asset, so nothing is guessed            |
| `depreciation_undo_before_books` | the month is before the books start ([entries older than the books](#entries-older-than-the-books)) |
| `depreciation_not_posted`        | nothing is posted for the month, or a second press comes after the first                            |

**Accounts › Fixed assets › Depreciation** also lists the written-down-value assets charged less than their method in
months posted before each month's figure was kept (`GET /admin/accounts/assets/method-check`). Those months stay as
posted; the last month of the asset's life takes what is left.

## Selling, scrapping or giving away

**Dispose of** on the asset's page (`POST /admin/accounts/assets/:id/dispose`, `accounts.post`) takes the day, the price
without GST (0 when it is scrapped or given away) and, with a price, the bank or cash box the money went into: no
[cash box of a location the person doesn't work at](./cash.md), which the preview refuses too. A sale with GST also takes
the tax invoice's number, the buyer's name and GSTIN, the State it goes to, the HSN code and a GST rate in force that day.
The page shows what it comes to before anything is posted
(`POST /admin/accounts/assets/:id/dispose/preview`).

It posts one journal, in the transaction that marks the asset:

| Line                                                                      | Side            |
| ------------------------------------------------------------------------- | --------------- |
| Depreciation for the month's days up to that day, that day included       | Dr, with its Cr |
| Accumulated depreciation: all the asset has taken                         | Dr              |
| The asset's ledger: its cost                                              | Cr              |
| The bank or cash box: the price with GST, in whole rupees                 | Dr              |
| Output CGST and SGST, or IGST when it goes to another State               | Cr              |
| More GST payable on the sale, when there is any                           | Cr              |
| Rounding off: the paise                                                   | Dr or Cr        |
| **Profit or loss on sale of assets**: price less book value less that GST | Cr or Dr        |

Example: a computer that cost ₹1,00,000 stands at ₹58,714.14 on the day. Sold for ₹40,000 with 18% GST, the buyer pays
₹47,200, ₹7,200 goes to output GST, and the loss is ₹18,714.14.

- The months before the day's own are posted first (`asset_disposal_month_first`, with the month).
- When the day's month or later ones were already posted, what they charged after the day is taken back.
- "More GST payable" is what GST law asks beyond the tax on the price when credit was claimed on the asset. The CA works
  it out; it is typed by head, and it adds to the loss, since the buyer does not pay it.
- A day whose month is shut, or whose GST return is filed, offers the first open day
  ([late documents](./periods-and-locks.md)); the asset keeps its own day.
- Each disposal's voucher has a key of its own (`fixedAssetDisposal:<asset>:<count>`), so a second press posts nothing.

**Undo this disposal** (`POST …/dispose/undo`) turns the voucher round and puts the asset back in use with its depreciation
as it stood before. It is refused while a bank line is matched to the voucher, once its cash sheet is closed, or once its
GST return is filed. The reversal is dated today, except for a sale with GST undone in a later month: that one is dated the
sale's own day in the books, so the month's books and its GST return both lose the sale.

### A sale with GST in the returns

A sale with GST goes into the GSTIN's returns by itself ([GST returns](./gst-returns.md#fixed-assets-sold-with-gst)). The
number of its tax invoice is typed by staff, and is refused before anything is posted when a return could not take it:

- `asset_number_shape`: a character other than letters, digits, `-` and `/`, no digit at all, or too long;
- `asset_number_own_series`: the prefix of the app's own tax invoices (or credit notes), which the app would give to
  another paper later;
- `asset_number_repeated`: another paper of the same GST financial year has it;
- `asset_sale_hsn_digits`: fewer HSN digits than the registration shows on its returns.

**Take it back with a credit note** (`POST …/dispose/credit-note`, `accounts.post`) is for a buyer who sends the asset
back, and for a sale whose month is filed or locked, where the undo answers `asset_sale_needs_note`. The number and date of
the note, checked as above, and a reason are typed. One voucher on the note's day turns the sale round, pays the money
back from the ledger it came into, and puts the asset back in use. More GST payable on the sale stays paid: a credit note
takes back only the tax its invoice charged. It is refused after the last day the dated rules give a credit note on that
invoice (`asset_note_too_late`), and it can't be undone. Its key is `fixedAssetCreditNote:<asset>:<count>`, so a second
press posts nothing.

The asset keeps each sale that was taken back (`salesTakenBack`) as it was issued, with its credit note or none, because
the returns go on reading it.

An asset marked disposed with no entry in the books shows **Not in the books**. Its page posts it, or takes the number of
the journal that already holds it (`POST …/dispose/journalled`): a standing voucher that takes cost out of the asset's own
ledger.

## Undo its purchase

**Undo its purchase** on the asset's page (`POST …/purchase/undo`, `accounts.post`, with a reason) is for an asset whose
purchase was posted from the register. It turns that entry round today and takes the asset out of the register; its page
stays under **Taken out**. An asset that came with a bill or a purchase entry is undone on that document, where its input
tax is. It is refused:

| Code                                             | When                                                             |
| ------------------------------------------------ | ---------------------------------------------------------------- |
| `asset_purchase_by_document`                     | it came with a bill or a purchase entry, which the refusal names |
| `asset_purchase_in_books`                        | it was already in the books, so the register posted nothing      |
| `asset_purchase_depreciated`                     | depreciation is posted on it: undo those months first            |
| `asset_purchase_sold`, `asset_purchase_scrapped` | it was sold or scrapped: undo that first                         |
| `asset_purchase_before_books`                    | it was bought before the books start                             |
| `asset_purchase_bank_matched`                    | a bank statement line is matched to its payment                  |
| `asset_purchase_cash_closed`                     | it was paid in cash on a day whose cash sheet is closed          |

## Entries older than the books

An entry of the register can be dated before the books start: a month's depreciation posted before that day was set, or
an asset's purchase. The opening balances already hold what it says, so it counts twice until it is reversed.
**Accounts › Vouchers › Before the books** lists every such entry
([General ledger](./general-ledger.md#entries-dated-before-the-books-start)), and the Administrator reverses each on its
own page. The register follows in the same transaction (`AssetUndoService`):

- a month's depreciation becomes part of **Depreciation before the books start** on each asset it charged. What the asset
  has taken in all stays the same.
- a purchase leaves the asset **Already in the books**, in the same ledger.

An asset whose figure for that month can't be worked out holds the reversal (`depreciation_undo_unknown`).

## An asset entered by mistake

An expense bill's equipment line puts an asset in the register. While that asset has no depreciation and is not sold,
cancelling the bill takes it out of the register in the same transaction. Otherwise the bill stays, and the refusal names
the asset.

**Entered as an asset by mistake** on the asset's page (`POST …/correct`, `accounts.post`) is for something that was never
an asset, such as a yearly service contract. One journal, dated the day of the correction, moves the cost to the expense
ledger (or Prepaid expenses) it belonged to and takes back the depreciation charged on it. The supplier's bill, its GST
and the months already closed stay as they are. The asset leaves the register and is kept under **Taken out**. An asset
that carries depreciation from the earlier books cannot be corrected this way (`asset_correction_before_books`).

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
Tax depreciation's year is the income-tax year the law years rule set gives (`incomeTaxYearOf`), passed in by the caller.
A change in law is a new entry. `GET /admin/accounts/assets/categories` gives the presets in force today; it opens for
`accounts.index`, and for `expense_bill.create`, because an expense bill's line for equipment names its kind of asset.

## The register against the books

**Register against the books** under the list ties the register to the ledgers on a day, today unless another is picked;
a button picks the books' eve. It shows to people who work at every location
(`GET /admin/accounts/assets/ledger-tie?on=`):

- every ledger under Fixed assets other than the accumulated depreciation ledger, with the cost of the assets filed in
  it (put to use by that day) beside its balance and the difference; a ledger with no asset, such as an opening import
  in another ledger, shows its whole balance as the difference. An asset leaves the figure on the day its disposal or its
  correction is booked; one marked disposed with no entry stays in it.
- the depreciation taken beside the accumulated depreciation ledger: on the books' eve the earlier books' figures
  (the opening check), and from the last month posted onwards everything taken. On a day between, the register keeps
  no month-by-month figure, so this part is left out.

A difference has one of three causes:

- the asset is filed in another ledger than the one that holds its cost: change **Ledger that holds its cost** on its page;
- an entry reached the ledger without the register, such as a journal typed by hand: open the ledger to find it;
- an entry dated before the books start counts beside the opening balances. The note under the table links to the list
  while there is one.

## Limitations

- The tax invoice of an asset's sale, and its credit note, are written outside the app; only their numbers are typed here.
- The register keeps each asset's income-tax rate but no block-wise schedule of tax depreciation.
- **Post it here** posts no input tax. Equipment bought with GST that is claimed goes in through its expense bill.
- A correction (**Entered as an asset by mistake**) has no undo: the asset is added again.
- For a day between a disposal and its undo, the books show the disposal and the register shows the asset in use, so
  the tie shows a difference for that past day only.
- After an asset was corrected, the months charged on it can't be undone.
