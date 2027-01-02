---
title: Environment variables
description: Reference of every setting the API, worker, storefront server, browser apps, deploy scripts, Release Console and developer tools read, with what each is for, who reads it and whether a deploy may run without it.
status: implemented
audience: [operator, backend, frontend]
last_verified: '2027-01-02'
search_keywords: environment variables settings env reference api.env release.env NODE_ENV DEPLOY_ENV JWT CSRF MONGODB REDIS MEILISEARCH SPACES MSG91 CCAVENUE PAYPAL OPS_TOKEN SHOP_SERVER_TOKEN ST_PAGE_QUEUE config.json backup.env required optional default
source_of_truth:
    - apps/api/src/config/app-config.ts
    - apps/api/src/config/deployment-hardening.ts
    - apps/api/src/config/sandbox-mode.ts
    - packages/adapters-db-mongo/src/config.ts
    - docker/infisical/variable-names.json
    - docker/production/required-secrets.txt
    - docker/production/compose.yaml
    - docker/production/bin/deploy.sh
    - apps/storefront/src/server/plugins/page-queue.ts
    - apps/storefront/src/server/critical-css-store.ts
    - apps/storefront/src/app/core/config/runtime-config.ts
    - apps/admin/src/app/core/config/runtime-config.ts
    - apps/release-console-api/src/server-mode/server-env.ts
    - apps/release-console-agent/src/main.ts
    - apps/portal-service/src/settings.ts
    - e2e/support.ts
    - scripts/server/servers.mjs
---

# Environment variables

This page lists every setting by name: what it is for, which part reads it, its default, and whether a server deploy may run without it. It holds no values. [Secrets and configuration](./secrets-and-configuration.md) explains where the values are kept and how they reach each part.

## Reading the tables

The **Deploy without it?** column answers for a server (`development`, `staging` or `production`).

| Answer            | Meaning                                                                                                                      |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| No                | The name is in `docker/production/required-secrets.txt`. A release with it blank is refused before anything starts           |
| Only when named   | Required, and a deploy may leave it blank when it names it (`--allow-blank`). The API starts and refuses that service's work |
| Yes               | Optional. Blank, the default applies or the feature is off, as the row says                                                  |
| Set for you       | Compose, the release or the deploy writes it. It is never stored in Infisical                                                |
| Never on a server | For a developer machine or a test run. The renderer leaves it out of every release                                           |

A blank entry in Infisical is the same as no entry: the renderer leaves blank names out of every file it writes. The API applies the same rule to whatever file it is given: a name left empty (`COOKIE_SECURE=`) or holding only spaces is taken out before anything is read (`withoutBlankSettings` in `app-config.ts`), so it gets the default and the rules of a name that is not there. A flag (`COOKIE_SECURE`, `TRUST_PROXY`, `MEDIA_GC_LIVE`) reads `true`, `1`, `false` and `0` in any letter case and refuses to start on any other word, so `yes` or `on` is never taken as off. The API validates every setting once at start with zod. On a server it then applies the checks under [What a server refuses](#what-a-server-refuses) and exits with the whole list of problems, naming settings and never values.

## API and worker

Both read `secrets/api.env` on a server and `apps/api/.env` on a developer machine. The names come from `apps/api/src/config/app-config.ts`, the Mongo adapter's `packages/adapters-db-mongo/src/config.ts` and the inventory `docker/infisical/variable-names.json`, folder `/api`.

### Runtime and network

| Name                                 | Purpose                                                                                                                               | Default                      | Deploy without it? |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ------------------ |
| `NODE_ENV`                           | How the code was built: `development`, `test` or `production`                                                                         | `development`                | No                 |
| `DEPLOY_ENV`                         | Where the process runs: `local`, `development`, `staging` or `production`. Unset with a production build counts as a server           | Unset                        | No                 |
| `PORT`                               | The API's port                                                                                                                        | `4000`                       | No                 |
| `CORS_ALLOWED_ORIGINS`               | The exact browser origins that may call the API, comma-separated                                                                      | The local app addresses      | No                 |
| `TRUST_PROXY`                        | Trust the proxy chain in front of the API (`true` or `false`)                                                                         | `false`                      | No                 |
| `CLIENT_IP_HEADER`                   | The header that carries the visitor's address, for request limits and the audit trail                                                 | Unset                        | No                 |
| `ACTIVE_LOCALES`                     | The languages this deployment serves, comma-separated. Must include `en`                                                              | `en,bn`                      | Yes                |
| `RATE_LIMIT_MAX`                     | Requests one address may make in a window                                                                                             | `100`                        | Yes                |
| `RATE_LIMIT_WINDOW`                  | The length of that window                                                                                                             | `1 minute`                   | Yes                |
| `DELIVERY_REPORT_RATE_LIMIT_MAX`     | Delivery reports a minute MSG91 may send with the right key; without it `RATE_LIMIT_MAX` a minute holds                               | `6000`                       | Yes                |
| `DRAIN_DELAY_MS`                     | How long a stopping copy keeps serving while its readiness already answers 503 (0 to 30000)                                           | `0`                          | Yes                |
| `LOG_LEVEL`                          | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`                                                                        | `info`                       | Yes                |
| `LOG_FORMAT`                         | `json` (one JSON line per event) or `pretty` (coloured lines for a terminal)                                                          | `json` in a production build | Yes                |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | The trace store's address. Unset, nothing is traced or sent. The storefront server and the queue adapter read the same name           | Unset                        | Yes                |
| `SHOP_ORIGIN`                        | The shop's own address: the worker asks it for pages after a Page Builder switch, and links in customer emails open it                | Unset                        | Set for you        |
| `ADMIN_ORIGIN`                       | The admin's own address, which links in staff emails open                                                                             | Unset                        | Set for you        |
| `RELEASE_ALLOWED_BLANK`              | The required names this release left blank on purpose. May name only `MSG91_AUTH_KEY`, `SPACES_KEY`, `SPACES_SECRET`, `SPACES_BUCKET` | Unset                        | Set for you        |

On a server Compose sets `SHOP_ORIGIN` from `STOREFRONT_HOST` and `ADMIN_ORIGIN` from `ADMIN_HOST`. On a developer machine both are optional entries of the `local` project.

### Sessions, cookies and CSRF

| Name                          | Purpose                                                                                                    | Default             | Deploy without it? |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------- | ------------------ |
| `JWT_ACCESS_SECRET`           | Signs access tokens                                                                                        | A development value | No                 |
| `JWT_REFRESH_SECRET`          | Signs refresh tokens                                                                                       | A development value | No                 |
| `JWT_ACCESS_SECRET_PREVIOUS`  | The access key before a planned change, still accepted                                                     | Unset               | Yes                |
| `JWT_REFRESH_SECRET_PREVIOUS` | The refresh key before a planned change, still accepted                                                    | Unset               | Yes                |
| `JWT_ACCESS_TTL`              | How long an access token lives                                                                             | `15m`               | Yes                |
| `JWT_REFRESH_TTL`             | How long a refresh token lives                                                                             | `30d`               | Yes                |
| `CSRF_SECRET`                 | Keys CSRF tokens and every stored hash: one-time codes, reset tokens, guest carts, sessions                | Unset               | No                 |
| `CSRF_SECRET_PREVIOUS`        | The CSRF key before a planned change, still matched                                                        | Unset               | Yes                |
| `SESSIONS_RESET_AT`           | When everyone was signed out after a key leak (an ISO date and time). The sign-in pages say so for 30 days | Unset               | Yes                |
| `COOKIE_SECURE`               | Session cookies carry `Secure` and the `__Host-` prefix                                                    | `true`              | No                 |
| `COOKIE_DOMAIN`               | A cookie domain. Set, cookies carry it and lose the `__Host-` prefix                                       | Unset               | Yes                |
| `ACCESS_COOKIE_NAME`          | The access cookie's name                                                                                   | `st_access`         | Yes                |
| `REFRESH_COOKIE_NAME`         | The refresh cookie's name                                                                                  | `st_refresh`        | Yes                |
| `CSRF_COOKIE_NAME`            | The CSRF cookie's name                                                                                     | `st_csrf`           | Yes                |
| `GUEST_COOKIE_NAME`           | The guest cart cookie's name                                                                               | `st_guest`          | Yes                |
| `SIGNUP_COOKIE_NAME`          | The cookie that ties a sign-up in progress to one browser                                                  | `st_signup`         | Yes                |
| `CSRF_HEADER_NAME`            | The request header that carries the CSRF token                                                             | `x-csrf-token`      | Yes                |

The development values of the two signing secrets exist so a developer machine starts without them. A server never accepts them: its checks read what was set, not the fallback.

### One-time codes

| Name               | Purpose                                  | Default | Deploy without it? |
| ------------------ | ---------------------------------------- | ------- | ------------------ |
| `OTP_TTL_SECONDS`  | How long a one-time code stays valid     | `600`   | Yes                |
| `OTP_MAX_ATTEMPTS` | Wrong entries allowed before a code dies | `5`     | Yes                |

### MongoDB

| Name                  | Purpose                                                                                                                        | Default              | Deploy without it? |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------- | ------------------ |
| `MONGODB_HOST`        | The one member's host                                                                                                          | `127.0.0.1`          | No                 |
| `MONGODB_PORT`        | The one member's port                                                                                                          | `27017`              | No                 |
| `MONGODB_HOSTS`       | Every member of a replica set of several, comma-separated `host:port`. Set, the driver follows the primary through an election | Unset                | Yes                |
| `MONGODB_REPLICA_SET` | The replica set's name                                                                                                         | `rs0`                | No                 |
| `MONGODB_DB_NAME`     | The shop's database                                                                                                            | `saha_textile_local` | No                 |
| `MONGODB_USERNAME`    | The app's database login. Set with the password, or neither                                                                    | Unset                | No                 |
| `MONGODB_PASSWORD`    | The app login's password. Also written as the file `mongo-app-password`                                                        | Unset                | No                 |
| `MONGODB_APP_NAME`    | A name the connection reports to MongoDB                                                                                       | Unset                | Yes                |
| `MONGODB_URI`         | A complete connection address, used as it is in place of the settings above                                                    | Unset                | Never on a server  |

A release with `MONGODB_URI` set is refused: the deploy scripts read the separate settings.

### Redis

| Name                      | Purpose                                                                                       | Default     | Deploy without it? |
| ------------------------- | --------------------------------------------------------------------------------------------- | ----------- | ------------------ |
| `REDIS_HOST`              | The Redis host. Redis carries the job queues and the shared request limits                    | `127.0.0.1` | No                 |
| `REDIS_PORT`              | The Redis port                                                                                | `6379`      | No                 |
| `REDIS_PASSWORD`          | The Redis password. Also written as the file `redis-password`                                 | Unset       | No                 |
| `REDIS_DB`                | The Redis database number                                                                     | `0`         | Yes                |
| `REDIS_SENTINELS`         | The Sentinels, comma-separated `host:port`. Set, every queue follows the main Redis they name | Unset       | Yes                |
| `REDIS_MASTER_NAME`       | The name the Sentinels know the main Redis by. Set with `REDIS_SENTINELS`, or neither         | Unset       | Yes                |
| `REDIS_SENTINEL_PASSWORD` | The Sentinels' own password                                                                   | Unset       | Yes                |

### Search

| Name                  | Purpose                                                                            | Default    | Deploy without it? |
| --------------------- | ---------------------------------------------------------------------------------- | ---------- | ------------------ |
| `MEILISEARCH_HOST`    | The search server's address. Unset, search answers 503                             | Unset      | No                 |
| `MEILISEARCH_HOSTS`   | Every search copy when there are several, comma-separated, this server's own first | Unset      | Yes                |
| `MEILISEARCH_API_KEY` | The API's search key                                                               | Unset      | Set for you        |
| `MEILISEARCH_INDEX`   | The index name. A separate name keeps test runs out of the working index           | `products` | Yes                |

On a server the deploy works `MEILISEARCH_API_KEY` out from the search server's master key and writes it into `api.env`; the server projects leave the entry blank. A developer machine stores its own key in the `local` project.

### Media storage and delivery

| Name                       | Purpose                                                                                                   | Default                 | Deploy without it? |
| -------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------ |
| `SPACES_KEY`               | The media bucket's access key                                                                             | Unset                   | Only when named    |
| `SPACES_SECRET`            | The media bucket's secret key                                                                             | Unset                   | Only when named    |
| `SPACES_BUCKET`            | The media bucket's name                                                                                   | Unset                   | Only when named    |
| `SPACES_REGION`            | The bucket's region                                                                                       | `sgp1`                  | Yes                |
| `SPACES_ENDPOINT`          | The storage endpoint, without the bucket                                                                  | Derived from the region | Yes                |
| `SPACES_CDN_URL`           | The `https` CDN address that serves media, with the bucket                                                | Unset                   | No                 |
| `MEDIA_WORKER_CONCURRENCY` | Media jobs one worker holds at once (1 to 8); photos among them wait for memory                           | `2`                     | Yes                |
| `MEDIA_GC_LIVE`            | `true` lets the daily media clean-up delete. Otherwise it is a dry run that records what it would delete  | `false`                 | Yes                |
| `CLOUDFLARE_ZONE_ID`       | The zone whose CDN cache is purged when media changes. Also the zone of the server rotation's DNS records | Unset                   | Yes                |
| `CLOUDFLARE_PURGE_TOKEN`   | The token for those purges. Without the pair, purges are logged and not sent                              | Unset                   | Yes                |
| `YOUTUBE_API_KEY`          | Reads the channel's videos. Without it the video refresh is skipped                                       | Unset                   | Yes                |

### Messages

| Name                         | Purpose                                                                                                                         | Default                         | Deploy without it? |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ------------------ |
| `NOTIFICATION_PROVIDER`      | `msg91` sends. `console` writes each message to the log                                                                         | `console`                       | No                 |
| `MSG91_AUTH_KEY`             | The MSG91 account key                                                                                                           | Unset                           | Only when named    |
| `MSG91_SENDER_ID`            | The SMS sender header                                                                                                           | `SAHAT`                         | Yes                |
| `MSG91_EMAIL_FROM_ACCOUNT`   | The From address of account messages                                                                                            | `no-reply@sahatextile.com`      | Yes                |
| `MSG91_EMAIL_FROM_ORDERS`    | The From address of order messages                                                                                              | `orders@sahatextile.com`        | Yes                |
| `MSG91_EMAIL_FROM_SHOP`      | The From address of shop notices                                                                                                | `notifications@sahatextile.com` | Yes                |
| `MSG91_EMAIL_FROM_MARKETING` | The From address of offers                                                                                                      | `newsletter@sahatextile.com`    | Yes                |
| `MSG91_EMAIL_DOMAIN`         | The sending domain registered with MSG91                                                                                        | Unset                           | Yes                |
| `MSG91_WHATSAPP_NUMBER`      | The WhatsApp sender number                                                                                                      | Unset                           | Yes                |
| `MSG91_RECEIPT_TOKEN`        | The key MSG91 sends with its delivery reports (`POST /notifications/delivery-reports/sms` and `/email`); blank, both answer 404 | Unset                           | Yes                |

`MSG91_AUTH_KEY` is the one name tagged `server-only`: a release on a developer machine may leave it blank.

### Social sign-in

| Name                         | Purpose                                                                  | Deploy without it? |
| ---------------------------- | ------------------------------------------------------------------------ | ------------------ |
| `GOOGLE_OAUTH_CLIENT_ID`     | Google sign-in's public client id. Also reaches the shop's public config | Yes                |
| `GOOGLE_OAUTH_CLIENT_SECRET` | Google sign-in's secret                                                  | Yes                |
| `FACEBOOK_OAUTH_APP_ID`      | Facebook sign-in's public app id. Also reaches the shop's public config  | Yes                |
| `FACEBOOK_OAUTH_APP_SECRET`  | Facebook sign-in's secret                                                | Yes                |

A provider with no id shows no button. The admin has no social sign-in.

### Payments and exchange rates

| Name                   | Purpose                                                               | Default                        | Deploy without it? |
| ---------------------- | --------------------------------------------------------------------- | ------------------------------ | ------------------ |
| `CCAVENUE_MERCHANT_ID` | The CCAvenue merchant id                                              | Unset                          | Yes                |
| `CCAVENUE_ACCESS_CODE` | The CCAvenue access code                                              | Unset                          | Yes                |
| `CCAVENUE_WORKING_KEY` | The CCAvenue working key                                              | Unset                          | Yes                |
| `CCAVENUE_RETURN_URL`  | The address CCAvenue returns the shopper to                           | Unset                          | Yes                |
| `CCAVENUE_BASE_URL`    | The host shoppers are sent to                                         | `https://test.ccavenue.com`    | Yes                |
| `CCAVENUE_API_URL`     | The host of CCAvenue's server API                                     | `https://apitest.ccavenue.com` | Yes                |
| `PAYPAL_CLIENT_ID`     | The PayPal app's client id                                            | Unset                          | Yes                |
| `PAYPAL_CLIENT_SECRET` | The PayPal app's secret                                               | Unset                          | Yes                |
| `PAYPAL_ENV`           | `sandbox` or `live`                                                   | Unset                          | Yes                |
| `PAYPAL_WEBHOOK_ID`    | The id of the PayPal webhook, used to check its notices               | Unset                          | Yes                |
| `EXCHANGERATE_API_KEY` | The exchange-rate provider's key. The provider's open tier needs none | Unset                          | Yes                |

Without its settings a gateway is off: the API starts, and a payment call answers that the gateway is not configured. PayPal is on only when both keys and `PAYPAL_ENV` are set and the mode fits the server: `live` only in production, `sandbox` everywhere else. The start-up log names the reason when it stays off.

### Mailboxes in the admin

| Name                         | Purpose                                                                                                                       | Default           | Deploy without it? |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------- | ------------------ |
| `GOOGLE_MAIL_CLIENT_ID`      | The Google client that connects Gmail mailboxes                                                                               | Unset             | Yes                |
| `GOOGLE_MAIL_CLIENT_SECRET`  | That client's secret                                                                                                          | Unset             | Yes                |
| `GOOGLE_MAIL_REDIRECT_URI`   | The API's mailbox callback address, as registered on the client                                                               | Unset             | Yes                |
| `MAILBOX_TOKEN_KEY`          | Seals the stored mailbox tokens (32 bytes, base64)                                                                            | Unset             | Yes                |
| `MAILBOX_TOKEN_KEY_PREVIOUS` | The key before a planned change. A token sealed with it is moved to the current key when read                                 | Unset             | Yes                |
| `ADMIN_APP_URL`              | Where the browser returns after Google's sign-in. Must equal `ADMIN_URL`                                                      | Unset             | Yes                |
| `MAILBOX_DOMAIN`             | The mail domain of the mailboxes                                                                                              | `sahatextile.com` | Yes                |
| `GOOGLE_CONTACT_MAIL_KEY`    | The key that places Contact Us messages in Gmail: the service account's JSON key file as one base64 line (`base64 -i <file>`) | Unset             | Yes                |
| `CONTACT_MAIL_ADDRESS`       | Where those messages go while no mailbox is chosen in Settings › Mailboxes. On `MAILBOX_DOMAIN`                               | Unset             | Yes                |

Without the five settings of the Google client the mailbox screens answer that mailboxes are not set up. Without the last two, Contact Us messages reach only a connected mailbox and wait in the database until there is one. The service account's client id is allowed for `https://www.googleapis.com/auth/gmail.insert` alone in the Google Workspace admin console, under domain-wide delegation. Development, staging and production each have an account and a key of their own, and share the address: every environment but production marks the subject. A developer machine uses development's key, so a form message sent there reaches the real Inbox, marked `[Dev]`. The automated tests start with both names blank.

Fill both names of an environment together, in `/api` of its project: the API refuses to start with only one. A release refuses a filled name that its `docker/infisical/variable-names.json` does not list, so an environment that holds the two takes only releases whose code knows them.

### Sealing keys

Each is 32 bytes, base64. A wrong length stops the start.

| Name                     | Purpose                                                                                                                     | Deploy without it? |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `EDOC_KEYS_KEY`          | Seals the keys of the automatic e-invoice and e-way bill paths. Without it the by-hand path still works                     | Yes                |
| `EDOC_KEYS_KEY_PREVIOUS` | The key before a planned change                                                                                             | Yes                |
| `PAYROLL_PII_KEY`        | Seals employees' Aadhaar and bank account numbers. Without it those two cannot be saved; the rest of payroll works          | Yes                |
| `OPS_SEAL_KEY`           | Seals the key of the environment's public certificate that the edges hand between them. Without it each edge renews its own | Yes                |
| `OPS_SEAL_KEY_PREVIOUS`  | The key before a planned change                                                                                             | Yes                |

`PAYROLL_PII_KEY` has no previous slot. Changing it leaves every number sealed under the old key unreadable. Those numbers stay stored through later saves of the employee, and open again when the old key is put back.

### Operations and internal addresses

| Name                | Purpose                                                                                                                                                                                                                           | Deploy without it? |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `OPS_TOKEN`         | The servers' own bearer key of the `/ops` addresses: the environment's locks, the watchers' reports, the shared certificate and the scaler's reads. It opens every `/ops` route. Blank, the servers' routes answer 404            | Yes                |
| `OPS_CONSOLE_TOKEN` | The Release Console's bearer key of the `/ops` addresses: its read-only counts and its background-jobs-paused notice, and nothing the servers do. Never the same value as `OPS_TOKEN`. Blank, only `OPS_TOKEN` opens those routes | Yes                |
| `SHOP_SERVER_TOKEN` | The key the storefront's server sends to the API's `/internal/` routes. Blank, those routes answer 404 and each shop copy keeps its own critical CSS                                                                              | Yes                |

Each server also receives `OPS_TOKEN` in `secrets/ops-lock.env` for the environment's change lock, and a server that runs the scaler in `env/scaler.env`.

### Business documents as PDF

| Name                      | Purpose                                                        | Default | Deploy without it? |
| ------------------------- | -------------------------------------------------------------- | ------- | ------------------ |
| `PDF_CHROMIUM_CHANNEL`    | An installed browser to draw with, such as `chrome`            | Unset   | Yes                |
| `PDF_CHROMIUM_EXECUTABLE` | The path of the Chromium binary, as in the image               | Unset   | Yes                |
| `PDF_CHROMIUM_NO_SANDBOX` | `true` runs Chromium without its sandbox, as a container needs | `false` | Yes                |
| `PDF_RENDER_TIMEOUT_MS`   | The longest one document may be drawn, in ms (2000 to 120000)  | `30000` | Yes                |

### The API sandbox

| Name                    | Purpose                                                                                                  | Deploy without it? |
| ----------------------- | -------------------------------------------------------------------------------------------------------- | ------------------ |
| `SANDBOX_MODE`          | `true` makes this process the sandbox copy of the API, on demo data, with every outside service replaced | Yes                |
| `SANDBOX_SNAPSHOT_FILE` | The saved demo copy that a reset puts back                                                               | Yes                |

Both stay blank in every project's `/api`. The sandbox has its own settings; see [API sandbox](../api/sandbox.md). In sandbox mode the API refuses to start unless the database's name ends in `_sandbox`, on a production server, without the snapshot file, with `MSG91_AUTH_KEY`, `GOOGLE_MAIL_CLIENT_SECRET`, `GOOGLE_CONTACT_MAIL_KEY`, `CLOUDFLARE_PURGE_TOKEN` or `RESEND_API_KEY` set, with `PAYPAL_ENV=live`, or with a CCAvenue host that is not a test host.

### Developer machine only

The renderer leaves these out of every release.

| Name                   | Purpose                                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `OTP_LOCAL_FIXED_CODE` | A fixed six-digit code issued in place of a random one. Refused in a production build and with any provider but `console` |
| `TLS_CERT_FILE`        | The API's own certificate for local HTTPS. With neither file set the API listens over plain HTTP                          |
| `TLS_KEY_FILE`         | Its key. With one of the two set and the other missing the API refuses to start and names the missing one                 |
| `GEO_DATA_DIR`         | A local folder of country, State, phone and PIN data, read in place of the bucket's `geo/` files                          |
| `JOB_SPEED`            | Divides every timed job's interval (1 to 3600). The two-copies test run sets it so that rounds collide                    |

### Names with no reader

The inventory lists these names and no source file reads them. Leave them blank.

| Names                                                                  | Area                                             |
| ---------------------------------------------------------------------- | ------------------------------------------------ |
| `EMAIL_FALLBACK_PROVIDER`, `RESEND_API_KEY`                            | Parsed by the config schema; no sender uses them |
| `SES_ACCESS_KEY_ID`, `SES_SECRET_ACCESS_KEY`, `SES_REGION`             | Email through Amazon SES                         |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`                 | Email through SMTP                               |
| `MSG91_TEMPLATE_OTP_EMAIL`, `MSG91_TEMPLATE_OTP_SMS`                   | MSG91 template ids                               |
| `SHIPROCKET_EMAIL`, `SHIPROCKET_PASSWORD`, `SHIPROCKET_PICKUP_PINCODE` | The Shiprocket account                           |

### Settings that go together

A group set by half stops the start, with a message that names what is missing.

| Group                                                                                                                  | Rule                      |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| `SPACES_KEY`, `SPACES_SECRET`, `SPACES_BUCKET`                                                                         | All three or none         |
| `CCAVENUE_MERCHANT_ID`, `CCAVENUE_ACCESS_CODE`, `CCAVENUE_WORKING_KEY`, `CCAVENUE_RETURN_URL`                          | All four or none          |
| `GOOGLE_MAIL_CLIENT_ID`, `GOOGLE_MAIL_CLIENT_SECRET`, `GOOGLE_MAIL_REDIRECT_URI`, `MAILBOX_TOKEN_KEY`, `ADMIN_APP_URL` | All five or none          |
| `GOOGLE_CONTACT_MAIL_KEY`, `CONTACT_MAIL_ADDRESS`                                                                      | Both or neither           |
| `CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_PURGE_TOKEN`                                                                         | Both or neither           |
| `REDIS_SENTINELS`, `REDIS_MASTER_NAME`                                                                                 | Both or neither           |
| `MONGODB_USERNAME`, `MONGODB_PASSWORD`                                                                                 | Both or neither           |
| A `…_PREVIOUS` sealing key (`MAILBOX_TOKEN_KEY`, `EDOC_KEYS_KEY`, `OPS_SEAL_KEY`)                                      | Only with its current key |

### What a server refuses

With `DEPLOY_ENV` set to `development`, `staging` or `production`, or with a production build that does not say `DEPLOY_ENV=local`, the API and worker exit with code 1 when any of these is true (`apps/api/src/config/deployment-hardening.ts`).

| Check                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------ |
| A server's `DEPLOY_ENV` on a build that is not a production build                                                                                |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` or `CSRF_SECRET` unset, shorter than 64 characters, a placeholder, too repetitive, or equal to another |
| A set `…_PREVIOUS` signing or CSRF key that fails the same tests, or equals a current one                                                        |
| `COOKIE_SECURE` not `true`                                                                                                                       |
| `CORS_ALLOWED_ORIGINS` unset, or an entry that is a wildcard, not a URL, not `https`, or a local address                                         |
| `TRUST_PROXY` not `true`, or `CLIENT_IP_HEADER` unset                                                                                            |
| `NOTIFICATION_PROVIDER` not `msg91`, or `MSG91_AUTH_KEY` blank without the release naming it                                                     |
| `OTP_LOCAL_FIXED_CODE` set                                                                                                                       |
| One of `FACEBOOK_OAUTH_APP_ID` and `FACEBOOK_OAUTH_APP_SECRET` without the other                                                                 |
| No database login, `REDIS_PASSWORD` unset, or `MEILISEARCH_HOST` unset                                                                           |
| `MEILISEARCH_API_KEY` unset, shorter than 16 characters, or a local or placeholder value                                                         |
| The media store not configured without the release naming all three keys, or `SPACES_CDN_URL` unset or not `https`                               |
| A set `OPS_TOKEN`, `OPS_CONSOLE_TOKEN` or `SHOP_SERVER_TOKEN` that fails the signing-secret tests                                                |
| A set `MSG91_RECEIPT_TOKEN` shorter than 48 letters or digits, a placeholder, or too repetitive                                                  |
| With CCAvenue configured: a live host on `staging` or `development`, or a test host in production                                                |

## Storefront page server

The storefront's server reads its own process environment. On a server Compose sets it from `release.env` and two small files the deploy writes.

| Name                                 | Purpose                                                                                                                   | Default             | Deploy without it? |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | ------------------- | ------------------ |
| `SAHA_TEXTILE_PUBLIC_CONFIG`         | The public config as one line of JSON, for pages drawn on the server                                                      | Local addresses     | Set for you        |
| `DEPLOY_ENV`                         | On `development`, `staging` and `production` the server stops when its public config is missing or names a local address  | Unset               | Set for you        |
| `ADMIN_ORIGIN`                       | The one origin that may frame the Page Builder preview. On a server without a valid one, nothing may frame it             | The local admin     | Set for you        |
| `SHOP_SERVER_TOKEN`                  | The key for the API's `/internal/` routes, from `secrets/storefront.env`. Without it each copy keeps its own critical CSS | Unset               | Yes                |
| `ST_API_INTERNAL_URL`                | Where the server reaches the API's internal routes                                                                        | `http://api:4000`   | Yes                |
| `ST_PAGE_QUEUE`                      | `off` draws every request at once, for diagnosing                                                                         | `on`                | Yes                |
| `ST_PAGE_DRAWS_AT_ONCE`              | Pages one copy draws at once (1 to 256)                                                                                   | `6`                 | Yes                |
| `ST_PAGE_QUEUE_LENGTH`               | Requests that may wait for a turn (0 to 10000)                                                                            | `24`                | Yes                |
| `ST_PAGE_QUEUE_WAIT_MS`              | The longest a request waits for its turn (100 to 120000)                                                                  | `10000`             | Yes                |
| `ST_PAGE_RETRY_AFTER_S`              | The `Retry-After` of a turned-away request, in seconds (1 to 3600)                                                        | `5`                 | Yes                |
| `ST_CRITICAL_CSS`                    | `off` switches critical CSS off                                                                                           | On                  | Yes                |
| `ST_CRITICAL_CSS_WARM`               | `off` skips the warm-up that opens the copy's own pages after a start                                                     | On                  | Yes                |
| `NITRO_SHUTDOWN_TIMEOUT`             | How long a stopping copy may take to finish its pages, in milliseconds                                                    | `30000` on a server | Set for you        |
| `NODE_OPTIONS`                       | The heap limit, from the server's size (`SHOP_HEAP_MB`)                                                                   | 384 MB              | Set for you        |
| `NODE_EXTRA_CA_CERTS`                | The Origin CA root, so the server trusts the edge when it calls the API                                                   | Unset               | Set for you        |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | The trace store's address. Unset, nothing is traced                                                                       | Unset               | Yes                |

[Page server under load](../storefront/page-server-under-load.md) explains the page queue's settings and how to choose them.

Two names are read when an app is built, not when it runs: `BUILD_ID` stamps the storefront's and the admin's bundle with the commit it came from, and `ST_BUILD_DIR` builds the storefront into another folder for a side-by-side build.

## Browser apps

The storefront and the admin read no environment. Each loads `/config.json` at start; [Secrets and configuration](./secrets-and-configuration.md#the-browser-apps-public-config) lists its fields. Nothing in it is secret.

## The release's own settings

`release.env` is read by Compose and by the deploy scripts. It holds hosts, image references and sizes, and no secret.

### From Infisical, folder `/deployment`

| Name                   | Purpose                                                                                                                               | Deploy without it?               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| `STOREFRONT_HOST`      | The shop's public host                                                                                                                | No                               |
| `SITE_URL`             | The shop's public address. Its host must be `STOREFRONT_HOST`                                                                         | No                               |
| `ADMIN_HOST`           | The admin's public host                                                                                                               | No                               |
| `ADMIN_URL`            | The admin's public address. Its host must be `ADMIN_HOST`                                                                             | No                               |
| `API_HOST`             | The API's public host                                                                                                                 | No                               |
| `API_URL`              | The API's public address. Its host must be `API_HOST`                                                                                 | No                               |
| `CDN_HOST`             | The media CDN's host, allowed by the apps' content security policy. Must be the host of `SPACES_CDN_URL`                              | No                               |
| `SPACES_HOST`          | The storage endpoint's host, for browser uploads. Must be the host of `SPACES_ENDPOINT` when that is set                              | No                               |
| `CCAVENUE_HOST`        | The one host the shop's forms may post to. Must be the host of `CCAVENUE_BASE_URL`                                                    | No                               |
| `PAYMENT_RETURN_PATH`  | The path of the payment return, which gets its own page while the API is down                                                         | Yes; `/payments/ccavenue/return` |
| `EDGE_TLS`             | `cloudflare` (an origin certificate and origin pulls) or `public` (a public certificate)                                              | Yes; `cloudflare`                |
| `ACME_EMAIL`           | The contact address for the public certificate                                                                                        | Yes, unless `EDGE_TLS=public`    |
| `BACKUP_MAX_AGE_HOURS` | How old, in whole hours, a production server's newest backup of the database may be before the server reports it like a failed backup | Yes; `30`                        |

### Written by the release and the layout

| Name                                                        | Purpose                                                                                    |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `API_IMAGE`, `STOREFRONT_IMAGE`, `ADMIN_IMAGE`, `OPS_IMAGE` | The four images, each pinned by digest. A release without one is refused                   |
| `SCALER_IMAGE`, `AGENT_IMAGE`                               | The server scaler's and the server agent's images, when the commit has them                |
| `DEPLOY_ENV`                                                | The tier being released                                                                    |
| `EDGE_PORT`                                                 | The edge's port, `443` on a server                                                         |
| `SAHA_TEXTILE_ROOT`                                         | Where the server keeps its releases, `/opt/saha-textile`                                   |
| `GOOGLE_CLIENT_ID`, `FACEBOOK_APP_ID`                       | The public sign-in ids, copied from `/api` so the shop and the API always use the same one |
| `SEARCH_KEY_UID`                                            | The fixed id of the API's search key, on a server that runs search                         |

Compose gives every container a memory ceiling and every data service a port. Each has a default in `docker/production/compose.yaml`, and a layout writes values fitted to each server's size into that server's `release.env`.

| Names                                                      | Purpose                                                                                                    | Default                          |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------- |
| `API_MEMORY`, `WORKER_MEMORY`, `SHOP_MEMORY`               | The app containers' memory ceilings                                                                        | `512m`, `1024m`, `640m`          |
| `WORKER_CPUS`, `SHOP_HEAP_MB`                              | The worker's CPUs and the shop's heap limit                                                                | `2`, `384`                       |
| `MONGO_MEMORY`, `MONGO_CACHE_GB`                           | MongoDB's ceiling and its cache                                                                            | `2304m`, `1.5`                   |
| `REDIS_MEMORY`, `REDIS_MAXMEMORY`                          | Redis's ceiling and its own limit                                                                          | `256m`, `192mb`                  |
| `SEARCH_MEMORY`, `SEARCH_INDEXING_BYTES`                   | Meilisearch's ceiling and its indexing memory                                                              | `416m`, `218103808`              |
| `SERVER_SIZE`, `SERVER_MEMORY_MB`                          | The size the layout fitted this server's memory to. A deploy stops on a machine with less memory than this | Written by the layout            |
| `MONGO_PORT`, `REDIS_PORT`, `SEARCH_PORT`, `SENTINEL_PORT` | Each data service's port                                                                                   | `27017`, `6379`, `7700`, `26379` |
| `PRIVATE_SUBNET`, `PRIVATE_GATEWAY`                        | The private Docker network, by which the edge tells inside callers from outside ones                       | `172.30.0.0/24`, `172.30.0.1`    |
| `EDGE_BIND`                                                | The address the edge's port is published on                                                                | `0.0.0.0`                        |

## Backups

`secrets/backup.env`, from folder `/backup`, read by the backup and check tools container. All six are required in production and may stay blank on other tiers.

| Name                    | Purpose                                                                             |
| ----------------------- | ----------------------------------------------------------------------------------- |
| `BACKUP_BUCKET`         | The private bucket that holds backups                                               |
| `BACKUP_ENDPOINT`       | The bucket's storage endpoint                                                       |
| `AWS_ACCESS_KEY_ID`     | The backup bucket's access key                                                      |
| `AWS_SECRET_ACCESS_KEY` | The backup bucket's secret key                                                      |
| `AWS_DEFAULT_REGION`    | The region the storage client signs for                                             |
| `BACKUP_AGE_RECIPIENT`  | The `age` public key backups are encrypted to. The private key is never on a server |

See [Backups and restore](./backups-and-restore.md).

## Data-service files

Folder `/infrastructure` holds whole files, not `NAME=value` settings. Each entry's value is the complete contents of the file.

| Entry                                                                   | Holds                                                                                                    | Deploy without it? |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------ |
| `mongo-keyfile`                                                         | The replica set's shared key, base64                                                                     | No                 |
| `mongo-root-username`                                                   | The database administrator's name                                                                        | No                 |
| `mongo-root-password`                                                   | The database administrator's password                                                                    | No                 |
| `meilisearch.toml`                                                      | The search server's configuration, with its master key                                                   | No                 |
| `mongo-monitor-password`                                                | The Release Console's read-only database login. Blank, no monitor login is made                          | Yes                |
| `do-dns-token`                                                          | The DNS token for a public certificate, with `EDGE_TLS=public`                                           | Yes                |
| `CLOUDFLARE_DNS_TOKEN`                                                  | The zone's DNS token, for taking a server out of the rotation. Carried as `secrets/cloudflare-dns-token` | Yes                |
| `origin.pem`, `origin.key`, `origin-ca.pem`, `cloudflare-client-ca.pem` | The edge's certificates. A release carries the filled ones and the deploy installs them                  | Yes                |

## Each server's own folder

Folder `/servers/<server>` of the server's tier.

| Name                                                   | Purpose                                                                   | Needed by                         |
| ------------------------------------------------------ | ------------------------------------------------------------------------- | --------------------------------- |
| `SSH_HOST`, `SSH_KNOWN_HOSTS`                          | Where the deploy reaches the server, and its host key line                | A layout of more than one server  |
| `PRIVATE_IP`                                           | The server's private address                                              | A layout of more than one server  |
| `DEPLOY_SSH_KEY`                                       | The private half of the server's deploy key                               | A layout of more than one server  |
| `AGENT_KEY`                                            | The server agent's signing key, written when the console links the server | A server with an agent            |
| `AGENT_ACCESS_CLIENT_ID`, `AGENT_ACCESS_CLIENT_SECRET` | That server's own Access service token. Both or neither                   | An agent behind Cloudflare Access |

`/release-console-agent/AGENT_CONSOLE_URL` is the console's address, shared by every agent of the tier. `/internal-tls/CA_CERT` and `CA_KEY` are the environment's own certificate authority, needed only by a layout of more than one server.

An environment on one server keeps its connection details on its GitHub environment instead:

| Kind     | Name                                             | Holds                                                         |
| -------- | ------------------------------------------------ | ------------------------------------------------------------- |
| Variable | `INFISICAL_IDENTITY_ID`                          | The environment's deploy identity. An id, not a secret        |
| Variable | `SERVER_SSH_HOST`, `SERVER_SSH_KNOWN_HOSTS`      | The server's SSH host and host key line                       |
| Variable | `API_HOST`                                       | The API's public host, for the health check after a deploy    |
| Secret   | `DEPLOY_SSH_KEY`                                 | The deploy key's private half                                 |
| Secret   | `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` | The Access service token that lets the job through the tunnel |

The repository variable `SPEED_GATE_ENFORCE` makes the CI speed gate fail below its floor.

## The server agent

The deploy writes `agent/env/agent.env` for a server that has an agent key.

| Name                                             | Purpose                                                                                                                    | Default                                                        |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `CONSOLE_URL`                                    | The console's address, from `AGENT_CONSOLE_URL`                                                                            | Required                                                       |
| `AGENT_SERVER`, `AGENT_ENVIRONMENT`              | The server's and the environment's names                                                                                   | Required                                                       |
| `AGENT_KEY`                                      | The key the agent signs its frames with                                                                                    | Required                                                       |
| `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` | The server's Access service token                                                                                          | Unset                                                          |
| `AGENT_STATUS_DIR`                               | The server's own status folder that Compose mounts for the agent. `receive-console.sh` sets it on the console's own server | `/opt/saha-textile/status`                                     |
| `DISK_PATH`, `STATUS_DIR`, `BACKLOG_DIR`         | Where the agent reads the disk and the status files, and keeps frames it could not send                                    | `/host/disk`, `/host/status`, `/var/lib/release-console-agent` |

## The Release Console

The console's keys live in the `tools` project. On a Mac `pnpm console:env` writes them into its key file; on its server the Deploy tools workflow does. The console's own pages describe each screen: see [Release Console](../tooling/release-console.md).

### Folder `/release-console`

| Name                                                                                                            | Purpose                                                                   | Needed |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------ |
| `CONSOLE_DO_READ_TOKEN`, `CONSOLE_DO_WRITE_TOKEN`                                                               | DigitalOcean keys: one to read, one to change. Either is enough           | One    |
| `CONSOLE_CF_READ_TOKEN`, `CONSOLE_CF_WRITE_TOKEN`                                                               | Cloudflare keys: one to read, one to change. Either is enough             | One    |
| `CONSOLE_SPACES_ACCESS_KEY`, `CONSOLE_SPACES_SECRET_KEY`                                                        | The console's own Spaces key pair                                         | Yes    |
| `CONSOLE_GITHUB_TOKEN`                                                                                          | The console's GitHub token                                                | Yes    |
| `CONSOLE_CF_USER_TOKEN`                                                                                         | A personal Cloudflare token, which Cloudflare's Page Rules API needs      | No     |
| `CONSOLE_OPS_TOKEN_LOCAL`, `CONSOLE_OPS_TOKEN_DEV`, `CONSOLE_OPS_TOKEN_STAGING`, `CONSOLE_OPS_TOKEN_PRODUCTION` | Each environment's `OPS_CONSOLE_TOKEN`, for the console's reads of `/ops` | No     |
| `GOOGLE_SEARCH_CONSOLE_KEY`                                                                                     | A Google Search Console key, kept with the console's keys                 | No     |
| `CONSOLE_FLEET_URL`, `CONSOLE_FLEET_ACCESS_ID`, `CONSOLE_FLEET_ACCESS_SECRET`                                   | Make a Mac read Fleet from the console on its server. All three or none   | No     |

### Folder `/tools`

| Name                                                                                                                      | Purpose                                                                                                                   | Needed |
| ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------ |
| `CONSOLE_ORIGIN`                                                                                                          | The console's public address                                                                                              | Yes    |
| `CONSOLE_ACCESS_TEAM`, `CONSOLE_ACCESS_AUD`                                                                               | The Cloudflare Access team and application every request must carry a sign-in for                                         | Yes    |
| `CONSOLE_ACCESS_AGENT_AUD`, `CONSOLE_ACCESS_READER_ID`                                                                    | The agents' Access application, and the service token that may make read-only reads                                       | No     |
| `CONSOLE_TUNNEL_TOKEN`                                                                                                    | The token of the console's tunnel                                                                                         | Yes    |
| `CONSOLE_INFISICAL_CLIENT_ID`, `CONSOLE_INFISICAL_CLIENT_SECRET`, `CONSOLE_INFISICAL_PROJECT_ID`, `CONSOLE_INFISICAL_ENV` | An Infisical identity of the console's own. All four or none                                                              | No     |
| `CONSOLE_INFISICAL_SITE`, `CONSOLE_INFISICAL_PATH`                                                                        | Where that identity reads                                                                                                 | No     |
| `CONSOLE_MEMORY`, `CONSOLE_HEAP_MB`                                                                                       | The console container's memory ceiling and heap                                                                           | No     |
| `CONSOLE_PUSH_PUBLIC_KEY`, `CONSOLE_PUSH_PRIVATE_KEY`, `CONSOLE_PUSH_SUBJECT`                                             | The key pair push alerts are sent with                                                                                    | No     |
| `PORTAL_TUNNEL_TOKEN`                                                                                                     | The token of the developer portal's tunnel                                                                                | No     |
| `PORTAL_ACCESS_TEAM`, `PORTAL_ACCESS_AUD`                                                                                 | The portal's Access team and application                                                                                  | No     |
| `PORTAL_LINK_CHECK_CLIENT_ID`, `PORTAL_LINK_CHECK_CLIENT_SECRET`, `PORTAL_ORIGIN_ADDRESS`                                 | The service token and server address the portal's release gate tests with                                                 | No     |
| `PORTAL_LOGINS`                                                                                                           | The portal's logins: names, emails, login IDs, roles and PIN hashes in one encoded value, written by `pnpm portal:logins` | No     |

"No" means optional to the console. The developer portal's release needs the `PORTAL_*` names.

### The console process

| Name                                              | Purpose                                                         | Default                                  |
| ------------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------- |
| `CONSOLE_MODE`                                    | `mac` or `server`                                               | `mac`                                    |
| `CONSOLE_HOST`, `CONSOLE_API_PORT`                | Where the console's API listens                                 | `127.0.0.1`, `4410`                      |
| `CONSOLE_ORIGIN`                                  | The origin allowed to call it                                   | `http://localhost:4400`                  |
| `CONSOLE_APP_DIR`                                 | The built app's folder, when the API serves the pages too       | Unset                                    |
| `CONSOLE_DATA_DIR`                                | The folder of the console's database                            | The user's application-support folder    |
| `CONSOLE_KEYS_FILE`                               | The key file                                                    | `docker/release-console/env/console.env` |
| `CONSOLE_RUNNER_URL`, `CONSOLE_RUNNER_TOKEN_FILE` | The Mac helper's address and its token file                     | `http://127.0.0.1:4419`                  |
| `CONSOLE_INFISICAL_WRITES`                        | `servers` lets the console's identity write `/servers/<server>` | Unset                                    |

## Developer portal

| Name                                                  | Read by                  | Purpose                                                                                                  |
| ----------------------------------------------------- | ------------------------ | -------------------------------------------------------------------------------------------------------- |
| `PORTAL_PORT`                                         | `pnpm portal:persistent` | The port the persistent portal serves on                                                                 |
| `PORTAL_ANSWERS_URL`                                  | `pnpm portal:persistent` | Where the portal's own program runs. Default `http://127.0.0.1:8090`, started when nothing answers there |
| `PORTAL_ANSWERS_DATA_DIR`, `PORTAL_ANSWERS_QUESTIONS` | The portal service       | Its data folder and its questions file                                                                   |
| `PORTAL_ANSWERS_HOST`, `PORTAL_ANSWERS_PORT`          | The portal service       | Where it listens. Default `127.0.0.1`, `8090`                                                            |
| `PORTAL_LOGINS`, `PORTAL_LINK_CHECK_CLIENT_ID`        | The portal service       | On a server: the logins, and the service token the release gate signs in with                            |
| `PORTAL_ANSWERS_ALLOW_LOCAL`                          | The portal service       | `1` treats a request from the same machine as the developer                                              |

## Developer tools and test runs

Set these in the terminal that runs the command. None is stored in Infisical, and none belongs on a server.

| Name                                                                                                                                                                | Read by                                        | Purpose                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `E2E_BASE_URL`, `E2E_API_URL`, `E2E_ADMIN_URL`                                                                                                                      | `pnpm e2e`                                     | The shop, API and admin the browser tests run against. Default: the local addresses                                                      |
| `E2E_DATABASE`                                                                                                                                                      | `pnpm e2e`, `pnpm e2e:stack`                   | The test database. Must end in `_e2e`. Default `saha_textile_e2e`                                                                        |
| `E2E_ADMIN_EMAIL`, `E2E_ADMIN_PASSWORD`                                                                                                                             | The admin browser tests                        | The test administrator's sign-in. `pnpm e2e:stack` makes and sets it                                                                     |
| `E2E_API_COPIES`, `E2E_GATEWAY_SIMULATOR_URL`                                                                                                                       | The race tests                                 | Each API copy's own address, and the gateway simulator's. `pnpm e2e:stack -- --two-copies` sets them                                     |
| `E2E_STACK_LOGS`                                                                                                                                                    | `pnpm e2e:stack`                               | A folder for what each part of the stack prints, a file each. Unset: thrown away                                                         |
| `SPEED_GATE_ENFORCE`                                                                                                                                                | `pnpm e2e:stack -- --speed`                    | `true` makes a score below the floor fail                                                                                                |
| `SPEED_GATE_PAGES`, `SPEED_GATE_LAYOUTS`, `SPEED_GATE_FULL`, `SPEED_GATE_LAYOUT_CASES`, `SPEED_GATE_PART`, `SPEED_GATE_PARTS`, `SPEED_GATE_RUNS`                    | `scripts/speed-gate.mjs`                       | Which pages, layouts and sizes the speed gate measures, and how many runs                                                                |
| `PSI_API_KEY`                                                                                                                                                       | `scripts/psi-check.mjs`                        | Raises Google's rate limit for the PageSpeed Insights check                                                                              |
| `RUN_DB_IT`                                                                                                                                                         | The API's and the Mongo adapter's tests        | `1` runs the suites that need a database. Refused on a database that is not a test database                                              |
| `MONGODB_HOST`, `MONGODB_PORT`                                                                                                                                      | `pnpm coverage`                                | The MongoDB its database suites run on. In a working copy (a Git worktree) the port has to be named; without it those suites are refused |
| `ACCOUNTS_E2E_API_DIST`, `ACCOUNTS_E2E_PASSWORD_FILE`, `ACCOUNTS_E2E_PORT`, `ACCOUNTS_E2E_KIND`, `ACCOUNTS_E2E_REPORT`                                              | `scripts/accounts-e2e/run.mjs`                 | The full accounts run's API build, port, kind of business and report file                                                                |
| `DATA_GOV_IN_API_KEY`                                                                                                                                               | `scripts/geo`                                  | Reads India Post's PIN directory. In CI it is a repository secret                                                                        |
| `SERVER_ADMIN_SSH_KEY_FILE`, `SERVER_DEPLOY_SSH_KEY_FILE`, `SERVER_OBSERVER_SSH_KEY_FILE`, `SERVER_ADMIN_PASSWORD_HASH`, `SERVER_TUNNEL_TOKEN`, `SERVER_ADMIN_USER` | `pnpm server:create`, `pnpm layout:first-boot` | A server's first-boot values: public keys, the admin password's hash and the tunnel token                                                |
| `TOOLS_TUNNEL_TOKEN`, `TOOLS_ADMIN_PASSWORD_HASH`, `TOOLS_ADMIN_SSH_KEY_FILE`, `TOOLS_ADMIN_USER`, `TOOLS_VOLUME_NAME`                                              | `pnpm console:first-boot`                      | The same for the tools server                                                                                                            |
| `CONSOLE_PORT`                                                                                                                                                      | `pnpm console:up`                              | The port the console is published on. Default `4400`                                                                                     |
| `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`                                                                                                                    | `pnpm console:move`                            | A service token for a console behind Cloudflare Access                                                                                   |
| `MONGO_HOST_PORT`, `MONGO_AUTH`                                                                                                                                     | `pnpm mongo:up`                                | The local MongoDB's host port, and `on` to require logins. Kept in the Docker folder's own settings file                                 |
| `REDIS_HOST_PORT`, `REDIS_AUTH`                                                                                                                                     | `pnpm redis:up`                                | The same for the local Redis                                                                                                             |

## Related pages

- [Secrets and configuration](./secrets-and-configuration.md)
- [Commands](../reference/commands.md)
- [Local development](../getting-started/local-development.md)
- [Composition and adapters](../backend/composition-and-adapters.md#deployment-hardening)
- [Deploy and recovery](../deployment/deploy-and-recovery.md)
