---
title: Tax invoices
description: Tax invoices issued when goods leave, numbered per GSTIN, with HSN and GST on every line, posted to the books, printed as the three Rule 48 copies, emailed to the buyer with reminders when on credit, and registered as e-invoices.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: tax invoice dispatch shipped to billed to address GSTIN series HSN GST rate CGST SGST IGST place of supply rule 48 original duplicate triplicate e-invoice IRN e-way bill accounting tab checks send tax invoice email payment reminder credit days due day
source_of_truth:
    - packages/contracts/src/tax-invoice.ts
    - packages/core-domain/src/invoicing
    - packages/core-domain/src/ports/tax-invoice.repository.ts
    - packages/adapters-db-mongo/src/repositories/ledger.repository.ts
    - apps/api/src/invoicing
    - apps/api/src/documents/tax-invoice-print.ts
    - apps/api/src/documents/delivery-challan-print.ts
    - apps/api/src/admin-orders/parcel-challans.service.ts
    - apps/api/src/admin-orders/credit-reminders.service.ts
    - apps/api/src/admin-orders/credit-reminder-round.ts
    - packages/core-domain/src/orders/parcel-challans.ts
    - apps/api/src/edocs/edocs-order-bridge.ts
    - apps/admin/src/app/features/order/details/order-invoices.ts
    - apps/admin/src/app/features/accounts/invoice-view.ts
---

# Tax invoices

A tax invoice is issued once an order's pieces have been checked, before they leave: each place the order goes from checks its pieces on a stock-out note, and that note becomes the place's one tax invoice, for the good pieces only. A line is never invoiced twice. The invoice is its own document (`taxInvoices`), never edited: a credit note corrects it.

Issuing is switched by **Settings › Features › Tax invoices** (`tax_invoices`). A new database starts with it on: the release step `0059-features-at-start` writes the Features record with the switches of `FEATURES_ON_AT_START` when Settings › Features was never saved, no GST registration exists and no order exists, and changes nothing in a database already in use. While it is off no invoice can be made, so no order can be packed and the counter cannot sell; the order page and **Worklist › Setup to finish** say where to switch it on ([Order fulfilment](../business-flows/order-fulfilment.md#while-tax-invoices-are-switched-off)).

## When an invoice is issued

| Moment                                             | What happens                                                                                                                                                                            |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Make the tax invoice on a checked stock-out note   | The place's invoice is issued for its good pieces (`InvoicesService.issueFromNote`), with no parcel yet; the pieces leave stock then. The order is Packed once every place is invoiced. |
| Mark shipped                                       | The parcel's invoice is issued inside the Shipped transaction (`InvoicesService.issueAtDispatch`). A repeat for the same parcel returns the first invoice.                              |
| Generate e-way bill or e-invoice on a packed order | The portal needs the invoice's number, so the invoice is issued first (`issueBeforeDispatch`), with no parcel yet. Pressing Generate again reuses it.                                   |
| Mark shipped after that                            | The waiting invoice is tied to the parcel (`linkShipment`) instead of a second one being issued.                                                                                        |

An order that isn't packed gets no invoice from Generate; its e-document is recorded against the order.

## Send tax invoice

**Send tax invoice** on the order's Tax invoice card emails the invoice to its buyer, with its PDF attached (`POST /admin/orders/:id/invoices/:invoiceId/send`, `order.send`, at a location the person works at). It works for every issued invoice, paid or on credit. Nothing sends an invoice by itself.

- **Who it goes to.** A business gets it at its accounts contact's email, as the Businesses page has it on the day of sending; when that contact has no email, at the first contact that has one. Any other buyer gets it at the email on the order.
- **Once a day.** An invoice gets at most one message a day. The first press is its first send; a press on a later day sends it again. A second press the same day, or two people pressing together, sends nothing more.
- **What the card shows.** "Sent on 22 Dec 2026, 3:40 pm to `accounts@…`", and, once it was sent again, the last time. Both come from the invoice's own record, which keeps the address it went to.
- **The email** is `tax_invoice`. Its row in Settings › Communications is **Tax invoice**, and its email switch starts on.
- **Refusals**, each in words on the screen: `invoice_send_already_today`, `invoice_send_switched_off`, `invoice_send_template_off` (the template is switched off or not registered), `invoice_send_cannot` (no provider, or the period's plan is used up), `invoice_send_no_email`, `invoice_send_no_file` (the PDF could not be made), `invoice_send_failed`, `invoice_send_missing`.

## An invoice on credit, and its reminders

The invoice of an order on account (a business buying on credit) is made like any other, unpaid. Its first send starts its payment reminders; an invoice nobody has sent gets none, and [the Worklist](../admin/worklist.md) names it.

### When a reminder goes

| Part               | Days                                                                                              | Setting (`OrderSettings.creditReminders`) | Starting value |
| ------------------ | ------------------------------------------------------------------------------------------------- | ----------------------------------------- | -------------- |
| Weekly             | Every 7 days counted from the first send, while the day falls before the earliest of the next row | `weeklyEveryDays`                         | 7              |
| Before the due day | 7 days before it, and 3 days before it                                                            | `beforeDueDays`                           | 7 and 3        |
| On the due day     | The due day itself                                                                                | `onDueDay`                                | yes            |
| Past the due day   | Every other day counted from the due day, until nothing is due                                    | `overdueEveryDays`                        | 2              |
| Hours of the day   | Between 9 in the morning and 8 in the evening, India time                                         | `sendFromHour`, `sendUntilHour`           | 9 and 20       |

An invoice never gets two messages on one day, and the first send is that day's message. So a reminder that falls on the day of the first send, or before it, does not exist. Counted in days from an invoice sent on the day it was made:

| Credit days        | Reminders on day                            |
| ------------------ | ------------------------------------------- |
| 45                 | 7, 14, 21, 28, 35, 38, 42, 45, then 47, 49… |
| 30                 | 7, 14, 21, 23, 27, 30, then 32, 34…         |
| 10                 | 3, 7, 10, then 12, 14…                      |
| 7                  | 4, 7, then 9, 11…                           |
| 3                  | 3, then 5, 7…                               |
| 30, sent on day 20 | 23, 27, 30, then 32, 34…                    |

A reminder missed on its day (the server was down, or the message was switched off) still goes on a later day, until the next reminder's day; only the latest one goes, never a backlog. A message that went by hand on a reminder's day or since stands in for it. The settings are changed through the order settings API; no screen has them.

So switching reminders on in a shop that already has unpaid invoices on credit sends no backlog:

| The invoice                                        | What its buyer gets                                                                                                                                                            |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Nobody ever sent it                                | Nothing, also when it is long overdue. The Worklist names it until someone presses **Send tax invoice**                                                                        |
| Sent before, and one or more reminder days went by | One message in the first round within the sending hours: the latest reminder that fell, which may be a few days old. The ones before it never go. The next goes on its own day |
| Sent before, and no reminder day has come yet      | Nothing until its first reminder day                                                                                                                                           |
| Paid meanwhile                                     | Nothing                                                                                                                                                                        |

### The rules

| Fact                | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The due day         | The invoice keeps `credit: { days, dueOn }`: the business's credit days on the day the invoice is made, and the invoice date plus those days. Kept as issued: a later change to the business's credit days never moves it. The business account's invoice row reads the same day                                                                                                                                                                                                                                                                                                                                   |
| What is still due   | Worked out at each read by the order money rule: money received settles the order's invoices oldest first (`invoiceDues`). Nothing is stored on the invoice                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| The order page      | The Tax invoice card says "payment due by 21 Jan 2027" with a **Not paid yet** pill; the Summary's small row reads "Due by 21 Jan 2027"; the **Credit** card adds **Payment due by**, the next three days a reminder goes and **Send a reminder now**. Before the first send it says that reminders start when the tax invoice is sent                                                                                                                                                                                                                                                                             |
| The print           | While money is due on the order, the [Payment line](#the-payment-line) reads "Not paid yet · on 30 days’ credit · payment due by 21 Jan 2027", and after a part payment "Part paid · … · the rest not paid yet · …". Once nothing is due the line is left out                                                                                                                                                                                                                                                                                                                                                      |
| The message         | The email `payment_reminder`, with the invoice's PDF attached, to the same address as the invoice. Its row in Settings › Communications is **Payment reminder for an invoice on credit**: email only, and it starts on. While it is off, nothing is sent and nothing is claimed                                                                                                                                                                                                                                                                                                                                    |
| The timed round     | `credit-reminder-round` runs every hour under the lease registry, one API copy at a time. It reads the invoices on credit that are not settled, asks which reminder is to go today (`reminderToSend`), and sends within the settings' hours. An invoice with nothing left due is marked settled and is not read again until money that settled it is taken back; this also takes an unsent one off the Worklist                                                                                                                                                                                                    |
| Sent once           | Each message, the first send included, is first claimed on its invoice by one guarded write (`claimReminder`), which refuses a second message with the same key (`first`, `again:<day>`, `weekly:1`, `before:7`, `due`, `overdue:1`, `asked:<day>`) and a second message on the same day. Only the caller that got the claim sends, under a send key of its own. A message that did not go gives the claim back, also when the server stops before it knows: the claim is written with a row on the waiting list (`waitingMessages`, kind `invoice`), and another copy looks a minute later whether the email went |
| Send a reminder now | `POST /admin/orders/:id/invoices/:invoiceId/reminders` (`order.send`, at a location the person works at), as that day's message. Refusals: `reminder_invoice_not_sent` (send the invoice first), `reminder_already_sent`, `reminder_switched_off`, `reminder_template_off`, `reminder_cannot`, `reminder_no_email`, `reminder_no_file`, `reminder_nothing_due`, `reminder_failed`, `reminder_invoice_missing`                                                                                                                                                                                                      |

## Numbers

Numbers come from the `taxInvoice` series of Settings › Document numbering (`TI/26-27/000001`), with one counter per GST registration: the counter is `doc:taxInvoice@<gstRegistrationId>`. A number is unique within its GSTIN.

The registration is the one the ships-from location falls under by the rule every part of the books reads (`GstLocations.registrationOf`, see [GST returns](./gst-returns.md#which-gstin-a-location-belongs-to)): the location's own registration (Settings › Locations), else the home registration, the one holding the shop's GSTIN, for a location in that registration's State. A location in another State with no registration of its own falls under none by that rule; its documents are issued and numbered under the home registration (`GstLocations.registrationIdAt`), so its sales are not refused. A counter quote reads the same registration, so a store under a composition GSTIN quotes no tax, as its invoice issues none.

## Lines and tax

A GSTIN under composition issues bills of supply instead: the invoice carries `billOfSupply`, no tax is taken out
of the price, the print is titled "Bill of supply" with the composition declaration, and a delivery outside the
GSTIN's State is refused (`invoice_problem:composition_inter_state`). See [GST returns](./gst-returns.md#composition).

Shop prices include GST. For each line the taxable value is taken out of what the buyer paid at the line's rate: taxable = total ÷ (1 + rate), worked in paise.

A line's HSN is the one it carries, else its variant's own, else its product's, else the product's main category's, as they stand when the invoice is made. A product taken off the shop since the order is still read.

The rate comes from the `RS-HSN-RATES` rule set the company has installed: the entry in force on the day of supply for the line's HSN (its longest matching prefix) and its price per piece, or per metre for fabric, tax included (core `hsnRateOn`). No rate, band or date is kept in code; a change in law is a new dated entry. The starter set holds:

| HSN chapter                           | Rate                                                                                             |
| ------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 50–60 (fabrics, sarees)               | 5%                                                                                               |
| 61–63 (garments and made-up textiles) | 5% up to ₹1,000 a piece, 12% above, to 21 Sep 2025; 5% up to ₹2,500, 18% above, from 22 Sep 2025 |
| Anything else                         | No rate: the invoice is refused (`invoice_problem:hsn_rate_missing`)                             |

Go Live and a live product's save refuse a code with no rate, so an invoice meets one only when a rate ended after the product went live ([HSN and GST](../admin/products.md#hsn-and-gst)).

Branch invoices between GSTINs, the input tax a loss or a short transfer takes back (for a cost layer that kept no rate), our product's rate on a supplier's bill, and the bundle check that a piece's share of the set price falls under another rate read the same rule set by their own dates.

### Round off

Every tax invoice comes to a whole rupee. Its lines and delivery add up in paise; the difference to the whole rupee is its **Round off** row, posted to the Rounding off ledger.

An order placed under the whole-rupee rule ([Checkout](../business-flows/checkout.md#whole-rupees)) is paid as a whole rupee, so its invoices come to that figure together. The running total is rounded, never each invoice alone (`runningInvoiceTotals`): an invoice's total is the exact amount of all the order's issued invoices and this one, rounded to the rupee, less the totals already issued.

- The Round off of every invoice is under ₹1, from any number of places, and the order's invoices always add up to what the order asks. No invoice needs to know whether it is the last.
- With one invoice, it comes to the order's total. Two shops at ₹100.49 each on an order paid as ₹201 are invoiced ₹100 and ₹101. Four places at ₹1,000.25, ₹1,000.48, ₹1,000.48 and ₹1,000.48 on an order paid as ₹4,002 are invoiced ₹1,000, ₹1,001, ₹1,000 and ₹1,001.
- When part of a line is left out, the invoice bills the line less the left-out share, to the paisa as the order takes it off.
- Credit notes do not change it: each closes on its own invoice. The order's worth is its invoices less its credit notes, because the order money rule reads the lines already billed from their tax invoices, to the paisa (`invoiceMoney`), and only the rest from the order. A piece cancelled after its invoice therefore never leaves a rupee due or owed back.
- A cancelled invoice is left out of the running total. A credit note that takes everything an invoice has left comes to exactly what the invoice has left ([Returns and credit notes](./returns-and-credit-notes.md)).
- The invoices issued so far are read inside the transaction that issues the invoice and saves the order over its revision, so of two invoices made at the same moment one is made after the other.

On an order not placed under the whole-rupee rule each invoice rounds itself.

### Pieces and metres

Each line carries its unit of quantity code (UQC): `PCS` for products sold by the piece, `MTR` for fabric sold by the metre (the product's `soldBy`). The books keep metre quantities in whole tenths of a metre, so 2.5 m is stored as `25`; returns, credit notes and stock compare in those tenths. Documents convert at the edge with the core helpers `documentQuantity`, `documentQuantityText` and `documentUnitPrice`:

| Stored line                       | Printed and sent               |
| --------------------------------- | ------------------------------ |
| `quantity 25`, `unit MTR`, ₹1,050 | 2.5 m at ₹420 a metre, UQC MTR |
| `quantity 3`, `unit PCS`, ₹1,500  | 3 pc at ₹500 a piece, UQC PCS  |

This applies to the invoice print, credit and debit notes, the return note, and the e-invoice and e-way bill JSON (quantity in metres, unit price per metre). For an `MTR` line the rate band above is read on the price per metre.

Every invoice is marked `ratesPendingCa`, because the rates are not confirmed by the CA. The admin screens show it ("Rates wait for the CA" on the order's invoice card, and in the invoice's Checks); the printed copies don't carry it.

The place of supply is the invoice address's State. Which address that is (`decideInvoiceAddress`, core shipping):

| Buyer                                                                                                  | Invoice address             |
| ------------------------------------------------------------------------------------------------------ | --------------------------- |
| No GST number, and the parcel goes to the same person in another State than the billing address's      | The delivery address        |
| No GST number, and the delivery address carries another name (it may be a gift; question B1.3 is open) | The billing address         |
| A GST number (question B1.4 is open)                                                                   | The billing address         |
| Delivered abroad                                                                                       | An Indian address, as below |

The first row follows section 10(1)(ca) of the IGST Act and paragraph 4 of Circular 209/3/2024-GST (26 June 2024): for a buyer with no GST number the delivery address on the invoice is the place of supply, and it may be recorded as the recipient's address. When a State can't be read from the delivery address, the billing address is used.

An order sent abroad is invoiced to its Indian invoice address: the billing address when it is in India, else the delivery address in India, else the Indian address staff added or the customer gave at checkout. With none of those, issuing is refused (`invoice_problem:invoice_address_needed`) rather than reporting an export. The same State as the seller's registration means CGST and SGST, split in half; another State means IGST. The order's delivery charge goes on its first invoice, taxed at the highest rate on that invoice. A split order's extra delivery charge goes on the invoice of the parcel sent separately (`extraDeliveryINR`, taxed with that parcel's goods at their highest rate); when that parcel has no new pieces to invoice, a [debit note](./returns-and-credit-notes.md#an-extra-charge-on-an-earlier-invoice) bills it, printed as a **supplementary invoice** on its own format (Settings › Document formats › Sales › Supplementary invoice) that names this invoice and its date.

**The invoice keeps both addresses.** `billedTo` is the address it is made out to, whole: name, lines, city, PIN and State. `shippedTo` is the parcel's address when that is another place in India; the same place twice, or a parcel sent abroad, leaves it out. `InvoicesService` writes both in the invoice's own transaction and nothing changes them afterwards: they are kept as issued, whatever happens to the order's addresses later. Two addresses are the same place when their lines, city and PIN match; the name and the State don't count.

- The paper prints `shippedTo` under **Shipped to**, and so does a supplementary invoice for it. An invoice from before both were kept has no such lines.
- The e-invoice and the e-way bill are built from the same two addresses; see [The two addresses](../gst-edocs/overview.md#the-two-addresses).

**The invoice keeps its order date.** `orderDate` is the day the order was made, in India, written the same way and kept as issued. The print reads it from the invoice, never from the order. An invoice from before it was kept, and a stock transfer's invoice, print without **Order date**.

### The Payment line

The invoice says how its order was paid. It keeps the facts, not the sentence: `paid` holds the payments, what was still due and whether that is collected on delivery. `InvoicesService` writes it in the invoice's own transaction (`paidNow`), and it is kept as issued: a refund, a bounced payment or a later charge never changes the paper. The words are made when it prints (`invoicePaymentLine` in `apps/api/src/documents/payment-line.ts`).

| The order, when the invoice is made             | The line                                                                                                                                          |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Paid with one payment                           | "Paid · UPI · ref 425519904417". Cash has no reference: "Paid · Cash"                                                                             |
| Paid with several                               | "Paid · UPI ₹5,000.00 (ref 425519904417), Cash ₹3,000.00", oldest first                                                                           |
| Paid from the wallet, a gift card or money held | "Paid · Wallet", "Gift card balance", "Money held on an earlier order", never with a reference                                                    |
| Paid in another currency                        | "Paid · PayPal · US$21.40 · ref 8AB12345CD678901E"                                                                                                |
| On credit, a part paid before                   | "Part paid · UPI ₹5,000.00 (ref 425519904417) · the rest not paid yet · on 30 days’ credit · payment due by 21 Jan 2027", only while money is due |
| On credit, nothing paid before                  | "Not paid yet · on 30 days’ credit · payment due by 21 Jan 2027", only while money is due                                                         |
| Cash on delivery                                | "Cash on delivery · ₹1,784.00", after a part payment "Part paid · Wallet ₹500.00 · Cash on delivery · ₹1,284.00"                                  |
| Nothing to pay                                  | "Nothing to pay: the discounts cover the whole order"                                                                                             |

- **The name of a method** is its printed name in Settings › Payment methods on the day of the payment, where the payment has one. The rupee gateway reads "Online".
- **Which payments count**: those that came in and are still here. One given back in full, bounced or reversed before the invoice isn't named; one given back in part counts with what is left of it, in rupees.
- **Amounts** stand beside the payments only when they add up to this invoice's total. Payments belong to the order, so on an order with two invoices, or with money held for a piece left out, the names and references stand alone.
- **No line, and no fault**: an invoice made before the payments were kept; a stock transfer's invoice; and an invoice with money due that is neither on credit nor collected on delivery, such as one that bills an extra delivery charge not paid yet. None of the sentences fits it, and "Paid" would be wrong.

A supplementary invoice has its own rule; see [An extra charge on an earlier invoice](./returns-and-credit-notes.md#an-extra-charge-on-an-earlier-invoice).

A business buyer is billed by its name with its GSTIN printed; a business abroad gives its own tax ID instead (`taxId`), which is printed and carries no GST input credit.

When a line can't be invoiced, Shipped or Generate is refused with `invoice_problem:<problem>[:<sku>]`. The admin shows it in words:

| Problem               | Meaning                                                    |
| --------------------- | ---------------------------------------------------------- |
| `hsn_missing`         | No HSN code on the variant, its product or its category    |
| `hsn_rate_missing`    | No rate is known for the HSN code                          |
| `no_location`         | The order has no location to ship from                     |
| `no_gst_registration` | The location has no GST registration and the shop has none |

## Posting

The invoice posts one voucher in the same transaction (`invoicePosting`, idempotency key `taxInvoice:<id>`), at the ships-from location:

| Debit                                                      | Credit                                                                                 |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Customer advances (paid before dispatch) or Sundry debtors | Sales (taxable value)                                                                  |
| Cost of goods sold (the pieces' cost, oldest layers first) | Output CGST and SGST, or Output IGST                                                   |
|                                                            | Rounding off (when the total is rounded up; on the debit side when it is rounded down) |
|                                                            | Stock in hand (the same cost)                                                          |

**Goods that sell for ₹0**, because a coupon or promotional gift card money paid their whole price: a row of ₹0 is left out, so the entry holds the goods' cost, and the delivery's rows when it is paid for. When the cost isn't known either (a made-to-order piece), nothing moves in the books and the invoice has no entry (`voucherId` is empty). It keeps its number and its place in the GST returns, its page says "Not posted to the books.", and its check **Period open (Sales)** passes. A voucher typed by hand with a row of ₹0 is refused (`line_zero`).

**What the advance still holds** is added up from the order's own entries (`orderAdvanceKeys`, `advanceStanding` in core-domain; `BooksPostingService.advanceHeldINR`): its receipts, less what its invoices, debit notes, refund vouchers, lost disputes and gift cards took. An entry counts while it stands. Once it is reversed (`reversedById` on the voucher) it counts nothing, whichever action reversed it, so after **Cheque bounced** or **Receipt entered wrongly** the next invoice goes to Customers. A tax invoice, an extra charge's debit note and a later receipt all read this one figure. Release step `0105-advances-read-wrongly` names the stored entries that counted a receipt already taken back.

### A payment taken back after the invoice

An invoice uses the advance its order holds. When the payment behind that advance is taken back (**Cheque bounced**, **Receipt entered wrongly**), the invoice is owed again, on Customers. The same step that turns the payment's entry round posts a second entry for what the advance is short of: Customers debited, Customer advances credited (`BooksPostingService.owedAgain`; the amounts by `debtLeftByTakeBack` in core-domain).

Example: a cheque of ₹10,500 pays an order, and the order's invoice of ₹10,500 uses it. The bank returns the cheque.

| Entry                                        | Customer advances | Customers    |
| -------------------------------------------- | ----------------- | ------------ |
| The cheque comes in                          | ₹10,500 held      | nothing      |
| The tax invoice uses it                      | nothing           | nothing      |
| Cheque bounced: the cheque's entry is turned | ₹10,500 short     | nothing      |
| Owed again, in the same step                 | nothing           | ₹10,500 owed |

- **How much**: what the advance is short of, and never more than that payment had put into it. After a part delivery only the part invoiced is owed; the rest goes to Customers with its own invoice. Another payment still held goes on paying its part.
- **From which day**: the day the payment is taken back, or the invoice's own day when the bank returned the cheque before the invoice was made. A day in a shut month moves to the first open day by itself.
- **Where**: at the location whose invoice the money had paid.
- **The next payment** on the order goes against Customers and clears the invoice. On an order with no invoice, money that sold a gift card or was passed on to another order is owed again in the same way, and the next payment covers that before any of it is an advance.

The order's balance, a business's account, its statement, the ageing and the reminders read the payments themselves, so they show the same debt. Two presses, or two copies of the API, make one entry: each has its own key, `receipt:<payment id>:owed:<n>`.

Release step `0137-debts-left-on-advances` names each order whose debt an earlier version left on Customer advances. **Post them** on Accounts › Periods and locks books those ([Documents saved before the books took them](./general-ledger.md#documents-saved-before-the-books-took-them)).

## One invoice in several parcels: delivery challans

When the pieces of one tax invoice leave in more than one parcel (staff split the order into parcels, or a piece follows later), each parcel travels with a **delivery challan** (Rule 55) that names the invoice. One invoice in one parcel gets none; a two-place order has one invoice per place, and parcels are counted per invoice.

- **When**: in the parcel's own Shipped transaction (`AdminOrdersService.shipParcel`, from Mark shipped or Add another parcel), after its invoice is issued or tied to it. A parcel needs a challan for an invoice when it carries some of the invoice's pieces and either an earlier parcel already carried some, or pieces of the invoice remain after it (`ParcelChallansService.issue`).
- **Number**: from the `deliveryChallan` series (`DC/26-27/000001`) of the invoice's GSTIN, the place the parcel leaves from (counter `DC@<gstRegistrationId>`), dated the day the parcel left. Stock transfers and purchase returns take their challan numbers from the same counter, so a DC number never repeats under one GSTIN in a financial year.
- **"Parcel n of N"**: n is the parcel's place among the invoice's parcels; N is the parcels gone, this one, and one more when pieces of the invoice remain. It is worked out when the challan is issued and kept as issued.
- **Its share, to the paisa** (core `parcelChallanPlan`): each figure of each invoice line (taxable value, CGST, SGST, IGST) is shared by pieces, cumulatively: the pieces sent so far get the figure × pieces sent ÷ the line's quantity, rounded, and the parcel takes what its own pieces add. So the challans of a line add up exactly to the line, and the parcel with the last pieces takes any paisa left. The invoice's delivery charge goes with its first parcel. All the challans of an invoice add up to the invoice before its round off.
- **Kept on the parcel** (`Shipment.challans`): the invoice's number and date, the place and GSTIN, the courier and AWB, the consignee (the buyer's delivery address) and the rows. All of it is kept as issued on purpose.
- **Print**: `GET /admin/orders/:id/delivery-challans/:challanId` (`order.index`) on the Delivery challan format, headed by the place the parcel left from; Purpose "Part of tax invoice TI/… · parcel n of N", Transport "Courier · AWB", Sent to, the rows (item, HSN, quantity, value), then Taxable value, CGST and SGST at half each rate (IGST at the rate to another State), the delivery charge when the challan carries it, and "This parcel’s share of the invoice".
- **On the order page**: the Shipments card's Delivery challan column (shown once a parcel has a challan) gives each challan's number, a print icon and "its share ₹…"; the Documents card lists each challan. On a phone each parcel and each document is a small card.

## Prints

`GET /admin/orders/:id/invoices/:invoiceId/pdf?copy=original|duplicate|triplicate|all` renders the invoice on the active tax invoice format. The copy label sits under the title, in Rule 48's order: Original for recipient, Duplicate for transporter, Triplicate for supplier. `all` puts the three in one file, each from a new page, without a page counter running across them. An invoice with an IRN carries the e-invoice band in its foot.

## E-invoices

E-documents are recorded against the invoice (`documentId` is the invoice's id). With a tested automatic e-invoice path, Generate sends the invoice as it is (`saleFromTaxInvoice`): the same number, date, lines and totals, with the delivery charge as one service line (SAC 996812). An export carrying IGST goes as `EXPWP`, one without IGST (under a LUT) as `EXPWOP`. A duplicate (error 2150) fetches the existing IRN; a refusal is shown with its code; no answer opens the by-hand popup. See [E-invoice and e-way bill](../gst-edocs/overview.md).

Generate e-way bill opens the by-hand popup and names the invoice to enter on the portal, because Part B (transporter or vehicle) isn't taken from a courier booking.

## Screens

- **Order page › Tax invoice card:** each invoice with its number and day, **Print** and **Download** with the three copies or all three, **Send tax invoice** ([above](#send-tax-invoice)) for people who hold `order.send`, and **Accounting** for people who may see the books.
- **Accounts › the invoice's page** (`/accounts/invoices/:id`, `accounts.index`): Details, Accounting (the lines it posted, by ledger and location), Checks, Edit log and Prints, with "Checks it passed" beside: period open, number in series with no gap, place of supply, stock at cost, GST rates, and cancel (always through a credit note).

## API

| Method | Path                                               | Permission       |
| ------ | -------------------------------------------------- | ---------------- |
| GET    | `/admin/orders/:id/invoices`                       | `order.index`    |
| GET    | `/admin/orders/:id/invoices/:invoiceId/pdf?copy=`  | `order.index`    |
| GET    | `/admin/orders/:id/invoices/:invoiceId/accounting` | `accounts.index` |
| GET    | `/admin/accounts/invoices/:id`                     | `accounts.index` |
| GET    | `/admin/accounts/invoices/:id/accounting`          | `accounts.index` |

## Cancelling

An issued invoice isn't cancelled from here. Every correction is a credit note, which quotes the invoice.

An invoiced order that no parcel has taken is cancelled with Cancel and refund, which issues a "not sent" credit note for each invoice in the same transaction (kind `not_sent`): every piece and the delivery charge, with the pieces back in stock at the cost the invoice recorded. Pieces cancelled while they wait for a parcel get the same note without the delivery charge. The invoice itself stands; it is never edited or cancelled. See [Cancelling](/business-flows/order-fulfilment#cancelling).

An order line is on one issued tax invoice only. The invoice step refuses a line that is already billed, and a unique key on issued invoices (order and line) is built by the release step "One tax invoice per order line" once no line is on two invoices; lines that are get listed for the accountant.

## Limitations

- The GST rates by HSN chapter are not confirmed by the CA; every invoice is marked `ratesPendingCa`.
- The automatic e-way bill needs Part B from the courier booking, which isn't connected.
