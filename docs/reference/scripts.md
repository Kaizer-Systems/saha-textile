---
title: Repository scripts
description: A map of the scripts folder and the server's own scripts, with what each file does, how it is run and the page that explains its subject.
status: implemented
audience: [backend, operator]
last_verified: '2027-01-02'
search_keywords: scripts folder map check guards secrets deploy layout server pipeline geo spaces db accounts-e2e split-server portal release-console test-support test-report fonts speed gate bin deploy.sh receive-release observe
source_of_truth:
    - scripts
    - docker/production/bin
    - package.json
    - .github/workflows
---

# Repository scripts

The repository's own tools live in `scripts/`, and the scripts a server runs live in `docker/production/bin/`. This page maps both: what each file does, how it is started, and where its subject is explained. Most are reached through a pnpm command; [Commands](./commands.md) lists those by task. A file with no command of its own is run by a workflow, by another script, or directly with Node or Bash, as its row says.

## Rules every script follows

- **Names only.** The repository and its workflow logs are public. A script prints step names, setting names, counts and pass or fail, and never a value, an address or a container's log.
- **Report first.** A script that changes an account, a server, a bucket or a database reports what it would do until it is given its word (`--yes`, `--apply`, `--write`, `--confirm`).
- **Safe to repeat.** A second run of a deploy step, a seed, a copy or a migration finds the work done and does nothing.
- **Tested.** Each folder's `*.test.mjs` files run with `pnpm test:scripts`, which CI runs on every pull request.
- **Plain Node where a job runs bare.** The scripts a deploy job runs in a fresh checkout import no installed package.
- **India's day.** A script that needs a day or an hour takes it from `scripts/india-time.mjs`, never from the computer's clock.

## Repository guards

Each fails `pnpm lint` when its rule is broken. [Commands](./commands.md#repository-guards) says what each rejects.

| File                                    | Command                                                                                                                                                                                                                             |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/check-nitro-handlers.mjs`      | `pnpm check:nitro-handlers`                                                                                                                                                                                                         |
| `scripts/check-naming.sh`               | `pnpm check:naming`                                                                                                                                                                                                                 |
| `scripts/check-account-naming.mjs`      | `pnpm check:account-naming`                                                                                                                                                                                                         |
| `scripts/check-browser-auth.mjs`        | `pnpm check:browser-auth`                                                                                                                                                                                                           |
| `scripts/check-i18n-parity.mjs`         | `pnpm check:i18n-parity`                                                                                                                                                                                                            |
| `scripts/check-route-contracts.mjs`     | `pnpm check:route-contracts`                                                                                                                                                                                                        |
| `scripts/check-route-authorization.mjs` | `pnpm check:route-authorization`                                                                                                                                                                                                    |
| `scripts/portal/route-inventory.mjs`    | `pnpm check:route-inventory`, `pnpm docs:routes`                                                                                                                                                                                    |
| `scripts/check-permission-registry.mjs` | `pnpm check:permission-registry`                                                                                                                                                                                                    |
| `scripts/check-icon-titles.mjs`         | `pnpm check:icon-titles`                                                                                                                                                                                                            |
| `scripts/check-law-values.mjs`          | `pnpm check:law-values`, with its allowlist `scripts/law-values-allowlist.json`                                                                                                                                                     |
| `scripts/check-single-copy.mjs`         | `pnpm check:single-copy`, `pnpm report:single-copy`, with `scripts/single-copy-allowlist.json`                                                                                                                                      |
| `scripts/check-release-steps.mjs`       | `pnpm check:release-steps`                                                                                                                                                                                                          |
| `scripts/check-query-fields.mjs`        | `pnpm check:query-fields`, with its allowlist `scripts/query-fields-allowlist.json`, a file made for the first exception                                                                                                            |
| `scripts/check-steps-read-inside.mjs`   | `pnpm check:steps-read-inside`, with its list of reasons `scripts/reads-outside-steps.json`; `--all`, every place found                                                                                                             |
| `scripts/check-saves-whole.mjs`         | `pnpm check:saves-whole`, with its lists of reasons `scripts/saves-not-whole.json` and, for the Release Console, `scripts/console-saves-not-whole.json`; `--all`, every place found; `--tidy`, takes repaired places off its `toDo` |
| `scripts/check-refusal-words.mjs`       | `pnpm check:refusal-words`, with `scripts/refusal-words-allowlist.json`; `--list`, codes; `--sentences`, sentences                                                                                                                  |
| `scripts/check-date-boxes.mjs`          | `pnpm check:date-boxes`, with `scripts/date-boxes-allowlist.json`; `--list`, every box found                                                                                                                                        |
| `scripts/check-day-rules.mjs`           | `pnpm check:day-rules`, with its register `scripts/day-rules.json`; `--list`, every route with its days                                                                                                                             |
| `scripts/check-adds-once.mjs`           | `pnpm check:adds-once`, with its register `scripts/adds-once.json`; `--list`, every route that writes, with its mark or its reason                                                                                                  |
| `scripts/check-forms-carry-copy.mjs`    | `pnpm check:forms-carry-copy`, with its register `scripts/forms-carry-copy.json`; `--list`, every save over a record                                                                                                                |
| `scripts/check-days.mjs`                | `pnpm check:days`, with `scripts/days-allowlist.json`; `--list`, every place found; `--prune`, entries that match nothing                                                                                                           |
| `scripts/check-infisical-names.mjs`     | `pnpm check:infisical-names`                                                                                                                                                                                                        |

`scripts/api-controllers.mjs` is the one reader of the API's routes. The route contract check, the route authorization check, the day rules check and the route inventory all find controllers through it: any class under `@Controller` in `apps/api/src`, whatever its file is called. `scripts/code-calls.mjs` reads the API, core and the Mongo adapter together, each call with the functions it can run, for the steps check and the saves check. `scripts/kept-rows.mjs` tells the saves check whether the rows handed over after a step are the ones the step kept. `pnpm check:e2e-types` has no file here: it is TypeScript's own check of the `e2e` folder.

## Tests and measurements

| File                                     | What it does                                                                                                                                                                                          | Run by                                                 |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `scripts/coverage.mjs`                   | Runs every workspace's tests with coverage and fails a workspace below the floor                                                                                                                      | `pnpm coverage`                                        |
| `scripts/test-report/`                   | The Vitest reporter and run details that `pnpm coverage` writes for the Release Console's Coverage screen, and CI's test areas: which a change touches, the floor of one area, and the reports joined | `pnpm coverage`, CI                                    |
| `scripts/test-support/race.mjs`          | Runs several callers of one claim at the same moment and asserts that exactly one wins                                                                                                                | Imported by race tests                                 |
| `scripts/test-support/plug-puller.mjs`   | Kills one copy of an app part at a time and starts it again                                                                                                                                           | `pnpm e2e:stack -- --two-copies --pull-the-plug`       |
| `scripts/test-support/taken-ports.mjs`   | Asks whether something on this computer already answers on a port                                                                                                                                     | Imported by the browser stack                          |
| `scripts/assert-no-duplicates.mjs`       | Reads a database after a run with two of every part and lists every effect that happened twice                                                                                                        | The two-copies run; directly with Node                 |
| `scripts/accounts-e2e/`                  | Months of daily accounting work on a throwaway database, every posting and report checked against worked figures                                                                                      | `node scripts/accounts-e2e/run.mjs`                    |
| `scripts/split-server/`                  | The production images on three stand-in servers, then the drills                                                                                                                                      | `pnpm split-server:proof`                              |
| `scripts/speed-gate.mjs`                 | Lighthouse on the shop's Home in both languages, phone and computer, compared with the floor                                                                                                          | `pnpm e2e:stack -- --speed`                            |
| `scripts/speed-floor.mjs`                | The floor itself: Performance 97, Accessibility, Best Practices and SEO 100, layout shift 0                                                                                                           | Imported by both speed checks                          |
| `scripts/psi-check.mjs`                  | Google's PageSpeed Insights on real addresses, with the same floor                                                                                                                                    | The PageSpeed Insights workflow; directly with Node    |
| `scripts/local-auth-proof.sh`            | Proves the "logins required" layers of the local MongoDB and Redis on throwaway copies                                                                                                                | `pnpm local-auth:proof`                                |
| `scripts/docker-room.mjs`                | Runs an image build only while Docker has memory to spare                                                                                                                                             | `node scripts/docker-room.mjs docker build …`          |
| `scripts/production-proof.sh`            | The production stack end to end on one machine                                                                                                                                                        | `pnpm production:proof`                                |
| `scripts/check-gift-card-words-side.mjs` | Lists the gift card pictures whose words would sit on busy art, with the other side's reading                                                                                                         | `node scripts/check-gift-card-words-side.mjs [folder]` |

[Any number of copies](../maintenance/any-number-of-copies.md) explains the race tests, the two-copies run and the split-server run.

## Local services and serving

| File                                                                       | What it does                                                                   | Run by                                                                                |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| `scripts/mongo-up.sh`, `mongo-status.sh`, `mongo-down.sh`, `mongo-wipe.sh` | The local MongoDB replica set                                                  | `pnpm mongo:up`, `mongo:status`, `mongo:down`, `mongo:wipe`                           |
| `scripts/redis-up.sh`                                                      | The local Redis                                                                | `pnpm redis:up`                                                                       |
| `scripts/setup-local-https.sh`                                             | Local certificates from an authority only this machine trusts                  | `pnpm setup:local-https`                                                              |
| `scripts/stack.sh`                                                         | The full local stack: `certs`, `env`, `up`, `down`, `logs`, `status`           | `pnpm stack:*`                                                                        |
| `scripts/serve-built-frontend.mjs`                                         | Builds one app for production, serves it and rebuilds on a change              | `pnpm start:storefront`, `pnpm start:admin`                                           |
| `scripts/serve-developer-portal-persistent.mjs`                            | Builds and serves the whole portal behind its sign-in                          | `pnpm portal:persistent`                                                              |
| `scripts/validate-developer-portal.mjs`                                    | Checks every portal page's front matter, sources, links, wording and freshness | `pnpm --filter @saha-textile/developer-portal validate`, and before each portal build |

## `scripts/secrets`

One renderer and its commands. [Secrets and configuration](../operations/secrets-and-configuration.md) explains the model.

| File                                                                  | What it does                                                                                                          |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `cli.mjs`                                                             | The entry point of `pnpm secrets:status`, `pull`, `setup-local`, `release`, `generate`, `rotate` and `pnpm stack:env` |
| `inventory.mjs`                                                       | Reads the names-only inventory and the required-names file                                                            |
| `infisical.mjs`                                                       | Reads one folder of one project through the Infisical CLI, into memory                                                |
| `render.mjs`                                                          | Turns a project's values into each file's text, and builds the status report. No file or network access               |
| `pull.mjs`, `stack.mjs`, `release.mjs`, `tier-release.mjs`            | Write the developer's file, the stack's files, the local pipeline's release folder and a server's release folder      |
| `generate.mjs`, `server-secrets.mjs`, `rotate.mjs`, `local-setup.mjs` | Make secrets, fill a server project, rotate, and set up the machine's own logins                                      |
| `write.mjs`, `listing.mjs`                                            | Write-only updates and names-only listings for the Release Console's Secrets screen                                   |
| `files.mjs`                                                           | Reads and replaces the local env files that `pull` and `stack:env` keep                                               |
| `agent.mjs`                                                           | Adds the server agent's part to a release when the server has an agent key                                            |
| `github-login.mjs`                                                    | Signs a workflow job in to Infisical as its deploy identity, with no stored secret                                    |
| `test-login.mjs`                                                      | Gives a command the machine's test login for a test database                                                          |
| `names.mjs`                                                           | The comparisons behind `pnpm check:infisical-names`                                                                   |

## `scripts/deploy`

What a deploy job runs before and around the server's own scripts. [Deploy and recovery](../deployment/deploy-and-recovery.md) and [Compose and Kubernetes](../deployment/compose-and-kubernetes.md#layouts-one-server-or-several) explain the subjects.

| File                                        | What it does                                                                                                                                                                                                                                     | Run by                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| `plan-layout.mjs`                           | Checks and plans an environment's layout, and cuts one release folder per server                                                                                                                                                                 | `pnpm layout:plan`, the deploy workflow  |
| `layout-check.mjs`                          | The pull request's layout checks: `plans` and `links`                                                                                                                                                                                            | `pnpm layout:check`, CI job **Layouts**  |
| `layout/`                                   | The layout's own code: the file's reader, the parts table, the guideline checks, the plan, each server's compose file, memory fitted to a server's size, scaling, the link's settings, the firewall plan, and the split into per-server releases | Imported by the two above                |
| `deploy-layout.sh`                          | Deploys one release to a layout's servers in waves, or rolls it back                                                                                                                                                                             | The deploy workflow                      |
| `move-part.sh`                              | Moves the database, Redis or search to another server, stage by stage                                                                                                                                                                            | `pnpm layout:move`, the deploy workflow  |
| `restart-part.sh`                           | Restarts one part on one server                                                                                                                                                                                                                  | The deploy workflow's `restart` action   |
| `scale-part.sh`                             | Changes how many copies of one part run                                                                                                                                                                                                          | The Scale workflow                       |
| `traffic-copy.sh`                           | Takes one copy out of traffic, or puts it back                                                                                                                                                                                                   | The Traffic workflow                     |
| `rotate-server.sh`, `rotate-server.mjs`     | Takes a server's address out of the public names it serves, or puts it back                                                                                                                                                                      | The Rotation workflow                    |
| `find-images.sh`                            | Finds a commit's images in the registry by its code fingerprint, pinned by digest                                                                                                                                                                | The deploy workflow                      |
| `install-infisical.sh`                      | Installs the Infisical CLI at a pinned version, checked against its checksum                                                                                                                                                                     | The deploy workflow                      |
| `internal-tls.sh`                           | Makes an environment's certificate authority (`ca`), issues a link's certificate (`issue`) and checks one (`check`)                                                                                                                              | By hand once per environment; the deploy |
| `layout-lib.sh`                             | Shell functions the layout scripts share                                                                                                                                                                                                         | Sourced                                  |
| `stand-in-docker.mjs`, `stand-in-clock.mjs` | Stand in for `docker` and for a server's clock in the tests of the server scripts                                                                                                                                                                | Those tests                              |

## `scripts/server`

| File                    | What it does                                                         | Run by                                                |
| ----------------------- | -------------------------------------------------------------------- | ----------------------------------------------------- |
| `servers.mjs`           | Plans, creates and removes a server with its firewall and first boot | `pnpm server:plan`, `server:create`, `server:destroy` |
| `layout-first-boot.mjs` | Writes the first-boot file of one server of a layout                 | `pnpm layout:first-boot`                              |

## `scripts/pipeline`

| File         | What it does                                                                       | Run by                |
| ------------ | ---------------------------------------------------------------------------------- | --------------------- |
| `local.mjs`  | The six stages of the local pipeline                                               | `pnpm pipeline:local` |
| `stages.mjs` | The list of commands CI runs. A test fails when this list and the workflows differ | Imported              |

## `scripts/db` and `scripts/spaces`

| File                     | What it does                                              | Run by             |
| ------------------------ | --------------------------------------------------------- | ------------------ |
| `db/copy-database.mjs`   | Copies one shop database into another                     | `pnpm db:copy`     |
| `db/plan.mjs`            | Its decisions: the places, the refusals, the confirmation | Imported           |
| `spaces/copy-bucket.mjs` | Copies one Spaces bucket into another                     | `pnpm spaces:copy` |
| `spaces/plan.mjs`        | Its decisions                                             | Imported           |

See [Backups and restore](../operations/backups-and-restore.md#copying-data-between-environments).

## `scripts/geo`

The country, State, phone and PIN data, and the order globe's map files. None has a pnpm command: the Geo data refresh workflow runs the first two, and the map files are built and uploaded by hand.

| File                                    | What it does                                                                                                                           | Run with                                                    |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `build.mjs`                             | Builds the geo data from its pinned sources into a local folder                                                                        | `node scripts/geo/build.mjs`                                |
| `upload.mjs`                            | Publishes the data to one environment's bucket, each file under its content hash. `--check`, `--pull-previous`, `--rollback <version>` | `node --env-file=<file> scripts/geo/upload.mjs`             |
| `pin-state.mjs`, `pin-state-fixes.json` | Decide which State a PIN belongs to, with the hand-checked fixes                                                                       | Imported by the build                                       |
| `build-order-atlas.mjs`                 | Builds the order globe's map files and the postal-places reference                                                                     | `node scripts/geo/build-order-atlas.mjs`                    |
| `upload-order-atlas.mjs`                | Stores the map files in one environment's bucket, compressed, and makes the version current. `--check`                                 | `node --env-file=<file> scripts/geo/upload-order-atlas.mjs` |

## `scripts/release-console`

The Release Console's commands and the code its Mac helper runs. [Release Console](../tooling/release-console.md) explains the console.

| File                                                                                                                                                                               | What it does                                                                                       | Run by                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `up.mjs`                                                                                                                                                                           | Starts and stops the console as one container on a Mac                                             | `pnpm console:up`, `console:down`                   |
| `env.mjs`                                                                                                                                                                          | Writes the console's key file from Infisical                                                       | `pnpm console:env`                                  |
| `runner.mjs`                                                                                                                                                                       | The Mac helper: a fixed list of read-only reads and local commands, on the machine's loopback only | `pnpm console:runner`                               |
| `console-tunnel.mjs`                                                                                                                                                               | Runs the console's tunnel connector on a Mac                                                       | `pnpm console:tunnel`                               |
| `console-move.mjs`                                                                                                                                                                 | Moves the console's data between its server and a Mac                                              | `pnpm console:move`                                 |
| `reset-pin.mjs`                                                                                                                                                                    | Makes a one-time code to choose a new PIN, in the console's container                              | `pnpm console:reset-pin`                            |
| `tools-first-boot.mjs`, `first-boot.mjs`, `tools-server.mjs`                                                                                                                       | The first-boot file of the console's own server                                                    | `pnpm console:first-boot`, the console's create job |
| `tools-release.mjs`, `tools-agent.mjs`                                                                                                                                             | The files the console's own server receives in a deploy, and its agent's                           | The Deploy tools workflow                           |
| `inspect.mjs`, `mac-stats.mjs`, `tracing.mjs`, `gh-tools.mjs`, `git-branches.mjs`, `ensure-git.mjs`, `coverage-local.mjs`, `sitemap-check.mjs`, `tool-updates.mjs`                 | Read-only looks and fixed commands the Mac helper runs for the console's screens                   | The Mac helper                                      |
| `secret-names.mjs`, `secret-save.mjs`, `infisical-places.mjs`, `agent-key.mjs`, `layout-screen.mjs`, `layout-keys.mjs`, `layout-names.mjs`, `server-setup.mjs`, `github-login.mjs` | The helper's jobs behind the console's Secrets, Layout, server set-up and GitHub Connect screens   | The Mac helper                                      |

## `scripts/portal` and `scripts/ca-questionnaire`

| File                                                    | What it does                                                                                                           | Run by                                         |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `portal/build-site.mjs`                                 | The portal's one composite build: Docusaurus with Storybook, TypeDoc, the API reference and the database catalogue     | The persistent portal, the portal image and CI |
| `portal/sign-in-files.mjs`                              | The sign-in's files, their addresses, and the build step that adds them and the idle lock to the site                  | The portal's build and the persistent portal   |
| `portal/mac-door.mjs`                                   | Asks the portal's own program about each request on a Mac, and starts it                                               | The persistent portal                          |
| `portal/serve.mjs`                                      | Runs the portal's release image on a Mac                                                                               | `pnpm portal:serve`                            |
| `portal/access-config.mjs`                              | Checks the portal's access settings file against its baseline                                                          | `pnpm portal:access`                           |
| `portal/access-gate.mjs`, `site-probes.mjs`             | The portal's release gate and the list of addresses it probes                                                          | `pnpm portal:gate`                             |
| `portal/portal-release.mjs`                             | Writes the folder a portal deploy ships, and runs the gate                                                             | The Deploy tools workflow                      |
| `portal/sandbox-target.mjs`                             | Decides where the API reference's sandbox requests go                                                                  | Imported                                       |
| `portal/route-inventory.mjs`, `route-inventory-text.md` | Writes the API route inventory page from the controllers and its hand-written text                                     | `pnpm docs:routes`                             |
| `ca-questionnaire/build-word.mjs`                       | Writes a questionnaire page as a Word form                                                                             | Directly with Node                             |
| `ca-questionnaire/read-answers.mjs`                     | Reads the answers from a returned Word file                                                                            | Directly with Node                             |
| `ca-questionnaire/live-questions.mjs`                   | Writes the questions file the live questionnaire page and the portal service read                                      | The portal build and the portal service        |
| `ca-questionnaire/` (the other files)                   | What those use: the questionnaire's reader, its pictures, its follow-up boxes, its links, and the Word and zip formats | Imported                                       |

## Fonts and fallback pages

Run these only when a font changes. Each writes files that are committed.

| File                                | What it does                                                                                     | Run with                                 |
| ----------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| `scripts/self-host-fonts.mjs`       | Downloads each app's text fonts and writes the rules that serve them from the app's own address  | `node scripts/self-host-fonts.mjs [app]` |
| `scripts/split-icon-font.mjs`       | Splits the shop's icon font so a page downloads only the icons the shop uses. Needs `hb-subset`  | `node scripts/split-icon-font.mjs`       |
| `scripts/font-fallback-metrics.mjs` | Writes the shop's metric-matched fallback faces, so text does not move when the web font arrives | `node scripts/font-fallback-metrics.mjs` |
| `scripts/build-fallback-pages.mjs`  | Builds the back-in-a-moment pages the edge shows when an app cannot answer                       | The image build                          |

## The server's own scripts

`docker/production/bin/` travels inside every release. On a server the live release's copy is at `/opt/saha-textile/current/bin/`. Two of them are the only commands their SSH keys may run.

| File                 | What it does                                                                                                                                                                                                                                                                               | Run by                                             |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| `receive-release.sh` | The deploy user's only command. Takes a release, or one request: `rollback`, `restart`, `scale`, `traffic`, `rotation`, `wave`, `undo`, `retire`, `move`, `status`, `layout`, `address`                                                                                                    | The deploy job, over SSH                           |
| `observe.sh`         | The observer's only command. Answers read-only requests: `containers`, `logs` (each line masked), `releases`, `disk`, `db-report`                                                                                                                                                          | The Release Console, over SSH                      |
| `deploy.sh`          | Deploys one release on one server. `--check-only` checks the folder and starts nothing                                                                                                                                                                                                     | `receive-release.sh`                               |
| `deploy-wave.sh`     | One wave of a layout's deploy on this server                                                                                                                                                                                                                                               | `receive-release.sh`                               |
| `rollback.sh`        | Puts the previous release back. Code and settings, not data                                                                                                                                                                                                                                | `receive-release.sh`; by hand                      |
| `backup.sh`          | The encrypted backup of the database and Redis                                                                                                                                                                                                                                             | The nightly timer, `deploy.sh`, a move; by hand    |
| `backup-check.sh`    | Reports a production backup that is too old, or was never made, the way a failed one is reported                                                                                                                                                                                           | `reboot-check.sh`, every 10 minutes                |
| `restore.sh`         | Replaces the shop's database with one backup: reads the copy to its end, stops the apps, saves the database as it stands, replaces it and starts the shop. `restore.sh pause` and `restore.sh resume` do it for a server that runs only the apps; `restore.sh search` rebuilds search only | By hand                                            |
| `restart.sh`         | Restarts one part of the live release, each copy in turn                                                                                                                                                                                                                                   | `receive-release.sh`                               |
| `scale.sh`           | Changes how many copies of one part run                                                                                                                                                                                                                                                    | `receive-release.sh`                               |
| `traffic.sh`         | Takes one copy out of traffic, or puts it back                                                                                                                                                                                                                                             | `receive-release.sh`                               |
| `move-step.sh`       | One step of moving a data part between servers                                                                                                                                                                                                                                             | `receive-release.sh`                               |
| `renew-certs.sh`     | Gets or renews a public certificate for an environment not behind Cloudflare                                                                                                                                                                                                               | A deploy, and the server's daily timer             |
| `reboot-check.sh`    | Runs `backup-check.sh` and `boot.sh --check`, has a Redis Sentinel that holds a copy for down sign in again, then reboots the server in its slot once a pending reboot has waited 7 days                                                                                                   | The server's 10-minute timer                       |
| `boot.sh`            | Brings every part of the live release back after any start of the server, checks each, and reports one that is not back                                                                                                                                                                    | `saha-textile-boot.service`, `restore.sh`; by hand |
| `scaler-host.sh`     | The root half of the server's scaler: writes what runs, and carries out the scaler's requests under the server's lock                                                                                                                                                                      | A systemd unit                                     |
| `env-lock.sh`        | Takes, renews and gives back the environment's change and backup locks                                                                                                                                                                                                                     | Sourced                                            |
| `lib.sh`             | Functions the others share: Compose for one release, the edge's lists of copies, the side-by-side swap, secret owners                                                                                                                                                                      | Sourced                                            |
| `mongo-members.js`   | Prepares the database's login and keeps a replica set's members as the layout lists them                                                                                                                                                                                                   | `lib.sh`, in the database's own shell              |

## Adding a script

1. Put it in the folder of its subject, with a header comment that says what it does, how it is run and what it prints.
2. Keep decisions apart from effects: a module of pure functions with a `*.test.mjs` beside it, and a thin entry point that reads and writes. `pnpm test:scripts` lists the folders it runs; add a folder there when it is the first test in it.
3. Give it a pnpm command in the root `package.json` when a person runs it, and add the command to [Commands](./commands.md).
4. Print names and outcomes only.
5. When CI runs it, add the command to `scripts/pipeline/stages.mjs`, or the script test that compares that list with the workflows fails.

## Related pages

- [Commands](./commands.md)
- [Secrets and configuration](../operations/secrets-and-configuration.md)
- [Deploy and recovery](../deployment/deploy-and-recovery.md)
- [Release pipeline](../deployment/release-pipeline.md)
