---
title: Year close
description: The ten checks before a financial year closes, the closing entries, where the year's profit goes for each kind of business (including a firm's sharing as the deed says), and how reports read the years after.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2026-12-12'
search_keywords: year close capital account opening capital brought in closing entries profit and loss appropriation partners deed interest on capital remuneration 40(b) 194T TDS capital drawings general reserve retained profit balance sheet
source_of_truth:
    - packages/contracts/src/ledger.ts
    - packages/contracts/src/company.ts
    - packages/core-domain/src/ledger/year-close.ts
    - packages/core-domain/src/ledger/profit-share.ts
    - apps/api/src/ledger/year-close.ts
    - apps/admin/src/app/features/accounts/year-close-page.ts
---

# Year close

Accounts › Periods and locks › Close the year. The accountant prepares; someone with `accounts.lock` (the CA login or
the Administrator role) closes.

The page offers the running year and the three before it, leaving out any year that ended before the books began
(Settings › Company, books start), and opens on the last year that has ended, or on the running year when the books
began after it.

## The ten checks

Cash sheets closed, banks reconciled or confirmed to 31 March, the year-end stock count, no transfer in transit,
depreciation to March, every month's payroll posted, every GST return the year needs filed, suspense and clearing
ledgers empty (or carried with a note), accruals confirmed, and the closing entries posted. A check for a part of the
software not in use reads "not in use". The closing entries may be posted once every other check is done; the year may
be closed once they are posted and up to date.

- **Banks** (FY 2025-26 audit V-15, audit 2 B-07): each account is reconciled when its statement has lines inside the
  year, reaches the year's last day and every line of the year is accepted; or confirmed when the accountant's
  statement balance for that day (`POST …/banks/:bankAccountId`, `statementBalanceINR`, negative when overdrawn; null
  takes it back) equals the books and every line of the year it has is accepted: an idle account, a fixed deposit or
  an unused overdraft. An account switched off with nothing in it is left out. The view lists each account
  (`banks[]`: state, books' balance, confirmed balance); who confirmed and when are kept on the year-close record. A
  statement line imported by mistake (not an accepted one) can be taken out from the bank account
  (`DELETE /admin/accounts/banks/:id/lines/:lineId`, kept in the edit log).
- **Payroll** (audit 2 C-19): every month in which someone was on the rolls (joined by its last day, not gone before
  its first) needs a posted or paid run, counted from the first month payroll was run in the app; earlier months were
  paid outside these books. With nobody on the rolls, the check reads "not in use".
- **Stock count** (V-17): only a posted count of everything at a warehouse, or of every location, ticks it, with every
  line counted. Which counts belong to the year, and the other ways a year's stock is settled, are described under
  [The year-end stock](#the-year-end-stock).

## Which years can be worked on

Confirming, a bank's confirmation, the closing entries and the close are refused for a year that has not reached its
last day (`year_not_over`) or that ended before the books start (`year_before_books`, audit 2 DT-06).

## The year-end stock

A count belongs to the year when it was started inside the year-end count window: from a day of the year's last month
to a number of days after the year ends. The window is a company practice (Settings › Inventory, `yearEndCount`) whose
default is dated data (`YEAR_END_COUNT_DEFAULTS`, 1 March to 15 April, ICAI SA 501), read on the year's last day.

## Where the year's profit goes

The year-close page asks where the profit goes before the closing entries post. The choices follow the kind of
business set in Settings › Company:

| Kind                                | Choices                                                                                                        |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Proprietorship                      | Keep in profit and loss · move to capital, drawings closed into capital · move to capital, drawings kept apart |
| Partnership firm, LLP               | Keep in profit and loss · share as the deed says · share in the ratio only                                     |
| Private limited, one person company | Keep as surplus · move an amount or a % of the profit to general reserve                                       |

A company that closed the year before keeps "keep in profit and loss" until someone picks another choice; otherwise
the default is the kind's usual one (capital for a proprietor, the deed for a firm or LLP, keep for a company).
Dividends are not posted at close.

The choice posts its own voucher, dated 31 March, before the closing entries (source `profitShare`). Unlike the
closing entries it counts in every balance: capital, partners' current accounts, general reserve and TDS payable
move for real. Changing the choice, or anything the sharing reads, marks the closing entries out of date; posting
them again reverses both vouchers and posts both afresh.

### Sharing a firm's or LLP's profit

Settings › Company › Partners holds the deed: each partner's profit share, interest on capital, whether they work in
the business, and remuneration as a fixed sum a month, a % of book profit, or none. "A new deed from a date" keeps
today's terms as an earlier deed ending the day before; a year that spans two deeds uses each for its own days. A day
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
- **Tax limits are shown, never forced:** interest above 12% a year, and remuneration above the s.40(b) limit
  (s.35(e) of the Income-tax Act 2025) on book profit after interest: the higher of ₹3,00,000 and 90% of the first
  ₹6,00,000, plus 60% of the rest.
- **TDS under s.194T** is 10% of a partner's interest and remuneration once the year's total passes ₹20,000, rounded
  to the rupee. A share of profit carries none.

What it posts, at the head office (the first location made): interest, remuneration and the share each debited to
their appropriation ledgers (`interest_on_partners_capital`, `partners_remuneration`, `partners_profit_share`),
each partner's current account credited (capital account when capital is fluctuating), and the TDS taken from it
to `tds_payable_partners`. The firm's chart version 3 adds the last two ledgers; the appropriation account's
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

The trial balance on a year's last day reads the books before its closing (FY 2025-26 audit V-18): the voucher that
moved the year's profit (read from the year-close record, while it stands) is left out there as the closing entries
are, so the day never shows the year's income and expense beside a capital that already holds the profit. The export
(`trial_balance_csv`) and Reports › Trial balance (`GET /admin/accounts/trial-balance?on=&locationId=`, with
`beforeClosing`) read the same figures.

## The capital account on the balance sheet

Reports › Balance sheet reads the owners' funds as a capital account (`capitalAccount` on the statement, worked out by core `capitalAccountColumns`), so the year's result never shows as a separate row under a capital that already holds it.

- **Proprietor:** the Owner's funds line takes the place of the "Profit (loss) for the year" line beneath it, and its note is the capital account: As on 1 April, Add: capital brought in, Add: profit or Less: loss for the year, Less: drawings, and Other entries only when something else touched the capital account. They add up to the Owner's funds line (see [Financial statements](./financial-statements.md)).
- **Firm or LLP:** after the statement, a table with a column for each partner's capital and current account that holds or moved anything: opening, capital brought in, the year's share less TDS (the year close's sharing voucher), drawings and the balance on the day.
- How it's read: the year's entries on those ledgers at the locations in view (`LedgerService.entries`), leaving out the year close's sharing and closing vouchers; credits to capital are brought in, debits to drawings are drawings, and the profit is the year's income less expense. Companies show share capital as it is.
- The statement's PDF and Excel files carry the same note.

## API

| Method | Path                                                    | Does                                                                 |
| ------ | ------------------------------------------------------- | -------------------------------------------------------------------- |
| GET    | `/admin/accounts/year-close/:year`                      | The checks, the profit choice in force, the choices and their plan   |
| POST   | `/admin/accounts/year-close/:year/confirm`              | Confirm accruals, carry suspense with a note, or save `profitChoice` |
| POST   | `/admin/accounts/year-close/:year/closing-entries`      | Post where the profit goes and the closing entries                   |
| POST   | `/admin/accounts/year-close/:year/banks/:bankAccountId` | Confirm (or take back) a bank account's 31 March statement balance   |
| POST   | `/admin/accounts/year-close/:year/close`                | Close and lock the year                                              |
