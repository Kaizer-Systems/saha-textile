#!/usr/bin/env bash
# Changes how many copies of one part run in an environment, without a deploy (droplet brief SC4, SC5): the Scale
# workflow (.github/workflows/scale.yml), started by hand or by the Release Console's Copies panel.
#
#   scale-part.sh <environment> <part> <copies>       part: shop, api, admin or worker; copies 1 to 4
#
# The server is the one this commit's layout puts the part on, reached exactly as a deploy reaches it: over its own
# Cloudflare Access tunnel with its deploy key, from its /servers/<name> folder in Infisical, or through the job's own
# SSH config for a one-server environment that has one. Its deploy user takes `scale <part> <copies>` and three lines
# (who, why, the request) and nothing else of it (docker/production/bin/receive-release.sh, bin/scale.sh), under the
# server's lock.
#
# Settings from the environment: WHO (the GitHub login that started it), WHY (the reason, kept in the server's
# status/scale.json), REQUEST (the Release Console's id for the change, or empty), ACCESS_ID and ACCESS_SECRET (the
# Access service token), SSH_DIR (the one-server config, when the job wrote it), WORK (a private folder). Prints server
# and part names and pass or fail only; the reason never reaches the log.
set -euo pipefail
umask 077

ENVIRONMENT="${1:?Usage: scale-part.sh <environment> <part> <copies>}"
PART="${2:-}"
COPIES="${3:-}"
fail() {
	printf 'FAILED: %s\n' "$1" >&2
	exit 1
}
[[ "$PART" =~ ^(shop|api|admin|worker)$ ]] || fail 'Name the part: shop, api, admin or worker.'
[[ "$COPIES" =~ ^[1-4]$ ]] || fail 'Copies are a whole number from 1 to 4.'
[[ "${WHO:-}" =~ ^[A-Za-z0-9][A-Za-z0-9._@-]{0,62}(\[bot\])?$ ]] || fail 'WHO is the GitHub login that started it.'
WHY="${WHY:-}"
((${#WHY} >= 3 && ${#WHY} <= 200)) && [[ "$WHY" != *[[:cntrl:]]* ]] || fail 'Say why in one line of 3 to 200 characters.'
[[ -z "${REQUEST:-}" || "$REQUEST" =~ ^[0-9a-f]{12}$ ]] || fail "The request is the Release Console's own 12-character id."
# shellcheck source=layout-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/layout-lib.sh"

SERVER="$("${PLAN[@]}" where "$ENVIRONMENT" "$PART")" || die "The $ENVIRONMENT layout does not run $PART."
# Several servers, or one without the job's own config: the server's /servers folder gives the way in.
if ((${#SERVERS[@]} > 1)) || [[ ! -s "${SSH_DIR:-}/config" ]]; then
	"${PLAN[@]}" gather "$ENVIRONMENT" --private "$PRIVATE" >/dev/null
	grep -qxF "Host $SERVER" "$PRIVATE/ssh/config" || die "/servers/$SERVER in Infisical does not say how to reach it."
fi
say "Scaling $PART on $SERVER to $COPIES"
# Each new copy may take up to 3 minutes to get ready; SCALE_SECONDS (15 minutes) bounds the whole change.
ask_within "${SCALE_SECONDS:-900}" "$SERVER" "$(printf 'scale %s %s\n%s\n%s\n%s' "$PART" "$COPIES" "$WHO" "$WHY" "${REQUEST:-}")" ||
	die "$SERVER did not scale $PART to $COPIES."
say "Scaled $PART on $SERVER to $COPIES."
