---
title: Coupons
wide: true
description: The Coupons list, the six-tab coupon builder with its Check it preview, who may use a coupon, how coupons combine, and the API behind them.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/admin/src/app/features/coupon
    - apps/admin/src/app/core/coupons/coupons.gateway.ts
    - apps/api/src/orders-setup/orders-setup.controller.ts
    - apps/api/src/orders-setup/coupons.service.ts
    - apps/api/src/admin-orders/admin-orders.controller.ts
    - packages/contracts/src/coupon.ts
    - packages/core-domain/src/orders/coupon-engine.ts
    - packages/core-domain/src/orders/coupon-use.ts
    - packages/adapters-db-mongo/src/collection-names.ts
---

# Coupons

**Coupons** (`/coupon`) in the sidebar is where staff make the discount codes shoppers type at checkout and staff apply on admin orders. How the coupon engine prices a cart is described in [Checkout](/business-flows/checkout); how zones treat coupons is in [Admin ordering, zones and payments](/business-flows/admin-ordering-and-zones). This page covers the screens and the API, for staff who make coupons and for developers who change them.

## What a coupon does

A coupon has a **code**, a **kind** and rules for what it covers and who may use it.

| Kind           | Label             | Effect                                                                                                                              |
| -------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `percentOff`   | **% off**         | A percentage (above 0 and up to 100) off each eligible piece and its stitching or add-ons. An optional cap per order (**At most**). |
| `amountOff`    | **₹ off**         | A whole number of rupees, shared across the eligible pieces.                                                                        |
| `freeDelivery` | **Free delivery** | Changes only the delivery charge.                                                                                                   |

A discount never touches the delivery charge, and never takes a piece below ₹0. Several rules shape what counts as eligible:

- **Pieces already on sale** are left out unless the coupon includes them (**Include pieces already on sale**).
- **Categories** cover the products filed in them, and those filed in a category under them while **Include sub-categories** is ticked. Unticked, a product counts only when one of its own categories is picked. A set counts by the categories the set itself is filed in.
- **Sets (bundles)** take the coupon like any product, shared over their pieces, unless **Sets (bundles)** is off.
- Lines priced by a business zone take the coupon only when **Usable on zone prices** is on. It is off by default.
- **Minimum order** is counted on the eligible pieces, before delivery.
- Sale prices from Events never stack with each other (the lowest wins); coupons then follow.

An order carries one coupon, unless every coupon applied to it is set to combine. When coupons combine, they run in a fixed order: percentage coupons, then ₹ off, then free delivery, each on what is left of the line.

## The list

The list needs `coupon.index`. It has filter buttons with counts (**All**, **On**, **Off**, **Ended**) and a search box for a code or title. The columns are **Code** (with the title under it), **Gives**, **Applies to**, **Combines**, **Used / limit**, **Valid** and **Status**. A coupon past its end date reads **Ended** and its switch is locked. The welcome coupon for newsletter guests wears a **Welcome coupon** label under its title.

- **Add Coupon** (`coupon.create`) opens the builder.
- The status switch (`coupon.edit`) turns one coupon on or off.
- The row actions are **Edit the coupon** (`coupon.edit`) and **Make a copy to edit** (`coupon.create`), which opens the builder with every field copied but the code and the two dates, and the coupon off. The copy has no dates, so it doesn't end with the old coupon.
- Ticking rows offers **Turn on** and **Turn off** (`coupon.edit`) and the table's delete (`coupon.destroy`) for every ticked coupon, across pages. A coupon used on an order is never deleted: it is switched off instead, and a note names the refused codes (**Not changed: … A coupon used on orders is switched off, never deleted.**).

## The builder

`/coupon/create` and `/coupon/edit/:id` hold one form in six tabs.

| Tab                  | Holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **General**          | **Code** (letters, digits and hyphens, 3 to 24, saved in capitals; shoppers type it at checkout), **Title** (staff only) and **Welcome coupon for newsletter guests** (see below).                                                                                                                                                                                                                                                                                      |
| **Discount**         | **% off**, **₹ off** or **Free delivery**, **Amount**, and **At most** (the cap, percentage coupons only).                                                                                                                                                                                                                                                                                                                                                              |
| **Items**            | **Which items**: **Whole order**, **Categories** (with **Include sub-categories**), **Tags** (every product with one of the picked [tags](./catalogue-setup.md#tags), as they are on the day of the order) or **Products**; **Leave out** (products never discounted); **Pieces already on sale**; **Sets (bundles)**; **Minimum order**.                                                                                                                               |
| **Who can use it**   | **Everyone**, **First order only**, **Chosen customers** or **Chosen businesses**. **Only for customers who get our offers by** **Email** / **SMS** (see below). **Where**: **Shop checkout (the shopper types the code)** and **Admin orders (staff apply it)**; at least one must be on.                                                                                                                                                                              |
| **Dates and limits** | **Valid**: the first and the last day in one box, with **Starts at** and **Ends at** beside it. From now on, the end after the start, no further ahead than the planning horizon of Settings › Date rules. An end of 11:59 pm counts to midnight. A date already saved stays as it is, so a running coupon can be edited, and switched off and on, without a new start. **Uses per customer** (default 1; empty is unlimited) and **Uses in all** (empty is unlimited). |
| **Combining**        | **Combines with other coupons**, **Usable on zone prices**, and a read-only note on **Order of use**: percentage coupons first, then ₹ off, then free delivery.                                                                                                                                                                                                                                                                                                         |

A coupon made with **Add Coupon** starts as a 10% off, whole-order coupon with sale pieces and zone prices left out, for everyone, on both channels, once per customer, not combining and switched off.

**Check it** reads the coupon back in plain words (what it gives, what is eligible, who and where, how often, and which switched-on coupons it can and can't be used with). It also tries the unsaved coupon on a cart of up to 20 real products with quantities and delivery, and says line by line what it takes off and why: **Gets the discount**, **On sale: sale pieces are left out**, **Not in what the coupon covers**, **Left out on purpose**, **Nothing left to take off**, **Zone price: the coupon isn't usable on zone prices** or **A set: this coupon leaves sets out**. The trial calls `POST /admin/coupons/try`.

**Welcome coupon for newsletter guests** marks the coupon a guest sees after confirming the newsletter, while it is on and inside its dates. One coupon holds the mark at a time. When the switch is turned on while another coupon holds the mark, an info note names that coupon and says this one takes its place on save. The other coupon keeps its own on/off switch, so codes already shown keep working. The save then says **Saved. WELCOME5 is now the welcome coupon.** When two staff save the mark at the same moment, one save is refused with `welcome_coupon_taken` and asks for a reload. **Check it** adds **Welcome coupon: shown to newsletter guests after they confirm**.

**Only for customers who get our offers by** **Email** / **SMS**: both empty (the default) is no limit. Ticked, the code works only for a signed-in customer whose offers switch for that channel is on, read when the code is applied and again when the order is placed; with both ticked, either one is enough. The choice is hidden and cleared for **Chosen businesses** (a business has no offer switches; the API refuses the pair with `offers_not_for_businesses`). **Check it** reads it as **Only for customers who get our offers by email** (or **by SMS**, or **by email or SMS**). The welcome coupon has **Email** ticked.

**Chosen customers** and **Chosen businesses** are found by typing a name, phone, email or GSTIN, and each one picked shows as a chip. A saved one that was deleted or disabled, or that stopped buying from the shop, keeps its chip, which says so, until someone takes it out. The names need `order.create`; without it the box is closed and the coupon keeps the ones it has.

Two buttons save: **Save as draft** keeps the coupon off, and **Save and switch on** turns it on. A coupon that has been used on orders keeps its usage count; its code stays unique across all coupons.

### When a use counts, and when it comes back

**Used / limit** counts one use for each order that has the coupon, from the moment the order is made, an order still waiting for payment included. A use comes back, to the coupon and to its buyer, when the whole order is cancelled before any parcel left, paid or not, and when a shop order's 15 minutes to pay run out. A shopper who goes back from the payment page, changes something and pays again keeps the coupon: the new order takes the use over and the first one is cancelled, unless a payment for it may be on its way. It never comes back for a return, for a parcel that came back or was lost, or when only a part of an order is cancelled. The steps are in [Checkout](/business-flows/checkout#when-a-coupons-use-is-taken-spent-and-given-back).

When the last use goes to another order while staff are on the admin checkout, **Place order** is refused (`coupon_used_up`), nothing is saved, the page says whose limit it was ("PUJA500 can't be used · all its uses are taken", or "this buyer has used it already") and prices the order again without the coupon.

### Why a coupon is refused at checkout

The engine returns one of these refusals, shown to the shopper or to staff as the reason a coupon can't be used (`CouponRefusal`): `unknown`, `off`, `notStarted`, `expired`, `wrongChannel`, `notForThisBuyer`, `firstOrderOnly`, `usedUpForCustomer`, `usedUp`, `needsOffers` (the customer's offers switch for a ticked channel is off; the shop says only "NEWS15 isn't valid for your account.", the admin order screen "only for customers who get our offers"), `belowMinimum`, `doesNotCombine`, `alreadyApplied` and `nothingEligible`. The admin order screen lists the coupons an order could use, each with what it would take off or its refusal, from `POST /admin/orders/checkout/coupons`.

## API

| Method and path                   | Permission       | Purpose                                                                                                                                                                                                   |
| --------------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/coupons`              | `coupon.index`   | List: `q`, `filter` (`all`, `on`, `off`, `expired`), `welcome=true` (only the coupon holding the welcome mark), `page`, `pageSize` (at most 100, default 15). The answer holds the counts of each filter. |
| `GET /admin/coupons/:id`          | `coupon.index`   | One coupon.                                                                                                                                                                                               |
| `POST /admin/coupons`             | `coupon.create`  | Create.                                                                                                                                                                                                   |
| `PUT /admin/coupons/:id`          | `coupon.edit`    | Save. The body must name the `revision` it was edited from.                                                                                                                                               |
| `POST /admin/coupons/:id/switch`  | `coupon.edit`    | Body `{ enabled }`.                                                                                                                                                                                       |
| `POST /admin/coupons/bulk-switch` | `coupon.edit`    | Body `{ action: 'turnOn' \| 'turnOff', ids }`, up to 500 ids.                                                                                                                                             |
| `POST /admin/coupons/bulk-delete` | `coupon.destroy` | Delete; a used coupon is switched off and listed as refused (`used_on_orders`).                                                                                                                           |
| `POST /admin/coupons/try`         | `coupon.index`   | Try an unsaved coupon on a real cart.                                                                                                                                                                     |

A save without a `revision` is refused (`revision_required`), as is one made on an older revision ("Someone else saved this coupon first"). A code already used by another coupon is refused with `coupon_code_taken` (`409`). One that names a category or a tag somebody has deleted meanwhile is refused with `picked_category_not_found` or `product_tag_missing`. Creating, saving, switching and bulk actions are audited (`coupon.create`, `coupon.update`, `coupon.turn_on`, `coupon.turn_off`, `coupon.bulk_*`).

Coupons live in `coupons` and each use in `couponUses` (`held` while its order waits for payment). The write contract is `CouponWrite` in `packages/contracts/src/coupon.ts`; it rejects a percentage outside 1 to 100, a non-whole rupee amount, a cap on anything but a percentage coupon, and an end date at or before the start. The engine is `packages/core-domain/src/orders/coupon-engine.ts`.

## Limitations

- The theme's demo coupon screens (`coupon.ts`, `create-coupon`, `edit-coupon`, `form-coupon`) sit in `apps/admin/src/app/features/coupon` and read `coupon.json`. No route reaches them.
