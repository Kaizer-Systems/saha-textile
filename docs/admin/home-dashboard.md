---
title: Admin home page
wide: true
description: How the admin home page reads its figures, how each widget is authorized, and the rules behind periods and stock states.
status: implemented
audience: [frontend, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/admin/src/app/features/dashboard
    - apps/admin/src/app/shared/ui/period-picker
    - apps/admin/src/app/data-access/queries/dashboard.queries.ts
    - apps/api/src/admin/admin-dashboard.controller.ts
    - apps/api/src/admin/admin-dashboard.service.ts
    - packages/contracts/src/dashboard.ts
    - packages/core-domain/src/dashboard
    - packages/adapters-db-mongo/src/repositories/dashboard.repository.ts
---

# Admin home page

The admin home page (`/dashboard`) is the first screen an operator sees after sign-in. It shows sales, orders, customers, stock and reviews, and each widget is authorized on its own. This page is for developers changing a widget or its data, and for administrators deciding which roles see which figures.

## How it works

Each widget has one permission code. The page shows a widget only when the signed-in operator holds its code, and the matching API route refuses the request without it. Hiding the widget is a convenience; the API check is the control.

```mermaid
sequenceDiagram
    participant Page as DashboardComponent
    participant Query as dashboard.queries.ts
    participant API as AdminDashboardController
    participant Service as AdminDashboardService
    participant Repo as MongoDashboardRepository
    Page->>Page: can(code) from AuthStore permissions
    Page->>Query: enabled only when can(code)
    Query->>API: GET /admin/dashboard/... (cookie session)
    API->>API: SessionGuard and RequirePermissions(code)
    API->>Service: validated query
    Service->>Service: resolveDashboardPeriod (India time)
    Service->>Repo: bounded read
    Repo-->>Page: response parsed by the contract schema
```

1. `DashboardComponent` reads the operator's permissions from `AuthStore` and passes `can(code)` as the `enabled` flag of each TanStack query. A widget the operator cannot see sends no request.
2. The template wraps each widget in `*hasPermission`. When the operator holds none of the widget codes, the page shows one message instead of an empty grid, except that an operator who holds `attendance.use` is sent to **My attendance** (`/payroll/my-attendance`) instead.
3. Each route declares `@RequirePermissions` with the widget's code. A request without it receives 403, whether it comes from the page or from anywhere else.
4. The service turns the period into exact instants with `resolveDashboardPeriod` from `packages/core-domain/src/dashboard`, then calls the `DashboardRepository` port.
5. Every read is bounded by a period, a fixed row limit, or both. No route reads a whole collection.

## Reference

### Widgets

| Widget               | Permission               | Source                                          | Shows                                                                                                              |
| -------------------- | ------------------------ | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Total Revenue        | `dashboard.revenue`      | `GET /admin/dashboard/revenue`                  | Amount paid in the chosen period                                                                                   |
| Monthly Revenue      | `dashboard.revenue`      | `GET /admin/dashboard/revenue/monthly`          | Revenue, orders, returns and refunds, and the same month last year, by month, for the chart's own period           |
| Sales by store       | `dashboard.revenue`      | `GET /admin/dashboard/sales-by-store`           | The last 12 months' revenue and orders for each active store and warehouse                                         |
| Total Orders         | `dashboard.orders`       | `GET /admin/dashboard/orders`                   | Purchased orders in the chosen period                                                                              |
| Recent Orders        | `dashboard.orders`       | `GET /admin/dashboard/orders/recent`            | The 5 newest orders in any status                                                                                  |
| Total Customers      | `dashboard.customers`    | `GET /admin/dashboard/customers`                | Customer accounts, leaving out deleted ones                                                                        |
| Top Selling Products | `dashboard.top_products` | `GET /admin/dashboard/top-products`             | The 4 products with the most pieces sold in the chosen period: average price, pieces in N orders, stock and amount |
| Product Stock Report | `dashboard.stock`        | `GET /admin/dashboard/stock`                    | The 8 live variants with the fewest pieces free to sell, optionally in one category                                |
| Latest reviews       | `dashboard.reviews`      | `GET /admin/dashboard/reviews`                  | The 4 newest reviews in any moderation state                                                                       |
| Total Stores         | `setting.index`          | Settings › Stores (`injectStoreLocationsQuery`) | Active store locations                                                                                             |
| Latest blogs         | `blog.index`             | `GET /admin/blog/posts`                         | The 2 newest blog posts                                                                                            |

The six `dashboard.*` codes live in the closed permission registry in `packages/contracts/src/permission.ts` and appear on the role screen under **Dashboard**. No navigation entry uses them, so the registry marks them server-only. The `administrator` system role receives them from `seed:system-roles`, which does not run when the API starts.

The category filter on Product Stock Report reads categories, so it shows only with `category.index`. Review rows link to the review screen only with `review.index`.

### Revenue and orders

- Revenue is the amount paid: the sum of `totalINR` of purchased orders, including shipping and after discounts, less what a stock-out note left out of an order.
- A purchased order has a status in `PURCHASED_ORDER_STATUSES`: `paid`, `processing`, `shipped` or `delivered`. Revenue, order counts and top sellers leave out pending, cancelled and refunded orders.
- Recent Orders lists orders in any status, newest first, so the operator also sees pending and cancelled orders. A row opens `/order/details/:order_number`.
- Monthly Revenue groups orders by calendar month in India time (`Asia/Kolkata`), so an order placed late at night lands in the right month. A month without sales shows zero.
- The chart draws four lines, each with a legend entry that turns it off and on: **Revenue**; **Same month last year** (dashed grey), the whole of each month a year earlier, which reads zero where the shop had no sales a year earlier; **Orders (right-hand scale)**, the number of purchased orders, on its own scale on the right; and **Returns and refunds**, the total of issued credit notes (returns, undelivered and lost parcels, price adjustments) by the month of their own date. Cancelled and draft credit notes are left out. Each legend mark is a short piece of the line it names, in the same colour and thickness, dashed for the same month last year. On a tablet or phone the legend sits under the chart, and a phone draws the chart taller so the legend's rows leave the lines their room.
- The chart has its own period picker (`?period=` on `revenue/monthly`): **Last 12 months**, **This financial year** (from its first month to now), **Last financial year** (all twelve months) and **Custom range** (every month the range touches). The financial year starts in the month set in Settings › Company ("Financial year starts"); the API reads it through `yearStartMonthOf` and `resolveDashboardMonths` (`packages/core-domain/src/dashboard/period.ts`), so no month is assumed in code.
- **Sales by store** sits to the right of the chart. It adds up the last 12 months' purchased orders by the location they ship from (`shipsFromLocationId`); an order with no location counts for the default stock location (`defaultStockLocation`), and when the business has no warehouse, those orders show apart as "No location yet". Every active store and warehouse is listed, the best first, each with a bar against the best one, its amount and its order count, and the card links to Insights › Sales.
- **Top Selling Products** ranks products by pieces sold. A cut of fabric is one piece, a set's own line is none, and a piece left out of its order is not sold. **Avg. price** is the amount divided by the pieces, or by the metres of fabric, in whole rupees; **Pieces** says how many were sold, the metres for fabric, and in how many orders, each order counted once however many of its lines carry the product; **Amount** adds up every line after its coupon.
- Sales by store, Top Selling Products, Recent Orders and Product Stock Report say "No Records Found" only when there are none. One that can't be read says so, with **Try again**.
- From 1200 px wide, Top Selling Products and Recent Orders share the row half and half, and the home page's table columns take only the room they need, with words one pixel smaller than elsewhere, so neither card scrolls sideways. Recent Orders gives the day and the month of an order ("25 Dec") and heads its status column **Status**.

### Periods

The Total Revenue and Total Orders tiles each carry their own period picker. Both default to the last 12 months. The query string is `?period=<value>`, plus `from` and `to` for a custom period.

| `period`          | Range read                                                       |
| ----------------- | ---------------------------------------------------------------- |
| `last_12_months`  | This calendar month and the eleven before it, up to now          |
| `last_30_days`    | Today and the 29 days before it, up to now                       |
| `last_month`      | The previous calendar month                                      |
| `last_quarter`    | The previous calendar quarter                                    |
| `current_quarter` | This calendar quarter, up to now                                 |
| `custom`          | `from` to `to`, both calendar days, inclusive                    |
| `today`           | Today, up to now (Top Selling Products filter)                   |
| `last_week`       | The previous Monday-to-Sunday week (Top Selling Products filter) |
| `this_year`       | This calendar year, up to now (Top Selling Products filter)      |

- Every day starts at midnight in India, not at UTC midnight. India has no daylight saving, so one fixed offset is exact.
- `last_12_months` covers the same months as the Monthly Revenue chart, so the tile and the chart add up to the same figure.
- A custom period spans at most `DASHBOARD_CUSTOM_RANGE_MAX_MONTHS` (24) months, and `from` must not be after `to`. The contract refuses anything else with 400.
- The picker repeats the limit as `CUSTOM_RANGE_MAX_MONTHS`, because the admin imports only types from `@saha-textile/contracts`. A spec holds the two values equal.

### Period picker

The picker is `app-period-picker` in `shared/ui/period-picker`, shared by the home page and other screens. Its inputs fit it to each page:

| Input           | Effect                                                                                                                                                                  |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `choices`       | The presets offered. The home page uses the dashboard's six; the accounts lists pass their own (`today`, `last_7_days`, `this_month`, `this_fy` and `last_fy` as well). |
| `displayMonths` | How many months the custom range calendar shows side by side (one by default).                                                                                          |
| `placement`     | Where the menu opens (below, then above, by default).                                                                                                                   |
| `single`        | One click picks the day.                                                                                                                                                |
| `ends`          | The limits of each end, when the calendar is the one of `app-range-box`; see [the calendars](./date-rules.md#the-calendars).                                            |
| `rangeOnAnchor` | False keeps "Custom range…" on the link after dates are picked, for a page that shows the dates itself (the order globe card).                                          |

The attendance calendars' Custom button shows two months and opens its menu below it, running right over the calendar where it fits.

Custom range shows one box and the calendar inside the menu. The first click sets the first day, and the days up to the one under the pointer are shaded. The second click, on the same day or a later one, sets the last day, sends the range and closes the menu; a click before the first day starts again there. The box reads `2026-11-09 → …`, then `2026-11-09 → 2026-11-20`. The calendar is drawn afresh each time the menu opens, on the picked range or on the current month.

### Stock states

`dashboardStockState` gives each variant one state, using the same rule as the storefront's Low stock badge. The quantity is the pieces free to sell: in stock, less held, less kept for orders.

1. A quantity of zero or less is **Out of stock**.
2. Otherwise the threshold is the variant's `lowStockThreshold`, else the product's, else `SHOP_LOW_STOCK_THRESHOLD` (2).
3. A quantity at or below the threshold is **Low stock**. Above it is **In stock**.

Only live variants of live products with tracked stock appear, sorted by what is left, lowest first. Fabric is written and sorted in metres (4 m comes before 5 pieces), while its threshold is compared in the tenths of a metre that stock keeps.

### Row limits and indexes

`DASHBOARD_LIST_LIMITS` sets the row count of each list: recent orders 5, top products 4, stock 8, reviews 4. The API never returns more.

| Collection        | Index                                                            | Serves                                             |
| ----------------- | ---------------------------------------------------------------- | -------------------------------------------------- |
| `orders`          | `{ createdAt: -1, _id: -1 }`                                     | Recent Orders                                      |
| `orders`          | `{ status: 1, createdAt: -1, _id: -1 }`                          | Revenue, order counts, top sellers, sales by store |
| `creditNotes`     | `{ date: -1, createdAt: -1, _id: -1 }`                           | Returns and refunds on the chart                   |
| `productVariants` | `{ status: 1, 'stock.tracked': 1, 'stock.quantity': 1, _id: 1 }` | Product Stock Report                               |
| `reviews`         | `{ createdAt: -1, _id: -1 }`                                     | Latest reviews                                     |

## Procedures

### Give a role access to some widgets

1. Open **Roles** and edit the role.
2. Under **Dashboard**, tick the codes for the widgets the role should see.
3. Save. Holders see the change on their next request, because a role change invalidates their permission version.

### Give the administrator role new widget codes

Codes added to the registry reach the `administrator` role only through the seed:

```bash
pnpm --filter @saha-textile/adapters-db-mongo seed:system-roles
```

Until the seed runs, the widgets behind those codes stay hidden from the administrator and their routes return 403.

### Add a widget

1. Add a code to `PERMISSION_CODES` in `packages/contracts/src/permission-codes.ts`, with a server-only reason in `permission.ts` when no navigation entry uses it.
2. Add the response schema to `packages/contracts/src/dashboard.ts` and a method to the `DashboardRepository` port.
3. Implement the method in `MongoDashboardRepository` with a period or a row limit, and add an index for its sort.
4. Add the route to `AdminDashboardController` with `@RequirePermissions`, then run `pnpm check:route-authorization` and `pnpm check:route-contracts`.
5. Add the code to `WIDGET_PERMISSIONS` in `features/dashboard/dashboard.ts`, gate the widget with `*hasPermission`, and pass `can(code)` as the query's `enabled` flag.
6. Feed tables from signals. A table config object changed in place does not redraw when no other widget triggers change detection.
7. Test the page with a role that holds only the new code.

## Limitations

- The response shapes in `packages/contracts/src/dashboard.ts` serve the home page only, so nothing else should depend on them.
- Insights has no Monthly Revenue view with the home page's measure: Insights › Sales over time measures sales after coupons, from the daily summary.
- `injectRevenueChartQuery` and `DashboardService.getRevenueChart` (the demo commission line's data) are in the code and unused by the home page.
- The home page's charts use ApexCharts.

## Related pages

- [Admin overview](./overview)
- [Admin state and data](./state-and-data)
- [Security and identity](../backend/security-and-identity)
- [Route inventory](../api/route-inventory)
