---
title: Customer wallet, refund rules and payment disputes
description: How a customer's wallet is filled and spent, where each refund goes, when the PayPal mark-up goes back, how a refund is set off against a business customer's unpaid invoices, and how PayPal disputes are recorded.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/api/src/wallet/wallet.controller.ts
    - apps/api/src/wallet/wallet.service.ts
    - packages/core-domain/src/wallet/wallet-rules.ts
    - packages/contracts/src/wallet.ts
    - packages/adapters-db-mongo/src/models/wallet.model.ts
    - apps/api/src/returns/refund-vouchers.service.ts
    - apps/api/src/returns/returns.service.ts
    - apps/api/src/returns/set-off.service.ts
    - apps/api/src/returns/paypal-refunds.service.ts
    - packages/contracts/src/refund-vouchers.ts
    - packages/contracts/src/order-settings.ts
    - apps/api/src/shop-checkout/pay-page-wallet.service.ts
    - apps/api/src/disputes/payment-disputes.controller.ts
    - apps/api/src/disputes/payment-disputes.service.ts
    - apps/api/src/disputes/dispute-check.ts
    - packages/adapters-payments/src/paypal/paypal-dispute-notice.ts
    - packages/core-domain/src/disputes/dispute-rules.ts
    - packages/core-domain/src/disputes/dispute-hold.ts
    - packages/core-domain/src/disputes/wallet-hold.ts
    - packages/contracts/src/payment-disputes.ts
    - packages/adapters-db-mongo/src/models/payment-dispute.model.ts
---

# Customer wallet, refund rules and payment disputes

Money that comes back to a customer takes one of three routes: the original method, the customer's wallet, or a set-off against what a business customer still owes. This page describes the wallet, the rules that choose the route, the PayPal mark-up rule, and the records kept when a customer disputes a PayPal payment. Returns and credit notes are in [Returns, refunds and notifications](/business-flows/returns-refunds-and-notifications).

## The customer wallet

A wallet belongs to the customer account: a person's account, or a business account for an order made for a business (`walletOwner`). An order with neither, such as a counter sale with no customer, cannot use a wallet. A wallet holds rupees only.

**Collections.** `customerWallets` keeps one balance per account, in paise (`_id` is the customer or business id), with what open disputes hold of it and a count of its turns (`turns`): every step that moves the balance or judges by it writes that row, so of two at the same moment one runs again on what the other saved. `walletEntries` keeps every move, with a unique `key` per document and kind (`<document type>:<document id>:<kind>`), so applying the same document twice returns the first entry and never moves the balance twice. A credit note refunded again after its refund was reversed writes a new entry: the key then ends with the count of reversals so far. Indexes: `key` (unique), `customerId + at`, `orderId`.

**Entry kinds** (`WalletEntryKind`):

| Kind                 | Direction | When                                                                                                  |
| -------------------- | --------- | ----------------------------------------------------------------------------------------------------- |
| `refund`             | in        | A refund voucher or credit note sends money to the wallet.                                            |
| `spent`              | out       | The wallet pays part or all of an order, at the shop checkout, the pay page or Create order.          |
| `paid_in_paypal`     | out       | Staff record a refund made inside PayPal; the wallet gives up the credit that refund already covered. |
| `taken_back_dispute` | out       | A lost PayPal dispute takes back what the wallet still held of the disputed payment.                  |
| `refund_undone`      | out       | A credit note's paid refund is reversed because it never went out: the wallet's share is taken back.  |
| `spend_returned`     | in        | Defined by the contract for giving a spend back.                                                      |

Each entry names its document (`refundVoucher`, `creditNote`, `payment`, `paypalRefund` or `paymentDispute`), the order and the balance after it. An entry that brings a refund in, or takes one out again, also names the payments whose money it is, each with its part (`from`); no screen shows them. An entry with no `from` is read by its refund voucher's payment, or whole for a credit note.

**What goes to the wallet.** `refundsToWallet` is true for a payment taken through PayPal and for the wallet's own share of an order. PayPal payments are never refunded back through PayPal automatically. Rupee payments by card, UPI, bank transfer or cash go back the way they came, or by a bank transfer typed in by staff, unless the buyer asks for their wallet: staff then record how the buyer asked and their words (`buyerAsked`), and `walletRefundAllowed` lets the rupee share go to the wallet ([Refund vouchers](/accounts/refund-vouchers#rupee-money-to-the-wallet-when-the-buyer-asks)). An order paid more than one way is refunded in proportion: each share goes back to where it came from. On a credit note, a payment that has less left than its share gives back what it has, and the others give the rest (`creditNoteRefundShares`).

**Routes**

| Route                                       | Who                      | What                                                                      |
| ------------------------------------------- | ------------------------ | ------------------------------------------------------------------------- |
| `GET /storefront/wallet`                    | The signed-in customer   | Balance, held amount, holds and entries. The session names the account.   |
| `GET /admin/customers/:id/wallet`           | `customer.index`         | The same view for a customer, read only.                                  |
| `GET /admin/businesses/:id/wallet`          | `business.index`         | The same view for a business account.                                     |
| `GET /admin/orders/:id/wallet-entries`      | `order.index`            | One order's wallet entries, with the PayPal share a cancel kept.          |
| `GET`, `POST /storefront/pay/:token/wallet` | Anyone with the pay link | The wallet step of a payment link; it can only pay that customer's order. |

The view takes `page`, `pageSize` and an optional `from` and `to` (Indian days, both included) for a statement; with a period it also returns `openingINR`, the balance the period opened on. Each refund entry carries a `reason` read from the voucher or credit note behind it: `cancelled`, `pieces_cancelled`, `returned` or `parcel_lost`, and `atRequest` when rupee money came in because the buyer asked (the shop writes "Refunded to your shop wallet at your request" under it). The shop's own view blanks each entry's `note`, which is staff text. In the admin the screens are titled **Customer wallet** and, on a customer or business page, **Owed by the customer**; the shop calls it **Wallet**.

**Spending.** At the shop checkout **Use my wallet**, in the **Your gift cards and wallet** step, is ticked when the customer has a balance (`useWallet`); it takes all that is due when the balance covers it, else the balance's whole rupees, so what is left for the gateway is a whole rupee and the wallet's paise stay in the wallet (`walletTake`). The gift card balance is taken before the wallet. The pay call carries what the screen showed (`expected`: the total, what the wallet takes and what the gift cards take), and the server refuses with a rate popup when its own figures differ. An order the wallet pays in full is placed without a gateway. The wallet's share is a payment of its own (method `wallet`, received at once, with a receipt number); it is a way of paying, never a discount, so the order and its invoice keep their full value. A payment link's pay page and Create order offer the wallet the same way, the rest going by card, UPI or PayPal.

**Held money.** A balance can be partly held while a PayPal dispute is open ([Money held in the wallet](#money-held-in-the-wallet)). `available` is the balance less the hold, and only that can be spent; checkout shows a held amount greyed, with the order named.

## The PayPal cancel charge and the mark-up

Two separate percentages touch PayPal money.

- **The mark-up** is added to a price shown in another currency (Admin › Currencies, `paypalMarkupPercent`; only a super admin changes it). Each order keeps the percent it was priced with (`currencyRecord.markupPercent`).
- **The cancel charge** is `paypalCancelChargePercent` in the order settings (default 6, 0 to 25, only a super admin changes it). When a PayPal-paid order, or some of its pieces, is cancelled before it ships, the shop keeps this share as "PayPal charges" and the rest goes to the wallet; `chargeINR` on the refund voucher records it. Rupee orders cancel free. A problem with a shipment always refunds in full.

**When a refund gives the mark-up back.** A refund of a PayPal payment returns the rupee value of the pieces. On top of that, the wallet gets the mark-up on that amount when the customer did not choose the return. `markupBackOnCreditNote` decides:

| Credit note or return reason                                         | Mark-up    |
| -------------------------------------------------------------------- | ---------- |
| Return: damaged on arrival (`damaged_on_arrival`)                    | Given back |
| Return: wrong item (`wrong_item`)                                    | Given back |
| Return: not as described (`not_as_described`)                        | Given back |
| Parcel the courier lost or damaged (`lost_in_transit`)               | Given back |
| Return: size or fit (`size_or_fit`)                                  | Kept       |
| Return: changed mind (`changed_mind`)                                | Kept       |
| Return: other (`other`)                                              | Kept       |
| Price adjustment (`price_adjustment`)                                | Kept       |
| Parcel brought back undelivered, refused at the door (`undelivered`) | Kept       |

The mark-up given back is the order's percent applied to the PayPal share of the refund that goes to the wallet (`markupPaise`); the wallet's own share never carried one. A cancel that the customer chose keeps the mark-up by refunding only the rupee value. The credit note's refund split (`GET /admin/accounts/credit-notes/:id/refund-split`) shows the wallet part, the rest, the mark-up and why it goes back or stays; the voucher or credit note records it as `markupINR`. It posts to the ledger named **PayPal mark-up refunded** (role `paypal_markup_refunded`), and the wallet's liability is the ledger **Customer wallet balances** (role `customer_wallet`).

## Refunds recorded from PayPal

Staff record a refund they made inside PayPal itself with `POST /admin/orders/:id/paypal-refunds` (`accounts.post`), which takes the PayPal transaction id, the date PayPal gives (from the day of the payment to today in India, also when it is before the credit note's own day: the books take each on its own day), the amount in the payment's currency, the rupees PayPal debited, its fee and the GST on it, whether the money came from PayPal's balance or the bank, a reason and the credit note, refund voucher or order it settles. The rupees debited less what the customer was owed go to Exchange gain or loss. If the refund would also have gone to the wallet, the wallet gives up the same credit (`paid_in_paypal`), and the credit note says in the same step that its money went out in PayPal (`refund.paidInPaypal`): its page and **Reverse this refund** name that PayPal refund, and the wallet's part isn't taken back a second time. `GET /admin/orders/:id/paypal-refunds` lists them. A repeated PayPal transaction id is refused (`paypal_refund_recorded`). A record for a cancelled order takes what is still held of its PayPal payment from the payment's refund cap (`claimRefund`, `settleRefund`) in the step that records it, as a refund voucher does: when another refund took from the payment meanwhile, nothing is recorded and the answer is `paypal_refund_not_open`.

## Set-off against a business customer's unpaid invoices

A refund of a business customer's money can be set off against what the business still owes on its unpaid tax invoices, instead of being paid out. It is chosen as `how: set_off` on **Cancel and refund** and on a credit note's refund, with an optional `rest` that says how any amount over what they owe goes back (refused as `set_off_rest_needed` when it is needed and missing).

- `GET /admin/orders/:id/set-off` (`refund.action`) returns the rows: the business account's orders on account that have an issued tax invoice and something left to pay, the oldest invoice first, with `owedINR` and `blocked`. An order not invoiced yet has posted nothing to Sundry debtors, so it is not a row.
- Saving reads the rows again, then allocates the amount to them oldest first (`allocateReceipt`). Each share is a payment on its order with method `setOff`, with the credit note's or cancelled order's number as its reference and no receipt number. It is refused as `set_off_nothing_owed` when nothing is owed.
- The refund voucher or credit note refund gets status `kept`: the money stays on the business account and nothing is paid out. `setOffINR` on a credit note's refund holds the part set off.
- If the money came through PayPal, set-off is open only when the feature switch **Set-off of PayPal refunds** (`paypal_set_off`, Settings › Features) is on. Otherwise `blocked` is `paypal_set_off_off`, and the save is refused as `set_off_paypal_off`.

This is separate from the set-off between a business's customer and supplier accounts in Admin › Businesses, which needs the company's switch and a written agreement ([Set-off](/admin/businesses-and-zones#set-off)).

## Payment disputes and chargebacks

A buyer can dispute a payment with PayPal, or their bank can reverse it. The gateway takes the money from its balance at once, often before any investigation. The record, `PaymentDispute` in the `paymentDisputes` collection, has one document per gateway and case (unique on `gateway + caseId`; indexes `orderId + createdAt` and `status + createdAt`). The gateway is neutral in the model; PayPal is the one connected.

**One case to decide for each payment.** A payment has one draft or open case at a time, because each case opened takes its money out of the gateway's in the books (the unique key `open_dispute_per_payment`, built by [release step](/deployment/release-steps) `0156-open-dispute-key`). Another one recorded by hand is refused with the number of the first (`payment_dispute_payment_open`). Once a case is decided, a later one can be about what lost cases have left of the payment, never more (`payment_dispute_over_payment`). One bank chargeback reaches the shop as a dispute and as a reversed payment, each with its own number: the second number is kept on the first case (`otherCases`) and makes no second draft. A case of another amount is about another part of the payment: it waits there too, the payment's money in the wallet is held for both, and when the first case closes it becomes the payment's next draft, for no more than the payment has left.

**How a record starts.** Three sources set `source`:

| Source      | How                                                                                                                                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `staff`     | `POST /admin/orders/:id/disputes` with the case id, the gateway's rupee figure and its fee. The dispute opens at once. `paymentId` names the online payment, whichever gateway took it; without it, the order's PayPal payment. |
| `webhook`   | PayPal's `CUSTOMER.DISPUTE.*` notices and `PAYMENT.CAPTURE.REVERSED` reach the shop's PayPal webhook and make a draft; the payment itself is never changed there.                                                               |
| `scheduled` | `DisputeCheck` asks PayPal for the last seven days of disputes every hour and drafts any case a notice missed. If PayPal refuses the list, it logs once and tries again.                                                        |

A draft belongs to the order whose payment the case names. A later notice of the same case changes nothing on it, also when it names another amount; only a discarded case can come back ([Discarding a draft](#discarding-a-draft)). A draft appears in the worklist under Accounts for whoever holds `accounts.post`: the 100 oldest drafts, oldest first, however many disputes are already open. `POST /admin/disputes/:id/confirm` takes PayPal's rupee figure, fee and the money's source and opens it.

### Discarding a draft

A draft that is no dispute of the shop's, for example a case PayPal closed before it took any money, is discarded on the order page with **Discard the draft**, beside **Confirm PayPal’s figures** (`POST /admin/disputes/:id/discard`, `accounts.post`, with the record's `version` and a reason of 3 to 500 characters).

- One step sets it to `discarded` and lets go of everything it held: the order, the customer's wallet money and its line in the worklist. Nothing was posted for a draft, so nothing is reversed in the books. The order's History and the edit log keep who discarded it and why.
- Only a draft can be discarded. A case that is open or decided is refused (`payment_dispute_discard_not_draft`), and a draft that changed since it was read as well (`payment_dispute_changed`). Discarding it a second time changes nothing.
- The same chargeback under another number is discarded with it, and the pop-up names that number. A case about another part of the payment that waited on the draft becomes the payment's next draft in the same step.
- The record stays, and `discards` keeps each number with what the gateway said of it: the kind, currency, amount and reason. The same said again, by a notice or by the hourly check, changes nothing. A case of which the gateway says something else comes back as a draft on its own record, with the earlier discards kept on it; while another case of the payment stands, it waits on that one like any other (`caseAnswered`).
- Staff who find that it was a dispute after all record it by hand with its number: it opens on the same record.

### Money held in the wallet

From the draft until the case closes or is discarded, a case holds the money of the disputed payment that is still in the customer's wallet (`walletHeldINR`), so the customer cannot spend it. The figure is worked out from the wallet's entries each time, never carried on (`disputeWalletHolds`):

- Only what refunds of that payment put in the wallet counts, less what left again and what was spent. A refund of another payment on the same order (UPI, a card, the wallet's own share) stays free.
- It is never more than the disputed amount in rupees, nor than the balance. Two cases on one payment hold its money once, the older case first.
- A refund made while the case is open is held as it comes in, in the same step (`WalletService.move`): a credit note's **Refund now**, **Cancel and refund**, cancelled pieces, a gift card given back to its buyer, or the shop's own refund. The refund itself is neither refused nor asked about.
- A refund that is reversed, or recorded as paid in PayPal instead, takes its held money out of the wallet with it. What the customer spent before the case is not there to take, and the reversal is refused.
- Confirming, closing and each such refund work the figure out again, so it is right also for a case whose refund was made before entries named their payments. A form opened before the refund is refused as changed (`payment_dispute_changed`) and shows the new figure when it is opened again.

**Days.** A dispute is opened on or after the day of the payment it is about; it is closed, paid back and written off on or after the day it was opened. None of these days is after today in India. In the pop-ups each day is picked from a calendar that offers only these days, and starts on today by the server's clock; approving a write-off asks no day and saves that same today. The API refuses any other day, whoever sends it (`date_before_event`, `date_after_today`). A draft takes the day PayPal gives, and today when PayPal's clock runs ahead.

**Statuses.** `draft`, `open`, `won`, `lost`, and `discarded` for a draft staff discarded.

**Postings.** Opening moves the rupees PayPal took into the ledger **Held by payment gateways in disputes**, out of the gateway's money (or the bank, with `moneyFrom: bank` and its ledger). The fee is an expense (**Gateway charges**), with input IGST only when the gateway's invoice shows GST charged to the shop. The gateway making up its balance is not booked.

**Closing** (`POST /admin/disputes/:id/close`, `accounts.post`):

- **Won** takes `backINR` and any fee refunded out of the hold; the gap is Exchange gain or loss, and the wallet hold is released. Another open case of the same payment holds that money from then on.
- **Lost** turns the hold into the customer's refund, and settles what the customer was owed in this order: the wallet money the case holds, with the refunds made while it was open (recorded as `taken_back_dispute`), the payment still held as an advance when nothing is invoiced, an issued credit note that is still due (chosen with `creditNoteId`), and the rest as **Chargebacks due from customers** (`lostSplit`). The credit note's part counts as a refund of that payment. When the note can still give back more, its refund stays due for the rest, and its return reads Refunded once that is paid. `GET /admin/disputes/:id/lost-preview` shows the split before saving.

**The order is held.** While a dispute is a draft or open, nothing of its order is checked on a stock-out note, turned into a tax invoice, packed or sent (`disputeHoldReason`). Each step of the dispute writes the hold on the order (`order.disputeHolds`) in its own transaction, over the order's revision, so a parcel sent from a copy read before it is refused, on any copy of the API. The hold is the same for every gateway. A parcel already on its way ends as it does. The order can be cancelled and its pieces refunded: what goes back to the wallet for the disputed payment is held there until the case closes, and what goes back another way (to a bank account, a card, a UPI ID or a gift card) leaves the shop at once.

- **Won** ends the hold.
- **Lost** makes the order not paid again: it reads Unpaid or Part paid (`derivePaymentStatus` counts what the case still leaves owing, which is collected on the dispute and never asked for twice), and stays held while money is waited for. Paid again, or with the amount paid back or written off, it goes on.
- **Let the order go on** (`POST /admin/disputes/:id/let-go`, `accounts.post`) takes the hold off with a reason of 10 to 500 characters, which the order's History and the edit log keep. The dispute goes on as it was; if it is lost later, the order is held again.

The order page says at the top that the order waits, and the status menu gives the reason (`disputeOpen`, `disputeLost`). A step refused elsewhere answers `order_held_by_dispute`.

**What the customer still owes.** `GET /admin/customers/:id/owed` and `GET /admin/businesses/:id/owed` list each lost dispute's amount owed, paid back and left (the **Owed by the customer** card).

- `POST /admin/disputes/:id/recoveries` records a payment back, picked as Record payment is picked (method and instrument, or a cash or bank ledger, but no [cash box of a location the person doesn't work at](../accounts/cash.md)), with a reference. It is a money receipt, numbered in the MR series; `GET /admin/disputes/:id/recoveries/:index/receipt` prints it. A payment back in cash counts toward the income-tax limit on cash from one person, with the buyer's other cash of that day and the order's cash of any day, and is refused in words when it would reach it ([Cash from one buyer](../accounts/cash.md#cash-from-one-buyer)).
- `POST /admin/disputes/:id/write-off` asks to write off what is left, with a reason of 10 to 500 characters. A super admin who asks approves it at once; otherwise it waits in the worklist and `POST /admin/disputes/:id/write-off/approve` (a super admin) posts it to **Bad debts written off**.

Saves carry the record's `version`, so a change made meanwhile is never overwritten unseen. `GET /admin/disputes/open` (`accounts.index`) lists drafts and open disputes, oldest first; `GET /admin/orders/:id/disputes` (`order.index`) lists an order's own, with `canApproveWriteOff` for the person asking.

## Limitations

- `spend_returned` is defined in the contract; no code writes it for the wallet.
- PayPal set-off stays off until the feature switch is turned on.
- Disputes are connected to PayPal only; a card chargeback through the rupee gateway has no feed and is recorded by hand.
