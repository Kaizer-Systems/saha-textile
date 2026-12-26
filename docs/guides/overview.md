---
title: Guides for people who use the admin
description: What the task guides cover, how to read one, the roles the admin starts with, and which guides each role needs.
status: implemented
audience: [beginner, operator]
last_verified: '2026-12-26'
search_keywords: guides how to user guide task roles administrator staff store manager accountant auditor counter staff godown packing purchases content marketing customer support permissions locations works here can only look worklist access denied
source_of_truth:
    - packages/adapters-db-mongo/src/seed/system-roles.ts
    - packages/adapters-db-mongo/src/seed/starting-roles.ts
    - packages/contracts/src/permission.ts
    - apps/admin/src/app/core/admin-roles/permission-modules.ts
    - apps/admin/src/app/core/guards/permission.guard.ts
    - apps/admin/src/app/shared/data/menu.ts
    - apps/admin/public/assets/i18n/en.json
---

# Guides for people who use the admin

The guides are task pages for the people who run the shop from the admin: the till, the godown, the purchase desk, the catalogue and the books. Each guide takes one job from start to finish. It names the menu path and the buttons as the screen shows them, says what the software does at each step, and explains what a refusal means and what to do about it.

No guide asks you to know how the software is built. The reference pages a guide rests on are linked at its end, under **Behind this guide**, for a reader who wants the rules in full.

## The guides

### Selling and orders

| Guide                                                                                                     | What it answers                                                                                                  |
| --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| [Sell at the counter](./sell-at-the-counter.md)                                                           | How to bill a customer in the shop, take cash, UPI or card, print the invoice and handle an exchange             |
| [Take an order for a customer](./take-an-order-for-a-customer.md)                                         | How to place an order on a customer's behalf, send a payment request and record money that arrives               |
| [Pack, invoice and ship an order](./pack-invoice-and-ship-an-order.md)                                    | How to take a paid order to Delivered: check the pieces, make the tax invoice, send the parcel                   |
| [Returns, refunds and credit notes](./returns-refunds-and-credit-notes.md)                                | How to take goods back, issue the credit note, give the money back and cancel an order                           |
| [Answer customers in the Inbox, reviews and questions](./answer-customers-inbox-reviews-and-questions.md) | How to answer customers' mail, approve or reject reviews, and answer the questions asked on a product page       |
| [Customers and business accounts](./customers-and-business-accounts.md)                                   | How to look after a customer or a business on account: credit, hold, payments, statements, wallet and gift cards |

### Stock and purchases

| Guide                                                                                   | What it answers                                                                             |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| [Receive a purchase and pay the supplier](./receive-a-purchase-and-pay-the-supplier.md) | How to order goods, enter the supplier's bill, post it to stock, pay it and send goods back |
| [Count and move stock](./count-and-move-stock.md)                                       | How to count the shelves, adjust or hold pieces, and move stock between locations           |

### Catalogue and shop front

| Guide                                                                                 | What it answers                                                                                |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| [Add a product and put it on sale](./add-a-product-and-put-it-on-sale.md)             | How to create a product, pass the Go Live checks and take it off the shop again                |
| [Run a sale event](./run-a-sale-event.md)                                             | How to set up a sale or a launch, publish it, change or end it early and read its results      |
| [Change the home page with Page Builder](./change-the-home-page-with-page-builder.md) | How to make a layout of the home page, preview it, put it live or schedule it, and put it back |

### Accounts and tax

| Guide                                                             | What it answers                                                                              |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| [Month end for the accountant](./month-end-for-the-accountant.md) | How to bring a month of the books to a close, in order, then close it for staff and lock it  |
| [GST returns step by step](./gst-returns-step-by-step.md)         | How to prepare GSTR-1 and GSTR-3B, check input credit and enter the ARN that locks the month |
| [Close the financial year](./close-the-financial-year.md)         | How to work through the year's checks, post the closing entries and close and lock the year  |

### People, access and payroll

| Guide                                                                               | What it answers                                                                                 |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| [Add a person and set what they may do](./add-a-person-and-set-what-they-may-do.md) | How to invite someone, choose their role and locations, change a role and read what was changed |
| [Run a month's payroll](./run-a-months-payroll.md)                                  | How to take a month from its attendance to paid salaries and filed returns                      |

### Setting up

| Guide                                       | What it answers                                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| [Set up a new shop](./set-up-a-new-shop.md) | How to take a fresh system to its first sale, in order, and finish the software's own setup list |

## How to read a guide

Every guide has the same parts, in the same order:

| Part                                 | What it tells you                                                                                                       |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| **Who does this and what they need** | The roles that usually do the job, and each permission a step needs: in the words of the Roles screen, and by its code. |
| The steps                            | Numbered, with menu paths written as **Menu › Page** and button and field names in bold, exactly as on screen.          |
| What the software does               | What is saved, numbered, moved in stock or entered in the books when you press the button.                              |
| **When something is refused**        | The sentence the screen shows, what it means, and what to do.                                                           |
| **Behind this guide**                | Links to the reference pages.                                                                                           |

Words on screen are quoted in English. The admin shows the same screens in Bengali when its language is switched.

## What decides what you can do

Three things decide whether a button is there for you and whether it works.

1. **Your permissions.** Each role is a set of permissions, and a person can be given extra permissions on top of their role. A menu entry shows only to people who may open its page. Opening a page without its permission shows **Access Denied**. The software checks the permission again when you press a button, so a button never does more than your permissions allow.
2. **Your locations.** A person **works at** some locations and **can only look** at others. Orders, stock, cash and purchases can be changed only at a location you work at. At a location you can only look at, the figures are shown and the buttons are off. The Administrator, and anyone set to work at every location, acts everywhere.
3. **The state of the record.** A posted purchase entry is locked, a shipped order cannot be cancelled, a month that is locked takes no entries. The screen says which rule stopped a step.

Roles are kept in **Users › Roles**, and a person's role, extra permissions and locations on their page in **Users › All Users**.

## The roles the admin starts with

Two roles are part of the system and cannot be edited or deleted.

| Role              | What it holds                                                                                                                                                                                                                                        |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Administrator** | Every permission. It stays complete as the software gains permissions. Some steps are kept for this role by name: cancelling an issued credit note, changing who may do each purchase step, and approving a write-off of money owed after a dispute. |
| **Staff**         | Marking their own attendance and asking for leave (**Payroll › My attendance**). A shop-floor sign-in with this role alone opens nothing else; any other access comes from a second role.                                                            |

Eight more roles are created when the system is set up. They are ordinary roles: the Administrator may rename, change or delete any of them, and make others.

| Role                      | What it is for                                                                                                                                                               | What it leaves out                                                                                                                                                                              |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Store manager**         | Runs a shop day to day: orders, stock, purchases, customers and the shop front, at their locations.                                                                          | The books and payroll, users and roles, company settings, cost and stock value, publishing an event, putting a Page Builder page live, an order over a credit limit, voiding a posted purchase. |
| **Accountant**            | The books, GST, cash, payroll and money reports, with orders, stock and purchases to read. Posts purchases and records payments.                                             | Closing and locking months, approving payroll and approving GST returns, which are given separately.                                                                                            |
| **Auditor**               | Reads the books, payroll, cash, stock, purchases, orders and the audit trail, and changes nothing. Meant for an outside chartered accountant, set to look at every location. | Every change.                                                                                                                                                                                   |
| **Counter staff**         | Sells at the counter and takes orders: customers, payments and their own cash sheet.                                                                                         | Giving money back, the tax invoice of a shipped order, parcels.                                                                                                                                 |
| **Godown and packing**    | Checks pieces for orders, makes parcels and e-way bills, checks goods in, counts stock and moves it between locations.                                                       | Costs, the tax invoice, approving write-offs.                                                                                                                                                   |
| **Purchases**             | Suppliers, purchase orders, purchase entry drafts and returns to suppliers.                                                                                                  | Costs, posting to stock, payments.                                                                                                                                                              |
| **Content and marketing** | Products, photos, blog and launches; builds shop pages for someone else to put live.                                                                                         | Prices, putting products live, changing coupons, publishing.                                                                                                                                    |
| **Customer support**      | Answers shoppers: orders and notes on them, payment links, customers, reviews, questions and the Inbox. Starts returns.                                                      | Creating orders, recording payments, refunds.                                                                                                                                                   |

## Which guides each role needs

| Guide                                                                                                     | Administrator | Store manager | Accountant | Counter staff | Godown and packing | Purchases | Content and marketing | Customer support |
| --------------------------------------------------------------------------------------------------------- | ------------- | ------------- | ---------- | ------------- | ------------------ | --------- | --------------------- | ---------------- |
| [Sell at the counter](./sell-at-the-counter.md)                                                           | Yes           | Yes           |            | Yes           |                    |           |                       |                  |
| [Take an order for a customer](./take-an-order-for-a-customer.md)                                         | Yes           | Yes           |            | Yes           |                    |           |                       | Part             |
| [Pack, invoice and ship an order](./pack-invoice-and-ship-an-order.md)                                    | Yes           | Yes           |            |               | Part               |           |                       |                  |
| [Returns, refunds and credit notes](./returns-refunds-and-credit-notes.md)                                | Yes           | Part          | Part       | Part          | Part               |           |                       | Part             |
| [Answer customers in the Inbox, reviews and questions](./answer-customers-inbox-reviews-and-questions.md) | Yes           | Yes           |            |               |                    |           | Part                  | Part             |
| [Customers and business accounts](./customers-and-business-accounts.md)                                   | Yes           | Part          | Part       | Part          |                    |           |                       | Part             |
| [Receive a purchase and pay the supplier](./receive-a-purchase-and-pay-the-supplier.md)                   | Yes           | Yes           | Part       |               | Part               | Part      |                       |                  |
| [Count and move stock](./count-and-move-stock.md)                                                         | Yes           | Yes           |            | Part          | Part               |           |                       |                  |
| [Add a product and put it on sale](./add-a-product-and-put-it-on-sale.md)                                 | Yes           | Yes           |            |               |                    |           | Part                  |                  |
| [Run a sale event](./run-a-sale-event.md)                                                                 | Yes           | Part          |            |               |                    |           | Part                  |                  |
| [Change the home page with Page Builder](./change-the-home-page-with-page-builder.md)                     | Yes           | Part          |            |               |                    |           | Part                  |                  |
| [Month end for the accountant](./month-end-for-the-accountant.md)                                         | Yes           |               | Part       |               |                    |           |                       |                  |
| [GST returns step by step](./gst-returns-step-by-step.md)                                                 | Yes           |               | Part       |               |                    |           |                       |                  |
| [Close the financial year](./close-the-financial-year.md)                                                 | Yes           |               | Part       |               |                    |           |                       |                  |
| [Add a person and set what they may do](./add-a-person-and-set-what-they-may-do.md)                       | Yes           |               |            |               |                    |           |                       |                  |
| [Run a month's payroll](./run-a-months-payroll.md)                                                        | Yes           | Part          | Part       |               |                    |           |                       |                  |
| [Set up a new shop](./set-up-a-new-shop.md)                                                               | Yes           |               |            |               |                    |           |                       |                  |

"Part" means the role holds some of the guide's steps and hands the others on. Each guide's first table says which step needs which permission:

- **Take an order**: Customer support sends payment requests and adds the invoice address, and does not create the order.
- **Pack, invoice and ship**: Godown and packing checks the pieces and sends the parcel; a Store manager makes the tax invoice.
- **Returns**: Counter staff and Customer support start and check a return; an Accountant issues the credit note; a Store manager gives the money back. Godown and packing makes the credit note's draft for a parcel that came back.
- **Answer customers**: Customer support answers mail, reviews and questions and does not delete a question; Content and marketing handles reviews and questions, not the Inbox.
- **Customers and business accounts**: Counter staff add and edit customers and record payments; Customer support reads customers and businesses and edits customers; an Accountant records payments and set-offs. A Store manager does the rest, except deleting a customer, allowing an order over the credit limit, set-offs and promotional gift cards.
- **Receive a purchase**: Purchases makes the draft; Godown and packing counts the goods; an Accountant posts and pays.
- **Count and move stock**: Counter staff asks other locations for stock; Godown and packing counts, adjusts and moves it, and its write-offs wait for approval.
- **Add a product**: Content and marketing prepares the product; a Store manager prices it and puts it live.
- **Month end**, **GST returns** and **Close the financial year**: an Accountant prepares and posts; closing and locking a month or a year, and approving a GST return, are given separately.
- **Payroll**: a Store manager keeps the attendance of their locations; an Accountant prepares, posts and pays the run; approving it is given separately.
- **Sale event** and **Page Builder**: a Store manager or Content and marketing builds the draft; publishing an event and putting a page live stay with the Administrator until they are given to someone.

The Auditor role reads the screens of the books, payroll, cash, stock, purchases and orders, and performs none of these steps. The Staff role uses none of them.

## Screens every guide relies on

| Screen                                     | What it is                                                                                                                            |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Dashboard**                              | The first page after signing in. Each tile shows only to people who hold its permission.                                              |
| **Worklist**                               | What is waiting on you: approvals, requests and records that need a step. Each row shows only to the people who may act on it.        |
| The location shown in the header           | The location you are working at. **All locations** shows every location you can see together.                                         |
| **What this changes**                      | The list a pop-up shows before a step that cannot be taken back: the documents, the stock and the books it will touch. Read it first. |
| **History**, **Activity** and the edit log | Who did what and when, on an order, a purchase entry, a credit note or a transfer. Nothing in the admin can change these.             |

## Where to go next

- [Admin overview](../admin/overview.md): the admin's menu and the page that owns each area.
- [Users, roles and audit](../admin/users-roles-and-audit.md): roles, permissions, extra permissions, locations and the audit trail.
- [Locations](../admin/locations.md): locations, working at one or only looking at it, and the location shown in the header.
- [Worklist](../admin/worklist.md): what the Worklist lists and for whom.
- [Business flows](../business-flows/overview.mdx): how an order travels from the shop to the buyer.
- [Glossary](../reference/glossary.md): the words the guides use, such as stock-out note, credit note and held stock, each with the page that explains it.
