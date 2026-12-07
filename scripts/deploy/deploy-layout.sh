#!/usr/bin/env bash
# Deploys one release to an environment's servers as its layout places the parts (Servers Anywhere brief A5, A8),
# from the deploy job (.github/workflows/deploy.yml) or by hand on a runner signed in to Infisical.
#
#   deploy-layout.sh plan <environment>                               the plan only; nothing is touched
#   deploy-layout.sh deploy <environment> <release folder> <release id>
#   deploy-layout.sh rollback <environment>
#
# deploy.yml runs the deploy in steps, so the Release Console follows each wave live from the job's steps (brief A7,
# phone P9), all with the same WORK folder:
#   deploy-layout.sh ship <environment> <release folder> <release id>   the plan and each server's release
#   deploy-layout.sh wave <environment> <release id> data|steps|apps|edges
#   deploy-layout.sh live <environment> <release id>                     every server live; leavers stop
#   deploy-layout.sh put-back <environment> <release id>                 after a failed, hung or cancelled wave
#
# One server (no layout file, or a layout with one server): exactly today's deploy. Its release is the whole
# release folder with the layout recorded beside it, shipped once to the `server` host of $SSH_DIR/config (the job's
# "Open the way to the server" step), and the server's own deploy.sh does the rest.
#
# Several servers: each server's /servers/<name> folder in Infisical gives its SSH host, host key, private address and
# its own deploy key (plan-layout.mjs gather); each server answers `status` (what it runs, its free disk); the plan
# is made with those facts and stops on a stop or a warning not accepted. Then every server receives its own
# release (checked and its images pulled, nothing changed), and the waves run in order: data, steps, apps (the API's
# and worker's servers first), edges. A failure puts back every server that changed, in reverse order, and stops.
# Then each server goes live, and servers that left the layout stop their parts.
#
# Each wave is marked in the log for the Release Console's Live deploy (brief A7: "watch each server's wave tick
# through"; phone P9): first the waves to come, then each server's start and end, in the words P9 draws:
#   Waves: 1 · data servers: db-1 | 2 · release steps: app-1 | 3 · apps: app-1, web-1 | 4 · edges: web-1, app-1
#   Wave 3 · apps · web-1: starting        (then: done, or failed)
#
# Rollback with several servers: every server whose live release is the newest one goes back to its previous
# release (servers new in that release stop their parts), in reverse order, so the layout goes back with the code.
#
# Settings from the environment: GHCR_USER and GHCR_TOKEN (the job's), ACCESS_ID and ACCESS_SECRET (the Cloudflare
# Access service token for SSH), SSH_DIR (the one-server SSH config, when the job wrote it), IMAGES_FILE (for the
# agent's image), WORK (a private folder; one is made when unset). Prints server names and pass or fail only.
set -euo pipefail
umask 077

ACTION="${1:?Usage: deploy-layout.sh plan|deploy|rollback <environment> …}"
ENVIRONMENT="${2:?Name the environment.}"
# shellcheck source=layout-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/layout-lib.sh"

plan_only() {
	local previous
	if ((${#SERVERS[@]} == 1)); then
		"${PLAN[@]}" plan "$ENVIRONMENT"
		return
	fi
	gather_facts
	read_lines previous previous_option
	"${PLAN[@]}" plan "$ENVIRONMENT" --facts "$PRIVATE" ${previous[@]+"${previous[@]}"}
}

# A wave's number and words in the markers (P9: "1 · data servers", "2 · release steps", "3 · apps", "4 · edges").
wave_words() {
	case "$1" in
	data) printf '1 · data servers' ;;
	steps) printf '2 · release steps' ;;
	apps) printf '3 · apps' ;;
	*) printf '4 · edges' ;;
	esac
}

# The waves to come, one line: "Waves: 1 · data servers: db-1 | 3 · apps: app-1, web-1 | …".
wave_list() {
	local wave server last='' line=''
	while read -r wave server; do
		[[ "$wave" == retire ]] && continue
		if [[ "$wave" == "$last" ]]; then
			line+=", $server"
		else
			line+="${line:+ | }$(wave_words "$wave"): $server"
			last="$wave"
		fi
	done <"$1"
	say "Waves: $line"
}

# The plan and each server's own release (one server: today's whole deploy). Then the wave kinds the layout has, in
# order (data, steps, apps, edges), in $WORK/wave-kinds, and, from deploy.yml's step (`ship`), in its output `waves`,
# so the workflow runs each wave as its own step and skips the ones the layout has no server in.
ship_release() {
	local release="${1:?Name the release folder.}" id="${2:?Name the release id.}" previous server kinds
	[[ "$id" =~ ^[0-9]{8}-[0-9]{6}-[0-9a-f]{8}$ ]] || die 'The release id is not valid.'
	local images=()
	[[ -z "${IMAGES_FILE:-}" ]] || images=(--images "$IMAGES_FILE")
	: >"$WORK/touched.txt"
	: >"$WORK/wave-kinds"
	rm -f "$WORK/going-live"
	if ((${#SERVERS[@]} == 1)); then
		"${PLAN[@]}" prepare "$ENVIRONMENT" --release "$release" --out "$OUT" ${images[@]+"${images[@]}"} ||
			die 'The plan stopped.'
		if [[ ! -s "${SSH_DIR:-}/config" ]]; then "${PLAN[@]}" gather "$ENVIRONMENT" --private "$PRIVATE"; fi
		say "Deploying to ${SERVERS[0]}"
		ship "${SERVERS[0]}" "$OUT/${SERVERS[0]}" "$id"
		return
	fi
	gather_facts
	read_lines previous previous_option
	"${PLAN[@]}" prepare "$ENVIRONMENT" --release "$release" --out "$OUT" --private "$PRIVATE" ${images[@]+"${images[@]}"} \
		${previous[@]+"${previous[@]}"} || die 'The plan stopped. Nothing was deployed.'
	read_lines shipped cat "$OUT/servers.txt"
	for server in "${shipped[@]}"; do
		say "Sending $server its release"
		ship "$server" "$OUT/$server" "$id" || die "$server did not take its release. Nothing has changed on any server."
	done
	wave_list "$OUT/waves.txt"
	kinds="$(awk '$1 != "retire" && !seen[$1]++ { printf "%s%s", sep, $1; sep = "," }' "$OUT/waves.txt")"
	printf '%s\n' "$kinds" >"$WORK/wave-kinds"
}

# One wave kind's servers, in the plan's order, each marked as it starts and ends. Each server is recorded in
# $WORK/touched.txt before its request, so whatever stops the run, `put-back` knows every server it may have changed.
# A failure puts them back here at once, in reverse order, and stops.
run_wave() {
	local id="${1:?Name the release id.}" kind="${2:-}" wave server mark failed=''
	[[ "$kind" =~ ^(data|steps|apps|edges)$ ]] || die 'Name the wave: data, steps, apps or edges.'
	[[ -s "$OUT/waves.txt" ]] || die 'No release was sent to several servers here: run ship first.'
	while read -r wave server; do
		[[ "$wave" == "$kind" ]] || continue
		mark="Wave $(wave_words "$wave") · $server"
		say "$mark: starting"
		grep -qxF "$server" "$WORK/touched.txt" || printf '%s\n' "$server" >>"$WORK/touched.txt"
		if ! ask "$server" "wave $id $wave"; then
			say "$mark: failed"
			failed="$server ($wave)"
			break
		fi
		say "$mark: done"
	done <"$OUT/waves.txt"
	[[ -n "$failed" ]] || return 0
	say "The $failed wave failed."
	put_back "$id"
	die "The release did not go live. Every server that changed was put back."
}

# Puts back every server this release changed so far ($WORK/touched.txt), in reverse order: after a failed wave, and
# from deploy.yml's last step when a wave step failed, hung or was cancelled. The servers that could not be put back
# stay listed, so another try retries them, and the last line names them. Once the servers were going live it puts
# nothing back: some may already run the release, so the last line names them for SSH.
put_back() {
	local id="${1:?Name the release id.}" touched=() left=() i
	read_lines touched cat "$WORK/touched.txt"
	if ((${#touched[@]} == 0)); then
		say 'No server had changed: nothing to put back.'
		return 0
	fi
	if [[ -f "$WORK/going-live" ]]; then
		die "It stopped while the servers were going live, so nothing was put back: check $(words "${touched[@]}") with SSH."
	fi
	say 'Putting back the servers that changed, in reverse order.'
	for ((i = ${#touched[@]} - 1; i >= 0; i--)); do
		if ! ask "${touched[i]}" "undo $id"; then
			say "${touched[i]} could not be put back: use SSH."
			left=("${touched[i]}" ${left[@]+"${left[@]}"})
		fi
	done
	if ((${#left[@]} > 0)); then
		printf '%s\n' "${left[@]}" >"$WORK/touched.txt"
		die "The release did not go live, and $(words "${left[@]}") could not be put back: use SSH."
	fi
	: >"$WORK/touched.txt"
	say 'Every server that changed was put back.'
}

# "a", "a and b", "a, b and c".
words() {
	local out='' i
	for ((i = 1; i <= $#; i++)); do
		if ((i == 1)); then out="${!i}"; elif ((i == $#)); then out+=" and ${!i}"; else out+=", ${!i}"; fi
	done
	printf '%s' "$out"
}

# Every server goes live, then the servers that left the layout stop their parts.
go_live() {
	local id="${1:?Name the release id.}" wave server failed='' shipped=()
	[[ -s "$OUT/servers.txt" ]] || die 'No release was sent to several servers here: run ship first.'
	read_lines shipped cat "$OUT/servers.txt"
	: >"$WORK/going-live"
	for server in "${shipped[@]}"; do
		ask "$server" "wave $id live" || failed+=" $server"
	done
	while read -r wave server; do
		[[ "$wave" == retire ]] || continue
		say "Stopping the parts of $server, which left the layout"
		ask "$server" retire || failed+=" $server"
	done <"$OUT/waves.txt"
	[[ -z "$failed" ]] || die "These servers did not finish going live:$failed. Use SSH."
	say 'Release is live on every server.'
}

# All of it in one go (by hand): ship, each wave the layout has, then live.
deploy() {
	local kind
	ship_release "${1:-}" "${2:-}"
	((${#SERVERS[@]} > 1)) || return 0
	for kind in data steps apps edges; do
		if grep -q "^$kind " "$OUT/waves.txt"; then run_wave "$2" "$kind"; fi
	done
	go_live "$2"
}

rollback() {
	if ((${#SERVERS[@]} == 1)); then
		[[ -s "${SSH_DIR:-}/config" ]] || "${PLAN[@]}" gather "$ENVIRONMENT" --private "$PRIVATE"
		ask "${SERVERS[0]}" rollback
		return
	fi
	gather_facts
	local server newest='' current failed=''
	for server in "${ALL_SERVERS[@]}"; do
		current="$(sed -n 's/^current //p' "$PRIVATE/status/$server.txt")"
		if [[ -n "$current" && "$current" != none && "$current" > "$newest" ]]; then newest="$current"; fi
	done
	[[ -n "$newest" ]] || die 'No server has a live release to roll back.'
	for ((i = ${#ALL_SERVERS[@]} - 1; i >= 0; i--)); do
		server="${ALL_SERVERS[i]}"
		[[ "$(sed -n 's/^current //p' "$PRIVATE/status/$server.txt")" == "$newest" ]] || continue
		if [[ "$(sed -n 's/^previous //p' "$PRIVATE/status/$server.txt")" == none ]]; then
			say "$server was new in that release: stopping its parts"
			ask "$server" retire || failed+=" $server"
		else
			say "Rolling back $server"
			ask "$server" rollback || failed+=" $server"
		fi
	done
	[[ -z "$failed" ]] || die "These servers did not roll back:$failed. Use SSH."
	say 'Rolled back on every server that ran the newest release.'
}

case "$ACTION" in
plan) plan_only ;;
deploy) deploy "${3:-}" "${4:-}" ;;
ship)
	ship_release "${3:-}" "${4:-}"
	# deploy.yml's wave steps read it (none for one server).
	[[ -z "${GITHUB_OUTPUT:-}" ]] || printf 'waves=%s\n' "$(cat "$WORK/wave-kinds")" >>"$GITHUB_OUTPUT"
	;;
wave) run_wave "${3:-}" "${4:-}" ;;
live) go_live "${3:-}" ;;
put-back) put_back "${3:-}" ;;
rollback) rollback ;;
*) die 'Usage: deploy-layout.sh plan|deploy|ship|wave|live|put-back|rollback <environment> …' ;;
esac
