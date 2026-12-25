#!/usr/bin/env bash
# Brings back every part this server runs, after any start of the server, and checks it: bin/boot.sh
#   bin/boot.sh            brings the parts back, waits until each is healthy, and reports one that is not
#   bin/boot.sh --check    looks only, once: clears the report when every part is back (the server's ten-minute timer)
#   bin/boot.sh --after-restore    the same as the first, once a restore has put the data back (bin/restore.sh)
#
# saha-textile-boot.service runs it once after every start of the server (/usr/local/sbin/saha-textile-boot,
# first-boot.yaml and lib.sh's sync_boot), and again every two minutes, a few times, while a part is not back.
#
# Docker starts its containers again by itself after a start of the server, but not the ones somebody stopped by hand
# (`restart: unless-stopped`): the app copies the server's own nightly reboot stops first (bin/reboot-check.sh), and
# whatever a deploy, a restart, a scale or a person had stopped when the power went. So this makes the server what its
# live release says, whatever stopped it:
#
#   - it takes the environment's change lock and the server's own, as every change does, so it never works beside a
#     deploy, a restart, a scale or a scaler's request;
#   - what an interrupted deploy or rollback had changed goes back: the certificates and the data services' passwords
#     it had replaced, and its copies, once the live release's are ready;
#   - each app runs the count its last scale recorded, never fewer than the layout's (lib.sh, swap_target);
#   - the edge's lists name the running copies again; a copy held out of traffic stays out;
#   - what was stopped on purpose stays stopped: the old copy of a data part that moved (moves/<part>), the workers a
#     Redis move has paused, the apps while a restore has not finished (`restoring`), and every part of a server that
#     left the layout (.retired).
#
# While a release received in waves is being deployed here (`deploying`), its containers are the ones to keep: only a
# part with no copy running at all is started, and its next wave, or its undo, does the rest.
#
# A part that does not come back is written to status/last-boot-failed (when, and one line of why), which the server's
# agent sends to the Release Console, as it sends a failed backup. Prints part names and steps only.
#
# shellcheck source=env-lock.sh
source "$(dirname "${BASH_SOURCE[0]}")/env-lock.sh"

BIN="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CURRENT="$SAHA_TEXTILE_ROOT/current"
PREVIOUS="$SAHA_TEXTILE_ROOT/previous"
STATUS="$SAHA_TEXTILE_ROOT/status"
MOVES="$SAHA_TEXTILE_ROOT/moves"
# How long the data services, then the apps, may take to be healthy (a database that was cut off reads its journal).
BOOT_TIMEOUT="${BOOT_TIMEOUT:-600}"
# How long another change that runs on this server is waited for.
BOOT_LOCK_SECONDS="${BOOT_LOCK_SECONDS:-600}"
# Empty at every start of the server (/run is kept in memory): tells a first run from a later look.
BOOT_STARTED="${BOOT_STARTED:-/run/saha-textile-boot.started}"
APPS='api worker storefront admin portal'
CHECK_ONLY=0
AFTER='After a restart of this server'
case "${1:-}" in
--check) CHECK_ONLY=1 ;;
--after-restore) AFTER='After a restore on this server' ;;
esac

[[ -L "$CURRENT" ]] || exit 0

# A part's name as people know it.
part_name() {
	case "$1" in
	storefront) printf 'shop' ;;
	mongo) printf 'the database' ;;
	redis) printf 'Redis' ;;
	redis-sentinel) printf "Redis's Sentinel" ;;
	meilisearch) printf 'search' ;;
	*) printf '%s' "$1" ;;
	esac
}

# One report per failure: a later look that finds the same keeps the first one's time.
report() {
	local words
	words="$(printf '%s' "$1" | cut -c 1-200)"
	printf 'FAILED: %s\n' "$words" >&2
	[[ "$(cut -d ' ' -f 2- "$STATUS/last-boot-failed" 2>/dev/null)" != "$words" ]] || return 0
	install -d -m 0755 "$STATUS"
	printf '%s %s\n' "$(date -u +%Y-%m-%dT%H-%M-%SZ)" "$words" >"$STATUS/last-boot-failed.new"
	chmod 0644 "$STATUS/last-boot-failed.new"
	mv "$STATUS/last-boot-failed.new" "$STATUS/last-boot-failed"
}

# The live release and what it runs here, but the parts stopped on purpose.
read_release() {
	local service part
	RELEASE="$(readlink "$CURRENT")"
	SERVICES=''
	for service in $(release_services "$RELEASE"); do
		part="$service"
		[[ "$service" != meilisearch ]] || part=search
		# The data is not whole until the restore has finished, so nothing may read or write it.
		[[ ! -f "$RESTORING" || " $APPS " != *" $service "* ]] || continue
		case "$service" in
		mongo | redis | meilisearch)
			# The old copy of a part that moved to another server: kept stopped, never started from here.
			[[ ! -f "$MOVES/$part" ]] || continue
			;;
		worker)
			# Paused by a Redis move, which starts them again itself (bin/move-step.sh).
			[[ ! -f "$MOVES/workers" || -z "$(find "$MOVES/workers" -mmin -360)" ]] || continue
			;;
		esac
		SERVICES+=" $service"
	done
	SERVICES+=' '
	WAVES=0
	! deploying_now || WAVES=1
}
runs() { [[ "$SERVICES" == *" $1 "* ]]; }

# Every copy of <service> there is, stopped ones too, in number order: "<number> <id> <state> live|other", other being
# a copy of another release. One-off containers (a release step) are no copies.
copies_of() {
	local number id state folder whose
	docker ps --all --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
		--filter "label=com.docker.compose.service=$1" --filter 'label=com.docker.compose.oneoff=False' \
		--format '{{.Label "com.docker.compose.container-number"}} {{.ID}} {{.State}} {{.Label "com.docker.compose.project.working_dir"}}' |
		sort -n | while read -r number id state folder; do
		whose=other
		[[ ! "$folder" -ef "$RELEASE" ]] || whose=live
		printf '%s %s %s %s\n' "$number" "$id" "$state" "$whose"
	done
}

# How many copies of an app the live release runs: the recorded count, never fewer than the layout's own; the copies it
# has when neither names one.
copies_wanted() {
	local target
	target="$(swap_target "$RELEASE" "$1" 0)"
	[[ -n "$target" ]] || target="$(copies_of "$1" | grep -c ' live$' || true)"
	((target > 0)) || target=1
	printf '%s' "$target"
}

# The copies of <service> that run and are healthy now; of an app, the live release's own, but any while waves deploy.
healthy_copies() {
	local number id state whose count=0
	while read -r number id state whose; do
		[[ -n "$id" && "$state" == running ]] || continue
		[[ "$whose" == live || "$WAVES" == 1 || " $APPS " != *" $1 "* ]] || continue
		case "$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || true)" in
		healthy | running) ! ready_check "$id" "$1" || count=$((count + 1)) ;;
		esac
	done <<<"$(copies_of "$1")"
	printf '%s' "$count"
}

# Those of <services> that are not back, one per line.
not_back() {
	local service wanted
	for service in $1; do
		runs "$service" || continue
		wanted=1
		[[ "$WAVES" == 1 || " $APPS " != *" $service "* ]] || wanted="$(copies_wanted "$service")"
		(($(healthy_copies "$service") >= wanted)) || printf '%s\n' "$service"
	done
}

# Waits until <services> are all back, two looks in a row (a container that keeps falling over runs for a moment each
# time). Answers 1 with MISSING naming those that are not, after BOOT_TIMEOUT seconds.
wait_for() {
	local deadline=$((SECONDS + BOOT_TIMEOUT)) good=0
	while true; do
		MISSING="$(not_back "$1")"
		if [[ -z "$MISSING" ]]; then
			good=$((good + 1))
			((good < 2)) || return 0
		else
			good=0
			((SECONDS < deadline)) || return 1
		fi
		sleep 2
	done
}

# Starts the one container of each of <services> that is not running, as it is; one that is gone is made again.
start_parts() {
	local service
	for service in $1; do
		runs "$service" || continue
		compose_for "$RELEASE" up --detach --no-deps --no-recreate "$service" >/dev/null 2>&1 ||
			say "$(part_name "$service") did not start"
	done
}

# Starts an app's copies: those the live release has, up to its count, and new ones for those that are gone. A stopped
# copy that is not among them serves nothing and goes; one still running stays until the live ones are ready
# (drop_others).
start_app() {
	local service="$1" copies wanted number id state whose have=0 keep=0
	copies="$(copies_of "$service")"
	wanted="$(copies_wanted "$service")"
	if [[ "$WAVES" == 1 ]]; then
		[[ "$copies" != *' running '* ]] || return 0
		have="$(printf '%s' "$copies" | grep -c . || true)"
		compose_for "$RELEASE" up --detach --no-deps --no-recreate \
			--scale "$service=$((have > 0 ? have : wanted))" "$service" >/dev/null 2>&1 ||
			say "$(part_name "$service") did not start"
		return 0
	fi
	while read -r number id state whose; do
		[[ -n "$id" ]] || continue
		if [[ "$whose" == live ]] && ((have < wanted)); then
			have=$((have + 1))
		elif [[ "$state" == running || "$state" == restarting ]]; then
			keep=$((keep + 1))
		else
			docker rm "$id" >/dev/null 2>&1 || true
		fi
	done <<<"$copies"
	compose_for "$RELEASE" up --detach --no-deps --no-recreate --scale "$service=$((wanted + keep))" "$service" \
		>/dev/null 2>&1 || say "$(part_name "$service") did not start"
}

# Once an app's own copies are ready: the ones beyond its count, and another release's, leave the edge's traffic, stop
# within their grace and go; then every running copy takes traffic again, but one held out.
drop_others() {
	local service="$1" wanted number id state whose have=0 leaving='' name
	wanted="$(copies_wanted "$service")"
	while read -r number id state whose; do
		[[ -n "$id" ]] || continue
		if [[ "$whose" == live ]] && ((have < wanted)); then have=$((have + 1)); else leaving+=" $id"; fi
	done <<<"$(copies_of "$service")"
	if [[ -n "$leaving" ]]; then
		say "Removing $(part_name "$service") copies the live release does not have"
		take_out_of_traffic "$RELEASE" "$service" "$leaving"
		sleep 3
		for id in $leaving; do
			docker stop "$id" >/dev/null 2>&1 || true
			docker rm "$id" >/dev/null 2>&1 || true
		done
	fi
	back_in_traffic "$RELEASE" "$service"
	# A worker's hold lives in its process, so a held copy that started again is told once more.
	[[ "$service" == worker ]] || return 0
	for name in $(traffic_held | awk '$2 == "worker" { print $1 }'); do
		docker exec "$name" wget -q -O /dev/null -T 5 --post-data= http://127.0.0.1:4001/control/hold >/dev/null 2>&1 ||
			say "$name did not answer its hold"
	done
}

# What a deploy or a rollback that never finished had replaced goes back, from the copies it kept in its release folder
# until it was live: the certificates, and the data services' passwords (on the running services too), without which
# the live release's apps could not sign in. The copies of one that did go live are only cleared.
put_back_interrupted() {
	local folder release
	for folder in certs-before data-secrets-before data-secrets-rollback; do
		for release in "$SAHA_TEXTILE_ROOT"/releases/*; do
			[[ -d "$release/$folder" ]] || continue
			if [[ "$folder" == data-secrets-rollback ]]; then
				if [[ "$release" -ef "$RELEASE" && -L "$PREVIOUS" ]]; then
					say 'A rollback had not finished: putting the data services’ passwords back'
					(restore_data_secrets "$(readlink "$PREVIOUS")" "$release/$folder") || return 1
				fi
			elif [[ ! "$release" -ef "$RELEASE" ]]; then
				say "The deploy of $(basename "$release") had not finished: putting back what it had replaced"
				(
					# shellcheck source=deploy.sh
					source "$BIN/deploy.sh" "$release"
					restore_certs
					restore_data_secrets "$release" "$DATA_BEFORE"
				) || return 1
			fi
			rm -rf "${release:?}/$folder"
		done
	done
}

# Health through this server's own edge, as a deploy checks it, once the parts behind it are back.
edge_answers() {
	local deadline=$((SECONDS + BOOT_TIMEOUT))
	while true; do
		if [[ -f "$RELEASE/layout/server.env" ]]; then
			! bash "$BIN/deploy-wave.sh" check "$RELEASE" >/dev/null 2>&1 || return 0
		else
			! (
				# shellcheck source=deploy.sh
				source "$BIN/deploy.sh" "$RELEASE"
				check_running
			) >/dev/null 2>&1 || return 0
		fi
		((SECONDS < deadline)) || return 1
		sleep 5
	done
}

# Runs a step that stops at its first failure, and leaves its answer in CODE: Bash drops `set -e` inside a condition, so
# `step || …` would go on past it.
strictly() {
	set +e
	(
		set -e
		"$@"
	) >/dev/null
	CODE=$?
	set -e
}

# Every part of the live release that is not back, in words; nothing when all are.
words_of_missing() {
	local service words=''
	for service in $1; do words+="${words:+, }$(part_name "$service")"; done
	printf '%s' "$words"
}

if [[ "$CHECK_ONLY" == 1 ]]; then
	[[ -f "$STATUS/last-boot-failed" ]] || exit 0
	[[ ! -f "$RESTORING" ]] || exit 1
	read_release
	[[ -f "$RELEASE/.retired" || -z "$(not_back "$SERVICES")" ]] || exit 1
	rm -f "$STATUS/last-boot-failed"
	say 'Every part is back since the server started.'
	exit 0
fi

# A start of the server is a new story: what the one before it reported ends here.
if [[ "$AFTER" == *restart* && ! -e "$BOOT_STARTED" ]]; then
	rm -f "$STATUS/last-boot-failed"
	# A restore the server went down in had the shop's data here, decrypted.
	rm -rf "$SAHA_TEXTILE_ROOT/restore-work"
	: >"$BOOT_STARTED"
fi

deadline=$((SECONDS + BOOT_TIMEOUT))
until docker info >/dev/null 2>&1; do
	((SECONDS < deadline)) || {
		report "$AFTER Docker did not start, so none of its parts run."
		exit 1
	}
	sleep 2
done

on_exit() {
	if [[ "$HELD" == 1 ]]; then free_server; fi
	env_lock_release
}
HELD=0
trap on_exit EXIT
live="$(readlink "$CURRENT")"
# Another change may hold the environment on another server. A lock left by a run that ended with this server lapses by
# itself, so a little longer than that is waited; after it the parts come back all the same, under this server's own
# lock: they are only what this server already runs.
env_lock_take "$live" environment restart "$(env_lock_holder "$live" restart boot)" "$((ENV_LOCK_TTL + 30))" ||
	warn "Another change holds the environment: $ENV_LOCK_HELD. This server's parts come back under its own lock."
hold_server "$BOOT_LOCK_SECONDS" || {
	report "$AFTER another change held it for $((BOOT_LOCK_SECONDS / 60)) minutes, so its parts were not checked."
	exit 1
}
HELD=1

read_release
if [[ -f "$RELEASE/.retired" ]]; then
	say 'This server left the layout: its parts stay stopped.'
	exit 0
fi
DATA='mongo redis meilisearch redis-sentinel'
OTHERS='console console-tunnel portal-service portal-tunnel scaler'
failed=''

# The edge first, so visitors see the back-in-a-moment page while the rest comes back; then the link, which members and
# apps on several servers need.
start_parts 'edge link'
say 'Starting the data services'
start_parts "$DATA"
wait_for "link $DATA" || failed+=" $(printf '%s' "$MISSING" | tr '\n' ' ')"
if [[ "$WAVES" == 1 ]]; then
	say 'A release is being deployed here: only parts with no copy running are started, and its next wave does the rest.'
elif ! put_back_interrupted; then
	report "$AFTER the passwords or certificates an unfinished deploy had replaced could not be put back."
	exit 1
fi
say 'Starting the apps'
for service in $APPS; do
	! runs "$service" || start_app "$service"
done
start_parts "$OTHERS"
wait_for "$APPS $OTHERS edge" || failed+=" $(printf '%s' "$MISSING" | tr '\n' ' ')"

if [[ "$WAVES" == 0 ]]; then
	for service in $APPS; do
		# An app that is not back keeps whatever else still runs for it.
		runs "$service" && [[ " $failed " != *" $service "* ]] || continue
		drop_others "$service"
	done
	# Their settings are the live release's again, whatever an unfinished deploy had put there.
	for service in link edge; do
		runs "$service" || continue
		strictly "sync_$service" "$RELEASE"
		((CODE == 0)) || failed+=" $service"
	done
	sync_agent "$RELEASE" || true
	# With every part back, the shop itself: health and pages through this server's edge.
	if [[ -z "${failed// /}" && ! -f "$RESTORING" ]] && runs edge && ! edge_answers; then failed+=' edge'; fi
fi

if [[ -n "${failed// /}" ]]; then
	report "$AFTER these parts did not come back: $(words_of_missing "$failed")."
	exit 1
fi
if [[ -f "$RESTORING" ]]; then
	report "$AFTER its apps stay stopped: a restore had not finished. What to do is in $RESTORING."
	exit 0
fi
rm -f "$STATUS/last-boot-failed"
say 'Every part of this server is back and healthy.'
