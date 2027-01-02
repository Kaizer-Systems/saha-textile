---
title: Payroll rules
description: Dated versions of the payroll rules, with professional tax and the labour welfare fund kept per State and applied by each employee's work location.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: payroll rules version professional tax labour welfare fund state slab half-yearly yearly due day work location women slabs february exemption actual pay starting set income tax slabs regime rebate surcharge bonus wages code on wages leave types PF ESI rates ceiling feature switches
source_of_truth:
    - packages/contracts/src/payroll.ts
    - packages/core-domain/src/payroll
    - packages/core-domain/src/templates/pf-wage-ceilings.ts
    - packages/contracts/src/leave-requests.ts
    - apps/api/src/payroll
    - apps/admin/src/app/features/payroll
---

# Payroll rules

Settings › Payroll rules holds the rules as dated versions. A month uses the version in force on its last day, so a
change in the law is a new version from the day it applies and never alters a month already approved. Only the PF wage
ceiling is read by the day, when it changes inside a month
([Provident fund](../payroll/statutory-returns-and-tax.md#a-month-the-ceiling-changes-in)). A new version
can't start on or before a month whose payroll is approved, posted or paid; it may start as far ahead as the law is
known. Its first day is picked in the calendar and judged again by the API (`payrollRules.from`, see
[Date rules](../admin/date-rules.md)); the day a State's minimum wages start inside a
version may be any day. A holiday lies between the version's
first day and the end of next year (`payrollRules.holiday`), so in December the whole list of the next year can be
entered; a holiday some version already has for the State keeps its day in the copy. The built-in versions stand only
until the company's own first version starts; a month before every version uses the built-in rules as they stood on its
day (the same figures back to April 2025, with the bonus law of that day). There are two: from 1 April 2026, and from
17 September 2026, when the PF wage ceiling rose to ₹25,000 a month and the pension scheme's most to ₹2,083
(S.O. 5109(E)). Each ceiling is an entry of `PF_WAGE_CEILINGS` with its first day and source, and the built-in rules
take a version from each. The company's own versions hold their own figures; release step
`0147-pf-ceiling-in-payroll-rules` brings the ceiling to those saved before it was known
([Release steps](../deployment/release-steps.md)).

**Add a minimum-wage notice** enters a State's new minimum wages from any day, also one in a month already paid, where
no version may start. The notice stands beside the versions, and opens Increments for the people whose pay is below it:
[A minimum-wage notice](../payroll/employees-and-pay.md#a-minimum-wage-notice).

The payroll area as a whole, from a day's attendance to the paid payslip and the filed return, is described under
[Payroll and attendance](../payroll/overview.md).

Payroll is run for the whole company, so its routes are not tied to a location: reading asks `payroll.index`;
employees, salary structures, the month's payroll sheet, preparing a run, payslip edits, pay revisions and increments
ask `payroll.edit`; posting and paying a run, paying bonus, advances, overpayments and marking a statutory return filed
or paid ask `payroll.post` (`payroll_payer_only` on a run's step); the Approve step of a run asks `payroll.approve` alone
(`payroll_approver_only`); saving a rules version asks `accounts.lock`, and a minimum-wage notice asks `payroll.index`
beside it. Attendance follows the person's locations through
[the place guard](../backend/security-and-identity.md): the grid, the calendars and the lock need a location the person
works at, and a day, a leave request or a penalty is changed only for an employee of such a location.

## For everyone

PF and EPS (rates and wage ceiling), ESI (rates and gross limit), EPF administration charges and EDLI, the
headcounts at which PF, ESI, bonus and gratuity apply, the gratuity working, the most that may be deducted from a
month's pay, and the PF and ESI due days. The ages the pension scheme ends at, and how the month of that birthday is worked, are law values of their own in `RS-LABOUR`, read on the month's last day ([The month the pension scheme ends in](../payroll/statutory-returns-and-tax.md#the-month-the-pension-scheme-ends-in)).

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
  the medical bills of an uninsured senior: the employee or spouse in the family's group, a parent in the parents'.
  The parents' group has its own proof. A declaration without these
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
what was provided, what the Act asks and what was paid; Pay bonus (`POST /admin/payroll/bonus/:year/pay`) pays what is
left, all at once or in parts through the year, the provision coming off the payable and any difference to the year's
bonus expense ([Statutory bonus](../payroll/statutory-returns-and-tax.md#statutory-bonus)).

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
States reads them as the set of the company's home State: the State of the shop's GSTIN (Settings › GST registrations). Until a GSTIN is saved such a version lists no States, and a run waits for each
person's State to be added. The built-in rules carry West Bengal's set as State-keyed data
(`PAYROLL_STATES_2026`, beside the professional tax starting sets in `packages/core-domain/src/payroll/pt-starting-sets.ts`); a person working in any other State
waits for that State's set. A field a version doesn't hold reads as absent: everyone on `ptSlabs`, no differing month,
the projected basis, no exemption.

A State's set is refused on saving when one person could pay more in a year under it than RS-LIMITS'
`professional_tax_year_cap` for the version's first day (₹2,500, Article 276(2) of the Constitution); with that rule
not installed, saving is refused (`pt_year_cap_not_installed`) rather than a cap guessed. The editor shows the year's
most as it is typed, beside the same rule's figure for that first day (`GET /admin/payroll/rules/pt-year-cap?on=…`);
with no rule installed it shows no limit, and the save gives the reason. "Add a State" can start from a starting set kept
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

## Whose State

An employee is taxed by the State of their work location (Settings › Locations), never one typed on the person. The
run saves the State used on each row (`stateCode`). When someone on a run works in a State the version has no set
for, the run lists it (`statesMissing`), the run page says so, and approval is refused with
`payroll_state_rules_missing` until the State is added and the run prepared again.

## Statutory returns

PF, ESI and TDS are one return each. Professional tax and the welfare fund are one return per State per month, each on the due day its State's set holds (`ptDueDay`, `lwfDueDay`), with its own file and its own filed mark. A run's row that holds no State takes the State of the location it was paid at.

The returns list, their files, **Mark filed**, paying a return from a bank with its challan, interest and damages, and the list of employees' contributions paid late are on [Statutory returns and tax](../payroll/statutory-returns-and-tax.md#the-returns).

### Statutory dues

`GET /admin/accounts/statutory-dues?within=7` (`accounts.index`, for people who have every location) brings every statutory payment and return still to be done into one list by due day: GST returns not filed, TDS payable no challan has paid, PF, ESI, professional tax and the welfare fund not paid in full, and the salary TDS return of a quarter that is over. Its rows and marks are described under [Everything falling due, in one list](../payroll/statutory-returns-and-tax.md#everything-falling-due-in-one-list).

## Where the rules are used

A rules version is data. The pages below describe what reads it.

| Subject                                                                                         | Page                                                                      |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Day statuses, shifts, weekly offs, holidays, marking and approving a day, the month's grid      | [Attendance and leave](../payroll/attendance-and-leave.md)                |
| The organisation calendar and a person's own calendar                                           | [Calendars](../payroll/attendance-and-leave.md#calendars)                 |
| The leave balance, opening leave, the leave form and its checks                                 | [Leave](../payroll/attendance-and-leave.md#leave)                         |
| Penalties, locking a month's attendance and the month's payroll sheet                           | [Locking the month](../payroll/attendance-and-leave.md#locking-the-month) |
| The employee record, salary structures, revising pay, arrears, advances and money paid over     | [Employees and pay](../payroll/employees-and-pay.md)                      |
| Preparing a run, a month's pay, payslip edits, Approve, Post and Mark paid, the payslip PDF     | [Payroll runs and payslips](../payroll/payroll-runs-and-payslips.md)      |
| PF, ESI, professional tax, the welfare fund, gratuity, bonus and income tax as a run works them | [Statutory returns and tax](../payroll/statutory-returns-and-tax.md)      |
| Form 16 Part B                                                                                  | [Form 16 Part B](../payroll/statutory-returns-and-tax.md#form-16-part-b)  |
| A month of payroll as a task, step by step                                                      | [Run a month's payroll](../guides/run-a-months-payroll.md)                |

## Limitations

- There is no final-settlement (supplementary) run: a leaver's overpayment is received back or written off by hand,
  and is never netted against the leaver's dues.
- The form number printed on Form 16 Part B under the Income-tax Rules 2026 is not confirmed with the CA.
- The statutory dues list is shown on Accounts › Reports › Statutory dues ([Reports](./reports-and-report-builder.md#statutory-dues)); the worklist has no statutory rows.
