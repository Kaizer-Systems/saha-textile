---
title: Products
wide: true
description: The product form tab by tab, options and variants, prices in whole rupees, HSN and GST, fabric sold by the metre, free items, videos, the product's own FAQ, Show on shop, the Go Live checks and the permissions behind price and status.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-31'
search_keywords: product form add product edit product variants options variation add-on no stitching blouse design colour MRP selling price HSN GST sold by metre quick lengths free with this product videos FAQ show on shop go live discontinue SKU made to order badges
source_of_truth:
    - apps/admin/src/app/features/product/product.routes.ts
    - apps/admin/src/app/features/product/form-product
    - apps/admin/src/app/shared/ui/youtube-videos-field
    - apps/api/src/catalog/admin-products.controller.ts
    - apps/api/src/catalog/catalog.service.ts
    - apps/api/src/catalog/product-builder.service.ts
    - apps/api/src/catalog/product-content.ts
    - apps/api/src/catalog/product-rights.ts
    - packages/contracts/src/catalog-write.ts
    - packages/contracts/src/product-options.ts
    - packages/contracts/src/free-with.ts
    - packages/core-domain/src/catalog/go-live.ts
    - packages/core-domain/src/catalog/hsn.ts
    - apps/api/src/catalog/hsn-rate-check.service.ts
    - packages/core-domain/src/catalog/variant-matrix.ts
    - packages/core-domain/src/catalog/product-visibility.ts
---

# Products

A product is one thing the shop sells: a saree, a blouse, a length of fabric, or a set built from other products. Staff create and edit products in **Products › Add Product** and **Products › All Products**. This page describes the product form field by field, the rules the API applies on every save, and the checks a product passes before it goes on sale. It is for the people who maintain the catalogue and for developers who change the form or its API.

The product list, its bulk actions and drafts are on [Product list bulk actions and drafts](./product-bulk-actions-and-drafts.md). Sets are built in their own screen; see [Bundles](./bundles.md). To add a product as a task, step by step, follow the guide [Add a product and put it on sale](../guides/add-a-product-and-put-it-on-sale.md).

## Concepts

| Word              | Meaning                                                                                                                                                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Product           | The page a shopper opens. It carries the name, descriptions, categories, photos, options and search text.                                                                                         |
| Variant           | One sellable row of a product, with its own SKU, MRP, selling price and stock. Every product has at least one, the base row.                                                                      |
| Option group      | An attribute the product uses, such as Colour or Blouse design, with the values this product offers. Its **Role** decides what it does; its **Display style** decides only how the shop draws it. |
| Variation         | An option group whose role creates a variant row for every value. Colour on a saree is the usual one.                                                                                             |
| Add-on            | An option group whose choice is saved on the cart line and adds a price, with no rows and no stock of its own. Stitching and blouse designs are add-ons.                                          |
| Main category     | The first category chosen. Its HSN, its "Can be returned" answer and its shipping charges are the product's defaults.                                                                             |
| Status            | `draft` (shown as **Not live yet**), `live`, `disabled` or `discontinued`. Only `live` is ever shown by the shop.                                                                                 |
| Published product | A product that has been live at least once. Its SKUs are fixed from then on.                                                                                                                      |

Three product types exist. The type is chosen on creation and fixed afterwards.

| Type in the form | Stored as  | Use                                                                                            |
| ---------------- | ---------- | ---------------------------------------------------------------------------------------------- |
| **Simple**       | `simple`   | One sellable row                                                                               |
| **Variable**     | `variable` | A row for every combination of its variations                                                  |
| **Bundle**       | `bundle`   | A set built from other products. The form steps aside and the bundle builder holds every part. |

## The life of a product

1. **Create.** **Save Product** on a new form first calls `POST /admin/catalog/products` with the type, the SKU, the English name and the selling price (**Price**, less the **Discount** when one is typed). The API gives the product an address made from its English name (`tant-saree`, then `tant-saree-2` when that is taken), status `disabled`, and one base variant at that price. The form then puts everything typed so far back on the created product (categories, HSN, sizes and weight, options, photos, tags, related products, badges, delivery charges, FAQ, videos) and saves it in one go.
2. **Fill in.** Each later **Update Product** writes the whole form through `POST /admin/catalog/products/:idOrSlug`. Stock arrives separately, through a purchase entry or opening stock.
3. **Go Live.** The **Go Live** button on the Status tab runs the checks below. With no gaps the product becomes `live`; otherwise nothing changes and the form lists what to fix.
4. **Sell.** A live product is listed, searched and sold. A live product with **Show on shop** off stays stocked and sellable inside sets and as a free item, but the shop does not list it and its own page answers "not found".
5. **Take off the shop.** Choosing **Disabled** as the status hides the product everywhere and keeps all its data. It goes live again only through Go Live.
6. **Discontinue.** Choosing **Discontinued** ends the product: the shop hides it, its old address answers `410`, or `301` to a replacement, and other products stop offering it as related, upsell or cross-sell. A discontinued product cannot be edited or go live again.

## The form

The form opens at `/product/create` (`product.create`) and `/product/edit/:id` (`product.edit`). The **Language** switch above the tabs changes the language of every language-bound field; the English text shows under each field as a guide while another language is written. The tabs run down the left: **General**, **Inventory**, **Setup**, **Images**, **SEO**, **FAQ's**, **Shipping & Tax** and **Status**. A link can open a tab directly with `?tab=inventory`.

Three buttons sit under every tab: **Save and next** (on edit, when the form was opened from the list), **Save as draft**, and **Save Product** or **Update Product**.

### General

| Field                 | Rule                                                      |
| --------------------- | --------------------------------------------------------- |
| **Name**              | Required in English. Per language.                        |
| **Short Description** | Per language. The summary on cards and in search results. |
| **Description**       | Per language, written in the rich-text editor.            |

When the type is Bundle, a **Bundle** tab appears after General. It explains that a set is built in the bundle builder and carries **Open the bundle builder**. A set that does not exist yet is created from its English name first and receives a `BND-0001` style number of its own. Whatever else was typed that a set also has (its texts in every language, categories, tags, SEO, FAQ, Featured, Show on shop) is saved on it before the builder opens.

### Inventory

| Field                                                | Rule                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Type**                                             | Simple, Variable or Bundle. Locked once the product exists.                                                                                                                                                                                                                              |
| **Sold by**                                          | **Piece** or **Metre (steps of 0.1 m)**. Fixed once the product has stock, stock history or orders, because every stored quantity is counted in that unit. See [Fabric sold by the metre](#fabric-sold-by-the-metre).                                                                    |
| **Saree length (metres)**, **Blouse piece (metres)** | Shown only when a chosen category is Sarees or sits under it. Shoppers see them on the product page. Blouse piece stays empty when the saree has none. Taking the product out of Sarees drops both; while the categories can't be read, both stay as they are.                           |
| **Weight**                                           | Grams. The same field as on Shipping & Tax.                                                                                                                                                                                                                                              |
| **SKU**                                              | Required. Fixed once the product has been live.                                                                                                                                                                                                                                          |
| **Stock**                                            | On a saved product: **on hand**, **held** and **free to sell**, summed over its variants. The form never changes stock. **Stock history**, **Adjust** and **Receive stock** open the stock screens and show only to people who hold `stock.index`, `stock.adjust` and `purchase.create`. |
| **Stock Status**                                     | Worked out from free to sell: **In stock**, **Low stock** (at or under the low-stock threshold, 2 when none is set), **Out of stock**, or **Made to order**. Read-only, on a saved product.                                                                                              |
| **Price**                                            | On a new Simple product only: the price the base variant starts with, in whole rupees. On a saved product, prices are on the variant rows.                                                                                                                                               |
| **Discount**                                         | On a new Simple product only: a percentage off. With a discount, **Price** is saved as the base variant's MRP and the variant sells at Price less the percentage, rounded to the whole rupee. Empty or zero saves Price as the selling price with no MRP.                                |

Below these sit the **Options** and, once the product is saved or its type is Variable, the product-wide fields and the **Variants**.

| Field                   | Rule                                                                                                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Made to order**       | Only a live product can be made to order, and it needs a lead time (**Estimated Delivery Text** on Shipping & Tax). A made-to-order product keeps selling with no stock. |
| **Low-stock threshold** | Shows the Low stock badge and puts the item on the reorder list. Typed in metres for fabric.                                                                             |
| **Pinned badges**       | Up to two. A pin chooses among the badges the product already qualifies for.                                                                                             |
| **Hidden badges**       | Badges never shown on this product. A badge cannot be both pinned and hidden.                                                                                            |
| **Add-on price**        | Whole rupees. The price of an add-on value that needs measurements, in place of the add-on template's price.                                                             |

The badges are Sale, Featured, Bestseller, Trending, New, Low stock and Back in stock; [Discovery and product configuration](../business-flows/discovery-and-product-configuration.md#product-badges) says when each qualifies.

### Setup

| Field                                                               | Rule                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Tags**                                                            | Any number, from the list of [product tags](./catalogue-setup.md#tags). For staff only: never shown on the shop. Someone who holds `tag.create` can add a tag here: when no tag has the typed letters, Enter adds it. The save sends only the tags put on and taken off here, so a tag someone else changed meanwhile stays as they left it. A tag deleted meanwhile is left out. |
| **Categories**                                                      | Up to 50. The first is the main category. A product with no category cannot go live. One deleted while the form is open refuses the save: choose again.                                                                                                                                                                                                                           |
| **HSN**                                                             | 4, 6 or 8 digits, or empty. See [HSN and GST](#hsn-and-gst).                                                                                                                                                                                                                                                                                                                      |
| **Can be returned**                                                 | Shows the main category's answer until the switch is flipped; from then it is this product's own answer. **Follow … again** returns to the category's. The shop shows **Delivery & Return** under the buy box when the answer is yes. Each order line keeps the answer of the day it was sold.                                                                                    |
| **Related Products**, **Up Sell Products**, **Cross Sell Products** | Up to 12 each. With fewer than six related products the shop fills the rest from the product's own category.                                                                                                                                                                                                                                                                      |
| **Free with this product**                                          | Real stocked products given at no charge. See [Free items](#free-items).                                                                                                                                                                                                                                                                                                          |

### Images

**Image mode** is **Simple** (one gallery) or **Compound** (a gallery for each combination of the variations). Switching keeps the other mode's pictures.

- Pictures are chosen in the Media picker, which lists photos that have a Product 3:4 version. A gallery holds up to 40.
- Position 1 is the **primary image**: the picture on cards and in search results. **Move earlier**, **Make primary** and **Move later** on each tile set the order.
- A photo that is not 3:4 is named in a warning, because the shop may crop it.
- Clicking a photo opens **Photo on this product**: the **Version** this product shows (only that photo's Product 3:4 versions) and the **Alt text on this product**. Empty alt text uses the photo's own from the Media Library.
- **Product videos (YouTube)** sits under the galleries; see [Videos](#videos).

The Media Library and its versions are described on [Media page](./media-page.md).

### SEO

| Field                | Rule                                                                                                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **URL slug**         | Lowercase letters, numbers and hyphens. The same in every language. Changing it writes a `301` from the old address; an address another product uses is refused. |
| **Meta Title**       | Per language.                                                                                                                                                    |
| **Meta Description** | Per language.                                                                                                                                                    |
| **Meta Image**       | The link-preview picture, when it should differ from the main photo's own share card.                                                                            |

### FAQ's

**Show FAQ on the product page** switches the product's own questions on. Each question has a **Question** (up to 500 characters) and an **Answer** (up to 4,000) per language, and the arrows set the order; a product holds up to 30. The product page shows these first, then the questions written for its categories. With the switch on, Go Live asks for every question and answer in every active language. Shop-wide questions are written under [FAQ's](./storefront-content.md#faqs).

### Shipping & Tax

| Field                              | Rule                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Free Shipping**                  | On: the product ships free in both zones, whatever the rule sets say.                                                                                                                                                                                                                                                           |
| **Shipping charges**               | Three amounts in rupees: **Domestic per unit**, **International first unit** and **International each further unit**. While its switch (**Use Sarees’s value**, named after the category) is on, an amount follows the nearest category that sets it, then the shop default; switched off, the product keeps its **Own value**. |
| **Weight** and **Box (L × W × H)** | Grams and centimetres. The form shows the volumetric and the chargeable weight they give. A variant may set its own.                                                                                                                                                                                                            |
| **Shipping rules**                 | Names any exception that decides a zone for this product or its category, with a link to **Where rules apply**.                                                                                                                                                                                                                 |
| **Estimated Delivery Text**        | Per language. The lead time; required for a made-to-order product.                                                                                                                                                                                                                                                              |

How charges, rule sets and exceptions resolve is on [Shipping](./shipping.md).

### Status

| Field            | Rule                                                                                                                                                               |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Show on shop** | Off: the product stays live and stocked and can be a set piece, an extra or a free item, but the shop never lists it and its own page says not found.              |
| **Featured**     | Shows the Featured badge.                                                                                                                                          |
| **Go Live**      | Shown while the product is neither live nor discontinued. See [Go Live](#go-live).                                                                                 |
| **Status**       | **Live**, **Not live yet**, **Disabled** or **Discontinued**. **Live** can be chosen only on a product that is already live; **Not live yet** can never be chosen. |
| **Replacement**  | Shown when the status is Discontinued: a live product or collection the old address forwards to. Empty means the old address answers `410 Gone`.                   |

## Options and variants

Option groups are added on the Inventory tab from the attributes defined under [Products › Attributes](./attributes.md). A product may use an attribute once. Each group has:

| Field             | Meaning                                                                                                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Role**          | What the option does (below). A group starts with its attribute's default role.                                                                                           |
| **Display style** | How the shop draws the values: one of twelve looks, from rectangles and colour swatches to picture tiles. A live preview beside the group draws the product's own values. |
| **Values**        | The attribute's values this product offers. Only values named in the language on screen can be picked; a picked value with no name in that language is flagged.           |

| Role in the form                       | Stored as                 | Effect                                                                   |
| -------------------------------------- | ------------------------- | ------------------------------------------------------------------------ |
| **Variation: creates a row per value** | `variation_axis`          | A variant row for every value, each with its own price, stock and images |
| **Add-on: an extra choice**            | `named_add_on`            | No extra rows. The choice is saved on the cart line and may add a price  |
| **Filter and product fact**            | `filter_only`             | Shows as a shop filter and in the product's facts                        |
| **Bundle option**                      | `bundle_component_option` | Used by a set. Creates no rows                                           |

The names of a group and of its values are always the attribute's. The form carries the names it was opened with, so a save that changes the options takes them from the attribute instead, in the save's own transaction, together with the colour and second line of a value that is picked now and the looks that were [corrected on the attribute](./attributes.md#when-the-products-follow) and have not reached the product yet. A swatch picture of the form that Media no longer has (the attribute's picture was cut again while the form was open) is left out too: the value keeps the picture the product has now, or takes the attribute's when it is picked now. A value that was deleted from its attribute meanwhile can't be picked or changed: the save is refused and names the attribute and the value. A product that has carried such a value for longer keeps it, and a save that leaves the value alone goes through.

Looks drawn from a picture (picture swatch, picture tile, picture row, picture chip) add **Swatch pictures**: each value takes one of the product's own photos, a square cut of one, or any picture from the Media Library. Picture swatches and picture chips must have a picture for every value before Go Live; colour swatches and colour chips must have a colour. Cutting a swatch is described on [Swatch cuts and look previews](./swatch-cuts.md).

### How variant rows follow the options

On every save that carries the options, the API works out every combination of the variation groups and brings the rows into line:

- A combination that has no row gets one. It copies the base row's prices and measures, starts live with no stock, and takes the SKU of the product followed by its value codes (`ST-TNT-014-RED-FREE`).
- A row whose combination the options have stopped offering is switched off, never deleted, because an order may point at it. This includes the single base row once a product gains its first variation. The row stays under **Variants** under its value's name, or under the value's code once the value was deleted from the attribute: picking the value again and setting **Availability** to Available sells its pieces again, in one save.
- Rows that still match keep their price, stock and SKU.

Changing a group's role away from Variation retires its saved rows, so the form asks first.

### The variant rows

Each row under **Variants** opens to its own fields. An empty measure inherits the product's value.

| Field                                                  | Rule                                                                                                           |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| **Name**                                               | The combination, read-only                                                                                     |
| **SKU**                                                | Required, unique. Fixed once the product has been live                                                         |
| **MRP**                                                | Whole rupees, optional                                                                                         |
| **Selling price**                                      | Whole rupees, required, never above the MRP. **Or % off MRP** fills it from a percentage, rounded to the rupee |
| **Stock**                                              | On hand, held and free to sell for this row, with the same three stock buttons                                 |
| **Weight (g)**, **Length**, **Width**, **Height (cm)** | The row's own parcel measures                                                                                  |
| **Barcode**                                            | Up to 64 characters                                                                                            |
| **HSN**                                                | The row's own code; empty follows the product                                                                  |
| **Availability**                                       | **Available** or **Not available**. A row that is not available is not sold                                    |
| **Image**                                              | The row's own picture, shown first when the shopper chooses it                                                 |

### Saree, stitching and blouse: a worked example

A Tant saree comes in three colours. It can be bought unstitched, or stitched to the buyer's measurements, and its blouse piece can be made up in one of three designs.

| Option group  | Role      | Values                                  | What the form asks                                                                                                                  |
| ------------- | --------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Colour        | Variation | Red, Green, Blue                        | Three variant rows, each with its SKU, MRP, selling price, stock and picture                                                        |
| Stitching     | Add-on    | No Stitching, Stitched                  | **Base value** No Stitching; **Needs measurements** ticked on Stitched; the **Add-on template** that lists the measurements         |
| Blouse design | Add-on    | No Design, Design 1, Design 2, Design 3 | **Base value** No Design; an **Override ₹** on each design that costs extra; a swatch picture per design when the look is a picture |

The rules behind it:

- An add-on group must offer a base value that means "none" and must start on it, so the plain product is always what a shopper gets without choosing. **Base value** on the product chooses it among the group's values: the chosen value becomes the group's default (`defaultTermCode`) and is marked as the base on the product's own copy of the value (`isBase`), and no other value of the group keeps the mark. A group whose attribute already marks one of the offered values as its "none" value starts on that value. Removing the base value from **Values** clears the choice. The form does not save while an add-on group has no base value, and says so under **Base value**; the API refuses such a group, and one that starts on another value, with a sentence that names the option.
- One add-on template serves the whole product. A product with a value that needs measurements cannot go live without one. Templates are made under [Add-on templates and Measurements](./catalogue-setup.md#add-on-templates-and-measurements).
- An add-on value adds its **Override ₹** to the variant's selling price. With the box empty, a value that needs measurements adds the product's **Add-on price**, or the template's price when that is empty too; any other value adds nothing.
- Stock is counted on the three colour rows only. Stitching and designs never have stock.

[Discovery and product configuration](../business-flows/discovery-and-product-configuration.md#semantic-option-roles) explains how to choose a role, and [Product page](../storefront/product-page.md) shows what the shopper sees.

## Prices

Every price is stored in whole rupees, tax included, and only in rupees. Other currencies are worked out from the rupee price when a page or an order is priced; no per-currency price is stored.

- A row with an MRP and a lower selling price is on sale: the shop shows both.
- A row with no MRP sells at its selling price with no struck-through price.
- The product's "from" price is the lowest selling price among its available rows.
- An available row needs a selling price above zero before the product goes live, and to be saved while it is live. A row that is not sold yet is set to Not available. Someone without `product.price` may still save a live product whose row had no price before. A bag refuses a row with no price wherever it comes from.
- A percentage off for a period is a sale event, not a price change: see **Put on sale** on [Product list bulk actions and drafts](./product-bulk-actions-and-drafts.md#put-on-sale) and [Launch and sale events](../business-flows/events.md).

## HSN and GST

The HSN code decides the GST rate and is printed on every invoice. A line's code is the first one found among the variant's own, the product's, and the main category's. The rate for a code comes from the installed GST rate list by HSN and price band (`RS-HSN-RATES`, see [Tax rule sets](../accounts/tax-rule-sets.md)), looked up on the document's date; the product form holds no rate.

The same rule (core `hsnSoldUnder`) answers everywhere a piece's code is read: the tax invoice, purchase orders and entries ("our HSN"), stock adjustments and counts, transfers and their branch invoices, and a bundle's checks. An issued paper keeps the code it was issued with.

- The HSN field shows where its code comes from: "From Tant (5208)" when it follows the category, or that it is the product's own code and what the category has.
- Changing the main category refills the HSN from the chosen category. When that replaces a different code, the popup **Category changed: check the HSN** offers **Put back** the old code, **Enter manually**, or **Keep** the category's. It also names the change to "Can be returned", which follows the chosen category again. Nothing is saved until the form is saved.
- A product with no code on any of the three levels cannot go live.
- A code needs a GST rate today, at every price of the variants sold under it, or the tax invoice could not be made after the customer has paid. The code is the one a variant is really sold under: its own, else the product's, else the category's. Its MRP and its selling price are both read, per piece or per metre as the invoice reads them. A company whose every active GSTIN is under composition issues bills of supply, which need no rate, so nothing is asked of it.

| The code the variant is sold under                                          | Go Live                                                    | Saving a live product                                                  | [Worklist](./worklist.md)            |
| --------------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------ |
| Has a rate at every price                                                   | Allowed                                                    | Saved                                                                  | No row                               |
| The product's own or the category's, with no rate                           | Refused, naming the code and the SKUs; opens the HSN field | Refused (`product_hsn_no_rate`)                                        | A row that opens the HSN field's tab |
| The variant's own, with no rate                                             | Refused, naming the variant; opens the Inventory tab       | Refused (`product_hsn_no_rate`)                                        | A row that opens the Inventory tab   |
| Has a rate at some of the prices only                                       | Refused, naming the variants at the other prices           | Refused (`product_hsn_no_rate`)                                        | A row naming them                    |
| Had a rate until yesterday                                                  | Refused                                                    | Refused until the code is put right                                    | A row, from the day the rate ended   |
| None on any level                                                           | Refused                                                    | Refused when the save takes the last code away (`product_hsn_missing`) | No row                               |
| No rate, on a product that is not live, or that the save takes off the shop | Refused at Go Live                                         | Saved                                                                  | No row                               |
| A set, which has no code of its own                                         | Not asked: each piece is checked as a product of its own   | Saved                                                                  | The piece's own row                  |

The check has a limit: the rate list holds the textile chapters 50 to 63 by their first two digits, so a slip in the later digits (5299 for 5208) still finds a rate and passes.

A category's own HSN and what changing it does to its products are on [Catalogue setup](./catalogue-setup.md#categories).

## Fabric sold by the metre

Choosing **Metre** under Sold by turns the product into cloth cut to length. Lengths are stored in tenths of a metre.

| Field                | Rule                                                                                                                                                                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Shortest cut**     | Required. The least a customer may buy, in steps of 0.1 m. A product switched to Metre starts at 1.0 m.                                                                                                                                                             |
| **Quick lengths**    | Up to four buttons on the product page, each a length and a label ("2.5 m · blouse"). A length cannot be shorter than the shortest cut. Each needs an English label, and the Language switch counts a label missing in another language among that language's gaps. |
| **Width**            | Inches, optional, up to 200. Shown in Product Information.                                                                                                                                                                                                          |
| **Weight per metre** | Required, whole grams. An order line weighs its length times this, which sets the delivery charge.                                                                                                                                                                  |

Stock figures and the low-stock threshold of a metre product are shown in metres. The variant's selling price is the price of one metre.

## Free items

**Free with this product** attaches real stocked products that are given at no charge, such as a petticoat or a bag. Up to ten items; a set cannot be a free item, and a product cannot be free with itself. Products hidden with Show on shop can be picked.

The table under the picker sets each item's **Quantity** (1 to 20) and **Size or colour**: one fixed variant, or **Shopper chooses** when the product has several.

| Items       | Choice                                                                                                                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One         | **Always gets it** or **May take it**                                                                                                                                                       |
| Two or more | **The shopper gets**: **All of them**, **A choice: exactly** N, **A choice: up to** N, or **A choice: between** a least and a most; and whether **Choosing is required before Add to cart** |

When a free item runs out, the product keeps selling and the free row hides. How free items appear in the cart and on orders is on [Bundles](./bundles.md#free-with-this-product).

## Videos

A product carries up to five YouTube videos, long videos and Shorts together, each once. The first shows first on the product page.

1. Paste a YouTube link into **Paste a YouTube video or Shorts link**. A paste is checked at once; **Validate** checks a typed link or id.
2. The API confirms the video is public and can be embedded, and returns its title, length and whether it is a Short. Only a checked video joins the list.
3. The arrows set the order; the bin removes a video.

A video that YouTube stops playing is marked with the badge `No longer on YouTube` by a weekly check, and the shop hides it until it plays again. The check and the channel feed are on [Videos](./videos.md).

## Go Live

Go Live is one check, run by the form's button, the list's switch and the bulk action alike (`POST /admin/catalog/products/:idOrSlug/go-live`, `product.publish`). It answers either `live: true`, or the list of gaps with nothing changed. On the form, each gap is a link that opens the tab, and the language, where it is fixed. A product saved by somebody else while the check runs is checked again, as it then stands, before it goes live.

| The product needs                                                                                      | In             |
| ------------------------------------------------------------------------------------------------------ | -------------- |
| Name, short description, description, meta title and meta description                                  | Every language |
| Each option group's name and each value's name; a value's second line once one language has it         | Every language |
| A colour for each value of a colour look; a picture for each value of a picture swatch or picture chip |                |
| Each question and answer, while the product's FAQ is switched on                                       | Every language |
| The lead-time text, once it is written in English                                                      | Every language |
| An add-on template that still exists, when a value needs measurements                                  |                |
| At least one category                                                                                  |                |
| A selling price above zero on every variant that is available                                          |                |
| An HSN code on the product, on each variant, or on the main category                                   |                |
| A GST rate today for the code each variant is sold under, at its prices                                |                |
| A primary image, with its sizes made by the image worker                                               |                |
| Alt text for the primary image, the product's own or the photo's                                       | Every language |

"Every language" means every language the shop shows, set in [Settings › Languages](./languages.md). A set has no price or HSN of its own and passes the bundle builder's checks instead.

## Permissions

| Permission        | Name in Roles                      | Allows                                                                                             |
| ----------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------- |
| `product.index`   | See products (every product page)  | The list and reading a product                                                                     |
| `product.create`  | Add products                       | Creating a product; Duplicate                                                                      |
| `product.edit`    | Edit products                      | Saving the form; checking a video; reading replacement targets                                     |
| `product.price`   | Change prices                      | Changing an MRP, a selling price or the add-on price; a starting price above zero on a new product |
| `product.publish` | Put products live or take them off | Go Live, Disabled, Discontinued and Show on shop                                                   |
| `product.destroy` | Delete products                    | Deleting a product that was never live, stocked or ordered                                         |

Price and status are checked field by field inside the save, against what is stored. Someone with `product.edit` alone may save the form as long as every price, the status and Show on shop come back unchanged; otherwise the save is refused with `product_price_not_allowed` or `product_publish_not_allowed` and nothing is written. A product whose stored status is `draft` is the exception for status: its save stores it as `disabled` without `product.publish`.

## API

All routes are under `/admin/catalog/products` and are for staff sessions only.

| Method | Path                     | Permission                                        | What it does                                                                                                                                                               |
| ------ | ------------------------ | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/`                      | `product.index`, `payroll.edit` or `payroll.post` | The list, every status, with `search`, `ids` (up to 50), `status`, `type`, `shop`, `tag`, `missing`. The payroll codes open it for the product picker of a commission rule |
| `GET`  | `/replacement-targets`   | `product.edit`                                    | Live products and collections a discontinued product may point to                                                                                                          |
| `GET`  | `/:idOrSlug`             | `product.index`                                   | One product and its variants, as the form reads them                                                                                                                       |
| `POST` | `/`                      | `product.create`                                  | Adds a product; it starts disabled with one base variant                                                                                                                   |
| `POST` | `/:idOrSlug`             | `product.edit`                                    | Saves the form                                                                                                                                                             |
| `POST` | `/:idOrSlug/go-live`     | `product.publish`                                 | Puts the product on sale, or lists what stops it                                                                                                                           |
| `POST` | `/:idOrSlug/discontinue` | `product.publish`                                 | Discontinues the product and writes its redirect                                                                                                                           |
| `GET`  | `/:idOrSlug/bundle`      | `product.index`                                   | A set's levels and pricing                                                                                                                                                 |
| `POST` | `/:idOrSlug/bundle`      | `product.edit`                                    | Saves a set                                                                                                                                                                |

The bulk routes are listed on [Product list bulk actions and drafts](./product-bulk-actions-and-drafts.md#the-seven-bulk-actions). The request and response shapes are `ProductCreate`, `ProductMerchandisingWrite`, `AdminProductDetail`, `GoLiveResult` and `DiscontinueProduct` in `packages/contracts/src/catalog-write.ts`.

### What a save writes

One save writes, in one transaction: the product with its tags, every variant row, the rows the options add or switch off, a `301` when the address changed ([Redirects](./catalogue-setup.md#redirects)), the product's entry in the search change queue, and the audit line `catalog.product.save` with each price that changed. After the commit the API syncs the product's own FAQ, sends the product to search, replaces its related, upsell and cross-sell lists, and refreshes the stock of every set that contains it. Go Live (`catalog.product.go-live`), taking off the shop (`catalog.product.take-off`), duplicating (`catalog.product.duplicate`), discontinuing (`catalog.product.discontinue`) and deleting (`catalog.product.delete`) each write their audit line in the step's own transaction too. Creating writes `catalog.product.create` after the product and its first row are saved.

Go Live, taking off the shop and discontinuing change the status and its day alone (`ProductRepository.change`), so a price, a photo or stock units that somebody else saves at the same moment stay. A form saved while the product's status changes elsewhere is judged again by the new status before it is written.

The stock quantity is never part of a save: on-hand and held stock stay exactly as the stock documents left them. See [Purchases and stock](./purchases-and-stock.md).

### Refusals

| Answer                                                        | Cause                                                                                                                                        |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `403 product_price_not_allowed`                               | The save would change a price without `product.price`                                                                                        |
| `403 product_publish_not_allowed`                             | The save would change the status or Show on shop without `product.publish`                                                                   |
| `400 product_no_price`                                        | A live product's save would leave an available variant with no selling price; `params` name it                                               |
| `400 product_hsn_no_rate`                                     | A live product's save would leave a variant under a code with no GST rate today; `params` name the code and the variant                      |
| `400 product_hsn_missing`                                     | A live product's save would leave a variant with no code on any level                                                                        |
| `400 product_discontinued`                                    | Saving a discontinued product, or Go Live on one                                                                                             |
| `400 product_use_go_live`                                     | Sending status `live` for a product that is not live                                                                                         |
| `400 published_sku_kept`                                      | Changing the SKU of a product, or of a variant, that has been live; `params` name it                                                         |
| `400 product_category_missing`                                | A category newly chosen here was deleted meanwhile                                                                                           |
| `400 product_value_missing`                                   | An option's value picked or changed here was deleted from its attribute; `params` name both                                                  |
| `400 web_address_taken`                                       | The URL slug belongs to another product                                                                                                      |
| `400 sold_by_fixed`                                           | Changing Sold by on a product with stock, stock history or orders                                                                            |
| `400 metre_fields_needed`                                     | A metre product without its shortest cut or its weight per metre                                                                             |
| `400 product_free_with_itself`, `400 free_item_is_bundle`     | A free item that breaks the rule                                                                                                             |
| `400 replacement_not_live`                                    | A replacement that is not live, or is the product itself                                                                                     |
| `400 english_name_needed`                                     | An empty English name                                                                                                                        |
| `400 option_base_value_needed`, `400 option_starts_elsewhere` | An add-on group with no base value, or one that starts on another value; `params` name the option                                            |
| `400` validation issues                                       | The contract's own rules: `selling_above_mrp`, `badge_pinned_and_hidden`, `made_to_order_live_only`, `lead_time_needed`, `variant_sku_twice` |

## Extending the form

- **A field on the product.** Add it to `Product` and `ProductMerchandisingWrite` (or `ProductContentWrite` for language-bound text and images) in contracts, map it in `CatalogService.updateMerchandising` and `adminDetail`, then add the control to `form-product.ts` and its tab in `form-product.html`. Add its path to `draftTab` in `product-draft-state.ts` so a draft marks the right tab.
- **A Go Live check.** Add the gap to `goLiveGaps` in `packages/core-domain/src/catalog/go-live.ts`, its words as `gap_<field>` in both language files, and its tab to `GAP_TABS` in `form-product.ts`. The form, the list and the bulk action pick it up together.
- **A field with a price or a live state.** Judge it inside the save against the stored value, as `product-rights.ts` does, so the plain save cannot walk around `product.price` or `product.publish`.
- **A look for options.** Add it to `OptionDisplayStyle` in contracts and to `OPTION_LOOKS` in the admin; a spec keeps the two lists equal.

## Limitations

- One control is shown by the form and is not part of the save. The line under it says so:

    | Control | Tab            | What holds the answer instead                                         |
    | ------- | -------------- | --------------------------------------------------------------------- |
    | **Tax** | Shipping & Tax | The GST on a sale comes from the HSN code and the installed rate list |
