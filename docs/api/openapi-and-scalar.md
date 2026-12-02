---
title: OpenAPI and Scalar Reference
wide: true
description: How the OpenAPI document is produced and served, how Scalar renders it, how Test Request behaves, and what the document leaves out.
status: scaffolded
audience: [beginner, backend, frontend, operator]
last_verified: '2026-12-02'
source_of_truth:
    - apps/api/src/openapi.ts
    - apps/api/src/openapi-tags.ts
    - apps/api/src/bootstrap.ts
    - apps/api/src/generate-openapi.ts
    - apps/api/scripts/check-openapi.mjs
    - apps/api/src/security
    - apps/developer-portal-scalar
    - scripts/serve-developer-portal-persistent.mjs
    - packages/contracts/src
---

# OpenAPI and Scalar reference

OpenAPI is the machine-readable description of the API. Scalar renders that document as a readable reference with a Test Request client.

## How the document is built

`createOpenApiDocument` in `apps/api/src/openapi.ts` builds one document from the controllers' decorators with `@nestjs/swagger`. It sets:

| Field                                | Value                                                                                                               |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Title and version                    | `Saha Textile API`, `0.1.0`                                                                                         |
| Server                               | One entry, `Approved local development`, at `https://localhost:4000` unless a server address is passed in           |
| Security scheme                      | `sessionCookie`: an API key in the `st_access` cookie, described as httpOnly, served as `__Host-st_access` on HTTPS |
| Tags                                 | The tags in `apps/api/src/openapi-tags.ts`, in that order, each with a description                                  |
| `x-saha-textile-contract-status`     | `scaffolded`                                                                                                        |
| `x-saha-textile-test-request-policy` | States that CORS, authentication, CSRF, authorization, ownership and rate-limit controls always apply               |

Each operation takes its `operationId`, summary and tag from `@ApiOperation` and `@ApiTags` on the controller. The document describes cookie authentication only; no bearer scheme is declared, because the API accepts no `Authorization` header.

## Where it is served

There are two copies of the document, built the same way.

| Copy              | Where                             | How it gets there                                                                                                                                                                                        |
| ----------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The running API   | `GET /openapi.json`               | `createApp` in `apps/api/src/bootstrap.ts` calls `createOpenApiDocument` with the API's own address (`http://127.0.0.1:<port>`) and registers it through `SwaggerModule.setup` with the UI turned off.   |
| The portal's file | `/api/openapi.json` on the portal | The portal build runs `apps/api/dist/generate-openapi.js --output <file>`, which starts the application with `SAHA_TEXTILE_DOCUMENTATION_BUILD=1` so no MongoDB connection is made, and copies the file. |

The API serves no Swagger UI. The running API's copy lists the server `http://127.0.0.1:<port>`; the portal's copy lists `https://localhost:4000`. Do not maintain a second OpenAPI file by hand.

```mermaid
flowchart LR
    Controllers["Controllers and operation metadata"] --> Generator["createOpenApiDocument"]
    Generator --> Live["GET /openapi.json on the API"]
    Generator --> File["generate-openapi.js output"]
    File --> Portal["/api/openapi.json on the portal"]
    Portal --> Scalar["Scalar app at /api/reference/"]
```

To produce the file yourself, run `pnpm --filter @saha-textile/api generate:openapi`. It builds the API, writes `dist/openapi.json` (or the path given with `--output`; `--server` sets the server address) and then runs `check:openapi` on it.

## Scalar app

`apps/developer-portal-scalar` is a small Vite application. It mounts `@scalar/api-reference` (version 1.76.0) with `createApiReference`, loading the document from `/api/openapi.json`. Its settings are the modern layout, dark mode, no Scalar theme (the portal's own theme tokens style it), the Test Request button on, saved authentication off and Scalar's default fonts off. The page carries a status bar that says the reference is a current-contract scaffold, and a link back to the portal's Scalar page at `/tools/scalar`. The page is marked `noindex, nofollow, noarchive`.

Vite builds it with the base path `/api/reference/`. The portal build (`scripts/serve-developer-portal-persistent.mjs`) copies the result into the site at `/api/reference/`, beside the document at `/api/openapi.json`, and records both in `portal-build.json` with the status `scaffolded` and Test Request on.

| Route               | Content                        |
| ------------------- | ------------------------------ |
| `/api/reference/`   | Scalar reference               |
| `/api/openapi.json` | The published OpenAPI document |

## Tags

Each operation carries one tag. `apps/api/src/openapi-tags.ts` declares 20: `health`, `catalog`, `currency`, `promotions`, `cart`, `orders`, `auth`, `storefront-account`, `privacy`, `media`, `reviews`, `blog`, `events`, `stores`, `mailboxes`, `wishlist`, `languages`, `purchases`, `stock` and `shipping`. Many admin controllers use the `orders` tag, so the tag does not name the area. Use the [route inventory](./route-inventory) to find routes by area.

`check:openapi` checks every operation for an explicit `operationId` (unique, lowerCamelCase, not Nest's derived name), a tag from its own list, no bearer scheme, at least one security scheme, HTTPS-only servers and a description on every declared tag.

## Using Test Request

Test Request sends the request from the browser to the server the document declares. For the portal's copy that is `https://localhost:4000`. It must be HTTPS on `localhost` because session cookies use the `__Host-` prefix, which requires `Secure` and is bound to one host. Test Request therefore reaches a local API only; it has no setting for a staging or production server.

All normal controls apply to Test Request: CORS, authentication, CSRF, audience, ownership and rate limits. It has no privileged token and no proxy.

To send a state-changing request from a session:

1. Sign in, or complete signup, OTP verification or refresh.
2. Call `GET /auth/csrf`, or `GET /auth/admin/csrf` for an admin session, and copy `csrfToken` from the reply.
3. Send the token in the `x-csrf-token` header, with the session cookies.

A missing or mismatched token returns `403` with `reason: csrf_rejected`. Fetch the token again and retry once. A `403` without that reason is a permissions refusal; do not retry it.

`GET /auth/csrf` works with or without a session. For a live session it keeps a valid token, and it replaces the token only if the cookie is missing or does not match. Anonymous callers get a token that is not bound to a session. The token does not create a session or grant any access.

## Limitations

- Operations do not declare the `sessionCookie` security scheme, so Scalar cannot show which routes need a session, audience, permission or CSRF token. Use the [route inventory](./route-inventory) for access rules.
- Request bodies and response schemas are not generated from the zod contracts in `packages/contracts`. A few controllers add `@ApiOkResponse`, `@ApiResponse`, `@ApiQuery` or `@ApiParam` by hand; most operations list a path, a summary and a tag only.
- `ApiErrorResponse` is not published as a response schema.
- Error codes, rate limits, idempotency and side effects are not described per operation.
- The document is not generated or checked in CI. The portal build generates it, and `generate:openapi` runs the check only when you run it.
- `check:openapi` lists 16 tags. The tags `languages`, `purchases`, `stock` and `shipping` are in `openapi-tags.ts` but not in that list, so the check reports operations that use them as undeclared.
- The running API's copy names `http://127.0.0.1:<port>` as its server, which cannot carry the `__Host-` session cookies the document describes. Use the portal's copy for Test Request.
- Test Request targets `https://localhost:4000` only.

## Related pages

- [Route inventory](./route-inventory)
- [Scalar](/tools/scalar)
- [Security and identity](../backend/security-and-identity)
