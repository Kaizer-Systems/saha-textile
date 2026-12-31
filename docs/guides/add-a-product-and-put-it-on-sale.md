---
title: Add a product and put it on sale
description: Create a product, describe it in English and Bengali, set its type, variants, prices, HSN code and photos, bring in its stock, pass the Go Live checks and take it off the shop again.
status: implemented
audience: [beginner, operator]
last_verified: '2026-12-31'
search_keywords: add product new product product form general inventory setup images seo faq shipping status simple variable variants options colour design mrp selling price hsn category sold by metre photos primary image alt text language bengali save as draft go live show on shop take off shop discontinue
source_of_truth:
    - apps/admin/src/app/features/product/form-product
    - apps/admin/src/app/features/product/product.ts
    - apps/admin/src/app/features/product/product.routes.ts
    - apps/admin/src/app/shared/ui/language-switch/language-switch.html
    - apps/admin/src/app/shared/data/menu.ts
    - apps/api/src/catalog/admin-products.controller.ts
    - apps/api/src/catalog/product-rights.ts
    - packages/adapters-db-mongo/src/seed/starting-roles.ts
---

# Add a product and put it on sale

A product reaches the shop in three stages. It is created and described; its stock comes in through a purchase or opening stock; and it goes live once the software finds nothing missing. Until then shoppers do not see it.

This guide is for the person who looks after the catalogue.

## Who does this and what they need

Permissions are shown as the Roles screen names them, all under **Products**.

| To do this                                                   | Permission                         | Code              | Content and marketing | Store manager |
| ------------------------------------------------------------ | ---------------------------------- | ----------------- | --------------------- | ------------- |
| Open **Products › All Products**                             | See products (every product page)  | `product.index`   | Yes                   | Yes           |
| Open **Products › Add Product** and save a product           | Add products                       | `product.create`  | Yes                   | Yes           |
| Change a saved product                                       | Edit products                      | `product.edit`    | Yes                   | Yes           |
| Set or change an MRP, a selling price or an add-on price     | Change prices                      | `product.price`   | No                    | Yes           |
| Go Live, take a product off the shop, hide or discontinue it | Put products live or take them off | `product.publish` | No                    | Yes           |
| Delete a product                                             | Delete products                    | `product.destroy` | No                    | Yes           |

The two middle rights are checked field by field when a product is saved. A person without **Change prices** can edit everything else on a product as long as its prices come back unchanged, and cannot save a new product with a price. A person without **Put products live or take them off** can prepare a product and cannot change its status or its **Show on shop** switch. With the starting roles, the Content and marketing role prepares products and a Store manager prices them and puts them live.

Photos come from the Media Library, which needs Media › See media and Upload (`attachment.index`, `attachment.create`).

## Before you begin

- The product's **category** exists (**Products › Categories**). The first category chosen is the main one: it gives the product its HSN code and decides whether it can be returned.
- For a product with colours, designs or stitching choices, the **attributes** exist (**Products › Attributes**).
- The photos are in **Media**, as 3:4 portrait pictures.

## Step 1: Start the product

1. Open **Products › Add Product**.
2. The form has a tab for each part of the product: **General**, **Inventory**, **Setup**, **Images**, **SEO**, **FAQ's**, **Shipping** and **Status**. Work through them in order.
3. The **Language** switch at the top chooses the language you are writing in. Fields marked by the language change with it; everything else is shared. Each language shows **Done**, or a count of what is still to write.

Press **Save as draft** at any time to keep unfinished work. It is listed under **Products › Drafts** and nobody else's view of the product changes.

## Step 2: General

Type the **Name**, the **Short Description** and the **Description**. Write them in English, then switch the **Language** to Bengali and write them again; the English text is shown under each field as a guide.

## Step 3: Inventory

1. Choose the **Type**:

    | Type         | Use it for                                                                                     |
    | ------------ | ---------------------------------------------------------------------------------------------- |
    | **Simple**   | One item with one price and one SKU.                                                           |
    | **Variable** | An item sold in several versions, such as colours, designs, or with and without stitching.     |
    | **Bundle**   | A set made of other products. It is built on its own **Bundle** tab and holds no stock itself. |

2. Choose **Sold by**: **Piece**, or **Metre (steps of 0.1 m)** for fabric. For fabric also set the **Shortest cut** a customer may buy, up to four **Quick lengths** shown as buttons on the product page, the **Width** and the **Weight per metre**, which sets the delivery weight.
3. For a saree, fill in **Saree length (metres)** and **Blouse piece (metres)**. Leave the blouse piece empty when there is none.
4. For a simple product, type the **SKU**, the **Price** and, if it is sold below that price, the **Discount**.
5. For a variable product, add its **Options**: choose an option group and the values this product comes in, and give each colour or design a **Swatch** picture. Tick **Needs measurements** on a value that asks the shopper for measurements. The software then lists one variant for each combination.
6. In **Variants**, check each row: its **SKU**, **MRP** and **Selling price**. The selling price may not be above the MRP; the form shows the percentage off. A row can also carry its own weight, box size, **Barcode**, **HSN**, **Availability** and **Image**.
7. Set the **Low-stock threshold**. At or under it the item shows the Low stock badge and joins the reorder list.
8. Switch on **Made to order** for an item that is made after it is ordered. Only a live product can be made to order.

Prices are in rupees and include GST. Prices in other currencies are worked out by the shop from the rupee price.

### Stock is not typed here

A saved product shows its **Stock** as three figures: on hand, held and free to sell. They change only through stock movements:

- **Receive stock** opens a purchase entry for the item. See [Receive a purchase and pay the supplier](./receive-a-purchase-and-pay-the-supplier.md).
- **Adjust** opens the adjustment pop-up. See [Count and move stock](./count-and-move-stock.md).
- **Stock history** opens the item's movements.

**Stock Status** is worked out from the free-to-sell figure.

## Step 4: Setup

1. Choose the **Categories**. The first is the main category.
2. Check the **HSN**. It comes from the main category; type the product's own code only when it differs. An HSN has 4, 6 or 8 digits.
3. Check **Can be returned**. It follows the main category unless you set it for this product.
4. Add **Tags** if they help you group and find products. Tags are for staff only: the shop never shows them. The product list, sales, launches, coupons and a page's product rows choose products by them. To make a new tag, type its name and press Enter (this needs **Add tags**, `tag.create`).
5. Choose **Related Products**, **Up Sell Products** and **Cross Sell Products** if you want to set them by hand. When fewer than six related products are picked, the shop fills the rest from the product's own category.
6. Under **Free with this product**, add any product given at no charge with it, such as a petticoat or a bag. Say whether the shopper **Always gets it** or **May take it**, and whether they get all the items or choose among them. If a free item runs out, the product keeps selling and the free row hides.

## Step 5: Images

1. Choose **Simple** for one gallery, or **Compound** for a gallery for each variant combination.
2. Press the plus tile to add pictures from the Media Library.
3. Put the best picture first. Position 1 is the **Primary** image, used on cards and in search results. **Move earlier**, **Move later** and **Make primary** on a picture change the order.
4. Click a photo to write its alt text for this product. Left empty, the Media Library's own alt text is used.
5. Under **Product videos (YouTube)**, add any videos of the product.

A picture that is not 3:4 is flagged, because the shop may crop it.

## Step 6: SEO, FAQ and shipping

- **SEO**: check the **URL slug** (lowercase letters, numbers and hyphens; the same in every language). If a slug is changed later, the old address forwards to the new one. Write the **Meta Title** and **Meta Description** in each language, and choose a **Meta Image**.
- **FAQ's**: press **Add question** for each question shoppers ask about this product, and write it in every language. The product page shows these first, then the questions written for its categories.
- **Shipping**: choose the **Tax**: the form requires a choice and does not save it, because the GST on a sale comes from the **HSN**. Switch on **Free Shipping** to send this product free whatever the shipping rules say. Check the **Weight** and **Box (L × W × H)**, which set the chargeable weight. Write the **Estimated Delivery Text**, which a made-to-order product needs.

## Step 7: Save

Press **Save Product**. The product is saved and is not live: it is in the catalogue and can take stock, and the shop does not show it until Go Live.

On a saved product the button reads **Update Product**, and **Save and next** saves and opens the next product in the list.

## Step 8: Go Live

1. Bring the stock in, if the product is not made to order.
2. Open the product and go to the **Status** tab.
3. If the tab says **This product cannot go live yet:**, work through the list. Pressing a line opens the tab, and the language, where the gap is.

    | The list says                                                                          | What to add                                                                              |
    | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
    | **Name**, **Short description**, **Description**, **Meta title**, **Meta description** | That text, in the language named.                                                        |
    | **Option name**, **Value name**, **Second line of value**, **Quick length label**      | That text of the option, value or quick length, in the language named.                   |
    | **FAQ question**, **FAQ answer**                                                       | The question or answer in the language named.                                            |
    | **Choose at least one category**                                                       | A category, on the Setup tab.                                                            |
    | **Add a price**                                                                        | A price on the product or on each variant.                                               |
    | **Add a selling price, or set it to Not available**                                    | A selling price on each variant named, or its **Availability** set to **Not available**. |
    | **Add an HSN code**                                                                    | An HSN code on the product, on each variant, or on its main category.                    |
    | **No GST rate is known today for HSN …**                                               | The right HSN code: the one named is not on the GST rate list.                           |
    | **Add a primary image**                                                                | A picture in position 1.                                                                 |
    | **Alt text for image 1**                                                               | Alt text for the primary image, in the language named.                                   |
    | **Add a colour for …** / **Add an image for …**                                        | The swatch of a colour or design value.                                                  |
    | **Choose a template for options that need measurements**                               | An add-on template for a value marked Needs measurements.                                |
    | **Lead-time text**                                                                     | The estimated delivery text of a made-to-order product.                                  |
    | **The primary image is still being prepared**                                          | Nothing. Wait a moment and try again.                                                    |

4. Press **Go Live**. The software runs the same checks again. When nothing is missing the product is **Live**, the screen says "The product is live.", and the shop and its search show it.

Several products can be put live at once: tick them in **Products › All Products** and choose **Go Live**. Each one gets the same checks; a product with a field empty in any language stays as it is.

## Change a live product

Editing a saved product keeps your work as a **draft of changes**. The shop shows the product as it was until you press **Update Product**. **Discard draft** drops the changes. Each person can keep one draft of changes to a product, and the form says when another admin has one too.

A published product keeps its SKUs.

## Take a product off the shop

| To do this                                                                 | Use                                                                   | What happens                                                                                                                                             |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hide a product from lists while it stays usable in sets and as a free item | **Status** tab › **Show on shop** off                                 | The product stays live and stocked. The shop never lists it and its own page says not found.                                                             |
| Stop selling it for a while                                                | **Status** › **Disabled**, or **Take off shop** on the product list   | The shop stops showing it. It still takes stock.                                                                                                         |
| Stop selling it for good                                                   | **Status** › **Discontinued**, or **Discontinue** on the product list | It leaves the shop at once. After 30 days its photos and details are removed for good; only the name, SKU and past orders remain. This cannot be undone. |

When discontinuing, choose a **Replacement** product if there is one: the old address then forwards to it. Left empty, the old address answers that the page is gone.

## When something is refused

| The screen says                                                                                                          | What it means                                                     | What to do                                                                |
| ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- | ------------------------------------------------------------------------- |
| "Changing a price needs the "Change prices" permission."                                                                 | The save would change a price and you do not hold the permission. | Leave the prices as they were, or ask a person who may price.             |
| "Putting a product live, taking it off the shop or hiding it needs the "Put products live or take them off" permission." | The save would change the status or **Show on shop**.             | Leave them as they were, or ask a person who may publish.                 |
| "This product cannot go live yet:"                                                                                       | A Go Live check failed.                                           | Fill in each gap listed.                                                  |
| "Not saved. The selling price may not be above the MRP."                                                                 | A variant's selling price is higher than its MRP.                 | Lower the selling price or raise the MRP.                                 |
| "Not saved. … has no selling price, so nobody could buy it. …"                                                           | A colour, design or size of a live product has no selling price.  | Type its selling price, or set its **Availability** to **Not available**. |
| "Not saved. … would be on sale with no HSN code, …"                                                                      | The change takes away the only HSN code a piece on sale has.      | Add the code, or take the product off the shop.                           |
| "Not saved. No GST rate is known today for HSN …"                                                                        | The HSN code of a live product is not on the GST rate list.       | Check the code for a typing slip, or take the product off the shop.       |
| "Not saved. A product that was published keeps its SKU: …."                                                              | The SKU of a product that has been live cannot change.            | Keep the SKU.                                                             |
| "An HSN has 4, 6 or 8 digits."                                                                                           | The HSN code typed has another length.                            | Correct it.                                                               |
| "Use lowercase letters, numbers and hyphens only"                                                                        | The URL slug has other characters.                                | Correct it.                                                               |
| "Not saved. Only a live product can be made to order."                                                                   | **Made to order** is switched on before the product is live.      | Put the product live first.                                               |
| "Not saved. Enter the lead time for a made-to-order product."                                                            | A made-to-order product has no estimated delivery text.           | Write it on the Shipping tab.                                             |
| "Another admin has a draft of changes to this product from …"                                                            | Someone else is changing the product too. It does not stop you.   | Agree who changes what before you press **Update Product**.               |
| "… needs a name in this language"                                                                                        | An option value has no name in the language chosen.               | Type its name.                                                            |
| "No swatch picture yet. Go Live needs one."                                                                              | A colour or design value has no swatch.                           | Pick or cut a swatch for it.                                              |

## Behind this guide

- [Products](../admin/products.md): the product form tab by tab, options and variants, prices, HSN and the Go Live checks.
- [Catalogue setup](../admin/catalogue-setup.md): categories, attributes, tags and the catalogue's structure.
- [Product bulk actions and drafts](../admin/product-bulk-actions-and-drafts.md): Save as draft, drafts of changes and actions on many products.
- [Bundles](../admin/bundles.md): sets and how their price is worked out.
- [Swatch cuts](../admin/swatch-cuts.md): cutting a swatch from a product photo.
- [Media](../admin/media-page.md): uploading and organising photos.
- [Languages](../admin/languages.md): the Language switch and what Go Live needs in each language.
- [Discovery and product configuration](../business-flows/discovery-and-product-configuration.md): how shoppers find and configure a product.
- [Purchases and stock](../admin/purchases-and-stock.md): how stock reaches a product.
