---
title: Levels, menus and screen layout
description: The console's three levels and their addresses, the top bar, rail, search and environment switch, the phone and tablet layouts, environment tags and labels, Attention, loading, and the rules every screen follows.
status: implemented
audience: [operator, frontend]
last_verified: '2026-12-26'
search_keywords: release console levels console project repository rail top bar search command k environment switch phone tablet layout tab bar environment tags labels attention loader boot sequence plan lock screens later kit blocks hover names
source_of_truth:
    - apps/release-console/src/app/app.routes.ts
    - apps/release-console/src/app/shell
    - apps/release-console/src/app/menu
    - apps/release-console/src/app/screens/screen-page.ts
    - apps/release-console/src/app/screens/planned-screen.ts
    - apps/release-console/src/app/kit
    - apps/release-console/src/app/shared
    - apps/release-console/src/kit.css
    - packages/release-console-contracts/src/env-labels.ts
    - apps/release-console-api/src/products/env-tags.ts
---

# Levels, menus and screen layout

The Release Console is organised in three levels: the console, a project and a repository. This page describes how to move between them, how the layout follows the window's width, and the behaviour every screen shares. The list of screens is on the [Release Console overview](../release-console.md#map-of-the-screens).

## The three levels

| Level      | Address                       | Menus                                                                                                                                             |
| ---------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Console    | `/console/…`                  | All projects (grouped by workspace), Add a project, Attention, Audit (every project), Devices and alerts, Profile, Console settings               |
| Project    | `/p/:project/…`               | Overview, Repositories, Environments, Attention, Audit, Project settings (Connections, Repositories, Environments, Project menus, Remove project) |
| Repository | `/p/:project/r/:repo/:screen` | Overview, the repository's own menus, Ship, Watch, Run, one group per cloud platform, edge platform and secrets manager, Governance               |

Two addresses sit outside the levels: `/lock`, the sign-in, and `/join`, where another device or a new person joins. Every other address needs an unlocked session.

A repository's menu is built from the repository itself. Its own menus come from its `.release-console.json`. Each cloud slot adds a **Cloud · vendor** group, each edge slot an **Edge · vendor** group, and each secrets manager a **Secrets · vendor** group. A vendor without screens gets one **Screens later** entry ([Projects and repositories](./projects-and-repositories.md#vendors-with-screens)).

## The desktop layout

### The top bar

From the left: the **RC** mark, the **Project** and **Repo** picks, one environment switch (Local, Staging, Production), the search box (⌘K), the Attention bell and your own name and picture, which open a menu (Profile, Lock now, Console settings).

- The picks name the open project and repository. On the console's and the project's own pages they name the project and repository the rail opens: the open project's first repository, else the first project's.
- The Repo pick lists **Project overview** first.

### The rail

The rail on the left holds Overview, Ship, Watch, Run, Cloud, Edge, Shop, Govern and Settings.

- Corner badges show how many screens Ship and Run hold and, in red on Watch, how many things need the operator.
- A group's cell opens the palette with that group's screens under their full names.
- **Shop** opens the repository's own menus. A secrets group has no cell of its own: its screen is Run › Controls › Secrets.
- **Settings** inside a repository opens Console settings.

### The environment switch

The switch works only on pages about one environment: Ship › Release (Live deploy, Release steps, What changed, Release impact, Approvals, Rollback), Run, Watch, Shop and Secrets.

On every other page it is dimmed and does nothing: the overviews, the console and project pages, Ship › Code, Ship › Plan and Packages, DigitalOcean, Cloudflare and Governance. Those pages label each resource with its environment instead ([Environment tags and labels](#environment-tags-and-labels)).

**Live deploy** has no tab row. Its tabs are the environments, so the environment switch picks one.

### Search

Search (⌘K) is on at every level. It finds only what that level can open; it never looks across projects or into another repository.

In a repository, typing two letters or more offers actions before the screens: **Restart** a container on its server, its **Logs** with errors only, and **Open** its page ([Fleet](./fleet.md#search-actions)).

## Layout by window width

| Width                | Layout                                                                                                                                                                                                                                                                                                                                       |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Narrower than 768 px | The phone layout, the same as the installed app. There is no top bar: the top line holds a back link to the open group (on Home, the project pick) and search. Below it come the screen's large title, the environment switch (only on pages about one environment), the screen's tabs as chips and the screen. A tab bar sits at the bottom |
| 768 px to 1,023 px   | The tablet split view (an iPad or Android tablet held upright, a phone on its side, any window that size): a 300 px list on the left and the screen on the right. The list holds the picker and search, the open tab's menu with the open screen lit, and the tab bar. The screen is drawn as on the phone. ⌘K works as on the desktop       |
| From 1,024 px        | The desktop layout. As the window narrows, the top bar's search box and picks give up width first                                                                                                                                                                                                                                            |

On the tablet's Fleet, a server's containers are the list (name, server, memory, live line, the open one ringed) under the environment switch, and a container opens on the right with memory and CPU side by side and its live log.

### Tabs

A desktop screen shows at most seven tabs in its title row: six, or five and the open one, then **+N more**, which lists the rest. The phone shows three tab chips around the open one, then **+N**.

### The phone's tab bar

The tab bar holds Home, Ship, Watch, Run and More. More lists every other group.

| Tab       | Opens                                                                                                                                                                                                  |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Home**  | The Overview                                                                                                                                                                                           |
| **Ship**  | The Ship page: a deploy waiting for approval, each deploy under way with its progress, and **Roll back production** ([Releases](./releases.md#the-phones-ship-page)). The list of Ship screens follows |
| **Watch** | Alerts. Tapped again on that page, it opens the list of Watch screens                                                                                                                                  |
| **Run**   | Fleet. Tapped again on that page, it opens the list of Run screens                                                                                                                                     |
| **More**  | Every other group. **More › Settings** opens Console settings                                                                                                                                          |

## Environment tags and labels

### Tags

A droplet, managed database, Spaces bucket, Kubernetes cluster or App Platform app can be tagged with one of the repository's environments. The choices come from the repository, so every environment it has appears by itself.

- When a server create finishes, a box asks which environment the server is for, preset to the create's own environment. **Cancel** leaves it untagged.
- Later, the Environment column on DigitalOcean › Droplets › Droplets opens the same box.
- The Managed databases, Kubernetes, App Platform and Spaces screens have a **Tag environment** tab.
- Each change needs the device check.

Tags are kept in the console's database per project and repository, keyed by resource (for example `do:droplet:<id>` → `staging`). Destroying a resource from the console removes its tag. A resource deleted on the vendor's own page loses its tag the next time the console reads its whole list.

| Method | Path                                 | What it does                                                      |
| ------ | ------------------------------------ | ----------------------------------------------------------------- |
| GET    | `/api/projects/:p/repos/:r/env-tags` | The repository's tags                                             |
| PUT    | `/api/projects/:p/repos/:r/env-tags` | Sets one: the key, an environment or `null`, and the device check |

### Labels

Other rows get an **Environment** column worked out from what the console knows (`packages/release-console-contracts/src/env-labels.ts`, shared by the API and the app):

| Rule                    | Applies to                                                                                                                                                                                                               | How                                                                                                                                                                                                |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Attached to servers** | Volumes, snapshots, DigitalOcean backups, Cloud Firewalls, reserved IPs and load balancers                                                                                                                               | They follow the tags of the droplets they are attached to                                                                                                                                          |
| **By domain**           | Cloudflare DNS records (A, AAAA and CNAME only; mail and text records belong to no environment), tunnels, Access applications, Workers routes, edge and origin certificates, custom hostnames and the hosts inside rules | An exact domain wins, then a server's SSH host (`ssh-<environment>.<zone>`), then the longest domain the host sits under. A wildcard such as `*.sahatextile.com` covers every environment under it |
| **By branch**           | Pull requests and workflow runs                                                                                                                                                                                          | Pull requests by their target branch, runs by their branch. An environment with no branch of its own deploys from the repository's default branch                                                  |
| **Release calendar**    | Freezes and days                                                                                                                                                                                                         | Each freeze holds one environment or every one, and each day lists its releases by environment from GitHub's deployments                                                                           |
| **Governance**          | Audit, Domains, Costs                                                                                                                                                                                                    | Audit labels an entry that names exactly one environment, Domains labels each edge certificate, and Costs adds **Servers by environment**, the monthly list price of each environment's droplets   |

A row that matches several environments says `mixed:` and names them. One that matches none shows `—`.

## Attention

Attention lists what needs action:

- keys that are expiring (14 days or less), expired or failed;
- vendor slots with no key;
- the latest run of a workflow on `main`, `staging` or `dev` that failed;
- runs waiting for approval;
- for a project with an environment on this computer, the firing alerts;
- a server's deploy token within 30 days of its end, and old keys to remove 30 days after a rotation;
- a setting saved in an environment's shop that its release cannot read: the order settings by name, or the document number formats. The console asks each environment that has an operations key; one that does not answer adds no row.

The console level shows only project names and counts. `GET /api/attention` answers the counts and `GET /api/projects/:id/attention` one project's items.

## Kinds of screen

A screen's tab is drawn in one of three ways.

| Kind               | What it is                                                                                                                                                                                                                              |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Its own screen     | A component written for the screen: Fleet, Live deploy, Layout, Code, Pull requests, Coverage, Secrets and others                                                                                                                       |
| A product screen   | Drawn by one engine from the console API. A tab's answer is a view (tiles, facts, tables, notes, links and buttons), a chart, a form, or the changes being followed ([Cloud, edge and governance screens](./cloud-and-edge-screens.md)) |
| A described screen | A tab without a read of its own shows a description of its subject                                                                                                                                                                      |

Eight screens carry an "appears when built" chip by their title, and search marks them "later": Rehearsal, Load test, Shopper experience, Service goals, Cache and CDN, Drift, Payments and Privacy requests.

### What a vendor read answers

Each vendor read answers in one of three ways: data, **not connected** (with a button to Connections), or an error with the vendor's reason.

### Red, yellow and plan locks

- **Red** means not possible from the console. The item is disabled.
- **Yellow** means partly possible.
- **A plan lock** keeps its own badge and unlocks after an upgrade. A tab or screen that needs a paid plan or add-on (Load Balancing, Web3 gateways, Logpush, managed WAF rulesets, Markdown for Agents, Images or Stream) carries a badge naming it. The console reads the domain's plan and the account's subscriptions from Cloudflare every five minutes and drops the badge as soon as Cloudflare says the feature is on. Settings follow Cloudflare's own `editable` answer, so a Pro setting opens the moment the plan has it.

Red and yellow stay only for what the API or the token cannot do.

### When something fails

Wherever something fails, the screen shows the steps to fix it: the Mac helper silent, Docker down, the stack not answering, a database login refused, certificates missing, a port taken, a run already going, the checks stage refused under dev servers, a failed run (matched from its last lines), Infisical signed out, a full disk, a key to replace, and errors rising. The steps live in `apps/release-console/src/app/screens/trouble.ts`. A test checks that every `pnpm` command they name exists.

## Loading

- **A screen's first read** covers the content area with its own loader, one of 29 drawings picked by the screen's place in the menu (`apps/release-console/src/app/shared/loaders/loader-art.ts` lists which screen shows which). It says who is being read and what, counts real seconds, turns amber after 8 seconds and offers **Keep waiting** after 10.
- **Every page** shows its loader at once when it opens and keeps it on screen for at least one second, longer while its reads last, even a page that reads nothing.
- **A read that starts later** on an open page (another tab's first read) shows the loader after 150 ms.
- **A read with data already on screen** never covers it: a light runs along the top of the content and the **Refreshing…** chip shows.
- **Opening the console** after signing in, or reloading it, shows the Boot sequence over the whole window for at least a second. It then hands over to the page's own loader.
- **Reduced motion** stills every drawing.

## Rules every screen shares

| Rule             | Detail                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One stylesheet   | Every style comes from `apps/release-console/src/kit.css`, the console's design kit for the desktop and the phone. It is the only stylesheet the console loads                                                                                                                                                                                                                        |
| One renderer     | `<rc-k-blocks>` (`src/app/kit/blocks.ts`) lays a screen's content out: figures four across, banners as icon cards, each panel as a card with its heading, small cards paired two to a row, a card with a table or more than five pieces alone, and an empty panel as the empty state with one button. On a phone the same content becomes cards, lists of rows and full-width buttons |
| Spacing          | The page keeps 16 px between its pieces                                                                                                                                                                                                                                                                                                                                               |
| Long tables      | A table shows its first 10 rows (5 in the phone's list) and a **+ N more** line that opens the rest. A table whose chosen row is further down opens whole                                                                                                                                                                                                                             |
| The title row    | It repeats one of the screen's buttons: its first main button, or the first that starts something (create, add, start, run, open, check and similar). Every other button stays in its card's button row                                                                                                                                                                               |
| The title's pick | A screen about one item (a droplet, a run, a month) names it with a pick by the title, as the top bar names the project. Pressing it lists the others                                                                                                                                                                                                                                 |
| Time ranges      | A Monitor tab's time range rides as chips on its first chart, and the span it covers is the title's small line                                                                                                                                                                                                                                                                        |
| Scrolling        | A box that scrolls inside the page (a file tree, code, a description) hands the scroll to the page at its end. Floating dropdown lists keep theirs, so the page does not move under an open list                                                                                                                                                                                      |
| Hover names      | Every `data-tip` name is drawn in one box above the page (`shared/tip-layer.ts`): under its element, above it when there is no room below, beside a menu item, never past the window's edges, and never cut by a button's shape or a scrolling box. It shows for the keyboard as well as the pointer, follows a change of name ("Copy" → "Copied") and goes with Escape               |
| Clickable rows   | A table or list row that opens something shows the pointer and a faint cyan wash on hover and keyboard focus. The open one stays lit                                                                                                                                                                                                                                                  |
| File trees       | Every file tree shows a folder or file icon before each name. Folders keep their ▸                                                                                                                                                                                                                                                                                                    |
| Times            | Every day and hour is India's, on any computer or phone, in the live logs too. A server keeps UTC: a table that shows a server's own lines heads its time **When (India)**. A maintenance or backup window that DigitalOcean counts in UTC says UTC                                                                                                                                   |
| Empty figures    | A figure nothing measured is "—", never 0                                                                                                                                                                                                                                                                                                                                             |

### Icons and logos

- Every menu, screen, menu group, page title, tab, panel and search result has an icon. The icons live in `apps/release-console/src/app/shared/icons.ts`; every screen needs an entry there, and a test fails until it has one.
- Cloud, edge and secrets groups, the repository switcher, Connections and the project tables show the provider's logo.
- Environment tabs show a laptop for this computer, a flask for staging and a globe for production.
- This Mac's screens show the product each container runs: Node, Angular, NestJS, MongoDB, Redis, Meilisearch, Nginx or Docker.
- Icons are drawn in the colour of their text, so they dim, light and change colour with their item.
- The browser loads every icon and logo from Iconify (`api.iconify.design`); Infisical's and Doppler's logos come from its `selfhst` set. The console fetches every icon once while the sign-in shows. No logo is kept in the repository, and without a network the provider's name shows on its own.

## Related pages

- [Release Console overview](../release-console.md)
- [Developing the console](./developing-the-console.md)
- [Cloud, edge and governance screens](./cloud-and-edge-screens.md)
