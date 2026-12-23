#!/usr/bin/env bash
# Restores MongoDB from one backup: bin/restore.sh <backup-stamp> <age-identity-file>
# Rebuilds the search index only:    bin/restore.sh search
#
# The private key belongs in the password manager, never on a server, so bring it for the restore
# and delete it after. This replaces the data, so CONFIRM_REPLACE_DATA=yes must be set. Only the
# shop's database is in a backup, so this server's database users are left as they are. The Redis file is kept for hand recovery: scheduled jobs recreate
# themselves, and a rebuilt search index comes straight from MongoDB.
#
# With a layout (Servers Anywhere brief A) the restore runs on a server that runs MongoDB, whatever else it runs:
# the database's name comes from the API's settings where the server has them and from secrets/data.env on a
# data-only server (as bin/backup.sh reads it), and a database of several members is restored through the set, so the
# write goes to the primary wherever it is. The search index is rebuilt by an API copy: here when this server runs
# one, otherwise with `restore.sh search` on a server that does, which this script says when it ends.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

USAGE='Usage: restore.sh <backup-stamp> <age-identity-file>, or restore.sh search'
RELEASE="$(readlink "$SAHA_TEXTILE_ROOT/current")"
SERVICES="$(release_services "$RELEASE")"

rebuild_search() {
	say 'Rebuilding the search index'
	exec_one "$RELEASE" api node dist/rebuild-search-index.js >/dev/null
}

if [[ "${1:-}" == search ]]; then
	[[ "$SERVICES" == *' api '* ]] || die 'This server runs no API copy: run restore.sh search on a server that does.'
	rebuild_search
	say 'Search index rebuilt'
	exit 0
fi

STAMP="${1:?$USAGE}"
IDENTITY="${2:?$USAGE}"
[[ "${CONFIRM_REPLACE_DATA:-}" == yes ]] || die 'Set CONFIRM_REPLACE_DATA=yes: this replaces the database.'
[[ -s "$IDENTITY" ]] || die 'The identity file is missing.'
[[ "$SERVICES" == *' mongo '* ]] || die 'This server runs no database: run the restore on a server that runs MongoDB.'
SETTINGS="$RELEASE/secrets/api.env"
[[ -f "$SETTINGS" ]] || SETTINGS="$RELEASE/secrets/data.env"
[[ -f "$SETTINGS" ]] || die 'This release has neither secrets/api.env nor secrets/data.env: the database has no name to restore.'
DATABASE="$(sed -n 's/^MONGODB_DB_NAME=//p' "$SETTINGS" | tail -n 1)"
# Without a name the restore's filter would match every database in the archive.
[[ -n "$DATABASE" ]] || die "MONGODB_DB_NAME is not set in secrets/$(basename "$SETTINGS"): the database has no name to restore."

say 'Restoring MongoDB'
ops "$RELEASE" sh -c '
	umask 077
	identity="$(mktemp)"
	cat >"$identity"
	aws s3 cp "s3://$BACKUP_BUCKET/daily/$1/mongo.archive.gz.age" - --endpoint-url "$BACKUP_ENDPOINT" --only-show-errors |
		age -d -i "$identity"
	status=$?
	rm -f "$identity"
	exit $status' sh "$STAMP" <"$IDENTITY" |
	compose_for "$RELEASE" exec -T -e DATABASE="$DATABASE" -e MEMBERS="$(layout_value "$RELEASE" MONGO_MEMBERS)" mongo sh -c '
		umask 077
		printf "password: %s\n" "$(cat /run/secrets/mongo-root-password)" >/tmp/restore.yaml
		# Several members: the set by its members, so the write goes to its primary. One: this member.
		if [ -n "$MEMBERS" ]; then where="--host=rs0/$MEMBERS"
		else where="--port=${MONGO_PORT:-27017}"; fi
		mongorestore --quiet $where --config /tmp/restore.yaml --username "$(cat /run/secrets/mongo-root-username)" \
			--authenticationDatabase admin --gzip --archive --drop --nsInclude "$DATABASE.*"
		status=$?
		rm -f /tmp/restore.yaml
		exit $status'

if [[ "$SERVICES" == *' api '* ]]; then
	rebuild_search
	say 'Restore finished'
else
	say 'Restore finished: the database is back.'
	say 'This server runs no API copy, so the search index still shows the products as they were before.'
	say 'Rebuild it on a server that runs the API: sudo /opt/saha-textile/current/bin/restore.sh search'
fi
