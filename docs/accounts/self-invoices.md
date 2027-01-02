---
title: Self-invoices and payment vouchers
description: Reverse-charge supplies, from suppliers without a GSTIN and of the services the buyer pays the GST on whoever supplies them (Rule 47A self-invoice within 30 days), payment vouchers for every payment to a supplier (Rule 52), the RS-RCM rule set they read, their postings and lists.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: self-invoice reverse charge RCM rule 47A rule 52 payment voucher PV SI unregistered supplier registered supplier GSTIN goods transporter shop rent house rent GTA advocate RS-RCM same month reason SAC input GST reverse charge payable supplier payment
source_of_truth:
    - packages/contracts/src/self-invoices.ts
    - packages/core-domain/src/invoicing/self-invoice-rules.ts
    - packages/core-domain/src/templates/starter.ts
    - packages/core-domain/src/templates/reverse-charge-rules.ts
    - packages/adapters-db-mongo/src/repositories/self-invoices.repository.ts
    - apps/api/src/self-invoices
    - apps/api/src/documents/self-invoice-print.ts
    - apps/admin/src/app/features/accounts/self-invoice-form.ts
    - apps/admin/src/app/features/accounts/self-invoice-page.ts
    - apps/admin/src/app/features/accounts/self-invoices-list.ts
    - apps/admin/src/app/features/accounts/payment-vouchers-list.ts
    - apps/admin/src/app/features/purchasing/shared/payment-popup.ts
---

# Self-invoices and payment vouchers

Some purchases put the GST on the buyer: shop rent from a landlord without GST registration, and a few services whoever supplies them, such as goods transport or an advocate's fees. For these the business makes a self-invoice within the days CGST Rule 47A allows after receiving the supply, and a payment voucher when it pays (Rule 52). The days are RS-GST's `self_invoice_days` in force on the day received (30, from 1 November 2024; before that no limit), never a figure in code: the API gives each self-invoice its last day (`dueBy`, also on the form for the day received), and the screens show the clock from it. Finished goods bought from an unregistered seller are not reverse charge.

## The reverse-charge list

The "What" choices are the [accounts template](./accounts-templates.md) `RS-RCM`, a tax rule set. Each entry has its name, SAC, rate, the role of the expense ledger it posts to, the kinds of company it applies to, and the dates it applies from and to. The form offers the entries in force on the day the supply was received for the company's kind, from the version of `RS-RCM` the company has installed (the newest, on first use).

| Entry                                    | SAC        | Rate       | Supplier        | Expense role                             | Applies to                          | From        |
| ---------------------------------------- | ---------- | ---------- | --------------- | ---------------------------------------- | ----------------------------------- | ----------- |
| Rent of the shop (commercial property)   | 997212     | 18%        | without a GSTIN | `rent`                                   | every kind                          | 10 Oct 2024 |
| Rent of a house or flat for the business | 997211     | 18%        | any             | `rent`                                   | every kind                          | 18 Jul 2022 |
| Goods transport agency                   | 996511     | 5%         | any             | `freight_inward`, also `courier_charges` | every kind                          | 1 Jul 2017  |
| Advocate's fees                          | 998212     | 18%        | any             | `legal_fees`                             | every kind                          | 1 Jul 2017  |
| Security services by a non-company       | 998525     | 18%        | any             | `security_services`                      | every kind                          | 1 Jan 2019  |
| Sponsorship                              | 998397     | 18%        | any             | `advertising`                            | partnership firm, LLP, companies    | 1 Jul 2017  |
| Sponsorship by a non-company             | 998397     | 18%        | any             | `advertising`                            | partnership firm, LLP, companies    | 16 Jan 2025 |
| A director's services to the company     | 999799     | 18%        | any             | `directors_remuneration`                 | private limited, one person company | 1 Jul 2017  |
| Import of services                       | the bill's | the bill's | outside India   | none                                     | every kind                          | 1 Jul 2017  |

An entry can name more ledgers its service is booked to (`alsoRoles`): a transporter's bill is asked about on Courier charges as on Freight inward, on an expense bill and in petty cash. A line with a service code is matched by that code alone, and a line on which the supplier charged GST is never asked about, so a courier company's bill with its GST asks nothing. A self-invoice posts to the entry's first role. In the editor (Settings › Accounts templates › the rule set) the roles are typed with commas, the first one first.

Sponsorship has two entries. The first ends on 15 January 2025. Since 16 January 2025 a supplier that is a body corporate charges the GST on its own bill (Notification 07/2025-Central Tax (Rate)), so the second entry is only for sponsorship by anyone else, as its name says. The supplier's record doesn't say whether it is a body corporate: the person entering the bill answers when a line on Advertising and sponsorship shows no GST.

Besides these, an entry's `reverseCharge` says:

- **Whose supplies it is for** (`supplier`): only a supplier without a GSTIN (`unregistered`), or any supplier (`any`). An entry that does not say is read as only for one without a GSTIN.
- **Which buyers it leaves out** (`exceptBuyers`): a buyer on composition, for security services, and for shop rent under the entry in force from the day the rule changed.
- **Which paper a supply from a supplier with a GSTIN takes** (`registeredPaper`): a self-invoice of ours (`self_invoice`), or the supplier's own bill alone (`supplier_bill`). Every starter entry says `self_invoice`. The tax is ours to pay either way.

Which services are on the list, from whom, at what rate and on which paper is this data alone: a change is a new version of `RS-RCM`. These starter entries are marked for CA review. A self-invoice keeps a copy of the entry it used (`rule`, with the template code and version), so a later version never changes it.

The expense ledgers come with version 2 of the chart templates (`CH-COMMON` adds Legal and professional fees, Security services, Advertising and sponsorship and Freight inward; `CH-PVT` and `CH-OPC` add Directors' remuneration). New books are installed from the newest version. Books installed from version 1 see version 2 as an update; until it is installed, issuing against an entry whose expense ledger is missing is refused with `voucher_problem:role_not_mapped:<role>`.

## Self-invoice

| Step           | What happens                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Record (draft) | Supplier, What, For (month), Received on, Taxable value. A supplier with a GSTIN is offered too, for the services on the list for any supplier; the self-invoice keeps that GSTIN (`supplierGstin`). The tax is worked out: CGST and SGST at half the rate each within our State, IGST from another State (the GSTIN's State, else the supplier's).                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Issue          | The SI number (`SI/26-27/000002`), the posting, and the Rule 47A check, in one step. A new one is made and issued in that same step, so one that is refused leaves no draft and takes no number, and the form keeps what was typed; a draft opened again is saved first, then issued. It takes the supplier's name, address and GSTIN as they are at that moment, also when the draft was saved before they changed. One issued after its last day is still made, and marked late; with no limit in force it is never late. When one is already issued to the same supplier for the same What and month, it asks why this is a supply of its own (`self_invoice_same_month`, sent again with `sameMonthReason`), also when two people issue at the same moment; the reason is in the History. |
| Pay            | Amount (up to what is owed), Paid on (not before the supply was received, not after today; it may be before the self-invoice was made), Mode, Reference. A payment voucher is issued with it. A Paid on in a month shut for its part of the books is offered the first open day ("Book it on"); the voucher keeps its own day. Cash above the day's limit for one person asks for an exception or "paid anyway" first, and the voucher's page shows the answer ([Cash paid to one person](./cash.md#cash-paid-to-one-person)).                                                                                                                                                                                                                                                                |
| Cancel         | A super admin, while nothing is paid and the month's return isn't filed. The posting is reversed; the number is kept.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

The self-invoice is made at its **Received at** location, which the form asks for and the server never picks; the place of supply is the State of the GSTIN that location falls under. A location under no GSTIN can't make one (`self_invoice_needs_a_gstin`): reverse charge falls on a registered buyer.

### Postings

| Document     | Debit                                                     | Credit                                                         |
| ------------ | --------------------------------------------------------- | -------------------------------------------------------------- |
| Self-invoice | the entry's expense role (taxable); `input_gst_rcm` (tax) | `creditors_control` (taxable); `rcm_payable` (tax)             |
| Its payment  | `creditors_control`                                       | `cash` for cash, else the bank ledger chosen (or the only one) |
| Cancel       | the self-invoice's posting, reversed                      |                                                                |

The input tax stays in Input GST (reverse charge) until the reverse-charge tax is paid in cash with the month's return (GSTR-3B 3.1(d) and 4A(3)).

### The return its tax counts in

Each self-invoice keeps the day its tax counts on (`taxOn`), and the returns, GSTR-9 and CMP-08 read it by that day. Which day it is comes from the GST return rules (`RS-GST-RETURNS`, `rcm_tax_period`, on the self-invoice's own day):

| Entry          | The tax counts on                                                    |
| -------------- | -------------------------------------------------------------------- |
| `self_invoice` | the self-invoice's own day (the entry installed)                     |
| `earliest`     | the earlier of that day and the day of the first payment that stands |

A [set-off with the business](../admin/businesses-and-zones.md#set-off) that pays part of it counts as a payment on the set-off's day, while it stands.

The day is written with the issue and worked out again with each payment, each cancelled payment voucher, each set-off and its undo, in the same transaction. A return already filed is never moved: tax whose own month is filed counts in the first month after it whose return is not, and tax already in a filed return stays there. A self-invoice a set-off settles can't be cancelled until the set-off is undone (`self_invoice_set_off`), nor any once the return of its own month, or of the month its tax counts in, is filed. Its page names that month when it differs from its own.

### Made by a bill from abroad

A bill from a supplier outside India makes its own self-invoice when posted (Expense bills, "A bill from a supplier
outside India"): an import of services, `importOfServices` and `expenseBillId` set, its posting the bill's voucher. GSTR-3B
claims it in 4(A)(2) rather than 4(A)(3). Paying or cancelling it here is refused (`self_invoice_from_bill`); its bill
is paid and cancelled instead, and the supplier's statement leaves it out.

Its rule is the list's `import_of_services` entry in force on the bill's day, with the version of `RS-RCM` it came from.
That entry holds no code, rate or ledger, so no form offers it: the codes and rates are the bill's own. `rateLines` states
the services one line for each code and rate, each with its taxable value and tax, adding up to the bill's; the paper and
the page show them when there is more than one. `rule.ratePercent` is the bill's rate when it has only one, else 0. When
the version installed has no such entry on that day the bill isn't posted (`expense_bill_import_rule_missing`): install the
newest Reverse-charge list in Settings › Accounts templates first.

### Made by a bill under reverse charge

An expense bill with a line on the reverse-charge list makes its self-invoice when posted, on the bill's own voucher (`expenseBillId`): a bill from a supplier without a GSTIN, or one from a supplier with a GSTIN that shows no GST for such a service ([Expense bills](./expense-bills.md#a-bill-on-which-we-pay-the-gst)). It is paid and cancelled through the bill, and its tax follows the bill's payments: the days of the bill's payment vouchers, and of the advances set against it, oldest first, are the days of payment the rule above reads. The day is written with each payment, set-off and cancelled voucher, in the same transaction (`followBillPayments`). The bill can't be cancelled once the return its tax counts in is filed (`expense_bill_self_invoice_filed`).

Where the entry's paper is the supplier's own bill (`supplier_bill`), posting still makes the record, so the returns, the tax payable and the input tax are the same. It takes no SI number, names the supplier's bill (`supplierBillNumber`), is never late and is not printed (`self_invoice_on_supplier_bill`). The lists show the bill's number in its place.

## Payment vouchers

Every payment to a supplier gets a paper, made with the payment and never edited. Which paper follows what the payment is (`MONEY_PAPERS` in `packages/core-domain/src/orders/numbering.ts`):

- A payment under reverse charge (of a self-invoice, or of an expense bill on which the business pays the GST itself) gets a **payment voucher** (`PV/26-27/000007`), the GST paper of s.31(3)(g) and Rule 52. It is numbered in the series of the GST registration the self-invoice is made under.
- Every other payment to a supplier (a stock bill, an ordinary expense bill, an advance) gets a **supplier payment** (`SP/26-27/000007`), which is not a GST paper and is counted for the company.

Each record keeps the paper it was issued on (`paper`) and the registration that counted its number (`gstRegistrationId`). A supplier payment that was issued a `PV/…` number keeps it. Accounts › Payment vouchers lists both.

A self-invoice is numbered in the Self-invoice series of the GST registration it is made under: the one its **Received at** location falls under by the one location rule (its own, else the home registration). Received at is the location that received the service; for rent, the location of the building. A new self-invoice must name it (`location_needed` otherwise), the person must work there, and its State decides CGST and SGST or IGST. A self-invoice made by posting a bill from abroad follows the bill's location the same way.

The papers:

- **Against a self-invoice**: issued by Pay, with the reverse-charge tax shown on it, and posted as above.
- **Against an expense bill under reverse charge**: issued by the bill's Pay, with the reverse-charge tax of the whole bill on it (`reverseChargeTaxINR`, copied from the bill and kept as issued).
- **Against a purchase entry**: Record payment saves through `POST /admin/purchases/entries/:id/pay-with-voucher`, which records the payment as the purchases step does and issues its supplier payment in the same transaction, at the entry's own location, so both are saved or neither. The payment's own posting is the purchases step's (`supplierPayment:<id>`, see [General ledger](./general-ledger.md)), which follows the late-document rule with the person's right to post into a month closed for staff and the `bookOn` day they accepted; the paper posts nothing more. The entry's Payments table shows each payment's voucher.

### The paper's print

Each paper prints its own title (Payment voucher, or Supplier payment) and one date, the day it is issued; when the money moved on another day, that day prints beside it as "paid on" (`PAPER_KINDS`, `moneyMovedDay`).

The voucher of an advance, of an expense bill, of a purchase entry and of a bill from before the books is made out to the supplier's legal name and address of the moment it is made, read in the same step. The bill it pays keeps the name it was entered with, and the voucher names that bill by its number. A voucher against a self-invoice takes the name and address from the self-invoice. A supplier's statement, a bill's payments and the cash limit for one person find a voucher by the ids of the supplier and the bill, never by a name.

How it was paid names the bank or cash ledger the money left: "Bank transfer, from HDFC current account". The voucher keeps that name as it was when it was made (`paidFromName`, written in the same step), so a ledger renamed later changes no reprint. A voucher from before the name was kept prints the ledger's name of today.

### TDS on the voucher's print

A ticked **Deduct TDS** holds the payment until its TDS is known ([Deducting TDS on a payment](./tds.md#deducting-tds-on-a-payment)).

When TDS was deducted with the payment (any voucher: a self-invoice's, a purchase entry's or an expense bill's), its print adds two rows above the amount paid: **Bill amount** (what the payment settles: the amount paid plus the TDS) and **TDS deducted**, with the section, its name, the rate and the base it was worked on, for example `₹800.00 · s.393 Contractor, others (2%) on ₹40,000.00`. The rows come from the deduction kept with the payment (`tdsDeductions`, under the voucher, or under the supplier payment for a purchase entry). A payment without TDS prints without them, since empty fields are left out. Settings › Document formats offers the two rows as fields of the payment block.

### Cancelling a payment voucher

A super admin cancels a voucher while its month is open for its cash or bank part (`month_locked` otherwise); the number is kept and the voucher reads Cancelled.

- Against a self-invoice: the payment's posting is reversed (a voucher dated the day of the cancel) and the self-invoice is owed again.
- Against a purchase entry: the purchases page's own payment reversal runs (`PurchaseEntriesService.reversePayment`). In one transaction it reverses the payment's posting, takes its TDS back, puts the amount back on the bill and cancels the voucher with the reversal's day, person, reason and reversing entry. The same step runs when the payment is reversed on the purchase entry's page, so the voucher and its payment always go together, and a cancelled voucher leaves the TDS total paid so far.

## On the supplier's statement

A supplier's page (Purchases › Suppliers) lists their self-invoices and the payment vouchers that paid them with their bills and payments, in date order with the running balance: a self-invoice adds what is owed (its taxable value; the tax is ours to pay), a voucher settles it, and a cancelled one puts it back. What the supplier is owed includes issued self-invoices that are unpaid or part paid, on every screen that says it ([What a supplier is owed](../admin/purchases-and-stock.md#what-a-supplier-is-owed)).

## Screens

- Accounts › Self-invoices: chips All, Drafts, Due soon (drafts received within the days in force today, never before the limit began), Unpaid, Paid, each counted; period and search (number, supplier, what); the Rule 47A clock (none for a supply with no last day); Record a reverse-charge supply.
- Record a reverse-charge supply, and a self-invoice's page with Print, Record payment, Cancel, its payment vouchers, files, edit log and what it changed.
- Accounts › Payment vouchers: chips All, Reverse charge (every voucher with reverse-charge tax on it, against a self-invoice or an expense bill), Supplier bills, Cancelled; period and search; view, print, Export CSV.
- A payment voucher's page with its print and edit log.

## API

| Method and path                                                     | Purpose                                                                | Permission         |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------ |
| `GET /admin/accounts/self-invoices?from=&to=&search=&filter=&page=` | list with counts                                                       | `accounts.index`   |
| `GET /admin/accounts/self-invoices/form?receivedOn=`                | the suppliers (`registered` for one with a GSTIN), the list, our State | `accounts.index`   |
| `POST /admin/accounts/self-invoices`, `PUT …/:id`, `DELETE …/:id`   | drafts                                                                 | `accounts.post`    |
| `POST /admin/accounts/self-invoices/issue`                          | make and issue a new one in one step                                   | `accounts.post`    |
| `POST /admin/accounts/self-invoices/:id/issue`                      | issue a draft                                                          | `accounts.post`    |
| `POST /admin/accounts/self-invoices/:id/pay`                        | pay, with its voucher                                                  | `purchase.payment` |
| `POST /admin/accounts/self-invoices/:id/cancel`                     | cancel (super admin)                                                   | `accounts.post`    |
| `GET …/self-invoices/:id`, `…/log`, `…/pdf`, `…/payment-vouchers`   | read                                                                   | `accounts.index`   |
| `GET`, `POST …/self-invoices/:id/attachments`                       | its files (`accounts.index`; saving `accounts.edit`)                   | `accounts.index`   |
| `GET /admin/accounts/payment-vouchers?…`, `…/:id`, `…/log`, `…/pdf` | list and one voucher                                                   | `accounts.index`   |
| `POST /admin/accounts/payment-vouchers/:id/cancel`                  | cancel a voucher (super admin)                                         | `purchase.payment` |
| `POST /admin/purchases/entries/:id/pay-with-voucher`                | a purchase entry's payment with its voucher                            | `purchase.payment` |
| `GET /admin/purchases/entries/:id/payment-vouchers`                 | its vouchers                                                           | `purchase.index`   |

Refusals travel as coded issues: `supplier_has_gstin`, `not_on_reverse_charge_list`, `received_in_future`, `self_invoice_not_draft`, `self_invoice_changed`, `self_invoice_not_issued`, `self_invoice_same_month`, `self_invoice_on_supplier_bill`, `self_invoice_paid`, `self_invoice_needs_a_location`, `self_invoice_needs_a_gstin`, `overpayment`, `paid_in_future`, `paid_before_received`, `payment_needs_a_bank_ledger`, `payment_choose_bank_ledger`, `only_super_admin`, `month_filed`, `payment_not_recorded`, `payment_voucher_cancelled`, `month_locked`, `voucher_problem:role_not_mapped:<role>`.

The lists show the self-invoices and vouchers at the locations the person may see. A self-invoice or a voucher opens at such a location, and every change (a draft's save, issue, pay, cancel, its files, cancelling a voucher, paying a purchase entry) needs the person to work at its location (`403 location_out_of_scope`; [the place guard](../backend/security-and-identity.md)).

A self-invoice keeps up to 20 files beside it, such as the supplier's papers (`GET` and `POST /admin/accounts/self-invoices/:id/attachments`, with the whole new list). A payment voucher against a bill from abroad keeps the foreign amount and rate charged (`foreign`), the exchange gain or loss (`exchangeINR`) and a remittance record (`remittance`: Form 15CA's acknowledgement, the CA's 15CB certificate from the media library, or that neither was needed); see [Expense bills](./expense-bills.md).

## Collections

- `selfInvoices`: one per supply; the SI number is unique once issued (a record a supplier's bill stands in for has none); it keeps the rule it used and its payment vouchers' numbers.
- `paymentVouchers`: payment vouchers and supplier payments (`paper`), numbers unique; one per supplier payment (unique `supplierPaymentId`).
