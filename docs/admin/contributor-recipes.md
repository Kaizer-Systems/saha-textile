---
title: Admin contributor recipes
description: Step-by-step recipes for routes, lists, forms, API actions and permissions.
status: scaffolded
audience: [beginner, frontend, operator]
last_verified: '2026-12-31'
source_of_truth:
    - apps/admin/src/app/routes
    - apps/admin/src/app/features
    - apps/admin/src/app/data-access
    - apps/admin/src/app/shared
    - apps/admin/src/app/shared/data/menu.ts
    - apps/admin/src/app/shared/directives
---

# Admin contributor recipes

These recipes give the steps for the common changes to the admin application: a feature family, a list, a form, an action wired to the API, permission-aware controls and a component story. Each one follows the conventions in [Forms, tables and CRUD](./forms-tables-and-crud) and [Routing and shell](./routing-and-shell).

## Recipe: add a feature family

1. Create the feature directory and local `feature.routes.ts`.
2. Add a lazy entry in `content.routes.ts` or `full.routes.ts` according to shell ownership. In `content.routes.ts` give the entry the permission its pages ask for, `data: asks('<area>.index')` (`core/guards/permission.guard.ts`); a page under the content shell that asks for nothing shows No access. Give a create or edit route its own code in the feature's route file when it differs.
3. Build a list/landing component before adding optional create/edit routes.
4. Add typed interfaces or shared contracts before transport methods.
5. Add query functions for server-owned reads.
6. Reuse shared table, fields, modal, pagination, and upload primitives when appropriate.
7. Add the sidebar entry in `shared/data/menu.ts` only after the route and permission behaviour are defined. Each entry names its permission, and the sidebar shows it only to operators who hold that permission. Use the same code on the menu entry, the route and the page's first read on the server, so the page never opens for someone the server refuses.
8. Update the [application atlas](./application-atlas).

## Recipe: add a list screen

1. Define stable query parameters: search, page, page size, sort, and filters.
2. Create a service reader and query function.
3. Configure columns and row actions in the feature.
4. Feed table changes back into the query-parameter signal.
5. Render the pending, error, empty and populated states, each on purpose. `<app-read-failed>` (`shared/ui/read-failed`) is the amber line with **Try again** for a page whose reading failed.
6. Treat row-action visibility as UX only; enforce permissions on the API.

## Recipe: add a create/edit form

1. Reuse one form component when create and edit share the same domain command shape.
2. Derive mode from the route and load detail data only when an ID exists.
3. Build typed controls and arrays. A number box carries the shared `numbersOnly` directive (`shared/directives/numbers-only.directive.ts`): on its own it takes digits only (pieces, counts, days), and `numbersOnly="2"` takes one decimal point and two decimals (money).
4. Separate UI validation from contract/business validation.
5. Map the form to a command object instead of sending raw form state.
6. Disable duplicate submission and preserve recoverable input after failure.
7. Invalidate the exact list/detail queries after success.
8. Handle invalid IDs, 403, conflict, and validation responses. A form opened by an ID keeps **Save** off until its record is read, and shows `<app-record-missing>` when nobody has it (`core/state/opened-record.ts`).

## Recipe: connect an action to the API

Find the method that has no effect, reads JSON or only navigates. Then:

1. Confirm the API route and shared contract exist.
2. Add a typed mutation at the data-access boundary.
3. Replace only the relevant no-op method.
4. Add confirmation for destructive or high-impact actions.
5. Add pending/success/failure states.
6. Reconcile cache data.
7. Remove the comments and code that assumed the JSON file.
8. Update the page's status in the portal once the tests pass.

The customer recycle bin shows the pattern. The default list hides deleted customers, and a header `select2` filter switches to the deleted view with a Restore row action. Declare such an action with `deletedRows: true` on `ITableAction`, so the shared table shows it only on deleted rows. `confirm: true` routes it through the confirmation modal, and `deleteMessage` replaces the modal's "deleted permanently" text for a soft delete. Keep the table config in a signal (`tableConfig.set(...)` from the query effect), because this application is zoneless and a field write from an effect does not re-render.

## Recipe: phone dial with country flags

1. Read `GeoGateway.countries()` and build the lines with `phoneCodeOptions` (`shared/util/phone-code-options.ts`: HTML labels with `.iti-flag` classes). Pass the code the record already has, so it keeps its line when its country is not offered.
2. Point flag sprites at local `/assets/images/flags/flags.png` (and `@2x`); do not add a second flag asset.
3. Use the shared form-field and select2 templates of the CRM and checkout address forms.

## Recipe: capitalise names and addresses

Put the `appTitleCase` attribute on the `input` or `textarea` of a person's or a business's name. When the field loses focus, `titleCaseWords` from `@saha-textile/core-domain/title-case` starts each word with a capital and leaves the rest as typed, then the directive fires an `input` event so reactive forms, `ngModel` and plain bindings take the new value.

On an address line (building and street, area, landmark, city) write `appTitleCase="address"`. It runs `addressCaseWords`, which keeps the linking words (near, opposite, opp, next to, the, of and the rest of `ADDRESS_LINKING_WORDS`) small anywhere in the line: `near city centre mall` becomes `near City Centre Mall`. Every field with the directive also gets `autocapitalize="words"`, so a phone's keyboard starts each word with a capital.

Leave it off PIN code, email, GSTIN and phone fields. The shop has the same directive in `apps/storefront/src/app/shared/directives/title-case.directive.ts` for its reactive forms. The list of fields that carry it is checked by `title-case-fields.spec.ts` in each app's `shared/directives`; add a new field there too.

## Recipe: add permission-aware UI

1. Name the action in domain language.
2. Decide whether unavailable actions are hidden or disabled with explanation.
3. Use the shared `hasPermission` directive (`shared/directives/has-permission.directive.ts`) for a button or a block, and `data: asks('<code>')` on the route for a whole page (see [Routing and shell](./routing-and-shell#guard-behaviour)).
4. Where the action changes a record that belongs to a location, put `appActsAt` on the button with the record's location, or `appRecordAt` once on the page or card and a bare `appActsAt` on each action (`shared/directives/acts-at.directive.ts`). At a location the person can only look at, the action is dimmed, names the reason on hover and does nothing when pressed.
5. Send the request as usual when the action is invoked.
6. Require the API to authorize actor, action, and resource.
7. Handle 403 without treating it as a generic system failure.

## Recipe: add or update a component story

1. Add the story under `apps/developer-portal-storybook/src/admin` and import the real Angular component from `apps/admin`; the single Storybook workspace owns the tool dependency.
2. Use an `Admin/...` title so it stays under the single renderer's admin branch.
3. Declare `parameters.application: 'admin'` so the admin decorator and isolated admin application stylesheet are active.
4. Model the loading, empty, success, permission, validation and failure states, not only the default.
5. Add required Angular providers through story/application configuration; do not replace an Angular component with a React imitation.
6. Verify the story in the shared light and dark portal themes.

## Operator verification checklist

- [ ] Deep-link refresh reaches the correct shell and feature.
- [ ] The screen does not imply a real write when the action has no backend.
- [ ] Keyboard users can reach and invoke every action.
- [ ] Search, sorting, filters, pagination, and reset behaviour agree.
- [ ] Validation messages explain how to recover.
- [ ] Destructive actions show exact scope and confirmation.
- [ ] Pending actions prevent accidental duplicates.
- [ ] 401, 403, validation, conflict, and unexpected failures are distinct.
- [ ] Narrow desktop/tablet layouts remain usable for dense tables and forms.
- [ ] The portal sources and verification date are up to date.
