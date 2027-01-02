---
title: OpenAPI and Scalar reference
wide: true
description: How the OpenAPI document is built from the API's own contracts and decorators, how Scalar renders it, where Test Request sends, and what the document leaves out.
status: implemented
audience: [beginner, backend, frontend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/api/src/openapi.ts
    - apps/api/src/openapi-routes.ts
    - apps/api/src/openapi-access.ts
    - apps/api/src/openapi-shapes.ts
    - apps/api/src/openapi-tags.ts
    - apps/api/src/common/returns.decorator.ts
    - apps/api/src/common/once/adds-once.decorator.ts
    - apps/api/src/bootstrap.ts
    - apps/api/src/generate-openapi.ts
    - apps/api/scripts/check-openapi.mjs
    - apps/api/src/security
    - apps/developer-portal-scalar
    - scripts/portal/build-site.mjs
    - .github/workflows/ci.yml
    - packages/contracts/src
---

# OpenAPI and Scalar reference

OpenAPI is the machine-readable description of the API. Scalar renders that document as a readable reference with a Test Request client.

## How the document is built

`createOpenApiDocument` in `apps/api/src/openapi.ts` builds one document from the controllers' decorators with `@nestjs/swagger`, then `completeDocument` fills it from code that already exists, so it cannot drift from the API:

| Part                  | Where it comes from                                                                                                                                                                                  |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Operation and summary | `@ApiOperation({ operationId, summary })` on each route                                                                                                                                              |
| Request body          | The contract in the route's `@Body(new ZodValidationPipe(Contract))`. `@Body('field', pipe)` describes that one field                                                                                |
| Query and path        | The contract in `@Query(pipe)` or `@Param(pipe)`: an object's fields become one parameter each; a named `@Query('page', pipe)` is one parameter. Path parameters the path does not name are left out |
| Answer                | `@Returns(Contract)` from `apps/api/src/common/returns.decorator.ts`, under 200 or the status it names (`@Returns(Contract, 201)`). Documentation only: nothing checks the answer at run time        |
| Once-only key         | `@AddsOnce` or `@AddsEachOnce` on a route that adds something: a required `idempotency-key` header, which no contract names because it is no part of the body                                        |
| Access                | `@Public`, `@IdentityProbe`, `@Audience`, `@RequirePermissions`, `@RequireRoles` and the operations-key guard, read the way the guards read them                                                     |
| Tags                  | `@ApiTags` on each controller, from `apps/api/src/openapi-tags.ts`                                                                                                                                   |

zod 4 writes the JSON Schema (`z.toJSONSchema`, OpenAPI 3.0 target). Every schema `@saha-textile/contracts` exports is known by its export name, so a contract reads as `AdminLoginRequest` under **Models**, and a contract used inside another becomes a `$ref`. A schema a route builds for itself (`Contract.pick(…)` or a local one) is named after the operation, for example `getThingBody`. Requests are written as zod accepts them and answers as it returns them; a contract whose answer differs (a default filled in) is published twice, the answer as `<Name>Output`. Only the shapes some operation reaches are published. A long checking pattern is left out where a `format` says the same, and so are the safe-integer bounds of `.int()`.

The document also sets:

| Field                                | Value                                                                                                                          |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| Title and version                    | `Saha Textile API`, `0.2.0`                                                                                                    |
| Server                               | One entry, `Your computer`, at `https://localhost:4000` unless a server address is passed in                                   |
| Security schemes                     | `sessionCookie` (the shop's `st_access` cookie) and `adminSessionCookie` (the admin's `st_admin_access` cookie), both httpOnly |
| `x-tagGroups`                        | The areas, in order: Shop, Orders and payments, Catalogue, Accounts, Insights, Settings, Health and operations                 |
| `x-saha-textile-contract-status`     | `generated`                                                                                                                    |
| `x-saha-textile-coverage`            | How many operations there are, how many describe their request, take a body no contract checks, and describe their answer      |
| `x-saha-textile-test-request-policy` | States that CORS, authentication, CSRF, authorization, ownership and rate-limit controls always apply                          |

## Access per operation

Each operation carries:

- `security`: the session cookie it needs (`adminSessionCookie` for an admin route, `sessionCookie` otherwise), optional for an identity probe such as `GET /auth/storefront/me`, and none for a public route.
- `x-badges`, which Scalar shows beside the title: `Signed in · staff` (an admin route), `Signed in · shop`, `Sign-in optional · shop`, `No sign-in` or `Operations key`, then one `Permission <code>` badge per permission (`Permission <code> or <code>` where any one of several is enough), or `Role staff or admin` for a route gated by role alone.
- `x-saha-textile-access`: `signIn` (`required`, `optional`, `none` or `opsKey`), `audience` (`admin` or `storefront`), `permissions`, `roles`, and `csrf` (the method changes state, so a request carrying a session cookie must echo the CSRF token).

## Tags and areas

Each controller declares one tag. `apps/api/src/openapi-tags.ts` declares 30, each with the title Scalar shows (`x-displayName`) and a description, and groups them into areas (`API_TAG_GROUPS`):

| Area                  | Tags                                                                                                           |
| --------------------- | -------------------------------------------------------------------------------------------------------------- |
| Shop                  | `auth`, `storefront-account`, `cart`, `checkout`, `wishlist`, `reviews`, `blog`, `events`, `stores`, `privacy` |
| Orders and payments   | `orders`, `payments`, `shipping`, `customers`, `promotions`, `currency`                                        |
| Catalogue             | `catalog`, `media`, `stock`, `purchases`                                                                       |
| Accounts              | `accounts`, `gst`, `payroll`                                                                                   |
| Insights              | `insights`                                                                                                     |
| Settings              | `settings`, `staff`, `languages`, `mailboxes`                                                                  |
| Health and operations | `health`, `operations`                                                                                         |

A new controller picks the tag of its area. `scripts/check-route-contracts.mjs` and `apps/api/scripts/check-openapi.mjs` list the same tags. The tags are fixed vocabulary: a generated client turns each tag into a namespace, so renaming one is a breaking change and goes with a new document version.

## Where it is served

There are two copies of the document, built the same way.

| Copy              | Where                             | How it gets there                                                                                                                                                                                        |
| ----------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The running API   | `GET /openapi.json`               | `createApp` in `apps/api/src/bootstrap.ts` calls `createOpenApiDocument` with the API's own address (`http://127.0.0.1:<port>`) and registers it through `SwaggerModule.setup` with the UI turned off.   |
| The portal's file | `/api/openapi.json` on the portal | The portal build runs `apps/api/dist/generate-openapi.js --output <file>`, which starts the application with `SAHA_TEXTILE_DOCUMENTATION_BUILD=1` so no MongoDB connection is made, and copies the file. |

The API serves no Swagger UI. Do not maintain a second OpenAPI file by hand.

```mermaid
flowchart LR
    Controllers["Controllers, contracts and access decorators"] --> Generator["createOpenApiDocument"]
    Generator --> Live["GET /openapi.json on the API"]
    Generator --> File["generate-openapi.js output"]
    File --> Portal["/api/openapi.json on the portal"]
    Portal --> Scalar["Scalar app at /api/reference/"]
```

To produce the file by hand, run `pnpm --filter @saha-textile/api generate:openapi`. It builds the API, writes `apps/api/dist/openapi.json` and runs `check:openapi` on it. For another path or server address, build the API and run `node dist/generate-openapi.js --output <file> --server <address>` in `apps/api`.

## The check

`check:openapi` (`apps/api/scripts/check-openapi.mjs`) fails on:

- an operation without an explicit, unique, lowerCamelCase `operationId`, or with Nest's derived one;
- an operation without a tag, or a tag outside the declared list, or declared without a description or `x-displayName`, or out of order;
- `x-tagGroups` that are not the seven areas in order, or a tag in no area or in two;
- an operation without `security` and `x-saha-textile-access`, or naming a security scheme the document does not declare;
- a bearer security scheme, no security scheme at all, or a server that is not HTTPS;
- a `$ref` that does not resolve.

It also reports, without failing, how many operations describe their request and how many describe their answer. `node scripts/check-openapi.mjs dist/openapi.json --gaps` lists the operations without an answer shape, by tag. A route describes its answer with `@Returns`: every route of languages, the countries not offered, critical CSS and the API sandbox does (the sandbox's own are in the document only when the API runs as the sandbox), and more than half of the routes of stock, purchases, locations, transfers, the admin's shipping rules, salesman commission and `/ops`.

## Scalar app

`apps/developer-portal-scalar` is a small Vite application. It mounts `@scalar/api-reference` (version 1.76.0) with `createApiReference`, loading the document from `/api/openapi.json`. Its settings are the modern layout, dark mode, no Scalar theme (the portal's own theme tokens style it), the Test Request button on, saved authentication off and Scalar's default fonts off. Scalar's own AI agent, MCP and SDK offers, its developer toolbar (deploy, share and configure) and its telemetry are off: they belong to Scalar's paid services and lead nowhere in a private portal. The page is marked `noindex, nofollow, noarchive`.

Above Scalar, a title row says what the page is and links back to the portal's Scalar page at `/tools/scalar`, and the sandbox bar chooses where Test Request sends, opens a session as a demo role and, for the Administrator, offers Reset now; see [API sandbox](./sandbox).

Vite builds it with the base path `/api/reference/`. The portal build (`scripts/portal/build-site.mjs`, the same steps for `pnpm portal:persistent` and for the portal image) copies the result into the site at `/api/reference/`, beside the document at `/api/openapi.json`, and records both in `portal-build.json`.

| Route               | Content                         |
| ------------------- | ------------------------------- |
| `/api/reference/`   | Scalar reference                |
| `/api/openapi.json` | The published OpenAPI document  |
| `/sandbox/api/`     | The API sandbox (hosted portal) |

## Using Test Request

Test Request sends to the server the bar chose, and only to it:

- **Sandbox · demo data** (the default): `/sandbox/api` on the portal's own address. See [API sandbox](./sandbox).
- **Your computer**: `https://localhost:4000`. It must be HTTPS on `localhost` because session cookies use the `__Host-` prefix, which requires `Secure` and is bound to one host.

Every request goes through Scalar's `customFetch` (`apps/developer-portal-scalar/src/sandbox-fetch.ts`). It sends the browser's cookies (`credentials: 'include'`) and drops the cookie header Scalar would write for the session scheme, since the real cookie is httpOnly and the browser sends it. For a state-changing request it adds the `x-csrf-token` header for the route's audience (from the operation's `x-saha-textile-access`, or `/admin…` and `/auth/admin…` paths when the document is not loaded), taking the token from the answer of the bar's demo sign-in or from `GET /auth/csrf` and `GET /auth/admin/csrf`. A `403` with `reason: csrf_rejected` fetches a fresh token and retries once; a `403` without that reason is a permissions refusal and is not retried.

All normal controls apply to Test Request: CORS, authentication, CSRF, audience, ownership and rate limits. It has no privileged token and no proxy.

## Limitations

- Most operations do not describe their answer. `check:openapi --gaps` lists them.
- A route that validates its body inside the handler, rather than with a contract pipe, shows no body; `x-saha-textile-coverage.uncheckedBodies` counts them.
- `ApiErrorResponse` is not published as a response schema, and error codes, rate limits and side effects are not described per operation.
- The once-only key is shown as required on every route that carries `@AddsOnce`, also on the few that need it only for some saves (the decorator's `when`).
- The `Operations key` badge covers the `/ops` routes only. A route that checks a key or signature of its own, such as `POST /notifications/delivery-reports/{channel}` and PayPal's webhook, reads `No sign-in`.
- CI never runs `check:openapi`. Its **Developer portal** job builds the whole portal, so a document that cannot be generated fails there, but one that breaks a rule of the check does not. The check runs only as the last step of `generate:openapi`.
- The running API's copy names `http://127.0.0.1:<port>` as its server, which cannot carry the `__Host-` session cookies the document describes. Use the portal's copy for Test Request.

## Related pages

- [API sandbox](./sandbox)
- [Route inventory](./route-inventory)
- [Scalar](/tools/scalar)
- [Security and identity](../backend/security-and-identity)
