---
title: Count and move stock
description: Count what is on the shelves and post the differences, write off or add pieces with a reason, hold and release pieces, and move stock between locations with a request, a dispatch and a receipt.
status: implemented
audience: [beginner, operator]
last_verified: '2027-01-02'
search_keywords: stock count blind count count sheet differences recount post count correction adjust stock write off add to stock held stock release approve write-offs approvals transfer request stock send stock dispatch seal number receive what arrived short damaged transfer back stock by location
source_of_truth:
    - apps/admin/src/app/features/stock
    - apps/admin/src/app/features/transfers
    - apps/admin/src/app/shared/data/menu.ts
    - apps/api/src/purchasing/stock.controller.ts
    - apps/api/src/transfers/transfers.controller.ts
    - packages/adapters-db-mongo/src/seed/starting-roles.ts
---

# Count and move stock

The software keeps three figures for every item at every location: **On hand** (what is ours there), **Held** (there, and not for sale) and **Free to sell** (on hand less held pieces and pieces kept for orders). Stock › All stock also shows **Sold, to ship**: pieces already sold on a tax invoice that wait for their parcel. On hand does not include them. This guide covers the three ways staff change those figures outside buying and selling: a stock count, an adjustment, and a transfer between locations.

Nothing here is ever edited or deleted afterwards. A mistake is put right by a new movement that says why.

## Who does this and what they need

The **Godown and packing** role holds everything below except approving write-offs and seeing cost. The **Store manager** role holds everything except seeing cost. Permissions are shown as the Roles screen names them, all under **Stock**.

| To do this                                                | Permission                          | Code                 |
| --------------------------------------------------------- | ----------------------------------- | -------------------- |
| Open **Stock › All stock** and an item's page             | See stock                           | `stock.index`        |
| Start a stock count                                       | Start a count                       | `stock_count.create` |
| Open **Stock › Stock counts** and type counts             | Count                               | `stock_count.count`  |
| Finish a count, send lines back for a recount, post it    | Review and post a count             | `stock_count.post`   |
| Take pieces out of stock or add pieces                    | Ask for write-offs and adjustments  | `stock.adjust`       |
| Approve a write-off, an addition or a count's differences | Approve write-offs                  | `stock.approve`      |
| Move pieces to held, and release them                     | Hold and release                    | `stock.hold`         |
| Open **Stock › Transfers** and **Stock by location**      | See transfers                       | `transfer.index`     |
| Ask another location for stock                            | Ask for stock from another location | `transfer.create`    |
| Send stock, approve a request, pack, dispatch and receive | Approve, send and receive transfers | `transfer.manage`    |
| See cost and value columns                                | See cost and stock value            | `stock.cost`         |

You change stock only at a location you work at. At a location you can only look at, the figures are shown and the buttons are off.

A person who holds **Approve write-offs** writes off, adds and posts counts directly; the change is recorded as approved by them. Everyone else sends a request, and the stock stays as it is until someone with the permission agrees. Nobody approves their own request.

## Count the stock

A count compares what is on the shelf with what the software expects, and corrects the software.

### Start the count

1. Open **Stock › Stock counts** and press **Start a stock count**.
2. Under **What to count**, choose **Whole shop**, **Some categories**, **A list of SKUs** or **Items with differences last time**, and pick the categories or items when asked.
3. Type a **Name** for the count.
4. Under **Where**, choose the location. The expected figures are that location's stock, and the differences correct that location. **Every location** counts the whole stock as one, and only a person who works at every open location can act on it.
5. Leave **Blind count** on. Counters then do not see what the software expects, so they count what is really there.
6. Choose the **Counters**.
7. Press **Start count**.

The shop keeps selling during a count. The count remembers the stock at its start and adds back what sold while counting.

### Count

1. Open the count from **Stock › Stock counts**. The line on top shows progress, "34 of 120 counted".
2. Print the count sheet with the printer icon if you count on paper first.
3. For each item, press **Scan a label**, or find it by SKU or name, and type **How many on the shelf?** Fabric is typed in metres. Add a note where something needs explaining. An item may carry two lines under its SKU: "1 being checked for an order: count them too" (the piece is off its shelf at the checking table, and still ours) and "2 sold and waiting to ship: leave them out" (the pieces are packed for a buyer and belong to the buyer).
4. Press **Save … counts** as you go. Items you have not reached are listed under **Not counted yet**.
5. When the rest of the shelves are empty, press **None found for the rest**. Every item not counted yet that the books hold nothing of is counted as nought in your name; an item with stock in the books still has to be counted. The button shows while there is such an item.
6. When every item is counted, press **Done counting**. The count moves to **To review**. Figures you have typed but not saved are saved first. If they can't be saved, the page says why, and the count stays open with your figures. With items not counted it says how many, and asks why: their stock stays as the books have it. A year-end count needs the reason; on any other count you may leave it empty.

### Review and post

1. Open the count. It says how many SKUs match and how many differ, and, when some were not counted, how many were and were not, with the reason given, and lists each item with **At start**, **Sold during**, **Expected**, **Counted**, **Difference** and the counter's note. A shortage is shown in red and a surplus in green; the totals show **Missing**, **Found** and **Net**.
2. For a difference that looks wrong, tick the **Count again** box on the line and press **Send back to recount …**. Those lines return to the counters, marked "Count again".
3. When the differences are right, post the count:
    - with Approve write-offs, the button reads **Approve and post** and the differences apply at once;
    - without it, the button reads **Post for approval**. The count shows **Waiting for approval** until someone with the permission opens it, or its row in **Stock › Approvals**, and approves.

A count taken in the first days after the financial year ended asks, before it posts, which year its differences belong to: the closing year, dated its last day as a year-end adjustment, or the new year, dated the day they are posted. The usual choice is picked; the other one needs a reason.

Each difference posts as a count correction with the counter's note, and the count's status becomes **Posted**.

A line may say that pieces left or came into stock after it was counted. They are not part of the difference: they tell you why the shelf holds another figure at that moment.

### Count items again

**Stock › Stock counts** shows **Items to count again** on top when goods came before a count that didn't see them and their bill was entered after it. Each item names the bill and the count. Press **Count them**: a new count opens with those items and their location filled in. Post it as any other count; the items it counted leave the list.

A count's own page says, under an item it had found over, when those pieces came with a bill entered later. They are counted once, and the count's gain on them is turned back.

### Reverse a posted count

A count posted by mistake can be reversed by a super admin (the Administrator role). Open the count, press **Reverse** and give the reason. Every piece the count took out goes back at its own cost, every piece it added comes out, and its entries in the books are reversed. The count stays in the list, marked **Reversed**, and the reversal has a row of its own in **Stock › Approvals**. If pieces the count added have been sold or kept for orders since, it cannot be reversed: take a new count. Pieces whose bill was entered after the count belong to that bill, and stay in stock.

## Write off, add or hold pieces

Use an adjustment for a single item: a saree found torn, a piece used as a sample, a piece that turned up after being written off.

1. Open **Stock › All stock**, open the item, and press **Adjust stock**. The pop-up shows its on hand, held and free-to-sell figures.
2. Choose the **Location**.
3. Choose what to do:

    | Choice                | Use it for                                   | What you fill in                                                                                                                                                                                           |
    | --------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
    | **Take out of stock** | A piece that is gone or cannot be sold       | **How many**, the **Reason** (**Damaged**, **Lost or missing**, **Count correction**, **Short supplied**, **Used as a sample** or **Other (note needed)**), **What happens to it**, a **Note** and photos. |
    | **Add to stock**      | A piece that is there and not in the figures | **How many**, the **Reason** (**Count correction**, **Moving-over correction** or **Other (note needed)**) and a note.                                                                                     |
    | **Move to held**      | A piece that stays, and must not be sold     | **How many** and **Why held**: **Waiting for supplier**, **Photoshoot**, **Store display**, **Quality check**, **At an exhibition** or **With a tailor**.                                                  |
    | **Release from held** | A held piece that can be sold again          | Which held pieces.                                                                                                                                                                                         |

4. For a piece taken out, **What happens to it** is **Written off: input tax credit reversed** or **Kept, held as damaged**. A written-off piece leaves the stock value, and the input tax credit claimed on it is reversed by a journal voucher. A piece kept as damaged stays on hand and moves to held.
5. Every write-off needs a note saying what happened. It goes into the audit trail word for word. Photos are the proof kept for the accountant.
6. Check **On hand after** and **Free to sell after**.
7. Press the button. It reads **Write off … now**, **Add … now**, **Move … to held** or **Release …**; without Approve write-offs, a write-off or an addition reads **Ask for approval**.

Holding and releasing need no approval.

### Approve requests

Open **Stock › Approvals**. Each request shows when it was asked and by whom, the item, the change, the reason, the value at cost, and the note and photos. Press **Approve**, or **Reject** with a reason. A count waiting for approval shows **Review**, which opens the count. Your own request says "Your own request: someone else approves it." If the pieces have left the place since the request was made, Approve is refused and says how many are there now; reject the request, or approve it once the pieces are back.

### Work through held stock

**Stock › Held stock** lists every held piece with why and since when, and marks those held longer than the reminder set in Settings. On each row:

- **Release** puts the piece back on sale;
- **Return to supplier** starts a purchase return for it, sent from the location where it is held;
- **Write off** opens the adjustment pop-up for it.

Held pieces stay in on-hand stock and in the stock value, but the shop cannot sell them.

## Move stock between locations

A transfer moves pieces from one location to another at their cost. It runs through four statuses: **Requested**, **Packing**, **In transit** and **Received**.

### Ask for stock

1. Open **Stock › Stock by location**. The table shows each item's stock at every location, with your location first and marked "(you)", what is in transit, and the total.
2. Press **Request stock** on the item's row, or in the header.
3. Check **For** (your location), choose the location it comes **From** (each shows what it has free to sell), the **Item**, **How many**, and **Needed by**, which you pick from the calendar: from today to your planning horizon, or leave it empty. Add a **Note to the sender**.
4. Press **Send request**.

Nothing moves at this point. The sending location gets the request to approve.

To ask several locations at once, press **Request from several stores**, type how many you need under each other location, and press **Review**, then **Send**. One request goes to each location, with all its items in it.

The same request can be made from a product card in Create order or at the counter.

### Send stock without being asked

A person who may send and receive transfers presses **Send stock** on **Stock › Stock by location**, chooses **To**, the item and how many, and presses **Keep the pieces and start packing**. The pop-up says which document the move will go on before anything is sent. Sending is the approval: the pieces are kept for the transfer at once and its packing checklist opens.

### Approve, pack and dispatch (the sending location)

1. Open the request from **Stock › Transfers**.
2. Press **Approve**. The pieces are kept for the transfer, so nobody else can sell them. Or press **Reject** and give a reason.
3. Under **Before it leaves**, tick or scan every piece as it is packed, and fill in the **Seal number**, the number of **Boxes**, a **Photo of the sealed boxes** and the **Vehicle or courier**. Press **Save** as you go.
4. When the consignment's value needs an e-way bill, make it on the government's e-way bill portal and type the **E-way bill** number. Pick **E-way bill made on** and **Valid until** as the portal prints them. Add the portal's PDF for the driver if you have it.
5. Press **Dispatch**. While it is off, **Why Dispatch is off** lists what is missing.

On dispatch the pieces leave the sender's stock and the transfer is **In transit**. Between two locations under one GSTIN the move goes on a delivery challan, at cost and with no tax. Between two GSTINs it goes on a branch invoice with its GST. The papers print from the transfer's **Documents** card.

### Receive (the receiving location)

1. Open the transfer from **Stock › Transfers**. Its checklist reads **Count what arrived**.
2. For each line, type how many **Arrived** and how many of those are **Damaged**, with a note.
3. For pieces that did not arrive, choose what happened to **The short pieces**: **Lost in transit: claim from the carrier** or **Lost in transit: the business bears the loss**. Each shortage and each damaged piece needs its reason before you can receive.
4. Press **Receive what arrived**.

The good pieces join the receiving location's stock at the cost they left with. Damaged pieces are received and held, not for sale. The transfer becomes **Received**, or **Received short** when pieces were lost.

When you chose to claim from the carrier, the transfer's page shows **Claim on the carrier** with what is still open, and the list of transfers shows **Claim open**. Someone who keeps the books records what the carrier pays with **Carrier paid**, in one go or in parts, picking the day the money came, and uses **Write off the rest** when the carrier will not pay more. Each can be undone with **Undo** beside it.

### Cancel a transfer or send it back

| When                         | What to do                                                                                                                                                                                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Before it is dispatched      | Either location presses **Cancel the transfer** and gives the reason. Pieces kept for it are freed.                                                                                                                                                                |
| On the way, nothing received | The sender presses **Cancel the transfer**. The pop-up checks that nothing was received, that the move is within one GSTIN, the state of its e-way bill and that the books for the day are open, and asks whether the goods never left or came back to the sender. |
| After it is received         | The receiving location presses **Transfer back**, chooses how many of each piece to **Send back**, and presses **Keep the pieces and start packing**. A new transfer in the other direction is packed, dispatched and received like any other.                     |

## When something is refused

| The screen says                                                                                      | What it means                                                                        | What to do                                                                    |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| "You don't work at a location that holds stock, so you can't change stock here."                     | Your account works at no warehouse or store.                                         | Ask the Administrator to set where you work.                                  |
| "Pick the location first." / "Pick a reason." / "Say why they are held." / "Pick which held pieces." | The adjustment is missing a field.                                                   | Fill it in.                                                                   |
| "Write what happened (every write-off needs a note)."                                                | A write-off has no note.                                                             | Type what happened.                                                           |
| "… is not in this count."                                                                            | The label scanned belongs to an item outside this count.                             | Put it aside, or count it in a count that covers it.                          |
| "Needed by … is further ahead than your planning horizon (…)."                                       | The date is outside the range.                                                       | Choose a nearer date.                                                         |
| "A transfer goes between two different locations."                                                   | From and to are the same.                                                            | Choose another location.                                                      |
| "That item can't be transferred (a set moves as its pieces)."                                        | A set holds no stock of its own.                                                     | Transfer the pieces inside it.                                                |
| "… has … of … free now: … on hand, … held and … kept for orders and transfers. Nothing was changed." | The sender's free stock fell below the quantity asked.                               | Lower the quantity, or reject the request.                                    |
| "This request has already been answered."                                                            | Someone else approved or rejected it.                                                | Open the transfer again.                                                      |
| "Dispatch is still off: see the checks beside the checklist."                                        | A piece is unpacked, the seal number is missing, or a needed e-way bill is missing.  | Complete what **Why Dispatch is off** lists.                                  |
| "… has pieces with no recorded cost, so it can't leave."                                             | The pieces were never given a cost.                                                  | Ask the accountant: the pieces need a recorded cost before they can move.     |
| "… has no HSN code, so its GST can't be worked out…"                                                 | A move between two GSTINs, or a loss on the way, needs the item's HSN code and rate. | Add the HSN code on the product.                                              |
| "The sending location is in another State and has no GST registration there…"                        | A location in another State needs its own GST registration before stock can move.    | Ask the Administrator to add it in **Settings › Locations**.                  |
| "Count … before receiving." / "…: more arrived or damaged than was sent."                            | A line has no count, or its count is above what was sent.                            | Correct the line.                                                             |
| "It has already left; it can't be cancelled now."                                                    | The transfer is in transit.                                                          | Use the sender's **Cancel the transfer**, or receive it and transfer it back. |
| "Something was received there already: it can't be cancelled now."                                   | The receiving location has received it.                                              | Use **Transfer back**.                                                        |
| "It went on a branch invoice to another GSTIN: undoing it needs a credit note against that invoice…" | A move between two GSTINs cannot be cancelled in transit.                            | Receive it, then transfer it back.                                            |
| "Its e-way bill is still live: cancel it first under E-way bill, then cancel the transfer."          | The e-way bill must be cancelled before the transfer.                                | Cancel the e-way bill, then the transfer.                                     |
| "The books for that day are locked."                                                                 | The month is closed.                                                                 | Ask the accountant.                                                           |
| "Someone changed this transfer meanwhile. Reload it and try again."                                  | Two people worked on it at once.                                                     | Reload and repeat your step.                                                  |

## Behind this guide

- [Purchases and stock](../admin/purchases-and-stock.md): stock by location, adjustments, stock counts, opening stock and the settings behind them.
- [Stock transfers](../accounts/transfers.md): the steps, the documents and the postings of a transfer.
- [E-invoice and e-way bill](../gst-edocs/overview.md): when a moving consignment needs an e-way bill.
- [General ledger](../accounts/general-ledger.md): the entries a write-off and a transfer make.
- [Locations](../admin/locations.md): warehouses and stores, and working at a location or only looking at it.
- [Users, roles and audit](../admin/users-roles-and-audit.md): where a person works, and the audit trail.
- [Receive a purchase and pay the supplier](./receive-a-purchase-and-pay-the-supplier.md): how stock comes in.
