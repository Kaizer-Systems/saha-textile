# AGENTS.md — Saha Textile

> Project constitution for AI coding agents (Cursor / Opus). This file is always in context. **Read it fully before acting.** Detailed blueprints live in `project-context/`; read the relevant section there before building each area.

## 1. What this is

- A full custom rebuild of **sahatextile.com** (Kolkata saree/textile retailer) off WooCommerce. The old site held only test products; the real catalogue will be large, so never size anything on today's count.
- **Three product apps + a docs portal in one monorepo:** storefront (public Angular PWA), admin panel (Angular), API (NestJS), and a private developer portal (Docusaurus).
- **Scope discipline:** boutique e-commerce. Do **not** build Amazon/Flipkart-scale complexity (no marketplace, multi-vendor, warehouse mgmt, recommendation ML). Favour clean, maintainable, secure.

## 2. Stack (pinned — never silently upgrade a major)

- Monorepo: **pnpm 12.15.0** workspaces + **Turborepo** (pnpm only — no npm/yarn).
- Storefront: **Angular 22 + AnalogJS** (SSR/SSG, file-based routing under `apps/storefront/src/app/pages`). PWA (offline catalogue + offline cart) via **`vite-plugin-pwa` / Workbox**.
- Admin: **Angular 22** (Fastkart-style UI).
- API: **NestJS 12 on Fastify 5** (`@nestjs/platform-fastify`).
- UI/styling: **Bootstrap 5 + ng-bootstrap + SCSS**. **Fastkart** (Angular) is a UI/behaviour **reference only — never fork it.** Forms: Angular reactive/signal forms. Charts: **Apache ECharts 6.1** for the Insights area and every new chart, through our own `ins-chart` frame (owner, 2026-11-29, Business Insights brief Q1); ApexCharts stays on the home Dashboard until the end-of-project clean-up.
- Client state: **NgRx hybrid** — `@ngrx/signals` (SignalStore) for feature/UI state + classic `@ngrx/store`/`effects`/`entity` where heavy client mutation warrants it (e.g. cart). Server state/data: **TanStack Angular Query**.
- DB: **self-hosted Docker MongoDB 9.0.4** (single-node replica set for multi-document transactions) — **not Atlas**. Same Docker profile locally and in prod for parity. Media: **DigitalOcean Spaces** (S3-compatible, SGP).
- Search: **self-hosted Meilisearch behind `SearchPort`** (Mongo is source of truth; Meili is a derived, rebuildable index). Do **not** use Mongo regex/`$text` for storefront typeahead.
- i18n: **Transloco** — runtime **en↔bn** (English and Bengali). Bengali replaced French on 2026-11-08 (owner decision round "Bengali replaces French"); French is gone, never re-add `fr`. Two live locales keep the multi-language seams exercised. Add keys to BOTH `en.json` and `bn.json`; Bengali follows the glossary and rules in that round (Bangla Akademi spelling, English digits, English-letter names and delivery details). Enforced by `pnpm check:i18n-parity`. Validation: **zod** at every boundary.
- Payments: **`PaymentGatewayPort`** — INR online gateway slot + PayPal for foreign; **no COD** at launch. Ops preference for the INR adapter is CCAvenue now / Razorpay later; **swap = adapter + DI only** (core/UI never vendor-specific). FX: **ExchangeRate-API** (daily cron, rates persisted) + PayPal gross-up for non-INR. Shipping: **Shiprocket** (domestic + international) behind `ShippingPort`. Notifications: **MSG91** (SMS/WhatsApp/Email) behind `NotificationPort` with split transactional/marketing kill-switches.
- Tooling: **angular-eslint** + ESLint flat config, Prettier (tabs/4), **Vitest** (unit) + Playwright (e2e).
- Node: pin via `.nvmrc` (**24.22.3**; root engines require Node ≥24).
- Use **Context7** (MCP) for version-correct docs of any library — always pin the version in the query.

## 3. Architecture — non-negotiable: hexagonal / ports & adapters

- **`packages/core-domain` depends on NOTHING external.** It holds entities, value objects, use-cases, and **PORT interfaces**: repositories (`CatalogRepository`, `OrderRepository`, `CartRepository`, `CustomerRepository`, `AdminUserRepository`, `CurrencyRepository`, `PromotionRepository`) plus `StoragePort`, `PaymentGatewayPort`, `ShippingPort`, `FxRatePort`, `SearchPort`, `AuthPort`, `NotificationPort` (MSG91), **`YouTubePort`** (channel-feed discovery), and **`VideoTranscodePort`** (HLS encode; ffmpeg worker via BullMQ at the edge — see owner-decisions-log 2026-07-18 video pipeline).
- **Adapters** implement ports at the edges (`adapters-db-mongo`, `adapters-notifications-msg91`, `adapters-storage-spaces`, `adapters-payments`, `adapters-shipping`, `adapters-fx`, `adapters-search`, `adapters-auth`, plus YouTube / video-transcode adapters as built). Wire them to ports via **NestJS DI** at composition time in the API. The Angular apps never touch adapters — they consume the API over HTTP.
- **Dependency rule:** all imports point inward. Core never imports an adapter.
- **Swappability test:** replacing MongoDB with PostgreSQL must touch only a new db adapter + one DI binding — never core, use-cases, or UI. If a task forces edits across layers to swap an edge concern, the layering is wrong: **stop and flag it.**
- Adapters map persistence shapes ↔ domain entities (DTOs). **Never leak Mongoose docs / SQL rows into core.**
- **`packages/contracts`** (zod schemas) is the single source of truth for API request/response shapes, shared by all apps.
- **Canonical product price is ALWAYS INR.** All other currencies are derived at request time in the backend (conversion + PayPal gross-up; see KB §multi-currency). Never store per-currency prices.

## 4. Repo layout

```
apps/        storefront (Angular + AnalogJS PWA) · admin (Angular) ·
             api (NestJS + Fastify) · developer-portal (Docusaurus)
packages/    core-domain · contracts · config · ui ·
             adapters-db-mongo · adapters-notifications-msg91 · adapters-storage-spaces · adapters-payments ·
             adapters-shipping · adapters-fx · adapters-search · adapters-auth
vendor/      Fastkart (Angular storefront + admin reference — UI/behaviour only, never forked)
docs/        developer-portal content, including engineering-live-context/ (canonical live KB)
project-context/   nextjs-context/ (superseded — ignore)
.cursor/  .vscode/  .github/workflows/
```

## 5. Coding standards

- **TypeScript strict.** No `any` (use `unknown` + narrowing). No unjustified non-null `!`.
- **Validate all external input with zod** at every boundary (API DTOs, env, webhooks, search params).
- Prettier (tabs/4 — see `.prettierrc`) + ESLint flat config. Format/lint before every commit.
- **Conventional Commits** (`feat:`, `fix:`, `chore:`, `docs:`, `refactor:`, `test:`, `ci:`).
- **No AI attribution in commits or pull requests (owner lock 2026-11-23).** Commit messages and pull request descriptions never name an AI tool, model or chat: no `Co-Authored-By` lines for Claude, Codex, Cursor or any assistant, no "Generated with …" footers, no "the X chat" wording. This overrides any tool's default attribution. The whole history was cleaned of it on 2026-11-23 (owner-decisions-log.mdx).
- Small, focused modules. Co-locate tests. Cover use-cases and adapters.
- **Every change keeps its own code at 100% coverage (owner lock 2026-11-23).** Whatever you add or change in a
  measured workspace ships with tests that cover it fully: statements, branches, functions and lines. Before each
  commit, run `pnpm coverage -- <workspace>` for every workspace you touched; none of the files you changed may
  appear in its list of files with missed lines. Never exclude files or add `istanbul`/`v8`/`c8 ignore` comments
  to get there: a branch that can never run is restructured, not hidden. CI (`pnpm coverage`, job **Tests at 100%
  coverage**) fails any workspace below `COVERAGE_FLOOR` in `scripts/coverage.mjs`, or with failing tests. The
  floor is **100** again since 2026-12-06 (owner: "raise the coverage floor back to 100"; it was 10 from 24 Nov
  so staging could be deployed while the backlog was tested), so one missed line anywhere fails the workspace;
  only the owner changes it.
- **No secrets in code, logs, or the browser bundle.** Secrets live in server-side runtime env only; the Angular apps get non-secret config at runtime (not build-time inlining).
- **No law values, rates, States or legal dates in code (owner lock 2026-12-12).** Owner: "this should not be done at
  all. no hard coding like that. fix it appropriately immediately and to never repeat such a mistake." Every legal
  value — time limits (s.16(4)'s 30 November, rule 37's 180 days, rule 114A's month, credit-note limits), tax rates and
  rate lists, HSN lists, thresholds and slabs, due days, count windows — lives in **dated rule data** (the tax rule sets
  RS-LIMITS / RS-TDS / HSN rate bands, payroll rule versions, or a new rule set of the same shape), each entry with its
  own law-effective from/to dates and source, looked up by the **document's own date** (never the publish date or
  today), so rules for the same thing can co-exist with different boundary dates and a past year still open for
  correction keeps its own rules. A State is never a constant: it comes from the GST registration, location or
  employee. Company-type differences go through `kindEffects` / kind-tagged templates, never `if (kind === …)` in a
  service. The admin never keeps its own copy of a rate or rule list. A law change must be a data change.
  `pnpm check:law-values` (in `pnpm lint`) fails on a new State code, ISO date, rate or money-limit literal in shipping
  source; today's known cases sit in `scripts/law-values-allowlist.json`, each with its reason or the builder moving it.
- **Every copied value says how it follows its source (owner, 2026-12-19, brief "Refunds, fees and draft entries" C3).**
  Any new value copied into another collection or document (a name, address, amount, search word, balance, index
  entry) says, in a code comment where the copy is written and in its commit or PR text, how it follows a change to its
  source: in the **same transaction**, by a **queued refresh** (the search change queue, a job), or **kept as issued on
  purpose** (a posted document keeps the name, GSTIN and address of its day). A copy with none of the three is a bug.
  Reviewers check it on every change.
- **Right with any number of copies, on any number of servers (owner, 2026-12-14, droplet brief round 3 §5 and R3-F).**
  Every part runs as 1, 2 or N copies, so new code never assumes it is the only one running:
    - a timed job goes through the lease registry (`apps/api/src/infra/cluster`), never its own `setInterval`;
    - whatever sends, posts, charges, refunds or imports first claims the item or carries a key, so a second run does nothing;
    - each "once per" rule is a unique index listed in `packages/adapters-db-mongo/src/once-per.ts`;
    - start-up work is registered with how it is `safeTwice`;
    - memory a copy changes and keeps is a cache that hears about changes, or something that never changes;
    - request limits are counted in one shared place;
    - nothing is kept on a server's own disk, and every part is reached by a configured name, never a fixed address.

    `pnpm check:single-copy` (in `pnpm lint` and CI) refuses anything else. An exception goes in
    `scripts/single-copy-allowlist.json` with its reason and who accepted it. The rules, the race-test helper and the
    two-copies test run are in `docs/maintenance/any-number-of-copies.md`.

- **Every save is saved whole, once, and never over somebody else's (developer, 2026-12-31).** "make sure every such
  operation in our whole codebase is like that so that consistency is maintained and duplicacy or reverts are done cleanly
  even in data that has propagated to other collections". It holds for every new or changed request, form, job, import,
  command and release step, whoever writes it:
    - **Whole.** Everything one press saves is one step (`withTransaction`; a setting and its log line: `SettingsLog.step`):
      the record, other records, copies in other collections, the edit-log line, the request to refresh the search. Hand
      the step's context to every store call, read in the step what the step decides on, and never use `Promise.all` in it.
    - **Another system is never called inside a step.** A payment, refund, file or portal call is claimed first and carries
      a key. A message to a customer or a job is a row written in the step (`WaitingMessages.keep`, a queued job) and sent
      after it, so a server that stops in between loses nothing and sends nothing twice.
    - **Once.** Save pressed twice, or again after a lost answer, adds one record. A route that adds carries `@AddsOnce` and
      its service adds inside `addingOnce` (`docs/backend/adds-once.md`; they and `check:adds-once` come with `work/save-once`). Where a unique
      index or a key of its own already guards it, `scripts/adds-once.json` names the route and says so.
    - **Never over somebody else's.** A save of what somebody read before carries that copy's revision, and an older one is
      refused in plain words. A counted value (stock, balance, usage) is changed by a guarded `$inc` or in a step that
      also writes the row it decided on, never read, worked out and written back.
    - **Undone as cleanly.** An undo, reversal, cancel or delete takes back in one step everything the save wrote, copies
      included, and a second one does nothing.
    - **On the form.** The button is off while it saves. A refusal or a lost answer keeps what was typed and says in plain
      words, in English and Bengali, what to do. "Saved" is shown only after the API has said so.
    - **Proved, not assumed.** A new save has a replica-set test (`apps/api/test/*-replica-set.test.ts`) that sends it twice
      at the same moment, stops it between its writes, and changes the record beside it.

    Enforced in `pnpm lint` and CI by `check:steps-read-inside`, `check:saves-whole`, `check:adds-once` and
    `check:single-copy`, and by the register of copied values. An exception stands in the check's JSON with its reason. The
    `toDo` lists there hold older places still being repaired: they only get shorter, and nothing new is ever added to them.

- **No `mock` in shipping names (owner lock 2026-08-16).** No class, service, function, variable, file, route or CSS class that ships may contain `mock`, `fake`, `dummy` or `stub`. Those words belong only inside `*.test.ts` / `*.spec.ts` and test helpers, where something is genuinely being mocked. Everything written here goes to production; a name that is only defensible because the code is temporary is an argument for **deleting the code**, not labelling it. Name the thing for what it IS — an SSR interceptor returning an empty 200 is `emptyResponse`, not `mockResponse` — and when the honest name would need "mock", delete instead of renaming. Vendor demo JSON under `public/assets/data/` is data, not a name, and is out of scope.
- **Brand naming law (owner lock 2026-07-24): never bare `saha`.** Every identifier — containers, volumes, DB names, env values, service names, paths, mock-data strings — and all prose uses the full brand: `saha-textile` / `saha_textile` / "Saha Textile". Enforced by `scripts/check-naming.sh` in `pnpm lint`. Exceptions: geography data (Sahara/Saharsa/the town "Saha"), the TRAI DLT SMS header `SAHAT` (registered 26 Nov 2026; `SAHATX` was taken), and compact `st_*` cookie names. See owner-decisions-log §2026-07-24. <!-- naming-law:allow -->

## 5a. UI work — reuse first, and brief before building (owner lock 2026-08-11)

**Never invent a UI element or CSS class when the repo already has one.** Assemble screens from
what exists: the app's own `shared/ui` and feature templates first, then pruned/deleted pages
(recoverable from git), then `vendor/` Fastkart — which still holds elements no live page uses.
Three reuse modes are all allowed, chosen by fit: use as-is · copy under a new name prefix and
modify the copy (when one shared component would serve neither caller well) · promote to a
shared component (when several callers need it identically).

**Before writing anything custom — proactively, every time, whether the custom work was
requested or just follows from some other task — stop and hand the owner a brief:**

- crisp bullets of what changes;
- a wireframe (SVG / image / rendered mockup) of the layout;
- the conditional logic the screen applies;
- the inventory of existing elements and CSS classes being reused;
- an explicit statement of what is genuinely custom — and "nothing is custom" said plainly when
  that is the case, because it is exactly the claim being approved;
- anything already in the codebase that this makes redundant.

Then **wait for approval.** If custom work proves unavoidable mid-build, stop again and show it
in the browser pane before it lands. A silently added class, element or component is the failure
this rule exists to prevent. Full text: `owner-decisions-log.mdx` § `DEC-UI-REUSE`.

**How every brief shows its pictures and its revisions (owner, 2026-12-16 and 2026-12-22).** It applies to every
brief and every round of one, whichever chat or tool writes it:

- **Every screen in three sizes, in one carousel.** Each new or changed screen is shown at desktop (1440 wide),
  tablet (820) and phone (390), full size, as neighbouring slides of one carousel with previous and next, keys and
  swipe, never as small stacked shots. A picture or screenshot shows the whole page: set the viewport to the page's
  full height before capturing, so no fixed footer or menu is painted across the middle.
- **Each revision has its own colour.** Every block a revision adds or changes wears that revision's colour and a
  bar with its name and date ("Round 6 · 22 Dec") and "change n of N". The bar links to the previous and next marked
  block of the same revision, in page order, so the owner can move up or down through only that revision's changes.
  It also links to the list of all of them at the top of the page. Older revisions keep their own colours.
- **A point changed again wears the newest colour, and keeps every revision's links (owner, 2026-12-22).** When a
  newer revision changes a point an older revision already marked, that point is marked once (never two stacked
  boxes) in the newest revision's colour. Its bar has one row for each revision that touched it, newest first
  ("Round 7 · change 3 of 9" with Previous, Next and All, then "Round 6 · change 5 of 17" with its own), each row in
  its own revision's colour. The point stays in every one of those revisions' chains and lists, so either chain can
  still be walked through it both ways. It keeps its old anchor, so older links still land on it.
- **Built beside approved: the same data on both sides.** When a built screen is shown beside its approved picture,
  both show the same record (the same voucher, order or amounts). Each real difference is marked with a number on
  the built screen and listed by that number. Say plainly when there is none. A "today" or "before" strip is labelled
  as not the proposal.
- **Real screens when asked.** When the owner asks to see a screen as built, show a screenshot of the running app,
  not a drawing.

**Icon-only actions name themselves (owner lock 2026-11-10, `DEC-ICON-TITLES`).** Any admin button,
link or click target that shows only an icon carries a translated hover name,
`[title]="'edit' | transloco"`, with keys in both `en.json` and `bn.json`. No popover or tooltip
library. `pnpm check:icon-titles` (in `pnpm lint`) enforces it.

## 6. Security baseline (OWASP Top 10:2025)

- Object-level authorization on every order/cart/user endpoint (BOLA is the #1 API risk).
- Rate-limit auth/OTP/checkout/search; strict CORS allowlist; CSP + security headers via the **Nginx reverse proxy** (Cloudflare-fronted edge).
- **API-set httpOnly/Secure/SameSite cookie sessions** with double-submit CSRF; argon2id password hashing; short-lived access + rotating refresh tokens; email OTP (via MSG91) rate-limited + short TTL with anti-enumeration; **6-digit admin PIN** (optional onboarding + Security Settings; preferred login method `password` | `pin`; lockout after failed attempts — see owner-decisions-log 2026-07-23).
- `pnpm audit` + Dependabot/Renovate; pin Docker base images; fail closed and never leak internals.
- PCI: card data never touches our servers (hosted/iframe INR gateway adapter + PayPal; vendor SDKs stay in `adapters-payments` only).

## 7. Git & PR workflow (rulesets are ACTIVE — see project-context for details)

- **Repo visibility:** the GitHub repo is **public** (required to keep branch rulesets on the org Free plan; also gives unlimited Actions minutes). Deployment images are published as **private GHCR packages** (package visibility is independent of repo visibility). Because the source is public, secret hygiene is non-negotiable: never commit secrets, never ship them to the browser bundle.
- **Protected branches:** `main`, `dev`, `staging`. **Never push directly — always via PR.** Code moves `dev → staging → main` (owner decision 2026-11-08; `qa` retires).
- **`dev → staging → main`:** normal merge commits, never squash (squash between permanent branches causes conflicts). `main` + `staging` keep signed commits. The rulesets match this (linear history off since 2026-11-08). See `production-deployment-plan.mdx`.
- **Feature branches into `dev`:** PR + 1 approval; any merge method.
- Branch naming: `feat/<scope>`, `fix/<scope>`, `chore/<scope>`.
- **Open PRs; never merge to a protected branch without explicit human approval.** The human is the sole reviewer/admin.
- Local commit signing (SSH/GPG) must be configured.

## 7a. Nothing that matters lives in a temporary folder (developer, 2026-12-26)

macOS empties `/private/tmp`, `/tmp` and `$TMPDIR` at every restart. On 26 Dec 2026 a forced restart wiped the working copies,
helper scripts and uncommitted tests of several chats, because they were kept in the temporary "scratchpad" folder their tool
had named. Only what was committed, or lay inside the project folder, was left. This holds for every chat, sub-agent and tool,
and overrides any tool's own default folder for scratch files:

- **Working copies** (git worktrees) go in `.claude/worktrees/<task>/saha-textile`, each on its own `work/<task>` branch.
- **Scripts, patches, measurements, downloads and notes** go in `.claude/work/<task>/`, or in the brief's own folder under
  `.claude/`. Git ignores all of these, and a restart keeps them. Secrets still go in neither.
- **Commit each finished piece at once** on the work branch, and never leave more than about 30 minutes of work uncommitted.
  Something half done is committed there too, and tidied before it lands. Never on a protected or shared branch.
- **Commit only what belongs in the product**: source, tests, documents, settings and assets the change needs, each file named
  in the commit command (never `git add -A` or `git add .`). Logs, test and coverage reports, screenshots, measurements,
  throwaway scripts and notes made on the way are never committed; the ones worth keeping stay in `.claude/work/<task>/`.
- **Keep `HANDOVER.md` in that folder up to date after every commit**: the branch, the copy, the sub-agents and their ids, what
  is done and the next step.
- **A temporary folder is only for what can be made again in a minute**: locks, logs, test reports.
- **After a restart, look before rebuilding**: `git worktree list`, the work branches, the hand-over notes, the containers and
  the local servers. Sub-agents are continued from where they stopped, never replaced by new ones.
- **Never mount a file from a temporary folder into a container**: after a restart that container can't start any more.
- **Database backups go in `.claude/db-backups/`**, and one is taken before release steps run on the local database.
- **Never run `git clean -x` or `git clean -X` in the main folder**: it would delete all of `.claude/`, where the copies and notes are.
- **A script that runs `git checkout -f` or `git clean` in a copy first checks that `git rev-parse --show-toplevel` is that
  copy.** The copies lie inside the main folder, so in a copy that has lost its own `.git` git would act on the main folder.
- **Remove your own copy once its branch has landed** (`git worktree remove`): this Mac is short of disk space.

## 8. MCP tools & environment phases

- See `.cursor/rules/mcp-tools.mdc`. Three phases — **LOCAL / TEST-E2E / PROD-E2E** — switched by uncommenting one block in `.env.mcp`. Respect the **~40 active-tool budget** and the on-demand activation protocol. **Production MongoDB is read-only.**

## 9. Knowledge base — READ BEFORE BUILDING (in `docs/engineering-live-context/`)

The live KB is `docs/engineering-live-context/`. `project-context/nextjs-context/` is the superseded pre-migration KB — **ignore it.**

- **`owner-decisions-log.mdx`** — authoritative running record of locked owner decisions. Check here first; it overrides older docs on conflict.
- **`project-progress.mdx`** — **cross-tool living checkpoint** (Cursor / Claude Code / Codex / parallel agents). Read before work; append a dated status bullet after every small task. Maintained until end of project — see that file’s header for format rules.
- **`api-db-development-roadmap-with-pending-decision-gates.mdx`** — API+DB chunk plan (SAFE NOW / SEAM NOW / BLOCKED), env/secrets sync, often-missed deploy concerns, detailed deploy-script requirements, and the Claude/Codex **context pack** file list.
- **`api-db-local-environment-bootstrap.mdx`** — local Mongo/tooling handoff before API+DB chunks.
- **`environment-variables.mdx`** — env catalogue (names/purpose only; never real secrets).
- **`saha-textile-technical-knowledgebase.mdx`** — master: architecture, data model, taxonomy, the variable-product / "No Stitching → Design 1-3 + Color" pattern, currency/PayPal math, payments, shipping, auth, infra.
- **`execution-roadmap.mdx`** — the ordered build plan. **Follow it.**
- **`codex-catalog-db-architecture-assessment-and-plan.mdx`** — the target catalog/category/product/search/commerce/reporting DB model (placements, first-class variants, semantic option roles, bundles, badges, insight sets, SEO routes).
- **`codex-auth-architecture-db-and-request-plan.mdx`** — cookie-session auth, OAuth, OTP, and auth collections.
- **`pending-decisions.mdx`** — the sole open owner-question inbox; implementation gates reference stable `DEC-*` ids.
- **`environment-variables.mdx`** + **`api-db-local-environment-bootstrap.mdx`** — configuration catalogue and local handoff.
- **`.cursor/rules/mcp-tools.mdc`** — MCP environment/tool-budget setup and switching.

## 10. Operating rules for you (the agent)

- Before each phase/task: **read the relevant KB section, state your plan, and confirm any destructive/irreversible action.** Also read **`project-progress.mdx`** for continuity across tools.
- After each small completed task: **append** a dated `[DONE|PARTIAL|BLOCKED|…]` bullet to the matching section of `project-progress.mdx` (never store secrets there).
- Keep every change inside its layer. If a task seems to require crossing layer boundaries, surface it instead of doing it quietly.
- Prefer editing over rewriting; keep diffs small and reviewable; one PR per coherent unit.
- When a requirement is ambiguous — especially data model, pricing, auth, or security — **ask, don't assume.**
- Build tests and Docusaurus docs **as you go**, not after.
- **Developer-portal release gate:** do not deploy the portal until whole-host private access, origin protection, and unauthorized asset/origin tests are implemented and verified. `noindex` is not access control.
- Never invent credentials, endpoints, or data. Never weaken a security control to make something pass.
- Ignore `project-context/nextjs-context/` (superseded).
