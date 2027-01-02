---
title: Cash
description: Cash boxes and their notes and coins, the day's cash sheet opened by counting the float and closed by a blind count, the ten ways a manager settles a difference, cash entered after its day's sheet was closed, cash from one buyer and to one person against the income-tax limits, petty expenses, refills of a fixed float, and staff expense claims.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: cash box till petty cash float denominations notes coins day sheet blind count count again difference short over settle suspense write off theft counterfeit recover staff late cash entry closed sheet explained by left to settle petty expense refill expense claim reimbursement 40A(3) cash limit paid anyway not deductible exception rule 6DD rule 26 RS-CASH-EXCEPTIONS
source_of_truth:
    - packages/contracts/src/cash.ts
    - packages/core-domain/src/cash/cash-rules.ts
    - packages/core-domain/src/cash/late-cash.ts
    - packages/core-domain/src/cash/cash-limits.ts
    - packages/core-domain/src/cash/cash-paid-limit.ts
    - packages/core-domain/src/templates/cash-exceptions.ts
    - packages/core-domain/src/ports/cash.repository.ts
    - packages/adapters-db-mongo/src/repositories/cash.repository.ts
    - apps/api/src/cash
    - apps/admin/src/app/features/cash
    - apps/admin/src/app/features/setting/cash-boxes
---

# Cash

Every location keeps its cash in boxes: a till counted every day, or a petty cash box kept at a fixed float and refilled. Each box has its own ledger under Cash in hand, so the books always hold what should be in it. A count is what is physically there; the gap between the two is a difference, carried until a manager settles it.

## Settings › Cash boxes

| Field         | Detail                                                                                |
| ------------- | ------------------------------------------------------------------------------------- |
| Box           | Its name and location; a new box gets its own ledger, "Counter till · Gariahat store" |
| Kind          | Day sheet (opened and closed every day) or Fixed float, refilled                      |
| Opening float | The amount counted in each morning, or refilled back to                               |
| Counted by    | Cashier or location manager                                                           |
| Reviewed by   | Location manager (`cash.manage`) or the Administrator role                            |

**Notes and coins to count**: what is in circulation is on; the ₹2000 note and the rare ₹5, ₹2 and ₹1 notes are off and can be switched on. **Rules**: the amount above which a petty expense needs a bill, how many days an unexplained excess stays in suspense, and the difference a close accepts by itself (0: every difference goes to a manager).

**Save** keeps the boxes, the notes and coins and the rules together. When one row is refused (a location that is gone, a box moved while its sheet is open), nothing is saved and no ledger is renamed. A new box's ledger is made in the same step, so a refused save leaves none behind; a ledger of that name that stands there with nothing on it is taken instead of a second one.

The page is saved from the copy it was filled from. When somebody else has saved it since, **Save** answers "Someone else saved this first. Reload to see their changes." and writes nothing, so a float or a rule they changed isn't put back; what was typed stays on the page. While nothing was typed, the page shows their changes by itself.

A box's ledger always carries the names of today. Renaming a box here renames its ledger in the same save, and so does renaming the location under Settings › Locations, for every box there, each with its line in the edit log. A name typed ahead there reaches the ledgers on the day it begins. When a location is renamed while this page is saved, the one that finishes second works from what the first saved (a turn in `cashTurns`). Papers already printed keep the name of their day.

## The day's sheet

1. **Open**: the cashier counts the float by note and coin. It is compared, silently, with what the books expect. An earlier day's sheet still open must be closed first ("closed late", for a manager to check). A difference nobody has settled waits for the manager, or the cashier opens anyway and it is carried on every sheet until settled. The sheet keeps the location the box had when it was opened. When a sheet is opened and its box moved at the same moment, either the move comes first and the sheet opens at the new location, or the sheet does and the move is refused.
2. **Lines arrive by themselves**: every voucher that touches the box's ledger writes its line on the open sheet in the same transaction, whether a counter sale, a cash refund or a petty expense. Cash from the bank is typed on the sheet and posts a contra at once. A bank deposit or a move to another box is a request that waits for a second person (see below). A line written while no sheet is open joins the next one. An entry made at the very moment the sheet is opened, counted or closed comes before that step or after it, never half: its line is on the sheet that counted it. Cash of an earlier day, whose sheet is closed, goes on that day's sheet instead ([below](#cash-entered-after-its-days-sheet-was-closed)).
3. **Blind while open**: a cashier sees what happened, its reference and who did it, never an amount, a total or the expected balance. Managers see amounts and the expected after each line.
4. **Close**: the cashier counts the till. A count that matches closes the sheet. The first that doesn't asks for a count again, without an amount or a direction. After that the cashier may count again or, with a tick, submit with a difference and close; a manager settles it. A difference within the auto-accept limit is written off to Cash short and over by itself. When the month that write-off falls in is closed for staff, a person who may close and lock months closes the sheet; anyone else is refused in words.

A cashier closes only a sheet they opened; a manager may close anyone's. Locking a month lists the month's sheets still open or waiting for a manager.

## Settling a difference

| What happened               | For           | Posts                                                                                                                                                                | Dated           |
| --------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| Counting mistake            | Short or over | Nothing: the manager's recount must match the books, and both counts are kept                                                                                        | —               |
| Missed payment out          | Short         | The chosen ledger Dr · Box Cr, on the original sheet, marked "added on review"                                                                                       | The sheet's day |
| Missed money in             | Over          | Box Dr · The chosen ledger Cr                                                                                                                                        | The sheet's day |
| Cash turned up later        | Short         | Nothing                                                                                                                                                              | —               |
| Banked but not recorded     | Short         | Bank Dr · Box Cr, with the slip; the deposit day is from the sheet's day to today                                                                                    | The deposit day |
| Recover from a staff member | Short         | Staff advances Dr · Box Cr; repaid in cash or through payroll with written consent                                                                                   | Settlement day  |
| Write off                   | Short         | Cash short and over Dr · Box Cr                                                                                                                                      | Settlement day  |
| Theft or robbery            | Short         | Loss by theft (or Insurance claims receivable) Dr · Box Cr, with the police report number                                                                            | Settlement day  |
| Counterfeit note            | Short         | Counterfeit note loss Dr · Box Cr                                                                                                                                    | Settlement day  |
| Excess nobody can explain   | Over          | Box Dr · Cash over (suspense) Cr; once its days are up, Suspense Dr · Other income Cr (the hourly timed job `cash-suspense`, one API copy at a time under its lease) | Settlement day  |

A box reviewed by the Administrator role is settled only by the Administrator role.

The timed job `cash-suspense` takes each sheet by itself. One that can't be released, for example because the month is shut for the books or a ledger is missing, is named on the job's run and tried again every hour, while the others go.

When the day in the last column is in a month shut for the books, the first open day is [offered for the entry](./periods-and-locks.md#who-accepts-the-first-open-day). The sheet and the deposit keep their own days.

**Recover from a staff member** keeps the shortage with that person's advances, in the settlement's own transaction and on its one entry (`StaffOwed`, `apps/api/src/cash/staff-owed.ts`). The login chosen must be linked to an employee (`staff_has_no_employee`).

- **Through payroll**, with their written consent: the next payrolls recover it at the monthly amount already agreed for their advances, or all of it when there is none. Someone who has left is refused (`staff_has_left`).
- **In cash**: no payroll takes it. It is received back, or written off with a reason, under Payroll › Advances and loans ([Employees and pay](../payroll/employees-and-pay.md#advances-and-loans)).

The settlement's entry is not reversed or edited by itself on Accounts › Vouchers (`voucher_is_staff_advance`, naming the person and the amount): the books would drop a debt that the person's record keeps and the next payroll takes. An advance made this way has no undo of its own. One taken by mistake is taken off both sides: a debt to be repaid in cash by **Receive back or write off**; one that payroll recovers by lowering **Advance still owed** on the employee's record and posting a journal that takes the same amount off Staff advance.

## Cash entered after its day's sheet was closed

A sheet knows only how much was short or over when it was counted, never why. A receipt or a payment of that day entered later explains a part of it. It goes on the sheet that counted its day, not on the one open now, so the next count is not wrong by it (`LateCashEntries`, `apps/api/src/cash/late-cash-entries.ts`; the sums in core `late-cash.ts`). The counted cash never changes.

- **The sheet** then shows **Left to settle** and **Explained by**: each entry's number, amount, the day it was entered and by whom. In the day's list the entry has a small line, "entered 25 Nov 2026, after the sheet was closed". Only what is left is settled, by the same ways.
- **A difference settled already** is turned back by as much as the entry explains, when the settlement only took it in: a write-off, a theft, a counterfeit note, an excess in suspense, a difference accepted by itself. That journal posts first and on the settlement's day (or the first open day after it), so the box holds what the payment then takes. A settlement that names what happened (a missed payment, cash banked, recovered from a staff member) stands.
- **An entry that doesn't fit** makes the difference larger or turns it to the other side. Two forgotten entries of one day can each look like that. Staff are refused (`cash_sheet_shut_ask`): the message names up to three people who may manage cash, and never says how much is short or over, or which of the two. A person with `cash.manage` is shown both amounts and asked for a reason (`cash_sheet_shut`). The admin sends the same request again with the reason in the header `x-cash-sheet-reason`, and it is kept with the entry and shown on the sheet. What is then left stays open until someone settles it.
- **Undoing or editing** such an entry is allowed. Undone, its row goes and the difference is back; edited, only the change counts, and the same amount keeps its reason. An entry that was counted with its day's sheet stays held by it (`cash_sheet_closed`, `undo_cash_sheet_closed`).
- **No question is asked** of what no person entered at that moment, a job or a courier's message: its cash did move, and the difference is on the sheet. Opening balances and imported books are taken as they were kept.
- **A day without a sheet** has nothing to explain: its cash goes on the sheet open now, or the next one. So does cash of today entered after today's sheet was closed.

**Example.** The box should have held ₹14,000 and held ₹12,000: ₹2,000 short. A cash payment of ₹5,000 and a cash sale of ₹3,000 had both been forgotten. The payment turns ₹2,000 short into ₹3,000 over, so a manager enters it with a reason. The sale then brings the difference to nothing.

Everything is written in the entry's own transaction, after the box's turn is taken, so of two late entries at once the second is judged on what the first left. Each change of a sheet is in the edit log (`cash.sheet.late_entry`).

## Deposits and moves

Deposits and moves are only offered once the location has a bank account linked to it, and a deposit goes only to a bank still linked to the box's location. On the sheet, **What** is Deposit to the bank, Cash from the bank or Move to another box (to any active box, at this location or another).

- **Cash from the bank** posts at once.
- **A deposit or a move** is saved as a request that waits for a second person. The approver holds `cash.manage`, is never the person who made it and never ranks below them. Rank runs from staff, to a manager (`cash.manage`), to an accountant (`accounts.edit`), to a super admin. The request is on the worklist (✓ or ✕; a reason is needed with ✕) and under "Asked by me" for the maker, and the sheet lists it under **Waiting for a second person**. Every step is in the edit log (`cash.move.request`, `cash.move.approve`, `cash.move.reject`, `cash.move.receive`).
- **A deposit** posts when approved: Bank Dr · Box Cr, a contra.
- **A move** is approved first and then waits for the receiving location. Its sheet lists it under **Cash on its way here**; the receiving location counts what arrived and confirms (`POST /admin/cash/moves/:id/receive`, `cash.count`). The move posts then: the receiving box Dr what arrived, Cash short and over Dr for any shortfall, the sending box Cr what was sent. More than was sent is refused (`cash_move_more_than_sent`).

### Cash limit

A location can have a cash limit (Settings › Locations › **Cash limit**; none means no limit). When the cash in its boxes is above it, **Deposit to bank** appears on the worklist, read from the books each time. Who sees it follows the location's setting: its own accountants first (and the whole business's), or only the whole business's.

## What a box can give

Cash cannot be less than nothing, in a box or on any other ledger under Cash in hand, so cash leaves only while the books hold that much.

- **Before a payment or a request**: a petty expense, a claim paid back from a box, a deposit and a move are compared with what the box should hold, less what is already asked for from it. A request counts the deposits and moves still waiting; a payment and an approval count the moves approved and on their way. Above that, a manager is told what the box should hold and how much of it is asked for (`cash_box_short_by`). A cashier, who counts blind, is told only that it is too much (`cash_box_short`).
- **At every voucher**: whatever takes cash out (a bill, a refund at the counter, a salary, a voucher typed by hand, cash that came in being taken back) is refused when it would leave the ledger below nothing at the end of its own day or of any later day. The refusal (`cash_box_below_zero`) names the box or ledger, the first day it falls short and by how much. While a box's sheet is open the amount is left out, because the box is still to be counted blind.
- **A day typed late**: an entry the books take on a later open day, because its own month was shut, keeps the document's day as `ownDate`. It is judged by both days, so a late payment cannot hide the day the cash was short.
- **An edited voucher** is judged with the reversal of the version it replaces, by what the edit itself changes. A day already below nothing that an entry makes no worse does not refuse it, so an accountant can put such a day right. Opening balances and imported books are taken as they were kept.
- **Two payments at once**: each takes the ledger's turn in `cashTurns` inside its own transaction before it reads the balance, so the second is judged on what the first left, whichever person or API copy sent it.

A bank account may stand below zero in the books while a transfer is on its way, so it is never refused: a `bank_below_zero` row on the [worklist](../admin/worklist.md) says since when and by how much. An overdraft, a cash credit and a company card are measured against their own limit; one with no limit kept is not judged.

A box that is short in the books and not in the drawer has cash that came in and was never recorded: a sale, cash from the bank, or cash from another box. Record that first, or count the box and settle the difference. The worklist row of a deposit or a move names what the box should hold beside the amount, for the person approving it.

## Cash from one buyer

Cash of the income-tax limit or more from one person is not taken. The limit is `cash_receipt_one_person` in the limits rule set, read by the day the cash was received, whatever day it is recorded. Two tests are worked out, each by itself, as the law puts them:

| Test  | What is added up                                                                                      |
| ----- | ----------------------------------------------------------------------------------------------------- |
| Day   | The buyer's cash of that day at every location, for any order or none                                 |
| Order | The cash for one order on any day, each order's share of a receipt on a business's account among them |

A receipt that would reach the limit on either test is refused (`cash_receipt_over_limit`) before anything of it is written, and the screen says what was paid in cash already, on which test, and to take the rest by UPI, card or bank. The check (`CashReceiptLimit`) is made wherever cash is taken:

- a counter sale; at an exchange only the cash handed over counts, not the credit note's money that goes round the till;
- cash on delivery our own staff collected, in **Record payment** on an order, in a payment marked received, and in a payment typed on a new order;
- a receipt in cash on a business's account, judged on the day and on each order it settles. TDS the business deducted settles its orders and is not cash;
- cash a buyer pays back after a lost card dispute, for the disputed order.

Money from someone who is no buyer is judged on the one receipt: a fixed asset sold, a courier paying for a lost parcel, and someone who left paying back salary. A carrier that pays for pieces a [transfer](./transfers.md#the-claim-on-the-carrier) lost is judged on all the cash it has paid on that claim. The books refuse it as it posts, and the whole step is undone. Cash moved between the business's own boxes and banks, a refund that came back, and a payment taken back are not receipts from anyone. A voucher typed by hand names no person, so the limit is not checked on it.

The buyer is known by the PAN (alone or inside a GSTIN), the customer account, the business account and the mobile, whichever are given; one in common is enough. A walk-in buyer who gives none is judged on the bill alone. Money given back does not lower what was received; a payment or receipt taken back as entered wrongly was never received. Cash collected by a courier is not counted. Each check takes the buyer's turn for the day and each order's turn in `cashTurns`, so two receipts at once, from two people or two API copies, cannot both pass.

## Cash paid to one person

The income-tax law does not count a payment in cash above the day's limit to one person as an expense, unless one of its exceptions applies. The payment itself is allowed. So a payment above the limit is recorded only with an answer: one of the exceptions, or **Paid anyway, not deductible**.

- **The limit** is `cash_payment_one_person` in the limits rule set, read by the day the cash was paid.
- **The exceptions** are the rule set `RS-CASH-EXCEPTIONS` ([Tax rule sets](./tax-rule-sets.md#rs-cash-exceptions-cash-the-law-still-allows)), read by the same day. One with a limit of its own (a goods transporter) is offered only while the person's cash of the day is within it.
- **What is added up**: every payment in cash to that person that day, on a purchase entry, an expense bill, a self-invoice, an advance to a supplier or a petty expense, and to staff as net pay, a bonus, a staff advance or an expense claim paid back from a box. A payment that was reversed, cancelled or undone is left out.
- **Who the person is**: the PAN (typed, or inside the GSTIN) when both payments have one; else the supplier's or the employee's record, or the name, ignoring case and spaces. Two employees are two people even when they share a name.

The first press above the limit is answered `cash_payment_over_limit` with the person, the day, the limit and the day's total, and nothing is saved. The pop-up **More cash than the day's limit** shows them with the exceptions of that day (`GET /admin/cash/over-limit`) and sends the payment again with the choice in `cashOverLimit`. An exception that does not cover the payment is refused (`cash_exception_not_offered`). The payment then keeps the choice, the limit, what was paid before it that day, who chose and when, as they stood; its page shows it.

`CashPayments` does this first in the payment's transaction. It takes the person's turn for the day in `cashTurns`, by each of their PAN, supplier or employee record and name, so two payments to one person at once, from two people or two API copies, are added up one after the other.

**Paid from**: where the books have several cash ledgers, a payment in cash names the box or ledger it leaves; with none named it leaves the ledger that plays `cash`. A box must be at a location the person works at. The box's own rule applies as well: [cash the books do not hold](#what-a-box-can-give) is refused.

**Several people in one press**: a month's salaries or a bonus paid in cash can pass the limit for more than one person. The question then names them all with the largest of their totals, one choice answers for everyone above the limit (an exception has to cover that largest total), and each person's payment keeps its own answer with what they had been paid before it that day. Paid from a bank, nothing is asked.

Accounts › Reports › **Cash paid above the limit** lists every such person and day of a year for the CA ([Cash paid above the limit](./reports-and-report-builder.md#cash-paid-above-the-limit)). A refund to a buyer and a voucher typed by hand are outside it.

## Petty expenses and refills

A petty expense is paid from a box with its sheet open. It is numbered from the petty cash series (`PC/26-27/000001`), posted to its head (a ledger under the Petty expenses group, editable on Accounts › Ledgers) against the box, and checked before it is paid:

- **Cash to one payee in a day**: above the limit, staff choose an exception or "paid anyway" ([Cash paid to one person](#cash-paid-to-one-person)). The payee of a petty expense is the name typed and the PAN inside the bill's GSTIN.
- **An open sheet** for the box.
- **A bill** above the amount set: a photo in the media library (`bill_not_found` for one that isn't there).
- **A GST bill with our GSTIN**: the supplier's GSTIN, bill number, date (up to today) and rate; the tax inside the amount is split CGST and SGST within the State or IGST across, and posted as input GST. The return claims it once GSTR-2B shows the bill, like any other supplier's ([GST returns](./gst-returns.md#what-books-input-tax)). The rate must be one RS-GST puts in force on the bill's date (`gst_rate_not_in_force` names the rates that work); the contract keeps only a technical bound.
- **Whether its tax is claimed**: the person says whether the bill shows our GSTIN. Without it nothing can be claimed (`petty_claim_needs_our_gstin_on_bill`), and the tax stays in the expense. A head whose credit is usually blocked (`RS-ITC-BLOCKED`, by the bill's date) starts as not claimed, names the clause, and is claimed only with a reason (`petty_claim_needs_reason`), which the expense keeps. When the bill shows our GSTIN, its supplier reports it, so GSTR-3B shows the tax that stayed in the expense in 4(A)(5) and takes it out in 4(B)(1) ([Tax that is never credit](./gst-returns.md#tax-that-is-never-credit)). A location with no GST registration can record the bill and claims nothing (`petty_gst_needs_our_gstin`). The list of petty expenses shows what was claimed; an expense paid before the question was asked stays as posted.
- **A service on which we pay the GST**: a GST bill at 0% on a head that holds a service the reverse-charge list puts on the buyer whoever supplies it (`RS-RCM`, by the bill's date) is refused (`petty_reverse_charge_needs_bill`). Petty cash books no reverse-charge tax: the bill is entered as an [expense bill](./expense-bills.md#a-bill-on-which-we-pay-the-gst) and paid in cash there.
- **The same payment again**: a payment that names no supplier's GST bill is refused when the same payee was already paid the same amount that day from any box (`petty_same_payment`, naming that payment), until the person says why it is another one (`sameAgainReason`, kept in the edit log). It is checked in the payee's own turn inside the payment's transaction.
- **A paper used once**: the GST bill (by the supplier's GSTIN, number and the GST year of its date, and under the party that holds that GSTIN) and the bill photo are held in the one register of supplier papers, so the same bill or photo cannot be paid again from petty cash, nor stand as a purchase entry, an expense bill or a staff claim (`bill_seen_before`, naming that document; [Purchases and stock](../admin/purchases-and-stock.md#one-register-of-supplier-papers)). A petty expense has no undo, so its keys stay.

A fixed float is refilled from a bank back to its float: the refill shows what was spent since the last one by head, posts Box Dr · Bank Cr, and marks those expenses refilled.

## Expense claims

An expense claim is a staff member's own-pocket spend with its bill, numbered `EC/26-27/000001`. A manager may claim for another ([a claim made late](#a-claim-made-late)). The bill's photo is held in the register of supplier papers from the claim to its rejection, so the same photo cannot be claimed twice or also be paid from petty cash. A manager approves and chooses how it is paid back. Nobody decides their own claim (`claim_own_approval`) or one they entered for somebody else (`claim_filed_approval`), unless they have the Administrator role:

| How                                    | Posts                                                        |
| -------------------------------------- | ------------------------------------------------------------ |
| On approval                            | The head Dr · Staff reimbursements payable Cr                |
| From a petty cash box (its sheet open) | Staff reimbursements payable Dr · Box Cr: the claim is paid  |
| By bank                                | Staff reimbursements payable Dr · Bank Cr: the claim is paid |
| With the next salary                   | Taken by the next payroll to be approved, beside the wages   |

### A claim made late

A person may claim a spend from today back to the oldest day of **Staff claims may be for a day up to** (Settings › Date rules, 90 days at the start); the window names that day, and the calendar takes none before it. An older spend is entered by a manager **for** the person: **New claim** then asks **Why it is claimed late**, and the claim isn't sent without it (`claim_late_reason_required`). The reason is kept with the claim (`lateReason`), shown on its page to whoever approves it, and written to its line in the edit log. A manager's own claim follows the person's limit: somebody else enters it for them. A reason sent for a day within the limit is not kept.

### Approved, rejected, paid back

A rejected claim keeps its reason. A claim paid back from a box is cash to the staff member: above the day's limit it is paid only with an answer ([Cash paid to one person](#cash-paid-to-one-person)), which the claim's page shows.

A claim is a cost of the day the money was spent. Its approval is dated **Spent on**, whenever it is approved, and each payment the day it is made: ₹600 of auto fare on 28 March, approved on 5 April and paid back on 6 April, is a cost of March and a payment of April. When the month of the spend is shut, the approval's entry goes to the first open day by itself, with the day of the spend in its narration; the manager is not asked. Two kinds of claim saved before the [date rules](../admin/date-rules.md) are booked inside the days the books take: one spent before the books start on their first day, one dated after today on the day of the approval.

**With the next salary** needs the login to be an employee's (`claim_staff_has_no_employee`) who has not left (`claim_staff_has_left`). The claim stays **Approved, with salary** until a payroll run takes it: the next one to be approved, so a claim approved once the month's run is approved goes with the month after ([Payroll runs and payslips](../payroll/payroll-runs-and-payslips.md)). The run's posting clears Staff reimbursements payable at the claim's location, and the claim is **Paid back** when the run is paid. Until a run takes it, the claim's page can still pay it back from petty cash or by bank (**Pay back now**), for someone who leaves before the next payroll.

## The ledgers cash needs

Version 3 of the shared chart (`CH-COMMON`) adds the Petty expenses group with eight heads (refreshments and staff welfare, customer hospitality, local delivery and conveyance, courier and postage, stationery and printing, cleaning and upkeep, small repairs, miscellaneous) and the ledgers Loss by theft, Counterfeit note loss, Insurance claims receivable and Staff reimbursements payable. Books on an earlier version receive them through the update on Settings › Accounts templates ([Accounts templates](./accounts-templates.md#updates)). A posting to a role with no ledger is refused in words.

## API

| Method    | Path                                                                                       | Permission                                          |
| --------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| GET, PUT  | `/admin/cash/settings`                                                                     | `cash.settings`                                     |
| GET       | `/admin/cash/choices`, `/admin/cash/today`, `/admin/cash/sheets`, `/admin/cash/sheets/:id` | `cash.index`                                        |
| POST      | `/admin/cash/sheets`, `…/:id/count`, `…/:id/submit-difference`, `…/:id/moves`              | `cash.count`                                        |
| POST      | `/admin/cash/sheets/:id/settle`, `/admin/cash/suspense/release`                            | `cash.manage`                                       |
| GET       | `/admin/cash/petty/check`                                                                  | `cash.count`                                        |
| GET       | `/admin/cash/over-limit`                                                                   | `cash.count`, `purchase.payment` or `accounts.post` |
| GET, POST | `/admin/cash/petty`                                                                        | `cash.index`, `cash.count`                          |
| GET, POST | `/admin/cash/boxes/:id/refill`                                                             | `cash.manage`                                       |
| POST      | `/admin/cash/moves/:id/receive`                                                            | `cash.count`                                        |
| GET       | `/admin/cash/claims`, `/admin/cash/claims/:id`                                             | `cash.index`                                        |
| POST      | `/admin/cash/claims`                                                                       | `expense_claim.create`                              |
| POST      | `/admin/cash/claims/:id/decide`                                                            | `cash.manage`                                       |

**Whose cash box a person may use.** Out of a cash box, or into one, only at a location they work at; a cash ledger that is no box belongs to no location and is open to everybody, and somebody who works at every location may use every box. It is one rule (`othersBoxLedgers` in `apps/api/src/cash/cash-books.ts`), read anew on every save: for payments to suppliers, salaries, money given back to a buyer, an asset bought and a voucher typed by hand, and for money that comes in: a refund the buyer returned, what a courier or a carrier paid, money paid back after a lost dispute, the price of an asset sold. The refusal (`location_out_of_scope`, marked `cashBox`) is shown as "That cash box is at a location you don't work at. Choose another." Money the system moves by itself has no person and is not asked.

Cash follows the person's locations through [the place guard](../backend/security-and-identity.md). The lists, today's sheet and the petty check cover the locations the person works at, and are refused (`403 location_out_of_scope`) for someone who works at none. A sheet, a box's refill and a claim open at a location the person may see, and every step on them (opening a sheet on a box, counting, submitting, settling, a move and receiving it, a refill, deciding a claim) needs the person to work at the record's location. A new claim names its location (`location_needed` without one). Saving the settings, and releasing the suspense amounts that are due (every location's at once), need every location.

A new box, a count, a cash move typed on the sheet, a petty expense, a refill and a claim each carry a one-time key. Pressed twice, or sent again after a lost answer, they count once and answer as the first time ([Saves that add something once](../backend/adds-once.md)).

## Collections

`cashSettings` (one document), `cashBoxes` (one ledger each), `cashSheets` (one per box and day, at most one open per box), `cashSheetLines` (one per voucher and box), `cashMoveRequests` (deposit and move requests), `pettyExpenses` (PC numbers unique), `expenseClaims` (EC numbers unique), `cashTurns` (one short row per [turn](../maintenance/any-number-of-copies.md#turns): a box, a person's day (paid or paying) and an order here, so two cash payments at once are judged one after the other; a day's rows remove themselves a week later). The books and other parts of the admin keep their turns there as well, such as a month's, a ledger role's and a business account's.
