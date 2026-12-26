---
title: Storefront orientation
wide: true
description: What the storefront is, what a shopper can do in it, how its code is organised, and which page of this section describes each part.
status: scaffolded
audience: [beginner, frontend]
last_verified: '2026-12-26'
source_of_truth:
    - apps/storefront/src/app
    - apps/storefront/vite.config.ts
    - apps/storefront/src/app/pages
    - apps/storefront/src/app/features/home
    - apps/storefront/src/app/features/account
    - apps/storefront/src/app/features/page
    - apps/storefront/src/app/features/blog
    - apps/storefront/src/app/shared/data/menu.ts
    - apps/storefront/src/app/shared/ui/menu/menu.ts
    - apps/storefront/src/app/shared/pipes/fit-slides.pipe.ts
    - apps/storefront/src/app/shared/directives/server-slides.directive.ts
    - apps/storefront/src/app/features/themes/widgets/product/product.scss
    - e2e/first-paint.spec.ts
    - apps/storefront/src/app/data-access/services
    - apps/storefront/public/assets/data
---

# Storefront orientation

The storefront is the public Saha Textile shop: the site where a shopper browses sarees and fabric, signs in, pays and follows an order. It is an Angular 22 application hosted by AnalogJS and drawn on the server by Nitro, in English and বাংলা. Every page arrives complete in its first response, then wakes in the browser. The shop holds no business rules of its own: the API prices, checks and stores everything, and the shop shows the answer.

This section is for developers who change the shop and for anyone who needs to know what a shopper can do in it. This page is its front door: it lists the pages, shows how the code is laid out, and says what the shop does with the page that owns each part.

## Pages in this section

### Shopper pages

| Page                                                              | What it answers                                                                                                    |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| [Storefront search](./search.md)                                  | How the search box, the Search page and the suggestions work, and what search records                              |
| [Product page](./product-page.md)                                 | How the first screen, the gallery, options, measurements, the buy bar and set pages are laid out                   |
| [Sets, My orders and quick view](./sets-orders-and-quick-view.md) | How sets show on cards, in the cart and in orders, how a shopper's own orders read, and what the quick view reuses |
| [Account area](./account-area.md)                                 | How sign-up, sign-in and recovery work, and what each page under My account, the wishlist and compare shows        |
| [Checkout and pay pages](./checkout-and-pay-pages.md)             | What each checkout step shows, where the gateways return, how a payment link is paid, and how long pieces are held |

### Languages, search engines and sharing

| Page                                                            | What it answers                                                                                                            |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| [Languages and currency](./languages-and-currency.md)           | How a page is served in the language of its address, where its words come from, and how prices are converted               |
| [SEO and structured data](./seo-and-structured-data.md)         | What each page tells search engines: titles, canonical and alternates, robots, the sitemap, structured data, old addresses |
| [Sharing and brand](./sharing-and-brand.md)                     | How the share button, link previews and Media share links work, and how the shop reads the Brand Kit                       |
| [Installable app and offline](./installable-app-and-offline.md) | How the shop installs as an app, what the service worker does, and what happens without a connection                       |
| [Cookie consent](./cookie-consent.md)                           | What the cookie box asks, what the shop stores, and what a refusal removes                                                 |

### Building the storefront

| Page                                                           | What it answers                                                                                   |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| [Storefront routing and rendering](./routing-and-rendering.md) | How an address becomes a drawn page: file routes, guards, the language prefix, server rendering   |
| [Storefront state and data ownership](./state-and-data.md)     | Which tool holds which state, and which services read the API                                     |
| [Styles, dark mode and fonts](./styles-and-fonts.md)           | How the stylesheet is built and ordered, how dark mode loads, and how fonts are served            |
| [Page server under load](./page-server-under-load.md)          | How the page server queues pages, reports readiness, stops cleanly and stays steady under a crowd |
| [Storefront contributor recipes](./contributor-recipes.md)     | Which steps a common change takes: a route, a server query, client state, a translation           |
| [Storefront application atlas](./application-atlas)            | Which routes the shop has, with the status of each and where it is documented                     |

## Mental model

```mermaid
flowchart LR
    Browser["Browser or crawler"] --> Nitro["AnalogJS / Nitro node server"]
    Nitro --> Page["File-based page route"]
    Page --> Feature["Feature composition"]
    Feature --> Query["TanStack query or NgRx selector"]
    Query --> Service["Typed data-access service"]
    Service --> Source{"Data source"}
    Source --> API["Saha Textile API"]
    Source --> JSON["Static JSON files in public/assets/data"]
```

The page layer stays thin. A route identifies the customer journey and composes a feature. The feature owns presentation and interaction. Query and store layers own asynchronous or shared state. Services own transport.

## Capabilities

| Capability          | What the shopper gets                                                                                                                  | Described in                                                                 |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Home                | The hero and promo banners, product rows, the videos row, blog posts and the newsletter box, with a row of products the shopper viewed | [Home page banners](#home-page-banners), [Card sliders](#card-sliders)       |
| Header menu         | Fixed entries and the live category tree                                                                                               | [Header menu](#header-menu)                                                  |
| Categories          | A page per category path under `/collections`, with filters, sorting and pages, read from `/catalog/placements`                        | [Discovery](../business-flows/discovery-and-product-configuration.md)        |
| Search              | A suggestion box in the menu bar and a Search page                                                                                     | [Search](./search.md)                                                        |
| Product page        | Gallery, options, measurements, sets, reviews, questions, videos and related products                                                  | [Product page](./product-page.md)                                            |
| Stock alerts        | **Notify me** on a sold-out variant; a guest's press is replayed after sign-in                                                         | [Storefront data and search](../database/storefront-cutover.md#stock-alerts) |
| Cart                | Held and priced by the API at `/cart/current`; a browser copy draws it before the API answers                                          | [State and data](./state-and-data.md#classic-ngrx-path)                      |
| Checkout            | Signed-in shoppers only; the API prices every step and hands the order to a payment gateway                                            | [Checkout and payment](#checkout-and-payment)                                |
| Pay page            | `/pay/<token>` pays a payment request sent by email or SMS                                                                             | [Checkout and pay pages](./checkout-and-pay-pages.md#the-pay-page)           |
| Account             | Sign-up with both contacts verified, sign-in by password, code, Google or Facebook, and the pages under My account                     | [Account](#account)                                                          |
| Wallet              | The balance and its entries; checkout and the pay page can spend it                                                                    | [Account area](./account-area.md#my-wallet)                                  |
| Gift cards          | `/gift-cards` sells cards, a card's link adds it, and checkout spends the balance                                                      | [Gift cards](../business-flows/gift-cards.md#on-the-shop)                    |
| Saved lists         | Wishlist hearts saved to the account (a cookie for guests) and a compare page                                                          | [Account area](./account-area.md#wishlist)                                   |
| Blog and videos     | `/blogs` and `/blog/<slug>` from `/catalog/blog`; `/videos` from the shop's YouTube feed                                               | [Blog](#blog)                                                                |
| Contact and stores  | Contact Us with store cards from `/catalog/store-locations` and a message form                                                         | [Application atlas](./application-atlas)                                     |
| Legal pages and FAQ | Privacy Policy, Terms, Refund and Returns, Shipping Policy and FAQ, written in the admin                                               | [Admin › Pages](../admin/pages.md)                                           |
| Events              | Launch and sale countdowns in the top bar and an event popup                                                                           | [Events](../business-flows/events.md#shop)                                   |
| Newsletter          | A box on Home and a popup that opens on half the page scrolled, after 30 seconds or, on desktop, on exit intent                        | [Marketing consent](../business-flows/marketing-consent.md#the-shop-screens) |
| Purchase popup      | Real sales from the last day (`/catalog/recent-purchases`); hidden when there are none                                                 | [Application atlas](./application-atlas)                                     |
| Languages           | Every page under `/en/` or `/bn/`                                                                                                      | [Languages and currency](./languages-and-currency.md)                        |
| Currency            | A currency menu that converts every price in place                                                                                     | [Languages and currency](./languages-and-currency.md#currency)               |
| Search engines      | Canonical and language alternates, a sitemap, structured data, redirects and `410` answers for retired addresses                       | [SEO and structured data](./seo-and-structured-data.md)                      |
| Sharing             | A share button on the product page, link previews and the short address `/p/<product code>`                                            | [Sharing and brand](./sharing-and-brand.md)                                  |
| Brand               | Logos, icons, the browser bar colour, footer profiles and loading animations from the Brand Kit                                        | [Sharing and brand](./sharing-and-brand.md#the-brand-kit-in-the-shop)        |
| Installable app     | Installs on phones and computers; **Get the App** starts it                                                                            | [Installable app and offline](./installable-app-and-offline.md)              |
| Cookie consent      | A first-visit box and a Cookie settings popup                                                                                          | [Cookie consent](./cookie-consent.md)                                        |
| Dark mode           | A light/dark switch in the top bar                                                                                                     | [Styles, dark mode and fonts](./styles-and-fonts.md#dark-mode)               |

## Home page banners

`features/home/home.ts` reads the live home banners once through `injectBannersQuery(() => 'home')` (`GET /storefront/banners`). The response holds the admin's hero layout and every live banner, each tagged with a `position` and a `slot`.

| Layout              | Rendered by                                     | Slots                                       |
| ------------------- | ----------------------------------------------- | ------------------------------------------- |
| `hero_full`         | The page's own Owl carousel, one slide per slot | `main`, `slide_2`, `slide_3`, in that order |
| `hero_main_side`    | `app-theme-home-banner`, theme `berlin`         | `main`, `side`                              |
| `hero_main_stack`   | `app-theme-home-banner`, theme `paris`          | `main`, `side_top`, `side_bottom`           |
| `hero_center_sides` | `app-theme-home-banner`, theme `tokyo`          | `main`, `left`, `right`                     |

- Banners for other layouts can be live at the same time. Only the slots of the chosen layout are read (`HERO_LAYOUT_TILES`), so switching the layout in admin needs no clean-up.
- With no live hero banner the section is left out and the page starts at its first product row. The promo row (`promo_wide`, slots `item_1` and `item_2`) follows the same rule.
- `app-image-link` renders each banner as a `<picture>` with desktop, tablet and phone sources. The first slide carries the loading priority, so the hero is in the server's HTML and nothing shifts after hydration.
- Slots and image rules are defined in `packages/contracts/src/content-block.ts` and edited on the admin **Home banners** screen; see [banner rules](../admin/forms-tables-and-crud.md#banner-rules).

## Header menu

`shared/ui/menu/menu.ts` builds the menu as one signal, so the server renders the same links the browser shows.

- **Fixed entries** come from `shared/data/menu.ts`: Home, Product, Mega Menu, Blog, Videos and Pages, with their child pages.
- **Categories.** Once `injectCategoriesQuery()` resolves, the top-level branches of the live category tree are added after Home, each placed once under its canonical parent. From 1200 px wide the tree is the full three-level flyout. Below that, the offcanvas menu shows two levels plus a **View all** link, because the theme's offcanvas cannot nest deeper.
- **Product links.** Entries whose path starts with `product/` are rewritten in turn to real product slugs from the menu's own query (`injectMenuProductSlugsQuery()`), which works them out from the home rails through the shared cache, so they never point at a missing product and a page other than Home carries only the list of slugs in its data copy. Until that query answers they keep their written paths. The Mega Menu picture opens the first of those products, or `/collections` when there is none.
- **Blog post link.** The blog details entry opens the newest live post.

A fixed entry is added in `shared/data/menu.ts` with a translation key in both locale files. An entry never names a product or post slug, which goes stale when the catalogue changes; see the [recipe](./contributor-recipes.md#recipe-add-a-header-menu-entry).

## Card sliders

Every slider of cards (Home's product rows, videos and posts, You may also like, the products a shopper has viewed, the Page Builder's rows, category rows, a product page's posts and videos, About us) passes its settings through `fitSlides` (`shared/pipes/fit-slides.pipe.ts`): `[options]="slider | fitSlides: cards.length"`. Cards per view stay what the screen width sets, however few cards there are, so two bestsellers are as wide as twenty new arrivals. Owl would otherwise lower cards per view to the number of cards and stretch each one; `skip_validateItems` stops that. At every breakpoint where all the cards already fit, looping (which would repeat the cards to fill the row), arrows, dots, autoplay and dragging are switched off, and the cards sit at the row's start. Rows with more cards than fit keep their settings exactly. Every slider of cards uses the pipe; single-picture sliders (the hero, the product photo) do not need it.

The server draws a slider without knowing its width, and Owl's list of slides depends on the width: six products fit a computer's row and need no looped copies, while a phone scrolls them and does. `ServerSlidesDirective` (`shared/directives/server-slides.directive.ts`) starts the browser's slider from the list the server wrote and gives it its width before the first paint, so every card stays in the slide it was drawn in and copies are only added or removed around the cards. Until a product row starts, `features/themes/widgets/product/product.scss` lays the server's slides out as the started row, on every page that shows one; its counts and gaps mirror `shared/data/owl-carousel.ts`, and the count outside the breakpoints there is the one the server draws by. The placeholders shown while a row's products are read, as when a shopper comes to Home from another page of the shop, lie by the same rules: one line, as many as the row shows, each as tall as a card with a 3:4 photo, so nothing below moves when the products come. `features/page/about-us/about-us.scss` does the same for the four sliders of About us, by the settings in `about-us.ts`. `e2e/first-paint.spec.ts` compares each row before and after it starts.

## Account

Sign-up, sign-in and recovery are under `/auth`, and the signed-in pages are under `/account`, behind `AuthGuard`: Dashboard, Sign-in methods, Notifications, Bank Details, My Wallet, Earning Points, My Orders, Gift cards and wallet, and Saved Address. Every screen, its labels, its data and its routes are in [Account area](./account-area.md).

## Checkout and payment

`/checkout` is one page for a signed-in shopper: delivery and billing address, who is buying, gift cards and wallet, coupons and **Pay**. The API prices every change and places the order; the gateways return the shopper to `/checkout/payment-return`. `/pay/<token>` pays a payment request. Both are described step by step in [Checkout and pay pages](./checkout-and-pay-pages.md), and the rules behind the figures in [Checkout, pricing, tax, currency, and shipping](../business-flows/checkout.md).

## Blog

`/blogs` lists posts in the Blog list layout with a sidebar, and `/blog/<slug>` shows a post. Both read `GET /catalog/blog`; see [Blog](../business-flows/blog.md#shop).

## Directory ownership

| Directory                | Owns                                                | Should not own                   |
| ------------------------ | --------------------------------------------------- | -------------------------------- |
| `pages/`                 | URL entry points, route metadata, composition       | Business logic or transport code |
| `features/`              | Customer journeys and feature presentation          | Raw HTTP construction            |
| `data-access/queries/`   | Server-state keys, caching and invalidation         | Reusable visual components       |
| `data-access/services/`  | HTTP calls and response typing                      | Cross-page UI state              |
| `core/catalog/`          | Mapping API catalogue responses to view models      | Page presentation                |
| `core/state/`            | Application-wide client state and effects           | Copies of remote data            |
| `layout/`                | Header, footer and page shells                      | Catalogue or checkout rules      |
| `shared/ui/`             | Reusable presentational components                  | Feature-specific orchestration   |
| `shared/util/`           | Pure helpers                                        | Angular component state          |
| `src/server/middleware/` | Locale redirects, old addresses, sitemap and robots | Page rendering                   |

## Before making a storefront change

- Identify the URL or feature that owns the behaviour.
- Check whether the data is server-owned, browser-owned or component-local.
- Check whether the service reads the API or a JSON file.
- Keep server rendering safe: browser globals need a platform guard.
- Validate external data at the boundary.
- Add tests and update the portal in the same change.

## Limitations

The shop is built on a theme, and some of the theme's demonstration pages and data are still part of it. Each item below was checked in the code.

| Where                                              | What a shopper meets                                                                                                                       | Source                                                |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| Header menu: **Product**, **Mega menu**, **Pages** | The theme's demonstration entries beside Home, the categories, Blog and Videos. Their product links open real products from the home rows. | `shared/data/menu.ts`                                 |
| About Us (`/about-us`)                             | The theme's stand-in text, figures and team; kept out of search engines                                                                    | Fixed in `features/page/about-us`                     |
| Offers (`/offer`)                                  | The theme's sample coupons; kept out of search engines. Real coupons are applied at checkout.                                              | `public/assets/data/coupon.json`                      |
| Contact Us: the details beside the form            | A phone number and an email address from a settings file. The store cards and the message form use the API.                                | `contact_us` in `public/assets/data/site-config.json` |
| My account: Notifications list                     | Sample notifications, the same for every shopper. The offer switches above the list use the API.                                           | `notification.json`                                   |
| My account: Bank Details                           | An empty form; **Save** writes nothing                                                                                                     | `payment-account.json`                                |
| My account: Earning Points                         | A sample balance and entries                                                                                                               | `point.json`                                          |
| My account: Refund History (`/account/refund`)     | Sample refunds; the page has no menu entry                                                                                                 | `refund.json`                                         |
| My account: Dashboard tiles                        | **Total Points** shows 0. **Balance** and **Total Orders** are the shopper's own wallet balance and number of orders                       | The shop keeps no points                              |

Two settings files ship with the build and are read by every page: `site-config.json` (layout switches, the top bar's line, footer links, support number and email) and `setting.json` (the default currency and the maintenance switch). They are edited in the repository, not in the admin.

Other limits of the shop:

- The shop does not work offline; see [Installable app and offline](./installable-app-and-offline.md#limitations).
- Guest checkout is not offered.
- Only English and বাংলা have interface text.

:::warning A finished-looking screen may not be connected
A polished screen can read a JSON file or have no write path. Check the table above and the [state and data page](./state-and-data#data-sources) before you depend on it.
:::

## Where to go next

- The rules behind what the shop shows are with the business journeys: [Discovery and product configuration](../business-flows/discovery-and-product-configuration.md), [Cart](../business-flows/cart-and-intent.md), [Checkout](../business-flows/checkout.md), [Payment and order lifecycle](../business-flows/payment-and-order-lifecycle.md), [Gift cards](../business-flows/gift-cards.md), [Wallet](../business-flows/wallet-and-disputes.md), [Marketing consent](../business-flows/marketing-consent.md), [Events](../business-flows/events.md) and [Blog](../business-flows/blog.md).
- [Frontend engineering system](../frontend/engineering-system) and [Frontend quality and definition of done](../frontend/quality-and-definition-of-done): the rules both Angular applications share.
- [Admin orientation](../admin/overview.md): the application that fills what the shop shows.
- [Backend platform atlas](../backend/overview): the API every page reads.
