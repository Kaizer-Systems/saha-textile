---
title: Theme options and Storefront settings
wide: true
description: What the Store Front screens control, with the three groups of Storefront settings (Search, YouTube, Sharing), the Theme Options form, and the settings file the shop reads for its top bar, footer, product page helpers and contact page.
status: scaffolded
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-31'
search_keywords: store front storefront settings theme options show first search youtube sharing share menu x account hashtags site-config top bar footer copyright back to top cart style contact page
source_of_truth:
    - apps/admin/src/app/features/storefront-setting
    - apps/admin/src/app/features/theme-option
    - apps/admin/src/app/data-access/services/theme-option.service.ts
    - apps/admin/public/assets/data/theme-option.json
    - apps/api/src/catalog/admin-search-terms.controller.ts
    - apps/api/src/catalog/search-terms.service.ts
    - apps/api/src/catalog/share-settings.service.ts
    - apps/api/src/catalog/storefront-settings.service.ts
    - apps/api/src/media/admin-content.controller.ts
    - packages/contracts/src/site-settings.ts
    - apps/storefront/public/assets/data/site-config.json
    - apps/storefront/src/app/core/state/site-config.store.ts
    - apps/storefront/src/app/data-access/interfaces/site-config.interface.ts
---

# Theme options and Storefront settings

The **Store Front** group of the admin menu holds the screens that shape the shop as a whole, as opposed to one product or one order. This page describes two of them: **Storefront settings**, a short list of shop-wide switches the API stores and the shop obeys, and **Theme Options**, a form for the shop's look and wording. It also lists what the shop reads from its own settings file, which is where the top bar, the footer and a few product page helpers come from.

It is for staff who set these values and for developers who add a setting or connect one to the shop.

## Where each shop-wide choice lives

| Choice                                                                                | Set in                                      | Stored in                                 | Described on                                         |
| ------------------------------------------------------------------------------------- | ------------------------------------------- | ----------------------------------------- | ---------------------------------------------------- |
| The layout and sections of the home page and other built pages                        | Store Front › Page Builder                  | Layouts in the database                   | [Page Builder](./page-builder.md)                    |
| The home hero and the promo banners                                                   | Store Front › Home banners                  | Content blocks in the database            | [Home banners](./storefront-content.md#home-banners) |
| Categories that show first in search                                                  | Store Front › Storefront settings › Search  | `storefront.search` site setting          | This page                                            |
| The YouTube channel and the home rail                                                 | Store Front › Storefront settings › YouTube | `youtube` site setting                    | [Videos](./videos.md)                                |
| The Share button on product pages, the share menu's apps, the X account and hashtags  | Store Front › Storefront settings › Sharing | `storefront.share` site setting           | This page                                            |
| Logos, the shop's name, social profiles, loading animations, the admin's theme colour | Settings › Brand Kit                        | `brand` site setting                      | [Brand Kit](./brand-kit.md)                          |
| The top bar, the footer's words and links, product page helpers, the contact page     | The shop's settings file                    | `site-config.json`, shipped with the shop | This page                                            |

All four Store Front screens open with `theme_option.index` (See shop front pages).

## Storefront settings

**Store Front › Storefront settings** (`/storefront-setting`) has one tab per group down its left side and one **Save** button for all of them. A tab can be opened directly with `?tab=search`, `?tab=youtube` or `?tab=share`; the admin's header search links to each.

### Search

**Show first** is a list of product categories. When the typed words fit two products equally well, products in these categories come first. With Sarees chosen, "banarasi" lists Banarasi sarees before Banarasi suits, while "banarasi suit" still lists suits first.

Saving a changed list stores it, writes the audit line `storefront.settings.search`, and puts every product on the shop on the search change queue, because the order of any product may change; the worker re-writes them in the search index on its next passes. A Save that leaves the list as it is does none of this. A category that does not exist is refused. How the rule sits among the other ranking rules is on [Storefront search](../storefront/search.md).

### YouTube

The **Channel** handle, **Videos on the home rail**, **Show the rail on the home page**, the **Last refresh** line and **Refresh now**. Saving a change writes the audit line `settings.youtube.update`. The fields, the nightly refresh and what the shop shows are on [Videos](./videos.md#the-channel-feed).

### Sharing

| Field                             | Rule                                                                                                                                                                                                       |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Share button on product pages** | One switch for the whole shop, on at the start. Off: no product page has the Share button, in the page the server sends or in the browser.                                                                 |
| **X account**                     | Letters, digits and underscores, up to 15; a leading `@` is dropped. X posts name it as "via @…". It is the same value as the X profile in the Brand Kit: saving it here changes it there. Empty for none. |
| **Hashtags on X**                 | On: up to three tags from the product's facts are added to X posts only.                                                                                                                                   |
| **Apps in the share menu**        | A tick for each of WhatsApp, Instagram (phones), Facebook, Telegram, Email, X, LinkedIn and Pinterest. The menu keeps its own order. **Link** and **More apps** are always there.                          |

Saving writes the audit line `storefront.settings.share`. Turning the button off shows on the shop within five minutes. The share menu itself, its messages and its pictures are on [Sharing and brand](../storefront/sharing-and-brand.md).

### What Save does

**Save** shows to people who hold `theme_option.edit`. It saves all three tabs in one request and one transaction (`StorefrontSettingsService`): either every tab is saved with its audit line, or none is and the page says what was refused. On success the page says the shop shows the changes within five minutes. **Save** is off until the page is read, so an early press never writes empty fields over what is stored, and while a save is on its way. When the reading failed, reload the page.

A Save goes through only from the page as it stands. It names the `updatedAt` the page was read with (`expectedUpdatedAt`), and an older one is refused with "Someone else saved this first. Reload to see their changes."; what was typed stays. `updatedAt` is the later of two moments: that of the Sharing setting, which every Save writes, and that of the Brand Kit, whose X profile this page shows and changes. What the nightly refresh keeps beside the channel (its ids) is no newer copy.

### Routes

| Method       | Path                         | Permission                                |
| ------------ | ---------------------------- | ----------------------------------------- |
| `GET`, `PUT` | `/admin/storefront-settings` | `theme_option.index`, `theme_option.edit` |
| `GET`        | `/admin/youtube/status`      | `theme_option.index`                      |
| `POST`       | `/admin/youtube/refresh`     | `theme_option.edit`                       |

The shop reads the share settings through `GET /catalog/share-settings`. The shapes are `StorefrontSettingsView` and `StorefrontSettingsWrite`, made of `StorefrontSearchSettings`, `StorefrontShareSettings` and `YouTubeSettingsUpdate`, in `packages/contracts/src/site-settings.ts`.

### Adding a group

1. Add the setting's key and its zod schema to `SITE_SETTING_SCHEMAS` in `packages/contracts/src/site-settings.ts`.
2. Add the group to `StorefrontSettingsTabs` beside it, and its reading and its save to `StorefrontSettingsService`, inside the one step, with an audit line on save (`SettingsLog` in `apps/api/src/infra/settings-log.ts` joins the step).
3. Add the tab to `storefront-setting.html`, its id to `TABS` in `storefront-setting.ts`, and its values to `valuesOf()`, `fill()` and `shown()`.
4. Add the tab to `SECTIONS` in `core/admin-search/admin-search.ts` so the header search finds it; see [Admin search](./search.md#adding-a-page).

## Theme Options

**Store Front › Theme Options** (`/theme-option`) is a form with ten tabs.

| Tab              | Holds                                                                                                                                                                                        |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **General**      | Header logo, footer logo, favicon, site title and tagline, primary colour, Back to Top, Sticky Cart, cart style, language direction, light or dark mode                                      |
| **Header**       | Header layout, Sticky Header, the Topbar switch and its lines, Topbar Dark, support number, Today Deals products, categories                                                                 |
| **Footer**       | Footer style, footer text, address, email, categories, Useful Link and Help Center lists, support number and email, app store links, social links, copyright                                 |
| **Collection**   | The layout of a category page and its banner picture                                                                                                                                         |
| **Product**      | The product page layout, Trending Product, the banner, safe and secure checkout pictures, the order and view prompts, sticky checkout and product bars, social share, Shipping & Return text |
| **Blog**         | Blog style and sidebar, Blog Author, Read More Link                                                                                                                                          |
| **Seller**       | About, Services, Steps and Selling blocks of a seller page                                                                                                                                   |
| **Contact Page** | A picture and four details, each with a label, an icon and a text                                                                                                                            |
| **About Us**     | About, Clients, Team, Testimonial and Blog blocks                                                                                                                                            |
| **SEO**          | Meta title, tags and description; share title, description and picture                                                                                                                       |

The screen is a scaffold. It fills its fields from a file shipped with the admin (`public/assets/data/theme-option.json`), and a notice at its top says that nothing on it is saved. Its **Submit** button, shown with `theme_option.edit`, is switched off: the API has no theme options endpoint. Nothing typed on this screen reaches the shop.

## What the shop reads

The shop loads its own file, `assets/data/site-config.json`, once at start through `SiteConfigStore`. The file has the same sections as the Theme Options form. It is part of the shop's build, so a value changes by editing `apps/storefront/public/assets/data/site-config.json` and releasing the shop. On the server the file is read from disk; see [Page server under load](../storefront/page-server-under-load.md#the-shops-own-files).

The shop uses these values from it:

| Section      | Value                                                         | Effect on the shop                                                                                                      |
| ------------ | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `general`    | `mode`                                                        | Light or dark when the shopper has made no choice; see [Styles, dark mode and fonts](../storefront/styles-and-fonts.md) |
| `general`    | `cart_style`                                                  | `cart_mini` draws the small cart; any other value opens the cart sidebar                                                |
| `general`    | `back_to_top_enable`                                          | Shows the Back to Top button                                                                                            |
| `general`    | `language_direction`                                          | `rtl` lays the page out right to left                                                                                   |
| `header`     | `page_top_bar_enable`, `top_bar_content`, `page_top_bar_dark` | The top bar above the header, its rotating lines, and its dark style                                                    |
| `footer`     | `useful_link`, `customer_service`, `help_center`              | The footer's three link lists; a list with no links is left out                                                         |
| `footer`     | `about_address`, `about_email`                                | The address (with its map link) and email under the footer logo                                                         |
| `footer`     | `support_number`, `support_email`                             | The footer's contact block                                                                                              |
| `footer`     | `footer_copyright`, `copyright_content`                       | The copyright line; `{{year}}` in it shows the running year in India                                                    |
| `footer`     | `social_media_enable`                                         | Shows the social icons, whose addresses come from the Brand Kit                                                         |
| `product`    | `is_trending_product`                                         | Shows the trending products block beside a product                                                                      |
| `blog`       | `blog_author_enable`, `read_more_enable`                      | The author line and the Read more link on blog cards                                                                    |
| `contact_us` | `contact_image_url`, `detail_1` to `detail_4`                 | The Contact Us page's picture and its four details                                                                      |

The remaining values in the file (logos, site title, colours, header and footer styles, page layouts, the seller and About Us blocks, the SEO fields, the product page's shipping and return text) are not read. Logos, the shop's name and the share picture come from the [Brand Kit](./brand-kit.md); page titles and descriptions come from each page's own data; the product page's Delivery & Return pop-up shows the Refund & Returns page from [Pages](./pages.md).

## Limitations

- Theme Options saves nothing, and the admin's file and the shop's file are separate copies. A value on the Theme Options screen may differ from what the shop shows.
- The values the shop reads from `site-config.json` change only with a release of the shop.
- `product.safe_checkout` and `product.secure_checkout` are off in the shop's file, so neither block shows on a product page. The [payment logos](../storefront/sharing-and-brand.md#payment-logos) at the bottom of every page have no switch.
