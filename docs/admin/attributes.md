---
title: Attributes
wide: true
description: Attributes and their values, the reusable lists that product options are picked from, with the attribute form, default role and style, hiding a value, how a renamed or corrected value reaches the products that use it, and the routes.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2027-01-02'
search_keywords: attributes attribute values colour size fabric default role style swatch use as a filter hide value search words option groups
source_of_truth:
    - apps/admin/src/app/features/attribute
    - apps/admin/src/app/core/catalog/colour-names.ts
    - apps/admin/src/app/core/catalog/option-looks.ts
    - apps/admin/src/app/shared/pipes/swatch-fill.pipe.ts
    - apps/api/src/catalog/admin-taxonomy.controller.ts
    - apps/api/src/catalog/taxonomy.service.ts
    - packages/contracts/src/attribute.ts
    - packages/core-domain/src/catalog/attribute-changes.ts
    - packages/core-domain/src/catalog/attribute-values.ts
---

# Attributes

An attribute is a reusable list of values: Colour with Red, Green and Blue; Size with S, M and L; Blouse design with its designs. Attributes are defined once under **Products › Attributes** (`/attribute`) and then picked on each product as option groups. This page describes the attribute screens and what a change to an attribute does to the products that use it. How a product uses its option groups is on [Products](./products.md#options-and-variants).

## Concepts

| Word         | Meaning                                                                                                                                                         |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Attribute    | A named list of values with a code. The code is made from the English name on creation and never changes.                                                       |
| Value        | One entry of the list, with a name per language, an address word, and optionally a second line, one to four colours, a swatch picture and search words.         |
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
| Colour                     | Shown for colour looks. One to four colours, drawn in one circle; see [A value of several colours](#a-value-of-several-colours).      |
| **Attribute Value**        | The name, per language. The English name is required.                                                                                 |
| **Second line (optional)** | Per language, for example "Medium" under "M". Drawn by the Size V2 look.                                                              |
| **URL slug**               | Edited in English only. A value's code is taken from it when the value is first saved, and stays.                                     |
| **Search words**           | Other spellings and words in any language that should find the value.                                                                 |
| Swatch picture             | Shown for picture looks. A default picture from the Media Library, which can be cut to a square; see [Swatch cuts](./swatch-cuts.md). |
| **Hide** / **Show**        | On a saved value. A hidden value stays on the products that use it and is not offered to other products.                              |
| **Remove**                 | On a value that has never been saved: its row goes. A saved value is hidden instead.                                                  |

**Add Value** adds a row.

The form is saved from the attribute it was filled from. When somebody else has saved that attribute since, the save answers "Someone else saved this first. Reload to see their changes." and changes neither the attribute nor a product; what was typed stays on the form. A new attribute whose name gives a code that is in use is refused the same way, so it never takes the place of the one there is.

### A value of several colours

A value such as "Black and green" has up to four colours in one circle. The colour box of the first one is always there. **+** beside it adds another, and the cross beside a colour takes it off again. With several colours, the circle as the shop draws it stands beside the boxes:

| Colours        | The circle                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------------------ |
| One            | Filled with it.                                                                                                    |
| Two            | Halves that meet at a "/" line: the first colour top left, the second bottom right.                                |
| Three or four  | Equal slices from the top, clockwise. With four, the first is top right, then bottom right, bottom left, top left. |
| More than four | Not possible in a circle. Pick a picture look and give the value a picture.                                        |

A thin white line stands between two colours. The order is the order of the boxes: to change it, take a colour off and add it again, and it stands last. A value has each colour once.

The colours propose the value's name in every language the admin has words in, and a new value's **URL slug** with it: "Black and green", "কালো ও সবুজ", `black-green`. A colour is called what the attribute's own value of just that colour is called, otherwise by the nearest of 25 common colour names. A black, a grey or a white with no hue, or only a hint of one, is always called White, Silver, Grey or Black, never by the name of a hue.

- The proposed name is filled in while the name is empty or still the one proposed before, in each language by itself. A name that somebody typed stays.
- On a saved value, a second colour changes a name that was the colour's own word ("Black" becomes "Black and green"). Its slug and code stay, as products and links use them.
- A saved value of one colour keeps its name when that colour is corrected.

The first colour is stored as `hex` and the others, in order, as `moreHex`. A value of one colour has no `moreHex`, so every value from before looks and is stored as it was. The shop and the admin each work the circle out themselves (`swatchFill`), and both are tested against the same drawings in `scripts/test-support/swatch-cases.json`.

## What a save does to products

- The attribute's name and each value's name, in every language, are copied onto every product that uses them.
- A corrected colour, default swatch picture or second line goes to the products whose value still has what the attribute had before. A colour or a picture that a product chose itself stays, and the second line is compared for each language by itself. A picture and its cut count as one choice, and so do all the colours of a value: a product takes every one of them, or keeps all of its own.
- A product's own choices for the group (its role, its look, its base value, its prices, its picked values) are left as they are.
- Nothing else of a product is written: whatever somebody else saves to it at the same moment stays.
- A product form that was open meanwhile doesn't bring the old names back: a product's own save takes them from the attribute ([Products](./products.md#options-and-variants)), and so does a copy of a product.
- A value that a product uses cannot be removed: the save is refused and names the values to hide instead. The same holds for a value that somebody is just adding to a product: the product's save and the attribute's wait for one another.
- A hidden value keeps its chip on the product form, marked as hidden, until someone takes it out there. Taking out a value of a variation switches its variant off, whatever stock it has. To sell that stock again, on the product form's **Inventory** tab pick the value under **Values** and set its variant's **Availability** to Available under **Variants**; one save takes both. A hidden value is offered there again only after **Show** is pressed on it here.
- A default swatch picture that the save replaces is deleted once nothing uses it, when it was a swatch cut. One that a product still to follow shows stays until the nightly sweep.

An attribute that any product uses cannot be deleted.

### When the products follow

Any number of products can use an attribute, so its save does not write them. The attribute, the line in the edit log and a note of what its products have to follow (`attributeChanges`) are saved together or not at all. The products then follow in id order, 500 in a database step of their own:

- **The first 500 at once**, right after the save and before its answer. In a small shop that is every product.
- **The rest in the background.** The worker's job `attribute-changes` runs every 30 seconds and goes on for up to 20 seconds, part after part.
- **A part is whole.** The products of a part, the request to send them to search and how far the change has come are saved together. A worker that stops leaves the part before it as the last one, and the next run goes on from there. Two runs at the same moment write each product once.
- **A part is short**, so staff who save one of its products at that moment wait for less than a second.

Until its turn has come, a product shows all of the old: the old name with the old shade, picture and second line. Afterwards it shows all of the new. No page shows a new name beside an old shade. The shop's filters know a value by its code, so the value stands there once and counts every product.

- **The attribute is saved again meanwhile.** The products that have not followed go straight to the newest names and looks. Those that had followed the first change follow the second. Every product ends as the attribute was saved last.
- **A product is saved or copied before its turn.** Its own save takes the newest names and the corrected looks at once.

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

Saves and deletions write the audit lines `catalog.attribute.save` and `catalog.attribute.delete`. Attributes live in the `attributeDefinitions` collection, and the changes that products have yet to follow in `attributeChanges`, which is empty most of the time; the shape is `AttributeDefinition` in `packages/contracts/src/attribute.ts`.

## Limitations

- A value can carry the attribute's own base mark (`isBase`), the one that means "none" (No Stitching, No Design). The form has no field for it: a value added here never carries it, and a value that already does keeps it. A product does not depend on it: **Base value** on the product form chooses the base value of an add-on group among the values the product offers, and an attribute's marked value is only where that choice starts. See [Products](./products.md#saree-stitching-and-blouse-a-worked-example).
- Adding an attribute goes through the same route as saving one. The route opens for `attribute.create` or `attribute.edit`, and the save asks for the one its attribute needs: `attribute.create` when no attribute has that code yet, `attribute.edit` when one has.
- After a change, the first 200 products that use the attribute are sent to search inside the request; the worker sends the rest within its next passes, so search can show the old name for a few minutes (see [Change queue](../backend/search-index.md#change-queue)).
