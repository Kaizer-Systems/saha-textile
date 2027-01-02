---
title: Periods and locks
description: How a month of the books is closed for staff and locked part by part, the table that places every posting in a part, what a filed GST return shuts, where a late document posts, the checks before a lock, and who may reopen a month.
status: scaffolded
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: periods and locks month lock close month closed for staff locked reopen parts of the books sales purchases stock cash bank payroll journals receipts refunds voucher sources GST return filed gst_filed late document first open day book on GST input awaiting claim lock checks period_locked period_closed_for_staff reopen_super_admin_only reopen_gst_filed year_closed_reopen_year_first year_finalised reopenedOn close the year closed year finalised year
source_of_truth:
    - packages/contracts/src/ledger.ts
    - packages/core-domain/src/ledger/ledger-rules.ts
    - packages/core-domain/src/ledger/voucher-sources.ts
    - packages/core-domain/src/ledger/gst-filing-order.ts
    - packages/core-domain/src/gst/gst-schemes.ts
    - apps/api/src/ledger/ledger.controller.ts
    - apps/api/src/ledger/ledger.service.ts
    - apps/api/src/ledger/books-posting.ts
    - packages/core-domain/src/ledger/closed-up-to.ts
    - apps/api/src/ledger/closed-up-to.ts
    - apps/admin/src/app/features/accounts/periods.ts
    - apps/admin/src/app/features/accounts/periods.html
---

# Periods and locks

A period is a calendar month of the books. Each month is open, closed for staff or locked, separately for each part of the books, so the accountant can shut sales for a month while purchases are still being entered. A GST return marked as filed shuts its own side of its month for its GSTIN. Accountants and the CA work on Accounts › **Periods and locks**; every posting in the system passes the same check in `packages/core-domain/src/ledger/ledger-rules.ts`.

## Terms

| Term           | Meaning                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------ |
| Month          | A calendar month, written `YYYY-MM`. A voucher belongs to the month of its date.                 |
| Part           | One of eight divisions of the books that can be shut on their own.                               |
| State          | A month's state for one part: open, closed for staff, or locked.                                 |
| Lock row       | The stored state of one month and part (`periodLocks`). No row means open.                       |
| Filing         | A GST return recorded as filed for one GSTIN and period (`gstReturns`).                          |
| Late document  | A document dated in a month that is already shut for its part, or whose return is already filed. |
| First open day | The first day of the first later month, up to today's, that can take a late document's voucher.  |

## The parts of the books

| Part        | Name on the screens              | Holds                                                                 |
| ----------- | -------------------------------- | --------------------------------------------------------------------- |
| `sales`     | Sales                            | Tax invoices, credit notes and customer debit notes                   |
| `purchases` | Purchases                        | Purchase bills, expense bills, self-invoices and what is paid on them |
| `stock`     | Stock                            | Stock adjustments and transfers                                       |
| `cash`      | Cash                             | Cash moves, cash sheet settlements and petty cash                     |
| `bank`      | Bank                             | Bank lines, transfers, deposits, withdrawals and payouts              |
| `payroll`   | Payroll                          | Pay runs, their payment, bonus, advances and statutory payments       |
| `money`     | Receipts, refunds and gift cards | Money in and out that is no supply by itself                          |
| `journal`   | Journals                         | Hand journals and the journals the books make themselves              |

The grid shows seven columns: **Cash and bank** is one column over the two parts and shows the stricter of their states.

`money` is its own part because a receipt, a refund or a gift card carries no GST. A filed return never shuts it; only its own month lock does.

## The three states

| State            | Who may post                                                                                                                                 |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Open             | Anyone with the permission for what they are doing.                                                                                          |
| Closed for staff | Only people who hold `accounts.lock`, for hand journals and documents alike: a document's posting carries the signed-in person's permission. |
| Locked           | Nobody.                                                                                                                                      |

A month closed for staff is the working state at month end: day-to-day entry stops and the people who hold `accounts.lock` (**Close and lock months**) still post adjustments. The Accountant starting role does not hold that permission; it is given as an extra permission to the accountant or CA who posts after the month is closed. A voucher set to reverse on a later day (**Reverse on**) reverses into a month closed for staff by itself.

## Which part a posting belongs to

One table decides it: `VOUCHER_SOURCES` in `packages/core-domain/src/ledger/voucher-sources.ts`. It is a record over the closed list of voucher sources (`VOUCHER_SOURCE_TYPES` in `packages/contracts/src/ledger.ts`), so a new kind of posting does not compile until it is given a row. Nothing is decided from a source's name.

Each row says three things:

| Field              | Meaning                                                                                                                                                                                         |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `part`             | The part of the books a month lock reads for the source.                                                                                                                                        |
| `undo`             | `document`: the entry changes only through the document that posted it, and Edit and Reverse on Accounts › Vouchers are refused. `by_hand`: a plain book entry changed on its own voucher page. |
| `outsideGstFiling` | The posting restates nothing a GST return reported, so a filed return never refuses it.                                                                                                         |

| Part        | Sources                                                                                                                                                                                                                                                                                                                                                |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `sales`     | `taxInvoice`, `creditNote`, `creditNoteCancel`, `debitNote`                                                                                                                                                                                                                                                                                            |
| `money`     | `orderPayment`, `businessReceipt`, `refundVoucher`, `creditNoteRefund`, `paypalRefund`, `paymentDispute`, `chargebackRecovery`, `chargebackWriteOff`, `giftCard`, `giftCardLapse`                                                                                                                                                                      |
| `purchases` | `purchaseEntry`, `purchaseReturn`, `purchaseItcReversal`, `supplierPayment`, `expenseBill`, `expenseBillCreditNote`, `advanceSetOff`, `prepaidUse`, `advanceUse`, `feeInvoice`, `selfInvoice`, `paymentVoucher`, `creditNoteInputTax`, `creditNoteInputTaxCancel`, `debitNoteInputTax`                                                                 |
| `stock`     | `stockAdjustment`, `stockTransfer`                                                                                                                                                                                                                                                                                                                     |
| `payroll`   | `payroll`, `payrollPay`, `payrollAdvance`, `payrollOverpayment`, `payrollOverpaymentSettle`, `bonus`, `statutoryPayment`                                                                                                                                                                                                                               |
| `bank`      | `bankAccount`, `bankLine`, `bankTransfer`, `bankDeposit`, `bankWithdrawal`, `settlement`                                                                                                                                                                                                                                                               |
| `cash`      | `cashMove`, `cashSettlement`, `cashSuspenseRelease`, `pettyExpense`, `pettyRefill`, `expenseClaimPayment`                                                                                                                                                                                                                                              |
| `journal`   | `partyOpening`, `businessSetOff`, `courierClaim`, `expenseClaim`, `commission`, `commissionRestore`, `commissionTakeBack`, `commissionSalesmanChange`, `depreciation`, `fixedAsset`, `govCorrection`, `gstSetOff`, `gstChallan`, `compositionTax`, `isdDistribution`, `gstLapsedCredit`, `tdsChallan`, `yearClose`, `profitShare`, `import`, `convert` |

The sources marked `outsideGstFiling` are `gstSetOff`, `gstChallan`, `compositionTax`, `isdDistribution`, `gstLapsedCredit`, `yearClose`, `profitShare`, `import` and `convert`.

A voucher typed by hand, or one whose source is not in the table, goes by its kind and ledgers (`bookPartOf`): a journal or an opening entry is `journal`; a receipt, payment or contra is `bank` when it touches a bank ledger, `cash` when it touches a cash ledger, and `journal` otherwise.

## What every posting is checked against

`voucherProblems` runs for every voucher, typed or posted by a document. Three of its checks read the calendar:

| Problem                   | Raised when                                                                                                            |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `period_locked`           | The voucher's month is locked for its part.                                                                            |
| `period_closed_for_staff` | The month is closed for staff and the person does not hold `accounts.lock`.                                            |
| `gst_filed`               | One of the voucher's GST lines is stamped with a GSTIN whose return for the month is filed and covers the line's side. |

The API answers a refused posting with `voucher_problem:<problem>`. The voucher form shows the same checks before **Post**: "Period open", "Month closed for staff" or "Month locked".

One posting passes a lock by rule: a year-end stock count's differences, booked to the closing year's last day by someone who holds `accounts.lock` while the year is open (`yearEndAdjustment`). It carries no GST; the input tax it takes back posts as a voucher of its own in the first open GST month.

### An entry and the shutting of its month at the same moment

Every entry takes the turn of the month it is dated in (`booksMonthTurn`), in the transaction that saves it, and so do a change of a lock, a return marked filed (for each month it covers) and the close of a year. The locks and the filed returns are read in that same transaction. So of two at once one is whole first, and the other starts again on what it left:

- the entry first: it is in the month before the month shuts, and the return's or the year's checks count it;
- the shutting first: the entry finds the month shut. One typed by hand is refused with the reason, and a document's own entry goes to the first open day, as any [late document](#late-documents) does.

What stood before the books started, the opening balances and the opening stock, stands on the day before, in a month of no year of theirs. The close of their first year takes that month's turn as well (`LedgerService.savedUnlessPosted`). So an opening entered, brought in or undone at that moment is counted in what it checked, or is [refused](./year-close.md#which-years-can-be-worked-on). The reversal of an entry older than the books takes the turn of their first month beside its own.

An edit takes the turns of the month the voucher leaves and the month it goes to. The turns are rows of `cashTurns`, so they hold on any number of copies ([Turns](../maintenance/any-number-of-copies.md#turns)).

A month's pay run, an opening import and a year's closing entries are each saved in one transaction, so they are whole on one side of the shutting. Bank drafts confirmed together, the reversals due today and **Post them** save each entry in a transaction of its own: those saved before the month shuts stay in it, and each later one meets the shut month as above.

## What a filed GST return shuts

A return recorded as filed shuts the vouchers that carry its GST lines, whatever part they belong to.

**Which lines are GST lines.** A line on a ledger that plays one of the roles in `GST_LINE_ROLES`:

| Side        | Ledger roles                                                             |
| ----------- | ------------------------------------------------------------------------ |
| `sales`     | `sales`, `sales_returns`, `output_cgst`, `output_sgst`, `output_igst`    |
| `purchases` | `input_cgst`, `input_sgst`, `input_igst`, `input_gst_rcm`, `rcm_payable` |

Each line carries the GST registration its location falls under, stamped when the line is written by the rule the returns use (`registrationOfLocation`: the location's own registration, else the home registration in the same State). Release step `0055-line-registration-stamps` gives the same stamp to any stored line that lacks one.

**Which return shuts which side** (`GST_RETURN_LOCKS`):

| Return filed           | Shuts               |
| ---------------------- | ------------------- |
| GSTR-1, IFF            | sales               |
| GSTR-3B, CMP-08        | sales and purchases |
| GSTR-6                 | purchases           |
| PMT-06, GSTR-4, GSTR-9 | nothing             |

A filing stores the months it covers. A quarterly GSTR-1 or GSTR-3B and a CMP-08 cover their quarter's three months (`coveredMonths`).

The consequences:

- An expense bill, a journal or a payroll entry that carries a GST line is shut like a purchase, even though its part differs.
- A receipt, a refund or a supplier payment has no GST line. It still posts on its bank day in a filed month, unless the month is locked for its own part.
- The set-off, the tax challan, the year's closing entries and the opening import are `outsideGstFiling` and are never refused by a filing.

Returns are marked filed in period order. A GSTIN's GSTR-1, GSTR-3B, CMP-08 or GSTR-6 is refused with `gst_earlier_period_unfiled:<month>` while an earlier period of the same return is not marked, counted from the month the books start. IFF, PMT-06 and the yearly returns are not held to the order. A second filing of the same return and period is refused with `gst_already_filed`.

A period is marked filed only once it is over: the month, or the whole quarter for a quarterly return, which is filed under its quarter's last month. The filing day is after the period's last day and never after today; a PMT-06 is a payment, so its day may fall inside its month. `markFiledProblem` in `gst-filing-order.ts` holds these rules. The grid and each return's page read it too, so **Not filed** is a link only on a period the server would accept today.

GSTR-1, GSTR-3B and CMP-08 are marked filed only with their figures: the return approved here, or recorded as [filed outside the app](./gst-returns.md#a-return-filed-outside-the-app) (`gst_return_not_approved`). The next return starts from the credit they left.

The pop-up that marks a return filed, here and on the GST return pages, says each refusal in words. For a period out of order it names the earlier period by its month and says what to do: open that return from Accounts › GST returns, mark it filed with its ARN, then mark this one. A person who does not work at every location is told the step covers the whole company.

## Late documents

A supplier's bill often arrives after its month's return is filed. One rule, `lateDocumentPlan`, places the voucher of every document that posts:

1. **The month takes it.** While the document's month is open for its part and no filed return covers its GST lines, the voucher is dated the document's own day.
2. **Only the input tax is caught.** When the month is open and the filed return covers only the input tax lines, the voucher still posts on the document's own day. Its input tax goes to **GST input awaiting claim** in place of the input tax ledgers. A second voucher, dated the first day of the first month whose return is not filed and whose purchases can still be posted, moves the tax to the input ledgers there. The voucher places the credit in the books; a GSTR-3B claims it once a GSTR-2B shows the bill ([A bill booked late](./gst-returns.md#a-bill-booked-late)).
3. **The whole voucher moves.** When the month itself is shut for the part, or the filed return covers output tax, the value of sales or reverse-charge tax, the whole voucher posts on the first open day. Its narration ends with the true day, as in `· dated 2026-05-28, booked on the first open day`. The document keeps its own dates, and the voucher keeps the document's day as `ownDate`, which cash is judged by ([Cash](./cash.md#what-a-box-can-give)). When the return of that month is filed too, its input tax waits from there as in point 2.

The books and the credit are so two places, and each goes to its own first open month: a month whose return is filed never pushes the goods, or what is owed for them, into a later month with the tax. A purchase entry's form and page say both ([Purchases and stock](../admin/purchases-and-stock.md)).

When no month up to today's can take the voucher, the posting is refused by the ordinary checks.

**GST input awaiting claim** is a ledger under Loans and advances, made at first use (role `gst_input_awaiting_claim`). It plays no GST role, so the filed return does not read it. The second voucher has the document's key with `:claim` added, and its narration starts `Input tax claimed in the return for 2026-06`. Reversing the document's voucher reverses its claim voucher with it.

### Who accepts the first open day

| Posting                                                                                       | What happens when the voucher must move                                                                                                                   |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Made by the system (a gateway payment, a gift card sold or lapsed), or a staff claim approved | It moves by itself.                                                                                                                                       |
| Made by a person                                                                              | It is refused with the reason and the first open day in `issues[0].params.bookOn`. Sending the same request with `bookOn` set to that day posts it there. |
| Dated by rule (a year's closing entries on the year's last day)                               | It never moves.                                                                                                                                           |

The requests that take `bookOn`, and the screen that asks `Book it on <day>?` when the refusal carries a day:

| Request                                                                               | Asked on                                                                          | When the person says no                               |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `POST /admin/expense-bills/:id/post`                                                  | The bill's **Post**                                                               | The bill stays a draft                                |
| A purchase entry's post request                                                       | The entry's post pop-up                                                           | The entry stays a draft                               |
| `POST /admin/businesses/:id/receipts`                                                 | **Record a receipt** on a business's page                                         | Nothing is recorded; the pop-up stays open, filled in |
| `POST /admin/orders` with a typed payment                                             | **Place order** at Create order's checkout                                        | Nothing is saved; the checkout stays as typed         |
| `POST /admin/orders/:id/payments`                                                     | **Record payment** on the order page                                              | Nothing is recorded; the pop-up stays open, filled in |
| `POST /admin/orders/:id/payments/:paymentId/received`                                 | **Mark received** on the order page                                               | The payment stays pending                             |
| Paying a purchase entry, an expense bill, a self-invoice or a supplier's opening bill | The pay pop-up, the bill's and the self-invoice's page                            | Nothing is paid                                       |
| `POST /admin/accounts/banks/transfer`                                                 | **Transfer** between bank accounts                                                | Nothing is moved; the pop-up stays open, filled in    |
| `POST /admin/accounts/gst/returns/:id/set-off`                                        | **Post the set-off** or the payment of a GST return                               | Nothing is posted; the pop-up stays open, filled in   |
| `POST /admin/accounts/tds/challans`                                                   | **Record the challan** on TDS payable                                             | Nothing is recorded; the pop-up stays open, filled in |
| `POST /admin/cash/sheets/:id/settle`                                                  | **Resolve** on a cash sheet                                                       | The difference stays to be settled                    |
| `POST /admin/payroll/runs/:month/step`                                                | **Post** and **Mark paid** on a payroll run                                       | The run stays as it was                               |
| `POST /admin/payroll/advances/:employeeId`                                            | **Give an advance** on Payroll › Advances and loans                               | Nothing is given                                      |
| `POST /admin/payroll/overpayments/settle/:employeeId`                                 | **Receive back or write off** on the same page                                    | Nothing is recorded                                   |
| `POST /admin/payroll/statutory/:kind/:period/paid`                                    | **Record payment** on Payroll › Statutory returns                                 | Nothing is recorded                                   |
| `POST /admin/accounts/assets/:id/dispose`, `…/dispose/credit-note` and `…/correct`    | **Dispose of**, **Post the credit note** and **Move the cost** on an asset's page | Nothing is posted                                     |
| `POST /admin/transfers/:id/claim/paid`                                                | **Carrier paid** on a transfer's claim                                            | Nothing is recorded                                   |
| `POST /admin/accounts/credit-notes/:id/courier-claim`                                 | No screen asks it; the API takes the day                                          | The claim stays open                                  |
| `POST …/bounced` of a business's receipt or an order's payment                        | **Cheque bounced**                                                                | Nothing is recorded                                   |

A GST return posts up to three entries at once. The day accepted is the first one's; any other of them whose month is shut moves to the first open day with it, and one whose own month is open keeps its day.

The question names the day and says why the month can't take the entry: it is locked, closed for staff, or its GST return is filed. A receipt keeps the day the money was received; only its entry in the books takes the chosen day. A cheque's return is therefore measured from the day the cheque came, and its entries are never dated before the receipt's own entry. When a cheque bounces whose receipt the books never took, the TDS its customer deducted is booked on the receipt's own day, and by itself on the first open day when that month is shut ([Taking a receipt back](../admin/businesses-and-zones.md#taking-a-receipt-back)). The screens share one helper, `sendOrBookOn` in `apps/admin/src/app/features/accounts/book-on.ts`: it sends, asks when the refusal offers a day, and sends the same request again with it.

### Worked example

A courier's bill dated 28 May arrives on 24 June. May's GSTR-3B was marked filed on 20 June; May's purchases part is still open.

1. Posting the bill finds its month open and its input tax lines covered by the filed return. The rest of the bill carries no GST line.
2. The voucher posts on 28 May: the expense Dr, GST input awaiting claim Dr, the supplier Cr.
3. A second voucher posts on 1 June: Input IGST Dr, GST input awaiting claim Cr. June's GSTR-3B claims the credit when June's GSTR-2B shows the bill; until a GSTR-2B does, each return lists it as credit it does not claim.

Had May's purchases part been locked, the bill's post would have been refused with `voucher_problem:period_locked` and `bookOn` of 1 June.

## The Periods and locks screen

Accounts › **Periods and locks** (`/accounts/periods`) opens for anyone with `accounts.index`. It shows one financial year at a time, **This financial year** or **Last financial year**, by the company's own year start (Settings › Company).

| Column                                                                          | Shows                                                                                                                     |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Month                                                                           | The month. With `accounts.lock` it is a link that opens **Lock a month** on it.                                           |
| Sales, Purchases, Stock, Cash and bank, Payroll, Receipts and refunds, Journals | Open, Closed for staff (amber) or Locked (red).                                                                           |
| GSTR-3B                                                                         | Filed, Not filed, "1 of 2 filed" with several GSTINs, or No GSTIN. With `accounts.lock`, a month still to file is a link. |

Above the grid are **Close the year**, which opens [Year close](./year-close.md), and **Lock a month** (with `accounts.lock`). Below it, people with `accounts.lock` see the **Saved before the books took them** card ([General ledger](./general-ledger.md#documents-saved-before-the-books-took-them)).

The grid shows each state as it stands today: a month reopened on an earlier day reads Locked again.

## Locking a month

You need `accounts.lock` (**Close and lock months**) and every location.

1. Open Accounts › **Periods and locks** and press **Lock a month**, or click the month.
2. Choose the **Month**, from the books' first to the last that is over.
3. Under **Parts**, keep **Everything** or pick **Choose parts** and tick the parts.
4. Under **Lock for**, choose **Staff only (people who hold “Close and lock months” may still adjust)** or **Everyone**.
5. Type the **Reason** (5 to 300 characters).
6. Read the notices under **Lock for** and the checks listed under the form.
7. Press **Lock**.

Months are locked oldest first. When a month before the chosen one, from the books' first, still has a picked part open, the pop-up names the oldest of them and how many there are. It is a warning: the lock can go ahead.

### Books closed up to

**Books closed up to** on Settings › Purchases and stock is the same locks, set from there by the Administrator role. `ClosedUpTo` (`apps/api/src/ledger/closed-up-to.ts`) keeps no day of its own: the day shown is the last one up to which `purchases` and `stock` are both `locked`, with no month open between, counted from the books' first month.

- **A later day** locks both parts of every month up to it that isn't locked. A lock that stands keeps its reason; the others say "Books closed up to, in Settings › Purchases and stock".
- **An earlier day, or none,** opens the months after it, by the rules of [Reopening a month](#reopening-a-month): a month whose return is filed or whose year is closed refuses the whole change, and an opened month locks itself again at the end of the day.
- **The two pages agree.** A month locked or opened here moves the day there. A change made on a day that a lock has moved meanwhile is refused `period_lock_changed`.
- **What it shuts** is what the two parts hold: purchase and expense bills, self-invoices, what is paid on them, stock adjustments and transfers. A document of a locked month is offered the first open day ([Late documents](#late-documents)).

Release step `0150-closed-day-to-month-locks` turns a day saved before into these locks ([Release steps](../deployment/release-steps.md)).

### A month that stays locked

`GET /admin/accounts/periods` lists under `held` each month that a filed return or a closed year holds shut, with the parts, the returns and their filing days, and the year. While something holds the picked parts, **Staff only** and **Reopen (super admin)** can't be chosen, **Everyone** is, and a yellow notice says why:

| What holds the month                           | The notice says                                                                                                                        |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| A filed return, and its year is closed         | Which returns were filed and on which days, that the year is closed, and that a correction goes into an open month and the next return |
| A filed return, in a year still open           | The same with the parts that stay locked. The other parts can be reopened by themselves: pick them under **Choose parts**              |
| A closed year, for parts no filed return shuts | To reopen the year first on [Year close](./year-close.md#after-the-close-reopening-and-the-finalised-mark)                             |
| A finalised year                               | That nothing in it can change, and that a correction is a prior-period entry of the open year                                          |

In the list of months, a month with a filed return that shuts a part of the books reads **GST-filed**.

### The checks before a lock

The pop-up lists what still needs doing in the month (`GET /admin/accounts/periods/checks?month=`). A check is `ok`, needs `attention` with a count, or is `not_in_use` when its part of the software holds nothing to check. A lock may go ahead whatever they say.

| Check             | Needs attention when                                                                                                       |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `cash_sheets`     | A cash sheet of the month is still open or waiting for a manager                                                           |
| `transfers`       | A transfer that left in the month is still on its way                                                                      |
| `depreciation`    | An asset in use has no depreciation posted for the month (one run yearly counts only in the last month of the books' year) |
| `payroll`         | The month has no posted or paid payroll run, counted from the first month payroll was run                                  |
| `drafts`          | A draft voucher is dated in the month                                                                                      |
| `reversals`       | A voucher set to reverse in the month has not reversed                                                                     |
| `stock_counts`    | A stock count is still being counted or reviewed                                                                           |
| `stock_approvals` | A stock change is waiting for approval                                                                                     |

## Reopening a month

Reopening is done in the same pop-up, with **Lock for** set to **Reopen (super admin)** or to **Staff only**.

| Change                                                   | Who may make it                         |
| -------------------------------------------------------- | --------------------------------------- |
| Open → closed for staff, open → locked, closed → locked  | Anyone with `accounts.lock`             |
| Closed for staff → open                                  | The Administrator role only             |
| Locked → closed for staff, locked → open                 | The Administrator role only             |
| Any change out of locked for a side a filed return shuts | Nobody, the Administrator role included |
| Any loosening of a month in a closed financial year      | Nobody, until the year is reopened      |
| Any loosening of a month in a finalised financial year   | Nobody, ever                            |

The rules are `lockChangeRefusal` in the core:

- A refused change answers `403 reopen_super_admin_only` or `403 reopen_gst_filed`, with the month and part.
- **A month of a closed year.** The month's financial year is worked out from the company's own "Financial year starts in". While that year is closed, no month of it leaves `locked` (`403 year_closed_reopen_year_first`, with the year): the year is reopened first on [Year close](./year-close.md#after-the-close-reopening-and-the-finalised-mark). Once it is reopened, its months follow the rules above. A month of a finalised year never loosens (`403 year_finalised`).
- **The grid says who reopened.** A cell taken out of `locked` today shows who reopened it and the day it holds through; from the next day it reads as locked again.
- **A reopened month locks itself again.** When a row leaves `locked`, the day is kept on it as `reopenedOn`. The new state holds through that day; from the next day `periodStateOf` reads the row as locked whatever state it was given. A correction is therefore made on the day the month is reopened.
- **Two people at once.** Each row is written only while it still stands as it was read, all rows of a save or none. A save that meets a newer change is refused with `409 period_lock_changed`.
- **The pop-up says why.** Each refusal above, and `403 location_out_of_scope` for a person who does not work at every location, has its own sentence on the Lock a month pop-up, with the month, the part and the year it names.
- Every change is written to the edit log as `accounts.period.lock`, with each month and part's state before and after and the reason, in the `books` tier.

## Marking GSTR-3B filed

1. In the **GSTR-3B** column, click **Not filed** on the month. It is a link once the month's GSTR-3B is approved, or its filed figures are recorded, in Accounts › GST returns.
2. Choose the GSTIN when the company has several, and type the ARN and **Filed on**.
3. Attach the portal's **Acknowledgement** from the file manager, if you have it.
4. Read **What this changes**: the month's sales and purchases under that GSTIN lock.
5. Press **Mark filed and lock**.

The filing is saved with who marked it and the ARN (`accounts.gst.filed` in the edit log). GSTR-1 and the other returns are marked filed on their own pages ([GST returns](./gst-returns.md#locks)).

An ARN is checked where it is typed. A filing that was kept with one in another shape than the portal's is read as it stands and shuts its months all the same; Accounts › GST returns names it above the calendar, to be taken back and marked again.

## Taking back a filing marked by mistake

1. As an Administrator, click **Take back the filing** under **Filed** in the **GSTR-3B** column, or on the return's own page.
2. Type the reason and confirm.

The months the filing had shut are again what their own locks say. The latest filing goes first: a filing is held (`gst_filing_later_first`, naming the other) while a later period of the same return is filed, or a return worked out from it (a GSTR-3B on its GSTR-1, the year's GSTR-9 on both). The edit log keeps the ARN, the day, who had marked it and the reason (`accounts.gst.filing_taken_back`). Nothing changes on the GST portal, so this is only for a return that was not filed, or was marked under the wrong period or ARN. The return itself stays approved, with its set-off as posted.

## API

All routes are under `/admin/accounts`.

| Method | Path                     | Permission       | Does                                                                            |
| ------ | ------------------------ | ---------------- | ------------------------------------------------------------------------------- |
| GET    | `/periods`               | `accounts.index` | The 24 months of this financial year and the last, every lock row, every filing |
| POST   | `/periods`               | `accounts.lock`  | Set a state for months and parts: `{ months, parts, state, reason }`            |
| GET    | `/periods/checks?month=` | `accounts.lock`  | The eight checks for a month                                                    |
| POST   | `/gst-filings`           | `accounts.lock`  | Record a return as filed                                                        |
| POST   | `/gst-filings/take-back` | `accounts.lock`  | Take back a filing marked by mistake (the Administrator role)                   |

The grid holds no figure and opens with its permission alone. The other three cover the whole company and need every location (`403 location_out_of_scope`; [the place guard](../backend/security-and-identity.md)). One `POST /periods` takes up to 24 months.

### Refusals

| Code                                      | Status | Meaning                                                            |
| ----------------------------------------- | ------ | ------------------------------------------------------------------ |
| `voucher_problem:period_locked`           | 400    | The month is locked for the voucher's part                         |
| `voucher_problem:period_closed_for_staff` | 400    | The month is closed for staff and the person lacks `accounts.lock` |
| `voucher_problem:gst_filed`               | 400    | A filed return covers one of the voucher's GST lines               |
| `reopen_super_admin_only`                 | 403    | Only the Administrator role reopens                                |
| `reopen_gst_filed`                        | 403    | The month's return is filed for that side                          |
| `year_closed_reopen_year_first`           | 403    | The month's financial year is closed; reopen the year first        |
| `year_finalised`                          | 403    | The month's financial year is finalised; nothing in it changes     |
| `period_lock_changed`                     | 409    | Someone else changed one of the rows meanwhile                     |
| `gst_registration_unknown`                | 400    | The GSTIN does not exist                                           |
| `gst_earlier_period_unfiled:<month>`      | 400    | An earlier period of the same return is not marked filed           |
| `gst_already_filed`                       | 409    | The return is already marked filed for the period                  |
| `gst_return_not_approved`                 | 400    | The GSTR-1, GSTR-3B or CMP-08 has no approved return here          |
| `gst_period_before_registration:<month>`  | 400    | The GSTIN is registered from that month, after the period          |
| `gst_period_not_over:<month>`             | 400    | The month, or the quarter that ends with it, still runs            |
| `gst_filing_quarter_month:<month>`        | 400    | A quarterly return is filed under its quarter's last month         |
| `gst_filed_before_period_end`             | 400    | The filing day is not after the period's last day                  |
| `gst_filed_in_future`                     | 400    | The filing day is after today                                      |
| `gst_return_not_for_this_gstin`           | 400    | The GSTIN's kind or scheme does not file that return               |
| `gst_filing_administrator_only`           | 403    | Someone without the Administrator role takes a filing back         |
| `gst_filing_later_first`                  | 409    | Another filing stands on this one; `params` name it                |
| `gst_filing_not_found`                    | 404    | The filing was already taken back                                  |

## Collections

| Collection    | Holds                                                                                    |
| ------------- | ---------------------------------------------------------------------------------------- |
| `periodLocks` | One row per month and part: `state`, `reason`, `by`, `at`, `reopenedOn`                  |
| `gstReturns`  | One filing per GSTIN, return and period: ARN, day filed, acknowledgement, months covered |

## Extending

**A posting of a different kind.** Add its name to `VOUCHER_SOURCE_TYPES` in the contracts. The build then fails in `voucher-sources.ts` until the source has a row: choose its part, how it is undone, and whether it sits outside GST filing. Post it through `LedgerService.post` with that source, so it meets the same checks and the late-document rule.

**A posting that people may be late with.** Pass the signed-in person's permission as `mayPostWhenClosed`, and pass a `bookOn` the person accepted as `late: { bookOn }`. Pass `late: 'automatic'` only for a posting nobody is present for, or one of an older day that follows from what the person is entering (the TDS of a bounced receipt).

**A check before a lock.** Add its key to `PeriodCheckKey`, work it out in `LedgerService.periodChecks`, and add its three lines of words (`accounts_check_<key>`, `…_attention`, `…_ok`) to both languages.

## A closed financial year

Closing a year locks every month and part of it. After that:

- The latest closed year reopens on the Administrator's request with a second person approving: someone else who may lock months. With no such person active, the Administrator reopens alone, with a reason.
- A reopened year's months stay locked and follow the month rule above: the Administrator opens the month that needs a change, and it locks itself again at the end of that day.
- The year's closing entries are out of date from the reopening and are posted again before the year closes again.
- A year marked finalised (its accounts approved, audited, or its income-tax return filed) never changes. Corrections to it go as prior-period entries in the open year.
- A month whose GST return is filed never reopens for the sides the return shuts, in any year.
- Years close in order.

The requests, the approval, the finalised mark and the year's history are in [Year close](./year-close.md#after-the-close-reopening-and-the-finalised-mark).

## Limitations

- A hand journal takes no `bookOn`: it is dated by the day the person types.
- The **Lock a month** pop-up sets one month at a time.
- The grid's **GSTR-3B** column marks GSTR-3B only.
