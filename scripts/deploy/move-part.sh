#!/usr/bin/env bash
# Moves the database, Redis or search to another server (Servers Anywhere brief A6; owner's answer Q7 A: "its own
# script and its own console button"). Never a side effect of a deploy: the deploy's plan stops while a data part
# runs somewhere other than where the layout puts it, and this script is the first, separately approved stage.
#
#   move-part.sh <environment> <mongo|redis|search> <release folder> <release id>
#       Moves the part from the server it runs on now to the one this commit's layout puts it on.
#   move-part.sh <environment> <part> --undo <release folder> <release id>
#       After the move was kept: starts the old copy again and points the part's name back. Its data is as it was
#       when the move was kept; what was written since is only on the new copy. Refused unless the old copy is kept.
#   move-part.sh <environment> <part> --remove-old
#       Removes the old copy and its data, once it has been kept for 7 days.
#
# By hand, on a runner signed in to Infisical, the same three as `pnpm layout:move -- <environment> <part> …`.
#
# Every move, every time: check (both servers answer, room for 1.5 × the data, the same version), back up (the
# nightly backup, now), copy while the shop runs, verify (counts on both sides), switch (the part's name points at
# the new server and the apps reconnect), watch (30 minutes of the API's readiness; a failure puts it back on its
# own), keep the old copy stopped for 7 days. Then deploy this commit, so every server runs the new layout.
#
#   mongo   a second member on the new server copies everything live; a hand-over of a few seconds
#   redis   the new server follows the old one; background jobs pause for about a minute while it catches up
#   search  a fresh, empty search server; its index is built from the database after the switch ("degraded" until
#           then, as it already shows)
#
# Settings from the environment as for deploy-layout.sh (GHCR_USER, GHCR_TOKEN, ACCESS_ID, ACCESS_SECRET, WORK),
# and MOVE_WATCH_SECONDS (1800). Prints server names, steps and counts only.
#
# Each request to a server has the bound that fits it (layout-lib.sh's ask_within): the backup and the search rebuild,
# which run on the server while the request waits, MOVE_LONG_SECONDS (6 hours) each; the copy's progress and the
# watch's readiness, quick questions, MOVE_LOOK_SECONDS (5 minutes) each, the copy itself bounded by
# MOVE_COPY_SECONDS; every other step the deploy's 30 minutes (ASK_TIMEOUT_SECONDS).
#
# Stopped (the Release Console's Stop and put back cancels the run: SIGINT, then SIGTERM), it leaves nothing behind:
# before the switch it removes the new copy (mongo's new member, Redis's follower, the new search server) and the
# old copy goes on serving as it did; from the switch on, it puts the part back on the old server as a failed watch
# does. Once the old copy is kept, the move is done and a stop changes nothing.
ENVIRONMENT="${1:?Usage: move-part.sh <environment> <mongo|redis|search> <release folder> <release id> | --undo … | --remove-old}"
PART="${2:?Name the part: mongo, redis or search.}"
# shellcheck source=layout-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/layout-lib.sh"

case "$PART" in
mongo) PORT=27017 ;;
redis) PORT=6379 ;;
search) PORT=7700 ;;
*) die 'Only the database, Redis and search move.' ;;
esac
WATCH="${MOVE_WATCH_SECONDS:-1800}"
POLL="${MOVE_POLL_SECONDS:-10}"
LONG="${MOVE_LONG_SECONDS:-21600}"
LOOK="${MOVE_LOOK_SECONDS:-300}"
# How far the move has come, for a stop: none, joined (a new copy follows the old one), switching, switched, kept.
STAGE=none

# A copy's own name while it moves (memberName in scripts/deploy/layout/parts.mjs).
member() { printf '%s.%s.%s.internal:%s' "$1" "$PART" "$ENVIRONMENT" "$PORT"; }
# One value of a server's status answer.
status_line() { sed -n "s/^$2 //p" "$PRIVATE/status/$1.txt" 2>/dev/null | head -n 1; }
# The server whose status says it runs (or keeps) the part.
server_with() {
	local server
	for server in "${ALL_SERVERS[@]}"; do
		grep -qx "$1 $PART" "$PRIVATE/status/$server.txt" 2>/dev/null && printf '%s' "$server" && return 0
	done
	return 1
}
# Sleeps so that a stop is taken at once: bash runs a trap only between commands, and `wait` is one it interrupts.
rest() {
	sleep "$1" &
	wait "$!" || true
}
# Waits until a step answers yes, every POLL seconds, at most <seconds>.
until_yes() {
	local seconds="$1" server="$2" step="$3" deadline
	deadline=$((SECONDS + seconds))
	# Each look is a quick question; the copy itself runs on the servers, bounded by <seconds> (MOVE_COPY_SECONDS).
	until ask_within "$LOOK" "$server" "move $PART $step" >/dev/null; do
		((SECONDS < deadline)) || return 1
		rest "$POLL"
	done
}
# A new release id for each phase (a release folder is written once).
new_id() {
	sleep 1
	printf '%s-%s' "$(date -u +%Y%m%d-%H%M%S)" "${RELEASE_ID##*-}"
}

# One phase's releases: written by plan-layout.mjs move, shipped (checked, images pulled), then the wave on each.
# Pointing back uses the live layout, where the part is still on the old server.
phase() {
	local name="$1" from="$2" to="$3" wave="$4" id out layout=() server
	id="$(new_id)"
	out="$WORK/move-$name-$id"
	[[ "$name" != back ]] || layout=(--layout "$PRIVATE/previous.yaml")
	"${PLAN[@]}" move "$ENVIRONMENT" "$PART" --phase "$([[ "$name" == join ]] && echo join || echo switch)" \
		--from "$from" --to "$to" --release "$RELEASE" --out "$out" --private "$PRIVATE" --previous "$PRIVATE/previous.yaml" \
		${layout[@]+"${layout[@]}"} >/dev/null || return 1
	read_lines servers cat "$out/servers.txt"
	for server in ${servers[@]+"${servers[@]}"}; do ship "$server" "$out/$server" "$id" >/dev/null || return 1; done
	# The new place first, the consumers next, the old place last.
	for server in "$to" $(printf '%s\n' ${servers[@]+"${servers[@]}"} | grep -vxF -e "$to" -e "$from") "$from"; do
		[[ " ${servers[*]-} " == *" $server "* ]] || continue
		say "$name: $server"
		ask "$server" "wave $id $wave" || return 1
	done
}

check() {
	local free size image wanted
	[[ -s "$PRIVATE/previous.yaml" ]] || die 'No live release records its layout yet: deploy this layout first, then move.'
	(($("${PLAN[@]}" servers "$ENVIRONMENT" --layout "$PRIVATE/previous.yaml" | wc -l) > 1)) ||
		die 'Everything still runs on one server: deploy a layout that moves the apps off it first, then move the data.'
	FROM="$(server_with running)" || die "No server runs $PART now."
	TO="$("${PLAN[@]}" where "$ENVIRONMENT" "$PART")"
	[[ "$FROM" != "$TO" ]] || die "$PART already runs on $TO: nothing to move."
	grep -qx reachable "$PRIVATE/status/$TO.txt" 2>/dev/null || die "$TO does not answer."
	free="$(status_line "$TO" disk-free-gb)"
	size="$(sed -n "s/^data-gb $PART //p" "$PRIVATE/status/$FROM.txt")"
	if [[ -n "$free" && -n "$size" ]] && awk -v f="$free" -v s="$size" 'BEGIN { exit !(f < s * 1.5) }'; then
		die "$TO has $free GB free; $PART needs 1.5 × $size GB."
	fi
	image="$(sed -n "s/^image $PART //p" "$PRIVATE/status/$FROM.txt")"
	wanted="$(sed -n 's/^    image: //p' "$ROOT/docker/production/parts/$PART.yaml" | head -n 1)"
	[[ -z "$image" || "$image" == "$wanted" ]] ||
		die "$FROM runs $PART $image, this commit $wanted: deploy first so both run the same version."
	say "Check: $TO answers, has room, and runs the same version. $PART moves $FROM → $TO."
}

copy() {
	case "$PART" in
	mongo)
		ask "$FROM" "move mongo add=$(member "$TO")" >/dev/null
		say 'Copy: the new member copies everything while the shop keeps running'
		until_yes "${MOVE_COPY_SECONDS:-21600}" "$FROM" "caught-up=$(member "$TO")" || return 1
		;;
	redis)
		ask "$TO" "move redis follow=$(member "$FROM")" >/dev/null
		say 'Copy: the new server follows the old one'
		until_yes "${MOVE_COPY_SECONDS:-3600}" "$TO" synced || return 1
		;;
	search) say 'Copy: nothing to copy; the index is built from the database after the switch' ;;
	esac
}

verify_mongo() {
	local database attempt
	database="$(sed -n 's/^MONGODB_DB_NAME=//p' "$RELEASE/secrets/api.env" | tail -n 1)"
	for attempt in 1 2 3 4 5; do
		if [[ "$(ask "$FROM" "move mongo counts=$database")" == "$(ask "$TO" "move mongo counts=$database")" ]]; then
			say 'Verify: every collection has the same documents and indexes on both'
			return 0
		fi
		sleep "$POLL"
	done
	say 'Verify: the counts still differ after five tries.'
	return 1
}

# The workers of every server that runs them (their jobs wait in Redis meanwhile).
workers() {
	local server
	for server in "${ALL_SERVERS[@]}"; do
		ask "$server" "move redis workers-$1" >/dev/null 2>&1 || true
	done
}

switch() {
	case "$PART" in
	mongo)
		ask "$FROM" "move mongo handover=$(member "$TO")" >/dev/null || return 1
		ask "$TO" "move mongo demote=$(member "$FROM")" >/dev/null || return 1
		phase switch "$FROM" "$TO" link || return 1
		;;
	redis)
		say 'Switch: background jobs pause'
		workers stop
		ask "$FROM" 'move redis pause' >/dev/null || return 1
		local attempt
		for attempt in $(seq 1 60); do
			[[ "$(ask "$FROM" 'move redis offset')" == "$(ask "$TO" 'move redis offset')" ]] && break
			sleep 1
		done
		ask "$TO" 'move redis promote' >/dev/null || return 1
		[[ "$(ask "$FROM" 'move redis keys')" == "$(ask "$TO" 'move redis keys')" ]] || {
			say 'Verify: the key counts differ.'
			return 1
		}
		say 'Verify: the same keys on both'
		phase switch "$FROM" "$TO" link || return 1
		workers start
		;;
	search)
		phase switch "$FROM" "$TO" link || return 1
		ask_within "$LONG" "$(api_server)" 'move search rebuild' || return 1
		;;
	esac
}

api_server() { "${PLAN[@]}" where "$ENVIRONMENT" api; }

# Thirty minutes of the API's readiness; three failures in a row end the watch.
watch() {
	local failures=0 deadline=$((SECONDS + WATCH))
	say "Watch: $((WATCH / 60)) minutes"
	while ((SECONDS < deadline)); do
		if ask_within "$LOOK" "$(api_server)" "move $PART health" >/dev/null 2>&1; then failures=0; else failures=$((failures + 1)); fi
		((failures < 3)) || return 1
		rest "${MOVE_WATCH_POLL_SECONDS:-30}"
	done
}

# While the old copy still follows: points the name back and makes the old copy the live one again.
put_back() {
	say "Putting $PART back on $FROM"
	case "$PART" in
	mongo)
		ask "$TO" "move mongo handover=$(member "$FROM")" >/dev/null || true
		ask "$FROM" "move mongo demote=$(member "$TO")" >/dev/null || true
		phase back "$TO" "$FROM" link || true
		ask "$FROM" "move mongo remove=$(member "$TO")" >/dev/null || true
		;;
	redis)
		workers stop
		ask "$FROM" "move redis follow=$(member "$TO")" >/dev/null || true
		until_yes 600 "$FROM" synced || true
		ask "$FROM" 'move redis promote' >/dev/null || true
		phase back "$TO" "$FROM" link || true
		workers start
		;;
	search) phase back "$TO" "$FROM" link || true ;;
	esac
	ask "$TO" "move $PART stop" >/dev/null 2>&1 || true
}

keep() {
	[[ "$PART" != mongo ]] || ask "$TO" "move mongo remove=$(member "$FROM")" >/dev/null
	ask "$FROM" "move $PART stop"
	STAGE=kept
	say "Keep: the old copy on $FROM is stopped and kept for 7 days."
}

# Before the switch: the new copy goes (mongo's new member leaves the set first); the old copy never stopped serving.
drop_new_copy() {
	[[ "$PART" != mongo ]] || ask "$FROM" "move mongo remove=$(member "$TO")" >/dev/null 2>&1 || true
	ask "$TO" "move $PART stop" >/dev/null 2>&1 || true
}

# A stop (the run cancelled) or an interrupt: leave nothing half-moved behind.
stopped() {
	trap - INT TERM
	case "$STAGE" in
	joined)
		drop_new_copy
		die "Stopped before the switch: the new copy on $TO is removed and $PART serves from $FROM as before."
		;;
	switching | switched)
		put_back
		die "Stopped after the switch began, so $PART was put back on $FROM."
		;;
	kept) die "Stopped after the move was kept: $PART runs on $TO; undo it with the undo-move action." ;;
	*) die "Stopped before anything moved: $PART serves from its server as before." ;;
	esac
}

move() {
	RELEASE="${1:?Name the release folder.}"
	RELEASE_ID="${2:?Name the release id.}"
	[[ "$RELEASE_ID" =~ ^[0-9]{8}-[0-9]{6}-[0-9a-f]{8}$ ]] || die 'The release id is not valid.'
	gather_facts
	check
	say "Back up: $FROM"
	ask_within "$LONG" "$FROM" "move $PART backup" || die 'The backup did not finish: nothing was moved.'
	# From here a stop removes the new copy: the join may have started it on the new server already.
	STAGE=joined
	phase join "$FROM" "$TO" join || {
		ask "$TO" "move $PART stop" >/dev/null 2>&1 || true
		die 'The new copy did not start. Nothing has moved; the old copy serves as before.'
	}
	local copied=1
	copy || copied=0
	if [[ "$copied" == 1 && "$PART" == mongo ]]; then verify_mongo || copied=0; fi
	if [[ "$copied" == 0 ]]; then
		drop_new_copy
		die 'The copy did not complete. Nothing has moved; the old copy serves as before.'
	fi
	STAGE=switching
	if ! switch; then
		put_back
		die "The switch did not complete, so $PART was put back on $FROM."
	fi
	STAGE=switched
	if ! watch; then
		put_back
		die "The watch failed, so $PART was put back on $FROM."
	fi
	keep
	say "Moved: $PART runs on $TO. Now deploy this commit, so every server runs the new layout."
}

undo() {
	RELEASE="${1:?Name the release folder.}"
	RELEASE_ID="${2:?Name the release id.}"
	gather_facts
	FROM="$(server_with kept)" || die "No old $PART copy is kept on any server."
	TO="$(server_with running)" || die "No server runs $PART now."
	say "Undo: starting the old copy on $FROM; what was written since the move was kept is only on $TO."
	ask "$FROM" "move $PART start-old$([[ "$PART" == mongo ]] && printf '=%s' "$(member "$FROM")")" || die 'The old copy did not start.'
	phase back "$TO" "$FROM" link || die 'The name could not be pointed back: use SSH.'
	ask "$TO" "move $PART stop" >/dev/null 2>&1 || true
	[[ "$PART" != search ]] || ask_within "$LONG" "$(api_server)" 'move search rebuild' || true
	say "Undone: $PART runs on $FROM again. Change the layout back and deploy."
}

remove_old() {
	local server
	gather_facts
	server="$(server_with kept)" || die "No old $PART copy is kept on any server."
	ask "$server" "move $PART remove-old"
}

trap stopped INT TERM
case "${3:-}" in
--undo) undo "${4:-}" "${5:-}" ;;
--remove-old) remove_old ;;
*) move "${3:-}" "${4:-}" ;;
esac
