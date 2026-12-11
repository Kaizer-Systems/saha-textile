---
title: Accounts templates
description: Charts of accounts, tax rule sets and report layouts kept as templates with a reference code and dated versions, unlocked by the kind of company; the company's books are installed from them.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2026-12-12'
search_keywords: accounts templates chart of accounts template reference code version shared exclusive locked kind of business proprietorship partnership LLP private limited one person company install starter CH-COMMON CH-PROP roles rule dates law dates RS-TDS RS-LIMITS RS-GST RS-HSN-RATES RS-STOCK RS-CARO RS-YEARS RS-DOC-FIELDS deductor turnover books start
source_of_truth:
    - packages/contracts/src/accounts-templates.ts
    - packages/core-domain/src/templates
    - packages/core-domain/src/ports/accounts-templates.repository.ts
    - packages/adapters-db-mongo/src/repositories/ledger.repository.ts
    - apps/api/src/accounts-templates
    - apps/api/src/company
    - apps/api/src/ledger/ledger.service.ts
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

The starter charts are split from the starting chart of each kind: what all five kinds share goes to `CH-COMMON`, the rest to each kind's own. Each is marked `caReview: pending` until the CA confirms it. Version 2 of `CH-COMMON`, `CH-PVT` and `CH-OPC` adds the expense ledgers the reverse-charge list posts to ([self-invoices](./self-invoices.md)). A starter template a library lacks is added to it, and a newer starter version is added to a template no person has published a version of; either way, installing a newer version is a person's choice.

## Company setup

Settings › Company shows what the kind picked opens: its chart templates with their newest versions, its reports, and each tax rule set with how many entries apply to that kind, and how many templates of other kinds stay locked. The first save sets up the books: the chart is installed from the unlocked chart templates and every unlocked template is recorded as installed at its newest version (`POST /admin/accounts/templates/set-up-books`, `accounts_template.edit`; refused with `books_already_set_up` once done). Reading the chart before that seeds it so documents can post, but never sets the books up: the kind stays open until this save, which adds whatever the chosen kind's charts have that the seeded chart lacks (nothing is renamed, moved or removed). The books count as set up once a chart template is recorded as installed; a tax rule set recorded on its first use doesn't count.

Once the books are set up the kind is kept: the choice is greyed on Settings › Company and the API refuses a different kind with `kind_locked_books_exist`. Changing the kind of a business goes through Convert.

The books start day is never empty (`booksStartOn`). A company without one gets the day proposed from its books set at start-up and on its first posting: the day after the opening balances, or else the first day of the month of the earliest entry; the owner confirms or changes it once (`GET`/`PUT /admin/company/books-start`). It never moves after the earliest posted document other than the opening balances (`books_start_after_first_entry`), and only the super admin moves it earlier (`books_start_earlier_super_admin`). Postings read it through `CompanyService.booksStartFor(day)` and are never refused for want of it.

Each year's turnover for the whole PAN, split into business and profession, is confirmed in April for the year just ended (`GET`/`PUT /admin/company/turnover`); the TDS duty reads the year before a payment's. A company's books year starts in the month `RS-YEARS` gives (`books_year_fixed_by_law` otherwise).

Saving the company profile or a GST registration writes one edit log row (retention tier `books`) naming each field that changed with its value before and after; a save that changed nothing writes none.

## Feature switches

Settings › Features lists each switch (**Feature**, **On**, **Opens**, **In use**). A switch that needs another on first (Stores needs Locations; Provident fund, ESI, Bonus, Gratuity and Labour welfare fund need Payroll) says so under its name. A switch can't be switched off while its count is above nought, refused as `feature_in_use:<key>`. The counts come from where each record is kept: active locations once there are two or more, active stores, businesses that buy from us, PayPal payments received, cash on delivery still to come in, issued self-invoices, assets not disposed of, staff who haven't left, TDS deducted and not reversed, and tax invoices issued. The page writes each count with what it counts ("14 employees", "1 store") and "Off" for a switch that is off. Each save that changes a switch writes one edit log row.

Payroll follows the switches for Provident fund, ESI, Labour welfare fund, Bonus and Gratuity: a scheme that is off is neither deducted, provided nor posted ([Payroll rules](./payroll-rules.md)).

## Convert

Settings › Company › **Convert to another kind** (shown once the books exist) opens the Convert page: the new kind, the last day of the old books (the last day of a month, before today), and where each owners' account with a balance goes, with one more row for the profit or loss so far. Each row can go to an owners' ledger already in the books, to one of the new kind's chart that the books don't have yet, or to a new ledger named on the page. **Preview** shows the rows, the opening date and how many months will be locked (from the start of the year before, or from the books' first month when they began later); **Convert** asks once more and then, in the same deployment:

1. adds the new kind's chart template to the books (groups and ledgers missing by key), and any owners' ledger named on the page;
2. posts one opening voucher the day after the last day (`convert:<last day>`), location by location: each owners' account moved to where it goes, and every income and expense ledger closed into where the profit goes; asset and liability ledgers carry on as they are;
3. locks every part of every month in the Periods grid up to the last day;
4. changes the kind (only Convert may, once the books exist), records the new kind's templates as installed, and writes `company.convert` to the edit log with the kind before and after.

Nothing is deleted and a conversion isn't undone; the opening voucher can be reversed like any voucher while its month is open. Only the super admin may preview or convert (`convert_super_admin_only`); other refusals are `convert_books_not_set_up`, `convert_same_kind`, `convert_last_day_not_month_end`, `convert_last_day_not_past`, `convert_row_not_mapped:<row>` and `convert_target_unknown:<row>`. The rules are in `packages/core-domain/src/ledger/convert.ts`.

Settings › Accounts templates lists every template with its code, type, the kinds it applies to, its newest version with its first day and CA review state, and its state here: Installed, Installed with an update waiting, Not installed, or Locked (another kind's, greyed). It filters by kind and type, and reads with `accounts.index`.

## Making and publishing templates

**New template** starts a template as a draft, empty or from another template's newest version of the same type; it has no version, so nothing uses it until it is published (`versions: []`, `draft`). **Save draft** keeps the builder's working copy with the day it applies from, its source and notes. **Publish** turns the draft into the next version, pending CA review, and ends the version before on the day before; it runs only when every check passes, and lists every problem otherwise:

- `template_no_draft`, `template_wrong_kind` (a draft of another type), `template_dates_overlap` (it must start after the newest version);
- for a chart, with the other chart templates each kind it applies to opens: `template_duplicate_key:<key>`, `template_unknown_parent:<key>`, `template_unknown_group:<key>`, `template_role_missing:<role>:<kind>` (a role a document needs has no ledger or group) and `template_role_ambiguous:<role>` (two ledgers play it);
- for a tax rule set (`ruleSetProblems`): `template_duplicate_key:<key>` (two entries share a key), `template_entry_dates:<key>` (an entry ends before it starts), `template_entry_kind:<key>` (an entry names a kind the set isn't for) and `template_role_missing:<role>:<kind>` (an entry's expense role has no ledger in the chart that kind opens), `template_entry_limit:<key>` (a TDS or limits entry without its limit), `template_entry_rate:<key>` (a limit with a rate) and `template_list_changed` (a set's list differs from the one it was published with).

"Changes from vN" lists what a chart draft adds, removes and renames against the newest version; for a tax rule set, "Compare with vN" also lists the entries whose code, rate, expense role, kinds, dates, source or CA review state changed (`ruleSetChanges`, `changed`). A chart template's ledger can name a tax rule set it follows (`ruleSetCode`) and its source. **Import** loads a template saved from another deployment (the template's JSON, as `GET /admin/accounts/templates/:code` gives it) under its own code; a code already here is refused with `duplicate_template_code`. The rules are in `packages/core-domain/src/templates/rules.ts`.

The screens: Settings › Accounts templates has **Roles**, **Import** and **New template**; each code opens the template's page, where a chart template is built as a tree of groups and ledgers (a selected item's name, key while it is new, nature, hand posting, roles, rule set link and source), with the day it applies from, Changes from vN, **Save draft** and **Publish vN**. A tax rule set opens its own page (`/setting/accounts-templates/rules/:code`): the entries as a table (service, SAC, rate, expense role, the kinds it applies to, from, source with the CA review tag), the selected entry's name, key while it is new, SAC, rate, expense role, kinds, from and until, source and "Confirmed by the CA", with **Compare with vN**, **Save draft** and **Publish vN**. Every entry carries its own CA review state (`caReview`, pending until confirmed). A rule set lists one of three things (`list`, chosen in New template and fixed once published): the reverse-charge list (`reverseCharge`, the columns above), TDS sections (`tds`: payment, section, rate, limit, applies to, from, source) or limits (`limits`: what, limit, applies to, from, source). A TDS or limits entry has a limit in rupees (`limitINR`) and what it counts (`limitPer`: a payment, a month, a year, or a single amount when empty); a section with two limits is two entries, and a renumbered section is two dated entries. The self-invoice form's "What" list is RS-RCM, filtered by the company's kind and the day the supply was received. A report template opens the report builder (below).

## Starter packs

The library ships these starter templates, each marked for CA review (`packages/core-domain/src/templates/starter-packs.ts`):

- each kind's chart gains its own items in a later version: a proprietorship's interest on capital and family loans; a firm's and an LLP's partners' drawings, loans from partners and an appropriation group with interest on capital and remuneration (an LLP also gains reserves and surplus); a company's securities premium, general reserve, dividend payable, tax provision and expense, deferred tax, directors' sitting fees and loans, and CSR;
- `RS-TDS`: TDS sections, each under its 1961 number until 31 March 2026 and section 393 of the 2025 Act from 1 April 2026, with their rates and limits. Version 2 gives each section its deductor classes and test (below) and covers the years from 2021-22, 194A, 194-I on plant, 194M, 194-IB, 194-IA and 206AA, with 206AB, 206CCA and 206C(1H) ending on 31 March 2025;
- `RS-LIMITS`: the tax audit, cash payment, LLP audit, e-invoice and GST annual return limits. Version 3 adds the 1961 Act's rows up to 31 March 2026 (s.40A(3), s.269ST, s.44AB), the preceding-year turnover limits TDS and TCS duties read, the professional tax cap, e-invoicing's earlier limits, and the QRMP, composition (with the special-category States' lower limit) and 30-day e-invoice limits that the GST registration checks read;
- `RS-TDS-DUE`: when a month's TDS is paid, when a quarter's TDS return is filed and by when a TAN is applied for, for both Acts;
- `RS-GST`: GST's law values: the s.16(4) and s.34(2) time limits, rule 37's days, the goods outside GST by heading, the GST rates a bill may carry, the B2CL and IFF limits, PMT-06's share, s.50's interest rates, rule 46's buyer-address limit, rule 138's e-way bill limit and rule 47A's self-invoice days;
- `RS-HSN-RATES`: the GST rate by HSN chapter and price band (and by SAC for a payment gateway's fee), with the 22 September 2025 change;
- `RS-STOCK`: the year-end count window's default and the most days a full count may be worked back or forward to the year end (a company's own setting overrides both);
- `RS-CARO` (companies): CARO 2020's exemption limits, the one person company exclusion, the small company limits and the 10% stock count threshold;
- `RS-YEARS`: the month income tax's year, GST's financial year and a company's books year start in, and the day the Code on Wages came into force;
- `RS-DOC-FIELDS`: the seller lines GST documents print (`locked`: always; `ticked`: on in the starter format);
- `RS-DUE`: GST return due dates; version 2 adds IFF, PMT-06, CMP-08, GSTR-4 and GSTR-6 (see [GST returns](./gst-returns.md));
- statements: `RP-NCE-PL` and `RP-NCE-BS-PROP` / `RP-NCE-BS-FIRM` (non-corporate), `RP-APPROP` (firms and LLPs), `RP-LLP-BS` and `RP-LLP-PL`, `RP-SCH3-BS` and `RP-SCH3-PL` (private limited and one person company). `RP-SCH3-PL` version 2 lists payroll's expense heads under employee benefits by their roles (`payroll_salaries`, `employer_pf`, `employer_esi`, `employer_lwf`, `gratuity_expense`, `bonus_expense`), and adds staff reimbursements, composition tax, the petty expense heads, theft and counterfeit losses, transit loss and bad debts to other expenses; version 1 listed only named ledgers, so these were in the profit but on no line above it. The balance sheets' version 4 adds each payment gateway's own clearing (roles `gateway_clearing_ccavenue`, `gateway_clearing_razorpay`, `gateway_clearing_paypal`) to other current assets, on top of version 3's wallet and disputes lines; version 5 adds the payment methods' clearing (below).

A library that already exists receives each starter template it lacks, and each newer chart version as an update to install. Every starter passes the checks a person's publish would face (`templates-starter-packs.test.ts`).

## Report templates

A report template (`kind: 'report'`) holds lines in a tree. Each line adds up its own sources (the ledgers playing a role, every ledger under a group, or one ledger, by key) and the lines under it, each ledger once. Income and expense ledgers count the year's movement (closing balance on the day less the balance the day before 1 April); every other ledger counts its closing balance. A line holding any liability, owners' funds or income reads credit balances as positive. The drawn settings are kept with the layout: the columns (this year, or this year and last), a note per line (each line lists its own ledgers), and the ICAI level for non-corporate statements (`auto` or Level I–IV, pending CA review). The rules are in `packages/core-domain/src/templates/report-rules.ts` (`reportOrder`, `reportProblems`, `reportRows`). A cash or bank ledger with a credit balance on a column's day is counted on the line that reads the bank overdraft group, as a bank overdraft, never as negative money; how the statements read the lines, notes and checks is in [Financial statements](./financial-statements.md).

Publishing a report checks that line keys are unique (`template_duplicate_key:<key>`), every parent exists (`template_unknown_parent:<key>`), no line sits under itself (`template_report_cycle:<key>`), and every source is in the chart each kind it applies to opens (`template_report_source:<key>:<kind>`).

The screen: a report opens its own page (`/setting/accounts-templates/reports/:code`) with the lines as a tree (each with "= roles: …"), the Settings box, the selected line's label, key while it is new, the line it sits under and its roles, groups and ledgers, **Preview with this company**, **Save draft** and **Publish**. The preview works the saved draft (or the newest version) out on this company's books on a chosen day, with the year before beside it when shown, for the locations the person may see; a source the books lack is named (`report_source_unknown:<kind>:<key>`) and adds nothing. A role the system gives a ledger at its first use (`FIRST_USE_ROLES` in `first-use-roles.ts`: payroll's expense heads, composition tax, bad debts, and the petty, theft, counterfeit and transit-loss heads of later shared chart versions) is never a missing source: until a ledger plays it, it adds nothing, and publishing accepts it.

Two checks keep a statement from silently falling short:

- a report holding balance-sheet ledgers names any balance-sheet ledger with a balance that no line reads (`report_ledger_left_out:<name>`; the statement page says to move it into a group the statement reads);
- a report with a line adding up the profit (a line reading every income and expense ledger the report reads) names any income or expense ledger that moved this year and that no other line lists, when another line lists a ledger of the same top group (`report_ledger_not_itemised:<name>`; the statement page says to add it to a line in Settings › Accounts templates). A ledger someone adds under Indirect expenses is the usual case on the company statement of profit and loss. A report with no such total line, like a list of a few heads, is not checked.

## Roles

Settings › Accounts templates › **Roles** (`/setting/accounts-templates/roles`) lists every role the engine posts to, by name in words (a role a template adds without words reads from its key), the ledger or group playing it in this company's books, the installed chart template that set it (`CH-COMMON v2`), and a problem when none or two play it. A super admin may point a ledger role at another ledger: the chosen ledger plays it and the others stop (a ledger left with no role is stored with `roles: ['none']`, since an empty list falls back to its system key). Each change is in the edit log (`accounts.role.point`).

## Versions

A template keeps every version. Each has a `validFrom` and optional `validTo` date, its legal `source`, a CA review state and its content. A law change is a new version, never an edit of an old one; documents keep the rule they were made with.

- `latestVersion(template)`: the newest version.
- `versionOn(template, day)`: the chart or report version whose dates cover a day, or none.

### Rule dates

A tax rule set is read from the version the company has installed, and each of its entries applies by its own law dates (`from`, `to`) to a document of that date. The version's `validFrom` is only the day it was published: it never decides what applies on a day, and neither does today. So a year still open for correction keeps its own rules while a change from a later date applies from that date, and an entry may start before the day its version is published.

- Entries for the same thing (same key and code, overlapping kinds, deductor classes, States, scheme, months, return, document line or price band) may repeat with different dates but never overlap: publishing refuses `template_entry_overlap:<key>`. Each list's own values stay in it (`template_entry_due`, `template_entry_tds`, `template_entry_field`, `template_entry_hsn`, `template_entry_value`), and a TDS deductor test names limits and sections that exist (`template_entry_test`).
- An entry says which day the law tests it on (`testedOn`): the time of supply for a GST rate, the supplier's invoice date for s.16(4) and rule 37, the original invoice's year for s.34(2), the day the cash moved for s.40A(3) and s.269ST, the earlier of credit and payment for TDS, the year's end for a year's test. `entryTestedOn` refuses a reader that passes another kind of day (`rule_test_date:<key>:<day>`).
- A calculated document keeps a `RuleEntryRef` (set, version, entry, key, code, first day) of the entry it used.
- `GET /admin/accounts/templates/:code/impact?version=` and every publish of a tax rule set answer `RuleImpact`: the documents of still-open periods whose figures the version would change, and how many documents of filed or locked periods keep theirs. Nothing is recomputed. Each area that keeps rule references registers a source with `RuleUseRegistry`.
- Readers: `ruleSetEntries(code, day?)`, `rulesOn`, `ruleOn`, `limitOn`, `rcmChoices` and `tdsSectionsOn` in the API; `entriesInForce`, `entryInForce`, `entryTestedOn`, `tdsTestDay`, `tdsDuty`, `tdsSectionsFor`, `yearEndLimitDay`, `daysAfter`, `hsnRateOn`, `caroApplies`, `documentFieldsOn`, `incomeTaxYearOf` and `gstYearOf` in the core.

### TDS duty

Each `RS-TDS` entry names its deductor classes and test (`tds`). A company's kind gives its class (`kindEffects().tdsDeductorClass`): a proprietorship deducts as an individual, a partnership or LLP as a firm, a private limited or one person company as a company. Firms and companies deduct under 194A, 194C, 194H, 194-I and 194J always; an individual only when the preceding year's turnover crossed `RS-LIMITS`' limits (business or profession). 194M and 194-IB fall to an individual with no duty under those, by PAN without a TAN. A turnover not yet confirmed counts as above the limit until it is.

`CH-COMMON` is at version 11. Each version adds to the one before:

| Version | Adds                                                                                                                     |
| ------- | ------------------------------------------------------------------------------------------------------------------------ |
| 2       | the expense ledgers the reverse-charge list posts to                                                                     |
| 3       | the petty expense heads and the ledgers cash differences and staff claims post to                                        |
| 4       | transit loss, or a claim on the carrier, for a piece lost between locations                                              |
| 5       | where a bank's interest goes, and the other side of opening balances typed in one by one                                 |
| 6       | the shop wallet, a current liability                                                                                     |
| 7       | what payment gateways hold back in disputes, what customers owe after a lost dispute, and bad debts written off          |
| 8       | the wallet ledger named **Customer wallet balances**                                                                     |
| 9       | the group **Money on its way to the bank** under current assets, where each payment method's and gateway's clearing sits |
| 10      | Advances to suppliers, Prepaid expenses and TDS receivable under Loans and advances                                      |
| 11      | PayPal mark-up refunded, under indirect expenses                                                                         |

The four balance sheets are at version 5: other current assets read the group **Money on its way to the bank** ledger by ledger, and the role `payment_method_clearing` (a method clearing made before the group existed sits in Current assets). `payment_method_clearing` is a first-use role.

### Updates

A newer version than the one installed shows as **Installed · update vN** in the library and is never installed by itself. Opening it shows what it changes (`versionChanges`: added, removed, renamed and changed items, entries or lines) and the company's own changes it keeps (`keptChanges`: a group or ledger the company renamed, and a role, or a rule set entry's expense, that goes to a ledger of the company's own). **Install from** _day_ records the version; for a chart it first adds the groups and ledgers the books lack, by key (`chartInstallPlan`): nothing the company has is renamed, moved or removed, and a new ledger gives up any role someone in the books already plays. Documents dated before the version's first day keep the rule they were made with. Each install is in the edit log (`accounts.template.install`, with the versions before and after and what was added). The rules are in `packages/core-domain/src/templates/update-rules.ts`; the service is `apps/api/src/ledger/template-updates.ts`.

## Installing the books

The first read of the chart seeds it from the templates the company's kind unlocks: the newest version of each chart template, merged by `mergeCharts`. Two templates defining the same group or ledger key refuse with `template_duplicate_key:<key>`; a group or ledger pointing at a group none of them has refuses with `template_unknown_parent:<key>` or `template_unknown_group:<key>`.

Each group and ledger is installed with its template key as its system key and the template's roles. What was installed is recorded in `templateInstalls` (code, version, when, by whom) when the books are set up. A chart that already exists is never seeded again.

A financial statement (profit and loss, balance sheet) prints from an installed report layout. When none installed fits it, the statement first records every report layout the company's kind unlocks and the books lack, at its newest version and by the person who asked (`installUnlockedReports`), then prints. Only report layouts are recorded this way, never a chart or a tax rule set, so books set up before a layout joined the library still print it. When no layout fits even then, the statement is refused with `statement_not_installed`.

The library row for each template says which version is installed and whether a newer one is waiting (`updateAvailable`). A newer version is never installed by itself.

## API

| Method and path                                     | Purpose                                                                    | Permission               |
| --------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------ |
| `GET /admin/accounts/templates`                     | every template without its versions, with lock state and installed version | `accounts.index`         |
| `GET /admin/accounts/templates/:code`               | one template with every version (404 when unknown)                         | `accounts.index`         |
| `GET /admin/accounts/templates/opens?kind=`         | what a kind opens, and whether the books are set up                        | `accounts.index`         |
| `POST /admin/accounts/templates/set-up-books`       | install the books from the unlocked templates, once                        | `accounts_template.edit` |
| `POST /admin/accounts/templates`                    | New template (a draft)                                                     | `accounts_template.edit` |
| `POST /admin/accounts/templates/import`             | Import a template from another deployment                                  | `accounts_template.edit` |
| `PUT /admin/accounts/templates/:code/draft`         | Save draft                                                                 | `accounts_template.edit` |
| `GET /admin/accounts/templates/:code/changes`       | what the draft changes from the newest version                             | `accounts.index`         |
| `POST /admin/accounts/templates/:code/publish`      | Publish the draft as the next version (a rule set's answer has `impact`)   | `accounts_template.edit` |
| `GET /admin/accounts/templates/:code/impact`        | documents of open periods a rule set version would change                  | `accounts.index`         |
| `GET /admin/company/books-start`                    | the books start day, or the one proposed from the books                    | `setting.index`          |
| `PUT /admin/company/books-start`                    | confirm or change it (`company.edit`; earlier: super admin)                | `setting.index`          |
| `GET /admin/company/turnover?day=`                  | the preceding year's confirmed turnover, and every year confirmed          | `setting.index`          |
| `PUT /admin/company/turnover`                       | confirm a year's turnover (`company.edit`)                                 | `setting.index`          |
| `GET /admin/accounts/templates/:code/preview?asAt=` | a report template on this company's books                                  | `accounts.index`         |
| `GET /admin/accounts/templates/:code/update`        | a newer version, what it changes and what is kept                          | `accounts.index`         |
| `POST /admin/accounts/templates/:code/install`      | install that version (`{ version }`, the one shown)                        | `accounts_template.edit` |
| `GET /admin/accounts/roles`                         | roles in this company's books                                              | `accounts.index`         |
| `PUT /admin/accounts/roles/:key`                    | point a ledger role at another ledger (super admin)                        | `accounts_template.edit` |
| `GET /admin/company/convert/preview?kind=&lastDay=` | what converting would do (super admin)                                     | `accounts_template.edit` |
| `POST /admin/company/convert`                       | convert to another kind (super admin)                                      | `accounts_template.edit` |

Making and publishing templates and setting up the books need `accounts_template.edit`, held by the Administrator role and the CA login. After adding it, run `pnpm seed:system-roles` so the Administrator role holds it.

## Collections

- `accountsTemplates`: one document per template, its versions inside; `code` is unique. A save only replaces the copy that was read (`template_changed` otherwise).
- `templateInstalls`: one document per template code, the version the books took.
