---
title: When a detail changes
description: What happens when a name, a GSTIN, a PAN, an address or a State that papers carry changes - the window that asks what kind of change it is, the day it holds from, what issued papers, open orders and drafts take, who may save it, and where each detail of the business is typed.
status: implemented
audience: [beginner, backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: change name GSTIN PAN address State company registration location business supplier employee old papers reprint changed on a day typed wrong slip former name formerly principal place of business issued papers put right edit log reason Administrator undo next name shop details one place detail_change_needed
source_of_truth:
    - packages/contracts/src/dated-details.ts
    - packages/contracts/src/detail-changes.ts
    - packages/core-domain/src/details
    - packages/adapters-db-mongo/src/repositories/detail-papers.repository.ts
    - packages/adapters-db-mongo/src/repositories/purchasing.repository.ts
    - apps/api/src/details
    - apps/api/src/documents/document-issuers.ts
    - apps/api/src/documents/payslip-facts.ts
    - apps/admin/src/app/shared/components/detail-change
---

# When a detail changes

A paper names two sides: the shop and whoever the paper is for. When one of those names, numbers or addresses changes, a paper already issued stays as it was issued, and a paper issued from then on carries the new one. The record keeps every earlier detail with the day it held from, so a paper printed again years later still says what it said.

## Whose details, and which

| Whose          | Details kept with their days                                     | Typed on                         | Right to save   |
| -------------- | ---------------------------------------------------------------- | -------------------------------- | --------------- |
| The company    | Legal name, trade name, PAN                                      | **Settings › Company**           | `company.edit`  |
| A registration | Legal name, trade name                                           | **Settings › GST registrations** | `company.edit`  |
| A location     | Name, address, city, PIN code, State, GST registration           | **Settings › Locations**         | `location.edit` |
| A business     | Legal name, GSTIN, PAN, State, registered address                | **Businesses**                   | `business.edit` |
| A supplier     | The same; a business that is also a supplier is one record       | **Purchases › Suppliers**        | `supplier.edit` |
| An employee    | None: each payslip keeps its own. The window asks about the name | **Payroll › Employees**          | `payroll.edit`  |

Phone, email, jurisdiction and signature of a location follow the location's saved versions instead. A registration's GSTIN has no days of its own: once papers carry it, it can't be changed, and the new number is added as another registration (`gst_registration_gstin_on_papers`).

## The window

The form is saved first without asking. The API answers `detail_change_needed` when a paper of ours already carries the detail, or when a business or a supplier has open work; only then the window opens, with the old and the new text, and asks **What kind of change is it?**

| Answer                  | Means                        | The row it writes                                                                                                                      |
| ----------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **It changed on a day** | The old detail was right     | Holds from the day picked. Papers of the days before keep the old one                                                                  |
| **It was typed wrong**  | The old text was never right | Holds from the same day as the row it puts right. Everything not issued yet takes the right text, and issued papers keep what they say |

Under the question stands what happens: how many papers are issued and how many are not issued yet, and the papers themselves behind **See the papers**. Papers that can still be put right come first:

- an e-invoice that can still be cancelled, with the moment until which it can (the hours come from the e-invoice rules);
- a paper of ours that nobody has received: no copy was printed, no e-invoice or e-way bill is registered for it, and it didn't go out with goods. Ticked, its first print takes the right text. Its key stands in `papers` on the new row; the paper's record isn't touched. If it is printed for the first time while the slip is being saved, either the print comes first and the save is refused, or the print takes the right text.

For a business, the orders without an invoice are listed, ticked or not, with a note where the new State makes the tax IGST; what the customer pays stays the same. For a supplier, the purchase orders and returns not sent yet are listed, and an order already sent can be sent again with the new details. Work left out keeps the details from before the change. Messages about an order go to the new phone and email in any case.

**Needs you elsewhere** reminds of the places outside the software: the GST portal, the legal pages, and for an employee the provident fund, ESI, PAN and bank records.

### The day

The day is a date box with limits of its own ([Date rules](./date-rules.md)):

| Field                  | Days that work                                                                                            |
| ---------------------- | --------------------------------------------------------------------------------------------------------- |
| `company.detailsFrom`  | Up to the planning horizon: a day to come is allowed, and the new detail takes over by itself on that day |
| `location.detailsFrom` | The same. For the principal place of business, the day on the amended GST certificate                     |
| `business.detailsFrom` | Up to today; also a supplier's                                                                            |
| `employee.detailsFrom` | Up to today                                                                                               |

A day before the one the present detail holds from is refused (`detail_day_before_last`).

### Who may save it

Whoever may edit the record answers the window. An Administrator and a written reason are needed when the answer reaches issued papers: a day before today with papers from that day on, or a typing mistake that issued papers carry (`detail_admin_needed`, `detail_reason_needed`). Everybody else reads "Only an Administrator can save this change." where **Save** stands.

### What one save writes

One step writes the record with its new row, the ticked orders and drafts, and the line of the edit log: each detail from what to what, the kind of change, the day, the reason, and the numbers of the orders that took it, that kept the old one and that are to be sent again. The papers are counted again inside that step, so a paper handed out while the window was open is refused (`detail_paper_handed_out`) instead of changed. A form made from an older copy is refused before the question is asked and before anything is written, and no row comes of it. The step looks for the papers first and compares the copy after it: a step sees the database as it stood at its first read, so a first paper issued while the form is being saved is still found. A paper issued after that look meets the save on the counter its number comes from ([Counters and the register](../database/transactions-and-generation.md#counters-and-the-register)), and the later of the two runs again: the question is asked after all, or the paper carries the new detail. An employee's payslip needs no such meeting, because paying a month and saving a name both write the month's run.

A change for a day to come can be taken back until that day, with **Undo** on **Settings › Company** (`POST /admin/company/names/:rowId/undo`). Once its day has come papers may carry it, so it can't be undone (`detail_has_begun`); the right name is then saved as another change.

## Which detail a paper reads

Each row says from which day it holds and when it was written down. A paper reads the rows that were written down by the moment it was issued, for the day it carries:

- a change recorded after a paper was issued never reaches it, whatever day the change is for;
- a leaf of a bill book typed in later takes the detail of the leaf's own day;
- a draft and a working paper take today's;
- a typing mistake reaches an issued paper only where the paper's key is named on the row.

A paper's own copy of the shop's details, kept at its first print, stands above all of this ([Kept as issued](./document-formats.md#each-documents-own-location)). Core decides it in `detailOn`; the repositories show today's row on every other read, so a change for a day to come takes over without a job.

A value copied from such a detail can't change by itself. The timed job `details-on-their-day` ([Many copies of the API](../backend/many-copies.md#timed-jobs-in-the-api)) brings it along from midnight in India, or at its first round after a server was down. There is one such copy today: the ledger of a cash box is named after the box and its location. It takes the new name only while it still has the name its box gave it; one somebody typed on the chart of accounts stays. A name taken back before its day changes no copy. In the register of copied values such a copy names the job under `onItsDay`, and a test stops a new one that doesn't ([Engineering standards](../governance/engineering-standards.md)).

A paper keeps its words, its figures and its signature. Its layout, its logo and its fonts are those of the day it is printed again.

**Former name.** A private limited or one person company that changed its name prints "formerly …" under the new one for two years, on the papers the rule set `RS-DOC-FIELDS` names (`former_name`, [Tax rule sets](../accounts/tax-rule-sets.md#rs-doc-fields-and-rs-gstr1-docs)). A corrected typing mistake is not a change of name.

**Payslips.** A payroll run keeps the salary, the designation, the department, the workplace's name on the month's last day and the leaving date (when it is not after the month) when it is approved, and the last four digits of the account when it is paid. A payslip printed again says these, whatever the employee's or the location's record says today. A corrected PAN, UAN, ESI number, birth or joining date does show. A run from before they were kept takes the salary of its month, and the rest from the two records.

## Each detail is typed in one place

| Detail                        | Typed on                                      | Shown on                    |
| ----------------------------- | --------------------------------------------- | --------------------------- |
| Legal name, trade name, PAN   | **Settings › Company**                        | **Settings › Shop details** |
| GSTIN, and the State it gives | **Settings › GST registrations**              | the same                    |
| Address                       | **Settings › Locations**, the principal place | the same                    |
| Phone, email                  | **Settings › Shop details**                   |                             |

Shop details shows the first three as text with a link to the page that changes each. The home registration and the location that is the principal place of business are kept by their ids. Where none is kept, the registration is the one with the GSTIN that Shop details holds, else the oldest in use; the place is a location in use under it, by the PIN code that Shop details holds, else the oldest (`shopDetailsNow`).

**Settings › Company** lists the earlier names and the next one under the legal name, each with its day, who wrote it down and when (`GET /admin/company/names`).

The pages of the shop under Stores are written for customers and aren't linked to the company's locations.

## Routes

| Route                                        | Gives                                                                                                                                |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /admin/detail-changes/:kind/:id`        | What the window shows. `?on=` counts the papers from a day on; `?stateCode=` and `?registered=` mark the orders that would take IGST |
| `GET /admin/detail-changes/:kind/:id/papers` | The papers that carry the detail, a page at a time                                                                                   |

Each asks for the right that saves the record (`detail_not_yours` otherwise). The saves themselves are the records' own routes, which take the answer as `change`.

## Limitations

- A buyer's GSTIN corrected after the invoice was issued isn't listed for the next GSTR-1, and no copy marked as amended is printed.
- The former name isn't printed on GST documents or Form 16.
- Financial statements print the company's details of the day they are opened, for a past year as well.
- A purchase entry that is still a draft isn't listed as open work.
- A purchase order has its number from the day it was a draft, and a leaf of a bill book brings its own. Where one of them is the very first paper with a detail of the company, a registration or a location, and is sent or typed in while that detail is being saved, the question isn't asked. Nor is it for a first paper dated in a year before the last one, in a series that had no number in that year yet.
- The payment vouchers of an advance, of an expense bill and of a bill from before the books take the supplier's address, and the advance the name, before their step begins. One made while that supplier is being saved can carry the old one.
