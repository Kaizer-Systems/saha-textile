#!/usr/bin/env bash
# Restarts one part of the live release on this server: the Release Console's Restart (Servers Anywhere brief D2.4,
# P10; owner, 7 Dec 2026), through the deploy workflow's `restart` action and receive-release.sh's `restart <part>`.
#
#   restart.sh <service> <live release folder>      each copy of the service in turn, the next once the last is ready,
#                                                   so a part with two copies (the API, the shop) keeps serving; the
#                                                   edge takes each copy out of traffic while it restarts
#   restart.sh <service>-<n> <live release folder>  that one copy (Fleet's names: `api-2`, `worker-1`)
#
# A stopped copy (stopped by hand, or out of restarts) is started instead (review R1 #12).
#
# Only the services the live release's compose file runs on this server: the name is compared with that list, never
# run. Like lib.sh, it prints names and pass or fail only, never container logs.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

NAME="${1:-}"
RELEASE="${2:?Name the live release folder.}"
[[ "$NAME" =~ ^[a-z][a-z0-9-]{0,62}$ ]] || die 'Name a part of the live release: a service, or one copy of it.'

services="$(release_services "$RELEASE")"
service="$NAME"
copy=''
if [[ "$services" != *" $NAME "* ]]; then
	[[ "$NAME" =~ ^(.+)-([1-9][0-9]{0,2})$ && "$services" == *" ${BASH_REMATCH[1]} "* ]] ||
		die "$NAME is not a part of the live release on this server."
	service="${BASH_REMATCH[1]}"
	copy="${BASH_REMATCH[2]}"
fi

if [[ -n "$copy" ]]; then
	containers="$(docker ps --all --quiet --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
		--filter "label=com.docker.compose.service=$service" --filter "label=com.docker.compose.container-number=$copy")"
else
	containers="$(compose_for "$RELEASE" ps --all --quiet "$service")"
fi
[[ -n "$containers" ]] || die "No $NAME container here."

for container in $containers; do
	label="$service-$(docker inspect --format '{{index .Config.Labels "com.docker.compose.container-number"}}' "$container")"
	if [[ "$(docker inspect --format '{{.State.Running}}' "$container")" == true ]]; then
		say "Restarting $label"
		# The edge stops sending it new requests first (when another copy can take them), and it stops within its
		# own grace (stop_grace_period), so the requests it holds finish.
		take_out_of_traffic "$RELEASE" "$service" "$container"
		docker restart "$container" >/dev/null || die "$label did not restart."
	else
		say "Starting $label, which was stopped"
		docker start "$container" >/dev/null || die "$label did not start."
	fi
	wait_ready "$container" "$service" || die "$label did not come back ready. Read its log over SSH."
	back_in_traffic "$RELEASE" "$service"
	say "$label is ready"
done
say "Restarted $NAME."
