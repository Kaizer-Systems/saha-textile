---
title: Code, pull requests and pipelines
description: The GitHub screens of the Release Console under Ship; the repository's Code screen, pull requests and each one's page, pipelines and job logs, dependencies and images, where their data comes from and how changes are made.
status: implemented
audience: [operator, frontend, backend]
last_verified: '2026-12-26'
search_keywords: release console code files commits branches tags releases compare activity blame search pull requests merge review checks files changed base branch pipelines workflow runs job logs dependencies dependabot images ghcr repository copy git
source_of_truth:
    - apps/release-console/src/app/screens/code
    - apps/release-console/src/app/screens/pulls
    - apps/release-console/src/app/screens/deps-screen.ts
    - apps/release-console/src/app/screens/vendor-screens.ts
    - apps/release-console-api/src/code
    - apps/release-console-api/src/pulls
    - apps/release-console-api/src/families
    - apps/release-console-api/src/products/ship.ts
    - apps/release-console-api/src/products/gh-more.ts
    - packages/release-console-contracts/src/code.ts
    - packages/release-console-contracts/src/pulls.ts
---

# Code, pull requests and pipelines

**Ship › Code** and **Ship › Packages** bring the repository's GitHub pages into the console: its files and history, its pull requests, its workflow runs and their logs, and its dependencies and images. They read GitHub with the repository's GitHub key or CLI sign-in ([Connections and keys](./connections-and-keys.md)). Every change asks for the device check.

Coverage, the fifth screen under Ship › Code, has [its own page](./coverage.md).

## Where the data comes from

| Data                                                                                             | Source                                                   |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| The repository's facts, pull requests, runs, and every change                                    | GitHub's API (the key's `repo` and `workflow` rights)    |
| Everything about files: folder lists with each entry's last commit, a file's text, blame, search | `git`, from the console API's own copy of the repository |
| A pull request's files past GitHub's 3,000                                                       | The same copy, with `git diff`                           |

### The console's copy of the repository

The console API keeps its own copy of the repository in its data folder (`<data>/repositories/<owner>__<name>.git`, a bare clone), fetched with the repository's GitHub key.

- Each read asks GitHub which commit the branch or tag points at. The copy fetches every branch and tag from GitHub only when it does not have that commit.
- The key reaches git through its environment for each command, never in a URL, a file or a log.
- A copy is cloned into a temporary folder and renamed once whole. A half-made copy is replaced, and temporary folders a cut-off clone left are cleared at the next start.
- The same code runs on this Mac and on a server, for any size of repository and any branch or tag. The console's Docker image installs `git` for it.

## The Code screen

Ship › Code › **Code** is the repository as GitHub's Code tab shows it. Its pages are tabs on one screen: **Files**, **Commits**, **Branches**, **Tags**, **Releases**, **Compare** and **Activity**, with **Search** opened from the box in the header.

The address names the tab, the branch, tag or commit, the path and any marked lines (`?tab=files&ref=dev&path=scripts/coverage.mjs#L35`), so every view can be linked and opened again. A branch name on a pull request's page opens this screen on that branch.

### The header

The repository's name and visibility, the search box, **Watch ▾** (watching, not watching, ignoring), **Fork ▾** (the forks, and making one in the signed-in account, with its name and the default branch only) and **Star**, each with its count.

### Files

- **The branch and tag switcher.** Its Branches and Tags lists mark the default branch, the one shown and branches under a rule. A name no branch has offers to create it from the one shown.
- The counts of branches and tags, **Go to file**, **Add file ▾** (create or upload) and **Code ▾** (the HTTPS, SSH and GitHub CLI clone addresses to copy, Download ZIP of the ref, Open with GitHub Desktop, and Codespaces on GitHub).
- The ref's newest commit with its checks and the number of commits.
- Folders first, then files, each with the last commit that changed it and when.
- The folder's README as GitHub draws it, with tabs for the licence, code of conduct, contributing guide and security policy when the repository has them, and an outline of its headings.

The right column holds About (description, website and topics, editable), Releases, Packages, Deployments (the repository's GitHub environments), Contributors and Languages, the bar and dots in GitHub's own colour for each language. GitHub works out contributors and languages from the default branch.

Packages needs GitHub's `read:packages` right. Without it the box says so, and **Add the Packages right** opens the GitHub sign-in to approve it on GitHub's own page.

### A file's page

- The file tree on the left (behind **Files ▾** on a phone), the path with each folder a link and a copy button, and the last commit that changed the file with its History.
- **Code** shows the file with line numbers and syntax colours. **Blame** adds a column naming the commit of each run of lines, with the file as it was before that commit one click away. A Markdown file opens as **Preview**.
- A file over 1 MB or not text shows its size with Raw and Download. Pictures show as pictures.
- Clicking a line number marks the line, shift-click a range, and the address keeps them.
- Raw, copy, download, ✎ Edit and ⋯ (Copy permalink pinned to the commit, View on GitHub ↗, Delete file) sit above the code.

Every folder, file, tab and marked line has its own address. A folder, file or tab opens at the top of the page; switching Code, Blame and Preview keeps the place. An address that names a file as a folder opens the file in its place.

### Changing files

Edit, create, upload (up to 100 files of 25 MB each) and delete all end in the same commit box: the commit message, and where it goes.

- By default the change goes on a fresh branch with a pull request into the branch shown.
- Straight onto the branch is offered only where no rule guards it.
- The commit is made by GitHub (`createCommitOnBranch`), so it is signed and shows as Verified.
- The commit message is the person's own. The console adds nothing.

### Commits, branches, tags and releases

| Tab          | Shows                                                                                                                                                                                                                                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Commits**  | The ref's commits, newest first and grouped by day, 100 at a time as the end of the list comes into view, filtered by author and by days: a first and a last day picked in one calendar, or a first day alone. From a file's History, only that file's commits. A row opens the commit's changes, ⧉ copies its id and `<>` opens the files as they were |
| **Branches** | GitHub's views (Overview, Yours, Active, Stale for no commit in 90 days, All) with search, each branch's last commit, how far it is behind and ahead of the default branch, its pull request and its checks                                                                                                                                             |
| **Tags**     | Tags with their commit and date and their .zip and .tar.gz                                                                                                                                                                                                                                                                                              |
| **Releases** | Releases with their notes as GitHub draws them, their files and download counts                                                                                                                                                                                                                                                                         |

On Branches, a branch under a rule shows ⚙ with the rule's requirements instead of rename and delete, and GitHub's refusal of a change a rule forbids shows in the form.

The release form has the tag (fresh or existing), target, title, notes with GitHub's **Generate release notes**, pre-release, latest, drafts and up to 10 attached files.

### Search, Compare and Activity

- **Search** finds text in any branch or tag of the console's copy (`git grep`, case-insensitive, the first 500 matching lines), grouped by file with line numbers and the match marked. A line opens the file there. GitHub's own code search through its API covers only the default branch.
- **Compare** shows two refs side by side: how far the second is ahead of and behind the first, their commits (the newest 250 from GitHub) and their changed files (past GitHub's 300 from the copy). When the two have a pull request it is named with a link; otherwise the box is the Create pull request form.
- **Activity** lists every push, force push, branch made or deleted and merge, newest first, filtered by branch, person and kind.

### Keys

| Key        | Does                                                                         |
| ---------- | ---------------------------------------------------------------------------- |
| `t`        | Go to file: letters in order anywhere in the path, the file's own name first |
| `w`        | The branch switcher                                                          |
| `s` or `/` | Search                                                                       |
| `b`        | Blame                                                                        |
| `y`        | Permalink                                                                    |
| `l`        | Jump to a line                                                               |

Pin, Report and Sponsor, symbol navigation, the github.dev editor and star lists exist only on GitHub and are not shown.

## Pull requests

Ship › Code › **Pull requests** lists the repository's open pull requests (or the newest 30 closed and merged ones), each with its commits, added and removed lines, its checks and where its review stands, read in one GitHub GraphQL query.

A row opens that pull request's own page. The address keeps it (`?pr=7&tab=files`), so a link opens the same view, and Esc goes back to the list.

### A pull request's page

The title wraps with its badge after the last word. Merge, Review, Close, reopen or update, and GitHub ↗ sit at the right; under them the author, the commits and the two branches.

The merge status sits at the top of every tab, as on GitHub's own page: checks running, passed and failed, the review, conflicts with the base branch, a branch behind its base, and why Merge is off. **Merge when ready** appears when the repository allows it.

Every button opens its form with the device check, and the page reads the pull request again once one goes through. While a check runs, the page reads again every 30 seconds. The header, the merge status and the tabs keep 12 px between them.

### The two branches

The base and the head each sit in one box with a button.

- On an open pull request the base's ▾ opens the console's branch picker in its place, listing GitHub's branches (never the head, the base marked "the base now").
- Picking one opens **Change the base branch**, which shows the pull request's commits and files against the base it has and against the one picked, before the device check. Commits come from GitHub's compare; files too, up to the 300 its compare lists, and past that from the console's own copy.
- GitHub's refusal (a rule, a conflict) shows in the form and nothing changes.
- The head's button copies its name. Where the browser keeps the clipboard shut, the name is selected for ⌘C.
- Both names open the Code screen on that branch. A head branch that GitHub has deleted (common after a merge) reads "deleted" and is not a link.

### The tabs

| Tab               | Shows                                                                                                                                                                                                                                           |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Overview**      | The whole description as GitHub draws it, in the console's colours, then the conversation in one time line. Beside it: the reviewers, labels, the environment the base branch deploys to, and the size                                          |
| **Commits**       | Every commit, newest first and grouped by day, 100 at a time. A commit opens its own changes in Files changed, with its whole message and its checks above                                                                                      |
| **Checks**        | Every check on the newest commit with how long it ran. A failed GitHub Actions check opens the last 200 lines of its log, errors red. A check from another tool links to it. **Run failed checks again** opens the Close, reopen or update form |
| **Files changed** | A tree with each folder's added and removed lines, and the chosen file's changes beside it                                                                                                                                                      |

**Overview** in detail:

- The description is GitHub's `full+json` answer's `body_html`; nothing is cut. With three headings or more, an outline beside it lights the one being read and jumps to any.
- A link to another pull request of the repository opens it in the console. Other links open in another tab. A picture GitHub will not show without its own sign-in becomes its name and a link.
- The conversation holds comments and reviews as GitHub draws them, pushes grouped as GitHub groups them, labels, renames, merges, and the newest commit's checks (when they started, each failure with a link to its log, all passed).
- A long conversation reads its first page and the newest nine. The rest is named with a link to GitHub.
- The comment box sends through the Comment form, with the device check.

**Commits** come from GitHub's compare list, which pages past the 250 a pull request's own list stops at (up to 10,000). Each commit's check result comes from one GraphQL read per page.

**Files changed** in detail:

- The chosen file shows old and current line numbers, syntax colours, added lines green, removed lines red and each `@@` section cyan.
- A renamed file shows old → current name. A binary file shows its size before and after. A change of more than 400 lines opens folded with **Show all**.
- **Whole file** shows the file with its changes marked.
- Viewed ticks are kept per person in the browser, for the pull request's newest commit.
- Keys: `/` finds a file, `j` and `k` step through files, `n` and `p` through changes, `1` to `4` open the tabs.

### Past GitHub's 3,000 files

GitHub lists at most 3,000 of a pull request's files. Past that, the console reads every file and change from its own copy of the repository with `git diff`. When the copy cannot be brought up to date, the list shows GitHub's first 3,000 and says how many are missing and why. **Whole file** and binary sizes always read the copy.

## Pipelines and job logs

### Pipelines

Ship › Code › **Pipelines** has three tabs.

| Tab             | Does                                                               |
| --------------- | ------------------------------------------------------------------ |
| **All runs**    | GitHub Actions' latest 30 runs                                     |
| **Start a run** | Starts a workflow on a ref; for `deploy.yml`, with its environment |
| **Failed run**  | A failed run, with running its failed jobs again                   |

A run can also be cancelled or run again in full, and a workflow turned on or off.

On the console's own server, starting and re-running a workflow are cloud changes and wait 5 seconds: every workflow changes a server, and for `deploy-tools.yml` the dialog says the console on its server restarts from the chosen ref.

### Job logs

Ship › Code › **Job logs** shows the finished job the title's **Job** pick names: its log from GitHub (its last 8 MB) as a bar a minute in India time, the error lines stacked in red, and the error lines merged under the chart, each with the step that was running when it was written and its time in India time.

An error line is GitHub's `##[error]`, a test runner's `FAIL`, pnpm's `ELIFECYCLE`, npm's `ERR!`, a `✖`, an `Error:` or a TypeScript error.

## Packages

### Dependencies

Ship › Packages › **Dependencies** has two parts.

- **Alerts.** GitHub's open Dependabot and code-scanning alerts (both free for a public repository; the GitHub key needs those two read permissions), read on opening and hourly. The **Dismiss or reopen an alert** tab changes one.
- **Dependency risk** as a honeycomb, one group a distance (a major, a minor, a patch behind), the first twelve of each. Hovering a cell says current → latest.

The versions are those `pnpm-lock.yaml` pins at the newest commit CI ran (the default branch when nothing ran), compared with each package's latest on the npm registry: what `pnpm outdated` compares, the same on the Mac and on the console's server. The answer is kept an hour. **Check again** reads afresh.

### Images and Marketplace

The repository's own container images on GHCR show as cards: each newest version's tag and digest, and a ring with its own size in the middle (config and layers, compressed, the linux/amd64 image of a multi-platform one; MB, or GB from 1 GB) whose fill compares it with the largest image's.

An image GHCR gives no size for has the empty ring. GitHub lists images only for a sign-in with `read:packages`; without it the card says how to add it.

## Routes

All sit under `/api/projects/:p/repos/:r/github`.

| Method | Path                                                                                                                                                                                                                               | What it does                                                                                                                   |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| GET    | `/code/repo`                                                                                                                                                                                                                       | The Code screen's header, right column and counts                                                                              |
| GET    | `/code/tree?ref=&path=`                                                                                                                                                                                                            | A folder with each entry's last commit and its README                                                                          |
| GET    | `/code/doc?ref=&path=`                                                                                                                                                                                                             | A community file as GitHub draws it                                                                                            |
| GET    | `/code/refs`, `/code/paths?ref=`                                                                                                                                                                                                   | Every branch and tag name; every path of a ref (Go to file)                                                                    |
| GET    | `/code/file?ref=&path=`, `/code/raw?ref=&path=`                                                                                                                                                                                    | A file's text (up to 1 MB), size, kind and last commit; its bytes                                                              |
| GET    | `/code/blame?ref=&path=`                                                                                                                                                                                                           | A file's blame runs                                                                                                            |
| GET    | `/code/zip?ref=`                                                                                                                                                                                                                   | The ref as GitHub's .zip                                                                                                       |
| POST   | `/code/markdown`                                                                                                                                                                                                                   | Markdown drawn by GitHub for Preview                                                                                           |
| GET    | `/code/history?ref=&path=&author=&since=&until=&after=`                                                                                                                                                                            | Commits 100 at a time by GitHub's cursor                                                                                       |
| GET    | `/code/branches`, `/code/rules?branch=`                                                                                                                                                                                            | The branches with behind and ahead, pull request and checks; the rules over a branch                                           |
| GET    | `/code/tags?after=`, `/code/releases?page=`, `/code/notes?tag=&target=&previous=`                                                                                                                                                  | Tags; releases; generated release notes                                                                                        |
| GET    | `/code/search?ref=&q=`                                                                                                                                                                                                             | Search in the console's copy                                                                                                   |
| GET    | `/code/compare?base=&head=`, `/code/compare/diff?base=&head=&path=&whole=`                                                                                                                                                         | Two refs compared; a file's changes between them                                                                               |
| GET    | `/code/activity?ref=&actor=&kind=&after=`                                                                                                                                                                                          | The repository's activity                                                                                                      |
| GET    | `/code/packages`                                                                                                                                                                                                                   | Its packages (needs `read:packages`)                                                                                           |
| POST   | `/code/branch`, `/code/branch/rename`, `/code/branch/delete`, `/code/commit`, `/code/release`, `/code/release/delete`, `/code/asset`, `/code/asset/delete`, `/code/about`, `/code/watch`, `/code/star`, `/code/fork`, `/code/pull` | Each change on the Code screen, with the device check in its body; audited as `code-<action>` (`-refused` when GitHub refuses) |
| GET    | `/pulls?state=`                                                                                                                                                                                                                    | Pull requests: open, or closed and merged                                                                                      |
| GET    | `/pulls/:n`                                                                                                                                                                                                                        | One pull request's page: everything above its tabs with its description and conversation                                       |
| GET    | `/pulls/:n/commits?page=`, `/pulls/:n/commits/:sha`                                                                                                                                                                                | Its commits 100 to a page; one commit                                                                                          |
| GET    | `/pulls/:n/files`, `/pulls/:n/diff?path=&whole=&commit=`                                                                                                                                                                           | Its changed files; a file's changed lines                                                                                      |
| GET    | `/pulls/:n/checks/:job/log`                                                                                                                                                                                                        | A failed check's log                                                                                                           |
| GET    | `/pulls/:n/base-preview?base=`                                                                                                                                                                                                     | Its commits and files against another base                                                                                     |
| GET    | `/runs`                                                                                                                                                                                                                            | Workflow runs                                                                                                                  |

Pull request and pipeline changes go through the product forms (`POST /api/projects/:p/repos/:r/products/:screen/form/:form`). The other reads:

| Method | Path                                                  | What it does                                      |
| ------ | ----------------------------------------------------- | ------------------------------------------------- |
| GET    | `/api/projects/:p/repos/:r/security`                  | GitHub's open Dependabot and code-scanning alerts |
| GET    | `/api/projects/:p/repos/:r/families/outdated?fresh=1` | Dependency risk (`fresh=1` reads afresh)          |
| GET    | `/api/projects/:p/repos/:r/families/images`           | The GHCR images                                   |
| GET    | `/api/projects/:p/repos/:r/families/job-log?job=`     | A finished job's log figures                      |
| GET    | `/api/projects/:p/repos/:r/families/pipelines`        | The Pipelines screen's shared pieces              |

A request body of up to 40 MB is accepted, so a file of up to 25 MB can be sent as base64 for a commit or a release.

## Related pages

- [Coverage screen](./coverage.md)
- [Releases, approvals and rollback](./releases.md)
- [Release pipeline](../../deployment/release-pipeline.md)
