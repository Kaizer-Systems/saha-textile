---
title: Backups and restore
description: What each store holds, how it is backed up and how to get it back, with the nightly backup, the copy before a production deploy, the restore procedure and the restore drill.
status: implemented
audience: [operator, backend]
last_verified: '2026-12-24'
search_keywords: backup restore recovery mongodump mongorestore age encrypted spaces bucket daily monthly nightly timer last-backup last-backup-failed redis rdb meilisearch rebuild restore drill disaster recovery db:copy spaces:copy snapshot
source_of_truth:
    - docker/production/bin/backup.sh
    - docker/production/bin/restore.sh
    - docker/production/bin/lib.sh
    - docker/production/bin/env-lock.sh
    - docker/production/bin/deploy.sh
    - docker/production/bin/deploy-wave.sh
    - docker/production/first-boot.yaml
    - docker/production/compose.yaml
    - scripts/production-proof.sh
    - scripts/db/plan.mjs
    - scripts/db/copy-database.mjs
    - scripts/spaces/copy-bucket.mjs
    - apps/release-console-agent/src/backup.ts
    - apps/release-console-api/src/push/push-events.ts
    - docker/release-console/README.md
---

# Backups and restore

This page tells an operator what the platform keeps, which of it is backed up, where the copies are and how to put each store back. The scripts are in `docker/production/bin/` and travel inside every release, so a server always runs the backup and restore of the release that is live on it.

## What each store holds

| Store                    | Holds                                                                    | Backed up by                                                        | Restored by                                          |
| ------------------------ | ------------------------------------------------------------------------ | ------------------------------------------------------------------- | ---------------------------------------------------- |
| MongoDB                  | The shop's database: every order, product, customer, voucher and setting | `bin/backup.sh`, nightly and before each production deploy          | `bin/restore.sh`                                     |
| Redis                    | The job queues and the shared request limits                             | `bin/backup.sh`, with the database                                  | By hand. `restore.sh` leaves Redis alone             |
| Meilisearch              | The search index                                                         | Nothing                                                             | Rebuilt from MongoDB; `restore.sh` does it           |
| Media bucket (Spaces)    | Photos, videos, documents, and the geo and map files                     | No scheduled copy. The files live in object storage, off the server | `pnpm spaces:copy` copies one bucket into another    |
| Settings and secrets     | Every value a deploy needs                                               | Infisical holds them; the operator's password manager holds a copy  | Entered again in Infisical from the password manager |
| Certificates             | The edge's certificates                                                  | Infisical, folder `/infrastructure`, when they are stored there     | The next deploy installs them                        |
| Release Console database | Projects, the audit trail, history and settings of the console           | A daily snapshot of its volume, on its own server                   | From a snapshot of the volume                        |
| A developer machine      | A local database of demo data                                            | Nothing                                                             | Seeded again, or copied with `pnpm db:copy`          |

Search and Redis are derived or short-lived state. The database and the media bucket are the two stores that cannot be rebuilt from anything else.

## How a backup is made

```mermaid
flowchart LR
    M[("MongoDB<br/>the shop database")] -->|mongodump, gzip| E["age<br/>public key"]
    R[("Redis<br/>its data file")] --> E
    E --> S[("Backup bucket<br/>daily/ and monthly/")]
    S -.->|"restore: the private key,<br/>brought by the operator"| X["mongorestore"]
```

`bin/backup.sh [release-folder] [nightly|now]` runs on the server.

1. It dumps the shop's database with `mongodump`, gzipped, as the database administrator. Only the shop's database is dumped. Database users stay out, so a restore on another server keeps that server's own passwords.
2. It reads Redis's data file with `redis-cli --rdb`.
3. Each stream is encrypted with `age` to a public key (`BACKUP_AGE_RECIPIENT`) and uploaded straight to the backup bucket. Nothing is written to the server's disk.
4. On the first day of a month (UTC) it copies that day's folder to `monthly/`.
5. It writes the backup's stamp to `/opt/saha-textile/status/last-backup`.

The server holds only the public key. It can write a backup and can never read one back. The private key is kept in the operator's password manager, with a second copy elsewhere, because backups are unreadable without it.

### What is in the bucket

| Object                               | Holds                                                                                         |
| ------------------------------------ | --------------------------------------------------------------------------------------------- |
| `daily/<stamp>/mongo.archive.gz.age` | The shop's database                                                                           |
| `daily/<stamp>/redis.rdb.age`        | Redis's data file                                                                             |
| `daily/<stamp>/database-nightly`     | An empty mark: tonight's database copy exists. Written only for a database of several members |
| `monthly/<stamp>/…`                  | A copy of the folder made on the first of a month                                             |

A stamp is the UTC time the backup started, such as `2026-12-16T21-00-04Z`. The bucket's lifecycle rules expire `daily/` after 30 days and `monthly/` after a year. The scripts never delete a backup.

The bucket, its endpoint, its key pair and the public key are the six `/backup` settings; see [Environment variables](./environment-variables.md#backups). A production release is refused while any of them is blank.

## When backups run

| When                                       | Mode      | What happens                                                                                            |
| ------------------------------------------ | --------- | ------------------------------------------------------------------------------------------------------- |
| Every night at 02:30 IST                   | `nightly` | The server's timer `saha-textile-backup.timer` runs the live release's `backup.sh`                      |
| Before every production deploy             | `now`     | `deploy.sh` backs up the live release before it pulls an image. The first deploy has nothing to back up |
| Before a data part moves to another server | `now`     | The move's backup stage                                                                                 |
| By hand                                    | Either    | See [Take a backup by hand](#take-a-backup-by-hand)                                                     |

The timer starts up to 10 minutes late at random, runs before the 04:00 IST reboot check, and runs after boot when the server was off at that hour. It acts in production only (`DEPLOY_ENV=production` in the live release) and does nothing before the first deploy. The first boot of a server installs it on every server that runs MongoDB or Redis.

### With several servers

Each server backs up what it runs: Redis where Redis runs, and the database once, however many of its members run.

| Case                                   | Rule                                                                                                                                                             |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nightly, the database                  | The server takes the environment's `backup` lock first. Of the servers whose timers start at the same hour one saves the database, and the others print who does |
| Nightly, a database of several members | A server that finds a `database-nightly` mark from the last 20 hours does not save the database again                                                            |
| Before a deploy or a move              | Only the server of the layout's first database member saves the database                                                                                         |
| A database of several members          | It is read from a secondary when there is one, so the primary keeps serving                                                                                      |
| Redis with standbys                    | Only the server whose Redis is the main saves it                                                                                                                 |
| No lock to take                        | With no operations key in the release, or an API that does not answer, the server saves the database anyway                                                      |

A server with nothing to save prints that and leaves `status/last-backup` as it was.

## Knowing a backup worked

| Where                                         | Shows                                                                                                                                           |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `/opt/saha-textile/status/last-backup`        | The stamp of the last backup that worked                                                                                                        |
| `/opt/saha-textile/status/last-backup-failed` | The time of a failed nightly backup and one line of why. The next backup that works removes it                                                  |
| `journalctl -u saha-textile-backup`           | The run's own lines: step names, never a value                                                                                                  |
| The Release Console                           | The server agent reads both status files and sends them with each frame. A failure under a day old raises one "backup failed" alert per failure |

The line of why is the script's own `FAILED:` line, or the step it stopped in.

### A backup that is old, or was never made

A backup that never runs writes no failure: a timer that is off, a unit that was never installed, a script that stops before its first line. So each server also watches the age of its backup. The server's ten-minute timer (the one that runs `bin/reboot-check.sh`, a different timer from the backup's) runs `bin/backup-check.sh`, and a backup that is too old is reported through `status/last-backup-failed`, so it raises the same alert.

| Rule             | Detail                                                                                                                                                                                                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where it runs    | In production, on a server that runs MongoDB or Redis: where the nightly backup runs                                                                                                                                                                                |
| Too old          | Older than `BACKUP_MAX_AGE_HOURS` in `release.env` (Infisical `/deployment`), in whole hours; 30 when unset, which is a nightly backup and six hours for it to be late                                                                                              |
| What is measured | The server's own `status/last-backup` first. A server that saves nothing itself (a member whose turn it is not, a Redis standby) asks the bucket for the newest copy of the database and keeps the answer in `status/last-backup-seen`, so it asks about once a day |
| Never made       | A server with no backup anywhere is late once it has been watched for longer than the limit (`status/backup-watch-since`)                                                                                                                                           |
| The report       | `<time> No backup of the database in the last <hours> hours (BACKUP_MAX_AGE_HOURS): the newest is <stamp>.`, or `none has been made.`, and `The backup bucket could not be read.` when it could not                                                                 |
| How often        | Once a day while it stays old. A failure written less than a day ago is left as it is                                                                                                                                                                               |
| When it clears   | The check removes its own report once a backup is recent again. The nightly script removes its own                                                                                                                                                                  |

The check runs on the server it watches, so it cannot report a server that is off or whose timers have all stopped.

## Take a backup by hand

Who: an operator with the server's admin login.

1. Connect to the server that runs MongoDB.
2. Run the live release's script:

    ```bash
    sudo /opt/saha-textile/current/bin/backup.sh
    ```

    This is the nightly mode. For the copy a deploy takes, which skips the nightly lock and the 20-hour rule:

    ```bash
    sudo /opt/saha-textile/current/bin/backup.sh "$(readlink /opt/saha-textile/current)" now
    ```

3. Expect `Backing up MongoDB`, `Backing up Redis` and `Backup finished: <stamp>`.
4. Note the stamp. It is also in `status/last-backup`.

The script needs the `/backup` settings in the live release. With them blank, as they may be on staging and development, it has no bucket to write to and fails.

## Restore the shop database

`bin/restore.sh <backup-stamp> <age-identity-file>` replaces the shop's database with one backup and then rebuilds the search index. It changes data, so it refuses to run unless `CONFIRM_REPLACE_DATA=yes` is set.

It runs on a server that runs MongoDB, whatever else that server runs:

| The server                        | What the script does                                                                                                                                     |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runs MongoDB and the API          | Reads the database's name from `secrets/api.env`, restores, and rebuilds the search index through its own API copy                                       |
| A layout's data-only server       | Reads the name from `secrets/data.env`, restores, and ends by naming the command that rebuilds search on a server that runs the API: `restore.sh search` |
| A member of a database of several | Restores through the set, by its members, so the write goes to the primary wherever it is and reaches every member from there                            |
| Runs no MongoDB                   | Refuses, before the backup is read                                                                                                                       |

`bin/restore.sh search` rebuilds the search index from the database and replaces no data, so it asks for no confirmation. It runs on a server that runs the API and refuses elsewhere. The script also refuses a release that names no database: the restore loads only the collections of the database it is given by name.

### Before you begin

- The server's admin login.
- The stamp of the backup to restore.
- The `age` private key, from the password manager, as a file on the server.
- A decision that every change made since that backup may be lost. The restore drops each collection and loads the backup's copy.

### Procedure

1. List the backups, from the live release's folder on the server. This runs the release's own tools container, which holds the bucket settings:

    ```bash
    cd /opt/saha-textile/current
    sudo docker compose --project-name saha-textile --env-file release.env -f compose.yaml \
    	--profile ops run --rm --no-deps -T ops \
    	sh -c 'aws s3 ls "s3://$BACKUP_BUCKET/daily/" --endpoint-url "$BACKUP_ENDPOINT"'
    ```

2. Take a fresh backup first ([by hand](#take-a-backup-by-hand)), so the state you are about to replace can itself be restored.
3. Put the private key in a file only you can read, such as `/root/backup-identity.txt`.
4. Run the restore:

    ```bash
    sudo CONFIRM_REPLACE_DATA=yes /opt/saha-textile/current/bin/restore.sh <backup-stamp> /root/backup-identity.txt
    ```

5. Expect `Restoring MongoDB`, `Rebuilding the search index` and `Restore finished`. On a data-only server expect `Restoring MongoDB` and `Restore finished: the database is back.`, then run the rebuild on a server that runs the API:

    ```bash
    sudo /opt/saha-textile/current/bin/restore.sh search
    ```

6. Delete the key file. The private key never stays on a server.
7. Check the shop: open the storefront, sign in to the admin, and open an order placed before the backup.

### What the restore does and does not touch

| Item                   | After the restore                                                                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The shop's collections | Each is dropped and loaded from the backup                                                                                                                         |
| Database users         | Unchanged. The server keeps its own administrator, app and monitor logins                                                                                          |
| The search index       | Rebuilt from the restored database, by this server's API copy or by `restore.sh search` on a server that runs one                                                  |
| Redis                  | Unchanged. Its backup file is kept for recovery by hand; scheduled jobs register themselves again at a start                                                       |
| The media bucket       | Unchanged. A file uploaded after the backup stays in the bucket with no row that names it                                                                          |
| Sessions               | As they were at the backup: they are rows of the database                                                                                                          |
| Sealed values          | Mailbox tokens, e-document keys and employees' sealed numbers open only with the keys that sealed them. On the same environment those are the keys in its settings |

### A copy that is only under `monthly/`

`restore.sh` reads `daily/<stamp>/`. For a monthly copy whose daily folder has expired, copy the folder back first, from the same tools container (an example; replace the stamp):

```bash
sh -c 'aws s3 cp "s3://$BACKUP_BUCKET/monthly/<stamp>/" "s3://$BACKUP_BUCKET/daily/<stamp>/" --recursive --endpoint-url "$BACKUP_ENDPOINT"'
```

## Restore onto a rebuilt server

After a server is lost, the database comes back in four steps. Nothing on the lost server is needed: the settings are in Infisical and the backups are in the bucket.

1. Create the server and let its first boot finish. See [Release Console](../tooling/release-console.md) or `pnpm server:create` in [Commands](../reference/commands.md#servers-and-layouts).
2. Deploy the environment's branch. The deploy creates the database's logins, runs the [release steps](../deployment/release-steps.md) and starts the apps on an empty database.
3. Restore the newest backup with the [procedure above](#procedure). The administrators, roles and every other row come from the backup, so no first administrator is created.
4. Check the shop, then delete the key file.

A total disk loss can lose up to a day of orders: everything since the last nightly backup or production deploy.

## The restore drill

`pnpm production:proof` runs a backup and a restore on one machine, with values made for the run and an S3-compatible store standing in for the bucket. It writes a marker row, backs up, checks that both files are in the bucket, deletes the row, checks that `restore.sh` refuses without the confirmation, restores, and checks that the row is back and the shop answers.

Run a drill on a throwaway server before a production environment first takes orders, and every quarter after that: restore the newest production backup onto it with the real private key, and check an order. The proof shows the scripts work; only a drill shows the key in the password manager opens the real backups.

## Copying data between environments

These two commands copy live stores. They are not backups: each overwrites its destination.

| Command                                                       | What it does                                                                                                          |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `pnpm db:copy -- --from <place> --to <place>`                 | Reports each side's collections and document counts                                                                   |
| `… --apply --confirm <destination database>`                  | Copies the shop's database, streamed from one database container to the other, then compares every collection's count |
| `pnpm spaces:copy -- --from <bucket> --to <bucket>`           | Reports what a copy would do                                                                                          |
| `… --apply`, and `--confirm <bucket>` for a production bucket | Copies every file with its type, cache rule and public or private setting. Nothing in the destination is deleted      |

Rules of `db:copy`:

- Places are `local`, `stack`, `development`, `staging` and `production`. A server needs `--from-ssh` or `--to-ssh` with its admin login.
- Production is never a source, and a developer machine's own database is never a destination.
- Users are not copied, so the destination keeps its own logins.
- On a destination with apps, the API and worker stop while the copy lands, start again, run the release steps and rebuild the search index.
- Mailbox tokens and e-document keys sealed with the source's keys cannot be opened with the destination's. Those connections need connecting again.

## The Release Console's own data

On its own server the console snapshots its data volume once a day and keeps the newest seven of its own snapshots. A snapshot made by hand is never counted or deleted. A failed snapshot is in the console's audit trail and raises a "backup failed" alert. The console on a Mac takes no snapshot. See [Release Console](../tooling/release-console.md).

## Limitations

- After a restore on a data-only server the search index shows the products as they were until `restore.sh search` has run on a server that runs the API.
- The restore through a database of several members is covered by the script's test with a stand-in for the database's container; the restore drill runs it against one member.
- `bin/restore.sh` does not stop the API or the worker while the database is replaced.
- No script restores Redis.
- No scheduled job copies the media bucket.
- A dump of one database cannot be taken at a single point in time, so a write that lands during the few seconds of a dump may be caught half-way. The next backup is whole again.
- The nightly timer and the copy before a deploy act in production only.

## Related pages

- [Deploy and recovery](../deployment/deploy-and-recovery.md#backups)
- [Secrets and configuration](./secrets-and-configuration.md)
- [Environment variables](./environment-variables.md#backups)
- [Release steps](../deployment/release-steps.md)
- [Search index](../backend/search-index.md)
- [Operations overview](./overview.md)
