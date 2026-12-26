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
#   move-part.sh <environment> <part> <release folder> <release id> --step <stage>
#       One stage of a move, as deploy.yml runs it (round-7 brief part C): check · backup · copy · verify · switch ·
#       watch · keep, one workflow step each, so GitHub's job lists them live and the Release Console follows the move
#       stage by stage; then put-back, which runs after a stage failed or the run was cancelled. The stages share WORK:
#       the check gathers the facts and records the servers and how far the move has come in WORK/move.state, and each
#       later stage reads them back. A stage that fails leaves nothing half-moved itself, as the whole move does; a
#       stopped one (the console's Stop and put back, or its Undo move while the watch runs) exits at once and leaves
#       put-back to remove the new copy (before the switch) or put the part back on the old server (from the switch on).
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
# MOVE_WATCH_SECONDS (1800) and MOVE_READY_SECONDS (600: how long a new search server has to pass its health check).
# Prints server names, steps and counts only.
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
# How far the move has come, for a stop: none, joined (a new copy follows the old one), switching, switched,
# putting-back (BACK lists what the put back has done), keeping and keeping-stop (Keep under way: never put back from
# there), kept.
STAGE=none
FROM=''
TO=''
BACK=''
# A whole move by hand (1), or one stage of it as a workflow step (0, --step).
WHOLE=1
# What one stage hands the next (--step): the two servers, how far the move has come, every server reached.
STATE="$WORK/move.state"
save_state() {
	{
		printf 'FROM=%q\nTO=%q\nSTAGE=%q\nBACK=%q\nALL_SERVERS=(' "$FROM" "$TO" "$STAGE" "$BACK"
		printf '%q ' "${ALL_SERVERS[@]}"
		printf ')\n'
	} >"$STATE"
}
set_stage() {
	STAGE="$1"
	save_state
}
load_state() {
	[[ -s "$STATE" ]] || die 'The move was not checked: its check stage runs first.'
	# shellcheck source=/dev/null
	source "$STATE"
}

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
# Whether both servers give the same answer to one question. A request that fails, or an answer with nothing in it, is
# no answer: two servers that say nothing are never taken for two that agree.
same_on_both() {
	local old new
	old="$(ask "$FROM" "$1")" || return 1
	new="$(ask "$TO" "$1")" || return 1
	[[ -n "$old" && "$old" == "$new" ]]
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
	[[ -n "$database" ]] || {
		say "Verify: the release names no database (MONGODB_DB_NAME)."
		return 1
	}
	for attempt in 1 2 3 4 5; do
		if same_on_both "move mongo counts=$database"; then
			say 'Verify: every collection has the same documents and indexes on both'
			return 0
		fi
		sleep "$POLL"
	done
	say 'Verify: after five tries the counts still differ, or one of the two servers did not give them.'
	return 1
}

# Before the switch, the new copy is in step: Redis's follower has caught up (the keys are compared at the switch, with
# writes paused), the new search server answers its health check (its index is built after the switch).
verify_redis() {
	until_yes "${MOVE_COPY_SECONDS:-3600}" "$TO" synced || return 1
	say "Verify: $TO is in step with $FROM; the keys are compared at the switch, with writes paused"
}
verify_search() {
	until_yes "${MOVE_READY_SECONDS:-600}" "$TO" ready || return 1
	say "Verify: search answers on $TO"
}
verify() {
	case "$PART" in
	mongo) verify_mongo ;;
	redis) verify_redis ;;
	search) verify_search ;;
	esac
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
		# Within the two minutes for which the old server's writes wait (move-step.sh, redis:pause).
		local deadline=$((SECONDS + ${MOVE_STEP_SECONDS:-60}))
		until same_on_both 'move redis offset'; do
			((SECONDS < deadline)) || {
				say "Switch: $TO has not shown that it holds the last write of $FROM, so it does not take over."
				return 1
			}
			rest 1
		done
		ask "$TO" 'move redis promote' >/dev/null || return 1
		same_on_both 'move redis keys' || {
			say 'Switch: the key counts differ, or one of the two servers did not give them.'
			return 1
		}
		say 'Switch: the same keys on both; the apps reconnect'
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

# One put-back action, once: recorded in the state as soon as it is done, so a put back that is stopped half-way (a
# second cancel, a lost runner) resumes where it was instead of starting again (review R6 A8): a Redis copy that has
# taken over must never be made to follow again, or the writes it took since would be thrown away.
back() {
	local name="$1"
	shift
	[[ " $BACK " != *" $name "* ]] || return 0
	"$@" || return 1
	BACK="${BACK:+$BACK }$name"
	save_state
}
redis_master() { [[ "$(ask "$FROM" 'move redis master')" == 'master yes' ]]; }
# Has the new Redis copy taken over? yes, no, or nothing when it does not say.
redis_taken_over() { ask "$TO" 'move redis master' | sed -n 's/^master //p'; }
mongo_primary() { [[ "$(ask "$FROM" 'move mongo primary')" == 'primary yes' ]]; }

# Puts the part back on FROM while its old copy still follows, resuming a put back that was stopped. Nothing changes
# before FROM answers, and the new copy on TO is stopped only once FROM has taken over and serves (mongo: FROM is the
# primary; Redis: FROM is the master; search: FROM answers) with the part's name pointed back at it (review R6 A2).
# Otherwise TO is left running, and the put back fails, naming what to check. A Redis copy that never took over is not
# followed: FROM is still the master and holds every write, and two servers that follow each other take none.
put_back() {
	[[ "$STAGE" == putting-back ]] || {
		BACK=''
		set_stage putting-back
	}
	say "Putting $PART back on $FROM"
	local ok=1
	case "$PART" in
	mongo)
		{ back reached ask "$FROM" 'move mongo primary' >/dev/null &&
			back handover ask "$TO" "move mongo handover=$(member "$FROM")" >/dev/null &&
			back demote ask "$FROM" "move mongo demote=$(member "$TO")" >/dev/null &&
			back pointed phase back "$TO" "$FROM" link &&
			back removed ask "$FROM" "move mongo remove=$(member "$TO")" >/dev/null &&
			mongo_primary; } || ok=0
		;;
	redis)
		local taken=yes
		[[ " $BACK " == *' followed '* ]] || taken="$(redis_taken_over)"
		if [[ "$taken" == no ]]; then
			ask "$FROM" 'move redis unpause' >/dev/null && redis_master || ok=0
			workers start
		elif [[ "$taken" == yes ]] && back reached ask "$FROM" 'move redis offset' >/dev/null; then
			{ back paused workers stop &&
				back followed ask "$FROM" "move redis follow=$(member "$TO")" >/dev/null &&
				back synced until_yes 600 "$FROM" synced &&
				back promoted ask "$FROM" 'move redis promote' >/dev/null &&
				back pointed phase back "$TO" "$FROM" link &&
				redis_master; } || ok=0
			# Jobs run again whatever happened: against FROM once it took over, else still against TO.
			workers start
		else
			ok=0
		fi
		;;
	search)
		{ back reached ask "$FROM" 'move search ready' >/dev/null &&
			back pointed phase back "$TO" "$FROM" link &&
			ask "$FROM" 'move search ready' >/dev/null; } || ok=0
		;;
	esac
	if ((ok == 0)); then
		say "Put back stopped: $FROM has not taken $PART over, or its name could not be pointed back, so $PART still runs on $TO, which is left running. Check $FROM's $PART over SSH, then run the put back again."
		return 1
	fi
	# Not kept: a put-back copy is no old copy of anything (review R6 A9).
	back dropped ask "$TO" "move $PART drop" >/dev/null ||
		say "The new $PART copy on $TO could not be stopped: stop it over SSH (move $PART drop)."
	return 0
}

# Keep: the old copy leaves the set (mongo) and stops, kept 7 days. Its stage is recorded before each action (review R6
# A1), so a failure or a stop during Keep is never followed by a put back: the old copy may already be out of the set
# or stopped, and putting back would stop the only copy that serves. The Put back step finishes Keep instead.
keep() {
	set_stage keeping
	[[ "$PART" != mongo ]] || ask "$TO" "move mongo remove=$(member "$FROM")" >/dev/null
	set_stage keeping-stop
	ask "$FROM" "move $PART stop"
	# TO runs the part now: a marker left there by an earlier put back is stale (review R6 A9).
	ask "$TO" "move $PART forget" >/dev/null 2>&1 || true
	set_stage kept
	say "Keep: the old copy on $FROM is stopped and kept for 7 days."
}

# Whether a server's own status says the part's copy there still runs.
runs_on() { ask "$1" status 2>/dev/null | grep -qx "running $PART"; }

# After Keep began and did not finish: finished here (the old copy out of the set, then stopped), never put back; what
# cannot be finished is named for SSH. The part serves from TO throughout.
finish_keep() {
	local left=()
	if [[ "$STAGE" == keeping && "$PART" == mongo ]]; then
		ask "$TO" "move mongo remove=$(member "$FROM")" >/dev/null || left+=("take $(member "$FROM") out of the replica set from $TO")
	fi
	((${#left[@]} > 0)) || set_stage keeping-stop
	if ((${#left[@]} == 0)) && runs_on "$FROM"; then
		ask "$FROM" "move $PART stop" >/dev/null || left+=("stop the old $PART copy on $FROM (move $PART stop)")
	fi
	if ((${#left[@]} > 0)); then
		die "Put back: the move was being kept, so nothing is put back: $PART serves from $TO. Left to finish over SSH: $(printf '%s; ' "${left[@]}" | sed 's/; $//')."
	fi
	ask "$TO" "move $PART forget" >/dev/null 2>&1 || true
	set_stage kept
	say "Put back: the move was being kept, so Keep is finished instead: $PART runs on $TO; the old copy on $FROM is stopped and kept for 7 days."
}

# Before the switch: the new copy goes (mongo's new member leaves the set first); the old copy never stopped serving.
drop_new_copy() {
	[[ "$PART" != mongo ]] || ask "$FROM" "move mongo remove=$(member "$TO")" >/dev/null 2>&1 || true
	ask "$TO" "move $PART drop" >/dev/null 2>&1 || true
}

# Bash handles a stop between two commands, wherever the script is then, and that is often inside a request whose
# output is thrown away (`ask … >/dev/null 2>&1`): whatever the handler printed there was thrown away with it, and a
# stopped run said nothing. So the script's own output is kept aside here (3 and 4), and a stop's handler goes back to
# it before it says or does anything.
exec 3>&1 4>&2
own_output() { exec 1>&3 2>&4; }

# A stop (the run cancelled) or an interrupt of a move run by hand: leave nothing half-moved behind.
stopped() {
	trap - INT TERM
	own_output
	case "$STAGE" in
	joined)
		drop_new_copy
		die "Stopped before the switch: the new copy on $TO is removed and $PART serves from $FROM as before."
		;;
	switching | switched | putting-back)
		put_back || die "Stopped after the switch began; putting $PART back did not complete, so it still runs on $TO."
		die "Stopped after the switch began, so $PART was put back on $FROM."
		;;
	keeping | keeping-stop)
		finish_keep
		die "Stopped while the move was kept: $PART runs on $TO; undo it with the undo-move action."
		;;
	kept) die "Stopped after the move was kept: $PART runs on $TO; undo it with the undo-move action." ;;
	*) die "Stopped before anything moved: $PART serves from its server as before." ;;
	esac
}

# A stage that failed after the switch began. Run by hand, the part is put back here; one stage per step (--step), the
# step fails with the stage still recorded and the Put back step, which nothing cuts short, puts it back (review R6 A8,
# and the admin's banner shows the pause there).
switched_failed() {
	if ((WHOLE == 0)); then die "$1: the Put back step puts $PART back on $FROM."; fi
	put_back || die "$1, and putting $PART back did not complete: it still runs on $TO."
	set_stage none
	die "$1, so $PART was put back on $FROM."
}

# The stages of a move, in order; each leaves nothing half-moved when it fails.
stage_check() {
	gather_facts
	check
	STAGE=none
	save_state
}
stage_backup() {
	say "Back up: $FROM"
	ask_within "$LONG" "$FROM" "move $PART backup" || die 'The backup did not finish: nothing was moved.'
}
stage_copy() {
	# From here a stop removes the new copy: the join may have started it on the new server already.
	set_stage joined
	phase join "$FROM" "$TO" join || {
		ask "$TO" "move $PART drop" >/dev/null 2>&1 || true
		set_stage none
		die 'The new copy did not start. Nothing has moved; the old copy serves as before.'
	}
	copy || {
		drop_new_copy
		set_stage none
		die 'The copy did not complete. Nothing has moved; the old copy serves as before.'
	}
}
stage_verify() {
	verify || {
		drop_new_copy
		set_stage none
		die 'The copy did not complete. Nothing has moved; the old copy serves as before.'
	}
}
stage_switch() {
	set_stage switching
	switch || switched_failed 'The switch did not complete'
	set_stage switched
}
stage_watch() {
	watch || switched_failed 'The watch failed'
}
stage_keep() {
	keep
	say "Moved: $PART runs on $TO. Now deploy this commit, so every server runs the new layout."
}
# After a stage failed or the run was cancelled (deploy.yml's put-back step): what a stop leaves is cleared here,
# where the time it takes is not cut short.
stage_put_back() {
	case "$STAGE" in
	joined)
		drop_new_copy
		set_stage none
		say "Put back: stopped before the switch, so the new copy on $TO is removed and $PART serves from $FROM as before."
		;;
	switching | switched | putting-back)
		put_back || die "Put back did not complete: $PART still runs on $TO."
		set_stage none
		say "Put back: $PART serves from $FROM again."
		;;
	keeping | keeping-stop) finish_keep ;;
	kept) say 'Put back: the move was kept, so there is nothing to put back.' ;;
	*) say 'Put back: nothing to put back.' ;;
	esac
}

release_args() {
	RELEASE="${1:?Name the release folder.}"
	RELEASE_ID="${2:?Name the release id.}"
	[[ "$RELEASE_ID" =~ ^[0-9]{8}-[0-9]{6}-[0-9a-f]{8}$ ]] || die 'The release id is not valid.'
}

move() {
	release_args "$@"
	stage_check
	stage_backup
	stage_copy
	stage_verify
	stage_switch
	stage_watch
	stage_keep
}

# One stage, as deploy.yml's step runs it. A stop ends a stage at once; put-back finishes what it left, and is not
# itself cut short by one.
STAGES=' check backup copy verify switch watch keep put-back '
step() {
	local stage="$1"
	shift
	WHOLE=0
	[[ "$STAGES" == *" $stage "* ]] ||
		die "${stage:-Nothing} is not a stage of a move: check, backup, copy, verify, switch, watch, keep or put-back."
	if [[ "$stage" == put-back ]]; then
		trap - INT TERM
		if [[ ! -s "$STATE" ]]; then
			say 'Put back: the move never began, so there is nothing to put back.'
			return 0
		fi
	else
		trap 'own_output; die "Stopped during the $stage stage; the put-back step leaves nothing half-moved."' INT TERM
	fi
	release_args "$@"
	[[ "$stage" == check ]] || load_state
	"stage_${stage/-/_}"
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
	# Not kept: Undo never leaves a marker that a later Undo could start (review R6 A9).
	ask "$TO" "move $PART drop" >/dev/null 2>&1 || true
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
*) if [[ "${5:-}" == --step ]]; then step "${6:-}" "${3:-}" "${4:-}"; else move "${3:-}" "${4:-}"; fi ;;
esac
