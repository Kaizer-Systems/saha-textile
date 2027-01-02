---
title: Connections and keys
description: How the console gets its vendor keys from Infisical without ever storing one, the Connections tab, linking and checking a key, the key file, every key name and the rights each key needs.
status: implemented
audience: [operator, backend]
last_verified: '2027-01-02'
search_keywords: release console connections keys infisical key file console.env console:env link a key check unlink token github fine-grained digitalocean spaces cloudflare read change token expiry ops token search console key states verified expiring expired failed
source_of_truth:
    - apps/release-console/src/app/pages/connections.ts
    - apps/release-console-api/src/keys
    - apps/release-console-api/src/projects
    - apps/release-console-api/src/vendors
    - scripts/release-console/env.mjs
    - packages/release-console-contracts/src/projects.ts
    - docker/release-console/README.md
---

# Connections and keys

The console reads GitHub, DigitalOcean, Cloudflare and the shop's own operations address with keys the operator makes on each vendor's page and saves in Infisical. The console's database holds only links to key names. This page describes where the keys live, how a key is linked to a project, and what each key needs.

## How keys reach the console

Keys never pass through the console's screens.

1. You make a key on the vendor's own page.
2. You save it in Infisical, in the tools project `saha-textile-tools · prod`.
3. On the Mac, `pnpm console:env` writes the console's key file from there with your own Infisical login. No machine identity is used.
4. The console reads the key file again whenever it changes. No restart is needed.

| Infisical folder   | Holds                                                                           |
| ------------------ | ------------------------------------------------------------------------------- |
| `/release-console` | The console's own keys, written into the key file                               |
| `/tools`           | The server settings, the tunnel token, the push key pair and the portal's names |

On the console's own server, **Deploy tools** writes the same key file (`env/console.env`, mode 0400, readable by the console's user only) and warns when it has no keys. To change a key of the console on its server, save it in Infisical, then run **Deploy tools** with `start` ([The console on its own server](./console-on-its-own-server.md)).

Rules:

- No answer from the API ever contains a key value.
- The console's database holds only links.
- Unlinking a key or removing a project drops links only. The keys stay in Infisical.
- The console never makes a token and never signs in for you. A browser sign-in for other vendors (a GitHub App, DigitalOcean, GitLab, Bitbucket, AWS, Google Cloud, Azure) needs an OAuth application registered on that vendor by you. Cloudflare takes a pasted token only.

### When Infisical does not answer

`pnpm console:env` keeps the last key file and says so. A broken name list or a refused login is named, keeps the last file and fails the run.

## The Connections tab

Project settings › **Connections** lists every key by category and repository: source code, cloud platforms, edge, DNS and security, and secrets managers (with the environments that read each one). Below them:

| Panel          | Shows                                                                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Key file**   | The Infisical folder, when the key file was written, and the names it holds, lacks or leaves blank by choice. Names only, never values            |
| **Keys**       | Each key with its Infisical names, account, rights, expiry, last check and state, with **Check** and **Unlink**                                   |
| **Link a key** | Each kind of key with where to make it and its Infisical name. **Use it for** lists the matching slots of this project's repositories, all ticked |

### Link a key

1. Make the key on the vendor's page with the rights in the table below, and save it in Infisical under its name.
2. Run `pnpm console:env` on the Mac (or **Deploy tools** with `start` for the console on its server).
3. Open Project settings › **Connections** › **Link a key** and pick the kind.
4. For a key that ends, pick its last day under **Expires**. The key counts as good to the end of that day in India.
5. Leave **Use it for** ticked for the slots that should use it, and press **Link and check**.

The key is checked as soon as it is linked. The vendor's answer is kept only while the key's kind, names and target are still the ones that were checked, and a key unlinked in the meantime stays unlinked.

Linking adds the key to each ticked slot beside the keys it already has. Source code is the exception: it uses one key, which the new one replaces. A key leaves a slot only by **Unlink**.

### Key states

| On screen             | Meaning                                                                         |
| --------------------- | ------------------------------------------------------------------------------- |
| connected             | The last check passed                                                           |
| expires, with its day | It ends within 14 days                                                          |
| expired               | Its end date has passed                                                         |
| check failed          | The vendor refused it                                                           |
| unchecked             | It has not been checked, or it is a service key, which the console cannot check |

Expiring, expired and failed keys, and vendor slots with no key, show in Attention.

## The keys

| Infisical name                                           | Key                                 | Made where                                                                                                                                                                                       | Checked with                                                                                                       |
| -------------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `CONSOLE_GITHUB_TOKEN`                                   | GitHub fine-grained token           | GitHub › Settings › Developer settings: owner Kaizer-Systems, this repository only; Actions read and write, Contents, Pull requests, Deployments, Environments, Commit statuses and Secrets read | `/user`, repository access, and GitHub's own expiry header                                                         |
| none                                                     | GitHub CLI sign-in on this computer | `gh auth login`; works only when the console runs outside Docker                                                                                                                                 | `gh auth token`, then the same as above                                                                            |
| `CONSOLE_DO_READ_TOKEN`, `CONSOLE_DO_WRITE_TOKEN`        | DigitalOcean API · read / change    | DigitalOcean › API › Tokens, with an expiry; the change token is optional                                                                                                                        | `/v2/account`; DigitalOcean does not report a token's expiry, so the date typed when linking is used               |
| `CONSOLE_SPACES_ACCESS_KEY`, `CONSOLE_SPACES_SECRET_KEY` | DigitalOcean Spaces key             | DigitalOcean › Spaces Object Storage › Access Keys: Limited Access, the shop bucket, Read; linked with its bucket as `region/bucket` (for example `sgp1/saha-textile-media`)                     | Lists one object of the bucket, signed with AWS Signature Version 4                                                |
| `CONSOLE_CF_READ_TOKEN`, `CONSOLE_CF_WRITE_TOKEN`        | Cloudflare API · read / change      | The Cloudflare account that holds `sahatextile.com` › Manage account › Account API tokens; the read token uses **Read all resources**; the change token is optional                              | `/user/tokens/verify`; an account token is verified at `/accounts/{id}/tokens/verify`, which also gives its expiry |
| A name you choose                                        | Service key                         | The service's own dashboard, with the narrowest rights it offers; it belongs to no slot                                                                                                          | Not checked                                                                                                        |

DigitalOcean and Cloudflare screens read with the read key when the slot has one, and with the change key otherwise.

### Other names in the key file

| Name                                                             | Used for                                                                                                                                                          | Required |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `CONSOLE_CF_USER_TOKEN`                                          | A personal Cloudflare token for Page Rules, whose API refuses account tokens ([Cloud, edge and governance screens](./cloud-and-edge-screens.md#cloudflare-rules)) | No       |
| `CONSOLE_OPS_TOKEN_LOCAL`, `_DEV`, `_STAGING`, `_PRODUCTION`     | Each environment's shop operations address: the same value as that environment's `OPS_CONSOLE_TOKEN` ([Shop screens](./shop-screens.md#the-operations-address))   | No       |
| `CONSOLE_FLEET_URL`, `CONSOLE_FLEET_ACCESS_ID`, `_ACCESS_SECRET` | The Mac reading Fleet from the console on its server; all three or none ([The console on its own server](./console-on-its-own-server.md#settings-on-the-server))  | No       |
| `GOOGLE_SEARCH_CONSOLE_KEY`                                      | A service-account key for Google Search Console ([Shop screens](./shop-screens.md#search-engines))                                                                | No       |

`pnpm console:env` also copies the push key pair (`CONSOLE_PUSH_PUBLIC_KEY`, `CONSOLE_PUSH_PRIVATE_KEY`, `CONSOLE_PUSH_SUBJECT`) and the console's public address (`CONSOLE_PUBLIC_URL`, from `/tools` `CONSOLE_ORIGIN`) from `/tools` into the key file. Without the push keys, push shows as unavailable.

### The GitHub key on the console's server

On the console's own server, **Link a key** marks the GitHub CLI sign-in on this computer **On the Mac only**. The console on its server reaches GitHub with its own fine-grained token, `CONSOLE_GITHUB_TOKEN`, linked as "GitHub fine-grained token".

## What screens show before a key is linked

| Repository screen                           | Reads                                                                                                                                   | Before a key is linked                                                                                                        |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Overview, Run › Servers › Services          | Docker on this computer (containers whose names start with the repository's id) and, for the shop's own stack, the shop API's readiness | Live for environments on this computer; environments on a cloud show their domains until the agent is linked on their servers |
| Ship › Code › Pull requests                 | GitHub: pull requests and each one's page; past 3,000 files, the console's own copy of the repository                                   | Not connected until the GitHub CLI sign-in or a GitHub token is linked                                                        |
| Ship › Code › Pipelines (All runs)          | GitHub Actions, the latest 30 runs                                                                                                      | Not connected until the GitHub CLI sign-in or a GitHub token is linked                                                        |
| Ship › Code › Coverage                      | A CI run's coverage reports (a GitHub Actions artifact), or this Mac's latest `pnpm coverage` through the helper                        | CI runs are not connected until a GitHub key is linked; This Mac needs no key                                                 |
| DigitalOcean › Droplets (Droplets tab)      | Every droplet the key sees                                                                                                              | Not connected                                                                                                                 |
| DigitalOcean › Cloud account (Overview tab) | Team, droplet limit, month-to-date usage and balance                                                                                    | Not connected                                                                                                                 |
| Cloudflare › Domains (Registrations tab)    | Every site (zone) the token sees                                                                                                        | Not connected                                                                                                                 |
| Cloudflare › DNS (Records tab)              | Every record in the edge slot's first domain                                                                                            | Not connected                                                                                                                 |

## Routes

| Method | Path                                  | What it does                                                                                                                    |
| ------ | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/key-source`                     | The key file's names present, missing and optional; never a value                                                               |
| POST   | `/api/projects/:id/keys`              | Links a key by its Infisical names and checks it                                                                                |
| POST   | `/api/projects/:id/keys/:keyId/check` | Checks a key again                                                                                                              |
| DELETE | `/api/projects/:id/keys/:keyId`       | Unlinks a key                                                                                                                   |
| PUT    | `/api/projects/:id/slots`             | Gives a repository's slot these keys beside the ones it has (at least one). Source code has one key, which the new one replaces |

On the console's own server, linking or unlinking a key and giving a slot its keys take the device check and are audited.

## Related pages

- [Projects and repositories](./projects-and-repositories.md)
- [Secrets and rotation](./secrets-and-rotation.md)
- [Console API and settings](./api-and-settings.md)
