---
title: Security, sessions, and authorization
wide: true
description: Authentication, cookie sessions, CSRF, authorization and identity flows.
search_keywords: 'cookies csrf st_access st_refresh st_admin_access otp msg91 jwt session bola audiences pin'
status: implemented
audience: [beginner, backend, frontend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/api/src/auth
    - apps/api/src/admin
    - apps/api/src/access
    - apps/api/src/locations/location-reach.guard.ts
    - apps/api/src/locations/place.decorator.ts
    - apps/api/src/orders/orders.service.ts
    - apps/api/src/first-admin.ts
    - apps/api/src/orders/orders.controller.ts
    - apps/api/src/privacy/privacy.controller.ts
    - apps/api/src/cart/cart.controller.ts
    - apps/api/src/media/media-sharing.service.ts
    - apps/api/src/storefront/contact-change-warnings.ts
    - apps/storefront/src/app/core/interceptors/auth.interceptor.ts
    - apps/api/src/common/cookies.ts
    - apps/api/src/common/csrf.guard.ts
    - apps/api/src/common/cookie-audience.guard.ts
    - apps/api/src/infra/argon2-jwt.auth.ts
    - apps/api/src/config/app-config.ts
    - apps/api/src/shop-checkout/payment-callbacks.controller.ts
    - packages/core-domain/src/auth
    - packages/adapters-db-mongo/src/models/customer.model.ts
    - packages/adapters-db-mongo/src/models/admin-user.model.ts
    - packages/adapters-db-mongo/src/models/auth-session.model.ts
    - packages/adapters-db-mongo/src/models/auth-challenge.model.ts
    - packages/adapters-db-mongo/src/models/auth-token.model.ts
    - packages/adapters-db-mongo/src/models/auth-rate-limit.model.ts
    - packages/adapters-db-mongo/src/repositories/auth.repository.ts
    - packages/contracts/src/auth.ts
    - packages/contracts/src/auth-internal.ts
    - packages/contracts/src/admin-auth.ts
    - packages/contracts/src/session.ts
    - packages/contracts/src/audit.ts
    - packages/contracts/src/permission.ts
---

# Security, sessions, and authorization

This page describes how the API authenticates callers, protects sessions and authorizes actions. It covers storefront customers, admin operators and guest carts.

## Authentication versus authorization

- **Authentication:** Who is the caller?
- **Authorization:** May this caller perform this action on this resource now?

A valid token proves identity and session membership. Object-level ownership of carts, orders and sessions is checked separately, and a mismatch returns not-found.

## Browser sign-in

```mermaid
sequenceDiagram
    participant Browser
    participant API
    participant CustomerRepo
    participant AuthPort
    participant SessionStore

    Browser->>API: POST /auth/storefront/login/password
    API->>CustomerRepo: resolve email or phone credential
    CustomerRepo-->>API: public customer + selected password hash
    API->>AuthPort: verifyPassword
    API->>SessionStore: persist refresh family + CSRF hash
    API->>AuthPort: sign short-lived access JWT
    API-->>Browser: httpOnly access, refresh and CSRF cookies and sanitized JSON
    Browser->>API: cookies and X-CSRF-Token on unsafe requests
```

Both Angular applications use cookie-only auth gateways and hold no credential. `packages/http-transport` coordinates the CSRF token, one refresh attempt and cross-tab refresh locking.

## Browser session architecture

```mermaid
sequenceDiagram
    participant Browser
    participant API
    participant SessionStore

    Browser->>API: Login credentials / verified provider token
    API->>API: Validate policy and audience
    API->>SessionStore: Create session + refresh-family hash
    API-->>Browser: Set httpOnly access, refresh and bound CSRF cookies
    Browser->>API: Unsafe request + cookies + X-CSRF-Token
    API->>API: Check origin/fetch metadata, access audience, CSRF, permission, resource
    API-->>Browser: Actor-safe response
    Browser->>API: Refresh with opaque cookie
    API->>SessionStore: Rotate atomically and detect reuse
    API-->>Browser: New cookie pair or revoke family
```

### Cookies

| Cookie               | Readable by script? | Purpose                                                  |
| -------------------- | ------------------: | -------------------------------------------------------- |
| Access               |                  No | Short-lived JWT for authenticated requests               |
| Refresh              |                  No | Opaque rotation credential; its hash is stored           |
| CSRF                 |                  No | API half of the double-submit pair, bound to the session |
| Guest (`st_guest`)   |                  No | Opaque proof of ownership of one guest cart              |
| Signup (`st_signup`) |                  No | Ties an in-progress signup to one browser                |
| Locale (`st_locale`) |                 Yes | The visitor's language choice                            |
| Theme (`st_theme`)   |                 Yes | The visitor's light or dark choice                       |

Storefront sessions use `st_access`, `st_refresh` and `st_csrf`. Admin sessions use `st_admin_access`, `st_admin_refresh` and `st_admin_csrf`, so the two never overwrite each other. `CookieAudienceGuard` selects the right names from the route's `@Audience`.

All session cookies are `httpOnly`, `SameSite=Lax`, `Path=/` and `Secure`. With `Secure` on and `COOKIE_DOMAIN` empty, names carry the `__Host-` prefix, which binds each cookie to the API host. Every environment uses this configuration. Auth responses return sanitized account and session data, never reusable credentials.

### Session lifetimes

| Session                    | Idle lifetime | Absolute lifetime |
| -------------------------- | ------------: | ----------------: |
| Storefront, "remember me"  |       30 days |           90 days |
| Storefront, not remembered |         1 day |           90 days |
| Admin                      |        1 hour |          12 hours |

Access tokens last 15 minutes by default. Without "remember me", cookies have no expiry and end with the browser session. Admin screens lock after 15 minutes of inactivity; see [Admin idle lock](#admin-idle-lock).

The device list (`GET /auth/{audience}/sessions`) shows a label, country and timestamps. It leaves out every token hash and the device hashes.

### A sign-in while the account changes

A new password, a switch-off and a deletion end every session there is. A sign-in whose password, PIN, code or provider was checked a moment earlier must not add one after that, so `SessionService.establish` saves the session in a transaction that begins with `holdForSignIn`: the account must still be active and hold the `tokenVersion` the proof was checked against, and its own row is written. The transaction that changes the account writes that row too, so one of the two runs again and sees the other. The sign-in is then refused as a wrong password is. Several sign-ins to one account at the same moment all succeed; each waits for the one before it.

Refreshing needs no such hold. Rotation and the end of a session write the same session row, so a session that was ended is not rotated.

### Refresh rotation

Refresh tokens are 256-bit opaque values stored as hashes. Each refresh issues a new token and CSRF value, and stores the previous hash. Presenting a previous token proves a leak, so `RefreshReuseGuard` revokes the whole token family, ahead of the CSRF check. Two concurrent refreshes are safe: one wins, and the loser counts as reuse.

`SessionGuard` loads the session by the JWT's `sid` on each request. It rejects a session that is missing, revoked, expired or mismatched, and it compares `tokenVersion` and `permissionsVersion` with the account's current values.

`GET /auth/storefront/me` is an identity probe. A guest with no session cookies receives 200 with `{ user: null }`. An expired access cookie with a live refresh cookie returns 401 `session_expired`, so the browser rotates the session.

A public route that binds what it reads or writes to the signed-in person carries `@BindsToPerson()` beside `@Public()`: the bag (`CartController`), the cookie choices (`GET` and `POST /privacy/consent`), a product question (`POST /catalog/questions`) and the newsletter box (`POST /newsletter/subscribe`). On such a route, a request that holds a refresh cookie but no usable access token is refused with 401 `session_expired`, as a protected route would refuse it, so the browser rotates the session and asks again as the person. A request with no refresh cookie is a guest. A session that has ended is refused the same way: the API clears its cookies, and a guest bag left beside them, when it refuses the rotation, and the shop's interceptor then asks once more as a guest (`replayAsGuest`). Server rendering sends no cookies to the API, and the shop reads the bag in the browser only.

`POST /auth/storefront/refresh` joins the browser's guest bag into the account's bag, as signing in does (`CartService.mergeGuestCartForUser`). The guest bag is claimed and its lines added in one step in the store, so two tabs or two API copies rotating together add its lines once. The `st_guest` cookie is cleared only after the join has been answered: after a failed one the browser keeps it, at most as long as the session's own cookies, and the next refresh or `GET /cart/current` joins the bag. `POST /auth/storefront/logout`, a password reset and ending this browser's own session join a bag that still waits first, and clear the cookie even when the join fails. A refused refresh clears it with the session's cookies, and a sign-in beside an earlier session's refresh cookie joins it only for the same customer, so the bag never reaches the next person on that browser. A store that does not answer clears nothing.

## CSRF rule

For cookie-authenticated `POST`, `PUT`, `PATCH` and `DELETE` requests, `CsrfGuard`:

1. Allows safe methods, and unsafe requests with no session cookie.
2. Requires the CSRF cookie and a matching `x-csrf-token` header.
3. Compares them in constant time and checks the session's stored hash.
4. Rejects with 403 and `reason: csrf_rejected`, without saying which half failed.

A `@Public()` route, such as sign-in, refresh or password recovery, treats session cookies that resolve to no live session as absent. Session cookies can outlive their session: the row expires, is revoked, or was written by another database. Such a cookie carries no authority, so there is nothing to forge, and refusing it would block sign-in until the person deleted cookies by hand. A live session on a public route still gets the full check, and a route that needs a session refuses dead cookies with `csrf_rejected`.

The storefront and admin cannot read cookies on the API host. They fetch the token from `GET /auth/csrf` or `GET /auth/admin/csrf` and keep it in memory (`CsrfTokenHolder` in `packages/http-transport`). The gateways fetch it again after sign-in and rotation. On `csrf_rejected`, the interceptors fetch once and replay once. A 403 without that reason is never retried. A cross-site page cannot read the token, because CORS lets only listed origins read the reply.

For a live session, `GET /auth/csrf` keeps a valid bound token. It rotates the stored hash only when the cookie is missing or does not match, because a cross-site navigation must not be able to invalidate a session's token.

Never use `GET` for a state-changing operation.

## Audience and privilege separation

| Actor            | Audience                     | Allowed surface                                       |
| ---------------- | ---------------------------- | ----------------------------------------------------- |
| Guest cart owner | None                         | Its own cart and public catalogue actions             |
| Customer         | `storefront`                 | Own account, cart, orders and permitted public writes |
| Staff or admin   | `admin`                      | Admin routes permitted by role and permission         |
| Payment gateway  | Signature or gateway enquiry | The payment callback routes under `/payments`         |
| Internal job     | Internal                     | A narrow scheduled capability                         |

Customers and operators are separate populations in separate collections, `customers` and `adminUsers`. An admin session never becomes customer authority, and a storefront session never authorizes an admin route.

## Object-level authorization

The shop's order reads (`GET /orders/mine` and `GET /orders/mine/:orderNumber`) take only a storefront session and read by the signed-in shopper's own id, so another person's order number answers not-found. Staff read and change orders through `/admin/orders`, under their permissions and the [location rules](#locations-what-a-person-may-see-and-change). Cart routes are public for guest add-to-cart, but enforce the session owner or the hashed `st_guest` proof. Account routes take the customer id from the session and accept none from the caller.

Prefer ownership-scoped repository methods:

```text
getCustomerOrder({ actorUserId, orderId })
→ repository.findOwnedOrder(actorUserId, orderId)
→ not found/forbidden policy
→ CustomerOrderDetailResponse
```

Apply the same pattern to carts, addresses, returns, refunds, wishlists and media drafts.

## Role versus permission

Operators hold one coarse role, `staff` or `admin`, plus permissions. Permission codes form a closed registry in `packages/contracts/src/permission.ts`, so `@RequirePermissions` fails to compile on a mistyped code. Codes that no navigation entry gates are published with `serverOnly: true`. `seed:system-roles` and the `system-roles` release step write the one system role, `administrator`, which holds every code; the step also checks that an active account holds it. A release step inserts the starting roles (Store manager, Accountant, Auditor, Counter staff, Godown and packing, Purchases, Content and marketing, Customer support) where no role has their key, and never refreshes them.

- A role groups permissions.
- A permission authorizes an action, such as `order.update`.
- A resource rule checks the specific record and transition.
- Hiding UI is a convenience, not a control.
- Every privileged write produces an audit record.

Effective permissions are the codes of the person's role plus their extra permissions (`adminUserExtraPermissions`). `resolveEffectivePermissions` ignores revoked assignments and extras taken away, and caps each role at the holder's level. The guard resolves them for every admin request, whether or not the route declares a permission, and sets `principal.permissions` and `principal.administrator`. Each code a route names in `@RequirePermissions` must be held; a list among them is met by any one of its codes, so the reads of Payroll › Attendance take `['attendance.index', 'attendance.export']`. If the permissions cannot be worked out, the request fails; it never falls back to a smaller or larger set. The grant rules are described in [Users, roles and the audit trail](../admin/users-roles-and-audit).

### Admin authority controls

- `GET /admin/permissions` publishes the registry. Clients cannot create free-form permissions.
- System roles cannot be edited or deleted.
- `GET /admin/users/:userId/authority` returns roles and resolved permissions.
- An actor cannot grant a role above their own level, a permission they do not hold, or a permission nothing uses (`grant_above_own_level`, `grant_beyond_own`, `permission_not_in_use`). Only an Administrator gives the Administrator role, and nobody changes a person who holds more than they do (`person_above_you`). `GET /admin/users/givable` lists what the signed-in person may give.
- Revoking or disabling the last administrator is refused (`last_administrator`), and so is disabling one's own account.
- Disabling an account increases its token version and revokes every session.
- Role changes write audit records and invalidate the permission version of each holder.
- `bootstrap:first-admin` creates the first administrator from the command line. It refuses to run once administrative authority exists.

## Customer identity

### Signup

Signup creates no customer until both email and phone are verified. The server holds the identifiers and proof in `pendingSignups`, keyed by the `st_signup` cookie. The record slides for 15 minutes, up to 30 minutes in total. A browser can read the record back after a reload and discard it when leaving registration.

A code proves a value, never a record. Checking a code marks the field as proved in one write that applies only while the field still holds the value the code was sent to, so a value changed meanwhile stays unproved. The rule is part of the port's contract (`packages/core-domain/src/ports/pending-signup.repository.ts`), so every database adapter keeps it. A provider's address follows the same rule: the identity and the address it named are written together.

Each field allows five code sends, with increasing waits of 0 seconds, 30 seconds, 2 minutes, 10 minutes and 1 hour. The budget follows the field, not the value, so changing a number does not earn a new send. A send is counted by one conditional write before the code goes out, so several presses at the same moment send one code; the others answer `otp_just_sent`. The count is given back when the code did not go (`otp_not_sent`).

The browser's cookie is not what holds these sends to a number, because a new cookie starts a new record. Three limits stand behind the record:

- **The address.** Five codes in 15 minutes to one email or number, shared with sign-in codes (`otp_request`).
- **The caller.** 60 codes an hour from one network (`otp_request`), and 30 sign-ups started an hour (`storefront_register`).
- **The shop.** 200 sign-up codes an hour for email, and 200 for SMS (`signup_code`). It counts every sign-up code, also one to an address that has an account, so reaching it tells nothing about an address. Sign-in codes are outside it: a customer always gets their code.

A mobile of a [country we don't offer](../admin/countries-not-offered.md) is refused with `country_not_offered` when the sign-up starts, when the number is changed and when its code is asked for, before anything is written, counted or sent. A code sent before the country was listed still proves its number.

`POST /auth/storefront/login/email-otp/request` sends sign-in codes only.

Finalisation and `signup/sign-in-existing` spend the record in one write that applies only while each field used is proved and still holds the value that was checked. The account that is made or opened comes from the record that write returned. Finalisation checks ownership before spending the proof, then commits the customer, password credential and provider identity in one transaction. A unique-index race returns `signup_identifier_taken`. A failed guest-cart merge does not undo a successful sign-in.

The finalise request carries no email, phone or provider id. The server uses the values it verified, so a request cannot name someone else's address. A pending record reserves nothing: two people can hold the same address, and the unique index decides at finalisation. Setting a field to another value clears its verified flag in the same write; setting the value it already holds changes nothing.

One browser has one sign-up open, however many tabs it has. `signup/start` goes on with the open record (`PendingSignupRepository.open`): only an email or phone that differs is written, and only that one is verified again, while the same one keeps its proof, its counted sends and its wait. A field that is proved is sent no further code. A Google or Facebook round trip begins a record of its own, and so does a form that names another email than the provider gave.

### One phone, one number

An account's phone is the number read from what somebody typed beside the country they picked, never the text itself. `PhoneReadingPort.numberOf` (`packages/core-domain/src/ports/countries-not-offered.port.ts`) is the one place that reads it, with each country's own rules from libphonenumber: `+44 07700 900123` is `+447700900123`, while a 0 that belongs to the number stays (`+225 07 12 34 56 78`). A number read again stays the same.

| Who asks                                                      | What they do with the number                                                                                                               |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Sign-up, a changed phone, staff adding or changing a customer | Save it. A text that can't be read as a number is refused at its box with `phone_number_is_invalid` (`apps/api/src/auth/account-phone.ts`) |
| Sign-in by password or code, forgotten password               | Look for the account by it and, in the same query, by the text as typed                                                                    |
| Every limit and every code (`AuthService.countedName`)        | Count and keep them under it, so a second spelling gives no more tries, codes or links                                                     |

The counter reads a bill's phone in the same way, but links the bill only to the account whose phone is exactly the one sent ([The buyer's phone](../accounts/counter.md#the-buyers-phone)).

An account saved before numbers were read may hold the text (`+4407700900123`). It is found when its number is typed the same way, and is left as it is; the account that holds the number itself is opened first. The unique index compares texts, so it can't tell that two spellings are one phone: new saves keep them apart by saving the number alone.

### Provider tokens

An identity is the provider plus its stable subject, never the email. Each round trip uses single-use state, stored as a hash.

- **Google.** The API verifies the ID token's signature, issuer, audience, expiry, nonce and subject.
- **Facebook.** The API checks the token through Graph `debug_token`, using an app token built on the server. Its email is only a prefill, so the path always needs an email code. A Facebook id is scoped to one Meta app, so ids from a development app do not carry over to a production app.

An unconfigured provider refuses with `oauth_provider_unavailable`. A token that fails any check is refused, and the reason goes to logs only.

### Disclosure rules

Whether an identifier has an account is disclosed only after control of it is proven:

- After a signup code for email or phone. The person can then sign in directly through `signup/sign-in-existing`, which allows active accounts only and attaches nothing from the signup.
- At the provider callback for an address Google proved. The person is offered a one-time code instead, because `email_verified` alone is never accepted as sign-in proof.

Meta proves nothing about its address, so a Facebook signup finds out through the email code. Accounts are never linked on a matching address. The account holder signs in and connects the provider behind step-up.

### Sign-in and account changes

- Customers sign in with a password or one-time code, using email or phone, or with Google or Facebook. An account that is not active opens no session by any of them. A sign-in code opens the account that holds the address when the code is checked.
- Login, registration, one-time-code and forgot-password screens are for guests only.
- Connecting or disconnecting a provider, setting a password and changing contact details need a step-up proof: the password if one exists, otherwise a one-time code, which is good only for the account it was sent for. One try is taken from the account's budget (`step_up`) before the password or the code is looked at. A refused proof is audited as `customer.step_up.refused`; a spent budget answers 429.
- The last way into an account cannot be removed. The refusal code is `last_credential`.
- A contact change keeps the old value until the new one is proven. Starting a change to a taken value looks the same as any other start, and no code is delivered. Confirmation spends the change only while its record still holds the value the code proved, moves the account only from the address the change was started from, ends the links and codes sent before it, signs the other devices out, and writes the audit record, in one transaction. A race returns `contact_in_use`. A code for a new address counts against that address as well as the account that asks.
- An activation, password-reset or email-verification link stores the address it was sent to, kept as issued. It works only while the account still holds that address; otherwise it answers as a link that isn't valid, on reading and on use. A reset link works only on the page of the app it was made for: a staff link sets nothing through the shop.
- Staff change a customer's sign-in email or mobile through `PATCH /admin/customers/:customerId` (`customer.update`), with `CustomerLifecycleService.changeSignInAddress`. Whoever holds the new address can sign in with a code sent to it, so the step is treated as handing the account over. One guarded write moves the value, clears its verified flag and raises `tokenVersion`, and the `customer.contact.change` audit record (staff member, old value, new value) commits with it in one transaction. The write happens only while the row still holds the value read, so two saves at once change it once, write one record and send one warning. Sessions, unused links, open codes and a contact change in flight end in the same transaction, and offers to the changed channel stop; what was started while it ran ends right after it. The old email and mobile get the `contact_change_requested` warning, which shows only part of the new value (`apps/api/src/storefront/contact-change-warnings.ts`, the rule a customer's own change uses). A mobile sent in another format with the same digits is no change. Another customer holding the value is refused with `customer_identifier_taken`; with no message sender wired, the change is refused with `customer_contact_change_unavailable`. The directory's own update (`AdminCustomersService.update`) writes only the name and the status, in the same transaction: a refusal of either leaves the whole form unsaved. A form filled before somebody else's save is refused with `stale_revision`.
- A change of who can sign in is one transaction, so a server that stops half way leaves the account as it was. A password reset spends its link, sets the password, holds back a staff PIN and ends every session together (`AuthService.completePasswordReset`); the link of a reset that stopped still works. The same holds for a shopper's new password with the other devices signed out, an activation with the password typed on it, a verified email with its link, a switched-off staff account and a deleted customer. Sessions are read from the database on every request and no copy keeps one of its own, so ending them inside the transaction is enough (`apps/api/test/whole-sign-in-replica-set.test.ts`).
- `signup`, `step-up` and contact-change refusals use stable codes, shown by the screen that asked rather than as a toast.

### Account deletion and restore

Operators delete and restore customers from the CRM (`CustomerLifecycleService`, `apps/api/src/admin/customer-lifecycle.service.ts`). A delete is a soft delete: the row stays for order history, and its email and phone leave the unique indexes so the person can sign up again.

| Route                                       | Permission         | Effect                                                          |
| ------------------------------------------- | ------------------ | --------------------------------------------------------------- |
| `DELETE /admin/customers/:customerId`       | `customer.destroy` | Soft delete, ends access, releases Google and Facebook links    |
| `GET /admin/customers/deleted`              | `customer.restore` | Lists deleted customers; the live list refuses `status=deleted` |
| `POST /admin/customers/:customerId/restore` | `customer.restore` | Restores the customer to the status they had before the delete  |

A delete is refused with `customer_wallet_has_money` while the customer's wallet holds money, and with `customer_orders_open` and the order numbers while an order of theirs isn't finished or has money held or still to go back. A business account's orders don't count: they are not the person's.

A soft delete is one transaction. It makes three changes:

1. The row is set to `deleted`. Its previous status goes into `statusBeforeDelete`, the time into `deletedAt`, and `tokenVersion` increases, so every access token already issued fails on its next request.
2. Every `authIdentities` row the customer holds for `google` or `facebook` is removed (`AuthIdentityRepository.releaseForSubject`). The pair (provider, subject) is unique, so removing the row lets the same provider account sign up again. Password identities are not affected.
3. A `customer.delete` audit record is written with a `status` diff, an `identities` diff, and `metadata.releasedIdentities` listing each removed link's provider, subject and link time. The provider email is not copied into the record.

It closes the customer's marketing consent, and in the same transaction it ends what could still reach the account:

- All sessions, with reason `admin_action`.
- Unused activation, password-reset and email-verification links.
- Open one-time codes sent for the customer's id, whichever address they went to, the new address of a contact change in flight included. Codes are marked consumed and blocked, which also frees the one-active-code slot for that address.
- The pending contact change itself.

A restore puts back the status recorded at delete time. A deleted customer with no recorded status comes back `disabled`. Released Google and Facebook links do not come back: the customer reconnects them from the account page. Email, phone and password stay on the row and return with it.

A restore is refused with `customer_restore_email_taken` or `customer_restore_phone_taken` when another live customer holds the email or phone. The service checks first for a clear answer, and the unique index decides a race between the check and the write. The restore and its `customer.restore` audit record commit together. Both audit actions use the `financial_security` tier.

## Admin identity

- Operators sign in with a password or a six-digit PIN, using their email, their staff ID or, on an account that has one, a username. A staff ID with a PIN works only in a browser that has signed in as that person before; in any other browser the password is asked for. The browser shows it with the `st_admin_known` cookie, set at each successful sign-in: the person's id, a random id of this browser for that person, and a keyed hash of the two (`apps/api/src/auth/known-device.ts`). There is no self-registration and no social sign-in.
- An operator account comes from an invite, valid for seven days, or from the first-administrator command. The invitation's email and the warning of a new sign-in address go out even when the server stops right after saving; see [Messages that follow a change](./notifications.md#messages-that-follow-a-change).
- Account Security at `/account` manages the PIN, password and sessions.
- Five failed PIN attempts lock PIN use for 15 minutes. Password sign-in stays available. Each attempt is counted by one atomic write before the PIN is checked, so guesses sent together are checked five times between them.
- A browser that has signed in as a person before has counts of its own for that person, by the same numbers: ten passwords in 15 minutes (`admin_known_device`) and five PINs, then a 15-minute lock (`admin_known_device_pin`, `admin_known_device_pin_lock`). Guesses made anywhere else, or by others on the same network, never use them up, so they cannot keep the person out. Every other browser shares the account's own count and PIN lock. In such a browser a right PIN clears the browser's own count and leaves the shared PIN lock; a right password lifts both.
- Changing the PIN or password, and a Communications switch that asks for the current password, take one try before the password is checked. The count is the browser's own, the same one that signing in and the lock screen use there. A right password clears it; a spent one answers 429 with `Retry-After`.
- Every refused sign-in, lock-screen try and password proof writes an audit row (`admin.security.password.refused` for the proofs). Tries past a limit write one row per person or network and window (`refusal_record`), so a long attack cannot fill a log that is kept for years.
- Every failed PIN sign-in answers the same words after the same work: an unknown name, an account switched off, no PIN, a locked PIN and a wrong PIN all compute one PIN hash and answer `Invalid credentials`. A person learns of a locked PIN from Account Security after a password sign-in. A suspended PIN is said only after the correct PIN is typed.
- Failed password sign-ins are counted per account, whichever name was typed, and the attempt is reserved before the password is checked.
- Forgot password, for operators and shoppers, takes from the limiter, writes the ask down and answers; the account is looked up and the email sent after the answer, so the request does the same work whether or not the account exists (see [Codes and links that wait to be sent](#codes-and-links-that-wait-to-be-sent)). The limiter takes in one atomic step (`AuthRateLimitRepository.take`).
- The preferred sign-in method reads as `password` when the account has no PIN, so a stored `pin` preference never leaves an operator facing a PIN form they cannot use.
- The sign-in screen says the credentials are wrong only for a 401. Any other failure shows a generic error. The hint about a locked PIN appears only on the PIN form.
- A password reset suspends the PIN until the new password has been used once.
- A password change ends every session, including the current one.

### Locations: what a person may see and change

What a person may see and change comes only from the mark each location has on their card: **Works here** (see and
change), **Can only look** (see), anything else no access. The header pill only narrows what the screens show. An
Administrator has every location.

Every admin route says how it stands to locations, in a decorator on the route or on its controller
(`apps/api/src/locations/place.decorator.ts`):

| Mark                                           | Meaning                                                                                                                                                                                                        |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@AtPlace(kind, 'see' \| 'act' \| 'actEvery')` | The route works on one record, judged by the record's own location. `see` reads it; `act` changes it; `actEvery` changes every location's part of it (cancelling an order split between two locations).        |
| `@PlaceNamed('see' \| 'act', where, field)`    | The request names the location: a new record's location must be one the person works at. A write that names none is refused with `location_needed`; the server never picks one.                                |
| `@WithinReach('see' \| 'act')`                 | The handler limits a list, or a step over several records, to the person's reach.                                                                                                                              |
| `@EveryPlaceOnly('see' \| 'act')`              | A figure of the whole company (the trial balance, a GST return, Insights). It opens only for people who have every location: said on their card, or true because they have each location the company has open. |
| `@NotPlaceBound(reason)`                       | The route has nothing to do with a location, and says why.                                                                                                                                                     |

One guard reads the marks (`LocationReachGuard`), one resolver per record kind answers the record's locations
(`PlaceResolvers`; it is the only place that knows which field holds a record's location), and one core rule decides
(`placeVerdict`). A record with several locations (an order split between two, a transfer) is read by anyone who may
see one of them.

How the guard answers:

- A record outside the person's reach gets the same not-found answer as a record that does not exist. The guard
  makes both, so the answer never tells whether another location holds such a record.
- A change at a Can only look location gets 403 with the code `location_out_of_scope`.
- A new record with no location gets 400 with the code `location_needed`.

The reach travels on the request's principal (`principal.reach`), so a service that limits a list reads exactly what
the guard used (`seeList`, `seesPlace`, `mustWorkAt` in `location-reach.guard.ts`). List filters take "every location,
or exactly these": an empty list means nothing, never everything.

`apps/api/test/place-marks.test.ts` walks every admin route and fails when one has no mark. To add a route, give it
a mark; to add a record kind, add it to `PLACE_KINDS` and give it a resolver (a kind without one does not compile). The
record kinds, the marks with examples and the Settings › Locations screens are in [Locations](../admin/locations.md).

### Admin idle lock

After 15 minutes without operator activity the admin session locks. The server holds the lock, so a reload, a new tab or a laptop waking from sleep comes back to the lock screen on the same page.

- **State.** Each admin session records `lastActiveAt` (operator presence) and `lockedAt`. A session counts as locked when `lockedAt` is set, or when more than 17 minutes (the 15-minute lock plus 2 minutes of grace) have passed since the last presence. A lock found by time alone is written to the session.
- **Presence.** Typing, clicking, scrolling or touching in any open admin tab counts. One tab reports it with `POST /auth/admin/activity` at most once a minute. Background reads never count, so an unattended tab locks on the server too.
- **Locking.** When the 15 minutes pass, the tab sends `POST /auth/admin/lock`, retrying on its 15-second timer until the server has it. Tabs lock and unlock together through a `BroadcastChannel`.
- **While locked.** The session guard refuses every admin route with `401` and the reason `session_locked`, except the routes marked `@AllowWhileLocked()`: `GET /auth/admin/me` (which returns `session.locked`) and `POST /auth/admin/resume`. Cookie refresh still works but never removes the lock, and it caps the idle expiry at one hour after the last presence. On a `@Public()` route a locked session is nobody: the route answers as it answers a stranger, so a share link for admins only stays closed until the unlock.
- **Resume.** `POST /auth/admin/resume` checks the PIN or password first, then clears the lock and rotates the same session, so the open route and form state survive. The admin then fetches the new CSRF token. A refused PIN or password keeps the session and the lock screen; the admin asks `/me` whether the session is still alive and signs out only if it is not. Rate limits and the PIN lockout apply: a try counts against this browser's own budget for the person, reserved before the check, and a refused one is audited.
- **Calls made while locked.** A call refused with `session_locked` waits until the lock comes down, then is sent again. The guard refuses before any handler runs, so sending it again cannot repeat a change.

The one-hour idle lifetime and the absolute lifetime still end the session on the server.

### Unsaved changes

A reload or tab close in the admin with unsaved form work, locked or not, shows the browser's own "Leave site?" question. Browsers use their own wording and buttons; a page cannot change them. A form counts as unsaved when Angular marks it `ng-dirty` and it was edited after the last successful change request. Search boxes, table filters, anything inside `[data-unsaved="off"]` (such as the lock screen's password form) and the sign-in pages never count. Screens whose unsaved work is not a form, such as the shipping rule builder, register a check with `UnsavedChanges.register()`.

## Password, PIN, and OTP policies

### Password

- Minimum 12 characters, for storefront and admin.
- A denylist of common base words, checked after removing case, punctuation and trailing digits. Brand and locality words are included.
- Short groups typed repeatedly are refused.
- Maximum 256 characters.
- Argon2id hash.
- Generic login failure.
- Rate limits count failures, per identifier and per address.
- A change revokes sessions and increases the token version.

### Admin PIN

- Six digits, set only after a password exists.
- Repeating groups, consecutive runs (including across 9 to 0) and a denylist of common values are refused. Date-shaped PINs are allowed.
- Stored as a strong hash.
- Set and change require the current password.

### OTP

- Six-digit value from a secure random source, stored as an HMAC.
- Ten-minute expiry, five attempts, one active challenge per identifier and purpose. A new code replaces the one before it in one write, so two requests at the same moment leave one code.
- Verification is atomic, constant-time and single-use. A code is spent as the code that was checked, so a newer one sent meanwhile stays unspent.
- Responses do not reveal whether an account exists. A sign-in code request takes from the limiter, writes the ask down and answers; the account is looked up and the code made and sent after the answer (`AuthService.queueSignInCode`), so the request does the same work for every address. A sign-up code goes to every address alike, so its request looks no account up and may say when the code did not go.
- "Code sent" is never shown for a code that did not go. `AuthService.issueOtp` answers what became of the message: `sent`, `refused` (MSG91 was asked and refused it, or never answered) or `notTried` (switched off, or no template). A sign-up code or a step-up code with any outcome but `sent` answers `otp_not_sent`; the limits it took are given back only when nothing was tried. Where saying so could tell an account apart (a sign-in code, a password reset, the code for a new email or phone), the page says the message is on its way, and `AuthService.canSend` refuses before anything is looked up when the message can go to nobody.
- Codes are never logged or returned.

### Codes and links that wait to be sent

A sign-in code and a password-reset link are sent after the request is answered, so the ask is written down first: one row of `pendingAccountMessages`, the same write for every address. The API copy that took the request sends the message right after answering and deletes the row. When that copy stops in between, the timed job `account-message-round` sends it from another copy within about a minute.

- **What a row holds.** The kind of message and the address as typed, sealed (AES-256-GCM) with a key drawn from the server's token key. No code, link or account is stored: the code and the link's token are made from the row's id with a second key, so any copy makes the same ones, and only their keyed hashes reach the database.
- **Sent once.** One copy at a time holds a row, on the database's clock (30 seconds), and the message goes out under the row's id as its send key, so a slow copy that is overtaken still sends one message.
- **Never late.** A row may be sent for half of the time its code or link works (5 of 10 minutes for a code, 15 of 30 for a link). After that MongoDB removes it: the person has asked again, or given up.
- **Not sent at all** when no active account answers to the address, when the code or link was used meanwhile, or when the person asked again and got a newer code.
- **A refusal by MSG91 is final** for that row and is logged without the address. Somebody whose code did not come asks for another.

In local development `OTP_LOCAL_FIXED_CODE` can fix the code. It is refused in production and with any provider other than `console`.

## Rate limits

`packages/core-domain/src/auth/rate-limit-policy.ts` defines limits per action. Login and OTP verification count failures, so honest customers behind a shared carrier address do not use up a budget. Actions that spend a real resource, such as sending a code, count every attempt. Identifier-scoped refusals keep the generic error, so an attacker cannot time them. Address-scoped refusals return 429 with `Retry-After`. These counts live in MongoDB (`authRateLimits`), so every API copy shares them.

Every identifier-scoped count is one atomic step in that store (`AuthRateLimitRepository.take`): the count goes up only while it is below the limit, and the same write says whether the call got one. So tries sent together, on any number of API copies, get exactly the limit between them.

| Action                                                       | Counted against                                | When                                                                                                                                                      |
| ------------------------------------------------------------ | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `storefront_login`                                           | The account, whichever of its names was typed  | Reserved before the password is checked; a spent budget answers as a wrong password, after the same hash; a right password clears the account's budget    |
| `otp_verify`                                                 | The email, or the number read from the text    | Reserved before the code is looked at; a spent budget answers as a wrong code and the code's own tries are not used; a right code clears the budget       |
| `share_password`                                             | The share link                                 | Reserved before the password is checked; a right password gives back the one it took (`giveBack`), never the whole budget, because the password is shared |
| `admin_login`                                                | The operator account, whichever name was typed | Reserved before the password is checked; a right password clears the budget                                                                               |
| `admin_known_device`, `admin_known_device_pin`               | The operator account and this browser          | Reserved before the password or PIN is checked, in a browser that has signed in as the person; a right one clears it                                      |
| `step_up`                                                    | The shopper's account                          | Reserved before the password or code is checked; a right one clears it                                                                                    |
| `signup_code`                                                | The whole shop, one count for each channel     | Taken before a sign-up code is sent, after the address's and the caller's own limits                                                                      |
| `refusal_record`                                             | The person or network refused                  | Taken before the audit row of a try past its limit: one row a window                                                                                      |
| Code and reset requests, contact messages, product questions | The address or account named                   | Taken on every request (`consumeRateLimit`)                                                                                                               |

The address scope of a failure-counted action is counted after a failure, so honest sign-ins behind a shared address never spend it; requests in flight together can pass that check before their failures are counted, which bounds the overshoot by the requests in flight.

The general request limit (`RATE_LIMIT_MAX` requests per `RATE_LIMIT_WINDOW` and client address, `apps/api/src/common/request-limit.ts`) covers every request except public reads, the two delivery-report addresses, which count their own calls, and [the servers' own calls](#the-servers-own-calls). `@fastify/rate-limit` counts it in Redis under `saha-textile:rate-limit:`, so the limit holds across all API copies instead of multiplying with them. The Redis client (`createRedisClient(…, 'rate-limit')`, which follows the Sentinels when the layout lists them) opens when the server is ready. It gives up at once while Redis is away, and after half a second when Redis is connected but silent (its server is frozen), and the limiter then lets the request through uncounted (`skipOnError`). A count given up on is not sent again on the next connection. A Redis outage never blocks shoppers. The log says so at most once a minute.

Every counted answer says how many calls the address has, how many are left and in how many seconds the count begins anew, and a refusal (429) after how many seconds to call again (`REQUEST_LIMIT_HEADERS` in `packages/contracts/src/values.ts`). CORS lets the browser apps read these headers, and a long export in the admin [keeps to half of the calls](../admin/exports.md#a-list-too-long-for-one-file) by them.

The delivery-report addresses (`DeliveryReportTokenGuard`) hold two counts in the same Redis. Every call takes a place in its client address's count, `RATE_LIMIT_MAX` a minute, before its key is compared: a caller past it is refused whatever key it sends, so more guesses learn nothing. A missing or wrong key keeps the place; the right key gives it back and draws on a budget of its own, `DELIVERY_REPORT_RATE_LIMIT_MAX` a minute.

### The servers' own calls

The servers check and serve one another over the private network, where all of them reach the API from one address. Two kinds of their calls are therefore outside the general limit:

| Call                                       | Told from a visitor's by                                                                                                                    | Counted                                                                                                      |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `/ops` with one of its two keys            | The key, compared in constant time                                                                                                          | By `OpsTokenGuard`: 60 a minute for each server that names itself with the servers' key, or for each address |
| `GET /health/ready` on the private network | It carries none of the headers the edge writes on everything it passes on (`X-Forwarded-Proto`, `X-Forwarded-For`), and `TRUST_PROXY` is on | Not counted. The edge answers 404 for this address to every visitor                                          |

Nobody else gains a request by this. A visitor on `/ops` without a key is counted by the general limit and by the guard. A visitor who types a server's name in `x-ops-server` stays under their own address, because the name is read only after the servers' key has matched. A visitor can't send a request without the edge's headers, because the edge writes them whatever the visitor sent and the API's port is on the private network only. A caller past its address's 60 is refused even with the right key, so the limit still stands in front of a guess. The servers together may ask for more than one address's share; each has a limit of its own, so one that loops or is broken into can't use up the others' calls. [Operations counts](./readiness-testing-and-observability.md#who-is-counted) gives the order of the checks.

## Mailbox tokens

A connected Gmail mailbox's refresh token is encrypted with `MAILBOX_TOKEN_KEY` before it is stored, and it never appears in a request, a response or a log. Only mailboxes on `MAILBOX_DOMAIN` can be connected. An operator opens a mailbox only when its access list names them; `mailbox.manage` changes those lists.

Contact Us messages are placed in Gmail by a service account of the Google Workspace (`GOOGLE_CONTACT_MAIL_KEY`). It acts for any mailbox of the domain, with one right: `gmail.insert`, which adds mail and can't read, send, label or delete any. The key is read once at start into a key object, so printed settings show no part of it, and a key that can't be read is refused without a word of its content. Each environment has its own account and key.

## Key rotation

The API accepts the previous access, refresh and CSRF signing secrets and the previous mailbox token key for 30 days after a planned key change (`JWT_ACCESS_SECRET_PREVIOUS`, `JWT_REFRESH_SECRET_PREVIOUS`, `CSRF_SECRET_PREVIOUS`, `MAILBOX_TOKEN_KEY_PREVIOUS`), so nobody is signed out. New tokens always use the current key. After a leak the previous values are left blank, and everyone is signed out. `GET /auth/admin/session-notice` tells the sign-in page when this browser was signed out that way, so the page can say so.

## Secrets at startup

A strict deployment refuses to start with unsafe secrets or settings. See [Deployment hardening](./composition-and-adapters#deployment-hardening).

`CSRF_SECRET` also keys the HMAC for refresh tokens, guest cart tokens and one-time codes. Rotating it signs everyone out and strands guest carts.

## Security test matrix

| Boundary          | Minimum test                                                            |
| ----------------- | ----------------------------------------------------------------------- |
| Sign-in           | Cookies set, no tokens in JSON, password policy, enumeration resistance |
| CSRF              | Unsafe cookie routes reject missing, wrong and cross-session tokens     |
| Refresh           | Atomic rotation, replay revokes the family, concurrent refresh handled  |
| Audience          | Storefront cannot call admin; admin cannot bypass customer ownership    |
| Ownership         | Cross-user ids fail for every owned resource                            |
| Permissions       | Stale, downgraded and disabled admins fail quickly                      |
| Secrets           | Production fails without secure config; logs and responses are redacted |
| OTP and PIN       | Attempts, expiry, race and reuse                                        |
| Provider callback | Signature, replay, amount and order correlation, legal transition       |

## Audit records

Security audit records identify the request, session, actor, action, target, decision, time and safe context. They never contain passwords, PINs, OTP values, tokens, provider secrets, raw IPs or full personal data. Each record has a retention tier: `financial_security` keeps it for seven years, `catalog_admin` for five, and `books` for eight (every change to the books: vouchers, ledgers and month locks). Authority and credential events use the seven-year tier. The trail is read-only over HTTP, through `GET /admin/audit-logs`, which caps a page at 200 rows and omits the IP and user-agent hashes, `GET /admin/audit-logs/people`, which lists everyone who can appear in the trail by name, and `GET /admin/audit-logs/records`, which names the employees and locations its records are about. Offboarding an operator sets `disabled`, so the record keeps its subject and the email stays claimed.

## Limitations

- Pending-intent continuation is partial: a guest's stock-alert request replays after sign-in and a guest's saved hearts merge into the account, while checkout intent does not.
- The API provides no sign-in for the developer portal.
