---
title: Counter sales
description: Counter mode in Create order at a store, Take payment split between cash, UPI and card, the tax invoice printed on A4 or the 80 mm roll, exchanges at the counter on a credit note and a new sale, and the counter summary for a store's day.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2026-12-26'
search_keywords: counter sale point of sale pos store billing scan sku barcode take payment cash upi card change roll 80 mm receipt a4 tax invoice exchange return credit note counter summary cashier copy rule 46 address 269ST
source_of_truth:
    - packages/contracts/src/counter.ts
    - apps/api/src/counter
    - apps/admin/src/app/core/counter/counter.gateway.ts
    - apps/admin/src/app/features/order/create-order/counter-sale.ts
    - apps/admin/src/app/features/order/create-order/counter-desk.ts
    - apps/admin/src/app/features/order/create-order/order-buyer-card.ts
    - apps/admin/src/app/features/order/create-order/counter-customer-popup.ts
    - apps/admin/src/app/features/order/create-order/counter-payment.ts
    - apps/admin/src/app/features/order/create-order/order-product-card.ts
    - apps/admin/src/app/features/order/create-order/order-stock-popup.ts
    - apps/admin/src/app/features/cash/counter-exchange.ts
    - apps/admin/src/app/features/cash/counter-summary.ts
    - apps/api/src/payment-methods
---

# Counter sales

A store sells over its counter from the Create order screen, switched to counter mode. A counter sale is handed over at once: its stock leaves the store, its tax invoice is issued, and each payment lands where it was taken, all in one transaction. An order number that is already given does not stop the sale: the whole sale was undone with its transaction, so it is made again under another number, up to five tries, and every paper of the sale is numbered in the try that is kept.

## One bill, whatever the number of presses

Every bill on the counter has a key of its own (`requestKey`), made with its first **Take payment** and sent with every press until the bill is sold, the pop-up closed and opened again included. The sale is saved under that key, one order per key. When a press goes through and its answer is lost on a slow line, the next press is answered with the bill already made: no second order, tax invoice, receipt or cash line. Two presses at the same moment end the same way, also for the last piece in the shop.

The same key with other items, payments or buyer is refused with `counter_sale_already_made`, naming the bill and its tax invoice, so the person looks at that bill before taking payment again; what is taken next is another bill. An exchange works the same way: its record stays on the first bill under the page's key, a repeat is answered with the first one's credit note and new bill, and other pieces under the same key are refused with `counter_exchange_already_made`.

## Counter mode

Create order shows the **Sold at the counter** switch on top only to a person who can count cash (`cash.count`) at a store in their reach with a day-sheet cash box. Switched on, Create order keeps its own screen and fills it with what the counter needs (`CounterDesk`, provided by Create order, so leaving the page clears the bill). The switch card then names the shop and says whether its cash sheet is open ("Hindustan Park shop · cash sheet open"; while it isn't, the sale takes UPI and card only), and "Only what this shop holds can be sold here." With the header chip on all locations and more than one such store, a store is picked on the same card.

| Part                   | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Order for              | **Shop customer** or **Business**, as on Create order. Business asks for the GSTIN and fills in the name and address.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Customer               | Starts as **Walk-in customer**: no account is needed, and the × brings it back. Typing a phone number (or a name) finds a past buyer, whose name and phone go on the bill. **+ Add customer** asks for a phone and a name only and puts them on this bill; no account is made ([the buyer's phone](#the-buyers-phone)). With Business, the same box finds a business on file by its GSTIN, name or phone and fills in its legal name, GSTIN, phone and saved address. A business not on file is saved first: **+ Add business** opens the business form in a pop-up on the same screen, and the business saved becomes the bill's buyer with its legal name, GSTIN and saved address; the cart stays, and Cancel leaves the bill as it was. |
| Currency               | Shown and fixed: counter sales are always in rupees.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Address                | Appears only when the bill needs the buyer's name and address: with a GSTIN, or at or above the limit for a buyer without one (CGST rule 46(e) proviso: the limit of RS-GST's `b2c_buyer_address_limit` entry in force on the bill's day; the counter quote carries it as `addressLimitINR`, so the screen keeps no copy). A found buyer's saved address is filled in. Then a walk-in customer is not enough: the screen asks to find the buyer or add them, and Take payment waits for the name and the address. Under the limit no address goes on the bill, which shows the store's city and State.                                                                                                                                      |
| Scan or search an item | The search box: Enter after a scanned barcode or a typed SKU adds that item, marked "scanned"; the same item again adds to its line, fabric a metre at a time. Anything that isn't a SKU stays as the search, and the cards below show what matches. A card adds as Create order adds (a set opens Configure, variants open the picker).                                                                                                                                                                                                                                                                                                                                                                                                    |
| Cards                  | The categories, search and cards of Create order, counting this store's own stock (see below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Cart                   | Create order's cart priced as the sale will be: − to nothing takes a line off. A line the shop can't sell, or one whose HSN the invoice can't take, is named and payment waits. Below it, Taxable value, CGST + SGST and the total, worked out with the invoice's own rules (a counter sale is always within the store's State), and **Take payment · ₹…**: the payment and the tax invoice happen together.                                                                                                                                                                                                                                                                                                                                |

## The buyer's phone

The bill keeps the phone as a number with its country's calling code, as every order does. Ten digits, or ten after a 0 or 91, are an Indian number; any other number is typed with a + and its country's code (`+44 7700 900123`). Spaces, dashes, brackets and Bengali digits are read. A phone that can't be read is refused, in **+ Add customer** and again by the sale (`counter_phone_unreadable`), saying what is expected.

| Case                                | What the bill keeps                                                                                                                                                                                                                           |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No phone                            | None                                                                                                                                                                                                                                          |
| A business with a GSTIN             | The phone of its own record. One that can't be read stops no sale: it is kept as it stands (`buyer.mobileAsTyped`), shown on the order and found by the search; no message goes to it                                                         |
| An exchange                         | The first bill's phone and account                                                                                                                                                                                                            |
| A bill saved with the phone as text | Read as a number wherever the order is read (`toOrderBuyer`); release step `0140-counter-phones-as-numbers` puts the bill and its search words right. One that can't be read stays as typed ([Release steps](../deployment/release-steps.md)) |

The sale is linked to a customer's account when the phone sent is exactly the one on the account (`+919830012345`), as a past buyer found in the box sends it. The same number typed without +91 is not linked.

## The salesman

Every counter sale names one salesman: one of the shop's own staff, on the payroll that day. The sale is refused without one (`counter_salesman_needed`), or with anyone who isn't that shop's staff (`counter_salesman_not_here`), whether Sales commission is on or off. `GET /admin/counter/salesmen` lists who can be picked, and `GET /admin/counter/commission` says whether commission is worked out at the shop and by which rule set, never an amount. The bill keeps the salesman's name and employee code as they were that day and prints the name on its tax invoice. While Sales commission is on for the business and the shop, the bill's commission is written in the sale's own transaction ([Sales commission](./sales-commission.md)). An exchange's new bill takes the salesman picked, else the old bill's.

## Stock at the counter

A counter sells only what its store holds. The scan, the cards, the variant list, the priced items and the sale all count the store's own free stock (on hand less held pieces and pieces kept for orders there); stock at another location never makes a line sellable here.

| On a card                 | What it shows                                                                                                                                                                                                                                                                      |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Its stock line            | "4 here", then the free pieces at every other location ("· 36 elsewhere") and what is asked for or on its way to this store in open transfers ("· 2 on the way").                                                                                                                  |
| Not here                  | None here and some elsewhere: the button says **Not here** and can't add. None anywhere keeps **Out Of Stock**.                                                                                                                                                                    |
| Hover                     | On a card with none here or few (at or below its low-stock level), a panel of the other stores opens without a click, at a fixed size with its own scroll, as the order globe's: each store's name opens its stock in All Stock, with its free pieces and **Request** beside them. |
| Right-click or long press | **Stock in every location…**, **Request stock for** _the store_**…** (the Transfers Request stock popup on this item) and **Open the item** (the product's page). A set offers Open the item only.                                                                                 |

**Stock in every location** is read-only: each active location that holds stock with its free, held and in-order pieces, the counter's store first and marked, names linking to that location's stock. A quantity box beside each other store with free pieces (capped at what it has free) asks for stock; asking one store reads "Request 2 from Barasat warehouse", several "Request from 2 stores", and one request goes to each store through `POST /admin/transfers`, exactly as Transfers › Request stock. A store's request that is refused stays in the popup with its reason while the others go. It reads `GET /admin/orders/cards/:productId/stock?at=` (`order.create`).

## Take payment

| Field            | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Methods          | One row per method taken at this store's counter, from Settings › Payment methods ([Payment methods](./payment-methods.md)): amounts that add up to the total, with references. **Which** picks the machine or QR code (shown, not asked, when there is one; greyed with the reason when it has no bank). Cash starts with the whole bill when the sheet is open. When the methods can't be read, the fixed UPI, Cash and Card rows stay. |
| Cash handed over | The change to give is worked out; it is never a line on the sheet, only the net cash is.                                                                                                                                                                                                                                                                                                                                                  |
| Print            | **A4 tax invoice** prints the full invoice on its format's paper (A4 unless Settings › Document formats says otherwise), or **80 mm roll**.                                                                                                                                                                                                                                                                                               |

"What this changes" lists the tax invoice, the pieces leaving the store, the cash line and the books lines before anything is taken. Taking it:

- prices the lines again and refuses a total that changed meanwhile. The bill is a whole rupee ([Checkout](../business-flows/checkout.md#whole-rupees)): when a length of fabric leaves paise, the totals show a **Round off** row between CGST + SGST and Total, and the payments add up to the whole-rupee total;
- refuses cash from one person at or over the limit of the limits rule set's `cash_receipt_one_person` entry in force that day (the income-tax limit on cash received), adding what the same buyer paid in cash that day at any store ([Cash from one buyer](./cash.md#cash-from-one-buyer)), and cash handed over below the cash part;
- makes the order (channel `counter`, status delivered), reserves and sells the stock at the store only while the store itself holds it free (the move is guarded on the store's own share, so two counters can't sell its last piece), issues the tax invoice, and records a receipt per payment: cash into the store's day-sheet box ledger, a UPI or card payment into the clearing of the level that holds its machine's or QR code's bank, else the shared `upi_card_clearing` ledger, each posted in the same transaction; a payment keeps its method, instrument and printed name, and the rows are marked used;
- prints the invoice from `GET /admin/counter/sales/:orderId/print`, behind the counter's own permission so a cashier prints what they sold.

## Exchange at the counter

Cash › Exchange at the counter finds a counter bill by its order number or the tax invoice number on the roll. **Coming back** takes a quantity of each line still returnable, back to stock or kept as damaged, with the reason. A line sold as not returnable says so, and takes a quantity only when the reason is damaged on arrival, wrong item sent or not as described. **Going out instead** is scanned by SKU; left empty, it is a plain return.

One transaction then: the return is recorded, received and checked, its credit note is made and issued against the bill, the new items are a new counter sale paid first with the credit note's money, and the credit note is paid back in cash from the store's till. The till's sheet therefore shows two lines (the sale in, the refund out) that net to the difference, and the till only has to hold what is really handed back. Money given back is always cash from the till; a difference the buyer pays may be cash, UPI or card.

The page opens with `cash.count`; the exchange itself needs `order.return` as well, and `refund.action` when the difference goes back to the buyer. Someone without `refund.action` can still do an exchange where the buyer pays the difference or nothing is owed either way.

## Counter summary

Cash › Counter summary shows a store's day, picked from the calendar and today at the start (a day after today is refused): bills and amounts by cash, UPI and card, returns and exchanges (credit notes issued that day against counter bills, shown as a minus), the new items of exchanges, the net, the bill numbers, the first and last bill, discounts given, and the day's cash sheet. A person without `cash.manage` sees the cashier's copy, with the cash amount and the net left out, as the blind count does. Print uses the browser's print.

## Limitations

- Store credit kept on the buyer's account is not offered at the counter: a kept credit note can't be set off against a new invoice.

## API

| Method | Path                                         | Permission                      | What                                                      |
| ------ | -------------------------------------------- | ------------------------------- | --------------------------------------------------------- |
| GET    | `/admin/counter/here`                        | `cash.count`                    | Stores in reach with a day-sheet box, and each sheet open |
| GET    | `/admin/counter/scan?code=`                  | `cash.count`                    | What a SKU is                                             |
| POST   | `/admin/counter/quote`                       | `cash.count`                    | The items priced, with the invoice's tax                  |
| POST   | `/admin/counter/sales`                       | `order.create` and `cash.count` | Sell, invoice and take payment                            |
| GET    | `/admin/counter/sales?number=`               | `cash.count`                    | A counter bill by order or tax invoice number             |
| GET    | `/admin/counter/sales/:orderId`              | `cash.count`                    | The bill's lines still returnable                         |
| GET    | `/admin/counter/sales/:orderId/print?paper=` | `cash.count`                    | The tax invoice, `roll80` or the format's paper (PDF)     |
| POST   | `/admin/counter/sales/:orderId/exchange`     | `order.return` and `cash.count` | Credit note, refund, new sale                             |
| GET    | `/admin/counter/summary?date=&locationId=`   | `cash.count`                    | The store's day                                           |
| GET    | `/admin/counter/salesmen?locationId=&q=`     | `cash.count` or `order.edit`    | The shop's own staff, for the bill's salesman             |
| GET    | `/admin/counter/commission?locationId=`      | `cash.count`                    | Commission on or off at the shop, and its rule set's name |

Every route asks `cash.count` (Count cash), and the two that write ask for a second permission with it: a sale makes an order, so it also asks `order.create`; an exchange is a return and a sale at the till, so it also asks `order.return`. An exchange that hands money back to the buyer is a refund from the till, so the service asks `refund.action` (Give money back) as well, judged on the figures of the credit note just made and before any cash moves; without it the whole exchange is undone with `counter_exchange_money_back_not_allowed`. The salesmen list also opens with `order.edit`, so **Change salesman** on a counter bill's order page needs no cash permission.

## Refusals

`location_out_of_scope`, `location_unknown`, `counter_salesman_needed`, `counter_salesman_not_here`, `counter_price_changed`, `counter_payments_dont_add_up`, `counter_address_needed`, `counter_phone_unreadable` (with the phone as it was typed), `counter_line_problem:<problem>:<sku>`, `invoice_problem:<problem>:<sku>`, `cash_receipt_over_limit`, `cash_handed_short`, `cash_sheet_not_open`, `voucher_problem:role_not_mapped:upi_card_clearing`, `tax_invoices_off`, `counter_code_unknown`, `counter_sale_not_found`, `counter_exchange_refund_in_cash`, `counter_exchange_money_back_not_allowed`, `counter_sale_already_made`, `counter_exchange_already_made`, and the returns' own `return_*` codes for what comes back. Each is shown in words.

A refusal about a limit carries the limit in force as `limitINR` (`counter_address_needed` when a limit is in force, `cash_receipt_over_limit` always), and the screen's sentence takes the figure from it. No limit is written in the words: when the rule data changes, the sentence changes with it. `counter_address_needed` for a bill with a GSTIN and no limit in force is shown as the GSTIN's own sentence.
