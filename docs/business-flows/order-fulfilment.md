---
title: Order fulfilment
description: The path of a paid order to a delivered parcel, covering where it goes from, kept stock, the stock-out note and its check, the tax invoice made from the note, pieces left out and the money held for them, parcels and split shipments, delivery challans, the supplementary invoice for an extra delivery charge, whole rupees, cancelling, and the refusals each step can give.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: fulfilment stock-out note check pieces good can't go left out swap spare make the tax invoice packed parcel split shipment delivery challan supplementary invoice debit note extra delivery round off whole rupees held money cancel and refund credit note not sent order_status_changed parcel_status_changed stale tab waiting to ship kept stock reserved
source_of_truth:
    - packages/contracts/src/stock-out-notes.ts
    - packages/contracts/src/order.ts
    - packages/contracts/src/order-admin.ts
    - packages/core-domain/src/orders/status-machine.ts
    - packages/core-domain/src/orders/stock-out-notes.ts
    - packages/core-domain/src/orders/order-money.ts
    - packages/core-domain/src/orders/shipments.ts
    - packages/core-domain/src/orders/parcel-challans.ts
    - packages/core-domain/src/orders/line-trail.ts
    - packages/core-domain/src/orders/whole-rupees.ts
    - packages/core-domain/src/orders/shipped-on.ts
    - packages/core-domain/src/orders/account-hold.ts
    - apps/api/src/stock-out-notes
    - apps/api/src/invoicing/invoices.service.ts
    - apps/api/src/admin-orders/admin-orders.service.ts
    - apps/api/src/admin-orders/order-stock.ts
    - apps/api/src/admin-orders/piece-holds.ts
    - apps/api/src/admin-orders/parcel-challans.service.ts
    - apps/api/src/admin-orders/order-moved.ts
    - apps/api/src/returns/refund-vouchers.controller.ts
    - apps/admin/src/app/features/order/details/order-stock-out-notes.ts
    - apps/admin/src/app/features/order/details/order-make-invoice.ts
    - apps/admin/src/app/features/order/details/order-status-popup.ts
---

# Order fulfilment

Fulfilment is what happens between an order being paid and its last parcel being delivered. The order gets the place it goes from, its pieces are taken off the shelf and checked on a stock-out note, the good pieces go on a tax invoice, a parcel leaves, and the parcel is delivered. Every step is a request to the API, which checks it against the rules in `packages/core-domain/src/orders` and saves it in one transaction. This page is for the developer who changes a step and for the person who needs to know what a step does.

The steps a person presses, with the screens, are in [Pack, invoice and ship an order](../guides/pack-invoice-and-ship-an-order.md). The order page's cards are in [Orders list and order page](../admin/orders-list-and-order-page.md).

## The words

| Word                  | Meaning                                                                                                                                                          |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Place                 | A location an order goes from. An order goes from one place, or from two as a split order. See [Order routing](../admin/order-routing.md).                       |
| Kept piece            | A piece counted in `stock.reserved` for an order: it is still on the shelf and no one else can buy it.                                                           |
| Stock-out note        | The list of an order's pieces at one place, checked piece by piece before the invoice. Numbered `SN/26-27/000001` from its own series; it is not a GST document. |
| Good, Can't go        | The two marks a piece gets on its note. A piece that can't go has a reason.                                                                                      |
| Left out              | A piece that can't go and is not replaced. It stays on its order line and is never invoiced or sent.                                                             |
| Swapped               | A piece that can't go and is replaced by another one of the same item from the place's free stock.                                                               |
| Decided line          | A line whose pieces are all on a tax invoice or all left out. Nothing more is checked, moved or invoiced for it.                                                 |
| Held money            | Money the buyer paid for left-out pieces. It stays theirs until it is given back or used on another order. In the books it stays their advance.                  |
| Parcel                | One shipment of the order (`shipments`), numbered off the order number: `ST-2611-482190/P1`.                                                                     |
| Delivery challan      | The paper a parcel travels with when it carries only part of a tax invoice. Numbered `DC/…` from the invoice's GST registration.                                 |
| Supplementary invoice | A debit note (`DN/…`) that bills a split's extra delivery charge against a tax invoice already issued.                                                           |

## The statuses

An order has one status. The status machine (`status-machine.ts`) lists what may follow each.

| Status             | Meaning                                                                                      | Reached by                                                                                                                              | May move to                         |
| ------------------ | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `open`             | An open order: pieces are collected over time.                                               | Create order with **Keep the order open**.                                                                                              | Awaiting payment, Placed, Cancelled |
| `awaiting_payment` | Saved and waiting for its money.                                                             | Pay on the shop, or Create order with a payment link or a bank transfer that has not arrived.                                           | Placed, Cancelled                   |
| `placed`           | Paid, on account or due on delivery.                                                         | The payment, or Create order with a payment that settles it.                                                                            | Processing, Cancelled               |
| `processing`       | Its pieces are being checked.                                                                | The first print or mark of a stock-out note; or the status menu.                                                                        | Packed, Cancelled                   |
| `packed`           | Every piece is on a tax invoice or left out.                                                 | The last stock-out note decided, with at least one tax invoice. Never the status menu while a piece is undecided.                       | Shipped, Cancelled                  |
| `shipped`          | The first parcel has left.                                                                   | **Shipped** on the status menu, with the courier and tracking number.                                                                   | Out for delivery, Delivered         |
| `out_for_delivery` | A connected courier reports the parcel out for delivery.                                     | A courier's message.                                                                                                                    | Delivered                           |
| `delivered`        | Every piece has shipped, no parcel is on its way, and at least one parcel reached the buyer. | **Delivered** on the status menu or on the last parcel; or the last parcel on its way coming back or being lost beside a delivered one. | None                                |
| `not_delivered`    | Every piece has shipped and no parcel reached the buyer: each came back or was lost.         | Never chosen: the last parcel marked come back or lost.                                                                                 | None                                |
| `cancelled`        | Cancelled.                                                                                   | The status menu, or **Cancel and refund**.                                                                                              | None                                |

A step the order cannot take is listed greyed with its reason (`StatusBlockReason`):

| Reason                      | The step waits because                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `notPaid`                   | Placed needs the order paid, on account or due on delivery.                                                        |
| `closeOpenOrderFirst`       | An open order with no line cannot be placed.                                                                       |
| `giftCardsOnly`             | The order holds only gift cards, so it has nothing to check or pack. It is Delivered when its last card has gone.  |
| `addInvoiceAddressFirst`    | Packed needs the Indian invoice address on an order that needs one.                                                |
| `invoiceFirst`              | Tax invoices are on and a piece is neither on a tax invoice nor left out: Packed comes from the stock-out notes.   |
| `taxInvoicesOff`            | The Tax invoices feature is off and a piece is neither on a tax invoice nor left out. Packed waits for the switch. |
| `packListIncomplete`        | A piece is unticked on the Pack list the API still keeps. The running API never gives this reason: see below.      |
| `disputeOpen`               | A payment dispute or chargeback is open on the order: neither Packed nor Shipped until it ends or staff let it go. |
| `disputeLost`               | A dispute was lost and money is waited for again: neither Packed nor Shipped until the order is paid.              |
| `packFirst`, `shipFirst`    | The order has to be Packed before Shipped, and Shipped before Delivered.                                           |
| `eDocumentsMissing`         | Shipped needs the e-invoice IRN or the e-way bill number.                                                          |
| `onlyFromCourier`           | Out for delivery is set only by a connected courier.                                                               |
| `piecesNotShipped`          | Delivered waits while pieces are in no parcel.                                                                     |
| `parcelsNotDelivered`       | Delivered as a whole waits while more than one parcel is on its way: mark each parcel.                             |
| `cancelNeedsCreditNote`     | A tax invoice stands: the cancel goes through Cancel and refund, which makes its credit note.                      |
| `readyPastPacked`           | Ready pieces of a Packed order with no tax invoice cannot be cancelled.                                            |
| `madeToOrderPastProcessing` | Made-to-order pieces cannot be cancelled once the order is Processing.                                             |
| `alreadyShipped`            | A shipped order is never cancelled as a whole.                                                                     |

## Step 1: the order gets its place and keeps its pieces

When an order is saved, [order routing](../admin/order-routing.md) gives it one place, two places, or none (**Not assigned**: a manager chooses). Its pieces are then kept.

- **Kept stock.** An item counts the pieces kept for orders in `stock.reserved`. Free to sell is on hand, less held pieces, less kept pieces. An order made in the admin keeps its pieces from the moment it is saved, paid or not. A shop order keeps its pieces for 15 minutes from Pay, and for good once it is paid.
- **Where.** Each piece is kept at the place its line goes from, and only while that place itself holds it free, so the website and an admin order cannot both take a place's last piece. An order that is Not assigned keeps its pieces at the default stock location.
- **Made-to-order lines** keep no stock. A line is made to order when its product was at checkout; the order line keeps `madeToOrder` as sold.
- **Every move is a stock ledger row** with the order's number: `reservation` when kept, `reservation_released` when let go of, `order_placed` when sold.
- **Let go of where it was kept.** A cancel, a removed line and Assign location read the order's own stock ledger rows and release each piece at the location that kept it, whatever the default stock location is by then. A piece the ledger does not account for is released at the ships-from location, else the default.

## Step 2: the stock-out note

The order page shows one stock-out note for each place a paid order goes from. A note is made the first time someone who works at one of the order's places opens the page while the order is Placed or Processing. A person who can only look reads the notes as they stand and makes nothing. An order that is Not assigned has no note until it is given a place. A counter sale has no note.

While the day the customer asked to wait for is still ahead, the note says so before anything is checked, because its check makes the tax invoice; it can be checked all the same ([Ship on or after](../admin/orders-list-and-order-page.md#ship-on-or-after)).

### What a note lists

Every physical line that goes from the note's place and is not decided: products, a set's pieces, free items and extras. A set's own line is not a piece.

- One row for each piece, so each saree is checked on its own. Row ids are the line id and the piece's number (`<lineId>~1`), so a note built twice has the same rows.
- Cloth sold by the metre is one row: its whole cut, counted in tenths of a metre.
- A made-to-order or stitched piece has its row too. Unchecked it reads **Being made**; it is marked Good when it is ready.

The note follows the order. When the order stops going from a place, that place's open note is cancelled. Lines added or moved to a place get their rows. Marks already made stay, matched by row id.

### Checking a piece

Staff print the note (`GET …/stock-out-notes/:noteId/pdf`) or mark the first piece. Either moves a Placed order to Processing. The note keeps who printed it first and when, and the order's History shows it. Then each piece is taken off the shelf and marked (`PUT …/rows/:rowId`).

| Mark         | Needs                                                                                                                                                                                               |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Good**     | Nothing more.                                                                                                                                                                                       |
| **Can't go** | **What is wrong**: Damaged or torn, Stained, Missing from the shelf, Not the item ordered, or Other with a note. Up to six photos. **What happens**: Leave it out, or Send another one of the same. |

**Send another one of the same** is offered only while the place holds a free spare of the same item ("2 more here"). The server checks the spare when the piece is marked and again inside the invoice's transaction. A made-to-order piece has no spare.

A mark is saved over the note's revision. The screen sends its saves one after another, each with the newest revision it holds. The note shows "3 of 3 checked: 2 good, 1 can't go."

### What happens to a piece that can't go

| Reason                                       | Its stock                              |
| -------------------------------------------- | -------------------------------------- |
| Damaged or torn, Stained                     | Held at the place as damaged.          |
| Missing from the shelf, Not the item ordered | Held at the place as missing.          |
| Other                                        | Held at the place for a quality check. |

A left-out piece is let go of by the order first, then held where it is, with the note's number and the reason. A swapped piece's bad twin is held out of the place's own free stock. The holds are made when the note is decided (step 3), or when the order is cancelled while the note is open, so a piece marked damaged never goes back on sale with the rest.

## Step 3: the tax invoice from the note

**Make the tax invoice** opens once every row is Good, or Can't go with its reason (`noteReady`). The pop-up shows the pieces with their money ("Left out" for a piece that can't go), delivery, the invoice total, what the buyer paid and the money left. It needs **Make the tax invoice** (`order.invoice`) and the person must work at the note's place.

`POST …/stock-out-notes/:noteId/invoice` does all of this in one transaction:

1. Reads the order, and refuses unless it is Placed, Processing or Packed, or while a [payment dispute holds it](./wallet-and-disputes.md#payment-disputes-and-chargebacks).
2. Checks again that every swap still has a free spare.
3. Holds the pieces that can't go (step 2's table).
4. Takes the good pieces out of stock, costed from the oldest cost layers, on the invoice's day. They are sold and waiting to ship. A made-to-order piece marked Good is billed with them and moves no stock.
5. Writes on each line what became of its pieces (`leftOut`, `swapped`: quantity, reason, comment, photos, the note's number, when and who) and the cost per piece the invoice books.
6. Gives the promotional gift card share of the left-out pieces back to its cards.
7. Issues the place's tax invoice for the good pieces only: from that place's GST registration, numbered `TI/…`, dated the day it is made, posted to the books. The delivery charge goes on the order's first invoice.
8. Marks the note **invoiced** with the invoice's id, and adds the checks and the invoice to the order's History.
9. Sets the status: Processing while another place's note is open; **Packed** once no note is open and a tax invoice stands.
10. Works out the held money and the order's summary again, and saves the order over its revision.

One tax invoice is made for each place, and a line is invoiced once. How an invoice is built, numbered and posted is in [Tax invoices](../accounts/tax-invoices.md).

### A note with nothing to invoice

When every piece at a place can't go and none is swapped, the note cannot become an invoice. **Close the note: nothing can go** (`POST …/stock-out-notes/:noteId/close`) leaves the pieces out, holds them as marked and closes the note. An order with another place's invoice becomes Packed and holds the money for the left-out pieces. When no place has anything to send, the order stays as it is, holds nothing, and is cancelled with **Cancel and refund**, which gives everything back.

### Money for pieces left out

Once every note is decided, money paid for left-out pieces is **held for the buyer** (`order.moneyLeft`). The amount is the order money rule's figure (`orderMoney` in `order-money.ts`), worked out again in the same transaction as every event that moves the order's money. It is never "paid less invoiced".

The pop-up asks what happens to it: **Hold it** until the buyer decides, refund it the way they paid, add it to their wallet, refund it by bank transfer, or use it for a different item. Held money then leaves in one of four ways.

| Way                         | How                                                                                                                                       |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| The way it was paid         | `POST /admin/orders/:id/money-left/refund`: one refund voucher for each payment that gets money back, each payment its share.             |
| The buyer's wallet          | The same route, to the wallet. Needs the buyer to have an account.                                                                        |
| Bank transfer               | The same route, by bank.                                                                                                                  |
| **Use it for another item** | Opens Create order for the buyer with the money counted first, as a payment of its own (`heldMoney`). Needs an account, and Create order. |

Giving it back needs **See orders** and **Give money back** (`order.index`, `refund.action`). Held money cannot be counted against what a business buyer owes on unpaid invoices. It shows on the order's **Held** card, on the customer's or business's page, and on the Worklist's Orders tab (for people with `order.index` and `refund.action`, from the places they work at), each worked out from the orders at every read.

A new order made with held money may go in the first order's parcel, with no delivery charge of its own, only while that order still has pieces in no parcel and both go to the same delivery address. The server decides this (`sameParcelPossible`); the screen only offers the tick.

### Nothing is lost from an order

A left-out piece never disappears from its order. The line keeps its quantity; `lineTrail` works the rows out at each read:

- a line with some pieces left out is two rows: the pieces that go ("2 of 3 ordered") and the pieces left out, crossed out, with the reason;
- a line left out whole is one crossed-out row;
- the left-out row takes its share of the line total rounded to the paisa and the other row takes the rest, so the two add up to the line exactly;
- a row on an issued tax invoice whose order has no parcel reads **Waiting to ship**.

The admin's order page and the buyer's order page on the website read the same rows (`lineTrail` on `GET /admin/orders/:id`, `lines[].trail` on `GET /orders/mine/:orderNumber`). The buyer sees the reason in a few plain words (damaged, stained, not available); the staff comment, the photos and the note's number stay in the admin. The buyer's page also has a "Your money" card that says what was paid, what the invoice is, and where the rest went: to another of their orders, to their wallet, refunded, or still held for them.

Every tax invoice in force is listed on the buyer's order page with a Download link; an order from two places has two. `GET /orders/mine/:orderNumber/invoices/:invoiceId/pdf` takes a storefront session only, checks that the order is the signed-in shopper's own and that the invoice is one of that order's invoices in force, and answers "not found" otherwise. It prints the "original for recipient" copy through the same step the admin's print uses.

## Step 4: parcels

**Shipped** on the status menu sends the first parcel (`POST /admin/orders/:id/status` with `shipped`). It needs the courier, the tracking number and the day the parcel left, and **Parcels** (`order.ship`).

- **One parcel is the default**: every piece still waiting goes in it.
- **A split shipment**: lower a line's number in the pop-up and those pieces wait for a later parcel. **Send another parcel** (`POST /admin/orders/:id/parcels`) sends pieces still at the shop once the order has shipped.
- **Only invoiced pieces leave.** A piece on a stock-out note that has not become an invoice is refused (`parcel_needs_invoice`). A piece already on its note's tax invoice was sold there, so the parcel neither sells nor invoices it: the invoice is tied to the parcel.
- **Left-out pieces never ship.** A parcel counts each line without them, and a line left out whole is in no parcel. The order ships, is delivered and closes without it.
- **The person works at the place.** A parcel takes pieces only from locations the person works at.
- **A parcel abroad** while export is on needs its shipping bill and port code (`export_details_needed`).

Each parcel keeps its own courier, tracking number and link, and moves through its own statuses: Shipped, Out for delivery, Delivered (`POST …/parcels/:shipmentId/status`). A parcel only moves forward. The courier details can be corrected on any parcel that is still on its way.

The order keeps one status, worked out from its parcels by one rule (`orderStatusFromParcels` in `shipments.ts`). It becomes **Delivered** by itself when every piece that was not left out has shipped, no parcel is on its way and at least one parcel reached the buyer. Marking the order Delivered as a whole delivers the one parcel still on its way; with more than one on its way, each is marked on its own. A parcel that came back or was lost is not on its way: it is never delivered by that step, and it does not hold the order open. The orders list has **Part shipped** and **Part delivered** filters, read from `order.parcelState`. Each parcel has its own return window ([Returns and credit notes](../accounts/returns-and-credit-notes.md)).

### How a parcel ends

A parcel ends in one of three ways, and its status says which.

| Parcel status | Meaning                                                         | Set by                                                                                               |
| ------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `delivered`   | It reached the buyer.                                           | **Delivered** on the parcel or on the order, or a courier's message.                                 |
| `returned`    | It came back to us undelivered.                                 | **Returned to us: make the credit note** (`POST /admin/orders/:id/parcels/:shipmentId/undelivered`). |
| `lost`        | The courier lost it, or damaged it before it reached the buyer. | The lost-parcel step (`POST /admin/orders/:id/parcels/:shipmentId/lost`).                            |

- **The mark and the credit note are one step.** The parcel is marked in the transaction that drafts its credit note, by a save that lands only while the parcel is still on its way (`saveIfStatus`). Two presses, or two API copies, end a parcel once and make one draft.
- **The order follows its parcels.** One parcel lost and one delivered is a Delivered order with a lost parcel. Only an order none of whose parcels reached the buyer reads **Not delivered** (`not_delivered`). An order with pieces still at the shop, or a parcel still on its way, stays Shipped.
- **An ended parcel moves nowhere.** Every step and every courier correction is refused for a parcel that came back or was lost (`parcel_ended`), Delivered included. A parcel that ended one way is not credited the other way (`credit_note_parcel_ended_otherwise`).
- **A parcel the buyer received damaged stays Delivered.** Its credit note is made by the same lost-parcel step with the cause "damaged"; "lost" is refused for a delivered parcel (`credit_note_parcel_delivered_not_lost`).
- **Not delivered sends no message of its own.** The buyer hears of the money with the credit note's refund.

#### A parcel marked by mistake

A courier's wrong scan, or a wrong press, is put right with **Set back to Shipped** on the parcel's row (`POST /admin/orders/:id/parcels/:shipmentId/back-on-way`, **Parcels** `order.ship`). It asks for a reason.

- The parcel reads Shipped again; its delivery day and proof are taken off. What it was marked as, by whom, when and why stays on the parcel (`corrections`) and in the order's History.
- The order's status is worked out again: a Delivered or Not delivered order with a parcel back on its way reads Shipped.
- It is refused while a credit note made for the parcel still stands (`parcel_has_credit_note`) or a return of its pieces does (`parcel_has_return`). That document is undone first, on its own page (a credit note is cancelled, or undone with a debit note once its month is filed), so no money or stock rests on a parcel that is travelling again.
- It is refused for a parcel that is on its way already (`parcel_on_its_way`).

### The day a parcel left

**Shipped on** and **Delivered on** are picked in the calendar, which offers only the days that can be true ([Date rules](../admin/date-rules.md)). The shipped day is never before the day the order was made and never after today in India (`shipped_on_before_order`, `shipped_on_after_today`). It is the parcel's own fact and the day on its delivery challan. It never dates a tax invoice or a supplementary invoice, which carry the day they are made. A shipped day earlier than the parcel's tax invoice is accepted: the invoice was made after the courier took the parcel. It is listed in Accounts › Reports › **Audit report** as `order.shipped_before_invoice`, with the parcel, the day it left, the invoice with its own day, and the GST of the parcel's pieces on it. A parcel keyed on a later day whose invoice came first is listed there as `order.shipped_on`, a delivery keyed later as `order.delivered_on`, and a courier's delivery day that can't be right as `order.courier_day_off`. Each row is written in the same transaction as the parcel. A parcel that left before its invoice, or was keyed later than the level in Settings › Date rules, is also on [Accounts › Keyed late](../accounts/keyed-late.md) until the accountant has looked at it.

The delivered day is never before the parcel's own shipped day and never after today (`delivered_before_shipped`). Where one step marks several parcels delivered, the day must fit each of them.

### E-invoice and e-way bill before Shipped

Shipped waits (`eDocumentsMissing`) for:

- the e-invoice IRN on a business order, while the order setting `eInvoiceRequired` is on and the GST registration is enabled for e-invoices;
- the e-way bill number when the goods are worth more than Rule 138's limit, read from the rule set `RS-GST` for the day and the States of the movement. Goods of exactly the limit need none ([what the limit is compared with](../gst-edocs/overview.md#where-each-applies)). Left-out pieces do not count towards it: they never travel. This applies to shop orders too.

**Generate e-invoice** and **Generate e-way bill** on the order page use the path chosen in Settings › E-invoice and e-way bill, or open a pop-up to type the result by hand. Both need `edocs.generate`. See [E-invoices and e-way bills](../gst-edocs/overview.md).

### One invoice in several parcels: delivery challans

When the pieces of one tax invoice leave in more than one parcel, each of those parcels gets a delivery challan in its own Shipped transaction.

- The challan is numbered `DC/…` from the invoice's GST registration and says "Part of tax invoice TI/… · parcel n of N".
- It carries the parcel's share of the invoice, line by line. Each figure of an invoice line (taxable value, CGST, SGST, IGST) is shared by pieces cumulatively: the pieces sent so far get the figure × sent ÷ quantity, rounded, and a parcel takes the difference its own pieces add. The challans of a line therefore add up exactly to the line, whatever order the parcels go in.
- The invoice's delivery charge goes with the invoice's first parcel.
- The challan is dated the day the parcel left, never before its invoice's day.
- Table 13 of GSTR-1 lists the challan in the month of its day. When that month's GSTR-1 is closed by the time Shipped is keyed, the next one of the GSTIN that isn't lists it (`reportedIn` on the number's line in the register, from `PaperMonths`, in the parcel's own transaction); the challan keeps its day. See [A sale entered late](../accounts/gst-returns.md#a-sale-entered-late).
- One invoice in one parcel gets no challan.

### An extra delivery charge for a split

A parcel can carry an extra delivery charge (`extraDeliveryINR`, ₹0 unless staff type one). It is added to the order's delivery and shows as due; the shopper's order page shows what is still to pay with a **Pay** button.

| When the parcel sent separately leaves                       | The charge is billed on                                                                                                                        |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| It has pieces to invoice as it leaves                        | That parcel's tax invoice, as a delivery line.                                                                                                 |
| Its pieces were invoiced before (a stock-out note's invoice) | A supplementary invoice: a debit note against that tax invoice, at the highest GST rate of the parcel's goods on it, dated the day it is made. |

The order page then reads "Billed on supplementary invoice DN/…, for tax invoice TI/…". On an order placed under the whole-rupee rule the charge is typed in whole rupees (`parcel_extra_whole_rupees`). When the last waiting pieces are cancelled, an extra charge that was never billed is dropped: ₹0 on its parcel and off the order's delivery.

## Whole rupees and the Round off row

What a buyer is asked to pay is a whole rupee: an order's total, a tax invoice, a payment link. Under 50 paise goes down, 50 paise and over goes up (`wholeRupees` in `whole-rupees.ts`, the only place the rounding is written). The paise show as a **Round off** row and post to the Rounding off ledger.

- An order placed under the rule carries `wholeRupees: true`. Its goods less coupons plus delivery come to a whole rupee, and so does what it is worth once pieces are left out, so held money is a whole rupee too.
- The order's tax invoices are rounded as a running total: each comes to the whole rupees of everything invoiced so far with it, less the invoices before it. They add up to what the order asks from any number of places, and each Round off is under ₹1.
- A balance held for the buyer (the wallet, held money) pays whole rupees unless it covers everything, so what is left for a gateway is a whole rupee too.
- The order page's **Summary** shows a Round off row after GST ("− ₹0.25" or "+ ₹0.10") and, with more than one money paper, each tax invoice and supplementary invoice by number with what they come to together.

The checkout's side of the rule is in [Checkout](./checkout.md#whole-rupees); the invoice's side in [Tax invoices](../accounts/tax-invoices.md#round-off).

## Cancelling

| The order                                          | How it is cancelled                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Not paid, no invoice                               | **Cancelled** on the status menu, with a reason. Its kept pieces go back on sale at once.                                                                                                                                                                                                                                                                                                                               |
| A payment with money left to give back, no invoice | **Cancel and refund** (`POST /admin/orders/:id/cancel-and-refund`). The menu's own Cancel is refused with `refund_cancel_needs_cancel_and_refund`.                                                                                                                                                                                                                                                                      |
| A tax invoice made, no parcel has left             | **Cancel and refund**, which is always a credit note here. In one transaction each invoice gets a "not sent" credit note for every piece still on it and for its delivery charge; the pieces go back into stock at the place they were sold from, at the cost the invoice recorded; the order is cancelled. The money goes back from the note. The menu's own Cancel is refused with `refund_cancel_needs_credit_note`. |
| A parcel has left, pieces still wait               | **Cancel pieces still waiting** (`POST /admin/orders/:id/cancel-waiting-pieces`). A kept piece goes back on sale. A piece its note's invoice already sold gets a "not sent" credit note in the same transaction and is back in stock at its recorded cost. No delivery is credited. A piece of a set, or a line with pieces beneath it, is cancelled with what it belongs to (`parcel_cancel_linked`).                  |
| Shipped in full                                    | Not cancelled. Returns and credit notes apply.                                                                                                                                                                                                                                                                                                                                                                          |

A cancel changes every place's part of the order, so the person must work at every place the order goes from. Cancelling needs **Cancel orders** (`order.cancel`); giving money back also needs **Give money back** (`refund.action`).

Cancelling an order while a note is open keeps the marks: the pieces marked Can't go are held as marked, and the others go back on sale. A cancelled order's bought gift cards that nobody has added or spent are undone in the same transaction. Where the money goes is in [Refund vouchers](../accounts/refund-vouchers.md) and [Returns and credit notes](../accounts/returns-and-credit-notes.md).

## Orders on account

A business buyer's account is charged from the tax invoices, each due from its own day plus the business's credit days. The order's own row in the account (`orderOnAccount`, written when it is placed on account) is only a hold against the credit limit. It is let go of, with an `orderHoldRelease` row, as invoices are made, pieces are left out or cancelled, or the order is cancelled. Credit used is the hold still standing plus the unpaid invoices, so a piece that was left out is never owed.

## A step asked from a tab left open

The **Update status** pop-up reads the order again from the server when it opens, and sends `from`: the status it showed. A parcel's pop-up sends the parcel's own status.

| Code                    | Status | When                               | `params`                       |
| ----------------------- | ------ | ---------------------------------- | ------------------------------ |
| `order_status_changed`  | 409    | The order's status is not `from`.  | `status`: the order's status.  |
| `parcel_status_changed` | 409    | The parcel's status is not `from`. | `status`: the parcel's status. |

The check is made when the step arrives, before any other reason is given, and again on the record read inside the step's own transaction. When two tabs, a double click or two API copies send the same step at once, the one that loses the save is run again by the database, reads the status the winner left and is refused by name. Exactly one change is saved. A save by someone else that left the status where it was is refused as `stale_revision`. A caller that sends no `from`, such as a courier's message, is never refused this way.

On either refusal the pop-up says where the order or the parcel has got to, reads the order again, clears the pick and shows the steps anew.

## What the flow guarantees

- **A line is invoiced once.** The invoice step reads the order's issued invoices inside its own transaction and refuses a line already billed. The database holds a unique key on issued invoices (order and line), so two API copies working at the same moment end with one invoice.
- **A decided line never moves.** Assign location refuses to move a line that is on a tax invoice or left out whole.
- **One open note per order and place.** A unique index refuses a second; a copy that loses reads the first one's note. The lost number stays a gap, which a stock-out note may have.
- **A second run does nothing.** The note is saved over its revision and the order over its own, inside one transaction with the stock moves, the invoice's number and its posting. A double press is refused with `stock_out_note_changed` or `order_changed`.
- **Numbers are taken inside the save** that makes the document, so a refused step uses none.
- **Copied values say how they follow their source.** What became of a piece (reason, note number, photos), the cost the invoice booked and the place names in the History are kept as written on the day. The order's summary and held amount are worked out again in the same transaction as each event that moves a source.

## Lines on no stock-out note

A piece is sold and invoiced as its parcel leaves only when its line was never listed on any stock-out note: an order that was already Packed before stock-out notes were made, or a made-to-order line of an order whose note was invoiced before such lines joined notes.

## While tax invoices are switched off

A goods order reaches Packed one way only: stock-out note, tax invoice, Packed. **Settings › Features › Tax invoices** (`tax_invoices`) must be on for that. While it is off:

- The stock-out notes are still made and their pieces can be checked, but **Make the tax invoice** is off. Each open note says "Tax invoices are switched off, so this order can't be invoiced or packed yet", with **Open Settings › Features** for a person who holds See Settings pages and Edit company (`setting.index`, `company.edit`), and "Ask an Administrator to switch them on" for anyone else. `GET /admin/orders/:id` carries `taxInvoicesOff: true` for this.
- Packed is refused with `taxInvoicesOff` while a piece is neither on a tax invoice nor left out, and **Update status** greys it with the same words.
- A counter sale is refused (`tax_invoices_off`).
- **Worklist › Setup to finish** shows "Tax invoices: switched off…" to administrators while the company has an active GST registration ([Worklist](../admin/worklist.md)).

The API still keeps the older Pack list: `PUT /admin/orders/:id/pack-ticks` (`order.check`) ticks one piece, and the status machine still knows `packListIncomplete`. No screen draws that list, and with the switch on or off the running API never packs an order by ticks; see [Bundles](../admin/bundles.md).

Each release lists the orders under way that need a person's look, among them paid orders with pieces that have no place to go from, in its **Orders under way** step ([Release steps](../deployment/release-steps.md)).

## Messages to the customer

| Change                         | Message           | Channels                                                            |
| ------------------------------ | ----------------- | ------------------------------------------------------------------- |
| A parcel leaves                | `order_shipped`   | Email and SMS; a parcel before the last one sends email only.       |
| A parcel is delivered          | `order_delivered` | Email and SMS; a parcel delivered before the last sends email only. |
| A parcel comes back or is lost | None              | The buyer hears of the money with the credit note's refund.         |
| The order is cancelled         | `order_cancelled` | Email and SMS.                                                      |

A message goes out only after the change is saved. The full list is in [Customer messages](./admin-ordering-and-zones.md#customer-messages).

## Permissions

| Step                                                      | Permission                                        | Also                                      |
| --------------------------------------------------------- | ------------------------------------------------- | ----------------------------------------- |
| See the order, its notes, invoices and parcels            | `order.index`                                     | May see one of the order's places.        |
| Print a note, mark a piece                                | `order.check`                                     | Works at the note's place.                |
| Make the tax invoice, close a note                        | `order.invoice`                                   | Works at the note's place.                |
| Processing, Packed on the status menu                     | `order.update`                                    | Works at one of the order's places.       |
| Shipped, Delivered, another parcel, a parcel's own step   | `order.ship`                                      | Works at the place each piece goes from.  |
| Cancelled, Cancel and refund, Cancel pieces still waiting | `order.cancel`, and `refund.action` for the money | Works at every place the order goes from. |
| Give held money back                                      | `order.index` and `refund.action`                 | Works at one of the order's places.       |
| Assign location                                           | `order.edit`                                      | Works at every place before and after.    |
| E-invoice, e-way bill                                     | `edocs.generate`                                  | Works at one of the order's places.       |

One route serves every status step, so it checks the permission the chosen step needs and answers `403 status_step_not_allowed` with the permission's code otherwise. Places are checked by [the place mark](../admin/locations.md#the-place-mark-on-every-admin-route).

## API

| Method and path                                             | Permission                                                  | What it does                                                                                  |
| ----------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `GET /admin/orders/:id/stock-out-notes`                     | `order.index`                                               | The order's notes, made and brought in step first for someone who works at one of its places. |
| `PUT /admin/orders/:id/stock-out-notes/:noteId/rows/:rowId` | `order.check`                                               | Mark one piece Good, Can't go, or unmark it.                                                  |
| `GET /admin/orders/:id/stock-out-notes/:noteId/pdf`         | `order.check`                                               | Print the note. The first print starts it.                                                    |
| `POST /admin/orders/:id/stock-out-notes/:noteId/invoice`    | `order.invoice`                                             | Make the tax invoice from a checked note (`moneyLeft` says what happens to money left).       |
| `POST /admin/orders/:id/stock-out-notes/:noteId/close`      | `order.invoice`                                             | Close a note none of whose pieces can go.                                                     |
| `GET /admin/orders/:id/invoices`                            | `order.index`                                               | The order's tax invoices, each with the name of its place.                                    |
| `GET /admin/orders/:id/invoices/:invoiceId/pdf`             | `order.index`                                               | A tax invoice as a PDF.                                                                       |
| `POST /admin/orders/:id/status`                             | `order.update`, `order.ship` or `order.cancel`, by the step | One step on the status machine.                                                               |
| `POST /admin/orders/:id/parcels`                            | `order.ship`                                                | Send another parcel.                                                                          |
| `POST /admin/orders/:id/parcels/:shipmentId/status`         | `order.ship`                                                | Move one parcel on, or correct its courier details.                                           |
| `GET /admin/orders/:id/delivery-challans/:challanId`        | `order.index`                                               | A parcel's delivery challan as a PDF.                                                         |
| `POST /admin/orders/:id/cancel-and-refund`                  | `order.cancel`, `refund.action`                             | Cancel a paid order and give its money back.                                                  |
| `POST /admin/orders/:id/cancel-waiting-pieces`              | `order.cancel`, `refund.action`                             | Cancel pieces still waiting once a parcel has left.                                           |
| `POST /admin/orders/:id/money-left/refund`                  | `order.index`, `refund.action`                              | Give held money back.                                                                         |
| `PUT /admin/orders/:id/pack-ticks`                          | `order.check`                                               | Tick one piece on the older Pack list. Kept in the API; no screen calls it.                   |

## Refusals

| Code                                                                          | Status | Meaning                                                                              |
| ----------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------ |
| `stock_out_note_not_found`                                                    | 404    | The note is not on this order.                                                       |
| `stock_out_row_not_found`                                                     | 404    | The piece is not on this note.                                                       |
| `stock_out_note_closed`                                                       | 400    | The note is already invoiced, closed or cancelled.                                   |
| `stock_out_note_changed`                                                      | 409    | The note changed since it was read. The screen reads it again.                       |
| `stock_out_note_not_checked`                                                  | 400    | A piece is still unmarked, or a Can't go piece has no reason.                        |
| `stock_out_nothing_to_invoice`                                                | 400    | No piece on the note can go: close it instead.                                       |
| `stock_out_note_has_good_pieces`                                              | 400    | A piece on the note can go: make the tax invoice instead.                            |
| `stock_out_order_not_open`                                                    | 409    | The order has shipped or been cancelled.                                             |
| `stock_out_swap_no_spare`                                                     | 409    | No spare piece is free at the place.                                                 |
| `stock_out_swap_made_to_order`                                                | 400    | A made-to-order piece has no spare to send instead.                                  |
| `tax_invoices_off`                                                            | 400    | The Tax invoices feature is off in Settings › Features: no invoice, no counter sale. |
| `invoice_problem:invoice_address_needed`                                      | 400    | The order has no address in India for the invoice.                                   |
| `invoice_problem:no_location`                                                 | 400    | The order has no place to go from.                                                   |
| `invoice_problem:no_gst_registration`                                         | 400    | The place has no GST registration.                                                   |
| `invoice_problem:hsn_missing:<sku>`, `invoice_problem:hsn_rate_missing:<sku>` | 400    | No HSN on the variant, product or category, or no GST rate for its code on the day.  |
| `invoice_problem:composition_inter_state`                                     | 400    | The place is under the composition scheme and the buyer is in another State.         |
| `invoice_problem:line_already_invoiced`                                       | 409    | The line is already on a tax invoice of this order.                                  |
| `cost_layers_missing`                                                         | 409    | An item has stock with no recorded cost. `params.sku` names it.                      |
| `status_blocked`                                                              | 409    | The step is not allowed; `params.reason` is one of the reasons above.                |
| `courier_needed`, `delivered_on_needed`, `cancel_reason_needed`               | 400    | Shipped, Delivered or Cancelled was sent without its details.                        |
| `parcel_noLines`, `parcel_lineUnknown`, `parcel_lineAlreadyShipped`           | 400    | No piece picked, a piece not on the order, or more pieces than are still here.       |
| `parcel_needs_invoice`                                                        | 409    | A piece is on a stock-out note with no tax invoice.                                  |
| `parcel_not_now`                                                              | 409    | No pieces are waiting for a parcel.                                                  |
| `parcel_missing`                                                              | 404    | The parcel is not on this order.                                                     |
| `parcel_cannot_move`, `parcel_delivered`                                      | 409    | The parcel is past this step, or delivered so its courier details cannot change.     |
| `parcel_cancel_not_now`                                                       | 409    | Pieces are cancelled this way only once a parcel has left.                           |
| `money_left_none`                                                             | 400    | Nothing is held on the order.                                                        |
| `stale_revision`, `order_changed`                                             | 409    | Someone else saved the order first.                                                  |
| `location_out_of_scope`                                                       | 403    | The person does not work at the place.                                               |

The admin words each refusal in English and Bengali, and Make the tax invoice links the page that puts it right: the product for an HSN code, Settings › Locations for a GST registration, Settings › Features for the switch.

## Collections

`orders` (the order, its lines with `leftOut` and `swapped`, `moneyLeft`, `parcelState`, the History), `stockOutNotes` (one open note per order and place), `taxInvoices` (one issued invoice per order line), `shipments` (parcels with their `challans`), `stockHolds`, the stock ledger, and `payments`.

## Extending it

- **A new reason a piece can't go**: add it to `StockOutReason` in the contract, to `cantGoStock` (what its stock does), to the words in `piece-holds.ts` and to both languages of the admin.
- **A new status rule**: add the reason to `StatusBlockReason` and the check to `blockFor` in the status machine. The menu shows whatever the machine answers.
- **A new History kind**: add it to `OrderHistoryEntry.kind`. The order page's words are a map over that list, so a kind without words does not compile. A step another record already keeps with its person and time, such as a stock-out note's first print, is read from that record (`historyWithPrints` in `admin-orders.service.ts`) and not stored on the order again.
- **A new step on the order**: give its route a place mark and, when it touches one place's part, check that place in the service.

## Limitations

- No courier is connected. With the order setting `outForDeliveryOnlyFromCourier` on (its default), no order or parcel reaches Out for delivery; `courierParcelEvent` is the entry a courier's message calls, through the same parcel step staff use.
- The e-invoice and e-way bill paths are described in [E-invoices and e-way bills](../gst-edocs/overview.md); where none is connected the numbers are typed by hand.
- A line is never split between two places, and an order goes from at most two places without a manager.

## Related pages

- [Admin ordering, zones and payments](./admin-ordering-and-zones.md): the overview of the area.
- [Payment and order lifecycle](./payment-and-order-lifecycle.md): how orders and payments relate.
- [Tax invoices](../accounts/tax-invoices.md), [Returns and credit notes](../accounts/returns-and-credit-notes.md), [Refund vouchers](../accounts/refund-vouchers.md).
- [Customer wallet, refund rules and payment disputes](./wallet-and-disputes.md).
