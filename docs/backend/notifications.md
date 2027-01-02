---
title: Notifications
wide: true
description: How the system sends email and SMS through NotificationPort - the MSG91 adapter and its stand-ins, what a send checks in order, the switches by channel and by message, one template row per message and channel, consent and hours for offers, the outbox and send-once keys, delivery reports, short links and held offer SMS.
status: implemented
audience: [backend, operator]
last_verified: '2027-01-02'
search_keywords: notifications NotificationPort MSG91 email SMS WhatsApp template DLT sender SAHAT outbox messageOutbox idempotency key send once claim kill switch plan limit communications switch group consent marketing offer promotional hours held SMS short link attachment console provider sandbox delivery report webhook undelivered MSG91_RECEIPT_TOKEN waiting message waitingMessages waiting-message-round lost message server stopped late
source_of_truth:
    - packages/core-domain/src/ports/notification.port.ts
    - packages/core-domain/src/ports/governance.repository.ts
    - packages/core-domain/src/ports/held-offer-sms.repository.ts
    - packages/core-domain/src/communications/communication-rules.ts
    - packages/core-domain/src/communications/delivery-reports.ts
    - packages/core-domain/src/consent
    - packages/core-domain/src/templates/promotional-hours.ts
    - packages/contracts/src/notification.ts
    - packages/contracts/src/communication-use.ts
    - packages/adapters-notifications-msg91/src
    - packages/adapters-db-mongo/src/models/governance.model.ts
    - packages/adapters-db-mongo/src/repositories/governance.repository.ts
    - apps/api/src/delivery-reports
    - apps/api/src/infra/notification-factory.ts
    - apps/api/src/infra/waiting-messages.ts
    - apps/api/src/admin-orders/late-order-notices.ts
    - apps/api/src/auth/contact-change-notices.ts
    - apps/api/src/infra/console-notification.adapter.ts
    - apps/api/src/infra/unavailable-notification.adapter.ts
    - apps/api/src/sandbox/sandbox-outbox.adapters.ts
    - apps/api/src/admin/admin-notifications.controller.ts
    - apps/api/src/admin/admin-notifications.service.ts
    - apps/api/src/communications
    - apps/api/src/events/event-messenger.ts
    - apps/api/src/events/held-offer-sms.job.ts
---

# Notifications

Every message the system sends to a person (a sign-in code, an order update, a gift card, an offer) leaves through one port, `NotificationPort`. The MSG91 adapter behind it decides whether the message may go, sends it, and records the attempt. A caller says what to send and to whom; it never talks to the provider. This page is for a developer who adds or changes a message and for an operator who needs to know why one did or did not go.

## The parts

| Part                    | Code                                                                 | What it does                                                                                          |
| ----------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `NotificationPort`      | `packages/core-domain/src/ports/notification.port.ts`                | `send(message)` and `isChannelEnabled(channel, category)`                                             |
| `NotificationSendCheck` | The same file                                                        | `stoppedNow(kind)`: whether a kind of message would be tried at this moment, without sending          |
| MSG91 adapter           | `packages/adapters-notifications-msg91`                              | The checks, the outbox row, and MSG91's email, SMS and WhatsApp APIs                                  |
| Message switches        | `packages/core-domain/src/communications`                            | `CommunicationSendGate`: Settings › Communications, one switch per message and channel                |
| Offer rules             | `packages/core-domain/src/consent`, `templates/promotional-hours.ts` | Who has agreed to offers, and the hours an offer SMS may be delivered                                 |
| Composition             | `apps/api/src/infra/notification-factory.ts`                         | `buildNotificationPort`: one choice of adapter for the API and the worker                             |
| Email templates         | `packages/email-templates`                                           | The HTML registered with MSG91; see [Email templates for MSG91](../business-flows/email-templates.md) |

## Words used here

| Word         | Meaning                                                                                                                           |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Channel      | `email`, `sms` or `whatsapp`                                                                                                      |
| Category     | `transactional` (codes, orders, payments, security) or `marketing` (offers, which need the person's consent)                      |
| Message      | One thing the shop says, named by its template key, such as `otp_login` or `order_shipped`                                        |
| Template row | The stored row of one message on one channel (`notificationTemplates`), holding the provider's template id and a status           |
| Group        | `account`, `orders`, `shop` or `marketing`: decides the From address of an email and the heading a message sits under in Settings |
| Outbox       | `messageOutbox`: one row per attempt, with the destination stored only as a SHA-256 hash                                          |
| Send key     | The `idempotencyKey` a caller gives so that a message goes at most once                                                           |

## A message request

```ts
await notifications.send({
	channel: 'email',
	category: 'transactional',
	templateKey: 'order_shipped',
	destination: buyerEmail, // an email address or an E.164 phone number
	userId: buyerId, // when the message belongs to a known account
	idempotencyKey: `order:${orderId}:order_shipped:email:${step}`,
	variables: { order_number: 'ST-000123', order_url: orderUrl },
});
```

- **`templateKey`, never a body.** The words of an SMS live with the provider under their DLT approval, and an email's HTML is registered with MSG91. The system stores the approved ids and sends variables.
- **`variables`** fill the template. Text and numbers go to every channel. A list (an order's items) and a yes or no flag are for email templates only; the SMS and WhatsApp senders drop them. Variables never carry a secret or card data, and no adapter logs them: codes and reset links travel there.
- **`destination`** is handed to the provider and nowhere else. Logs and the outbox hold its hash.
- **`attachments`** are files for an email, sent as the files themselves; see [Email](#email).

The answer is `{ status, providerMessageId, outboxEntryId }`. A message that was stopped by a switch or by missing consent is a normal outcome with its own status, not an error, so a caller never has to treat a switched-off message as a failure.

## Which adapter sends

`buildNotificationPort` picks one implementation at start, the same way in the API and in the worker:

| Condition                                                                                        | Adapter                          | Behaviour                                                                                                 |
| ------------------------------------------------------------------------------------------------ | -------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Sandbox mode                                                                                     | `SandboxNotificationOutbox`      | Sends nothing. Records each message, with the destination masked, in the sandbox's "Would have sent" list |
| `NOTIFICATION_PROVIDER=msg91` and `MSG91_AUTH_KEY` set                                           | `Msg91NotificationAdapter`       | Sends through MSG91 with every check on this page                                                         |
| `msg91` on a deployed server whose key was left blank on purpose                                 | `UnavailableNotificationAdapter` | Refuses every message and records it as `failed`, so nothing claims that a code went out                  |
| `NOTIFICATION_PROVIDER=console` (the default), or `msg91` without a key on a developer's machine | `ConsoleNotificationAdapter`     | Logs that a message would be sent, with the destination hashed and the variables left out; answers `sent` |

A deployed server refuses to start with the console provider, and without the key unless the release leaves it blank deliberately. The console and sandbox adapters still obey Settings › Communications and Settings › Countries we don't offer, so a switched-off message, and an SMS to such a country, behave the same everywhere.

## What a send checks, in order

The MSG91 adapter runs these steps for every message. The first that stops the message decides its status.

1. **Claim the outbox row.** With a send key, `claimSend` writes the row first, as `queued`, under the key's unique index. A second caller with the same key gets that row back and never reaches MSG91. Without a key the row is appended.
2. **Files.** A message whose files cannot go (a file on SMS or WhatsApp, more than 10 files, more than 10 MB together, a file without a plain name or a content type) is `failed` with the reason. This is the caller's mistake, so it is checked before any switch.
3. **The channel switch.** The channel is off for this category (Settings › Notifications): `suppressed_channel_disabled`. A channel its own limit turned off (`stoppedAtLimitAt` is set) still carries security messages; one a person turned off carries nothing.
4. **The message switch.** The message is off on this channel (Settings › Communications): `suppressed_use_disabled`.
5. **The number's country, for an SMS.** The number belongs to a country on Settings › Countries we don't offer: `suppressed_country_not_offered`, with the note "country not offered". It holds for every SMS, a security code included, because MSG91 has no route there. The message's email is its own send and still goes. The rule is one small module, `smsCountryNotOffered` (`packages/core-domain/src/countries/sms-country.ts`), which the MSG91 adapter, the console adapter and the sandbox's outbox all call.
6. **The plan.** One conditional write takes a place in the period's plan (`reserveUsage`). When the plan is used up: `suppressed_plan_limit`. A security message (`purpose: 'security'` in `COMMUNICATION_USES`) is counted (`incrementUsage`) and goes whatever the limit says.
7. **Consent, for a marketing message.** The person's own switch for this channel must be on for exactly this address; otherwise `suppressed_no_consent`. A marketing SMS outside the promotional hours is stopped with the same status and the note "Outside promotional SMS hours". A marketing WhatsApp message never goes.
8. **The template row** of this message on this channel. No row: `failed`. A marketing template that is not `approved`: `suppressed_no_consent`. A row set to `disabled`: `failed`. A row without the provider's template id: `failed`, "Provider template id missing".
9. **MSG91.** The channel's API is called with a 15-second limit. MSG91's answer decides `sent` or `failed`; an answer with HTTP 200 that says no (`hasError`, a `status` other than `success`, `type: "error"`) is a failure.
10. **Give the place back.** Any outcome other than `sent` returns the place taken in step 6 (`releaseUsage`), so only messages MSG91 took count against the plan.

### Statuses

| Status                           | Meaning                                                                                  | Counts against the plan |
| -------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------- |
| `queued`                         | The row is claimed and the send is under way                                             | —                       |
| `sent`                           | MSG91 accepted the message; `providerMessageId` holds its id                             | Yes                     |
| `failed`                         | Refused before or by MSG91; `errorMessage` says why                                      | No                      |
| `suppressed_channel_disabled`    | The channel is off for the category                                                      | No                      |
| `suppressed_use_disabled`        | The message is off on the channel                                                        | No                      |
| `suppressed_country_not_offered` | An SMS to a number of a country we don't offer                                           | No                      |
| `suppressed_plan_limit`          | The period's plan is used up                                                             | No                      |
| `suppressed_no_consent`          | A marketing message without consent, outside the hours or without an approved template   | No                      |
| `delivered`                      | MSG91's delivery report says the message reached the phone or mailbox                    | Yes                     |
| `undelivered`                    | Accepted by MSG91, then not taken by the carrier or mail server; `errorMessage` says why | Yes                     |

## The two levels of switch

**By channel and category** (`notificationChannelSettings`, Settings › Notifications). Six rows: each channel for transactional and for marketing. A row holds `enabled`, an optional `planLimit` for the period with `usedThisPeriod`, the period itself (`planPeriod`: day, week or month) with its next start (`periodResetAt`), `autoDisableAtLimit`, and `warnThresholdPct` (80 by default), from which the usage list marks a row as near its limit. A missing row counts as enabled; the list creates the six rows the first time it is read. This switch is the kill switch: turned off by a person, it wins over everything else. A person's own choice of on or off clears `stoppedAtLimitAt`, the mark the limit's turn-off leaves.

**By message and channel** (`communicationSwitches`, Settings › Communications). `COMMUNICATION_USES` in `packages/contracts/src/communication-use.ts` lists every message the shop sends with its group, its purpose (`security` or `business`) and, per channel, whether the channel can carry it, the recommended state, and the risk of switching it on. `TEMPLATE_USE` in `communication-rules.ts` maps each template key to its message. A stored row exists only for a switch someone changed; a missing row means the recommended state. A template key that is not in the map is never stopped by this level. [Communications](../admin/communications.md) describes the rules for changing a switch: the password for a risky cell, the cells that can never be switched on, and the code rows that must keep a channel.

## Templates: one row per message and channel

`notificationTemplates` has a unique index on `key` and `channel`, so a message has at most one email row, one SMS row and one WhatsApp row, each with its own status and ids. A send reads the row of the channel it goes by.

| Field                                | Channel  | Meaning                                                                           |
| ------------------------------------ | -------- | --------------------------------------------------------------------------------- |
| `key`, `channel`, `category`, `name` | All      | The message, its channel, its category and the name staff see                     |
| `status`                             | All      | `draft`, `pending_approval`, `approved` or `disabled`                             |
| `emailTemplateId`                    | Email    | The MSG91 email template id, `saha_textile_email_<key>`, sent as `template_id`    |
| `msg91SmsTemplateId`                 | SMS      | The MSG91 SMS template id, given when the DLT-approved template is added at MSG91 |
| `dltHeaderId`, `dltTemplateId`       | SMS      | The DLT sender and template id, kept for staff; never sent                        |
| `whatsappTemplateId`                 | WhatsApp | The approved WhatsApp template name                                               |

The provider's id is always read from the row (`templateProviderId` in core) and never worked out from the key, so a message that is not registered fails before MSG91 is called instead of reaching it under a guessed name. A transactional message sends from a row in any status except `disabled`; a marketing message needs `approved`.

### Messages that cannot go yet

`SENT_MESSAGES` in `packages/core-domain/src/communications/message-readiness.ts` lists every template key the code sends, with the channels it goes by. `messagesNotReady` compares it with the template rows and the message switches: a message that is on for a channel, and has no `approved` row with the provider's id there, cannot go. The setup check `message_templates_missing` puts one row for each such channel on the worklist's [Setup to finish](../admin/worklist.md) tab and names the messages; WhatsApp is left out because no message is sent there.

Before a page promises a code or a link, the sender's `canGo` (`NotificationReadiness`) says whether that message can leave at all. The result of a send carries `providerAsked` with `failed` when MSG91 was asked, so a caller can tell a refusal that may have cost something from a message that never left.

Settings › Notifications edits one message with all its channels in one transaction (`PUT /admin/notifications/messages`): the name and category go on every row of the message, a box left "Not used" adds nothing, a save writes only the ids and texts it was sent and leaves the rest of the row as it stands, and a row is stopped by setting it to `disabled`, never deleted. The save names the copy its form was filled from: `expectedUpdatedAt`, the newest `updatedAt` of the message's rows (`messageSavedAt`), `null` for a new message. When somebody else saved the message since, or added one under the same key, it is refused with `409 stale_revision`. Every save writes an audit line per row (`notification.template.upsert`).

## Email

- **From address by group.** An email leaves from the address of its message's group: `MSG91_EMAIL_FROM_ACCOUNT`, `MSG91_EMAIL_FROM_ORDERS`, `MSG91_EMAIL_FROM_SHOP` or `MSG91_EMAIL_FROM_MARKETING`. A blank setting takes the group's default address, and a template outside the map sends as `account`.
- **The call.** `POST https://control.msg91.com/api/v5/email/send` with the template id, the variables and, when set, `MSG91_EMAIL_DOMAIN`. Text and numbers go as text; lists and flags go as JSON values, so a template's `#each` and `#if` work.
- **Attachments.** Files travel with the send as base64 data, never as a public link. One email carries at most 10 files and 10 MB together; each needs a plain file name of up to 255 characters and a content type. Files and their names are neither stored nor logged.
- **Links.** Every link in a message is built by the server from the deployment's own shop or admin address, so an email sent from staging opens staging.

[Email templates for MSG91](../business-flows/email-templates.md) lists the templates, what each sender fills, and how the registered HTML is built.

## SMS

- **The call.** `POST https://control.msg91.com/api/v5/flow` with the MSG91 SMS template id, the sender and one recipient with the variables. DLT allows text and numbers only.
- **The sender** belongs to the MSG91 template: each template version holds its own `sender_id`, `SAHAT` for ours. The call also carries `sender` from `MSG91_SENDER_ID` (blank means `SAHAT`), for every number alike; MSG91's current Send SMS reference (updated 29 Oct 2026) does not list that field.
- **Which numbers.** Order, payment-link, gift card and activation SMS go to a mobile in any country (owner, 24 Dec 2026) except the [countries we don't offer](../admin/countries-not-offered.md). Core's `smsDestination` takes `+` and 8 to 15 digits, holds an Indian number to +91 and 10 digits starting 6 to 9, and reads a bare Indian mobile as +91.
- **Numbers abroad** go with the same call and the same template id: MSG91 finds the country from the number, so no route or country is sent. MSG91's documents do not say which sender a number abroad sees on a template that holds `SAHAT`; the intended result is `SAHAT` on Indian numbers only and MSG91's default sender elsewhere.
- **The number** is sent as digits only, country code first.
- **Short links.** A DLT variable holds about 30 characters, and a page address is longer. When any variable of the SMS is a whole web address (`https://…`), the send carries `short_url: "1"` and MSG91 puts its short link in place of the address; the customer lands on the shop's page. Every other SMS carries `short_url: "0"`, so a code is never rewritten. The choice is made for each send. Emails keep the full address.
- **The message's id.** MSG91 answers a send it took with `{ "message": "<id>", "type": "success" }`. The row keeps `message` as `providerMessageId` only when the answer says `success` and the whole value is 24 hexadecimal characters, so the words of another answer are never kept as an id; otherwise the row keeps none. An email row keeps the email answer's `data.unique_id`.

## WhatsApp

The adapter can send an approved WhatsApp template through MSG91 from the number in `MSG91_WHATSAPP_NUMBER`. First-run setup and the data migrations give no row a WhatsApp template id; a WhatsApp row is added only when staff enter one, and a send on that channel for a message without a row is `failed`. A marketing message never goes by WhatsApp, because a person has no offer switch for that channel.

## Offers: consent and hours

A marketing message is sent only when both of these hold at the moment of sending:

- **The person's own switch.** `offerAllowedTo` reads the marketing consent record (a customer's by id, a guest's by email): the switch for this channel is on, for exactly this address. An offer SMS goes to a mobile of any country. The cookie box is never read for messages. [Marketing consent](../business-flows/marketing-consent.md) owns the record and its screens.
- **The number's sending window, for an SMS.** `SmsSendWindow.openFor` (given to the adapter as `smsWindow`) finds the number's country from its calling code and digits, that country's zones in `countryTimeZones`, its hours in the dated rule data of `promotionalSmsHours` (India's, the default, and the countries with hours of their own, each cut to the default in force that day) and its public holidays in `countryHolidays`, and answers whether the moment of sending is inside the hours in every one of the country's zones. With no window, no zone or no entry in force, no offer SMS goes. [Offer SMS by each country's hours](../business-flows/marketing-consent.md#offer-sms-by-each-countrys-hours) describes the data, and [Offer SMS hours](../admin/offer-sms-hours.md) the page that changes it.

### Held offer SMS

Every offer SMS is batched for its own number's window. `EventMessenger.announce`, run by the timed job `event-message` once an event is published, gives each person's SMS a row due at its window's opening (that moment when the window is open then) and then sends the emails.

1. **Batch.** One row per person goes into `heldOfferSms` under the key the send carries, `event:<eventId>:sms:<consentRecordId>`, with the number's country and zones and its due time. The key is unique, so batching twice batches once. The row keeps no phone number. A number with no window (`no_time_zone`, `no_promotional_hours`) or a sale that ends before its window opens (`event_ended`) is written as dropped at once.
2. **Release.** The timed job `held-offer-sms` runs every minute, all day, in one API copy at a time. It takes one due row in a conditional write, so two copies never take the same row.
3. **Read again.** The event must still be published and not over, and the person's SMS switch still on for their proven mobile. Otherwise the row is dropped with the reason: `event_not_published`, `event_ended` or `no_consent`. The number's window is worked out again: shut, the row waits for its next opening.
4. **Count, where the country limits it.** An entry with a daily limit (Vietnam and Bangladesh: 3) lets a number get at most that many offer SMS in any 24 hours. The run takes one of the number's places in `promotionalSmsCounts` under the send key, in one database write that every API copy shares, so two copies never give out the same place and a row taken over is counted once. With no place free, the row waits for the next one inside the hours. A place stays taken when the provider then refuses the SMS.
5. **Send.** The SMS goes through the port under the batched key, which runs every check on this page once more and claims the key.

A row left `sending` by a copy that stopped is taken over after five minutes and sent under the same key, so the outbox answers instead of a second SMS. Rows are kept after they end, as the record of what was held, sent and dropped.

## Sending once

Every part of the system runs as several copies, and a caller may retry. Two mechanisms keep a message from going twice:

- **The outbox row is the claim.** `claimSend` writes the row under the send key's unique index before MSG91 is called. A second caller gets the row back: `queued` while the first is still sending, then its result. A `failed` send may be tried again under the same key, on the same row. A row left `queued` by a copy that stopped is taken over 60 seconds after it was claimed, on the database's clock (`MSG91_SEND_CLAIM_MS`).
- **The plan is taken before sending.** `reserveUsage` adds to the period's count in one write, only while the count stays within the limit, so parallel sends never pass it. Security messages are counted without that condition, so the count can stand above the limit.

The timed job `notification-plan-round` (`apps/api/src/admin/notification-plan-round.ts`) keeps the periods. `startPeriod` puts a count back to nothing only while the row still carries the start it was read with, and `stopAtLimit` turns a used-up row off only while it is on and set to, so two copies do each once. The audit row is written in the same transaction as the switch. Saving a row from the admin writes only the fields a person chose (`saveChoices`), never the count.

| Sender                                             | Messages                                                                                                                                                                                          | Send key                                                                                                                                       |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `AuthService`                                      | `otp_register`, `otp_login`, `otp_step_up`, `otp_change_contact`, `password_reset`, `verify_email`                                                                                                | None: each code is a new message, limited by the code's own rules                                                                              |
| `ContactChangeService`, `CustomerLifecycleService` | `contact_change_requested`                                                                                                                                                                        | `contact_change:<changeId>:<its end>:<field>:<channel>`, or with the edit-log line's id for a change by staff                                  |
| `AdminInviteService`                               | `admin_invite`                                                                                                                                                                                    | `admin_invite:<inviteId>`                                                                                                                      |
| `ActivationLinks`                                  | `customer_activation`                                                                                                                                                                             | `customer_activation:<linkId>`                                                                                                                 |
| `OrderNoticesService`                              | `order_confirmed`, `order_shipped`, `order_delivered`, `order_cancelled`, `order_refunded_sold_out`, `refund_processed`, `payment_not_completed`, and `payment_receipt` for a payment on an order | `order:<orderId>:<template>:<channel>:<step>`                                                                                                  |
| `OrderNoticesService`                              | `payment_receipt` for a receipt on a business's customer account                                                                                                                                  | `receipt:<receiptId>:email`                                                                                                                    |
| `CreditRemindersService`                           | `tax_invoice`, when staff press Send tax invoice, and `payment_reminder`, by the timed job `credit-reminder-round` or when staff press Send a reminder now; both by email with the invoice's PDF  | `order:<orderId>:<template>:email:<invoiceId>:<which message>:<day>`                                                                           |
| `PaymentRequestsService`                           | `order_payment_link`, when staff press Send as SMS or Send as email                                                                                                                               | `order:<orderId>:order_payment_link:<channel>:<requestId>:<number of this send>`                                                               |
| `EventMessenger`                                   | `sale_announcement`, `new_launch_announcement`                                                                                                                                                    | `event:<eventId>:email:<consentRecordId>` and `event:<eventId>:sms:<consentRecordId>`                                                          |
| `GiftCardNotices`                                  | `gift_card_received`, `gift_card_to_give`, `gift_card_reminder`                                                                                                                                   | `giftCard:<cardId>:<channel>:first`; a card sent again, one key for each press of Resend; and `giftCardLot:<lotId>:remind:<30 or 7>:<channel>` |
| `ContentService`                                   | `product_question_answered`                                                                                                                                                                       | `question-answer:<questionId>`                                                                                                                 |
| `NewsletterService`                                | `newsletter_confirm`                                                                                                                                                                              | `newsletter_confirm:<subjectId>:<requestKey>`; the request gets a key of its own when it carries none                                          |
| `deliverStockAlerts` (worker)                      | `back_in_stock`                                                                                                                                                                                   | One key per alert                                                                                                                              |

The order, gift card and event senders catch a failed send, log the template and channel without the destination, and carry on: a message that cannot go never rolls back the order or the payment it reports. An order's messages also survive a server that stops; see [Messages that follow a change](#messages-that-follow-a-change).

### Messages that follow a change

A message such as "Order confirmed" follows a change that is already saved. A server that stops between the two would lose it, so the message is written down in the change's own transaction and sent right after it. `WaitingMessages` (`apps/api/src/infra/waiting-messages.ts`) keeps the list, `waitingMessages`.

1. **In the transaction:** `keep` adds a row. It names the kind of message and the record it is about, by id. It never holds an address, a name, an amount or a text: they are read when the message is sent, so the row is no copy of anything (the file names of a [job for the image worker](queues-and-worker.md#while-redis-is-away) are the one exception). A change that is not saved leaves no row.
2. **After the transaction:** the same copy sends the message and deletes the row.
3. **When that copy stopped:** the job `waiting-message-round` (every 20 seconds, one API copy at a time) takes the rows nobody holds. A row is held for one minute, on the database's clock, by the copy that wrote it or took it.

The row's id is made from the change, and the send key is the same whichever copy sends. A copy that was only slow and is overtaken finds the outbox row claimed, so the person still gets one message.

The round looks at the record first and sends only what is still true:

| Message                          | Kind                  | Not sent when                                                                                                                     |
| -------------------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Order confirmed                  | `order`               | The order was cancelled, or waits for its payment again                                                                           |
| Shipped, delivered               | `order`               | The parcel isn't on its way any more, or doesn't stand as delivered                                                               |
| Cancelled                        | `order`               | The order isn't cancelled any more                                                                                                |
| Payment received                 | `order`               | The payment doesn't stand any more                                                                                                |
| Receipt of a business's account  | `business_receipt`    | The receipt was taken back                                                                                                        |
| Refund processed, sold out       | `order`               | The refund was refused or paid by hand. While the gateway has not answered, the row waits five more minutes                       |
| Payment not completed            | `order`               | The order is paid or cancelled, or the shopper has started another payment                                                        |
| Admin invitation                 | `admin_invite`        | The invitation was accepted, withdrawn or has run out, or its role is gone                                                        |
| Customer's activation link       | `customer_activation` | The link was used or has run out, a newer one was sent, or the account is active, closed or has another address                   |
| Warning of a new sign-in address | `contact_change`      | The change was cancelled, started again (which has a warning of its own), has run out or was taken back, or the account is closed |
| Newsletter confirmation          | `newsletter_confirm`  | The guest confirmed, turned offers off or opened an account, or the request was removed                                           |
| Answer to a product question     | `question_answer`     | The question was hidden or deleted, or its product is gone                                                                        |
| Our message about a payment link | `payment_request`     | The payment request was paid, cancelled, replaced or has run out                                                                  |
| A gift card sent again           | `gift_card`           | The card was blocked or refunded                                                                                                  |
| Tax invoice, payment reminder    | `invoice`             | Never sent by the round; see below                                                                                                |

An email about a tax invoice is marked on the invoice before it goes (`claimReminder`), which is what keeps the invoice to one message a day. Its row is there for that mark: when the server stopped, the round asks the outbox what became of the email. One that went leaves the mark; any other takes it off, so the order page says again that the invoice was not sent, the button sends it, and a reminder goes with the next round of `credit-reminder-round`.

A message is tried once, as before. One that a switch stops, or that MSG91 refuses, ends in the outbox with that status and its row is deleted. Only a fault on our own side (the database did not answer) is tried again, up to five times; a row is deleted after three days whatever happened. Those days begin anew each time a message is put off because what it tells has no answer yet: a refund the gateway answers after a week is told then.

The warning of a new sign-in address is not given up like that, as it is the one message that reaches somebody whose account is being taken over. When no channel took it, it is tried again like a fault of our own. After five tries its row is marked `stuck` and it is tried once a day, for two weeks after the change (`TRIED_FOR_MS` and `WARNED_FOR_DAYS` in `waiting-messages.ts`). A change the customer confirmed before the warning went is found in the edit log, whose line has an id made from the warning's (`ContactChangeNotices.lineOf`).

The list also holds work for the image worker that follows a save (`media_job`, [While Redis is away](queues-and-worker.md#while-redis-is-away)). Such a row names the photo or the page and the job. Redis not answering is no fault of its own, so it waits until Redis is back. It has no end date: the image worker takes the row off once the work is done.

The link of an invitation and of a customer's activation is worked out from its id with the server's key (`AuthService.messageSecrets`) and only its hash is stored, so another copy sends the same link.

**A message a button sends again** (Send as SMS, Send as email, Resend to holder, a customer's activation) goes once for each press. The press keeps its once-only key with the row, and the row's id names the message. The same press sent again finds that id, so it finishes the sending and never starts another ([Saves that add something once](./adds-once.md)).

`sendAndTell` sends a message right after its step as `send` does, and answers what became of it for the person who pressed: `sent`, `waiting` (another copy is sending it, or the round will), `failed` (MSG91 refused it or could not deliver it) or `not_sent` (held back on purpose, or nothing to say). `messageWent` in `packages/contracts/src/notification.ts` is the one place that turns an outbox status into these four, and the admin says "sent" for `sent` alone. The order page's History and the result of **Cancel and refund** read the same four for the messages an order lists (`OrderNoticesService.withOutcomes`, see [History](../admin/orders-list-and-order-page.md#history)).

To add such a message: call `keep` inside the transaction, `send` or `sendAndTell` after it, and register how the kind is sent with `onSend`. The sender reads the record, answers `done` when there is nothing left to say, and gives every send a key. `apps/api/test/whole-messages-replica-set.test.ts` stops the server before and after each change.

### Delivery reports

MSG91 says what became of each message it accepted by calling the API, once per message, at one address per channel:

| Method | Path                                    | Reports for    |
| ------ | --------------------------------------- | -------------- |
| `POST` | `/notifications/delivery-reports/sms`   | SMS messages   |
| `POST` | `/notifications/delivery-reports/email` | Email messages |

- **The key.** `MSG91_RECEIPT_TOKEN`, in the `x-delivery-report-token` header, or as the address's `token` value for a webhook that cannot add a header (every log writes it as `{{token}}`). It is compared as a SHA-256 digest in constant time. A missing or wrong key answers 401, the same for both. While the setting is blank both addresses answer 404. A server refuses a weak key at start.
- **The limits.** Both are counted in Redis, shared by every API copy, and a call past either answers 429. Calls with the right key have a budget of their own, `DELIVERY_REPORT_RATE_LIMIT_MAX` a minute (6000 by default), because MSG91 calls once per message and a campaign is thousands. A call with a missing or wrong key stays on the tight limit, `RATE_LIMIT_MAX` a minute for each client address. That place is taken before the key is compared, and only the right key gives it back, so a caller past the limit is refused even with the right key and guessing gains nothing.
- **The body.** JSON: one object, or a list of 1 to 100. Two shapes are read, in order. First the shop's own (`DeliveryReportCall`): `providerMessageId`, `outcome` (`delivered` or `undelivered`) and an optional `reason`, for a webhook whose body is written that way. Then MSG91's fields as `MSG91_DELIVERY_REPORT_FORMAT` in the MSG91 adapter names them: SMS `requestId`, `status` and `failureReason`; email `requestId`, `eventId` and `reason`. A state code may come as a number or as text. A state that is not final (sent on, queued, accepted, opened) is left out. A body in neither shape answers 400 "Not a delivery report", and nothing is written.
- **What is written.** Each report changes only the outbox row of the message it names, found by channel and `providerMessageId`, in one conditional write: `sent` becomes `delivered` or `undelivered`, and `undelivered` becomes `delivered`. `deliveryReportedAt` takes the time the report arrived, on the database's clock. An undelivered message keeps MSG91's reason in `errorMessage`, emails and phone numbers masked. A `failed`, `queued` or suppressed row never moves, and neither the attempts nor the plan's count change.
- **Once.** The same report twice, or two copies with it at once, change the row once. Whatever order a delivery and a failure for one message arrive in, the row ends `delivered`. An undelivered message is never sent again under its key: only a `failed` row is tried again.
- **The answer.** 200 with `{ received }`, the number of final reports the call held. It never says whether a message was found; the API logs how many named none.
- **The edge.** The addresses come in through the API host's general location, with the site's normal limits. Nothing under `/ops` or `/internal/` opens for them.

Setting the webhooks up at MSG91, per environment:

1. Make the key (`openssl rand -hex 24`) and put it in Infisical's `/api` folder as `MSG91_RECEIPT_TOKEN`; deploy.
2. SMS: a webhook for the delivery events with codes 1 (delivered) and 2, 9, 16, 17, 20 and 25 (not delivered), method `POST`, address `https://<API host>/notifications/delivery-reports/sms`, the header `x-delivery-report-token` with the key, and a body that keeps `requestId`, `status` and `failureReason`.
3. Email: a webhook for the events with codes 4 (delivered) and 9 (failed), method `POST`, address `https://<API host>/notifications/delivery-reports/email`, the same header, and a body that keeps `requestId`, `eventId` and `reason`.
4. Send one message on each channel and read its outbox row: `status` `delivered` and a `deliveryReportedAt` show the report found it.

### Jobs that send many

A job that sends one kind of message to many people asks `stoppedNow(kind)` first. It reads the same checks as a send, in the same order, and writes nothing: the two switches, a place left in the plan (a security message needs none), a disabled template. The back-in-stock job uses it, so while that email is switched off the job tries none, keeps its alerts, and records why it skipped the run.

## Admin routes

| Method  | Path                             | Permission      | What it does                                                                                     |
| ------- | -------------------------------- | --------------- | ------------------------------------------------------------------------------------------------ |
| `GET`   | `/admin/notifications/provider`  | `setting.index` | Which provider is in use and what is configured; never a key                                     |
| `GET`   | `/admin/notifications/channels`  | `setting.index` | The six channel and category rows                                                                |
| `PATCH` | `/admin/notifications/channels`  | `setting.edit`  | Switch a row, or set its plan limit, period, what the limit does and its warning level (audited) |
| `GET`   | `/admin/notifications/usage`     | `setting.index` | Usage against the plan per row, with `nearLimit`                                                 |
| `GET`   | `/admin/notifications/templates` | `setting.index` | Every template row                                                                               |
| `PUT`   | `/admin/notifications/templates` | `setting.edit`  | Save one row; an id left out keeps the stored one (audited)                                      |
| `PUT`   | `/admin/notifications/messages`  | `setting.edit`  | Save one message with its SMS, email and WhatsApp rows in one transaction                        |
| `GET`   | `/admin/communications`          | `setting.index` | The table of messages and channel switches                                                       |
| `PUT`   | `/admin/communications`          | `setting.edit`  | Change one switch; a risky cell needs the admin's password (audited)                             |

These settings belong to the whole company and are not tied to a location. The operations address `GET /ops/messages` answers counts per channel and status and the newest twenty rows without a destination ([Operations counts](./readiness-testing-and-observability.md#operations-counts)).

## Settings

| Setting                                                         | Meaning                                                                                                   |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `NOTIFICATION_PROVIDER`                                         | `console` (default) or `msg91`. A deployed server must use `msg91`                                        |
| `MSG91_AUTH_KEY`                                                | The provider key. Read from the server's settings only; no route reads or writes it                       |
| `MSG91_SENDER_ID`                                               | The SMS sender; blank means `SAHAT`. Not a secret                                                         |
| `MSG91_EMAIL_FROM_ACCOUNT`, `…_ORDERS`, `…_SHOP`, `…_MARKETING` | The From address of each group                                                                            |
| `MSG91_EMAIL_DOMAIN`                                            | The sending domain verified at MSG91                                                                      |
| `MSG91_WHATSAPP_NUMBER`                                         | The WhatsApp number integrated at MSG91                                                                   |
| `MSG91_RECEIPT_TOKEN`                                           | The key of the delivery-report addresses; blank, they answer 404                                          |
| `DELIVERY_REPORT_RATE_LIMIT_MAX`                                | Delivery reports a minute taken with the right key; 6000 when unset                                       |
| `OTP_LOCAL_FIXED_CODE`                                          | A fixed six-digit code for local and test runs; refused in production and with any provider but `console` |

## Collections

| Collection                    | Holds                                                                                                                                                                   |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `messageOutbox`               | One row per attempt: channel, category, template key, destination hash, status, provider id, error, the send key (unique where present), when a delivery report arrived |
| `notificationTemplates`       | One row per message and channel (unique on `key` and `channel`)                                                                                                         |
| `notificationChannelSettings` | One row per channel and category: the switch, the plan and its use                                                                                                      |
| `communicationSwitches`       | One row per message and channel that someone changed, with who and when                                                                                                 |
| `heldOfferSms`                | Offer SMS batched for each number's own window, and what became of each                                                                                                 |
| `promotionalSmsCounts`        | The offer SMS a number got in the last 24 hours, by the hash of the number, for countries with a daily limit                                                            |

## Adding a message

1. Choose a template key and add it to `TEMPLATE_USE` in `communication-rules.ts` and, with its channels, to `SENT_MESSAGES` in `message-readiness.ts`. Map it to an existing message, or add a new one to `COMMUNICATION_USES` with its group and its cell per channel; a new message also needs its label in both language files of the admin.
2. For an email, add the template to `packages/email-templates` and register it with MSG91 under `saha_textile_email_<key>`. For an SMS, register the words on DLT, add the approved template at MSG91, and note its id.
3. Add the template rows through a data migration or first-run setup, so every environment has them, with the email row's `emailTemplateId`. Staff enter an SMS row's MSG91 id in Settings › Notifications.
4. Send through the port with a send key built from the record the message is about, so a retry or a second copy sends nothing more.
5. Build every link on the server from the deployment's own address, and keep secrets out of `variables`.
6. Cover the sender with a test that sends twice under one key and finds one outbox row.

Another provider is a new adapter package that implements `NotificationPort` and `NotificationSendCheck`, plus one branch in `buildNotificationPort`. Callers do not change.

## Limitations

- A delivery report finds its message only by the id MSG91's send answer gave it. A report whose id field names another id, a webhook body edited to other field names (unless it is the shop's own shape), and a report that arrives before the send has written `sent`, all leave the row `sent`.
- Reports past `DELIVERY_REPORT_RATE_LIMIT_MAX` in a minute, or more than `RATE_LIMIT_MAX` from one address being checked at the same instant, are answered 429, and those messages stay `sent` unless MSG91 sends the report again.
- `newsletter_issue` and `order_on_backorder` each have a switch and a template and no sender.
- `EMAIL_FALLBACK_PROVIDER` and `RESEND_API_KEY` are read into the configuration and no fallback adapter exists: MSG91 is the only provider that sends.
- The SMS call sends the template id under both `template_id` and `flow_id`, the two names MSG91's v5 API has used for it.

## Related pages

- [Notification settings](../admin/notifications-settings.md): the two settings screens as staff use them.
- [Communications](../admin/communications.md): the switches by message and the rules for changing one.
- [Email templates for MSG91](../business-flows/email-templates.md): the templates, their variables and how they are registered.
- [Marketing consent](../business-flows/marketing-consent.md): who gets an offer, and the unsubscribe links.
- [Many copies of the API](./many-copies.md): leases, timed jobs and claims.
