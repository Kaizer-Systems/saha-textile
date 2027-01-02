---
title: API route inventory
wide: true
description: Every API route with its access rule.
status: implemented
audience: [beginner, backend, frontend, operator]
last_verified: '{{last verified}}'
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
    - '{{controller folders}}'
    - apps/api/src/catalog/bundles
---

<!--
The hand-written text of docs/api/route-inventory.md. `pnpm docs:routes` writes the page from this file and the
controllers in apps/api/src, and `pnpm check:route-inventory` (part of `pnpm lint`) fails when the page differs.
Change the words here, never on the page. How the file is read: the comment at the top of route-inventory.mjs.
-->

# API route inventory

This page lists every route the API exposes: {{route count}} routes in {{group count}} groups, plus `GET /openapi.json`. Use it to find a route and its access rule. For request and response detail, use the [Scalar reference](/tools/scalar).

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

<!-- routes
file ^(health|ops|critical-css|delivery-reports)/
-->

The health probes need no session. The `/ops` routes use a key of their own instead of a session, sent as `Authorization: Bearer <key>`: the servers' `OPS_TOKEN` opens all of them, and the Release Console's `OPS_CONSOLE_TOKEN` opens its reads and the jobs-paused notice. A route answers 404 while no key that opens it is set, and the routes are limited to 60 a minute across every API copy for each server, or for each address when the caller is not one of the servers ([Operations counts](/backend/readiness-testing-and-observability#who-is-counted)). The servers write their locks, the shared certificate and the watchers' reports there. The console only reads, except for `/ops/jobs-paused`, where it puts up the "background jobs paused" notice for 10 to 3600 seconds during a Redis move and takes it down when the queues resume. The notice ends by itself at its until time. `GET /admin/jobs-paused` is the admin's read of the same notice, for the banner on every admin page. The API also serves its OpenAPI document at `GET /openapi.json`.

The `/internal/critical-css` routes are the shop's server only, over the private network: the edge answers 404 for `/internal/` on every public host. They use the shop's own key, `Authorization: Bearer <SHOP_SERVER_TOKEN>`, answer 404 when `SHOP_SERVER_TOKEN` is not set (each shop copy then keeps its own critical CSS), and each address is limited to 1200 requests a minute across every API copy. A shop copy reads a stored answer, offers a page the answer does not cover as a sample, and, when it holds the answer's lease, sends back the answer it worked out.

`POST /notifications/delivery-reports/sms` and `/email` are where the message provider (MSG91) reports what became of each message it accepted. They need no session: the provider sends `MSG91_RECEIPT_TOKEN` in the `x-delivery-report-token` header (or as the address's `token` value), compared in constant time; a missing or wrong key answers 401, and both answer 404 while the setting is blank. A call without the right key is held to `RATE_LIMIT_MAX` a minute for its address, counted before the key is compared; calls with it have a budget of their own, `DELIVERY_REPORT_RATE_LIMIT_MAX` a minute. Each report changes only the delivery state of the outbox row its message id names; see [Notifications](/backend/notifications#delivery-reports).

## Sandbox routes

<!-- routes
file ^sandbox/
-->

These exist only on the API sandbox (`SANDBOX_MODE=true`); the shop's API has none of them. See [API sandbox](./sandbox).

## CSRF token

<!-- routes
file ^security/
-->

The response is `no-store`. It returns a 32-byte token in the body and sets the same value in an httpOnly cookie. The browser application keeps the token in memory and sends it in the `x-csrf-token` header. For a live session the route keeps a valid token, and rotates it only if the cookie is missing or does not match. The admin audience has its own route, `GET /auth/admin/csrf`.

## Storefront authentication routes

<!-- routes
path ^/auth/storefront
-->

These routes use the storefront cookie audience. A customer account exists only after both email and phone are verified through the signup routes. `GET /auth/storefront/me` returns 200 with `{ user: null }` for a guest with no session cookies. An expired access cookie with a live refresh cookie returns 401 `session_expired`, so the browser can rotate the session.

## Storefront account routes

<!-- routes
path ^/storefront/account
-->

These routes take the customer id from the session. A caller cannot name another customer's account.

## Admin authentication routes

<!-- routes
path ^/auth/admin
-->

Access and refresh credentials travel only in cookies. `SessionGuard` protects every route by default, and a route opts out with `@Public()`. While an admin session is locked after 15 idle minutes, only the routes marked `@AllowWhileLocked()` answer; the rest return `session_locked`.

The first administrator is created by an operator command, not over HTTP:

```bash
pnpm --filter @saha-textile/api bootstrap:first-admin -- --email owner@example.com
```

The command generates a password, prints it once, stores only its Argon2 hash and writes a critical audit event. It refuses to run if administrative authority already exists.

## Admin users, roles and audit routes

<!-- routes
path ^/admin/(users|roles|permissions|audit-logs|bell)
-->

Every route needs an admin session and the named permission. Effective permissions combine the account's embedded grants with active role assignments, capped by the account's role tier.

## Admin dashboard routes

<!-- routes
path ^/admin/dashboard
-->

The home Dashboard tiles. Each route needs its own `dashboard.*` permission.

## Admin notification routes

<!-- routes
path ^/admin/notifications
-->

These routes manage non-secret settings. The MSG91 key stays in the API environment.

## Admin offer SMS hours routes

<!-- routes
path ^/admin/offer-sms-hours
-->

Settings › Offer SMS hours: when offer SMS go to each country. `setting.index` reads; `setting.edit` adds hours and sets the time zone of a country the standard table has none for. A country whose hours are set by law (India) is refused with `administrator_only` to anyone but the Administrator role. New hours are always a new dated row; nothing edits or deletes one that has started. The preview saves nothing. See [Offer SMS by each country's hours](/business-flows/marketing-consent#offer-sms-by-each-countrys-hours).

## Admin communications routes

<!-- routes
path ^/admin/communications
-->

See [Communications](../admin/communications.md) for the rules.

## Admin language routes

<!-- routes
file ^languages/
-->

Settings › Languages. Every signed-in admin reads the working list; everything else needs `language.manage`. Every change is audited and answers the whole page. `GET /storefront/languages` is the public list the shop reads.

## Admin date rules routes

<!-- routes
file ^date-rules/
-->

`GET /admin/date-rules/bounds` answers which days a date field may hold now: the first and the last day with the one reason for each, the days between that can't be chosen, and where the books take a day whose month is shut. The admin's calendar reads it when it opens. It needs no permission of its own: each field names the rights of its own screen, and a record outside the person's locations answers as if it didn't exist. Every route that saves such a day judges it again by the same rules, so a script gets the same answer as the screen. `GET /admin/payroll/employees/day-rules` gives the employee form India's day and the ages for work with the law's dates, so that a birth date is never part of an address.

## Admin countries routes

<!-- routes
file ^countries/
-->

Settings › Countries we don't offer. Every change is audited and answers the whole page. `GET /geo/countries` is the one list the shop's and the admin's dropdowns read, without the countries on this page. See [Countries we don't offer](../admin/countries-not-offered.md) for the rules.

## Admin customer routes

<!-- routes
path ^/admin/customers
not file ^(wallet|disputes)/
-->

A soft delete is one transaction. It sets the status to `deleted`, records the previous status, increases the token version, releases the customer's Google and Facebook links, stops their offers, ends their sessions, cancels outstanding links, codes and contact changes, and writes an audit record kept for seven years.

A restore returns the customer to the previous status. It does not re-attach provider links, and it is refused with `customer_restore_email_taken` or `customer_restore_phone_taken` if another live customer holds the email or phone. Deleted customers appear only in the `/admin/customers/deleted` list.

## Admin catalogue routes

<!-- routes
path ^/admin/(catalog|search-terms|storefront-settings)
-->

Products, bundles, taxonomy, add-on templates, redirects, search terms, FAQ and product questions, and the shop's storefront settings.

## Admin media and content routes

<!-- routes
path ^/admin/(content-blocks|settings/(brand|home-hero)|youtube|reviews)
or
path ^/admin/media
not path ^/admin/media/library
not file sharing
-->

Banners, Brand Kit, home hero, YouTube rail, the image size ladder and profiles, uploads, and review moderation.

## Admin Media page routes

<!-- routes
path ^/admin/media/library
or
file media-sharing
-->

The Media page works as a file manager. Every route here is under `/admin/media/library` and needs an admin session. The sharing routes sit beside them.

Rules the routes apply:

- **Trash.** Items stay 30 days, then the worker's nightly `trash-purge` job deletes them for good. An image the website uses cannot go to Trash, and a folder holding one stays with everything in it. The Media page asks `/trash/check` first whenever a folder or a used image is chosen, and lists them before anything moves.
- **Plain-file uploads.** Photos (image types other than camera RAW) are refused with `photo_needs_profiles` until image profiles exist; every other file uploads private, named in its folder with “(1)” when the name is taken. The duplicate check takes files without a SHA-256 (too big to hash in a browser) and checks their names only.
- **Big uploads.** Files from 100 MB go in 16 MB parts; finalize and cancel take the upload id to join or drop the parts. Only the admin's own unfinished upload takes parts. Uploads still unfinished a day after they started are removed each night (the worker's `upload-sweep`).
- **Preview and Download.** The address points at the original in Spaces and works for five minutes. Download saves it under its Media name, adding the stored file's extension when the name has none; Preview lets the browser show what it can. Nothing is stored, so the storage check is not asked.
- **Share links.** A link lasts 1 hour, 1 day, 7 days, 30 days, until a date, or never. It opens for anyone or for signed-in admins only, and may have a password (anyone links only). Codes are 22 random characters, stored only as a SHA-256 hash. A link stops for good when it is stopped by hand or when its file goes to Trash; restoring the file does not restart it.
- **Public files.** Only plain files are made public or private here. A public file has a permanent address, so links are made only for private files. Making a file private queues a CDN purge.
- **Storage.** The plan is 250 GiB, counted in GiB like the bill. Running work holds its bytes for one hour or until it finishes, so two uploads near the limit cannot both pass. Past the plan, a super admin (a holder of the system Administrator role) is asked once per operation; other admins are refused unless a super admin allowed them, and then they are asked too.

## Admin legal pages routes

<!-- routes
file ^legal/
path ^/admin
-->

## Admin Page Builder routes

<!-- routes
file ^page-builder/
-->

The guard on most builder routes asks for `theme_option.index`; a few ask for `theme_option.edit` or `page_builder.go_live`. Saving a draft, adding layouts and blocks and similar changes then check in the service that the caller may draft that page: `theme_option.edit` covers every page, and `page_builder.draft_<page type>` covers one page. Going live, scheduling and putting back need `page_builder.go_live` for every page, or `page_builder.go_live_<page type>` for one. The two `/storefront/preview` routes serve the shop's server and are public.

## Admin blog routes

<!-- routes
path ^/admin/blog
-->

## Admin event routes

<!-- routes
path ^/admin/events
-->

## Admin store routes

<!-- routes
path ^/admin/store-locations
-->

## Admin location routes

<!-- routes
file ^locations/
-->

## Admin shipping routes

<!-- routes
path ^/admin/shipping
-->

Every write names the revision it started from; a stale write answers `409` with who changed it and when. Pre-made rule sets answer `403` to a save, an activation or a delete.

## Admin mailbox and inbox routes

<!-- routes
path ^/admin/(mailboxes|inbox)
-->

Every `/admin/mailboxes` route except the callback also needs a super admin (the system Administrator role). The Gmail token stays on the server. `mailbox.use` opens only the mailboxes whose access list names the operator, and each route also checks the named per-mailbox right. Deleting for good acts only on what Gmail says is in the Bin at that moment.

## Admin purchases and stock routes

<!-- routes
file ^purchasing/
-->

Suppliers, purchase orders, purchase entries, purchase returns, stock, counts, opening stock, reports and the two settings pages (Purchases and stock, Shop details). Cost and value fields are left out of every answer for an operator without `stock.cost`. The rules behind each route are in [Purchases and stock](/admin/purchases-and-stock).

The bell's two routes need only an admin session: each operator reads and clears their own lines. A save from Shop details reaches the server with `setting.index` so that a refusal for lacking `shop_details.edit` is written to the audit log.

## Admin order routes

<!-- routes
file ^(admin-orders/admin-orders|admin-orders/parcel-end-states|admin-orders/receipt-undo|admin-orders/rupee-order|documents/order-documents|routing/order-ships|invoicing/|stock-out-notes/)
not path ^/admin/(coupons|businesses)
-->

Orders placed in the admin, payments and payment requests, stock-out notes and the tax invoice made from each, shipments,
invoices and order documents.

## Order routing settings routes

<!-- routes
file ^routing/order-routing
-->

## Orders setup routes

<!-- routes
file ^orders-setup/
or
file ^business-set-off/
or
file ^party-openings/
or
file ^admin-orders/
path ^/admin/(coupons|businesses)
-->

Coupons, price zones, order settings, business accounts, and the opening balances of customers and suppliers.

## Admin returns and refund routes

<!-- routes
file ^returns/
-->

Returns, credit notes, refund vouchers and PayPal refunds.

## Admin payment dispute routes

<!-- routes
file ^disputes/
-->

## Wallet routes

<!-- routes
file ^wallet/
-->

The wallet balance and its entries, for the customer, a business account and an order.

## Gift card routes

<!-- routes
path ^/(admin/gift-card|storefront/gift-cards|gift-cards/)
-->

Gift cards. `GET /storefront/gift-cards/page` and `GET /storefront/gift-cards/link/:link` are public: the gift card page's amounts, occasions and designs, and a card as its own link shows it, never its code. The signed-in shopper reads their balance, lots and statement (also as a PDF or Excel file) and adds a card by its code or its link; adding pauses for 15 minutes after 5 wrong codes in an hour. `GET /gift-cards/card/:file` serves a sent card's picture (PNG) or printable A5 PDF behind the card's own signed link, never cached. The admin's Customers › Gift cards list and a card's page need `customer.index`; Resend, Block and Refund to buyer need `customer.update`; Issue a promotional card needs `gift_card.promo`; Settings › Gift cards needs `setting.index` to read and `setting.edit` to save. The gift card product's occasions and designs (`/admin/gift-card-designs`) need `product.index` to read and `product.edit` to change; a design's picture goes in two steps, a private upload and then the check that makes its sizes.

## Admin document format routes

<!-- routes
file ^documents/document-formats
-->

## Admin e-document routes

<!-- routes
file ^edocs/
-->

## Admin document lock routes

<!-- routes
path ^/admin/document-locks
-->

Edit locks on a document, so two people do not change one document at once.

## Admin accounts: books, journals and settings routes

<!-- routes
file ^ledger/(ledger|accounts-lists|accounts-overview|books-catch-up|books-import|company-with-books|convert|keyed-late|money-landing|old-days|report-preview|roles|template-updates|year-close)
or
file ^(accounts-templates|company|details)/
-->

The books: accounts, journals, periods, imports, year close, account templates and the company page, with the papers that carry a detail somebody is about to change.

## Admin accounts: banks, cash and transfers routes

<!-- routes
file ^(banks|cash|counter|transfers)/
-->

## Admin accounts: fixed assets routes

<!-- routes
file ^assets/
-->

## Admin accounts: bills and invoices routes

<!-- routes
file ^(expense-bills|delivery-bills|self-invoices)/
-->

## Admin accounts: files brought in routes

<!-- routes
file ^file-imports/
-->

[Files of any size](/backend/file-imports): the record a file is for begins its import on a route of its own, and these routes serve every kind from then on.

## Admin accounts: GST and TDS routes

<!-- routes
file ^(gst/|ledger/tds|gov-corrections/)
-->

## Admin accounts: reports routes

<!-- routes
file ^reports/
-->

## Admin FX and payment method routes

<!-- routes
file ^(fx|payment-methods)/
-->

## Admin payroll routes

<!-- routes
file ^payroll/
-->

Payroll runs, employees, pay revisions, attendance and the worklist.

## Admin sales commission routes

<!-- routes
file ^commission/
-->

Commission rule sets and where they apply (Settings › Commission rules), the counter's Sold by list, a counter bill's salesman, and the commission statements (Payroll › Sales commission, My commission). Every write to a rule set or to Where commission rules apply names the revision it started from; a stale write answers `409` with who changed it and when. Pre-made rule sets answer `403` to a save, an activation or a delete.

## Admin Insights routes

<!-- routes
file ^insights/
-->

Business Insights: charts, boards, day notes and settings. Each route needs the named `insights.*` permission.

## Admin export routes

<!-- routes
file ^exports/
-->

## Public catalogue routes

<!-- routes
path ^/catalog/
not path reviews
-->

Listing, product and home reads are cacheable for 60 seconds with `stale-while-revalidate=300`, and carry an ETag. `GET /catalog/cards`, `GET /catalog/search` and the legacy redirect list are `no-store`. `GET /catalog/search/trending` is cacheable for five minutes.

The server enforces public visibility, not the caller. Public repository calls default to the `public` audience, resolve the status filter to `live`, and return 404 for hidden products. The public routes accept no `status` parameter.

## Storefront media and review routes

<!-- routes
file ^media/
path ^/(storefront|media|share|catalog/reviews)
-->

Uploads go directly to Spaces through a presigned PUT. The API does not proxy image bytes. Review photos stay private until a moderator approves them.

A share link that opens answers with a Spaces address valid for five minutes, which names the download after the file. Every dead end (an unknown, stopped or expired code, or a file in Trash) answers `expired`. Answers carry `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow` and `Referrer-Policy: no-referrer`.

## Storefront wishlist and contact routes

<!-- routes
file ^(wishlist/|mailboxes/contact)
-->

The wishlist has no customer id in any route; the session names the owner. Wishlist writes and Contact Us messages are rate-limited.

## Currency, promotion and geography routes

<!-- routes
file ^(currency|promotions|geo)/
-->

These routes support price display. They do not produce a checkout total.

## Cart routes

<!-- routes
file ^cart/
-->

Cart routes are reachable without an account. Ownership is still enforced: a signed-in customer owns a cart through the session, and a guest owns one through the hashed `st_guest` cookie. A mismatch returns 404.

The browser sends choices, never prices. Every read re-prices each line from the live product, and a write is refused when the choice is unavailable or the stock is short. Cart writes are rate-limited.

## Storefront checkout and payment routes

<!-- routes
file ^(shop-checkout/|admin-orders/pay-page)
-->

Checkout holds the order's pieces for 15 minutes and hands the browser to the payment gateway. The gateway routes under `/payments` carry no session or cookies; each one only names a payment attempt, and the status enquiry to the gateway decides how it ended. Every failure is answered the same way, so a forged post learns nothing.

## Order routes

<!-- routes
file ^orders/
-->

The signed-in shopper's own orders. They take only a storefront session and read by that shopper's own id, so another person's order number answers 404. An order is made by the checkout (`POST /storefront/checkout/place`) or in the admin, and the admin reads and moves orders through `/admin/orders`.

## Privacy routes

<!-- routes
file ^privacy/
-->

Consent changes are append-only: each change adds a `consentEvents` row. Export and erasure requests return an acknowledgement.

## Marketing consent routes

<!-- routes
file ^consent/offers
-->

The stop page and the newsletter. These routes are public: a personal link, signed by the server and naming no address, proves it came to its person. Opening a link changes nothing; Confirm, Undo and Turn back on each add one `marketingConsentEvents` row, and a request key makes a repeat write once. A guest's subscription always answers `check_email`, whatever the address. Every call is counted in the shared rate limit store. The signed-in switches are under `/storefront/account/offers`, and the admin's Offers tab under `/admin/customers/:customerId/offers`.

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

<!-- purposes
GET /health: Legacy probe; alias of `/health/live`
GET /ops/jobs: Queue job counts for the Release Console
GET /ops/messages: Message counts for the last `hours` hours, for the Release Console
GET /ops/sale-events: Sale events coming up and running (ids and times), for the server's scaler
DELETE /admin/languages/:code: Remove a language the shop does not show from every list; its text stays stored (audited)
GET /admin/media/library/nightly-check: The nightly Spaces check: used photos with files gone, and files no record knows
POST /admin/page-builder/layouts/:id/review-request: Ask the business owner and super admins to review a draft
POST /admin/attendance/everyone/:locationId/:day: Mark everyone without a mark on a day
POST /admin/accounts/credit-notes/:id/refund: Refund an issued credit note (gateway or by hand)
GET /admin/returns/:id/pdf: The return note as a PDF
POST /admin/accounts/lists/:tab/pdf: The picked documents of one tab as one PDF
GET /catalog/code/:code: The product slug behind a short `/p/:code` address
GET /promotions/active: List active promotions
POST /payments/ccavenue/return: CCAvenue return post; redirects the browser to the shop’s result page
POST /payments/ccavenue/notify: CCAvenue order status echo; answers `{ received: true }`
POST /payments/paypal/webhook: PayPal webhook; the signature is checked over the raw body, an unverified call is refused with 400
POST /privacy/export: Request a personal-data export; acknowledged with 202
POST /privacy/erase: Request account erasure; acknowledged with 202
-->
