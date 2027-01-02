---
title: Secrets and rotation
description: The Run › Controls › Secrets screen; reading an environment's secret names without a value, saving drafts into Infisical, writing a GitHub environment secret, Actions variables, and rotating passwords and keys with or without a grace period.
status: implemented
audience: [operator, backend]
last_verified: '2027-01-02'
search_keywords: release console secrets infisical names never values all set missing stale drafts save write a secret github environment actions variables rotate grace previous leak schedule deploy and rotate remove the old keys secrets:rotate
source_of_truth:
    - apps/release-console/src/app/screens/secrets-screen.ts
    - apps/release-console/src/app/screens/rotate-screen.ts
    - apps/release-console/src/app/data/secret-drafts.ts
    - apps/release-console-api/src/local/local.controller.ts
    - apps/release-console-api/src/projects/rotation.controller.ts
    - apps/release-console-api/src/products/extras.ts
    - apps/release-console-api/src/products/gh-more.ts
    - scripts/release-console/secret-names.mjs
    - scripts/release-console/secret-save.mjs
    - scripts/release-console/infisical-places.mjs
    - scripts/secrets/listing.mjs
    - scripts/secrets/write.mjs
    - docker/infisical/variable-names.json
    - packages/release-console-contracts/src/secrets-place.ts
---

# Secrets and rotation

**Run › Controls › Secrets** shows which secret names an environment has, lacks or leaves empty, and never a value. From the same screen the operator writes values into Infisical, writes a secret into a GitHub environment and rotates passwords and keys. A repository's **Secrets · Infisical Cloud** menu group opens the same screen.

How the platform's own configuration is organised in Infisical is described in [Deploy and recovery](../../deployment/deploy-and-recovery.md#secrets).

## The tabs

| Tab                   | What it does                                                                  |
| --------------------- | ----------------------------------------------------------------------------- |
| **All set**           | The place's names as chips and a ring of how many of the needed names are set |
| **Missing + stale**   | Only the names that need a value                                              |
| **Write a secret**    | Writes one secret into a GitHub environment                                   |
| **Actions variables** | Adds, changes or deletes a GitHub Actions variable                            |
| **Rotate**            | Makes fresh values for a server environment's passwords and keys              |

## Reading names

The screen reads one environment at a time: the environment switch at the top decides what is read, and only while that tab is open.

### What is read

What it reads is that environment's own "reads secrets from" setting in its repository: the manager and place chosen in the wizard or in Project settings › Repositories. The console API looks the place up from the stored repository, never from what the browser sends.

| The place                                                                                                | What the screen shows                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One of the projects in `docker/infisical/variable-names.json`                                            | The names compared with the ones that file expects. Missing names show, and listed names can take a value                                                                         |
| Any other Infisical project                                                                              | Found by name through `infisical secrets-manager projects get` and read only: the place's folder and the folders directly inside it, names as found, nothing expected or writable |
| The console's own project (`saha-textile-tools/prod`)                                                    | That project's folders, `/tools` and `/release-console`, against the name list                                                                                                    |
| Another manager (self-hosted Infisical, AWS, Google, Azure, Doppler, Vault, GitHub, files on the server) | A note that the Secrets screen is not available for that manager                                                                                                                  |
| No manager, or no readable place                                                                         | A note, with a link to the repository's settings                                                                                                                                  |

Each server's `/servers/<server>` folder is listed too, both those in Infisical and those the environment's layout names. A layout server needs `SSH_HOST`, `SSH_KNOWN_HOSTS`, `PRIVATE_IP` and `DEPLOY_SSH_KEY`.

### How it is read

The Mac helper runs `scripts/release-console/secret-names.mjs` in its own process, because the Infisical command line blocks. It lists names through `scripts/secrets/listing.mjs`, which drops every value inside. The answer is kept for a minute. Infisical's command line gives no change dates, so none are shown.

### The All set tab

The tab opens with the place's names as chips: green set, red missing, grey optional and unset. A required name left empty counts as missing. A ring shows how many of the needed names are set. Each name per folder reads as set, empty, missing or not read.

### Filling in the places

When the repository is the one the Mac helper's checkout belongs to and its environments name no place, the screen offers the name list's places and fills them in with one click on **Use these**, adding Infisical Cloud to the repository's secrets managers when it is missing:

| Environment | Place                          |
| ----------- | ------------------------------ |
| Local       | `saha-textile-local/dev`       |
| Staging     | `saha-textile-staging/staging` |
| Production  | `saha-textile-production/prod` |

**Use these** saves against the copy of the repository the screen was showing. When somebody else changed the repository since, nothing is saved and the project is read again.

## Saving values into Infisical

Values can be written from the same screen, for a place in the name list only.

1. In the row of a name the inventory lists for that folder, type the value. It waits as a draft in the page's memory. A counter shows the waiting drafts with **Discard all** and **Save**.
2. Press **Save**. One dialog lists the names by folder with the warning that Infisical's free plan keeps no history, so the value belongs in NordPass first.
3. For an environment that runs on a server, type its name (the name is a chip that copies itself on a click). One on this computer needs no name.
4. Pass the device check. One check covers the batch and is done before anything leaves the console.

What happens next:

- The Mac helper hands the batch, with the environment's place, on standard input to `scripts/release-console/secret-save.mjs`.
- That script refuses a place outside the name list or a folder outside the place, then uses `applySecretChanges` from `scripts/secrets/write.mjs`: the whole batch is checked first, then each folder is written with your login.
- Results show per folder. A folder that failed keeps its drafts.
- The audit records the project, environment, folder and names only.

A draft is never stored in the browser, a link or a log. It is dropped when the console locks or the page closes (closing asks first).

## Write a secret into a GitHub environment

**Write a secret** writes one secret into a GitHub environment: the environment, the name (`DEPLOY_SSH_KEY`, `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`, `INFISICAL_CLIENT_SECRET`, or another name in capital letters, digits and `_`) and the value, typed into a hidden box.

The value goes from the page to the console API, to the Mac helper, to `gh secret set` on its standard input. It is never kept, and the audit keeps the name only.

**Actions variables** adds, changes or deletes a variable of the repository or of one GitHub environment. A variable's value is visible to anyone who can read the repository, so it is not for secrets.

## Rotate

**Rotate** changes values for a server environment.

1. Pick the values.
2. Pick why. **On a schedule** keeps the old sign-in, CSRF, mailbox and e-invoice and e-way bill keys for 30 days under `<NAME>_PREVIOUS`, so nobody is signed out. **After a leak** drops them at once.
3. Press **Make new values**, type the environment's name and pass the device check.

The Mac helper then runs `pnpm secrets:rotate -- <tier> --names <ids> [--no-grace] --json`, which makes the values and writes them into Infisical. The console keeps names and dates only.

| Value                                                             | What happens                                                                                                                          |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Database app, administrator and monitor passwords, Redis password | Changed on the running service before the switch, no pause                                                                            |
| Search master key                                                 | Search restarts, a few seconds                                                                                                        |
| Database keyfile                                                  | Used from the database's next restart, or restarted at once (about 20 s)                                                              |
| Sign-in keys and CSRF key, mailbox key                            | Kept 30 days on a schedule; after a leak everyone signs in again, and each Gmail mailbox is connected again                           |
| E-invoice and e-way bill keys (`EDOC_KEYS_KEY`)                   | Kept 30 days on a schedule, nothing to reconnect; after a leak the paths' keys are typed again in Settings › E-invoice and e-way bill |

### The deploy that carries a rotation

Database, Redis and search values wait for a deploy with rotation.

- Live deploy lists them under **Rotate secrets in this deploy** and its button becomes **Deploy and rotate** (`deploy.yml` with `rotate`, and `restart_database` when ticked).
- A successful run clears the list.
- Without rotation the server refuses a release whose data-service secrets changed. Live deploy names them in words and offers **Deploy again with rotation**.

### Removing the old keys

After 30 days, Attention and the Rotate tab show a reminder to **Remove the old keys** (`--clear-previous`), which blanks the `_PREVIOUS` names. The next normal deploy carries it.

### Rotation and rollback

After a leak, deploy forward. A rollback past a rotation brings the old values back.

## Limitations

- Saving values, **Write a secret** and **Rotate** need the Mac helper. On the console's own server they are marked **On the Mac only** and refused before any write.
- A place outside the name list is read only.
- A secrets manager other than Infisical Cloud has no Secrets screen.

## Routes

| Method | Path                                                              | What it does                                                                                                                                                                                                                                          |
| ------ | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/local/secrets?projectId=&repositoryId=&environment=&fresh=` | Names in the place the environment names, per folder, set, empty or missing, never values. `tier` is the name-list tier the place matches, or `null` when read only. `fresh` reads again. An environment without an Infisical Cloud place answers 409 |
| GET    | `/api/local/secrets/places`                                       | The name list's places per tier and the repository (`owner/name`) the Mac helper's checkout belongs to, for **Use these**                                                                                                                             |
| POST   | `/api/local/secrets/save`                                         | Saves a batch of drafts: `{ projectId, repositoryId, environment, pin, confirmName, changes: [{ folder, name, value }] }`. The typed name and the device check come first; answers names-only results per folder                                      |
| GET    | `/api/projects/:p/repos/:r/rotation/:env`                         | The environment's rotation state: what waits for a deploy with rotation, and when old keys were kept                                                                                                                                                  |
| POST   | `/api/projects/:p/repos/:r/rotation/:env`                         | **Make new values**, after the typed name and the device check                                                                                                                                                                                        |
| POST   | `/api/projects/:p/repos/:r/rotation/:env/clear-previous`          | **Remove the old keys**, after the device check                                                                                                                                                                                                       |
| POST   | `/api/projects/:p/repos/:r/products/secrets/form/write`           | **Write a secret**, after the device check                                                                                                                                                                                                            |
| POST   | `/api/projects/:p/repos/:r/products/secrets/form/variables`       | An Actions variable change, after the device check                                                                                                                                                                                                    |

## Related pages

- [Connections and keys](./connections-and-keys.md)
- [Releases, approvals and rollback](./releases.md)
- [Deploy and recovery](../../deployment/deploy-and-recovery.md)
