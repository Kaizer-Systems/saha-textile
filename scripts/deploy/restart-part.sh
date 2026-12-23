#!/usr/bin/env bash
# Restarts one part on one server of an environment: the Release Console's Restart (Servers Anywhere brief D2.4, D2.7,
# P4, P10; owner, 7 Dec 2026), run by the deploy workflow's `restart` action (.github/workflows/deploy.yml).
#
#   restart-part.sh <environment> <server> <part>      part: a service (`worker`) or one copy of it (`api-2`)
#
# The server is reached exactly as a deploy reaches it: over its own Cloudflare Access tunnel with its deploy key, from
# its /servers/<name> folder in Infisical, or through the job's own SSH config for a one-server environment that has
# one. Its deploy user takes `restart <part>` and nothing else of it (docker/production/bin/receive-release.sh), and
# restarts only a service of its live release. The server must be one of the environment's layout, from this commit.
#
# Settings from the environment: ACCESS_ID and ACCESS_SECRET (the Access service token), SSH_DIR (the one-server
# config, when the job wrote it), WORK (a private folder). Prints server and part names and pass or fail only.
set -euo pipefail
umask 077

ENVIRONMENT="${1:?Usage: restart-part.sh <environment> <server> <part>}"
SERVER="${2:-}"
PART="${3:-}"
if [[ ! "$SERVER" =~ ^[a-z0-9][a-z0-9._-]{0,62}$ ]]; then
	printf 'FAILED: %s\n' 'Name the server as the layout names it.' >&2
	exit 1
fi
if [[ ! "$PART" =~ ^[a-z][a-z0-9-]{0,62}$ ]]; then
	printf 'FAILED: %s\n' 'Name the part: a service, or one copy of it.' >&2
	exit 1
fi
# shellcheck source=layout-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/layout-lib.sh"

[[ " ${SERVERS[*]} " == *" $SERVER "* ]] || die "$SERVER is not a server of the $ENVIRONMENT layout."
# Several servers, or one without the job's own config: the server's /servers folder gives the way in.
if ((${#SERVERS[@]} > 1)) || [[ ! -s "${SSH_DIR:-}/config" ]]; then
	"${PLAN[@]}" gather "$ENVIRONMENT" --private "$PRIVATE" >/dev/null
	grep -qxF "Host $SERVER" "$PRIVATE/ssh/config" || die "/servers/$SERVER in Infisical does not say how to reach it."
fi
say "Restarting $PART on $SERVER"
# A restart is minutes: each copy in turn, the next once the last is ready. RESTART_SECONDS (15 minutes) bounds it.
ask_within "${RESTART_SECONDS:-900}" "$SERVER" "restart $PART" || die "$SERVER did not restart $PART."
say "Restarted $PART on $SERVER."
