---
title: Discovery and product configuration
wide: true
description: Category, search, product-detail, semantic option, variant, add-on, bundle, pricing, and stock journey.
status: scaffolded
audience: [beginner, frontend, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/storefront/src/app/pages/collections
    - apps/storefront/src/app/pages/product/[slug].page.ts
    - apps/storefront/src/app/shared/ui/product-config
    - apps/api/src/catalog
    - packages/contracts/src/product.ts
    - packages/contracts/src/product-bundle.ts
    - packages/contracts/src/bundle-rules.ts
    - packages/contracts/src/product-relation.ts
    - packages/core-domain/src/bundle
    - packages/core-domain/src/catalog/go-live.ts
    - packages/core-domain/src/catalog/badges.ts
    - apps/api/src/catalog/bundles
    - apps/api/src/catalog/stock-alerts.controller.ts
---

# Discovery and product configuration

This journey starts with a customer need and ends with one valid, purchasable cart line. It covers discovery, product visibility, options, price, media and stock.

## Journey

```mermaid
sequenceDiagram
    actor Shopper
    participant SF as Storefront
    participant Search as SearchPort / catalogue API
    participant Catalog as Catalog domain
    participant Mongo as MongoDB source of truth

    Shopper->>SF: Browse category or search
    SF->>Search: Query + locale + currency + filters
    Search->>Mongo: Resolve live product identities/facts
    Search-->>SF: Items + configured facets + counts + SEO
    Shopper->>SF: Open product
    SF->>Catalog: Request product configuration
    Catalog-->>SF: Product + variants + option roles + availability
    Shopper->>SF: Select variant/add-ons/measurements
    SF->>Catalog: Validate purchasable configuration
    Catalog-->>SF: Validated line identity + computed display values
```

Category pages, cards, product pages and search read the catalogue API. The API holds the cart and prices it.

## Semantic option roles

An option's label, such as color, size, design, fabric or waist, does not decide its behaviour. Its semantic role on the product does.

```mermaid
flowchart TD
    Option["Product choice or characteristic"] --> SKU{"Changes SKU, stock, price row, image, identity, or purchasability?"}
    SKU -->|Yes| Variation["variation_axis"]
    SKU -->|No| Included{"Customizes an included sub-part or service?"}
    Included -->|Yes| AddOn["named_add_on"]
    Included -->|No| Inventory{"Consumes separate component inventory as a kit?"}
    Inventory -->|Yes| Bundle["bundle_component_option"]
    Inventory -->|No| Filter["filter_only / descriptive"]
```

| Role                      | Creates variant matrix? | Own stock and SKU?       | Catalogue facet?                                    |
| ------------------------- | ----------------------- | ------------------------ | --------------------------------------------------- |
| `variation_axis`          | Yes                     | Yes, through the variant | Yes, when a product also states it as a filter fact |
| `named_add_on`            | No                      | Service or add-on rules  | No                                                  |
| `bundle_component_option` | Separate composition    | Component inventory      | No                                                  |
| `filter_only`             | No                      | No                       | Yes                                                 |

## Saree and blouse example

A saree with an included blouse piece stays the base product. `Blouse Design` is a named add-on group:

- Default `No Design`.
- Optional design terms.
- Optional INR price change.
- Design-specific media where relevant.
- Measurement fields for stitched choices only.

A standalone blouse may use design as a variation axis, because the design identifies the SKU and stock row.

## Category listings

`GET /catalog/placements` returns one page of cards for a category path. Filters cover price, rating, category and attributes. Ticks within a facet combine with OR, and facets combine with AND. Facet counts are disjunctive: a facet's counts ignore that facet's own selection. Only the plain first page of a listing is marked indexable. The storefront drops malformed filter values from the address; the API rejects them with 400.

## Product badges

A card shows at most one promotional badge and one stock fact.

| Badge         | Qualifies when                                                                                                                                           |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sale          | A variant sells below its MRP                                                                                                                            |
| Featured      | An operator marks the product                                                                                                                            |
| Bestseller    | The weekly job ranks it in the top 8 by all-time units                                                                                                   |
| Trending      | The weekly job ranks it in the top 8 for the last 30 days, excluding bestsellers                                                                         |
| New           | Published in the last 30 days                                                                                                                            |
| Low stock     | Sellable units are at or below the threshold, default 2, for a product that has been restocked                                                           |
| Back in stock | Sold out, then buyable again in the last 14 days by any stock move except opening stock or an unpaid checkout hold ending; never a product's first stock |

An operator can pin or hide a badge, but a pin only chooses among badges that already qualify.

## Variant rules

Variant rows exist only for `variation_axis` groups. Named add-ons belong to the cart line and never appear on a variant.

- A product has one row per option combination, and every row selects the same axes.
- SKUs are unique across the catalogue.
- A product has at most one base variant, the `No Stitching` or `No Blouse` row.
- A variant may set its SKU, MRP, selling price, stock, images, shipping dimensions, barcode and HSN. An empty field inherits the product.
- Title, description and SEO stay on the product.
- A selling price cannot exceed the MRP, and a sale window cannot end before it starts.
- Every variant that is available needs a selling price above zero before the product goes live. A variant set to Not available is not sold and needs none.
- A product cannot go live without an HSN code: a variant's own, the product's, or its main category's. A code with no rate in the GST rate list is refused too, except in a company whose every active GSTIN is under composition. Saving a live product checks its prices and codes again ([HSN and GST](/admin/products#hsn-and-gst)).

A named add-on group must offer a base term, such as `No Design`, and default to it. **Base value** on the product form chooses it among the values the product offers; a save without one is refused with a sentence that names the option.

## Bundles (sets)

A set is a product of type `bundle`, built in the admin's bundle builder (`apps/api/src/catalog/bundles`). It resolves to separate order lines: each piece is stocked, invoiced and taxed as itself, at its share of the set price. The set carries no stock, HSN or tax of its own. A set can never contain another set, or itself.

`ProductBundle` holds:

| Field         | Holds                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `levels`      | Up to 12 levels. A level has a `code`, a label, `take` (how many the shopper takes), its items (a product, an optional pinned variant, a quantity and an optional `priceInSetINR`) or a category source (`limit` newest live products), and a `priceMode` (`difference`, `included` or `own`). A level that holds no more products than it takes is fixed; one that holds more is a choice. |
| `extras`      | Up to 20 optional extras outside the levels, ticked by the shopper. An extra cannot also be a piece. A price of 0 reads "Free".                                                                                                                                                                                                                                                             |
| `pricing`     | A price method (`methodId`), the numbers it asks for (`params`), the set's own rules, how rules combine (`first` or `all`), `capAtSeparately` and `roundTo` (`none`, `one`, `ten`).                                                                                                                                                                                                         |
| `saleWindow`  | An optional start and end; outside it the set cannot be bought.                                                                                                                                                                                                                                                                                                                             |
| `styledPhoto` | An optional photo of the whole set, shown first.                                                                                                                                                                                                                                                                                                                                            |
| `stock`       | The worked-out stock (`setsPossible`, `state`, the sold-out pieces and choices), saved whenever a piece's stock moves. A fixed piece that is sold out stops the set; a set with choices sells while one full combination remains.                                                                                                                                                           |

**Price methods** are records, not code (`/admin/catalog/bundle-price-methods`). A method starts from a fixed price typed on the bundle or from the chosen pieces added up, then applies rules of the form "if conditions then actions, otherwise actions". Conditions read facts about the picks (`pieces.count`, `pieces.subtotal`, `pieces.separately`, `level.pick`, `extras.has`, `extras.count`, `pieces.onSale`, `date`); actions are `priceIs`, `priceIsPieces`, `percentOff`, `amountOff`, `makeExtraFree`, `makePickFree`, `requireExtra`, `limitLevel` and `hideItem`. The core engine reads these blocks, so a saved rule can do no more than the blocks allow.

**Choices.** The shopper's choice (`BundleChoice`) holds the picks per level, the variant for items with none pinned, the extras ticked, and the free items picked for a piece.

**Routes.** `GET /admin/catalog/products/:idOrSlug/bundle/builder`, `POST …/bundle/draft`, `PUT …/bundle/build` and `PUT …/bundle/details`; the price methods have `GET`, `POST`, `PUT` and `DELETE` under `/admin/catalog/bundle-price-methods`. Go Live runs the builder's checks. Warnings include a garment piece whose share of the set price falls under another GST rate than its own price (`garment_band`); the rates and their price bands are read from the dated HSN rate rule set, never from a figure in code.

In the cart, a set's pieces, free items and extras sit beneath its line. Coupons and sale events treat sets through their own **Sets (bundles)** switch. A priced set names the sale that lowered it, on the set and on each piece it pays for; when no sale is on the set itself but a piece's own sale brings its price down, only that piece names it.

## Related products

A relation links a product to another product for discovery, and changes neither price nor stock. The types are `related`, `upsell`, `cross_sell`, `bought_together`, `complete_the_look`, `substitute` and `same_collection`.

`related` and `upsell` are always curated by hand. `cross_sell` and `bought_together` can also come from the weekly insight job, which replaces its rows as one set. Public reads return only live relations inside their schedule, in rank order. Discontinuing a product disables every relation that points to it, in the same transaction as the product change.

When fewer than six related products are picked, the product page tops **You may also like** up with live products from the product's own category, then its parents. **Trending** beside each product comes from `GET /catalog/products/:idOrSlug/trending`: trending items in the product's categories, topped up with its bestsellers.

## Reviews, questions and FAQ

- **Reviews.** A customer can review a product they received. There is one review per customer, product and order, with up to five photos. A review stays pending until an operator decides; an edit by its author sends it back to pending. Approve publishes it and its photos. Reject deletes the photos. Public ratings count approved reviews only, and the decision and the rating recount commit in one transaction. Only an order with status `delivered` counts as a purchase, and only for the products it brought: one left out whole because it was sold out does not count.
- **Questions.** Anyone can ask, with a name and email. The email stays in the admin view, and "stay anonymous" hides the name in public. A repeat of a pending question returns the first one. Only answered questions are public, and the first answer sends the `product_question_answered` email. An operator can also reject or delete a question.
- **FAQ.** An entry is global, or targets categories, products or both. A page shows the global entries plus those matching it, each once.

## Cart-line signature

Two lines can merge only when their full purchase configuration is equivalent. The merge identity includes:

```text
product id
+ variant id
+ selected variation values
+ selected named add-ons
+ measurement/customization signature
+ bundle component selections where applicable
```

Quantity applies after identity matching and is subject to stock.

A product sold by the metre takes its quantity in whole tenths of a metre (2.5 m is 25). The shop starts at the product's shortest cut (1.0 m unless set), steps by 0.5 m, snaps a typed length to the nearest 0.1 m and says so, and refuses a length below the shortest cut or above what is free to sell. Its price is per metre: the line total is the price × metres, rounded to the paisa, with add-ons charged once per line. A metre line counts once in the bag, whatever its length. A cut that would leave a scrap shorter than the shortest cut is allowed.

Catalogue option, add-on, attribute and taxonomy labels are data, and the storefront renders them as returned. Interface text such as "View all" uses Transloco keys.

## Price and stock ownership

- The storefront shows returned display values and performs immediate interaction checks.
- Canonical price, sale price, promotion eligibility, add-on prices, bundle totals, tax basis and stock belong to the server.
- The shop, its cart and its checkout count only website stock: on hand less held pieces and pieces kept for orders, at the active locations that ship online orders (`websiteFreeToSell`). The pieces a signed-in shopper's own unpaid shop order keeps count as free for that shopper alone, in the bag and at checkout ([The pieces the shopper already holds](/business-flows/checkout#the-pieces-the-shopper-already-holds)). An admin order or a counter sale counts every location's stock. A set's pieces follow the same rule.
- A category card's **Add** opens the options popup for a product with variants or add-ons. A card shows one price only when every counted variant shares the same selling price and MRP. Otherwise it shows a range.
- Draft, disabled and discontinued products do not appear in public catalogue reads. The API enforces this for lists and direct reads.

## Failure and edge cases

| Condition                           | Expected behaviour                                                                       |
| ----------------------------------- | ---------------------------------------------------------------------------------------- |
| Unknown slug                        | A real 404 with helpful navigation                                                       |
| Discontinued product                | `410`, or a `301` when an operator names a live replacement                              |
| Variant does not exist              | Disable the combination and keep prior valid selections                                  |
| Required add-on missing             | Keep the product visible and block add-to-cart with a field message                      |
| Measurement required                | Render data-defined fields and validate them                                             |
| Variant sold out                    | Offer **Notify me** (`POST /catalog/products/:idOrSlug/stock-alerts`)                    |
| Currency changed                    | Refetch server-computed prices                                                           |
| Metre length below the shortest cut | Show the shortest cut in red and turn Buy now and Add to cart off                        |
| Shortest cut raised after adding    | The cart keeps the line, marks it below the shortest cut, and leaves it out of the total |

## Debugging checkpoints

1. Confirm that the route resolved the expected locale and slug.
2. Identify the service and query that supplied the data.
3. Inspect the product status and semantic roles.
4. Reconstruct the variant, add-on and measurement signature.
5. Confirm that the API returned the price and availability.
6. Check that the same configuration survives product detail, cart and checkout.
