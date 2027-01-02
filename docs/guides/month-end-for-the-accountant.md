---
title: Month end for the accountant
description: Bring a month of the books to a close in order - expense bills, cash sheets, bank reconciliation, gateway and courier payouts, depreciation and drafts - then close the month for staff and lock it.
status: implemented
audience: [beginner, operator]
last_verified: '2027-01-02'
search_keywords: month end close the month accountant bank reconciliation import statement match accept confirm draft entry bank reconciliation statement BRS cash sheet difference settle petty expense refill expense claim expense bill post record payment settlement payout gateway courier COD card machine fee invoice depreciation recurring entry draft voucher periods and locks lock a month closed for staff locked reopen GSTR-3B mark filed
source_of_truth:
    - apps/admin/src/app/features/accounts/periods.html
    - apps/admin/src/app/features/accounts/periods.ts
    - apps/admin/src/app/features/accounts/catch-up-card.html
    - apps/admin/src/app/features/accounts/banks
    - apps/admin/src/app/features/accounts/settlements
    - apps/admin/src/app/features/accounts/assets/depreciation-page.html
    - apps/admin/src/app/features/accounts/assets/recurring-page.html
    - apps/admin/src/app/features/accounts/vouchers-list.html
    - apps/admin/src/app/features/accounts/edocs.routes.ts
    - apps/admin/src/app/features/cash
    - apps/admin/src/app/features/purchasing/expense-bill
    - apps/admin/src/app/shared/data/menu.ts
    - apps/api/src/ledger/ledger.controller.ts
    - apps/api/src/ledger/ledger.service.ts
    - apps/api/src/banks
    - packages/core-domain/src/ledger/ledger-rules.ts
    - packages/adapters-db-mongo/src/seed/starting-roles.ts
---

# Month end for the accountant

Month end brings one month of the books to a close. Everything that belongs to the month is entered and posted, every bank line and payout is matched to an entry, every cash sheet is closed and settled, and the month is then closed for staff and locked so that nothing in it changes afterwards.

This guide is for the person who keeps the books. It follows the order that leaves the fewest loose ends: bills and cash first, then the banks, then the payouts, then the entries only the accountant makes, then the lock.

## Who does this and what they need

The **Accountant** role holds every permission the preparation needs. It does not hold the lock: closing and locking a month is given separately, to the Administrator or to a person who holds it as an extra permission.

| To do this                                                                 | Permission on the Roles screen                   | Code                               |
| -------------------------------------------------------------------------- | ------------------------------------------------ | ---------------------------------- |
| Open the **Accounts** pages                                                | Accounts › See the books                         | `accounts.index`                   |
| Enter an expense bill and save it as a draft                               | Accounts › Enter expense bills                   | `expense_bill.create`              |
| Post an expense bill, a voucher, depreciation or a bank line's draft entry | Accounts › Post vouchers                         | `accounts.post`                    |
| Pay an expense bill                                                        | Purchases › Record payments                      | `purchase.payment`                 |
| Import a bank statement or a payout file, accept and break matches         | Accounts › Change entries, banks and assets      | `accounts.edit`                    |
| Settle a cash difference, decide an expense claim, refill a petty cash box | Cash › Everyone's sheets, differences and claims | `cash.manage`                      |
| Close a month for staff, lock it, mark GSTR-3B filed                       | Accounts › Close and lock months                 | `accounts.lock`                    |
| Reopen a month                                                             | The Administrator role                           | none: it cannot be given to a role |

Two more things must be true:

- **Locations.** The books belong to the whole company. The lock, the checks before it and **Mark filed** answer only to a person whose **Reach** is **Works at every location** (set on the person's page in **Users**; only an Administrator gives it). Bank accounts, cash sheets and expense bills follow the locations a person works at: you match, settle and post only at those, and pay cash only out of a box there.
- **The books are set up.** **Settings › Company** has been saved and the books made ([Set up a new shop](./set-up-a-new-shop.md)).

## The month at a glance

| Step | Where                                              | Done when                                                     |
| ---- | -------------------------------------------------- | ------------------------------------------------------------- |
| 1    | **Purchases › Expense bills**                      | Every bill dated in the month is **Posted**                   |
| 2    | **Cash › Cash sheets**, **Differences to resolve** | No sheet of the month is open and no difference waits         |
| 3    | **Accounts › Bank accounts**                       | Every statement line of the month is **Accepted**             |
| 4    | **Accounts › Settlements**                         | Every payout is imported and every fee invoice is **Matched** |
| 5    | **Accounts › Fixed assets**, **Vouchers › Drafts** | Depreciation is posted and no draft is dated in the month     |
| 6    | **Payroll › Payroll runs**                         | The month's run is **Posted** or **Paid**                     |
| 7    | **Accounts › Periods and locks**                   | The month reads **Closed for staff**, then **Locked**         |

## Step 1: enter and post the month's expense bills

An expense bill is a supplier's bill for something that is not stock: rent, software, the CA's fees, courier charges. Stock purchases are purchase entries, covered in [Receive a purchase and pay the supplier](./receive-a-purchase-and-pay-the-supplier.md).

1. Open **Purchases › Expense bills** and press **New expense bill**.
2. Choose the **Supplier**, type the **Bill number and date**, and choose **Billed to (location and GSTIN)**.
3. On each line choose the **Expense** ledger, say **What** it is, type the SAC, the taxable value and the **GST** rate, and set **Credit** to **Claim** or **Blocked**. Press **Add a line** for another line. Once the SAC and the value are typed the form fills the GST rate in force on the bill's date; a SAC it does not know leaves the rate for you to pick.
4. Press **Save draft**. A draft is not in the books and has no number.
5. Press **Post**. The bill takes its number, each expense is debited, the claimable input tax is debited at the billed location and the supplier is credited the total. The screen confirms "Posted as" with the number.
6. When the bill is paid, open it and press **Record payment**. Type the amount, **Paid on**, **How** and the **Reference**, choose **Paid from**, and press **Pay and issue the voucher**. The payment and its voucher go into the books together. For a supplier outside India, whatever currency they bill in, the pop-up also asks for one of three things before it pays: the **Form 15CA acknowledgement number**, the CA's Form 15CB certificate as a file, or a tick at **Form 15CA / 15CB not needed**. A payment that takes one person's cash of the day above the income-tax limit asks **What is this payment?** first ([Cash paid to one person](../accounts/cash.md#cash-paid-to-one-person)).

A supplier without a GSTIN cannot charge GST. On a few services, such as shop rent from such a landlord, goods transport or an advocate's fees, the business pays the GST itself (reverse charge). When a line may be one of these, the form asks **Reverse charge?**: pick the rule it falls under, or choose **Not under reverse charge** and say why. For a supplier with a GSTIN, enter the bill as it is, with the GST rate at 0%, and the form asks the same. Posting then books the GST and makes the self-invoice.

Rent and other entries that repeat are listed under **Accounts › Rent and recurring entries**. Each one makes a draft on its day for someone to check and post; step 5 clears those drafts. A day that went by without its draft is listed at the top of that page: click **Make its draft**, or **Not needed**.

## Step 2: close and settle the cash

Every cash box has a sheet for each day. A sheet that the cashier closed with a difference waits for a manager, and a sheet still open holds its day's cash outside any check.

1. Open **Cash › Cash sheets** and look for sheets of the month whose status is **Open** or **Difference**.
2. Ask the cashier, or a manager at that location, to close each open sheet with **Close the day**.
3. Open **Cash › Differences to resolve**. Open each sheet listed. Under **How it is settled** choose **What happened** (a counting mistake, a missed payment, cash banked and not recorded, a write-off and so on), fill in what that answer asks for, such as the **Ledger it went to or came from**, and press **Resolve**. The software posts the entry that the answer calls for and marks the sheet **Settled**.
4. Open **Cash › Expense claims**. Open each claim that waits, choose **How** under **Pay it back** (a petty cash box, their next salary or a bank transfer) and press **Approve**, or press **Reject** and say why. Nobody but an Administrator decides their own claim, or one they entered for somebody else. A claim approved to go with a salary waits for that person's next payroll; for someone who leaves before it, open the claim, choose another way and press **Pay back now**.
5. Open **Cash › Petty expenses** to see the month's petty spending. A petty cash box of the kind **Fixed float, refilled** has a **Refill** button there: it shows what was spent since the last refill, and choosing **Refill from** a bank brings the box back to its float.

When a receipt or a payment of a closed day turns up, enter it with its own day before you settle: the sheet then says what it explains and what is **Left to settle**. If it doesn't fit what was short or over, a person who may manage cash can enter it all the same and says why.

What each of the ways of settling posts is in [Cash](../accounts/cash.md#settling-a-difference).

## Step 3: reconcile every bank account

Reconciling proves that the bank's statement and the books agree. You import the statement, the software suggests what each line pays, and nothing is final until you accept it.

### Import the statement

1. Open **Accounts › Bank accounts** and open the account.
2. Press **Import a statement**. In **Import a bank statement** choose **Into** (the account), the **File** and the **Layout**. The file is a CSV from net banking; save an Excel statement as CSV first.
3. The first time for a bank, choose **New layout: match the columns**. On **Match the columns** set **Rows to skip at the top**, the **Date format** and the **Money columns**, say what each column **Is**, and press **Next**. The layout is saved for next time.
4. On **Check the lines before saving**, read the lines as the software understood them. Click a line to correct it. Lines the account already holds read "Already imported: skipped".
5. Check **Statement opening (₹)** and **Statement closing (₹)** against the paper statement and press **Save the lines**. The button waits until the opening plus the lines equals the closing.

### Match the lines

1. On the account's page press **Reconcile**. The page has three chips: **Suggested**, **Not matched** and **Accepted**.
2. On **Suggested**, each line shows its **Suggested match**, **Why** it was suggested and how **Sure** the software is: **Sure**, **Unsure** or **Draft**.
3. Press **Accept all sure matches** to accept every sure suggestion of the period in one step. It never touches a draft.
4. For an **Unsure** line, press **Accept** if the entry is the right one, **Turn down** if it is not, or **Link elsewhere** to pick the entry yourself.
5. A **Draft** is an entry the software would make for the line, such as a bank charge or interest received. Its lines show under the row. Press **Confirm** to post it as shown, or **Edit before confirming** to change its ledgers first. **Confirm ticked drafts** posts several at once.
6. On **Not matched**, a line has no entry in the books. Press **Link** to search the account's entries and pick the one, or the several, that add up to the line. Press **Make an entry** to open a new voucher filled in from the line, choose the other side there and post it; the line then matches it.
7. A line accepted by mistake is freed with **Break the match**.

**Matching rules** on the Reconcile page holds the words the software looks for in a bank's description, for example a bank's own wording for its charges.

### Print the reconciliation statement

1. On the Reconcile page press **Bank reconciliation statement**.
2. Set **As at** to the month's last day. The statement starts from the balance in the books, adds and takes off what has not reached the bank or the books, and ends at the balance on the bank statement.
3. Press **PDF** to keep a copy with the month's papers.

If the statement names a difference "to look into", a line or an entry is still missing: go back to **Not matched**.

## Step 4: import the payouts

Money taken through a payment gateway, a card machine or a courier's cash on delivery reaches the bank later, as a payout with the provider's charges taken off. Importing the payout file posts each payout and clears the money that was waiting.

1. Open **Accounts › Settlements** and press **Import payout file**.
2. Choose **Payout from**: **Gateway payouts**, **Courier COD** or **Card machine**. Choose **Which** provider, the **Store** where one is asked for, and check **Paid into**, which comes from the provider's settings.
3. Choose the **File** (a CSV from the provider's dashboard) and the **Date format**, match the file's columns to the fields, and press **Next**. A payout named in red there waits, with the rows that hold it back: correct those rows in the file and choose it again ([Payouts that wait](../accounts/settlements.md#payouts-that-wait)).
4. On the check step read each payout: what **Reached the bank**, what **We expected**, and how many payments are **Matched**. A payout the books already hold reads "Imported already: skipped". A payment that was already paid out says so, with what is left of it: tick **Import this payout all the same** only when the money did reach the bank, otherwise that payout is left out.
5. Press **Import**. Each payout posts the bank, the provider's charges and the GST on them against the account the payments waited in. The money of a gateway's or a courier's row whose payment isn't found waits in the ledger **Payouts not matched** under Suspense. The software looks for its payment again every hour and clears it once it is found; a row still waiting at the month's end needs a person to find out what it was.

A payout imported by mistake is taken back from its row: press **View**, then **Undo**. Its entry is turned round, its payments wait for a payout again and the file can be imported again. A match of its month's fee invoice is undone first.

Then look at three things on the Settlements page:

- **Differences** lists payouts where the provider charged more or less than its agreement says. Nothing is blocked; the list is for you to take up with the provider.
- The line "Paid through the gateway, but not paid out or only in part after 7 days" counts payments that no payout has brought in full. Ask the gateway about each.
- **Fee invoices** holds each provider's monthly invoice. Press **Add a fee invoice**, type the lines from the provider's invoice and say how each was paid, then press **Match**. Matching attaches the invoice to what the payouts booked and posts any difference. The bank's own GST invoice for its charges is added here too: choose the bank account as the **Provider** and the supplier the invoice comes from. Accept the month's bank charges on the statement first; **Match** then moves no money, and the GST return can claim the GST.

**Accounts › Shipping: charged and paid** sets the delivery charged to customers beside what delivery partners billed for the month. It reads the books and posts nothing.

## Step 5: post what only the accountant posts

1. **Depreciation.** Open **Accounts › Fixed assets**, press **Depreciation**, check the month's figures and press **Post**. One journal posts per month, and months go in order. An asset sold or scrapped in the month is charged by its own disposal up to its day, so post the months before that day first. A month posted wrongly is taken back with **Undo this month**, the latest month first, and posted again.
2. **Drafts.** Open **Accounts › Vouchers** and choose **Drafts**. Open each draft dated in the month, complete it and post it, or delete it with **Delete draft**. A draft is not in the books.
3. **Documents saved before the books took them.** On **Accounts › Periods and locks**, the card **Saved before the books took them** lists receipts and purchases that were saved while their posting failed. Only an Administrator sees and posts them: press **Post them**. Each posts on its own date, once; one that cannot post is listed with the reason. The same card counts payments taken back after their invoice whose debt still sits on **Customer advances**; **Post them** moves each to **Customers**. It also counts the entries of a business's cheque that bounced before the books had its receipt: the TDS deducted, the bank's charge and, for a cheque from before the books start, its return. The receipt itself is not posted.

## Step 6: make sure payroll is posted

Open **Payroll › Payroll runs** and check that the month's run reads **Posted** or **Paid**. [Run a month's payroll](./run-a-months-payroll.md) covers the run.

## Step 7: close the month for staff, then lock it

A month has a state for each part of the books: **Sales**, **Purchases**, **Stock**, **Cash and bank**, **Payroll**, **Receipts and refunds** and **Journals**.

| State                | Who may post into the month                                        |
| -------------------- | ------------------------------------------------------------------ |
| **Open**             | Anyone with the permission for the document                        |
| **Closed for staff** | Only a person who holds **Close and lock months**, for adjustments |
| **Locked**           | Nobody                                                             |

Closing for staff first stops day-to-day postings while the month is reviewed and adjusted. An accountant who posts those adjustments needs **Close and lock months** as an extra permission, because the Accountant role does not hold it. Locking follows when the review is done.

1. Open **Accounts › Periods and locks**. The table shows every month of the financial year and each part's state.
2. Press **Lock a month**, or click the month's name.
3. Choose the **Month**. Under **Parts** choose **Everything**, or **Choose parts** and tick the parts.
4. Read the checks in the pop-up. Each reads "Done." or says what is still open, with a count:

    | Check                              | What it found                                                |
    | ---------------------------------- | ------------------------------------------------------------ |
    | **Cash sheets closed and settled** | Sheets of the month still open or waiting for a manager      |
    | **Transfers received**             | Stock that left in the month and has not arrived             |
    | **Depreciation posted**            | Assets in use whose depreciation for the month is not posted |
    | **Payroll posted**                 | The month's run is not posted                                |
    | **No draft vouchers left**         | Drafts dated in the month                                    |
    | **Reversals due are done**         | Vouchers set to reverse in the month that have not reversed  |
    | **Stock counts finished**          | Counts still open                                            |
    | **Stock changes approved**         | Stock write-offs and adjustments waiting for approval        |

    The checks advise. The software lets a lock go ahead with a check open; go back and finish the step whenever you can.

5. Under **Lock for** choose **Staff only (people who hold “Close and lock months” may still adjust)**.
6. Type a **Reason** of at least five characters and press **Lock**. The month reads **Closed for staff**.
7. When the review is finished, open the pop-up again, choose **Everyone** and press **Lock**. The month reads **Locked**.

Every change of state is written to the audit trail with the reason and the states before and after.

### The GSTR-3B column

The last column of the table says whether the month's GSTR-3B is **Filed** or **Not filed**, or how many of several GSTINs have filed. A return filed on the GST portal is entered from the return's own page ([GST returns step by step](./gst-returns-step-by-step.md)) or here: click **Not filed**, choose the **GSTIN** where there are several, type the **ARN** and **Filed on**, add the acknowledgement with **Add a file**, and press **Mark filed and lock**. From then on the month's sales and purchases under that GSTIN cannot be posted or changed. **Not filed** can be clicked only on a month that is over, the next one in order, whose GSTR-3B is approved or has its filed figures recorded in **Accounts › GST returns**. If a month was marked by mistake, an Administrator clicks **Take back the filing** under it and gives a reason; the month opens again.

### Reopen a month

Only an Administrator reopens a month.

1. On **Accounts › Periods and locks**, click the month's name.
2. Choose the parts, choose **Reopen (super admin)** under **Lock for**, type the **Reason** and press **Reopen**.

Two rules follow from the purpose of a lock:

- A month the Administrator took out of **Locked** locks itself again at the end of that day. Make the correction the same day.
- The sales and purchases of a month whose GST return is filed never reopen, for anyone. A correction there goes into an open month.

## What can go wrong

| The screen says                                                                                                                  | What it means                                                                            | What to do                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| "That month is locked."                                                                                                          | The document's date falls in a locked month.                                             | Date it in an open month, or ask the Administrator to reopen the month for the day.                         |
| "That month is closed for staff. Someone who holds “Close and lock months” can post into it."                                    | The month is closed for staff and you do not hold **Close and lock months**.             | Ask a person who holds it to post the adjustment.                                                           |
| "That month's GST return is filed for this GSTIN, so this part is locked."                                                       | The entry carries GST of a month whose return is filed.                                  | Date it in the first month whose return is not filed.                                                       |
| "Only a super admin can reopen a month."                                                                                         | You chose **Reopen**, or took a month out of **Locked**, without being an Administrator. | Ask an Administrator.                                                                                       |
| "(The month): the GST return is filed, so (the part) can never be reopened for that month. Put the correction in an open month." | A filed GST return keeps that part of the month locked.                                  | Date the correction in an open month.                                                                       |
| "(The month) is in (the year), which is closed. Reopen the year first (Accounts › Close the year)."                              | The month belongs to a closed financial year.                                            | [Close the financial year](./close-the-financial-year.md#reopen-a-closed-year) says how a year is reopened. |
| "Someone else changed a lock just now. The page has been read again; check it and save again."                                   | Two people changed the month at the same moment.                                         | Read the grid and save again.                                                                               |
| "A month's lock covers the whole company, so it needs someone who works at every location."                                      | You do not work at every location.                                                       | Ask a person who does.                                                                                      |
| "The same return for (the month) comes first: it is not marked filed yet. …" on **Mark filed and lock**                          | An earlier period's GSTR-3B has no ARN recorded.                                         | Mark the earlier period filed first.                                                                        |
| "Couldn't save. Try again." on **Lock a month**                                                                                  | The request failed.                                                                      | Reload the page and read the month's state.                                                                 |
| "Opening plus the lines comes to …, not the closing."                                                                            | The statement does not add up as read.                                                   | Correct a line, the opening or the closing, then save.                                                      |
| "The entries picked come to …, not the line's amount."                                                                           | The entries chosen with **Link** do not add up to the bank line.                         | Pick the entries that do, or make an entry for the rest.                                                    |
| "This line's entry is a draft: check its lines, then Confirm it."                                                                | **Accept** was pressed on a draft entry.                                                 | Press **Confirm**.                                                                                          |
| "This line's entry is already in the books (…). Link the line to it instead."                                                    | The draft for this line was posted before.                                               | Use **Link** and pick that entry.                                                                           |
| "One of the locations isn't one you work at."                                                                                    | The entry has a line at a location you can only look at.                                 | Ask a person who works there, or the Administrator.                                                         |
| "Refund (the reference) in payout (its number) matches no refund made through this gateway or machine. …"                        | The payout takes back a refund the books do not hold.                                    | Make the refund here first (its refund voucher or credit note), then import again.                          |
| "The payment of order (its number) went straight into a bank or cash ledger, so payout (its number) can't bring it in again. …"  | The file names a payment the books already hold as money received.                       | Check the file, or take that row out of it.                                                                 |
| "Set the bank account's location, or a warehouse, before posting."                                                               | The payout has no location to post at.                                                   | Set the bank account's location in **Accounts › Bank accounts**.                                            |
| "Something is paid on this bill. Cancel its payment vouchers first."                                                             | An expense bill with payments cannot be cancelled.                                       | Cancel the payment vouchers, then the bill.                                                                 |
| "Someone else saved this bill first. Reload to see their change."                                                                | Two people edited the same draft.                                                        | Reload and make your change again.                                                                          |

## Behind this guide

- [Periods and locks](../accounts/periods-and-locks.md): the parts of the books, the three states, what a filed GST return shuts, late documents, the checks before a lock and who may reopen.
- [General ledger](../accounts/general-ledger.md): vouchers, drafts and how documents post.
- [Bank accounts](../accounts/banks.md): statements, the matching rules, draft entries and the reconciliation statement.
- [Settlements](../accounts/settlements.md): the three kinds of payout, importing a file, what a payout posts, differences and fee invoices.
- [Cash](../accounts/cash.md): sheets, the ways of settling a difference, petty expenses, refills and expense claims.
- [Expense bills](../accounts/expense-bills.md): the bill, its posting, payments, advances and bills from abroad.
- [Fixed assets](../accounts/fixed-assets.md): the register and the month's depreciation.
- [Users, roles and audit](../admin/users-roles-and-audit.md): roles, extra permissions and the locations a person works at.
- [Close the financial year](./close-the-financial-year.md): what follows the twelfth month.
