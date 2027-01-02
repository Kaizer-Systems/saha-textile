---
title: Run a month's payroll
description: Take a month from its attendance to paid salaries - answer every day, lock the attendance, prepare the run, edit a payslip, approve, post, pay, print the payslips and file the statutory returns.
status: implemented
audience: [beginner, operator]
last_verified: '2027-01-02'
search_keywords: payroll run month attendance lock the month days need an answer closed by the company mark everyone present biometric upload prepare out of date prepare again payslip edit payslip checks approve publish post undo posting mark paid paid from paid in cash print payslips statutory returns record payment challan paid late PF ESI professional tax labour welfare fund TDS 24Q mark filed bonus sales commission
source_of_truth:
    - apps/admin/src/app/features/payroll/attendance-page.html
    - apps/admin/src/app/features/payroll/attendance-page.ts
    - apps/admin/src/app/features/payroll/payroll-run-page.html
    - apps/admin/src/app/features/payroll/payroll-run-page.ts
    - apps/admin/src/app/features/payroll/payslip-edit-page.html
    - apps/admin/src/app/features/payroll/payslip-page.html
    - apps/admin/src/app/features/payroll/statutory-returns-page.html
    - apps/admin/src/app/features/payroll/payroll.routes.ts
    - apps/admin/src/app/shared/data/menu.ts
    - apps/api/src/payroll/payroll.controller.ts
    - apps/api/src/payroll/payroll.service.ts
    - apps/api/src/payroll/attendance-days.ts
    - apps/api/src/payroll/payroll-setup.controller.ts
    - packages/adapters-db-mongo/src/seed/starting-roles.ts
---

# Run a month's payroll

A payroll run turns one month's attendance into payslips, an entry in the books and a payment from the bank. The month moves through fixed steps, each done by a person who holds the permission for it:

**Attendance locked → Draft → Approved → Posted → Paid**

This guide is for the people who take the month through those steps: the manager who answers for attendance, the accountant who prepares and pays, and the person who approves.

## Who does this and what they need

Preparing, approving and paying are three separate permissions, so the person who works the figures out is not the person who signs them off.

| To do this                                                                        | Permission on the Roles screen                     | Code                 | Starting role that holds it        |
| --------------------------------------------------------------------------------- | -------------------------------------------------- | -------------------- | ---------------------------------- |
| See the attendance of your locations and mark a day                               | Attendance › See the attendance of their locations | `attendance.index`   | Store manager                      |
| Change a day at once, mark a closure, lock the month                              | Attendance › Change days and lock the month        | `attendance.edit`    | Store manager                      |
| Approve a change or leave that someone asked for                                  | Attendance › Approve changes and leave             | `attendance.approve` | Store manager                      |
| Read the attendance and export it for payroll                                     | Attendance › Read and export for payroll           | `attendance.export`  | Store manager, Accountant, Auditor |
| Open **Payroll › Payroll runs** and the payslips                                  | Payroll › See payroll                              | `payroll.index`      | Accountant, Auditor                |
| Prepare a run and edit a payslip                                                  | Payroll › Prepare payroll                          | `payroll.edit`       | Accountant                         |
| Approve a run                                                                     | Payroll › Approve payroll                          | `payroll.approve`    | Administrator only                 |
| Post a run, mark it paid, pay the bonus, record a return's payment, mark it filed | Payroll › Pay payroll                              | `payroll.post`       | Accountant                         |

**Approve payroll** is in no starting role except Administrator. Give it as an extra permission to the person who signs payroll off ([Add a person and set what they may do](./add-a-person-and-set-what-they-may-do.md)).

Before the first run:

- Every employee is on **Payroll › Employees** with a **Location** and a salary structure. The State's rules follow the location the employee works at.
- **Settings › Payroll rules** covers every State someone works in.
- The books are set up (**Settings › Company**), because posting writes to them.

## Step 1: answer every day of the month

Attendance is kept day by day for each location. A day must have an answer for every person on the roll before the month can be locked: present, half day, absent, leave, weekly off, holiday, or closed by the company.

1. Open **Payroll › Attendance and leave**. Choose the location and the month. The **Days** view shows one row per person and one cell per day.
2. Read the banner. While days are open it says how many "need an answer before the month can be locked" and lists them:
    - **Nobody marked** on a day: press **Closed by the company** if the location was shut (say why, and choose **Paid, as a holiday** or **Unpaid**), or **Mark everyone present** if it was an ordinary day that nobody recorded.
    - **Not marked**, with names: press **Open the day** and mark each person.
3. To mark or correct one day, click its cell. Under **Make it** choose the status; choose the **Leave type** for leave, or type **In** and **Out** for a day worked; say **Why**; press **Save**. A person who holds **Change days and lock the month** changes somebody else's day at once. Anyone else presses **Ask for the change**, and so does everyone but an Administrator for a day of their own; the day shows "?" until an approver answers it on the worklist.
4. Where a location has a biometric machine, press **Upload from the biometric machine**, choose the machine's Excel or CSV report, match its columns once, and press the button that marks the days. Nothing is marked until you confirm, and a day already marked by hand is kept or replaced as you choose.
5. Open the **Penalties** view to see the late marks and what they cost, and the **Calendar** view to mark a closure or **Open as an extra working day** with its pay rule.

Changes waiting for approval and days with a mark in and no mark out also hold the lock. Settle them first.

## Step 2: lock the month's attendance

Locking freezes the month for the payroll run. The month locks for every location at once, so it waits until every location has answered every day. A day still to come counts as answered when it is a weekly off, a holiday, a closed day or leave already given.

1. On **Payroll › Attendance and leave**, press **Lock the month**. The button is greyed while something holds the lock, and its hover says what: this location's open days, other locations' open days (the banner names each one, with **Open its month** for those in your charge), or days still to come.
2. Confirm **Lock the month?**

The page then reads **Locked for the payroll run**. A person who holds **Change days and lock the month** can still correct somebody else's day while the run is a draft; that person's row is counted again. Once the run is approved, the month's attendance cannot change.

## Step 3: prepare the run

1. Open **Payroll › Payroll runs** and choose the month. Under the title the page says when the attendance was locked, or links to the attendance page if it is open.
2. Press **Prepare**. The software works out every employee's pay from the salary structure, the paid days, the State's rules, advances being recovered and the month's sales commission.
3. Read the table. Each row shows the **Employee**, **Location**, **State rules**, **Days**, **Gross**, each deduction, **Advance** and **Net**, and the month's **Sales commission** when there is any. A person employed for a part of the month has the day they joined or left under the name. The last row is the **Total**.
4. Read the notes above the table:
    - "State rules missing" names a State the payroll rules do not cover. Add it in **Settings › Payroll rules**, then prepare again. The run cannot be approved until then.
    - "Paid for days before joining or after leaving" names the people whose days don't fit their dates. Put their days right in the month's attendance, then prepare again. The run cannot be approved until then.
    - "This draft is out of date" means something it was worked out from has changed since: attendance, a salary, a leaving date, an advance, a declaration or the rules. It names each person it would change, with the net pay before and after. Press **Prepare again**; the run cannot be approved until then.
    - A note about schemes switched off says which statutory schemes the run leaves out.
5. Press a person's name to read their payslip in full: earnings, deductions, reimbursements paid beside the pay, **Net pay**, and the rule versions it was worked out by.

**Prepare again** replaces the draft with fresh figures and keeps the edits made on payslips. Use it after a day's attendance, a pay revision or an advance changes. It is offered only while the run is a draft.

## Step 4: correct a payslip, if needed

Most months need no edits. When one payslip must differ from the rules, for example a one-off allowance or a deduction agreed with the employee, edit that payslip.

1. On the run, press the **Edit payslip** icon on the row.
2. Under **Earnings** and **Deductions**, each line shows the figure **By the rules** and the figure on **This payslip**. Type the new figure and say **Why**. Press **Add a line** for a line the rules do not have, and choose whether it is one-off or comes **Every month**. Lines marked "Worked out by the run" follow attendance, pay revisions and the sales commission, and are changed there.
3. Read **Worked out live**: the gross, the deductions and the net pay follow as you type.
4. Read **Checks**. A check that blocks must be put right before the run can be approved; "Nothing to put right." means the payslip is clean.
5. Press **Save**.

The run's last column, **Edited · checks**, marks each edited payslip.

## Step 5: approve

The approver opens **Payroll › Payroll runs**, reads the table and the edited payslips, and presses **Approve**. The run becomes **Approved**: its figures are fixed and the month's attendance is closed to changes.

**Approve** and **Publish** stay greyed while the draft is out of date, a State's rules are missing, someone is paid for days outside their employment, or a payslip's check blocks.

**Publish** does the approval and the posting of step 6 in one press, so it shows only to someone who holds **Pay payroll** as well. When payslips were edited it first lists what changed, then asks **Keep the new figures for next month?** **Yes** saves the edited figures to those employees' salary from the next month; **No** posts the payslips as edited and leaves next month's salary as it was. One-off lines are never carried.

## Step 6: post to the books

Press **Post**. The software posts the payroll voucher: salaries debited per location, the employer's PF and ESI debited, and salary payable, PF, ESI, professional tax and TDS payable credited, with advances recovered credited to staff advances. The run becomes **Posted**, and **Open the payroll voucher** under the table opens the entry.

A month can be posted from its last day on, or earlier once only days off are left for everyone on the run ([The day it is booked on](../payroll/payroll-runs-and-payslips.md#the-day-it-is-booked-on)).

Posting is what the month-end and year-end checks look for: a month whose run is not posted shows as open there.

**Undo posting** takes back a run that was posted wrongly, before it is paid. Say why. The entry is turned round, the advances it recovered are owed again, and the run is **Approved** again, ready to post. Its figures stay as approved: a wrong figure is put right in the next month's run.

## Step 7: pay and mark paid

1. Pay the net salaries from the bank as you usually do.
2. On the run, choose the bank under **Paid from**, choose the day it was paid, and press **Mark paid**. The software posts the payment: salary payable debited and the bank credited for the net pay, location by location as the run was posted.
3. **Paid from** also offers cash. When the salary takes someone above the income-tax limit on cash to one person in a day, a pop-up asks **What is this payment?** once for everyone above it. Choose the exception that applies, or **Paid anyway, not deductible**, and press **Pay in cash**.

The run becomes **Paid**, and **Open the payment** opens the entry. Each payslip then says which account it was paid to and on which day.

## Step 8: hand out the payslips

Press **Print payslips** on the run to print every payslip of the month in one file, or open one person's payslip and press **Print**. A reprint always shows the rule versions the month was worked out by, whatever the rules are on the day of printing.

## Step 9: file the statutory returns

Posting a month makes its statutory returns due.

1. Open **Payroll › Statutory returns**. The **Due** chip lists each return with the period it is **For**, its **Due** date, the **Amount** and a **File** to upload to the scheme's portal: the PF ECR, the ESI contribution, professional tax, the labour welfare fund and TDS on salary.
2. Download the file, upload it to the portal and pay there.
3. Press **Record payment** on the row to enter the challan: **Paid on**, the bank under **Paid from**, the **Challan number, TRRN or CRN**, what it pays of the return, and any **Interest** or **Damages**. Several challans may pay one return, and the row says how much of it is paid. The payment also marks the return filed, on the day paid and with the challan's number, so it moves to the **Filed** chip. **Undo** on the row takes back a challan entered wrongly.
4. To mark a return filed with no payment entered, as for salary TDS, press **Mark filed** on the row, type the **Reference from the portal (TRRN, challan or acknowledgement number)** and **Filed on**, and press **Mark filed**. It is offered once the return's period is over.

The **Paid late** chip lists the employees' own PF and ESI of a year, with the day each was due and the day it was paid.

Salary TDS has no **Record payment** here. It is paid by its challan on **Accounts › TDS payable**, with the other TDS the business deducts.

## The yearly bonus

When a statutory bonus applies, the run page shows a **Bonus** card for the year with what has been provided, what is due under the Act, what is paid and what is left to pay. Choose the bank under **Paid from** and the day, and press **Pay bonus** to pay what is left.

The bonus can be paid before the year is over, on the months posted so far, and the rest later. The card lists each payment, and pressing one opens its entry. The **Undo** icon beside it takes that payment back with a reason, and the amount is left to pay again.

## What can go wrong

| The screen says                                                                                  | What it means                                                                                | What to do                                                                                                            |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| "Some days still have no answer. Mark them, or mark the store closed, before locking the month." | A day has nobody's answer, at this location or another.                                      | Answer the days the banner lists.                                                                                     |
| "Some changes still wait for approval. Approve or turn them down first."                         | A change or leave that someone asked for is not decided.                                     | An approver answers it on the worklist.                                                                               |
| "Some days have no mark out. Settle them first."                                                 | A person marked in and never out.                                                            | Open the day and set its status.                                                                                      |
| "Lock the month's attendance first."                                                             | **Prepare** was pressed with the attendance open.                                            | Do step 2.                                                                                                            |
| "Someone on this run works in a State the payroll rules don't cover…"                            | The State has no rules.                                                                      | Add the State in **Settings › Payroll rules**, then **Prepare again**.                                                |
| "An edited payslip has a check that blocks publishing. Put it right first."                      | A payslip's **Checks** hold the approval.                                                    | Open the payslip's edit page and correct the line.                                                                    |
| "Something this draft was worked out from has changed since it was prepared…"                    | Attendance, a salary, an advance or the rules changed after **Prepare**.                     | Press **Prepare again**, check the table, then approve.                                                               |
| "Someone is paid for days after leaving or before joining…"                                      | The days locked don't fit the person's joining or leaving date.                              | Put the month's attendance right, then **Prepare again**.                                                             |
| "Only someone with the "Approve payroll" permission can approve payroll."                        | The person pressing **Approve** does not hold it.                                            | Ask the approver.                                                                                                     |
| "Only someone with the "Pay payroll" permission can post or pay payroll."                        | The person pressing **Post**, **Publish** or **Mark paid** does not hold it.                 | Ask the person who pays payroll.                                                                                      |
| "Sales commission changed after this payroll was prepared… Prepare the payroll again."           | A return, or another month's run, changed the month's commission.                            | Press **Prepare again**.                                                                                              |
| "This month's payroll is already approved."                                                      | **Prepare** was pressed on a run that is past draft.                                         | The figures are fixed. Correct a mistake in the next month's run.                                                     |
| "This month's payroll is already approved, so its attendance can't change."                      | A day was changed after approval.                                                            | Carry the correction into the next month.                                                                             |
| "… isn't over yet. Its payroll can be posted from the month's last day on, …"                    | **Post** or **Publish** was pressed while somebody on the run still has a working day ahead. | Wait for that day. When only Sundays are left and it still says so, set the weekly off of the location or the person. |
| "That step can't come next."                                                                     | The run is not at the step the button belongs to.                                            | Reload and read the run's status.                                                                                     |
| "Pick the bank it was paid from and the day."                                                    | **Mark paid** needs both.                                                                    | Choose them.                                                                                                          |
| "Choose the cash or bank account the money left from."                                           | **Paid from** names an account that is neither bank nor cash.                                | Choose a bank account or a cash box.                                                                                  |
| "A payment can't be dated after today."                                                          | The day paid is in the future.                                                               | Choose today or an earlier day.                                                                                       |
| "The payroll for … was worked out after this one…"                                               | **Undo posting** was pressed on a run that a later month's run rests on.                     | Leave the posting; put the difference right in the next month's run.                                                  |
| "A PF, ESI, professional tax or welfare fund return of this month is filed or paid…"             | **Undo posting** was pressed on a month with a return already filed or paid.                 | Undo that payment on **Payroll › Statutory returns** first.                                                           |
| "What is left of the bonus has changed since you opened the page…"                               | Another payment, or another month's run, changed what is left.                               | Check the new figure and press **Pay bonus** again.                                                                   |
| "Someone else changed this payroll. Reload the page."                                            | Two people acted on the run at the same moment.                                              | Reload. The first press counted.                                                                                      |
| "Set up the books first (Settings › Company)."                                                   | The run has no books to post to.                                                             | Ask the Administrator to set the books up.                                                                            |
| "Its period isn't over yet." / "This return is already marked filed."                            | A statutory return was marked too early, or twice.                                           | Nothing: wait for the period to end, or leave the filed return as it is.                                              |
| "Salary TDS is paid by its challan on Accounts › TDS payable."                                   | The TDS return's payment is recorded with the challan.                                       | Record the challan on **Accounts › TDS payable**.                                                                     |

## Behind this guide

- [Payroll and attendance](../payroll/overview.md): the area end to end, who does what and the month's cycle.
- [Attendance and leave](../payroll/attendance-and-leave.md): marking a day, closures and extra days, leave, penalties, the biometric report and [locking the month](../payroll/attendance-and-leave.md#locking-the-month).
- [Payroll runs and payslips](../payroll/payroll-runs-and-payslips.md): how pay is worked out, editing payslips and their checks, Approve, Post, Mark paid and what posts to the books.
- [Statutory returns and tax](../payroll/statutory-returns-and-tax.md): PF, ESI, professional tax, the welfare fund, bonus, income tax, the returns and Form 16 Part B.
- [Employees and pay](../payroll/employees-and-pay.md): the employee record, salary structures, revising pay and advances.
- [Payroll rules](../accounts/payroll-rules.md): the rule versions and the State rules.
- [Sales commission](../accounts/sales-commission.md): how commission reaches a run.
- [Worklist](../admin/worklist.md): where attendance changes and leave wait for an approver.
- [General ledger](../accounts/general-ledger.md): the vouchers a run posts and the month locks they obey.
- [Month end for the accountant](./month-end-for-the-accountant.md): the check that looks for a posted run.
