#!/usr/bin/env bash
# What deploy-layout.sh and move-part.sh share on the deploy runner (Servers Anywhere brief A5, A6): the layout's
# servers, SSH to each through its own Cloudflare Access tunnel, a release shipped to one server, and the facts the
# plan needs (Infisical's /servers folders, each server's own `status`, the layout the newest live release ran
# with). Sourced, never run, with ENVIRONMENT set. Prints server names and pass or fail only.
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PLAN=(node "$ROOT/scripts/deploy/plan-layout.mjs")
say() { printf '%s\n' "$*"; }
die() {
	printf 'FAILED: %s\n' "$*" >&2
	exit 1
}

: "${ENVIRONMENT:?set ENVIRONMENT before sourcing layout-lib.sh}"
WORK="${WORK:-$(mktemp -d)}"
mkdir -p "$WORK"
PRIVATE="$WORK/private"
OUT="$WORK/servers"

# The lines a command prints, into the array named first (bash 3.2, the Mac's, has no mapfile).
read_lines() {
	local name="$1" line
	shift
	eval "$name=()"
	while IFS= read -r line; do
		[[ -z "$line" ]] || eval "$name+=(\"\$line\")"
	done < <("$@")
}

# The servers of the environment's layout (from the commit being deployed).
read_lines SERVERS "${PLAN[@]}" servers "$ENVIRONMENT"
((${#SERVERS[@]} > 0)) || die 'The layout names no server.'

# SSH to one server: `server` through the job's own config with one server, else the server's own entry.
ssh_config() {
	if ((${#SERVERS[@]} == 1)) && [[ -s "${SSH_DIR:-}/config" ]]; then printf '%s' "$SSH_DIR/config"; else printf '%s' "$PRIVATE/ssh/config"; fi
}
host_of() {
	if ((${#SERVERS[@]} == 1)) && [[ -s "${SSH_DIR:-}/config" ]]; then printf 'server'; else printf '%s' "$1"; fi
}
# One request line to one server; its answer on standard output.
# Every request to a server ends: a dead connection within about three minutes (keepalives), a hung one after its
# own bound, so a stuck wave fails instead of waiting for the run to be cancelled. `ask` gives a request
# ASK_TIMEOUT_SECONDS (30 minutes unless set), the bound of a deploy's wave; `ask_within <seconds>` gives one the bound
# that fits it: far longer for what runs long by design (a data move's backup, a search rebuild), shorter for what
# should end sooner (a restart, a readiness check).
SSH_ALIVE=(-o ConnectTimeout=60 -o ServerAliveInterval=30 -o ServerAliveCountMax=6)
ask_within() {
	printf '%s\n' "$3" | timeout "$1" ssh "${SSH_ALIVE[@]}" -F "$(ssh_config)" "$(host_of "$2")"
}
ask() {
	ask_within "${ASK_TIMEOUT_SECONDS:-1800}" "$1" "$2"
}
# One release folder to one server, with the job's GHCR sign-in for its pulls.
ship() {
	local server="$1" folder="$2" id="$3"
	{
		printf 'release %s\n%s\n%s\n' "$id" "${GHCR_USER:?}" "${GHCR_TOKEN:?}"
		tar -C "$folder" -czf - .
	} | timeout "${ASK_TIMEOUT_SECONDS:-1800}" ssh "${SSH_ALIVE[@]}" -F "$(ssh_config)" "$(host_of "$server")"
}

# Facts for several servers: Infisical's folders (gather), then each server's own answer, and the layout the
# newest live release ran with (the previous layout: what moves, what forwards, which servers leave). A server of
# the previous layout that is not in this one is reached too: it forwards, stops its parts, or rolls back.
ALL_SERVERS=()
gather_facts() {
	local server newest='' newest_server='' answer current extra=()
	"${PLAN[@]}" gather "$ENVIRONMENT" --private "$PRIVATE"
	mkdir -p "$PRIVATE/status"
	ALL_SERVERS=("${SERVERS[@]}")
	status_of "${SERVERS[@]}"
	for server in "${SERVERS[@]}"; do
		current="$(sed -n 's/^current //p' "$PRIVATE/status/$server.txt")"
		if [[ -n "$current" && "$current" != none && "$current" > "$newest" ]]; then newest="$current"; fi
	done
	# Any server that runs the newest release can say which layout it ran with.
	for server in "${SERVERS[@]}"; do
		[[ -n "$newest" && "$(sed -n 's/^current //p' "$PRIVATE/status/$server.txt")" == "$newest" ]] || continue
		if ask "$server" layout >"$PRIVATE/previous.yaml" 2>/dev/null; then
			newest_server="$server"
			break
		fi
	done
	if [[ -n "$newest_server" ]]; then
		say "The previous layout is the one $newest_server's live release ran with."
		read_lines extra not_in_layout
		if ((${#extra[@]} > 0)); then
			"${PLAN[@]}" gather "$ENVIRONMENT" --layout "$PRIVATE/previous.yaml" --private "$WORK/private-previous" >/dev/null
			cat "$WORK/private-previous/ssh/config" >>"$PRIVATE/ssh/config"
			ALL_SERVERS+=("${extra[@]}")
			status_of "${extra[@]}"
		fi
	else
		rm -f "$PRIVATE/previous.yaml"
	fi
}

# Each server's own answer to `status`, kept for the plan (unreachable when it does not answer).
status_of() {
	local server answer
	for server in "$@"; do
		if answer="$(ask "$server" status 2>/dev/null)"; then
			printf '%s\n' "$answer" >"$PRIVATE/status/$server.txt"
		else
			printf 'unreachable\n' >"$PRIVATE/status/$server.txt"
			say "$server did not answer."
		fi
	done
}

# The previous layout's servers that this layout does not name.
not_in_layout() {
	"${PLAN[@]}" servers "$ENVIRONMENT" --layout "$PRIVATE/previous.yaml" | grep -vxF -f <(printf '%s\n' "${SERVERS[@]}") || true
}

previous_option() {
	[[ -s "$PRIVATE/previous.yaml" ]] && printf -- '--previous\n%s\n' "$PRIVATE/previous.yaml"
	return 0
}

