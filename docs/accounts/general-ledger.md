---
title: General ledger
description: The chart of accounts, vouchers and their lines, how documents post, month locks per part of the books, and document locks.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: general ledger chart of accounts voucher journal receipt payment contra reversal period lock month close document lock idempotency paise where money lands bank account gateway clearing
source_of_truth:
    - packages/contracts/src/ledger.ts
    - packages/core-domain/src/ledger
    - packages/core-domain/src/ports/ledger.repository.ts
    - packages/adapters-db-mongo/src/repositories/ledger.repository.ts
    - apps/api/src/ledger
    - apps/admin/src/app/features/accounts
---

# General ledger

One company keeps one set of books. Every voucher posts balanced debits and credits, and each line carries the location it belongs to and that location's GST registration. The registration is copied from the location when the line is written; nobody types it. Reports can therefore run for the whole company, for one GSTIN, or for chosen locations.

Amounts are stored as whole paise (integers), so sums never drift. Screens show rupees.

## Chart of accounts

The first read of the chart seeds it from the [accounts templates](./accounts-templates.md) that the kind of business on Settings › Company unlocks: the shared chart (`CH-COMMON`) and the kind's own. The starter templates hold:

- the usual primary groups (capital, loans, current liabilities, fixed assets, current assets, sales, direct and indirect incomes and expenses, branches, suspense);
- the ledgers the posting rules need, found by `systemKey` (output and input GST, stock in hand and in transit, customers, suppliers, gateway clearing, customer advances, cost of goods sold and so on);
- the owners' accounts for the kind: Capital and Drawings for a proprietorship, partners' capital and current accounts for a firm or LLP, share capital and reserves for a company.

Setting up a firm's or LLP's books also makes each partner's own ledgers from Settings › Company: "_name_ capital" (an LLP's "_name_ contribution") and, with fixed capital, "_name_ current account", each playing its own role (`partner_capital_<id>`, `partner_current_<id>`).

Ledgers with `handPosting: false` are control ledgers: only documents post to them, never a voucher typed by hand. They can be renamed but keep their group.

A group or a ledger added, a ledger changed, a draft saved, changed or thrown away, a recurring entry added, changed or removed, a role moved, a year asked to reopen or marked finalised: each is saved in one step with its line in the edit log, or not at all. So are the groups and ledgers a chart template's update adds, with the install itself, and the ledger that carries a bank account's or a cash box's name, with the account or the box. A ledger the system makes for a role is saved with its line in a step of its own: refused, the entry it was made for leaves the ledger in the chart with nothing on it, and the next entry uses it. When somebody gives that role to another ledger at the same moment, the role still ends with one ledger.

## Vouchers

| Kind     | Made by                        | Rule                         |
| -------- | ------------------------------ | ---------------------------- |
| Journal  | a person (Accounts › Vouchers) | any hand ledgers, balanced   |
| Receipt  | a person                       | a debit to cash or a bank    |
| Payment  | a person                       | a credit from cash or a bank |
| Contra   | a person                       | cash and bank only           |
| Opening  | the system                     | opening balances             |
| Document | a document's posting           | may use control ledgers      |

A voucher typed by a person holds up to 100 lines. One the system posts holds up to 20,000 (`VOUCHER_LINES_MAX` in `packages/contracts/src/ledger.ts`): the opening journal of a [books import](./books-import-and-export.md#what-bring-in-does) and the closing entries of a year have a line or two for every ledger used at every location.

Every voucher is numbered from the journal series (`JV/26-27/000001`) when it is posted. **Reverse** posts the opposite entry on a chosen date with a reason, and only a super admin (the Administrator role) may do it. A voucher typed by hand may carry a reversal date (**Reverse on**), as an accrual undone in the next month does.

**A planned reversal posts by itself.** The hourly timed job `voucher-reversals` (`apps/api/src/ledger/voucher-reversals.ts`), one API copy at a time under its lease, posts the opposite entry of every voucher whose day has come (`LedgerService.runDueReversals`):

- Each voucher is undone in its own transaction, with the key `auto-reverse:<voucher id>` and the voucher marked reversed beside it, so a second run posts nothing. An edited voucher is undone at its latest version only.
- It is dated the day planned. When that day's month is locked, or a filed return shuts it, it goes to the first open day (`plannedReversalDay` in `packages/core-domain/src/ledger/planned-reversal.ts`), with the planned day in its words and in `ownDate`. It is one entry: input tax a filed return holds back takes the whole reversal to the month that claims it.
- One the books refuse (no month up to today's takes it, a ledger or location switched off, cash the box does not hold) stays due, is tried again every hour and never holds up the rest. The run's row on **Timed jobs** names it with the refusal's code, and once its day has gone by it is a `reversal_waiting` row on the [worklist](../admin/worklist.md).

**An entry a document posted** changes only through its document, when that document has its own way to undo or correct it. Those sources are `DOCUMENT_SOURCES` in `packages/core-domain/src/ledger/voucher-versions.ts`: every source that `VOUCHER_SOURCES` marks `document`, listed with the way each is undone under [How a document's entry is undone](#how-a-documents-entry-is-undone). A stock count's own rows are turned round together by the count's Reverse, never one by one. A supplier's refund on a debit note, keyed `purchaseReturn:<id>:refund:<settlement>`, has no undo and stays editable. For these the voucher page hides Edit and Reverse and shows "Change this through its document." with a link to the document's own page (`documentLink` in `voucher-view.ts`), and the API refuses both with `voucher_posted_by_document` (`LedgerService.reverseEntry`, `LedgerService.edit`). Every other source has no undo of its own (a bank line, a bank transfer, a cash move or bank deposit, a petty refill, commission, a PayPal refund, a government correction and others), so its entry stays editable and reversible on its own voucher page; an edited document posting keeps its kind. One exception: the entry of a cash shortage recovered from a staff member, while the advance it made is there ([Cash](./cash.md#settling-a-difference), `voucher_is_staff_advance`). Documents that undo their own entries (year close posting again, an import undone) call `LedgerService.reverse` directly. A document that turns its own entry round in its own transaction under its own permission (a transfer cancelled in transit, a purchase return cancelled, a credit note's refund reversed) calls `LedgerService.reverseForDocument`: the opposite lines on the undo's day keep the original's source, the original is marked reversed with the reason in its History, and the same key returns the first reversal. `LedgerService.dayOpenFor(day, sourceType, gstRegistrationId)` answers the undo pop-ups' "Books for `<day>`" check as `post` would judge it.

**Edit makes the next version.** **Edit** on a voucher's page opens the same form (`vouchers/:id/edit`) filled with its lines, asks for a reason, and **Save as version _n_** (`PUT /admin/accounts/vouchers/:id`, `VoucherEdit`) saves the next version under the same number. In one database transaction the version read is reversed on its own day by a voucher of the same number, the new version is posted, and the earlier version is marked replaced (`replaceVersion`): it names its successor (`supersededById`) and its reversal (`reversedById`), and both carry `replaced: true`, as do their line rows. Balances keep every line, and the earlier version and its reversal cancel out on the same day, so every report reads the latest version; the voucher lists (`listVouchers`, Accounts › Vouchers tabs) and ledger statements leave replaced rows out, so the screen shows one entry. Version _n_ carries `version`, `firstVersionId` (version 1's id, from which `versionsOf` reads them all) and `editReason`. A reversal date on the voucher follows the latest version, since only a voucher that has not been reversed is due. The rules (`editRefusal`, `versionDiffs`, `bankMatchKept` in `voucher-versions.ts`):

- Anyone with `accounts.post` edits in an open month, with a reason of five letters or more. In a month closed for staff only those who may post there (`accounts.lock`); a locked month, a filed GST period or a closed year is refused by the checks every voucher passes (`period_locked`, `gst_filed`, `period_closed_for_staff`), for both the reversal on the old day and the new version on its own. Lines at a location the person doesn't work at are refused (`location_out_of_scope`), and so is taking more out of another location's cash box than the version before did.
- An entry a document posted is changed through its document (`voucher_posted_by_document`); a reversal, an opening entry or a document posting is never edited (`voucher_not_editable`); an entry already reversed can't be edited (`voucher_problem:already_reversed`).
- Two people: the form takes the document lock (`journalVoucher`), and a save made on a version someone has since replaced is refused with `voucher_changed` (409, "reload"), also when two saves meet in the store. The same save sent again returns the version it made.
- A bank line matched to the version is kept and pointed at the new version when the new version moves the same money on that bank's ledger; otherwise it goes back to Not matched with a note naming the entry. Both happen in the edit's transaction, after any reversal listener.
- A change to the cash a box moved on a cash sheet day already closed is refused (`cash_sheet_closed`); the correction goes into today's cash sheet. The edit's own cash lines land in the box's open sheet, as every voucher's do. An entry made after its day's sheet was closed was not counted with it, so it can be edited, and the sheet follows ([Cash](./cash.md#cash-entered-after-its-days-sheet-was-closed)).
- Undoing an edit is another version. Nothing is deleted.

**Tax lines on an edit.** An entry's tax lines (CGST and SGST, or IGST, input or output) stay on Edit and are never typed: the form shows them with their ledger names, read-only, and works out their figures as the charge line, the bank line's total or the date changes. The API works them out the same way (`editTaxLines` and `checkEditTax` in `packages/core-domain/src/ledger/edit-tax-lines.ts`, called from `LedgerService.edit`) and refuses any other figure (`voucher_problem:tax_lines_differ`). The rules:

- The rate is the one in force on the edit's date, from the same look-up that drafted the entry: Reconcile's bank-charges draft takes RS-HSN-RATES' rate for a bank's charges, SAC heading 9971 (`taxRatedService`, `hsnRateOn`). `GET /admin/accounts/vouchers/:id/tax-rate?date=` gives the form that rate (`VoucherTaxRate`). No rate in force that day is refused (`tax_rate_unknown`).
- The tax is the charge line times the rate, rounded to the paisa half up. CGST and SGST take halves, CGST the lower half and SGST the odd paisa, as Reconcile splits them. The entry keeps the split it already has: no State is decided on an edit. While the charge and the rate stay as they were, the figures stay as posted, since Reconcile took them out of what the bank took and they can differ from the charge times the rate by a paisa.
- **Typing the total.** The bank (or cash) line is the one line on the other side of the entry, when there is exactly one; it carries the charge and its tax together. Either the charge or that total is typed, and the rest follows: typed on the charge, the tax and the total follow forward; typed on the total, the charge and the tax come back out of it with Reconcile's own split (`taxIncluded`, then `taxHalves`, as `ruleEntryRows` drafts a bank's charge; IGST takes the tax whole). So ₹10.00 at 18%, which no charge reaches forward (₹8.47 makes ₹9.99, ₹8.48 makes ₹10.01), becomes ₹8.47 + CGST ₹0.76 + SGST ₹0.77. While the total and the rate stay as they were, the figures stay as posted. With two or more lines on the other side there is no total to work from, and the charge drives. Tax is still never typed.
- The API takes either shape (`checkEditTax`): it works the lines out again from the charge and from the total, and accepts the one they carry; anything else is refused (`tax_lines_differ`), and a total that doesn't add up to the charge and tax is refused as unbalanced. A total that follows a typed charge works back to that same charge and tax, so both ways meet the same check. The note under the totals says which way the figures were worked.
- Each tax line goes at its charge line's location, so it carries that location's GST registration.
- A journal line keeps no link to its charge, so the tie is read from the entry's shape: one set of tax lines on one side and exactly one other line on that side. Tax lines on both sides, more than one set (two rates), a set that is not CGST with SGST or IGST alone, no charge line or several are refused (`tax_lines_untied`), as are tax lines added, taken out or moved to another ledger (`tax_lines_changed`). An entry whose tax came as a figure (a payout file, a fee invoice, a petty voucher, a returned purchase and the other postings with no rate behind them) is refused too (`tax_not_worked_out`). Those entries are reversed and posted again.
- The worked-out lines pass "No system ledger used by hand" on the form and `ledger_not_by_hand` in the API (`workedOutLedgers` in `VoucherCheckContext`). A version keeps its tax as worked out on its day; a later change to the rate data reaches only versions made after it.

**The voucher form.** Date and Reverse on are the admin's date box (`app-date-box`); Reverse on has a clear button. Attach is a button, as Add line is. Each line shows its ledger and location on one row with its debit and credit, and its note on the full width under it. The four kinds stay on one row and scroll sideways on a phone.

**History beneath every voucher.** `GET /admin/accounts/vouchers/:id/history` returns the voucher's versions and every audit row written for any of them or the reversals that undid them, oldest first, with who and their role (`VoucherHistory`). The page tells them as steps (`voucher-history.ts`): drafted by the app from a bank line (`voucher.drafted`, written by Reconcile), edited before confirming (`voucher.draft_edited`), confirmed (`voucher.confirmed`) or posted directly, each later version (`voucher.edited`, with the reason, the field-by-field changes, and what happened in the books and to the bank line), and a reversal (`voucher.reversed`, with why, or "on its reversal date"). The same change on several lines is said once ("Location on all 4 lines: …"). The log is the audit log in its `books` tier: it can't be switched off and is kept eight years. On a phone the voucher's lines are cards.

The same `idempotencyKey` returns the first voucher instead of posting twice. The voucher form makes one key per form; documents use their own reference.

**The books start.** No voucher is dated before the company's books start (`before_books_start`), except two kinds on its
eve: the opening balances (an opening entry or an import), until the first year of the books is closed
(`opening_year_closed`), and the reversal of an entry older than the books. A posting reads the day as Settings › Company keeps
it; with none saved, the day proposed from the books is set at once, for a person holding `company.edit` to confirm
(`CompanyService.booksStartFor`), so a posting is never refused for want of it. A voucher refused for its date, or
for any other reason, takes no number: the journal number is taken only once the voucher passes its checks, and a
document's own number is taken inside the same transaction, which a refused voucher undoes. A voucher typed by hand
whose lines cancel out on every ledger at every location is refused (`moves_nothing`).

### The days a person gives the books

Every route that takes a day for money, a voucher or a supplier's paper asks the common date rules before anything is
written (`checkDay`; the days are `BOOKS_DATE_FIELDS`, their limits `packages/core-domain/src/date-rules/fields.ts`). A
script, or a page whose HTML was changed by hand, therefore gets the same answer as the screen. **None of these days is
after today in India.** A refusal names the day sent, why it can't be used, and the days that can.

| The day                                                                                                                 | From                                                                                                   | Up to                                       |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| A voucher typed by hand, and its edit                                                                                   | The books' start, and an open month (checked by the ledger)                                            | Today                                       |
| Its reversal                                                                                                            | The voucher's own day                                                                                  | Today                                       |
| A supplier paid: a purchase entry, an expense bill, a self-invoice, an opening bill or an advance                       | The books' start; an expense bill's, from the bill's own day; a self-invoice's, from the day of supply | Today                                       |
| Goods received on a purchase entry, or a supply a self-invoice is for                                                   | The books' start                                                                                       | Today                                       |
| The supplier's credit note on an expense bill or on goods sent back                                                     | The bill's own day                                                                                     | Today                                       |
| A return to the supplier settled                                                                                        | The day the goods went back                                                                            | Today                                       |
| An advance put on a bill                                                                                                | The day the bill is owed from, and the day money was first paid ahead                                  | Today                                       |
| A recharge used                                                                                                         | The first bill for one                                                                                 | Today                                       |
| A set-off with a business; the signing of its one-off agreement                                                         | The books' start; any day                                                                              | Today; the set-off's own day                |
| A cheque that came back                                                                                                 | The day it was received                                                                                | Today                                       |
| An opening bill or balance of a customer or a supplier                                                                  | Any day; a supplier's bill as far back as records are kept                                             | The day before the books start              |
| A supplier's paper: a purchase or expense bill when it is posted, a provider's fee invoice, a bill paid from petty cash | As far back as records are kept; the ledger checks its entry against the books' start                  | Today                                       |
| A transfer between two banks                                                                                            | The books' start                                                                                       | Today                                       |
| A payout of a gateway, a card machine or a courier                                                                      | The books' start, and the day the money it pays was taken, where that is known                         | Today                                       |
| The card sales a payout is for, a line of a bank statement                                                              | Any day                                                                                                | Today                                       |
| A bank account's opening balance                                                                                        | The eve of the books' start (checked by the ledger)                                                    | Today                                       |
| Cash found to have been banked, for a closed cash sheet                                                                 | The day of the sheet                                                                                   | Today                                       |
| A staff member's own spending                                                                                           | As many days back as the date rules allow a claim                                                      | Today                                       |
| TDS and GST paid                                                                                                        | The first day of the tax's month                                                                       | Today                                       |
| The day equipment was first used                                                                                        | Any day                                                                                                | Today                                       |
| An asset sold, scrapped or moved out; the credit note for its sale                                                      | The day it was put to use; the day it was sold                                                         | Today                                       |
| A GST return marked filed                                                                                               | The day after its period; a PMT-06, the first day of its month                                         | Today                                       |
| A year signed off                                                                                                       | The day after its last day                                                                             | Today                                       |
| A government correction's order, appeal, payment and decision                                                           | The day after its period; the order; the order, and the decision for what that left; the appeal        | Today                                       |
| Balances looked at: a trial balance, the bank reconciliation, the asset register against the books                      | The day before the books start, or the oldest entry that still stands                                  | Today                                       |
| A month's depreciation, or the month of a provider's fee invoice                                                        | The month the books start                                                                              | The month whose last day it is              |
| The month a GSTR-2B or a government correction is for                                                                   | Any month                                                                                              | The last month that is over                 |
| The month a TDS challan pays                                                                                            | The month the books start                                                                              | This month                                  |
| A deduction seen in Form 26AS                                                                                           | The day it was deducted                                                                                | Today                                       |
| A month locked by hand; the last month of the old books when the company changes its kind                               | The month the books start                                                                              | The last month that is over                 |
| Books closed up to (Settings › Purchases and stock), only a month's last day                                            | The last day of the books' first month                                                                 | The last day of the last month that is over |
| The last GST return filed elsewhere                                                                                     | Any month                                                                                              | The month before the first one filed here   |
| Goods in opening stock (Received on)                                                                                    | Any day                                                                                                | The day before the books start              |
| The month a self-invoice is for                                                                                         | The month the books start                                                                              | The month of its supply                     |

Plans are the exception, since they are for a day still to come:

| The plan                                                  | From                                                                                                           | Up to                                                            |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| The day a voucher turns itself round                      | The day after its own                                                                                          | The planning horizon of the [date rules](../admin/date-rules.md) |
| The day goods are wanted by, on a purchase order          | Today                                                                                                          | The planning horizon                                             |
| A recurring entry's start, and its end                    | Today; its start                                                                                               | The planning horizon                                             |
| The first month's depreciation policy                     | Today                                                                                                          | No last day                                                      |
| Another bank for a gateway, or for a payment method       | The last day money came in through the bank before it, else today; for a method, the day after its last change | The planning horizon                                             |
| The first bank of either                                  | The books' start                                                                                               | The planning horizon                                             |
| A card machine, QR code or courier moved to another store | The day after its last payment                                                                                 | The planning horizon                                             |
| A change to what a GSTIN files                            | Any day outside the months filed for it                                                                        | The planning horizon                                             |
| An LUT's last day                                         | The last day of this GST year                                                                                  | The last day of the next; no day between                         |

- A draft of a bill keeps any day; posting it asks the rules.
- Somebody without `accounts.post` can date a supplier's payment, a supplier's bill or a bank transfer back only as many
  days as the date rules allow staff (`date_past_role_limit`); the refusal names who may enter an older day.
- A day entered later than it happened is kept with the step in the edit log: the day, and how many days late it was.
- **An entry already dated after today**, saved before these checks, is reversed on its own day and on no other, on its own
  page or by its document's undo, so its money goes back on the day it was booked.

| Code                                                                 | When                                                                                                         |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `date_after_today`; `paid_in_future` for a payment to a supplier     | the day is after today                                                                                       |
| `date_before_books`; `opening_paid_before_books` for an opening bill | the day is before the books start                                                                            |
| `voucher_problem:reverse_on_before_date`                             | a reversal, or the day a voucher turns itself round, comes before the voucher                                |
| `date_before_event`                                                  | the day is before what it follows; some days keep an older code of their own, such as `paid_before_received` |
| `date_after_event`                                                   | the day is after what it may not pass                                                                        |
| `date_beyond_horizon`                                                | a plan lies further ahead than the planning horizon                                                          |
| `date_past_role_limit`, `date_past_claim_limit`                      | the day is further back than staff, or a claim, may go                                                       |
| `date_not_ended`, `depreciation_before_books`                        | depreciation of a month still running, or before the books                                                   |

### Entries dated before the books start

Setting the books' first day can leave entries dated before it. The opening balances hold what came before, so each one
that still stands may count twice. **Accounts › Vouchers › Before the books** lists them, newest first, whatever posted
them (`GET /admin/accounts/vouchers/before-books`, `accounts.index`, for people who work at every location). The opening
balances themselves are left out. The list only reads; the tab is there while an entry is in it.

Each is reversed on its own page by the Administrator, with a reason:

- The reversal may be dated on the books' eve, the day before they start. Only the reversal of an entry that is itself
  older than the books may be (`beforeBooksStart` in `packages/core-domain/src/ledger/ledger-rules.ts`), so no year of
  these books changes.
- Once the first year is closed, or its first month or the eve is shut, the eve is refused (`books_eve_shut`). The refusal
  names the first open day that takes the reversal as a prior-period entry.
- An entry a document posted is reversed there only when its register follows in the same transaction: a month's
  depreciation and an asset's purchase (`registerFollowsReversal`; [Fixed assets](./fixed-assets.md#entries-older-than-the-books)).
  Any other document's entry is undone through the document, at any date.

### Days to put right

The date rules refuse a wrong day on every new entry and change nothing that was saved before them. **Accounts ›
Vouchers › Days to put right** lists what is left on such a day, newest first (`GET /admin/accounts/old-days`,
`accounts.index`, for people who work at every location). It is read from the entries each time (`oldDayRows` in
`packages/core-domain/src/ledger/old-days.ts`), so an entry that is undone leaves it by itself. The list changes nothing.

| Entry                                          | On the list when                                                                                              |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| A voucher that still stands                    | its day doesn't exist (31 June), is before the books start, or is after today                                 |
| A posted purchase entry, a posted expense bill | the day on the bill, or the day the goods came, doesn't exist or is after today                               |
| A TDS challan                                  | it pays a month that doesn't exist, or its day doesn't exist or is after today                                |
| A GST return marked filed                      | the day doesn't exist, is after today, or comes before the end of the month, quarter or year it was filed for |

- A paper is listed once: the voucher that a listed bill or challan posted is not a second row. The opening balances on
  the eve of the books are in their place and are left out.
- A day that doesn't exist is read and shown as it was saved ("31 Jun 2026", "Month 13 of 2026"). Only the reading is
  this wide (`SavedDate` in the contracts); every write still asks for a real day.
- **Open** leads to the entry's own page, where it is undone; it is then entered again on its real day.
- **Sign off** stands instead of Open when the GST return of the entry's month is filed, since such an entry can't be
  undone, and on a return marked filed. It asks for a reason and needs `accounts.lock`
  (`POST /admin/accounts/old-days/sign-off`). The entry stays as it is and leaves the list. Who signed, when and why is
  kept in `oldDaySignOffs`, keyed by the entry, so two people at once leave one sign-off; the entry's edit log says it too.

| Code                    | When                                                        |
| ----------------------- | ----------------------------------------------------------- |
| `old_day_not_listed`    | the entry was undone meanwhile, or was never on the list    |
| `old_day_can_be_undone` | no filed return holds it, so it is undone and entered again |

**Before a shop goes live** the list is empty or every entry on it is signed off. The tab is there only while something is
left; the signed ones stay readable at `/accounts/vouchers/days-to-put-right`.

**A year-end adjustment.** A count's differences booked to the closing year post dated its last day and
may go into a month locked or closed for ordinary entries (`PostingRequest.yearEndAdjustment`, given only for a
person holding `accounts.lock` while the year is open). They carry no GST: the input tax taken back posts on its own
in the first open GST month.

**Save draft** keeps a half-filled voucher with no number (`voucherDrafts`); it shows as Draft in its kind's tab of Accounts › Vouchers ([Accounts menu, lists and Overview](./accounts-lists.md)) and opens again from there, and posting it removes the draft in the same transaction. Each save is one step with its line in the edit log (`accounts.draft.add`, `.change`, `.delete`), which says what changed; one that changed nothing leaves no line, and a draft made by the job has nobody as its maker. A draft names who made it as that person is called now, and by the name kept with it once the account is gone. Until the saved draft is read into the form, neither **Post** nor **Save draft** works. Files from the Media Library attach to a voucher (`attachments`, by asset id and name); the voucher page links to each one.

**Rent and recurring entries** make their drafts from the hourly timed job `recurring-entries` (`apps/api/src/assets/recurring.service.ts`), which one API copy runs at a time under a lease. Each due entry gets one draft per day, however many API copies run the job. The draft and the entry's move to its next day are saved in one transaction. The entry's save checks the version it read (`recurring_entry_changed`). The draft carries the key `recurring:<entryId>:<day>` in `voucherDrafts.key`, which has a unique index over the drafts that have one (`duplicate_draft_key`). When two runs meet, the one that loses saves nothing and logs that the day was already handled. A run that stops between the two writes leaves neither. Drafts written by hand have no key, and a draft keeps its key through later edits.

- **Which day comes next.** A change to an entry picks its next day again from the later of today and its start, and never a day up to the last one a draft was made for. An entry found on a day whose draft is there already goes on to its next day.
- **Several days due at once.** When the job has not run for a while, each round makes the draft of the oldest day still due, dated that day, so every day gets its own draft, one round after another.
- **Days missed.** An entry changed while days are due moves past them. Those days are kept on the entry (`missedOn`) and listed at the top of the page: **Make its draft** makes that day's draft with the entry as it stands, and **Not needed** lets the day go (`POST /admin/accounts/assets/recurring/:id/missed`). A paused entry misses no day.
- **Who changed it.** An entry added, changed or removed, and a missed day dealt with, is in the edit log (`accounts.recurring.add`, `.change`, `.delete`, `.missed`), saved in the same step.

## How documents post

Documents call `LedgerService.post` inside their own transaction, naming each line's ledger by its **role** (or a ledger by id when the person chose one, such as the bank a refund was paid from):

```ts
await ledger.post(
	{
		date: '2026-11-23',
		narration: 'Tax invoice TI/26-27/000123',
		source: { type: 'taxInvoice', id: invoice.id, number: invoice.number },
		idempotencyKey: `taxInvoice:${invoice.id}`,
		lines: [
			{ ledger: { role: 'debtors_control' }, locationId, debitPaise: 1_050_000 },
			{ ledger: { role: 'sales' }, locationId, creditPaise: 1_000_000 },
			{ ledger: { role: 'output_cgst' }, locationId, creditPaise: 25_000 },
			{ ledger: { role: 'output_sgst' }, locationId, creditPaise: 25_000 },
		],
	},
	context,
);
```

If the document's transaction fails, neither the document nor its voucher is saved.

A document that also needs new ledgers makes them in the same transaction with `LedgerService.ledgersFor`, which returns the ledger to use for each name and the ones it made; `post` takes those as its last argument, since the chart it reads does not show them before the transaction ends. A bank account and a cash box make their one ledger the same way with `LedgerService.addLedgerIn`, so an account that is refused leaves no ledger behind.

## Roles

Posting rules never name a ledger. They post to a role, and the company's books say which ledger plays it (accounts templates). System keys are the first roles: a ledger or group installed with a system key plays that role until its own `roles` list says otherwise.

- A role with no active ledger refuses the posting with `voucher_problem:role_not_mapped:<role>`; a role played by more than one active ledger refuses with `voucher_problem:role_ambiguous:<role>`. A posting never guesses.
- Group roles decide cash and bank: a ledger under a group playing `cash_in_hand` is cash; under `bank_accounts` or `bank_od`, bank.
- The roles the engine knows, and the documents that need each, are listed in `packages/core-domain/src/ledger/roles.ts` (`ROLE_REGISTRY`); `missingRoles(chart, documentType)` lists what a document still needs. Which ledger plays each role comes from the installed [accounts templates](./accounts-templates.md).

## Where money lands

A payment on an order records how the money moved (gateway, UPI, bank transfer, cash). The **Where money lands** card on Accounts › Ledgers sets the ledger for each way of paying, once (`ledgerSettings`, document `moneyLanding`). A payment to a supplier, and a refund from one, names its own bank and uses this card only when it names none:

| Field               | Used for                                                            | Offers       | When empty                   |
| ------------------- | ------------------------------------------------------------------- | ------------ | ---------------------------- |
| `receivedByGateway` | money received through the payment gateway                          | any ledger   | the `gateway_clearing` role  |
| `receivedByUpi`     | money received by UPI                                               | any ledger   | the `upi_card_clearing` role |
| `receivedByBank`    | money received by bank transfer or cheque                           | bank ledgers | refused: no bank account set |
| `cashOnDelivery`    | cash on delivery, held by the courier                               | any ledger   | the `cod_receivable` role    |
| `paidByBank`        | supplier payments by bank transfer, UPI or cheque that name no bank | bank ledgers | refused: no bank account set |
| `paidInCash`        | supplier payments in cash                                           | cash ledgers | the `cash` role              |

Saving checks that each chosen ledger is active and of the right kind (`money_landing_wrong_ledger:<field>`). The save names the setting the card was filled from (`expectedUpdatedAt`, null before the first save) and is refused when someone else has saved since (`money_landing_changed`); what was chosen stays on the card.

The posting rules that read it live in `packages/core-domain/src/ledger/money-postings.ts`:

- `receiptLanding(method, landing)`: the debit side of a received payment. On account and set off move no money and post nothing.
- `receiptPosting(amount, landed, invoiced)`: the landing ledger against Customer advance, or against Customers once the order has a tax invoice.
- `bankMoved(chart, named)`: the bank a supplier's money leaves from or arrives in. It is the one named, when that is an active bank or overdraft ledger, else the only one the books have. A ledger that is no bank is refused with `payment_needs_a_bank_ledger`; with several banks and none named, the payment is refused with `payment_choose_bank_ledger`. Purchase entries, expense bills, self-invoices, supplier advances and a supplier's refund on a return all ask it.
- `supplierPaymentFrom(mode, landing)`: the credit side of a supplier payment that names no ledger.
- `purchaseEntryPosting(totals)`: Stock in hand and input CGST, SGST or IGST against Suppliers, with Rounding off on whichever side the bill's rounding falls. `purchaseReturnPosting` is its opposite, and `reversed(rows)` turns any posting into its reversal.

A bank receipt or payment with no bank account set is refused with `money_lands_not_set:received_by_bank` or `money_lands_not_set:paid_by_bank`.

A payment recorded with a method from Settings › Payment methods lands in that method's own bank (a transfer picked into a bank account) or the clearing of the level holding its bank (`PaymentMethodsService.landingFor`), so the card shows the UPI, bank transfer and courier rows as one row of words ("Each method's own setting"). Their stored choices still land payments recorded without a method. Method clearings sit in the group Money on its way to the bank (shared chart version 9 and later) with the shared role `payment_method_clearing`; `LedgerService.ensureRoleLedger` takes the roles a ledger also plays from the start. See [Payment methods](./payment-methods.md).

## Receipts and purchases

`BooksPostingService` (`apps/api/src/ledger/books-posting.ts`) posts these inside the step that saves the document, in the same transaction, so the document and its voucher are saved together or not at all. It posts once the books are set up (Settings › Company); before that the documents are saved without vouchers and **Post them** catches them up, which itself refuses with `books_not_set_up` until then:

| Step                                | Posting                                                                                                                                                 | Key                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Purchases › Post                    | Stock in hand and input CGST/SGST or IGST against Suppliers, rounding either way                                                                        | `purchaseEntry:<id>`                      |
| Void of a posted entry              | the entry's voucher reversed, on the day it is voided                                                                                                   | `purchaseEntry:<id>:void`                 |
| Record payment on a purchase entry  | Suppliers against cash or the bank set; before the goods came, an advance until that day ([two entries](./expense-bills.md#a-bill-paid-before-its-day)) | `supplierPayment:<id>`, `:then`           |
| Reverse a supplier payment          | that payment's voucher reversed                                                                                                                         | `supplierPayment:<id>:reversed`           |
| Send a purchase return (debit note) | Suppliers against stock in hand and input tax                                                                                                           | `purchaseReturn:<id>`                     |
| A debit note settled by refund      | the bank set against Suppliers (credit notes and later bills post nothing more)                                                                         | `purchaseReturn:<id>:refund:<settlement>` |
| A payment received on an order      | where the money landed against Customer advance before the order's tax invoice, against the customer's account after it                                 | `receipt:<payment id>`                    |
| A business receipt on its account   | where the money landed against Customers                                                                                                                | `businessReceipt:<document id>`           |

A bill whose input tax can't be claimed carries that tax in the stock cost. Purchases and supplier money post against the default stock location.

After an order's tax invoice, a received payment first fills whatever advance the invoice took with no receipt behind it (an invoice issued while its order's payment had no voucher), then the customer's account.

A tax invoice uses the advance its order still holds (receipts credited to Customer advance, less earlier invoices and refund vouchers) before charging the customer's account. Money held on one order and used on a new order of the same buyer (a payment with the method `heldMoney`) posts one voucher under the new payment's `receipt:<payment id>` key, a debit and a credit on Customer advance; the order it left counts the debit and the order it came to counts the credit.

When the books can't take a posting, the step is refused with a code the admin puts in words (`money_lands_not_set:*`, `books_need_a_location`, `voucher_problem:*`), in the error notice and in Record payment on an order.

A payment on an order is posted by Record payment and Mark received on the order page, by a payment typed at Create order, by a paid payment link and by shop checkout. A payment through the gateway (shop checkout or a payment link) is the customer's money, already paid, so it is never refused: when the books can't take it, the payment is kept, the reason is logged and **Post them** posts it once the cause is fixed. A payment still on its way (a transfer the bank hasn't received) posts nothing until it is marked received. A business receipt's share of an order on account is recorded on the order as a payment on account, which posts nothing more: the receipt itself was posted.

## TDS

Tax deducted at source has its own page, [TDS](./tds.md). In the ledger it shows as two ledgers:

- **TDS payable** (role `tds_payable`) is credited when a payment to a supplier, a self-invoice's payment or a payroll run deducts tax, and debited when a challan pays it. Accounts › TDS payable lists it by month and section with its due day.
- **TDS receivable** (role `tds_receivable`, made at first use under Loans and advances) is debited when a business customer deducts tax from what it pays. The receipt, or the set-off, settles the customer's orders by the money and the tax together.

The sections, rates, limits and due days are dated rule data ([Tax rule sets](./tax-rule-sets.md)), read by the day of the payment. What the TDS screens leave out is listed under [Limitations](./tds.md#limitations) on that page.

## Documents saved before the books took them

Accounts › Periods and locks shows the super admin a **Saved before the books took them** card: how many receipts, purchase entries, supplier payments, debit notes, refunds on debit notes and business receipts have no voucher yet. **Post them** posts each on its own date, in its own transaction, under the same key the inline posting uses, so a second press posts nothing new. A document the books can't take (a locked month, no bank account set, a missing ledger) is skipped and listed with why; no month is unlocked. Voided purchase entries and reversed payments net to nothing and are left out. A payment refunded later still counts: its money came in, and its refund voucher posts the way back.

The card also counts **Payments taken back, still on Customer advances**: a payment taken back after its order's invoice, whose debt sits on Customer advances with nothing owed on Customers. **Post them** owes each again on Customers ([A payment taken back after the invoice](./tax-invoices.md#a-payment-taken-back-after-the-invoice)), after the documents, because a receipt not posted yet may be what the advance is short of.

A business's receipt that was taken back before the books took it is not posted, and not counted with the business receipts. **Receipt entered wrongly** leaves nothing to post. **Cheque bounced** leaves these, which the card counts as **Entries of bounced cheques**:

| Entry                                                                          | Debit          | Credit                    | Dated                                          |
| ------------------------------------------------------------------------------ | -------------- | ------------------------- | ---------------------------------------------- |
| The TDS the customer deducted, which stands                                    | TDS receivable | Customers                 | The receipt's own day                          |
| The bank's charge passed on                                                    | Customers      | The ledger picked         | The return day, or the first open day accepted |
| The money, only of a cheque received before the books start and returned since | Customers      | The bank it had landed in | The return day                                 |

Each carries the key the bounce itself uses (`businessReceipt:<id>:bounced:tds`, `:bounced:charge` and `:bounced`), so whichever of the two books it, it is booked once. Each posting of a business's receipt takes the turn of that customer's account first, as the bounce does, and reads the receipt again there. A payment on an order is posted in the payment's own turn (`claimForPayout`), a write on the record its undo voids, so it is never posted while it is taken back. A charge recorded without the ledger picked for it is listed as not posted, with why; no ledger is guessed.

Anyone else holding `accounts.lock` sees that only the super admin can do this (the API refuses with `catch_up_super_admin_only`).

## Periods and locks

Each month is open, closed for staff or locked, separately for each part of the books: sales, purchases, stock, cash, bank, payroll, journals, and receipts, refunds and gift cards. The full rules are in [Periods and locks](./periods-and-locks.md):

- [which part a posting belongs to](./periods-and-locks.md#which-part-a-posting-belongs-to), decided by one table over the closed list of voucher sources;
- [what a filed GST return shuts](./periods-and-locks.md#what-a-filed-gst-return-shuts), by the GST lines a voucher carries;
- [the checks before a lock](./periods-and-locks.md#the-checks-before-a-lock) and [who may reopen a month](./periods-and-locks.md#reopening-a-month).

Every posting meets the same three checks: a locked month refuses it (`period_locked`), a month closed for staff refuses anyone without `accounts.lock` (`period_closed_for_staff`), and a filed return refuses a voucher that carries its GST lines (`gst_filed`).

### How a document's entry is undone

An entry a document posted is never edited or reversed on its own voucher page (`voucher_posted_by_document`), apart from [one older than the books](#entries-dated-before-the-books-start) whose register follows. The one table `VOUCHER_SOURCES` (`packages/core-domain/src/ledger/voucher-sources.ts`) says, for each such source, which way its entry is undone (`way`), and the voucher page shows the sentence for the last two:

| Way             | Meaning                                                               | Sources                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `undo`          | The document's own undo turns the entry round                         | Credit note and the input tax it reverses, credit-note refund, gift card sale, purchase entry, purchase return, supplier payment, expense bill and its credit note, fee invoice, self-invoice, payment voucher, a supplier's advance set against a bill or used, a recharge's use, an opening balance of a supplier or a business, stock adjustment, a stock count's input tax, transfer, payroll run, a payment of the year's bonus, a staff advance, statutory payment, a month's depreciation, an asset's purchase and its disposal, GST set-off, challan, composition tax and ISD distribution, TDS challan, year close and profit appropriation, books import, imported payout, order payment and business receipt (Cheque bounced, Receipt entered wrongly), a set-off between a business's two accounts |
| `next_document` | Never undone; the next document of its kind corrects it               | Tax invoice, debit note and its input tax, a credit note's cancel entry and its input tax, refund voucher, salaries paid                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `owed`          | Its undo is not built; the entry is locked on the voucher page anyway | The write-off of GST credit that lapsed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Every undo runs through `LedgerService.reverseByKey`: a reversal linked to the entry, the entry marked reversed, keyed `<key>:undo` so a second run posts nothing. It is dated today unless a day is sent (`DocumentUndo`: `{ reason, on? }`), and takes a reason of at least 3 characters. One check answers what stops any of them (`LedgerService.undoHold`):

| Code                     | Meaning                                                                                             |
| ------------------------ | --------------------------------------------------------------------------------------------------- |
| `undo_in_future`         | The undo is dated after today, other than the entry's own day when that is later                    |
| `undo_bank_matched`      | An accepted bank statement line is matched to the entry: unmatch the line first                     |
| `undo_cash_sheet_closed` | The entry moved a cash box on a day whose cash sheet is closed, and was counted with it             |
| `undo_gst_filed`         | The entry carries GST lines of a month whose return is filed. The next document corrects it instead |

A document posted again after its undo carries a run number in its keys (`postingRun` on a GST return's draft, `matchRun` on a fee invoice, `postRun` on a payroll run), so it is a new entry that still posts once. The undos with a route of their own, and what else refuses them:

| Document                 | Route                                                     | Also refused                                                                                                                |
| ------------------------ | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| TDS challan              | `POST /admin/accounts/tds/challans/:id/undo`              |                                                                                                                             |
| A GST return's postings  | `POST /admin/accounts/gst/returns/:id/postings/undo`      | Once the return is marked filed (`gst_postings_filed`); a PMT-06 deposit the quarter's GSTR-3B set off (`gst_deposit_used`) |
| A supplier's credit note | `POST /admin/expense-bills/:id/credit-notes/:noteId/undo` |                                                                                                                             |
| A set-off on the advance | `POST /admin/expense-bills/:id/set-offs/:entryId/undo`    |                                                                                                                             |
| A recharge's use         | `POST /admin/suppliers/:id/prepaid-use/:useId/undo`       |                                                                                                                             |
| A fee invoice's match    | `POST /admin/accounts/fee-invoices/:id/unmatch`           | While the expense bill it made is posted (`fee_invoice_bill_stands`)                                                        |
| A statutory payment      | `POST /admin/payroll/statutory/:kind/:period/paid/undo`   |                                                                                                                             |
| A posted payroll run     | `POST /admin/payroll/runs/:month/posting/undo`            | Once paid (`payroll_undo_paid`); a later run, a statutory return of the month, or a challan for its salary TDS stands on it |
| A month's depreciation   | `POST /admin/accounts/assets/depreciation/:month/undo`    | While a later month is posted, or an asset it charged was sold since ([Fixed assets](./fixed-assets.md#undo-this-month))    |
| An asset's purchase      | `POST /admin/accounts/assets/:id/purchase/undo`           | While depreciation or a disposal stands on it ([Fixed assets](./fixed-assets.md#undo-its-purchase))                         |

### Who is waiting on a posting

Every caller of `LedgerService.post` says what it is. A person's document passes the signed-in person's right to post into a month closed for staff (`mayPostWhenClosed`, read from the session). A posting nobody is waiting on passes `late: 'automatic'`: a gateway's refund answer, a PayPal refund, a payment dispute, commission, a settlement import, a month's payroll and a bonus run, a depreciation run, the approval of a staff claim ([Cash](./cash.md#expense-claims)). When its month is shut it moves to the first open day by itself, with its true day in the narration. Sales documents are dated the day they are issued and are never late. A credit note, a debit note and a transfer's dispatch and receipt are dated the day they are made and carry no right to post into a closed month: while that month is shut they are refused, with the day to offer.

### A late document

A document dated in a month that is shut, or whose return is filed, is placed by one rule, `lateDocumentPlan`: the books keep its true day while the month is open for its part; input tax caught by a filed return waits on **GST input awaiting claim** until the first month whose return is not filed; and only when the month itself is shut does the voucher post on the first open day, which a person accepts by sending `bookOn` back (its input tax waits from there when that month's return is filed too). See [Late documents](./periods-and-locks.md#late-documents).

Every change to the books (vouchers posted or reversed, ledgers, groups and month locks) is kept in the audit log for eight years, in its own `books` tier.

## Document locks

`POST /admin/document-locks` gives a document to one person. The holder's page reports in every 30 seconds while they are active on it, and the lock ends when they leave the page or after two minutes without activity. Others read the document under a banner naming the holder and their role (`GET /admin/document-locks/:type/:id`), and may ask them to release it (`POST /admin/document-locks/ask-release`; the holder's page shows who asked). A super admin may take a document over. Requests and take-overs are logged in the document's edit log.

## Permissions

| Code                     | Allows                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------- |
| `accounts.index`         | read the chart, vouchers, statements and periods                                      |
| `accounts.post`          | post and edit vouchers by hand (reversal also needs the Administrator role)           |
| `accounts.edit`          | add and change groups and ledgers, and set where money lands                          |
| `accounts.lock`          | close or lock months, post into a month closed for staff, and (super admin) Post them |
| `accounts_template.edit` | make, publish and install accounts templates                                          |

## API

| Method and path                                                                        | Purpose                          |
| -------------------------------------------------------------------------------------- | -------------------------------- |
| `GET /admin/accounts/chart` (see below)                                                | groups and ledgers               |
| `POST /admin/accounts/chart/groups`, `POST …/chart/ledgers`, `PUT …/chart/ledgers/:id` | change the chart                 |
| `GET /admin/accounts/balances?on=`                                                     | each ledger's balance on a day   |
| `GET /admin/accounts/ledgers/:id/statement?from=&to=&locationIds=`                     | a ledger's statement             |
| `GET /admin/accounts/vouchers`, `GET …/vouchers/:id`                                   | vouchers                         |
| `PUT /admin/accounts/vouchers/:id`, `GET …/vouchers/:id/history`                       | edit into a new version; history |
| `GET /admin/accounts/vouchers/:id/tax-rate?date=`                                      | the rate an edit's tax is at     |
| `POST /admin/accounts/vouchers`, `POST …/vouchers/:id/reverse`                         | post and reverse                 |
| `GET /admin/accounts/periods`, `POST /admin/accounts/periods`                          | month states and locks           |
| `GET /admin/accounts/money-landing`, `PUT /admin/accounts/money-landing`               | where money lands                |
| `GET /admin/accounts/catch-up`, `POST /admin/accounts/catch-up`                        | what waits, and Post them        |

How these routes follow a person's locations ([the place guard](../backend/security-and-identity.md)):

- The chart, its changes and the periods grid are the whole company's and hold no figure; they open with their permission alone.
- The chart is read whole with `accounts.index`. It opens for `payroll.index`, `purchase.payment`, `purchase_return.settle` and `refund.action` too, because payroll's pay forms, an expense bill's Pay pop-up, a purchase return's Settle pop-up and the pop-ups that give a buyer's money back list the accounts money is paid from or comes into. Those people are answered with that part alone (`payingChart`): the groups playing cash in hand, bank accounts and bank overdraft, with their active ledgers. Every other group and ledger is left out. Both answers name the cash boxes the person may not use, those of a location they don't work at (`othersCashBoxes`). The pop-ups that give money back, and those that take money in (a returned refund, a carrier's claim, a dispute's money, an asset sold), leave them out, as an asset's **Paid from** does.
- Balances and a ledger's statement count only the locations the person may see.
- A voucher, its history and its tax rate open when the person may see one of its lines' locations. An edit or a reversal needs the person to work at every location the voucher has a line at; a new voucher's lines must be at locations they work at (`403 location_out_of_scope`). A voucher typed by hand, of any kind, takes cash out of a cash box only when they work at the box's location, whatever location its lines name (`LedgerService.postByHand`).
- The voucher list, the drafts, locking and reopening months, marking a GST return filed, the lock checks, setting up the books, **Post them** and its count, and the TDS payable, challan, 26Q and receivable routes are the whole company's and need every location.
