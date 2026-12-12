---
title: Refund vouchers
description: Cancel and refund a paid order before its invoice; the refund voucher (Rule 51) made with each refund, tried again or paid by bank transfer when the gateway refuses.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2026-12-07'
search_keywords: refund voucher RF rule 51 advance cancel paid order cancel and refund gateway refund retry bank transfer customer advance gateway clearing sold out before payment paid after cancel shop refund set-off set off unpaid invoices business account paypal set-off switch buyer asked wallet at your request how the buyer asked their words
source_of_truth:
    - packages/contracts/src/refund-vouchers.ts
    - packages/core-domain/src/invoicing/refund-voucher-rules.ts
    - packages/adapters-db-mongo/src/repositories/returns.repository.ts
    - apps/api/src/returns/refund-vouchers.service.ts
    - apps/api/src/returns/refund-vouchers.controller.ts
    - apps/api/src/returns/set-off.service.ts
    - apps/api/src/documents/refund-voucher-print.ts
    - apps/admin/src/app/features/order/details/order-status-popup.ts
    - apps/admin/src/app/features/accounts/refund-voucher-page.ts
    - apps/api/src/shop-checkout/shop-payments.service.ts
---

# Refund vouchers

Money paid for an order that is cancelled before anything was invoiced is an advance returned with no supply. The law wants a refund voucher against the receipt (CGST Rule 51). Once a tax invoice exists, the credit note is the tax document and the refund is paid against it instead (see [Returns and credit notes](./returns-and-credit-notes.md)).

## Cancel and refund

On a paid order before Packed, Update status › Cancelled shows what was paid, its receipt, and that it has no invoice. The Refund choice is either:

- **To the original payment, through the gateway**: offered only when every payment came through the gateway.
- **By bank transfer**: choose the cash or bank ledger it is paid from and type its reference (UTR).

The refund shows as a table, one row per way the order was paid (Paid by · Paid · Back · Goes to), with the choices above inside the rupee row's Goes to cell. A gift card payment's share always goes back to the cards it was paid from, as new lots: its row says "Back to the card, usable until …" with the reason, and asks nothing. PayPal money and the wallet's own share have their own row, to the customer's wallet. With no rupee money the popup sends `gift_card`, and the API refuses any other way (`refund_gift_card_goes_back_to_card`). See [Gift cards](../business-flows/gift-cards.md#refunds).

"What this changes" lists the order (cancelled, held pieces free to sell), the payment, the refund voucher against its receipt, and the cancellation and refund message to the customer.

The cancel itself is the order's own Cancelled step, unchanged (stock released, the customer told). The API then gives back each received payment in full, each with its own voucher. A paid order that already has an issued tax invoice is refused (`refund_after_invoice_needs_credit_note`).

## The voucher

| Field              | Detail                                                                                       |
| ------------------ | -------------------------------------------------------------------------------------------- |
| Number             | `RF/26-27/000003` (the RF series in Settings › Document numbers)                             |
| Date               | The refund's date                                                                            |
| Against receipt    | The payment's RC number and date                                                             |
| How                | Gateway refund with our own reference, or Bank transfer with its UTR                         |
| Status             | Refunded · Waiting for the gateway (no answer yet) · Failed: try again (the gateway refused) |
| Tax on the advance | None: an advance for goods carries no GST                                                    |
| Can be cancelled   | No. A voucher is made with the refund and never edited, deleted or cancelled                 |

A failed or waiting voucher offers **Try again** (the gateway is asked again with the same reference, so it can never refund twice) and **Pay by bank transfer** (from a cash or bank ledger, with its UTR). The page shows the edit log (issue, the gateway's answer, retries, payment by hand, prints) and what it changed.

The gateway reference is `RF` followed by the payment's id with everything but letters and digits removed, at most 30 characters (CCAvenue's limit). Credit-note refunds use the same rule with `CN`.

## Posting

Once the money has gone back (refunded):

| Debit            | Credit                                                              |
| ---------------- | ------------------------------------------------------------------- |
| Customer advance | Gateway clearing (gateway refund) or the chosen cash or bank ledger |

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

- **The choices**, in this order: "Back to the … it was paid from (…)" (the first rupee payment's method, each payment's
  gateway and reference; greyed when the money didn't come through a gateway), "To the buyer’s shop wallet, because the
  buyer asked", and "By bank transfer". Each has a help line. The wallet is offered only when the order has a customer
  account (a person's or a business's).
- **The request.** Choosing the wallet shows two required fields: **How the buyer asked** (WhatsApp message, Email, Phone
  call, In person at a store) and **Their words** (up to 500 characters). The popup's button stays off until both are
  filled.
- **Sent as** `refund: { how: 'wallet', buyerAsked: { how, words } }` on `cancel-and-refund` and
  `cancel-waiting-pieces` (also as a set-off's `rest`). Without `buyerAsked` the wallet is refused for rupee money:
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

A voucher that can't be made (no location to keep it at, or the books refuse the posting) never undoes the refund: the payment is flagged for staff (`refundVoucherNotMade`) on the order. A waiting or failed voucher offers Try again and Pay by bank transfer, as any other.

## Set-off against unpaid invoices

A business account that buys on account can have a refund set off against what it still owes, instead of being paid out. Both refund popups offer it: **Refund now** on a credit note, and **Cancel and refund** on an order with no tax invoice. Cancelling pieces after a parcel has left never offers it (`set_off_not_for_pieces`).

- **What it can settle.** The account's orders on account that have an issued tax invoice and something left to pay, the oldest invoice first (`GET /admin/orders/:id/set-off`). An order with no tax invoice has posted nothing to Sundry debtors, so it is never listed. A shopper never buys on account, so the choice never shows for one.
- **The choice.** "Set it off against what they owe" is preselected. For money paid through PayPal it stays greyed, with the reason in red, until a super admin turns on **Set-off of PayPal refunds** on Settings › Features. The switch needs PayPal and Business accounts on, and every change to it is written to the audit log (`company.features.save`: who, the switch, before and after).
- **Each share.** The money settles the invoices oldest first, as a business receipt would. Each share is an order payment with method `setOff`, no receipt number and the credit note's or cancelled order's number as its reference. Receipts, the payments report, settlements and Insights never count it as money received, and a later refund never pays a `setOff` share out.
- **Re-checked at save.** The unpaid invoices and the PayPal switch are read again when the refund is saved. If the account owes less and no way back was given for the rest, the save is refused (`set_off_rest_needed`).
- **Anything over what is owed** goes back the usual way: the gateway, by hand, or the wallet for PayPal money.
- **Credit note.** The note is already on the customer's account, so nothing new is posted. All of it set off leaves the note's refund **Kept** (method `set_off`); part of it records `setOffINR` and refunds the rest.
- **Cancel before any invoice.** Each payment's share is a voucher with how `set_off` and status **Kept**: nothing is printed as paid and no gateway is asked. It posts Dr Customer advances, Cr Sundry debtors under `refundVoucher:<id>`, in the same transaction as the shares, so a later invoice never takes the advance again. The cancellation email names only the money paid back.

## API

| Method | Path                                                    | Permission                       |
| ------ | ------------------------------------------------------- | -------------------------------- |
| POST   | `/admin/orders/:id/cancel-and-refund`                   | `order.edit` and `refund.action` |
| GET    | `/admin/orders/:id/set-off`                             | `refund.action`                  |
| GET    | `/admin/accounts/refund-vouchers/:id`, `…/log`, `…/pdf` | `accounts.index`                 |
| POST   | `/admin/accounts/refund-vouchers/:id/retry`             | `refund.action`                  |
| POST   | `/admin/accounts/refund-vouchers/:id/by-hand`           | `refund.action`                  |

Refusals: `nothing_to_refund`, `refund_after_invoice_needs_credit_note`, `refund_payment_not_by_gateway`, `refund_needs_cash_or_bank`, `refund_needs_a_location`, `refund_voucher_already_refunded`, `refund_voucher_not_by_gateway`, `refund_voucher_changed`. Set-off: `set_off_unavailable`, `set_off_paypal_off`, `set_off_nothing_owed`, `set_off_rest_needed`, `set_off_not_for_pieces`.

## Collection

`refundVouchers`: one per refunded payment (unique `paymentId`), RF numbers unique. The order's Documents card lists them with view and print.
