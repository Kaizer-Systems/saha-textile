#!/usr/bin/env bash
# The deploy user's only command: its SSH key is forced to `sudo -n` this script, so a deploy job
# can hand over a release and nothing else. Installed at /opt/saha-textile/bin/ by the first-boot
# file (docker/production/first-boot.yaml); the deploy job (.github/workflows/deploy.yml) feeds it.
#
# Standard input: three header lines, then the release folder as a gzip tar.
#   release <id>        <id> = yyyymmdd-hhmmss-<first 8 of the commit>
#   <GHCR user>
#   <GHCR token>        the job's own read-only GITHUB_TOKEN, valid only while the job runs
#   <tar.gz>
#
# Or one line, `rollback`: the live release's own bin/rollback.sh puts the previous release back, from
# images already on disk (owner, 2026-11-23, Release Path brief Q3).
#
# A layout with several servers (Servers Anywhere brief A5; scripts/deploy/deploy-layout.sh) also sends one line:
#   status              names-only facts: this server's releases, the data parts it runs, their size, free disk
#   layout              the live release's layout file (names only)
#   wave <id> <wave>    one wave of a received layout release (bin/deploy-wave.sh)
#   undo <id>           puts this server back as it was before release <id>
#   retire              stops the live release's parts but the data services
#   move <part> <step>  one step of moving a data part (bin/move-step.sh, scripts/deploy/move-part.sh)
#   restart <part>      restarts a service of the live release, or one copy of it (bin/restart.sh; the Release
#                       Console's Restart through scripts/deploy/restart-part.sh)
#   scale <part> <n>    runs n copies of a part of the live release (bin/scale.sh; the Scale workflow through
#                       scripts/deploy/scale-part.sh), followed by three lines: who asks, why, and the Release
#                       Console's request id (an empty line when there is none)
#   traffic <copy> out|in   takes one copy of the live release out of traffic, or puts it back (bin/traffic.sh; the
#                       server's scaler, or a person through the Release Console), followed by two lines: who, why
#   address             this server's own public IPv4 address, from its droplet's metadata, for the Rotation workflow
#                       (scripts/deploy/rotate-server.sh), which keeps it out of its log
#   rotation <server> out|in   takes another server's address out of Cloudflare's DNS for its public names, or puts
#                       it back (the server's scaler's watchers, through its host helper), followed by four lines: who,
#                       why, that server's public IPv4 address and its public parts (shop api admin, space-separated).
#                       It runs the scaler's image's rotate.js with env/rotation.env, which only root reads
# A layout release sent with `release <id>` is received, checked and its images pulled; its waves follow.
# Nothing else is accepted.
#
# It unpacks into /opt/saha-textile/releases/<id>/, signs in to GHCR for the pulls, runs that
# release's own bin/deploy.sh and signs out again, whatever happened. Like lib.sh, it prints step
# names and pass or fail only: never an address, a host, a key or container logs.
set -euo pipefail
umask 077

ROOT="${SAHA_TEXTILE_ROOT:-/opt/saha-textile}"
say() { printf '%s\n' "$*"; }
die() {
	printf 'FAILED: %s\n' "$*" >&2
	exit 1
}

[[ "$(id -u)" == 0 ]] || die 'Run through sudo: the release folder is root-only.'

# Receiving or deploying a release, a wave, an undo, a retire, a move step, a rollback, a restart, a scale and a traffic
# change each hold this server's lock while they run (below), after the environment's change lock (environment_lock),
# which keeps one change at a time across all its servers. A change waits for it up to 10 minutes; a restart, a scale
# and a traffic change never wait. The server's own start and reboot, and a restore, hold it too (bin/boot.sh,
# bin/reboot-check.sh, bin/restore.sh). A layout release received here stays marked as being deployed (`deploying`)
# until its last wave puts it live or it is undone, so no restart runs between its waves.
CHANGE_LOCK="$ROOT/change.flock"
# ---- This server's change lock -------------------------------------------------------------------------------
# The same lines in bin/lib.sh and bin/receive-release.sh, which runs from outside a release (a test keeps them in step).
# One change at a time on this server. The lock is the system's own (flock) on the file CHANGE_LOCK, held through file
# descriptor 9, so it ends with the run that holds it, however that run ends: a kill, a power cut or a reboot leaves
# nothing to clear. A script the run started holds it too, so nothing else changes the server until that has ended. The
# file holds the run's process number while it is held, for a person who looks; the number decides nothing.
# hold_server <seconds>: waits that long for another change to end; answers 1 when it still holds the lock.
hold_server() {
	exec 9>>"$CHANGE_LOCK"
	# Always a second of tries: the scaler's host helper holds the file for a moment when it looks (bin/scaler-host.sh).
	python3 -c '
import fcntl, sys, time
end = time.monotonic() + max(float(sys.argv[1]), 1)
while True:
    try:
        fcntl.flock(9, fcntl.LOCK_EX | fcntl.LOCK_NB)
        break
    except BlockingIOError:
        if time.monotonic() >= end:
            sys.exit(1)
        time.sleep(0.1)
' "$1" || {
		exec 9>&-
		return 1
	}
	printf '%s\n' "$$" >"$CHANGE_LOCK"
}
free_server() {
	: >"$CHANGE_LOCK"
	exec 9>&-
}
# ---- end of the change lock ----------------------------------------------------------------------------------

DEPLOYING="$ROOT/deploying"
HELD=0
SIGNED_IN=0
# Whatever happened: signed out of GHCR, this server's lock given back, then the environment's.
on_exit() {
	if [[ "$SIGNED_IN" == 1 ]]; then docker logout ghcr.io >/dev/null 2>&1 || true; fi
	if [[ "$HELD" == 1 ]]; then free_server; fi
	if declare -F env_lock_release >/dev/null; then env_lock_release; fi
}
trap on_exit EXIT
hold() {
	# While a restore runs here, and after one that stopped half-way, nothing else changes this server (bin/restore.sh).
	[[ ! -f "$ROOT/restoring" ]] || die 'A restore has not finished on this server: finish it first (bin/restore.sh).'
	hold_server "$1" || return 1
	HELD=1
}
change() { hold 600 || die 'Another change is running on this server: try again once it has finished.'; }

# The environment's change lock (F-GLOBAL-LOCK; bin/env-lock.sh of the live release), taken before this server's own
# so one change at a time runs across every server of the environment: <kind> (deploy, restart, scale, traffic or
# move), waiting up to <wait> seconds for another change to end, and who asked when known. Nothing before a first
# release, or with a live release from before the lock.
environment_lock() {
	local live
	[[ -L "$ROOT/current" ]] || return 0
	live="$(readlink "$ROOT/current")"
	[[ -f "$live/bin/env-lock.sh" ]] || return 0
	# shellcheck source=env-lock.sh
	SAHA_TEXTILE_ROOT="$ROOT" source "$live/bin/env-lock.sh"
	env_lock_take "$live" environment "$1" "$(env_lock_holder "$live" "$1" "${3:-}")" "$2" ||
		die "Another change holds the environment: $ENV_LOCK_HELD. Try again once it has finished."
}

read -r word id extra rest || [[ -n "${word:-}" ]] || die 'No release header.'
[[ -z "${rest:-}" ]] || die 'The request is not valid.'
if [[ "$word" == rollback && -z "${id:-}" ]]; then
	[[ -L "$ROOT/current" && -L "$ROOT/previous" ]] || die 'There is no previous release to go back to.'
	environment_lock deploy 600
	change
	say 'Rolling back'
	SAHA_TEXTILE_ROOT="$ROOT" bash "$(readlink "$ROOT/current")/bin/rollback.sh"
	say 'Rolled back.'
	exit 0
fi

# One release folder this server received: its id must be one, and the folder there.
received() {
	[[ "$1" =~ ^[0-9]{8}-[0-9]{6}-[0-9a-f]{8}$ && -d "$ROOT/releases/$1" ]] || die 'There is no such release here.'
	printf '%s' "$ROOT/releases/$1"
}

if [[ "$word" == status && -z "${id:-}" ]]; then
	say 'reachable'
	for link in current previous; do
		if [[ -L "$ROOT/$link" ]]; then say "$link $(basename "$(readlink "$ROOT/$link")")"; else say "$link none"; fi
	done
	data=/var/lib/docker
	if [[ -L "$ROOT/current" && -f "$ROOT/current/layout/server.env" ]]; then
		volume="$(sed -n 's/^DATA_VOLUME_PATH=//p' "$ROOT/current/layout/server.env" | tail -n 1)"
		[[ -z "$volume" || ! -d "$volume" ]] || data="$volume"
	fi
	[[ -d "$data" ]] || data=/
	say "disk-free-gb $(df -Pk "$data" | awk 'NR == 2 { printf "%d", $4 / 1048576 }')"
	project="${COMPOSE_PROJECT:-saha-textile}"
	for pair in mongo:mongo_data redis:redis_data search:meili_data; do
		part="${pair%%:*}" service="${pair%%:*}"
		[[ "$part" == search ]] && service=meilisearch
		[[ -n "$(docker ps --quiet --filter "label=com.docker.compose.project=$project" \
			--filter "label=com.docker.compose.service=$service")" ]] || continue
		say "running $part"
		say "image $part $(docker inspect --format '{{.Config.Image}}' "$(docker ps --quiet --filter \
			"label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$service" | head -n 1)")"
		mount="$(docker volume inspect --format '{{.Mountpoint}}' "${project}_${pair##*:}" 2>/dev/null || true)"
		[[ -n "$mount" && -d "$mount" ]] || continue
		say "data-gb $part $(du -sk "$mount" | awk '{ printf "%.1f", $1 / 1048576 }')"
	done
	for part in mongo redis search; do [[ ! -f "$ROOT/moves/$part" ]] || say "kept $part"; done
	exit 0
fi
if [[ "$word" == layout && -z "${id:-}" ]]; then
	[[ -L "$ROOT/current" && -f "$ROOT/current/layout/layout.yaml" ]] || die 'The live release records no layout.'
	cat "$ROOT/current/layout/layout.yaml"
	exit 0
fi
if [[ "$word" == address && -z "${id:-}" ]]; then
	answer="$(curl -fsS --max-time 5 "${METADATA_URL:-http://169.254.169.254/metadata/v1/interfaces/public/0/ipv4/address}" 2>/dev/null)" ||
		answer=''
	[[ "$answer" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || die 'This server does not know its public address.'
	printf '%s\n' "$answer"
	exit 0
fi
if [[ "$word" == wave && -n "${extra:-}" ]]; then
	release="$(received "$id")"
	environment_lock deploy 600
	change
	SAHA_TEXTILE_ROOT="$ROOT" bash "$release/bin/deploy-wave.sh" "$extra" "$release"
	[[ "$extra" != live ]] || rm -f "$DEPLOYING"
	exit 0
fi
if [[ "$word" == undo && -z "${extra:-}" ]]; then
	release="$(received "${id:-}")"
	environment_lock deploy 600
	change
	SAHA_TEXTILE_ROOT="$ROOT" bash "$release/bin/deploy-wave.sh" undo "$release"
	rm -f "$DEPLOYING"
	exit 0
fi
if [[ "$word" == retire && -z "${id:-}" ]]; then
	[[ -L "$ROOT/current" ]] || die 'Nothing runs here.'
	environment_lock deploy 600
	change
	SAHA_TEXTILE_ROOT="$ROOT" bash "$(readlink "$ROOT/current")/bin/deploy-wave.sh" retire "$(readlink "$ROOT/current")"
	exit 0
fi
if [[ "$word" == move && -n "${extra:-}" ]]; then
	[[ "$id" =~ ^(mongo|redis|search)$ ]] || die 'Only the database, Redis and search move.'
	[[ -L "$ROOT/current" ]] || die 'Nothing runs here.'
	environment_lock move 600
	change
	SAHA_TEXTILE_ROOT="$ROOT" bash "$(readlink "$ROOT/current")/bin/move-step.sh" "$id" "$extra"
	exit 0
fi
if [[ "$word" == restart && -n "${id:-}" && -z "${extra:-}" ]]; then
	[[ "$id" =~ ^[a-z][a-z0-9-]{0,62}$ ]] || die 'Name a part of the live release: a service, or one copy of it.'
	[[ -L "$ROOT/current" ]] || die 'Nothing runs here.'
	[[ -f "$(readlink "$ROOT/current")/bin/restart.sh" ]] || die 'The live release cannot restart a part yet: deploy first.'
	# A release being deployed in waves (marked within the last 6 hours, a deploy job's longest run) comes first.
	[[ ! -f "$DEPLOYING" || -z "$(find "$DEPLOYING" -mmin -360)" ]] ||
		die 'A release is being deployed to this server: restart once it is live.'
	environment_lock restart 0
	hold 0 || die 'A deploy, a move or another restart is changing this server: restart once it has finished.'
	SAHA_TEXTILE_ROOT="$ROOT" bash "$(readlink "$ROOT/current")/bin/restart.sh" "$id" "$(readlink "$ROOT/current")"
	exit 0
fi
# Who asks for a change and why, the two lines after `scale` and `traffic`.
who_and_why() {
	read -r who || die 'Say who asks for the change.'
	read -r why || die 'Say why.'
	[[ "$who" =~ ^[A-Za-z0-9][A-Za-z0-9._@-]{0,62}(\[bot\])?$ ]] || die 'Who asks is a GitHub login or the scaler.'
	# Any text of 3 to 200 characters on one line, no control characters: it is kept in a status file, never run.
	((${#why} >= 3 && ${#why} <= 200)) && [[ "$why" != *[[:cntrl:]]* ]] || die 'Why is one line of 3 to 200 characters.'
}
# The live release's own script for a change, refused while a release is deployed in waves or another change holds
# the environment or the server (a scale and a traffic change never wait): <script> <words> <kind>.
live_change() {
	[[ -L "$ROOT/current" ]] || die 'Nothing runs here.'
	[[ -f "$(readlink "$ROOT/current")/bin/$1" ]] || die "The live release cannot $2 yet: deploy first."
	[[ ! -f "$DEPLOYING" || -z "$(find "$DEPLOYING" -mmin -360)" ]] ||
		die "A release is being deployed to this server: $2 once it is live."
	environment_lock "$3" 0 "$who"
	hold 0 || die "A deploy, a move, a restart or another change is running on this server: $2 once it has finished."
}
if [[ "$word" == traffic && -n "${extra:-}" ]]; then
	[[ "$id" =~ ^[a-z][a-z0-9-]{1,62}$ ]] || die 'Name the copy as Docker names it, such as saha-textile-api-2.'
	[[ "$extra" == out || "$extra" == in ]] || die 'Say out or in.'
	who_and_why
	live_change traffic.sh 'take a copy out of traffic' traffic
	SAHA_TEXTILE_ROOT="$ROOT" bash "$(readlink "$ROOT/current")/bin/traffic.sh" "$id" "$extra" "$(readlink "$ROOT/current")" \
		"$who" "$why"
	exit 0
fi
if [[ "$word" == rotation && -n "${extra:-}" ]]; then
	[[ "$id" =~ ^[a-z](-?[a-z0-9])*$ ]] || die 'Name the server as the layout names it.'
	[[ "$extra" == out || "$extra" == in ]] || die 'Say out or in.'
	who_and_why
	read -r target || die "Give the server's public address."
	read -r parts || die 'Name its public parts.'
	[[ "$target" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || die "The server's public address is an IPv4 address."
	[[ "$parts" =~ ^(shop|api|admin)( (shop|api|admin)){0,2}$ ]] || die 'Its public parts are shop, api and admin.'
	live="$(readlink "$ROOT/current" 2>/dev/null || true)"
	[[ -s "$live/env/rotation.env" ]] || die 'This server cannot change the rotation: its release has no env/rotation.env.'
	image="$(sed -n 's/^SCALER_IMAGE=//p' "$live/release.env" | tail -n 1)"
	[[ "$image" =~ @sha256:[0-9a-f]{64}$ ]] || die "This server's release names no scaler image."
	live_change scaler-host.sh 'change the rotation' traffic
	# shellcheck disable=SC2086 # one part per word
	docker run --rm --env-file "$live/env/rotation.env" "$image" node dist/rotate.js "$id" "$extra" "$target" $parts
	exit 0
fi
if [[ "$word" == scale && -n "${extra:-}" ]]; then
	[[ "$id" =~ ^[a-z]{2,12}$ ]] || die 'Name a part that runs in copies: shop, api, admin or worker.'
	[[ "$extra" =~ ^[1-4]$ ]] || die 'Copies are a whole number from 1 to 4.'
	who_and_why
	read -r request || request=''
	[[ -z "$request" || "$request" =~ ^[0-9a-f]{12}$ ]] || die "The request is the Release Console's own 12-character id."
	live_change scale.sh scale scale
	SAHA_TEXTILE_ROOT="$ROOT" bash "$(readlink "$ROOT/current")/bin/scale.sh" "$id" "$extra" "$(readlink "$ROOT/current")" \
		"$who" "$why" "$request"
	exit 0
fi
[[ "$word" == release && "$id" =~ ^[0-9]{8}-[0-9]{6}-[0-9a-f]{8}$ && -z "${extra:-}" ]] ||
	die 'The release header is not valid.'
read -r user || die 'No GHCR user.'
read -r token || die 'No GHCR token.'
[[ "$user" =~ ^[A-Za-z0-9-]+(\[bot\])?$ ]] || die 'The GHCR user is not valid.'
[[ -n "$token" ]] || die 'The GHCR token is empty.'
environment_lock deploy 600
change

release="$ROOT/releases/$id"
[[ ! -e "$release" ]] || die "Release $id already exists; a release folder is written once."
mkdir -p "$ROOT/releases"
chmod 700 "$ROOT/releases"
mkdir "$release"

say "Receiving release $id"
# Bash reads the header lines one byte at a time from a pipe, so the rest of standard input is the tar.
tar -xzf - -C "$release" --no-same-owner --no-overwrite-dir ||
	{
		rm -rf "$release"
		die 'The release folder did not arrive whole.'
	}
for name in release.env compose.yaml bin/deploy.sh required-secrets.txt; do
	[[ -s "$release/$name" ]] || {
		rm -rf "$release"
		die "The release has no $name."
	}
done

SIGNED_IN=1
say 'Signing in to GHCR for the pulls'
printf '%s' "$token" | docker login ghcr.io --username "$user" --password-stdin >/dev/null 2>&1 ||
	die 'GHCR refused the sign-in.'
unset token

if [[ -f "$release/layout/server.env" ]]; then
	say 'Staging'
	SAHA_TEXTILE_ROOT="$ROOT" bash "$release/bin/deploy-wave.sh" stage "$release"
	printf '%s\n' "$id" >"$DEPLOYING"
	say "Release $id received; its waves follow."
	exit 0
fi
say 'Deploying'
SAHA_TEXTILE_ROOT="$ROOT" bash "$release/bin/deploy.sh" "$release"
say "Release $id deployed."
