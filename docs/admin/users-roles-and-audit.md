---
title: Admin › Users, roles and the audit trail
wide: true
description: How back-office users are invited, enabled and given roles, how a role's permission codes are chosen and resolved, and how Settings › Audit trail reads what every user changed.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-05'
source_of_truth:
    - apps/admin/src/app/features/user
    - apps/admin/src/app/features/role
    - apps/admin/src/app/features/audit
    - apps/admin/src/app/core/admin-users
    - apps/admin/src/app/core/admin-roles
    - apps/admin/src/app/core/worklist/audit.gateway.ts
    - apps/api/src/admin/admin-users.controller.ts
    - apps/api/src/admin/admin-users.service.ts
    - apps/api/src/admin/roles.controller.ts
    - apps/api/src/admin/roles.service.ts
    - apps/api/src/admin/permissions.controller.ts
    - apps/api/src/admin/audit-logs.controller.ts
    - apps/api/src/admin/audit-logs.service.ts
    - apps/api/src/auth/admin-auth.controller.ts
    - packages/contracts/src/admin-user.ts
    - packages/contracts/src/admin-role.ts
    - packages/contracts/src/role.ts
    - packages/contracts/src/permission.ts
    - packages/contracts/src/audit.ts
    - packages/core-domain/src/auth/effective-permissions.ts
    - packages/adapters-db-mongo/src/seed/system-roles.ts
---

# Admin › Users, roles and the audit trail

**Users** in the sidebar holds **Add User**, **All Users** and **Role**. They manage the people who sign in to the admin (operators). Shop customers are a separate population with their own screens; see [Customers](./customers). The audit trail sits under **Settings**. This page is for administrators who decide who may do what, and for developers who add a permission or change an authority rule.

## Two tiers and a permission set

Every operator has a coarse role, `staff` or `admin`, and a set of permission codes.

- The coarse role is a ceiling. A role that sits above the holder's own tier contributes nothing, so demoting a user also removes the authority of any higher-tier role they still hold.
- Permission codes decide what a user may do. A user's effective permissions are the union of the codes on their account and the codes of every role they hold, capped by the ceiling above (`resolveEffectivePermissions` in `packages/core-domain/src/auth/effective-permissions.ts`).
- The registry of codes is the closed enum `PermissionCode` in `packages/contracts/src/permission.ts`. A code has the form `resource.action`, for example `customer.index`. `@RequirePermissions` on an API route takes this union, so a mistyped code fails to compile. Each argument must be held; an argument that is a list is met by any one of its codes, as Payroll › Attendance's reads take `['attendance.index', 'attendance.export']` (the OpenAPI document and the API reference word it "attendance.index or attendance.export"). A role or an account cannot hold a code that is not in the registry.
- Operators are `admin_user.*`; shop customers are `customer.*`. There is no `admin_user.destroy`: an operator is disabled, never deleted, so the audit trail keeps its subject.
- `SERVER_ONLY_PERMISSION_CODES` in the same file lists codes that guard a route or a control but have no sidebar entry, each with the surface it guards. A check script keeps the sidebar and the registry in agreement.

`GET /admin/permissions` (`permission.index`) returns every code with its resource, its action and whether it is server-only. The role form builds its checkbox list from it.

## System roles

Two roles are seeded and cannot be edited or deleted through the admin:

| Role              | Key                | Base role | Holds                                 |
| ----------------- | ------------------ | --------- | ------------------------------------- |
| **Administrator** | `administrator`    | `admin`   | Every code in the registry            |
| **Staff**         | `staff_attendance` | `staff`   | `attendance.use` (My attendance only) |

They are written by `pnpm --filter @saha-textile/adapters-db-mongo seed:system-roles`, which is safe to repeat and is the way a code added to the registry reaches the Administrator role. The command is not part of application start.

## Add User and All Users

| Screen        | Route                  | Permission          |
| ------------- | ---------------------- | ------------------- |
| **All Users** | `/admin-user`          | `admin_user.index`  |
| **Add User**  | `/admin-user/create`   | `admin_user.create` |
| Edit user     | `/admin-user/edit/:id` | `admin_user.update` |

**All Users** lists **Name**, **Email**, **Role** (the coarse role), **Created At** and a **Status** switch. The switch sets the account to `active` or `disabled`. The row action **Edit** opens the edit page.

**Add User** asks for **Email** and **Role** (**Staff** or **Admin**), then **Save User**. It does not create the account directly: it sends an invitation (`POST /auth/admin/invites`, `admin_user.create`). The invitation link exists only in the email; the API never returns the token. The invited person accepts it at `POST /auth/admin/invites/accept` and sets their own credentials. Pending invitations are listed at `GET /auth/admin/invites` and revoked at `DELETE /auth/admin/invites/:id`, both under `admin_user.create`. Invitations are stored in `adminInvites`.

The edit page (**Update User**) shows the email and coarse role read only and a status switch. Below it:

- **Roles** lists the roles the user holds, each with **Delete**, and a picker with **Add** for roles the user does not hold yet. Granting needs `admin_user_role.assign`; taking one away needs `admin_user_role.revoke`. A note explains how to give one permission to one person: make a small role that holds only that code and add it to the user.
- **Locations** (see below).

An account has one of four statuses: `active`, `pending`, `disabled` or `locked`. A non-active account cannot receive new sessions.

### API

| Method and path                             | Permission               | Behaviour                                                                         |
| ------------------------------------------- | ------------------------ | --------------------------------------------------------------------------------- |
| `GET /admin/users`                          | `admin_user.index`       | Operator list, paged (`page`, `pageSize`).                                        |
| `GET /admin/users/:userId/authority`        | `admin_user.index`       | The roles held and the resolved `effectivePermissions`.                           |
| `GET /admin/users/roles-above-tier`         | `admin_user.index`       | Read only: every live role held above its holder's own tier (audit F-02).         |
| `POST /admin/users/:userId/roles`           | `admin_user_role.assign` | Body `{ roleId }`. Audited.                                                       |
| `DELETE /admin/users/:userId/roles/:roleId` | `admin_user_role.revoke` | Audited.                                                                          |
| `PATCH /admin/users/:userId/status`         | `admin_user.update`      | Body `{ status, reason? }`. Disabling revokes every session of the user. Audited. |

The API refuses:

- granting a role whose base role is above the actor's own tier (`403`);
- granting a role whose base role is above the person's own tier (`role_above_user_tier`): it would give them nothing;
- granting a role that holds a code the actor does not hold (`403`; the codes are not named in the answer);
- granting a role the user already holds (`409`);
- revoking the last administrator's role, or disabling the last administrator (`409`);
- disabling your own account (`403`).

Roles given above the person's tier before that refusal still show on their account and grant nothing.
`GET /admin/users/roles-above-tier` lists each one with its holder, holder's tier and who gave it, so it can be revoked;
it changes nothing (audit F-02). No screen reads it yet.

### Locations

The **Locations** card on the edit page sets where the user works: **Works at** (one or more active locations), **Home**, **May switch location** and **May see all locations together**. A line under the card says what the person will see (**This person will see**). It reads `GET /admin/locations/users/:userId` (`setting.index`) and saves with `PUT /admin/locations/users/:userId` (`location.edit`). Without `location.edit` the card is read only. Data is in `adminUserLocations`.

## Role

| Screen                                    | Route            | Permission    |
| ----------------------------------------- | ---------------- | ------------- |
| **Role** list                             | `/role`          | `role.index`  |
| **Add Role** button, **Create Role** page | `/role/create`   | `role.create` |
| **Edit Role**                             | `/role/edit/:id` | `role.update` |

The list shows **Name** and **Created At**. System roles open nothing: their edit and delete actions do nothing, and the API answers `409` ("System roles cannot be edited" or "deleted").

The role form has **Name**, **Key**, **Role** (base role, **Staff** or **Admin**), **Description** and the **Permissions** list. The key is built from the name (`Catalog Editor` becomes `catalog-editor`) until it is typed over, and must be lowercase letters, digits and hyphens starting with a letter. The key and the base role are fixed once the role is saved. The permission list groups codes by resource, each group with an **All** box. Ticking any action of a resource ticks its `index` action too. Some purchasing, stock, page-builder and shop-detail groups carry their own labels; other groups show the registry's names.

| Method and path           | Permission     | Behaviour                                                      |
| ------------------------- | -------------- | -------------------------------------------------------------- |
| `GET /admin/roles`        | `role.index`   | Every role.                                                    |
| `GET /admin/roles/:id`    | `role.index`   | One role.                                                      |
| `POST /admin/roles`       | `role.create`  | Create. A key already in use answers `409`. Audited.           |
| `PATCH /admin/roles/:id`  | `role.update`  | Label, description, permissions (at least one field). Audited. |
| `DELETE /admin/roles/:id` | `role.destroy` | Delete. Audited.                                               |

Changing a role's permissions, or deleting it, raises the permissions version of every user who holds it, so their sessions are re-authorized against the new set. Roles live in `roles`; assignments in `adminUserRoleAssignments`, where a revoked assignment keeps its revoker and reason.

## Audit trail

**Settings › Audit trail** (`/setting/audit-trail`, `audit.index`) reads the log of what operators changed. It has its own permission so that administering a resource does not imply reading everyone's history.

Filters: **Module**, **Action**, **Who**, and a date range (read in India time). The table shows **When**, **Who**, **Module**, **Action**, **Record** and **What changed**. Clicking a row opens the change in full, with each **Field**, its **Before** and **After**. **Previous** and **Next** page through 50 rows at a time; an Export menu downloads every row the filters match, reading 200 rows per request. The export writes what the table shows: the person by name, the module and action in words and the record by name (never the codes or ids behind them), with **When** as the stored time.

The modules offered are Orders, Purchases, Stock, Products, Accounts, Payroll, Attendance and leave, Cash, Banks, Customers, Users, Roles, Settings and Sign-in. A module is the part of an action name before its first dot, and choosing one sends `module=<name>`, which matches actions starting with `<name>.`. The screen sends `audience=admin`.

`GET /admin/audit-logs` (`audit.index`) is the only read route: newest first, `pageSize` at most 200, filters `actorUserId`, `targetUserId`, `action`, `module`, `entityType`, `entityId`, `severity`, `audience`, `from` and `to`. `GET /admin/audit-logs/people` lists everyone who can appear in the trail for the **Who** picker. There is no route to change or delete an entry. Rows are written in the same transaction as the change they describe and removed only by the retention job, by tier:

| Retention tier       | Kept for |
| -------------------- | -------- |
| `financial_security` | 7 years  |
| `catalog_admin`      | 5 years  |
| `books`              | 8 years  |

The answer leaves out the hashed IP address and user agent. Entries live in `auditLogs`. The note on the screen says records are never edited or deleted and are kept at least 8 years.

## Limitations

- No admin screen or route changes an account's coarse role after the account exists; the edit page shows it read only.
- The module filter lists fixed names. Actions whose first part is not in the list, such as the `admin.user.role.*` actions written when roles are granted or revoked, show only when no module is chosen.
