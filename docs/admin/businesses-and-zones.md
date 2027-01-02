---
title: Businesses and zones
wide: true
description: How businesses that buy from or sell to Saha Textile are kept (details, credit, standing, receipts, set-offs, addresses) and how price zones set what each business pays.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/admin/src/app/features/business
    - apps/admin/src/app/features/zone
    - apps/admin/src/app/core/business/businesses.gateway.ts
    - apps/admin/src/app/core/zones
    - apps/api/src/orders-setup/orders-setup.controller.ts
    - apps/api/src/orders-setup/businesses.service.ts
    - apps/api/src/orders-setup/zones.service.ts
    - apps/api/src/orders-setup/business-documents.ts
    - apps/api/src/business-set-off
    - apps/api/src/party-openings
    - packages/core-domain/src/ledger/party-openings.ts
    - packages/contracts/src/party-openings.ts
    - packages/core-domain/src/orders/business-set-off.ts
    - apps/api/src/invoicing/account-hold.service.ts
    - packages/core-domain/src/orders/account-hold.ts
    - apps/api/src/admin-orders/admin-orders.controller.ts
    - packages/contracts/src/business.ts
    - packages/contracts/src/price-zone.ts
    - packages/core-domain/src/orders/zone-pricing.ts
    - packages/adapters-db-mongo/src/repositories/orders-build.repository.ts
---

# Businesses and zones

**Customers › Businesses** and **Customers › Zones** are the pages for business customers: companies and shops that buy from Saha Textile, often on credit and at their own prices, and suppliers that sell to it. Individual shoppers are covered in [Customers](./customers). How a zone prices a piece is under [How a zone prices a piece](#how-a-zone-prices-a-piece); how orders use zones is in [Create order](./create-order.md) and [Admin ordering, zones and payments](/business-flows/admin-ordering-and-zones). This page covers the screens and the API for staff and developers.

## Businesses

**Businesses** (`/businesses`, `business.index`) is one list for every business, whichever way it deals with the shop. A business can **Buy from us**, **Sell to us**, or both. A business that sells to the shop is the same record that appears under Purchases › Suppliers. Each side keeps its own account; nothing is set off between them automatically.

### The list

The search box takes a name, GSTIN or phone. Filter buttons: **All**, **Buy from us**, **Sell to us**, **Credit on hold** and **Blocked**. The columns are **Business** (trade name, with the legal name and State under it), **GSTIN**, **Roles**, **Zone**, **Credit used** (as `used of limit`), **They owe us**, **We owe them** and **Standing**. A business that sells to the shop but was saved without its GST kind or payment terms shows **Supplier details missing** under **Roles**: purchase bills, expense bills and payments refuse it until its form is saved with them. **Add business** needs `business.create`.

### The business page

`/businesses/:id` has tabs: **Details**, **As customer** and **Wallet** (only for a business that buys from us), **As supplier** (only for one that sells to us) and **Activity**. **Edit** needs `business.edit`.

- **Details**: GSTIN, **Type of business**, billing address, each contact (the one marked **Accounts** receives payment links, statements and order messages), the zone and notes.
- **As customer**: the credit **Limit**, **Credit days**, a bar showing how much of the limit is used and how much is available, and the customer account statement (date, document, debit, credit, balance, due) with an Export menu. The account holds the whole of each order placed on account against the limit until its tax invoices charge it, and is lowered by every payment on that order, whoever records it and whenever: one typed in, one through our payment link, the wallet, held money, and one received before the order went on account. A payment taken back, a refund sent and a dispute lost come on the account again, each on its own row. The rule is `accountMoney` in `packages/core-domain/src/orders/account-hold.ts`; `AccountHoldService.moneyFollows` writes the difference in the same transaction as the change.
- **Wallet**: the business account's wallet, a statement for the financial year so far, read only. Its rules are in [Customer wallet, refund rules and payment disputes](/business-flows/wallet-and-disputes).
- **As supplier**: the supplier statement from Purchases › Suppliers, shown unchanged, with a link to open it. A **Supplier account** card carries the same actions as that page.
- **Activity**: a list of entries on both accounts (**Date**, **Account**, **Document**, **Amount**) and **Where things stand**: what the business owes the shop and what the shop owes it, side by side for information.

What of the account couldn't be read is said once, at the top of **As customer**, **As supplier** or **Activity**, and its **Try again** asks for all of it once more, the balances too; the figures in **Where things stand** are dashes until then, and a statement that isn't there can't be exported.

A **Customer account** card beside the tabs holds **Record a receipt** (`order.payment`), **Record a set-off** (`business.settle`, for a business that also sells to us) and **Change standing** (`business.hold`). A business's delivery addresses (**Add a delivery address**) and its set-off setting are edited on the business form.

**Change standing** moves the business between **Active** (orders on account up to the credit limit), **Credit on hold** (new orders only when paid by link, UPI, bank transfer or cash; orders already placed carry on) and **Blocked** (no new orders, paid or not; existing orders carry on). It asks for a reason of at least three characters, kept with the person's name and the time, and shown on the account and on Create order. It needs `business.hold`.

**Record a receipt** takes the payment method (**Bank transfer**, **UPI**, **Cheque**, **Cash** or **Card**, as [Payment methods](../accounts/payment-methods.md) offers them on receipts), a reference (the UTR or cheque number) and, where the customer deducted tax at source, the TDS. It shows a **Settles** table of the orders on account the receipt pays, filled oldest first (an order that is not on account is paid with **Record payment** on its own page), and the split can be changed when a specific order was paid. A receipt number (RC) is given when it is saved. **Received on** is picked from the calendar, starts on today in India by the server's clock, and is a day from the start of the books to that today (`date_before_books`, `date_after_today`); money that came before any bill is an advance, so no order limits it. Somebody without `accounts.post` can date it back only as many days as the date rules allow staff (`date_past_role_limit`). When the month of **Received on** is shut for receipts, the pop-up says why and asks `Book it on <day>?` with the first open day: the receipt keeps its own day and only its entry in the books takes the day named; a person who says no stays on the filled-in pop-up ([Who accepts the first open day](../accounts/periods-and-locks.md#who-accepts-the-first-open-day)). The route is `POST /admin/businesses/:id/receipts` (`order.payment`); the open orders come from `GET /admin/businesses/:id/open-orders`.

A receipt in cash counts toward the income-tax limit on cash from one person, on the day and on each order it settles, beside the business's other cash. One that would reach the limit is refused in words before anything is written ([Cash from one buyer](../accounts/cash.md#cash-from-one-buyer)).

The TDS the customer deducted settles their orders together with the money received, and the receipt's voucher takes both off Sundry debtors (Dr Bank, Dr TDS receivable, Cr Debtors). The business's own account gets two rows for the receipt: the money received (`receipt`) and the TDS (`tdsDeducted`, with the same receipt document and number and the section in its note). The account, its statement, the credit used and the receipt e-mail's balance therefore agree with the books. Both rows share the receipt's document, and its print is made from the money-received row. When the books are set up after receipts were recorded, **Post them** posts each receipt's TDS with the receipt.

Two steps bring stored receipts to the same rule:

- Data migrations `0026-receipt-tds-rows` and `0064-receipt-tds-rows-left-out` add the TDS row to the account of a receipt stored without one. The second leaves out a receipt taken back as entered wrongly, whose TDS is reversed with it, and gives the row its receipt's own id (`led_tds_<receipt id>`), so two runners add one row.
- `BooksCatchUpService.releaseReceiptTdsLegs` runs at every API start. A posted receipt whose voucher holds only the money received gets its TDS leg as a separate journal on the receipt voucher's own day and location, with TDS receivable debited and Debtors credited. A receipt taken back as entered wrongly gets none, because its TDS went back with it. When that month is shut, the journal goes on the first open day by itself and its narration keeps the true day. The journal is keyed `businessReceipt:<id>:tds`, so it posts once, and the receipt's voucher is never edited. A receipt the books still refuse (a day before the books start, or no open month to go to) is not posted; the API log lists it with the reason at every start until it is corrected in an open period.

#### Taking a receipt back

A receipt on the account is never edited, and its voucher can't be reversed on Accounts › Vouchers. Two actions sit on the receipt's own row in the account table, for people with `order.payment`. Each is offered until one of them has been used.

| Action                      | When                                                                | What it does                                                                                                                                                                                                   |
| --------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Cheque bounced**          | The money came in and the bank returned it                          | Turns the receipt's entry round on the bank's return day. TDS the customer deducted stays: it is booked again against them and keeps settling the same orders, oldest first. A row **Cheque bounced** is added |
| **Receipt entered wrongly** | The money never came: a wrong amount, a wrong customer, a duplicate | Turns all of it round, TDS included, dated today. Rows **Receipt entered wrongly, taken back** and a reversal of the TDS row are added, and the TDS receivable record is marked reversed                       |

In both, every order the receipt settled stops counting its share and shows as due again. The receipt's shares are found by its RC number, so a receipt split over several orders is un-allocated exactly as it was allocated. An order's money is worked out again by the one order money rule; nothing stored is patched. An invoice on credit that had been found settled is read by the reminder round again.

**Cheque bounced** asks for **Returned on** (not after today, not before the receipt) and why. When that month is shut for receipts, the pop-up asks `Book it on <day>?` with the first open day. A person may also tick **Add the bank's charge, to recover it from the customer**, type the amount and pick the ledger it goes to: the customer's account is debited and that ledger credited, as an ordinary entry. No amount, rate or ledger for the charge is fixed anywhere.

A receipt may be taken back before the books took it: it was recorded before they were set up, or **Post them** has not posted it yet. There is no entry to turn round then, and the receipt is never posted afterwards. A bounce still books what stands against the customer, so the account and **Customers** agree after it: the TDS on the receipt's own day (by itself on the first open day after it when that month is shut), and the bank's charge on the return day. While the books are not set up nothing is posted anywhere; the charge's row keeps the ledger picked and the day, and **Post them** books both entries later ([Documents saved before the books took them](../accounts/general-ledger.md#documents-saved-before-the-books-took-them)). A cheque received before the books start is in the opening balances, as money in the bank and paid by the customer. Returned since, its bounce takes the money out of both on the return day: **Customers** debited, the bank it had landed in credited. That bank is the one of the Payment methods row the receipt was marked against, else the one in **Where money lands**; with none set the bounce is refused and says so. Its TDS stays where the opening balances have it. Returned before the books start too, nothing is booked. **Receipt entered wrongly** books nothing for a receipt from before the books start: the opening balances themselves were wrong, and the accountant corrects them.

Refusals, shown in the pop-up in words: a refund was paid or is being paid from the money (`payment_refunded`); an accepted bank line is matched to a receipt said to be entered wrongly (`undo_bank_matched`), or the cash sheet of its day is closed (`undo_cash_sheet_closed`); the receipt was already taken back the other way (`receipt_already_bounced`, `receipt_already_reversed`). A second press, or two people at once, record one: each reversal has a key of its own, each share is taken back by one guarded write, and each account row has an id made from the receipt.

Release step `0060-receipts-reversed-apart-from-their-orders` lists receipts and order payments whose entry was reversed on the voucher page before these actions existed while the order or account still counts the money. Using the action on such a receipt books nothing more and brings the order and the account into line.

### Opening balances

A business that dealt with the shop before the company's books started has bills still unpaid, or money paid ahead, on that day. **Add an opening balance** enters them one by one, on the card **Opening balances: what they owed us** under **As customer**, and on **Opening balances: what we owed them** under **As supplier** and on the supplier's page (`/suppliers/:id`). It is there for a person who may read the accounts (`accounts.index`); entering and undoing need `accounts.post`, paying one `accounts.edit`.

| Field                                                   | Rule                                                                                                                                                |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **What it is**                                          | A bill still unpaid, or money paid ahead of its bill                                                                                                |
| **Bill no.** or **Voucher or receipt no.**, and its day | The paper's own. The day is before the books start: anything later belongs in these books as an ordinary bill or payment (`opening_in_these_books`) |
| **Due day**                                             | For a bill: the day it is paid by, from which it ages                                                                                               |
| **Still unpaid on it**, **Still held of it**            | What was still unpaid, or still held, on the day before the books start: not the whole bill if part of it was paid                                  |
| **Part of a balance the import brought in**             | Shown when an import brought party balances in. The bill is then a part of that line and posts nothing again                                        |

**In the books.** Each opening balance has its own journal voucher, dated the day before the books start:

| Opening balance          | Debit                      | Credit                     |
| ------------------------ | -------------------------- | -------------------------- |
| Supplier's bill          | Opening balance difference | Sundry creditors           |
| Paid ahead to a supplier | Advances to suppliers      | Opening balance difference |
| Customer's bill          | Sundry debtors             | Opening balance difference |
| Paid ahead by a customer | Opening balance difference | Sundry debtors             |

**Opening balance difference** comes to nothing once every opening balance is in. A bill that is part of an imported line posts nothing: the import's journal already holds it. An advance to a supplier that was imported moves from Sundry creditors to Advances to suppliers.

**After that it is an ordinary bill.** It is on the statement, in the aged lists, the unpaid bills report and the credit limit; it is paid from **Record payment**, settled by a receipt or by a set-off, and its payment has a payment voucher. No TDS is taken on that payment, because it was due when the bill was entered in the earlier books.

**Undoing one.** Its undo asks for a reason and turns its entry round on the same day. It is refused, in words, once something was settled on it (`opening_settled`) or an advance was used (`opening_advance_used`), and once the first year is closed (`opening_year_closed`): undo the payment, receipt or set-off first. An import can't be undone while bills were entered against its lines (`import_has_openings`).

**Refused altogether.** A supplier abroad: a bill in another currency needs its rate and Forms 15CA and 15CB, which only an expense bill keeps. Before the day the books start is set in Settings › Company, nothing can be entered (`opening_needs_books_start`).

One form sends one key with every press, so a bill sent twice is entered once. The same number is entered once for each side of a business; a supplier's is also held in the register of supplier papers, so the same bill can't be entered again as a purchase entry or an expense bill.

### Money paid ahead

**A customer's.** Money on their account and on no order (what a receipt left over, or an opening advance) is shown as **On account, on no order** under **As customer**. **Use money on account** (`business.settle`) puts it on their orders with an invoice and on opening bills, oldest first or on the one picked. Nothing moves in the books: Sundry debtors already holds the money. The account shows a row of nought naming what it was put on, with **Take the money back off**. A receipt can't be taken back while money it left over is on an order.

**Ours, with a supplier.** The supplier's page shows what the supplier holds of ours. **Set against a bill** (`accounts.edit`) puts it on a purchase entry or an opening bill, on a day from the one the bill is owed and money was first paid ahead, up to today: Sundry creditors debited, Advances to suppliers credited. Each use is listed under **Advance held**, with its undo. An expense bill is settled from an advance on its own page.

### Set-off

A set-off settles what a business owes the shop against what the shop owes it: one entry in the books, no money moved. **The company's switch comes first:** **Set-off with a business that also sells to us** (`business_set_off`, Settings › Features), off on a new database. While it is off, the business page has no **Record a set-off** button and says to settle each side by a payment, the form offers no agreement, and the API refuses both (`setoff_switched_off`). Set-offs already recorded stay as they are, can be read, and can be undone with the switch off. `GET /admin/businesses/set-off-switch` answers the form; `GET /admin/businesses/:id/balances` answers the page with `setOffOpen`.

**The agreement.** On the business form, **Set-off between its accounts** (`business.settle`, shown while both roles are on) sets a business to either **Off** (a one-off set-off needs its own signed copy) or **Allowed under a written agreement**, with an **Agreement reference**, **Signed on**, **Valid until** and the signed copy chosen from Media. Both days are picked from a calendar and checked again by the API: **Signed on** is any day up to today, **Valid until** the day it was signed or later (an agreement that has ended can still be recorded), and it may stay empty. An agreement is saved whole: without its reference, its signing day or its signed copy nothing is saved, the form says what is missing under each box, and the API refuses it (`setoff_reference_required`, `setoff_signed_on_required`, `setoff_copy_required`). The form saves it with the business; `POST …/set-off-setting` saves it alone, over the business as it was read (`revision`). When somebody else has saved the business since, either is refused (`stale_revision`). The agreement must cover the set-off's own day.

**What can be set off.** `GET /admin/businesses/:id/set-off-choices?on=<day>` reads both sides as they stand for the day picked:

| Side           | What counts                                                                                                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| They owe us    | Orders on account with an issued tax invoice dated by that day, less what is paid. Their opening bills count too. An order without an invoice has put nothing in Sundry debtors |
| We owe them    | Posted purchase entries, expense bills and self-invoices dated by that day, and opening bills, less payments, credit notes and advances set against them                        |
| Taken off that | From what they owe us, money of theirs lying on their account; from what we owe them, an advance not set against a bill                                                         |
| Left out       | A paper in another currency, and one dated after the day; the pop-up names each. A business abroad is refused altogether (`setoff_abroad`)                                      |

The most a set-off can come to is the smaller of the two sides. **Record a set-off** fills the bills and the orders oldest first, and each amount can be changed; both lists must come to the amount. **Deduct TDS** works as on a payment: the bills are then settled by the amount and the TDS. What it offers to work the TDS on is the part of the bills before GST that had none yet: a bill whose TDS was taken with an earlier part payment is not taxed again ([A bill paid in parts](../accounts/tds.md#a-bill-paid-in-parts)). With the box ticked, the set-off can be recorded only once a section and an amount are picked and the TDS is worked out. When another day is picked, the TDS is worked out again for that day; a section that is not in force on it is cleared and has to be picked again. **Customer deducted TDS** (optional) takes the tax the business kept back from what it owes, and the section its certificate will name, as on a receipt: the orders are then settled by the amount and that TDS, so the most that can be set off is less by it. Both sides' TDS can go in one set-off.

**What saving does** (`POST /admin/businesses/:id/set-offs`), in one transaction taken in the account's turn:

1. A journal voucher (source `businessSetOff`): Sundry creditors debited with what the bills are settled by, Sundry debtors credited with what the orders are settled by, TDS payable credited with any TDS we deducted, TDS receivable debited with any TDS they deducted, each line naming the business, at each bill's own location. Its JV number is the set-off's one number. A shut month is refused, never moved to another day.
2. Each bill keeps the set-off among its payments (`businessSetOffs`: number, day, amount, TDS) and its paid amount rises.
3. Each order keeps a payment with method `setOff` and the JV number as its reference, never a receipt number: no money came in, so receipts, the cash limit and Insights leave it out.
4. TDS they deducted joins the list checked against our 26AS ([Deducted from us](../accounts/tds.md#deducted-from-us)), with the set-off's JV number.
5. The customer account keeps one row, which holds what was settled. The supplier account's row is worked out from it and never stored, so the two can't part.

So the bill, the order, both statements, the aged lists, the credit limit, reminders and Sundry debtors and creditors agree after it. The set-off's day counts as the day its bills were paid: for the TDS section's limits, for GST credit on a bill unpaid too long, and for the day a reverse-charge tax counts on.

The form sends one key (`requestKey`) with every press, so a set-off sent twice is recorded once; the same key with another amount is refused with `setoff_already_recorded`.

**Undoing it.** A set-off is never edited or deleted. **Reverse this set-off** (`POST /admin/businesses/:id/set-offs/:documentId/reverse`) asks a reason and a day, and posts the entry the other way on that day. The day is picked from the calendar: from the set-off's own to today, in no shut month, and no further back than the person's days for their own entries ([Date rules](./date-rules.md)); the API refuses any other. Every bill and order it settled is unpaid again, and the TDS of both sides is given back. TDS already paid with a challan stays on it and pays the month's next deduction of the section. The undo is refused when a refund has gone out of what the set-off paid on an order (`setoff_payment_refunded`), when the month of the day picked is shut, and when the entry was reversed already.

A paper a set-off settles can't be cancelled or voided until the set-off is undone: `expense_bill_set_off`, `self_invoice_set_off`, `void_set_off`.

A set-off recorded before set-offs entered the books has two rows and no voucher. Undoing it reverses the two rows and posts nothing. Release step `0132-set-offs-outside-the-books` lists those still standing.

### The form

**Add business** and **Edit business** (`/businesses/create`, `/businesses/:id/edit`) hold the fields below. The same form opens as a pop-up from **+ Add business** on Create order and at the counter (`BusinessFormPopup`). Save hands the business back to the order screen, which makes it the buyer (found through `GET /admin/businesses/buyers`); Cancel closes the pop-up. In the pop-up, the GSTIN check's **Open it** link opens in a new tab. A business saved there with **Buys from us** off can't be the buyer, and the screen says so.

| Field                             | Rule                                                                                                                                                                                                                                           |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Legal name**                    | As registered for GST. Printed on invoices and purchase records; orders keep the name they were made under and are also found by a new one.                                                                                                    |
| **Trade name**                    | What staff see in lists and pickers.                                                                                                                                                                                                           |
| **Type of business**              | Proprietorship, Partnership, LLP, Private limited company, Public limited company, HUF, Trust or society, Government or Other.                                                                                                                 |
| **GST registration**              | Regular, composition or unregistered. A registered business needs a GSTIN whose format and check digit are right; its first two digits must match the State. **PAN** is taken from the GSTIN.                                                  |
| **Billing address**, **Contacts** | A registered address (or the address abroad) and up to 20 contacts, at most one marked **Accounts**.                                                                                                                                           |
| **Buys from us**                  | Shows the business in Create order › Business with its own customer account. Holds the credit **Limit** (0 means every order is paid before it is placed), **Credit days** (the due date of each order on account), **Zone** and **Standing**. |
| **Sells to us**                   | Shows the supplier fields (payment terms in days, and whether it **Uses its own item codes**). A business with purchase documents keeps this on (`supplier_has_documents`).                                                                    |
| **Note**                          | Up to 1,000 characters.                                                                                                                                                                                                                        |

A business holds at least one of the two roles; a save with neither is refused (**A business must buy from us, sell to us, or both.**). The credit limit and days are saved only with `business.credit`: a business created by someone without it starts at 0 and 0, and an edit by them keeps the saved ones. Without `business.assign` the zone is greyed, and without `business.hold` the standing; each says why under it. A greyed standing is never sent, and a greyed zone goes back as it was read. **Add a delivery address** on a new business needs `business.edit`. A save names the revision it was edited from and is refused when someone else saved first: the sentence stands above the form, and what was typed stays. A business and its supplier side are one record with one revision, so the two forms can't save over each other.

A new legal name, GSTIN, PAN, State or billing address asks which kind of change it is, once papers carry the old one or the business has open orders, and lists the orders without an invoice to tick ([When a detail changes](./detail-changes.md)). A receipt on the account prints the business as it was on the receipt's day.

**One press is one save.** The form sends everything it holds in one request, and the API writes it in one step: the business, its standing with the reason (`standing`), its set-off setting (`setOff`) and, for a new business, the delivery addresses typed (`addresses`). One refused part takes the others back, and nothing is saved. An older copy is refused first, then the form asks what kind of change a new name, GSTIN or address is, then everything is saved. Each part needs the permission its own route asks for and leaves the line of the edit log that route leaves; a changed standing or setting raises the revision once more. A refusal names its box (`setOff.signedOn`, `addresses.1.postalCode`): the form says it under the box or on the address's card until something is changed.

On a saved business, a delivery address is saved by its own window. It names the revision too (`DELETE` takes it as `?revision=`), is refused over a newer one with the window left open, and writes a line of the edit log with the address before and after.

**Deleting a supplier** (Purchases › Suppliers) hides the whole business, since one record is the supplier and the customer. It is refused while anything names the business: a purchase paper, a payment, an opening balance, money of its account or an order it placed (`supplier_has_documents`). Such a business is marked inactive instead.

The country list of a delivery address leaves out the [countries we don't offer](./countries-not-offered.md), and the API refuses an address in one, a new one or an edited one. The country of a business abroad is picked on the supplier form and only kept by this one: a business there is saved as before, and a new one in a listed country is refused.

### API

`GET /admin/businesses/buyers` finds buyers by what is typed (`q`), or answers the `id` and name of up to 50 a form has saved (`ids`): only businesses that are active and buy from the shop.

| Method and path                                                                    | Permission                         |
| ---------------------------------------------------------------------------------- | ---------------------------------- |
| `GET /admin/businesses`                                                            | `business.index`                   |
| `GET /admin/businesses/buyers`                                                     | `order.create`                     |
| `GET /admin/businesses/:id`                                                        | `business.index`                   |
| `POST /admin/businesses`                                                           | `business.create`                  |
| `PUT /admin/businesses/:id`                                                        | `business.edit`                    |
| `POST /admin/businesses/:id/standing`                                              | `business.hold`                    |
| `POST /admin/businesses/:id/zone`                                                  | `business.assign`                  |
| `GET /admin/businesses/:id/ledger`                                                 | `business.index`                   |
| `GET /admin/businesses/:id/balances`                                               | `business.index`                   |
| `GET /admin/businesses/:id/documents/:documentId/pdf`                              | `business.index`                   |
| `POST /admin/businesses/:id/set-off-setting`                                       | `business.settle`                  |
| `POST /admin/businesses/:id/set-offs`                                              | `business.settle`                  |
| `POST /admin/businesses/:id/set-offs/:documentId/reverse`                          | `business.settle`                  |
| `POST`, `PUT`, `DELETE /admin/businesses/:id/addresses[/:addressId]`               | `business.edit`                    |
| `GET /admin/businesses/:id/open-orders`, `POST …/receipts`                         | `order.payment`                    |
| `POST …/receipts/:receiptId/bounced`, `POST …/receipts/:receiptId/entered-wrongly` | `order.payment`                    |
| `GET /admin/businesses/:id/openings`                                               | `accounts.index`                   |
| `POST …/openings`, `POST …/openings/:openingId/undo`                               | `accounts.post`                    |
| `POST …/openings/:openingId/pay`                                                   | `accounts.edit`                    |
| `GET`, `POST …/account-money`, `POST …/account-money/:documentId/undo`             | `business.settle`                  |
| `POST /admin/suppliers/:id/advance-uses`, `POST …/advance-uses/:useId/undo`        | `accounts.edit`                    |
| `GET /admin/businesses/:id/wallet`, `GET …/owed`                                   | `business.index`                   |
| `GET /admin/businesses/:id/money-held`                                             | `business.index` and `order.index` |

The list accepts `q`, `role` (`all`, `customer`, `supplier`, `both`), `standing`, `zoneId`, `page` and `pageSize` (at most 100, default 15). The ledger has two sides, `receivable` and `payable`, built from append-only entries in `ledgerEntries`. Businesses are stored in the `suppliers` collection, with the customer role in `roles.customer`; a supplier with no customer role is stored the same way. Saves are audited (`business.create`, and the others under `business.*`).

## Zones

**Zones** (`/zones`, `price_zone.index`) lists the price levels. A zone is a business's buyer level. **RETAIL** is the system zone with no rules: its businesses pay the shop's price, sales included. Other zones price pieces by their rules for orders staff place; the shop's own prices never change. The list shows each zone with its **Rules**, **Updated**, a status of **Draft**, **Live** or **Archived**, a count of mistakes in its rules (**N mistake(s) in the rules**) and the actions **Open the zone** and **Delete the zone**. **Add zone** needs `price_zone.create`.

The zone page (`/zones/create`, `/zones/:id`) has **Name**, **Code** (capitals, digits and hyphens, for example `WHOLESALE-A`; fixed once saved) and **Description**, then three tiers of rules: **Product exceptions** (tried first), **Category rules** and **All products** (tried last). Within a tier the first enabled rule that matches wins, in the order staff drag the rules into.

A rule sets:

- who it is **For**, and optional **Only when…** conditions;
- how it prices: **% less than**, **₹ less than**, **A flat price**, **% above purchase cost**, **A price per metre**, **Quantity steps**, **Order value steps**, **The lower of**, **The higher of** or **No price in this zone**;
- a **Rounding** choice (**No rounding**, **Round up to ₹10**, **Round up to end in 9**), **Never below** and **Never above**;
- limits: **At least pieces per line** and **Valid**: the first and the last day in one box, with their times beside it. From now on, the end after the start; **No end** lets the rule run on. A saved date may stay. A copied rule keeps the dates of the rule it was made from; a start that has gone by is refused under the box until other days are picked or it is emptied.

**In plain words** writes the rules out as sentences. **Try it** prices real products with the rules as they are on screen, saved or not, line by line, with the rule that decided each price and a flag **below the purchase cost**. **Save** keeps a draft, **Save and go live** puts the zone in use and **Back to draft** takes it out.

### How a zone prices a piece

`zonePriceFor` in `packages/core-domain/src/orders/zone-pricing.ts` is the one rule. The API prices every card, cart line and order line with it, and **Try it** runs the same rule on unsaved rules.

- **Tiers are fixed.** Product rules are tried first, then category rules, then all-products rules. Within a tier the first enabled rule that matches wins, in the order staff drag the rules into. A rule matches by what it is for, its dates, its minimum quantity per line and its conditions.
- **What a rule can look at:** the regular selling price (never touched by sales), the sale price in force (empty when no sale runs), whether the piece is on sale, MRP, purchase cost, quantity, metres for cloth sold by the metre, the product, its categories and the value of the whole order.
- **How a rule prices:** a flat price (with optional prices per SKU), a percentage or a rupee amount off a base (the regular selling price, the sale price or regular, or MRP), a percentage above purchase cost, a price per metre, quantity steps, order value steps, the lower or the higher of two to four formulas, or no price. Each rule can round up to ₹10 or to an amount ending in 9, keep a floor and a ceiling, run between two dates, need a minimum quantity per line, and be switched off.
- **RETAIL** has no rules: its businesses pay the sale price in force, else the regular price. A zone that is not live prices the same way.
- **No price.** A product no rule prices shows "Price not set for this zone". Its card on Create order is greyed and cannot be picked, and a cart line without a price is refused.
- **GST.** Zone prices include GST, as shop prices do.
- **Purchase cost.** A price below the purchase cost is flagged. Writing or trying a rule that reads the purchase cost needs `stock.cost`, so a rule never reveals a cost; placing an order with a zone price below cost needs it too.
- **Stitching and add-ons.** A rule prices the piece. Its **Also apply to stitching and add-ons** switch (off by default) carries the rule's percentage off or rupees off to each add-on as well, never below ₹0. A flat price, a price per variant, a price per metre and a percentage above cost price the piece only, so the switch is greyed for them with the reason. Inside quantity steps or the lower or higher of several formulas, the formula that set the piece's price decides. **In plain words** says what stitching and add-ons pay, and **Try it** shows it on every line (`addOns:percentOff:<n>` or `addOns:amountOff:<n>` in the trace).
- **Coupons.** A coupon applies to a zone-priced line only when the coupon's **Usable on zone prices** switch is on. It applies to sets like any product, spread over the set's paying pieces, while its **Sets (bundles)** switch is on (the default); off leaves every set out, with the reason `setLeftOut`.

An order keeps the zone, its version, the rule that priced each line and whether that rule also priced the line's add-ons (`pricing.addOnsZonePriced`), so a later version of the zone never changes it.

### Zone routes

| Method and path                | Permission           | Behaviour                                                                       |
| ------------------------------ | -------------------- | ------------------------------------------------------------------------------- |
| `GET /admin/zones`             | `price_zone.index`   | Zones with their rules and counts.                                              |
| `GET /admin/zones/:id`         | `price_zone.index`   | One zone.                                                                       |
| `POST /admin/zones`            | `price_zone.create`  | Create.                                                                         |
| `PUT /admin/zones/:id`         | `price_zone.edit`    | Save, naming the revision.                                                      |
| `POST /admin/zones/:id/status` | `price_zone.edit`    | `draft`, `live` or `archived`. `live` is refused while the rules have mistakes. |
| `POST /admin/zones/try`        | `price_zone.index`   | Price products with unsaved rules.                                              |
| `DELETE /admin/zones/:id`      | `price_zone.destroy` | Delete.                                                                         |

The API refuses to delete or change RETAIL (`zone_system`), to change a zone's code once the zone is there (`zone_code_fixed`: orders keep the code of their day), to delete a zone while a business uses it (`zone_in_use`, with the count; a zone given to a business at the same moment as its deletion either stays, or the business's save is refused with `zone_unknown`), and to write or try rules that read the purchase cost without `stock.cost` (`cost_permission_needed`). A save made on an older revision is refused ("Someone else saved this zone first"). Zones live in `priceZones`; the contract is `packages/contracts/src/price-zone.ts`.
