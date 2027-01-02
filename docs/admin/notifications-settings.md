---
title: Notification settings
wide: true
description: Settings › Notification settings and Settings › Communications as one subject, covering the messages the shop sends, the template of each message on each channel, the three levels of switch, the plan limit, and what decides whether one message goes.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-31'
search_keywords: notifications notification settings communications email sms whatsapp msg91 template dlt template id kill switch channel transactional marketing plan limit message outbox suppressed
source_of_truth:
    - apps/admin/src/app/features/setting/notification-settings
    - apps/admin/src/app/features/setting/communications
    - apps/api/src/admin/admin-notifications.controller.ts
    - apps/api/src/admin/admin-notifications.service.ts
    - apps/api/src/communications
    - packages/contracts/src/notification.ts
    - packages/contracts/src/communication-use.ts
    - packages/core-domain/src/communications/communication-rules.ts
    - packages/adapters-notifications-msg91/src/msg91-notification.adapter.ts
---

# Notification settings

The shop sends emails and text messages to customers and staff: sign-in codes, order updates, receipts, offers. Two Settings screens decide what goes out and how. **Settings › Notification settings** holds the provider's state, a switch for each channel, and the template of each message on each channel. **Settings › Communications** holds a switch for each message on each channel. This page explains how the two fit together and describes the Notification settings screen; the Communications screen has its own page, [Communications](./communications.md).

Both screens are read with `setting.index` (See Settings pages) and changed with `setting.edit` (Change Settings).

## Concepts

| Word           | Meaning                                                                                                                                                                    |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Channel        | `email`, `sms` or `whatsapp`.                                                                                                                                              |
| Category       | `transactional` (codes, orders, payments, security) or `marketing` (offers, sent only to people who agreed).                                                               |
| Message        | One thing the shop sends, named by a key such as `otp_login` or `order_shipped`. The code decides when a message is sent; the settings decide on which channels it may go. |
| Template       | A message's row for one channel. It holds the status and the IDs under which the message's text is registered with the provider. The text itself lives with the provider.  |
| Channel switch | One switch per channel and category, six in all. Off stops every message of that category on that channel.                                                                 |
| Message switch | One switch per message and channel, on the Communications screen.                                                                                                          |
| Plan limit     | The number of messages a channel and category may send in the period. Empty means not counted against a limit.                                                             |

## What decides whether a message goes

Every send passes the same checks, in this order. The first one that stops it is recorded on the message's row in the outbox, and the provider is not called. The table says where each stop is set; the sender's own steps, its statuses and how a message is sent only once are on [Notifications](../backend/notifications.md#what-a-send-checks-in-order).

| Check                                                                                     | Stops the send as                | Set in                                                                        |
| ----------------------------------------------------------------------------------------- | -------------------------------- | ----------------------------------------------------------------------------- |
| Files that cannot go: a file on a channel other than email, too many files, or too large  | `failed`                         | The code that sends                                                           |
| The channel switch for the message's category is off                                      | `suppressed_channel_disabled`    | Notification settings                                                         |
| The message switch for this channel is off                                                | `suppressed_use_disabled`        | Communications                                                                |
| By SMS only: the number is of a country we don't offer                                    | `suppressed_country_not_offered` | [Countries we don't offer](./countries-not-offered.md)                        |
| The plan limit for the channel and category has no room, except for a security message    | `suppressed_plan_limit`          | The plan limit                                                                |
| Marketing only: the person's own offer switch for this channel is not on for this address | `suppressed_no_consent`          | The customer, see [Marketing consent](../business-flows/marketing-consent.md) |
| Marketing by SMS only: the time is outside the hours promotional SMS may be delivered     | `suppressed_no_consent`          | [Offer SMS hours](./offer-sms-hours.md)                                       |
| No template row exists for the message on this channel                                    | `failed`                         | Notification settings                                                         |
| Marketing only: the template's status is not Approved                                     | `suppressed_no_consent`          | Notification settings                                                         |
| The template's status is Disabled                                                         | `failed`                         | Notification settings                                                         |
| The template has no provider ID for the channel                                           | `failed`                         | Notification settings                                                         |

A message that passes all of them is handed to the provider and recorded as `sent`, or `failed` with the provider's reason.

A transactional message is sent from a template in any status except Disabled; only marketing messages wait for Approved. A marketing message never goes by WhatsApp, which has no offer switch.

## The Notification settings screen

**Settings › Notification settings** (`/setting/notifications`) has four parts.

### Provider

A panel names the provider (`msg91`, or `console` where messages are only logged), whether it is configured, the sending address of account emails, and whether a sender ID, an email domain and a WhatsApp number are set. The provider's key is a server setting. It is never shown, typed or stored on this screen.

### Channel kill-switches

One row per channel and category: **Channel**, **Category**, **Enabled**, **Used this period**, **Count starts again**, **Plan limit** and **Turn off at the limit**. The six rows are created, all enabled, counted by the month and with no limit, the first time the list is read. Each change saves at once and writes the audit line `notification.channel.toggle`. [Plan limits and use](#plan-limits-and-use) says what the last four do.

Use a kill-switch to stop a whole channel quickly, for example all marketing SMS. Use the Communications screen to stop one message on one channel.

### Notification templates

One row per message, grouped as **Account**, **Orders**, **Shop** and **Offers**. The **SMS** and **Email** columns each show that channel's status and ID, or **Not used** when the message has no row on that channel. **Edit** loads the message into the form under the table.

| Status                   | Stored as          | Effect on sending                     |
| ------------------------ | ------------------ | ------------------------------------- |
| **Draft**                | `draft`            | Sent, unless the message is marketing |
| **Waiting for approval** | `pending_approval` | Sent, unless the message is marketing |
| **Approved**             | `approved`         | Sent                                  |
| **Disabled**             | `disabled`         | Not sent; recorded as `failed`        |

### Add or edit a message

The form saves one message with all its channels in one step. It writes the boxes of this form and nothing else of the message, and is refused when somebody else saved the message since the form was filled ([API](#api)).

| Field                                   | Rule                                                                                                                                 |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **Key**                                 | Required. Lowercase letters, digits and underscores, starting with a letter, up to 64 characters. The key is what the code sends by. |
| **Name**                                | Required, up to 120 characters. Copied onto every channel row of the message.                                                        |
| **Category**                            | `transactional` or `marketing`. Copied onto every channel row.                                                                       |
| **SMS** › **Status**                    | **Not used**, or one of the four statuses.                                                                                           |
| **SMS** › **DLT header ID**             | The sender header registered on the DLT portal, up to 32 characters.                                                                 |
| **SMS** › **DLT template ID**           | The template's ID on the DLT portal, up to 64 characters.                                                                            |
| **SMS** › **MSG91 SMS template ID**     | The ID MSG91 gives the template once the DLT-approved text is added there. An SMS is sent by this ID.                                |
| **Email** › **Status**                  | **Not used**, or one of the four statuses.                                                                                           |
| **Email** › **MSG91 email template ID** | The ID of the email template in MSG91. An email is sent by this ID.                                                                  |
| **WhatsApp template ID**                | The approved WhatsApp template's name. A WhatsApp row is added only when an ID is given.                                             |

What a save does:

- A channel set to **Not used** adds nothing, and a row that channel already has stays as it is. A row is never deleted here; set its status to **Disabled** to stop it.
- The rows of the message are written in one transaction, each with its own audit line `notification.template.upsert` that records the status and IDs before and after.
- An empty ID box is stored as no ID. A send on that channel then fails until the ID is filled in.

#### Register a text message

1. Register the text on the DLT portal and wait for its approval.
2. Add the approved template in MSG91 and copy the ID MSG91 gives it.
3. In **Notification templates**, press **Edit** on the message (or fill in the form with its key for a message that has no row).
4. Under **SMS**, set the status, the DLT header ID, the DLT template ID and the MSG91 SMS template ID, and press **Save**.
5. On **Settings › Communications**, switch SMS on for the message.

The email templates, their registered names and how their HTML is built are on [Email templates for MSG91](../business-flows/email-templates.md).

## The messages

The screen lists these messages, in this order. The last column is the row of the Communications screen that switches the message; a message with no row there is never stopped by a message switch.

| Key                         | Group   | Communications row                                |
| --------------------------- | ------- | ------------------------------------------------- |
| `otp_register`              | Account | Sign-up code                                      |
| `otp_login`                 | Account | Sign-in code                                      |
| `otp_step_up`               | Account | Code before a sensitive account change            |
| `otp_change_contact`        | Account | Code to a new email or mobile number              |
| `contact_change_requested`  | Account | Warning to the old email or mobile number         |
| `customer_activation`       | Account | Account activation (account created by staff)     |
| `password_reset`            | Account | Password reset link                               |
| `verify_email`              | Account | Email verification link                           |
| `admin_invite`              | Account | Staff invitation to the admin                     |
| `order_confirmed`           | Orders  | Order confirmed                                   |
| `payment_not_completed`     | Orders  | Payment did not go through                        |
| `order_on_backorder`        | Orders  | Item on backorder, with dispatch date             |
| `order_refunded_sold_out`   | Orders  | Item sold out before payment, order refunded      |
| `order_shipped`             | Orders  | Order shipped, with tracking link                 |
| `order_shipped_part`        | Orders  | None                                              |
| `order_delivered`           | Orders  | Order delivered                                   |
| `order_delivered_part`      | Orders  | None                                              |
| `order_cancelled`           | Orders  | Order cancelled                                   |
| `refund_processed`          | Orders  | Refund processed                                  |
| `tax_invoice`               | Orders  | Tax invoice                                       |
| `payment_reminder`          | Orders  | Payment reminder for an invoice on credit         |
| `order_payment_link`        | Orders  | Payment request (sent only when staff press Send) |
| `order_extra_delivery`      | Orders  | None                                              |
| `payment_receipt`           | Orders  | Payment received (receipt)                        |
| `product_question_answered` | Shop    | Product question answered                         |
| `back_in_stock`             | Shop    | Back in stock                                     |
| `gift_card_received`        | Shop    | None                                              |
| `gift_card_to_give`         | Shop    | None                                              |
| `gift_card_reminder`        | Shop    | None                                              |
| `sale_announcement`         | Offers  | Sale or launch announcement                       |
| `new_launch_announcement`   | Offers  | Sale or launch announcement                       |
| `newsletter_issue`          | Offers  | Newsletter                                        |

A message saved under a key that is not in this list appears after them: under Offers when its category is marketing, otherwise under Account. The newsletter's email that asks a person to confirm their address, `newsletter_confirm`, is one of these: it is transactional, so it stands under Account, and the **Newsletter** row of the Communications screen switches it.

## API

| Method       | Path                             | Permission                      | What it does                                                                                  |
| ------------ | -------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------- |
| `GET`        | `/admin/notifications/provider`  | `setting.index`                 | The provider's state, without any secret                                                      |
| `GET`        | `/admin/notifications/channels`  | `setting.index`                 | The six channel rows with their switches, limits and use                                      |
| `PATCH`      | `/admin/notifications/channels`  | `setting.edit`                  | Changes one row: the switch, the plan limit, its period, what it does, the warning percentage |
| `GET`        | `/admin/notifications/usage`     | `setting.index`                 | Use against the plan per row, with `nearLimit`                                                |
| `GET`        | `/admin/notifications/templates` | `setting.index`                 | Every template row                                                                            |
| `PUT`        | `/admin/notifications/templates` | `setting.edit`                  | Saves one row, for one message and channel                                                    |
| `PUT`        | `/admin/notifications/messages`  | `setting.edit`                  | Saves one message with its SMS, email and WhatsApp rows, as the form does                     |
| `GET`, `PUT` | `/admin/communications`          | `setting.index`, `setting.edit` | The message switches; see [Communications](./communications.md)                               |

Both `PUT` routes name the copy their form was filled from (`expectedUpdatedAt`) and refuse an older one with `409 stale_revision`: the page says "Someone else saved this first. Reload to see their changes." and keeps what was typed. A new message under a key that is already in the list is refused the same way.

The shapes are in `packages/contracts/src/notification.ts`. The settings are the whole company's and are the same at every location.

## Stored state

| Collection                    | Holds                                                                                                |
| ----------------------------- | ---------------------------------------------------------------------------------------------------- |
| `notificationChannelSettings` | The six channel rows: the switch, the plan limit, its period, the count used, the warning percentage |
| `notificationTemplates`       | One row per message and channel                                                                      |
| `communicationSwitches`       | One row per message switch an operator changed                                                       |
| `messageOutbox`               | One row per message sent or stopped, with its status. The address is stored as a hash                |

## Plan limits and use

`usedThisPeriod` counts the messages the provider accepted on a channel and category. With a plan limit set, a send is refused as `suppressed_plan_limit` once the count would pass it. `GET /admin/notifications/usage` marks a row `nearLimit` when its use reaches the warning percentage of the limit (80 unless changed).

**Count starts again** (`planPeriod`) sets how often the count goes back to nothing: every day, every Monday or every month, at midnight India time. The date under it (`periodResetAt`) is the next start; a new choice counts from today. The timed job `notification-plan-round` starts each period within a minute, once, whichever API copy runs it.

What reaching the limit does is the tick **Turn off at the limit** (`autoDisableAtLimit`):

| Tick | At the limit                                                                                                                                  |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Off  | Messages of that channel and category are held back, and go again by themselves when the count starts again                                   |
| On   | The job turns the row's **Enabled** off, with the audit line `notification.channel.stopped_at_limit`; it stays off until a person turns it on |

A row turned off by its limit says so with the date. Turning it on again while its limit is still used up is refused (`notification_limit_reached`): raise the limit first, or wait for the count to start again.

### Security messages and the limit

A limit never holds a security message: a sign-in, sign-up or step-up code, a code for a new address and the warning about it, a password reset, an account activation or a staff invitation. These are counted in **Used this period** like any other message, so the count can pass the limit. A channel that its limit turned off still sends them; its row says so and offers **Stop those too**. Only a person stops them, by turning the channel off here or the message off in Settings › Communications.

What a message is for is its `purpose` (`security` or `business`) in `COMMUNICATION_USES` (`packages/contracts/src/communication-use.ts`). A new message states its purpose there.

## Limitations

- The screen has no field for the warning percentage, which is changed through `PATCH /admin/notifications/channels`.
- WhatsApp has one field on the form and no column in the table.
