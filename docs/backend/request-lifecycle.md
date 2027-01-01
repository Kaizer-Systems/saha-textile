---
title: Request lifecycle and boundary tracing
description: How a request enters the API, crosses application and domain boundaries, reaches an adapter, and returns safely.
status: implemented
audience: [beginner, backend, frontend]
last_verified: '2027-01-02'
wide: true
search_keywords: 'flight simulator photon checkout place idempotency transaction ghost stages trace'
source_of_truth:
    - apps/api/src/main.ts
    - apps/api/src/app.module.ts
    - apps/api/src
    - apps/api/src/common/request-context.ts
    - apps/api/src/common/http-exception.filter.ts
    - apps/api/src/common/csrf.guard.ts
    - apps/api/src/common/cookie-audience.guard.ts
    - apps/api/src/auth/session.guard.ts
    - apps/api/src/auth/ownership.ts
    - apps/api/src/infra/persistence.module.ts
    - apps/api/src/orders/orders.controller.ts
    - apps/api/src/cart/cart.service.ts
    - packages/core-domain/src
    - packages/core-domain/src/ports/transaction-manager.port.ts
    - packages/core-domain/src/pricing
    - packages/adapters-db-mongo/src
    - packages/adapters-db-mongo/src/transaction-manager.ts
    - packages/adapters-db-mongo/test/transaction.test.ts
    - packages/adapters-db-mongo/test/order-cart-transaction.test.ts
    - apps/api/src/orders/orders.service.ts
    - apps/api/src/shop-checkout
    - apps/api/src/shop-checkout/shop-checkout.controller.ts
    - apps/api/src/shop-checkout/shop-checkout.service.ts
    - apps/api/src/shop-checkout/shop-payments.service.ts
    - apps/api/src/admin-orders/order-stock.ts
    - apps/api/src/locations/location-reach.guard.ts
    - apps/api/src/locations/place.decorator.ts
    - packages/contracts/src/checkout.ts
    - packages/adapters-db-mongo/src/repositories/order.repository.ts
    - docs/_data/portal-manifest.json
    - docs/_data/instruments/request-flight.json
    - docs/engineering-live-context/api-db-development-roadmap-with-pending-decision-gates.mdx
    - docs/engineering-live-context/saha-textile-technical-knowledgebase.mdx
---

import { FlightSimulator } from '@site/src/components/FlightSimulator';

# Request lifecycle and boundary tracing

A request passes through several checkpoints before and after the controller. This page describes that path and gives a template for tracing an endpoint.

<FlightSimulator />

The simulator traces the shop's `POST /storefront/checkout/place` request. Each stage shows what the code does and, under it, the target design for that stage.

## Request path

```mermaid
sequenceDiagram
    autonumber
    participant Client
    participant Fastify as Fastify/Nest bootstrap
    participant Context as Request context + global guards
    participant Pipe as ZodValidationPipe
    participant Guard as Optional guards
    participant Controller
    participant Service
    participant Port
    participant Mongo as Mongo repository/model

    Client->>Fastify: HTTP request
    Fastify->>Context: Resolve request id/client IP, CORS, rate limit, session, CSRF
    Fastify->>Guard: Enforce default auth, audience, role, permission and ownership policy
    Guard-->>Fastify: Principal or exception
    Fastify->>Pipe: Parse selected request bodies
    Pipe-->>Controller: Typed value or 400
    Controller->>Service: Application call
    Service->>Port: Repository capability
    Port->>Mongo: Mongoose query/write
    Mongo-->>Service: Contract-shaped mapped value
    Service-->>Client: Nest serializes return value
    Context-->>Client: x-request-id and safe ApiErrorResponse on failure
```

Five global guards run in this order, as registered in `apps/api/src/app.module.ts`:

1. `CookieAudienceGuard` records which session's cookies the route reads: storefront `st_*` or admin `st_admin_*`, from `@Audience`. It never refuses a request.
2. `RefreshReuseGuard` runs on routes marked `@RotatesSession()`. It detects a replayed refresh token and revokes the family, before CSRF can reject the request.
3. `CsrfGuard` checks unsafe methods that carry a session cookie.
4. `SessionGuard` authenticates by default. Routes opt out with `@Public()`. A public route that binds what it reads or writes to the signed-in person carries `@BindsToPerson()` as well: with a refresh cookie and no usable access token it answers `session_expired`, so the browser rotates the session and asks again as that person.
5. `LocationReachGuard` checks every admin route against the place marks on it (`apps/api/src/locations/place.decorator.ts`). A record under an id in the path is judged by its own locations, and a request that names a location by that location; a figure of the whole company opens only for people who have every location; a route that is not bound to a location says so with its reason. A record outside the person's locations gets the same not-found answer as one that does not exist, a record they may look at and not change gets 403 `location_out_of_scope`, and a write that names no location gets 400 `location_needed`. Administrators reach every location. `apps/api/test/place-marks.test.ts` fails when an admin route carries no mark.

After the guards:

- `OnceInterceptor` reads the form's once-only key on a route marked `@AddsOnce` or `@AddsEachOnce`. A save that is done already is answered with its record as it is now, and nothing is added; a request without a key is refused with `once_key_missing`. See [Saves that add something once](./adds-once.md).
- `ZodValidationPipe` parses the body and query where a contract is declared.
- A request body is read up to the server's ordinary limit (Fastify's default, about 1 MB); a larger one is answered `413` before any guard runs. A route that reads a whole file as text names its own limit with `@RouteConfig({ bodyLimit: <bytes> })`, and `bodyLimitFromRouteConfig` (`apps/api/src/common/route-body-limit.ts`, an `onRoute` hook added in `bootstrap.ts`) copies it onto the route. The books import routes and the Export menu's route are the ones that do, and the edge has a location of its own for each address with the same limit ([Books import and export](../accounts/books-import-and-export.md#how-large-a-file-may-be), [Exports](../admin/exports.md#on-the-server)). Everywhere else the proxy's own, smaller limit applies first.
- On those routes a request over the ordinary limit waits for its turn before its body is read (`LargeRequests` in `apps/api/src/common/large-requests.ts`), because its rows stay in the API's memory until the work with them is done. Each copy of the API reads and answers one at a time, in the order they came; a smaller request never waits.
    - Whoever isn't signed in to the admin is refused with `session_missing` before the turn, so nothing of the body is read. Permissions are checked by the guards afterwards.
    - The turn ends when the route has answered, because the rows are in memory until then. It also ends when the browser goes away before the work has begun, when the body hasn't come in after 10 seconds, and when the work takes longer than 60 seconds, so neither a slow line nor work that hangs keeps the others out.
    - After waiting for 30 seconds a request is refused with `503` and the code `large_request_waited`.
- `OnceInterceptor` answers a save that was done already: a route marked `@AddsOnce` takes the key its form sends, and a second request with the same key gets the first one's record instead of adding another ([Saves that add something once](./adds-once.md)).
- The controller calls a service, and the service calls ports.
- Ownership checks return 404 on mismatch for orders, carts and sessions.
- `HttpExceptionFilter` turns every failure into `ApiErrorResponse`.

Session refusals carry a stable optional reason: `session_missing`, `session_expired`, `session_revoked`, `permissions_changed`, `account_inactive` or, behind the admin's idle lock, `session_locked`. CSRF refusals carry `csrf_rejected`. Domain refusals travel in `issues[]` with a stable `code`.

Multi-record writes use transactions:

- Signup finalisation commits the customer, password credential and provider identity together.
- Contact confirmation commits proof consumption, the identifier change and the audit record together.
- Placing an order at checkout commits the order's number, the hold on its pieces, the order, its gift card and wallet shares and its coupon uses together.
- A customer soft delete commits the status change, provider release and audit record together.

## Ideal request path

The diagram shows the full order of checks for a new endpoint.

```mermaid
flowchart TD
    A["Untrusted request"] --> B["Request ID + client IP resolution"]
    B --> C["CORS / rate limit / security headers"]
    C --> D["Authentication + audience"]
    D --> E["CSRF for unsafe cookie requests"]
    E --> F["Zod request contract"]
    F --> G["Resource authorization"]
    G --> H["Application use case"]
    H --> I["Pure domain rules"]
    I --> J["Ports and optional unit of work"]
    J --> K["Adapters"]
    K --> L["Database or provider"]
    L --> M["Public-safe response contract"]
    M --> N["Sanitized response + audit/metrics"]

    F -->|invalid| X["Stable 4xx error envelope"]
    G -->|denied| X
    H -->|business conflict| X
    K -->|dependency failure| Y["Sanitized retriable/non-retriable error"]
```

## Trace template

Use this worksheet to debug or document an endpoint.

| Question           | Record                                                          |
| ------------------ | --------------------------------------------------------------- |
| Method and route   | Example: `POST /storefront/checkout/place`                      |
| Actor and audience | Customer session, admin session, provider webhook, internal job |
| Authentication     | Required, optional or forbidden                                 |
| Authorization      | Ownership, role, permission, consent, provider signature        |
| CSRF               | Required for cookie-authenticated unsafe methods                |
| Rate-limit bucket  | Global plus route-specific key and threshold                    |
| Request contract   | Shared zod schema and version                                   |
| Use case           | One application service method                                  |
| Domain rules       | Stock, price, transition, identity, consent, idempotency        |
| Ports              | Repository and provider capabilities used                       |
| Transaction        | Records that must commit or roll back together                  |
| Response contract  | Actor-safe response; forbidden internal fields                  |
| Errors             | Validation, authorization, conflict, dependency, unexpected     |
| Side effects       | Audit, notification, search index, analytics, provider call     |
| Tests              | Unit, integration, authorization, transaction, OpenAPI, runtime |

## Example: shop checkout

The shop's checkout is a signed-in storefront flow (`@Audience('storefront')`) in `apps/api/src/shop-checkout`:

1. `POST /storefront/checkout/quote` prices the shopper's own cart from the live catalogue: lines, shipping with its reason, coupons, notes, and whether Pay is on. It saves nothing.
2. `POST /storefront/checkout/place` is checked like any write: `SessionGuard` reads the httpOnly access cookie, `CsrfGuard` requires the session-bound token in the `x-csrf-token` header, and `CheckoutPlace` validates the body, which names no user id. The service repeats the pricing, with the total in whole rupees, then in one transaction takes the order's number, chooses where it ships from, holds the pieces for 15 minutes, saves the order from the same figures, takes the gift card and wallet shares and holds its coupon uses. After the transaction it starts a payment attempt. The body carries `seen`, the value the quote on screen was given for everything it was priced from: when the repeated pricing comes to another value, nothing is saved or charged and the answer is `checkout_amount_changed`. A repeated `idempotencyKey` reuses the order, and so does any other Pay for the same checkout (another tab, Back and Pay again, a second copy of the API): `seen` with the customer and the buyer's business details is the checkout's key, and a unique index allows one order per key until that order is cancelled, so a second Pay does not create another order. A checkout changed after Pay has another key and makes its own order; when the shopper's earlier unpaid order holds the pieces, the coupon or the balance it needs, the new order takes its place in the same transaction. When nothing is left to pay, because the gift card balance and the wallet paid it all or discounts took the whole price, the order is placed at once with no gateway handoff.
3. The answer carries the handoff the browser follows: a redirect or a form post to the gateway.
4. The gateway reaches the API through `POST /payments/ccavenue/return`, `POST /payments/ccavenue/notify` or `POST /payments/paypal/webhook`. These routes are public and carry no cookies. Each only names an attempt; the API asks the gateway how the payment ended, and the answer to the browser never says how far a forged post got. An answer is saved only while the stored attempt may still make that move, so one that arrives after a newer one changes nothing.
5. The return page calls `POST /storefront/checkout/attempts/:attemptId/confirm`, and `GET /storefront/checkout/attempts/:attemptId` reads the outcome. Both answer only for the signed-in shopper's own attempt.

## Error taxonomy

| Class             | Example                    | Client behaviour               | Log behaviour                        |
| ----------------- | -------------------------- | ------------------------------ | ------------------------------------ |
| Validation        | Malformed quantity         | Correct the highlighted input  | Request id and safe issue paths      |
| Authentication    | Missing or expired session | Start or resume sign-in        | No token contents                    |
| Authorization     | Another user's order       | Generic not-found or forbidden | Actor id, resource type, decision    |
| Business conflict | Stock changed              | Refresh the affected line      | Rule code and current version        |
| Idempotent replay | Order already placed       | Show the original outcome      | Original operation id                |
| Dependency        | Search unavailable         | Degrade or retry by policy     | Adapter, latency, safe provider code |
| Unexpected        | Programming error          | Stable generic 500             | Redacted stack and correlation id    |

Never send stack traces, database documents, provider payloads, secrets, tokens, OTPs, raw IPs or full address and customer data to the client.

## Read versus write checklist

### Read

- Scope the query by visibility and owner in the query itself.
- Enforce pagination limits, and give a list one order to its end: rows that share a moment, a day or a name stand by their `_id`, or a row can be on two pages and its neighbour on none. A list that only grows has an index that holds that whole order (`{ createdAt: -1, _id: -1 }`), so no page is sorted in memory. `test/every-paged-list.unit.test.ts` in the Mongo adapter checks both for every method that skips rows.
- Select only response-safe fields.
- Treat cache keys and `Vary` dimensions as part of correctness.
- Keep non-public records out of public search and cache layers.

### Write

- Authenticate, authorize the resource and validate CSRF before the write.
- Validate the entity version when concurrent edits matter.
- Recalculate business values on the server.
- Use idempotency for retryable high-value actions.
- Open a transaction when several durable facts must agree.
- Let repositories join the ambient adapter session when their ports expose no transaction context. Pass the opaque context only through ports that declare it.
- Write audit and outbox records inside the same consistency boundary where required.
- Return a response contract, not a persistence document.

## Webhook variation

A provider callback is not a trusted internal call. Replace browser session checks with:

1. Raw-body or signature verification.
2. A replay and idempotency check.
3. A known payment or shipment correlation.
4. A legal state transition.
5. A transactional write.
6. A durable acknowledgement.
7. Safe asynchronous follow-up.

A provider's "success" field alone never authorizes an order or payment transition.

The payment callbacks follow this rule: they are `@Public()` routes with no session, the PayPal route checks the webhook signature over the raw body (`rawBody: true` in `bootstrap.ts`), and every route decides the payment state from the gateway's own status enquiry.
