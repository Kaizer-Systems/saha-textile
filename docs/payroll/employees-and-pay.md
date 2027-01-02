---
title: Employees and pay
description: The employee record and its sealed personal numbers, salary structures built from the monthly gross or the yearly CTC, revising pay, increment cycles, arrears, revision letters, advances and money paid over.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: employee record aadhaar bank account sealed masked PAYROLL_PII_KEY pan uan esi number salary structure template ctc gross basic da hra special conveyance revise pay revision increment cycle rating plan arrears extra day arrears revision letter advance loan recovery overpayment paid over minimum wage skill level
source_of_truth:
    - packages/contracts/src/payroll.ts
    - packages/core-domain/src/payroll/salary-revision.ts
    - packages/core-domain/src/payroll/wage-notice.ts
    - packages/core-domain/src/payroll/payroll-statutory.ts
    - packages/core-domain/src/payroll/payroll-rules.ts
    - packages/core-domain/src/payroll/opening-pay.ts
    - packages/core-domain/src/payroll/employee-days.ts
    - packages/core-domain/src/payroll/pension-scheme.ts
    - packages/core-domain/src/ports/payroll.repository.ts
    - packages/adapters-db-mongo/src/repositories/payroll.repository.ts
    - apps/api/src/config/app-config.ts
    - apps/api/src/payroll/payroll.controller.ts
    - apps/api/src/payroll/payroll-setup.controller.ts
    - apps/api/src/payroll/payroll.service.ts
    - apps/api/src/payroll/employee-store.ts
    - apps/api/src/payroll/employee-logins.ts
    - apps/api/src/payroll/opening-pay.ts
    - apps/api/src/payroll/salary-templates.service.ts
    - apps/api/src/payroll/salary-revisions.ts
    - apps/api/src/payroll/increments.ts
    - apps/api/src/payroll/wage-notices.ts
    - apps/api/src/payroll/payroll-advances.service.ts
    - apps/api/src/date-rules/records-people.ts
    - apps/api/src/date-rules/person-days.ts
    - apps/admin/src/app/features/payroll/employees-page.html
    - apps/admin/src/app/features/payroll/employees-page.ts
    - apps/admin/src/app/features/payroll/opening-pay-table.html
    - apps/admin/src/app/features/payroll/salary-structures-page.html
    - apps/admin/src/app/features/payroll/revise-pay-popup.html
    - apps/admin/src/app/features/payroll/increments-page.html
    - apps/admin/src/app/features/payroll/wage-notice-popup.html
    - apps/admin/src/app/features/payroll/advances-page.html
---

# Employees and pay

An employee is a person on the payroll: who they are, where they work, the numbers the statutory returns ask for, and a monthly salary split into six heads. This page covers the record, how a salary is built and changed, and the money an employee owes back. The people who use these screens hold `payroll.index` to read and `payroll.edit` to change; giving an advance asks `payroll.post` ([who does what](./overview.md#who-does-what)).

## The employee record

Payroll › Employees lists everyone with their location, joining day, PAN, UAN and monthly pay. Each row has **Calendar**, **Edit**, **Revise pay**, **Revision letter** and **Form 16**; **Add employee** is above the list.

| Group            | Field (API name)                                                                                                                      | Rule                                                                                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who              | Name, Employee code, Designation, Department (`name`, `code`, `designation`, `department`)                                            | Designation and department are printed on the payslip and pick the leave and penalty rules written for them                                                                           |
| Where            | Location (`locationId`)                                                                                                               | Required. Its State becomes the person's State (`ptState`), kept by the server on every save                                                                                          |
| When             | Joined on, **Approximate (papers not traced)**, Left on (`joinedOn`, `joinedOnApproximate`, `leftOn`)                                 | The roll runs from the joining day to the leaving day, both counted                                                                                                                   |
| Numbers          | PAN, Aadhaar, UAN, ESI number, Biometric machine ID (`pan`, `aadhaar`, `uan`, `esiNumber`, `machineId`)                               | PAN is five letters, four digits, a letter (`pan_shape`); Aadhaar is twelve digits (`aadhaar_shape`)                                                                                  |
| Bank             | Bank account, IFSC (`bankAccount`, `ifsc`)                                                                                            | The account is sealed; the IFSC names the bank on the payslip                                                                                                                         |
| Schemes          | **PF**, **In the pension scheme**, **ESI** (`pfOn`, `inPensionScheme`, `esiOn`)                                                       | All on for a new person. Off, the run takes neither share of that scheme. The pension tick stands under PF while PF is on; see [The pension scheme's tick](#the-pension-schemes-tick) |
| Salary           | Salary structure, ₹ a month: Basic, Dearness allowance, House rent allowance, Special allowance, Conveyance, Other (`structure`)      | Rupees a month, each head 0 or more                                                                                                                                                   |
| Advance          | Advance still owed, Recovered each month (`advanceDueINR`, `advancePerMonthINR`)                                                      | What the next runs recover, and how much a month                                                                                                                                      |
| Attendance       | Shift, Penalty rules (`shiftKey`, `shift`, `penaltySet`)                                                                              | A named shift of the location, the person's own times, or the store's shift; a penalty rule set, the State's default, or none                                                         |
| Professional tax | Skill level, Gender (for PT only), Disability of 40% or more, Not charged PT (`skillLevel`, `gender`, `disability`, `ptExemptReason`) | Read only where the State's rules ask: separate slabs for women, an exemption. The skill level is for the minimum wage check                                                          |
| Income tax       | Income tax regime, Date of birth, the year's declaration (`taxRegime`, `dateOfBirth`, `taxDeclarations`)                              | See [Income tax on salary](./statutory-returns-and-tax.md#income-tax-on-salary)                                                                                                       |
| Earlier pay      | **Paid by us before these books start** (`openingPay`)                                                                                | See [pay from before the books start](#pay-from-before-the-books-start)                                                                                                               |
| Leave            | Leave on the day added (`openingLeave`)                                                                                               | See [opening leave](./attendance-and-leave.md#opening-leave)                                                                                                                          |
| Login            | **Login** (`userId`)                                                                                                                  | The admin account the person signs in as, or **No login**. My attendance, the person's own calendar and their leave find the employee by it                                           |

Rules of the record:

- **The State is never typed.** On every save the server reads the State of the work location and keeps it on the person. A location that is not listed and no State kept refuses the save with `employee_state_unknown`.
- **Who is on the roll in a month.** A person is on a month's roll when they joined by its last day and did not leave before its first.
- **Saved over the version read.** A change sends the record's `version`; a save that finds a later one is refused with `employee_changed` (409).
- **A login is one person's.** The form's **Login** list holds every admin account by name and email (`GET /admin/payroll/employees/logins`, `payroll.edit`, so the person who keeps the employees needs no right to open Users). An account linked to another employee is shown with that person's name and cannot be picked. The save refuses a login another employee has with `employee_login_taken` (409); two saves at the same moment are decided by the unique key on the login, listed in `packages/adapters-db-mongo/src/once-per.ts` and built by release step `0069-employee-login-key`. Without a login the person cannot use My attendance, and the form says so under the list; it also says so of a login that is switched off, and of one that does not hold `attendance.use`. A person taken on again has a new record: the login is first taken off the old one.
- **Linking is logged, and unlinking loses nothing.** Each change of the login writes `payroll.employee.login` to the audit log with the login before and after. Attendance, leave and pay are kept by the employee, never by the login. Users shows the employee a login is linked to, read only, to a reader with `payroll.edit`.
- **A changed name** asks which kind of change it is once payslips carry the old one ([When a detail changes](../admin/detail-changes.md)). The new name goes onto the person's row in every run that is not paid yet, in the same save; a paid month keeps the name it was paid under.
- **A person is never deleted.** A leaving day ends the roll; the record, its runs and its letters stay.

### The pension scheme's tick

**In the pension scheme** says whether a PF member also belongs to the pension scheme (`inPensionScheme`; a record without it reads as in the scheme).

- **On**, the run puts the pension share of the employer's PF in the scheme and the rest in the fund.
- **Off**, the whole employer's share goes to the person's PF. The deduction, the net pay and the company's cost are the same. The row keeps `pensionTo: null`, the payslip shows no pension share and the ECR file has 0 as EPS wages and contribution.
- The sentence under the tick says who may be left out: somebody who has reached the scheme's age, or who never was a member. For a joining before the newest wage ceiling, the person's PF wages must also have been above that ceiling. The age comes from `RS-LABOUR` (`pension_scheme_age_upto`), the ceiling and its day from the [payroll rules](../accounts/payroll-rules.md).
- **At the scheme's age** the run ends the pension share by itself, the tick still on ([The month the scheme ends in](./statutory-returns-and-tax.md#the-month-the-pension-scheme-ends-in)). Nobody has to take the tick off on the birthday.
- **The date of birth is asked for** when somebody in PF and in the pension scheme is saved without one (`employee_birth_date_needed`): the run ends the share by it. A record saved without one before the form asked is paid as it is, with the pension share.
- **Past the scheme's age**, a second tick keeps that the person has put their pension off (`pensionPutOff`). The share then goes on to the later age. The tick is shown while the law lets a pension be put off (`pension_put_off_age_upto`).
- A tick changed under a draft asks for a new preparation. An approved month keeps its figures.

[Setup to finish](../admin/worklist.md) names the people a new wage ceiling puts in PF, and the PF members it puts in the pension scheme, until their tick is on.

### A person's days

Each day of the form is picked in the calendar, which offers only the days that can be. The save judges the same days again by the same rules, whoever sends it, and refuses one with the days that would work. A day the save leaves as it was is never refused.

| Day                  | Limits                                                                                                                                                                  |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Joined on            | Not before the birth, not after the leaving day, the first pay change or the first advance, and not below the youngest working age. It may lie ahead as far as plans go |
| Left on              | From the joining day. It may lie ahead as far as plans go, for a notice                                                                                                 |
| Date of birth        | Not after today or the joining day, and early enough for the youngest working age on that day                                                                           |
| A declaration's year | This financial year or the next (`employee.taxYear`); last year's too, until its March payroll is approved. One saved before stays                                      |
| Regime chosen on     | Up to today, and not after the declaration's financial year                                                                                                             |
| Opening leave as of  | Up to today                                                                                                                                                             |

- **The youngest working age** is the law's on the joining day (`RS-LABOUR`, `youngest_working_age`), or the company's own where Settings › Date rules names a higher one. Both ages come with the law's dates from `GET /admin/payroll/employees/day-rules`, so a joining is judged by the law of its own day. The same answer carries the pension scheme's two ages for the form's ticks. The birth date itself is never sent to ask: the form works its limits with the server's own function (`employeeDays`).
- **An adolescent** (at or above the youngest age and below `adolescent_age_upto`) may join: the form says that the rules for adolescents apply. The software doesn't check their hours.
- **Without a date of birth** the age can't be checked, and the form says so for a new joining day. A member of the [pension scheme](#the-pension-schemes-tick) can't be saved without one.
- **An approximate joining day** isn't held back by an advance given before it.

### Pay from before the books start

Books that start inside a financial year are missing that year's earlier months, which another payroll paid. Until they are brought in, the year's income tax, Form 16 and the bonus see only part of the year. The employee form then shows a column for each month from the year's first to the one before the books start (`booksStartOn`, Settings › Company), for the months the person was employed.

- **What is typed** for a month: each head of the pay, the days paid, the provident fund, ESI, professional tax and TDS deducted, the wages the bonus counts and the bonus set aside, and once for the year where the figures come from. **Fill the other months like** the first copies it, each month with no more days than the person was employed in it. A month whose deductions are above its pay cannot be saved.
- **What it counts as**: this employer's own pay, not an earlier employer's. The income tax worked each month, a professional tax worked on a period's actual pay, Form 16 Part B, the year's bonus and the payslip's year to date read it with the payrolls run here (`broughtInMonths`). A month a payroll here pays is never counted twice.
- **What it does not do**: it posts nothing, and files nothing. The salary and the TDS still owed for those months are in the opening balances, and their returns were filed by the earlier payroll. Under the table the form shows the total brought in for everyone beside Salaries and wages and TDS payable in the opening balances, so the two can be compared.
- **Who may change it**: anyone with `payroll.edit`, until a run of that financial year is approved; after that only someone who also holds `accounts.lock` (`opening_pay_settled`). Each change writes `payroll.opening_pay.saved` to the audit log, with the totals before and after and the note.

**Setup to finish** on the [worklist](../admin/worklist.md) says how many people employed in those months have no pay brought in (`opening_pay_missing`).

### Sealed personal numbers

Aadhaar and the bank account number are sealed at rest and shown masked.

- **At rest.** The repository seals each with AES-256-GCM under the key `PAYROLL_PII_KEY` (32 bytes, base64) and stores only the sealed form (`aadhaarSealed`, `bankSealed`). The API's configuration refuses to start with a key of another length.
- **Without the key.** The rest of payroll works. Saving an employee with either number is refused with `payroll_pii_key_missing`, and stored numbers read back empty.
- **With the wrong key, or none.** A stored number the running key cannot open reads back empty, `unreadable` on the employee names it, and the form says under its box that the number is stored and not lost. A save of that employee leaves it as it is stored. It opens again once the right key is back. Each number is judged on its own, and one that opens is still cleared when a person empties it.
- **On screen.** The list returns both numbers as four dots and the last four characters (`••••1234`) with `masked: true`. A person who holds `accounts.lock` receives them whole, and each such read of a list that holds a number writes `payroll.employee.view_full` to the audit trail with the count.
- **On save.** A masked value sent back unchanged keeps the stored number, so editing a name never wipes an account number.
- **On paper.** Aadhaar is never printed. A payslip prints the bank account's last four digits and the PAN's first two and last two characters. Form 16 Part B prints the PAN whole.

The key comes from the server's configuration ([Secrets and configuration](../operations/secrets-and-configuration.md)); it is never in the browser bundle.

## Salary structures

A salary is six heads a month: `basic`, `da`, `hra`, `conveyance`, `special`, `other`. A **salary structure** (Payroll › Salary structures) is a named recipe that splits one figure into those heads, so a salary is typed as one number.

| How a line sets its head (`how`) | Meaning                                                    |
| -------------------------------- | ---------------------------------------------------------- |
| `percent`                        | A % of the pay; in a CTC structure, a % of the month's CTC |
| `percent_basic`                  | A % of Basic                                               |
| `fixed`                          | An amount in rupees                                        |
| `rest`                           | What the other lines leave                                 |

A structure has each head at most once (`structure_head_twice`), at most one line taking the rest (`structure_rest_twice`), and `percent` lines adding up to 100 at most (`structure_over_100`). A structure added or changed is saved in one step with its line in the edit log (`payroll.structure.add`, `.change`): who, and what changed.

It is **built from** one of two figures:

- **Monthly gross** (`basis: gross`). Percent and fixed lines are worked first, then the lines on Basic, then the rest takes what is left of the pay.
- **Yearly CTC** (`basis: ctc`). The month's CTC is the year's over twelve. Basic is worked first, then the lines on Basic, then the fixed ones. The rest takes what the CTC leaves after the **employer's share**: the employer's PF, the employer's ESI and the month's gratuity provision, worked on the structure itself by the rules in force. Because that share depends on the rest (PF wages are never under half the pay), the split is repeated until it stops moving. When the other heads and the employer's share take more than the CTC, the rest would go below nothing: the screen says so and the structure cannot be saved.

Heads are whole rupees; the rest takes the rounding. A scheme switched off in Settings › Features is left out of the employer's share.

The screen shows the structure on an example figure and, per line, whether the head **counts as wages**: **Yes** for Basic and DA, **No (excluded)** for the house rent allowance, **Over the 50% line** for the others. Until the example is worked out, both are a dash. When Basic and DA come to under half the pay, the allowances above half count as wages for PF, gratuity and bonus, and the screen says how much.

### A CTC split, worked

A structure of Basic 50% of CTC, House rent allowance 40% of Basic and Special allowance as the rest, on a CTC of ₹3,00,000 a year, with Provident fund and Gratuity switched on and the built-in rule figures:

| Line                         | Working                    | A month     |
| ---------------------------- | -------------------------- | ----------- |
| CTC                          | ₹3,00,000 ÷ 12             | ₹25,000     |
| Basic                        | 50% of ₹25,000             | ₹12,500     |
| House rent allowance         | 40% of ₹12,500             | ₹5,000      |
| Employer PF                  | 12% of PF wages ₹12,500    | ₹1,500      |
| Gratuity provision           | ₹12,500 × 15 ÷ 26 ÷ 12     | ₹601        |
| Special allowance (the rest) | ₹25,000 − ₹17,500 − ₹2,101 | ₹5,399      |
| **Gross**                    | ₹12,500 + ₹5,000 + ₹5,399  | **₹22,899** |

The gross is above the ESI limit, so no employer ESI is inside this CTC.

### Applying a structure to a person

On the employee form, **Apply a structure** takes a structure and an amount, and fills the six heads (`POST /admin/payroll/structures/preview`). The line under the heads says what share Basic and DA are of the pay. The heads can still be typed.

- **A structure built from the month's gross** takes the **Monthly pay** and splits it by the structure's lines.
- **A structure built from the yearly CTC** takes the **Yearly CTC**. The month's CTC is split with the employer's PF, ESI and gratuity inside it, for the person's own **PF** and **ESI** ticks and never for a scheme switched off in Settings › Features: the same heads Salary structures shows for the structure and a revision to a new CTC gives. The person keeps the structure and the CTC (`templateId`, `ctcYearINR`) when the form is saved. A CTC the other heads and the employer's share do not fit in is refused on the form, and the heads stay as they were.

### When the form may change the pay

| The person has                                                    | The six heads on the employee form                                                                      |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| A first salary only, whatever was paid on it                      | Can be typed. The new pay counts from the next run prepared; nothing is worked again for earlier months |
| A pay change that no approved month has reached                   | Can be typed. The change itself takes the new heads (`salaryHistory`), from the day it already has      |
| A pay change that an approved, posted or paid month was worked on | Locked, with a link to **Revise pay**, which asks for the day and the reason                            |

A pay change that starts inside a month can't be typed down to less than the pay before it (`employee_cut_inside_month`): it would be a cut that starts inside a month.

A pay typed over after a month was worked on it would count from the change's own day, and the next payslip would pay the difference for the months already paid. The list says it with each person (`payByRevision`), and `PUT /employees/:id` refuses such a change with `employee_pay_by_revision`, whoever sends it. The other boxes of the form stay open.

A yearly CTC typed earlier is dropped when the heads are typed over without a new one, since it describes the old heads. A draft run that holds the person is out of date after such a change, and asks to be prepared again before it is approved.

A save of the form that changes a head or the yearly CTC writes `payroll.employee.pay` to the audit trail in the same transaction, with each one before and after; a save that leaves the pay as it was writes none.

Every other field the save changes is written the same way as `payroll.employee.details`: the name, PAN, UAN, ESI number, IFSC, birth date, designation, location, joining and leaving day and the rest of the form, each with its value before and after. The bank account and the Aadhaar number are named as the form masks them (`••••` and the last four digits), never whole, so a number whose last four digits are the same still shows as changed. The login and the pay from before the books have lines of their own.

## Revising pay

**Revise pay** on an employee's row changes the salary from a day and keeps the salary before it as a dated version.

### The four ways in

| Way (`way.kind`)                  | What is typed                        | The month's CTC becomes                         |
| --------------------------------- | ------------------------------------ | ----------------------------------------------- |
| **By a % of the CTC** (`percent`) | A percentage; a minus for a decrease | The CTC now, times (1 + %), to the whole rupee  |
| **By an amount** (`amount`)       | Rupees a month                       | The CTC now, plus the amount                    |
| **To a new CTC (a year)** (`ctc`) | Rupees a year                        | The year's figure over twelve                   |
| **Head by head** (`heads`)        | The six heads                        | The typed gross plus the employer's share on it |

The CTC "now" is the person's yearly CTC over twelve; for someone whose salary was typed as heads, it is their gross plus the employer's share on it.

The heads then re-split under the CTC by the person's structure: the CTC structure named on the revision, else the one they are on. A person on no CTC structure keeps their own proportions: each head keeps the share of the CTC it holds, and the special allowance (else the first of Other, Conveyance and House rent allowance that holds an amount) takes the rest.

After the figures appear any head can be typed over (`typed`). With **Keep the CTC fixed while heads are typed over** ticked (`lockCtc`), the rest moves to keep the total; otherwise the CTC follows the heads.

### The first day of the new pay

**From** is picked in the calendar, which opens on the first day of next month by the API's clock. It takes the days the API takes (`payChange.from`):

- from the day after the person's last revision, or after their joining day when there is none (`revision_not_after_last`);
- to their leaving day, when they have one (`revision_after_leaving`), and never further ahead than the planning horizon of Settings › Date rules (`date_beyond_horizon`).

A day in a month already paid is taken; its difference is [arrears](#arrears).

### The breakup and its checks

`POST /admin/payroll/employees/:id/revision/preview` returns the breakup before anything is saved: each head now and new with its change, the gross, the employer's share, the CTC, the take-home (a 30-day month's net by the rules in force), the change in percent, the arrears, and the checks.

| Check (`code`)             | Blocks Accept | Meaning                                                                                                |
| -------------------------- | ------------- | ------------------------------------------------------------------------------------------------------ |
| `not_after_last`           | Yes           | The day is on or before the person's last revision, or their joining day when there is none            |
| `cut_inside_month`         | Yes           | The new gross is lower and the day lies inside a month: a cut starts only on the 1st                   |
| `rise_inside_month`        | No            | The new gross is higher and the day lies inside a month: by this much more is paid than the days give  |
| `rest_below_zero`          | Yes           | The other heads and the employer's share take more than the CTC                                        |
| `decrease_needs_agreement` | Yes           | The CTC goes down and the tick that the employee agreed in writing, or was given notice, is not set    |
| `below_minimum_wage`       | No            | Basic and DA are under the State's minimum wage for the person's skill level on that day, by this much |
| `wages_under_half`         | No            | Basic and DA are under half the pay: this much of the allowances counts as wages                       |

A day inside a month is judged by the gross (`payInsideMonth` in `salary-revision.ts`), since the month is paid whole on the new pay ([which salary a month is paid on](#which-salary-a-month-is-paid-on)). The answer's `insideMonth` holds what the month is paid, what its days would give (the old pay up to the day before, the new one from the day on, over the days the person is on the payroll), and the first days of a month the change may start on instead. The pop-up says them. From 16 October, on ₹20,000 before:

| New pay | October is paid | By days it would be | Result                 |
| ------- | --------------- | ------------------- | ---------------------- |
| ₹22,000 | ₹22,000         | ₹21,032.26          | Accepted: ₹967.74 more |
| ₹18,000 | ₹18,000         | ₹18,967.74          | Refused: ₹967.74 short |

A change from the 1st, or from the person's first day, has no such check. Nor has one that splits the same gross another way.

The minimum wage is the newest of the State's figures starting on or before the revision's day, those of its [notices](#a-minimum-wage-notice) included, at the person's skill level. A person with no skill level, or a State or level with no figure, is not checked.

### Accept

`POST /admin/payroll/employees/:id/revision` works the revision out again and then, in order:

1. Refuses a day the pay can't start on ([the first day of the new pay](#the-first-day-of-the-new-pay)), then a blocking check with `revision_<code>`, for example `revision_decrease_needs_agreement`.
2. Refuses with `revision_arrears_choice_needed` when an extra working day would be topped up and no arrears choice was sent ([extra-day arrears](#extra-days-in-a-rise-dated-back)).
3. Starts the person's salary history, when they have none, with the salary they joined on.
4. Appends the new version (`from`, `structure`, `ctcYearINR`, `reason`, `decrease`, who accepted it and when, the month its arrears go with) and makes it the person's salary.
5. Writes `payroll.salary.revise` to the audit trail with the day, the reason, the change in percent and the CTC before and after.
6. Keeps the revision letter as issued.

The salary, the line in the edit log and the letter are saved together, or none of them. Accept pressed twice, or again after a lost answer, saves one revision ([Saves that add something once](../backend/adds-once.md)).

### Which salary a month is paid on

A run pays a month on the salary in force on the month's **last day**: the latest version dated on or before it. A rise dated inside a month therefore applies to the whole of that month; a cut starts only on the 1st ([the checks](#the-breakup-and-its-checks)).

## Arrears

A revision dated back to a month that is already approved, posted or paid cannot change that month. Its difference is paid once, as arrears, with the next run.

- **In the breakup.** For each month already run from the revision's month on, the new gross for the days paid less the old gross for the same days, both in whole rupees as a run pays them. The breakup names the months, oldest first, and the month the arrears go with: the month after the latest run.
- **In the run.** When the next run is prepared, each earlier month run since the person's first revision is read again: what the salary in force in that month gives for its paid days, less what the month's salary heads paid, less arrears already paid for that month. A month that owes something adds to the arrears; one that owes nothing or less is skipped, so a decrease dated back is never recovered this way.
- **What a month's heads paid** is its gross less its own arrears, its extra-day pay, its Sales commission and the earnings added on its payslip. Pay beside the heads never reduces the arrears.
- **On the payslip.** Arrears are inside the gross, one line naming the months. Their PF wages join the month's PF wages, so PF is worked on them; ESI is worked on them without taking anyone out of ESI.

A revision from 1 November accepted after November's run is approved, for a person paid all 30 days on a gross that goes from ₹22,899 to ₹25,189, shows arrears of ₹2,290 for November, paid with December.

### Extra days in a rise dated back

An extra working day is paid from a day of the salary in force when its month was run, so a rise dated back leaves that day at the old day rate. When Accept finds such a day since the rise's date that was paid as a multiple or a percentage of a day's pay, the pop-up **arrears for extra days** asks first:

| Choice (`arrearsOn`)                                     | Effect                                                                                                            |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **Salary heads only** (`heads`)                          | Extra days stay as they were paid                                                                                 |
| **Salary heads and extra days** (`heads_and_extra_days`) | The next run tops each such day up to a day of the salary in force for its month, on the day's own rule and share |

Nothing is picked when it opens, and **Back** saves nothing. The choice is kept on the version with the name of the person who made it, and is not changed afterwards. A fixed amount never follows the salary and a compensatory day off pays leave, so neither is topped up; a decrease is never asked.

A top-up is the day's figure at the salary in force less what the day paid and anything topped up since, so a day is topped up once. It is paid inside the gross on its own line, **Extra-day arrears**, counted for ESI, professional tax and TDS and never in PF wages.

## Increment cycles

Payroll › Increments revises many people from one day for one reason.

1. Filter the people by **Location**, **Department** and **Joined before**, and set **From** (1 April of the next financial year unless another day is picked, no further ahead than the planning horizon) and **Why**.
2. Pick how the cycle raises pay: **By rating** (a percentage per rating band), **Everyone the same %**, or **Everyone the same amount** (a month). A row's percentage can be typed over.
3. Read each row: the CTC a year now and new, the change a month and its checks. A row with a blocking check stays unselected, as does a person whose last revision is on or after the cycle's day. The page totals the cycle's cost a year for the rows selected.
4. Press **Accept** for the rows selected.

Each row is saved exactly as a single revision would be, with the CTC kept fixed and no agreement ticked, so a decrease is refused on its row. A refused row keeps its refusal and the others go on. The same cycle sent again finds the rows it had saved and saves the others; a row changed in between is told that it was saved the first time. A cycle takes one extra-day arrears choice for all its rows. A cycle holds at most 500 rows. A row may start on a day of its own (`from` on the row) instead of the cycle's.

A **plan** saves the way of raising under a name: its kind (`rating`, `percent` or `amount`), the rating bands, the percentage or the amount. A plan's id is made from its name, so saving the same name again replaces it. The save names the copy of the plan the page has (`expectedUpdatedAt`, null for a new name) and is refused when someone else has saved that name since (`stale_revision`); what is on screen stays.

## A minimum-wage notice

A State often publishes its new minimum wages after the day they start on, when that month is already paid. A version of the payroll rules can't start there, so the notice stands on its own beside the versions. **Add a minimum-wage notice** on Settings › Payroll rules (`accounts.lock` together with `payroll.index`) takes the State, the day the notice is dated (to today), **Pay it from**, its number, and the least basic and DA a month for each skill level. A level left empty keeps the figure in force.

Before anything is saved, the window lists everyone in that State whose basic and DA are below the new least pay, with the raise that reaches it and what the months already paid owe:

| Person                                                      | What the window says                                                                              |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| On the payroll                                              | The raise from the notice's day. The difference of the months already paid goes with the next pay |
| Joined, or given a pay change, on or after the notice's day | The raise from the day after it. The days before it, in months already paid, are owed by hand     |
| Left before the next pay                                    | No raise. What the months already paid owe is to be paid by hand, with the day they left          |
| No skill level                                              | Named, not compared                                                                               |

**Save** keeps the notice and writes `payroll.wage_notice.save` to the audit trail. It raises nobody and posts nothing. When somebody can be raised, Payroll › Increments opens filled in from the notice: these people, each with their new heads and their own day, and the notice as the reason. Accepting them is an ordinary cycle, so the months already paid keep their payslips and their entries, and the difference is [arrears](#arrears) of the next run.

For example, a notice dated 20 February 2027 raises the least pay from ₹10,000 to ₹10,400 from 1 January, and January is paid. A person on ₹10,000 is raised to ₹10,400 from 1 January; February's pay holds ₹400 of arrears for January. A person who left on 10 January was paid ₹3,226 for 10 of 31 days and is owed ₹3,355: ₹129, paid by hand.

One notice stands for a State and a starting day: saving another for the same day replaces it, which the window says first, and the audit trail keeps both. A notice counts until the State's next one, and is laid into every rules version saved before it; a version saved after it is a copy that holds it already. The raise is added to Basic.

## Keeping a payslip's edits as the salary

When a published run holds edited payslips, the run page asks whether to keep the new figures from next month. Yes saves a revision from the first day of the next month, by heads, for each person ([Payroll runs and payslips](./payroll-runs-and-payslips.md#keeping-the-figures-for-next-month)).

## Revision letters

Accepting a revision keeps its letter as issued (`issuedDocuments`): the format in use that day, with its paper and blocks, and the letter's data: the person, their location, each head a month before and after, and the CTC. **Revision letter** on the employee's row lists the letters, newest first, with the day issued and the format's name. A letter prints from what was kept, so a format changed since never changes a letter already given. A revision from before letters were kept prints on the format in use.

The letter is the document **Salary revision letter** in Settings › Document formats, group Payroll ([Document formats](../admin/document-formats.md)).

## Advances and loans

Payroll › Advances and loans lists everyone who was given an advance, with what is left and the monthly recovery; a row opens the person's schedule.

**Give an advance** (`payroll.post`) takes the amount, the day given, the cash or bank ledger it is **Paid from**, the amount **Recovered each month** and a note. In one transaction it:

1. Posts a payment voucher on the day given: Staff advance Dr, the cash or bank ledger Cr, at the person's location (key `payrollAdvance:<id>`).
2. Keeps the advance (`payrollAdvances`).
3. Adds the amount to what the person owes (`advanceDueINR`) and sets the monthly recovery (`advancePerMonthINR`).

A person whose last day is behind them is refused (`employee_has_left`); someone working their notice can still be given one. The ledger paid from must be a bank or overdraft account or cash in hand (`pay_from_cash_or_bank`), and the day given is one from the joining day (`date_before_event`) to today in India (`paid_in_future`); a joining date only guessed limits nothing. As with every payment here, somebody without the Post vouchers permission (`accounts.post`) may date it back only as many days as the date rules give staff, and the refusal (`date_past_role_limit`) names who may enter an older one. Books without a Staff advance ledger refuse with `books_not_set_up`. Each is checked before anything is posted.

An advance in cash leaves a cash box at a location the giver works at (`location_out_of_scope`), and counts with the person's other cash of the day: above the income-tax limit it is given only with an answer, which the advance keeps ([Cash paid to one person](../accounts/cash.md#cash-paid-to-one-person)).

The person is saved over the version the form read, inside the payment's transaction. A second press of the same form finds the version moved on and gives nothing (`employee_changed`, 409); of two presses at the same moment one advance stands and the other's payment is rolled back with that refusal.

#### Undoing an advance

An advance given by mistake is undone on the person's page of Payroll › Advances and loans: the **Undo** icon beside it (`payroll.post`) asks for a reason. In one transaction (`PayrollAdvancesService.undo`):

1. Its payment voucher is reversed on today's date, or the day asked (key `payrollAdvance:<id>:undo`). A voucher already reversed is not reversed again.
2. The advance is marked `undone`, with the reason, the day, who did it and the reversal.
3. Its amount comes off what the person owes. When it was the latest advance and the monthly recovery is still the one it set, the recovery goes back to what it was before (`perMonth`, kept on the advance).

For example, ₹12,000 is given from HDFC on 1 December at ₹2,000 a month and undone the next day: Staff advance and what the person owes are both nil, and HDFC holds the ₹12,000 again. The person's page keeps the advance as a line with its reason, and the schedule, the list of advances and the day's limit on cash to one person leave it out.

An advance is undone whole. It is refused when:

- part of it has come back, through a payroll or received back (`advance_undo_taken_back`, with the amount). What is left is then taken off **Advance still owed** on the employee's record and by a journal in the books;
- an approved run is about to take it (`employee_advance_in_run`);
- its payment is matched to a bank line, or was made from a cash box on a day whose cash sheet is closed (`undo_bank_matched`, `undo_cash_sheet_closed`);
- it comes from a cash shortage or from money paid over (`advance_undo_not_given`).

A second press answers with the one undo; of two at the same moment one is made and both answer with it. The voucher itself is not edited or reversed on Accounts › Vouchers (`voucher_posted_by_document`): its page links here.

#### Recovery, schedule and shortages

**Recovery.** Each run asks for the monthly amount, or what is left if less. The run of the month a person leaves asks for everything still owed. It takes what fits under the deduction limit of the payroll rules after PF, ESI, professional tax and TDS, rounded down to the whole rupee. Posting the run credits Staff advance and takes the recovered amount off what the person owes.

One amount is recovered by one run. A month's run is asked for what is due less what every approved run and every earlier month's draft already ask for (`advanceAskedElsewhere` in `packages/core-domain/src/payroll/payroll-statutory.ts`). Approve reads the other approved runs and each person in its own transaction and saves each person's record over the version read, so of two months approved at the same moment one takes the advance; a run that takes more than is due is refused (`payroll_advance_over`). Until that run is posted, the amount due can't be lowered below what it takes: not on the employee's record, nor by receiving it back or writing it off (`employee_advance_in_run`, which names the month).

**The schedule** (`GET /admin/payroll/advances/:employeeId`) lists each month from the first advance: what was given, what was recovered and what is left. A month with a posted run shows the actual recovery (`payroll`); later months show the monthly amount as `planned`, until nothing is left or for five years at most, or until the month the person leaves. A payslip names the recovery as "Advance recovery (2 of 6)".

**A cash shortage.** When a cash box is short and the difference is recovered from a staff member ([Cash](../accounts/cash.md)), the amount is kept here as an advance in their name. Recovered through payroll, it is asked for by the month, at the monthly amount already agreed, or all of it when there is none. Repaid in cash, it is kept apart (`repayInCashINR`): no payroll takes it, the person's schedule says how much is to be repaid so, and **Receive back or write off** settles it.

### Money paid over for a month already run

A month already run is never worked out again. When a joining or leaving day is entered after a month was posted, the person may have been paid for days they were not employed.

Payroll › Advances and loans has a second tab, **Paid over**, that lists them: the person, the month, the days paid and the days employed, the net paid and what is recorded for recovery.

- **Record for recovery** (`payroll.post`) on a row with nothing recorded takes the amount paid over, what each later month recovers, and a note. The form opens on the month's net pay for the days paid beyond the days employed, to the whole rupee; the real figure is typed over it. For someone who has left there is no monthly recovery to set.
- **Receive back or write off** (`payroll.post`) appears here and on the person's own schedule for someone who has left and still owes, whether it was an advance or money paid over, and on the schedule of someone on the roll with a cash shortage to repay in cash: **Received back** with the day and the cash or bank account it came into, or **Written off**, each with its reason.

| Route                                                 | Permission      | What it does                                                                                                                                                                             |
| ----------------------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/payroll/overpayments`                     | `payroll.index` | Everyone a posted or paid run paid for more days than they were employed, newest month first: days paid and employed, the month's net, gross and TDS, what is already recorded           |
| `POST /admin/payroll/overpayments/:month/:employeeId` | `payroll.post`  | Records the money once, at most the month's net pay: Staff advance Dr, Salaries and wages Cr on the day recorded, at the location the run paid the person. Later runs recover it monthly |
| `POST /admin/payroll/overpayments/settle/:employeeId` | `payroll.post`  | For someone who has left, or a cash shortage to be repaid in cash: received back into a bank or cash ledger, or written off with its reason to **Salary overpaid, written off**          |

Someone still on the roll repays everything else through the payroll (`payroll_overpayment_on_roll`). A settlement is never more than is owed (`payroll_overpayment_over_due`), and its day is one from the day the money was given (`date_before_event`) to today in India (`paid_in_future`): money can't come back before it went out. What has come back clears the oldest advance first, so with several advances it is the day of the oldest one still owed (`oldestOpenAdvanceDay` in `packages/core-domain/src/payroll/staff-advance.ts`). The month's gross and TDS are listed as the run posted them, for the accountant to decide any revision of the TDS return.

## API

Every route is under `/admin/payroll`, admin audience, not tied to a location.

| Method | Path                                    | Permission                       | What it does                                                                                                      |
| ------ | --------------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| GET    | `/employees`                            | `payroll.index`                  | Everyone, personal numbers masked unless the reader may see them                                                  |
| GET    | `/employees/logins`                     | `payroll.edit`                   | The logins an employee can be linked to, each with the employee it is linked to already (`EmployeeLoginChoice`)   |
| POST   | `/employees`                            | `payroll.edit`                   | Add an employee (`EmployeeWrite`)                                                                                 |
| PUT    | `/employees/:id`                        | `payroll.edit`                   | Change an employee (`EmployeeEdit`, with `version`)                                                               |
| GET    | `/opening-pay`                          | `payroll.index`                  | The months before the books start, and what is brought in beside the opening balances                             |
| GET    | `/structures`                           | `payroll.index`                  | Salary structures                                                                                                 |
| POST   | `/structures/preview`                   | `payroll.index`                  | What a structure gives on a pay, or on a yearly CTC (`ctc: true`, with `pfOn` and `esiOn` for one person's ticks) |
| POST   | `/structures`                           | `payroll.edit`                   | Add a structure                                                                                                   |
| PUT    | `/structures/:id`                       | `payroll.edit`                   | Change a structure (with `version`)                                                                               |
| POST   | `/employees/:id/revision/preview`       | `payroll.edit`                   | Work a revision out                                                                                               |
| POST   | `/employees/:id/revision`               | `payroll.edit`                   | Accept a revision                                                                                                 |
| GET    | `/employees/:id/revision/letters`       | `payroll.index`                  | The letters issued to a person                                                                                    |
| GET    | `/employees/:id/revision/letter/:from`  | `payroll.index`                  | The letter of the revision from a day, as a PDF                                                                   |
| GET    | `/increment-plans`                      | `payroll.index`                  | Saved plans                                                                                                       |
| PUT    | `/increment-plans`                      | `payroll.edit`                   | Save a plan by its name                                                                                           |
| DELETE | `/increment-plans/:id`                  | `payroll.edit`                   | Remove a plan                                                                                                     |
| POST   | `/increments/preview`                   | `payroll.edit`                   | Work a cycle's rows out                                                                                           |
| POST   | `/increments/accept`                    | `payroll.edit`                   | Accept a cycle's rows; answers each row saved or refused                                                          |
| POST   | `/wage-notices/preview`                 | `accounts.lock`, `payroll.index` | Who is below a State's new minimum wages, before the notice is saved                                              |
| POST   | `/wage-notices`                         | `accounts.lock`, `payroll.index` | Save a State's minimum-wage notice (`WageNoticeWrite`)                                                            |
| GET    | `/wage-notices/:id`                     | `payroll.index`                  | A saved notice, and who is still below it                                                                         |
| GET    | `/advances`, `/advances/:employeeId`    | `payroll.index`                  | Everyone's schedules, or one person's                                                                             |
| POST   | `/advances/:employeeId`                 | `payroll.post`                   | Give an advance                                                                                                   |
| POST   | `/advances/:employeeId/:advanceId/undo` | `payroll.post`                   | Undo an advance given by mistake (`DocumentUndo`: a reason, and the day when not today)                           |

The overpayment routes are in the table above.

## Refusals

| Code                                                                                          | Meaning                                                                                                           |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `employee_not_found` (404)                                                                    | No such employee                                                                                                  |
| `employee_changed` (409)                                                                      | Someone saved the employee since it was read                                                                      |
| `employee_pay_by_revision`                                                                    | A month (named) is approved on the person's latest pay change: only **Revise pay** changes the pay                |
| `employee_state_unknown`                                                                      | The work location is not listed and the person has no State kept                                                  |
| `payroll_pii_key_missing`                                                                     | Aadhaar or a bank account was sent and the server has no payroll key                                              |
| `pan_shape`, `aadhaar_shape`                                                                  | The number has the wrong shape                                                                                    |
| `salary_template_not_found` (404), `salary_template_changed` (409)                            | The structure is gone, or was saved by someone else                                                               |
| `structure_head_twice`, `structure_rest_twice`, `structure_over_100`                          | The structure's lines break a rule                                                                                |
| `revision_cut_inside_month`, `employee_cut_inside_month`                                      | A cut would start inside a month: by a revision, or by typing over a change that starts there                     |
| `revision_not_after_last`, `revision_rest_below_zero`, `revision_decrease_needs_agreement`    | A blocking check of the revision                                                                                  |
| `revision_after_leaving`, `date_beyond_horizon`                                               | The new pay starts after the person's leaving day, or further ahead than the planning horizon                     |
| `revision_arrears_choice_needed`                                                              | An extra day would be topped up and no choice was sent                                                            |
| `revision_letter_not_found` (404)                                                             | No revision is saved from that day                                                                                |
| `increment_rating_twice`                                                                      | A plan names a rating twice                                                                                       |
| `wage_notice_state_missing`, `wage_notice_needs_a_level`                                      | No payroll rules hold the notice's State, or the notice gives no figure                                           |
| `wage_notice_not_found` (404)                                                                 | No such notice                                                                                                    |
| `opening_pay_before_books_only`, `opening_pay_not_employed`, `opening_pay_month_run`          | Earlier pay names a month from the books start on, one the person was not employed in, or one a payroll here pays |
| `opening_pay_settled` (400)                                                                   | A payroll of that year is approved, and the person saving may not lock the books                                  |
| `employee_has_left`                                                                           | An advance for someone who has left                                                                               |
| `employee_advance_in_run`                                                                     | Less advance would be left due than an approved payroll takes when it is posted                                   |
| `advance_not_found` (404)                                                                     | The person has no such advance                                                                                    |
| `advance_undo_taken_back`, `advance_undo_not_given`                                           | Part of the advance has come back, or it was not given from cash or bank                                          |
| `books_not_set_up`                                                                            | The chart has no Staff advance ledger                                                                             |
| `payroll_overpayment_not_found` (404), `payroll_overpayment_recorded` (409)                   | The person was not paid over that month, or it is already recorded                                                |
| `payroll_overpayment_over_net`, `payroll_overpayment_over_due`, `payroll_overpayment_on_roll` | The amount is above the month's net or what is owed, or the person is still on the roll                           |
| `cash_move_needs_bank`                                                                        | A settlement names a ledger that is neither bank nor cash                                                         |
| `pay_from_cash_or_bank`                                                                       | An advance names a ledger that is neither bank nor cash                                                           |
| `paid_in_future`, `date_before_event`, `date_past_role_limit`                                 | An advance before the joining day, a settlement before the advance, either after today or too far back            |
| `employee_login_taken` (409)                                                                  | The login is already linked to another employee                                                                   |

## How to extend it

- **A field on the employee**: add it to `EmployeeWrite` in `packages/contracts/src/payroll.ts`; the stored document and the form follow the contract. A number that must be sealed is added to the sealing in `MongoEmployeeRepository`, never stored plain.
- **A salary head**: the six heads are a closed list (`SalaryHead`, `SALARY_HEADS`, `SalaryStructure`); the pay rules, the payslip and the posting all read them by name, so a head is added in all of those together.
- **A way to revise**: add it to `RevisionWay` in the contract and in `salary-revision.ts`, and give `revisedCtc` its arithmetic; the breakup, the checks and Accept need no change.
- **A check on a revision**: add its code to `SalaryRevisionPreview.checks`, work it out in `SalaryRevisionsService.working`, and add its words (`rev_check_<code>`, and `payroll_problem_revision_<code>` when it blocks) in both languages.

## Limitations

- An advance carries no interest and has no end date of its own; a leaver's balance stays due until it is received back or written off.
- There is no final-settlement run: leave encashment, notice pay and gratuity are not worked out, so nothing is set against them.

## Related pages

- [Payroll and attendance](./overview.md)
- [Payroll runs and payslips](./payroll-runs-and-payslips.md)
- [Payroll rules](../accounts/payroll-rules.md): minimum wages, the deduction limit and the wage heads
- [Locations](../admin/locations.md): the work location that gives a person their State and named shifts
- [Document formats](../admin/document-formats.md)
