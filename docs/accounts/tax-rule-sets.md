---
title: Tax rule sets
description: "Legal values kept as dated rule data: what a rule set and an entry are, the rule sets that ship, how an entry is looked up by a document's own date, how a law change becomes a data change, and the guard that keeps law values out of code."
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: tax rule set rule data law values dated entries from to source CA review RS-RCM RS-TDS RS-LIMITS RS-TDS-CHALLANS RS-TDS-FORMS RS-TDS-DUE RS-DUE RS-GST RS-HSN-RATES RS-STOCK RS-CARO RS-PARTNERS RS-YEARS RS-LABOUR RS-DOC-FIELDS RS-GSTR1-DOCS RS-GST-RETURNS RS-CASH-EXCEPTIONS RS-MSME entry in force testedOn time of supply invoice date scope kind deductor State overlap rule entry reference impact law change check law-values allowlist
source_of_truth:
    - packages/contracts/src/accounts-templates.ts
    - packages/core-domain/src/templates/rule-lookup.ts
    - packages/core-domain/src/templates/law-values.ts
    - packages/core-domain/src/templates/rules.ts
    - packages/core-domain/src/templates/starter.ts
    - packages/core-domain/src/templates/starter-packs.ts
    - packages/core-domain/src/templates/law-packs.ts
    - packages/core-domain/src/templates/cash-exceptions.ts
    - packages/core-domain/src/templates/small-supplier-rules.ts
    - packages/core-domain/src/templates/tds-duty.ts
    - packages/core-domain/src/ledger/tds-due-rules.ts
    - packages/core-domain/src/gst/gst-law.ts
    - packages/core-domain/src/company/registration-limits.ts
    - apps/api/src/accounts-templates/accounts-templates.service.ts
    - apps/api/src/accounts-templates/rule-use-registry.ts
    - apps/api/src/accounts-templates/template-installs-release.ts
    - apps/api/src/ledger/tds-rule-uses.ts
    - apps/api/src/payroll/pension-law.ts
    - scripts/check-law-values.mjs
    - scripts/law-values-allowlist.json
---

# Tax rule sets

A tax rule set is a list of dated entries that holds what the law says: a rate, a limit, a time limit, a due day, a section number, a list of headings. The books read these entries wherever they need a legal value. Accountants and the CA maintain them on Settings › **Accounts templates**; developers read them through a small set of look-up functions and never write a legal value in code.

This page covers the rule data itself. Making, publishing and installing versions are described in [Accounts templates](./accounts-templates.md).

## Why legal values are data

A law value has a first day, often a last day, and a source. Two values for the same thing can both matter on the same working day: a bill dated last year is judged by last year's limit while today's bill is judged by today's. A constant in code can hold only one of them, and changing it needs a release.

Rule data removes both problems:

- every entry carries its own law dates, so entries for the same thing sit side by side;
- a look-up takes the document's own date, so each document meets the entry that was law on its day;
- a change in the law is a new entry in a new version, published from a screen.

## Rule set, version, entry

A rule set is an accounts template of type `taxRules` with a reference code such as `RS-TDS`.

| Level    | Holds                                                                                                  | Changes how                                                   |
| -------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| Rule set | Its code, name, the kinds of business it applies to, and the list it holds (`list`)                    | Its list is fixed once published                              |
| Version  | A complete copy of the entries, the day it was published (`validFrom`), its source and CA review state | Never: a change is the next version                           |
| Entry    | One legal value with its law dates, source and scope                                                   | Never inside a version: a newer version carries the new entry |

The company uses one installed version of each rule set (`templateInstalls`). The version's `validFrom` is only its publishing day. It never decides what applies on a day; the entries' own dates do.

### What a rule set lists

| `list`           | Holds                                                           | Rule sets                                                                                                                                                                                        |
| ---------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `reverseCharge`  | Services taxed under reverse charge, with rate and expense role | `RS-RCM`                                                                                                                                                                                         |
| `tds`            | TDS and TCS entries with their terms                            | `RS-TDS`                                                                                                                                                                                         |
| `limits`         | Money limits                                                    | `RS-LIMITS`                                                                                                                                                                                      |
| `dueDates`       | Due-day rules                                                   | `RS-DUE`, `RS-TDS-DUE`                                                                                                                                                                           |
| `lawValues`      | Time limits, day counts, percentages, code lists and windows    | `RS-GST`, `RS-STOCK`, `RS-CARO`, `RS-PARTNERS`, `RS-YEARS`, `RS-LABOUR`, `RS-GSTR1-DOCS`, `RS-GST-RETURNS`, `RS-CASH-EXCEPTIONS`, `RS-ITC-BLOCKED`, `RS-TDS-CHALLANS`, `RS-TDS-FORMS`, `RS-MSME` |
| `documentFields` | The lines a document prints                                     | `RS-DOC-FIELDS`                                                                                                                                                                                  |
| `hsnRates`       | The GST rate of an HSN or SAC prefix, by price band             | `RS-HSN-RATES`                                                                                                                                                                                   |

### An entry's fields

`TaxRuleEntry` in `packages/contracts/src/accounts-templates.ts`:

| Field                      | Meaning                                                                                                                                                                                                                                                                                                  |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `key`                      | What the entry is about. Readers ask for a key.                                                                                                                                                                                                                                                          |
| `name`                     | The words a person reads.                                                                                                                                                                                                                                                                                |
| `code`                     | An HSN or SAC, a section number, a document type, or the turnover a limit measures (`business`, `profession`).                                                                                                                                                                                           |
| `ratePercent`              | A rate, 0 when the entry has none.                                                                                                                                                                                                                                                                       |
| `from`, `to`               | The first and last day the entry is law. `to` is null while it still is.                                                                                                                                                                                                                                 |
| `source`                   | The act, rule or notification it comes from.                                                                                                                                                                                                                                                             |
| `caReview`                 | `pending` until the CA confirms the entry, then `reviewed`.                                                                                                                                                                                                                                              |
| `kinds`                    | The kinds of business it applies to; null means every kind the set applies to.                                                                                                                                                                                                                           |
| `states`                   | The GST State codes a State-wise value is for; none means every State.                                                                                                                                                                                                                                   |
| `limitINR`, `limitPer`     | A money limit and what it counts: a `payment`, a `month`, a `year`, or a single amount when empty.                                                                                                                                                                                                       |
| `reverseCharge`            | Whose supplies a reverse-charge entry is for, which buyers it leaves out, and the paper a registered supplier's supply takes.                                                                                                                                                                            |
| `expenseRole`, `alsoRoles` | The ledger role an expense posts to (reverse charge), and the roles of the other ledgers such a service is booked to.                                                                                                                                                                                    |
| `due`                      | A due-day rule: the return, the scheme, the day, how many months after the period, States, months, a one-off period.                                                                                                                                                                                     |
| `days`                     | A value counted in days.                                                                                                                                                                                                                                                                                 |
| `count`                    | A value counted in months, years, working days, kilometres a day, or days before a year starts.                                                                                                                                                                                                          |
| `month`                    | A calendar month the law names (the month a year starts in).                                                                                                                                                                                                                                             |
| `tableRow`                 | The numbered row of a return's table.                                                                                                                                                                                                                                                                    |
| `window`                   | A window around the financial year's end.                                                                                                                                                                                                                                                                |
| `tds`                      | TDS terms: effect, deductor classes, deductor test, on excess, no-PAN rate, form, whether a TAN is needed, when deducted. The effect is `deduct` (a section of a payment), `collect`, `higher_rate`, `salary` (the section salary TDS goes under) or `interest` (interest on TDS deducted or paid late). |
| `field`                    | A document line and whether it is always printed (`locked`) or on by default (`ticked`).                                                                                                                                                                                                                 |
| `hsnRate`                  | A price band: above `aboveINR`, up to and including `upToINR`.                                                                                                                                                                                                                                           |
| `testedOn`                 | The day the law tests the entry on. See [The day an entry is tested on](#the-day-an-entry-is-tested-on).                                                                                                                                                                                                 |

## Looking up a rule

### By the document's own date

An entry is in force on a day when `from <= day` and `to` is null or `to >= day` (`inForceOn`). The day is the document's, never the publishing day of a version and never today, unless the event happens today.

```ts
// A petty expense paid in cash on 14 March 2026, entered in June 2026:
const hit = await templates.ruleOn('RS-LIMITS', 'cash_payment_one_person', '2026-03-14', {
	testedOn: 'cash_moved',
});
// hit.entry is the entry that was law on 14 March, whatever has been published since.
```

So a year that is still open for correction keeps its own rules, and a change from a later date applies from that date.

### For the company

A look-up is narrowed to who it is for (`RuleScope`, `entryInScope`):

| Scope      | Comes from                                         | An entry matches when                         |
| ---------- | -------------------------------------------------- | --------------------------------------------- |
| `kind`     | The kind of business on Settings › Company         | `kinds` is null or lists the kind             |
| `deductor` | `kindEffects(kind).tdsDeductorClass`               | `tds.deductors` is null or lists the class    |
| `state`    | The GST registration, the location or the employee | The entry names no States, or lists the State |

A State is never a constant in code. It comes from a record.

### The day an entry is tested on

The law tests different rules on different days. An entry names its day in `testedOn`, and `entryTestedOn` refuses a reader that passes another kind of day (`rule_test_date:<key>:<the entry's test date>`), so a posting date cannot stand in for the law's day by mistake.

| `testedOn`          | The day the reader passes                                     |
| ------------------- | ------------------------------------------------------------- |
| `time_of_supply`    | The time of supply (a GST rate)                               |
| `invoice_date`      | The supplier's invoice date                                   |
| `invoice_year`      | The original invoice's financial year                         |
| `cash_moved`        | The day the cash moved                                        |
| `credit_or_payment` | The earlier of credit in the books and payment (`tdsTestDay`) |
| `receipt`           | The day money was received (a collection)                     |
| `year_end`          | The financial year's last day                                 |
| `return_period`     | The return period                                             |
| `period_of_delay`   | Each day of a delay (interest)                                |
| `document_date`     | The document's own date                                       |

### Entries for the same thing never overlap

Two entries are the same thing when they share a key and code and their scopes meet: kinds, deductor classes, effect, States, scheme, months, return, one-off period, document line and price band (`sameThing`). Such entries may repeat with different dates, and their dates must not share a day. Publishing refuses a set that breaks this with `template_entry_overlap:<key>`, so a look-up for one thing on one day finds at most one entry.

### The readers

In the API, `AccountsTemplatesService` (`apps/api/src/accounts-templates/accounts-templates.service.ts`) reads the company's installed version:

| Reader                                              | Returns                                                                   |
| --------------------------------------------------- | ------------------------------------------------------------------------- |
| `ruleSetEntries(code, day?)`                        | Every entry of the installed version; with a day, those in force on it    |
| `rulesOn(code, day, { state })`                     | The entries in force on a day for the company, each with its reference    |
| `ruleOn(code, key, day, { code, state, testedOn })` | One entry of a key for the company, with its reference, or null           |
| `limitOn(key, day)`                                 | A limit of `RS-LIMITS` in rupees, or null                                 |
| `rcmChoices(day)`                                   | The reverse-charge list for the self-invoice form                         |
| `tdsSectionsOn(day)`                                | The TDS sections a payment can deduct under, each with the company's duty |

A calendar that spans many periods (`RS-DUE`, `RS-TDS-DUE`) reads every entry once and picks by each period's own date.

In the core, the pure readers take entries and a day and know no figure of their own:

| Reader                                                                   | File               | Reads                                                                   |
| ------------------------------------------------------------------------ | ------------------ | ----------------------------------------------------------------------- |
| `entriesInForce`, `entryInForce`, `entryTestedOn`                        | `rule-lookup.ts`   | Any set                                                                 |
| `yearEndLimitDay`, `daysAfter`, `countWindowFrom`                        | `law-values.ts`    | A limit counted from a year's end, a day count, a window                |
| `hsnRateOn`                                                              | `law-values.ts`    | The rate for an HSN code and a unit price on a day                      |
| `caroApplies`                                                            | `law-values.ts`    | Whether CARO applies to a company's year                                |
| `documentFieldsOn`                                                       | `law-values.ts`    | The lines a family of documents prints                                  |
| `incomeTaxYearOf`, `gstYearOf`, `lawYearOf`                              | `law-values.ts`    | The year a law counts a day in                                          |
| `tdsDuty`, `tdsSectionsFor`, `tdsEntriesOf`                              | `tds-duty.ts`      | TDS duties and sections                                                 |
| `salaryTdsCode`, `financialYearStart`                                    | `ledger/tds.ts`    | The section of a month's salary TDS; the first day of income tax's year |
| `dueDayOf`                                                               | `due-day.ts`       | The day a due-date rule gives for a period                              |
| `tdsDueOn`, `tdsReturnPeriod`, `tdsReturnPeriods`, `tdsReturnPeriodDays` | `tds-due-rules.ts` | TDS due days and return periods                                         |
| `itcClaimDeadline`, `billClaimEndsOn` and the rest                       | `gst/gst-law.ts`   | GST's law values, read with the GST year                                |

A reader that finds no entry returns null. The caller then refuses in words (for example `gst_rate_not_in_force`, `tds_due_dates_not_installed`, `tds_salary_section_not_installed`, `income_tax_year_not_installed`) and never falls back to a figure of its own.

## The rule sets that ship

The library ships these rule sets as starter templates (`starterTemplates` in `packages/core-domain/src/templates/starter.ts`). Every entry is marked for CA review. A company may publish its own versions on top.

| Code                 | Name                                   | Applies to                             | Read by                                                                                                       |
| -------------------- | -------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `RS-RCM`             | Reverse-charge list                    | every kind, entry by entry             | Self-invoices, expense bills                                                                                  |
| `RS-TDS`             | TDS sections                           | every kind                             | TDS on payments, TDS payable's salary row, the year close's sharing                                           |
| `RS-LIMITS`          | Limits                                 | every kind                             | Cash paid and received, counter sales, TDS duties, GST registration checks, e-invoices, payroll               |
| `RS-CASH-EXCEPTIONS` | Cash above the limit: exceptions       | every kind                             | Payments in cash to a supplier or a petty payee                                                               |
| `RS-TDS-CHALLANS`    | TDS challans: section codes and payees | every kind                             | TDS payable, recording a challan, the 26Q working, statutory dues                                             |
| `RS-TDS-FORMS`       | TDS statements: the forms’ names       | every kind                             | TDS payable, payroll's returns, statutory dues, the TDS entry's box in the rule set editor                    |
| `RS-TDS-DUE`         | TDS and TAN due dates                  | every kind                             | TDS payable, the 26Q working, payroll's returns, Form 16, statutory dues                                      |
| `RS-DUE`             | GST return due dates                   | every kind                             | The GST returns calendar, Accounts › Overview                                                                 |
| `RS-GST`             | GST law values                         | every kind                             | GST returns, purchase bills, credit notes, e-way bills, self-invoices, counter sales                          |
| `RS-HSN-RATES`       | GST rates by HSN                       | every kind                             | Tax invoices, branch transfers, stock losses, purchase bills, payment and bank fees                           |
| `RS-STOCK`           | Stock count defaults                   | every kind                             | The year-end stock count                                                                                      |
| `RS-CARO`            | CARO limits                            | private limited and one person company | The stock verification report                                                                                 |
| `RS-PARTNERS`        | Partners’ interest and remuneration    | partnership and LLP                    | Year close’s sharing, Settings › Company                                                                      |
| `RS-MSME`            | Paying small suppliers in time         | every kind                             | Suppliers' bills, the worklist, Unpaid to small suppliers                                                     |
| `RS-YEARS`           | Law years and dates                    | every kind                             | GST's financial year, document numbering, the company's books year, TDS's year, quarters and correction limit |
| `RS-LABOUR`          | Labour law values                      | every kind                             | Payroll's pension share, the working age in the date rules; the rest is kept as data, see Limitations         |
| `RS-DOC-FIELDS`      | Document lines                         | every kind                             | Document formats and prints                                                                                   |
| `RS-GSTR1-DOCS`      | GSTR-1 documents issued                | every kind                             | GSTR-1's table of documents issued                                                                            |
| `RS-GST-RETURNS`     | GST return rules                       | every kind                             | GSTR-3B's tables 4(B) and 4(D), the input credit check, the return a self-invoice's tax counts in             |
| `RS-ITC-BLOCKED`     | Input tax credit usually blocked       | every kind                             | Petty cash GST bills                                                                                          |

The sections below list each set's keys. Rates, limits and dates are in the entries themselves: open the set on Settings › Accounts templates to read the entry in force on a day.

### RS-RCM: reverse-charge list

One entry per service a self-invoice can be raised for: its SAC, rate, the expense role it posts to, the kinds it applies to, and in `reverseCharge` whose supplies it is for (`supplier`: `unregistered` or `any`), which buyers it leaves out (`exceptBuyers`) and which paper a supply from a supplier with a GSTIN takes (`registeredPaper`: `self_invoice` or `supplier_bill`). Keys: `shop_rent`, `house_rent`, `goods_transport`, `advocate_fees`, `security_services`, `sponsorship`, `director_services`, and `import_of_services` for a bill from a supplier outside India, which holds no code, rate or role: the bill's own lines give them, and no form offers it. From version 4 `sponsorship` has two entries: from any supplier until 15 January 2025, and only from one that is not a body corporate since. Publishing checks that each expense role has a ledger in the chart of every kind the entry applies to. See [Self-invoices](./self-invoices.md#the-reverse-charge-list).

### RS-TDS: TDS sections

One entry per section, period, limit and deductor class, each with its TDS terms. A section with a limit per payment and a limit per year is two keys; a section that firms and companies always deduct under and an individual only above a turnover is two entries per period.

| Keys                                                                                                               | Hold                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contractor_individual_payment`, `contractor_individual_year`, `contractor_other_payment`, `contractor_other_year` | Payments to contractors, by payee and by limit                                                                                                                                    |
| `professional_fees`, `technical_fees`                                                                              | Fees                                                                                                                                                                              |
| `rent_building`, `rent_plant`                                                                                      | Rent                                                                                                                                                                              |
| `commission`, `interest_other`                                                                                     | Commission or brokerage, interest                                                                                                                                                 |
| `partner_payments`                                                                                                 | A firm's payments to its partners                                                                                                                                                 |
| `purchase_of_goods`                                                                                                | Purchases of goods above a yearly amount, taxed on the excess                                                                                                                     |
| `contract_fees_commission_by_individual`, `rent_by_individual`, `immovable_property_purchase`                      | Sections paid by the deductor's PAN, with no TAN                                                                                                                                  |
| `ecommerce_operator_sales`                                                                                         | What an e-commerce operator deducts from what it pays the company. Marked `deductedFrom: us`: only a customer's receipt or set-off offers it, and no payment of the company's own |
| `no_pan_rate`, `non_filer_rate`, `non_filer_collection_rate`                                                       | Higher rates (`effect: higher_rate`)                                                                                                                                              |
| `sale_of_goods_collection`                                                                                         | Tax collected on a sale (`effect: collect`)                                                                                                                                       |
| `salary`                                                                                                           | The section salary TDS is deducted under, by the salary's month (`effect: salary`, Form 24Q). The tax itself is worked out by payroll's own rule versions                         |
| `interest_late_payment`, `interest_late_deduction`                                                                 | The interest, a month or part of a month, on TDS paid late and on TDS deducted late (`effect: interest`)                                                                          |

Each section has its entries under the earlier Income-tax Act up to that Act's last day and an entry under the later Act from the next day, with the same key and a different `code`. How payments read them is in [TDS](./tds.md).

### RS-LIMITS: limits

| Keys                                                                                                                           | Hold                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `tax_audit_turnover`, `tax_audit_turnover_low_cash`, `tax_audit_receipts_profession`, `tax_audit_receipts_profession_low_cash` | The turnover and receipts above which a tax audit applies                    |
| `cash_payment_one_person`, `cash_payment_transporter`, `cash_receipt_one_person`                                               | Cash paid to or received from one person in a day                            |
| `tds_deductor_turnover_business`, `tds_deductor_turnover_profession`, `tds_194q_buyer_turnover`, `tcs_206c1h_seller_turnover`  | The preceding-year turnover limits TDS and TCS duties read                   |
| `llp_audit_turnover`, `llp_audit_contribution`                                                                                 | An LLP's audit limits                                                        |
| `einvoice_turnover`, `einvoice_30_days_turnover`                                                                               | E-invoicing's turnover limits                                                |
| `gstr9_turnover`, `gstr9c_turnover`                                                                                            | The annual return's and its reconciliation's turnover limits                 |
| `qrmp_turnover`, `composition_turnover`, `composition_turnover_lower`                                                          | The limits a GST registration's terms are checked against, the last by State |
| `professional_tax_year_cap`                                                                                                    | The most professional tax a State may levy on one person in a year           |

The registration limits are also kept beside the registration checks (`packages/core-domain/src/company/registration-limits.ts`): `registrationLimitsFrom` adds the starter entries of any key an older installed version lacks.

### RS-CASH-EXCEPTIONS: cash the law still allows

The payments in cash above `cash_payment_one_person` that income tax still counts as an expense: the clauses of rule 6DD of the 1962 Rules, and of rule 26 of the 2026 Rules after them, that a bill paid in cash can meet. Each entry's name is what staff choose from when they pay ([Cash paid to one person](./cash.md#cash-paid-to-one-person)).

| Key                  | The payment                                                               |
| -------------------- | ------------------------------------------------------------------------- |
| `cottage_producer`   | Goods from a cottage-industry maker who uses no power, such as a weaver   |
| `no_bank_in_village` | In a place no bank serves, to someone who lives or works there            |
| `goods_transporter`  | To a goods transporter, within a higher limit of its own (`limitINR`)     |
| `farm_produce`       | Farm, forest, dairy, poultry or fish produce, from the person who grew it |
| `government`         | To the Government, where its own rules ask for cash                       |
| `bank_or_lic`        | To a bank, a co-operative or credit society, or LIC                       |
| `through_agent`      | To an agent who has to pay in cash for the business                       |

An entry is tested on the day the cash moved.

### RS-TDS-CHALLANS: section codes and payees

One entry for each `RS-TDS` section from 1 April 2026, under the same `key`. `code` is the section code a challan and the TDS return quote, `name` is the line in words, and `challan.companyPan` is the fourth letter of a company's PAN where company payees need a challan of their own, or null where the line has one challan for everyone. The codes are those of note 15 to [Form 140](https://traces.tdscpc.gov.in/preloginwebserverfiles/files/Traces/Content/English/Forms/Docs/form-no-140.pdf); the sections paid by an individual's PAN carry the line of [Form 141](https://traces.tdscpc.gov.in/preloginwebserverfiles/files/Traces/Content/English/Forms/Docs/form-no-141.pdf) they are declared on. A section with no entry in force on a day has no line. [TDS](./tds.md#a-row-for-each-line-and-class-of-payee) says how the rows are made.

### RS-TDS-FORMS: the forms' names

What each TDS or TCS statement is called, by the day the sum was paid or credited. An `RS-TDS` entry names its statement by an id that never changes (`tds.form`, the number of the 1961 Act), and `RS-TDS-FORMS` holds the name (`code`) and what the statement covers (`name`) under `form_` and that id:

| `tds.form` | Covers                                                  | To 31 March 2026 | From 1 April 2026 |
| ---------- | ------------------------------------------------------- | ---------------- | ----------------- |
| `24Q`      | Salary                                                  | 24Q              | 138               |
| `26Q`      | Payments other than salary                              | 26Q              | 140               |
| `26QB`     | Buying immovable property                               | 26QB             | 141               |
| `26QC`     | Rent paid by an individual                              | 26QC             | 141               |
| `26QD`     | Contract work, fees or commission paid by an individual | 26QD             | 141               |
| `27EQ`     | Tax collected at source                                 | 27EQ             | 143               |

The names are those of the income-tax portal's [Form Mapping Guide](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-06/Navigator%201.pdf) and of the forms themselves. `tdsFormOn` (`tds-forms.ts`) reads a statement's entry on a day; a return period is asked by its last day. A statement with no entry in force is shown without a form.

### RS-TDS-DUE: TDS and TAN due dates

Due-day rules with `due.returnType` of `TDS-PAYMENT` (a month's TDS paid by challan), `TDS-RETURN` (a return period's return; its `months` are the calendar months a period closes on) or `TAN-APPLY` (the last day to apply for a TAN after the first deduction). Each rule is entered once per Act, so the keys end in the Act's year.

`dueDayOf` (`due-day.ts`) turns a rule and a period's last month into a day, for these rules, `RS-DUE` and the limits counted from a year's end:

| The rule has    | The day                                                                                    | Example                                                            |
| --------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `daysAfter`     | That many days from the period's last day; `day` and `monthsAfter` are not read            | 30 days for a TAN from 1 April 2026: December gives 30 January     |
| `fromPeriodEnd` | The period's own last day, `monthsAfter` months later                                      | One month for a TAN up to 31 March 2026: December gives 31 January |
| neither         | `day` of the month `monthsAfter` months later, or that month's last day when it is shorter | The 7th of the next month for a month's TDS                        |

`due.sections` lists the `RS-TDS` keys a day of its own is for. `tds_payment_form_141_2025` names property and the two sections an individual pays under without a TAN, with 30 days for every month; `tds_payment_property_1961`, `tds_payment_rent_by_individual_1961` and `tds_payment_contract_by_individual_1961` say the same for the months before. A rule without `sections` is for every section no rule in force names.

### RS-DUE: GST return due dates

One rule per return and scheme: `gstr1_monthly`, `gstr1_qrmp`, `gstr3b_monthly`, `gstr3b_qrmp_22`, `gstr3b_qrmp_24`, `gstr9_annual`, `iff_qrmp`, `pmt06_qrmp`, `cmp08_quarter`, `gstr4_annual`, `gstr6_monthly`. From version 3 `gstr4_annual` has two entries: 30 April for the years up to 2023-24, and 30 June from 2024-25. A rule may list States. An extension for one month is an entry with `due.period`, which wins over the standing rule for that month. See [GST returns](./gst-returns.md).

### RS-GST: GST law values

| Keys                                                                                                                         | Hold                                                                |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `itc_claim_deadline`, `credit_note_deadline`, and from version 3 `sales_correction_deadline`, `return_correction_deadline`   | Time limits counted from the end of the document's GST year (`due`) |
| `itc_unpaid_days`, `self_invoice_days`, `einvoice_report_days`, and from version 2 `ewaybill_generate_days`                  | Day counts                                                          |
| `non_gst_goods`                                                                                                              | The headings outside GST, one entry per heading (`code`)            |
| `gst_rate`                                                                                                                   | The GST rates a bill may carry, one entry per rate                  |
| `b2cl_invoice_limit`, `iff_month_limit`, `b2c_buyer_address_limit`, `ewaybill_value_limit`                                   | Value limits                                                        |
| `pmt06_fixed_sum_percent`, `interest_late_payment`, `interest_wrong_itc`, `composition_default_rate`                         | Percentages                                                         |
| `records_keep_months`, `export_goods_months`, `export_services_payment_months`, `ewaybill_validity_km`, `composition_opt_in` | Counts in months, kilometres a day or days                          |

`non_gst_goods` and `gst_rate` are lists: read them with `entriesInForce` and keep the key's entries. How the returns use each value is in [GST returns](./gst-returns.md#law-values-as-dated-rule-data).

### RS-HSN-RATES: GST rates by HSN

`gst_rate_by_hsn` entries give the rate for an HSN prefix (`code`), with a price band where the rate depends on the price. `gst_rate_by_sac` entries give the rate for a service code. `hsnRateOn(entries, hsn, unitPrice, day)` takes the longest prefix with an entry in force and then the band the price falls in; it returns null when no entry covers the code or the price.

### RS-STOCK, RS-CARO, RS-YEARS, RS-LABOUR

| Set         | Keys                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `RS-STOCK`  | `count_window` (the year-end count's window), `count_roll_days` (how far a full count may be worked back or forward). A company's own setting overrides both.                                                                                                                                                                                                                                                                                    |
| `RS-CARO`   | `caro_not_applicable`, `caro_private_paid_up_reserves`, `caro_private_borrowings`, `caro_private_revenue`, `small_company_paid_up`, `small_company_turnover`, `caro_inventory_discrepancy`, `caro_working_capital_limit`                                                                                                                                                                                                                         |
| `RS-YEARS`  | `income_tax_year_start`, `gst_financial_year_start`, `company_books_year_start` (each a `month`), `code_on_wages_in_force`, and from version 2 `year_reopen_request_days` (the days a request to reopen a closed year waits before it lapses: the company's own rule, not a law's) and from version 3 `tds_correction_years` (the years a correction of a TDS return is taken, counted from the end of the tax year in which the return was due) |
| `RS-LABOUR` | `wage_payment_days`, `leaver_dues_working_days`, `bonus_payment_months`, `youngest_working_age`, `adolescent_age_upto`, and from version 2 `pension_scheme_age_upto` (the age somebody stops being a member of the pension scheme at), `pension_put_off_age_upto` (the age somebody who puts the pension off may go on paying in to) and `pension_age_month` (how the month of either birthday is worked: `by_days`, `whole_month` or `none`)    |

Payroll's slabs and rates are not in `RS-LABOUR`. They live in payroll's own dated rule versions ([Payroll rules](./payroll-rules.md)).

### RS-MSME: paying small suppliers

| Keys                                | Hold                                                                                                                                                  |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `small_supplier_days_none_agreed`   | The `days` to pay in when nothing is agreed in writing, counted from the day the goods or service were taken. The last of them is the last day to pay |
| `small_supplier_days_most`          | The most `days` an agreement in writing can give                                                                                                      |
| `small_supplier_size`               | A size the time limit covers (`code`), one entry each                                                                                                 |
| `small_supplier_activity_out`       | An activity it does not cover (`code`), whatever the size                                                                                             |
| `small_supplier_deducted_when_paid` | The income-tax section (`code`) by which what is unpaid past its last day is deducted only in the year it is paid, read on the books year's last day  |

The first four are looked up by the day the count starts. How the day is counted and where it shows is in [Paying small suppliers in time](../admin/purchases-and-stock.md#paying-small-suppliers-in-time).

### RS-PARTNERS: what a firm may deduct for its partners

| Keys                         | Hold                                                                    |
| ---------------------------- | ----------------------------------------------------------------------- |
| `partner_interest_cap`       | The most interest on a partner's capital, % a year simple               |
| `partner_remuneration_least` | The remuneration allowed at least, in a loss too                        |
| `partner_remuneration_first` | The share of book profit up to an amount, with that amount as the limit |
| `partner_remuneration_rest`  | The share of book profit above that amount                              |

The remuneration allowed is the higher of the least amount and the first share, plus the share of the rest. Each scale has its own dates, from the year 2009-10, and each Act its own entries. `partnerPayOn` reads the four on the year's last day and answers nothing when one is missing. The set is for partnerships and LLPs. See [Year close](./year-close.md).

### RS-DOC-FIELDS and RS-GSTR1-DOCS

`RS-DOC-FIELDS` says which seller lines a GST document prints: `seller_legal_name`, `seller_address`, `seller_state` and `seller_gstin` are `locked` (the format builder cannot untick them) and `seller_pan` is `ticked` (on in the starter format).

`former_name` (version 2) has the company's former name printed beside the new one, for private limited and one person companies: `papers` names the papers that carry it, `count` for how long after the change (two years, Companies Act s.12(3)). The GST documents and Form 16 are not among its papers. See [When a detail changes](../admin/detail-changes.md#which-detail-a-paper-reads).

`RS-GSTR1-DOCS` has one key, `gstr1_documents_issued`, with an entry per numbered paper: `code` is the paper's document type and `tableRow` the row of GSTR-1's documents-issued table it is listed in. A paper with no entry is not listed.

### RS-GST-RETURNS: GST return rules

What the returns read of the form and of the portal, each entry by the return's own period ([GST returns](./gst-returns.md)):

| Key                   | What it holds                                                                                                     | Read by                    |
| --------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------- |
| `itc_reversal_row`    | One entry per ground credit is taken back on (`code`), with its row of GSTR-3B table 4(B) (`tableRow`)            | the return period          |
| `ims_give_back`       | From when the portal lets a recipient say how much credit a supplier's note takes back                            | the return period          |
| `ims_pending_periods` | For how many of the GSTIN's return periods a supplier's credit note may stay pending (`count`, `return_periods`)  | the return period          |
| `ims_unclaimed_note`  | What a credit note on a bill never claimed starts as (`code`: `reject`, `pending`, or `accept` with nothing back) | the return period          |
| `rcm_tax_period`      | The day that puts a self-invoice's tax in a return (`code`: `self_invoice` or `earliest`)                         | the self-invoice's own day |

### RS-ITC-BLOCKED: heads whose credit is usually blocked

One key, `itc_usually_blocked`, with an entry per expense head the law usually allows no input tax credit on: `code` is the head (`refreshments`, `customer_hospitality`), `name` what the clause covers, and `source` the clause. An entry is read by the bill's own date. The mark is a starting point, not a refusal: the credit can still be claimed with a reason ([Cash](./cash.md#petty-expenses-and-refills)).

## Worked example: a rate that changes on a date

The starter `RS-HSN-RATES` holds four entries for each garment chapter, all with the key `gst_rate_by_hsn` and the chapter as `code`:

| Entry | `from`            | `to`              | Band                 |
| ----- | ----------------- | ----------------- | -------------------- |
| A     | 1 July 2017       | 21 September 2025 | up to a first limit  |
| B     | 1 July 2017       | 21 September 2025 | above that limit     |
| C     | 22 September 2025 | open              | up to a second limit |
| D     | 22 September 2025 | open              | above that limit     |

A and B share dates and differ in band, so they are not the same thing at any price. A and C share a band's lower end and differ in dates. No two entries cover the same price on the same day, which is what publishing checks.

- An invoice with a time of supply of 21 September 2025 reads A or B.
- An invoice of 22 September 2025 reads C or D.
- A credit note raised today against the first invoice passes that invoice's day and still reads A or B.

Nothing was deployed on the day the rate changed.

## Versions, publishing and installing

A rule set is edited on its own page, Settings › Accounts templates › the set's code (`/setting/accounts-templates/rules/:code`): the entries as a table, the selected entry's fields, **Compare with vN**, **Save draft** and **Publish vN**. Publishing needs `accounts_template.edit`.

Each row of the table is one entry. A key with several dates has a row for each, and the fields below the table belong to the row that was pressed: a change stays in that entry, and the others with its key keep theirs. An entry of the newest version keeps its key and cannot be deleted; one added to the draft can.

Publishing runs `ruleSetProblems` and lists every problem:

| Code                                                                                                                             | Meaning                                                            |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `template_entry_overlap:<key>`                                                                                                   | Two entries for the same thing share a day                         |
| `template_entry_dates:<key>`                                                                                                     | An entry ends before it starts                                     |
| `template_entry_kind:<key>`                                                                                                      | An entry names a kind the set is not for                           |
| `template_entry_limit:<key>`                                                                                                     | A TDS or limits entry has no limit                                 |
| `template_entry_rate:<key>`                                                                                                      | A limits entry carries a rate                                      |
| `template_entry_due`, `template_entry_tds`, `template_entry_field`, `template_entry_hsn`, `template_entry_value` (each `:<key>`) | A value that belongs to another list                               |
| `template_entry_band:<key>`                                                                                                      | An HSN rate's price band ends at or below the price it starts at   |
| `template_entry_test:<key>`                                                                                                      | A TDS deductor test names a limit or a section that does not exist |
| `template_role_missing:<role>:<kind>`                                                                                            | An entry's expense role has no ledger in that kind's chart         |
| `template_list_changed`                                                                                                          | The draft's list differs from the published one                    |

For `_due`, `_tds`, `_field`, `_value` and `_test` the page says the entry's name and what to do about it.

A published version does nothing until it is installed. A release installs a newer law version by itself only when it changes no recorded document; otherwise a person installs it after reading what it would change. The rules, the setting and the screens are in [How rule sets and templates install](./accounts-templates.md#how-rule-sets-and-templates-install).

### What a newer version would change

`GET /admin/accounts/templates/:code/impact?version=` and every publish of a rule set answer a `RuleImpactAnswer` (a `RuleImpact` with each entry's name, and `listed`: whether every reader of the set reports its documents). It gives the documents of still-open periods whose figures would differ under the version, and how many documents in filed or locked periods keep theirs. Nothing is recomputed. `ruleImpact` works it out from:

- `changedSpan`: the span of law dates in which the version adds, removes or changes an entry's figures;
- the documents that read the set in that span, reported by each area through `RuleUseRegistry`;
- the months locked in the books.

An area reports its documents by registering a `RuleUseSource` and keeping a `RuleEntryRef` on each document: the set's code, the version, the entry's position in that version, and its key, code and first day (`ruleRef`).

| Rule set    | Reported by                                                                                                                                                 | Documents                                                                                                                                                                                                                                                                                                     |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RS-TDS`    | `tdsRuleUseSource` (`apps/api/src/ledger/tds-rule-uses.ts`), registered by the TDS service in the API and by `releaseRuleUseSources()` for the release step | Every TDS deduction that stands, as the payment, the set-off or the year's close it was made with, with the entry it kept (`rule`). A deduction that kept none is read against the installed version's entry for its key, code and day in the company's deductor class; one a challan has paid counts as kept |
| `RS-LABOUR` | `labourRuleUseSource` (`apps/api/src/payroll/pension-law.ts`), registered by the payroll rules service and by `releaseRuleUseSources()`                     | Every payroll that has left draft, by its month's last day, with each value of the pension scheme in the installed version: both ages and how the month of the birthday is worked. Its shares are kept as issued; a draft is worked out again before it is approved                                           |

A source names the sets it reports in full (`sets`). A release installs a newer version that changes days already past only for a set a source names, so a set is named only when every area that records a figure from it reports through a source.

## How a law change becomes a data change

1. Open Settings › **Accounts templates** and the rule set's code.
2. Start from the newest version and change the entries:
    - for a value that changes from a date, set the old entry's **until** to the day before and add an entry with the same key from the new date;
    - for a value that was always wrong, correct the entry.
3. Fill each new entry's source.
4. Press **Compare with vN** and read the entries the draft adds, removes and changes.
5. Press **Publish vN** and read **Documents this would change**: the documents of open periods the version would change.
6. Install the version, or let the next release weigh it.
7. When the CA confirms an entry, tick **Confirmed by the CA** in a later version.

For a change that ships with the software, add the entry to the content in `law-packs.ts` or `starter-packs.ts` and add a `version(...)` to the template in `starter.ts`. A library that already exists receives the starter version when no person has published a version of that template; a template with a person's own versions keeps them. `templates-starter-packs.test.ts` runs every starter through the publishing checks.

## Adding a rule to the code

1. **Pick the set.** Add a key to an existing set when it fits the set's list. Start a set only for a subject none covers; its code matches `RS-…` and its `list` is fixed.
2. **Write the entries** with `from`, `to`, `source` and `testedOn`, one per period the software must handle.
3. **Read it** through `ruleOn` or `ruleSetEntries` with the document's day, or add a pure reader beside the others that takes entries and a day.
4. **Refuse without it.** When the reader returns null, refuse with a code the admin puts in words. Do not fall back to a number.
5. **A new shape of value** needs a field on `TaxRuleEntry`, a place in `figures` and `scopeOf` in `rule-lookup.ts` when it changes what a document reads or what makes two entries the same thing, and a publishing check in `listProblems`.
6. **Test** the reader with entries on both sides of a boundary date.

Differences between kinds of business go through `kindEffects` or an entry's `kinds`, never through a comparison of the kind in a service.

## The guard: `pnpm check:law-values`

`scripts/check-law-values.mjs` fails `pnpm lint` when shipping source gains a literal that looks like a law value:

| Finding | Flags                                                                                                                                                                                                                                                          |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `state` | A GST State code as a string literal on a line about a State                                                                                                                                                                                                   |
| `date`  | An ISO date as a string literal                                                                                                                                                                                                                                |
| `rate`  | A `*_RATE` or `*_RATES` constant, a `*_PERCENT` or `*_PCT` constant given a number, arithmetic with a tax rate on a line about tax or money, a share taken of an amount (`profit * 0.9`), or a cap on a rate                                                   |
| `limit` | A constant named like a limit (`*_LIMIT*`, `*_ABOVE*`, `*_CAP*`, `*_FROM_INR`) given a number of four digits or more, or an amount written with its digits grouped (`600_000`) that a line about money compares with, takes the higher or lower of, or returns |

It reads git-tracked files under `apps/<app>/src` and `packages/<package>/src` with TypeScript's scanner, so comments and regular expressions are never taken for code. Out of scope: tests, the rule data itself (`RULE_DATA`: `packages/core-domain/src/templates/`, the registration limits, payroll's professional tax starting sets), sample and seed data, and the tools that handle no tax law (`NOT_LAW`).

| Command                                     | Does                                                   |
| ------------------------------------------- | ------------------------------------------------------ |
| `pnpm check:law-values`                     | Fails on findings the allowlist does not hold          |
| `node scripts/check-law-values.mjs --list`  | Prints every finding as JSON                           |
| `node scripts/check-law-values.mjs --prune` | Lists allowlist entries that match nothing in the code |

Known cases are in `scripts/law-values-allowlist.json`. Each entry holds the path, the kind, the line's text and the reason it may stay or who moves it into rule data. A finding passes when its path, kind and trimmed line text match an entry, so a new or changed line fails while edits elsewhere in the file do not. When a listed value moves into rule data, delete its entry.

A line that only looks like a law value (an id, a rule set's entry key, a sample) carries the marker `law-values:allow <why>` in a comment on the same line.

## Limitations

- Only `RS-TDS` and `RS-LABOUR` have a `RuleUseSource`. For every other set an impact lists no documents (`listed: false`, and the screens say the documents can't be listed yet), and a release leaves a newer law version that changes days already past waiting for a person, with the cause `unlisted`. A self-invoice keeps the rule it was made with as the template's code and version.
- `RS-TDS`'s interest entries are read by no screen or posting: the interest a challan paid is typed from the challan.
- Every starter entry is `pending` CA review.
- `RS-LABOUR`'s days and months for wages, a leaver's dues and the bonus, `RS-TDS`'s non-filer and collection entries and `RS-CARO`'s working-capital limit are kept as data; no screen or posting reads them.
- The allowlist holds values still written in code. Each entry there names why.
