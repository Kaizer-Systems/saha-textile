---
title: Take an order for a customer
description: Place an order on a customer's behalf in Create order, choose how it is paid, send a payment request, and record money that arrives by UPI, card, bank transfer or cash.
status: implemented
audience: [beginner, operator]
last_verified: '2027-01-02'
search_keywords: create order phone order whatsapp order admin order checkout payment link payment request upi utr bank transfer card cash on delivery on account credit keep the order open add pieces close the order record payment mark received coupon wallet
source_of_truth:
    - apps/admin/src/app/features/order/create-order
    - apps/admin/src/app/features/order/checkout/order-checkout.html
    - apps/admin/src/app/features/order/checkout/order-checkout.ts
    - apps/admin/src/app/features/order/details/details.html
    - apps/admin/src/app/features/order/details/order-payment-popup.html
    - apps/admin/src/app/features/order/details/order-request-popup.html
    - apps/admin/src/app/features/order/details/order-close-popup.html
    - apps/admin/src/app/features/order/order.routes.ts
    - apps/admin/src/app/shared/data/menu.ts
    - apps/api/src/admin-orders/admin-orders.controller.ts
    - packages/core-domain/src/orders/status-machine.ts
---

# Take an order for a customer

A customer who orders by phone, by chat or in person, and wants the goods delivered, gets an order made for them in **Create Order**. The order is the same kind as one placed on the website: it is priced by the same rules, holds its pieces, and is packed, invoiced and shipped the same way.

This guide covers making the order, choosing how it is paid, sending a payment request, and recording money that comes in by hand. For a customer who pays and takes the goods across the counter, use [Sell at the counter](./sell-at-the-counter.md).

## Who does this and what they need

The **Counter staff** and **Store manager** roles can do every step, with the exceptions named under the table. Permissions are shown as the Roles screen names them.

| To do this                                              | Permission on the Roles screen                   | Code               |
| ------------------------------------------------------- | ------------------------------------------------ | ------------------ |
| Open **Orders › Create Order** and place an order       | Orders › Create order                            | `order.create`     |
| Open the order afterwards                               | Orders › See orders                              | `order.index`      |
| Add a customer who is not on file                       | Customers › Add customers                        | `customer.create`  |
| Add a business that is not on file                      | Customers › Add businesses                       | `business.create`  |
| Keep an order open, add pieces and close it             | Orders › Keep an order open and add pieces       | `order.open`       |
| Record a payment, or mark a waiting payment as received | Orders › Record payment                          | `order.payment`    |
| Send, resend or cancel an online payment request        | Orders › Ask for online payment                  | `order.send`       |
| Add an Indian invoice address to an order sent abroad   | Orders › Add the invoice address                 | `order.address`    |
| Allow one order over a business's credit limit          | Customers › Allow an order over the credit limit | `business.approve` |

Two rows are exceptions. The Counter staff role does not hold **Add businesses**. Neither role holds **Allow an order over the credit limit**: with the starting roles it stays with the Administrator until it is given to someone as an extra permission. The **Customer support** role can send payment requests and add the invoice address on an existing order, and cannot create an order or record a payment.

## Step 1: Choose the buyer and fill the cart

1. Open **Orders › Create Order**. Leave **Sold at the counter** off.
2. Under **Order for**, choose **Shop customer** for a person or **Business** for a business that buys from the shop.
3. Find the buyer. Type a name, phone number or email (for a business: name, phone or GSTIN) and pick them from the list.
    - A person not on file: press **Add customer**, fill in **Name**, **Email** and **Phone**, choose how they activate their account, and press **Submit**. This makes a customer account.
    - A business not on file: press **Add business**.
    - For a business the card shows its credit ("Credit: ₹… available of ₹… · 30 days"), its standing, its zone and the GSTIN its invoices go to.
4. Choose the **Currency**. Leave it on rupees for a buyer in India. Another currency prices the cart at the stored rate plus the PayPal markup, and can be paid only through the online request; a payment taken by hand is always in rupees.
5. Add the pieces. Search by name or SKU, or pick a category, then press **Add** on a card. A set opens **Configure**; an item with several colours or designs opens a list to choose from. Each card shows the stock that can be shipped ("12 online · ships from Barasat warehouse").
6. Check the **Cart**. Change quantities with the plus and minus buttons. Each line names the place it would go from. A line with a problem says so in red and must be removed or lowered before checkout.
7. Press **Proceed to Checkout**. The button stays off until the cart has a buyer, at least one piece and no line with a problem.

An order made here counts the stock of every location that ships online orders. The location shown in your header does not change it.

When the pieces sit at two locations, the cart says "Goes from two places. Two parcels and two tax invoices. Delivery is charged once."

| A line in the cart says                          | Meaning                                         | What to do                                      |
| ------------------------------------------------ | ----------------------------------------------- | ----------------------------------------------- |
| "Out of stock: remove it or lower the quantity." | No free piece is left, or fewer than you asked. | Lower the quantity or remove the line.          |
| "Fewer in stock than asked for."                 | Some pieces are free, but fewer than you asked. | Lower the quantity.                             |
| `No longer on sale: remove it.`                  | The product was taken off sale.                 | Remove the line.                                |
| "Price not set for this zone: remove it."        | The business's zone has no price for this item. | Remove it, or ask for the zone price to be set. |

## Step 2: Addresses, delivery and coupons

1. Under **Delivery address**, pick one of the buyer's saved addresses or press **Add new** and type one. For a person, tick **Save to …'s addresses** to keep a new address on their account.
2. Under **Billing address**, leave **Same as delivery address** ticked, or untick it and pick or type another. A business's GST invoice always carries its legal name and GSTIN.
3. When both addresses are outside India, the **Indian invoice address** card appears. Fill it in if you have it. Left empty, the order says "Invoice address needed" and cannot be packed until someone adds it from the order page.
4. Read the **Delivery** card. It shows the shipping charge and the rule set that priced it. If a piece cannot be sent to the address, the card names it and **Place order** stays off until you remove it.
5. To use a coupon, press **+ Apply a coupon** and pick one from the list of coupons this order can use, or type a **Coupon code** and press **Apply**. A coupon that cannot be used says why, for example "the order is below its minimum" or "this buyer has used it already".
6. If the buyer has a wallet balance, the **Wallet** card offers to use it. Untick it to leave the balance for a later order.

The **Checkout** summary on the right shows the subtotal, each coupon, shipping, **Round off** when the total has paise to round, and the total. GST is inside the prices.

## Step 3: Choose how the order is paid

Under **Payment**, choose one way. A way that cannot be used is greyed and says why.

| Way                     | What you fill in                                                                                                                       | The button reads                                                           | What the software does                                                                                                                                                               |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Payment link**        | Nothing. The card shows the amount, who the request goes to and until when it is valid.                                                | **Place order and request payment**                                        | Saves the order as Awaiting payment, holds the pieces, and asks the payment gateway to send the buyer its own request. When the buyer pays, the order becomes Placed by itself.      |
| **UPI**                 | **Amount received**, **UPI reference (UTR)** (12 digits, from the buyer's payment screen), **Paid on**, and an optional proof note.    | **Place order · paid by UPI**                                              | Saves the order with the payment recorded against it.                                                                                                                                |
| **Card**                | **Amount received**, the **Approval code** (the 6-digit code on the machine's slip) and **Paid on**.                                   | **Place order · paid by card**                                             | Saves the order with the payment recorded against it.                                                                                                                                |
| **Bank transfer**       | **Transfer type** (NEFT, RTGS or IMPS), **Amount**, **UTR**, **Received?** and, once it is in, **Received on**                         | **Place order · paid by NEFT** or **Place order · awaiting bank transfer** | With "Yes, it's in our account": recorded as paid. With `Not yet: place the order as Awaiting payment`: the order waits, and you mark the payment received when the money arrives.   |
| **Cash on delivery**    | **Collected by** (our staff on hand delivery, or the courier's cash-on-delivery service), **Amount to collect**, and an optional note. | **Place order · cash on delivery**                                         | Saves the order as Placed with its payment shown as "Due on delivery". When the cash is collected, record it on the order with the receipt number as the reference.                  |
| **On account**          | Nothing. The card shows the business's credit after this order and when payment falls due.                                             | **Place order on account**                                                 | Saves the order as Placed and adds it to the business's customer account. Offered to a business only.                                                                                |
| **Keep the order open** | Nothing.                                                                                                                               | **Keep the order open**                                                    | Saves an open order. Its pieces are held, more can be added, and payments can come in at any time. Shipping is worked out when the order is closed. See [Open orders](#open-orders). |

When the wallet covers the whole order, the card says "Nothing more to pay: the wallet covers this order." and the button reads **Place order**.

After the order is placed the screen says "Order … placed" and opens the order's page.

### Why a way of paying is greyed

| The card says                                                   | Meaning                                                                                             |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| "Needs a bank in Settings › Payment methods"                    | The method has no bank account behind it.                                                           |
| "Switched off in Settings › Payment methods"                    | The method is switched off for the shop.                                                            |
| "Not used here, as set in Settings › Payment methods"           | The method is not offered for orders made in the admin.                                             |
| "Switched off in the order settings"                            | The method is off in the order settings.                                                            |
| "Payments by hand are taken in ₹ only"                          | The order is in another currency. Switch the currency to rupees or use **Payment link**.            |
| "Only for businesses"                                           | **On account** needs a business buyer.                                                              |
| "Business accounts are switched off"                            | The Business accounts feature is off.                                                               |
| "Credit is on hold for this business"                           | The business may still order and pay by link, UPI, bank transfer or cash. It cannot buy on account. |
| "This business is blocked"                                      | No order can be placed for it at all, paid or unpaid.                                               |
| "Over the credit limit: needs the credit override and a reason" | The order is larger than the credit the business has left. See below.                               |
| "Needs the permission to keep orders open"                      | You do not hold Orders › Keep an order open and add pieces.                                         |

### An order over the credit limit

When an order on account is larger than the business's available credit, the card says "Over the credit limit by ₹…". Three things can be done: take part of the money now by another way, ask the business to pay older invoices first, or allow this one order. A person who holds Customers › Allow an order over the credit limit types the reason and presses **Allow once**. The reason is kept with the order.

## Step 4: Follow the payment on the order page

Open the order from **Orders › All Orders**. Its **Payments** card lists every payment with its method, reference, amount, the day it was received, who recorded it and its status.

### An online payment request

After **Place order and request ₹…**, which names the amount the request asks for, the Payments card shows the request with its status, **Requested** and **Valid until** times, and two links: the shop's own link, for chats and for the shop's own SMS and email, and the gateway's own link.

| Button                   | What it does                                                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| **Copy**                 | Copies the link so you can paste it into a chat.                                                                         |
| **Send as SMS**          | Sends the shop's own SMS with the link. It goes only when pressed, to a mobile in any country.                           |
| **Send as email**        | Sends the shop's own email with the link. It goes only when pressed.                                                     |
| **Check payment status** | Asks the gateway whether the request is paid. A paid request is recorded at once and the order becomes Placed.           |
| **Request again**        | After a request expired, failed or was cancelled: makes a new one, priced at today's rate. The shop's link points to it. |
| **Cancel request**       | Withdraws the request.                                                                                                   |

A pending UPI payment can take up to 15 minutes; the gateway reports the result by itself. When the buyer pays another way instead, press **Record payment**: the open request is cancelled.

A request can be made on any order with money due. Press **Request online payment**, check the **Amount** (at most the amount due, in whole rupees) and who it is sent to, and press **Send the request**.

### Record a payment taken by hand

1. On the order's **Payments** card, press **Record payment**.
2. Choose the **Method**.
3. Check **Amount received**. It is filled with the amount due; change it to what came in.
4. Type the reference: the UTR, the approval code, the receipt number or the courier's cash-on-delivery remittance number.
5. Set **Received on**. It cannot be after today or before the day the order was made.
6. For a bank transfer, choose "It's in our account", or `Not yet: wait for it` to record the transfer as waiting.
7. Press **Record ₹…**.

The software says what the amount does before you record it: "Pays the amount due now in full.", "₹… stays due after this payment.", or "₹… more than is due now." To take more than is due, tick **Take the extra as an advance, kept on this order for later**. The extra stays on the order as "paid ahead".

Each payment gets a receipt number. The printer icon beside it prints the receipt.

A transfer recorded as waiting shows **Mark received**. Press it when the money is in the account, copy the UTR from the bank statement and pick the day the money came in under **Received on**: the order then moves from Awaiting payment to Placed.

For money sent from abroad by bank, the pop-up's **From abroad** tab asks for the currency, the amount sent, the bank's exchange rate, the charges taken out, the rupees credited and the bank's FIRA or FIRC number and date.

## Open orders

An open order suits a buyer who chooses pieces over several days. Its page shows "Open order since …", the pieces held, and a **Balance** card with **Goods so far**, what is paid and **Due now**.

- **Add pieces** opens Create order for this order. Add to the cart and press **Add to order …**. The pieces are held from the moment they are added. On an order in pounds or another currency, each piece is priced at the rate the order was opened at, whatever the rate is that day.
- The remove button on a line (**Remove these pieces**) takes those pieces off the order and frees them.
- **Record payment** and **Request online payment** work at any time. An online request can only be for the amount due.
- **Close the order** stops adding pieces. The pop-up works out the shipping for one parcel and shows **Order total**, **Paid so far** and **Due to close**. Under **Then**, choose to request the amount online, to close and take the shipping by hand later, or, for a business, to put the amount on its account. Press **Close the order**.

A closed order that is paid, or on account, carries on to packing. One that still waits for money becomes Awaiting payment.

## What the order page tells you to do

| The order page says                         | Meaning                                                             | What to do                                                            |
| ------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------- |
| "Invoice address needed."                   | Both addresses are abroad and no complete Indian address was given. | Press **Add invoice address**. The order cannot be packed until then. |
| "Payment link expired … without a payment." | The request ran out unpaid.                                         | **Request again**, record a payment by hand, or cancel the order.     |
| "Payment to check."                         | The bank answered "pending" and has said nothing since.             | Press **Check payment status**, or wait.                              |
| "Payment to review."                        | A gateway answer did not add up.                                    | Open the order's **Payments** card and check the gateway's answer.    |
| "Open a long time."                         | An open order is older than the reminder set for open orders.       | Call the buyer; close or cancel the order.                            |

The same orders are counted under **Needs attention** at the top of **Orders › All Orders**.

## When something is refused

| The screen says                                                                           | What it means                                                   | What to do                                                                                                                |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| "Choose who the order is for before checkout."                                            | The cart has no buyer.                                          | Find or add the buyer.                                                                                                    |
| "Choose or add the delivery address to see the shipping and the total."                   | No delivery address is chosen.                                  | Pick or add one.                                                                                                          |
| "… can't be sent to this address: remove it from the cart." with "Place order stays off." | The shipping rules do not send that item to the address.        | Go back to the cart and remove it, or use another address.                                                                |
| "The order couldn't be priced. Check the address and the cart."                           | The address or a line is incomplete.                            | Correct the address; check each cart line.                                                                                |
| "The total changed while this page was open, from ₹… to ₹…."                              | A price, a coupon or the stock changed. Nothing was placed.     | Check the figures shown and place the order again.                                                                        |
| "PUJA500 can't be used · all its uses are taken"                                          | Another order took the last use. Nothing was placed.            | Check the new total and place the order again.                                                                            |
| "PayPal can't take payments from India."                                                  | The billing address is in India and the currency is not rupees. | Press **Switch to ₹**. If the order is already placed, it is cancelled and the same order is made in ₹, after asking you. |
| "The order is saved, but the payment request didn't go. Send it from the order page."     | The order exists; the gateway did not take the request.         | Open the order and press **Request online payment**.                                                                      |
| "Payment links are switched off in the order settings."                                   | Online requests are off.                                        | Take the payment by hand.                                                                                                 |
| "Whole rupees only. Ask for an amount with no paise, or for all that is due."             | An online request is for whole rupees.                          | Correct the amount.                                                                                                       |
| "The billing contact has no email address or mobile number to send the request to."       | The gateway has nowhere to send its request.                    | Add an email or a mobile number to the buyer, then send again.                                                            |
| "Available once MSG91 is set up"                                                          | The shop's own SMS and email service is not connected.          | Copy the link and send it yourself.                                                                                       |
| The No access page                                                                        | Your role does not hold the permission the page asks for.       | Ask the Administrator.                                                                                                    |

## Behind this guide

- [Create order](../admin/create-order.md): the buyer, the product cards, the cart, the checkout and every payment card.
- [Orders list and order page](../admin/orders-list-and-order-page.md): the order page card by card, payments typed by hand and payment requests.
- [Admin ordering and zones](../business-flows/admin-ordering-and-zones.md): how ordering in the admin fits together, with zones and business buyers.
- [Checkout](../business-flows/checkout.md): how an order is priced, whole rupees and the stock hold.
- [Payment and order lifecycle](../business-flows/payment-and-order-lifecycle.md): order statuses and what moves an order between them.
- [Payment methods](../accounts/payment-methods.md): which ways of paying are offered where, and the bank behind each.
- [Businesses and zones](../admin/businesses-and-zones.md): business accounts, credit limits and standing.
- [Coupons](../admin/coupons.md): coupon rules and why a coupon is turned down.
- [Wallet and disputes](../business-flows/wallet-and-disputes.md): the customer wallet.
- [Pack, invoice and ship an order](./pack-invoice-and-ship-an-order.md): what happens to the order next.
