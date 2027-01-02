---
title: Projects and repositories
description: How the console models a project, its repositories, environments and vendor slots; the Add a project wizard, the GitHub Connect terminal, Project settings › Repositories, and the repository file `.release-console.json`.
status: implemented
audience: [operator, backend, frontend]
last_verified: '2027-01-02'
search_keywords: release console project repository workspace environment vendor slot cloud edge secrets manager add a project wizard connect github cli gh sign in branch repository file release-console.json menus parts console.db
source_of_truth:
    - apps/release-console/src/app/pages/add-project.ts
    - apps/release-console/src/app/pages/repository-editor.ts
    - apps/release-console/src/app/pages/project-page.ts
    - apps/release-console/src/app/shared/github-sign-in.ts
    - apps/release-console-api/src/projects
    - apps/release-console-api/src/store
    - apps/release-console-api/src/vendors
    - packages/release-console-contracts/src/projects.ts
    - packages/release-console-contracts/src/release-manifest.ts
    - packages/release-console-contracts/src/secrets-place.ts
    - scripts/release-console/github-login.mjs
    - scripts/release-console/gh-tools.mjs
    - scripts/release-console/ensure-git.mjs
    - .release-console.json
---

# Projects and repositories

The console starts with no projects. The operator adds every project, Saha Textile included, with **Add a project**, and connects it on its Connections tab. This page describes what a project holds, the wizard that makes one, how a repository is changed afterwards, and the file a repository uses to describe itself.

## The model

A project belongs to a workspace and has one or more repositories. Each repository has:

| Slot                         | Choices                                                                                                                                                                                 | Rule                                                                          |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| One source-code vendor       | GitHub, GitLab, Bitbucket or Azure Repos                                                                                                                                                | One per repository                                                            |
| One or more cloud platforms  | DigitalOcean, AWS, Google Cloud or Azure                                                                                                                                                | Each environment runs on one of them or on this computer                      |
| One or more edge platforms   | Cloudflare, AWS CloudFront with Route 53, or Fastly                                                                                                                                     | Each domain belongs to exactly one                                            |
| One or more secrets managers | Infisical Cloud, Infisical (self-hosted), AWS Secrets Manager, Google Secret Manager, Azure Key Vault, Doppler, HashiCorp Vault or OpenBao, GitHub Actions secrets, files on the server | Each environment reads one of them, at a place inside it, or reads no manager |
| Its own menus                | The screens listed in its `.release-console.json`                                                                                                                                       | Optional                                                                      |

An environment that reads **no manager** uses env files written by hand, outside the console, and the console reads nothing for it. A self-hosted manager needs its server's address.

### Vendors with screens

GitHub, DigitalOcean, Cloudflare and Infisical Cloud have screens. Infisical Cloud's screen is Run › Controls › Secrets, which its own menu group also opens. Any other vendor can be chosen; its group shows **Screens later**.

Each vendor is an adapter behind one shape per slot (source code, cloud, edge) in `apps/release-console-api/src/vendors/`. Screens for another vendor start with an adapter there.

### An Infisical place

An environment's place in Infisical is typed in one of two forms:

| Form                         | Reads                 | Example                              |
| ---------------------------- | --------------------- | ------------------------------------ |
| `project/environment`        | The whole environment | `saha-textile-local/Development`     |
| `project/environment/folder` | One folder            | `saha-textile-local/Development/api` |

The environment can be its name as the Infisical dashboard shows it (Development, Staging, Production) or its short name (`dev`, `staging`, `prod`). The console saves the short name, because Infisical's command line takes only that, so the first example is kept as `saha-textile-local/dev`. The form `project · environment · /folder` is read too.

## Add a project

**Add a project** walks through eight steps: Name and workspace, Repositories, Environments, Cloud platforms, Edge and DNS, Secrets managers, Project menus, and Done (a summary). **Next** stays off until the step is complete, with the reason beside it.

| Step               | Complete when                                                                                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name and workspace | The project has a name and a workspace                                                                                                                           |
| Repositories       | There is at least one repository, each with its vendor                                                                                                           |
| Environments       | Every environment has a domain name (`localhost` on this computer) and, for every GitHub repository once Connect has signed in, a branch                         |
| Cloud platforms    | Always. A cloud an environment runs on is ticked by itself and cannot be unticked until that environment moves; any other cloud is ticked only by hand           |
| Edge and DNS       | An edge platform is chosen when any environment runs on a server, each chosen edge names the domain it holds, and every server domain sits under one of them     |
| Secrets managers   | Every environment has a choice (a manager ticked on the left with its place, or no manager), an Infisical place reads, and a self-hosted manager has its address |
| Project menus      | Always. Own menus are optional                                                                                                                                   |

The project opens on its Connections tab ([Connections and keys](./connections-and-keys.md)).

### Branches

On Environments each environment picks the branch its deploys run from, in a search box that lists GitHub's branches plus the ones that exist only on the computer the console runs on (a branch never pushed). The refresh button beside it runs `git fetch` there and asks GitHub again; it never pulls.

The first choice is suggested and shown for checking:

| Environment               | Suggested branch                                                                   |
| ------------------------- | ---------------------------------------------------------------------------------- |
| One that runs here        | The branch checked out on this computer                                            |
| Staging                   | The branch with the environment's own name, else `staging` or `stage`              |
| Production                | The default branch                                                                 |
| A development environment | The branch with the environment's own name, else `dev`, `develop` or `development` |

Branches change afterwards only here or in Project settings › Repositories.

### Connect: the GitHub sign-in

**Connect** links a GitHub repository row to the GitHub CLI (`gh`) on the machine the console runs on: the operator's Mac, or the server the console is deployed to, on macOS, Linux or Windows. Every press opens a terminal popup, which runs the helper's fixed script (`scripts/release-console/github-login.mjs`) and shows that machine's output step by step:

1. **Tools.** git, which `pnpm console:up` installs or brings up to 2.40 with the machine's package manager (`scripts/release-console/ensure-git.mjs`), then git's update check. Then gh: the machine's own, or a pinned release the console downloads into `~/.release-console/tools/`, checked against GitHub's published checksums, with no admin rights (`scripts/release-console/gh-tools.mjs`), then gh's update check. Each update check asks `[y/N]` in the terminal when there is an update and says "No … update available" when there is none. Homebrew updates what Homebrew installed, otherwise the console fetches the newer gh; git goes through apt as root or winget, otherwise the check names the command to run.
2. **Sign in.** A saved sign-in that still answers is named ("Already signed in to GitHub as …"). Otherwise gh's browser sign-in runs: a one-time code entered at `github.com/login/device`, from any device. **Paste a token instead** hands a token to `gh auth login --with-token` on standard input; nothing keeps it.
3. **Git uses this sign-in.** `gh auth setup-git`.
4. **Repository.** Whether the account can open it. A renamed repository is offered under its current name, and single sign-on is named when GitHub asks for it.

Once signed in, the page checks the repository and turns the row green, and the popup says so and asks "Close the terminal? [Y/n]".

- Closing the popup before it finishes stops the sign-in and shows "GitHub connection cancelled."
- A signed-in account that cannot open the repository is said in the row, with **Use another account** and **Check again**, which open the terminal again.
- **Add project** links the sign-in as the GitHub key of every connected repository.
- The popup takes yes or no only for its own questions and runs no typed command.

### The repository's menus in the wizard

A GitHub repository's `.release-console.json` is read only after Connect has signed in, from the branch of the first environment on this computer (the default branch until one is chosen), in this computer's checkout first and on GitHub otherwise.

- When the file is there, the row lists its menus and they arrive ticked on Project menus. The row also says how many parts the file describes and which lines were not used.
- When it is not, the row says so and the menus are ticked by hand on Project menus.
- A repository on another vendor gets its menus ticked by hand.

Either way the repository's menu starts with a group named after it that holds those screens.

### Icons in the wizard

Each step carries its own icon, and every provider shows its logo beside its name: on its card, on the buttons that pick where an environment runs or reads its secrets, in tables, beside domain and address boxes, and in the summary. Project settings › Repositories shows them the same way.

## Changing a repository

Project settings › **Repositories** (also reached from a repository's **Repository settings**) changes a repository after the project exists:

- its role, environments (where each runs, its domains, and which secrets manager it reads and where), cloud platforms, edge platforms with their domains, secrets managers, and own menus;
- **+ Add repository**: a vendor and `owner/name`. The repository starts with the first repository's environments, clouds and edges, keys included, and with the own menus of its `.release-console.json` when GitHub has one;
- **Remove repository**: the project keeps at least one repository, and its keys stay.

| When                                         | What happens                                                                               |
| -------------------------------------------- | ------------------------------------------------------------------------------------------ |
| A slot stays                                 | It keeps its keys                                                                          |
| A cloud, edge or secrets manager is added    | It starts without a key                                                                    |
| A cloud is removed                           | The environments that ran on it move back to this computer                                 |
| A secrets manager is removed                 | The environments that read it move back to no manager                                      |
| A repository is saved                        | Key ids the project does not hold are dropped                                              |
| Somebody else changed it since you opened it | The save is refused and nothing is saved. Open the repository again, then make your change |

An environment can only run on a cloud, and read a secrets manager, that its repository has.

The form sends the copy of the repository it was opened with, which is how the console notices somebody else's change (409). After a refusal the page reads the project again. Saving what is already saved changes nothing and writes no audit line.

On the console's own server, adding or removing a project and adding, changing or removing a repository take the device check and are written to the audit ([Devices, passkeys and the device check](./devices-and-passkeys.md#what-takes-the-device-check)).

## The repository file

A repository describes itself to the console in one file at its root, `.release-console.json` (version 2):

| Key                                                                           | Holds                                                                                                                          |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `product`                                                                     | The product's name and kind                                                                                                    |
| `parts`                                                                       | Each app, worker and data service with its compose service name, the domain it answers on, its health and operations addresses |
| `commands`                                                                    | The local pipeline and stack commands; only `pnpm <script>` from the repository root                                           |
| `deploy`                                                                      | The workflow files and the migrations folder                                                                                   |
| `secrets`                                                                     | The name list                                                                                                                  |
| `payments`, `messages`, `clients`, `seo`, `jobs`, `backups`, `links`, `menus` | The keys that turn on screens; `menus` lists the repository's own menus                                                        |

Rules:

- The file never holds a secret. Keys stay in Infisical.
- The file never adds a project.
- Version 1, `{ "menus": [...] }`, is read too.
- The schema lives in `packages/release-console-contracts/src/release-manifest.ts`. An unknown key is reported as not used and a line it cannot read is skipped with the reason, so one bad line never hides the rest.

In this repository the file lists eight parts (the API, the worker, the storefront, the admin, MongoDB, Redis, Meilisearch and the edge) and four own menus: Payments, Messages, Client versions and Search engines, described in [Shop screens](./shop-screens.md).

## Where the data lives

| What                                                                                                                     | Where                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Accounts (names, pictures, PIN and password hashes, lock state), projects, key links, audit trail, stats and run history | `console.db` (SQLite) in the console's data folder: the Docker volume `saha_textile_release_console_data`, or `CONSOLE_DATA_DIR` |
| Key values                                                                                                               | Infisical only, read by the console from its key file                                                                            |

The database file is readable by its owner only.

## Routes

| Method | Path                                     | What it does                                                                                |
| ------ | ---------------------------------------- | ------------------------------------------------------------------------------------------- |
| GET    | `/api/projects`                          | Projects and workspaces                                                                     |
| POST   | `/api/projects`                          | Adds a project                                                                              |
| DELETE | `/api/projects/:id`                      | Removes a project with its key links                                                        |
| POST   | `/api/projects/:id/repositories`         | Adds a repository                                                                           |
| PUT    | `/api/projects/:id/repositories/:repoId` | Changes a repository                                                                        |
| DELETE | `/api/projects/:id/repositories/:repoId` | Removes a repository                                                                        |
| GET    | `/api/repository-branches`               | A repository's branches on GitHub and on the computer the console runs on                   |
| POST   | `/api/repository-file`                   | A GitHub repository's own menus from its `.release-console.json`, before it joins a project |
| GET    | `/api/local/github/status`               | Whether the GitHub CLI is installed and signed in, and as whom                              |
| GET    | `/api/local/github/check`                | Connect's first step: whether the sign-in still answers and can open the repository         |
| POST   | `/api/local/github/login`                | Starts the GitHub CLI's browser sign-in                                                     |
| POST   | `/api/local/github/login-token`          | Signs in with a pasted token, passed to gh on standard input                                |
| POST   | `/api/local/github/login/:id/answer`     | Answers the Connect terminal's yes or no question                                           |
| POST   | `/api/local/github/login/:id/stop`       | Stops a sign-in that is still waiting                                                       |
| GET    | `/api/audit?project=`                    | Who did what, newest first (the latest 500)                                                 |

On the console's own server, the project and repository changes take the device check (`pin` in the body) and are audited.

## Related pages

- [Connections and keys](./connections-and-keys.md)
- [Levels, menus and screen layout](./navigation-and-screens.md)
- [Secrets and rotation](./secrets-and-rotation.md)
