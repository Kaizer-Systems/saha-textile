---
title: Shipping rule sets
wide: true
description: How shipping is priced by rule sets built in the admin rule builder, which rule set applies to each line, and how the invoice address and payment gateway are chosen.
status: scaffolded
audience: [beginner, backend, frontend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - packages/contracts/src/shipping-rules.ts
    - packages/core-domain/src/shipping
    - packages/contracts/src/rule-builder.ts
    - packages/core-domain/src/rule-builder
    - packages/core-domain/test/shipping-engine.test.ts
    - apps/api/src/shipping/admin-shipping.controller.ts
    - apps/api/src/shipping/shipping-admin.service.ts
    - apps/api/src/shipping/shipping-snapshot.service.ts
    - packages/adapters-db-mongo/src/migrations/shipping-premade.ts
---

# Shipping rule sets

Shipping is priced by **rule sets**. A rule set is a short list of blocks built in the admin's rule builder: a loop, a decision tree inside it, and the result each branch ends in. Every way of charging shipping is a rule set, including the shop's own rules; none is written as code. The same engine prices the admin's _Try it_ panel and the checkout, on the server, so what staff test is what shoppers pay.

All amounts in a rule set are rupees. A shopper paying in another currency sees the converted figure.

## The blocks

| Block         | Choices                                                                                                                                                                                     |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Loop (a step) | For each line in the cart · For the whole cart · For each unit                                                                                                                              |
| Decision      | If … otherwise, with conditions joined by AND or OR and groups inside groups · Choose by value (bands, for example weight or subtotal)                                                      |
| Result        | An amount (once, per unit, per started kg) · A percentage of the line or the cart · The product's own charge · First and further units · Free · Can't ship (with a message) · Courier quote |
| Combine       | For line and unit loops: add up, highest only, or lowest only                                                                                                                               |
| Adjust        | Minimum, maximum, round up to the nearest amount, free above a cart subtotal; applied in order after every step is added up                                                                 |

Conditions read line facts (discounted, quantity, selling price, MRP, discount %, on a sale event, category, main category, product, sold by, made to order, chargeable weight, the product's three charges), cart facts (subtotal, units, lines, chargeable weight, has a made-to-order piece), delivery facts (country, state, PIN code, domestic or international) and shopper facts (signed in, customer group, first order). Line facts need a line or unit loop. Cart facts always describe the whole cart.

**Discounted** means the selling price is below MRP, as set on the product or lowered by an active sale event. Coupons are applied after shipping and never change it. A length of fabric counts as one unit.

The blocks around a rule set's own fields and results (a condition, an AND or OR group, If … otherwise, Choose by value with its bands, and the result a branch ends in) are one shared builder: their shapes are in `packages/contracts/src/rule-builder.ts`, and the walk, the condition tests and the structural checks in `packages/core-domain/src/rule-builder`. Shipping brings its own facts and results to it; the commission rules use the same blocks.

## Which rule set prices a line

The delivery address decides the zone: in the home country it is domestic, anywhere else international. The currency never changes the zone. The same home country, a shipping setting, decides elsewhere whether an address is abroad: core `countryAbroad` for returns and invoice addresses, and `placeOfSupplyCode` for the GST place of supply. An address with no country counts as being at home.

Each line then goes, in this order, to:

1. the product's **Free shipping** switch, which ships it free in both zones;
2. an exception on the product;
3. an exception on its main category;
4. an exception on a parent of the main category, nearest first, when that exception includes sub-categories;
5. the zone's site-wide choice: a rule set, or a courier quote with a rule set to fall back on.

An exception can use another rule set, ship free, refuse the zone, or leave the zone's site-wide choice in place. When one cart's lines fall under different rule sets, each rule set prices its own lines and the totals are added up; a setting can charge only the highest instead.

A category that a rule set or an exception names can't be deleted: see [the catalogue's setup](../admin/catalogue-setup.md).

## Charges on categories and products

A rule set's "product's own charge" reads three values: the domestic charge per unit, the international first-unit charge and the international further-unit charge. Each comes from the product if it sets one, else its main category, else the main category's parents, nearest first, else the shop-wide default. Weight and box size follow the same chain. Chargeable weight is the larger of the actual weight and the volumetric weight (length × width × height ÷ 5,000).

## When a cart can't be priced

Shipping is never silently ₹0. Checkout stops with a message, and staff are told, when:

- the zone has no rule set;
- a rule set it needs is missing or has no active version;
- a branch the cart reaches has no result;
- a line can't be shipped to the delivery country.

Before a rule set can be made active, `validateShippingRuleSet` names every block that would cause one of these, together with conditions that can never hold, bands with gaps or overlaps, and line facts used outside a line loop. The shared builder also asks for an Otherwise under bands on a fact that can be missing; every value a shipping band reads is always there, so it asks for none here. A draft with mistakes can still be saved.

## Versions

Making a rule set active stores a new version that never changes afterwards. Open carts are priced again at checkout. A placed order records the rule set, the version, the amount and the step-by-step explanation that priced it. Saved test carts must still give their accepted amounts before a new version goes live; a changed amount is accepted on purpose.

## Orders delivered abroad

The shop runs one named path, chosen in settings:

| Path                                       | Invoice address                                                                                                                                                                                                                                            |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Export off, invoice to an address in India | Billing address in India, else delivery address in India, else the optional address in India given at checkout or added by staff. Without a complete one (name, street, city, state, 6-digit PIN code), the order is marked for staff and can't be packed. |
| Standard export                            | Reserved for businesses that export; it cannot be chosen. The parts that follow it (money from abroad, a parcel's shipping bill, the export invoice) show only while it is the path (`exportOn`).                                                          |
| India only                                 | Delivery outside the home country is refused.                                                                                                                                                                                                              |

The checkout step for the address in India asks only for an address; it does not explain how the address is used.

## Payment gateway and foreign amounts

The currency decides the gateway: rupees go to the one INR gateway the admin has made active, every other currency goes to PayPal. Shoppers never choose or see a gateway. A foreign amount is the rupee amount converted at the active rate plus one flat PayPal markup on the whole payment, shipping included.

## Storage

| Collection                | Holds                                                                                                                                            |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `shippingRuleSets`        | Each rule set's working copy, saved test carts, active version number, and whether it is pre-made (locked) or the shop's own                     |
| `shippingRuleSetVersions` | Every version made active, never changed afterwards, with the test-cart changes accepted when it went live                                       |
| `shippingExceptions`      | Category and product exceptions, per zone                                                                                                        |
| `shippingProviderConfigs` | One document: home country, how each zone is priced, how mixed rule sets combine, shop-wide default charges, and the path for orders sent abroad |

Every save names the revision it started from (an exception: when it was last saved), so a second admin's save over newer work is refused rather than overwriting it. Stored bodies are parsed with the contracts on every read. The release step `0008-shipping-premade-rule-sets` writes the seven pre-made rule sets once: Add up per unit, Highest charge only, First and further units, Free above an amount, Weight bands, Flat per order, and Courier quote. Zone settings are not seeded; until a shop sets them, checkout reports that shipping isn't set up. A new shop's path for orders sent abroad is India only.

## Admin API

The admin reads and writes rule sets under `/admin/shipping` (see the [route inventory](../api/route-inventory#admin-shipping-routes)). Reading and _Try it_ need `shipping.index`; adding needs `shipping.create`; saving, making active and the zone settings need `shipping.edit`; deleting needs `shipping.destroy`. Every write is audited.

_Try it_ and saved test carts price real products through one snapshot builder: the live price after any sale event, MRP, the price before add-ons, the main category and its parents, the resolved charges, and the chargeable weight (for fabric by the metre, the weight per metre times the length cut). Making a rule set active runs the checks in every shop language, then every saved test cart; an amount that would change is returned by name and must be accepted with that exact amount. A test cart that would stop pricing (can't ship, no result, or a courier quote) blocks activation until it is changed or removed.

Zone settings refuse a courier until one is connected, a path for orders sent abroad that is not available, and a rule set that is not active or is made for the other zone.
