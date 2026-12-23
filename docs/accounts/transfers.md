---
title: Stock transfers
description: Stock by location and requests from several stores at once, requests between locations, stock sent without being asked, approval that keeps the pieces, the stock-out checklist and dispatch with a delivery challan or a branch invoice, the stock-in checklist, transit losses and carrier claims, and the books at each step.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2026-12-23'
search_keywords: cancel in transit return to sender transfer back undo stock transfer branch transfer location warehouse store request send stock approve pack dispatch receive delivery challan rule 55 branch invoice IGST CGST SGST another State GSTR-1 B2B e-way bill stock in transit transit loss carrier claim input tax reversal seal checklist cost layer FIFO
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

Stock › Stock by location lists each item's stock on hand at every active location, the location the header chip is on first and marked "(you)", what is on the way in transfers, and the total. Low and Out are the stock list's own filters across the business. Request stock opens on a row, or from the header for any item on the page; its "for" offers only the reader's own locations, the header's first when it is one of them.

**Request from several stores** (header, for people with `transfer.create` who work at a location) switches the screen into request mode; Request stock and Send stock stay as they are. The stock goes to the header's location when the reader works there, else their first. Every other location that has an item free gets a quantity box under its number, capped at its free stock; that location has none. Boxes stay filled across pages and searches. A bar under the table keeps the running total ("8 pieces of 3 items from 3 stores", each store's share) and its button names how many requests will go out. **Review** groups the items by the store they come from, one request per store with all its items, and takes **Needed by** (today up to 30 days ahead) and a note for the stores. **Send** makes every request at once; a refused one stays in the review with its reason while the others go, and **Back** returns to the grid with the boxes as they were. After sending, the toast says how many went and their boxes clear; each request then goes on exactly as one made from Request stock. Leaving the page, switching the mode off or reloading with boxes filled asks first.

**Needed by** on any request is today up to 30 days ahead: the date pickers offer only those days and the API refuses any other (`transfer_needed_by_range`). Order cards on Create order and at a counter ask for stock the same way (see [Counter sales](./counter.md#stock-at-the-counter)).

**Send stock** (header, for people who work at a location and hold `transfer.manage`) is the same pop-up the other way: from their own location (a chooser when they work at several) to any other, with what is free there. It says which document the move goes on before anything is sent: a delivery challan within one GSTIN, a branch invoice with CGST and SGST to another GSTIN of the same State, or with IGST to another State, and the e-way bill limit. A move to or from another State with no GST registration at that end is refused in the pop-up as on the server. Sending is the approval, so the pieces are kept at once and the transfer opens at its stock-out checklist.

## The locations list

Settings › Locations has chips for All, Warehouses, Stores and Inactive with their counts, a search by name, code or city, and each location with its kinds in words ("Warehouse · Courier pickup · Ships online", "Store (and warehouse)", "Office (no stock)"), its city, State and PIN, GSTIN, the stock held there at cost (an active warehouse only; the default location for online orders also counts stock placed at no location), its users and its status. The eye opens the location's page; the printer, shown for an active warehouse, prints its stock at cost as a PDF from the export writer.

## A location's own page

Settings › Locations › a location's name opens its page. Across the top: what its stock cost, how many pieces it holds, its open orders, and today's cash sheet (open since when, closed, or not opened). Edit opens the location's form; Deactivate is the form's own action, refused while anything is still open or held there. The People here card lists the admin users who work there with their roles.

Its tabs:

- **Stock**: each item held there, with what is held or kept for orders, what is free to sell, and what its cost layers there are worth; a search narrows it, 25 to a page.
- **Orders**: the open orders shipping from it, newest first.
- **Transfers**: transfers to or from it, the open ones first.
- **Cash**: this month's cash sheets at its boxes.
- **Users**: the people who work there, with their email and roles.
- **P&L**: its own column of Reports › P&L by location for the financial year so far; the head office's costs stay in their own column there.

Cost layers that carry no location count as the default stock location's (the first active warehouse that ships online, as transfers draw them), so its stock at cost includes them and no other location's does. Staff see only the locations they work at, as in the list.

A stock move whose document names no location goes to the default stock location (`LocationStockMovement`, `apps/api/src/infra/location-stock-movement.ts`). Each API copy keeps the default in memory. Saving a location (add, edit, switch on or off, the first place seeded from Shop details) raises the change record `default-stock-location`, and every copy works the default out again at once. A copy that missed every signal works it out again after 5 minutes (`DEFAULT_STOCK_LOCATION_MAX_AGE_MS`). Stock that has no location yet is placed at the default the first time a copy uses it; placing writes a row only where none exists, so copies placing at once leave the same rows.

## Steps

| Step       | Who                                | What happens                                                                                                                                                                                                                                                                                                           |
| ---------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Requested  | A person at the receiving location | `TR/26-27/000019`: which item, from which location (with what it has free), how many, needed by, a note. Nothing moves. Refused to or from another State when that end has no GST registration there.                                                                                                                  |
| Sent       | A person at the sending location   | Send stock: the same fields without "needed by". Reads "Sent" on the transfer's page. Kept and approved in the same step, so it goes straight to Packing.                                                                                                                                                              |
| Approved   | The sender (`transfer.manage`)     | The pieces are kept for the transfer at the sender (reserved: nobody else can sell them). Refused when the sender hasn't that many free. Or rejected with a reason.                                                                                                                                                    |
| Packing    | The sender                         | The stock-out checklist: tick or scan every piece, seal number, boxes, photos of the sealed boxes, vehicle or courier, the e-way bill with its two dates and, optionally, the portal's PDF. Saved as it goes.                                                                                                          |
| In transit | The sender: Dispatch               | Off until every piece is packed, the seal number is in, and the e-way bill number when the consignment's value reaches Rule 138's limit (RS-GST on the day, a State's own limit for a move within it; see [E-documents](../gst-edocs/overview.md)): at cost on a challan, with its tax on a branch invoice. See below. |
| Received   | The receiving location             | The stock-in checklist: what arrived and how much of it is damaged, per line.                                                                                                                                                                                                                                          |
| Cancelled  | Either end, before dispatch        | With a reason; anything kept is let go.                                                                                                                                                                                                                                                                                |
| Cancelled  | The sender, in transit             | Cancel the transfer opens a pop-up: "The goods never left" or "Return to sender". See [Turning a transfer round](#turning-a-transfer-round). A transfer returned to its sender reads "Returned to sender".                                                                                                             |

## Dispatch

- The pieces leave the sender oldest first: its own cost layers, and layers that carry no location when it is the default stock location. A piece with no recorded cost is refused.
- **Within one GSTIN:** a delivery challan is numbered (`DC/…`, Rule 55: not a sale), and the books move Stock in transit Dr · Stock-in-hand Cr at cost. No tax. The number comes from Settings › Document numbering's Delivery challan series of the registration the sending location falls under (its own, else the home registration whose GSTIN is on Shop details; counter `DC@<gstRegistrationId>`, `GstLocations.registrationIdAt`). Order parcels and purchase returns under that GSTIN take the same counter, so no `DC/…` number repeats under one GSTIN in a financial year. A challan that was numbered on the series' counter of no registration keeps its number.
- **To another GSTIN:** two GSTINs are two persons under GST, so it is a supply at cost on a tax invoice from the sender's own series: IGST to another State, CGST and SGST (half the rate each) to another GSTIN of the same State. The sender posts Branch account Dr · Branch transfer sales Cr · Output IGST (or CGST and SGST) Cr, and the cost leaves its stock (Cost of goods sold Dr · Stock-in-hand Cr). Every line needs its HSN and rate; the rate is the one in force on the day of dispatch (for garments, that day's price bands). The branch invoice is a B2B supply in the sending GSTIN's GSTR-1 (table 4A, and the HSN summary), the receiving GSTIN as the buyer.
- **Another State needs a registration at each end.** A location in another State with no GST registration of its own can't send or receive a transfer; within one State such a location shares the challan path.
- **The e-way bill's dates.** A number typed at packing, needed or not, is kept only with the portal's two dates: **E-way bill made on** (its "Generated date") and **Valid until** (its "Valid upto"), in India time. Dispatch stays off until both are in, while made on is later than now or valid until isn't after it, and while the bill has already ended; the check line then says to extend it on the portal and type the new date. The server repeats the check (`transferEWayBillProblem` in core) and refuses with `transfer_cannot_dispatch:eway_bill_dates_missing`, `…dates_wrong` or `…ended`. The portal's PDF, picked from the file manager, becomes the record's PDF for Print e-way bill.
- **A new bill on the way.** When a transfer's e-way bill is cancelled while the goods are still travelling, its E-way bill line offers **Enter the new e-way bill** (with a warning when the value needs one; a branch invoice is judged with its tax). The pop-up takes the same fields and checks as packing: the number, the vehicle as carried now, the two dates and the portal's PDF. `POST /admin/transfers/:id/e-way-bill` (`transfer.manage` at the sending location) works only while the transfer is in transit with no bill, keeps the record as at Dispatch and writes `transfer.eway_bill_entered` to the audit log.
- **The e-way bill.** The number typed at packing becomes an e-way bill record when the goods leave, against the challan or the branch invoice, so the transfer's page offers Update vehicle, Extend and Cancel on it (see [E-invoice and e-way bill](../gst-edocs/overview.md#after-an-e-way-bill-is-made)). A new vehicle replaces the one typed at packing; a cancelled bill clears the transfer's number. Each change is in the audit log as `transfer.eway_bill_partB`, `…_extend` or `…_cancel`.

## Receiving

- What arrived (good or damaged) enters the receiver's stock at the cost it left at: the layers are made again at the receiver with their original dates. Damaged pieces are held, not for sale.
- Short pieces are taken from the newest layers and become a **claim on the carrier** (Claims on carriers Dr) or a **transit loss** (Transit loss Dr), chosen on the checklist. The transfer reads "Received short".
- Within one GSTIN: Stock-in-hand (receiver) Dr · claim or loss Dr · Stock in transit Cr. Short pieces are goods lost (s.17(5)(h)), so the input tax claimed when they were bought is taken back at each line's rate on the day they are received: Stock loss Dr · Input CGST Cr · Input SGST Cr. A short line with no HSN or rate is refused until the product has one.
- Across GSTINs: Stock-in-hand Dr · Input IGST (or CGST and SGST) Dr on what arrived · claim or loss Dr (cost and its tax: no input credit on lost goods) · Branch account Cr. Company reports net the branch accounts and branch transfer sales out. The receiving GSTIN's GSTR-2B looks for the branch invoice from the month the goods arrived, with the tax on what arrived, so the credit the receipt booked is claimed in its GSTR-3B 4(A)(5) once the sender's GSTR-1 shows it (see GST returns).

The Transit loss and Claims on carriers ledgers come with version 4 of the shared chart; books installed from an earlier version receive them through the update on Settings › Accounts templates. Locking a month lists transfers that left in it and are still on the way.

## Turning a transfer round

A transfer that has left is turned round in one of two ways: cancelled by its sender while it is in transit, or sent back by its receiver once it has arrived.

**In transit, Cancel the transfer** (the sender, `transfer.manage`) opens a pop-up laid out as the credit note's Cancel pop-up. Its checks come from `GET /admin/transfers/:id/undo?on=<day>` for the day the books would date the undo:

- **Received at the receiver?** Anything counted there refuses it (`transfer_undo_received`).
- **Within one GSTIN?** Shown only for a branch invoice, which refuses it (`transfer_undo_branch_invoice`). Undoing a supply to another GSTIN needs a credit note against the branch invoice, and no document makes one.
- **E-way bill.** With none live it reads "None" ("not needed under ₹50,000" below Rule 138's limit). A live bill must be cancelled first with Cancel under E-way bill (`transfer_undo_eway_live`, with the time it can be cancelled until). A bill past its cancel window (`eWayBillCancelOpenUntil` in core) refuses it for good (`transfer_undo_eway_too_old`). The undo never cancels a bill itself, because the portal's cancel needs its own reason.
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

- The pop-up names the route as Send stock does and offers each piece capped at "Free there now". On a phone and a tablet each piece is its own card. The offer comes from the view's `back` block: what came there, what is free there now, the most that can go back, the receiver's cost layers to price it, and the number it would take (`DocumentNumbersService.preview`).
- The server caps each line at what arrived less what earlier transfers back (not cancelled or rejected) already send (`transfer_back_too_many:<sku>`). Send stock's own check refuses more than is free (`transfer_not_enough_stock:<sku>`).
- The new transfer is kept at once and goes to packing; the page opens it. The two are linked both ways in the same transaction: the new one's `backOf` and the original's `sentBackBy`. The numbers are copies kept as issued on purpose, because a transfer number never changes. The Documents box shows "Back from" and "Sent back by" with links.

**The entry's lock.** `stockTransfer` is in `DOCUMENT_SOURCES`, so a transfer's entries show "Change this through its document." on their voucher page, link to the transfer, hide Edit and Reverse, and their History says "Stock transfer TR/… was dispatched and posted this entry."

## On the transfer's page

The Documents box names the challan or the branch invoice. A branch invoice also shows its two GSTINs and its tax rows: Taxable (at cost), IGST at its rate (another State) or CGST and SGST at half the rate each (one State), and the invoice value. The rate shows when every line shares one. When pieces were lost within one GSTIN, two more rows give what was lost at cost (as a carrier claim or a transit loss) and the input tax taken back, as CGST and SGST.

## Prints

Print delivery challan (same GSTIN) or Print branch invoice (another GSTIN) on the transfer's page once it has left, from the document formats.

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
| GET    | `/admin/locations/:id/page`, `/admin/locations/:id/stock`                   | `setting.index`   |

Each action also needs the person to work at the end it acts at: the receiver to ask; the sender to send, approve, pack and dispatch; the receiver to receive; either to cancel. A transfer records `startedBy` (`receiver` or `sender`), and after receiving `shortValueINR` and `lostInputTax`; a branch invoice records `ratePercent` when every line shares one.

## Collections

`stockTransfers` (numbers unique), with the stock moves in `inventoryLedger` and `locationStock` (reasons `transfer_kept`, `transfer_released`, `transfer_out`, `transfer_in`, `transfer_undone`, `transfer_returned`), cost layers with source `transfer`, and holds for damaged pieces.
