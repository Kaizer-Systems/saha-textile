---
title: Servers
description: Creating a server from the Release Console step by step, the tools server and a layout's servers, what first boot sets up, the observer login, deploy tokens, the DNS switch, destroying a server, and reaching a server over SSH, SFTP or a phone.
status: implemented
audience: [operator, backend]
last_verified: '2026-12-26'
search_keywords: release console create droplet server digitalocean first boot tunnel access ssh list origin pulls cloud firewall dns switch destroy observer deploy token renew token finish setup tools server layout server warp cloudflare one client recovery console sftp
source_of_truth:
    - apps/release-console/src/app/screens/do-create.ts
    - apps/release-console/src/app/screens/do-create-layout.ts
    - apps/release-console/src/app/screens/do-create-phone.ts
    - apps/release-console/src/app/screens/do-jobs.ts
    - apps/release-console/src/app/screens/ssh-list.ts
    - apps/release-console-api/src/servers
    - apps/release-console-api/src/vendors
    - packages/release-console-contracts/src/do-catalog.ts
    - packages/release-console-contracts/src/droplet-job.ts
    - scripts/release-console/first-boot.mjs
    - scripts/release-console/tools-first-boot.mjs
    - scripts/release-console/server-setup.mjs
    - scripts/server/servers.mjs
    - docker/production/first-boot.yaml
    - docker/release-console/first-boot.yaml
    - docker/production/bin/observe.sh
    - docker/production/README.md
---

# Servers

The console creates a server on DigitalOcean and sets up everything around it in one job: its tunnel, its SSH name behind Cloudflare Access, its certificates, its firewall, its DNS records and the GitHub environment its deploys run in. This page describes the create page, the job's steps, the other kinds of server it makes, and how a person reaches a server afterwards.

Servers can also be created from the command line with `pnpm server:create` (droplet, Cloud Firewall, `docker/production/first-boot.yaml`). `docker/production/README.md`, "A new server", lists those steps and the GitHub environment's names.

## Before you begin

- The repository has a DigitalOcean change key and a Cloudflare change key linked ([Connections and keys](./connections-and-keys.md)).
- Cloudflare Zero Trust is switched on for the account once (team name, Free plan). Until then, creating a server stops before anything is made and says so. The account's team name is `saha-textile` (`saha-textile.cloudflareaccess.com`).
- The console runs on the Mac. Create needs the Mac helper for the first-boot file and the deploy key, so on the console's own server **Create Droplet**, **Finish setup** and **Renew token** are marked **On the Mac only** and refused before anything is made.
- `cloudflared` is installed on the console's machine (`brew install cloudflared`), for the host key step.

## The Create droplet page

**Create droplet** (DigitalOcean › Droplets) follows DigitalOcean's own Create Droplet page in its order: region, image, plan, volumes, backups, authentication, networking, monitoring, additional options, quantity, name and finalize, with the Summary and **Create Droplet** in view on the right.

On the phone it is one step at a time (Region, Image, Plan, Storage, Sign-in, Network, Name), with a price bar above the tab bar and a Compare sheet.

### The Summary

The Summary shows the choices so far, the monthly and hourly cost and the exact `POST /v2/droplets` request. The first-boot file appears there only as a mark, because its values are filled in on the Mac at create time and never reach the browser.

### The default server

Each environment starts from a default server: `<project>-<environment>`, blr1, Ubuntu 26.04, 2 vCPU · 4 GB. Production is resized, CPU and RAM only, to 4 vCPU · 8 GB before it takes visitors, which keeps its 80 GB disk.

### What the page reads

Every plan, price, plan type, CPU option, disk size and region is read from DigitalOcean with the console's key each time the page opens (`GET /v2/sizes`, `GET /v2/regions`, and the image, SSH key, VPC, volume and project lists), through `GET /api/projects/:p/repos/:r/cloud/:slot/catalog`.

- `/v2/sizes` lists only what the account may create. Each region's own list also names the plans above the account's limit, drawn dimmed with their vCPU and memory under one **Increase your limit ↗** link.
- A plan not offered in the chosen region says how many other regions offer it.
- A 403 from DigitalOcean is worded as DigitalOcean refusing the read for the account (for example while a balance is overdue), never as the key lacking a permission. Create says which lists stayed empty, and that the key itself works when the other lists read.
- Plan types come from DigitalOcean's descriptions, CPU options from the size code's suffix and disk sizes from its prefix, so a size or family DigitalOcean adds appears without a code change.
- Older codes are hidden when a twin with the same vCPU and memory names its disk, as DigitalOcean's page does.
- GPU droplets and the v5 build-your-own sizes are not on this page.

### Authentication and networking

- **Authentication** picks the SSH key that becomes the server admin's key. First boot locks `root` out, and SSH never takes passwords. The admin password asked at Create opens only DigitalOcean's Recovery Console.
- **Networking.** A public IPv4 address is optional, as on DigitalOcean's own page (`public_networking: false`). Without it the droplet has no public address at all, IPv6 included, and none can be added later, so unticking IPv4 unticks and dims IPv6. Every kind of server the console creates starts with it ticked and says why: the shop's own server must keep it (Cloudflare reaches the shop through it; Create says so and waits), and a layout or tools server sends its tunnel and updates through it.

## The create job

**Create Droplet** opens a box that needs the environment's name typed, the admin user's Recovery Console password twice and the device check. The API then runs one job, shown live on the **Creating** tab.

- A failed step stops the job and says why.
- Every create and destroy goes to the audit, never with a password or token.
- Jobs live in the console API's memory, so a restart forgets an unfinished one. Its resources stay and can be destroyed.
- When the create finishes, a box asks which environment the server is for ([Environment tags and labels](./navigation-and-screens.md#environment-tags-and-labels)).

The job's steps, in order:

1. **Tunnel.** A Cloudflare tunnel named after the server. Its token is read for the first-boot file.
2. **SSH host name.** `ssh-<environment>.<zone>` → `ssh://localhost:22` on the tunnel, its CNAME proxied.
3. **Access.** A Cloudflare Access application on the SSH host with two rules: the deploy job's service token, and the people on the project's SSH list.
4. **Agent access.** The server's agent gets its own Access service token ([The server agent](./server-agent.md#the-agents-access-token)).
5. **Certificates.** The four `/infrastructure` files of the environment's Infisical place are reused when set. Otherwise the console's machine makes the Origin Certificate's key and CSR (Cloudflare's Origin CA signs it for the environment's hosts, 15 years) and the project's own origin-pulls CA and client certificate (the client certificate goes to Cloudflare for those hosts), and saves the files to Infisical, from where every release installs them (`deploy.sh`).
6. **First-boot file.** Filled in by the Mac helper (`scripts/release-console/first-boot.mjs`, the same filling as `pnpm server:create`). The admin's key is the first SSH key picked. The deploy key pair is made on the Mac and its private half stays in `~/.release-console/servers/<project>-<environment>/`. The password is hashed with `openssl passwd -6` and never kept.
7. **Volume and droplet.** An optional block storage volume, `POST /v2/droplets`, waiting for `active`, the addresses, and the move into the DigitalOcean project.
8. **Cloud Firewall.** It lets in 443 from Cloudflare's ranges only.
9. **DNS.** The environment's records at Cloudflare, proxied. A record that already points elsewhere stops the job instead of being overwritten, and production's records wait for the DNS switch.
10. **Zone check.** Full (strict) by a configuration rule for the environment's own hosts only, Always Use HTTPS, and TLS 1.2 minimum. The rest of the zone keeps its SSL mode.
11. **Staging login wall.** An Access application over the shop and admin hosts for the people on the project's SSH list. API hosts stay open for webhooks; production is not walled.
12. **Origin pulls.** Authenticated Origin Pulls is turned on for the environment's hosts.
13. **Tunnel up.** The tunnel connecting proves the first boot ran.
14. **Private access.** WARP carries the server's private address for the people on the list ([Reaching a server](#reaching-a-server)).
15. **GitHub environment.** The environment `deploy.yml` reads, made when missing: `SERVER_SSH_HOST`, `API_HOST`, `DEPLOY_SSH_KEY` from the Mac, and `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`. Secrets are passed to `gh` on standard input.
16. **Identity and approval.** `INFISICAL_IDENTITY_ID` from `docker/infisical/variable-names.json`, the GitHub environment's branch rule and its release-tag rule. A missing required reviewer is never set by the console; it stops the job.
17. **Host key.** The server's SSH host key is read through the tunnel into `SERVER_SSH_KNOWN_HOSTS`.
18. **Outside check.** Ports 21, 22, 80, 27017, 6379 and 7700 on the public address must not answer.
19. **Ready card.** What is left for the operator. Anything blocking fails the job with **Finish setup**, which gives the deploy token a fresh secret and redoes only the GitHub environment, the identity check and the host key.

### A host outside Cloudflare

A host outside the repository's Cloudflare zones whose domain is delegated to DigitalOcean gets its record there, never overwriting one that points elsewhere. The firewall then opens 443 to everyone, and the "Left for you" card says to set `EDGE_TLS=public`, `ACME_EMAIL` and the DigitalOcean DNS token in Infisical before the first deploy, so the server gets its own Let's Encrypt certificate.

## Other kinds of server

### The tools server

**tools**, beside the environments on the create page, is the Release Console's own server: $6 (`s-1vcpu-1gb`) in BLR1, Ubuntu 26.04, the volume `saha-textile-release-console-data` and its own first boot (`docker/release-console/first-boot.yaml`, filled on the Mac by `tools-first-boot.mjs` through the helper's `/server/tools-first-boot`).

- Create finds the volume by name in the droplet's region and attaches it, or makes it (10 GB, ext4, $1.00 a month) only when DigitalOcean has none. A volume in another region, or attached to another droplet, stops the create.
- No second `saha-textile-tools` droplet is made.
- Its steps: its SSH tunnel, the first-boot file, the volume, the droplet, a Cloud Firewall that lets nothing in, the tunnel up (**Server ready**), then the `tools` GitHub environment that Deploy tools runs in.
- The `tools` environment is filled the way a staging or production create fills its own: `ssh-tools.<zone>` on the server's tunnel, its Access application with its own deploy service token, `SERVER_SSH_HOST`, `DEPLOY_SSH_KEY` (read from the Mac, never shown), the branch and tag rules, `INFISICAL_IDENTITY_ID` when `docker/infisical/variable-names.json` gives the local project a `deployIdentityId`, and `SERVER_SSH_KNOWN_HOSTS` read through the tunnel.
- The required reviewer is yours to add. Deploy tools stays a separate run ([The console on its own server](./console-on-its-own-server.md)).

### One of a layout's servers

A server that the branch's layout names but that has no droplet is made by Create's own layout steps when its request names the server. Run › Layout's **Create this server** opens Create droplet with that server chosen.

- The Mac makes its deploy key and host key and saves `SSH_HOST`, `SSH_KNOWN_HOSTS` and `DEPLOY_SSH_KEY` in Infisical `/servers/<server>`.
- The server gets its own tunnel, the SSH name `ssh-<environment>-<server>.<zone>` and an Access application with the environment's deploy and observer tokens and the people on the list.
- Its first boot is filled on the Mac from the branch's layout file.
- The volume `saha-textile-<environment>-<server>-data` is made at the layout's size, and the droplet is tagged `saha-textile`, `saha-textile-<environment>` and `saha-textile-<environment>-<server>`.
- When its tunnel connects, its private address is saved as `PRIVATE_IP`.

Create refuses a server that already has a droplet, any other name and any region other than the layout's. It makes no firewall, public DNS or GitHub variables for it: Run › Layout and the layout's deploy set those.

A server the layout runs at production's size (4 vCPU · 8 GB) is offered at the 2 vCPU · 4 GB plan, with a line saying it is resized to the layout's size, CPU and RAM only, before the deploy, so its disk stays small.

Create droplet keeps a layout server's draft when the environment's layout cannot be read, and says so in the amber layout banner. It resets the draft only when a successful read shows the server is gone.

Each layout server also has its own first boot from the command line, `pnpm layout:first-boot -- <environment> <server> --out <file>`: MongoDB's host settings only where mongo runs, the public port only where a public part runs, the nightly backup where MongoDB or Redis runs, the server's data volume mounted before Docker, and a private firewall where other servers reach it. The host key is set in advance in its first boot.

## What first boot sets up on the host

- Docker and cloudflared come from their vendors' apt repositories, with sources in deb822 form (`docker.sources`, `cloudflared.sources`).
- SSH listens on `127.0.0.1` and the private address only.
- chrony keeps the clock, on UTC, and what it says is written to `status/clock.json` every minute. A server made without it gets it from its next deploy ([The server's clock](../../deployment/production-topology.md#the-servers-clock)).
- Every server that runs MongoDB turns Transparent Huge Pages on at each boot before Docker starts, as MongoDB 8.0 and later ask (`enabled always`, `defrag defer+madvise`, `max_ptes_none 0`). It also sets `vm.swappiness 1`, zone reclaim off and a 16 KiB readahead. Redis turns THP off for its own process.
- Production backs up every night at 02:30 IST (`saha-textile-backup.timer`). A failure writes `status/last-backup-failed`, which the server's agent reports and the console pushes.
- After every start of the server `saha-textile-boot.service` brings every part of the live release back and checks it. A part that is not back is written to `status/last-boot-failed`, which the agent reports and the console pushes ([After a server restarts](../../deployment/deploy-and-recovery.md#after-a-server-restarts)).

## After the create

### The observer login

Each server gets a read-only **observer** login: an ed25519 key made beside the deploy key in `~/.release-console/servers/<project>-<environment>/`, forced on the server to `observe.sh`, and its own Access service token (`<server> observer`) kept beside the key with mode 600. The Mac helper sends only the requests `observe.sh` answers:

| Request          | Answers                                                                                                                             |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `containers`     | Every container: service, state, health and figures                                                                                 |
| `logs <service>` | Up to 500 recent lines of one service, 60 minutes at most, optionally errors only. Every line is masked before it leaves the server |
| `releases`       | The live release, the one before it and every release kept                                                                          |
| `disk`           | The root disk and Docker's own use                                                                                                  |
| `db-report`      | Database figures, index use and the slowest queries, every value in a query shown as `?`, through the read-only monitor login       |

Each answers one JSON document. The script only reads: no restart, no exec, and no file outside the releases' own record files.

### Deploy tokens

The **Creating** tab lists each server's deploy token with its end date and **Renew token**. Attention warns 30 days before a token ends. **Renew token** never leaves a rotated token unsaved.

### Who may sign in over SSH

The project's SSH list is changed at any time under **Who may sign in over SSH**, with the device check. Every server's Access rule follows it.

### The DNS switch

Cloudflare › DNS › **The DNS switch** moves the apex and `www` records to the production server after its checklist, with `production` typed and the device check. **Flip back** restores the records from before.

## Destroy a server

**Destroy a server** lists the project's staging and development droplets. Production is never offered.

After the typed name and the device check it:

1. removes the DNS records that point at the droplet;
2. turns Authenticated Origin Pulls off on its hosts;
3. deletes its Cloud Firewall and the droplet;
4. deletes its Access application with the deploy token, and its own agent token;
5. deletes its tunnel with the SSH host name, and the `/32` route to its private address.

Destroying a resource from the console also removes its environment tag.

## Reaching a server

Port 22 is closed to the internet. Servers are reached through Cloudflare WARP or the browser terminal.

A Zero Trust account starts with only "sign in with Cloudflare", limited to the account's members. The create job (and a change to the SSH list) adds sign-in by a one-time email code when it is missing, and sets WARP to include mode with each server's address, checking that the switch took. A fresh account starts in exclude mode, which sends all of a device's traffic through Cloudflare and leaves private addresses out.

| Way                     | How                                                                                                                                                                                 |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **WARP on any device**  | Sign the device in with an email on the project's SSH list: team name `saha-textile`, then the code sent to that email. The server's private address then answers like any server's |
| **Browser terminal**    | `https://ssh-<environment>.<zone>` in any browser, after a one-time code to the email                                                                                               |
| **Laptop without WARP** | `ssh -o ProxyCommand="cloudflared access ssh --hostname %h" saha-textile-admin@ssh-<environment>.<zone>`, or the same as a `Host` block in `~/.ssh/config`                          |
| **Break-glass**         | DigitalOcean's Recovery Console with the admin's password from the password manager                                                                                                 |

With WARP on:

- The app is called **Cloudflare One Client** on Mac and Windows (from Cloudflare's download page) and **Cloudflare One Agent** on iPhone and Android (App Store, Google Play).
- Device sign-in works once the first server exists: its create job writes who may sign a device in.
- iTerm and Windows `ssh saha-textile-admin@<private address>`, Mountain Duck or Cyberduck SFTP to the same address on port 22, Termius on iPhone or Android, `rsync`, `rclone` (SFTP remote) and `scp` all work with the admin's key.
- WARP carries only the servers' addresses (include mode), so nothing else on the device changes.

Each server's create job lists its own lines to copy. The tunnel carries the private address as a `/32` route, removed when the server is destroyed.

## Routes

| Method | Path                                                 | What it does                                                                                    |
| ------ | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| GET    | `/api/projects/:p/repos/:r/cloud/:slot/catalog`      | DigitalOcean's sizes, regions, images, SSH keys, VPCs, volumes and projects for the create page |
| GET    | `/api/projects/:p/repos/:r/cloud/:slot/droplets`     | Every droplet the key sees                                                                      |
| GET    | `/api/projects/:p/repos/:r/cloud/:slot/droplet-jobs` | The create and destroy jobs                                                                     |
| GET    | `…/droplet-jobs/:id`                                 | One job with its steps                                                                          |
| GET    | `…/droplet-jobs/tokens`                              | Each server's deploy token and its end date                                                     |
| POST   | `…/droplet-jobs/create`                              | Starts a create after the typed name, the password and the device check                         |
| POST   | `…/droplet-jobs/destroy`                             | Starts a destroy after the typed name and the device check                                      |
| POST   | `…/droplet-jobs/fix`                                 | **Finish setup** or **Renew token** for a server that exists, after the device check            |
| PUT    | `/api/projects/:p/ssh-emails`                        | Changes the project's SSH list, after the device check                                          |

## Related pages

- [Layout and data moves](./layout-and-data-moves.md)
- [The server agent](./server-agent.md)
- [Cloud, edge and governance screens](./cloud-and-edge-screens.md)
- [Production topology](../../deployment/production-topology.md)
