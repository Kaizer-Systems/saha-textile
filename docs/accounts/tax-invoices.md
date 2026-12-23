---
title: Tax invoices
description: Tax invoices issued when goods leave, numbered per GSTIN, with HSN and GST on every line, posted to the books, printed as the three Rule 48 copies, and registered as e-invoices.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2026-12-23'
search_keywords: tax invoice dispatch shipped GSTIN series HSN GST rate CGST SGST IGST place of supply rule 48 original duplicate triplicate e-invoice IRN e-way bill accounting tab checks
source_of_truth:
    - packages/contracts/src/tax-invoice.ts
    - packages/core-domain/src/invoicing
    - packages/core-domain/src/ports/tax-invoice.repository.ts
    - packages/adapters-db-mongo/src/repositories/ledger.repository.ts
    - apps/api/src/invoicing
    - apps/api/src/documents/tax-invoice-print.ts
    - apps/api/src/documents/delivery-challan-print.ts
    - apps/api/src/admin-orders/parcel-challans.service.ts
    - packages/core-domain/src/orders/parcel-challans.ts
    - apps/api/src/edocs/edocs-order-bridge.ts
    - apps/admin/src/app/features/order/details/order-invoices.ts
    - apps/admin/src/app/features/accounts/invoice-view.ts
---

# Tax invoices

A tax invoice is issued once an order's pieces have been checked, before they leave: each place the order goes from checks its pieces on a stock-out note, and that note becomes the place's one tax invoice, for the good pieces only (Order to Invoice brief, approved 22 Dec 2026). A line is never invoiced twice. The invoice is its own document (`taxInvoices`), never edited: a credit note corrects it.

Issuing is switched by **Settings › Features › Tax invoices at dispatch** (`tax_invoices`, off by default). While it is off, Shipped works without invoices.

## When an invoice is issued

| Moment                                             | What happens                                                                                                                                                                            |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Make the tax invoice on a checked stock-out note   | The place's invoice is issued for its good pieces (`InvoicesService.issueFromNote`), with no parcel yet; the pieces leave stock then. The order is Packed once every place is invoiced. |
| Mark shipped                                       | The parcel's invoice is issued inside the Shipped transaction (`InvoicesService.issueAtDispatch`). A repeat for the same parcel returns the first invoice.                              |
| Generate e-way bill or e-invoice on a packed order | The portal needs the invoice's number, so the invoice is issued first (`issueBeforeDispatch`), with no parcel yet. Pressing Generate again reuses it.                                   |
| Mark shipped after that                            | The waiting invoice is tied to the parcel (`linkShipment`) instead of a second one being issued.                                                                                        |

An order that isn't packed yet gets no invoice from Generate; its e-document is recorded against the order.

## Numbers

Numbers come from the `taxInvoice` series of Settings › Document numbering (`TI/26-27/000001`), with one counter per GST registration: the counter is `doc:taxInvoice@<gstRegistrationId>`. A number is unique within its GSTIN.

The registration is the one the ships-from location falls under by the rule every part of the books reads (`GstLocations.registrationOf`, see [GST returns](./gst-returns.md#which-gstin-a-location-belongs-to)): the location's own registration (Settings › Locations), else the home registration, the one holding the shop's GSTIN, for a location in that registration's State. A location in another State with no registration of its own falls under none by that rule; until the owner decides audit V-02 (refuse business there, or require a link on every location) its sales are still billed under the home registration, so nothing new is refused. A counter quote reads the same registration, so a store under a composition GSTIN quotes no tax, as its invoice issues none (review P2).

## Lines and tax

A GSTIN under composition issues bills of supply instead: the invoice carries `billOfSupply`, no tax is taken out
of the price, the print is titled "Bill of supply" with the composition declaration, and a delivery outside the
GSTIN's State is refused (`invoice_problem:composition_inter_state`). See [GST returns](./gst-returns.md#composition).

Shop prices include GST. For each line the taxable value is taken out of what the buyer paid at the line's rate: taxable = total ÷ (1 + rate), worked in paise.

The rate comes from the `RS-HSN-RATES` rule set the company has installed: the entry in force on the day of supply for the line's HSN (its longest matching prefix) and its price per piece, or per metre for fabric, tax included (core `hsnRateOn`). No rate, band or date is kept in code; a change in law is a new dated entry. The starter set holds:

| HSN chapter                           | Rate                                                                                             |
| ------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 50–60 (fabrics, sarees)               | 5%                                                                                               |
| 61–63 (garments and made-up textiles) | 5% up to ₹1,000 a piece, 12% above, to 21 Sep 2025; 5% up to ₹2,500, 18% above, from 22 Sep 2025 |
| Anything else, or no HSN              | No rate: the invoice is refused (`invoice_problem:hsn_rate_missing`)                             |

Branch invoices between GSTINs, the input tax a loss or a short transfer takes back (for a cost layer that kept no rate), our product's rate on a supplier's bill, and the bundle check that a piece's share of the set price falls under another rate read the same rule set by their own dates.

### Round off, and the last invoice of an order

Every tax invoice comes to a whole rupee. Its lines and delivery add up in paise; the difference to the whole rupee is its **Round off** row, posted to the Rounding off ledger.

An order placed under the whole-rupee rule ([Checkout](../business-flows/checkout.md#whole-rupees)) was paid as a whole rupee, so its invoices must come to that figure together:

- With one invoice, the invoice rounds the same lines the order rounded, and comes to the order's total.
- With several (an order that leaves from two shops), each invoice but the last rounds itself. The invoice that decides the order's last pieces comes to what the order's invoices must come to together, less the invoices before it. Its Round off row takes the difference, which is always under ₹1. Two shops at ₹100.49 each on an order paid as ₹201 are invoiced ₹100 and ₹101.
- "What the invoices must come to together" is the order money rule's `invoicesINR`: goods less coupons and left-out pieces, plus delivery, rounded to the rupee. `InvoicesService` reads it inside the invoice's own transaction.
- An invoice is never moved more than a rupee from its own rounding. When the figures it is given would ask for more (an order from before the rule, an older parcel invoice), it rounds itself.

An order placed before the rule is never closed this way: each of its invoices rounds itself, as before.

### Pieces and metres

Each line carries its unit of quantity code (UQC): `PCS` for products sold by the piece, `MTR` for fabric sold by the metre (the product's `soldBy`). The books keep metre quantities in whole tenths of a metre, so 2.5 m is stored as `25`; returns, credit notes and stock compare in those tenths. Documents convert at the edge with the core helpers `documentQuantity`, `documentQuantityText` and `documentUnitPrice`:

| Stored line                       | Printed and sent               |
| --------------------------------- | ------------------------------ |
| `quantity 25`, `unit MTR`, ₹1,050 | 2.5 m at ₹420 a metre, UQC MTR |
| `quantity 3`, `unit PCS`, ₹1,500  | 3 pc at ₹500 a piece, UQC PCS  |

This applies to the invoice print, credit and debit notes, the return note, and the e-invoice and e-way bill JSON (quantity in metres, unit price per metre). For an `MTR` line the rate band above is read on the price per metre.

Every invoice is marked `ratesPendingCa`, because the rates are not confirmed by the CA. The admin screens show it ("Rates wait for the CA" on the order's invoice card, and in the invoice's Checks); the printed copies don't carry it.

The place of supply is the invoice address's State. An order sent abroad is invoiced to its Indian invoice address: the billing address when it is in India, else the delivery address in India, else the Indian address staff added or the customer gave at checkout. With none of those, issuing is refused (`invoice_problem:invoice_address_needed`) rather than reporting an export. The same State as the seller's registration means CGST and SGST, split in half; another State means IGST. The order's delivery charge goes on its first invoice, taxed at the highest rate on that invoice. A split order's extra delivery charge goes on the invoice of the parcel sent separately (`extraDeliveryINR`, taxed with that parcel's goods at their highest rate); when that parcel has no new pieces to invoice, a [debit note](./returns-and-credit-notes.md#an-extra-charge-on-an-earlier-invoice) bills it, printed as a **supplementary invoice** on its own format (Settings › Document formats › Sales › Supplementary invoice) that names this invoice and its date.

A business buyer is billed by its name with its GSTIN printed; a business abroad gives its own tax ID instead (`taxId`), which is printed and carries no GST input credit.

When a line can't be invoiced, Shipped or Generate is refused with `invoice_problem:<problem>[:<sku>]`. The admin shows it in words:

| Problem               | Meaning                                                    |
| --------------------- | ---------------------------------------------------------- |
| `hsn_missing`         | The product has no HSN code                                |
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

## One invoice in several parcels: delivery challans

When the pieces of one tax invoice leave in more than one parcel (staff split the order into parcels, or a piece follows later), each parcel travels with a **delivery challan** (Rule 55) that names the invoice (Order to Invoice brief, pictures 17 and 23, approved 22 Dec 2026). One invoice in one parcel gets none; a two-place order has one invoice per place, and parcels are counted per invoice.

- **When**: in the parcel's own Shipped transaction (`AdminOrdersService.shipParcel`, from Mark shipped or Add another parcel), after its invoice is issued or tied to it. A parcel needs a challan for an invoice when it carries some of the invoice's pieces and either an earlier parcel already carried some, or pieces of the invoice remain after it (`ParcelChallansService.issue`).
- **Number**: from the `deliveryChallan` series (`DC/26-27/000001`) of the invoice's GSTIN, the place the parcel leaves from (counter `DC@<gstRegistrationId>`), dated the day the parcel left. Stock transfers and purchase returns take their challan numbers from the same counter (one DC series, owner 23 Dec 2026), so a DC number never repeats under one GSTIN in a financial year.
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

- **Order page › Tax invoice card:** each invoice with its number and day, **Print** and **Download** with the three copies or all three, **Email to buyer** (shown but switched off), and **Accounting** for people who may see the books.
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

Since 23 Dec 2026 an invoiced order that no parcel has taken is cancelled with Cancel and refund, which issues a "not sent" credit note for each invoice in the same transaction (kind `not_sent`): every piece and the delivery charge, with the pieces back in stock at the cost the invoice recorded. Pieces cancelled while they wait for a parcel get the same note without the delivery charge. The invoice itself stands; it is never edited or cancelled. See [Cancelling after the invoice](/business-flows/admin-ordering-and-zones#cancelling-after-the-invoice).

An order line is on one issued tax invoice only. The invoice step refuses a line that is already billed, and a unique key on issued invoices (order and line) is built by the release step "One tax invoice per order line" once no line is on two invoices; lines that are get listed for the accountant.

## Limitations

- The GST rates by HSN chapter are not confirmed by the CA; every invoice is marked `ratesPendingCa`.
- Email to buyer is shown switched off: print or download the invoice.
- The automatic e-way bill needs Part B from the courier booking, which isn't connected.
