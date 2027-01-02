---
title: Orders list and order page
description: Orders › All orders with its tiles, filters and search, and the order page card by card, covering items, the status pop-up, payments typed by hand, payment requests and the pay link, shipments, documents, the summary, held money, the buyer and the invoice address, with the routes, permissions and refusals behind them.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: orders list all orders needs attention awaiting payment to pack part shipped part delivered order page update status record payment request online payment payment link pay page check payment status cancel request invoice address history summary held money left over buyer card comment ship on or after later delay wait order.index order.payment order.send
source_of_truth:
    - packages/contracts/src/order-admin.ts
    - packages/contracts/src/order-payment.ts
    - packages/contracts/src/order.ts
    - packages/core-domain/src/orders/status-machine.ts
    - packages/core-domain/src/orders/line-trail.ts
    - packages/core-domain/src/orders/order-money.ts
    - apps/api/src/admin-orders/admin-orders.controller.ts
    - apps/api/src/admin-orders/admin-orders.service.ts
    - apps/api/src/admin-orders/payment-requests.service.ts
    - apps/api/src/admin-orders/rupee-order.service.ts
    - packages/core-domain/src/orders/rupee-order.ts
    - apps/api/src/admin-orders/pay-links.ts
    - apps/api/src/admin-orders/payment-request-sweep.ts
    - apps/api/src/admin-orders/money-held.controller.ts
    - apps/api/src/admin-orders/pay-page.controller.ts
    - apps/api/src/documents/order-documents.controller.ts
    - apps/admin/src/app/features/order/order.ts
    - apps/admin/src/app/features/order/details
---

# Orders list and order page

**Orders › All orders** lists every order: those shoppers placed on the website, those staff made on Create order, and counter bills. A row opens the order page, where staff follow the order from payment to delivery. Both need **See orders** (`order.index`); each action on the page needs its own permission and, for an order with a location, that the person works there.

## The orders list

`/order` reads `GET /admin/orders`. A person sees the orders of the locations they may see, Can only look locations included; an order with no location shows to anyone who has at least one.

### Tiles

| Tile                       | Counts                                                                                         |
| -------------------------- | ---------------------------------------------------------------------------------------------- |
| **Needs attention**        | Orders waiting on staff, with what the count is made of.                                       |
| **Awaiting payment**       | Orders saved and waiting for the customer's money.                                             |
| **To pack**                | Placed and Processing orders with pieces to send; an order of gift cards alone is not counted. |
| **Shipped, not delivered** | Orders with a parcel on its way.                                                               |

### Filters and search

- **Status chips** with counts: All, Needs attention, Open orders, Awaiting payment, Placed, Processing, Packed, Shipped, Part shipped, Part delivered, Delivered, Not delivered, Cancelled. Not delivered lists orders none of whose parcels reached the buyer: each came back or was lost. Part shipped lists shipped orders with pieces still at the shop; Part delivered lists shipped orders with a parcel delivered and the rest on the way or at the shop. Both also show under Shipped.
- **Payment**: Any payment, Unpaid, Link sent, Pending at the bank, Paid, Part paid, Paid ahead, Due on delivery, On account, Refunded, Part refunded.
- **Buyer**: All buyers, Shop customers, Businesses. **Channel**: Shop and admin, From the shop, Made in admin.
- **A date range** on the order date, in India days, both ends included. An [order keyed later](./create-order.md#the-order-date) is found by the day it was taken, and its Date column shows that day without a time.
- **Search** looks through order numbers (with or without hyphens, as a number reads in an SMS), buyer names, emails, phone numbers, a business's GSTIN, tracking numbers and payment references. It matches the start of each and searches every page.

15 orders show to a page (`pageSize` up to 100).

### Columns

| View                | Columns                                                       |
| ------------------- | ------------------------------------------------------------- |
| Most filters        | Order, Date, Buyer, Ship to, Total, Payment, Status           |
| **Needs attention** | Order, Date, Buyer, Why it needs you, Status                  |
| **Open orders**     | Order, Open since, Buyer, Pieces, Goods so far, Paid, Balance |

Under the payment chip a second line says how the order is paid: the live request ("Link sent · PayPal · until 27 Nov"), the last payment ("UPI · ref 432198765012"), "Due on delivery · Cash on delivery" or "On account · Due 20 Dec". An open order's **Total** and **Goods so far** follow its pieces, in the currency it was opened in for the total and in rupees for the goods ([Open orders](./create-order.md#open-orders)). An order in several parcels, or with pieces waiting for one, shows "1 of 2 parcels shipped · 2 of 21 items". A row waiting for its invoice address is red.

### Why an order needs attention

| Reason                 | The order                                                                                      |
| ---------------------- | ---------------------------------------------------------------------------------------------- |
| `invoiceAddressNeeded` | Has billing and delivery outside India and no complete Indian invoice address.                 |
| `requestExpiredUnpaid` | Awaits payment, and its last payment request ran out unpaid.                                   |
| `pendingAtBank`        | Has a payment the bank has left pending.                                                       |
| `paymentReview`        | Has a gateway answer that does not add up, or a refund the gateway has not confirmed.          |
| `openTooLong`          | Is an open order older than the reminder in the order settings (`openOrders.remindAfterDays`). |

The **Needs attention** tile and chip count the first four reasons. An order whose only reason is `openTooLong` is not in that list: find it under **Open orders**, whose **Open since** column says how many days it has been open.

### Links that narrow the list

An address can narrow the list: `/order?from=…&to=…&productId=…&state=…&kindId=…&country=…&city=…&postalCode=…&label=…`. Insights uses it for **Show these orders** and the order globe's **Open all in Orders**. The list shows a note with what is picked ("Orders from 1 Dec to 23 Dec · only orders with …") and **Show all orders** clears it.

## The order page

`/order/details/:id` reads everything in one request, `GET /admin/orders/:id` (`AdminOrderDetail`), and the cards that have their own data read theirs. The money figures on the page are worked out by the order money rule at each read, never taken from a stored copy.

### The page from top to bottom

| Part                                                        | Shows                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Alerts                                                      | A payment dispute or chargeback that holds the order, open or lost, **Invoice address needed** with **Add invoice address**, **Payment to check**, and the open-order banner.                                                                                                                                                                                                                                                                                               |
| Title                                                       | "Order ST-… · placed 22 Dec 2026, 4:10 pm" for a shop order, "created" for one staff made and "open" for an open order; the status, **Update status** and **Add comment**, and a strip of the steps with those reached.                                                                                                                                                                                                                                                     |
| **Ship on or after**                                        | The day the customer asked to wait for, while a piece is still here. See [Ship on or after](#ship-on-or-after).                                                                                                                                                                                                                                                                                                                                                             |
| Items                                                       | Each line with its picture, options, price, quantity, total and **Line status**; a set with its pieces beneath it.                                                                                                                                                                                                                                                                                                                                                          |
| **Ships from**                                              | Where the order goes from, with **Confirm** and **Change**. See [Order routing](./order-routing.md#the-ships-from-card).                                                                                                                                                                                                                                                                                                                                                    |
| Stock-out notes                                             | One per place, to check each piece and make the tax invoice. See [Order fulfilment](../business-flows/order-fulfilment.md#step-2-the-stock-out-note).                                                                                                                                                                                                                                                                                                                       |
| **Shipping charge**                                         | The charge, the rule set that priced it and its reason; a split's extra delivery charge with "due" or "paid".                                                                                                                                                                                                                                                                                                                                                               |
| **Payments**                                                | Each payment, the payment request, **Record payment** and **Request online payment**; each payment dispute, with **Confirm PayPal’s figures** and **Discard the draft** on a draft and **Let the order go on** while it holds the order, for someone with `accounts.post` ([Payment disputes and chargebacks](../business-flows/wallet-and-disputes.md#payment-disputes-and-chargebacks)).                                                                                  |
| Tax invoices                                                | One card for each invoice: "Issued 22 Dec 2026 · Barasat warehouse · 2 pieces · ₹4,600", its status beside its number (**Issued** or **Cancelled**, and **Not paid yet** while an invoice on credit is owed), **Print** and **Download** for each copy, **Export details** on an invoice for goods sent abroad, **Send tax invoice** for someone with `order.send`, and **Accounting** for someone with `accounts.index`. Once sent, a line says when and to which address. |
| **Returns and credit notes**                                | Returns, credit notes and debit notes of the order. See [Returns and credit notes](../accounts/returns-and-credit-notes.md).                                                                                                                                                                                                                                                                                                                                                |
| **Documents**                                               | Every document of the order with its number, date and amount: tax invoices, delivery challans, receipt vouchers, packing slips, returns, credit and debit notes, the supplementary invoice, refund vouchers and stock-out notes, each with **View** or **Print**.                                                                                                                                                                                                           |
| **E-invoice and e-way bill**                                | Shown when the order needs one. See [E-invoices and e-way bills](../gst-edocs/overview.md).                                                                                                                                                                                                                                                                                                                                                                                 |
| **Shipments**                                               | Each parcel with its courier, tracking, days, delivery challan and items, and the place it left from when there are two; **Send another parcel**.                                                                                                                                                                                                                                                                                                                           |
| **History**                                                 | Every change, comment and message, newest first.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Side: **Balance**                                           | On an open order: pieces so far, goods so far, shipping, paid and due now.                                                                                                                                                                                                                                                                                                                                                                                                  |
| Side: **Summary**                                           | Subtotal, coupons, left out, shipping, GST, Round off, On the invoice, the total and what is paid, refunded, held or still due.                                                                                                                                                                                                                                                                                                                                             |
| Side: **Held**, **Money left over**                         | Money held for the buyer, and where held money went.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Side: **Salesman**                                          | On a counter bill: who sold it, with **Change**.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Side: **Buyer**                                             | The buyer, contact, delivery, billing and invoice addresses, who created the order and where.                                                                                                                                                                                                                                                                                                                                                                               |
| Side: **Currency**, **Credit**, **Currency and rates kept** | The order's currency; a business's credit, with the day an unpaid invoice on credit is due, the next days its email reminders go (none until its tax invoice is sent) and **Send a reminder now** ([Tax invoices](../accounts/tax-invoices.md#an-invoice-on-credit-and-its-reminders)); the rate the order was priced at and PayPal's own figures.                                                                                                                          |

On a phone the items, the note's pieces, Ships from, parcels and documents are drawn as small cards, and the payments on a phone and a tablet.

### Items and line status

Each line shows what became of its pieces, from the rows `lineTrail` works out on the server:

- a line with pieces left out is two rows, "2 of 3 ordered" and the left-out pieces crossed out with the reason;
- a row on an issued tax invoice whose order has no parcel reads **Waiting to ship**;
- a swapped piece says so under its status ("Piece swapped: the first was stained");
- a left-out row carries "Replaced by ST-…" for each of the buyer's other orders the held money was used on;
- once parcels exist, a line says which parcel holds its pieces and how many still wait.

Admin order lines keep their options, their add-ons (stitching at the price charged) and measurements in the same shape shop orders keep them.

### Update status

**Update status** lists the order's steps. Nothing is picked when the pop-up opens, and the pop-up reads the order again from the server first, so a tab left open shows the order as it stands.

- A step the order cannot take is greyed, with its reason as a second line ("Make the tax invoice from the stock-out note first").
- A step the person has no permission for is greyed too. Each step carries the permission its route asks: `order.update` for Processing and Packed, `order.ship` for Shipped, Out for delivery and Delivered, `order.cancel` for Cancelled.
- **Shipped** asks **Ship with**, the courier, the tracking number, a tracking link, **Shipped on**, the pieces in the parcel and an extra delivery charge for splitting. For goods going abroad it also asks the shipping bill's number and day and the port code.
- **Delivered** asks **Delivered on**, and in one optional box, **Proof of delivery**, who received it or the courier's POD number.
- Each of these days is picked from the calendar, never typed, and starts on today in India by the server's clock. **Shipped on** and the shipping bill's day are from the day the order was made to today; **Delivered on** is from the day the parcel left to today. The API refuses any other day: **Shipped on** with `shipped_on_before_order` or `shipped_on_after_today`, **Delivered on** with `delivered_before_shipped` or `date_after_today`, and the shipping bill's day with `date_before_event` or `date_after_today`.
- **Cancelled** asks a reason: The customer asked, Out of stock, Payment not received, Fraud suspected, or Something else. A cancel that gives money back opens **Cancel and refund**; with a tax invoice made it reads **Cancel with a credit note**.

The pop-up for one parcel lists that parcel's own steps the same way. Left empty, the parcel keeps its status and only its courier details are saved. The rules of every step, the refusal a stale tab gets and the parcel routes are in [Order fulfilment](../business-flows/order-fulfilment.md).

### Ship on or after

When a customer asks to have an order later, the day goes into **Ship on or after**, under the page's title. It is a plan, and it holds nothing back:

- The day is picked from the calendar, from today to the company's furthest plan (Settings › Date rules), and is saved as it is picked. The API refuses any other day (`date_before_now`, `date_beyond_horizon`). The box's × clears it, whatever the day.
- While the day is still ahead, the page says who set it and when, and a warning stands where the order would go sooner: on each open stock-out note, whose check makes the tax invoice; at **Packed** and **Shipped** in **Update status**; and in **Send another parcel**. Each step can still be taken.
- "The order's comment says why" is added when the order has a staff comment.
- The box is there while a piece is still to be sent: until the order ships, and on a part sent order for the pieces left. It goes once everything has left or the order is cancelled (`nothing_to_ship`).
- Setting it takes `order.edit`, at one of the order's locations. The history keeps each day set and each time it was cleared. The customer's own page does not show it.

### Comments

**Add comment** (`order.edit`) adds a staff-only comment to the History with the person's name (`POST /admin/orders/:id/comments`).

## Payments

### A payment typed by hand

**Record payment** (`order.payment`) records money that arrived outside a gateway: UPI, card, bank transfer or cash on delivery (`ManualPaymentMethod`), each with the reference the customer gave, in rupees.

1. The pop-up opens with the amount due (`GET /admin/orders/:id/payments/prefill`). Change it to what came in.
2. Pick the method from the rows of Settings › Payment methods, then the machine, QR code or bank account, and the place the payment was taken at. The payment keeps those names. A card always needs a method from that list.
3. **Received on** is picked from the calendar, never typed, and starts on today in India by the server's clock, not the computer's. It is a day from the one the order was made on to today. A later day is refused (`date_after_today`), and so is an earlier one (`date_before_event`); the refusal names the days that work. Somebody without `accounts.post` can date it back only as many days as the date rules allow staff, and the refusal names who may enter an older day (`date_past_role_limit`). For money from abroad, the certificate's own day is from **Received on** to today.
4. When the month of **Received on** is shut for receipts, the pop-up says why and asks `Book it on <day>?` with the first open day. The payment keeps its own day; only its entry in the books takes the day named ([Who accepts the first open day](../accounts/periods-and-locks.md#who-accepts-the-first-open-day)).
5. Less than the amount due leaves the rest due. More is taken only with **Take the extra as an advance, kept on this order for later**; it shows as "paid ahead". A bank transfer still on its way counts as taken: an amount that goes above what is then left is refused with that figure, and the pop-up offers the same box.
6. Cash on delivery our own staff collected counts toward the income-tax limit on cash from one person, on the day and on the order. A payment that would reach it is refused in words, with what was paid in cash already ([Cash from one buyer](../accounts/cash.md#cash-from-one-buyer)).
7. A bank transfer that has not arrived is saved as pending, with no day yet. **Mark received** records the UTR and the day from the bank statement when it arrives (`POST …/payments/:paymentId/received`): **Received on** has the same calendar and the same limits as above, and `Book it on <day>?` is asked in the same way when that day's month is shut.

Each received payment gets a receipt number and **Print receipt**. Payments waiting to arrive count against the amount due, so two waiting transfers cannot both take all of it. The order's balance and payment status are worked out again from every payment after each change, and an order waiting for its money is placed once it is paid.

The **From abroad** tab records a bank transfer from outside India with the bank's rate, the charges and the FIRA or FIRC number; it is offered while the shop exports ([Money from abroad and export details](../business-flows/payment-and-order-lifecycle.md#money-from-abroad-and-export-details)).

### Taking a payment back

A payment typed by hand that still counts as received shows two actions under its status, for people with `order.payment`:

- **Cheque bounced** (`POST …/payments/:paymentId/bounced`): the money came and failed. Its entry is turned round on the bank's return day, with `Book it on <day>?` when that month is shut.
- **Receipt entered wrongly** (`POST …/payments/:paymentId/entered-wrongly`): the payment never happened. Its entry is turned round today; refused while an accepted bank line is matched to it.

The payment goes to **Void** and shows why and since when. The order's balance is worked out again by the order money rule, so the order shows as due; an invoice on credit is read by the reminder round again. When a tax invoice had already used the money, the invoice is owed again on Customers in the same step ([A payment taken back after the invoice](../accounts/tax-invoices.md#a-payment-taken-back-after-the-invoice)). Neither is offered once a refund has been paid or claimed from the payment, nor on a gateway, wallet, gift card or set-off payment. A receipt's share of an order on account is taken back on the business's account ([Businesses](./businesses-and-zones.md#taking-a-receipt-back)). No bank charge is added here.

### A payment request

**Request online payment** (`order.send`) asks the gateway to send its own request for no more than is due. The request is in the order's own currency, at the rate and markup the order was placed at, so the customer is asked for the price they were told. The currency decides the gateway: the INR gateway for rupees, PayPal for any other.

- **The preview first.** The pop-up asks `GET /admin/orders/:id/requests/preview`: the amount due, the order's currency and its gateway, the order's own rate with the markup, who the gateway sends the request to, and why it cannot go (`method_off`, `nothing_due`, `currency_unknown`, `gateway_not_configured`, `no_contact`, `needs_email`, `needs_email_or_indian_mobile`, `whole_rupees`, `more_than_due`, `being_made`).
- **Who the gateway can reach.** Each gateway says where its own request reaches the billing contact (`PaymentRequestPort.requestReach`). PayPal emails only, so a request in another currency needs an email address (`needs_email`). The INR gateway (CCAvenue) emails, and texts only a 10-digit Indian mobile, so a rupee request needs an email address or an Indian mobile (`needs_email_or_indian_mobile`). We send neither gateway a phone for the payment itself, so a rupee order with a foreign mobile and an email goes by the gateway's email. "and by SMS to …" under **Send by the gateway to** shows only when the gateway itself texts that mobile. Our own **Send as SMS** carries our link to a mobile in any country.
- **Whole rupees.** A request for all that is due asks for exactly that. A part amount typed by staff must be whole rupees.
- **How long it lasts.** A rupee request lasts the days staff pick: 1, 3, 7, 14 or 30. A request in another currency keeps one price for `foreignLinkHours` (24 unless changed) from the moment it is sent; the pop-up shows the hours.
- **A buyer billed in India asked in another currency** is warned, with **Switch to ₹**: PayPal India takes only payers outside India. The switch makes the order again in rupees ([below](#switch-an-order-to-rupees)).
- **One request at a time.** A new request replaces and cancels the old one. **Request again** on an ended request shows the old request's rate and total beside the new one.
- **Known before the gateway is asked.** The request is saved as `making` (chip **Being made**) with its number, then the gateway is asked, then it becomes the order's open request. When the gateway's answer never came, the request stays "Being made" and a second one is refused (`request_being_made`), so the customer never gets two links for one amount. The timed job below looks the request up at the gateway by its number two minutes later. PayPal gives the invoice with its link, so it becomes the open request. Ten minutes after it was made, a request the gateway shows nothing of is marked **Failed** (one the gateway refuses outright is marked so at once), and so is a CCAvenue one, whose lookup gives no link to send; a payment made on it is still recorded, as for a request that has ended.
- **The rest of a wallet payment.** When the customer's wallet pays part of a link on the pay page, the request for the rest is marked with the link it belongs to (`restOf`), and only the wallet's payment puts it in that link's place, in the same transaction. One still being made two minutes later belongs to a payment that did not happen: the job stops it at the gateway and marks it **Cancelled**, and the customer's link stays open for its full amount. A payment already made on it is recorded.

The Payments card then shows the request with:

| Control                            | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Our link**, **Copy link**        | `/pay/<token>` on the shop, for chats. It always shows the order's live request, or the paid page, or the expired page with **Call us** and **Email us**. The link is worked out for the page each time and is never stored (see below).                                                                                                                                                                                                    |
| **Check payment status**           | Asks the gateway and records each captured payment once (`order.payment`), on the day the gateway gives, in India time. PayPal gives a day without a time.                                                                                                                                                                                                                                                                                  |
| **Send as SMS**, **Send as email** | Sends the shop's own message about the request, only when pressed. SMS goes to a mobile in any country. The exact message is previewed first. One press sends one message, also when its answer got lost and it is pressed again, and when two people press it at the same moment. The email's rows add up to what the link asks, also for a part payment ([Email templates](../business-flows/email-templates.md#what-each-sender-fills)). |
| **Cancel request**                 | Cancels it at the gateway; the link stops working.                                                                                                                                                                                                                                                                                                                                                                                          |

When a request runs out, the timed job `payment-request-round` marks it expired: the request reads **Expired**, "expired unpaid", and the order joins **Needs attention** with "Payment link expired". The job runs every minute on one API copy at a time, under a lease. The gateway is asked about the request first: paid, the payment is recorded; open, the request is cancelled at a gateway that can stop one (PayPal, without an email); still processing or unreadable, it is left for the next pass.

**A request ends with its order.** When the order is cancelled, paid another way, or owes less than the request asks, the request ends in the same transaction as the order's change, and our link shows the expired or paid page at once. The timed job then stops it at the gateway. PayPal stops a request; CCAvenue has no call that does, so a rupee request can still be paid from the gateway's own email or SMS until its last day. The job asks CCAvenue about it every 30 minutes until then, and once more ten minutes after.

**Money that still comes** on a request that has ended is recorded, never refused:

- **On a cancelled order** it goes back at once through a refund voucher with the reason `paid_after_cancel`, as at the checkout, and the buyer is emailed **Refund processed**. When no voucher can be made, the order shows **Payment to check** with "Paid after the order was cancelled, and not refunded by itself".
- **On an order that does not owe it** the money stays with the order and **Payment to check** shows "Paid twice: one payment is more than due".

A request that has ended keeps its end: **Check payment status** and the timed job write only to a request that is still open, so a link cancelled while the gateway was being asked is not opened again. When the gateway holds a request as over and brought no new payment, the order is worked out again in the same step: its payment status stops reading **Request sent**, and a request that ran out unpaid shows under **Needs attention**.

**Our link is never stored.** The token in `/pay/<token>` is a keyed hash of the request's own id, so the same request always gives the same link. Its key is drawn from the server's token key (`CSRF_SECRET`, or `JWT_REFRESH_SECRET` when that is unset) under a label of its own, in `apps/api/src/admin-orders/pay-links.ts`. The database keeps only the hash of the token (`tokenHash`), which opens nothing: reading the database, a backup or a stored request does not give a link. The order page, the shop's messages, the credit reminder and the **Pay** button on the buyer's own order page each build the link again from the request, and it is never written to the order's history, the audit trail or a log.

- **A planned change of the token key.** A link is found by the hash of its token, which no key takes part in, so a link already sent opens until the request ends. To build a link again the current key and the previous one are tried, and the one whose token matches the stored hash is the request's.
- **A request whose link cannot be built again.** This is a request made under a key the server does not hold, or one whose token was not worked out from its id (release step `0073-pay-links-not-stored` blanks the link such a request stored). The link already sent still opens, and the order page shows no **Our link** for it. **Send as SMS** or **Send as email** gives it a new token in one guarded write and sends that link; the link sent before stops opening. Two sends at the same moment change the request once and carry the same link. Nothing is asked of the gateway, and the request's amount, price and end stay as they were.

**Cancel request** first claims the request with one conditional write, held for 60 seconds on the database's clock (`PAYMENT_REQUEST_CANCEL_CLAIM_MS`). The same cancel sent to two API copies at once asks the gateway once, and the other copy answers `request_not_active`. A cancel the gateway refuses gives the claim back. When it refuses because the request is over there already, as after a server that stopped halfway through the same cancel, the request ends here too.

A request in pounds or dollars keeps the rate it was sent at: when the shopper pays part from their wallet on the pay page, the wallet's part and the rest are priced at that rate, so the figures add up to the link's amount.

### Switch an order to rupees

An order's currency and rate are fixed when it is placed. **Switch to ₹** in Request online payment (`POST /admin/orders/:id/switch-to-rupees`) therefore cancels an unpaid order in another currency and makes the same order again in rupees. It asks first, with the new total, and then opens the new order with its rupee request ready to send.

- **Who:** a person with both `order.cancel` and `order.create` who may work at every location of the order.
- **Which orders:** one that waits for its payment, or an open one, with no money and no gift cards on it. A set-off counts as money.
- **The same rupee prices.** The new order asks what the first one came to in rupees: its lines, delivery charge and coupons as they were. Today's prices do not change it.
- **One transaction.** The first order's pieces, coupon uses and payment request are free at the moment the new order takes them. A shop order whose hold had ended may find its pieces at another place, and is refused when the shop has too few in all.
- **One new order for one order.** The new order's idempotency key is `rupees:<order id>`, so a second press, or another copy of the API, answers with the order already made.
- **The gateway is asked first.** An open request is checked before anything changes. A payment found there is recorded and the switch is refused. One that arrives later is on a cancelled order and goes back in full.
- **Each order's history names the other.** The first order's page on the shop says it was made again in rupees, with the new number, and the shopper gets no "your order is cancelled" message.

**Switch to ₹** on Create order only changes the currency being quoted: no order exists yet.

## Shipping charge, shipments and documents

- **Shipping charge** names the rule set and version that priced the delivery; they are kept on the order and later versions never change it. A split's extra charge shows with the parcel it was asked for and, once billed, "Billed on supplementary invoice DN/…, for tax invoice TI/…".
- **Shipments** shows "2 of 5 items shipped · 1 of 5 delivered", each parcel with **Update this parcel** while it is on its way, or **Set back to Shipped** once it is marked delivered, come back or lost (for a mark made by mistake, with the reason), its delivery challan with a print icon and "its share ₹…", and the pieces still waiting for a parcel. Once the order's parcels have left from more than one place, a **From** column (on a phone, a line in the parcel's card) names the place each one left from, by its name today; a parcel whose place isn't known shows a dash.
- **Documents** lists every document of the order; the eye opens one and the printer prints it. The packing slip (`GET /admin/orders/:id/packing-slip`) shows only for an order packed without stock-out notes.

## Summary and held money

The **Summary** shows what the order comes to and where its money stands. "Left out" is the order money rule's figure, after coupons; "On the invoice" is what the issued tax invoices state. One coupon is named in its row ("Coupon FESTIVE5"); several read "Coupons". A split's extra delivery charge is its own **Extra delivery** row. With more than one money paper, each tax invoice and supplementary invoice is listed by number with its amount and what they come to together ("On both invoices", "On both papers").

The **Held** card shows money held for the buyer after pieces were left out, with the ways to give it back. They are offered to someone with `order.index` and `refund.action`; the wallet and **Use it for another item** also need the buyer to have an account, and the second needs `order.create`. A guest's money can only be refunded the way they paid or by bank transfer. The **Money left over** card appears once held money was used on another order: the amount, the order it went to, the day, and what more was paid there. The rules are in [Order fulfilment](../business-flows/order-fulfilment.md#money-for-pieces-left-out).

The same held money shows on the customer's page and a business account's page as a "Held: ₹…" card, read from `GET /admin/customers/:id/money-held` and `GET /admin/businesses/:id/money-held`.

## The buyer and the invoice address

The **Buyer** card shows the name (a business with its GSTIN, or "invoice in their own name"), email, phone, the delivery and billing addresses, an address in India given at checkout, the invoice address, who created the order and the channel.

An order whose billing and delivery addresses are both outside India, with no complete Indian address, shows **Invoice address needed** to staff only and cannot be packed. **Add invoice address** (`order.address`) takes the name, street, city, State and 6-digit PIN code in India; a full PIN fills the State and the city from India Post's directory, and the server checks the address. How it was confirmed (a phone call, an email, a chat message, in person) is kept in the History.

Once a tax invoice of the order is issued, the invoice keeps the address it printed and the order's invoice address is locked: the card reads "Locked: tax invoice TI/… was issued with this address. Correct it with a credit note and a new invoice." and `PUT /admin/orders/:id/invoice-address` answers `invoice_address_after_invoice`.

## History

The History is a list, newest first: when and who, then what happened, then a chip for each message to the customer: **Email** or **SMS** once it went, "Email: Waiting" while it is still to go, "Email: Failed" when MSG91 refused it or could not deliver it. "Email: Not sent", in amber, is one that never went: it could not go in time, or what it says had changed before its turn came. A message held back on purpose (switched off in Settings › Communications) has no chip. The chips are worked out each time the page is read (`OrderNoticesService.withOutcomes`): the history keeps the message's template, channel and place, which make the key it is sent under, and what became of it is read from the message outbox and the waiting messages. An entry from before the place was kept shows the channel alone. The History records the order being created, each status step with its details, comments, payments and payment requests, lines added or removed, the invoice address, the day to ship on or after, e-documents, parcels, coupons, disputes, where the order goes from, each stock-out note printed, pieces left out or swapped, each tax invoice, held money given back or used, and a salesman changed. Its words are a map over the contract's own list of history kinds, so a kind without words does not compile.

"Stock-out note SN/… printed" is the note's **first** print: who printed it, and when. It is not a count of prints, so each note has one row at most. The note itself keeps that first print (`printedAt`, `printedBy`), made from **Print** on its card or opened from the Documents card while the note is open, and the row is read from it at each request. Printing or opening the note again adds no row and changes neither the name nor the time.

## How the page stays right

- **Every save names the revision it read.** A save over an older revision is refused (`stale_revision`, or `order_changed` on the stock-out note, give-back and Assign location steps), and the screen reads the order again before the person can act again. What was typed or picked stays while the order as read still takes it. When that read fails, the pop-up says that nothing was saved and stays open as it was; it never takes a failed read for "nothing is held".
- **A pop-up stays open while its request runs**, and the page reads the order again however the pop-up closes.
- **Buttons follow permissions and locations.** The page says the order's locations once (`appRecordAt`), and every action is greyed, with the reason on hover, for someone who can only look at them. A cancel needs every one of the order's locations.
- **A refusal says why**, in the server's own coded reason worded by the admin in English and Bengali. Every card and pop-up of the page uses `orderProblem` (`apps/admin/src/app/core/orders/order-refusal.ts`): the pop-up's own words first, then those every order page shares, those of the books, and those of the order's papers.

## API

Routes on one order check the order's own locations: `see` to read, `act` to change.

| Method and path                                               | Permission                                     | What it does                                                    |
| ------------------------------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------- |
| `GET /admin/orders`                                           | `order.index`                                  | The list with its counts and tiles (`OrderListQuery`).          |
| `GET /admin/orders/:id`                                       | `order.index`                                  | Everything the order page shows.                                |
| `POST /admin/orders/:id/status`                               | `order.update`, `order.ship` or `order.cancel` | One step on the status machine.                                 |
| `POST /admin/orders/:id/comments`                             | `order.edit`                                   | Add a staff comment.                                            |
| `PUT /admin/orders/:id/ship-on-or-after`                      | `order.edit`                                   | Set the day to ship on or after, or clear it (`day: null`).     |
| `PUT /admin/orders/:id/invoice-address`                       | `order.address`                                | Add the Indian invoice address.                                 |
| `GET /admin/orders/:id/payments/prefill`                      | `order.payment`                                | The amount Record payment opens with.                           |
| `POST /admin/orders/:id/payments`                             | `order.payment`                                | Record a payment typed by hand.                                 |
| `POST /admin/orders/:id/payments/:paymentId/received`         | `order.payment`                                | Mark a waiting bank transfer received.                          |
| `POST /admin/orders/:id/payments/:paymentId/bounced`          | `order.payment`                                | Cheque bounced: take the payment back on the bank's return day. |
| `POST /admin/orders/:id/payments/:paymentId/entered-wrongly`  | `order.payment`                                | Receipt entered wrongly: take the payment back today.           |
| `GET /admin/orders/:id/payments/:paymentId/receipt`           | `order.index`                                  | The receipt voucher as a PDF.                                   |
| `GET /admin/orders/:id/requests/preview`                      | `order.send`                                   | What a payment request would be, and why it cannot go.          |
| `POST /admin/orders/:id/requests`                             | `order.send`                                   | Ask the gateway to send its payment request.                    |
| `POST /admin/orders/:id/requests/:requestId/check`            | `order.payment`                                | Check payment status with the gateway.                          |
| `POST /admin/orders/:id/requests/:requestId/cancel`           | `order.send`                                   | Cancel the request.                                             |
| `GET /admin/orders/:id/requests/:requestId/message`           | `order.send`                                   | The exact SMS or email before it is sent.                       |
| `POST /admin/orders/:id/requests/:requestId/send`             | `order.send`                                   | Send the shop's own SMS or email about the request.             |
| `POST /admin/orders/:id/e-invoice/raise`, `PUT …/e-invoice`   | `edocs.generate`                               | Generate the e-invoice, or type its IRN by hand.                |
| `POST /admin/orders/:id/e-way-bill/raise`, `PUT …/e-way-bill` | `edocs.generate`                               | Generate the e-way bill, or type it by hand.                    |
| `GET /admin/orders/:id/wallet-entries`                        | `order.index`                                  | The order's wallet entries.                                     |
| `GET /admin/orders/:id/packing-slip`                          | `order.index`                                  | The pack list as a PDF.                                         |
| `PATCH /admin/orders/:orderId/salesman`                       | `order.edit`                                   | Change a counter bill's salesman.                               |
| `GET /admin/customers/:id/money-held`                         | `customer.index`, `order.index`                | A customer's orders holding money.                              |
| `GET /admin/businesses/:id/money-held`                        | `business.index`, `order.index`                | A business account's orders holding money.                      |
| `GET /storefront/pay/:token`                                  | Public                                         | What the pay page shows for a payment link.                     |

The routes for stock-out notes, invoices, parcels, cancels and held money are in [Order fulfilment](../business-flows/order-fulfilment.md#api); Ships from in [Order routing](./order-routing.md#api); open orders in [Create order](./create-order.md#api).

## Refusals

| Code                                                                              | Status        | Meaning                                                                                                                                       |
| --------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `order_missing`                                                                   | 404           | The order does not exist, or is outside the person's locations.                                                                               |
| `status_step_not_allowed`                                                         | 403           | The person lacks the permission the chosen step needs; `params.permission` names it.                                                          |
| `method_off`                                                                      | 409           | The payment method, or payment links, are switched off; for a payment, `params.reason` is `switchedOff`.                                      |
| `order_cancelled`                                                                 | 409           | A payment cannot be recorded on a cancelled order.                                                                                            |
| `payment_over_balance`                                                            | 409           | More than is due (`params.dueINR`, less transfers on their way): mark it as an advance.                                                       |
| `payment_missing`, `payment_not_pending`                                          | 404, 409      | The payment does not exist, or is not waiting.                                                                                                |
| `nothing_to_ship`                                                                 | 409           | Ship on or after was set or cleared on an order with no piece left to send, or a cancelled one.                                               |
| `abroad_export_off`, `abroad_bank_transfer_only`, `abroad_nothing_credited`       | 409, 400, 400 | Money from abroad is taken only while export is on, only as a bank transfer, and only when something was credited.                            |
| `nothing_due`, `more_than_due`, `whole_rupees`                                    | 409           | A request needs an amount due, no more than is due, and whole rupees for a part amount.                                                       |
| `gateway_not_configured`                                                          | 409           | The gateway for the currency is not set up.                                                                                                   |
| `no_contact`                                                                      | 409           | The billing contact has no email or mobile.                                                                                                   |
| `needs_email`, `needs_email_or_indian_mobile`                                     | 409           | The gateway can deliver its own request to nobody: PayPal needs an email; CCAvenue an email or an Indian mobile.                              |
| `order_in_rupees`, `order_not_waiting`, `order_has_gift_cards`, `order_has_money` | 409           | The order cannot be made again in rupees: it is in rupees already, is past waiting for its payment, has gift cards on it, or has money on it. |
| `coupon_used_up`                                                                  | 409           | The order cannot be made again in rupees: its coupon has no uses left for a new order.                                                        |
| `request_missing`, `request_not_active`                                           | 404, 409      | The request does not exist, or has ended.                                                                                                     |
| `request_being_made`                                                              | 409           | Another request of the order waits for the gateway's answer.                                                                                  |
| `message_unavailable`                                                             | 409           | The SMS or email cannot be sent; `params` says why.                                                                                           |
| `no_addresses`, `invoice_address_india`, `invoice_address_after_invoice`          | 409, 400, 409 | The order has no addresses, the invoice address is outside the company's own country (`params.countryCode`), or a tax invoice is issued.      |
| `stale_revision`                                                                  | 409           | Someone else changed the order first.                                                                                                         |
| `location_out_of_scope`                                                           | 403           | The person can only look at the order's location.                                                                                             |

## Limitations

- No courier is connected, so **A connected courier** in the Shipped pop-up offers none and parcels are booked outside the software.
- The reminder for open orders (`openOrders.remindAfterDays`) is set through the order settings API; there is no settings screen for it.

## Related pages

- [Admin ordering, zones and payments](../business-flows/admin-ordering-and-zones.md): the overview, the customer messages and the order settings.
- [Create order](./create-order.md), [Order routing](./order-routing.md), [Order fulfilment](../business-flows/order-fulfilment.md).
- [Customer wallet, refund rules and payment disputes](../business-flows/wallet-and-disputes.md).
- [Payment methods](../accounts/payment-methods.md) and [Refund vouchers](../accounts/refund-vouchers.md).
