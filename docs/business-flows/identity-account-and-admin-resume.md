---
title: Identity, account, and admin resume
wide: true
description: Storefront sessions, OTP/OAuth, account boundaries, admin authorization, soft lock, and draft recovery.
status: scaffolded
audience: [beginner, frontend, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/storefront/src/app/pages/auth
    - apps/admin/src/app/features/auth
    - apps/admin/src/app/shared/ui/pin-pad
    - apps/api/src/auth
    - apps/api/src/admin
    - apps/api/src/first-admin.ts
    - packages/contracts/src/auth.ts
    - packages/contracts/src/auth-internal.ts
    - packages/contracts/src/admin-auth.ts
    - packages/contracts/src/session.ts
    - docs/engineering-live-context/codex-auth-architecture-db-and-request-plan.mdx
    - apps/api/src/auth/session.service.ts
    - apps/api/src/auth/admin-auth.controller.ts
    - apps/api/src/auth/sign-in-audit.ts
    - apps/api/src/addresses/address-book.controller.ts
---

# Identity, account, and admin resume

This page describes how customers and operators sign in, manage their accounts and resume work. For the security rules behind these flows, see [Security, sessions, and authorization](/backend/security-and-identity).

## Storefront methods

Customers can sign in with a password or a one-time code, using email or phone, or with Google or Facebook.

Signup creates no customer until both email and phone are verified. The finalisation step reads those values from server-held pending state.

- `GET /auth/storefront/signup` restores the safe projection after a reload.
- `POST /auth/storefront/signup/start` from a second tab goes on with the signup the browser has open. The same email or phone keeps its proof and its wait; a different one is verified anew.
- `DELETE /auth/storefront/signup` abandons the signup. The page sends it when it is left, unless another tab of the browser still shows the same signup.
- Each field shows where its code went and waits out the server's backoff before offering another. A code proves only the value it was sent to, and the codes are limited for each address, each network and the whole shop, whatever the browser's cookie says.
- **Change** on a verified field reopens it without spending a send.
- A mobile of a [country we don't offer](../admin/countries-not-offered.md) is refused (`country_not_offered`) when the signup starts, when the number is changed and when its code is asked for, before anything is written, counted or sent. A code sent before the country was listed still proves its number. The sign-in and forgot-password pages list every phone code, so a customer who has such a number still signs in with the password or an email code; no SMS goes to that number.
- Sign Up (`POST /auth/storefront/signup/finalise`) needs the terms box ticked (`termsAccepted`) and sends the name (`displayName`) and the one optional offers box (`offers`, unticked at first) as they stand; a signup with no name at all answers `signup_name_needed` and keeps its proof; see [Marketing consent](/business-flows/marketing-consent).

An account staff created is activated from its emailed link. `/auth/activate` is the sign-up page in an activation mode: `POST /auth/storefront/activate/read` returns what the link shows and changes nothing, every field is filled and disabled, and the page asks for the terms box, the offers box and an optional password. **Activate Account** (`POST /auth/storefront/activate`) turns the account active and signs the customer in. `/auth/verify-email` has no screen of its own: it sends its token (`POST /auth/storefront/email/verify`) and lands on the home page. A used, expired or broken link lands on the home page with the reason.

Guest browsing is always available, and public pages never return 401 to a guest. Login, registration, one-time-code and forgot-password are guest-only screens: a signed-in customer is redirected to `/account/dashboard`. `/account/*` routes redirect guests through the storefront `AuthGuard`.

After sign-in, after each session refresh, when the bag is read and before a sign-out, the API adopts a proven guest cart into the account's bag. A failed merge does not undo the sign-in. While the browser still holds a refresh cookie, the bag, the cookie choices, a product question and the newsletter box answer `session_expired` to a request whose access cookie has lapsed, so the browser refreshes first and the item goes into the account's bag, never a hidden guest bag.

Password recovery accepts an email or phone, but the phone only finds the account. The reset link always goes to the email on the account, and the answer is the same for a known or unknown identifier.

### Social signup and abandonment

A provider address that is already registered does not start a signup when the provider proved it. A Google sign-in whose email has an account returns `account_exists` with that address, or `account_not_accessible` for a disabled or locked account. The login card then switches to one-time-code mode with the address filled in. The code signs the person in, and they can connect Google from **Sign-in methods**.

When a signup code proves an email or phone that already has an account, the registration alert offers **Sign in to that account**, without a second code, or **Use different details**. Facebook does not prove its address, so a Facebook sign-in begins a signup and finds out at the email code. Accounts are never linked on an address.

An unknown Google or Facebook identity begins a server-held signup and opens `/auth/register`. On every arrival the page reads the pending record. It prefills the name and email, locks a provider-verified email, hides the password and other provider controls, and asks for the remaining phone proof. A reload keeps the record. In-app navigation away discards it unless another tab still shows it, and the record expires on its own otherwise.

Abandoning a Google-origin signup also asks Google Identity Services to revoke this site's grant for that email hint. This does not sign the person out of Google. A later attempt may ask for account selection and consent again. A completed signup keeps the grant.

Facebook initialization waits for `fbAsyncInit`, reads `window.FB` at call time and keeps `FB.login()` synchronous with the user gesture. OAuth state is single-use and is issued again after a refusal. Connect mode passes the provider credential to step-up instead of starting a sign-in.

## Browser session model

```mermaid
sequenceDiagram
    actor User
    participant Angular
    participant API
    participant Session as Session store

    User->>Angular: Login / OTP / OAuth completion
    Angular->>API: Unsafe request + CSRF token
    API->>Session: Create or rotate session family
    API-->>Angular: HttpOnly access/refresh cookies + sanitized profile
    Angular->>API: Authenticated request with credentials
    API->>Session: Validate session, user, token/permission versions
    API-->>Angular: Authorized resource or structured 401/403
```

Angular stores sanitized user and session status, never access or refresh secrets.

## Authentication outcome rules

- Login failure does not reveal whether an account exists.
- OTP and reset requests respond the same way for known and unknown accounts, and do the same work: the ask is written down, and the account is looked up and the code or link sent after the answer. When the message can go to nobody (switched off, or no template), the request is refused for every identifier alike.
- OTPs are short-lived, rate-limited, single-purpose and single-use. Sign-in attempts are counted per account (password) or per address typed (code), each reserved before the check in one atomic step, so tries sent together get exactly the limit. A step-up proof and an operator's current password are counted the same way.
- OAuth validates state, provider, nonce and verified identity facts.
- Connect mode never becomes a sign-in.
- Disabled, locked or deleted users receive no new session.
- Refresh rotation invalidates the previous token, and reuse revokes the family.
- Password and role changes invalidate affected sessions or permission versions.

## Account data

The account API owns the customer's profile name, addresses, sign-in methods, sessions and pending email or phone changes.

Saved addresses are written through `POST` and `PUT /storefront/account/address-book`, which check each address against the country rules and refuse a country we don't offer; see [Addresses and country data](/business-flows/addresses-and-geo-data). Address add and update use one atomic MongoDB statement, so concurrent edits do not replace the whole array. The customer's wallet is read through `GET /storefront/wallet`; see [Customer wallet, refund rules and payment disputes](/business-flows/wallet-and-disputes). Contact confirmation spends the change only while it still holds the value the code proved, ends the links and codes sent before it, signs the other devices out, changes the identifier and writes the audit record in one transaction. A unique-index race returns `contact_in_use`. A new mobile of a country we don't offer is refused before a code goes. A mobile number change is announced (`contact_change_requested`) by SMS to the old number and by email to the account's address, each showing only the new number's last four digits. Staff may change a customer's sign-in email or mobile from the admin customer page; that change is audited, signs the customer out everywhere, marks the new value unverified and sends the same announcement to the old details (see [Security, sessions, and authorization](/backend/security-and-identity#sign-in-and-account-changes)).

Personal records are never public offline cache, and object lookups enforce ownership.

## Account deletion and restore

```mermaid
stateDiagram-v2
    [*] --> Live
    Live --> Deleted: operator deletes (customer.destroy)
    Deleted --> Live: operator restores (customer.restore), previous status returns
    Deleted --> Deleted: restore refused, email or phone now held by another customer
```

Only an operator deletes a customer, from the CRM. The delete is refused while the customer's wallet holds money (`customer_wallet_has_money`), or while an order of theirs isn't finished or has money held or still to go back (`customer_orders_open`, with the order numbers). The deleted customer is signed out everywhere, and their outstanding links and one-time codes stop working. Their email, phone and Google or Facebook account become free, so the same person can register again as a new customer.

A restore brings back the original account with its previous status, email, phone and password. Google and Facebook sign-in must be reconnected from the account page. A restore is refused when someone else has registered the email or phone since the delete. The rules are in [Security, sessions, and authorization](../backend/security-and-identity#account-deletion-and-restore).

## Admin authentication

Operators sign in with a password or PIN, using their email, staff ID or username. The staff ID (for example `pamo4004`) is made when the person is invited, never changes and is never reused; with a PIN it is accepted only in a browser that has signed in as that person before, and with a password anywhere. That browser also has a count of its own for the person's wrong tries, so guesses made elsewhere do not keep them out. Every refused sign-in gets the same answer, whatever the reason. There is no self-registration or social sign-in.

A person's permissions are their one role plus their extras, worked out by one core function (`resolveEffectivePermissions`) through `AccessService` on every admin request. The guard enforces audience, those permissions and the session's versions; `GET /auth/admin/me` says whether the person is an Administrator (the Administrator role on an active account). The grant rules are in [Users, roles and audit](/admin/users-roles-and-audit).

Accounts come from an invite, or from the first-administrator command. Accepting an invite (`POST /auth/admin/invites/accept`) sets the password and an optional PIN; the name, role and staff ID come from the invitation. It creates the account but no session: the page shows the person their staff ID, and they sign in afterwards. When the address got an account after the invitation was sent, the page says so.

Recovery uses a single-use emailed token, never an OTP. The route `/auth/otp` is a step for pasting that token. It verifies nothing and cannot sign anyone in. The PIN is entered on an on-screen keypad with no text field, and digit keys on a physical keyboard work too. Where a screen shows two keypads (Set a PIN and Confirm PIN), typed digits fill the first, then the second; Backspace and Escape act on the keypad last used; a keypad in a pop-up, such as the lock's, takes the keys ahead of the page behind it.

## Sign-in records and session notices

Sign-ins are recorded for the audit reports (`sign-in-audit.ts`). The sign-in, CSRF and mailbox keys can be replaced; the previous key is accepted for 30 days (grace keys). When a key leak signs everyone out, the sign-in pages say so to each browser that held a session (`GET /auth/admin/session-notice`).

## Admin deep-link and soft-lock flow

```mermaid
stateDiagram-v2
    [*] --> Working
    Working --> SoftLocked: 15 minutes inactive
    SoftLocked --> Working: quick resume succeeds
    SoftLocked --> FullLogin: refresh session expired/revoked
    FullLogin --> Restoring: login succeeds
    Restoring --> Working: permission/entity/draft checks pass
    Restoring --> Blocked: stale draft, changed permission, or changed entity
```

After 15 minutes of inactivity the session locks on the server, and every admin tab shows the lock. A reload or a new tab comes back to the lock on the same page. Resume uses the preferred method, PIN when configured and otherwise password, through `POST /auth/admin/resume`; the page and any form behind the lock stay as they were. A mistyped PIN or password keeps the lock screen up and is written to the audit log. The server holds the lock (`POST /auth/admin/lock`), and the admin tab reports presence at most once a minute (`POST /auth/admin/activity`), which is refused with `session_locked` behind the lock. The soft lock comes after 15 minutes (`ADMIN_LOCK_AFTER_SECONDS`); the session itself idles out after one hour (`ADMIN_IDLE_TTL_SECONDS`), so a PIN resume still finds a live session. The API also enforces PIN lockout (five wrong PINs stop PIN use for 15 minutes, in that browser alone when the person has signed in on it before). A reload or tab close with unsaved form work asks the browser's "Leave site?" question first. See [Admin idle lock](/backend/security-and-identity#admin-idle-lock).

## Safe admin resume order

1. Keep only allowed workflow state.
2. Reauthenticate with the preferred quick-resume method.
3. Revalidate the active user, session, token version and permission version.
4. Revalidate the target entity and version.
5. Restore a draft through the normal form mapping and validation.
6. Retry a blocked unsafe request only when it is safe and idempotent.

Authorization failures are not queued. A 403 stays blocked until permissions change.

## Dynamic draft requirements

Complex product, order and invoice forms need enough draft metadata to rebuild conditional controls: product type, option roles, generated variant inputs, add-on groups, measurements, the current step and unsaved media references. Restoring a draft must never bypass validation.

## Limitations

- A guest's wishlist moves into the account at sign-in. One guest action is finished after sign-in, on the next page of the shop: a Notify me request ([Notify me across sign-in](./cart-and-intent.md#notify-me-across-sign-in)). For anything else, a sign-in with a password or a one-time code returns the shopper to the page they were on, and the other ways don't ([Proceed to checkout](./cart-and-intent.md#proceed-to-checkout)).
- Wishlist, reviews, orders (`GET /orders/mine`), saved addresses and the wallet use the API. In My account, refunds, notifications and points read JSON data files.
- Reload and crash recovery for complex admin forms is not built.
