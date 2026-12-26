---
title: Secrets and configuration
description: Where every setting comes from in each way the shop runs, how Infisical projects become the files each place reads, and how to check, generate, rotate and add a setting.
status: implemented
audience: [operator, backend]
last_verified: '2026-12-26'
search_keywords: infisical secrets configuration settings folders api backup infrastructure deployment renderer release folder api.env release.env secrets:status secrets:pull secrets:generate secrets:rotate grace previous key allow blank deploy identity config.json runtime config names only inventory variable-names required-secrets
source_of_truth:
    - docker/infisical/variable-names.json
    - docker/production/required-secrets.txt
    - scripts/secrets
    - scripts/check-infisical-names.mjs
    - apps/api/src/config/app-config.ts
    - apps/api/src/config/deployment-hardening.ts
    - apps/storefront/src/app/core/config/runtime-config.ts
    - apps/admin/src/app/core/config/runtime-config.ts
    - docker/production/bin/deploy.sh
    - docker/production/compose.yaml
    - .github/workflows/deploy.yml
---

# Secrets and configuration

Every setting the shop runs with is kept in one place, Infisical, and reaches each running part as a file written by one renderer. The repository holds the names of the settings and never a value. This page is for the operator who fills, checks and rotates settings, and for the developer who adds one. The settings themselves are listed in [Environment variables](./environment-variables.md).

## How it fits together

```mermaid
flowchart LR
    I[("Infisical<br/>one project per tier")] --> R["The renderer<br/>scripts/secrets"]
    N["Names-only inventory<br/>variable-names.json<br/>required-secrets.txt"] --> R
    R --> D["apps/api/.env<br/>pnpm dev"]
    R --> S["docker/stack/env/<br/>the full local stack"]
    R --> F["A release folder<br/>secrets/ and release.env"]
    F --> A["API and worker<br/>api.env"]
    F --> X["MongoDB, Redis, search<br/>one file each"]
    F --> P["Storefront and admin<br/>public config.json"]
```

Four rules hold everywhere:

- **One source.** A value is changed in Infisical and nowhere else. Every written file says so in its first lines.
- **Names in the repository, values outside it.** `docker/infisical/variable-names.json` lists every name each project may hold. `pnpm check:infisical-names` keeps that list equal to what the code reads.
- **One renderer.** The same code writes a developer's file, the local stack's files and a server's release folder, so a file has the same shape in each place.
- **Names only in output.** Every command prints setting names, file names and counts. No command prints a value, so its output is safe to paste into a pull request or a log.

## Projects

Each tier has its own Infisical project, so access to one tier gives no access to another.

| Tier key      | Project                    | Environment | Used by                                                                            |
| ------------- | -------------------------- | ----------- | ---------------------------------------------------------------------------------- |
| `local`       | `saha-textile-local`       | `dev`       | A developer machine: `pnpm dev`, the full local stack and the local pipeline       |
| `development` | `saha-textile-development` | `dev`       | A development server                                                               |
| `staging`     | `saha-textile-staging`     | `staging`   | The staging servers                                                                |
| `production`  | `saha-textile-production`  | `prod`      | The production servers                                                             |
| `tools`       | `saha-textile-tools`       | `prod`      | The Release Console and the developer portal. Not a shop tier: no release reads it |

`development`, `staging` and `production` are the server tiers. Commands that write or release a server's settings accept only those three.

## Folders

Every shop project uses the same four folders. The renderer reads these and no others.

| Folder            | Holds                                                                                                                                                                                | Becomes                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| `/api`            | The API's and worker's settings, one entry per name                                                                                                                                  | `secrets/api.env`, and the two password files written from it |
| `/backup`         | The backup bucket, its endpoint and key pair, and the `age` public key                                                                                                               | `secrets/backup.env`                                          |
| `/infrastructure` | Whole files: the replica-set keyfile, the database administrator's name and password, `meilisearch.toml`, and optionally certificates, the monitor password and the zone's DNS token | One file each in `secrets/`                                   |
| `/deployment`     | Public hosts and edge settings                                                                                                                                                       | `release.env`                                                 |

Other folders hold values the shop's own files never carry. `pnpm secrets:status` reports each one, and the names check confirms that the code folder named for it reads every name.

| Folder                   | Projects     | Holds                                                                                                                                                             | Read by                                     |
| ------------------------ | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `/servers/<server>`      | Server tiers | One folder per server: its SSH host, host key, private address and deploy key in a layout of several servers, and its server agent's key and Access service token | `scripts/deploy`, `scripts/secrets`         |
| `/release-console-agent` | Server tiers | The console's address, shared by every agent of the project                                                                                                       | `scripts/secrets`                           |
| `/internal-tls`          | Server tiers | The environment's own certificate authority, for the links between its servers                                                                                    | `scripts/deploy`                            |
| `/github-actions`        | `local`      | The master copy of keys that only GitHub Actions workflows use                                                                                                    | `.github/workflows`, as repository secrets  |
| `/release-console`       | `tools`      | The Release Console's own keys                                                                                                                                    | `apps/release-console-api/src`              |
| `/tools`                 | `tools`      | The console's server settings, its tunnel token and push key pair, and the developer portal's names                                                               | `scripts/release-console`, `scripts/portal` |

## The inventory

Two files in the repository say what each project must hold. Neither holds a value.

| File                                     | Key                                                       | Meaning                                                                                                  |
| ---------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `docker/infisical/variable-names.json`   | `projects`                                                | Each tier's project name and environment                                                                 |
|                                          | `apiVariables`                                            | Every name `/api` may hold                                                                               |
|                                          | `developmentOnlyApiVariables`                             | Names for a developer machine; never written into a release                                              |
|                                          | `composeProvidedApiVariables`                             | Names Compose sets on a server from a host (`SHOP_ORIGIN`, `ADMIN_ORIGIN`), so `api.env` leaves them out |
|                                          | `releaseWrittenApiVariables`                              | Names the release writes itself (`RELEASE_ALLOWED_BLANK`); an Infisical entry with that name is refused  |
|                                          | `backupVariables`, `deploymentVariables`                  | The names of `/backup` and `/deployment`                                                                 |
|                                          | `infrastructureSecretFileNames`                           | The four files every release must carry                                                                  |
|                                          | `optionalInfrastructureFileNames`, `certificateFileNames` | Files a release carries when they are filled                                                             |
|                                          | `carriedInfrastructureNames`                              | An `/infrastructure` name carried as a file (`CLOUDFLARE_DNS_TOKEN` as `secrets/cloudflare-dns-token`)   |
|                                          | `derivedSecretFiles`, `derivedDeploymentVariables`        | Files and `release.env` names written from an `/api` setting, so each value is stored once               |
|                                          | `serverFolder`, `otherFolders`                            | The names of `/servers/<server>` and of the folders the shop never reads                                 |
| `docker/production/required-secrets.txt` | One name per line                                         | The names that must have a value in `secrets/api.env` before a deploy starts                             |

A name in `required-secrets.txt` may carry two tags:

| Tag                | Meaning                                                                                                                                                        |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server-only`      | Required on every server, and not for a release on a developer machine (`DEPLOY_ENV=local`), where the API logs a message instead of sending it                |
| `may-deploy-blank` | A server deploy may go ahead with it blank, and only when the deploy names it. See [Deploying with a provider key blank](#deploying-with-a-provider-key-blank) |

## Where each way of running reads its settings

| Way of running                     | Command that writes the files                      | Reads                                                                     | Writes                                                               |
| ---------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Development servers                | `pnpm dev` (refreshes first), `pnpm secrets:pull`  | `local`, folder `/api`                                                    | `apps/api/.env`, with the developer's own overrides file laid on top |
| The machine's own services         | `pnpm secrets:setup-local`                         | Nothing: it makes values                                                  | `docker/dev-secrets/`, and blank service settings in the API's file  |
| The full local stack               | `pnpm stack:env`                                   | `local`, folders `/api` and `/infrastructure`                             | `docker/stack/env/`                                                  |
| The local pipeline                 | `pnpm pipeline:local`, stage `release`             | `local`, all four folders                                                 | A release folder under `.local-release/releases/`                    |
| A server deploy                    | `pnpm secrets:release`, run by the deploy workflow | The tier's four folders, `/servers/<server>` and `/release-console-agent` | The release folder the job ships to the server                       |
| The Release Console on a Mac       | `pnpm console:env`                                 | `tools`, folders `/release-console` and `/tools`                          | The console's key file under `docker/release-console/env/`           |
| The console and portal on a server | The Deploy tools workflow                          | `tools`, folders `/tools` and `/release-console`                          | The key and token files on the tools server                          |
| CI                                 | None                                               | Nothing from Infisical: tests run on values made for the run              | Nothing                                                              |

Details for a developer machine, including the overrides file and the local logins, are in [Local development](../getting-started/local-development.md#environment-and-services).

### Signing in

- **A person** signs in once with the Infisical CLI (`infisical login`). Every `secrets:*`, `stack:env`, `console:env` and copy command reads with that login.
- **A deploy job** has no stored secret. `scripts/secrets/github-login.mjs` asks GitHub for the job's own identity token and exchanges it for an Infisical token that lasts 15 minutes. Infisical accepts the token only from a job running in the matching GitHub environment, which waits for its reviewer first, and the identity may only read its own project. The token is masked in the log and passed to the later steps as `INFISICAL_TOKEN`.
- **A server** never signs in to Infisical. It receives a finished release folder.

When Infisical cannot be reached, the CLI answers from its copy of the last successful read, and the command says so. A value Infisical returns as hidden stops the read; it is never taken as blank.

## What a release folder carries

`pnpm secrets:release -- <tier> --images <file> --out <empty folder>` writes the folder once, into an empty folder, and never over an existing file.

| Path                                                                                      | Written from                                                                                                                                             |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `secrets/api.env`                                                                         | `/api`, without blank, development-only and Compose-set names                                                                                            |
| `secrets/backup.env`                                                                      | `/backup`                                                                                                                                                |
| `secrets/mongo-keyfile`, `mongo-root-username`, `mongo-root-password`, `meilisearch.toml` | `/infrastructure`, each exactly as stored                                                                                                                |
| `secrets/mongo-app-password`, `secrets/redis-password`                                    | `/api/MONGODB_PASSWORD` and `/api/REDIS_PASSWORD`, so each password is kept once                                                                         |
| `secrets/mongo-monitor-password`, `secrets/cloudflare-dns-token`                          | `/infrastructure`; always present, empty when blank                                                                                                      |
| `secrets/origin.pem`, `origin.key`, `origin-ca.pem`, `cloudflare-client-ca.pem`           | `/infrastructure`, only the ones that are filled                                                                                                         |
| `release.env`                                                                             | `/deployment`, the image digests from the images file, `DEPLOY_ENV`, `EDGE_PORT`, `SAHA_TEXTILE_ROOT`, and the two public sign-in ids copied from `/api` |
| `allowed-blank.txt`                                                                       | The required names this deploy left blank on purpose, when there are any                                                                                 |
| `rotation.txt`                                                                            | Present when the deploy was started with rotation                                                                                                        |
| `agent/`                                                                                  | The server agent's Compose part and settings, only when the server has an agent key                                                                      |
| `compose.yaml`, `nginx/`, `bin/`, `required-secrets.txt`                                  | Copied from `docker/production/`                                                                                                                         |

`MEILISEARCH_API_KEY` is never in a server's `/api`: the deploy works the API's search key out on the server from the search server's master key.

Files are written `0644` inside `0700` folders. On the server the deploy then gives each file to the user its container runs as, readable by that user alone; [Deploy and recovery](../deployment/deploy-and-recovery.md#release-folders) lists the owners.

### What the renderer refuses

The folder is not written when any of these is true. Each message names the setting.

- A required name is blank in `/api`, and the deploy did not name it as allowed blank.
- `/api` or another folder holds a filled name the inventory does not know. A blank unknown name earns a note that it can be deleted.
- `MONGODB_URI` is set: a release uses the separate `MONGODB_*` settings.
- An `/infrastructure` file is blank, the keyfile is not 6 to 1,024 base64 characters, or `meilisearch.toml` has no `master_key` line.
- `origin.pem` and `origin.key` are not filled together, or a certificate file is not PEM.
- A value could be misread by a shell script, Docker or Compose: a setting those read raw must hold no space, quote, `#`, backslash or `$`.
- A file or `release.env` name that is written from an `/api` setting is also stored in `/infrastructure` or `/deployment` with a different value. A stored copy that is blank or equal earns a note that it can be deleted.
- In production, any `/backup` name is blank.
- `DEPLOY_ENV` in `/api` differs from the tier being released.

The deploy then runs `bin/deploy.sh --check-only` on the folder before it leaves the runner, and again on the server. That check also compares the addresses kept both as a URL and as a host, which must agree: `SITE_URL` with `STOREFRONT_HOST`, `ADMIN_URL` with `ADMIN_HOST`, `API_URL` with `API_HOST`, `SPACES_CDN_URL` with `CDN_HOST`, `SPACES_ENDPOINT` with `SPACES_HOST`, and `ADMIN_APP_URL` with `ADMIN_URL`.

## What reaches each part

| Part                        | Receives                                                                                                                                    |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| API and worker              | `api.env`, mounted read-only at `/run/secrets/api.env` and read through `DOTENV_CONFIG_PATH`. Compose adds `SHOP_ORIGIN` and `ADMIN_ORIGIN` |
| MongoDB, Redis, Meilisearch | Their own files, from the server's `data-secrets/` folder                                                                                   |
| Storefront page server      | The public config as one line of JSON (`SAHA_TEXTILE_PUBLIC_CONFIG`), and one server-only key, `SHOP_SERVER_TOKEN`, when it is set          |
| Storefront in the browser   | `/config.json`, served by the edge                                                                                                          |
| Admin                       | `/config.json`, mounted into its container                                                                                                  |
| Backup and check tools      | `backup.env`                                                                                                                                |

Mounted files keep values out of `docker inspect`. The API validates its settings once at start with zod and exits with a list of problems when a server's settings are unsafe; see [Deployment hardening](../backend/composition-and-adapters.md#deployment-hardening).

### The browser apps' public config

Neither browser app has a secret, and nothing is built into a bundle per environment. Each loads `/config.json` when it starts. The deploy writes both files from `release.env`.

| Field            | Storefront | Admin | From                                                |
| ---------------- | ---------- | ----- | --------------------------------------------------- |
| `apiUrl`         | Yes        | Yes   | `API_URL`                                           |
| `siteUrl`        | Yes        | Yes   | `SITE_URL`                                          |
| `adminUrl`       |            | Yes   | `ADMIN_URL`                                         |
| `defaultLocale`  | Yes        |       | Always `en`; the shop's languages come from the API |
| `googleClientId` | Yes        |       | `/api/GOOGLE_OAUTH_CLIENT_ID`, a public id          |
| `facebookAppId`  | Yes        |       | `/api/FACEBOOK_OAUTH_APP_ID`, a public id           |
| `mapsUrl`        |            | Yes   | `SPACES_CDN_URL` followed by `/maps/order-atlas`    |

On any host that is not local, an app refuses to start when its config is missing or names a local address, because every call would otherwise go to `localhost`. The storefront makes one exception: an installed app that is offline starts with what it has. The deploy checks that both files parse and name the right API before it marks a release live.

## Commands

Arguments follow `--`, as in `pnpm secrets:status -- staging`.

| Command                                                                                                              | What it does                                                                                                                               |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm secrets:status [-- <tier>]`                                                                                    | Per project and folder: how many entries are filled, which names are missing, misspelt or due for deletion, and whether a release is ready |
| `pnpm secrets:pull [-- --dry-run \| --replace]`                                                                      | Rewrites the developer's API file from `local`, folder `/api`                                                                              |
| `pnpm secrets:setup-local [-- --monitor-only]`                                                                       | Gives the machine's own MongoDB, Redis and search real logins, in the shape a server has                                                   |
| `pnpm stack:env`                                                                                                     | Writes the full local stack's files                                                                                                        |
| `pnpm secrets:generate -- <tier> [--write] [--replace-shared]`                                                       | Fills a server project's own secrets and plain server settings                                                                             |
| `pnpm secrets:rotate -- <tier> --names <ids> [--no-grace] [--clear-previous] [--json]`                               | Writes replacement values for a server project's secrets                                                                                   |
| `pnpm secrets:release -- <tier> --images <file> --out <folder> [--allow-blank NAME] [--rotate [--restart-database]]` | Writes a server's release folder. The deploy workflow runs it                                                                              |
| `pnpm check:infisical-names`                                                                                         | Fails when the inventory and the code disagree. Part of `pnpm lint`                                                                        |

`dev` is not a tier key, because it could mean a developer machine or a development server: `pnpm secrets:status -- dev` is refused. Use `local` or `development`.

## Generating a server project's secrets

`pnpm secrets:generate` runs once per server project, on the operator's machine, before that server's first deploy. A deploy job never makes a secret, and a release never makes one again.

1. Run `pnpm secrets:generate -- staging`. It reports, by name, what it would do and writes nothing.
2. Read the report (below), then run it again with `--write`.
3. It reads the project back and confirms that every written name holds its value.
4. Copy the generated values from the Infisical dashboard into the operator's password manager. The Infisical plan in use keeps no history of a value.
5. Fill what the report lists as still yours, then check with `pnpm secrets:status -- staging`.

| Line in the report                    | Meaning                                                                                                                                                                                                                                                                                                  |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Made                                  | A blank secret that gets a random value: `MONGODB_PASSWORD`, `REDIS_PASSWORD`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `CSRF_SECRET`, `MAILBOX_TOKEN_KEY`, `EDOC_KEYS_KEY`, `PAYROLL_PII_KEY`, and the `/infrastructure` keyfile, administrator password, monitor password and `meilisearch.toml`     |
| Server settings set                   | A blank plain setting that gets the value every server runs with: `NODE_ENV`, `DEPLOY_ENV`, `PORT`, `COOKIE_SECURE`, `TRUST_PROXY`, `CLIENT_IP_HEADER`, `NOTIFICATION_PROVIDER`, the MongoDB, Redis and search hosts and ports, `MONGODB_REPLICA_SET`, the tier's database name, and the two login names |
| Already its own, kept                 | A filled value. Nothing filled is overwritten                                                                                                                                                                                                                                                            |
| Still this computer's value           | A value equal to the `local` project's. `--replace-shared` gives the server its own; do this only before the server holds data                                                                                                                                                                           |
| Filled, but not the server shape      | A plain setting that differs from the expected value. It is reported and left alone                                                                                                                                                                                                                      |
| Still yours before a deploy           | Required names that are still blank: the domains, the MSG91 key, the Spaces keys and the CDN address                                                                                                                                                                                                     |
| Still yours before production backups | Blank `/backup` names, in production                                                                                                                                                                                                                                                                     |

Values come from the operating system's secure random source: hex for passwords and signing secrets, base64 for the keyfile and the 32-byte sealing keys.

## Rotating a secret

`pnpm secrets:rotate` writes a replacement value to Infisical. The Release Console's rotation screen runs the same command.

| Id              | Changes                                      | Reaches the server by  |
| --------------- | -------------------------------------------- | ---------------------- |
| `sign-in`       | `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` | An ordinary deploy     |
| `csrf`          | `CSRF_SECRET`                                | An ordinary deploy     |
| `mailbox`       | `MAILBOX_TOKEN_KEY`                          | An ordinary deploy     |
| `edocs`         | `EDOC_KEYS_KEY`                              | An ordinary deploy     |
| `mongo-app`     | `MONGODB_PASSWORD`                           | A deploy with rotation |
| `mongo-root`    | `/infrastructure/mongo-root-password`        | A deploy with rotation |
| `mongo-monitor` | `/infrastructure/mongo-monitor-password`     | A deploy with rotation |
| `redis`         | `REDIS_PASSWORD`                             | A deploy with rotation |
| `search`        | `/infrastructure/meilisearch.toml`           | A deploy with rotation |
| `keyfile`       | `/infrastructure/mongo-keyfile`              | A deploy with rotation |

### A planned change

1. Run `pnpm secrets:rotate -- staging --names sign-in,csrf`.
2. For the sign-in, CSRF, mailbox and e-document keys, the old value moves to `<NAME>_PREVIOUS`. The API still accepts a previous key, so nobody is signed out, no mailbox needs connecting again, and a value sealed with the old key is sealed again under the current one when it is next read.
3. Deploy. For a database, Redis or search id, start the deploy with rotation (`rotate`, and `restart_database` to use a keyfile at once). A deploy without it is refused before anything changes, because the apps would get a password the service never saw. [Deploy and recovery](../deployment/deploy-and-recovery.md#secrets) describes how each running service is changed and put back on a failure.
4. Copy the replacement values into the password manager.
5. After 30 days, run `pnpm secrets:rotate -- staging --clear-previous` and deploy, which blanks every kept key.

### After a leak

Add `--no-grace`. The previous key is left blank, so sessions and tokens signed with the leaked key stop at once. Rotating `csrf` this way signs everyone out, because that secret also keys stored sessions, guest carts and one-time codes. The command then records the time in `SESSIONS_RESET_AT`, and the sign-in pages explain the sign-out for 30 days. Deploy a fix forward: a rollback brings back the values rotated since.

### Rules

- A blank value has nothing to rotate and is refused. A blank mailbox key means Gmail mailboxes are off.
- `PAYROLL_PII_KEY` is made once and is not offered for rotation. The API keeps no previous key for it, so a replacement would leave the numbers sealed under the old one unreadable. They stay stored, and open again with the old key.
- `OPS_SEAL_KEY` has a previous slot (`OPS_SEAL_KEY_PREVIOUS`) that the API honours; the command has no id for it, so it is changed by hand in Infisical.
- The database administrator's name cannot change on a running database.
- A key copied to GitHub's repository secrets (the Spaces keys the geo refresh uses) is updated there as well.

## Deploying with a provider key blank

A server can come up for browsing before a provider key exists. Only the names tagged `may-deploy-blank` qualify: `MSG91_AUTH_KEY`, and `SPACES_KEY`, `SPACES_SECRET` and `SPACES_BUCKET` together.

1. Start the deploy naming each blank key (`--allow-blank NAME`, or the Release Console's deploy form).
2. The release records the names really left blank in `allowed-blank.txt` and in the API's `RELEASE_ALLOWED_BLANK`. A named key that has a value is deployed with its value.
3. `deploy.sh` skips exactly those names and refuses a record that names anything untagged.
4. The API starts, skips those start-up checks, and refuses that service's work instead: every message is recorded as failed, so no sign-in code or email goes out, and every media call fails.

Any other required name can never be blank. `pnpm secrets:status` lists which blank names a deploy could allow.

## Adding a setting

1. Read it in the API's config schema (`apps/api/src/config/app-config.ts`) with zod, with a safe default or as optional. A group that only works whole (a key with its secret) gets a rule that refuses half of it.
2. Add the name to `apiVariables` in `docker/infisical/variable-names.json`, or to `developmentOnlyApiVariables` when no server may ever hold it.
3. If a deploy must not start without it, add it to `docker/production/required-secrets.txt` and to `requiredApiVariablesByCurrentDeploymentValidator`, and add the check to `apps/api/src/config/deployment-hardening.ts`.
4. Add the entry to each Infisical project, then run `pnpm secrets:status`.
5. Run `pnpm check:infisical-names` and add the setting to [Environment variables](./environment-variables.md).

`pnpm check:infisical-names` fails when the code reads a name the inventory lacks, when the inventory lists a name nothing reads, when `required-secrets.txt` and the inventory's required list differ, when a required name is development-only, or when the secret and certificate files `deploy.sh` checks differ from the inventory's.

A browser app never gets a setting this way. A public value goes into the `config.json` the deploy renders; a secret stays in the API.

## Limitations

- The Infisical plan in use keeps no history: a write replaces a value for good. The password manager holds the master copy of each environment's secrets.
- The `development` tier has a project and a release path. The inventory records no deploy identity for it, so a deploy job cannot read that project until one is added.
- The Release Console on its own server has no Infisical identity. The Deploy tools workflow writes its key file, and writes to a server's `/servers/<server>` folder are made from the operator's machine.
- `/infrastructure/meilisearch.toml` holds the search server's whole configuration, so rotating `search` restarts the search server for a few seconds.

## Related pages

- [Environment variables](./environment-variables.md)
- [Backups and restore](./backups-and-restore.md)
- [Local development](../getting-started/local-development.md)
- [Deploy and recovery](../deployment/deploy-and-recovery.md)
- [Security and identity](../backend/security-and-identity.md#key-rotation)
- [Release Console](../tooling/release-console.md)
