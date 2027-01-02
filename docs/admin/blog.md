---
title: Blog screens
wide: true
description: The Blog screens of the admin, with the post list and its actions, the post form field by field, blog categories and tags, the permissions each screen asks for and the routes behind them.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2027-01-02'
search_keywords: blog posts all blogs add blog cover image summary article publish date sticky featured author go live take off shop blog categories blog tags
source_of_truth:
    - apps/admin/src/app/features/blog
    - apps/api/src/blog/admin-blog.controller.ts
    - packages/contracts/src/blog.ts
---

# Blog screens

The **Blog** group of the admin menu holds three screens: **All Blogs**, **Categories** and **Tags**. Staff write posts here, and the shop shows a post once it is live and its publish date has come. This page describes the screens, their fields and their routes. The rules a post passes before it goes live, how its article is cleaned, and what the shop shows are on [Blog](../business-flows/blog.md).

## All Blogs

`/blog` lists every post, whatever its status, with search and paging.

| Column           | Shows                                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------- |
| **Image**        | The cover                                                                                   |
| **Title**        | The English title                                                                           |
| **Publish date** | The date the post shows from                                                                |
| **Status**       | A switch: on for a live post. Switching on runs Go Live; switching off takes the post down. |

| Action                     | Needs          | Effect                                                                               |
| -------------------------- | -------------- | ------------------------------------------------------------------------------------ |
| **Add Blog**               | `blog.create`  | Opens the form for a post, which starts as a draft                                   |
| Edit                       | `blog.edit`    | Opens the form                                                                       |
| Go Live                    | `blog.edit`    | Runs the Go Live check on the post and names what stops it                           |
| Delete                     | `blog.destroy` | Deletes the post. A post that was ever published leaves its address answering `410`. |
| **Go Live** (ticked)       | `blog.edit`    | Runs the check on every ticked post                                                  |
| **Take off shop** (ticked) | `blog.edit`    | Turns ticked live posts back into drafts                                             |
| **Delete** (ticked)        | `blog.destroy` | Deletes every ticked post                                                            |

Every action on ticked posts asks for confirmation first. Ticks stay through search and paging, as on every list; see [Product list bulk actions and drafts](./product-bulk-actions-and-drafts.md#ticks-that-stay-every-list).

## The post form

`/blog/create` and `/blog/edit/:id`. The Language switch at the top changes the language of every language-bound field, with the English text shown as a guide.

| Field                                                  | Per language | Rule                                                                                                                                                                                         |
| ------------------------------------------------------ | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Title**                                              | Yes          | Required in English                                                                                                                                                                          |
| **URL slug**                                           | No           | Lowercase letters, numbers and hyphens. Empty on a post that is being added: made from the English title. Changing it keeps the old address working.                                         |
| **Description**                                        | Yes          | The short summary under the title. Empty: the opening of the article.                                                                                                                        |
| **Content**                                            | Yes          | The article, written in the rich-text editor, up to 200,000 characters a language                                                                                                            |
| **Cover image**                                        | No           | A 2:1 picture, at least 2400 × 1200 px, chosen in the Media picker                                                                                                                           |
| **Cover alt text**, **Cover title**, **Cover caption** | Yes          | Saved on the picture itself in the Media Library, so every place the picture shows reads the same words. For a picture chosen on the form, a box left empty keeps the words the picture has. |
| **Select Categories**                                  | No           | Up to 10 blog categories                                                                                                                                                                     |
| **Select Tags**                                        | No           | Up to 30 blog tags                                                                                                                                                                           |
| **Featured**                                           | No           | Marks the post as featured                                                                                                                                                                   |
| **Sticky**                                             | No           | Lists the post before the others                                                                                                                                                             |
| **Author**                                             | Yes          | The byline                                                                                                                                                                                   |
| **Publish date**                                       | No           | Set when the post goes live. Picked in the calendar: an earlier date back-dates the post, a later one, up to the planning horizon, schedules it.                                             |
| **Meta Title**                                         | Yes          | Empty: the title followed by "\| Saha Textile"                                                                                                                                               |
| **Meta Description**                                   | Yes          | Empty: the summary                                                                                                                                                                           |
| **Meta Image**                                         | No           | The picture link previews show. Empty: the cover.                                                                                                                                            |

**Save Blog** or **Update Blog** stores the post without changing whether it is live. A form that was filled before somebody else saved the post, put it live or took it off the shop is not saved over it: the page says "Someone else saved this first. Reload to see their changes." and keeps what was typed. The same goes for a cover word that somebody else has changed on the picture since. **Go Live** on a saved draft runs the check; while anything is missing the form lists it under "This cannot go live yet:", and each line names the field and the language.

## Categories and tags

**Blog › Categories** (`/blog/category`) is the product category screen without the product-only fields: the tree on the left and the form on the right, with a name and a description per language, an address and a status. **Blog › Tags** (`/blog/tag`) is the tag list with a form that has a name and a description per language and an address.

A blog category or tag goes live from its status switch, and only with a name in every language the shop shows. A post needs at least one live category, and every category and tag it uses must be live, before it can go live. Deleting a category or a tag takes it off every post. Their forms, too, are refused when somebody else has saved the category or the tag since they were opened.

Blog categories and tags are separate records from product categories and product tags. Blog categories use the product categories' screen, blog tags have a list and a form of their own, and both share the permission codes of the product ones.

## Permissions

| Screen or action                        | Permission                                                               |
| --------------------------------------- | ------------------------------------------------------------------------ |
| All Blogs                               | `blog.index`                                                             |
| Add a post                              | `blog.create`                                                            |
| Edit, Go Live, Take off shop            | `blog.edit`                                                              |
| Delete a post                           | `blog.destroy`                                                           |
| Blog categories: see, add, edit, delete | `category.index`, `category.create`, `category.edit`, `category.destroy` |
| Blog tags: see, add, edit, delete       | `tag.index`, `tag.create`, `tag.edit`, `tag.destroy`                     |

A screen opened by its address without its permission shows the No access page, and the API checks every request again.

## API

All routes are under `/admin/blog` and are for staff sessions only.

| Method   | Path                 | Permission         | What it does                                        |
| -------- | -------------------- | ------------------ | --------------------------------------------------- |
| `GET`    | `/posts`             | `blog.index`       | Every post, any status                              |
| `GET`    | `/posts/:id`         | `blog.index`       | One post with every language                        |
| `POST`   | `/posts`             | `blog.create`      | Adds a post as a draft                              |
| `POST`   | `/posts/:id`         | `blog.edit`        | Saves the form                                      |
| `POST`   | `/posts/:id/go-live` | `blog.edit`        | Publishes the post, or lists what stops it          |
| `POST`   | `/posts/:id/status`  | `blog.edit`        | The list's switch: Go Live, or take the post down   |
| `DELETE` | `/posts/:id`         | `blog.destroy`     | Deletes the post                                    |
| `GET`    | `/categories`        | `category.index`   | Every blog category                                 |
| `POST`   | `/categories`        | `category.create`  | Adds a blog category                                |
| `POST`   | `/categories/:id`    | `category.edit`    | Saves a blog category                               |
| `DELETE` | `/categories/:id`    | `category.destroy` | Deletes a blog category and takes it off every post |
| `GET`    | `/tags`              | `tag.index`        | Every blog tag                                      |
| `POST`   | `/tags`              | `tag.create`       | Adds a blog tag                                     |
| `POST`   | `/tags/:id`          | `tag.edit`         | Saves a blog tag                                    |
| `DELETE` | `/tags/:id`          | `tag.destroy`      | Deletes a blog tag and takes it off every post      |

The shapes are `BlogPostWrite`, `BlogCategoryWrite`, `BlogTagWrite` and `BlogStatusWrite`, and for the saves of a stored one `BlogPostUpdate`, `BlogCategoryUpdate` and `BlogTagUpdate`, which name the copy the form was filled from (`expectedUpdatedAt`; an older one answers `409 stale_revision`), in `packages/contracts/src/blog.ts`. The public reads the shop uses are listed on [Blog](../business-flows/blog.md#api).
