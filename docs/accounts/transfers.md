---
title: Stock transfers
description: Stock by location and requests from several stores at once, requests between locations, stock sent without being asked, approval that keeps the pieces, the stock-out checklist and dispatch with a delivery challan or a branch invoice, the stock-in checklist, transit losses, the claim on the carrier (paid, written off, undone), and the books at each step.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: cancel in transit return to sender transfer back undo stock transfer branch transfer location warehouse store request send stock approve pack dispatch receive delivery challan rule 55 branch invoice IGST CGST SGST another State GSTR-1 B2B e-way bill stock in transit transit loss carrier claim carrier paid write off the rest claim open input tax reversal seal checklist cost layer FIFO
source_of_truth:
    - packages/contracts/src/transfers.ts
    - packages/core-domain/src/locations/transfer-rules.ts
    - packages/core-domain/src/ports/transfer.repository.ts
    - packages/adapters-db-mongo/src/repositories/transfer.repository.ts
    - apps/api/src/transfers
    - apps/admin/src/app/features/transfers
    - apps/api/src/locations/locations.service.ts
    - packages/adapters-db-mongo/src/repositories/location-use.repository.ts
    - apps/admin/src/app/features/setting/locations/location-page.ts
---

# Stock transfers

A location asks another for stock, or a location sends stock without being asked; the sender approves, packs and dispatches it; the receiver counts what arrived. The cost layers travel with the pieces, so a transfer never changes what they cost. Every step writes the stock, the books and the edit log in one transaction.

## Stock by location

Stock › Stock by location lists each item's stock on hand at every active location, the location the header chip is on first and marked "(you)", what is on the way in transfers, and the total. Low and Out are the stock list's own filters across the business. The search box asks for the list once typing pauses, and the last list stays on screen while the next one loads; the chips and the box stay in place while a list loads or after one fails. Request stock opens on a row, or from the header for any item on the page; its "for" offers only the reader's own locations, the header's first when it is one of them.

**Request from several stores** (header, for people with `transfer.create` who work at a location) switches the screen into request mode; Request stock and Send stock stay as they are. The stock goes to the header's location when the reader works there, else their first. Every other location that has an item free gets a quantity box under its number, capped at its free stock; that location has none. Boxes stay filled across pages and searches. A bar under the table keeps the running total ("8 pieces of 3 items from 3 stores", each store's share) and its button names how many requests will go out. **Review** groups the items by the store they come from, one request per store with all its items, and takes **Needed by** (from today to the planning horizon) and a note for the stores. **Send** makes every request at once; a refused one stays in the review with its reason while the others go, and **Back** returns to the grid with the boxes as they were. After sending, the toast says how many went and their boxes clear; each request then goes on exactly as one made from Request stock. Leaving the page, switching the mode off or reloading with boxes filled asks first.

**Needed by** on any request is picked from the calendar, from today to the planning horizon of [Settings › Date rules](../admin/date-rules.md), or left empty; the API refuses any other day (`date_before_now`, `date_beyond_horizon`), also on Send stock when a script sends one. Order cards on Create order and at a counter ask for stock the same way (see [Counter sales](./counter.md#stock-at-the-counter)).

**Send stock** (header, for people who work at a location and hold `transfer.manage`) is the same pop-up the other way: from their own location (a chooser when they work at several) to any other, with what is free there. It says which document the move goes on before anything is sent: a delivery challan within one GSTIN, a branch invoice with CGST and SGST to another GSTIN of the same State, or with IGST to another State, and the e-way bill limit. A move to or from another State with no GST registration at that end is refused in the pop-up as on the server. Sending is the approval, so the pieces are kept at once and the transfer opens at its stock-out checklist.

## Where locations are set up

A transfer runs between two locations of Settings › Locations. The list of locations, a location's own page with its Stock, Orders, Transfers, Cash, Users and P&L tabs, the form and what switching a location off checks are on [Locations](../admin/locations.md). Two of its rules decide what a transfer may move:

- **Who may send and receive.** A person requests stock for, sends from and receives at only the locations they work at ([Works here and Can only look](../admin/locations.md#works-here-and-can-only-look)).
- **Stock with no location.** Cost layers that carry no location count as the default stock location's, and a stock move whose document names no location goes there ([The default stock location and website stock](../admin/locations.md#the-default-stock-location-and-website-stock)).

## Steps

| Step       | Who                                | What happens                                                                                                                                                                                                                                                                                                            |
| ---------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Requested  | A person at the receiving location | `TR/26-27/000019`: which item, from which location (with what it has free), how many, needed by, a note. Nothing moves. Refused to or from another State when that end has no GST registration there.                                                                                                                   |
| Sent       | A person at the sending location   | Send stock: the same fields without "needed by". Reads "Sent" on the transfer's page. Kept and approved in the same step, so it goes straight to Packing.                                                                                                                                                               |
| Approved   | The sender (`transfer.manage`)     | The pieces are kept for the transfer at the sender (reserved: nobody else can sell them). Refused when the sender hasn't that many free, with how many it has now. Or rejected with a reason.                                                                                                                           |
| Packing    | The sender                         | The stock-out checklist: tick or scan every piece, seal number, boxes, photos of the sealed boxes, vehicle or courier, the e-way bill with its two dates and, optionally, the portal's PDF. Saved as it goes.                                                                                                           |
| In transit | The sender: Dispatch               | Off until every piece is packed, the seal number is in, and the e-way bill number when the consignment's value is above Rule 138's limit (RS-GST on the day, a State's own limit for a move within it; see [E-documents](../gst-edocs/overview.md)): at cost on a challan, with its tax on a branch invoice. See below. |
| Received   | The receiving location             | The stock-in checklist: what arrived and how much of it is damaged, per line.                                                                                                                                                                                                                                           |
| Cancelled  | Either end, before dispatch        | With a reason; anything kept is let go.                                                                                                                                                                                                                                                                                 |
| Cancelled  | The sender, in transit             | Cancel the transfer opens a pop-up: "The goods never left" or "Return to sender". See [Turning a transfer round](#turning-a-transfer-round). A transfer returned to its sender reads "Returned to sender".                                                                                                              |

## Dispatch

- The pieces leave the sender oldest first: its own cost layers, and layers that carry no location when it is the default stock location. Of one item on two lines, the second takes what the first left. A piece with no recorded cost is refused.
- **Within one GSTIN:** a delivery challan is numbered (`DC/…`, Rule 55: not a sale), and the books move Stock in transit Dr · Stock-in-hand Cr at cost. No tax. The number comes from Settings › Document numbering's Delivery challan series of the registration the sending location falls under (its own, else the home registration; counter `DC@<gstRegistrationId>`, `GstLocations.registrationIdAt`). Order parcels and purchase returns under that GSTIN take the same counter, so no `DC/…` number repeats under one GSTIN in a financial year. A challan that was numbered on the series' counter of no registration keeps its number.
- **To another GSTIN:** two GSTINs are two persons under GST, so it is a supply at cost on a tax invoice from the sender's own series: IGST to another State, CGST and SGST (half the rate each) to another GSTIN of the same State. The sender posts Branch account Dr · Branch transfer sales Cr · Output IGST (or CGST and SGST) Cr, and the cost leaves its stock (Cost of goods sold Dr · Stock-in-hand Cr). Every line needs its HSN and rate. The HSN is the one the piece is sold under when it leaves ([HSN and GST](../admin/products.md#hsn-and-gst)), so a code put right after the request counts; the transfer keeps it from then on. The rate is the one in force on the day of dispatch (for garments, that day's price bands). The invoice keeps each line's rate and tax with its totals (`branchInvoice.lines`), as issued: a rate list corrected afterwards changes neither a reprint nor the sender's GSTR-1, and the lines always add up to the totals. An invoice from before the lines were kept has them worked out from the rate list on its own date. The branch invoice is a B2B supply in the sending GSTIN's GSTR-1 (table 4A, and the HSN summary), the receiving GSTIN as the buyer.
- **Another State needs a registration at each end.** A location in another State with no GST registration of its own can't send or receive a transfer; within one State such a location shares the challan path.
- **The e-way bill's dates.** A number typed at packing, needed or not, is kept only with the portal's two dates: **E-way bill made on** (its "Generated date") and **Valid until** (its "Valid upto"), in India time. Each is picked from the calendar with its hour and minute (`app-date-box`), never typed. Made on is no later than now and valid until lies after it: any other is refused at Save and at Dispatch alike (`date_after_today`, `date_before_start`), and the box says so, naming the time the bill was made. Dispatch stays off until both are in, and while the bill has already ended by the server's clock (`TransferView.asOf`): valid until 11:59 pm counts to the end of that minute. The check line then says to extend it on the portal and pick the new date. The server repeats the check (`transferEWayBillProblem` in core) and refuses with `transfer_cannot_dispatch:eway_bill_dates_missing` or `…ended`. The portal's PDF, picked from the file manager, becomes the record's PDF for Print e-way bill.
- **A new bill on the way.** When a transfer's e-way bill is cancelled while the goods are still travelling, its E-way bill line offers **Enter the new e-way bill** (with a warning when the value needs one; a branch invoice is judged with its tax). The pop-up takes the same fields and checks as packing: the number, the vehicle as carried now, the two dates and the portal's PDF. `POST /admin/transfers/:id/e-way-bill` (`transfer.manage` at the sending location) works only while the transfer is in transit with no bill, keeps the record as at Dispatch and writes `transfer.eway_bill_entered` to the audit log.
- **The e-way bill.** The number typed at packing becomes an e-way bill record when the goods leave, against the challan or the branch invoice, so the transfer's page offers Update vehicle, Extend and Cancel on it (see [E-invoice and e-way bill](../gst-edocs/overview.md#after-an-e-way-bill-is-made)). A new vehicle replaces the one typed at packing; a cancelled bill clears the transfer's number. Each change is in the audit log as `transfer.eway_bill_partB`, `…_extend` or `…_cancel`, and is saved in one transaction with the bill's own record.

## Receiving

- What arrived (good or damaged) enters the receiver's stock at the cost it left at: the layers are made again at the receiver with their original dates. Damaged pieces are held, not for sale.
- Short pieces are taken from the newest layers and become a **claim on the carrier** (Claims on carriers Dr) or a **transit loss** (Transit loss Dr), chosen on the checklist. The transfer reads "Received short".
- Within one GSTIN: Stock-in-hand (receiver) Dr · claim or loss Dr · Stock in transit Cr. Short pieces are goods lost (s.17(5)(h)), so the input tax claimed when they were bought is taken back at each line's rate on the day they are received: Stock loss Dr · Input CGST Cr · Input SGST Cr. The HSN read is the one the piece is sold under on that day, so a short line with no HSN or rate is refused only until the product has one; the challan keeps the code it left with.
- Across GSTINs: Stock-in-hand Dr · Input IGST (or CGST and SGST) Dr on what arrived · claim or loss Dr (cost and its tax: no input credit on lost goods) · Branch account Cr. Company reports net the branch accounts and branch transfer sales out. The receiving GSTIN's GSTR-2B looks for the branch invoice from the month the goods arrived, with the tax on what arrived, so the credit the receipt booked is claimed in its GSTR-3B 4(A)(5) once the sender's GSTR-1 shows it (see GST returns).

## The claim on the carrier

A transfer received short with a claim shows **Claim on the carrier** in its Documents box: what was claimed, each step on it with its entry, and what is still open. The list shows "Claim open ₹…" beside "Received short" while any of it is. The claim is the figure the receive entry put on Claims on carriers: the short pieces at cost, and across GSTINs the tax on them too. It is worked out from the transfer's own layers and counts each time it is read (`carrierClaimOf` in core), so no second figure is kept.

Someone who works at the receiving location and may post to the books (`accounts.post`) can:

- **Carrier paid**: part or all of what is open, on the day it came in, picked from the calendar (from the day the pieces were found missing to today; the API refuses any other: `date_before_event`, `date_after_today`), into a bank or cash ledger (no [cash box of a location the person doesn't work at](./cash.md)), with the carrier's reference. When that day's month is shut for stock, the pop-up offers the first open day for the entry (`bookOn`); the claim keeps the day the money came. It posts a receipt with its own voucher number: Bank or Cash Dr · Claims on carriers Cr. Reconcile can match that receipt with the bank's line. Cash passes the [limit on cash from one person](./cash.md), counted over all the carrier has paid in cash on this claim.
- **Write off the rest**: what is still open, today, with why: Transit loss Dr · Claims on carriers Cr. No input tax moves. Within one GSTIN it was taken back when the pieces were found missing; across GSTINs the receiver never took it, and the claim holds it already.
- **Undo** either step, with why. Its entry is turned round today and its amount is open again. Refused while a bank line is matched to the receipt, or when the cash sheet of its day is closed.

The steps never come to more than the claim (`transfer_claim_too_much`). They are kept on the transfer as `claimEntries`; an undone one stays, struck through, with the entry that turned it round. Each step reads the transfer in its own transaction, refuses a version already gone (`transfer_changed`) and names its entry by that version (`stockTransfer:<id>:claim_<version>`), so two presses make one entry.

The Transit loss and Claims on carriers ledgers come with version 4 of the shared chart; books installed from an earlier version receive them through the update on Settings › Accounts templates. Locking a month lists transfers that left in it and are still on the way.

## Turning a transfer round

A transfer that has left is turned round in one of two ways: cancelled by its sender while it is in transit, or sent back by its receiver once it has arrived.

**In transit, Cancel the transfer** (the sender, `transfer.manage`) opens a pop-up laid out as the credit note's Cancel pop-up. Its checks come from `GET /admin/transfers/:id/undo?on=<day>` for the day the books would date the undo:

- **Received at the receiver?** Anything counted there refuses it (`transfer_undo_received`).
- **Within one GSTIN?** Shown only for a branch invoice, which refuses it (`transfer_undo_branch_invoice`). Undoing a supply to another GSTIN needs a credit note against the branch invoice, and no document makes one.
- **E-way bill.** With none live it reads "None" ("not needed up to ₹50,000" when the consignment is not above Rule 138's limit, a branch invoice judged with its tax). A live bill must be cancelled first with Cancel under E-way bill (`transfer_undo_eway_live`, with the time it can be cancelled until). A bill past its cancel window (`eWayBillCancelOpenUntil` in core) refuses it for good (`transfer_undo_eway_too_old`). The undo never cancels a bill itself, because the portal's cancel needs its own reason.
- **Books for the day.** `LedgerService.dayOpenFor(day, 'stockTransfer')` must say the stock part of that month is open (`transfer_undo_books_locked`).

The confirm stays off while any check fails, and `POST /admin/transfers/:id/undo` makes the same refusals.

- **The goods never left** is dated today.
- **Return to sender** takes the day they came back (the admin's date picker in one-day mode, from the day they left to today, `transfer_undo_date_range`), "Came back to" (always the sender) and the vehicle or courier.

Either way, in one transaction:

1. Each line's dispatched layers go back onto the layers they left from (`releaseFifo` with the line's `drawn` parts), and the pieces are back at the sender, free to sell (reasons `transfer_undone` or `transfer_returned`).
2. The dispatch entry is reversed by `LedgerService.reverseForDocument` under the key `stockTransfer:<id>:undo`, dated the undo's day. It keeps the transfer as its source, so the reversal too is changed only through the transfer.
3. The transfer becomes `cancelled`, with `undo` (`how`, `on`, `vehicle`, `reason`, `at`, `by`, `voucherId`) and the reason on its timeline.
4. The challan keeps its number. The page shows it "· cancelled" after "The goods never left".

The page then reads as a cancelled transfer: Pieces shows Needed, Sent and Back at the sender, and What moved names both entries.

**Once received, Transfer back** (the receiver, `transfer.manage`) opens a new transfer the other way through Send stock (`POST /admin/transfers/:id/back`):

- The pop-up names the route as Send stock does and offers each piece capped at "Free there now". On a phone and a tablet each piece is its own card. The offer comes from the view's `back` block: what came there, what is free there now, the most that can go back, the receiver's cost layers to price it, and the number it would take (`DocumentNumbersService.preview`). To another GSTIN it also brings each piece's HSN and the GST rates in force for it, so the pop-up says whether the pieces typed need an e-way bill with their tax, as Dispatch will judge them.
- The server caps each line at what arrived less what earlier transfers back (not cancelled or rejected) already send (`transfer_back_too_many:<sku>`). Send stock's own check refuses more than is free (`transfer_not_enough_stock:<sku>`, with the place and its on hand, held and kept figures). The check reads the sender's stock in the transaction that keeps the pieces, and the sender's own row covers each line, so two transfers approved at one moment never both keep the last piece. What arrived, what went back already and the cost layers are read in that transaction too, and it writes the original: of two transfers back sent at one moment, the second counts the first.
- The new transfer is kept at once and goes to packing; the page opens it. The two are linked both ways in the same transaction: the new one's `backOf` and the original's `sentBackBy`. The numbers are copies kept as issued on purpose, because a transfer number never changes. The Documents box shows "Back from" and "Sent back by" with links.

**The entry's lock.** `stockTransfer` is in `DOCUMENT_SOURCES`, so a transfer's entries show "Change this through its document." on their voucher page, link to the transfer, hide Edit and Reverse. The dispatch entry's History says "Stock transfer TR/… was dispatched and posted this entry."; the others say the transfer was saved and posted them.

## On the transfer's page

The Documents box names the challan or the branch invoice. A branch invoice also shows its two GSTINs and its tax rows: Taxable (at cost), IGST at its rate (another State) or CGST and SGST at half the rate each (one State), and the invoice value. The rate shows when every line shares one. When pieces were lost within one GSTIN, two more rows give what was lost at cost (as a carrier claim or a transit loss) and the input tax taken back, as CGST and SGST.

## Prints

Print delivery challan (same GSTIN) or Print branch invoice (another GSTIN) on the transfer's page once it has left, from the document formats.

Both papers carry the day the goods left, in India, and every reprint keeps it: after the goods are received, and after a claim on the carrier is paid or written off. The challan reads it from the transfer's In transit step (`transferLeftOn`), which is also the earliest day an undo can be dated; the branch invoice keeps the date it was issued on. Both also name the two locations, with their addresses and GSTINs, as they were when the goods left.

## API

| Method | Path                                                                        | Permission        |
| ------ | --------------------------------------------------------------------------- | ----------------- |
| GET    | `/admin/transfers/stock`                                                    | `transfer.index`  |
| GET    | `/admin/transfers`, `/:id`, `/:id/print`                                    | `transfer.index`  |
| POST   | `/admin/transfers`                                                          | `transfer.create` |
| POST   | `/admin/transfers/send`                                                     | `transfer.manage` |
| POST   | `/:id/decide`, `/:id/pack` (with `dispatch`), `/:id/receive`, `/:id/cancel` | `transfer.manage` |
| GET    | `/:id/undo` (checks for a day)                                              | `transfer.manage` |
| POST   | `/:id/undo`, `/:id/back`                                                    | `transfer.manage` |
| POST   | `/:id/claim/paid`, `/:id/claim/write-off`, `/:id/claim/:entryId/undo`       | `accounts.post`   |
| GET    | `/admin/locations/:id/page`, `/admin/locations/:id/stock`                   | `setting.index`   |

Each action also needs the person to work at the end it acts at: the receiver to ask; the sender to send, approve, pack and dispatch; the receiver to receive and to act on the claim; either to cancel. A transfer records `startedBy` (`receiver` or `sender`), and after receiving `shortValueINR` and `lostInputTax`; a branch invoice records `ratePercent` when every line shares one.

## Collections

`stockTransfers` (numbers unique), with the stock moves in `inventoryLedger` and `locationStock` (reasons `transfer_kept`, `transfer_released`, `transfer_out`, `transfer_in`, `transfer_undone`, `transfer_returned`), cost layers with source `transfer`, and holds for damaged pieces.
