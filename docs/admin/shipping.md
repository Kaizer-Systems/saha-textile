---
title: Shipping screens
wide: true
description: Shipping Overview, Rule sets and the rule builder, Where rules apply, Couriers, and Orders sent abroad — how staff set up how shipping is charged.
status: implemented
audience: [beginner, frontend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/admin/src/app/features/shipping
    - apps/admin/src/app/core/shipping
    - apps/api/src/shipping
    - packages/core-domain/src/shipping
    - packages/contracts/src/shipping-rules.ts
    - packages/contracts/src/rule-builder.ts
    - packages/core-domain/src/rule-builder
    - apps/api/src/common/coded-refusal.ts
---

# Shipping screens

Shipping is set up under five pages in the Shipping menu. How the engine prices a cart is described in [Shipping rule sets](../business-flows/shipping-rules). Every page reads `/admin/shipping`; reading needs `shipping.index`, and each change needs `shipping.create`, `shipping.edit` or `shipping.destroy`. When the Overview or a rule set can't be read, the page shows an amber line with **Try again**; the builder says when nobody has the rule set of its address.

## Overview

Shows how each zone is priced: domestic (delivery inside the home country) and international. It also holds the shop-wide settings:

- the home country, shown read only (the API refuses another one, `home_country_fixed`), which also decides whether a parcel counts as delivered abroad for a return, and the place of supply for GST;
- what happens when one cart's lines fall under different rule sets (add their charges up, or take only the highest);
- the shop-wide default charges, used when neither a product nor any of its categories sets one.

Each zone card names its rule set, the rule set's short description and its active version.

The **Checks** card names each gap before a shopper meets it: a zone with no rule set, a rule set in draft, all default charges at ₹0, or an exception pointing at a missing rule set. It also counts the categories and products with their own rules, and the live products with no weight or box on themselves or their categories. That count is a warning while no rule set in use reads weight, and an error once one does or a courier is chosen.

The **Try any cart** card opens the cart tester. It prices a cart of real products the way checkout will: the **Free Shipping** switch, exceptions, each zone's site-wide rule set and its active version. Each line says which rule set, switch or exception decided it. It calls `POST /admin/shipping/try-cart`.

## Rule sets and the rule builder

The list shows every rule set, the shop's own first by name and then the pre-made ones, with where each is used and its status: Active with its version, Not used, or Draft. Pre-made rule sets open read only and offer **Make a copy**. A rule set that is used anywhere can't be deleted. One that is picked for a zone or an exception at the same moment as its deletion either stays, or that save is refused with `rule_set_not_active`.

**New rule set** (`/shipping/rule-sets/new`, `shipping.create`) asks for a name and what it is for (domestic, international or both). It then starts blank or from a copy of a pre-made rule set.

The builder edits one rule set:

- **Steps** are loops: for each line, for the whole cart, or for each unit. Each loop over lines or units is followed by its own box, **Combine the lines** or **Combine the units**: add up, highest only, or lowest only. Steps are dragged by their handle, duplicated or deleted.
- Inside a step, **Add a block inside** offers decisions (_If … otherwise_, _Choose by value_ bands) and results (an amount, the product's own charge, first and further units, a percentage, free, can't ship, a courier quote). Conditions join with AND or OR, and groups can sit inside groups. Each condition offers only the operators and values that suit its fact.
- **Adjust the total** adds a minimum, a maximum, rounding up, or free above a cart value.
- **Undo** and **Redo** step through every change of the blocks.
- The checks run as the blocks change. Each problem is listed in plain words and its block is outlined. **Save and make active** stays off until none is left; **Save as draft** keeps unfinished work.
- **Try it** builds a cart from real products, sent to a saved destination (or another address) for a shopper paying in a chosen currency. It prices the blocks on the server. Each line shows its MRP, price and whether it is discounted, the charge it used and the category that charge came from, or its unit numbers when the whole cart is counted, or its weight and box when the blocks read weight. The box under the lines explains the result in a sentence. A product with options and none chosen is priced with its first option a shopper can buy. One that needs more than an option (a set's pieces, a size for each, a free item, measurements) can't be tried here, nor one without a price; the box says so, and to use another product. **Save as a test cart** keeps the cart under a name.
- **Saved test carts** show the accepted amount beside what the blocks give now. When making a version active changes an amount, the change is listed and must be accepted. A cart that would stop pricing blocks activation.
- **In plain words** writes the rule set out as sentences from its blocks, in the admin's language.
- On a phone, rule sets open read only, with Try it and the plain words available.

The decision blocks, the condition groups, the walk through them and their checks are the shared rule builder (`packages/contracts/src/rule-builder.ts` and `packages/core-domain/src/rule-builder`), which the commission rules use as well; shipping adds its own facts, results and loops. The builder's block layout uses the `srb-` classes in `rule-builder.scss`. They use only the admin's colour tokens, so dark mode follows.

## Where rules apply

Chooses the rule set each zone uses site-wide. It also lists **exceptions**: a category (with or without its sub-categories) or a product, with a choice for each zone. The choices are the site-wide rule set, another active rule set, free, or can't ship to that zone. A change is saved only over the exception its pop-up was filled from (`expectedUpdatedAt`): if somebody else changed it meanwhile, theirs stays and the save is refused. An exception keeps the category or product it was made for; a request that names another one is refused (`exception_target_fixed`), and only **Include sub-categories** can change.

## Couriers

Lists the courier adapters (Shiprocket, Delhivery, Blue Dart, DHL Express). For each zone, **Price with** chooses a rule set or a courier quote; **If a quote fails** names the rule set used when a quote times out or errors; **On top of a quote** adds a percentage of the quote, then an amount. A courier can't be chosen until its adapter is connected.

## Orders sent abroad

Chooses the named path for orders delivered outside the home country. The paths are export off with the invoice to an address in India, standard export (not available to choose), or India only. The chosen path's card has the theme-coloured border. On every path, a delivery or billing address can only be in a country the shop offers: a country on [Countries we don't offer](./countries-not-offered.md) is left out of the lists and refused.

For the export-off path, three switches follow: **Ask for an Indian invoice address** at checkout when billing and delivery are both abroad (`abroadOptions.askForHomeAddress`); **Hold packing until it is complete** (`abroadOptions.holdPackingUntilComplete`); and **Keep the billing address as entered**, which is always on. A table shows where the invoice goes in each of the four billing and delivery cases.

Standard export is the only path that turns export on (`exportOn` in `core-domain/shipping/export.ts`). The export screens show only on that path: Record payment's **From abroad** tab, the Shipped popup's **Export** block, an invoice's export details and the LUT on a GST registration. Saving standard export is refused (`BUILT_ABROAD_ORDER_POLICIES` leaves it out), so none of them shows. See [Money from abroad and export details](../business-flows/payment-and-order-lifecycle.md#money-from-abroad-and-export-details).

## Charges on categories and products

The category form has a **Shipping** section with three fields: the domestic charge per unit, the international first-unit charge and the international charge for each further unit. It also sets a default weight and box. An empty field follows the parent category, then the shop-wide default; a top-level category's empty fields say they follow the shop default. The **Shipping rules for this category** row shows the category's own exception per zone, or "Same as site-wide · Add an exception". Under it, "Used by N products: X inherit these values, Y set their own" counts the products whose main category is this one or one beneath it (`GET /admin/shipping/category-usage/:id`).

The product form's **Shipping & Tax** tab shows each charge with a "use the category's value" switch and the value it follows: the nearest category that sets one (named), else the shop default. Turning a switch off sets the product's own amount, starting from that value. The product and category forms read the shipping set-up only for someone who holds `shipping.index`; anyone else edits the form without the followed values. The **Free Shipping** switch ships the product free in both zones, whatever the rule sets say. **Weight and box** shows the weight (the same field as the Inventory tab) and the box on one row with the volumetric and chargeable weight beside it. **Shipping rules** names the exception that decides each zone for the product (its own, its main category's, or a parent's), or says it follows its main category. Rule sets read these values through "the product's own charge".

## Refusals

A refused save names its reason in the page's own words. The reason travels as `issues[0].code` (the envelope's `code` is only the transport outcome), built with `codedRefusal` in `apps/api/src/common/coded-refusal.ts`: `stale_revision` (409, someone else saved first; nothing is overwritten. `staleSaveRefusal` adds `params.changedBy` (the admin's name), `params.changedAt` and `params.changedByYou`, and the toast says "Manager saved this first, at 01:02" or "You saved this in another tab at 01:02"; the filter passes only short strings and numbers in `params`), `rule_set_in_use`, `home_country_fixed` and `exception_target_fixed` (409), `premade_locked` (403), `unknown_category`, `rule_set_not_found` and `exception_not_found` (404), and the 400 codes such as `unknown_product`, `unknown_variant` and `courier_not_connected`. The admin reads them with `refusalCodes` and `shippingProblemKey` (`ship_err_<code>`); these saves are marked `QUIET_ERRORS`, so the global error toast doesn't add a second notice. A refused CSRF token (another tab signed in again) is recovered once by the auth interceptor and is never toasted; only the replay's own failure is (`CSRF_REPLAY`).
