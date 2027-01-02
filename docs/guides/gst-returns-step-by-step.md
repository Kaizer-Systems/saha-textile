---
title: GST returns step by step
description: Prepare a month's GSTR-1, check input credit against GSTR-2B, prepare GSTR-3B, post the set-off and challan, and enter the ARN that locks the month - with what differs for quarterly, composition and annual returns.
status: implemented
audience: [beginner, operator]
last_verified: '2027-01-02'
search_keywords: GST return GSTR-1 GSTR-3B GSTR-2B input credit check IMS accept pending reject prepare from the books accountant checked send for approval approve CA download JSON portal ARN mark filed lock set-off challan PMT-06 CPIN CIN QRMP IFF quarterly composition CMP-08 GSTR-4 GSTR-6 ISD GSTR-9 annual return figures changed prepare again
source_of_truth:
    - apps/admin/src/app/features/accounts/gst
    - apps/admin/src/app/features/accounts/periods.html
    - apps/admin/src/app/features/accounts/edocs.routes.ts
    - apps/admin/src/app/shared/data/menu.ts
    - apps/api/src/gst/gst-returns.controller.ts
    - apps/api/src/gst/gst-returns.service.ts
    - apps/api/src/gst/gst-set-off.controller.ts
    - apps/api/src/gst/gstr2b.controller.ts
    - apps/api/src/gst/gst-annual.controller.ts
    - apps/api/src/ledger/ledger.controller.ts
    - packages/adapters-db-mongo/src/seed/starting-roles.ts
---

# GST returns step by step

Every GST return belongs to one GSTIN and one period. The software works each return out from the books and makes the file the GST portal takes. Filing itself happens on the portal: you download the file here, upload it there, and bring the portal's acknowledgement number (the ARN) back. Entering the ARN locks the period, so the books can never drift from what was filed.

This guide is for the accountant and for the person who approves returns, usually the CA. It follows a GSTIN that files every month, then says what differs for the other kinds.

## Who does this and what they need

A return passes through four hands, and each step has its own permission. The **Accountant** role holds the first three rows. The last two are given separately, as extra permissions; the Administrator holds them all.

| To do this                                                            | Permission on the Roles screen                     | Code                                  |
| --------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------- |
| Open **Accounts › GST returns** and read a return                     | Accounts › See the books                           | `accounts.index`                      |
| Prepare a return, import GSTR-2B, record what was done with each bill | Accounts › Change entries, banks and assets        | `accounts.edit`                       |
| Mark a return checked, post the set-off and the challan               | Accounts › Post vouchers                           | `accounts.post`                       |
| Approve a return                                                      | Accounts › Approve GST returns, with Post vouchers | `gst_return.approve`, `accounts.post` |
| Enter the ARN and lock the period                                     | Accounts › Close and lock months                   | `accounts.lock`                       |

A return is a figure of the whole company. Its pages open only for a person whose **Reach** covers every location, and every step that changes something needs **Works at every location** (set on the person's page in **Users**; only an Administrator gives it).

Before the first return:

- The GSTIN is on **Settings › GST registrations** with its **Kind of taxpayer** and **Returns** (monthly or quarterly), and each location is linked to its registration ([Set up a new shop](./set-up-a-new-shop.md)).
- The month's documents are in the books: tax invoices, credit and debit notes, purchase entries and expense bills are posted ([Month end for the accountant](./month-end-for-the-accountant.md), steps 1 to 5).

## The calendar

Open **Accounts › GST returns**. Choose the **GSTIN** at the top. The table lists each return the GSTIN files with the period it is **For**, the date it is **Due** and its **Status**. The chips **Due**, **Filed** and **All** filter it.

| Status                 | Meaning                                      | Who acts next               |
| ---------------------- | -------------------------------------------- | --------------------------- |
| **Not started**        | Nothing is prepared.                         | The accountant prepares it. |
| **Draft**              | Prepared from the books.                     | The accountant checks it.   |
| **Waiting for the CA** | The accountant marked it checked.            | The approver approves it.   |
| **Approved by the CA** | Approved; its figures are fixed.             | It is filed on the portal.  |
| **Filed**              | The ARN is entered and the period is locked. | Nobody.                     |

Every return page shows the same path as five steps: **Prepared**, **Accountant checked**, **CA approved**, **Filed (ARN)** and **Locked**.

A GSTIN's returns of one kind are approved and marked filed in period order, once the period is over. An earlier period that is still open holds the later one. A return marked filed by mistake is taken back by an Administrator with **Take back the filing** on its page, the latest first.

### A return filed on the portal without this app

1. Prepare the return as usual, so that its page opens.
2. Under **Filed outside this app?** press **Record the filed figures**. It shows to a person who may approve returns, once the period is over and the ones before it are done.
3. Type each figure as it stands on the filed return, and leave empty what is nil. For a GSTR-3B, also type the credit ledger's balance after it.
4. Press **Record them**. The figures replace the ones worked out from the books and count as the approved return.
5. Press **Enter the ARN and date** and mark it filed.

The next return starts from the credit you typed. **Change the filed figures** corrects a slip until the return is marked filed.

## Step 1: GSTR-1, the month's sales

1. On the calendar find the month's **GSTR-1** row and press **Prepare from the books**.
2. The return opens with one row per table of the return: **Table**, **Records**, **Taxable**, **Tax** and **Checks**. Read the totals against the month's sales in **Accounts › Sales and purchases**.
3. Read the **Checks** column. It names what the portal would reject, such as a buyer's GSTIN that is not valid, an HSN code with too few digits, or a credit note whose invoice is not found. Correct the document itself, then press **Prepare again**.
4. Press **Accountant checked**. The status becomes **Waiting for the CA**.
5. The approver opens the return and presses **Approve (CA)**. The software works the return out again at that moment; if the books moved since it was prepared, the step is refused and nothing is saved.
6. Press **Download for the portal (JSON)**, sign in to the GST portal, upload the file and file the return.
7. Back on the return, under **After filing**, press **Enter the ARN and date**. Type the **ARN** and **Filed on**, attach the portal's acknowledgement with **Add a file**, and press **Mark filed and lock**.

From that moment the month's sales under this GSTIN are locked: its invoices and notes cannot be changed or cancelled. The filed figures are kept as filed. A mistake found afterwards is corrected through GSTR-1A before GSTR-3B, or in a later month's GSTR-1.

### When the figures change after preparing

A draft keeps the figures the books gave when it was prepared. If an invoice or a note of the period is issued or cancelled afterwards, the return page shows a yellow warning, **Figures changed since this draft was prepared**, with a line for each document that changed. **Accountant checked** and **Approve (CA)** stay greyed until you press **Prepare again**. The accountant then checks the new figures before the approver approves.

## Step 2: GSTR-2B, the month's input credit

GSTR-2B is the portal's statement of the credit your suppliers have reported. Matching it to your own bills decides how much credit the month's GSTR-3B claims.

1. On the GST portal, download the month's GSTR-2B as JSON (Returns › GSTR-2B › Download JSON).
2. Open **Accounts › Input credit check (GSTR-2B)**, choose the GSTIN and the month, and press **Import GSTR-2B (JSON)**.
3. The table sets each bill **In our books** beside the same bill **In 2B** and gives a **Result**. The chips filter by result:

    | Chip                  | Meaning                                             | What to do                                            |
    | --------------------- | --------------------------------------------------- | ----------------------------------------------------- |
    | **Matched**           | The bill is in both, with the same tax.             | Nothing.                                              |
    | **Different**         | Both have it and the tax differs.                   | Ask the supplier. The credit is the lower of the two. |
    | **Only in 2B**        | The supplier reported a bill the books do not hold. | Enter the bill, then accept it.                       |
    | **Only in our books** | The supplier has not filed it.                      | Ask the supplier. The bill waits for a later 2B.      |
    | **Supplier notes**    | A supplier's credit or debit note.                  | It changes the credit by its own amount.              |

    A line that says **Amends** takes the place of an earlier bill or note: only the difference from what was taken before counts. A line that says **From GSTR-2B of** an earlier month was left with nothing recorded there: decide it here. A bill whose goods came in a later month says so in its line, with the return its credit is in: leave it **Pending** here.

4. In the column **On the portal (IMS)**, record what you did with each line on the portal: **Accepted**, **Pending**, **Rejected** or **Credit held**. A supplier's credit note shows the bill it is on and the credit claimed on that bill. When you accepted it on the portal for less than its whole tax, press the pencil beside **Takes back** and type the amount you stated there. A supplier's note that none of our own papers ties to a bill asks **Which bill is this note on?** Choose the bill. For a note on several bills or on none of them choose **None of these bills**, and type how much credit it takes back. Until you answer, the month's GSTR-3B cannot be approved.
5. Read the line **Credit for GSTR-3B (4A):** under the table. That is the credit the month's GSTR-3B takes. The GST of a purchase that never gives credit, such as food for the staff, is not in it: GSTR-3B shows that tax in 4(A)(5) and takes it out again in 4(B)(1), so both rows agree with the portal and the credit does not change.

Once the month's GSTR-3B is filed, its 2B cannot change, and the page says so.

## Step 3: GSTR-3B, the summary and the payment

GSTR-3B takes its sales from the filed GSTR-1 and its credit from the accepted lines of GSTR-2B. The month's GSTR-1 must be marked filed first.

1. On the calendar find the month's **GSTR-3B** row and press **Prepare from the books**. On a GSTIN's first GSTR-3B in the app, press **Record it** on the card **Credit it starts from** and copy the electronic credit ledger's balance after the last return filed outside the app from the portal; the return is prepared again from it.
2. Read the tables. Each row says where its figure **Comes from** and whether it **Can change here**. The link **GSTR-2B accepted lines** on the credit row opens the input credit check. Two lists may follow. **Credit taken back or claimed again, by bill** names each bill that was not paid in time, was paid since, or was cancelled or changed after a return claimed it. **Credit this return does not claim** names the credit left out and why: a bill booked late that no GSTR-2B shows yet (ask the supplier, and a later return claims it), the GST in a gateway's, card machine's or courier's charges whose invoice has not come (add it on **Accounts › Settlements › Fee invoices** and press **Match**), and an entry that books input GST with no supplier's bill behind it.
3. To change a figure that allows it, press **Change** on its row, type the amounts and the **Reason (kept with the return)**, and press **Save and prepare again**. Credit taken back (4B) and credit claimed again (4D(1)) also ask why it is or was taken back, which decides its row. The interest in 5.1 is a suggestion: its **Change** says how it was counted. Your changes are listed under **Changes made here** and can be removed while the return is open.
4. Read the **Set-off (CGST Act s.49)** table: output tax, the credit used against it, the amount **To pay in cash**, reverse charge (always paid in cash) and the **Credit carried forward**.
5. Press **Send for approval**. The status becomes **Waiting for the CA**.
6. The approver presses **Approve (CA)**.
7. Press **Download for the portal (JSON)** and upload the file to the GST portal.
8. On the portal, pay the challan (PMT-06) for the cash amount.
9. Back on the return, press **Post the set-off**. Choose **Paid from** (the bank account), type the **Challan CPIN or CIN** and **Paid on**, and press **Post the set-off**. Two entries post: the set-off journal (output tax against input credit, per head) and the challan's payment from the bank.
10. File the return on the portal.
11. Under **Finalising**, press **Enter the ARN and date**, type the **ARN** and **Filed on**, attach the acknowledgement and press **Mark filed and lock**.

From that moment the month's sales and purchases under this GSTIN are locked. **Accounts › Periods and locks** shows the month's GSTR-3B as **Filed**.

A month with nothing to set off and nothing to pay has no set-off to post; the return is settled as it stands.

## What a filed return locks

| Return filed           | Locks, for that GSTIN and period |
| ---------------------- | -------------------------------- |
| GSTR-1, IFF            | Sales                            |
| GSTR-3B, CMP-08        | Sales and purchases              |
| GSTR-6                 | Purchases                        |
| PMT-06, GSTR-4, GSTR-9 | Nothing                          |

A quarterly return locks all three months of its quarter. Nobody reopens these parts by hand, the Administrator included: a correction goes into an open period. Only **Take back the filing**, for a return marked filed by mistake, opens them again. A document that arrives late for a filed month is handled by the software in one of two ways: its input tax waits in **GST input awaiting claim** and moves to the first month whose return is open, where a GSTR-3B claims it once a GSTR-2B shows the bill, or the whole entry posts on the first open day with its true date in the narration.

## Other kinds of filer

The calendar lists exactly the returns each GSTIN files, from the terms on **Settings › GST registrations**. The steps are the ones above; these are the differences.

| Kind of filer             | What the calendar shows                                                            | What differs                                                                                                                                                                                                                                  |
| ------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Quarterly (QRMP)          | IFF and PMT-06 in a quarter's first two months; GSTR-1 and GSTR-3B for the quarter | A quarterly return is opened from the quarter's last month. On **PMT-06**, choose **How much to deposit**: **The month's own tax (self-assessment)** or **35% of last quarter's cash (fixed sum)**, then **Post the payment** after approval. |
| Composition               | **CMP-08** each quarter and **GSTR-4** for the year                                | The business issues bills of supply and takes no input credit. **Post the payment** on CMP-08 books the quarter's tax and pays it. GSTR-1 and GSTR-3B are refused for this GSTIN.                                                             |
| Input service distributor | **GSTR-6** each month                                                              | Press **Load GSTR-6A** and choose the month's GSTR-6A file from the portal before preparing. After approval, **Post the distribution** moves each GSTIN's share of the credit to it.                                                          |

### A quarter whose GSTR-3B is short of its IFFs

A quarter's GSTR-3B pays the tax of all three months, with what the IFFs of its first two months reported. A return keeps the figures it was approved with, so one approved while its IFFs were not counted stays short of their tax. A return that is only prepared or checked says that its figures changed: press **Prepare again**.

For a quarter already approved or filed:

1. On the calendar find **GSTR-9** and press **View**. Under **Books to returns, month by month** read the quarter's line, named by its last month. When **GSTR-3B tax** is lower than **GSTR-1 tax**, the quarter is short by the difference: the tax of the invoices its IFFs carried, less that of their credit notes.
2. On the GST portal open the filed GSTR-3B of that quarter. Read table 3.1(a), and in the payment table the tax paid in cash. The portal fills 3.1(a) from the GSTR-1 and the IFFs by itself, so its figure is usually the whole tax.
3. When the portal's return holds the whole tax, the tax is paid and only our books are short: the challan was larger than the one posted here. Post the rest in **Accounts › Vouchers › New voucher** as a payment from the same bank account to the ledger **GST electronic cash ledger** (it is there since the first PMT-06 payment), on the challan's day. The bank then agrees with its statement. The tax stays open on **Output CGST**, **Output SGST** or **Output IGST** against that amount.
4. When the portal's return is short too, tax is still to be paid, with interest. Ask the CA how it is paid, and do nothing in the books before the challan is paid. Then post the challan as in step 3, its interest to an expense ledger.
5. Give the CA the quarter, the difference and the challan's number, to be settled before the year is closed. An approved return is never worked out again here, and nobody posts to the Output ledgers by hand.
6. Prepare the next quarter's **PMT-06** by self-assessment. By fixed sum it takes its share of the cash on this GSTR-3B, which is too low; when that one was already paid, tell the CA with the rest.

## The annual return

**GSTR-9** appears on the calendar once a year. Press **View** on its row.

1. Choose the **Financial year**. The page sets the year's **Returns filed** beside the **Books** for each table of the return and shows the **Difference**.
2. Choose the GSTIN where there are several. For each difference press **Explain the difference** and type why the returns and the books differ. A row without one says so in the **Explained** column.
3. Read **Books to returns, month by month** to find the month a difference comes from. A dash means that month's return is not filed. A quarterly filer has one line for each quarter, named by its last month, with the quarter's returns beside its three months of books.
4. Press **Excel (CSV)** to hand the working to the CA.
5. Once the year is over and the return is filed on the portal, press **Mark filed**, type the **ARN** and **Filed on**, attach the acknowledgement and confirm. The page then shows the ARN and the day. No month locks, since the monthly returns lock them. The day matters for credit: that day ends the time to claim the year's purchase credit, if it comes before the law's limit. An Administrator takes a filing marked by mistake back with **Take back the filing** on this page.

## Reports that help

**Accounts › GST reports** lists every GST report with what it is and how often this GSTIN needs it. Reports the software prepares open from the list; the rest are marked **On the GST portal**. **Input and output tax by month** shows each month's output tax, input credit beside GSTR-2B, credit reversed, tax paid in cash and credit carried, with **Export**.

## What can go wrong

| The screen says                                                                                         | What it means                                                                                                | What to do                                                                                    |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| "File this month's GSTR-1 first: its figures feed GSTR-3B."                                             | GSTR-3B was asked for before the month's GSTR-1 was marked filed.                                            | Finish step 1, ARN included.                                                                  |
| "Fix the problems in the Checks column first, then prepare it again."                                   | The return has a problem the portal would reject.                                                            | Correct the documents named, then **Prepare again**.                                          |
| "The figures changed since this return was prepared. Prepare it again, then check and approve it."      | The books moved after the draft was prepared.                                                                | **Prepare again**; the accountant checks, then the approver approves.                         |
| "Only someone with the "Approve GST returns" permission can approve."                                   | The person pressing **Approve (CA)** does not hold the permission.                                           | Ask the approver, or ask the Administrator to give the permission.                            |
| "It isn't at that step any more. Reload the page."                                                      | Someone else moved the return on.                                                                            | Reload and read its status.                                                                   |
| "The CA has approved it, so it can't be prepared again."                                                | An approved return's figures are fixed.                                                                      | File it. Correct a mistake in a later period.                                                 |
| "The same return for (the month) comes first: it is not approved or filed yet. …" on **Approve (CA)**   | An earlier period of the same return is neither approved nor marked filed. The sentence names that period.   | Open it from **Accounts › GST returns**, have it checked and approved, then approve this one. |
| "The same return for (the month) comes first: it is not marked filed yet. …" on **Mark filed and lock** | An earlier period of the same return has no ARN recorded. The sentence names that period.                    | Open it from **Accounts › GST returns**, mark it filed with its ARN, then mark this one.      |
| "Its figures are needed first. …"                                                                       | The return is neither approved nor recorded as filed outside the app.                                        | Have it approved, or **Record the filed figures** on its page.                                |
| "These can't be the figures filed: …"                                                                   | The typed credit, cash and tax don't add up with the credit the return before left.                          | Check each figure against the filed return.                                                   |
| "A GST return covers the whole company, so this needs someone who works at every location."             | You do not work at every location.                                                                           | Ask a person who does.                                                                        |
| "This GSTIN's registration was not in force in that month." on **Prepare**                              | The GSTIN's dates do not cover the month.                                                                    | Check the dates on **Settings › GST registrations**.                                          |
| "That didn't go through. Try again."                                                                    | The request failed.                                                                                          | Reload the page and press again.                                                              |
| "The ARN is 10 to 20 letters and digits."                                                               | The ARN typed has the wrong shape.                                                                           | Copy it from the portal's acknowledgement.                                                    |
| "… is marked filed with the ARN …, which isn’t in the portal’s shape. …" above the calendar             | A return was kept with an ARN the portal never gives. It still locks its period.                             | An Administrator takes it back on **Accounts › Periods and locks**; then mark it again.       |
| "This isn't a GSTR-2B file from the portal (JSON)." / "This 2B is for another GSTIN."                   | The wrong file was chosen.                                                                                   | Download the month's 2B for this GSTIN again.                                                 |
| "Document … from … has an amount that isn't a number, so nothing was taken from the file. …"            | The portal's file is damaged or was changed.                                                                 | Download it from the portal again and import that one.                                        |
| "That month's GSTR-3B is filed, so its 2B can't change."                                                | The month is closed for input credit.                                                                        | Take the change up in a later month.                                                          |
| "This is the first GSTR-3B made here for this GSTIN. …" above the tables                                | Nobody recorded what the portal's credit ledger held before this return.                                     | **Record it** on the card **Credit it starts from**.                                          |
| "The portal keeps a supplier's credit note pending for a limited time, and it is over…"                 | The note was kept pending in an earlier period already.                                                      | Accept or reject it, on the portal and here.                                                  |
| "Suppliers' notes tied to no bill of ours: … On the GSTR-2B page, say which bill each one is on."       | A supplier's credit note could be on more than one bill, or on none the books know.                          | Answer **Which bill is this note on?** on the input credit check, then **Prepare again**.     |
| "The CA must approve the return first."                                                                 | **Post the set-off** was pressed on a return that is not approved.                                           | Get the approval.                                                                             |
| "The challan number is 6 to 20 letters and digits."                                                     | The CPIN or CIN typed has the wrong shape.                                                                   | Copy it from the challan.                                                                     |
| "This GSTIN has no location in Settings › Locations to post at."                                        | No location is linked to the registration, so the entries have nowhere to post.                              | Link a location to the registration in **Settings › Locations**.                              |
| "Install the due-date rule set (RS-DUE) in Accounts templates first."                                   | The calendar has no due dates to show.                                                                       | Ask the Administrator to install it in **Settings › Accounts templates**.                     |
| "This return is for a quarter: open it from the quarter's last month."                                  | A quarterly return was opened from another month.                                                            | Open it from the last month of the quarter.                                                   |
| "The returns could not be loaded."                                                                      | The calendar was refused or failed. A person whose locations do not cover the whole company is refused here. | Press **Try again**. If it stays, ask the Administrator to check your **Reach** in **Users**. |

## Behind this guide

- [GST returns](../accounts/gst-returns.md): how each return is worked out, period order, the checks at approval, locks, limitations and the routes.
- [Periods and locks](../accounts/periods-and-locks.md#what-a-filed-gst-return-shuts): what a filed return shuts and where a late document posts.
- [Tax rule sets](../accounts/tax-rule-sets.md): the dated rule data behind rates, due dates and limits.
- [Expense bills](../accounts/expense-bills.md) and [Self-invoices](../accounts/self-invoices.md): the purchase-side documents a return reads.
- [Tax invoices](../accounts/tax-invoices.md) and [Returns and credit notes](../accounts/returns-and-credit-notes.md): the sales-side documents.
- [Month end for the accountant](./month-end-for-the-accountant.md): the work that comes before a return.
