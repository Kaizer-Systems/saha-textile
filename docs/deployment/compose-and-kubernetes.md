---
title: Compose and Kubernetes
description: How the Docker Compose deployment relates to Kubernetes, what single-node Kubernetes would and would not add, and when a move makes sense.
status: implemented
audience: [operator, backend]
last_verified: '2027-01-02'
source_of_truth:
    - docker/production/compose.yaml
    - docker/production/bin/lib.sh
    - docker/production/layouts/README.md
    - scripts/deploy/deploy-layout.sh
    - scripts/deploy/move-part.sh
    - docs/engineering-live-context/production-deployment-plan.mdx
---

# Compose and Kubernetes

Saha Textile runs on Docker Compose, on one droplet per environment unless a layout file places the parts on several servers. This page explains how that compares with Kubernetes, how a layout file places the parts on one server or several, and why a move to Kubernetes would change the deploy layer only.

## Two ways to run the same images

Both run OCI container images. The images built for this platform would run on Kubernetes unchanged. The difference is what manages the containers.

|                        | Docker Compose                                  | Kubernetes                                                 |
| ---------------------- | ----------------------------------------------- | ---------------------------------------------------------- |
| Scope                  | One machine                                     | A cluster of machines                                      |
| Model                  | A file describes containers; Docker starts them | A control plane continuously reconciles the declared state |
| Runs on                | Docker Engine                                   | A container runtime such as containerd                     |
| Self-healing           | Restart policy and health checks                | Controllers replace failed pods, on any node               |
| Updates                | Scripted: the side-by-side swap in `bin/lib.sh` | Built in: rolling updates gated by readiness probes        |
| Survives a dead server | No                                              | Yes, with two or more nodes                                |
| Running cost           | Docker only                                     | The control plane and its datastore, plus nodes            |

## How the pieces map

| This platform                               | Kubernetes                             |
| ------------------------------------------- | -------------------------------------- |
| A Compose service and its containers        | Pod                                    |
| The side-by-side swap in `bin/lib.sh`       | Deployment with a rolling update       |
| Nginx finding containers through Docker DNS | Service                                |
| Nginx routing by hostname                   | Ingress                                |
| `/health/live` and `/health/ready`          | Liveness and readiness probes          |
| Files in `secrets/`                         | Secret and ConfigMap                   |
| MongoDB with a named volume                 | StatefulSet with a PersistentVolume    |
| `bin/deploy.sh` over SSH                    | `kubectl apply` or a GitOps controller |

```mermaid
flowchart LR
    subgraph C["Compose on one droplet"]
        direction TB
        N1["Nginx"] --> A1["api"]
        N1 --> S1["storefront"]
        A1 --> D1[("MongoDB")]
    end
    subgraph K["Kubernetes across three nodes"]
        direction TB
        LB["Load balancer"] --> I["Ingress"]
        I --> SV["Service: api"]
        SV --> P1["api pod<br/>node 1"]
        SV --> P2["api pod<br/>node 2"]
        SV --> P3["api pod<br/>node 3"]
        P1 --> RS[("MongoDB<br/>three-member set")]
        P2 --> RS
        P3 --> RS
    end
```

## Layouts: one server or several

`docker/production/layouts/<env>.yaml` places each part (shop, admin, api, worker, mongo, redis, search, portal, console) on a named server. Without a file every part runs on the environment's one server, and the generated Compose file is byte-identical to `docker/production/compose.yaml`.

- `node scripts/deploy/plan-layout.mjs plan <env>` prints where each part runs, the deploy order, what changes and the guideline checks. A check either stops or warns; a warning is accepted in writing in the file's `accepted:` list, and an accepted warning that has stopped firing must be removed.
- `copies:` sets how many copies of each part run. Without it every part runs one copy, and the shop and the API two each where the server has room for them (8 GB has, 4 GB has not). The shop, admin, API and worker take 1 to 4; MongoDB takes 1, 3 or 5 members, each on a server of its own; Meilisearch takes 1 to 3 copies, each on a server of its own; Redis takes a main copy and up to three standbys on other servers, with three Sentinels on three servers. Each part's memory is fitted to its server's size, and a count that does not fit is refused: the plan stops when a server cannot hold its parts.
- The shop, the admin, the API and the worker may each be listed on several servers. Each server's edge sends requests to its own copies first and keeps the other servers' copies as backup.
- The `scaling:` block says, for each part that runs in copies, whether the [server scaler](./server-scaler.md) changes its count by itself, between which counts and on which lines. In production the shop and the API scale by themselves from 2 to 3 copies. The Scale workflow (`.github/workflows/scale.yml`, `scripts/deploy/scale-part.sh`) changes a part's copies without a deploy, and the next deploy keeps the count. The Traffic workflow (`.github/workflows/traffic.yml`, `scripts/deploy/traffic-copy.sh`) takes one copy out of traffic and puts it back.
- With more than one server, parts reach each other by fixed `<part>.<env>.internal` names through each server's link (a small Nginx container), TLS both ways with certificates from the environment's own certificate authority (`scripts/deploy/internal-tls.sh`). Data ports are open on the private address only. A link finds this server's own parts by Docker's DNS, a public part through the same list of copies as the edge; like the edge it asks for a name again a second after an answer it could not use (`resolver_timeout 1s`).
- The deploy runs in waves inside the one approved job (data, release steps, apps, edges, live) and puts back every server that changed if a wave fails; a rollback takes the layout back too.
- Moving the database, Redis or search is the Deploy workflow's `move` action (`scripts/deploy/move-part.sh`), approved on its own and run before the deploy of the layout that moves it: check, back up, copy, verify, switch, a 30-minute watch, and the old copy kept stopped for 7 days.
- `docker/production/layouts/README.md` and `docker/production/parts/README.md` have the details.

## Kubernetes on a single droplet

Lightweight distributions such as k3s, MicroK8s and k0s run a complete Kubernetes on one server, with no licence fee. k3s includes a load balancer and an ingress controller. Several pods of the API can run on one node, with a Service spreading requests between them.

| Gains on one node                                                             | Does not gain on one node                                   |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Several copies of a process, so one crashing or hanging does not stop service | Survival of a dead server: every pod is on the same machine |
| Built-in rolling updates and self-healing                                     | More capacity: copies share the same CPU and memory         |
| A standard, declarative format                                                | Lower cost: the control plane needs memory of its own       |
| A cluster that later nodes can join                                           |                                                             |

k3s documents a 2-core, 2 GB floor for a server node and measured about 1.6 GB on a single node running a simple workload. The whole shop uses about 1 GB at rest, so on an 8 GB droplet the cluster's own machinery would take more memory than the shop.

Compose provides the main single-node benefits: the side-by-side swap gives deploys without a gap, and on production the API and storefront each run two copies behind Nginx, so one process crashing or hanging stops nothing.

## Kubernetes across several servers

Surviving a dead server needs at least two nodes, a load balancer in front, and a database that survives a node: a three-member MongoDB replica set. On DigitalOcean that means at least two droplets, a regional load balancer at $12 a month, and $40 a month for a highly available managed Kubernetes control plane. That is roughly $150 to $250 a month against about $53 for one droplet, and more to operate.

## Why a move stays cheap

The platform follows the conventions Kubernetes relies on:

- images built once and deployed by digest;
- apps that keep no data inside the container;
- all settings and secrets supplied from outside the image;
- liveness and readiness endpoints;
- a deploy that requires old and new versions to run side by side.

Moving to Kubernetes would replace `docker/production/` and the deploy scripts with manifests. The applications and images stay as they are.

## Related pages

- [Deploy and recovery](/deployment/deploy-and-recovery)
- [Hosting topology](/deployment/production-topology)
