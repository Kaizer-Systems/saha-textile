---
title: Admin Ordering, Zones and Payments
description: How staff create and run orders for shop customers and businesses, how business zones price a piece, how pieces are kept in stock for orders, and how payments, payment requests, open orders and the shop checkout quote work.
status: scaffolded
audience: [backend, frontend, operator]
last_verified: '2026-12-23'
source_of_truth:
    - packages/contracts/src/order.ts
    - packages/contracts/src/order-admin.ts
    - packages/contracts/src/order-payment.ts
    - packages/contracts/src/price-zone.ts
    - packages/contracts/src/checkout.ts
    - packages/core-domain/src/orders/zone-pricing.ts
    - packages/core-domain/src/orders/status-machine.ts
    - packages/core-domain/src/orders/order-notices.ts
    - packages/core-domain/src/orders/coupon-engine.ts
    - apps/api/src/admin-orders/admin-orders.service.ts
    - apps/api/src/admin-orders/order-moved.ts
    - apps/api/src/admin-orders/admin-order-create.service.ts
    - apps/api/src/admin-orders/order-stock.ts
    - apps/api/src/admin-orders/payment-requests.service.ts
    - apps/api/src/admin-orders/open-orders.service.ts
    - apps/api/src/admin-orders/order-notices.service.ts
    - apps/api/src/shop-checkout/shop-checkout.service.ts
    - apps/api/src/shop-checkout/shop-payments.service.ts
    - packages/core-domain/src/orders/shop-payment.ts
    - packages/core-domain/src/orders/shipments.ts
    - packages/contracts/src/order-settings.ts
    - apps/api/src/admin-orders/admin-orders.controller.ts
    - apps/api/src/orders-setup/orders-setup.controller.ts
    - apps/api/src/orders-setup/order-settings.service.ts
    - apps/api/src/orders-setup/zones.service.ts
    - apps/api/src/orders-setup/businesses.service.ts
    - apps/api/src/orders-setup/coupons.service.ts
    - apps/api/src/orders-setup/document-numbers.service.ts
    - apps/api/src/addresses/address-book.controller.ts
---

# Admin ordering, zones and payments

Staff create orders for shop customers and for businesses from **Admin › Orders › Create order**, take them through their statuses on the order page, and record or request payment. The rules live in `core-domain`; the API enforces them on every request, and the screens only show the answer.

## Business zones

Every business that buys from the shop has one **zone**, its buyer level. **RETAIL** is a system zone with no rules: a business on RETAIL pays the shop's price, sale events included. Other zones hold rules written in a rule builder:

- **Tiers are fixed.** Product rules are tried first, then category rules, then all-products rules. Within a tier the first enabled rule that matches wins, in the order staff drag the rules into.
- **What a rule can look at:** the regular selling price (never touched by sales), the current sale price (empty when no sale runs), whether the piece is on sale, MRP, purchase cost, quantity, metres for fabric sold by the metre, the product, its categories and the value of the whole order.
- **How a rule prices:** a flat price (with optional per-SKU prices), a percentage or rupee amount off a base (regular price, sale-or-regular, or MRP), a percentage above purchase cost, a price per metre, quantity breaks, order-value breaks, the lower or higher of two to four formulas, or "no price". Each rule can round up to ₹10 or to an amount ending in 9, keep a floor and a ceiling, run between two dates, need a minimum quantity per line, and be switched off.
- **No price:** a product no rule prices shows "Price not set for this zone"; its card on Create order is greyed and can't be picked.
- Zone prices include GST, like shop prices. A price below the purchase cost is flagged; rules that read the purchase cost need the cost permission (`stock.cost`) to write or try, so a rule never reveals a cost.
- **Try it** prices unsaved rules on real products line by line. A zone goes live only when the builder finds no mistake in its rules.
- Coupons apply to zone-priced lines only when the coupon's **Usable on zone prices** switch is on.
- Coupons apply to sets (bundles) like any product, spread over the set's paying pieces, while the coupon's **Sets (bundles)** switch is on (the default). Off leaves every set out, whatever category it sits in; the line's reason is `setLeftOut`.
- **Stitching and add-ons:** a rule prices the piece; its **Also apply to stitching and add-ons** switch (off by default) carries the rule's % off or ₹ off to each add-on too, never below ₹0. A flat price, per-variant flat price, price per metre or % above cost never touches add-ons, so the switch is greyed for them with the reason. Inside quantity breaks or lower-of / higher-of, the formula that set the piece's price decides. In Plain words each rule says what stitching and add-ons pay, and Try it shows it on every line (`addOns:percentOff:<n>` or `addOns:amountOff:<n>` in the trace).

The order keeps the zone, its version, the rule that priced each line and whether that rule also priced the line's add-ons (`pricing.addOnsZonePriced`). Admin order lines keep their options, their add-ons (stitching at the price charged) and measurements, in the same shape shop orders keep them.

## Kept stock

A variant counts the pieces kept for orders (`stock.reserved`). Free to sell is on hand less held pieces less kept pieces, wherever the shop and the stock screens read stock. An admin order keeps its pieces from the moment it is saved, paid or not, until a line is removed or the order is cancelled; at **Shipped** the pieces leave on-hand, costed from the oldest cost layers. Every keep, release and sale is a stock ledger row with the order number. Made-to-order lines have no stock to keep. A line is made to order when its product was at checkout: the shop's cart line carries the product's made-to-order switch as it reads when the cart is priced (`CartViewLine.madeToOrder`), and checkout writes it on the order line (`madeToOrder`), kept as sold. An order made in the admin does not mark its lines yet.

An admin order is an online order (an Instagram, WhatsApp or phone customer, or a business): its cards, variant list and cart count the website's stock, free at the locations that ship online orders, as the shop counts it. When the order is placed it gets its ships-from location from Settings › Order routing, and its pieces are kept at that location only while that location itself holds them free, so the website and an admin order can't both take its last piece; adding pieces to an open order keeps them the same way. An order routing leaves Not assigned keeps its pieces at the default stock location, as before, until a manager assigns it. Its pieces are always let go of where they were kept: a cancel, a removed line or Assign location reads the order's own stock ledger rows and releases each piece at the location that kept it, and Shipped takes them from there, even when the default stock location has changed meanwhile (a piece the ledger doesn't account for goes where it always did: the ships-from location, else the default). On Create order a card says "31 online · ships from Barasat warehouse"; hovering it, or right-clicking, shows where the stock is: the shipping locations with their free pieces, and stock sitting in stores listed but not counted ("doesn't ship online: Request to move it first"), with Stock in every location and Request stock as at a counter. When no other location has a free piece, the panel says "No store has it in stock now.", then the pieces still to come on purchase orders sent to suppliers (sent or part received, `onOrder` on the card's stock, read by `PurchaseOrderRepository.stillToCome`) when there are any, and, for someone with `purchase_order.create`, a link to Purchases › New purchase order. A stock check that fails says "Couldn't check the other stores." instead of loading for ever.

Since the Order to Invoice flow (picture 11 of its brief, approved 22 December 2026), Create order says four more things about where an online order's pieces are:

- **The note above the cards** reads "Stock from every location that ships online orders. The location in your header does not change it."
- **A card no shipping location can send**, while a store that doesn't ship online orders holds a free piece, reads "None in places that ship". A card with no free piece anywhere keeps "0 in stock".
- **The panel's Request link.** Under a store that doesn't ship online orders, the panel shows "Request it for Barasat warehouse" for someone with `transfer.create`. It opens Transfers › Request stock on that item, from that store, for the named location. The location is `requestFor` on the card's stock (`GET /admin/orders/cards/:productId/stock`): on an online order it is a location that ships online orders and that the reader works at, the default stock location first, then the others by name. A reader who works at no shipping location gets no link and sees the older words. The right-click menu's Request stock and the Stock in every location pop-up ask for the same location; the pop-up marks its row "requests come here". On a tablet or phone there is no hover, so a long press on the card opens the menu; the press ends only when the finger moves more than 10 pixels or the page scrolls.
- **Where each cart line would go from.** `POST /admin/orders/cart/places` (`order.create`) takes the cart and returns, line for line, the location each line would go from if the order were placed now, and the locations together. It builds the lines the way Place order saves them and plans them with Settings › Order routing over free stock, so it is the plan the order would get. It writes nothing. The cart shows the location under each line, and "Goes from two places. Two parcels and two tax invoices. Delivery is charged once." above Proceed to checkout when the plan uses two. When the order would wait for a manager, no location is shown. The read has no delivery address yet, so the rule "a location near the buyer first" cannot count: when several locations each hold every piece and none is the default stock location, Place order may pick a different one. The order's own plan is always made again inside the transaction that places it.

**Sold at the counter** (the switch on top of Create order, for staff who count cash at a store) keeps this same screen and its three controls for a sale handed over at once: the customer starts as **Walk-in customer** (no account), a phone number finds a past buyer, **+ Add customer** takes a phone and a name only, Business finds a business by its GSTIN and fills in its name and address, the currency stays rupees, and the address appears only when the bill needs one. The cards count the store's own stock ("2 here · 4 elsewhere", **Not here**), Enter in "Scan or search an item" adds a scanned SKU, and **Take payment** takes the money and issues the tax invoice together. See [Counter sales](/accounts/counter#counter-mode).

## Where an order goes from

Settings › Order routing decides where a courier order goes from: website orders and orders made on Create order, never a counter sale, which sells from the shop it is made in. It asks one question, "When an order comes in, who picks the shop it goes from?", with three answers:

| When an order comes in          | Decide automatically (default) | Decide automatically, never split without a manager | A manager decides every order |
| ------------------------------- | ------------------------------ | --------------------------------------------------- | ----------------------------- |
| One place has every piece       | Goes from that place           | Goes from that place                                | Waits for a manager           |
| Two places are needed           | Two parcels, one from each     | Waits for a manager                                 | Waits for a manager           |
| Three or more places are needed | Waits for a manager            | Waits for a manager                                 | Waits for a manager           |

Only places with "Ships online orders" on are counted. Each item goes from one place as a whole, and a set's pieces go from one place together; an item no single place can send whole leaves the order to a manager. When several places have every piece, the main warehouse goes first, then a place in the buyer's city, then their district (read from the PIN directory), then their State. On a split order the first parcel's place is the order's own ships-from place and every line names its own place (`fromLocationId`); its pieces are kept, let go of and sold at that place. A saved setting from before 22 Dec 2026 reads "suggest" as a manager deciding; the old split choices, cost limit and "Nearest by" list were read by nothing and are gone.

The order page's **Ships from** card shows each item's free pieces at each shipping place. On a split order it says the order went from two places, with each item's place; on an order that waits it shows "Not assigned" with the plan routing worked out, and **Confirm** applies it. **Change** opens Assign location: one place, **Split into two parcels from two locations** (a place per item), **Ship from one location after a transfer of the missing piece** (the place with most pieces keeps the order and Transfers › Request stock asks the other places for the rest, named for the order), or Not assigned. Every change moves the kept pieces in the same step and is written to the order's History (who, from where to where) and the audit log.

Choosing or changing where an order goes from comes with the **Order › Edit** permission, among the places the person works at (set on their page in Users); the Administrator can use any place. There is no fixed role table: whoever's role has Order › Edit can do it. "After a transfer" also needs Transfers › Create.

## The stock-out note and the tax invoice

A paid order is checked before it is invoiced (Order to Invoice brief, pictures 1, 2, 7 and 21). The order page shows one **stock-out note** per place the order goes from (`SN/26-27/000001`, its own series, not a GST document), in place of the old Pack list. Staff print it or mark the first piece, which moves a Placed order to Processing; then they take each piece off the shelf and mark it **Good** or **Can't go**, with what is wrong (damaged or torn, stained, missing from the shelf, not the item ordered, other with a note), a note and photos, and whether **another one of the same** goes instead when the place has a spare. The note follows the order: when the order stops going from a place, that place's note is cancelled, and lines added later get their rows; marks already made stay.

**Make the tax invoice** opens once every piece is marked. It shows the pieces with their money ("Left out" for a piece that can't go), the invoice total against what the buyer paid, and the money left. In one transaction the good pieces leave stock (sold, waiting to ship, costed from the oldest layers), a left-out piece is let go of by the order and held where it is (damaged, missing, or for a quality check), a swapped piece's bad twin is held, the place's tax invoice is issued, and the line records what became of its pieces. Once every place is invoiced the order is Packed, and money paid for left-out pieces is held for the buyer; in the books it stays their advance. Shipped neither sells nor invoices those pieces again, and a parcel never expects a left-out piece.

### What the note and its invoice guarantee

These rules were added on 23 Dec 2026 after the review of the Order to Invoice flow.

- **A line is invoiced once.** The invoice step reads the order's issued invoices inside its own transaction and refuses a line that is already billed, and the database holds a unique key on issued invoices (order and line), so two servers working at the same moment end with one invoice. A line that is on a tax invoice, or left out whole on its note, never changes place again: Assign location refuses to move it. While tax invoices are on, the status menu's own Packed step waits for the invoice (`invoiceFirst`), and Pack list ticks are refused.
- **Made-to-order and stitched pieces are on the note.** A made-to-order line has its row on its place's note. Unchecked it reads "Being made"; when the piece is ready it is marked Good and is billed on that note's one invoice with the ready pieces. It moves no stock and has no spare to send instead. Until it is marked, the note cannot become the invoice, so the buyer gets one invoice for the place.
- **A note with nothing to invoice is closed.** When every piece at a place can't go, **Close the note: nothing can go** (`POST /admin/orders/:id/stock-out-notes/:noteId/close`) leaves the pieces out, holds them as marked and closes the note with no invoice. An order with another place's invoice becomes Packed and holds the money for the left-out pieces. When no place has anything to send, the order stays as it is and is cancelled with Cancel and refund.
- **"Send another one of the same" needs a spare.** The server checks for a free piece of the same item at the note's place when the piece is marked and again inside the invoice's transaction; without one the step is refused with the piece's SKU.
- **A cancel keeps the marks.** Cancelling an order while a note is open holds the pieces marked Can't go as marked, then puts the others back on sale.
- **The promotional gift card share of a left-out piece** goes back to its cards when the note is decided, whatever happens to the held money.
- **Permissions.** Printing a note and marking pieces need Order › Check pieces; making the invoice or closing a note needs Order › Make the tax invoice; parcels need Order › Ship, and the status step checks the permission its target needs. Each step on a note also checks that the person works at the note's place.

### How the order page shows and saves it

These screen rules were added on 23 Dec 2026 after the review of the Order to Invoice screens.

- **The note stays on the page.** A note that is invoiced or closed folds to one line ("Checked by … 2 good, 1 can't go", with Print) and shows in every status of the order. Where the order goes from sits directly above its notes.
- **Marks are saved one after another.** What staff choose shows at once. The saves go to the server in turn, each carrying the newest revision the screen holds (the last answer's), so a comment saved as its box loses focus and the next click never refuse each other. "Other" waits for its note; photos and "what happens" chosen meanwhile are kept with it.
- **A change by someone else is read again.** When the server answers "changed meanwhile" (the note card, Make the tax invoice, Give back, Assign location, the routing settings), the screen reads the data again before the person can act again, and a pop-up closes if its step has stopped being possible. A pop-up stays open while its request runs, and the page reads the order again however the pop-up closes.
- **A refusal says why.** Make the tax invoice shows the server's own reason (no HSN code, no GST rate, no GST registration on the place, no place, no address in India, a place the person doesn't work at) with a link to the page that puts it right.
- **Buttons follow permissions.** The ways to give held money back are offered only to someone with Order › Edit and Refund › Action; the wallet and "Use it for another item" also need the buyer to have an account, so a guest's money can only be refunded. One rule (`order-money-rights.ts`) serves the invoice pop-up and the Held card.
- **Money figures are the server's.** The Summary's "Left out" is the order money rule's figure sent with the order, and "On the invoice" is what the issued tax invoices state.
- **History** words every step (where it goes from, a piece left out or swapped, a note closed, the invoice made, held money given back or used, a salesman changed). Its words are a map over the contract's own list of history kinds, so a new kind cannot be shown as a raw code.
- **On a phone** the order's items, the note's pieces, Ships from, parcels, documents and the "Customer money we hold" report are small cards.

### Cancelling after the invoice

An order whose tax invoice is made but which no parcel has taken can still be cancelled with **Cancel and refund**. The owner's rule is that after the invoice a cancel is always a credit note. In one transaction each of the order's invoices gets a "not sent" credit note for every piece still on it and for its delivery charge, issued at once; the pieces go back into stock at the place they were sold from, at the cost the invoice recorded; and the order is cancelled. The note's money goes back from the note (Refund now). Refund vouchers are made only for money no note covers. The status menu's own Cancel is refused for such an order (`cancelNeedsCreditNote`).

**Cancel pieces still waiting**, after a parcel has left, works the same way for a piece its note's invoice already sold: a "not sent" credit note is issued in the cancel's transaction and the piece is back in stock at its recorded cost. No delivery is credited, since a parcel has left.

### Orders on account

A business buyer's account is charged from the tax invoices, each due from its own day plus the business's credit days. The order's own row in the account is only a hold against the credit limit. It is let go of as invoices are made, pieces are left out or cancelled, or the order is cancelled, so a piece that was left out is never owed. Credit used is the hold still standing plus the unpaid invoices.

### The day a parcel left

The shipped day staff type is never before the day the order was made and never after today. It is the parcel's own fact and the day on its delivery challan. A tax invoice or supplementary invoice made as a parcel leaves is dated the day it is made. A shipped day earlier than the parcel's tax invoice is accepted and written to Governance › Audit (`order.shipped_before_invoice`) for the accountant.

### Orders from before the stock-out note

A piece is sold and invoiced as its parcel leaves, the way it was before, only when its line was never listed on any stock-out note: an order packed before the flow, or a made-to-order line of an order whose note was invoiced before such lines joined notes. Each release lists these orders, and paid orders that wait with no place to go from, in its "Orders under way and the stock-out note" step.

### Where held money waits

Money held for a buyer shows in three places beside the order's own **Held** card, all worked out from the orders at each read (nothing is copied, so they follow every change at once):

- **The customer's page and a business account's page:** a "Held: ₹…" card, above the wallet on a customer's page and under the tabs on a business account's page, with a row for each order holding money (`GET /admin/customers/:id/money-held`, `GET /admin/businesses/:id/money-held`; the page's own view permission and Orders › View). Each row names the order, since when, the pieces that couldn't go and why, what is still held, and what a new order already used of it. Its icons open the same "Give back ₹…" pop-up as the Held card on that way; **+** opens Create order for the buyer with the money counted. The card shows only while something is held: more than ₹0 left, not settled, the order not cancelled (the Held card's own test). Staff who work at some places see only those places' orders.
- **The Worklist's Orders tab:** one row per order holding money, for those who may give it back (Order › Edit and Refund › Action), from the places they work at, and one row per paid order still waiting for a manager to choose where it goes from (Order › Edit). The eye opens the order (`?show=held` scrolls to the Held card). A read that fails leaves only these rows out, never the whole list or the bell's count. The Accounts tab, which PayPal disputes and template updates always named, is on the Worklist too.
- **"Use it for another item"** (the Held card, these pages and the invoice pop-up) is offered only to those who may also make orders (Order › Create), as Create order's checkout asks.

A fifth choice, counting held money against what a business buyer owes on unpaid invoices, waits for the CA's answer (round 4 question W1.10); until then held money has its four choices.

### Nothing is lost from an order

A piece a stock-out note left out never disappears from its order (pictures 5 and 6 of the Order to Invoice brief, approved 22 December 2026). The order line keeps its quantity and its `leftOut` and `swapped` records; what the screens draw is worked out from them at each read by one rule, core-domain `lineTrail`:

- **A line with pieces left out is two rows.** The pieces that go ("2 of 3 ordered") and the pieces left out, crossed out, with the reason from the note. A line left out whole is one crossed-out row. The left-out row takes its share of the line total rounded half up to the paisa and the other row takes the rest, so the two rows add up to the line total exactly, in rupees and in the currency paid. The row totals are before coupons, as every line total in the items table is; the Summary's "Left out" is the order money rule's figure, after coupons.
- **The admin's order page** reads the rows from `GET /admin/orders/:id` (`lineTrail`). A row on an issued tax invoice whose order has no parcel yet reads "Waiting to ship". A swapped piece says "Piece swapped: the first was stained" under its status. The left-out row carries "Replaced by ST-…" for each of the buyer's other orders the held money was used on (`replacedBy`, read from `moneyLeft.usedOn`, the record the money itself keeps).
- **The Summary** shows "Moved to another order" with the amount the buyer used on another item.
- **The "Money left over" card** appears once held money has been used on another order. It names the amount, the order (a link), the day, the buyer, what that order holds and comes to, and what more was paid on it and how (`moneyUsed`; the other order's facts are read from that order at each request, never copied).
- **History is a list.** Each row says when and who above, then what happened, then a chip for each message that went to the customer. It holds what the four-column table held and fits a phone.
- **The buyer's order page** on the website shows the same rows (`GET /orders/mine/:orderNumber`, `lines[].trail`): "1 of 3 couldn't be sent: damaged" and "Replaced by order ST-… at your choice". The buyer is told why in three plain words at most (damaged, stained, not available); staff's own comment, the photos and the note's number stay in the admin. The Summary gains "Couldn't be sent" and ends on "On your invoice". A "Your money" card says what was paid, what the invoice is, and where the rest went: to another of their orders, to their wallet, refunded, or still held for them.
- **The buyer's tax invoices.** Every tax invoice in force is listed on the buyer's order page with a Download link. An order from two shops has two and says why. `GET /orders/mine/:orderNumber/invoices/:invoiceId/pdf` takes a storefront session only, checks that the order is the signed-in shopper's own and that the invoice is one of that order's invoices in force, and answers "not found" otherwise. It prints the "original for recipient" copy through `InvoicePdfService`, the same step the admin's print uses, so the buyer's copy is the paper in the books.

## Creating an order

The cart on Create order is priced exactly as the shop prices it; for a business on a live zone the zone prices the piece itself and add-ons such as stitching keep their listed price. The currency can be switched at any time: amounts convert at the stored rate plus the PayPal markup, while payments taken by hand stay in rupees at rupee prices.

On the screen, **Order for** switches between a shop customer, found by name, phone or email (`GET /admin/orders/customers`), and a business, found by name, phone or GSTIN (`GET /admin/businesses/buyers`), searched on the server as staff type. **+ Add business** opens the business form in a pop-up on the same screen; the business saved becomes the buyer and the order being built stays. A business shows its credit, standing, zone and the GSTIN its invoices go to. The product cards (`GET /admin/orders/cards`) are priced for that buyer and currency; a product its zone has no price for is greyed with "Price not set for this zone" and can't be added. A product with colours or designs opens a variant list priced the same way (`GET /admin/orders/cards/:productId/variants`). Fabric sold by the metre is added at its shortest cut and counted in tenths of a metre. The order being built is kept for the browser tab, so going to checkout and back, or reloading, keeps it; prices are never kept, the server prices the cart each time.

At checkout staff pick the delivery address from the buyer's saved addresses (`GET /admin/orders/buyer-addresses`) or type a new one with the country's rules, saved to the customer's addresses when ticked, with its name. Billing is the same as delivery unless unticked. When both addresses are outside India the optional Indian invoice address appears. **Apply a coupon** opens a list of the coupons this order can use (`POST /admin/orders/checkout/coupons`), each with what it would take off, and the others with why they can't be used; a code can also be typed. The quote then shows each coupon as its own line, and one that can't be used says why.

The total is a whole rupee ([Checkout](./checkout.md#whole-rupees)); when the cart leaves paise the quote carries them (`totals.roundOffINR`) and the checkout shows a **Round off** row above the total. Money held on another order pays whole rupees, like the wallet, unless it covers everything.

Before placing, the checkout quote shows the totals in both currencies, the shipping charge with the rule set that priced it, the coupons and why any were refused, the business's credit, and the payment methods that can't be used with the reason. Placing:

- checks every address against the country rules and works out the invoice address from the shop's abroad policy (an order with no complete Indian invoice address is flagged for staff and can't be packed);
- refuses a line the zone doesn't price, and a below-cost zone price unless the person holds the cost permission;
- enforces the business's credit on the server; going over the limit once needs the credit override permission (`business.approve`) and a reason;
- takes the order number, keeps the pieces, records a payment typed at checkout, counts coupon uses and puts an order on account into the business's account, all in one transaction;
- returns the first order when the same request arrives twice.

## Moving an order along

The status machine offers only the next steps an order can take; a blocked step names its reason. Shipped needs the courier and tracking number and, while required, the e-invoice IRN (business orders) and the e-way bill number (goods of Rule 138's limit or more, shop orders too: RS-GST's `ewaybill_value_limit`, ₹50,000, or the State's own limit for a move within it, read on the day by `EDocsService.eWayBillLimit`). **Raise e-invoice** and **Raise e-way bill** ask the e-documents integration first and fall back to a manual popup where the number is typed by hand (`PUT /admin/orders/:id/e-invoice` and `/e-way-bill`). The setting `eInvoiceRequired` (default on) and the law's e-invoice duty decide when the IRN is required; `eWayBillThresholdINR` is not read. Each shipment is numbered off the order number (`ST-2611-482190/P1`). Every change is kept in the order's history with who made it and the comment.

**Cancelled** from the status menu (`POST /admin/orders/:id/status`) is refused while the order's money or tax invoice still stands: an issued tax invoice with `refund_cancel_needs_credit_note` (a credit note against the invoice corrects it), and a received payment with money left after its refund vouchers with `refund_cancel_needs_cancel_and_refund` (**Cancel and refund** gives the money back and cancels in one step). Cancel and refund cancels through the same status step once its own checks pass. Any cancel of an order placed on account for a business writes a `reversal` entry in the business's account for each of the order's `orderOnAccount` entries that has not been reversed (`reversalOf` names it), in the cancel's own transaction, so the credit it used is free again.

### A step asked from a tab left open

The **Update status** pop-up lists the order's steps in the admin's theme dropdown. A step the order cannot take is greyed, with its reason as a small second line; so is a step the person has no permission for (each step in `allowedNext` carries the `permission` its route asks, and a cancel that gives money back or makes a credit note also needs `refund.action`). Nothing is picked when the pop-up opens. The pop-up for one parcel lists that parcel's own steps the same way; left empty, the parcel keeps its status and only its courier details are saved.

Every way into the pop-up (a status step, another parcel, a parcel's own step, cancelling waiting pieces) reads the order again from the server when it opens, so a tab left open shows the order as it is now.

A status step (`POST /admin/orders/:id/status`), **Cancel and refund** (`POST /admin/orders/:id/cancel-and-refund`) and a parcel step (`POST /admin/orders/:id/parcels/:shipmentId/status`) send `from`: the status the pop-up showed (for a parcel step, that parcel's own status). When the order or the parcel has since moved to another status, the server refuses the step with 409 and a coded issue that names the status reached:

| Code                    | When                              | `params`                          |
| ----------------------- | --------------------------------- | --------------------------------- |
| `order_status_changed`  | the order's status is not `from`  | `status`: the order's status now  |
| `parcel_status_changed` | the parcel's status is not `from` | `status`: the parcel's status now |

The check is made when the step arrives, before any other reason is given, and again on the record read inside the step's own transaction. When two tabs, a double click or two API copies send the same step at once, the copy that loses the save is run again by the database, reads the status the winner left and is refused by name; exactly one change is saved. A save by someone else that left the status where it was is still refused as `stale_revision`. A caller that sends no `from` (a courier's message) is never refused this way. Cancelling waiting pieces does not send `from`: it is not a status step.

On either refusal the pop-up says where the order or the parcel has got to, reads the order again, clears the pick and shows the steps anew. On `stale_revision` it reads the order again and keeps a pick that can still be taken. When a pop-up that found the order changed is closed without saving, the order page reads the order again.

## Payments

- **Typed by hand:** UPI, card, bank transfer and cash on delivery (`ManualPaymentMethod`), each with the reference the customer gave, in rupees. The popup opens with the amount due (`GET /admin/orders/:id/payments/prefill`); less leaves the rest due, and more is taken only as an advance, kept on the order for later. The method is picked from the rows in Settings › Payment methods, then the machine, QR code or bank account, and the store it was taken at; the payment keeps those names. A method switched off for the order's currency is refused. A bank transfer that hasn't arrived waits as pending and is marked received later. Each received payment gets a receipt number.
- **Payment requests:** the gateway sends its own request for no more than is due: rupees through the INR gateway's request service, other currencies through PayPal's invoicing, each priced at that day's rate with the markup. A new request replaces and cancels the old one. **Check payment status** asks the gateway and records each captured payment once. **Cancel request** first claims the request with one conditional write (`claimCancel`: the request must still be active and unclaimed, held for 60 seconds on the database's clock, `PAYMENT_REQUEST_CANCEL_CLAIM_MS`), so the same cancel sent to two API copies at once asks the gateway once and the other copy answers "That request is not active". A cancel the gateway refuses gives the claim back for staff to try again; a claim left by a copy that stopped runs out and is taken over.
- **How long a request lasts:** a rupee request lasts the store's `paymentLinkDays` (staff pick 1, 3, 7, 14 or 30 days). A request in pounds or dollars is one price for `foreignLinkHours` (default 24, 1–72; set through the order settings API only) from the moment it is sent, whatever days are asked: the popup shows the hours instead of asking, PayPal's request is due that day in India with a note naming the end in India time, and Create order's link line names the hours (`linkValidHours` on the quote). The rest after a wallet part-pay keeps the link's rate and markup, with its own hours from then.
- **When a request runs out:** the expiry job (`payment-request-round`, every minute, run by one API copy at a time under a lease, so PayPal is asked once per link) marks it expired and the order shows "Link expired, unpaid". A PayPal request is asked about once first: paid, the payment is recorded as **Check payment status** records it; open, PayPal's request is cancelled without an email (`gatewayCancelled`, shown in the request's Valid until line); a payment PayPal is still processing (`pending`), a state it can't read, or PayPal not answering leaves the request for the next pass, which takes the ones not asked about first. A payment that lands later is recorded, never refused.
- **Our pay link:** `/pay/<token>` always shows the order's current request, or the paid page, or the expired page with **Call us** and **Email us** from the shop's details. The token is random and only its hash is stored. A request in pounds or dollars keeps the rate it was sent at: when the shopper pays part from their wallet, the wallet and the rest are priced at that rate, so the figures add up to the link's amount. While a request asks for all that is due, the shopper's order page shows its amount as **Still to pay**.
- **Whole rupees:** a request for all that is due asks for exactly that. A part amount typed by staff must be whole rupees; the preview answers `whole_rupees` and the pop-up says "Whole rupees only". The rest of a link the wallet part-paid keeps that link's own figures.
- **Request online payment** on the order page asks the server first (`GET /admin/orders/:id/requests/preview`): the amount due, the gateway the chosen currency goes to, today's rate with the markup, who the gateway sends the request to, and why it can't go (payment links switched off, nothing due, more than due, the gateway not set up, no email or mobile). A customer billed in India who is asked in another currency is warned, with a one-click switch to rupees, because PayPal India only takes payers outside India. **Request again** on an expired or cancelled request shows the old request's rate and total beside the new one.

The order's balance and payment status are worked out again from every payment after each change; an order waiting for its money is placed once it is paid, on account or due on delivery.

## Customer messages

An order change tells the customer only at the steps below, through `NotificationPort` (MSG91), and only after the change is saved, so nothing goes out for a change that was rolled back. A message that fails is kept in the message outbox and never undoes the change.

| Change                                                                                                              | Message                   | Channels   |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------- | ---------- |
| Placed: by its payment, at Create order (paid, cash on delivery or on account), or when an open order closes placed | `order_confirmed`         | Email, SMS |
| Shipped (with the courier, tracking number and link)                                                                | `order_shipped`           | Email, SMS |
| Delivered                                                                                                           | `order_delivered`         | Email, SMS |
| Cancelled                                                                                                           | `order_cancelled`         | Email, SMS |
| A shop payment arrived after a piece sold, and was refunded in full                                                 | `order_refunded_sold_out` | Email, SMS |
| A shop payment reached an order already cancelled, and was refunded                                                 | `refund_processed`        | Email, SMS |
| A shop payment the bank or gateway refused (not one the shopper cancelled)                                          | `payment_not_completed`   | Email, SMS |
| Money received on an order already placed, by hand or through a payment request                                     | `payment_receipt`         | Email      |
| A receipt on a business's customer account, to its accounts contact                                                 | `payment_receipt`         | Email      |

- **Who it goes to:** the billing contact: the buyer's email, and the billing address's mobile. The SMS goes only to an Indian mobile number (DLT), with the order number without hyphens (`ST2611482190`) and amounts in whole rupees.
- **The history** lists, under each change, the messages that had somewhere to go. Settings › Communications and the channel switches can still hold one back when it is sent.
- **Not sent automatically:** a payment that places an order gets Order confirmed, not a second receipt; payment requests are sent by the gateway itself, and our own payment-link SMS and email go only when staff press **Send as SMS** or **Send as email**.
- **Email variables** are formatted by the server (money, dates, the shipping reason in the shop checkout's words); item lists and yes/no flags are passed to MSG91 as JSON for the templates' `{{#each}}` and `{{#if}}`.

## Open orders

An open order lets a buyer collect pieces over weeks and take them in one shipment. Staff start one at the admin checkout with the **Keep the order open** payment card, beside Payment link, UPI, Bank transfer, Cash on delivery and On account: chosen, it says what happens and the button reads **Keep the order open**; nothing is paid then. The card shows only while Open orders is on in the order settings and to staff with `order.open`; the quote marks the method off otherwise (`switchedOff`, `noPermission`) and placing it is refused. Staff add pieces (kept at once, priced in rupees) and remove them (back on sale at once); payments come in as they come. **Close** works out the shipping for one parcel; the order then waits for what is due, is placed when it is already paid ahead, or goes on a business's account within its credit.

On the order page, ✕ on a held line says what the goods and the amount due become before the pieces go back on sale, with an optional comment kept in the history. **Close the order** shows the server's preview first (`GET /admin/orders/:id/open/close-preview`): the goods, one parcel's shipping, the order total, what is paid and what is due to close. Then staff choose to request the rest online at once (the request popup opens straight after closing), to record it by hand later, or, for a business within its credit, to put it on the business's account.

## Split shipments

An order ships as one parcel by default. Staff can send another parcel with pieces still at the shop (`POST /admin/orders/:id/parcels`, `order.update`), each parcel holding a quantity of each line, and move one parcel through its own statuses (`POST /admin/orders/:id/parcels/:shipmentId/status`). The order keeps one status; it becomes Delivered only when every piece has shipped and every parcel is delivered. The orders list has **Part shipped** and **Part delivered** filters. A parcel can carry an extra delivery charge (`extraDeliveryINR`), billed on the tax invoice of the parcel sent separately, or on a debit note when that parcel's pieces were invoiced before; the shopper's order page shows what is still to pay with a **Pay** button. Pieces still waiting for a parcel can be cancelled once one has left (`POST /admin/orders/:id/cancel-waiting-pieces`); the money goes back as in [Customer wallet, refund rules and payment disputes](/business-flows/wallet-and-disputes). Each parcel has its own return window.

When the pieces of one tax invoice leave in more than one parcel, each of those parcels gets a **delivery challan** in its own Shipped transaction: a `DC/…` number from the invoice's GSTIN, "Part of tax invoice TI/… · parcel n of N", and the parcel's share of the invoice to the paisa, kept on the parcel (`challans`). One invoice in one parcel gets none. The Shipments card shows each parcel's challan with a print icon and "its share ₹…"; when the extra delivery charge was billed on a debit note, the Shipping charge card reads "Billed on supplementary invoice DN/…, for tax invoice TI/…". The Documents card lists the tax invoices, each delivery challan, the supplementary invoice and the stock-out notes (the packing slip shows only for orders packed before stock-out notes). On a phone, parcels and documents are small cards. See [Tax invoices](/accounts/tax-invoices#one-invoice-in-several-parcels-delivery-challans).

Each **Tax invoice** card on the order page says on one line when it was issued, the place it went from, the pieces on it (a cut of fabric counts as one) and its total, for example "Issued 22 Dec 2026 · Barasat warehouse · 2 pieces · ₹4,600". The place's name comes with the order's invoice list (`GET /admin/orders/:id/invoices`, each invoice with `locationName`), read from the place on each request and never stored on the invoice. The **Summary** card shows a split's extra delivery charge as an **Extra delivery** row (with the parcel named only when there are several), and, when the order has more than one money paper, lists each tax invoice and supplementary invoice by number with its amount and what they come to together: "On both papers", or "On both invoices" when they are all tax invoices ("On all …" for more than two).

An extra delivery charge on an order placed under the whole-rupee rule is typed in whole rupees: one with paise is refused (`parcel_extra_whole_rupees`), so the order's total and its supplementary invoice agree to the rupee.

The order page's **Summary** shows a **Round off** row after GST when the order's total was rounded ("− ₹0.25" or "+₹0.10", in rupees, from `order.balance.roundOffINR`). One coupon is named in its row ("Coupon FESTIVE5"); several read "Coupons". Once money left over from pieces that couldn't go went to another order, the small row under the total names the way the buyer paid ("Paid · UPI").

## Paying with the customer's wallet

Create order shows the buyer's wallet when it holds a balance. The step starts ticked; staff can untick it. It takes the smaller of the balance and what is due, and Place order sends the figures the screen showed (`expected`) so the server can refuse when they differ. The rest is paid by the method chosen. A balance held by an open PayPal dispute is shown greyed, with the order named. The wallet's rules are in [Customer wallet, refund rules and payment disputes](/business-flows/wallet-and-disputes).

## Order setup

The setup screens read and write through `apps/api/src/orders-setup`:

| Area                | Routes                                                                                                                                                                  | Permissions                                                      |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Coupons             | `GET`, `POST /admin/coupons`, `GET`, `PUT /admin/coupons/:id`, `POST /admin/coupons/:id/switch`, `POST /admin/coupons/bulk-switch`, `POST /admin/coupons/bulk-delete`   | `coupon.index`, `coupon.create`, `coupon.edit`, `coupon.destroy` |
| Zones               | `GET`, `POST /admin/zones`, `GET`, `PUT`, `DELETE /admin/zones/:id`, `POST /admin/zones/try`, `POST /admin/zones/:id/status` (go live, back to draft, archive)          | `price_zone.index`, `.create`, `.edit`, `.destroy`               |
| Order settings      | `GET`, `POST /admin/order-settings`                                                                                                                                     | `setting.index`, `setting.edit`                                  |
| Document numbers    | `GET`, `POST /admin/order-settings/numbering`                                                                                                                           | `setting.index`, `setting.edit`                                  |
| Businesses          | `GET`, `POST /admin/businesses`, `GET`, `PUT /admin/businesses/:id`, `POST …/standing`, `POST …/zone`, `GET …/ledger`, `GET …/balances`, `GET /admin/businesses/buyers` | `business.index`, `.create`, `.edit`, `.hold`, `.assign`         |
| Set-off of accounts | `POST …/set-off-setting`, `POST …/set-offs`, `POST …/set-offs/:documentId/reverse`                                                                                      | `business.settle`                                                |

A zone cannot be deleted while a business uses it, and RETAIL never. A business is put on standing Active, Credit on hold or Blocked with a reason. A save names the revision it was edited from and is refused when someone else saved first.

**Order settings** (`OrderSettings`, saved with a `revision`) have no admin screen; the API reads and saves them:

| Field                                      | Default                | Meaning                                                                                                  |
| ------------------------------------------ | ---------------------- | -------------------------------------------------------------------------------------------------------- |
| `adminPaymentMethods`                      | all on                 | Which payment cards Create order offers: payment link, UPI, bank transfer, cash on delivery, on account. |
| `manualPaymentCurrency`                    | `homeCurrencyOnly`     | Payments typed by staff in rupees only, or in the order's currency.                                      |
| `businessAccounts`                         | on                     | Business credit and on-account orders.                                                                   |
| `paymentLinkDays`                          | 7 (1 to 30)            | How long a rupee payment request lasts.                                                                  |
| `foreignLinkHours`                         | 24 (1 to 72)           | How long a pound or dollar request keeps its price.                                                      |
| `cancelUnpaidShopOrdersAfterHours`         | 24 (1 to 720, or null) | A shop order unpaid this long after Pay was last pressed is cancelled as "Not paid"; null never cancels. |
| `holdAdminOrderPieces`                     | `fromSave`             | Admin order pieces are kept from save, or only while a request is open.                                  |
| `inrGatewayForeignCards`                   | off                    | Whether the rupee gateway takes cards issued abroad.                                                     |
| `warnIndiaBillingForeignCurrency`          | on                     | Warn before a foreign-currency request to a buyer billed in India.                                       |
| `openOrders`                               | on, no reminder        | Open orders, with an optional reminder after 1 to 365 days.                                              |
| `importDutyNotice`                         | `off`                  | Import duty notice at checkout: `off`, `buyerPaysOnDelivery` or `wePay`.                                 |
| `eInvoiceRequired`, `eWayBillThresholdINR` | on, none (not read)    | When Shipped waits for the IRN; the e-way bill waits on Rule 138's limit from RS-GST, not this figure.   |
| `paypalCancelChargePercent`                | 6 (0 to 25)            | Kept when a PayPal-paid order is cancelled; only a super admin changes it.                               |
| `outForDeliveryOnlyFromCourier`            | on                     | "Out for delivery" shows only when a connected courier reports it.                                       |

**Document numbers.** `DocumentNumbersService` issues each number inside the save that posts the document, so a draft or failed save never uses one up. A series' first issued number locks its format. Each type (`NumberedDocumentType`: tax invoice, credit note, debit note, receipt, refund voucher, delivery challan, payment voucher, self-invoice, purchase documents, journal, stock documents, payslip and others) has its own series, resetting by financial year or never; GST documents are limited to 16 characters.

## A customer's saved addresses

On **Admin › Customers**, a saved customer's page has four tabs: Details, Addresses, Orders (their orders, newest first; a row opens the order) and Login and security (shown when an activation can be sent again). The Addresses tab shows each named address as a card with its name, the address on one line, the postal code, the phone and a Default badge; the card's radio makes it the default. **Add address** and the pencil on each card open the address popup: a name for the address ("Home", "Office"), the same address form as both checkouts and the shop account, and **Use as the default delivery address**. The country sets the State list, the phone code and what the postal code is called; in India the PIN code fills the city and State. The popup saves through `POST` and `PUT /admin/customers/:customerId/address-book[/:addressId]`, which check the address against the country data before saving. On a customer not saved yet, the addresses wait and are saved the same way once the customer is created.

## Invoice address

An order whose billing and delivery addresses are both outside India, with no complete Indian address given at checkout, shows **Invoice address needed** to staff only and can't be packed. **Add invoice address** on that notice takes the name, street, city, State and 6-digit PIN code in India; a full PIN fills the State and the city from India Post's directory, and the server checks the address against the country data. How the address was confirmed (a phone call, an email, a chat message, in person) is kept in the order's history.

Once a tax invoice of the order is issued, the invoice keeps the address it printed and the order's invoice address is locked with it: the Buyer card shows, under the invoice address, "Locked: tax invoice INV/… was issued with this address. Correct it with a credit note and a new invoice.", the number linking to the invoice (the order's details carry `invoiceIssued`, the first issued invoice's id and number), and `PUT /admin/orders/:id/invoice-address` is refused with `invoice_address_after_invoice`. A credit note against the invoice, then a new invoice with the right address, corrects it; when every invoice of the order is cancelled, the lock lifts.

## Paying at the shop

The checkout page is for signed-in shoppers: guest checkout is not offered, so a guest who opens it is sent to sign in and comes back after. The pay page behind a payment link (`/pay/<token>`) stays open to anyone with the link.

**Pay** (`POST /storefront/checkout/place`) saves the order from the same figures the quote showed, takes its number, holds its pieces for 15 minutes and sends the browser to the gateway: the INR gateway for rupees, PayPal for any other currency. New addresses ticked **Save to my addresses** are saved at this point. The same key pressed again reuses the order: a double press gets the same hand-off, and a press after an unfinished payment holds the pieces again and starts a new attempt.

- **Attempts.** Each press is an attempt with its own id (`ST2611482190-1`, `-2`…), sent to the gateway as its order id. The attempt keeps the amount and currency it was sent, PayPal's order id, the gateway's reference once known, and when to ask again.
- **Answers.** CCAvenue's return (`POST /payments/ccavenue/return`, then the shop's return page), its order status echo (`POST /payments/ccavenue/notify`), PayPal's return through the shop's return page, and PayPal's webhook (`POST /payments/paypal/webhook`, checked with `PAYPAL_WEBHOOK_ID` over PayPal's own bytes) all only name an attempt. The status enquiry decides, through core `decidePaymentResult`.
- **Paid within the hold.** The payment is recorded once by its gateway reference, with a receipt number and, for PayPal, PayPal's own rate, fee and rupees received. The order is placed, its pieces leave the shopper's bag and its coupons count as used.
- **Paid after the hold ended.** The pieces are held again when every one is still free and the order is placed. Otherwise the whole payment is refunded through the gateway with our own refund reference, the order is cancelled and the sold lines are named for the cart popup. Backorders are not supported.
- **Failed or cancelled.** The hold is let go at once and the shopper is back on the checkout, where a popup opens over the page: after PayPal, **Please choose your currency** with ₹ first for buyers billed in India; after the INR gateway refuses a card from abroad, **Switch to your region's currency**. With no popup, a line above Pay says the payment didn't go through. See [Checkout](./checkout.md#pay-and-the-return).
- **Review.** An answer that doesn't add up (another amount or currency, a paid return with no record yet) changes nothing: the attempt keeps its state, the order shows **Payment to check** under Needs attention, and the enquiry keeps running, since a CCAvenue return can arrive before its status record.
- **The sweep.** Every minute the API asks again about pending attempts (2, 5, 10, 15, 30 and 60 minutes after Pay, then hourly for two days) and lets go of holds whose 15 minutes ran out, after one last enquiry.

## The shop checkout quote

For a signed-in shopper's own cart the quote returns the shipping line with its reason, the optional **Address in India** step when both addresses are abroad on the export-off path, coupons, a quiet "Pay in ₹ instead" note for buyers billed in India paying in another currency, the currency picker with the buyer's own currency first while the INR gateway doesn't take cards issued abroad (an order setting), and the reason Pay stays off: an empty cart, a line problem, a piece that can't go to the delivery country, delivery abroad not offered, or no gateway for the currency.
