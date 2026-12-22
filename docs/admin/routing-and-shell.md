---
title: Admin Routing and Shell
wide: true
description: How admin guards, layouts, lazy routes, and feature families compose the operator workspace.
status: implemented
audience: [beginner, frontend, operator]
last_verified: '2026-12-12'
source_of_truth:
    - apps/admin/src/app/app.routes.ts
    - apps/admin/src/app/routes/content.routes.ts
    - apps/admin/src/app/routes/full.routes.ts
    - apps/admin/src/app/layout
    - apps/admin/src/app/core/guards/auth.guard.ts
    - apps/admin/src/app/core/guards/permission.guard.ts
    - apps/admin/src/app/core/unsaved/unsaved-changes.ts
    - apps/admin/src/app/core/navigation/close-popups-on-history.ts
    - apps/admin/src/app/layout/quick-add/quick-add.ts
    - apps/admin/src/app/features/product/gift-card/gift-card-tabs.ts
    - apps/admin/src/app/features/auth/accept-invite/accept-invite.ts
    - apps/api/src/auth/admin-invite.service.ts
---

# Admin routing and shell

This page explains how an admin URL reaches a feature. The application uses an explicit Angular route graph: the root configuration delegates to two layout shells and lazy-loads feature route arrays.

## Root route order

```mermaid
flowchart TD
    Request["Admin URL"] --> Empty{"Empty path?"}
    Empty -->|Yes| Dash["Redirect to /dashboard"]
    Empty -->|No| Auth{"/auth route?"}
    Auth -->|Yes| AuthRoutes["Lazy authentication routes, unguarded"]
    Auth -->|No| Content{"Content-shell feature?"}
    Content -->|Yes| ContentShell["Guarded: header + sidebar + content + footer"]
    Content -->|No| Full{"Full-shell route?"}
    Full -->|Yes| FullShell["Guarded: full-page error presentation"]
    Full -->|No| NotFound["404 component"]
```

The empty address opens `/dashboard`; signed out, `AuthGuard` sends the visitor on to `/auth/login`. Route order matters because both shells use an empty parent path: the feature child arrays decide which shell claims a URL, and anything no array claims reaches the 404 component (`**`). `routes/content.routes.ts` lists every content-shell family (about fifty); `routes/full.routes.ts` holds `error`.

## Shell responsibilities

### Content shell

Used for the operator workspace. It composes navigation, header, content outlet, footer, loader, and page-level wrapper behaviour. The header's icon controls (menu, search, language, light/dark switch) each show their name on hover. The light/dark switch is remembered in the browser and applied before the app starts (see [Admin Styles and Dark Mode](./styles-and-dark-mode.md)).

The header's right side holds the location chip, then the icon controls at one even gap, then the signed-in name, which ends in "…" when it is long (the full name shows on hover); the profile menu opens from the right, inside the screen.

#### Quick add

Add Product and Add Order are not in the header. A round "+" floats at the bottom right of every content-shell page, above the fixed footer, on phones too (`layout/quick-add`). A press opens the two named actions above it; Escape, a click outside, or the × closes them. Each action follows its permission (`product.create`, `order.create`): with only one allowed, the "+" goes straight to that page, and with neither there is no button. On Add Product or Add Order itself, that page's own action is left out. The button sits under popups, side panels and the Media upload tray, and in a right-to-left language it moves to the bottom left. Its corner, round button and opening fan are the shop theme's `.theme-option`, `.setting-box` and `.theme-setting-2`, copied under the `adm-` prefix.

### Full shell

Used for full-page screens, such as the error pages, where admin navigation should not appear. The `/auth` screens are matched before both shells and are not guarded.

## Guard behaviour

`AuthGuard` checks the sanitized session state resolved from `/auth/admin/me`. The `/auth` family stays unguarded so login, PIN login, recovery and invitation acceptance are reachable; both back-office shells use `canActivate` and `canActivateChild`, redirecting anonymous navigation to `/auth/login`. On success the guard loads the menu badges. Permissions are already in `AuthStore` from `/auth/admin/me`, and so is the company's books year (`financialYear: { startMonth, current }`, from Settings › Company › **Financial year starts**): `AuthStore` hands it to `core/accounts/company-year.ts` before the first page is drawn and clears it on sign-out, and every financial-year preset and group reads it there (`accountsRange`, `bucketRange`, the Insights year names). Any signed-in admin gets it; the route reads no permissions for it. Reading it before `/me` has answered throws `company_year_not_loaded` rather than guessing a month.

Keep these rules in mind:

- The guard is presentation and navigation policy, not API authorization.
- `canActivateChild()` inherits authentication from the protected shell; it does not check permissions.
- `PermissionGuard` reads `route.data.permission`, which may be one code or a list that must all be held, and sends a missing grant to `/error/403`. No route sets it; menu items and actions follow the permissions, and the API refuses the rest.
- Permissions held in the store shape UI only. The API rechecks audience, role, declared permission and current versions.
- After 15 minutes of inactivity the shell opens the idle lock, which accepts the PIN when configured, otherwise the password, through `POST /auth/admin/resume`. The server holds the lock, so a reload or a new tab shows it again (`/me` returns `session.locked`); see [Admin idle lock](/backend/security-and-identity#admin-idle-lock).
- `UnsavedChanges` (started in `app.ts`) makes a reload or tab close with unsaved form work ask the browser's "Leave site?" question, locked or not.
- `closePopupsOnHistory` (also started in `app.ts`) closes a pop-up left open when the browser's Back or Forward button changes the page.
- The sidebar menu comes from `shared/data/menu.ts`; each group and item names the permissions that show it, and groups such as Stock carry a count badge loaded by `MenuStore`.

### Invitation acceptance

An administrator creates an invite with `POST /auth/admin/invites` (permission `admin_user.create`, audited). The API never returns the link. It sends the token once, inside the `admin_invite` MSG91 email: the API builds the whole link, `<admin host>/auth/accept-invite?token=…`, from its own `ADMIN_ORIGIN` and sends it as `invite_url` (owner, 23 Dec 2026: "Code sends the link"), so an invitation sent from staging opens the staging admin. The token also goes on its own while the older template version, which built the link from it, is still active at MSG91.

`/auth/accept-invite` reads the token from the URL once and never copies it into the store or browser storage. The invitee sets a password of at least 12 characters and may set a six-digit PIN. "Prefer PIN" is offered only once a PIN exists. The page posts to `POST /auth/admin/invites/accept`. The token is single-use, stored server-side only as a hash, and expires after seven days.

Acceptance issues no session. The new operator then signs in on `/auth/login` with the credential they just chose. The account receives the permissions recorded on the invite, which may be none. An administrator then assigns a role on the user's edit screen.

## Feature route convention

Most feature families follow a recognizable shape:

| Path                | Purpose                |
| ------------------- | ---------------------- |
| `/feature`          | List or landing screen |
| `/feature/create`   | Creation form          |
| `/feature/edit/:id` | Edit form              |

Orders add `/order/details/:id`, `/order/create` and `/order/checkout`. Products add `/product/drafts`, `/product/bundles`, `/product/bundle-price-methods` and `/product/gift-card`. Blog adds category and tag routes. Settings, Accounts, Cash, Payroll, Stock and Insights (`/insights/:tab`, `/insights/builder`) hold many named screens under their own prefix instead of the list, create and edit shape.

### Real tabs

When a page's tabs are sections of the same page, each tab is a child route of the page's shell, so refresh, Back and links land on the tab and the tab bar stays. Products › Gift card is built this way: `GiftCardTabs` holds the page wrapper, the tab bar (`routerLink` with `routerLinkActive`) and a `router-outlet`, and its child routes are `occasions`, `amounts` and `sold`. The bare `/product/gift-card` redirects to `occasions`.

- **A section is built once.** The `amounts` tab shows Settings › Gift cards' form and the `sold` tab shows Customers › Gift cards' list. Their routes carry `data: { inTab: true }`, and each component then leaves out its own page wrapper. The same components still open on their own pages from the menu.
- **Permissions.** A tab is hidden from a person without its permission (`product.index`, `setting.index`, `customer.index`). Opening the address of a hidden tab sends the person to the first tab they may open.

## Add a route safely

1. Confirm which shell owns the experience.
2. Create or extend the feature’s local `*.routes.ts` file.
3. Lazy-load the standalone component.
4. Reuse the established list/create/edit naming unless the workflow needs a different model.
5. Add authentication and authorization requirements explicitly.
6. Verify deep-link refresh, browser back/forward, invalid IDs, and missing permissions.
7. Keep data loading in query/service layers rather than a route file.

## Authorization flow

```mermaid
sequenceDiagram
    participant O as Operator
    participant UI as Admin UI
    participant API as API
    participant Policy as Authorization policy

    O->>UI: Open or invoke an action
    UI->>UI: Hide or disable unavailable affordance
    UI->>API: Authenticated request
    API->>Policy: Check actor + action + resource
    alt Authorized
        Policy-->>API: Allow
        API-->>UI: Result
    else Denied
        Policy-->>API: Deny
        API-->>UI: 403 response
        UI-->>O: Explain unavailable action
    end
```

The UI permission layer is a convenience. The API enforces access.
