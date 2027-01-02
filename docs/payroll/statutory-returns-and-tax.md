---
title: Statutory returns and tax
description: How payroll works out provident fund, ESI, professional tax, the labour welfare fund, gratuity and bonus, income tax under both regimes and the month's TDS, and the returns that follow - portal files, due days, marking filed, paying, and Form 16 Part B.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: provident fund pf eps edli ecr esi esic professional tax labour welfare fund lwf gratuity provision statutory bonus code on wages income tax new regime old regime declaration proof hra 80c section 126 home loan tds 24q form 16 part b statutory returns due date challan trrn mark filed paid late contributions 36(1)(va) statutory dues tan
source_of_truth:
    - packages/contracts/src/payroll.ts
    - packages/core-domain/src/payroll/payroll-rules.ts
    - packages/core-domain/src/payroll/pf-shares.ts
    - packages/core-domain/src/payroll/pension-scheme.ts
    - packages/core-domain/src/templates/pf-wage-ceilings.ts
    - packages/core-domain/src/payroll/payroll-statutory.ts
    - packages/core-domain/src/payroll/state-rules.ts
    - packages/core-domain/src/payroll/income-tax.ts
    - packages/core-domain/src/payroll/bonus.ts
    - packages/core-domain/src/payroll/commission-earning.ts
    - packages/core-domain/src/payroll/statutory-payments.ts
    - packages/core-domain/src/ledger/tds-due-rules.ts
    - apps/api/src/payroll/payroll.controller.ts
    - apps/api/src/payroll/payroll-setup.controller.ts
    - apps/api/src/payroll/payroll.service.ts
    - apps/api/src/payroll/payroll-returns.service.ts
    - apps/api/src/payroll/statutory-payments.ts
    - apps/api/src/payroll/form16.ts
    - apps/api/src/payroll/switched-off.ts
    - apps/api/src/payroll/payroll-rules.service.ts
    - apps/admin/src/app/features/payroll/statutory-returns-page.html
    - apps/admin/src/app/features/payroll/statutory-returns-page.ts
    - apps/admin/src/app/features/payroll/employees-page.html
    - apps/admin/src/app/features/payroll/payroll-run-page.html
---

# Statutory returns and tax

Every payroll run works out what the law takes from pay and what the employer adds: provident fund, ESI, professional tax, the labour welfare fund, income tax, and provisions for gratuity and bonus. Once a run is posted, each of those becomes a return with a due day, a file for its portal and a filed mark. This page explains each working and the returns that follow.

Every rate, ceiling, slab, headcount and due day is a figure of the dated payroll rules, never a value in code; [Payroll rules](../accounts/payroll-rules.md) lists what a version holds. The figures named on this page as "built-in" are those of the starting version the system ships with.

## Which schemes apply

Payroll › Employees shows **Which schemes apply**, worked out for the month from the people on the roll (`GET /admin/payroll/schemes/:month`).

| Scheme              | Starts at                     | Status rules                                                                                            |
| ------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------- |
| Provident fund      | The rules' PF headcount       | **Applies** from the headcount; **Voluntary, on** below it when anyone has PF on                        |
| ESI                 | The rules' ESI headcount      | **Applies** from the headcount; **Voluntary, on** below it when someone within the pay limit has ESI on |
| Bonus               | The rules' bonus headcount    | **Applies** from the headcount; **Soon** from the warning headcount                                     |
| Gratuity            | The rules' gratuity headcount | **Applies** from the headcount                                                                          |
| Professional tax    | Any salaried staff            | **Applies** once anyone is on the roll                                                                  |
| Labour welfare fund | Any salaried staff            | **Applies** once anyone is on the roll                                                                  |

A scheme below its start reads `Not yet`. A scheme whose Feature switch is off reads **Switched off**.

What a run takes is decided by two things, and for PF and ESI the headcount is not one of them:

- **The person's ticks.** PF and ESI are taken from a person whose **PF** or **ESI** tick is on, whatever the headcount. The headcount decides the status shown, and whether gratuity and bonus are provided.
- **The Feature switches.** Settings › Features has a switch for Provident fund, ESI, Bonus, Gratuity and Labour welfare fund. A scheme whose switch is off is neither deducted, provided nor posted: no PF or ESI from anyone, no administration charges or EDLI, no welfare fund, no gratuity or bonus provision. The income tax worked both ways then counts no PF, and a revision's breakup and a CTC split count no employer PF, ESI or gratuity. Until the switches are saved, every scheme counts as off. Professional tax has no switch.

When the law applies a scheme that is switched off (its headcount is reached, or the welfare fund is due for someone on the run), the run names it in a warning (`schemesOff`) and can still be approved.

## Provident fund

| Figure                     | Working                                                                                                  | Built-in                                            |
| -------------------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| PF wages                   | Basic and DA earned for the days paid; never under half the earned pay                                   |                                                     |
| Wage ceiling               | PF is worked on the PF wages up to the ceiling                                                           | ₹25,000 from 17 September 2026, ₹15,000 before      |
| Employee's PF              | The PF rate on the capped wages, to the whole rupee                                                      | 12%                                                 |
| Employer's PF              | The same amount                                                                                          | 12%                                                 |
| Pension share (EPS)        | The pension rate on the capped wages, up to its cap; inside the employer's share                         | 8.33%; ₹2,083 from 17 September 2026, ₹1,250 before |
| EPF administration charges | A percentage of every member's capped wages together, at least the monthly minimum for the establishment | 0.5%, ₹500                                          |
| EDLI                       | A percentage of the same wages                                                                           | 0.5%                                                |

"Never under half the pay" is the Labour Codes' wage rule: when the heads left out of wages come to more than half the pay, the excess counts as wages. A rules version can switch PF onto the Code's own list of wage heads (`pfUsesCodeWages`, `wageHeads`) in place of Basic and DA.

Arrears add their own PF wages to the month's. Extra-day pay is never in PF wages. Sales commission is in them only as the rules version says.

### A month the ceiling changes in

The ceiling rose on 17 September 2026 (S.O. 5109(E)), so September 2026 is worked in two parts, as the EPFO's [questions and answers](https://pmvbry-cdn.epfindia.gov.in/wp-content/uploads/2026/09/EPFO_Wage_Ceiling_FAQs.pdf) say: 1 to 16 September within ₹15,000 and 17 to 30 within ₹25,000, each by its days out of 30, in one return. On PF wages of ₹20,000 for the full month:

| Step                         | Working                          | Amount     |
| ---------------------------- | -------------------------------- | ---------- |
| Capped wages                 | (15,000 × 16 + 20,000 × 14) ÷ 30 | ₹17,333.33 |
| Employee's and employer's PF | 12% of ₹17,333.33                | ₹2,080     |
| Pension share                | 8.33% of ₹17,333.33              | ₹1,444     |
| The rest, to the fund        | 2,080 less 1,444                 | ₹636       |

The cap on the pension share is shared by the same days. For someone who joined or left inside the month, the days are those they were employed: a person who joined on 20 September has the whole ₹25,000, one who left on 10 September the whole ₹15,000. One function works this out for the run, an edited payslip and its page (`pfShares`), and the parts come from the dated versions (`pfCeilingParts`).

Somebody who isn't in the pension scheme ([The pension scheme's tick](./employees-and-pay.md#the-pension-schemes-tick)) has no pension share: the employer's PF is the same amount, all of it to the fund. On ₹20,000 in October 2026 that is ₹2,400, in place of ₹1,666 to the scheme and ₹734 to the fund.

### The month the pension scheme ends in

A person's last day in the pension scheme is the day they reach its age: 58, or 60 for somebody who has put the pension off. An age is reached on the day before the birthday, the general rule that professional tax and income tax count by too; somebody born on 29 February reaches it on 28 February. Both ages stand in the labour law rule set (`RS-LABOUR`: `pension_scheme_age_upto`, `pension_put_off_age_upto`), read for the month's last day. From the birthday the employer's whole share goes to the person's PF.

The month of the birthday is worked by the days: the wages fall evenly on the days the person was employed, and the pension share is worked on those before the birthday. No official text says how that month is worked. This is the software's own reading, after the EPFO's way of splitting September 2026, and it is data: `pension_age_month` is `by_days`, and `whole_month` (the share for all of the month) or `none` (for none of it) in a newer version of the rule set change it without a change of code.

Born on 10 January 1969, so 58 on 9 January 2027, with PF wages of ₹25,000, in January 2027:

| Step                  | Working                                    | Amount    |
| --------------------- | ------------------------------------------ | --------- |
| Employer's PF         | 12% of ₹25,000                             | ₹3,000    |
| Wages in the scheme   | 25,000 × 9 ÷ 31, the 1st to the 9th        | ₹7,258.06 |
| Pension share         | 8.33% of ₹7,258.06, at most 2,083 × 9 ÷ 31 | ₹605      |
| The rest, to the fund | 3,000 less 605                             | ₹2,395    |

In December the pension share is ₹2,083, from February nothing. The person's own PF, their net pay and the company's cost are the same in all three months.

The row keeps the last day in the scheme (`pensionTo`, null when no day of the month is in it) and the wages the share was worked on (`epsWagesPaise`). An edited payslip works by the same day. The run shows **Pension share to 9 Jan 2027** under the person's name, and the payslip names the day on its **Pension (EPS)** line. A person without a date of birth on record keeps the pension share. `pensionToOf` in `packages/core-domain/src/payroll/pension-scheme.ts` works out the day, `pfShares` the amounts.

### What a row keeps

Each row keeps the wages its PF was worked on (`pfBasePaise`). The payslip, the ECR file, the administration charges, EDLI and their share between locations name those, so a ceiling notified later never changes them. A row that keeps none was made before rows did; it is read with the version its run used (`rulesFrom`).

The administration charges and EDLI are worked once for the run and kept on it (`pfAdminPaise`, `edliPaise`). They are part of the PF return's amount and of the employer's PF expense.

**The ECR file** (`ECR-<month>.txt`) has one line per member who pays PF, the fields joined by `#~#`, amounts in whole rupees:

| Field              | Value                                                                                                       |
| ------------------ | ----------------------------------------------------------------------------------------------------------- |
| UAN                | The employee's UAN                                                                                          |
| Member name        | In capitals                                                                                                 |
| Gross wages        | The month's gross                                                                                           |
| EPF wages          | The capped PF wages                                                                                         |
| EPS wages          | The same, 0 for a member with no pension share, or the wages of the days in the scheme in the month it ends |
| EDLI wages         | The capped PF wages                                                                                         |
| EPF contribution   | The employee's PF                                                                                           |
| EPS contribution   | The pension share                                                                                           |
| EPF EPS difference | The employer's PF less the pension share                                                                    |
| NCP days           | The days in the month less the paid days                                                                    |
| Refund of advances | 0                                                                                                           |

## ESI

A person pays ESI in a month when their **ESI** tick is on and their full month's salary is within the ESI limit (built-in ₹21,000). It is the salary in force for the month, not what the days paid came to: someone above the limit who joins, leaves or takes unpaid leave in the month pays no ESI. Arrears, extra-day pay and Sales commission take nobody out of ESI. The employee's rate (0.75%) and the employer's (3.25%) are worked on the wages and each rounded **up** to the whole rupee. The wages are the gross; Sales commission is in them only as the rules version says.

**The ESIC file** (`ESIC-<month>.csv`) has a row per person who pays ESI: IP Number, IP Name, the days wages were paid for, Total Monthly Wages, the reason code for zero working days and the Last Working Day. A person who left in the month carries reason code 2 and their last day.

## Professional tax

Professional tax is a State's law, so it follows the State of each person's work location and that State's set in the rules version.

- **Monthly**: the slab the month's gross falls in. A slab may charge another amount in one month of the year.
- **Half-yearly or yearly**: deducted only in the set's months. On the **projected** basis the slab is read for this month's gross times six or twelve. On the **actual** basis it is read for what the period paid so far, this month and pay brought in from before the books start included, and it is also deducted in the month a person leaves before the period ends.
- **Women's slabs** apply to an employee whose gender is "woman", in a State that keeps separate slabs.
- **Nobody is charged** who was not paid, who has reached the State's exempt age on the month's last day, who has a disability of 40% or more in a State that exempts it, or who is marked not charged for another reason.

The run keeps the State it used on each row (`stateCode`). A person in a State the version has no set for stops the run's approval. Saving a version refuses a State set under which one person could pay more in a year than the yearly cap of the limits rule set (`professional_tax_year_cap` in `RS-LIMITS`; see [Tax rule sets](../accounts/tax-rule-sets.md#rs-limits-limits)).

The return is one per State per month. Its file (`PT-<state>-<month>.csv`) lists Employee, PAN, Gross salary and Professional tax for everyone charged.

## Labour welfare fund

Each State's set holds the employee's and the employer's share and the months the fund is due in. In those months it is taken from everyone paid that month: the employee's share comes off the net pay and the employer's is an expense. The return is one per State per month it is due, with a file (`LWF-<state>-<month>.csv`) of Employee, Employee share and Employer share.

## Gratuity

Gratuity is **provided**, month by month, from the rules' headcount: the rules' days of wages for each year of service (built-in 15), a month taken as the rules' days (built-in 26), a twelfth each month. The wages are Basic and DA, never under half the pay. The run keeps the provision on each row (`gratuityPaise`) and posts Gratuity Dr, Provision for gratuity Cr. Sales commission adds to it only when the rules count commission as gratuity wages.

## Statutory bonus

Bonus is worked from the bonus figures of the rules version: the rate (8.33% to 20%), the most a month counts as bonus wages, the wages up to which a person is covered, the least bonus a year, the days worked to qualify, the law the version works under and what bonus wages are.

- **A month's bonus wages** are the wages earned (the Code's wages, or Basic and DA, by the version's basis), at most the ceiling for the days paid. A person whose full month's wages pass the coverage limit earns none.
- **The provision.** From the bonus headcount, when the version books bonus monthly, each run provides the rate on the month's bonus wages: Bonus Dr, Bonus payable Cr. The row keeps both figures (`bonusWagesPaise`, `bonusPaise`).
- **The year.** The run page's **Bonus** card shows the financial year from its posted runs and the pay brought in from before the books start (`GET /admin/payroll/bonus/:year`): per covered person the year's bonus wages, what was provided, the days paid, what the law asks (the rate on the wages, at least the minimum, nothing for someone who worked fewer than the qualifying days), what they were paid of it and what is left. The rate is that of the version in force in the year's March.
- **Pay bonus** (`POST /admin/payroll/bonus/:year/pay`, `payroll.post`) pays everyone what is left of their bonus on the months posted so far, from the ledger and on the day given. It can be paid in parts: at Puja, say, and the rest once March is posted. While March's payroll is not posted the card says that the year is not over before anyone pays. Paid in cash, it counts with each person's cash of the day against the income-tax limit, as [salaries do](./payroll-runs-and-payslips.md#what-mark-paid-writes).
- **What it posts.** For each person, at their last location of the year: what the runs provided and no earlier payment used comes off Bonus payable; anything more is the year's Bonus expense; the bank is credited with what is paid. Once the year is over, anything provided above what is due goes back from the payable to the expense, so the payable ends at nothing.
- **Once per press.** The form's key names the payment (`bonusPay:<year>:<payment>`), so the same press sent twice pays once. Each person's payment is kept on their record (`bonusPaid`), saved in the posting's own transaction. Refused: nothing left to pay (`bonus_paid`, 409), another amount left than the page showed (`bonus_changed`, 409), nobody covered (`bonus_nothing`), a ledger that is no bank, overdraft or cash ledger (`pay_from_cash_or_bank`), a day after today in India (`paid_in_future`) or before the bonus year's first day (`date_before_event`), and one further back than the person may date an entry (`date_past_role_limit`).
- **Undo.** Each payment on the card has **Undo**, with a reason (`POST /admin/payroll/bonus/:year/undo`, `payroll.post`): its entry is turned round, the payment stays on each person's record marked undone, and the amount is left to pay again.
- **A year paid in one entry.** A payment made for everyone together, with nobody's part on their record, has the entry key `bonusPay:<year>`. The release step `0128-bonus-paid-in-one-entry` ([Release steps](../deployment/release-steps.md)) puts each person's part on their record. Until it does, the card shows that payment and the year as paid, and paying again is refused (`bonus_paid_in_one`, 409, naming the entry). A year the step can't divide stays so until **Undo** turns the payment round and it is entered again.
- **Income tax.** A bonus is salary of the month it is paid. That month's run counts it in the year's salary ([The year, worked for one month](#the-year-worked-for-one-month)); one paid after its month's run is counted by the next run. It is in the month's **Salary paid** of the salary TDS return and in the year's salary on Form 16.

## Income tax on salary

The run deducts income tax month by month so that the year's tax is paid by March.

### The regime and the declaration

An employee is on the **New regime** unless they choose otherwise. The employee form holds the regime for a year without a declaration (`taxRegime`) and, under **Income tax** for the financial year, the year's declaration (`taxDeclarations`):

| Declared                                                                                                                                                                   | Counts under | Within                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ---------------------------------------------------------- |
| The regime, and the day it was chosen                                                                                                                                      | Both         |                                                            |
| Rent paid a month, and the city it is paid in                                                                                                                              | Old regime   | The house rent allowance exemption                         |
| 80C investments (the employee's own PF is added by itself)                                                                                                                 | Old regime   | The 80C limit                                              |
| Health insurance, section 126: self, spouse and children; parents; preventive check-ups; an uninsured senior's medical bills; whether the spouse or a parent is 60 or over | Old regime   | Each group's limit, the higher one with a senior in it     |
| Home loan interest                                                                                                                                                         | Old regime   | Its limit                                                  |
| Salary and TDS this year from an earlier employer                                                                                                                          | Both         | Added to the year's salary and to the tax already deducted |
| **Proof received**, per line                                                                                                                                               |              | Decides what counts from the proof month                   |

The date of birth gives the old regime's age band (below 60, 60 to 79, 80 and over), by the person's age on the financial year's last day.

**Declarations and proof.** Until the proof month of the rules (built-in January) a declared amount counts as declared. From the proof month to March only the lines with **Proof received** count.

### The year, worked for one month

For each person the run projects the financial year (`taxWorkingFor`):

1. **Salary for the year**: what the earlier months of the year paid (the runs here, a draft with the figures it holds now, and the [pay from before the books start](./employees-and-pay.md#pay-from-before-the-books-start)), plus everything this month pays (arrears, extra-day pay and lines added to its payslip included), plus the year's bonus paid by the month's end, plus a full month's salary for each month left to March, or to the month the person leaves; plus an earlier employer's salary.
2. **The year's tax** on that salary, by the regime (`taxForYear`, below).
3. **Already deducted**: the TDS of those earlier months, plus an earlier employer's.
4. **This month's TDS**: the year's tax less what was deducted, over the months left with this one, to the whole rupee and never below nothing.

Arrears and other pay of one month are never counted in the months still to come. A month with fewer paid days, a revision or a declaration changed mid-year spreads over the months that remain; in March, or the month a person leaves, all that is left of the year's tax is deducted.

For a person on the new regime paid ₹1,20,000 a month, in April with no earlier employer, by the built-in rule figures:

| Step                    | Working                                                                     | Amount     |
| ----------------------- | --------------------------------------------------------------------------- | ---------- |
| Salary for the year     | April, and eleven full months to March                                      | ₹14,40,000 |
| Less standard deduction |                                                                             | ₹75,000    |
| Taxable income          |                                                                             | ₹13,65,000 |
| Tax by slabs            | ₹20,000 + ₹40,000 + 15% of ₹1,65,000                                        | ₹84,750    |
| Rebate                  | None: the income is above the limit and the tax is under the income over it |            |
| Cess                    | 4% of ₹84,750                                                               | ₹3,390     |
| Tax for the year        |                                                                             | ₹88,140    |
| **April's TDS**         | ₹88,140 over 12 months                                                      | **₹7,345** |

Sales commission is salary for the year only when the rules version counts it for TDS.

| Step                       | New regime                                                                      | Old regime                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Less exempt rent allowance | None                                                                            | The least of: the allowance received; rent less 10% of Basic and DA; 50% of Basic and DA in a listed city, else 40% |
| Less standard deduction    | The new regime's                                                                | The old regime's                                                                                                    |
| Less professional tax      | None                                                                            | The year's professional tax                                                                                         |
| Less deductions            | None                                                                            | 80C with own PF, section 126, home loan interest, each within its limit                                             |
| Taxable income             | Rounded to the nearest ₹10, or to the rupee when the version says so            | The same                                                                                                            |
| Tax by slabs               | The new regime's slabs                                                          | The slabs of the person's age band                                                                                  |
| Rebate (section 87A)       | No tax up to the limit; above it, never more tax than the income over the limit | The rebate amount, when taxable income is within its limit                                                          |
| Surcharge                  | By the regime's steps, with marginal relief                                     | The same                                                                                                            |
| Cess                       | On tax and surcharge                                                            | The same                                                                                                            |

The row keeps the working the month used (`tax`): the regime, the year's salary, the exemptions and deductions, the taxable income, the slab tax, the rebate, the surcharge and what marginal relief took off it, the cess, the year's tax, what was deducted before and the months left. The payslip prints it from the row.

**Work it out both ways** on the employee form (`GET /admin/payroll/employees/:id/income-tax/:month`) shows the year under each regime for a full month's pay, with what was deducted so far and the months left. It never switches the regime: the run deducts by the regime chosen for the year.

### TDS payable and the salary TDS return

Posting a run credits the month's TDS to TDS payable: each payslip's TDS line and any **Tax adjustment** added to it ([a tax adjustment is income tax](./payroll-runs-and-payslips.md#editing-payslips)). The money is paid by challan on Accounts › TDS payable, which lists the posted runs' salary TDS beside the other deductions ([TDS payable and challans](../accounts/tds.md#tds-payable-and-challans)).

The return of TDS on salary is one per return period. What it is called follows the law in force for the period's last day (`RS-TDS-FORMS`): Form 138 from April 2026, Form 24Q before; the list shows it beside the return's name. The periods and the return's due day come from the TDS due-date rules (`RS-TDS-DUE`, its `TDS-RETURN` entries; see [Tax rule sets](../accounts/tax-rule-sets.md#rs-tds-due-tds-and-tan-due-dates)), read for the period's last month; with the rule set not installed, the returns list is refused with `tds_due_dates_not_installed`. A period's return is **Ready** once its last month is over. Its file (`Form-<form>-<from>-to-<to>.csv`, or `Salary-TDS-<from>-to-<to>.csv` while no entry names the form) lists, per person and month with TDS: PAN, Employee, Month, Paid on, Salary paid (with a bonus paid in the month) and TDS deducted.

## Form 16 Part B

**Form 16** on an employee's row lists the financial years whose Part B can be made, newest first. A year is ready once the person's last month in it is posted: the year's last month, or the month they left.

**Download** (`GET /admin/payroll/employees/:id/form16/:year`) prints Part B on the active "Form 16, Part B" format of Settings › Document formats:

- the year, the part of it the person was employed here (**Employed here**) and the regime of the last month's run;
- the employee's name, code, PAN and designation, and the employer's PAN and TAN;
- the working of the year: salary (and an earlier employer's), each exemption and deduction that applies, the taxable income, the tax with rebate, surcharge and cess;
- the TDS of each return period of the year, and an earlier employer's;
- what is still payable, or was deducted above the tax.

It is worked from the payroll as posted and the pay brought in from before the books start: every month's actual pay, and the year's tax as the last month's run works it. Part B names the deductor's TAN, so it is refused while the company has none (`form16_tan_missing`); a year whose last month is not posted is refused with `form16_not_ready` (404). Part A comes from the TRACES portal once the quarter's TDS return is filed; the two are given to the employee together.

## The returns

Payroll › Statutory returns lists every return that follows from a posted or paid run (`GET /admin/payroll/statutory`), in two tabs, **Due** and **Filed**.

| Return (`kind`)             | One per         | Amount                                              | File          |
| --------------------------- | --------------- | --------------------------------------------------- | ------------- |
| PF ECR (`pf`)               | Month           | Both PF shares, the administration charges and EDLI | ECR text file |
| ESI contribution (`esi`)    | Month           | Both ESI shares                                     | ESIC upload   |
| Professional tax (`pt`)     | Month and State | The professional tax of the State's people          | Return data   |
| Labour welfare fund (`lwf`) | Month and State | Both welfare fund shares of the State's people      | Return data   |
| TDS on salary (`tds`)       | Return period   | The TDS of the period's runs                        | FVU data      |

A monthly return with nothing to pay is left out. Each row shows what it is for, its due day, the amount, a link that downloads its file (`GET /admin/payroll/statutory/:kind/:period/file`, with `?state=` for a State's return) and its status:

| Status  | Meaning                                                                         |
| ------- | ------------------------------------------------------------------------------- |
| `ready` | It can be filed: a monthly return at once, a TDS return once its period is over |
| `later` | Its period is not over                                                          |
| `filed` | Marked filed, with the day and the portal's reference                           |

### Due days

| Return              | Due                                              | Built-in          |
| ------------------- | ------------------------------------------------ | ----------------- |
| PF                  | The rules' PF due day of the following month     | The 15th          |
| ESI                 | The rules' ESI due day of the following month    | The 15th          |
| Professional tax    | The State set's due day of the following month   | West Bengal: 21st |
| Labour welfare fund | The State set's due day of the following month   | West Bengal: 15th |
| TDS on salary       | The day `RS-TDS-DUE` gives for the return period |                   |

A due day that the following month does not have falls on that month's last day.

### Marking a return filed

**Mark filed** (`payroll.post`) asks for the portal's reference (TRRN, challan or acknowledgement number) and the day filed (`POST /admin/payroll/statutory/:kind/:period/filed`). That day is one from the last day the return covers (`date_before_event`) to today in India (`date_after_today`), and somebody without the Post vouchers permission may date it back only as far as the date rules let staff (`date_past_role_limit`). A return is marked once (`statutory_already_filed`, 409) and only when it is ready (`statutory_not_due_yet`). For professional tax and the welfare fund the State is named; a month with one State's return needs none, and a month with several refuses without it (`statutory_state_needed`). The mark and its line in the audit trail (`payroll.statutory.filed`: who, the return, the day and the reference) are saved in one transaction.

### Paying a return

On Payroll › Statutory returns every PF, ESI, professional tax and welfare fund row has **Record payment** (`payroll.post`). It opens on what the return still has payable and takes the challan: **Paid on**, **Paid from** (a bank or overdraft account), the **Challan number, TRRN or CRN**, what it pays of the return, and **Interest** and **Damages**. A row that has been paid in part says "Paid ₹… of ₹…"; the last challan is named under it with **Undo this**.

`POST /admin/payroll/statutory/:kind/:period/paid` (`payroll.post`, body `StatutoryPaymentWrite`) records a challan that pays a PF, ESI, professional tax or welfare fund return: the day paid, the challan's reference, what it pays of the return, the bank ledger, and any interest and damages the challan or the authority's order shows.

In one transaction it:

1. Posts a payment voucher on the day paid: the return's payable Dr by what the challan pays, **Interest on late statutory payments** Dr and **Damages on late statutory payments** Dr for those amounts, the bank Cr for the lot, booked at the company's default stock location. The voucher's key is the return and the challan.
2. Keeps the payment (`statutoryPayments`).
3. Marks the return filed on that day with the same reference, when it was not: these portals take the return and the money together.

Rules of a payment:

- Several challans may pay one return. A challan of interest or damages alone pays nothing of the return (`amountINR` 0).
- A challan never pays more than is still payable (`statutory_payment_over_due`).
- A challan of a month locked since keeps its own day; its voucher goes to the first open day once the person accepts it ([what Mark paid writes](./payroll-runs-and-payslips.md#what-mark-paid-writes)).
- One challan is kept once: the same reference again is refused (`statutory_already_paid`, 409).
- The day is not after today in India (`paid_in_future`), not before the month began (`statutory_paid_before_period`), and not further back than the person may date an entry (`date_past_role_limit`).
- The money leaves a bank ledger (`cash_move_needs_bank`).
- Salary TDS is refused here (`statutory_tds_paid_by_challan`): it is paid on TDS payable.

The returns list then shows, per monthly return, what its challans paid so far (`paidPaise`), the day they reached its amount (`paidOn`), the last challan (`paymentReference`) and whether that day was after the due day (`paidLate`).

### Undoing a payment

A payment recorded wrongly is undone on **Statutory returns**: **Undo** beside `Paid: <reference>`, with a reason (`POST /admin/payroll/statutory/:kind/:period/paid/undo` with `{ reference, stateCode, reason }`, `payroll.post`). The payment's entry is turned round; the payment leaves the payments that count and is kept with its mark; and the filing the payment itself made by being recorded goes back with it, while a return marked filed by hand stays filed. The same challan can then be recorded again: its entry posts under the next key (`statutoryPayment:<key>:1`). It is refused while a bank line is matched to the payment (`undo_bank_matched`).

### Employees' contributions paid late

The **Paid late** tab of Payroll › Statutory returns shows the list for this financial year or the one before: the return, its month, the due day, the employees' share, the day paid, and **On time**, the days late, or **Not paid**.

`GET /admin/payroll/statutory/late?year=2025-26` (`payroll.index`) lists, for a financial year, each month's employees' own PF and ESI, its due day, the day it was paid and the days late; an unpaid month counts its days to today. A month marked filed with no payment recorded counts its filing day as the day paid. The employees' share paid after the due day is not deductible under the Income-tax Act (s.36(1)(va)), and the tax audit report asks for this list.

### Everything falling due, in one list

`GET /admin/accounts/statutory-dues?within=7` (`accounts.index`, for a person who has every location) brings every statutory payment and return still to be done into one list by due day, each `overdue`, `soon` (within the days asked, 7 unless said, at most 90) or `later`:

- each active GSTIN's GST returns not filed; a GSTIN whose due-day rules are not installed is named in `gstSkipped`;
- TDS payable that no challan has paid, one line per month, section and due day with what its [rows](../accounts/tds.md#a-row-for-each-line-and-class-of-payee) still owe. Tax paid above one row's never lowers another's;
- PF, ESI, professional tax and the welfare fund not paid in full, with what is still owed, and the salary TDS return not filed once its period is over. A monthly return marked filed with no payment recorded counts as done.

`tanMissing` says the company deducted TDS and has no TAN: the month of the first deduction and the last day to apply, by the `TAN-APPLY` entry of `RS-TDS-DUE`.

## API

Routes are under `/admin/payroll`, admin audience, not tied to a location, except the statutory dues list.

| Method | Path                                 | Permission       | What it does                                               |
| ------ | ------------------------------------ | ---------------- | ---------------------------------------------------------- |
| GET    | `/schemes/:month`                    | `payroll.index`  | Which schemes apply in a month                             |
| GET    | `/employees/:id/income-tax/:month`   | `payroll.index`  | A person's year of income tax worked both ways             |
| GET    | `/bonus/:year`                       | `payroll.index`  | The year's bonus per person                                |
| POST   | `/bonus/:year/pay`                   | `payroll.post`   | Pay the year's bonus                                       |
| POST   | `/bonus/:year/undo`                  | `payroll.post`   | Undo one payment of the year's bonus                       |
| GET    | `/employees/:id/form16`              | `payroll.index`  | The years a person's Form 16 Part B can be made for        |
| GET    | `/employees/:id/form16/:year`        | `payroll.index`  | Form 16 Part B as a PDF                                    |
| GET    | `/statutory`                         | `payroll.index`  | Every return, due and filed, by due day                    |
| GET    | `/statutory/:kind/:period/file`      | `payroll.index`  | The file a portal takes for a return                       |
| POST   | `/statutory/:kind/:period/filed`     | `payroll.post`   | Mark a return filed                                        |
| POST   | `/statutory/:kind/:period/paid`      | `payroll.post`   | Record a challan that pays a return                        |
| POST   | `/statutory/:kind/:period/paid/undo` | `payroll.post`   | Undo a payment recorded wrongly                            |
| GET    | `/statutory/late`                    | `payroll.index`  | Employees' PF and ESI of a year with the day each was paid |
| GET    | `/admin/accounts/statutory-dues`     | `accounts.index` | GST, TDS and payroll payments and returns falling due      |

Other refusals: `statutory_return_not_found` (404, no posted run gives that return), `payroll_not_posted` (a file asked for a month whose run is not posted), `employee_not_found` (404), `books_need_a_location`.

Records: `statutoryFilings` (one per return marked filed, with the State for professional tax and the welfare fund) and `statutoryPayments` (one per challan, with the voucher that cleared the payable).

## How to extend it

- **A change in the law** (a rate, a ceiling, a slab, a due day) is a rules version from the day it applies, added on Settings › Payroll rules. No code changes.
- **A State**: add its set to a rules version; nothing about a State is written in code.
- **A scheme the run works out**: give it its figures in `PayrollRulesWrite`, its working beside `monthPay`, its line in the posting and on the payslip, a kind in `StatutoryKind` with its amount in `MONTHLY`, its file in `PayrollReturnsService.file`, its payable in `PAYABLE`, and a switch in Settings › Features when it can be switched off (`SWITCHED_SCHEMES`).
- **A column in a portal file**: the files are built in `ecrFile`, `esicFile` and `PayrollReturnsService.file`; each reads only the run's rows and the employees.

## Limitations

- The statutory dues list (`GET /admin/accounts/statutory-dues`) is shown on Accounts › Reports › Statutory dues, not on a payroll page.
- The salary TDS file is the return's data as CSV, for the person who prepares the return in the tax department's utility. It is not the utility's own file.
- Gratuity is provided, not paid: no route pays a leaver's gratuity or uses up the provision.
- The form number printed on Form 16 Part B under the Income-tax Rules 2026 is not confirmed with the company's chartered accountant.
- The returns list reads every posted run each time; it has no paging.

## Related pages

- [Payroll and attendance](./overview.md)
- [Payroll rules](../accounts/payroll-rules.md): every figure a version holds, per State and for everyone
- [Payroll runs and payslips](./payroll-runs-and-payslips.md): the journal that credits each payable
- [TDS](../accounts/tds.md): TDS payable, challans and the due day, for salary and for payments to suppliers
- [Tax rule sets](../accounts/tax-rule-sets.md): how an entry of `RS-TDS-DUE` or `RS-LIMITS` applies by its own dates
- [Run a month's payroll](../guides/run-a-months-payroll.md): the month as a task, with the statutory returns at its end
