---
title: Generated surfaces and persistent portal runtime
description: How Storybook, TypeDoc, Scalar, the database catalogue and the route inventory are built and served.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/developer-portal
    - apps/developer-portal-storybook
    - apps/developer-portal-typedoc
    - apps/developer-portal-scalar
    - apps/api/src/generate-openapi.ts
    - packages/adapters-db-mongo/scripts/generate-catalogue.ts
    - packages/adapters-db-mongo/scripts/catalogue
    - scripts/serve-developer-portal-persistent.mjs
    - scripts/portal/build-site.mjs
    - scripts/portal/serve.mjs
    - apps/developer-portal-storybook/scripts/check-component-coverage.mjs
    - apps/developer-portal-typedoc/typedoc.json
    - apps/developer-portal-typedoc/theme/adapter.css
    - apps/developer-portal-storybook/.storybook/main.ts
    - apps/developer-portal/src/css/nextgen-theme.css
    - scripts/portal/route-inventory.mjs
    - scripts/api-controllers.mjs
---

# Generated surfaces and persistent portal runtime

The developer portal combines Docusaurus with four generated references. Docusaurus provides navigation, guides, search and the shared theme. Each generated tool keeps the renderer that suits its source, and is published under the same host.

## Surface ownership

| Bridge route                | Generated mount        | Tool                      |
| --------------------------- | ---------------------- | ------------------------- |
| `/tools/storybook`          | `/storybook/`          | Angular Storybook         |
| `/tools/typedoc`            | `/typedoc/`            | TypeDoc                   |
| `/tools/scalar`             | `/api/reference/`      | Scalar                    |
| `/tools/database-catalogue` | `/database/catalogue/` | Mongo catalogue generator |
| None                        | `/api/openapi.json`    | OpenAPI build             |

Every tool has a Docusaurus bridge page. The Tools menu opens that page, and its launch button opens the generated site after a six-second transition (see [Tool gateways](/frontend/portal-experience-layer#tool-gateways)). The server redirects child roots to slash-terminated roots, so relative assets resolve correctly.

## Generated portal pages

[Route inventory](/api/route-inventory) is a Docusaurus page written from the code, not by hand. Rewrite it after changing a controller:

```bash
corepack pnpm docs:routes
```

`scripts/portal/route-inventory.mjs` reads every controller in `apps/api/src` through `scripts/api-controllers.mjs`, the reader that `check:route-authorization`, `check:route-contracts`, `check:adds-once` and `check:day-rules` also use, and formats the page with the repository's Prettier settings. The words around the tables, the rule that puts each route in its group, and the purposes that replace a route's summary are in `scripts/portal/route-inventory-text.md`; the comment at the top of the script explains that file. A route that no group's rule takes, or a purpose for a route that was removed, stops the command and leaves the page as it was.

`pnpm check:route-inventory`, part of `pnpm lint` and `pnpm lint:shop`, fails when the page differs from what `docs:routes` would write. It names each route added, removed or changed, or the first line whose words differ, and asks you to run `docs:routes`. The page's `last_verified` date stays while nothing else on it changes, and becomes the day of the rewrite when something does.

## One Storybook, three top-level contexts

There is one Storybook application with three contexts:

```text
Storefront/
Admin/
Shared/
```

Storybook uses `@storybook/angular`, so it compiles real Angular templates, dependency injection, inputs, outputs and providers. Each story declares `parameters.application` as `storefront`, `admin` or `shared`, and a dispatcher selects the matching decorator.

Application style bundles are compiled separately and enabled one at a time, so storefront and admin global styles do not collide. Component styles travel with their components.

## Shared theme

`apps/developer-portal/src/css/nextgen-theme.css` is the source for portal colors, typography, spacing, radii, borders, focus treatment and light and dark behaviour.

- Docusaurus imports it first.
- Storybook imports it into its manager and preview. The selected application stylesheet still owns application UI.
- TypeDoc composes it during generation.
- Scalar imports it and maps its theme variables.
- The database catalogue copies it during its build.

Tool-specific selectors stay in tool adapters. Do not copy token values into them.

The tools open dark, like the portal. Storybook's `managerHead` and `previewHead` (`.storybook/main.ts`) paint its page, its loading cover and its canvas dark before its own styles load. TypeDoc's default theme setting (`os`) follows the computer, so `theme/adapter.css` maps it to the portal's dark colours; choosing Light in TypeDoc still works.

## Storybook coverage

Stories render real Angular classes. `apps/developer-portal-storybook/scripts/check-component-coverage.mjs` scans both applications and runs before Storybook development, the Storybook build, its type check and its lint, and again in the persistent portal's build:

```bash
corepack pnpm --filter @saha-textile/developer-portal-storybook check:coverage
```

A component is reusable when it sits under `shared/ui/`, under `layout/`, or in a `widgets/` folder of the storefront or admin. The gate follows the imports of every `*.stories.ts` file, and fails with the list of reusable components that no story reaches. The shop and the admin each need a story for every one of theirs. Route shells and pages that only coordinate navigation or server state belong in integration and Playwright tests. A feature component outside those folders gets a story when it has a meaningful visual state on its own.

Deterministic state and query shims supply data without live services. Shared preview providers supply routing, translations, NgRx state, TanStack Query, ng-bootstrap, HTTP data, currency formatting and no-op animations.

Both applications use the same import names, such as `@data-access/…`. A running Storybook opens the file of the application the importing file belongs to. The type check can't tell them apart and takes the storefront's file first. A module of which the admin needs more is therefore named under `paths` in both `tsconfig.json` and `tsconfig.typecheck.json`.

Loading stories are deliberately permanent, because they show the loading UI itself. They sit under **Feedback** or **Skeletons**, and their names say they are placeholders.

## Local commands

Install the workspace packages once:

```bash
corepack pnpm install
```

The complete portal has its own sign-in. Add your login once; the command asks for a six-digit PIN and keeps only its hash:

```bash
pnpm portal:logins add
```

Run only Docusaurus:

```bash
corepack pnpm --filter @saha-textile/developer-portal dev
```

Build Storybook directly:

```bash
corepack pnpm --filter @saha-textile/developer-portal-storybook build
```

Run the Storybook development server:

```bash
corepack pnpm --filter @saha-textile/developer-portal-storybook dev
```

Build TypeDoc directly:

```bash
corepack pnpm --filter @saha-textile/developer-portal-typedoc build
```

Build Scalar directly:

```bash
corepack pnpm --filter @saha-textile/developer-portal-scalar build
```

Generate the MongoDB catalogue directly. Pass the OpenAPI document with `--openapi` so its "Used by" routes link into the API reference; the portal build does this itself. The sample documents are read from `catalogue/sandbox-samples.json` (or `--samples <file>`), exported from the API sandbox:

```bash
corepack pnpm --filter @saha-textile/adapters-db-mongo generate:catalogue -- --output ./catalogue-dist --openapi ./openapi.json
```

The catalogue's changes since the last release are read from the code history, so the checkout needs the release tags and the commits they point at (`git fetch --tags`; a shallow clone stops the build). See [Database catalogue](/tools/database-catalogue#what-the-last-release-is).

Run the complete portal:

```bash
corepack pnpm portal:persistent
```

Change its local port:

```bash
corepack pnpm portal:persistent -- --port 3457
```

Running Docusaurus alone does not start or build the generated tools.

Test Request needs the API running at the server named in the document, and it follows the normal authentication, CSRF, CORS, authorization, ownership and rate-limit rules. See [Using Test Request](/api/openapi-and-scalar#using-test-request).

## Persistent build behaviour

`portal:persistent`, the portal image (`docker/developer-portal/Dockerfile`) and the pull request job **Developer portal** (`.github/workflows/ci.yml`) run the same composite build, `scripts/portal/build-site.mjs`, so the hosted portal is what this server shows. `portal:persistent`:

1. Refuses non-loopback addresses.
2. Starts the program that checks sign-ins (`apps/portal-service`), unless it already runs.
3. Validates portal sources.
4. Prepares the shared TypeDoc theme, runs the Storybook coverage gate and prepares the Storybook styles.
5. Builds Storybook and TypeDoc.
6. Builds the API and generates OpenAPI without MongoDB.
7. Builds Scalar.
8. Generates the MongoDB catalogue without database access, linking its routes to the OpenAPI document from step 6.
9. Builds Docusaurus.
10. Checks that every surface produced an entry page.
11. Copies generated output into one tree, with the build manifest (`portal-build.json`) and the release gate's probe list (`portal-probes.json`), and adds the sign-in's files and the idle lock (`scripts/portal/sign-in-files.mjs`).
12. Promotes the complete build atomically.
13. Serves only the sign-in screen and its assets before authentication.
14. Asks the program about every other request.
15. Sends signed-in tabs a reload event and watches sources for the next change.

While a new build runs, the server keeps serving the last good build. A failed build is logged and does not replace it. Before the first successful build, the server shows a 503 page that distinguishes a build in progress from a failed build.

Requests under `/live/` go to the same program, which keeps the live questionnaire's answers (`http://127.0.0.1:8090` unless `PORTAL_ANSWERS_URL` names another loopback address). While it does not answer, every address answers 503 with a closed page that tries again. See [Live CA questionnaire](/tooling/live-ca-questionnaire).

`pnpm portal:serve` runs the release image itself on this machine at `http://127.0.0.1:8081`, without live rebuilds; see `docker/developer-portal/README.md`.

A successful sign-in sets the session-only cookie `st_portal_session` as `HttpOnly` and `SameSite=Lax`; its value is random, and the program keeps only a hash of it in `logins.db`. A session lasts 12 hours at most, locks after 15 minutes without use and survives a restart of either program. Same-origin checks and a small body limit protect the sign-in and lock requests. See [Sign-in](/frontend/portal-experience-layer#sign-in).

## Limitations

- The local server is for one user on one machine. Its logins are those of `pnpm portal:logins`, and it has no connection to the Saha Textile API.
- Most answers in the OpenAPI document have no schema. See [OpenAPI and Scalar](/api/openapi-and-scalar#limitations) and [Transactions and generated catalogue](/database/transactions-and-generation#limitations).
- A sandbox that blocks local listening can make Storybook report `expected options to have a port`, even though its configuration is valid.
