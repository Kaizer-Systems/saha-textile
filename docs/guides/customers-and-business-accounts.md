---
title: Customers and business accounts
description: Add and look after a customer, add a business that buys on account, set its credit limit and days, put it on hold or block it, record what it pays, send its statement, and read a wallet or a gift card.
status: implemented
audience: [beginner, operator]
last_verified: '2027-01-02'
search_keywords: add customer activation link customer page addresses offers stop offers delete restore customer ledger business add business buys from us credit limit credit days standing credit on hold blocked record a receipt TDS deducted statement export set-off wallet held money owed by the customer gift cards promotional card block resend refund to buyer
source_of_truth:
    - apps/admin/src/app/features/customer
    - apps/admin/src/app/features/business
    - apps/admin/src/app/features/customer-ledger
    - apps/admin/src/app/features/gift-cards
    - apps/admin/src/app/shared/data/menu.ts
    - apps/api/src/gift-cards/gift-cards-admin.controller.ts
    - packages/core-domain/src/gift-cards/gift-card-rules.ts
    - packages/adapters-db-mongo/src/seed/starting-roles.ts
---

# Customers and business accounts

The shop sells to two kinds of buyer. A **customer** is a person with an account on the shop: they pay for each order as they place it. A **business** is a company that buys from the shop, sells to it, or both: one that buys can be given credit, so its orders go on its account and are paid later.

This guide covers the screens under **Customers**: **All Customers**, **Add Customer**, **Customer Ledger**, **Gift cards** and **Businesses**. Placing an order for either kind of buyer is in [Take an order for a customer](./take-an-order-for-a-customer.md).

## Who does this and what they need

The **Store manager** role holds everything below except deleting a customer, allowing an order over the credit limit, set-offs and promotional gift cards. **Counter staff** add and edit customers and record payments. **Customer support** reads customers and businesses and edits customers. The **Accountant** reads both, records payments and records set-offs. Permissions are shown as the Roles screen names them.

| To do this                                                                 | Permission                           | Code               |
| -------------------------------------------------------------------------- | ------------------------------------ | ------------------ |
| Open **All Customers**, **Customer Ledger** and **Gift cards**             | See customers, ledger and gift cards | `customer.index`   |
| Add a customer                                                             | Add customers                        | `customer.create`  |
| Change a customer, their addresses and offers; resend or block a gift card | Edit customers                       | `customer.update`  |
| Delete a customer                                                          | Delete customers                     | `customer.destroy` |
| See deleted customers and bring one back                                   | See deleted and restore              | `customer.restore` |
| Open **Businesses**                                                        | See businesses                       | `business.index`   |
| Add a business                                                             | Add businesses                       | `business.create`  |
| Change a business and its delivery addresses                               | Edit businesses                      | `business.edit`    |
| Set the credit limit and the credit days                                   | Set credit limit and days            | `business.credit`  |
| Put a business on hold, block it, or make it active again                  | Put on hold or block                 | `business.hold`    |
| Record what a business paid                                                | Record payment                       | `order.payment`    |
| Record a set-off between a business's two accounts                         | Set-offs between accounts            | `business.settle`  |
| Allow one order over the credit limit                                      | Allow an order over the credit limit | `business.approve` |
| Issue a promotional gift card                                              | Issue promotional gift cards         | `gift_card.promo`  |
| Give back held money, or refund a gift card to its buyer                   | Give money back                      | `refund.action`    |

## Add a customer

A customer usually makes their own account on the shop. Staff add one when a person orders by phone or at the shop and has no account.

1. Open **Customers › Add Customer**.
2. Type the **Name**, **Email** and **Phone**. All three are needed. The phone has a country code picker, set to 91.
3. Under **Activation**, switch on how the activation link is sent: email, SMS or WhatsApp. At least one must be on, and each needs the matching email or phone.
4. Add an address when you have one, with **Add address**. It is saved with the customer.
5. Save.

The customer gets no password from staff. The software sends a one-time activation link on the channels chosen; the customer opens it, accepts the terms, chooses their offers and may set a password. Until then the account is **Pending**.

Only the customer can finish this. If you pick **Active** for somebody who hasn't, a pop-up says so and offers **Send a new link**, by email or SMS. The account is then **Pending** until they open it. Setting the account to **Disabled** or **Locked** stops every link sent before.

### Look after a customer

Open **Customers › All Customers**, search by name, email or phone, and press **Edit** on the row. A saved customer's page has tabs:

| Tab                    | What you do there                                                                                               |
| ---------------------- | --------------------------------------------------------------------------------------------------------------- |
| **Details**            | Change the name, email, phone and **Status**: **Pending**, **Active**, **Disabled** or **Locked**.              |
| **Addresses**          | Add, change or delete a saved address, and choose the default delivery address.                                 |
| **Orders**             | Read the customer's orders, newest first.                                                                       |
| **Offers**             | See whether offers by email and by SMS are on, since when and how, with the full history.                       |
| **Login and security** | Send the activation link again, choosing the channels. Shown only for a customer who never finished signing up. |

Staff never switch a customer's offers on: only the customer can. When a customer asks you to stop them, open **Offers**, press **Stop at the customer's request** on the channel, tick which offers to stop, choose how they asked (**Phone call**, **Email**, **In a store** or **Letter**) and press **Stop offers**. The request is kept in the history with your name.

Under the tabs, three cards appear when they have something to show:

- **Customer wallet**: the balance, what can be spent now, and every amount that came in or went out with its order and document. It is read only. Money reaches a wallet through a refund and leaves it when the customer pays with it.
- **Held: ₹…**: money left on an order from pieces that could not go. For someone who holds See orders and Give money back, each row offers **Add to their wallet**, **Bank transfer**, **Refund the way they paid** or **Use it for another item** (which also needs Create order), the same choices as the Held card on the order's page ([Give back money held on an order](./returns-refunds-and-credit-notes.md#give-back-money-held-on-an-order)).
- **Owed by the customer**: what the customer still owes after a lost PayPal dispute, with what was paid back and what is left.

### Delete and restore

**Delete** on a customer's row moves them to **Deleted**. They are signed out everywhere, and their email and phone become free for a new account. The record itself is kept. Someone who holds **See deleted and restore** switches the list from **Live customers** to **Deleted** and presses **Restore**; this is refused while another customer uses the same email or phone.

**Delete** is refused while the customer still has money in their wallet, and while an order of theirs isn't finished or money is still to go back on one. The notice names the orders.

### The customer ledger

**Customers › Customer Ledger** lists one customer's orders with their amounts. Choose the customer in **Select Consumer**, then narrow the list by date or search.

## Add a business that buys on account

1. Open **Customers › Businesses** and press **Add business**. The same form opens from **Add business** on Create order and at the counter.
2. Type the **Legal name** as registered for GST, and the **Trade name** staff will see in lists.
3. Choose the **Type of business** and the **GST registration**: regular, composition or unregistered. A registered business needs its GSTIN. The form checks its shape, its check digit and its State code, then fills in the State and the PAN from it and locks them.
4. Fill the **Billing address** and add the **Contacts**. Mark one contact **Accounts**: that person receives payment links, statements and order messages.
5. Switch on **Buys from us**. The business then shows in Create order with its own customer account.
6. Set the **Credit limit**, the most the business may owe at once, and the **Credit days**, which set the due date of each order on account. A limit of 0 means every order is paid before it is placed. Both are read only without **Set credit limit and days**, and a business added without it starts at 0 and 0.
7. Choose the **Zone** when the business has a buyer level with its own prices.
8. Switch on **Sells to us** as well when the same company is a supplier. Its supplier account stays separate from its customer account.
9. Save.

A business must buy from the shop, sell to it, or both. A save made while someone else changed the same business is refused; reload and repeat the change. When you change the name, GSTIN, PAN, State or billing address of a business that has open orders or bills, or papers that carry the old one, a window asks **What kind of change is it?** before it saves ([When a detail changes](../admin/detail-changes.md)).

## Read a business's account

Open **Customers › Businesses**. The search box takes a name, GSTIN or phone, and the buttons on top filter to **Buy from us**, **Sell to us**, **Credit on hold** and **Blocked**. The list shows **Credit used** as "used of limit", **They owe us**, **We owe them** and **Standing**. Press a business to open its page.

| Tab             | What it shows                                                                                                                                                  |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Details**     | GSTIN, type, billing address, contacts, zone and notes.                                                                                                        |
| **As customer** | The limit and credit days, a bar of how much credit is used and how much is available, and the statement: date, document, debit, credit, balance and due date. |
| **Wallet**      | The business account's wallet for the financial year so far, read only.                                                                                        |
| **As supplier** | The supplier statement, for a business that sells to the shop.                                                                                                 |
| **Activity**    | The entries of both accounts in one list, and **Where things stand**: what the business owes the shop and what the shop owes it.                               |

### Send a statement

On the business's page, the **Customer account** card has **Export statement**. Choose **PDF**, **Excel (.xlsx)** or **CSV (.csv)**. The printer icon on a statement row prints that one document.

## Send the tax invoice of an order on credit

The tax invoice of an order on account is made unpaid. Its money is due the business's credit days after the invoice date.

1. Open the order. On the **Tax invoice** card, press **Send tax invoice**. The invoice goes as a PDF to the email of the business's accounts contact.
2. The card then reads "Sent on …" with the time and the address.
3. The **Credit** card shows the next days a reminder goes by email. Reminders go every week after you send the invoice, then 7 days and 3 days before the due day, on the due day, and every other day after it until the money comes. Each carries the invoice.

No reminder goes until the invoice is sent, so an invoice on credit that nobody has sent waits on the **Worklist**, under **Orders**. To remind the business yourself, press **Send a reminder now** on the **Credit** card. An invoice gets one message a day at most, whoever sends it.

This needs **Ask for online payment** (`order.send`).

## Record what a business paid

1. On the business's page, press **Record a receipt** on the **Customer account** card.
2. Choose the **Method**: **Bank transfer**, **UPI**, **Cheque** or **Cash**, and type the **Amount** and the reference (the UTR or the cheque number).
3. When the business deducted tax at source from what it paid, fill **Customer deducted TDS** with the amount and its **Section**. The orders are settled by the money and the TDS together.
4. Set **Received on**. It cannot be after today or before the books start.
5. Check the **Settles** table. It lists the orders on account that are waiting for money and fills them oldest first. Change **This receipt** on a row when the business paid a particular order.
6. Press **Record ₹…**. If the month of **Received on** is closed, the page says so and asks `Book it on <day>?` with the first open day. Say yes and the receipt keeps its own day; only its entry in the books is dated the day named. Say no and nothing is recorded.

The receipt gets its number when it is saved, the business's balance and credit used go down, and each order it settles shows the payment. With no order waiting, the receipt stays on the account.

### When a cheque bounces, or a receipt was entered wrongly

A receipt is never edited. On the **Customer account** table, each receipt's row has two small buttons beside its print button, for people who may record payments. Hover names them.

- **Cheque bounced**: the money came in and the bank returned it. Enter **Returned on**, the day on the bank's statement or return memo, and why. If the bank charged you and you pass the charge on, tick **Add the bank's charge, to recover it from the customer**, type the amount and choose the ledger it goes to. Press **Record the bounce**. If that month is closed, the page asks `Book it on <day>?` with the first open day.
- **Receipt entered wrongly**: the money never came, for example a wrong amount, a wrong business or the same receipt typed twice. Type why and press **Undo it**.

Either way the orders the receipt paid show as due again, and the account gets a row saying what happened. After a bounce, TDS the customer deducted still counts; after a wrong entry it is taken back with the rest. A receipt can be taken back once. If a refund was already paid from the money, the page says to deal with the refund first. A payment typed on one order has the same two buttons on that order's page; if its tax invoice was already made, the invoice is owed again and shows under **Customers** in the books.

## Put a business on hold, or block it

**Standing** decides whether a business may place new orders.

| Standing           | What it means                                                                                  |
| ------------------ | ---------------------------------------------------------------------------------------------- |
| **Active**         | Orders on account up to the credit limit.                                                      |
| **Credit on hold** | New orders only when paid by link, UPI, bank transfer or cash. Orders already placed carry on. |
| **Blocked**        | No new orders at all, paid or not. Existing orders carry on.                                   |

1. On the business's page, press **Change standing** on the **Customer account** card.
2. Choose the standing the business should have.
3. Type the **Reason**, at least three characters.
4. Press the button, which is named for the choice: **Put credit on hold**, **Block** or **Make active**.

The reason is kept with your name and the time, and is shown on the account and on Create order, so the person taking the next order sees why.

An active business whose next order would pass its limit is a different case: the order's payment card says "Over the credit limit by ₹…", and someone who holds **Allow an order over the credit limit** may allow that one order ([An order over the credit limit](./take-an-order-for-a-customer.md#an-order-over-the-credit-limit)).

## Set off what a business owes against what the shop owes it

A business that both buys and sells has two accounts, and nothing is set off between them by itself. A set-off settles one against the other as a single journal entry shown in both. No money moves.

The company's switch **Set-off with a business that also sells to us** (Settings › Features) is off until an Administrator turns it on. While it is off there is no button, and the page says to settle each side by a payment: record a receipt for what the business owes, and a payment for what the shop owes it. The steps below apply when the switch is on.

1. On the business's page, press **Record a set-off** on the **Customer account** card.
2. Pick the **Date**. The pop-up shows what they owe us (invoiced and unpaid) and what we owe them (billed and unpaid) for that day. Type the **Amount**, at most the smaller of the two.
3. Look at the two **Settles** lists. They fill the oldest bills and orders first; change an amount if both sides agreed on particular papers. Each list must add up to the amount.
4. Tick **Deduct TDS** if tax has to be deducted on the bills, and pick the **Section**. The set-off can't be recorded while the box is ticked and no section is picked.
5. Check the **Agreement**. A business whose form has **Set-off between its accounts** on **Allowed under a written agreement** shows its agreement and its last valid day. For any other business, fill **Written agreement for this entry**: this one entry needs its own signed copy and the day it was signed.
6. Add a **Note** saying what is settled against what, and press **Record set-off**. The entry gets its journal number when it is saved. The bills and orders show it among their payments.

A set-off is never edited or deleted. A mistake (a wrong amount, day, business or paper) is undone with **Reverse this set-off**, with a reason and a day: the bills and orders are unpaid again, and the right one can be recorded. A bill entered twice or for the wrong business can be cancelled only after its set-off is undone.

## Gift cards

**Customers › Gift cards** lists every card the shop sold and every promotional card. Four tiles on top show **Gift cards outstanding**, **Expiring in 30 days**, **Lapsed this year** and **Sold this month**. The filters are **All**, **Not added yet**, **Active**, **Expiring soon**, **Used up**, **Expired** and **Blocked**. A card's code is masked everywhere.

Press a card to open its page: who bought it and on which order, who holds it, its last day, its lots with **Why that date**, and its **Statement** with every voucher.

| Action               | When it is offered                                                                                                                                                                                                   | What it does                                                                                |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| **Resend to holder** | A sold card that is neither blocked nor refunded                                                                                                                                                                     | Sends the card to its holder again.                                                         |
| **Block**            | A card with money still to spend                                                                                                                                                                                     | Asks for a reason. A blocked card can't be added or used; the reason goes on its statement. |
| **Refund to buyer**  | A bought card that nobody has added: until it goes to the person it is for and for 7 days after, and for a card the buyer gives, 7 days from the day it was sent to the buyer. For someone who holds Give money back | Refunds the card's amount the way the buyer paid. The card stops working at once.           |

### Issue a promotional card

A promotional card is free: nobody paid for it. It works until its last day and gets no refund grace.

1. On **Customers › Gift cards**, press **Issue a promotional card**.
2. Type the **Amount (₹)** and the **Reason**, such as an offer or an apology for a late parcel.
3. Choose **Put it on a customer's account** and find the customer by name, email or phone, or choose **Give a code to hand out**.
4. Set the **Last day**.
5. Press **Issue a ₹… card**.
6. For a code to hand out, press **Copy the code** before closing. The whole code shows only this once.

## When something is refused

| What you see                                                                 | Why                                                                                                                                   | What to do                                                                          |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| The activation switches cannot be saved                                      | No channel is on, or the one chosen has no email or phone to go to.                                                                   | Switch on a channel the customer has an address for.                                |
| "Ananya Das hasn't finished signing up" when you pick **Active**             | The customer never opened their link and accepted the terms.                                                                          | Press **Send a new link**. The account turns active when they open it.              |
| **Restore** is refused, with the reason in the notice                        | Another customer now uses the same email or phone.                                                                                    | Change that customer's email or phone first, or leave the deleted one deleted.      |
| "A business must buy from us, sell to us, or both."                          | Both switches are off.                                                                                                                | Switch on **Buys from us** or **Sells to us**.                                      |
| The GSTIN is refused                                                         | Its shape or check digit is wrong, its first two digits are no State's code, or it is already saved for another business or supplier. | Type it again from the business's GST certificate.                                  |
| "Only staff with the credit permission can change this."                     | You do not hold **Set credit limit and days**.                                                                                        | Ask someone who does to set the limit and the days.                                 |
| A business saved from Create order cannot be chosen as the buyer             | It was saved with **Buys from us** off.                                                                                               | Edit the business and switch **Buys from us** on.                                   |
| **Record a receipt**, **Change standing** or **Record a set-off** is missing | You do not hold its permission.                                                                                                       | See the table at the top.                                                           |
| A new order for a business is refused, or only paid ways are offered         | Its standing is **Blocked** or **Credit on hold**.                                                                                    | Read the reason on the account. Change the standing only when the cause is settled. |
| "The tax invoice’s email template is not ready yet, so nothing was sent."    | Its email is disabled or has no ID in **Settings › Notification settings**.                                                           | Print or download the invoice and send it. Ask an administrator to correct the row. |
| **Send a reminder now** is greyed                                            | The invoice was never sent, or reminders are switched off.                                                                            | Press **Send tax invoice** first. An administrator switches reminders on.           |
| **Refund to buyer** is not on a gift card's page                             | It went out more than 7 days ago, someone has added it, it is blocked or already refunded, or it is promotional.                      | A card that was added stays with its holder; it cannot be refunded to the buyer.    |
| "That didn't work. Please try again."                                        | The step was not saved.                                                                                                               | Reload the page and repeat the step.                                                |

## Behind this guide

- [Customers](../admin/customers.md): the customer screens field by field, with their routes.
- [Businesses and zones](../admin/businesses-and-zones.md): the business form, the account, receipts, set-offs and how a zone prices a piece.
- [Customer wallet, refund rules and payment disputes](../business-flows/wallet-and-disputes.md): what goes into a wallet and what a lost dispute leaves owed.
- [Gift cards](../business-flows/gift-cards.md): the rules of a card, its lots, refunds and the books.
- [Marketing consent](../business-flows/marketing-consent.md): the offer switches and their history.
- [TDS](../accounts/tds.md#tds-that-customers-deduct): tax a business deducts from what it pays.
- [Take an order for a customer](./take-an-order-for-a-customer.md) and [Returns, refunds and credit notes](./returns-refunds-and-credit-notes.md).
