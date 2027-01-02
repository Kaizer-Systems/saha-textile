---
title: Admin ordering, zones and payments
description: The overview of orders in the admin, covering what an order is and the path it takes from Create order or the shop's Pay to a delivered parcel, with the pages that own each part, the customer messages, the order settings and how a shop order is paid.
status: scaffolded
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: admin orders overview create order order page fulfilment routing zones payments payment request customer messages order settings open orders paying at the shop checkout quote order_confirmed order_shipped
source_of_truth:
    - packages/contracts/src/order.ts
    - packages/contracts/src/order-admin.ts
    - packages/contracts/src/order-payment.ts
    - packages/contracts/src/price-zone.ts
    - packages/contracts/src/checkout.ts
    - packages/core-domain/src/orders/zone-pricing.ts
    - packages/core-domain/src/orders/status-machine.ts
    - packages/core-domain/src/orders/order-notices.ts
    - packages/core-domain/src/orders/coupon-engine.ts
    - apps/api/src/admin-orders/admin-orders.service.ts
    - apps/api/src/admin-orders/order-moved.ts
    - apps/api/src/admin-orders/admin-order-create.service.ts
    - apps/api/src/admin-orders/order-stock.ts
    - apps/api/src/admin-orders/payment-requests.service.ts
    - apps/api/src/admin-orders/open-orders.service.ts
    - apps/api/src/admin-orders/order-notices.service.ts
    - apps/api/src/shop-checkout/shop-checkout.service.ts
    - apps/api/src/shop-checkout/shop-payments.service.ts
    - packages/core-domain/src/orders/shop-payment.ts
    - packages/core-domain/src/orders/shipments.ts
    - packages/contracts/src/order-settings.ts
    - apps/api/src/admin-orders/admin-orders.controller.ts
    - apps/api/src/orders-setup/orders-setup.controller.ts
    - apps/api/src/orders-setup/order-settings.service.ts
    - apps/api/src/orders-setup/zones.service.ts
    - apps/api/src/orders-setup/businesses.service.ts
    - apps/api/src/orders-setup/coupons.service.ts
    - apps/api/src/orders-setup/document-numbers.service.ts
    - apps/api/src/addresses/address-book.controller.ts
---

# Admin ordering, zones and payments

An order is one buyer's purchase: its lines, its addresses, its money and its parcels, under one order number. Orders arrive three ways: a shopper pays on the website, staff make one on **Orders › Create order** for a shop customer or a business, or a store sells at its counter. From there every order takes the same path in the admin: it gets the place it goes from, its pieces are checked, it is invoiced, it ships and it is delivered. The rules live in `packages/core-domain/src/orders`; the API enforces them on every request, and the screens only show the answer.

This page is the map of that area. Each part has its own page.

## The pages

| Subject                                                                      | Page                                                                                                                   |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| The orders list, the order page and its cards, payments and payment requests | [Orders list and order page](../admin/orders-list-and-order-page.md)                                                   |
| Making an order for a customer or a business, the checkout, open orders      | [Create order](../admin/create-order.md)                                                                               |
| Which location an order is sent from, Assign location                        | [Order routing](../admin/order-routing.md)                                                                             |
| The stock-out note, the tax invoice, parcels, challans, cancelling           | [Order fulfilment](./order-fulfilment.md)                                                                              |
| Locations, Works here and Can only look, the place mark on every route       | [Locations](../admin/locations.md)                                                                                     |
| Businesses, their credit and standing, and price zones                       | [Businesses and zones](../admin/businesses-and-zones.md)                                                               |
| Selling at a store's counter                                                 | [Counter sales](../accounts/counter.md)                                                                                |
| The shop's checkout and Pay                                                  | [Checkout](./checkout.md)                                                                                              |
| How orders and payments relate, gateways, disputes                           | [Payment and order lifecycle](./payment-and-order-lifecycle.md)                                                        |
| The wallet, refund rules and disputes                                        | [Customer wallet, refund rules and payment disputes](./wallet-and-disputes.md)                                         |
| Returns, credit notes and refund vouchers                                    | [Returns and credit notes](../accounts/returns-and-credit-notes.md), [Refund vouchers](../accounts/refund-vouchers.md) |
| Tax invoices and delivery challans in the books                              | [Tax invoices](../accounts/tax-invoices.md)                                                                            |
| Coupons                                                                      | [Coupons](../admin/coupons.md)                                                                                         |
| Order and document numbers                                                   | [Document numbering](../admin/document-numbering.md)                                                                   |

## An order from start to finish

| Stage                  | What happens                                                                                                                                                           | Status afterwards                |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| The order is saved     | The server prices the cart, takes the order number, gives the order its place by order routing and keeps its pieces there.                                             | Awaiting payment, Placed or Open |
| The money arrives      | A gateway payment, a payment typed by staff, the wallet, held money, cash on delivery or a business's account settles it. The customer gets **Order confirmed**.       | Placed                           |
| The pieces are checked | Each place the order goes from has a stock-out note. Staff take each piece off the shelf and mark it Good or Can't go.                                                 | Processing                       |
| The invoice is made    | Each checked note becomes its place's tax invoice, for the good pieces only. Money paid for pieces left out is held for the buyer.                                     | Packed                           |
| A parcel leaves        | Staff type the courier and tracking number. Pieces may leave in several parcels, each with its own status and, when it carries part of an invoice, a delivery challan. | Shipped                          |
| The parcel arrives     | Delivered once every piece has shipped, no parcel is on its way and one reached the buyer. Not delivered when every parcel came back or was lost.                      | Delivered, or Not delivered      |

An order can be cancelled until its first parcel leaves; how depends on whether it is paid and invoiced ([Cancelling](./order-fulfilment.md#cancelling)).

## Business zones

Every business that buys from the shop has one zone, its buyer level. **RETAIL** is the system zone with no rules: a business on RETAIL pays the shop's price, sale events included. Other zones price each piece by rules written in a rule builder, for orders staff place; the shop's own prices never change. A coupon applies to a zone-priced line only when the coupon's **Usable on zone prices** switch is on, and to sets while its **Sets (bundles)** switch is on.

A category that a zone's rule or a coupon names can't be deleted while the rule or coupon can still count: see [the catalogue's setup](../admin/catalogue-setup.md).

The rules and the screens are in [Businesses and zones](../admin/businesses-and-zones.md#how-a-zone-prices-a-piece).

## Kept stock

An item counts the pieces kept for orders (`stock.reserved`). Free to sell is on hand, less held pieces, less kept pieces, wherever the shop and the stock screens read stock. An order made in the admin keeps its pieces from the moment it is saved, paid or not, until a line is removed or the order is cancelled. A shop order keeps its pieces for 15 minutes from Pay, and for good once it is paid. Pieces are kept at the place the order goes from and let go of where they were kept. The details are in [Order fulfilment](./order-fulfilment.md#step-1-the-order-gets-its-place-and-keeps-its-pieces) and [Order routing](../admin/order-routing.md).

## The stock-out note and the tax invoice

A paid order is checked before it is invoiced. The order page shows one stock-out note for each place the order goes from. Staff mark each piece **Good** or **Can't go**, and **Make the tax invoice** turns the checked note into that place's tax invoice, for the good pieces only. A line is invoiced once; a piece left out stays on its order, and the money paid for it is held for the buyer. The whole flow, with its routes and refusals, is in [Order fulfilment](./order-fulfilment.md).

### Cancelling after the invoice

An order whose tax invoice is made but which no parcel has taken is cancelled with **Cancel and refund**, which is always a credit note there: each invoice gets a "not sent" credit note in the same transaction, the pieces go back into stock at the cost the invoice recorded, and the money goes back from the note. See [Cancelling](./order-fulfilment.md#cancelling).

## Payments

An order is paid in one or more of these ways, each a payment record of its own:

- **Through a gateway**: the shop's Pay, or a payment request staff send from the order (the INR gateway for rupees, PayPal for other currencies).
- **Typed by hand**: UPI, card, bank transfer or cash on delivery, in rupees, with its reference and receipt number.
- **From a balance**: the customer's wallet, a gift card, or money held on an earlier order.
- **On account**: a business's credit, charged from its tax invoices and lowered by every payment on the order.

Recording a payment, payment requests and the pay link are in [Orders list and order page](../admin/orders-list-and-order-page.md#payments); the payment cards of Create order in [Create order](../admin/create-order.md#the-payment-cards); where a method, a machine or a bank account is set up in [Payment methods](../accounts/payment-methods.md).

## Customer messages

An order change tells the customer only at the steps below, through `NotificationPort` (MSG91), and only after the change is saved, so nothing goes out for a change that was rolled back. A message that fails is kept in the message outbox and never undoes the change.

| Change                                                                                                              | Message                   | Channels   |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------- | ---------- |
| Placed: by its payment, at Create order (paid, cash on delivery or on account), or when an open order closes placed | `order_confirmed`         | Email, SMS |
| Shipped (with the courier, tracking number and link)                                                                | `order_shipped`           | Email, SMS |
| Delivered                                                                                                           | `order_delivered`         | Email, SMS |
| Cancelled                                                                                                           | `order_cancelled`         | Email, SMS |
| A shop payment arrived after a piece sold, and was refunded in full                                                 | `order_refunded_sold_out` | Email, SMS |
| A shop payment reached an order already cancelled, and was refunded                                                 | `refund_processed`        | Email, SMS |
| A shop payment the bank or gateway refused (not one the shopper cancelled)                                          | `payment_not_completed`   | Email, SMS |
| Money received on an order already placed, by hand or through a payment request                                     | `payment_receipt`         | Email      |
| A receipt on a business's customer account, to its accounts contact                                                 | `payment_receipt`         | Email      |

- **Who it goes to:** the billing contact: the buyer's email, and the billing address's mobile. The SMS goes to a mobile in any country: an Indian number through DLT, a foreign one through MSG91's international route with the same template. Core's `smsDestination` takes `+` and 8 to 15 digits (an Indian number still +91 and 10 digits starting 6 to 9). The SMS has the order number without hyphens (`ST2611482190`) and amounts in whole rupees.
- **A parcel that isn't the last** of its order goes by email only: its Shipped and Delivered messages have no approved SMS text of their own. The last parcel, and an order in one parcel, send both.
- **The history** shows a chip for each message under its change: **Email** or **SMS** once it went, "Email: Waiting" while it is still to go, "Email: Failed" when it could not be delivered, and none for one held back on purpose, such as a message switched off in Settings › Communications ([History](../admin/orders-list-and-order-page.md#history)).
- **Not sent automatically:** a payment that places an order gets Order confirmed, not a second receipt; payment requests are sent by the gateway itself, and the shop's own payment-link SMS and email go only when staff press **Send as SMS** or **Send as email**.
- **Email variables** are formatted by the server (money, dates, the shipping reason in the shop checkout's words); item lists and yes/no flags are passed to MSG91 as JSON for the templates' `{{#each}}` and `{{#if}}`.

## Order settings

The order settings (`OrderSettings`, one document saved with a `revision`) have no admin screen. `GET` and `POST /admin/order-settings` read and save them (`setting.index`, `setting.edit`); a save names the revision it was edited from and is refused when someone else saved first.

| Field                                      | Default                | Meaning                                                                                                     |
| ------------------------------------------ | ---------------------- | ----------------------------------------------------------------------------------------------------------- |
| `adminPaymentMethods`                      | all on                 | Which payment cards Create order offers: payment link, UPI, bank transfer, cash on delivery, on account.    |
| `manualPaymentCurrency`                    | `homeCurrencyOnly`     | Payments typed by staff are in rupees only, or in the order's currency.                                     |
| `businessAccounts`                         | on                     | Business credit and orders on account.                                                                      |
| `paymentLinkDays`                          | 7 (1 to 30)            | How long a rupee payment request lasts.                                                                     |
| `foreignLinkHours`                         | 24 (1 to 72)           | How long a request in another currency keeps its price.                                                     |
| `cancelUnpaidShopOrdersAfterHours`         | 24 (1 to 720, or null) | A shop order unpaid this long after Pay was last pressed is cancelled as "Not paid"; null never cancels.    |
| `holdAdminOrderPieces`                     | `fromSave`             | Stored only. Nothing reads it: an admin order always keeps its pieces from save.                            |
| `inrGatewayForeignCards`                   | off                    | Whether the rupee gateway takes cards issued abroad.                                                        |
| `warnIndiaBillingForeignCurrency`          | on                     | Warn before a request in another currency to a buyer billed in India.                                       |
| `openOrders`                               | on, no reminder        | Open orders, with an optional reminder after 1 to 365 days.                                                 |
| `importDutyNotice`                         | `off`                  | The import duty notice at the shop's checkout: `off`, `buyerPaysOnDelivery` or `wePay`.                     |
| `eInvoiceRequired`, `eWayBillThresholdINR` | on, none (not read)    | Whether Shipped waits for the IRN. The e-way bill waits on Rule 138's limit from `RS-GST`, not this figure. |
| `paypalCancelChargePercent`                | 6 (0 to 25)            | Kept when an order paid through PayPal is cancelled before it ships.                                        |
| `refundReaskAfterMinutes`                  | 60 (5 to 1440)         | How long before the timed job asks a gateway again about a refund still waiting for its answer.             |
| `creditReminders`                          | see the link           | When [payment reminders](../accounts/tax-invoices.md#when-a-reminder-goes) of an invoice on credit go.      |
| `refundWaitingWorklistAfterDays`           | 3 (1 to 60)            | A refund with no answer this many days after its voucher was made goes on the Worklist.                     |
| `outForDeliveryOnlyFromCourier`            | on                     | "Out for delivery" is set only by a connected courier.                                                      |

### A setting that cannot be read

A saved setting that does not fit its field in the table is never replaced by the default. The other settings stay as they were saved, and whatever needs the unreadable one waits:

- **The API** refuses the request that needs it with a 503, code `order_settings_unreadable`, naming the setting in `params.setting`, and logs the reason. A request that does not need it goes on: with `importDutyNotice` unreadable, a delivery in India is still sold and one abroad is not. The timed jobs that need it (unpaid shop orders, refunds asked about again, payment reminders) fail that round and say so in their own log.
- **An order's page and the orders list** still open when the setting is only shown there (`paypalCancelChargePercent`, the reminder of `openOrders`); it is left out.
- **The Worklist** has a row under **Setup to finish** that names the settings ([Worklist](../admin/worklist.md)), and the Release Console lists them under **Attention**, from `unreadableSettings` in `GET /ops/switches`.
- **`GET /admin/order-settings`** names them in `unreadable` and shows each at its default. Saving the settings puts them right, over the revision the record has; the audit log names them in `putRight`. A saved `paypalCancelChargePercent` that cannot be read is saved over by the Administrator role only, as any change to it.

Nothing saved yet is not an error: the defaults apply until the first save.

## Order setup routes

The setup screens read and write through `apps/api/src/orders-setup`. Each area's page lists its routes in full.

| Area                         | Routes under                                | Permissions                                                                    | Page                                                           |
| ---------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| Coupons                      | `/admin/coupons`                            | `coupon.index`, `coupon.create`, `coupon.edit`, `coupon.destroy`               | [Coupons](../admin/coupons.md)                                 |
| Zones                        | `/admin/zones`                              | `price_zone.index`, `.create`, `.edit`, `.destroy`                             | [Businesses and zones](../admin/businesses-and-zones.md#zones) |
| Businesses                   | `/admin/businesses`                         | `business.index`, `.create`, `.edit`, `.credit`, `.hold`, `.assign`, `.settle` | [Businesses and zones](../admin/businesses-and-zones.md)       |
| Order settings               | `/admin/order-settings`                     | `setting.index`, `setting.edit`                                                | This page                                                      |
| Document numbers             | `/admin/order-settings/numbering`           | `setting.index`, `setting.edit`                                                | [Document numbering](../admin/document-numbering.md)           |
| A customer's saved addresses | `/admin/customers/:customerId/address-book` | The customer page's own                                                        | [Customers](../admin/customers.md)                             |

`DocumentNumbersService` issues each number inside the save that makes the document, so a draft or a refused save never uses one up.

## Paying at the shop

The checkout page is for signed-in shoppers: guest checkout is not offered, so a guest who opens it is sent to sign in and comes back after. The pay page behind a payment link (`/pay/<token>`) stays open to anyone with the link.

**Pay** (`POST /storefront/checkout/place`) saves the order from the same figures the quote showed, takes its number, holds its pieces for 15 minutes and sends the browser to the gateway: the INR gateway for rupees, PayPal for any other currency. New addresses ticked **Save to my addresses** are saved in the same step as the order, unless the customer has them already. The same key pressed again reuses the order: a double press gets the same hand-off, and a press after an unfinished payment holds the pieces again and starts a new attempt.

- **Attempts.** Each press is an attempt with its own id (`ST2611482190-1`, `-2`…), sent to the gateway as its order id. The attempt keeps the amount and currency it was sent, PayPal's order id, the gateway's reference once known, and when to ask again.
- **Answers.** CCAvenue's return (`POST /payments/ccavenue/return`, then the shop's return page), its order status echo (`POST /payments/ccavenue/notify`), PayPal's return through the shop's return page, and PayPal's webhook (`POST /payments/paypal/webhook`, checked with `PAYPAL_WEBHOOK_ID` over PayPal's own bytes) all only name an attempt. The status enquiry decides, through core `decidePaymentResult`.
- **Paid within the hold.** The payment is recorded once by its gateway reference, with a receipt number and, for PayPal, PayPal's own rate, fee and rupees received. The order is placed, its pieces leave the shopper's bag and its coupons count as used.
- **Paid after the hold ended.** The pieces are held again when every one is still free and the order is placed. Otherwise the whole payment is refunded through the gateway with the shop's own refund reference, the order is cancelled and the sold lines are named for the cart popup. Backorders are not supported.
- **Failed or cancelled.** The hold is let go at once and the shopper is back on the checkout, where a popup opens over the page: after PayPal, **Please choose your currency** with ₹ first for buyers billed in India; after the INR gateway refuses a card from abroad, **Switch to your region's currency**. With no popup, a line above Pay says the payment didn't go through. See [Checkout](./checkout.md#pay-and-the-return).
- **Review.** An answer that doesn't add up (another amount or currency, a paid return with no record yet) changes nothing: the attempt keeps its state, the order shows **Payment to check** under Needs attention, and the enquiry keeps running, since a CCAvenue return can arrive before its status record.
- **The sweep.** Every minute the API asks again about pending attempts (2, 5, 10, 15, 30 and 60 minutes after Pay, then hourly for two days) and lets go of holds whose 15 minutes ran out, after one last enquiry.

## The shop checkout quote

For a signed-in shopper's own cart the quote returns the shipping line with its reason, the optional **Address in India** step when both addresses are abroad on the export-off path, coupons, a quiet "Pay in ₹ instead" note for buyers billed in India paying in another currency, the currency picker with the buyer's own currency first while the INR gateway doesn't take cards issued abroad (an order setting), and the reason Pay stays off: an empty cart, a line problem, a piece that can't go to the delivery country, delivery abroad not offered, or no gateway for the currency.

## Credit reminders

The tax invoice of an order on account keeps the business's credit days of that day and the day its money is due, counted from the invoice date. **Send tax invoice** on the order page emails the invoice to the business's accounts contact, and starts the reminders: while money is still due, an email with the invoice attached goes weekly from that first send, then 7 and 3 days before the due day, on it, and every other day past it, at most one message a day. The message has its own switch in Settings › Communications, which starts on. See [Tax invoices](../accounts/tax-invoices.md#an-invoice-on-credit-and-its-reminders).

## Limitations

- The order settings have no admin screen.
- No courier is connected: parcels are booked outside the software and their details typed in.
- Guest checkout is not offered on the shop.
