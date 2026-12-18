#!/usr/bin/env bash
# Encrypted backup to the private Spaces bucket: bin/backup.sh [release-folder] [nightly|now]
#
# age uses a public key here, so this server can write backups and never read one back. Search is
# not saved because it rebuilds from MongoDB, and media already lives in Spaces. With a layout (Servers
# Anywhere brief A) each server saves what it runs: Redis where Redis runs, and the database once per database
# (F-BACKUP-ONCE), however many of its members run here and elsewhere:
#   nightly   (the nightly timer, the default) under the environment's `backup` lock (bin/env-lock.sh), so of the
#             members whose servers run it at the same hour one saves the database and the others say who does; in a
#             database of several members, not again when a nightly copy from the last 20 hours is in the bucket.
#   now       (before a production deploy or a move) the safety copy, taken by the layout's first member's server
#             only, or by the one member's.
# A database of several members is read from a secondary when there is one, so the primary keeps serving.
source "$(dirname "${BASH_SOURCE[0]}")/env-lock.sh"

RELEASE="${1:-$(readlink "$SAHA_TEXTILE_ROOT/current")}"
MODE="${2:-nightly}"
SETTINGS="$RELEASE/secrets/api.env"
[[ -f "$SETTINGS" ]] || SETTINGS="$RELEASE/secrets/data.env"
SERVICES="$(release_services "$RELEASE")"
STAMP="$(date -u +%Y-%m-%dT%H-%M-%SZ)"
# A nightly copy this recent means the database was saved tonight.
RECENT_HOURS=20
SAVED=0
trap env_lock_release EXIT

upload() {
	ops "$RELEASE" sh -c 'age -r "$BACKUP_AGE_RECIPIENT" | aws s3 cp - "s3://$BACKUP_BUCKET/$1" --endpoint-url "$BACKUP_ENDPOINT" --only-show-errors' sh "$1"
}

# The newest nightly copy of the database in the bucket, by its folder's time (2026-12-16T21-00-04Z), or nothing.
newest_nightly() {
	ops "$RELEASE" sh -c 'aws s3 ls "s3://$BACKUP_BUCKET/daily/" --recursive --endpoint-url "$BACKUP_ENDPOINT"' |
		sed -n 's#.*daily/\([^/]*\)/database-nightly$#\1#p' | sort | tail -n 1
}

# The time RECENT_HOURS ago, written as the bucket's folders are.
recent_cutoff() {
	local then=$(($(date -u +%s) - RECENT_HOURS * 3600))
	date -u -d "@$then" +%Y-%m-%dT%H-%M-%SZ 2>/dev/null || date -u -r "$then" +%Y-%m-%dT%H-%M-%SZ
}

# True when this server saves the database now (see the top); says why when it does not.
database_turn() {
	local newest
	if [[ "$MODE" != nightly ]]; then
		in_member_set "$RELEASE" || return 0
		[[ "$(database_members "$RELEASE" | head -n 1)" == "$(layout_value "$RELEASE" MONGO_MEMBER_HOST)" ]] && return 0
		say "The database's first member's server saves it before the change; not this one."
		return 1
	fi
	if ! env_lock_take "$RELEASE" backup backup "$(env_lock_holder "$RELEASE" backup)" 0; then
		say "Another server is saving the database: $ENV_LOCK_HELD."
		return 1
	fi
	in_member_set "$RELEASE" || return 0
	newest="$(newest_nightly)"
	if [[ -n "$newest" && ! "$newest" < "$(recent_cutoff)" ]]; then
		say "The database was saved tonight already ($newest)."
		return 1
	fi
}

# The shop's database only. Users stay out, so a restore on another server keeps that server's
# passwords. MongoDB allows a point-in-time oplog only for a whole-server dump, so a write landing
# during the few seconds of a night-time dump may be caught half-way; the next night fixes it.
if [[ "$SERVICES" == *' mongo '* ]] && database_turn; then
	DATABASE="$(sed -n 's/^MONGODB_DB_NAME=//p' "$SETTINGS")"
	say 'Backing up MongoDB'
	compose_for "$RELEASE" exec -T -e DATABASE="$DATABASE" -e MEMBERS="$(layout_value "$RELEASE" MONGO_MEMBERS)" mongo sh -c '
		umask 077
		printf "password: %s\n" "$(cat /run/secrets/mongo-root-password)" >/tmp/dump.yaml
		# Several members: the set by its members, read from a secondary when there is one. One: this member.
		if [ -n "$MEMBERS" ]; then where="--host=rs0/$MEMBERS --readPreference=secondaryPreferred"
		else where="--port=${MONGO_PORT:-27017}"; fi
		mongodump --quiet $where --config /tmp/dump.yaml --username "$(cat /run/secrets/mongo-root-username)" \
			--authenticationDatabase admin --db "$DATABASE" --gzip --archive
		status=$?
		rm -f /tmp/dump.yaml
		exit $status' | upload "daily/$STAMP/mongo.archive.gz.age"
	# The mark a later member's server finds tonight (nightly, several members only; nothing secret in it).
	if [[ "$MODE" == nightly ]] && in_member_set "$RELEASE"; then
		ops "$RELEASE" sh -c 'printf "" | aws s3 cp - "s3://$BACKUP_BUCKET/daily/$1/database-nightly" --endpoint-url "$BACKUP_ENDPOINT" --only-show-errors' sh "$STAMP"
	fi
	SAVED=1
fi

# Redis from its main only: with standbys (several servers), a server whose Redis follows another saves nothing of it.
redis_main() {
	[[ "$(compose_for "$RELEASE" exec -T redis sh -c \
		'REDISCLI_AUTH="$(cat /run/secrets/redis-password)" redis-cli -p "${REDIS_PORT:-6379}" --no-auth-warning INFO replication' |
		tr -d '\r' | sed -n 's/^role://p')" != slave ]] && return 0
	say "This server's Redis is a standby: the main's server saves Redis."
	return 1
}

if [[ "$SERVICES" == *' redis '* ]] && redis_main; then
	say 'Backing up Redis'
	compose_for "$RELEASE" exec -T redis sh -c \
		'REDISCLI_AUTH="$(cat /run/secrets/redis-password)" redis-cli -p "${REDIS_PORT:-6379}" --no-auth-warning --rdb - 2>/dev/null' |
		upload "daily/$STAMP/redis.rdb.age"
	SAVED=1
fi

if [[ "$SAVED" == 0 ]]; then
	say 'Nothing for this server to save this time.'
	exit 0
fi

# Lifecycle rules expire each prefix by age: 30 days for daily, a year for monthly.
if [[ "$(date -u +%d)" == 01 ]]; then
	say 'Keeping the monthly copy'
	ops "$RELEASE" sh -c 'aws s3 cp "s3://$BACKUP_BUCKET/daily/$1/" "s3://$BACKUP_BUCKET/monthly/$1/" --recursive --endpoint-url "$BACKUP_ENDPOINT" --only-show-errors' sh "$STAMP"
fi

mkdir -p "$SAHA_TEXTILE_ROOT/status"
printf '%s\n' "$STAMP" >"$SAHA_TEXTILE_ROOT/status/last-backup"
say "Backup finished: $STAMP"
