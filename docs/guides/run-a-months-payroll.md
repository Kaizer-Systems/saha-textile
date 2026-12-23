---
title: Run a month's payroll
description: Take a month from its attendance to paid salaries - answer every day, lock the attendance, prepare the run, edit a payslip, approve, post, pay, print the payslips and file the statutory returns.
status: implemented
audience: [beginner, operator]
last_verified: '2026-12-24'
search_keywords: payroll run month attendance lock the month days need an answer closed by the company mark everyone present biometric upload prepare payslip edit payslip checks approve publish post mark paid paid from print payslips statutory returns PF ESI professional tax labour welfare fund TDS 24Q mark filed bonus sales commission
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

| To do this                                                   | Permission on the Roles screen                     | Code                 | Starting role that holds it |
| ------------------------------------------------------------ | -------------------------------------------------- | -------------------- | --------------------------- |
| See the attendance of your locations and mark a day          | Attendance › See the attendance of their locations | `attendance.index`   | Store manager               |
| Change a day at once, mark a closure, lock the month         | Attendance › Change days and lock the month        | `attendance.edit`    | Store manager               |
| Approve a change or leave that someone asked for             | Attendance › Approve changes and leave             | `attendance.approve` | Store manager               |
| Read every location's attendance for payroll                 | Attendance › Read and export for payroll           | `attendance.export`  | Accountant, Auditor         |
| Open **Payroll › Payroll runs** and the payslips             | Payroll › See payroll                              | `payroll.index`      | Accountant, Auditor         |
| Prepare a run and edit a payslip                             | Payroll › Prepare payroll                          | `payroll.edit`       | Accountant                  |
| Approve a run                                                | Payroll › Approve payroll                          | `payroll.approve`    | Administrator only          |
| Post a run, mark it paid, pay the bonus, mark a return filed | Payroll › Pay payroll                              | `payroll.post`       | Accountant                  |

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
3. To mark or correct one day, click its cell. Under **Make it** choose the status; choose the **Leave type** for leave, or type **In** and **Out** for a day worked; say **Why**; press **Save**. A person who holds **Change days and lock the month** changes the day at once. Anyone else presses **Ask for the change**, and the day shows "?" until an approver answers it on the worklist.
4. Where a location has a biometric machine, press **Upload from the biometric machine**, choose the machine's Excel or CSV report, match its columns once, and press the button that marks the days. Nothing is marked until you confirm, and a day already marked by hand is kept or replaced as you choose.
5. Open the **Penalties** view to see the late marks and what they cost, and the **Calendar** view to mark a closure or **Open as an extra working day** with its pay rule.

Changes waiting for approval and days with a mark in and no mark out also hold the lock. Settle them first.

## Step 2: lock the month's attendance

Locking freezes the month for the payroll run. The month locks for every location at once, so it waits until every location has answered every day, and until the month's last day has passed.

1. On **Payroll › Attendance and leave**, press **Lock the month**. The button is greyed while something holds the lock, and its hover says what: this location's open days, other locations' open days (the banner names each one, with **Open its month** for those in your charge), or days still to come.
2. Confirm **Lock the month?**

The page then reads **Locked for the payroll run**. A person who holds **Change days and lock the month** can still correct a day while the run is a draft; that person's row is counted again. Once the run is approved, the month's attendance cannot change.

## Step 3: prepare the run

1. Open **Payroll › Payroll runs** and choose the month. Under the title the page says when the attendance was locked, or links to the attendance page if it is open.
2. Press **Prepare**. The software works out every employee's pay from the salary structure, the paid days, the State's rules, advances being recovered and the month's sales commission.
3. Read the table. Each row shows the **Employee**, **Location**, **State rules**, **Days**, **Gross**, each deduction, **Advance** and **Net**. The last row is the **Total**.
4. Read the notes above the table:
    - "State rules missing" names a State the payroll rules do not cover. Add it in **Settings › Payroll rules**, then prepare again. The run cannot be approved until then.
    - A note about schemes switched off says which statutory schemes the run leaves out.
5. Press the **Payslip** icon on a row to read that person's payslip in full: earnings, deductions, reimbursements paid beside the pay, **Net pay**, and the rule versions it was worked out by.

**Prepare again** replaces the draft with fresh figures. Use it after a day's attendance, a pay revision or an advance changes. It is offered only while the run is a draft.

## Step 4: correct a payslip, if needed

Most months need no edits. When one payslip must differ from the rules, for example a one-off allowance or a deduction agreed with the employee, edit that payslip.

1. On the run, press the **Edit payslip** icon on the row.
2. Under **Earnings** and **Deductions**, each line shows the figure **By the rules** and the figure on **This payslip**. Type the new figure and say **Why**. Press **Add a line** for a line the rules do not have, and choose whether it is one-off or comes **Every month**. Lines marked "Worked out by the run" follow attendance and pay revisions and are changed there.
3. Read **Worked out live**: the gross, the deductions and the net pay follow as you type.
4. Read **Checks**. A check that blocks must be put right before the run can be approved; "Nothing to put right." means the payslip is clean.
5. Press **Save**.

The run's last column, **Edited · checks**, marks each edited payslip.

## Step 5: approve

The approver opens **Payroll › Payroll runs**, reads the table and the edited payslips, and presses **Approve**. The run becomes **Approved**: its figures are fixed and the month's attendance is closed to changes.

**Publish** does the approval and the posting of step 6 in one press. When payslips were edited it first lists what changed, then asks **Keep the new figures for next month?** **Yes** saves the edited figures to those employees' salary from the next month; **No** posts the payslips as edited and leaves next month's salary as it was. One-off lines are never carried.

## Step 6: post to the books

Press **Post**. The software posts the payroll voucher: salaries debited per location, the employer's PF and ESI debited, and salary payable, PF, ESI, professional tax and TDS payable credited, with advances recovered credited to staff advances. The run becomes **Posted**, and **Open the payroll voucher** under the table opens the entry.

Posting is what the month-end and year-end checks look for: a month whose run is not posted shows as open there.

## Step 7: pay and mark paid

1. Pay the net salaries from the bank as you usually do.
2. On the run, choose the bank under **Paid from**, choose the day it was paid, and press **Mark paid**. The software posts the payment: salary payable debited and the bank credited for the net pay, location by location as the run was posted.

The run becomes **Paid**, and **Open the payment** opens the entry. Each payslip then says which account it was paid to and on which day.

## Step 8: hand out the payslips

Press **Print payslips** on the run to print every payslip of the month in one file, or open one person's payslip and press **Print**. A reprint always shows the rule versions the month was worked out by, whatever the rules are on the day of printing.

## Step 9: file the statutory returns

Posting a month makes its statutory returns due.

1. Open **Payroll › Statutory returns**. The **Due** chip lists each return with the period it is **For**, its **Due** date, the **Amount** and a **File** to upload to the scheme's portal: the PF ECR, the ESI contribution, professional tax, the labour welfare fund and TDS on salary.
2. Download the file, upload it to the portal and pay there.
3. Press **Mark filed** on the row, type the **Reference from the portal (TRRN, challan or acknowledgement number)** and **Filed on**, and press **Mark filed**. The return moves to the **Filed** chip.

Salary TDS is paid by its challan on **Accounts › TDS payable**, with the other TDS the business deducts.

## The yearly bonus

When a statutory bonus applies, the run page shows a **Bonus** card for the year with what has been provided and what is due under the Act. Choose the bank under **Paid from** and press **Pay bonus** to pay it; **Open the bonus payment** then opens the entry.

## What can go wrong

| The screen says                                                                                  | What it means                                                                | What to do                                                               |
| ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| "Some days still have no answer. Mark them, or mark the store closed, before locking the month." | A day has nobody's answer, at this location or another.                      | Answer the days the banner lists.                                        |
| "Some changes still wait for approval. Approve or turn them down first."                         | A change or leave that someone asked for is not decided.                     | An approver answers it on the worklist.                                  |
| "Some days have no mark out. Settle them first."                                                 | A person marked in and never out.                                            | Open the day and set its status.                                         |
| "Lock the month's attendance first."                                                             | **Prepare** was pressed with the attendance open.                            | Do step 2.                                                               |
| "Someone on this run works in a State the payroll rules don't cover…"                            | The State has no rules.                                                      | Add the State in **Settings › Payroll rules**, then **Prepare again**.   |
| "An edited payslip has a check that blocks publishing. Put it right first."                      | A payslip's **Checks** hold the approval.                                    | Open the payslip's edit page and correct the line.                       |
| "Only someone with the "Approve payroll" permission can approve payroll."                        | The person pressing **Approve** does not hold it.                            | Ask the approver.                                                        |
| "Only someone with the "Pay payroll" permission can post or pay payroll."                        | The person pressing **Post**, **Publish** or **Mark paid** does not hold it. | Ask the person who pays payroll.                                         |
| "Sales commission changed after this payroll was prepared… Prepare the payroll again."           | A return, or another month's run, changed the month's commission.            | Press **Prepare again**.                                                 |
| "This month's payroll is already approved."                                                      | **Prepare** was pressed on a run that is past draft.                         | The figures are fixed. Correct a mistake in the next month's run.        |
| "This month's payroll is already approved, so its attendance can't change."                      | A day was changed after approval.                                            | Carry the correction into the next month.                                |
| "That step can't come next."                                                                     | The run is not at the step the button belongs to.                            | Reload and read the run's status.                                        |
| "Pick the bank it was paid from and the day."                                                    | **Mark paid** needs both.                                                    | Choose them.                                                             |
| "Choose the cash or bank account the money left from."                                           | **Paid from** names an account that is neither bank nor cash.                | Choose a bank account or a cash box.                                     |
| "A payment can't be dated after today."                                                          | The day paid is in the future.                                               | Choose today or an earlier day.                                          |
| "Someone else changed this payroll. Reload the page."                                            | Two people acted on the run at the same moment.                              | Reload. The first press counted.                                         |
| "Set up the books first (Settings › Company)."                                                   | The run has no books to post to.                                             | Ask the Administrator to set the books up.                               |
| "Its period isn't over yet." / "This return is already marked filed."                            | A statutory return was marked too early, or twice.                           | Nothing: wait for the period to end, or leave the filed return as it is. |
| "Salary TDS is paid by its challan on Accounts › TDS payable."                                   | The TDS return's payment is recorded with the challan.                       | Record the challan on **Accounts › TDS payable**.                        |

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
