---
title: Contracts, validation, and serialization
wide: true
description: Zod contract ownership, request parsing, persistence mapping, response safety, and evolution rules.
status: implemented
audience: [beginner, backend, frontend]
last_verified: '2027-01-02'
source_of_truth:
    - packages/contracts/src
    - packages/contracts/src/index.ts
    - packages/contracts/test
    - apps/api/src/common/zod-validation.pipe.ts
    - scripts/check-route-contracts.mjs
    - scripts/api-controllers.mjs
    - packages/adapters-db-mongo/test/model-contract-fields.test.ts
    - packages/adapters-db-mongo/src/mappers.ts
---

# Contracts, validation, and serialization

`packages/contracts` holds zod schemas shared by the API and both Angular applications. A schema validates unknown data at runtime and provides its TypeScript type.

One schema does not represent every layer.

## Four different shapes

| Shape                | Purpose                    |     May contain secrets? | Location             |
| -------------------- | -------------------------- | -----------------------: | -------------------- |
| Request contract     | What one operation accepts |                       No | `packages/contracts` |
| Domain entity        | Business-meaningful value  | No infrastructure fields | Contracts and core   |
| Persistence document | How an adapter stores data | Sometimes, internal only | Mongoose interfaces  |
| Response contract    | What one actor may receive |                    Never | `packages/contracts` |

A signup-finalisation request must not accept `role`, verified identifiers, provider subjects, credential hashes or internal flags merely because those fields exist in storage. The final values come from server-held proof.

## Contract families

| Files                                                                                                                                                                                                                              | Principal schemas                                                                                                                                    | Key rule                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `common.ts`                                                                                                                                                                                                                        | Locales, localized text, ids, money, pagination, errors                                                                                              | The locale set is configuration; failures share one envelope                       |
| `catalog.ts`, `category.ts`, `category-placement.ts`                                                                                                                                                                               | Category lifecycle, placements, facets, SEO                                                                                                          | One canonical placement per category                                               |
| `catalog-read.ts`, `catalog-write.ts`                                                                                                                                                                                              | Storefront cards, listings and product pages; admin product forms                                                                                    | Read models carry resolved prices and images                                       |
| `attribute.ts`, `product.ts`, `product-options.ts`, `product-variant.ts`                                                                                                                                                           | Attributes, lifecycle, option groups, variants                                                                                                       | Only `live` is public; an option's role sets its behaviour                         |
| `product-tag.ts`                                                                                                                                                                                                                   | Tags staff put on products, and what chooses its items by one                                                                                        | For staff only; whatever holds a tag holds its id, never its name                  |
| `product-bundle.ts`, `product-relation.ts`, `product-insight-set.ts`, `stock-alert.ts`                                                                                                                                             | Bundles, relations, weekly insights, stock alerts                                                                                                    | Bundles do not nest                                                                |
| `seo-redirect.ts`, `seo-route.ts`                                                                                                                                                                                                  | Redirect rows and head data                                                                                                                          | One hop from any old address                                                       |
| `media.ts`, `content-block.ts`, `site-settings.ts`                                                                                                                                                                                 | Assets, size roles, banners, typed settings                                                                                                          | Clients receive resolved image URLs                                                |
| `inventory.ts`, `content.ts`                                                                                                                                                                                                       | Ledger and FIFO layers; FAQ, questions, reviews                                                                                                      | Review photos stay private until approved                                          |
| `cart.ts`, `order.ts`, `currency.ts`, `shipping.ts`, `promotion.ts`                                                                                                                                                                | Commerce aggregates, snapshots, quotes                                                                                                               | Canonical product price is INR                                                     |
| `customer.ts`, `admin-user.ts`, `admin-role.ts`, `admin-customer.ts`                                                                                                                                                               | Customer and operator profiles, CRM requests                                                                                                         | Credential material is absent                                                      |
| `session.ts`, `auth.ts`, `signup.ts`, `oauth.ts`, `admin-auth.ts`                                                                                                                                                                  | Sessions and sign-in flows                                                                                                                           | No reusable token in any body                                                      |
| `storefront-account.ts`                                                                                                                                                                                                            | Own profile, address, session and contact requests                                                                                                   | Customer identity comes from the session                                           |
| `auth-internal.ts`                                                                                                                                                                                                                 | OTP, OAuth, reset, invite and rate-limit storage                                                                                                     | Codes and tokens are represented by hashes                                         |
| `consent.ts`, `audit.ts`, `notification.ts`, `admin-bell.ts`                                                                                                                                                                       | Consent, audit, notification settings and outbox, what each person read in the bell                                                                  | Consent and audit records are append-only                                          |
| `marketing-consent.ts`                                                                                                                                                                                                             | Consent to offers by email and SMS: one record per person with its add-only history, stop links, the newsletter, and every wording a person is shown | A stop link works without a sign-in                                                |
| `promotional-sms-hours.ts`                                                                                                                                                                                                         | When an offer SMS may reach a mobile, by country: dated hours, public holidays, time zones, and the page that changes them                           | A change of hours is a new entry, never an edit                                    |
| `permission.ts`, `permission-codes.ts`, `role.ts`                                                                                                                                                                                  | Permission registry, roles, assignments                                                                                                              | Grants normalize against the registry                                              |
| `blog.ts`                                                                                                                                                                                                                          | Blog posts, categories and tags                                                                                                                      | A post goes live only when every language is complete                              |
| `shop-event.ts`                                                                                                                                                                                                                    | Launch and sale events, sale rules, the public event feed                                                                                            | Staff enter times in IST; the server clock decides                                 |
| `store-location.ts`                                                                                                                                                                                                                | The shop's stores for Contact Us                                                                                                                     | Text is per language                                                               |
| `mailbox.ts`                                                                                                                                                                                                                       | Mailboxes, access lists, inbox reads and sends, Contact Us                                                                                           | No Gmail token appears in any request or response                                  |
| `wishlist.ts`, `search-term.ts`, `dashboard.ts`                                                                                                                                                                                    | Saved products, admin search words, admin home figures                                                                                               | The wishlist owner comes from the session                                          |
| `language.ts`, `legal-page.ts`, `page-builder.ts`                                                                                                                                                                                  | Active languages, legal pages, layouts, revisions and schedules                                                                                      | A page goes live only when every shop language is complete                         |
| `countries-not-offered.ts`                                                                                                                                                                                                         | The countries we don't offer, and the one country list every dropdown reads                                                                          | A country is on the list once, by its ISO code                                     |
| `media-library.ts`, `product-draft.ts`, `product-bulk.ts`, `bundle-admin.ts`, `bundle-rules.ts`, `free-with.ts`                                                                                                                    | The Media page, product drafts, bulk actions, bundles                                                                                                | A bundle's price comes from a price method stored in the database                  |
| `purchasing.ts`, `locations.ts`, `shop-details.ts`                                                                                                                                                                                 | Suppliers, purchase orders, entries, returns, stock, locations                                                                                       | Cost fields appear only for holders of `stock.cost`                                |
| `business.ts`, `price-zone.ts`, `coupon.ts`, `order-admin.ts`, `order-payment.ts`, `order-settings.ts`, `order-routing.ts`, `document-numbering.ts`, `shop-orders.ts`, `checkout.ts`                                               | Orders placed in the admin, business accounts, zones, coupons, payments and requests, numbering, the shop's checkout                                 | Prices are worked out on the server                                                |
| `shipping-rules.ts`, `fx.ts`, `payment-methods.ts`, `settlements.ts`                                                                                                                                                               | Shipping rule sets, exchange rates, payment methods, payouts                                                                                         | Rule sets are versioned                                                            |
| `returns.ts`, `refund-vouchers.ts`, `refund-ways.ts`, `paypal-refunds.ts`, `payment-disputes.ts`, `wallet.ts`, `money-held.ts`, `gift-cards.ts`                                                                                    | Returns and credit notes, refunds and the way each payment goes back, disputes, wallets, held money, gift cards                                      | A gift card's code is stored only as its last four and a keyed hash                |
| `stock-out-notes.ts`, `commission.ts`, `rule-builder.ts`                                                                                                                                                                           | Stock-out notes before invoicing; salesman commission rules, entries and statements; the blocks every database-kept rule builder shares              | —                                                                                  |
| `company.ts`, `ledger.ts`, `tax-invoice.ts`, `self-invoices.ts`, `expense-bills.ts`, `delivery-bills.ts`, `books-import.ts`, `accounts-templates.ts`, `accounts-lists.ts`, `assets.ts`, `gov-corrections.ts`, `document-issuer.ts` | Company, journals, invoices, bills, books import, templates, fixed assets, government corrections, each document's seller details                    | —                                                                                  |
| `bank.ts`, `bank-statement.ts`, `bank-reconcile.ts`, `cash.ts`, `counter.ts`, `transfers.ts`                                                                                                                                       | Banks, statements, reconciliation, cash, the counter, stock transfers                                                                                | —                                                                                  |
| `gst.ts`, `gst-returns.ts`, `tds.ts`, `reports.ts`, `edocs.ts`, `document-formats.ts`                                                                                                                                              | GST, TDS, reports, e-documents, document formats                                                                                                     | E-document keys never appear in a response                                         |
| `date-rules.ts`, `old-days.ts`, `keyed-late.ts`, `paper-book.ts`, `paper-returns.ts`                                                                                                                                               | Which days a date may hold, days to put right, entries keyed late, paper invoice books and the return a late paper goes into                         | Every date field has one meaning, and its limits follow from it                    |
| `party-openings.ts`, `small-suppliers.ts`                                                                                                                                                                                          | Customers' and suppliers' balances from before the books start; the day a micro or small supplier is to be paid by                                   | The day to pay by is worked out when it is read, never stored                      |
| `dated-details.ts`, `detail-changes.ts`                                                                                                                                                                                            | Names, addresses and registrations by the day they hold from; what the window shows when a detail that papers carry changes                          | An issued paper keeps the details of its own day                                   |
| `file-imports.ts`                                                                                                                                                                                                                  | Files of any size that are brought in: their parts, rows, answers and states ([Files of any size](./file-imports.md))                                | Nothing of a file counts before the last step                                      |
| `payroll.ts`, `attendance-calendars.ts`, `leave-requests.ts`, `worklist.ts`                                                                                                                                                        | Payroll, attendance, its calendars and leave requests, revisions, the worklist                                                                       | Personal numbers are sealed in storage                                             |
| `insights.ts`, `insights-customer-map.ts`, `insights-globe.ts`                                                                                                                                                                     | Insights charts, boards, notes, settings and queries; the customer map and the order globe                                                           | Access follows the `insights.*` permissions; places come from the delivery address |
| `sandbox.ts`                                                                                                                                                                                                                       | The API sandbox: demo sign-in, what it would have sent, its status and reset, the saved demo copy                                                    | Only a server started with `SANDBOX_MODE` has these routes                         |
| `exports.ts`, `export-parts.ts`, `communication-use.ts`, `ops.ts`, `critical-css.ts`, `address-book.ts`                                                                                                                            | Exports, the approved messages, the operations address, the shop's shared critical CSS, saved addresses                                              | The ops routes carry no personal data                                              |
| `once.ts`                                                                                                                                                                                                                          | The once-only key a save that adds something carries in its header                                                                                   | A key is a UUID; any other text is refused                                         |
| `values.ts`, `phone-text.ts`                                                                                                                                                                                                       | Plain values and functions the browser apps take without zod, as `@saha-textile/contracts/values`                                                    | A schema never belongs there                                                       |

`AttributeValueType`, `ProductRelationTargetType`, `AuthRateLimitScope` and `AuthRateLimitAction` are named exports, so Mongoose schemas derive their allowed values from them instead of copying lists.

## Boundary validation

`ZodValidationPipe` treats input as `unknown`, calls `safeParse`, and returns a sanitized `400` issue list. `pnpm check:route-contracts` reads every file that declares a controller (through `scripts/api-controllers.mjs`, so the controllers declared beside their services count too) and refuses a body, query or path parameter validated by a shape that is not imported from `@saha-textile/contracts`: an inline `z.object(…)` or a constant declared in the file. A contract narrowed in place, such as `AdminPinLoginRequest.pick({ pin: true })`, passes.

## Naming convention

Use module and operation names, not one overloaded entity name.

```text
CatalogProductResponse
CatalogProductListQuery
AdminCreateProductRequest
AdminUpdateProductRequest
AdminProductResponse
CartResponse
AddCartLineRequest
CheckoutQuoteRequest
CheckoutQuoteResponse
PlaceOrderRequest
OrderSummaryResponse
OrderDetailResponse
AdminOrderDetailResponse
```

## Request parsing rule

```mermaid
flowchart LR
    Unknown["unknown HTTP input"] --> Schema["Operation zod schema"]
    Schema -->|success| DTO["Parsed DTO"]
    Schema -->|failure| Error["Stable validation envelope"]
    DTO --> Context["Actor/request context"]
    Context --> UseCase["Application use case input"]
```

- A check's own `message` is a code, such as `selling_above_mrp`, never a sentence: `ZodValidationPipe` sends it on as it stands, and the screen says it in the reader's language. Values the words need go in the issue's `params`. `pnpm check:refusal-words` refuses an English sentence there.
- Apply defaults only when the API owns the default.
- Coerce only deliberate transport forms, such as numeric query strings.
- Reject or strip unknown privileged fields by an explicit, tested rule.
- A TypeScript type assertion performs no runtime validation.
- Validate provider and webhook payloads even after signature verification.

## Response serialization rule

Response contracts are an allowlist. They must make it impossible to leak:

- Password, PIN or OTP hashes.
- Refresh-token or session hashes.
- Provider credentials or raw provider payloads.
- Internal fraud or risk flags.
- Cost layers and supplier terms.
- Admin-only notes.
- Hidden product states.
- Audit metadata not meant for the actor.

Storefront, admin and internal job responses may use different contracts for the same aggregate.

## Persistence mapping

Mappers translate `_id` and `Date` values into contract-friendly ids and ISO strings. The preferred sequence is:

```text
Mongoose lean document
→ explicit adapter mapper
→ domain/contract runtime parse
→ application result
→ actor-specific response parse
```

Parsing twice is acceptable at trust boundaries when it prevents drift or leakage.

### Adding a stored field

Rows saved before a field existed do not have its key. When a contract needs the key (required, nullable without `.optional()`, or filled by a `.default()`), add the field in three places:

1. The model declares a default (`default: null` for "none"), so every new or re-saved row carries the key.
2. The adapter's mapper turns a missing value into that default. A cast such as `doc.media as Variant['media']` does not: the code then receives a value the contract never allowed.
3. A release step writes the key on the rows saved before (see [Release steps](../deployment/release-steps.md)).

`packages/adapters-db-mongo/test/model-contract-fields.test.ts` walks every model's fields against the contract its rows are read with and fails when a row may lack a key the contract needs. It also lists the `Mixed` fields whose contract expects keys inside, which it cannot check; their adapters map those keys. Without the three steps, a row saved before the field existed fails its contract, and the route that reads it answers 500.

## Evolution rules

### Backward-compatible changes

- Add an optional response field.
- Add an optional request field with a server-owned default.
- Add an enum value only when every consumer handles unknown values safely.
- Add an endpoint without changing existing behaviour.

### Potentially breaking changes

- Rename or remove a field.
- Change nullability, unit, currency or timestamp meaning.
- Make an optional request field required.
- Change pagination, sorting, error, idempotency or authorization behaviour.
- Reuse an enum value for a different meaning.

For a breaking change, version the HTTP contract or run a coordinated migration. Do not reinterpret stored data silently.

## Contract test matrix

For every important schema, test:

1. Minimum valid input.
2. Full valid input.
3. Defaults.
4. Each boundary value.
5. Malformed primitives.
6. Missing required fields.
7. Invalid enum, identifier, date or currency.
8. Privileged or secret-field injection.
9. Safe serialization.
10. A fixture from the previous released contract.

## Limitations

- Some path and query values are parsed manually.
- Many responses are returned without being parsed through a response schema.
- Mongoose `Mixed` arrays are cast without runtime validation.
- A contract does not mean a route uses it. Some contract files describe records that no route returns directly.
