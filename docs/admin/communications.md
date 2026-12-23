---
title: Communications
wide: true
description: The Settings › Communications screen, the list of messages and channels, the rules the API applies to each switch, and how every sender obeys them.
status: implemented
audience: [beginner, frontend, backend]
last_verified: '2026-12-23'
source_of_truth:
    - packages/contracts/src/communication-use.ts
    - packages/core-domain/src/communications/communication-rules.ts
    - packages/core-domain/src/ports/communication-switch.repository.ts
    - packages/adapters-db-mongo/src/repositories/communication-switch.repository.ts
    - apps/api/src/communications
    - apps/api/src/infra/notification-factory.ts
    - packages/adapters-notifications-msg91/src/msg91-notification.adapter.ts
    - apps/admin/src/app/features/setting/communications
---

# Communications

Settings › Communications (`/setting/communications`) decides which channels carry each message the shop sends: email, SMS and WhatsApp. It is one table with a heading row per group (account and security, orders, shop updates, marketing) and one switch per message and channel.

Reading needs `setting.index`; changing a switch needs `setting.edit`. The routes are `GET` and `PUT /admin/communications`.

## The list of messages

`COMMUNICATION_USES` in `packages/contracts/src/communication-use.ts` holds twenty-four messages: nine in **account and security**, eleven in **orders** (including an item on backorder, an item sold out before payment with the order refunded, payment requests and receipts, shipping, delivery, cancellation, refunds and the tax invoice), two in **shop updates** (`question_answered`, `back_in_stock`) and two in **marketing** (`sale_launch_announcement`, `newsletter`). The list is fixed in code because each row is a message the code sends; the admin only switches channels on and off. Each cell has:

| Field       | Meaning                                                                                   |
| ----------- | ----------------------------------------------------------------------------------------- |
| `available` | False when the channel cannot carry the message at all (the newsletter is email only)     |
| `on`        | The recommended start state                                                               |
| `risk`      | `none`, `warning` (cost, promotional route or marketing rate) or `danger` (security risk) |
| `reasonKey` | Translation key of the reason shown on the i mark and in the password popup               |

The red (`danger`) cells are email verification and staff invitation by SMS or WhatsApp. They stay off and cannot be switched on: both links prove that a person owns an email address, and sending them to a phone would skip that proof.

## Stored state

`communicationSwitches` holds one row per message and channel that an operator changed, with `_id` `<use>.<channel>`, the new state, who changed it and when. A missing row means the recommended start state, so an empty database behaves like the table above without seeding. A red or unavailable cell reads as off whatever a row says: the lock is part of the rule, not of the data.

## Rules for a change

`decideCommunicationChange` in core decides every change; the API applies the same decision whatever the page sends.

- **Turning on a yellow cell** needs the operator's password. The API checks it with the same recent-password proof as Security Settings (`AdminSecurityService.confirmCurrentPassword`). The PIN is never accepted, whatever the operator's preferred sign-in method. A missing or wrong password answers `403 Invalid credentials`, never `401`, so the session is not signed out.
- **Turning off any cell**, and turning on a cell with no warning, needs no password.
- **Red and unavailable cells** are refused (`locked`, `unavailable`).
- **Code rows** (sign-up, sign-in, code before a sensitive change, code to a new email or mobile number): email cannot be turned off (`email_required`), and SMS and WhatsApp cannot both be off (`phone_channel_required`).

A refusal is a domain refusal: `400` with one issue whose `path` is `request` and whose `code` is the rule. The page shows its own translated sentence for each code. Every change that moves a switch writes an audit row, `communication.switch.change`, with the cell, the old and new state and whether a password was confirmed. The password itself is never stored or logged.

## Senders obey the switches

`CommunicationSendGate` maps the template a sender uses to its message and reads the switch:

| Template                                       | Message                                |
| ---------------------------------------------- | -------------------------------------- |
| `otp_register`, `otp_login`                    | `signup_code`, `signin_code`           |
| `otp_step_up`, `otp_change_contact`            | `step_up_code`, `new_contact_code`     |
| `contact_change_requested`                     | `contact_change_warning`               |
| `customer_activation`                          | `account_activation`                   |
| `password_reset`, `verify_email`               | `password_reset`, `email_verification` |
| `admin_invite`                                 | `staff_invitation`                     |
| `product_question_answered`, `back_in_stock`   | `question_answered`, `back_in_stock`   |
| `sale_announcement`, `new_launch_announcement` | `sale_launch_announcement`             |
| `newsletter_issue`, `newsletter_confirm`       | `newsletter`                           |
| `order_confirmed`, `order_payment_link`        | `order_confirmed`, `payment_request`   |
| `payment_receipt`, `payment_not_completed`     | `payment_receipt`, `payment_failed`    |
| `order_on_backorder`                           | `order_on_backorder`                   |
| `order_refunded_sold_out`                      | `order_refunded_sold_out`              |
| `order_shipped`, `order_delivered`             | `order_shipped`, `order_delivered`     |
| `order_cancelled`, `refund_processed`          | `order_cancelled`, `refund_processed`  |
| `tax_invoice`                                  | `tax_invoice`                          |

`buildNotificationPort` gives the gate to both senders, in the API and in the worker. The MSG91 sender checks the channel kill switch from [Notification settings](./notifications-settings.md) first, which takes precedence, then the gate; a message switched off is recorded in the outbox as `suppressed_use_disabled` and MSG91 is never called. The console sender used in development logs the same decision and returns the same status. A template not in the table is never gated. A job that sends many messages of one kind (the back-in-stock run) asks `stoppedNow` first, which reads the same two switches, the plan's remaining room and a disabled template without sending anything.

A message whose files cannot go (a file on a channel other than email, too many files or too large) is recorded as `failed` before any switch is read. The template is looked up by message and channel (`findByKey(templateKey, channel)`), so a message with an email row and an SMS row sends on each from its own row. A marketing message goes only when the person's own offer switch for that channel is on for exactly that address (a customer's consent record by their id, a guest's by the email); without it the send is recorded as `suppressed_no_consent`. WhatsApp has no offer switch, so a marketing WhatsApp message never goes, and a promotional SMS outside the allowed hours is stopped the same way.

With any number of API copies, a message reaches MSG91 once and the plan limit holds:

- **One send per idempotency key.** The outbox row is the claim: the sender writes it first, `queued`, under the key's unique index (`claimSend`). A second copy sending under the same key gets that row back, `queued` while the first is still sending, then its result, and never calls MSG91. A `failed` send can be tried again under the same key, on the same row. A row left `queued` by a copy that stopped is taken over 60 seconds after it was claimed, on the database's clock (`MSG91_SEND_CLAIM_MS`).
- **The plan's place is taken before sending.** One conditional write adds the send to the period's usage only while it stays within the plan limit (`reserveUsage`), so parallel sends never pass it; the losers are recorded as `suppressed_plan_limit`. A send MSG91 refuses, a network failure, or a message stopped after the reservation (no consent, a missing or disabled template) gives its place back (`releaseUsage`, never below zero), so only messages MSG91 took are counted.

Each email is sent from the address of its message's group. The API reads four settings, `MSG91_EMAIL_FROM_ACCOUNT`, `MSG91_EMAIL_FROM_ORDERS`, `MSG91_EMAIL_FROM_SHOP` and `MSG91_EMAIL_FROM_MARKETING`; a blank value falls back to the default address for that group, and a template outside the table sends as the account group.

## The page

The page reads the table from the API with TanStack Query (`injectCommunicationSettingsQuery`) and changes one cell at a time through `AdminCommunicationsGateway`. The answer to each change is the whole table as stored, which replaces the cached copy. A switch shows the stored state until the server agrees.

- A yellow i or red i sits at the switch's top right; its translated hover name is the reason.
- Turning on a yellow cell opens the password popup (built from the idle-lock modal pieces). A wrong password shows in the popup and the popup stays open.
- Red cells are disabled switches.
- Other refusals show as an error notice.

The table keeps its first column in place on narrow screens with the shared `table-sticky-first` class in `components/_table.scss`, with a dark-mode override in `themes/_dark.scss`.
