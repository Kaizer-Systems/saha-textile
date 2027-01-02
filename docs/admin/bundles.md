---
title: Bundles and orders with sets
wide: true
description: How a set is built in the bundle builder, priced by a price method and its own rules, stocked from its pieces, sold through the shop and staff orders as a tree, and packed piece by piece.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - packages/contracts/src/product-bundle.ts
    - packages/contracts/src/bundle-admin.ts
    - packages/core-domain/src/bundle
    - packages/core-domain/src/catalog/cart-bundle.ts
    - packages/core-domain/src/orders/pack-list.ts
    - apps/api/src/catalog/bundles
    - apps/api/src/orders/order-tree.ts
    - apps/admin/src/app/features/product/bundles
    - apps/admin/src/app/features/order/create-order
    - apps/admin/src/app/features/order/details
    - packages/contracts/src/free-with.ts
    - apps/admin/src/app/features/product/form-product
---

# Bundles and orders with sets

Sets are built on Products › Bundles (`/product/bundles`) and priced with the methods of Products › Bundle price methods. A **set** is a product of type `bundle`. It holds no stock and no HSN of its own: its levels name the products it is made of, and everything — price, stock, tax — is worked out from those pieces.

## The model

- **Levels:** each level takes N of its items (`take`); one item means a fixed piece, more means the shopper chooses. A level is filled from listed items or from a category (with a limit). Each item has a quantity (tenths of a metre for fabric), a pinned size or "shopper chooses", and its **Price in this set**.
- **Extras:** optional pieces at their own price or free.
- **Pricing:** a price method from **Products › Bundle price methods** (database records made in the method builder; five are seeded) plus the set's own If/Then rules, how they combine, and rounding. Core `quoteBundle` prices every choice the same way in the admin preview, the shop and checkout.
- **Stock:** `setsPossible` is worked out from the pieces' stock, kept on the set, and refreshed on every stock move. Whatever moves a piece's stock (an order, a purchase or a return, a transfer, a count, an adjustment, opening stock) asks for it in its own transaction, on the search change queue, and so do the product form, Go Live, Take off shop, Discontinue and the set's own save, because a piece's price or status, or the set's make-up, changes what it can make. The worker works out every set the piece is in, sets with a level filled from the piece's category included, within its next pass (every 30 seconds). A piece that leaves a category has the sets filled from that category worked out as well, also one saved while the piece was leaving. The figure is saved against the set's `stockRevision`, so an older one never replaces a newer one.

## The Bundles list and the builder

Products › Bundles lists each set with its levels, set price and sets possible. The builder (`/product/bundle/:id`) opens with `product.edit`, as its Save and its preview read ask; Go live shows only with `product.publish`. A bundle price method (`/product/bundle-price-methods/:id`) opens to read with `product.index`, and its Save, Add and Delete show only with `product.edit` and `product.price` together. The builder has tabs Build, Price rules, Details (categories, tags, description, sale window), Photos (the pieces' photos and an optional styled photo), SEO, FAQ's and Status, with a live shop preview beside it. The sale window is two whole days in India, picked in the calendar: from today on, the last not before the first, and the set sells to midnight at its end. Days already saved may stay. Checks before Go Live include a warning when a piece's share of the set price falls under a different GST rate than its own price (a ready-made garment's price band). The rates come from the installed GST rate list RS-HSN-RATES, looked up by the piece's HSN on the day of the check; the code holds no band or rate.

Reading needs `product.index` and saving a set needs `product.edit`. A save that changes the set's pricing also needs `product.price`, and is refused with `product_price_not_allowed` without it. Creating, changing and deleting a bundle price method need both `product.edit` and `product.price`. A method that prices a set can't be deleted (`price_method_in_use`, with the count). When a set is saved with it at the same moment, either the method stays or the set's save is refused with `picked_price_method_not_found`.

Every change works the set out again (`POST …/bundle/draft`) for the preview, the prices and the checks; a set that is still half made is not refused aloud there. A level's two number boxes, how many the shopper takes and how many products a category fills it with, turn red with the reason as soon as a number is typed that the save would refuse. The save itself refuses with a code that the admin says in the reader's language (`prod_problem_<code>`): `bundle_method_needed` (no price method is switched on), `bundle_take_range`, `bundle_takes_too_many`, `bundle_category_needed`, `bundle_category_limit` and `bundle_extra_is_a_piece`. The limits are `BUNDLE_TAKE_MAX` and `BUNDLE_CATEGORY_MAX` in the contracts, and the words and the boxes read them from there. The set's texts, categories and SEO are saved apart from its pieces, and that save refuses a category that was deleted meanwhile (`product_category_missing`).

## Free with this product

Any product, set or not, can carry free items: **Products › Edit › Setup › Free with this product** picks them with the same search multi-select as Cross Sell, hidden products included (`Product.freeWith`, contracts `free-with.ts`). A table under the picker sets each item's **Quantity** (1–20) and **Size or colour**: one fixed size, or "Shopper chooses" when the product has sizes. One item is "Always gets it" or "May take it"; two or more open a box for all of them or a choice (exactly, up to, or between, and whether choosing is required). The shop shows them as ticked rows or picture tiles, the cart lists them at ₹0 under their product with the pinned size, and Add to cart waits for a required choice.

## Shares

A set's price is split over its pieces in proportion to their Price in this set (`splitShares`); the shares add up to the set price. Each piece is sold, taxed and refunded at its share. On an order in another currency the shares are converted one by one, and the cent or two this leaves over goes on the dearest piece, so they add up to the set's converted price (`childrenPaid`). A coupon on a set is spread over its paying pieces.

## Orders as a tree

Checkout and staff orders expand a set into one order line for the set (`role: bundle`, no amount, no stock) and child lines (`piece`, `free`, `extra`) with `parentLineId`. Stock is held and sold per piece; shipping weighs the set by its pieces (`order-tree.ts`). A piece that is cloth keeps its price for one metre, as cloth sold on its own does. A sale event that set the price is named on the set's line and on its pieces ([What an order keeps of the sale](../business-flows/events.md#what-an-order-keeps-of-the-sale)). The admin order page shows the tree with Set, Free and Extra chips.

On **Orders › Create order**, a set's card shows "N sets possible" and **Configure**, which opens a pop-up to pick each level's pieces, sizes and extras and shows the set price before **Add to order**. The cart lists the set's pieces beneath it. An order made at a location counts the pieces' free stock in every location; the shop counts only the stock offered on the website.

## Packing

A set's own order line is not a physical piece. Its pieces, their free items and its extras are, as are products and their free items: `packLines` in core `orders/pack-list.ts` lays an order out flat this way.

The order page checks each piece on the order's stock-out notes, one note per place the order goes from; see [Order fulfilment](../business-flows/order-fulfilment.md#step-2-the-stock-out-note). An order is Packed only by its stock-out notes' tax invoices; while the Tax invoices feature is off, Packed waits for the switch ([Order fulfilment](../business-flows/order-fulfilment.md#while-tax-invoices-are-switched-off)). The API still keeps the older Pack list route, `PUT /admin/orders/:id/pack-ticks` (`order.check`), which ticks or unticks one piece of a Placed or Processing order and answers `pack_closed` for an order in any other status and `pack_on_note` while tax invoices are on. No screen calls it.

The packing slip (`GET /admin/orders/:id/packing-slip`, `order.index`) prints every piece flat with a tick box and where it came from, without prices, on its document format; see [Document formats](./document-formats.md).
