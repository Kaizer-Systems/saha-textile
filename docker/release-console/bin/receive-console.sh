#!/usr/bin/env bash
# The tools server's deploy user's only command (Servers Anywhere brief C1): its SSH key is forced to `sudo -n` this
# script, so the tools deploy (.github/workflows/deploy-tools.yml) can start or stop the Release Console on its own
# server and nothing else. Installed at /opt/saha-textile-release-console/bin/ by docker/release-console/first-boot.yaml.
#
# Standard input, one of:
#   start               then <GHCR user>, <GHCR token> (the job's own read-only token) and the folder as a gzip tar:
#                       server.compose.yaml, compose.env (CONSOLE_IMAGE pinned by digest, sizes), env/server.env,
#                       env/tunnel-token (scripts/release-console/tools-release.mjs). The console and the console
#                       tunnel's connector start; the console's data stays on its own volume.
#   stop                both stop (the console moved to the Mac: `pnpm console:move`, then `pnpm console:tunnel
#                       start` there); the data stays on the volume for the next start.
#
# It prints step names and pass or fail only: never an address, a key or container logs.
set -euo pipefail
umask 077

ROOT="${CONSOLE_SERVER_ROOT:-/opt/saha-textile-release-console}"
DATA="${CONSOLE_DATA_MOUNT:-/mnt/saha_textile_release_console_data}"
# cloudflared runs as its image's own user, which must read the token file.
TUNNEL_UID="${CONSOLE_TUNNEL_UID:-65532}"
say() { printf '%s\n' "$*"; }
die() {
	printf 'FAILED: %s\n' "$*" >&2
	exit 1
}

[[ "$(id -u)" == 0 ]] || die 'Run through sudo: the console folder is root-only.'

compose() { docker compose --project-directory "$ROOT" --env-file "$ROOT/compose.env" -f "$ROOT/server.compose.yaml" "$@"; }

read -r word rest || [[ -n "${word:-}" ]] || die 'No header.'
[[ -z "${rest:-}" ]] || die 'The header is not valid.'
if [[ "$word" == stop ]]; then
	[[ -f "$ROOT/server.compose.yaml" ]] || die 'Nothing to stop: the console was never started here.'
	say 'Stopping the console and its tunnel connector'
	compose down >/dev/null 2>&1 || die 'docker compose could not stop them.'
	say 'Stopped. The console data stays on its volume.'
	exit 0
fi
[[ "$word" == start ]] || die 'The header is not valid.'
read -r user || die 'No GHCR user.'
read -r token || die 'No GHCR token.'
[[ "$user" =~ ^[A-Za-z0-9-]+(\[bot\])?$ ]] || die 'The GHCR user is not valid.'
[[ -n "$token" ]] || die 'The GHCR token is empty.'
# The database lives on the server's own volume (snapshotted daily); never on the system disk.
mountpoint -q "$DATA" || die 'The console data volume is not mounted (first-boot.yaml mounts it).'
[[ -d "$DATA/console" ]] || die 'The console data folder is missing on the volume.'

incoming="$(mktemp -d)"
trap 'rm -rf "$incoming"; docker logout ghcr.io >/dev/null 2>&1 || true' EXIT
say 'Receiving the console files'
# Bash reads the header lines one byte at a time from a pipe, so the rest of standard input is the tar.
tar -xzf - -C "$incoming" --no-same-owner || die 'The files did not arrive whole.'
for name in server.compose.yaml compose.env env/server.env env/tunnel-token; do
	[[ -s "$incoming/$name" && ! -L "$incoming/$name" ]] || die "The files have no $name."
done
extra="$(cd "$incoming" && find . ! -type d ! -path ./server.compose.yaml ! -path ./compose.env ! -path ./env/server.env ! -path ./env/tunnel-token | head -1)"
[[ -z "$extra" ]] || die 'The files hold something that is not the console’s.'
if grep -Eqv '^(CONSOLE_[A-Z_]+=.*)?$' "$incoming/env/server.env"; then
	die 'env/server.env holds a line that is not a console setting.'
fi
if grep -q '^CONSOLE_TUNNEL_TOKEN=' "$incoming/env/server.env"; then die 'The tunnel token must not be in env/server.env.'; fi
if grep -Eqv '^((CONSOLE_IMAGE=ghcr\.io/[a-z0-9-]+/saha-textile-release-console@sha256:[0-9a-f]{64})|(CONSOLE_MEMORY=[0-9]+[mg])|(CONSOLE_HEAP_MB=[0-9]+))?$' "$incoming/compose.env"; then
	die 'compose.env holds a line that is not the console image or its size.'
fi
grep -q '^CONSOLE_IMAGE=' "$incoming/compose.env" || die 'compose.env names no console image.'
[[ "$(wc -l <"$incoming/env/tunnel-token" | tr -d ' ')" == 1 ]] || die 'The tunnel token must be one line.'

say 'Installing them'
install -d -m 0755 "$ROOT"
install -d -m 0700 "$ROOT/env"
install -m 0644 "$incoming/server.compose.yaml" "$ROOT/server.compose.yaml"
install -m 0600 "$incoming/compose.env" "$ROOT/compose.env"
install -m 0600 "$incoming/env/server.env" "$ROOT/env/server.env"
install -m 0400 "$incoming/env/tunnel-token" "$ROOT/env/tunnel-token"
chown "$TUNNEL_UID" "$ROOT/env/tunnel-token"

say 'Signing in to GHCR for the pull'
printf '%s' "$token" | docker login ghcr.io --username "$user" --password-stdin >/dev/null 2>&1 ||
	die 'GHCR refused the sign-in.'
unset token
say 'Pulling the console image'
compose pull --quiet >/dev/null 2>&1 || die 'The console image could not be pulled.'
say 'Starting the console and its tunnel connector'
CONSOLE_DATA_PATH="$DATA/console" compose up --detach --wait --remove-orphans >/dev/null 2>&1 ||
	die 'The console did not start healthy (on the server: docker compose ps, then its logs).'
say 'The console runs on its server; its tunnel connector is connected.'
