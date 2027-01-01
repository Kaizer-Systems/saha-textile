---
title: Attributes
wide: true
description: Attributes and their values, the reusable lists that product options are picked from, with the attribute form, default role and style, hiding a value, how a renamed or corrected value reaches the products that use it, and the routes.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-31'
search_keywords: attributes attribute values colour size fabric default role style swatch use as a filter hide value search words option groups
source_of_truth:
    - apps/admin/src/app/features/attribute
    - apps/admin/src/app/core/catalog/option-looks.ts
    - apps/api/src/catalog/admin-taxonomy.controller.ts
    - apps/api/src/catalog/taxonomy.service.ts
    - packages/contracts/src/attribute.ts
---

# Attributes

An attribute is a reusable list of values: Colour with Red, Green and Blue; Size with S, M and L; Blouse design with its designs. Attributes are defined once under **Products › Attributes** (`/attribute`) and then picked on each product as option groups. This page describes the attribute screens and what a change to an attribute does to the products that use it. How a product uses its option groups is on [Products](./products.md#options-and-variants).

## Concepts

| Word         | Meaning                                                                                                                                                         |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Attribute    | A named list of values with a code. The code is made from the English name on creation and never changes.                                                       |
| Value        | One entry of the list, with a name per language, an address word, and optionally a second line, a colour, a swatch picture and search words.                    |
| Default role | What an option group made from this attribute does on a product until the product says otherwise: variation, add-on, filter and product fact, or bundle option. |
| Style        | How the shop draws the values. Also only a default: a product may choose another look for its own group.                                                        |

A product holds its own copy of each value it offers, with its own swatch picture and price. The attribute supplies the names and the defaults.

## The list

Columns: **Name** and the date the attribute was created, with search. **Add Attribute** needs `attribute.create`; the row's Edit needs `attribute.edit` and Delete needs `attribute.destroy`. Reading the list needs `attribute.index` (See attributes and measurements).

## The form

`/attribute/create` and `/attribute/edit/:id`. The Language switch changes the language of the attribute's name and of every value's name and second line.

| Field               | Rule                                                                                                                                                        |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Attribute Name**  | Required in English. Per language.                                                                                                                          |
| **Default role**    | **Filter and product fact**, **Variation: creates a row per value**, **Add-on: an extra choice** or **Bundle option**.                                      |
| **Style**           | One of the twelve looks, with a preview that changes as a style is picked. A colour look gives every value a colour box; a picture look gives it a picture. |
| **Use as a filter** | On: the attribute may be offered as a filter on category pages. The list beside it is the look the filter starts with: checkbox, swatch, chips or radio.    |

Each value has:

| Field                      | Rule                                                                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Colour                     | Shown for colour looks. A six-digit hex colour.                                                                                       |
| **Attribute Value**        | The name, per language. The English name is required.                                                                                 |
| **Second line (optional)** | Per language, for example "Medium" under "M". Drawn by the Size V2 look.                                                              |
| **URL slug**               | Edited in English only. A value's code is taken from it when the value is first saved, and stays.                                     |
| **Search words**           | Other spellings and words in any language that should find the value.                                                                 |
| Swatch picture             | Shown for picture looks. A default picture from the Media Library, which can be cut to a square; see [Swatch cuts](./swatch-cuts.md). |
| **Hide** / **Show**        | On a saved value. A hidden value stays on the products that use it and is not offered to other products.                              |
| **Remove**                 | On a value that has never been saved: its row goes. A saved value is hidden instead.                                                  |

**Add Value** adds a row.

## What a save does to products

- The attribute's name and each value's name, in every language, are copied onto every product that uses them.
- A corrected colour, default swatch picture or second line goes to the products whose value still has what the attribute had before. A colour or a picture that a product chose itself stays, and the second line is compared for each language by itself. A picture and its cut count as one choice.
- A product's own choices for the group (its role, its look, its base value, its prices, its picked values) are left as they are.
- The attribute, these copies, the request to send each of the products to search again and the line in the edit log are saved together or not at all. Nothing else of a product is written: whatever somebody else saves to it at the same moment stays.
- A product form that was open meanwhile doesn't bring the old names back: a product's own save takes them from the attribute ([Products](./products.md#options-and-variants)), and so does a copy of a product.
- A value that a product uses cannot be removed: the save is refused and names the values to hide instead. The same holds for a value that somebody is just adding to a product: the product's save and the attribute's wait for one another.
- A hidden value keeps its chip on the product form, marked as hidden, until someone takes it out there. Taking out a value of a variation switches its variant off, whatever stock it has. To sell that stock again, on the product form's **Inventory** tab pick the value under **Values** and set its variant's **Availability** to Available under **Variants**; one save takes both. A hidden value is offered there again only after **Show** is pressed on it here.
- A default swatch picture that the save replaces is deleted once nothing uses it, when it was a swatch cut.

An attribute that any product uses cannot be deleted.

## API

| Method   | Path                              | Permission                             | What it does                                                                                         |
| -------- | --------------------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `GET`    | `/admin/catalog/attributes`       | `attribute.index`                      | Every attribute and its values                                                                       |
| `POST`   | `/admin/catalog/attributes`       | `attribute.create` or `attribute.edit` | Adds an attribute (asks `attribute.create`), or saves the one with that code (asks `attribute.edit`) |
| `DELETE` | `/admin/catalog/attributes/:code` | `attribute.destroy`                    | Deletes an attribute no product uses                                                                 |

| Refusal                       | Cause                                                 |
| ----------------------------- | ----------------------------------------------------- |
| `400 english_name_needed`     | An empty English name                                 |
| `400 attribute_values_in_use` | Removing a value a product offers; `params` name them |
| `400 attribute_in_use`        | Deleting an attribute in use                          |
| `404 attribute_not_found`     | Deleting a code that does not exist                   |

Saves and deletions write the audit lines `catalog.attribute.save` and `catalog.attribute.delete`. Attributes live in the `attributeDefinitions` collection; the shape is `AttributeDefinition` in `packages/contracts/src/attribute.ts`.

## Limitations

- A value can carry the attribute's own base mark (`isBase`), the one that means "none" (No Stitching, No Design). The form has no field for it: a value added here never carries it, and a value that already does keeps it. A product does not depend on it: **Base value** on the product form chooses the base value of an add-on group among the values the product offers, and an attribute's marked value is only where that choice starts. See [Products](./products.md#saree-stitching-and-blouse-a-worked-example).
- Adding an attribute goes through the same route as saving one. The route opens for `attribute.create` or `attribute.edit`, and the save asks for the one its attribute needs: `attribute.create` when no attribute has that code yet, `attribute.edit` when one has.
- After a change, the first 200 products that use the attribute are sent to search inside the request; the worker sends the rest within its next passes, so search can show the old name for a few minutes (see [Change queue](../backend/search-index.md#change-queue)).
