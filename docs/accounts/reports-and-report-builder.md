---
title: Reports and the report builder
description: The reports library on Accounts › Reports, the report builder with its sources, fields, conditions, groups, totals and pivot, saved reports and who may open them, and the reports for outstanding, the audit trail, stock verification, cash flow, ratios and the trial balance.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2026-12-31'
search_keywords: reports library report builder custom report dataset source ledger lines invoice lines invoices credit notes margin payments audit trail columns filters conditions all any none group by totals sort sum count average distinct date groups pivot columns shelf save as template saved report folder share roles moving period preview export trial balance cash flow ratios outstanding ageing debtors creditors audit report chips stock verification CARO customer money we hold cash paid above the limit not deductible 40A(3)
source_of_truth:
    - packages/contracts/src/reports.ts
    - packages/core-domain/src/reports/report-engine.ts
    - packages/core-domain/src/reports/report-shape.ts
    - packages/core-domain/src/reports/audit-templates.ts
    - packages/core-domain/src/reports/books-reports.ts
    - packages/core-domain/src/reports/cash-flow.ts
    - packages/core-domain/src/reports/caro-stock.ts
    - apps/api/src/reports/report-builder.controller.ts
    - apps/api/src/reports/report-builder.service.ts
    - apps/api/src/reports/books-reports.service.ts
    - apps/api/src/reports/statements.controller.ts
    - apps/api/src/reports/books-export.ts
    - apps/api/src/reports/caro-stock.ts
    - apps/api/src/reports/cash-paid-over-limit.ts
    - apps/api/src/reports/small-supplier-dues.ts
    - apps/api/src/insights/insights-report-sources.ts
    - apps/admin/src/app/features/accounts/reports
---

# Reports and the report builder

Accounts › **Reports** is the one place every report in the admin can be found. It lists the built-in reports by subject, each opening on the screen that owns it, and the reports people have saved from the report builder. The report builder makes a table from one kind of data: pick the data, the columns, the conditions, the groups and the totals, and save the choices to run again. Accountants, the CA and managers use both; the builder's engine is `runReport` in `packages/core-domain/src/reports/report-engine.ts`.

## The reports library

Accounts › **Reports** (`/accounts/reports`) opens for anyone with `accounts.index`. **Find a report** narrows every group by name, and **New report** opens the builder.

| Group                    | Report                                                            | Opens                                               | Described in                                              |
| ------------------------ | ----------------------------------------------------------------- | --------------------------------------------------- | --------------------------------------------------------- |
| Financial statements     | Balance sheet                                                     | `/accounts/reports/statement/balanceSheet`          | [Financial statements](./financial-statements.md)         |
|                          | Profit and loss                                                   | `/accounts/reports/statement/profitLoss`            | [Financial statements](./financial-statements.md)         |
|                          | Profit and loss by location                                       | `/accounts/reports/pl-by-location`                  | [Financial statements](./financial-statements.md)         |
|                          | Trial balance                                                     | `/accounts/reports/trial-balance`                   | [Trial balance](#trial-balance)                           |
|                          | Cash flow                                                         | `/accounts/reports/cash-flow`                       | [Cash flow](#cash-flow)                                   |
|                          | Ratios                                                            | `/accounts/reports/ratios`                          | [Ratios](#ratios)                                         |
| Books                    | Day book                                                          | `/accounts/day-book`                                | [Accounts lists](./accounts-lists.md#day-book)            |
|                          | Cash book, Ledger                                                 | `/accounts/ledgers`                                 | [General ledger](./general-ledger.md#chart-of-accounts)   |
|                          | Bank book                                                         | `/accounts/banks`                                   | [Bank accounts](./banks.md)                               |
|                          | Sales register, Purchase register                                 | `/accounts/sales-and-purchases/…`                   | [Accounts lists](./accounts-lists.md#sales-and-purchases) |
|                          | Journal register                                                  | `/accounts/vouchers/journal`                        | [Accounts lists](./accounts-lists.md#vouchers-tabs)       |
|                          | Audit report                                                      | `/accounts/reports/audit`                           | [The audit report](#the-audit-report)                     |
|                          | Statutory dues                                                    | `/accounts/reports/statutory-dues`                  | [Statutory dues](#statutory-dues)                         |
| Receivables and payables | Customer outstanding with ageing                                  | `/accounts/reports/ageing/customers`                | [Outstanding with ageing](#outstanding-with-ageing)       |
|                          | Customer money we hold                                            | `/accounts/reports/customer-money`                  | [Customer money we hold](#customer-money-we-hold)         |
|                          | Supplier outstanding with ageing                                  | `/accounts/reports/ageing/suppliers`                | [Outstanding with ageing](#outstanding-with-ageing)       |
|                          | Business statements                                               | `/businesses`                                       | [Businesses and zones](../admin/businesses-and-zones.md)  |
|                          | Supplier bills unpaid                                             | `/stock/reports`, **Unpaid bills**                  | [Purchases and stock](../admin/purchases-and-stock.md)    |
|                          | Unpaid to small suppliers                                         | `/accounts/reports/small-supplier-dues`             | [Unpaid to small suppliers](#unpaid-to-small-suppliers)   |
| GST                      | GST returns, GSTR-2B, GSTR-9, every GST report                    | `/accounts/gst/…`                                   | [GST returns](./gst-returns.md)                           |
|                          | Reverse charge register                                           | `/accounts/vouchers/selfInvoices`                   | [Self-invoices](./self-invoices.md)                       |
|                          | E-invoices, E-way bills                                           | `/accounts/e-invoices`, `/accounts/e-way-bills`     | [Tax invoices](./tax-invoices.md)                         |
| Stock                    | Stock ageing, valuation, register, movements, In transit, Reorder | `/stock/…`, `/transfers/stock`                      | [Purchases and stock](../admin/purchases-and-stock.md)    |
|                          | Stock verification (CARO 3(ii)(a))                                | `/accounts/reports/caro-stock`                      | [Stock verification](#stock-verification)                 |
|                          | Form 3CD quantities (clause 35)                                   | `/accounts/reports/form-3cd-quantities`             | [Form 3CD quantities](#form-3cd-quantities)               |
| Sales                    | Sales by anything (builder)                                       | `/accounts/reports/new?data=invoices`               | [The report builder](#the-report-builder)                 |
| Fixed assets and payroll | Asset register, Depreciation                                      | `/accounts/assets`, `/accounts/assets/depreciation` | [Fixed assets](./fixed-assets.md)                         |
| Cash                     | Cash sheets, Differences, Petty expenses, Counter summary         | `/cash/…`                                           | [Cash](./cash.md), [Counter](./counter.md)                |
|                          | Cash paid above the limit                                         | `/accounts/reports/cash-paid-over-limit`            | [Cash paid above the limit](#cash-paid-above-the-limit)   |

The audit report is listed only for people who hold `accounts.lock`, so nobody is offered a link that answers No access.

Under the groups, the library shows one card per folder of saved reports this person may open.

## The report builder

**New report** (`/accounts/reports/new`) and every saved report (`/accounts/reports/saved/:id`) open the builder. It has three steps and a preview that follows every choice.

### 1 · Report on

**Data** chooses the source and **Period** the days. Each source gives one row per thing:

| Source (`dataset`) | One row per                                                                    | Also needs                           |
| ------------------ | ------------------------------------------------------------------------------ | ------------------------------------ |
| `ledgerLines`      | Voucher line in the period (the year's closing vouchers left out)              | —                                    |
| `invoiceLines`     | Line of an issued tax invoice or credit note                                   | —                                    |
| `invoices`         | Tax invoice or credit note, with its cost of goods and margin from its posting | —                                    |
| `payments`         | Payment marked against a payment method and received in the period             | —                                    |
| `auditLines`       | Field changed in the audit trail                                               | `audit.index`                        |
| `orderLines`       | Paid order line                                                                | Insights › Reports, `order.index`    |
| `orders`           | Paid order                                                                     | Insights › Reports, `order.index`    |
| `customers`        | Customer who paid for an order in the period                                   | Insights › Reports, `customer.index` |
| `returns`          | Returned line whose goods came back in the period                              | Insights › Reports, `order.index`    |
| `stock`            | Tracked variant, as it stands today (the period is not used)                   | Insights › Reports, `stock.index`    |
| `purchases`        | Supplier with purchase orders or goods received in the period                  | Insights › Reports, `purchase.index` |
| `shipments`        | Shipment delivered in the period                                               | Insights › Reports, `order.index`    |

The order lines and orders sources have a **Salesman** column, the name a counter bill keeps for its salesman (empty on other orders). **Sales by salesman** is a report on `orders` grouped by Salesman, with Sales, Pieces and the order count as its figures; add Month under Columns to spread it by month, or a condition on the sales channel to keep counter bills only. It is saved, shared and exported like any other report ([Sales commission](./sales-commission.md#reports)).

A credit note's quantities and amounts are negative, so a report of invoices and credit notes nets them. A commercial credit note (`commercialCreditNote`, one issued after the last day to lower GST) takes off its value and no tax. The last seven sources are read from the Insights summaries; how they are kept is in [Insights](../admin/insights.md#the-accounts-report-builder-as-a-pivot). "Insights › Reports" means the person holds `insights.index` and their role sees the Insights **Reports** tab.

### 2 · Columns

**Add a column** offers the source's fields. A field has a type that decides how it is shown and what can be done with it:

| Type      | Shown as                      | Can be                                       |
| --------- | ----------------------------- | -------------------------------------------- |
| `text`    | Words                         | Grouped, counted, spread across columns      |
| `date`    | A day                         | Grouped by day, week, month, quarter or year |
| `money`   | Rupees (stored as paise)      | Summed, averaged, compared                   |
| `number`  | A number                      | Summed where it adds up, averaged, compared  |
| `percent` | A share, worked out from sums | Compared                                     |

The fields of the books' own sources:

| Source         | Fields                                                                                                                                                                                                                      |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ledgerLines`  | `date`, `month`, `voucher`, `voucherKind`, `source`, `ledger`, `group`, `location`, `narration`, `debit`, `credit`, `net`                                                                                                   |
| `invoiceLines` | `date`, `month`, `document`, `documentKind`, `gstin`, `location`, `buyer`, `buyerGstin`, `state`, `product`, `sku`, `hsn`, `unit`, `quantity`, `ratePercent`, `taxable`, `cgst`, `sgst`, `igst`, `tax`, `total`             |
| `invoices`     | `date`, `month`, `document`, `documentKind`, `gstin`, `location`, `buyer`, `buyerGstin`, `state`, `order`, `taxable`, `tax`, `total`, `cost`, `margin`, `marginPercent`                                                     |
| `payments`     | `date`, `month`, `location`, `method`, `instrument`, `reference`, `payments`, `amount`                                                                                                                                      |
| `auditLines`   | `date`, `month`, `time`, `weekday`, `who`, `module`, `action`, `record`, `field`, `before`, `after`, `changePercent`, `reason`, `changes`, `askedBy`, `device`, `network`, `method`, `oddHours`, `selfApproved`, `saleLive` |

`GET /admin/accounts/reports/catalogue` answers every source with its fields, their types and whether each adds up (`REPORT_DATASETS`). A payment taken at no store (a bank transfer, a payment link) has the location "Not at a store".

### 3 · Filters, groups and totals

**Conditions.** **Keep rows that match** all, any or none of the conditions. **Add a group** puts a group of conditions inside, with its own all, any or none; groups nest three deep. Each condition is a field, a test and a value:

| Field type                 | Tests                                                                                                                                                             |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Words                      | is, is not, is one of, is none of, contains, does not contain, starts with, ends with, is empty, is not empty, is the same as (another field), is not the same as |
| Numbers, money and percent | is, is not, is more than, is at least, is less than, is at most, is between, is not between, is empty, is not empty                                               |
| Dates                      | is, is more than, is less than, is between, is in the last N days, is in this month, is in the previous month, is empty, is not empty                             |
| A time of day              | The words' tests, and is between two times                                                                                                                        |

"In the last N days", "this month" and "the previous month" count from today in India. Several values are typed with commas between them. The tests are `OPS_BY_TYPE` in `report-builder-page.ts`.

**Group by** takes up to three fields, in order. A grouped report shows one row per group:

- a money or number column is summed, unless **Sum up as** says count, average, lowest, highest or distinct;
- a word or date column shows only when it is counted;
- a percent is worked out again from the group's sums, never averaged;
- a date field in **Group by** can be read as its day, week (from Monday), month, quarter or financial year (**Group dates by**). Quarters and years follow the company's own year start on Settings › Company.

**Columns** (the pivot) spreads one more field across the table: each figure repeats once per value of that field, with its own total, for at most 24 values. It needs a **Group by** first, and the field cannot be one of the groups.

**Totals** adds a total row for the columns that add up. **Sort** orders the rows by one column.

### The preview and the full run

The preview shows the first 50 rows and says how many there are. **Export** runs the whole report and saves it through the [Export menu](../admin/exports.md). A report of more than 5,000 rows is not exported in part: the screen asks for a shorter period.

In a grouped report:

- **▸** opens a kind into its types, when the report is grouped by kind first;
- a right-click on a number offers **See the rows behind this number**: the same report as a plain list, with the row's groups as conditions;
- **Chart this** opens the Insights chart builder on the report's first group and figure, for order lines and orders.

### Limits

| Limit                                      | Value  | Refused with       |
| ------------------------------------------ | ------ | ------------------ |
| Rows in a preview                          | 50     | —                  |
| Rows in a run                              | 5,000  | — (`truncated`)    |
| Vouchers a period may hold (`ledgerLines`) | 20,000 | `report_too_large` |
| Summary lines an Insights source reads     | 50,000 | `report_too_large` |
| Audit records an `auditLines` report reads | 5,000  | —                  |
| Columns                                    | 20     | validation         |
| Conditions in a group, groups in a group   | 10, 10 | validation         |
| Group by fields, totals                    | 3, 12  | validation         |

### What a person sees

A report never shows more than its reader may see:

- the books' sources read only the locations the person may see;
- cost, margin, stock value and spend in the Insights sources stay empty without `stock.cost`;
- the audit trail source is offered only with `audit.index`.

## Saved reports

**Save as template** keeps the choices, never the figures.

| Field                  | Meaning                                                                                                   |
| ---------------------- | --------------------------------------------------------------------------------------------------------- |
| Name                   | The report's name in the library                                                                          |
| Folder                 | The card it sits on; "Saved by you" unless typed                                                          |
| Who can open it        | **Only me**, **Chosen roles** (at least one), or **Everyone who may see these figures**                   |
| Keep the period moving | With a preset such as "This month", the period is worked out again each time; otherwise the days are kept |

- Whoever opens a saved report sees only the locations and figures their own role allows.
- Only its maker changes or deletes a saved report. A change made on a copy someone has since replaced is refused (`report_definition_changed`).
- A report shared with someone who cannot see its source says so in place of rows.

### The starting audit reports

People with `audit.index` also see twenty starting reports on the audit trail, in three folders. They are built in (`AUDIT_REPORT_TEMPLATES`), open to everyone who may see the audit trail, and run for this month until the period is changed.

| Folder                   | Reports                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Audit: for this business | `AR-PRICE` Price changes · `AR-STOCK` Stock write-offs, adjustments, counts and transfers · `AR-CANCEL` Cancelled, voided and reversed · `AR-LOCK` Periods locked and returns filed · `AR-RETURN` Returns and refunds · `AR-CASH` Cash sheets, differences and cash paid out · `AR-PAY` Payroll: payslip edits, salary changes and attendance · `AR-PARTY` Supplier, bank and business details changed |
| Audit: for any business  | `AR-ROLE` Users and roles: who was given or lost which permission · `AR-APPROVE` Approvals, by who approved · `AR-EXPORT` Data exported · `AR-DELETE` Deleted records · `AR-SELF` Approved by the person who asked · `AR-SETTING` Settings changed                                                                                                                                                     |
| Audit: software usage    | `AR-ACCESS` Passwords, PINs and invitations · `AR-SIGNIN` Sign-ins, by person and device · `AR-FAILED` Failed sign-ins and lock-outs · `AR-ODD` Sign-ins at odd hours · `AR-DEVICE` Devices used to sign in, by person · `AR-SESSION` Sign-outs, and passwords and PINs changed                                                                                                                        |

`AR-FAILED` and `AR-ACCESS` also show each refused proof of who somebody is: a wrong password when somebody signed in to the admin must prove it is them before a sensitive change, and a wrong password or code when a shopper is asked to prove that the account is theirs. The shopper is shown by their id. Of what shoppers do, the audit trail source holds only that (`AUDIT_REPORT_SHOPPER_ACTIONS`); the rest is on the audit trail itself.

A new action on people, sign-ins or refused tries goes into the report it belongs to. `report-builder-audit.test.ts` reads the API for such actions and fails on one that no report names.

A starting report cannot be changed or deleted (`report_definition_built_in`). Saving it makes the person's own copy.

## Trial balance

Accounts › Reports › **Trial balance** shows each ledger's balance as at a day up to today ([which days](./general-ledger.md#the-days-a-person-gives-the-books)), debit or credit, at **Group level** or for **Every ledger**, for the whole business or one location. Zero balances are left out, and total debits equal total credits. When the accounts or their balances can't be read, **Try again** stands in place of the table.

The figures are the year's: income and expense ledgers show the year so far, and earlier years' profit sits in the profit and loss account. The year is the company's books year, counted from the first day that Settings › Company's **Financial year starts in** gives for the day asked. On a financial year's last day the trial balance shows the books before closing: the voucher that moves the year's profit is left out, as the closing entries are, and the answer says so (`beforeClosing`). The page then shows a line above the table: the figures are the books before closing, and the balances on Accounts › Ledgers include that voucher.

## Cash flow

Accounts › Reports › **Cash flow** gives the change in cash and bank over a period by the indirect method (`cashFlowStatement` in `packages/core-domain/src/reports/cash-flow.ts`). Every ledger is placed by the nearest group above it that the report knows:

| Section                   | Lines                                                                                                                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| From running the business | Profit for the period, depreciation added back, and the change in customers, stock, advances, other current assets, suppliers, taxes, provisions and other current liabilities |
| From investing            | Fixed assets and investments                                                                                                                                                   |
| From financing            | Owners' capital, reserves, partners' current accounts, loans and bank overdraft                                                                                                |

The three sections add up to the net change, shown between cash and bank at the start and at the end. Interest, remuneration and profit shares to partners count as financing. When a ledger sits in a group the report cannot place, the page says the lines do not add up to the change in cash and asks for the chart to be checked.

## Ratios

Accounts › Reports › **Ratios** works eight ratios out for a period from the chart's groups (`ratios` in the same file). A ratio whose divisor is nothing shows a dash.

| Ratio          | Worked out as                                                |
| -------------- | ------------------------------------------------------------ |
| Current ratio  | Current assets ÷ current liabilities                         |
| Quick ratio    | Current assets less stock ÷ current liabilities              |
| Gross margin   | Gross profit ÷ sales, in percent                             |
| Net margin     | Net profit ÷ sales, in percent                               |
| Debtor days    | Customers' balance × days in the period ÷ sales              |
| Creditor days  | Suppliers' balance × days in the period ÷ purchases          |
| Stock turnover | Direct costs ÷ average of opening and closing stock          |
| Debt to equity | Loans and overdraft ÷ capital, reserves and current accounts |

## Outstanding with ageing

**Customer outstanding with ageing** and **Supplier outstanding with ageing** list each party's dues as at a day, largest first, in five columns by how long past its due day each amount is:

| Column    | Days past due |
| --------- | ------------- |
| Not due   | 0 or fewer    |
| 1–30 days | 1 to 30       |
| 31–60     | 31 to 60      |
| 61–90     | 61 to 90      |
| Over 90   | more than 90  |

The day can be any day up to today, so a year-end schedule can be printed after later entries exist. A party that owes nothing is left out. How a customer's and a supplier's dues are built, so that each schedule adds up to its ledger, is in [Financial statements](./financial-statements.md#outstanding-with-ageing-as-at-a-day).

## The audit report

Accounts › Reports › **Audit report** lists every change across the books in a period, newest first, with who made it. It needs `accounts.lock`. A change is the books' when its action starts with one of the prefixes in `BOOKS_AUDIT_PREFIXES`: accounts, accounts templates, banks, set-offs between a business's two accounts, cash, the counter, credit and debit notes, document locks, e-documents, GST, the days an order's parcels left and came, payment vouchers, purchases, refund vouchers, returns, self-invoices, settlements, stock and transfers.

The chips narrow the list, each with its count:

| Chip        | A change falls under it when                                                                                                                                                      |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| All         | Always                                                                                                                                                                            |
| Edits       | Its action ends in update, edit or save                                                                                                                                           |
| Backdated   | It was keyed later than its kind's level in Settings › Date rules, or its parcel left before its invoice; a change whose day has no level: it is dated before the day it was made |
| Cancelled   | Its action cancels, voids or reverses                                                                                                                                             |
| Unlocks     | It makes a month's lock looser, unlocks a document, or takes a return's filing back                                                                                               |
| Take-overs  | Someone took a document over from another person                                                                                                                                  |
| Super admin | A person who holds the Administrator role made it                                                                                                                                 |

A parcel's row reads the parcel, the day it left or came, and, where it left before its tax invoice was made, that invoice with its day and the GST of the parcel's pieces ([The day a parcel left](../business-flows/order-fulfilment.md#the-day-a-parcel-left)).

Under **Backdated** a line says so and opens the levels. The entries themselves, for the accountant to look at once, are on [Accounts › Keyed late](./keyed-late.md).

The search box matches the person, the action, the record and the change. **Export** saves every matching row. One report reads at most 10,000 audit records; narrow the period beyond that.

The audit report and the report builder's audit trail source differ in reach: the audit report covers the books for people who lock months, and the audit trail source covers every admin action for people who hold `audit.index` ([Users, roles and audit](../admin/users-roles-and-audit.md)).

## Stock verification

Accounts › Reports › **Stock verification (CARO 3(ii)(a))** lists each stock count posted in a period by class of stock: pieces, and fabric by the metre. Each class shows the book quantity, the counted quantity, the difference, its share of the book quantity and its value at cost. A class whose difference reaches the line in force is marked for the auditor's report.

Whether the order applies to the company's year, and the line itself, are read from `RS-CARO` on the year's last day ([Tax rule sets](./tax-rule-sets.md#rs-stock-rs-caro-rs-years-rs-labour)). Where it does not apply, the page says why and lists no counts. The report filters and exports by location. Its two days are picked, from the eve of the books to today, and it opens on the books year so far. See [Year close](./year-close.md#reports-for-the-auditor).

## Customer money we hold

Accounts › Reports › **Customer money we hold** lists, as at today, each customer's money that is still theirs: paid for orders with no issued tax invoice, held after a stock-out note and not decided, and in their wallet. Under the table the two ledgers the money sits in are shown, with whether they agree with the table. See [Financial statements](./financial-statements.md#customer-money-we-hold).

## Statutory dues

Accounts › Reports › **Statutory dues** (`/accounts/reports/statutory-dues`) lists every GST, TDS and payroll payment or return that is overdue, due soon or due later: what it is and for whom (a GSTIN, a TDS section, a State), the period, the due day, the money still owed where there is any, and its state. **Due soon** looks 7, 15, 30, 60 or 90 days ahead. Two notes show above the list when they apply: TDS has been deducted and the company has no TAN (with the last day to apply), and GSTINs whose due dates could not be read, with a link to Settings › Accounts templates. The figures come from `GET /admin/accounts/statutory-dues` ([Payroll rules](./payroll-rules.md#statutory-dues)). Below desktop width each due is a card.

## Form 3CD quantities

Accounts › Reports › **Form 3CD quantities (clause 35)** (`/accounts/reports/form-3cd-quantities`) shows the quantities of goods traded in a books year, item by item: opening, opening stock loaded, purchases, purchase returns, sales, sales returns, shortage, excess, other and closing, in pieces or metres. The line above the table says whether a tax audit applies on the year's turnover, with the turnover and the limits in force from `RS-LIMITS`, and whether the turnover is the one confirmed on Settings › Company or the books' sales. The year is one of the books years Close the year offers. Below desktop width each item is a card.

## Cash paid above the limit

Accounts › Reports › **Cash paid above the limit** (`/accounts/reports/cash-paid-over-limit`) lists, for a books year, every person paid more cash in a day than the income-tax limit in force that day, for the CA. Each row gives the day, the person with their PAN, the day's cash and that day's limit, and every payment of the day with a link to it, what it was (the exception chosen, or not deductible), and who answered and when. The line above the table adds up what is not deductible, what is under an exception and what has no answer.

- Payments to suppliers, petty expenses and cash to staff (net pay, a bonus, a staff advance, an expense claim) are all listed. A salary opens its month’s payroll, a bonus opens the payroll of its year’s last month, and an advance opens the person’s advances.
- A payment made within the limit before another passed it shows as **not answered**: the law looks at the whole day.
- A payment on a bill that bought a fixed asset is marked: for income tax the amount is left out of the asset's cost.
- The rows are read from the payments themselves (`cashDaysOver`), so a payment that is reversed or cancelled leaves the list.

[Cash paid to one person](./cash.md#cash-paid-to-one-person) says which payments are added up and how the answer is asked.

## Unpaid to small suppliers

Accounts › Reports › **Unpaid to small suppliers** (`/accounts/reports/small-supplier-dues`) lists, for the CA, every bill of a micro or small supplier still unpaid when a books year ended, with the last day the law gave to pay it ([Paying small suppliers in time](../admin/purchases-and-stock.md#paying-small-suppliers-in-time)). The page opens on the last year ended; a year still running is read as it stands today.

- **The line above the table** adds up what was unpaid past its last day and, apart from it, what was still within its days. Below it is the income-tax section by which the first is deducted only in the year it is paid, from the rule in force on the year's last day.
- **What each bill still owed** is the creditors' ageing's own working on that day (`supplierRowsAsAt`), so the two reports agree. A set-off kept only on the business's account settles the oldest bills first.
- **A bill whose last day is the year's last day** and that was not paid on it is past its day.
- **Suppliers nobody has asked** about a registration, and who were owed money on that day, are named below the table: their bills may belong in the list.
- The registration read is the one saved today. The supplier's record keeps no earlier ones, so a supplier that registered later is counted for its older bills too.

## Exports

| What                                    | Where                                    | Formats                                                         |
| --------------------------------------- | ---------------------------------------- | --------------------------------------------------------------- |
| Any report table or builder report      | The page's **Export** menu               | CSV, Excel, PDF ([Exports](../admin/exports.md))                |
| Balance sheet and profit and loss       | **PDF** and **Excel** on the statement   | [Financial statements](./financial-statements.md#pdf-and-excel) |
| The books for the CA or another program | Accounts › Import › **Export the books** | [Books import and export](./books-import-and-export.md)         |
| GST portal files                        | The GST return's page                    | [GST returns](./gst-returns.md)                                 |

## API

| Method | Path                                                 | Permission       | Does                                                               |
| ------ | ---------------------------------------------------- | ---------------- | ------------------------------------------------------------------ |
| GET    | `/admin/accounts/reports/catalogue`                  | `accounts.index` | Every source and its fields                                        |
| POST   | `/admin/accounts/reports/run`                        | `accounts.index` | A report's table for a period (`ReportRun`; `preview` for 50 rows) |
| GET    | `/admin/accounts/reports/saved`                      | `accounts.index` | Saved reports this person may open                                 |
| GET    | `/admin/accounts/reports/saved/:id`                  | `accounts.index` | One saved report                                                   |
| POST   | `/admin/accounts/reports/saved`                      | `accounts.index` | Save a report as a template                                        |
| PUT    | `/admin/accounts/reports/saved/:id`                  | `accounts.index` | Change a saved report (its maker only)                             |
| DELETE | `/admin/accounts/reports/saved/:id`                  | `accounts.index` | Delete a saved report (its maker only)                             |
| GET    | `/admin/accounts/reports/ageing/:side`               | `accounts.index` | Outstanding with ageing; `asAt` optional                           |
| GET    | `/admin/accounts/reports/audit`                      | `accounts.lock`  | The audit report: `from`, `to`, `chip`, `q`, `page`, `pageSize`    |
| GET    | `/admin/accounts/reports/cash-flow`                  | `accounts.index` | Cash flow for `from`–`to`                                          |
| GET    | `/admin/accounts/reports/ratios`                     | `accounts.index` | Ratios for `from`–`to`                                             |
| GET    | `/admin/accounts/reports/caro-stock`                 | `accounts.index` | Stock verification for a period and location                       |
| GET    | `/admin/accounts/reports/customer-money`             | `accounts.index` | Customer money held today                                          |
| GET    | `/admin/accounts/reports/form-3cd-quantities?year=`  | `accounts.index` | Quantities of goods traded in a year, for the tax audit form       |
| GET    | `/admin/accounts/reports/cash-paid-over-limit?year=` | `accounts.index` | Cash paid to one person above the day's limit in a year            |
| GET    | `/admin/accounts/reports/small-supplier-dues?year=`  | `accounts.index` | Unpaid to micro and small suppliers when a year ended              |
| GET    | `/admin/accounts/trial-balance?on=&locationId=`      | `accounts.index` | The trial balance as at a day                                      |

Every route here gives figures of the whole company and opens only for people who have every location (`403 location_out_of_scope`; [the place guard](../backend/security-and-identity.md)).

### A report's shape

`ReportSpec` is what a report shows; `ReportRun` adds `from`, `to` and `preview`.

| Field        | Meaning                                                                 |
| ------------ | ----------------------------------------------------------------------- |
| `dataset`    | The source                                                              |
| `columns`    | 1 to 20 field keys                                                      |
| `filters`    | The report's own conditions: `field`, `op`, `values`                    |
| `match`      | How they join: `all` (the default), `any` or `none`                     |
| `groups`     | Groups of conditions, each with its own `match`, `filters` and `groups` |
| `groupBy`    | Up to three fields                                                      |
| `totals`     | Columns with a total row                                                |
| `sort`       | `{ field, direction }` or null                                          |
| `aggregates` | Per value column: `sum`, `count`, `avg`, `min`, `max` or `distinct`     |
| `buckets`    | Per date column: `day`, `week`, `month`, `quarter` or `fy`              |
| `pivot`      | The field spread across the table, or null                              |

The answer is a `ReportTable`: `columns` (key and type), `rows`, `totals`, `count` and `truncated`. Money is in paise. A pivot column's key is `<figure>@<value>`.

### Refusals

| Code                                  | Meaning                                                       |
| ------------------------------------- | ------------------------------------------------------------- |
| `report_period_backwards`             | The period ends before it starts                              |
| `report_field_unknown:<key>`          | A column, condition or group names a field the source lacks   |
| `report_total_not_summable:<key>`     | A total on a column that does not add up                      |
| `report_aggregate_needs_number:<key>` | Sum, average, lowest or highest on words or a date            |
| `report_bucket_needs_date:<key>`      | A date group on a field that is not a date                    |
| `report_pivot_needs_group`            | A pivot with no group                                         |
| `report_pivot_in_group`               | The pivot field is also a group                               |
| `report_year_start_missing`           | A quarter or year group with no year start to count from      |
| `report_too_large`                    | Too many entries for one report; pick a shorter period        |
| `report_audit_not_allowed`            | The audit trail source without `audit.index` (403)            |
| `report_source_not_allowed`           | An Insights source without Insights › Reports (403)           |
| `report_area_not_allowed`             | An Insights source whose own area the person cannot see (403) |
| `report_roles_needed`                 | Shared with chosen roles and none chosen                      |
| `report_definition_not_found`         | No such saved report (404)                                    |
| `report_definition_not_yours`         | Not shared with this person, or not theirs to change (403)    |
| `report_definition_built_in`          | A starting report cannot be changed or deleted (403)          |
| `report_definition_changed`           | Someone else changed it meanwhile (409)                       |
| `ageing_as_at_future`                 | The ageing day is after today                                 |

## Collections

Saved reports are kept in `reportDefinitions`, one document per report with its `spec`, folder, sharing and a `version` that guards against two people saving at once. Its maker is named as they are called now; the name kept with it shows only once the account is gone. Nothing else on this page is stored: every report is worked out from the books when it is asked for.

## Extending

**A field on a source.** Add it to the source's list in `REPORT_DATASETS` with its type, fill it in the row the API builds (`ledgerLines`, `invoiceLines`, `invoiceRows`, `paymentRows` or `auditLines` in `report-builder.service.ts`), and add its name `report_field_<key>` to both languages.

**A source.** Add its key to `ReportDataset` in the contracts and to `ReportDatasetKey` and `REPORT_DATASETS` in the engine, build its rows in the service with the reader's locations applied, and add `report_dataset_<key>` to both languages. A source that needs a permission of its own checks it in `run`, as the audit trail source does.

**A built-in report.** Add a row to `REPORT_LIBRARY` in `apps/admin/src/app/features/accounts/reports/reports-library.ts` with its words key and route, and a `permission` when it asks for more than `accounts.index`.

**A starting audit report.** Add a template to `AUDIT_REPORT_TEMPLATES` with a code, its columns and its conditions.

## Limitations

- The audit report reads at most 10,000 audit records of a period. For a longer period its answer carries `complete: false` and holds the newest records only; the page says so above the table and asks for a shorter period. The edit log export refuses such a period instead ([Books import and export](./books-import-and-export.md#exporting-the-books)). The audit trail source reads 5,000 and is cut off at the newest records.
- A pivot spreads at most 24 values; the rest are left out in their sorted order.
