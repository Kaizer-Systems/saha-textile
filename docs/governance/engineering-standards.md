---
title: Engineering standards
description: The standing rules of the codebase, the reason for each, and the repository guards that enforce them, with what every failure means and how to put it right.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2027-01-02'
search_keywords: rules standards conventions hexagonal ports adapters dependency rule swappability typescript strict zod contracts INR law values rule data copied value any number of copies single copy query filter declared field schema strictQuery transaction step session read inside naming brand customer adminUser mock translations i18n parity icon titles security baseline conventional commits signed commits branches pull requests pnpm lint guards check allowlist
source_of_truth:
    - AGENTS.md
    - package.json
    - eslint.config.mjs
    - tsconfig.base.json
    - packages/config/eslint.base.mjs
    - scripts/check-nitro-handlers.mjs
    - scripts/check-naming.sh
    - scripts/check-account-naming.mjs
    - scripts/check-browser-auth.mjs
    - scripts/check-i18n-parity.mjs
    - scripts/check-route-contracts.mjs
    - scripts/check-route-authorization.mjs
    - scripts/portal/route-inventory.mjs
    - scripts/check-permission-registry.mjs
    - scripts/check-icon-titles.mjs
    - scripts/check-law-values.mjs
    - scripts/check-single-copy.mjs
    - scripts/check-query-fields.mjs
    - scripts/check-steps-read-inside.mjs
    - scripts/check-saves-whole.mjs
    - scripts/check-refusal-words.mjs
    - scripts/check-date-boxes.mjs
    - scripts/check-day-rules.mjs
    - scripts/check-days.mjs
    - packages/core-domain/src/days/days.ts
    - packages/release-console-contracts/src/india-time.ts
    - scripts/india-time.mjs
    - apps/admin/src/app/shared/ui/date-box/date-box.ts
    - packages/core-domain/src/date-rules/fields.ts
    - apps/api/src/date-rules/date-rules.service.ts
    - packages/adapters-db-mongo/src/connection.ts
    - packages/adapters-db-mongo/scripts/catalogue/copied-values.ts
    - packages/adapters-db-mongo/test/copied-values.test.ts
    - scripts/check-infisical-names.mjs
    - e2e/tsconfig.json
    - packages/core-domain/test/runtime-purity.test.ts
    - .github/workflows/ci.yml
---

# Engineering standards

These are the rules every change to the repository follows, whoever writes it. Each rule is stated with its reason, and most are held by a guard that runs in `pnpm lint` and in CI, so a rule does not depend on a reviewer remembering it. Read this page before a first change; come back to [The lint guards, one by one](#the-lint-guards-one-by-one) when a guard fails.

## How the rules are held

| Where a rule is checked | What runs                                                                                                  | When                            |
| ----------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Repository guards       | The `pnpm check:*` scripts at the start of `pnpm lint`                                                     | Locally before a commit, and CI |
| ESLint                  | `turbo run lint`: the shared flat config, plus the import bans on `core-domain` and `http-transport`       | The end of `pnpm lint`, and CI  |
| TypeScript              | `pnpm typecheck`, strict in every workspace                                                                | Locally and CI                  |
| Tests                   | `pnpm coverage`: every workspace's tests, each at 100% coverage                                            | Before a commit, and CI         |
| Architecture tests      | `runtime-purity.test.ts` in `core-domain` and `http-transport`, `place-marks.test.ts` in the API           | With the tests                  |
| Browser tests           | `pnpm e2e:stack`, alone and with two copies of every part                                                  | CI on every pull request        |
| Words of every PDF      | `prints-say-their-words.test.ts` in the API, with a real browser: each word a page shows is in its PDF     | CI on every pull request        |
| Development servers     | `node e2e/stack/dev-servers.mjs`: pages that can stay blank on a development server only                   | CI on every pull request        |
| Developer portal        | Every page against its sources, then the whole portal built (`scripts/portal/build-site.mjs`)              | CI on every pull request        |
| Review                  | The rules no script can read: layering, how a copied value follows its source, names, reuse of existing UI | Every pull request              |

CI runs `pnpm lint:shop`, which is `pnpm lint` without the Release Console's three workspaces; those are checked by `pnpm check:console` in a job of their own. [Testing and coverage](../backend/testing-and-coverage.md) describes the test side.

## Architecture: ports and adapters

The codebase is hexagonal. Business rules sit in the middle and know nothing about the database, the web framework or any provider; everything that talks to the outside world is an adapter at the edge.

| Layer        | Where                           | What it holds                                                                                    | May import                                      |
| ------------ | ------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| Core         | `packages/core-domain`          | Entities, value objects, use cases and the port interfaces (repositories and capability ports)   | Its own modules, Node built-ins, contract types |
| Contracts    | `packages/contracts`            | zod schemas of every API request and response, shared by the API and both Angular apps           | zod                                             |
| Adapters     | `packages/adapters-*`           | One implementation of a port per provider: MongoDB, Spaces, MSG91, payments, search, queues, PDF | Core, contracts, their provider's SDK           |
| Composition  | `apps/api`                      | Controllers, services and the NestJS modules that bind each port to an adapter                   | Everything above                                |
| Browser apps | `apps/storefront`, `apps/admin` | Screens. They reach the system only through the API over HTTP                                    | Contracts, `http-transport`, never an adapter   |

**The dependency rule.** Every import points inward. Core never imports an adapter, a framework or a provider SDK, as a value or as a type. It may name a contract shape only through `import type`, which is erased when the code is compiled, so core has no runtime dependency on zod.

**The swappability test.** Replacing MongoDB with PostgreSQL must need one new database adapter and one changed binding, and nothing in core, the use cases or the screens. The same holds for the payment gateway, the courier, the message provider, the search engine and object storage. A change that needs edits across layers to swap an edge concern shows that the layering is wrong: stop and raise it instead of working round it.

**Mapping at the edge.** An adapter maps its stored shape to a domain entity and back. A Mongoose document or a provider's response never reaches core.

Two things hold the rule mechanically:

- ESLint (`eslint.config.mjs`) refuses, in `packages/core-domain`, any import of zod, a value import of `@saha-textile/contracts`, and every infrastructure package: `mongoose`, `@saha-textile/adapters-*`, `fastify`, `@nestjs/*`, `ioredis`, `@aws-sdk/*`, `bullmq`, `sharp`, `meilisearch` and the rest of the list in that file. `packages/http-transport`, which is bundled into both browser apps, has the same ban on frameworks, adapters and core.
- `packages/core-domain/test/runtime-purity.test.ts` compiles the package and rejects any import in the compiled output that is not one of its own modules or a Node built-in, so the rule does not rest on lint alone.

[Core domain, pricing, and ports](../backend/core-domain-and-ports.md) lists the ports, and [Composition root and adapters](../backend/composition-and-adapters.md) shows where each is bound.

## Scope and the pinned stack

The product is a boutique shop: a storefront, an admin panel, an API and this portal in one monorepo. Marketplace features, several sellers, warehouse management and recommendation models are outside its scope; a clean, secure, maintainable build is preferred to a larger one. Nothing is sized on the number of products in a test database, because the real catalogue is large.

Versions are pinned and a major version is never upgraded as a side effect of other work. The package manager is pnpm only (`packageManager` in `package.json`); Node comes from `.nvmrc`. An upgrade is a change of its own, as [Maintenance](../maintenance/overview.md#dependency-upgrades) describes.

## TypeScript and validation

- **Strict TypeScript.** `tsconfig.base.json` switches on `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `noImplicitReturns` and `noFallthroughCasesInSwitch`. `any` is not used: an unknown value is typed `unknown` and narrowed. A non-null `!` needs a reason beside it.
- **zod at every boundary.** Everything that comes from outside is parsed before it is used: API request bodies, environment settings, webhooks, search parameters and files.
- **One source for API shapes.** Every request body a route accepts is validated by a schema from `packages/contracts`, never by one declared inside a controller, so the Angular apps and the OpenAPI document read the same shape the API enforces. `pnpm check:route-contracts` holds this. [Contracts, validation, and serialization](../backend/contracts-and-validation.md) gives the conventions.
- **Small modules, tests beside them.** A module does one thing. Use cases and adapters are covered by tests in the same change.
- **Formatting.** Prettier formats every file (tabs, width 4, 120 columns, single quotes; `.prettierrc`). Run `pnpm format` before a commit; `pnpm format:check` reports a file that differs.

## Prices are in rupees

The stored price of a product is always in INR. Every other currency is worked out by the API at the time of the request, from the stored exchange rate and the payment provider's gross-up. A price in another currency is never stored on a product, because two stored prices for one product drift apart the day a rate changes.

## Law values live in dated rule data

No value the law sets is written in code: time limits, tax rates and rate lists, HSN lists, thresholds and slabs, due days and counting windows. Each lives in dated rule data: an entry with its own from and to dates and its source, looked up by the date of the document it applies to, never by today's date or the date the rule was entered. Two rules for the same thing can therefore be in force for different periods, and a past year that is still open for correction keeps the rules of its own time.

- A State is never a constant. It comes from the GST registration, the location or the employee.
- A difference between kinds of company goes through the kind's own data (`kindEffects` and kind-tagged templates), never through `if (kind === …)` in a service.
- The admin keeps no copy of a rate or a rule list; it reads them from the API.
- A change in the law is a change of data, never of code.

`pnpm check:law-values` fails on a State code, an ISO date, a rate or a money limit written as a literal in shipping source. [Tax rule sets](../accounts/tax-rule-sets.md) explains the rule data and how a rule is looked up, [Maintenance](../maintenance/overview.md#law-values) describes what the guard reads and its allowlist, and [Payroll rules](../accounts/payroll-rules.md) is a second worked example of rule data.

## A copied value says how it follows its source

A value is often copied into another collection or document: a customer's name on an order, an amount on a voucher, a word in the search index, a running balance. A copy that nothing keeps in step is wrong from the first edit of its source. So every new copy states, in a comment where it is written and in the text of its commit or pull request, which of three ways it follows a change to its source:

| How it follows             | Meaning                                                    | Example                                             |
| -------------------------- | ---------------------------------------------------------- | --------------------------------------------------- |
| In the same transaction    | The source and the copy are written together or not at all | A balance beside the entries it sums                |
| By a queued refresh        | A change is queued and a job brings the copy up to date    | A product's document in the search index            |
| Kept as issued, on purpose | The copy is a record of its day and must not change        | The name, GSTIN and address on a posted tax invoice |

A copy that is none of the three is a fault.

Every copied value stands in one register, `packages/adapters-db-mongo/scripts/catalogue/copied-values.ts`, with the field it comes from, which of the three ways it follows, and the file that writes it or asks for its refresh. The [database catalogue](/tools/database-catalogue) shows those words beside the field. `copied-values.test.ts` in the same package reads every stored field, from its model and its contract, and fails when:

- a field whose name looks copied is in neither list of the register. Such names are another record's name, number, title, address, phone, email, GSTIN, SKU or picture, and amounts that move: `balance…`, `left…`, `used…`, `paid…`, `refunded…`, `held…`, `count`. Say in `COPIED_VALUES` how it follows, or put it in `OWN_VALUES` when it is the record's own fact;
- an entry names a field that is not stored, or a file that is not there or never names the field;
- a refresh is claimed and the file named never asks for one;
- its source is a name or an address that can be given ahead for a day to come (the company's, a GST registration's, a location's), and the entry doesn't name, under `onItsDay`, what brings the copy along on that day.

A copy that follows nothing yet is marked `open` with what goes wrong, so the list of them is always at hand; its repair changes the line. A collection that is one paper made of copies, such as an invoice, has a single line for all its names, but an amount in it that moves afterwards needs its own. A name can't be recognised in every case (`hex`, `path`), so reviewers still ask it of every change.

## Right with any number of copies

Every part of the system runs as one copy, two or many, on one server or several. Code never assumes it is the only copy running:

- A timed job goes through the lease registry in `apps/api/src/infra/cluster`, never its own `setInterval`, so one copy runs it at a time.
- Whatever sends, posts, charges, refunds or imports first claims the record or carries a key, so a second run does nothing.
- Each "once per" rule is a unique index listed in `packages/adapters-db-mongo/src/once-per.ts`.
- Start-up work is registered as a start-up task that says how it is safe to run twice (`safeTwice`).
- Memory that a copy changes and keeps is a cache that hears about changes, or a value that never changes.
- Request limits are counted in one shared place.
- Nothing is written to a server's own disk, and every part is reached by a configured name, never a fixed address.

`pnpm check:single-copy` refuses any other shape. [Many copies of the API](../backend/many-copies.md) explains the mechanisms and [Any number of copies](../maintenance/any-number-of-copies.md) the guard, its allowlist and the race tests.

## A query filters only on fields its model declares

The Mongo connection turns Mongoose's `strictQuery` on. A filter on a path the model's schema does not declare is then taken out of the query without an error, so the query matches every document: `find({ typo: 1 })` reads the whole collection, `deleteMany({ typo: 1 })` empties it, and a job that asks "does this row exist?" by an undeclared field is always answered yes. The danger is greatest on models that store a free-form document (`strict: false`), where a field can be stored, read and written for months without ever being declared. So:

- Every field a filter names is declared on the model's schema with its stored type. A field that is only stored may stay undeclared; one that is filtered on may not.
- A path that is free-form on purpose (a field of an older shape that the schema dropped, a key chosen at run time) says so where the query is written, with `.setOptions({ strictQuery: false })` and a comment giving the reason. A model whose every query is free-form sets `strictQuery: false` on its schema. That setting does not reach a list or part with a schema of its own: Mongoose casts `lines.sku` with the schema of the lines, so that schema says it too, or declares the field.
- A query whose filter is built far from the call is written so that it can be read: from object literals, variables, spreads and helpers in the adapter, never from text.

`pnpm check:query-fields` holds this. It finds every query on a Mongoose model in the Mongo adapter with TypeScript's compiler, follows each filter to its keys, and asks Mongoose itself, with the model's own schema, whether each key is kept. An aggregation's `$match` and a `bulkWrite` filter are sent as written and are not read. `node scripts/check-query-fields.mjs --sites` lists every query read with the keys cast, and `--writes` reports the opposite case without failing: a field a write names that a strict schema does not declare, which Mongoose leaves out of the saved document.

## A refusal is said in words

When the API refuses a step it sends a code, never a sentence: `accountsRefusal('bank_account_off')`, or `codedRefusal` with a code and the values its words name (`{ payoutReference: 'UTR1' }`). Sign-in, a customer's own account and the Media pages use `domainRefusal` and `mediaRefusal`, which send the same. The admin turns the code into a sentence in the reader's language, so the same refusal reads right in English and in Bengali, and names the voucher, day or amount it is about.

- A code travels in the refusal's `issues`. `new ConflictException('bank_account_off')` sends the browser only a general sentence, because `HttpExceptionFilter` never passes an exception's own text on; the screen can then say no more than that it failed. So does an exception given an English sentence, or nothing at all.
- A refusal that reads the same on every page (a record deleted meanwhile, a web address already used, a missing English name) needs no page of its own: its code stands in `SAID_REFUSALS` with the words `refused_<code>`, in `apps/admin/src/app/shared/util/said-refusals.ts` for the admin and `apps/storefront/src/app/shared/util/shop-refusals.ts` for the shop, and the error notice says it. `SAID_NAMED` beside it holds the codes whose words stand under another key. A page that shows a refusal in a place of its own asks `saidRefusal(error, transloco)` of the same file before its general sentence, and keeps no list of these codes. In the admin it gives the sentence; in the shop it gives its key and values, so the line follows a change of language. A page with a general notice of its own leaves that out when `codedRefusalKey(error)` finds words.
- A page that says a code in words made of more than the code (the empty fields by name, the picture of a section, the document that holds a bill) stands in `SAID_BY_PAGE` of `scripts/check-refusal-words.mjs`, with the file that does it and the word keys it uses.
- A request check of `packages/contracts` sends its code as the check's `message`, with any values in `params`: `z.string().regex(shape, 'web_address_shape')`. A check's English sentence would reach the reader as written, in Bengali too.
- What stays general stands in `scripts/refusal-words-allowlist.json` with its reason: sign-in, codes and missing rights, which say no more on purpose; somebody else's record, answered as one that doesn't exist; an old link, where the page itself says that nothing is there; and what only a program sends.
- On an accounts screen the words come from `refusalWords` or `ledgerRefusal` (`apps/admin/src/app/core/accounts/books-refusal.ts`): the screen's own words first, then those of the books (a locked month, no ledger for a role, cash that is not there), then a general sentence. `refusalSentence` in the same file gives the sentence itself.
- A page never joins its own prefix to what the API answered (`` `report_problem_${…}` ``). The answer can be a code of the books, a code nobody has worded yet or the sentence of a field check, and the person would read the key. The helpers fall back to the page's general sentence.
- A new code gets its words in `en.json` and `bn.json` in the same change.
- A store refuses with a plain `Error` whose message is the code, which would reach the browser as a 500. The service turns that one code into a refusal where it calls the store: `.catch(refusedAs('bank_account_exists'))`, from `apps/api/src/ledger/accounts-refusal.ts`. Every other error passes as it is. A catch that makes a refusal of any error hides a real fault, and keeps MongoDB from running the step again after a write conflict.
- The cash pages use `cashProblem` (`core/cash/cash-refusal.ts`) and the counter `counterProblemKey` (`core/counter/counter-refusal.ts`). The payroll pages use `payrollRefusal` (`features/payroll/payroll-format.ts`) and the gift card pages `giftCardRefusal` (`core/gift-cards/gift-card-refusal.ts`). Purchases and stock use `purchaseRefusal` (`core/purchasing/purchase-refusal.ts`) and the order pages `orderProblem` (`core/orders/order-refusal.ts`), which also turns a named reason, status or country into its words. Businesses, price zones, coupons, order settings, locations, Insights, Page Builder, the document formats, the mailboxes, the reports, the image profiles and the Media pages (with the banners and the YouTube videos) use `pageProblem` (`core/accounts/page-refusals.ts`) with a group for each: its prefix, the codes whose words are another page's, and the addresses its services answer. The transfer pages use `transferProblem` (`core/transfers/transfers.gateway.ts`). The admin's error notice, which also speaks for a page that could not be read, uses the same words.

`pnpm check:refusal-words` holds this for every folder of the API and for the request checks of `packages/contracts`. An issue written by hand (`{ path, message, code }`) and a list of codes are read like the helpers' own. A refusal a shopper reads is looked up in the shop's language files. `node scripts/check-refusal-words.mjs --list` prints every refusal it reads: file, function, code and word key; `--sentences` prints every English sentence, with those that stay general on purpose.

## A day is India's day

The books, the papers and the law count India's days. A server keeps UTC, a developer's computer keeps its own time and a shopper may be in New York, so a day read from any other clock is wrong for some hours of every day: at 00:30 on 1 April in India it is still 31 March in UTC, and an entry would land in the year before.

- **A moment** (when something happened) is kept as an instant in UTC and is the same everywhere in the world. **A day** (the day of a voucher, a joining, a birth) is kept as text, `2027-04-01`, and is always India's. The two are never compared until one is turned into the other.
- **Whose day counts:** India's, for staff and for shoppers. A shopper abroad reads the same India time as everyone else, marked IST where a sale starts or ends, and a countdown, which needs no time zone. Only offer SMS go by the hours of the country of the number.
- **A range of days** runs from the first moment of its first day up to, and without, the first moment after its last day. It never ends at 23:59, which leaves out the last minute. An end that a person set to 11:59 pm counts to midnight.
- **Months** are counted on the calendar: a month after 31 January is 28 February, or 29 in a leap year.
- **Today** is asked for when it is needed. One kept in a field is yesterday's after midnight.
- **A timed job** names its zone, `Asia/Kolkata`. GitHub's own schedules are in UTC, so each says India's time beside it.

One file holds the arithmetic, and it reads no computer's clock:

| Needed                                  | Helper                                                               |
| --------------------------------------- | -------------------------------------------------------------------- |
| The day or the clock at a moment        | `istDay`, `todayInIndia`, `indiaClockOf`, `indiaStampOf` (an export) |
| A day as moments, for a query           | `firstMomentOf`, `firstMomentAfter`, `istDayBounds`                  |
| A day and a time a person picked        | `indiaMoment`, and `endMoment` for an end                            |
| Days and months counted                 | `addDays`, `dayBefore`, `daysBetween`, `addMonths`, `monthEnd`       |
| Whether the calendar has a day at all   | `isRealDay`                                                          |
| A day or a moment in words, on a screen | `shortDate`, `wordsOfDay`, `AdminDatePipe` in the admin              |

The API and core take them from `@saha-textile/core-domain`, the admin and the shop from its light entry `@saha-textile/core-domain/days`. The Release Console's image holds only its own packages, so it has the same rule in `india-time.ts` of its contracts, and a test holds the two together. The repository's scripts use `scripts/india-time.mjs`.

`pnpm check:days` refuses the shapes that read a day any other way, such as `toISOString().slice(0, 10)`, `getMonth()`, `toLocaleDateString` without a `timeZone`, `330 * 60_000` and a second `addDays`. What may stay, like a file name a machine makes in UTC, is in `scripts/days-allowlist.json` with its reason, or marked `days:allow <why>` on its line.

## Dates are picked, never typed

A typed date is a slip nobody sees: 2027 for 2026 is saved like any other day. So no date, month or time is typed anywhere in the admin, the shop or the Release Console, and what a day may be is decided in one place.

- **On screen** each app has its own elements, in its own style, in its `shared` folder. In the admin a single day, a day with its time, a month or a financial year is `app-date-box` (`apps/admin/src/app/shared/ui/date-box`), a from and an until of a form are one `app-range-box` (`shared/ui/range-box`), and the period of a list or a report is `app-period-picker`. In the shop a day is `app-day-box` and a time is `app-time-box` (`apps/storefront/src/app/shared/ui`). Their text is read-only and a pick alone sets the value. The value lives in the form's control and is never read from the page's HTML, and the box is its own validator, so a changed or stale day keeps the form from being sent.
- **Which days can be picked** comes from `GET /admin/date-rules/bounds`, by India's day on the server and never the computer's clock. The rule of each field is one entry in `DATE_FIELDS` (core's `date-rules/fields.ts`): what the date means decides its first and last day.
- **At the API** every route that takes the day calls `DateRulesService.check` (or `checkRange`) with the same record facts the calendar was given, so a script, an import and a page meet the same limits.
- **In `scripts/day-rules.json`** every day a writing route takes has its answer: the date rule that judges it (`<rule> or <rule>` when what is sent decides which); `refused:` and the service's own refusal, when it takes only one it finds or works out (`refused: payroll_run_not_found` for the month of a payroll run); or `free:` and the reason why none applies (a try that saves nothing, a day the API itself offered). `pnpm check:day-rules` finds the days in the contracts by itself and fails on one without an answer, so a new route can't forget its check. It reads what a route takes, not what its service does: that the rule is asked there is the service's own test. A draft's day names the rule its posting asks. The days still without a rule stand under `toDo`, by the part of the code whose work they are; that list only gets shorter.

A page's test gives its boxes the real rule of each field with `dayRules(today)`, and picks a day with `pickDay`, both in `apps/admin/src/app/core/date-rules`; an API test gives a service it builds by hand the same rules with `dayChecks()` (`apps/api/test/day-checks.ts`).

The apps share the rules, never a screen: `pnpm check:date-boxes` keeps `<input type="date">` and its kin out, and refuses an import of one app's code from another.

A form's box is greyed by its control, `control.disable()`, and never by `[disabled]` or `[attr.disabled]` in the template: the control opens it again, so it would be closed only in the code. The same check refuses it. The theme's dropdown (`select2`) is no exception: bound to its control, it is closed and drawn grey with it.

## Names

- **The brand in full.** Every identifier and every sentence uses the whole brand: `saha-textile`, `saha_textile` or "Saha Textile", in containers, volumes, database names, settings, paths and sample data. The first word alone names nothing, and a short form that spreads through identifiers cannot be searched for or replaced safely. The same holds in Bengali. The exceptions are place names in geography data, the registered SMS sender `SAHAT`, and the compact `st_*` cookie names. `pnpm check:naming` holds this.
- **Customers and admin users.** A shopper is a `Customer`; a person who works in the admin is an `AdminUser` (`adminUser`, `admin_user`). The bare noun "user" names neither, because one word for two populations is how their records come to share a collection. No type, interface, class or enum is declared as `User…`, no collection is named `users`, and no permission code starts with `user.` or `user_`. `pnpm check:account-naming` holds this.
- **No test words in shipping names.** No class, function, variable, file, route or CSS class that ships contains `mock`, `fake`, `dummy` or `stub`. Those words belong only in `*.test.ts`, `*.spec.ts` and test helpers. Name a thing for what it is: an interceptor that answers an empty 200 is `emptyResponse`. When the honest name would need one of those words, the code is temporary and is deleted, not labelled. Checked in review.
- **Branches.** `feat/<scope>`, `fix/<scope>` or `chore/<scope>`.

## Languages

The shop and the admin run in English and Bengali, switched at run time through Transloco. Every interface string is a key present in both `en.json` and `bn.json` of its app, with the same placeholders. Bengali follows the glossary and spelling rules in [Languages and Bengali text](../maintenance/languages.md): standard spelling, English digits, and names and delivery details in English letters. A missing translation shows the English string instead of failing, so nothing on screen reveals the gap; `pnpm check:i18n-parity` does.

## Screens: reuse first

- **Assemble from what exists.** A screen is built from the app's own `shared/ui` components and feature templates first, then from pages removed earlier (recoverable from git), then from the vendor theme kept under `vendor/` as a reference for layout and behaviour. The reference is read and copied from; it is never forked or imported.
- **Three ways to reuse.** Use an element as it is; copy it under a new name prefix and change the copy, when one shared component would serve neither caller well; or promote it to a shared component, when several callers need it identically.
- **Custom work is shown before it is built.** A new element or CSS class is proposed with a picture of the layout at desktop, tablet and phone width, the conditions the screen applies, the existing elements it reuses and a plain statement of what is custom, and is built once that is agreed. An element or class added without that step is the failure this rule prevents.
- **Styling.** Bootstrap 5, ng-bootstrap and SCSS. Forms are Angular reactive or signal forms. Charts in the Insights area and every chart added after it use Apache ECharts through the `ins-chart` frame.
- **An icon-only action names itself.** Any admin button, link or click target that shows only an icon carries a translated hover name, `[title]="'edit' | transloco"`, with the key in both language files. No tooltip library is used. `pnpm check:icon-titles` holds this.

## State and data in the browser apps

Feature and screen state lives in `@ngrx/signals` stores. Classic `@ngrx/store` with effects and entities is used only where the browser changes data heavily, such as the cart. Data that belongs to the server is read and cached with TanStack Angular Query. The storefront's search box never queries MongoDB with a regular expression or `$text`: search goes through the search port to the search index, which is rebuilt from MongoDB whenever needed.

## Security baseline

- **Authorization on the object.** Every order, cart, address and account route checks that the caller owns the record or holds the permission and works at its location. A route that authorizes by role alone is refused by `pnpm check:route-authorization` unless it is self-service on the caller's own credentials.
- **Sessions in cookies the script cannot read.** The API sets `httpOnly`, `Secure`, `SameSite` cookies with double-submit CSRF protection, short-lived access tokens and rotating refresh tokens. The browser holds no credential, stores none and forwards none; `pnpm check:browser-auth` holds this.
- **Credentials.** Passwords are hashed with argon2id. One-time codes are short-lived, limited in attempts and never reveal whether an account exists. The admin PIN locks out after failed attempts.
- **A disabled field is no protection.** The admin keeps one disabled even when somebody opens it with the browser's developer tools, which is a convenience: a request can be sent without any page. The API refuses the changed value, or works it out again ([A disabled field](../admin/forms-tables-and-crud.md#a-disabled-field)).
- **Limits and edges.** Sign-in, one-time codes, checkout and search are rate-limited. CORS is an allowlist. The Nginx reverse proxy behind Cloudflare sets the content security policy and the security headers.
- **Card data never reaches the servers.** Payment pages are the gateway's own, and the providers' SDKs stay inside `packages/adapters-payments`.
- **Fail closed.** An error answer carries no stack trace, connection detail or provider response. A security control is never weakened to make something pass.
- **Dependencies and images.** Run `pnpm audit` regularly. Docker base images are pinned to a version.

[Security, sessions, and authorization](../backend/security-and-identity.md) is the reference.

## Secrets and configuration

No secret is written in code, in a log line or in a browser bundle. Secrets reach the API and the worker as run-time settings on the server. The Angular apps receive only non-secret configuration, read at run time, so one build serves every environment. The source repository is public, which makes this rule absolute: a committed secret is a published one. Every setting the API reads has a place in the secrets inventory; `pnpm check:infisical-names` fails when the two disagree. [Secrets and configuration](../operations/secrets-and-configuration.md) describes where each setting comes from.

## Tests, coverage and documentation

- Every change keeps its own code at 100% coverage of statements, branches, functions and lines. A file is never excluded and no coverage-ignore comment is added to reach it: a branch that can never run is restructured.
- Tests and portal pages are written with the code they describe, not after it. [Documentation contribution standard](./contribution-standard.md) says when a page must change and how it is written.

## Commits, branches and pull requests

- **Conventional Commits.** A message starts with `feat:`, `fix:`, `chore:`, `docs:`, `refactor:`, `test:` or `ci:`, with an optional scope.
- **Signed commits.** Local signing with an SSH or GPG key is configured before a first commit; `main` and `staging` accept only signed commits.
- **No tool attribution.** A commit message or a pull request description names no assistant or tool that helped write it: no co-author line, no "generated with" footer.
- **Protected branches.** `main`, `dev` and `staging` are never pushed to directly. A feature branch reaches `dev` through a pull request with one approval, by any merge method.
- **Promotion.** Code moves `dev` to `staging` to `main` by ordinary merge commits, never a squash: a squash between permanent branches makes the next merge conflict with itself.
- **Merging.** A pull request is opened by its author and merged into a protected branch only by the repository's reviewer.
- **One coherent unit per pull request.** Prefer an edit to a rewrite and keep the difference small enough to read.

[Release pipeline](../deployment/release-pipeline.md) describes what happens after a merge.

## The lint guards, one by one

`pnpm lint` runs these in order and stops at the first that fails; `turbo run lint` (ESLint in every workspace) runs last. Each can be run alone by its own command.

| Command                          | Reads                                                                                                                                                                                                  | Fails when                                                                                                                                                                                                                                                                                                   | To put it right                                                                                                                                                                                                   |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm check:nitro-handlers`      | `apps/storefront/src/server/middleware` and `routes`                                                                                                                                                   | A file there is a spec, or has no `export default`. Nitro registers every file in those folders as a request handler, and the production build breaks on one that is not                                                                                                                                     | Keep specs and helpers in `apps/storefront/src/server/`, outside those two folders                                                                                                                                |
| `pnpm check:naming`              | Every text file outside vendored, built and working folders                                                                                                                                            | The brand's first word stands alone, in Latin or Bengali letters                                                                                                                                                                                                                                             | Write the brand in full. A line that must quote the short form carries the marker `naming-law:allow`                                                                                                              |
| `pnpm check:account-naming`      | Contracts, core, the Mongo adapter, `http-transport`, the API and both apps                                                                                                                            | A type, interface, class or enum is declared `User…`; `collection-names.ts` names a collection `users` or `userSomething`; a permission code is in the `user.` or `user_` family                                                                                                                             | Name the population: `Customer…` or `AdminUser…`                                                                                                                                                                  |
| `pnpm check:browser-auth`        | `apps/storefront/src/app` and `apps/admin/src/app`                                                                                                                                                     | A placeholder session token; an `Authorization: Bearer` header; browser storage used inside the auth code; an `/auth/…` path outside `core/auth/http-auth.gateway.ts`; a path of the other app's sign-in                                                                                                     | Leave the session to the cookie and route every auth call through the one gateway. A deliberate exception carries `browser-auth:allow` on its line                                                                |
| `pnpm check:i18n-parity`         | `apps/admin/public/assets/i18n` and `apps/storefront/public/assets/i18n`                                                                                                                               | A key is missing from or extra in `bn.json`; two keys differ only by case; English holds another language's text; a Bengali value is still English or has no Bengali letters; placeholders differ; a zero-width character; the brand written short                                                           | Add the string to both files. A value that is truly the same in both languages (a brand, a unit) is added to `SHARED_WORDS` in the script                                                                         |
| `pnpm check:route-contracts`     | Every controller in `apps/api/src`                                                                                                                                                                     | A controller declares no `@ApiTags(API_TAGS.<family>)` or an undeclared family; a body is validated by an inline `z.` shape or by a schema not imported from `@saha-textile/contracts`; a `@Body` has no `ZodValidationPipe`                                                                                 | Declare the schema in `packages/contracts` and import it; add a new family to `apps/api/src/openapi-tags.ts`                                                                                                      |
| `pnpm check:route-authorization` | Every controller in `apps/api/src`                                                                                                                                                                     | A route with `@RequireRoles` declares no `@Audience`; a route authorizes by role alone and is not listed in `ROLE_ONLY_ROUTES`; that list names a route that does not exist                                                                                                                                  | Add `@RequirePermissions`. A self-service route on the caller's own credentials is listed in `ROLE_ONLY_ROUTES` with its reason                                                                                   |
| `pnpm check:route-inventory`     | The controllers and `docs/api/route-inventory.md`                                                                                                                                                      | The page differs from what the controllers would write; a route fits no group; a decorator cannot be read                                                                                                                                                                                                    | Run `pnpm docs:routes` and commit the page. Hand-written text for the page lives in `scripts/portal/route-inventory-text.md`                                                                                      |
| `pnpm check:permission-registry` | `packages/contracts/src/permission-codes.ts`, `permission.ts` beside it and `apps/admin/src/app/shared/data/menu.ts`                                                                                   | A code's halves are not declared; codes are unsorted or repeated; a resource or action has no code; the menu gates on a code the registry lacks; the registry holds a code no menu entry uses and that is not listed as server-only with a reason                                                            | Add the code to the registry and to the menu entry it opens, or to `SERVER_ONLY_PERMISSION_CODES` with why only the server checks it                                                                              |
| `pnpm check:icon-titles`         | Every admin template, with Angular's own parser                                                                                                                                                        | A button, link or element with `(click)` or `routerLink` prints no text and has no `title`                                                                                                                                                                                                                   | Give it `[title]="'key' \| transloco"` with the key in both language files. A template that builds its words another way marks it `data-icon-title-ok`                                                            |
| `pnpm check:law-values`          | Tracked source under `apps/*/src` and `packages/*/src`, tests and rule data left out                                                                                                                   | A new State code, ISO date, rate or money-limit literal is not in `scripts/law-values-allowlist.json`                                                                                                                                                                                                        | Move the value into dated rule data. A line that only looks like law carries `law-values:allow` and why                                                                                                           |
| `pnpm check:single-copy`         | `apps/api/src`, `apps/storefront/src` and `packages/*/src`, with TypeScript's compiler                                                                                                                 | A timer outside the lease registry, start-up work in a lifecycle hook, state a module or service changes, a write to local disk, a fixed host or port, a limit counted in one copy, an unkeyed effect in a timed job, or a start-up task without `safeTwice`                                                 | Use the lease registry, a start-up task, a signalled cache, shared storage or a configured name. An accepted case goes in `scripts/single-copy-allowlist.json`                                                    |
| `pnpm check:release-steps`       | `packages/adapters-db-mongo/src/release/data-migrations.ts` and `docs/deployment/release-steps.md`                                                                                                     | A step out of id order, listed twice or sharing a number with another, an id of another form, and a step the page does not name                                                                                                                                                                              | Move the step to its place or give it a free number, and write its row on the page. A new step also needs its line in `packages/adapters-db-mongo/test/data-migrations-list.unit.test.ts`                         |
| `pnpm check:query-fields`        | Every query on a Mongoose model in `packages/adapters-db-mongo/src` and its `scripts`, with TypeScript's compiler and the models' own schemas                                                          | A filter names a path its model's schema does not declare (Mongoose drops it and the query matches every document); a filter cannot be read to its keys; a query is on a model the check cannot name; a filter is written with the query builder                                                             | Declare the field on the schema with its stored type, correct the filter, or say the path is free-form where the query is written (`.setOptions({ strictQuery: false })`); write a filter the check can follow    |
| `pnpm check:steps-read-inside`   | Every `withTransaction` of the API, followed with TypeScript's type checker to the store methods of `packages/adapters-db-mongo` that it calls                                                         | A step calls a store method whose query carries no session, or sends two queries on its session side by side, in a place `scripts/reads-outside-steps.json` does not name; a step hands over waiting work (`WaitingMessages.send`) before it is saved; an entry there nothing matches, or one with no reason | Put the step on the query and await a step's reads one after the other; where nothing can be lost, list it with its reason ([Transaction rules](../database/transactions-and-generation.md#transaction-rules))    |
| `pnpm check:saves-whole`         | Every way through the API's functions, followed with TypeScript's type checker to the store methods of `packages/adapters-db-mongo` that they call; and the Release Console's API, to its own database | One way saves twice or more outside a transaction, or once for each row of a list, in a function `scripts/saves-not-whole.json` (`scripts/console-saves-not-whole.json` for the console) does not name; an entry there nothing matches, or one with no reason                                                | Put one transaction round all of it, a queued job for another system written in it; list a harmless one with its reason ([Transaction rules](../database/transactions-and-generation.md#transaction-rules))       |
| `pnpm check:refusal-words`       | Every refusal of the API, with TypeScript's type checker, every request check of `packages/contracts`, and the language files of the app that shows it                                                 | No words in `en.json` or `bn.json`; a screen's list lacks the code; a code thrown as text; an English sentence that is not in `scripts/refusal-words-allowlist.json`, or an entry there nothing uses; a code that cannot be read, or a file with no screen                                                   | Add the words in both languages, add the code to the screen's list or to `SAID_REFUSALS`, throw it with `accountsRefusal` or `codedRefusal`, or give its type the codes it can be                                 |
| `pnpm check:date-boxes`          | The templates of the admin, the shop and the Release Console, in `.html` files and inside components, tests left out                                                                                   | A date, month or time box that can be typed into (`<input type="date">` and its kin, or a text box with a calendar) stands in a file that `scripts/date-boxes-allowlist.json` does not name; a file it names has none left; an app imports from another; a template greys a form's box                       | Use `app-date-box`, `app-range-box` or `app-period-picker` in the admin, `app-day-box` or `app-time-box` in the shop ([Dates are picked, never typed](#dates-are-picked-never-typed)). The list only gets shorter |
| `pnpm check:day-rules`           | The body, the query and the address of every route that writes, read from the built contracts, and `scripts/day-rules.json`                                                                            | A route takes a day, a month or a moment that names no date rule and no reason; a rule is named that no service asks for, or a refusal the API doesn't have; an answer is left for a day that is gone                                                                                                        | Ask `DateRulesService.check` in the route's service and name the rule in `scripts/day-rules.json`, or give the refusal or the reason there; take out an answer whose day is gone                                  |
| `pnpm check:adds-once`           | Every POST, PUT and PATCH route of the API, the kinds its services add, the cases of `savesOnce` and the pages that name a save                                                                        | A route has neither `@AddsOnce` nor a reason in `scripts/adds-once.json`, or has both; a mark whose kind no service adds; a marked route no test saves twice; an entry for a route that is gone                                                                                                              | Mark the route, add inside `addingOnce` and give it a case in `savesOnce`; a route that can't add twice gets its reason ([Saves that add something once](../backend/adds-once.md))                                |
| `pnpm check:forms-carry-copy`    | Every admin route that writes over a record, and what it takes in `packages/contracts`                                                                                                                 | A route names no copy of its record (`expectedUpdatedAt`, `revision` or `version`), or may leave it out, with no reason in `scripts/forms-carry-copy.json`; an entry for a route that is gone or names its copy by now                                                                                       | Ask for the copy and refuse an older one with `refuseOlderCopy` ([A save over a record](../backend/adds-once.md#a-save-that-writes-over-a-record))                                                                |
| `pnpm check:days`                | Tracked source under `apps/*/src`, `packages/*/src`, `scripts` and `docker` with TypeScript's parser, and the shop's and the console's templates; tests left out                                       | A day, a month or an hour read without India's zone, a day's end written as 23:59, or a shared day helper written again                                                                                                                                                                                      | Take it from the shared helpers ([A day is India's day](#a-day-is-indias-day)); a place that is right as it is goes in the allowlist with its reason                                                              |
| `pnpm check:infisical-names`     | The settings the API and packages read, `apps/api/.env.example`, the secrets inventory and the deploy files                                                                                            | A setting the code reads has no place in `docker/infisical/variable-names.json`, or the inventory, the example file, the required-secrets list and the production compose file disagree                                                                                                                      | Add the name to the inventory and the example file with the change that reads it; remove a name nothing reads                                                                                                     |
| `pnpm check:e2e-types`           | The `e2e` folder (`tsc --noEmit -p e2e/tsconfig.json`)                                                                                                                                                 | A browser test does not type-check                                                                                                                                                                                                                                                                           | Correct the type error; the folder has no lint or build step of its own                                                                                                                                           |

### Exceptions are written down

A guard with a quiet way round it stops being a rule, so every exception is visible and carries its reason:

| Exception                                             | Where                                                            | What it needs                                                            |
| ----------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------ |
| A line that quotes the short brand                    | The marker `naming-law:allow` on the line                        | Only for text that states the rule itself                                |
| A deliberate auth pattern in a browser app            | The marker `browser-auth:allow` on the line                      | A comment beside it saying why                                           |
| A literal that only looks like a law value            | The marker `law-values:allow <why>` on the line                  | The reason after the marker                                              |
| A law value waiting to move into rule data            | `scripts/law-values-allowlist.json`                              | Path, kind, line text, and why it may stay or who moves it               |
| A code shape that is right for many copies            | `scripts/single-copy-allowlist.json`                             | File, rule, symbol, the reason and who accepted it                       |
| A filter on a path that is free-form                  | `.setOptions({ strictQuery: false })` on the query               | A comment beside it saying why the path is not declared                  |
| A query the query-fields guard cannot read            | `scripts/query-fields-allowlist.json`                            | Rule, file, function, model, method, key, the reason and who accepted it |
| A read or save a step makes outside itself            | `scripts/reads-outside-steps.json`                               | The store method, the places that call it in a step, and why it is safe  |
| A way that saves more than once outside a transaction | `scripts/saves-not-whole.json`                                   | The functions, and why a stop between two saves loses nothing            |
| A route that writes and can't add twice               | `scripts/adds-once.json`                                         | The route, and why pressing Save twice adds nothing twice                |
| A refusal said as an English sentence                 | `scripts/refusal-words-allowlist.json`                           | The exception or the file with its sentences, and why it says no more    |
| A day a writing route takes without a date rule       | `scripts/day-rules.json`                                         | `free:` and the reason, or `refused:` and the service's own refusal      |
| A day or an hour read outside the shared helpers      | `scripts/days-allowlist.json`, or `days:allow <why>` on the line | Path, kind, line text and the reason                                     |
| A route that authorizes by role alone                 | `ROLE_ONLY_ROUTES` in `check-route-authorization.mjs`            | The reason; a listed route that is gone fails the guard                  |
| A permission only the server checks                   | `SERVER_ONLY_PERMISSION_CODES` in the registry                   | A reason of real length; an empty one fails the guard                    |
| An icon action that prints words another way          | The attribute `data-icon-title-ok`                               | A comment saying how the words are built                                 |

An allowlist entry is deleted with the change that makes it unnecessary; `node scripts/check-law-values.mjs --prune`, and the same with `check-single-copy.mjs`, `check-query-fields.mjs` and `check-days.mjs`, lists entries that match nothing. The other lists fail their check while such an entry stands.

## Checks outside `pnpm lint`

| Command                                                 | What it checks                                                                                       |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `pnpm typecheck`                                        | Types in every workspace                                                                             |
| `pnpm test:scripts`                                     | The repository's own scripts, with Node's test runner                                                |
| `pnpm coverage`                                         | Every workspace's tests and its 100% coverage floor                                                  |
| `pnpm format:check`                                     | Prettier formatting                                                                                  |
| `pnpm --filter @saha-textile/developer-portal validate` | Portal pages: metadata, sources, wording, links and interactive component data                       |
| `pnpm --filter @saha-textile/api check:openapi`         | The generated OpenAPI document after a route change                                                  |
| `pnpm pipeline:local`                                   | The CI stages on a developer's machine, ending with the built images running on the full local stack |

## Related pages

- [Glossary](../reference/glossary.md): the project's own words.
- [Commands](../reference/commands.md): every `pnpm` command by task.
- [Monorepo map](../architecture/monorepo-map.md): what each workspace is.
- [Testing and coverage](../backend/testing-and-coverage.md): the test layers and what CI runs.
- [Maintenance](../maintenance/overview.md): upgrades, schema changes, adding a permission.
- [Documentation contribution standard](./contribution-standard.md): how portal pages are written.
