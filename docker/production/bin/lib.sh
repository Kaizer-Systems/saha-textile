#!/usr/bin/env bash
# Shared by the deploy, rollback, backup and restore scripts.
#
# The repository is public, so GitHub Actions logs are readable by any signed-in user. Everything
# here prints step names and pass or fail only: never an address, a host, a key or container logs.
set -euo pipefail

SAHA_TEXTILE_ROOT="${SAHA_TEXTILE_ROOT:-/opt/saha-textile}"
export SAHA_TEXTILE_ROOT
COMPOSE_PROJECT="${COMPOSE_PROJECT:-saha-textile}"

say() { printf '%s\n' "$*"; }
die() {
	printf 'FAILED: %s\n' "$*" >&2
	exit 1
}

CHANGE_LOCK="$SAHA_TEXTILE_ROOT/change.flock"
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

# Runs Compose for one release folder, with that release's image digests and hostnames.
compose_for() {
	local release="$1"
	shift
	docker compose --project-name "$COMPOSE_PROJECT" --project-directory "$release" \
		--env-file "$release/release.env" --file "$release/compose.yaml" "$@"
}

# Reads one value from a release.env without running it as shell.
release_value() {
	sed -n "s/^$2=//p" "$1/release.env" | tail -n 1
}

# The machine against the size its layout plans it at. A layout fits every part's memory to the size it names for the
# server (SERVER_SIZE and SERVER_MEMORY_MB in release.env, scripts/deploy/layout/split.mjs), never to the machine: a
# server made smaller than that and not resized yet would take the larger arrangement, start, and then swap or lose
# its parts under load. So a deploy stops here, before anything starts or changes, and says both ways out. A machine
# reports a little less than its plan's name (the kernel keeps its own share): nine tenths of the plan counts as the
# plan. A release with no planned size has nothing to compare.
# Read in place of /proc by the tests (bin/scale.sh reads the same folder).
PROC_ROOT="${PROC_ROOT:-/proc}"
check_server_size() {
	local release="$1" planned size have
	planned="$(release_value "$release" SERVER_MEMORY_MB)"
	[[ "$planned" =~ ^[0-9]+$ ]] || return 0
	size="$(release_value "$release" SERVER_SIZE)"
	have="$(sed -n 's/^MemTotal:[[:space:]]*\([0-9][0-9]*\) kB$/\1/p' "$PROC_ROOT/meminfo" 2>/dev/null | head -n 1)" || true
	[[ -n "$have" ]] || die "This server's memory could not be read ($PROC_ROOT/meminfo), so it cannot be held to its layout's size ($size)."
	have=$((have / 1024))
	((have * 10 >= planned * 9)) && return 0
	die "This server has $have MB of memory and its layout plans it at $size ($planned MB), so its parts' memory would not fit. Resize the server to $size before deploying (pnpm server:plan -- $(release_value "$release" DEPLOY_ENV) lists the step), or give the environment a layout that names this server's real size."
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

# The clock before a release starts anything here (deploy.sh, and the stage wave of a layout): what the server lacks is
# put in place, a new server waits for its first time from a time server, and a clock too far off stops the release.
# Too far is 5 seconds, the most our own servers allow each other: past it one no longer takes another's word (the
# scaler's state, the health watchers' reports; SCALER_CLOCK_AHEAD_MS, which a test keeps in step).
CLOCK_STOP_MS=5000
# How long, in seconds, for that first time: on a new server, where nobody waits for the shop yet, and on a running one,
# where chrony may only just have been started.
CLOCK_FIRST_WAIT="${CLOCK_FIRST_WAIT:-180}"
CLOCK_WAIT="${CLOCK_WAIT:-30}"
check_clock() {
	local release="$1" busy=0 reading trouble
	[[ "$(release_value "$release" DEPLOY_ENV)" != local && -d "$SYSTEMD_RUN" ]] || return 0
	say "Checking this server's clock"
	if [[ -L "$SAHA_TEXTILE_ROOT/current" ]] ||
		[[ -n "$(docker ps --quiet --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" 2>/dev/null)" ]]; then
		busy=1
	fi
	put_clock "$SAHA_TEXTILE_ROOT" "$busy"
	reading="$(clock_within "$CLOCK_STOP_MS" "$((busy == 1 ? CLOCK_WAIT : CLOCK_FIRST_WAIT))")"
	trouble="$(clock_trouble "$reading")"
	case "$reading" in
	silent | unsynced)
		[[ "$busy" == 1 ]] ||
			die "This server's clock was never set: $trouble. Nothing was started: the database's first start waits for a right clock. Deploy again once chronyc tracking shows a stratum of 1 to 15."
		;;
	*)
		((${reading#-} <= CLOCK_STOP_MS)) ||
			die "The release was not started, because $trouble. Past $((CLOCK_STOP_MS / 1000)) seconds the servers stop taking each other's word, and orders would carry wrong times. Deploy again once chronyc tracking shows less. When that takes too long, stop the apps, run chronyc makestep over SSH, and deploy again."
		;;
	esac
	if [[ -n "$trouble" ]]; then warn "The release goes ahead, but $trouble."; else say 'The clock is right'; fi
}

# Runs a command in one running copy of a service. Compose's own `exec` picks copy number 1, which
# a side-by-side swap has usually replaced.
exec_one() {
	local release="$1" service="$2" container
	shift 2
	container="$(compose_for "$release" ps --quiet "$service" | head -n 1)"
	[[ -n "$container" ]] || die "No running $service container."
	docker exec -i "$container" "$@"
}

ops() {
	local release="$1"
	shift
	compose_for "$release" --profile ops run --rm --no-deps -T ops "$@"
}

# ---- The edge's lists of copies (droplet brief R2-A) ---------------------------------------------
# Each public part's upstream in edge.conf.template reads its servers from snippets/upstreams/<service>.conf. In
# normal running the file names the service by its Docker name, so every copy Docker knows under it takes traffic and
# a copy that starts or stops joins or leaves within two seconds. While a deploy or a restart takes copies out of
# traffic, the file names each copy by its container's name, the leaving ones `down`, and the edge reloads gracefully:
# requests in flight finish, new ones go to the others. <service>-backup.conf is for other servers' copies (as
# `backup`), written by a later step; it starts empty. The edge mounts snippets/ as a folder, so it sees the files
# without a restart.
EDGE_UPSTREAMS="$SAHA_TEXTILE_ROOT/edge/snippets/upstreams"
# The same lists for the link (several servers only; its settings include them).
LINK_UPSTREAMS="$SAHA_TEXTILE_ROOT/link/upstreams"
# A copy that fails three times in 10 seconds is skipped for the next 10.
UPSTREAM_CHECKS='max_fails=3 fail_timeout=10s'
# The services the edge fronts, with the port each listens on.
EDGE_SERVICES='storefront:4200 api:4000 admin:8080'

# The port the edge reaches <service> on, or nothing for a service it does not front.
edge_port() {
	local entry
	for entry in $EDGE_SERVICES; do
		[[ "${entry%%:*}" == "$1" ]] && printf '%s' "${entry#*:}"
	done
	return 0
}

# ---- Copies held out of traffic (scaler design §3) -----------------------------------------------------------
# status/traffic.json, written only by bin/traffic.sh: each copy out of traffic by its container's name, with its
# service, who took it out (the scaler, or a person's login), why and since when. Every list of copies honours it, so a
# copy taken out stays out through a deploy's, a restart's or a scale's list until bin/traffic.sh puts it back. An
# entry whose container no longer exists is dropped.
TRAFFIC_STATUS="$SAHA_TEXTILE_ROOT/status/traffic.json"
# Each service's ready address inside its copy (the scaler checks the same over the private network).
READY_ROUTES='storefront:4200/health/ready api:4000/health/ready admin:8080/ worker:4001/health/ready'
# What the API's /health/ready must say for a release to go on, as a jq test. The API itself knows which parts it needs: a
# needed one that fails reads "down" (with 503), and one it works without reads "degraded" (search, and a provider that
# refused our last sign-in, such as PayPal).
READY_ENOUGH='[.dependencies[].status] | length > 0 and all(. == "up" or . == "degraded")'

# The names of <service>'s running copies, in number order.
running_copies() {
	docker ps --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
		--filter "label=com.docker.compose.service=$1" --format '{{.Names}}' | sort -V
}

# The copies held out, one per line: "<name> <service>" (and the file pruned of containers that are gone).
traffic_held() {
	[[ -s "$TRAFFIC_STATUS" ]] || return 0
	python3 - "$TRAFFIC_STATUS" "$(docker ps --all --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
		--format '{{.Names}}' | tr '\n' ' ')" <<'PYTHON'
import json, os, sys
path, existing = sys.argv[1], set(sys.argv[2].split())
try:
    with open(path) as old:
        status = json.load(old)
except (OSError, ValueError):
    status = {}
if not isinstance(status, dict):
    status = {}
held = status.get('copies') if isinstance(status.get('copies'), dict) else {}
kept = {name: entry for name, entry in held.items() if name in existing and isinstance(entry, dict)}
if kept != status.get('copies'):
    status['copies'] = kept
    with open(path + '.new', 'w') as new:
        json.dump(status, new, indent=2)
        new.write('\n')
    os.chmod(path + '.new', 0o644)
    os.replace(path + '.new', path)
for name in sorted(kept):
    print(name, kept[name].get('service', ''))
PYTHON
}

# Records <name> of <service> as out of traffic: by <who>, <kind> (failing: the scaler brings it back once healthy;
# held: only a person does), <why>.
traffic_record() {
	install -d -m 0755 "$(dirname "$TRAFFIC_STATUS")"
	python3 - "$TRAFFIC_STATUS" "$@" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" <<'PYTHON'
import json, os, sys
path, name, service, who, kind, why, since = sys.argv[1:]
try:
    with open(path) as old:
        status = json.load(old)
except (OSError, ValueError):
    status = {}
if not isinstance(status, dict):
    status = {}
if not isinstance(status.get('copies'), dict):
    status['copies'] = {}
status['copies'][name] = {'service': service, 'by': who, 'kind': kind, 'reason': why, 'since': since}
with open(path + '.new', 'w') as new:
    json.dump(status, new, indent=2)
    new.write('\n')
os.chmod(path + '.new', 0o644)
os.replace(path + '.new', path)
PYTHON
}

# Puts <name> back: its entry goes.
traffic_forget() {
	[[ -s "$TRAFFIC_STATUS" ]] || return 0
	python3 - "$TRAFFIC_STATUS" "$1" <<'PYTHON'
import json, os, sys
path, name = sys.argv[1:]
try:
    with open(path) as old:
        status = json.load(old)
except (OSError, ValueError):
    status = {}
if not isinstance(status, dict) or not isinstance(status.get('copies'), dict):
    status = {'copies': {}}
status['copies'].pop(name, None)
with open(path + '.new', 'w') as new:
    json.dump(status, new, indent=2)
    new.write('\n')
os.chmod(path + '.new', 0o644)
os.replace(path + '.new', path)
PYTHON
}

# True when <container> of <service> answers its ready address from inside.
copy_ready() {
	local entry route=''
	for entry in $READY_ROUTES; do
		[[ "${entry%%:*}" == "$2" ]] && route="${entry#*:}"
	done
	[[ -n "$route" ]] && docker exec "$1" wget -q -O /dev/null -T 2 "http://127.0.0.1:$route" >/dev/null 2>&1
}

# Writes <service>'s list: with no copy named, by the service's name; else one line per copy, `name` taking traffic,
# `name:down` taken out. A copy held out (status/traffic.json) is `down` whatever the caller says, and while any copy
# of the service is held the list names every running copy instead of the service. Replaced in one move, so the edge
# never reads half a file.
write_upstream() {
	local service="$1" port file copy name held
	shift
	port="$(edge_port "$service")"
	[[ -n "$port" ]] || return 0
	held=" $(traffic_held | awk -v service="$service" '$2 == service { print $1 }' | tr '\n' ' ')"
	if (($# == 0)) && [[ -n "${held// /}" ]]; then
		for name in $(running_copies "$service"); do set -- "$@" "$name"; done
	fi
	install -d -m 0755 "$EDGE_UPSTREAMS"
	file="$EDGE_UPSTREAMS/$service.conf"
	{
		printf '# The edge'"'"'s copies of %s, written by bin/lib.sh; a deploy writes it again.\n' "$service"
		(($# > 0)) || printf 'server %s:%s resolve %s;\n' "$service" "$port" "$UPSTREAM_CHECKS"
		for copy in "$@"; do
			name="${copy%:down}"
			if [[ "$copy" == *:down || "$held" == *" $name "* ]]; then
				printf 'server %s:%s resolve down;\n' "$name" "$port"
			else
				printf 'server %s:%s resolve %s;\n' "$name" "$port" "$UPSTREAM_CHECKS"
			fi
		done
	} >"$file.new"
	chmod 0644 "$file.new"
	# The link takes the same list for the other servers' connections to these copies (several servers only), so a
	# copy taken out of traffic, or stopping within its grace, gets none from them either.
	install -d -m 0755 "$LINK_UPSTREAMS"
	cp "$file.new" "$LINK_UPSTREAMS/$service.conf.new" && mv "$LINK_UPSTREAMS/$service.conf.new" "$LINK_UPSTREAMS/$service.conf"
	mv "$file.new" "$file"
	file="$EDGE_UPSTREAMS/$service-backup.conf"
	[[ -e "$file" ]] || { : >"$file" && chmod 0644 "$file"; }
}

# True when <release> runs an edge on this server and the edge fronts <service>.
fronted() {
	[[ -n "$(edge_port "$2")" && "$(release_services "$1")" == *" edge "* ]]
}

# A container's own name (saha-textile-api-3), which Docker's DNS answers to on the private network.
container_name() {
	docker inspect --format '{{.Name}}' "$1" | sed 's|^/||'
}

# Reloads the edge gracefully when it runs here and its live settings read the lists. Until the first release with
# them is live, the edge finds the copies its own way and there is nothing to reload. A refused reload keeps the
# list the edge has, so a swap goes on as before.
reload_edge() {
	local release="$1"
	# The link, when it runs and reads the lists too.
	if grep -qF 'upstreams/' "$SAHA_TEXTILE_ROOT/link/nginx.conf" 2>/dev/null &&
		[[ -n "$(compose_for "$release" ps --quiet link 2>/dev/null)" ]]; then
		compose_for "$release" exec -T link sh -c \
			'nginx -t -q -c /etc/nginx/link/nginx.conf && nginx -s reload -c /etc/nginx/link/nginx.conf' >/dev/null 2>&1 ||
			warn 'The link did not take its new list of copies; it keeps the one it has.'
	fi
	grep -qF 'snippets/upstreams/' "$SAHA_TEXTILE_ROOT/edge/templates/default.conf.template" 2>/dev/null || return 0
	[[ -n "$(compose_for "$release" ps --quiet edge 2>/dev/null)" ]] || return 0
	compose_for "$release" exec -T edge sh -c 'nginx -t -q && nginx -s reload' >/dev/null 2>&1 ||
		warn 'The edge did not take its new list of copies; it keeps the one it has.'
}

# Takes <leaving> (container ids, short or long) out of the edge's traffic for <service>, every other running copy
# kept in; nothing when the edge does not front it here, or when no other copy would be left to answer (a copy held
# out of traffic answers nothing).
take_out_of_traffic() {
	local release="$1" service="$2" leaving=' ' copy name names=() others=0 held
	fronted "$release" "$service" || return 0
	held=" $(traffic_held | awk '{ print $1 }' | tr '\n' ' ')"
	for copy in $3; do leaving+="$(container_name "$copy") "; done
	for copy in $(compose_for "$release" ps --quiet "$service"); do
		name="$(container_name "$copy")"
		if [[ "$leaving" == *" $name "* ]]; then
			names+=("$name:down")
		else
			names+=("$name")
			[[ "$held" == *" $name "* ]] || others=$((others + 1))
		fi
	done
	((others > 0)) || return 0
	write_upstream "$service" "${names[@]}"
	reload_edge "$release"
}

# Back to the list by name: every copy Docker knows takes traffic again.
back_in_traffic() {
	fronted "$1" "$2" || return 0
	write_upstream "$2"
	reload_edge "$1"
}

# ---- Side-by-side swaps -----------------------------------------------------------------------
# A deploy starts the new copies next to the old ones and waits until they are ready. The edge then stops sending new
# requests to the old copies, which stop gently within their own grace (each part's stop_grace_period): they finish
# what they hold first. No visitor sees a gap and no request is dropped. A new container that never gets ready is
# removed, and the old one keeps serving.

# Ready, not only alive: the API answers /health/ready (its database reachable, and not draining), and the shop its own
# /health/ready (it has drawn its first page and is not stopping; a full page queue never makes it unready). Other
# services are ready once their own health check passes.
ready_check() {
	case "$2" in
	api) docker exec "$1" wget -q -O /dev/null -T 5 http://127.0.0.1:4000/health/ready >/dev/null 2>&1 ;;
	storefront) docker exec "$1" wget -q -O /dev/null -T 5 http://127.0.0.1:4200/health/ready >/dev/null 2>&1 ;;
	*) return 0 ;;
	esac
}

# Waits for a container's health check (and for <service>'s readiness), or for it to be running when the image has
# none.
wait_ready() {
	local container="$1" service="${2:-}" deadline=$((SECONDS + ${HEALTH_TIMEOUT:-180})) state
	while :; do
		state="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$container" 2>/dev/null || echo gone)"
		case "$state" in
		healthy) ready_check "$container" "$service" && return 0 ;;
		# Only an image without a health check reports plain `running`; one with a check says `starting`.
		running) sleep 2 && return 0 ;;
		unhealthy | exited | dead | gone) return 1 ;;
		esac
		# Asked at least once, however short the time.
		((SECONDS < deadline)) || return 1
		sleep 1
	done
}

# ---- How many copies run (droplet brief SC4) ---------------------------------------------------------------
# A change of copies without a deploy (bin/scale.sh: a person through the Scale workflow, later the server's scaler) is
# recorded in status/scale.json. A deploy keeps that count, never fewer than the layout's own count for the part
# (layout/scaling.env, written by the deploy from the layout's copies), so a raised `copies:` reaches a running server
# and a scale made since the last deploy survives the next one.
SCALE_STATUS="$SAHA_TEXTILE_ROOT/status/scale.json"

# One setting of a release's layout/scaling.env, or nothing (a release from before it).
scaling_value() {
	[[ -f "$1/layout/scaling.env" ]] || return 0
	sed -n "s/^$2=//p" "$1/layout/scaling.env" | tail -n 1
}

# The count recorded for <service> by the last scale, or nothing.
scale_recorded() {
	[[ -s "$SCALE_STATUS" ]] || return 0
	python3 - "$SCALE_STATUS" "$1" <<'PYTHON' 2>/dev/null || true
import json, sys
try:
    copies = json.load(open(sys.argv[1])).get('services', {}).get(sys.argv[2], {}).get('copies')
except Exception:
    copies = None
if isinstance(copies, int) and 1 <= copies <= 4:
    print(copies)
PYTHON
}

# How many copies of <service> a deploy runs: the count recorded by the last scale, else the <running> count, and never
# fewer than the layout's own count. Nothing for a service no layout counts and that runs none (a first start).
swap_target() {
	local release="$1" service="$2" running="$3" target standing
	target="$(scale_recorded "$service")"
	target="${target:-$running}"
	standing="$(scaling_value "$release" "STANDING_$(printf '%s' "$service" | tr '[:lower:]' '[:upper:]')")"
	if [[ -n "$standing" ]] && ((standing > target)); then target="$standing"; fi
	((target > 0)) && printf '%s' "$target"
	return 0
}

# Works for any number of copies, the worker's too: the new copies run beside the old ones, then the old ones go. As
# many new copies start as swap_target says, so the count is the one recorded, or the layout's own when higher.
swap_in() {
	local release="$1" service="$2" old new count target container
	old="$(compose_for "$release" ps --quiet "$service")"
	count="$(printf '%s' "$old" | grep -c . || true)"
	target="$(swap_target "$release" "$service" "$count")"
	if [[ -z "$old" ]]; then
		compose_for "$release" up --detach --no-deps --wait --wait-timeout "${HEALTH_TIMEOUT:-180}" \
			${target:+--scale "$service=$target"} "$service" >/dev/null
		return
	fi
	compose_for "$release" up --detach --no-deps --no-recreate --scale "$service=$((count + target))" "$service" >/dev/null 2>&1
	new="$(compose_for "$release" ps --quiet "$service" | grep -v -x -F "$old" || true)"
	for container in $new; do
		if ! wait_ready "$container" "$service"; then
			for container in $new; do docker rm --force "$container" >/dev/null 2>&1; done
			return 1
		fi
	done
	[[ -n "$new" ]] || return 1
	take_out_of_traffic "$release" "$service" "$old"
	# Nginx asks Docker's DNS again every two seconds; give it time to send traffic to the new copies.
	sleep 3
	for container in $old; do
		# No --time: the container's own grace, from its stop_grace_period.
		docker stop "$container" >/dev/null
		docker rm "$container" >/dev/null
	done
	back_in_traffic "$release" "$service"
}

# The edge reads its config from a fixed folder, so a new release reloads it instead of restarting.
# Only a change of hostnames or ports, which live in the container's environment, recreates it.
# Every list of copies goes back to by name: whatever a deploy, restart or scaler left, the copies running now are the
# release's.
sync_edge() {
	local release="$1" edge="$SAHA_TEXTILE_ROOT/edge" fingerprint entry
	mkdir -p "$edge/templates" "$edge/snippets" "$edge/public" "$edge/fallback"
	for entry in $EDGE_SERVICES; do write_upstream "${entry%%:*}"; done
	# The other servers' copies of the public parts this server runs, as backup (R3-E d): used only when none of this
	# server's own copies can answer. Empty for a part on this server only.
	for entry in $EDGE_SERVICES; do : >"$EDGE_UPSTREAMS/${entry%%:*}-backup.conf"; done
	for entry in $(layout_value "$release" EDGE_BACKUPS); do
		printf 'server %s resolve backup %s;\n' "${entry#*:}" "$UPSTREAM_CHECKS" >"$EDGE_UPSTREAMS/${entry%%:*}-backup.conf"
	done
	# One more line per request that reached a copy, to the server's scaler (scaler design §2); none without a scaler.
	if [[ "$(release_services "$release")" == *" scaler "* ]]; then
		printf 'access_log syslog:server=%s:5514,tag=edge_upstream,nohostname edge_upstream if=$upstream_used;\n' \
			"$(release_value "$release" PRIVATE_SCALER_ADDRESS)" >"$edge/snippets/scaler-log.conf"
	else
		: >"$edge/snippets/scaler-log.conf"
	fi
	# The private health listener (several servers only): /ready/<part> through the part's own upstream, 404 else.
	if [[ -n "$(layout_value "$release" PRIVATE_IP)" ]]; then
		cat >"$edge/snippets/private-health.conf" <<'NGINX'
server {
	listen 8091;
	access_log off;
	proxy_http_version 1.1;
	proxy_set_header Connection "";
	proxy_connect_timeout 2s;
	proxy_read_timeout 5s;
	location = /ready/shop {
		proxy_pass http://storefront/health/ready;
	}
	location = /ready/api {
		proxy_pass http://api/health/ready;
	}
	location = /ready/admin {
		proxy_pass http://admin/;
	}
	location / {
		return 404;
	}
}
NGINX
	else
		: >"$edge/snippets/private-health.conf"
	fi
	cp "$release/nginx/edge.conf.template" "$edge/templates/default.conf.template"
	cp "$release"/nginx/proxy.conf "$release"/nginx/tls-*.conf "$release"/nginx/edge-*.conf "$edge/snippets/"
	cp "$release/public/storefront.config.json" "$edge/public/storefront.config.json"
	fingerprint="$(grep -E '^(EDGE_|STOREFRONT_HOST|ADMIN_HOST|API_HOST|CDN_HOST|SPACES_HOST|CCAVENUE_HOST|PAYMENT_RETURN_PATH|PRIVATE_)' "$release/release.env" | sort | cksum)"
	if [[ -n "$(compose_for "$release" ps --quiet edge)" && "$(cat "$edge/env.fingerprint" 2>/dev/null)" == "$fingerprint" ]]; then
		compose_for "$release" exec -T edge sh -c \
			'/docker-entrypoint.d/20-envsubst-on-templates.sh >/dev/null && nginx -t -q && nginx -s reload 2>/dev/null'
	else
		compose_for "$release" up --detach --no-deps --force-recreate edge >/dev/null
		printf '%s\n' "$fingerprint" >"$edge/env.fingerprint"
	fi
}

# The services a release's compose file runs on this server, one line: " api worker edge " (with spaces round
# each, so a test can look for " name "). A layout gives each server only its own parts (layouts/README.md).
release_services() {
	printf ' %s ' "$(compose_for "$1" config --services 2>/dev/null | tr '\n' ' ')"
}

# Every app container is replaced on every deploy, even with the same image, because Compose does
# not notice a changed secret file and a rotated secret must reach the running apps. Only the apps this
# release runs here: every one with a single server, this server's own with a layout. `no-edge` leaves the
# edge for its own wave (deploy-wave.sh).
swap_apps() {
	local release="$1" edge="${2:-edge}" service services
	services="$(release_services "$release")"
	# The worker too (droplet brief F-DRAIN): its new copy starts taking jobs before the old one stops, and the old
	# one finishes the jobs it holds within its grace instead of being cut off mid-way.
	for service in api storefront admin portal worker; do
		[[ "$services" == *" $service "* ]] || continue
		swap_in "$release" "$service" || return 1
	done
	# The console and the portal's program keep their own databases, so neither ever runs twice side by side; the
	# tunnels follow what they serve. The scaler holds a fixed address, so it is replaced, never doubled.
	for service in console console-tunnel portal-service portal-tunnel scaler; do
		[[ "$services" == *" $service "* ]] || continue
		compose_for "$release" up --detach --no-deps --force-recreate "$service" >/dev/null
	done
	if [[ "$edge" == edge && "$services" == *" edge "* ]]; then sync_edge "$release"; fi
}

# ---- Layouts: parts on several servers (Servers Anywhere brief A) --------------------------------------
# A layout's release carries layout/server.env (scripts/deploy/layout/split.mjs): this server's name, its
# parts and services, its private address when other servers reach it here, its data volume. A release
# without it is the one-server arrangement, which runs exactly as before.

# One value of layout/server.env, or nothing.
layout_value() {
	[[ -f "$1/layout/server.env" ]] || return 0
	sed -n "s/^$2=//p" "$1/layout/server.env" | tail -n 1
}

# The link (Nginx, TLS both ways) reads its files from the server's own folder, like the edge, so a new
# release replaces them and reloads it. A release with no link/ has nothing to do here.
sync_link() {
	local release="$1" link="$SAHA_TEXTILE_ROOT/link" name
	[[ -f "$release/link/nginx.conf" ]] || return 0
	install -d -m 0755 "$link"
	install -d -m 0700 "$link/certs"
	install -m 0644 "$release/link/nginx.conf" "$link/nginx.conf"
	for name in ca.pem link.pem; do install -m 0644 "$release/link/certs/$name" "$link/certs/$name"; done
	install -m 0600 "$release/link/certs/link.key" "$link/certs/link.key"
	# The lists of copies the link's settings include, by the part's name until a change writes them (write_upstream).
	for name in $EDGE_SERVICES; do
		[[ -f "$LINK_UPSTREAMS/${name%%:*}.conf" ]] || write_upstream "${name%%:*}"
	done
	compose_for "$release" up --detach --no-deps link >/dev/null
	compose_for "$release" exec -T link sh -c \
		'nginx -t -q -c /etc/nginx/link/nginx.conf && nginx -s reload -c /etc/nginx/link/nginx.conf 2>/dev/null'
	say 'Link up to date'
}

# Stops what <leaving> ran here that <target> does not: a part that moved to another server, or every part of
# a server that left the layout. Data services are stopped, never removed, so their data and container stay
# for move-part.sh's undo; everything else is removed.
retire_extra() {
	local leaving="$1" target="$2" keep service containers
	keep="$(release_services "$target")"
	for service in $(compose_for "$leaving" config --services 2>/dev/null); do
		[[ "$keep" == *" $service "* ]] && continue
		containers="$(compose_for "$leaving" ps --all --quiet "$service")"
		[[ -n "$containers" ]] || continue
		# shellcheck disable=SC2086 # one container id per word; each stops within its own grace
		docker stop $containers >/dev/null
		case "$service" in
		mongo | redis | meilisearch) ;;
		# shellcheck disable=SC2086
		*) docker rm $containers >/dev/null ;;
		esac
		say "Stopped $service: this server no longer runs it"
	done
}

# The API's search key on a search server: made from its fixed id (SEARCH_KEY_UID, in layout/server.env with several
# servers, in release.env with one), so its value is the one the deploy worked out for the API servers (split.mjs),
# every search copy with the same master key accepts it, and this server sends nothing back. Nothing for a release
# that names no id (one made before it).
search_key_uid() {
	local uid
	uid="$(layout_value "$1" SEARCH_KEY_UID)"
	[[ -n "$uid" ]] || uid="$(release_value "$1" SEARCH_KEY_UID)"
	printf '%s' "$uid"
}

ensure_layout_search_key() {
	local release="$1" uid
	uid="$(search_key_uid "$release")"
	[[ -n "$uid" ]] || return 0
	say 'Making sure the API search key is there'
	compose_for "$release" exec -T -e KEY_UID="$uid" meilisearch sh -c '
		master="$(sed -n "s/^master_key *= *\"\(.*\)\"/\1/p" /run/secrets/meilisearch.toml)"
		keys="http://127.0.0.1:${SEARCH_PORT:-7700}/keys"
		# The master key goes to curl on standard input, never on its command line.
		signed() { printf "header = \"Authorization: Bearer %s\"\n" "$master" | curl --config - "$@"; }
		code="$(signed -s -o /dev/null -w "%{http_code}" "$keys/$KEY_UID")"
		[ "$code" = 200 ] && exit 0
		signed -fsS -o /dev/null -X POST -H "Content-Type: application/json" \
			--data "{\"uid\":\"$KEY_UID\",\"name\":\"Saha Textile API\",\"actions\":[\"*\"],\"indexes\":[\"*\"],\"expiresAt\":null}" \
			"$keys"'
}

# ---- The data services' own secrets ---------------------------------------------------------
# MongoDB, Redis and Meilisearch outlive every release and read these files from the server's own
# folder (compose.yaml). A release may change them only when it was started with rotation; each
# change is made on the running service, so nothing restarts unless a new keyfile is to be used now.

DATA_SECRET_FILES='mongo-keyfile mongo-root-username mongo-root-password mongo-app-password mongo-monitor-password redis-password meilisearch.toml'
DATA_SECRETS="$SAHA_TEXTILE_ROOT/data-secrets"
# The order changes are made in: the administrator first, because every later step logs in with it.
ROTATION_ORDER='mongo-root-password mongo-app-password mongo-monitor-password redis-password redis-sentinel-password meilisearch.toml mongo-keyfile'

# ---- Who may read each secret file ----------------------------------------------------------------
# Compose mounts a secret as the file itself (outside swarm its uid and mode settings do nothing), and the scaler its
# settings file the same way, so the container meets the host's owner and mode. Each file belongs to the user its
# container runs as and is readable by that user alone (0400): the API's settings to the node image's user (the API and
# the worker run as it), the scaler's settings (env/scaler.env) to the scaler's user, the database's files to MongoDB's
# user (its image reads MONGO_INITDB_ROOT_*_FILE after dropping to it), a tunnel's token to cloudflared's (it runs as
# distroless's nonroot user), and every other file to root (Redis, its Sentinels and search run as root; Docker itself
# reads the env files; env/rotation.env is for root alone). Root in a container still reads them all.
# secret-owners.test.mjs checks these users against the images.
NODE_UID=1000
MONGO_UID=999
TUNNEL_UID=65532

# The owner of the secret file <name>.
secret_owner() {
	case "$1" in
	api.env) printf '%s' "$NODE_UID" ;;
	scaler.env) printf '%s' "$SCALER_UID" ;;
	mongo-*) printf '%s' "$MONGO_UID" ;;
	*-tunnel-token) printf '%s' "$TUNNEL_UID" ;;
	*) printf '0' ;;
	esac
}

# Gives every file in each <folder> to its owner, readable by it alone: a release's secrets/ and env/ before any of
# its containers starts, and data-secrets/. A file rewritten in place later keeps both. Only root can give a file away,
# and a server's deploy always runs as root; the production proof runs as the Mac's own user, so it checks
# secret_owner against each running container's user instead (scripts/production-proof.sh).
own_secrets() {
	local folder file owner
	[[ "$(id -u)" == 0 ]] || return 0
	for folder in "$@"; do
		[[ -d "$folder" ]] || continue
		for file in "$folder"/*; do
			[[ -f "$file" ]] || continue
			owner="$(secret_owner "${file##*/}")"
			chown "$owner:$owner" "$file" && chmod 0400 "$file" || die "${file##*/} could not be given to its reader."
		done
	done
}

# The names whose file in <release>/secrets differs from the server's copy (a missing copy is not a change).
data_secrets_changed() {
	local release="$1" name out=''
	for name in $DATA_SECRET_FILES; do
		[[ -e "$DATA_SECRETS/$name" ]] || continue
		cmp -s "$release/secrets/$name" "$DATA_SECRETS/$name" || out+=" $name"
	done
	printf '%s' "${out# }"
}

# Rewrites a server copy in place: each data service mounts its file as a single file and keeps its inode.
put_data_secret() {
	cat "$1" >"$DATA_SECRETS/$2"
}

# Sets the administrator's password to the server's copy, logging in with the one in <file>. Already
# set (a repeated step) is fine. The passwords pass through standard input and files, never a log.
change_root_password() {
	local release="$1" current="$2"
	{
		printf 'const current = Buffer.from("%s", "base64").toString("utf8").replace(/\\n+$/, "");\n' "$(base64 <"$current" | tr -d '\n')"
		cat <<'JS'
const read = (name) => require('fs').readFileSync(`/run/secrets/${name}`, 'utf8').replace(/\n+$/, '');
const admin = db.getSiblingDB('admin');
const user = read('mongo-root-username');
const target = read('mongo-root-password');
let done = false;
try {
	done = admin.auth(user, target).ok === 1;
} catch (error) {
	done = false;
}
if (!done) {
	admin.auth(user, current);
	admin.changeUserPassword(user, target);
}
JS
	} | exec_one "$release" mongo sh -c "$MONGO_RUN" >/dev/null
}

# Sets Redis's password to the server's copy on the running server, logging in with the one in <file>.
# Clients already signed in stay signed in; the file is read again at the next start.
change_redis_password() {
	local release="$1" current="$2"
	exec_one "$release" redis sh -c '
		read -r current || [ -n "$current" ]
		target="$(cat /run/secrets/redis-password)"
		port="${REDIS_PORT:-6379}"
		REDISCLI_AUTH="$target" redis-cli -p "$port" --no-auth-warning ping 2>/dev/null | grep -q PONG && exit 0
		# A standby logs in to the main with the same password (masterauth), so both change together.
		printf "%s" "$target" | REDISCLI_AUTH="$current" redis-cli -p "$port" --no-auth-warning -x CONFIG SET masterauth >/dev/null &&
		printf "%s" "$target" | REDISCLI_AUTH="$current" redis-cli -p "$port" --no-auth-warning -x CONFIG SET requirepass | grep -q OK
	' <"$current"
}

# True when <release> runs Redis on this server: one may hold the third Sentinel, with the password's file, and no Redis.
redis_here() {
	[[ "$(release_services "$1")" == *' redis '* ]]
}

# This server's Sentinel signs in again to every Redis copy, with the password in the server's file. <when> `always`, or
# `if-down`: only when it holds a copy for down. A Sentinel keeps the links it has when a password changes, so it goes on
# watching; but one it opens with another password than the copy has then is refused for as long as it stays open, and
# that copy is neither a standby nor a main to it. So it signs in once every copy has the new password (deploy-wave.sh
# live), and looks again every ten minutes (reboot-check.sh). Setting the password makes it open every link anew.
sentinel_signs_in() {
	local release="$1" when="$2"
	[[ -n "$(layout_value "$release" SENTINEL_PORT)" ]] || return 0
	exec_one "$release" redis-sentinel sh -c '
		REDISCLI_AUTH="$(cat /run/secrets/redis-sentinel-password)"
		export REDISCLI_AUTH
		ask() { redis-cli -p "$SENTINEL_PORT" --no-auth-warning "$@"; }
		if [ "$1" = if-down ]; then
			seen="$(ask SENTINEL MASTER saha-textile && ask SENTINEL REPLICAS saha-textile)" || exit 1
			printf "%s\n" "$seen" | tr "," "\n" | grep -qx s_down || exit 0
		fi
		printf "%s" "$(cat /run/secrets/sentinel-redis-password)" | ask -x SENTINEL SET saha-textile auth-pass | grep -qx OK
	' sh "$when"
}

# Restarts one data service and waits until it is healthy again.
restart_data_service() {
	local release="$1" service="$2" container
	container="$(compose_for "$release" ps --quiet "$service" | head -n 1)"
	[[ -n "$container" ]] || return 1
	docker restart "$container" >/dev/null
	wait_ready "$container"
}

# Makes the running data services use <release>'s files for <names>, keeping the server's old copies
# in <before> (private) so a failure can put them back. <restart> 1 restarts MongoDB for a new keyfile;
# otherwise the keyfile is used from MongoDB's next start (a single member checks it against no one). A database of
# several members always changes its keyfile in two rolling restarts: both keys first, then the new one alone.
rotate_data_secrets() {
	local release="$1" before="$2" restart="$3" names=" $4 " name
	install -d -m 0700 "$before"
	for name in $ROTATION_ORDER; do
		[[ "$names" == *" $name "* ]] || continue
		cp -p "$DATA_SECRETS/$name" "$before/$name"
		put_data_secret "$release/secrets/$name" "$name"
		case "$name" in
		mongo-root-password) change_root_password "$release" "$before/$name" || {
			say 'The database administrator password could not be changed.'
			return 1
		} ;;
		redis-password) if redis_here "$release" && ! change_redis_password "$release" "$before/$name"; then
			say 'The Redis password could not be changed.'
			return 1
		fi ;;
		redis-sentinel-password) restart_data_service "$release" redis-sentinel || {
			say "Redis's Sentinel did not come back with its new password."
			return 1
		} ;;
		meilisearch.toml) restart_data_service "$release" meilisearch || {
			say 'Search did not come back with its new key.'
			return 1
		} ;;
		mongo-keyfile) if in_member_set "$release"; then
			# Both keys until every member has restarted with them (this wave's last member, then the live step).
			two_key_keyfile "$before/$name" "$release/secrets/$name" >"$DATA_SECRETS/$name"
			touch "$release/.keyfile-two"
		elif [[ "$restart" == 1 ]]; then
			restart_data_service "$release" mongo || {
				say 'The database did not come back with its new keyfile.'
				return 1
			}
		fi ;;
		esac
		# The app and monitor passwords are set by ensure_database, which runs next.
		say "data-secrets/$name changed"
	done
}

# Puts back every server copy rotate_data_secrets changed, and the running services with them.
# It tries every step even when one fails, then says which needs a hand over SSH.
restore_data_secrets() {
	local release="$1" before="$2" name failed=''
	[[ -d "$before" ]] || return 0
	for name in $ROTATION_ORDER; do
		[[ -e "$before/$name" ]] || continue
		put_data_secret "$before/$name" "$name"
		case "$name" in
		mongo-root-password) (change_root_password "$release" "$release/secrets/$name") || failed+=" $name" ;;
		redis-password) (! redis_here "$release" || change_redis_password "$release" "$release/secrets/$name") || failed+=" $name" ;;
		redis-sentinel-password) (restart_data_service "$release" redis-sentinel) || failed+=" $name" ;;
		meilisearch.toml) (restart_data_service "$release" meilisearch) || failed+=" $name" ;;
		esac
		say "data-secrets/$name put back"
	done
	if [[ -e "$before/mongo-app-password" || -e "$before/mongo-monitor-password" ]]; then
		(ensure_database "$release") || failed+=' mongo-app-password'
	fi
	rm -rf "$before"
	[[ -z "$failed" ]] || say "FAILED to put back:$failed. Use SSH."
}

# ---- The database's members (F-MONGO-SET; owner pick R3-C a) ---------------------------------------------
# bin/mongo-members.js does the work in mongosh; these pass it its settings from the release's layout/server.env.
# A database of one member is named mongo:27017 on a single server. In a layout each member carries its server's own
# name and its port (MONGO_MEMBER_HOST, <server>.mongo.<environment>.internal:<27017 + its place among the members>),
# which its container answers to and the other servers reach through the link. MONGO_MEMBERS lists every member in
# the layout's order (empty for one member) and MONGO_NEVER_LEADS those that never become the primary.

# The members of a database of several members, one per line; nothing for one member.
database_members() {
	layout_value "$1" MONGO_MEMBERS | tr ',' '\n' | sed '/^$/d'
}

# True when <release> runs a member of a database of several members.
in_member_set() {
	[[ "$(database_members "$1" | sed -n '2p')" != '' ]]
}

# True when this server's member is the last the layout lists: its wave adds the last member and removes the ones
# the layout dropped, and it restarts every member for a new keyfile once each holds it.
last_member() {
	[[ "$(database_members "$1" | tail -n 1)" == "$(layout_value "$1" MONGO_MEMBER_HOST)" ]]
}

# mongosh as the database's administrator. A command line can be read by anyone who can list the processes, so no
# password is ever on one: the script goes in on standard input, to a file only this run reads, and signs itself in
# with the login read from the container's own secret files.
MONGO_RUN='umask 077
folder="$(mktemp -d)" || exit 1
cat >"$folder/run.js"
mongosh --quiet --port "${MONGO_PORT:-27017}" admin "$folder/run.js"
status=$?
rm -rf "$folder"
exit $status'
MONGO_LOGIN='{
	const secret = (name) => require("fs").readFileSync(`/run/secrets/${name}`, "utf8").replace(/\n+$/, "");
	db.getSiblingDB("admin").auth(secret("mongo-root-username"), secret("mongo-root-password"));
}'
# Runs the script on standard input so, in <release>'s own database container; any more words are Compose's (-e
# NAME=value). Its errors name members and steps only; a caller that wants its output off the log drops it.
mongo_js() {
	local release="$1"
	shift
	{
		printf '%s\n' "$MONGO_LOGIN"
		cat
	} | compose_for "$release" exec -T "$@" mongo sh -c "$MONGO_RUN"
}

# Safe to repeat. Starts the replica set once (on the layout's first member only), adds this server's member to it
# and waits until it has copied the data, sets the members' priorities, removes members the layout dropped (from the
# last member's wave), then sets the app user's password from the server's copy and the Release Console's read-only
# monitor login when its password is set (Release Path brief Q9): server figures, index use and the slow-query log;
# it can read no shop data and write nothing. A one-member set whose name differs (a move, or a first layout) is
# renamed, by force when the member cannot find itself under its old name.
ensure_database() {
	local release="$1" database user settings="$1/secrets/api.env" member
	say 'Preparing the database'
	[[ -f "$settings" ]] || settings="$release/secrets/data.env"
	database="$(sed -n 's/^MONGODB_DB_NAME=//p' "$settings")"
	user="$(sed -n 's/^MONGODB_USERNAME=//p' "$settings")"
	member="$(layout_value "$release" MONGO_MEMBER_HOST)"
	mongo_js "$release" -e MODE=prepare -e APP_DATABASE="$database" -e APP_USER="$user" \
		-e MEMBER="${member:-mongo:27017}" -e MEMBERS="$(layout_value "$release" MONGO_MEMBERS)" \
		-e NEVER_LEADS="$(layout_value "$release" MONGO_NEVER_LEADS)" <"$release/bin/mongo-members.js" >/dev/null
}

# Restarts every member of the database once, one at a time, for a new keyfile: secondaries first, then the primary
# steps down and restarts. From a one-off container of the database's image (no database of its own, the same
# secrets), so restarting this server's own member never stops it; each member comes back by itself.
roll_database() {
	local release="$1"
	say 'Restarting the database members one at a time for the keyfile'
	compose_for "$release" run --rm --no-deps -T --entrypoint sh -e MODE=roll \
		-e MEMBER="$(layout_value "$release" MONGO_MEMBER_HOST)" -e MEMBERS="$(layout_value "$release" MONGO_MEMBERS)" \
		mongo -c 'umask 077
cat >/tmp/members.js
mongosh --quiet --nodb /tmp/members.js >/dev/null' <"$release/bin/mongo-members.js"
}

# The keyfile a database of several members uses while its key changes: the old key and the new one (MongoDB accepts
# either and tries both), so members restarted with it still reach members that have not been (MongoDB's own
# procedure for rotating a replica set's keyfile). <old> and <new> are single-key files.
two_key_keyfile() {
	printf -- "- '%s'\n- '%s'\n" "$(tr -d '[:space:]' <"$1")" "$(tr -d '[:space:]' <"$2")"
}

# ---- The server's scaler (scaler design §1, §2) -----------------------------------------------------------
# Its folder: host/ (root writes, the scaler reads: layout.json, the live release's layout/scaling.json), requests/ and
# out/ (the scaler writes as its own user, root and the agent read). The host helper is a systemd unit whose script is
# the live release's own bin/scaler-host.sh; first-boot.yaml installs it, and a server made before it gets it here.
SCALER_ROOT="$SAHA_TEXTILE_ROOT/scaler"
# The scaler runs as the node image's own user.
SCALER_UID=1000
SCALER_HOST_UNIT="${SCALER_HOST_UNIT:-/etc/systemd/system/saha-textile-scaler-host.service}"

# The unit's text, as first-boot.yaml writes it (a test keeps the two in step).
scaler_host_unit() {
	cat <<'UNIT'
[Unit]
Description=Saha Textile scaler host helper
After=docker.service
Requires=docker.service
[Service]
ExecStart=/bin/bash /opt/saha-textile/current/bin/scaler-host.sh
Restart=always
RestartSec=30
[Install]
WantedBy=multi-user.target
UNIT
}

# The scaler follows <release>, once it is live: its rules, and the host helper started again on the release's own
# script. Its settings file was given to its user before it started (own_secrets, in deploy.sh and the stage wave).
# Never fails a deploy: a problem is one WARNING line.
sync_scaler() {
	local release="$1"
	[[ "$(release_value "$release" DEPLOY_ENV)" != local ]] || return 0
	# status/ too: the scaler reads who is out and the last scale there (read only).
	mkdir -p "$SCALER_ROOT/host" "$SCALER_ROOT/requests" "$SCALER_ROOT/out" "$SAHA_TEXTILE_ROOT/status"
	chmod 0755 "$SCALER_ROOT" "$SCALER_ROOT/host" "$SCALER_ROOT/requests" "$SCALER_ROOT/out"
	chown "$SCALER_UID:$SCALER_UID" "$SCALER_ROOT/requests" "$SCALER_ROOT/out" 2>/dev/null ||
		warn 'The scaler cannot write its requests: give scaler/requests and scaler/out to its user over SSH.'
	if [[ -f "$release/layout/scaling.json" ]]; then
		install -m 0644 "$release/layout/scaling.json" "$SCALER_ROOT/host/layout.json.new" &&
			mv "$SCALER_ROOT/host/layout.json.new" "$SCALER_ROOT/host/layout.json"
	else
		rm -f "$SCALER_ROOT/host/layout.json"
	fi
	command -v systemctl >/dev/null 2>&1 || return 0
	if [[ -f "$release/bin/scaler-host.sh" ]] && ! cmp -s <(scaler_host_unit) "$SCALER_HOST_UNIT"; then
		scaler_host_unit >"$SCALER_HOST_UNIT" && systemctl daemon-reload && systemctl enable saha-textile-scaler-host.service >/dev/null 2>&1 ||
			warn 'The scaler host helper could not be installed: install it over SSH.'
	fi
	systemctl try-restart saha-textile-scaler-host.service >/dev/null 2>&1 || true
	[[ ! -f "$release/bin/scaler-host.sh" ]] || systemctl start saha-textile-scaler-host.service >/dev/null 2>&1 || true
	return 0
}

# ---- The reboot rule (F-REBOOT) ------------------------------------------------------------------------------
# The server's timer runs /usr/local/sbin/saha-textile-reboot-check every 10 minutes, which hands the decision to the
# live release's bin/reboot-check.sh (its slot from the layout, the database's other members healthy, a primary stepped
# down and the app copies stopped first). first-boot.yaml installs both; a server made before them gets them here (a
# test keeps the two in step).
REBOOT_CHECK="${REBOOT_CHECK:-/usr/local/sbin/saha-textile-reboot-check}"
REBOOT_TIMER="${REBOOT_TIMER:-/etc/systemd/system/saha-textile-reboot-check.timer}"

reboot_check_script() {
	cat <<'SCRIPT'
#!/bin/sh
# A reboot that has waited 7 days: the live release decides when (its bin/reboot-check.sh).
release="$(readlink -f /opt/saha-textile/current 2>/dev/null)"
if [ -n "$release" ] && [ -f "$release/bin/reboot-check.sh" ]; then
  exec bash "$release/bin/reboot-check.sh" "$release"
fi
flag=/var/run/reboot-required
[ -f "$flag" ] || exit 0
age=$(( $(date +%s) - $(stat -c %Y "$flag") ))
[ "$age" -ge 604800 ] && exec /sbin/shutdown -r now 'Saha Textile: a pending reboot waited 7 days'
exit 0
SCRIPT
}

reboot_check_timer() {
	cat <<'UNIT'
[Unit]
Description=Reboot check every 10 minutes (each server reboots in its own slot from 04:00 IST)
[Timer]
OnCalendar=*:0/10
Persistent=false
[Install]
WantedBy=timers.target
UNIT
}

# ---- After a start of the server -----------------------------------------------------------------------------
# Docker does not start a container again that was stopped by hand (`restart: unless-stopped`), and the app copies are
# stopped by hand before the server's own reboot, so each has its own grace. saha-textile-boot.service runs
# /usr/local/sbin/saha-textile-boot once after every start of the server, which hands over to the live release's
# bin/boot.sh: it brings back every part this server runs and checks it. first-boot.yaml installs both; a server made
# before them gets them here (a test keeps the two in step).
BOOT_SCRIPT="${BOOT_SCRIPT:-/usr/local/sbin/saha-textile-boot}"
BOOT_UNIT="${BOOT_UNIT:-/etc/systemd/system/saha-textile-boot.service}"

boot_script() {
	cat <<'SCRIPT'
#!/bin/sh
# After every start of the server the live release brings its parts back (its bin/boot.sh; the release before it has the
# script when the live one is older than it). Nothing before the first deploy.
for name in current previous; do
  release="$(readlink -f "/opt/saha-textile/$name" 2>/dev/null)"
  if [ -n "$release" ] && [ -f "$release/bin/boot.sh" ]; then
    exec bash "$release/bin/boot.sh"
  fi
done
exit 0
SCRIPT
}

boot_unit() {
	cat <<'UNIT'
[Unit]
Description=Bring back every part this server runs after a start, and check it
Wants=docker.service network-online.target
After=docker.service network-online.target
# A part that is not back is looked at again every 2 minutes, five times in an hour at most; then a person must look.
StartLimitIntervalSec=1h
StartLimitBurst=5
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/saha-textile-boot
Restart=on-failure
RestartSec=2min
[Install]
WantedBy=multi-user.target
UNIT
}

# True when the next start of this server brings its parts back: without the unit nothing may be stopped by hand before
# a reboot (bin/reboot-check.sh).
boots_by_itself() {
	[[ -x "$BOOT_SCRIPT" ]] && command -v systemctl >/dev/null 2>&1 &&
		systemctl is-enabled --quiet saha-textile-boot.service 2>/dev/null
}

# The unit is only enabled here, never started: it runs at the server's next start. A report that a part did not come
# back ends with the deploy or rollback that has just checked every part.
sync_boot() {
	rm -f "$SAHA_TEXTILE_ROOT/status/last-boot-failed"
	if ! cmp -s <(boot_script) "$BOOT_SCRIPT"; then
		{ boot_script >"$BOOT_SCRIPT.new" && chmod 0755 "$BOOT_SCRIPT.new" && mv "$BOOT_SCRIPT.new" "$BOOT_SCRIPT"; } ||
			warn 'What brings the parts back after a restart could not be brought up to date: install it over SSH.'
	fi
	command -v systemctl >/dev/null 2>&1 || return 0
	if ! cmp -s <(boot_unit) "$BOOT_UNIT" || ! systemctl is-enabled --quiet saha-textile-boot.service 2>/dev/null; then
		{ boot_unit >"$BOOT_UNIT" && systemctl daemon-reload >/dev/null 2>&1 &&
			systemctl enable saha-textile-boot.service >/dev/null 2>&1; } ||
			warn 'The unit that brings the parts back after a restart could not be enabled: enable it over SSH.'
	fi
	return 0
}

# ---- Backups and restores ------------------------------------------------------------------------------------
# While a restore runs, and after one that stopped half-way, this file is there: this server's apps stay stopped, and no
# deploy, restart, scale, backup or reboot happens here (bin/restore.sh writes it, and removes it when the data is whole).
RESTORING="$SAHA_TEXTILE_ROOT/restoring"

# Everything in the bucket's copies, one object a line: "<bytes> <daily|monthly>/<stamp>/<name>". Fails when the bucket
# cannot be read; a folder with nothing in it (`aws s3 ls` answers 1) is no failure.
list_copies() {
	ops "$1" sh -c '
		for prefix in daily monthly; do
			aws s3 ls "s3://$BACKUP_BUCKET/$prefix/" --recursive --endpoint-url "$BACKUP_ENDPOINT" || [ "$?" -eq 1 ] || exit 1
		done' | sed -nE 's#^[^ ]+ +[^ ]+ +([0-9]+) +(.*/)?((daily|monthly)/[^/]+/[^/]+)$#\1 \3#p'
}

# The whole copies in <listing> (list_copies) that hold <file>: "<daily|monthly>/<stamp>", oldest first. A copy is whole
# when bin/backup.sh wrote its `whole` mark, which it does last, once every step before it ended well.
whole_copies() {
	printf '%s\n' "$1" | awk -v file="$2" '
		NF == 2 {
			at = match($2, /\/[^\/]*$/)
			folder = substr($2, 1, at - 1)
			name = substr($2, at + 1)
			if (name == "whole") whole[folder] = 1
			if (name == file) holds[folder] = 1
		}
		END { for (folder in holds) if (folder in whole) print folder }' | sort -t / -k 2
}

# True while a release received in waves is being deployed here (marked within the last 6 hours, a deploy job's longest
# run; receive-release.sh writes and clears the mark).
deploying_now() {
	[[ -f "$SAHA_TEXTILE_ROOT/deploying" && -n "$(find "$SAHA_TEXTILE_ROOT/deploying" -mmin -360 2>/dev/null)" ]]
}

# The reboot rule and what follows a restart, for <release>, once it is live. Never fails a deploy: a problem is one
# WARNING line.
sync_reboot() {
	local release="$1"
	[[ "$(release_value "$release" DEPLOY_ENV)" != local && -f "$release/bin/reboot-check.sh" ]] || return 0
	[[ ! -f "$release/bin/boot.sh" ]] || sync_boot
	if ! cmp -s <(reboot_check_script) "$REBOOT_CHECK"; then
		{ reboot_check_script >"$REBOOT_CHECK.new" && chmod 0755 "$REBOOT_CHECK.new" && mv "$REBOOT_CHECK.new" "$REBOOT_CHECK"; } ||
			warn 'The reboot check could not be brought up to date: install it over SSH.'
	fi
	if ! cmp -s <(reboot_check_timer) "$REBOOT_TIMER"; then
		reboot_check_timer >"$REBOOT_TIMER" || warn 'The reboot timer could not be brought up to date: install it over SSH.'
		command -v systemctl >/dev/null 2>&1 || return 0
		systemctl daemon-reload >/dev/null 2>&1 && systemctl restart saha-textile-reboot-check.timer >/dev/null 2>&1 ||
			warn 'The reboot timer could not be restarted: restart it over SSH.'
	fi
	return 0
}

# ---- The Release Console's server agent ------------------------------------------------------
# Servers Anywhere brief D1, owner decision E2 A: a release carries agent/ (compose.yaml, the agent's Compose
# part as it is, and env/agent.env, which it mounts) and AGENT_IMAGE only when Infisical holds the server's
# /servers/<server>/AGENT_KEY (scripts/secrets/agent.mjs).
# Once a release is live (deploy.sh) or back (rollback.sh) the agent follows it: started or updated from its
# agent/, or, when it has none, an agent still running is stopped and removed (its key may have been
# revoked). Nothing here ever fails a deploy or a rollback: a problem is one WARNING line on standard error
# that names settings only, and the shop stays live. Never on this computer (DEPLOY_ENV=local).

# Beside the stack's own project: saha-textile → saha-textile-release-console-agent.
AGENT_PROJECT="${COMPOSE_PROJECT}-release-console-agent"
AGENT_SOCKET="${AGENT_SOCKET:-/var/run/docker.sock}"
# The six settings of agent/env/agent.env, each exactly once; the last two may be empty (no Access in front).
AGENT_SETTINGS='CONSOLE_URL AGENT_SERVER AGENT_ENVIRONMENT AGENT_KEY CF_ACCESS_CLIENT_ID CF_ACCESS_CLIENT_SECRET'

warn() { printf 'WARNING: %s\n' "$*" >&2; }

# Runs a command for at most AGENT_TIMEOUT seconds (300) where `timeout` exists, so a stuck pull never
# holds a finished deploy.
bounded() {
	if command -v timeout >/dev/null 2>&1; then timeout "${AGENT_TIMEOUT:-300}" "$@"; else "$@"; fi
}

agent_value() { sed -n "s/^$2=//p" "$1" | tail -n 1; }

# What is wrong with <release>/agent, in words that name settings only; nothing when it is usable.
agent_problem() {
	local release="$1" file="$1/agent/env/agent.env" deploy_env name
	deploy_env="$(release_value "$release" DEPLOY_ENV)"
	if [[ "$deploy_env" == local ]]; then
		printf 'an agent is for a server, not a release on this computer'
		return 0
	fi
	if [[ ! -f "$file" || ! -s "$file" ]]; then
		printf 'agent/env/agent.env is missing or empty'
		return 0
	fi
	if [[ -n "$(find "$file" -prune -perm -004)" ]]; then
		printf 'agent/env/agent.env may be read by everyone'
		return 0
	fi
	if [[ ! -s "$release/agent/compose.yaml" ]]; then
		printf 'agent/compose.yaml is missing or empty'
		return 0
	fi
	if [[ ! "$(release_value "$release" AGENT_IMAGE)" =~ @sha256:[0-9a-f]{64}$ ]]; then
		printf 'AGENT_IMAGE in release.env is not pinned by digest'
		return 0
	fi
	if grep -vqE "^(#.*|(${AGENT_SETTINGS// /|})=.*)?$" "$file"; then
		printf 'agent/env/agent.env holds a line that is not one of its six settings'
		return 0
	fi
	for name in $AGENT_SETTINGS; do
		if [[ "$(grep -c "^$name=" "$file")" != 1 ]]; then
			printf 'agent/env/agent.env must hold %s once' "$name"
			return 0
		fi
	done
	for name in CONSOLE_URL AGENT_SERVER AGENT_ENVIRONMENT AGENT_KEY; do
		if [[ -z "$(agent_value "$file" "$name")" ]]; then
			printf '%s has no value in agent/env/agent.env' "$name"
			return 0
		fi
	done
	if [[ "$(agent_value "$file" CONSOLE_URL)" != https://* ]]; then
		printf 'CONSOLE_URL in agent/env/agent.env must start with https://'
	elif [[ "$(agent_value "$file" AGENT_ENVIRONMENT)" != "$deploy_env" ]]; then
		printf 'AGENT_ENVIRONMENT in agent/env/agent.env must be DEPLOY_ENV from release.env'
	elif [[ ! "$(agent_value "$file" AGENT_SERVER)" =~ ^[a-z0-9][a-z0-9._-]{0,62}$ ]]; then
		printf 'AGENT_SERVER in agent/env/agent.env is not a server name the console takes'
	elif [[ -n "$(agent_value "$file" CF_ACCESS_CLIENT_ID)" && -z "$(agent_value "$file" CF_ACCESS_CLIENT_SECRET)" ]] ||
		[[ -z "$(agent_value "$file" CF_ACCESS_CLIENT_ID)" && -n "$(agent_value "$file" CF_ACCESS_CLIENT_SECRET)" ]]; then
		printf 'CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET in agent/env/agent.env go together'
	fi
}

# The release checks (deploy.sh, --check-only too): a release's agent folder, when it has one. A problem is
# a warning, never a refusal: the release goes ahead and the agent is left out.
check_agent() {
	local release="$1" problem
	[[ -e "$release/agent" ]] || return 0
	problem="$(agent_problem "$release")"
	if [[ -n "$problem" ]]; then
		warn "The server agent in this release cannot be started: $problem. The release goes ahead without it."
	else
		say 'Server agent: in this release'
	fi
}

# Stops and removes the agent's container, if one runs. Its empty disk-probe volume stays.
stop_agent() {
	local containers
	containers="$(docker ps --all --quiet --filter "label=com.docker.compose.project=$AGENT_PROJECT")" || return 1
	[[ -n "$containers" ]] || return 0
	# shellcheck disable=SC2086 # one container id per word
	docker rm --force $containers >/dev/null 2>&1 || return 1
	docker network rm "${AGENT_PROJECT}_default" >/dev/null 2>&1 || true
	say 'Server agent: none in this release, so the one running was stopped and removed'
}

# Starts or updates the agent from <release>/agent, its Compose part run from that folder (so it mounts
# env/agent.env there): its image by digest (from disk when it is there, so a rollback needs no registry
# sign-in), DOCKER_GID read from the socket. The agent runs as `node` in that group only, so its settings file
# becomes that group's to read (0640); the release folders (0700) keep everyone else out. Compose's own
# output stays off the log.
start_agent() {
	local release="$1" folder="$1/agent" gid image
	gid="$(stat -c %g "$AGENT_SOCKET" 2>/dev/null || stat -f %g "$AGENT_SOCKET" 2>/dev/null)" || return 1
	[[ "$gid" =~ ^[0-9]+$ ]] || return 1
	image="$(release_value "$release" AGENT_IMAGE)"
	chgrp "$gid" "$folder/env/agent.env" || return 1
	chmod 0640 "$folder/env/agent.env" || return 1
	if ! docker image inspect "$image" >/dev/null 2>&1; then
		bounded docker pull --quiet "$image" >/dev/null 2>&1 || return 1
	fi
	bounded env AGENT_IMAGE="$image" DOCKER_GID="$gid" docker compose \
		--project-name "$AGENT_PROJECT" --project-directory "$folder" --file "$folder/compose.yaml" \
		up --detach --no-build --pull never --remove-orphans --wait --wait-timeout 60 >/dev/null 2>&1
}

# The agent follows <release>, once it is live. Always answers 0.
sync_agent() {
	local release="$1" problem
	[[ "$(release_value "$release" DEPLOY_ENV)" != local ]] || return 0
	if [[ ! -e "$release/agent" ]]; then
		stop_agent || warn 'The server agent still running could not be stopped: stop it over SSH. The release is live all the same.'
		return 0
	fi
	problem="$(agent_problem "$release")"
	if [[ -n "$problem" ]]; then
		warn "The server agent was not started: $problem. The release is live all the same."
	elif start_agent "$release"; then
		say 'Server agent started or updated'
	else
		warn 'The server agent did not start: read its log over SSH. The release is live all the same.'
	fi
	return 0
}
