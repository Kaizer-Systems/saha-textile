---
title: Sharing and brand
wide: true
description: How the product share button builds its message and pictures, how link previews, short addresses and Media share links work, how the shop reads the Brand Kit for logos, icons, colours, profiles and app badges, and which payment logos it shows.
status: implemented
audience: [beginner, frontend, backend]
last_verified: '2026-12-26'
source_of_truth:
    - apps/storefront/src/app/features/shop/product-detail/widgets/product-social-share
    - apps/storefront/src/app/core/catalog/short-address.ts
    - apps/storefront/src/server/middleware/locale.ts
    - apps/storefront/src/app/core/i18n/locale-seo.ts
    - apps/storefront/src/app/core/brand/brand-head.ts
    - apps/storefront/src/server/middleware/web-manifest.ts
    - apps/storefront/src/app/layout/layout.ts
    - apps/api/src/media/brand.service.ts
    - apps/api/src/media/payment-logos.ts
    - apps/storefront/src/app/core/brand/payment-logos.ts
    - apps/storefront/src/app/shared/ui/payment-logos
    - packages/core-domain/src/media/loader-file.ts
    - apps/admin/src/app/features/setting/brand-kit/brand-loaders
    - apps/storefront/src/app/shared/ui/loader
    - apps/storefront/src/app/core/navigation/page-change-cover.ts
    - apps/storefront/src/app/core/navigation/delayed-cover.ts
    - apps/storefront/src/app/core/navigation/loader-warm-up.ts
    - apps/storefront/src/app/core/brand/loader-art.ts
    - apps/storefront/src/app/features/page/share-link
    - apps/storefront/src/app/data-access/services/share-link.service.ts
    - apps/api/src/catalog/share-settings.service.ts
    - packages/core-domain/src/media/seeded-roles.ts
---

# Sharing and brand

The shop shares two kinds of thing: a product, through the product page's share button, its link preview and its short address, and a file from Admin › Media, through a Media share link. Its logos, icons, colours, profiles and loading animations come from the Brand Kit, which staff edit under Admin › Settings › Brand Kit.

## The share button

The product page's share button opens the theme's "Share it" block in a popover beside the wishlist and compare buttons. Admin › Storefront settings › Sharing has one switch for the button on every product page (`onProductPages` of `GET /catalog/share-settings`). While it is off, the server draws the page without the button, and the browser takes the same answer from the page. Without an answer the button is there. Nothing is stored per product: the message is built when the menu opens, from the product on the page and the wording in the language files.

- **The message** carries the product name, the live price with any offer, three of the product's facts and an invitation, in the page's language.
- **The link** opens the colour or design the shopper is looking at (`?variant=`).
- **The apps** come from Storefront settings › Sharing through `GET /catalog/share-settings`: WhatsApp, Instagram (phones), Facebook, Telegram, email, X, LinkedIn and Pinterest. Link and More are always offered. More opens the phone's own share sheet for every other app.
- **X** names the shop's X account as "via @…" and adds up to three tags from the product's facts when hashtags are on. The account is the Brand Kit's X profile.
- **Phones** whose share sheet accepts a picture with text get a shorter menu. Sharing hands the sheet a JPEG named for the product together with the caption.
- **Instagram** never links a caption, so it gets the short address `/p/<product code>`, short enough to read and type. The caption is copied first, because Instagram drops text passed from other apps.

No app needs an account or key from the shop; each one opens its own share page or the phone's share sheet.

## Pictures made for sharing

The image pipeline makes three sizes for sharing. They are part of `SEEDED_MEDIA_ROLES` and are made only for a picture that leads a product (`servesAsPrimary`) or is the Brand Kit's link preview picture:

| Role         | Size        | Use                                                                                                                                                                           |
| ------------ | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `share`      | 1200 × 630  | A product's link preview. The photo sits over a blurred copy of itself, with the Brand Kit logo in a strip along the foot (`brandStrip`).                                     |
| `story`      | 1080 × 1920 | Status and Story cards. The photo sits above an empty band; the phone writes the product's name and facts into the band when it shares.                                       |
| `site_share` | 1200 × 630  | The link preview of the home page, a category, a blog post or any page without its own picture. The picture keeps a 12% white margin (`inset`), because chat apps crop edges. |

A product's first photo is marked as its lead photo when the product is saved, which queues a reprocess for the extra sizes. Saving another Brand Kit logo redraws the logo strip on existing link previews in the background.

## Link previews

Every page sets Open Graph and Twitter card tags through `LocaleSeo`. A product page adds its price (`og:price:amount`, `product:price:amount`, in INR), its facts, its stock and the shop name, with its `share` picture.

A page without its own picture uses the Brand Kit's link preview picture. With none set, it uses the computer logo's `site_share` copy, and with no logo either, the shop's built-in 512 px app icon. A shop never shares another brand's picture.

## Short addresses

`/p/<product code>` is answered on the server by `src/server/middleware/locale.ts`. It asks `GET /catalog/code/:code` for the product's address and answers with a 301 to the product page, keeping any query.

Like every Nitro handler, the middleware reaches the API through `serverApiUrl()`, which reads `SAHA_TEXTILE_PUBLIC_CONFIG`. Nitro handlers never run Angular's start-up, so the built-in `environment.apiUrl` (a localhost default) would point a deployed server at nothing. The same address loads the old-address redirect rows and the live product and category paths.

## Media share links

Admins share files from Admin › Media with links such as `https://sahatextile.com/s/<code>`. The shop page `/<locale>/s/<code>` opens them; an address without a language moves to the visitor's language like every other.

1. The page asks the API (`GET /share/:code`) with the browser's cookies, so an admin signed in to the admin in the same browser opens an admins-only link.
2. A link that opens answers with a Spaces address valid for five minutes. The page sends the tab there. A file the browser can show (PDF, picture, video) opens in the browser's own viewer. Anything else downloads, and the tab stays on the page, which then says the download has started; its "click here to download it" asks for a fresh address.
3. A password link shows the password card. The password goes in `POST /share/:code` without cookies, because a password link is never admins-only.
4. Expired, stopped, unknown or trashed links show the not-found layout, saying the link has ended. A slow answer shows "Opening the file…" after 0.3 seconds.

The page uses the browser's `fetch` rather than the app's HTTP client, which always sends cookies and the shop's CSRF value. It runs only in the browser, carries `noindex` (`/s` is a private prefix) and has no styles of its own: it uses the sign-in page's card and the not-found page.

## The Brand Kit in the shop

`GET /storefront/brand` returns the Brand Kit as the shop reads it. The API resolves each picture to its sizes and keeps the answer in memory. Saving the Brand Kit raises the change record `brand`, so every API copy builds it again at once; a copy that missed every signal builds it again after 60 seconds (`BRAND_MAX_AGE_MS`).

| Part                     | Where it shows                                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| Computer and phone logos | Header, footer and popups; the dark versions on dark backgrounds                                                         |
| Browser icon             | The tab icon and Apple touch icon (`brand-head.ts`), with a dark-browser version when a dark phone logo is set           |
| Browser bar colour       | The `theme-color` meta tag and the web manifest                                                                          |
| Light/dark switch        | The moon and sun button in the top bar, shown while `modeSwitch` is on; dark mode uses the dark logos where they are set |
| Social profiles          | The footer icons and the organisation's `sameAs` list for search engines; YouTube comes from the YouTube setting         |
| App store links          | A Google Play or App Store badge in the footer, shown only when its link is saved                                        |
| Shop name and icons      | The web manifest (`/manifest.webmanifest`), built on the server from the Brand Kit                                       |
| Loading animations       | The loader on the screens the Brand Kit names; see [Loading animations](#loading-animations)                             |
| Payment logos            | The bottom of every page; see [Payment logos](#payment-logos)                                                            |

## Loading animations

Admin › Settings › Brand Kit › Loading animations holds the shop's loaders. Each is a pair of uploaded files, a light one and a dark one, both required: an animated SVG or WebP of at most 300 KB. No loader is part of the code.

- **Upload.** `POST /admin/settings/brand/loader-files` checks the file (`checkLoaderFile` in `core-domain/src/media/loader-file.ts`). An SVG is rebuilt from an allowlist of SVG elements and attributes, so no script, event handler, foreign content or outside link survives, and a style that could fetch anything is refused. A WebP is kept byte for byte. The file goes to Spaces at `brand/loaders/<content hash>.<ext>`, public, with a one-year immutable cache. The media library's picture pipeline is not used, because it would turn an SVG into still pictures and keep one frame of an animated WebP.
- **Screens.** A loader can play on Currency change and Page change (over the page), Account pages and the Cart page (in their boxes). Several loaders may be active, but a screen belongs to one active loader at a time: choosing it on one takes it off the others. One active loader may be the default, for every screen no loader has chosen.
- **The shop.** `GET /storefront/brand` lists the active loaders with their files' addresses. `shared/ui/loader` shows the file for its screen (`core/brand/loader-art.ts`), the dark one in dark mode, at 180 px; with none it shows its small spinner, and the cart box shows nothing. A picture's animation starts from its beginning each time the loader appears.
- **Page change.** A tap on a link inside the shop that has not brought the next page within 0.5 s is covered by the Page change loader on the see-through veil (`core/navigation/page-change-cover.ts`). The cover fades in and out with Bootstrap's own `.fade`/`.show` (0.15 s; none with reduced motion), stays at least 0.4 s once shown, and leaves as soon as the new page is there, wherever its loader is in its round; the page's grey shapes take over. The timing lives in `core/navigation/delayed-cover.ts` and the currency change uses it too. The page the server drew is never covered, nor a redirect while it settles.
- **Ready before the first slow tap.** `core/navigation/loader-warm-up.ts` fetches the Page change and Currency change files into the browser's cache at low priority after the shopper's first touch, key or wheel (not a scroll), so the first slow tap shows its loader at once; a first load, and so any test that only loads a page, downloads none of them. It is a plain fetch, never a picture: Chrome runs one animation clock per loaded picture, so a picture loaded early would make the cover join its round part-way.
- **Reduce motion.** For a shopper whose device is set to reduce motion (iPhone Reduce Motion, Android Remove animations, the same switch on Mac and Windows), the loader shows the Brand Kit's still seal instead of the animated file, the dark seal in dark mode where there is one. The loader's `<picture>` offers the seal under `(prefers-reduced-motion: reduce)` (`REDUCED_MOTION` in `core/brand/loader-art.ts`), so the browser chooses, as the header chooses its seal, and a loader drawn by the server is right before the page wakes. The warm-up then fetches the seal at the loader's size instead of the animated file. Without a seal in the Brand Kit, the animated file plays for everyone.
- **First page loads** never show a loader: the server sends the page's content in its first response, the same for shoppers, Google and other crawlers. There is no progress bar at the top of the page on a page change.

## Payment logos

The bottom of every page shows the logos of everything the shop accepts, the same for every shopper whatever currency they chose. In this order: Visa, Mastercard, RuPay, American Express, BHIM UPI, CCAvenue and PayPal. They are the payment brands' own files, not part of the Brand Kit that staff edit; `GET /storefront/brand` carries them in `paymentLogos`.

- **The list** is `apps/api/src/media/payment-logos.ts`: each logo's name, its size on screen and its files. A logo is added or withdrawn there, in one line.
- **A logo stands for what the shop supports**, not for what is switched on at that moment. The list looks at no payment setting, so a shop whose PayPal keys are missing, which sells in rupees only, still shows PayPal's logo.
- **The files** are WebP pictures in Spaces under `brand/payment-logos/`, public, with a one-year immutable cache. A file's name ends in its content's hash, so a changed picture has a new name. Each logo has a file for ordinary, double and triple pixel density (`srcset`); CCAvenue's has two, because its largest published file is no sharper.
- **One version for light and dark mode.** Each logo stands on its own white plate, which is part of the picture, so the same file is right in both. These are the full-colour versions, made for white: without the plate, Visa, RuPay, BHIM UPI and CCAvenue would be hard to read on a dark page.
- **One height.** All are 36 px high, because the card brands ask that none is shown larger than the others.
- **The shop** draws them with `shared/ui/payment-logos`; `injectPaymentLogos()` reads the list. With no logos (a brand answer kept from before they existed, or an API that cannot be reached), their place in the footer stays empty.
- **A missing file never shows as a broken picture.** A logo whose file does not load is taken out at once, for as long as that page stays open.
- **Not on the product page.** The theme's **Guaranteed Safe Checkout** block under the delivery details can show the same logos. It is switched off (`product.safe_checkout` in [`site-config.json`](../admin/theme-options-and-storefront-settings.md)).
- **Media leaves the files alone.** They have no Media record, and the nightly Spaces check lists only `media/`, so they are never counted as left behind.
- **Each environment has its own bucket.** The files have to be in the bucket of the environment that serves the shop. No release step puts them there; a person copies the bucket before that environment's first release with the logos, and again after a logo changes:

    ```bash
    pnpm spaces:copy -- --from saha-textile-media --to saha-textile-media-staging --apply
    ```

    ```bash
    pnpm spaces:copy -- --from saha-textile-media-staging --to saha-textile-media-production --apply --confirm saha-textile-media-production
    ```

    Without `--apply` each reports what it would copy. It copies every new or changed file of the bucket, not only the logos, and deletes nothing.

## Limitations

- Chrome does not pass the reduce-motion setting into a picture, so an animated loader file cannot calm itself; the still seal stands in for it (see Reduce motion), and with no seal in the Brand Kit the file keeps moving.
- Whether Instagram offers Stories for a shared picture depends on the phone and app version.
- A picture processed without a sharing size gets it only when it is reprocessed.
- **A server started without its storage keys** (see `RELEASE_ALLOWED_BLANK`) shows no payment logos. Everything else of the brand still comes.
- The payment logos do not follow the payment settings: a method switched off at the gateway keeps its logo until its line is taken out.
