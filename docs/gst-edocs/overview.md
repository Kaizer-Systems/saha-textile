---
title: E-invoice and e-way bill
description: The five paths for e-invoices (IRN and signed QR) and e-way bills, the settings that choose them, and how the order page uses them.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: e-invoice IRN signed QR e-way bill EWB IRP IRIS NIC GSP Masters India by hand portal Part B update vehicle extend validity cancel
source_of_truth:
    - packages/contracts/src/edocs.ts
    - packages/core-domain/src/edocs/edoc-rules.ts
    - packages/core-domain/src/invoicing/invoice-edoc.ts
    - packages/core-domain/src/invoicing/invoice-addresses.ts
    - packages/core-domain/src/edocs/ewb-actions.ts
    - packages/core-domain/src/ports/edocs.port.ts
    - packages/adapters-gst-edocs/src
    - apps/api/src/edocs
    - apps/admin/src/app/shared/ui/ewb-actions
    - apps/api/src/edocs/ewb-actions.controller.ts
    - docs/accounts/tax-invoices.md
---

# E-invoice and e-way bill

An e-invoice is a tax invoice registered with an Invoice Registration Portal (IRP). The IRP returns an IRN (64 hexadecimal characters, the SHA-256 of the supplier GSTIN, the financial year, the document type and number), an acknowledgement number and time, and a signed QR code. Printing those on the tax invoice is what makes it an e-invoice; there is no separate document.

An e-way bill (EWB) is a separate document for goods on the move: Part A describes the goods, Part B the transport.

This section is for developers who work on the e-document adapters and for the people who set the paths up and use them from the order page. This page describes the paths, their settings and the routes; the two pages below hold each path's own reference.

## Pages in this section

| Page                                                             | What it answers                                                                               |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| [Government e-invoice and e-way bill APIs](./government-apis.md) | How the direct adapters use NIC's e-invoice API, IRIS IRP and NIC's e-way bill API            |
| [Masters India provider](./provider-masters-india.md)            | How the provider path makes e-invoices and e-way bills through Masters India's plain-JSON API |

## Where each applies

| Document   | Applies to                                                                                                                                                                                      | Never                    |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| E-invoice  | Buyers with a GSTIN (B2B), exports and SEZ, from a GSTIN that the portal shows as enabled (aggregate turnover above the limit in force, in any year since GST's first)                          | Shoppers without a GSTIN |
| E-way bill | Goods above Rule 138's limit on the move (₹50,000; inter-State, and in West Bengal intra-State as well): shop parcels, business sales, stock transfers, goods sent to a tailor or an exhibition | Services-only documents  |

**Rule 138's limit** is law data, never a setting: RS-GST's `ewaybill_value_limit` in force on the movement's day (₹50,000 from 1 April 2018), or, for goods moving within one State, that State's own `ewaybill_value_limit_state` entry when the CA has entered one (read first). Core `eWayBillLimitOn` works it out and `EDocsService.eWayBillLimit(day, fromState, toState)` reads it for the order page (the ships-from location's State to the delivery State; Shipped waits for the number above the limit), Dispatch on a transfer and the Send stock pop-up. With no limit in force nothing waits for an e-way bill. Settings › E-invoice and e-way bill shows today's general limit; a figure typed there is kept but decides nothing, and nothing reads Order settings' `eWayBillThresholdINR`.

**Above the limit, never at it.** Rule 138(1) asks for an e-way bill for a consignment "of consignment value exceeding" the limit, so goods worth exactly ₹50,000 need none and goods worth ₹50,000.01 do. One function in core makes that comparison, `aboveEWayBillLimit`. The API answers with it for orders and transfers (`ewayBillNeeded`), and the admin loads the same function (`@saha-textile/core-domain/eway-limit`) for a transfer back that is not made yet.

**What the limit is compared with:**

- An order counts its goods at their prices with GST, before any coupon and without the delivery charge. It is judged whole, also when it goes in two parcels, less the pieces its stock-out notes left out.
- A stock transfer counts its cost on a delivery challan, and what its branch invoice comes to with its tax when it goes to another GSTIN (`transferConsignmentINR`).

Whether our own delivery charge counts, and whether the price after a coupon does, is open with the CA (round 4, Q1.17). Until it is answered neither changes the value.

**How old a document may be** is law data too: RS-GST's `ewaybill_generate_days` (version 2) in force on the document's own day: 180 days for documents from 1 January 2025. The day after the document's is the first day counted, so a document of 1 January can still get its e-way bill on 30 June and not on 1 July. Core `eWayBillProblems` refuses an older one `ewb_too_late`; with no entry in force it refuses none for its age.

An e-invoice-enabled supplier's B2B or export tax invoice gets its e-way bill only through the e-invoice system (with the IRN or later by IRN); the e-way bill API refuses it.

**When e-invoicing applies** comes from the law, never a fixed date or a free setting: on a document's day it applies when the company's confirmed PAN turnover (Settings › Company › Turnover by year, `GET`/`PUT /admin/company/turnover`) of any GST financial year before that day's is above RS-LIMITS' `einvoice_turnover` in force on the day (₹500 crore from October 2020 down to ₹5 crore from August 2023, each by its dates). When the date the portal enabled the GSTIN is recorded (`eInvoiceEnabledFrom`), e-invoices start on the later of the two; empty, the law alone decides. A document must reach the IRP within RS-GST's `einvoice_report_days` (30) when the turnover meets `einvoice_30_days_turnover` on its day (₹100 crore to March 2025, ₹10 crore from April 2025); an older one is refused `doc_date_too_old`. With no earlier year confirmed nobody can tell whether the law asks for one, so a document that would need an e-invoice is refused `einvoice_turnover_unconfirmed` instead of `einvoice_not_enabled`, in words that send the reader to that card. The same holds while a year since GST's first (RS-YEARS' `gst_financial_year_start`, 2017-18) is not confirmed and no confirmed one is above the limit: the refusal is `einvoice_turnover_incomplete`, and the card names the missing years (`missingYears`). Nothing else waits for the answer: the tax invoice is issued, the e-way bill is asked for and the order is shipped as when the answer is no. Settings › E-invoice and e-way bill states the limit in force today and GST's first year (`eInvoiceLimit`). Core `eInvoiceDuty` works it out; `EDocsService.eInvoiceDuty` and `eInvoiceEnabled` (an IRN is needed before Shipped) read it.

## The two addresses

`eDocBuyerOf` (core invoicing) gives both documents their addresses from the tax invoice, each one whole and never mixed from two:

| Block                          | Address                                                                                                           |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| The buyer (`BuyerDtls`)        | The one the invoice is made out to (`billedTo`). For a parcel sent abroad that is the buyer's Indian address.     |
| Ship to (`ShipDtls`, `shipTo`) | The parcel's own address when it is another place in India (`shippedTo`). Left out for the same place, or abroad. |

With a Ship to, an e-way bill is a bill-to and ship-to movement (`transactionType` 2): it names the State billed to, and moves to the parcel's. Whoever receives the parcel is sent as `URP`, because an order asks for no GST number of theirs. The tax and the place of supply come from the invoice and are the same with and without a Ship to.

The seller's own block is what the printed invoice shows: the name, GSTIN and address kept for the invoice (`DocumentFormatsService.detailsOf`). When those can't be read whole, nothing is sent and the refusal is `documents_unavailable` (`503`), because what a portal holds can't be changed there.

An invoice from before it kept its addresses takes them from its order, by the invoice's own rule, and only when the address found is in the State the invoice was made for. Otherwise nothing is sent and the refusal is `billed_address_unknown`. An address without a six-digit PIN or a State is refused before sending, by its own name: `billed_address_pin`, `billed_address_state`, `delivery_address_pin`, `delivery_address_state`.

## Five paths, one set of buttons

Settings › E-invoice and e-way bill chooses a path per document for the business's GSTIN. The order page shows **Generate e-invoice** and **Generate e-way bill** in every path; once done, they turn into the printed result.

| Path     | Document   | How it works                                                                                                                                                                                                                                                                                                             | Cost |
| -------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- |
| By hand  | Both       | Generate opens a popup. E-invoice: the portal upload file (INV-01 JSON), then the portal's signed file is uploaded back, or the IRN and acknowledgement number are typed and its date picked (no QR then). E-way bill: the details to type on the portal, then the number (12 or 14 digits), dates and the portal's PDF. | Free |
| Direct   | E-invoice  | `IrpDirectEInvoiceGateway`: an IRP that speaks NIC's API (IRIS IRP 6 on its free plan; NIC from ₹100 crore turnover).                                                                                                                                                                                                    | Free |
| Provider | E-invoice  | `MastersIndiaEInvoiceGateway`: a GST Suvidha Provider.                                                                                                                                                                                                                                                                   | Paid |
| Direct   | E-way bill | `EwbDirectGateway`: NIC's e-way bill API (about 10,000 e-way bills a month per GSTIN, up to 3 whitelisted Indian addresses).                                                                                                                                                                                             | Free |
| Provider | E-way bill | `MastersIndiaEWayBillGateway`.                                                                                                                                                                                                                                                                                           | Paid |

An automatic path can be chosen only after its keys pass **Test**. The page says each refusal in words by its code (`edoc_path_needs_tested_keys:<path>`, `edoc_keys_incomplete`, `edoc_keys_key_missing`, `edoc_keys_needed`, `edoc_shop_gstin_needed`); settings somebody else saved meanwhile are a 409 `edoc_settings_changed`, and nothing is written over them. When it doesn't answer (`EDocUnavailableError`), Generate opens the by-hand popup and the activity log records why. A duplicate IRN (error 2150) is answered by fetching the existing IRN by document details.

On an order, **Generate e-way bill** opens the by-hand popup in every path. Part B needs the transport details of a courier booking, and no booking sends them, so an automatic path is not called and the activity log records `part_b_needed`. The automatic e-way bill paths work for [Update vehicle, Extend and Cancel](#after-an-e-way-bill-is-made).

## Keys

Keys are entered in Settings and sealed with AES-256-GCM under the server key `EDOC_KEYS_KEY` in the `edocKeys` collection; they are never returned, shown again or logged. The form names the keys it was opened on by the time they were saved (`savedAt`), and keys somebody else saved meanwhile are kept: the older form is refused with `stale_revision`. Without `EDOC_KEYS_KEY` only the by-hand path is offered. Every API copy uses one sign-in per path and GSTIN, kept sealed under the same key in `edocSessions` and made by one copy at a time under a lease; a token the system refused is never used again ([Government APIs](./government-apis.md)).

| Path              | Needs                                                                                                                                                                                                     |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Direct e-invoice  | API user name and password made on the IRP for API use (its own email), client ID and secret, the IRP's public key (PEM), the IRP's base address, 1–4 whitelisted Indian addresses, a sandbox test report |
| Direct e-way bill | Same, on the e-way bill portal under Registration › API                                                                                                                                                   |
| Provider          | The provider's user, password, client ID and secret, and an API user made on the government portal "for GSP"                                                                                              |

## Data

| Collection     | Holds                                                                                                                                                                                         |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `edocSettings` | One per GSTIN: the path per document, e-invoice enabled-from date, the e-way bill figure (kept, never read: Rule 138's limit is RS-GST data), and each path's key summary (never the secrets) |
| `eDocuments`   | One per IRN or e-way bill: document, buyer, value, IRN, acknowledgement, signed QR, e-way bill number, validity, Part B, how made, cancellation. One active record of a kind per document     |
| `edocCalls`    | The activity log: time, GSTIN, path, action, document, result, code and message                                                                                                               |
| `edocKeys`     | The sealed secrets of each automatic path                                                                                                                                                     |
| `edocSessions` | The sealed sign-in every API copy shares, one per path and account                                                                                                                            |

## API

| Method | Path                                                     | Permission       |
| ------ | -------------------------------------------------------- | ---------------- |
| GET    | `/admin/edocs/settings`                                  | `setting.index`  |
| PUT    | `/admin/edocs/settings`                                  | `edocs.settings` |
| PUT    | `/admin/edocs/keys`                                      | `edocs.settings` |
| DELETE | `/admin/edocs/keys/:path`                                | `edocs.settings` |
| POST   | `/admin/edocs/keys/:path/test`                           | `edocs.settings` |
| GET    | `/admin/edocs/documents?kind=eInvoice\|eWayBill`         | `order.index`    |
| GET    | `/admin/edocs/activity`                                  | `edocs.settings` |
| GET    | `/admin/edocs/e-way-bills/actions?orderId=\|transferId=` | `order.index`    |
| GET    | `/admin/edocs/e-way-bills/ending`                        | `order.index`    |
| POST   | `/admin/edocs/:id/e-way-bill/part-b`                     | `edocs.generate` |
| POST   | `/admin/edocs/:id/e-way-bill/extend`                     | `edocs.generate` |
| POST   | `/admin/edocs/:id/e-way-bill/cancel`                     | `edocs.cancel`   |

The two lists (`documents` and `e-way-bills/ending`) cover every location and open only for people who have every location. The actions of one order's or transfer's bill open when the person may see that order or transfer, and Update vehicle, Extend and Cancel need the person to work at the e-document's location (`403 location_out_of_scope`; [the place guard](../backend/security-and-identity.md)). The settings, keys and activity log belong to the whole company.

The order page uses its own endpoints: `POST /admin/orders/:id/e-invoice/raise` and `/e-way-bill/raise` go through `EDocsOrderBridge`, and `PUT /admin/orders/:id/e-invoice` and `/e-way-bill` record what was entered by hand.

Raise answers in one of three ways. The last two name the tax invoice that details typed by hand are recorded against:

| `outcome`      | Meaning                                           | The order page                                                |
| -------------- | ------------------------------------------------- | ------------------------------------------------------------- |
| `raised`       | The document is made and recorded.                | Shows it.                                                     |
| `notConnected` | No automatic path answered.                       | Opens the by-hand pop-up, with the reason when there is one.  |
| `refused`      | Our own check or the government's system said no. | Says why, and opens the by-hand pop-up with the reason in it. |

`notConnected` carries a `why` when the GSTIN has a connection and it could not be used this time (AE7). The by-hand pop-up says it in words (`ord_edoc_why_…`), and the activity log keeps the same code:

| `why`                 | Meaning                                                                                                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `unreachable`         | The e-invoice system did not answer. Generate again later: an IRN it had registered is fetched then.                         |
| `duplicate_not_found` | The system already has the invoice, and its IRN could not be fetched.                                                        |
| `part_b_needed`       | An e-way bill's vehicle or transport document comes from the courier booking, so the connection can't make it from the page. |
| `invoice_not_issued`  | The order has no tax invoice yet, so nothing was sent.                                                                       |

Without a `why` there is no connection for the GSTIN, and the pop-up says so.

A refusal's `message` is the government's own code and sentence (`2150: Duplicate IRN`), shown as it is. When our own check stopped the invoice before anything was sent, it is the codes of what was found (`hsn_digits, doc_date_too_old`, from `eInvoiceProblems` in core); `edocRefusal` in the admin puts them in words.

The order page's **Connected** label for each document comes from `EDocsOrderBridge`. Each API copy loads it at start (the `edocs-status` start-up task). A change in Settings › E-invoice (paths, keys, a test) loads it again in that copy and raises the change record `edocs-status`, so every other copy loads it again within moments. A copy that missed every signal loads the label again on the first read after 60 seconds (`EDOCS_STATUS_MAX_AGE_MS`). Raise always checks the path itself, so the document is right whatever the label said.

An order that goes from two locations has a tax invoice for each, and each needs its own IRN. An IRN raised or typed by hand is recorded against the order's first issued invoice with no active IRN, so Generate is pressed once for each invoice; when every invoice has one, an IRN entered again replaces the one of the invoice waiting for its parcel. While an issued invoice of a business order that needs e-invoices has no active IRN, the order does not move to Shipped. An e-way bill is recorded against the invoice waiting for its parcel, else the latest.

With tax invoices switched on, Generate on a packed order issues the order's tax invoice first, and the e-document is recorded against it. An automatic e-invoice sends that invoice as it is; see [Tax invoices](../accounts/tax-invoices.md).

## After an e-way bill is made

Three actions change an active e-way bill: **Update vehicle** (Part B), **Extend** and **Cancel**. The shared `app-ewb-actions` component shows them under an order's or transfer's e-way bill, each greyed with its reason when it can't be used now. `eWayBillActionsAt` in core decides what is open, on the server's clock in India time:

| Action         | Open                                                                                 | Closed reason                                      |
| -------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------- |
| Update vehicle | While the bill is active and its validity hasn't ended                               | `ended`, `cancelled`                               |
| Extend         | From 8 hours before "valid until" to 8 hours after, and within 360 days of making it | `tooEarly`, `tooLate`, `past360Days`, `noValidity` |
| Cancel         | Within 24 hours of making it                                                         | `past24Hours`, `noValidity`                        |

Update vehicle and Extend need `edocs.generate`, Cancel needs `edocs.cancel`; without them the reason is `notPermitted`.

**Connected or by hand.** When the GSTIN's e-way bill path is automatic and tested, each pop-up sends the call (`VEHEWB`, `EXTENDVALIDITY`, `CANEWB`, or the provider's equivalents) and saves the answer. On the by-hand path the pop-up lists the portal steps, then saves what the portal shows: the new valid-until, picked from the calendar with its hour and minute, and, optionally, the portal's PDF (kept as `portalPdfId`; **Print e-way bill** opens it). A connection that doesn't answer returns `edoc_unavailable`, and the pop-up turns into the by-hand one with what was typed kept. A refusal from the system is shown in its own words (`ewb_refused:<message>`). When the courier is the bill's transporter and the system lets only the courier change Part B, the by-hand pop-up records what the courier did.

**The new end.** After Update vehicle it lies after the bill's making; after Extend it lies past the end the bill has, whose last minute counts in full. The API refuses any other with `date_before_event` (`refuseValidity` in `EWayBillActionsService`), and the end the bill already has, sent back with a new vehicle, passes.

**Rail, air and ship** need the transport document number and date instead of a vehicle number (the date is the one on the carrier's paper, picked from the calendar and never after today: `date_after_today`); a road vehicle needs its number (letters and digits, spaces and hyphens dropped). On Extend, goods held in transit (on the road, in a warehouse, other) send no vehicle.

**The State boxes.** Update vehicle's from-State and Extend's State start at the State the goods left from: the State of the GSTIN the bill was made under, which is the dispatching location's (an order's bill is made under its invoice location's registration, a transfer's under the sending location's, and a location falls only under a registration of its own State). Before the bill is read they start empty; no State is assumed.

**Two actions at one moment.** An action writes only its own fields on the bill (`EDocRepository.change`), however long the e-way bill system took to answer: a new vehicle keeps an extension saved meanwhile, and the other way round. A bill cancelled meanwhile stays cancelled, and the later action is refused as closed (`cancelled`).

**Keeping copies in step.** Every change writes a row in the activity log, refusals included. `EDocsService.eWayBillChanged` then tells each listener: the order keeps its own copy of the number, validity and vehicle, and a transfer keeps its number and vehicle. A cancelled bill clears the copy, so an order still to ship needs a new e-way bill before Shipped. The bill's record and the copy are saved in one transaction, and so are a number typed on an order or transfer and its record. When a call was answered by the system and that transaction can't be saved, neither changes; the activity log keeps the answer, and the change is then saved by hand.

**Transfers.** The e-way bill number typed at packing becomes a record when the goods leave: against the branch invoice (another GSTIN) or the delivery challan (same GSTIN), with the vehicle as Part B when it reads as a registration number. The portal's two dates are picked beside the number, to the minute, its "Generated date" as **E-way bill made on** and its "Valid upto" as **Valid until**, and its PDF can be added there too. The record takes them as its making time, validity and portal PDF, so Extend's 8-hour window, Cancel's 24 hours and Print e-way bill work from the portal's own times. A transfer packed without the dates has dispatch as its making time and no validity until Update vehicle by hand saves the portal's. If a transfer's bill is cancelled while the goods are still on the way, the transfer page takes the replacement with **Enter the new e-way bill**, in the same fields, and keeps it as a record the same way.

**The E-way bills list** warns about each bill ending within a day, or ended less than 8 hours ago, whose goods are still on their way (the order isn't delivered, not delivered or cancelled, the transfer isn't received). Each warning's **Extend** opens the same pop-up.

Cancelling an e-invoice isn't offered: it would cancel its tax invoice too.

## Printing

An invoice with an IRN prints the e-invoice band at the foot of every page: the signed QR (about 31 mm), the IRN, the acknowledgement number and date, and the e-way bill number. The renderer's `footerHtml` carries it (Chromium's footer template). The band says the invoice is signed by the IRP, which only the signed QR shows (rule 48(4)), so it prints only when the signed QR prints with it: an IRN typed without the signed file, or a format that leaves the QR out, prints no band, and the IRN and acknowledgement stay facts in the e-invoice block of the page. The to-do ("QR pending") shows only on the admin's e-invoice card, never on the copy the buyer gets. Invoices without an IRN keep their usual foot.

Copies follow CGST Rule 48: Original for recipient, Duplicate for transporter, Triplicate for supplier.

## Time limits

| Rule                               | Limit                                                                                                                        |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Cancel an IRN                      | Within 24 hours, and only with no active e-way bill on it                                                                    |
| Cancel an e-way bill               | Within 24 hours, by its generator                                                                                            |
| Extend an e-way bill               | From 8 hours before to 8 hours after it ends, up to 360 days from generation                                                 |
| E-way bill after the document date | Within 180 days                                                                                                              |
| E-way bill validity                | One day per 200 km (20 km for over-dimensional cargo); each day ends at midnight, the first at the midnight after generation |
| Report an e-invoice                | Within 30 days of the document date from ₹10 crore turnover                                                                  |

## Where to go next

- [Tax invoices](../accounts/tax-invoices.md): the invoice an IRN is registered for, and how it prints.
- [Order fulfilment](../business-flows/order-fulfilment.md): where the e-documents sit between the tax invoice and the parcel.
- [Stock transfers](../accounts/transfers.md): the delivery challan and the e-way bill of goods moved between locations.
- [GST returns](../accounts/gst-returns.md): the returns each GSTIN's invoices are reported in.
- [Pack, invoice and ship an order](../guides/pack-invoice-and-ship-an-order.md): the buttons, step by step.
