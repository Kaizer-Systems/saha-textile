---
title: Add a person and set what they may do
description: Invite someone to the admin, choose their role, give an extra permission, set the locations they work at and can only look at, make or change a role, switch a person off, and read what anyone changed.
status: implemented
audience: [beginner, operator]
last_verified: '2027-01-02'
search_keywords: add user invite person staff ID role extra permission needs care locations works here can only look reach works at every location home switch off send the invite again withdraw accept invitation password PIN add role copy as a new role level staff admin administrator audit trail what a person can do
source_of_truth:
    - apps/admin/src/app/features/user
    - apps/admin/src/app/features/role
    - apps/admin/src/app/features/auth/accept-invite/accept-invite.html
    - apps/admin/src/app/features/audit
    - apps/admin/src/app/core/admin-roles/permission-modules.ts
    - apps/admin/src/app/shared/data/menu.ts
    - apps/api/src/admin/admin-users.controller.ts
    - apps/api/src/admin/roles.controller.ts
    - apps/api/src/auth/admin-invite.service.ts
    - packages/core-domain/src/auth/grant-rules.ts
    - packages/core-domain/src/locations/location-rules.ts
    - packages/adapters-db-mongo/src/seed/starting-roles.ts
    - packages/adapters-db-mongo/src/seed/system-roles.ts
---

# Add a person and set what they may do

Everyone who signs in to the admin is a user with three things set on them: one **role**, which says what they may do; any **extra permissions** given to them alone; and the **locations** where they may do it. This guide shows how to invite a person, set those three, change them later, and switch a person off.

It is for the Administrator and for anyone the Administrator has trusted with staff access.

## Who does this and what they need

| To do this                                | Permission on the Roles screen                                        | Code                                          |
| ----------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------- |
| Open **Users › All Users**                | Users and roles › See users                                           | `admin_user.index`                            |
| Invite a person                           | Users and roles › Invite users, with Give a role or extra permissions | `admin_user.create`, `admin_user_role.assign` |
| Change a person's name or switch them off | Users and roles › Edit users and switch them off                      | `admin_user.update`                           |
| Give a role or an extra permission        | Users and roles › Give a role or extra permissions                    | `admin_user_role.assign`                      |
| Take a role or an extra permission away   | Users and roles › Take a role or permission away                      | `admin_user_role.revoke`                      |
| Set where a person works                  | Settings › Add locations and set where people work                    | `location.edit`                               |
| Open **Users › Roles**                    | Users and roles › See roles                                           | `role.index`                                  |
| Make, change or delete a role             | Users and roles › Make roles, Change roles, Delete roles              | `role.create`, `role.update`, `role.destroy`  |
| Read **Settings › Audit trail**           | Settings › Audit trail                                                | `audit.index`                                 |

None of the starting roles except Administrator holds these, save one: the Auditor reads the audit trail. Staff access stays with the Administrator until the Administrator hands part of it on.

Five rules apply to every step in this guide, whoever takes it:

- You give only what you hold yourself: a permission, a location, a role's contents.
- Nobody gives a role above their own level.
- An Administrator can give anything, and only an Administrator gives the Administrator role or **Works at every location**.
- Nobody changes or switches off a person who holds more than they do.
- The last active Administrator cannot be demoted or switched off.

## The roles a new system starts with

| Role                      | Level | For                                                                                                        |
| ------------------------- | ----- | ---------------------------------------------------------------------------------------------------------- |
| **Administrator**         | Admin | Everything. Built in; it cannot be changed or deleted.                                                     |
| **Staff**                 | Staff | Marking their own attendance and asking for leave. Built in.                                               |
| **Store manager**         | Admin | Running a shop day to day: orders, stock, purchases, customers and the shop front, at their locations.     |
| **Accountant**            | Admin | The books, GST, cash, payroll and money reports; orders, stock and purchases to read.                      |
| **Auditor**               | Staff | Reading the books, payroll, cash, stock, purchases, orders and the audit trail. Changes nothing.           |
| **Counter staff**         | Staff | Selling at the counter and taking orders: customers, payments and their own cash sheet.                    |
| **Godown and packing**    | Staff | Checking pieces for orders, parcels, goods in, stock counts and moves between locations. No costs.         |
| **Purchases**             | Staff | Suppliers, purchase orders, purchase entry drafts and returns to suppliers. No costs, posting or payments. |
| **Content and marketing** | Staff | Products, photos, blog and launches. Cannot change prices, put products live or change coupons.            |
| **Customer support**      | Staff | Orders and notes on them, payment links, customers, reviews, questions and the Inbox.                      |

Except for the two built-in roles, these are ordinary roles: rename them, change them or delete them to fit the business.

Some steps are kept out of every role on purpose, and are given as extra permissions to the people who take them: closing and locking months (**Close and lock months**), approving payroll (**Approve payroll**) and approving GST returns (**Approve GST returns**). A few more belong to the Administrator alone and cannot be given at all; the role page lists them under **Never in a role**.

## Invite a person

1. Open **Users › Add User**.
2. Type the **Email**, the **First name** and the **Surname**. Leave the surname empty for a one-word name. The **Staff ID** preview shows the four letters the person's ID will start with; type the name in English letters to see it.
3. Under **Role**, choose one role. The list holds only the roles you may give. Under it, **What this role gives** lists the role's permissions module by module.
4. Under **Locations**, set where the person works (see [Set a person's locations](#set-a-persons-locations)).
5. If the person needs something the role does not give, press **Add extra permissions** (see [Give an extra permission](#give-an-extra-permission)). Most people need none.
6. Read the summary on the right, **What they can do**: the role and extras, the level, the locations, the cash sheets they see and how they sign in.
7. Press **Send invite**.

The software emails the person a link to set their password, and the screen confirms with the staff ID it gave them. "Email: Waiting" means the email goes by itself in a while. If it says "We could not send the email just now", the invitation is saved all the same: send it again from the Users list (see [While the invitation waits](#while-the-invitation-waits)). The account does not exist until the person accepts; the role, extras and locations apply the moment they do.

### What the person does

The link opens **Accept your invitation**. The person types a **New Password** of at least 12 characters and confirms it. They may also set a PIN and tick **Prefer PIN at login**. **Create my account** makes the account and signs them in.

After that they sign in with their email or their staff ID. A staff ID with a PIN works only in a browser where that person has signed in before; any other browser asks for the password.

### While the invitation waits

An invitation works for seven days. On **Users › All Users**, set the status box to **Invited** to see the people who have not joined, each with the day the link ends.

- **Send the invite again** ends the old link and emails a fresh one.
- **Withdraw the invite** cancels it.

## Set a person's locations

A person acts only at the locations where they work. The **Locations** card on Add User and Edit User sets this.

1. Under **Reach**, choose one:

    | Reach                               | Meaning                                                                                                  |
    | ----------------------------------- | -------------------------------------------------------------------------------------------------------- |
    | **Only the locations chosen below** | The person has the locations ticked under **Each location** and nothing else.                            |
    | **Looks at every location**         | The person sees every location, those added later included, and works only where ticked.                 |
    | **Works at every location**         | The person sees and works at every location, those added later included. Only an Administrator gives it. |

2. Under **Each location**, mark each one **Works here** or **Can only look**, or leave it with no access.
3. Mark one of the **Works here** locations as **Home**. It is the location the person starts at.
4. Read **This person will see**, which says the result in a sentence.

What the two marks mean in daily work:

- **Works here**: the person may do everything their permissions allow at that location.
- **Can only look**: the person sees that location's records, and every button that would change one is dimmed, with the reason on hover.

Whole-company pages, such as GST returns, the month lock and the year close, open only for a person whose reach covers every location; for anyone else they are left out of the menu. Their steps need **Works at every location**. An accountant who prepares returns needs that reach. An outside auditor is given the Auditor role with **Looks at every location**.

The location pill in the header lets a person with several locations narrow the lists to one. It never changes what they are allowed to do.

## Give an extra permission

An extra permission is given to one person, on top of their role. It only adds; nothing takes a permission away from a role for one person.

1. Open **Users › All Users** and press **Edit** on the person.
2. Under **Extra permissions**, press **Add extra permissions**.
3. In the pop-up, find the permission by typing in **Find a permission** or by opening its module. A permission the role already gives is ticked and greyed. One you do not hold yourself cannot be ticked. One marked **Needs care** moves money, deletes, or hands out authority: give it deliberately.
4. Tick what is needed and press **Add extras**. On Edit User the extras are given at once.

An extra comes with its module's **See**: a person given **Edit** on products without seeing products could not open the product list. When the person does not see that module yet, its See is ticked with the extra, greyed, marked **Comes with the extra**, and given with it.

Each extra shows who gave it and when. The cross beside one takes it away at once. A See that another extra of the same module needs stays until that extra is taken away.

## Change a person later

1. Open **Users › All Users**. Filter by role, location or status, or search by name, email or staff ID.
2. Press **Edit** on the person. The email and the staff ID cannot be changed.
3. Change the names, the **Role**, the **Locations** or the **Status**, and press **Save changes**. Everything you changed is saved together. If one part is refused, the screen says why under it and nothing is saved.

For a reader who may change employees (**Prepare payroll**), Edit User also shows the **Employee** this login belongs to. A login linked to nobody can't open My attendance. The link is changed on the person's form in **Payroll › Employees**.

A change reaches the person on their next click. They do not sign in again.

**What they can do** (the shield on a person's row) opens a read-only page of everything that person may do, worked out from the role, the extras and the locations: each module with what comes from the role and what is an extra, where they work and can only look, and the steps only the Administrator has.

## Switch a person off

A person who leaves is switched off, never deleted, so that the audit trail keeps their name on what they did.

1. Open **Users › All Users**.
2. Turn the **Status** switch on the person's row off, or set **Status** on Edit User and save.

Their sessions end at once and they cannot sign in. Invitations they sent are withdrawn. Switching the same person on again lets them sign in as before.

## Make or change a role

Change a role when everyone who holds it should gain or lose something. Give an extra permission when one person should.

### Make a role

1. Open **Users › Roles** and press **Add Role**, or press **Copy as a new role** on a role that is close to what you want.
2. Type the **Name** and a **Description**.
3. Choose the **Level**: **Staff** or **Admin**. The level is fixed once the role is saved. It is a ceiling on which roles a person may hand out, and by itself allows nothing.
4. Under **Start from**, pick a role to copy its ticks, or leave it empty.
5. Under **What this role can do**, open each module and tick the permissions. Each module has a switch for all of it. Ticking an action also ticks the module's "See" permission. **Not in use yet** marks a permission that cannot be ticked.
6. Read the **Summary** and press **Save role**.

### Change a role people hold

1. Open the role from **Users › Roles** and change its ticks.
2. Press **Save role**. The software first shows who holds the role and each permission that is added or removed for them.
3. Press **Save for everyone with this role**.

The change reaches those people on their next click. Their extra permissions stay. When you take a module's **See** out of the role, anyone with an extra permission of that module keeps that See as an extra of their own; the question before saving says how many people that is.

A role that people hold cannot be deleted. Move them to another role first. The two built-in roles open read only.

## Read what anyone changed

**Settings › Audit trail** lists what every user changed, newest first: **When**, **Who**, **Module**, **Action**, **Record** and **What changed**. Filter by module, action, person and dates. Click a row to see each field **Before** and **After**. Every step in this guide writes a row there, in the same moment as the change itself.

## What can go wrong

| The screen says                                                                                                                   | What it means                                                                 | What to do                                                           |
| --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| "You can give only the permissions you hold yourself."                                                                            | The role or extra carries a permission you lack.                              | Ask someone who holds it, or the Administrator.                      |
| "You can't give a role above your own level."                                                                                     | A Staff-level person tried to give an Admin-level role.                       | Ask an Admin-level person who holds the role's permissions.          |
| "Only an Administrator can give the Administrator role."                                                                          | As it says.                                                                   | Ask an Administrator.                                                |
| "This person holds more than you do, so you can't change their access."                                                           | The person has a permission you lack.                                         | Ask the Administrator.                                               |
| "This is the last Administrator. Make someone else an Administrator first."                                                       | The change would leave the system with no Administrator.                      | Give the Administrator role to another person first.                 |
| "That permission is not in use yet, so it can't be given."                                                                        | Nothing in the software reads that permission.                                | Nothing; it gives no access.                                         |
| "You can give only the locations you have yourself."                                                                              | You tried to give a location you do not work at or cannot see.                | Ask a person who works there, or the Administrator.                  |
| "Only an Administrator can give "Works at every location"."                                                                       | As it says.                                                                   | Ask an Administrator.                                                |
| "Home must be one of the locations the person works at."                                                                          | **Home** is on a location marked **Can only look** or not ticked.             | Mark it **Works here**, or choose another Home.                      |
| "Someone with that email already has an account."                                                                                 | The person is already a user, perhaps switched off.                           | Find them on **All Users** (status **Everyone**) and edit them.      |
| "An invitation is already waiting for that email. Send it again or withdraw it from the Users list."                              | A live invitation exists.                                                     | Use **Send the invite again**.                                       |
| "…the role, an extra or a location on it can't be given any more. Ask for a new invitation."                                      | The person who sent it was switched off or lost the right to give part of it. | Send a new invitation.                                               |
| "This person holds another extra permission of the same module, which opens nothing without its “See”. Take that one away first." | You pressed the cross on a See that another of their extras needs.            | Take the other extra away first, or leave the See.                   |
| "That invitation link is not valid or has expired. Ask an administrator for a new one."                                           | The link is older than seven days, was used, or was replaced.                 | Use **Send the invite again**.                                       |
| "Type the name in English letters, so the staff ID can be made from it."                                                          | The staff ID is made from English letters.                                    | Type the name in English letters.                                    |
| "You can't switch off your own account."                                                                                          | As it says.                                                                   | Ask another person with the permission.                              |
| "People still hold this role. Move them to another role first."                                                                   | A role in use cannot be deleted.                                              | Give its holders another role, then delete it.                       |
| "A role with that name already exists. Choose another name."                                                                      | Role names are unique.                                                        | Choose another name.                                                 |
| The **Access Denied** page                                                                                                        | The person opened a page their permissions do not cover.                      | Check **What they can do** for that person.                          |
| A button is dimmed with a hover about the location                                                                                | The person can only look at that record's location.                           | Mark the location **Works here** for them, if they should act there. |

## Behind this guide

- [Users, roles and the audit trail](../admin/users-roles-and-audit.md): the grant rules, extras, staff IDs, invitations, locations, the role form, the audit trail and every route.
- [Locations](../admin/locations.md#works-here-and-can-only-look): Works here, Can only look, the header pill and how a screen follows a person's locations.
- [Worklist](../admin/worklist.md): where requests that need a second person wait.
- [Run a month's payroll](./run-a-months-payroll.md), [GST returns step by step](./gst-returns-step-by-step.md) and [Month end for the accountant](./month-end-for-the-accountant.md): the steps that need the approvals kept out of the starting roles.
