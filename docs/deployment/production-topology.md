---
title: Hosting Topology
description: The droplet, its services, the traffic path through Cloudflare and Nginx, and the security controls at each layer.
status: implemented
audience: [operator, backend]
last_verified: '2026-12-07'
source_of_truth:
    - docker/production/compose.yaml
    - docker/production/nginx/edge.conf.template
    - docker/production/nginx/proxy.conf
    - docker/production/nginx/tls-cloudflare.conf
    - docker/production/nginx/tls-public.conf
    - docker/production/nginx/edge-cloudflare.conf
    - docker/production/nginx/edge-public.conf
    - docker/production/bin/renew-certs.sh
    - docker/production/first-boot.yaml
    - docs/engineering-live-context/production-deployment-plan.mdx
---

# Hosting topology

Each hosted environment is one DigitalOcean droplet running Docker Compose, behind Cloudflare, unless its layout file places its parts on several servers (see [Layouts](./compose-and-kubernetes.md#layouts-one-server-or-several)). This page describes the one-server arrangement. Media and backups live in DigitalOcean Spaces. Staging, production and a development server all use the same stack; the Release Console creates the droplet, its firewall, its tunnel and its DNS records (see [Release Console](/tooling/release-console)).

## Traffic path

```mermaid
flowchart TB
    V["Visitor"] -->|HTTPS| CF["Cloudflare<br/>edge certificate, WAF,<br/>rate limit, redirects"]
    O["Operator or<br/>deploy job"] -->|SSH| ACC["Cloudflare Access"]
    CF -->|"443 only, Cloudflare ranges,<br/>origin pull certificate"| FW{{"DigitalOcean<br/>Cloud Firewall"}}
    subgraph Droplet["Droplet"]
        FW --> NG["Nginx edge<br/>Origin Certificate"]
        T["cloudflared<br/>dials out only"]
        subgraph Net["Private Docker network"]
            SF["Storefront SSR"]
            AD["Admin static"]
            API["API"]
            WK["Worker"]
            DB[("MongoDB")]
            RD[("Redis")]
            MS[("Meilisearch")]
        end
        NG --> SF
        NG --> AD
        NG --> API
        SF -->|"internal listener"| NG
        API --> DB
        API --> RD
        API --> MS
        WK --> DB
        WK --> RD
    end
    ACC -.->|"through the tunnel"| T
    API --> SP[("Spaces media,<br/>served through cdn.")]
    WK --> SP
    Droplet -->|"nightly, encrypted"| BK[("Spaces backup bucket")]
```

The diagram shows the default mode, `EDGE_TLS=cloudflare`. Only Nginx publishes a port. SSH has no open port: `cloudflared` dials out to Cloudflare, and people and deploy jobs come in through that connection after Cloudflare Access has checked them.

## Hostnames

| Environment | Storefront                | Admin                           | API                           | Media                         |
| ----------- | ------------------------- | ------------------------------- | ----------------------------- | ----------------------------- |
| Staging     | `staging.sahatextile.com` | `admin-staging.sahatextile.com` | `api-staging.sahatextile.com` | `cdn-staging.sahatextile.com` |
| Production  | `sahatextile.com`         | `admin.sahatextile.com`         | `api.sahatextile.com`         | `cdn.sahatextile.com`         |

Every name is one level below the domain, because Cloudflare's free edge certificate covers `*.sahatextile.com` and not deeper names. `www` redirects to the bare domain. Cookies are host-only on the API host.

## Services

| Service     | Image                          | Memory cap | Measured at rest | Notes                                                             |
| ----------- | ------------------------------ | ---------- | ---------------- | ----------------------------------------------------------------- |
| MongoDB     | `mongo:9.0.4`                  | 3 GiB      | about 325 MB     | Single-node replica set, password login and keyfile               |
| Redis       | `redis:8.8.4-alpine`           | 512 MiB    | about 15 MB      | Password from a file, saved every second, never evicts            |
| Meilisearch | `getmeili/meilisearch:v1.16.0` | 1 GiB      | about 95 MB      | Production mode; the API uses the admin key, never the master key |
| API         | `api`                          | 768 MiB    | about 130 MB     | Two copies. Refuses to start on unsafe settings                   |
| Worker      | `api`                          | 1.5 GiB    | about 115 MB     | Limited to 2 CPUs                                                 |
| Storefront  | `storefront`                   | 768 MiB    | about 120 MB     | Two copies. Calls the API through the internal listener           |
| Admin       | `admin`                        | 64 MiB     | about 13 MB      | Static files and a mounted `config.json`                          |
| Nginx edge  | `nginx:1.30.7-alpine`          | 128 MiB    | about 20 MB      | Reloads its config in place                                       |

Caps and measurements are per copy. Nginx spreads requests over both copies and retries a refused connection on the other, so one copy crashing or hanging stops nothing. The measurements come from `pnpm production:proof` with an empty catalogue. MongoDB and Meilisearch grow with the catalogue: 1,000 products with 1,918 variants take about 13 MB in MongoDB and 38 MB in Meilisearch. Product photos live in Spaces, not on the droplet.

| Droplet    | Size                              | Price                                          |
| ---------- | --------------------------------- | ---------------------------------------------- |
| Production | Basic, 4 vCPU, 8 GiB, 160 GiB SSD | $48 a month                                    |
| Staging    | Basic, 2 vCPU, 4 GiB, 80 GiB SSD  | Billed only while it exists, up to $24 a month |

The Release Console's create screen reads the sizes and prices live from DigitalOcean.

## Cloudflare

| Control                          | Setting                                                                                                                   |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Encryption mode                  | Full (strict): Cloudflare checks the Origin Certificate on Nginx                                                          |
| Origin Certificate               | One per environment, 15 years. Cloudflare sends no expiry warning                                                         |
| Authenticated Origin Pulls       | Our own zone certificate. Nginx refuses any connection without it, so another Cloudflare account cannot reach the origin  |
| Minimum TLS                      | 1.2, with Always Use HTTPS                                                                                                |
| WAF                              | Free Managed Ruleset and up to 5 custom rules                                                                             |
| Rate limiting                    | One rule, 10-second window, counted per IP, on sign-in and one-time-code paths                                            |
| Bot Fight Mode                   | Off. No rule can skip it, and it can challenge API and webhook traffic                                                    |
| Rocket Loader, email obfuscation | Off. Both rewrite HTML and can break server-rendered pages                                                                |
| Staging                          | Cloudflare Access login on `staging.` and `admin-staging.`; `api-staging.` stays reachable                                |
| Search engines                   | Only the production shop is indexable; staging and development answer `Disallow: /` and `X-Robots-Tag: noindex, nofollow` |

## Nginx edge

The edge has two modes, chosen by `EDGE_TLS` in the release's `release.env`. `nginx/edge.conf.template` includes the matching snippets, `edge-<mode>.conf` and `tls-<mode>.conf`.

| Mode         | Use                                                          | Certificate and visitor address                                                                                                                                                                                                                                                                        |
| ------------ | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cloudflare` | The default: the domain is proxied by Cloudflare             | Cloudflare Origin Certificate (`tls-cloudflare.conf`), client certificate check for Authenticated Origin Pulls, visitor address from `CF-Connecting-IP`                                                                                                                                                |
| `public`     | A domain whose DNS is at DigitalOcean, not behind Cloudflare | A Let's Encrypt certificate that `bin/renew-certs.sh` gets by DNS-01 (when a deploy finds it missing or within 30 days of its end, and daily from the server's timer); visitor address from the connection; no Cloudflare firewall, protection or cache. The Cloud Firewall then opens 443 to everyone |

The list below describes the `cloudflare` mode.

- **Origin lock.** A connection from outside the Docker network must present the Authenticated Origin Pulls certificate. Without one it gets 403, and a wrong certificate fails with 400.
- **Real client address.** Taken from `CF-Connecting-IP` only on connections that passed the origin lock, and passed to the API for rate limits and audit.
- **Internal listener.** The storefront's server reaches the API through the edge from inside the Docker network, without the client certificate, and trusts Cloudflare's Origin CA root.
- **Security headers.** HSTS, `nosniff`, `Referrer-Policy`, `Permissions-Policy` and a Content Security Policy per site. The shop's policy lets in YouTube's player script and its `youtube-nocookie` frame, which load only when a shopper presses play on a video. The admin's policy lets it fetch from the API, the bucket (browser uploads) and the environment's CDN (the Insights order globe's map files). Headers are set at server level, because an `add_header` inside a location would cancel the inherited ones.
- **Readiness stays private.** `/health/ready` answers only inside the Docker network; outside it is 404.
- **Unknown hostnames** get 421.
- **Storefront `config.json`** is served by Nginx, because the storefront's server sends public files at their build-time size.

## Droplet hardening

| Area             | Setting                                                                                                                                                                                                    |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Operating system | Ubuntu 26.04 LTS, security patches installed automatically                                                                                                                                                 |
| Software sources | Docker and `cloudflared` from their makers' own apt repositories, each source written in deb822 form with its signing key named                                                                            |
| MongoDB's host   | On every server that runs MongoDB: Transparent Huge Pages on at each boot before Docker starts, swappiness 1, zone reclaim off, readahead 16 KiB (MongoDB 8.0 and later); other servers keep swappiness 10 |
| Reboots          | Chosen by the operator, with an alert when one is pending; after 7 days the server reboots itself at 4 am IST                                                                                              |
| Users            | Root login and password SSH off; one admin user with sudo; `deploy` and `observer` users whose keys each run only one script                                                                               |
| Firewall         | DigitalOcean Cloud Firewall as the gate, because Docker's published ports bypass UFW; UFW denies all incoming as a second layer                                                                            |
| SSH              | Through Cloudflare Tunnel; no port open to the internet                                                                                                                                                    |
| Emergency access | DigitalOcean Recovery Console, which works without a network and uses the admin user's password                                                                                                            |
| fail2ban         | Not installed: no SSH port is open, and behind Cloudflare it would ban Cloudflare's own addresses                                                                                                          |
| Files            | `/opt/saha-textile` owned by root; secrets readable only by the user inside the container that needs them                                                                                                  |
| Logs             | Docker's `local` driver, about 100 MB per container, rotated                                                                                                                                               |

## Related pages

- [Release pipeline](/deployment/release-pipeline)
- [Compose and Kubernetes](/deployment/compose-and-kubernetes)
- [Deploy and recovery](/deployment/deploy-and-recovery)
