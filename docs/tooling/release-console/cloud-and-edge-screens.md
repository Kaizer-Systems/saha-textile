---
title: Cloud, edge and governance screens
description: The DigitalOcean, Cloudflare and Governance screens of the Release Console; the engine that draws them from live product reads, how a change is sent and followed, what the console refuses by design, Cloudflare rules and page rules, and the pieces each screen family shows.
status: implemented
audience: [operator, backend, frontend]
last_verified: '2026-12-31'
search_keywords: release console digitalocean cloudflare governance product screens tabs forms changes followed refused by design rules page rules plan locks spaces certificates monitoring security events dns costs quotas domains audit who has access
source_of_truth:
    - apps/release-console-api/src/products
    - apps/release-console-api/src/vendors
    - apps/release-console-api/src/families
    - apps/release-console/src/app/screens/product-screen.ts
    - apps/release-console/src/app/screens/product-parts.ts
    - apps/release-console/src/app/screens/vendor-screens.ts
    - apps/release-console/src/app/screens/costs-screen.ts
    - apps/release-console/src/app/screens/domains-screen.ts
    - apps/release-console/src/app/screens/families
    - packages/release-console-contracts/src/products.ts
    - packages/release-console-contracts/src/screen-families.ts
---

# Cloud, edge and governance screens

A repository's **Cloud · DigitalOcean** and **Edge · Cloudflare** groups hold a screen for each of the vendor's products, and **Governance** holds the screens about cost, domains, access and the audit trail. Almost all of them are drawn by one engine from live reads of the vendor's API. This page describes that engine, the rules every such screen follows, and what is particular to each family.

Creating and destroying a server has [its own page](./servers.md).

## Screens drawn from live product reads

One engine draws a tab from the console API. A tab's answer is one of:

- a **view**: tiles, facts, tables, notes, links and buttons;
- a **chart**;
- a **form**;
- the **changes being followed**.

Each screen names the platform it reads.

| Platform     | Screens                                                                                                                                                                                                                                                                                                                                                                                   | Key                                                                 |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| DigitalOcean | Droplet tabs (use, edit, monitor, back up, operate, history), Networking, Volumes, Backups and snapshots, Autoscale pools, Kubernetes, App Platform, Functions, Network file storage, Managed databases, Container registry, Images and Marketplace, Load balancers, DNS, Certificates, Monitoring and uptime, AI platform, VPC peering, Spaces, Secrets, Security posture, Cloud account | The read key; changes with the full-access key                      |
| Cloudflare   | Accounts and domains, Domains, Build, Protect & connect, Zero Trust, Workers, Manage account, and every domain screen (Overview to Web3), Cache and CDN, Shopper experience                                                                                                                                                                                                               | The edge slot's token; a refused read names the permission it needs |
| GitHub       | Pull request detail and checks, Pipelines start and failed run, Job logs, Approvals, Release steps, Release impact, Rollback, Release calendar, Rehearsal, Load test, Secrets › Write                                                                                                                                                                                                     | The repository's GitHub key or CLI sign-in                          |
| This Mac     | Processes, Server patches and links, Terminal, older log lines, Network, Database and drift, Search index, Photos, Switches, Drift, Issues, Incident room, Traces, Database monitor, Health failing, Uptime and journeys, Service goals, Dashboards, Payments, Who has access, Audit, Privacy requests                                                                                    | None: the Mac helper's fixed, read-only tools                       |

### Reads

- Reads are cached for 20 seconds per key in the API (at most 200 of them, the oldest go first) and 30 seconds in the app, so a screen opened again shows its last answer at once and refreshes behind it.
- While a tab reads, the loading banner holds its place.
- Times in the tables, and the day a new snapshot's name offers, are India's. Cloudflare's traffic by day keeps Cloudflare's own days, which are UTC.
- Switching the product or the range keeps the last answer on screen with "Refreshing…".
- A refused Cloudflare read names the token permission it needs, in Cloudflare's own words (for example Zone › DNS › Edit).

### Changes

A change goes through a form.

1. The form shows what is sent and what it costs, before anything is billed.
2. A one-way change asks for the product's name typed.
3. The device check follows.
4. The API records the change in the audit and follows it until the vendor reports it finished. The **Creating** and **Operate** tabs show each step.

After a change, every cached read made with that key is forgotten.

On the console's own server, every pressed cloud change first shows what it changes and waits 5 seconds ([Cloud changes in two steps](./console-on-its-own-server.md#cloud-changes-in-two-steps)).

### Refused by design

The console refuses these whatever the key allows:

- removing the project's live domain;
- revoking the token the console uses;
- emptying a bucket;
- opening SSH or the database ports to the internet;
- load-testing production;
- anything that makes a key or token. Those are made on the vendor's page.

### Environment labels

DigitalOcean, Cloudflare and Governance pages have no environment switch. They label each resource with its environment instead ([Environment tags and labels](./navigation-and-screens.md#environment-tags-and-labels)).

## DigitalOcean

| Menu group            | Screens                                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------------------------- |
| Compute               | Droplets, Autoscale pools, Kubernetes, App Platform, Functions                                           |
| Storage               | Spaces, Volumes, Network file storage, Backups and snapshots                                             |
| Databases             | Managed databases                                                                                        |
| Containers and images | Container registry, Images and Marketplace                                                               |
| Networking            | Networking, VPC peering and NAT, Load balancers, DNS (DigitalOcean), Certificates                        |
| AI                    | AI platform                                                                                              |
| Manage                | Monitoring and uptime, Secrets manager, Security posture, Cloud account, Team and roles, Support tickets |

Team and roles and Support tickets are red: not possible from the console. AI platform, Secrets manager and Cloud account are yellow: partly possible from the console.

What the family's pieces show:

- **Spaces.** A ring for each bucket's size against the 250 GB the subscription includes. The size is added up from the bucket's object list, read at most hourly, a thousand objects at a time up to 100,000 (a larger bucket reads "at least"). A failed read is tried again after a minute.
- **Certificates.** A ring of each certificate's days left of 90. A domain that does not answer is red.
- **Monitoring and uptime.** Each alert policy as its last 60 checks, measured from DigitalOcean's monitoring for the droplets it watches.
- **Cloud account** (Overview tab). Team, droplet limit, month-to-date usage and balance.

## Cloudflare

| Menu group | Screens                                                                                                                                                                                                                                   |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Account    | Accounts and domains, Organizations, My Profile, Domains, Build, Protect & connect, Zero Trust, Workers (account), Manage account                                                                                                         |
| The domain | Overview, AI Crawl Control, Agent Readiness, Analytics, Observability, DNS (Cloudflare), Server rotation, Email, SSL/TLS, Security, Security settings, Access, Speed, Caching, Workers Routes, Rules, Error Pages, Network, Traffic, Web3 |

The domain group is named after the edge slot's first domain. Organizations and My Profile are red. Domains, Build, Protect & connect, Zero Trust, Manage account, Access and Traffic are yellow. Web3 carries a plan lock.

What the family's pieces show:

- **Security.** The zone's security events of the last day as a stream, and a honeycomb by country that counts blocks only (skipped, allowed and challenged events are not blocks). Cloudflare's list stops at the console's cap of 1,000 events; a capped list says "at least 1,000". Countries are counted from the day's events, since Cloudflare's Free plan refuses per-country groups.
- **DNS.** Proxied records orange, DNS-only records grey. **The DNS switch** tab moves production's records ([Servers](./servers.md#the-dns-switch)).
- **SSL/TLS › Edge certificates.** A ring of each certificate's days left of 90.
- **Server rotation.** The Servers tab of Run › Load balancing ([Load balancing and scaling](./load-balancing-and-scaling.md#servers)).

### Cloudflare rules

**Cloudflare › the domain › Rules** offers every rule kind Cloudflare's own Rules pages do: redirect, URL rewrite, request and response header, origin, configuration and compression rules, managed transforms, snippets, Cloud Connector, page rules and URL normalisation.

Each kind is one tab: pick a fresh rule or an existing one, change it, and save with the device check. **Delete rule** lists every rule, snippet and page rule on the domain.

### Page rules need a personal token

Cloudflare's Page Rules API refuses account tokens (made under Account API tokens) whatever their permissions, so page rules need a personal token (made under My Profile › API Tokens).

| Arrangement                                                                                              | Works                      |
| -------------------------------------------------------------------------------------------------------- | -------------------------- |
| The console's Cloudflare key is itself a personal token holding the account policy and the domain policy | Yes                        |
| A separate personal token in `CONSOLE_CF_USER_TOKEN`                                                     | Yes                        |
| Neither                                                                                                  | The Page Rules tab says so |

A personal token works only while that person stays a member of the account with that role.

### Plan locks

A tab or screen that needs a paid plan or add-on carries a badge naming it, and unlocks as soon as Cloudflare says the feature is on ([Red, yellow and plan locks](./navigation-and-screens.md#red-yellow-and-plan-locks)). The console reads the plan through the API screen `cfplan` › `status`.

## Governance

| Screen                | Shows                                                                                                                                                                                                                                                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Who has access**    | An access review, read on this Mac                                                                                                                                                                                                                                                                                  |
| **Audit**             | The latest actions as a timeline, from the console's own audit log. It labels an entry that names exactly one environment                                                                                                                                                                                           |
| **Privacy requests**  | Cookie consent choices of the last 30 days, read on this Mac                                                                                                                                                                                                                                                        |
| **Costs and quotas**  | DigitalOcean's month-to-date usage and balance, its invoices, and **Servers by environment**, the monthly list price of each environment's droplets. Read on opening and once a day. The DigitalOcean read key needs the billing read scope                                                                         |
| **Domains and email** | Each Cloudflare zone's edge certificates, and every server environment's domain checked with a direct TLS handshake. Read on opening and once a week; amber when a certificate has under 30 days left. Each certificate is ringed with its days left of 90. The Cloudflare read key needs SSL and Certificates read |

Costs and quotas, Domains and email, and Ship › Packages › Dependencies each have **Check again**, show when they were last read, and refresh only while they are on screen.

### The audit trail

Every change the console makes writes a line to its audit: who did what, to which project, when. **Who** is the signed-in person's name, kept as it was that day. It reads **the console** for work the console does by itself, and **before accounts** for lines older than the accounts. A person who is removed keeps their name on their lines. A line never holds a password, a token or a secret's value; a secret's line keeps the name only. `GET /api/audit?project=` answers the latest 500, newest first.

## Limitations

- Screens exist for DigitalOcean, Cloudflare, GitHub and Infisical Cloud. Another vendor's group shows **Screens later**.
- GPU droplets and the v5 build-your-own sizes are not offered on Create droplet.
- Privacy requests shows consent totals only. It does not list requests to see or delete a person's data.
- Who has access, Audit and Privacy requests read this Mac and the console's own log, not a server.

## Routes

| Method | Path                                                                                                 | What it does                                                                                                                   |
| ------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| GET    | `/api/product-screens`                                                                               | Which screens are drawn from live product reads, with their tabs, forms and platform                                           |
| GET    | `/api/projects/:p/repos/:r/products/:screen/tab/:tab?id=&range=`                                     | One tab's answer: view, chart or form                                                                                          |
| GET    | `/api/projects/:p/repos/:r/products/:screen/form/:form?id=`                                          | A form                                                                                                                         |
| POST   | `/api/projects/:p/repos/:r/products/:screen/form/:form`                                              | Sends a form with the device check (`{ pin, confirm, id, values }`); answers the change being followed                         |
| GET    | `/api/projects/:p/repos/:r/products/:screen/jobs`                                                    | The changes sent from that screen and their steps                                                                              |
| GET    | `/api/projects/:p/repos/:r/cloud/:slot/droplets`, `…/cloud/:slot/account`                            | Droplets; the cloud account                                                                                                    |
| GET    | `/api/projects/:p/repos/:r/edge/:slot/zones`                                                         | The sites (zones) the token sees                                                                                               |
| GET    | `/api/projects/:p/repos/:r/edge/:slot/zones/:zone/dns`                                               | A zone's DNS records                                                                                                           |
| GET    | `/api/projects/:p/repos/:r/edge/:slot/certificates`                                                  | Governance › Domains and email: certificates and the TLS checks                                                                |
| GET    | `/api/projects/:p/repos/:r/families/droplets`, `…/network`, `…/analytics`                            | The shared pieces of Droplets, Networking and Cloudflare's Analytics                                                           |
| GET    | `/api/projects/:p/repos/:r/families/spaces`, `…/policies`, `…/security`, `…/certificates`, `…/costs` | Spaces bucket sizes, monitoring policies' checks, the zone's security events, certificates' days left, DigitalOcean's invoices |

## Related pages

- [Servers](./servers.md)
- [Connections and keys](./connections-and-keys.md)
- [Levels, menus and screen layout](./navigation-and-screens.md)
- [Developing the console](./developing-the-console.md)
