---
title: Payroll rules
description: Dated versions of the payroll rules, with professional tax and the labour welfare fund kept per State and applied by each employee's work location.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2026-12-23'
search_keywords: leave form ask for leave apply leave for someone half day leave balance withdraw request attendance calendar organisation calendar my calendar week roster day timeline quarter year season payroll rules version professional tax labour welfare fund state slab half-yearly yearly due day work location statutory returns women slabs february exemption actual pay starting set
source_of_truth:
    - packages/contracts/src/payroll.ts
    - packages/core-domain/src/payroll
    - packages/contracts/src/leave-requests.ts
    - apps/api/src/payroll
    - apps/admin/src/app/features/payroll
---

# Payroll rules

Settings › Payroll rules holds the rules as dated versions. A month uses the version in force on its last day, so a
change in the law is a new version from the day it applies and never alters a month already approved. A new version
can't start on or before a month whose payroll is approved, posted or paid. The built-in version stands only until
the company's own first version starts; a month before every version uses the built-in rules as they stood on its
day (the same figures back to April 2025, with the bonus law of that day).

The payroll area as a whole, from a day's attendance to the paid payslip and the filed return, is described under
[Payroll and attendance](../payroll/overview.md).

Payroll is run for the whole company, so its routes are not tied to a location: reading asks `payroll.index`;
employees, salary structures, the month's payroll sheet, preparing a run, payslip edits, pay revisions and increments
ask `payroll.edit`; a run's steps, paying bonus, advances, overpayments and marking a statutory return filed or paid
ask `payroll.post`, and the Approve step also `payroll.approve` (`payroll_approver_only`); saving a rules version
asks `accounts.lock`. Attendance follows the person's locations through
[the place guard](../backend/security-and-identity.md): the grid, the calendars and the lock need a location the person
works at, and a day, a leave request or a penalty is changed only for an employee of such a location.

## For everyone

PF and EPS (rates and wage ceiling), ESI (rates and gross limit), EPF administration charges and EDLI, the
headcounts at which PF, ESI, bonus and gratuity apply, the gratuity working, the most that may be deducted from a
month's pay, and the PF and ESI due days.

## The Feature switches

Payroll follows Settings › Features. A scheme whose switch is off (Provident fund, ESI, Bonus,
Gratuity, Labour welfare fund) is neither deducted, provided nor posted: the run takes no PF or ESI from anyone and
no admin charges or EDLI, no welfare fund, and provides no bonus or gratuity; the income tax worked both ways counts
no PF under 80C; a salary revision's breakup and a CTC template's split count no employer PF, ESI or gratuity.
Payroll → Employees' schemes table reads "Switched off" for such a scheme. When the law applies a switched-off scheme
that month (its headcount reached, or the welfare fund due for someone on the run), the run names it in a warning
beside "State rules missing" (`schemesOff` on the run); the run can still be approved. Professional tax has no
switch. Until the switches are saved, every scheme counts as off.

## Income tax on salary

Each version holds the income-tax rules too (`incomeTax`; a version that holds none uses the built-in 2026-27 rules):
the new regime's slabs, standard deduction and the 87A limit (no tax up to it; above it never more tax than the
income over it), the old regime's slabs for below 60, 60 to 79 and 80 and over, its standard deduction and rebate,
cess, surcharge steps for each regime (with marginal relief), the 80C, 80D and home loan interest limits, and the
month from which only declarations with proof count.

Each employee is on the new regime unless their declaration for the year chooses the old one (Payroll › Employees ›
Income tax). The run works out the year: what the earlier runs of the year paid, this month, and a full month for
each month left (to March, or to the month they leave), with any salary and TDS from before these books or an
earlier employer. Under the old regime it takes off the exempt rent allowance (the least of the three tests), the
standard deduction, professional tax, and 80C (own PF included), 80D and home loan interest within their limits. The
month's TDS is the year's tax less what was deducted, spread over the months left with this one. The row keeps the
working (`tax`), and `GET /admin/payroll/employees/:id/income-tax/:month` shows the year both ways without switching
the regime.

Three parts of a version's income tax are optional, and a version without them uses the built-in figures:

- **Health insurance, section 126 (formerly 80D)** (`health126`): the family's limit (self, spouse, children) and the
  parents', each higher when someone in the group is 60 or over, and preventive check-ups within those, held to their
  own cap across both groups. An employee declares the family's premium and check-ups, the parents' premium and
  check-ups, whether the spouse or a parent is 60 or over (the employee's own age comes from the date of birth), and
  an uninsured senior parent's medical bills; the parents' group has its own proof. A declaration without these
  has only the family's figure (`s80dINR`).
- **Rounding** (`rounding`): taxable income and the tax to the nearest ₹10 (`ten`, section 516, the default) or to
  the rupee.
- **Rent cities** (`rentCities`): where rent counts at 50% of basic and DA, filled with the eight cities of the
  Income-tax Rules 2026 and edited on the version. An employee's declaration names the city (`rentCity`, blank for
  another city, 40%); a declaration that holds only the yes/no (`metroCity`) keeps it.

## Statutory bonus

Each version holds the Payment of Bonus Act's figures too (`bonus`): the year's rate (8.33% to 20%), the most a month
counts as bonus wages (₹7,000 or the State's minimum wage, the higher, as entered), the basic and DA up to which a
person is covered (₹21,000 a month), the least bonus a year (₹100), and whether it is provided each month. Once the
headcount reaches the bonus figure, each run keeps each covered person's bonus wages (basic and DA earned, at most the
ceiling for the days paid) and, provided monthly, posts Bonus to Bonus payable. Payroll › Payroll runs shows the year:
what was provided and what the Act asks; Pay bonus (`POST /admin/payroll/bonus/:year/pay`) pays it once from a bank,
the provision coming off the payable and any difference to the year's bonus expense.

All four Labour Codes took effect on 21 Nov 2025, and the Code on Wages 2019 (Chapter IV) replaced the Payment of
Bonus Act. A version's bonus therefore also names its law (`law`), what bonus wages are (`wageBasis`: `code`, the
Code's wages, or `basic_da`) and the days worked in the year to qualify (`minDays`, 30). A version that doesn't set
them follows its date: the Code and its wages from 21 Nov 2025, the Act and basic and DA before.

The Code's wages are the pay heads listed in `wageHeads` (basic, DA, the special allowance and other allowances when
the version keeps no list; rent allowance and conveyance are left out), and when the heads left out come to more
than half the pay, the excess counts too. Bonus uses that list. PF uses it only when `pfUsesCodeWages` is switched
on (it can raise PF wages a good deal); otherwise PF stays on basic and DA, raised to half the pay.

## Per State

Professional tax and the labour welfare fund are State laws, so each version keeps a set per State
(`states`). Nothing about a particular State is written into the code: every figure is entered from the State's
notification, by the admin or the CA.

| Field                                                            | What it holds                                                                                                                                               |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ptFrequency`                                                    | `monthly`, `half_yearly`, `yearly`, or `none` for a State without professional tax                                                                          |
| `ptSlabs`                                                        | Salary up to, and the tax; the last slab is open. Monthly: on the month's salary; half-yearly or yearly: on the period's (this month's times six or twelve) |
| `ptMonths`                                                       | The months a half-yearly or yearly tax is deducted in                                                                                                       |
| `ptDueDay`                                                       | Day of the next month the tax is paid by                                                                                                                    |
| `ptSlabs[].otherMonth`                                           | The one month a slab charges another amount in (Maharashtra's and Karnataka's ₹300 in February)                                                             |
| `ptWomenSlabs`                                                   | Separate slabs for women, when the State has them; employees with gender "woman" are taxed on them                                                          |
| `ptBasis`                                                        | Half-yearly or yearly: `actual` (the period's actual pay, deducted in its month or on leaving) or `projected` (this month's times six or twelve)            |
| `ptExemptFromAge`, `ptExemptDisability`                          | The age from which the State stops the tax, and whether a disability of 40% or more frees a person                                                          |
| `lwfEmployeePaise`, `lwfEmployerPaise`, `lwfMonths`, `lwfDueDay` | The welfare fund's shares, the months it is due in, and its day                                                                                             |

No State is assumed in code. A version that holds company-wide professional tax and welfare fund figures and no
States reads them as the set of the company's home State: the State of the shop's GSTIN (Settings › Shop details). Until a GSTIN is saved such a version lists no States, and a run waits for each
person's State to be added. The built-in rules carry West Bengal's set as State-keyed data
(`PAYROLL_STATES_2026`, beside the professional tax starting sets in `packages/core-domain/src/payroll/pt-starting-sets.ts`); a person working in any other State
waits for that State's set. A field a version doesn't hold reads as absent: everyone on `ptSlabs`, no differing month,
the projected basis, no exemption.

A State's set is refused on saving when one person could pay more in a year under it than RS-LIMITS'
`professional_tax_year_cap` for the version's first day (₹2,500, Article 276(2) of the Constitution); with that rule
not installed, saving is refused (`pt_year_cap_not_installed`) rather than a cap guessed. The editor shows the year's
most as it is typed. "Add a State" can start from a starting set kept
as data in `packages/core-domain/src/payroll/pt-starting-sets.ts` (West Bengal, Maharashtra, Karnataka, and Tamil
Nadu's half-yearly shape without slabs); once added, the set is the version's own and is edited like any other.

Employees carry three fields only these rules read: `gender`, `disability` and `ptExemptReason` (not charged for
another reason the State exempts, with the reason kept for the return). Age comes from the date of birth, on the
month's last day, an age being reached the day before the birthday.

## Leave

Each State's set holds its leave types (`leaveTypes`): a short code (EL, CL, SL), a name, paid in full, at half pay or
unpaid, and ordered rules, the first whose condition (designation or department) matches the person applying. A
rule sets the type's own year (any start month and length, or from each person's joining day), how it is credited
(at the year's start, monthly, one day for every n days worked, on request, or not at all), days worked before any
credit, how joiners are prorated, rounding, how much carries forward and what happens above it (encashed or lapsed),
how long each credit stays valid, encashment on leaving or on request, and how the leave is taken (half days,
notice, weekly offs counted between, going below nothing). The starting sets are State-keyed data
(`LEAVE_STARTING_SETS` in `packages/core-domain/src/payroll/leave.ts`, which holds West Bengal's), marked for the CA's
review; a State with a set offers it while it has no leave types, any other State starts empty. An employee added mid-year carries their
opening leave per type: carried from before the type's year (shut for someone who joined in it), credited so far
(worked out, editable) and taken so far, as on the day they were added.

## Attendance

Each person marks their own day in and out from their phone (Payroll › My attendance, the server's time); a
shop-floor login holds the seeded Staff role (`attendance.use` only). The store's shift (Payroll rules › Store
shifts: start, end, hours of a full day, grace, weekly offs; 10:00–19:00, 8 hours, Sundays off until set) decides
present, half day or absent and the minutes late. Each State's holidays (Payroll rules › Holidays) are paid and never
use leave. Payroll › Attendance shows a store's month for those in charge of it; someone with `attendance.edit`
changes a day at once, a manager's change waits for approval (`attendance.approve`, never by the one who asked).
Lock the month counts each person's month from the days (weekly offs and holidays paid, days nobody marked absent)
into the rows the payroll run reads; a locked month changes only by someone who may edit, while its run is a draft.

The month grid pins each person's name (and staff code) on the left while the days scroll sideways; each day shows
its number over its weekday. A day reads as its status letter in a coloured pill (the legend under the grid explains
each): **C** a closure by the company, **WO** a weekly off or an extra working day not worked, **·** a past day nobody
marked, a blank pill a day still to come, and **—** a day before the person joined or after they left. A month still
running is counted so far: days after today are upcoming, never unmarked, and today stays open until someone marks it
(`GET /admin/attendance/grid` returns `today`).

The lock is one for the whole company's month, so the grid also returns `lockBlockers`: for every location, the past
days nobody answered, the days still to come with no answer, the changes waiting and the incomplete days, exactly what
`POST /admin/attendance/lock/:month` refuses on (a location outside the user's charge is counted without its name).
**Lock the month** is offered only when every location is clear; otherwise the page names the other locations still
holding it, in the stores list's order (by name), each with a link to its month, and says when the month can be locked. A refusal shows its own words once.

Apply leave for someone and My attendance's Ask for leave open the leave forms (see Leave forms below).

**Who sees the page.** Payroll › Attendance opens for those in charge of a store (`attendance.index`, who also ask for
changes and apply leave) and, read only, for those with `attendance.export`, as an accountant has it for payroll: the
month, its calendar, its penalties and the Export menu, with no day opening, no Apply leave, no corrections and no
lock. The month, the store list, the calendar and the penalties take either code (`GET /admin/attendance/grid`,
`/stores`, `/calendar`, `/penalties`); every change keeps its own. Anyone else gets one line saying they don't have
access, and the page asks the API nothing.

**One line at every width.** The title row holds the title, the month's state and, for someone who may edit, Upload from
the biometric machine (its fingerprint alone) and Lock the month. Under it one toolbar: the month, the store, the report
list, Days · Calendar · Penalties, then Export (its icon alone) and Apply leave. When the window is too narrow, parts give
way one at a time, never wrapping: Apply leave, then Export, then the report list fold into a **More** button at the
row's end, each under its own heading (Export keeps CSV, Excel and PDF); Days · Calendar · Penalties becomes one button
showing the current choice; then the store folds, and on a phone the month shows its short name ("Nov 2026"); the month
never folds. On the title row Lock the month first shows its lock alone (named on hover), then the state its first word
("Open"), then both month actions move to the top of More. My attendance has its own toolbar: the month (its days list
shows the month picked) on the left, Ask for leave and My days on the right, which fold into More on a phone. Menus mark
the current choice.

### The month's payroll sheet: days employed and the leave record

A month's payroll sheet (`GET /admin/payroll/attendance/:month`) with nothing saved starts each person on the roll
from their days employed and the leave record: the days between joining and leaving inside the month; leave
without pay and days set absent (or half) not paid; paid leave counted as paid days and shown as leave
(`leaveTaken`, the types in the note); weekly offs and holidays from the month's payroll rules paid; a day nobody
marked counted as worked, since the sheet is a starting figure (the daily lock above still refuses an unanswered day).
With no daily attendance kept, the start is the days employed alone. It is never full days for someone who joined or
left inside the month.

Saving refuses paid days above the days the person was employed that month, or an extra working day outside them
(`attendance_days_outside_employment`, naming the row in `rows.<n>.paidDays` with the days employed and the joining
and leaving dates as `params`). Locking the sheet answers with `leaveDifferences`: each row whose paid days or leave
differ from what the leave record gives, for a check before the run (never kept with the month). Saving the sheet
asks `payroll.edit`. A locked sheet is put right only by someone who also holds `attendance.edit` (`attendance_locked`),
while the month has no run or its run is a draft (`attendance_run_not_draft` after that), and stays locked, as a locked
month's days do.

The run checks the locked days again against the employees' dates when it is prepared, since a leaving date is often
entered after the month was locked: anyone paid beyond their days employed is listed in `paidBeyondEmployment`, and
approval is refused (`payroll_paid_beyond_employment`) until the month is put right and the run prepared again.

### Months already run: money paid over

A month already run is never worked out again. `GET /admin/payroll/overpayments` (`payroll.index`) lists everyone a
posted or paid run paid for more days than they were employed, newest month first, with the days paid and employed,
the net pay, and the month's gross and TDS as Form 16 and the 24Q show them, for the CA to decide any revision of the
24Q and the year's TDS. `POST /admin/payroll/overpayments/:month/:employeeId` (`payroll.post`; `OverpaymentRecord`:
the amount, at most the month's net pay, the monthly recovery, a note and the person's version) books it once, on the
day recorded: Staff advances Dr, Salaries and wages Cr, at the location the run paid the person. The payroll then
recovers it month by month as it recovers an advance, within the payroll rules' deduction limit (`maxDeductionPct`,
the Code on Wages' cap kept in each dated version). Someone who has left is paid no later run: what they owe stays due
from them, and `POST /admin/payroll/overpayments/settle/:employeeId` (`OverpaymentSettle`) records it received back
into a bank or cash ledger, or written off with its reason to **Salary overpaid, written off** (made at first use).
Someone still on the roll repays through the payroll instead (`payroll_overpayment_on_roll`); a settlement is never
more than is owed (`payroll_overpayment_over_due`). No final-settlement run nets the overpayment against a
leaver's dues (see Limitations).

## Attendance calendars

Two calendars read the same days the grid reads, each day decided the same way by `calendarDayOf` in core
(`packages/core-domain/src/payroll/attendance-calendars.ts`): not employed outside the person's days on the roll; their
own record (late by its minutes, left early once they marked out more than the grace before the shift's end, a half
day, leave by type, in without a mark out still at work today); else a closure, a holiday, a weekly off (an extra
working day not worked is the person's day off); else still to come (today, until the shift and its grace have begun),
or no answer yet. Every kind of day has its own colour or pattern: green present, an amber edge for late or left
early, amber half day, red absent, hatching for not marked and for leave asked (in its type's colour), casual leave
cyan, sick purple, earned blue, comp-off pink, leave without pay brown, grey weekly off, pale blue holiday, lavender
closure, light green extra day, a ring on today, faded days to come, grey "not employed", a small lock on a locked
month and a "?" badge where a change waits. Each legend chip turns its kind off and on.

**The organisation calendar** is Payroll › Attendance › Calendar. Its header (two tool rows, one line each): Locations
as chips (All, or any stores in the user's charge), Team, Find a person (the theme's select2; a person opens their own
calendar), then Day · Week · Month · Quarter · Year · Custom (the admin's period picker, two months), ‹ Today ›, the
dates, and the festival season (Settings › Insights › Seasons; the season the dates fall in until one is picked, every
season for a year). It opens at the toolbar's month and moves it.

- **Month:** each day's people in of those expected with a bar, leave pills by type, absences, days with no answer,
  holidays, closures and extra working days by store, the season as an orange band; for those who may read Insights,
  the day's sales as a small bar in its corner (`GET /admin/insights/sales/calendar`), with a warning mark on a busy
  day short of staff. The **This month** panel: the present rate, leave days by type, days not marked, the month's
  extra days (who worked, what they pay), closures and holidays, and the lock with the run's state.
- **A day clicked** opens its panel from the right: every store, not marked first, with Mark, Apply leave and Change
  as icons, and Mark everyone present and Closed by the company when nobody at a store has an answer. A day off offers
  Open as an extra working day; a closure or extra day offers taking its mark off.
- **Week:** each store's roster, the person column fixed while the days scroll sideways, each day's mark with in and out
  times, leave, today and the shifts to come, and the store's line ("In 5 / 6", "6 on the roster").
- **Day:** a timeline 09:00–21:00 (wider for longer shifts): each shift a bar, the mark in a tick, the time worked so
  far, the minutes late after the grace striped, the red line now; not marked rows first in light red.
- **Quarter** and **Year** (the financial year): small months, a dot per day by the share who came in, or (Year) by
  the share on leave; holidays, closures, weekly offs, today and days to come; under each month's name its own festival
  season, whichever season is picked; each month's payroll run under it in the quarter. A dot or a small month opens the
  month.
- **Custom:** the month's look over any range picked.

`GET /admin/attendance/calendars/org?from&to&locationIds&department` returns each day counted across the stores picked
(all in the user's charge when none; one outside them is refused), the teams and people there, the leave types, the
seasons and each month's lock and run (`attendance.index` or `attendance.export`). A day's buttons ask the attendance
page, which moves to that store and month and opens its own pop-ups.

**Each person's calendar** is My attendance's month (My calendar) and the Calendar of Employees › a person (the row's
calendar icon; `/payroll/employees/:id/calendar`, with the person's header, Apply leave, Ask for a change and the tabs
Details, Calendar, Pay and payslips, Leave). Month: every kind of day with its times, leave type, what waits on it and
holiday names; the side panel: leave this leave year as Taken · Waiting · Left by type (comp-off days earned on extra
days are leave given, not taken), the month's summary and its payslip (for the person and those with `payroll.index`),
the holidays ahead. Year: twelve small months by status, each month's payslip state, the pay revision marked. On the
employee's page, the days picked show over the month ("3 days picked · 14–16 Dec") with **Apply leave for these days**,
which opens the leave panel filled in; Ask for a change opens the attendance page's day pop-up. Left in the side panel
is what may still be asked: the year's balance less what already waits, so Taken, Waiting and Left add up to the year's
leave, as the leave forms show it. On a phone My calendar is
compact; a day opens a sheet with its status, what waits (and who answers it), and the buttons to ask for a change to a
past day, withdraw what waits, or ask for leave on that day. In dark mode the day's panel, this sheet and the leave
panel take the admin's dark card colours, with the people still to answer in a dark amber. On My attendance, My days
opens its list of the month's days under the two cards, above the calendar.

`GET /admin/attendance/calendars/person/:employeeId?from&to` (in the user's charge) and `GET /admin/attendance/me/calendar`
return the person, their days, their location's calendar, the past days with no answer, the locked months, their leave,
each month's summary and payslip, their pay revisions, who answers their requests (the store's own approvers, else those
who see every location) and the holidays ahead. `POST /admin/attendance/me/days/:day/ask` asks for a change to one of the
person's own past days (it waits like a manager's change; never in a locked month, one at a time per day) and
`DELETE /admin/attendance/me/days/:day/ask` withdraws what they asked for while it waits.

## Leave forms

Leave is asked for, or applied, on one form in two cases: for yourself
(Payroll › My attendance › **Ask for leave**, `/payroll/my-attendance/leave`) and for someone else (Payroll › Attendance
› **Apply leave**, `/payroll/attendance/leave`). Someone's form starts with the employee picker (the admin's select2,
only the people of the stores in the user's charge, by staff code) and stays off until a person is picked; yours has no
picker. Beside the form: the person's balance as Taken · Waiting · Left by type, and their requests still waiting, each
withdrawn by its icon by whoever asked for it.

- **Types** come from the organisation's payroll rules (the person's State), casual leave first, each card with what may
  still be asked ("4 left", "none left", "on request", "no balance") and its rule ("half days · no notice", "whole days ·
  7 days' notice", "half days · half pay", "26 weeks · whole days", "earned on extra days", "unpaid"). A type with
  nothing left is off.
- **Days** are picked on the month, one by one or by dragging across a range, together or apart, each **Full**,
  **First half** or **Second half** (half a day is the smallest part). Days already asked for, days in a locked month,
  days off the roll and, for a type with notice, the days before its first allowed day can't be picked. Picking a
  type taken in whole days turns halves into whole days and says why.
- **The line before Save** shows every check the server makes: nothing picked yet; within the balance ("Asking 2.5 days
  · CL left 4 · 1.5 left after"); exactly all that is left (amber); over it, by how much (red, Save off); weekly offs,
  holidays and closures skipped by a type that doesn't count them ("Counts 2 days · 25 and 27 Dec are skipped") or
  counted by one that does (maternity); inside the notice period, with the first allowed day; days already asked
  (waiting); a locked month; days off the roll. Under it the type's rules in a line.
- **Who decides** is known before Save: for yourself, it goes to the store's approver ("Goes to Subhajit Mondal (your
  store manager) for approval."); for someone, it applies at once for those with `attendance.edit` ("Applies at once",
  Save reads Apply leave) and otherwise goes to the worklist ("Goes to the worklist for approval · You may ask; Arindam
  Basu approves.", Save reads Ask for this leave).

From the calendars the form opens in a panel from the right with the days filled in and no month: from the days picked
on a person's calendar (Employees › a person › Calendar), and from the organisation calendar's week roster, where
dragging along a person's row picks days and **Apply leave for** the person opens the panel with them picked in the
select2; a day's panel and the day timeline open it for that person and day.

`GET /admin/attendance/me/leave/form` (`attendance.use`) and `GET /admin/attendance/leave/:employeeId/form`
(`attendance.index`, a store in the user's charge) return the person, today, what Save does (`self`, `direct` or
`worklist`), who answers (by name with the role that lets them; never the person asking; the store's own approvers,
else administrators and those who see every location), the types with their rules and balance (`left` is before what
waits), and the requests waiting (`mine` when the user asked it). `POST /admin/attendance/me/leave/requests` and
`POST /admin/attendance/leave/:employeeId/requests` take `{ leaveKey, days: [{ day, part }], reason }` and check it
again with core's `checkLeave` (`packages/core-domain/src/payroll/leave-requests.ts`): the type in force for the
person, half days only where the type takes them, the notice, days off skipped unless the type counts them, no day
already waiting, no locked month, the person's days on the roll, and the balance (what is left less what waits; a type
given on request against its days, one without pay or allowed below nothing unlimited). Each day counted is saved as
one request (the same moment), a half day with its half (`halfOf`); the worklist shows the request as one row whatever
its days' parts. `DELETE /admin/attendance/me/leave/requests/:day` and
`DELETE /admin/attendance/leave/:employeeId/requests/:day` withdraw the whole waiting request holding the day, only
by whoever asked for it. Every request and withdrawal is in the audit trail (`attendance.leave.ask`,
`attendance.leave.apply`, `attendance.leave.withdraw`).

## Revising pay

A salary structure is built from the monthly gross or from the yearly CTC (Basic as a % of the CTC, heads as a % of
Basic, fixed heads, and one head taking the rest, with the employer's PF, ESI and gratuity inside the CTC). A
revision (Employees › Revise pay) changes the CTC by a %, by an amount, to a new CTC kept fixed, or head by head;
the structure re-splits the heads, any head can be typed over, and the breakup shows now, new, the change, take-home
and arrears. Accept keeps the old salary as a dated version and saves the new one from its day; each month is paid
on the salary in force in it, and a revision dated back pays its arrears once, with the next run, as one payslip
line naming the months, oldest first (Revise pay names them the same way). A month's arrears are the new salary for its days less what its salary heads paid: its extra-day pay and lines
added on its payslip (a bonus, an old claim) are not salary already paid, so they never reduce the arrears. What the
new salary would have paid is worked out in whole rupees, as the run pays a month's heads, so the revision's preview
and the run agree to the paisa on a part month. A revision starts after the person's last one (or after joining,
before any): the breakup says so before Accept, and an increment cycle leaves that person's row unselected. A decrease needs the employee's agreement or notice. Each State's minimum wages by skill level (Payroll rules
› Minimum wages) are checked against each person's skill level. Payroll › Increments runs a cycle for many people
at once, by rating band, the same % or the same amount, with plans saved by name.

**Extra days in a rise dated back.** Extra working days are paid from a day of the salary in force, so a rise dated
back leaves those days at the old day rate. When Accept (Revise pay, or Increments' Accept for a cycle) finds an
extra day since the rise's date paid from a day's pay (a multiple or a % of it), it asks first: arrears on the salary
heads only, or on the heads and the extra days. Nothing is picked when it opens; Back saves nothing. A cycle takes one
choice for all its people. Fixed amounts never follow the salary and comp-off pays leave, so neither is ever topped
up, and a decrease is never asked. The choice is kept on the new salary with who made it, shown on the person's
revision letters list and in the audit log, and cannot be changed afterwards. With the extra days chosen, the next run
tops each day up to a day of the new salary on the day's own rule and share (the month's locked attendance keeps
them), less what it paid and anything topped up since, so a day is topped up once. The top-up is paid inside the
gross beside the arrears, posted with the gross to Salaries and wages, counted for ESI, professional tax, TDS and Form
16, never in PF wages, and printed on a line of its own: Extra-day arrears (15 Nov 2026). Like the Arrears and Extra
day pay lines, it prints whenever there is an amount and has no tick of its own in the payslip format.

## Whose State

An employee is taxed by the State of their work location (Settings › Locations), never one typed on the person. The
run saves the State used on each row (`stateCode`). When someone on a run works in a State the version has no set
for, the run lists it (`statesMissing`), the run page says so, and approval is refused with
`payroll_state_rules_missing` until the State is added and the run prepared again.

## Statutory returns

PF, ESI and TDS are one return each. Professional tax and the welfare fund are one return per State per month, each
on its State's due day, with its own file (`PT-<state>-<month>.csv`, `LWF-<state>-<month>.csv`, from
`GET /admin/payroll/statutory/:kind/:period/file?state=<code>`) and its own filed mark (`stateCode` in the body of
`POST /admin/payroll/statutory/:kind/:period/filed`). A run's row that holds no State takes the State of
the location it was paid at; a filing or payment kept with no State stands for its month's only State, and with
several States the State must be named (`statutory_state_needed`). A row with neither a State nor a location prints
no State on its payslip.

### Paying a return

PF, ESI, professional tax and the welfare fund are paid from a bank with `POST /admin/payroll/statutory/:kind/:period/paid`
(`payroll.post`; body `StatutoryPaymentWrite`: the day paid, the challan, TRRN or CRN, what it pays of the return
(`amountINR`), the bank ledger, any interest and damages, and the State for professional tax and the welfare fund).
Several challans may pay one return: arrears, a supplementary return, interest or damages paid later (`amountINR` 0).
A challan never pays more than is still payable on the return (`statutory_payment_over_due`), and one challan is kept
once: a second press with the same reference is refused (`statutory_already_paid`), and the voucher's idempotency key
is the return and the challan. The payment voucher debits the return's payable (PF payable, ESI payable, Professional
tax payable, Labour welfare fund payable, the ledgers the run credited) by what the challan pays and credits the bank; interest goes to **Interest on late statutory payments** and damages to
**Damages on late statutory payments** (both under Indirect expenses, made the first time one is paid; roles
`late_payment_interest` and `late_payment_damages`), and the bank pays the lot. Interest and damages are typed from the
challan or the authority's order: PF interest is 12% a year under s.7Q and damages run under s.14B; ESI interest is 12%
a year (regulation 31A) and damages under regulation 31C. The voucher is booked at the default stock location, as a
TDS challan is.

The day may not be after today (`paid_in_future`) or before the month began (`statutory_paid_before_period`), and the
money must leave a bank (`cash_move_needs_bank`). Salary TDS is paid by its challan on TDS payable
(`statutory_tds_paid_by_challan`). The first challan of a return that isn't marked filed also marks it filed, on the day
paid with the same reference: these portals take the return and the money together (the ECR, the ESIC challan, the
State's challan). The returns list (`GET /admin/payroll/statutory`) shows each monthly return's `paidPaise` (what its
challans paid so far), `paidOn` (the day they reached its amount), `paymentReference` (the last challan) and
`paidLate` (paid in full after its due day).

A month whose payable a hand journal has already cleared is not paid again here: that would clear the payable twice.

### Employees' contributions paid late

`GET /admin/payroll/statutory/late?year=2025-26` (`payroll.index`) lists, for a financial year, each month's employees'
own PF and ESI (`employeesSharePaise`), its due day, the day it was paid and the days late (until today while unpaid).
The employees' share paid after the due day is never deductible (s.36(1)(va) with s.2(24)(x); _Checkmate Services_, SC
2022), and the tax audit report's clause 20(b) asks for these rows. A month marked filed with no payment recorded
counts its filing day as the day paid.

### Statutory dues

`GET /admin/accounts/statutory-dues?within=7` (`accounts.index`, for people who have every location) brings every
statutory payment and return still to be done into one list by due day, each `overdue`, `soon` (within the days asked, 7 by default, at most 90) or `later`:

- each active GSTIN's GST returns not filed, from the GST returns calendar; a GSTIN whose due-day rules (RS-DUE) are not
  installed is named in `gstSkipped` instead;
- TDS payable no challan has paid, per month and section, with the amount owed;
- PF, ESI, professional tax and the welfare fund not paid in full, with what is still owed (a return marked filed with
  no payment recorded counts as done), and salary TDS's 24Q not filed once its quarter is over.

`tanMissing` names the month TDS was first deducted and the last day to apply for a TAN while the company has none,
by the TAN-APPLY entry of the TDS due-date rules (RS-TDS-DUE; rule 114A's month) read for that month.

## Form 16 Part B

Payroll › Employees has a Form 16 button on each row (people with `payroll.index`). It lists the years whose Part B can be made, newest first: a year is ready once the person's last month in it, the year's last month or the month they left, is posted. Download prints Part B on the active "Form 16, Part B" format (Settings › Document formats, group Payroll): the financial year and regime, the employee's name, code, full PAN and designation, the employer's PAN and TAN, then the working: gross salary (and what an earlier employer paid), each exemption and deduction that applies (house rent allowance, standard deduction, professional tax, 80C with own PF, section 126, home loan interest), the taxable income, the tax with rebate, surcharge and cess, the TDS of each return period of the year (the quarters the TDS return rules of RS-TDS-DUE close on, never quarters written in code) and an earlier employer's, the year's TDS, and what is still payable or was deducted above the tax.

It is worked from the payroll as posted: every month's actual pay, and the year's tax as the last month's run works it (`taxWorkingFor`). Part A comes from TRACES once the 24Q is filed; give the two to the employee together by 15 June. A certificate of tax deducted names the deductor's TAN (s.203A), so Part B is refused while Settings › Company has none (`form16_tan_missing`). Routes: `GET /admin/payroll/employees/:id/form16` (the years) and `GET /admin/payroll/employees/:id/form16/:year` (the PDF), both `payroll.index`.

## Payslips

A payslip is a document of its own in Settings › Document formats (group Payroll, beside the salary revision letter and Form 16 Part B), with the standard A4 format and a
Compact A5 one (without the employer's share and the tax working), both copyable. Besides the shared blocks (brand,
title, facts, text, signature, footer) it has six of its own: attendance (days, paid days, loss of pay), earnings
(head, monthly rate, this month, year to date), deductions (this month, year to date), what the employer pays on top
(and the month's cost to the company), the income-tax working the run used, and leave. Earnings and deductions leave
out heads with nothing this month unless the format asks for them. The employee's name, the month and the net pay are
always printed; Aadhaar never is, PAN shows its first two and last two characters, the bank account its last four, and the ESI number prints only for someone who pays ESI that month. Each income-tax row has its own tick: the slab tax, the 87A rebate, the surcharge, marginal relief and the cess print only when not nil, and "No income tax this year" stands in for a nil tax. The run keeps these figures, so a reprint never changes. The signature block follows the format's signature settings ([Document formats](../admin/document-formats.md)); a payslip with no signatory prints a computer-made line.

A payslip lists every part of its gross and net: the heads, then arrears and extra day pay, then each line added on
the edit page under its own name; lines added as deductions sit with the deductions (and in their total), and
reimbursements are listed after the deductions, paid beside the wages. The printed payslip lists the added lines the
same way.

A salesman's payslip also carries the month's Sales commission as an earning inside the gross, a "Sales commission
taken back" deduction when a return's take-back had no commission to come from, and a note of what is still on hold by
month ([Sales commission](./sales-commission.md)). Which parts of payroll the commission counts in (PF wages, ESI,
bonus and gratuity wages, the half-of-pay add-back, TDS, professional tax) is part of each payroll rules version
(`earnings.salesCommission`).

Editing a payslip keeps every line the run worked out for the person: arrears (and their PF wages), extra day pay and
the labour welfare fund stay as the run made them, so the edited gross is the run's gross with the edit's own changes.
PF wages stay the run's while no head is typed over; ESI follows the new gross but, as in the run, arrears and extra
day pay never take anyone out of it; professional tax follows the State's slab for the new gross. Undoing every edit
gives back the run's figures, its PF wages and pension share included (`PayslipByRules.pfWagesPaise`, `epsPaise`).
The Publish pop-up lists only what the edit changed, and its net is the published payslip's.

The edit page (Payroll › Payroll runs › a payslip's Edit) lists those kept lines, read-only, so its figures add up
to what the payslip will say. Under Earnings, after the heads: "Arrears (pay revised from 1 Nov 2026)" and one row
per extra working day, "Extra working day (Sun, 20 Dec)" (a day paid by two rules is one row); under Deductions,
"Labour welfare fund" in the months the State takes it. Each shows By the rules and This payslip as the same figure,
in a greyed box with a lock whose hover name is "Worked out by the run", and the earnings end with the note "Worked
out by the run. Change the pay revision or the attendance to change it." The revision date is the earliest pay
revision dated inside the months the arrears are for (else the latest one before them); without one the row reads
"Arrears", and extra-day pay kept without its days reads "Extra working day". The rows come from the run's row
(`arrearsPaise`, `arrearsFor`, `extraDays`, `lwfEmployeePaise`) and the person's `salaryHistory`
(`keptEarnings` and `revisedFrom` in `payslip-edit-page.ts`); Worked out live already counts them. This page is
the working of the figures; the payslip document itself follows its own format in Settings › Document formats.

From 06:00 on the 1st, India time, the timed job `payroll-drafts` (every 15 minutes, one API copy at a time under its
lease) prepares the draft run of the month just ended once its attendance is locked; a month locked later gets its
draft then, and a run already there is never touched.

Each payslip takes a number from the PS series (Settings › Document numbers) when its run is paid, so a reprint
carries the same number. `GET /admin/payroll/runs/:month/payslips.pdf` prints the run's payslips, each on its own
page, or one person's with `?employeeId=`.

## Limitations

- There is no final-settlement (supplementary) run: a leaver's overpayment is received back or written off by hand,
  and is never netted against the leaver's dues.
- The form number printed on Form 16 Part B under the Income-tax Rules 2026 is not confirmed with the CA.
- No admin screen reads the statutory dues list, and the worklist has no statutory rows.
