---
title: API route inventory
wide: true
description: Every API route with its access rule.
status: implemented
audience: [beginner, backend, frontend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/api/src/main.ts
    - apps/api/src/bootstrap.ts
    - apps/api/src/openapi.ts
    - apps/api/src/app.module.ts
    - apps/api/src/config/app-config.ts
    - apps/api/src/first-admin.ts
    - apps/api/src/common/public-read.ts
    - apps/api/src/auth/session.guard.ts
    - apps/api/src/common/csrf.guard.ts
    - scripts/portal/route-inventory.mjs
    - scripts/portal/route-inventory-text.md
    - apps/api/src/accounts-templates
    - apps/api/src/addresses
    - apps/api/src/admin
    - apps/api/src/admin-orders
    - apps/api/src/assets
    - apps/api/src/auth
    - apps/api/src/banks
    - apps/api/src/blog
    - apps/api/src/business-set-off
    - apps/api/src/cart
    - apps/api/src/cash
    - apps/api/src/catalog
    - apps/api/src/commission
    - apps/api/src/communications
    - apps/api/src/company
    - apps/api/src/consent
    - apps/api/src/counter
    - apps/api/src/countries
    - apps/api/src/critical-css
    - apps/api/src/currency
    - apps/api/src/date-rules
    - apps/api/src/delivery-bills
    - apps/api/src/delivery-reports
    - apps/api/src/details
    - apps/api/src/disputes
    - apps/api/src/documents
    - apps/api/src/edocs
    - apps/api/src/events
    - apps/api/src/expense-bills
    - apps/api/src/exports
    - apps/api/src/file-imports
    - apps/api/src/fx
    - apps/api/src/geo
    - apps/api/src/gift-cards
    - apps/api/src/gov-corrections
    - apps/api/src/gst
    - apps/api/src/health
    - apps/api/src/insights
    - apps/api/src/invoicing
    - apps/api/src/languages
    - apps/api/src/ledger
    - apps/api/src/legal
    - apps/api/src/locations
    - apps/api/src/mailboxes
    - apps/api/src/media
    - apps/api/src/ops
    - apps/api/src/orders
    - apps/api/src/orders-setup
    - apps/api/src/page-builder
    - apps/api/src/party-openings
    - apps/api/src/payment-methods
    - apps/api/src/payroll
    - apps/api/src/privacy
    - apps/api/src/promotions
    - apps/api/src/purchasing
    - apps/api/src/reports
    - apps/api/src/returns
    - apps/api/src/routing
    - apps/api/src/sandbox
    - apps/api/src/security
    - apps/api/src/self-invoices
    - apps/api/src/shipping
    - apps/api/src/shop-checkout
    - apps/api/src/stock-out-notes
    - apps/api/src/storefront
    - apps/api/src/stores
    - apps/api/src/transfers
    - apps/api/src/wallet
    - apps/api/src/wishlist
    - apps/api/src/catalog/bundles
---

# API route inventory

This page lists every route the API exposes: 1412 routes in 58 groups, plus `GET /openapi.json`. Use it to find a route and its access rule. For request and response detail, use the [Scalar reference](/tools/scalar).

The tables are generated from the controllers in `apps/api/src`: each route's method and path come from its `@Controller` and method decorators, its access from `@Public()`, `@Audience()`, `@RequirePermissions()`, `@RequireRoles()` and `@ResolvePermissions()`, and its purpose from the `@ApiOperation` summary. Every route comes from a controller; none is registered another way.

The page is written by `pnpm docs:routes` (`scripts/portal/route-inventory.mjs`). The words around the tables, the rule that puts each route in its group, and the purposes that replace a summary are in `scripts/portal/route-inventory-text.md`: change them there or in the code, never on this page. `pnpm check:route-inventory`, part of `pnpm lint` and `pnpm lint:shop`, fails when this page and the code differ, and names each route added, removed or changed.

The **Access** column shows who may call a route:

- **Public** needs no session.
- **Storefront session** needs a signed-in customer.
- **Admin session** needs a signed-in operator and no particular permission.
- **Admin session (permission-aware)** needs an admin session; the answer depends on the permissions the caller holds.
- **Staff or admin session** needs an operator whose role is `staff` or `admin`.
- **Any session** needs a signed-in customer or operator; the route then checks ownership.
- **Ops key** needs a bearer key instead of a session: the servers' `OPS_TOKEN` opens every such route, the Release Console's `OPS_CONSOLE_TOKEN` only the console's own.
- **Shop server key** needs the `SHOP_SERVER_TOKEN` bearer key instead of a session; only the shop's server sends it, over the private network.
- A code such as `product.index` needs an admin session holding that [permission](/backend/security-and-identity#role-versus-permission). Several codes mean the caller needs all of them; codes joined by “or” mean any one of them is enough.

Unsafe methods that carry a session cookie also need the CSRF header. See [CSRF rule](/backend/security-and-identity#csrf-rule).

## Runtime and operations routes

The health probes need no session. The `/ops` routes use a key of their own instead of a session, sent as `Authorization: Bearer <key>`: the servers' `OPS_TOKEN` opens all of them, and the Release Console's `OPS_CONSOLE_TOKEN` opens its reads and the jobs-paused notice. A route answers 404 while no key that opens it is set, and the routes are limited to 60 a minute across every API copy for each server, or for each address when the caller is not one of the servers ([Operations counts](/backend/readiness-testing-and-observability#who-is-counted)). The servers write their locks, the shared certificate and the watchers' reports there. The console only reads, except for `/ops/jobs-paused`, where it puts up the "background jobs paused" notice for 10 to 3600 seconds during a Redis move and takes it down when the queues resume. The notice ends by itself at its until time. `GET /admin/jobs-paused` is the admin's read of the same notice, for the banner on every admin page. The API also serves its OpenAPI document at `GET /openapi.json`.

The `/internal/critical-css` routes are the shop's server only, over the private network: the edge answers 404 for `/internal/` on every public host. They use the shop's own key, `Authorization: Bearer <SHOP_SERVER_TOKEN>`, answer 404 when `SHOP_SERVER_TOKEN` is not set (each shop copy then keeps its own critical CSS), and each address is limited to 1200 requests a minute across every API copy. A shop copy reads a stored answer, offers a page the answer does not cover as a sample, and, when it holds the answer's lease, sends back the answer it worked out.

`POST /notifications/delivery-reports/sms` and `/email` are where the message provider (MSG91) reports what became of each message it accepted. They need no session: the provider sends `MSG91_RECEIPT_TOKEN` in the `x-delivery-report-token` header (or as the address's `token` value), compared in constant time; a missing or wrong key answers 401, and both answer 404 while the setting is blank. A call without the right key is held to `RATE_LIMIT_MAX` a minute for its address, counted before the key is compared; calls with it have a budget of their own, `DELIVERY_REPORT_RATE_LIMIT_MAX` a minute. Each report changes only the delivery state of the outbox row its message id names; see [Notifications](/backend/notifications#delivery-reports).

| Method   | Route                                        | Access               | Purpose                                                                                |
| -------- | -------------------------------------------- | -------------------- | -------------------------------------------------------------------------------------- |
| `GET`    | `/internal/critical-css/answers/:id`         | Shop server key      | A stored critical CSS answer, for a shop copy                                          |
| `POST`   | `/internal/critical-css/answers/:id/samples` | Shop server key      | A page the answer does not cover; hands back the work when this copy should do it      |
| `PUT`    | `/internal/critical-css/answers/:id`         | Shop server key      | A worked-out answer, kept while the lease still holds                                  |
| `POST`   | `/notifications/delivery-reports/:channel`   | Message provider key | Delivery reports from the message provider: each message's delivery state              |
| `GET`    | `/health/live`                               | Public               | Liveness probe — process is running (no dependency checks)                             |
| `GET`    | `/health/ready`                              | Public               | Readiness probe — required dependencies are usable                                     |
| `GET`    | `/health`                                    | Public               | Legacy probe; alias of `/health/live`                                                  |
| `GET`    | `/admin/jobs-paused`                         | Admin session        | Whether background jobs are paused, for the banner on every admin page                 |
| `GET`    | `/ops/jobs-paused`                           | Ops key              | The background-jobs-paused notice the admin shows                                      |
| `PUT`    | `/ops/jobs-paused`                           | Ops key              | Show the admin the background-jobs-paused notice for up to an hour                     |
| `DELETE` | `/ops/jobs-paused`                           | Ops key              | Take the background-jobs-paused notice down                                            |
| `GET`    | `/ops/certificates/public`                   | Ops key              | The environment's public certificate, for the edges                                    |
| `PUT`    | `/ops/certificates/public`                   | Ops key              | Hand over the environment's renewed public certificate                                 |
| `POST`   | `/ops/locks/:name/take`                      | Ops key              | Take an environment-wide lock for a while                                              |
| `POST`   | `/ops/locks/:name/renew`                     | Ops key              | Keep an environment-wide lock for longer                                               |
| `POST`   | `/ops/locks/:name/release`                   | Ops key              | Give an environment-wide lock back                                                     |
| `GET`    | `/ops/switches`                              | Ops key              | The message kill switches per channel and kind, and saved settings that cannot be read |
| `GET`    | `/ops/timed-jobs`                            | Ops key              | Every timed job: its last run, its copy and its next run                               |
| `GET`    | `/ops/timed-jobs/:job`                       | Ops key              | One timed job and its runs of the last 14 days                                         |
| `GET`    | `/ops/watch`                                 | Ops key              | Every watcher’s last report, and the rotation                                          |
| `PUT`    | `/ops/watch/:watcher`                        | Ops key              | A watcher’s report of every server                                                     |
| `POST`   | `/ops/watch/:server/claim`                   | Ops key              | Take a server’s rotation change, for two minutes                                       |
| `POST`   | `/ops/watch/:server/rotated`                 | Ops key              | Record a server’s rotation change, and give the claim back                             |
| `GET`    | `/ops/jobs`                                  | Ops key              | Queue job counts for the Release Console                                               |
| `GET`    | `/ops/sale-events`                           | Ops key              | Sale events coming up and running (ids and times), for the server's scaler             |
| `GET`    | `/ops/messages`                              | Ops key              | Message counts for the last `hours` hours, for the Release Console                     |

## Sandbox routes

These exist only on the API sandbox (`SANDBOX_MODE=true`); the shop's API has none of them. See [API sandbox](./sandbox).

| Method | Route                 | Access         | Purpose                                                                                    |
| ------ | --------------------- | -------------- | ------------------------------------------------------------------------------------------ |
| `GET`  | `/sandbox/status`     | Public         | Sandbox: the demo roles and when the demo data resets                                      |
| `POST` | `/sandbox/sign-in-as` | Public         | Sandbox: sign in as a demo person with that role, with no password, or sign out            |
| `GET`  | `/sandbox/outbox`     | Public         | Sandbox: every message, booking or document it would have sent, newest first               |
| `POST` | `/sandbox/reset`      | `setting.edit` | Sandbox: put the demo data back now (Administrator only, once every five minutes, audited) |

## CSRF token

The response is `no-store`. It returns a 32-byte token in the body and sets the same value in an httpOnly cookie. The browser application keeps the token in memory and sends it in the `x-csrf-token` header. For a live session the route keeps a valid token, and rotates it only if the cookie is missing or does not match. The admin audience has its own route, `GET /auth/admin/csrf`.

| Method | Route        | Access | Purpose                                                 |
| ------ | ------------ | ------ | ------------------------------------------------------- |
| `GET`  | `/auth/csrf` | Public | Issue a double-submit CSRF token (also set as a cookie) |

## Storefront authentication routes

These routes use the storefront cookie audience. A customer account exists only after both email and phone are verified through the signup routes. `GET /auth/storefront/me` returns 200 with `{ user: null }` for a guest with no session cookies. An expired access cookie with a live refresh cookie returns 401 `session_expired`, so the browser can rotate the session.

| Method   | Route                                      | Access                  | Purpose                                                                       |
| -------- | ------------------------------------------ | ----------------------- | ----------------------------------------------------------------------------- |
| `GET`    | `/auth/storefront/session-notice`          | Public                  | Whether this browser was signed out when everyone was, after a key leak       |
| `GET`    | `/auth/storefront/signup`                  | Public                  | The signup in flight for this browser, or null                                |
| `DELETE` | `/auth/storefront/signup`                  | Public                  | Abandon the signup in flight for this browser                                 |
| `POST`   | `/auth/storefront/signup/start`            | Public                  | Begin a signup; no account exists until email and phone are verified          |
| `POST`   | `/auth/storefront/signup/field`            | Public                  | Set an email or phone, clearing its proof                                     |
| `POST`   | `/auth/storefront/signup/otp/request`      | Public                  | Send a code to a pending email or phone                                       |
| `POST`   | `/auth/storefront/signup/otp/verify`       | Public                  | Verify a code; discloses an existing account only once control is proven      |
| `POST`   | `/auth/storefront/signup/sign-in-existing` | Public                  | Sign in to the existing account a signup code just proved                     |
| `POST`   | `/auth/storefront/signup/finalise`         | Public                  | Create the account from the proven values                                     |
| `POST`   | `/auth/storefront/oauth/state`             | Public                  | Mint the single-use state a provider round-trip is bound to                   |
| `POST`   | `/auth/storefront/oauth/google`            | Public                  | Verify a Google ID token; sign in or begin a signup                           |
| `POST`   | `/auth/storefront/oauth/facebook`          | Public                  | Verify a Meta access token; sign in or begin a signup                         |
| `GET`    | `/auth/storefront/login-methods`           | Storefront session      | Every way this customer can sign in                                           |
| `POST`   | `/auth/storefront/step-up/request`         | Storefront session      | Send a step-up code to a chosen channel                                       |
| `POST`   | `/auth/storefront/oauth/connect`           | Storefront session      | Link a social account after fresh proof                                       |
| `POST`   | `/auth/storefront/oauth/disconnect`        | Storefront session      | Unlink a social account, never the last way in                                |
| `POST`   | `/auth/storefront/login/password`          | Public                  | Password login (sets httpOnly session cookies)                                |
| `POST`   | `/auth/storefront/login/email-otp/request` | Public                  | Request an email OTP (always answers generically)                             |
| `POST`   | `/auth/storefront/login/email-otp/verify`  | Public                  | Verify an email OTP and start a session                                       |
| `POST`   | `/auth/storefront/refresh`                 | Public                  | Rotate the session (reuse of an old token revokes the family)                 |
| `POST`   | `/auth/storefront/logout`                  | Public                  | Revoke the current session and clear cookies                                  |
| `POST`   | `/auth/storefront/password/forgot`         | Public                  | Start a password reset (always answers generically)                           |
| `POST`   | `/auth/storefront/password/reset`          | Public                  | Complete a password reset; revokes every existing session                     |
| `POST`   | `/auth/storefront/password/set`            | Storefront session      | Set or change the password for the current account; signs other devices out   |
| `POST`   | `/auth/storefront/activate/read`           | Public                  | What an activation link shows (changes nothing)                               |
| `POST`   | `/auth/storefront/activate`                | Public                  | Activate an account staff created: terms, offers, optional password; signs in |
| `GET`    | `/auth/storefront/me`                      | Public (identity probe) | Current storefront identity (200 with user null when the visitor is a guest)  |
| `GET`    | `/auth/storefront/sessions`                | Storefront session      | List the caller’s own live sessions                                           |
| `DELETE` | `/auth/storefront/sessions/:id`            | Storefront session      | Revoke one of the caller’s own sessions                                       |
| `POST`   | `/auth/storefront/sessions/revoke-others`  | Storefront session      | Revoke every session except this one                                          |
| `POST`   | `/auth/storefront/email/verify`            | Public                  | Complete email verification with a token                                      |
| `POST`   | `/auth/storefront/email/verify/resend`     | Storefront session      | Re-send the verification email for the current account                        |

## Storefront account routes

These routes take the customer id from the session. A caller cannot name another customer's account.

| Method   | Route                                         | Access             | Purpose                                                            |
| -------- | --------------------------------------------- | ------------------ | ------------------------------------------------------------------ |
| `POST`   | `/storefront/account/address-book`            | Storefront session | Save a named address, checked against the country rules            |
| `PUT`    | `/storefront/account/address-book/:addressId` | Storefront session | Replace one saved address, checked again                           |
| `GET`    | `/storefront/account/offers`                  | Storefront session | The account’s offer switches, email and SMS                        |
| `PUT`    | `/storefront/account/offers`                  | Storefront session | Turn one offer switch on or off, saved at once                     |
| `GET`    | `/storefront/account/addresses`               | Storefront session | The signed-in customer's saved addresses                           |
| `POST`   | `/storefront/account/addresses`               | Storefront session | Save a new address on the current account, checked                 |
| `PATCH`  | `/storefront/account/addresses/:addressId`    | Storefront session | Change one of the current account’s addresses, checked again       |
| `DELETE` | `/storefront/account/addresses/:addressId`    | Storefront session | Remove one of the current account’s addresses                      |
| `GET`    | `/storefront/account/contact`                 | Storefront session | The email or phone change in flight on the current account, if any |
| `POST`   | `/storefront/account/contact/email`           | Storefront session | Start changing the account email; sends a code to the new address  |
| `POST`   | `/storefront/account/contact/phone`           | Storefront session | Start changing the account phone; sends a code to the new number   |
| `POST`   | `/storefront/account/contact/resend`          | Storefront session | Send the verification code again                                   |
| `POST`   | `/storefront/account/contact/confirm`         | Storefront session | Confirm the pending email or phone change; signs other devices out |
| `DELETE` | `/storefront/account/contact`                 | Storefront session | Abandon the pending change                                         |
| `PATCH`  | `/storefront/account/profile`                 | Storefront session | Change the current account's display name                          |

## Admin authentication routes

Access and refresh credentials travel only in cookies. `SessionGuard` protects every route by default, and a route opts out with `@Public()`. While an admin session is locked after 15 idle minutes, only the routes marked `@AllowWhileLocked()` answer; the rest return `session_locked`.

The first administrator is created by an operator command, not over HTTP:

```bash
pnpm --filter @saha-textile/api bootstrap:first-admin -- --email owner@example.com
```

The command generates a password, prints it once, stores only its Argon2 hash and writes a critical audit event. It refuses to run if administrative authority already exists.

| Method   | Route                                | Access                                        | Purpose                                                                                                  |
| -------- | ------------------------------------ | --------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `GET`    | `/auth/admin/csrf`                   | Public                                        | Issue the admin session's double-submit CSRF token                                                       |
| `GET`    | `/auth/admin/session-notice`         | Public                                        | Whether this browser was signed out when everyone was, after a key leak                                  |
| `POST`   | `/auth/admin/login`                  | Public                                        | Admin password login by email, staff ID or username                                                      |
| `POST`   | `/auth/admin/login/pin`              | Public                                        | Admin PIN login (5 failures lock PIN use for 15 minutes; a staff ID needs a known device)                |
| `POST`   | `/auth/admin/pin`                    | Staff or admin session                        | Set or change the admin PIN (requires password proof; weak PINs are refused)                             |
| `GET`    | `/auth/admin/security`               | Staff or admin session                        | Credential state for Security Settings                                                                   |
| `POST`   | `/auth/admin/pin/remove`             | Staff or admin session                        | Remove the admin PIN (requires password proof)                                                           |
| `POST`   | `/auth/admin/password/change`        | Staff or admin session                        | Change the password; every session is revoked (audited)                                                  |
| `POST`   | `/auth/admin/password/forgot`        | Public                                        | Start admin password recovery (always answers generically)                                               |
| `POST`   | `/auth/admin/password/reset`         | Public                                        | Complete admin recovery; revokes sessions and suspends PIN use                                           |
| `POST`   | `/auth/admin/refresh`                | Public                                        | Rotate the admin session                                                                                 |
| `POST`   | `/auth/admin/logout`                 | Public                                        | Revoke the admin session                                                                                 |
| `GET`    | `/auth/admin/me`                     | Staff or admin session                        | Current admin profile — sanitized, never credential material                                             |
| `POST`   | `/auth/admin/lock`                   | Staff or admin session                        | Lock the admin session until the PIN or password                                                         |
| `POST`   | `/auth/admin/activity`               | Staff or admin session                        | Record that the operator is present                                                                      |
| `PATCH`  | `/auth/admin/profile`                | Staff or admin session                        | Update the signed-in operator’s display name and phone                                                   |
| `GET`    | `/auth/admin/sessions`               | Staff or admin session                        | List the caller’s own live sessions                                                                      |
| `DELETE` | `/auth/admin/sessions/:id`           | Staff or admin session                        | Revoke one of the caller’s own sessions                                                                  |
| `POST`   | `/auth/admin/sessions/revoke-others` | Staff or admin session                        | Revoke every session except this one                                                                     |
| `POST`   | `/auth/admin/invites`                | `admin_user.create`, `admin_user_role.assign` | Invite a person with their role, extras and places (admin_user.create + admin_user_role.assign; audited) |
| `GET`    | `/auth/admin/invites`                | `admin_user.create`                           | List outstanding invites with their names, staff ID, role and places (admin_user.create)                 |
| `POST`   | `/auth/admin/invites/:id/resend`     | `admin_user.create`, `admin_user_role.assign` | Send an invitation again: the old link ends and a new one starts in one step (audited)                   |
| `DELETE` | `/auth/admin/invites/:id`            | `admin_user.create`                           | Revoke an outstanding invite (admin_user.create; audited)                                                |
| `POST`   | `/auth/admin/invites/accept`         | Public                                        | Accept an admin invitation and set credentials (optional PIN; weak PINs are refused)                     |
| `POST`   | `/auth/admin/resume`                 | Staff or admin session                        | Quick-resume an idle admin session with PIN or password                                                  |

## Admin users, roles and audit routes

Every route needs an admin session and the named permission. Effective permissions combine the account's embedded grants with active role assignments, capped by the account's role tier.

| Method   | Route                                | Access                                                             | Purpose                                                                                                                                              |
| -------- | ------------------------------------ | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`    | `/admin/bell/read`                   | Admin session                                                      | The bell’s lines I read, with the number each said then                                                                                              |
| `POST`   | `/admin/bell/read`                   | Admin session                                                      | Mark lines of my bell as read, one or all of them                                                                                                    |
| `GET`    | `/admin/users`                       | `admin_user.index`                                                 | Paginated operator directory                                                                                                                         |
| `GET`    | `/admin/users/givable`               | `admin_user_role.assign`                                           | The roles and extra permissions the signed-in person may give, by the grant rules                                                                    |
| `GET`    | `/admin/users/roles-above-tier`      | `admin_user.index`                                                 | Roles held above the person’s own tier, which grant nothing (read-only)                                                                              |
| `GET`    | `/admin/users/without-staff-id`      | `admin_user.index`                                                 | Accounts still waiting for a first name and surname, so for their staff ID                                                                           |
| `GET`    | `/admin/users/:userId/authority`     | `admin_user.index`                                                 | The role, extras, places and the resolved permission set of one person                                                                               |
| `PUT`    | `/admin/users/:userId`               | `admin_user.update` or `admin_user_role.assign` or `location.edit` | Save what was changed of a person’s names, role, locations and on or off, in one step; each part by its own permission and the grant rules (audited) |
| `POST`   | `/admin/users/:userId/roles`         | `admin_user_role.assign`                                           | Give a role, replacing the one held; refused above the actor’s own authority (audited)                                                               |
| `DELETE` | `/admin/users/:userId/roles/:roleId` | `admin_user_role.revoke`                                           | Take a role away; refused for the last Administrator (audited)                                                                                       |
| `POST`   | `/admin/users/:userId/extras`        | `admin_user_role.assign`                                           | Give extra permissions; only ones the giver holds and that are in use (audited)                                                                      |
| `DELETE` | `/admin/users/:userId/extras/:code`  | `admin_user_role.revoke`                                           | Take one extra permission away (audited)                                                                                                             |
| `PATCH`  | `/admin/users/:userId/status`        | `admin_user.update`                                                | Enable or disable an account; disabling revokes every session (audited)                                                                              |
| `GET`    | `/admin/audit-logs`                  | `audit.index`                                                      | Read the admin audit trail (newest first, filterable, bounded page size)                                                                             |
| `GET`    | `/admin/audit-logs/people`           | `audit.index`                                                      | Everyone who can appear in the trail, by name                                                                                                        |
| `GET`    | `/admin/audit-logs/records`          | `audit.index`                                                      | The employees and locations records are about, by name, so the trail shows names                                                                     |
| `GET`    | `/admin/permissions`                 | `permission.index`                                                 | The full permission registry                                                                                                                         |
| `GET`    | `/admin/roles`                       | `role.index`                                                       | List every role definition                                                                                                                           |
| `GET`    | `/admin/roles/:id`                   | `role.index`                                                       | Get one role definition                                                                                                                              |
| `GET`    | `/admin/roles/:id/see-kept`          | `role.update`, `admin_user.index`                                  | How many people keep a See an edit takes out of the role, because an extra of theirs needs it                                                        |
| `POST`   | `/admin/roles`                       | `role.create`                                                      | Create a role (audited)                                                                                                                              |
| `PATCH`  | `/admin/roles/:id`                   | `role.update`                                                      | Edit a role; live holders are re-authorized (audited)                                                                                                |
| `DELETE` | `/admin/roles/:id`                   | `role.destroy`                                                     | Delete a role; live holders are re-authorized (audited)                                                                                              |

## Admin dashboard routes

The home Dashboard tiles. Each route needs its own `dashboard.*` permission.

| Method | Route                              | Access                   | Purpose                                                                         |
| ------ | ---------------------------------- | ------------------------ | ------------------------------------------------------------------------------- |
| `GET`  | `/admin/dashboard/revenue`         | `dashboard.revenue`      | Revenue for one period (Total Revenue tile)                                     |
| `GET`  | `/admin/dashboard/revenue/monthly` | `dashboard.revenue`      | Revenue, orders, returns and the same month last year, by month, for one period |
| `GET`  | `/admin/dashboard/sales-by-store`  | `dashboard.revenue`      | The last 12 months of sales by store                                            |
| `GET`  | `/admin/dashboard/orders`          | `dashboard.orders`       | Order count for one period (Total Orders tile)                                  |
| `GET`  | `/admin/dashboard/orders/recent`   | `dashboard.orders`       | The newest orders                                                               |
| `GET`  | `/admin/dashboard/customers`       | `dashboard.customers`    | Customer count, leaving out deleted accounts                                    |
| `GET`  | `/admin/dashboard/top-products`    | `dashboard.top_products` | Best sellers for one period                                                     |
| `GET`  | `/admin/dashboard/stock`           | `dashboard.stock`        | Live variants with the lowest stock                                             |
| `GET`  | `/admin/dashboard/reviews`         | `dashboard.reviews`      | The newest reviews, in any moderation state                                     |

## Admin notification routes

These routes manage non-secret settings. The MSG91 key stays in the API environment.

| Method  | Route                            | Access          | Purpose                                                                                                     |
| ------- | -------------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------- |
| `GET`   | `/admin/notifications/provider`  | `setting.index` | Non-secret MSG91/console provider status (Authkey never returned)                                           |
| `GET`   | `/admin/notifications/channels`  | `setting.index` | List channel × category kill-switches and plan limits                                                       |
| `PATCH` | `/admin/notifications/channels`  | `setting.edit`  | Update a channel × category kill-switch / plan limit (audited)                                              |
| `GET`   | `/admin/notifications/usage`     | `setting.index` | Usage vs plan per channel × category                                                                        |
| `GET`   | `/admin/notifications/templates` | `setting.index` | List notification templates (provider ids only; no secrets)                                                 |
| `PUT`   | `/admin/notifications/templates` | `setting.edit`  | Upsert one template row (message and channel): metadata and DLT/MSG91/WhatsApp ids (audited)                |
| `PUT`   | `/admin/notifications/messages`  | `setting.edit`  | Save one message of Settings › Notifications: its SMS, email and WhatsApp rows in one transaction (audited) |

## Admin offer SMS hours routes

Settings › Offer SMS hours: when offer SMS go to each country. `setting.index` reads; `setting.edit` adds hours and sets the time zone of a country the standard table has none for. A country whose hours are set by law (India) is refused with `administrator_only` to anyone but the Administrator role. New hours are always a new dated row; nothing edits or deletes one that has started. The preview saves nothing. See [Offer SMS by each country's hours](/business-flows/marketing-consent#offer-sms-by-each-countrys-hours).

| Method | Route                            | Access          | Purpose                                                                                            |
| ------ | -------------------------------- | --------------- | -------------------------------------------------------------------------------------------------- |
| `GET`  | `/admin/offer-sms-hours`         | `setting.index` | Offer SMS hours by country: every dated row, ended ones too, and the public holiday lists          |
| `GET`  | `/admin/offer-sms-hours/when`    | `setting.index` | When offer SMS go to one country on one day, in each of its time zones                             |
| `POST` | `/admin/offer-sms-hours/preview` | `setting.edit`  | What new hours would send, as they are typed; nothing is saved                                     |
| `POST` | `/admin/offer-sms-hours`         | `setting.edit`  | New hours for a country from a date: a new dated row, the row before ends the day before (audited) |
| `PUT`  | `/admin/offer-sms-hours/zone`    | `setting.edit`  | Set the time zone of a country the standard table has none for (audited)                           |

## Admin communications routes

See [Communications](../admin/communications.md) for the rules.

| Method | Route                   | Access          | Purpose                                                                                    |
| ------ | ----------------------- | --------------- | ------------------------------------------------------------------------------------------ |
| `GET`  | `/admin/communications` | `setting.index` | Every approved message with its email, SMS and WhatsApp switches                           |
| `PUT`  | `/admin/communications` | `setting.edit`  | Switch one message on or off for one channel (password for a cell with a warning; audited) |

## Admin language routes

Settings › Languages. Every signed-in admin reads the working list; everything else needs `language.manage`. Every change is audited and answers the whole page. `GET /storefront/languages` is the public list the shop reads.

| Method   | Route                                  | Access            | Purpose                                                                                             |
| -------- | -------------------------------------- | ----------------- | --------------------------------------------------------------------------------------------------- |
| `GET`    | `/storefront/languages`                | Public            | The shop’s languages English first, the admin’s own languages, and those whose addresses answer 301 |
| `GET`    | `/admin/languages`                     | Admin session     | Every added language with its Admin and Shop state                                                  |
| `GET`    | `/admin/languages/settings`            | `language.manage` | Settings › Languages: every language with its to-do total, stored text and what this release ships  |
| `GET`    | `/admin/languages/reminders`           | `language.manage` | Deleted languages whose stored text the bell reminds about (30 days unused, then every 30 days)     |
| `GET`    | `/admin/languages/:code/todo`          | `language.manage` | What is still empty in one language, by area                                                        |
| `GET`    | `/admin/languages/:code/missing/:area` | `language.manage` | The ids of the items one list shows when filtered to what is missing in a language                  |
| `POST`   | `/admin/languages`                     | `language.manage` | Add a language this release ships, as a draft (audited)                                             |
| `PUT`    | `/admin/languages/:code/admin`         | `language.manage` | Let staff use the admin in this language, or stop (audited)                                         |
| `PUT`    | `/admin/languages/:code/shop`          | `language.manage` | Show this language on the shop once nothing is left, or take it off (301 to English; audited)       |
| `DELETE` | `/admin/languages/:code`               | `language.manage` | Remove a language the shop does not show from every list; its text stays stored (audited)           |
| `POST`   | `/admin/languages/:code/keep`          | `language.manage` | Keep a deleted language’s stored text; the bell reminds again in 30 days (audited)                  |
| `POST`   | `/admin/languages/:code/erase`         | `language.manage` | Erase a deleted language’s stored text for good, after its name is typed (audited)                  |

## Admin date rules routes

`GET /admin/date-rules/bounds` answers which days a date field may hold now: the first and the last day with the one reason for each, the days between that can't be chosen, and where the books take a day whose month is shut. The admin's calendar reads it when it opens. It needs no permission of its own: each field names the rights of its own screen, and a record outside the person's locations answers as if it didn't exist. Every route that saves such a day judges it again by the same rules, so a script gets the same answer as the screen. `GET /admin/payroll/employees/day-rules` gives the employee form India's day and the ages for work with the law's dates, so that a birth date is never part of an address.

| Method | Route                                | Access                           | Purpose                                                |
| ------ | ------------------------------------ | -------------------------------- | ------------------------------------------------------ |
| `GET`  | `/admin/date-rules/bounds`           | Admin session (permission-aware) | The days a date field of a record may hold now         |
| `GET`  | `/admin/settings/date-rules`         | `setting.index`                  | The date rules of the company, and those the law fixes |
| `PUT`  | `/admin/settings/date-rules`         | `setting.edit`                   | Save the date rules of the company                     |
| `GET`  | `/admin/payroll/employees/day-rules` | `payroll.edit`                   | The ages for work, and India’s day                     |

## Admin countries routes

Settings › Countries we don't offer. Every change is audited and answers the whole page. `GET /geo/countries` is the one list the shop's and the admin's dropdowns read, without the countries on this page. See [Countries we don't offer](../admin/countries-not-offered.md) for the rules.

| Method   | Route                                | Access          | Purpose                                                                                |
| -------- | ------------------------------------ | --------------- | -------------------------------------------------------------------------------------- |
| `GET`    | `/admin/countries-not-offered`       | `setting.index` | The countries left out of every country and phone-code list, with what uses each today |
| `POST`   | `/admin/countries-not-offered`       | `setting.edit`  | Stop offering a country (audited)                                                      |
| `PUT`    | `/admin/countries-not-offered/:code` | `setting.edit`  | Change a listed country’s note, or list another country in its place (audited)         |
| `DELETE` | `/admin/countries-not-offered/:code` | `setting.edit`  | Offer a country again (audited)                                                        |

## Admin customer routes

A soft delete is one transaction. It sets the status to `deleted`, records the previous status, increases the token version, releases the customer's Google and Facebook links, stops their offers, ends their sessions, cancels outstanding links, codes and contact changes, and writes an audit record kept for seven years.

A restore returns the customer to the previous status. It does not re-attach provider links, and it is refused with `customer_restore_email_taken` or `customer_restore_phone_taken` if another live customer holds the email or phone. Deleted customers appear only in the `/admin/customers/deleted` list.

| Method   | Route                                                  | Access                          | Purpose                                                                                               |
| -------- | ------------------------------------------------------ | ------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `POST`   | `/admin/customers/:customerId/address-book`            | `customer.update`               | Add a named address for a customer, checked                                                           |
| `PUT`    | `/admin/customers/:customerId/address-book/:addressId` | `customer.update`               | Replace a customer’s saved address, checked                                                           |
| `GET`    | `/admin/customers`                                     | `customer.index`                | Paginated live customer directory (optional search/status; never deleted customers)                   |
| `GET`    | `/admin/customers/deleted`                             | `customer.restore`              | Paginated soft-deleted customers (recycle bin)                                                        |
| `POST`   | `/admin/customers`                                     | `customer.create`               | Create a customer without password, with any addresses typed; mint activation on selected channels    |
| `GET`    | `/admin/customers/:customerId`                         | `customer.index`                | Customer detail                                                                                       |
| `GET`    | `/admin/customers/:customerId/orders`                  | `customer.index`                | List orders for a specific customer                                                                   |
| `PATCH`  | `/admin/customers/:customerId`                         | `customer.update`               | Patch customer profile fields; a changed sign-in email or mobile is its own audited step              |
| `DELETE` | `/admin/customers/:customerId`                         | `customer.destroy`              | Soft-delete a customer: ends sessions, revokes links and codes, releases Google/Facebook (audited)    |
| `POST`   | `/admin/customers/:customerId/restore`                 | `customer.restore`              | Restore a soft-deleted customer to its previous status; refused if the email/phone is taken (audited) |
| `POST`   | `/admin/customers/:customerId/activation/resend`       | `customer.update`               | New activation links for a customer who never finished signing up; the account waits for them again   |
| `POST`   | `/admin/customers/:customerId/addresses`               | `customer.update`               | Add a saved address, checked against the country rules                                                |
| `PATCH`  | `/admin/customers/:customerId/addresses/:addressId`    | `customer.update`               | Change some fields of a saved address; the whole address is checked again                             |
| `DELETE` | `/admin/customers/:customerId/addresses/:addressId`    | `customer.update`               | Remove a saved address                                                                                |
| `GET`    | `/admin/customers/:id/money-held`                      | `customer.index`, `order.index` | A customer’s orders holding money for them                                                            |
| `GET`    | `/admin/customers/:customerId/offers`                  | `customer.index`                | A customer’s offer switches and their history                                                         |
| `POST`   | `/admin/customers/:customerId/offers/stop`             | `customer.update`               | Stop offers at the customer’s request                                                                 |

## Admin catalogue routes

Products, bundles, taxonomy, add-on templates, redirects, search terms, FAQ and product questions, and the shop's storefront settings.

| Method   | Route                                              | Access                                                            | Purpose                                                                                                 |
| -------- | -------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `GET`    | `/admin/catalog/addon-templates`                   | `product.index`                                                   | List add-on templates                                                                                   |
| `POST`   | `/admin/catalog/addon-templates`                   | `product.edit`, `product.price`                                   | Save an add-on template option                                                                          |
| `DELETE` | `/admin/catalog/addon-templates/:code`             | `product.edit`                                                    | Remove an add-on template option                                                                        |
| `GET`    | `/admin/catalog/product-drafts`                    | `product.index`                                                   | My drafts or the team’s, newest save first                                                              |
| `GET`    | `/admin/catalog/product-drafts/:id`                | `product.index`                                                   | Read one draft to carry on with it                                                                      |
| `POST`   | `/admin/catalog/product-drafts`                    | `product.index`                                                   | Save the product form as a draft, unchecked                                                             |
| `POST`   | `/admin/catalog/product-drafts/:id`                | `product.index`                                                   | Save over a draft                                                                                       |
| `DELETE` | `/admin/catalog/product-drafts/:id`                | `product.index`                                                   | Discard a draft; the product is untouched                                                               |
| `GET`    | `/admin/catalog/tags`                              | `tag.index`                                                       | Every product tag, its products and what uses it                                                        |
| `GET`    | `/admin/catalog/tags/options`                      | `tag.index` or `product.index` or `event.index` or `coupon.index` | The name of every product tag                                                                           |
| `GET`    | `/admin/catalog/tags/:id`                          | `tag.index`                                                       | One product tag for the form                                                                            |
| `POST`   | `/admin/catalog/tags`                              | `tag.create`                                                      | Add a product tag                                                                                       |
| `POST`   | `/admin/catalog/tags/:id`                          | `tag.edit`                                                        | Rename a product tag or change its description                                                          |
| `DELETE` | `/admin/catalog/tags/:id`                          | `tag.destroy`                                                     | Delete a product tag and take it off its products; refused while a sale, launch, coupon or page uses it |
| `GET`    | `/admin/catalog/products`                          | `product.index` or `payroll.edit` or `payroll.post`               | List products for the admin, every status                                                               |
| `GET`    | `/admin/catalog/products/replacement-targets`      | `product.edit`                                                    | Live products and collections a discontinued product may point to                                       |
| `GET`    | `/admin/catalog/products/:idOrSlug`                | `product.index`                                                   | Read one product and its variants for the admin form                                                    |
| `POST`   | `/admin/catalog/products`                          | `product.create`                                                  | Add a product; it starts disabled                                                                       |
| `POST`   | `/admin/catalog/products/bulk/go-live`             | `product.publish`                                                 | Go Live for many products, each checked as on the form                                                  |
| `POST`   | `/admin/catalog/products/bulk/take-off`            | `product.publish`                                                 | Take live products off the shop                                                                         |
| `POST`   | `/admin/catalog/products/bulk/discontinue`         | `product.publish`                                                 | Discontinue many products, one redirect for all                                                         |
| `POST`   | `/admin/catalog/products/bulk/duplicate`           | `product.create`                                                  | Copy products as products that are not live yet                                                         |
| `POST`   | `/admin/catalog/products/bulk/delete`              | `product.destroy`                                                 | Delete products that were never live, stocked or ordered; the rest are refused                          |
| `POST`   | `/admin/catalog/products/bulk/tags`                | `product.edit`                                                    | Put tags on many products and take others off; a dry run names the tags they have                       |
| `POST`   | `/admin/catalog/products/:idOrSlug/go-live`        | `product.publish`                                                 | Put a product on sale, or list what stops it. The form and the list both call this                      |
| `GET`    | `/admin/catalog/products/:idOrSlug/bundle`         | `product.index`                                                   | Read a bundle product's groups                                                                          |
| `POST`   | `/admin/catalog/products/:idOrSlug/bundle`         | `product.edit`                                                    | Save a bundle product's groups                                                                          |
| `POST`   | `/admin/catalog/products/:idOrSlug/discontinue`    | `product.publish`                                                 | Discontinue a product and write its redirect                                                            |
| `POST`   | `/admin/catalog/products/:idOrSlug`                | `product.edit`                                                    | Save the product form fields                                                                            |
| `GET`    | `/admin/catalog/redirects`                         | `product.index`                                                   | List redirect rows                                                                                      |
| `POST`   | `/admin/catalog/redirects`                         | `product.edit`                                                    | Save a redirect, collapsing any chain                                                                   |
| `DELETE` | `/admin/catalog/redirects`                         | `product.edit`                                                    | Remove one redirect row                                                                                 |
| `GET`    | `/admin/search-terms`                              | `search_term.index`                                               | Every search word, any status                                                                           |
| `POST`   | `/admin/search-terms/status`                       | `search_term.edit`                                                | Bulk Go Live or Take off shop                                                                           |
| `GET`    | `/admin/search-terms/:id`                          | `search_term.index`                                               | One search word with its tagged products, for the form                                                  |
| `POST`   | `/admin/search-terms`                              | `search_term.create`                                              | Add a search word                                                                                       |
| `POST`   | `/admin/search-terms/:id`                          | `search_term.edit`                                                | Save a search word                                                                                      |
| `DELETE` | `/admin/search-terms/:id`                          | `search_term.destroy`                                             | Delete a search word                                                                                    |
| `GET`    | `/admin/storefront-settings`                       | `theme_option.index`                                              | The Search, YouTube and Sharing tabs                                                                    |
| `PUT`    | `/admin/storefront-settings`                       | `theme_option.edit`                                               | Save the three tabs in one; a new Show first list re-indexes the shop in the background                 |
| `GET`    | `/admin/catalog/categories`                        | `category.index` or `product.index`                               | Every category with its address and product count                                                       |
| `POST`   | `/admin/catalog/categories`                        | `category.create`                                                 | Add a category                                                                                          |
| `GET`    | `/admin/catalog/categories/:id/hsn-impact`         | `category.edit`                                                   | Products that follow the category HSN, and those with their own                                         |
| `POST`   | `/admin/catalog/categories/:id`                    | `category.edit`                                                   | Save a category; a move or rename writes its redirects                                                  |
| `DELETE` | `/admin/catalog/categories/:id`                    | `category.destroy`                                                | Delete an empty category                                                                                |
| `GET`    | `/admin/catalog/attributes`                        | `attribute.index`                                                 | Every attribute and its values                                                                          |
| `POST`   | `/admin/catalog/attributes`                        | `attribute.create` or `attribute.edit`                            | Add or save an attribute                                                                                |
| `DELETE` | `/admin/catalog/attributes/:code`                  | `attribute.destroy`                                               | Delete an attribute no product uses                                                                     |
| `GET`    | `/admin/catalog/products/:idOrSlug/bundle/builder` | `product.index`                                                   | Open a bundle in the builder: its tabs, items, methods and checks                                       |
| `POST`   | `/admin/catalog/products/:idOrSlug/bundle/draft`   | `product.edit`                                                    | Work a bundle out without saving: the live preview and checks                                           |
| `PUT`    | `/admin/catalog/products/:idOrSlug/bundle/build`   | `product.edit`                                                    | Save a bundle's levels, extras and price rules; its photos follow                                       |
| `PUT`    | `/admin/catalog/products/:idOrSlug/bundle/details` | `product.edit`                                                    | Save a bundle's Details, SEO, FAQ's and Status tabs                                                     |
| `GET`    | `/admin/catalog/bundle-price-methods`              | `product.index`                                                   | Every price method, with how many bundles use it                                                        |
| `GET`    | `/admin/catalog/bundle-price-methods/:id`          | `product.index`                                                   | One price method for its builder                                                                        |
| `POST`   | `/admin/catalog/bundle-price-methods`              | `product.edit`, `product.price`                                   | Add a price method                                                                                      |
| `PUT`    | `/admin/catalog/bundle-price-methods/:id`          | `product.edit`, `product.price`                                   | Save a price method; bundles using it price by the new version                                          |
| `DELETE` | `/admin/catalog/bundle-price-methods/:id`          | `product.edit`, `product.price`                                   | Remove a price method no bundle uses                                                                    |
| `GET`    | `/admin/catalog/faq`                               | `faq.index`                                                       | Every FAQ entry, any status                                                                             |
| `DELETE` | `/admin/catalog/faq/:id`                           | `faq.destroy`                                                     | Delete one FAQ entry                                                                                    |
| `POST`   | `/admin/catalog/faq`                               | `faq.create`                                                      | Add an FAQ entry                                                                                        |
| `POST`   | `/admin/catalog/faq/:id`                           | `faq.edit`                                                        | Save one FAQ entry                                                                                      |
| `GET`    | `/admin/catalog/questions`                         | `question_and_answer.index`                                       | Product questions, filtered and paged                                                                   |
| `POST`   | `/admin/catalog/questions/:id/reject`              | `question_and_answer.edit`                                        | Reject a product question                                                                               |
| `DELETE` | `/admin/catalog/questions/:id`                     | `question_and_answer.destroy`                                     | Delete a product question                                                                               |
| `POST`   | `/admin/catalog/questions/:id/answer`              | `question_and_answer.edit`                                        | Answer a product question and publish it                                                                |

## Admin media and content routes

Banners, Brand Kit, home hero, YouTube rail, the image size ladder and profiles, uploads, and review moderation.

| Method   | Route                                 | Access               | Purpose                                                                                   |
| -------- | ------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------- |
| `GET`    | `/admin/settings/brand`               | `setting.index`      | The Brand Kit settings                                                                    |
| `PUT`    | `/admin/settings/brand`               | `setting.edit`       | Save the Brand Kit                                                                        |
| `POST`   | `/admin/settings/brand/loader-files`  | `setting.edit`       | Upload a light or dark loading animation file                                             |
| `POST`   | `/admin/settings/brand/app-link`      | `setting.edit`       | Check that a Google Play or App Store address belongs to a real app                       |
| `GET`    | `/admin/content-blocks`               | `theme_option.index` | Banners by owner and position                                                             |
| `PUT`    | `/admin/content-blocks`               | `theme_option.edit`  | Create or replace the banner at its position and slot                                     |
| `DELETE` | `/admin/content-blocks/:key`          | `theme_option.edit`  | Remove a banner                                                                           |
| `GET`    | `/admin/settings/home-hero`           | `theme_option.index` | The selected home hero layout                                                             |
| `PUT`    | `/admin/settings/home-hero`           | `theme_option.edit`  | Select the home hero layout                                                               |
| `POST`   | `/admin/youtube/validate`             | `product.edit`       | Normalise a pasted YouTube link and confirm the video                                     |
| `GET`    | `/admin/youtube/status`               | `theme_option.index` | When the YouTube cache was last refreshed, and its last error                             |
| `POST`   | `/admin/youtube/refresh`              | `theme_option.edit`  | Run the daily YouTube refresh now                                                         |
| `GET`    | `/admin/media/profiles`               | `attachment.index`   | Image profiles, built-in first, each with how many photos hold a version of it            |
| `GET`    | `/admin/media/profiles/:key`          | `attachment.index`   | One image profile with its photo count                                                    |
| `POST`   | `/admin/media/profiles`               | `setting.edit`       | Add an image profile; its key is made from the name                                       |
| `PUT`    | `/admin/media/profiles/:key`          | `setting.edit`       | Edit or switch an image profile on or off; applies to versions made afterwards            |
| `GET`    | `/admin/media/profiles/:key/refresh`  | `setting.edit`       | Photos whose versions of this profile were made with earlier settings, and runs under way |
| `POST`   | `/admin/media/profiles/:key/refresh`  | `setting.edit`       | Bring older versions up to date: remake them with today’s settings, old files kept 7 days |
| `DELETE` | `/admin/media/profiles/:key`          | `setting.edit`       | Delete an image profile no photo uses; built-in profiles are never deleted                |
| `GET`    | `/admin/media`                        | `attachment.index`   | Media library page with previews, usage counts and stale roles                            |
| `GET`    | `/admin/media/roles`                  | `attachment.index`   | The image size ladder                                                                     |
| `PUT`    | `/admin/media/roles/:key`             | `setting.edit`       | Edit a role; new widths apply to files made afterwards                                    |
| `POST`   | `/admin/media/presign`                | `attachment.create`  | Start an upload: policy check, then a presigned PUT for the private original              |
| `POST`   | `/admin/media/:assetId/finalize`      | `attachment.create`  | The upload finished; queue processing                                                     |
| `GET`    | `/admin/media/:assetId/status`        | `attachment.index`   | Processing state of an upload                                                             |
| `GET`    | `/admin/media/:assetId`               | `attachment.index`   | One library item                                                                          |
| `PATCH`  | `/admin/media/:assetId`               | `attachment.edit`    | Edit slug, alt, title and caption; a new slug queues a reprocess                          |
| `POST`   | `/admin/media/:assetId/reprocess`     | `attachment.edit`    | Regenerate every role from the retained original                                          |
| `DELETE` | `/admin/media/:assetId`               | `attachment.destroy` | Soft-delete an unused image; GC removes files after 30 days                               |
| `GET`    | `/admin/reviews`                      | `review.index`       | Reviews with photo previews (signed while private)                                        |
| `POST`   | `/admin/reviews/:reviewId/moderation` | `review.edit`        | Approve or reject a review and its photos                                                 |

## Admin Media page routes

The Media page works as a file manager. Every route here is under `/admin/media/library` and needs an admin session. The sharing routes sit beside them.

Rules the routes apply:

- **Trash.** Items stay 30 days, then the worker's nightly `trash-purge` job deletes them for good. An image the website uses cannot go to Trash, and a folder holding one stays with everything in it. The Media page asks `/trash/check` first whenever a folder or a used image is chosen, and lists them before anything moves.
- **Plain-file uploads.** Photos (image types other than camera RAW) are refused with `photo_needs_profiles` until image profiles exist; every other file uploads private, named in its folder with “(1)” when the name is taken. The duplicate check takes files without a SHA-256 (too big to hash in a browser) and checks their names only.
- **Big uploads.** Files from 100 MB go in 16 MB parts; finalize and cancel take the upload id to join or drop the parts. Only the admin's own unfinished upload takes parts. Uploads still unfinished a day after they started are removed each night (the worker's `upload-sweep`).
- **Preview and Download.** The address points at the original in Spaces and works for five minutes. Download saves it under its Media name, adding the stored file's extension when the name has none; Preview lets the browser show what it can. Nothing is stored, so the storage check is not asked.
- **Share links.** A link lasts 1 hour, 1 day, 7 days, 30 days, until a date, or never. It opens for anyone or for signed-in admins only, and may have a password (anyone links only). Codes are 22 random characters, stored only as a SHA-256 hash. A link stops for good when it is stopped by hand or when its file goes to Trash; restoring the file does not restart it.
- **Public files.** Only plain files are made public or private here. A public file has a permanent address, so links are made only for private files. Making a file private queues a CDN purge.
- **Storage.** The plan is 250 GiB, counted in GiB like the bill. Running work holds its bytes for one hour or until it finishes, so two uploads near the limit cannot both pass. Past the plan, a super admin (a holder of the system Administrator role) is asked once per operation; other admins are refused unless a super admin allowed them, and then they are asked too.

| Method   | Route                                                | Access               | Purpose                                                                                                         |
| -------- | ---------------------------------------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------- |
| `POST`   | `/admin/media/library/zips/plan`                     | `attachment.index`   | What a.zip of these would hold, for the storage check                                                           |
| `POST`   | `/admin/media/library/zips`                          | `attachment.index`   | Start a.zip: the worker writes it, kept 24 hours                                                                |
| `GET`    | `/admin/media/library/zips`                          | `attachment.index`   | Your own.zip files of the last day, newest first                                                                |
| `GET`    | `/admin/media/library/zips/:id`                      | `attachment.index`   | One of your.zip files, with its real progress                                                                   |
| `POST`   | `/admin/media/library/zips/:id/cancel`               | `attachment.index`   | Stop a.zip being made; nothing is kept                                                                          |
| `GET`    | `/admin/media/library/zips/:id/link`                 | `attachment.index`   | A five-minute link that saves the ready.zip                                                                     |
| `GET`    | `/admin/media/library`                               | `attachment.index`   | A folder, a search, a category, Recent, Favourites or Trash                                                     |
| `GET`    | `/admin/media/library/tree`                          | `attachment.index`   | Every folder not in Trash, for the folder tree                                                                  |
| `GET`    | `/admin/media/library/activity`                      | `attachment.index`   | Who did what on the Media page, newest first                                                                    |
| `GET`    | `/admin/media/library/files/:id/details`             | `attachment.index`   | One file: its facts, where it is used, its versions with their files, and per-photo pictures                    |
| `POST`   | `/admin/media/library/files/:id/versions`            | `attachment.edit`    | Reprocess one photo: add versions (a profile and a fill each); made from the original, never twice              |
| `GET`    | `/admin/media/library/files/:id/cut-source`          | `product.edit`       | What the swatch cut pop-up draws: the photo, its size, and the square of a cut already used                     |
| `POST`   | `/admin/media/library/files/:id/cuts`                | `product.edit`       | Save cut: a swatch picture made from a square of this photo; the photo itself never changes                     |
| `DELETE` | `/admin/media/library/files/:id/versions/:versionId` | `attachment.edit`    | Remove a version the website does not show, with its files; never the last one                                  |
| `POST`   | `/admin/media/library/files/:id/replace`             | `attachment.edit`    | Replace a photo: the new one is checked against every version, then uploads beside the old one                  |
| `POST`   | `/admin/media/library/files/:id/replace/finish`      | `attachment.edit`    | The new photo is uploaded: its versions are remade, then it takes the old one’s place everywhere                |
| `GET`    | `/admin/media/library/files/:id/replace`             | `attachment.index`   | Where a Replace has got, for its three steps                                                                    |
| `PUT`    | `/admin/media/library/files/:id/focal`               | `attachment.edit`    | Set the point every crop keeps; the photo’s Crop versions are remade around it                                  |
| `DELETE` | `/admin/media/library/files/:id/replace`             | `attachment.edit`    | Stop a Replace still uploading, or clear one that failed; the new photo’s bytes go                              |
| `POST`   | `/admin/media/library/versions`                      | `attachment.edit`    | Add the same versions to many photos; a fill is “As is” where the photo already fits                            |
| `POST`   | `/admin/media/library/versions/status`               | `attachment.index`   | How many of these photos still have versions being made, for the tray                                           |
| `POST`   | `/admin/media/library/folders`                       | `attachment.create`  | A new folder; a taken name gets “(1)”                                                                           |
| `PATCH`  | `/admin/media/library/folders/:id`                   | `attachment.edit`    | Rename a folder; file addresses never change                                                                    |
| `PATCH`  | `/admin/media/library/files/:id`                     | `attachment.edit`    | Rename a file; its extension and website address stay                                                           |
| `POST`   | `/admin/media/library/move`                          | `attachment.edit`    | Move files and folders; never a folder into itself                                                              |
| `POST`   | `/admin/media/library/trash`                         | `attachment.destroy` | Move to Trash; images the website uses stay, and are named with where they are used                             |
| `POST`   | `/admin/media/library/trash/check`                   | `attachment.destroy` | Before Trash: the chosen images, folders included, that the website uses (nothing moves)                        |
| `POST`   | `/admin/media/library/restore`                       | `attachment.edit`    | Restore from Trash to the old folder, or to My files                                                            |
| `GET`    | `/admin/media/library/clean-up`                      | `attachment.index`   | Clean up: files not used for 90 days, the largest, the same file twice; never used or backups                   |
| `GET`    | `/admin/media/library/email-pictures`                | `attachment.index`   | Clean up › Email pictures: email pictures whose photo was deleted or replaced, kept for good                    |
| `POST`   | `/admin/media/library/email-pictures/delete`         | `attachment.destroy` | Delete chosen email pictures for good, after the warning that old order emails lose them                        |
| `POST`   | `/admin/media/library/delete-forever`                | `attachment.destroy` | Delete for good what is in Trash (audited)                                                                      |
| `POST`   | `/admin/media/library/undo/:undoId`                  | `attachment.edit`    | Undo your last move, rename or Trash, once                                                                      |
| `PUT`    | `/admin/media/library/favourites`                    | `attachment.edit`    | Star or unstar a folder or a file for yourself                                                                  |
| `POST`   | `/admin/media/library/files/presign`                 | `attachment.create`  | Start an upload: a plain file, or a photo with the versions to make; named in its folder, held against the plan |
| `POST`   | `/admin/media/library/files/:id/cancel`              | `attachment.create`  | Drop your own unfinished upload: its record, any stored bytes and its hold                                      |
| `GET`    | `/admin/media/library/files/:id/address`             | `attachment.index`   | Preview or Download: the original from Spaces for five minutes, under its own name                              |
| `POST`   | `/admin/media/library/files/:id/finalize`            | `attachment.create`  | The plain file is uploaded: it is ready                                                                         |
| `POST`   | `/admin/media/library/files/:id/multipart`           | `attachment.create`  | Start a big upload in parts                                                                                     |
| `POST`   | `/admin/media/library/files/:id/parts`               | `attachment.create`  | Signed addresses for the next parts of a big upload                                                             |
| `GET`    | `/admin/media/library/files/:id/parts`               | `attachment.create`  | The parts of a big upload already in Spaces                                                                     |
| `PUT`    | `/admin/media/library/files/:id/visibility`          | `attachment.edit`    | Public gives a plain file a permanent address; private takes it away                                            |
| `POST`   | `/admin/media/library/duplicates`                    | `attachment.create`  | Before an upload: the same bytes in Media, or the same name                                                     |
| `GET`    | `/admin/media/library/files/:id/links`               | `attachment.index`   | A file’s share links and its public address                                                                     |
| `POST`   | `/admin/media/library/files/:id/links`               | `attachment.share`   | Make a link: 1 hour to never, anyone or admins only, optional password; the code shows once                     |
| `PATCH`  | `/admin/media/library/links/:linkId`                 | `attachment.share`   | Stop a link for good, or give it a new end                                                                      |
| `GET`    | `/admin/media/library/storage`                       | `attachment.index`   | The storage bar and its details                                                                                 |
| `GET`    | `/admin/media/library/nightly-check`                 | `attachment.index`   | The nightly Spaces check: used photos with files gone, and files no record knows                                |
| `POST`   | `/admin/media/library/storage/check`                 | `attachment.create`  | Before an operation that adds stored data: go (and hold the bytes), ask, or refuse                              |
| `DELETE` | `/admin/media/library/storage/holds/:holdId`         | `attachment.create`  | End your own storage hold early                                                                                 |
| `PUT`    | `/admin/media/library/storage/settings`              | `attachment.edit`    | Super admins only: whether other admins may use on-demand storage                                               |

## Admin legal pages routes

| Method  | Route                | Access       | Purpose                                                                                            |
| ------- | -------------------- | ------------ | -------------------------------------------------------------------------------------------------- |
| `GET`   | `/admin/pages`       | `page.index` | The four legal pages with what each language still misses                                          |
| `GET`   | `/admin/pages/:slug` | `page.index` | One legal page for its form                                                                        |
| `PATCH` | `/admin/pages/:slug` | `page.edit`  | Save a legal page: Title and Content in every shop language; content cleaned; earlier version kept |

## Admin Page Builder routes

The guard on most builder routes asks for `theme_option.index`; a few ask for `theme_option.edit` or `page_builder.go_live`. Saving a draft, adding layouts and blocks and similar changes then check in the service that the caller may draft that page: `theme_option.edit` covers every page, and `page_builder.draft_<page type>` covers one page. Going live, scheduling and putting back need `page_builder.go_live` for every page, or `page_builder.go_live_<page type>` for one. The two `/storefront/preview` routes serve the shop's server and are public.

| Method   | Route                                                 | Access                                    | Purpose                                                                                               |
| -------- | ----------------------------------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `GET`    | `/admin/page-builder/pages`                           | `theme_option.index`                      | The pages the builder arranges, with what shows now                                                   |
| `GET`    | `/admin/page-builder/pages/:type`                     | `theme_option.index`                      | One page: its schedule and layouts with their status                                                  |
| `PUT`    | `/admin/page-builder/pages/:type/settings`            | `theme_option.index`                      | A page's own settings: search title, description, main heading, share picture                         |
| `GET`    | `/admin/page-builder/coming-up`                       | `theme_option.index`                      | Every scheduled switch still ahead, on every page                                                     |
| `POST`   | `/admin/page-builder/pages/:type/layouts`             | `theme_option.index`                      | New layout: blank or a copy of another                                                                |
| `GET`    | `/admin/page-builder/layouts/:id`                     | `theme_option.index`                      | A layout open in the builder, with what holds its Go Live                                             |
| `POST`   | `/admin/page-builder/layouts/:id/lock`                | `theme_option.index`                      | Take or keep the editing lock (a heartbeat every 30 s; free after 2 minutes without one)              |
| `DELETE` | `/admin/page-builder/layouts/:id/lock`                | `theme_option.index`                      | Free the editing lock held by the asking admin                                                        |
| `PUT`    | `/admin/page-builder/layouts/:id/draft`               | `theme_option.index`                      | Save the draft; refused (409 layout_moved_on) over a newer revision                                   |
| `GET`    | `/admin/page-builder/words-map`                       | `theme_option.index`                      | How words read over each spot of a picture's computer and phone versions, per colour choice           |
| `PATCH`  | `/admin/page-builder/layouts/:id`                     | `theme_option.index`                      | Rename a layout (the name is seen by admins only)                                                     |
| `GET`    | `/admin/page-builder/layouts/:id/go-live`             | `theme_option.index`                      | What Go Live would change, its checks and speed budget, and who may go live                           |
| `POST`   | `/admin/page-builder/layouts/:id/go-live`             | `theme_option.index`                      | Go live now, at a time, or by itself once pictures are ready; 400 go_live_refused lists what holds it |
| `GET`    | `/admin/page-builder/layouts/:id/history`             | `theme_option.index`                      | A layout's saved revisions, newest first                                                              |
| `POST`   | `/admin/page-builder/layouts/:id/bring-back`          | `theme_option.index`                      | A saved revision becomes the draft again                                                              |
| `POST`   | `/admin/page-builder/layouts/:id/review-request`      | `theme_option.index`                      | Ask the business owner and super admins to review a draft                                             |
| `DELETE` | `/admin/page-builder/layouts/:id/review-request`      | `theme_option.index`                      | Close a review without going live                                                                     |
| `POST`   | `/admin/page-builder/pages/:type/cancel-switch`       | `theme_option.index`                      | Take a switch still to come off the schedule                                                          |
| `DELETE` | `/admin/page-builder/pages/:type/waiting/:layoutId`   | `theme_option.index`                      | Take off a Go Live waiting for pictures                                                               |
| `POST`   | `/admin/page-builder/pages/:type/put-back`            | `theme_option.index`                      | Bring back the layout that showed before                                                              |
| `PUT`    | `/admin/page-builder/pages/:type/safe-mode`           | `page_builder.go_live`                    | Put a page on the shop's fixed code, or back on its layouts; super admins only                        |
| `GET`    | `/admin/page-builder/layouts/:id/export`              | `theme_option.index`                      | A layout as a file for another environment                                                            |
| `POST`   | `/admin/page-builder/pages/:type/import`              | `theme_option.index`                      | A layout file from another environment becomes a new layout of this page                              |
| `GET`    | `/admin/page-builder/pages/:type/sales`               | `theme_option.index`, `dashboard.revenue` | Paid orders while each layout showed                                                                  |
| `GET`    | `/admin/page-builder/alerts`                          | `theme_option.index`                      | The bell's Page Builder lines: reviews asked, nightly check                                           |
| `GET`    | `/admin/page-builder/blocks`                          | `theme_option.index`                      | Saved blocks, with how many layouts link each                                                         |
| `POST`   | `/admin/page-builder/blocks`                          | `theme_option.edit`                       | Save a section as a block                                                                             |
| `PUT`    | `/admin/page-builder/blocks/:id`                      | `theme_option.edit`                       | Change a block; linked layouts take it at their next Go Live                                          |
| `DELETE` | `/admin/page-builder/blocks/:id`                      | `theme_option.edit`                       | Delete a block no layout links (409 block_in_use)                                                     |
| `POST`   | `/admin/page-builder/layouts/:id/preview-code`        | `theme_option.index`                      | A code for /__preview, used once within a minute                                                      |
| `POST`   | `/admin/page-builder/bundles/:productId/preview-code` | `product.edit`                            | A code for the bundle builder's shop preview, used once within a minute                               |
| `POST`   | `/storefront/preview/exchange`                        | Public                                    | Swap a one-time preview code for a session                                                            |
| `GET`    | `/storefront/preview/layout`                          | Public                                    | A draft as the shop draws it, for a preview session                                                   |
| `GET`    | `/storefront/pages/:type/layout`                      | Public                                    | A page's live layout for one language, cached until its next change and at most a minute              |

## Admin blog routes

| Method   | Route                           | Access             | Purpose                                                |
| -------- | ------------------------------- | ------------------ | ------------------------------------------------------ |
| `GET`    | `/admin/blog/posts`             | `blog.index`       | Every post, any status                                 |
| `GET`    | `/admin/blog/posts/:id`         | `blog.index`       | One post with every language, for the form             |
| `POST`   | `/admin/blog/posts`             | `blog.create`      | Add a post; it starts as a draft                       |
| `POST`   | `/admin/blog/posts/:id/go-live` | `blog.edit`        | Publish a post, or list what stops it                  |
| `POST`   | `/admin/blog/posts/:id/status`  | `blog.edit`        | The list's switch: Go Live, or take the post down      |
| `POST`   | `/admin/blog/posts/:id`         | `blog.edit`        | Save the post form                                     |
| `DELETE` | `/admin/blog/posts/:id`         | `blog.destroy`     | Delete a post; a published one leaves its address gone |
| `GET`    | `/admin/blog/categories`        | `category.index`   | Every blog category                                    |
| `POST`   | `/admin/blog/categories`        | `category.create`  | Add a blog category                                    |
| `POST`   | `/admin/blog/categories/:id`    | `category.edit`    | Save a blog category                                   |
| `DELETE` | `/admin/blog/categories/:id`    | `category.destroy` | Delete a blog category and take it off every post      |
| `GET`    | `/admin/blog/tags`              | `tag.index`        | Every blog tag                                         |
| `POST`   | `/admin/blog/tags`              | `tag.create`       | Add a blog tag                                         |
| `POST`   | `/admin/blog/tags/:id`          | `tag.edit`         | Save a blog tag                                        |
| `DELETE` | `/admin/blog/tags/:id`          | `tag.destroy`      | Delete a blog tag and take it off every post           |

## Admin event routes

| Method   | Route                                         | Access                                            | Purpose                                                   |
| -------- | --------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------- |
| `POST`   | `/admin/events/sale-products`                 | `event.index`, `product.index`                    | Put products on sale from the product list                |
| `GET`    | `/admin/events`                               | `event.index` or `payroll.edit` or `payroll.post` | Every event, any state                                    |
| `GET`    | `/admin/events/category-products/:categoryId` | `event.index`                                     | A category’s products and SKU prices                      |
| `GET`    | `/admin/events/tag-products/:tagId`           | `event.index`                                     | The products with a tag and their SKU prices              |
| `GET`    | `/admin/events/:id`                           | `event.index`                                     | One event for the form                                    |
| `GET`    | `/admin/events/:id/review`                    | `event.index`                                     | Items, final prices, what stops Publish, and the reach    |
| `POST`   | `/admin/events`                               | `event.create`                                    | Add a launch or a sale; it starts as a draft              |
| `POST`   | `/admin/events/:id/publish`                   | `event.publish`                                   | Arm the event and send its message, or list what stops it |
| `POST`   | `/admin/events/:id/unpublish`                 | `event.publish`                                   | Back to draft before the start                            |
| `POST`   | `/admin/events/:id/cancel`                    | `event.cancel`                                    | Cancel for good; a running sale’s prices go back at once  |
| `POST`   | `/admin/events/:id/end-now`                   | `event.cancel`                                    | End a running sale now and keep its record                |
| `POST`   | `/admin/events/:id/preview`                   | `event.index`                                     | A 30-minute link that opens the event popup on the shop   |
| `POST`   | `/admin/events/:id/test-message`              | `event.edit`                                      | Send the message to the signed-in admin                   |
| `POST`   | `/admin/events/:id`                           | `event.edit`                                      | Save the event form                                       |
| `DELETE` | `/admin/events/:id`                           | `event.destroy`                                   | Delete a draft                                            |

## Admin store routes

| Method   | Route                               | Access          | Purpose                                              |
| -------- | ----------------------------------- | --------------- | ---------------------------------------------------- |
| `GET`    | `/admin/store-locations`            | `setting.index` | Every store in display order, active or not          |
| `GET`    | `/admin/store-locations/:id`        | `setting.index` | One store with every language, for the form          |
| `POST`   | `/admin/store-locations`            | `setting.edit`  | Add a store; it goes last in the order               |
| `POST`   | `/admin/store-locations/order`      | `setting.edit`  | Save the order dragged in the list                   |
| `POST`   | `/admin/store-locations/:id/active` | `setting.edit`  | The list's switch: show or hide on Contact Us        |
| `POST`   | `/admin/store-locations/:id`        | `setting.edit`  | Save the store form                                  |
| `DELETE` | `/admin/store-locations/:id`        | `setting.edit`  | Delete a store; its photos stay in the media library |

## Admin location routes

| Method | Route                            | Access                                                                    | Purpose                                                                                                             |
| ------ | -------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/admin/locations`               | `setting.index` or `accounts.index` or `payroll.index` or `cash.settings` | Locations with their kinds, GSTIN and people (staff see only theirs)                                                |
| `GET`  | `/admin/locations/:id/page`      | `setting.index`                                                           | A location's page: its figures, people, open orders and transfers                                                   |
| `GET`  | `/admin/locations/:id/stock`     | `setting.index`                                                           | The items held at a location, with their cost                                                                       |
| `POST` | `/admin/locations`               | `location.edit`                                                           | Add a warehouse, store or office, with the bank accounts ticked                                                     |
| `PUT`  | `/admin/locations/:id`           | `location.edit`                                                           | Save a location over the copy read, with the bank accounts turned                                                   |
| `POST` | `/admin/locations/:id/active`    | `location.edit`                                                           | Switch a location off or on (never deleted once used)                                                               |
| `GET`  | `/admin/locations/users/:userId` | `setting.index`                                                           | Where an admin user works                                                                                           |
| `PUT`  | `/admin/locations/users/:userId` | `location.edit`                                                           | Set where an admin user works and where they can only look, their home, and "every location" (grant rules; audited) |
| `GET`  | `/admin/me/location`             | Admin session                                                             | The location chip: current location, choices, may switch, may see all                                               |
| `PUT`  | `/admin/me/location`             | Admin session                                                             | Move the chip to one location, or all (null) when allowed                                                           |

## Admin shipping routes

Every write names the revision it started from; a stale write answers `409` with who changed it and when. Pre-made rule sets answer `403` to a save, an activation or a delete.

| Method   | Route                                    | Access             | Purpose                                                                               |
| -------- | ---------------------------------------- | ------------------ | ------------------------------------------------------------------------------------- |
| `GET`    | `/admin/shipping/overview`               | `shipping.index`   | Zone settings, rule sets, exception count and the checks                              |
| `POST`   | `/admin/shipping/settings`               | `shipping.edit`    | Save how each zone is priced and the path for orders sent abroad                      |
| `GET`    | `/admin/shipping/rule-sets`              | `shipping.index`   | Every rule set, pre-made and own, with where each is used                             |
| `POST`   | `/admin/shipping/rule-sets`              | `shipping.create`  | Start a rule set: blank, or a copy of another                                         |
| `POST`   | `/admin/shipping/try`                    | `shipping.index`   | Price rule blocks on real products without saving anything                            |
| `POST`   | `/admin/shipping/try-cart`               | `shipping.index`   | Price a cart with the live settings, exceptions and active versions (the cart tester) |
| `GET`    | `/admin/shipping/category-usage/:id`     | `shipping.index`   | How many products use a category’s charges, and how many set their own                |
| `GET`    | `/admin/shipping/rule-sets/:id`          | `shipping.index`   | One rule set with its versions, where it is used and its checks                       |
| `POST`   | `/admin/shipping/rule-sets/:id`          | `shipping.edit`    | Save the working copy; the active version keeps pricing checkout                      |
| `POST`   | `/admin/shipping/rule-sets/:id/activate` | `shipping.edit`    | Make the saved working copy the new active version                                    |
| `DELETE` | `/admin/shipping/rule-sets/:id`          | `shipping.destroy` | Delete an own rule set that is not used anywhere                                      |
| `GET`    | `/admin/shipping/exceptions`             | `shipping.index`   | Category and product exceptions, per zone                                             |
| `POST`   | `/admin/shipping/exceptions`             | `shipping.create`  | Add a category or product exception                                                   |
| `POST`   | `/admin/shipping/exceptions/:id`         | `shipping.edit`    | Change an exception                                                                   |
| `DELETE` | `/admin/shipping/exceptions/:id`         | `shipping.destroy` | Remove an exception; the site-wide choice applies again                               |

## Admin mailbox and inbox routes

Every `/admin/mailboxes` route except the callback also needs a super admin (the system Administrator role). The Gmail token stays on the server. `mailbox.use` opens only the mailboxes whose access list names the operator, and each route also checks the named per-mailbox right. Deleting for good acts only on what Gmail says is in the Bin at that moment.

| Method   | Route                                                                   | Access           | Purpose                                                                                           |
| -------- | ----------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------- |
| `GET`    | `/admin/inbox/:mailboxId/settings`                                      | `mailbox.use`    | A mailbox's filters, vacation reply and signature                                                 |
| `POST`   | `/admin/inbox/:mailboxId/settings/filters`                              | `mailbox.use`    | Add a Gmail filter, or replace one (no forwarding)                                                |
| `DELETE` | `/admin/inbox/:mailboxId/settings/filters/:filterId`                    | `mailbox.use`    | Delete a Gmail filter that does not forward                                                       |
| `PUT`    | `/admin/inbox/:mailboxId/settings/vacation`                             | `mailbox.use`    | Turn the mailbox's vacation reply on, off or change it                                            |
| `PUT`    | `/admin/inbox/:mailboxId/settings/signature`                            | `mailbox.use`    | Change the mailbox's main address signature                                                       |
| `GET`    | `/admin/inbox`                                                          | `mailbox.use`    | The mailboxes I may open, with unread counts                                                      |
| `GET`    | `/admin/inbox/all/threads`                                              | `mailbox.use`    | The newest conversations of every mailbox I may read, each naming its mailbox                     |
| `GET`    | `/admin/inbox/:mailboxId/threads`                                       | `mailbox.use`    | One folder of a mailbox, a page at a time                                                         |
| `GET`    | `/admin/inbox/:mailboxId/threads/:threadId`                             | `mailbox.use`    | A whole conversation, cleaned for display                                                         |
| `GET`    | `/admin/inbox/:mailboxId/messages/:messageId/attachments/:attachmentId` | `mailbox.use`    | One attachment, always as a download                                                              |
| `POST`   | `/admin/inbox/:mailboxId/send`                                          | `mailbox.use`    | Reply, forward or write; it waits 10 seconds in Drafts so it can be undone                        |
| `GET`    | `/admin/inbox/:mailboxId/outbox/:outboxId`                              | `mailbox.use`    | Whether a message I sent has gone yet                                                             |
| `POST`   | `/admin/inbox/:mailboxId/outbox/:outboxId/cancel`                       | `mailbox.use`    | Undo Send: keep the message in Drafts instead                                                     |
| `GET`    | `/admin/inbox/:mailboxId/saved-replies`                                 | `mailbox.use`    | This mailbox's shared saved replies, then my own                                                  |
| `POST`   | `/admin/inbox/:mailboxId/saved-replies`                                 | `mailbox.use`    | Add a shared (Settings right) or personal saved reply                                             |
| `PATCH`  | `/admin/inbox/:mailboxId/saved-replies/:replyId`                        | `mailbox.use`    | Change a saved reply I may edit                                                                   |
| `DELETE` | `/admin/inbox/:mailboxId/saved-replies/:replyId`                        | `mailbox.use`    | Delete a saved reply I may edit                                                                   |
| `GET`    | `/admin/inbox/:mailboxId/drafts`                                        | `mailbox.use`    | The mailbox's Gmail drafts, newest first                                                          |
| `GET`    | `/admin/inbox/:mailboxId/drafts/:draftId`                               | `mailbox.use`    | One draft, to carry on writing it                                                                 |
| `POST`   | `/admin/inbox/:mailboxId/drafts`                                        | `mailbox.use`    | Save the compose box to Gmail as a new draft                                                      |
| `PUT`    | `/admin/inbox/:mailboxId/drafts/:draftId`                               | `mailbox.use`    | Save the compose box over its Gmail draft                                                         |
| `DELETE` | `/admin/inbox/:mailboxId/drafts/:draftId`                               | `mailbox.use`    | Discard a draft (deletes it in Gmail)                                                             |
| `POST`   | `/admin/inbox/:mailboxId/threads/:threadId/modify`                      | `mailbox.use`    | Mark read or unread, archive, move, spam, star, important, label, Bin or restore one conversation |
| `POST`   | `/admin/inbox/:mailboxId/messages/read`                                 | `mailbox.use`    | Mark exactly these messages read or unread, nothing else in their conversations                   |
| `GET`    | `/admin/inbox/:mailboxId/labels`                                        | `mailbox.use`    | The mailbox's own Gmail labels and categories                                                     |
| `POST`   | `/admin/inbox/:mailboxId/labels`                                        | `mailbox.use`    | Create a Gmail label (Labels right)                                                               |
| `PATCH`  | `/admin/inbox/:mailboxId/labels/:labelId`                               | `mailbox.use`    | Rename a Gmail label (Labels right)                                                               |
| `DELETE` | `/admin/inbox/:mailboxId/labels/:labelId`                               | `mailbox.use`    | Delete a Gmail label; its conversations keep their mail (Labels right)                            |
| `POST`   | `/admin/inbox/:mailboxId/bulk`                                          | `mailbox.use`    | One action on chosen or matching conversations, each reported done or failed                      |
| `GET`    | `/admin/inbox/:mailboxId/bin`                                           | `mailbox.use`    | What Empty Bin would delete, counted by Gmail now                                                 |
| `POST`   | `/admin/inbox/:mailboxId/bin/empty`                                     | `mailbox.use`    | Delete everything in the Bin for good (Delete forever right)                                      |
| `GET`    | `/admin/mailboxes`                                                      | `mailbox.manage` | Connected mailboxes, how many may read or send, and the Contact Us mailbox                        |
| `POST`   | `/admin/mailboxes/connect`                                              | `mailbox.manage` | Google's sign-in address for connecting a mailbox                                                 |
| `GET`    | `/admin/mailboxes/oauth/callback`                                       | Public           | Google's answer; returns to the admin's Mailboxes tab                                             |
| `GET`    | `/admin/mailboxes/people`                                               | `mailbox.manage` | Admin users to add to an access list, searched by name, email or username                         |
| `PUT`    | `/admin/mailboxes/contact-target`                                       | `mailbox.manage` | Where Contact Us messages go                                                                      |
| `GET`    | `/admin/mailboxes/:id/access`                                           | `mailbox.manage` | Who may use one mailbox, with their rights and names                                              |
| `PUT`    | `/admin/mailboxes/:id/access`                                           | `mailbox.manage` | Replace one mailbox's access list                                                                 |
| `POST`   | `/admin/mailboxes/:id/refresh`                                          | `mailbox.manage` | Re-read the mailbox's send-as addresses from Gmail                                                |
| `POST`   | `/admin/mailboxes/:id/disconnect`                                       | `mailbox.manage` | Stop the mailbox here, then withdraw access at Google                                             |
| `POST`   | `/admin/mailboxes/:id/withdraw-again`                                   | `mailbox.manage` | Ask Google again to withdraw a disconnected mailbox's access                                      |

## Admin purchases and stock routes

Suppliers, purchase orders, purchase entries, purchase returns, stock, counts, opening stock, reports and the two settings pages (Purchases and stock, Shop details). Cost and value fields are left out of every answer for an operator without `stock.cost`. The rules behind each route are in [Purchases and stock](/admin/purchases-and-stock).

The bell's two routes need only an admin session: each operator reads and clears their own lines. A save from Shop details reaches the server with `setting.index` so that a refusal for lacking `shop_details.edit` is written to the audit log.

| Method   | Route                                                      | Access                                                                                                                                                               | Purpose                                                                                               |
| -------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `GET`    | `/admin/stock-counts/again`                                | `stock_count.count`                                                                                                                                                  | Items to count again: goods that came before a count that did not see them, billed after it           |
| `GET`    | `/admin/purchases/items/search`                            | `purchase.index`                                                                                                                                                     | Find by SKU, name, barcode or the supplier's own code                                                 |
| `GET`    | `/admin/purchases/items/by-variants`                       | `purchase.index`                                                                                                                                                     | Item details for lines that arrive as variant ids (receiving an order)                                |
| `GET`    | `/admin/purchases/items/products/:productId/variants`      | `purchase.index`                                                                                                                                                     | Every colour or size of a product, for the variant grid                                               |
| `POST`   | `/admin/purchases/items/import`                            | `purchase.create`                                                                                                                                                    | Match a supplier spreadsheet's rows; only clean rows are ready                                        |
| `GET`    | `/admin/purchases/items/draft-product-defaults`            | `purchase.create`, `product.create`                                                                                                                                  | Next SKU, HSN and returnability a draft product would get                                             |
| `POST`   | `/admin/purchases/items/draft-product`                     | `purchase.create`, `product.create`, `product.price`                                                                                                                 | Make a draft product for a new design on the bill                                                     |
| `GET`    | `/admin/purchases/places`                                  | `purchase.index` or `purchase.create` or `purchase_order.index` or `purchase_order.create` or `purchase_return.index` or `purchase_return.create` or `setting.index` | Deliver to, Received at and Sent from: the reader’s locations that hold stock                         |
| `GET`    | `/admin/purchases/entries`                                 | `purchase.index`                                                                                                                                                     | Entries with stock and payment status, and the tiles                                                  |
| `GET`    | `/admin/purchases/entries/differences`                     | `purchase.index`                                                                                                                                                     | Posted bill lines whose HSN or GST rate differs from our product, with the reason                     |
| `GET`    | `/admin/purchases/entries/two-places`                      | `purchase.create`                                                                                                                                                    | Where a bill of these days would go: its day in the books and the return its GST credit is claimed in |
| `GET`    | `/admin/purchases/entries/:id`                             | `purchase.index`                                                                                                                                                     | One entry; cost and margin only with stock.cost                                                       |
| `POST`   | `/admin/purchases/entries`                                 | `purchase.create`                                                                                                                                                    | Save a new draft; the same bill twice is refused                                                      |
| `PUT`    | `/admin/purchases/entries/:id`                             | `purchase.create`                                                                                                                                                    | Save a draft; a stale copy is refused with who changed it                                             |
| `DELETE` | `/admin/purchases/entries/:id`                             | `purchase.create`                                                                                                                                                    | Delete a draft (a posted entry is voided instead)                                                     |
| `POST`   | `/admin/purchases/entries/:id/goods-check`                 | `purchase.check`                                                                                                                                                     | Good, damaged and missing per line                                                                    |
| `GET`    | `/admin/purchases/entries/:id/post-preview`                | `purchase.post`                                                                                                                                                      | What posting will change, and the warnings to accept                                                  |
| `POST`   | `/admin/purchases/entries/:id/post`                        | `purchase.post`                                                                                                                                                      | Post to stock; the same request key never posts twice                                                 |
| `POST`   | `/admin/purchases/entries/:id/void`                        | `purchase.void`                                                                                                                                                      | Void while nothing from it has moved on                                                               |
| `GET`    | `/admin/purchases/entries/:id/payments`                    | `purchase.index`                                                                                                                                                     | Payments recorded against the entry                                                                   |
| `POST`   | `/admin/purchases/entries/:id/payments`                    | `purchase.payment`                                                                                                                                                   | Record a full or part payment                                                                         |
| `POST`   | `/admin/purchases/entries/:id/payments/:paymentId/reverse` | `purchase.payment`                                                                                                                                                   | Reverse a payment with a reason                                                                       |
| `GET`    | `/admin/purchases/entries/:id/activity`                    | `purchase.index`                                                                                                                                                     | The audit trail in sentences                                                                          |
| `GET`    | `/admin/purchase-orders`                                   | `purchase_order.index`                                                                                                                                               | Orders with late badges and filter counts                                                             |
| `GET`    | `/admin/purchase-orders/items/search`                      | `purchase_order.create`                                                                                                                                              | Find by SKU, name, barcode or the supplier's own code                                                 |
| `GET`    | `/admin/purchase-orders/:id`                               | `purchase_order.index`                                                                                                                                               | One order: ordered, received and still to come                                                        |
| `GET`    | `/admin/purchase-orders/:id/activity`                      | `purchase_order.index`                                                                                                                                               | The audit trail in sentences                                                                          |
| `GET`    | `/admin/purchase-orders/:id/receive-draft`                 | `purchase.create`                                                                                                                                                    | A purchase entry filled with what is still to come                                                    |
| `GET`    | `/admin/purchase-orders/:id/pdf`                           | `purchase_order.index`                                                                                                                                               | The order as a PDF (vendor invoice template)                                                          |
| `POST`   | `/admin/purchase-orders`                                   | `purchase_order.create`                                                                                                                                              | A new draft order with its number                                                                     |
| `PUT`    | `/admin/purchase-orders/:id`                               | `purchase_order.create`                                                                                                                                              | Change a draft order                                                                                  |
| `DELETE` | `/admin/purchase-orders/:id`                               | `purchase_order.create`                                                                                                                                              | Delete a draft order                                                                                  |
| `POST`   | `/admin/purchase-orders/:id/copy`                          | `purchase_order.create`                                                                                                                                              | Copy as a new draft                                                                                   |
| `POST`   | `/admin/purchase-orders/:id/send`                          | `purchase_order.send`                                                                                                                                                | Email with the PDF, or mark sent after a download                                                     |
| `POST`   | `/admin/purchase-orders/:id/close`                         | `purchase_order.cancel`                                                                                                                                              | Close with what is short                                                                              |
| `POST`   | `/admin/purchase-orders/:id/cancel`                        | `purchase_order.cancel`                                                                                                                                              | Cancel before anything is received                                                                    |
| `GET`    | `/admin/purchase-returns/:id/undo`                         | `purchase_return.send`                                                                                                                                               | What cancelling a sent return checks, for a day                                                       |
| `POST`   | `/admin/purchase-returns/:id/undo`                         | `purchase_return.send`                                                                                                                                               | Cancel a sent return with nothing settled: the goods never left, or came back                         |
| `GET`    | `/admin/purchase-returns/:id/write-off`                    | `purchase_return.settle`                                                                                                                                             | What writing off a goods check’s return, or undoing that, changes today                               |
| `POST`   | `/admin/purchase-returns/:id/write-off`                    | `purchase_return.settle`                                                                                                                                             | Write off what the goods check kept out: the supplier will not take it back                           |
| `POST`   | `/admin/purchase-returns/:id/write-off/undo`               | `purchase_return.settle`                                                                                                                                             | Undo the write-off of a goods check’s return                                                          |
| `GET`    | `/admin/purchase-returns`                                  | `purchase_return.index`                                                                                                                                              | Returns and debit notes, drafts made by the goods check included                                      |
| `GET`    | `/admin/purchase-returns/returnable`                       | `purchase_return.index`                                                                                                                                              | Per entry line: received, returned before, free to return and why                                     |
| `GET`    | `/admin/purchase-returns/for-entry/:entryId`               | `purchase_return.index`                                                                                                                                              | A purchase entry's returns (its Returns tab)                                                          |
| `GET`    | `/admin/purchase-returns/:id`                              | `purchase_return.index`                                                                                                                                              | One return                                                                                            |
| `GET`    | `/admin/purchase-returns/:id/activity`                     | `purchase_return.index`                                                                                                                                              | The audit trail in sentences                                                                          |
| `POST`   | `/admin/purchase-returns`                                  | `purchase_return.create`                                                                                                                                             | A return draft from a posted entry; quantities are capped                                             |
| `PUT`    | `/admin/purchase-returns/:id`                              | `purchase_return.create`                                                                                                                                             | Change a draft return                                                                                 |
| `DELETE` | `/admin/purchase-returns/:id`                              | `purchase_return.create`                                                                                                                                             | Delete a draft return                                                                                 |
| `POST`   | `/admin/purchase-returns/:id/send`                         | `purchase_return.send`                                                                                                                                               | Number the debit note, take goods out of stock; never twice                                           |
| `GET`    | `/admin/purchase-returns/:id/credit-note`                  | `purchase_return.settle`                                                                                                                                             | What a supplier credit note already settles: its total, what is left, and each return it covers       |
| `POST`   | `/admin/purchase-returns/:id/settle`                       | `purchase_return.settle`                                                                                                                                             | Credit note, refund, later bill or written off; part settlements stay open                            |
| `GET`    | `/admin/stock-counts/:id/sheet-pdf`                        | `stock_count.count`                                                                                                                                                  | The stock count sheet; a counter on a blind count gets no expected figures                            |
| `GET`    | `/admin/opening-stock/:id/pdf`                             | `stock.opening`                                                                                                                                                      | One opening-stock load; cost only with stock.cost                                                     |
| `GET`    | `/admin/purchases/entries/:id/receipt-pdf`                 | `purchase.index`                                                                                                                                                     | The goods receipt: what was counted, good, damaged, missing                                           |
| `GET`    | `/admin/purchase-returns/:id/debit-note-pdf`               | `purchase_return.index`                                                                                                                                              | The debit note of a sent return                                                                       |
| `GET`    | `/admin/purchase-returns/:id/challan-pdf`                  | `purchase_return.index`                                                                                                                                              | The delivery challan of goods sent back                                                               |
| `POST`   | `/admin/purchases/labels/pdf`                              | `purchase.index`                                                                                                                                                     | Barcode labels on A4 sheets, many items per sheet                                                     |
| `GET`    | `/admin/stock/adjustments/:id`                             | `stock.index`                                                                                                                                                        | A posted stock adjustment and what it changed                                                         |
| `POST`   | `/admin/stock/adjustments/:id/reverse`                     | `stock.approve`                                                                                                                                                      | Super admin: the opposite adjustment and a reversing voucher; the original is marked reversed         |
| `GET`    | `/admin/stock/adjustments/:id/pdf`                         | `stock.index`                                                                                                                                                        | A stock adjustment on its document format                                                             |
| `POST`   | `/admin/stock-counts/:id/reverse`                          | `stock.approve`                                                                                                                                                      | Super admin: every difference a posted count made is turned round; the count stays, marked reversed   |
| `GET`    | `/admin/stock`                                             | `stock.index`                                                                                                                                                        | All stock with tiles; value only with stock.cost                                                      |
| `GET`    | `/admin/stock/places`                                      | `stock.index` or `stock.adjust` or `stock.hold` or `stock.approve` or `stock_count.count` or `stock_count.create` or `setting.index`                                 | The stock screens’ locations: every active one that holds stock, marked where the reader works        |
| `GET`    | `/admin/stock/alerts`                                      | Admin session                                                                                                                                                        | The bell: approvals waiting, my decisions, late orders, bills near the limit                          |
| `POST`   | `/admin/stock/alerts/seen`                                 | Admin session                                                                                                                                                        | Mark decisions on my own requests as seen                                                             |
| `GET`    | `/admin/stock/held`                                        | `stock.index`                                                                                                                                                        | Held pieces by reason, overdue past the reminder                                                      |
| `GET`    | `/admin/stock/items/:variantId`                            | `stock.index`                                                                                                                                                        | Stock history and cost layers of one item                                                             |
| `GET`    | `/admin/stock/items/:variantId/holds`                      | `stock.index`                                                                                                                                                        | Open holds on one item, at one location when named                                                    |
| `POST`   | `/admin/stock/adjustments/preview`                         | `stock.index`                                                                                                                                                        | What a change would do, whether it waits for approval, and why not                                    |
| `POST`   | `/admin/stock/adjustments`                                 | `stock.adjust`                                                                                                                                                       | Write off or add: applies for approvers, else a request                                               |
| `POST`   | `/admin/stock/holds`                                       | `stock.hold`                                                                                                                                                         | Move to held or release; never needs approval                                                         |
| `GET`    | `/admin/stock/approvals`                                   | `stock.approve`                                                                                                                                                      | Write-offs and count differences waiting, approved or rejected                                        |
| `POST`   | `/admin/stock/approvals/:id/approve`                       | `stock.approve`                                                                                                                                                      | Approve; nobody decides their own request                                                             |
| `POST`   | `/admin/stock/approvals/:id/reject`                        | `stock.approve`                                                                                                                                                      | Reject with a reason the requester sees                                                               |
| `GET`    | `/admin/stock-counts`                                      | `stock_count.count`                                                                                                                                                  | Counting, to review, waiting for approval, posted                                                     |
| `GET`    | `/admin/stock-counts/:id`                                  | `stock_count.count`                                                                                                                                                  | One count; a blind count hides expected figures from counters                                         |
| `POST`   | `/admin/stock-counts`                                      | `stock_count.create`                                                                                                                                                 | Start a count; the shop keeps selling                                                                 |
| `POST`   | `/admin/stock-counts/:id/entries`                          | `stock_count.count`                                                                                                                                                  | Counted figures from one phone or screen                                                              |
| `POST`   | `/admin/stock-counts/:id/finish`                           | `stock_count.post`                                                                                                                                                   | Counting done; the count goes to review                                                               |
| `POST`   | `/admin/stock-counts/:id/zero-lines`                       | `stock_count.count`                                                                                                                                                  | None found for the rest: lines with nothing in the books counted as nought, in one logged step        |
| `POST`   | `/admin/stock-counts/:id/recount`                          | `stock_count.post`                                                                                                                                                   | Send differing lines back to the counters                                                             |
| `POST`   | `/admin/stock-counts/:id/post`                             | `stock_count.post`                                                                                                                                                   | Post the differences, or send them for approval                                                       |
| `GET`    | `/admin/opening-stock`                                     | `stock.opening`                                                                                                                                                      | Posted opening-stock loads                                                                            |
| `GET`    | `/admin/opening-stock/books`                               | `stock.opening`, `stock.cost`                                                                                                                                        | Opening stock at cost against Stock in hand in the books the day before they start                    |
| `POST`   | `/admin/opening-stock/check`                               | `stock.opening`                                                                                                                                                      | Ready, cost missing, unknown SKU, already has stock                                                   |
| `POST`   | `/admin/opening-stock`                                     | `stock.opening`                                                                                                                                                      | Post when every row is ready; once per SKU                                                            |
| `GET`    | `/admin/stock-reports/reorder`                             | `stock_report.index`                                                                                                                                                 | What to reorder and from whom                                                                         |
| `POST`   | `/admin/stock-reports/reorder/orders`                      | `stock_report.index`, `purchase_order.create`                                                                                                                        | Ticked lines become one draft order per supplier                                                      |
| `GET`    | `/admin/stock-reports/ageing`                              | `stock_report.index`                                                                                                                                                 | Value in age bands, oldest first                                                                      |
| `GET`    | `/admin/stock-reports/valuation`                           | `stock_report.index`, `stock.cost`                                                                                                                                   | Stock value at cost on any day                                                                        |
| `GET`    | `/admin/stock-reports/purchase-register`                   | `stock_report.index`, `purchase.index`                                                                                                                               | Posted bills for the CA                                                                               |
| `GET`    | `/admin/stock-reports/movements`                           | `stock_report.index`                                                                                                                                                 | Every stock movement, filtered                                                                        |
| `GET`    | `/admin/stock-reports/unpaid-bills`                        | `stock_report.index`, `purchase.index`                                                                                                                               | Unpaid bills, oldest first, near the 180-day rule                                                     |
| `GET`    | `/admin/settings/inventory`                                | `setting.index` or `purchase.index` or `purchase_order.index` or `supplier.index`                                                                                    | Purchases and stock settings                                                                          |
| `POST`   | `/admin/settings/inventory`                                | `setting.edit`                                                                                                                                                       | Save; every change is audited                                                                         |
| `GET`    | `/admin/settings/shop-details`                             | `setting.index` or `supplier.index` or `business.index`                                                                                                              | The shop's name, GSTIN and address on documents                                                       |
| `GET`    | `/admin/settings/shop-details/impact`                      | `company.edit`                                                                                                                                                       | What a new GSTIN changes: State and suppliers                                                         |
| `PUT`    | `/admin/settings/shop-details`                             | `setting.index`                                                                                                                                                      | Save; every change is audited with old and new values                                                 |
| `GET`    | `/admin/suppliers`                                         | `supplier.index`                                                                                                                                                     | Suppliers with what is owed, filters All / Owed money / Inactive                                      |
| `GET`    | `/admin/suppliers/:id/pay-by-law`                          | `supplier.index` or `purchase.index` or `accounts.index`                                                                                                             | The last day the law gives to pay each unpaid bill of a micro or small supplier                       |
| `GET`    | `/admin/suppliers/states`                                  | `supplier.index`                                                                                                                                                     | GST State codes and names, for the supplier form                                                      |
| `GET`    | `/admin/suppliers/gstin-check`                             | `supplier.index`                                                                                                                                                     | Check digit, State, PAN, and suppliers already using it                                               |
| `GET`    | `/admin/suppliers/:id`                                     | `supplier.index`                                                                                                                                                     | One supplier for the form                                                                             |
| `GET`    | `/admin/suppliers/:id/summary`                             | `supplier.index`                                                                                                                                                     | Supplier page tiles and statement                                                                     |
| `GET`    | `/admin/suppliers/:id/activity`                            | `supplier.index`                                                                                                                                                     | The audit trail in sentences                                                                          |
| `POST`   | `/admin/suppliers`                                         | `supplier.create`                                                                                                                                                    | Add a supplier; the same GSTIN twice is refused                                                       |
| `PUT`    | `/admin/suppliers/:id`                                     | `supplier.edit`                                                                                                                                                      | Change a supplier; posted bills keep their tax                                                        |
| `POST`   | `/admin/suppliers/:id/item-codes`                          | `supplier.edit`                                                                                                                                                      | Link one of the supplier's own codes to a variant                                                     |
| `DELETE` | `/admin/suppliers/:id`                                     | `supplier.destroy`                                                                                                                                                   | Soft delete; refused while it has entries or orders                                                   |

## Admin order routes

Orders placed in the admin, payments and payment requests, stock-out notes and the tax invoice made from each, shipments,
invoices and order documents.

| Method | Route                                                   | Access                                           | Purpose                                                                                                       |
| ------ | ------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/admin/orders`                                         | `order.index`                                    | Orders with search, filters, date range and the four tiles                                                    |
| `POST` | `/admin/orders/cart`                                    | `order.create`                                   | Price the create-order cart for the chosen buyer and currency (zone prices for businesses)                    |
| `POST` | `/admin/orders/cart/places`                             | `order.create`                                   | Where each line of the create-order cart would go from now, by Settings › Order routing                       |
| `GET`  | `/admin/orders/cards`                                   | `order.create`                                   | Product cards priced for the buyer; a product the zone does not price is greyed                               |
| `GET`  | `/admin/orders/cards/:productId/stock`                  | `order.create`                                   | A card’s stock in every location, read-only: free, held and in orders                                         |
| `GET`  | `/admin/orders/cards/:productId/variants`               | `order.create`                                   | A product’s variants priced for the buyer, for the variant picker on Create order                             |
| `GET`  | `/admin/orders/customers`                               | `order.create`                                   | Shop customers for the Create order picker, by name, phone or email, or the names of saved ones by ids        |
| `GET`  | `/admin/orders/buyer-addresses`                         | `order.create`                                   | The chosen buyer’s saved addresses, for the checkout                                                          |
| `POST` | `/admin/orders/checkout/coupons`                        | `order.create`                                   | Coupons this order can use, with what each would take off or why it cannot be used                            |
| `POST` | `/admin/orders/checkout/quote`                          | `order.create`                                   | The checkout summary before placing: totals, shipping with its reason, coupons, credit, methods off           |
| `POST` | `/admin/orders`                                         | `order.create`                                   | Place an order for a shop customer or a business (its pieces are kept from now on)                            |
| `GET`  | `/admin/orders/:id`                                     | `order.index`                                    | Everything the order page shows, in one read                                                                  |
| `POST` | `/admin/orders/:id/status`                              | `order.update` or `order.ship` or `order.cancel` | Move the order one step on the status machine                                                                 |
| `POST` | `/admin/orders/:id/parcels`                             | `order.ship`                                     | Send another parcel with pieces still at the shop                                                             |
| `POST` | `/admin/orders/:id/parcels/:shipmentId/status`          | `order.ship`                                     | Mark one parcel out for delivery or delivered                                                                 |
| `POST` | `/admin/orders/:id/comments`                            | `order.edit`                                     | Add a staff comment to the order history                                                                      |
| `PUT`  | `/admin/orders/:id/ship-on-or-after`                    | `order.edit`                                     | Set or clear the day the customer asked to have the order shipped on or after                                 |
| `PUT`  | `/admin/orders/:id/pack-ticks`                          | `order.check`                                    | Tick or untick one piece on the Pack list                                                                     |
| `PUT`  | `/admin/orders/:id/invoice-address`                     | `order.address`                                  | Add the staff-only Indian invoice address                                                                     |
| `GET`  | `/admin/orders/:id/payments/prefill`                    | `order.payment`                                  | The amount the Record payment popup opens with (amount due now)                                               |
| `POST` | `/admin/orders/:id/payments`                            | `order.payment`                                  | Record a payment typed by hand (UPI, bank transfer, cash on delivery)                                         |
| `POST` | `/admin/orders/:id/payments/:paymentId/received`        | `order.payment`                                  | Mark a bank transfer that has now arrived as received                                                         |
| `GET`  | `/admin/orders/:id/requests/preview`                    | `order.send`                                     | What a payment request would be if sent now: gateway, rate, recipient, and why it cannot go                   |
| `POST` | `/admin/orders/:id/requests`                            | `order.send`                                     | Ask the gateway to send its payment request (never more than is due)                                          |
| `POST` | `/admin/orders/:id/requests/:requestId/check`           | `order.payment`                                  | Check payment status with the gateway now                                                                     |
| `POST` | `/admin/orders/:id/requests/:requestId/cancel`          | `order.send`                                     | Cancel the payment request (the link stops working)                                                           |
| `POST` | `/admin/orders/:id/invoices/:invoiceId/reminders`       | `order.send`                                     | Send a payment reminder for a tax invoice on credit now (one a day for an invoice)                            |
| `POST` | `/admin/orders/:id/invoices/:invoiceId/send`            | `order.send`                                     | Email a tax invoice to its buyer as a PDF (one message a day for an invoice)                                  |
| `GET`  | `/admin/orders/:id/requests/:requestId/message`         | `order.send`                                     | The exact SMS or email before Send as SMS / Send as email (and why it can’t go)                               |
| `POST` | `/admin/orders/:id/requests/:requestId/send`            | `order.send`                                     | Send our own SMS or email about the request (only when pressed; never automatic)                              |
| `POST` | `/admin/orders/:id/open/lines`                          | `order.open`                                     | Add pieces to an open order (kept from now on)                                                                |
| `POST` | `/admin/orders/:id/open/remove-line`                    | `order.open`                                     | Remove a line from an open order (its pieces go back on sale)                                                 |
| `GET`  | `/admin/orders/:id/open/close-preview`                  | `order.open`                                     | What closing an open order would do: one parcel’s shipping and what is due                                    |
| `POST` | `/admin/orders/:id/open/close`                          | `order.open`                                     | Close an open order: shipping for one parcel, then what is due                                                |
| `POST` | `/admin/orders/:id/e-invoice/raise`                     | `edocs.generate`                                 | Raise the e-invoice (not connected: type it by hand)                                                          |
| `PUT`  | `/admin/orders/:id/e-invoice`                           | `edocs.generate`                                 | Type the e-invoice IRN, Ack No and date by hand                                                               |
| `POST` | `/admin/orders/:id/e-way-bill/raise`                    | `edocs.generate`                                 | Raise the e-way bill (not connected: type it by hand)                                                         |
| `PUT`  | `/admin/orders/:id/e-way-bill`                          | `edocs.generate`                                 | Type the e-way bill details by hand                                                                           |
| `POST` | `/admin/orders/:id/parcels/:shipmentId/back-on-way`     | `order.ship`                                     | Set a parcel marked delivered, come back or lost by mistake back to on the way, with the reason               |
| `POST` | `/admin/orders/:id/payments/:paymentId/bounced`         | `order.payment`                                  | Cheque bounced: a payment typed in by hand that came and failed is turned round on the return day             |
| `POST` | `/admin/orders/:id/payments/:paymentId/entered-wrongly` | `order.payment`                                  | Receipt entered wrongly: a payment typed in by hand that never happened is taken back                         |
| `POST` | `/admin/orders/:id/switch-to-rupees`                    | `order.cancel`, `order.create`                   | Cancel an unpaid order in another currency and make it again in rupees; answers with the new order            |
| `GET`  | `/admin/orders/:id/delivery-challans/:challanId`        | `order.index`                                    | A parcel’s delivery challan: its share of the tax invoice it is part of, parcel n of N (PDF)                  |
| `GET`  | `/admin/orders/:id/payments/:paymentId/receipt`         | `order.index`                                    | The receipt voucher (RC) of money received against an order (PDF)                                             |
| `GET`  | `/admin/orders/:id/packing-slip`                        | `order.index`                                    | Print pack list: every piece flat with a tick box and where it came from, no prices (PDF)                     |
| `GET`  | `/admin/orders/:id/invoices`                            | `order.index`                                    | The tax invoices issued for an order                                                                          |
| `GET`  | `/admin/orders/:id/invoices/:invoiceId/accounting`      | `accounts.index`                                 | A tax invoice's posted lines and checks                                                                       |
| `GET`  | `/admin/orders/:id/invoices/:invoiceId/pdf`             | `order.index`                                    | One copy of a tax invoice: original for recipient, duplicate for transporter or triplicate for supplier (PDF) |
| `GET`  | `/orders/mine/:orderNumber/invoices/:invoiceId/pdf`     | Storefront session                               | A tax invoice of one of the signed-in shopper’s own orders, the original for recipient (PDF)                  |
| `GET`  | `/admin/accounts/invoices/:id`                          | `accounts.index`                                 | One tax invoice                                                                                               |
| `GET`  | `/admin/accounts/invoices/:id/accounting`               | `accounts.index`                                 | A tax invoice's posted lines and checks                                                                       |
| `GET`  | `/admin/orders/:id/ships-from`                          | `order.index`                                    | Where an order ships from, with free stock per location                                                       |
| `POST` | `/admin/orders/:id/ships-from`                          | `order.edit`                                     | Assign or change where an order ships from                                                                    |
| `GET`  | `/admin/orders/:id/stock-out-notes`                     | `order.index`                                    | The order’s stock-out notes, one per place it goes from, made for a paid order when first shown               |
| `PUT`  | `/admin/orders/:id/stock-out-notes/:noteId/rows/:rowId` | `order.check`                                    | Mark one piece Good or Can’t go, with its reason                                                              |
| `POST` | `/admin/orders/:id/stock-out-notes/:noteId/invoice`     | `order.invoice`                                  | Make the tax invoice from a checked stock-out note, for its good pieces only                                  |
| `POST` | `/admin/orders/:id/stock-out-notes/:noteId/close`       | `order.invoice`                                  | Close a checked stock-out note none of whose pieces can go: no invoice, the pieces left out and held          |
| `GET`  | `/admin/orders/:id/stock-out-notes/:noteId/pdf`         | `order.check`                                    | Print the stock-out note (PDF); the first print starts it                                                     |

## Order routing settings routes

| Method | Route                           | Access          | Purpose                                             |
| ------ | ------------------------------- | --------------- | --------------------------------------------------- |
| `GET`  | `/admin/settings/order-routing` | `setting.index` | How a new online order gets its ships-from location |
| `PUT`  | `/admin/settings/order-routing` | `setting.edit`  | Save order routing over the copy read               |

## Orders setup routes

Coupons, price zones, order settings, business accounts, and the opening balances of customers and suppliers.

| Method   | Route                                                       | Access                                              | Purpose                                                                                                                                               |
| -------- | ----------------------------------------------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST`   | `/admin/coupons/try`                                        | `coupon.index`                                      | What an unsaved coupon takes off a real cart, line by line, and why                                                                                   |
| `GET`    | `/admin/businesses/:id/open-orders`                         | `order.payment`                                     | Orders on account that still owe money, oldest first (the receipt’s Settles table)                                                                    |
| `POST`   | `/admin/businesses/:id/receipts`                            | `order.payment`                                     | Record a receipt on account (RC number) and settle the orders it pays                                                                                 |
| `POST`   | `/admin/businesses/:id/addresses`                           | `business.edit`                                     | Add a delivery address to a business                                                                                                                  |
| `PUT`    | `/admin/businesses/:id/addresses/:addressId`                | `business.edit`                                     | Change one of a business’s delivery addresses                                                                                                         |
| `DELETE` | `/admin/businesses/:id/addresses/:addressId`                | `business.edit`                                     | Remove one of a business’s delivery addresses                                                                                                         |
| `GET`    | `/admin/businesses/:id/money-held`                          | `business.index`, `order.index`                     | A business account’s orders holding money for them                                                                                                    |
| `POST`   | `/admin/businesses/:id/receipts/:receiptId/bounced`         | `order.payment`                                     | Cheque bounced: a receipt on account whose money came and failed is turned round on the return day                                                    |
| `POST`   | `/admin/businesses/:id/receipts/:receiptId/entered-wrongly` | `order.payment`                                     | Receipt entered wrongly: a receipt on account that never happened is taken back whole                                                                 |
| `GET`    | `/admin/businesses/set-off-switch`                          | `business.settle`                                   | Whether the company allows set-offs (Settings › Features), before an agreement is saved on a business                                                 |
| `GET`    | `/admin/businesses/:id/set-off-choices`                     | `business.settle`                                   | What a set-off on one day could settle: unpaid bills, invoiced orders, and the most it can come to                                                    |
| `POST`   | `/admin/businesses/:id/set-offs`                            | `business.settle`                                   | Record a set-off (JV number): its entry, both accounts, and the bills and orders it settles                                                           |
| `POST`   | `/admin/businesses/:id/set-offs/:documentId/reverse`        | `business.settle`                                   | Undo a set-off on a day, with its reason: a reversing entry, and every bill and order as before                                                       |
| `GET`    | `/admin/coupons`                                            | `coupon.index`                                      | Coupons, searched and filtered                                                                                                                        |
| `GET`    | `/admin/coupons/:id`                                        | `coupon.index`                                      | One coupon                                                                                                                                            |
| `POST`   | `/admin/coupons`                                            | `coupon.create`                                     | Save a new coupon from the builder                                                                                                                    |
| `PUT`    | `/admin/coupons/:id`                                        | `coupon.edit`                                       | Save a coupon (names the revision it was edited from)                                                                                                 |
| `POST`   | `/admin/coupons/:id/switch`                                 | `coupon.edit`                                       | The row switch: turn one coupon on or off                                                                                                             |
| `POST`   | `/admin/coupons/bulk-switch`                                | `coupon.edit`                                       | Turn every ticked coupon on or off                                                                                                                    |
| `POST`   | `/admin/coupons/bulk-delete`                                | `coupon.destroy`                                    | Delete every ticked coupon (a used one is turned off instead)                                                                                         |
| `GET`    | `/admin/zones`                                              | `price_zone.index`                                  | Zones with their businesses, rule counts and any mistakes in their rules                                                                              |
| `POST`   | `/admin/zones/try`                                          | `price_zone.index`                                  | Try it: what these rules (saved or not) do to real products, line by line                                                                             |
| `GET`    | `/admin/zones/:id`                                          | `price_zone.index`                                  | One zone and its rules                                                                                                                                |
| `POST`   | `/admin/zones`                                              | `price_zone.create`                                 | Save a new zone (a draft until it goes live)                                                                                                          |
| `PUT`    | `/admin/zones/:id`                                          | `price_zone.edit`                                   | Save a zone’s rules (a new version when the rules change)                                                                                             |
| `POST`   | `/admin/zones/:id/status`                                   | `price_zone.edit`                                   | Go live, back to draft, or archive                                                                                                                    |
| `DELETE` | `/admin/zones/:id`                                          | `price_zone.destroy`                                | Delete a zone no business uses (never RETAIL)                                                                                                         |
| `GET`    | `/admin/order-settings`                                     | `setting.index`                                     | The named order settings                                                                                                                              |
| `POST`   | `/admin/order-settings`                                     | `setting.edit`                                      | Save the named order settings                                                                                                                         |
| `GET`    | `/admin/order-settings/numbering`                           | `setting.index`                                     | Document number formats with an example of each, where each series stands (last and next number) and its opening numbers                              |
| `POST`   | `/admin/order-settings/numbering`                           | `setting.edit`                                      | Save the number formats, by the Administrator role (a used series is locked)                                                                          |
| `POST`   | `/admin/order-settings/numbering/preview`                   | `setting.edit`                                      | A number format as typed: its first number this year and why it could not be saved; saves nothing                                                     |
| `POST`   | `/admin/order-settings/numbering/opening-number`            | `setting.edit`                                      | Set the last number another system issued in a series for one year (go-live); once, by the Administrator role, and refused once the series has issued |
| `POST`   | `/admin/order-settings/numbering/opening-confirmed`         | `setting.edit`                                      | The go-live answer, by the Administrator role: every series starts at 1, or the opening numbers saved are right                                       |
| `GET`    | `/admin/businesses`                                         | `business.index`                                    | Businesses with roles, zone, both balances and standing                                                                                               |
| `GET`    | `/admin/businesses/buyers`                                  | `order.create`                                      | Businesses that buy from us, by name, phone or GSTIN, or the names of saved ones by ids                                                               |
| `GET`    | `/admin/businesses/:id`                                     | `business.index`                                    | One business                                                                                                                                          |
| `POST`   | `/admin/businesses`                                         | `business.create`                                   | Add a business with the addresses typed (zone, credit, standing and set-off need their own permissions)                                               |
| `PUT`    | `/admin/businesses/:id`                                     | `business.edit`                                     | Save a business, its standing and its set-off setting (names the revision it was edited from)                                                         |
| `POST`   | `/admin/businesses/:id/standing`                            | `business.hold`                                     | Active, credit on hold or blocked, with a reason                                                                                                      |
| `POST`   | `/admin/businesses/:id/zone`                                | `business.assign`                                   | Put a business in a zone                                                                                                                              |
| `GET`    | `/admin/businesses/:id/ledger`                              | `business.index`                                    | One account (receivable or payable) with a running balance                                                                                            |
| `GET`    | `/admin/businesses/:id/documents/:documentId/pdf`           | `business.index`                                    | A receipt (RC) or journal voucher (JV) of the account, on its document format                                                                         |
| `POST`   | `/admin/businesses/:id/set-off-setting`                     | `business.settle`                                   | Set-off: never, or under a standing written agreement                                                                                                 |
| `GET`    | `/admin/businesses/:id/balances`                            | `business.index`                                    | What they owe us, what we owe them on their bills, and whether set-off is switched on                                                                 |
| `GET`    | `/admin/paper-books`                                        | `setting.index` or `accounts.index` or `cash.count` | The paper invoice books, with how many leaves of each are used, cancelled, missing and not used yet                                                   |
| `POST`   | `/admin/paper-books`                                        | `setting.edit`                                      | Set up a paper invoice book for a shop: its prefix and its first and last leaf, by the Administrator role                                             |
| `POST`   | `/admin/paper-books/:id`                                    | `setting.edit`                                      | Change a paper invoice book, by the Administrator role; its numbers only until a leaf is entered                                                      |
| `GET`    | `/admin/paper-books/:id/leaves`                             | `setting.index` or `accounts.index` or `cash.count` | The leaves of a paper invoice book, newest first: used, cancelled, missing or reported later                                                          |
| `POST`   | `/admin/paper-books/:id/leaves/:leaf/cancel`                | `order.create`, `cash.count`                        | Mark a leaf of a paper invoice book cancelled, with the reason; once, and never a leaf already entered                                                |
| `GET`    | `/admin/businesses/:id/openings`                            | `accounts.index`                                    | What a customer or supplier owed, was owed or had paid ahead when the books started, bill by bill                                                     |
| `POST`   | `/admin/businesses/:id/openings`                            | `accounts.post`                                     | Enter an opening bill or advance, on the day before the books start                                                                                   |
| `POST`   | `/admin/businesses/:id/openings/:openingId/undo`            | `accounts.post`                                     | Undo an opening balance entered wrongly, while nothing was settled on it                                                                              |
| `POST`   | `/admin/businesses/:id/openings/:openingId/pay`             | `accounts.edit`                                     | Pay a supplier’s opening bill, with a payment voucher                                                                                                 |
| `GET`    | `/admin/businesses/:id/account-money`                       | `business.settle`                                   | A customer’s money lying on their account, and the orders and opening bills it can go on                                                              |
| `POST`   | `/admin/businesses/:id/account-money`                       | `business.settle`                                   | Put a customer’s account money on their orders and opening bills                                                                                      |
| `POST`   | `/admin/businesses/:id/account-money/:documentId/undo`      | `business.settle`                                   | Take account money off the orders it was put on                                                                                                       |
| `POST`   | `/admin/suppliers/:id/advance-uses`                         | `accounts.edit`                                     | Set a purchase entry or an opening bill against the advance a supplier holds                                                                          |
| `POST`   | `/admin/suppliers/:id/advance-uses/:useId/undo`             | `accounts.edit`                                     | Undo a set-off against the advance: the bill is owed again and the supplier holds the money again                                                     |

## Admin returns and refund routes

Returns, credit notes, refund vouchers and PayPal refunds.

| Method   | Route                                               | Access                            | Purpose                                                                                 |
| -------- | --------------------------------------------------- | --------------------------------- | --------------------------------------------------------------------------------------- |
| `POST`   | `/admin/gift-cards/:id/refund-to-buyer`             | `refund.action`                   | Give a bought card’s money back to its buyer (within 7 days, nobody having added it)    |
| `GET`    | `/admin/orders/:id/paypal-refunds`                  | `order.index`                     | Refunds staff recorded as made inside PayPal                                            |
| `POST`   | `/admin/orders/:id/paypal-refunds`                  | `accounts.post`                   | Record a refund, dispute or chargeback made in PayPal                                   |
| `GET`    | `/admin/orders/:id/set-off`                         | `refund.action`                   | Unpaid invoices a refund of this order could settle                                     |
| `POST`   | `/admin/orders/:id/cancel-and-refund`               | `order.cancel`, `refund.action`   | Cancel a paid order before its invoice, and refund it                                   |
| `POST`   | `/admin/orders/:id/money-left/refund`               | `order.index`, `refund.action`    | Give back money held for pieces a stock-out note left out, the way the buyer chose      |
| `POST`   | `/admin/orders/:id/cancel-waiting-pieces`           | `order.cancel`, `refund.action`   | Cancel pieces still waiting for a parcel once one has left, and give their money back   |
| `GET`    | `/admin/accounts/refund-vouchers/:id`               | `accounts.index` or `order.index` | One refund voucher                                                                      |
| `GET`    | `/admin/accounts/refund-vouchers/:id/log`           | `accounts.index` or `order.index` | A refund voucher’s edit log                                                             |
| `GET`    | `/admin/accounts/refund-vouchers/:id/pdf`           | `accounts.index` or `order.index` | A refund voucher as a PDF                                                               |
| `POST`   | `/admin/accounts/refund-vouchers/:id/retry`         | `refund.action`                   | Send a refund still to send, or ask its gateway again (same reference)                  |
| `POST`   | `/admin/accounts/refund-vouchers/:id/by-hand`       | `refund.action`                   | Pay a refund the gateway did not make by bank transfer instead                          |
| `GET`    | `/admin/orders/:id/returns`                         | `order.index`                     | What can come back, the windows, and every return and note                              |
| `POST`   | `/admin/orders/:id/returns`                         | `order.return`                    | Start a return (nothing moves until its credit note)                                    |
| `POST`   | `/admin/orders/:id/price-adjustment`                | `order.adjust`                    | A credit note draft for a price agreed lower                                            |
| `POST`   | `/admin/orders/:id/parcels/:shipmentId/undelivered` | `order.ship`                      | A credit note draft for a parcel brought back                                           |
| `POST`   | `/admin/orders/:id/parcels/:shipmentId/lost`        | `order.ship`                      | A credit note draft for a parcel the courier lost or damaged                            |
| `GET`    | `/admin/returns/:id`                                | `order.index`                     | One return                                                                              |
| `GET`    | `/admin/returns/:id/pdf`                            | `order.index`                     | The return note as a PDF                                                                |
| `POST`   | `/admin/returns/:id/step`                           | `order.return`                    | Pickup booked or Received                                                               |
| `POST`   | `/admin/returns/:id/check`                          | `order.return`                    | What happens to each returned piece                                                     |
| `POST`   | `/admin/returns/:id/credit-note`                    | `order.return`                    | Make the credit note draft from a checked return                                        |
| `GET`    | `/admin/accounts/credit-notes/:id/pdf`              | `accounts.index` or `order.index` | A credit note as a PDF                                                                  |
| `GET`    | `/admin/accounts/credit-notes/:id/log`              | `accounts.index` or `order.index` | A credit note’s edit log                                                                |
| `GET`    | `/admin/accounts/debit-notes/:id`                   | `accounts.index`                  | One debit note                                                                          |
| `GET`    | `/admin/accounts/debit-notes/:id/pdf`               | `accounts.index`                  | A debit note as a PDF                                                                   |
| `GET`    | `/admin/accounts/credit-notes`                      | `accounts.index`                  | Credit notes in a period                                                                |
| `GET`    | `/admin/accounts/credit-notes/kept-for-persons`     | `accounts.index`                  | Notes still kept on account for buyers with no business account (read-only)             |
| `GET`    | `/admin/accounts/credit-notes/:id`                  | `accounts.index` or `order.index` | One credit note                                                                         |
| `PUT`    | `/admin/accounts/credit-notes/:id`                  | `accounts.post`                   | Save a credit note draft                                                                |
| `DELETE` | `/admin/accounts/credit-notes/:id`                  | `accounts.post`                   | Delete a credit note draft                                                              |
| `POST`   | `/admin/accounts/credit-notes/:id/issue`            | `accounts.post`                   | Issue: the number, stock, the books (one transaction)                                   |
| `GET`    | `/admin/accounts/credit-notes/:id/cancel-checks`    | `accounts.index`                  | Why a credit note may or may not be cancelled                                           |
| `POST`   | `/admin/accounts/credit-notes/:id/cancel`           | `accounts.post`                   | Cancel an issued credit note (super admin, month open)                                  |
| `GET`    | `/admin/accounts/credit-notes/:id/refund-split`     | `refund.action`                   | How a credit note’s refund splits between the customer’s wallet and the rest            |
| `POST`   | `/admin/accounts/credit-notes/:id/refund`           | `refund.action`                   | Refund an issued credit note (gateway or by hand)                                       |
| `GET`    | `/admin/accounts/credit-notes/:id/refund-undo`      | `refund.action`                   | What reversing a credit note’s paid refund checks, for a day                            |
| `POST`   | `/admin/accounts/credit-notes/:id/refund-undo`      | `refund.action`                   | Reverse a credit note’s paid refund: it never went out, or the buyer returned the money |
| `POST`   | `/admin/accounts/credit-notes/:id/courier-claim`    | `accounts.post`                   | Record what the courier paid for a lost parcel                                          |
| `POST`   | `/admin/accounts/credit-notes/:id/debit-note`       | `accounts.post`                   | Undo a credit note with a debit note this month                                         |

## Admin payment dispute routes

| Method | Route                                           | Access           | Purpose                                                                              |
| ------ | ----------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------ |
| `GET`  | `/admin/orders/:id/disputes`                    | `order.index`    | An order’s payment disputes and chargebacks                                          |
| `GET`  | `/admin/customers/:id/owed`                     | `customer.index` | What a customer still owes after lost payment disputes                               |
| `GET`  | `/admin/businesses/:id/owed`                    | `business.index` | What a business account still owes after lost disputes                               |
| `GET`  | `/admin/disputes/open`                          | `accounts.index` | Drafts and open payment disputes, oldest first                                       |
| `POST` | `/admin/orders/:id/disputes`                    | `accounts.post`  | Record a dispute or chargeback the gateway opened                                    |
| `GET`  | `/admin/disputes/:id/lost-preview`              | `accounts.post`  | What recording a lost dispute would settle, before it is saved                       |
| `POST` | `/admin/disputes/:id/confirm`                   | `accounts.post`  | Confirm a draft dispute with the gateway’s figures                                   |
| `POST` | `/admin/disputes/:id/discard`                   | `accounts.post`  | Discard a draft dispute, with why: the order and the wallet money it held are let go |
| `POST` | `/admin/disputes/:id/close`                     | `accounts.post`  | Record how a dispute ended: won or lost                                              |
| `POST` | `/admin/disputes/:id/let-go`                    | `accounts.post`  | Let an order go on although a dispute holds it, with why                             |
| `POST` | `/admin/disputes/:id/recoveries`                | `accounts.post`  | Record money a customer paid back after a lost dispute                               |
| `GET`  | `/admin/disputes/:id/recoveries/:index/receipt` | `order.index`    | The receipt of a payment back after a lost dispute (PDF)                             |
| `POST` | `/admin/disputes/:id/write-off`                 | `accounts.post`  | Ask to write off what a customer still owes                                          |
| `POST` | `/admin/disputes/:id/write-off/approve`         | `accounts.post`  | Approve a write-off (super admin)                                                    |

## Wallet routes

The wallet balance and its entries, for the customer, a business account and an order.

| Method | Route                              | Access             | Purpose                                                  |
| ------ | ---------------------------------- | ------------------ | -------------------------------------------------------- |
| `GET`  | `/storefront/wallet`               | Storefront session | Your wallet: the balance and its entries                 |
| `GET`  | `/admin/customers/:id/wallet`      | `customer.index`   | A customer’s wallet: the balance and its entries         |
| `GET`  | `/admin/businesses/:id/wallet`     | `business.index`   | A business account’s wallet: the balance and its entries |
| `GET`  | `/admin/orders/:id/wallet-entries` | `order.index`      | An order’s wallet entries, oldest first                  |

## Gift card routes

Gift cards. `GET /storefront/gift-cards/page` and `GET /storefront/gift-cards/link/:link` are public: the gift card page's amounts, occasions and designs, and a card as its own link shows it, never its code. The signed-in shopper reads their balance, lots and statement (also as a PDF or Excel file) and adds a card by its code or its link; adding pauses for 15 minutes after 5 wrong codes in an hour. `GET /gift-cards/card/:file` serves a sent card's picture (PNG) or printable A5 PDF behind the card's own signed link, never cached. The admin's Customers › Gift cards list and a card's page need `customer.index`; Resend, Block and Refund to buyer need `customer.update`; Issue a promotional card needs `gift_card.promo`; Settings › Gift cards needs `setting.index` to read and `setting.edit` to save. The gift card product's occasions and designs (`/admin/gift-card-designs`) need `product.index` to read and `product.edit` to change; a design's picture goes in two steps, a private upload and then the check that makes its sizes.

| Method | Route                                      | Access             | Purpose                                                                  |
| ------ | ------------------------------------------ | ------------------ | ------------------------------------------------------------------------ |
| `GET`  | `/admin/gift-cards`                        | `customer.index`   | Gift cards: the tiles, counts per filter and a page of cards             |
| `GET`  | `/admin/gift-cards/settings`               | `setting.index`    | Settings › Gift cards                                                    |
| `PUT`  | `/admin/gift-cards/settings`               | `setting.edit`     | Save Settings › Gift cards                                               |
| `POST` | `/admin/gift-cards/promotional`            | `gift_card.promo`  | Issue a promotional gift card, with its reason                           |
| `GET`  | `/admin/gift-cards/:id`                    | `customer.index`   | One gift card: its lots, statement and what may be done                  |
| `POST` | `/admin/gift-cards/:id/resend`             | `customer.update`  | Send the card again to its recipient or its holder                       |
| `POST` | `/admin/gift-cards/:id/block`              | `customer.update`  | Block a lost or misused card at once                                     |
| `GET`  | `/admin/gift-card-designs`                 | `product.index`    | The gift card occasions and their designs                                |
| `POST` | `/admin/gift-card-designs/occasions`       | `product.edit`     | Add an occasion                                                          |
| `PUT`  | `/admin/gift-card-designs/occasions/order` | `product.edit`     | Put the occasions in this order                                          |
| `PUT`  | `/admin/gift-card-designs/occasions/:id`   | `product.edit`     | Change an occasion                                                       |
| `POST` | `/admin/gift-card-designs/designs`         | `product.edit`     | Add a design under an occasion, with its picture                         |
| `PUT`  | `/admin/gift-card-designs/designs/order`   | `product.edit`     | Put an occasion’s designs in this order                                  |
| `PUT`  | `/admin/gift-card-designs/designs/:id`     | `product.edit`     | Change a design, with its new picture when it has one                    |
| `POST` | `/admin/gift-card-designs/art/upload`      | `product.edit`     | Where to put a design’s picture before it is saved (private, 10 minutes) |
| `GET`  | `/storefront/gift-cards/page`              | Public             | The gift card page: amounts, occasions and designs                       |
| `GET`  | `/storefront/gift-cards/link/:link`        | Public             | A card as its own link shows it, without its code                        |
| `GET`  | `/storefront/gift-cards`                   | Storefront session | Your gift card balance, its lots and your wallet balance                 |
| `POST` | `/storefront/gift-cards/add`               | Storefront session | Add a gift card to your account by its code or its link                  |
| `GET`  | `/storefront/gift-cards/statement`         | Storefront session | Your gift card statement, newest first                                   |
| `GET`  | `/storefront/gift-cards/statement/:format` | Storefront session | Your gift card statement as a PDF or Excel file                          |
| `GET`  | `/gift-cards/card/:file`                   | Public             | A sent card as a PNG picture or an A5 PDF                                |

## Admin document format routes

| Method   | Route                                    | Access          | Purpose                                                                  |
| -------- | ---------------------------------------- | --------------- | ------------------------------------------------------------------------ |
| `GET`    | `/admin/document-formats/signatures`     | `setting.index` | Signatures saved for formats, with the formats using each                |
| `POST`   | `/admin/document-formats/signatures`     | `setting.edit`  | Save the picker’s cut as a signature (super admin)                       |
| `PUT`    | `/admin/document-formats/:id/signature`  | `setting.edit`  | Stamp a saved signature on a format, or take it off                      |
| `GET`    | `/admin/document-formats`                | `setting.index` | Every document with its formats and what it may show                     |
| `GET`    | `/admin/document-formats/:id`            | `setting.index` | One format, as the builder opens it                                      |
| `POST`   | `/admin/document-formats`                | `setting.edit`  | Make new layout: from our format or blank                                |
| `PUT`    | `/admin/document-formats/:id`            | `setting.edit`  | Save a format after its document’s checks                                |
| `POST`   | `/admin/document-formats/:id/duplicate`  | `setting.edit`  | Copy a format, switched off                                              |
| `POST`   | `/admin/document-formats/:id/switch-on`  | `setting.edit`  | Use this format; the document’s other one goes off                       |
| `POST`   | `/admin/document-formats/:id/switch-off` | `setting.edit`  | Always refused with the reason: one active format per document           |
| `DELETE` | `/admin/document-formats/:id`            | `setting.edit`  | Delete a format not in use, when the document keeps another              |
| `POST`   | `/admin/document-formats/:id/preview`    | `setting.index` | The builder’s live preview: unsaved blocks drawn with the example (HTML) |
| `GET`    | `/admin/document-formats/:id/pdf`        | `setting.index` | The saved format with the example, as a PDF                              |
| `POST`   | `/admin/document-formats/:id/pdf`        | `setting.index` | Preview PDF: unsaved blocks with the example                             |

## Admin e-document routes

| Method   | Route                                | Access           | Purpose                                                                                         |
| -------- | ------------------------------------ | ---------------- | ----------------------------------------------------------------------------------------------- |
| `GET`    | `/admin/edocs/settings`              | `setting.index`  | The paths, enabled-from date, threshold and keys (never the secrets)                            |
| `PUT`    | `/admin/edocs/settings`              | `edocs.settings` | Choose the path per document (automatic only after Test passes)                                 |
| `PUT`    | `/admin/edocs/keys`                  | `edocs.settings` | Save a path’s keys, sealed with EDOC_KEYS_KEY; blank secrets keep the stored ones               |
| `DELETE` | `/admin/edocs/keys/:path`            | `edocs.settings` | Remove a path’s keys; a document using it goes back to by hand                                  |
| `POST`   | `/admin/edocs/keys/:path/test`       | `edocs.settings` | Sign in with the path’s keys and record the result                                              |
| `GET`    | `/admin/edocs/documents`             | `order.index`    | E-invoices or e-way bills, newest first, with the period and search                             |
| `GET`    | `/admin/edocs/activity`              | `edocs.settings` | Every call and by-hand entry, newest first (no keys)                                            |
| `GET`    | `/admin/edocs/e-way-bills/actions`   | `order.index`    | An order's or transfer's e-way bill and which of Update vehicle, Extend and Cancel are open now |
| `GET`    | `/admin/edocs/e-way-bills/ending`    | `order.index`    | E-way bills ending within a day, or ended within 8 hours, whose goods are still on their way    |
| `POST`   | `/admin/edocs/:id/e-way-bill/part-b` | `edocs.generate` | A new vehicle or transport document for an e-way bill                                           |
| `POST`   | `/admin/edocs/:id/e-way-bill/extend` | `edocs.generate` | Extend an e-way bill's validity                                                                 |
| `POST`   | `/admin/edocs/:id/e-way-bill/cancel` | `edocs.cancel`   | Cancel an e-way bill within 24 hours                                                            |

## Admin document lock routes

Edit locks on a document, so two people do not change one document at once.

| Method   | Route                                             | Access        | Purpose                                            |
| -------- | ------------------------------------------------- | ------------- | -------------------------------------------------- |
| `GET`    | `/admin/document-locks/:documentType/:documentId` | Admin session | Who holds a document for editing, if anyone        |
| `POST`   | `/admin/document-locks/ask-release`               | Admin session | Ask the person editing a document to let it go     |
| `POST`   | `/admin/document-locks`                           | Admin session | Take a document for editing, or learn who holds it |
| `POST`   | `/admin/document-locks/heartbeat`                 | Admin session | Keep a held document lock alive                    |
| `POST`   | `/admin/document-locks/take-over`                 | Admin session | Take a document from its holder (super admin)      |
| `DELETE` | `/admin/document-locks/:documentType/:documentId` | Admin session | Let a held document go                             |

## Admin accounts: books, journals and settings routes

The books: accounts, journals, periods, imports, year close, account templates and the company page, with the papers that carry a detail somebody is about to change.

| Method   | Route                                                           | Access                                                                                                   | Purpose                                                                                            |
| -------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `GET`    | `/admin/accounts/templates`                                     | `accounts.index`                                                                                         | Every accounts template, with whether this company's kind unlocks it                               |
| `GET`    | `/admin/accounts/templates/opens`                               | `accounts.index` or `setting.index`                                                                      | What a kind of company unlocks                                                                     |
| `GET`    | `/admin/accounts/templates/attention`                           | `accounts.index`                                                                                         | Law updates waiting, newer versions to install and templates never installed                       |
| `GET`    | `/admin/accounts/templates/law-updates`                         | `accounts.index`                                                                                         | Whether law updates that change no recorded document install with the release                      |
| `PUT`    | `/admin/accounts/templates/law-updates`                         | `accounts_template.edit`                                                                                 | Law updates that change no recorded document: automatic or always ask                              |
| `GET`    | `/admin/accounts/templates/:code`                               | `accounts.index`                                                                                         | One accounts template with every version                                                           |
| `POST`   | `/admin/accounts/templates`                                     | `accounts_template.edit`                                                                                 | Start a new template as a draft                                                                    |
| `POST`   | `/admin/accounts/templates/import`                              | `accounts_template.edit`                                                                                 | Import a template saved from another deployment                                                    |
| `PUT`    | `/admin/accounts/templates/:code/draft`                         | `accounts_template.edit`                                                                                 | Save the builder draft                                                                             |
| `GET`    | `/admin/accounts/templates/:code/changes`                       | `accounts.index`                                                                                         | What the draft changes from the newest version                                                     |
| `GET`    | `/admin/accounts/templates/:code/impact`                        | `accounts.index`                                                                                         | Documents of open periods a rule set version would change                                          |
| `POST`   | `/admin/accounts/templates/:code/not-now`                       | `accounts_template.edit`                                                                                 | Put off a newer version until the next release                                                     |
| `POST`   | `/admin/accounts/templates/:code/publish`                       | `accounts_template.edit`                                                                                 | Publish the draft as the next version                                                              |
| `GET`    | `/admin/company`                                                | `setting.index` or `accounts.index` or `accounts_template.edit`                                          | The kind of business, its numbers and its owners                                                   |
| `PUT`    | `/admin/company`                                                | `setting.index`                                                                                          | Save the company profile over the copy read                                                        |
| `GET`    | `/admin/company/names`                                          | `setting.index`                                                                                          | The earlier names, and one that holds from a day to come                                           |
| `POST`   | `/admin/company/names/:rowId/undo`                              | `setting.index`                                                                                          | Take back names whose day hasn’t come                                                              |
| `GET`    | `/admin/company/books-start`                                    | `setting.index`                                                                                          | The books start day, or the one proposed from the books                                            |
| `PUT`    | `/admin/company/books-start`                                    | `setting.index`                                                                                          | Confirm or change the books start day; earlier needs the super admin                               |
| `GET`    | `/admin/company/turnover`                                       | `setting.index`                                                                                          | The preceding year's confirmed turnover a day's TDS duty reads, and every year confirmed           |
| `PUT`    | `/admin/company/turnover`                                       | `setting.index`                                                                                          | Confirm a year's turnover for the whole PAN, business and profession                               |
| `PUT`    | `/admin/company/asset-first-month`                              | `setting.index` or `accounts.index`                                                                      | How an asset's first month of use is depreciated, from a day on                                    |
| `GET`    | `/admin/company/registrations`                                  | `setting.index` or `accounts.index`                                                                      | Every GSTIN with its dated terms                                                                   |
| `GET`    | `/admin/company/registration-checks`                            | `setting.index`                                                                                          | What a turnover sets for a GST registration on a day, by the installed limits                      |
| `POST`   | `/admin/company/registrations`                                  | `setting.index`                                                                                          | Add a GSTIN                                                                                        |
| `PUT`    | `/admin/company/registrations/:id`                              | `setting.index`                                                                                          | Add dated terms or change names; earlier terms stay                                                |
| `GET`    | `/admin/company/features`                                       | `setting.index`                                                                                          | Each feature switch with what uses it                                                              |
| `PUT`    | `/admin/company/features`                                       | `setting.index`                                                                                          | Switch features on or off                                                                          |
| `GET`    | `/admin/detail-changes/:kind/:id`                               |                                                                                                          | The papers that carry a name, an address or a number                                               |
| `GET`    | `/admin/detail-changes/:kind/:id/papers`                        |                                                                                                          | Those papers, the ones that can be put right first                                                 |
| `GET`    | `/admin/accounts/lists/:tab`                                    | `accounts.index`                                                                                         | One tab of Accounts › Vouchers: a page of documents, the count behind each chip, the period totals |
| `GET`    | `/admin/accounts/day-book`                                      | `accounts.index`                                                                                         | The Day book: every voucher made in a period, by date                                              |
| `POST`   | `/admin/accounts/lists/:tab/pdf`                                | `accounts.index`                                                                                         | The picked documents of one tab as one PDF                                                         |
| `GET`    | `/admin/accounts/overview`                                      | `accounts.index`                                                                                         | Accounts › Overview: cash, bank, dues, GST, profit, stock                                          |
| `GET`    | `/admin/accounts/catch-up`                                      | `accounts.lock`                                                                                          | Documents saved before the books took them                                                         |
| `POST`   | `/admin/accounts/catch-up`                                      | `accounts.lock`                                                                                          | Post them, each on its own date, once                                                              |
| `GET`    | `/admin/accounts/import`                                        | `accounts.index`                                                                                         | Books brought in so far                                                                            |
| `POST`   | `/admin/accounts/import/check`                                  | `accounts.post`                                                                                          | Read a file and match its ledgers; nothing saved                                                   |
| `POST`   | `/admin/accounts/import`                                        | `accounts.post`                                                                                          | Bring the books in as one opening journal                                                          |
| `POST`   | `/admin/accounts/import/:id/undo`                               | `accounts.lock`                                                                                          | Undo an import while nothing new is posted                                                         |
| `PUT`    | `/admin/company/with-books`                                     | `setting.index`, `accounts_template.edit`                                                                | Save the company profile over the copy read and set up its books, in one step                      |
| `GET`    | `/admin/accounts/keyed-late`                                    | `accounts.index`                                                                                         | Entries keyed later than the levels in Settings › Date rules                                       |
| `GET`    | `/admin/accounts/keyed-late/waiting`                            | `accounts.index`                                                                                         | How many late entries are still to look at                                                         |
| `POST`   | `/admin/accounts/keyed-late/seen`                               | `accounts.post`                                                                                          | Mark late entries as seen                                                                          |
| `GET`    | `/admin/accounts/chart`                                         | `accounts.index` or `payroll.index` or `purchase.payment` or `purchase_return.settle` or `refund.action` | Groups and ledgers, made for the kind of business                                                  |
| `POST`   | `/admin/accounts/templates/set-up-books`                        | `accounts_template.edit`                                                                                 | Install the books from the templates the kind unlocks                                              |
| `POST`   | `/admin/accounts/chart/groups`                                  | `accounts.edit`                                                                                          | Add a group under another                                                                          |
| `POST`   | `/admin/accounts/chart/ledgers`                                 | `accounts.edit`                                                                                          | Add a ledger to a group                                                                            |
| `PUT`    | `/admin/accounts/chart/ledgers/:id`                             | `accounts.edit`                                                                                          | Rename, move or switch off a ledger over the copy read                                             |
| `GET`    | `/admin/accounts/balances`                                      | `accounts.index`                                                                                         | Every ledger’s balance on a day, debit positive                                                    |
| `GET`    | `/admin/accounts/ledgers/:id/statement`                         | `accounts.index`                                                                                         | Opening, entries with a running balance, closing                                                   |
| `GET`    | `/admin/accounts/vouchers`                                      | `accounts.index`                                                                                         | Vouchers in a period, newest first                                                                 |
| `GET`    | `/admin/accounts/vouchers/drafts`                               | `accounts.post`                                                                                          | Vouchers saved as drafts, newest first                                                             |
| `GET`    | `/admin/accounts/vouchers/drafts/:id`                           | `accounts.post`                                                                                          | One draft voucher                                                                                  |
| `POST`   | `/admin/accounts/vouchers/drafts`                               | `accounts.post`                                                                                          | Save a voucher as a draft (no number yet)                                                          |
| `PUT`    | `/admin/accounts/vouchers/drafts/:id`                           | `accounts.post`                                                                                          | Save a draft over the copy read                                                                    |
| `DELETE` | `/admin/accounts/vouchers/drafts/:id`                           | `accounts.post`                                                                                          | Throw a draft away (it was never posted)                                                           |
| `GET`    | `/admin/accounts/vouchers/before-books`                         | `accounts.index`                                                                                         | Entries dated before the books start that still stand, newest first                                |
| `GET`    | `/admin/accounts/vouchers/:id`                                  | `accounts.index`                                                                                         | One voucher with its lines                                                                         |
| `GET`    | `/admin/accounts/vouchers/:id/history`                          | `accounts.index`                                                                                         | Every version and step of a voucher, oldest first                                                  |
| `GET`    | `/admin/accounts/vouchers/:id/tax-rate`                         | `accounts.post`                                                                                          | The GST rate an entry’s tax lines are worked out at on Edit, for a date                            |
| `PUT`    | `/admin/accounts/vouchers/:id`                                  | `accounts.post`                                                                                          | Edit a posted voucher into its next version, same number, with a reason                            |
| `POST`   | `/admin/accounts/vouchers`                                      | `accounts.post`                                                                                          | Post a journal, receipt, payment or contra typed by hand                                           |
| `POST`   | `/admin/accounts/vouchers/:id/reverse`                          | `accounts.post`                                                                                          | Undo a posted voucher on a date (super admin; an entry a document posted is changed there)         |
| `GET`    | `/admin/accounts/periods`                                       | `accounts.index`                                                                                         | Months of this year and the last, each part’s state                                                |
| `POST`   | `/admin/accounts/gst-filings`                                   | `accounts.lock`                                                                                          | Mark a GST return filed with its ARN; locks that month                                             |
| `POST`   | `/admin/accounts/gst-filings/take-back`                         | `accounts.lock`                                                                                          | Take back a GST filing marked by mistake, the latest first (Administrator); opens its months again |
| `GET`    | `/admin/accounts/periods/checks`                                | `accounts.lock`                                                                                          | What still needs doing in a month before it is locked                                              |
| `POST`   | `/admin/accounts/periods`                                       | `accounts.lock`                                                                                          | Close or lock months, part by part, with a reason                                                  |
| `GET`    | `/admin/accounts/money-landing`                                 | `accounts.index`                                                                                         | Where money lands, by each way of paying                                                           |
| `PUT`    | `/admin/accounts/money-landing`                                 | `accounts.edit`                                                                                          | Set where money lands                                                                              |
| `GET`    | `/admin/accounts/old-days`                                      | `accounts.index`                                                                                         | Entries saved on a day the date rules refuse, newest first                                         |
| `POST`   | `/admin/accounts/old-days/sign-off`                             | `accounts.lock`                                                                                          | Sign off, with a reason, an entry that can’t be undone because its month’s GST return is filed     |
| `GET`    | `/admin/accounts/templates/:code/preview`                       | `accounts.index`                                                                                         | A report template on this company’s books                                                          |
| `GET`    | `/admin/accounts/roles`                                         | `accounts.index`                                                                                         | Roles in this company's books                                                                      |
| `PUT`    | `/admin/accounts/roles/:key`                                    | `accounts_template.edit`                                                                                 | Point a role at another ledger (super admin)                                                       |
| `GET`    | `/admin/accounts/templates/:code/update`                        | `accounts.index`                                                                                         | A newer template version and what it changes                                                       |
| `POST`   | `/admin/accounts/templates/:code/install`                       | `accounts_template.edit`                                                                                 | Install a newer template version                                                                   |
| `GET`    | `/admin/accounts/year-close/:year`                              | `accounts.index`                                                                                         | A financial year’s close: its checks and state                                                     |
| `POST`   | `/admin/accounts/year-close/:year/confirm`                      | `accounts.post`                                                                                          | Confirm accruals, or carry suspense with a note                                                    |
| `POST`   | `/admin/accounts/year-close/:year/banks/:bankAccountId`         | `accounts.post`                                                                                          | Confirm a bank account’s statement balance on the year’s last day                                  |
| `GET`    | `/admin/accounts/year-close/:year/stock-counts/:countId`        | `accounts.index`                                                                                         | A count’s lines worked to the year’s last day by the day movements happened                        |
| `POST`   | `/admin/accounts/year-close/:year/stock-counts/:countId/accept` | `accounts.lock`                                                                                          | Accept a full count further from the year’s end than the distance, with a reason                   |
| `POST`   | `/admin/accounts/year-close/:year/stock-not-counted`            | `accounts.lock`                                                                                          | The owner’s note that a warehouse was not physically counted, with the reason                      |
| `POST`   | `/admin/accounts/year-close/:year/payroll-outside`              | `accounts.lock`                                                                                          | Mark months the staff were paid outside the app, with the reason                                   |
| `POST`   | `/admin/accounts/year-close/:year/closing-entries`              | `accounts.post`                                                                                          | Post the year’s closing entries                                                                    |
| `POST`   | `/admin/accounts/year-close/:year/close`                        | `accounts.lock`                                                                                          | Close and lock the year                                                                            |
| `POST`   | `/admin/accounts/year-close/:year/reopen`                       | `accounts.lock`                                                                                          | Ask to reopen the latest closed year, with a reason (the Administrator; C-10)                      |
| `POST`   | `/admin/accounts/year-close/:year/reopen/answer`                | `accounts.lock`                                                                                          | Approve or refuse a request to reopen a closed year (a second person, never the asker; C-10)       |
| `POST`   | `/admin/accounts/year-close/:year/finalise`                     | `accounts.lock`                                                                                          | Mark a closed year finalised: nothing in it changes again (the Administrator; C-10)                |

## Admin accounts: banks, cash and transfers routes

| Method   | Route                                                | Access                                                | Purpose                                                                                   |
| -------- | ---------------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `GET`    | `/admin/accounts/banks/matching-rules`               | `accounts.index`                                      | How statement lines are matched                                                           |
| `PUT`    | `/admin/accounts/banks/matching-rules`               | `accounts.edit`                                       | Add or change a matching rule                                                             |
| `GET`    | `/admin/accounts/banks/:id/reconcile`                | `accounts.index`                                      | Statement lines with their suggested matches                                              |
| `GET`    | `/admin/accounts/banks/:id/reconcile/entries`        | `accounts.index`                                      | Entries of the books a line can be linked to                                              |
| `GET`    | `/admin/accounts/banks/:id/brs`                      | `accounts.index`                                      | Bank reconciliation statement as at a day                                                 |
| `POST`   | `/admin/accounts/banks/:id/reconcile/accept-sure`    | `accounts.edit`                                       | Accept every sure match in the period                                                     |
| `POST`   | `/admin/accounts/banks/:id/lines/:lineId/accept`     | `accounts.edit`                                       | Accept a line’s suggested match                                                           |
| `POST`   | `/admin/accounts/banks/:id/lines/:lineId/confirm`    | `accounts.post`                                       | Post a line’s draft entry, as drafted or edited, and match the line                       |
| `POST`   | `/admin/accounts/banks/:id/reconcile/confirm-drafts` | `accounts.post`                                       | Post the draft entries ticked in the list, each as drafted                                |
| `POST`   | `/admin/accounts/banks/:id/lines/:lineId/reject`     | `accounts.edit`                                       | Turn down a line’s suggested match                                                        |
| `POST`   | `/admin/accounts/banks/:id/lines/:lineId/link`       | `accounts.edit`                                       | Link a line to entries that come to its amount                                            |
| `POST`   | `/admin/accounts/banks/:id/lines/:lineId/unmatch`    | `accounts.edit`                                       | Break a line’s match                                                                      |
| `GET`    | `/admin/accounts/banks/layouts`                      | `accounts.index`                                      | Saved statement layouts                                                                   |
| `PUT`    | `/admin/accounts/banks/layouts`                      | `accounts.edit`                                       | Save a statement layout, once per bank                                                    |
| `POST`   | `/admin/accounts/banks/:id/lines/preview`            | `accounts.edit`                                       | Read a statement file’s rows by a layout                                                  |
| `POST`   | `/admin/accounts/banks/:id/lines`                    | `accounts.edit`                                       | Save a statement’s lines, each once                                                       |
| `GET`    | `/admin/accounts/banks/:id/lines`                    | `accounts.index`                                      | An account’s imported statement lines                                                     |
| `GET`    | `/admin/accounts/banks`                              | `accounts.index` or `setting.index`                   | Bank accounts with their balance in the books                                             |
| `GET`    | `/admin/accounts/banks/ifsc`                         | `accounts.index`                                      | The bank an IFSC names, from the app’s own list                                           |
| `GET`    | `/admin/accounts/banks/:id`                          | `accounts.index`                                      | One bank account                                                                          |
| `POST`   | `/admin/accounts/banks`                              | `accounts.edit`                                       | Add a bank account: its ledger and opening balance                                        |
| `PUT`    | `/admin/accounts/banks/:id`                          | `accounts.edit`                                       | Change a bank account’s details                                                           |
| `POST`   | `/admin/accounts/banks/transfer`                     | `accounts.edit`                                       | Move money between two bank accounts: one contra                                          |
| `GET`    | `/admin/accounts/settlements`                        | `accounts.index`                                      | Payouts and COD remittances in a period                                                   |
| `POST`   | `/admin/accounts/settlements/preview`                | `accounts.edit`                                       | A payout file’s payouts, matched, before saving                                           |
| `POST`   | `/admin/accounts/settlements`                        | `accounts.edit`                                       | Import a payout file and post each payout                                                 |
| `POST`   | `/admin/accounts/settlements/:id/undo`               | `accounts.edit`                                       | Undo one imported payout                                                                  |
| `GET`    | `/admin/accounts/settlements/:id`                    | `accounts.index`                                      | One payout with its rows                                                                  |
| `DELETE` | `/admin/accounts/banks/:id/lines/:lineId`            | `accounts.edit`                                       | Take out a statement line imported by mistake                                             |
| `GET`    | `/admin/cash/settings`                               | `cash.settings`                                       | Cash boxes, the notes and coins counted, and the rules                                    |
| `PUT`    | `/admin/cash/settings`                               | `cash.settings`                                       | Save the cash boxes, notes and coins, and rules                                           |
| `GET`    | `/admin/cash/choices`                                | `cash.index`                                          | Boxes, banks, petty heads and staff a cash screen offers                                  |
| `GET`    | `/admin/cash/today`                                  | `cash.index`                                          | Today's sheet of a box, or what stands in the way of one                                  |
| `GET`    | `/admin/cash/sheets`                                 | `cash.index`                                          | Every box and day, with every chip counted                                                |
| `POST`   | `/admin/cash/sheets`                                 | `cash.count`                                          | Open a sheet by counting the float                                                        |
| `GET`    | `/admin/cash/sheets/:id`                             | `cash.index`                                          | One sheet; amounts only for a manager while it is open                                    |
| `POST`   | `/admin/cash/sheets/:id/count`                       | `cash.count`                                          | A close count; the answer never says how much or which way                                |
| `POST`   | `/admin/cash/sheets/:id/submit-difference`           | `cash.count`                                          | Close a sheet with a difference, for a manager                                            |
| `POST`   | `/admin/cash/sheets/:id/moves`                       | `cash.count`                                          | A bank deposit, cash from the bank, or a move to another box                              |
| `POST`   | `/admin/cash/moves/:id/receive`                      | `cash.count`                                          | The receiving location confirms what arrived of a cash move                               |
| `POST`   | `/admin/cash/sheets/:id/settle`                      | `cash.manage`                                         | Settle a difference in one of the ten ways                                                |
| `POST`   | `/admin/cash/suspense/release`                       | `cash.manage`                                         | Let unexplained excess go to other income when due                                        |
| `GET`    | `/admin/cash/over-limit`                             | `cash.count` or `purchase.payment` or `accounts.post` | What a payment in cash above the day’s limit for one person may be answered with          |
| `GET`    | `/admin/cash/petty/check`                            | `cash.count`                                          | A petty expense's checks before it is paid                                                |
| `GET`    | `/admin/cash/petty`                                  | `cash.index`                                          | Petty expenses in a period                                                                |
| `POST`   | `/admin/cash/petty`                                  | `cash.count`                                          | Pay a petty expense from a box with its sheet open                                        |
| `GET`    | `/admin/cash/boxes/:id/refill`                       | `cash.manage`                                         | What a fixed float spent since its last refill                                            |
| `POST`   | `/admin/cash/boxes/:id/refill`                       | `cash.manage`                                         | Refill a fixed float from a bank                                                          |
| `GET`    | `/admin/cash/claims`                                 | `cash.index`                                          | Staff expense claims, with every chip counted                                             |
| `POST`   | `/admin/cash/claims`                                 | `expense_claim.create`                                | A staff member’s own-pocket spend with its bill                                           |
| `GET`    | `/admin/cash/claims/:id`                             | `cash.index`                                          | One expense claim                                                                         |
| `POST`   | `/admin/cash/claims/:id/decide`                      | `cash.manage`                                         | Approve (and pay back) or reject an expense claim                                         |
| `GET`    | `/admin/counter/summary`                             | `cash.count`                                          | A store's day at the counter; the cashier's copy leaves out cash                          |
| `GET`    | `/admin/counter/sales`                               | `cash.count`                                          | A counter bill by its order or tax invoice number                                         |
| `GET`    | `/admin/counter/sales/:orderId`                      | `cash.count`                                          | A counter bill: the lines that can still come back                                        |
| `POST`   | `/admin/counter/sales/:orderId/exchange`             | `order.return`, `cash.count`                          | Exchange at the counter: a credit note for what comes back, a new sale for what goes out  |
| `GET`    | `/admin/counter/here`                                | `cash.count`                                          | The stores this person sells at, and whether each sheet is open                           |
| `GET`    | `/admin/counter/scan`                                | `cash.count`                                          | What a scanned SKU is                                                                     |
| `POST`   | `/admin/counter/quote`                               | `cash.count`                                          | The counter items priced, with the tax their invoice will show                            |
| `POST`   | `/admin/counter/sales`                               | `order.create`, `cash.count`                          | Sell over the counter: invoice, stock, cash sheet and books at once                       |
| `GET`    | `/admin/counter/sales/:orderId/print`                | `cash.count`                                          | A counter sale's tax invoice on its format's paper or the 80 mm roll (PDF)                |
| `GET`    | `/admin/transfers/stock`                             | `transfer.index`                                      | Each item's stock at each location, and in transit                                        |
| `GET`    | `/admin/transfers`                                   | `transfer.index`                                      | Transfers to and from the locations in reach                                              |
| `GET`    | `/admin/transfers/:id`                               | `transfer.index`                                      | A transfer and what this person may do with it now                                        |
| `POST`   | `/admin/transfers`                                   | `transfer.create`                                     | Ask another location for stock                                                            |
| `POST`   | `/admin/transfers/send`                              | `transfer.manage`                                     | Send stock without being asked: kept at once, packing starts                              |
| `POST`   | `/admin/transfers/:id/decide`                        | `transfer.manage`                                     | Approve (keep the pieces) or reject at the sender                                         |
| `POST`   | `/admin/transfers/:id/pack`                          | `transfer.manage`                                     | Save the stock-out checklist, or dispatch it                                              |
| `POST`   | `/admin/transfers/:id/e-way-bill`                    | `transfer.manage`                                     | A new e-way bill for goods on their way with none, as packing takes it                    |
| `POST`   | `/admin/transfers/:id/receive`                       | `transfer.manage`                                     | Receive what arrived on the stock-in checklist                                            |
| `POST`   | `/admin/transfers/:id/cancel`                        | `transfer.manage`                                     | Cancel a transfer before it leaves                                                        |
| `GET`    | `/admin/transfers/:id/undo`                          | `transfer.manage`                                     | What cancelling a transfer in transit checks, for a day                                   |
| `POST`   | `/admin/transfers/:id/undo`                          | `transfer.manage`                                     | Cancel a transfer in transit: the goods never left, or came back to the sender            |
| `POST`   | `/admin/transfers/:id/back`                          | `transfer.manage`                                     | Send a received transfer's pieces back as a new transfer the other way                    |
| `POST`   | `/admin/transfers/:id/claim/paid`                    | `accounts.post`                                       | What the carrier paid for the pieces lost on the way, part or all of the claim still open |
| `POST`   | `/admin/transfers/:id/claim/write-off`               | `accounts.post`                                       | Write off to Transit loss what the carrier will not pay of the claim                      |
| `POST`   | `/admin/transfers/:id/claim/:entryId/undo`           | `accounts.post`                                       | Undo one step on the claim: a payment from the carrier, or the write-off                  |
| `GET`    | `/admin/transfers/:id/print`                         | `transfer.index`                                      | The delivery challan, or the branch invoice to another GSTIN (PDF)                        |

## Admin accounts: fixed assets routes

| Method   | Route                                             | Access                                    | Purpose                                                                    |
| -------- | ------------------------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------- |
| `GET`    | `/admin/accounts/assets/recurring`                | `accounts.index`                          | Rent and recurring entries                                                 |
| `POST`   | `/admin/accounts/assets/recurring`                | `accounts.edit`                           | Add a recurring entry                                                      |
| `PUT`    | `/admin/accounts/assets/recurring/:id`            | `accounts.edit`                           | Change a recurring entry                                                   |
| `POST`   | `/admin/accounts/assets/recurring/:id/missed`     | `accounts.edit`                           | Make the draft of a day a recurring entry missed, or let the day go        |
| `DELETE` | `/admin/accounts/assets/recurring/:id`            | `accounts.edit`                           | Remove a recurring entry                                                   |
| `GET`    | `/admin/accounts/assets`                          | `accounts.index`                          | The fixed asset register                                                   |
| `GET`    | `/admin/accounts/assets/categories`               | `accounts.index` or `expense_bill.create` | Kinds of asset with their presets                                          |
| `GET`    | `/admin/accounts/assets/ledger-tie`               | `accounts.index`                          | The register against the ledgers under Fixed assets on a day               |
| `GET`    | `/admin/accounts/assets/method-check`             | `accounts.index`                          | Written-down-value assets charged less than their method in earlier months |
| `GET`    | `/admin/accounts/assets/depreciation/:month`      | `accounts.index`                          | A month’s depreciation                                                     |
| `POST`   | `/admin/accounts/assets/depreciation/:month`      | `accounts.post`                           | Post a month’s depreciation once                                           |
| `POST`   | `/admin/accounts/assets/depreciation/:month/undo` | `accounts.post`                           | Undo the latest month’s depreciation, in the books and on each asset       |
| `GET`    | `/admin/accounts/assets/:id`                      | `accounts.index`                          | A fixed asset                                                              |
| `POST`   | `/admin/accounts/assets`                          | `accounts.post`                           | Add a fixed asset                                                          |
| `PUT`    | `/admin/accounts/assets/:id`                      | `accounts.edit`                           | Change a fixed asset                                                       |
| `POST`   | `/admin/accounts/assets/:id/purchase/undo`        | `accounts.post`                           | Undo the purchase posted for an asset, which then leaves the register      |
| `POST`   | `/admin/accounts/assets/:id/dispose`              | `accounts.post`                           | Sell or scrap a fixed asset and post it to the books                       |
| `POST`   | `/admin/accounts/assets/:id/dispose/preview`      | `accounts.post`                           | What a disposal comes to, before it is posted                              |
| `POST`   | `/admin/accounts/assets/:id/dispose/journalled`   | `accounts.post`                           | Name the hand journal that already holds a disposal                        |
| `POST`   | `/admin/accounts/assets/:id/dispose/undo`         | `accounts.post`                           | Undo a disposal and put the asset back in use                              |
| `POST`   | `/admin/accounts/assets/:id/dispose/credit-note`  | `accounts.post`                           | Take a sold asset back with the credit note given to its buyer             |
| `POST`   | `/admin/accounts/assets/:id/correct`              | `accounts.post`                           | Move the cost of an asset entered by mistake to the right ledger           |

## Admin accounts: bills and invoices routes

| Method   | Route                                                | Access                                                          | Purpose                                                                                         |
| -------- | ---------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `GET`    | `/admin/expense-bills/:id/parcels`                   | `accounts.index` or `expense_bill.create`                       | A delivery partner’s bill and a page of the parcels it is linked to                             |
| `GET`    | `/admin/expense-bills/:id/parcels/candidates`        | `accounts.index` or `expense_bill.create`                       | Parcels no bill lists yet, to pick by hand                                                      |
| `POST`   | `/admin/expense-bills/:id/parcels/import`            | `expense_bill.create`                                           | Begin with a partner’s list of any length, to be matched to parcels by tracking number          |
| `POST`   | `/admin/expense-bills/:id/parcels/pick`              | `expense_bill.create`                                           | Add parcels to the bill by hand                                                                 |
| `POST`   | `/admin/expense-bills/:id/parcels/reason`            | `expense_bill.create`                                           | Why a row of the list matches no parcel                                                         |
| `POST`   | `/admin/expense-bills/:id/parcels/mode`              | `expense_bill.create`                                           | Keep the bill as one sum, or match its parcels                                                  |
| `GET`    | `/admin/accounts/shipping-month`                     | `accounts.index`                                                | Shipping charged on our invoices against partners’ bills                                        |
| `GET`    | `/admin/expense-bills`                               | `accounts.index` or `expense_bill.create` or `purchase.payment` | Expense bills                                                                                   |
| `GET`    | `/admin/expense-bills/form`                          | `accounts.index` or `expense_bill.create`                       | Locations and expense ledgers for the form                                                      |
| `GET`    | `/admin/expense-bills/reverse-charge-rules`          | `expense_bill.create`                                           | The services a supplier with no GSTIN may bill on which we pay the GST, on a date at a location |
| `GET`    | `/admin/expense-bills/:id`                           | `accounts.index` or `expense_bill.create`                       | One expense bill                                                                                |
| `POST`   | `/admin/expense-bills`                               | `expense_bill.create`                                           | Save a new expense bill as a draft                                                              |
| `PUT`    | `/admin/expense-bills/:id`                           | `expense_bill.create`                                           | Change a draft expense bill                                                                     |
| `POST`   | `/admin/expense-bills/:id/post`                      | `accounts.post`                                                 | Post an expense bill to the books                                                               |
| `GET`    | `/admin/expense-bills/:id/payment-vouchers`          | `accounts.index` or `expense_bill.create`                       | The payment vouchers that paid a bill                                                           |
| `POST`   | `/admin/expense-bills/:id/pay`                       | `purchase.payment`                                              | Pay an expense bill; its payment voucher is issued                                              |
| `GET`    | `/admin/expense-bills/:id/attachments`               | `accounts.index` or `expense_bill.create`                       | The bill's files with links                                                                     |
| `POST`   | `/admin/expense-bills/:id/attachments`               | `expense_bill.create`                                           | Keep files with a bill                                                                          |
| `POST`   | `/admin/expense-bills/:id/credit-notes`              | `accounts.edit`                                                 | Record the supplier's credit note on a bill                                                     |
| `POST`   | `/admin/expense-bills/:id/credit-notes/:noteId/undo` | `accounts.edit`                                                 | Undo a supplier's credit note recorded wrongly on a bill: its entry is turned round             |
| `POST`   | `/admin/expense-bills/:id/set-off`                   | `accounts.edit`                                                 | Set a bill against the supplier's advance                                                       |
| `POST`   | `/admin/expense-bills/:id/set-offs/:entryId/undo`    | `accounts.edit`                                                 | Undo a set-off against the advance: its entry is turned round and the bill is owed again        |
| `POST`   | `/admin/expense-bills/:id/cancel`                    | `accounts.post`                                                 | Cancel an expense bill (a posted one is reversed)                                               |
| `GET`    | `/admin/suppliers/:id/prepayments`                   | `accounts.index`                                                | Advances held and prepaid recharges                                                             |
| `POST`   | `/admin/suppliers/:id/advances`                      | `accounts.edit`                                                 | Pay a supplier before their bill                                                                |
| `POST`   | `/admin/suppliers/:id/prepaid-use`                   | `accounts.edit`                                                 | Used this month of a prepaid recharge                                                           |
| `POST`   | `/admin/suppliers/:id/prepaid-use/:useId/undo`       | `accounts.edit`                                                 | Undo a use of a prepaid recharge: its entry is turned round and the recharge is prepaid again   |
| `GET`    | `/admin/accounts/fee-invoices`                       | `accounts.index`                                                | Providers' monthly fee invoices                                                                 |
| `GET`    | `/admin/accounts/fee-invoices/booked`                | `accounts.index`                                                | What a provider's month of payouts booked                                                       |
| `POST`   | `/admin/accounts/fee-invoices`                       | `accounts.edit`                                                 | Save a fee invoice as typed                                                                     |
| `POST`   | `/admin/accounts/fee-invoices/:id/match`             | `accounts.edit`                                                 | Match a fee invoice: post what it still has to                                                  |
| `POST`   | `/admin/accounts/fee-invoices/:id/unmatch`           | `accounts.edit`                                                 | Undo a fee invoice’s match: what it posted is turned round and it can be matched again          |
| `GET`    | `/admin/accounts/self-invoices`                      | `accounts.index`                                                | Self-invoices by the day received, with every chip counted                                      |
| `GET`    | `/admin/accounts/self-invoices/form`                 | `accounts.index`                                                | Suppliers without a GSTIN and the reverse-charge list                                           |
| `POST`   | `/admin/accounts/self-invoices`                      | `accounts.post`                                                 | Save a reverse-charge supply as a draft                                                         |
| `POST`   | `/admin/accounts/self-invoices/issue`                | `accounts.post`                                                 | Make a self-invoice and issue it in one step (SI number and posting)                            |
| `GET`    | `/admin/accounts/self-invoices/:id`                  | `accounts.index`                                                | One self-invoice                                                                                |
| `PUT`    | `/admin/accounts/self-invoices/:id`                  | `accounts.post`                                                 | Save a draft self-invoice                                                                       |
| `DELETE` | `/admin/accounts/self-invoices/:id`                  | `accounts.post`                                                 | Delete a draft self-invoice                                                                     |
| `POST`   | `/admin/accounts/self-invoices/:id/issue`            | `accounts.post`                                                 | Issue a self-invoice (SI number and posting)                                                    |
| `POST`   | `/admin/accounts/self-invoices/:id/pay`              | `purchase.payment`                                              | Pay the supplier and issue the payment voucher                                                  |
| `GET`    | `/admin/accounts/self-invoices/:id/attachments`      | `accounts.index`                                                | The self-invoice's files with links                                                             |
| `POST`   | `/admin/accounts/self-invoices/:id/attachments`      | `accounts.edit`                                                 | Keep files with a self-invoice                                                                  |
| `POST`   | `/admin/accounts/self-invoices/:id/cancel`           | `accounts.post`                                                 | Cancel an unpaid self-invoice (super admin)                                                     |
| `GET`    | `/admin/accounts/self-invoices/:id/payment-vouchers` | `accounts.index`                                                | The payment vouchers of a self-invoice                                                          |
| `GET`    | `/admin/accounts/self-invoices/:id/log`              | `accounts.index`                                                | A self-invoice’s edit log                                                                       |
| `GET`    | `/admin/accounts/self-invoices/:id/pdf`              | `accounts.index`                                                | A self-invoice as a PDF                                                                         |
| `GET`    | `/admin/accounts/payment-vouchers`                   | `accounts.index`                                                | Payment vouchers by date, with every chip counted                                               |
| `GET`    | `/admin/accounts/payment-vouchers/:id`               | `accounts.index`                                                | One payment voucher                                                                             |
| `GET`    | `/admin/accounts/payment-vouchers/:id/log`           | `accounts.index`                                                | A payment voucher’s edit log                                                                    |
| `POST`   | `/admin/accounts/payment-vouchers/:id/cancel`        | `purchase.payment`                                              | Cancel a payment voucher (super admin, month open)                                              |
| `GET`    | `/admin/accounts/payment-vouchers/:id/pdf`           | `accounts.index`                                                | A payment voucher as a PDF                                                                      |
| `POST`   | `/admin/purchases/entries/:id/pay-with-voucher`      | `purchase.payment`                                              | Record a payment and issue its voucher                                                          |
| `GET`    | `/admin/purchases/entries/:id/payment-vouchers`      | `purchase.index`                                                | The payment vouchers of a purchase entry                                                        |

## Admin accounts: files brought in routes

[Files of any size](/backend/file-imports): the record a file is for begins its import on a route of its own, and these routes serve every kind from then on.

| Method | Route                                      | Access                | Purpose                                                                 |
| ------ | ------------------------------------------ | --------------------- | ----------------------------------------------------------------------- |
| `GET`  | `/admin/file-imports`                      | `expense_bill.create` | Your files that wait for you, have stopped or ended within the last day |
| `GET`  | `/admin/file-imports/:id`                  | `expense_bill.create` | How a file that is brought in stands                                    |
| `GET`  | `/admin/file-imports/:id/rows`             | `expense_bill.create` | Its rows with a mark, those that need an answer first                   |
| `POST` | `/admin/file-imports/:id/parts`            | `expense_bill.create` | Signed addresses for the next parts of the file                         |
| `POST` | `/admin/file-imports/:id/file-finished`    | `expense_bill.create` | All of the file has arrived: read it                                    |
| `POST` | `/admin/file-imports/:id/columns`          | `expense_bill.create` | Which heading holds what                                                |
| `POST` | `/admin/file-imports/:id/rows/:row/answer` | `expense_bill.create` | What a row that needs an answer is to be                                |
| `POST` | `/admin/file-imports/:id/bring-in`         | `expense_bill.create` | Bring its rows in, or try the last step again                           |
| `POST` | `/admin/file-imports/:id/choose-again`     | `expense_bill.create` | Back to the choices after a refused last step                           |
| `POST` | `/admin/file-imports/:id/give-up`          | `expense_bill.create` | Give it up: everything it wrote is taken away                           |
| `POST` | `/admin/file-imports/:id/undo`             | `expense_bill.create` | Take back a file that was brought in                                    |

## Admin accounts: GST and TDS routes

| Method | Route                                                | Access                                                         | Purpose                                                                                              |
| ------ | ---------------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `GET`  | `/admin/accounts/gov-corrections`                    | `accounts.index`                                               | Government corrections, with every chip counted                                                      |
| `POST` | `/admin/accounts/gov-corrections`                    | `accounts.post`                                                | Add a correction filed with or demanded by the government                                            |
| `GET`  | `/admin/accounts/gov-corrections/:id`                | `accounts.index`                                               | One correction with its entries and history                                                          |
| `PUT`  | `/admin/accounts/gov-corrections/:id`                | `accounts.post`                                                | Change a correction, its status or its appeal                                                        |
| `POST` | `/admin/accounts/gov-corrections/:id/payments`       | `accounts.post`                                                | Add a payment, a payment under protest or a refund                                                   |
| `POST` | `/admin/accounts/gov-corrections/:id/decision`       | `accounts.lock`                                                | Record the decision on an appeal                                                                     |
| `GET`  | `/admin/accounts/gst/annual`                         | `accounts.index`                                               | GSTR-9 and the monthly returns against the books                                                     |
| `GET`  | `/admin/accounts/gst/annual/years`                   | `accounts.index`                                               | GST’s financial year today falls in and the three before it, each with its days                      |
| `POST` | `/admin/accounts/gst/annual/notes`                   | `accounts.edit`                                                | Why a GSTR-9 table differs from the books                                                            |
| `GET`  | `/admin/accounts/gst/bill-credit/purchase-entry/:id` | `purchase.index` or `accounts.index`                           | The credit a GST return claimed on a purchase entry                                                  |
| `GET`  | `/admin/accounts/gst/bill-credit/expense-bill/:id`   | `accounts.index`                                               | The credit a GST return claimed on an expense bill                                                   |
| `GET`  | `/admin/accounts/gst/by-month`                       | `accounts.index`                                               | Input and output tax by month for a GSTIN                                                            |
| `GET`  | `/admin/accounts/gst/lapsed-credit`                  | `accounts.index`                                               | Credit lost under s.16(4) by GSTIN and GST year                                                      |
| `POST` | `/admin/accounts/gst/lapsed-credit`                  | `accounts.post`                                                | Write a bill’s lost GST credit off to an expense                                                     |
| `GET`  | `/admin/accounts/gst/opening`                        | `accounts.index`                                               | The credit a GSTIN’s first GSTR-3B here starts from                                                  |
| `POST` | `/admin/accounts/gst/opening`                        | `accounts.edit`                                                | Record the credit ledger after the last return filed elsewhere                                       |
| `GET`  | `/admin/accounts/gst/rates`                          | `purchase.index` or `accounts.index`                           | The GST rates in force on a day, from the RS-GST rule set                                            |
| `GET`  | `/admin/accounts/gst/hsn-rates`                      | `purchase.index` or `purchase_order.index` or `accounts.index` | GST rates by HSN and price band on a day (RS-HSN-RATES)                                              |
| `GET`  | `/admin/accounts/gst/returns/calendar`               | `accounts.index`                                               | A GSTIN’s returns with due dates and status                                                          |
| `POST` | `/admin/accounts/gst/returns`                        | `accounts.edit`                                                | Prepare a return from the books                                                                      |
| `POST` | `/admin/accounts/gst/returns/filed-outside`          | `accounts.post`                                                | Record a return filed outside the app with the figures that were filed                               |
| `GET`  | `/admin/accounts/gst/returns/reversal-grounds`       | `accounts.index`                                               | The grounds input credit can be taken back on                                                        |
| `GET`  | `/admin/accounts/gst/returns/:id`                    | `accounts.index`                                               | A prepared return with its tables and checks                                                         |
| `GET`  | `/admin/accounts/gst/returns/:id/changes`            | `accounts.index`                                               | What changed in the books since a draft                                                              |
| `POST` | `/admin/accounts/gst/returns/:id/step`               | `accounts.post`                                                | Accountant checked, or approved by the CA                                                            |
| `POST` | `/admin/accounts/gst/returns/:id/set-off`            | `accounts.post`                                                | Post a GSTR-3B’s set-off and challan payment                                                         |
| `POST` | `/admin/accounts/gst/returns/:id/distribute`         | `accounts.post`                                                | Post an approved GSTR-6’s distribution to each GSTIN                                                 |
| `POST` | `/admin/accounts/gst/returns/:id/postings/undo`      | `accounts.post`                                                | Undo a return’s set-off, challan or distribution while the return is not marked filed                |
| `GET`  | `/admin/accounts/gst/2b`                             | `accounts.index`                                               | A month’s GSTR-2B against our purchases                                                              |
| `POST` | `/admin/accounts/gst/2b`                             | `accounts.edit`                                                | Import the GSTR-2B file from the portal                                                              |
| `POST` | `/admin/accounts/gst/2b/decisions`                   | `accounts.edit`                                                | Record what was done on the portal for a 2B line                                                     |
| `GET`  | `/admin/accounts/tds/choices`                        | `accounts.index` or `purchase.payment`                         | The TDS sections a payment on a day can deduct under                                                 |
| `GET`  | `/admin/accounts/tds/from-us`                        | `accounts.index` or `order.payment` or `business.settle`       | The TDS sections a customer can have deducted under from what it paid us on a day                    |
| `GET`  | `/admin/accounts/tds/quote`                          | `accounts.index` or `purchase.payment`                         | Whether TDS applies to a payment, its rate and amount                                                |
| `GET`  | `/admin/accounts/tds/payable`                        | `accounts.index`                                               | TDS payable by month and section, with challans                                                      |
| `POST` | `/admin/accounts/tds/challans`                       | `accounts.edit`                                                | Record a challan paying a month’s TDS                                                                |
| `POST` | `/admin/accounts/tds/challans/:id/undo`              | `accounts.edit`                                                | Undo a challan recorded wrongly: its entry is turned round and its deductions are free again         |
| `GET`  | `/admin/accounts/tds/26q`                            | `accounts.index`                                               | A quarter’s deductions for the 26Q                                                                   |
| `GET`  | `/admin/accounts/tds/filings`                        | `accounts.index`                                               | Where a quarter’s TDS return stands: what one filed on a day holds, and what came after the last one |
| `POST` | `/admin/accounts/tds/filings`                        | `accounts.edit`                                                | Mark a quarter’s TDS return, or a correction of it, as filed on the income-tax portal                |
| `GET`  | `/admin/accounts/tds/interest-rates`                 | `accounts.index`                                               | The interest rates on TDS deducted or paid late in force on a day                                    |
| `GET`  | `/admin/accounts/tds/quarters`                       | `accounts.index`                                               | The TDS return periods of this income-tax year and the one before, each with its days                |
| `GET`  | `/admin/accounts/tds/receivable`                     | `accounts.index`                                               | TDS customers deducted from us                                                                       |
| `POST` | `/admin/accounts/tds/receivable/import`              | `accounts.edit`                                                | Tick "In 26AS" from a 26AS or AIS file                                                               |
| `POST` | `/admin/accounts/tds/receivable/:id/26as`            | `accounts.edit`                                                | Tick that a deduction shows in our 26AS                                                              |

## Admin accounts: reports routes

| Method   | Route                                              | Access           | Purpose                                                                                                |
| -------- | -------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------ |
| `GET`    | `/admin/accounts/trial-balance`                    | `accounts.index` | A trial balance as at a day: the year’s figures, before closing on a year’s last day                   |
| `GET`    | `/admin/accounts/export`                           | `accounts.index` | Export the books for the CA or another program                                                         |
| `GET`    | `/admin/accounts/reports/caro-stock`               | `accounts.index` | Stock counts against CARO 3(ii)(a)’s line, where CARO applies                                          |
| `GET`    | `/admin/accounts/reports/cash-paid-over-limit`     | `accounts.index` | Cash paid to one person above the day’s income-tax limit in a year, with the exception picked for each |
| `GET`    | `/admin/accounts/reports/customer-money`           | `accounts.index` | Every customer’s money we hold, tied to the books                                                      |
| `GET`    | `/admin/accounts/reports/catalogue`                | `accounts.index` | The kinds of data and their fields                                                                     |
| `POST`   | `/admin/accounts/reports/run`                      | `accounts.index` | A report’s table for a period                                                                          |
| `GET`    | `/admin/accounts/reports/saved`                    | `accounts.index` | Saved reports this person may open                                                                     |
| `GET`    | `/admin/accounts/reports/saved/:id`                | `accounts.index` | A saved report                                                                                         |
| `POST`   | `/admin/accounts/reports/saved`                    | `accounts.index` | Save a report as a template                                                                            |
| `PUT`    | `/admin/accounts/reports/saved/:id`                | `accounts.index` | Change a saved report (its maker only)                                                                 |
| `DELETE` | `/admin/accounts/reports/saved/:id`                | `accounts.index` | Delete a saved report (its maker only)                                                                 |
| `GET`    | `/admin/accounts/reports/small-supplier-dues`      | `accounts.index` | Unpaid to micro and small suppliers at the end of a year, each bill with its last legal day            |
| `GET`    | `/admin/accounts/reports/ageing/:side`             | `accounts.index` | Customer or supplier outstanding with ageing                                                           |
| `GET`    | `/admin/accounts/reports/audit`                    | `accounts.lock`  | Every change across the books in a period                                                              |
| `GET`    | `/admin/accounts/reports/cash-flow`                | `accounts.index` | Cash flow for a period, indirect method                                                                |
| `GET`    | `/admin/accounts/reports/ratios`                   | `accounts.index` | The usual ratios for a period                                                                          |
| `GET`    | `/admin/accounts/reports/pl-by-location`           | `accounts.index` | Profit and loss for a period by location                                                               |
| `GET`    | `/admin/accounts/reports/pl-by-location/:format`   | `accounts.index` | Profit and loss by location as a PDF or an Excel file                                                  |
| `GET`    | `/admin/accounts/reports/statements/:kind/:format` | `accounts.index` | A balance sheet or profit and loss as a PDF or an Excel file                                           |
| `GET`    | `/admin/accounts/reports/statements/:kind`         | `accounts.index` | Balance sheet as at a day or profit and loss for a period                                              |
| `GET`    | `/admin/accounts/reports/form-3cd-quantities`      | `accounts.index` | Quantities of goods traded in a year, with whether a tax audit applies (Form 3CD clause 35)            |

## Admin FX and payment method routes

| Method | Route                                   | Access           | Purpose                                                                        |
| ------ | --------------------------------------- | ---------------- | ------------------------------------------------------------------------------ |
| `GET`  | `/admin/fx`                             | `currency.index` | Rate source, markup, daily fetch and every currency’s rate                     |
| `POST` | `/admin/fx/settings`                    | `currency.edit`  | Save the rate source, the daily fetch and (super admin only) the PayPal markup |
| `POST` | `/admin/fx/currencies/:code`            | `currency.edit`  | Type a rate (₹ per unit) or switch a currency on or off                        |
| `POST` | `/admin/fx/fetch-now`                   | `currency.edit`  | Fetch today’s rates now from ExchangeRate-API                                  |
| `GET`  | `/admin/payments/routing`               | `setting.index`  | Which gateway takes each currency, and whether keys are set                    |
| `POST` | `/admin/payments/routing`               | `setting.edit`   | Choose the active INR gateway, PayPal, test mode and popups                    |
| `GET`  | `/admin/payment-methods`                | `setting.index`  | Payment methods and what is inside each                                        |
| `GET`  | `/admin/payment-methods/choices`        | Admin session    | The methods and instruments a payment screen offers                            |
| `GET`  | `/admin/payment-methods/providers`      | Admin session    | Card machine providers or couriers whose payouts are imported                  |
| `POST` | `/admin/payment-methods`                | `setting.edit`   | Add a method, or a row inside one                                              |
| `POST` | `/admin/payment-methods/:id`            | `setting.edit`   | Save a row, or move it                                                         |
| `POST` | `/admin/payment-methods/:id/fees`       | `setting.edit`   | Who sends its fee invoices, where charges go                                   |
| `POST` | `/admin/payment-methods/:id/bank`       | `setting.edit`   | The bank a row pays into, from a day                                           |
| `POST` | `/admin/payment-methods/:id/bank/clear` | `setting.edit`   | Take the bank from the level above again                                       |
| `POST` | `/admin/payment-methods/:id/remove`     | `setting.edit`   | Remove a row no payment used                                                   |

## Admin payroll routes

Payroll runs, employees, pay revisions, attendance and the worklist.

| Method   | Route                                                                  | Access                                    | Purpose                                                                                                    |
| -------- | ---------------------------------------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `GET`    | `/admin/attendance/calendars/org`                                      | `attendance.index` or `attendance.export` | The organisation calendar’s days (K A)                                                                     |
| `GET`    | `/admin/attendance/calendars/person/:employeeId`                       | `attendance.index` or `attendance.export` | A person’s calendar (K A)                                                                                  |
| `GET`    | `/admin/attendance/me/calendar`                                        | `attendance.use`                          | My calendar (K A)                                                                                          |
| `POST`   | `/admin/attendance/me/days/:day/ask`                                   | `attendance.use`                          | Ask for a change to one of my past days (K A)                                                              |
| `DELETE` | `/admin/attendance/me/days/:day/ask`                                   | `attendance.use`                          | Withdraw what I asked for on a day (K A)                                                                   |
| `GET`    | `/admin/attendance/me`                                                 | `attendance.use`                          | My attendance: today, the month and leave left                                                             |
| `POST`   | `/admin/attendance/me/in`                                              | `attendance.use`                          | Mark my day in                                                                                             |
| `POST`   | `/admin/attendance/me/out`                                             | `attendance.use`                          | Mark my day out                                                                                            |
| `GET`    | `/admin/attendance/me/:month`                                          | `attendance.use`                          | My month’s days                                                                                            |
| `POST`   | `/admin/attendance/me/leave`                                           | `attendance.use`                          | Ask for leave                                                                                              |
| `GET`    | `/admin/attendance/leave/:employeeId`                                  | `attendance.index`                        | Someone’s leave left by type                                                                               |
| `POST`   | `/admin/attendance/leave/:employeeId`                                  | `attendance.index`                        | Apply leave for someone, or ask for it                                                                     |
| `GET`    | `/admin/attendance/grid`                                               | `attendance.index` or `attendance.export` | A store’s month, day by day                                                                                |
| `PUT`    | `/admin/attendance/days/:employeeId/:day`                              | `attendance.index`                        | Change a day, or ask for the change                                                                        |
| `POST`   | `/admin/attendance/lock/:month`                                        | `attendance.edit`                         | Lock a month from the days, for the payroll run                                                            |
| `GET`    | `/admin/attendance/stores`                                             | `attendance.index` or `attendance.export` | The stores in my charge                                                                                    |
| `GET`    | `/admin/attendance/pending`                                            | `attendance.approve`                      | Days waiting on approval                                                                                   |
| `POST`   | `/admin/attendance/days/:employeeId/:day/approve`                      | `attendance.approve`                      | Approve a waiting change                                                                                   |
| `POST`   | `/admin/attendance/days/:employeeId/:day/reject`                       | `attendance.approve`                      | Turn down a waiting change                                                                                 |
| `GET`    | `/admin/attendance/calendar`                                           | `attendance.index` or `attendance.export` | Days marked on a location’s calendar                                                                       |
| `POST`   | `/admin/attendance/calendar/:day`                                      | `attendance.edit`                         | Mark an extra working day or a closure                                                                     |
| `DELETE` | `/admin/attendance/calendar/:locationId/:day`                          | `attendance.edit`                         | Take a mark off a calendar day                                                                             |
| `POST`   | `/admin/attendance/everyone/:locationId/:day`                          | `attendance.edit`                         | Mark everyone without a mark on a day                                                                      |
| `POST`   | `/admin/attendance/biometric`                                          | `attendance.edit`                         | Preview, then mark, a month from the biometric machine’s report                                            |
| `GET`    | `/admin/attendance/penalties`                                          | `attendance.index` or `attendance.export` | A store’s penalties for a month                                                                            |
| `POST`   | `/admin/attendance/penalties/:employeeId/:month`                       | `attendance.index`                        | Correct a month’s penalties, or ask to                                                                     |
| `POST`   | `/admin/attendance/penalties/:employeeId/:month/:correctionId/approve` | `attendance.approve`                      | Approve a waiting penalty correction                                                                       |
| `POST`   | `/admin/attendance/penalties/:employeeId/:month/:correctionId/reject`  | `attendance.approve`                      | Turn down a waiting penalty correction                                                                     |
| `GET`    | `/admin/payroll/employees/logins`                                      | `payroll.edit`                            | The logins an employee can be linked to, each with the employee it is linked to already                    |
| `GET`    | `/admin/payroll/employees/:id/form16`                                  | `payroll.index`                           | The years a person’s Form 16 Part B can be made for                                                        |
| `GET`    | `/admin/payroll/employees/:id/form16/:year`                            | `payroll.index`                           | A person’s Form 16 Part B for a year, as a PDF                                                             |
| `GET`    | `/admin/payroll/increment-plans`                                       | `payroll.index`                           | Increment plans saved by name                                                                              |
| `PUT`    | `/admin/payroll/increment-plans`                                       | `payroll.edit`                            | Save an increment plan by its name                                                                         |
| `DELETE` | `/admin/payroll/increment-plans/:id`                                   | `payroll.edit`                            | Remove an increment plan                                                                                   |
| `POST`   | `/admin/payroll/increments/preview`                                    | `payroll.edit`                            | Work out an increment cycle                                                                                |
| `POST`   | `/admin/payroll/increments/accept`                                     | `payroll.edit`                            | Accept an increment cycle’s rows                                                                           |
| `GET`    | `/admin/attendance/me/leave/form`                                      | `attendance.use`                          | My leave form: types, balance, requests (L A)                                                              |
| `POST`   | `/admin/attendance/me/leave/requests`                                  | `attendance.use`                          | Ask for leave, days apart or together (L A)                                                                |
| `DELETE` | `/admin/attendance/me/leave/requests/:day`                             | `attendance.use`                          | Withdraw my waiting leave request (L A)                                                                    |
| `GET`    | `/admin/attendance/leave/:employeeId/form`                             | `attendance.index`                        | Someone’s leave form (L A)                                                                                 |
| `POST`   | `/admin/attendance/leave/:employeeId/requests`                         | `attendance.index`                        | Apply leave for someone, or ask for it (L A)                                                               |
| `DELETE` | `/admin/attendance/leave/:employeeId/requests/:day`                    | `attendance.index`                        | Withdraw a leave request I asked for (L A)                                                                 |
| `GET`    | `/admin/payroll/opening-pay`                                           | `payroll.index`                           | The months before the books start to bring pay in for, and what is brought in against the opening balances |
| `GET`    | `/admin/payroll/rules`                                                 | `payroll.index`                           | Payroll rule versions, oldest first                                                                        |
| `GET`    | `/admin/payroll/rules/pt-year-cap`                                     | `payroll.index`                           | The yearly most of professional tax on a day                                                               |
| `POST`   | `/admin/payroll/rules`                                                 | `accounts.lock`                           | Add a dated payroll rule version                                                                           |
| `GET`    | `/admin/payroll/schemes/:month`                                        | `payroll.index`                           | Which schemes apply in a month                                                                             |
| `GET`    | `/admin/payroll/structures`                                            | `payroll.index`                           | Salary structure templates                                                                                 |
| `POST`   | `/admin/payroll/structures/preview`                                    | `payroll.index`                           | What a structure gives on a monthly pay, or on a yearly CTC                                                |
| `POST`   | `/admin/payroll/structures`                                            | `payroll.edit`                            | Add a salary structure template                                                                            |
| `PUT`    | `/admin/payroll/structures/:id`                                        | `payroll.edit`                            | Change a salary structure template                                                                         |
| `GET`    | `/admin/payroll/runs/:month/payslips/:employeeId`                      | `payroll.index`                           | One person’s payslip for a month                                                                           |
| `GET`    | `/admin/payroll/runs/:month/payslips.pdf`                              | `payroll.index`                           | A run’s payslips, or one person’s, as a PDF                                                                |
| `GET`    | `/admin/payroll/statutory`                                             | `payroll.index`                           | Statutory returns due and filed                                                                            |
| `GET`    | `/admin/payroll/statutory/:kind/:period/file`                          | `payroll.index`                           | The file a portal takes for a return                                                                       |
| `POST`   | `/admin/payroll/statutory/:kind/:period/filed`                         | `payroll.post`                            | Mark a statutory return filed                                                                              |
| `GET`    | `/admin/payroll/advances`                                              | `payroll.index`                           | Advances given, with their schedules                                                                       |
| `GET`    | `/admin/payroll/advances/:employeeId`                                  | `payroll.index`                           | One person’s advance schedule                                                                              |
| `GET`    | `/admin/payroll/overpayments`                                          | `payroll.index`                           | People paid in a month already run for more days than they were employed                                   |
| `POST`   | `/admin/payroll/overpayments/:month/:employeeId`                       | `payroll.post`                            | Record money paid over for a month already run, recovered like an advance                                  |
| `POST`   | `/admin/payroll/overpayments/settle/:employeeId`                       | `payroll.post`                            | Money paid over to someone who has left: received back, or written off with the reason                     |
| `POST`   | `/admin/payroll/advances/:employeeId`                                  | `payroll.post`                            | Give an advance, paid from cash or bank                                                                    |
| `POST`   | `/admin/payroll/advances/:employeeId/:advanceId/undo`                  | `payroll.post`                            | Undo an advance given by mistake, with a reason, while no payroll has taken any of it back                 |
| `GET`    | `/admin/payroll/employees`                                             | `payroll.index`                           | Employees, numbers masked unless the person may see them                                                   |
| `POST`   | `/admin/payroll/employees`                                             | `payroll.edit`                            | Add an employee                                                                                            |
| `PUT`    | `/admin/payroll/employees/:id`                                         | `payroll.edit`                            | Change an employee                                                                                         |
| `GET`    | `/admin/payroll/employees/:id/income-tax/:month`                       | `payroll.index`                           | An employee’s year of income tax worked both ways                                                          |
| `GET`    | `/admin/payroll/bonus/:year`                                           | `payroll.index`                           | The year’s statutory bonus per person                                                                      |
| `POST`   | `/admin/payroll/bonus/:year/pay`                                       | `payroll.post`                            | Pay what is left of a year’s statutory bonus                                                               |
| `POST`   | `/admin/payroll/bonus/:year/undo`                                      | `payroll.post`                            | Undo one payment of a year’s bonus, with a reason                                                          |
| `GET`    | `/admin/payroll/attendance/:month`                                     | `payroll.index`                           | A month’s attendance                                                                                       |
| `PUT`    | `/admin/payroll/attendance/:month`                                     | `payroll.edit`                            | Save or lock a month’s attendance                                                                          |
| `GET`    | `/admin/payroll/runs`                                                  | `payroll.index`                           | Payroll runs                                                                                               |
| `GET`    | `/admin/payroll/runs/:month`                                           | `payroll.index`                           | A month’s payroll run, or null                                                                             |
| `POST`   | `/admin/payroll/runs/:month`                                           | `payroll.edit`                            | Prepare a month’s payroll from its attendance                                                              |
| `POST`   | `/admin/payroll/runs/:month/step`                                      | `payroll.approve` or `payroll.post`       | Approve, post or pay a month’s payroll                                                                     |
| `POST`   | `/admin/payroll/runs/:month/posting/undo`                              | `payroll.post`                            | Undo a posted month’s posting while it is not paid: its entry is turned round and it is approved again     |
| `POST`   | `/admin/payroll/runs/:month/keep-figures`                              | `payroll.edit`                            | Keep a published run’s edited figures as the salary                                                        |
| `PUT`    | `/admin/payroll/runs/:month/rows/:employeeId/edits`                    | `payroll.edit`                            | Edit a payslip on a draft run                                                                              |
| `POST`   | `/admin/payroll/employees/:id/revision/preview`                        | `payroll.edit`                            | Work out a pay revision                                                                                    |
| `GET`    | `/admin/payroll/employees/:id/revision/letters`                        | `payroll.index`                           | The revision letters issued to a person                                                                    |
| `GET`    | `/admin/payroll/employees/:id/revision/letter/:from`                   | `payroll.index`                           | The revision letter for a saved revision, as a PDF                                                         |
| `POST`   | `/admin/payroll/employees/:id/revision`                                | `payroll.edit`                            | Accept a pay revision                                                                                      |
| `GET`    | `/admin/payroll/statutory/late`                                        | `payroll.index`                           | Employees’ PF and ESI of a year with the day each was paid: the s.36(1)(va) list                           |
| `POST`   | `/admin/payroll/statutory/:kind/:period/paid`                          | `payroll.post`                            | Pay a PF, ESI, professional tax or welfare fund return                                                     |
| `POST`   | `/admin/payroll/statutory/:kind/:period/paid/undo`                     | `payroll.post`                            | Undo a statutory payment recorded wrongly: its entry is turned round and it can be recorded again          |
| `GET`    | `/admin/accounts/statutory-dues`                                       | `accounts.index`                          | GST, TDS and payroll payments and returns due, overdue or soon, and a missing TAN                          |
| `POST`   | `/admin/payroll/wage-notices/preview`                                  | `accounts.lock`, `payroll.index`          | Who is below a State’s new minimum wages                                                                   |
| `POST`   | `/admin/payroll/wage-notices`                                          | `accounts.lock`, `payroll.index`          | Save a State’s minimum-wage notice                                                                         |
| `GET`    | `/admin/payroll/wage-notices/:id`                                      | `payroll.index`                           | A saved minimum-wage notice and who is still below it                                                      |
| `GET`    | `/admin/worklist`                                                      | Admin session (permission-aware)          | Everything waiting on me                                                                                   |
| `GET`    | `/admin/worklist/count`                                                | Admin session (permission-aware)          | How many items wait on me, for the bell                                                                    |
| `POST`   | `/admin/worklist/:id/approve`                                          | Admin session (permission-aware)          | Answer a yes-or-no row with ✓                                                                              |
| `POST`   | `/admin/worklist/:id/reject`                                           | Admin session (permission-aware)          | Answer a yes-or-no row with ✕, with a reason                                                               |
| `GET`    | `/admin/worklist/mine`                                                 | Admin session (permission-aware)          | What I asked for that still waits                                                                          |

## Admin sales commission routes

Commission rule sets and where they apply (Settings › Commission rules), the counter's Sold by list, a counter bill's salesman, and the commission statements (Payroll › Sales commission, My commission). Every write to a rule set or to Where commission rules apply names the revision it started from; a stale write answers `409` with who changed it and when. Pre-made rule sets answer `403` to a save, an activation or a delete.

| Method   | Route                                                 | Access                                              | Purpose                                                                                    |
| -------- | ----------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `GET`    | `/admin/commission/rule-sets`                         | `payroll.index` or `payroll.edit` or `payroll.post` | Every commission rule set, pre-made and own, with where each is used                       |
| `POST`   | `/admin/commission/rule-sets`                         | `payroll.edit` or `payroll.post`                    | Start a commission rule set: blank, or a copy of another                                   |
| `POST`   | `/admin/commission/try`                               | `payroll.edit` or `payroll.post`                    | Work a rule set body out on a sale of real products, without saving anything               |
| `GET`    | `/admin/commission/rule-sets/:id`                     | `payroll.index` or `payroll.edit` or `payroll.post` | A commission rule set with its versions, its checks and where it is used                   |
| `PUT`    | `/admin/commission/rule-sets/:id`                     | `payroll.edit` or `payroll.post`                    | Save a commission rule set’s working copy; the active version keeps working                |
| `POST`   | `/admin/commission/rule-sets/:id/activate`            | `payroll.post`                                      | Make the saved working copy the next active version, after the checks and test sales       |
| `DELETE` | `/admin/commission/rule-sets/:id`                     | `payroll.post`                                      | Delete a commission rule set that no shop or exception uses                                |
| `GET`    | `/admin/commission/where`                             | `payroll.index` or `payroll.edit` or `payroll.post` | Where commission rules apply: the Sales commission switch, each shop, the exceptions       |
| `PUT`    | `/admin/commission/switch`                            | `payroll.post`                                      | Turn Sales commission on or off for the whole business                                     |
| `PUT`    | `/admin/commission/shops`                             | `payroll.post`                                      | Save each shop’s own switch and rule set                                                   |
| `POST`   | `/admin/commission/exceptions`                        | `payroll.post`                                      | Give a person or a designation their own rule set, or no commission                        |
| `PUT`    | `/admin/commission/exceptions/:id`                    | `payroll.post`                                      | Change a commission exception                                                              |
| `DELETE` | `/admin/commission/exceptions/:id`                    | `payroll.post`                                      | Remove a commission exception                                                              |
| `GET`    | `/admin/counter/salesmen`                             | `cash.count` or `order.edit`                        | The Sold by list: this shop’s own staff, by name or employee code                          |
| `GET`    | `/admin/counter/commission`                           | `cash.count`                                        | Whether commission is worked out at this shop now, and by which rule set (never an amount) |
| `PATCH`  | `/admin/orders/:orderId/salesman`                     | `order.edit`                                        | Change a counter bill’s salesman; its commission moves with it                             |
| `GET`    | `/admin/payroll/commission`                           | `payroll.index`                                     | Each person’s commission for a payroll month: earned, on hold, due, paid, taken back       |
| `GET`    | `/admin/payroll/commission/mine`                      | `attendance.use`                                    | The signed-in person’s own commission statement                                            |
| `GET`    | `/admin/payroll/commission/statements.pdf`            | `payroll.index`                                     | The commission statement of everyone the month lists, each from a new page, as a PDF       |
| `GET`    | `/admin/payroll/commission/mine/statement.pdf`        | `attendance.use`                                    | The signed-in person’s own commission statement, as a PDF                                  |
| `GET`    | `/admin/payroll/commission/:employeeId`               | `payroll.index`                                     | One person’s commission, sale by sale                                                      |
| `GET`    | `/admin/payroll/commission/:employeeId/statement.pdf` | `payroll.index`                                     | One person’s commission statement, as a PDF                                                |

## Admin Insights routes

Business Insights: charts, boards, day notes and settings. Each route needs the named `insights.*` permission.

| Method   | Route                                     | Access                          | Purpose                                                                                         |
| -------- | ----------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------- |
| `GET`    | `/admin/insights/customers/map`           | `insights.index`                | Customers State by State, placed where their orders were delivered, with their splits           |
| `GET`    | `/admin/insights/globe/places`            | `insights.index`                | Orders per continent, country, State, city or postal code, counted where they ship to           |
| `GET`    | `/admin/insights/globe/orders`            | `insights.index`, `order.index` | A place's orders, newest first, with how many it has in the dates                               |
| `GET`    | `/admin/insights/access`                  | `insights.index`                | Tabs, permissions and settings for the person asking                                            |
| `PUT`    | `/admin/insights/settings`                | `insights.manage`               | Save Settings › Insights over the revision read                                                 |
| `POST`   | `/admin/insights/rebuild`                 | `insights.manage`               | Rewrite every daily summary from the orders                                                     |
| `GET`    | `/admin/insights/notes`                   | `insights.index`                | Notes pinned to the days of a range                                                             |
| `POST`   | `/admin/insights/notes`                   | `insights.create`               | Pin a note to a day                                                                             |
| `DELETE` | `/admin/insights/notes/:id`               | `insights.create`               | Take a note off (its writer, or someone who manages Insights)                                   |
| `GET`    | `/admin/insights/charts`                  | `insights.index`                | Saved charts this person may see                                                                |
| `POST`   | `/admin/insights/charts`                  | `insights.create`               | Save a chart from the chart builder                                                             |
| `PUT`    | `/admin/insights/charts/:id`              | `insights.create`               | Change a saved chart over the revision read                                                     |
| `DELETE` | `/admin/insights/charts/:id`              | `insights.create`               | Delete a saved chart (its maker only)                                                           |
| `GET`    | `/admin/insights/boards`                  | `insights.index`                | Boards this person may see                                                                      |
| `POST`   | `/admin/insights/boards`                  | `insights.create`               | Make a board                                                                                    |
| `PUT`    | `/admin/insights/boards/:id`              | `insights.index`                | Change a board, or make it your home                                                            |
| `DELETE` | `/admin/insights/boards/:id`              | `insights.create`               | Delete a board (its maker only)                                                                 |
| `GET`    | `/admin/insights/overview`                | `insights.index`                | Tiles and their small trends for the dates and filters chosen                                   |
| `GET`    | `/admin/insights/series`                  | `insights.index`                | One figure over time, with the compare range moved onto the same days                           |
| `GET`    | `/admin/insights/breakdown`               | `insights.index`                | One figure grouped (and optionally split) by any dimension                                      |
| `GET`    | `/admin/insights/source-breakdown`        | `insights.index`                | Returns, stock, purchases or running costs grouped (and optionally split) for the chart builder |
| `GET`    | `/admin/insights/stock/restock`           | `insights.index`                | Sarees running out soon, with when and how many to order                                        |
| `GET`    | `/admin/insights/stock/stock-outs`        | `insights.index`                | Sarees sold out more than once in 90 days                                                       |
| `GET`    | `/admin/insights/stock/ageing`            | `insights.index`                | Stock by kind and time since a piece last sold                                                  |
| `GET`    | `/admin/insights/stock/cover`             | `insights.index`                | Weeks of stock by kind                                                                          |
| `GET`    | `/admin/insights/stock/sell-through`      | `insights.index`                | Share of stock sold, this season against the last                                               |
| `GET`    | `/admin/insights/stock/fabric-colour`     | `insights.index`                | Sell-through for each fabric and colour                                                         |
| `GET`    | `/admin/insights/stock/gmroi`             | `insights.index`                | Margin earned per rupee of stock, by kind                                                       |
| `GET`    | `/admin/insights/stock/missed`            | `insights.index`                | Sales missed while sold out, by kind                                                            |
| `GET`    | `/admin/insights/stock/reorder`           | `insights.index`                | One saree's stock over four months with its reorder point                                       |
| `GET`    | `/admin/insights/stock/suppliers`         | `insights.index`                | Supplier scorecard                                                                              |
| `GET`    | `/admin/insights/products/abc`            | `insights.index`                | Sarees in A, B, C and X, Y, Z                                                                   |
| `GET`    | `/admin/insights/products/rising`         | `insights.index`                | Sarees selling faster in the last two weeks                                                     |
| `GET`    | `/admin/insights/products/portfolio`      | `insights.index`                | Kinds by growth and margin                                                                      |
| `GET`    | `/admin/insights/products/basket`         | `insights.index`                | Kinds bought together                                                                           |
| `GET`    | `/admin/insights/products/order-values`   | `insights.index`                | Order bills by kind, as dots                                                                    |
| `GET`    | `/admin/insights/products/return-reasons` | `insights.index`                | Why things come back                                                                            |
| `GET`    | `/admin/insights/sales/bridge`            | `insights.index`                | Sales change split into volume, price and mix                                                   |
| `GET`    | `/admin/insights/sales/calendar`          | `insights.index`                | Sales of every day of the last year                                                             |
| `GET`    | `/admin/insights/sales/season-wheel`      | `insights.index`                | Monthly sales of three financial years                                                          |
| `GET`    | `/admin/insights/sales/festival-lift`     | `insights.index`                | How much busier each season is, in India and abroad                                             |
| `GET`    | `/admin/insights/sales/forecast`          | `insights.index`                | The next eight weeks, estimated                                                                 |
| `GET`    | `/admin/insights/sales/events`            | `insights.index`                | A sale event against what was expected without it                                               |
| `GET`    | `/admin/insights/customers/rfm`           | `insights.index`                | Customer groups by recency, frequency and money                                                 |
| `GET`    | `/admin/insights/customers/cohorts`       | `insights.index`                | Do new customers come back                                                                      |
| `GET`    | `/admin/insights/customers/repeat-gap`    | `insights.index`                | Days between first and second orders                                                            |
| `GET`    | `/admin/insights/customers/abroad`        | `insights.index`                | Sales abroad by country with PayPal fees and markup                                             |
| `GET`    | `/admin/insights/money/unit-economics`    | `insights.index`                | What one average order leaves behind                                                            |
| `GET`    | `/admin/insights/money/profit`            | `insights.index`                | From what customers paid down to profit                                                         |
| `GET`    | `/admin/insights/money/costs`             | `insights.index`                | Running costs by head                                                                           |
| `GET`    | `/admin/insights/orders/flow`             | `insights.index`                | Orders from placing to doorstep                                                                 |
| `GET`    | `/admin/insights/orders/delivery`         | `insights.index`                | Delivery days by zone                                                                           |
| `GET`    | `/admin/insights/orders/returns-by-state` | `insights.index`                | Returns and undelivered parcels by State                                                        |
| `GET`    | `/admin/insights/demand/board`            | `insights.index`                | Demand score per saree                                                                          |
| `GET`    | `/admin/insights/demand/search-misses`    | `insights.index`                | Searches that found nothing                                                                     |

## Admin export routes

| Method | Route            | Access        | Purpose                               |
| ------ | ---------------- | ------------- | ------------------------------------- |
| `POST` | `/admin/exports` | Admin session | A list or report as CSV, Excel or PDF |

## Public catalogue routes

Listing, product and home reads are cacheable for 60 seconds with `stale-while-revalidate=300`, and carry an ETag. `GET /catalog/cards`, `GET /catalog/search` and the legacy redirect list are `no-store`. `GET /catalog/search/trending` is cacheable for five minutes.

The server enforces public visibility, not the caller. Public repository calls default to the `public` audience, resolve the status filter to `live`, and return 404 for hidden products. The public routes accept no `status` parameter.

| Method | Route                                      | Access             | Purpose                                                                        |
| ------ | ------------------------------------------ | ------------------ | ------------------------------------------------------------------------------ |
| `GET`  | `/catalog/blog/posts`                      | Public             | Live posts, sticky first then newest, one page at a time                       |
| `GET`  | `/catalog/blog/posts/:slug`                | Public             | One live post by its address                                                   |
| `GET`  | `/catalog/blog/categories`                 | Public             | Live blog categories that hold a live post                                     |
| `GET`  | `/catalog/blog/tags`                       | Public             | Live blog tags that hold a live post                                           |
| `GET`  | `/catalog/search`                          | Public             | Typeahead and search results, one page at a time                               |
| `POST` | `/catalog/search/clicks`                   | Public             | Count a product opened from search results                                     |
| `GET`  | `/catalog/search/trending`                 | Public             | Products most opened from search lately                                        |
| `GET`  | `/catalog/categories`                      | Public             | Get the full category taxonomy tree                                            |
| `GET`  | `/catalog/categories/menu`                 | Public             | The shop menu, in the language asked for                                       |
| `GET`  | `/catalog/categories/:slug`                | Public             | Get a single category by slug                                                  |
| `GET`  | `/catalog/faq`                             | Public             | Live FAQ entries for one page                                                  |
| `GET`  | `/catalog/questions`                       | Public             | Answered questions for one product                                             |
| `POST` | `/catalog/questions`                       | Public             | Ask a product question                                                         |
| `GET`  | `/catalog/products`                        | Public             | List live products with filtering and pagination                               |
| `GET`  | `/catalog/products/legacy-redirects`       | Public             | Redirect rows for the storefront resolver                                      |
| `GET`  | `/catalog/products/:idOrSlug/relations`    | Public             | Saved related, upsell, cross-sell, and bought-together cards                   |
| `GET`  | `/catalog/products/:idOrSlug/trending`     | Public             | Trending in this product's categories, topped up with its bestsellers          |
| `GET`  | `/catalog/products/:idOrSlug/gallery`      | Public             | Gallery frames for quick view and the product page                             |
| `GET`  | `/catalog/products/:idOrSlug/view`         | Public             | Card and product-page read model for one live product                          |
| `GET`  | `/catalog/products/:idOrSlug`              | Public             | Get a single product by id or slug                                             |
| `POST` | `/catalog/products/:idOrSlug/stock-alerts` | Storefront session | Ask to be told when a variant can be bought                                    |
| `GET`  | `/catalog/home`                            | Public             | Homepage rails                                                                 |
| `GET`  | `/catalog/placements`                      | Public             | Category listing by placement path                                             |
| `GET`  | `/catalog/cards`                           | Public             | Live cards for a personal slug list                                            |
| `GET`  | `/catalog/recent-purchases`                | Public             | Real sales from the last day, without buyer data                               |
| `GET`  | `/catalog/seo-route`                       | Public             | Head data for one public address                                               |
| `GET`  | `/catalog/sitemap`                         | Public             | One part of the addresses for the sitemap                                      |
| `GET`  | `/catalog/share-settings`                  | Public             | The share menu's shop-wide choices                                             |
| `GET`  | `/catalog/code/:code`                      | Public             | The product slug behind a short `/p/:code` address                             |
| `GET`  | `/catalog/live-paths`                      | Public             | Live product slugs and category paths                                          |
| `GET`  | `/catalog/events`                          | Public             | Published launch and sale events, with the server clock                        |
| `GET`  | `/catalog/events/preview`                  | Public             | One event’s popup through the admin’s 30-minute preview link, published or not |
| `GET`  | `/catalog/pages/:slug`                     | Public             | One legal page in one language, English where it is empty                      |
| `GET`  | `/catalog/store-locations`                 | Public             | Active stores in display order, in one language                                |

## Storefront media and review routes

Uploads go directly to Spaces through a presigned PUT. The API does not proxy image bytes. Review photos stay private until a moderator approves them.

A share link that opens answers with a Spaces address valid for five minutes, which names the download after the file. Every dead end (an unknown, stopped or expired code, or a file in Trash) answers `expired`. Answers carry `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow` and `Referrer-Policy: no-referrer`.

| Method  | Route                                          | Access             | Purpose                                                                       |
| ------- | ---------------------------------------------- | ------------------ | ----------------------------------------------------------------------------- |
| `GET`   | `/share/:code`                                 | Public             | Check a share link: open, password, admins only or expired                    |
| `POST`  | `/share/:code`                                 | Public             | Open a password link                                                          |
| `GET`   | `/storefront/brand`                            | Public             | The shop's name, logo, seal and icons                                         |
| `GET`   | `/media/upload-rules`                          | Public             | Size, type and count limits for uploads                                       |
| `GET`   | `/storefront/banners`                          | Public             | A page's live banners, resolved for the locale                                |
| `GET`   | `/storefront/youtube/rail`                     | Public             | Cached latest channel videos for a placement                                  |
| `GET`   | `/storefront/youtube/videos`                   | Public             | The channel's cached videos and Shorts for /videos                            |
| `POST`  | `/storefront/reviews/photos/presign`           | Storefront session | Start a review photo upload (verified buyers only)                            |
| `POST`  | `/storefront/reviews/photos/:assetId/finalize` | Storefront session | The photo upload finished; queue processing                                   |
| `GET`   | `/storefront/reviews/photos/:assetId/status`   | Storefront session | Processing state of a review photo                                            |
| `GET`   | `/storefront/reviews/mine`                     | Storefront session | Whether you can review this product, are waiting for delivery, or your review |
| `PATCH` | `/storefront/reviews/:reviewId`                | Storefront session | Edit your review; it waits for approval again                                 |
| `POST`  | `/storefront/reviews`                          | Storefront session | Submit a review with up to five photos; held for moderation                   |
| `GET`   | `/catalog/reviews`                             | Public             | A product's approved reviews and rating summary                               |

## Storefront wishlist and contact routes

The wishlist has no customer id in any route; the session names the owner. Wishlist writes and Contact Us messages are rate-limited.

| Method   | Route                             | Access             | Purpose                                             |
| -------- | --------------------------------- | ------------------ | --------------------------------------------------- |
| `POST`   | `/storefront/contact-messages`    | Public             | Send a Contact Us message to the shop               |
| `GET`    | `/storefront/wishlist`            | Storefront session | Your saved product ids, and cards for those on sale |
| `POST`   | `/storefront/wishlist`            | Storefront session | Save a product; saving it again changes nothing     |
| `POST`   | `/storefront/wishlist/merge`      | Storefront session | Move the guest list into the account on sign-in     |
| `DELETE` | `/storefront/wishlist/:productId` | Storefront session | Remove a saved product                              |

## Currency, promotion and geography routes

These routes support price display. They do not produce a checkout total.

| Method | Route                  | Access | Purpose                                                                                         |
| ------ | ---------------------- | ------ | ----------------------------------------------------------------------------------------------- |
| `GET`  | `/currency`            | Public | List enabled currencies, each with the rate the shop shows prices at (PayPal markup included)   |
| `GET`  | `/currency/convert`    | Public | Convert a canonical INR amount into a target currency                                           |
| `GET`  | `/geo/countries`       | Public | The countries the shop offers with their phone codes, those it does not, and the list’s version |
| `GET`  | `/geo/countries/:code` | Public | One country with its States or regions                                                          |
| `GET`  | `/geo/pin/:pin`        | Public | What an Indian PIN code tells an address form (null until the PIN directory is loaded)          |
| `GET`  | `/promotions/active`   | Public | List active promotions                                                                          |
| `POST` | `/promotions/validate` | Public | Validate a coupon code and return the matching promotion                                        |

## Cart routes

Cart routes are reachable without an account. Ownership is still enforced: a signed-in customer owns a cart through the session, and a guest owns one through the hashed `st_guest` cookie. A mismatch returns 404.

The browser sends choices, never prices. Every read re-prices each line from the live product, and a write is refused when the choice is unavailable or the stock is short. Cart writes are rate-limited.

| Method   | Route                         | Access | Purpose                                            |
| -------- | ----------------------------- | ------ | -------------------------------------------------- |
| `GET`    | `/cart/current`               | Public | The shopper's cart, priced from the live catalogue |
| `POST`   | `/cart/current/lines`         | Public | Add a line, starting a cart when there is none     |
| `PATCH`  | `/cart/current/lines/:lineId` | Public | Change a line quantity or its choices              |
| `DELETE` | `/cart/current/lines/:lineId` | Public | Remove a line                                      |
| `GET`    | `/cart/:id`                   | Public | Read a cart by id, for its owner or support staff  |

## Storefront checkout and payment routes

Checkout holds the order's pieces for 15 minutes and hands the browser to the payment gateway. The gateway routes under `/payments` carry no session or cookies; each one only names a payment attempt, and the status enquiry to the gateway decides how it ended. Every failure is answered the same way, so a forged post learns nothing.

| Method | Route                                              | Access             | Purpose                                                                                                 |
| ------ | -------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------- |
| `GET`  | `/storefront/pay/:token`                           | Public             | What the pay page shows for a payment link                                                              |
| `GET`  | `/storefront/pay/:token/wallet`                    | Public             | The wallet step for a payment link                                                                      |
| `POST` | `/storefront/pay/:token/wallet`                    | Public             | Pay a payment link with the wallet ticked                                                               |
| `POST` | `/payments/ccavenue/return`                        | Public             | CCAvenue return post; redirects the browser to the shop’s result page                                   |
| `POST` | `/payments/ccavenue/notify`                        | Public             | CCAvenue order status echo; answers `{ received: true }`                                                |
| `POST` | `/payments/paypal/webhook`                         | Public             | PayPal webhook; the signature is checked over the raw body, an unverified call is refused with 400      |
| `POST` | `/storefront/checkout/quote`                       | Storefront session | The checkout as the shopper will pay it: shipping with its reason, coupons, notes and whether Pay is on |
| `POST` | `/storefront/checkout/place`                       | Storefront session | Pay: saves the order, holds its pieces for 15 minutes and hands the browser to the gateway              |
| `GET`  | `/storefront/checkout/attempts/:attemptId`         | Storefront session | How one of the shopper’s payments ended                                                                 |
| `POST` | `/storefront/checkout/attempts/:attemptId/confirm` | Storefront session | The return page asks the gateway how the payment ended (the return itself proves nothing)               |

## Order routes

The signed-in shopper's own orders. They take only a storefront session and read by that shopper's own id, so another person's order number answers 404. An order is made by the checkout (`POST /storefront/checkout/place`) or in the admin, and the admin reads and moves orders through `/admin/orders`.

| Method | Route                       | Access             | Purpose                                                    |
| ------ | --------------------------- | ------------------ | ---------------------------------------------------------- |
| `GET`  | `/orders/mine`              | Storefront session | The signed-in shopper’s own orders, as the shop shows them |
| `GET`  | `/orders/mine/:orderNumber` | Storefront session | One of the signed-in shopper’s own orders                  |

## Privacy routes

Consent changes are append-only: each change adds a `consentEvents` row. Export and erasure requests return an acknowledgement.

| Method | Route              | Access      | Purpose                                                  |
| ------ | ------------------ | ----------- | -------------------------------------------------------- |
| `GET`  | `/privacy/consent` | Public      | Current effective consent for the caller (user or guest) |
| `POST` | `/privacy/consent` | Public      | Record a consent decision (append-only)                  |
| `POST` | `/privacy/export`  | Any session | Request a personal-data export; acknowledged with 202    |
| `POST` | `/privacy/erase`   | Any session | Request account erasure; acknowledged with 202           |

## Marketing consent routes

The stop page and the newsletter. These routes are public: a personal link, signed by the server and naming no address, proves it came to its person. Opening a link changes nothing; Confirm, Undo and Turn back on each add one `marketingConsentEvents` row, and a request key makes a repeat write once. A guest's subscription always answers `check_email`, whatever the address. Every call is counted in the shared rate limit store. The signed-in switches are under `/storefront/account/offers`, and the admin's Offers tab under `/admin/customers/:customerId/offers`.

| Method | Route                   | Access | Purpose                                                |
| ------ | ----------------------- | ------ | ------------------------------------------------------ |
| `POST` | `/offers/link`          | Public | What a personal stop link would stop (changes nothing) |
| `POST` | `/offers/stop`          | Public | Stop offers by this channel, or all offers             |
| `POST` | `/offers/undo`          | Public | Turn back on exactly what a stop turned off            |
| `POST` | `/offers/resume`        | Public | Turn offers by this channel back on                    |
| `POST` | `/offers/one-click`     | Public | A mail app’s one-click Unsubscribe (RFC 8058)          |
| `POST` | `/newsletter/subscribe` | Public | Join the newsletter (a guest gets a confirm link)      |
| `POST` | `/newsletter/confirm`   | Public | A guest’s confirm link: email offers on                |

## Global request controls

`apps/api/src/bootstrap.ts` applies these to every request:

- Helmet security headers.
- A rate limit keyed by client IP. Cacheable public reads under `/catalog`, `/storefront/banners`, `/storefront/youtube` and `/storefront/languages` are exempt, except search. So are `/storefront/brand`, `/currency` and a page's live layout (`/storefront/pages/home/layout`), which the shop's page server reads for the pages it draws, all from its one address. Search and all writes count.
- CORS with exact allowed origins and credentials.
- A correlation id in the `x-request-id` header, and `X-Robots-Tag: noindex, nofollow` on every answer.
- Log redaction for credentials and sensitive body fields.
- One error shape, `ApiErrorResponse`, for every failure.
- Response compression with Brotli or gzip above 1 KB.

Five global guards run in this order on every route: the cookie audience guard, the refresh-reuse guard, the CSRF guard, the session guard and the location reach guard. After them a route marked `@AddsOnce` or `@AddsEachOnce` answers a save that is done already with its record. See [Request path](/backend/request-lifecycle#request-path).

## Limitations

- `POST /privacy/export` and `POST /privacy/erase` acknowledge the request with 202 and do not run an export or an erasure.
- Health readiness answers 503 when MongoDB or Redis is down. Search is reported but not required, because the shop lists from MongoDB without it.
- Page Builder write routes mostly show `theme_option.index` as their access because the guard asks for that code; the service then checks the page-level draft or go-live permission.

## Adding a route

Before you add a route, record:

1. The owning module and the actor.
2. The method, path and request contract.
3. The authentication, audience and CSRF rules.
4. The ownership or permission rule.
5. The use case and ports.
6. Transaction, idempotency and version needs.
7. The response and error contracts.
8. Side effects, audit records and outbox messages.
9. The rate limit, privacy and logging rules.
10. The tests and the OpenAPI update.

Keep public and privileged operations in separate controllers.
