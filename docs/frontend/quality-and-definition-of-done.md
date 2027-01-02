---
title: Frontend quality and definition of done
wide: true
description: Testing approach and completion checks for storefront and admin changes.
status: scaffolded
audience: [beginner, frontend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/storefront/vite.config.ts
    - apps/storefront/package.json
    - apps/admin/package.json
    - apps/developer-portal-storybook/scripts/check-component-coverage.mjs
    - package.json
    - scripts/coverage.mjs
    - scripts/check-single-copy.mjs
    - .github/workflows/ci.yml
    - e2e/dark-mode.spec.ts
    - e2e/dark-mode.admin.spec.ts
    - e2e/colour-checks.ts
    - e2e/phone-width.ts
    - e2e/phone-width.spec.ts
    - e2e/phone-width.admin.spec.ts
    - e2e/table-columns.ts
    - e2e/table-columns.admin.spec.ts
    - scripts/speed-gate.mjs
---

# Frontend quality and definition of done

This page defines the testing approach and completion checks for storefront and admin work.

Both applications have unit tests beside their source (`vitest run`, run with `pnpm test` in each app). The Playwright suite in `e2e/` covers shopper and admin journeys on desktop and phone. Storybook renders reusable components in isolation. It does not replace feature, integration or browser tests.

## Checks that run on every pull request

| CI job                                    | What it runs                                                                                                                                                                                                   |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lint & Typecheck                          | `pnpm lint:shop` (ESLint and the repository guards, such as naming, i18n parity, icon titles, law values and single-copy code), `pnpm test:scripts`, `pnpm typecheck:shop`                                     |
| The test areas and Tests at 100% coverage | `pnpm coverage` split into six jobs by area, each skipped when its code did not change ([The test areas in CI](../backend/testing-and-coverage.md#the-test-areas-in-ci)); the last job answers for all of them |
| Production builds                         | Builds the apps                                                                                                                                                                                                |
| Developer portal                          | The portal's pages checked and the whole portal built                                                                                                                                                          |
| Browser tests on production builds        | `pnpm e2e:stack`: the Playwright suite against built apps; then `e2e/stack/dev-servers.mjs`: the pages that can stay blank on a development server only; then every kind of PDF, read back word by word        |
| Business flows with two of every part     | `pnpm e2e:stack -- --two-copies`: the same suite with two copies of the API, the storefront and the worker, then the races between the API copies and the duplicate checks                                     |
| Layouts                                   | Every layout file planned, and each server's link settings read by Nginx                                                                                                                                       |
| Release Console                           | `pnpm check:console`: the console's lint, types, tests and builds, only when it or the shared set-up changed                                                                                                   |
| Speed gate                                | Lighthouse on the shop's Home, in parts, on pull requests only                                                                                                                                                 |

## Coverage

Every change keeps its own code at 100% coverage: statements, branches, functions and lines of every file you add or change. Before you commit, run `pnpm coverage -- <workspace>` for each workspace you touched (for example `pnpm coverage -- storefront admin`) and check that none of your files is in its list of files with missed lines. Do not exclude files or add coverage-ignore comments to get there: restructure a branch that can never run.

`pnpm coverage` writes a temporary spec that imports every source file of an Angular app, because Vitest drops files that no spec imports, so a plain run reads high. It deletes the spec after the run. It leaves out type declarations, the test set-up, the entry points, the shop's server code and service worker, and `interfaces/`: of those, a run counts only what a spec imports itself. CI fails a workspace whose tests fail or that is below `COVERAGE_FLOOR` in `scripts/coverage.mjs`.

## Risk-based test pyramid

```mermaid
flowchart TB
    E2E["Focused Playwright journeys"]
    Integration["Feature and data-boundary tests"]
    Unit["Pure logic, stores, reducers, validators, mappers"]
    Unit --> Integration --> E2E
```

### Unit tests

Prioritize reducers/selectors/effects, SignalStore methods, zod parsing, form validators, command mapping, price/currency/variant calculations, and pure transformation helpers.

### Feature integration tests

Cover pending/error/empty/success states, route parameter changes, query enablement and invalidation, form validation mapping, permission-aware presentation, and SSR-safe storefront rendering.

### End-to-end journeys

Use Playwright for a small number of business-critical paths rather than duplicating every component assertion:

- catalogue → product detail → cart;
- cart → checkout → the payment gateway's return page;
- login/account boundaries;
- social signup continuation across provider result → registration → reload/abandonment;
- admin list → create or edit, for features with real writes; and
- authorization denial for privileged operations.

### Light and dark mode

`e2e/dark-mode.spec.ts` runs on every pull request with the rest of the suite. On the home, category, sign-in, blog list, contact, FAQ and cart pages, at desktop and phone size, it checks:

- **Contrast.** Every visible piece of text reaches WCAG AA against the colour behind it (4.5 : 1, or 3 : 1 for large text) in light and in dark mode. A gradient is measured against each of its colour stops. Text over a photograph and the decorative rating stars are skipped.
- **Layout parity.** Every element on the first screen has the same position, size, font, padding and margin in both modes. Dark mode may only change colours.

It also checks that the main button of a product page and of the sign-in page keeps its colours in both modes, and wears a ring when it is reached with Tab.

A new shop screen passes both when it uses the shop's named colours (`--st-*`, see [Styles, dark mode and fonts](../storefront/styles-and-fonts.md)) instead of typed colour values.

`e2e/dark-mode.admin.spec.ts` does the same for the admin: layout parity and contrast on the 43 screens its list names and on sign-in, contrast on eight screens at phone size and in the menus and popups people open, the ring on a button reached with Tab, plus checks that light pages never download the dark stylesheet, that the header's switch is remembered, and that a reload is dark before the app starts (see [Admin styles and dark mode](../admin/styles-and-dark-mode.md)). Both specs share their page functions from `e2e/colour-checks.ts`. The list leaves out the orders, stock, accounts and payroll screens, and a new screen is checked only once it is added to it. A screen passes when it uses the admin's named colours (`--theme-ink`, `--admin-muted` and the rest) instead of typed colour values.

### Every page fits a phone

`e2e/phone-width.admin.spec.ts` opens every page of the admin's menu (`shared/data/menu.ts`) at 390 pixels wide, and `e2e/phone-width.spec.ts` the shop's main pages. A page fails when it draws anything past the right edge of the screen, and the failure names each piece and where it ends (`pastTheScreen` in `e2e/phone-width.ts`). A wide table or a row of tabs that scrolls inside its own box is allowed. A page added to the admin's menu is covered without a change to the spec. The admin spec also checks the top bar at 360, 375 and 390 with every kind of location pill, in both languages and both modes, and the lists' filters with very long names.

### Every admin table's columns fit what they hold

`e2e/table-columns.admin.spec.ts` opens every page of the admin's menu at 820, 1440 and 390 pixels, and the reports and lists behind its tabs, first with the shop's records and then with very long product and business names (over 90 characters for a product in English) and amounts of a crore, in English and in Bengali. The failure names the table, the cell and what is wrong with it (`tableFaults` in `e2e/table-columns.ts`). The column kinds are in [Forms, tables and CRUD](../admin/forms-tables-and-crud.md#column-widths).

## Definition of done

A change is done when it passes these checks, not when it renders once.

### Architecture

- [ ] The change is owned by the correct route, feature, data, state, or shared layer.
- [ ] Server records are not duplicated into client stores without a documented reason.
- [ ] Frontend code imports no server adapter.
- [ ] API shapes use shared zod contracts when the endpoint is real.

### Behaviour

- [ ] Loading, empty, error, success, and retry behaviour are intentional.
- [ ] Duplicate submissions and destructive actions are controlled.
- [ ] Repeated templates use a stable domain id, or a positional key only when the source has no unique identity.
- [ ] JSON-backed and unconnected behaviour is clearly labelled.
- [ ] Price, stock, identity, and authorization assumptions are server-revalidated.

### Rendering and interaction

- [ ] Storefront direct SSR navigation and hydration were checked.
- [ ] Admin deep-link refresh reaches the correct shell.
- [ ] Keyboard, focus, touch target, screen-reader label, and reduced-motion behaviour were checked.
- [ ] Every icon-only admin action shows a translated name on hover (`pnpm check:icon-titles`).
- [ ] Dense tables/forms remain usable at supported widths.

### Verification

- [ ] TypeScript, formatting, lint, and relevant tests pass.
- [ ] Every file you changed is at 100% coverage (`pnpm coverage -- <workspace>`).
- [ ] A new reusable component has a story, so the Storybook coverage gate (`pnpm --filter @saha-textile/developer-portal-storybook check:coverage`) passes.
- [ ] High-risk logic has focused automated coverage.
- [ ] Provider popups, user-gesture limits, reload behaviour and multi-page social flows are tested in a real browser.
- [ ] No browser secrets or sensitive logs were introduced.
- [ ] The storefront's server code is right with two copies running (`pnpm check:single-copy`; see [Any number of copies](/maintenance/any-number-of-copies)).
- [ ] The portal status, sources and verification date are updated.

## Limitations

- `COVERAGE_FLOOR` in `scripts/coverage.mjs` is 100, so one missed statement, branch, function or line in any file fails its workspace, even when the file was not part of your change. The list of files with missed lines shows where it is.
- The speed gate fails the build only when the repository variable `SPEED_GATE_ENFORCE` is `true`. Otherwise it reports its scores without failing.

## Changing a status

A finished-looking screen does not make a capability **Implemented**. Change the status once real data, writes, security and tests meet the definition of done.
