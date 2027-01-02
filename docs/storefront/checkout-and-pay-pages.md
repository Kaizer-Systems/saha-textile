---
title: Checkout and pay pages
wide: true
description: The checkout as the shopper sees it, step by step, the page the payment gateways return to, the pay page behind a payment link, and the 15 minutes an order's pieces are held.
status: implemented
audience: [beginner, frontend, backend]
last_verified: '2027-01-02'
search_keywords: checkout steps delivery address billing address buying as business gstin tax id address in india gift cards wallet coupon summary round off pay place order payment return paid pending refunded currency popup rate changed pay page payment link token expired hold 15 minutes handoff redirect form post
source_of_truth:
    - apps/storefront/src/app/pages/checkout
    - apps/storefront/src/app/pages/pay
    - apps/storefront/src/app/pages/cart.page.ts
    - apps/storefront/src/app/features/shop/checkout
    - apps/storefront/src/app/features/shop/pay
    - apps/storefront/src/app/features/shop/cart
    - apps/storefront/src/app/core/checkout/checkout.gateway.ts
    - apps/storefront/src/app/core/i18n/legacy-address.ts
    - apps/storefront/src/app/core/navigation/quiet-pages.ts
    - packages/contracts/src/checkout.ts
    - packages/contracts/src/order-payment.ts
    - packages/core-domain/src/orders/shop-payment.ts
    - apps/api/src/shop-checkout
    - apps/api/src/admin-orders/pay-page.controller.ts
---

# Checkout and pay pages

A shopper pays the shop in two places. The **checkout** (`/checkout`) turns the bag into an order and hands the browser to a payment gateway. The **pay page** (`/pay/<token>`) pays a payment request that staff sent by email or SMS. This page describes both as the shopper meets them and as the storefront builds them. The rules behind every figure (pricing, shipping, coupons, the gateway for each currency) are in [Checkout, pricing, tax, currency, and shipping](../business-flows/checkout.md); what happens to the payment afterwards is in [Payment and order lifecycle](../business-flows/payment-and-order-lifecycle.md).

## The journey

| Step | Where                                | What happens                                                                                                            |
| ---- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| 1    | `/cart`                              | The bag, priced by the API. **Process To Checkout** opens the checkout.                                                 |
| 2    | `/auth/login` (guests only)          | The checkout needs a signed-in shopper. `AuthGuard` sends a guest to sign in and brings them back to `/checkout`.       |
| 3    | `/checkout`                          | Addresses, who is buying, balances and coupons. The API prices every change; **Pay** places the order.                  |
| 4    | The gateway's own page               | An INR online gateway for rupees, PayPal for every other currency. An order the balances cover in full skips this step. |
| 5    | `/checkout/payment-return?attempt=…` | The API asks the gateway how the payment ended. Paid, pending and refunded are shown here; anything else returns to 3.  |
| 6    | `/account/order/details/<number>`    | **See your order** opens the order's page.                                                                              |

The cart page shows **Shipping** and the total as **Cost at Checkout**: a charge is known only once the checkout has a delivery address. Offline, the cart shows the saved bag with "You are offline. This is your saved cart. You can change it when you are back online." and its controls stay still until the connection returns.

No popup opens on these pages: `/cart`, `/checkout` and `/pay` are on the quiet list, so the newsletter and event popups wait for an ordinary page (see [Quiet pages](./routing-and-rendering.md#quiet-pages)).

## The checkout page

`features/shop/checkout/checkout.ts` is one page: the steps on the left, the order summary with the coupon box and **Pay** on the right. The steps appear in this order.

### 1. Delivery address

Each saved address is a card to choose, with the default chosen at first. **+ A new address** ("For this order; save it too if you like.") opens the shop's address form, which follows the country's rules. Its country and phone-code lists leave out the [countries we don't offer](../admin/countries-not-offered.md); a saved address in one of them keeps its card, and choosing it says "We don't offer …." with **Pay** off. With a new address, **Save to my addresses** is ticked and **Name this address** asks for its label; the address is saved together with the order. Names and address lines start each word with a capital when the field is left. With no saved address the form is open from the start.

### 2. Billing address

**Same as delivery address** is ticked at first. Unticked, the step offers the same saved addresses and its own new-address form, with **Save to my addresses** unticked.

### 3. Buying as

**Personal** is chosen at first. **Business** shows **Business name** and one optional number: **GSTIN** when the bill goes to India, **Tax ID** anywhere else ("Your business's VAT or tax number, printed on its bill."). The page checks the number as it is typed and says what is wrong under the fields:

| Check                                       | Message                                                               |
| ------------------------------------------- | --------------------------------------------------------------------- |
| No business name                            | "Enter your business's name, or choose Personal."                     |
| A GSTIN of the wrong shape                  | "A GSTIN has 15 letters and numbers, like 19ABCDE1234F1Z5."           |
| A GSTIN whose first two digits are no State | "The first two digits of a GSTIN are a State code. These aren't one." |
| A GSTIN with a wrong last character         | "This GSTIN has a typing mistake. Its last character should be …."    |
| A GSTIN of another State                    | "This GSTIN is for …, but your billing address is in …."              |
| A tax ID under three characters             | "A tax ID has at least 3 characters."                                 |

While a message shows, **Pay** stays off. Changing the billing country clears the number. The business details never change a price, so they travel with **Pay** only and typing them never prices the order again.

### 4. Address in India (optional)

This step shows only when the quote asks for it (`showAddressInIndia`): both addresses are abroad and the shop sends such orders with an address in India. Every field is optional, and only a complete address is used. **Hide** and **Add** fold the form.

### 5. Your gift cards and wallet

The step is always on the page. Each tick shows only when the shopper has that balance; the code field is always there.

- **Use my gift card balance** is ticked at first. Under it the step lists the cards and refund lots it draws from, the ones that expire first, each with its day. While a gift card is in the bag the tick is off, with the reason: "Gift card balance can't pay for a gift card."
- **Use my wallet** is ticked at first. In a currency other than rupees one line gives the rupee amount at the day's rate and says the rate is checked again at payment. Money an open PayPal dispute holds is greyed, with the order named.
- **Have a gift card code?** adds a card to the account (`POST /storefront/gift-cards/add`) and prices the order again. "Added cards stay on your account for next time."

The gift card balance is taken off first, then the wallet, then the gateway takes the rest.

### 6. Payment

The step says how the rest is paid, in one of these forms:

| Situation                                   | The step reads                                                                                                                 |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Rupees                                      | "Card, UPI or net banking, through our Indian payment partner."                                                                |
| Another currency                            | "You'll pay … with PayPal (PayPal balance or card)."                                                                           |
| Balances cover part                         | "You pay the rest, …, by card, UPI or net banking on the next step." (or "with PayPal")                                        |
| Balances cover all                          | "Nothing more to pay: your balances cover the whole order."                                                                    |
| No gateway for this currency                | "Online payment isn't open yet. Your bag is saved: please come back soon, or write to us at the address below and we'll help." |
| Billed in India, paying in another currency | "Paying from India? PayPal can't take payments from India." with **Pay in ₹ instead**                                          |
| Billed abroad, paying in rupees             | **Please choose your currency**: the billing country's currency first, marked "From your billing address"                      |
| No delivery address chosen                  | "Choose a delivery address to see the shipping and the total."                                                                 |

### The summary

The box headed **Checkout** lists each line with its picture, unit price and quantity (cloth in metres, "× 2.3 m", beside its price for one metre), then the totals:

| Row                   | When it shows                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Subtotal**          | Always                                                                                                                                |
| A coupon's code       | One row per coupon that takes money off, as a minus                                                                                   |
| **Shipping**          | Always, with its reason under it ("2 discounted pieces × ₹80 · full-price pieces ship free"); one amount for the whole order has none |
| **Free delivery**     | A free-delivery coupon, as a minus of the shipping charge                                                                             |
| **GST**               | Always: **Included**                                                                                                                  |
| **Round off**         | A rupee order whose total had paise: `−₹0.25` or `+₹0.50`                                                                             |
| **Gift card balance** | The balance takes something off                                                                                                       |
| **Wallet**            | The wallet takes something off                                                                                                        |
| **Total**             | Reads **To pay** once a balance is used                                                                                               |

Under a line the summary says what applies to it: "MRP ₹12,000 · discounted", a coupon's share, "On sale (MRP …): coupons leave it out", the cart page's own words for a line that cannot be bought, or why a piece cannot go to the delivery country with **Remove**.

The **Coupon** box applies a code (**Apply**) and lists each applied coupon with what it gives and **Remove**. A code that cannot apply stays off the total and says why in one sentence, for example "SAVE10 needs a bigger order." or "SAVE10 can't be used with other coupons. Remove FESTIVE to use it instead."

### Pay

The button carries its own state:

| Button reads                                                                                                        | Meaning                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| **Pay ₹4,250**                                                                                                      | A rupee order; the gateway is next                                                                        |
| **Pay £41.20 with PayPal**                                                                                          | Another currency                                                                                          |
| **Place order**                                                                                                     | The balances cover the whole order; no gateway step                                                       |
| Your bag is empty, Check the pieces marked above, Remove the piece that can't be sent, We deliver only within India | Pay is off, for the reason named ([When Pay stays off](../business-flows/checkout.md#when-pay-stays-off)) |

**Back to cart** under the summary returns to the bag.

## How the page prices

The page keeps the shopper's choices in signals and nothing about prices.

1. `request` is computed from the choices: delivery and billing (a saved address id, or a new address with the name to save it under), the address in India when any field is filled, the shop's currency, the coupon codes, and the two ticks. It is null until the delivery address is complete.
2. Each change of `request` or of the bag (the header's cart store: a line, a quantity, a price) asks `POST /storefront/checkout/quote` through one query (`['shop-checkout', 'quote', request, bag]`). The last quote stays on screen while the next one loads, so the summary never blanks, and Pay can't be pressed until the new one is in. A line taken out here goes through the same store, so the price is read after the server's bag has changed.
3. The quote answers everything the page draws: the lines, shipping with its reason, coupons applied and refused, the totals, `wallet`, `giftCards`, `notes`, `currencyPicker`, `showAddressInIndia` and `payBlocked`.
4. A second query reads the bag (`GET /cart/current`) for each line's picture, MRP and shortest cut. What is wrong with a line is the quote's own (`problem`, `available`), so the marks and Pay never disagree. A third reads the shop's currencies (`GET /currency`) for the currency choices.

A failed quote shows "We couldn't work out the total just now. Please try again." A refused one says what to change (`quoteProblem()`): a saved address that needs a correction or was removed, an address in a country we don't offer, a typed address the server can't use, with what is wrong in it (the mobile number, the PIN code, the State), or a currency that is not on sale. The quote, Pay and the saving of an address are marked as the page's own (`backgroundRequest()`), so the reason is said on the page and not a second time in a toast.

## What Pay does

1. The page sends `POST /storefront/checkout/place` with the same request, the buyer (a business only once its details pass), a fresh idempotency key and, on every Pay, what the screen showed: `seen`, the value the quote on screen carried, and `expected`, the total and what the wallet and the gift cards take.
2. The API prices the live bag again. When it comes to the same `seen`, it saves the order from those figures, holds its pieces, and answers with a hand-off. One checkout makes one order, whatever its amount: a second Pay for the same checkout, from another tab or after Back, is answered with the order it made, still waiting for payment or placed already (see [One checkout, one order](/business-flows/checkout#one-checkout-one-order)).

The hand-off:

| `handoff.kind` | The browser                                                                                                      |
| -------------- | ---------------------------------------------------------------------------------------------------------------- |
| `redirect`     | Goes to the gateway's address                                                                                    |
| `form-post`    | Posts the signed fields to the gateway in a hidden form (`followHandoff`)                                        |
| `none`         | Opens `/checkout/payment-return` on its paid view: the balances paid in full, and the header's bag is read again |

3. A refusal keeps the shopper on the checkout with nothing charged. The page reads the bag and the price again, then says the reason where it belongs; the whole list is in [When Pay is refused](/business-flows/checkout#when-pay-is-refused). By code:

| Refusal code                                                                    | What the shopper sees                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `checkout_amount_changed`, `wallet_balance_changed`                             | A popup with **Check the totals**; the page already shows the new figures. When only our rate moved (the same rupees, another amount in the order's currency) it is **Our rate changed**: the rate before and after, what the wallet now takes off and the new amount. Otherwise it is **Your order changed**: "While this page was open, something in your order changed: a price, an offer, your cart or an address. You now pay …" |
| `out_of_stock`, `pay_blocked`                                                   | The new quote's own reason: under the line, and on Pay, which is off. A line with fewer left than asked is marked only once Pay was refused for it (`tooFewLeft`)                                                                                                                                                                                                                                                                     |
| `saved_address_incomplete`                                                      | "This saved address needs a correction before we can use it. Correct it under My Addresses, or enter a new address here." The same words stand in place of the total when the quote meets such an address. Pay is off until another address is chosen                                                                                                                                                                                 |
| `address_missing`                                                               | "This saved address was removed. Choose another address, or enter a new one here." Pay is off until then                                                                                                                                                                                                                                                                                                                              |
| `country_not_offered`                                                           | "We don't offer ….", with the country's name, for the delivery or the billing address. Pay is off until another address is chosen                                                                                                                                                                                                                                                                                                     |
| `delivery_outside_state`                                                        | "We can deliver this order only within our own State. Nothing was charged; please choose another delivery address." Pay is off until then                                                                                                                                                                                                                                                                                             |
| `gift_card_balance_changed`                                                     | "Your gift card balance changed meanwhile. Nothing was charged; check the figures and press Pay again."                                                                                                                                                                                                                                                                                                                               |
| `piece_order_being_paid`, `coupon_order_being_paid`, `balance_order_being_paid` | Another order of the shopper has the piece, the coupon or the balance, and a payment for it is under way or already made. It is named, to check in My Orders first. Without the coupon, or with the balances unticked, this checkout can be paid for as well                                                                                                                                                                          |
| `piece_on_waiting_order`, `coupon_on_waiting_order`                             | An order staff made for the shopper has the piece or the coupon and waits for payment. It is named                                                                                                                                                                                                                                                                                                                                    |
| A `buyer_…` code                                                                | "These business details don't match your billing address. Check the GSTIN, or choose Personal." Said beside the details; Pay is off until they or the billing address change                                                                                                                                                                                                                                                          |
| Anything else                                                                   | "The payment couldn't start. Nothing was taken from your card or bank; please try again." The same when the gateway's page can't be opened (`payment_not_started`), without reading the price again                                                                                                                                                                                                                                   |

When no answer comes at all (the connection or the server failed), the page can't know what became of the order: a balance that pays it all places it with no gateway. It says "We didn't get an answer, so we can't tell whether your order went through. Nothing was taken from your card or bank. Press Pay again: you'll never get a second order for it." Pay stays on.

"Nothing was taken" is said of the card or the bank only. When a balance pays part of the order and the rest did not go through, the line above Pay adds "What your balance pays is still yours: use it here or on another order." See [The balance the shopper already used](/business-flows/checkout#the-balance-the-shopper-already-used).

## The 15-minute hold

From **Pay**, the order's pieces are held for 15 minutes (`SHOP_HOLD_MINUTES` in `core-domain/src/orders/shop-payment.ts`), so nobody else can buy them while the shopper is at the gateway. When the last piece goes to another order between the price on screen and Pay, nothing is charged: Pay answers `out_of_stock`, the page says something in the bag sold out, and it reads the bag and the price again.

| What happens at the gateway | The pieces                                                                                               | The shopper sees                                 |
| --------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Paid within the hold        | Stay with the order                                                                                      | The paid view                                    |
| Paid after the hold ended   | Kept again when all are still free; otherwise the whole payment is refunded and the sold lines are named | The paid view, or the refunded view              |
| Failed or cancelled         | Let go at once                                                                                           | The checkout again, with a popup or a retry line |
| No answer                   | Let go when the 15 minutes end, after one last enquiry                                                   | The pending view until the gateway answers       |

The API settles a payment whose return never arrived. A timed job runs every minute on one API copy at a time (`shop-payment-round`): it asks the gateways again about payments still pending, 2, 5, 10, 15, 30 and 60 minutes after the attempt started and then hourly for two days, and it lets go of holds that have run out. The browser's return is only a claim; every answer is checked with the gateway itself.

## The return page

The gateways send the shopper to `/checkout/payment-return?attempt=…` (PayPal directly, the INR gateway through the API's return route). The page needs the session, so a shopper who was signed out meanwhile signs in and comes back. It shows "Checking your payment with the bank…" while it asks `POST /storefront/checkout/attempts/:attemptId/confirm`.

| Result                  | The page shows                                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `paid`                  | **Thank you! Your order is placed**, "Order … is paid. We'll email you as it moves along." and **See your order**                                      |
| `pending`               | **We're confirming your payment**: "The bank hasn't answered yet. Your pieces stay held for you while it does; we'll email you as soon as it settles." |
| `refunded`              | **Sorry, a piece sold before your payment arrived**: "We've refunded your payment in full."                                                            |
| `failed` or `cancelled` | Nothing here: the page is replaced by the checkout                                                                                                     |
| The check itself failed | "We couldn't check this payment just now. Nothing more is charged; please look at your orders in a moment."                                            |

For a payment that did not go through, the return page hands the outcome to the checkout in the browser's history state, never in the address, and replaces itself in the history so **Back** never asks the gateway again. The checkout clears the state and then opens one of the two currency popups, **Please choose your currency** or **Switch to your region's currency**, or, with no popup, says "The payment didn't go through, and nothing was taken from your card or bank. You can try again." above **Pay**. The popups are described in [The currency popups](../business-flows/checkout.md#the-currency-popups).

## The pay page

A payment request is a link staff send for an amount an order still owes, such as an order taken in the admin or the extra delivery on a later parcel of a split order. The link is `https://<shop>/pay/<token>`, with a long token that cannot be guessed: the API works it out from the request with a server key and stores only its hash ([Orders list and order page](../admin/orders-list-and-order-page.md#payments)). An address without a language answers `302` to the visitor's remembered language, else English. The page needs no sign-in: the link is the key, and it shows nothing personal beyond the delivery city.

The page (`features/shop/pay/pay-page.ts`) reads `GET /storefront/pay/:token` and draws one of four states:

| State     | The page shows                                                                                                                                                                                             |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `payable` | **Pay for your order**, the order number and the link's end, the delivery city and country, the items (cloth in metres), the total, the wallet step when the customer has a balance, and **Pay**           |
| `paid`    | **This order is paid**: "Order … is paid. Thank you!"                                                                                                                                                      |
| `expired` | **This payment link has expired**: "Nothing was taken from your card or bank. Ask us for a new link and we'll send it straight away.", with **Call us** and **Email us** from the store's contact settings |
| Not found | "This payment link doesn't exist. Please check the link, or ask us for a new one."                                                                                                                         |

- **Not found is the API's answer only.** The page says that the link doesn't exist when the API answers `404 not_found`. A lost connection, a time-out or a fault on the server says nothing about the link: the page reads it again by itself up to three times, a little later each time, as every read of the shop does (`QUERY_CLIENT`), and the wallet step with it. When those fail too, the page says "Something went wrong. Please try again." and nothing about the link. The shop's notice of a failed request has come up with the first one and goes after 5 seconds; the line stays.
- **The price holds until the link ends.** A link in a currency other than rupees keeps the rate it was sent at and names the hours its price holds: "this link works for … hours, until … India time, and the price stays as shown until then." A rupee link names its end only.
- **The link ends with its order.** When the order is cancelled, or owes less than the amount, the page shows the expired or the paid state from that moment, also for a link the gateway itself cannot stop. Money that still comes through the gateway's own email is given back or kept for staff to check ([Orders list and order page](../admin/orders-list-and-order-page.md#a-payment-request)).
- **Pay goes to the gateway only when pressed.** Opening the page starts nothing; **Pay** forwards to the gateway's own request (`payUrl`).
- **The wallet.** **Use my wallet balance** is ticked when the customer's wallet can pay (`GET /storefront/pay/:token/wallet`). With it ticked, **Pay** posts what the screen showed (`POST /storefront/pay/:token/wallet`); the API takes the wallet's share and answers with the gateway's request for the rest, or with the payment done when the wallet covers it all ("Your wallet covers this payment, so there is nothing more to pay.").
- **Pressed twice.** A link is paid by the wallet once. Pay pressed again for the same link, in a second tab or by a request sent again, gives the first press's answer: the payment done, or the same request for the rest. Two presses at the same moment go one after the other. When the wallet can't pay after all, or the gateway's answer never comes, its request for the rest is stopped at the gateway and the link stays as it was.
- **Figures that moved.** When the wallet changed while the page was open, nothing is taken and the **Your wallet changed** popup gives the new figures. When staff sent a newer link meanwhile, the popup is **Our rate changed** with the new total.

While a payment request is open, the shopper's own order page also offers **Pay** with the amount, which opens the same pay page (see [Money still due](./sets-orders-and-quick-view.md#money-still-due)).

## API routes

| Method | Path                                                   | Caller          | What it does                                                           |
| ------ | ------------------------------------------------------ | --------------- | ---------------------------------------------------------------------- |
| GET    | `/cart/current`                                        | Signed in       | The bag as the server prices it                                        |
| POST   | `/storefront/checkout/quote`                           | Signed in       | The checkout as the shopper will pay it                                |
| POST   | `/storefront/checkout/place`                           | Signed in       | Saves the order, holds its pieces and hands the browser to the gateway |
| GET    | `/storefront/checkout/attempts/:attemptId`             | Signed in       | How one of the shopper's payments ended                                |
| POST   | `/storefront/checkout/attempts/:attemptId/confirm`     | Signed in       | Asks the gateway how the payment ended                                 |
| POST   | `/storefront/account/address-book`, PUT `…/:addressId` | Signed in       | Saves a new or edited address with the country rules                   |
| GET    | `/currency`                                            | Public          | The currencies the shop prices in, each with its shop rate             |
| GET    | `/storefront/pay/:token`                               | Public, by link | What the pay page shows; answered with `Cache-Control: no-store`       |
| GET    | `/storefront/pay/:token/wallet`                        | Public, by link | The pay page's wallet step                                             |
| POST   | `/storefront/pay/:token/wallet`                        | Public, by link | Pays the link with the wallet ticked                                   |

Every route goes through `CheckoutGateway` (`core/checkout/checkout.gateway.ts`), the one service behind both pages.

## Changing the checkout

- **A new step** is a block in `checkout.html` with its choice in a signal. When the choice changes a price, add it to `request` (and to `CheckoutRequest` in `packages/contracts/src/checkout.ts`) so the quote prices it; when it does not, send it with **Pay** only, as the buyer is.
- **A new reason Pay is off** is a `payBlocked` value in the contract and a `chk_pay_off_<reason>` key in both language files; `payWords()` picks it up by name. A reason only Pay can know goes in `sayRefusal()`, with `off` when the shopper has to change something first.
- **A new coupon refusal** is a `chk_coupon_refusal_<reason>` key in both language files.
- **Words** come from the `chk_`, `ret_` and `pay_` keys. Amounts are written by `shopMoney()`: whole rupees for INR, two decimals for other currencies. In the checkout a rupee amount that has paise, such as a coupon's share, keeps them (`rupees()`), so the rows add up to the total.
- The page never computes a total. A figure the page needs is added to the quote.

## Limitations

- Guest checkout is not offered.
- The business details typed at **Buying as** are not remembered for the next order.
- The checkout shows no tax lines: GST is included in every price.
- The pay page pays one request in the currency it was sent in; it offers no coupon box and no gift card step.
