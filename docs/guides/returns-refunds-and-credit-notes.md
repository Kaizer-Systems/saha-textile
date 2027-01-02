---
title: Returns, refunds and credit notes
description: Take goods back on a delivered order, issue the credit note, give the money back the way it was paid, lower a price after the sale, and cancel an order with its refund.
status: implemented
audience: [beginner, operator]
last_verified: '2027-01-02'
search_keywords: return goods back start a return return window check each piece back to stock damaged write off credit note issue refund now refund voucher price adjustment cancel order cancel and refund money held give back debit note reverse refund wallet bank transfer parcel came back commercial credit note late after deadline
source_of_truth:
    - apps/admin/src/app/features/order/details/order-returns.html
    - apps/admin/src/app/features/order/details/order-returns.ts
    - apps/admin/src/app/features/order/details/order-status-popup.html
    - apps/admin/src/app/features/order/details/order-money-held.html
    - apps/admin/src/app/features/order/details/order-give-back.html
    - apps/admin/src/app/features/accounts/return-page.html
    - apps/admin/src/app/features/accounts/credit-note-page.html
    - apps/admin/src/app/features/accounts/credit-note-page.ts
    - apps/admin/src/app/features/accounts/refund-ways-table.html
    - apps/admin/src/app/features/accounts/refund-voucher-page.html
    - apps/admin/src/app/features/accounts/edocs.routes.ts
    - apps/api/src/returns/returns.controller.ts
    - apps/api/src/returns/refund-vouchers.controller.ts
    - packages/adapters-db-mongo/src/seed/starting-roles.ts
---

# Returns, refunds and credit notes

Money goes back to a buyer in one of four ways, depending on how far the order has travelled:

| The situation                                                     | What you use                       | The document it makes |
| ----------------------------------------------------------------- | ---------------------------------- | --------------------- |
| A delivered order, and the buyer sends pieces back                | A **return**, then its credit note | Credit note           |
| A delivered order, and the buyer keeps the goods at a lower price | A **price adjustment**             | Credit note           |
| An order that has not shipped, with no tax invoice                | **Cancel and refund**              | Refund voucher        |
| An order that has not shipped, with its tax invoice made          | **Cancel with a credit note**      | Credit note           |

A return at the shop counter, for a counter bill, is made in one step on its own screen: see [Sell at the counter](./sell-at-the-counter.md#exchange-or-return-at-the-counter).

## Who does this and what they need

A return passes through three hands under the starting roles. The Administrator can do every step.

| Step                                                                           | Permission on the Roles screen                   | Code                            | Held by                                        |
| ------------------------------------------------------------------------------ | ------------------------------------------------ | ------------------------------- | ---------------------------------------------- |
| Start a return, mark it received, check the pieces, make the draft credit note | Orders › Returns and exchanges                   | `order.return`                  | Store manager, Counter staff, Customer support |
| Start a price adjustment                                                       | Orders › Price adjustment after the sale         | `order.adjust`                  | Store manager                                  |
| Edit and issue a credit note; undo one with a debit note                       | Accounts › Post vouchers                         | `accounts.post`                 | Accountant                                     |
| Give the money back, and reverse a refund                                      | Orders › Give money back                         | `refund.action`                 | Store manager                                  |
| Cancel an order                                                                | Orders › Cancel orders                           | `order.cancel`                  | Store manager                                  |
| Cancel an order that money was received for                                    | Orders › Cancel orders and Give money back       | `order.cancel`, `refund.action` | Store manager                                  |
| Make the credit note for a parcel the courier brought back                     | Orders › Parcels                                 | `order.ship`                    | Store manager, Godown and packing              |
| Open a return, a credit note or a refund voucher to read it                    | Orders › See orders, or Accounts › See the books | `order.index`, `accounts.index` | Every role that sees orders or the books       |

Each step also needs you to work at the order's location.

## Take goods back on a delivered order

### Step 1: Start the return

1. Open the order from **Orders › All Orders** and find the **Returns and credit notes** card.
2. Read the line under the title. It says whether the return window is open ("Return window open until …") and until when a credit note can lower GST on the invoice. On an order sent in several parcels, each parcel counts from its own delivery day.
3. Press **Start a return**.
4. Under **Return now**, type how many of each piece come back. The table shows what was bought and what was **Returned before**. Fabric is typed in metres, in steps of 0.1.
5. Choose **Why**: **Damaged on arrival**, **Wrong item sent**, **Not as described**, **Size or fit**, **Changed their mind** or **Something else**. A piece marked **can't be returned; taken back only if it came damaged, is the wrong item or isn't as described** was sold as not returnable. Its box is open for the first three reasons only; choosing another reason clears it.
6. Choose **How it comes back**: the shop books a pickup, or **The customer sends it**.
7. Under **Refund to**, check how each payment will go back. Each payment goes back its own way by default. **Change** offers a bank transfer, cash, or the buyer's shop wallet when the buyer asked for it; for the wallet, choose **How the buyer asked** and type **Their words**.
8. Add a **Note for the team** if it helps, and press **Start the return**.

The return gets the order's number with a suffix, for example `ST-2611-482190/R1`, and the status **Asked**. Nothing changes in stock or in the books at this point.

### Step 2: Receive and check the pieces

1. On the order's **Returns and credit notes** card, open the return.
2. Under **Where it is**, press **Pickup booked** when a pickup is arranged, then **Received** when the parcel arrives. A parcel the customer sends goes straight to **Received**.
3. Under **Check each piece**, choose **What happens to it** for every piece:

    | Choice                       | What it does when the credit note is issued                                                   |
    | ---------------------------- | --------------------------------------------------------------------------------------------- |
    | **Back to stock (for sale)** | The piece is on hand again at its original cost, and for sale.                                |
    | **Damaged, keep it**         | The piece is on hand and held as damaged: not for sale, and listed in **Stock › Held stock**. |
    | **Write off**                | The piece is not added back, and its input tax credit is reversed by a journal voucher.       |

4. Press **Save the check**.
5. Press **Make the credit note**. A draft credit note opens, with the checked pieces' share of their invoice lines.

**Print return note** prints what came back, in what condition, why, and where the refund goes.

### Step 3: Issue the credit note

A person who may post vouchers finishes the draft.

1. Open the credit note: from the return (**Open its credit note**) or from the order's **Documents** card.
2. Check **Details** and **Lines**. The quantity of a goods line can be lowered; the taxable value and the tax come from the invoice line, never from today's product. The delivery charge is not given back on a return.
3. Press **Save draft** to keep changes, or **Delete draft** to drop the note.
4. Read **When you press Issue**, which says what issuing does to the number, the stock, the output tax, the order and the customer account.
5. Press **Issue credit note**.

When the last day to lower GST on the invoice has passed, a banner on the draft says so and the button reads **Issue commercial credit note**. The buyer gets the same money back and the pieces come back the same way, but GST is not reduced: it stays paid and is the shop's cost. The note has its own number (`CC/…`) and says so on the paper.

In one step the software gives the note its number, puts the pieces back into stock at the invoice's location, posts the entry in the books, and moves the return to **Credit note**. The issued note can be printed with **Print**.

Only one person edits a draft at a time. Anyone else sees a banner naming who holds it, with **Save draft** and **Issue credit note** switched off, and can ask that person to release it.

### Step 4: Give the money back

A person who may give money back finishes the return.

1. On the issued credit note, press **Refund ₹… now**. The button shows only while something can go back: a credit note first lowers what the buyer still owes on the order, and only money received above that is given back.
2. The pop-up lists every payment of the order with what it **Paid** and what goes **Back**. Each goes back its own way: a gateway payment through the gateway, a card payment to the card machine, UPI from a bank account, cash from a cash ledger. Press **Change** on a row to send it by bank transfer, in cash, or to the buyer's shop wallet at the buyer's request. For a payment by hand, choose the ledger it is **Paid from** and type the reference. Cash leaves only a cash box at a location you work at.
3. Read **What this changes** and confirm.

The return moves to **Refunded**. A payment made by PayPal, or from the wallet, always goes back to the buyer's shop wallet.

## Lower a price after the sale

A price adjustment gives back part of the price while the buyer keeps the goods.

1. On the order's **Returns and credit notes** card, press **Price adjustment**.
2. Under **Lower by**, type the amount to take off each item. **New price** shows the result.
3. Choose **Why** and how to **Give it back**.
4. Press **Save draft**.

A draft credit note opens. It is issued and refunded exactly as a return's credit note. No goods come back, so stock does not change; the output tax falls by the tax inside the amount.

## A fault on an order delivered abroad

Pieces delivered outside the company's own country are not taken back, so **Start a return** is off on such an order. The buyer keeps the piece and gets the money.

| What happened                                                                                                                   | What to do                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| The piece has a defect or is the wrong one, and the buyer told the shop in time with the unboxing video (Refund & Returns page) | Press **Price adjustment** and lower the piece by its full price. Issue the credit note, then refund it.            |
| The courier lost or damaged the parcel                                                                                          | Press **Update status** and choose **Lost or damaged by the courier**. The credit note gives back the whole parcel. |
| The buyer doesn't like the piece, or the size is wrong                                                                          | Nothing is refunded.                                                                                                |

## Cancel an order before it ships

1. Open the order and press **Update status**.
2. Under **New status**, choose **Cancelled**.
3. Choose the **Reason**: **The customer asked**, **Out of stock**, **Payment not received**, **Fraud suspected** or **Something else**. Add a **Note** if it helps.
4. When money was received, the **Refunds** table lists each payment and how it goes back. Change a row as in a credit note's refund.
5. Read **What this changes**: the order, the refund voucher or the credit note, the stock and what the customer is told.
6. Press the button. It reads **Cancel the order** when no money was received, **Cancel and refund ₹…** when money goes back, and **Cancel with a credit note** when the tax invoice is made.

The held pieces go back on sale, and the buyer gets the cancellation message. Money received before any tax invoice goes back on a **refund voucher**, numbered against the receipt it returns. Once a tax invoice is made, the cancel makes a credit note for it and the money goes back from the credit note.

Until when an order can be cancelled:

| The order holds                     | Can be cancelled                                                                       |
| ----------------------------------- | -------------------------------------------------------------------------------------- |
| Ready-made pieces, no tax invoice   | While it is Open, Awaiting payment, Placed or Processing.                              |
| Ready-made pieces, tax invoice made | Until its first parcel leaves, together with the credit note.                          |
| A made-to-order piece               | While it is Open, Awaiting payment or Placed. From Processing the piece is being made. |
| Anything, after a parcel has left   | Never. Use a return.                                                                   |

### Cancel pieces still at the shop

On an order sent in parts, the **Returns and credit notes** card shows **Still at the shop** with the pieces that are in no parcel. Press **Cancel these pieces**, choose the pieces, and confirm. They go back on sale, and their money comes back on a refund voucher, or on a credit note for pieces already on a tax invoice.

## Give back money held on an order

When a piece was left out at packing and its money was held, the order shows a **Held: ₹…** card. Choose one:

- **Refund the way they paid**
- **Add to their wallet**
- **Bank transfer**
- **Use it for another item**, which opens Create order for the same buyer with the amount already paid.

The first three open **Give back ₹…**. Each payment gets back its share of the held money; choose how each goes back and confirm. One refund voucher is made for each payment that gets money back. A buyer without an account can be refunded only the way they paid or by bank transfer.

## A parcel that comes back undelivered

On the order's **Returns and credit notes** card, press **Returned to us: make the credit note** beside the parcel. A draft credit note is made for every piece on that parcel's invoice, back to stock, and the parcel reads **Came back to us**. When no parcel of the order reached the buyer, the order reads **Not delivered**. The note is issued and refunded as any other credit note.

If the parcel was marked by mistake, [undo the credit note](#undo-a-credit-note-or-a-refund), then press **Set back to Shipped** beside the parcel on the **Shipments** card and type why.

## When a refund does not go through

Open the refund voucher from the order's **Documents** card. Its **Details** show **How** the money went and the **Gateway's answer**.

- A refund the gateway refused shows "Refused" with the gateway's reason. Press **Try again** to send it to the gateway once more. To pay it by hand instead, press **Pay by bank transfer**, choose the bank it is **Paid from**, type the **Reference (UTR)** and press **Refund**.
- A refund the gateway has not answered must not be paid again by hand. Press **Ask the gateway again** first: a bank transfer at that moment could pay the buyer twice.

## Undo a credit note or a refund

| What went wrong                                                               | What to do                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Who                      |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| A credit note was issued by mistake, in a month still open                    | **Cancel** on the credit note, with the reason. Everything it did is reversed. The number stays in its series, marked cancelled.                                                                                                                                                                                                                                                                                                                                             | The Administrator role   |
| The note's month is filed for GST, or its books are closed                    | **Undo with a debit note**. The debit note puts back the sale and its tax in the month it is made, and takes the returned pieces out of stock again.                                                                                                                                                                                                                                                                                                                         | Accounts › Post vouchers |
| A refund was recorded and the money never went out, or the buyer sent it back | **Reverse this refund** on the credit note. Under **What happened?** choose **It never went out** or **The buyer returned the money**; for money that came back, pick the date (from the day the refund was paid to today), the ledger it came **Into** and the **Reference (UTR)**. Money that went back into a cash box where you don't work is recorded by somebody who works there. Type the reason. The refund is due again, and **Refund ₹… now** returns to the page. | Orders › Give money back |

A credit note whose refund is paid cannot be cancelled. Reverse the refund first, or undo the note with a debit note. A note of which only a part has gone back is undone with a debit note alone.

When a debit note undoes a credit note whose money was given back, the buyer owes that money again, and the order shows it as due. If the buyer has already returned it, use **Reverse this refund** instead.

Both ways of undoing take the pieces out of the place the note put them back at. They must still be free there.

## When something is refused

| The screen says                                                                                                           | What it means                                                                                                                     | What to do                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| "Returns open once the order is delivered."                                                                               | The order is on its way.                                                                                                          | Mark it delivered first, or cancel it if it has not shipped.                                               |
| "The return window has closed."                                                                                           | The days allowed for a return have passed.                                                                                        | A price adjustment can still be made.                                                                      |
| "This order goes to …, and nothing delivered outside … is taken back."                                                    | The parcel was delivered abroad. The Refund & Returns page tells buyers the same.                                                 | See [A fault on an order delivered abroad](#a-fault-on-an-order-delivered-abroad).                         |
| "… was sold as not returnable. It's taken back only if it came damaged, is the wrong item or isn't as described."         | The product, or its main category, was marked as not returnable on the day it was sold, and the reason is the buyer's own choice. | Leave it out of the return. If the piece has a fault, choose the reason that says so.                      |
| "More pieces of … than are left to return."                                                                               | The quantity is above what was bought less what came back before.                                                                 | Lower the quantity.                                                                                        |
| "The pieces haven't been received yet."                                                                                   | The check is made only after **Received**.                                                                                        | Press **Received** when the parcel arrives.                                                                |
| "Say what happens to every piece."                                                                                        | A piece has no choice under **What happens to it**.                                                                               | Choose one for each piece.                                                                                 |
| "Someone else changed this return first." / "Someone else changed this credit note first."                                | Two people worked on it at once.                                                                                                  | Open it again and repeat your step.                                                                        |
| "This would give back more than the invoice."                                                                             | The notes against the invoice would exceed it.                                                                                    | Lower the quantity or the amount.                                                                          |
| "What this credit note does to GST changed while the page was open. Read the page again, then issue it."                  | The last day to lower GST on that invoice passed while the page stood open.                                                       | Read the banner on the page, then issue the commercial credit note.                                        |
| "It can't be cancelled now; undo it with a debit note."                                                                   | The month is filed or closed, or the refund is paid.                                                                              | Use **Undo with a debit note**.                                                                            |
| "A refund of this credit note was started and hasn’t finished. Press Refund now again, the same way, to finish it first." | A refund over two payments stopped halfway, so part of it may already have reached the buyer.                                     | Press **Refund ₹… now** again. The pop-up opens with the ways it was asked for, and nothing is paid twice. |
| "…: the pieces this credit note put back …"                                                                               | The pieces were sold, kept for an order, moved or set aside.                                                                      | Bring as many back into stock at that location, then try again.                                            |
| "The order’s money changed while this refund was open, so less can go back now."                                          | Another refund or a payment changed what the order holds.                                                                         | Open the credit note again and check the amount.                                                           |
| "Only a super admin can cancel it."                                                                                       | Cancelling an issued document is kept for the Administrator role.                                                                 | Ask the Administrator.                                                                                     |
| "This order was paid by PayPal or from the wallet, so its refund goes to the customer's wallet."                          | PayPal and wallet money returns to the wallet.                                                                                    | Refund to the wallet.                                                                                      |
| "Rupee money goes to the wallet only when the buyer asked: choose how they asked and type their words."                   | A rupee payment goes to the wallet only at the buyer's request.                                                                   | Fill in **How the buyer asked** and **Their words**, or choose another way.                                |
| "Only a business buyer has an account to keep this on; give it back the way it was paid."                                 | "Kept on the customer account" is for a business.                                                                                 | Choose another way.                                                                                        |
| "There is no cash box at your location yet. …"                                                                            | Cash is given back only from a cash box where you work.                                                                           | Choose another way, or ask a person who works at the box's location.                                       |
| "Choose a cash or bank ledger to pay from."                                                                               | A refund by hand names where the money leaves from.                                                                               | Choose the ledger under **Paid from**.                                                                     |
| "The gateway isn't answering; try again, it can't refund twice."                                                          | The gateway did not respond.                                                                                                      | Try again later.                                                                                           |
| "The gateway refused the refund (…)."                                                                                     | The gateway turned the refund down.                                                                                               | Pay it by bank transfer.                                                                                   |
| "That is more than is left on the payment it would go back to; pay the rest by hand."                                     | Earlier refunds already used part of that payment.                                                                                | Send the rest by bank transfer.                                                                            |
| "Money was received for this order, so cancel it with Cancel and refund: that gives the money back too."                  | A plain cancel would leave the money with the shop.                                                                               | Ask a person who may give money back to cancel the order.                                                  |
| "The tax invoice is made: cancel with Cancel and refund, which makes its credit note"                                     | An invoiced order is cancelled together with its credit note.                                                                     | Ask a person who may give money back to cancel the order.                                                  |
| "Already shipped"                                                                                                         | A shipped order cannot be cancelled.                                                                                              | Start a return after delivery.                                                                             |
| "Made-to-order pieces can't be cancelled after Processing"                                                                | The piece is being made.                                                                                                          | The order goes ahead.                                                                                      |
| "Packed: the return policy applies instead"                                                                               | A packed order without a tax invoice is past cancelling.                                                                          | Ship it; the buyer may return it.                                                                          |
| "Someone has added or spent this gift card, so it stays with its holder and is not refunded."                             | A gift card bought on the order is already in use.                                                                                | The rest of the order is refunded.                                                                         |

## Behind this guide

- [Returns and credit notes](../accounts/returns-and-credit-notes.md): the rules, the posting, the edit log and the routes.
- [Refund vouchers](../accounts/refund-vouchers.md): refunds before an invoice, the refund table and set-offs.
- [Tax invoices](../accounts/tax-invoices.md): the invoice a credit note quotes.
- [Orders list and order page](../admin/orders-list-and-order-page.md): the order page's Returns and credit notes, Documents and Held cards.
- [Returns, refunds and notifications](../business-flows/returns-refunds-and-notifications.md): what the buyer is told at each step.
- [Wallet and disputes](../business-flows/wallet-and-disputes.md): the customer wallet and PayPal disputes.
- [Gift cards](../business-flows/gift-cards.md): how gift card money goes back.
- [Pack, invoice and ship an order](./pack-invoice-and-ship-an-order.md): where money left on an order comes from.
