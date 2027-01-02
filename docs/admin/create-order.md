---
title: Create order
description: Orders › Create order in the admin, covering the buyer, the product cards and their stock, the cart, the checkout with addresses, coupons, wallet, held money, the payment cards and the order date, what Place order checks and writes, open orders, and the routes, settings and refusals behind the screen.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: create order admin order cart product cards zone price variant set bundle metre checkout delivery address billing address Indian invoice address coupon wallet held money payment link UPI card bank transfer cash on delivery on account keep the order open order date keyed later orderedOn place order idempotency credit limit override cart_problems method_off checkout_amount_changed
source_of_truth:
    - packages/contracts/src/order-admin.ts
    - packages/contracts/src/order-payment.ts
    - packages/contracts/src/order-settings.ts
    - packages/core-domain/src/orders/payment-policies.ts
    - packages/core-domain/src/orders/whole-rupees.ts
    - packages/core-domain/src/orders/order-totals.ts
    - packages/core-domain/src/orders/coupon-engine.ts
    - apps/api/src/admin-orders/admin-orders.controller.ts
    - apps/api/src/admin-orders/admin-cart.service.ts
    - apps/api/src/admin-orders/admin-order-create.service.ts
    - apps/api/src/admin-orders/open-orders.service.ts
    - apps/api/src/admin-orders/order-stock.ts
    - apps/admin/src/app/features/order/create-order
    - apps/admin/src/app/features/order/checkout
---

# Create order

**Orders › Create order** is where staff make an order for someone who did not buy on the website: a customer who wrote on Instagram or WhatsApp or phoned, or a business that buys on its own prices and on credit. The screen builds a cart, prices it on the server exactly as the shop prices a bag, and places the order with its payment. It needs **Create order** (`order.create`).

The same screen sells at a store's counter when **Sold at the counter** is switched on; that mode is described in [Counter sales](../accounts/counter.md#counter-mode). This page covers the online order.

## Concepts

| Word         | Meaning                                                                                                                                                                  |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Buyer        | A shop customer (`person`, by `customerId`) or a business (`business`, by `businessId`). A business must have "Buys from us" on.                                         |
| Zone         | A business's buyer level, which prices each piece by its rules. A business on RETAIL pays the shop's price. See [Businesses and zones](./businesses-and-zones.md#zones). |
| Online order | An order that leaves by courier. Its cards count the free stock at every location that ships online orders, as the website does.                                         |
| Kept pieces  | An order made here keeps its pieces from the moment it is saved, paid or not, until a line is removed or the order is cancelled.                                         |
| Open order   | An order kept open so the buyer can collect pieces over weeks and take them in one parcel.                                                                               |
| Quote        | The server's priced summary of the checkout. The screen shows it and sends the same request to Place order.                                                              |

## Step 1: the order screen

`/order/create` has the buyer card on top, the product cards on the left and the cart on the right.

### Who the order is for

- **Order for** switches between **Shop customer** and **Business**.
- A shop customer is found by name, phone or email, searched on the server as staff type (`GET /admin/orders/customers`). **Add customer** opens the customer form in a pop-up.
- A business is found by name, phone or GSTIN (`GET /admin/businesses/buyers`). **Add business** opens the business form in a pop-up on the same screen; the business saved becomes the buyer and the order being built stays. A business saved with "Buys from us" off cannot be the buyer.
- A business shows its credit ("Credit: ₹40,000 available of ₹1,00,000 · 30 days"), its standing, its zone and the GSTIN its invoices go to.
- **Currency** can be switched at any time; the cart is priced again. Amounts in another currency use the stored rate plus the PayPal markup. A payment taken by hand is always in rupees, at rupee prices.

### The product cards

The cards (`GET /admin/orders/cards`, 24 to a page, with a search by name or SKU and the category list) are priced for the chosen buyer and currency.

| On the card                                | Meaning                                                                                                                           |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| "31 online · ships from Barasat warehouse" | Free pieces at the locations that ship online orders, and the location the piece would go from.                                   |
| "None in places that ship"                 | No shipping location has a free piece, and a store that does not ship online does.                                                |
| "0 in stock", **Out Of Stock**             | No free piece anywhere.                                                                                                           |
| **Price not set for this zone**            | The buyer's zone has no price for the product. The card is greyed and cannot be added.                                            |
| **Add**                                    | Adds one piece of a product without variants.                                                                                     |
| **Choose a colour or design**              | Opens the variant list, each variant with its stock and its price for this buyer (`GET /admin/orders/cards/:productId/variants`). |
| **Configure**, "3 sets possible"           | A set: opens the pop-up to pick its pieces, sizes and extras.                                                                     |
| "₹450 per m", "12.5 m in stock"            | Cloth sold by the metre. It is added at its shortest cut and counted in tenths of a metre.                                        |

The note above the cards reads "Stock from every location that ships online orders. The location in your header does not change it." Hovering a card, right-clicking it, or a long press on a tablet or phone shows where its stock is and offers **Request stock**; see [Order routing](./order-routing.md#stock-on-create-order).

### The cart

The cart lists each line with its picture, options, add-ons such as stitching at the price charged, measurements, and the pieces of a set beneath it. Quantity is changed with the − and + buttons. Under each line the cart says where it would go from ("Goes from Barasat warehouse"); with two places it says "Goes from two places. Two parcels and two tax invoices. Delivery is charged once."

The totals show **Subtotal**, **Shipping** ("At checkout") and **GST** ("Included": prices include GST). **Proceed to Checkout** stays off until a buyer is chosen.

The order being built is kept for the browser tab, so going to the checkout and back, or reloading, keeps it. Prices are never kept: the server prices the cart on every change (`POST /admin/orders/cart`). When it can't, the totals are dashes and the cart shows the server's reason above them, or **Try again** when there is none.

A line the server cannot sell carries a `problem`:

| Problem        | Meaning                                    | Place order                  |
| -------------- | ------------------------------------------ | ---------------------------- |
| `limited`      | Fewer pieces are free than were asked for. | Allowed; the screen says so. |
| `out_of_stock` | No piece is free.                          | Refused (`cart_problems`).   |
| `unavailable`  | The product or variant cannot be sold.     | Refused (`cart_problems`).   |
| `noZonePrice`  | The buyer's zone has no price for it.      | Refused (`cart_problems`).   |

## Step 2: the checkout

`/order/checkout` asks the server for a quote on every change (`POST /admin/orders/checkout/quote`) and shows its answer.

1. **Buyer.** The chosen buyer, with **Change**. A business shows its standing: with credit on hold it can still order and pay by link, UPI, bank transfer or cash; a blocked business cannot order at all.
2. **Delivery address.** Pick one of the buyer's saved addresses (`GET /admin/orders/buyer-addresses`), or **Add new** and type one with the country's own rules (the State list, the phone code, what the postal code is called; in India the PIN code fills the city and State). A new address is saved to a customer's addresses only when **Save to the customer's addresses** is ticked and named.
3. **Billing address.** **Same as delivery address** unless unticked. A business's GST invoice carries its legal name and GSTIN.
4. **Indian invoice address** (optional). Shown when both addresses are outside India and the shop does not export. Left empty, the order says "Invoice address needed" and cannot be packed until staff add it on the order page.
5. **Delivery.** The shipping charge with the reason and the rule set that priced it ("Priced by … version 3."). A piece that cannot go to the address names itself and stops Place order.
6. **Wallet.** Shown when the buyer's wallet holds a balance. The step starts ticked and staff may untick it. It takes the smaller of the balance and what is due.
7. **Payment.** One card for each method (below).
8. **Checkout summary.** **Subtotal**, each coupon as its own line, **Shipping**, **GST** (Included), **Round off** when the cart leaves paise, **Already paid** (wallet and held money), **To pay now** and **Total**, in the order's currency with the rupee figure beside it for another currency.
9. **Order date.** The day the order was taken, on today at the start (below).

### Coupons

**Apply a coupon** opens the coupons this order can use (`POST /admin/orders/checkout/coupons`), each with what it would take off, and the others with why they cannot be used. A code can also be typed. Up to five codes go on one order. A coupon applies to a zone-priced line only when its **Usable on zone prices** switch is on, and to sets while its **Sets (bundles)** switch is on. The engine is the shop's own ([Coupons](./coupons.md)).

### Whole rupees

The total is a whole rupee: under 50 paise goes down, 50 paise and over goes up. The quote carries the paise as `totals.roundOffINR` and the summary shows a **Round off** row. The wallet and held money pay whole rupees unless they cover everything. See [Checkout](../business-flows/checkout.md#whole-rupees).

### Money held on another order

When Create order is opened from an order's **Held** card with **Use it for another item**, the checkout counts that money first ("₹2,100 is already paid. It was held on order ST-… for the piece that couldn't go."). It is rupees only and only for the same buyer. **Send it in the same parcel as ST-…** is offered while the first order still has pieces in no parcel and both orders go to the same delivery address; ticked, the new order is not charged delivery. **Don't use it on this order** leaves the money held.

### The payment cards

| Card                    | What it does                                                                                                                                                                                                                                                                                                                    | The order starts as               |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| **Payment link**        | The gateway sends its own payment request: the INR gateway for rupees, PayPal for any other currency. A rupee request lasts the days set in `paymentLinkDays` (7 by default); a request in another currency keeps its price for the hours set in `foreignLinkHours` (24 by default). The card shows "Valid until" with the day. | Awaiting payment                  |
| **UPI**                 | Paid to the shop's UPI ID; staff type the UPI reference and the day.                                                                                                                                                                                                                                                            | Placed when it covers the total   |
| **Card**                | Paid on one of the shop's card machines; staff pick the machine and type the approval code. A card always needs a method from Settings › Payment methods.                                                                                                                                                                       | Placed when it covers the total   |
| **Bank transfer**       | NEFT, RTGS or IMPS; staff type the UTR. A transfer that has not arrived places the order as Awaiting payment, and it is marked received from the order later.                                                                                                                                                                   | Placed, or Awaiting payment       |
| **Cash on delivery**    | Collected by the shop's own staff on hand delivery, or by the courier's cash-on-delivery service.                                                                                                                                                                                                                               | Placed, payment "Due on delivery" |
| **On account**          | A business's credit. The summary shows the limit, what is used, what this order leaves to pay (after the wallet and held money), what is available after it and the day payment is due.                                                                                                                                         | Placed, payment "On account"      |
| **Keep the order open** | Nothing is paid. The pieces are kept and the order stays open.                                                                                                                                                                                                                                                                  | Open                              |

UPI, Card and Bank transfer are picked from the rows of Settings › Payment methods, then the machine, QR code or bank account, and the place the payment was taken at; the payment keeps those names ([Payment methods](../accounts/payment-methods.md#where-payments-are-marked)). The day a payment was received is picked from the calendar and starts on today in India by the server's clock. A bank transfer is asked its day once **It's in our account** is chosen; one still to come has none, and **Mark received** on the order asks it later. It can be any day from the order's own date to today (`date_before_event`, `date_after_today`): for UPI money of the evening before, pick the evening's day as the **Order date** too. Staff without `accounts.post` date it back only as many days as the date rules allow (`date_past_role_limit`). When the month of that day is shut for receipts, Place order asks `Book it on <day>?` with the first open day: on a yes the order is saved with the payment keeping its own day and its entry in the books dated the day named; on a no nothing is saved and the checkout stays as typed ([Who accepts the first open day](../accounts/periods-and-locks.md#who-accepts-the-first-open-day)). What the wallet or held money pays is of today and keeps today. A typed payment may be less than the total, which leaves the rest due. With the wallet or held money taken first, a typed payment may cover only what is left.

A card that cannot be used is greyed with its reason, from `methodsOff` in the quote:

| Reason            | Meaning                                                                                                                                                   |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `switchedOff`     | The method is off in the order settings (`adminPaymentMethods`), or open orders are off.                                                                  |
| `noPermission`    | Keep the order open needs `order.open`.                                                                                                                   |
| `notABusiness`    | On account is only for businesses.                                                                                                                        |
| `accountsOff`     | Business accounts are switched off (`businessAccounts`).                                                                                                  |
| `blocked`         | The business is blocked.                                                                                                                                  |
| `creditOnHold`    | The business's credit is on hold.                                                                                                                         |
| `overLimit`       | The order goes over the credit limit. **Allow once** needs the credit override permission (`business.approve`) and a reason of at least three characters. |
| `foreignCurrency` | With `manualPaymentCurrency` set to `orderCurrency`, UPI, card, bank transfer and cash on delivery are off for an order in another currency.              |

The quote also carries `warnings`: `indiaBillingForeignCurrency` (a buyer billed in India asked in another currency, which PayPal India refuses; the screen offers **Switch to ₹**, which quotes the same cart in rupees; an order already placed is [made again](./orders-list-and-order-page.md#switch-an-order-to-rupees) instead) and `smsNotIndianMobile` (the billing mobile is not Indian, so no SMS goes).

### The order date

An order taken on the phone in the evening may be keyed the next morning. **Order date**, above the button, starts on today in India by the server's clock, and an earlier day can be picked from the calendar. Its limits are the date rule `order.orderedOn` ([where it is checked](#place-order)): from the start of the books to today, and in no closed or finalised year. The calendar greys the days of such a year, and the server refuses them again. A locked month and a month whose GST return is filed take it, since the order's day posts nothing: its payment and its tax invoice follow their own days.

An order given an earlier day:

- is dated that day in the lists, on the order page, on its papers, in its number's year and month, in Insights and in the date filters. Its `createdAt` is the first moment of that day in India, and `orderedOn` holds the day, so no screen shows a time nobody knows and no chart counts it in an hour;
- is priced as today: prices, offers, the delivery charge and the exchange rate are those of the moment it is keyed;
- keeps the moment it was keyed in its history, and its audit row `order.ordered_on` says who keyed it, for which day and how many days late;
- is due on account from its own date until it has an invoice, whose own rule then sets the day.

Its papers keep their own days: the tax invoice is dated the day it is made. When today is left in the box the order is one of this moment, with its time. Orders from the shop's website and counter sales are always of the moment they are made.

## Place order

The button reads **Place order**, "Place order and request ₹4,600", "Place order · paid by UPI", "Place order · awaiting bank transfer" or **Keep the order open**, by the payment card. `POST /admin/orders` does this:

1. **Answers a repeat with the first order.** The screen sends an `idempotencyKey`; the same key always returns the order it first made.
2. **Prices everything again** and refuses a line with a problem, a zone price below cost unless the person holds `stock.cost`, a delivery the shop does not send to, and a blocked business.
3. **Checks every address** against the country's rules and works out the invoice address from the shop's policy for orders abroad.
4. **Refuses a method that is off**, a card payment without its machine, and an order date the date rules don't allow.
5. **Compares the figures the screen showed** (`expected`: the total, what the wallet takes, what the held money takes) with its own. When they differ, nothing is saved and the answer is `checkout_amount_changed` with both sets of figures; the screen shows the new ones.
6. **In one transaction:**
    - takes the order number, of the order's own date;
    - gives the order its place or places by [order routing](./order-routing.md), and keeps each piece at the place it goes from, only while that place holds it free;
    - records a typed payment that has been received with its receipt number, counted by the GST registration of the place the order ships from, else of the place the money was taken;
    - records the wallet's share and the held money's share as payments of their own, each with its receipt;
    - works out the balance and the payment status, and sets the status: Open, Placed, or Awaiting payment;
    - saves the order, counts each coupon's use, and, for On account, asks the credit limit again in the account's turn (two orders at once never both pass on one limit), then writes the `orderOnAccount` row in the business's account with its due day and a row for what the wallet or held money paid;
    - writes the audit row `order.ordered_on` for an order dated before today.
7. **After the save:** saves new addresses ticked for saving, and sends **Order confirmed** when the order is Placed. A payment link's request is sent by the gateway once the order exists; when that fails the order is kept and the screen says to send it from the order page.

Every order made here is placed under the whole-rupee rule (`wholeRupees: true`), carries `channel: 'admin'`, and keeps the zone, its version and the rule that priced each line.

An order number that meets one already given does not stop the order: the save is tried again under another number, up to five tries. A random format draws new digits. A format that counts took its count inside the save that was undone, so the same count would come back; its counter is moved past that count first (`DocumentNumbersService.skipOrderNumber`, outside the transaction), and the next try takes the following number. An order number is not a GST series, so it may skip a number. The shop's checkout and a counter sale do the same (`isOrderNumberClash` recognises the refusal in all three).

## Open orders

An open order lets a buyer collect pieces over weeks and take them in one shipment.

- **Start**: the **Keep the order open** card at the checkout. It shows only while open orders are on in the order settings and to staff with `order.open`.
- **Add pieces**: from the order page, **Add pieces** opens Create order for that order ("Adding pieces to open order ST-…"); **Add to order ST-…** adds the cart's lines, priced in rupees and kept at once (`POST /admin/orders/:id/open/lines`).
- **Remove a line**: ✕ on a line says what the goods and the amount due become before the pieces go back on sale (`POST /admin/orders/:id/open/remove-line`). What hangs beneath the line goes with it: a set's pieces, their free items and its extras, or a product's free items. The page has no ✕ on a set or on a made-to-order line; the route removes them.
- **Payments** come in at any time, by hand or by a payment request.
- **Close the order** shows the server's preview first (`GET /admin/orders/:id/open/close-preview`): the goods, one parcel's shipping, the order total, what is paid and what is due. Staff then choose to request the rest online, to record it by hand later, or, for a business within its credit, to put it on the business's account (`POST /admin/orders/:id/open/close`, `then`: `requestOnline`, `recordLater` or `toAccount`). The account then holds the whole order and is lowered by what was paid while it was open, so the business owes only the rest.

**Its currency.** An open order keeps the currency, the rate and the mark-up it was opened at (`currencyRecord`). Its balance, payments and amount due stay in rupees. Every piece added, and the delivery at closing, is priced in rupees and worked out in the order's currency at that kept rate (core `inOrderCurrency`), never at the rate of the day, so a buyer told a price in pounds keeps it for as long as the order is open.

**Its totals.** Each change writes the order's own totals again from its lines and its balance, in the same transaction (core `orderTotals`): `subtotalINR` and `subtotalPaid` are the goods before coupons and delivery; `totalINR` and `totalPaid` are the goods less coupons plus delivery, with the round off. What a wallet or held money pays is a payment and never comes off the total. An order collected over weeks and closed reads the same as one placed at once with the same pieces. Once it is closed its totals stay as asked for, like any other order's.

**Its delivery at closing** is charged for the pieces of one parcel. A set counts by its pieces, as at Create order; its own line is no piece.

An open order's refusals: `nothing_to_close` (no pieces), `no_addresses`, `cannot_ship`, `not_a_business` and `credit_refused` for "on account", `line_missing`, and the cart's `cart_problems` and `zone_price_below_cost`.

## API

All routes need `order.create` unless said otherwise. Routes that price or read for the cart are not bound to a location: products, buyers and prices are the same everywhere.

| Method and path                               | Place mark             | What it does                                                                                                                       |
| --------------------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/orders/customers`                 | Not place-bound        | Shop customers by name, phone or email (`q`, `limit` up to 25), or the names of up to 50 saved ones (`ids`).                       |
| `GET /admin/businesses/buyers`                | Not place-bound        | Businesses that buy from the shop, by name, phone or GSTIN (`q`, `limit` up to 25), or the names of up to 50 saved ones (`ids`).   |
| `GET /admin/orders/cards`                     | Named, `act`, optional | Product cards priced for the buyer (`q`, `categoryId`, `businessId`, `currency`, `page`, `pageSize` up to 60, `at` for a counter). |
| `GET /admin/orders/cards/:productId/variants` | Named, `act`, optional | A product's variants priced for the buyer.                                                                                         |
| `GET /admin/orders/cards/:productId/stock`    | Named, `act`, optional | The card's stock in every location.                                                                                                |
| `POST /admin/orders/cart`                     | Not place-bound        | Price the cart (`AdminCartWrite`: buyer, currency, up to 500 lines).                                                               |
| `POST /admin/orders/cart/places`              | Not place-bound        | Where each cart line would go from. Writes nothing.                                                                                |
| `GET /admin/orders/buyer-addresses`           | Not place-bound        | The buyer's saved addresses.                                                                                                       |
| `POST /admin/orders/checkout/coupons`         | Not place-bound        | Coupons this order can use, with what each takes off or why not.                                                                   |
| `POST /admin/orders/checkout/quote`           | Not place-bound        | The checkout summary (`AdminCheckoutQuote`).                                                                                       |
| `POST /admin/orders`                          | Within reach, `act`    | Place the order (`AdminOrderCreate`). Needs the person to work at a location.                                                      |
| `POST /admin/orders/:id/open/lines`           | Order, `act`           | Add pieces to an open order (`order.open`).                                                                                        |
| `POST /admin/orders/:id/open/remove-line`     | Order, `act`           | Remove a line from an open order (`order.open`).                                                                                   |
| `GET /admin/orders/:id/open/close-preview`    | Order, `see`           | What closing would do (`order.open`).                                                                                              |
| `POST /admin/orders/:id/open/close`           | Order, `act`           | Close an open order (`order.open`).                                                                                                |

What the person holds changes what the server allows: `stock.cost` (a zone price below cost), `business.approve` (the credit override) and `order.open` (keeping an order open).

## Refusals at Place order

| Code                       | Status | Meaning                                                                                                                 |
| -------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------- |
| `cart_problems`            | 409    | Lines cannot be ordered as they are; `params.skus` lists them.                                                          |
| `zone_price_below_cost`    | 403    | A zone price is below the purchase cost and the person does not hold `stock.cost`.                                      |
| `customer_missing`         | 400    | The customer does not exist.                                                                                            |
| `not_a_customer`           | 400    | The business does not buy from the shop.                                                                                |
| `business_blocked`         | 409    | The business is blocked.                                                                                                |
| `address_missing`          | 400    | The saved address chosen does not exist.                                                                                |
| `delivery_not_allowed`     | 409    | The shop does not send orders there; `params.reason` says why.                                                          |
| `delivery_outside_state`   | 409    | The place the order would go from is under the GST composition scheme and the delivery is in another State.             |
| `cannot_ship`              | 409    | Pieces cannot go to the delivery address; `params.skus` lists them.                                                     |
| `method_off`               | 409    | The payment method cannot be used; `params.reason` is one of the reasons above.                                         |
| `checkout_amount_changed`  | 409    | The total, or what the wallet or held money takes, changed since the screen read it. `params` carries before and after. |
| `payment_over_rest`        | 400    | A typed payment is more than is left after the wallet and held money; `params.restINR` is what is left.                 |
| `held_money_none`          | 409    | Nothing is held on the other order.                                                                                     |
| `held_money_other_buyer`   | 409    | The held money is another buyer's.                                                                                      |
| `held_money_rupees_only`   | 409    | Held money can be used on a rupee order only.                                                                           |
| `wallet_balance_changed`   | 409    | The wallet's balance changed inside the save.                                                                           |
| `checkout_expected_needed` | 400    | The wallet or held money is used and the request carries no `expected` figures.                                         |

An order date or a payment day outside its limits answers 400 with the date rules' own codes, the field (`order.orderedOn`, `payment.receivedOn`), the day sent and the limits in `params`:

| Code                   | Meaning                                                              |
| ---------------------- | -------------------------------------------------------------------- |
| `date_after_today`     | After today in India.                                                |
| `date_before_books`    | Before the start of the books.                                       |
| `date_before_event`    | The payment is dated before its order.                               |
| `date_year_closed`     | The order date is in a closed year.                                  |
| `date_year_finalised`  | The order date is in a finalised year.                               |
| `date_past_role_limit` | A payment dated back further than staff without `accounts.post` may. |

The admin says each of these in words, in English and Bengali, with the pieces, the amount or the reason the refusal carries (`orderProblem`, `apps/admin/src/app/core/orders/order-refusal.ts`). A list of SKUs too long for a refusal's text ends at a whole SKU with "…". When the checkout's price request itself is refused, the same words stand in place of the totals.

## Order settings read here

The order settings are one document read and saved through `GET` and `POST /admin/order-settings` (`setting.index`, `setting.edit`); the full list is in [Admin ordering, zones and payments](../business-flows/admin-ordering-and-zones.md#order-settings). Create order reads `adminPaymentMethods`, `manualPaymentCurrency`, `businessAccounts`, `paymentLinkDays`, `foreignLinkHours`, `openOrders` and `warnIndiaBillingForeignCurrency`.

## Extending it

- **A new payment card** is a member of `AdminCheckoutPayment` in the contract, a branch in `AdminOrderCreateService.create`, its switch in `adminPaymentMethods` and its card in `features/order/checkout`.
- **A new reason a method is off** is pushed to `methodsOff` in `build()`; the screen words it from `ord_method_off_<reason>` in both languages.
- **A new figure on the quote** goes on `AdminCheckoutQuote`; the screen never works a total out itself.

## Limitations

- The order settings have no admin screen; they are changed through the API.
- An order made here does not mark its lines as made to order: every line that holds stock keeps its pieces.
- A cart holds at most 500 lines and an order at most five coupon codes.

## Related pages

- [Orders list and order page](./orders-list-and-order-page.md): what happens to the order after it is placed.
- [Order fulfilment](../business-flows/order-fulfilment.md): from a paid order to a delivered parcel.
- [Customer wallet, refund rules and payment disputes](../business-flows/wallet-and-disputes.md).
- [Shipping rules](../business-flows/shipping-rules.md) and [Document numbering](./document-numbering.md).
