#!/usr/bin/env bash
# Takes one copy of a part out of the edge's traffic, or puts it back, on one server (scaler design §3; the Release
# Console's Take out and Put back): the Traffic workflow (.github/workflows/traffic.yml).
#
#   traffic-copy.sh <environment> <server> <copy> out|in      copy as Docker names it, such as saha-textile-api-2
#
# The server is one of this commit's layout's servers, reached exactly as a deploy reaches it: over its own Cloudflare
# Access tunnel with its deploy key, from its /servers/<name> folder in Infisical, or through the job's own SSH config
# for a one-server environment that has one. Its deploy user takes `traffic <copy> out|in` and two lines (who, why)
# and nothing else of it (docker/production/bin/receive-release.sh, bin/traffic.sh), after the environment's change
# lock and under the server's own; a copy whose part would be left with none taking traffic is refused there.
#
# Settings from the environment: WHO (the GitHub login that started it), WHY (the reason, kept in the server's
# status/traffic.json), REQUEST (the Release Console's id for the change, or empty: the run's name carries it),
# ACCESS_ID and ACCESS_SECRET (the Access service token), SSH_DIR (the one-server config, when the job wrote it), WORK
# (a private folder). Prints server and copy names and pass or fail only; the reason never reaches the log.
set -euo pipefail
umask 077

ENVIRONMENT="${1:?Usage: traffic-copy.sh <environment> <server> <copy> out|in}"
SERVER="${2:-}"
COPY="${3:-}"
DIRECTION="${4:-}"
fail() {
	printf 'FAILED: %s\n' "$1" >&2
	exit 1
}
[[ "$SERVER" =~ ^[a-z](-?[a-z0-9])*$ ]] || fail 'Name the server as the layout names it.'
[[ "$COPY" =~ ^[a-z][a-z0-9-]{1,62}$ ]] || fail 'Name the copy as Docker names it, such as saha-textile-api-2.'
[[ "$DIRECTION" == out || "$DIRECTION" == in ]] || fail 'Say out or in.'
[[ "${WHO:-}" =~ ^[A-Za-z0-9][A-Za-z0-9._@-]{0,62}(\[bot\])?$ ]] || fail 'WHO is the GitHub login that started it.'
WHY="${WHY:-}"
((${#WHY} >= 3 && ${#WHY} <= 200)) && [[ "$WHY" != *[[:cntrl:]]* ]] || fail 'Say why in one line of 3 to 200 characters.'
[[ -z "${REQUEST:-}" || "$REQUEST" =~ ^[0-9a-f]{12}$ ]] || fail "The request is the Release Console's own 12-character id."
# shellcheck source=layout-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/layout-lib.sh"

[[ " ${SERVERS[*]} " == *" $SERVER "* ]] || die "The $ENVIRONMENT layout has no server $SERVER."
# Several servers, or one without the job's own config: the server's /servers folder gives the way in.
if ((${#SERVERS[@]} > 1)) || [[ ! -s "${SSH_DIR:-}/config" ]]; then
	"${PLAN[@]}" gather "$ENVIRONMENT" --private "$PRIVATE" >/dev/null
	grep -qxF "Host $SERVER" "$PRIVATE/ssh/config" || die "/servers/$SERVER in Infisical does not say how to reach it."
fi
say "Taking $COPY on $SERVER $([[ "$DIRECTION" == out ]] && echo 'out of' || echo 'back into') traffic"
# A copy taken out finishes what it holds; one put back is checked ready first. TRAFFIC_SECONDS (5 minutes) bounds it.
ask_within "${TRAFFIC_SECONDS:-300}" "$SERVER" "$(printf 'traffic %s %s\n%s\n%s' "$COPY" "$DIRECTION" "$WHO" "$WHY")" ||
	die "$SERVER did not take $COPY $([[ "$DIRECTION" == out ]] && echo 'out of' || echo 'back into') traffic."
say "$COPY on $SERVER is $([[ "$DIRECTION" == out ]] && echo 'out of' || echo 'back in') traffic."
