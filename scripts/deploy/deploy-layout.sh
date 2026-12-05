#!/usr/bin/env bash
# Deploys one release to an environment's servers as its layout places the parts (Servers Anywhere brief A5, A8),
# from the deploy job (.github/workflows/deploy.yml) or by hand on a runner signed in to Infisical.
#
#   deploy-layout.sh plan <environment>                               the plan only; nothing is touched
#   deploy-layout.sh deploy <environment> <release folder> <release id>
#   deploy-layout.sh rollback <environment>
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

deploy() {
	local release="${1:?Name the release folder.}" id="${2:?Name the release id.}" previous wave server failed=''
	[[ "$id" =~ ^[0-9]{8}-[0-9]{6}-[0-9a-f]{8}$ ]] || die 'The release id is not valid.'
	local images=()
	[[ -z "${IMAGES_FILE:-}" ]] || images=(--images "$IMAGES_FILE")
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
	# The servers a wave changed, in order, for putting back.
	local touched=()
	while read -r wave server; do
		[[ "$wave" == retire ]] && continue
		say "$wave: $server"
		[[ " ${touched[*]-} " == *" $server "* ]] || touched+=("$server")
		if ! ask "$server" "wave $id $wave"; then
			failed="$server ($wave)"
			break
		fi
	done <"$OUT/waves.txt"
	if [[ -n "$failed" ]]; then
		say "The $failed wave failed: putting back the servers that changed, in reverse order."
		for ((i = ${#touched[@]} - 1; i >= 0; i--)); do
			ask "${touched[i]}" "undo $id" || say "${touched[i]} could not be put back: use SSH."
		done
		die "The release did not go live. Every server that changed was put back."
	fi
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
rollback) rollback ;;
*) die 'Usage: deploy-layout.sh plan|deploy|rollback <environment> …' ;;
esac
