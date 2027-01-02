---
title: Worklist
wide: true
description: How the Worklist gathers everything that waits on the signed-in person from across the admin, which permission puts each kind of row there, and how a tick or a cross answers it.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/admin/src/app/features/worklist
    - apps/admin/src/app/core/worklist/worklist.gateway.ts
    - apps/api/src/payroll/worklist.ts
    - apps/api/src/catalog/hsn-rate-check.service.ts
    - apps/api/src/ledger/ledger.service.ts
    - apps/api/src/payroll/setup-checks.ts
    - apps/api/src/cash/cash-moves.service.ts
    - apps/api/src/cash/cash.service.ts
    - apps/api/src/disputes/payment-disputes.service.ts
    - apps/api/src/disputes/refund-reask.ts
    - apps/api/src/admin-orders/money-held.service.ts
    - apps/api/src/accounts-templates/template-installs.service.ts
    - apps/api/src/page-builder/page-go-live.service.ts
    - packages/adapters-db-mongo/src/repositories/location-use.repository.ts
    - packages/contracts/src/worklist.ts
---

# Worklist

**Worklist** (`/worklist`) is one list of everything in the admin that waits on the signed-in person: attendance changes to approve, payslips that block publishing, stock changes to approve, transfers, money held for a buyer, cash to count, page layouts to review, setup steps to finish and more. It sits in the sidebar for everyone who is signed in, and a bell in the header shows how many items wait (**N items wait on you**), asked again every two minutes. This page is for staff who work through the list and for developers adding a new kind of row.

## The screen

The page title reads **Worklist** and the subtitle **N waiting on you**. Two scopes switch the list:

- **Waiting on me**: rows that need an answer from the signed-in person.
- **Asked by me**: what the person asked for that waits on someone else (days changed and leave asked, penalty corrections, stock changes, transfers and expense claims). These rows read **Waiting** and have no tick or cross.

Filters:

- **All** and one tab per area with its count: **Attendance and leave**, **Payroll**, **Stock**, **Orders**, **Purchases and cash**, **Accounts**, **Pages and content**, **Access** and **Setup to finish**.
- **Approve**, **Fix** and **Check**, the three things a row can need.

The table shows **Needs** (a coloured pill), **From** (the area), **What**, **Asked by** (the person's name) and **Since**, newest first; its columns size to what they hold, and on a tablet or a phone each row is a card (see [Column widths](./forms-tables-and-crud.md#column-widths)). Dates in **What** read in words ("Thu, 19 Nov 2026", "18–19 Dec 2026") and a change to a day names both statuses (a day nobody marked reads "Not marked", as in "Not marked → Present"). A leave asked over several days is one row, with its first and last day and how many days; a half day says so. Each row's actions are icons in one row, each named on hover: **Open** (an eye), which lands on the item's own page with the right month, location or record already chosen, and, on a yes-or-no row, a tick (**Approve**) and a cross (**Turn down**). The tick answers at once, for every day a leave request asked for. The cross asks **Why (the asker sees it)** and passes the reason to the asker. The first person to act closes a row for everyone. The Export menu downloads the rows on screen.

When nothing waits, the page reads **Nothing waits on you.**

## What puts a row on the list

Each kind of row appears only for people who hold the permission that lets them act on it. Within a location, a row appears only for the locations the person works at where the kind is location-bound. A request about the reader's own attendance is left out, whoever asked for it: somebody else answers it ([One's own record](../payroll/attendance-and-leave.md#who-may-do-what)). An Administrator sees theirs.

| Row (`kind`)                                                   | Area       | Needs   | Shown to someone with                       | Tick and cross                                                         |
| -------------------------------------------------------------- | ---------- | ------- | ------------------------------------------- | ---------------------------------------------------------------------- |
| `attendance_change`, `leave_asked`                             | Attendance | Approve | `attendance.approve`                        | Yes                                                                    |
| `penalty_correction`                                           | Attendance | Approve | `attendance.approve`                        | Yes                                                                    |
| `payslip_blocking`                                             | Payroll    | Fix     | `payroll.edit`                              | No                                                                     |
| `salary_below_minimum`                                         | Payroll    | Fix     | `payroll.edit`                              | No                                                                     |
| `opening_leave_over_cap`                                       | Payroll    | Check   | `payroll.edit`                              | Tick accepts as it is; the cross opens the employee form to correct it |
| `stock_approval`                                               | Stock      | Approve | `stock.approve`                             | No (opens the approvals page)                                          |
| `transfer_request`                                             | Stock      | Approve | `transfer.manage`                           | Yes                                                                    |
| `stock_below_zero`                                             | Stock      | Check   | `stock.adjust`                              | No (opens the stock item)                                              |
| `money_held`                                                   | Orders     | Check   | `order.index` and `refund.action`           | No (opens the order)                                                   |
| `order_waiting`                                                | Orders     | Approve | `order.edit`                                | No (opens the order)                                                   |
| `invoice_not_sent`                                             | Orders     | Check   | `order.index` and `order.send`              | No (opens the order)                                                   |
| `expense_claim`                                                | Purchases  | Approve | `cash.manage`                               | No (decided on its own page)                                           |
| `pay_by_law`                                                   | Purchases  | Fix     | `purchase.payment`                          | No (opens the bill)                                                    |
| `cash_over_limit`, `cash_deposit`, `cash_move`, `cash_receive` | Purchases  | per row | `cash.count` or `cash.manage`               | Deposits and moves answer in the row                                   |
| `layout_review`                                                | Content    | Approve | The go-live permission of the layout's page | No                                                                     |
| `layout_waiting`                                               | Content    | Check   | The go-live permission of the layout's page | No                                                                     |
| `document_release`                                             | Access     | Check   | The person holding the document open        | No                                                                     |
| `setup`                                                        | Setup      | per row | `setting.edit`                              | No                                                                     |
| `template_missing`                                             | Setup      | Fix     | `accounts_template.edit`                    | No                                                                     |
| `template_update_waiting`, `template_update_available`         | Accounts   | Check   | `accounts_template.edit`                    | No                                                                     |
| `dispute_to_confirm`                                           | Accounts   | Check   | `accounts.post`                             | No                                                                     |
| `write_off_to_approve`                                         | Accounts   | Approve | A super admin                               | Yes                                                                    |
| `refund_waiting`                                               | Accounts   | Check   | `refund.action`                             | No (opens the refund voucher)                                          |
| `bank_below_zero`                                              | Accounts   | Check   | `accounts.post`                             | No (opens the bank account)                                            |
| `reversal_waiting`                                             | Accounts   | Fix     | `accounts.post`                             | No (opens the voucher)                                                 |
| `paper_leaf_missing`                                           | Accounts   | Fix     | `accounts.post`                             | No (opens the book's missing leaves)                                   |
| `hsn_no_rate`                                                  | Accounts   | Fix     | `product.edit`                              | No (opens the product)                                                 |
| `addon_template_gone`                                          | Content    | Fix     | `product.edit`                              | No (opens the product)                                                 |
| `photo_work_stuck`                                             | Content    | Check   | `attachment.edit`                           | No (opens the photo on the Media page)                                 |
| `customer_not_warned`                                          | Access     | Check   | `customer.update`                           | No (opens the customer)                                                |

A setup row names one missing step in its own words, for example last year's turnover not confirmed yet (from 1 April, opening the card on Settings › Company), a location with no bank account, a store with no GST registration, a State with employees but no payroll rules, people whose pay from before the books start is not brought in ([Employees and pay](../payroll/employees-and-pay.md#pay-from-before-the-books-start)), missing payment gateway keys for the environment, MSG91 not set up, messages that can't go on a channel because their template isn't approved or has no MSG91 ID (one row for each channel, naming the messages; it opens Settings › Notification settings), missing PF and ESI numbers on the last payroll, the people a new PF wage ceiling puts in PF or in its pension scheme while their tick is off (one row for each, with the day, the ceiling and the names; it opens Payroll › Employees), the go-live question on document numbers left unanswered (it opens [Settings › Document numbering](./document-numbering.md)), the day the books start not set, or set and waiting for a person to confirm it (it opens Settings › Company), Tax invoices switched off in a shop that has an active GST registration (it opens Settings › Features; until it is on, no order can be invoiced or packed and the counter cannot sell), or saved order settings that cannot be read, by name (what needs them waits: [Order settings](../business-flows/admin-ordering-and-zones.md#a-setting-that-cannot-be-read)).

The PF ceiling's two rows (`pf_must_join`, `pf_pension_must_join`) are asked for while PF is on in Settings › Features and the law applies to the company: it has the headcount of the payroll rules, or somebody in it is in PF. The first names a person outside PF whose PF wages on the ceiling's first day were above the ceiling before it and within the new one. The second names a PF member outside the pension scheme whose PF wages that day were within the new ceiling and who has not reached the scheme's age. Both leave out whoever joined after that day or has left. The ceiling, its day, the headcount and the age are dated rule data.

The `stock_below_zero` rows are the 50 items short for longest, one row for each item and location: the location has fewer pieces than are kept for orders or held there, so someone counts it, moves stock there or sends an order from elsewhere. They are worked out from the stock at each read. Items whose stock is not tracked are never listed.

A `pay_by_law` row is a bill of a micro or small supplier in the last seven days the law gives to pay it, or past them ([Paying small suppliers in time](./purchases-and-stock.md#paying-small-suppliers-in-time)). The 50 first due are listed, at the locations the person works at, with the supplier, the bill, what is left on it and its last day. A row leaves when its bill is paid. A bill from before the books started opens the supplier's page.

The Accounts rows come from the 100 oldest of each kind: disputes PayPal reported that wait to be confirmed or discarded (drafts only, however many disputes are already open), and write-offs waiting for a super admin. A refund row is a refund whose gateway has given no answer for `refundWaitingWorklistAfterDays` days, at the locations the person works at. The Orders rows are money held on an order for its buyer, waiting to be given back or used, an order waiting for a manager to choose where it goes from, and a tax invoice on credit that nobody has sent to its buyer, at the locations the person works at (the 50 due soonest): its payment reminders start with that first send ([Tax invoices](../accounts/tax-invoices.md#send-tax-invoice)). The row goes once the invoice is sent, or within the hour once it is paid. The template rows are a law update a release left for a person, a newer chart or report version to install, and a template the company's kind opens that was never installed.

A `bank_below_zero` row is an active bank account the books show below zero, or an overdraft, cash credit or company card past its limit, with the day it went there and by how much now ([Cash](../accounts/cash.md#what-a-box-can-give)). It goes when the money that came in is recorded.

A `reversal_waiting` row is a voucher whose **Reverse on** day has gone by and whose reversal the books have not taken ([General ledger](../accounts/general-ledger.md#vouchers)): no month up to today's takes it, or a ledger or location on it is switched off, or the cash box does not hold the money. It is shown to someone who may see every location on the voucher, and goes once the reversal is posted, by itself or by hand.

A `paper_leaf_missing` row is a paper invoice book with a leaf that nobody has entered or marked cancelled although a later one is ([The leaves of a book](./document-numbering.md#the-leaves-of-a-book)). There is one row for each book of the shops the person may see, with the book's first and last number, the shop, how many leaves are missing and the first one's number. It waits since the first later leaf was written down, opens the book on its **Missing** tab, and goes once every leaf before the last one is entered or marked cancelled.

An `hsn_no_rate` row is a live product with a variant sold under an HSN code that has no GST rate today, so its tax invoice can't be made: the code was changed on its category, or its rate ended. It names the code and the variant and opens the tab the code is on ([HSN and GST](./products.md#hsn-and-gst)). It goes when the code has a rate or the product is off the shop.

A `photo_work_stuck` row is work on a photo or its files that the image worker could not do, as often as it is tried ([While Redis is away](../backend/queues-and-worker.md#while-redis-is-away)): a main photo's sharing pictures, the pictures under a new web file name, a swatch picture nothing uses, the old address of a file made private, or the files of a deleted picture. It is tried again every day and the row goes by itself once it is done; nobody has to press anything. Up to five photos with the same trouble have a row each, which opens the Media page with that photo found, in Trash when it is there. More of them are one row with their number, and so are files, which have no photo any more. Asking the shop for a page after a switch is never a row, as a page that does not answer fails nothing. The rows are read by `StuckPhotoWork` (`apps/api/src/media/stuck-photo-work.ts`) from `waitingMessages`.

A `customer_not_warned` row is a customer whose sign-in email or phone number was changed, by staff or by themselves, while no message to the old one went ([Messages that follow a change](../backend/notifications.md#messages-that-follow-a-change)). It shows once five tries have failed. The warning is tried again every day, and the row goes by itself: when a message went, when the change is taken back, when the account is closed, or two weeks after the change. It opens the customer. A message held back on purpose (Settings › Communications) is never a row. A phone call by staff isn't known to the system, so the row stays until one of those ends; the note under the list says so while such a row is on it.

An `addon_template_gone` row is a live product with an option made to measure whose add-on template has been deleted. The shop leaves those options off the page, because there are no limits to check a measurement against. The row opens the Inventory tab, where another template is chosen, and goes once the product names one that exists.

A row's id is `<kind>:<the item's own id>`. A row can be answered only when its kind accepts an answer; any other id is refused with `worklist_not_answerable`, and a row someone else already closed with `worklist_item_gone`. Dispute, order, stock, bank, reversal, paper book, HSN, measurement template, photo work, customer and message template rows that cannot be read are left out of the list, so one failing read never hides the others or the bell's count.

## API

All routes are under `/admin/worklist`. The guard resolves the caller's full permissions (roles included), so a route needs no fixed permission code: each row checks its own.

| Method and path                    | Purpose                                              |
| ---------------------------------- | ---------------------------------------------------- |
| `GET /admin/worklist`              | Rows waiting on the caller, newest first.            |
| `GET /admin/worklist/count`        | `{ count }` for the bell.                            |
| `GET /admin/worklist/mine`         | Rows the caller asked for that still wait.           |
| `POST /admin/worklist/:id/approve` | The tick.                                            |
| `POST /admin/worklist/:id/reject`  | The cross, with `{ reason }` (up to 300 characters). |

Responses carry `Cache-Control: no-store`. The row shape (`WorklistRow`) is in `packages/contracts/src/worklist.ts`: `id`, `kind`, `needs` (`approve`, `fix`, `check` or `waiting`), `area`, `params` (the figures the sentence uses), `askedBy` (the asker's id, which **Asked by me** matches on), `askedByName` (the asker's display name, else their email or username, for the **Asked by** column), `since`, `open` (the path and query to open) and `answerable`. Leave rows carry `day` and `last` (the request's first and last day) and `days` (a half day counts as 0.5); `WorklistService.answer` decides every waiting day of the request the row stands for. The sentence for each kind is the `wl_what_<kind>` entry in `apps/admin/public/assets/i18n/en.json`. Rows are computed from the underlying records on each read; the worklist has no collection of its own.

## Add a kind of row

1. Add the kind to `WorklistKind` in `packages/contracts/src/worklist.ts`.
2. Add the rows in `WorklistService.rows` (`apps/api/src/payroll/worklist.ts`), guarded by the permission that lets a person act on it, and in `mine` if the asker should see it as waiting.
3. If the row can be answered in place, handle its kind in `WorklistService.answer`.
4. Add `wl_what_<kind>` to both `en.json` and `bn.json`.
