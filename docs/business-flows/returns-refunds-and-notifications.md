---
title: Returns, refunds, and notifications
wide: true
description: Item return, financial reversal, shipment consequences, and multi-channel communication boundaries.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/storefront/src/app/shared/ui/modal/refund-modal
    - apps/admin/src/app/features/refund
    - apps/admin/src/app/features/notification
    - apps/api/.env.example
    - apps/api/src/config/app-config.ts
    - packages/contracts/src/notification.ts
    - packages/adapters-notifications-msg91/src/msg91-notification.adapter.ts
    - packages/core-domain/src/orders/order-notices.ts
    - apps/api/src/admin-orders/order-notices.service.ts
    - apps/api/src/shop-checkout/shop-payments.service.ts
    - apps/api/src/returns/returns.service.ts
    - apps/api/src/returns/refund-vouchers.service.ts
    - packages/core-domain/src/invoicing/refund-voucher-rules.ts
    - packages/contracts/src/consent.ts
    - packages/contracts/src/audit.ts
    - apps/api/src/returns/returns.controller.ts
    - apps/api/src/returns/refund-vouchers.controller.ts
    - apps/api/src/returns/set-off.service.ts
    - apps/api/src/disputes/refund-reask.ts
    - packages/contracts/src/returns.ts
    - packages/contracts/src/refund-vouchers.ts
    - packages/core-domain/src/invoicing/credit-note-rules.ts
    - packages/core-domain/src/shipping/abroad.ts
---

# Returns, refunds, and notifications

This page describes how returns, refunds and customer messages work together. Order changes send their messages as listed in [Customer messages](/business-flows/admin-ordering-and-zones#customer-messages). Where a refund goes, the PayPal mark-up rule and set-off are in [Customer wallet, refund rules and payment disputes](/business-flows/wallet-and-disputes).

Staff start returns and refunds from the order page. A customer cannot start a return in the shop. The shop makes two refunds by itself: a shop payment that arrives after its pieces sold, or that reaches an order already cancelled, is refunded in full through the gateway with the shop's own refund reference (`R` and the attempt id), so a repeated refund can't pay twice. Money that came through PayPal goes to the customer's wallet instead. An order the shop itself cancelled as not paid is opened again when its pieces are still free, unless a wallet or gift card share of it already went back. The attempt keeps the refund's outcome, the payment is marked refunded once the gateway accepts it, and the customer gets `order_refunded_sold_out` or `refund_processed`.

## Separate lifecycles

```mermaid
flowchart LR
    Order["Order line snapshot"] --> Return["Return"]
    Return --> Received["Pickup booked / received"]
    Received --> Checked["Checked: restock, damaged or write off"]
    Checked --> Note["Credit note"]
    Note --> Refund["Refund now"]
    Refund --> Payment["Gateway, wallet, set-off or by hand"]
    Return --> Notice["Transactional notification"]
    Refund --> Notice
```

A refund can exist without a physical return (a price agreed lower, a parcel the courier lost, a cancel before invoicing), and a return can be cancelled without a refund. Return, credit note and refund keep separate statuses.

## Returns

A return changes nothing in stock or the books until its pieces are back and checked; the credit note does that when issued.

| Route                                 | Permission     | What                                                           |
| ------------------------------------- | -------------- | -------------------------------------------------------------- |
| `GET /admin/orders/:id/returns`       | `order.index`  | What can still come back, the window and every return and note |
| `POST /admin/orders/:id/returns`      | `order.return` | Starts a return                                                |
| `POST /admin/returns/:id/step`        | `order.return` | Pickup booked, then Received                                   |
| `POST /admin/returns/:id/check`       | `order.return` | Records each piece's outcome                                   |
| `POST /admin/returns/:id/credit-note` | `order.return` | Drafts the credit note                                         |
| `GET /admin/returns/:id`, `…/pdf`     | `order.index`  | The return and its print                                       |

A return (`OrderReturn`, numbered `ST-2611-482190/R1`) holds the order, its invoice, lines with quantities, a `reason` (`damaged_on_arrival`, `wrong_item`, `not_as_described`, `size_or_fit`, `changed_mind`, `other`), how the pieces come back (`pickup` or `customer_sends`), where the money goes (`refundTo`: `original_payment`, `bank_transfer`, `customer_account`, or `wallet` when the buyer asked, refused as `refund_wallet_needs_buyer_request` without their request) and, for a split order, the parcel it comes from. Its status runs `asked`, `pickup_booked`, `received`, `checked`, `credit_note`, `refunded`, or `cancelled`, with a timeline.

**Window.** A return can be started until `windowDays` after delivery, inclusive (the site setting `accounts.returns`, 0 to 90, default 7; it has no screen). With no delivery there is no window. Each delivered parcel of a split order has its own window from its own delivery day. A counter sale counts as delivered on the day of its bill. Eligibility comes from the invoice's lines and tax, never from today's product page.

**Delivered outside the company's own country.** `acceptFromAbroad` in the same setting (default off, no screen) says whether pieces come back from abroad. The delivery address decides (core `countryAbroad`), against `homeCountry` of the shipping settings; GST registrations and locations hold a State and no country. While it is off, `GET …/returns` answers `noReturnFromAbroad` with both countries, and starting a return is refused with `return_delivered_abroad` before the window or the reason is looked at:

| Delivery address                                   | Channel | `acceptFromAbroad` | Starting a return                    |
| -------------------------------------------------- | ------- | ------------------ | ------------------------------------ |
| In the home country, by its code or its name       | Any     | Either             | The window and the line rules decide |
| None, or with no country                           | Any     | Either             | The window and the line rules decide |
| In another country                                 | Counter | Either             | The window and the line rules decide |
| In another country                                 | Other   | On                 | The window and the line rules decide |
| In another country, whatever the reason and window | Other   | Off                | Refused, `return_delivered_abroad`   |

The money still goes back without the piece. A defect or the wrong piece is a price adjustment of the piece's full price (`price_adjustment`): no goods come back and stock does not change. A parcel the courier lost or damaged is a `lost_in_transit` note. The card on the order page names both.

**Lines sold as not returnable.** Each order line carries `returnable`, frozen when it is sold: the product's own answer, else its main category's (`ReturnableAtSale`, core `productReturnable`). The shop's checkout, Create order, lines added to an open order, and the counter write it, and each piece, free item and extra of a set carries its own product's answer. A change to the product later never changes a line already sold. The same step writes `soldBy: 'metre'` on a line of cloth, so whatever shows the order knows its quantity is a length in tenths of a metre. Core `returnTaken` decides at the returns desk:

| Line's `returnable` | `damaged_on_arrival`, `wrong_item`, `not_as_described` | `size_or_fit`, `changed_mind`, `other` |
| ------------------- | ------------------------------------------------------ | -------------------------------------- |
| `true` or absent    | Taken back                                             | Taken back                             |
| `false`             | Taken back: the fault is the shop's or the courier's   | Refused, `return_not_returnable:<SKU>` |

An order line with no answer reads as returnable. The return popup and the counter's exchange page follow the same rule as the reason is chosen.

**Piece outcomes.** After checking, each returned piece is `restock` (back into stock at the cost it left with), `damaged` (held) or `write_off`.

## Credit notes and debit notes

A credit note quotes one tax invoice and takes its lines and tax from that invoice. Its kind is one of:

| Kind               | Created by                                                                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `goods_returned`   | A checked return                                                                                                                                   |
| `price_adjustment` | `POST /admin/orders/:id/price-adjustment` (`order.adjust`): a line's price lowered by an amount, tax included                                      |
| `undelivered`      | `POST /admin/orders/:id/parcels/:shipmentId/undelivered` (`order.ship`): a parcel brought back (refused at the door), marked `returned`            |
| `lost_in_transit`  | `POST /admin/orders/:id/parcels/:shipmentId/lost` (`order.ship`): a parcel the courier lost or damaged, marked `lost` unless it was delivered      |
| `not_sent`         | A cancel of pieces already on a tax invoice that no parcel has taken: drafted and issued inside the cancel's own transaction, one note per invoice |

Statuses are `draft`, `issued` and `cancelled`. Issuing (`POST /admin/accounts/credit-notes/:id/issue`, `accounts.post`, with the version last read) takes the number, puts the pieces back, posts to the books and moves the return, in one transaction. A credit note lowers GST only until the last day CGST Act s.34(2) allows for its invoice; that day comes from the dated GST rule data, read by the original invoice's date (`creditNoteDeadline`), never from a date in code. One issued later is a commercial credit note (`commercial`): the same money and goods, its own number and paper, no GST reduced and in no GST return ([the rule](../accounts/returns-and-credit-notes.md#a-credit-note-after-the-gst-deadline)). Cancelling one (`POST …/cancel`, with a reason) is checked first (`GET …/cancel-checks`): whether the month is filed, the books are closed, money has gone back on the note, a refund of it is still being sent, and the person is a super admin. A cancelled note is undone by a debit note (`undoes_credit_note`); a debit note can also bill an extra charge on an earlier invoice (`extra_charge`). A courier's payment for a parcel it lost or damaged is recorded on the note (`POST …/courier-claim`, income outside GST) and never changes what the buyer gets back.

## Refund vouchers

A refund before anything was invoiced is a refund voucher (`RF/26-27/000003`, numbered in the series of the GST registration that issues it), made with the refund and never by hand or edited. There is one voucher per payment and refund event. Reasons: `order_cancelled`, `line_cancelled`, `sold_out_before_payment`, `paid_after_cancel`, `gift_card_refunded` and `pieces_left_out`. `POST /admin/orders/:id/cancel-and-refund` (`order.cancel` and `refund.action`) cancels a paid order and refunds each received payment; `POST /admin/orders/:id/cancel-waiting-pieces` (the same two permissions) does the same for pieces still waiting for a parcel; `POST /admin/orders/:id/money-left/refund` (`order.index` and `refund.action`) gives back money held for pieces a stock-out note left out, the way the buyer chose. Pieces already on a tax invoice come back on a credit note instead.

A voucher's `how` is `gateway`, `bank_transfer`, `wallet`, `set_off`, `gift_card`, `card_machine`, `upi` or `cash`. Its status starts as `to_send`: the refund's intent is saved with the order's change and the payment's refund cap before any gateway is asked or anything is posted. From there it becomes `refunded`, `kept` (set off against the buyer's unpaid invoices), `failed` (the gateway answered that it made no refund) or `waiting_for_gateway` (the gateway gave no answer). A voucher that stopped short of `refunded` is resumed from its own row, so a second voucher is never made for the same refund: it is sent or tried again (`POST /admin/accounts/refund-vouchers/:id/retry`) or paid by hand (`…/by-hand`, with the ledger and the bank reference). A payment is never refunded for more than it took, less what went back before. See [Refund vouchers](../accounts/refund-vouchers.md).

The timed job `refund-reask-round` (`apps/api/src/disputes/refund-reask.ts`, one API copy at a time under a lease, every five minutes) takes each refund whose gateway owes an answer, and each one saved `to_send` whose server stopped before it was sent, whichever way its money goes but out of a cash box, once `refundReaskAfterMinutes` (an order setting, default 60) have passed since it was last asked or saved. A round reads every such refund, however many wait, and begins with the one left alone the longest. It resumes the voucher through the same step as **retry**. A refund that needs no gateway (to the wallet or a gift card, set off, or paid by hand) moves its money and posts. One out of a cash box waits for a person of the box's location, who alone knows that the cash was handed over. For a gateway refund, the gateway's refund list is read for the voucher's reference, a refund the gateway made or refused is saved on that voucher, and the refund is asked for again, with the same reference, only when the gateway holds none. A refund with no answer after `refundWaitingWorklistAfterDays` (default 3) shows on the Worklist under Accounts for those who may refund.

## Refund now

On an issued credit note, `POST /admin/accounts/credit-notes/:id/refund` (`refund.action`) sends the money back one of five ways: the gateway the order was paid with (`gateway`), the customer's wallet (`wallet`), by hand (`by_hand`: bank transfer, UPI or cash, from a cash or bank ledger with its reference), payment by payment, each payment's share its own way (`each`), or a set-off against a business's unpaid invoices (`set_off`). A credit note first lowers what the buyer owes on the order, so only money received above what the order is still worth goes back; with none, the refund is refused with `credit_note_refund_nothing_received` ([How much can go back](../accounts/returns-and-credit-notes.md#posting)). `GET …/refund-split` shows first how much goes to the wallet and how much to the rest, and whether the PayPal mark-up goes back. A paid refund that never went out, or that the buyer returned, is reversed with `POST …/refund-undo` (`refund.action`; `GET …/refund-undo` lists what it checks for a day), refused with `gift_card_spent` once a gift card share it gave back is spent. Refund forms offer the original method, the buyer's shop wallet when the buyer asked (with how they asked and their words), a bank transfer for money returned by hand, and, on price adjustments, a business buyer's own account (`REFUND_DESTINATIONS` in the admin's returns gateway).

Every part of a request is checked before anything changes: each payment's way, whether its gateway is set up, and what earlier refunds left on it. One transaction then claims the payments and marks the note's refund as being sent, and only after it is a gateway asked. A part that the gateway refuses or doesn't answer keeps its claim and the mark: the same request pressed again goes on with it, under the same reference. A different request takes the earlier one's place only as it is saved itself, in the same transaction. It is refused, and the earlier refund stands, while a gateway hasn't answered (`credit_note_refund_gateway_unanswered`), or when a gateway has already refunded a part that the new request leaves out or changes (`credit_note_refund_gateway_refunded`).

## Refund currency

Money goes back in the currency and amount the buyer paid, through the gateway that took it. A payment taken through PayPal is the exception: its refund goes to the customer's wallet, in rupees ([What goes to the wallet](/business-flows/wallet-and-disputes)). Through a gateway:

| Refund path                                                                      | Amount sent to the gateway                                                                                                                                                     |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Shop automatic refund (sold out before payment, paid after a cancel)             | The payment attempt's own currency and amount.                                                                                                                                 |
| Cancel and refund (refund voucher)                                               | What is left of the payment, in its own currency: the whole of it when nothing went back before.                                                                               |
| A part of a payment (a voucher for cancelled pieces, a credit note's Refund now) | The same share of the payment as the part's rupees are of the payment's rupees; the part that takes its last rupees takes all that is left of its own currency (`refundPart`). |

So the parts of one payment together give back exactly what was paid, to the cent, whether refund vouchers or credit
notes gave them back. A credit note refund records the payment, the currency and the amount it sent. The amount is
worked out in the step that claims the payment and is kept with the claim (`claims[].amountMinor`), so a refund asked
again asks for the same amount, and two parts refunded at the same moment are never both counted as the first. What one
payment has no room left for goes to the order's other payments (`creditNoteRefundShares`). A part that is still more than
is left on its payment after earlier refunds is refused with `credit_note_refund_more_than_payment`, and is paid by hand.
A refund through the gateway in a foreign currency is not posted with an exchange difference.

## Notifications

Customer messages go through `NotificationPort`.

| Setting                                                          | Adapter                          | Behaviour                                                                               |
| ---------------------------------------------------------------- | -------------------------------- | --------------------------------------------------------------------------------------- |
| `NOTIFICATION_PROVIDER=msg91`, key set                           | `Msg91NotificationAdapter`       | Sends email, SMS and WhatsApp through MSG91                                             |
| `msg91` on a deployed server whose key was left blank on purpose | `UnavailableNotificationAdapter` | Refuses every message and records it as `failed`                                        |
| `console`, or `msg91` without a key on a developer's machine     | `ConsoleNotificationAdapter`     | Logs that a message would be sent, with the destination hashed and the content withheld |
| Sandbox mode, whatever the provider                              | `SandboxNotificationOutbox`      | Sends nothing; lists each message under "Would have sent"                               |

The MSG91 adapter applies the channel kill-switches, the switches of Settings › Communications, the countries we don't offer, plan limits, marketing consent and the offer SMS hours, and records each message in the outbox; [What a send checks, in order](../backend/notifications.md#what-a-send-checks-in-order) has the order. A repeated idempotency key returns the first result, and a message that failed is tried again. Email uses the stored MSG91 email template ID (`emailTemplateId`, named `saha_textile_email_<key>` such as `saha_textile_email_otp_login`; a row without one fails and nothing is sent), SMS uses the MSG91 SMS template ID (`msg91SmsTemplateId`; the DLT template ID in `dltTemplateId` is kept, never sent) and WhatsApp uses the approved template name (`whatsappTemplateId`). These values are stored in `notificationTemplates`, one row per message and channel, so one message can go by SMS and by email, each from its own row. Settings › Notifications edits every ID; data migrations `0030-email-template-ids` and `0031-message-templates-per-channel` and first-run setup fill them; see [Email templates › One row per message and channel](/business-flows/email-templates#one-row-per-message-and-channel). An email may carry files (`attachments` on the message: the file itself, up to 10 files and 10 MB, never on SMS or WhatsApp); see [Email templates › Sending](/business-flows/email-templates#sending). MSG91's `data.unique_id` is kept as the message's provider id, and an answer that reports an error is a failure even with HTTP 200. The MSG91 key stays in the API environment.

| Category      | Examples                                      | Rule                                                                                 |
| ------------- | --------------------------------------------- | ------------------------------------------------------------------------------------ |
| Transactional | OTP, order status, shipment, refund, security | Sent subject to legal and provider rules                                             |
| Marketing     | Sale and launch messages, the newsletter      | Needs the person's own consent for that channel, with its own caps and kill-switches |

A launch or sale event's message is a marketing message. Publishing the event sends it by email and by SMS to the people whose own offer switch for that channel is on in their consent record; an SMS goes only inside the [offer SMS hours](../admin/offer-sms-hours.md) of the number's country and is held until they open otherwise. See [Launch and sale events](./events.md#customer-message) and [Marketing consent](./marketing-consent.md). Contact Us messages do not use `NotificationPort`: they go to the shop's connected Gmail mailbox.

## Channel settings

Each channel and category pair has one settings row, held in the database and changed only by holders of `setting.edit`. A row can record a plan limit and a warning threshold, which defaults to 80%. With `autoDisableAtLimit` on, reaching the limit stops the pair. Sign-in codes and other security messages are counted but never held by a limit; only a person turning the channel or the message off stops them ([Security messages and the limit](../admin/notifications-settings.md#security-messages-and-the-limit)). Settings hold no provider secrets.

Every attempt writes an outbox row with a hashed destination. A suppressed send is an expected outcome, not an error. Its status is `suppressed_channel_disabled`, `suppressed_use_disabled`, `suppressed_country_not_offered`, `suppressed_no_consent` or `suppressed_plan_limit`. `suppressed_country_not_offered` means the SMS was for a number of a [country we don't offer](../admin/countries-not-offered.md); the email of the same message still goes. `suppressed_use_disabled` means Settings › Communications has that message switched off on that channel; the channel kill switch is checked first and wins. See [Communications](../admin/communications.md).

## Delivery rules

- A business state change does not roll back because a provider is unavailable.
- Outbox records distinguish queued, sent, delivered, undelivered, failed and suppressed outcomes.
- Provider retries are idempotent.
- Disabled channel and category combinations stop before any provider call.
- No sensitive data appears in a message beyond the approved template.

## Failure matrix

| Failure                            | Required behaviour                                         |
| ---------------------------------- | ---------------------------------------------------------- |
| Return line not owned by customer  | Deny without exposing order details                        |
| Return window or condition invalid | Explain the outcome; create no refund                      |
| Provider refund fails              | Keep the refund failed or pending with retry or review     |
| Duplicate refund command           | Return the existing result                                 |
| Notification provider unavailable  | Retry or use an approved fallback; preserve business state |
| Marketing consent absent           | Suppress the message and record why                        |
| Transactional channel disabled     | Use an enabled channel or escalate                         |

## Operator checklist

- Verify the actor, order, line, quantity and eligibility.
- Inspect the payment currency and refundable amount.
- Keep return and refund statuses separate.
- Require confirmation and permission for manual financial actions.
- Record the provider reference and audit event.
- Notify only after the durable state change succeeds.
- Never expose raw provider payloads or secrets in the UI.

## Limitations

- Customers cannot start a return in the shop; staff start returns and refunds. The shop's account pages for refunds read a sample data file.
- A pickup is marked booked by staff (`pickup_booked`); no courier booking is sent from the return.
- Optional email fallback providers are configuration values only; no fallback adapter exists.
- The SMS adapter sends the MSG91 SMS template ID as both `template_id` and `flow_id`; MSG91's documentation names only `template_id`.
