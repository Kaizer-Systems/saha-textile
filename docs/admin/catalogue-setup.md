---
title: Catalogue setup
wide: true
description: Categories and their tree, the staff-only product tags, add-on templates (the Measurements screen), and Redirects — the Products menu pages that set up how the catalogue is organised and how old shop addresses keep working.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/admin/src/app/features/category
    - apps/admin/src/app/features/addon-template
    - apps/admin/src/app/features/redirect
    - apps/admin/src/app/features/tag
    - apps/admin/src/app/data-access/services/category.service.ts
    - apps/admin/src/app/data-access/services/addon-template.service.ts
    - apps/admin/src/app/data-access/services/redirect.service.ts
    - apps/admin/src/app/data-access/services/product-tag.service.ts
    - apps/api/src/catalog/admin-taxonomy.controller.ts
    - apps/api/src/catalog/taxonomy.service.ts
    - apps/api/src/catalog/hsn-rate-check.service.ts
    - apps/api/src/catalog/admin-product-tags.controller.ts
    - apps/api/src/catalog/product-tags.service.ts
    - apps/api/src/catalog/admin-addon-templates.controller.ts
    - apps/api/src/catalog/admin-redirects.controller.ts
    - apps/api/src/catalog/catalog.service.ts
    - apps/api/src/catalog/old-addresses.ts
    - packages/contracts/src/catalog-write.ts
    - packages/contracts/src/attribute.ts
    - packages/contracts/src/product-tag.ts
    - packages/contracts/src/seo-redirect.ts
    - packages/contracts/src/category-placement.ts
    - packages/core-domain/src/catalog/category-places.ts
---

# Catalogue setup

Under **Products** in the sidebar, four pages set up the catalogue around the products themselves: **Categories**, **Tags**, **Add-on templates** (also reachable as **Measurements**) and **Redirects**. This page is for staff who organise the catalogue and for developers who change these screens or their API. The product form is described in [Products](./products.md) and the product list in [Product bulk actions and drafts](./product-bulk-actions-and-drafts); shipping charges on a category are described in [Shipping](./shipping).

## Categories

**Categories** (`/category`, `category.index`) shows the category tree on the left and the category form on the right. The tree has a search box and expands level by level. Each node has **Edit** and **Delete** icons. The form needs `category.create` on the create page and `category.edit` on `/category/edit/:id`.

A category belongs to one parent, or to none for a top-level category. It may also appear under further parents. Every category has one main address built from the slugs of its main path; the other places are extra placements.

### The form

| Field                              | Rule                                                                                                                                                                                                |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**                           | Required in English. Other active languages are written with the Language switch; each shows the English text as a guide.                                                                           |
| **URL slug**                       | Lowercase letters, digits and hyphens. The same in every language. Another category already using it is refused.                                                                                    |
| **Description**                    | Per language.                                                                                                                                                                                       |
| **Select Parent**                  | The parent category. A category can't sit under itself or under one of its own descendants.                                                                                                         |
| **Also appears under**             | Extra parents. The main address stays the first one.                                                                                                                                                |
| **HSN**                            | Optional, 4, 6 or 8 digits. Products in the category take it unless they carry their own.                                                                                                           |
| **Can be returned**                | **Yes** or **No**. The default for products in the category; a product may override it.                                                                                                             |
| **Shipping**                       | Domestic charge per unit, international first-unit and further-unit charges, default weight and box. An empty field follows the parent category, then the shop default. See [Shipping](./shipping). |
| **Image**, **Icon**                | One picture each, chosen or uploaded through the Media picker (profiles `category_3x4` and `square_1x1`).                                                                                           |
| **SEO title**, **SEO description** | Per language.                                                                                                                                                                                       |

Changing a saved category's HSN asks **Also update the products?**. The answer comes from `GET /admin/catalog/categories/:id/hsn-impact`: the count of products that follow the category's code, and the list of products that carry their own code and stay as they are. Choosing **Update** sets the new code on the products whose main category is this one and whose HSN is empty or the category's old code; one that is given a code of its own at the same moment keeps it. When the count can't be read, the category is not saved, so its products are never left on the old code unasked.

A category is saved with any HSN, and warns when the code has no GST rate today: the answer's `hsnWithoutRate` gives the code, how many products take it from this category, and how many of those are live. Those products can't be invoiced until the code is put right, so the live ones are listed on the [Worklist](./worklist.md) and the others can't go live ([HSN and GST](./products.md#hsn-and-gst)).

### What a save does

`POST /admin/catalog/categories` creates and `POST /admin/catalog/categories/:id` updates. In one transaction the API writes the category, syncs its placements, gives every address that changed because of a move or a slug rename a 301 redirect from the old path to the new one (reason `category_move`), so old links keep working, and writes the audit line `catalog.category.save`, with the HSN and returnable changes in its details. The category and its old addresses are saved together, or neither is.

A form filled before somebody else saved the category is refused (`409 stale_revision`): the page says "Someone else saved this first. Reload to see their changes." and keeps what was typed. Moving a category also saves the categories under it, so an open form of one of them is refused too.

A category keeps the line of the categories above it (`ancestors`, `path`, `depth`), a copy of what the parents say. `categoryPlaces` in core works it out from `parentId` alone. A category given another parent takes every category under it along in the same transaction, so a product two or three levels down takes the delivery charges, zone prices, sales and coupons of its new parents as soon as the save commits. The save reads the tree inside its transaction and holds the parents it stands on, so two moves at the same moment never make a circle: the second one starts from what the first saved, and is refused when it would put a category under itself (`category_under_itself`).

Only the main place moves. A place under **Also appears under** stays where it is, with what stands under it, until that parent is taken off the list. A save compares the main place with the category itself, so a place that stands wrong is put right by opening the category and saving it with the right parent.

What else holds a category's place follows by a queue asked for in the same transaction: the search entries of the products in the moved categories, and the [Insights](./insights.md) rows of the orders that sold from them. The search words and sale prices the API keeps in memory are read again after the commit.

A product's shop search entry holds the names of its categories, so a change to a category's name in any language refreshes the search entry of every product filed under it, whatever its status. The products join the search change queue in the save's own transaction, as a product save does, and the first 200 are sent to search straight after the commit; the rest and whatever search refuses wait for the worker (see [Change queue](../backend/search-index.md#change-queue)).

A parent that is not there refuses the save (`picked_category_not_found`), under **Parent** as well as under **Also appears under**. A place left behind under a category that was deleted is the exception: the next save of what stands there takes it away.

### Deleting a category

`DELETE /admin/catalog/categories/:id` is refused, in this order, while:

1. the category has child categories (`category_has_children`);
2. other categories also appear under it (`category_is_second_parent`). Their main parent is another one, so the message names them: open each and take this category off **Also appears under**;
3. products of any status are filed in it (`category_has_products`);
4. something else still names it (`category_in_use`).

The last refusal sends an issue for each kind of thing with their names, so the message says what and which: "Sale: Puja; Coupon: SILK10 (not in use at present); Page: Home › Winter". Take the category out of each first.

| What names the category                                            | Until when                                                                               |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| A sale                                                             | It has ended or was cancelled                                                            |
| A launch                                                           | It has put its items live or was cancelled                                               |
| A coupon for chosen categories                                     | Its last minute, also while it is switched off                                           |
| A price zone's rule, by what it is for or by a condition           | The rule's last minute, also while it is switched off, or until the zone is archived     |
| A delivery exception for the category                              | It is removed                                                                            |
| A delivery or commission rule set with a condition on the category | The working copy and the active version name it no more, also when it is applied nowhere |
| A set with a step filled from the category                         | The set's product is discontinued                                                        |
| A live question under **FAQs**                                     | It is a draft                                                                            |
| A search word, live or not, and **Show first**                     | It is taken out                                                                          |
| A page's layout with a product row from the category               | The draft names it no more, and neither does what shoppers see now or later              |

`category-uses.ts` in core tells which categories each of these holds. Draft events and words, coupons and rules that are switched off, sets that are not live, rule sets applied nowhere and layouts only the draft of which names the category are said to be not in use at present, so that staff look for them in the right place. What has ended is no reason to refuse; put to use again, for example a coupon with a new last day or an archived zone brought back, it names the category anew, and its save is refused when the category is gone.

A discontinued product whose visitors are sent to the category's page doesn't stop the deletion either. From then on it stands as with no page chosen: its old address answers that the product is gone.

Its places in the menu, the category and the audit line `catalog.category.delete` go in one transaction, which looks for all four inside itself. Whatever names a category holds it in its own transaction: a category put under it, a product newly filed in it by its form, by a set's page, by a copy or from a line of a supplier's bill, and everything in the table above. At the same moment as a deletion only the first of the two goes through:

- A product's form or a set's page is refused with `product_category_missing`, a draft made from a bill's line is not made, and a copy leaves the category out.
- A coupon, a price zone, a rule set, a set's steps, a question, a search word and **Show first** are refused with `picked_category_not_found`, a sale or launch with `unknown_item`, and a delivery exception with `unknown_category`.
- A page's layout is saved all the same, as a layout may hold a row that shows nothing yet. The builder says beside the row that the category is gone.

A save that leaves a product's categories as they are holds nothing, so such saves never wait for each other. A question, a search word and **Show first** that still name a category deleted before this check existed lose it at their next save, because their forms leave it out.

| Method and path                                | Permission         |
| ---------------------------------------------- | ------------------ |
| `GET /admin/catalog/categories`                | `category.index`   |
| `POST /admin/catalog/categories`               | `category.create`  |
| `GET /admin/catalog/categories/:id/hsn-impact` | `category.edit`    |
| `POST /admin/catalog/categories/:id`           | `category.edit`    |
| `DELETE /admin/catalog/categories/:id`         | `category.destroy` |

Categories live in `categories`; their addresses in `categoryPlacements`. The contract is `AdminCategoryWrite` and `AdminCategoryRow` in `catalog-write.ts`, and `CategoryPlacement` in `category-placement.ts`. The same tree and form components also serve blog categories; see [Blog](/business-flows/blog).

## Tags

A tag is a word staff put on products to group them in ways the shop's categories do not, such as "Puja 2027" or "Photo shoot 3". Tags are for staff only: no shop page, public route, search entry or feed carries one. A product can have any number of tags, and there can be any number of tags.

A tag does five jobs:

- it filters the product list, and the list's search box finds products by a tag's name;
- it chooses the products of a sale or the draft products of a launch ([Launch and sale events](../business-flows/events.md#sale-rules-and-pricing));
- it chooses what a coupon covers ([Coupons](./coupons.md#the-builder));
- it fills a product row of a page ([Page Builder](./page-builder.md));
- it is put on or taken off many products at once ([Product list bulk actions and drafts](./product-bulk-actions-and-drafts.md#tags-on-many-products)).

**Products › Tags** (`/tag`, `tag.index`) lists **Name**, **Products**, **Used in** and **Created At**. The number of products opens the product list filtered to that tag. **Used in** names each sale, launch and coupon that chooses its items by the tag and is still to come or running, and each page's layout with a product row by it; a dash means none. Below desktop width (1200 pixels) each tag is a small card with the same facts, its tick box and its actions.

- **Add** (`/tag/create`, `tag.create`) and **Edit** (`/tag/edit/:id`, `tag.edit`) hold a **Name** (up to 60 characters) and a **Description** (up to 500). Staff who hold `tag.create` can also add a tag from the Tags box of a product, a set or many products at once: when no tag on the list has the typed letters, Enter adds the name as a tag.
- **Renaming** shows everywhere at once. Products, sales, launches, coupons and a page's product rows keep the tag's id, never its name.
- Two names that differ only in capital letters or spaces are one tag. The second is refused with `product_tag_name_taken` (`409`).
- **Delete** (`tag.destroy`) asks first and says how many products the tag comes off; the products stay as they are. A tag used by a draft, scheduled or running sale, by a draft or scheduled launch, by a coupon that has not ended, or by a product row of a page's layout is refused with `product_tag_in_use` (`409`), which names what uses it and links there. A layout counts with its draft, with what shoppers see now or will see by the schedule, and with a Go Live that waits for pictures (`layoutsNaming`); a version only **History** still holds does not.

A save names the `revision` it was made from, so a second person's older copy is refused with `product_tag_changed` (`409`). A save that newly names a tag (a product's, a sale's or launch's, a coupon's) holds that tag inside its own transaction, so a tag can not be deleted in the same moment.

| Method and path                   | Permission                                                    |
| --------------------------------- | ------------------------------------------------------------- |
| `GET /admin/catalog/tags`         | `tag.index`                                                   |
| `GET /admin/catalog/tags/options` | `tag.index`, `product.index`, `event.index` or `coupon.index` |
| `GET /admin/catalog/tags/:id`     | `tag.index`                                                   |
| `POST /admin/catalog/tags`        | `tag.create`                                                  |
| `POST /admin/catalog/tags/:id`    | `tag.edit`                                                    |
| `DELETE /admin/catalog/tags/:id`  | `tag.destroy`                                                 |

Tags live in `productTags`, with a unique key on the folded name; a product holds the ids in `tags`. Each change is audited (`catalog.product_tag.create`, `catalog.product_tag.save`, `catalog.product_tag.delete`, and `catalog.product_tag.bulk` for many products at once). Blog tags are a separate list, shown to readers and managed under [Blog](./blog.md#categories-and-tags); both lists ask for the same `tag.*` codes.

## Add-on templates and Measurements

A template describes a priced add-on (for example stitching) and what the customer must measure for it. The sidebar has two entries, **Measurements** (`/measurement`) and **Add-on templates** (`/addon-template`). Both open the same screen and need `product.index`. Saving a template asks for `product.edit` and `product.price` together, so the create and edit pages, the Create link and a row's Edit need both; Delete needs `product.edit`.

The list shows **Name**, **Code** and **Price**, with search, and the row actions **Edit** and **Delete**. **Create** and **Edit** open the form:

- **Name** per language (required in English), **Code** (the template's key: a code that exists can't be added again, and a saved template's code can't be changed) and **Price**, in whole rupees. A product may override the price.
- **Add Measurement** adds a field. Each field has a label per language (the English label makes its code), a unit (inches or centimetres), **Min**, **Max** and **Step**. An empty range allows any value. A range must have **Min** below **Max** and divide evenly by the step.
- **Size guide**: rows of a **Size** and a value for each measurement. It is written once and shown on every product that uses the template. Leaving it empty hides the link on the product page.

A template that a product uses can't be deleted (`409 addon_template_in_use`, with how many products and the first SKUs); drafts count, a discontinued product does not. Give those products another template first. The count and the delete are one transaction, and a product's save that newly names a template holds it in its own, so neither passes the other; a save that names a template already deleted is refused (`400 addon_template_missing`). Should a product still name a template that is gone, Go Live refuses it, the shop leaves its made-to-measure options off the page, and the [Worklist](./worklist.md) lists it while it is live.

A product points at its template with `addonTemplateCode`. The customer's measurements are saved on the cart line.

| Method and path                               | Permission                         |
| --------------------------------------------- | ---------------------------------- |
| `GET /admin/catalog/addon-templates`          | `product.index`                    |
| `POST /admin/catalog/addon-templates`         | `product.edit` and `product.price` |
| `DELETE /admin/catalog/addon-templates/:code` | `product.edit`                     |

`POST` saves by code, so an edit replaces the template. It names the copy its form was filled from (`expectedUpdatedAt`, `null` for a new one): when somebody else has saved the template since, or a new one takes a code that exists, it is refused (`409 stale_revision`), the page says "Someone else saved this first. Reload to see their changes." and what was typed stays. A template carries its price, so saving one needs `product.price` as well as `product.edit`. Saves and removals are audited (`catalog.addon-template.save`, `catalog.addon-template.remove`). Templates live in `addonTemplates`. When the Settings › Languages screen links here with a missing language, only the templates lacking that language are listed.

## Redirects

**Redirects** (`/redirect`, `product.index`) lists every redirect the shop applies to an old address, with **Path**, **Status**, **Target**, **Reason**, **Entity** and **Updated**. A **Reason** filter offers **All**, **Rename**, **Discontinue**, **Category moved**, **Category archived**, **Legacy** and **Manual**, and the Reason column uses the same words; both come from one list (`REDIRECT_REASONS`). The search box reads the path, the target and the reason's words.

**Create** opens the form with **Path**, **Status** and, for 301 and 302, **Target**. The create and edit pages need `product.edit`:

| Status | Meaning                                 | Target   |
| ------ | --------------------------------------- | -------- |
| `301`  | Moved for good                          | Required |
| `302`  | Moved for now                           | Required |
| `410`  | Gone; the page was withdrawn on purpose | None     |

The reason of a hand-made row is `manual`. The system writes rows too: `slug_change` when a product's slug changes (a blog post's slug change writes one as well), `category_move` when a category moves or its slug changes, `product_archived` when a product is discontinued, and `legacy_woo` for addresses of the earlier WooCommerce shop. A row with reason `slug_change`, `category_move`, `product_archived` or `category_archived` keeps its path when edited; only where it leads can change. The reason is never taken from the request: a row keeps the one it was written with, and a row somebody adds is `manual`. The Release Console's search-engine screen can open **Create** with `?source=/missing/path` to start from a page that was not found.

Saving is by source path, so editing a row replaces it. A form filled before somebody else saved the row is refused (`409 stale_revision`), and so is a new row for a path that has one: the page says "Someone else saved this first. Reload to see their changes." and keeps what was typed. Saved under another path, an edited row becomes a new one. Rows that pointed at the saved path are repointed, which keeps every old address one hop from its page, also when two people save at once: one save is then worked out again on the other's. A redirect that would loop is refused (`redirect_would_loop`), and the screen says why.

An address that is a page on the shop leads nowhere else. When a product, a category (with every category under it) or a blog post takes an address that has a row, because it had that address before or another page left it, the row goes in the same transaction, and the address left behind leads to the new one. A row somebody typed goes too; the audit line `catalog.redirect.remove` names the address and where it led. While the page is a draft, or is kept off the shop, the row stays, and goes when the page comes onto the shop. The rules are in `apps/api/src/catalog/old-addresses.ts`, the same for all three.

| Method and path                                | Permission      |
| ---------------------------------------------- | --------------- |
| `GET /admin/catalog/redirects`                 | `product.index` |
| `POST /admin/catalog/redirects`                | `product.edit`  |
| `DELETE /admin/catalog/redirects?sourcePath=…` | `product.edit`  |

Rows live in `seoRedirects`. The contract is `SeoRedirectWrite` in `seo-redirect.ts`; it rejects a 301 or 302 without a target and a 410 with one.

## Limitations

- Add-on templates and redirects are guarded by the product permissions (`product.index`, `product.edit` and, for saving a template, `product.price`), not by codes of their own.
