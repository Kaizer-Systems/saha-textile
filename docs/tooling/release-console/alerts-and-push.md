---
title: Alerts and push notifications
description: The alert rules the Release Console judges on this Mac and on servers, the Watch › Problems › Alerts screen, acknowledging and snoozing, and push notifications; every kind that is pushed, its level, quiet hours, each device's choice and what lock screens show.
status: implemented
audience: [operator, backend]
last_verified: '2027-01-02'
search_keywords: release console alerts rules firing acknowledge snooze told deliveries push notifications web push vapid quiet hours critical warning info what gets pushed show server and container names inbox attention
source_of_truth:
    - apps/release-console-api/src/local/local-alerts.ts
    - apps/release-console-api/src/agents/fleet-rules.ts
    - apps/release-console-api/src/push
    - apps/release-console/src/app/screens/alerts-screen.ts
    - apps/release-console/src/app/screens/fleet-alerts.ts
    - apps/release-console/src/app/devices/devices-page.ts
    - apps/release-console/src/app/devices/push-browser.ts
    - apps/release-console/src/service-worker/push.ts
    - packages/release-console-contracts/src/push-message.ts
    - packages/release-console-contracts/src/push-inbox.ts
---

# Alerts and push notifications

The console watches this Mac's stack and every linked server against a fixed set of rules. What a rule finds becomes an alert on **Watch › Problems › Alerts**, counts in Attention and the badges, and reaches every listed device, whoever's it is, as a push notification. This page lists the rules, describes the Alerts screen and gives the full list of what is pushed.

## How an alert lives

1. A rule finds something wrong.
2. The alert **fires** once its finding has held long enough.
3. It **ends** when the finding clears.
4. It stays listed for 7 days after it ended.

An alert is in one of three states on the screen: **open**, **seen** (acknowledged or snoozed) or **closed** (ended in the last 7 days).

## The rules

### Rules for this computer

The console checks these on every 5-second reading while it runs. They are not checked with `CONSOLE_COLLECT=off`.

| Rule             | Label                 | Watches                | Fires when                                                                         | Level                              |
| ---------------- | --------------------- | ---------------------- | ---------------------------------------------------------------------------------- | ---------------------------------- |
| `disk`           | Start-up disk filling | This Mac               | Over 85% used                                                                      | Amber; red over 95%                |
| `container-down` | A container stopped   | Docker on this Mac     | A stack container stops or fails its health check for 30 s while the stack runs    | Red                                |
| `helper-down`    | Mac helper silent     | The console            | No answer for 1 minute                                                             | Red                                |
| `run-failed`     | Local run failed      | Live deploy            | The latest local pipeline run failed                                               | Amber                              |
| `key-expiring`   | Key expiring          | Connections            | A linked key expires within 14 days, has expired, or fails its check               | Amber; red when expired or failing |
| `errors-rising`  | Errors rising         | The edge's request log | Server errors over 5% of requests for 5 minutes, once at least 20 requests came in | Amber; red over 20%                |

### Rules for servers

These are judged from each server's agent's frames ([The server agent](./server-agent.md)).

| Rule                   | Label                  | Fires when                                                                                                                                                                                                                                                                                           | Level               |
| ---------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `container-restarting` | Container restarting   | A container restarts. The alert stays open for 10 minutes after the last restart                                                                                                                                                                                                                     | Red                 |
| `container-unhealthy`  | Container unhealthy    | A container fails its health check for over 1 minute                                                                                                                                                                                                                                                 | Amber               |
| `container-memory`     | Container memory       | A container uses over 90% of its memory limit. A container with no limit is not judged                                                                                                                                                                                                               | Amber; red over 97% |
| `server-disk`          | Server disk filling    | Over 85% used                                                                                                                                                                                                                                                                                        | Amber; red over 95% |
| `server-clock`         | Server clock off       | The clock is over 500 ms slow or fast, or nobody can say: for 3 minutes chrony has not answered, has followed no time server or its report has been missing, or the report is over 5 minutes old. A server whose agent is too old to send its clock is named as not reported yet, and raises nothing | Amber               |
| `agent-silent`         | Agent silent           | An agent that sent before sends nothing for over 2 minutes                                                                                                                                                                                                                                           | Amber               |
| `server-out`           | Server out of rotation | Two watchers see a server fail for 30 s and take its addresses out of Cloudflare. Ends when it is back                                                                                                                                                                                               | Amber               |
| `server-kept`          | Unwell server kept in  | Two watchers see a server fail, but it holds a name's last address and stays in                                                                                                                                                                                                                      | Amber               |

A server alert's subject is `<environment>/<server>` or `<environment>/<server>/<container>`.

A push about a server that does not answer its health check (`https://<API_HOST>/health/live`, two failed looks in a row) is separate from these rules ([What gets pushed](#what-gets-pushed)).

## The Alerts screen

**Watch › Problems › Alerts** has two tabs. **Rules** lists every rule with its state. **Firing now** lists each firing alert with the steps to fix it, and the alerts that ended in the last 7 days.

- **The list** shows each alert with a severity stripe and its state. It follows the top environment switch.
- **Console-wide alerts.** Alerts about no server (a key expiring, the Mac helper silent, a run failed) show under every environment, marked "console-wide".
- **An alert link** (a tapped push, `?alert=`) opens that alert whatever the switch says, and moves the switch once to the alert's environment when the repository has it.

### An alert's page

- **Its figure**: the start-up disk, the container's memory against its limit, or the share of requests answered 5xx, with the line it fires at and flags where it was raised, seen and ended. A server alert's figure (the server's disk, or the container's memory against its limit) comes from the agent's history.
- **Its timeline.** An alert about a container shows the container's own stop and restart.
- **Told**: what happened on each device (below).
- **What the console suggests**, with links to the fix.
- **Open container** or **Open** the server, while that server's environment is the one open.

A server's alerts name their server, or the environment for the server itself.

### Acknowledge and snooze

| Button          | What it does                                                     | Device check |
| --------------- | ---------------------------------------------------------------- | ------------ |
| **Acknowledge** | Marks the alert seen. It is not pushed again for that occurrence | None         |
| **Snooze 1 h**  | Keeps the alert out of Attention and the badges for an hour      | None         |

Both are recorded in the audit, and only when the state changes.

On the phone, an alert's page has Snooze, Acknowledge and, for this Mac's stopped container or any server alert that names a container, a Restart button that names the container and the device's check (**↻ Restart worker · Face ID**, or **· PIN**).

### The phone's list

The phone lists alerts under Open, Seen and Closed, with the console's news as INFO rows from `GET /api/push/inbox`: deploy finished or waiting, rollback done, the weekly accepted warnings, a layout's allowances removed. The inbox holds the last 7 days, at most 20 rows.

## Push notifications

### How push is sent

The console sends standard Web Push, encrypted for each device (RFC 8291) and signed with the console's key pair (VAPID, RFC 8292).

| Setting                    | Holds               |
| -------------------------- | ------------------- |
| `CONSOLE_PUSH_PUBLIC_KEY`  | The public key      |
| `CONSOLE_PUSH_PRIVATE_KEY` | The private key     |
| `CONSOLE_PUSH_SUBJECT`     | A `mailto:` address |

The three are kept in Infisical `/tools`. The console on its server gets them from Deploy tools; on the Mac, `pnpm console:env` copies them into the key file. Both consoles then send with the same keys, so a device subscribed to one keeps working with the other. Without them push shows as unavailable.

To make a pair, build `apps/release-console-api` and run in that folder:

```bash
node -e "console.log(require('./dist/push/web-push.js').makeVapidKeys())"
```

Only Apple, Google, Microsoft and Mozilla push addresses are accepted.

### Turning push on for a device

Each device turns its own push on in **Console settings › Devices and alerts**, because only the device itself can give its push address: the browser asks it for permission. Each device then chooses **all**, **critical only** or **none**.

Changing a device's choice or turning its push off asks the device check, on the Mac and on the console's own server, and writes an audit line (`push-changed`). Changed from another device, that device is told first, with a critical push ("device changed"), while its push still reaches it.

### Levels and quiet hours

| Level    | Colour of alert | During quiet hours                                   |
| -------- | --------------- | ---------------------------------------------------- |
| Critical | Red             | Always comes through                                 |
| Warning  | Amber           | Waits for quiet hours to end; dropped after 12 hours |
| Info     | —               | Waits for quiet hours to end; dropped after 12 hours |

Quiet hours start as 23:00–07:00 Kolkata time and change with **Change quiet hours…**: one set for every device (from, until, the time zone, or **No quiet hours**). It asks the device check.

### What gets pushed

**What gets pushed** on Devices and alerts is the console's own list of push kinds (`apps/release-console-api/src/push/push-kinds.ts`), so the panel shows exactly what is sent.

| Kind                   | Level    | Pushed when                                                                                                                                                   |
| ---------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server-down`          | Critical | A server does not answer its health check, two failed looks in a row                                                                                          |
| `container-down`       | Critical | A container is down or restarting in a loop, or a part did not come back after its server restarted (from its agent; once per failure, while under a day old) |
| `deploy-failed`        | Critical | A deploy failed                                                                                                                                               |
| `backup-failed`        | Critical | A backup that stopped a deploy, a server's nightly backup (from its agent), or the console's own volume snapshot failed                                       |
| `new-device`           | Critical | A device was added                                                                                                                                            |
| `disk-full`            | Critical | A disk is over 95%                                                                                                                                            |
| `memory-full`          | Critical | A container's memory is over 97% of its limit                                                                                                                 |
| `key-failing`          | Critical | A key expired or fails its check                                                                                                                              |
| `errors-high`          | Critical | Errors are over 20% of requests                                                                                                                               |
| `helper-silent`        | Critical | The Mac helper has been silent for over 1 minute                                                                                                              |
| `move-put-back`        | Critical | A data move was put back by its 30-minute watch                                                                                                               |
| `move-watch-late`      | Critical | A data move was kept as its watch found it worse                                                                                                              |
| `move-put-back-failed` | Critical | A data move's put back failed                                                                                                                                 |
| `change-made`          | Critical | A change to servers, DNS, Cloudflare or secrets was made on the console's server from another device                                                          |
| `device-changed`       | Critical | This device's push was changed or turned off from another device                                                                                              |
| `memory`               | Warning  | A container's memory is over 90% of its limit                                                                                                                 |
| `disk`                 | Warning  | A disk is over 85%                                                                                                                                            |
| `unhealthy`            | Warning  | A container has been unhealthy for over 1 minute                                                                                                              |
| `agent-silent`         | Warning  | An agent has been silent for over 2 minutes                                                                                                                   |
| `clock`                | Warning  | A server's clock is over 500 ms off, or not known                                                                                                             |
| `server-out`           | Warning  | A server was taken out of Cloudflare's rotation by its watchers                                                                                               |
| `server-kept`          | Warning  | An unwell server was kept in the rotation as a name's last address                                                                                            |
| `certificate`          | Warning  | A Cloudflare certificate is within 14 days of its end                                                                                                         |
| `key-expiring`         | Warning  | A key is within 14 days of its end                                                                                                                            |
| `errors`               | Warning  | Errors are over 5% of requests                                                                                                                                |
| `run-failed`           | Warning  | A local run failed                                                                                                                                            |
| `layout-failed`        | Warning  | A layout's firewall or DNS change failed after its deploy                                                                                                     |
| `deploy-waiting`       | Info     | A deploy waits for approval                                                                                                                                   |
| `deploy-finished`      | Info     | A deploy finished                                                                                                                                             |
| `rollback-done`        | Info     | A rollback is done                                                                                                                                            |
| `accepted-warnings`    | Info     | On Mondays from 09:00: the accepted layout warnings still open                                                                                                |
| `layout-settled`       | Info     | A layout's old firewall allowances were removed after its deploy                                                                                              |

Deploy pushes come from the Deploy workflow's runs. Each event is pushed once (`push_events`, which travels with a move of the console).

### One alert, one notification

- A repeat replaces the alert's notification, and resolving the alert clears it on every device. On Apple devices it is cleared with a quiet replacement, because Safari shows every push.
- **Acknowledge** and **Snooze 1 h** work from the notification itself, "Server not answering" included. Acknowledged, it is not pushed again for that outage. Snoozed, it is pushed again after an hour if the server still does not answer.
- Every push carries the page's own icon count (the bell's attention total), so a deploy or test push never changes the app icon.

### What lock screens show

The words stay generic (the environment, how loud, what kind of trouble) unless **Show server and container names** (Wording on lock screens) is on. Turning it on or off asks the device check.

Pushes that are not alerts follow the same setting: generic words, such as "A server's nightly backup failed." or "A certificate expires within 14 days.", until names are on.

Each push's Web Push `Topic` is a short hash (32 base64url characters) with no names in it.

### Told: what reached each device

Each alert keeps which devices it reached, when its notification was cleared, and where and how it was acknowledged.

- Its timeline says "pushed to iPhone, MacBook, Windows PC" and "acknowledged on iPhone". An acknowledge from a notification's button adds "· notification".
- The console's own **Acknowledge** runs no device check, so it names no device ("acknowledged in the console").
- On the phone the timeline reads "raised · 3 devices told".

An alert's page lists **Told**: one line for each device the alert was considered for, from its deliveries.

| Line                                 | Meaning                                                            |
| ------------------------------------ | ------------------------------------------------------------------ |
| Shown                                | The push service took it                                           |
| "acknowledged 08:41 · Face ID"       | Acknowledged there, and how                                        |
| Critical only, not sent              | The device takes critical pushes only                              |
| Waiting for quiet hours to end       | A held push                                                        |
| "not sent: quiet hours, ended first" | A held push whose alert ended first, so it never goes out          |
| "critical only, acknowledged first"  | A push the device's choice held back, acknowledged elsewhere first |

## Routes

| Method | Path                                | What it does                                                                              | Needs                 |
| ------ | ----------------------------------- | ----------------------------------------------------------------------------------------- | --------------------- |
| GET    | `/api/local/alerts`                 | The rules with their state, what fires and what ended in the last 7 days                  | Session               |
| POST   | `/api/local/alerts/:id/acknowledge` | Acknowledges an alert                                                                     | Session               |
| POST   | `/api/local/alerts/:id/snooze`      | Snoozes an alert for an hour                                                              | Session               |
| GET    | `/api/push/inbox`                   | The console's news that is not an alert, newest first, from the last 7 days, at most 20   | Session               |
| POST   | `/api/push/devices/:id/subscribe`   | A device gives its own push address                                                       | Session               |
| POST   | `/api/push/devices/:id/mode`        | All, critical only or none; the device keeps its push address                             | Session and the check |
| POST   | `/api/push/devices/:id/off`         | Forgets the device's push address                                                         | Session and the check |
| POST   | `/api/push/wording`                 | **Show server and container names** on or off                                             | Session and the check |
| POST   | `/api/push/quiet`                   | Quiet hours for every device                                                              | Session and the check |
| POST   | `/api/push/test`                    | Sends a test push                                                                         | Session               |
| POST   | `/api/push/act`                     | A notification's Acknowledge or Snooze, sent by the service worker with that push's token | The push's own token  |

## Related pages

- [Devices, passkeys and the device check](./devices-and-passkeys.md)
- [Fleet](./fleet.md)
- [The server agent](./server-agent.md)
- [Logs, traces and monitoring](./logs-traces-and-monitoring.md)
