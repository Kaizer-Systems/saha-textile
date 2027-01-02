---
title: Portal experience layer
description: The developer portal's own interactive layer and its code map.
status: implemented
audience: [frontend]
last_verified: '2026-12-31'
source_of_truth:
    - docs/engineering-live-context/owner-decisions-log.mdx
    - docs/engineering-live-context/project-progress.mdx
    - docs/frontend/interactive-instruments.md
    - docs/_data/portal-manifest.json
    - docs/_data/instruments/decision-gates.json
    - docs/_data/instruments/command-verbs.json
    - docs/_data/instruments/first-flight.json
    - docs/_data/instruments/mission-control.json
    - docs/_data/instruments/request-flight.json
    - docs/_data/instruments/schema-nebula.json
    - apps/developer-portal/src/theme/Root.tsx
    - apps/developer-portal/src/components/PortalExperience
    - apps/developer-portal/src/components/PortalArrival
    - apps/developer-portal/src/components/PortalLockButton
    - apps/developer-portal/src/components/PortalSession
    - apps/developer-portal/src/theme/Navbar
    - apps/developer-portal/sign-in
    - apps/portal-service/src/door.ts
    - scripts/portal/mac-door.mjs
    - scripts/portal/sign-in-files.mjs
    - docker/developer-portal/nginx/portal.conf
    - scripts/serve-developer-portal-persistent.mjs
    - apps/developer-portal/src/components/GateConsole
    - apps/developer-portal/src/components/ArchitectureReactor
    - apps/developer-portal/src/components/FirstFlight
    - apps/developer-portal/plugins/portal-data
    - apps/developer-portal/plugins/portal-search
    - apps/developer-portal/src/data/command-verbs.ts
    - apps/developer-portal/src/data/first-flight.ts
    - apps/developer-portal/src/css/custom.css
    - apps/developer-portal/src/css/nextgen-theme.css
    - apps/developer-portal/src/theme/DocItem/Content/index.tsx
    - apps/developer-portal/src/components/PaymentClearing
    - apps/developer-portal/src/components/ApplicationAtlas
    - apps/developer-portal/src/components/CommerceJourneyAtlas
    - apps/developer-portal/src/components/BackendRequestAtlas
    - apps/developer-portal/src/components/ChildToolGateway
    - apps/developer-portal/src/components/EngineeringLiveContext
    - apps/developer-portal/docusaurus.config.ts
    - apps/developer-portal/static/img/saha-textile-seal.png
---

# Portal experience layer

This page documents the portal's own interactive layer, built on the Docusaurus theme. It is for contributors who extend the portal application itself.

## Feature inventory

The layer has seven features, built with Canvas, SVG, CSS and React and no extra dependencies. Every page also carries a provenance bar (`theme/DocItem/Content`) that shows its status, its last verified date and its sources from the page's front matter. All support light and dark themes and reduced motion.

| Feature                   | What it does                                                                                    |
| ------------------------- | ----------------------------------------------------------------------------------------------- |
| **Ambient reactor**       | A background canvas that drifts and responds to the cursor.                                     |
| **Holographic scanlines** | A faint line overlay above the background.                                                      |
| **Command palette (⌘K)**  | Keyboard search over every page, with `trace`, `gate` and `status` commands.                    |
| **Architecture reactor**  | An animated diagram of the hexagonal architecture, on the home page and system overview.        |
| **First Flight**          | The guided tour: role selection, page highlights, optional device resume and a closing summary. |
| **Micro-interactions**    | Card highlights, button motion, scroll reveal and a reading progress bar.                       |
| **Identity Loom**         | The local sign-in screen, with its animation and sound.                                         |

## Code map

The layer's effects carry a `NEXT-GEN-UI` banner comment; `grep -rn NEXT-GEN-UI apps/developer-portal/src` lists them. The files that only place a part of it (the navbar's) and the atlas stylesheets have none, so the table is the whole list.

| Path                                                               | Responsibility                                                                     |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| `src/theme/Root.tsx`                                               | Mounts the client-only layer once, on every route (swizzle target).                |
| `src/components/PortalExperience/index.tsx`                        | Composes the overlays and rescans on navigation.                                   |
| `src/components/PortalExperience/AmbientReactor.tsx`               | The background canvas.                                                             |
| `src/components/PortalExperience/CommandPalette.tsx`               | The ⌘K dialog and launcher pill.                                                   |
| `src/components/PortalExperience/commandIndex.ts`                  | Search-entry type and fuzzy scorer.                                                |
| `src/components/PortalExperience/ScrollBeam.tsx`                   | Reading progress bar.                                                              |
| `src/components/PortalExperience/useMicroInteractions.ts`          | Card highlight, button motion and scroll reveal.                                   |
| `src/components/PortalExperience/styles.module.css`                | Styles for the background, scanlines, progress bar and palette.                    |
| `src/components/PortalArrival`                                     | Transition after sign-in, and its replay.                                          |
| `src/components/PortalLockButton`                                  | Lock button beside the colour-mode control.                                        |
| `src/components/PortalSession`                                     | The lock request and safe return-route handling.                                   |
| `src/theme/Navbar`                                                 | Desktop/mobile placement immediately after the colour-mode switcher.               |
| `src/theme/NavbarItem/ComponentTypes.tsx`                          | Registers the LIVE menu as a navbar item.                                          |
| `sign-in/{index.html,identity-loom.css,identity-loom.js}`          | The sign-in page, its animation and sound.                                         |
| `static/img/saha-textile-seal.png`, `saha-textile-seal-180.png`    | The Saha Textile seal (navbar, sign-in, arrival) and the tab icon.                 |
| `sign-in/{closed.html,session.js}`                                 | The page shown while the sign-in program is down; the idle lock of every page.     |
| `../../scripts/serve-developer-portal-persistent.mjs`              | The Mac's portal: builds, reloads, and asks the program about each request.        |
| `../../scripts/portal/sign-in-files.mjs`                           | The sign-in's files, their addresses, and the build step that adds them.           |
| `src/components/ArchitectureReactor/{index.tsx,styles.module.css}` | The architecture diagram.                                                          |
| `src/css/custom.css` (NEXT-GEN-UI block)                           | Global panel, highlight and scroll-reveal styles.                                  |
| `plugins/portal-search`                                            | Build-time plugin that indexes page front matter for ⌘K.                           |
| `plugins/portal-data`                                              | Data compiler shared by instruments and validation.                                |
| `docs/_data/portal-manifest.json`                                  | Instrument registry, routes and data bindings.                                     |
| `docs/_data/instruments/*.json`                                    | Authored instrument data.                                                          |
| `src/data/*.ts`                                                    | Typed adapters over compiled plugin data.                                          |
| `src/components/{MissionControl,FlightSimulator,GateConsole}`      | Interactive instruments.                                                           |
| `src/components/SchemaNebula`                                      | The collection map.                                                                |
| `src/components/FirstFlight/index.tsx`                             | Role selection and checkpoint list.                                                |
| `src/components/FirstFlight/FirstFlightHUD.tsx`                    | The guide that runs across pages.                                                  |
| `src/components/FirstFlight/MissionDebrief.tsx`                    | Closing summary.                                                                   |
| `src/components/FirstFlight/useFirstFlightProgress.ts`             | Optional local progress storage.                                                   |
| `src/components/FirstFlight/{styles,hud}.module.css`               | Tour styles.                                                                       |
| `src/components/PaymentClearing/{index.tsx,styles.module.css}`     | Payments landing diagram.                                                          |
| `src/components/ApplicationAtlas`                                  | The application atlas cards and the state ownership lab.                           |
| `src/components/CommerceJourneyAtlas`                              | The business-flow journey atlas.                                                   |
| `src/components/BackendRequestAtlas`                               | The backend request atlas.                                                         |
| `src/components/ChildToolGateway`                                  | The gateway page for the portal's child tools.                                     |
| `src/components/EngineeringLiveContext`                            | The navbar's LIVE menu: ten documents tall, then its list scrolls inside it.       |
| `src/theme/DocItem/Content`                                        | Every page's Copy page button and provenance bar (status, last verified, sources). |
| `src/css/nextgen-theme.css`                                        | Shared theme tokens for the portal and its child tools.                            |
| `src/data/command-verbs.ts`                                        | Typed adapter for palette commands.                                                |
| `src/data/first-flight.ts`                                         | Typed adapter for tour paths.                                                      |

The live CA questionnaire is outside this layer. Its page component (`src/components/CaQuestionnaire`), its build plugin (`plugins/ca-questionnaire`) and its table of contents (`src/theme/DocItem/TOC`) are described in [Live CA questionnaire](/tooling/live-ca-questionnaire).

## How search and instruments get their data

The ⌘K palette has no hand-maintained page list. The `portal-search` plugin reads every page's front matter at build time and publishes the search index to Docusaurus global data, so a new page appears automatically. A page can add search terms with the `search_keywords` field.

Instruments use a parallel path: manifest and data files, then the `portal-data` compiler, then typed adapters in `src/data`. See [Interactive instruments](./interactive-instruments#how-the-data-is-maintained). Wide pages opt in with `wide: true`.

## Sign-in

The portal's sign-in cannot be a normal Docusaurus route, because serving Docusaurus JavaScript would expose page data before authentication. Its page and files are static, under `/__portal/login`, and are the only ones that answer without a session. The program in `apps/portal-service` answers for every other request: Nginx asks it on a server (`auth_request`), and `pnpm portal:persistent` asks it on a Mac. A page without a session goes to the sign-in and comes back after it; any other file is refused. When the program does not answer, everything answers 503 with `closed.html`, which tries again every five seconds.

The sign-in has two steps in one card:

1. **Email or login ID.** Capital letters and spaces do not matter. The last ID used in this browser is filled in.
2. **Picture and six-digit PIN.** The picture is a 5 by 5 pattern drawn from the login ID. The sixth digit signs in. Five wrong PINs lock that login for 15 minutes.

A session lasts 12 hours at most, and locks after 15 minutes without use. `session.js`, the first script of every page (Storybook, TypeDoc, the API reference and the catalogue included), reports scrolling, typing and clicking at most once a minute, and turns an idle page to the second step. The PIN then opens the page that was left, with the short opening. The lock button ends the session and returns to the first step. A new tab opens without asking while the session is open.

People are added with `pnpm portal:logins`; there is no profile or accounts page. Every login opens the whole portal. A login's role (developer, owner or CA) names the person in the [live CA questionnaire](/tooling/live-ca-questionnaire), and only a developer can download or import its answers.

The form is a native HTML form. The animation receives only the field, the input operation and the current length. It never receives characters of the PIN.

Each key changes only its own masked cell: a typed cell weaves in (170 ms) and a deleted one folds away (150 ms), and the field draws its caret right after the last cell. A short glint under the field marks where the character landed. Every key sends one thread out of the card's edge at that field's height; the thread and its head share one clock measured along the curve, and deleting pulls the newest thread back into the field.

A wrong PIN folds its cells away right to left, and the line under them says how many tries are left. A successful sign-in plays a four-second transition in five steps (at 0, 640, 1,600, 2,560 and 3,520 ms), shortened under reduced motion, and then opens the requested page. It ends on the portal's dark canvas. A head script in `docusaurus.config.ts` covers the next page from its first paint (`data-portal-arrival`, lifted after 3 s at the latest), and `PortalArrival` then opens it through a soft-edged iris. Sound is synthesized locally after the first interaction, and a mute control stays visible.

The Saha Textile seal (`static/img/saha-textile-seal.png`, with a 180 px copy for the tab icon) sits in a white disc in the navbar, the sign-in card, the reactor core and the arrival.

The command palette offers replay and lock actions, and the header has a lock button.

## Tool gateways

The four tool pages (Storybook, the TypeScript reference, the API reference and the database catalogue) use `ChildToolGateway`. Its scene follows the pointer with a 420 ms ease and eases back when the pointer leaves. The easing is written as `transition-*` longhands on `.gateway`, because the production CSS minifier drops a `transition` shorthand that names custom properties.

The launch button plays a six-second transition, then opens the tool. The transition opens out of the card that was clicked, runs the tool's four named steps, and settles onto the plain canvas for the last 260 ms. **Skip transition** opens the tool at once, and reduced motion skips the transition.

| Tool                 | Landing scene                                                                                                                                                                                                                                                                                                                       | Transition                                                                                                                                                                                           |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Storybook            | A theme core with component cards.                                                                                                                                                                                                                                                                                                  | Six parts (card, title, switch, bars, axis, menu) dock into the Insights "Best sellers" chart frame, four tokens (colour, type, space, depth) restyle it, and a miniature Storybook opens around it. |
| TypeScript reference | A type lattice.                                                                                                                                                                                                                                                                                                                     | The lattice resolves into a miniature reference: the package folders, the `InsightBreakdownRow` interface and its "On this page" list.                                                               |
| API reference        | Five nested rings around the OpenAPI core, played as a live loop. The request crosses the left halves in the order the API checks it (rate limit, CSRF token, session, permission, body); the answer crosses the right halves (core, JSON, request id, security headers, compression). Each step names its check on hover or focus. | The same horizon at full size: each check ticks as the request crosses its ring, the request stops at the centre, and the answer leaves through the response steps to 201 Created.                   |
| Database catalogue   | An observatory drawing (`ObservatoryArt`, shared with the transition); each star names its collection with its field and index counts.                                                                                                                                                                                              | The dome opens while the telescope tilts on the same clock, the beam reaches `orders`, twelve collections light up 120 ms apart, and a miniature catalogue shows the orders model.                   |

The collection counts in the catalogue scenes are fixed in the component. Update them when the models change.

## First Flight navigation

**Begin guided flight** adds the `firstFlight` and `step` query parameters and opens the first checkpoint. `PortalExperience` reads them on every route and mounts one guide:

1. The role and step resolve against compiled data.
2. The pathname must match the expected stop.
3. The target heading is located, focused and measured.
4. A highlight is positioned with direct style writes inside `requestAnimationFrame`.
5. Next and back open the next route, and exit removes the two parameters.

The guide restores any attributes it adds when you move on. An invalid role or step fails safely, and a valid step on the wrong route offers a way back.

Query parameters make the view shareable but are not a completion record. Device resume is an opt-in per role. Its stored record holds only the role id, the furthest stop id, a completion flag and an optional timestamp. Each read is checked against compiled ids, and invalid records are ignored with an option to reset. Without storage access, the guide runs for the session only.

The closing summary is an accessible modal that traps focus and supports Escape.

## Command verbs

The palette recognizes a command as the first word and switches from page search to a read-only action:

| Grammar            | Compiled target source                                          | Result                                                                                           |
| ------------------ | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `trace <journey>`  | Every `/business-flows/*` page and the Request Flight Simulator | Opens the best-matching journey or request trace.                                                |
| `gate <decision>`  | The decision gate data, with its open or resolved state         | Opens the Decision Gate Console with that validated gate selected through a deep-link parameter. |
| `status <surface>` | Every portal page                                               | Opens the matching surface and shows its `implemented`/`scaffolded`/`planned`/etc. state in ⌘K.  |

For example, `trace checkout`, `gate numbering` or `status api`. The chips below the input list the commands, and ordinary page search keeps working.

Commands only navigate. They cannot change a decision, call an API or modify the repository.

## Layering model

The background canvas, the scanlines and one uniform scrim are all `position: fixed; z-index: -1`, so they paint above the page background and below all content. Content surfaces (`main-wrapper`, sidebar, footer) are transparent, so the scrim dims the background once and it looks the same everywhere. Only the app bar keeps a glass fill.

The `.scrim` background alpha in `PortalExperience/styles.module.css` sets the strength. A lower value makes the background more vivid, and a higher value makes text easier to read. Dimming each surface separately would create visible edges.

Two CSS rules apply:

1. An element with `backdrop-filter` becomes the containing block for any `position: fixed` descendant. The glass `.navbar` therefore must not have fixed-positioned children, so the colour-mode toggle stays in normal flow at its right edge.
2. A `z-index: -1` fixed layer paints below its stacking root's in-flow boxes, including the `<body>` background. A solid `<body>` background would cover it. Keep the opaque base colour on `<html>` only, and leave `<body>` transparent (`custom.css`).

## Guarantees

- **No dependencies.** Everything is Canvas 2D, SVG, CSS and React 19.
- **Safe under server rendering.** The layer mounts through `<BrowserOnly>`, and the architecture reactor renders deterministic markup, so hydration matches.
- **Reduced motion.** Every animation stops or becomes static under `prefers-reduced-motion`, and script effects check the same media query.
- **Works without JavaScript.** Only script applies the scroll-reveal start state, so pages stay fully visible without it. Sections start at 40% opacity, 10 px low, and settle in 420 ms just before they scroll into view.

## NEXT-GEN-UI source convention

Mark non-obvious styling and interaction work with a `NEXT-GEN-UI` banner comment. State what it does, why, how, and its tuning values. Preserve these comments when you change the code, and add new effects to the code map above.
