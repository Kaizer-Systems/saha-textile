---
title: Customers
wide: true
description: The customer list and recycle bin, the customer page with its addresses, orders, wallet and activation, the Customer Ledger and the gift cards — how staff look after shop customers.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/admin/src/app/features/customer
    - apps/admin/src/app/features/customer-ledger
    - apps/admin/src/app/features/gift-cards
    - apps/admin/src/app/core/admin-customers
    - apps/api/src/admin/admin-customers.controller.ts
    - apps/api/src/admin/admin-customers.service.ts
    - apps/api/src/admin/customer-lifecycle.service.ts
    - apps/api/src/storefront/contact-change-warnings.ts
    - apps/api/src/addresses/address-book.service.ts
    - packages/contracts/src/address-book.ts
    - packages/contracts/src/admin-customer.ts
    - packages/contracts/src/customer.ts
---

# Customers

Customers are the people who shop on the storefront. **Customers** in the sidebar holds the customer list (**All Customers**), **Add Customer**, the **Customer Ledger** and **Gift cards**. Back-office staff are a separate population, managed under [Users, roles and the audit trail](./users-roles-and-audit); businesses that buy on account are under [Businesses and zones](./businesses-and-zones). This page is for staff who look after customers and for developers who change the screens or their API.

## Screens and routes

| Screen              | Route                | Permission                                     |
| ------------------- | -------------------- | ---------------------------------------------- |
| **All Customers**   | `/customer`          | `customer.index`                               |
| **Add Customer**    | `/customer/create`   | `customer.create`                              |
| Customer page       | `/customer/edit/:id` | `customer.update`                              |
| **Customer Ledger** | `/customer-ledger`   | `customer.index`                               |
| **Gift cards**      | `/gift-cards`        | `customer.index`                               |
| A gift card's page  | `/gift-cards/:id`    | `customer.index`, and as below for its actions |

## All Customers

The table lists **Name**, **Email**, **Phone**, **Created At** and **Status**. The search box looks for words in the name, email and phone: every word must appear in at least one of them. The page size defaults to 30 rows.

A **Live customers** and **Deleted** filter switches the population. **Deleted** is the recycle bin and shows only to someone with `customer.restore`. Switching starts on the first page and keeps the search words.

Row actions:

- **Edit** (`customer.update`) opens the customer page. A deleted customer has no edit page; restore comes first.
- **Delete** (`customer.destroy`) moves the customer to **Deleted**. The customer is signed out everywhere, their sign-in links and codes are revoked, and their Google and Facebook links are released. The row is kept with status `deleted`, which frees the email and phone for reuse. A customer with money in their wallet (`customer_wallet_has_money`), or with orders that aren't finished or still have money of theirs held or to go back (`customer_orders_open`, with the order numbers), isn't deleted: settle those first. A business account's orders don't count, whoever placed them.
- **Restore** (`customer.restore`, with a confirmation) returns a deleted customer to the status they had before. The API refuses when another customer uses the email or phone (`customer_restore_email_taken`, `customer_restore_phone_taken`); the toast says which one, in the admin's language.

A customer has one of five statuses: `active`, `pending`, `disabled`, `locked` or `deleted`. The edit form offers the first four.

## Add Customer and the customer page

The form is one page for a new customer. A saved customer's page has tabs: **Details**, **Addresses**, **Orders**, **Offers**, and **Login and security**, which appears only for a customer who [never finished signing up](#finished-signing-up).

**Details** holds:

| Field          | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Name**       | Required. Typed text is title-cased.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **Email**      | Required, a valid email.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **Phone**      | Required. A country code picker (default 91) and a number, typed or pasted with spaces, a + or Bengali digits; a number with its own + keeps its own code. It is saved as the number read from it, without the 0 dialled at home where the country has one. One that can't be read is refused at the box (`phone_number_is_invalid`). The picker leaves out the [countries we don't offer](./countries-not-offered.md); a saved customer keeps their own code, also while the countries can't be read. |
| **Status**     | On a saved customer only: **Pending**, **Active**, **Disabled** or **Locked**. A new customer is always saved as **Pending**. **Active** is only for a customer who [finished signing up](#finished-signing-up).                                                                                                                                                                                                                                                                                       |
| **Activation** | On a new customer only: email, SMS and WhatsApp switches. At least one must be on, and each needs the matching email or phone.                                                                                                                                                                                                                                                                                                                                                                         |

A customer made here has no password. The API saves the account and a one-time activation link for each chosen channel together, then sends the links through the notification port (`customer_activation` template). A link whose sending a stopped server left behind goes within a minute or two. Each channel has a link of its own, usable once and for 48 hours. The customer activates the account from any one of them, which marks only the email or the phone it came to as verified and ends the others. A link works only while the account still holds the email or phone it was sent to, and never on an account that is switched off or locked.

### Finished signing up

Only the customer can finish their sign-up: by registering on the shop (with a password, Google or Facebook, on the sign-up page or from checkout), or by opening their activation link and accepting the terms. The account keeps that moment (`activatedAt`), written in the same step. Staff can't write it.

- **Active** is refused for an account without that moment, whether it is **Pending**, **Disabled** or **Locked** (`customer_activation_needed`). An account that is active always counts as finished. An account from before 2 January 2027 got its moment from a [release step](/deployment/release-steps).
- When staff pick **Active** for such a customer, the page reads the customer again. If they still haven't finished, the **Status** box goes back to what it was and a pop-up offers **Send a new link**, by email, by SMS or both, to the email and phone saved on the account.
- A new link sets the account to **Pending** and ends the older links, in one step. If somebody else changed a **Disabled** or **Locked** account since the page read it, no link goes and the account stays as it is (`stale_revision`). What is typed on the form and not saved stays.
- Setting an account to **Disabled** or **Locked** ends every link its customer still holds (activation, a new password, "verify your email"), in the same step.
- A customer who finished can be set to any status, and back to **Active**. A new activation link is refused for them (`customer_already_active`, or `customer_signed_up_before` when the account isn't active).

The email and the phone are the customer's sign-in names, so changing either on a saved customer has an audit record of its own. **Save** writes the whole form in one step, or none of it. When it carries a new email or phone, the new value is marked unverified, the customer is signed out everywhere, unused links and open codes stop working, and an audit record names the staff member, the old value and the new one. The "a change was requested on your account" message goes to the details held before: a new email warns the old email only, and a new phone warns the old phone and the old email. It shows only part of the new value. Offers to the changed channel stop. The same phone written another way (other spacing, or the 0 dialled at home) is no change. Another customer already holding the value is refused (`customer_identifier_taken`), and the rest of the form is not saved.

The form is saved from the customer as it read them. If somebody else has saved that customer since, **Save**, and the address popup's **Save address** on an address saved before, answer "Someone else saved this first. Reload to see their changes." and write nothing, so a phone or a street they corrected isn't put back; what was typed stays on the form. Signing in by the customer is no such change.

**Addresses** lists each saved address as a card with its name, one-line address, postal code, phone and a **Default** badge. **Add address** and each card's pencil open the address popup: a name for the address, the shop's address form (the country sets the state list, the phone code and what the postal code is called) and **Use as the default delivery address**. A refused address keeps the popup open and says why under each wrong box, until that box is changed. Saves go to `POST` and `PUT /admin/customers/:customerId/address-book[/:addressId]`, which check the address against the country data. An address in a [country we don't offer](./countries-not-offered.md) opens with its country, and is saved, or made the default, only once an offered one is picked. The round button on a card makes that address the default: it calls `PATCH /admin/customers/:customerId/addresses/:addressId` with `isDefault`; the API lays that over the saved address and checks the whole address again, so an address saved without a country code or a mobile is refused until it is corrected in the popup. Deleting an address calls `DELETE /admin/customers/:customerId/addresses/:addressId`. On an unsaved customer, addresses wait on the page and go with the customer in the one save: `POST /admin/customers` takes them (`addresses`), checks each as above, and saves the customer with all of them or nothing. Each address leaves its own line in the edit log. A refused address says on its card which box is wrong and why, and its pencil opens the popup with the reason under each of those boxes. A refused name, email or phone says it under its box. What was typed stays on the form. The addresses of an unsaved customer are shown only to staff with `customer.update`, which the save asks for.

**Orders** lists the customer's orders (**Order**, **Date**, **Status**, **Total**), newest first, with search and paging. The search finds part of the order number, of the id or of the status's name, and runs in the database (`OrderRepository.listByUser`), so the total and the pages cover every order the customer has.

Orders keep the customer's name as it was when they were placed. Renaming the customer, here or in the shop account, adds the new name and each of its words to their orders' search words in the same step as the save, so the admin orders list finds them by the old name or the new one, and neither is saved without the other.

**Offers** shows the customer's offers by email and by SMS. Each channel shows **On** or **Off**, the address, and since when and how (for example "since 23 Dec 2026, at sign-up"). The shared history follows, newest first: **When**, **Channel**, **Change**, **Where**, **Wording shown** (the exact words with their date) and **By**. The history can't be edited or deleted. The tab reads `GET /admin/customers/:customerId/offers` (`customer.index`).

Staff with `customer.update` see **Stop at the customer's request** on a channel that is on. The dialog ticks which offers to stop (one that is off can't be ticked), asks how the customer asked (**Phone call**, **Email**, **In a store**, **Letter**) and takes an optional note. **Stop offers** saves one history row with the staff member's name (`POST /admin/customers/:customerId/offers/stop`). Staff never turn offers on: only the customer can. The rules are in [Marketing consent](/business-flows/marketing-consent).

**Login and security** lets staff send the activation again, choosing the channels. It calls `POST /admin/customers/:customerId/activation/resend`, as the pop-up does, which makes a fresh link for each channel chosen, ends the links sent before and sets a **Disabled** or **Locked** account to **Pending**. One press sends one message on each channel, and a server that stops in between leaves it for another to send. The form does not carry over the channels of an earlier send, so it asks each time.

Under the customer's page are up to three cards. The first shows money held for the customer, order by order, only while some is held, and gives it back from there. The other two are read only: the wallet, and, only while something is owed, what the customer still owes after a lost PayPal dispute. The rules of those two are in [Customer wallet, refund rules and payment disputes](/business-flows/wallet-and-disputes).

## Customer Ledger

**Customer Ledger** has a **Select Consumer** picker and, once one is chosen, an **Orders** table for that customer: **Order Number**, **Amount**, **Status** and **Created At**, with a date range (both days whole, in India's time) and search. It reads `GET /admin/customers/:customerId/orders`. The picker opens with the first 100 customers, and what is typed in it is looked for among all of them on the server.

## Gift cards

**Gift cards** lists the shop's sold and promotional gift cards. Four tiles show the money outstanding, the cards expiring in 30 days, what lapsed this year and what sold this month. Status filters carry their counts, codes are masked, and **Export** saves the list. **Issue a promotional card** needs the **Issue promotional gift cards** permission (`gift_card.promo`).

A card's page shows the card with its masked code and its last day, its dated lots with why each one ends when it does, and its statement with the vouchers. Its actions are **Resend to holder**, **Block** with a reason (both `customer.update`) and **Refund to buyer** (`refund.action`; a bought card nobody has added yet, within 7 days of being sent).

The same list is the **Sold cards** tab of Products › Gift card. The rules, the books and the API are in [Gift cards](/business-flows/gift-cards).

## API

All routes are under `/admin/customers` and carry `@RequirePermissions`.

| Method and path                                       | Permission         | Purpose                                                                                                                                    |
| ----------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /admin/customers`                                | `customer.index`   | Live directory (`page`, `pageSize` up to the maximum, `q`, `status`, `sort` by `displayName` or `createdAt`). `status=deleted` is refused. |
| `GET /admin/customers/deleted`                        | `customer.restore` | The recycle bin.                                                                                                                           |
| `POST /admin/customers`                               | `customer.create`  | Create without a password, with any addresses typed (they ask for `customer.update` too), and send the activation.                         |
| `GET /admin/customers/:customerId`                    | `customer.index`   | One customer.                                                                                                                              |
| `GET /admin/customers/:customerId/orders`             | `customer.index`   | The customer's orders (`page`, `pageSize`, `q`, `startDate`, `endDate`).                                                                   |
| `PATCH /admin/customers/:customerId`                  | `customer.update`  | Name, status, and a new email or phone, which is audited, ends sessions and warns the old details. One step.                               |
| `DELETE /admin/customers/:customerId`                 | `customer.destroy` | Soft delete, audited.                                                                                                                      |
| `POST /admin/customers/:customerId/restore`           | `customer.restore` | Restore, audited.                                                                                                                          |
| `POST /admin/customers/:customerId/activation/resend` | `customer.update`  | New activation links for a customer who never finished signing up; the account waits for them again.                                       |
| `GET /admin/customers/:customerId/offers`             | `customer.index`   | The two offer switches and their history (`page`, `pageSize` up to 100).                                                                   |
| `POST /admin/customers/:customerId/offers/stop`       | `customer.update`  | Stop offers at the customer's request (`channels`, `how`, optional `note`, `requestKey`).                                                  |
| `POST`, `PUT …/address-book[/:addressId]`             | `customer.update`  | Add or replace a saved address, checked against the country data (`SavedAddressWrite`).                                                    |
| `POST`, `PATCH`, `DELETE …/addresses[/:addressId]`    | `customer.update`  | Add (`SavedAddressWrite`), change some fields (`SavedAddressPatch`, the whole address checked again) or remove a saved address.            |

Requests and answers are the zod schemas in `packages/contracts/src/admin-customer.ts` and `customer.ts`. Customers are stored in the `customers` collection. A deleted customer keeps status `deleted`; reports and exports leave deleted customers out unless they ask for them.

## Limitations

- **Customer Ledger** is a read-only list of one customer's orders. Its wallet block (**Points Balance**, an amount box, **Add** and **Withdraw**) loads no balance, and the buttons only clear the amount box; they call no endpoint.
- The customer list has no status filter besides live and deleted.
- Customer contacts (`contacts` on the customer) are reserved and stay empty.
