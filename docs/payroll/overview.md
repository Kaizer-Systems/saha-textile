---
title: Payroll and attendance
description: The payroll area end to end - who does what, the month's cycle from the first mark in to the paid payslip and the filed return, the menu, and where each part is built.
status: implemented
audience: [beginner, backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: payroll attendance overview employees salary month cycle lock prepare approve post pay payslip statutory returns permissions roles staff accountant store manager menu collections timed job payroll-drafts audit trail worklist
source_of_truth:
    - packages/contracts/src/payroll.ts
    - packages/contracts/src/attendance-calendars.ts
    - packages/contracts/src/leave-requests.ts
    - packages/contracts/src/permission.ts
    - packages/core-domain/src/payroll
    - packages/core-domain/src/ports/payroll.repository.ts
    - packages/adapters-db-mongo/src/repositories/payroll.repository.ts
    - packages/adapters-db-mongo/src/seed/starting-roles.ts
    - packages/adapters-db-mongo/src/seed/system-roles.ts
    - apps/api/src/payroll
    - apps/admin/src/app/features/payroll
    - apps/admin/src/app/shared/data/menu.ts
---

# Payroll and attendance

Payroll keeps the company's employees, their attendance and leave, and each month's pay. Every person marks their own day; the people in charge of a location answer requests and lock the month; the accounts people prepare the month's payroll from the locked days, approve it, post it to the books, pay it and file the returns that follow. Pay rules, tax rules, leave rules and shifts are dated rule data, so a past month keeps the rules of its day.

This section is for the people who run attendance and payroll and for developers who change them. This page is the map of the area: who does what, the menu, the month's cycle and where each part is built.

## Pages in this section

| Page                                                        | What it answers                                                                                                         |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| [Employees and pay](./employees-and-pay.md)                 | The employee record, sealed personal numbers, salary structures, revising pay, increment cycles, arrears, advances      |
| [Attendance and leave](./attendance-and-leave.md)           | Marking days, shifts, the location's calendar, leave, penalties, the biometric report, the month lock, the calendars    |
| [Payroll runs and payslips](./payroll-runs-and-payslips.md) | Preparing a run, editing payslips, the checks, Approve, Post, Mark paid, the journal, Sales commission, payslips        |
| [Statutory returns and tax](./statutory-returns-and-tax.md) | PF, ESI, professional tax, welfare fund, bonus, gratuity, income tax and salary TDS, Form 16 Part B, returns, due dates |
| [Payroll rules](../accounts/payroll-rules.md)               | Settings › Payroll rules: what a dated version holds, per State and for everyone                                        |

## Who does what

Access is by permission code. A role holds a set of codes; a person can hold extra ones ([Users, roles and the audit trail](../admin/users-roles-and-audit.md)).

| Code                 | Name on the Roles screen              | What it opens                                                                                                                                                                       |
| -------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `attendance.use`     | Mark their own days and ask for leave | Payroll › My attendance: mark in and out, My calendar, Ask for leave, ask for a change to a past day                                                                                |
| `attendance.index`   | See the attendance of their locations | Payroll › Attendance for the locations in the person's charge; ask for a change to someone's day, apply leave for someone, ask for a penalty correction                             |
| `attendance.edit`    | Change days and lock the month        | A change applies at once instead of waiting, unless it is to one's own attendance; mark closures and extra working days, mark everyone, upload the biometric report, lock the month |
| `attendance.approve` | Approve changes and leave             | Approve or turn down a waiting change, leave request or penalty correction, on the worklist or on the day. Nobody decides their own request, nor one about their own attendance     |
| `attendance.export`  | Read and export for payroll           | Payroll › Attendance read only: the month, its calendar, its penalties and the Export menu                                                                                          |
| `payroll.index`      | See payroll                           | Employees, salary structures, runs, payslips, advances, statutory returns, Form 16, Settings › Payroll rules                                                                        |
| `payroll.edit`       | Prepare payroll                       | Add and change employees and structures, revise pay, run increment cycles, prepare a run, edit payslips, save the month's payroll sheet                                             |
| `payroll.approve`    | Approve payroll                       | The Approve step of a run, asked alone: a person may approve a run without being able to post or pay it                                                                             |
| `payroll.post`       | Pay payroll                           | A run's Post and Mark paid steps, undoing a posting, advances, the year's bonus, marking a return filed or paid, recording money paid over                                          |
| `accounts.lock`      | Close and lock months                 | Save rules and wage notices; see Aadhaar and bank account numbers whole; change pay from before the books start once an approved run has counted it in its tax                      |

The roles the system seeds hold these codes:

| Role                                                                                                      | Attendance                  | Payroll                                          |
| --------------------------------------------------------------------------------------------------------- | --------------------------- | ------------------------------------------------ |
| **Administrator** (system role)                                                                           | every code                  | every code                                       |
| **Staff** (system role)                                                                                   | `attendance.use` only       | none                                             |
| **Store manager**                                                                                         | every attendance code       | none                                             |
| **Accountant**                                                                                            | `attendance.use`, `.export` | `payroll.index`, `.edit`, `.post`; no `.approve` |
| **Auditor**                                                                                               | `attendance.export`         | `payroll.index`                                  |
| **Counter staff**, **Godown and packing**, **Purchases**, **Content and marketing**, **Customer support** | `attendance.use`            | none                                             |

A shop-floor login that holds only the Staff role opens its own two pages, My attendance and My commission, and nothing else. The Accountant role prepares, posts and pays; approving a run is given separately as **Approve payroll**.

Two different rules decide whose records a person reaches:

- **Payroll is run for the whole company.** Every route under `/admin/payroll` is marked `@NotPlaceBound`: a person's location decides their attendance, never who prepares their pay.
- **Attendance follows locations.** Routes under `/admin/attendance` are judged by [the place guard](../backend/security-and-identity.md#locations-what-a-person-may-see-and-change): a location's month opens for a person who works at it, and a day, a leave request or a penalty is changed only for an employee of such a location. A person's own routes (`/admin/attendance/me/…`) are not tied to a location.

## The menu

| Menu entry                     | Address                  | Opens with                                |
| ------------------------------ | ------------------------ | ----------------------------------------- |
| Payroll › My attendance        | `/payroll/my-attendance` | `attendance.use`                          |
| Payroll › My commission        | `/payroll/my-commission` | `attendance.use`                          |
| Payroll › Employees            | `/payroll/employees`     | `payroll.index`                           |
| Payroll › Salary structures    | `/payroll/structures`    | `payroll.index`                           |
| Payroll › Attendance and leave | `/payroll/attendance`    | `attendance.index` or `attendance.export` |
| Payroll › Payroll runs         | `/payroll/runs`          | `payroll.index`                           |
| Payroll › Increments           | `/payroll/increments`    | `payroll.index`                           |
| Payroll › Advances and loans   | `/payroll/advances`      | `payroll.index`                           |
| Payroll › Sales commission     | `/payroll/commission`    | `payroll.index`                           |
| Payroll › Statutory returns    | `/payroll/statutory`     | `payroll.index`                           |
| Settings › Payroll rules       | `/setting/payroll-rules` | `payroll.index`                           |

Pages reached from those: a person's calendar (`/payroll/employees/:id/calendar`), the two leave forms (`/payroll/my-attendance/leave`, `/payroll/attendance/leave`), a payslip (`/payroll/runs/:month/payslips/:employeeId`) and its edit page (`…/edit`, `payroll.edit`), and one person's advance schedule (`/payroll/advances/:employeeId`).

Four other settings feed payroll:

- **Settings › Features**: the switches Provident fund, ESI, Bonus, Gratuity and Labour welfare fund. Each needs the Payroll switch on first. A scheme whose switch is off is neither deducted, provided nor posted ([Statutory returns and tax](./statutory-returns-and-tax.md#which-schemes-apply)).
- **Settings › Locations**: a location's State, its opening hours and its named shifts. The State decides a person's professional tax, welfare fund, leave types, holidays and penalty rules.
- **Settings › Document formats**, group Payroll: the payslip, the salary revision letter and Form 16 Part B ([Document formats](../admin/document-formats.md)).
- **Settings › Document numbering**: the payslip series (`PS`), given when a run is paid ([Document numbering](../admin/document-numbering.md)).

## The month's cycle

```mermaid
flowchart LR
    Days["Days marked<br/>and answered"] --> Lock["Month locked"]
    Lock --> Draft["Run prepared<br/>(draft)"]
    Draft --> Approved["Approved"]
    Approved --> Posted["Posted<br/>(journal)"]
    Posted --> Paid["Paid<br/>(payslip numbers)"]
    Posted --> Returns["Returns filed<br/>and paid"]
```

1. **Through the month** each person marks in and out on My attendance, or the location's biometric report is uploaded. Leave is asked for and answered. Closures and extra working days are marked on the location's calendar.
2. **After the month's last day** every day needs an answer at every location: a mark, leave, a weekly off, a holiday or a closure. Someone with `attendance.edit` then locks the month. The lock counts each person's paid days, leave and penalties into one row per person, which is all the run reads.
3. **A draft run** is prepared from the locked rows with the payroll rules in force on the month's last day. The timed job `payroll-drafts` prepares it from 06:00 on the 1st, India time, or as soon as the month is locked, however late that is, the oldest month first. A month from before the books start gets none; **Prepare** on Payroll › Payroll runs does the same by hand.
4. **Payslips are checked and, where needed, edited** on the draft. A payslip with a blocking check holds the run. So does a change since the draft was prepared to anything it was worked out from (attendance, a salary, a leaving date, an advance, a declaration, the rules): the run page names whom it changes, and the draft is prepared again before it is approved.
5. **Approve** fixes the figures. **Post** writes one journal dated the month's last day, or [the day it is posted on](./payroll-runs-and-payslips.md#the-day-it-is-booked-on) when only closed days are left. **Publish** on the run page does both in one press.
6. **Mark paid** records the payment of the net pay, from a bank account or in cash, and gives each payslip its number.
7. **Statutory returns** for the month appear on Payroll › Statutory returns once the run is posted: PF, ESI, professional tax and the welfare fund each month, salary TDS by its return period.

Through the year the same records feed the year's bonus (Pay bonus on the run page), each person's income tax worked month by month, and Form 16 Part B once a person's last month of the year is posted.

A run's status moves forward: `draft` → `approved` → `posted` → `paid`. The one step back is **Undo posting**, which makes a posted run that is not paid `approved` again, to be posted again; an approved run never goes back to `draft` ([Undoing a posting](./payroll-runs-and-payslips.md#undoing-a-posting)). A month whose run has left `draft` is never worked out again: a later change in pay reaches it as arrears in the next run, and money paid over is recovered like an advance.

## Rules that hold across the area

- **Dated rules.** Settings › Payroll rules holds versions, each in force from a day. A month uses the version in force on its last day, and a version cannot start on or before a month whose run is approved, posted or paid. The run keeps the version's first day (`rulesFrom`, `schemesFrom`) and every payslip prints it.
- **No State in code.** A person's State is their work location's. Professional tax, the welfare fund, leave types, holidays, minimum wages and penalty rule sets are kept per State inside each rules version. A run with someone in a State the version has no set for cannot be approved.
- **Money.** Amounts in a run are integer paise; pay, PF, ESI, professional tax and TDS are whole rupees. The employee record keeps the salary structure in rupees.
- **Kept as issued.** A run's row keeps every figure it printed: the heads paid, the tax working, the commission lines, the payslip number. A reprint reads the row and never works the month out again. A revision letter is kept as issued, with the format it was issued on.
- **Days are India's.** "Today", the month a draft falls due and the time of a mark are India time, whatever the server's clock.

## Where it is built

| Layer             | Place                                                                                 | Holds                                                                                                               |
| ----------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Contracts         | `packages/contracts/src/payroll.ts`, `attendance-calendars.ts`, `leave-requests.ts`   | Every request and response shape, as zod schemas                                                                    |
| Core rules (pure) | `packages/core-domain/src/payroll`                                                    | A month's pay, schemes, State rules, income tax, bonus, leave, attendance days, penalties, revisions, payslip edits |
| Ports             | `packages/core-domain/src/ports/payroll.repository.ts`                                | The repositories the API asks for                                                                                   |
| Persistence       | `packages/adapters-db-mongo/src/repositories/payroll.repository.ts`                   | The MongoDB repositories, with the sealing of personal numbers                                                      |
| API               | `apps/api/src/payroll`                                                                | Controllers and services; the Nest module `PayrollModule`                                                           |
| Admin             | `apps/admin/src/app/features/payroll`, gateways in `apps/admin/src/app/core/accounts` | The screens                                                                                                         |

The admin's screens work figures out the same way as the server by importing the core rules through the `payroll-rules` subpath of `@saha-textile/core-domain` (`payroll-rules-entry.ts`): a leave form's checks, a payslip edit worked out live and a State's professional tax are one function on both sides.

### Collections

| Collection            | One document per                           | Key                              |
| --------------------- | ------------------------------------------ | -------------------------------- |
| `employees`           | employee                                   | `emp_…`                          |
| `attendanceDays`      | person and day                             | `<employeeId>_<day>`             |
| `attendanceCalendar`  | location and marked day                    | `<locationId>_<day>`             |
| `attendancePenalties` | person and month                           | `<employeeId>_<month>`           |
| `payrollAttendance`   | month (the locked rows)                    | the month, `YYYY-MM`             |
| `payrollRuns`         | month (unique on `month`)                  | `pay_…`                          |
| `payrollRules`        | rules version                              | `prs_<first day>`                |
| `wageNotices`         | State's minimum-wage notice                | `wn_<State>_<first day>`         |
| `salaryTemplates`     | salary structure                           | `sst_…`                          |
| `incrementPlans`      | increment plan, by its name                | `inc_<hash of the name>`         |
| `payrollAdvances`     | advance given, or money paid over recorded | `adv_…`, `adv_over_<month>_<id>` |
| `statutoryFilings`    | return marked filed                        | kind, period and State           |
| `statutoryPayments`   | challan paid                               | return and challan reference     |
| `issuedDocuments`     | revision letter as issued                  | `idoc_…`                         |

### Right with any number of copies

- Every record that changes is saved over the version read. A second writer is refused with a `…_changed` code (409) and reloads: `employee_changed`, `attendance_changed`, `attendance_day_changed`, `penalty_month_changed`, `calendar_day_changed`, `payroll_run_changed`, `salary_template_changed`.
- One run per month, and one login linked to at most one employee, are unique indexes listed in `packages/adapters-db-mongo/src/once-per.ts`.
- Every voucher carries a key, so a second press posts nothing: `payroll:<month>`, `payrollPay:<month>`, `bonusPay:<year>:<payment>`, `payrollAdvance:<id>` (and `payrollAdvance:<id>:undo`), `payrollOverpayment:<id>`, `payrollOverpaymentSettle:<id>`, `statutoryPayment:<return>:<challan>`. After an undo, a payroll posting or a challan is entered again under the same key with a number added.
- The draft job runs under the lease `payroll-drafts`, one API copy at a time ([Many copies of the API](../backend/many-copies.md#timed-jobs-in-the-api)).
- Sales commission is claimed inside the approval's transaction, each entry over its own version, so an entry reaches one run.

### Audit trail

Changes are written to the audit trail with who, when and why:

| Action                                                                           | Written when                                                        |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `payroll.employee.view_full`                                                     | Aadhaar or bank numbers were shown whole                            |
| `payroll.employee.login`                                                         | An employee's login is linked, changed or unlinked                  |
| `payroll.employee.pay`                                                           | A head or the yearly CTC is changed on the employee form            |
| `payroll.employee.details`                                                       | Any other field of the employee form is changed                     |
| `payroll.salary.revise`                                                          | A pay revision is accepted                                          |
| `payroll.payslip.edit`                                                           | A payslip is edited on a draft                                      |
| `payroll.run.posting_undone`                                                     | A posted run's posting is undone                                    |
| `payroll.rules.add`                                                              | A rules version is saved, or added by a release                     |
| `payroll.rules.pf_ceiling`, `.pf_ceiling_to_check`                               | A release puts a version's PF ceiling right, or names one to check  |
| `payroll.wage_notice.save`                                                       | A State's minimum-wage notice is saved                              |
| `payroll.statutory.filed`                                                        | A statutory return is marked filed                                  |
| `payroll.structure.add`, `.change`                                               | A salary structure is added or changed                              |
| `payroll.opening_pay.saved`                                                      | Pay from before the books start is saved for a person               |
| `payroll.opening_leave.accept`                                                   | Opening leave above a type's cap is accepted on the worklist        |
| `attendance.day.change`, `.ask`, `.approve`, `.reject`, `.withdraw`, `.everyone` | A day is changed, asked for, answered, withdrawn, or marked for all |
| `attendance.leave.ask`, `.apply`, `.withdraw`                                    | Leave is asked for, applied at once, or withdrawn                   |
| `attendance.calendar.extra`, `.closed`, `.remove`                                | A day is marked on a location's calendar, or its mark taken off     |
| `attendance.penalty.correct`, `.ask`, `.approve`, `.reject`                      | A penalty is corrected, or a correction asked for and answered      |
| `attendance.biometric.upload`                                                    | A biometric report is confirmed                                     |
| `attendance.month.lock`                                                          | The month is locked                                                 |

A challan recorded for a return writes `statutory.payment.record` to the edit log, and one undone writes `statutory.payment.undo`. Each is saved with its line in one transaction, as are pay from before the books start, a changed login and a salary structure.

### Worklist

The [worklist](../admin/worklist.md) carries payroll and attendance rows: `attendance_change`, `leave_asked` and `penalty_correction` for people with `attendance.approve`; `payslip_blocking`, `salary_below_minimum` and `opening_leave_over_cap` for people with `payroll.edit`. Its **Setup to finish** rows name a State with employees and no payroll rules, and PF or ESI numbers missing on the latest run.

## Limitations

- There is no final-settlement run. A leaver's last month is an ordinary run; leave encashment and gratuity are not paid through payroll.
- The month's payroll sheet is an API route with no admin screen.
- Leave rules hold year-end encashment and each credit's own validity; the balance applies carry-forward at the year's end, and nothing pays an encashment.

## Where to go next

- [Run a month's payroll](../guides/run-a-months-payroll.md): the month's work as a step-by-step guide
- [Sales commission](../accounts/sales-commission.md): commission rules, what a bill earns, and how commission reaches a payslip
- [Users, roles and the audit trail](../admin/users-roles-and-audit.md): roles, and how a permission is given to a person
- [Worklist](../admin/worklist.md): where the payroll rows that wait on a person are listed
- [General ledger](../accounts/general-ledger.md#periods-and-locks): the Payroll part of the books and month locks
- [Secrets and configuration](../operations/secrets-and-configuration.md): where `PAYROLL_PII_KEY` comes from
