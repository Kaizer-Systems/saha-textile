---
title: Troubleshooting overview
description: Common local problems and how to fix them.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - docs/getting-started/local-development.md
    - scripts/secrets/pull.mjs
    - scripts/secrets/test-login.mjs
    - e2e/database.ts
    - scripts/validate-developer-portal.mjs
    - apps/developer-portal/plugins/portal-data/compiler.js
    - apps/api/src/invite-local-admin.ts
    - scripts/serve-developer-portal-persistent.mjs
    - scripts/coverage.mjs
    - apps/storefront/src/app/core/config/runtime-config.ts
    - apps/developer-portal-storybook/angular.json
---

# Troubleshooting overview

This page is for anyone whose local environment, installed app, session or portal build misbehaves. It lists the common problems by symptom, with the likely cause and the fix. For failures in business journeys, see [Failure recovery and debugging](/business-flows/failure-recovery-and-debugging).

## Start here

1. Read the error, and note the `x-request-id` from the response.
2. Check `/health/live` and `/health/ready`.
3. Check the API log for that request id.

## Local environment

| Symptom                                                       | Likely cause                                                          | Fix                                                                                                                                                             |
| ------------------------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/health/ready` returns 503                                   | MongoDB or Redis is not running; the answer names which               | Run `pnpm mongo:up` or `pnpm redis:up`, then `pnpm mongo:status`                                                                                                |
| The API refuses to start and lists settings                   | A strict deployment with unsafe settings                              | Fix each listed variable, or set `DEPLOY_ENV=local` for the local stack                                                                                         |
| Port `27017` is taken                                         | A native `mongod` is running                                          | Set `MONGO_HOST_PORT` and match `MONGODB_PORT`                                                                                                                  |
| Transactions fail                                             | MongoDB is not a replica set                                          | Use the Docker profile                                                                                                                                          |
| The API cannot log in to MongoDB or Redis                     | The local services require logins, and `apps/api/.env` lacks them     | Run `pnpm secrets:setup-local`, set `MONGO_AUTH=on` in `docker/mongo/.env` and `REDIS_AUTH=on` in `docker/redis/.env`, then `pnpm mongo:up` and `pnpm redis:up` |
| `pnpm secrets:pull` stops and names settings                  | The file has settings that the local Infisical project leaves blank   | Fill them in Infisical, or run `pnpm secrets:pull --replace` to switch; the old file is kept as `apps/api/.env.before-infisical`                                |
| `pnpm dev` says Infisical is unreachable                      | Offline, or the CLI is signed out                                     | Run `infisical login`; until then the existing `apps/api/.env` is used                                                                                          |
| A new model, index or role is missing locally                 | Release steps have not run since the pull                             | Run `pnpm local:refresh`                                                                                                                                        |
| A test refuses its database                                   | The name does not end in `_it`, `_e2e` or `_test`                     | Use `node scripts/secrets/test-login.mjs run <database> -- <command>`; for the browser suite, `E2E_DATABASE` must end in `_e2e`                                 |
| `pnpm coverage` refuses in a git worktree                     | No test server is named, and the tests would run on the main folder's | Name one: `MONGODB_HOST=127.0.0.1 MONGODB_PORT=<port> pnpm coverage -- <workspace>`                                                                             |
| A `mongo:` command cannot log in, or opens the wrong database | It reads `MONGODB_*` from the terminal, not from `apps/api/.env`      | Set them for that command, or run `pnpm local:refresh`, which reads the file                                                                                    |
| Search answers 503                                            | Meilisearch is unset or down                                          | Set `MEILISEARCH_HOST` and run `search:rebuild`                                                                                                                 |
| Uploads stay queued                                           | The worker or Redis is not running                                    | Run `pnpm redis:up` and `worker:dev`                                                                                                                            |
| Uploads are refused with a storage error                      | Spaces is not configured                                              | Set `SPACES_KEY`, `SPACES_SECRET` and `SPACES_BUCKET`                                                                                                           |
| Server rendering fails on TLS                                 | Node does not trust the local certificate                             | Start with `NODE_OPTIONS=--use-system-ca`                                                                                                                       |
| The browser calls `localhost` in the stack                    | `/config.json` did not parse                                          | Check that Nginx serves the file                                                                                                                                |
| No code arrives locally                                       | The console provider logs instead of sending                          | Set `OTP_LOCAL_FIXED_CODE`                                                                                                                                      |
| `invite:local-admin` finds no Administrator                   | The invitation is sent in the name of an active Administrator         | Run `pnpm --filter @saha-textile/api bootstrap:first-admin -- --email <address>` first                                                                          |
| Database tests time out in setup hooks                        | Too many index builds on a fresh database                             | Connect with `autoIndex: false` and sync only the file's own indexes                                                                                            |

## Installable app

| Symptom                                           | Likely cause                                                                                                                                         | Fix                                                                                                                                  |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| A deployed manifest shows the built-in icons      | The storefront container has no `SAHA_TEXTILE_PUBLIC_CONFIG`, so the manifest asks `localhost`                                                       | Set the variable on the storefront container                                                                                         |
| Get the App opens the how-to popup in Chrome      | Chrome has not offered to install: the app is installed already, or the page is not on HTTPS                                                         | Test a production build over HTTPS in a profile without the app                                                                      |
| No service worker on the local development server | The worker registers in production builds only                                                                                                       | Build the storefront and serve the production output                                                                                 |
| Shoppers stay on an old build after a release     | A cache holds `/sw.js`                                                                                                                               | Keep `Cache-Control: no-cache` on `/sw.js` through Nginx and Cloudflare                                                              |
| Clicks do nothing on a deployed page              | The app did not start in the browser: `/config.json` is missing or names `localhost`, or the content security policy blocks something the page needs | Read the browser console. Serve the right `/config.json`, or allow the needed origin in `docker/production/nginx/edge.conf.template` |

## Sessions

| Symptom                                 | Likely cause                           | Fix                                                                          |
| --------------------------------------- | -------------------------------------- | ---------------------------------------------------------------------------- |
| `403` with `reason: csrf_rejected`      | Stale or missing CSRF token            | The client fetches a token and retries once. Check the `x-csrf-token` header |
| `403` without a reason                  | Missing permission                     | Do not retry. Check the role and `GET /auth/admin/me`                        |
| `401` with `permissions_changed`        | A role changed                         | Sign in again                                                                |
| Sign-in fails with the correct password | The rate limit was reached             | Wait for the window to pass                                                  |
| PIN refused                             | PIN locked, or suspended after a reset | Sign in with the password                                                    |

## Portal

| Symptom                                         | Likely cause                                                   | Fix                                                                                                                                                                |
| ----------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| "was verified … before newer sources"           | A declared source changed                                      | Review the page, then update `last_verified`                                                                                                                       |
| "Schema Nebula must expose"                     | A model was added or removed                                   | Update `docs/_data/instruments/schema-nebula.json` and the compiler counts                                                                                         |
| Storybook port error                            | Port 6006 is taken, or the shell may not listen on local ports | Stop what holds the port, or run it from an unrestricted terminal                                                                                                  |
| "last_verified must equal"                      | An instrument page's date differs from its data                | Set one date on the six instrument pages, `docs/_data/portal-manifest.json`, the files in `docs/_data/instruments/` and the snapshot in `project-progress.mdx`     |
| The developer portal says "Closed for a moment" | The program that checks sign-ins is not answering              | On a Mac, `pnpm portal:persistent` starts it again within seconds; read its terminal if it does not. On the server, run **Deploy tools** with `start` and `portal` |

## Where to go next

- [Failure recovery and debugging](/business-flows/failure-recovery-and-debugging): a journey that fails for a shopper or a member of staff.
- [Local development](/getting-started/local-development): the set-up the fixes above assume.
- [Readiness, observability, and verification](/backend/readiness-testing-and-observability): what the health endpoints and the logs report.
- [Backups and restore](/operations/backups-and-restore) and [Deploy and recovery](/deployment/deploy-and-recovery): problems on a server.
- [Commands](/reference/commands): every command named on this page.
