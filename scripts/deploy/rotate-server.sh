#!/usr/bin/env bash
# Takes a server's address out of Cloudflare's DNS for the public names it serves, or puts it back: the Rotation
# workflow (.github/workflows/rotation.yml), started by hand or by the Release Console's Server rotation.
#
#   rotate-server.sh <environment> <server> out|in
#
# The server answers its own public address (receive-release.sh `address`, from its droplet's metadata), reached
# exactly as a deploy reaches it; the address stays in this script's memory and is handed to rotate-server.mjs in its
# environment, never printed. rotate-server.mjs then changes the zone's A records with the DNS-only token, and never
# removes the last address of a name.
#
# Settings from the environment: WHO (the GitHub login that started it), WHY (the reason: the run's form keeps it),
# REQUEST (the Release Console's id for the change, or empty), ACCESS_ID and ACCESS_SECRET (the Access service token),
# SSH_DIR (the one-server config, when the job wrote it), WORK (a private folder). Prints names and counts only.
set -euo pipefail
umask 077

ENVIRONMENT="${1:?Usage: rotate-server.sh <environment> <server> out|in}"
SERVER="${2:-}"
DIRECTION="${3:-}"
fail() {
	printf 'FAILED: %s\n' "$1" >&2
	exit 1
}
[[ "$ENVIRONMENT" =~ ^(production|staging|development)$ ]] || fail 'Name the environment: production, staging or development.'
[[ "$SERVER" =~ ^[a-z](-?[a-z0-9])*$ ]] || fail 'Name the server as the layout names it.'
[[ "$DIRECTION" == out || "$DIRECTION" == in ]] || fail 'Say out or in.'
[[ "${WHO:-}" =~ ^[A-Za-z0-9][A-Za-z0-9._@-]{0,62}(\[bot\])?$ ]] || fail 'WHO is the GitHub login that started it.'
WHY="${WHY:-}"
((${#WHY} >= 3 && ${#WHY} <= 200)) && [[ "$WHY" != *[[:cntrl:]]* ]] || fail 'Say why in one line of 3 to 200 characters.'
[[ -z "${REQUEST:-}" || "$REQUEST" =~ ^[0-9a-f]{12}$ ]] || fail "The request is the Release Console's own 12-character id."
# shellcheck source=layout-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/layout-lib.sh"

[[ " ${SERVERS[*]} " == *" $SERVER "* ]] || die "The $ENVIRONMENT layout has no server $SERVER."
if ((${#SERVERS[@]} > 1)) || [[ ! -s "${SSH_DIR:-}/config" ]]; then
	"${PLAN[@]}" gather "$ENVIRONMENT" --private "$PRIVATE" >/dev/null
	grep -qxF "Host $SERVER" "$PRIVATE/ssh/config" || die "/servers/$SERVER in Infisical does not say how to reach it."
fi
say "Taking $SERVER $([[ "$DIRECTION" == out ]] && echo 'out of' || echo 'back into') Cloudflare's rotation"
address="$(ask_within 60 "$SERVER" address 2>/dev/null)" || die "$SERVER did not say its public address."
SERVER_ADDRESS="$address" node "$ROOT/scripts/deploy/rotate-server.mjs" "$ENVIRONMENT" "$SERVER" "$DIRECTION"
