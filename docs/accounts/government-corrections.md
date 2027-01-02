---
title: Government corrections
description: Corrections filed with, or demanded by, the government for a period already filed or a year already closed; the demand split into tax, interest, late fee and penalty; payments with challans, payments under protest, the appeal's decision and refunds, each posted in the open year naming the year it belongs to; the contingent liabilities note and the prior-period line in the statements.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: government corrections GC register demand order assessment order DRC-03 GSTR-1 amendment revised income-tax return TDS correction statement challan CIN CPIN BSR tax paid under protest appeal pre-deposit contingent liability prior-period items tax for earlier years interest on taxes late fee penalty not allowed refund interest drawings finalised year
source_of_truth:
    - packages/contracts/src/gov-corrections.ts
    - packages/core-domain/src/gov-corrections/gov-correction-rules.ts
    - packages/core-domain/src/ports/gov-correction.repository.ts
    - packages/core-domain/src/templates/starter.ts
    - packages/core-domain/src/templates/starter-packs.ts
    - packages/core-domain/src/reports/statement-view.ts
    - packages/adapters-db-mongo/src/repositories/gov-corrections.repository.ts
    - apps/api/src/gov-corrections
    - apps/api/src/reports/statements.service.ts
    - apps/admin/src/app/features/accounts/gov-corrections
---

# Government corrections

Accounts › **Government corrections** (`/accounts/gov-corrections`) keeps every correction filed with the government,
or demanded by it, for a period already filed or a year already closed: a GST amendment or a DRC-03 payment we make
ourselves, a revised income-tax return, a TDS correction statement, or an assessment or demand order from a department.
A year that is finalised (accounts approved, audited, or the income-tax return filed) never changes: its correction is
posted in the open year, dated when it is paid or decided, and each line names the year it belongs to. Reading needs
`accounts.index`; adding, changing and paying need `accounts.post`; recording a decision needs `accounts.lock`.

## The register

The list shows each correction's number (its own series, `GC/26-27/0001`) with a line under it (an order and its tax,
such as "Assessment order, income tax", or what was wrong), the period it belongs to with the return when there is one
("Oct 2025 · GSTR-1", "FY 2023-24", "Q2 2026-27 · TDS return"), who found it (us, or the GST or income-tax department),
the tax, the interest, the late fee or penalty, and where it stands. The chips are **All**, **Open** (open, correction
filed, and paid), **Under appeal** and **Closed**, each with its count. On a phone each correction is a bordered card.
**Add a correction** opens the form.

A correction holds:

| Field           | What it is                                                                                                        |
| --------------- | ----------------------------------------------------------------------------------------------------------------- |
| Tax             | GST, income tax or TDS                                                                                            |
| Form or order   | GSTR-1 amendment or DRC-03 (GST), revised income-tax return, TDS correction statement, assessment or demand order |
| Found by        | us, or the department                                                                                             |
| Belongs to      | a financial year (`2023-24`), a quarter of one, or a month, and the return the mistake sat in                     |
| Order           | an order's date and reference (a DIN, say); only an order has one                                                 |
| What was wrong  | in words                                                                                                          |
| Demand          | tax, interest, late fee and penalty, each in rupees                                                               |
| Location        | where its entries post, and so the GSTIN they carry (hidden when the business has one location)                   |
| Where it stands | open, correction filed, under appeal (with the day the appeal was filed and a note) or closed                     |

A filed form fixes its tax (`gc_form_tax` otherwise), an order needs its date (`gc_order_needed`) and only an order can
be appealed (`gc_appeal_needs_order`). The year, the quarter or the month is over: a notice about part of a running year
is entered with its month, or with a quarter that is over (`gc_period_running` says so). The order is dated after the
period it is about, the appeal on or after the order,
and neither after today. **Paid** is set by the payments, never by hand:
it reads "Paid · DRC-03" once the demand is met.

Edit changes a correction until its decision is recorded (`gc_decided`). Once anything has posted its location and its
tax stay (`gc_location_posted`, `gc_tax_posted`), no part of the demand may fall below what was paid towards it
(`gc_demand_below_paid`), and while money paid under protest is held the appeal ends only with its decision
(`gc_appeal_protest_held`).

## Its page

One correction shows its number and where it stands; "Belongs to FY 2023-24 (finalised) · found by the income-tax
department" (finalised when the period ends before these books start, closed when the books year its period ends in, by Settings › Company's year start, is closed here); the order,
what was wrong and the appeal; the demand part by part, with what was paid under protest and what is left waiting for
the appeal (before the decision), what the decision kept (after it), or what was paid and what is left (no appeal); the
entries in the open year, each voucher with its day and narration and its lines; while the appeal runs, the sentence
that the disputed rest is a contingent liability in the notes to the accounts and the old year's books never change;
what Record the decision will do; and its history.

**Add a payment**, **Record the decision** and **Edit** open popups, each with "What this changes".

## What each step posts

Every posting is a journal voucher in the open year, saved with the correction and its audit row in one transaction,
at the correction's location, with the source `govCorrection`. The narration names the period it belongs to and the
number ("Paid under protest against the FY 2023-24 assessment order (GC/26-27/0001)"); each line does too ("Tax for FY
2023-24 · GC/26-27/0001").

| Step                           | Debit                                                                           | Credit                                                              |
| ------------------------------ | ------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Pays the demand                | each part's own ledger (below)                                                  | the bank                                                            |
| Paid under protest (to appeal) | Tax paid under protest (an asset)                                               | the bank                                                            |
| The decision                   | what it keeps, each part to its own ledger; Tax refunds due for what comes back | Tax paid under protest; Tax demands payable for what is left to pay |
| Pays what the decision left    | Tax demands payable                                                             | the bank                                                            |
| Refund received                | the bank                                                                        | Tax refunds due; Interest on tax refunds for its interest           |

Each part's ledger, by role:

| Part     | GST                     | Income tax            | TDS                     |
| -------- | ----------------------- | --------------------- | ----------------------- |
| Tax      | GST for earlier periods | Tax for earlier years | TDS for earlier periods |
| Interest | Interest on taxes       | Interest on taxes     | Interest on taxes       |
| Late fee | Late fees on returns    | Late fees on returns  | Late fees on returns    |
| Penalty  | Penalties and fines     | Penalties and fines   | Penalties and fines     |

Penalties and fines stay on their own ledger because a penalty is not allowed as an expense for income tax. The kind of
business decides one thing (`kindEffects().incomeTaxIsOwners`): a proprietor's income tax is the owner's own, so its
tax, interest, late fee and penalty, and the interest on its refund, go to Drawings. A firm, an LLP or a company books
its own.

A payment is refused when the correction is closed (`gc_closed`), dated after today (`gc_paid_in_future`), empty
(`gc_payment_empty`), dated before the order or the decision it follows (`date_before_event`), or larger than what is left of
a part (`gc_over_demand`), of what the decision left (`gc_over_payable`) or of the refund due (`gc_over_refund`). A
payment under protest needs the appeal filed and still undecided (`gc_protest_needs_appeal`), a refund a decision that
sends money back (`gc_no_refund_due`). The bank is the one chosen, or the books' only one
(`payment_choose_bank_ledger`, `payment_needs_a_bank_ledger`).

### Record the decision

**Demand upheld** keeps the whole amount disputed (the demand less what was paid towards it outside the protest),
**Appeal won** keeps nothing, **Partly** keeps the amounts typed for each part (`gc_upheld_over_demand` when more than
was disputed). The amount paid under protest is used first; the rest is left to pay (Tax demands payable) or comes back
(Tax refunds due), and Add a payment then pays it or records the refund received. Nothing kept and nothing paid posts
nothing. A decision needs the correction under appeal (`gc_not_under_appeal`) and is dated between the appeal's filing
and today (`gc_decided_before_appeal`, `gc_decided_in_future`). The correction then reads **Open** while money is
still to pay or to come back, and **Closed** once it is settled.

## The ledgers

The shared chart's version 13 (`CH-COMMON`, see [Accounts templates](./accounts-templates.md)) adds the group
**Prior-period items** under Indirect expenses, with Tax for earlier years, GST for earlier periods and TDS for earlier
periods in it; Interest on taxes, Late fees on returns and Penalties and fines under Indirect expenses; Tax paid under
protest and Tax refunds due under Loans and advances; Tax demands payable under Duties and taxes; and Interest on tax
refunds under Indirect incomes. Each is also a first-use role (`GOV_CORRECTION_LEDGERS`): books on an earlier chart
version get the ledger the first time a correction posts there, and a prior-period ledger then sits under Indirect
expenses until the group exists (the statements read it by its role either way). A person may post to these ledgers by hand for
anything the register doesn't cover.

## In the statements

- **Prior-period items** ([Financial statements](./financial-statements.md)): the profit and loss layouts (from
  version 2 of `RP-NCE-PL` and `RP-LLP-PL` and version 3 of `RP-SCH3-PL`) show the prior-period ledgers on their own
  line, and its note names the period and correction behind each amount ("Oct 2025 · GSTR-1 · GC/26-27/0002"), with
  anything posted by hand as Other entries. A company's statement shows
  income tax for earlier years under tax expense, and interest on taxes, late fees and penalties among other expenses.
- **Contingent liabilities**: the balance sheet layouts (from version 6) carry a note listing each demand under appeal
  on the statement's day, less what was paid towards it and under protest, from the day the appeal was filed until the day of
  its decision. It is not an expense and adds nothing to the balance sheet.

## History

The history beneath each correction reads its audit log (`entityType: 'govCorrection'`): `govCorrection.record`,
`govCorrection.appeal`, `govCorrection.correction_filed`, `govCorrection.closed`, `govCorrection.edit` (each field
changed, before and after), `govCorrection.payment` (kind, day, challan, total, voucher) and `govCorrection.decision`
(outcome, day, what was kept, the protest money used, what is left to pay or to come back). Each row shows what
happened, the day it happened (the challan's, the appeal's, the decision's), who did it, and a sentence.

## API

| Method | Path                                           | Permission       | Does                                               |
| ------ | ---------------------------------------------- | ---------------- | -------------------------------------------------- |
| `GET`  | `/admin/accounts/gov-corrections`              | `accounts.index` | The register, with every chip counted              |
| `POST` | `/admin/accounts/gov-corrections`              | `accounts.post`  | Add a correction                                   |
| `GET`  | `/admin/accounts/gov-corrections/:id`          | `accounts.index` | One correction with its entries and history        |
| `PUT`  | `/admin/accounts/gov-corrections/:id`          | `accounts.post`  | Change a correction, its status or its appeal      |
| `POST` | `/admin/accounts/gov-corrections/:id/payments` | `accounts.post`  | Add a payment, a payment under protest or a refund |
| `POST` | `/admin/accounts/gov-corrections/:id/decision` | `accounts.lock`  | Record the decision on an appeal                   |

Every change takes the version read and is refused with `gov_correction_changed` when someone saved first. A new correction and a payment are added once, however often the same form is sent ([Saves that add something once](../backend/adds-once.md)).

The register follows the person's locations through [the place guard](../backend/security-and-identity.md): the list
shows the corrections at the locations they may see, a correction opens at such a location, and adding one (at the
location it names), changing it, a payment and the decision need them to work at its location
(`403 location_out_of_scope`).

## Collection

`govCorrections`: one document per correction, its payments (each with its challan, voucher and lines as posted) and
decision inside; `number` is unique.
