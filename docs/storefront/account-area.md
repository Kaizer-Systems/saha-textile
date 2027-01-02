---
title: Account area
wide: true
description: The shop's sign-up, sign-in and recovery pages, the pages under My account, the wishlist and the compare list, with their routes, labels, data and limits.
status: scaffolded
audience: [beginner, frontend, backend]
last_verified: '2027-01-02'
search_keywords: sign up register verify code otp sign in log in password forgot reset activate account verify email google facebook social sign-in methods step-up dashboard profile edit email phone saved address wallet gift cards offers notifications points bank details refund wishlist compare logout guard session
source_of_truth:
    - apps/storefront/src/app/pages/auth
    - apps/storefront/src/app/pages/account
    - apps/storefront/src/app/pages/account.page.ts
    - apps/storefront/src/app/pages/wishlist.page.ts
    - apps/storefront/src/app/pages/compare.page.ts
    - apps/storefront/src/app/features/auth
    - apps/storefront/src/app/features/account
    - apps/storefront/src/app/features/shop/wishlist
    - apps/storefront/src/app/features/shop/compare
    - apps/storefront/src/app/core/auth
    - apps/storefront/src/app/core/guards
    - apps/storefront/src/app/core/state/auth.store.ts
    - apps/storefront/src/app/core/state/account.store.ts
    - apps/storefront/src/app/core/state/wishlist/wishlist.store.ts
    - apps/storefront/src/app/core/state/compare/compare.store.ts
    - apps/storefront/src/app/core/state/lists/session-cookie-list.ts
    - apps/storefront/src/app/data-access/adapters/customer-to-account-user.ts
    - apps/storefront/src/app/data-access/services/account.service.ts
    - apps/storefront/src/app/data-access/services/account-address.service.ts
    - apps/storefront/src/app/data-access/services/contact-change.service.ts
    - apps/storefront/src/app/data-access/services/wallet.service.ts
    - apps/storefront/src/app/data-access/services/wishlist.service.ts
    - apps/storefront/src/app/shared/ui/modal/edit-profile-modal
    - apps/storefront/src/app/shared/ui/social-sign-in
    - apps/storefront/src/app/shared/util/saved-address.ts
    - apps/api/src/auth/storefront-auth.controller.ts
---

# Account area

The account area is everything a shopper does as a named person: creating an account, signing in, recovering a password, and the pages under **My account**. This page describes those screens as the shopper meets them and as the storefront builds them. The rules the API applies (sessions, cookies, codes, step-up) are in [Security, sessions, and authorization](../backend/security-and-identity.md#customer-identity), and the flows from the API's side are in [Identity, account, and admin resume](../business-flows/identity-account-and-admin-resume.md#storefront-methods).

## Routes

Every route is served under the page language (`/en/…`, `/bn/…`) and is never indexed: `/account`, `/auth`, `/wishlist` and `/compare` are private paths (see [SEO and structured data](./seo-and-structured-data.md#private-pages)).

| Route                                   | Screen                                    | Guard                                       |
| --------------------------------------- | ----------------------------------------- | ------------------------------------------- |
| `/auth/register`                        | Sign-up                                   | `guestOnlyGuard`, `abandonSignupGuard`      |
| `/auth/login`                           | Sign-in                                   | `guestOnlyGuard`                            |
| `/auth/otp`                             | Sign-in with an emailed code              | `guestOnlyGuard`                            |
| `/auth/forgot-password`                 | Ask for a reset link                      | `guestOnlyGuard`                            |
| `/auth/update-password?token=…`         | Set a new password from the reset link    | None: the link is the key                   |
| `/auth/activate?token=…`                | Activate an account staff created         | None: the link is the key                   |
| `/auth/verify-email?token=…`            | Confirm an email address (no screen)      | None: the link is the key                   |
| `/account`, `/account/*`                | My account and its pages                  | `AuthGuard`, on the `account` shell         |
| `/wishlist`                             | Wishlist                                  | None: guests keep a list too                |
| `/compare`                              | Compare                                   | None: the list belongs to the browser visit |
| `/gift-cards`, `/gift-cards/add/<link>` | Buy a gift card, add a received one       | None; adding asks for sign-in               |
| `/offers?stop=…`, `/offers?confirm=…`   | Stop offers, confirm a newsletter sign-up | None: the link is the key                   |

`AuthGuard` sends a signed-out shopper to `/auth/login` and remembers the route asked for (the router's own internal address, never an absolute one), so a sign-in with a password or a one-time code returns there. `guestOnlyGuard` sends a signed-in shopper to `/account/dashboard`. Both guards decide what to draw, not what may be read: the API authorizes every request against the session.

The shop's server never receives the session cookie, so it cannot say who is asking for a guarded address such as `/checkout` or `/account/dashboard`. It draws a loader there (`Login.asking`), never the sign-in form, and the browser then shows the page asked for, or the form to a guest. `/auth/login` asked for by its own address is drawn whole.

## The session in the browser

The browser holds no token. The API sets the session in httpOnly cookies, and the storefront keeps only a sanitised copy of who is signed in.

| Piece                     | File                             | What it holds or does                                                                                                                                                                                                                                                                                                      |
| ------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `StorefrontAuthGateway`   | `core/auth/auth-gateway.ts`      | The one boundary for sign-in calls. Screens, guards and stores depend on it, never on `HttpClient`. `HttpStorefrontAuthGateway` is its only adapter.                                                                                                                                                                       |
| `AuthStore`               | `core/state/auth.store.ts`       | `status` (`unknown`, `anonymous`, `authenticated`), the signed-in `user`, the last `error` as a translation key, `pending` while a request runs, and `sessionGone` once the API has said that the session is over: this browser's copy of the customer's bag then goes with it. An answer that never came decides nothing. |
| `AccountStore`            | `core/state/account.store.ts`    | The customer as the account pages draw it (name, email, phone, saved addresses), read from `GET /auth/storefront/me` and replaced by each write's answer.                                                                                                                                                                  |
| `provideSessionBootstrap` | `core/auth/session-bootstrap.ts` | In the browser, resolves the session before the router runs, so a guard never bounces a signed-in shopper while the page wakes.                                                                                                                                                                                            |
| `refusalCode`             | `core/auth/refusal-code.ts`      | Reads the stable refusal code from an API error (`issues[].code` first), which the screen shows as a translated sentence.                                                                                                                                                                                                  |
| `ResendCountdown`         | `core/auth/resend-countdown.ts`  | The "Send a new code" wait: the server's own time where it gives one, else the schedule 30 seconds, 2 minutes, 10 minutes, 1 hour.                                                                                                                                                                                         |

The server draws every page as a guest: it has no cookie jar, and a personal page is never drawn or cached on the server. After a successful sign-in, sign-up or activation the store adopts the returned user, loads the account, and asks for the CSRF token again, so the API binds it to the new session.

Signing in also triggers three follow-ups elsewhere in the app:

- The wishlist merges the guest list into the account (see [Wishlist](#wishlist)).
- The cookie box sends this browser's cookie decision to the account, or takes the account's decision on a browser that has none (see [Cookie consent](./cookie-consent.md#the-record-on-the-server)).
- A **Notify me** pressed while signed out is sent after any way of signing in, on the next page, and kept until the API has answered ([Notify me across sign-in](../business-flows/cart-and-intent.md#notify-me-across-sign-in)).

## Sign-up

`/auth/register` creates no account until the email address and the mobile number are both proven. The form renders the server's view of the sign-up and never claims a verified state of its own.

1. The shopper types **Full Name**, **Email Address** and **Phone Number** (a country code picker and a number, typed or pasted with spaces, a + or Bengali digits; the API reads the number of its country from it, and the box then shows that number). The picker leaves out the [countries we don't offer](../admin/countries-not-offered.md). Names take English letters only.
2. **Verify** beside a field starts the sign-up on the server (`POST /auth/storefront/signup/start`, or `…/signup/field` when one is in progress) and sends a six-digit code to that field (`…/signup/otp/request`). The other field goes along only when it is filled in, so either one can be verified first. A number of a country the shop doesn't offer is refused before a code goes: "We don't offer San Marino."
3. The code box appears once the server says a code went out: "Enter the code we sent to …". **Submit** checks it (`…/signup/otp/verify`). A proven field reads **Verified** with a **Change** link. Change reopens the field without sending anything; the proof stands until the shopper presses Verify with a different value.
4. Each field has five sends, with a growing wait before the next. The button shows the seconds left; when none remain the page says "No codes left for this. Try again later or use a different address." The server also limits codes for each address, each network and the whole shop, and answers with the same line. When Verify is pressed twice, one code goes out and the second press reads "A code was just sent. Please wait a moment before asking for another." When the message could not be sent, the page says so and the send is not counted.
5. The shopper types a **Password** of at least 12 characters and its confirmation, ticks **I agree with Terms and Privacy**, and may tick the one optional box, **Send me offers by email and SMS.** A plain line above it says account and order messages come either way.
6. **Sign Up** is enabled once both fields are verified and the form is complete. When only the name is missing or unusable by then, its box says so. Sign Up sends the name as it stands at that moment, the password, the two boxes, the page language and a request key, and no identifier: the API creates the account from the values it verified (`…/signup/finalise`). The shopper lands on `/account/dashboard`, signed in.

| Situation                                                                  | What the page does                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The page is reloaded                                                       | It asks `GET /auth/storefront/signup` and redraws the fields, the verified marks and the waits that are really left.                                                                                                                                                                                                                            |
| Verify is pressed in a second tab                                          | The open sign-up goes on: the same email or phone keeps its proof, its code and its wait, and a different one is verified anew. A field proved in the other tab turns **Verified**, and no code is sent.                                                                                                                                        |
| The shopper leaves the page inside the shop                                | `abandonSignupGuard` discards the sign-up (`DELETE /auth/storefront/signup`) without holding up the navigation, unless another tab of the browser still shows it (`OpenSignupTab`): then the last tab to be left does. A record left alone expires on the server.                                                                               |
| The sign-up ended meanwhile (its time ran out, or another tab finished it) | Verify begins a new one with what is typed, and sends the code; both fields are then proven anew. A code or Sign Up reads "That took too long. Please start again.", and the next Verify begins the new one. A Google or Facebook sign-up is never begun again by Verify at once: the page says it ended and offers the provider buttons again. |
| A proven email or phone already has a usable account                       | The alert reads "An account already exists with these details." with **Sign in to that account** (no second code: `…/signup/sign-in-existing`) and **Use different details**.                                                                                                                                                                   |
| A proven email or phone belongs to a blocked account                       | The support message (`account_not_accessible`), which names the shop's help address, with nothing to press.                                                                                                                                                                                                                                     |
| Too many tries or new sign-ups from one network                            | "Too many tries. Please wait a few minutes and try again."                                                                                                                                                                                                                                                                                      |
| The sign-up took too long                                                  | "That took too long. Please start again."                                                                                                                                                                                                                                                                                                       |
| The API does not take what was typed                                       | "Please check the details you typed and try again." Every general code of an API answer has its own sentence, in both languages.                                                                                                                                                                                                                |

### Sign-up through Google or Facebook

The provider buttons (`shared/ui/social-sign-in`) show only on an empty sign-up page and on the sign-in page. Their scripts load on those pages alone.

- A provider account the shop knows signs the shopper in and opens Home. When that account is blocked, the page shows the support message (`account_not_accessible`) instead.
- An unknown one starts a sign-up on the server and opens `/auth/register`, which reads it back: the name and email are filled in, a Google address is locked and already verified, the password fields and the provider buttons are hidden, and a banner says what is left ("Continuing with Google. Your email is already verified — confirm your phone number to finish."). A Facebook address arrives unproven and takes a code like any other.
- A Google address that already has an account starts nothing. The sign-in page opens in its one-time-code mode with the address filled in and the line "This email already has an account. Send yourself a code to sign in, then connect Google from Sign-in methods." The address travels in the navigation state, never in the URL.
- Leaving a Google sign-up unfinished also hands Google's consent for this site back, so Google's button does not greet a returning customer who has no account here.

## Activation and email confirmation

Both pages are opened from a link in a message, send their token only from the browser (a mail system that merely fetches links uses nothing up) and land on the home page.

| Link                         | What the shopper sees                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/auth/activate?token=…`     | The sign-up form in its activation mode, headed **Activate Your Account**: every field filled from the link and disabled, the address the link came to marked **Verified**, the terms box, the offers box, and an optional password typed twice. **Activate Account** signs the shopper in and shows "Your account is ready. Welcome to Saha Textile." on Home. |
| `/auth/verify-email?token=…` | No screen. The address is marked proven, an active account is signed in, and Home shows "Your email address is confirmed."                                                                                                                                                                                                                                      |

A link that did nothing lands on Home with the reason: "This link has already been used.", "This link has expired.", or, for any other link that can't be used, a line that asks the shopper to get a new one (`link_invalid`). A link works only while the account still holds the address it was sent to; after a change of email or mobile the older link answers `link_invalid`. The offer and consent side of these pages is described in [Marketing consent](../business-flows/marketing-consent.md#the-shop-screens).

## Sign-in

`/auth/login` has two choices that combine freely:

- **Email** or **Phone**: which identifier the shopper signs in with. Only the chosen one is sent, so typing a number never reveals whether an address exists. The country code picker here and on `/auth/forgot-password` lists every code, a country we don't offer included: a code left out would lock that customer out. Both pages take the number as people type it (`shared/util/typed-phone.ts`, by the rules the other forms use): spaces, dashes and Bengali digits are fine, an Indian number may start with 0, 91 or +91, and one typed with its own + keeps its own code. What is no number of that country after this, they say under the box.
- **Password** or **Use a one-time code**: which proof they offer. **Use my password** switches back.

**Remember me** applies to both proofs. The API turns it into a dated cookie with the long idle time, or a session cookie with a short one.

| Proof         | Steps                                                                                                                                                                                                                                                                          | A refusal reads                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| Password      | Identifier and password, then **Log In** (`POST /auth/storefront/login/password`).                                                                                                                                                                                             | "We could not sign you in. Check your details and try again." |
| One-time code | **Send** asks for a code (`…/login/email-otp/request`) and moves on to the code box with "If that email or phone is registered, a code is on its way to it. If none comes in a few minutes, ask for another." **Validate** checks the six digits (`…/login/email-otp/verify`). | "That code is not valid or has expired."                      |

Every failed password sign-in gets the same sentence, whatever the cause, and a code request answers the same for a known and an unknown identifier. While no sign-in code can go to anybody on that channel (it is switched off, or its template has no MSG91 ID), the request is refused for every identifier alike (`otp_not_sent`) and the page says so instead of opening the code box. The resend wait on this page follows the fixed schedule, because a wait computed from a real challenge would exist only for accounts that exist.

After a sign-in with a password or a one-time code the shopper returns to the route a guard interrupted, else to `/account/dashboard`. Google and Facebook open Home. When a leaked key has made the shop sign everyone out, the page says so above the form to each browser whose session was one of them, for 30 days: "For your security, we signed everyone out on …. Please log in again." (`GET /auth/storefront/session-notice`).

`/auth/otp` is a second, smaller door to the same one-time-code sign-in by email: the address on the first step, the code on the second. On both pages a code with digits missing isn't sent: the line under the box says how many it has.

## Password recovery

1. `/auth/forgot-password` takes an **Email** or a **Phone** number. The identifier only finds the account: the reset link always goes to the email address on that account.
2. The page answers "If the details are correct, an email is on its way to you." for every identifier. While no reset email can go to anybody it says, for every identifier alike, that the email could not be sent (`email_not_sent`). It offers **Sign in with a one-time code instead** for someone who has their phone but not their inbox.
3. The link opens `/auth/update-password?token=…`: **New password** (at least 12 characters) and **Confirm password**.
4. A successful reset signs out every session of the account and returns the shopper to `/auth/login`. An expired, used or unknown link reads "That reset link is not valid or has expired."

## My account

`/account` is a shell (`features/account/account.ts`) with a sidebar and a content area. The sidebar shows the shopper's initial, name and email above the menu. On phones and tablets the sidebar is closed and **Show Menu** opens it. The content area shows the Brand Kit's Account loader while a page loads, the breadcrumb reads Dashboard on every page, and the browser tab is named after the page inside ("My Wallet | Saha Textile").

| Menu entry                | Route                    | What it shows                                                    | Data                                                                                                       |
| ------------------------- | ------------------------ | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **Dashboard**             | `/account/dashboard`     | A greeting, three tiles, the profile and the sign-in details     | `AccountStore` (`GET /auth/storefront/me`); the tiles read `GET /storefront/wallet` and `GET /orders/mine` |
| **Sign-in methods**       | `/account/login-methods` | One-time code, password, Google and Facebook                     | `GET /auth/storefront/login-methods`                                                                       |
| **Notifications**         | `/account/notifications` | The two offer switches, then a notification list                 | `GET`, `PUT /storefront/account/offers`; the list reads a JSON file                                        |
| **Bank Details**          | `/account/bank-details`  | A bank and PayPal form                                           | A JSON file; nothing is saved                                                                              |
| **My Wallet**             | `/account/wallet`        | The wallet balance and its entries                               | `GET /storefront/wallet`                                                                                   |
| **Earning Points**        | `/account/point`         | A points balance and its entries                                 | A JSON file                                                                                                |
| **My Orders**             | `/account/order`         | The shopper's orders; `/account/order/details/<number>` for one  | `GET /orders/mine`, `GET /orders/mine/:orderNumber`                                                        |
| **Gift cards and wallet** | `/account/gift-cards`    | Both balances, Add a gift card, My gift cards, Statement, Wallet | `/storefront/gift-cards` routes                                                                            |
| **Saved Address**         | `/account/addresses`     | Saved addresses with Add, Edit and Remove                        | `AccountStore`; writes through `/storefront/account/address-book` and `…/addresses`                        |
| **Logout**                |                          | "Are you sure you want to proceed", then **Yes**                 | `POST /auth/storefront/logout`, then `/auth/login`                                                         |

`/account/refund` (Refund History) is a route with no menu entry.

### Dashboard

The dashboard greets the shopper by name and shows **Profile Information** (name, phone, the first saved address) and **Login Details** (email with **Edit**, and a link to Sign-in methods in place of a password).

**Edit** opens **Edit Profile** (`shared/ui/modal/edit-profile-modal`):

- **Full Name** is saved at once (`PATCH /storefront/account/profile`, the name alone).
- **Change email address** and **Change phone number** are sign-in credentials, so they move in two steps (`ContactChangeService`, `/storefront/account/contact`). The shopper first proves who they are, with the current password where the account has one and otherwise a code sent by email or SMS. The API then sends a code to the new value, and the account keeps the old one, still signing in and still receiving mail, until that code comes back. Only then does the value change: "That is updated. Other devices have been signed out." Links and codes sent before the change stop working.
- A change in progress lives on the server, so reopening the popup, on this device or another, shows the code step again with **Send a new code** and **Cancel**. A value that belongs to another account is refused with "That already belongs to another account." A new number of a [country we don't offer](../admin/countries-not-offered.md) is refused with "We don't offer San Marino.", because no code could reach it; the popup still shows the code of the number the account has.

### Sign-in methods

The page lists every way into the account and renders the server's answer after each change; nothing is patched ahead of the server.

| Row              | Shows                                                                                           | Action                                           |
| ---------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| One-time code    | Which verified channels can receive a code                                                      | None: always available where a channel is proven |
| Password         | "A password is set on this account." or "No password yet. Set one so you always have a way in…" | **Change Password** or **Set password**          |
| Google, Facebook | **Connected** with the provider's email, or **Not connected**                                   | **Disconnect**, or the provider's own button     |

Every action opens **Confirm it is you** first. The API decides the proof (`stepUpMethod`): the current password where one exists, else a six-digit code sent with **Send a code by email** or **Send a code by SMS** (`POST /auth/storefront/step-up/request`). For connecting a provider the proof is asked after the provider's own dialog, and the credential is held in memory only until then. The page never hides an action because it "would fail": removing the last way in is refused by the API with "That is the only way left to sign in." Ten wrong proofs in 15 minutes pause further ones: "Too many tries. Please wait a few minutes and try again."

### Notifications

**Offers by email and SMS** shows one row per channel, **Offers by email** and **Offers by SMS**: where it goes, since when it is on or off and where that was last set ("To … · on since 3 Dec 2026, at sign-up"), and a switch. A switch saves at once and says "Saved. You'll get offers by email." or its opposite; a refused change puts the switch back. A yes counts only for the address the row shows: when the account's address changed meanwhile, the switch stays off and the row shows the new one. A channel with no address on the account is disabled. The rules behind the switches are in [Marketing consent](../business-flows/marketing-consent.md).

### My Wallet

The wallet holds rupees whatever currency the shop is showing. The page shows the **Wallet balance**, one line on where the money comes from, and the **Transactions** table, ten to a page:

| Column | Content                                                                                                                           |
| ------ | --------------------------------------------------------------------------------------------------------------------------------- |
| No.    | Numbered across pages                                                                                                             |
| Date   | The entry's day                                                                                                                   |
| Amount | `+₹9,400` for money in, `−₹5,000` for money out                                                                                   |
| Remark | What it was, with the order: "Refund from order …, returned", "Used on order …", "Taken back after the PayPal dispute on order …" |
| Status | **Added**, **Used**, **Taken back** or **On hold**                                                                                |

Money an open PayPal dispute holds is listed first, as **On hold**, and a line above the table names the amount and the order. The wallet's rules are in [Customer wallet, refund rules and payment disputes](../business-flows/wallet-and-disputes.md#the-customer-wallet).

### Gift cards and wallet

The page (`features/account/gift-cards`) shows the **Gift card balance** with the next amount to lapse ("₹2,000 expires 10 Jan, in 34 days") beside the **Wallet** ("Never expires · from refunds"), then **Add a gift card** (a code typed or pasted; dashes and spaces do not matter), then three tabs that the arrow keys move between:

- **My gift cards**: each card or refund lot with what is left of it, who sent it and the day it lasts until.
- **Statement**: every move with the balance after it, narrowed by **Card** and **Period** (This year, All time), with **Download (PDF or Excel)**.
- **Wallet**: the My Wallet page, embedded without its heading.

Buying a card (`/gift-cards`) and adding one from its emailed link (`/gift-cards/add/<link>`) are described in [Gift cards](../business-flows/gift-cards.md#on-the-shop). A guest who presses **Add ₹… to my account** signs in and comes back to the same page, where the card is added without a second press.

### Saved Address

Each saved address is a card with **Edit** and **Remove**. A card shows only the parts its address has: no State where the country has none, and no Pin Code or Phone line when there is nothing to show in it. The country is written by its name in the page's language, never its code, also for a country the shop doesn't offer (`savedAddressLine`, `shared/util/saved-address.ts`; the Dashboard's address line uses it too). The address's own label ("Home") stands at the right of the name, or on the line above the name when it is too long to fit beside it. **Add Address** and Edit open one popup (`ShopAddressPopup`): **Name this address** ("For example Home, Office, Mum's place."), the shop's address form with the country's own rules (the country sets the State list, the phone code and what the postal code is called), and **Make this my default address**, ticked for a first address. Edit opens filled from the saved address (`IUserAddress.saved`, the row as the server answered it), so only what is wrong needs typing: a second street line joins the street, the line under an Indian PIN code says which place that PIN is, and a State is filled from the PIN only where the address has none. **Save address** writes through the checked address-book routes, and adds one address when it is pressed twice ([Saves that add something once](../backend/adds-once.md)). An address saved in a country the shop doesn't offer opens with that country; it saves once an offered country and phone code are picked, and until then the popup says "We don't offer San Marino." Any other refusal says what to do in the same place, such as "This PIN code is in another State. Change the PIN code or the State." The country rules are in [Addresses and country data](../business-flows/addresses-and-geo-data.md#saved-addresses). The checkout offers the same addresses and can save a new one from its own form.

### My Orders

The orders list, one order's page, its parcels, money still due and its tax invoices are described in [Sets, My orders and quick view](./sets-orders-and-quick-view.md).

## Wishlist

A heart on a card or a product page toggles the product in the wishlist (`WishlistStore`).

| Shopper   | Where the list lives                                                                       | Limit        |
| --------- | ------------------------------------------------------------------------------------------ | ------------ |
| Guest     | The `st_wishlist` cookie: product ids only, gone when the browser closes                   | 50 products  |
| Signed in | The account (`GET`, `POST /storefront/wishlist`, `DELETE /storefront/wishlist/:productId`) | 200 products |

- The heart changes at once; a refused write puts it back with "Your wishlist could not be updated. Please try again.", or, when the list is full, "Your wishlist is full. Remove something to save this."
- At sign-in the guest list is merged into the account (`POST /storefront/wishlist/merge`) and the cookie is cleared. At sign-out the hearts show the guest list again.
- The server draws every heart outlined, because pages are shared; hearts fill in once the browser knows the list.
- `/wishlist` shows the list as product cards, newest first. A guest's cards come from `GET /catalog/cards` by id, so a product that left the shop drops out.

## Compare

The compare button on a card adds the product to a list of at most four (`CompareStore`), kept in the `st_compare` cookie for the browser visit and never stored on the server, for guests and signed-in shoppers alike. A fifth product is refused with "You can compare up to 4 products. Remove one to add this." `/compare` reads each product from the live catalogue, so prices and stock are today's, and draws one column per product with the same fact rows in each; a product that left the shop drops out of the list.

## API routes behind the account area

| Method            | Path                                                                              | Used by                                         |
| ----------------- | --------------------------------------------------------------------------------- | ----------------------------------------------- |
| GET               | `/auth/csrf`                                                                      | Every start, and after each new session         |
| GET               | `/auth/storefront/me`                                                             | Session bootstrap, `AccountStore`               |
| GET, DELETE       | `/auth/storefront/signup`                                                         | Resume and discard a sign-up                    |
| POST              | `/auth/storefront/signup/start`, `…/field`, `…/otp/request`, `…/otp/verify`       | Sign-up fields and codes                        |
| POST              | `/auth/storefront/signup/finalise`, `…/sign-in-existing`                          | Sign Up; Sign in to that account                |
| POST              | `/auth/storefront/oauth/state`, `…/google`, `…/facebook`                          | Provider sign-in and sign-up                    |
| POST              | `/auth/storefront/oauth/connect`, `…/disconnect`, `/auth/storefront/password/set` | Sign-in methods, behind step-up                 |
| GET               | `/auth/storefront/login-methods`, `/auth/storefront/session-notice`               | Sign-in methods; the signed-out line            |
| POST              | `/auth/storefront/step-up/request`                                                | A code for Confirm it is you                    |
| POST              | `/auth/storefront/login/password`, `…/login/email-otp/request`, `…/verify`        | Sign-in                                         |
| POST              | `/auth/storefront/password/forgot`, `…/password/reset`                            | Recovery                                        |
| POST              | `/auth/storefront/activate/read`, `…/activate`, `/auth/storefront/email/verify`   | Activation and email confirmation links         |
| POST              | `/auth/storefront/logout`, `…/refresh`                                            | Logout; the transport's one retry after a `401` |
| PATCH             | `/storefront/account/profile`                                                     | The name in Edit Profile                        |
| GET, POST, DELETE | `/storefront/account/contact`, `…/email`, `…/phone`, `…/resend`, `…/confirm`      | Changing the email or phone                     |
| POST, PUT         | `/storefront/account/address-book`, `…/:addressId`                                | Add and edit a saved address                    |
| DELETE            | `/storefront/account/addresses/:addressId`                                        | Remove a saved address                          |
| GET, PUT          | `/storefront/account/offers`                                                      | The offer switches                              |
| GET               | `/storefront/wallet`                                                              | My Wallet                                       |
| GET, POST         | `/storefront/gift-cards`, `…/add`, `…/statement`, `…/statement/:format`           | Gift cards and wallet                           |
| GET, POST, DELETE | `/storefront/wishlist`, `…/merge`, `…/:productId`                                 | Wishlist                                        |
| GET               | `/orders/mine`, `/orders/mine/:orderNumber`                                       | My Orders                                       |

The gateway also tells the transport which routes are credential routes (a `401` there means "refused", so no session refresh is tried) and which prove a session exists (`isSessionEstablishingEndpoint`). A route added to the gateway is added to those lists in the same change.

## Adding an account page

1. Create the feature under `features/account/<name>` and its page file under `pages/account/<name>.page.ts`. The `account` shell's guard covers it.
2. Add the menu entry to `features/account/sidebar/sidebar.html` and its tab title to `ACCOUNT_PAGE_TITLES` in `features/account/account.ts`, with the key in both `en.json` and `bn.json`.
3. Read data through a query in `data-access/queries` and a typed service; show a stable refusal code beside the control that asked, through `refusalCode`.
4. Keep personal data out of the server render: read it in the browser only, as the existing pages do.

## Limitations

- Of the dashboard's three tiles, **Balance** shows the wallet's balance in rupees (the wallet's own first page, as My Wallet reads it) and **Total Orders** the number of the shopper's orders (the total of My Orders). **Total Points** shows 0: the shop keeps no points.
- The notification list on Notifications, **Bank Details**, **Earning Points** and Refund History read the theme's demo files in `public/assets/data` (`notification.json`, `payment-account.json`, `point.json`, `refund.json`), the same for every shopper. **Save** on Bank Details writes nothing. The unread count beside Notifications in the menu comes from the same demo file.
- The shop has no screen for the shopper's active sessions and none for closing an account. Only staff delete a customer, from the admin.
- A guest's compare list and wishlist end when the browser closes.

## Related pages

- [Checkout and pay pages](./checkout-and-pay-pages.md): where a signed-in shopper buys.
- [Cookie consent](./cookie-consent.md): the cookies the account area sets and why each is necessary.
- [State and data ownership](./state-and-data.md#session-and-http-behaviour): the interceptors behind every call on this page.
