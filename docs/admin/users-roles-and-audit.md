---
title: Admin › Users, roles and the audit trail
wide: true
description: How back-office users are invited, enabled and given roles, how a role's permission codes are chosen and resolved, and how Settings › Audit trail reads what every user changed.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-23'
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
    - packages/core-domain/src/auth/grant-rules.ts
    - packages/core-domain/src/auth/staff-id.ts
    - packages/core-domain/src/locations/location-rules.ts
    - apps/api/src/access
    - apps/api/src/auth/admin-invite.service.ts
    - packages/adapters-db-mongo/src/seed/starting-roles.ts
    - packages/adapters-db-mongo/src/migrations/users-and-roles.ts
    - packages/adapters-db-mongo/src/seed/system-roles.ts
---

# Admin › Users, roles and the audit trail

**Users** in the sidebar holds **Add User**, **All Users** and **Role**. They manage the people who sign in to the admin (operators). Shop customers are a separate population with their own screens; see [Customers](./customers). The audit trail sits under **Settings**. This page is for administrators who decide who may do what, and for developers who add a permission or change an authority rule.

## One role, extras and a level

The server part of the Users and Roles build (approved 22 Dec 2026) is in place; the screens described on this page are the ones drawn before it and are redrawn in a later step.

- A person holds **one role**. Anything more is an **extra permission** given to that person. An extra only adds; nothing takes a permission away from a role.
- A person's permissions are their role's codes plus their extras. `resolveEffectivePermissions` in `packages/core-domain` is the one place this is worked out. The session guard calls it for every admin request, so a route with no `@RequirePermissions` reads the same set as a route with one.
- The **level** (`staff` or `admin`) comes from the role and is written in the same step that gives the role. It is a label and a ceiling on which roles a person may hand out. It is not authority by itself: a store manager has Admin level too. Code that needs "is this person an Administrator" reads `principal.administrator` or `AccessService.isAdministrator`.
- An **Administrator** is an active account holding the system Administrator role.
- The registry of codes is the closed enum `PermissionCode` in `packages/contracts/src/permission.ts` (199 codes). A code has the form `resource.action`, for example `customer.index`. `@RequirePermissions` on an API route takes this union, so a mistyped code does not compile.
- Operators are `admin_user.*`; shop customers are `customer.*`. There is no `admin_user.destroy`: an operator is disabled, never deleted, so the audit trail keeps its subject.
- `SERVER_ONLY_PERMISSION_CODES` in the same file lists codes that guard a route or a control but have no sidebar entry, each with the surface it guards. A check script keeps the sidebar and the registry in agreement.
- `PERMISSIONS_NOT_IN_USE` in `packages/contracts/src/role.ts` lists the codes nothing reads yet. The server refuses to add one to a role, to a person or to an invitation.

`GET /admin/permissions` (`permission.index`) returns every code with its resource, its action and whether it is server-only. The role form builds its checkbox list from it.

### The grant rules

Every way of handing out authority follows the same rules, written once in `packages/core-domain/src/auth/grant-rules.ts`:

- you can give only what you hold yourself;
- you cannot give a role above your own level;
- an Administrator can give anything, and only an Administrator gives the Administrator role;
- you cannot change, strip or switch off a person who holds more than you do;
- the last active Administrator cannot be demoted, stripped or switched off.

The rules apply to giving a role, giving an extra, making or editing a role, sending and accepting an invitation, and setting where a person works. A refusal answers `400` with a code in `issues[].code`: `grant_beyond_own`, `grant_above_own_level`, `permission_not_in_use`, `administrator_role_by_administrator_only`, `system_role_closed`, `person_above_you` or `last_administrator`.

Each change runs in one database transaction that also writes its audit row. The change reads the actor and the person inside the transaction. A change that is already in place writes nothing, so a double click or a retry makes one change and one audit row.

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

| Method and path                             | Permission               | Behaviour                                                                                                                                                  |
| ------------------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/users`                          | `admin_user.index`       | Operator list, paged. Filters: `search` (name, email, staff ID), `status`, `roleId`, `locationId`. Each row has its role, how many extras, and its places. |
| `GET /admin/users/without-staff-id`         | `admin_user.index`       | Accounts still waiting for a first name and surname.                                                                                                       |
| `GET /admin/users/:userId/authority`        | `admin_user.index`       | The role, the extras with who gave each, the places, the staff ID and the resolved `effectivePermissions`.                                                 |
| `GET /admin/users/roles-above-tier`         | `admin_user.index`       | Read only: every live role held above its holder's own level (audit F-02).                                                                                 |
| `PUT /admin/users/:userId/role`             | `admin_user_role.assign` | Body `{ roleId }`. Ends the role held, starts this one and writes the level, in one step. Audited.                                                         |
| `POST /admin/users/:userId/roles`           | `admin_user_role.assign` | Body `{ roleId }`. The older route; it now does the same as `PUT …/role`.                                                                                  |
| `DELETE /admin/users/:userId/roles/:roleId` | `admin_user_role.revoke` | Takes the role away and leaves the person with none. Audited.                                                                                              |
| `POST /admin/users/:userId/extras`          | `admin_user_role.assign` | Body `{ codes }`. Gives extra permissions. A code already held as an extra is left alone. Audited.                                                         |
| `DELETE /admin/users/:userId/extras/:code`  | `admin_user_role.revoke` | Takes one extra away. The record is kept with who took it and when. Audited.                                                                               |
| `PATCH /admin/users/:userId/name`           | `admin_user.update`      | Body `{ firstName, surname }`. An account with no staff ID gets one. Audited.                                                                              |
| `PATCH /admin/users/:userId/status`         | `admin_user.update`      | Body `{ status, reason? }`. Disabling ends every session of the user and withdraws the invitations they sent. Audited.                                     |

Besides the grant rules above, the API refuses disabling your own account (`403`).

Roles given above the person's level before that was refused still show on their account and grant nothing.
`GET /admin/users/roles-above-tier` lists each one with its holder, holder's level and who gave it. Giving the person a role on the edit page settles it, because the level is written with the role. No screen reads the list yet.

### Extra permissions

Extras are their own records in `adminUserExtraPermissions`: the person, the code, who gave it and when, and who took it away and when. One live record per person and code is a unique index, so two requests giving the same extra end with one record. The person's older `permissions` list on the account is no longer read.

### Staff ID

Each person has a staff ID: the first two letters of the surname, the first two of the first name and four random digits, in lower case (`pamo4004`). The rule is `staffIdLetters` in `packages/core-domain/src/auth/staff-id.ts`: accents are removed, a one-letter part is topped up from the other part, a single name gives its first four letters, and fewer than four letters in all are filled with `x`.

- An ID is claimed through one reservation (`staffIdReservations`, keyed by the ID) shared by invitations and accounts. It is never changed and never reused.
- An ID is never made equal to an existing username or to the part of an email before the `@`.
- The ID is made when an invitation is sent. An older account gets one when someone with `admin_user.update` saves its first name and surname.
- The staff ID is a sign-in name beside the email. With a PIN it works only in a browser that has signed in as that person before; in any other browser the password is asked for.

### Invitations

`POST /auth/admin/invites` needs `admin_user.create` and `admin_user_role.assign`. The body is `{ email, firstName, surname, roleId, extras?, places? }`; places also need `location.edit`. The grant rules are checked when the invitation is sent and again when it is accepted. An invitation whose sender has been switched off, or can no longer give a part of it, answers `invitation_void`.

- Accepting is one transaction: the link is used up and the account, password, role, extras, places and staff ID are written together.
- `GET /auth/admin/invites` lists waiting invitations with the names, staff ID, role and places.
- `POST /auth/admin/invites/:id/resend` ends the old link and starts a new one in one step. Pressing it twice sends one email.
- `DELETE /auth/admin/invites/:id` withdraws an invitation.
- A second invitation for an address that already has a live one is refused in words.

### Locations

The **Locations** card on the edit page sets where the user works. The server now keeps, for each person:

- **Works here** locations (`worksAt`) and **Can only look** locations (`looksAt`); anything else is no access;
- **Home**, one of the Works here locations (the first one when none is picked);
- one choice with three answers (`everyPlace`): only the locations chosen (`none`), looks at every location (`look`), or works at every location (`work`). Both "every" answers include locations added later.

What the server allows comes from these marks alone (`placeReach` in `packages/core-domain/src/locations/location-rules.ts`). **May switch location** is no longer a rule: the stored field is kept for old records, and the location pill moves for anyone with two or more locations.

`PUT /admin/locations/users/:userId` (`location.edit`) is a grant. You can give Works here only at a location you work at, Can only look only at a location you can see, and "looks at every location" only if you see every location. Only an Administrator gives "works at every location". Taking a location away is always allowed. Each change writes an audit row with the places before and after, in the same transaction. Refusals: `places_beyond_own`, `works_everywhere_by_administrator_only`, `location_unknown`, `home_location_not_worked_at`, `place_marked_twice`.

The card drawn before this build still works: it sends `maySeeAll`, which the server reads as "works at every location".

Record routes do not check Can only look yet. Until the place guard is built, checks written earlier read `locationScope`, which holds only the Works here locations, so a look-only location is neither listed nor acted at.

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
| `DELETE /admin/roles/:id` | `role.destroy` | Delete a role nobody holds (`role_in_use` otherwise). Audited. |

Making or editing a role follows the grant rules: the permissions added must be ones the actor holds and that are in use, and the role's level must be within the actor's own. Removing permissions from a role is not restricted.

Changing a role's permissions raises the permissions version of every user who holds it, in the same transaction, so the admin reads their permissions again. Roles live in `roles`; assignments in `adminUserRoleAssignments`, where a revoked assignment keeps its revoker and reason.

### Starting roles and release steps

Migration `0043-users-and-roles-roles` adds eight starting roles by key, only where no role has that key, and never changes one afterwards: Store manager, Accountant, Auditor, Counter staff, Godown and packing, Purchases, Content and marketing, Customer support (`packages/adapters-db-mongo/src/seed/starting-roles.ts`). The same migration gives each older role the permissions split from one it holds (`PERMISSION_SPLITS`), marks the role so a second run adds nothing, and removes the codes not in use from every role except the system ones.

Migration `0044-users-and-roles-people` turns a permission list held on an account into extras, writes a person's level down to their role's when they hold exactly one role, gives a staff ID to accounts that have a first name and surname, and withdraws waiting invitations that carry no role. Its result lists the accounts it left alone.

Every release checks that an active account holds the Administrator role.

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

- The Users, Add user, Edit user and Role screens are still the ones drawn before the Users and Roles build. Add user sends an email and a level, which the server no longer accepts; the screens are redrawn in a later step.
- The module filter lists fixed names. Actions whose first part is not in the list, such as the `admin.user.role.*` actions written when roles are granted or revoked, show only when no module is chosen.
