---
title: Sell at the counter
description: Bill a customer who is standing in the shop, take cash, UPI or card, print the tax invoice, and handle an exchange or a return at the same counter.
status: implemented
audience: [beginner, operator]
last_verified: '2027-01-02'
search_keywords: counter sale shop bill walk-in customer scan sku barcode take payment cash upi card change tax invoice 80 mm roll a4 sold by salesman exchange return refund counter summary cash sheet till paper book leaf handwritten bill system down
source_of_truth:
    - apps/admin/src/app/features/order/create-order
    - apps/admin/src/app/features/cash/counter-exchange.html
    - apps/admin/src/app/features/cash/counter-exchange.ts
    - apps/admin/src/app/features/cash/counter-summary.html
    - apps/admin/src/app/features/cash/today-sheet.html
    - apps/admin/src/app/features/cash/cash.routes.ts
    - apps/admin/src/app/features/order/order.routes.ts
    - apps/admin/src/app/shared/data/menu.ts
    - apps/api/src/counter
    - packages/adapters-db-mongo/src/seed/starting-roles.ts
---

# Sell at the counter

A counter sale is a bill for a customer who is standing in the shop. You add the items, take the payment and print the tax invoice in one go. The items leave the shop's stock at that moment and nothing is sent by courier.

This guide is for the person at the till. It covers a sale, an exchange or return at the counter, and the day's counter summary.

## Who does this and what they need

The **Counter staff** role holds what a sale and an exchange need, with the two exceptions named under the table. A person with another role needs these permissions, shown here as the Roles screen names them:

| To do this                                                                           | Permission on the Roles screen                              | Code                         |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------- | ---------------------------- |
| Open **Orders › Create Order** and sell                                              | Orders › Create order                                       | `order.create`               |
| See the **Sold at the counter** switch and bill, and open and close the till's sheet | Cash › Count and run their own cash sheet                   | `cash.count`                 |
| Open **Cash › Today's sheet**                                                        | Cash › See cash pages                                       | `cash.index`                 |
| Make an exchange or take a return at the counter                                     | Orders › Returns and exchanges, with the cash sheet as well | `order.return`, `cash.count` |
| Hand money back to the buyer in an exchange                                          | Orders › Give money back                                    | `refund.action`              |
| Add a business that is not on file                                                   | Customers › Add businesses                                  | `business.create`            |

Three more things must be true:

- You **work at** the shop. Your location is set on your page in **Users**. A shop you can only look at does not offer the counter.
- The shop has a cash box of the kind **Day sheet** (set in **Settings › Cash boxes**). A shop without one never shows the counter switch.
- You are on the shop's payroll, or a colleague who is can be named as the salesman. Every counter bill names one.

The Counter staff role holds neither **Give money back** nor **Add businesses**. A person with that role can make an exchange where the buyer pays the difference or the values are equal; an exchange that hands cash back needs someone who holds the permission. A business that is not on file is added by someone who may add businesses, such as a Store manager.

## Before the first sale of the day: open the cash sheet

Cash can be taken only while the till's sheet for the day is open. UPI and card work without it.

1. Open **Cash › Today's sheet**.
2. Press **Open the sheet**.
3. Count the float: type how many of each note and coin are in the till, then press **Open the sheet** in the pop-up.

The software compares your count with what the books expect, without showing you the expected figure. If the two differ, the difference goes to a manager.

Two things can stop the sheet from opening:

| The screen says                        | What it means                                               | What to do                                                                                                                                                      |
| -------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Today's sheet can't open yet**       | An earlier day's sheet was never closed.                    | Press the button that closes that day's sheet and count the till as it is. That count is marked "closed late" and a manager checks it. Then open today's sheet. |
| **Yesterday closed with a difference** | The last sheet closed with a difference nobody has settled. | **Wait for the manager**, or **Open anyway**: the difference is then carried on today's sheet, and on every sheet after it, until a manager settles it.         |

## Make a sale

1. Open **Orders › Create Order**.
2. Switch on **Sold at the counter**. The card names your shop and says whether its cash sheet is open, for example "Hindustan Park shop · cash sheet open". If it says "cash sheet not open: UPI and card only", open the sheet first when the buyer wants to pay in cash. If you work at several shops and the header is on **All locations**, choose the shop under **Pick the store**.
3. Under **Sold by**, choose the salesman by name or employee code. Only this shop's own staff are listed. The choice is for this bill only; the next bill asks again.
4. Under **Order for**, leave **Shop customer** for an ordinary buyer. Choose **Business** for a buyer who wants a GST invoice in a business's name.
5. Say who the buyer is:
    - A buyer who gives no details stays as **Walk-in customer**. No account is needed.
    - To find a past buyer, type their phone number or name in the **Customer** box and pick them.
    - For a buyer who is not on file, press **Add customer**, type the name and phone, and press **Submit**. The name and phone go on this bill. No account is made.
    - For a business, type its GSTIN, name or phone and pick it. Its legal name, GSTIN and saved address are filled in. A business not on file is added with **Add business**, which opens the business form on the same screen and keeps your cart.
6. Add the items. Scan each barcode into **Scan or search an item**, or type the SKU, and press Enter. The item joins the cart marked "scanned". Scanning the same item again adds one more piece. Fabric goes up a metre at a time. Anything that is not a SKU is treated as a search, and the cards below show what matches: press **Add** on a card, **Configure** on a set, or pick the colour or design when the item has several.
7. Check the cart. Use the plus and minus buttons to change a quantity; minus down to nothing removes the line. Below the cart are **Taxable**, **CGST + SGST**, **Round off** when the bill has paise to round, and **Total**. The first two are dashes while an item has no HSN code or no GST rate; the line above them names the item.
8. Press **Take payment · ₹…**. The button stays off until the bill has a salesman, at least one item, no line with a problem and, when the bill needs them, the buyer's name and address.
9. In the pop-up, type the amount against each way of paying (**How**). The amounts must add up to the total. For UPI and card, choose the machine or QR code under **Which** when the shop has more than one, and type the **Reference** from the slip or the buyer's phone.
10. When part of the bill is cash, type what the buyer hands you under **Cash handed over**. **Change to give** is worked out for you.
11. Under **Print**, choose **A4 tax invoice** or **80 mm roll**.
12. Read **What this changes**: the tax invoice, the pieces leaving the shop, the line on the cash sheet and the entry in the books. Then press **Take ₹… and print**.

The software then does all of this together, or none of it:

- prices the items once more, and stops if a price changed while you were billing;
- makes the order, already marked delivered;
- takes the pieces out of this shop's stock;
- issues the tax invoice with its number;
- records each payment: cash goes on the till's sheet for today, a UPI or card payment goes to the bank account of its machine or QR code.

The screen shows "Sold: tax invoice … issued." and the invoice opens to print. Only the net cash is a line on the cash sheet; the change you gave is not a separate line.

### What a counter can sell

A counter sells only what its own shop holds. Each card shows the shop's stock first, then the rest:

| On the card                                   | Meaning                                                                                                     |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| "4 here · 36 elsewhere · 2 on the way"        | Four free pieces in this shop, 36 at other locations, and two already asked for or travelling to this shop. |
| **Not here**                                  | None in this shop, some at another location. The item cannot be added.                                      |
| **Out Of Stock**                              | None at any location.                                                                                       |
| A panel that opens when you point at the card | The other locations that hold the item, each with its free pieces and **Request**.                          |
| Right-click or long press                     | **Stock in every location…**, **Request stock for** your shop, and **Open the item**.                       |

**Request** asks the other location to send the piece, exactly as **Stock › Transfers › Request stock** does. It needs the permission Stock › Ask for stock from another location (`transfer.create`). The buyer cannot take the piece today; the request shows on the card as "on the way" once it is made.

### When the bill needs a name and an address

A small bill to a walk-in customer needs neither. The **Billing address** box appears, and **Take payment** waits for it, in two cases:

- the buyer is a business with a GSTIN;
- the bill is at or above the limit the GST rules set for a buyer without a GSTIN. The line under the box states the limit in force.

A walk-in customer is then not enough. The screen says "This bill needs the buyer's name: find them by phone, or + Add customer." A buyer found on file has their saved address filled in.

### Enter a sale from the paper book

When the system is down, the shop writes its bills by hand in its printed paper book. Enter each leaf once the system is back.

1. Open **Orders › Create Order**, switch on **Sold at the counter**, then **From a paper book**. The second switch shows only at a shop that has a book. From the book's own page, **Enter this leaf** beside a missing leaf opens the same screen with the number filled in.
2. In **The paper invoice**, choose the book when the shop has several, type the **Leaf number**, and pick the **Day on the leaf** from the calendar.
3. Read what the card says. **Where this leaf goes** appears when the month of the sale is shut, with the day the books take it and the GST return it goes into. **Is this sale already entered?** names another bill of the same shop, day and amount: look at that bill before you go on.
4. Choose who sold it under **Sold by**, and the buyer if the leaf names one.
5. Add the items as for any sale. An item can be added even when the shop's stock says none is left.
6. Type each price as it is written on the leaf, for the whole line, tax included.
7. Press **Enter how it was paid**, type the amounts under each way of paying, read **What this changes**, and press **Enter leaf …**.

The invoice keeps the number and the day on the paper. Nothing is printed, because the customer has the paper. A leaf that was spoilt is not entered: mark it cancelled on the book's page.

### If the invoice does not print

The sale is complete even when the printer fails. The screen says "Sold, but the invoice didn't print. Print it from the order's documents." Open the order from **Orders › All Orders** and print the tax invoice from its **Documents** card.

## Exchange or return at the counter

An exchange takes pieces back and gives other pieces in their place. Left with nothing going out, it is a plain return.

1. Open **Cash › Exchange at the counter**.
2. Type the **Bill number**: the order number or the tax invoice number printed on the bill. Press **Find the bill**.
3. Under **Coming back**, type the quantity of each piece the buyer returns; cloth is typed in metres, such as 2.3. Under **Goes**, choose **Back to stock (for sale)** or **Damaged, keep it**.
4. Choose **Why it came back**. A piece that was sold as not returnable says so under its name, and its box opens only for **Damaged on arrival**, **Wrong item sent** or **Not as described**.
5. Under **Going out instead**, scan the SKU of each piece the buyer takes. Leave it empty for a plain return.
6. Check **Sold by**. It starts with the old bill's salesman; choose another when someone else serves the buyer.
7. Read **What it makes**: the credit note, the new tax invoice and the two lines on the cash sheet.
8. When the buyer owes a difference, choose how they pay it (**Cash**, **UPI** or **Card**) and type the reference for UPI or card.
9. Press the button. It reads **Take ₹… and exchange** when the buyer pays, **Refund ₹… in cash** when the shop pays, and **Exchange** when the values are equal.

The software records the return, makes and issues a credit note against the old bill, pays the credit note back in cash from the till, and bills the new pieces as a new counter sale paid first with that cash. The till's sheet shows two lines, money out and money in, that net to the difference. The screen confirms with the credit note number and the new tax invoice number.

Money handed back at the counter is always cash from the till. A difference the buyer pays may be cash, UPI or card.

## Close the till at the end of the day

1. Open **Cash › Today's sheet** and press **Close the day**.
2. Count every note and coin in the till, type how many of each, and press **Check my count**. The expected figure is never shown to the cashier.
3. A count that matches the books closes the sheet.
4. A count that does not match asks you to count again, without saying by how much or in which direction. Count once more.
5. If the second count does not match either, choose **Count again**, or tick "I counted the till twice and submit it with a difference." and press **Submit with a difference and close**. A manager settles the difference; until then it is carried on every new sheet.

You close only a sheet you opened. A manager may close anyone's.

## See the day's counter summary

Open **Cash › Counter summary**, pick the **Day** from the calendar and, when you work at several shops, the **Store**. It lists the day's bills and amounts by cash, UPI and card, returns and exchanges, net sales, the first and last bill, discounts given and the day's cash sheet. **Print** prints it.

A cashier sees the cashier's copy, which leaves out the cash amount and the net. A person who holds Cash › Everyone's sheets, differences and claims (`cash.manage`) sees the manager's copy with every figure.

## When something is refused

| The screen says                                                                                                                                                         | What it means                                                                                                       | What to do                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| The **Sold at the counter** switch is missing                                                                                                                           | You hold no cash sheet permission, you do not work at a shop, or the shop has no day-sheet cash box.                | Ask the Administrator to check your role, your locations and **Settings › Cash boxes**.         |
| "Choose the salesman: every counter bill names who sold it."                                                                                                            | **Sold by** is empty.                                                                                               | Choose the salesman.                                                                            |
| "That person isn't on this shop's staff today. Choose one of this shop's own staff."                                                                                    | The salesman chosen is not on this shop's payroll on the bill's day.                                                | Choose a person from the list.                                                                  |
| "A price changed while you were billing. Check the items and take payment again."                                                                                       | A price or the stock changed between the cart and the payment.                                                      | Close the pop-up, check the cart and press **Take payment** again.                              |
| An error after **Take ₹… and print** when the line is slow                                                                                                              | The answer did not come back. The bill may have been made.                                                          | Press **Take ₹… and print** again: a bill already made comes back as it is, never a second one. |
| "This bill is already made: … tax invoice …."                                                                                                                           | An earlier press made this bill, with other items, payments or buyer than the screen shows.                         | Look at that bill in **Orders** before you take payment again.                                  |
| "This exchange is already made: credit note …."                                                                                                                         | An earlier press made the exchange, with other pieces than the screen shows.                                        | Check what is left on the bill, then exchange the rest if there is more.                        |
| "The payments come to ₹…; the bill is ₹…."                                                                                                                              | The amounts typed do not add up to the total.                                                                       | Correct the amounts.                                                                            |
| "The till's sheet isn't open, so cash can't be taken"                                                                                                                   | Today's cash sheet is not open.                                                                                     | Open it in **Cash › Today's sheet**, or take UPI or card.                                       |
| "The cash handed over is less than the cash part of the bill."                                                                                                          | **Cash handed over** is smaller than the cash amount.                                                               | Type what the buyer gave.                                                                       |
| "Cash from one person must stay under ₹…, the income-tax limit on cash received. Take the rest by UPI, card or bank." / "This buyer has already paid ₹… in cash today…" | The law limits cash from one person. The software counts all the cash the same buyer paid that day, at every store. | Take the rest another way.                                                                      |
| "The buyer's address is needed…"                                                                                                                                        | The bill has a GSTIN or reaches the address limit.                                                                  | Find or add the buyer and fill in **Billing address**.                                          |
| "… is out of stock here." / "… isn't for sale." / "… has no price set."                                                                                                 | A line cannot be sold at this shop.                                                                                 | Remove the line. Ask for stock from another location if the buyer can wait.                     |
| "… has no HSN code, so the invoice can't take it. Add it on the product."                                                                                               | The product has no HSN code, or its HSN code has no GST rate.                                                       | Ask the person who looks after products to add it, then bill again.                             |
| "The store has no GST registration. Set it in Settings › Locations."                                                                                                    | The shop's location is not linked to a GST registration, or has no address.                                         | Ask the Administrator to complete the location.                                                 |
| "Tax invoices are switched off in Settings, so the counter can't sell."                                                                                                 | The Tax invoices feature is off.                                                                                    | Ask the Administrator to switch it on in **Settings › Features**.                               |
| "Needs a bank in Settings › Payment methods"                                                                                                                            | A way of paying has no bank account behind it, so its row is greyed.                                                | Use another way, and ask the Administrator to link the bank.                                    |
| "No item has that SKU."                                                                                                                                                 | The code scanned is not a SKU. A set is sold from its card, never scanned.                                          | Search by name and add from the card.                                                           |
| "That counter sale wasn't found."                                                                                                                                       | No counter bill has that order or invoice number.                                                                   | Check the number on the printed bill.                                                           |
| "The return window has closed."                                                                                                                                         | The days allowed for a return have passed.                                                                          | A manager decides; the counter cannot take it back.                                             |
| "… was sold as not returnable. It's taken back only if it came damaged, is the wrong item or isn't as described."                                                       | The product was marked as not returnable on the day it was sold, and the reason is the buyer's own choice.          | Leave it out. If the piece has a fault, choose the reason that says so.                         |
| "You can find a bill and look at it here. Making an exchange needs the "Returns and exchanges" permission."                                                             | You may look, and may not exchange.                                                                                 | Ask a colleague who holds the permission.                                                       |
| "This exchange hands money back to the buyer, which needs the "Give money back" permission."                                                                            | The shop owes the buyer the difference.                                                                             | Ask a colleague who holds the permission to make the exchange.                                  |
| "… is already entered …" beside the leaf's number                                                                                                                       | The leaf has its bill.                                                                                              | Check the number on the paper. The same leaf is never entered twice.                            |
| "The books take this leaf on … now, not on the day shown before."                                                                                                       | A month was closed, or opened again, while you were typing.                                                         | Close the pop-up, read **Where this leaf goes** again, and enter the leaf.                      |
| "That location isn't one you work at."                                                                                                                                  | The shop is one you can only look at.                                                                               | Ask the Administrator to set the shop as one you work at.                                       |

## Behind this guide

- [Counter sales](../accounts/counter.md): the rules, the routes and every refusal code.
- [Cash](../accounts/cash.md): cash boxes, the day's sheet, counts and differences.
- [Document numbering](../admin/document-numbering.md#paper-invoice-books): the paper books, how one is set up, and a book's leaves.
- [Payment methods](../accounts/payment-methods.md): the ways of paying a counter offers and the bank behind each.
- [Tax invoices](../accounts/tax-invoices.md): what the invoice carries and how it is numbered.
- [Returns and credit notes](../accounts/returns-and-credit-notes.md): the credit note an exchange makes.
- [Sales commission](../accounts/sales-commission.md): what naming a salesman leads to.
- [Locations](../admin/locations.md): shops, their cash boxes, and working at a location or only looking at it.
- [Users, roles and audit](../admin/users-roles-and-audit.md): roles, permissions and the locations a person works at.
