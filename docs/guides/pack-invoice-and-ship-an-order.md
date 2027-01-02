---
title: Pack, invoice and ship an order
description: Take a paid order from Placed to Delivered, by checking each piece on the stock-out note, making the tax invoice, adding the e-way bill, sending the parcel and marking it delivered.
status: implemented
audience: [beginner, operator]
last_verified: '2027-01-02'
search_keywords: pack order stock-out note good can't go left out make the tax invoice money left held parcel courier tracking shipped delivered e-way bill e-invoice irn delivery challan split shipment two places assign location update status proof of delivery
source_of_truth:
    - apps/admin/src/app/features/order/details/details.html
    - apps/admin/src/app/features/order/details/order-ships-from.html
    - apps/admin/src/app/features/order/details/order-ships-from.ts
    - apps/admin/src/app/features/order/details/order-stock-out-notes.html
    - apps/admin/src/app/features/order/details/order-stock-out-notes.ts
    - apps/admin/src/app/features/order/details/order-make-invoice.html
    - apps/admin/src/app/features/order/details/order-status-popup.html
    - apps/admin/src/app/features/order/details/order-edoc-popup.html
    - apps/admin/src/app/features/order/details/order-parcel-challans.html
    - apps/admin/src/app/features/order/order.html
    - apps/api/src/stock-out-notes
    - apps/api/src/admin-orders/admin-orders.controller.ts
    - apps/api/src/routing/order-ships-from.controller.ts
    - packages/core-domain/src/orders/status-machine.ts
    - packages/adapters-db-mongo/src/seed/starting-roles.ts
---

# Pack, invoice and ship an order

A paid order moves through five statuses on its way to the buyer: **Placed**, **Processing**, **Packed**, **Shipped** and **Delivered**. The pieces are checked on a stock-out note, the tax invoice is made for the pieces that can go, and the parcel leaves with its courier details.

This guide is for the people who pack and send orders, and for the manager who makes the tax invoice. A counter sale needs none of it: it is invoiced and handed over at the till.

## Who does this and what they need

The work is shared. The **Godown and packing** role checks pieces, makes parcels and adds e-way bills. The **Store manager** role makes the tax invoice. Permissions are shown as the Roles screen names them.

| Step                                                          | Permission on the Roles screen              | Code             | Godown and packing | Store manager |
| ------------------------------------------------------------- | ------------------------------------------- | ---------------- | ------------------ | ------------- |
| Open the order                                                | Orders › See orders                         | `order.index`    | Yes                | Yes           |
| Assign or change the location an order ships from             | Orders › Edit orders                        | `order.edit`     | No                 | Yes           |
| Print the stock-out note and mark each piece                  | Orders › Check pieces on the stock-out note | `order.check`    | Yes                | Yes           |
| Make the tax invoice, or close a note with nothing to invoice | Orders › Make the tax invoice               | `order.invoice`  | No                 | Yes           |
| Make an e-invoice or an e-way bill                            | Orders › Make e-invoices and e-way bills    | `edocs.generate` | Yes                | Yes           |
| Send a parcel, mark it shipped or delivered                   | Orders › Parcels                            | `order.ship`     | Yes                | Yes           |
| Move the order to Processing by hand                          | Orders › Change order status                | `order.update`   | No                 | Yes           |

Every step except opening the order also needs you to **work at** the location the order, or the note, belongs to. At a location you can only look at, the buttons are off and the note says "You don't work at …, so you can look at this note but not change it."

## Find the orders to pack

Open **Orders › All Orders**. The tiles on top count the orders in each state: **Needs attention**, **Awaiting payment**, **To pack** and **Shipped, not delivered**. The buttons under them list the orders of one status: press **Placed** or **Processing** for the orders to pack, **Packed** for those ready to send, and **Shipped** or **Part shipped** for those on their way. Then open an order.

An order can be packed once it is **Placed**: paid in full, cash on delivery, or on a business's account. An order that is **Awaiting payment** waits for its money first.

## Step 1: Check where the order ships from

The **Ships from** card names the location that sends the order. Most orders already have one, chosen by the rule in **Settings › Order routing**.

- **One location**: nothing to do.
- **Two places**: no single location has every piece, so the order goes as two parcels with two tax invoices under one order number. Each location packs its own part.
- **Not assigned**: a manager decides. The card suggests a location, or a split, with the free pieces at each place. Press **Confirm** to accept the suggestion, or **Change** to choose.

In **Assign location**, choose the location under **Ship from**. Each choice says how many of the pieces it has. When no one location has them all, choose **Split into two parcels from two locations**, or **Ship from one location after a transfer of the missing piece**, which asks the other location to send its piece first; the order then waits for the transfer and goes as one parcel with one invoice. Read **What this changes** and press **Assign**.

A piece that is already on a tax invoice, or was left out, stays where it is. Where an order ships from cannot change once the order has shipped or been cancelled.

## Step 2: Check each piece on the stock-out note

Each location the order goes from has its own **Stock-out note** card, with the pieces to take off the shelf.

1. Press **Print** to print the note, and collect the pieces.
2. For each piece, choose **Good** or **Can't go**.
3. For a piece that can't go, choose **What is wrong** (**Damaged or torn**, **Stained**, **Missing from the shelf**, **Not the item ordered** or **Other (note needed)**), type what you see, and add photos if they help.
4. Then choose **What happens**:
    - **Send another one of the same**, when the shelf holds a spare. The line under the choice says how many more are here.
    - **Leave it out**. The piece is taken off this order and its price is left for the buyer. With no spare here, this is the only choice.

The first print or mark moves a Placed order to **Processing**. The order's **History** says who printed the note first, and when. Every mark is saved as you make it, so two people can share a note. The line under the table counts progress: "3 of 4 checked: 2 good, 1 can't go."

A made-to-order piece shows **Being made** until it is ready. Mark it **Good** when it is; it then goes on this note's tax invoice.

## Step 3: Make the tax invoice

When every piece on a note is marked, **Make the tax invoice** switches on for a person who holds the permission.

1. Press **Make the tax invoice**.
2. Check the pop-up: the good pieces with their amounts, each piece **Left out** with its reason, **Delivery**, **Invoice total**, **Paid by the buyer** and **Still due on the order**.
3. If a piece was left out and the buyer has already paid for it, the pop-up shows **Money left** and asks **What happens to the ₹…?** Choose one:

    | Choice                              | What it does                                                                                                     |
    | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
    | **Hold it for … until they decide** | The money stays on the order in the buyer's name. One of the other choices is made later, from the order's page. |
    | **Refund it the way they paid**     | The money goes back to the payment it came from.                                                                 |
    | **Add it to their wallet**          | The money goes to the buyer's shop wallet. Offered when the buyer has an account.                                |
    | **Refund it by bank transfer**      | The money is paid to the buyer's bank account.                                                                   |
    | **Use it for a different item**     | Opens Create order for the same buyer with the amount already paid.                                              |

    Giving money back needs Orders › See orders and Orders › Give money back (`order.index`, `refund.action`). The wallet and a different item are offered only for a buyer with an account, and a different item also needs Orders › Create order. Without the permissions the only choice is to hold the money, and someone who holds them gives it back later from the **Held** card on the order.

4. Read **What this changes** and press **Make the tax invoice**.

In one step the software gives the invoice its number, takes the good pieces out of free stock as "sold, waiting to ship", books the sale and its cost on today's date, and holds each piece that can't go where it is: as damaged, as missing, or for a quality check. The note folds to one line: "Checked by … : 3 good, 1 can't go."

An order that goes from two places gets one tax invoice from each. When the last note is invoiced, the order becomes **Packed**.

### When no piece on a note can go

- With another location still sending its part, press **Close the note: nothing can go**. No tax invoice is made for this place, the pieces stay held as marked, and the order carries on with its other place.
- With no other place, the note says "Nothing on this order can go. Cancel it with Cancel and refund to give the money back."

## Step 4: Add the e-invoice and the e-way bill, when the order needs them

The **E-invoice and e-way bill** card appears on an order that needs either document. A badge says how the shop makes them: **Connected** (sent to the government system by the software) or **By hand** (made on the government portal and typed in).

| Document       | Needed for                                                                                                                            | Button                  |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| **E-invoice**  | A business's order, once the shop's GSTIN is e-invoice enabled (**Settings › E-invoice and e-way bill**, **E-invoice enabled from**). | **Generate e-invoice**  |
| **E-way bill** | Goods at or above the value the GST rules set for the journey. Pieces left out do not count.                                          | **Generate e-way bill** |

With a connection, the button makes the document and fills in its number. By hand, it opens a pop-up:

- for an e-invoice, upload **The portal's signed file (JSON)**, which fills in the IRN, the **Ack No**, the **Ack date** and the signed QR; or type them;
- for an e-way bill, type the **E-way bill no.**, pick **Generated on** and **Valid until**, and add the transporter details if you have them.

Press **Save**. While a needed document is missing the card says "Shipped stays off until it is in."

## Step 5: Send the parcel

1. On the order, press **Update status**. The pop-up lists only the steps the order can take; a step that cannot be taken says why.
2. Under **New status**, choose **Shipped**.
3. Under **Ship with**, leave **Courier details typed in**. **A connected courier** can be chosen once a courier is connected in **Shipping › Couriers**.
4. Type the **Courier** (names used before are suggested), the **Tracking number** and, if you have it, the **Tracking link**.
5. Check **Shipped on**. It starts on today; press it to pick another day. Days after today and before the day the order was made are grey.
6. For an order sent abroad, fill in **Shipping bill** (number and date from customs) and **Port code** under **Export**.
7. The pop-up says what **The customer is told**. Press **Mark as Shipped**.

The order becomes **Shipped**, the parcel appears on the **Shipments** card, and the buyer gets the shipped message with the courier and tracking number.

### Sending part of an order first

The pop-up lists every piece with **Ordered**, **Shipped** and the number going in this parcel. Lower a number and those pieces wait for a later parcel. The order is **Shipped** as soon as its first parcel leaves.

**Extra delivery charge for splitting (₹)** shows once a number is lowered. Type a whole-rupee amount when the buyer pays for the second journey; ₹0 means no charge. The charge is added to the order's delivery and shows as due.

To send the rest, press **Send another parcel** on the **Shipments** card, type its courier and tracking number, and press **Send parcel …**. An extra charge typed with the parcel before it is billed now, on a supplementary invoice; the **Shipping charge** card gives its number.

When the pieces of one tax invoice leave in several parcels, each parcel has its own **Delivery challan**, printed from the Shipments card, with the pieces in it and its share of that invoice.

## Step 6: Mark the parcel delivered

1. On the **Shipments** card, press the truck icon beside the parcel (**Update this parcel**).
2. Under **This parcel's status**, choose **Delivered**.
3. Check **Delivered on**, from the day the parcel was shipped to today, and under **Proof of delivery** type who received it or the courier's POD number.
4. Press the button, which reads **Mark … delivered**.

With one parcel, **Update status › Delivered** does the same for the whole order. The order becomes **Delivered** when every piece is in a parcel, no parcel is still on its way, and at least one reached the buyer. The buyer gets the delivered message, and the return window starts from the delivery day.

A parcel can also be corrected here: its courier, tracking number and link can change until it is delivered, and the correction reaches the buyer's order page.

A parcel marked delivered by mistake is put right with the back arrow beside it (**Set back to Shipped**), with the reason. A credit note or a return made for that parcel is cancelled first.

## What can stop a step

| The pop-up or card says                                                              | What it means                                                                   | What to do                                                                                                                                                              |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Make the tax invoice from the stock-out note first"                                 | Packed is reached only through the stock-out notes.                             | Mark every piece, then make the tax invoice.                                                                                                                            |
| "Add the invoice address first"                                                      | Both addresses are abroad and the order has no complete Indian invoice address. | Press **Add invoice address** on the order.                                                                                                                             |
| "Only gift cards: nothing to pack. It's delivered when the last card has gone"       | Every line of the order is a gift card.                                         | Nothing. Each card goes to its holder by email, and the order becomes Delivered after the last one.                                                                     |
| "A payment dispute holds this order, so nothing of it is checked, invoiced or sent." | The buyer disputed a payment, or their bank took it back.                       | Wait until the dispute ends. When the pieces should still be sent, someone with Accounts › Post vouchers presses **Let the order go on** in **Payments** and types why. |
| "Pack it first" / "Ship it first"                                                    | The step is further along than the order.                                       | Do the earlier step.                                                                                                                                                    |
| "Add the e-invoice and e-way bill first"                                             | A needed e-document is missing.                                                 | Generate it on the **E-invoice and e-way bill** card.                                                                                                                   |
| "Some pieces aren't in a parcel yet"                                                 | Delivered waits for every piece to be sent.                                     | Send the remaining pieces, or cancel them.                                                                                                                              |
| "Mark each parcel delivered"                                                         | More than one parcel is on its way.                                             | Mark the parcels one by one on the Shipments card.                                                                                                                      |
| "Only a connected courier sets this"                                                 | **Out for delivery** comes from a courier's own update.                         | Go straight to Delivered.                                                                                                                                               |
| "Mark every piece first."                                                            | A piece on the note is unmarked.                                                | Mark it Good or Can't go.                                                                                                                                               |
| "No spare piece is free here now. Choose "Leave it out"."                            | The spare was sold or held while you were checking.                             | Change **What happens** to **Leave it out**.                                                                                                                            |
| "A made-to-order piece has no spare to send instead."                                | A made-to-order piece cannot be swapped.                                        | Leave it out, or wait until it is made.                                                                                                                                 |
| "A piece on this note can go: make the tax invoice instead."                         | The note is being closed while a piece is marked Good.                          | Press **Make the tax invoice**.                                                                                                                                         |
| "The note changed meanwhile, so it was read again. Check it and carry on."           | Someone else marked the note at the same moment.                                | Read the note again and continue.                                                                                                                                       |
| "This note is already invoiced or closed. The page was read again."                  | Someone else finished the note.                                                 | Nothing; carry on with the next step.                                                                                                                                   |
| "Tax invoices are switched off, so this order can't be invoiced or packed yet."      | The Tax invoices feature is off. The note can be checked, but not invoiced.     | Press **Open Settings › Features** and switch on **Tax invoices**, or ask the Administrator.                                                                            |
| "… is on a stock-out note with no tax invoice yet. Make the tax invoice first."      | A piece chosen for a parcel has no invoice.                                     | Make the tax invoice, then send the parcel.                                                                                                                             |
| "This order moved to … in the meantime. Its steps are shown again."                  | The page was open while someone else moved the order. Nothing was changed.      | Read the steps shown and choose again.                                                                                                                                  |
| "This parcel moved to … in the meantime. Its steps are shown again."                 | The same, for one parcel.                                                       | Choose again.                                                                                                                                                           |
| "You don't have the permission for this step."                                       | The step needs a permission you do not hold.                                    | Ask a colleague who holds it.                                                                                                                                           |
| "You can only use the locations you work at."                                        | The location chosen under Ship from is not one of yours.                        | Choose one of yours, or ask a manager.                                                                                                                                  |
| "That location can't send orders."                                                   | The location does not ship orders.                                              | Choose another location.                                                                                                                                                |
| "An extra delivery charge is asked in whole rupees. Type it with no paise."          | The extra charge has paise.                                                     | Type whole rupees.                                                                                                                                                      |

## If the parcel comes back or is cancelled

- **A parcel the courier brings back** undelivered: on the order's **Returns and credit notes** card, press **Returned to us: make the credit note** beside the parcel. The parcel reads **Came back to us**, and the order **Not delivered** when no parcel of it reached the buyer. See [Returns, refunds and credit notes](./returns-refunds-and-credit-notes.md).
- **Pieces still at the shop** on a part-shipped order that will not be sent: press **Cancel these pieces** on the same card.
- **An order that has not shipped** is cancelled by choosing **Cancelled** under **Update status**. When money was received or a tax invoice was made, the same pop-up shows how the money goes back and its button reads **Cancel and refund ₹…**. An order cannot be cancelled after it has shipped.

## Behind this guide

- [Order fulfilment](../business-flows/order-fulfilment.md): the path of a paid order to a delivered parcel, with the rules behind every step of this guide.
- [Order routing](../admin/order-routing.md): how the location an order ships from is chosen, and Assign location.
- [Orders list and order page](../admin/orders-list-and-order-page.md): the order page card by card.
- [Payment and order lifecycle](../business-flows/payment-and-order-lifecycle.md): the order statuses and what moves an order between them.
- [Tax invoices](../accounts/tax-invoices.md): what the invoice carries, its number and its posting.
- [Returns and credit notes](../accounts/returns-and-credit-notes.md): credit notes, debit notes and the supplementary invoice for an extra delivery charge.
- [Refund vouchers](../accounts/refund-vouchers.md): how money left on an order goes back.
- [E-invoice and e-way bill](../gst-edocs/overview.md): the two paths and their settings.
- [Shipping](../admin/shipping.md): shipping rules and couriers.
- [Purchases and stock](../admin/purchases-and-stock.md): held stock and stock by location.
- [Locations](../admin/locations.md): working at a location or only looking at it.
- [Users, roles and audit](../admin/users-roles-and-audit.md): roles, permissions and where a person works.
