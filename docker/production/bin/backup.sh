#!/usr/bin/env bash
# Encrypted backup to the private Spaces bucket: bin/backup.sh [release-folder] [nightly|now|safety]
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
#   safety    (bin/restore.sh, just before it replaces the data) the database alone, from the server the restore runs
#             on, read from the primary: the restore's way back.
# A database of several members is otherwise read from a secondary when there is one, so the primary keeps serving.
#
# A copy counts only once it is whole: its folder's `whole` mark is written last, after every step ended well. A step
# that fails, on either side of a pipe, ends the run there, and what it had sent stays without the mark: the restore, the
# check on the backup's age (bin/backup-check.sh) and the next nightly run pass it over.
#
# The month's first whole nightly copy is kept for a year as well, in monthly/, on whatever day it is made (keep_for_year).
source "$(dirname "${BASH_SOURCE[0]}")/env-lock.sh"

RELEASE="${1:-$(readlink "$SAHA_TEXTILE_ROOT/current")}"
MODE="${2:-nightly}"
SETTINGS="$RELEASE/secrets/api.env"
[[ -f "$SETTINGS" ]] || SETTINGS="$RELEASE/secrets/data.env"
SERVICES="$(release_services "$RELEASE")"
STAMP="${BACKUP_STAMP:-$(date -u +%Y-%m-%dT%H-%M-%SZ)}"
# A nightly copy this recent means the database was saved tonight.
RECENT_HOURS=20
SAVED=()
trap env_lock_release EXIT
if [[ "$MODE" != safety && -f "$RESTORING" ]]; then
	die 'A restore has not finished on this server, so its data is not saved: finish the restore first (bin/restore.sh).'
fi

upload() {
	ops "$RELEASE" sh -c 'set -o pipefail
		age -r "$BACKUP_AGE_RECIPIENT" | aws s3 cp - "s3://$BACKUP_BUCKET/$1" --endpoint-url "$BACKUP_ENDPOINT" --only-show-errors' sh "$1"
}

# Writes one of a copy's marks (<folder>/<name>), with what the copy holds; nothing secret in it.
mark() {
	ops "$RELEASE" sh -c 'printf "%s\n" "$2" | aws s3 cp - "s3://$BACKUP_BUCKET/$1" --endpoint-url "$BACKUP_ENDPOINT" --only-show-errors' sh "$1" "$2"
}

# The newest whole nightly copy of the database in the bucket, by its folder's time (2026-12-16T21-00-04Z), or nothing.
newest_nightly() {
	local listing
	listing="$(list_copies "$RELEASE")" || return 1
	whole_copies "$listing" database-nightly | sed -n 's#^daily/##p' | tail -n 1
}

# True when a restore, on whichever server, has shut the shop's login out of the database (bin/restore.sh): what is in it
# now is no copy to keep. Several members only: with one member the restore runs on this server.
restore_running() {
	local answer
	answer="$(mongo_js "$RELEASE" -e DATABASE="$1" -e APP_USER="$(sed -n 's/^MONGODB_USERNAME=//p' "$SETTINGS")" <<'JS'
const login = db.getSiblingDB(process.env.DATABASE).getUser(process.env.APP_USER);
print(login && login.roles.length === 0 ? 'restoring' : 'open');
JS
	)" || die 'The database did not answer whether a restore is running.'
	[[ "$answer" == *restoring* ]]
}

# The time RECENT_HOURS ago, written as the bucket's folders are.
recent_cutoff() {
	local then=$(($(date -u +%s) - RECENT_HOURS * 3600))
	date -u -d "@$then" +%Y-%m-%dT%H-%M-%SZ 2>/dev/null || date -u -r "$then" +%Y-%m-%dT%H-%M-%SZ
}

# True when this server saves the database now (see the top); says why when it does not.
database_turn() {
	local newest
	[[ "$MODE" != safety ]] || return 0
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
	newest="$(newest_nightly)" || die 'The backup bucket could not be read.'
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
	if [[ "$MODE" != safety ]] && in_member_set "$RELEASE" && restore_running "$DATABASE"; then
		die 'A restore of the database is running on another server, so it is not saved now.'
	fi
	say 'Backing up MongoDB'
	READ_FROM=secondaryPreferred
	[[ "$MODE" != safety ]] || READ_FROM=primary
	compose_for "$RELEASE" exec -T -e DATABASE="$DATABASE" -e MEMBERS="$(layout_value "$RELEASE" MONGO_MEMBERS)" \
		-e READ_FROM="$READ_FROM" mongo sh -c '
		umask 077
		printf "password: %s\n" "$(cat /run/secrets/mongo-root-password)" >/tmp/dump.yaml
		# Several members: the set by its members, read as READ_FROM says. One: this member.
		if [ -n "$MEMBERS" ]; then where="--host=rs0/$MEMBERS --readPreference=$READ_FROM"
		else where="--port=${MONGO_PORT:-27017}"; fi
		mongodump --quiet $where --config /tmp/dump.yaml --username "$(cat /run/secrets/mongo-root-username)" \
			--authenticationDatabase admin --db "$DATABASE" --gzip --archive
		status=$?
		rm -f /tmp/dump.yaml
		exit $status' | upload "daily/$STAMP/mongo.archive.gz.age"
	# The mark a later member's server finds tonight (nightly, several members only; nothing secret in it).
	if [[ "$MODE" == nightly ]] && in_member_set "$RELEASE"; then
		mark "daily/$STAMP/database-nightly" 'the database, saved at night'
	fi
	SAVED+=(mongo.archive.gz.age)
fi

# Redis from its main only: with standbys (several servers), a server whose Redis follows another saves nothing of it.
redis_main() {
	[[ "$(compose_for "$RELEASE" exec -T redis sh -c \
		'REDISCLI_AUTH="$(cat /run/secrets/redis-password)" redis-cli -p "${REDIS_PORT:-6379}" --no-auth-warning INFO replication' |
		tr -d '\r' | sed -n 's/^role://p')" != slave ]] && return 0
	say "This server's Redis is a standby: the main's server saves Redis."
	return 1
}

if [[ "$MODE" != safety && "$SERVICES" == *' redis '* ]] && redis_main; then
	say 'Backing up Redis'
	compose_for "$RELEASE" exec -T redis sh -c \
		'REDISCLI_AUTH="$(cat /run/secrets/redis-password)" redis-cli -p "${REDIS_PORT:-6379}" --no-auth-warning --rdb - 2>/dev/null' |
		upload "daily/$STAMP/redis.rdb.age"
	SAVED+=(redis.rdb.age)
fi

if ((${#SAVED[@]} == 0)); then
	say 'Nothing for this server to save this time.'
	exit 0
fi

# Every step above ended well (one that fails ends the run): the copy counts from here.
mark "daily/$STAMP/whole" "${SAVED[*]}"

# The nightly's age is what the watch counts: a safety copy, of the database a restore is about to replace, is none. The
# copy is whole here, so it counts whatever becomes of the monthly one below.
if [[ "$MODE" != safety ]]; then
	mkdir -p "$SAHA_TEXTILE_ROOT/status"
	printf '%s\n' "$STAMP" >"$SAHA_TEXTILE_ROOT/status/last-backup"
fi

# True when this copy is to be the month's: a whole nightly copy, on whatever day, of a month that has none yet, so a
# backup that failed on the 1st, or a server that was off, leaves no month without one. The month is the one in the
# copies' own names (UTC). Each server saves only what it runs, so every part is looked for by itself, in the whole
# monthly copies of that month: one server's copy never stands for a part only another server saves, and two servers
# that save the database in turn keep it once. At night the server that saved the database still holds the `backup` lock
# here, so no other one looks at the same time. A copy before a change is kept on the 1st only, by the same look; a safety
# copy never.
keep_for_year() {
	local listing part
	[[ "$MODE" == nightly || ("$MODE" != safety && "${STAMP:8:2}" == 01) ]] || return 1
	if ! listing="$(list_copies "$RELEASE" 2>/dev/null)"; then
		say 'The backup bucket could not be listed, so the monthly copy is still to be made: the next nightly backup tries again.'
		return 1
	fi
	for part in "${SAVED[@]}"; do
		[[ "$(whole_copies "$listing" "$part")" == *"monthly/${STAMP:0:7}-"* ]] || return 0
	done
	return 1
}

# Lifecycle rules expire each prefix by age: 30 days for daily, a year for monthly. The monthly copy stays as made: it is
# never written again, and its mark, too, comes once its files are there. A copying that fails ends the run as failed, so
# the console tells of it, and leaves no mark: the next nightly backup makes the month's copy. --copy-props none: a large
# file is copied in parts without asking for its tags, which it has none of and Spaces does not document.
if keep_for_year; then
	say 'Keeping the monthly copy'
	ops "$RELEASE" sh -c 'aws s3 cp "s3://$BACKUP_BUCKET/daily/$1/" "s3://$BACKUP_BUCKET/monthly/$1/" --recursive --exclude whole --copy-props none --endpoint-url "$BACKUP_ENDPOINT" --only-show-errors' sh "$STAMP"
	mark "monthly/$STAMP/whole" "${SAVED[*]}"
fi
say "Backup finished: $STAMP"
