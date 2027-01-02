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
    - packages/adapters-db-mongo/src/repositories/bill-parcels.repository.ts
    - apps/api/src/delivery-bills/delivery-bills.service.ts
    - apps/api/src/delivery-bills/delivery-bills.controller.ts
    - apps/admin/src/app/features/accounts/delivery-bills/shipping-month-page.ts
    - apps/admin/src/app/features/accounts/delivery-bills/bill-parcels.ts
---

# Delivery partners' bills and month-end shipping

A delivery partner (Shiprocket, an offline courier, or any other) bills us as an ordinary expense bill to Courier charges. Linking that bill to our parcels is a step after posting, and it posts nothing. The month-end page only reads the books.

## A delivery partner

A supplier is marked once on its record with **Delivers our parcels** (`Supplier.deliversParcels`). Only such a supplier's posted bills can be linked to parcels, and only they count on the month-end page.

## Parcels on a bill

One link per expense bill (`billParcels`), itemised or kept as one sum:

- **The partner's list.** A CSV read in the browser (an Excel file is saved as CSV first). Its tracking-number and amount columns are picked once per partner and remembered (`deliveryListColumns`). Each row is matched to our parcel by tracking number; case, spaces, dashes and a spreadsheet's leading apostrophe don't count.
- **By hand.** Parcels sent in the bill's month and the one before that no bill lists yet, each with what the bill charged for it.
- **A row that matches no parcel** gets a reason: return to us (RTO), return pickup, weight difference, cash-collection charge, or other with a note. A new upload of the same list keeps the reasons given.
- **A parcel charged for twice.** Of all the charges for one parcel on the bills that stand, one may be without a reason. While two or more are, on one list or on two bills, each reads **Charged twice**, names the other bill, asks for a reason from the same list and doesn't count as matched. A parcel's charges are compared each time the card or the month page is read, and nothing of it is stored, so two bills matched at the same moment both show it. A cancelled bill charges for nothing.
- **The sums.** The card counts matched rows and rows with a reason, and says whether the rows add up to the bill's taxable value.
- **Kept as one sum.** The bill isn't split by parcel. It counts in full for its month and partner, and that partner's parcels that month show as paid in a bill kept as one sum (the parcel's typed courier names the partner).

Every change is versioned (`bill_parcels_changed` when someone saved first) and saved in one step with its line in the audit log, under the bill.

## Month-end shipping

Accounts › Shipping: charged and paid, for the month picked:

- **Charged to customers.** The delivery charge on our issued tax invoices, taken out at each invoice's highest line rate, plus split charges billed on a debit note, with the output GST. Delivery given back on an issued credit note dated in the month (its delivery lines) comes off; a debit note undoing such a credit note puts it back. A commercial credit note gives the delivery back but not its output GST, which stays paid.
- **Paid to delivery partners.** Their posted bills dated in the month, each as what it put on the courier ledgers before GST (tax that can't be claimed included; a prepaid partner's recharge, booked to Prepaid expenses, not), less the partner's credit notes on it dated by the month's end, with the bill's input GST. A partner's debit note is a bill of its own, so it counts as a bill. Courier charges in the books that no bill in the table carries are added: charges a courier kept back from a cash-on-delivery payout, the petty cash head Courier and postage, a prepaid partner's "used this month", a credit note on an earlier month's bill, and a bill cancelled after its month (its cancel is dated the day it was cancelled, so that month shows it below zero). They are read from every ledger playing Courier charges and from Courier and postage; the entry that closes the books year, on that year's last day, never counts. The view returns that part as `otherINR`. Paid then equals what the courier ledgers moved in the month, as the profit and loss shows it; the input GST tile counts the bills in the table only.
- **Shipping we paid for.** Paid less charged, before GST; and the GST difference.
- **By delivery partner.** Each bill, how many of its rows matched, how many of its parcels are charged twice, and how it was matched. When courier charges in the books are on no bill in the table, one more row, "Kept back from payouts and other routes", carries them (`otherINR`, before GST, with a minus when below zero), so the rows add up to Paid.
- **By parcel.** What the customer was charged (a split's extra charge marked, "due" until the next parcel bills it), what the bills say (every charge for the parcel added up), and the difference.
- **Parcels on no bill** are counted and listed on a click. Export gives the by-parcel table.

## API

| Method | Path                                                                      | Permission                                |
| ------ | ------------------------------------------------------------------------- | ----------------------------------------- |
| GET    | `/admin/expense-bills/:id/parcels`, `…/parcels/candidates`                | `accounts.index` or `expense_bill.create` |
| POST   | `/admin/expense-bills/:id/parcels/upload`, `…/pick`, `…/reason`, `…/mode` | `expense_bill.create`                     |
| GET    | `/admin/accounts/shipping-month?month=YYYY-MM`                            | `accounts.index`                          |

The parcel routes follow the bill's own location through [the place guard](../backend/security-and-identity.md): reading needs a location the person may see, a change one they work at (`403 location_out_of_scope`). The month-end page covers every location and opens only for people who have every location. An amount typed for a parcel takes at most two decimals.

Refusals: `bill_parcels_bill_not_posted`, `bill_parcels_not_delivery_partner`, `bill_parcels_changed`, `bill_parcels_parcel_unknown`, `bill_parcels_row_unknown`.

## Collections

`billParcels`: one per expense bill (unique `expenseBillId`), indexed by month and by the parcels its rows list. `deliveryListColumns`: one per partner, keyed by supplier id.
