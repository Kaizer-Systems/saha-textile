---
title: Delivery partners' bills and month-end shipping
description: A delivery partner's posted bill linked to our parcels (by its list, by hand, or kept as one sum), and the month's shipping charged on our invoices against what partners billed.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: delivery partner courier bill parcels tracking number match one sum month-end shipping charged paid input GST output GST delivers our parcels RTO weight difference
source_of_truth:
    - packages/contracts/src/delivery-bills.ts
    - packages/core-domain/src/invoicing/delivery-bill-rules.ts
    - packages/core-domain/src/invoicing/parcel-list-import.ts
    - packages/adapters-db-mongo/src/repositories/bill-parcels.repository.ts
    - apps/api/src/delivery-bills/delivery-bills.service.ts
    - apps/api/src/delivery-bills/parcel-lists.service.ts
    - apps/api/src/delivery-bills/courier-bills.ts
    - apps/api/src/delivery-bills/delivery-bills.controller.ts
    - apps/admin/src/app/features/accounts/delivery-bills/shipping-month-page.ts
    - apps/admin/src/app/features/accounts/delivery-bills/bill-parcels.ts
    - apps/admin/src/app/features/accounts/delivery-bills/bill-parcels-upload.ts
---

# Delivery partners' bills and month-end shipping

A delivery partner (Shiprocket, an offline courier, or any other) bills us as an ordinary expense bill to Courier charges. Linking that bill to our parcels is a step after posting, and it posts nothing. The month-end page only reads the books.

## A delivery partner

A supplier is marked once on its record with **Delivers our parcels** (`Supplier.deliversParcels`). Only such a supplier's posted bills can be linked to parcels, and only they count on the month-end page.

## Parcels on a bill

One link per expense bill (`billParcels`), itemised or kept as one sum:

- **The partner's list.** A CSV file with any number of rows, brought in as [a file of any size](../backend/file-imports.md) (an Excel file is saved as CSV first). See [A partner's list](#a-partners-list).
- **By hand.** Parcels sent in the bill's month and the one before that no bill lists yet, each with what the bill charged for it. Picking a parcel the bill has a row for already gives that row the new amount.
- **A row that matches no parcel** gets a reason: return to us (RTO), return pickup, weight difference, cash-collection charge, or other with a note. Every row of the same tracking number that matches none gets it too.
- **A parcel charged for twice.** Of all the charges for one parcel on the bills that stand, one may be without a reason. While two or more are, on one list or on two bills, each reads **Charged twice**, names the other bill, asks for a reason from the same list and doesn't count as matched. A parcel's charges are compared each time the card or the month page is read, and nothing of it is stored, so two bills matched at the same moment both show it. A cancelled bill charges for nothing.
- **The sums.** The card counts matched rows and rows with a reason, and says whether the rows add up to the bill's taxable value.
- **Kept as one sum.** The bill isn't split by parcel. It counts in full for its month and partner, and that partner's parcels that month show as paid in a bill kept as one sum (the parcel's typed courier names the partner).

Each row is a record of its own (`billParcelRows`), and the card shows 50 at a time: the list's in their own order, then the parcels picked by hand. What the card adds up is always all of them.

Every change is versioned (`bill_parcels_changed` when someone saved first) and saved in one step with its line in the audit log, under the bill. The line says what was changed: how many parcels were picked and what they were charged, or the tracking number, the reason before and the new one with the number of rows that got it. It never counts all rows of the bill, so the step is as short on a long list as on a short one.

When a save of the reason **Other** is refused or its answer is lost, the row keeps **Other** and the note as typed, and a message says what went wrong. Leaving the note's box, or Enter in it, saves it again.

## A partner's list

1. **Choose the file.** It is sent in parts. The pop-up can be closed at any time; only the browser tab has to stay open until the file is sent. The bell then says when the import needs somebody. Opened again, by whoever works on the bill, the pop-up shows where the list stands.
2. **Pick the columns** that hold the tracking number and the amount before GST. The partner's headings are remembered (`deliveryListColumns`) and offered for its next list.
3. **Every row is read and matched** to our parcel by tracking number. Case, spaces, dashes and a spreadsheet's leading apostrophe don't count. Of two parcels with one number it is the one sent last.
4. **Look at the marked rows.** A row without a tracking number, without an amount or with one that can't be read comes in as well, so the card adds up what the list says. It is marked, and its amount can be typed here. An amount with more than two decimals is rounded to the paisa and marked. A row with fewer cells than the others is marked when its cells fit the headings. Only a row whose cells can't be told apart has to be answered: one with a quote nobody closes, one over 1 MB long, or one whose cells don't fit the headings, such as 1,250.00 without quotes or a name left out before the charge. When somebody else typed an amount for the same row after you opened it, yours isn't saved: theirs is shown beside your box with their name, and pressing again saves yours in its place.
5. **Compare the sums, then match.** Once no row waits for an answer, the pop-up says what the amounts read from the file add up to, and below it what comes in with the amounts typed, against the bill's value before GST. An amount that couldn't be read isn't in the first sum. A list that doesn't add up to the bill can be matched all the same. **Match** writes the rows and checks them against the file and against the sum shown, and then the whole list counts at one moment.

What happens to what the bill had before:

- The rows of the list before it stop counting at the same moment. The worker then removes them.
- A parcel picked by hand stays, unless the new list has a row for it.
- The reasons given stay. A row that matches no parcel takes the last one given to its number. A second charge for a parcel takes the one given to the second row.

When somebody changed the bill's parcels between the match and the last step, that step is refused (`bill_parcels_changed`), so a reason given meanwhile isn't lost. **Choose again** then matches the rows anew and keeps the amounts typed.

A list that counts can't be undone (`bill_parcels_bring_another`): another list, or **Keep as one sum**, takes its place. Its line in the audit log carries the file's name, the number of its rows, the import's id and the name of the list before it.

## Month-end shipping

Accounts › Shipping: charged and paid, for the month picked:

- **Charged to customers.** The delivery charge on our issued tax invoices, taken out at each invoice's highest line rate, plus split charges billed on a debit note, with the output GST. Delivery given back on an issued credit note dated in the month (its delivery lines) comes off; a debit note undoing such a credit note puts it back. A commercial credit note gives the delivery back but not its output GST, which stays paid.
- **Paid to delivery partners.** Their posted bills dated in the month, each as what it put on the courier ledgers before GST (tax that can't be claimed included; a prepaid partner's recharge, booked to Prepaid expenses, not), less the partner's credit notes on it dated by the month's end, with the bill's input GST. A partner's debit note is a bill of its own, so it counts as a bill. Courier charges in the books that no bill in the table carries are added: charges a courier kept back from a cash-on-delivery payout, the petty cash head Courier and postage, a prepaid partner's "used this month", a credit note on an earlier month's bill, and a bill cancelled after its month (its cancel is dated the day it was cancelled, so that month shows it below zero). They are read from every ledger playing Courier charges and from Courier and postage; the entry that closes a books year never counts. The view returns that part as `otherINR`. Paid then equals what the courier ledgers moved in the month, as the profit and loss shows it; the input GST tile counts the bills in the table only.
- **Shipping we paid for.** Paid less charged, before GST; and the GST difference.
- **By delivery partner.** Each bill, how many of its rows matched, how many of its parcels are charged twice, and how it was matched. When courier charges in the books are on no bill in the table, one more row, "Kept back from payouts and other routes", carries them (`otherINR`, before GST, with a minus when below zero), so the rows add up to Paid.
- **By parcel.** What the customer was charged (a split's extra charge marked, "due" until the next parcel bills it), what the bills say (every charge for the parcel added up), and the difference.
- **Parcels on no bill** are counted and listed on a click. Export gives the by-parcel table.

## API

| Method | Path                                                                      | Permission                                |
| ------ | ------------------------------------------------------------------------- | ----------------------------------------- |
| GET    | `/admin/expense-bills/:id/parcels?page=N`, `…/parcels/candidates`         | `accounts.index` or `expense_bill.create` |
| POST   | `/admin/expense-bills/:id/parcels/import`, `…/pick`, `…/reason`, `…/mode` | `expense_bill.create`                     |
| GET    | `/admin/accounts/shipping-month?month=YYYY-MM`                            | `accounts.index`                          |

The parcel routes follow the bill's own location through [the place guard](../backend/security-and-identity.md): reading needs a location the person may see, a change one they work at (`403 location_out_of_scope`). The month-end page covers every location and opens only for people who have every location. An amount typed for a parcel takes at most two decimals. `…/import` begins with a list, or goes on with the one under way for the bill; its parts, columns, marked rows and **Match** have the routes every import has ([Files of any size](../backend/file-imports.md#adding-a-kind-of-file)).

Refusals: `bill_parcels_bill_not_posted`, `bill_parcels_not_delivery_partner`, `bill_parcels_changed`, `bill_parcels_parcel_unknown`, `bill_parcels_row_unknown`, `bill_parcels_bring_another`.

## Collections

- `billParcels`: one per expense bill (unique `expenseBillId`), indexed by month. It names the list that counts (`listId`, the id of its import).
- `billParcelRows`: one per row of a list and per parcel picked by hand. Rows of a list that is still coming in, or that another one replaced, are there too: only those of the bill's `listId`, and those picked by hand, count.
- `deliveryListColumns`: one per partner, keyed by supplier id.

A row keeps its parcel's number, the day it was sent and what its invoice charged as they were when it was matched, because the bill is judged by them.
