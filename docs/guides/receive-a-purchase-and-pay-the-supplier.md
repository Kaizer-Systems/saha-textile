---
title: Receive a purchase and pay the supplier
description: Add a supplier, order goods, enter the supplier's bill, count what arrived, post it to stock, print labels, pay the bill with TDS where it applies, and send back what was damaged or short.
status: implemented
audience: [beginner, operator]
last_verified: '2027-01-02'
search_keywords: supplier purchase order purchase entry supplier bill their bill no goods received check goods good damaged missing short supplied post to stock barcode labels record payment payment voucher tds deduct purchase return debit note settle credit note void
source_of_truth:
    - apps/admin/src/app/features/purchasing/supplier
    - apps/admin/src/app/features/purchasing/purchase-order
    - apps/admin/src/app/features/purchasing/purchase-entry
    - apps/admin/src/app/features/purchasing/purchase-return
    - apps/admin/src/app/features/purchasing/shared
    - apps/admin/src/app/features/accounts/tds-deduct.ts
    - apps/admin/src/app/shared/data/menu.ts
    - apps/api/src/purchasing/purchase-entries.controller.ts
    - packages/adapters-db-mongo/src/seed/starting-roles.ts
---

# Receive a purchase and pay the supplier

Goods bought for resale enter the shop through a **purchase entry**: the supplier's bill, typed in line by line. Posting the entry adds the pieces to stock at their cost and records what the shop owes. A **purchase order** before it is optional.

This guide follows one purchase from the supplier's record to the last payment.

## Who does this and what they need

The steps are often shared between three roles. Permissions are shown as the Roles screen names them, all under **Purchases**.

| Step                                     | Permission                                          | Code                                             | Purchases role | Godown and packing | Accountant | Store manager |
| ---------------------------------------- | --------------------------------------------------- | ------------------------------------------------ | -------------- | ------------------ | ---------- | ------------- |
| Add or edit a supplier                   | Add suppliers, Edit suppliers                       | `supplier.create`, `supplier.edit`               | Yes            | No                 | No         | Yes           |
| Make and send a purchase order           | Make and edit purchase orders, Send purchase orders | `purchase_order.create`, `purchase_order.send`   | Yes            | No                 | No         | Yes           |
| Make and edit the draft entry            | Make and edit drafts                                | `purchase.create`                                | Yes            | No                 | No         | Yes           |
| Count the goods                          | Check goods                                         | `purchase.check`                                 | No             | Yes                | No         | Yes           |
| Post the entry to stock                  | Post to stock                                       | `purchase.post`                                  | No             | No                 | Yes        | Yes           |
| Pay the bill, or reverse a payment       | Record payments                                     | `purchase.payment`                               | No             | No                 | Yes        | Yes           |
| Make and send a return to the supplier   | Make returns, Send returns                          | `purchase_return.create`, `purchase_return.send` | Yes            | No                 | No         | Yes           |
| Record how the supplier settled a return | Settle returns                                      | `purchase_return.settle`                         | No             | No                 | No         | Yes           |
| Void a posted entry                      | Void a posted entry                                 | `purchase.void`                                  | No             | No                 | No         | No            |

Voiding stays with the Administrator. When a GSTR-3B already claimed the bill's input tax, the void's confirmation names that return's month and the tax, which the next GSTR-3B gives back. The **Into stock at** and **Margin** columns of an entry are shown only to people who hold Stock › See cost and stock value (`stock.cost`).

**Settings › Purchases and stock › Purchase entry steps** can keep a step to one role, or require that a step is done by a different person from the step before it. Only the Administrator changes that. A step kept to a role is refused for everyone else except the Administrator.

Each step is done at a location you work at. An entry's goods come in at the location named in **Received at**.

## Step 1: Add the supplier

Skip this when the supplier is already on file.

1. Open **Purchases › Suppliers** and press **Add supplier**.
2. Choose whether the supplier is **In India** or **Outside India**, with the country. A country on **Settings › Countries we don't offer** is not in the list.
3. Type the **GSTIN** as printed on their bill. The software checks its format and reads the State from it, which decides the tax on their bills. A GSTIN already saved for another supplier is named with a link to open it.
4. Choose the registration type: **Regular (charges GST)**, **Composition (cannot charge GST, no input credit)** or **Unregistered (no GSTIN)**.
5. Type the legal name as printed on their bills, the name staff see in lists, the address and the contact details.
6. Set the payment terms as a number of **days after the bill date**. This sets the due date on each purchase entry.
7. Ask whether they have an **Udyam (MSME) registration**. When they do, choose **Registered** and type the number, the size and what they do from their certificate, and the days to pay if both of you signed for them. The law gives a limited time to pay a micro or small supplier, and each of their bills then shows its last day ([Paying small suppliers in time](../admin/purchases-and-stock.md#paying-small-suppliers-in-time)).
8. Save.

## Step 2: Order the goods (optional)

1. Open **Purchases › Purchase orders** and press **New purchase order**.
2. Choose the supplier, the date the goods are expected, and where they are delivered.
3. Add lines by search or scan, each with **Qty** and **Agreed price**. The form shows what the item was last bought at.
4. Press **Save draft**, or **Send to supplier**.
5. In the send pop-up choose **Email with PDF** or **Download PDF only**. An email goes from a mailbox connected in **Settings › Mailboxes**, so the supplier's reply lands in the Inbox.

A purchase order moves no stock and owes no money. Sending marks it Sent. A late order gets a red badge and a reminder.

When the goods arrive, open the order and press **Receive goods**. A purchase entry opens with the order's supplier and lines filled in.

## Step 3: Enter the supplier's bill

1. Open **Purchases › Purchase entries** and press **New purchase entry**. To start from an order, use **Receive goods** on the order instead.
2. Fill in the top of the entry:

    | Field                   | What to type                                                                                                                                                                                                                                                                                    |
    | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
    | **Purchase order**      | The order these goods came against, or **None (bought without an order)**.                                                                                                                                                                                                                      |
    | **Supplier**            | The supplier. The line under it shows their GSTIN, State and the tax their bills carry.                                                                                                                                                                                                         |
    | **Their bill no.**      | The number printed on the supplier's bill. A number already entered for this supplier, on a purchase entry, an expense bill or a petty cash bill, is named.                                                                                                                                     |
    | **Bill date**           | The date printed on the bill.                                                                                                                                                                                                                                                                   |
    | **Goods received on**   | The day the goods arrived: any day from the start of your books to today. Stock and cost start from this date, and the bill's GST is claimed from the later of it and the bill date. Two small lines under the box say the bill's day in the books and the return its GST credit is claimed in. |
    | **Received at**         | The location the goods came in at. The stock goes there.                                                                                                                                                                                                                                        |
    | **Prices on the bill**  | **Before GST (tax added below)** or **Including GST**, as the bill prints them.                                                                                                                                                                                                                 |
    | **Freight on the bill** | Any freight charged. It is shared across the lines by value and becomes part of each piece's cost.                                                                                                                                                                                              |
    | **Bill total printed**  | The total typed from the paper. It must match the lines, with a round-off of up to ₹1.                                                                                                                                                                                                          |
    | **Copy of the bill**    | A photo or PDF of the bill. It is kept in **Media**, under Documents › Purchase bills.                                                                                                                                                                                                          |

3. Add the lines. Scan a barcode, search by name, SKU or the supplier's own item code, or press **Import lines** to load them from a spreadsheet. A row whose quantity, price or GST % can't be read is named and not added; a GST % left blank comes from the item's HSN. An item with several colours or designs asks for the quantities of each.
4. On each line check **HSN and GST on bill**, **Qty** and **Unit price (bill)**. Tick **Free on this bill** for a piece the supplier sent at no charge. The line shows the **Selling price** and, for people who may see cost, **Into stock at** (the cost with its share of freight) and the **Margin**.
5. For a design that is not in the catalogue, choose **Not in the catalogue? Make a draft product** in the search list. Give the name, category, selling price and MRP, and press **Make draft and add line**. The product joins the catalogue as a draft with this stock; its photos and descriptions are added later in the product form. This needs the permissions to add products and change prices as well.
6. Press **Save draft**.

The totals at the bottom show **Lines**, **Freight**, **Taxable value**, the GST, **Round-off** and **Bill total**.

### Warnings on a line

A warning does not stop the entry. Check the bill, correct the line if it was typed wrongly, and carry on if the bill is right. Each warning accepted at posting is written into the entry's activity with the name of the person who posted.

| Warning                                                                     | What it means                                                                |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| "…% dearer than last time (₹…). Check the bill."                            | The unit price is well above the last purchase of the same item.             |
| "Margin …%: under your …% floor. Selling price ₹…."                         | At this cost the item sells below the margin floor set in Settings.          |
| "Supplier's bill says HSN …; this product uses …. Check which is right."    | The bill and the product disagree on the HSN code.                           |
| "Supplier's bill charges …% GST; this product carries …%. Give the reason." | The bill and the product disagree on the rate. The line asks for the reason. |
| "Not on the purchase order."                                                | The item was not ordered.                                                    |
| "The product is disabled: it takes stock but the shop doesn't show it."     | The stock comes in, and shoppers do not see the product.                     |
| "This supplier has another bill with the same total on the same day: …"     | The bill may have been entered twice.                                        |
| "The bill is dated in the future."                                          | The bill date is wrong. The entry is posted only once it is corrected.       |
| "Goods were received more than 30 days before the bill date."               | One of the two dates is probably wrong.                                      |

## Step 4: Count the goods

1. Open the entry and press **Check goods**.
2. For each line, set how many pieces are **Good** and how many are **Damaged**. **Scan a label** counts a piece by its barcode. Whatever is on the bill and in neither box is counted as missing, "short supplied".
3. For a damaged or wrong piece, type **What is wrong**, for example "border torn near the pallu", and add photos.
4. Read **On posting**. It says how many pieces go into stock, and that a return draft is made for the damaged pieces and a debit-note draft for the missing ones.
5. Press **Done counting**, or **Save the count** if you may also post.

The entry's status becomes **Goods checked**. Damaged, wrong and missing pieces are kept out of stock. The supplier's bill still counts in full until they send a credit note.

## Step 5: Post the entry to stock

1. Open the checked entry and press **Post to stock**. A person who counted and may post sees **Post … to stock** on the count screen itself.
2. Read the confirmation: **Stock goes up** (how many pieces, and where), **Gets the number**, **Cost added to stock**, **Payment due**, **Back to supplier**, and **Warnings you are accepting**.
3. Press **Post to stock**.

In one step the software gives the entry its number, adds the good pieces to stock at **Received at** from the **Goods received on** date, records each piece's cost with its share of freight, records the bill in the books as money owed to the supplier with its due date, and makes the return and debit-note drafts.

Goods that came longer ago than you may date an entry (**Settings › Date rules**, 7 days to start with) are not posted by you. The refusal says the first day you may use and who may post an older one. The entry stays as you saved it, on its true day, and that person posts it.

A posted entry is locked. A mistake found later is put right with a purchase return or a stock adjustment, never by editing the entry.

**When the goods were counted before the bill was entered.** A stock count posted after the goods came may have them already, as pieces found over. The confirmation then says so under **Stock count**:

- **Not again: … are in stock since the count**: the bill takes the place of the pieces the count found over. They are counted once, at the bill's cost, and the count's gain on them is turned back.
- **The count … didn't see these**: the pieces come into stock, nothing is written off, and the item goes on **Items to count again** under **Stock › Stock counts**.
- **Were these … counted?** is asked when the goods came on the day of the count itself. Press **Yes, counted** when they were on the shelf while counting, or **No, came after**.

### Print barcode labels

On the posted entry, press **Print barcode labels**. The label sheet lists every piece that came in, ready to print and stick on.

## Step 6: Pay the supplier

1. Open the posted entry and press **Record payment**. The same button is on the supplier's page, where it asks which **Bill** to pay.
2. The pop-up shows **Bill total**, **Paid so far** and **Left to pay**. For a micro or small supplier it also shows the last day the law gives to pay the bill.
3. Type the **Amount**. A part payment is fine; the entry shows Part paid until the rest is in.
4. Set **Paid on**. It cannot be after today or before the books start. A day before the goods came is fine: the books hold the money as an advance to the supplier until that day.
5. Choose **How**: **Bank transfer (NEFT / RTGS / IMPS)**, **UPI**, **Cheque** or **Cash**.
6. Choose the bank or cash ledger it is **Paid from**.
7. Type the **Reference**: the UTR, the UPI reference or the cheque number. Never a bank account number.
8. Add a screenshot or PDF as **Proof** if you have one. A cash payment that takes one person's cash of the day above the income-tax limit is saved only after you answer **What is this payment?** ([Cash paid to one person](../accounts/cash.md#cash-paid-to-one-person)).
9. When tax must be deducted at source, tick **Deduct TDS** and choose the **Section**. The software works the TDS on the bill before GST and says why it applies: the payment crosses the section's yearly or monthly limit, or the supplier has no PAN. Under the limits it says that no TDS applies to this payment. **Save payment** stays off until a section is chosen and its TDS is known, or the box is unticked.
10. Press **Save payment**. When **Paid on** lies in a month already shut in the books (locked, closed for staff, or its GST return filed), the software says why and asks **Book it on** the first open day. Yes books the payment's entry on that day; the payment keeps its own date. No leaves it unsaved, with the reason.

Each payment gets its own paper, a supplier payment numbered `SP/…`, which can be printed. A GST payment voucher (`PV/…`) is only for a payment under reverse charge. The entry's **Payments** list shows it with its voucher.

To undo a payment typed by mistake, press the **Reverse payment** icon beside it and give the reason. The payment stays in the history marked "Reversed", its `SP/…` paper reads Cancelled, and the bill shows what is left again.

The supplier's page (**Purchases › Suppliers**, then the supplier) shows **We owe them**, the oldest unpaid bill, and a statement of every bill, payment and return. It warns when a bill is near the 180-day limit after which input tax credit on an unpaid bill must be given back.

## Step 7: Send back what was damaged or short

Posting an entry with damaged or missing pieces makes drafts under **Purchases › Purchase returns**:

- a **return** for damaged or wrong pieces, which go back to the supplier with a challan;
- a **debit note** for pieces that never arrived, with no goods to send.

To return good pieces later, open the posted entry and press **Return to supplier**.

1. Open the draft, check its lines and press **Send to supplier**. The return gets its number; **Purchase return note PDF** and **Challan PDF** print its papers.
2. When the supplier answers, open the return and press **Settle**.
3. Choose **How they settled**, the **Date** and the **Amount**, attach their credit note under **Copy**, and press **Mark settled**. An amount below the open value leaves the gap open on the supplier's statement.

A sent return that is not settled can be withdrawn with **Cancel this return**. Say whether the goods never left or the supplier sent them back; their stock comes back and the return's entry in the books is reversed.

A draft made for damaged, wrong or missing pieces can't be deleted, because the bill's cost of those pieces stands in the books until it ends. If the supplier refuses them, open it and press **The supplier will not take them back**: their cost is written off, the input tax on them is taken back, and the bill stays owed in full. **Undo the write-off** puts it back.

## When something is refused

| The screen says                                                                           | What it means                                                                    | What to do                                                             |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| "Pick the supplier." / "Type their bill number." / "Type the bill date."                  | A field the entry needs is empty.                                                | Fill it in.                                                            |
| "Pick where the goods came in."                                                           | **Received at** is empty.                                                        | Choose the location.                                                   |
| "The bill total does not match the lines."                                                | **Bill total printed** differs from the lines by more than ₹1.                   | Check each line's quantity and price, the freight and the price basis. |
| "Give the reason on each line whose HSN or rate differs from our product."                | A line's HSN or GST rate differs from the product and has no reason.             | Type what the bill says and why it differs.                            |
| "Discontinued: can't take stock"                                                          | The product was discontinued.                                                    | Choose the product that replaced it, or make a draft product.          |
| "A bundle: stock goes on its contents"                                                    | A set holds no stock of its own.                                                 | Enter the pieces inside the set.                                       |
| "Regular and Composition suppliers need a GSTIN."                                         | The supplier's registration type needs a GSTIN.                                  | Type the GSTIN, or choose Unregistered.                                |
| "This GSTIN is already saved as …"                                                        | Another supplier record has the same GSTIN.                                      | Open that supplier and use it.                                         |
| "This supplier bill is already entered as …"                                              | The same bill stands as another purchase entry, expense bill or petty cash bill. | Open that document; cancel or void the wrong one first.                |
| "A purchase entry still waits on … Post it or delete it before you cancel the order."     | A draft or checked entry names the purchase order.                               | Post that entry, or delete it, then cancel or close the order.         |
| "… is not waiting for goods: it was cancelled or closed short."                           | The entry's purchase order was cancelled or closed short.                        | Edit the entry, set **Purchase order** to None, and post.              |
| "This bill comes to more than the books hold on one entry …"                              | A quantity or price is far too large.                                            | Check each line's quantity and price.                                  |
| "No mailbox you can send from. Connect one in Settings › Mailboxes, or download the PDF." | You have no mailbox to send a purchase order from.                               | Download the PDF and send it yourself.                                 |
| The **Edit** button is missing on an entry                                                | The entry is posted, and a posted entry is locked.                               | Use a purchase return or a stock adjustment.                           |
| "Only people with the role … may … (Settings › Purchases and stock)."                     | The step is kept to one role in the purchase entry steps.                        | Ask a person who holds that role.                                      |
| "You don't work at this location, so you can look here and can't change anything."        | The entry belongs to a location you can only look at.                            | Ask a colleague who works there.                                       |

## Behind this guide

- [Purchases and stock](../admin/purchases-and-stock.md): numbering, supplier bill numbers, quantities and money, settings and who sees which purchase.
- [TDS](../accounts/tds.md): the sections and limits behind **Deduct TDS**, and paying the tax deducted.
- [Expense bills](../accounts/expense-bills.md): bills for services and expenses, which are not goods for resale.
- [General ledger](../accounts/general-ledger.md): the entries a posted purchase and a payment make.
- [Banks](../accounts/banks.md): the bank ledgers a payment is made from.
- [GST returns](../accounts/gst-returns.md): input tax credit on purchases.
- [Document numbering](../admin/document-numbering.md): how entries, vouchers and returns are numbered.
- [Count and move stock](./count-and-move-stock.md): adjustments and transfers after the goods are in.
