---
title: Users, roles and the audit trail
wide: true
description: How back-office users are invited, enabled and given roles, how a role's permission codes are chosen and resolved, and how Settings › Audit trail reads what every user changed.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-31'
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
    - apps/api/src/infra/settings-log.ts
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

# Users, roles and the audit trail

**Users** in the sidebar holds **Add User**, **All Users** and **Role**. They manage the people who sign in to the admin (operators). Shop customers are a separate population with their own screens; see [Customers](./customers). The audit trail sits under **Settings**. This page is for administrators who decide who may do what, and for developers who add a permission or change an authority rule.

## One role, extras and a level

- A person holds **one role**. Anything more is an **extra permission** given to that person. An extra only adds; nothing takes a permission away from a role.
- **An extra comes with its module's See.** A code's See is `<resource>.index` (for `product.edit`, `product.index`), when that code is in the registry and in use. Giving an extra also gives its See when the person does not hold it yet, as ticking a code on a role ticks its See, so an extra never opens a page whose own list the server refuses. The rule is `extrasWithSee` in `packages/core-domain/src/auth/grant-rules.ts`.
- A person's permissions are their role's codes plus their extras. `resolveEffectivePermissions` in `packages/core-domain` is the one place this is worked out. The session guard calls it for every admin request, so a route with no `@RequirePermissions` reads the same set as a route with one.
- The **level** (`staff` or `admin`) comes from the role and is written in the same step that gives the role. It is a label and a ceiling on which roles a person may hand out. It is not authority by itself: a store manager has Admin level too. Code that needs "is this person an Administrator" reads `principal.administrator` or `AccessService.isAdministrator`.
- An **Administrator** is an active account holding the system Administrator role.
- The registry of codes is the closed enum `PermissionCode` in `packages/contracts/src/permission.ts`, made from the list in `permission-codes.ts` beside it (199 codes). A code has the form `resource.action`, for example `customer.index`. `@RequirePermissions` on an API route takes this union, so a mistyped code does not compile.
- Operators are `admin_user.*`; shop customers are `customer.*`. There is no `admin_user.destroy`: an operator is disabled, never deleted, so the audit trail keeps its subject.
- `SERVER_ONLY_PERMISSION_CODES` in the same file lists codes that guard a route or a control but have no sidebar entry, each with the surface it guards. A check script keeps the sidebar and the registry in agreement.
- `PERMISSIONS_NOT_IN_USE` in `packages/contracts/src/permission-codes.ts` lists the codes nothing reads. The server refuses to add one to a role, to a person or to an invitation.

`GET /admin/permissions` (`permission.index`) returns every code with its resource, its action and whether it is server-only. The role form builds its checkbox list from it.

### What a page asks and what its routes ask

A page asks the permission its routes ask, so a person is never shown a form the server will refuse:

- **One route that adds and changes.** `POST /admin/catalog/attributes` saves a new attribute and an existing one. The route opens for either permission (`attribute.create` or `attribute.edit`) and the save asks for the one its attribute needs: Add when it is not stored yet, Edit when it is. The Add page asks the Add code and the Edit page the Edit code.
- **A save that asks for several permissions.** Saving an add-on template, or a bundle price method, asks for `product.edit` and `product.price` together, because each carries a price. The add-on template form pages ask for both (`asksEvery`), and the Create link and the row's Edit show only with both; a price method's Save, Add and Delete show only with both. Removing an add-on template asks `product.edit` alone.
- **Field rules inside a save.** The product save refuses a changed price without `product.price` (`product_price_not_allowed`) and a changed status or Show on shop without `product.publish` (`product_publish_not_allowed`). On the product form the price boxes (a new product's price and discount, the add-on price, each variant's MRP, selling price and percent) are read only without `product.price`, and Show on shop and Status are read only and Go live is not offered without `product.publish`; each says why underneath. The form sends the stored value of a read-only box.
- **Lookups other pages read.** A read that pages of another module make when they open is open to those pages' own permissions: the locations list (`setting.index`, `accounts.index`, `payroll.index` or `cash.settings`), the company profile (`setting.index`, `accounts.index` or `accounts_template.edit`), the GST registrations (`setting.index` or `accounts.index`), the category tree (`category.index` or `product.index`), Purchases and stock settings (`setting.index`, `purchase.index`, `purchase_order.index` or `supplier.index`) and Shop details (`setting.index`, `supplier.index` or `business.index`), and, for the pickers of a commission rule's conditions, the product list (`product.index`, `payroll.edit` or `payroll.post`) and the events list (`event.index`, `payroll.edit` or `payroll.post`), `payroll.edit` and `payroll.post` being what the commission rule writes ask. Each widens a read only; the writes keep their own codes.
- **A step on a page that opens with See.** A page that opens with its See permission offers a step only to someone who holds the step's own permission: on today's cash sheet, opening the day, a petty expense, a deposit, the close count and confirming arriving cash need `cash.count`, and a cash sheet's Resolve needs `cash.manage`; Home banners saves need `theme_option.edit`; the Brand Kit's and a document format's Save need `setting.edit`; a gift card's Send again and Block need `customer.update`; a location page's Cash sheets tab needs `cash.index` and its Profit and loss tab `accounts.index`.
- **Held money.** Giving held money back asks for `order.index` and `refund.action`. The order page's Held card, the Held card on a customer's and a business account's page and the Worklist's held-money row all follow that one rule (`heldMoneyRights`).
- **A month closed for staff.** Posting into it needs `accounts.lock` (Close and lock months). The Accountant starting role does not hold it; it is given as an extra permission to the people who post adjustments after the month is closed.

The page guard (`core/guards/permission.guard.ts`) is presentation only. The server checks every request again.

### The grant rules

Every way of handing out authority follows the same rules, written once in `packages/core-domain/src/auth/grant-rules.ts`:

- a person gives only what they hold themselves;
- nobody gives a role above their own level;
- an Administrator can give anything, and only an Administrator gives the Administrator role;
- nobody changes, strips or switches off a person who holds more than they do;
- the last active Administrator cannot be demoted, stripped or switched off.

The rules apply to giving a role, giving an extra, making or editing a role, sending and accepting an invitation, and setting where a person works. A refusal answers `400` with a code in `issues[].code`: `grant_beyond_own`, `grant_above_own_level`, `permission_not_in_use`, `administrator_role_by_administrator_only`, `system_role_closed`, `person_above_you`, `last_administrator` or `see_needed_by_extra` (a module's See taken away while the person holds another extra of that module).

Each change runs in one database transaction that also writes its audit row. The change reads the actor and the person inside the transaction. A change that is already in place writes nothing, so a double click or a retry makes one change and one audit row.

## System roles

Two roles are seeded and cannot be edited or deleted through the admin:

| Role              | Key                | Base role | Holds                                 |
| ----------------- | ------------------ | --------- | ------------------------------------- |
| **Administrator** | `administrator`    | `admin`   | Every code in the registry            |
| **Staff**         | `staff_attendance` | `staff`   | `attendance.use` (My attendance only) |

They are written by `pnpm --filter @saha-textile/adapters-db-mongo seed:system-roles`, which is safe to repeat and is the way a code added to the registry reaches the Administrator role. The command is not part of application start.

## Users, Add User and Edit user

| Screen                   | Route                    | Permission                                                                                          |
| ------------------------ | ------------------------ | --------------------------------------------------------------------------------------------------- |
| **Users**                | `/admin-user`            | `admin_user.index`                                                                                  |
| **Add User**             | `/admin-user/create`     | `admin_user.create` (sending also needs `admin_user_role.assign`)                                   |
| **Edit User**            | `/admin-user/edit/:id`   | any one of `admin_user.update`, `admin_user_role.assign`, `admin_user_role.revoke`, `location.edit` |
| **What a person can do** | `/admin-user/access/:id` | `admin_user.index`                                                                                  |

A route asks its permission through the page guard (`apps/admin/src/app/core/guards/permission.guard.ts`): a list means any one of them, and a person without it lands on the **Access Denied** page (`/error/403`).

**Users** (`features/user/people`) lists each person with **Name** and email, **Staff ID**, **Role** (the role's name, the level it gives under it, and `+n extra` when the person holds extra permissions), **Works at** (the Works here locations, `All locations` for an Administrator or someone who works at every location, and a line with an eye for look-only locations), **Last signed in** and a **Status** switch. The boxes above the list filter by role, location and status (**Everyone**, **Active**, **Switched off**, **Invited**), and the search looks in names, emails and staff IDs; all four are the server's filters. People invited who have not joined are listed after the others, marked **Invited**, with **Send the invite again** and **Withdraw the invite**. Below desktop width each row is a small card. The pencil opens Edit user; the shield opens the page of what the person can do.

Switching a person off ends their sessions. The server refuses it for one's own account and for the last active Administrator, and the screen shows the reason.

**Add User** (`features/user/person-page`, mode `add`) asks for **Email**, **First name**, **Surname**, one **Role**, optional **Extra permissions** and **Locations**, and **Send invite**. The four letters of the **Staff ID** show as the names are typed (`staffIdLetters` in core); the number is given when the invitation is sent. The role list holds only the roles the signed-in person may give (`mayGiveRole` in core), and under it the page lists what the chosen role gives, module by module. **Add extra permissions** opens a popup of every permission by module: a permission the role gives is ticked and greyed, one not in use is greyed, and one the signed-in person does not hold cannot be ticked. Ticking a permission whose module's See the person will not hold ticks that See too, greyed, with **Comes with the extra**, and the count and the **Add** button include it. A See that another chosen extra needs cannot be taken out of the list; the page says why. The page sends one invitation (`POST /auth/admin/invites`) that carries the role, the extras and the locations; the account exists only once the person accepts.

**Edit User** is the same page for someone who has joined. The email and the **Staff ID** are read only. A reader with `payroll.edit` also sees **Employee**, read only: the employee the login is linked to, or that there is none, since the link is made on the employee's own form ([Employees and pay](../payroll/employees-and-pay.md)). **Save changes** sends what was changed of the names, the role, the locations and the status in one request (`PUT /admin/users/:id`), and the server saves all of it in one step or nothing. A refusal is shown in words at the part it is about, and what was typed stays. The request names the copy of the account the page was filled from, and the locations name theirs: when somebody else has changed the person meanwhile, the save is refused and their change stands. Extras show who gave each and when; the cross takes one away at once (`DELETE /admin/users/:id/extras/:code`), and the popup gives new ones at once (`POST /admin/users/:id/extras`), each with its module's See as on Add User. Taking away a See extra while the person holds another extra of that module, and their role does not give the See, is refused in words (`see_needed_by_extra`). An account that has no staff ID gets one when its names are saved.

**What a person can do** (`features/user/person-access`) is read only and comes from `GET /admin/users/:id/authority`: each module with what the person can do and which of it is an extra, where they work and can only look, whether they see their own cash sheet and attendance or everyone's, whether cost is shown, and the steps only an Administrator has.

Refusals are shown in English or Bengali by their code (`core/admin-users/refusals.ts`, keys `ur_refused_<code>`).

An account has one of four statuses: `active`, `pending`, `disabled` or `locked`. A non-active account cannot receive new sessions.

### API

| Method and path                             | Permission                                                                | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/users`                          | `admin_user.index`                                                        | Operator list, paged. Filters: `search` (name, email, staff ID), `status`, `roleId`, `locationId`. Each row has its role, how many extras, and its places.                                                                                                                                                                                                                                                                                                                    |
| `GET /admin/users/without-staff-id`         | `admin_user.index`                                                        | Accounts waiting for a first name and surname.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET /admin/users/:userId/authority`        | `admin_user.index`                                                        | The role, the extras with who gave each, the places, the staff ID and the resolved `effectivePermissions`.                                                                                                                                                                                                                                                                                                                                                                    |
| `GET /admin/users/roles-above-tier`         | `admin_user.index`                                                        | Read only: every live role held above its holder's own level.                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `PUT /admin/users/:userId`                  | any one of `admin_user.update`, `admin_user_role.assign`, `location.edit` | Body `{ expectedUpdatedAt, name?, roleId?, places?, status? }`: what was changed, in one step. Each part asks for its own permission (`name` and `status`: `admin_user.update`, `roleId`: `admin_user_role.assign`, `places`: `location.edit`), is held to the grant rules and writes its own audit record. What the giver held when the request came in judges every part. A refusal names the part in `issues[].path`. An account with no staff ID gets one with its names. |
| `POST /admin/users/:userId/roles`           | `admin_user_role.assign`                                                  | Body `{ roleId }`. Ends the role held, starts this one and writes the level, in one step. Audited.                                                                                                                                                                                                                                                                                                                                                                            |
| `DELETE /admin/users/:userId/roles/:roleId` | `admin_user_role.revoke`                                                  | Takes the role away and leaves the person with none. Audited.                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `POST /admin/users/:userId/extras`          | `admin_user_role.assign`                                                  | Body `{ codes }`. Gives extra permissions. A code already held as an extra is left alone. Audited.                                                                                                                                                                                                                                                                                                                                                                            |
| `DELETE /admin/users/:userId/extras/:code`  | `admin_user_role.revoke`                                                  | Takes one extra away. The record is kept with who took it and when. Audited.                                                                                                                                                                                                                                                                                                                                                                                                  |
| `PATCH /admin/users/:userId/status`         | `admin_user.update`                                                       | Body `{ status, reason? }`. Disabling ends every session of the user and withdraws the invitations they sent. Audited.                                                                                                                                                                                                                                                                                                                                                        |

Besides the grant rules above, the API refuses a person disabling their own account (`403 own_account`).

A role held above its holder's level shows on the account and grants nothing.
`GET /admin/users/roles-above-tier` lists each one with its holder, holder's level and who gave it. Giving the person a role on the edit page settles it, because the level is written with the role.

### Extra permissions

Extras are their own records in `adminUserExtraPermissions`: the person, the code, who gave it and when, and who took it away and when. One live record per person and code is a unique index, so two requests giving the same extra end with one record. The `permissions` list on the account itself is not read.

Each extra keeps its module's See:

- **Giving.** `POST /admin/users/:id/extras` gives the codes asked and each See they need that the person does not hold, and checks the giver against all of them. The audit row lists the extras before and after; when a See came along, its metadata says `reason: see_comes_with_an_extra` with the Sees.
- **A role given or taken away.** When a person's role changes, or their role is taken away, a See they held through the old role that an extra of theirs needs is given to them as an extra in the same transaction, with its own audit row (`reason: see_kept_for_extras`). Only a See the person already held is kept this way (core `seesToKeep`), so nothing opens wider than before.
- **A role edited.** Saving a role without a See does the same for each of its holders whose extra needs that See: they keep it as an extra, with an audit row of their own (the same reason, with the role's key), and the role's own audit row says how many did (`peopleKeepingSee`). A holder with no such extra loses the See with the role, and nobody is given one they did not hold. The holders are read and written 100 at a time inside the role's one transaction, so a role held by many is saved whole or not at all, and a second save, an extra given or a role changed at the same moment is worked out again on what the first one left.
- **Taking away.** A See held as an extra cannot be taken away while another extra of that module needs it and the role does not give it (`see_needed_by_extra`); the other extra is taken away first.
- A See given with an extra is an extra of its own from then on: it stays when the extra that brought it is taken away.

### Staff ID

Each person has a staff ID: the first two letters of the surname, the first two of the first name and four random digits, in lower case (`pamo4004`). The rule is `staffIdLetters` in `packages/core-domain/src/auth/staff-id.ts`: accents are removed, a one-letter part is topped up from the other part, a single name gives its first four letters, and fewer than four letters in all are filled with `x`.

- An ID is claimed through one reservation (`staffIdReservations`, keyed by the ID) shared by invitations and accounts. It is never changed and never reused.
- An ID is never made equal to an existing username or to the part of an email before the `@`.
- The ID is made when an invitation is sent. An account without one gets it when someone with `admin_user.update` saves its first name and surname.
- The staff ID is a sign-in name beside the email. With a PIN it works only in a browser that has signed in as that person before; in any other browser the password is asked for. That browser also counts the person's wrong tries by itself, so guesses made anywhere else never lock them out of it; see [Admin identity](../backend/security-and-identity.md#admin-identity).

### Invitations

`POST /auth/admin/invites` needs `admin_user.create` and `admin_user_role.assign`. The body is `{ email, firstName, surname, roleId, extras?, places? }`; the surname may be empty for a one-word name. Add User and Edit User read the roles and extras the signed-in person may give from `GET /admin/users/givable` (`admin_user_role.assign`), so an inviter needs no right to see the Roles pages. Places on an invitation also need `location.edit`. The grant rules are checked when the invitation is sent and again when it is accepted. An invitation carries each extra with its module's See where the chosen role does not give it, and at acceptance the See is worked out again from the role as it is then; the inviter must hold every code given. An invitation whose sender has been switched off, or has lost the right to give a part of it, answers `invitation_void`.

- Accepting is one transaction: the link is used up and the account, password, role, extras, places and staff ID are written together. When the address got an account after the invitation was sent, nothing is written and the page says "Someone with that email already has an account." (`account_exists`); withdraw the invitation.
- `GET /auth/admin/invites` lists waiting invitations with the names, staff ID, role and places.
- `POST /auth/admin/invites/:id/resend` ends the old link and starts a new one in one step. Pressing it twice sends one email.
- Both answer `emailStatus`: `sent`, `waiting`, `failed` or `not_sent`. The invitation stays on the Users list whatever it says, so the email can be sent again from there.
- `DELETE /auth/admin/invites/:id` withdraws an invitation.
- A second invitation for an address that already has a live one is refused in words.

### Locations

The **Locations** card on Add User and Edit User (`features/user/person-places`) sets where the person works. The server keeps, for each person:

- **Works here** locations (`worksAt`) and **Can only look** locations (`looksAt`); anything else is no access;
- **Home**, one of the Works here locations (the first one when none is picked);
- one choice with three answers (`everyPlace`): only the locations chosen (`none`), looks at every location (`look`), or works at every location (`work`). Both "every" answers include locations added afterwards.

What the server allows comes from these marks alone (`placeReach` in `packages/core-domain/src/locations/location-rules.ts`). **May switch location** is not a rule: the stored field (`maySwitch`) decides nothing, and the location pill moves for anyone with two or more locations.

`PUT /admin/locations/users/:userId` (`location.edit`) is a grant. A person gives Works here only at a location they work at, Can only look only at a location they can see, and "looks at every location" only when they see every location. Only an Administrator gives "works at every location". Taking a location away is always allowed. Each change writes an audit row with the places before and after, in the same transaction. The card names the places it was filled from (`expectedUpdatedAt`): one filled before somebody else's change is refused with `stale_revision`, so a location taken away doesn't come back with an older card. The person moving their own pill is no such change. Refusals: `places_beyond_own`, `works_everywhere_by_administrator_only`, `location_unknown`, `home_location_not_worked_at`, `place_marked_twice`.

The card offers only what the signed-in person may give: **Works here** at locations they work at, **Can only look** at locations they can see, **Works at every location** when they are an Administrator. What the person has can always stay. It never sends `maySwitch` or `maySeeAll`. Until the locations and the person's own marks are read nothing on it can be changed; when they can't be read it says so, with **Try again**.

Below desktop width the header's location pill shows as a pin with the location's short code; what it lists is under "The header pill" below. On a phone the pill gives way to the icons beside it: a short code that does not fit ends in an ellipsis, and the full name is the pill's hover title.

Record routes check Works here and Can only look through the place guard (`docs/backend/security-and-identity.md`). Locations themselves, their screens and the place mark on every route are in [Locations](./locations.md).

### How a screen follows a person's locations

A record belongs to one location, or to several (an order split between two, a transfer's two ends). The server lets a person change it only where they work, and answers `403 location_out_of_scope` at a location they can only look at. The admin keeps one shared way to follow that, so a change the server would refuse is not offered:

- `shared/util/location-reach.ts` (`injectLocationReach`) reads where the signed-in person works and where they can only look from the header pill's answer (`GET /admin/me/location`), which every signed-in person may read. It holds no rule of its own. It also gives the location a new record starts at, and says when a form must ask for one.
- `[appActsAt]` (`shared/directives/acts-at.directive.ts`) goes on a button or link with the record's location, or on the element that holds a row of them. While the person can only look, the action is dimmed, its hover shows the reason, and a press does nothing. `actsAtNeed="actEvery"` is for a change to every location's part at once, such as cancelling the pieces of a split order.
- `[appRecordAt]` on a page says the record's locations once; every `appActsAt` inside it, in that template or in a card it holds, can then be written without a value. A pop-up opens outside the page, so an action inside one names its record itself.
- `placeRefusalKey` gives the words for the guard's refusals: `location_out_of_scope`, the same code marked `every` for a figure of the whole company, and `location_needed` when a new record names no location. The admin's one toast for a failed call (`data-access/services/error.service.ts`) asks it first, so a call no screen handles itself still shows these in the reader's language.
- `seesEvery` says whether the person may look at every open location, and `everyOpen` lists them. A stock count of every location belongs to all of them: its actions are greyed for anyone who does not work at each one.

These pages use it: the order page and its cards, the e-way bill buttons on it, a credit note, a refund voucher, an expense bill, a purchase order, a purchase entry, a purchase return, a stock adjustment, a stock count, the stock approvals list, a cash sheet, an expense claim, the counter exchange and the self-invoice form.

A page whose own read is a figure of the whole company opens only for someone whose locations are every location. Its menu entry carries `every_location: true` in `shared/data/menu.ts`, and the sidebar lists it only when `seesEvery` is true; a menu group is listed while at least one of its pages is. The entries are the Insights tabs, the books' overview, day book, sales and purchases, vouchers, settlements, shipping, GST returns, GSTR-2B, TDS, e-invoices, e-way bills, recurring entries, the reports library and the books import, opening stock, reorder, stock movements and stock reports, and Settings › Insights.

What a page shows of ANOTHER record follows that record's own locations. The order page's "Money left over" card names the buyer's other order the held money went to; its items, total and payments are sent only to a reader who may see that order, and for anyone else the card shows the order's number, the amount and the day, without a link (`outOfReach` on the entry).

A form that makes a record at a location offers only the locations the person works at. `GET /admin/locations` also lists the ones they can only look at, each marked `lookOnly`; `worksAtRows` in `core/locations/locations.gateway.ts` leaves those out. A new self-invoice has "Received at" and the stock adjust pop-up asks for its location, because the server never picks one from the pill.

### The header pill

The pill lists "All my locations" first ("All locations" for someone who has every one), then the locations the person works at with their Home marked, then the ones they can only look at, each with an eye. Any of them can be picked. On a look-only location the pill wears the eye and its hover says nothing can be changed there. The pill only narrows what the lists show; it never decides what the server allows.

## Roles

| Screen                       | Route            | Permission    |
| ---------------------------- | ---------------- | ------------- |
| **Roles** list               | `/role`          | `role.index`  |
| **Add Role**                 | `/role/create`   | `role.create` |
| **Edit Role** (or read only) | `/role/edit/:id` | `role.index`  |

The list (`features/role/roles-list`) shows each role's name and description, **Level**, **People** (how many hold it; the number opens Users on that role), **Permissions** (how many of the registry's codes) and **Changed**. A built-in role is marked **Built in**, opens read only and can be copied. **Copy as a new role** opens Add Role with that role's ticks. **Delete** is greyed, with the reason on hover, for a built-in role and for a role people hold.

The role page (`features/role/role-page`) has **Name**, **Description**, **Level** (**Staff** or **Admin**, fixed once saved) and, on Add Role, **Start from**. A new role's key is made from its name (`Catalog Editor` becomes `catalog-editor`); if that key is taken, a number is put after it. Under **What this role can do** every permission is shown in plain words in 19 modules (`core/admin-roles/permission-modules.ts`; words `perm_module_<key>`, `perm_name_<code>`, `perm_covers_<code>`). Each module shows how many of its permissions are ticked and has a switch for all of them. Permissions marked **Needs care** move money, delete or hand out authority. A permission that is **Not in use yet** cannot be ticked. A permission the editor does not hold cannot be added; one already on the role can be taken off. Ticking any action of a group also ticks its See permission, and taking See off takes the group off. A permission the module list does not name shows in a last group under its code.

A role opens read only for a built-in role and for someone without `role.update`. It can be saved only once its own permissions are read, so an unread role never loses them; until then the summary counts nothing and names nobody. Saving a role that people hold first shows who holds it, each permission added or removed and, when a See is taken out, how many of them keep it because an extra permission of theirs needs it. When those people couldn't be read, Save asks for them again first; if that fails too, the notice says why and nothing is saved.

| Method and path                 | Permission                           | Behaviour                                                                                                                   |
| ------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/roles`              | `role.index`                         | Every role.                                                                                                                 |
| `GET /admin/roles/:id`          | `role.index`                         | One role.                                                                                                                   |
| `POST /admin/roles`             | `role.create`                        | Create. A key already in use answers `409 role_key_taken`. Audited.                                                         |
| `PATCH /admin/roles/:id`        | `role.update`                        | Label, description, permissions (at least one field). A form made from an older copy answers `409 stale_revision`. Audited. |
| `GET /admin/roles/:id/see-kept` | `role.update` and `admin_user.index` | `without` (codes, separated by commas). How many holders would keep a See if the role were saved without these. Reads only. |
| `DELETE /admin/roles/:id`       | `role.destroy`                       | Delete a role nobody holds (`role_in_use` otherwise). Audited.                                                              |

Making or editing a role follows the grant rules: the permissions added must be ones the actor holds and that are in use, and the role's level must be within the actor's own. Removing permissions from a role is not restricted.

Changing a role's permissions raises the permissions version of every user who holds it, in the same transaction, so the admin reads their permissions again. Roles live in `roles`; assignments in `adminUserRoleAssignments`, where a revoked assignment keeps its revoker and reason.

### Starting roles and release steps

Migration `0043-users-and-roles-roles` adds eight starting roles by key, only where no role has that key, and never changes one afterwards: Store manager, Accountant, Auditor, Counter staff, Godown and packing, Purchases, Content and marketing, Customer support (`packages/adapters-db-mongo/src/seed/starting-roles.ts`). The same migration gives each role the permissions split from one it holds (`PERMISSION_SPLITS`), marks the role so a second run adds nothing, and removes the codes not in use from every role except the system ones.

Migration `0044-users-and-roles-people` turns a permission list held on an account into extras, writes a person's level down to their role's when they hold exactly one role, gives a staff ID to accounts that have a first name and surname, and withdraws waiting invitations that carry no role. Its result lists the accounts it left alone.

Migration `0086-see-with-every-extra` gives each person who holds an extra without its module's See that See as an extra of its own, with no giver, and writes one audit row per person (`reason: see_comes_with_an_extra`, `by: release`). Nobody loses anything, and a second run writes nothing.

Every release checks that an active account holds the Administrator role.

## Audit trail

**Settings › Audit trail** (`/setting/audit-trail`, `audit.index`) reads the log of what operators changed. It has its own permission so that administering a resource does not imply reading everyone's history.

Filters: **Module**, **Action**, **Who**, and a date range (read in India time). The table shows **When**, **Who**, **Module**, **Action**, **Record** and **What changed**. Clicking a row opens the change in full, with each **Field**, its **Before** and **After**. **Previous** and **Next** page through 50 rows at a time; an Export menu downloads every row the filters match, reading 200 rows per request. The export writes what the table shows: the person by name, the module and action in words and the record by name (never the codes or ids behind them), with **When** as the stored time.

**Settings and their line are one step.** Under the module **Settings**, the trail lists every save of the Brand Kit, the e-invoice and e-way bill settings, a location, the order routing, a document format, the gift card settings with their occasions and designs, a Home banner and Home's layout, the YouTube settings, the Insights settings, a message switch, a signature, a portal certificate, a shop language and an accounts template. `SettingsLog` (`apps/api/src/infra/settings-log.ts`) writes the save and its line in one transaction, so neither is ever there without the other, and a save that changes nothing leaves no line. A field inside another is named by its path (`socials.instagram`), a thing in a list by its own id (`loaders.ldr_1.active`). A portal's sign-in name and keys are never shown: the line says only which of them was `set`, `changed` or taken away.

Suppliers, business accounts, customers changed by staff, purchase settings, commission and shipping rules, delivery zones, coupons, exchange rates and number series are saved the same way. A supplier, a business account and a customer name each field that changed with its old and new value.

**What changed** ends with the reason. One a person typed is quoted as typed. One the API wrote is a code, shown in words in the reader's language: why a sign-in, an unlock or a password asked for again was refused (`SignInRefusal`), and why an invitation ended or a See was given (`AccessChangeReason`). Both lists are in `packages/contracts/src/audit.ts`, the API can write only what is on them, and a test holds the words (`atr_reason_<code>`) to them.

The modules offered are Orders, Purchases, Stock, Products, Accounts, Payroll, Attendance and leave, Cash, Banks, Customers, Users, Roles, Settings and Sign-in. A module is the part of an action name before its first dot, and choosing one sends `module=<name>`, which matches actions starting with `<name>.`. The screen sends `audience=admin`.

`GET /admin/audit-logs` (`audit.index`) is the only read route: newest first, `pageSize` at most 200, filters `actorUserId`, `targetUserId`, `action`, `module`, `entityType`, `entityId`, `severity`, `audience`, `from` and `to`. `GET /admin/audit-logs/people` lists everyone who can appear in the trail for the **Who** picker. There is no route to change or delete an entry. A change made in one database transaction writes its row in that transaction, so both are saved or neither. A change that is a single save without a transaction, and a step made of several (a launch or a sale going live, a company changing its kind), writes its row after it. Rows are removed only by the retention job, by tier:

| Retention tier       | Kept for |
| -------------------- | -------- |
| `financial_security` | 7 years  |
| `catalog_admin`      | 5 years  |
| `books`              | 8 years  |

The answer leaves out the hashed IP address and user agent. Entries live in `auditLogs`. The note on the screen says records are never edited or deleted and are kept at least 8 years.

## Limitations

- The three plain lists on the order page (what is wrong and what happens on a stock-out note, "goes from" in Assign location) are not theme dropdowns. They sit inside scrolling tables, where a theme dropdown's list is cut off; the library's overlay mode needs the CDK overlay style sheet, which the admin does not load, and would open behind a pop-up.
- A whole-company page opened by its address by a person without every location is refused by the server (`403 location_out_of_scope` with `every: 1`), and the page shows the refusal's words; only the menu entry is hidden. The admin search still lists such pages by permission.
- Product, customer, blog post and event pages have no read-only view: each opens only with its Edit permission. Someone who holds Add products without Edit products can make a product and is refused when the form saves the rest onto it.
- The Held card on a customer's or a business account's page links each order the held money was used on, also when that order is at a location the reader may not see; the link then leads to "not found".
- The named order settings (which payment methods the admin checkout offers, open orders and their reminder, payment link days) have server routes and no admin page.
- The components `features/user/user.ts`, `form-user`, `user-locations`, `features/role/role.ts`, `form-role` and `permissions` have no route.
- No screen reads `GET /admin/users/roles-above-tier`.
- The module filter lists fixed names. Actions whose first part is not in the list, such as the `admin.user.role.*` actions written when roles are granted or revoked, show only when no module is chosen.
