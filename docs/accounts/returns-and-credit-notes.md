---
title: Returns and credit notes
description: Returns checked piece by piece, credit notes taken from the invoice line, price adjustments, parcels brought back, Cancel and debit notes, Refund now, the edit log, one editor at a time, and the order's Documents card.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: return credit note debit note extra charge supplementary invoice split delivery price adjustment undelivered parcel refund s.34 deadline commercial credit note late rule 53 restock damaged write off input tax s.17(5)(h) cancel super admin edit log document lock take over return note documents card buyer asked wallet refund to wallet at your request
source_of_truth:
    - packages/contracts/src/returns.ts
    - packages/core-domain/src/invoicing/credit-note-rules.ts
    - packages/core-domain/src/ports/returns.repository.ts
    - packages/adapters-db-mongo/src/repositories/returns.repository.ts
    - apps/api/src/returns
    - apps/api/src/documents/credit-note-print.ts
    - apps/api/src/invoicing/books-documents.service.ts
    - apps/api/src/ledger/edit-log.ts
    - apps/admin/src/app/features/order/details/order-returns.ts
    - apps/admin/src/app/features/accounts/return-page.ts
    - apps/admin/src/app/features/accounts/credit-note-page.ts
    - apps/admin/src/app/features/accounts/edit-log-rows.ts
    - apps/admin/src/app/features/order/details/order-documents.ts
    - apps/admin/src/app/shared/components/document-lock/document-lock.ts
---

# Returns and credit notes

A return changes nothing in stock or the books until its credit note is issued. A credit note quotes one tax invoice and takes its lines and tax from that invoice's lines, never from today's product.

## The flow

1. **Start a return** on a delivered order (order page, Returns and credit notes). It is allowed until the return window closes: delivery day plus `accounts.returns.windowDays` (7 by default). An order delivered outside the company's own country has no return while `accounts.returns.acceptFromAbroad` is off (the default): the card says so and Start a return is off ([the rule](../business-flows/returns-refunds-and-notifications.md#returns)). Pick pieces (no more than bought less already asked back; a line sold as not returnable only when it came damaged, is the wrong item or isn't as described), why, how it comes back, and where the refund goes. On a phone or tablet (below 992 pixels, where the popup is 500 pixels wide) each piece is a card with the same fields as the table: what was bought or is in the parcel, what was returned before, the price, and the box for the quantity to return now. A Return now box below 0, not whole pieces (fabric: steps of 0.1 m), or more than was bought (or is in the parcel) less what was returned before is marked in red with the reason under it, in both layouts, and Start stays off until it is put right. The API refuses the same: the quantity must be a whole number from 0 (`ReturnStart`), and no more than bought less returned before (`return_too_many`). The return is numbered as the order's child, `ST-2611-482190/R1`, and starts as Asked. Start pressed twice, or again after a lost answer, makes one return ([Saves that add something once](../backend/adds-once.md)).
2. **Pickup booked**, then **Received**. A parcel the customer sends goes straight to Received. Received may name the store the pieces were handed in at (`{ to: 'received', atLocationId }`): an open location of the invoice's GST registration (`return_place_unknown`, `return_place_other_gstin`), where the person marking it works. The return keeps it as `receivedAtLocationId`, and that store's people can then open and check the return. Left out, the pieces arrived where the order was sent from. While its pieces have not arrived (Asked or Pickup booked), a return can be **withdrawn** with a reason (`POST /admin/returns/:id/step` with `{ to: 'cancelled', reason }`, logged as `returns.withdraw`): nothing has moved in stock or the books, and its pieces can be asked back again. Once the pieces are received they are back in the shop, so withdrawing is refused (`return_withdraw_after_receipt`) and the return ends with its credit note; otherwise the pieces would stay outside stock with nothing recording whether they went back to the buyer or were kept. Once the note exists it is undone by the note (Cancel or a debit note); withdrawing is refused (`return_step_refused`).
3. **Check each piece**: back to stock (for sale), damaged and kept (on hand but held, reason `damaged`, shown in Stock › Held), or written off (not added back).
4. **Make the credit note**: a draft with the checked pieces' share of their invoice lines, a delivery share line, the s.34 deadline, and the pieces' own cost. After that day it is a [commercial credit note](#a-credit-note-after-the-gst-deadline).
5. **Issue** (one transaction): the `CN/` number for the invoice's GSTIN (a commercial one takes the company's `CC/`), pieces back at the invoice's location, or the store they were handed in at, in a cost layer at their own cost (held when damaged), the posting, and the return moves to Credit note.
6. **Refund now**: each payment back its own way, in the refund table ([Refund vouchers](./refund-vouchers.md#the-refund-table-each-payment-back-its-own-way)). The return moves to Refunded.

A **price adjustment** is a credit note without goods: each line lowered by an amount, with the tax taken out at the line's rate. Its lines are all on one invoice; lines of another are refused by their SKUs (`credit_note_problem:one_invoice_only:<SKUs>`), and each invoice gets its own note. A **parcel brought back** undelivered gets a credit note for all of its invoice's pieces, back to stock, and is marked `returned` in the same transaction ([How a parcel ends](../business-flows/order-fulfilment.md#how-a-parcel-ends)).

## Rules

| Rule                       | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Deadline (CGST Act s.34)   | The day the dated rule data gives for the invoice's own date (`credit_note_deadline`), or the day the GSTR-9 of its year was filed when that is earlier. A note issued after it is a commercial credit note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| One note, one invoice      | Several notes may quote one invoice; together they never give back more than it, in pieces or money                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| The note's total           | A whole rupee, by the running total: what all the notes of the invoice come to together is rounded, and each note states what it adds to that (`noteTotals` with `invoiceLeft`). So no rupee builds up over several returns, no note states more than the invoice has left, and the one that takes everything left takes exactly that. Its Round off row holds the difference. Where earlier notes were each rounded alone, they keep their figures and the next note evens them out, so its Round off can be more than ₹1: after three notes of ₹500 for pieces of ₹499.60, the next one for such a piece says ₹498, with a Round off of −₹1.60. "Never more than was invoiced" is checked lines against lines, to the paisa, so an invoice that was rounded down can be credited in full |
| Part of a line             | Each piece's share of what the notes in force left of the line, in every column (taxable value, CGST, SGST, IGST); the last pieces take all of it, so the notes add up to the line exactly, in whatever order they are issued (`creditLinesFor`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Open drafts                | A draft follows its invoice. When another note on it is issued, cancelled or undone by a debit note, its drafts are worked out again in the same transaction. One whose figures change moves on a version, and its edit log shows the total before and after. Issue works the draft out once more, so whoever has older figures open is told that the note changed                                                                                                                                                                                                                                                                                                                                                                                                                         |
| After a price adjustment   | A return gives back only what is still invoiced: the line less what earlier notes (price adjustments included) gave back on it, spread over the pieces left, the last pieces taking the rest. A return of pieces with nothing left to give back is refused at the start (`return_nothing_left_to_credit`). A price agreed lower by more than its own line has left is refused with what is left (`credit_note_problem:more_than_the_line:<SKU and amount>`)                                                                                                                                                                                                                                                                                                                                |
| Paid in full by a discount | Pieces a coupon or promotional gift card money paid in full stand on the invoice at ₹0 and come back on a credit note of ₹0: the pieces and their cost return, nothing is posted to the customer or the tax ledgers, and the return moves to Refunded with Issue, as there is no money to give back. Their number, not their amount, says when they were credited already (`too_many_pieces`). The promotional money goes back with the note ([Promotional money](../business-flows/gift-cards.md#refunds)). A note with nothing to post, when the cost isn't known, stands without an entry                                                                                                                                                                                               |
| Kept on the account        | "Kept on the customer's account" is a business buyer's own account. For a buyer without one, starting a return or a price adjustment that way is refused (`refund_customer_account_business_only`); a note of such a buyer that is kept with no method (refund `kept`) is paid out with Refund now, and `GET /admin/accounts/credit-notes/kept-for-persons` (`accounts.index`, read only) lists every such note                                                                                                                                                                                                                                                                                                                                                                            |
| Delivery share             | A delivery share line at ₹0: a return gives none of the delivery charge back                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Written-off pieces         | Not added back; Issue takes back their input tax (s.17(5)(h)), see Posting                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Fabric by the metre        | Return lines carry the invoice line's unit (`MTR`). Quantities stay in tenths of a metre; the order's returns card, the return page, the credit note page and the counter exchange show and take metres (2.3 typed is 23 kept), and the price reads per metre. What a length is worth is its part of the invoice line's own total (`partOfInvoiceLine`), as its credit note gives, never its rounded price per tenth times the length                                                                                                                                                                                                                                                                                                                                                      |

## Posting

| Debit                                                   | Credit                           |
| ------------------------------------------------------- | -------------------------------- |
| Sales returns (taxable value), Output CGST/SGST or IGST | Sundry debtors (total), rounding |
| Stock in hand (restocked and damaged pieces at cost)    | Cost of goods sold (the same)    |
| Stock loss (written-off pieces' input tax)              | Input CGST and Input SGST        |

The input tax line is a voucher of its own: each written-off piece's cost times the line's GST rate, split into CGST and SGST (purchases are taken as made within the State). Nothing is posted when no piece was written off. Cancel and debit notes post its opposite.

Refund: debit Sundry debtors, credit the gateway's own clearing (gateway; where Where money lands puts gateway money while the gateway has no bank) or the chosen cash or bank ledger (by hand). A gateway refund uses our own reference, `CN` and the note's id in letters and digits only (at most 30, CCAvenue's limit), so a retry never refunds twice.

A PayPal payment's share goes to the customer's wallet instead (Credit: Customer wallet balances). When the return
wasn't the customer's choice, the wallet also gets the PayPal mark-up that was in the order's foreign price: the PayPal
share × the order's mark-up percent, debited to PayPal mark-up refunded on the same voucher
(`CreditNote.refund.markupINR`). The credit note itself stays at the invoice value, so its GST doesn't move. The
mark-up goes back for these:

| Credit note                                               | Mark-up  |
| --------------------------------------------------------- | -------- |
| Goods returned: damaged on arrival                        | Refunded |
| Goods returned: wrong item                                | Refunded |
| Goods returned: not as described                          | Refunded |
| Parcel lost or damaged by the courier (`lost_in_transit`) | Refunded |
| Goods returned: size or fit                               | Kept     |
| Goods returned: changed mind                              | Kept     |
| Goods returned: other                                     | Kept     |
| Price adjustment                                          | Kept     |
| Parcel refused at the door (`undelivered`)                | Kept     |

The rule is `markupBackOnCreditNote` in `packages/core-domain/src/wallet/wallet-rules.ts`. A refund popup shows the mark-up given back or kept, with the reason. A refund can also be set off against what a business account owes ([Refund vouchers](./refund-vouchers.md#set-off-against-unpaid-invoices)).

**The refund table.** Start a return's **Refund to** and a credit note's **Refund now** use the same table as Cancel and
refund ([Refund vouchers](./refund-vouchers.md#the-refund-table-each-payment-back-its-own-way)): one row per payment,
each rupee row back its own way, its **Change** link offering a bank transfer, cash, or "To the buyer’s shop wallet,
because the buyer asked" with **How the buyer asked** and **Their words**.

- **Start a return** moves no money, so its rows ask for no ledger or reference. Each rupee row's pick is kept as
  `OrderReturn.refundWays` (`own`, `bank_transfer`, `cash` or `wallet` per payment), copied to the credit note made from
  it (`CreditNote.refundWays`); Refund now opens with each row on that pick. A row picking the wallet makes the return's
  `refundTo` `wallet` with its `buyerAsked`.
- **Refund now** sends `{ how: 'each', payments: [{ paymentId, way }] }`. The rest of the note (after the gift card and
  wallet shares) is shared between its payments as they paid, to the paisa, and no payment is asked for more than earlier
  refunds left on it: what one has no room for goes to the others (`creditNoteRefundShares`). A refund that was started
  and not finished keeps the shares it started with (`refund.sending.shares`). Each share goes back its own way: a gateway
  refund for that share only (`CN`, then `CN2`, `CN3`… for further gateway shares on the same note), the card machine against its clearing, UPI from a bank, cash from a cash
  ledger, or the wallet at the buyer's request. Every share is checked before any gateway is asked; then one transaction
  posts a voucher per share (Debit Sundry debtors, Credit where it went) with the wallet's own share and the gift card
  share, and marks the note paid. `CreditNote.refund.parts` lists each share (payment, how, amount, reference,
  ledger, voucher); the note's other refund fields name the first. `GET …/refund-split` returns `rest`: one row per
  payment with what it paid and its share.
- **Out of a cash box** a refund is paid only by somebody who works at the box's location (`location_out_of_scope`), by any
  of the ways above and for the rest of a set-off. It is asked before a gateway is, and before anything is saved. The
  counter's exchange pays its difference from the till of the bill's own location in the same way. **Refund now** lists only
  the boxes the person may pay out of.

- A return started to the wallet (`refundTo: 'wallet'`, with `buyerAsked`) keeps the request; the credit note made from it
  carries it (`CreditNote.buyerAsked`), and Refund now opens on the wallet with the request filled in. Without the request
  the start is refused (`refund_wallet_needs_buyer_request`); without a customer account, `refund_wallet_needs_customer`.
- Refund now with `{ how: 'wallet', buyerAsked }` puts the whole note in the wallet: the PayPal share as always (with its
  mark-up when it goes back) and the rupee share at the buyer's request, on one voucher (Debit Sundry debtors, Credit
  Customer wallet balances, PayPal mark-up refunded for the mark-up). `CreditNote.refund.buyerAsked` keeps the request
  and the note's log gets a `creditNote.buyer_asked` row. Without the request the rupee share is refused
  (`refund_wallet_needs_buyer_request`).
- `GET …/refund-split` also returns `paidFrom` (each rupee payment's method, gateway and reference, for the first
  choice's words) and `walletAskable` (the order has a customer account and the wallet is wired in).
- The credit note prints "Refunded to your shop wallet at your request" under Refund to; its page lists the request in
  What it changed. The return note prints "₹… to your shop wallet, at your request".

**How much can go back.** A credit note first lowers what its order owes, so Refund now gives back at most what the order holds above its worth (`noteRefundableINR`), less what another note of the same order is sending at a gateway. Every refund works it out again in the transaction that saves it (`credit_note_refund_money_moved` when less than the amount is left). The same limit holds for a set-off against the business's other invoices: with nothing received it is refused (`credit_note_refund_nothing_received`), and it is not ticked in the pop-up. When nothing can go back, the note's page has no Refund now and says that the note lowered what the buyer owes. **Waiting for buyer** on Accounts › Credit notes lists a note only while its order has money to give back.

A business buyer's own account (Customers › the business) gets an entry for each step of a note on an order charged to it (`chargedToAccount`): the credit note (the total off), the refund, a debit note or a Cancel (the total back on). An order the business paid like any other was never charged there, so its note enters only what stays on the account (`accountFollows`): the part set off against the business's unpaid invoices, and the part kept on the account, which comes off again when the note is undone. Shoppers without a business account have none; their credit sits in Sundry debtors.

## A credit note after the GST deadline

CGST Act s.34(2) lets a credit note lower GST until a last day. A note issued after it gives the buyer the same money and brings the goods back the same way, but it lowers no GST. It is a **commercial credit note**.

- **Decided at Issue.** The day is read again when the note is issued, never kept from the draft. A draft that passes it changes kind, and its page says so in a banner before it can be issued. The page sends the kind it showed; when the note is another kind by then, Issue is refused (`credit_note_kind_changed`) and the page reads the note again.
- **Every kind of note.** Goods returned, a price adjustment, a parcel brought back, a parcel lost, and pieces cancelled before they left. A cancel or a counter exchange that makes and issues its note in one step takes the kind of that day.
- **Its number.** `CC/26-27/000001`, counted by the company and not by the GST registration, because it is not a GST document. The debit note undoing one takes `CD/…`.
- **Its posting.** Output tax is not touched. The tax the note would have lowered is our cost:

    | Debit                                                                                                 | Credit                           |
    | ----------------------------------------------------------------------------------------------------- | -------------------------------- |
    | Sales returns (taxable value), GST borne on late credit notes (the CGST and SGST, or IGST, inside it) | Sundry debtors (total), rounding |
    | Stock in hand (restocked and damaged pieces at cost)                                                  | Cost of goods sold (the same)    |

    A saree sold for ₹5,250 (₹5,000 and ₹250 GST) that comes back after the day: Sales returns ₹5,000, GST borne ₹250, Sundry debtors ₹5,250. The ledger is one posting rule (`CREDIT_NOTE_GST_BORNE`, role `gst_borne_on_credit_notes`), which comes with version 15 of the shared chart or is made on first use under Indirect expenses, and can be pointed at another ledger on the **Roles** page of Settings › Accounts templates.

- **In no GST return.** It is in no table of GSTR-1, not in table 13, and not in GSTR-3B. A buyer registered for GST keeps the input tax it took on the invoice.
- **Its paper.** Its own format, **Commercial credit or debit note** (`commercialNote`): the pieces at what was paid, no tax columns, and a locked line saying that GST is not reduced.
- **Undone** by a commercial debit note, which puts the sale back, takes the GST borne off the cost again, and changes no GST return.
- **In the lists.** The credit notes and debit notes lists say "Commercial: GST not reduced" under its number, their tax total leaves it out, and the report builder names it `commercialCreditNote`.

## Undoing a credit note

- **Cancel**: a super admin only, while the note's month isn't marked filed for its GSTIN, its books are open, and no refund has been paid. Everything is reversed (pieces out, their cost layer and hold, the opposite posting on the note's date). The number stays, marked cancelled.
- **Debit note**: once the month is filed or closed, a `DN/` note in the current month undoes it: the opposite posting, and the pieces out of stock again. Money already given back on the note is owed again: the order shows it as due, and the pop-up says so first.

Either way the return goes back to Checked with no credit note on it, in the same transaction, so its pieces can be credited again. The next note is judged by its own day: after the last day to lower GST it is a commercial one, whatever the first one was.

Promotional gift card money the note had given back goes off the card again in the same transaction, as far as it is still there. A debit note is never refused for what the buyer has spent: the edit log and the card's history say how much could not be taken back, and that part counts when the same pieces are credited again ([Promotional money on a cancel or a return](../business-flows/gift-cards.md#refunds)).

The pieces come out of the place the note put them back at. A damaged piece still on its hold leaves with the hold; one let go since is a free piece and leaves as one. When they are not free there (sold, kept for an order, moved or set aside), the undo is refused by name (`credit_note_pieces_gone`).

## Reversing a refund

A paid refund can be reversed when the money never went out or the buyer sent it back. While a note's refund is paid, **Reverse this refund** (`refund.action`) sits in Refund now's place, and What it changed names the refund itself: the day it was paid, how, from which cash or bank ledger, its reference and its entry.

The pop-up's checks come from `GET /admin/accounts/credit-notes/:id/refund-undo?on=<day>` (`ReturnsService.refundUndoChecks`). The answer list (`offered`) follows how the money went:

- **It never went out** (today): offered for a refund paid by hand (bank transfer, UPI, cash) that no accepted bank statement line matched and no closed cash sheet of its day holds (`LedgerService.entryHolds`). A wallet share counts only while the wallet's free balance covers it.
- **The buyer returned the money** (its day, the cash or bank ledger it came into, and its UTR): offered when every part went out as money, by hand or through a gateway, a card machine or PayPal. An accepted gateway refund can't be taken back. A refund that went to the wallet and was then [made inside PayPal](/business-flows/wallet-and-disputes#refunds-recorded-from-paypal) counts as PayPal money: only its coming back is recorded, and nothing is taken from the wallet again.
- **A gift card share** only while every new lot it put back on its cards is unspent (`GiftCardsService.refundLotsWhole`); "It never went out" then takes them back in the undo's transaction (`takeBackRefund`: each lot emptied, a `refund_undone` card entry once per key, the draws' `refundedINR` lowered again). A lot partly or fully spent refuses it (`gift_card_spent`).
- **Not undone here:** a set-off.
- **Either answer** needs a paid refund, no debit note, and the books open for the day (`LedgerService.dayOpenFor(day, 'creditNoteRefund', registration)`).

`POST …/refund-undo` makes the same refusals (`credit_note_refund_undo_refused:<why>`, `…_not_paid`, `…_date_range`, `…_date_needed`, `credit_note_refund_needs_cash_or_bank`).

- **Never went out.** Every entry the refund posted (its own, the wallet share's, each part's) is reversed by `LedgerService.reverseForDocument` under `creditNoteRefund:<id>:undo~<round>:<entry>`. The wallet share goes back out as a `refund_undone` move. The business account is credited again (`reversal`), and the return goes back to Credit note issued.
- **Came back.** The refund's own entry stays. A new entry on the day it came back records the money: that ledger Dr, Customers Cr, under `creditNoteRefund:<id>:back~<round>`. **Into** opens on the ledger the refund was paid from. When that is a [cash box of a location the person doesn't work at](./cash.md), it is not in the list, Into opens empty, and the pop-up says that somebody who works there records money that went back into that box. The day is picked from the calendar, from the day the refund was paid to today in India; the API refuses any other (`date_before_event`, `date_after_today`), and a day whose books are shut (`date_month_closed`, `date_month_locked`, `date_year_closed`).

Either way the refund is `due` again, with the undo kept in `refund.undone`: how, the day, the reason, who (their name as on that day, kept on purpose), what was undone and the entries it posted.

A payout file's refund row finds a later round's gateway or card machine refund too: the round paid now first, then each earlier one whose money came back (`refundRounds` in `settlements.service.ts`; the document's id carries its round, `<id>~<n>`, which names the entry's key and keeps rounds apart in "taken by an earlier payout").

The next refund is a new round. Its entry keys, wallet move and gateway and wallet references carry the count of undos (`creditNoteRefund:<id>~<n>`, `CNG<n>…`, `WCNG<n>…`), so it is never taken for an earlier one. After it, What it changed reads "Due again" with the entry that reversed it or recorded the money.

`creditNoteRefund` is in `DOCUMENT_SOURCES`, so these entries show "Change this through its document." and their History says the credit note's refund was paid and posted them.

## An extra charge on an earlier invoice

A debit note also bills money charged after an invoice (Section 34(3); a supplementary invoice is a debit note in law). It carries a split order's extra delivery when the pieces of the parcel sent separately are on a tax invoice already, as they are once a stock-out note is invoiced. A parcel whose pieces are invoiced as it leaves (an order packed before it had a stock-out note) carries the extra delivery on that invoice instead ([tax invoices](./tax-invoices.md)).

- **Its line**: one delivery line, "Extra delivery charge", under the courier service code 996812, at the rate given (the parcel's goods' highest rate on that invoice; none on a bill of supply). The amount includes GST, as a delivery charge does, split CGST and SGST or IGST as the invoice is.
- **Its posting**: as an invoice's, with no stock: the order's customer advance first, then Sundry debtors, against Sales and output GST. Its voucher (`debitNote:<id>`) counts in the order's advance, so a later invoice never uses the same money.
- **Its number**: from the Debit note series of the invoice's GSTIN (`DN/…`, counter `DN@<gstRegistrationId>`). Only a buyer's debit notes are in that series. A purchase return is sent on its own Purchase return note (`PR/…`), which the company counts, so the series GSTR-1 lists holds no paper of ours to a supplier. A purchase return that was issued a `DN/…` number keeps it.
- **One per parcel**: asked again for the same shipment, it returns the note already made. It runs in the caller's transaction (the dispatch), refuses an invoice of another order or a cancelled one, and is in the edit log as `debitNote.extraCharge`.
- **In GSTR-1**: with the other debit notes (9B for a registered buyer, 9B unregistered for a large inter-State sale, otherwise netted into B2CS). In the HSN summary its line joins the invoices' delivery row (996812, no unit, no quantity); the credit note's delivery-share line does too.
- **Print**: a **supplementary invoice**, on its own document format, Settings › Document formats › Sales › **Supplementary invoice** (document `supplementaryInvoice`). Only the paper is its own: the note keeps the debit note's DN number, series, books and GSTR-1 place, and the Documents card's eye and the Accounts debit-note print open it from `GET /admin/accounts/debit-notes/:id/pdf`, which picks the format by the note's kind (`debitNoteFormat`). Its starter format takes the tax invoice's blocks that apply to one extra charge: the seller lines (the GST seller lines), the title with **Original for recipient**, the details (Invoice no. = its DN number, Invoice date, Order, **For tax invoice** "TI/26-27/000005 of 22 Dec 2026", Place of supply, Reverse charge), Billed to and Shipped to (the invoice's buyer, as the note keeps them), the lines table with its one line read as the charge ("Extra delivery for parcel ST-…/P2", quantity 1, the delivery service code 996812), the HSN summary, the totals (a Round off row only when there is one), the amount in words, the payment box, the declaration (offered, off in ours) and signature, and the footer. The note keeps the invoice's date (`invoiceDate`) as issued; a note that holds no invoice date names the invoice by its number alone. Its seller details are kept under the debit note (`documentIssuers` key `debitNote:<id>`). Every other debit note prints on the Debit note format. Its Payment line prints once its charge is paid (see below). The order page names it too: the Shipping charge card's extra delivery line reads "Billed on supplementary invoice DN/…, for tax invoice TI/…" (the parcel's `extraBilledBy` keeps both numbers), and the Documents card lists it as Supplementary invoice.
- **Its Payment line**: "Paid · UPI · ref 425519904417", in the words of the [tax invoice's](./tax-invoices.md#the-payment-line), once money covers its total; until then there is none. The note keeps how far the order's payments had covered the charge when it was made and what the order still owed for earlier bills (`paidAhead`, kept as issued). When it prints, the payments received after it count in the order they came, the earlier bills first (`supplementaryPaymentLine`). The line belongs to the moment the total was covered and is worked out as of that moment, so the paper reads the same for good: a later charge, payment, refund or second note never changes it, nor does a payment it names that bounces or is taken back afterwards. A payment taken back before that moment doesn't count. A note made before `paidAhead` was kept prints no line.
- **For the orders side**: `BooksDocumentsService.extraChargeDebitNote({ orderId, invoiceId, shipmentId, amountINR, ratePercent, reason }, actorId, context?)` (`ExtraChargeDebitNoteWrite`), exported by the invoicing module. A business buyer's account entry for the charge is the order side's, where the charge is made.

## A parcel the courier lost or damaged

`POST /admin/orders/:id/parcels/:shipmentId/lost` (`order.ship`) makes a credit note draft of kind `lost_in_transit` for exactly the pieces that travelled in that parcel, on the invoice that holds each line. It takes the cause and what happens to the pieces:

| Cause     | Outcome allowed          | What Issue does with the pieces                                             |
| --------- | ------------------------ | --------------------------------------------------------------------------- |
| `lost`    | `write_off` only         | Nothing comes back: the pieces are written off and their input tax reversed |
| `damaged` | `damaged` or `write_off` | Held as damaged at the invoice's location, or written off when past use     |

The buyer's refund goes to the original payment, as for a parcel brought back. One draft exists per parcel and invoice: a second call returns the first draft, and a parcel already credited as undelivered is refused (`credit_note_parcel_already_credited`).

The parcel is marked `lost` in the transaction that drafts the note, and the order's status follows its parcels. A delivered parcel can only be `damaged`: it stays Delivered, and `lost` is refused for it (`credit_note_parcel_delivered_not_lost`). A parcel marked as come back is refused too (`credit_note_parcel_ended_otherwise`) until its credit note is undone and it is set back to Shipped.

What the courier pays for the parcel is recorded on the issued note with `POST /admin/accounts/credit-notes/:id/courier-claim` (`accounts.post`): the amount, the day it came in (from the day the parcel left to today in India), a reference, and the cash, bank or COD receivable ledger it came into, no [cash box of another location](./cash.md). It posts that ledger against Other income, outside GST, once per note (`credit_note_courier_claim_recorded` on a second try; `credit_note_courier_claim_not_open` for a note of another kind or one not issued). When that day lies in a month shut for receipts, the answer names the first open day; sent back as `bookOn`, the entry goes on that day and the claim keeps the day the money came. The buyer's refund is untouched by it.

## Limitations

- The lost or damaged parcel step and the courier's compensation are API routes only: the order page's Returns and credit notes card has no control for either.

## Edit log

The issued note's page shows its edit log: When, Who (with their role the first time they appear), What, Field, Before, After and Why. It is read from the audit log (books tier, 8 years) and lists the draft, every changed quantity or reason, Issue with its number, the system's posting, each print, a refused or done Cancel with the reason, the refund, a debit note, and lock take-overs and release requests. Nothing in the app can change it.

## One person edits a draft at a time

A draft is held by the person editing it (document locks). They keep it while they are active on the page; it is released when they leave or after 2 minutes without activity. Everyone else reads the draft under a banner naming the holder and their role, since when and how long ago they were last active, with Save and Issue switched off. They can:

- **Ask them to release it**: the holder's page shows who asked and a Release it button. The ask and its line in the edit log are saved together, or neither is.
- **Take over** (super admin): logged with both names.

## Documents on the order page

The order page's Documents card lists every document of the order: tax invoices, receipt vouchers, packing slips, returns, credit notes, debit notes and [refund vouchers](./refund-vouchers.md), each with its number, date and amount. The eye opens its own page (a debit note opens the credit note it undoes); the printer prints it on its format. A draft credit note has no print. The return page's **Print return note** prints the Return note format: what came back, in what condition, the reason, and where the refund goes.

## API

| Method | Path                                                         | Permission                        | What                                                                |
| ------ | ------------------------------------------------------------ | --------------------------------- | ------------------------------------------------------------------- |
| GET    | `/admin/orders/:id/returns`                                  | `order.index`                     | What can come back, the windows, every return and note of the order |
| POST   | `/admin/orders/:id/returns`                                  | `order.return`                    | Start a return                                                      |
| POST   | `/admin/orders/:id/price-adjustment`                         | `order.adjust`                    | A credit note draft for a price agreed lower                        |
| POST   | `/admin/orders/:id/parcels/:shipmentId/undelivered`          | `order.ship`                      | A credit note draft for a parcel brought back                       |
| POST   | `/admin/orders/:id/parcels/:shipmentId/lost`                 | `order.ship`                      | A credit note draft for a parcel the courier lost or damaged        |
| GET    | `/admin/returns/:id`                                         | `order.index`                     | One return                                                          |
| GET    | `/admin/returns/:id/pdf`                                     | `order.index`                     | The return note (PDF)                                               |
| POST   | `/admin/returns/:id/step`                                    | `order.return`                    | Pickup booked, Received, or withdrawn                               |
| POST   | `/admin/returns/:id/check`                                   | `order.return`                    | What happens to each returned piece                                 |
| POST   | `/admin/returns/:id/credit-note`                             | `order.return`                    | The credit note draft from a checked return                         |
| GET    | `/admin/accounts/credit-notes`                               | `accounts.index`                  | Credit notes in a period                                            |
| GET    | `/admin/accounts/credit-notes/kept-for-persons`              | `accounts.index`                  | Notes kept on account for buyers with no business account           |
| GET    | `/admin/accounts/credit-notes/:id`, `…/:id/pdf`, `…/:id/log` | `accounts.index` or `order.index` | One note, its PDF and its edit log                                  |
| PUT    | `/admin/accounts/credit-notes/:id`                           | `accounts.post`                   | Save a draft                                                        |
| DELETE | `/admin/accounts/credit-notes/:id`                           | `accounts.post`                   | Delete a draft                                                      |
| POST   | `/admin/accounts/credit-notes/:id/issue`                     | `accounts.post`                   | Issue: the number, stock and the books in one transaction           |
| GET    | `/admin/accounts/credit-notes/:id/cancel-checks`             | `accounts.index`                  | Why the note may or may not be cancelled                            |
| POST   | `/admin/accounts/credit-notes/:id/cancel`                    | `accounts.post` (super admin)     | Cancel an issued note while its month is open                       |
| POST   | `/admin/accounts/credit-notes/:id/debit-note`                | `accounts.post`                   | Undo the note with a debit note                                     |
| GET    | `/admin/accounts/credit-notes/:id/refund-split`              | `refund.action`                   | How the refund splits between the wallet and the rest               |
| POST   | `/admin/accounts/credit-notes/:id/refund`                    | `refund.action`                   | Refund now                                                          |
| GET    | `/admin/accounts/credit-notes/:id/refund-undo`               | `refund.action`                   | What reversing the paid refund checks, for a day                    |
| POST   | `/admin/accounts/credit-notes/:id/refund-undo`               | `refund.action`                   | Reverse the paid refund                                             |
| POST   | `/admin/accounts/credit-notes/:id/courier-claim`             | `accounts.post`                   | Record what the courier paid for a lost parcel                      |
| GET    | `/admin/accounts/debit-notes/:id`, `…/:id/pdf`               | `accounts.index`                  | One debit note and its PDF                                          |
| GET    | `/admin/document-locks/:type/:id`                            | signed-in admin                   | Who holds a draft, and their role                                   |
| POST   | `/admin/document-locks/ask-release`                          | signed-in admin                   | Ask the holder to let go                                            |

Three permissions cover the order-side steps: `order.return` (Returns and exchanges) starts a return and moves it to its credit note draft, `order.adjust` makes a price adjustment, and `order.ship` records what happened to a parcel. The credit note itself is an accounts document (`accounts.post` to save, issue, cancel or undo), and money going back is always `refund.action`. A person who sees orders but not the books can still open a note, its PDF and its log from the order page.

`GET /admin/orders/:id/returns` also returns the order's `documents` for the Documents card.

## Collections

`orderReturns` (one per return; saved only when nobody saved it since), `creditNotes` (drafts by version; a number unique within its GSTIN once issued), `debitNotes`.
