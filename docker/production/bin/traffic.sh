#!/usr/bin/env bash
# Takes one copy out of traffic, or puts it back (scaler design §3; droplet brief Part 6, dialog 1): the server's
# scaler after its health checks, or a person (the Release Console's Take out / Put back). It runs only through
# receive-release.sh's `traffic`, which holds the server's lock and refuses while a release is being deployed.
#
#   traffic.sh <copy> out|in <live release folder> <who> <why>      copy: a container's name, saha-textile-api-2
#
# The shop, the API and the admin leave the edge's list (`down`, a graceful reload; lib.sh write_upstream); the worker
# stops taking jobs and finishes the one it has (its own /control/hold), and takes them again on /control/resume.
# Who is out, by whom and why is kept in status/traffic.json, which every later list honours (a deploy's, a restart's,
# the scaler's): a copy a person holds out stays out until a person puts it back. The last copy of a part taking
# traffic or jobs is never taken out.
#
# Back in: the scaler's `in` comes after its own passing checks. A person's is checked here, twice, 5 seconds apart;
# a copy that fails stays out, held now by the scaler, which puts it back by itself once it is healthy.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

COPY="${1:-}"
WAY="${2:-}"
RELEASE="${3:?Name the live release folder.}"
WHO="${4:-}"
WHY="${5:-}"
# Seconds between a person's two checks before a copy goes back in.
RECHECK_SECONDS="${RECHECK_SECONDS:-5}"

[[ "$COPY" =~ ^${COMPOSE_PROJECT}-([a-z]+)-([1-9][0-9]{0,2})$ ]] || die 'Name the copy as Docker names it, such as saha-textile-api-2.'
SERVICE="${BASH_REMATCH[1]}"
[[ "$WAY" == out || "$WAY" == in ]] || die 'Say out or in.'
[[ -n "$WHO" && -n "$WHY" ]] || die 'Say who asks for the change and why.'
case "$SERVICE" in
storefront | api | admin | worker) ;;
*) die "$SERVICE copies do not leave traffic." ;;
esac
[[ " $(release_services "$RELEASE") " == *" $SERVICE "* ]] || die "$SERVICE does not run on this server."
container="$(docker ps --all --quiet --filter "name=^${COPY}$")"
[[ -n "$container" ]] || die "No $COPY here."

# The worker's own switch for taking jobs, on its container's loopback.
worker_switch() {
	docker exec "$container" wget -q -O /dev/null -T 5 --post-data= "http://127.0.0.1:4001/control/$1" >/dev/null 2>&1
}

if [[ "$WAY" == out ]]; then
	[[ "$(docker inspect --format '{{.State.Running}}' "$container")" == true ]] || die "$COPY is not running."
	if [[ -n "$(traffic_held | awk -v copy="$COPY" '$1 == copy')" ]]; then
		say "$COPY is out of traffic already."
		exit 0
	fi
	# Copies of the part that would still take traffic or jobs once this one is out.
	others=0
	for name in $(running_copies "$SERVICE"); do
		[[ "$name" == "$COPY" ]] && continue
		[[ -n "$(traffic_held | awk -v copy="$name" '$1 == copy')" ]] && continue
		others=$((others + 1))
	done
	((others > 0)) || die "$COPY is the last $SERVICE copy taking traffic: it stays in."
	kind=held
	[[ "$WHO" == scaler ]] && kind=failing
	traffic_record "$COPY" "$SERVICE" "$WHO" "$kind" "$WHY"
	if [[ "$SERVICE" == worker ]]; then
		worker_switch hold || say 'The worker did not answer its hold: it is marked out and stops at its next deploy.'
	elif fronted "$RELEASE" "$SERVICE"; then
		write_upstream "$SERVICE"
		reload_edge "$RELEASE"
	fi
	say "$COPY is out of traffic."
	exit 0
fi

if [[ -z "$(traffic_held | awk -v copy="$COPY" '$1 == copy')" ]]; then
	say "$COPY is in traffic already."
	exit 0
fi
# A person's put back: two passing checks, RECHECK_SECONDS apart, or the scaler takes over the hold.
if [[ "$WHO" != scaler ]]; then
	if ! { copy_ready "$container" "$SERVICE" && sleep "$RECHECK_SECONDS" && copy_ready "$container" "$SERVICE"; }; then
		traffic_record "$COPY" "$SERVICE" scaler failing "Put back by $WHO, but its checks fail: it comes back by itself once healthy."
		say "$COPY fails its checks: it stays out and comes back by itself once healthy."
		exit 0
	fi
fi
traffic_forget "$COPY"
if [[ "$SERVICE" == worker ]]; then
	worker_switch resume || say 'The worker did not answer its resume: it takes jobs again at its next restart.'
elif fronted "$RELEASE" "$SERVICE"; then
	write_upstream "$SERVICE"
	reload_edge "$RELEASE"
fi
say "$COPY is back in traffic."
