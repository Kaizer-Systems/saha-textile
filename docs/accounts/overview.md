---
title: Accounts and tax
description: The front door of the accounts section, with the books, money, sales and purchase documents, GST, TDS and e-invoices, and the page that documents each part.
status: implemented
audience: [beginner, backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: accounts books accounting ledger vouchers bank cash settlements invoices credit notes refunds expense bills GST TDS e-invoice e-way bill returns periods locks year close reports statements transfers commission overview map
source_of_truth:
    - apps/admin/src/app/shared/data/menu.ts
    - apps/admin/src/app/features/accounts
    - apps/admin/src/app/features/cash
    - apps/api/src/ledger
    - apps/api/src/gst
    - packages/core-domain/src/ledger
---

# Accounts and tax

This section documents the books of the business: the chart of accounts and its vouchers, bank accounts and cash, the documents of every sale and purchase, GST and TDS, the month locks and the year close, and the reports read from them. In the admin these are mainly the **Accounts** and **Cash** groups of the menu, with a few screens under **Purchases**, **Payroll** and **Settings**. Most Accounts pages show figures of the whole company, so the menu lists them only for a person whose locations are every location. Documents post to the books by rule when they are issued, and legal rates, limits and dates are kept as dated rule data ([Tax rule sets](./tax-rule-sets.md)).

The section is for the people who keep and read the books (the accountant, the business owner, an outside auditor) and for developers who change a posting, a document, a return or a report.

## Pages in this section

### The books

| Page                                                              | What it answers                                                                                                                        |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| [General ledger](./general-ledger.md)                             | How the chart of accounts, vouchers and their lines work, how documents post, and how months and documents are locked                  |
| [Accounts menu, lists and Overview](./accounts-lists.md)          | What the Overview, the Day book, Sales and purchases and the Vouchers tabs show, and how the voucher form works                        |
| [Accounts templates](./accounts-templates.md)                     | How charts of accounts, tax rule sets and report layouts are kept as dated templates, and how books are installed from them            |
| [Periods and locks](./periods-and-locks.md)                       | How a month is closed for staff and locked part by part, what a filed GST return shuts, and where a late document posts                |
| [Keyed late](./keyed-late.md)                                     | Which entries were keyed long after they happened, which parcels left before their invoice, and how the accountant marks each one seen |
| [Financial statements](./financial-statements.md)                 | How the profit and loss account, the balance sheet and profit and loss by location are worked out and printed                          |
| [Reports and the report builder](./reports-and-report-builder.md) | Which reports the library holds, and how a report is built, saved and opened by others                                                 |
| [Year close](./year-close.md)                                     | Which checks a financial year passes before it closes, what the closing entries are, and where the year's profit goes                  |
| [Books import and export](./books-import-and-export.md)           | How opening balances come in from another accounting program, and how the books are exported                                           |

### Money

| Page                                    | What it answers                                                                                             |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| [Bank accounts](./banks.md)             | How bank accounts are kept as ledgers, and how statements are imported and reconciled                       |
| [Cash](./cash.md)                       | How cash boxes, the day's cash sheet, differences, petty expenses and staff expense claims work             |
| [Payment methods](./payment-methods.md) | How every way a customer pays is set up with its own bank, and where its money waits on its way to the bank |
| [Settlements](./settlements.md)         | How payouts from gateways, card machines and couriers are imported, matched to payments and posted          |
| [Counter sales](./counter.md)           | How a sale at a store's counter is taken, paid, printed and exchanged, and what the counter summary shows   |

### Sales documents

| Page                                                      | What it answers                                                                                                  |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| [Tax invoices](./tax-invoices.md)                         | How a tax invoice is issued when goods leave, numbered per GSTIN, posted, printed and registered as an e-invoice |
| [Returns and credit notes](./returns-and-credit-notes.md) | How a return is checked piece by piece, and how credit notes, price adjustments and returned parcels are handled |
| [Refund vouchers](./refund-vouchers.md)                   | How a paid order is cancelled and refunded before its invoice, and what the refund voucher records               |

### Purchases and assets

| Page                                                                   | What it answers                                                                                                     |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| [Expense bills](./expense-bills.md)                                    | How bills for services and expenses are booked with their GST credit and paid                                       |
| [Self-invoices and payment vouchers](./self-invoices.md)               | How reverse-charge supplies, from suppliers with or without a GSTIN, and every payment to a supplier are documented |
| [Delivery partners' bills and month-end shipping](./delivery-bills.md) | How a delivery partner's bill is linked to parcels, and how shipping charged compares with shipping billed          |
| [Fixed assets](./fixed-assets.md)                                      | How the asset register, the monthly book depreciation and the asset rules work                                      |

### GST and TDS

| Page                                                                        | What it answers                                                                                                          |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| [Tax rule sets](./tax-rule-sets.md)                                         | How legal values are kept as dated rule data and looked up by a document's own date                                      |
| [GST returns](./gst-returns.md)                                             | How each GSTIN's returns are prepared from the books, approved, filed and locked                                         |
| [TDS](./tds.md)                                                             | How tax is deducted on supplier payments, paid by challan and worked into 26Q, and how TDS customers deduct is confirmed |
| [Government corrections](./government-corrections.md)                       | How a correction or a demand for a period already filed is recorded, paid and shown in the statements                    |
| [E-invoice and e-way bill](../gst-edocs/overview.md)                        | Which paths make an e-invoice or an e-way bill, which settings choose them, and how the order page uses them             |
| [Government e-invoice and e-way bill APIs](../gst-edocs/government-apis.md) | How the direct adapters use NIC's e-invoice API, IRIS IRP and NIC's e-way bill API                                       |
| [Masters India provider](../gst-edocs/provider-masters-india.md)            | How the provider path makes e-invoices and e-way bills through Masters India's plain-JSON API                            |

### Transfers and commission

| Page                                      | What it answers                                                                                                                       |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| [Stock transfers](./transfers.md)         | How stock moves between locations: requests, approval, dispatch on a challan or a branch invoice, receipt, and the books at each step |
| [Sales commission](./sales-commission.md) | How a counter bill earns its salesman commission by a rule set, and how it is held, paid by payroll and taken back on a return        |

## Where to go next

- The same work as step-by-step tasks: [Month end for the accountant](../guides/month-end-for-the-accountant.md), [GST returns step by step](../guides/gst-returns-step-by-step.md), [Close the financial year](../guides/close-the-financial-year.md) and [Sell at the counter](../guides/sell-at-the-counter.md).
- [Payroll and attendance](../payroll/overview.md): salaries, statutory returns and the [payroll rules](./payroll-rules.md).
- [Purchases and stock](../admin/purchases-and-stock.md): purchase entries and stock, which post to the books.
- [Payments](/payments): the gateways whose payouts the settlements import.
- [Admin orientation](../admin/overview.md#the-menu-group-by-group): every Accounts and Cash menu entry with its page.
- [Engineering standards](../governance/engineering-standards.md): the rule that keeps legal values out of code, and its guard.
- [Glossary](../reference/glossary.md): the words of the books, each with the page that owns it.
