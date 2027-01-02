---
title: Release pipeline
description: How a change moves from a branch to production, and how production runs the exact images staging tested.
status: implemented
audience: [operator, backend]
last_verified: '2027-01-02'
source_of_truth:
    - .github/workflows/ci.yml
    - .github/workflows/publish-images.yml
    - .github/workflows/deploy.yml
    - .github/workflows/deploy-tools.yml
    - docker/images/Dockerfile
    - docker/production/bin/deploy.sh
    - docker/production/bin/rollback.sh
    - scripts/deploy/find-images.sh
    - scripts/deploy/deploy-layout.sh
    - scripts/deploy/move-part.sh
    - .github/workflows/scale.yml
    - .github/workflows/traffic.yml
    - .github/workflows/rotation.yml
    - scripts/coverage.mjs
    - docker/infisical/README.md
    - docs/engineering-live-context/production-deployment-plan.mdx
---

# Release pipeline

A change moves through three long-lived branches, is built into images once, is proven on staging, and reaches production as the same image bytes. Production never rebuilds.

## Branches

| Branch    | Receives                        | Merge method |
| --------- | ------------------------------- | ------------ |
| `dev`     | Feature branches, through PRs   | Any          |
| `staging` | `dev`, through a release PR     | Merge commit |
| `main`    | `staging`, through a release PR | Merge commit |

All three are protected: changes arrive only through pull requests, with no force-push and no deletion. `staging` and `main` also require signed commits. A pull request into `dev` needs one approval; any merge method is allowed.

**Squash merges are for short-lived branches only.** A squash copies the changes into one new commit and records no link to where they came from. Between two permanent branches, Git then keeps comparing against old history, and the next promotion conflicts. A normal merge commit records that the target contains the source, so promotions stay clean without back-merges. `git log --first-parent main` still shows one line per release.

```mermaid
gitGraph
    commit id: "base"
    branch staging
    branch dev
    checkout dev
    commit id: "feature A"
    commit id: "feature B"
    checkout staging
    merge dev id: "release PR 1"
    checkout main
    merge staging id: "release 1"
    checkout dev
    commit id: "feature C"
    checkout staging
    merge dev id: "release PR 2"
    checkout main
    merge staging id: "release 2"
```

## From merge to production

```mermaid
flowchart TB
    A["PR into dev<br/>CI passes"] --> B["Merge into staging<br/>build, prove, push"]
    B --> C[("GHCR<br/>by digest")]
    C --> D["Staging droplet<br/>approval, checks"]
    D --> E["Merge into main<br/>approval, backup"]
    E --> F["Production<br/>same digests"]
```

1. **CI** (`ci.yml`) runs on every pull request into `main`, `dev` or `staging`, and on every push to `main` and `dev`. Its jobs:
    - **Lint & Typecheck**: the repository guards, lint, the script tests and the type check.
    - **The unit tests by area**: the shop, the admin, the API with the worker, the database, the Release Console, and the shared rules with the small services, a job each. An area whose code a change leaves alone is skipped ([The test areas in CI](../backend/testing-and-coverage.md#the-test-areas-in-ci)). A job fails for a failing test, or for a workspace below `COVERAGE_FLOOR` in `scripts/coverage.mjs` (100: one missed statement, branch, function or line fails it).
    - **Tests at 100% coverage**: answers for all the areas and keeps their reports together for the Release Console.
    - **Production builds**: the apps built as they ship.
    - **Developer portal**: every page checked against its sources, then the whole portal built as its image builds it, without the image.
    - **Browser tests on production builds**: the Playwright suite against those builds, then both apps opened on their development servers (`e2e/stack/dev-servers.mjs`), then every kind of PDF drawn by a real browser and read back word by word.
    - **Business flows with two of every part**: the Playwright suite again with two copies of the API, the storefront and the worker and every timed job run 60 times as often, then the races between the API copies and the duplicate checks (see [Any number of copies](/maintenance/any-number-of-copies)).
    - **Speed gate**: Lighthouse on the shop's home page, split into parallel parts.
    - **Release Console**: its lint, types, tests and build, run only when a change touches the console or shared setup.
    - **Layouts**: every `docker/production/layouts/<environment>.yaml` planned as the deploy plans it (a file that is not valid, a stop, or a warning not accepted in the file fails), then each linked server's Nginx link settings, for those files and the examples, checked with `nginx -t` in the link's pinned image, with stand-in private addresses and throwaway certificates from `scripts/deploy/internal-tls.sh` (`scripts/deploy/layout-check.mjs`; locally, `pnpm layout:check -- plans`, then `links`).
2. **Publishing** (`publish-images.yml`) runs when code merges into `staging`, and when `deploy.yml` finds that a commit has no images. It calls CI, runs `pnpm production:proof` on freshly built images, then pushes four images to GHCR: `api` (which also runs the worker), `storefront`, `admin` and `ops`. Four optional images are built beside them from their own Dockerfiles: the Release Console's server agent, the server scaler, the developer portal and the Release Console. A failed optional image never holds back the four. Publish images also runs on every merge into `dev`, for the portal image alone, in its own concurrency group, so it never cancels or holds back a staging publish.
3. **Tags.** Each image is tagged `sha-<commit>` and `tree-<tree hash>`. A merge commit on `main` has a new commit ID but the same Git tree as the tested `staging` commit, so the tree tag finds the tested images. The image's build number, the first 12 characters of the tree hash, is stamped into the shop and the admin.
4. **Deploying** is a separate, manual run of `deploy.yml` for one environment, started from the Release Console (**Ship › Release › Live deploy**) or with **Run workflow** on GitHub. Each environment accepts one branch: `staging` for staging, `main` for production, and any branch for a development server. The workflow:
    1. looks for the commit's images in GHCR by tree tag and reads their four digests, and the server agent's and the server scaler's when they were published; when staging or development finds none, it publishes them first;
    2. for production, stops when the images were never published, because production runs only images that staging published;
    3. waits for approval in the environment's GitHub Environment (`staging`, `production` or `development`);
    4. signs in to Infisical as that environment's deploy identity, writes the release folder and runs `deploy.sh --check-only` on it;
    5. ships the release through the Cloudflare tunnel (`scripts/deploy/deploy-layout.sh`). On one server, the arrangement without a layout file, the folder goes to the server's `deploy` user, which signs in to GHCR, pulls by digest and runs `bin/deploy.sh` (production takes an encrypted backup first). When the environment's layout file places its parts on several servers, the layout's plan runs first and stops on any failed check; each server then receives its own release, and the deploy runs in waves (data, release steps, apps, edges). A deploy to several servers runs **Ship the release and deploy it on the server**, then one step per wave and **Every server goes live**; a failed wave puts back every changed server in reverse order;
    6. checks `/health/live` through Cloudflare, and tags the commit `<environment>-<release id>`.
5. **Rolling back** is the same workflow with `action: rollback`. The server's live release runs `bin/rollback.sh` and swaps the previous release back from images already on disk. With several servers, every server on the newest release goes back, in reverse order, so the layout goes back with the code. Deploying an older tag is the other way back.
6. **Other runs of the same workflow.** `plan_only` prints the layout's plan (where each part runs, what changes and the checks) and deploys nothing. `action: move` moves the database, Redis or search to the server the commit's layout names, before the deploy of that layout (`scripts/deploy/move-part.sh`); `undo-move` and `remove-old-copy` act on the copy a move kept. Each run waits for its own approval. See [Layouts](./compose-and-kubernetes.md#layouts-one-server-or-several).
    - **A move runs as live steps**, one per stage (`move-part.sh --step`), so GitHub and the Release Console follow it stage by stage: **Move · Check** (both servers answer, room for 1.5 × the data, the same version), **Move · Back up**, **Move · Copy**, **Move · Verify**, **Move · Switch**, **Move · Watch** (30 minutes) and **Move · Keep** (the old copy stopped and kept for 7 days). Each step's own requests keep their time limits; the step's limit is only the last guard.
    - **Move · Put back** runs only after a failed step or a cancel (the console's **Stop and put back** before the switch, its **Undo move** during the watch, or a watch line it found worse). Before the switch it removes the new copy, and the old copy goes on serving. From the switch on it puts the part back on the old server, stopping the new copy only once the old server has taken the part over and the part's name points there; otherwise the new copy keeps running and the step fails, saying why. A put back that was stopped resumes where it left off. Once Keep has begun, nothing puts the move back: Put back finishes Keep instead, or names what is left to do over SSH, and `undo-move` then starts the kept old copy.
    - `action: restart` restarts one service of a server's live release, or one copy of it, on the server named in the run. It has its own concurrency group, so a restart waiting for approval never holds a deploy back, and the server refuses it while a release is being received or switched there.
    - The Release Console starts one move at a time, whatever its part, and a Redis move waiting for its quiet hour does not start while another runs.
7. **The Release Console's own server** has its own workflow, `deploy-tools.yml`, which starts or stops the console there, in the `tools` GitHub Environment. With `part: portal` it ships the developer portal's image instead and runs `pnpm portal:gate`; a failed check stops the portal.
8. **Changes without a deploy** have their own workflows, each approved in the environment's GitHub Environment: `scale.yml` changes how many copies of the shop, the API, the admin or the worker run, `traffic.yml` takes one copy out of traffic or puts it back, and `rotation.yml` takes one server's address out of the public DNS names or puts it back. See [Deploy and recovery](/deployment/deploy-and-recovery).

Deploys, rollbacks and moves for one environment never run at the same time (the workflow's concurrency group).

## Images

| Image        | Runs                                                |
| ------------ | --------------------------------------------------- |
| `api`        | The NestJS API; the same image runs the worker      |
| `storefront` | The Analog and Nitro server                         |
| `admin`      | The static Angular build behind Nginx               |
| `ops`        | Backup and check tools (`age`, `aws`, `curl`, `jq`) |

The optional images are `saha-textile-release-console-agent` (`docker/release-console-agent`), started on a server only when its environment holds an agent key, `saha-textile-server-scaler` (`docker/server-scaler`), `saha-textile-developer-portal` (`docker/developer-portal`) and `saha-textile-release-console` (`docker/release-console`). A deploy without an agent image runs without the agent, and one without a scaler image runs no [server scaler](/deployment/server-scaler).

GHCR packages are private, and a package published from a workflow is linked to the repository, which lets the workflow token read it. A tag can move; a digest cannot, so every deploy names images by digest.

## How the droplet gets images

The droplet holds no Git clone and no GitHub key. The deploy job sends the release folder and a read-only registry login that expires when the job ends. The last three releases stay on disk, so a restart, reboot or rollback needs no login.

## Workflow hygiene

- **Logs are readable by any signed-in GitHub user**, because the repository is public. Deploy output reports step names and pass or fail only. It never prints a host address, a credential or container logs.
- **Third-party Actions are pinned to full commit SHAs**, because deploy jobs handle secrets.
- **Application secrets live in Infisical**, one project per environment (`saha-textile-staging`, `saha-textile-production` and so on). The deploy job reads only its own project, with a read-only identity that signs in through GitHub's OIDC token.
- **GitHub Environments hold only the way in**: the variables `INFISICAL_IDENTITY_ID` and `API_HOST`, and the secrets `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`. Each server's SSH host, host key, private address and deploy key come from Infisical, `/servers/<name>`. A one-server environment may hold them instead as the variables `SERVER_SSH_HOST` and `SERVER_SSH_KNOWN_HOSTS` and the secret `DEPLOY_SSH_KEY`: all three together or none, used only while its layout has one server. Each Environment requires approval before a deploy starts.
- **The workflow can refuse a blank value.** `allow_blank` names the required settings a deploy may run without; only names tagged `may-deploy-blank` in `docker/production/required-secrets.txt` qualify. `rotate` and `restart_database` change the database, Redis and search secrets on the server; see [Deploy and recovery](/deployment/deploy-and-recovery).

## Related pages

- [Hosting topology](/deployment/production-topology)
- [Deploy and recovery](/deployment/deploy-and-recovery)
- [Compose and Kubernetes](/deployment/compose-and-kubernetes)
