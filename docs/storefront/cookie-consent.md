---
title: Cookie consent
wide: true
description: The shop's cookie box and Cookie settings popup, the categories, the one list of everything the shop stores, what a refusal removes, what runs only after consent, the record kept on the server and the table in the Privacy Policy.
status: implemented
audience: [beginner, frontend, backend]
last_verified: '2026-12-24'
search_keywords: cookie consent box banner cookie settings necessary functional analytics targeting marketing promotional not in use st_consent policy version cookie list privacy policy table refuse accept all necessary only consent record consentEvents st_locale st_theme st_recent st_search st_newsletter st_events youtube
source_of_truth:
    - apps/storefront/src/app/core/consent/consent.store.ts
    - apps/storefront/src/app/core/consent/cookie-catalogue.ts
    - apps/storefront/src/app/core/consent/cookie-catalogue.spec.ts
    - apps/storefront/consent-ask.vite.ts
    - apps/storefront/src/app/shared/ui/cookie
    - apps/storefront/src/app/layout/layout.html
    - apps/storefront/src/app/layout/footer/widgets/links/links.html
    - apps/storefront/src/app/features/page/static-page/static-page.ts
    - apps/storefront/src/app/core/brand/theme-mode.ts
    - apps/storefront/src/app/layout/header/widgets/language/language.ts
    - apps/api/src/privacy/privacy.controller.ts
---

# Cookie consent

The shop asks every visitor once which optional cookies it may use, and nothing optional runs before the answer. This page describes the box and the popup a shopper sees, the one list of everything the shop stores in a browser, and how a developer adds to that list.

## What the shopper sees

**The box.** A first-time visitor sees the **Cookies** box with the page: "We use necessary cookies to run the shop. With your OK, we also use a few to remember your choices." and a link, **Read our Privacy Policy**. It has three buttons, and refusing takes one click, the same as accepting:

| Button             | Result                                                              |
| ------------------ | ------------------------------------------------------------------- |
| **Necessary only** | Saves a decision with every optional category off                   |
| **Accept all**     | Saves a decision with every category that is in use on (Functional) |
| **Choose cookies** | Opens Cookie settings                                               |

**Cookie settings.** The popup lists each category, and the footer's **Cookie settings** link reopens it at any time.

| Category                                                     | Control                                                                 | What it covers                                                         |
| ------------------------------------------------------------ | ----------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| **Strictly necessary**                                       | **Always on**                                                           | "Sign-in, your cart and security. The shop cannot work without these." |
| **Functional**                                               | A switch; "While this is off, your language resets on your next visit." | "Remember your choices."                                               |
| **Analytics**, **Targeting**, **Marketing**, **Promotional** | **Not in use**: no switch                                               | Nothing of these kinds runs on the shop                                |

Each of the first two categories has **See the N items**, which opens its rows from the cookie list. The popup ends in **Save my choices**, **Necessary only** and **Accept all**. A category with nothing behind it says so in place of a switch that would do nothing, and Accept all leaves it off, so nobody agrees to something that does not exist. Offers by email and SMS are a separate choice, made at sign-up and in the account (see [Marketing consent](../business-flows/marketing-consent.md)).

## The decision

`ConsentStore` (`core/consent/consent.store.ts`) owns the decision. The browser's `st_consent` cookie is the live answer, because the shop must know before any request returns.

| Field        | Content                                                                            |
| ------------ | ---------------------------------------------------------------------------------- |
| `id`         | A random id, so a guest's history can be kept without knowing who they are         |
| `version`    | The cookie policy version the decision was made under                              |
| `savedAt`    | When it was saved                                                                  |
| `categories` | `functional`, `analytics`, `targeting`, `marketing`, `promotional`, each on or off |

The cookie lasts one year (`Path=/`, `SameSite=Lax`, `Secure` on HTTPS). A decision counts only when its version equals `COOKIE_POLICY_VERSION` and it has an id and categories; anything else reads as no decision, and the box asks again.

| Member                   | Use                                                                               |
| ------------------------ | --------------------------------------------------------------------------------- |
| `allows(category)`       | Whether an optional feature may run. False until a decision says yes.             |
| `decided()`, `boxOpen()` | Whether a decision exists; whether the box shows (browser only)                   |
| `save(categories)`       | Writes the cookie, removes what a refusal removes, and sends the record           |
| `openSettings()`         | Asks for the Cookie settings popup                                                |
| `syncAccount()`          | At sign-in: sends this browser's decision to the account, or adopts the account's |

## The cookie list

`core/consent/cookie-catalogue.ts` is the one list of what the shop stores. Cookie settings draws its rows from it, and so does the table in the Privacy Policy, so what shoppers read cannot drift from what the code does.

### Strictly necessary

| Name                        | What it does                                                                    | Kept for                    |
| --------------------------- | ------------------------------------------------------------------------------- | --------------------------- |
| `st_access`, `st_refresh`   | Keep the shopper signed in                                                      | 15 minutes, 30 days         |
| `st_csrf`                   | Protects forms from forgery                                                     | This visit                  |
| `st_guest`, `ngrx_cart`     | Hold the cart                                                                   | 30 days, until cleared      |
| `st_wishlist`, `st_compare` | Hold the wishlist (before sign-in) and the compare list                         | Until the browser is closed |
| `selectedCurrency`          | Remembers the currency                                                          | Until cleared               |
| `st_consent`                | Remembers this choice                                                           | 1 year                      |
| `sw.js`                     | Lets the shop install as an app and keeps it up to date; holds no personal data | Until cleared               |
| Google, Facebook            | Only on the sign-in pages, for those buttons                                    | Set by them                 |

A guest's cart is kept 30 days. Once somebody has signed in, a cart that could not join their account yet is kept at most as long as the session's own cookies, and it goes with the browser's copy of their cart when the session ends, so the next person on that browser sees neither.

The currency a shopper picks is strictly necessary: the switch could not work without it, so it is saved whatever the choice and a refusal does not delete it. The wishlist and compare cookies are necessary because the shopper creates them by pressing a button.

### Functional

| Name                             | What it does                                                        | Kept for                      | After a refusal                          |
| -------------------------------- | ------------------------------------------------------------------- | ----------------------------- | ---------------------------------------- |
| `st_locale`                      | Remembers the language, for the address `/`                         | 1 year                        | Removed; never written                   |
| `st_theme`                       | Remembers light or dark mode                                        | 1 year                        | Kept for this visit only                 |
| `st_recent`                      | The products the shopper viewed last                                | Until cleared                 | Removed; nothing is remembered           |
| `st_search`                      | Recent searches                                                     | Until cleared                 | Removed; the search box shows no history |
| `st_newsletter`                  | Stops the newsletter popup returning                                | 7 days to 5 years             | Removed; never written                   |
| `st_events`                      | Remembers which event popups the shopper closed or asked not to see | Until that event's popup ends | Removed; never written                   |
| YouTube (`youtube-nocookie.com`) | Plays the shop's videos after play is pressed                       | Set by them                   | Unaffected: see below                    |

Nothing from YouTube loads until a shopper presses play on a video. That press is the consent for that one video, and YouTube sets its own cookies only then.

### What a refusal does

`save()` takes effect at once. With Functional off, before it returns:

- the cookies in `OPTIONAL_COOKIES` (`st_locale`, `st_newsletter`, `st_events`) are deleted;
- the stored items in `OPTIONAL_STORAGE` (`st_recent`, `st_search`) are removed from `localStorage`;
- the cookies in `VISIT_ONLY_WHEN_REFUSED` (`st_theme`) are rewritten without an expiry, so the light or dark choice holds for this visit and the switch never looks broken.

From then on each optional feature checks `ConsentStore.allows('functional')` before it stores anything: the language menu before it writes `st_locale`, the light/dark switch before it gives `st_theme` a year, the product page before it notes a recent view, the search box and the Search page before they keep a term or a product, and the newsletter and event popups before they remember being closed.

## How the box is drawn with the page

A box drawn by the browser after the scripts would arrive seconds after the page on a phone and, on a category page, would be the largest thing on the first screen. So the box is part of the page the server sends, and a script in the page head decides whether it shows.

1. **The server draws the box in every page, hidden.** The HTML is the same for every visitor, so it can be cached. The box sits in its own `@defer (on idle; hydrate on idle; hydrate on interaction)` block in `layout.html`.
2. **A script in the head runs before the first paint.** `consent-ask.vite.ts` adds it to `index.html` at build, right after the charset line and before any stylesheet, so it never waits for one. When the visitor has no `st_consent` decision for the current policy version (the same test as `ConsentStore`), it adds the class `st-consent-ask` to `<html>`, and the box's own style shows it. A first-time visitor sees the page and the box together; a returning visitor never sees the box, not even for a moment.
3. **The box's code loads once the page is idle**, or at once when the box is tapped first. When it has run, it removes the mark, and from then `boxOpen` alone decides.

**A tap before the box wakes.** Angular queues a tap made before the box's code has loaded and replays it. A tap that arrives while the box is already waking is not replayed, so the head script also notes on `<html>` which button was tapped first (`data-st-consent-tap`), and the box carries that tap out once awake when no replay did. On a slow phone both can arrive. The box's buttons therefore act only while no decision exists, and the popup opens once however often it is asked, so a decision is never saved or recorded twice.

The footer is awake from the start and the box is not, so on a slow device a tap on the box's **Accept all** or **Necessary only** can be carried out after a later tap on the footer's **Cookie settings** has already opened the popup. The box's answer is saved and never closes the popup (`CookieSettings.answerFromBox`): the popup the visitor asked for stays open, with its switch showing the answer just saved. Only the popup's own buttons close it.

## The record on the server

The cookie is the live answer; the API keeps the history.

| Method | Path               | Caller                      | What it does                                                                                                      |
| ------ | ------------------ | --------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| POST   | `/privacy/consent` | Public (guest or signed in) | Adds one row to `consentEvents`: the categories, the policy version, and the account or a hash of the guest's id  |
| GET    | `/privacy/consent` | Public (guest or signed in) | The caller's latest row, or everything optional off when there is none. A guest names their id with `?consentId=` |

- The history is add-only: every change is a new row, and the latest row is the effective state. A row is never edited.
- A guest is known by the random `id` in their decision, else their cart cookie; only a SHA-256 hash is stored. No raw IP address or user agent is kept. The write takes the id as `consentId` in its body and the read takes it as the `consentId` query value; both make the guest's key in one place (`guestIdHash`), so a guest's read finds the rows their writes stored. A signed-in caller is read by account, and the id is ignored. While the browser holds a refresh cookie, a read or write whose access cookie has lapsed is answered `session_expired`, so the browser refreshes first and the choice is stored on the account, never under a guest id.
- Writes are rate-limited per IP address (`consent_write`).
- A failed write never blocks the shopper: the browser still holds the decision.
- **At sign-in** the cookie box calls `syncAccount()`. A browser that holds a decision sends it to the account. A browser with none takes the account's latest decision when it was made under the current policy version, so a shopper who answered on their laptop is not asked again on their phone. Otherwise the box asks.

## The table in the Privacy Policy

A line holding only `[cookie-list]` in a legal page's text marks where the shop draws the **Cookie list** table (`shared/ui/cookie/cookie-list`): name, what it does, category and how long it stays, for every necessary and functional item. `splitAtCookieList()` in the static page cuts the page's text at that line and draws the table between the two parts. A page without the line shows no table. Staff edit the page's text under Admin › Pages; see [Admin › Pages](../admin/pages.md#cookie-table).

## The policy version

`COOKIE_POLICY_VERSION` names the list as shoppers agreed to it. Any change to the list raises it in the same release, so the box asks every visitor again: an added item, an item moved between categories, an item kept differently after a refusal, or different words for what an item does or how long it stays.

`cookie-catalogue.spec.ts` enforces this. It keeps a fingerprint of the list for each version (the items, their category, what a refusal does with them, and their words in both languages) and fails until the version is raised and the fingerprint it prints is recorded as a row for that version. A recorded row is never edited. The spec also checks that every item is named in both languages.

## Layout rules

The styles in `scss/components/_cookie_bar.scss` keep every button label whole at any screen size, language and browser text size.

- Both templates set `--cookie-label-chars` to the length of the longest button label (`longestLabel()`). Buttons are at least that wide, and they stack at equal width when the box is too narrow to hold them side by side. A longer label or another language needs no stylesheet change.
- Sizes are in `rem`, so the box grows with the browser's text size. The box is at most 23.125rem wide and scrolls inside itself when it would be taller than the screen. On phones it sits above the bottom navigation bar.
- On screens under 30rem tall, such as phones on their side, the whole Cookie settings popup scrolls.
- While the box waits for an answer, the product page's buy bar stays away: the box sits where the bar would.

After a change to a label or a size, check the box and the popup from 320 px to 4K wide, in both orientations, in every language and at 200% browser text size. A label may wrap onto a second line but must never be cut off. `e2e/consent.spec.ts`, at the repository root, checks the first paint with every app script blocked.

## Adding something the shop stores

1. Decide the category. An item the shop cannot work without, or one the shopper creates by pressing a button, is strictly necessary. Anything that only remembers a preference is functional.
2. Add the item to `NECESSARY_ITEMS` or `FUNCTIONAL_ITEMS` in `cookie-catalogue.ts`, with translation keys for what it does and how long it stays, in both `en.json` and `bn.json`.
3. For a functional item, add its name to `OPTIONAL_COOKIES` or `OPTIONAL_STORAGE` so a refusal removes it, and check `ConsentStore.allows('functional')` before the feature writes it.
4. Raise `COOKIE_POLICY_VERSION` and record the fingerprint the spec prints.
5. A feature of a category that is not in use (analytics, targeting, marketing, promotional) also takes that category out of `EMPTY_CATEGORIES`, which gives it a switch in Cookie settings, and checks `allows()` for that category.

## Limitations

- Only the Functional category has anything behind it. Analytics, Targeting, Marketing and Promotional show **Not in use**.
- The API's record carries no IP address or user agent hash.
- `POST /privacy/export` and `POST /privacy/erase` acknowledge a signed-in customer's request and start no work. The shop has no screen that calls them.
