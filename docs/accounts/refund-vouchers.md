---
title: Refund vouchers
description: Cancel and refund a paid order before its invoice; the refund voucher (Rule 51) made with each refund, tried again or paid by bank transfer when the gateway refuses.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2026-12-31'
search_keywords: refund voucher RF rule 51 advance cancel paid order cancel and refund gateway refund retry bank transfer customer advance gateway clearing sold out before payment paid after cancel shop refund set-off set off unpaid invoices business account paypal set-off switch buyer asked wallet at your request how the buyer asked their words one refund instruction per payment each way card machine refund machine refund reference UPI back cash refund change link refund table refund refused refund still due gateway's answer what happened amber toast paid so far refunded
source_of_truth:
    - packages/contracts/src/refund-ways.ts
    - packages/contracts/src/refund-vouchers.ts
    - packages/core-domain/src/invoicing/refund-voucher-rules.ts
    - packages/core-domain/src/orders/order-money.ts
    - packages/core-domain/src/orders/refund-steps.ts
    - packages/adapters-db-mongo/src/migrations/refund-voucher-per-event.ts
    - packages/adapters-db-mongo/src/release/refund-money-check.ts
    - packages/adapters-db-mongo/src/repositories/returns.repository.ts
    - apps/api/src/returns/refund-vouchers.service.ts
    - apps/api/src/returns/refund-vouchers.controller.ts
    - apps/api/src/returns/set-off.service.ts
    - apps/api/src/documents/refund-voucher-print.ts
    - apps/admin/src/app/features/order/details/order-status-popup.ts
    - apps/admin/src/app/features/accounts/refund-voucher-page.ts
    - apps/admin/src/app/features/accounts/refund-ways-table.ts
    - apps/admin/src/app/features/accounts/refund-by-hand-popup.ts
    - apps/admin/src/app/core/accounts/refund-result.ts
    - apps/admin/src/app/features/order/details/details.ts
    - apps/api/src/admin-orders/admin-orders.service.ts
    - apps/admin/src/app/core/accounts/refund-table.ts
    - apps/admin/src/app/core/accounts/refund-choice.ts
    - apps/api/src/shop-checkout/shop-payments.service.ts
---

# Refund vouchers

Money paid for an order that is cancelled before anything was invoiced is an advance returned with no supply. The law wants a refund voucher against the receipt (CGST Rule 51). Once a tax invoice exists, the credit note is the tax document and the refund is paid against it instead (see [Returns and credit notes](./returns-and-credit-notes.md)).

## How a refund is made: the intent, the gateway, the answer

Every refund voucher is made in three steps, so a refund can never be paid twice or lose its record.

1. **The intent.** In one transaction with the order's own change (the cancel, the pieces cancelled, the held money claimed, a gift card given back), each payment's refund is saved as a voucher with status **To send** (`to_send`). The voucher carries the key of its refund event (`eventKey`), and the database keeps one voucher per payment and event. In the same transaction the payment's refund cap is raised by a guarded update: what refunds have claimed of a payment never goes above the amount paid (`refundClaimedINR` on the payment; a plain save never writes it). If any part fails, nothing happened: the order is not cancelled and no voucher exists.
2. **The gateway.** Only then is each voucher sent, one at a time. A gateway refund is asked for with the voucher's own id as its reference, so asking again cannot refund twice. Money that needs no gateway (bank transfer, UPI, cash, card machine, wallet, gift card, set-off) is posted.
3. **The answer** is saved on that voucher alone, in its own transaction. Accepted: **Refunded**. Refused: **Failed**, with the gateway's words. No answer: **Waiting for the gateway**; it is never read as a refusal. When the gateway answers "duplicate", its own refund list says what became of the refund.

How much goes back is always the order money rule's figure (`orderMoney` in core-domain), read inside the transaction: what the order holds above what it is now worth, less what is already on a refund voucher or a credit note, less what is held for the buyer. A second Cancel pieces therefore gives back only its own pieces.

| Refund event                                        | Key                                                                  |
| --------------------------------------------------- | -------------------------------------------------------------------- |
| Cancel and refund                                   | `cancel:<order>` (and `cancel:<order>:set_off` for the part set off) |
| One press of Cancel pieces                          | `pieces:<order>~<the order revision it was pressed on>`              |
| Held money given back                               | `held:<order>:<held since>`                                          |
| A bought gift card given back to its buyer          | `gift_card:<card>`                                                   |
| The shop's own refund (sold out, paid after cancel) | `auto:<the shop's gateway reference>`                                |

### A voucher that stopped

A voucher that is not Refunded says where it stopped, and is resumed from its own page or from the order's "Refund still due". The server sends each voucher with the actions its state allows, and the screens offer exactly those. A timed job goes on by itself with a voucher still **To send** or **Waiting for the gateway** once the minutes set in the order settings have passed (`refundReaskAfterMinutes`, default 60), so a server that stopped before sending leaves no refund behind. A refund out of a cash box is the exception: only a person at the box knows that the cash was handed over, so it stays **To send** until somebody of its location presses **Send it now** ([Refund vouchers](../business-flows/returns-refunds-and-notifications.md#refund-vouchers)).

| Status                  | Offered                                 | What it does                                                                                                                                                                                                         |
| ----------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| To send                 | **Send it now**                         | Sends it (the gateway is asked, or the entry is posted). "Why it stopped" shows the reason when our own step refused it. Out of a cash box only by somebody who works at its location, whoever asked for the refund. |
| Waiting for the gateway | **Ask the gateway again**               | Reads the gateway's own refund list first. A refund it made is recorded; one it did not make becomes Failed; only when it holds none is the refund asked for again, with the same reference.                         |
| Failed                  | **Try again**, **Pay by bank transfer** | Try again asks with the same reference.                                                                                                                                                                              |
| Refunded, or Set off    | Nothing                                 |                                                                                                                                                                                                                      |

**Pay by bank transfer** is taken only when the gateway has answered that it made no refund. On a voucher still to send or waiting, the server reads the gateway's refund list at that moment and refuses with `refund_voucher_gateway_unanswered` unless the gateway really answered that it holds no such refund (`refund_voucher_gateway_refunded` when it made it). It is never taken on a set-off voucher (`refund_voucher_set_off`) or on wallet or gift card money (`refund_voucher_to_balance`). A voucher paid by bank keeps the reference the gateway was asked with (`gatewayReference`).

### At a release

Migration `0037-refund-voucher-per-event` builds the unique key of one voucher per payment and refund event. It drops the index that held a payment to a single voucher, gives a voucher that has no event key `legacy:<id>`, and gives each payment that has refunds its cap. It is safe to run twice. The release step **Refunds tie with payments** (`refund-money-check`) lists, and never changes, orders whose refunds add up to more than was paid, payments refunded with no voucher, and cancelled orders still holding a payment with no voucher. Each is a warning row in Governance › Audit (`refund.money_check`).

## Cancel and refund

On a paid order before Packed, Update status › Cancelled shows what was paid (each payment by its own way: "₹1,750 · Gift card balance + ₹500 · Online"), its receipt, and that it has no invoice.

## The refund table: each payment back its own way

The same table is used in all four refund popups: Cancel and refund, Cancel pieces still at the shop, Start a return, and a credit note's Refund now. It has one row per payment (Paid by · Paid · Back · Goes to). Each rupee payment is its own row; a part refund gives each row its share as the order was paid, and a payment a set-off took all of has no row. On a phone (below 768 px) each row is its own bordered card, as the purchase check screen does.

Each rupee row says where it goes by default, in plain words, for that payment's own share only:

| Paid by                         | Goes back by default                                                           | Asks for                                        |
| ------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------- |
| Online, through the INR gateway | A refund request to that gateway, for this payment's share                     | Nothing                                         |
| Card machine                    | Refunded on the machine it was paid on, posted against that machine's clearing | The machine's refund reference (required)       |
| UPI straight to our account     | UPI back from one of our bank accounts                                         | Paid from (a bank) and the UTR                  |
| Cash (or cash on delivery)      | Back in cash from a cash ledger                                                | Paid from (a cash ledger) and a receipt or note |
| Bank transfer                   | Back by bank transfer                                                          | Paid from and the UTR                           |

A rupee row has the purchase bill form's underlined small **Change** link. It opens the row's choices inside its cell, in this order: its own way, **By bank transfer** (Paid from and Reference (UTR)), **In cash** (Paid from a cash ledger and Receipt or note), and **To the buyer’s shop wallet, because the buyer asked** (How the buyer asked and Their words), the last only for an order with a customer account. Cash and bank transfer, being by hand, are the only ways that can pay out more than a payment's own share. Gift card, wallet and PayPal rows have no Change: a gift card's share goes back to its cards as new lots ("Back to the card, usable until …" with the reason), the wallet's own share goes back to the wallet, and PayPal money goes to the wallet in rupees with its rate and mark-up line. With no rupee money the popup sends `gift_card`, and the API refuses any other way (`refund_gift_card_goes_back_to_card`). See [Gift cards](../business-flows/gift-cards.md#refunds).

The popup sends one instruction per payment: `refund: { how: 'each', payments: [{ paymentId, way }] }`, where `way` is `gateway`, `card_machine` (`reference`), `upi`, `bank_transfer` or `cash` (`ledgerId`, `reference`), or `wallet` (`buyerAsked`). Save waits until every row is ready. The API checks every payment's way before anything is cancelled:

- every rupee payment it gives money back to has an instruction (`refund_payment_way_missing`);
- a gateway refund only for money a gateway took with its reference (`refund_payment_not_by_gateway`), a card machine refund only for a card payment (`refund_card_machine_not_card`), UPI back only for UPI money (`refund_upi_not_upi`);
- UPI is paid from a bank (`refund_upi_needs_bank`), cash from a cash ledger (`refund_cash_needs_cash_ledger`), a bank transfer from a cash or bank ledger (`refund_needs_cash_or_bank`);
- a cash box only at a location the person works at (`location_out_of_scope`), whichever way names it, and on **Pay by bank transfer** and **Send it now** too. An Administrator and the box's own people go through; a refund the system makes by itself has no person and is not checked (`refuseOthersCashBox`). The popup lists only the boxes the person may pay out of, and where none of the cash ledgers is theirs the cash choice says so; where they work is asked again on save;
- the wallet needs the buyer's request (`refund_wallet_needs_buyer_request`) and a customer account (`refund_wallet_needs_customer`).

Then each payment goes back its own way, each with its own voucher in its own transaction, so a gateway refund already made is never undone by a later one. An order paid online and by hand is refunded both ways in one Cancel and refund. A single `how` (`gateway`, `bank_transfer`, `wallet`, `gift_card`) in place of `each` sends every payment back one way.

"What this changes" lists the order (cancelled, held pieces free to sell), the gift card balance, the customer wallet, the payment (a gateway refund, money paid back by hand or on the card machine, or both), the refund voucher against its receipt, and the cancellation and refund message to the customer.

The cancel itself is the order's own Cancelled step: stock is released and the customer is told. A paid order that already has an issued tax invoice is refused (`refund_after_invoice_needs_credit_note`).

## When a refund does not go through

The API answers Cancel and refund with one voucher per payment. When every voucher went through (Refunded, or Kept for a
set-off) the popup closes and the order page says "Status updated". When any did not (the gateway refused it, or has
not answered), the order is still cancelled, and the popup stays open on what happened:

- **The amber alert** at the top: "Order cancelled. One refund went through; one was refused.", where each refund went
  and the gateway's words ("The gateway refused the online ₹3,250: “Invalid reference number”."), what is still due and
  to whom, and the next steps.
- **The status chooser, reason, note and comment are not shown**: they are saved. The Paid · Receipt · Invoice row stays.
- **Refunds**: the same table, with **Result** as its last column. Each voucher has its pill (Refunded, Failed: try again in
  red, or Waiting for the gateway in amber) and what happened ("RF/26-27/000017 · back to the card", "RF/26-27/000018 ·
  the gateway said “…”."). One not gone through adds "₹3,250 is still due." and an **Open RF/…** link, which closes the
  popup and opens the voucher. Back shows what actually went back (0.00 on a refused row). Under it: "Gone back: ₹1,750
  of ₹5,000. Still due: ₹3,250."
- **What happened** (in place of What this changes), each row with a tick or a clock: the order, where each refund
  went, what the gateway refused or has not answered, each voucher ("RF/26-27/000018 saved against RC/26-27/000082 as
  Failed: try again"), and "Cancellation email sent." when the order's History shows the cancellation email went.
- **Close · Pay by bank transfer · Try again** act on the first refund not gone through. Try again asks the gateway once
  more with the same reference; Pay by bank transfer opens the voucher page's own popup (a cash or bank ledger and its
  UTR) over this one. Once every refund has gone through the popup closes with "Status updated". Try again shows only for
  a gateway refund.

Closing the popup (Close, its ×, or Esc) reads the order again and shows the **amber toast**: "Cancelled; one refund was
refused", what went back and what the gateway refused, and **Open RF/… →**. Having a fix link, it stays until its × or
the link is used.

## The order page afterwards

- **Payments**: a payment whose refund the gateway refused reads **Refund refused** (red), then the gateway's words in
  quotes, then "₹3,250 still due · RF/26-27/000018" with the voucher linked. It reads Refunded once the retry goes
  through or it is paid by hand. A refund not answered yet keeps the payment's own state. The Received column has the
  time on its own line under the date, so it never runs into Recorded by.
- **Phones and tablets** (below 992 px): each payment is its own bordered card, as Start a return's pieces are: the
  method, then Reference, Amount, Received, Recorded by and Status with every line the table has. Cash on delivery,
  refunds to the wallet and refunds made in PayPal are cards too. The table stays from 992 px.
- **Summary**: Paid so far is what was paid less what went back; **Refunded** shows once anything went back; **Refund
  still due** (bold red) is what refused or unanswered refund vouchers still owe; Due now is ₹0 on a cancelled order.
  The total still reads "Total paid · INR gateway" once money has gone back (Part refunded, Refunded).
- **Documents**: a refused refund voucher's "Failed: try again" is red.

These figures are the API's own, not the screen's. A cancelled order owes nothing: its balance (`paidINR`, `refundedINR`,
`dueINR` 0, `paidAheadINR` 0) is worked out from its payments when it is cancelled, and again in the same transaction
each time a refund voucher's money goes back (refunded or set off), so Try again and Pay by bank transfer move it too.
Its payment status follows once money has gone back (Part refunded, Refunded). The order's detail carries `refundsDue`:
its vouchers with status `failed` or `waiting_for_gateway`, their amount and the gateway's words, read from the vouchers
with each request.

## The voucher

| Field              | Detail                                                                                                                                                                                                                                          |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Number             | `RF/26-27/000003` (the RF series in Settings › Document numbers)                                                                                                                                                                                |
| Date               | The refund's date                                                                                                                                                                                                                               |
| Against receipt    | The payment's RC number and date                                                                                                                                                                                                                |
| How                | Gateway refund (our own reference), Card machine refund (the machine's refund reference), UPI or Bank transfer (its UTR), Cash (its receipt or note), Shop wallet, Gift card balance, or Set off                                                |
| Status             | To send (`to_send`) · Waiting for the gateway (`waiting_for_gateway`, no answer yet) · Failed: try again (`failed`, the gateway refused) · Refunded (`refunded`) · Set off (`kept`: the money settled unpaid invoices and nothing was paid out) |
| Tax on the advance | None: an advance for goods carries no GST                                                                                                                                                                                                       |
| Can be cancelled   | No. A voucher is made with the refund and never edited, deleted or cancelled                                                                                                                                                                    |

A voucher that has not gone through offers the actions of its status ([A voucher that stopped](#a-voucher-that-stopped)): the gateway is asked again with the same reference, so it can never refund twice, and **Pay by bank transfer** pays from a cash or bank ledger, with its UTR. The page shows the edit log (issue, the gateway's answer, retries, payment by hand, prints) and what it changed.

A refused voucher shows **Gateway’s answer**: “Refused: “Invalid reference number”” (red) after How. Its edit log keeps
the gateway's words as the Why of the refusal row, and of a retry the gateway refused again (the API writes them in the
log entry's `refusal`). Under What it changed, the receipt reads "Not refunded yet: ₹3,250 still due" until the money
goes back.

The gateway reference is `RF` followed by the payment's id with everything but letters and digits removed, at most 30 characters (CCAvenue's limit). Credit-note refunds use the same rule with `CN`.

## Posting

Once the money has gone back (refunded):

| Debit            | Credit                                                                                                                  |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Customer advance | Gateway clearing (gateway refund), the card machine's clearing (card machine refund), or the chosen cash or bank ledger |

A gateway refund comes out of the clearing that gateway's payments wait in: its own (CCAvenue clearing) once the gateway has a bank, else where Settings › Where money lands puts gateway money (`BooksPostingService.gatewayMoney`).

A card machine refund goes against the clearing the payment waited in: the ledger fixed when it was taken, else its Settings › Payment methods row's clearing, else the shared UPI and card clearing.

The payment is marked Refunded in the same transaction. Nothing is posted while a voucher waits or has failed.

A PayPal payment goes back to the customer's wallet (Credit: Customer wallet balances). When the shop stops the sale (out of stock, fraud suspected, other), or
the fault is ours or the courier's, the wallet also gets the PayPal mark-up that was in the order's foreign price
(`markupINR`, the rupee value × the order's mark-up percent). That extra is our cost:

| Debit                                 | Credit                                           |
| ------------------------------------- | ------------------------------------------------ |
| Customer advance (the rupee value)    | Customer wallet balances (rupee value + mark-up) |
| PayPal mark-up refunded (the mark-up) |                                                  |

When the buyer asked to cancel (the cancel reason **customerAsked**), `markupINR` is 0 and the mark-up stays with us (the refund is the order's rupee value).

## Rupee money to the wallet, when the buyer asks

A rupee payment (gateway, UPI, bank transfer, cash or card) goes back the way it was paid by default. It goes to the
customer's shop wallet only when the buyer asked for it. The shop has no Cancel or Return button, so the buyer asks by
WhatsApp, email, phone or at a store, and staff record it in the refund popup:

- **The choice** is the last one under a rupee row's Change: "To the buyer’s shop wallet, because the buyer asked", with
  its help line. It is offered only when the order has a customer account (a person's or a business's).
- **The request.** Choosing the wallet shows two required fields: **How the buyer asked** (WhatsApp message, Email, Phone
  call, In person at a store) and **Their words** (up to 500 characters). The popup's button stays off until both are
  filled.
- **Sent as** that payment's `way: { how: 'wallet', buyerAsked: { how, words } }` in `refund: { how: 'each', … }` on
  `cancel-and-refund` and `cancel-waiting-pieces` (also as a set-off's `rest`). Without `buyerAsked` the wallet is refused for rupee money:
  `refund_wallet_needs_buyer_request`, before anything is cancelled. PayPal money still goes to the wallet without asking.
- **Kept.** The voucher records `buyerAsked` (how, words, who recorded it, when); its log gets a
  `refundVoucher.buyer_asked` row; the voucher's page shows How the buyer asked and Their words. An order paid partly by
  PayPal keeps the split: the PayPal share to the wallet as always, the rupee share as chosen.
- **Words to the buyer.** The voucher prints "Refunded to your shop wallet at your request" as how it was paid; the
  cancellation email's refund line reads "₹… refunded to your shop wallet at your request."; the shop's wallet statement
  says the same under the entry (`atRequest` on each wallet entry).
- **Posting** is the wallet's: Debit Customer advance, Credit Customer wallet balances. The wallet stays closed: spent on
  our shop only, never cashed out or topped up, and spending it is a payment.

A voucher paid to the wallet reads **Shop wallet** as its How; one set off reads **Set off against unpaid invoices**, and
prints so.

The receipt the refund gives back posted when the payment was recorded (Where money lands › Customer advance), so the two net to nothing on Customer advance.

## The shop's own refunds

The shop refunds a payment by itself in two cases: the pieces sold out before the money arrived, or the money arrived after the order was cancelled. The shop asks the gateway with its own reference (`R` and the payment attempt's id); the payment is recorded first and its receipt posts in that step. Once the refund is saved, the payment gets its refund voucher:

- reason **Sold out before payment** or **Paid after the order was cancelled**, made by the system (no person named);
- status from the gateway's answer: Refunded (and posted, as above), Waiting for the gateway, or Failed;
- one per payment: asking again returns the voucher already made.

When the voucher can't be made (no location to keep it at, or the books refuse the posting), no refund is asked for and the payment stays on the order, which is flagged for staff (`refundVoucherNotMade`). The payment round tries again, and the flag comes off when the money has gone back. A waiting or failed voucher offers the same actions as any other.

## Set-off against unpaid invoices

A business account that buys on account can have a refund set off against what it still owes, instead of being paid out. Both refund popups offer it: **Refund now** on a credit note, and **Cancel and refund** on an order with no tax invoice. Cancelling pieces after a parcel has left never offers it (`set_off_not_for_pieces`).

- **What it can settle.** The account's orders on account that have an issued tax invoice and something left to pay, the oldest invoice first (`GET /admin/orders/:id/set-off`). An order with no tax invoice has posted nothing to Sundry debtors, so it is never listed. A shopper never buys on account, so the choice never shows for one.
- **The choice.** "Set it off against what they owe" is preselected. For money paid through PayPal it stays greyed, with the reason in red, until someone who may change the company's settings (`company.edit`) turns on **Set-off of PayPal refunds** on Settings › Features. The switch needs PayPal and Business accounts on, and every change to it is written to the audit log (`company.features.save`: who, the switch, before and after).
- **Each share.** The money settles the invoices oldest first, as a business receipt would. Each share is an order payment with method `setOff`, no receipt number and the credit note's or cancelled order's number as its reference. Receipts, the payments report, settlements and Insights never count it as money received, and a later refund never pays a `setOff` share out.
- **Only money that was received.** A credit note first lowers what its own order owes, so a set-off takes at most what the note can give back, and is refused when nothing was received above the order's worth ([Returns and credit notes](./returns-and-credit-notes.md)). A second set-off of the same note adds to the first.
- **Re-checked at save.** The unpaid invoices and the PayPal switch are read again when the refund is saved. If the account owes less and no way back was given for the rest, the save is refused (`set_off_rest_needed`).
- **Anything over what is owed** goes back the usual way: the gateway, by hand, or the wallet for PayPal money.
- **Credit note.** The note is already on the customer's account, so nothing new is posted. All of it set off leaves the note's refund **Kept** (method `set_off`); part of it records `setOffINR` and refunds the rest.
- **Cancel before any invoice.** Each payment's share is a voucher with how `set_off` and status `kept`, shown as **Set off**: nothing is printed as paid and no gateway is asked. It posts Dr Customer advances, Cr Sundry debtors under `refundVoucher:<id>`, in the same transaction as the shares, so a later invoice never takes the advance again. The cancellation email names only the money paid back.

## API

| Method | Path                                          | Permission                         | What                                                                        |
| ------ | --------------------------------------------- | ---------------------------------- | --------------------------------------------------------------------------- |
| POST   | `/admin/orders/:id/cancel-and-refund`         | `order.cancel` and `refund.action` | Cancel a paid order before its invoice, and refund it                       |
| POST   | `/admin/orders/:id/cancel-waiting-pieces`     | `order.cancel` and `refund.action` | Cancel pieces still waiting for a parcel once one has left, and refund them |
| POST   | `/admin/orders/:id/money-left/refund`         | `order.index` and `refund.action`  | Give back money held for pieces a stock-out note left out                   |
| GET    | `/admin/orders/:id/set-off`                   | `refund.action`                    | Unpaid invoices a refund of this order could settle                         |
| GET    | `/admin/accounts/refund-vouchers/:id`         | `accounts.index` or `order.index`  | One refund voucher                                                          |
| GET    | `/admin/accounts/refund-vouchers/:id/log`     | `accounts.index` or `order.index`  | Its edit log                                                                |
| GET    | `/admin/accounts/refund-vouchers/:id/pdf`     | `accounts.index` or `order.index`  | The voucher as a PDF                                                        |
| POST   | `/admin/accounts/refund-vouchers/:id/retry`   | `refund.action`                    | Send a voucher still to send, or ask its gateway again (same reference)     |
| POST   | `/admin/accounts/refund-vouchers/:id/by-hand` | `refund.action`                    | Pay a refund the gateway did not make by bank transfer                      |

Every route that sends money back asks `refund.action` (Give money back). Cancelling also asks `order.cancel`; giving back held money asks only that the person can see the order. A voucher, its log and its PDF open with either the books (`accounts.index`) or the orders (`order.index`), so the person who made a refund from the order page can read its voucher.

Every pop-up that gives money back by hand (Cancel and refund, Cancel pieces, Give back held money, a credit note's Refund now, Pay by bank transfer) lists the accounts it is paid from through one reader, `readPayingLedgers`. `refund.action` is enough to read them: someone without `accounts.index` is given the cash, bank and overdraft ledgers alone ([the chart](./general-ledger.md#api)). Where a way has no account to pay from, the pop-up says why in place of an empty list: the person may not read them, the read failed, or the books have none of that kind. A counter exchange pays from the till and a gift card's refund goes back through its own voucher, so neither lists accounts.

Refusals: `nothing_to_refund`, `refund_after_invoice_needs_credit_note`, `refund_payment_way_missing`, `refund_payment_not_by_gateway`, `refund_card_machine_not_card`, `refund_upi_not_upi`, `refund_upi_needs_bank`, `refund_cash_needs_cash_ledger`, `refund_needs_cash_or_bank`, `location_out_of_scope`, `refund_needs_a_location`, `refund_voucher_already_refunded`, `refund_voucher_not_by_gateway`, `refund_voucher_changed`. Set-off: `set_off_unavailable`, `set_off_paypal_off`, `set_off_nothing_owed`, `set_off_rest_needed`, `set_off_not_for_pieces`.

## Collection

`refundVouchers`: one per payment and refund event (unique `paymentId` with `eventKey`); an RF number is unique within its GST registration. The order's Documents card lists them with view and print.
