---
title: Admin Orientation
wide: true
description: What the admin application is, how it is organized, and what to check before changing it.
status: implemented
audience: [beginner, frontend, operator]
last_verified: '2026-12-12'
source_of_truth:
    - apps/admin/src/app
    - apps/admin/src/app/shared/data/menu.ts
    - apps/admin/src/app/routes
    - apps/admin/src/app/core
    - apps/api/src/admin
    - apps/api/src/first-admin.ts
---

# Admin orientation

The admin application is the private workspace for operators. It covers the catalogue, orders, accounts, stock, people, content, configuration and reporting. It is an Angular 22 single-page application with lazy-loaded feature routes. Nearly every screen reads and writes through the API; a small set of older screens still reads static JSON (see [State and data](./state-and-data#data-sources)).

## Recommended reading sequence

1. [Application atlas](./application-atlas): filter features by status.
2. [Routing and shell](./routing-and-shell): follow a URL through guards, layouts and feature routes.
3. [State and data](./state-and-data): understand queries, stores, interceptors and data sources.
4. [Forms, tables, and CRUD](./forms-tables-and-crud): use the established interaction patterns.
5. [Contributor recipes](./contributor-recipes): add a feature step by step.

## Mental model

```mermaid
flowchart LR
    Operator["Operator"] --> Router["Angular Router"]
    Router --> Guard["Authentication guard"]
    Guard --> Shell["Content or full-page shell"]
    Shell --> Feature["Lazy feature route"]
    Feature --> Query["TanStack query"]
    Query --> Gateway["Typed gateway or service"]
    Gateway --> Source{"Data source"}
    Source --> API["Saha Textile API"]
    Source --> JSON["Static JSON files in public/assets/data"]
```

## Menu areas

The sidebar comes from `shared/data/menu.ts` and is filtered by the permissions in `AuthStore`. Each group appears when the signed-in person holds one of its permissions.

| Area                                       | Items                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Dashboard                                  | The home page; see [Admin home page](./home-dashboard)                                                                                                                                                                                                                                                                                           |
| Insights                                   | Overview, Deep dives, Boards and Reports; see [Business Insights](./insights)                                                                                                                                                                                                                                                                    |
| Inbox                                      | The shop's Gmail mailboxes; see [Inbox and Mailboxes](./inbox-and-mailboxes)                                                                                                                                                                                                                                                                     |
| Users                                      | Add user, All users and Roles                                                                                                                                                                                                                                                                                                                    |
| Customers                                  | Add customer, All customers, Customer ledger, Gift cards, Businesses and Zones                                                                                                                                                                                                                                                                   |
| Products                                   | Add product, All products, Bundles, Bundle price methods, Gift card, Drafts, Attributes, Measurements, Add-on templates, Redirects, Search words, Categories, Tags and Questions and answers                                                                                                                                                     |
| Accounts                                   | Overview, Day book, Sales and purchases, Vouchers, Ledgers, Banks, Settlements, Shipping, GST returns, GSTR-2B, GST reports, TDS payable, E-invoices, E-way bills, Recurring, Assets, Reports, Periods and Import                                                                                                                                |
| Cash                                       | Today, Sheets, Petty expenses, Expense claims, Differences, Counter exchange and Counter summary                                                                                                                                                                                                                                                 |
| Worklist                                   | Everything waiting on the signed-in person                                                                                                                                                                                                                                                                                                       |
| Payroll                                    | My attendance, Employees, Structures, Attendance, Runs, Increments, Advances and Statutory                                                                                                                                                                                                                                                       |
| Purchases                                  | Purchase orders, Purchase entries, Expense bills, Purchase returns, Suppliers and Opening stock; see [Purchases and stock](./purchases-and-stock)                                                                                                                                                                                                |
| Stock                                      | All stock, Held stock, Approvals, Counts, Reorder list, Movements, Reports, Stock by location and Transfers                                                                                                                                                                                                                                      |
| Orders                                     | All orders and Create order                                                                                                                                                                                                                                                                                                                      |
| Media                                      | The file manager; see [Media page](./media-page)                                                                                                                                                                                                                                                                                                 |
| Blog                                       | All blogs, Categories and Tags                                                                                                                                                                                                                                                                                                                   |
| Pages                                      | The four legal pages; see [Pages](./pages)                                                                                                                                                                                                                                                                                                       |
| Taxes                                      | Tax rates                                                                                                                                                                                                                                                                                                                                        |
| Shipping                                   | Overview, Rule sets, Where rules apply, Couriers and Orders abroad; see [Shipping](./shipping)                                                                                                                                                                                                                                                   |
| Coupons, Events                            | Coupons; All events, New launch and New sale                                                                                                                                                                                                                                                                                                     |
| Currencies, Points, Refunds, Reviews, FAQs | One screen each                                                                                                                                                                                                                                                                                                                                  |
| Store Front                                | Page Builder, Theme options, Home banners and Storefront settings; see [Page Builder](./page-builder)                                                                                                                                                                                                                                            |
| Settings                                   | General, Brand Kit, Stores, Mailboxes, Languages, Image profiles, Communications, Gift cards, Purchases and stock, Shop details, Company, GST registrations, Cash boxes, Payment methods, Audit trail, Payroll rules, Accounts templates, Locations, Order routing, E-documents, Features, Document formats, Notifications and Insights settings |

## Capabilities

| Capability       | How it works                                                                                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Route graph      | Authentication, two shells, a fallback and about fifty lazy feature families                                                                                                |
| Admin shell      | Header, sidebar, footer, loader, page wrapper and the floating Quick add button                                                                                             |
| Authentication   | Cookie sessions, password and PIN sign-in, recovery, invites and the idle lock                                                                                              |
| Account Security | PIN, password and session management at `/account`                                                                                                                          |
| Authority        | Roles, operators and role assignments against the permission registry                                                                                                       |
| Customers        | List, create, edit, soft delete, recycle bin, restore, customer ledger, businesses and price zones                                                                          |
| Catalogue        | Product form with Save and next, bulk actions and drafts, bundles, categories, attributes with swatch pictures, redirects, add-on templates, FAQ, and questions and answers |
| Orders           | Order list and page, create order and checkout on the real API, refunds                                                                                                     |
| Money            | Accounts (books, GST, TDS, banks, assets), cash, payroll, expense bills and e-documents                                                                                     |
| Stock            | Purchases, stock with held pieces and approvals, counts, opening stock, reports, transfers between locations                                                                |
| Media            | Media library, image profiles, home banners, review moderation and the YouTube field                                                                                        |
| Content          | Blog posts, categories and tags; legal pages; launch and sale events; Page Builder                                                                                          |
| Search           | Search words and Storefront settings › Search                                                                                                                               |
| Header search    | Finds admin pages, Storefront settings tabs and Brand Kit sections from the header box; see [Admin Search](./search.md)                                                     |
| Insights         | Charts, boards, a chart builder and reports, with the filter bar kept in the address; see [Business Insights](./insights)                                                   |
| Settings         | Brand Kit, Stores, Mailboxes, Languages, communications, company, locations, order routing, document formats and the rest of the Settings menu                              |
| Theme colour     | Brand Kit › Admin theme colour sets `--theme-color`; every admin style reads it, so nothing types the theme hex                                                             |
| Notifications    | Channel switches, usage and templates                                                                                                                                       |
| Tables and forms | Shared search, pagination, selection that survives paging, actions and permission-aware UI                                                                                  |

## Feature families

The content shell lazy-loads (the path is the family's first URL segment): dashboard, insights, account, role, admin-user, customer, attribute, measurement, addon-template, tag, redirect, search-term, storefront-setting, blog, page, tax, category, shipping, media, event, coupon, product, currency, customer-ledger, point, setting, accounts, cash, transfers, worklist, payroll, order-status, order, theme-option, page-builder, home-banners, review, faq, inbox, notification, refund, purchase-entries, expense-bills, stock-counts, opening-stock, stock, purchase-returns, purchase-orders, suppliers, businesses, zones and qna. The full shell holds `error`; `auth` is matched before both shells.

Most families have create and edit routes. Orders add details, create-order and checkout routes. Products add drafts, bundles and bundle price methods. Blog adds category and tag routes.

## Directory ownership

| Directory                | Owns                                                    | Should not own               |
| ------------------------ | ------------------------------------------------------- | ---------------------------- |
| `routes/`, `*.routes.ts` | URL composition and lazy boundaries                     | Domain rules                 |
| `layout/`                | Admin chrome and page shells                            | Feature CRUD logic           |
| `features/`              | Operator workflows and presentation                     | Hard-coded transport         |
| `core/<area>/`           | Typed gateways to the API, one folder per area          | Presentation                 |
| `core/insights/`         | The Insights gateway, `InsightsState` and chart colours | Page layout                  |
| `data-access/queries/`   | Remote cache keys and read lifecycles                   | Form-local state             |
| `data-access/services/`  | Typed transport methods                                 | Authorization policy         |
| `core/state/`            | Session, menu, settings, loader and cart state          | Copies of remote collections |
| `shared/ui/`             | Tables, fields, upload controls, modals, pagination     | Feature orchestration        |
| `shared/directives/`     | Reusable presentation behaviour                         | Access control               |

:::danger UI permissions are not authorization
Hiding an action improves usability but does not secure it. The API authenticates the actor and authorizes the resource and action on every request.
:::

## Theme colour

See [Brand Kit](./brand-kit.md) for the screen that sets it.

`app.ts` sets `--theme-color` on the page root from the Brand Kit's `adminThemeColor` (the last colour is kept in this browser so the next start paints in it), and Brand Kit previews a picked colour at once and restores the saved one if the page closes unsaved. Styles never type the theme's hex. They use the helpers in `public/assets/scss/utils/_theme-color.scss`:

| Helper            | Gives                                                          |
| ----------------- | -------------------------------------------------------------- |
| `tc($c)`          | `var(--theme-color)`                                           |
| `tc-alpha($c, n)` | The theme colour at `n` percent, through `color-mix()`         |
| `tc-shade($c, n)` | The theme colour `n` points lighter or darker, keeping its hue |

Charts read the colour at run time through `themeColor()` in `core/brand/theme-color.ts`. The SCSS `$primary-color` variable is kept only so old rules still compile.

## Before making an admin change

- Identify the feature route and its shell.
- Trace every displayed record to its query and service.
- Confirm whether the action is a real write or has no backend.
- Reuse shared table, form and upload components.
- Design writes around shared contracts, error recovery and auditability.

## Limitations

- Refunds, Taxes, Order statuses, Theme options, the points history, product tags, the country and state lists and the customer ledger's wallet figures read static JSON files from `public/assets/data`; actions on those screens that have no endpoint do nothing on the server.
- On the home page, only the chart's commission line reads JSON data. The other widgets read the API. See [Admin home page](./home-dashboard).
- `PermissionGuard` exists but no route uses it; menu items and actions follow permissions, and the API enforces them.
