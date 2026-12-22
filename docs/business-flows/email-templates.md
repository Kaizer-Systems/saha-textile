---
title: Email Templates for MSG91
description: The 28 HTML email templates registered with MSG91, their names and look, the rules each must pass, and how the registrable HTML is built and filled.
status: scaffolded
audience: [backend, operator]
last_verified: '2026-12-22'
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
---

# Email templates for MSG91

`packages/email-templates` holds the shop's 28 email templates, in four groups:

| Group     | Templates                                                                                                                                                                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Account   | `otp_register`, `otp_login`, `otp_step_up`, `otp_change_contact`, `contact_change_requested`, `customer_activation`, `password_reset`, `verify_email`, `admin_invite`                                                                                  |
| Orders    | `order_confirmed`, `order_payment_link`, `order_extra_delivery`, `payment_not_completed`, `order_on_backorder`, `order_refunded_sold_out`, `order_shipped`, `order_delivered`, `order_cancelled`, `refund_processed`, `tax_invoice`, `payment_receipt` |
| Shop      | `product_question_answered`, `back_in_stock`, `gift_card_received`, `gift_card_to_give`, `gift_card_reminder`                                                                                                                                          |
| Marketing | `shop_event_announcement`, `newsletter_issue`                                                                                                                                                                                                          |

The three gift card templates are described in [Gift cards](/business-flows/gift-cards#issuing-and-sending); Gift cards go by email only (owner, 22 Dec 2026): their text-message forms are not registered, and the shop's gift card SMS are to be removed. `order_payment_link` and `payment_receipt` serve admin orders; `order_extra_delivery` serves a split shipment's extra delivery charge. `order_confirmed` has a `business_line` variable, empty for a personal order, that shows a "Business" row for an order bought as a business. Each template is registered with MSG91 as `email_<name>` (for example `email_otp_login`; `registeredName` in `register.mjs`), which is also its MSG91 id. The name starts with `email_` so it never mixes with the SMS templates, which are onboarded into MSG91 after their DLT approval, and it has no version suffix: a later change is saved in MSG91 as an edit of the same template, which MSG91 approves again, so a change made in development never reaches customers before that. When a template is registered, its MSG91 id goes in the notification templates collection, and which messages go out on each order step is listed in [Admin ordering, zones and payments](/business-flows/admin-ordering-and-zones#customer-messages).

## Rules every template passes

`checkTemplate` runs on every template and subject, in the package's tests and in its build:

- Handlebars only as MSG91 supports it: `{{name}}`, `{{#if}}` / `{{else}}`, `{{#unless}}`, `{{#each}}` and `{{@root.x}}`. MSG91 has no comparison helpers, so the server sends simple yes/no values.
- No scripts, forms, iframes or background images; every image is a PNG or JPG at an absolute address, with alt text.
- Transactional emails carry no promotion and no unsubscribe link; marketing emails (the newsletter and shop event announcements) carry one and go only to people who agreed.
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

Both check every template and subject first and write nothing when one fails. Each template becomes `email_<name>.html`, and `index.json` lists, in the brief's order (C1 to C28), each template's `key`, registered `name`, brief row `c`, `subject` (with its Handlebars, as MSG91 takes it), the `variables` it uses, its `file` and its size in `bytes`. Without `--env` the files go to `dist/` (git-ignored); with `--env production` to `dist/production/`, or to `--out`, read from the folder the command was typed in.

The marks and where their values come from:

| Mark                                              | Value                                                                                                                                                           |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[[shop_origin]]`, `[[admin_origin]]`             | the shop's and the admin's address                                                                                                                              |
| `[[logo_url]]`, `[[seal_url]]`                    | the permanent logo and seal files (below)                                                                                                                       |
| `[[legal_name]]`, `[[gstin]]`, `[[shop_address]]` | the online shop's trade name, GSTIN and principal place of business, as on its GST certificate (REG-06)                                                         |
| `[[store_list]]`                                  | made by `storeList(stores)` from the values file's `stores`, copied from Settings › Stores in display order; empty when there are none, so its heading goes too |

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
