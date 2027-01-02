---
title: TDS
description: Tax deducted at source on payments to suppliers from dated rule data, TDS payable by month, line of the section and payees, challans, the 26Q working and the quarter's return marked filed, TDS that customers deduct from what they pay, and the 26AS and AIS files that confirm it.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: TDS tax deducted at source section 194C 194J 194H 194-I 194A 194Q 194M 194-IB 194-IA 194T 393 206AA no PAN deductor turnover TAN challan CIN challan recorded once TDS payable 26Q 24Q quarter return period income-tax year salary TDS section TDS receivable deducted from us 26AS AIS TRACES import interest on late statutory payments section code 1009 1024 company deductees other than company deductees line of the section RS-TDS RS-TDS-CHALLANS RS-TDS-DUE RS-LIMITS RS-YEARS mark return filed receipt number correction statement filed quarter
source_of_truth:
    - packages/contracts/src/tds.ts
    - packages/core-domain/src/ledger/tds.ts
    - packages/core-domain/src/ledger/tds-rows.ts
    - packages/core-domain/src/ledger/tds-due-rules.ts
    - packages/core-domain/src/ledger/tds-filing.ts
    - packages/core-domain/src/ledger/tds-statement.ts
    - packages/core-domain/src/templates/tds-duty.ts
    - packages/core-domain/src/ports/tds.repository.ts
    - apps/api/src/ledger/tds.controller.ts
    - apps/api/src/ledger/tds.service.ts
    - apps/api/src/ledger/tds-filing.service.ts
    - apps/api/src/ledger/tds-rule-uses.ts
    - packages/adapters-db-mongo/src/migrations/accounts-once-keys.ts
    - packages/adapters-db-mongo/src/migrations/tds-deductions-tied.ts
    - packages/adapters-db-mongo/src/migrations/tds-challans-by-line.ts
    - apps/admin/src/app/features/accounts/tds-deduct.ts
    - apps/admin/src/app/features/accounts/tds-payable-page.ts
    - apps/admin/src/app/features/accounts/tds-filed-popup.ts
    - apps/admin/src/app/features/business/business-receipt-popup.ts
---

# TDS

TDS (tax deducted at source) is income tax that the payer keeps back from a payment and pays to the government for the payee. The books meet it on both sides: the company deducts it from what it pays suppliers, landlords and staff, and business customers deduct it from what they pay the company. Accountants use Accounts › **TDS payable** for both; developers find the rules in `packages/core-domain/src/ledger/tds.ts` and the service in `apps/api/src/ledger/tds.service.ts`.

No section, rate, limit, due day, year or quarter is written in code. Each comes from a [tax rule set](./tax-rule-sets.md) the company has installed, read by the day of the payment.

## Terms

| Term           | Meaning                                                                                                                                                                                  |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Section        | The provision a payment is deducted under. A section is one or more entries of `RS-TDS` with the same name and code.                                                                     |
| Base           | What TDS is worked on: the bill before GST.                                                                                                                                              |
| Deduction      | One payment's TDS, kept with the payment (`tdsDeductions`).                                                                                                                              |
| TDS payable    | The ledger (role `tds_payable`) that holds deducted tax until a challan pays it.                                                                                                         |
| Challan        | The bank's receipt for tax paid to the government, known by its challan identification number (CIN).                                                                                     |
| TAN            | The company's tax deduction account number, kept on Settings › Company.                                                                                                                  |
| 26Q            | The quarterly return of TDS on payments other than salary: Form 140 for sums paid or credited from 1 April 2026. The page gives its working; the return itself is filed outside the app. |
| TDS receivable | The ledger (role `tds_receivable`) that holds tax customers deducted, which the company claims against its own income tax.                                                               |
| 26AS, AIS      | The income-tax department's statements of tax deducted in the company's name.                                                                                                            |
| Deductor class | Who is deducting: an individual or HUF, a firm, or a company. It comes from the kind of business on Settings › Company.                                                                  |

## The rule data TDS reads

| Rule set          | What TDS reads from it                                                                                                                                                                                                                                |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RS-TDS`          | The sections: name, code, rate, limit and what the limit counts, the deductor classes, the deductor test, and the higher rate for a payee without a PAN. Also the section salary TDS goes under, and the interest rates on TDS deducted or paid late. |
| `RS-LIMITS`       | The preceding-year turnover limits that a deductor test names.                                                                                                                                                                                        |
| `RS-TDS-CHALLANS` | The section code each section is paid and returned under, and whether company payees' TDS goes on a challan of its own.                                                                                                                               |
| `RS-TDS-FORMS`    | What each TDS statement is called on a day: Form 26Q, or Form 140 from 1 April 2026.                                                                                                                                                                  |
| `RS-TDS-DUE`      | The day a month's TDS is due, the months a TDS return period closes on, and the last day to apply for a TAN.                                                                                                                                          |
| `RS-YEARS`        | Income tax's year (`income_tax_year_start`): the year a yearly limit counts in, its last month, and the year a return period is numbered in. Also how many years a correction of a return is taken (`tds_correction_years`).                          |

An entry applies by its own law dates to a payment of that date. A section renumbered from one date is two entries with the same key: a payment before the date is deducted under the old code and a payment from it under the new one. [Tax rule sets](./tax-rule-sets.md#rs-tds-tds-sections) lists the entries each set ships with.

## Deducting TDS on a payment

### Where it is offered

**Deduct TDS** is a tick box in the three pop-ups that **Record payment** opens:

| Paying           | Opened from                                         | Deduction kept under |
| ---------------- | --------------------------------------------------- | -------------------- |
| A purchase entry | Purchases › Purchase entries                        | `supplierPayment`    |
| An expense bill  | Purchases › Expense bills, on the bill              | `expenseBillPayment` |
| A self-invoice   | Accounts › Vouchers › Self-invoices, on the invoice | `selfInvoicePayment` |

Money paid to a supplier before their bill (an advance) carries no TDS.

Ticking the box shows two fields:

- **Section**: the sections in force on the payment's day for the company, each shown as code, name and rate.
- **Worked on (before GST)**: filled with what is left to pay of the bill, before GST and less the supplier's credit notes, and editable.

The pop-up then asks the API what the payment's TDS is and shows one of two lines:

- "TDS at 2% on ₹40,000.00: ₹800.00", with a second line when the payment crosses the section's yearly or monthly limit, and "No PAN on the supplier" with the rate used when the higher rate applies.
- "Under the section's limits (paid ₹… so far this year): no TDS on this payment." Nothing is deducted.

While the box is ticked, the payment cannot be saved until the API has answered. With no section or no amount, the pop-up says "Pick the TDS section and its amount, or untick Deduct TDS." When the API cannot be reached, it says that the TDS could not be worked out; when the API refuses, it says why (`tds_problem_…`). Unticking the box always frees the payment, which then carries no TDS.

The TDS is worked out again when **Paid on**, the bill or the payee changes. A section that is not in force on the new day is cleared, and the pop-up asks for one again.

### What the amount to pay says

The pop-up's amount starts at all that is owed. With a TDS that applies, it becomes what is owed less the TDS. An amount a person typed stays as typed while it fits beside the TDS; one that would settle more than is owed is brought down to what fits. Unticking the box offers all that is owed again, unless an amount was typed.

### A bill paid in parts

TDS is worked once on each rupee of a bill. The pop-up sends the paper it is paying (`paperId`), and the quote says how much of it earlier payments that stand already had TDS worked on (`workedOnPaperINR`). The block then offers no more than the rest:

| Payment of a bill of ₹1,00,000 and 18% GST, to a contractor company | Offered to work on | TDS at 2% |
| ------------------------------------------------------------------- | ------------------ | --------- |
| First part, ₹40,000                                                 | ₹1,00,000          | ₹2,000    |
| Second part                                                         | ₹0                 | none      |

The first part offers the whole of what is left, so the bill's TDS is taken with it. An accountant who spreads the TDS over the parts types each part's own share instead; the next part then offers what is left. When nothing is left, the box says "TDS on this whole bill was deducted earlier. Untick Deduct TDS to pay the rest.", and the payment is recorded without it.

A [set-off with the business](../admin/businesses-and-zones.md#set-off) counts like a payment, both ways: what it had TDS worked on is not offered again with the bill's payment, and its own pop-up offers only what of each bill had none. A set-off deducts once for all the bills it settles, so each bill has its share of that amount, by what was settled of it before GST (`TdsService.workedOn`).

A cancelled payment, or a set-off reversed, gives back what its TDS was worked on. An amount typed for one bill is not carried to another one picked in the same pop-up.

### Which suppliers

The sections in `RS-TDS` are for payees in India. A supplier recorded as abroad is refused (`tds_supplier_abroad`), in whatever currency the bill is, and so is a payment sent with TDS for one. Section 195 is not part of the app ([Expense bills](./expense-bills.md)).

### What counts towards a limit

What was paid so far is counted before GST, as the TDS is: each earlier payment counts its share of its bill before GST. A bill settled by a [set-off with the business](../admin/businesses-and-zones.md#set-off) counts on the set-off's day, as if it had been paid then. It is counted for the person, not the record: payments under every supplier record with the payee's PAN are added up. When a payment crosses the yearly limit and earlier payments of the year carried no TDS, the block also says how much they came to and what the TDS on the whole would be. It takes nothing by itself; the accountant can type that amount.

Under the first line the block adds what the quote says about the company:

| Line                                   | Shown when                                                                                                                                                                                                                         |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Not required this year…"              | The company has no duty under the section this year (`duty.required` is false): its confirmed turnover for the year before is within the section's limits, or it deducts under the main sections instead. Deducting stays allowed. |
| "The turnover for … is not confirmed…" | The year's turnover is not confirmed on Settings › Company › Turnover by year, so deducting is taken as required.                                                                                                                  |
| "The company has no TAN yet…"          | `tanMissing`: TDS can be deducted, and its challan waits for the TAN.                                                                                                                                                              |

A section deducted once a year shows a tick box, **This is the tenancy's last payment**. Until the year's last month or that tick, the block says that nothing is deducted now (`deferred`). The tick is sent with the quote and with the payment as `tenancyEnds`.

Only a TDS that applies is sent with the payment.

### Which sections are offered

`AccountsTemplatesService.tdsSectionsOn(day)` returns the entries of `RS-TDS` that:

1. are in force on the day;
2. are for the company's kind and its deductor class (`kindEffects(kind).tdsDeductorClass`: a proprietorship is `individual_huf`, a partnership or LLP is `firm`, a private limited or one person company is `company`);
3. deduct tax (`tds.effect` is `deduct`). Entries that raise a rate (`higher_rate`), collect tax on a sale (`collect`), name the section of salary TDS (`salary`) or give an interest rate (`interest`) are never offered as a section. Nor is an entry marked `deductedFrom: us`, which only others deduct from the company ([On the receipt](#on-the-receipt)).

Entries with the same name and code are one choice (`tdsChoices`). A section with a limit per payment and a limit per year is two entries offered as one choice that counts against both.

### Whether the company has to deduct

Each entry carries a deductor test (`tds.test`), and `tdsDuty` works out the company's duty under it:

| Test                       | The company has to deduct when                                                                                             |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `always`                   | Always.                                                                                                                    |
| `prev_year_turnover_above` | The preceding year's confirmed turnover crossed any of the `RS-LIMITS` limits the entry names, as in force on the day.     |
| `not_liable_under`         | The company has no duty under any of the entries the test names (a section for payers who fall outside the main sections). |

The preceding year's turnover is the figure confirmed on Settings › Company for the whole PAN, split into business and profession; each limit's `code` says which of the two it measures. A year with no confirmed turnover counts as a duty (`turnover_unconfirmed`), and so does a limits set that lacks the named limits (`limit_unknown`).

The quote carries the answer as `duty`: `required`, the `basis`, the preceding financial year, the turnover confirmed for it and the limits it was measured against. A person who records payments without `accounts.index` is given `required`, the `basis` and the year; `turnover` is null and `limits` is empty. A company with no duty under a section may still deduct by choice.

### How the amount is worked out

`tdsQuote` takes the section, the base, whether the payee has a PAN, and what was paid to the payee so far:

1. **Paid so far.** The payee's paid payment vouchers from the first day of income tax's year to the payment's day, each counted with its own TDS, give the year's figure; those of the payment's month give the month's figure. The year is the one the `income_tax_year_start` entry of `RS-YEARS` gives for the payment's day (`incomeTaxYearOf`); with no entry in force the quote is refused (`income_tax_year_not_installed`).
2. **Limits.** The base is compared with a per-payment limit; the month's figure plus the base with a monthly limit; the year's figure plus the base with a yearly limit. A section with no limits always applies. Otherwise it applies when any limit is crossed, and `crossed` names the first one.
3. **Rate.** The entry's rate. A payee without a PAN pays the higher of that and the no-PAN rate: the entry's own (`tds.noPanRatePercent`) or, when it has none, the rate of the `no_pan_rate` entry in force. The payee's PAN is their own, or else characters 3 to 12 of their GSTIN (`panOf`).
4. **What is taxed.** The whole base. Where the entry says `onExcess`, only the part of the year's amount above the yearly limit, and never more than the base.
5. **The tax.** What is taxed, times the rate, rounded to the rupee.

A section deducted once a year (`tds.deductAt` is `year_or_tenancy_end`) takes nothing before the last month of income tax's year. A quote before then answers `deferred`, and a payment that carries the section is refused (`tds_deducted_at_year_end`). In the year's last month, or when the payment is marked as the tenancy's last (`tenancyEnds`), the year's amount is taxed at the rate, and the tax is never more than that payment.

### What a payment with TDS posts

The amount typed in the pop-up is what leaves the bank. The bill is settled by that amount and the TDS together:

| Ledger                     | Debit             | Credit |
| -------------------------- | ----------------- | ------ |
| Suppliers                  | amount paid + TDS |        |
| The bank or cash paid from |                   | amount |
| TDS payable                |                   | TDS    |

The deduction is saved in the payment's own transaction with the section's key, code and name, the base, what the rate was applied to when that is not the base (`taxedINR`: the part above the year's limit, or the rent of the year), the rate, the amount, the payee's name and PAN, the document that paid (`source`), and the rule entry it was worked out under (`rule`: the rule set's version and the entry's place in it). The entry reference is kept as issued: a later version of `RS-TDS` never changes it, and it is what a newer version is weighed against before it is installed ([Tax rule sets](./tax-rule-sets.md#what-a-newer-version-would-change)). One document has at most one deduction: `tdsDeductions` has a unique index on the source's type and id, so a payment sent twice keeps one. Reversing or cancelling the payment marks its deduction reversed in the same transaction, and a reversed deduction leaves TDS payable, the 26Q working and the challan matching.

A payment voucher's print shows its deduction ([Self-invoices](./self-invoices.md#tds-on-the-vouchers-print)).

### Worked example

A tailoring contractor's bill is ₹47,200: ₹40,000 before GST. It is paid on 12 June 2026, and nothing was paid to the contractor earlier in the year. Under the entry in force that day for a contractor who is not an individual, the rate is 2% with limits of ₹30,000 a payment and ₹1,00,000 a year.

1. The base, ₹40,000, crosses the per-payment limit, so TDS applies to the whole base: ₹800.
2. The accountant types ₹46,400 as the amount. With the TDS it settles the bill's ₹47,200.
3. The payment posts Suppliers Dr ₹47,200, Bank Cr ₹46,400, TDS payable Cr ₹800.
4. TDS payable shows a row for June 2026 under the section's code and line, ₹800, due on the day the `TDS-PAYMENT` entry in force gives for June.
5. Recording the challan posts TDS payable Dr ₹800, Bank Cr ₹800.
6. The 26Q working for the quarter lists the deduction with the contractor's PAN and the challan it was paid by.

## TDS payable and challans

Accounts › **TDS payable** (`/accounts/tds`) opens for anyone with `accounts.index` who has every location. Its first table has one row for each month, section, line of the section and class of payee ([the rows](#a-row-for-each-line-and-class-of-payee)):

| Column         | Shows                                                                                                      |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| Month          | The month the tax was deducted in.                                                                         |
| Section        | The section's code and, where the section has lines, the line's section code and name and whose TDS it is. |
| Deducted       | The month's deductions under the section, reversed ones left out.                                          |
| Due            | The due day from `RS-TDS-DUE`, in red once it has passed with tax still unpaid.                            |
| Paid (challan) | Each challan: amount, CIN and day paid.                                                                    |
| —              | **Record the challan**, while the row is not paid in full (needs `accounts.edit`).                         |

### A row for each line and class of payee

Section 393 of the 2025 Act covers rent, contractors, fees and more, so its code alone does not say what was paid. The tax portal and the TDS return tell them apart by a section code, and a challan is made for company payees or for others, never for both ([ITNS 281N, questions 5 and 10](https://www.incometax.gov.in/iec/foportal/help/all-topics/e-filing-services/create-challan-through-pan-login-itns281n-faq)). `RS-TDS-CHALLANS` holds both facts as dated entries: an entry's key is the section's key in `RS-TDS`, its code is the section code, and `challan.companyPan` is the fourth letter of a company's PAN where company payees stand apart.

`onTdsLines` gives each deduction its line and its class of payee by the entry in force on the deduction's own day, and `tdsPayableRows` groups by them:

- a payee whose PAN has the entry's letter in fourth place is in **Company payees**; everyone else, a payee without a PAN included, is in **Other payees**;
- an entry with no letter (`companyPan` null) keeps all payees in one row;
- a section with no entry in force, such as a 1961 Act section or salary TDS, has one row a month.

For example, November has a contractor company's ₹800, a contractor firm's ₹1,000 and a person's rent of ₹6,000, all under 393. The table shows three rows: 393 · 1009 ₹6,000 (other payees), 393 · 1024 ₹800 (company payees) and 393 · 1024 ₹1,000 (other payees). A challan of ₹800 recorded on the second row pays the company's deduction and no other.

A challan that names no line, in a month whose section has several rows, stands in a row of its own with the note that it is on no line: it pays nothing until it is undone and recorded on the row it pays.

### Salary TDS

Salary TDS joins the same table. Each payroll run that is posted or paid adds one row for its month, and its challan is recorded here. The row's section is the code of the `salary` entry of `RS-TDS` in force on the month's first day (`salaryTdsCode`), so the section changes with the law as a data change. With no such entry installed for a month that has salary TDS, the page is refused with `tds_salary_section_not_installed`. Before it undoes a posted run, payroll asks `TdsService.salaryTdsPaid(month)` whether a challan that stands paid the month's salary TDS. The salary return (24Q) stays on Payroll › Statutory returns ([Payroll rules](./payroll-rules.md#statutory-returns)).

### The due day

Each row has the due day of its month and its sections. `tdsRowSections` names the row's sections by their keys in `RS-TDS`, from its line or, where it has none, from its section code, and `tdsDueOn(entries, 'TDS-PAYMENT', month, sections)` picks the rule in this order:

1. the rules that name every section of the row (`due.sections`), then the rules that name none;
2. among those, a one-off extension for that month (an entry whose `due.period` is the month);
3. otherwise the standing rule in force on the month's first day, with a rule for that calendar month (`due.months`) ahead of the general one.

`dueDayOf` counts the day as the rule says: `due.day` of the month `due.monthsAfter` months later, moved back to the month's last day when the month is shorter; or `due.daysAfter` days from the month's last day.

| TDS on                                                                                                                                                   | Due                                           | For November | For December | For March |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------ | ------------ | --------- |
| Property, and rent, contract work, fees or commission paid by an individual with no other TDS duty (Form 26QB, 26QC or 26QD; Form 141 from 1 April 2026) | Within 30 days from the end of the month      | 30 December  | 30 January   | 30 April  |
| Everything else, salary included                                                                                                                         | The 7th of the next month; 30 April for March | 7 December   | 7 January    | 30 April  |

A row that holds both kinds takes the earlier, general day. With no rule for a month in the table, the page is refused with `tds_due_dates_not_installed`.

### When the list cannot be shown

The list needs three rule sets installed besides `RS-TDS-CHALLANS`, which installs itself when it is first read: the due-date rules (`tds_due_dates_not_installed`), the TDS sections with their `salary` entry (`tds_salary_section_not_installed`) and the law years (`income_tax_year_not_installed`). When one is missing, the table says so in words in place of its rows and shows **Open Accounts templates**, which leads to Settings › Accounts templates, where the rule set or a waiting newer version of it is installed. A company that has law updates wait for a person meets this after a release that brings a newer `RS-TDS`; the same waiting version is a row on the Worklist for people who may install templates ([How rule sets and templates install](./accounts-templates.md#how-rule-sets-and-templates-install)).

### Recording a challan

1. Open Accounts › **TDS payable** and press **Record the challan** on the row the challan pays.
2. Check **Amount** (filled with what is still unpaid), **Paid on**, the **CIN** from the bank's challan receipt, and **Paid from** (a bank account).
3. When the tax was paid late, type the interest the challan shows in **Interest paid on this challan**. The line under it gives the rates in force on the day paid, read from `RS-TDS` (`GET /admin/accounts/tds/interest-rates?day=`).
4. Press **Record the challan**.

The API then:

1. refuses a month that is not a calendar month (`month_shape`), a day after today (`paid_in_future`) or before the month of the tax (`date_before_event`), a ledger that is not a bank account (`cash_move_needs_bank`), and books with no location to post at (`books_need_a_location`);
2. finds the row the challan pays by `month`, `code`, `line` and `payee`. A call that names no line is taken when the month and section have one row, and refused when they have several (`tds_challan_line_needed`);
3. answers with the challan already recorded when one stands for the same row and CIN ([A challan is recorded once](#a-challan-is-recorded-once));
4. refuses an amount above what the row still owes (`tds_challan_over_due`, with the amount owed): its deductions that stand, salary TDS included, less the challans that stand (`tdsOwedPaise`);
5. refuses a challan while Settings › Company has no TAN (`tds_tan_missing`), unless every deduction it pays is under an entry paid by the deductor's PAN (`tds.tanNeeded` is false). Salary TDS always needs the TAN;
6. posts a payment voucher on the day paid: TDS payable Dr (the partners' own ledger for what pays their TDS; `partnersPartPaise`), the bank Cr, with source `tdsChallan` and the CIN as its number, at the default stock location. When that day's month is shut, the first open day is [offered for the entry](./periods-and-locks.md#who-accepts-the-first-open-day) and the challan keeps the day it was paid;
7. saves the challan (`tdsChallans`) with its line and payees in the same transaction and works out again which challan pays each of the month's deductions of the section ([the challan of a deduction](#the-challan-of-a-deduction)); what is owed is checked once more on the figures the transaction itself reads;
8. writes `tds.challan.record` to the edit log in that transaction as well, so a challan never stands without the line that says who recorded it.

Interest paid on the same challan for paying late is sent as `interestINR`. It is debited to **Interest on late statutory payments** (role `late_payment_interest`, under Indirect expenses, made at first use) and the bank pays both sums. The amount is the one the challan shows; the app does not work it out. The rates the law sets are kept as dated entries of `RS-TDS` (`interest_late_payment`, `interest_late_deduction`) for the accountant to read.

One bank challan that pays several rows is recorded once for each row it pays, each with the same CIN and its own share of the amount.

### A challan is recorded once

A challan stands once for its month, section, line, class of payee and CIN. The CIN is compared by its letters and digits in capitals (`challanCinKey`), so the same CIN typed with spaces or dashes is the same challan; the compared form is saved with the challan as `cinKey`.

| What is sent                                                        | What happens                                                                                                                                 |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| The same challan again (a second press, a retry)                    | The API answers with the challan recorded. Nothing more is posted.                                                                           |
| The same challan from two people or two API copies at the same time | One is recorded. The other's save is refused by the unique key, its entry leaves with its transaction, and it answers with the one recorded. |
| The same row and CIN with another amount, day or bank               | Refused with `409 tds_challan_already_recorded`. Undo the recorded one first, then record it again.                                          |
| The same challan after its undo                                     | Recorded again: an undone challan does not count.                                                                                            |

The rule is a unique index on `tdsChallans` (`month`, `code`, `line`, `payee`, `cinKey`) over the challans that are not undone, listed in `once-per.ts`. Release step `0056-accounts-once-keys` gives each earlier challan its `cinKey`, names any month and section that holds a CIN twice for a person to undo the extra one, and builds the index once none does. `0138-tds-challans-by-line` puts the index with line and payee in the place of the one without them ([Release steps](../deployment/release-steps.md)).

### The challan of a deduction

The 26Q names the challan that paid each deduction. A row's standing challans pay that row's deductions and no other's, the first paid challan first (core `challanTies`). A challan of exactly one waiting deduction's amount pays that deduction; otherwise the oldest deduction goes first:

- a deduction already matched keeps its challan;
- a reversed deduction frees what its challan held for it;
- a deduction paid from the last of one challan and the first of the next is named by the one that completed it;
- a deduction the money left over can't cover in full waits, with those after it, for the next challan.

The match runs in the transaction of whatever changes the month: a challan recorded or undone, a deduction kept with a payment or reversed with it. `TdsRepository.claimMonth` reads the month's deductions and challans inside that transaction and writes to each deduction read, so two changes at the same moment take turns. `challanId` on the deduction is the result. Release step `0090-tds-deductions-tied-to-challans` works the match out once for the months already there.

A challan recorded without a line keeps the deductions it was matched to. It belongs to a row when its month has only that one, or when its deductions are all of one row and come to exactly its amount (`challanRow`). Any other is named by release step `0138-tds-challans-by-line`, with the deductions it was matched to, for a person to undo and record on its row.

### Undoing a challan

A challan recorded wrongly is undone on Accounts › **TDS payable**: **Undo** beside the challan, with a reason (`POST /admin/accounts/tds/challans/:id/undo`, `accounts.edit`). Its voucher can't be edited or reversed on Accounts › Vouchers.

1. The payment is turned round by a linked reversal, dated today unless another day is sent, keyed so a second press posts nothing.
2. The challan takes its `undone` mark (who, when, why and the reversing entry), only while nobody has undone it. An undone challan pays nothing and stays on record.
3. The deductions it paid are free again: another challan of the month with money left takes them, and otherwise the month shows as due and the right challan can be recorded.

It is refused when an accepted bank line is matched to the payment (`undo_bank_matched`), when dated after today (`undo_in_future`) and before the challan's own day. The edit log keeps `tds.challan.undo`, written in the undo's own transaction. The posting's key follows the challan's own id, so the undo turns round exactly the entry that challan posted.

### Deducting before the company has a TAN

TDS may be deducted while the company has no TAN. The quote says so with `tanMissing`, and Accounts › Reports › Statutory dues (`GET /admin/accounts/statutory-dues`) names the month of the first deduction under a TAN and the last day to apply, from the `TAN-APPLY` entry in force for that month ([Statutory dues](./payroll-rules.md#statutory-dues)). Entries paid by PAN never count towards it.

## The 26Q working

The second table on the page lists one quarter's deductions for the CA's 26Q: date, deductee, PAN ("No PAN" in red when the payee gave none), section with its section code (`line`), what the rate was applied to, rate, tax, the payment's number and the challan that paid it (its CIN and day; "Not paid by a challan yet" while none covers it). **Quarter** offers the return periods of this income-tax year and the one before, and an older one whose return was marked filed for as long as a correction of it is taken. It opens on the one today falls in. **Export** saves the table as `Form-<form>-<quarter>.csv`.

The table's title names the return as the law calls it for the quarter chosen (`TdsQuarter.form`, read from `RS-TDS-FORMS` on the quarter's last day): Form 140 from April 2026, Form 26Q for the quarters before. With no name in force the title has none, and the file is `TDS-<quarter>.csv`.

`2026-Q3` means the third return period of the income-tax year that starts in 2026. Neither the year nor the periods are written in code or in the browser: the year is the `income_tax_year_start` entry of `RS-YEARS`, and `tdsReturnPeriods` reads the months each `TDS-RETURN` entry of `RS-TDS-DUE` closes on and cuts the year's months into periods. `GET /admin/accounts/tds/quarters` gives the page the periods to offer, each with its name, its first and last day and whether today falls in it. A quarter the rules do not give is refused (`tds_quarter_unknown`).

Each row carries its challan's CIN and day paid (`challan`), read from the challan each time, for the return's challan column. The export has both.

### A quarter's return, marked filed

The return itself is filed on the income-tax portal. **Mark return filed**, beside the quarter once it is over and holds a deduction, records that it was: the receipt number (10 to 20 characters), the day and the acknowledgement (`POST /admin/accounts/tds/filings`, `accounts.edit`). The quarter stays open afterwards. A payment that comes to light later is entered on its own day, and a deduction or a challan can still be undone.

1. The day is after the quarter's last day and not after today (`tdsFiling.filedOn` in the [date rules](../admin/date-rules.md)). It opens on today.
2. What the return held is worked out for that day (`tdsReturnOn`): the deductions and challans entered by the end of it and not undone by then. The window shows their count and amount, and sends them along; figures that changed meanwhile are refused (`tds_quarter_changed`), so nothing is filed unread.
3. An earlier quarter the page offers, with a deduction that stands and no return, is marked first (`tds_earlier_quarter_unfiled` names the oldest).
4. The filing is kept in `tdsFilings` under the quarter's own name, so two presses at once leave one. The same receipt and day sent again answers with what stands; another one is refused (`tds_quarter_filed`).

The edit log keeps `tds.return.filed`. The filing keeps the count, the amount, the ids of the deductions and challans it held, and the marker's name as it was that day; none of these follows a later change.

#### After the filing

`GET /admin/accounts/tds/filings` compares what stands on the portal with the papers each time it is read (`changedAfterFiling`), so nothing has to be reported to it:

| On the list                                              | When                                                                |
| -------------------------------------------------------- | ------------------------------------------------------------------- |
| **New deduction**, and "After the filing" on its 26Q row | A deduction that stands and was not in the return                   |
| **Deduction undone**                                     | One that was in the return, whose payment was reversed or cancelled |
| **Challan undone**                                       | One that was in the return and was undone                           |

A deduction entered and undone again before the correction is on no list, because the portal never saw it. A reversed payment leaves `undone` on its deduction (when, by whom and why) in the payment's own transaction.

**Mark correction filed** opens the same window. Its day is not before the last filing's. The correction is added after the return, which stays as it was filed, and the list starts again from the correction; the edit log keeps `tds.return.corrected`.

The note above the list names the last day a correction is taken: `tds_correction_years` of `RS-YEARS` counted from the end of the income-tax year in which the return was due (`tdsCorrectionUntil`). It names no day where the rule sets hold no limit for the quarter. A correction filed after that day is still recorded, on its true day.

**Example.** October to December 2026 holds ₹3,000, ₹4,000 and ₹1,000 of TDS, and its return is filed on 25 January 2027 with 3 deductions of ₹8,000. On 3 February a payment of 20 December is entered with ₹1,000 of TDS. The return stays at ₹8,000, the list shows the ₹1,000, and its correction, taken until 31 March 2029, is filed with 4 deductions of ₹9,000.

## TDS that customers deduct

### On the receipt

A business customer may pay less than it owes and deduct the rest as TDS. On a business account's **Record a receipt** pop-up, the optional **Customer deducted TDS** box takes the amount and the section the customer deducted under, as their certificate names it. The pop-up offers what a customer pays a shop for: goods, work on a contract, fees, commission, and sales through an e-commerce operator.

The sections are those of `RS-TDS` in force on the day the money was received, each with its name and its number: 194Q, 194C, 194J, 194H and 194-O for a day up to 31 March 2026, and section 393 for a later day. `GET /admin/accounts/tds/from-us?day=` gives them (`tdsSectionsFromUs`), whatever class the customer deducts in. A section picked before the day is changed stays picked, under its number of the new day. While a day's sections are still being read, a receipt with TDS can't be saved.

The receipt then settles the customer's orders by the money received and the TDS together. Its voucher adds two lines to the receipt's own:

| Ledger         | Debit | Credit |
| -------------- | ----- | ------ |
| TDS receivable | TDS   |        |
| Customers      |       | TDS    |

TDS receivable (role `tds_receivable`, under Loans and advances) is made at first use. The deduction is saved in `tdsReceivables` in the receipt's transaction, with the customer, the section, the amount and the receipt. It also keeps the key of the `RS-TDS` entry the section was picked as (`key`), since every section is 393 from 1 April 2026: the key tells goods from contract work. A receipt keeps the section it was booked with, and one booked before the key was kept has none.

### In a set-off

**Record a set-off** has the same box, with the sections of the set-off's day. The customer's orders are settled by the set-off and the TDS together, in the set-off's one journal voucher. For ₹50,000 set off with ₹900 kept back:

| Ledger         | Debit   | Credit  |
| -------------- | ------- | ------- |
| Suppliers      | ₹50,000 |         |
| TDS receivable | ₹900    |         |
| Customers      |         | ₹50,900 |

The row in `tdsReceivables` carries the set-off's JV number and day. Undoing the set-off marks it undone and gives the ₹50,900 back to the orders. TDS that we deduct from the same business can go in the same set-off ([Set-off](../admin/businesses-and-zones.md#set-off)).

### Deducted from us

The third table on Accounts › **TDS payable**, **Deducted from us**, lists the chosen quarter's deductions by customers: date, customer, section, tax, the receipt or set-off, and a tick box **In 26AS** that reads "Shows in 26AS" or `Not yet`. A deduction the statement does not show is one to chase with the customer.

A deduction is ticked in two ways:

- **By hand**: tick the box (`accounts.edit`). The day is kept as `in26asOn`; unticking clears it.
- **From a file**: **Import 26AS or AIS file**.

### Importing a 26AS or AIS file

1. Download the statement: the 26AS text file from TRACES (unzip it and choose the `.txt` file inside), or the AIS's TDS details as CSV from the income-tax portal.
2. Press **Import 26AS or AIS file** and choose the file. The browser reads it and sends its text; the file itself is not stored.
3. Read the result line, "3 of the 5 deductions in 26AS.txt ticked as shown in 26AS.", and the table **In the file, but nothing ticked**.

`readTdsStatement` recognises the two formats:

| Format | Recognised by                                                 | Read as                                                                                                                                                                                                |
| ------ | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 26AS   | A line starting `PART-I`                                      | Fields separated by `^`. A deductor line gives the name and TAN; the transaction lines under it give section, date, booking status, amount and tax.                                                    |
| AIS    | A heading row with a tax-deducted column and an amount column | A CSV. A row without a deductor or section takes them from the group row above it. A row without a day is a source's own line or a total and is passed over. A source written "NAME (TAN)" gives both. |

A file that is neither is refused (`tds_statement_unreadable`).

`matchTdsStatement` then matches each statement row to one deduction, and each deduction to one row. A row matches a deduction when all of these hold:

- the same return period, read from `RS-TDS-DUE` for each day (`tdsReturnPeriod`). A file whose days fall in a month with no return rule is refused (`tds_due_dates_not_installed`);
- the same party by name, compared word by word after "M/s", "Pvt", "Ltd", "LLP" and similar words are set aside (a business account keeps no TAN);
- the same section, or either side written as section 393 or one of its four-digit payment codes (1001 to 1099);
- the same tax within ₹1.

Rows that tick nothing are listed with the reason:

| Reason           | Meaning                                                                        |
| ---------------- | ------------------------------------------------------------------------------ |
| `not_final`      | The statement's booking status is neither final (F) nor provisional (P).       |
| `not_ours`       | No deduction here matches the row.                                             |
| `already_ticked` | The matching deduction was ticked before.                                      |
| `unreadable`     | The row's day or an amount can't be read. It is named by its line in the file. |

An import writes one edit log entry (`tds.receivable.import`) with the format and the counts. A file imported twice ticks nothing the second time.

## TDS elsewhere in the books

- **Salary.** Payroll works out TDS on salary from its own rule versions and posts it to TDS payable with the run. See [Payroll rules](./payroll-rules.md#income-tax-on-salary).
- **Partners.** The year close deducts TDS on the interest and remuneration a firm credits to its partners, at the rate of the `partner_payments` entry, and posts it to its own ledger (role `tds_payable_partners`). Each partner's is kept as a deduction (`partnerShare`) dated the year's last day, so it has a row in TDS payable, a due day and a line in the 26Q working. Its challan is recorded like any other and is posted against that ledger. See [Year close](./year-close.md#sharing-a-firms-or-llps-profit).
- **Corrections.** A demand, interest or late fee for an earlier period is entered as a [government correction](./government-corrections.md).
- **The switch.** Settings › Features lists **TDS on payments**. It cannot be switched off while a deduction that is not reversed exists ([Accounts templates](./accounts-templates.md#feature-switches)).

## API

All routes are under `/admin/accounts/tds`.

| Method | Path                    | Permission                                             | Does                                                                                |
| ------ | ----------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| GET    | `/choices?day=`         | `accounts.index` or `purchase.payment`                 | The sections a payment on a day can deduct under, each with the company's duty      |
| GET    | `/from-us?day=`         | `accounts.index`, `order.payment` or `business.settle` | The sections a customer can have deducted under from what it paid on a day          |
| GET    | `/quote`                | `accounts.index` or `purchase.payment`                 | Whether TDS applies to a payment, the rate and the amount                           |
| GET    | `/payable`              | `accounts.index`                                       | Each month, section, line and class of payee: deducted, due day, challans           |
| POST   | `/challans`             | `accounts.edit`                                        | Record a challan and post it, once                                                  |
| POST   | `/challans/:id/undo`    | `accounts.edit`                                        | Undo a challan recorded wrongly                                                     |
| GET    | `/quarters`             | `accounts.index`                                       | The return periods of this income-tax year and the one before, with their days      |
| GET    | `/interest-rates?day=`  | `accounts.index`                                       | The interest rates on TDS deducted or paid late in force on a day                   |
| GET    | `/26q?quarter=`         | `accounts.index`                                       | A return period's deductions                                                        |
| GET    | `/filings?quarter=&on=` | `accounts.index`                                       | Where a quarter's return stands: what one filed on a day holds, and what came after |
| POST   | `/filings`              | `accounts.edit`                                        | Mark a quarter's return, or its next correction, as filed                           |
| GET    | `/receivable?from=&to=` | `accounts.index`                                       | TDS customers deducted in a period                                                  |
| POST   | `/receivable/import`    | `accounts.edit`                                        | Tick **In 26AS** from a 26AS or AIS file                                            |
| POST   | `/receivable/:id/26as`  | `accounts.edit`                                        | Tick or untick one deduction                                                        |

`/choices`, `/from-us`, `/quote`, `/quarters` and `/interest-rates` read only rule data and open with the permission alone. Every other route covers the whole company and needs every location; anyone else gets `403 location_out_of_scope` ([the place guard](../backend/security-and-identity.md)).

### The quote

`GET /quote` takes `key` (any entry key of the section), `baseINR`, `supplierId`, `day` and, where it applies, `tenancyEnds`.

| Field              | Meaning                                                                         |
| ------------------ | ------------------------------------------------------------------------------- |
| `applies`          | TDS is due on this payment.                                                     |
| `crossed`          | The limit the payment crosses: `payment`, `month`, `year`, or null.             |
| `ratePercent`      | The rate used, the no-PAN rate included.                                        |
| `taxedINR`         | What the rate is applied to.                                                    |
| `amountINR`        | The TDS, in whole rupees.                                                       |
| `noPan`            | The payee has no PAN.                                                           |
| `paidThisYearINR`  | Paid to the payee so far this income-tax year, TDS included.                    |
| `paidThisMonthINR` | The same for the payment's month.                                               |
| `tanMissing`       | The section needs a TAN and the company has none.                               |
| `duty`             | Whether deducting is required this year, and the turnover and limits behind it. |
| `deferred`         | Nothing is deducted before the year's last month or the tenancy's last payment. |

### Refusals

| Code                               | Meaning                                                                                    |
| ---------------------------------- | ------------------------------------------------------------------------------------------ |
| `tds_section_unknown`              | The key is not a section in force on the day for the company.                              |
| `tds_supplier_unknown`             | The supplier does not exist.                                                               |
| `tds_no_pan_rate_not_installed`    | The payee has no PAN and the installed rule set gives no rate for that.                    |
| `tds_under_limit`                  | A payment carries TDS that the limits do not call for.                                     |
| `tds_deducted_at_year_end`         | The section is deducted once, in the year's last month or with the tenancy's last payment. |
| `tds_due_dates_not_installed`      | `RS-TDS-DUE` has no rule for a month in question.                                          |
| `tds_quarter_unknown`              | The income-tax year has no such return period.                                             |
| `tds_quarter_filed`                | The quarter was marked filed, or corrected, by someone else meanwhile (409).               |
| `tds_quarter_changed`              | The count or the amount is not what the return held on its day (409).                      |
| `tds_quarter_empty`                | No deduction of the quarter had been entered by the day.                                   |
| `tds_earlier_quarter_unfiled`      | An earlier quarter has deductions and no return; the refusal names it (409).               |
| `income_tax_year_not_installed`    | `RS-YEARS` has no income-tax year in force on the day.                                     |
| `tds_salary_section_not_installed` | `RS-TDS` has no `salary` entry in force for a month that has salary TDS.                   |
| `tds_challan_already_recorded`     | A challan stands for the row and CIN with another amount, day or bank (409).               |
| `tds_challan_over_due`             | The challan is for more than its row still owes; the refusal carries the amount owed.      |
| `tds_challan_line_needed`          | The month and section have several rows and the challan does not say which it pays.        |
| `tds_tan_missing`                  | A challan needs the company's TAN.                                                         |
| `paid_in_future`                   | A challan is dated after today.                                                            |
| `date_before_event`                | A challan is dated before the first day of its month.                                      |
| `cash_move_needs_bank`             | The challan's **Paid from** is not a bank account.                                         |
| `books_need_a_location`            | No location exists to post the challan at.                                                 |
| `tds_statement_unreadable`         | The file is neither a 26AS text file nor an AIS CSV.                                       |
| `tds_receivable_unknown`           | The deduction to tick does not exist (404).                                                |

## Collections

| Collection       | Holds                                                                                              | Kept unique by                                                       |
| ---------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `tdsDeductions`  | One deduction per payment, with `challanId`, `reversed`, `undone` and `rule`                       | `source.type`, `source.id`                                           |
| `tdsChallans`    | One challan: month, section code, `line`, `payee`, amount, day, CIN, `cinKey`, voucher, `undone`   | `month`, `code`, `line`, `payee`, `cinKey` among challans not undone |
| `tdsFilings`     | A quarter's return as filed, then each correction: receipt, day, count, amount and the ids it held | `_id`, the quarter's name                                            |
| `tdsReceivables` | One deduction by a customer, with `in26as` and `in26asOn`                                          | —                                                                    |

## Changing the rules

A change in a rate, a limit, a section number or a due day is a new entry in the rule set, published as a new version on Settings › Accounts templates. Nothing in the code changes. See [Tax rule sets](./tax-rule-sets.md#how-a-law-change-becomes-a-data-change).

To teach the app a new kind of deduction rule, add the field to `TdsTerms` in `packages/contracts/src/accounts-templates.ts`, read it in `tdsChoices` or `tdsQuote`, and add its publishing check to `ruleSetProblems`.

A newer version of `RS-TDS` is weighed against the deductions that stand before it is installed. `tdsRuleUseSource` (`apps/api/src/ledger/tds-rule-uses.ts`) reports each deduction with the entry it kept, or for a deduction that kept none, the installed version's entry for its key, code and day in the company's deductor class. A deduction a challan has paid counts as kept. The API registers the source with `RuleUseRegistry` and the release step registers the same one, so a version that changes no standing deduction is installed by the release.

## Limitations

- TDS is deducted when a payment is recorded, not when a bill is posted, and an advance carries none.
- A payment that crosses a yearly limit is offered TDS on its own amount. The block names the year's earlier payments that carried none and the amount to type for the whole; for a month's rent that crosses the monthly limit in parts it says nothing of the earlier part.
- A payment that crosses a limit can be saved with the box unticked. Neither the pop-up nor a list says that TDS was due on it.
- The deductions of the sections paid by the deductor's PAN (194-IA, 194-IB, 194M) belong to their own challan-cum-statement, not to the 26Q; the 26Q working lists them with the rest.
- `RS-TDS-CHALLANS` starts on 1 April 2026. A month before it has one row for each section, with company and other payees together.
- The class of payee is read from the PAN on the deduction. A company payee whose PAN was not given counts with the others, and its deduction stays there after the PAN is added to the supplier.
- The interest on a late challan is typed from the challan. The app shows the rates and works no interest out.
- A challan's amount is never above what its row owes, so tax paid in excess by mistake is entered by hand as a journal.
- The entries that raise the rate for a payee who filed no returns, and the entry that collects tax on a sale of goods, are data only: no payment or sale reads them.
- A deduction by a customer that never reaches the statement stays unticked. Nothing writes it off.
- The 26Q return file and Form 16A are prepared outside the app from the working.
- A return marked filed by mistake can't be taken back.
- A challan recorded after the filing for a deduction that was filed unpaid is not on the correction list.
- A deduction undone before `undone` was kept has no moment, so it counts as undone before the return.
