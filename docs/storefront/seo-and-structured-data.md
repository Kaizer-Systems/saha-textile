---
title: SEO and structured data
wide: true
description: What the shop tells search engines and link previews on each page, the titles, descriptions, canonical and language alternates, robots rules, the sitemap, structured data per page type, short addresses and old-address redirects.
status: implemented
audience: [beginner, frontend, backend]
last_verified: '2027-01-02'
search_keywords: seo title meta description canonical hreflang x-default alternate robots noindex sitemap robots.txt structured data json-ld schema.org product productgroup offer breadcrumb faqpage itemlist blogposting videoobject store organization open graph og twitter card share preview short address redirect 301 410 gone soft 404 staging x-robots-tag
source_of_truth:
    - apps/storefront/src/app/core/i18n/locale-seo.ts
    - apps/storefront/src/app/core/i18n/locale.ts
    - apps/storefront/src/app/core/i18n/legacy-address.ts
    - apps/storefront/src/app/core/catalog/listing-robots.ts
    - apps/storefront/src/app/core/catalog/short-address.ts
    - apps/storefront/src/app/core/brand/brand-head.ts
    - apps/storefront/src/app/shared/util/breadcrumb-i18n.ts
    - apps/storefront/src/app/app.ts
    - apps/storefront/src/app/layout/layout.ts
    - apps/storefront/src/app/features/home/home.ts
    - apps/storefront/src/app/features/shop/collection/collection.ts
    - apps/storefront/src/app/features/shop/product-detail/product-detail.ts
    - apps/storefront/src/app/features/blog/blog.ts
    - apps/storefront/src/app/features/blog/blog-details/blog-details.ts
    - apps/storefront/src/app/features/page/static-page/static-page.ts
    - apps/storefront/src/app/features/page/faq/faq.ts
    - apps/storefront/src/app/features/page/videos/videos.ts
    - apps/storefront/src/app/features/page/contact-us/contact-us.ts
    - apps/storefront/src/app/pages/gone.page.ts
    - apps/storefront/src/app/pages/404.page.ts
    - apps/storefront/src/server/middleware/locale.ts
    - apps/storefront/src/server/middleware/seo-files.ts
    - apps/storefront/src/server/middleware/search-visibility.ts
    - apps/storefront/src/server/search-visibility.ts
    - apps/storefront/index.html
    - apps/api/src/catalog/storefront-catalog.controller.ts
    - apps/api/src/catalog/shop-addresses.service.ts
    - apps/api/src/catalog/admin-redirects.controller.ts
    - packages/core-domain/src/catalog/legacy-resolve.ts
---

# SEO and structured data

Every page the shop serves is drawn on the server with its content, its head tags and its structured data in the first response, the same for a shopper, a search engine and a chat app building a link preview. This page lists what each page says about itself and where that is set, for a developer adding a page and for anyone checking what search engines see.

## Where head tags are set

One service owns the document head: `LocaleSeo` (`core/i18n/locale-seo.ts`). Three moments write to it on each navigation.

| Moment                  | Who                           | What is written                                                                                                                                  |
| ----------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| A navigation starts     | `App` calls `resetDocument()` | The title returns to "Saha Textile"; the description, robots tag and share title go; the share picture returns to the default                    |
| The navigation ends     | `LocaleSeo.applyDefaults()`   | Canonical, language alternates, `og:url`, `og:locale`, `og:type website`, `twitter:card`, the private-page robots tag, the `404` or `410` status |
| The page's data arrives | The page itself               | Its own title, description, share picture, robots tag and structured data, through `applyDocument()`, `applyJsonLd()` and their relatives        |

A page that sets less than the previous one therefore never keeps the previous page's description, picture or structured data. Each page removes its own structured data when it is left (`removeJsonLd`).

| Method                             | Use                                                                                                                          |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `applyDocument()`                  | Title (also `og:title`), description (also `og:description`; markup stripped, 160 characters), robots, share picture         |
| `applyFallbackDescription()`       | A generated description that a stored one replaces when it arrives                                                           |
| `setCanonicalPath()`               | Points the canonical, `og:url` and every language alternate at one locale-free path                                          |
| `applyJsonLd()`, `removeJsonLd()`  | Writes or removes one `application/ld+json` script by id                                                                     |
| `applyBreadcrumbList()`            | A schema.org `BreadcrumbList` from Home through the given crumbs, each a full address                                        |
| `applyProduct()`, `applyArticle()` | The link-preview tags of a product page and a blog post                                                                      |
| `setDefaultImage()`                | The share picture for pages without their own                                                                                |
| `absoluteUrl()`, `absoluteAsset()` | A page address in this language, or a stored file reference, in full. Search engines and link previews ignore relative ones. |

Fixed pages take a shortcut: `translatedBreadcrumb(key, head)` (`shared/util/breadcrumb-i18n.ts`) sets the title "Label | Saha Textile", and with `head` also the description, an optional robots tag and a Home › Label breadcrumb list. A page without a visible main heading gets its label as a hidden `h1`, so every page has exactly one.

## Titles and descriptions

| Page                                   | Title                                                                  | Description                                                          |
| -------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Home                                   | The Page Builder's page title, else `home_page_title`                  | The Page Builder's description, else `home_page_description`         |
| Category (`/collections/…`)            | "Category name \| Saha Textile"                                        | The category's meta description, else a generated sentence naming it |
| Product                                | The product's SEO title                                                | The product's SEO description                                        |
| Blog list                              | "Blogs \| Saha Textile", led by the category or tag when one is chosen | A fixed sentence from the language files                             |
| Blog post                              | The post's SEO title, else "Title \| Saha Textile"                     | The post's SEO description                                           |
| Legal pages                            | The page's meta title, else its title                                  | The page's meta description, else the start of its text              |
| FAQ, Videos, Contact Us, Gift cards    | "Label \| Saha Textile"                                                | A fixed sentence from the language files                             |
| Account, cart, checkout, sign-in pages | "Label \| Saha Textile" (the tab only)                                 | None                                                                 |

Titles and descriptions are in the page's language. The words come from the language files or from content that staff wrote in that language.

**Head data by address.** After its defaults, every public page asks `GET /catalog/seo-route?path=&locale=` for the head data of its address. For a product or a category it is read from the product or the category itself: the SEO title and description written in the admin, else the name (and a product's description). An address that is not a product or category on the shop has none. A description fills an empty or generated one, so a category's own meta description takes the place of the generated sentence. A row stored for the address in `seoRoutes` adds only its robots value, which applies when the page set none; any other address has what is stored for it, or nothing. The page's own values always win, and a failed request changes nothing.

**A hidden tab.** While the tab is in the background its title alternates two short lines ("⚡ Come Back !!" and an offers line, or the running event's countdown) and returns to the page's title when the shopper comes back. Search engines read the server's HTML, which carries the page's own title.

## Canonical and language alternates

Every public page names itself once per language:

```html
<link
	rel="canonical"
	href="https://sahatextile.com/bn/collections/sarees"
/>
<link
	rel="alternate"
	hreflang="en"
	href="https://sahatextile.com/en/collections/sarees"
/>
<link
	rel="alternate"
	hreflang="bn"
	href="https://sahatextile.com/bn/collections/sarees"
/>
<link
	rel="alternate"
	hreflang="x-default"
	href="https://sahatextile.com/en/collections/sarees"
/>
```

- The canonical is the page in its own language, without its query.
- The alternates are reciprocal: each language version lists the same set, taken from the shop's language list.
- `x-default`, for a searcher whose language the shop does not have, is the English version of the same page, never the home page.
- The origin comes from `siteUrl` in the runtime configuration, so every address is absolute.
- A page that knows its canonical better sets it once its data arrives. A category reached through an extra placement points at its home path (`/collections/<canonical path>`), and a blog post at `/blog/<slug>`. The alternates follow the canonical.

The shop never redirects on a browser language or an IP address. `/` answers `302` to the shopper's remembered language, else English; how addresses and redirects work is in [Locale URLs](./routing-and-rendering.md#locale-urls).

## Robots rules

| Page                                                           | Robots                                                             |
| -------------------------------------------------------------- | ------------------------------------------------------------------ |
| A public page                                                  | No tag (indexable), unless stored head data or the page sets one   |
| A category page with a filter, a sort or a page number above 1 | `noindex,follow` (`listingRobots`)                                 |
| A category page without them                                   | `index,follow`                                                     |
| FAQ with no questions, Videos with no videos                   | `noindex,follow`                                                   |
| About Us and Offers, which hold the theme's stand-in content   | `noindex,follow`                                                   |
| The page a gift card link opens (`/gift-cards/add/<link>`)     | `noindex,nofollow`                                                 |
| A private page, a not-found page, a retired address            | `noindex,follow`, with no canonical, no alternates and no `og:url` |

### Private pages

`isPrivatePath()` (`core/i18n/locale.ts`) lists the prefixes that are never indexed: `/account`, `/auth`, `/cart`, `/checkout`, `/pay` (the pay page, whose address carries a payment request's token), `/wishlist`, `/compare`, `/search`, `/maintenance`, `/s` (Media share links) and `/offers` (stop and confirm links), with everything under them. They keep their language prefix, so a Bengali shopper stays in Bengali through checkout; they are only not pages to be found.

### Not found and gone

- **Not found.** The catch-all route and `/404` export `notFoundRouteMeta`. The server answers them `404`, so a mistyped address is never a `200` page claiming itself as canonical. A product or category the catalogue does not have, and a blog post the API does not know, draw the same page at the same address. A product that is off the shop for now (hidden, a draft again or waiting for its launch) is one of them: its address answers `404` with a language and without one, and is a page again as soon as the product is back. The answer does not say that there is such a product.
- **Gone.** An address retired for good, such as a discontinued product's without a replacement, draws the gone page with status `410` and `X-Robots-Tag: noindex`. The answer may be cached for an hour once the old-address lists have loaded, and is `no-store` before that.

### Staging and development servers

On a server whose `DEPLOY_ENV` is `staging` or `development`, every answer carries `X-Robots-Tag: noindex, nofollow` (`server/middleware/search-visibility.ts`) and `robots.txt` asks every crawler to stay out. Production answers are untouched. A run on a developer's computer sets neither value and behaves as production does.

## The sitemap and robots.txt

`server/middleware/seo-files.ts` answers both, with `Cache-Control: public, max-age=3600`.

**`/sitemap.xml`** lists every indexable address in every language:

1. `GET /catalog/sitemap` gives Home, every live category at its home address, every live blog post, and every product that is live and shown on the shop, each in all the shop's languages. The API's `ShopAddresses` works them out from those records at the moment of asking; no list of addresses is stored. So a product or category that is added, renamed, hidden or discontinued is right in the next answer, and a language switched on or off as well. Only an address whose stored robots value asks search engines not to list it is left out.
2. The shop adds its own fixed pages in each language: `/blogs`, `/collections`, `/contact-us`, `/privacy-policy`, `/refund-returns`, `/shipping-policy`, `/terms-conditions` and `/videos`, and `/faq` once the FAQ has questions.
3. Each `<url>` names its other-language versions as `xhtml:link` alternates, the same pairs as the page heads, with `x-default` on the English one.

The counts of addresses in Settings › Languages come from the same place, so they always agree with the sitemap.

**A long catalogue is listed in several files.** A sitemap file may hold at most 50,000 addresses and 50 MB. The shop's addresses come in parts of up to 10,000 (`SITEMAP_PART_ADDRESSES`): each address also names its versions in the other languages, so a file reaches the size limit long before the count. `GET /catalog/sitemap?part=n` answers `{ paths, parts }` and reads only the products of that part.

| The addresses fit in | `/sitemap.xml` is                                    | The addresses are in                                   |
| -------------------- | ---------------------------------------------------- | ------------------------------------------------------ |
| One part             | The list itself                                      | `/sitemap.xml`                                         |
| More                 | A sitemap index that names one file for each of them | `/sitemap-part-1.xml`, `/sitemap-part-2.xml` and so on |

An item's languages are always in the same file. The first part has Home and the shop's fixed pages. A part beyond the last one answers `404` with `no-store`; that happens when the list becomes shorter. Search engines are given `/sitemap.xml` only, and follow the index from there.

When the API does not answer, the sitemap answers `503` with `Retry-After: 60` and `no-store`, never an empty list. Every other sitemap address, such as those of the previous website, answers `410`.

**`/robots.txt`** allows everything and names the sitemap:

```text
User-agent: *
Allow: /

Sitemap: https://sahatextile.com/sitemap.xml
```

## Structured data by page type

Each block is one `application/ld+json` script with its own id. A block mirrors what the page shows: when the visible section goes, its block goes.

| Page                  | Script id            | schema.org type                                | Content                                                                                                                                                      |
| --------------------- | -------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Every page            | `brand-organization` | `Organization`                                 | The shop's name and largest icon from the Brand Kit, the site's address, and the shop's social profiles as `sameAs`                                          |
| Product               | `product-group`      | `Product`, or `ProductGroup` with `hasVariant` | Name, up to ten pictures, description, brand, material, colour and pattern from the product's facts, rating, offers, and the product's videos as `subjectOf` |
| Product               | `product-crumbs`     | `BreadcrumbList`                               | The category trail, then the product                                                                                                                         |
| Product               | `product-faq`        | `FAQPage`                                      | The product's questions and answers, while it has any                                                                                                        |
| Category              | `collection-jsonld`  | `ItemList`                                     | The products on the page, in order, each with its address                                                                                                    |
| Category              | `collection-crumbs`  | `BreadcrumbList`                               | Home, then the category trail                                                                                                                                |
| Category              | `category-faq`       | `FAQPage`                                      | The category's questions and answers, while it has any                                                                                                       |
| Blog list             | `blog-crumbs`        | `BreadcrumbList`                               | Home › Blogs                                                                                                                                                 |
| Blog post             | `blog-post`          | `BlogPosting`                                  | Headline, description, picture, published and modified dates, language, author, publisher with logo, section and keywords                                    |
| Blog post             | `blog-post-crumbs`   | `BreadcrumbList`                               | Home › Blogs › the post                                                                                                                                      |
| FAQ                   | `faq-jsonld`         | `FAQPage`                                      | Every question with its answer                                                                                                                               |
| Videos                | `video-featured`     | `VideoObject`                                  | The video playing: name, poster, upload date, duration, embed and watch addresses                                                                            |
| Contact Us            | `stores-jsonld`      | `Store`, one per store card                    | Name, postal address, map link, phone, photo, coordinates and opening hours (days with the same hours share one entry)                                       |
| Fixed and legal pages | `page-crumbs`        | `BreadcrumbList`                               | Home › the page                                                                                                                                              |

### A product's offers

- A product with more than one variant is a `ProductGroup`: `productGroupID` is the slug, `variesBy` names its options, and each variant is a `Product` with its own SKU, address (`?variant=<sku>`) and offer.
- A product with one variant, or none, is a single `Product` with one offer.
- Every offer is in INR, the canonical price, with `itemCondition` New, the seller and `availability` `InStock` or `OutOfStock`. Availability follows whether the piece can be bought, so a made-to-order piece with no stock on hand reads as in stock.
- Fabric sold by the metre adds a `UnitPriceSpecification` with `unitCode` `MTR`, so a search result can read "₹180 / m".
- `aggregateRating` appears only once the product has an approved review.

## Link previews

Open Graph and Twitter card tags are set on every page, so WhatsApp, Facebook, Telegram, X and others draw a card for a shared link.

| Tag                                | Value                                                                                                                        |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `og:site_name`                     | The shop's name from the Brand Kit                                                                                           |
| `og:title`, `og:description`       | The page's title and description                                                                                             |
| `og:url`                           | The canonical address (public pages only)                                                                                    |
| `og:image`                         | The page's own picture; else the share picture the Brand Kit answers with; else the shop's built-in 512 px app icon          |
| `og:locale`, `og:locale:alternate` | `en_IN` or `bn_IN` for the page's language; the other languages on public pages                                              |
| `og:type`                          | `website`; `product` on a product page; `article` on a blog post                                                             |
| `twitter:card`                     | `summary_large_image`                                                                                                        |
| Product pages                      | `product:price:amount` and `og:price:amount` in INR, `product:availability`, `og:image:alt`, and the picture's size and type |
| Blog posts                         | `article:published_time`, `article:modified_time`, `article:section`, one `article:tag` per tag                              |

A product's preview title carries its price ("Name · ₹4,250"), and its preview description the product's first three facts and, on sale, "Now 20% off". The page's own title for search engines is untouched. The pictures made for sharing and the share button are described in [Sharing and brand](./sharing-and-brand.md#link-previews).

## Short addresses

`/p/<product code>` is the address short enough to read off a picture caption and type. The locale middleware asks `GET /catalog/code/:code` for the product's slug and answers `301` to the product page, keeping any query, with `Cache-Control: public, max-age=300`. An unknown code falls through to the ordinary address rules. A product address with an unknown `?variant=` answers `302` to the same address without it.

Two other link shapes open in the visitor's remembered language, else English, with a `302`, and are never treated as old addresses: a Media share link (`/s/<code>`) and a payment link (`/pay/<token>`).

## Old-address redirects

An address from the previous website is resolved in one hop, before the language rules, by `storefrontAddress()` (`core/i18n/legacy-address.ts`) with the rules in `packages/core-domain/src/catalog/legacy-resolve.ts`:

1. A language the shop has switched off answers `301` to the same page in English, cacheable for an hour so that switching the language back on brings its pages back.
2. The address is tidied: lower case, no trailing slash, no `/page/N` tail, no sort or filter query from the old shop.
3. WordPress leftovers (`/wp-admin`, `/wp-content`, `/wp-json`, feeds, other sitemaps, builder and attachment queries) answer `410`. A site search (`/?s=…`) answers `301` to `/search`; `/my-account` answers `302` to `/account`.
4. An exact redirect row answers with its own status (`301`, `302` or `410`) and its target in the language of the request. A row never applies to the shop's own live page under a language.
5. Old category and tag addresses (`/product-category/…`, `/product-tag/…`) without a row answer `410`.
6. An address without a language answers `301` to its `/en/` address when it is a live page. When it is not, a product's address (`/product/…`) answers `404` with `no-store`, as the same address under a language does, because the product may come back; every other one answers `410`. A live page is a fixed page on the `LIVE_EXACT` list, anything under `/blog/`, `/account/` or `/auth/`, a product slug the catalogue has, or a category path it has. The home page is never the fallback.
7. An address under a language is served as it is; an untidy form of a live page answers `301` to its clean address.

The middleware keeps two lists in memory, refreshed from the API every 15 seconds with an ETag: the redirect rows (`GET /catalog/products/legacy-redirects`) and the live product and category paths (`GET /catalog/live-paths`). Staff manage redirect rows through `GET`, `POST` and `DELETE /admin/catalog/redirects` (`product.index` to read, `product.edit` to change); saving one collapses any chain. The API also writes rows by itself: for a product whose slug changes, a category whose path moves, and a published blog post that is removed. When a product or a category moves, every row that led to its old address leads to the new one; when a category is deleted, its own old addresses and every row that led to it answer `410`. How the rows are seeded and approved is in [Storefront data and search](../database/storefront-cutover.md#old-addresses); how the lists are shared between copies is in [Page server under load](./page-server-under-load.md#the-old-address-lists).

## Adding a page that search engines can find

1. Choose the address and decide whether it is public. A personal page goes under a private prefix or adds its own to `PRIVATE_PREFIXES`.
2. Set the head once the data is there: `applyDocument()` for a data page, or `translatedBreadcrumb(key, { description })` for a fixed page, with the words in both language files.
3. Add structured data only for what the page shows, under its own script id, and remove it in the page's destroy hook.
4. Call `setCanonicalPath()` when the same content answers at more than one address.
5. Add a fixed page to `STATIC_PAGES` in `seo-files.ts` so the sitemap lists it. A new kind of data page joins `ShopAddresses` in the API.
6. Add a top-level page to `LIVE_EXACT` in `core/i18n/legacy-address.ts`. Without it the page's address typed without a language answers `410`.
7. Check the page's source on a direct request, not only after a navigation inside the shop: view the source and read the head.

## Limitations

- The page a gift card link opens, `/gift-cards/add/<link>`, sets `noindex,nofollow` itself and is not among the private prefixes, so it still carries a canonical and language alternates.
- A gift card link typed without a language, `/gift-cards/add/<link>`, is not redirected to a language: the link ends in a dot and a signature, which the address rules read as a file name. Every link the shop and its messages write carries the language.
- About Us and Offers stay `noindex` while they hold the theme's stand-in content, and are left out of the sitemap.
- The sitemap has no `lastmod` dates.
- There is no video sitemap: search engines read a video from the `VideoObject` on its page.
