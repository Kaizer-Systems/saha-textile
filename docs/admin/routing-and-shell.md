---
title: Admin routing and shell
wide: true
description: How admin guards, layouts, lazy routes, and feature families compose the operator workspace.
status: implemented
audience: [beginner, frontend, operator]
last_verified: '2027-01-02'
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

An admin URL reaches a feature through an explicit Angular route graph: the root configuration delegates to two layout shells and lazy-loads feature route arrays.

## Root route order

```mermaid
flowchart TD
    Request["Admin URL"] --> Empty{"Empty path?"}
    Empty -->|Yes| Dash["Redirect to /dashboard"]
    Empty -->|No| Auth{"/auth route?"}
    Auth -->|Yes| AuthRoutes["Lazy authentication routes, unguarded"]
    Auth -->|No| Content{"Content-shell feature?"}
    Content -->|Yes| ContentShell["Signed in and permitted: header + sidebar + content + footer"]
    Content -->|No| Full{"Full-shell route?"}
    Full -->|Yes| FullShell["Guarded: full-page error presentation"]
    Full -->|No| NotFound["404 component"]
```

The empty address opens `/dashboard`; signed out, `AuthGuard` sends the visitor on to `/auth/login`. Route order matters because both shells use an empty parent path: the feature child arrays decide which shell claims a URL, and anything no array claims reaches the 404 component (`**`). `routes/content.routes.ts` lists every content-shell family (about fifty), each with the permission its pages ask for; `routes/full.routes.ts` holds `error`, which includes the No access page (`/error/403`).

## Shell responsibilities

### Content shell

Used for the operator workspace. It composes navigation, header, content outlet, footer, loader, and page-level wrapper behaviour. The header's icon controls (menu, search, language, light/dark switch) each show their name on hover. The light/dark switch is remembered in the browser and applied before the app starts (see [Admin styles and dark mode](./styles-and-dark-mode.md)).

The header's right side holds the location chip (below desktop width, its short form: the pin and the location's short code), then the icon controls at one even gap, then the signed-in name, which ends in "…" when it is long (the full name shows on hover); the profile menu opens from the right, inside the screen.

#### Quick add

Add Product and Add Order open from a round "+" that floats at the bottom right of every content-shell page, above the fixed footer, on phones too (`layout/quick-add`); the header carries neither. A press opens the two named actions above it; Escape, a click outside, or the × closes them. Each action follows its permission (`product.create`, `order.create`): with only one allowed, the "+" goes straight to that page, and with neither there is no button. On Add Product or Add Order itself, that page's own action is left out. Every content-shell page ends with room under its last button (the footer's own padding), so at the end of a page the "+" stands below Save and never on it. The button sits under popups, side panels and the Media upload tray, and in a right-to-left language it moves to the bottom left. Its corner, round button and opening fan are the shop theme's `.theme-option`, `.setting-box` and `.theme-setting-2`, copied under the `adm-` prefix.

#### The bell

The bell in the header (`layout/header/widgets/notification`) lists what needs the signed-in person: the worklist's count, storage nearly full, missing pictures, stock lines, files that are brought in, Page Builder drafts to review and layouts with problems, a deleted language's stored text, and notifications. An unread line is bold, and the badge counts the unread ones.

- Opening a line reads it. **Mark all as read** in the panel's header reads every line at once: the badge goes, the bold goes, and the lines stay and still open where they point. The button shows only while something is unread.
- What is read is kept per person on the server, with the number the line said then. A line is unread again when its number rises (15 rows waiting, then 16). When the number falls, the lower one is kept, so the next rise counts again. A draft sent for review again, and a language reminder after another 30 days, are new lines. So is a file that is brought in, each time it says something else: rows that wait for an answer, ready to go on, no room, come in.
- `BellReads` (`core/bell/bell-reads.ts`) holds what was read and names each line (`bellLine`). The badge waits for the first answer, so no count shows that the answer takes away again. `features/notification` uses the same reads.

| Method and path         | Purpose                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------------------- |
| `GET /admin/bell/read`  | The lines the signed-in person read, each with the number it said then.                     |
| `POST /admin/bell/read` | Marks lines read: `{ lines: [{ line, count }] }`, up to 200. The answer is every line kept. |

Both routes need only a signed-in admin and work on that person's own account. The lines are the `bellRead` field of the account in `adminUsers`, the 200 read last. Marking is one update of that account, so two tabs pressing at the same moment both count, and the same press again changes nothing.

### Full shell

Used for full-page screens, such as the error pages, where admin navigation should not appear. The `/auth` screens are matched before both shells and are not guarded.

## Guard behaviour

`AuthGuard` checks the sanitized session state resolved from `/auth/admin/me`. The `/auth` family stays unguarded so login, PIN login, recovery and invitation acceptance are reachable; both back-office shells use `canActivate` and `canActivateChild`, redirecting anonymous navigation to `/auth/login`. The content shell adds `PermissionGuard` as a second `canActivateChild`, so every page under it is asked for its permission. On success the guard loads the menu badges. `AuthStore` holds the permissions from `/auth/admin/me` and the company's books year (`financialYear: { startMonth, current }`, from Settings › Company › **Financial year starts**). It hands the year to `core/accounts/company-year.ts` before the first page is drawn and clears it on sign-out, and every financial-year preset and group reads it there (`accountsRange`, `bucketRange`, the Insights year names). Any signed-in admin gets it; the route reads no permissions for it. Reading it before `/me` has answered throws `company_year_not_loaded` rather than guessing a month.

The rules:

- The guard is presentation and navigation policy, not API authorization.
- `PermissionGuard` reads `route.data.permission`, written with the `asks()` helper so a mistyped code fails the typecheck: one code, a list of which any one is enough (as the menu's `acl_permission`), every one of several codes written with `asksEvery('a', 'b')` (for a page whose own save asks the server for all of them, such as the add-on template form, which asks Edit products and Change prices), or `SIGNED_IN` for a page every signed-in person uses (the dashboard, `/account`, the Worklist and their own notifications). A person without it lands on the No access page, `/error/403`.
- A lazy section's `data` in `routes/content.routes.ts` is the default for its pages; a child route with its own `data` asks for that instead (a create page asks for the create code, an edit page for the edit code). A route that only groups others is passed, and its pages are asked one by one.
- A page under the content shell that asks for nothing is refused, so a route added without a permission is noticed at once.
- Permissions held in the store shape UI only. The API rechecks audience, role, declared permission and current versions.
- After 15 minutes of inactivity the shell opens the idle lock, which accepts the PIN when configured, otherwise the password, through `POST /auth/admin/resume`. Tries there are counted for this browser and the person, and each refused one is in the audit log. The server holds the lock, so a reload or a new tab shows it again (`/me` returns `session.locked`); see [Admin idle lock](/backend/security-and-identity#admin-idle-lock).
- `UnsavedChanges` (started in `app.ts`) makes a reload or tab close with unsaved form work ask the browser's "Leave site?" question, locked or not.
- `closePopupsOnHistory` (also started in `app.ts`) closes a pop-up left open when the browser's Back or Forward button changes the page.
- The sidebar menu comes from `shared/data/menu.ts`; each group and item names the permissions that show it, a page of whole-company figures shows only to someone who sees every location, and groups such as Stock carry a count badge loaded by `MenuStore`. The group holding the open page stays open with the page's entry marked: the entry whose path is the whole address or its longest leading part (`menuTrail` in `layout/sidebar/sidebar.ts`), whatever the page keeps in its query.

### Invitation acceptance

An invitation is sent with `POST /auth/admin/invites` (permissions `admin_user.create` and `admin_user_role.assign`, audited). It carries the person's names, their role, any extra permissions (each with its module's See) and their locations, each checked against what the sender may give; see [Users, roles and audit](./users-roles-and-audit). The API never returns the link. It sends the token once, inside the `admin_invite` MSG91 email: the API builds the whole link, `<admin host>/auth/accept-invite?token=…`, from its own `ADMIN_ORIGIN` and sends it as `invite_url`, so an invitation sent from staging opens the staging admin. The token is also sent as its own variable, for the MSG91 template version that builds the link from it.

`/auth/accept-invite` reads the token from the URL once and never copies it into the store or browser storage. The name and the staff ID come from the invitation, so the page asks for neither. The invitee sets a password of at least 12 characters and may set a six-digit PIN. "Prefer PIN" is offered only once a PIN exists. The page posts to `POST /auth/admin/invites/accept`. The token is single-use, stored server-side only as a hash, and expires after seven days.

Acceptance issues no session: the page shows the new staff ID, and the operator then signs in on `/auth/login` with the credential they chose. Acceptance is one transaction that uses up the link and makes the account with its password, role, extras, locations and staff ID. The grant rules are checked again at that moment; when the sender has been switched off or has lost the right to give a part of it, the answer is `invitation_void` and nothing is made.

## Feature route convention

Most feature families follow a recognizable shape:

| Path                | Purpose                |
| ------------------- | ---------------------- |
| `/feature`          | List or landing screen |
| `/feature/create`   | Creation form          |
| `/feature/edit/:id` | Edit form              |

Orders add `/order/details/:id`, `/order/create` and `/order/checkout`. Products add `/product/drafts`, `/product/bundles`, `/product/bundle-price-methods` and `/product/gift-card`; Customers › Gift cards is its own family, `/gift-cards`. Blog adds category and tag routes. Settings, Accounts, Cash, Payroll, Stock and Insights (`/insights/:tab`, `/insights/builder`) hold many named screens under their own prefix instead of the list, create and edit shape.

### Real tabs

When a page's tabs are sections of the same page, each tab is a child route of the page's shell, so refresh, Back and links land on the tab and the tab bar stays. Products › Gift card is built this way: `GiftCardTabs` holds the page wrapper, the tab bar (`routerLink` with `routerLinkActive`) and a `router-outlet`, and its child routes are `occasions`, `amounts` and `sold`. The bare `/product/gift-card` redirects to `occasions`.

- **A section is built once.** The `amounts` tab shows Settings › Gift cards' form and the `sold` tab shows Customers › Gift cards' list. Their routes carry `data: { inTab: true }`, and each component then leaves out its own page wrapper. The same components also open on their own pages from the menu.
- **Permissions.** A tab is hidden from a person without its permission (`product.index`, `setting.index`, `customer.index`). Opening the address of a hidden tab sends the person to the first tab they may open.

## Add a route safely

1. Confirm which shell owns the experience.
2. Create or extend the feature’s local `*.routes.ts` file.
3. Lazy-load the standalone component.
4. Reuse the established list/create/edit naming unless the workflow needs a different model.
5. Name the permission that opens each page with `data: asks('<code>')` (`core/guards/permission.guard.ts`); a page under the content shell without one shows No access. Use the code the page's first read asks for on the server; when the page's own save asks for several codes together, ask for all of them with `asksEvery`. A read the page makes of another module's data (a list of locations, categories or suppliers) must be one its own people may make: either the route opens for the page's permission, or the page reads it only for someone who holds the route's permission (`enabled` on the query).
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
