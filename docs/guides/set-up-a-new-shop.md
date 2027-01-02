---
title: Set up a new shop
description: Take a fresh system to its first sale in order - the company and its books, GST registrations, shop details, locations, bank accounts, payment methods, document numbering, opening balances, opening stock and the people - and finish the software's own setup list.
status: implemented
audience: [beginner, operator]
last_verified: '2027-01-02'
search_keywords: set up new shop first steps company kind of business proprietorship partnership LLP private limited save and set up the books GST registration GSTIN returns monthly quarterly shop details location warehouse store office short code bank account opening balance cash box payment method pays into needs a bank document numbering opening number every series starts at 1 bring your books in opening trial balance opening stock template features setup to finish worklist going live
source_of_truth:
    - apps/admin/src/app/features/setting/company
    - apps/admin/src/app/features/setting/shop-details/shop-details.html
    - apps/admin/src/app/features/setting/locations
    - apps/admin/src/app/features/setting/payment-methods/payment-methods-page.html
    - apps/admin/src/app/features/setting/document-numbering/document-numbering.html
    - apps/admin/src/app/features/accounts/banks/bank-form.html
    - apps/admin/src/app/features/accounts/books-import-page.html
    - apps/admin/src/app/features/stock/opening-stock.html
    - apps/admin/src/app/shared/data/menu.ts
    - apps/api/src/company/company.controller.ts
    - apps/api/src/locations/locations.controller.ts
    - apps/api/src/payment-methods/payment-methods.controller.ts
    - apps/api/src/ledger/books-import.ts
    - apps/api/src/first-run-setup.ts
    - packages/adapters-db-mongo/src/seed/starting-roles.ts
---

# Set up a new shop

A fresh system knows nothing about the business that will use it. This guide takes it from the first sign-in to the first sale. The order matters: each step gives the next one something it needs. A location needs a GST registration to bill under, a payment method needs a bank account to pay into, and the opening balances need a location to sit at.

This guide is for the Administrator. It starts once the system is installed and the first Administrator can sign in. Installing is the operator's work ([Deploy and recovery](../deployment/deploy-and-recovery.md)).

## Who does this and what they need

The Administrator holds every permission and takes every step here. To hand a step to someone else, give them the permission in the table ([Add a person and set what they may do](./add-a-person-and-set-what-they-may-do.md)).

| Step                                          | Permission on the Roles screen                                  | Code                     |
| --------------------------------------------- | --------------------------------------------------------------- | ------------------------ |
| Company, GST registrations, Features          | Settings › Change company, registrations and features           | `company.edit`           |
| Setting up the books (the first Company save) | Accounts › Accounts templates, with **Works at every location** | `accounts_template.edit` |
| Shop details                                  | Settings › Change shop details                                  | `shop_details.edit`      |
| Locations                                     | Settings › Add locations and set where people work              | `location.edit`          |
| Bank accounts                                 | Accounts › Change entries, banks and assets                     | `accounts.edit`          |
| Cash boxes                                    | Cash › Cash boxes settings                                      | `cash.settings`          |
| Payment methods                               | Settings › Change Settings                                      | `setting.edit`           |
| Document numbering                            | Settings › Change Settings, and the Administrator role          | `setting.edit`           |
| Opening balances                              | Accounts › Post vouchers, with **Works at every location**      | `accounts.post`          |
| Opening stock                                 | Purchases › Opening stock                                       | `stock.opening`          |

Have these papers at hand: the GST registration certificate, the PAN and TAN, each place's address, the bank details, the closing trial balance of the earlier books, and a stock list with what each item cost.

## The order at a glance

| Step | Where                             | It gives the next steps                               |
| ---- | --------------------------------- | ----------------------------------------------------- |
| 1    | **Settings › Company**            | The kind of business and the books                    |
| 2    | **Settings › GST registrations**  | The GSTINs that locations bill under                  |
| 3    | **Settings › Shop details**       | The phone and email on business documents             |
| 4    | **Settings › Locations**          | The places stock, cash, people and postings belong to |
| 5    | **Accounts › Bank accounts**      | Somewhere for money to land                           |
| 6    | **Settings › Payment methods**    | The ways a customer can pay                           |
| 7    | **Settings › Document numbering** | Numbers that carry on from the earlier system         |
| 8    | **Accounts › Import**             | The opening balances                                  |
| 9    | **Purchases › Opening stock**     | The stock on hand, with its cost                      |
| 10   | **Users › Add User**              | The people                                            |
| 11   | **Worklist › Setup to finish**    | A list of whatever is still missing                   |

## Step 1: the company and its books

1. Open **Settings › Company**.
2. Under **What kind of business is it?**, choose one: **Proprietorship**, **Partnership firm**, **LLP**, **Private limited · one person (OPC)** or **Private limited · two or more directors**. The card **What opens for** that kind shows the chart of accounts, the reports and the tax rules the choice brings.
3. Under **The business**, type the **Legal name** and **Trade name**, the tax numbers the form asks for, and the month the **Financial year starts**. Pick **Books start on**, the first day these books cover; the opening balances of step 8 sit on the day before. The home currency is the Indian rupee.
4. Fill in the owners. The form follows the kind: the **Proprietor's name** and **Opening capital**; the partners with their capital, **Profit share %**, **Interest on capital %** and **Remuneration**; or the directors, shareholders and share capital.
5. Press **Save and set up the books**.

The software installs the chart of accounts for that kind of business and records the report layouts and tax rule sets that go with it. From this moment documents can post.

Choose the kind with care. Once the books are set up it never changes: a business that becomes another kind closes these books and starts the new company in a new system, with its own books. A slip can only be put right before anything stands in the books.

Then confirm last year's turnover. The card **Turnover by year** has a row for each year from the one before the books start to the year just ended. Type each year's turnover for the whole PAN, business and profession apart, as the CA works it out for the income-tax return, and press **Confirm**. It decides whether TDS has to be deducted this year: until it is confirmed, TDS is taken as required. Whether e-invoices are needed goes by every year since GST began in 2017-18: one year above the limit is enough. While some of those years are not confirmed and none of the others is above it, the card says that the app can't tell yet and names them; no e-invoice is made until it can. **Add an earlier year** opens a row for each year before the first one shown. Every April the year just ended is asked for on the Worklist.

The company cannot be set up without **Books start on**, and step 8 must name the same day. Only the Administrator can move a day already set to an earlier one, and no one can move it later than the first entry in the books.

## Step 2: GST registrations

One registration covers every place of business in its State. Add each GSTIN the business holds.

1. Open **Settings › GST registrations** and press **Add GST registration**.
2. Type the **GSTIN**, the **Legal name** and the **Trade name**.
3. Choose the **Kind of taxpayer**, and under **Returns** choose **Monthly: GSTR-1 and GSTR-3B every month** or **Quarterly (QRMP): returns each quarter, payment monthly**.
4. Set **From**, the day these terms start, and type **Last year's turnover**. A composition taxpayer also sets the **Composition rate**.
5. Read the lines under the form. They say what follows from the turnover, each with the limit it was compared with: whether e-invoices apply, how many HSN digits invoices need, and whether the annual return, quarterly filing and composition apply. The limits are those of the installed rule set on the **From** day, and the last line names its version.
6. Press **Save**.

Terms are dated. When the business moves from quarterly to monthly filing, add the new terms with their own **From** date; earlier periods keep the terms they were filed under.

## Step 3: shop details

**Settings › Shop details** shows how the shop names itself on business documents. The legal name, the trade name and the PAN come from step 1, the GSTIN and its State from step 2, and the address from the location of step 4; each has a link to the page it is changed on. Type the **Phone on documents** and the **Email on documents** here and press **Save**.

The first registration is the home registration: a location with no registration of its own in the same State bills under it. Its first location is the principal place of business, whose address the documents print.

## Step 4: locations

A location is a place the business works from. Stock, cash, staff and every posting in the books belong to one.

1. Open **Settings › Locations** and press **Add location**.
2. Under **What it is**, type the **Name** and a **Short code**, which shows on lists and in document numbers. Switch on what the place is:

    | Switch                             | Meaning                                                                       |
    | ---------------------------------- | ----------------------------------------------------------------------------- |
    | **Warehouse: holds stock**         | Stock is kept and counted here.                                               |
    | **Store: sells at a counter**      | Sells over the counter. A store is always a warehouse too.                    |
    | **Office: no stock**               | A back office.                                                                |
    | **Courier pickup point**           | A place couriers pick parcels up from.                                        |
    | **Ships online orders**            | Online orders can be sent from here, and its free stock shows on the website. |
    | **Show on the shop's Stores page** | The place is listed for shoppers.                                             |

3. Under **Address and contact**, type the address, **PIN code**, **City**, **State** and **Phone**, and the details its documents print: **Jurisdiction**, who **Signs its documents** and the **Name on its documents**.
4. Under **Billing and books**, choose the **GST registration**. Only registrations in the location's State can be picked; a place in another State needs a registration of its own. Set the cash boxes the place keeps and, once step 5 is done, tick the **Bank accounts used here**.
5. On the **Days and hours** tab, set the days and hours the place is open. The days it is closed are its weekly offs for attendance. Add its shifts if it has more than one.
6. Press **Save location**.

Add the head office first. The owners' accounts are kept at the first location made.

## Step 5: bank accounts

1. Open **Accounts › Bank accounts** and press **Add bank account**.
2. Type the IFSC; the bank fills in from the software's own list. Type the **Branch**, choose the **Kind**, and type the **Account holder (as the bank shows it)**, the **Account number** and a **Short name in lists**.
3. Under **In the books**, type the **Opening balance** and **As on** only when that balance does not come in with the opening trial balance of step 8. Each of the two posts its own opening entry.
4. Under **Used at**, tick the locations whose cash sheets may deposit into the account.
5. Press **Save**. The account gets its own ledger in the books.

Then set up the cash. **Settings › Cash boxes** lists each location's boxes: a till counted every day, or a petty cash box kept at a fixed float. Set each box's opening float and who counts and reviews it.

## Step 6: payment methods

**Settings › Payment methods** lists every way a customer can pay. The rows arrive set up: cash, a transfer straight into the bank, UPI, card machines, cash on delivery and the online gateway. What is left is to say where each one's money lands.

1. Open **Settings › Payment methods**.
2. A row marked **Needs a bank** cannot take payments. Press **Edit** on it and choose the account under **Pays into (required)**.
3. For each card machine and each QR code, press **Add inside** on its kind's row. Give it a **Name**, the **Terminal ID** for a machine or the **UPI ID** for a QR code, and the one store it is at. A bank chosen on a row inside wins over the one above it.
4. Under **Charges we expect**, type the provider's charge and the GST on it from the agreement. The software later compares each payout with it.
5. Tick **Default at this store** on the method to preselect at that store's counter.
6. Make sure **Takes payments** is on for every method in use.

A row that has taken a payment can be switched off and never deleted.

## Step 7: document numbering

Every invoice, credit note, voucher and challan takes its number from a series. Settle the series before the first document, because a series that has issued a number can never change its format.

1. Open **Settings › Document numbering**. The table shows each document, who counts it (the company, or each GST registration), an **Example**, the **Last number issued** and the **Next number**.
2. To change how a number looks, press **Edit** (the pencil) on its row. Set the **Prefix**, the **Separator**, the **Digits in the count**, whether **The count starts again** each year and whether the year is in the number. The pop-up shows the example as you type. Press **Save format**.
3. Answer the card **Before the first document**. It asks whether another system (Tally, a bill book, other software) issued GST documents under the GST number in this financial year.
    - If none did, press **Every series starts at 1**.
    - If one did, open each series' pop-up, and under **Opening number** choose the **GSTIN** and **Year** and type the **Last number the earlier system issued**, with a note of where the number comes from. This system's first number is the next one. Then press **The opening numbers saved are right**.

Start on the first day of a GST return period. A return for part of a period would not hold the earlier system's documents.

A number is given only when a document is final, and is never given twice.

## Step 8: opening balances

The opening balances carry the earlier books into these.

1. From the earlier books, export the closing trial balance as a CSV with the columns Ledger, Group, Debit and Credit.
2. Open **Accounts › Import**. The page is **Bring your books in**, in four steps.
3. Set **Books start on** to the day picked in step 1, choose the location the **Balances sit at**, choose the **File**, and press **Next**.
4. Match the ledgers. Each row shows **Their ledger** and **Their group** beside **Ours**. Where the software has not matched one, choose **An existing ledger** or **A new ledger in** a group. **Only those to check** narrows the list. Press **Next**.
5. Read the checks: **Opening trial balance balances**, with its debit and credit totals, and **Every ledger with a balance has a place**.
6. Press **Bring in**. The software makes any new ledgers, then posts one opening journal dated the day before the books start.

One file holds up to 10,000 rows. A larger business splits its trial balance into parts that each balance, and brings them in one by one for the same day and location.

The Administrator can undo an import until the first entry after it is posted; of two parts, the later one is undone first. Bring the balances in before the first year of these books is closed: from then on they are final.

Stock, open bills and fixed assets are not read from the file. Stock comes in through step 9. An asset bought before the books start is added on **Accounts › Fixed assets** with its original cost, the depreciation already charged (0 when none was) and the ledger that holds its cost. Party balances come in on the control ledgers, with each party named.

## Step 9: opening stock

Opening stock tells the system what is on the shelves and what it cost, so that profit and stock value are right from the first day. The products must exist first ([Add a product and put it on sale](./add-a-product-and-put-it-on-sale.md)).

1. Open **Purchases › Opening stock** and press **Download template**.
2. Fill the sheet, one row per SKU: the SKU, the quantity (pieces, or metres in steps of 0.1 for fabric sold by the metre), the cost each as in the books, the day it was received and a note. The day lies before the first day of the books (step 1); left empty, it is the day before the books start.
3. Press **Upload filled sheet**. The page sorts the rows into **Ready**, **Cost missing**, **Unknown SKU** and **Already has stock**. A row with a day on or after the first day of the books reads **Date wrong**: enter those goods on a purchase entry.
4. Put the rows right: type a missing cost in the row, or correct the sheet and upload it again.
5. When every row is **Ready**, press the **Post** button under the table.

Each SKU takes opening stock once. After that its stock moves only through documents: purchase entries, orders, transfers, adjustments and counts. A branch you open later gets its goods by a stock transfer or a purchase entry, not here.

The value of the opening stock reaches the books through the trial balance of step 8, on the stock ledgers. The two should agree.

## Step 10: the people

Invite each person with their role and their locations ([Add a person and set what they may do](./add-a-person-and-set-what-they-may-do.md)). If payroll is used, add each employee on **Payroll › Employees** and check **Settings › Payroll rules** for every State someone works in ([Employees and pay](../payroll/employees-and-pay.md)).

## Step 11: finish the setup list and go live

The software keeps its own list of what is still missing.

1. Open **Worklist** and choose the **Setup to finish** tab. Each row names one missing step in words and opens the screen that fixes it, for example:

    | The row says                                              | Fix it on                            |
    | --------------------------------------------------------- | ------------------------------------ |
    | The day the books start is not set, or not confirmed      | **Settings › Company**               |
    | Last year's turnover is not confirmed                     | **Settings › Company**               |
    | A location has no bank account linked                     | **Settings › Locations**             |
    | A store has no GST registration picked, so it cannot bill | **Settings › Locations**             |
    | A payment method has no bank account to pay into          | **Settings › Payment methods**       |
    | The online payment keys are not set                       | The operator sets them on the server |
    | SMS and email are not set up                              | The operator sets them on the server |
    | A State has employees and no payroll rules                | **Settings › Payroll rules**         |
    | The opening document numbers are not confirmed            | **Settings › Document numbering**    |
    | Tax invoices are switched off                             | **Settings › Features**              |

2. Open **Settings › Features** and switch on the parts of the software the business uses. A part that is off hides its screens and menus and posts nothing. A switch that depends on another says so under its name. **Tax invoices** is on in a new database; leave it on: while it is off, no order can be invoiced or packed and the counter cannot sell.
3. Put the first products live, set the delivery rules under **Shipping**, and arrange the home page ([Change the home page with Page Builder](./change-the-home-page-with-page-builder.md)).
4. Make one sale at the counter and one order on the shop, and follow each to its invoice.

The shop is ready when the **Setup to finish** tab is empty and both test sales reached their invoice.

## What can go wrong

| The screen says                                                                                                            | What it means                                                              | What to do                                                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| "Add the proprietor." / "Add the nominee." / "Add the CIN." / "Add the LLPIN."                                             | The kind of business needs a field that is empty.                          | Fill it in and save again.                                                                                                                    |
| "Pick the day your books start."                                                                                           | **Books start on** is empty.                                               | Pick the day in **Settings › Company**.                                                                                                       |
| "The first year of the books is closed, so opening balances stay as they are."                                             | What stood before the books is final once their first year is closed.      | Correct a balance with a journal in an open month. A new bank account goes in with no opening balance, or with one on a day inside the books. |
| "Settings › Company says your books start on …, not …. Bring the balances in for that day, or change the day there first." | The import names another start day than the company.                       | Type the day the company has, or correct the day in **Settings › Company**.                                                                   |
| "Profit shares add up to …%; they must make 100%."                                                                         | The partners' shares are incomplete.                                       | Correct the shares.                                                                                                                           |
| "Paid-up capital can't be more than authorised capital."                                                                   | The share capital figures contradict each other.                           | Correct them.                                                                                                                                 |
| "This company already has its books, so the kind of business can't change. …"                                              | The kind of business is fixed once the company has its books.              | Close these books, and start the new company in a new system, with its own books.                                                             |
| "Quarterly returns are only for turnover up to ₹5 crore." / "Composition is over its turnover limit for this state."       | The turnover typed does not allow the terms chosen.                        | Choose terms the turnover allows.                                                                                                             |
| "Set up a location first: the opening balance posts at one."                                                               | A bank account's opening balance has no location to post at.               | Do step 4 first.                                                                                                                              |
| "An account with this IFSC and number is already in the books."                                                            | The bank account exists.                                                   | Open the existing account.                                                                                                                    |
| "Until a bank is chosen here or on a row inside it, it can't take payments."                                               | A payment method has no bank.                                              | Choose one under **Pays into (required)**.                                                                                                    |
| A row reads "In use: format locked"                                                                                        | The series has issued a number, so its format is fixed.                    | Keep the format.                                                                                                                              |
| "Only the Administrator role can change number formats and opening numbers."                                               | As it says.                                                                | Ask the Administrator.                                                                                                                        |
| A row in opening stock reads **Unknown SKU**                                                                               | No product has that SKU.                                                   | Add the product, or correct the SKU in the sheet.                                                                                             |
| A row in opening stock reads **Already has stock**                                                                         | The SKU already has stock or stock movements. Opening stock is given once. | Leave it out. Correct its quantity with a stock count or an adjustment.                                                                       |
| "You can see the switches; changing them needs the Edit company permission."                                               | **Settings › Features** is read only for you.                              | Ask the Administrator.                                                                                                                        |

## Behind this guide

- [Accounts templates](../accounts/accounts-templates.md): what the kind of business installs, the feature switches and the rule sets.
- [GST returns](../accounts/gst-returns.md#which-gstin-a-location-belongs-to): which registration a location falls under and which returns a GSTIN files.
- [Locations](../admin/locations.md): what a location is, the Settings › Locations screens and the default stock location.
- [Bank accounts](../accounts/banks.md) and [Cash](../accounts/cash.md): accounts, opening balances and cash boxes.
- [Payment methods](../accounts/payment-methods.md): kinds, rows inside rows, banks and charges.
- [Document numbering](../admin/document-numbering.md): formats, opening numbers and the question before the first document.
- [Purchases and stock](../admin/purchases-and-stock.md#opening-stock): opening stock and how it ties to the books.
- [Fixed assets](../accounts/fixed-assets.md#assets-the-books-start-with): assets bought before the books start.
- [Worklist](../admin/worklist.md): the setup rows and who sees them.
- [Users, roles and the audit trail](../admin/users-roles-and-audit.md): locations, roles and permissions.
