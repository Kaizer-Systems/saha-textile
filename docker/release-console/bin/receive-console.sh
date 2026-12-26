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
#                       start; the console's data stays on its own volume. What keeps this server's clock is put in
#                       place where it is missing.
#   stop                both stop (the console moved to the Mac: `pnpm console:move`, then `pnpm console:tunnel
#                       start` there); the data stays on the volume for the next start.
#   portal start        then <GHCR user>, <GHCR token> and the portal's folder as a gzip tar: compose.yaml
#                       (docker/developer-portal/compose.yaml), compose.env (PORTAL_IMAGE and PORTAL_ANSWERS_IMAGE,
#                       each pinned by digest), env/tunnel-token, env/answers.env (the portal's own program: its
#                       Access team and audience tag, everyone who can sign in with their PINs as hashes, and the
#                       release check's service token by its ID; scripts/portal/portal-release.mjs).
#                       The portal, the portal service and the tunnel's connector start in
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
# The portal service runs as its image's `node` user too, which owns its data folder.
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
	if grep -Eqv '^(PORTAL_IMAGE=ghcr\.io/[a-z0-9-]+/saha-textile-developer-portal@sha256:[0-9a-f]{64}|PORTAL_ANSWERS_IMAGE=ghcr\.io/[a-z0-9-]+/saha-textile-portal-service@sha256:[0-9a-f]{64})?$' "$incoming/compose.env"; then
		die 'compose.env holds a line that is not the portal image.'
	fi
	grep -q '^PORTAL_IMAGE=' "$incoming/compose.env" || die 'compose.env names no portal image.'
	grep -q '^PORTAL_ANSWERS_IMAGE=' "$incoming/compose.env" || die 'compose.env names no portal service image.'
	[[ "$(wc -l <"$incoming/env/tunnel-token" | tr -d ' ')" == 1 ]] || die 'The tunnel token must be one line.'
	# The portal service's four names only, each one plain word: no quotes, spaces or shell characters.
	if grep -Eqv '^(PORTAL_ACCESS_TEAM=[a-z0-9-]+|PORTAL_ACCESS_AUD=[0-9a-f]{64}|PORTAL_LOGINS=[A-Za-z0-9_-]+|PORTAL_LINK_CHECK_CLIENT_ID=[a-z0-9]+\.access)$' "$incoming/env/answers.env"; then
		die 'answers.env holds a line that is not the portal service’s.'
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
	say 'Starting the portal, the portal service and the tunnel connector'
	portal_compose up --detach --wait --remove-orphans >/dev/null 2>&1 ||
		die 'The portal did not start healthy (on the server: docker compose ps, then its logs).'
	say 'The portal runs on its server, with the portal service; its tunnel connector is connected.'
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
		DOCKER_GID="$gid" AGENT_STATUS_DIR="$ROOT/status" agent_compose up --detach --no-build --pull never --wait --wait-timeout 60 \
			--remove-orphans >/dev/null 2>&1; then
		say 'Server agent started or updated'
	else
		warn 'The server agent did not start: read its log over SSH. The console runs all the same.'
	fi
}

# ---- The server's clock --------------------------------------------------------------------------------------
# The same lines in docker/production/bin/lib.sh and docker/release-console/bin/receive-console.sh, which runs from
# outside a release (a test keeps them in step). A container has no clock of its own: it reads its server's. chrony
# keeps that clock, and a timer writes what chrony says to <folder>/status/clock.json every minute, which the server's
# agent sends to the Release Console. The first-boot files set both up; a server made before them, or without one, gets
# here what it lacks.
SYSTEMD_RUN="${SYSTEMD_RUN:-/run/systemd/system}"
CLOCK_CONF="${CLOCK_CONF:-/etc/chrony/conf.d/saha-textile.conf}"
CLOCK_SCRIPT="${CLOCK_SCRIPT:-/usr/local/sbin/saha-textile-clock-status}"
CLOCK_UNITS="${CLOCK_UNITS:-/etc/systemd/system}"
# Further off than this is said, here and by the console's alert (CLOCK_ALERT_MS).
CLOCK_WARN_MS=500

clock_conf() { printf 'makestep 1 3\n'; }

clock_script() {
	cat <<'SCRIPT'
#!/bin/sh
# The clock's offset from chrony (its System time in milliseconds, signed as `chronyc -c tracking` gives it), its
# stratum and leap status, and when it was read. Nulls when chrony does not answer.
dir="${SAHA_TEXTILE_ROOT:-/opt/saha-textile}/status"
mkdir -p "$dir"
at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
chronyc -c tracking 2>/dev/null | awk -F, -v at="$at" '
  NF >= 14 && !done { printf "{\"offsetMs\":%.3f,\"stratum\":%d,\"leap\":\"%s\",\"at\":\"%s\"}\n", $5 * 1000, $3, $14, at; done = 1 }
  END { if (!done) printf "{\"offsetMs\":null,\"stratum\":null,\"leap\":null,\"at\":\"%s\"}\n", at }' >"$dir/clock.json.new"
mv "$dir/clock.json.new" "$dir/clock.json"
SCRIPT
}

# The first-boot file of <folder>'s server writes the same unit.
clock_service() {
	cat <<'UNIT'
[Unit]
Description=Write the clock's offset for the Release Console's agent
After=chrony.service
[Service]
Type=oneshot
UNIT
	[[ "$1" == /opt/saha-textile ]] || printf 'Environment=SAHA_TEXTILE_ROOT=%s\n' "$1"
	printf 'ExecStart=/usr/local/sbin/saha-textile-clock-status\n'
}

clock_timer() {
	cat <<'UNIT'
[Unit]
Description=The clock's offset, every minute
[Timer]
OnBootSec=1min
OnUnitActiveSec=1min
[Install]
WantedBy=timers.target
UNIT
}

# Writes what <command…> prints to <file> as <mode>, whole, only when the file says something else.
put_text() {
	local mode="$1" file="$2"
	shift 2
	cmp -s <("$@") "$file" && return 0
	[[ -d "$(dirname "$file")" ]] || install -d -m 0755 "$(dirname "$file")" || return 1
	"$@" >"$file.new" && chmod "$mode" "$file.new" && mv "$file.new" "$file"
}

# Makes a chrony that starts from now on only slew (-R: its makestep is ignored). Starting, it would otherwise set a clock
# that is over a second off in one jump, and under a running shop that puts orders and expiries out of order. It lives in
# /run, so after the server's next start chrony steps again as usual, before anything runs.
clock_without_steps() {
	local dir="$SYSTEMD_RUN/chrony.service.d"
	mkdir -p "$dir" && printf 'DAEMON_OPTS="-F 1 -R"\n' >"$dir/no-step.env" &&
		printf '[Service]\nEnvironmentFile=%s\n' "$dir/no-step.env" >"$dir/no-step.conf" &&
		systemctl daemon-reload >/dev/null 2>&1
}

# From Ubuntu's own packages; its time servers are asked with NTS, which needs the certificates. Nothing else is
# restarted for it (NEEDRESTART_SUSPEND), and it waits for an upgrade that is running.
install_chrony() {
	export DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1
	apt-get -qq -o DPkg::Lock::Timeout=120 -o Acquire::http::Timeout=20 update </dev/null >/dev/null 2>&1 || true
	apt-get -qq -y -o DPkg::Lock::Timeout=120 -o Acquire::http::Timeout=20 -o Acquire::Retries=2 \
		--no-install-recommends install ca-certificates chrony </dev/null >/dev/null 2>&1
}

# Gives this server what its clock lacks and touches nothing else: a chrony that runs is never restarted. <folder> holds
# the server's status/. <busy> 1: something runs here already, so a chrony that starts now never steps the clock. Never
# fails: a problem is one WARNING line.
put_clock() {
	local folder="$1" busy="$2" timer=saha-textile-clock-status.timer zone
	# Not a machine systemd runs (a container, a computer that is no server): its clock is its host's.
	[[ -d "$SYSTEMD_RUN" ]] || return 0
	if ! command -v chronyd >/dev/null 2>&1; then
		say "Installing chrony, which keeps this server's clock"
		[[ "$busy" == 0 ]] || say 'chrony corrects the clock a little at a time, never in one jump: something runs here'
		{ [[ "$busy" == 0 ]] || clock_without_steps; } && install_chrony ||
			warn "chrony could not be installed, so nothing keeps this server's clock: run apt-get install chrony over SSH."
	fi
	if command -v chronyd >/dev/null 2>&1; then
		# A running chrony reads it at its next start.
		put_text 0644 "$CLOCK_CONF" clock_conf || warn "chrony's settings could not be written: $CLOCK_CONF."
		if ! systemctl is-active --quiet chrony 2>/dev/null; then
			say 'Starting chrony, which was not running'
			{ [[ "$busy" == 0 ]] || clock_without_steps; } && systemctl enable --now chrony >/dev/null 2>&1 ||
				warn 'chrony does not start: read systemctl status chrony over SSH.'
		elif ! systemctl is-enabled --quiet chrony 2>/dev/null; then
			systemctl enable chrony >/dev/null 2>&1 || warn 'chrony would not start with the server: run systemctl enable chrony over SSH.'
		fi
	fi
	if ! cmp -s <(clock_script) "$CLOCK_SCRIPT" ||
		! cmp -s <(clock_service "$folder") "$CLOCK_UNITS/saha-textile-clock-status.service" ||
		! cmp -s <(clock_timer) "$CLOCK_UNITS/$timer" ||
		! systemctl is-enabled --quiet "$timer" 2>/dev/null || ! systemctl is-active --quiet "$timer" 2>/dev/null; then
		{ put_text 0755 "$CLOCK_SCRIPT" clock_script &&
			put_text 0644 "$CLOCK_UNITS/saha-textile-clock-status.service" clock_service "$folder" &&
			put_text 0644 "$CLOCK_UNITS/$timer" clock_timer &&
			systemctl daemon-reload >/dev/null 2>&1 && systemctl enable "$timer" >/dev/null 2>&1 &&
			systemctl restart "$timer" >/dev/null 2>&1 && say "The clock's report for the Release Console brought up to date"; } ||
			warn "The clock's report for the Release Console could not be installed: read systemctl status $timer over SSH."
	fi
	zone="$(timedatectl show --property=Timezone --value 2>/dev/null)" || zone=''
	case "$zone" in
	'' | UTC | Etc/UTC) ;;
	*) warn "This server's time zone is not UTC: run timedatectl set-timezone Etc/UTC over SSH. The apps do not read it; the server's own logs do." ;;
	esac
	return 0
}

# What chrony says now: `silent` (it does not answer), `unsynced` (no time server has answered it; its offset then reads
# 0 and says nothing), or the offset in whole milliseconds, signed as chrony signs it (positive when the clock is slow).
clock_reading() {
	{ chronyc -c tracking 2>/dev/null || true; } | awk -F, '
		NF >= 14 {
			said = 1
			if ($14 == "Not synchronised" || $3 < 1 || $3 > 15) print "unsynced"
			else printf "%.0f\n", $5 * 1000
		}
		END { if (!said) print "silent" }'
}

# What chrony says once its clock is within <limit> milliseconds, or whatever it says after <seconds>.
clock_within() {
	local limit="$1" deadline=$((SECONDS + $2)) reading=silent
	while command -v chronyc >/dev/null 2>&1; do
		reading="$(clock_reading)"
		case "$reading" in
		silent | unsynced) ;;
		*) if ((${reading#-} <= limit)); then break; fi ;;
		esac
		((SECONDS < deadline)) || break
		sleep 2
	done
	printf '%s' "$reading"
}

# What is wrong with a <reading>, in words; nothing when the clock is right.
clock_trouble() {
	local way=slow
	case "$1" in
	silent) printf '%s' "chrony does not answer, so nothing is known to keep this server's clock: read systemctl status chrony over SSH" ;;
	unsynced) printf '%s' "chrony has no answer from its time servers, so nothing corrects this server's clock: read chronyc sources over SSH (it needs UDP 123 and TCP 4460 outwards)" ;;
	*)
		[[ "$1" != -* ]] || way=fast
		((${1#-} <= CLOCK_WARN_MS)) ||
			printf "this server's clock is %s ms %s; chrony corrects it a little at a time, at most 5 seconds each minute" "${1#-}" "$way"
		;;
	esac
}
# ---- end of the server's clock --------------------------------------------------------------------------------

# This server's clock, once the console runs: put right where it lacks something, and said when it is off. The console
# stays up whatever it finds: it is where the clock is seen.
tools_clock() {
	local trouble
	[[ -d "$SYSTEMD_RUN" ]] || return 0
	say "Checking this server's clock"
	put_clock "$ROOT" 1
	trouble="$(clock_trouble "$(clock_within "$CLOCK_WARN_MS" "${CLOCK_WAIT:-30}")")"
	if [[ -n "$trouble" ]]; then warn "The console runs, but $trouble."; else say 'The clock is right'; fi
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
# Before the agent, which reads the clock's report from this server's own status folder.
tools_clock
tools_agent "$agent_in/agent"
