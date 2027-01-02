---
title: Payment and order lifecycle
wide: true
description: Gateway selection, hosted payment, idempotency, atomic order records, status transitions, and ownership.
status: scaffolded
audience: [beginner, frontend, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/api/src/orders
    - apps/api/src/shop-checkout
    - apps/api/src/admin-orders
    - packages/contracts/src/order.ts
    - packages/core-domain/src/orders/status-machine.ts
    - packages/core-domain/src/orders/numbering.ts
    - packages/core-domain/src/ports/payment-gateway.port.ts
    - packages/core-domain/src/payments/decide-payment-result.ts
    - packages/adapters-payments/src
    - apps/api/src/wallet
    - apps/api/src/disputes
    - apps/api/src/returns/paypal-refunds.service.ts
    - packages/core-domain/src/wallet
    - packages/core-domain/src/disputes
    - packages/core-domain/src/orders/shipments.ts
---

# Payment and order lifecycle

This page describes how orders and payments relate, and the rules a payment integration must follow. The shop checkout's Pay, the admin's payment requests and **Check payment status** all go through `PaymentGatewayPort` and the one rule that judges a gateway's answers. How staff create an order and run open orders is in [Create order](../admin/create-order.md); recording a payment and asking for one online are on [Orders list and order page](../admin/orders-list-and-order-page.md#payments); a paid order's way to a delivered parcel is in [Order fulfilment](./order-fulfilment.md); [Admin ordering, zones and payments](/business-flows/admin-ordering-and-zones) is the map of the area. The shop's side is in [Checkout](/business-flows/checkout).

## Gateway selection

| Paid currency                | Gateway role                  | Decided by            |
| ---------------------------- | ----------------------------- | --------------------- |
| INR                          | INR online gateway (CCAvenue) | API checkout use case |
| Any enabled non-INR currency | PayPal                        | API checkout use case |

Angular does not choose a gateway. The server derives it from the validated paid currency and active configuration.

## Initiation and confirmation

```mermaid
sequenceDiagram
    actor Customer
    participant SF as Storefront
    participant API as Payment/order API
    participant DB as Mongo transaction
    participant Gateway as Hosted gateway

    Customer->>SF: Confirm priced checkout
    SF->>API: Initiate with checkout snapshot + idempotency key
    API->>API: Revalidate snapshot, currency, gateway, ownership
    API->>DB: Create pending order + payment attempt atomically
    DB-->>API: Durable identifiers
    API-->>SF: Approved hosted handoff
    SF->>Gateway: Redirect or approved hosted flow
    Gateway-->>API: Signed callback/webhook
    API->>API: Verify signature, amount, currency, attempt, idempotency
    API->>DB: Transition payment/order transactionally
    API-->>SF: Safe status lookup result
```

Gateway credentials, encryption keys and webhook secrets stay on the server behind `PaymentGatewayPort`.

## Why order and payment are separate

One order can have several payment attempts. A failed attempt must not erase the shopping record, and a gateway callback must not rewrite purchased facts.

```mermaid
erDiagram
    ORDER ||--o{ PAYMENT : "has attempts"
    ORDER ||--o{ SHIPMENT : "is fulfilled by"
    ORDER ||--o{ RETURN : "may receive"
    PAYMENT ||--o{ REFUND : "may reverse"
    RETURN o|--o{ REFUND : "may motivate"
```

## Order snapshot

Every purchased line freezes enough information to stay correct after product edits or archival:

- Product and optional variant identifiers.
- Title, slug, SKU, product type and category context.
- Chosen variation attributes.
- Named add-ons and captured measurements.
- Image reference.
- Unit and line totals in INR and the paid currency, at the exchange rate and mark-up the order keeps (`currencyRecord`). A piece added to an open order later uses that kept rate too, never the rate of the day.
- Resolved promotion and tax lines.
- Whether it can be returned, by the product's own answer or its main category's that day.
- Product status at purchase.

Order history renders from the snapshot, not from the current product.

## Lifecycle separation

### Order

`OrderStatus`: `open` (an admin order kept open to add pieces), `awaiting_payment`, `placed`, `processing`, `packed`, `shipped`, `out_for_delivery` (set only by a connected courier), `delivered`, `not_delivered` (never chosen: every parcel came back or was lost) and `cancelled`. The status machine in `packages/core-domain/src/orders/status-machine.ts` offers only the next steps an order can take and names the reason a step is blocked (for example Packed without a needed invoice address). Every change is kept in the order's history with who made it and the comment. A step asked from a page left open sends the status it was opened on (`from`); when the order has moved on meanwhile, the step is refused with 409 `order_status_changed` (a parcel's step with `parcel_status_changed`), naming the status reached.

When an order is placed, Settings › Order routing chooses the place it goes from, or splits it between two places, before its pieces are kept there. A paid order's pieces are then checked on one stock-out note per place, and each note becomes that place's tax invoice; see [Order fulfilment](/business-flows/order-fulfilment#step-2-the-stock-out-note).

A shop order still `awaiting_payment` 24 hours after Pay was last pressed is cancelled by the shop payment sweep, with the reason "Not paid". Before it cancels, the sweep asks the gateway about every attempt on the order once more, and a payment the gateway has after all places the order instead. Nothing is sent to the shopper; the order's history reads "Cancelled · automatically: not paid within 24 hours", and the shopper's order page says it was cancelled because it wasn't paid. The hours are the named order setting `cancelUnpaidShopOrdersAfterHours` (null never cancels). A waiting shop order is also cancelled straight away when the shopper changes their checkout and pays again for the pieces or with the coupon it holds, as long as no money is on it or on its way. Each order's history then names the other, and the shopper reads that the newer order took this one's place ([Checkout](/business-flows/checkout#a-changed-checkout-takes-the-first-orders-place)). Admin orders follow their payment request's expiry instead, and open orders never cancel by themselves.

An order with money on it, or on its way, is never cancelled as unpaid. The sweep and a changed checkout ask one question about it, core's `MoneyOn`, and ask the part held in the database again inside the transaction that cancels:

| Money on the order                                                                                | The sweep, 24 hours after Pay                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A payment is recorded: received, or a bank transfer still expected                                | Waits for staff. The money stands on **Customer money we hold**, an expected transfer under **Needs attention**                                                                                     |
| A payment link staff sent can still be paid                                                       | Waits until the link ends, then asks again                                                                                                                                                          |
| A gateway has the payment, or the bank is still deciding, or the attempt's gateway can't be asked | Waits, and the order goes under **Needs attention** with the reason `paymentNotFinal`. The mark comes off by itself with the attempt's final answer: paid places the order, not paid lets it cancel |
| The gateway gives no answer just now                                                              | Asked again next round                                                                                                                                                                              |
| Only what the shopper's own wallet or gift card balance paid                                      | Cancelled; the share goes back to its balance in the same step                                                                                                                                      |
| Nothing, or a payment that bounced, failed or was given back in full                              | Cancelled                                                                                                                                                                                           |

The payment status sits beside it (`OrderPaymentStatus`): `unpaid`, `request_sent`, `pending_at_bank`, `paid`, `part_paid`, `paid_ahead`, `due_on_delivery`, `on_account`, `refunded` and `part_refunded`. It is worked out again from every payment after each change. An order whose money went back and is owed again, because a debit note undid its credit note or the bank took the payment in a lost dispute, reads as not paid, part paid or on account, never as refunded.

### Payment attempt

`PaymentState` in `packages/core-domain` has seven values: `pending`, `authorized`, `captured`, `failed`, `cancelled`, `refunded` and `review`. An attempt moves only forward:

| From         | May move to                                                 |
| ------------ | ----------------------------------------------------------- |
| `pending`    | `authorized`, `captured`, `failed`, `cancelled`, `refunded` |
| `authorized` | `captured`, `cancelled`, `refunded`                         |
| `captured`   | `refunded`                                                  |
| `failed`     | `authorized`, `captured`, `cancelled`                       |
| `cancelled`  | `authorized`, `captured`, `refunded`                        |
| `refunded`   | nothing                                                     |
| `review`     | nothing without an operator                                 |

A failed or cancelled attempt can still turn out paid, because money that really moved must be recorded. Nothing moves from paid back to failed. Amounts are whole minor units (paise for INR) in `amountMinor`, and every attempt has its own `attemptId`, sent to the gateway as its order id.

### Shipment

Quote, label, pickup, transit, delivery, failure and cancellation are shipment events, not order or payment fields.

#### Split shipments

An order ships as one parcel by default. Staff may split it: the Shipped step lists every piece still at the shop
with how many go in this parcel (all of them by default), and lowering a number leaves those pieces for a later
parcel. A split can carry an extra delivery charge, prefilled ₹0; anything above ₹0 is added to the order's delivery
and shows as due. The charge is billed on the tax invoice of the parcel sent separately, or on a debit note when that
parcel's pieces were invoiced before. The order page names it on the Shipping charge card (the parcel it is for, who asked and when, due
or paid) and adds it to the Summary's total. Sending the parcel it is for while it is unpaid needs one tick in Send
another parcel; it stays due.

- **Records.** Each parcel is a `Shipment` with its own `status` (`shipped`, `out_for_delivery`, then one of the
  three ends `delivered`, `returned` or `lost`) and `pieces` (`{ lineId, quantity }`). A parcel saved without quantities holds its lines whole
  (`piecesOf` in `core-domain/orders/shipments.ts`). Pieces invoiced from a checked stock-out note left stock when
  that invoice was made, before any parcel; a parcel with no invoice yet has its invoice issued in its own Shipped
  transaction and takes only its own pieces out of stock, at their recorded cost. When the pieces of one tax invoice
  leave in more than one parcel, each parcel travels with a delivery challan that names the invoice
  ([Tax invoices](../accounts/tax-invoices.md#one-invoice-in-several-parcels-delivery-challans)).
- **Status.** The order keeps one status: Shipped once the first parcel leaves. Delivered for the whole order is
  refused while pieces wait for a parcel (`piecesNotShipped`) or while two or more parcels are out
  (`parcelsNotDelivered`); with one parcel left it delivers that parcel too. The last parcel delivered makes the
  order Delivered by itself. A parcel that came back or was lost is closed, not on its way: beside a delivered
  parcel it leaves the order Delivered, and when no parcel reached the buyer the order reads Not delivered
  ([How a parcel ends](./order-fulfilment.md#how-a-parcel-ends)).
- **Routes.** `POST admin/orders/:id/parcels` sends another parcel; `POST admin/orders/:id/parcels/:shipmentId/status`
  moves one parcel forward and/or corrects its courier, number and link (refused once the parcel has ended). A
  connected courier's tracking event goes through the same step (`courierParcelEvent`), recorded as from the courier.
  `POST admin/orders/:id/parcels/:shipmentId/back-on-way` sets a parcel marked by mistake back to Shipped, with a
  reason.
- **Pieces still at the shop.** Once a parcel has left, `POST admin/orders/:id/cancel-waiting-pieces` cancels pieces
  in no parcel: they go back on sale, their line shrinks or goes, and their money comes back on refund vouchers
  (a credit note draft for pieces already on a tax invoice). Refund vouchers refund part of a payment; a later
  Cancel and refund gives back only what is left. When no piece is left to send, a split's extra charge not billed
  yet is dropped too (`extraDeliveryINR` 0 on its parcel, off the order's delivery), so what was paid of it comes back
  with the refund; a live payment link asking more than is then due is cancelled (`cancelBeyondDue`).
- **Returns.** Each delivered parcel has its own return window, from its own delivery day; a return may name its
  parcel (`ReturnStart.shipmentId`).
- **Messages.** `order_shipped` and `order_delivered` carry the parcel's number, its items, the order's items and
  how many have shipped or been delivered (`is_split`, `all_done`). The last parcel, and an order in one parcel,
  go by email and by SMS. A parcel before the last goes by email only: its own SMS wording has no approved DLT template, so
  `PARCEL_SMS_AWAITING_DLT` holds the SMS back.
- **Screens.** The admin order page lists each parcel with its pieces, status, courier and tracking, dates and
  proof; the orders list shows "1 of 2 parcels shipped · 2 of 21 items" under the status. The shop's order page
  shows one block per parcel with its own steps and tracking, and says which parcel holds each piece.
  `e2e/split-shipments.admin.spec.ts` walks the whole flow.

### Customer wallet

Refunds of an order paid through PayPal never go back through PayPal. They go to the customer's wallet, at the order's
own rupee value. The wallet belongs to the customer account, a person or a business account, whether the order came
through the shop or the admin. It is called "Wallet" in the shop and "Customer wallet" in the admin. The wallet is
closed: it is spent only on the shop's own orders, never cashed out, topped up or transferred. The full rules (entry
kinds, routes, the mark-up and set-off) are in [Customer wallet, refund rules and payment disputes](/business-flows/wallet-and-disputes).

- **Record.** One balance per customer (`customerWallets`, in paise) and one entry per document and kind
  (`walletEntries`, unique `key`). The balance moves only together with an entry, by one conditional update that never
  takes it below nothing. The shopper reads it at `GET /storefront/wallet`, staff at `GET /admin/customers/:id/wallet`,
  and a business account's at `GET /admin/businesses/:id/wallet`. The admin's customer page shows it in a **Customer
  wallet** card under the customer's details: the balance, what an open PayPal dispute holds and for which order, and
  each entry with its order, document and note, 20 to a page; there is no Add or Withdraw. Under it, **Owed by the
  customer** lists each lost PayPal dispute that still leaves them owing (what was owed, paid back and left, and a
  write-off waiting), only when there is one (`GET /admin/customers/:id/owed`, `GET /admin/businesses/:id/owed`).
  `walletOwner(buyer)` names whose wallet an order uses: the business account for an order made for a business, else
  the person's customer account; an order with neither (a counter sale with no customer) refuses wallet money.
- **Refunds in.** Cancel and refund, cancelling pieces still waiting, a credit note's Refund now and the shop's own
  automatic refunds all send a PayPal payment (and the wallet's own share of an order) to the wallet. A PayPal
  payment's price carries the PayPal mark-up (6% by default). When the buyer cancels or returns by choice, the wallet
  gets the payment's rupee value and the mark-up stays with the shop. When the shop stops the sale, or the fault is the
  shop's or the courier's, the wallet also gets the mark-up, the rupee value × the order's `currencyRecord.markupPercent`
  (`RefundVoucher.markupINR`). Rupee payments go back the way they came.
- **Paid more than one way.** A refund of an order paid partly from the wallet (or through PayPal) and partly another
  way gives each share back where it came from, in the proportion it was paid: cancelling waiting pieces makes one
  refund voucher per payment (`proRataParts`), and a credit note's Refund now sends the wallet's share to the wallet as
  a refund of its own (`CreditNoteRefund.wallet`, its own voucher) beside the rest, which goes back through the gateway
  or is paid by hand. What one payment has no room left for goes to the others.
- **Books.** The wallet is the `customer_wallet` ledger, a current liability. A refund voucher to the wallet posts
  Dr Customer advances, Cr Customer wallet balances, with any kept charge to Other income. A mark-up given back is
  Dr PayPal mark-up refunded (an indirect expense, role `paypal_markup_refunded`) on the same voucher, and the wallet
  entry notes it. A credit note refunded to the wallet posts Dr Customers, Cr Customer wallet balances. Books that
  lack the ledger get it at the first wallet posting (`LedgerService.ensureRoleLedger`), and keep the name
  they have until someone renames the ledger on Accounts › Ledgers; reports find it by its role. The balance sheet
  reads the ledger once the current report version is installed in Settings › Accounts templates, where it shows as an
  update; until then the statement page names the wallet's ledger as a ledger no line reads.
- **On the invoice.** A wallet payment is a tender (`PaymentMethod` `wallet`), never a discount; the tax invoice keeps
  its full value.
- **In one step.** A shop order cancelled by the shop (pieces sold out before the payment landed, a payment after a
  cancel, or not paid within a day) gives its wallet share back in the same database transaction as the cancel. A
  PayPal payment's refund is its wallet credit, so the voucher that credits the wallet is made in the same transaction
  that marks the payment Refunded; if it fails, nothing changes and the next check of the payment tries again. A late
  payment on an order whose wallet share already went back is refunded, never used to reopen the order.
- **Part refunds.** A payment refunded in part (pieces cancelled before they left) stays Received and records what went
  back, `OrderPayment.refundedINR`, the kept PayPal charge included, so the order's balance stops counting it and a
  later cancel gives back only the rest.
- **A cancelled order owes nothing.** Its balance is worked out from its payments when it is cancelled, and again in
  the same transaction as each refund voucher whose money goes back: Due now and Paid ahead are ₹0, Paid so far is what
  was paid less what went back, and the payment status becomes Part refunded or Refunded. See
  [Refund vouchers](../accounts/refund-vouchers.md#when-a-refund-does-not-go-through).
- **Set-off.** A refund of a business customer's money can be set off against the business's unpaid tax invoices
  instead of being paid out. The refund voucher then has status `kept`, and each share is a payment with method
  `setOff` on the invoiced order.

### Payment disputes and chargebacks

A buyer can dispute a payment with PayPal, or ask their bank to reverse it (a chargeback). PayPal takes the money from
the shop's PayPal balance at once, often below zero, before it investigates. Each case is one record per gateway and
case (`paymentDisputes`). The record's fields, routes and permissions are in
[Customer wallet, refund rules and payment disputes](/business-flows/wallet-and-disputes#payment-disputes-and-chargebacks).

- **Opening (stage 1).** Staff record the case, the amount in the buyer's currency, the rupees PayPal took (its own
  figures) and any fee (`POST /admin/orders/:id/disputes`, `accounts.post`). PayPal's notices (`CUSTOMER.DISPUTE.*`,
  `PAYMENT.CAPTURE.REVERSED` on `POST /payments/paypal/webhook`) and the hourly check of PayPal's list make a draft
  instead, which staff confirm with the same figures (`POST /admin/disputes/:id/confirm`), or discard with a reason when
  it is no dispute of the shop's (`POST /admin/disputes/:id/discard`,
  [Discarding a draft](/business-flows/wallet-and-disputes#discarding-a-draft)). The books: Dr Held by payment
  gateways in disputes, Cr the PayPal ledger (its landing ledger, else Gateway clearing) or the bank PayPal debited; the
  fee to Gateway charges, its GST to input IGST only with PayPal's tax invoice. The disputed payment's money that
  refunds put in the customer's wallet, before the case or while it is open, is held meanwhile and can't be spent
  ([Money held in the wallet](/business-flows/wallet-and-disputes#money-held-in-the-wallet)).
- **The order waits.** While the case is a draft or open, nothing of its order is checked on a stock-out note, invoiced, packed
  or sent, whichever gateway took the payment. Won or discarded ends that; lost keeps it until the order is paid again, or the amount is
  paid back or written off. Staff can let the order go on with a reason (`POST /admin/disputes/:id/let-go`,
  `accounts.post`).
- **PayPal making up its balance (stage 2)** is not booked here; it belongs to the bank and payout screens.
- **Closing (stage 3, `POST /admin/disputes/:id/close`).** Won: what PayPal gives back comes out of the hold, any gap
  goes to Exchange gain or loss, a refunded fee is reversed, and the wallet hold is let go. Lost: the hold becomes the
  customer's refund, settled in turn on the wallet (its money taken back), the payment still held as an advance (it
  reads Refunded), the credit note when the goods came back, and the rest owed by the customer (Chargebacks due from
  customers, read under Trade receivables).
- **After a lost dispute.** Money the customer pays back is taken as Record payment takes a payment
  (`POST /admin/disputes/:id/recoveries`): where it was taken (`placeLocationId`), then the way (cash, UPI, card or a
  transfer) from the Settings › Payment methods rows, with its instrument (a machine, a QR code, a bank account). It
  lands where that row's money lands, else by its kind (cash in the cash ledger, UPI and card in the UPI and card
  clearing, a transfer in the bank set in "Where money lands"); the record keeps the way, the row, the instrument and
  the store, and the order shows "paid ₹2,200 by UPI into HDFC Bank ··4410 · UTR …". A card needs its machine
  (`payment_dispute_card_needs_machine`). Each payment back is a money receipt, numbered in the MR series when it is
  entered and shown at the end of its line; the print icon after it prints it on the active Receipt
  format (`GET /admin/disputes/:id/recoveries/:index/receipt`, `order.index`). Where no payment methods are set up, a
  bank or cash ledger from the books is picked instead (`ledgerId`). What can't be recovered is written off in full,
  GST included, with a reason and a super admin's approval (`POST /admin/disputes/:id/write-off`,
  `POST /admin/disputes/:id/write-off/approve`), posted to Bad debts written off in the month it is approved.
- **Lists.** `GET /admin/orders/:id/disputes` (an order's), `GET /admin/disputes/open` (drafts and open ones, oldest
  first).
- **Worklist.** The Accounts tab lists each draft to confirm, for whoever may post to the books (`dispute_to_confirm`,
  Check, opens the order), and each write-off waiting, for super admins (`write_off_to_approve`): ✓ approves it dated
  today, ✕ declines it with the reason, kept in the order's History, and the staff member may ask again
  (`PaymentDisputesService.worklistRows`, `answerWriteOff`).

### Refunds made in PayPal

Staff can record a refund they made inside PayPal itself, for example after a complaint settled by phone. Nothing is
sent to PayPal or to the customer. The same record takes a dispute PayPal settled or a chargeback by the buyer's bank
(`kind`: `refund`, `dispute`, `chargeback`).

- **Routes.** `POST /admin/orders/:id/paypal-refunds` (`accounts.post`) records one; `GET /admin/orders/:id/paypal-refunds`
  (`order.index`) lists them. Records are kept in `paypalRefunds`, one per PayPal transaction ID and one per document.
- **What it settles.** One document, once:
    - an issued credit note still due, which is then marked paid with method `paypal`;
    - a credit note or refund voucher whose money went to the customer's wallet: the wallet gives that money up (entry kind
      `paid_in_paypal`), and the record is refused if the customer has already spent it;
    - a cancelled order whose PayPal payment is still held, which then reads Refunded.
- **What staff enter.** PayPal's transaction ID and date, the amount in the buyer's currency, the rupees PayPal
  debited, PayPal's fee and the GST on it, where PayPal took the money from (its balance or the linked bank), and the
  reason. PayPal's rate is worked out from the two amounts, never from the shop's rate service.
- **Books.** Dr the side the customer was owed on (Customers after a credit note, Customer advances after a
  cancellation, the wallet's ledger for wallet money); Cr where PayPal took the rupees from (the gateway's landing
  ledger, else Gateway clearing, or the bank it debited). The gap between the two goes to Exchange gain or loss. The fee
  goes to Gateway charges, with its GST to input IGST only when PayPal's tax invoice shows it charged to the shop's GSTIN.

### Money from abroad and export details

Every part of this section applies only while export is on (`exportOn`: Settings › Shipping › Orders abroad set to
standard export). Standard export cannot be chosen in settings
([Shipping rule sets](./shipping-rules.md#orders-delivered-abroad)), so the shop runs with export off: PayPal is the
only way money comes from abroad, orders abroad keep an Indian invoice address and a domestic invoice, and the
screens, records, books, prints and GSTR-1 carry none of the parts below. `AdminOrderDetail.exportOn` and
`exportShipment` are sent only while export is on.

- **Record payment › From abroad.** A second tab beside In India (rupees). Staff type the bank's credit advice:
  currency, amount sent, the bank's rate (₹ per 1 unit), the charges taken out (the foreign banks' in the currency, the
  shop's bank's in rupees), the FIRA or FIRC number and date, and the bank reference. The currency sets the sign on the
  foreign-money boxes; rupee boxes keep ₹. Rupees credited are worked out as the bank does,
  (amount sent − foreign charges) × rate − the shop's bank's charge, read-only, and must match the bank statement. The payment is
  the usual record (`method: bankTransfer`, received, with its receipt number): `currency` and `amount` are the
  buyer's, `amountINR` the amount due it settles, `receivedOn` the FIRA date, and `OrderPayment.abroad` keeps the
  bank's figures. The server works the rupees out again (`remittanceFigures`) and refuses the payment while export is
  off (`abroad_export_off`), as anything but a bank transfer already in (`abroad_bank_transfer_only`), and when the
  charges take everything (`abroad_nothing_credited`).
- **In the books.** The bank is debited with the rupees credited; both banks' charges go to Bank charges, the GST in
  the shop's bank's charge (18%, as the built-in bank charges rule takes it) to input CGST and SGST; the customer is credited
  at the amount due, on their advance or their debt as any receipt; what the money was worth at the bank's rate,
  against that amount, goes to Exchange gain or loss (`foreignReceiptPosting`). Example: $1,200 sent, $15 kept abroad,
  ₹590 the shop's bank's charge, ₹84.6125 a dollar, ₹1,01,076 due: bank ₹99,675.81, bank charges ₹1,769.19, CGST and SGST ₹45 each,
  exchange gain ₹459.
- **Shipped › Export.** A parcel going abroad while export is on needs its shipping bill number and date and the
  customs port code (six letters and digits); refused without them (`export_details_needed`). They are kept on the
  parcel (`Shipment.export`); other parcels never carry them, even when a screen sends them.
- **The export invoice.** Goods going abroad are invoiced to place of supply 96. Under the GSTIN's LUT in force on
  the invoice day the supply is zero-rated: each line keeps its rate and charges no IGST. Without one it pays IGST.
  `TaxInvoice.export` keeps how it went out, the LUT, the order's currency and its rupees per unit (the order's kept
  rate). The print opens its declaration with the Rule 46 endorsement ("Supply meant for export under LUT without
  payment of IGST (LUT ARN …)" or "… with payment of IGST"). The order page's invoice card shows **Export details**
  on such an invoice, which opens its details; an issued invoice is never edited, so they only show. Goods staying in
  the home country under standard export are billed as any sale.
- **GSTR-1.** Table 6A reports each export with its port and shipping bill from its parcel (see
  [GST returns](../accounts/gst-returns.md)).

## Idempotency and callback safety

- Client retries reuse an idempotency key tied to the same priced snapshot.
- Provider callbacks are authenticated and checked against the stored amount, currency, order and attempt.
- Repeated valid callbacks return the existing result.
- A browser return URL is not proof of payment.
- `decidePaymentResult` applies these rules for every gateway. Only a direct status enquiry can change an attempt; a callback is checked against it and against the stored attempt.
- Unknown, mismatched or stale callbacks fail closed and enter an auditable review path.

### Judging a gateway's answer

`decidePaymentResult(attempt, status, callback?)` in `packages/core-domain/src/payments` is the one rule for every gateway. `attempt` is the stored attempt, `status` is the direct enquiry (`fetchPaymentStatus`, where `null` means the gateway has no record), and `callback` is the optional browser return (`verifyCallback`). It answers one of four decisions:

| Decision    | Meaning                                                                        |
| ----------- | ------------------------------------------------------------------------------ |
| `apply`     | Record the returned state and gateway reference on the attempt.                |
| `duplicate` | The attempt already holds this state. Change nothing and answer as before.     |
| `pending`   | No verdict yet. Enquire again later.                                           |
| `review`    | Change nothing and hand the attempt to an operator, with one of these reasons. |

| Review reason                  | When                                                                          |
| ------------------------------ | ----------------------------------------------------------------------------- |
| `attempt-mismatch`             | A report names a different attempt.                                           |
| `currency-mismatch`            | A report's currency differs from the stored attempt.                          |
| `amount-mismatch`              | A report's amount differs from the stored attempt.                            |
| `reference-mismatch`           | The stored, status and callback gateway references disagree.                  |
| `paid-callback-without-record` | The callback claims payment, but the gateway has no record.                   |
| `gateway-flagged`              | The gateway itself marks the payment for review, for example as high risk.    |
| `paid-callback-contradicted`   | The callback claims payment, but the status says failed or cancelled.         |
| `state-regression`             | The status would move the attempt backwards, or a paid attempt reads pending. |

The checks run in that order. Only the status answer can change an attempt, so a re-posted callback, or an old failure arriving after a success, meets the same status and resolves to `duplicate`. The function is pure; the caller applies the decision to the attempt and its order in one transaction.

**Several askers at once.** The return page, the gateway's server notice and the sweep may ask about one attempt at the same moment, and an answer can be on its way while a newer one is saved. An answer writes only its own fields (`PaymentAttemptRepository.answered`), and only while the stored attempt stands in a state that may still make the move (`attemptStatesBefore`). One that comes too late writes nothing, flags nothing and tells nobody: a paid attempt stays paid, and a refund stays on it.

## Ownership and authorization

Customers can read only their own orders. A mismatch returns not-found. The shop reads orders only through `GET /orders/mine` and `GET /orders/mine/:orderNumber`, which take a shop session. Staff read and move orders through `/admin/orders`, with `order.index` to read and, for an order's place, the place rule. A guarded route or a supplied order id is never sufficient authorization.

## Document numbering

`packages/core-domain/src/orders/numbering.ts` renders and checks every number and says which counter a paper takes; counters and the register of issued numbers live behind `NumberAllocatorPort`.

- **Order number:** `ST-YYMM-NNNNNN`, the year and month of the order's date followed by six random digits (`ST-2611-482190`). It never restarts and reveals nothing about volume, and a unique index on the order number refuses a repeat: the order is then saved again under another number, up to five tries (new digits for this format; the next count for a format that counts, whose counter is first moved past the refused one). Its SMS form drops the hyphens (`ST2611482190`).
- **Numbers hung off the order:** shipments `/P1`, returns `/R1`, payment requests `/Q1` (`ST-2611-482190/P1`).
- **GST papers** (tax invoice, credit and debit note, receipt voucher, refund voucher, payment voucher, delivery challan, self-invoice): one series per document type, counted by each GST registration for itself, at most 16 characters, restarting each GST financial year (`RC/26-27/000457`). Whoever numbers one names the registration that issues it.
- **Ordinary papers** (the stock-out note `SN`, the money receipt `MR`, the supplier payment `SP`, journals, purchase and stock papers, payslips): one series each, counted for the company in its books year. The table `PAPER_KINDS` says which kind each paper is and which day is its one date: its own date, or the India day it is issued.
- **Money on an order** takes its paper from what the money is (`MONEY_PAPERS`): a receipt voucher while the order has no tax invoice (an advance), a money receipt once it has one. Wallet money, held money and gift card balance used on an order take a receipt voucher.
- **The register.** Every number issued is written to `issuedNumbers` with its series, scope, year and the record that holds it, in the same transaction as its counter.
- **Taken inside the save:** a number is issued only when the document is final, in the same transaction, so drafts and failed saves never use one up. A cancelled document keeps its number.
- **Formats are settings,** checked when set and locked once the first number is issued.

## Failure matrix

| Situation                               | Order                                      | Payment                        | Customer experience                    |
| --------------------------------------- | ------------------------------------------ | ------------------------------ | -------------------------------------- |
| Provider handoff fails                  | Stays pending or abandoned                 | Attempt failed or not started  | Retry safely without a duplicate order |
| Browser closes                          | Pending state remains                      | Await callback or status check | Resume from account or order status    |
| Callback delayed                        | Not marked paid from browser return        | Pending                        | Explain processing and poll safely     |
| Return lost while API is down           | Pending state remains                      | Settled by status enquiry      | "Confirming your payment" page         |
| Amount mismatch                         | Not fulfilled                              | Flagged or failed              | Safe generic message; operator alert   |
| Duplicate callback                      | No duplicate transition                    | Existing result returned       | Stable confirmation                    |
| Stock changed before initiation         | Not initiated                              | None                           | Return to corrected checkout           |
| Never paid                              | Cancelled 24 hours after Pay               | Asked once more, none taken    | No message; order page says "not paid" |
| Paid after the not-paid cancel          | Placed if every piece is still free        | Kept, or refunded in full      | Order confirmed, or sold-out refund    |
| Checkout changed and paid again         | Cancelled; the newer order takes its place | Asked once more, none taken    | Order page names the newer order       |
| Paid after a newer order took its place | Stays cancelled                            | Refunded in full               | Refund; the newer order stands         |

## Limitations

- Tax invoices are issued only while the `tax_invoices` feature switch (Settings › Features) is on; with it off, issuing is refused as `tax_invoices_off`.

## Debugging checkpoints

1. Trace the checkout snapshot id and idempotency key.
2. Check the server-derived gateway and paid currency.
3. Inspect the order and the payment attempt separately.
4. Verify the provider signature, amount and currency.
5. Inspect the status timeline and audit records.
6. Confirm ownership and permission checks.
7. Never rely on the browser success page.

## Provider documents

Provider reference material is under [Payments](/payments):

- [CCAvenue](/payments/ccavenue): the INR gateway role.
- [Razorpay](/payments/razorpay): the second INR gateway id, with no adapter.
- [PayPal](/payments/paypal): the non-INR role.
