---
title: Email templates for MSG91
description: The 30 HTML email templates registered with MSG91, their names and look, the rules each must pass, how the registrable HTML is built and filled, and what a template needs to be sent.
status: scaffolded
audience: [backend, operator]
last_verified: '2026-12-26'
source_of_truth:
    - packages/email-templates/src/templates.mjs
    - packages/email-templates/src/layout.mjs
    - packages/email-templates/src/check.mjs
    - packages/email-templates/src/register.mjs
    - packages/email-templates/src/build.mjs
    - packages/email-templates/values/production.json
    - packages/email-templates/test/templates.test.mjs
    - packages/email-templates/test/build.test.mjs
    - apps/api/src/admin-orders/order-notices.service.ts
    - packages/adapters-notifications-msg91/src/tools/email.tool.ts
    - packages/adapters-notifications-msg91/src/attachments.ts
    - packages/adapters-notifications-msg91/src/tools/sms-flow.tool.ts
    - apps/api/src/auth/account-links.ts
    - apps/api/src/common/shop-link.ts
    - apps/api/src/storefront/contact-change.service.ts
    - apps/api/src/catalog/content.service.ts
    - apps/api/src/events/event-messenger.ts
    - apps/api/src/admin-orders/payment-requests.service.ts
    - apps/api/src/admin-orders/payment-link-email.ts
    - apps/api/src/admin-orders/credit-reminders.service.ts
    - packages/core-domain/src/catalog/stock-alerts.ts
---

# Email templates for MSG91

`packages/email-templates` holds the shop's 30 email templates, in four groups:

| Group     | Templates                                                                                                                                                                                                                                                                  |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Account   | `otp_register`, `otp_login`, `otp_step_up`, `otp_change_contact`, `contact_change_requested`, `customer_activation`, `password_reset`, `verify_email`, `admin_invite`                                                                                                      |
| Orders    | `order_confirmed`, `order_payment_link`, `order_extra_delivery`, `payment_not_completed`, `order_on_backorder`, `order_refunded_sold_out`, `order_shipped`, `order_delivered`, `order_cancelled`, `refund_processed`, `tax_invoice`, `payment_reminder`, `payment_receipt` |
| Shop      | `product_question_answered`, `back_in_stock`, `gift_card_received`, `gift_card_to_give`, `gift_card_reminder`                                                                                                                                                              |
| Marketing | `shop_event_announcement`, `newsletter_issue`, `newsletter_confirm` (transactional: a guest's confirm link)                                                                                                                                                                |

The three gift card templates are described in [Gift cards](/business-flows/gift-cards#issuing-and-sending); the card always goes by email, and `gift_card_received` and `gift_card_reminder` also go by SMS, to a mobile in any country, when their SMS rows hold an MSG91 template ID. `order_payment_link` and `payment_receipt` serve admin orders; `order_extra_delivery` is the template for a split shipment's extra delivery charge. In the messages that list an order's items, `quantity` is a number of pieces, or a length of cloth with its unit ("2.3 m") beside the price for one metre. `order_confirmed` has a `business_line` variable, empty for a personal order, that shows a "Business" row for an order bought as a business. Which messages go out on each order step is listed in [Admin ordering, zones and payments](/business-flows/admin-ordering-and-zones#customer-messages).

## Registered names

Each template is registered with MSG91 as `saha_textile_email_<name>` (for example `saha_textile_email_otp_login`; `registeredName` in `register.mjs`), which is also its MSG91 id. Each part of the name has a reason:

- **The brand comes first.** MSG91 template IDs are unique across all its customers, so a name without the brand can collide with another customer's.
- **It says `email`.** An email template never shares a name with an SMS template; SMS templates are added to MSG91 under their own names after their DLT approval.
- **It has no version suffix.** A change is saved in MSG91 as an edit of the same template, which MSG91 approves again, so a change made in development never reaches customers before that.

The registered name is stored on the template's email row in the notification templates collection (see [Sending](#sending)).

## Links come from the server

Every button that opens a page for one person or one order takes its whole address from a variable the server fills, such as `{{order_url}}`, `{{pay_url}}` or `{{add_url}}`, built from the deployment's own `SHOP_ORIGIN` or `ADMIN_ORIGIN`. An email sent from staging therefore opens staging, and every flow can be tested there. The four account emails:

| Template              | Button variable    | Page                                                                                    | Sent by                                                           |
| --------------------- | ------------------ | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `customer_activation` | `{{activate_url}}` | the shop's `/auth/activate?token=…`                                                     | `AdminCustomersService` (a customer staff created), every channel |
| `password_reset`      | `{{reset_url}}`    | `/auth/update-password?token=…` on the shop, or on the admin for a staff member's reset | `AuthService.issueResetToken`                                     |
| `verify_email`        | `{{verify_url}}`   | the shop's `/auth/verify-email?token=…`                                                 | `AuthService.issueEmailVerification`                              |
| `admin_invite`        | `{{invite_url}}`   | the admin's `/auth/accept-invite?token=…`                                               | `AdminInviteService.create`                                       |

`accountLink` (`apps/api/src/auth/account-links.ts`) builds each one. Each sender also sends `token` on its own, for a registered template version that builds the link from the token. The shop's `/auth/verify-email` page has no screen of its own: it sends the token and lands on the home page with a toast. `customer_activation` also sends `name`, the first word of the customer's display name (`greetingName`), for the email's `Welcome, {{name}}`.

## What each sender fills

Each sender fills the variables its registered template reads (the list in each template's `variables`, as registered with MSG91):

| Template                    | Variables                                                                                                                                                                                                                                                                           | Sent by                                                                   |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `product_question_answered` | `product_name`, `question` (as asked), `product_url` (the product page)                                                                                                                                                                                                             | `ContentService.answer`                                                   |
| `shop_event_announcement`   | `title`, `message` as plain words (the editor's markup taken out), `when_line` (`25–30 Nov 2026`, `Until 30 Nov 2026`, `From 25 Nov 2026`), `link` as a whole address                                                                                                               | `EventMessenger`, under the message key of the event's kind (below)       |
| `order_payment_link`        | `name`, `order_number`, `total`, `pay_url`, `valid_until`, `items`, `pays_by` (`card, UPI or net banking`, or `PayPal balance or card`), and the money rows (below): `subtotal`, `discount`, `shipping`, `extra_delivery`, `order_total`, `paid`, `left_later`, `to_pay`, `is_part` | `PaymentRequestsService.sendMessage`                                      |
| `back_in_stock`             | `product_name`, `image` (the variant's own photo, else the product's main one, as its email picture), `product_url`                                                                                                                                                                 | `deliverStockAlerts` (worker job `stock-alerts`)                          |
| `payment_reminder`          | `name`, `invoice_number`, `invoice_date`, `order_number`, `amount`, `due_date`, `days`, `is_due_today`, `is_overdue`, `pay_url` (below), with the invoice PDF attached                                                                                                              | `CreditRemindersService.send` (the timed round and "Send a reminder now") |
| `tax_invoice`               | `order_number`, `invoice_number`, `invoice_date`, `order_url`, `several_invoices`, `is_unpaid`, `amount`, `credit_days`, `due_date`, `pay_url` (below), with the invoice PDF attached                                                                                               | `CreditRemindersService.sendInvoice` ("Send tax invoice")                 |

- **Links.** `shopLink` (`apps/api/src/common/shop-link.ts`) builds every shop page link these send from the deployment's own `SHOP_ORIGIN`, as the order and account links are: `https://sahatextile.com/bn/product/red-saree`. A sale or launch link and a back-in-stock link open in the customer's language; the answer email opens the product in English, because a question does not keep the asker's language.
- **Days.** `istDayRange` (core `catalog/ist-time.ts`) writes the days in India time, naming the month and year once, in the customer's language; an end at midnight names the day it closes: Bengali month names with English digits, and `পর্যন্ত` / `থেকে` for until and from.
- **Pictures.** The back-in-stock picture is the photo's largest email picture (a JPEG kept for good, so an email already sent keeps it), else its card picture, else none.
- **Which message a sale or launch goes as.** Settings › Notification settings keeps the sale and the new-collection announcements as two messages, each with its own SMS row, and both email rows name `saha_textile_email_shop_event_announcement`. `EventMessenger` sends the key of the event's kind (`EVENT_TEMPLATE_KEYS`): a sale as `sale_announcement`, a launch as `new_launch_announcement`. `shop_event_announcement` is a template name only: no message row is keyed by it. Both keys belong to the one `sale_launch_announcement` row on Settings › Communications and send from the marketing address. Event kinds are only `sale` and `launch`; a new kind cannot be added without choosing its message there.
- **First names.** `customer_activation` and `order_payment_link` greet by the first word of the stored name (`greetingName`, core `communications/greeting-name.ts`); `payment_receipt` keeps the whole name or business name, and `gift_card_reminder` the holder's name.
- **The staff invitation's role.** `admin_invite` sends `role` as the name of the role the invitation gives, as the admin shows it, in English like the email, so it reads "join the Saha Textile team as Store manager". It also sends `staff_id` when the invitation carries a staff ID; the template does not print it, and the acceptance page shows the ID.
- **A product deleted since the question** gets no answer email: there is no page to read the answer on.
- **Kept as issued.** Each email keeps the names, words, amounts and links of its send; renaming a product or editing an event later never changes an email already sent.
- **`unsubscribe_url` is the person's own stop link.** `EventMessenger` fills it per person with a signed link to the shop's `/offers?stop=…` page (email offers only picked), and sends the sale and launch email only to people whose own email offers switch is on, read from `marketingConsents`.
- **`newsletter_confirm`** is transactional and goes from the newsletter sender. `NewsletterService` sends it to a guest who joins the newsletter, with `confirm_url` (their own link to `/offers?confirm=…`, good for 7 days) and `has_welcome_coupon` (true while a welcome coupon is offered; the line names no code or amount). Its email row comes from first-run setup, or from data migrations `0033-newsletter-confirm-template` and `0034-newsletter-confirm-template-id` on a database that lacks it.
- **`order_payment_link` (version 1.1, templates brief j3).** The rows add up to what the link asks, in the order's own currency: Subtotal, Discount, Shipping, Extra delivery, Order total, Already paid, Left to pay later, then the last line in bold. `paymentLinkRows` (`apps/api/src/admin-orders/payment-link-email.ts`) fills them from the figures of the shop's order page (`shopOrderView`), and a row whose value is empty is left out:

    | Row                       | Value            | Shows when                                                                                                              |
    | ------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------- |
    | Subtotal                  | `subtotal`       | Always: the goods as ordered, or as they stand once pieces were added to an open order or cancelled                     |
    | Discount                  | `discount`       | A coupon was used (`−₹500`)                                                                                             |
    | Shipping                  | `shipping`       | Always                                                                                                                  |
    | Extra delivery            | `extra_delivery` | A split order's parcels carry an extra delivery charge                                                                  |
    | Order total               | `order_total`    | The link asks for anything other than the whole total                                                                   |
    | Already paid              | `paid`           | Something was paid (`−₹5,000`), less any refund and any money used on another order                                     |
    | Left to pay later         | `left_later`     | The link asks for less than is due                                                                                      |
    | To pay now / Total to pay | `total`          | Always, last: the link's own amount, as on the button. `is_part` picks "To pay now" (money was paid, or some stays due) |

    In pounds or dollars, what was paid and what is left are read at the order's own rate, each rounded to the penny on its own, so the rows can differ from the last line by a penny. A link priced on a later day shows the order's own total as Order total, above an amount that moved with the rate. A full payment in the order's currency reads word for word as version 1.0, which reads only `subtotal`, `shipping` and `total` of these.

    A link for more than is due now (money was recorded after it was made) gets none of the new rows and reads as in version 1.0. A link is always in its order's own currency; the one kind that could differ, sent before 25 Dec 2026, reads as in version 1.0 too. The template therefore has no line for a second currency.

- **`tax_invoice` (version 1.1, templates brief round 11, k).** The invoice is made from the checked stock-out note, before the parcel leaves, one for each place the order leaves from, so the email reads "has been checked and packed … We'll email you again when it ships." A paid order gets the subject `Tax invoice for your Saha Textile order {{order_number}}` and a box of invoice number and date. `is_unpaid` (true for a business on credit whose invoice is not paid yet) switches the subject to `Saha Textile tax invoice {{invoice_number}}: {{amount}} due by {{due_date}}` and the box to Amount due, "Not paid yet, on `{{credit_days}}` days' credit" and Due by; `amount` is what is still due on this invoice, formatted in rupees, `credit_days` the business's credit days and `due_date` the invoice date plus them, written as `21 Jan 2027`. Under it, `pay_url` (the order's live payment link, our `/pay/…` page, only while staff have one out) shows a Pay online button; empty, the email says "To pay online, reply to this email and we'll send you a payment link." `several_invoices` adds a sentence saying the order has one invoice for each place it leaves from and this email carries one of them. `order_url` empty (an order with no shop account, as every business order) leaves the order page line out. For a paid order the sender sends `is_unpaid` false and the credit values empty.
- **`payment_reminder` (templates brief round 11, l).** One email for every reminder of a tax invoice on credit: weekly from the first send until 7 days before the due day, then 7 days and 3 days before, on the due day, and every other day once it is past. Two yes/no values pick the words, in this order: `is_overdue` (after the due day) reads "was due on `{{due_date}}`, `{{days}}` ago" with an "Overdue by" row; else `is_due_today` (on the due day) reads "is due today, `{{due_date}}`"; else "is due in `{{days}}`, on `{{due_date}}`". The heading follows them: "A payment is overdue", "A payment is due today", or a plain "Payment reminder" before the due day, since the first weekly reminders go weeks ahead. `days` is the whole phrase, number and word, so the singular reads right: `1 day`, `3 days`, `21 days` (`reminderDaysWords`, core `invoicing/credit-reminders.ts`); it is not printed on the due day. The subject follows the same flags: `Reminder: {{amount}} due on {{due_date}} for Saha Textile invoice {{invoice_number}}`, `Due today: {{amount}} for …` or `Overdue: {{amount}} for …`. `name` is the business's trade name, else its legal name; `amount` what is still due on the invoice; `pay_url` as in `tax_invoice`. It is transactional, with no Unsubscribe; its footer says the address is the accounts contact of a business that buys on credit.
- **No sender** exists for `order_on_backorder`, `order_extra_delivery` and `newsletter_issue`: nothing in the API sends them.

## The warning when a contact changes

`contact_change_requested` warns the person an attacker would be trying to displace, at the start of a change, before the code to the new value goes out (`ContactChangeService`). It never carries the new value whole:

| Change        | Who is warned                                          | What they see of the new value                                                                                                      |
| ------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Email address | the old email address                                  | its first 2 letters and its domain: `{{field}}` = "email address", `{{masked_value}}` = "ne•••@example.com"                         |
| Mobile number | the old number by SMS, and the account's email address | the last 4 digits only: the SMS's `var` = "4417"; the email's `{{field}}` = "mobile number", `{{masked_value}}` = "one ending 4417" |

The email reads "Someone asked to change the mobile number on your Saha Textile account to one ending 4417", in the words of the SMS approved on DLT (`mobile_change_alert`: "…change the mobile number on your account to one ending `{#num#}`…"). Its MSG91 template reads that number as `##var##`, and DLT's `{#num#}` takes digits only. A customer whose old number is lost or abroad is still warned by email. Each message is sent from its own channel's template row; see [One row per message and channel](#one-row-per-message-and-channel).

## Rules every template passes

`checkTemplate` runs on every template and subject, in the package's tests and in its build:

- Handlebars only as MSG91 supports it: `{{name}}`, `{{#if}}` / `{{else}}`, `{{#unless}}`, `{{#each}}` and `{{@root.x}}`. MSG91 has no comparison helpers, so the server sends simple yes/no values.
- No scripts, forms, iframes or background images; every image is a PNG or JPG at an absolute address, with alt text.
- Transactional emails carry no promotion and no unsubscribe link; marketing emails (the newsletter and shop event announcements) carry one and go only to people who agreed.
- A marketing email says in fixed words what it is and why the reader gets it. MSG91 refuses a marketing template whose body holds little more than variables (“Content Insufficient: Kindly add some more static content to clarify the use-case of the template.”). `newsletter_issue` and `shop_event_announcement` therefore open with a fixed name and line (`masthead` in `templates.mjs`: “The Saha Textile newsletter”, “News from Saha Textile”) and end with a fixed line saying who gets the email and pointing to the Unsubscribe link in the footer.
- A subject is at most 255 characters, Handlebars included (`SUBJECT_MAX` in `register.mjs`): MSG91's template editor refuses a longer one. A subject with several wordings writes their shared words once, after the `{{/if}}`, as `payment_reminder` does.
- A 25-line order confirmation stays well under Gmail's ~102 KB clipping limit.

## Codes: first in the subject, tap-to-select

No email app runs scripts, so an email cannot have a working "copy" button. These rules stand in for one:

- **The one-time code comes first in the subject** of `otp_register`, `otp_login`, `otp_step_up` and `otp_change_contact`, for example `{{code}} is your Saha Textile sign-in code`. The inbox line and the phone's notification show the code without opening the email, and mail apps that offer their own "copy code" find it there. The page title (`title`) never shows the code.
- **Every code is tap-to-select.** The code box, and the gift card code in `gift_card_received` and `gift_card_to_give`, is one text node with no spaces or inner tags, styled `user-select:all` (`TAP_TO_SELECT` in `layout.mjs`), so one tap or long press selects the whole code and the phone's own Copy takes it. The letter spacing is only drawn, never copied. `<meta name="format-detection" content="telephone=no">` stops iOS from turning a code's digits into a phone link.
- A gift card code never goes into a subject: it is money, and subjects show on lock screens.

## The look

The shared layout in `layout.mjs` draws every template: a soft silk-cream page around a white 600 px card; the shop's blue top bar; the full logo centred on white; a double gold "zari" rule under it; headings, warm panels and the shop's red button; a help strip ("Questions? Reply to this email or write to wecare@sahatextile.com."); and a footer with the small round seal, why the email was sent (marketing emails add Unsubscribe), who runs the online shop with its GSTIN and address, and the brand's stores, worded as run separately from the online shop. Colours only: no background images and no web fonts.

## Building the registrable HTML

```bash
# the per-environment marks kept, for reading and comparing
pnpm --filter @saha-textile/email-templates build
# filled for one environment, ready to paste into MSG91
pnpm --filter @saha-textile/email-templates build --env production --out <folder>
```

Both check every template and subject first and write nothing when one fails. Each template becomes `saha_textile_email_<name>.html`, and `index.json` lists, in registration order (C1 to C30), each template's `key`, registered `name`, registration number `c`, `subject` (with its Handlebars, as MSG91 takes it), the `variables` it uses, its `file` and its size in `bytes`. Without `--env` the files go to `dist/` (git-ignored); with `--env production` to `dist/production/`, or to `--out`, read from the folder the command was typed in.

The marks and where their values come from:

| Mark                                              | Value                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[[shop_origin]]`                                 | the shop's address, for the header's and footer's links to the shop (no button: buttons open links the server sends, above)                                                                                                                                                                                                            |
| `[[logo_url]]`, `[[seal_url]]`                    | the permanent logo and seal files (below)                                                                                                                                                                                                                                                                                              |
| `[[legal_name]]`, `[[gstin]]`, `[[shop_address]]` | the online shop's trade name, GSTIN and principal place of business, as on its GST certificate (REG-06)                                                                                                                                                                                                                                |
| `[[store_list]]`                                  | made by `storeList(stores, shop_origin)` from the values file's `stores`: one line of store names and a “Store addresses” link to the Contact page's stores section, which keeps full addresses out of the footer. The stores are copied from Settings › Stores in display order; with none the mark is empty, so its heading goes too |

The values live in `packages/email-templates/values/<env>.json` (the repository holds `production.json`), never in the layout or template code. `tokenValues` checks them (every address https, the texts present, the stores a list of name and address) and escapes the texts. They are **kept as registered on purpose**: they are written into the HTML MSG91 stores, and nothing refreshes them. When one changes (a new address, GSTIN or store), edit the values file, build again and save each changed template in MSG91 as an edit of the same template.

## The logos the emails show

An approved MSG91 template cannot change a picture's address, so the email logos live in a folder of their own that nothing in the app writes to. They are made from the Brand Kit originals (brand red #ED1F24, black #231F20, on white) and placed there by hand, public and cached for a year:

| File                              | Size    | Used for                                     |
| --------------------------------- | ------- | -------------------------------------------- |
| `email/saha-textile-logo-960.png` | 960×154 | the header's full logo, shown about 480 wide |
| `email/saha-textile-logo-600.png` | 600×96  | the header's full logo, smaller              |
| `email/saha-textile-seal-192.png` | 192×192 | the footer's round seal                      |
| `email/saha-textile-seal-96.png`  | 96×96   | the footer's round seal, smaller             |

Each is served from the production bucket's CDN, `https://saha-textile-media-production.sgp1.cdn.digitaloceanspaces.com/email/<file>`. That address belongs to the bucket, so it keeps working when a domain such as `cdn.sahatextile.com` is put in front of the bucket.

- **The app never touches them.** `email/` is a permanent folder (`PERMANENT_PREFIXES` in `packages/adapters-storage-spaces/src/storage-key.ts`): every call of the Spaces adapter that writes, deletes or changes who may read a file refuses a key there, so no media job or clean-up can overwrite, move or delete them. Reading them is allowed. The nightly Spaces check and every clean-up only list `media/`. The pictures of products that order emails show are not kept in this folder: they have their own, `media/email/` ([Media pipeline](../backend/media-pipeline.md#pictures-made-once-per-photo)).
- **A new logo gets a new file name**, put in by hand the same way, and the templates that use it are registered again. The old files stay, because approved templates keep pointing at them.

## Sending

The MSG91 adapter (`packages/adapters-notifications-msg91`) sends an email with MSG91's send API: the template's ID, the variables its sender fills, the From address of the template's group and any files. [Notifications](../backend/notifications.md) owns the send itself: the checks in order and the status each gives, the switches, consent, the outbox, the settings and MSG91's answer. This section keeps what a person working on a template needs.

- **Which template.** Each email row in `notificationTemplates` names the MSG91 template it is sent as in `emailTemplateId`: `saha_textile_email_<key>`, such as `saha_textile_email_otp_login`. The adapter sends that value as `template_id` and never works it out from the key: a row with none fails with `Provider template id missing for email/<key>` and nothing reaches MSG91. First-run setup writes it for the rows it adds, and data migration `0030-email-template-ids` fills it in for every email row that has none. A template registered under another name is entered in the message's edit form in Settings › Notification settings or with `PUT /admin/notifications/templates` (`emailTemplateId`); a save that leaves the field out keeps the stored one.
- **Attachments.** Nothing is set up at MSG91 for attachments: a template has no attachment setting, and the files go with each send as base64 data, never as a public link, so a document such as an invoice is never left at an address anyone can open. The limits are in [Notifications › Email](../backend/notifications.md#email). Two emails attach a file today, the invoice's PDF: the tax invoice (`tax_invoice`) and the payment reminder (`payment_reminder`). A file name made from an invoice number must leave out its `/`, which a file name does not allow.
- **Text messages.** The same adapter sends an SMS with the row's MSG91 SMS template ID and the sender `SAHAT` ([Notifications › SMS](../backend/notifications.md#sms)). An SMS whose variable is a whole web address (`order_url`, `pay_url`, `activate_url`) is sent with a short link in its place, `https://m.9m.io/SAHAT/<code>`, which is whitelisted on DLT; emails keep the full address. No `short_url_expiry` is sent, so MSG91's own expiry applies, and MSG91 never shortens an address on localhost. In the MSG91 account, **URL Shortener › Settings › Enable Service** is on, and **Short URL** is ticked on each SMS template that carries a link. **Sender mapping** on the same page stays off: it pairs a numeric sender with an alphabetic one for the link, and `SAHAT` is already alphabetic. The admin's SMS preview (Send as SMS on an order's payment request) shows the full address; the customer gets the short one.

### One row per message and channel

`notificationTemplates` keeps one row per message and channel, each with its own status and template ID, and a send reads the row of the channel it goes by ([Notifications › Templates](../backend/notifications.md#templates-one-row-per-message-and-channel) lists the fields). So `contact_change_requested` on a mobile change sends the SMS to the old number from its SMS row and the email from its email row. The event sender sends the key of its event's kind, `sale_announcement` or `new_launch_announcement` (see [What each sender fills](#what-each-sender-fills)), and the earlier-parcel emails go under the shipped and delivered keys.

Five data migrations bring a stored collection to this shape:

- **`0031-message-templates-per-channel`** swaps the unique index, moves an MSG91 ID typed into the former "MSG91 Flow ID (SMS)" field to `msg91SmsTemplateId`, and adds the rows each message lacks with their registered IDs: an email row for all 31 messages (the sale and new-collection announcements share `saha_textile_email_shop_event_announcement`; the two earlier-parcel messages share the shipped and delivered emails), and an SMS row for the 26 with a DLT template. The SMS row of `contact_change_requested` (`mobile_change_alert`) is written as approved with its MSG91 ID; every other SMS row is written with no MSG91 ID and sends nothing until it has one. A stored status or value is never changed; only empty IDs are filled.
- **`0041-resubmitted-sms-template-ids`** replaces the DLT template ID of five SMS rows (`gift_card_received`, `gift_card_reminder`, `product_question_answered`, `back_in_stock`, `customer_activation`) with the ID of the template registered again under new words. Only a row still holding the superseded ID changes; its status and MSG91 SMS template ID stay, and an ID staff set is kept. The variables are the same in number, kind and order, so the senders are unchanged.
- **`0087-msg91-sms-template-ids`** gives 20 SMS rows the ID MSG91 gave each template when it was added there, and marks a row that was waiting as approved, because MSG91 shows all 20 as "Verified by DLT". The two offers, `sale_announcement` and `new_launch_announcement`, were verified on 25 Dec: DLT checks a promotional template only inside its sending hours. An ID staff entered, a row given another DLT template and a disabled status stay. The five rows of `0041` get nothing, because DLT has not approved those templates.
- **`0094-emails-approved-at-msg91`** marks four waiting email rows as approved: `newsletter_confirm`, `newsletter_issue`, `sale_announcement` and `new_launch_announcement`. MSG91 has approved their templates, and a marketing message is sent only from an approved row. A disabled row, a row given another template and the SMS rows stay as they are.
- **`0131-invoice-emails-approved`** marks the waiting email row of `payment_reminder` as approved, now that MSG91 has approved its template; the row of `tax_invoice` was approved from the start, and its version 1.1 keeps the same template name. A disabled row and a row given another template stay as they are. It writes no switch: both emails start on in [Settings › Communications](../admin/communications.md), and one a person switched off stays off.
