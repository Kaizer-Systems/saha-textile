---
title: Payroll runs and payslips
description: A month's payroll run from the locked attendance to the paid payslip - how each person's pay is worked out, editing payslips and their checks, Approve, Post, Mark paid, what posts to the books, Sales commission in a run, and the payslip documents.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2026-12-31'
search_keywords: payroll run prepare draft approve publish post mark paid payslip edit payslip checks blocking gross net pf esi professional tax tds advance recovery arrears extra day pay journal salary payable payroll voucher payslip number PS series sales commission take back keep figures payroll-drafts
source_of_truth:
    - packages/contracts/src/payroll.ts
    - packages/core-domain/src/payroll/payroll-rules.ts
    - packages/core-domain/src/payroll/pf-shares.ts
    - packages/core-domain/src/payroll/payroll-statutory.ts
    - packages/core-domain/src/payroll/payslip-edits.ts
    - packages/core-domain/src/payroll/run-changes.ts
    - packages/core-domain/src/payroll/commission-earning.ts
    - packages/core-domain/src/commission/run.ts
    - apps/api/src/payroll/payroll.controller.ts
    - apps/api/src/payroll/payroll-setup.controller.ts
    - apps/api/src/payroll/payroll.service.ts
    - apps/api/src/payroll/payroll-drafts.ts
    - apps/api/src/payroll/payslip-edits.ts
    - apps/api/src/payroll/payroll-returns.service.ts
    - apps/api/src/commission/commission-payroll.service.ts
    - apps/api/src/documents/payslip-print.ts
    - apps/admin/src/app/features/payroll/payroll-run-page.html
    - apps/admin/src/app/features/payroll/payroll-run-page.ts
    - apps/admin/src/app/features/payroll/payslip-edit-page.html
    - apps/admin/src/app/features/payroll/payslip-page.html
---

# Payroll runs and payslips

A payroll run is one month's pay for everyone on the locked attendance. It is prepared as a draft, checked and where needed edited, approved, posted to the books as one journal, and paid from a bank. Each row of the run is one person's payslip, and the row keeps every figure it printed.

The screen is Payroll › Payroll runs. Reading asks `payroll.index`; preparing and editing ask `payroll.edit`; Approve asks `payroll.approve` alone; Post and Mark paid ask `payroll.post`; Publish, which approves and posts, asks both. [Run a month's payroll](../guides/run-a-months-payroll.md) walks through the same month as a task.

## The run

There is one run per month (`payrollRuns`, unique on `month`).

| Status     | Meaning                                                               | What can still change                                                   |
| ---------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `draft`    | Worked out from the locked attendance by the rules                    | Prepare again, edit payslips, put the attendance right                  |
| `approved` | The figures are fixed and the month's Sales commission is claimed     | Nothing                                                                 |
| `posted`   | The payroll journal is in the books (`voucherId`)                     | Nothing; [Undo posting](#undoing-a-posting) takes it back to `approved` |
| `paid`     | The net pay left a bank (`payVoucherId`, `paidOn`); payslips numbered | Nothing                                                                 |

The run keeps the first day of the rules it used (`rulesFrom`, `schemesFrom`), the employer's EPF administration charges and EDLI for the month (`pfAdminPaise`, `edliPaise`), who approved it and when, and three lists that the run page turns into warnings:

| List                   | Meaning                                                                     | Effect                                                                                                   |
| ---------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `statesMissing`        | States of people on the run that the rules version has no set for           | Approve is refused (`payroll_state_rules_missing`)                                                       |
| `paidBeyondEmployment` | People the locked rows pay for more days than they were employed that month | Approve is refused (`payroll_paid_beyond_employment`); the page names them and holds Approve and Publish |
| `schemesOff`           | Schemes the law applies this month whose Feature switch is off              | A warning. Nothing of the scheme is deducted, provided or posted                                         |

The run also keeps every scheme whose Feature switch was off when it was prepared (`switchedOff`), whether or not the law applies the scheme that month. Prepare reads the switches from Settings › Features each time and writes the list again; an approved run keeps the list it was approved with. [Editing payslips](#editing-payslips) reads it.

## Preparing

**Prepare** (`POST /admin/payroll/runs/:month`) works the month out. It needs the month's attendance locked (`payroll_attendance_not_locked`) and refuses a run that has left `draft` (`payroll_run_approved`). A draft is worked out again from scratch each time, keeping its payslip edits.

From 06:00 on the 1st, India time, the timed job `payroll-drafts` (every 15 minutes, one API copy at a time under its lease) prepares the draft of the month just ended once its attendance is locked. A month locked later gets its draft then, however late that is, the oldest month first (a later month's income tax reads the months before it). A month from before the books start gets none, and one that can't be prepared does not hold back the others. The job never touches a run that exists.

For each row of the locked attendance, in order:

1. **The salary in force** on the month's last day ([which salary a month is paid on](./employees-and-pay.md#which-salary-a-month-is-paid-on)).
2. **The State**: the work location's. Its set in the rules version gives professional tax and the welfare fund; a State with no set joins `statesMissing`.
3. **Sales commission**: what falls due by the month's end, less the take-backs it covers ([Sales commission in a run](#sales-commission-in-a-run)).
4. **Income tax**: the year worked out for the person, and this month's share ([Income tax on salary](./statutory-returns-and-tax.md#income-tax-on-salary)).
5. **Arrears** of a revision dated back, and top-ups of extra days ([Arrears](./employees-and-pay.md#arrears)).
6. **Extra-day pay**: each extra working day worked, from a day's pay (the month's salary over the month's days) by its rule and share.
7. **The month's pay** by the rules below.
8. **The welfare fund** in the State's months, off the net.
9. **A commission take-back** the month's commission did not cover, off the net, within what the deduction limit leaves.
10. **Provisions**: the month's gratuity and, where the rules provide it monthly, bonus ([Statutory returns and tax](./statutory-returns-and-tax.md)).
11. **The heads as paid**: each head for the days paid, adding up exactly to the part of the gross the heads earned.
12. **Staff claims** approved to be paid back with a salary, beside the wages (`claims` on the row): those no run has taken and no earlier month's draft holds ([Expense claims](../accounts/cash.md#expense-claims)).
13. **The row's edits**, when the draft held any, applied to the fresh figures.

The locked days are checked again against each person's joining and leaving day, since a leaving day is often entered after the lock.

**Someone who joins or leaves inside the month** is paid for the days they were employed: the locked attendance counts no day outside the roll. Their row keeps the day (`employed`: `joinedOn`, `leftOn`) and the run page shows it under the name. In the month they leave, the run asks for the whole of any advance or money paid over they still owe, within the deduction limit ([Advances](./employees-and-pay.md#advances-and-loans)).

### A draft that is out of date

A draft is worked out from the locked attendance, each person's record (salary and its dated revisions, joining and leaving days, ticks, declarations, the advance due), the payroll rules, the Feature switches, the work locations' States, the earlier runs, Sales commission and staff claims. Any of these may change while the run is a draft: a locked month's attendance can still be put right until the run is approved.

Reading a draft (`GET /admin/payroll/runs/:month`) works the month out again without saving it and compares the two figure by figure (`payrollRunChanges` in `packages/core-domain/src/payroll/run-changes.ts`). `outOfDate` is null while they agree. Otherwise it lists the people whose payslip would differ, each with the net pay the draft holds and the net pay now; the list is empty when only the run's own figures differ. The run page says the draft is out of date, names the people, and holds Approve and Publish until **Prepare again** is pressed.

Approve makes the same comparison itself and refuses with `payroll_prepare_again` (409), then saves the attendance sheet over the version it compared, so attendance put right at the same moment either lands first or is refused. A change that moves no figure (a phone number, a sale whose commission stays on hold) leaves the draft right.

A new PF wage ceiling makes a draft out of date only for somebody whose PF would differ. A row that doesn't name the wages its PF was worked on (`pfBasePaise`) is compared by its PF wages within the ceiling of the version its run used, and a version that differs from that one in the ceiling alone is no change by itself. A run that has left `draft` is never compared.

### A month's pay

`monthPay` in `packages/core-domain/src/payroll/payroll-rules.ts` is the one function that turns a salary and paid days into pay. Every rate, cap and limit comes from the rules version in force.

| Figure                    | How it is worked out                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Earned pay                | The six heads together, times paid days over the days in the month, to the whole rupee                                                                                                                                                                                                                                                                                                                                                         |
| Gross                     | Earned pay, plus arrears, plus extra-day pay, plus the Sales commission earning                                                                                                                                                                                                                                                                                                                                                                |
| PF wages                  | Basic and DA for the days paid, never under half the earned pay; the Code's wage heads instead when the version switches that on. Arrears' PF wages are added                                                                                                                                                                                                                                                                                  |
| PF, employee and employer | The PF rate on the PF wages up to the wage ceiling (by the day in [a month it changes in](./statutory-returns-and-tax.md#a-month-the-ceiling-changes-in)), each to the whole rupee. The row keeps those wages (`pfBasePaise`). The pension share is the pension rate on the same wages up to its cap, inside the employer's share, until [the scheme ends for the person](./statutory-returns-and-tax.md#the-month-the-pension-scheme-ends-in) |
| ESI                       | Due when the full month's salary in force is within the ESI limit, however few days are paid. The employee's and employer's rates on the wages, each rounded up to the whole rupee                                                                                                                                                                                                                                                             |
| Professional tax          | The State's slab for the gross, by the person's State set                                                                                                                                                                                                                                                                                                                                                                                      |
| TDS                       | The month's share of the year's tax, at most the gross                                                                                                                                                                                                                                                                                                                                                                                         |
| Advance recovery          | What was asked, at most what the deduction limit leaves after PF, ESI, professional tax and TDS, rounded down to the whole rupee                                                                                                                                                                                                                                                                                                               |
| Net                       | Gross less PF, ESI, professional tax, TDS and the advance; then less the employee's welfare fund share and a commission take-back deducted from salary; plus staff claims paid back                                                                                                                                                                                                                                                            |

PF and ESI are taken only from a person whose **PF** or **ESI** tick is on, and never while the scheme's Feature switch is off. Arrears and extra-day pay are wages for the ESI contribution without taking anyone out of ESI.

### A payslip, worked

Basic ₹12,000, House rent allowance ₹4,800 and Special allowance ₹3,200 (₹20,000 a month), 28 paid days of a 30-day month, PF and ESI on, West Bengal, by the built-in rule figures:

| Line                   | Working                                     | Amount      |
| ---------------------- | ------------------------------------------- | ----------- |
| Earned pay (the gross) | ₹20,000 × 28 ÷ 30                           | ₹18,667     |
| Basic                  | ₹12,000 × 28 ÷ 30                           | ₹11,200.00  |
| House rent allowance   | ₹4,800 × 28 ÷ 30                            | ₹4,480.00   |
| Special allowance      | ₹3,200 × 28 ÷ 30, with the rounding         | ₹2,987.00   |
| PF wages               | Basic and DA earned (above half of ₹18,667) | ₹11,200     |
| Provident fund         | 12% of ₹11,200                              | ₹1,344      |
| ESI                    | 0.75% of ₹18,667, rounded up                | ₹141        |
| Professional tax       | The slab for ₹18,667                        | ₹130        |
| **Net pay**            | ₹18,667 − ₹1,344 − ₹141 − ₹130              | **₹17,052** |

On top, the employer pays PF ₹1,344 (₹933 of it to the pension scheme), ESI ₹607 (3.25%, rounded up), and for the establishment EPF administration charges ₹500 (0.5% of the capped wages, at least ₹500 a month) and EDLI ₹56.

## Editing payslips

**Edit** on a row of a draft opens `/payroll/runs/:month/payslips/:employeeId/edit` (`payroll.edit`). Every line can be changed and lines added; the page works the payslip out again as you type, with the same function the server uses (`payslipFromLines`), and shows **By the rules** beside **This payslip**.

What can be changed (`PUT /admin/payroll/runs/:month/rows/:employeeId/edits`, body `PayslipEditsWrite`: the edits, and the `version` of the run the page read):

- **A head typed over** (`heads`), in paise for this payslip.
- **A deduction typed over** (`deductions`): PF, ESI, professional tax, income tax (TDS), the advance recovery.
- **A line added** (`added`, at most 20): a name, an amount, a kind, and **one-off** or **Every month**.
- **Why** (`reasons`), per line typed over.

| Kind of added line                                 | Where it goes                                                                 | Posts to                        |
| -------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------- |
| Taxable earning, Exempt allowance                  | Inside the gross                                                              | Salaries and wages              |
| Arrears                                            | Inside the gross and the PF wages                                             | Salaries and wages              |
| Reimbursement                                      | Beside the wages: added to the net, outside the gross                         | Staff reimbursements            |
| Deduction after tax, Deduction before tax (a loan) | Off the net, listed with the deductions                                       | Other salary deductions payable |
| Tax adjustment                                     | Off the net, listed with the deductions; income tax taken beside the TDS line | TDS payable                     |

What follows from an edit:

- **The lines the run worked out stay.** Arrears, extra-day pay, the welfare fund and the Sales commission are never typed over. The page lists each of them read-only, with a lock named "Worked out by the run": arrears, extra-day pay and the month's Sales commission under the earnings, the welfare fund and a Sales commission taken back from the salary under the deductions. The earnings listed therefore add up to the gross shown, and the deductions to their total. They change only through the pay revision, the attendance or the sales commission.
- **PF wages** stay the run's while no head is typed over; with a head typed they follow the heads. PF follows the PF wages.
- **ESI** follows the edited gross. Whether the person is covered stays as the run judged it, on their full month's salary (`monthSalaryPaise`).
- **PF and ESI follow the run's switches.** They are worked only for a person whose **PF** or **ESI** tick is on, and never for a scheme in the run's `switchedOff` list. Every payslip of a draft therefore follows the switches as Prepare read them: a switch changed since reaches the draft, edited payslips included, when it is prepared again. A scheme that is switched off raises no `pf_below_law` or `esi_below_law` check.
- **Professional tax** follows the State's slab for the edited pay. In a State taxed half-yearly or yearly on the period's actual pay, the edited payslip is taxed on what the period paid the person before this month plus the edited pay, and in the leaving month of someone who leaves before the period ends, exactly as the run taxes it. Prepare keeps what the period paid before the month on the row (`ptPeriodBeforePaise`); a month's Sales commission is in that pay only when the payroll rules of its month count it for professional tax.
- **TDS** is worked again on the year with this month's pay as edited, never on the months still to come; an edit that leaves the taxed pay alone keeps the run's figure. An **Exempt allowance** is in the gross and is not salary for income tax. The year the run worked on is kept on the row (`tax.input`), so the page shows the same TDS as you type.
- **The advance** stays as the run set it unless typed over.
- **The payslip by the rules is kept** on the row (`byRules`) the first time it is edited. Undoing every edit gives the run's figures back, and **Back to the rules** restores a line.
- **The employer's EPF charges** are worked out again for the run.
- Each save writes `payroll.payslip.edit` to the audit trail: who, the lines changed, the reasons, the net before and after.
- A save over a run that somebody else has changed since the page read it is refused (`payroll_run_changed`), and what was typed stays on the page.

**A tax adjustment is income tax.** A line added as **Tax adjustment** is tax taken from the person beside the TDS line (`incomeTaxDeducted` in `packages/core-domain/src/payroll/payslip-edits.ts`). It stays a line of its own on the payslip, and everywhere else it counts with the TDS: Post credits it to TDS payable, the year's working counts it as tax already deducted (so later months deduct less), and it is in the month's salary TDS on Accounts › TDS payable, in the salary TDS return and in Form 16.

A draft prepared again applies each payslip's edits to the fresh figures.

### The checks

Each edit works the row's checks out again and keeps them on the row (`checks`).

| Check (`code`)               | Blocks | On the screen                                             |
| ---------------------------- | ------ | --------------------------------------------------------- |
| `net_below_zero`             | Yes    | Net pay is below nothing                                  |
| `deductions_over_half`       | Yes    | Deductions are above half the wages (Code on Wages s.18)  |
| `pf_below_law`               | Yes    | PF is below what the law asks on this pay                 |
| `esi_below_law`              | Yes    | ESI is below what the law asks on this pay                |
| `tds_lowered_without_reason` | Yes    | Income tax was lowered without a reason                   |
| `reason_needed`              | No     | A line changed from the rules: give a reason              |
| `pt_off_slab`                | No     | Professional tax doesn't match the State's slab           |
| `below_minimum_wage`         | No     | Pay is below the State's minimum wage for the skill level |

A payslip with a blocking check holds the run: Approve and Publish are off on the page, the API refuses the approval with `payroll_payslip_checks_blocking`, and the [worklist](../admin/worklist.md) shows a `payslip_blocking` row to people with `payroll.edit`.

## Approve, Post, Mark paid

The run page shows the four statuses as one path. Its buttons follow the status.

| Step                  | Button (who sees it)                                           | Refused when                                                                                                                                                                                                                                                                                                        |
| --------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `draft` → `approved`  | **Approve** (`payroll.approve`)                                | Not a draft, the person lacks `payroll.approve` (`payroll_approver_only`), nobody is on the run (`payroll_wrong_step`), a State set is missing, someone is paid beyond their employment, a payslip has a blocking check, the draft is out of date, the commission changed, an advance recovery is above what is due |
| `approved` → `posted` | **Post** (`payroll.post`)                                      | Not approved; the month isn't over (`payroll_month_not_over`, see [The day it is booked on](#the-day-it-is-booked-on)); the books lack a ledger the journal needs (`books_not_set_up`)                                                                                                                              |
| `posted` → `paid`     | **Mark paid**, with **Paid from** and the day (`payroll.post`) | Not posted; no ledger or day sent (`payroll_bank_needed`)                                                                                                                                                                                                                                                           |

Every step is `POST /admin/payroll/runs/:month/step` with `to` and the run's `version`. A step out of order is refused with `payroll_wrong_step`; a run saved by someone else since it was read with `payroll_run_changed` (409).

### The day it is booked on

A month's payroll entry carries the month's last day, in India, and is posted from that day on.

It can be posted earlier once only closed days are left in the month for everybody on the run. The entry then carries the day it is posted on, so the salary cost, PF and TDS stay in their month and no entry lies ahead. 31 January 2027 is a Sunday: a shop that shuts on Sundays books and pays its salaries on Saturday, 30 January.

Each person's own calendar decides (`onlyClosedDaysLeft` in `apps/api/src/payroll/attendance-days.ts`, the same days the [attendance calendars](./attendance-and-leave.md) draw):

- **Closed** is a weekly off, a holiday, a day the company closed, or a day after the person has left.
- **Not closed** is a working day, a day of leave, and an extra working day at the location, also for whoever has it off.
- **With two shops, one of them open**, the run waits for both.
- **A Sunday nobody has set as the weekly off** counts as a working day, although the attendance takes it off. So does every day of somebody without a record.

Until then the run page says that the month isn't over yet and that its payroll can be posted from the month's last day on, or earlier once only days off are left for everyone on the run (`payroll_month_not_over`).

**When a run keeps waiting before a Sunday the shop is shut**, the weekly off isn't set. Set it in one of these places:

| Where                                                            | What to set                                                 | For whom                          |
| ---------------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------- |
| [The location](../admin/locations.md), **Open**                  | Sunday not open                                             | Everybody there without own times |
| [Payroll rules](../accounts/payroll-rules.md), the store's shift | Sunday as a weekly off, for a location without opening days | Everybody there without own times |
| [The employee](./employees-and-pay.md), own times                | Sunday as a weekly off                                      | That person                       |

Undone and posted again on or after the month's last day, the entry carries the last day.

### Paid in the next month

Salaries may be paid on any day from the first of their month up to today, so a shop that pays on the 2nd or the 5th of the next month does nothing special. The cost stays in the month worked, **Salary payable** holds the net pay until the payment, and the payment carries its own day, which is the day the bank's line shows. PF and TDS are those of the month worked, due in the next. The payslip takes its number in the financial year of the day paid.

### Publish

**Publish** on a draft is Approve and Post in one press. It first reads the month again and asks two things. Can the month be posted today, by the rules Post itself follows: is it over, or are [only closed days left](#the-day-it-is-booked-on), and do the books take the entry? And is the draft still right, or has it gone [out of date](#a-draft-that-is-out-of-date) since the page was opened? If either stops it, it says why, with the people an out-of-date draft would change for, asks nothing and approves nothing. Approve alone is still open before that day.

When the run holds edited payslips it then asks twice:

1. **The figures have changed** lists every changed line by person, by the rules and as edited, and the net. Cancel goes back with nothing changed.
2. **Keep the new figures for next month?** Yes or No.

The second question is asked only of someone who may edit payroll (`payroll.edit`), as keeping the figures changes salaries.

It then approves and posts. These are two requests, so the approval carries `publish` with the people whose figures are kept, and the API doesn't rely on the page:

- The approval is refused, with the run left a draft, while the month can't be posted (`payroll_month_not_over`, or the books' own refusal).
- The answer is saved on the run with the approval (`keepFigures`). Post keeps the figures once the entry is in the books, in the approver's name, and empties the answer. A posting that failed, or that someone makes days later, still does it; if something stops in between, Mark paid does. Undoing the posting empties whatever was left of the answer.
- The answer of the step lists what became of each person (`kept`), and the page names whoever was refused.

`GET /admin/payroll/runs/:month` gives a draft's `postHold`: why it couldn't be posted today, or null.

### Keeping the figures for next month

`POST /admin/payroll/runs/:month/keep-figures` (`payroll.edit`) takes the people of a published run whose edited figures become their salary. For each person:

- A head typed for the days paid is scaled to a whole month.
- Lines added as **Every month** (taxable or exempt earnings) are added to the Other allowance. One-off lines are never carried.
- The result is saved as a revision by heads from the first day of the next month, with the reason "Kept from the payslip of" and the month; the old salary is kept as a dated version. Somebody who leaves before that day is refused (`revision_after_leaving`).
- An advance recovery typed becomes the monthly recovery, with its line in the edit log (`payroll.employee.details`).

Everything kept for one person is saved together, or none of it. The same request sent again changes nothing more ([Saves that add something once](../backend/adds-once.md)).

A person refused keeps the refusal on their result and the others go on. A draft is refused with `payroll_run_not_published`.

### What Approve does

In one transaction the run claims its Sales commission, its advance recoveries and the staff claims it pays back, and becomes `approved` with who approved it and when. A claim is paid back by one run: it keeps the run's id (`payrollRunId`), and one paid back another way in the meantime refuses the approval (`payroll_prepare_again`). If two people approve at once, the run saved over its own version decides, and the loser's commission claims roll back with it.

### Undoing a posting

**Undo posting** on a posted run (`POST /admin/payroll/runs/:month/posting/undo`, `payroll.post`, with a reason, over the run's version) is for a run posted wrongly. Its entry can't be edited or reversed on Accounts › Vouchers.

- The run's journal is turned round by a linked reversal, dated today unless another day is sent.
- Each advance the posting recovered is owed again, by exactly the amount it took. It stays the approved run's: no other month asks for it.
- The run goes back to **approved** with its `postRun` moved on, so the next Post is a new entry that still posts once.

It is refused once the run is paid (`payroll_undo_paid`): salaries that have left the bank are put right in the next month's run. It is also refused while something stands on the run: a later month's run that is approved, posted or paid (`payroll_undo_later_run`), a statutory return of the month filed or paid (`payroll_undo_statutory`), or a challan that paid the month's salary TDS (`payroll_undo_tds_paid`). Undo that payment or challan first. An approved run cannot be sent back to draft: its figures are corrected in the next run.

### What Post writes

One journal, dated the month's last day, narration "Payroll for" and the month, key `payroll:<month>`. Its lines are grouped by each person's location, so every location's books carry its own people.

| Line                                  | Debit                                                                                   | Credit                                                                       |
| ------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Salaries and wages                    | The gross, less the Sales commission in it                                              |                                                                              |
| Employer PF contribution              | The employer's PF, plus the location's share of the EPF administration charges and EDLI |                                                                              |
| Employer ESI contribution             | The employer's ESI                                                                      |                                                                              |
| Employer labour welfare fund          | The employer's welfare fund share                                                       |                                                                              |
| Gratuity                              | The month's provision                                                                   |                                                                              |
| Bonus                                 | The month's provision                                                                   |                                                                              |
| Staff reimbursements                  | Reimbursements added on payslips                                                        |                                                                              |
| Staff reimbursements payable          | Staff claims paid back, at the location of each claim                                   |                                                                              |
| Salary payable                        |                                                                                         | The net pay                                                                  |
| PF payable                            |                                                                                         | Both PF shares, the administration charges and EDLI                          |
| ESI payable                           |                                                                                         | Both ESI shares                                                              |
| Professional tax payable              |                                                                                         | Professional tax                                                             |
| Labour welfare fund payable           |                                                                                         | Both welfare fund shares                                                     |
| TDS payable                           |                                                                                         | Income tax deducted: the TDS lines and the tax adjustments added on payslips |
| Staff advance                         |                                                                                         | Advances recovered                                                           |
| Provision for gratuity, Bonus payable |                                                                                         | The month's provisions                                                       |
| Other salary deductions payable       |                                                                                         | Deductions added on payslips, other than tax adjustments                     |
| Commission payable — on hold          | Commission paid, less take-backs recovered and written off                              | (when the take-backs are the larger)                                         |
| Sales commission                      | A take-back written off in a full and final settlement                                  |                                                                              |

A line of nothing is left out. The administration charges and EDLI are shared between locations by each location's capped PF wages, in whole rupees.

In the same transaction the amount each person's advance was recovered by comes off what they owe, and the run becomes `posted` with the voucher's id. The journal belongs to the Payroll part of the books, so a month closed or locked for that part refuses it ([Periods and locks](../accounts/general-ledger.md#periods-and-locks)).

The payroll ledgers are found by their role, else by name in their group, and made the first time they are needed. Each is made under a fixed id, so two people who post the first payroll at the same moment make it once:

| Group             | Ledgers                                                                                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Indirect expenses | Salaries and wages, Employer PF contribution, Employer ESI contribution, Employer labour welfare fund, Gratuity, Bonus, Staff reimbursements, Salary overpaid, written off |
| Duties and taxes  | PF payable, ESI payable, Professional tax payable, Labour welfare fund payable                                                                                             |
| Provisions        | Salary payable, Provision for gratuity, Bonus payable, Other salary deductions payable                                                                                     |

The expense ledgers carry a role, and the others are known by that fixed id, so one renamed on Accounts › Ledgers is still found. A ledger under Duties and taxes or Provisions that was made under another id is found by its name alone. TDS payable and Staff advance come from the chart by their roles (`tds_payable`, `staff_advance`).

The example payslip above, for a business of one employee below the gratuity and bonus headcounts, posts:

| Ledger                    | Debit   | Credit  |
| ------------------------- | ------- | ------- |
| Salaries and wages        | ₹18,667 |         |
| Employer PF contribution  | ₹1,900  |         |
| Employer ESI contribution | ₹607    |         |
| Salary payable            |         | ₹17,052 |
| PF payable                |         | ₹3,244  |
| ESI payable               |         | ₹748    |
| Professional tax payable  |         | ₹130    |

### What Mark paid writes

A payment voucher on the day paid, narration "Salaries paid for" and the month, key `payrollPay:<month>`. For each location with net pay, Salary payable is debited and the ledger paid from is credited with that location's net pay, both lines at that location. Post credited Salary payable location by location with the same amounts, so the payable of every location comes to nothing. When nobody has net pay (advances took it, or nobody was paid for a day) no voucher is made and `payVoucherId` stays null; the run is paid and its payslips get their numbers all the same. A run without any amount is posted without a voucher in the same way.

The ledger paid from must be a bank or overdraft account or cash in hand, found by the role its group plays; any other ledger is refused with `pay_from_cash_or_bank`. The day paid is one from the first of the pay month (`date_before_event`; pay can go out before the month is over) to today in India (`paid_in_future`), and somebody without the Post vouchers permission (`accounts.post`) may date it back only as many days as the date rules give staff, and the refusal (`date_past_role_limit`) names who may enter an older one. All of it is checked before anything is posted. The page offers the bank and cash ledgers.

Salaries paid in cash leave a cash box at a location the person paying works at (`location_out_of_scope`). Each person's net pay counts with their other cash of the day: when someone passes the income-tax limit the page asks once what the payment is, for everyone above it, and each payslip's row keeps the answer ([Cash paid to one person](../accounts/cash.md#cash-paid-to-one-person)).

When the month of the day paid is locked or closed for staff, the page asks "Book it on" the first open day (`bookOn` of `PayrollStep`): the run keeps the day the salaries left, and only the voucher carries the day booked, with the true day in its narration. With a no, nothing is posted. An advance given or paid back and a statutory challan are asked about in the same way.

In the same transaction every payslip takes its number from the payslip series (`PS/26-27/000124`, Settings › Document numbering), in the financial year of the day paid. A payslip that has a number keeps it, so a reprint carries the same one.

## Sales commission in a run

A salesman's commission reaches the payslip of the month its pay date falls in ([Sales commission](../accounts/sales-commission.md#payroll)).

- **Prepare** reads each person's plan: what falls due by the month's end, the take-backs to recover, and what stays on hold by month. In the person's leaving month everything on hold falls due.
- **The earning** is what fell due less the take-backs it covers. It is inside the gross.
- **How it counts** for PF wages, ESI, bonus wages, gratuity wages, TDS and professional tax is dated rule data in the payroll rules version (`earnings.salesCommission`), kept on the row. Where the rules leave it out of wages, wages are still never under half of all the pay when the version's add-back says so. Commission never takes a person out of ESI.
- **A take-back with no commission to cover it** is deducted from the salary, within what the deduction limit leaves after PF, ESI, professional tax, TDS, the welfare fund and the advance. What does not fit waits for the next month; in the leaving month it is written off.
- **Approve** marks each commission entry paid by this run, over the version read. A return since the run was prepared, or another month's run on the same entry, refuses the approval with `payroll_commission_changed` (409): prepare the run again.
- **Post** leaves the commission out of Salaries and wages, since its expense was booked on the sale day, and clears Commission payable — on hold at the location each entry was earned at.

The run page shows a **Sales commission** column, and **Sales commission taken back**, only on a run that has them.

## Payslips

**Payslip** on a row opens the person's payslip for the month (`GET /admin/payroll/runs/:month/payslips/:employeeId`). It is read from the run's row:

- **Earnings**: each head paid, then Arrears, Extra-day arrears, Extra day pay, Sales commission, and each earning added on the edit page under its own name. Together they are the gross, shown with the paid days of the month's days.
- **Deductions**: Provident fund (with the wages it was worked on), ESI, Professional tax, Income tax (TDS), Labour welfare fund, Advance recovery (with which recovery of how many), Sales commission taken back, and each deduction added on the edit page.
- **Reimbursements**, paid beside the pay: those added on the edit page, and each staff claim paid back, by its head and number.
- **Net pay**, in figures and words, the bank and the account's last four digits, and the day paid.
- **The person beside the figures**: the salary by head, the designation, the department, the workplace's name on the month's last day and the leaving date when it is not after the month, kept on the row when the run is approved, and the account's last four digits when it is paid (`onPayslip`). A payslip printed again says these, whatever the employee's or the location's record says today; PAN, UAN, the ESI number and the birth and joining dates are today's. A row without them takes the salary of its month and the rest from the records ([When a detail changes](../admin/detail-changes.md#which-detail-a-paper-reads)).
- **Rules used**: the first day of the pay rules and scheme rules the run used. A reprint always shows these.
- Under **Sales commission**, a small line naming the sales it was earned on: each sale day, how many days after its sale each fell due, and what was taken back from the month's commission and why ("Sales of 2 Feb and 14 Mar (paid after 90 and 60 days), less ₹20.00 taken back for a return"). Up to three sale days are each named; more read as the first to the last. The line is read from the commission entries the row names; a paid entry's sale day and pay date never change, so a reprint reads the same.
- A note of Sales commission still on hold for later months, by the month each part falls due, and how the commission counts: whether TDS is worked on it, and whether it is counted in PF wages and bonus wages. That sentence is said from the reading the run kept on the row (`commission.counts`, from the payroll rules version of the month), so a payslip of a month under other rules says what those rules said.

**Print payslips** on the run page downloads every payslip of the run in one PDF, each on its own page (`GET /admin/payroll/runs/:month/payslips.pdf`); `?employeeId=` gives one person's. The PDF is drawn on the active payslip format of Settings › Document formats: the standard A4 one, or a compact A5 one without the employer's share and the tax working. Besides what the screen shows it can print the monthly rate and the year to date of each head and deduction (the year's earlier runs that are posted or paid, this one, and pay brought in from before the books start), what the employer pays on top, the income-tax working the run used, and the signature block ([Document formats](../admin/document-formats.md)). Aadhaar is never printed; the PAN shows its first two and last two characters and the bank account its last four digits.

## API

Every route is under `/admin/payroll`, admin audience, not tied to a location.

| Method | Path                                  | Permission                                                       | What it does                                                                        |
| ------ | ------------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| GET    | `/runs`                               | `payroll.index`                                                  | Every run                                                                           |
| GET    | `/runs/:month`                        | `payroll.index`                                                  | A month's run; on a draft, whether it is out of date and why it can't be posted yet |
| POST   | `/runs/:month`                        | `payroll.edit`                                                   | Prepare the month                                                                   |
| POST   | `/runs/:month/step`                   | `payroll.approve` or `payroll.post`; each step then asks its own | Approve, post or mark paid (`PayrollStep`)                                          |
| POST   | `/runs/:month/posting/undo`           | `payroll.post`                                                   | Undo a posted run's posting (`PayrollPostingUndo`)                                  |
| PUT    | `/runs/:month/rows/:employeeId/edits` | `payroll.edit`                                                   | Edit a payslip on a draft                                                           |
| POST   | `/runs/:month/keep-figures`           | `payroll.edit`                                                   | Keep a published run's edited figures as the salary                                 |
| GET    | `/runs/:month/payslips/:employeeId`   | `payroll.index`                                                  | One person's payslip                                                                |
| GET    | `/runs/:month/payslips.pdf`           | `payroll.index`                                                  | The run's payslips, or one person's, as a PDF                                       |

## Refusals

| Code                               | Meaning                                                                                                                                        |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `payroll_attendance_not_locked`    | Lock the month's attendance first                                                                                                              |
| `payroll_run_approved`             | The run has left `draft`: it cannot be prepared again or edited                                                                                |
| `payroll_run_not_found` (404)      | The month has no run                                                                                                                           |
| `payroll_run_changed` (409)        | Someone changed the run since it was read                                                                                                      |
| `payroll_wrong_step`               | That step cannot come next, or nobody is on the run                                                                                            |
| `payroll_approver_only`            | Approving needs the Approve payroll permission                                                                                                 |
| `payroll_payer_only`               | Posting and marking paid need the Pay payroll permission                                                                                       |
| `payroll_state_rules_missing`      | Someone works in a State the rules do not cover. Add its set, then prepare again                                                               |
| `payroll_paid_beyond_employment`   | Someone is paid for days before joining or after leaving. Put the attendance right, then prepare again                                         |
| `payroll_payslip_checks_blocking`  | An edited payslip has a blocking check                                                                                                         |
| `payroll_advance_over`             | The run takes more of someone's advance than is still due and not taken by another approved run; the message names the person and both amounts |
| `payroll_prepare_again` (409)      | Something the draft was worked out from has changed since. Prepare it again                                                                    |
| `payroll_commission_changed` (409) | Sales commission changed after the run was prepared. Prepare again                                                                             |
| `payroll_bank_needed`              | Mark paid needs the ledger and the day                                                                                                         |
| `pay_from_cash_or_bank`            | The ledger paid from is neither a bank or overdraft account nor cash in hand                                                                   |
| `paid_in_future`                   | The day paid is after today                                                                                                                    |
| `date_before_event`                | The day paid is before the pay month begins                                                                                                    |
| `date_past_role_limit`             | The day paid is further back than the person may date an entry; the message names who may                                                      |
| `books_not_set_up`                 | The chart lacks a group or role the posting needs                                                                                              |
| `payroll_row_not_found` (404)      | That person is not on the run                                                                                                                  |
| `payroll_run_not_published`        | Figures are kept only from a run that is approved or further                                                                                   |
| `payslip_not_found` (404)          | No payslip for this person this month                                                                                                          |

## A second press is harmless

- The run is saved over its version at every step, so a second press finds a later version or the next status and is refused.
- The journal and the payment carry the keys `payroll:<month>` and `payrollPay:<month>`; the ledger keeps one voucher per key.
- A commission entry is marked paid over its own version, inside the approval's transaction.
- A payslip number is issued to a holder named by the run and the person, and a row that has a number keeps it.
- The draft job's prepare is version-checked like a person's, and only one API copy looks at a time.

## How to extend it

- **A figure on the row**: add it to `PayrollRow` in the contract, work it out in `PayrollService.prepare`, and decide whether an edit keeps it (`KeptLines`, `keptLinesOf`) or works it out again (`payslipFromLines`).
- **A deduction or earning the run works out**: give it a line in `monthPay` or beside it in `prepare`, a line in the posting of `PayrollService.step`, a line on the payslip in `PayrollReturnsService.payslip` and in `payslip-print.ts`, and a ledger in `PAYROLL_LEDGERS`.
- **A check on an edited payslip**: add its code to `PayslipCheck`, work it out in `payslipChecks`, and add its words (`pe_check_<code>`) in both languages.
- **A step**: `PayrollRunStatus` is a closed list; each status has its own branch in `step`, and its own idempotency key when it posts.

## Limitations

- A run covers the whole company for the month. There is no run for one location, no second run in a month and no final-settlement run.
- A run that has left `draft` is never worked out again: undoing a posting takes it back to `approved`, not to `draft`. A mistake found later is put right in a later month, as arrears, as an advance, or as money paid over.
- An added **Exempt allowance** is salary for the year's tax like any other earning, and a **Deduction before tax** does not lower it: the two kinds decide only where the line is listed and which ledger it posts to.

## Related pages

- [Payroll and attendance](./overview.md)
- [Attendance and leave](./attendance-and-leave.md#locking-the-month): the rows a run reads
- [Statutory returns and tax](./statutory-returns-and-tax.md): the schemes behind each deduction and the returns that follow a posted run
- [General ledger](../accounts/general-ledger.md): vouchers, roles and month locks
- [TDS](../accounts/tds.md#tds-payable-and-challans): where the salary TDS a run credits is paid
- [Run a month's payroll](../guides/run-a-months-payroll.md)
