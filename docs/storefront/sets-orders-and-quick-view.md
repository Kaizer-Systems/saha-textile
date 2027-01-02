---
title: Sets, My orders and quick view
wide: true
description: How the shop shows sets on cards, in the cart and in orders, how a shopper's own orders read on phones and laptops, and how the quick view reuses the product page.
status: implemented
audience: [beginner, frontend]
last_verified: '2027-01-02'
source_of_truth:
    - packages/contracts/src/catalog-read.ts
    - packages/contracts/src/shop-orders.ts
    - apps/api/src/catalog/catalog-public.service.ts
    - apps/api/src/orders/shop-order-view.ts
    - apps/storefront/src/app/shared/ui/product-box/product-box-horizontal
    - apps/storefront/src/app/shared/ui/modal/quick-view
    - apps/storefront/src/app/features/account/orders
    - apps/storefront/src/app/features/account/orders/order-parcels.ts
    - apps/storefront/src/app/shared/ui/order-progress
    - apps/storefront/src/app/shared/ui/thumb-stack
---

# Sets, My orders and quick view

A set is a product made of several pieces sold together. This page describes how the shop shows a set on a card, in the cart and in an order, how the quick view opens a product from its card, and how a shopper reads their own orders under `/account/order`. The set's own page is described in [Product page](./product-page.md#set-pages).

## Set cards

A set's card (`CatalogCard.set = { pieces, choose }`, filled by `setCard()` in the API from the set's page model) shows:

- a chip: **Set of N** for a fixed set, **Choose your set** when the shopper must choose (a choice level, a size to pick, or a free item to choose);
- a fixed set's price with its pieces bought separately struck through; a set with choices shows **From** its lowest full combination;
- **Add** for a fixed set, which adds it straight to the cart with an empty choice (the pricing engine takes every piece of a fixed level), and **Choose** otherwise, which opens the product configuration pop-up with the set block;
- SOLD OUT when the set's own stock (enough of every piece) is gone.

## Quick view

The card's eye (the hover bar on laptops and tablets, the corner buttons on phones) opens `QuickView`, loaded on first use. It reads the product with the product page's own query and draws the page's own parts: `app-product-gallery` (thumbnails, phone dots, zoom) and `app-buy-box` (every option, a set's rows, free items, Add to Cart and Buy Now), plus **View full details**.

- Laptops and tablets: gallery and buy box side by side.
- Phones: a centred pop-up 32 px from the top and bottom; its content scrolls inside while the page behind stays still.

Its rules are keyed on the modal's window class `st-quick-view`, so they load with the quick view and touch nothing else.

## A set in the cart and in orders

A set is one cart line with its children (`CartViewLine.children`): pieces at their share of the set price, free items at ₹0 under their piece, extras at their own price. Checkout turns it into an order line for the set (no amount, no stock) with child lines (`role` piece, free or extra, `parentLineId`). The cart, the header cart, order emails and the admin order page draw the same tree.

## My orders (`/account/order`)

`GET /orders/mine` answers with the shopper's own orders only (`ShopOrderSummary`: number, date, status and when it began, total, counts of sets, products, pieces and free items, up to four pictures). Its dates, like those on an order's own page, are days in India, whatever zone the shopper's device is set to.

- **Phones and tablets:** each order is a card (`OrderCard`): number and date, the pictures fanned out beside the first item's name and "+ N more", chips for sets, pieces and free items, the status pill with "since" or "on" its date, a five-step progress bar (`OrderProgress`) and the total. The whole card opens the order. Tablets show two per row.
- **Laptops:** the table, with the picture stack (`ThumbStack`) in the Items column and the progress bar under the status.
- **An unpaid order that a newer one replaced** reads "Replaced by" with the newer order's number under its **Cancelled** pill (`replacedByOrder`), on cards and in the table; its own page says the newer order took its place, or that we made the order again in ₹ when staff [switched it to rupees](/admin/orders-list-and-order-page#switch-an-order-to-rupees). See [A changed checkout takes the first order's place](/business-flows/checkout#a-changed-checkout-takes-the-first-orders-place).

## One order (`/account/order/details/:number`)

`GET /orders/mine/:number` (`ShopOrderView`) answers only for the shopper's own order, else 404. The page keeps the status steps across the top; an order that was cancelled, or none of whose parcels reached the shopper, ends them with a box that says **Cancelled** or **Not delivered**. Then:

- a row of facts: when placed, how many items, the pieces in the parcel, free items;
- on phones and tablets, each item as a card (`OrderLines`): picture, name, choices as chips, unit price × quantity and line total; a set's pieces (numbered on their pictures), their free items and its extras hang beneath on a rail; on phones a child's price sits under its name; on laptops the table with the same tree;
- cloth in metres beside its price for one metre, "₹160.00 × 2.3 m" (`ShopOrderLine.soldBy`; the quantities stay in tenths). The order's counts of pieces and free items take a cut of cloth as one; a split order's parcel counts still count its tenths. An order placed before order lines kept how they were sold shows the bare number;
- the summary with free items at ₹0, the coupon, shipping, the total, and "You saved ₹X on this order" (sets against their pieces bought separately, free items' printed prices and the coupon). An order in rupees whose total was rounded to the rupee shows a **Round off** row after Shipping (`roundOff` on the read, the order money rule's figure); without paise there is no row, and an order paid in another currency never has one. An order that used no coupon shows no coupon row, even when its amounts, each converted on its own, come to a cent more than its converted total;
- delivery with icons and a phone number to tap;
- for an order bought as a business, its name and its GSTIN or foreign tax ID (**Business**, **Tax ID**).

### Parcels

An order can go in more than one parcel. When several parcels have left, or pieces still wait for one, the page says
"We're sending your order in N parcels" and shows one block per parcel: **Parcel N of M**, the courier, the tracking
number with a **Track** link, and the parcel's own three steps (shipped, out for delivery, delivered). Pieces still at
the shop sit in a block that reads **Being packed**. A parcel that came back to us, or that the courier lost or damaged,
ends its steps with a box that says so and shows that day. A piece that couldn't be sent is in no parcel and waits for none. Each line says which parcel holds its pieces, and the orders
list shows "N of M items shipped" for a split order.

### Money still due

A split order can carry extra delivery for a later parcel. The Summary then adds an **Extra delivery, parcel N** row
and shows **Paid** and **Still to pay**, with a sentence that says why. While a payment request is open, the sentence
adds that the link went by email and SMS, or by email alone for a £ or $ link, and a **Pay** button (for example
**Pay ₹150**) opens the request's pay page (see [Routing and rendering](./routing-and-rendering.md#pay-links)).

An order that was never paid and was cancelled shows **Cancelled because it wasn’t paid. Nothing was taken from your card or bank.**

### Gift cards on an order

The Summary lists what the gift card balance paid and from which cards (`giftCardPaid`: "Gift card balance · cards ending 7Q4R ₹750"), and what a refund gave back to the balance with the day it is usable until (`giftCardBack`). The gift cards bought on the order are listed in a block of their own (`giftCards`). See [Gift cards](../business-flows/gift-cards.md#on-the-shop).

### Pieces that couldn't be sent, and the tax invoices

The page accounts for every piece and every rupee of the order:

- A line with pieces that couldn't be sent is drawn as two rows (two cards on phones and tablets): the pieces being sent, and the pieces that couldn't be, with the total crossed out, "1 of 3 couldn't be sent: damaged" and, when the shopper chose another item with the money, "Replaced by order ST-… at your choice" linking to that order. The rows come from the server (`lines[].trail`); `order-trail.ts` only lays them out.
- The facts line says "2 items · 4 pieces" and the parcel chip counts only the pieces being sent.
- The Summary adds a "Couldn't be sent" row and, once the invoice is made, ends on "On your invoice" (in rupees, as a tax invoice always is).
- A card under Delivery lists every tax invoice in force with a Download link (`GET /orders/mine/:number/invoices/:invoiceId/pdf`, read with the session and saved as a file). It is headed "Tax invoices"; an order from two shops says why it has two. When pieces couldn't be sent it is headed "Your money" and first says what was paid, what the invoice is, and where the rest went (`notSent`): to another of the shopper's orders, to their wallet, refunded, or still held for them.

## Limitations

- The status steps panel scrolls sideways on narrow phones.
