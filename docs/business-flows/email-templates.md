---
title: Email Templates for MSG91
description: The 28 HTML email templates registered with MSG91, their names and look, the rules each must pass, and how the registrable HTML is built and filled.
status: scaffolded
audience: [backend, operator]
last_verified: '2026-12-23'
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
    - packages/core-domain/src/catalog/stock-alerts.ts
---

# Email templates for MSG91

`packages/email-templates` holds the shop's 29 email templates, in four groups:

| Group     | Templates                                                                                                                                                                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Account   | `otp_register`, `otp_login`, `otp_step_up`, `otp_change_contact`, `contact_change_requested`, `customer_activation`, `password_reset`, `verify_email`, `admin_invite`                                                                                  |
| Orders    | `order_confirmed`, `order_payment_link`, `order_extra_delivery`, `payment_not_completed`, `order_on_backorder`, `order_refunded_sold_out`, `order_shipped`, `order_delivered`, `order_cancelled`, `refund_processed`, `tax_invoice`, `payment_receipt` |
| Shop      | `product_question_answered`, `back_in_stock`, `gift_card_received`, `gift_card_to_give`, `gift_card_reminder`                                                                                                                                          |
| Marketing | `shop_event_announcement`, `newsletter_issue`, `newsletter_confirm` (transactional: a guest's confirm link)                                                                                                                                            |

The three gift card templates are described in [Gift cards](/business-flows/gift-cards#issuing-and-sending); the card always goes by email, and `gift_card_received` and `gift_card_reminder` also go by SMS to an Indian mobile once their DLT templates are added to MSG91 (owner, 23 Dec 2026, templates brief question h). `order_payment_link` and `payment_receipt` serve admin orders; `order_extra_delivery` serves a split shipment's extra delivery charge. `order_confirmed` has a `business_line` variable, empty for a personal order, that shows a "Business" row for an order bought as a business. Each template is registered with MSG91 as `saha_textile_email_<name>` (for example `saha_textile_email_otp_login`; `registeredName` in `register.mjs`), which is also its MSG91 id. MSG91 template IDs are unique across all its customers, so the name starts with the brand (owner, 22 Dec 2026, after MSG91 offered `email_password_reset_2`), and it says `email` so it never mixes with the SMS templates, which are onboarded into MSG91 after their DLT approval, and it has no version suffix: a later change is saved in MSG91 as an edit of the same template, which MSG91 approves again, so a change made in development never reaches customers before that. When a template is registered, its MSG91 id goes in the notification templates collection, and which messages go out on each order step is listed in [Admin ordering, zones and payments](/business-flows/admin-ordering-and-zones#customer-messages).

## Links come from our server

Every button that opens a page for one person or one order takes its whole address from a variable our server fills,
such as `{{order_url}}`, `{{pay_url}}` or `{{add_url}}`, built from the deployment's own `SHOP_ORIGIN` or `ADMIN_ORIGIN`.
So an email sent from staging opens staging, and every flow can be tested there. The four account emails followed the
same rule on 23 Dec 2026 (owner: "Code sends the link"); before, their buttons were built into the template with
`[[shop_origin]]` or `[[admin_origin]]` and always opened the live shop:

| Template              | Button variable    | Page                                                                                    | Sent by                                                           |
| --------------------- | ------------------ | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `customer_activation` | `{{activate_url}}` | the shop's `/auth/activate?token=…`                                                     | `AdminCustomersService` (a customer staff created), every channel |
| `password_reset`      | `{{reset_url}}`    | `/auth/update-password?token=…` on the shop, or on the admin for a staff member's reset | `AuthService.issueResetToken`                                     |
| `verify_email`        | `{{verify_url}}`   | the shop's `/auth/verify-email?token=…`                                                 | `AuthService.issueEmailVerification`                              |
| `admin_invite`        | `{{invite_url}}`   | the admin's `/auth/accept-invite?token=…`                                               | `AdminInviteService.create`                                       |

`accountLink` (`apps/api/src/auth/account-links.ts`) builds each one. The senders also send `token` on its own, because
the MSG91 versions that built the link from it stay active until the versions with the link variable are approved;
once they are, `token` can stop. A staff member's password reset opened the shop's page, which does not take a staff
token; with the new versions it opens the admin's. The shop has no `/auth/verify-email` page yet, so a `verify_email` link has nowhere to land
until one is built. `customer_activation` also sends `name`, the first word of the customer's display name (`greetingName`), for the email's
`Welcome, {{name}}` (until 23 Dec 2026 it went as `displayName`, which the template does not read, so the greeting
came out empty).

## What each sender fills

Each sender fills the variables its registered template reads (the list in each template's `variables`, as registered
with MSG91). Four did not until 23 Dec 2026, so their emails came out with empty lines or a broken button:

| Template                    | Sent before                                               | Sent now                                                                                                                                                                 | Sent by                                                             |
| --------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| `product_question_answered` | `questionId`, `productSlug`                               | `product_name`, `question` (as asked), `product_url` (the product page)                                                                                                  | `ContentService.answer`                                             |
| `shop_event_announcement`   | `when`, `ends`, `link` as a shop path (`/sale`)           | `title`, `message` as plain words (the editor's markup taken out), `when_line` (`25–30 Nov 2026`, `Until 30 Nov 2026`, `From 25 Nov 2026`), `link` as a whole address    | `EventMessenger`, under the message key of the event's kind (below) |
| `order_payment_link` email  | `name`, `order_number`, `total`, `pay_url`, `valid_until` | the same, plus `items`, `subtotal` and `shipping` as the order holds them (the order's currency) and `pays_by` (`card, UPI or net banking`, or `PayPal balance or card`) | `PaymentRequestsService.sendMessage`                                |
| `back_in_stock`             | `productSlug`, `productName`, `variantSku`                | `product_name`, `image` (the variant's own photo, else the product's main one, as its email picture), `product_url`                                                      | `deliverStockAlerts` (worker job `stock-alerts`)                    |

- **Links.** `shopLink` (`apps/api/src/common/shop-link.ts`) builds every shop page link these send from the
  deployment's own `SHOP_ORIGIN`, as the order and account links are: `https://sahatextile.com/bn/product/red-saree`.
  A sale or launch link and a back-in-stock link open in the customer's language; the answer email opens the product
  in English, because a question does not keep the asker's language.
- **Days.** `istDayRange` (core `catalog/ist-time.ts`) writes the days in India time, naming the month and year once,
  in the customer's language: Bengali month names with English digits, and `পর্যন্ত` / `থেকে` for until and from.
- **Pictures.** The back-in-stock picture is the photo's largest email picture (a JPEG kept for good, so an email
  already sent keeps it), else its card picture, else none.
- **Which message a sale or launch goes as.** Settings › Notifications keeps the sale and the new-collection
  announcements as two messages, each with its own SMS row, and both email rows name
  `saha_textile_email_shop_event_announcement`. `EventMessenger` sends the key of the event's kind
  (`EVENT_TEMPLATE_KEYS`): a sale as `sale_announcement`, a launch as `new_launch_announcement`. No row is keyed
  `shop_event_announcement`, so sends under that key failed as "template missing" until 23 Dec 2026. Both keys belong to
  the one `sale_launch_announcement` row on Settings › Communications and send from the marketing address. Event kinds
  are only `sale` and `launch`; a new kind cannot be added without choosing its message there.
- **First names.** `customer_activation` and `order_payment_link` greet by the first word of the stored name
  (`greetingName`, core `communications/greeting-name.ts`), as their notes ask; `payment_receipt` keeps the whole name
  or business name, and `gift_card_reminder` the holder's name.
- **The staff invitation's role.** `admin_invite` sends `role` as the role's name the admin shows, in English like the
  email: the tier's (`ADMIN_ROLE_LABEL` in contracts `admin-role.ts`: "Staff" or "Admin"), so it reads "join the team as
  Staff" (templates brief question i, approved 23 Dec 2026); until then it sent the code (`staff`). Once the Users and
  Roles build makes Add user pick a named role, it sends that role's name ("Store manager"). The registered template
  already reads `{{role}}` as the role's name, so no new MSG91 version is needed.
- **A product deleted since the question** gets no answer email: there is no page to read the answer on.
- **Kept as issued.** Each email keeps the names, words, amounts and links of its send; renaming a product or editing
  an event later never changes an email already sent.
- **`unsubscribe_url` is the person's own stop link** (consent brief, approved 23 Dec 2026): `EventMessenger` fills it
  per person with a signed link to the shop's `/offers?stop=…` page (email offers only picked), and sends the sale and
  launch email only to people whose own email offers switch is on, read from `marketingConsents`. Until the shop's
  `/offers` page is built (consent build B) the link opens a page that does not exist yet.
- **`newsletter_confirm`** (C29, transactional, from the newsletter sender): `NewsletterService` sends it to a guest who
  joins the newsletter, with `confirm_url` (their own link to `/offers?confirm=…`, good for 7 days) and
  `has_welcome_coupon` (true while a welcome coupon is offered; the line names no code or amount). Its row is added as a
  draft by migration 0033; it sends once the template is registered at MSG91 and its ID is entered in Settings ›
  Notifications.
- **No sender yet** for `order_on_backorder`, `order_extra_delivery`, `tax_invoice` and `newsletter_issue`: nothing in
  the API sends them today.

## The warning when a contact changes

`contact_change_requested` warns the person an attacker would be trying to displace, at the start of a change, before
the code to the new value goes out (`ContactChangeService`). It never carries the new value whole:

| Change        | Who is warned                                                                                           | What they see of the new value                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Email address | the old email address                                                                                   | its first 2 letters and its domain: `{{field}}` = "email address", `{{masked_value}}` = "ne•••@example.com"                         |
| Mobile number | the old number by SMS, and the account's email address (owner, 22 Dec 2026, templates brief question d) | the last 4 digits only: the SMS's `var` = "4417"; the email's `{{field}}` = "mobile number", `{{masked_value}}` = "one ending 4417" |

So the email reads "Someone asked to change the mobile number on your Saha Textile account to one ending 4417", in
the words of the SMS approved on DLT (`mobile_change_alert`: "…change the mobile number on your account to one ending
`{#num#}`…"). Its MSG91 template reads that number as `##var##`, and DLT's `{#num#}` takes digits only. A customer whose
old number is lost or abroad is still warned by email. Each message is sent from its own channel's template row; see
the note on rows below.

## Rules every template passes

`checkTemplate` runs on every template and subject, in the package's tests and in its build:

- Handlebars only as MSG91 supports it: `{{name}}`, `{{#if}}` / `{{else}}`, `{{#unless}}`, `{{#each}}` and `{{@root.x}}`. MSG91 has no comparison helpers, so the server sends simple yes/no values.
- No scripts, forms, iframes or background images; every image is a PNG or JPG at an absolute address, with alt text.
- Transactional emails carry no promotion and no unsubscribe link; marketing emails (the newsletter and shop event announcements) carry one and go only to people who agreed.
- A marketing email says in fixed words what it is and why the reader gets it. MSG91 rejected `newsletter_issue` and `shop_event_announcement` on 23 Dec 2026 as “Content Insufficient: Kindly add some more static content to clarify the use-case of the template.”, when their bodies held little more than variables. Each now opens with a fixed name and line (`masthead` in `templates.mjs`: “The Saha Textile newsletter”, “News from Saha Textile”) and ends with a fixed line saying who gets it and pointing to the Unsubscribe link in the footer. The variables did not change.
- A 25-line order confirmation stays well under Gmail's ~102 KB clipping limit.

## Codes: first in the subject, tap-to-select

No email app runs scripts, so an email cannot have a working "copy" button. Instead (owner, 22 Dec 2026):

- **The one-time code comes first in the subject** of `otp_register`, `otp_login`, `otp_step_up` and `otp_change_contact`, for example `{{code}} is your Saha Textile sign-in code`. The inbox line and the phone's notification show the code without opening the email, and mail apps that offer their own "copy code" find it there. The page title (`title`) keeps the old wording, without the code.
- **Every code is tap-to-select.** The code box, and the gift card code in `gift_card_received` and `gift_card_to_give`, is one text node with no spaces or inner tags, styled `user-select:all` (`TAP_TO_SELECT` in `layout.mjs`), so one tap or long press selects the whole code and the phone's own Copy takes it. The letter spacing is only drawn, never copied. `<meta name="format-detection" content="telephone=no">` stops iOS from turning a code's digits into a phone link.
- A gift card code never goes into a subject: it is money, and subjects show on lock screens.

## The look

The shared layout in `layout.mjs` (email design approved by the owner on 22 Dec 2026, all 28 as pictured): a soft silk-cream page around a white 600 px card; the shop's blue top bar; the full logo centred on white; a double gold "zari" rule under it; headings, warm panels and the shop's red button; a help strip ("Questions? Reply to this email or write to wecare@sahatextile.com."); and a footer with the small round seal, why the email was sent (marketing emails add Unsubscribe), who runs the online shop with its GSTIN and address, and the brand's stores, worded as run separately from the online shop. Colours only: no background images and no web fonts.

## Building the registrable HTML

```bash
# the per-environment marks kept, for reading and comparing
pnpm --filter @saha-textile/email-templates build
# filled for one environment, ready to paste into MSG91
pnpm --filter @saha-textile/email-templates build --env production --out <folder>
```

Both check every template and subject first and write nothing when one fails. Each template becomes `saha_textile_email_<name>.html`, and `index.json` lists, in the brief's order (C1 to C28), each template's `key`, registered `name`, brief row `c`, `subject` (with its Handlebars, as MSG91 takes it), the `variables` it uses, its `file` and its size in `bytes`. Without `--env` the files go to `dist/` (git-ignored); with `--env production` to `dist/production/`, or to `--out`, read from the folder the command was typed in.

The marks and where their values come from:

| Mark                                              | Value                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[[shop_origin]]`                                 | the shop's address, for the header's and footer's links to the shop (no button: buttons open links our server sends, below)                                                                                                                                                                                                       |
| `[[logo_url]]`, `[[seal_url]]`                    | the permanent logo and seal files (below)                                                                                                                                                                                                                                                                                         |
| `[[legal_name]]`, `[[gstin]]`, `[[shop_address]]` | the online shop's trade name, GSTIN and principal place of business, as on its GST certificate (REG-06)                                                                                                                                                                                                                           |
| `[[store_list]]`                                  | made by `storeList(stores, shop_origin)` from the values file's `stores`: one line of store names and a “Store addresses” link to the Contact page's stores section (owner, 22 Dec 2026: full addresses cluttered the footer), copied from Settings › Stores in display order; empty when there are none, so its heading goes too |

The values live in `packages/email-templates/values/<env>.json` (today only `production.json`), never in the layout or template code. `tokenValues` checks them (every address https, the texts present, the stores a list of name and address) and escapes the texts. They are **kept as registered on purpose**: they are written into the HTML MSG91 stores, and nothing refreshes them. When one changes (a new address, GSTIN or store), edit the values file, build again and save each changed template in MSG91 as an edit of the same template.

## The logos the emails show

An approved MSG91 template cannot change a picture's address, so the email logos live in a folder of their own that
nothing in the app writes to. They were made from the Brand Kit originals (brand red #ED1F24, black #231F20, on white)
and put there by hand on 22 Dec 2026, public and cached for a year:

| File                              | Size    | Used for                                     |
| --------------------------------- | ------- | -------------------------------------------- |
| `email/saha-textile-logo-960.png` | 960×154 | the header's full logo, shown about 480 wide |
| `email/saha-textile-logo-600.png` | 600×96  | the header's full logo, smaller              |
| `email/saha-textile-seal-192.png` | 192×192 | the footer's round seal                      |
| `email/saha-textile-seal-96.png`  | 96×96   | the footer's round seal, smaller             |

Each is served from the production bucket's CDN,
`https://saha-textile-media-production.sgp1.cdn.digitaloceanspaces.com/email/<file>`. That address belongs to the bucket,
so it keeps working through the launch and if `cdn.sahatextile.com` is put in front of the bucket later.

- **The app never touches them.** `email/` is a permanent folder (`PERMANENT_PREFIXES` in
  `packages/adapters-storage-spaces/src/storage-key.ts`): every call of the Spaces adapter that writes, deletes or changes
  who may read a file refuses a key there, so no media job, clean-up or later code change can overwrite, move or delete
  them. Reading them is allowed. The nightly Spaces check and every clean-up only list `media/`.
- **A new logo gets a new file name**, put in by hand the same way, and the templates that use it are registered again.
  The old files stay, because approved templates keep pointing at them.

## Sending

The MSG91 adapter (`packages/adapters-notifications-msg91`) sends an email with MSG91's send API: the template's ID,
the variables, the From address of the template's group and any files.

- **Which template.** Each email row in `notificationTemplates` names the MSG91 template it is sent as in
  `emailTemplateId`: `saha_textile_email_<key>`, such as `saha_textile_email_otp_login` (owner, 22 Dec 2026, so an email template's name always
  says it is an email; SMS templates are added to MSG91 under their own names once DLT approves them). The adapter
  sends that value as `template_id` and never works it out from the key: a row with none fails with
  `Provider template id missing for email/<key>` and nothing reaches MSG91. Data migration `0030-email-template-ids` filled it in
  for every email row that had none, and first-run setup writes it for the rows it adds. A template registered under
  another name is entered with `PUT /admin/notifications/templates` (`emailTemplateId`); a save that leaves the field
  out keeps the stored one. The admin Notification settings form does not show the field yet.
- **MSG91's answer.** A queued email comes back with `data.unique_id`, kept as the outbox row's `providerMessageId`.
  An answer with `hasError: true`, a `status` other than `success`, or `type: "error"` is a failure even with HTTP 200;
  its first listed error, or else its message, becomes the row's `errorMessage`.

### Attachments

Nothing is set up at MSG91 for attachments: a template has no attachment setting, and the files go with each send. A
caller puts them on the message, and the adapter sends each one as the file itself, a base64 data URI
(`{ "fileName": "…", "file": "data:application/pdf;base64,…" }`), never as a public link (the owner's rule for
invoices):

```ts
await notifications.send({
	channel: 'email',
	category: 'transactional',
	templateKey: 'tax_invoice',
	destination: buyerEmail,
	userId: buyerId,
	idempotencyKey: `tax_invoice:${invoiceId}`,
	variables: invoiceEmailVariables,
	attachments: [{ fileName: 'INV-25-26-000123.pdf', contentType: 'application/pdf', bytes: invoicePdf }],
});
```

- **Email only.** An SMS or WhatsApp message carrying files is recorded as `failed` ("Attachments go by email only")
  before any switch, plan or MSG91 call.
- **What one email carries** (`MSG91_EMAIL_ATTACHMENTS`): up to 10 files and 10 MB together. MSG91 documents no limit;
  Outlook.com takes messages up to 20 MB and Gmail up to 25 MB, and base64 makes files a third bigger inside the
  message. Each file needs a plain name (no `/`, `\` or line break, up to 255 characters), a content type such as
  `application/pdf`, and at least one byte. A refused message is recorded as `failed` with the reason, which names a
  file by its place in the list only.
- **Never kept.** The files and their names are not stored in the outbox and not logged.
- **Who attaches today.** No sender does yet. The tax invoice email (`tax_invoice`) has no sender; when it is built,
  it renders the invoice PDF through `DocumentRendererPort` and passes the bytes as above, with a file name made from
  the invoice number (a `/` is not allowed in a file name).

### Text messages (SMS)

The same adapter sends an SMS with MSG91's v5 Send SMS API (`POST https://control.msg91.com/api/v5/flow`,
docs.msg91.com/sms/send-sms): the SMS template's ID, the sender and the variables, which DLT allows as text and
numbers only.

- **Sender `SAHAT`.** The header approved on DLT on 26 Nov 2026 (`SAHATX` was taken). `MSG91_SENDER_ID` carries it in
  every environment and is not a secret; blank means `SAHAT`.
- **Short links.** A DLT variable holds about 30 characters and our page addresses run to 60–114, so an SMS with a
  variable that is a whole web address (`https://…`, such as `order_url`, `pay_url` or `activate_url`) is sent with
  `short_url: "1"`: MSG91 puts a short link in its place, `https://m.9m.io/SAHAT/<code>`, which DLT has whitelisted
  (CTA Active since 22 Dec 2026), and the customer lands on our page. Every other SMS is sent with `short_url: "0"`, so
  a code is never rewritten. The decision is made for each send. No `short_url_expiry` is sent, so MSG91's own expiry
  applies (it allows up to a year). Emails keep the full address. MSG91 never shortens an address on localhost.
- **To switch on at MSG91.** When the SMS templates are added to MSG91 after their DLT approval, switch on MSG91's
  short links: **URL Shortener › Enable Service**, and **Sender mapping** for `SAHAT`, so links carry `/SAHAT/`. Until
  then MSG91's settings decide what a short link looks like.
- **The admin's SMS preview** (Send as SMS on an order's payment request) shows the full address; the customer gets
  the short one.

### One row per message and channel

`notificationTemplates` keeps one row per message and channel (templates brief question f, approved 23 Dec 2026): a
message can have an SMS row, an email row and a WhatsApp row, each with its own status and template ID. The unique index
is on `key` and `channel` (listed in `once-per.ts`), and a send reads the row of the channel it goes by. So
`contact_change_requested` on a mobile change sends the SMS to the old number from its SMS row and the email from its
email row.

- **Email** sends the MSG91 email template ID (`emailTemplateId`).
- **SMS** sends the MSG91 SMS template ID (`msg91SmsTemplateId`), which MSG91 gives when a DLT-approved template is
  added there. The DLT header (`dltHeaderId`, `SAHAT`) and the DLT template ID (`dltTemplateId`) are kept for staff
  and are never sent. An SMS row without its MSG91 ID fails before MSG91 is called.
- **Settings › Notifications** lists one row per message, grouped Account, Orders, Shop and Offers, with an SMS column
  and an Email column. Its edit form saves the message's SMS box, Email box and WhatsApp field together, in one
  transaction (`PUT /admin/notifications/messages`); the name and category go on every channel row of the message. A
  box left "Not used" adds nothing, and a stored row is stopped with the status `disabled`, never deleted.
- **Data migration `0031-message-templates-per-channel`** swaps the unique index, moves an MSG91 ID typed into the old
  "MSG91 Flow ID (SMS)" field to `msg91SmsTemplateId`, and adds the rows each message lacks with the IDs registered on
  23 Dec 2026: an email row for all 31 messages (the sale and new-collection announcements share
  `saha_textile_email_shop_event_announcement`; the two earlier-parcel messages share the shipped and delivered
  emails), and an SMS row for the 26 with a DLT template. Only `contact_change_requested` (`mobile_change_alert`) is in
  MSG91, so its SMS row is the only approved one; the others wait, with no MSG91 ID, and send nothing until staff
  enter it. A stored status or value is never changed; only empty IDs are filled.
- **Data migration `0041-resubmitted-sms-template-ids`** gives the five SMS the DLT portal rejected as promotional on
  23 Dec 2026, and that were re-submitted the same day with new words (`gift_card_received`, `gift_card_reminder`,
  `product_question_answered`, `back_in_stock`, `customer_activation`), their new DLT template IDs. Only an SMS row
  still holding its own rejected ID changes; its status and MSG91 SMS template ID stay, and an ID staff set is kept.
  The variables are the same in number, kind and order, so the senders are unchanged.
- **Sale and launch.** The event sender sends the key of its event's kind, `sale_announcement` or
  `new_launch_announcement` (see What each sender fills). The earlier-parcel emails still go under the shipped and
  delivered keys.
