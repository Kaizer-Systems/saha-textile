---
title: Languages and currency
wide: true
description: How the shop serves each page in the language of its address, where its words come from, how Bengali pages are typeset, and how a shopper picks a currency and sees every price converted.
status: implemented
audience: [beginner, frontend, backend]
last_verified: '2026-12-25'
search_keywords: language locale en bn bengali bangla address prefix transloco dictionary translation language menu st_locale hreflang font noto sans bengali digits dates currency picker rates inr rupees paypal markup exchange rate selectedCurrency convert price pipe shopDate intlLocale
source_of_truth:
    - apps/storefront/src/app/core/i18n/locale.ts
    - apps/storefront/src/app/core/i18n/active-locale.ts
    - apps/storefront/src/app/core/i18n/locale-routing.ts
    - apps/storefront/src/app/core/i18n/transloco-loader.ts
    - apps/storefront/src/app/core/i18n/locale-fonts.ts
    - apps/storefront/src/app/core/interceptors/catalog-locale.interceptor.ts
    - apps/storefront/src/app/app.config.ts
    - apps/storefront/src/app/layout/header/widgets/language
    - apps/storefront/src/app/layout/header/widgets/currency
    - apps/storefront/src/app/layout/header/widgets/topbar
    - apps/storefront/src/app/core/state/currency-switch.ts
    - apps/storefront/src/app/core/state/setting.store.ts
    - apps/storefront/src/app/data-access/services/currency.service.ts
    - apps/storefront/src/app/shared/pipes/currency-symbol.pipe.ts
    - apps/storefront/src/app/shared/pipes/shop-date.pipe.ts
    - apps/storefront/src/scss/base/_bengali.scss
    - apps/storefront/public/assets/i18n
    - apps/storefront/public/assets/data/setting.json
    - apps/api/src/currency/currency.controller.ts
    - packages/contracts/src/currency.ts
---

# Languages and currency

The shop is in English and বাংলা, and prices show in rupees or in another currency the shop sells in. A shopper chooses both in the top bar. Language is part of the address, so each language is its own set of pages; currency is a choice kept in the browser, applied to every price on the page. This page describes how each works in the storefront. The platform-wide language rules are in [Languages and Bengali text](../maintenance/languages.md), and the admin's currency and rate settings in [Currencies and Payment method](../admin/currencies-and-payments.md).

## Language in the address

Every page is served under its language: `/en/cart`, `/bn/cart`. The language is the router's base, not a route segment, so page files, links and menu data stay free of it; the redirect rules for addresses without a language are in [Locale URLs](./routing-and-rendering.md#locale-urls).

| Piece                      | File                                              | What it does                                                                                                                                                                         |
| -------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The shop's language list   | `core/i18n/locale.ts`                             | Read from `GET /storefront/languages` by the server's locale middleware, at most once a minute. English alone until the API has answered once.                                       |
| `ACTIVE_LOCALE`            | `core/i18n/active-locale.ts`                      | The language of this document, read once from the address. It adopts the list from the request on the server and from the page's transfer state in the browser.                      |
| `provideLocaleRouting()`   | `core/i18n/locale-routing.ts`                     | Sets `APP_BASE_HREF` to `/<language>`, sets `<html lang>`, preloads the language's font, points the manifest link at the language, and loads the dictionary before the first render. |
| `CatalogLocaleInterceptor` | `core/interceptors/catalog-locale.interceptor.ts` | Adds `locale=<language>` to every catalogue read and every cart call, so names and descriptions come in the page's language.                                                         |
| `LocaleSeo`                | `core/i18n/locale-seo.ts`                         | The canonical and language alternates of every page; see [SEO and structured data](./seo-and-structured-data.md#canonical-and-language-alternates).                                  |

The language is fixed for the life of a document. Changing it is a full page load under the other prefix, so the server draws the new language and nothing has to switch at run time.

### The language menu

The top bar's language menu (`layout/header/widgets/language`) lists the shop's languages, each named in its own script ("English", "বাংলা") beside its flag. Each entry is a real link to the same page under the other prefix, with the query and fragment kept.

- Choosing a language writes the `st_locale` cookie for one year, only when the shopper has allowed functional cookies (see [Cookie consent](./cookie-consent.md#functional)).
- `st_locale` is read for one thing: the address `/` answers `302` to the remembered language, else English. A share link and a payment link without a language use it the same way.
- Nothing redirects on the browser's language or on an IP address.

A language switched off in Settings › Languages leaves the menu, the alternates and the sitemap within a minute, and its addresses answer `301` to the same page in English.

## Where the words come from

| Kind of text                                                       | Source                                                            | In another language               |
| ------------------------------------------------------------------ | ----------------------------------------------------------------- | --------------------------------- |
| Interface text: buttons, labels, messages                          | `public/assets/i18n/en.json` and `bn.json`, through Transloco     | The same key in each file         |
| Catalogue content: names, descriptions, options, facts, categories | The API, in the language the request names                        | Written per language in the admin |
| Legal pages, FAQ, blog posts                                       | The API (`/catalog/pages/:slug`, `/catalog/faq`, `/catalog/blog`) | Written per language in the admin |
| Names and delivery details a shopper types                         | Stored as typed, in English letters                               | Not translated                    |

Transloco is set up in `app.config.ts`: English is the default and the fallback, a missing key falls back to its English value, and the dictionary loads from the site's own address (`TranslocoHttpLoader`). On the server the file is read from disk, never fetched over the network (see [The shop's own files](./page-server-under-load.md#the-shops-own-files)). A dictionary that fails to load does not fail the page: the render goes ahead on the fallback.

Rules for interface text:

- Add every key to `en.json` and `bn.json` in the same change. `pnpm check:i18n-parity` fails when a key is missing in one, when a Bengali value has no Bengali letters, or when the brand is shortened.
- Use a key for fixed interface text only. Catalogue labels are data: draw them as the API supplies them, and create no key for them.
- A sentence with a value takes it as a named placeholder (for example a `count` or an `order`), never by joining pieces of text.

How the Bengali is worded, and the list of words that stay in English letters, is in [How the Bengali is written](../maintenance/languages.md#how-the-bengali-is-written).

## Type on Bengali pages

- **Fonts.** The font stack is Public Sans, then Noto Sans Bengali, so Latin letters and digits inside Bengali text keep the shop's own font. Both are served from the shop's own address. `preloadLocaleFonts()` adds a preload for the Bengali face on `bn` pages, as `index.html` preloads the English one, so the first paint already has it and no word moves when the font arrives.
- **One style block.** `scss/base/_bengali.scss` applies to `:lang(bn)`: no letter spacing (it pulls joined letters apart), taller lines on headings, buttons and labels (tight heights clip the vowel signs), and semibold where the theme relies on capital letters, which Bengali does not have.
- **Digits.** Bengali pages write prices, sizes, PIN codes, phone numbers, order numbers and dates in English digits. Code that formats a number or a date for the page passes the language through `intlLocale()`, which turns `bn` into `bn-IN-u-nu-latn`.
- **Dates.** The `shopDate` pipe writes a date as day, month and year in Kolkata time, never the time of day: "8 Nov 2026" in English, and the full Bengali month name with English digits on a Bengali page.
- **Addresses.** Product and category addresses stay in English letters in both languages; only the prefix changes.

The fonts themselves, their fallbacks and how they are updated are in [Styles, dark mode and fonts](./styles-and-fonts.md#fonts).

## Currency

### What the shopper sees

The top bar's currency menu shows the current currency's code (`INR`) and lists the shop's currencies. Choosing one changes every price on the page in place: the page does not reload and keeps its scroll position.

1. The shop asks the API for the day's rates (`GET /currency`).
2. It sets the chosen currency, with its rate and symbol, and reads the cart again for its prices.
3. When that takes over half a second, the Brand Kit's Currency change loader covers the page on a see-through veil until it is done (see [Loading animations](./sharing-and-brand.md#loading-animations)).
4. With no answer in ten seconds, or a currency the shop does not sell, the currency stays as it was and a message says "We couldn't change the currency. Please try again."

A tab that comes back into view after an hour or more fetches the day's rates quietly, without the loader.

### Where rates come from

Every stored price is in rupees. Other currencies are worked out from it.

- `GET /currency` lists the enabled currencies that have a rate. Each row carries `shopRateFromINR`: the stored rate with the PayPal mark-up on top for every currency but rupees. It is the same figure the checkout charges, so a price seen while browsing is the price at checkout.
- `toShopCurrency()` (`data-access/services/currency.service.ts`) turns a row into the shape the price pipe reads: the code, the symbol, two decimals, and the shop rate as `exchange_rate`.
- While a gateway for foreign currencies is not set up, the API lists rupees only, so the menu offers no currency the shopper could not pay in.

### How a price is drawn

The `currencySymbol` pipe (`shared/pipes/currency-symbol.pipe.ts`) draws every browsing price:

```text
shown = price in rupees × selected currency's exchange_rate
```

It writes the currency's symbol before the amount. An amount that is not a real number (a price still loading as text, a broken rate) shows nothing. The pipe is impure on purpose: the selected currency arrives through a signal after start-up, and a pure pipe would keep its first answer.

| Amount                                         | Currency shown                                                               |
| ---------------------------------------------- | ---------------------------------------------------------------------------- |
| Prices on cards, product pages, the cart       | The selected currency, converted in the browser                              |
| The checkout's lines and totals                | The selected currency, converted by the API in the quote at that day's rate  |
| The wallet and gift card balances              | Rupees always; the checkout shows what they take off in the order's currency |
| Tax invoices and the order's "On your invoice" | Rupees always                                                                |
| Structured data and link previews              | Rupees always: the canonical price                                           |
| A payment link                                 | The currency and rate it was sent in                                         |

A rupee total at checkout is a whole rupee; another currency's total has two decimals.

### Where the choice is kept

`SettingStore` (`core/state/setting.store.ts`) holds `selectedCurrency` and saves it in `localStorage` under `selectedCurrency`.

- The saved currency is restored before the settings load. With none saved, the shop starts in the default currency named in `public/assets/data/setting.json` (rupees).
- A saved value that cannot be read (storage the browser blocks, or a value that is not a currency) counts as none saved, and the shopper's next choice writes over it.
- When the shop's currency list arrives, a saved choice takes that day's rate and symbol, and a currency the shop does not sell any more falls back to rupees (`useCurrencies`).
- The choice is strictly necessary, not optional: it is saved whatever the cookie decision, and a refusal does not delete it.
- The server draws every page in the default currency, because it cannot see the browser's storage; the browser applies the saved choice when the page wakes.

### Currency at checkout

The checkout asks the API for a quote in the selected currency, and the currency decides the gateway: an INR online gateway for rupees, PayPal for any other. The checkout can change the shop's currency itself: **Pay in ₹ instead**, the **Please choose your currency** list, and the two popups after a payment that did not go through all call the same `setCurrency`, so every price in the shop follows. See [Checkout and pay pages](./checkout-and-pay-pages.md#6-payment).

## Adding a language or a currency

- **A language** is added in Settings › Languages, not in code; see [Language settings](../admin/languages.md). The shop then needs its dictionary file `public/assets/i18n/<code>.json`, which ships with a release, and, for a script the font stack does not cover, a font and an entry in `LOCALE_FONT_PRELOADS`.
- **A currency** is enabled in the admin's Currencies page with its rate. The shop lists it on the next read of `GET /currency`; no storefront change is needed. A currency that should appear with its own name in the checkout's popups is added to `POPUP_CURRENCIES`.

## Limitations

- Browsing prices are written one way for every currency: the symbol, then the amount with two decimals.
- The first paint of a page is in the default currency. A shopper with another currency saved sees prices change once when the page wakes.
- The default currency comes from a settings file shipped with the build, not from the admin.
- Interface text for a language ships with a release; only catalogue and page content can be written in the admin.
