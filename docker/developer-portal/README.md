# Developer portal on a server, or on the Mac

Servers Anywhere brief B (step P1) and `DEC-PORTAL-PRIVATE-ACCESS`, answered Q6 A on 3 Dec 2026: a Cloudflare
tunnel plus Cloudflare Access over the whole host. The portal can run in three ways, and all three stay available:

| Where                   | Command                                                                     | Who can open it                                                                 |
| ----------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| This Mac, live rebuilds | `pnpm portal:persistent`                                                    | This Mac only, `127.0.0.1:3457`, after the portal's sign-in                     |
| This Mac, the release   | `pnpm portal:serve -- build`, then `pnpm portal:serve`                      | This Mac only, `http://127.0.0.1:8081`: the image exactly as a server serves it |
| A server, or this Mac   | `compose.yaml` on the server; `pnpm portal:serve -- up --tunnel` on the Mac | `https://docs.sahatextile.com`: Cloudflare Access, then the portal's sign-in    |

The tunnel follows the portal: its connector runs beside the portal, wherever the portal should answer. Run it in
one place at a time (stop it on the server before `--tunnel` on the Mac, and the other way round): two running
connectors would share the address between them.

## The portal's own sign-in

The Identity Loom: an email or login ID, then a 6-digit PIN. It is the same sign-in everywhere, and on the public
address it stands behind Cloudflare Access.

- `portal-service` (apps/portal-service) keeps the logins, the wrong tries and the sessions in `logins.db` and answers
  under `/__portal/`. Nginx asks it about every request (`auth_request`, `nginx/portal.conf`). Only the health address,
  the sign-in page with its files, and `/live/`, which the program checks itself, are not asked about.
- Without a session a page goes to `/__portal/login?next=` and any other file answers 401. While the program does not
  answer, everything answers 503 with one small page that tries again: the portal is closed, never open.
- A session lasts at most 12 hours and locks after 15 minutes without use; five wrong PINs lock that login for 15
  minutes. A login with the role `owner` or `ca` opens the CA questionnaire's page and nothing else.
- `pnpm portal:logins add | pin <id> | remove <id> | list` on the Mac changes the logins. It saves the whole list, PINs
  as Argon2id hashes, as `PORTAL_LOGINS` in Infisical `/tools`; the next start of the portal reads it, and the program
  makes `logins.db` match.

## The image

`Dockerfile`, target `portal`, published as `saha-textile-developer-portal` to private GHCR by
`.github/workflows/publish-images.yml` on every merge into staging (marked optional: a broken portal image never holds
back the shop's) and, alone, on every merge into dev (its own job, which fails nothing else): the portal's content
follows dev.

- One composite build (`scripts/portal/build-site.mjs`): Docusaurus, Storybook, TypeDoc, the Scalar API reference
  and the MongoDB catalogue, the same steps `pnpm portal:persistent` runs on every rebuild, source validation
  included. It builds from a full clone: the pages' freshness check, Docusaurus's "last updated" lines and the
  catalogue's changes since the last release read the git history and release tags (publish-images.yml fetches them
  for the portal only, with no token left in `.git/config`). The history stays in the build stage. The build also
  writes `/portal-build.json` and `/portal-probes.json` (the release gate's list of files to ask for).
- `--build-arg PORTAL_SKIP_VALIDATION=1` leaves the source validation out, for a local look at a working copy whose
  pages are not yet marked fresh; a release never sets it.
- Served by Nginx as its own `nginx` user (uid 101), port 8081, on a read-only file system with a small tmpfs at
  `/tmp`, no capabilities and no new privileges. No secrets: static files only.
- Every answer carries `X-Robots-Tag: noindex, nofollow, noarchive` and every page the robots `noindex` tag, as
  defence in depth (Access is what keeps it private). Every answer also carries `X-Saha-Textile-Portal: origin`,
  which the release gate uses to spot a request that reached the portal without passing Access.
- Hashed assets are kept a year by the browser only (`private`); pages revalidate.
- `/__portal/health` answers `ok` for Docker's health check, without a sign-in.
- Guides for admin staff (brief part E) are read from the `guides` volume at `/guides/`.

### Scalar's Test Request and the API sandbox

Scalar sends to `/sandbox/api/` on the portal's own address (docs/api/sandbox.md). The image passes that to
staging's sandbox only, never production. The address is fixed when the image is built:

```
docker build -f docker/developer-portal/Dockerfile --target portal \
  --build-arg PORTAL_SANDBOX_URL=http://sandbox-api.staging.internal:4000 .
```

- Empty (the default): no sandbox; `/sandbox/api/` answers 503 and Scalar's "Your computer" still works.
- Otherwise it must be `http(s)://<name>.staging.internal[:port]`. Anything else, or a production host anywhere in
  the built Scalar reference or among the OpenAPI document's servers, fails the build
  (`scripts/portal/sandbox-target.mjs`).
- At each start (`40-portal-sandbox.sh`) the sandbox is connected only when that name resolves on the server (the
  layout maps it to staging's private address) and, for https, when staging's internal certificate authority is in
  `tls/internal-ca.pem`. Otherwise the portal starts with the 503 answer. The person's Access token and portal session
  are never passed on to the sandbox.

## The Compose part

`compose.yaml` is the layout part named `portal`: the `portal` service, its own program `portal-service`
(apps/portal-service, `service.Dockerfile`: the sign-in and the live CA questionnaire), and the tunnel's connector,
`portal-tunnel` (`cloudflare/cloudflared:2026.11.1`, pinned). None publishes a port. `local.compose.yaml` adds
`127.0.0.1:8081` on this Mac only, for `pnpm portal:serve`, with the logins this Mac holds. The program is reached only
through the portal's Nginx, at `/__portal/` and `/live/`; its SQLite files sit on the volume `portal_answers`, which on
the tools server is `portal-answers/` on the Release Console's DigitalOcean volume (made by `receive-console.sh`, owned
by uid 1000) and on the Mac `~/Library/Application Support/Portal Answers`. It runs as one copy on purpose.

Files beside it, never in git:

| File                  | Holds                                                                                                      | Mode                                          |
| --------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `env/tunnel-token`    | The portal tunnel's token, one line                                                                        | owned by `65532` (cloudflared's user), `0400` |
| `env/answers.env`     | The program's `PORTAL_ACCESS_TEAM`, `PORTAL_ACCESS_AUD`, `PORTAL_LOGINS` and `PORTAL_LINK_CHECK_CLIENT_ID` | `0400`                                        |
| `tls/internal-ca.pem` | Staging's internal certificate authority, only for an https sandbox                                        | readable                                      |

On its server, the tools environment's deploy does it: **Actions → Deploy tools → Run workflow**, part `portal`,
action `start` (or the same with `stop`). It finds this commit's image by its tree tag (building it when GHCR has
none, and the same for the program's image), writes `compose.yaml`, `compose.env` (both images pinned by
digest), `env/tunnel-token` and `env/answers.env` from `/tools`
(`scripts/portal/portal-release.mjs files`), ships them over the tools server's SSH tunnel to its deploy user's one
command (`docker/release-console/bin/receive-console.sh`, header `portal start`), which installs them in
`/opt/saha-textile-developer-portal` and starts the three services. Then the release gate below runs
(`scripts/portal/portal-release.mjs gate`, `pnpm portal:gate` with its four `/tools` names). A release counts only
when every check passes; when one fails, the job stops the portal again and fails, so an unchecked portal never
stays up.

`docker/production/parts/portal.yaml` gives a layout server the same three services with the same settings and
volumes; `scripts/portal/portal-part.test.mjs` keeps the two files in step.

By hand, on a server:

```
install -d -m 0700 /opt/saha-textile-developer-portal/env
# compose.yaml in /opt/saha-textile-developer-portal, env/tunnel-token as above, then
PORTAL_IMAGE=ghcr.io/<owner>/saha-textile-developer-portal@sha256:… \
  docker compose -f compose.yaml up --detach --wait
```

On this Mac, `pnpm portal:serve -- up --tunnel` reads the token once and the program's settings every time from
Infisical with your own login (saha-textile-tools · prod, the folder `cloudflare/access.json` names) into
`env/tunnel-token` and `env/answers.env` (`0400`), then starts the three services from the same file
(`pnpm portal:serve -- build` builds both local images). Stop `pnpm portal:persistent` and `pnpm portal:answers` first:
one program at a time uses the data folder, and `pnpm portal:serve` refuses to start beside another.

Sized for the tools server ($6, 1 GB, shared with the Release Console): the portal is capped at 64 MB, its own program
at 96 MB (72 MB at most when measured under load) and the connector at 80 MB.

## Cloudflare Tunnel and Access

`cloudflare/access.json` holds the settings as names only (no address, e-mail, token or tag; the repository is
public). Nothing here changes a Cloudflare account: `pnpm portal:access` checks the file against the decision's
baseline and prints the steps to take in Zero Trust:

- a tunnel `saha-textile-developer-portal` whose only public hostname is `docs.sahatextile.com` → `http://portal:8081`;
- a self-hosted Access application over the whole host (no path), 12-hour sessions, hidden from the App Launcher,
  HttpOnly cookies;
- people: the Access groups `saha-textile-developers` (the developer and each further developer they name) and
  `saha-textile-portal-readers` (the owner and the CA), their e-mails added in Zero Trust, each with a Cloudflare
  passkey (Touch ID, Face ID or a security key; no app to install). Passkeys are the only login method, so Cloudflare
  e-mails a code only while someone sets up a passkey;
- machines: one service token, `saha-textile-portal-link-check`, for the release gate and link check in the job
  that deploys the portal, and nothing else;
- no Bypass and no Everyone rule: anyone else gets the sign-in page.

## The release gate

`pnpm portal:gate` (`scripts/portal/access-gate.mjs`) is the portal's release test; a release counts only when
every check passes:

1. Without access, the home page, a deep page, a JS chunk, the search index, a Storybook file, the TypeDoc data,
   the API reference, the OpenAPI document, the database catalogue, the build manifest and the guides index all get
   Cloudflare Access's sign-in, never content.
2. A made-up service token gets no content.
3. With the link checker's token alone every one of them gets the portal's own sign-in, never content. The token then
   opens a ten-minute session (`POST /__portal/machine`) and reads every one of them from the portal, each with
   `X-Robots-Tag` noindex.
4. The questionnaire's answers (`/live/`) get Access's sign-in without access, and are refused to that session.
5. That token opens none of the other hosts (`console.sahatextile.com`).
6. Straight to the server's address, ports 22, 80, 443, 4400 and 8081 refuse or drop the connection.

It needs `PORTAL_LINK_CHECK_CLIENT_ID` and `PORTAL_LINK_CHECK_CLIENT_SECRET` (the token, from Infisical), and
`PORTAL_ORIGIN_ADDRESS` (the server's public address); `PORTAL_ACCESS_TEAM` or `--team` names the Zero Trust team
whose sign-in page to expect. It prints check names and pass or fail only, never an address, a token or content.
