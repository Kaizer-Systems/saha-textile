---
title: Developing the Release Console
description: How the Release Console's code is organised and how to change it; its four packages, running it for development, how a screen is built and where a new screen, vendor, alert rule or push kind goes, and the checks and browser tests that guard it.
status: implemented
audience: [frontend, backend]
last_verified: '2027-01-02'
search_keywords: release console develop packages angular nestjs contracts add a screen menu data icons loaders product screen registry vendor adapter kit blocks check:console e2e:console playwright ci console job tests
source_of_truth:
    - apps/release-console/package.json
    - apps/release-console/vite.config.ts
    - apps/release-console/playwright.config.ts
    - apps/release-console/e2e
    - apps/release-console/src/app/menu
    - apps/release-console/src/app/screens/screen-page.ts
    - apps/release-console/src/app/kit
    - apps/release-console/src/app/shared/icons.ts
    - apps/release-console/src/app/shared/loaders/loader-art.ts
    - apps/release-console/src/app/data/console-api.ts
    - apps/release-console-api/package.json
    - apps/release-console-api/src/app.module.ts
    - apps/release-console-api/src/products/registry.ts
    - apps/release-console-api/src/products/kit.ts
    - apps/release-console-api/src/store/console-store.ts
    - apps/release-console-api/src/vendors
    - apps/release-console-api/src/push/push-kinds.ts
    - apps/release-console-api/src/local/local-alerts.ts
    - apps/release-console-agent/package.json
    - packages/release-console-contracts/package.json
    - docker/release-console/Dockerfile
    - .github/workflows/ci.yml
    - package.json
---

# Developing the Release Console

This page is for a developer who changes the console itself. It maps the code, shows how to run it without Docker, and says where each kind of change goes. The console is in English only, and it is not part of the shop: the shop's apps never import it, and its API shares no code path with the shop's API.

## The packages

| Package                                   | Folder                               | What it is                                                                                |
| ----------------------------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------- |
| `@saha-textile/release-console`           | `apps/release-console`               | The app: Angular, client-only, built with Vite. Signals and TanStack Query hold its state |
| `@saha-textile/release-console-api`       | `apps/release-console-api`           | The API: NestJS on Fastify, with its own SQLite database through Node's `node:sqlite`     |
| `@saha-textile/release-console-agent`     | `apps/release-console-agent`         | The server agent: plain Node, `ws` and zod                                                |
| `@saha-textile/release-console-contracts` | `packages/release-console-contracts` | The zod schemas the app, the API and the agent share                                      |

Beside them:

| Folder                         | Holds                                                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------------------ |
| `scripts/release-console`      | The Mac helper (`runner.mjs`) and the scripts it runs, each with its test beside it              |
| `docker/release-console`       | The console's image, its Compose files for the Mac and the server, the tools server's first boot |
| `docker/release-console-agent` | The agent's image and Compose part                                                               |
| `scripts/deploy/layout`        | The deploy's layout code, which the API loads to plan a layout                                   |

### The contracts package

Every request body and every answer the app reads is parsed with a schema from the contracts package. A change to a shape is made there first, then in the API and the app.

The package exports three entry points: the whole package, `./push-message` and `./scaler`. The last two can be read from source (the `@saha-textile/source` export condition), so the service worker's build carries one schema instead of every contract.

### The app

| Folder under `src/app`                   | Holds                                                                                                                     |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `shell`                                  | The top bar, rail, phone tab bar, search palette and the phone's Ship cards                                               |
| `menu`                                   | The menu data, the repository menu built from it, and search                                                              |
| `pages`                                  | The sign-in and its movement, the console and project pages, the Add a project wizard, Connections, the repository editor |
| `screens`                                | One file or folder per repository screen; `screen-page.ts` chooses which to draw                                          |
| `kit`                                    | The pieces screens are built from: blocks, panels, dialogs, the honeycomb, rings, charts                                  |
| `shared`                                 | Icons, logos, loaders, a person's round picture, the PIN boxes, the confirm dialog, the branch picker, the hover names    |
| `data`                                   | The API client, the session, the open project and repository, the agents' stream, the version watch                       |
| `accounts`                               | Profile, the Accounts card and its dialogs, the page a joining code opens, the audit list                                 |
| `devices`, `push`, `pwa`, `console-move` | Devices and passkeys, push handling, installing, moving the console                                                       |

`data/console-api.ts` makes every call of the screens. When no answer comes it says so ("The console API did not answer.") and what to do next, never the browser's own words: a read and a sign-in are tried again, a change is looked up first, because it may have gone through.

`src/service-worker` holds the service worker and its push handlers. The app loads one stylesheet, `src/kit.css`, which brings in `fonts.css` and `loaders.css`.

### The API

`apps/release-console-api/src/app.module.ts` lists every controller and provider in one module. The session guard is global: a route is open only when it is marked `@Open()`.

| Folder under `src`                                     | Holds                                                                               |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `lock`, `devices`, `push`                              | The lock, sessions, the device check, cloud-change confirmation; passkeys; push     |
| `accounts`                                             | People, their photos, joining and reset codes, `reset-pin`                          |
| `projects`, `keys`, `store`                            | Projects and repositories, vendor reads, the key file, the database                 |
| `vendors`                                              | One adapter per vendor behind one shape per slot                                    |
| `products`                                             | The product screens: each screen's tabs and forms                                   |
| `families`                                             | The shared pieces of the screen families, and the console's own checks              |
| `app-files`, `health`, `common`                        | The app's own files, whether the console answers, and the reading of a request body |
| `local`, `local-stack`, `runner`                       | This Mac: figures, alerts, the request log, traces, the helper's client             |
| `agents`, `servers`, `layouts`, `balancing`, `scaling` | Servers: agents, create and destroy, layouts, traffic, scaling                      |
| `code`, `pulls`, `code-coverage`                       | The GitHub screens                                                                  |
| `server-mode`, `console-move`                          | Server mode and moving the console                                                  |
| `shop-ops`                                             | Calls to the shop API's operations address                                          |

## Run it for development

```bash
pnpm console
```

`pnpm console` runs the app (Vite, port 4400) and the API (port 4410) without Docker. The app finds its API at its own port plus 10. The development server serves no build fingerprint, so no reload banner shows; Vite reloads the page itself. The service worker is built in production builds only.

To see a change in the container, run `pnpm console:up` again: it rebuilds the image. The image holds the app and the API; the agent has an image of its own. `Dockerfile.dockerignore` beside the Dockerfile sends Docker the workspace files, the app, the API, the contracts, and the layout code with the lists it reads, never the shop's `node_modules`.

The API loads the layout code from this checkout on the Mac and from `/app/layout-code` in the image (`CONSOLE_LAYOUT_CODE`). Rebuild the image after a change under `scripts/deploy/layout/` or to `scripts/release-console/layout-screen.mjs`.

## How a screen is built

A repository screen has a key (`fleet`, `deploy`, `cfrules`), a label, and tabs. `ScreenPage` (`screens/screen-page.ts`) draws its title row and tabs, then its body in one of three ways:

| Body                 | When                                                                                          |
| -------------------- | --------------------------------------------------------------------------------------------- |
| Its own component    | The screen and tab are in `LIVE_TABS` and the template's `@switch` names the component        |
| A product screen     | The API lists the screen and tab in `GET /api/product-screens`; `rc-product` draws the answer |
| The described screen | Neither: `rc-planned-screen` shows the tab's caption                                          |

### The kit

Screens describe their content as blocks and let one renderer lay them out. `<rc-k-blocks>` (`kit/blocks.ts`) takes a list of blocks: figures, banners, and cards whose items are notes, key and value pairs, tables, lists, logs, fields, chips, histograms, honeycombs and charts. The same blocks become cards and rows on a phone.

Tones are the kit's status colours: `g` ok, `a` warning, `r` failed, `c` running, `v` violet and `m` muted.

Screens with their own drawing (the honeycomb, rings, picker cards, live lines) use the kit pieces beside the renderer: `hex.ts`, `area.ts`, `panel.ts` and `dialog.ts`.

On a phone, Fleet's pages are laid out 276 pixels wide and zoomed 1.41305 times.

### Days and times

Every day and time in the console is picked in its own field, `<rc-when-box>` (`shared/when-box.ts`), made of the console's calendar and time list (`shared/calendar.ts`, `shared/time-list.ts`). Nothing is typed into it, and no page uses the browser's date boxes. Its `kind` says what it takes:

| `kind`  | What is picked                                                                                  |
| ------- | ----------------------------------------------------------------------------------------------- |
| `day`   | One day                                                                                         |
| `days`  | A first and a last day; with `openEnd`, a first day alone                                       |
| `times` | A first and a last day, each with a time from a list of quarter hours, the last of them "24:00" |

`first` and `last` are the days it offers, both included, and `today` is India's today as the console's API says it (`ConsoleMode.today`), never the browser's. A product form gets the field with the type `times`.

What it gives is text in India's time: `2026-12-28`, or `2026-12-28T18:00`, with `T24:00` for the end of a day. `pickedRefused` (`packages/release-console-contracts/src/when-picked.ts`) says why a pick can't be taken. The field and the API ask it with the same limits, so the API refuses what the calendar greys, whoever sends it.

## Where a change goes

### A screen in the menu

1. Add the screen to `menu/console-menu.data.ts`: its key in a group's `items`, and its entry in `screens` with its label, tabs (`states`) and captions.
2. Give it an icon in `shared/icons.ts`. A test fails until every menu screen, page, tab and group has one.
3. Give it a loader in `shared/loaders/loader-art.ts`, which lists which screen shows which drawing.
4. Give it a body: a product screen in the API (below), or a component named in `LIVE_TABS` and in `ScreenPage`'s `@switch`.

A screen of the repository's own menus is also listed in `menus` of the repository's `.release-console.json`.

### A product screen

A product screen is one object in `apps/release-console-api/src/products`, registered by its screen key in `PRODUCT_SCREENS` (`registry.ts`).

| Field           | Meaning                                                                                        |
| --------------- | ---------------------------------------------------------------------------------------------- |
| `vendor`        | `digitalocean`, `cloudflare`, `github`, `local`, or `shop` (the shop API's operations address) |
| `byEnvironment` | The screen is about the environment the switch is on                                           |
| `refreshMs`     | The open tab reads again this often                                                            |
| `tabs`          | Tab key → a function that answers the tab: a view, a chart or a form                           |
| `forms`         | Form key → how the form is read and how it is sent                                             |

A tab function receives a context with the read key, a function for the change key (asked for only by a form that changes something), the repository, the open product's `id`, the time range, the helper, the shop's operations address and the audit. A form's send answers a message and, where the vendor works on, the steps the console follows until it is finished.

Vendors answer in UTC. A tab writes a time with the kit's `when` and takes a day from its `india`, which move the moment to India's time first; a day alone stays as it is. Everywhere else, in the app and in the API, a day or an hour comes from the contracts' `india-time.ts` (`indiaDay`, `indiaClock`, `indiaWords`), never from the computer's own clock. Names a machine makes (a release folder, a snapshot, an activity file) hold UTC.

Reads go through the kit's cache (20 seconds per key). A form that changes something forgets the key's cached reads. Anything the API keeps for a while in memory is kept in `KeptAnswers` (`src/kept-answers.ts`) with a most number: every new answer lets go of those past their time and of the oldest beyond that number, so the memory never grows with the number of looks.

### A vendor

Each vendor is an adapter in `apps/release-console-api/src/vendors` behind one shape per slot: `SourceCodeAdapter`, `CloudAdapter` and `EdgeAdapter`. The contracts package names the vendors and says which have screens (`vendorScreens`). A vendor without screens can be chosen in the wizard and shows **Screens later**.

### An alert rule or a push kind

- **A rule for this computer** goes in `local/local-alerts.ts`: its entry in `RULES` (label, what it watches, when it fires), how many 5-second checks it needs, and its finding.
- **A rule for servers** goes in `agents/fleet-rules.ts`, judged from a frame.
- **A push kind** goes in `push/push-kinds.ts` with its level and words. The Devices and alerts panel lists exactly that file, and each rule names its kind there by colour.

### A route

Add the route to a controller, parse its body with a contracts schema, and decide who may call it:

- reading: nothing to add, the session guard applies;
- a change beyond the console: take `pin` in the body and call the lock's `confirm` with the session, so the PIN of the person asking is checked and counted;
- a change to servers, DNS, Cloudflare or a secret: also mark it `@CloudChange()`, so the console on its own server previews it and waits 5 seconds;
- a route that answers before unlocking: mark it `@Open()`.

### A save

Everything one press or one timed round saves is one step, its audit line included. The API has one database, one SQLite file, and its helper is the store's `step` (`store/console-store.ts`):

```ts
this.store.step(() => {
	this.devices.setPush(device.id, subscription, mode);
	this.store.audit(null, 'push-on', `Push turned on for ${device.name}`);
});
```

- A step can't wait for anything: TypeScript refuses a function that answers a promise. Ask GitHub, a vendor or a server before it, and read again in the step what the step decides on, because somebody else may have saved meanwhile.
- Check the PIN before the step. `confirm` refuses to run in one, so that a wrong try is counted even when nothing else is saved.
- Change what the API keeps in memory, and send a push, after the step.
- Send a whole record or list back with the copy the form was opened with (`was`). The API refuses it when somebody else has changed the record since, and changes nothing when the same save comes again. Something that is only added, such as a key for a slot, is sent alone and added to what is there.
- Turn the form's button off until the answer is there.
- Make a part's own tables with `store.tables(part, make)`, which makes them once, as one step.
- Something asked of a vendor can't be undone with a step. Write its audit line at once, and where more is to follow, save what is to follow before asking.

`pnpm check:saves-whole` follows every way through the API and fails where one saves twice outside a step. A place where a stop loses nothing stands in `scripts/console-saves-not-whole.json` with its reason; see [What is saved in one step](/maintenance/overview#what-is-saved-in-one-step). In a test, `rowsOf` (`store/whole.fixture.ts`) stops a press before each row it saves and checks that nothing of it stays.

### A job for the Mac helper

The helper runs a fixed list of commands (`commandFor` in `scripts/release-console/runner.mjs`). A job is added there and to `localActionSchema` in the contracts package. The helper never runs a typed command.

## Checks

| Command                    | What it runs                                                         |
| -------------------------- | -------------------------------------------------------------------- |
| `pnpm check:console`       | Lint, types, tests and build of the four console packages            |
| `pnpm e2e:console`         | The console's browser tests                                          |
| `pnpm e2e:console:loaders` | Every screen's loader in every state. Slow, so it is its own command |

### CI

Two jobs cover the console, and the shop's lint, type check and builds leave it out. **Release Console tests** runs its tests at 100% coverage when the code of its area changed, as every test area does. **Release Console (only when it or shared setup changes)** runs `pnpm check:console` only when a change touches `apps/release-console/`, `apps/release-console-api/`, `apps/release-console-agent/`, `packages/release-console-contracts/`, `.release-console.json`, or shared setup files: the lock file, `pnpm-workspace.yaml`, the root `package.json`, `turbo.json`, `tsconfig.base.json`, `eslint.config.mjs` or the CI file.

### Browser tests

`pnpm e2e:console` runs from the repository root. It starts the console's API and app on ports 4412 and 4402 with an empty data folder, figure collection off and no Mac helper. What a vendor, the helper or an agent would answer is given by the test. On a desktop and a phone screen it checks, among others:

- signing in: an unknown ID, the PIN typed into the boxes, a wrong PIN refused, **Lock now**, and a session that ends in the middle of the work and comes back at the picture and PIN;
- accounts: a second person added with a code, named in Audit and removed, and a photo on Profile;
- the Add a project wizard;
- key states on Connections;
- Live deploy: without the helper, a server deploy with blank values, and the two steps on the console's own server;
- the alert rules, an alert acknowledged, and what happened to it on each device;
- Create droplet, from its plans to the steps that follow, and a DigitalOcean product screen's form;
- Code, Pull requests and Coverage;
- Fleet, the Live map, Live logs, a restart on this Mac and on a server, and pinning an agent's key;
- Layout, a data move and its undo, Load balancing, Scaling and Server rotation;
- secrets, rotation, traces and the tracing switch;
- Job queues, Messages, Client versions and Search engines;
- moving the console, another device joining by its code, and what is **On the Mac only**.

### Unit tests

Each package runs Vitest. The API's tests point `CONSOLE_DATA_DIR` and `CONSOLE_KEYS_FILE` at temporary files, so they never touch real data and never use a real token. The helper's scripts keep their tests beside them (`*.test.mjs`).

A test checks that every `pnpm` command the screens' fix-it steps name (`screens/trouble.ts`) exists in the root `package.json`.

## Related pages

- [Levels, menus and screen layout](./navigation-and-screens.md)
- [Console API and settings](./api-and-settings.md)
- [Cloud, edge and governance screens](./cloud-and-edge-screens.md)
- [Release Console overview](../release-console.md)
