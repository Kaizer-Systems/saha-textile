---
title: Coverage screen
description: The Ship › Code › Coverage screen of the Release Console; where its numbers come from, the tree and the map, a file's lines, gaps and tests, running a test file on the Mac, comparing runs, and its routes.
status: implemented
audience: [frontend, backend, operator]
last_verified: '2027-01-02'
search_keywords: release console coverage istanbul vitest tree map honeycomb gaps tests failures changed lines compare runs slowest tests run a test file coverage-final.json meta.json artifact floor
source_of_truth:
    - apps/release-console/src/app/screens/coverage-screen.ts
    - apps/release-console/src/app/screens/coverage-view.ts
    - apps/release-console/src/app/screens/coverage-file.ts
    - apps/release-console/src/app/screens/coverage-map.ts
    - apps/release-console-api/src/code-coverage
    - packages/release-console-contracts/src/coverage.ts
    - scripts/coverage.mjs
    - scripts/test-report/tests-reporter.mjs
    - scripts/release-console/coverage-local.mjs
    - docker/release-console/compose.yaml
---

# Coverage screen

**Ship › Code › Coverage** shows how much of the code the tests run, for a CI run of any commit or for this Mac's latest `pnpm coverage`. Everything on it is worked out from Istanbul's coverage data, Vitest's test results and git, so it holds for any JavaScript or TypeScript code. The screen gives the facts that point to a failure's cause; it does not write the cause itself.

## Where the numbers come from

`pnpm coverage` writes, for each workspace:

| File                                       | Holds                                                                                                                                                              |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `coverage/<workspace>/coverage-final.json` | Istanbul's line data                                                                                                                                               |
| The workspace's summary                    | Its totals                                                                                                                                                         |
| `tests.json`                               | Each test's outcome, written by `scripts/test-report/tests-reporter.mjs`, which keeps a failure's expected and received values apart and the lines it went through |
| `coverage/meta.json`                       | The repository root the reports' paths start with, the commit, branch and CI run, whether the copy had uncommitted changes, and each workspace's result            |

A run of some workspaces keeps the others' entries in `meta.json`.

The tests of `api` and `adapters-db-mongo` need a MongoDB. In a working copy (git worktree) the command runs them only on a server named with `MONGODB_HOST` and `MONGODB_PORT`; without one it stops and says so, because they would otherwise run on the server the main folder's shop uses.

CI runs the tests as one job for each area of the code. Its last one, **Tests at 100% coverage**, puts their files together and keeps them as the run's `coverage` artifact for 90 days, also when tests fail. An area whose code a change left alone is skipped, so that run has no figures for its files ([The test areas in CI](../../backend/testing-and-coverage.md#the-test-areas-in-ci)).

### Reading a CI run

The console API reads a CI run through the repository's GitHub key, which needs Actions and Contents read: the run's artifact (unzipped with Node's own zlib), the commit's file list, and a file's text at that commit.

### Reading this Mac

This Mac's copy is read through the helper (`GET /coverage/meta`, `/coverage/report`, `/coverage/files`, `/coverage/text`, `/coverage/diff`).

- The helper refuses any file git ignores, so env files and keys never reach the screen.
- The helper names its repository, so another project's screen does not show it.

### Memory

A run is read and added up once, one workspace's report at a time. The last three stay in memory, each until ten minutes after the last look at it; then it is read again when somebody opens it. A run's reports are about 25 MB, and about 130 MB once parsed, which is why the console's container has 1 GB with a 768 MB heap (`docker/release-console/compose.yaml`). On the $6 tools server the console reads one CI run at a time and keeps only that one in memory.

## The Tree tab

The tree lists every file of the commit, folders first.

- Measured files show statements, branches, functions and lines.
- Each folder shows the sums of the counts under it, never an average of percentages, up to the top row for the whole codebase.
- Shares are rounded down to one decimal, so 99.96% reads 99.9%.
- Green is 100%, amber from 80%, red below.
- A workspace whose tests failed carries a red pill.

| Control                    | Does                                                                                                                                     |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Filters                    | Below 100%, measured only, lowest first                                                                                                  |
| **Find a file**            | Keeps the files whose names match                                                                                                        |
| **Open every gap**         | Opens every folder under 100%                                                                                                            |
| **Changed in this commit** | Keeps only the files the commit touched, and says how many of its changed lines ran                                                      |
| **Changed since**          | The same against the default branch                                                                                                      |
| **Slowest tests**          | Lists the run's ten slowest test files                                                                                                   |
| **Compare with**           | Reads another CI run (or This Mac) and adds a Δ column: how each row's statements share moved since that run, ▲ up, ▼ down, ±0, or "new" |

The two **Changed** filters check a change against the rule that every change keeps its own code at 100%.

On a desktop the map's honeycomb also heads the Tree tab.

## A file at the side

A click opens the file beside the tree. The address keeps the file and line, so a link opens the same view.

### Lines

**Lines** shows the code with syntax colours (highlight.js, for TypeScript, JavaScript, HTML, styles and JSON), how many times each line ran, and an edge beside each line:

| Edge       | Meaning                         |
| ---------- | ------------------------------- |
| Thin green | The line ran                    |
| Amber      | The line ran, but not every way |
| Red        | The line never ran              |

Each gap is said in words with the code quoted:

- `never true: <condition>`
- `never false: …`
- `never reached: the part before || was always true`
- `never needed: the value before ?? was never empty`
- `never called: name()`
- `never used: this default value`
- `never reached: this case`

A strip beside the code marks where the gaps are; a press jumps there.

### Gaps

**Gaps** lists every gap in reading order, a block that never ran counted once.

### Tests

**Tests** lists the test files beside the file (`x.spec.ts` or `x.test.ts` there, or in its package's `test/` folder) with each test's outcome and time, and every failure in them or through the file: its message, expected and received side by side, and each line it went through as a link that opens that file at that line.

A note warns when the file changed after its run, so its lines may have moved.

### Run a test file

The Tests tab can run each test file beside the file, or holding a failure through it, on this Mac.

1. Press the run button beside the test file.
2. Pass the device check.
3. The helper's `test-file` job runs `vitest run` on that file in its own workspace. Its log shows in the tab.

One test run goes at a time. The helper refuses anything that is not a `*.spec` or `*.test` file inside a workspace of `apps/` or `packages/` in this copy.

## The Map tab

The map shows a folder's contents on one honeycomb: the hotter a cell, the more lines it leaves uncovered. The biggest gaps follow as bars. A folder cell goes inside it; a file cell opens the file.

Its pill reads **FLOOR n · OWN FILES 100** and is red while a workspace failed. The floor is `COVERAGE_FLOOR` in `scripts/coverage.mjs`.

## Keys

| Key                      | Does                           |
| ------------------------ | ------------------------------ |
| `/`                      | Finds a file                   |
| Esc                      | Closes the file                |
| `n`, `p`                 | Step through the file's gaps   |
| `t`                      | Shows the file's tests         |
| Arrow keys, Enter, Space | Move through and open the tree |

## Routes

| Method | Path                                      | What it does                                                                                                                  |
| ------ | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/projects/:p/repos/:r/coverage/runs` | The CI runs that kept coverage reports, and this Mac's latest                                                                 |
| GET    | `/api/projects/:p/repos/:r/coverage/tree` | A run's tree with every folder's sums: `source=ci\|mac`, `run`, and optionally `base=` a commit or a branch for changed lines |
| GET    | `/api/projects/:p/repos/:r/coverage/file` | One file's text, lines, gaps, tests and failures (`path`)                                                                     |
| POST   | `/api/local/run/test-file`                | Runs one test file on this Mac, with the test file's `path`, after the device check                                           |

## Limitations

- Running a test file needs the Mac helper, so it is not offered on the console's own server.
- CI runs are not connected until a GitHub key is linked. This Mac needs no key.

## Related pages

- [Code, pull requests and pipelines](./code-and-pull-requests.md)
- [This Mac and the Mac helper](./this-mac-and-the-helper.md)
- [Readiness, testing and observability](../../backend/readiness-testing-and-observability.md)
