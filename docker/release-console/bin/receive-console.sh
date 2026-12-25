#!/usr/bin/env bash
# The tools server's deploy user's only command (Servers Anywhere brief C1): its SSH key is forced to `sudo -n` this
# script, so the tools deploy (.github/workflows/deploy-tools.yml) can start or stop the Release Console and the
# developer portal (brief B) on their server and nothing else. Installed at /opt/saha-textile-release-console/bin/ by
# docker/release-console/first-boot.yaml.
#
# Standard input, one of:
#   start               then <GHCR user>, <GHCR token> (the job's own read-only token) and the folder as a gzip tar:
#                       server.compose.yaml, compose.env (CONSOLE_IMAGE pinned by digest, sizes), env/server.env,
#                       env/console.env (the console's own keys: its key file, as on the Mac), env/tunnel-token
#                       (scripts/release-console/tools-release.mjs). The console and the console tunnel's connector
#                       start; the console's data stays on its own volume.
#   stop                both stop (the console moved to the Mac: `pnpm console:move`, then `pnpm console:tunnel
#                       start` there); the data stays on the volume for the next start.
#   portal start        then <GHCR user>, <GHCR token> and the portal's folder as a gzip tar: compose.yaml
#                       (docker/developer-portal/compose.yaml), compose.env (PORTAL_IMAGE and PORTAL_ANSWERS_IMAGE,
#                       each pinned by digest), env/tunnel-token, env/answers.env (the portal's own program: its
#                       Access team and audience tag, everyone who can sign in with their PINs as hashes, and the
#                       release check's service token by its ID; scripts/portal/portal-release.mjs).
#                       The portal, the answers program and the tunnel's connector start in
#                       /opt/saha-textile-developer-portal; the guides stay on their own volume, and the answers on
#                       the console's DigitalOcean volume (portal-answers/, owned by the program's user).
#   portal stop         all stop (the portal moved to the Mac, or its release check failed); the guides and the
#                       answers stay.
#
# It prints step names and pass or fail only: never an address, a key or container logs.
set -euo pipefail
umask 077

ROOT="${CONSOLE_SERVER_ROOT:-/opt/saha-textile-release-console}"
PORTAL_ROOT="${PORTAL_SERVER_ROOT:-/opt/saha-textile-developer-portal}"
DATA="${CONSOLE_DATA_MOUNT:-/mnt/saha_textile_release_console_data}"
# cloudflared runs as its image's own user, which must read the token file.
TUNNEL_UID="${CONSOLE_TUNNEL_UID:-65532}"
# The console runs as its image's `node` user, which must read its key file.
CONSOLE_UID="${CONSOLE_APP_UID:-1000}"
# The answers program runs as its image's `node` user too, which owns its data folder.
ANSWERS_UID="${PORTAL_ANSWERS_UID:-1000}"
say() { printf '%s\n' "$*"; }
die() {
	printf 'FAILED: %s\n' "$*" >&2
	exit 1
}

[[ "$(id -u)" == 0 ]] || die 'Run through sudo: the console folder is root-only.'

compose() { docker compose --project-directory "$ROOT" --env-file "$ROOT/compose.env" -f "$ROOT/server.compose.yaml" "$@"; }
portal_compose() { PORTAL_ANSWERS_DATA_PATH="$DATA/portal-answers" docker compose --project-directory "$PORTAL_ROOT" --env-file "$PORTAL_ROOT/compose.env" -f "$PORTAL_ROOT/compose.yaml" "$@"; }

# The developer portal (brief B): its own folder, its own compose file, no data but the guides' named volume.
portal() {
	if [[ "$1" == stop ]]; then
		[[ -f "$PORTAL_ROOT/compose.yaml" ]] || die 'Nothing to stop: the portal was never started here.'
		say 'Stopping the portal and its tunnel connector'
		portal_compose down >/dev/null 2>&1 || die 'docker compose could not stop them.'
		say 'Stopped. The guides stay on their volume, and the answers on theirs.'
		return
	fi
	[[ "$1" == start ]] || die 'The header is not valid.'
	local user token incoming extra
	read -r user || die 'No GHCR user.'
	read -r token || die 'No GHCR token.'
	[[ "$user" =~ ^[A-Za-z0-9-]+(\[bot\])?$ ]] || die 'The GHCR user is not valid.'
	[[ -n "$token" ]] || die 'The GHCR token is empty.'
	incoming="$(mktemp -d)"
	# shellcheck disable=SC2064 # the folder's name is fixed now, on purpose.
	trap "rm -rf '$incoming'; docker logout ghcr.io >/dev/null 2>&1 || true" EXIT
	say 'Receiving the portal files'
	tar -xzf - -C "$incoming" --no-same-owner || die 'The files did not arrive whole.'
	for name in compose.yaml compose.env env/tunnel-token env/answers.env; do
		[[ -s "$incoming/$name" && ! -L "$incoming/$name" ]] || die "The files have no $name."
	done
	extra="$(cd "$incoming" && find . ! -type d ! -path ./compose.yaml ! -path ./compose.env ! -path ./env/tunnel-token ! -path ./env/answers.env | head -1)"
	[[ -z "$extra" ]] || die 'The files hold something that is not the portal’s.'
	if grep -Eqv '^(PORTAL_IMAGE=ghcr\.io/[a-z0-9-]+/saha-textile-developer-portal@sha256:[0-9a-f]{64}|PORTAL_ANSWERS_IMAGE=ghcr\.io/[a-z0-9-]+/saha-textile-portal-answers@sha256:[0-9a-f]{64})?$' "$incoming/compose.env"; then
		die 'compose.env holds a line that is not the portal image.'
	fi
	grep -q '^PORTAL_IMAGE=' "$incoming/compose.env" || die 'compose.env names no portal image.'
	grep -q '^PORTAL_ANSWERS_IMAGE=' "$incoming/compose.env" || die 'compose.env names no answers program image.'
	[[ "$(wc -l <"$incoming/env/tunnel-token" | tr -d ' ')" == 1 ]] || die 'The tunnel token must be one line.'
	# The answers program's four names only, each one plain word: no quotes, spaces or shell characters.
	if grep -Eqv '^(PORTAL_ACCESS_TEAM=[a-z0-9-]+|PORTAL_ACCESS_AUD=[0-9a-f]{64}|PORTAL_LOGINS=[A-Za-z0-9_-]+|PORTAL_LINK_CHECK_CLIENT_ID=[a-z0-9]+\.access)$' "$incoming/env/answers.env"; then
		die 'answers.env holds a line that is not the answers program’s.'
	fi
	for name in PORTAL_ACCESS_TEAM PORTAL_ACCESS_AUD PORTAL_LOGINS PORTAL_LINK_CHECK_CLIENT_ID; do
		grep -q "^$name=" "$incoming/env/answers.env" || die "answers.env names no $name."
	done
	mountpoint -q "$DATA" || die 'The console’s data volume is not mounted, so the answers have nowhere safe to live.'

	say 'Installing them'
	install -d -m 0755 "$PORTAL_ROOT" "$PORTAL_ROOT/tls"
	install -d -m 0700 "$PORTAL_ROOT/env"
	install -m 0644 "$incoming/compose.yaml" "$PORTAL_ROOT/compose.yaml"
	install -m 0600 "$incoming/compose.env" "$PORTAL_ROOT/compose.env"
	install -m 0400 "$incoming/env/tunnel-token" "$PORTAL_ROOT/env/tunnel-token"
	chown "$TUNNEL_UID" "$PORTAL_ROOT/env/tunnel-token"
	install -m 0400 "$incoming/env/answers.env" "$PORTAL_ROOT/env/answers.env"
	install -d -m 0700 "$DATA/portal-answers"
	chown "$ANSWERS_UID:$ANSWERS_UID" "$DATA/portal-answers"

	say 'Signing in to GHCR for the pull'
	printf '%s' "$token" | docker login ghcr.io --username "$user" --password-stdin >/dev/null 2>&1 ||
		die 'GHCR refused the sign-in.'
	unset token
	say 'Pulling the portal image'
	portal_compose pull --quiet >/dev/null 2>&1 || die 'The portal image could not be pulled.'
	say 'Starting the portal, the answers program and the tunnel connector'
	portal_compose up --detach --wait --remove-orphans >/dev/null 2>&1 ||
		die 'The portal did not start healthy (on the server: docker compose ps, then its logs).'
	say 'The portal runs on its server, with its answers program; its tunnel connector is connected.'
}

# ---- The tools server's own agent (owner, 7 Dec 2026, msg 53 decision 8) ------------------------------------------
# As a shop server's deploy runs its agent (docker/production/bin/lib.sh sync_agent): `start` carries agent/
# (compose.yaml, compose.env with AGENT_IMAGE pinned by digest, env/agent.env) only when Infisical holds
# /servers/saha-textile-tools/AGENT_KEY (scripts/release-console/tools-agent.mjs). Once the console runs, the agent is
# started or updated from it; with no agent/, an agent still running here is stopped (its key may have been revoked);
# with agent/keep alone (Infisical could not be read this time), the running agent stays as it is, with one warning.
# It never fails the start: a problem is one WARNING line naming files or settings only. `stop` leaves the agent
# running, so this server's figures reach the console wherever it runs.
AGENT_ROOT="$ROOT/agent"
AGENT_PROJECT=saha-textile-release-console-agent
AGENT_SOCKET="${AGENT_SOCKET:-/var/run/docker.sock}"
AGENT_SETTINGS='CONSOLE_URL AGENT_SERVER AGENT_ENVIRONMENT AGENT_KEY CF_ACCESS_CLIENT_ID CF_ACCESS_CLIENT_SECRET'
warn() { printf 'WARNING: %s\n' "$*" >&2; }
agent_compose() {
	docker compose --project-name "$AGENT_PROJECT" --project-directory "$AGENT_ROOT" \
		--env-file "$AGENT_ROOT/compose.env" -f "$AGENT_ROOT/compose.yaml" "$@"
}

# What is wrong with the agent's files in <folder>, naming files and settings only; nothing when they are usable.
agent_problem() {
	local from="$1" name extra
	if [[ -L "$from" || ! -d "$from" ]]; then
		printf 'agent/ is not a folder'
		return 0
	fi
	for name in compose.yaml compose.env env/agent.env; do
		if [[ ! -s "$from/$name" || -L "$from/$name" ]]; then
			printf 'agent/%s is missing' "$name"
			return 0
		fi
	done
	extra="$(cd "$from" && find . ! -type d ! -path ./compose.yaml ! -path ./compose.env ! -path ./env/agent.env | head -1)"
	if [[ -n "$extra" ]]; then
		printf 'agent/ holds a file that is not the agent’s'
	elif ! grep -q '^name: saha-textile-release-console-agent$' "$from/compose.yaml"; then
		printf 'agent/compose.yaml is not the agent’s Compose part'
	elif ! grep -q '^AGENT_IMAGE=' "$from/compose.env" ||
		grep -Eqv '^(AGENT_IMAGE=ghcr\.io/[a-z0-9-]+/saha-textile-release-console-agent@sha256:[0-9a-f]{64})?$' "$from/compose.env"; then
		printf 'agent/compose.env must name the agent image pinned by digest, and nothing else'
	elif grep -vqE "^(#.*|(${AGENT_SETTINGS// /|})=.*)?$" "$from/env/agent.env"; then
		printf 'agent/env/agent.env holds a line that is not one of its six settings'
	elif ! grep -q '^CONSOLE_URL=https://' "$from/env/agent.env"; then
		printf 'CONSOLE_URL in agent/env/agent.env must start with https://'
	else
		for name in $AGENT_SETTINGS; do
			if [[ "$(grep -c "^$name=" "$from/env/agent.env")" != 1 ]]; then
				printf 'agent/env/agent.env must hold %s once' "$name"
				return 0
			fi
		done
	fi
}

# Starts or updates the agent from <folder> (its image pulled while signed in to GHCR), or stops the one running.
tools_agent() {
	local from="$1" problem gid
	# agent/keep alone: Infisical could not be read this time (tools-agent.mjs). Not knowing the key is not having none,
	# so the agent running here (if any) stays exactly as it is.
	if [[ -d "$from" && ! -L "$from" && -f "$from/keep" && ! -L "$from/keep" ]] &&
		[[ -z "$(cd "$from" && find . ! -type d ! -path ./keep | head -1)" ]]; then
		warn 'The server agent was left as it is: Infisical could not be read for it this time. The console runs all the same.'
		return 0
	fi
	if [[ ! -e "$from" ]]; then
		[[ -f "$AGENT_ROOT/compose.yaml" ]] || return 0
		if agent_compose down >/dev/null 2>&1; then
			rm -rf "$AGENT_ROOT"
			say 'Server agent: none in these files, so the one running here was stopped'
		else
			warn 'The server agent running here could not be stopped: stop it over SSH. The console runs all the same.'
		fi
		return 0
	fi
	problem="$(agent_problem "$from")"
	if [[ -n "$problem" ]]; then
		warn "The server agent was not started: $problem. The console runs all the same."
		return 0
	fi
	gid="$(stat -c %g "$AGENT_SOCKET" 2>/dev/null || true)"
	if [[ ! "$gid" =~ ^[0-9]+$ ]]; then
		warn 'The server agent was not started: Docker’s socket was not found. The console runs all the same.'
		return 0
	fi
	install -d -m 0700 "$AGENT_ROOT" "$AGENT_ROOT/env"
	install -m 0644 "$from/compose.yaml" "$AGENT_ROOT/compose.yaml"
	install -m 0600 "$from/compose.env" "$AGENT_ROOT/compose.env"
	# The agent runs as `node` in the socket's group only, which must read its settings (the folder stays root-only).
	install -m 0640 "$from/env/agent.env" "$AGENT_ROOT/env/agent.env"
	chgrp "$gid" "$AGENT_ROOT/env/agent.env"
	say 'Starting or updating the server agent'
	# Its image by digest, pulled while signed in to GHCR (as lib.sh's start_agent does), then started from disk.
	if docker pull --quiet "$(sed -n 's/^AGENT_IMAGE=//p' "$AGENT_ROOT/compose.env")" >/dev/null 2>&1 &&
		DOCKER_GID="$gid" agent_compose up --detach --no-build --pull never --wait --wait-timeout 60 \
			--remove-orphans >/dev/null 2>&1; then
		say 'Server agent started or updated'
	else
		warn 'The server agent did not start: read its log over SSH. The console runs all the same.'
	fi
}

read -r word rest || [[ -n "${word:-}" ]] || die 'No header.'
if [[ "$word" == portal ]]; then
	portal "${rest:-}"
	exit 0
fi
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
# The tools server's own agent, when the files carry one: set apart from the console's files, started once it runs.
agent_in="$(mktemp -d)"
trap 'rm -rf "$incoming" "$agent_in"; docker logout ghcr.io >/dev/null 2>&1 || true' EXIT
[[ ! -e "$incoming/agent" && ! -L "$incoming/agent" ]] || mv "$incoming/agent" "$agent_in/agent"
for name in server.compose.yaml compose.env env/server.env env/console.env env/tunnel-token; do
	[[ -s "$incoming/$name" && ! -L "$incoming/$name" ]] || die "The files have no $name."
done
extra="$(cd "$incoming" && find . ! -type d ! -path ./server.compose.yaml ! -path ./compose.env ! -path ./env/server.env ! -path ./env/console.env ! -path ./env/tunnel-token | head -1)"
[[ -z "$extra" ]] || die 'The files hold something that is not the console’s.'
if grep -Eqv '^(CONSOLE_[A-Z_]+=.*)?$' "$incoming/env/server.env"; then
	die 'env/server.env holds a line that is not a console setting.'
fi
if grep -q '^CONSOLE_TUNNEL_TOKEN=' "$incoming/env/server.env"; then die 'The tunnel token must not be in env/server.env.'; fi
# The key file is read by the console alone (never Compose's environment); it starts with its own header.
head -1 "$incoming/env/console.env" | grep -q '^# Release Console keys\.' || die 'env/console.env is not the console’s key file.'
if grep -q '^CONSOLE_TUNNEL_TOKEN=' "$incoming/env/console.env"; then die 'The tunnel token must not be in env/console.env.'; fi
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
install -m 0400 "$incoming/env/console.env" "$ROOT/env/console.env"
chown "$CONSOLE_UID" "$ROOT/env/console.env"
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
tools_agent "$agent_in/agent"
