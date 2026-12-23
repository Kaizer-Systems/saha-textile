---
title: API Overview
description: What the API does, its modules, and where to find API documentation.
status: implemented
audience: [beginner, backend, frontend]
last_verified: '2026-12-23'
source_of_truth:
    - apps/api/src/app.module.ts
    - apps/api/src/main.ts
    - apps/api/src/bootstrap.ts
    - apps/api/src/openapi.ts
    - apps/api/src/infra/persistence.module.ts
    - apps/api/src/infra/payment-gateway-factory.ts
    - apps/api/src/worker
    - packages/contracts/src
---

# API overview

The Saha Textile API is a NestJS application on Fastify. It serves the storefront and the admin application, owns authentication and validation, and is the only component that talks to the database and external providers. It exposes 1283 routes, four of them only on the [API sandbox](./sandbox); the [route inventory](./route-inventory) lists each one with its access rule.

Start with the [Backend platform atlas](../backend/overview) to see how HTTP, application services, domain rules, ports, adapters and persistence connect.

## API modules

Each folder under `apps/api/src` is one module. `apps/api/src/app.module.ts` composes them.

| Module                                                                                                                                                                                                          | Responsibility                                                                                                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `health`, `ops`                                                                                                                                                                                                 | Liveness and readiness probes; the Release Console's routes behind its own key: counts, switches, the background-jobs pause, timed jobs, shared locks and the server watch                                                       |
| `auth`, `security`                                                                                                                                                                                              | Storefront and admin sessions, signup, sign-in, recovery, CSRF tokens                                                                                                                                                            |
| `storefront`, `addresses`, `wishlist`                                                                                                                                                                           | Customer self-service: profile, addresses, contact changes, saved products                                                                                                                                                       |
| `admin`, `access`                                                                                                                                                                                               | Roles, operators and what each may do at which location, customers, notification settings, audit trail, home dashboard                                                                                                           |
| `catalog`, `search`                                                                                                                                                                                             | Public catalogue reads, admin product forms, bundles, redirects, FAQ, questions, stock alerts, search words; Meilisearch behind `SearchPort`                                                                                     |
| `media`, `page-builder`, `legal`, `blog`, `events`, `stores`                                                                                                                                                    | Media library and uploads, banners, YouTube, reviews; page layouts; legal pages; blog; launch and sale events; the shop's stores                                                                                                 |
| `languages`, `communications`, `mailboxes`                                                                                                                                                                      | Active languages; the approved messages and their switches; Gmail mailboxes, the admin inbox and Contact Us messages                                                                                                             |
| `cart`, `orders`, `shop-checkout`                                                                                                                                                                               | Cart lifecycle, order creation, the shop's checkout and the payment gateway callbacks                                                                                                                                            |
| `admin-orders`, `orders-setup`, `routing`, `returns`, `disputes`, `wallet`, `gift-cards`, `stock-out-notes`, `commission`                                                                                       | Orders placed in the admin, payments and payment requests, coupons, price zones and business accounts, ships-from routing, returns and credit notes, payment disputes, wallets, gift cards, stock-out notes, salesman commission |
| `currency`, `fx`, `promotions`, `geo`, `payment-methods`                                                                                                                                                        | Currency conversion and exchange rates, coupon validation, countries and PIN codes, the payment methods accepted                                                                                                                 |
| `shipping`                                                                                                                                                                                                      | Shipping rule sets, versions and saved test carts                                                                                                                                                                                |
| `purchasing`                                                                                                                                                                                                    | Suppliers, purchase orders, entries and returns, stock, counts and opening stock                                                                                                                                                 |
| `company`, `locations`, `ledger`, `accounts-templates`, `banks`, `cash`, `counter`, `transfers`, `assets`, `expense-bills`, `delivery-bills`, `self-invoices`, `invoicing`, `gst`, `gov-corrections`, `reports` | The accounts: company, locations, books and journals, account templates, banks, cash and the counter, stock transfers, fixed assets, bills, invoices, GST and TDS, corrections asked by a government office, reports             |
| `documents`, `edocs`                                                                                                                                                                                            | Document formats and signatures, order documents; e-invoices and e-way bills                                                                                                                                                     |
| `payroll`                                                                                                                                                                                                       | Payroll runs, employees, revisions, attendance, its calendars and leave requests, and the worklist                                                                                                                               |
| `insights`                                                                                                                                                                                                      | Business Insights charts, boards and notes, the customer map and the order globe                                                                                                                                                 |
| `exports`                                                                                                                                                                                                       | Admin data exports                                                                                                                                                                                                               |
| `privacy`, `consent`                                                                                                                                                                                            | Consent records, export and erasure requests; consent to offers by email and SMS, stop links and the newsletter                                                                                                                  |
| `sandbox`                                                                                                                                                                                                       | The API sandbox on demo data: one-click demo sign-in, what it would have sent, and the reset. Mounted only with `SANDBOX_MODE=true`                                                                                              |
| `critical-css`                                                                                                                                                                                                  | The critical CSS the shop's server stores and reads, behind its own server key                                                                                                                                                   |
| `worker`                                                                                                                                                                                                        | The background worker process, built from the same image                                                                                                                                                                         |

## Platform behaviour

Every request passes through the same controls: correlation ids, redacted logs, one safe error shape, client-IP rate limiting, strict CORS, cookie sessions and double-submit CSRF. See [Request lifecycle](../backend/request-lifecycle).

## API documentation

| Surface                                                                      | Purpose                                                                |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| [Route inventory](./route-inventory)                                         | Every route with its access rule                                       |
| [OpenAPI and Scalar](./openapi-and-scalar)                                   | The machine-readable contract and the interactive reference            |
| [API sandbox](./sandbox)                                                     | A copy of the API on demo data that the interactive reference sends to |
| [Security and identity](../backend/security-and-identity)                    | Sessions, CSRF, audiences, PIN and permissions                         |
| [Contracts and validation](../backend/contracts-and-validation)              | Request, domain, persistence and response shapes                       |
| [Readiness and verification](../backend/readiness-testing-and-observability) | Health probes and tests                                                |

## Reading the API reference correctly

- An operation summary does not describe the full request and response schema.
- A session guard does not prove ownership. Ownership is checked separately.
- A route does not mean an Angular application uses it.
- `/health/live` shows that the process is running. `/health/ready` shows that its dependencies are usable.

## Limitations

- `PaymentGatewayPort` has a CCAvenue adapter and a PayPal adapter. Without CCAvenue settings the API binds an adapter that refuses every call; PayPal is off unless its keys fit the deployment environment.
- No shipping carrier adapter is bound. `shipping` holds the rule sets that price delivery; it does not book shipments.
- The OpenAPI document describes every contract-checked request and each operation's access, but most operations do not describe their answer. See [OpenAPI and Scalar](./openapi-and-scalar#limitations).
