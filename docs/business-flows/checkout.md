---
title: Checkout, pricing, tax, currency, and shipping
wide: true
description: The shop checkout's server quote, addresses, shipping line, coupons, currency and gateway choice, Pay, and the popups after a payment that didn't go through.
status: scaffolded
audience: [beginner, frontend, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/storefront/src/app/features/shop/checkout
    - apps/api/src/shop-checkout
    - apps/api/src/cart
    - apps/api/src/currency
    - packages/contracts/src/checkout.ts
    - packages/contracts/src/order.ts
    - packages/contracts/src/shipping.ts
    - packages/core-domain/src/orders/coupon-engine.ts
    - apps/api/src/shop-checkout/shop-checkout.controller.ts
    - apps/api/src/shop-checkout/pay-page-wallet.controller.ts
    - apps/api/src/fx/payment-routing.service.ts
    - packages/contracts/src/wallet.ts
    - apps/api/src/shop-checkout/shop-payments.service.ts
    - packages/adapters-db-mongo/src/release/coupon-counts.ts
---

# Checkout, pricing, tax, currency, and shipping

Checkout is the server-owned step between a cart and a payment attempt. The API prices every step; the shop shows the answer and never rebuilds a total from product cards, local cart state or display prices.

## Preconditions

- The shopper is signed in. Guest checkout is not offered: `/checkout` sends a guest to sign in and back.
- The cart is the shopper's own server cart (`POST /storefront/checkout/quote` reads it from the session).
- The delivery address is complete; billing is the same as delivery unless the shopper unticks it.
- The chosen currency is one the shop offers.

## The page

The page is built from the theme's checkout markup (`checkout-section-2`, `checkout-detail-box`, `delivery-address-box`, `pos-detail-card`, `summary-total`, the coupon box):

1. **Delivery address**: a saved address (the default starts chosen) or a new one with the country rules. The country sets the State list, the phone code and what the postal code is called; in India the PIN code fills the city and State. The [countries we don't offer](../admin/countries-not-offered.md) are in neither list. **Save to my addresses** starts ticked, with **Name this address**; the address is saved in the step that makes the order.
2. **Billing address**: **Same as delivery address**, or a saved or new one.
3. **Address in India (optional)**: only when both addresses are abroad and the shop sends orders abroad with an Indian invoice address. Every field is optional; only a complete address is used. The shop's words never mention invoices or GST.
4. **Your gift cards and wallet**: the gift card balance first, then the wallet when it holds a balance, and a field to add a gift card code; see [Paying with the wallet](#paying-with-the-wallet).
5. **Summary**: each line with its MRP note or coupon share, the shipping line with its reason, applied coupons with **Remove**, the total, and **Pay** naming the amount.

## Buying as a business

The quote and Pay take a `buyer`: `{ kind: 'personal' }` (the default when `buyer` is omitted) or `{ kind: 'business', businessName, gstin, taxId }`.

| Billing address | What a business may give                                                                                                                                                                        | Refused with                                                 |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| In India        | Business name and, optionally, a GSTIN. The GSTIN's shape, State code and check digit are checked by the contract (`Gstin`); its first two digits must be the billing address's GST State code. | `buyer_gstin_state_mismatch`, `buyer_tax_id_in_home_country` |
| Abroad          | Business name and, optionally, the business's own tax ID (3–40 characters). It is printed on the invoice; it gives no GST input credit.                                                         | `buyer_gstin_abroad`                                         |

The refusal comes back on the path `buyer` (core `businessBuyer`). The order keeps `buyer.businessName`, `buyer.gstin` and `buyer.taxId`; the order stays a person's order (`kind: 'person'`), so nothing of the admin's business accounts (credit, zones) applies. Its tax invoice bills the business by name (core `invoiceBuyerName`), prints `GSTIN …` or `Tax ID …` under it, and a GSTIN makes the invoice a B2B row in GSTR-1.

At the shop checkout the choice is its own step, **Buying as**, under Billing address, with Personal chosen at first. Business shows a business name (required; each word starts with a capital when the field is left) and one optional number: **GSTIN** when the billing address is in India, **Tax ID** anywhere else. Changing the billing country clears the number. The page checks the GSTIN's shape, State code and check digit as it is typed, and whether its State is the billing address's State. While any of these is wrong, or the name is empty, the message shows under the fields and Pay stays off; the page keeps pricing the order as Personal until the details can go. Going back to Personal keeps what was typed, but sends nothing of it.

After the order, the shop's order page shows the business as the last row of its Delivery card ("Business: name · GSTIN …", or "· Tax ID …" abroad), and the order confirmation email has a matching "Business" row under Payment and Delivering to (`business_line`, empty for a personal order, so the row stays out).

## Calculation sequence

```mermaid
sequenceDiagram
    actor Shopper
    participant SF as Shop checkout
    participant API as POST /storefront/checkout/quote
    participant Cart as Cart and catalogue
    participant Ship as Shipping rule sets
    participant Coupon as Coupon engine
    participant FX as Currency service

    Shopper->>SF: Address, currency, coupon codes
    SF->>API: CheckoutRequest
    API->>Cart: Revalidate lines and canonical INR prices (sale events applied)
    API->>Ship: Zone from the delivery country, then the zone's rule set
    API->>Coupon: Coupons in INR, in their fixed order
    API->>FX: Convert from INR at the active rate, plus the PayPal markup
    API-->>SF: CheckoutQuote (lines, shipping, coupons, totals, notes, payBlocked)
```

The quote runs again whenever the address, currency or coupons change.

## Amount ownership

| Amount                    | Source                                      | Kept on the order                          |
| ------------------------- | ------------------------------------------- | ------------------------------------------ |
| Product and variant price | Canonical INR catalogue row and sale events | INR and paid-currency unit and line totals |
| Coupons                   | Coupon engine in `core-domain`              | Each coupon, its lines and its INR amount  |
| Shipping                  | The zone's shipping rule set                | Charge, reason, rule set and version       |
| Exchange rate             | The active rate source                      | Rate, source and the markup                |
| Tax                       | GST is included in the price                | None at checkout                           |
| Round off                 | The whole-rupee rule in `core-domain`       | `wholeRupees`, and `balance.roundOffINR`   |

## Whole rupees

What a buyer is asked to pay is a whole rupee. The rule is written once, in `core-domain` (`orders/whole-rupees.ts`), and every checkout calls it: the shop's, Create order's and the counter's.

| Step                  | Rule                                                                                                                                                                                                                                                  |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The exact total       | Goods less coupons plus delivery, in paise. Gift cards bought in the same bag are added after the rounding, as they are                                                                                                                               |
| Rounding              | Under 50 paise goes down, 50 paise and over goes up. ₹1,784.25 is asked as ₹1,784; ₹11,547.90 as ₹11,548                                                                                                                                              |
| The Round off row     | The quote carries the paise added or taken off (`totals.roundOffINR`). The summary shows them as **Round off**, above the total, only when there are any                                                                                              |
| The order             | It is saved with `wholeRupees: true`. From then on the order money rule keeps its total whole through every change: a line added to an open order, a piece left out or cancelled, an extra delivery charge. An order without the flag keeps its paise |
| Wallet and gift cards | A balance pays whole rupees unless it covers everything that is due, so what is left for the gateway is a whole rupee. A wallet of ₹120.37 takes ₹120; the 37 paise stay in the wallet. Promotional gift card money is a discount in whole rupees     |
| Another currency      | The rupee total is rounded; the PayPal amount is converted from it and charged to the cent. Those checkouts show no Round off row                                                                                                                     |
| The books             | The receipt credits what was paid, a whole rupee. The tax invoice posts the paise to the Rounding off ledger ([Tax invoices](../accounts/tax-invoices.md#round-off))                                                                                  |

## Currency and gateway

Product prices are always INR. A sale event's price replaces the regular price while the event runs ([Launch and sale events](./events.md)).

- **Rupees** go through the INR gateway at the INR price.
- **Any other currency** goes through PayPal. The whole payment, shipping included, is converted at the active rate and then raised by the PayPal markup (6% for every currency but rupees, changed only by the super admin):

```text
amount = round2(amountINR × rateFromINR × (1 + markupPercent / 100))
```

- Prices follow the active rate source as it updates; a payment keeps the rate that priced it.
- **One list everywhere:** `GET /currency` returns each enabled currency with `shopRateFromINR`, the stored rate with the markup on top (₹ as it is). The top bar's currency picker lists exactly these, and every price on the shop is shown at that rate, so a price seen while browsing is the price the checkout charges. A choice saved in the browser takes today's rate when the list arrives, and one the shop has stopped selling falls back to ₹.
- A shopper billed in India who pays in another currency sees a quiet **Paying from India? Pay in ₹ instead** note (`payFromIndiaInRupees`). It never blocks Pay.
- A shopper billed abroad who picks ₹ while the INR gateway doesn't take cards issued abroad (an order setting) gets the currency picker with the billing country's currency first (`currencyPicker.first`). The picker opens only while the shop sells another currency: with rupees alone (PayPal's keys missing) there is nothing to choose, so it stays shut and the shopper can try paying in rupees.

## Shipping

The delivery country picks the zone: India is domestic, anywhere else international. The currency never changes the zone. Each zone's rule set prices the cart and explains itself; the shop turns that explanation into the reason line ("1 discounted piece × ₹100 · full-price pieces ship free", "Sent abroad: first piece, then 2 more"). A piece that can't go to the delivery country is named under its line with **Remove**. See [Shipping rules](./shipping-rules.md).

## Coupons

The shopper types a code into the coupon box; up to five codes go with the quote. The coupon engine applies them in a fixed order (% first, then ₹ off, then free delivery), each on what is left and never below ₹0. Sale pieces are left out unless the coupon includes them, and only coupons switched to combine are used together. A refused code says why in plain words (`couponRefusals`).

A coupon marked "only for customers who get our offers by" email or SMS is checked against the shopper's own offer switches, read from their consent record when the code is applied and again at Pay; with both channels ticked, either switch is enough. Without one, the code is refused as `needsOffers` ("isn't valid for your account"). See [Marketing consent](./marketing-consent.md).

### When a coupon's use is taken, spent and given back

A coupon can be limited in **Uses in all** and **Uses per customer**. Both limits hold from Pay, not from the payment: the order's use is taken in the same transaction that makes the order (`takeCouponUses`), so two shoppers who take a coupon's last use at the same moment end with one order at the coupon's price.

| Moment                                                                                  | The order's coupon use                                                                                                  |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Pay, or **Place order** in the admin                                                    | Taken. While the order waits for payment it is **held** (`held` on its row): it counts against both limits              |
| The order is placed, by a payment, by staff or with nothing to pay                      | Spent, in the step that places the order                                                                                |
| The hold on a shop order's pieces ends: 15 minutes, or a payment that failed            | Given back with the pieces. Pay pressed again on that order takes both again, or stops when the coupon has no uses left |
| A payment lands after the hold ended and the order goes ahead                           | Counted again, even past the limit: the money was taken at the coupon's price                                           |
| The whole order is cancelled before any parcel left, paid or not, by staff or the sweep | Given back, in the cancel's own transaction                                                                             |
| The shopper changes the checkout and pays again (Back, another address, Pay)            | Moves to the new order, in the transaction that makes it and cancels the first one                                      |
| A return, a parcel that came back or was lost, or a part of the order cancelled         | Stays spent                                                                                                             |

Whether a cancel or a return gives a use back is one rule in core, `couponUseComesBack` (`packages/core-domain/src/orders/coupon-use.ts`), which every cancel asks.

What Pay answers when a limit is reached between the quote and the order:

- **Another shopper took the last use.** Nothing is charged; Pay answers `checkout_amount_changed` and the popup shows the price without the coupon.
- **The shopper's own waiting order holds it.** The quote leaves out what the shopper's own waiting orders hold, because after **Back** the order is usually this same checkout's, and Pay then uses that order again. A changed checkout (another address, another bag) is a new order, and it [takes the first one's place](#a-changed-checkout-takes-the-first-orders-place).

Each use is one row in `couponUses`, keyed by coupon and order, and the coupon's count moves in the same transaction as its row. Every use writes the coupon itself, so uses of one coupon run one after the other, and a use taken, spent or given back twice changes nothing the second time. The `coupon-counts` release step sets any coupon's stored count back to its use rows ([Release steps](../deployment/release-steps.md#gift-cards-and-coupon-counts)).

## When Pay stays off

`payBlocked` names the reason, and Pay's own label says it in place of the amount:

| `payBlocked`               | Pay reads                           | Also on the page                                                                                                                                                                 |
| -------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cartEmpty`                | Your bag is empty                   |                                                                                                                                                                                  |
| `lineProblem`              | Check the pieces marked above       | The line's reason in the cart page's words, in red                                                                                                                               |
| `pieceCannotShip`          | Remove the piece that can't be sent | The line's reason with **Remove**                                                                                                                                                |
| `deliveryAbroadNotOffered` | We deliver only within India        |                                                                                                                                                                                  |
| `noGateway`                | Pay and the amount, off             | In the Payment box, in place of the payment help: "Online payment isn't open yet. Your bag is saved: please come back soon, or write to us at the address below and we'll help." |

**Which gateway takes the payment.** Settings › Payment method decides (`PaymentRoutingSettings`): rupees go to the one INR gateway switched on there (`activeInrGateway`), and every other currency goes to PayPal while **Takes new payments** is on for it (`paypalTakesNewPayments`). The rule is core's `routePaymentGateway`, read from the saved settings at every quote and every Pay (`gatewayForNewPayment`), so every copy of the API routes alike. A gateway that is switched off takes no new payment whatever keys the server holds, and Pay never falls through to another gateway: the quote says `noGateway`. Only new payments are routed. A payment already started is settled, refunded and answered by the gateway its own attempt names, whatever the switches say afterwards.

**Without the gateway keys.** `noGateway` also means the gateway the settings route this currency to has no keys in this environment: CCAvenue for rupees, PayPal for every other currency. While PayPal's keys are missing, `GET /currency` lists rupees only, so the header's currency chooser leaves out the foreign currencies and a choice saved earlier falls back to rupees; a shopper abroad meets the notice before paying, not a refusal after. There is no cash on delivery, so no order can be paid without the keys. For staff, Accounts › Worklist › Setup to finish lists "Online payment: the CCAvenue keys are not set for this environment" and the PayPal row.

**Without a bank to pay into.** Keys alone don't open a gateway: Settings › Payment method needs **Pays into**, the bank account the gateway settles into (`PaymentRoutingSettings.paysInto`, one list per gateway, each change from its own day). Until one is chosen the gateway shows as not taking new payments, **Takes new payments** can't be switched on (`pay_bank_needed`), the quote says `noGateway` and Pay is refused (`pay_blocked`, reason `noGateway`) exactly as without keys, and Setup to finish lists "Online payment: choose the bank account CCAvenue pays into" (check `gateway_bank_missing`). Its **Open**, like the rows for missing keys, lands on Settings › Payment method at that gateway's tab (`/setting?tab=payment_method&gateway=ccavenue`). The API asks `PaymentRoutingService.gatewayReady(id)`: keys set and a bank chosen.

A line marked for `lineProblem` is one the cart reports as unavailable (a product that is gone, or one left without a selling price), out of stock, or below the shortest cut for fabric; "only a few left" doesn't stop Pay until Pay is refused for it.

### When Pay is refused

Something can change between the price on screen and Pay: a piece sells, a coupon ends, an address is removed. Pay then charges nothing and the page reads the bag and the price again, so the shopper reads the reason where it belongs, and Pay stays off until it is dealt with. "The payment couldn't start. Nothing was taken from your card or bank; please try again." is only for a gateway's page that can't be opened, or when nothing is wrong with the checkout any more.

| What changed                                                                      | Where it is said                                                                                           | Pay                                  |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| A piece sold                                                                      | Its line, in the cart page's words, and above Pay: "Something in your bag sold out while you were paying." | Off, "Check the pieces marked above" |
| Fewer left than asked                                                             | Its line: "Only 1 left. Please lower the quantity."                                                        | Off, "Check the pieces marked above" |
| A piece can't go there, or no delivery abroad any more                            | Its line with **Remove**, or Pay itself                                                                    | Off, with the reason                 |
| A price, an offer, a coupon, our rate or the wallet's balance                     | The popup with the new amount; a coupon that does not apply says why beside it                             | On, with the new amount              |
| The saved address needs a correction or was removed, or a typed one can't be used | Above Pay                                                                                                  | Off                                  |
| The currency is not on sale                                                       | Above Pay                                                                                                  | Off                                  |
| The place the order goes from can't sell to that State (`delivery_outside_state`) | Above Pay                                                                                                  | Off                                  |
| The business details don't fit the billing address                                | Beside the details                                                                                         | Off                                  |
| Another order of the shopper has the piece, the coupon or the balance             | Above Pay, naming that order                                                                               | On                                   |

Pay comes back on by itself: the price is read again when the shopper changes a choice, and when the bag changes, here or in the header's cart.

## Paying with the wallet

When the shopper's wallet holds a balance, the quote carries `wallet`: the balance (`balanceINR`), what it takes off this order (`takesINR`, and `takes` in the order's currency), what is left to pay (`toPay`), and any rupees an open PayPal dispute holds (`heldINR`, with the orders named in `holds`). Only the balance less the hold can be used. In the **Your gift cards and wallet** step, **Use my wallet** starts ticked and the shopper may untick it (`useWallet`). In another currency the step shows the rupee amount at today's rate.

The same step holds the gift card balance (`giftCards` in the quote, `useGiftCards` in the request, ticked at first). It is taken off before the wallet, from the cards that expire first, and is switched off while a gift card is in the bag. See [Gift cards](./gift-cards.md).

Pay sends what the screen showed, for the wallet as for everything else (see [What the shopper saw](#what-the-shopper-saw)): when our rate has moved, the wallet's rupees are worth another amount in the order's currency, nothing is charged and the shop shows the new figures in a popup. An order the wallet covers in full is placed without a gateway and opens on its paid view (see [An order with nothing to pay](#an-order-with-nothing-to-pay)). The wallet's share is a payment of its own, never a discount. The rules for the wallet are in [Customer wallet, refund rules and payment disputes](/business-flows/wallet-and-disputes).

## An order with nothing to pay

An order with nothing left to pay is placed at Pay with no gateway step. It is one rule, read from the order's own money, whatever left nothing due:

| What left nothing due                                                                  | How the order reads                                                            |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| The wallet, the gift card balance, or both, pay the whole total                        | Paid, by those payments                                                        |
| A coupon for the whole price of the goods, with delivery free or taken off by a coupon | Paid, with a total of ₹0 and no payment record                                 |
| Promotional gift card money over the whole of the goods, with nothing else to pay      | Paid, with a total of ₹0; the promotional money is a discount, never a payment |

- **The rule.** `ShopPaymentsService.placeWhenNothingDue` reads the order's money by the order money rule (`AdminOrdersService.summary`) and places the order when its payment status is placeable. Core's `derivePaymentStatus` reads an order whose discounts take its whole price as **Paid** (`coveredByDiscounts`: goods with a price, a total of ₹0 and nothing due), so the same rule places such an order made by staff.
- **No gateway is asked.** No payment attempt is made for the order, a missing or switched-off gateway does not stop it (`noGateway` is given only when something is left for a gateway), and `start` refuses a payment of nothing (`nothing_to_pay`).
- **Once.** The order is read again inside the placing transaction and placed by a write guarded by its revision, and the ordered pieces leave the bag in that transaction; gift cards and **Order confirmed** follow once, from the request that placed it. Two presses, two tabs or two copies of the API place it once, and the same request sent again is answered with the same placed order.
- **What the shopper sees.** Pay answers `handoff.kind: 'none'` and the shop opens the payment return page on its paid view ("Thank you! Your order is placed").
- **Goods without a price are never sold for nothing.** A product, variation or set whose own selling price is ₹0 cannot go in a bag (`priceCartLine` refuses it as `no_price`); a line already in a bag reads as unavailable, which keeps Pay off (`lineProblem`). An order whose goods themselves come to ₹0 is not placed by this rule.

## What the shopper saw

Every quote carries `seen`: one value for everything the quote was priced from and the order will be made from. It covers the bag's lines (product, variation, quantity, price, options, measurements, a set's pieces, a gift card's details), both addresses and the address in India, the currency, the coupons applied, the delivery charge, what the wallet and the gift card balance take, and the total in rupees and in the order's currency. The rule that lists these is core's `checkoutSeenText` (`packages/core-domain/src/orders/checkout-seen.ts`); the API hashes its text, and the shop never reads into the value.

Every Pay sends `seen` back unchanged, with `expected` (the total and what the wallet and the gift cards take, for the popup's words). The server prices the live bag again and compares:

| The live bag gives   | Pay                                                                                                                                       |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| The same `seen`      | Makes the order from exactly those figures.                                                                                               |
| Another `seen`       | Charges nothing and answers `checkout_amount_changed` with the figures as they are now. The page reads the quote again and shows a popup. |
| A Pay with no `seen` | Is not read at all (`400`): there is no way to pay without saying what was shown.                                                         |

So a price that rose, a coupon switched off, a delivery charge that changed, a line added in another tab, a saved address edited elsewhere or our rate moving while the page was open never charges an amount the shopper did not see. The value is worked out from the live bag each time and is never stored for comparison.

A saved address is checked again each time it is used, by the same check a typed address gets (`AddressBookService.check`): the order keeps the State's name and, in India, its GST State code from the country data, never from what was once typed. A saved address the check cannot take (no country code, no mobile, a PIN code that is not in its State) is refused with `saved_address_incomplete`, and the shopper corrects it under My Addresses or types a new one. A saved address in a country the shop doesn't offer, or with a phone number of one, is refused by that country's name (`country_not_offered`, "We don't offer San Marino."), and the shopper picks another address.

## One checkout, one order

`seen`, with the business details typed at Pay, is also the order's own key (`checkoutKey`, beside the order record, written once when the order is made). It names the bag's own lines, so one checkout makes one order, whatever its amount, until that order is cancelled.

- The same request sent twice (its `idempotencyKey`) answers with the same order.
- Another request for the same checkout (Pay in a second tab, Back and Pay again, a second copy of the API) finds the order this checkout made. One still waiting for payment is used: its pieces are held again when the hold has ended, and a new payment attempt starts. One placed already (with nothing to pay, or paid from another tab, while its lines are still leaving the bag) is the answer as it stands, with no gateway step, so the shop opens its paid view.
- A waiting order found this way is used only while the request chooses what the order was made with: the addresses, the currency, the coupons, the wallet and the gift card balance (`checkoutChoicesText`). An address picked while its price was still on the way comes with the earlier `seen`, so the checkout is priced again: when that gives anything other than `seen`, Pay is refused with `checkout_amount_changed` and the first order is left as it is.
- Two such requests arriving together still end with one order. MongoDB keeps one order per `checkoutKey` among orders that are not cancelled (the unique key `shop_order_per_checkout`, listed in `once-per.ts` and built by release step 0076); the request that loses has its whole transaction undone (its order number, its hold on the pieces, its coupon uses, anything the wallet or a gift card paid) and carries on with the order that won. The same holds when it was stopped before that key: the first order has the last pieces, the coupon or the balance, or the bag is empty because that order is placed. It is this checkout's own order, never an earlier one to replace.
- Once that order is cancelled, the same checkout makes a new order. A placed order's lines leave the bag, so goods put in the bag again are new lines with a new key: a shopper may buy the same goods again.
- A checkout changed in any way (an address corrected, a line added, another currency, business details) has another key and makes its own order. When the earlier order has the last pieces, a coupon or the balance the new one needs, the new one [takes its place](#a-changed-checkout-takes-the-first-orders-place). So does one in another currency, whatever is to spare. Otherwise, with pieces and balance to spare and no coupon, both stand: the earlier one stays open until it is paid or the unpaid sweep cancels it.

### The pieces the shopper already holds

Pay takes an order's pieces out of stock for 15 minutes, so to everyone else they are sold. They are the shopper's own, though: after **Back** from the payment page, a one-of-a-kind piece must not read "This item is out of stock" to the person holding it. The hold belongs to the order, and the order to the shopper's account.

The bag (`CartLinesService`), the quote and Pay count every piece that this shopper's own shop orders keep while they wait for payment (`piecesKept` in core) as free for that shopper. This holds whether the checkout is unchanged, and Pay goes back to the order, or changed, and the new order takes its place.

- Pressing Pay again on an unchanged checkout opens a new attempt on the same order. There is one order and one hold, however many times or in however many tabs Pay is pressed.
- Presses within the same minute share one attempt. Its row is written before the gateway is asked and only one press writes it; the others wait for the gateway's answer to that press, up to 20 seconds, and go to the same payment page.
- A guest, another shopper and every product page read the stock as it is, without these pieces.
- An order staff made for the shopper is not counted: the shop never goes back to it or takes its place, so its pieces read as sold.
- When the 15 minutes have ended, the pieces are ordinary stock again. Pay keeps them again while they are free; once sold, the line says so.

### The balance the shopper already used

Pay takes the wallet's and the gift cards' shares when it makes the order, before the gateway's page opens. When the payment is then refused, cancelled or left open, those rupees stand on the unpaid order. They are still the shopper's.

The quote adds them back (`ShopPaymentsService.waitingShares`): the wallet's share to the wallet's balance, and each gift card's draw to the lot it came from. It counts the shopper's own shop orders that wait for payment, while no other money is on them and staff are not looking at a payment. So the page offers the same balances with the same split, the checkout has the same `seen`, and Pay goes back to the same order. A changed checkout [takes that order's place](#a-changed-checkout-takes-the-first-orders-place), and the shares move with it.

A gift card lot that has expired, or whose card is blocked, is not offered again. **My Wallet** shows the entries as they are: used on the order until it is paid, replaced or cancelled.

### A changed checkout takes the first order's place

The shopper goes back from the payment page, changes something and presses Pay again. The new order needs the pieces, the coupon use or the balance that their first order still holds. Pay takes the pieces first, then the gift card and wallet shares, then the coupon, and whichever is short sends it to ask the shopper's own orders for it (`takingOver`). It asks how each of them stands (`ShopPaymentsService.earlier`): the gateway is asked about each of its payment attempts, and a payment the gateway has settles that order there and then.

**Another currency ends the first order at once**, even when nothing is short. The new order cancels every unpaid order the shopper made from the same bag (it shares a cart line) in another currency (`leftForAnotherCurrency`), in its own transaction, so pieces, coupon uses and balances are free at that moment. One thing differs from the table: a first order whose gateway gives no answer is left to the unpaid sweep, so a gateway that is down never stops a payment at the other one.

| The first order                                                                                                                                                                                                                                                                                 | What Pay does                                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Made in the shop, unpaid, and nobody did more than open its payment page                                                                                                                                                                                                                        | The new order takes its place in one transaction: the first order is cancelled as not paid, and its pieces and its coupon uses are free for the new order. What a wallet or gift card balance paid on it goes back to that balance in the same step, and the new order takes its own share from there |
| Paid, or money for it may be on its way: a bank is still deciding, the gateway gives no answer, a payment is recorded on it (a wallet or gift card share is no such payment), a payment link staff sent is still open, or its own Pay was pressed less than a minute ago and has no attempt yet | Changes nothing, charges nothing and names that order: `piece_order_being_paid`, or `coupon_order_being_paid` or `balance_order_being_paid` when the coupon or the balance was short. The shopper checks that order first                                                                             |
| Made by staff for the shopper                                                                                                                                                                                                                                                                   | Changes nothing and names that order: `piece_on_waiting_order` or `coupon_on_waiting_order`. The shop never cancels an order staff made                                                                                                                                                               |
| None of them has it                                                                                                                                                                                                                                                                             | The pieces are sold (`out_of_stock`), or the coupon's last use or the balance went elsewhere and the popup shows the price as it is now                                                                                                                                                               |

- **No other shopper gets the piece in between.** The first order lets go and the new one keeps in the same transaction, so the piece is never free for anyone else.
- **Two tabs at once** end with one order holding the piece, the coupon and the balance. Both write the first order, so one goes first and the other judges the orders again.
- **A payment that lands on a replaced order is given back in full** through its refund voucher. That order is never opened again, so the piece is sold once and the coupon used once.
- **Each order's history names the other**: `replacedBy` on the first order's cancel (with `coupon` when its use moved), and `replaces` on the new order. The shopper's list reads "Replaced by" with the new order's number under **Cancelled**, and the first order's page says the newer order took its place, never that they failed to pay.

Each press of Pay is its own attempt at the gateway. When two gateway pages of the one order are both paid, the second payment is kept on the order as money paid ahead and the order is marked for review with the reason `paidTwice`, for staff to refund.

More reasons mark an order for review from a gateway's answer (each shows under Needs attention on the order page):

| Reason                    | When                                                                                                                                                                                                                                                                                             |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `referenceOnAnotherOrder` | The gateway's reference for the payment is already recorded on a payment of another order. A reference is recorded once, so nothing is saved on this order; a person checks both orders with the gateway. The same reference reported again for the same order changes nothing and marks nothing |
| `paymentNotRecorded`      | The gateway has the money and the payment could not be saved. The attempt stays as it was, so the sweep asks the gateway again and records the payment when it can; the mark comes off when it does                                                                                              |
| `refundVoucherNotMade`    | The whole payment has to go back and its refund voucher could not be made. No refund is asked for; the payment round tries again, and the mark comes off when the money has gone back or the order goes ahead after all                                                                          |
| `paymentNotFinal`         | The order would be cancelled as unpaid, but the gateway has the payment or the bank is still deciding. The order waits, and the mark comes off by itself with the attempt's final answer ([Payment and order lifecycle](/business-flows/payment-and-order-lifecycle#order))                      |

## Pay and the return

**Pay** (`POST /storefront/checkout/place`, with an idempotency key, `seen` and `expected`) saves the order from the same figures the quote showed, chooses the place or places it goes from, holds its pieces there for 15 minutes and hands the browser to the gateway. A line of a made-to-order product is marked `madeToOrder` on the order as the cart read the product's switch at that moment; no stock is held for it, and a later change to the switch leaves the order as it was sold. The gateway comes back to `/checkout/payment-return?attempt=…`, which asks the API to confirm the attempt (`POST /storefront/checkout/attempts/:attemptId/confirm`). The server's status enquiry decides; the browser's word is never taken.

| Result                  | What the shopper sees                                                                                                            |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `paid`                  | The return page: the order is placed, with **See your order**.                                                                   |
| `pending`               | The return page: the bank hasn't answered; the pieces stay held.                                                                 |
| `refunded`              | The return page: a piece sold before the payment arrived, and the payment was refunded in full.                                  |
| `failed` or `cancelled` | Back on the checkout (the return page is replaced in the history), with the popup below or a "didn't go through" line above Pay. |

The return page hands the outcome to the checkout in the browser's history state, never in the URL, and the checkout clears it before opening the popup, so a reload or **Back** never opens it again.

### After the order is placed

More than one caller can settle a payment at the same moment. CCAvenue sends its return and its server notice together by design, and every API copy runs the payment round. The payment is recorded once, by its gateway reference. One step saves the attempt's answer, the payment, its voucher in the books and the order. When the payment places the order, the same step spends its coupon uses, takes the ordered pieces out of the bag and sets the order's `placedEffectsAt`. The settler whose conditional write sets that field then issues the gift cards and sends Order confirmed; every other stops there, so each runs once per order. A wallet-paid order follows the same rule; when its server stops after Pay made it and before it is placed, the payment round places it as its 15 minutes end, while its pieces are still kept.

A payment that was refused or cancelled is one step as well: the attempt's answer, the pieces and coupon uses that go back, the waiting message and the mark that comes off.

The mark that sends an order to staff is part of the same step: `paidTwice` is saved with the second payment, `referenceOnAnotherOrder` and the reasons an answer is held for a person with the attempt's own answer. When the step can't be saved, nothing of it stays: the attempt stays as it was, the order is marked `paymentNotRecorded`, and the payment round asks the gateway again.

### The currency popups

Both are the shop's confirmation modal (`theme-modal`, `icon-box`, `button-box`) over the checkout. Each has its switch in Settings › Payment method (`popups.paypalChooseCurrency`, `popups.inrCardRefused`); with its switch off, the shopper gets the line above Pay saying the payment didn't go through:

- **Please choose your currency** (after PayPal returns without a completed payment): ₹ first for shoppers billed in India, each row naming how it pays ("Card, UPI, net banking" or "PayPal"); **Close** and **Continue in ₹**.
- **Switch to your region's currency** (the INR gateway refused a card from abroad): no ₹, the billing country's currency first and marked "From your billing address"; **Try another card** and **Continue in £**. It opens only while the shop sells another currency; with rupees alone (PayPal's keys missing) the shopper gets the line above Pay saying the payment didn't go through.

The popups list ₹, £, US$ and € where the shop offers them; **More currencies** adds the shop's other currencies, named by the browser in the page's language. **Continue** sets the shop's currency, so the checkout quotes again in it.

## Correction matrix

| Failure                   | Response                                                                     |
| ------------------------- | ---------------------------------------------------------------------------- |
| Piece can't go there      | Named under the line with **Remove**; Pay stays off                          |
| Coupon can't apply        | Kept off the total, with the reason                                          |
| Address invalid           | One message per field, from the country rules                                |
| Something changed at Pay  | The reason where it belongs; see [When Pay is refused](#when-pay-is-refused) |
| Payment didn't go through | Back to the checkout with the popup or the retry line                        |

## Limitations

- The checkout shows no tax lines: GST is included in the price.
- The business details typed at checkout are not remembered for the next order.
- There is no live GSTIN name lookup; the contract checks only the GSTIN's shape, State code and check digit.
- The checkout does not call `GET /promotions/active` or `POST /promotions/validate`; its coupons come from the quote.

## Debugging checkpoints

1. Confirm the shopper is signed in and the server cart holds the lines.
2. Read the quote response before the page: `payBlocked`, `shipping.reason`, `coupons` and `couponRefusals`.
3. Check canonical INR inputs before converted values.
4. Check the currency's stored rate and the markup.
5. Check the zone's rule set and its version.
6. When a piece reads out of stock to the shopper who just pressed Pay, look for their order that waits for payment: it counts for them while it was made in the shop (`channel` is `shop`) and its lines are still held (`held`).
7. After a gateway return, read the attempt (`GET /storefront/checkout/attempts/:attemptId`) before the page.
