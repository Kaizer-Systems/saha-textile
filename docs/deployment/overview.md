---
title: Deployment overview
description: How the platform is packaged and configured for deployment.
status: implemented
audience: [operator, backend]
last_verified: '2027-01-02'
source_of_truth:
    - apps/api/.env.example
    - docker/mongo/docker-compose.yml
    - docker/images/Dockerfile
    - docker/stack/compose.yaml
    - docs/engineering-live-context/environment-variables.mdx
    - docker/production/README.md
    - docker/production/compose.yaml
    - docker/infisical/README.md
    - scripts/production-proof.sh
    - scripts/split-server/run.mjs
    - scripts/docker-room.mjs
    - docs/engineering-live-context/production-deployment-plan.mdx
    - .github/workflows
---

# Deployment overview

This section describes how Saha Textile is packaged, released and hosted. It is for the people who release the platform and look after its servers, and for developers who change an image, the deploy scripts or a release step. Code moves `dev → staging → main` with normal merge commits, and `staging` and `main` require signed commits. A merge into `staging` publishes images to private GHCR packages, and a manual run of the deploy workflow (or the Release Console) puts a commit on a server by digest.

This page gives the model the other pages build on: the four images, the local production-shaped stack, the production stack and the settings model.

## Pages in this section

| Page                                                         | What it answers                                                                                       |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| [Release pipeline](/deployment/release-pipeline)             | How a change moves from a branch to production, and how production runs the images staging tested     |
| [Hosting topology](/deployment/production-topology)          | What runs on a server, how traffic passes Cloudflare and Nginx, and which control sits at each layer  |
| [Deploy and recovery](/deployment/deploy-and-recovery)       | How a side-by-side deploy, a rollback and a first run work, and what monitoring watches               |
| [Release steps](/deployment/release-steps)                   | Which checks and refreshes every release runs before the apps switch, and how to run them locally     |
| [Server scaler](/deployment/server-scaler)                   | How the program on each server adds and removes app copies and keeps unhealthy servers out of traffic |
| [Compose and Kubernetes](/deployment/compose-and-kubernetes) | How the Compose deployment compares with Kubernetes, and when a move makes sense                      |

## Applications and images

`docker/images/Dockerfile` builds four images from one file:

| Image        | Runs                                                                      |
| ------------ | ------------------------------------------------------------------------- |
| `api`        | The NestJS API. The same image runs the worker with `node dist/worker.js` |
| `storefront` | The Analog and Nitro server                                               |
| `admin`      | The static Angular build behind Nginx                                     |
| `ops`        | Backup and check tools, and the back-in-a-moment pages, run on demand     |

The `api` image also holds what PDFs and gift card pictures need: Chromium, DejaVu, and the documents' own fonts unpacked for the system (`docker/images/fonts.conf`).

Four more images have Dockerfiles of their own: the Release Console (`docker/release-console`), its server agent (`docker/release-console-agent`), the server scaler (`docker/server-scaler`) and the developer portal (`docker/developer-portal`).

Use `pnpm build:product-apps` for product builds. It targets only the storefront, admin application and API. An unfiltered `pnpm build` also includes the developer portal workspaces.

## Images and the local production-shaped stack

`docker/stack/compose.yaml` runs the images locally with MongoDB (`rs0`), Redis, Meilisearch and an Nginx edge that terminates HTTPS:

```bash
pnpm stack:certs   # once: create the local certificate
pnpm stack:env     # write docker/stack/env/ from the Infisical local project
pnpm stack:up      # build, start and wait until healthy
pnpm stack:logs api
pnpm stack:down
```

| Host                                         | Service    |
| -------------------------------------------- | ---------- |
| `https://local.saha-textile.localhost`       | Storefront |
| `https://admin-local.saha-textile.localhost` | Admin      |
| `https://api-local.saha-textile.localhost`   | API        |

`STACK_HTTPS_PORT` moves the edge off port 443. The stack runs production images with development secrets, so `stack:env` sets `DEPLOY_ENV=local` to opt out of the startup checks. Media uses the development Spaces bucket. See `docker/stack/README.md`.

The stack reads secrets the way a droplet does. The API and worker read `api.env`, mounted read-only at `/run/secrets/api.env`, through `DOTENV_CONFIG_PATH`. Redis and Meilisearch read their password and master key from mounted files. No secret appears in a container's environment or command line. `stack:env` takes the values from the local project's `/api` folder (`saha-textile-local`), or from `apps/api/.env` when Infisical cannot be read. The stack's own Redis password and search key are made on the machine once and kept in `docker/stack/env/stack.env`.

## The production stack

`docker/production/` holds the staging and production stack: Compose, layouts and their parts, Nginx and the deploy, rollback, backup and restore scripts. An environment runs on one server unless its layout file (`docker/production/layouts/<env>.yaml`) places its parts on several; see [Layouts](./compose-and-kubernetes.md#layouts-one-server-or-several). See `docker/production/README.md`.

`pnpm production:proof` builds the images and runs the whole stack on one machine with throwaway secrets. `pnpm pipeline:local` goes further and walks a change through the same stages as GitHub (see [Local development](/getting-started/local-development#the-local-pipeline)). It uses a local registry for GHCR, SeaweedFS for Spaces and a local CA for Cloudflare's certificates. `pnpm production:proof clean` removes it. `pnpm split-server:proof` runs the same images as three stand-in servers, for a layout with several servers.

A build of these images takes several gigabytes, and a machine whose memory runs out ends programs of its own choice, a database beside the build among them. So every script here builds through `scripts/docker-room.mjs`: it starts a build only with 8,000 MB free in Docker, ends it when fewer than 3,000 MB are left, and says which of the two happened (exit code 75). Both limits are reasoned, not measured. Use it for a build by hand too: `node scripts/docker-room.mjs docker build …`.

A deploy swaps each app side by side: the new container starts next to the old one, takes traffic once healthy, and the old one then stops gently, so visitors see no gap. Nginx reloads its config in place. On production the API and storefront run two copies each, so one copy crashing or hanging stops nothing. When an app is down, Nginx answers with that app's own back-in-a-moment page. See [Deploy and recovery](./deploy-and-recovery).

`.github/workflows/publish-images.yml` runs on a merge into `staging`: CI, then the proof, then it pushes the four product images to GHCR, tagged by commit and by Git tree hash, with the server agent, the server scaler, the developer portal and the Release Console images beside them. Those four are optional: a failed one never holds back the product images. A merge into `dev` publishes the developer portal's image alone. `.github/workflows/deploy.yml` deploys or rolls back one environment on request, and `.github/workflows/deploy-tools.yml` starts or stops the Release Console on its own server. Three more workflows change a running environment without a deploy, each waiting for the environment's approval: `scale.yml` changes how many copies of a part run, `traffic.yml` takes one copy out of traffic or puts it back, and `rotation.yml` takes one server's address out of the public DNS names or puts it back. Other workflows run the nightly and release speed gates (`speed-nightly.yml`, `speed-release.yml`), the nightly run with two of every part (`two-copies-nightly.yml`) and the refresh of geographic data (`geo-refresh.yml`). See [Release pipeline](/deployment/release-pipeline).

## Runtime configuration and secrets model

- **Secrets reach only the containers that need them.** The API and worker receive the application secrets. MongoDB, Redis and Meilisearch receive their own. The Angular applications receive none.
- **A deployment refuses unsafe settings.** The API and worker list every unsafe setting and exit with code 1 before connecting. See [Deployment hardening](/backend/composition-and-adapters#deployment-hardening). Deployment scripts must set `DEPLOY_ENV`.
- **Angular applications get public configuration.** Each receives a `config.json` with API and site URLs, locales and public client IDs, loaded at startup. No secret enters a browser build.
- **Nginx serves the storefront's `config.json`.** Do not mount it into the storefront container: the server sends public files at their build-time size, so a longer file is cut off and the browser falls back to `localhost`. The admin application is plain Nginx and can keep its mount. A deployment must check that `/config.json` parses.
- **`/sw.js` is never held by a cache.** The storefront sends it with `Cache-Control: no-cache`. Keep that through Nginx and Cloudflare, or shoppers stay on an old build until the cached copy expires. The edge policy in `edge.conf.template` covers the worker and the manifest through `default-src 'self'`; a policy that sets `worker-src` or `manifest-src` must keep `'self'` in them. `img-src` must keep the media host, because the manifest's icons live there, and `cdnjs.cloudflare.com`, which serves the flag sprite for phone-number fields; `style-src` and `font-src` already allow that host.
- **The apps refuse a broken config when deployed.** The storefront server stops when `DEPLOY_ENV` is `staging` or `production` and its config is missing or points at localhost. In the browser, both apps refuse to start on a non-local host for the same reason, unless the device is offline.
- **Same MongoDB profile everywhere.** Deployments run the Docker MongoDB replica set on a private Docker network, with credentials supplied at deployment time: one member on one server, or 3 or 5 members on servers of their own when the layout says so.

## Hosting design

The full design is in [Production Deployment Plan](/engineering-live-context/production-deployment-plan).

| Concern  | Design                                                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Branches | `dev → staging → main`, with normal merge commits                                                                               |
| Images   | Private GHCR packages, built once on merge to `staging`, deployed by digest                                                     |
| Release  | A run of the deploy workflow waits for approval, backs up (production), then runs the tested digests                            |
| Traffic  | Visitor → Cloudflare → Nginx on the droplet → containers                                                                        |
| Origin   | Firewall limited to Cloudflare's ranges, plus Authenticated Origin Pulls with a zone certificate                                |
| Staging  | An on-demand droplet behind a Cloudflare Access login, created by script or by the Release Console, removed by a destroy script |
| Access   | SSH through Cloudflare Tunnel, with port 22 closed. The Recovery Console is the break-glass route                               |
| Cookies  | Host-only on the API host. `COOKIE_DOMAIN` stays empty in every environment                                                     |
| Secrets  | Infisical (one project per environment), written to mounted read-only files at deploy                                           |
| Backups  | Nightly and encrypted, to a private Spaces bucket in `sgp1`. 30 daily and 12 monthly                                            |
| Media    | Spaces in `sgp1`, one bucket per environment, served through the CDN; `pnpm spaces:copy` copies one bucket into another         |
| Rollback | Redeploy the previous digests when a health check fails                                                                         |

## Developer portal

The developer portal is not part of the product images. It runs locally behind its own sign-in (`pnpm portal:persistent`), or from its own image (`docker/developer-portal`) on a server or a developer's Mac. The image is reached only through a Cloudflare tunnel, with Cloudflare Access over the whole host, and serves static files with no secrets. See `docker/developer-portal/README.md`.

`pnpm portal:gate` is the release gate for a hosted portal. It checks that:

- requests without Access are refused, for pages and static assets alike, and a made-up token is refused;
- the link-check service token reads every probe, with `noindex`, and opens no other host;
- the server's own address refuses direct connections.

The Deploy tools workflow with `part: portal` ships the image to the tools server and then runs the gate. A release counts only when every check passes; when one fails, the workflow stops the portal and the job fails.

`noindex` and robots directives are not access control. The local sign-in screen is not a hosted access design.

The repository is public. Private deployment does not make committed source private, so never commit credentials or confidential values.

## Limitations

- `pnpm production:proof` runs the stack on one machine with stand-ins for GHCR, Spaces and Cloudflare's certificates. It does not exercise a real droplet.
- The API image has no pnpm or tsx, so package scripts cannot run inside it. Use the compiled `dist` entry points.

## Where to go next

- [Operations overview](/operations/overview): the operational tools, the background jobs and the runbooks for secrets and backups.
- [Release Console](/tooling/release-console): the dashboard that deploys, rolls back and watches each environment.
- [Commands](/reference/commands), [GitHub workflows](/reference/workflows) and [Environment variables](/operations/environment-variables): the names to look up during a release.
- [Troubleshooting overview](/troubleshooting/overview): symptoms and fixes.
