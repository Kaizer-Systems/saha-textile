---
title: Email Templates for MSG91
description: The 28 HTML email templates registered with MSG91, the rules each must pass, and how the registrable source is built.
status: scaffolded
audience: [backend, operator]
last_verified: '2026-12-02'
source_of_truth:
    - packages/email-templates/src/templates.mjs
    - packages/email-templates/src/layout.mjs
    - packages/email-templates/src/check.mjs
    - packages/email-templates/src/build.mjs
    - packages/email-templates/test/templates.test.mjs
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

The three gift card templates are described in [Gift cards](/business-flows/gift-cards#issuing-and-sending); `gift_card_received` and `gift_card_reminder` also need their text-message forms registered as DLT templates with MSG91. `order_payment_link` and `payment_receipt` serve admin orders; `order_extra_delivery` serves a split shipment's extra delivery charge. `order_confirmed` has a `business_line` variable, empty for a personal order, that shows a "Business" row for an order bought as a business. Each template is registered with MSG91 as `<name>_v1`, so a change made in development never reaches customers until a new version is registered. When a template is registered, its MSG91 id goes in the notification templates collection, and which messages go out on each order step is listed in [Admin ordering, zones and payments](/business-flows/admin-ordering-and-zones#customer-messages).

## Rules every template passes

`checkTemplate` runs on every template and subject, in the package's tests and in its build:

- Handlebars only as MSG91 supports it: `{{name}}`, `{{#if}}` / `{{else}}`, `{{#unless}}`, `{{#each}}` and `{{@root.x}}`. MSG91 has no comparison helpers, so the server sends simple yes/no values.
- No scripts, forms, iframes or background images; every image is a PNG or JPG at an absolute address, with alt text.
- Transactional emails carry no promotion and no unsubscribe link; marketing emails (the newsletter and shop event announcements) carry one and go only to people who agreed.
- A 25-line order confirmation stays well under Gmail's ~102 KB clipping limit.

## Building the registrable source

```bash
pnpm --filter @saha-textile/email-templates build
```

The build writes `dist/<name>_v1.html` (git-ignored) with the per-environment marks kept: `[[shop_origin]]`, `[[admin_origin]]`, `[[legal_name]]` and `[[shop_address]]`. `fillTokens` fills them for one environment just before a template is registered, so no address is typed into MSG91 by hand. The one designed piece is the shared layout in `layout.mjs`: the shop's full logo, the Pay button's red and the top bar's blue, and a footer that says why the email was sent.
