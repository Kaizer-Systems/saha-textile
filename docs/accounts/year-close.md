---
title: Year close
description: The ten checks before a financial year closes, the closing entries, where the year's profit goes for each kind of business (including a firm's sharing as the deed says), how a closed year is reopened or marked finalised, and how reports read the years after.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: year close reopen closed year second person approve request lapse finalised finalise accounts approved audited income-tax return filed years close in order history capital account opening capital brought in closing entries profit and loss appropriation partners deed interest on capital remuneration 40(b) 194T TDS capital drawings general reserve retained profit balance sheet
source_of_truth:
    - packages/contracts/src/ledger.ts
    - packages/contracts/src/company.ts
    - packages/core-domain/src/ledger/year-close.ts
    - packages/core-domain/src/ledger/profit-share.ts
    - apps/api/src/ledger/year-close.ts
    - apps/admin/src/app/features/accounts/year-close-page.ts
    - apps/admin/src/app/features/accounts/year-close-page.html
    - apps/admin/src/app/core/accounts/year-close.gateway.ts
---

# Year close

Closing a financial year runs ten checks, posts where the year's profit goes together with the closing entries, and
locks the year. It is done on Accounts › Periods and locks › Close the year: the accountant prepares, and someone with
`accounts.lock` (the CA login or the Administrator role) closes.

The page offers the running year and the three before it, leaving out any year that ended before the books began
(Settings › Company, books start), and opens on the last year that has ended, or on the running year when the books
began after it.

## The ten checks

Cash sheets closed, banks reconciled or confirmed to the year's last day, the year-end stock count, no transfer in
transit, depreciation to the year's last month, every month's payroll posted, every GST return the year needs filed, suspense and clearing
ledgers empty (or carried with a note), accruals confirmed, and the closing entries posted. A check for a part of the
software not in use reads "not in use". The closing entries may be posted once every other check is done; the year may
be closed once they are posted and up to date.

- **Banks**: each account is reconciled when its statement has lines inside the
  year, reaches the year's last day and every line of the year is accepted; or confirmed when the accountant's
  statement balance for that day (`POST …/banks/:bankAccountId`, `statementBalanceINR`, negative when overdrawn; null
  takes it back) equals the books and every line of the year it has is accepted: an idle account, a fixed deposit or
  an unused overdraft. An account switched off with nothing in it is left out. The view lists each account
  (`banks[]`: state, books' balance, confirmed balance); who confirmed and when are kept on the year-close record. A
  statement line imported by mistake (not an accepted one) can be taken out from the bank account
  (`DELETE /admin/accounts/banks/:id/lines/:lineId`, kept in the edit log).
- **Payroll**: every month in which someone was on the rolls (joined by its last day, not gone before
  its first) needs a posted or paid run, counted from the month the books start; staff on the rolls with no run at
  all never pass. A month paid outside the app carries a logged mark with the reason
  (`POST …/payroll-outside`, `months` and `reason`, `accounts.lock`; null takes the marks back). The view lists each
  month (`payroll[]`: posted, outside or open). With nobody on the rolls, the check reads "not in use".
- **GST**: each active GSTIN's returns for the months it was registered; a quarterly return is due for its quarter,
  named by the quarter's last month, as the GST module's periods give it.
- **Stock count**: every active warehouse's year-end stock settled (see [The year-end stock](#the-year-end-stock)).
- **Suspense and clearing**: every ledger under Suspense, and every clearing ledger: each payment gateway's own, a
  payment method's own, Payment gateway clearing, UPI and card clearing, and Cash on delivery with couriers.

### What is settled on the page itself

Three checks carry their own controls on Close the year while the year is open; on a closed year the page shows what
was recorded and nothing to press. [Close the financial year](../guides/close-the-financial-year.md) walks through
them.

| Check       | The page lists                                                              | The control                                                                                                                     | Who               |
| ----------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| Banks       | Each account whose state is `open` or `confirmed`, with the books' balance  | The statement balance (a numbers-only box) and which way it is, then **Confirm this balance**; **Take back** on a confirmed one | `accounts.post`   |
| Stock count | Each count in `stock.farCounts`                                             | A reason and **Accept for the year**; **Take back** on an accepted one                                                          | `accounts.lock`   |
| Stock count | Each warehouse no count settles, and each that carries the not-counted note | A reason and **Record that it was not counted**; **Take back** on a note                                                        | The Administrator |
| Payroll     | The months marked as paid outside the app                                   | The open months in a list, a reason and **Mark as paid outside the app**; **Take back** on a marked month                       | `accounts.lock`   |

- The balance box takes digits only, so an overdrawn or owed balance is chosen beside it and sent as a negative
  amount. A confirmed balance that differs from the books, or agrees while lines of the year are unmatched, is said in
  words under the account.
- A reason is at least 10 characters, as the routes ask.
- The page records a not-counted note for one warehouse at a time. A note recorded for every warehouse at once (the
  route takes a null location) still stands after a warehouse's own note is taken back, so **Take back** asks before
  it takes that one back for all of them.
- While a check holds the close, a line under the heading says that some checks are still open.

## Which years can be worked on

A year's days and months come from the company's "Financial year starts in" (Settings › Company), never a month in
code. Confirming, a bank's confirmation, the stock and payroll marks, the closing entries and the close are refused
for a year that has not reached its last day (`year_not_over`) or that ended before the books start
(`year_before_books`). The marks are refused once the year is closed (`year_closed`).

**Years close in order.** A year's opening figures are the closing figures of the year before, so the close of a year
waits for the year before it when that year lies inside the books (it ends on or after the books start) and is not
closed: `year_before_not_closed`, with the year to close first. The first year in the books waits for none. The
preparing steps (confirming, the marks, the closing entries) never wait; the page says which year is waited for.

**A confirmation goes over the year as it was read.** The year carries its `revision`, and confirming the accruals,
carrying the suspense or saving the profit choice names the one it was made on. When somebody else has saved the year
since, it is refused (`year_close_changed`) and the page reads the year again; what was picked and typed stays.

**The close saves what was checked.** The twelve months' locks, the closed record and its line in the edit log are saved
in one transaction, and only while no entry came into the year since the ten checks were read. When one did, the checks
are read again; an entry the closing entries leave out holds the close back (`year_close_checks_open`) until they are
posted again. When entries keep coming in, it is refused with `year_close_changed`.

The first year of the books rests on what stood the day before they started too, so its close also reads the checks
again when an opening balance or opening stock came in since. One being entered or undone while the year closes is
refused once it is closed: `opening_year_closed`, and `books_eve_shut` for an import undone or an entry older than the
books reversed on that day.

Those figures are final from then on, since every later year carries them on. `LedgerService` refuses them with
`opening_year_closed` whatever enters them: a customer's or supplier's opening bill, balances brought in on Accounts ›
Import, a bank account's opening balance dated before the books, and opening stock. While the first year is
[reopened](#after-the-close-reopening-and-the-finalised-mark) they are taken again.

## After the close: reopening and the finalised mark

A year stands in one of three ways (`yearStanding` in `packages/core-domain/src/ledger/year-close.ts`):

| Standing  | Meaning                                                                                                |
| --------- | ------------------------------------------------------------------------------------------------------ |
| Open      | Never closed, or reopened                                                                              |
| Closed    | Closed and locked. The latest closed year can still be reopened                                        |
| Finalised | Its accounts were approved, it was audited, or its income-tax return was filed. It never changes again |

### Reopening the latest closed year

1. **The Administrator asks**, with a reason of at least 10 characters (`POST …/:year/reopen`). Anyone else is
   refused with `403 year_reopen_administrator_only`.
2. **A second person answers** (`POST …/:year/reopen/answer`): someone else who holds `accounts.lock` on an active
   account, never the asker (`403 year_reopen_not_the_asker`). They approve, or refuse with a reason. The answer
   names the request it read, so an old screen answers nothing newer (`year_reopen_no_request`).
3. **With nobody else who may lock months**, the Administrator's request reopens the year at once, alone. The reason
   is kept and the history says so.

A request lapses when nobody answers it within the days of the rule entry `year_reopen_request_days` (rule set
RS-YEARS, version 2: 7 days for requests asked from 24 December 2026). The entry in force on the day the request was
asked gives its last day; a request asked while no such entry is installed waits until it is answered. A lapsed
request is answered by nobody (`year_reopen_request_lapsed`), and the Administrator may ask again. While a request
waits, a second one is refused (`409 year_reopen_already_asked`).

Only a closed year reopens (`year_not_closed`), never a finalised one (`year_finalised`), and the latest closed year
first: while a later year is closed, the earlier one is refused with `year_later_closed` and that later year.

What a reopening does, in one transaction:

- The year's record is saved as open, only while it still stands as it was read. Of two approvals at the same moment
  one is refused with `409 year_close_changed`.
- The closing entries are marked out of date (`closingStaleSince`). The closing check stays red whatever the figures
  say, until **Post the closing entries** runs again; only then can the year close again.
- The year after, when it has a record, is told its opening figures changed (`openingChanged`). Its own closing
  entries read as out of date until they are posted after the reopened year is closed again.
- The months stay locked. Each follows the month rule from here: the Administrator opens the month that needs a
  change, and it locks itself again at the end of that day ([Periods and locks](./periods-and-locks.md#reopening-a-month)).
  A month of a year that is closed and not reopened does not loosen (`year_closed_reopen_year_first`), and a month
  whose GST return is filed never reopens for the sides that return shuts.

The year's own closing entries, and the reversal of the earlier ones, are dated the year's last day and are not held
by that month's lock.

### The finalised mark

The Administrator marks a closed year finalised (`POST …/:year/finalise`) with which of the three it rests on
(`accounts_approved`, `audited`, `income_tax_return_filed`), that paper's day and, when it has one, its reference
(a UDIN or an acknowledgement number). The day lies after the year's last day (`finalised_day_inside_year`) and is not
in the future (`finalised_day_in_future`). A request to reopen that was still waiting is closed by the mark.

From then on the year never reopens and none of its months loosens (`year_finalised`). A correction to a finalised
year goes only as a prior-period entry in the open year.

### The history

Every close, request, refusal, lapse, reopening and the finalised mark is kept on the year's record in `history`,
oldest first, with who, when and why; nothing is overwritten. A year closed before the history existed shows its one
close. Each step is also written to the edit log (`accounts.year.closed`, `accounts.year.reopen_asked`,
`accounts.year.reopen_refused`, `accounts.year.reopened`, `accounts.year.finalised`) in the `books` tier. The names
on a history line are kept as they were on that day.

## The year-end stock

Each active warehouse's stock at the year's end is settled in one of four ways (AS 2 needs the year-end quantity;
ICAI SA 501 accepts a count on another date with the movements in between accounted for). The view's `stock` lists each warehouse with how it is settled, the count and its day, and the days from the
year's end; the check counts the warehouses not settled and the counts around the year's end still open.

- **A full count on the year's last day**, or on another day **worked back** (after the year's end) or **forward**
  (before it). A full count is a posted count of everything at the warehouse (or of every location) with every line
  counted: the lines with stock in the books, below nought too, by the counters, and the empty ones confirmed in one
  logged step ("none found for the rest", see [Purchases and stock](../admin/purchases-and-stock.md#stock-counts-at-the-year-end)).
  The nearest full count to the year's last day is taken.
- **The distance.** A full count no further from the year's last day than the company's distance needs no reason. The
  distance is Settings › Inventory `yearEndCount.rollDays` when set, else RS-STOCK `count_roll_days` in force on the
  year's last day (dated rule data). The distance is not a hard limit: a full count further away is listed in
  `stock.farCounts` with its days from the year's end, and settles the warehouse once someone with `accounts.lock`
  accepts it with a reason (`POST …/stock-counts/:countId/accept`; null takes it back).
- **Cycle counts**, when the company keeps its stock that way (`yearEndCount.cycleCounts`): the posted counts of the
  year at a warehouse (or of every location) that together counted every item the warehouse held in the books on the
  year's last day, by the day movements happened. The view gives how many held items no count of the year counted.
- **A note that a warehouse (or every warehouse) was not physically counted**, with the reason: a super admin only
  (`POST …/stock-not-counted`, `stock_not_counted_super_admin_only` otherwise; null takes it back). It is kept on the
  year-close record with their name and the time.

When the year closes, how each warehouse was settled is kept on the record (`stockBasis`). The balance sheet as at the
year's last day prints the not-counted notes and the far-off counts accepted, with their reasons, among its notes, and
the profit and loss account prints the months marked as paid outside the app
([Financial statements](./financial-statements.md#notes)). `GET …/stock-counts/:countId` works a count's lines to the year's last day: the physical quantity there is
what was counted less what happened between the year end and the count (worked back), or plus what happened from the
count to the year end (worked forward); the books' quantity there is what is on hand now less everything that
happened after the year end. Movements count by the day they happened (a document's own day, the moment recorded for
rows that carry none), the count's own corrections left out. Year close reads every count, page after page.

Where a count's differences go when it was taken after a year's end while that year is open, and the GST month its
input tax reversal goes into, are described under
[Purchases and stock](../admin/purchases-and-stock.md#stock-counts-at-the-year-end).

## Reports for the auditor

Two reports follow the kind of business and its situation, from dated rule data:

- **CARO 2020 clause 3(ii)(a)** (`GET /admin/accounts/reports/caro-stock?from=&to=&locationId=`): stock counts posted in
  the period, each class (pieces; fabric by the metre) with book against counted quantity, the net difference and its
  share, flagged at RS-CARO `caro_inventory_discrepancy`'s line (10%). Whether CARO applies is read for the
  financial year the period ends in, on its last day (`caro`: `applies`, `basis`, `linePercent`): never for a kind
  whose effects say it may not (`kindEffects().caroMayApply`: a proprietorship, a firm, an LLP: `not_a_company`), not
  for a one person company (`excluded_kind`), a small company (`small_company`) or a private company within the
  paid-up, borrowing and revenue limits (`private_within_limits`), each limit dated data. The figures come from the
  books: paid-up capital (Share capital), with reserves and surplus and every year's profit, the most owed on any day
  of the year on the loan groups and bank overdrafts, the year's income, and the year before's sales. Where CARO does
  not apply, no counts are listed. Each count's classes are worked out from the count read whole.
- **Form 3CD clause 35** (`GET /admin/accounts/reports/form-3cd-quantities?year=`): each item's opening stock, opening
  stock brought in during the year, purchases, purchase returns, sales, sales returns, shortages, excesses and closing
  stock for the year (pieces, or tenths of a metre), by the day each movement happened; holds, reservations and moves
  between locations are left out. Beside it, whether a tax audit applies (`taxAudit`): the year's turnover (the one
  confirmed for the whole PAN in Settings › Company › Turnover by year, else the books' sales) against RS-LIMITS `tax_audit_turnover` and
  `tax_audit_turnover_low_cash` read on the year's last day: `yes`, `no`, `depends_on_cash_share` between the two, or
  `no_rule_data`.

## Where the year's profit goes

The year-close page asks where the profit goes before the closing entries post. The choices follow the kind of
business set in Settings › Company:

| Kind                                | Choices                                                                                                        |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Proprietorship                      | Keep in profit and loss · move to capital, drawings closed into capital · move to capital, drawings kept apart |
| Partnership firm, LLP               | Keep in profit and loss · share as the deed says · share in the ratio only                                     |
| Private limited, one person company | Keep as surplus · move an amount or a % of the profit to general reserve                                       |

A business that has closed an earlier year keeps "keep in profit and loss" until someone picks another choice;
otherwise the default is the kind's usual one (capital for a proprietor, the deed for a firm or LLP, keep for a company).
Dividends are not posted at close.

The choice posts its own voucher, dated the year's last day, before the closing entries (source `profitShare`). Unlike the
closing entries it counts in every balance: capital, partners' current accounts, general reserve and TDS payable
move for real. Changing the choice, or anything the sharing reads, marks the closing entries out of date; posting
them again reverses both vouchers and posts both afresh.

Posting is one claim and one transaction, so a year's profit is never posted twice. The year-close record is first
saved with the next run number (`closingRun`) on the revision that was read; a second person pressing at the same
moment is refused (`year_close_changed`) before anything posts. Every profit or closing entry of the year that still
stands is found by its source, turned round by a linked reversal, and the two new entries are posted under
`profitShare:<year>:<run>` and `yearClose:<year>:<run>`, with the record, in one transaction: a failure leaves the
books and the record as they were. Posting again while entries stand needs the Administrator role
(`reverse_super_admin_only`), as a reversal on a voucher's page does. Both entries are dated the year's last day and are never booked on another day: when that day is shut for journals they are refused, not moved.

### Sharing a firm's or LLP's profit

Settings › Company › Partners holds the deed: each partner's profit share, interest on capital, whether they work in
the business, and remuneration as a fixed sum a month, a % of book profit, or none. "A new deed from a date" keeps
the terms in force as an earlier deed ending the day before; a year that spans two deeds uses each for its own days. A day
no deed covers (before the deed began with no earlier one holding it, or a gap between deeds) pays no interest or
remuneration, and the partners share that day's profit equally (Partnership Act s.13(a), (b); s.40(b) allows only what
a deed authorises, from its date).

- **Interest on capital** is worked day by day on each partner's capital ledger (money brought in or taken out counts
  from the next day; opening balances brought in count from the first day), or on the year's opening capital when
  the deed says so.
- **Remuneration** goes only to working partners: a month's sum under the deed ruling on the month's first day, or
  the deed's % of book profit for the days it ruled.
- **The rest** is shared in the ratio, weighted by the days each deed ruled, to the paisa.
- **A loss year** pays interest and remuneration only when the deed says so; otherwise the whole loss is shared in
  the ratio. "Share in the ratio only" never pays interest or remuneration.
- **Tax limits are shown, never forced:** interest above the most the law allows a year, and remuneration above the
  limit on book profit after that interest. Both come from the rule set
  [RS-PARTNERS](./tax-rule-sets.md#rs-partners-what-a-firm-may-deduct-for-its-partners), read on the year's last day.
  With no rule in force for the year, a sharing by the deed waits (`partner_rules_missing`); a sharing in the ratio only
  needs none.
- **TDS under s.194T** is taken at the rate of RS-TDS `partner_payments` (10% above ₹20,000 a year from 1 April 2025)
  once a partner's interest and remuneration for the year pass its limit, rounded to the rupee. The entry is read on
  the year's last day, the day those amounts are credited; with none in force, no TDS. A share of profit carries none.

What it posts, at the head office (the first location made): interest, remuneration and the share each debited to
their appropriation ledgers (`interest_on_partners_capital`, `partners_remuneration`, `partners_profit_share`),
each partner's current account credited (capital account when capital is fluctuating), and the TDS taken from it
to `tds_payable_partners`. In the same transaction each partner's TDS is kept as a deduction (source `partnerShare`,
under the year, the run and the partner), dated the year's last day, with the partner's PAN from Settings › Company.
It is then due, paid by a challan and listed in the 26Q working as a supplier's is ([TDS](./tds.md)). When the closing
entries are posted again, a deduction whose figures are the same is left as it stands, with its challan; any other is
marked undone and a new one kept. A partner who left is held in an earlier deed only, which has no PAN: their line in
the working has none, and it is filled in when the return is filed. The firm's chart version 3 adds the last two ledgers; the appropriation account's
version 2 shows the share of profit and the balance carried as lines of their own.

### A proprietor's and a company's profit

A proprietor's profit moves from the profit and loss account (each location's own) to capital; with drawings closed,
each location's drawings balance moves into capital too. A company moves the chosen amount, or %, of a profit to
general reserve; nothing moves in a loss.

## Reports in the years after

The closing entries show on ledgers but never count in balances, so every report reads a closed year as it was.
Statements and the trial balance export carry every earlier year's profit (income and expense up to the year's
start) into the profit and loss account, where the choice above takes it out again: the balance sheet balances in
every year, and the trial balance shows income and expense for the year so far.

The trial balance on a year's last day reads the books before its closing: the voucher that
moved the year's profit (read from the year-close record, while it stands) is left out there as the closing entries
are, so the day never shows the year's income and expense beside a capital that already holds the profit. The export
(`trial_balance_csv`) and Reports › Trial balance (`GET /admin/accounts/trial-balance?on=&locationId=`, with
`beforeClosing`) read the same figures, and the page says above the table that they are the books before closing.

## The capital account on the balance sheet

Reports › Balance sheet reads the owners' funds as a capital account (`capitalAccount` on the statement, worked out by core `capitalAccountColumns`), so the year's result never shows as a separate row under a capital that already holds it.

- **Proprietor:** the Owner's funds line takes the place of the "Profit (loss) for the year" line beneath it, and its note is the capital account: As on the year's first day, Add: capital brought in, Add: profit or Less: loss for the year, Less: drawings, and Other entries only when something else touched the capital account. They add up to the Owner's funds line (see [Financial statements](./financial-statements.md)).
- **Firm or LLP:** after the statement, a table with a column for each partner's capital and current account that holds or moved anything: opening, capital brought in, the year's share less TDS (the year close's sharing voucher), drawings and the balance on the day.
- How it's read: the year's entries on those ledgers at the locations in view (`LedgerService.entries`), leaving out the year close's sharing and closing vouchers; credits to capital are brought in, debits to drawings are drawings, and the profit is the year's income less expense. Companies show share capital as it is.
- The statement's PDF and Excel files carry the same note.

## API

| Method | Path                                                            | Does                                                                              |
| ------ | --------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| GET    | `/admin/accounts/year-close/:year`                              | The checks, the profit choice in force, the choices and their plan                |
| POST   | `/admin/accounts/year-close/:year/confirm`                      | Confirm accruals, carry suspense with a note, or save `profitChoice`              |
| POST   | `/admin/accounts/year-close/:year/closing-entries`              | Post where the profit goes and the closing entries                                |
| POST   | `/admin/accounts/year-close/:year/banks/:bankAccountId`         | Confirm (or take back) a bank account's statement balance on the year's last day  |
| GET    | `/admin/accounts/year-close/:year/stock-counts/:countId`        | A count's lines worked to the year's last day                                     |
| POST   | `/admin/accounts/year-close/:year/stock-counts/:countId/accept` | Accept (or withdraw) a full count further than the distance, with a reason        |
| POST   | `/admin/accounts/year-close/:year/stock-not-counted`            | The note that a warehouse was not physically counted                              |
| POST   | `/admin/accounts/year-close/:year/payroll-outside`              | Mark months paid outside the app, with the reason                                 |
| POST   | `/admin/accounts/year-close/:year/close`                        | Close and lock the year                                                           |
| POST   | `/admin/accounts/year-close/:year/reopen`                       | Ask to reopen the latest closed year, with a reason (the Administrator)           |
| POST   | `/admin/accounts/year-close/:year/reopen/answer`                | A second person approves or refuses the request: `{ requestId, approve, reason }` |
| POST   | `/admin/accounts/year-close/:year/finalise`                     | Mark a closed year finalised: `{ basis, on, reference }` (the Administrator)      |

Reads ask `accounts.index`; confirming, a bank's confirmation and the closing entries ask `accounts.post`; accepting a
count, the not-counted note, the payroll mark, the close, the request to reopen, its answer and the finalised mark
ask `accounts.lock`; asking and finalising are also the Administrator's alone. The year close is the whole
company's: every route needs every location (`403 location_out_of_scope`;
[the place guard](../backend/security-and-identity.md)).
