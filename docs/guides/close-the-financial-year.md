---
title: Close the financial year
description: Work through the ten checks of a financial year, choose where the year's profit goes, post the closing entries and close and lock the year, with what the lock means for the years after.
status: scaffolded
audience: [beginner, operator]
last_verified: '2026-12-23'
search_keywords: close the year year end financial year ten checks cash sheets banks reconciled year-end stock count transfers in transit depreciation march payroll gratuity GST returns filed suspense clearing accruals prepaid closing entries profit and loss capital drawings partners deed general reserve close and lock the year reopen closed year prior period
source_of_truth:
    - apps/admin/src/app/features/accounts/year-close-page.html
    - apps/admin/src/app/features/accounts/year-close-page.ts
    - apps/admin/src/app/core/accounts/year-close.gateway.ts
    - apps/admin/src/app/features/accounts/periods.html
    - apps/api/src/ledger/year-close.ts
    - packages/core-domain/src/ledger/year-close.ts
    - packages/core-domain/src/ledger/ledger-rules.ts
    - packages/adapters-db-mongo/src/seed/starting-roles.ts
---

# Close the financial year

Closing a financial year does three things: it proves the year is complete through ten checks, it posts the closing entries that carry the year's profit or loss to where it belongs, and it locks every month of the year for everyone. The next year then opens with every balance carried, and every report still reads the closed year as it was.

This guide is for the accountant who prepares the close and for the person who closes, usually the business owner or the CA.

## Who does this and what they need

| To do this                                                                                         | Permission on the Roles screen   | Code             | Starting role that holds it |
| -------------------------------------------------------------------------------------------------- | -------------------------------- | ---------------- | --------------------------- |
| Open **Close the year** and read the checks                                                        | Accounts › See the books         | `accounts.index` | Accountant, Auditor         |
| Confirm accruals, carry suspense with a note, save where the profit goes, post the closing entries | Accounts › Post vouchers         | `accounts.post`  | Accountant                  |
| Close and lock the year                                                                            | Accounts › Close and lock months | `accounts.lock`  | Administrator only          |
| Post the closing entries a second time, after something changed                                    | The Administrator role           | none             | Administrator               |

The year close belongs to the whole company. The page opens only for a person whose **Reach** covers every location, and every step on it needs **Works at every location** (set on the person's page in **Users**).

A year can be worked on from its last day onwards. The software refuses a year that is still running, and a year that ended before the books started.

## Before you begin

Close the twelve months first. [Month end for the accountant](./month-end-for-the-accountant.md) covers one month; the year's close reads the same work for all twelve. The year's last month also needs:

- every bank statement imported up to the year's last day and every line of the year accepted;
- a stock count at every warehouse location on or near the year's last day ([Count and move stock](./count-and-move-stock.md));
- depreciation posted through the last month;
- the last month's payroll posted ([Run a month's payroll](./run-a-months-payroll.md));
- every GST return of the year marked filed with its ARN ([GST returns step by step](./gst-returns-step-by-step.md));
- the year-end journals: expenses owed and unbilled, expenses paid in advance, and provisions such as gratuity.

## Step 1: open the year

1. Open **Accounts › Periods and locks** and press **Close the year**.
2. Choose the year in the box at the top right. The page offers the running year and the three before it, and opens on the last year that has ended.

The heading reads **Close the year** with the year, and beside it how many checks are done, for example "7 of 10 done".

## Step 2: work through the ten checks

Each check has a mark and a result on the right: a tick when it is done, a count of what is open, or **Not in use** when that part of the software is not used. A red mark holds the close. A yellow mark is a warning that may stand.

| Check on the page                                     | It is done when                                                                                                                   | Where to finish it                                               |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| **Every cash sheet closed, every difference settled** | No sheet of the year is open or waiting for a manager.                                                                            | **Cash › Cash sheets** and **Cash › Differences to resolve**     |
| **Banks reconciled to 31 Mar**                        | Each account's statement reaches the year's last day and every line of the year is accepted. The result reads "n of n".           | **Accounts › Bank accounts**, then **Reconcile** on each account |
| **Year-end stock count posted**                       | Every active warehouse location has its year-end stock settled by a full count, and no count around the year's end is still open. | **Stock › Stock counts**                                         |
| **No transfer in transit**                            | Every transfer that left during the year has been received.                                                                       | **Stock › Transfers**                                            |
| **Depreciation to March**                             | Every asset in use is depreciated through the year's last month.                                                                  | **Accounts › Fixed assets › Depreciation**                       |
| **March payroll posted; gratuity provision**          | Every month in which someone was on the rolls has a run that is **Posted** or **Paid**.                                           | **Payroll › Payroll runs**                                       |
| **GST returns filed to March**                        | Every return each GSTIN owed for the year is marked filed. The result reads "n of n".                                             | **Accounts › GST returns**                                       |
| **Suspense and clearing ledgers at zero**             | The suspense and clearing ledgers hold nothing on the year's last day, or the balance is carried with a note.                     | On this page: see below                                          |
| **Accruals and prepaid expenses entered**             | Someone has confirmed that the year-end journals are in.                                                                          | On this page: see below                                          |
| **Closing entries posted**                            | The closing entries are posted and still match the books.                                                                         | Step 4                                                           |

The names on the page say 31 March and March. The checks themselves follow the company's own year (**Financial year starts** on **Settings › Company**).

### The two checks answered on the page

**Suspense and clearing.** When these ledgers hold a balance on the year's last day, the check shows the amount and "Settle or carry with a note." Either clear the balance with entries, or type why it carries into the next year (at least five characters) and press **Carry with this note**. A carried balance is a warning and does not hold the close.

**Accruals and prepaid expenses.** Post the year-end journals from **Accounts › Vouchers › New voucher**. Then press **They're entered** on the check. The software cannot know whether a bill is still to come; this press records that a person has looked.

### The year-end stock count

A warehouse location's year-end stock is settled by a full count: every line with stock in the books counted, and the empty ones confirmed. A count on the year's last day settles it. So does a full count taken before or after that day, within the distance the company allows: the software works the count forward or back to the year's last day through the movements in between. A full count further away needs accepting with a reason (see Limitations). [Purchases and stock](../admin/purchases-and-stock.md#stock-counts-at-the-year-end) explains the count itself.

## Step 3: choose where the year's profit goes

Below the checks, a card shows **The year's profit** (or loss) and the kind of business. The choices follow that kind, as set on **Settings › Company**.

| Kind of business                    | Choices                                                                                                                                                                              |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Proprietorship                      | **Keep it in the profit and loss account** · **Move it to the proprietor's capital** (drawings closed into capital) · **Move it to capital, keep drawings apart**                    |
| Partnership firm, LLP               | **Keep it in the profit and loss account** · **Share it as the deed says** (interest on capital and remuneration first, then the rest in the ratio) · **Share it in the ratio only** |
| Private limited, one person company | **Keep it in the profit and loss account** · **Keep it as surplus, with part to general reserve** (a % of the year's profit, or an amount in ₹)                                      |

1. Pick a choice. For general reserve, choose **% of the year's profit** or **An amount in ₹** and type the figure.
2. Press **Save the choice**. The card then shows what the choice posts:
    - for a firm or LLP, a table with a column per partner: **Interest on capital**, **Remuneration as the deed says**, **Profit shared in the ratio**, the total **To current accounts** and the TDS on interest and remuneration;
    - for a proprietor, the drawings closed into capital and the capital after;
    - for a company, the amount to general reserve;
    - under **What posting makes**, every ledger with its debit and credit, dated the year's last day.
3. Read any note under the table. The page says when remuneration or interest is above what income tax allows; the deed still decides what is paid.

Dividends are not posted at close. They are declared later and posted then.

A firm's or LLP's sharing reads the partners and the deed from **Settings › Company**. If the page says a partner has no capital ledger, the shares do not add up to 100%, or the deed has no partners, correct it there and come back.

## Step 4: post the closing entries

**Post the closing entries** becomes available when every other check is done or carried.

1. Press **Post the closing entries**.
2. The software posts, dated the year's last day, the voucher that moves the profit as chosen in step 3 (a choice that keeps the profit where it is posts none) and the closing voucher, which brings every income and expense ledger to zero and carries the year's result to the Profit and loss account.

The last check then reads how much went "to the Profit and loss account".

If anything in the year changes afterwards (a late entry, a different choice in step 3), the check shows "The year changed after its closing entries; post them again." Posting again turns the standing entries round and posts fresh ones in one step. Because that reverses entries, it needs the Administrator.

## Step 5: close and lock the year

**Close and lock the year** becomes available when all ten checks are done.

1. The person who holds **Close and lock months** opens the page and reads the card **Closing does**.
2. Press **Close and lock the year**.

The software locks every month of the year, every part, for everyone, and records who closed the year and when. The heading shows **Closed and locked**, and **Open the closing voucher** opens the entry.

## After the close

- **Nothing posts into the closed year.** A person who posts a document dated in it is refused, as for any locked month. A posting the software makes by itself, such as a gateway payment, is booked on the first open day with its true date in the narration.
- **The next year opens by itself** with every balance sheet ledger, party bill and stock layer carried. There is no opening entry to make.
- **Reports still read the closed year as it was.** The closing entries show on ledgers and never count in balances, so last year's profit and loss account still shows last year's income and expense.
- **The balance sheet** of a proprietor, a firm or an LLP shows the owners' funds as a capital account: opening balance, capital brought in, the year's profit or loss, drawings and the closing balance. A company shows its share capital as it is.

## What can go wrong

| The screen says                                                                        | What it means                                                     | What to do                                                   |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------ |
| "This year isn't over yet. Close it from its last day."                                | The year chosen is still running.                                 | Wait for its last day, or choose the year before.            |
| "This year ended before the books start."                                              | The year is older than the books.                                 | Nothing to close here.                                       |
| "Some checks are still open. Finish them first."                                       | A red check holds the step.                                       | Finish the check, then press again.                          |
| "That choice isn't offered for this kind of business."                                 | The kind of business changed after the choice was picked.         | Pick one of the choices shown.                               |
| "A partner has no capital ledger yet. Add it from Settings › Company, then try again." | The deed names a partner the books have no ledger for.            | Save the partner on **Settings › Company**.                  |
| "The partners' shares in a deed don't add up to 100%."                                 | The deed's profit shares are incomplete.                          | Correct the shares on **Settings › Company**.                |
| "Add a location first: the owners' accounts are kept at the head office."              | The books have no location to post the owners' entries at.        | Add a location in **Settings › Locations**.                  |
| "Nothing to close: no income or expense this year."                                    | The year has no income or expense entries.                        | Check that the right year is chosen.                         |
| "Only the super admin can post the closing entries again."                             | Closing entries stand, and posting again would reverse them.      | Ask the Administrator to press **Post the closing entries**. |
| "This year is already closed."                                                         | The year was closed and locked before.                            | Nothing. See Limitations.                                    |
| "That didn't go through. Try again."                                                   | Another person pressed at the same moment, or the request failed. | Reload the page and read the checks again.                   |
| "Set up the books first (Settings › Company)."                                         | The books do not exist.                                           | Ask the Administrator to set them up.                        |

## Limitations

- **A closed year stays closed.** The page has no step that reopens a year, and the closing entries of a closed year cannot be posted again. A mistake found after the close is corrected by an entry in the open year.
- **Four exceptions have no button on the page.** They are kept by the software and count in the checks, and are recorded through the API by the person who runs the system ([Year close](../accounts/year-close.md#api)):
    - confirming the year-end balance of a bank account that has no statement, such as an idle account or a fixed deposit;
    - accepting, with a reason, a full stock count taken further from the year's last day than the company's distance;
    - the note that a warehouse was not physically counted, which only the Administrator may record;
    - marking a month's payroll as paid outside the software.
- The page shows each check's count, and does not list the bank accounts, warehouses or months behind it.

## Planned

This section describes design intent. The behaviour is not available.

### Reopening a closed year

- The latest closed year reopens on the Administrator's request, with a second person approving: someone else who may lock months. Where no such person is active, the Administrator alone reopens it, with a reason.
- The reopened year's months follow the month rule: a reopened month locks itself again at the end of that day.
- The closing entries are marked out of date and are posted again before the year closes again.
- A year marked finalised (accounts approved, audited, or the income-tax return filed) never changes. A correction to it goes as a prior-period entry in the open year.
- A month whose GST return is filed never reopens.
- Years close in order.

## Behind this guide

- [Year close](../accounts/year-close.md): the checks in full, the year-end stock rules, where the profit goes for each kind of business, the auditor's reports and the routes.
- [Periods and locks](../accounts/periods-and-locks.md): month locks and who may reopen a month.
- [Financial statements](../accounts/financial-statements.md): the profit and loss account and the balance sheet after a close.
- [Fixed assets](../accounts/fixed-assets.md): depreciation through the year's last month.
- [Purchases and stock](../admin/purchases-and-stock.md#stock-counts-at-the-year-end): the year-end count.
- [GST returns](../accounts/gst-returns.md): the returns the year needs filed.
