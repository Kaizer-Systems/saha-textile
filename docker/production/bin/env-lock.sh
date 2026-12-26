#!/usr/bin/env bash
# The environment's locks (F-GLOBAL-LOCK, F-BACKUP-ONCE): sourced by receive-release.sh, from the live release, for
# the change lock `environment` that every deploy, wave, undo, retire, rollback, restart, scale, traffic change and move
# takes before this server's own lock, and by backup.sh for `backup`. Both live in the API's database, behind its
# operations address (POST /ops/locks/<name>/take|renew|release on http://api:4000, the API's OPS_TOKEN as a bearer
# key): one holder at a time across every server, each lock lapsing by itself at its until time, so a run that dies
# never keeps it. A run holds it for ENV_LOCK_TTL seconds (120), renewed every third of that while it runs, and gives
# it back when it ends.
#
# The calls go from the release's tools container (curl) over the private network, where the API answers by its name
# (every server of a layout reaches it through its link). The key and the request's body pass on standard input, never
# on a command line. With no key in the release (secrets/ops-lock.env), an API without the address (404), or one that
# cannot be reached, there is no environment lock to take: a line says so and the server's own lock still holds, so a
# broken API never blocks the deploy or the restart that mends it. Prints names and steps only, never the key or a
# lock's token.
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

ENV_LOCK_TTL="${ENV_LOCK_TTL:-120}"
ENV_LOCK_POLL="${ENV_LOCK_POLL:-10}"
# The lock this run holds: its name, the release whose tools container calls, its token, the renewing process.
ENV_LOCK_NAME=''
ENV_LOCK_RELEASE=''
ENV_LOCK_TOKEN=''
ENV_LOCK_RENEWER=''
# The renewer's warnings, shown when the lock is given back: it writes to a file, never to this run's output, so
# nothing it leaves running keeps the deploy's connection open.
ENV_LOCK_NOTES=''
# Who holds it when a take is refused, in words: "<holder> (<kind>) until <time>".
ENV_LOCK_HELD=''

# The operations key <release> carries for the locks, or nothing.
ops_lock_key() {
	[[ -f "$1/secrets/ops-lock.env" ]] || return 0
	sed -n 's/^OPS_TOKEN=//p' "$1/secrets/ops-lock.env" | tail -n 1
}

# One call to the API's operations address: <method> <path> with a JSON <body> (none for a GET); prints the answer's
# body, then its status on a line of its own (000 when the API was not reached). The body holds no quote or backslash
# but the JSON's own (names, tokens, base64). On a layout of several servers the call names its server: the API counts
# each server's calls on their own (apps/api/src/ops/ops-key.ts).
ops_call() {
	local release="$1" method="$2" path="$3" body="${4:-}" server
	server="$(layout_value "$release" LAYOUT_SERVER)"
	{
		printf 'header = "Authorization: Bearer %s"\nheader = "Content-Type: application/json"\n' "$(ops_lock_key "$release")"
		[[ -z "$server" ]] || printf 'header = "X-Ops-Server: %s"\n' "$server"
		[[ -z "$body" ]] || printf 'data = "%s"\n' "${body//\"/\\\"}"
	} | compose_for "$release" --profile ops run --rm --no-deps -T ops curl --silent --max-time 20 --config - \
		--write-out '\n%{http_code}' --request "$method" "http://api:4000$path" 2>/dev/null
}

# One call to /ops/locks/<name>/<action>.
lock_call() {
	ops_call "$1" POST "/ops/locks/$2/$3" "$4"
}

# One text field of a JSON answer (holder, kind, until, token), or nothing (null, or absent).
json_field() {
	printf '%s' "$1" | sed -n "s/.*\"$2\":\"\([^\"]*\)\".*/\1/p" | head -n 1
}

# The name a run holds a lock under: this server, the kind of change, who asked (a person's login or the scaler) when
# known, and this run's own process, so two runs on one server never share it.
env_lock_holder() {
	local server holder
	server="$(layout_value "$1" LAYOUT_SERVER)"
	[[ -n "$server" ]] || server="$(hostname 2>/dev/null || printf server)"
	holder="$(printf '%s' "$server:$2${3:+:$3}:$$" | tr -c 'A-Za-z0-9._:@/-' '-')"
	# Cut by the shell, not by `cut`: GNU cut ends its output with a line break of its own, BSD cut does not, and the
	# name is the same text on every system.
	printf '%s' "${holder:0:160}"
}

# Renews the lock every third of its time while <parent> runs; stops when the lock is lost, the parent is gone, or it
# is told to (its wait ends with it).
env_lock_renewer() {
	local release="$1" name="$2" token="$3" parent="$4" answer sleeper=''
	trap '[[ -z "$sleeper" ]] || kill "$sleeper" 2>/dev/null; exit 0' TERM
	while true; do
		sleep $((ENV_LOCK_TTL / 3)) &
		sleeper=$!
		wait "$sleeper" || true
		kill -0 "$parent" 2>/dev/null || return 0
		answer="$(lock_call "$release" "$name" renew "{\"token\":\"$token\",\"ttlSeconds\":$ENV_LOCK_TTL}")" || true
		case "${answer##*$'\n'}" in
		200) ;;
		409)
			warn "The $name lock lapsed while this change ran: another change may start before it ends."
			return 0
			;;
		*) warn "The $name lock could not be renewed this time." ;;
		esac
	done
}

# Takes the environment's <name> lock for <kind> as <holder>, asking again every ENV_LOCK_POLL seconds for up to
# <wait> seconds while another run holds it. Answers 0 when this run holds it, or when there is no lock to take; 1 when
# another run holds it, with ENV_LOCK_HELD saying who.
env_lock_take() {
	local release="$1" name="$2" kind="$3" holder="$4" wait="$5" waited=0 answer code body
	[[ -n "$(ops_lock_key "$release")" ]] || return 0
	while true; do
		answer="$(lock_call "$release" "$name" take "{\"holder\":\"$holder\",\"kind\":\"$kind\",\"ttlSeconds\":$ENV_LOCK_TTL}")" || true
		code="${answer##*$'\n'}"
		body="${answer%$'\n'*}"
		case "$code" in
		200)
			ENV_LOCK_NAME="$name"
			ENV_LOCK_RELEASE="$release"
			ENV_LOCK_TOKEN="$(json_field "$body" token)"
			ENV_LOCK_NOTES="$(mktemp)"
			# Without the server's own lock (file descriptor 9): a renewer that outlives its run never keeps it.
			env_lock_renewer "$release" "$name" "$ENV_LOCK_TOKEN" "$$" >/dev/null 2>"$ENV_LOCK_NOTES" 9>&- &
			ENV_LOCK_RENEWER=$!
			say "The $name lock is held for this change"
			return 0
			;;
		409) ENV_LOCK_HELD="$(json_field "$body" holder) ($(json_field "$body" kind)) until $(json_field "$body" until)" ;;
		429) ENV_LOCK_HELD="nobody known: the API's operations address is busy" ;;
		404)
			say "The $name lock is not set up in the API: this server's own lock only."
			return 0
			;;
		*)
			warn "The $name lock could not be reached (answer ${code:-none}): this server's own lock only."
			return 0
			;;
		esac
		((waited < wait)) || return 1
		sleep "$ENV_LOCK_POLL"
		waited=$((waited + ENV_LOCK_POLL))
	done
}

# Gives the lock back (a lock this run does not hold changes nothing). For the run's exit trap.
env_lock_release() {
	[[ -n "$ENV_LOCK_TOKEN" ]] || return 0
	kill "$ENV_LOCK_RENEWER" 2>/dev/null || true
	lock_call "$ENV_LOCK_RELEASE" "$ENV_LOCK_NAME" release "{\"token\":\"$ENV_LOCK_TOKEN\"}" >/dev/null || true
	cat "$ENV_LOCK_NOTES" >&2 2>/dev/null || true
	rm -f "$ENV_LOCK_NOTES"
	ENV_LOCK_TOKEN=''
	ENV_LOCK_RENEWER=''
}
