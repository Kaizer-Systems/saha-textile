---
title: Admin › Worklist
wide: true
description: How the Worklist gathers everything that waits on the signed-in person from across the admin, which permission puts each kind of row there, and how a tick or a cross answers it.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-07'
source_of_truth:
    - apps/admin/src/app/features/worklist
    - apps/admin/src/app/core/worklist/worklist.gateway.ts
    - apps/api/src/payroll/worklist.ts
    - apps/api/src/payroll/setup-checks.ts
    - apps/api/src/cash/cash-moves.service.ts
    - apps/api/src/disputes/payment-disputes.service.ts
    - apps/api/src/page-builder/page-go-live.service.ts
    - packages/contracts/src/worklist.ts
---

# Admin › Worklist

**Worklist** (`/worklist`) is one list of everything in the admin that waits on the signed-in person: attendance changes to approve, payslips that block publishing, stock changes to approve, transfers, cash to count, page layouts to review, setup steps still to finish and more. It sits in the sidebar for everyone who is signed in, and a bell in the header shows how many items wait (**N items wait on you**), asked again every two minutes. This page is for staff who work through the list and for developers adding a new kind of row.

## The screen

The page title reads **Worklist** and the subtitle **N waiting on you**. Two scopes switch the list:

- **Waiting on me**: rows that need an answer from you.
- **Asked by me**: what you asked for that still waits on someone else (days changed and leave asked, penalty corrections, stock changes, transfers and expense claims). These rows read **Waiting** and have no tick or cross.

Filters:

- **All** and one tab per area with its count: **Attendance and leave**, **Payroll**, **Stock**, **Purchases and cash**, **Pages and content**, **Access** and **Setup to finish**.
- **Approve**, **Fix** and **Check**, the three things a row can need.

The table shows **Needs** (a coloured pill), **From** (the area), **What**, **Asked by** (the person's name) and **Since**, newest first; its columns size to what they hold and the table scrolls sideways on a narrow screen. Dates in **What** read in words ("Thu, 19 Nov 2026", "18–19 Dec 2026") and a change to a day names both statuses (a day nobody marked reads "Not marked", as in "Not marked → Present"). A leave asked over several days is one row, with its first and last day and how many days; a half day says so. Each row's actions are icons in one row, each named on hover: **Open** (an eye), which lands on the item's own page with the right month, location or record already chosen, and, on a yes-or-no row, a tick (**Approve**) and a cross (**Turn down**). The tick answers at once, for every day a leave request asked for. The cross asks **Why (the asker sees it)** and passes the reason to the asker. The first person to act closes a row for everyone. The Export menu downloads the rows on screen.

When nothing waits, the page reads **Nothing waits on you.**

## What puts a row on the list

Each kind of row appears only for people who hold the permission that lets them act on it. Within a location, a row appears only for the locations the person works at where the kind is location-bound.

| Row (`kind`)                                                   | Area       | Needs   | Shown to someone with                       | Tick and cross                                                         |
| -------------------------------------------------------------- | ---------- | ------- | ------------------------------------------- | ---------------------------------------------------------------------- |
| `attendance_change`, `leave_asked`                             | Attendance | Approve | `attendance.approve`                        | Yes                                                                    |
| `penalty_correction`                                           | Attendance | Approve | `attendance.approve`                        | Yes                                                                    |
| `payslip_blocking`                                             | Payroll    | Fix     | `accounts.edit`                             | No                                                                     |
| `salary_below_minimum`                                         | Payroll    | Fix     | `accounts.edit`                             | No                                                                     |
| `opening_leave_over_cap`                                       | Payroll    | Check   | `accounts.edit`                             | Tick accepts as it is; the cross opens the employee form to correct it |
| `stock_approval`                                               | Stock      | Approve | `stock.approve`                             | No (opens the approvals page)                                          |
| `transfer_request`                                             | Stock      | Approve | `transfer.approve`                          | Yes                                                                    |
| `expense_claim`                                                | Purchases  | Approve | `cash.manage`                               | No (decided on its own page)                                           |
| `cash_over_limit`, `cash_deposit`, `cash_move`, `cash_receive` | Purchases  | per row | `cash.count` or `cash.manage`               | Deposits and moves answer in the row                                   |
| `layout_review`                                                | Content    | Approve | The go-live permission of the layout's page | No                                                                     |
| `layout_waiting`                                               | Content    | Check   | The go-live permission of the layout's page | No                                                                     |
| `document_release`                                             | Access     | Check   | The person holding the document open        | No                                                                     |
| `setup`                                                        | Setup      | per row | `setting.edit`                              | No                                                                     |
| `dispute_to_confirm`                                           | Accounts   | Check   | `accounts.post`                             | No                                                                     |
| `write_off_to_approve`                                         | Accounts   | Approve | A super admin                               | Yes                                                                    |

A setup row names one missing step in its own words, for example a location with no bank account, a store with no GST registration, a State with employees but no payroll rules, missing payment gateway keys for the environment, MSG91 not set up, missing PF and ESI numbers on the last payroll, or the go-live question on document numbers not yet answered (it opens [Settings › Document numbering](./document-numbering.md)).

The Accounts rows come from the 100 oldest of each kind: disputes PayPal reported that wait to be confirmed (drafts only, however many disputes are already open), and write-offs waiting for a super admin.

A row's id is `<kind>:<the item's own id>`. A row can be answered only when its kind accepts an answer; any other id is refused with `worklist_not_answerable`, and a row someone else already closed with `worklist_item_gone`. Dispute rows that cannot be read are left out of the list, so one failing read never hides the others or the bell's count.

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

## Limitations

- Rows with area `accounts` (PayPal disputes and write-offs) have no tab of their own; they appear under **All** only.
