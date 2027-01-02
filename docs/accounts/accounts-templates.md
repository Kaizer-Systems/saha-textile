---
title: Accounts templates
description: Charts of accounts, tax rule sets and report layouts kept as templates with a reference code and dated versions, unlocked by the kind of company; the company's books are installed from them.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: accounts templates chart of accounts template reference code version shared exclusive locked kind of business proprietorship partnership LLP private limited one person company install starter CH-COMMON CH-PROP roles rule dates law dates RS-TDS RS-LIMITS RS-GST RS-HSN-RATES RS-STOCK RS-CARO RS-YEARS RS-DOC-FIELDS RS-CASH-EXCEPTIONS deductor turnover books start release step law updates waiting not now always ask installed by
source_of_truth:
    - packages/contracts/src/accounts-templates.ts
    - packages/core-domain/src/templates
    - packages/core-domain/src/ports/accounts-templates.repository.ts
    - packages/adapters-db-mongo/src/repositories/ledger.repository.ts
    - apps/api/src/accounts-templates
    - apps/api/src/company
    - apps/api/src/ledger/company-with-books.ts
    - apps/api/src/ledger/ledger.service.ts
    - apps/api/src/ledger/template-updates.ts
    - apps/api/src/release-steps.ts
---

# Accounts templates

Anything in the books that differs by the kind of company, or that the law can change, is data: a template made in a builder, saved with a reference code and dated versions. The engine keeps only what every set of books obeys (balanced vouchers, numbering, locks, the edit log) and the list of [roles](./general-ledger.md#roles) that posting rules post to.

| Type       | Holds                                                                       | Example codes          |
| ---------- | --------------------------------------------------------------------------- | ---------------------- |
| `chart`    | groups and ledgers, each with the roles it plays                            | `CH-COMMON`, `CH-PROP` |
| `taxRules` | dated entries such as the reverse-charge list or TDS sections, each sourced | `RS-RCM`               |
| `report`   | a statement's layout (lines drawn from groups and roles)                    | `RP-NCE-BS`            |

## Shared and exclusive

A template applies to every kind of company (`appliesTo.all`) or to the kinds it lists. The kind on Settings › Company unlocks the shared templates and its own; the others stay in the library, locked, with the reason `not_this_kind`, so a CA can see what another kind would get.

| Code        | Template                                        | Applies to            |
| ----------- | ----------------------------------------------- | --------------------- |
| `CH-COMMON` | Shared chart                                    | every kind            |
| `CH-PROP`   | Proprietor's capital and drawings               | proprietorship        |
| `CH-FIRM`   | Partners' capital and current accounts          | partnership firm      |
| `CH-LLP`    | Partners' contribution and current accounts     | LLP                   |
| `CH-PVT`    | Share capital and reserves                      | private limited       |
| `CH-OPC`    | Share capital and reserves (one person company) | one person company    |
| `RS-RCM`    | Reverse-charge list (a tax rule set)            | every kind, per entry |

The starter charts divide each kind's chart in two: what all five kinds share is in `CH-COMMON`, the rest in the kind's own template. Each is marked `caReview: pending` until the CA confirms it. Version 2 of `CH-COMMON`, `CH-PVT` and `CH-OPC` adds the expense ledgers the reverse-charge list posts to ([self-invoices](./self-invoices.md)). A starter template a library lacks is added to it, and a newer starter version is added to a template no person has published a version of; installing a newer chart or report layout is a person's choice, while a newer law rule set version that changes no recorded document installs with the release ([How rule sets and templates install](#how-rule-sets-and-templates-install)).

## Company setup

Settings › Company shows what the kind picked opens: its chart templates with their newest versions, its reports, and each tax rule set with how many entries apply to that kind, and how many templates of other kinds stay locked. The first save sets up the books with the company, in one step (`PUT /admin/company/with-books`, which needs `accounts_template.edit` beside `company.edit`): the company with its line in the edit log, the chart from the unlocked chart templates, every unlocked template recorded as installed at its newest version, and the ledgers of a firm's or an LLP's partners. A save that is refused leaves none of it. With the books set up already, the company is saved by itself. The books belong to the whole company, so a person who doesn't work at every open location, or has no `accounts_template.edit`, saves the company by itself (`PUT /admin/company`); `POST /admin/accounts/templates/set-up-books` then sets up the books of the saved company (refused with `books_already_set_up` once done). Reading the chart before that seeds it so documents can post, but never sets the books up: the kind stays open until this save, which adds whatever the chosen kind's charts have that the seeded chart lacks (nothing is renamed, moved or removed). The books count as set up once a chart template is recorded as installed; a tax rule set recorded on its first use doesn't count.

Once a company has its books its kind never changes. The choice is greyed on Settings › Company, with what to do instead under it, and the API refuses a different kind with `kind_locked_books_exist`: these books are closed, and the new company starts in a new system, with its own books. There is no exception, a one person company that becomes a private limited one included. A company has its books (`kindStays` in `packages/core-domain/src/company/books-start.ts`, which the page and the API both ask):

- once they are set up;
- or, before that, once its details are saved and an entry or balances brought in stand in the books. An entry undone on its own day doesn't count.

Until then the kind can be chosen, and a slip put right. Setting up the books and a save of another kind take the same turn (`companyKind`), so of two at the same moment one is whole first: a kind saved after the books were set up is refused, and a set-up that finds another kind saved meanwhile starts again with that kind's charts. Two people who set up the books at once get one set: the second is told that the company was saved meanwhile (`company_profile_changed`), or, where it sets up the books alone, `books_already_set_up`.

Books whose kind was changed by an earlier release stay as they are: their opening voucher (source `convert`), the locks on the months before it and the `company.convert` line in the edit log are read like any other. Nothing writes them any more.

The books start day is never empty (`booksStartOn`). A company without one gets the day proposed from its books set at start-up and on its first posting: the day after the opening balances, or else the first day of the month of the earliest entry; a person holding `company.edit` confirms or changes it once (`GET`/`PUT /admin/company/books-start`). It never moves after the earliest posted document other than the opening balances (`books_start_after_first_entry`), and only the super admin moves it earlier (`books_start_earlier_super_admin`). Postings read it through `CompanyService.booksStartFor(day)` and are never refused for want of it. Opening stock stands on the day before it and moves with it in the same transaction; a start on or before a day goods in a load were received is refused (`books_start_opening_received`, [Opening stock](../admin/purchases-and-stock.md#opening-stock)).

A page read before somebody else saved writes nothing: the API answers 409 and the page asks to be opened again. The code is `company_profile_changed` for the profile, the books start, a year's turnover and the first-month policy of assets, `gst_registration_changed` for a GST registration, and `features_changed` for the switches of Settings › Features.

The days of Settings › Company are picked in the date box, and the API judges each one a save changes by the same limits ([Date rules](../admin/date-rules.md)):

| Day                        | Field                   | Days that work                                                                                                                  |
| -------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **Books start on**         | `company.booksStartOn`  | up to the first entry and the day after the opening balances, within the planning horizon; before the day set, an Administrator |
| **Deed in force from**     | `company.deedFrom`      | today or earlier                                                                                                                |
| **A new deed from a date** | `company.deedFrom`      | from the day after the deed in force began, up to today                                                                         |
| A director's **Since**     | `company.directorSince` | today or earlier                                                                                                                |

The names, the PAN and a registration's names keep the day they hold from. A save that changes one papers already carry asks which kind of change it is, and takes the answer as `change`; names for a day to come can be undone until that day (`POST /admin/company/names/:rowId/undo`), and the earlier ones are listed under the legal name. A registration's GSTIN stays once papers carry it (`gst_registration_gstin_on_papers`). The day is `company.detailsFrom`; `location.detailsFrom`, `business.detailsFrom` and `employee.detailsFrom` are its like on the other records ([When a detail changes](../admin/detail-changes.md)).

Each year's turnover for the whole PAN, split into business and profession, is confirmed in April for the year just ended, on the card **Turnover by year** of Settings › Company (`GET`/`PUT /admin/company/turnover`). The card has a row for each year from the one before the books start to the year just ended, with its two figures, who confirmed it and when; a year nobody confirmed says so and takes the figures in its row. It says which year's TDS the last one decides, and whether e-invoices are needed (`eInvoice` in the answer): **needed** once a confirmed year is above `RS-LIMITS`' e-invoice limit of the day, **not needed** once every year since GST's first (`RS-YEARS`) is confirmed and none is, and until then that the app can't tell yet, with the years nobody confirmed. No e-invoice is made before it is needed, and nobody has to enter the missing years. **Add an earlier year** puts the year before the last row below it, as often as needed, back to GST's first year (`earlier` in the answer, from `RS-YEARS`); it is only on the page until it is confirmed. A confirmed year is changed with its pencil, which keeps the earlier figures in the edit log. **Confirm** waits while the page holds other changes not saved yet, and is refused when somebody saved the company since the card was read, or gave the same year another figure since its boxes were opened. From 1 April until it is confirmed, the year just ended is a setup row on the [Worklist](../admin/worklist.md). The year has to be over, by India's day; one from before the books start is taken, since the first year's duty needs it. The TDS duty reads the year before a payment's. A company's books year starts in the month `RS-YEARS` gives (`books_year_fixed_by_law` otherwise).

Saving the company profile or a GST registration writes one edit log row (retention tier `books`) naming each field that changed with its value before and after; a save that changed nothing writes none.

## Feature switches

Settings › Features lists each switch (**Feature**, **On**, **Opens**, **In use**). A new database starts with **Tax invoices** on and every other switch off (`FEATURES_ON_AT_START`). A switch that needs another on first (Stores needs Locations; Provident fund, ESI, Bonus, Gratuity and Labour welfare fund need Payroll; Set-off of PayPal refunds needs PayPal and Business accounts; Set-off with a business that also sells to us needs Business accounts) says so under its name. A switch can't be switched off while its count is above nought, refused as `feature_in_use:<key>`; one switched on before the one it needs is refused as `feature_needs:<key>:<needed key>`. The page stops both itself, and names the switches when the API refuses over something newer than the page. The counts come from where each record is kept: active locations once there are two or more, active stores, businesses that buy from us, PayPal payments received, cash on delivery still to come in, issued self-invoices, assets not disposed of, staff who haven't left, TDS deducted and not reversed, and tax invoices issued. The page writes each count with what it counts ("14 employees", "1 store") and "Off" for a switch that is off. Each save that changes a switch writes one edit log row.

Payroll follows the switches for Provident fund, ESI, Labour welfare fund, Bonus and Gratuity: a scheme that is off is neither deducted, provided nor posted ([Payroll rules](./payroll-rules.md)).

## The template library

Settings › Accounts templates lists every template with its code, type, the kinds it applies to, its newest version with its first day and CA review state, and its state here: Installed, Installed with an update waiting, Not installed, or Locked (another kind's, greyed). It filters by kind and type, and reads with `accounts.index`.

## Making and publishing templates

**New template** starts a template as a draft, empty or from another template's newest version of the same type; it has no version, so nothing uses it until it is published (`versions: []`, `draft`). **Save draft** keeps the builder's working copy with the day it applies from, its source and notes. **Publish** turns the draft into the next version, pending CA review. A chart or report version starts on the draft's day and ends the version before it on the day before; a tax rule set's version is dated the day it is published and ends no earlier version, since its entries carry their own law dates. It runs only when every check passes, and lists every problem otherwise:

- `template_no_draft`, `template_wrong_kind` (a draft of another type), `template_dates_overlap` (a chart or report version must start after the newest one);
- for a chart, with the other chart templates each kind it applies to opens: `template_duplicate_key:<key>`, `template_unknown_parent:<key>`, `template_unknown_group:<key>`, `template_role_missing:<role>:<kind>` (a role a document needs has no ledger or group) and `template_role_ambiguous:<role>` (two ledgers play it);
- for a tax rule set (`ruleSetProblems`): `template_entry_overlap:<key>` (two entries for the same thing have dates that overlap), `template_entry_dates:<key>` (an entry ends before it starts), `template_entry_kind:<key>` (an entry names a kind the set isn't for) and `template_role_missing:<role>:<kind>` (an entry's expense role has no ledger in the chart that kind opens), `template_entry_limit:<key>` (a TDS or limits entry without its limit), `template_entry_rate:<key>` (a limit with a rate), `template_entry_test:<key>` (a TDS deductor test that names a limit or a section the rules don't have), a value that belongs to another list (`template_entry_due`, `_tds`, `_field`, `_hsn`, `_value`, each with `:<key>`) and `template_list_changed` (a set's list differs from the one it was published with).

"Changes from vN" lists what a chart draft adds, removes and renames against the newest version; for a tax rule set, "Compare with vN" also lists the entries whose code, rate, expense roles, kinds, dates, source, CA review state or other values changed (`ruleSetChanges`, `changed`). A chart template's ledger can name a tax rule set it follows (`ruleSetCode`) and its source. **Import** loads a template saved from another deployment (the template's JSON, as `GET /admin/accounts/templates/:code` gives it) under its own code; a code already here is refused with `duplicate_template_code`, and so is a version or an entry of one that ends before its own first day (`date_before_start`). The rules are in `packages/core-domain/src/templates/rules.ts`.

The screens: Settings › Accounts templates has **Roles**, **Import** and **New template**; each code opens the template's page, where a chart template is built as a tree of groups and ledgers (a selected item's name, key while it is new, nature, hand posting, roles, rule set link and source), with the day it applies from, Changes from vN, **Save draft** and **Publish vN**. A tax rule set opens its own page (`/setting/accounts-templates/rules/:code`): the entries as a table, whose columns follow what the set lists ([below](#a-rule-sets-columns)), the selected entry's name, key while it is new, SAC, rate, expense role, kinds, the days it is in force, source and "Confirmed by the CA", and **Published on** (read only: the version's publish day, set when it is published), with **Compare with vN**, **Save draft** and **Publish vN**. Every entry carries its own CA review state (`caReview`, pending until confirmed). What a rule set lists (`list`) is fixed once it is published. New template offers three: the reverse-charge list (`reverseCharge`; its expense role box takes several roles, the first being the one a self-invoice posts to), TDS sections (`tds`) and limits (`limits`). Four more come with the starter sets: due dates (`dueDates`), law values such as time limits, day counts and percentages (`lawValues`), the lines a document prints (`documentFields`) and GST rates by HSN (`hsnRates`). A TDS or limits entry has a limit in rupees (`limitINR`) and what it counts (`limitPer`: a payment, a month, a year, or a single amount when empty); a section with two limits is two entries, and a renumbered section is two dated entries. The self-invoice form's "What" list is RS-RCM, filtered by the company's kind and the day the supply was received. A report template opens the report builder (below).

### A rule set's columns

Every table has the entry's name, **In force** (its first day, and its last when it has one) and its source with the CA
review tag. Between them, by what the set lists (`rule-columns.ts` in the admin):

| The set lists                     | Its own columns                                                                                                                                                                                       |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reverse charge (`reverseCharge`)  | SAC, rate, expense roles, the kinds it applies to                                                                                                                                                     |
| TDS sections (`tds`)              | Section, rate, limit and **Who deducts**: the classes and when they have to, with "once a year, or when the tenancy ends", "on the part above the limit" and the rate without a PAN where it has them |
| Limits (`limits`)                 | The limit with what it counts, and the kinds it applies to                                                                                                                                            |
| Due dates (`dueDates`)            | The return, when it is due, and the kinds it applies to                                                                                                                                               |
| Law values (`lawValues`)          | **Value** in its own unit (a due day, days, months, a month a year starts in, a rate, an amount, a code), **Tested on** (the day the law reads it by) and the States it is for                        |
| GST rates by HSN (`hsnRates`)     | HSN or SAC, rate, the price band it holds for, and **Tested on**                                                                                                                                      |
| Document lines (`documentFields`) | The documents, the line, and whether it is always printed or only ticked to start                                                                                                                     |

A list the page does not know shows the name, the days and the source.

The box of a selected TDS entry also has its terms: who deducts, when they deduct (always, only above the preceding
year's turnover limits, or only when not liable under the sections it names), the turnover limits, the statement as
`RS-TDS-FORMS` calls it for the entry's days, whether it needs a TAN, when it is deducted, the rate without a PAN,
whether only the part above the limit is taxed, and the day it is tested on. Every class ticked is kept as "every class"
(`null`), and the last one stays ticked.

The turnover limits are those of the newest `RS-LIMITS` in force at some time while the entry is. The box offers each
combination that other entries of the set name, the one most of them name first, then each limit alone. An entry's own
choice stays, last, when it is another. Choosing the test starts with the first combination. Where no entry names one,
nothing is chosen, and the API refuses the draft until a limit is (`template_entry_limit`). All limits together are never
offered: the duty is owed when any named limit is crossed, so another section's limit would change who deducts. Two limits
that measure the same turnover are shown by their own names, and the chosen ones are written out beside the box.

Three lists have fields of their own in the box (`rule-value-fields.ts`), in place of the limit:

- **Law values**: **Kind of value** (days, months, years, working days, kilometres a day, days before the year starts,
  return periods, the month a year starts in, days around the year's end, a row of a return's table, a day after a period
  ends, an amount, or only the rate or the code), then the value itself, the day it is **Tested on** and the States it is
  for. Another kind clears what the last one held. A number the value can't take is put back to the one that stands.
- **GST rates by HSN**: **Price above** and **Price up to**, both on the price with tax, and **Tested on**. With both
  empty the rate holds at any price.
- **Document lines**: the documents, the line, and whether it is always printed or only ticked to start.

A new entry of any set is tested on the day all the set's other entries are, when that is one day for all of them.

## Starter packs

The library ships these starter templates, each marked for CA review (`packages/core-domain/src/templates/starter-packs.ts`):

- each kind's chart gains its own items in a later version, and interest on the loans its owners' people make (the proprietor's family, partners, directors): a proprietorship's interest on capital and family loans; a firm's and an LLP's partners' drawings, loans from partners and an appropriation group with interest on capital and remuneration (an LLP also gains reserves and surplus); a company's securities premium, general reserve, dividend payable, tax provision and expense, deferred tax, directors' sitting fees and loans, and CSR;
- `RS-TDS`: TDS sections, each under its 1961 number until 31 March 2026 and section 393 of the 2025 Act from 1 April 2026, with their rates and limits. Version 2 gives each section its deductor classes and test (below) and covers the years from 2021-22, 194A, 194-I on plant, 194M, 194-IB, 194-IA and 206AA, with 206AB, 206CCA and 206C(1H) ending on 31 March 2025. Version 3 adds the section salary TDS is deducted under in each Act, and the interest on TDS deducted or paid late. Version 4 names the line of section 393 each entry from 1 April 2026 was read on. Version 5 adds what an e-commerce operator deducts from the company (194-O, and its line of section 393), which no payment of the company's own offers;
- `RS-RCM`: the reverse-charge list, with whose supplies each entry is for, the registered buyers it leaves out and the paper a registered supplier's supply takes ([Self-invoices](./self-invoices.md#the-reverse-charge-list));
- `RS-LIMITS`: the tax audit, cash payment, LLP audit, e-invoice and GST annual return limits. Version 3 adds the 1961 Act's rows up to 31 March 2026 (s.40A(3), s.269ST, s.44AB), the preceding-year turnover limits TDS and TCS duties read, the professional tax cap, e-invoicing's earlier limits, and the QRMP, composition (with the special-category States' lower limit) and 30-day e-invoice limits that the GST registration checks read;
- `RS-CASH-EXCEPTIONS`: the payments in cash above the day's limit for one person that income tax still counts as an expense, as staff choose them when they pay ([Cash](./cash.md#cash-paid-to-one-person));
- `RS-TDS-CHALLANS`: the section code each TDS section is paid and returned under, and whether company payees need a challan of their own, from 1 April 2026;
- `RS-TDS-FORMS`: what each TDS statement is called, under both Acts;
- `RS-TDS-DUE`: when a month's TDS is paid, when a quarter's TDS return is filed and by when a TAN is applied for, for both Acts;
- `RS-GST`: GST's law values: the s.16(4) and s.34(2) time limits, rule 37's days, the goods outside GST by heading, the GST rates a bill may carry, the B2CL and IFF limits, PMT-06's share, s.50's interest rates, rule 46's buyer-address limit, rule 138's e-way bill limit and rule 47A's self-invoice days;
- `RS-HSN-RATES`: the GST rate by HSN chapter and price band (and by SAC for a payment gateway's fee), with the 22 September 2025 change;
- `RS-STOCK`: the year-end count window's default and the most days a full count may be worked back or forward to the year end (a company's own setting overrides both);
- `RS-CARO` (companies): CARO 2020's exemption limits, the one person company exclusion, the small company limits and the 10% stock count threshold;
- `RS-YEARS`: the month income tax's year, GST's financial year and a company's books year start in, and the day the Code on Wages came into force. Version 2 adds the days a request to reopen a closed year waits before it lapses, the company's own rule. Version 3 adds how many years a correction of a TDS return is taken;
- `RS-LABOUR`: labour law values with dates: when wages and a leaver's dues are paid, when the bonus is paid, and the ages of work (payroll's own rule versions hold the slabs and rates);
- `RS-ITC-BLOCKED`: the expense heads whose input tax the GST law usually allows no credit on, which petty cash asks about before it claims;
- `RS-PARTNERS` (partnerships and LLPs): what a firm may deduct for its partners in a year, the most interest on capital and the scale of remuneration on book profit, read on the year's last day;
- `RS-DOC-FIELDS`: the seller lines GST documents print (`locked`: always; `ticked`: on in the starter format). Version 2 adds a company's former name, for two years after the change, on the papers it names;
- `RS-GSTR1-DOCS`: the row of GSTR-1 table 13 (documents issued) each numbered paper is listed in (the paper's document type in `code`, the row in `tableRow`; see [GST returns](./gst-returns.md));
- `RS-GST-RETURNS`: what the GST returns read of the form and the portal: the row of GSTR-3B table 4(B) for each ground credit is taken back on, what the portal allows for a supplier's credit note, and the day that puts reverse-charge tax in a return (see [GST returns](./gst-returns.md));
- `RS-DUE`: GST return due dates; version 2 adds IFF, PMT-06, CMP-08, GSTR-4 and GSTR-6, version 3 gives GSTR-4 until 30 June from 2024-25 (see [GST returns](./gst-returns.md));
- statements: `RP-NCE-PL` and `RP-NCE-BS-PROP` / `RP-NCE-BS-FIRM` (non-corporate), `RP-APPROP` (firms and LLPs), `RP-LLP-BS` and `RP-LLP-PL`, `RP-SCH3-BS` and `RP-SCH3-PL` (private limited and one person company). `RP-SCH3-PL` version 2 lists payroll's expense heads under employee benefits by their roles (`payroll_salaries`, `employer_pf`, `employer_esi`, `employer_lwf`, `gratuity_expense`, `bonus_expense`), and adds staff reimbursements, composition tax, the petty expense heads, theft and counterfeit losses, transit loss and bad debts to other expenses; version 1 lists only named ledgers, which leaves these in the profit but on no line above it. The balance sheets' version 4 adds each payment gateway's own clearing (roles `gateway_clearing_ccavenue`, `gateway_clearing_razorpay`, `gateway_clearing_paypal`) to other current assets, on top of version 3's wallet and disputes lines; version 5 adds the payment methods' clearing (below).

A library that already exists receives each starter template it lacks, and each newer chart version as an update to install. Every starter passes the checks a person's publish would face (`templates-starter-packs.test.ts`).

## Report templates

A report template (`kind: 'report'`) holds lines in a tree. Each line adds up its own sources (the ledgers playing a role, every ledger under a group, or one ledger, by key) and the lines under it, each ledger once. A fourth source, `rest`, is a heading's catch-all, named by the group's key: every ledger under that group that no other line of the layout reads by ledger, role or group, in the layout's order (a ledger two catch-alls reach goes to the first). A line that adds up the whole profit doesn't count as reading a ledger. The ledgers a catch-all took are listed in the line's note one by one (`caught`), whatever the notes setting, each with its own sign. Income and expense ledgers count the year's movement (closing balance on the day less the balance the day before 1 April); every other ledger counts its closing balance. A line holding any liability, owners' funds or income reads credit balances as positive. The drawn settings are kept with the layout: the columns (this year, or this year and last), a note per line (each line lists its own ledgers), and the ICAI level for non-corporate statements (`auto` or Level I–IV, pending CA review). The rules are in `packages/core-domain/src/templates/report-rules.ts` (`reportOrder`, `reportProblems`, `reportRows`). A cash or bank ledger with a credit balance on a column's day is counted on the line that reads the bank overdraft group, as a bank overdraft, never as negative money; how the statements read the lines, notes and checks is in [Financial statements](./financial-statements.md).

The report builder gives each kind of source its own box: **Roles**, **Groups**, **Ledgers** and **Everything else under these groups** (the `rest` source).

Publishing a report checks that line keys are unique (`template_duplicate_key:<key>`), every parent exists (`template_unknown_parent:<key>`), no line sits under itself (`template_report_cycle:<key>`), and every source is in the chart each kind it applies to opens (`template_report_source:<key>:<kind>`; a catch-all names a group).

The screen: a report opens its own page (`/setting/accounts-templates/reports/:code`) with the lines as a tree (each with "= roles: …"), the Settings box, the selected line's label, key while it is new, the line it sits under and its roles, groups and ledgers, **Preview with this company**, **Save draft** and **Publish**. The preview works the saved draft (or the newest version) out on this company's books on a chosen day, with the year before beside it when shown, for the locations the person may see; a source the books lack is named (`report_source_unknown:<kind>:<key>`) and adds nothing. A role the system gives a ledger at its first use (`FIRST_USE_ROLES` in `first-use-roles.ts`: payroll's expense heads, composition tax, bad debts, sales commission and its on-hold liability, the customer wallet, gateway disputes, the PayPal mark-up refunded, each gateway's and payment method's clearing, interest and damages on late statutory payments, the government corrections ledgers, and the petty, theft, counterfeit and transit-loss heads of later shared chart versions) is never a missing source: until a ledger plays it, it adds nothing, and publishing accepts it.

Two checks keep a statement from silently falling short:

- a report holding balance-sheet ledgers names any balance-sheet ledger with a balance that no line reads (`report_ledger_left_out:<name>`; the statement page says to move it into a group the statement reads);
- a report with a line adding up the profit (a line reading every income and expense ledger the report reads) names any income or expense ledger that moved this year and that no other line lists, when another line lists a ledger of the same top group (`report_ledger_not_itemised:<name>`; the statement page says to add it to a line in Settings › Accounts templates). A ledger someone adds under Indirect expenses is the usual case on the company statement of profit and loss. A report with no such total line, like a list of a few heads, is not checked.

## Roles

Settings › Accounts templates › **Roles** (`/setting/accounts-templates/roles`) lists every role the engine posts to, by name in words (a role a template adds without words reads from its key), the ledger or group playing it in this company's books, the installed chart template that set it (`CH-COMMON v2`), and a problem when none or two play it. A super admin may point a ledger role at another ledger: the chosen ledger plays it and the others stop, in one step, so that at every moment a ledger plays it (a ledger left with no role is stored with `roles: ['none']`, since an empty list falls back to its system key). Given to two ledgers by two people at the same moment, the role ends with the one pressed last. Each change is in the edit log (`accounts.role.point`).

## Versions

A template keeps every version. Each has a `validFrom` and optional `validTo` date, its legal `source`, a CA review state and its content. A law change is a new version, never an edit of an old one; documents keep the rule they were made with.

- `latestVersion(template)`: the newest version.
- `versionOn(template, day)`: the chart or report version whose dates cover a day, or none.

### Rule dates

A tax rule set is read from the version the company has installed, and each of its entries applies by its own law dates (`from`, `to`) to a document of that date. The version's `validFrom` is only the day it was published: it never decides what applies on a day, and neither does today. So a year still open for correction keeps its own rules while a change from a later date applies from that date, and an entry may start before the day its version is published. [Tax rule sets](./tax-rule-sets.md) describes an entry field by field, the sets that ship and how a law change becomes a data change.

- Entries for the same thing (same key and code, overlapping kinds, deductor classes, States, scheme, months, return, document line or price band) may repeat with different dates but never overlap: publishing refuses `template_entry_overlap:<key>`. Each list's own values stay in it (`template_entry_due`, `template_entry_tds`, `template_entry_field`, `template_entry_hsn`, `template_entry_value`), a price band ends above the price it starts at (`template_entry_band`), and a TDS deductor test names limits and sections that exist (`template_entry_test`).
- An entry says which day the law tests it on (`testedOn`): the time of supply for a GST rate, the supplier's invoice date for s.16(4) and rule 37, the original invoice's year for s.34(2), the day the cash moved for s.40A(3) and s.269ST, the earlier of credit and payment for TDS, the year's end for a year's test. `entryTestedOn` refuses a reader that passes another kind of day (`rule_test_date:<key>:<day>`).
- `RuleEntryRef` (set, version, entry, key, code, first day) is the shape in which a calculated document names the entry it used. A TDS deduction keeps one (`rule`), for the `RS-TDS` entry it was worked out under; no other document does. A self-invoice keeps the code and version of the rule set it was made with.
- `GET /admin/accounts/templates/:code/impact?version=` and every publish of a tax rule set answer `RuleImpactAnswer`: the documents of still-open periods whose figures the version would change, each with the entry it was worked out with and the one it would use (`usedName`, `wouldUseName`), and how many documents of filed or locked periods keep theirs. Nothing is recomputed. The documents come from the sources areas register with `RuleUseRegistry`: the TDS sections (`RS-TDS`) list the payment each deduction was made on, and the labour law set (`RS-LABOUR`) the payrolls. `listed` is false for any other set, whose empty list says nothing about the documents ([Tax rule sets](./tax-rule-sets.md#limitations)).
- Readers: `ruleSetEntries(code, day?)`, `rulesOn`, `ruleOn`, `limitOn`, `rcmChoices` and `tdsSectionsOn` in the API; `entriesInForce`, `entryInForce`, `entryTestedOn`, `tdsTestDay`, `tdsDuty`, `tdsSectionsFor`, `yearEndLimitDay`, `daysAfter`, `hsnRateOn`, `caroApplies`, `documentFieldsOn`, `incomeTaxYearOf` and `gstYearOf` in the core.

### TDS duty

Each `RS-TDS` entry names its deductor classes and test (`tds`). A company's kind gives its class (`kindEffects().tdsDeductorClass`): a proprietorship deducts as an individual, a partnership or LLP as a firm, a private limited or one person company as a company. Firms and companies deduct under 194A, 194C, 194H, 194-I and 194J always; an individual only when the preceding year's turnover crossed `RS-LIMITS`' limits (business or profession). 194M and 194-IB fall to an individual with no duty under those, by PAN without a TAN. An unconfirmed turnover counts as above the limit until it is confirmed.

### Chart and layout versions

`CH-COMMON` is at version 15. Each version adds to the one before:

| Version | Adds                                                                                                                                                                                                                                                                                                             |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2       | the expense ledgers the reverse-charge list posts to                                                                                                                                                                                                                                                             |
| 3       | the petty expense heads and the ledgers cash differences and staff claims post to                                                                                                                                                                                                                                |
| 4       | transit loss, or a claim on the carrier, for a piece lost between locations                                                                                                                                                                                                                                      |
| 5       | where a bank's interest goes, and the other side of opening balances typed in one by one                                                                                                                                                                                                                         |
| 6       | the shop wallet, a current liability                                                                                                                                                                                                                                                                             |
| 7       | what payment gateways hold back in disputes, what customers owe after a lost dispute, and bad debts written off                                                                                                                                                                                                  |
| 8       | the wallet ledger named **Customer wallet balances**                                                                                                                                                                                                                                                             |
| 9       | the group **Money on its way to the bank** under current assets, where each payment method's and gateway's clearing sits                                                                                                                                                                                         |
| 10      | Advances to suppliers, Prepaid expenses and TDS receivable under Loans and advances                                                                                                                                                                                                                              |
| 11      | PayPal mark-up refunded, under indirect expenses                                                                                                                                                                                                                                                                 |
| 12      | Gift cards outstanding under current liabilities and Gift cards lapsed under indirect incomes                                                                                                                                                                                                                    |
| 13      | the [government corrections](./government-corrections.md) ledgers: the group Prior-period items (Tax for earlier years, GST and TDS for earlier periods), Interest on taxes, Late fees on returns, Penalties and fines, Tax paid under protest, Tax refunds due, Tax demands payable and Interest on tax refunds |
| 14      | Electricity, Telephone and internet, Repairs and maintenance, Audit fees and Interest on loans, under indirect expenses                                                                                                                                                                                          |
| 15      | GST borne on late credit notes, under indirect expenses: the GST in a [commercial credit note](./returns-and-credit-notes.md#a-credit-note-after-the-gst-deadline)                                                                                                                                               |

Version 6 of the four balance sheets adds the note of contingent liabilities under the layout's own title
(`contingentNote`), and version 2 of `RP-NCE-PL` and `RP-LLP-PL` and version 3 of `RP-SCH3-PL` add the Prior-period
items line, noted by period (`noteRows: 'periods'`), with Other expenses leaving it to its own line (`except`); a
company's adds income tax for earlier years to tax expense and interest on taxes, late fees and penalties to other
expenses ([Financial statements](./financial-statements.md)). A report line's `except` sources are checked like its
sources when it is published. Version 5 of the balance sheets: other current assets read the group **Money on its way to the bank** ledger by ledger, and the role `payment_method_clearing` (which reaches a method clearing that sits outside the group, under Current assets). `payment_method_clearing` is a first-use role. Version 7 of the four balance sheets gives the "Other" lines a catch-all: other current liabilities take what is left under Current liabilities, the borrowings line what is left under Loans, and other current assets what is left under Current assets, so a ledger made later straight under a heading is on a line without a new version. Version 4 of `RP-SCH3-PL` does the same for Other expenses under Indirect expenses. Version 5 of `RP-SCH3-PL` reads the Sales commission ledger (role `sales_commission`, a first-use role) under Employee benefits expense, so Other expenses' catch-all leaves it to that line.

### Updates

A newer version than the one installed shows as **Installed · update vN** in the library. A chart or a report layout is never installed by itself; a newer law rule set version may be, by a release (see [How rule sets and templates install](#how-rule-sets-and-templates-install)). Opening it shows what it changes (`versionChanges`: added, removed, renamed and changed items, entries or lines) and the company's own changes it keeps (`keptChanges`: a group or ledger the company renamed, and a role, or a rule set entry's expense, that goes to a ledger of the company's own). **Install from** _day_ (for a rule set **Install vN**, since its entries carry their own law dates) records the version; for a chart it first adds the groups and ledgers the books lack, by key (`chartInstallPlan`): nothing the company has is renamed, moved or removed, and a new ledger gives up any role someone in the books already plays. Documents dated before the version's first day keep the rule they were made with. For a tax rule set the update also carries `impact`, and the box lists it under **Documents this would change**: each document of a still-open period with its number (which opens it), its date, the entry it was worked out with and the one it would use, then how many documents in filed or locked periods keep their figures. It says none when no document would change, and that the documents can't be listed yet when the set is one whose readers don't report theirs. The rule-set builder shows the same list after **Publish vN**. **Install** takes an optional reason (`{ version, reason }`), kept on the install. A template the company's kind opens that was never installed is offered the same way (`installedVersion: null`); a chart only once the books are set up (`books_not_set_up`), and another kind's template is refused (`template_not_this_kind`). Each install is in the edit log (`accounts.template.install`, with the versions before and after, who installed it, the reason, the impact figures and what was added). The rules are in `packages/core-domain/src/templates/update-rules.ts`; the service is `apps/api/src/ledger/template-updates.ts`.

## How rule sets and templates install

A law rule set is a tax rule set (`taxRules`): its entries are what the law says on each day. Charts of accounts and report layouts are the company's own structure. They install differently.

| What                                                     | Installed by                                      | When                                                                                         |
| -------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| A law rule set the company's kind opens, never installed | the release                                       | at the next release, in either setting                                                       |
| A newer version of an installed law rule set             | the release, when it changes no recorded document | at the next release; otherwise it waits for a person, with the documents it would change     |
| A newer chart or report version                          | a person                                          | **Install** on Settings › Accounts templates, after seeing what it adds, removes and renames |
| The charts for the company's kind                        | a person                                          | **Save and set up the books**                                                                |
| A rule set read before any release step ran              | the system, on first use                          | the first time a screen needs it: a safety net, logged like every install                    |

### The release step

The release steps include **Law rule sets and templates** (`accounts-templates`, every release), run by every deploy before the apps switch, while the server's change lock is held, and by `pnpm local:refresh`. It works in three passes (`apps/api/src/accounts-templates/template-installs.service.ts`, decisions in `packages/core-domain/src/templates/install-plan.ts`):

1. **New law rule sets.** Each published tax rule set the company's kind opens with no installed version is installed at its newest version, recorded as `{ by: 'release', release: <id>, reason: 'new_rule_set' }`.
2. **Newer law versions.** Each installed tax rule set with a newer published version is weighed (`AccountsTemplatesService.weigh`: its `ruleImpact`, the law days it changes, and whether every area reading it reports its documents). `lawUpdateDecision` decides:
    - the company's setting is `always_ask`: it waits (`always_ask`);
    - it would change documents of still-open periods: it waits (`documents`), with the count and the documents kept in filed or locked periods;
    - it changes no figure at all: installed (`no_figures_change`);
    - it changes days already past in a rule set no area reports the documents of: it waits (`unlisted`), because nothing can say it changes no recorded document;
    - otherwise (it changes only days still to come, or no reported document): installed (`no_documents`).
3. **Marks.** A waiting mark with nothing newer behind it is taken off, and every **Not now** is raised again.

A waiting version is kept on the install row (`waiting`: version, documents, keptLocked, cause, since, release). A waiting mark that says the same is left as it is, so a second run of the step does nothing. The step's check passes when every law rule set the kind opens is installed and every newer law version is installed or waiting. Every install, every waiting mark set or taken off and every **Not now** raised again is in Governance › Audit (`accounts.template.install`, `accounts.template.update_waiting`, `accounts.template.update_waiting_cleared`, `accounts.template.not_now_raised`), by the release (audience `system`).

The release's id comes from `--release <id>`: `deploy.sh`, `deploy-wave.sh` and the search rebuild in `move-step.sh` pass the release folder's name (`yyyymmdd-hhmmss-<commit>`); a run without it is `local-<yyyymmdd-hhmmss>`.

An area that keeps a `RuleEntryRef` on its documents registers a source with `RuleUseRegistry` in its module and in `releaseRuleUseSources()` (`template-installs-release.ts`), naming the rule sets whose every use it reports (`sets`). Two sets have one. For the TDS sections (`RS-TDS`), `tdsRuleUseSource` reports every TDS deduction that stands; for the labour law values (`RS-LABOUR`), `labourRuleUseSource` reports every payroll that has left draft. A newer version of either is installed by the release when it changes none of them. No other set has a source, so a newer version of any other law rule set that changes days already past waits as `unlisted` for a person, and only a version that changes no figure, or only days still to come, installs with the release.

### The setting

**Law updates that change no recorded document** (`LawUpdateSettings.lawUpdates`): `automatic` (the default) installs them with the release; `always_ask` leaves every law update waiting for a person, for a CA who wants to see each one. A rule set never installed installs with the release under either value; without it the law's checks would run with no data. A save is refused with `law_updates_changed` when someone saved since the copy read, and is logged (`accounts.template.law_updates`). It is kept in `ledgerSettings` (`_id: 'lawUpdates'`).

### Who installed each version

Each install row records who installed it (`actor`): the release (with its id and why), a person (`installedBy` holds their id; the library shows their name), or the system (`first_use`, `set_up` with nobody named, `books_before_templates`). A row with no `actor` reads as the person in `installedBy`, or as the system's `unrecorded` when it names nobody. Statement layouts recorded when a statement first needs them are the system's `first_use`, logged with the person whose statement asked. The library row carries `installedAt`, `installedBy`, `installReason`, `waiting` and `notNow`; a mark counts only while its version is the newest and still to install.

### What needs a person

`GET /admin/accounts/templates/attention` lists, for the company's kind (`templateAttention`):

- `waiting`: a law update a release left waiting;
- `available`: a newer chart or report version, or a newer law version no release has weighed yet;
- `missing`: a tax rule set never installed, or a chart never installed once the books are set up. Report layouts are recorded by the statements on first use.

The worklist turns them into rows for those holding `accounts_template.edit`: `template_update_waiting` and `template_update_available` under Accounts (needs **Check**), `template_missing` under Setup to finish (needs **Fix**), each opening Settings › Accounts templates at the template. The Go Live check reads the `waiting` and `missing` rows. **Not now** (`POST …/:code/not-now`, `{ version, reason }`) takes a row off until the next release raises it again; it is refused with `template_not_waiting` unless that version is newer than the installed one, and is logged (`accounts.template.not_now`).

## Installing the books

The first read of the chart seeds it from the templates the company's kind unlocks: the newest version of each chart template, merged by `mergeCharts`. Two templates defining the same group or ledger key refuse with `template_duplicate_key:<key>`; a group or ledger pointing at a group none of them has refuses with `template_unknown_parent:<key>` or `template_unknown_group:<key>`.

Each group and ledger is installed with its template key as its system key and the template's roles. What was installed is recorded in `templateInstalls` (code, version, when, by whom) when the books are set up. A chart that already exists is never seeded again.

Installing a newer chart version adds the groups and ledgers the books lack, by key, and changes nothing the company has. A ledger the company already keeps under a template ledger's name, of the same nature and open to hand postings, is not added a second time: the company's own ledger takes the roles that template ledger would have played, where no other ledger plays them.

A financial statement (profit and loss, balance sheet) prints from an installed report layout. When none installed fits it, the statement first records every report layout the company's kind unlocks and the books lack, at its newest version, as the system's first use logged with the person who asked (`installUnlockedReports`), then prints. Only report layouts are recorded this way, never a chart or a tax rule set, so books set up before a layout joined the library still print it. When no layout fits even then, the statement is refused with `statement_not_installed`.

The library row for each template says which version is installed, by whom and when, and whether a newer one is waiting (`updateAvailable`, `waiting`, `notNow`). A newer chart or report version is never installed by itself; a newer law rule set version is weighed by the next release.

## API

| Method and path                                     | Purpose                                                                                                                                            | Permission                                   |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `GET /admin/accounts/templates`                     | every template without its versions, with lock state and installed version                                                                         | `accounts.index`                             |
| `GET /admin/accounts/templates/:code`               | one template with every version (404 when unknown)                                                                                                 | `accounts.index`                             |
| `GET /admin/accounts/templates/opens?kind=`         | what a kind opens, whether the books are set up, and for a firm or LLP what it may deduct for its partners this year (Settings › Company shows it) | `accounts.index` or `setting.index`          |
| `POST /admin/accounts/templates/set-up-books`       | install the books from the unlocked templates, once                                                                                                | `accounts_template.edit`                     |
| `POST /admin/accounts/templates`                    | New template (a draft)                                                                                                                             | `accounts_template.edit`                     |
| `POST /admin/accounts/templates/import`             | Import a template from another deployment                                                                                                          | `accounts_template.edit`                     |
| `PUT /admin/accounts/templates/:code/draft`         | Save draft                                                                                                                                         | `accounts_template.edit`                     |
| `GET /admin/accounts/templates/:code/changes`       | what the draft changes from the newest version                                                                                                     | `accounts.index`                             |
| `POST /admin/accounts/templates/:code/publish`      | Publish the draft as the next version (a rule set's answer has `impact`)                                                                           | `accounts_template.edit`                     |
| `GET /admin/accounts/templates/:code/impact`        | documents of open periods a rule set version would change                                                                                          | `accounts.index`                             |
| `PUT /admin/company/with-books`                     | save the company over the copy read and set up its books, in one step (`company.edit`)                                                             | `setting.index` and `accounts_template.edit` |
| `GET /admin/company/books-start`                    | the books start day, or the one proposed from the books                                                                                            | `setting.index`                              |
| `PUT /admin/company/books-start`                    | confirm or change it (`company.edit`; earlier: super admin)                                                                                        | `setting.index`                              |
| `GET /admin/company/turnover?day=`                  | the preceding year's confirmed turnover, and a row for each year with who confirmed it                                                             | `setting.index`                              |
| `PUT /admin/company/turnover`                       | confirm a year's turnover (`company.edit`)                                                                                                         | `setting.index`                              |
| `GET /admin/company/registration-checks`            | what a turnover sets for a GST registration on a day, by the installed limits                                                                      | `setting.index`                              |
| `PUT /admin/company/asset-first-month`              | how an asset's first month of use is depreciated, from a day on (`company.edit`; [Fixed assets](./fixed-assets.md#the-first-month-of-use))         | `setting.index` or `accounts.index`          |
| `GET /admin/accounts/templates/:code/preview?asAt=` | a report template on this company's books                                                                                                          | `accounts.index`                             |
| `GET /admin/accounts/templates/:code/update`        | a newer version, what it changes, what is kept and its impact                                                                                      | `accounts.index`                             |
| `POST /admin/accounts/templates/:code/install`      | install that version (`{ version, reason }`, the one shown)                                                                                        | `accounts_template.edit`                     |
| `POST /admin/accounts/templates/:code/not-now`      | put off that version until the next release (`{ version, reason }`)                                                                                | `accounts_template.edit`                     |
| `GET /admin/accounts/templates/attention`           | law updates waiting, newer versions to install, templates never installed                                                                          | `accounts.index`                             |
| `GET /admin/accounts/templates/law-updates`         | the law updates setting                                                                                                                            | `accounts.index`                             |
| `PUT /admin/accounts/templates/law-updates`         | save it (`{ lawUpdates, expectedUpdatedAt }`)                                                                                                      | `accounts_template.edit`                     |
| `GET /admin/accounts/roles`                         | roles in this company's books                                                                                                                      | `accounts.index`                             |
| `PUT /admin/accounts/roles/:key`                    | point a ledger role at another ledger (super admin)                                                                                                | `accounts_template.edit`                     |

Making and publishing templates and setting up the books need `accounts_template.edit`, held by the Administrator role and the starting Accountant role. `pnpm --filter @saha-textile/adapters-db-mongo seed:system-roles` writes every permission code to the Administrator role.

## Collections

- `accountsTemplates`: one document per template, its versions inside; `code` is unique. A save only replaces the copy that was read (`template_changed` otherwise).
- `templateInstalls`: one document per template code, the version the books took, who installed it (`actor`, `installedBy`, `reason`), a law update waiting (`waiting`) and a **Not now** (`notNow`).
- `ledgerSettings` `_id: 'lawUpdates'`: the law updates setting.
