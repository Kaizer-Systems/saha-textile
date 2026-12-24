#!/usr/bin/env bash
# Restores MongoDB from one backup: bin/restore.sh <backup-stamp> <age-identity-file>
# Rebuilds the search index only:    bin/restore.sh search
# On the other servers of a layout:  bin/restore.sh pause    before a restore, and
#                                    bin/restore.sh resume   once it has finished
#
# The private key belongs in the password manager, never on a server, so bring it for the restore and delete it after.
# This replaces the data, so CONFIRM_REPLACE_DATA=yes must be set. A backup holds the shop's database alone, so this
# server's database logins stay as they are. The Redis file is kept for hand recovery: scheduled jobs recreate
# themselves, and a rebuilt search index comes straight from MongoDB.
#
#   1. The copy (from daily/, else monthly/) is downloaded, decrypted and read to its end by MongoDB's own tool, which
#      fails on one that is cut short. Until then nothing has changed and the shop keeps serving.
#   2. The environment's change lock and this server's own are taken, so no deploy, restart, scale or reboot runs beside
#      it. The app copies stop (visitors see the back-in-a-moment page), and the shop's login is shut out of the
#      database, so apps on another server cannot write to it either.
#   3. A safety copy of the database as it stands goes to the bucket (bin/backup.sh, mode `safety`).
#   4. The database is replaced: what is in it goes first, so nothing newer than the copy stays between its data.
#   5. The login is let in again, the live release's steps bring the older data up to the release (a step the copy's day
#      did not know runs now), every part starts and is checked (bin/boot.sh), and the search index is rebuilt.
#
# A run that stops before step 4 starts the apps again: nothing was changed. One that stops in it leaves the apps stopped,
# whatever happens to the server (the file `restoring`), and says how to put the safety copy back.
#
# Only a copy marked whole is restored (bin/backup.sh). One from before copies were marked is restored with a warning; a
# later one with no mark is a backup that failed, and needs CONFIRM_COPY_NOT_WHOLE=yes. CONFIRM_NO_SAFETY_COPY=yes goes on
# without step 3, for a database that can no longer be read or a bucket that takes nothing.
#
# With a layout (Servers Anywhere brief A) the restore runs on a server that runs MongoDB, whatever else it runs:
# the database's name comes from the API's settings where the server has them and from secrets/data.env on a
# data-only server (as bin/backup.sh reads it), and a database of several members is restored through the set, so the
# write goes to the primary wherever it is. The release's steps and the search index need an API copy: a server with none
# says to run `restore.sh resume` on one that has. Prints steps and stamps only.
#
# shellcheck source=env-lock.sh
source "$(dirname "${BASH_SOURCE[0]}")/env-lock.sh"

USAGE='Usage: restore.sh <backup-stamp> <age-identity-file>, or restore.sh search, pause or resume'
BIN="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RELEASE="$(readlink "$SAHA_TEXTILE_ROOT/current")"
SERVICES="$(release_services "$RELEASE")"
APPS=''
for service in api worker storefront admin; do [[ "$SERVICES" != *" $service "* ]] || APPS+=" $service"; done

rebuild_search() {
	say 'Rebuilding the search index'
	exec_one "$RELEASE" api node dist/rebuild-search-index.js >/dev/null
}

HELD=0
# How far a restore is: nothing touched yet, the apps stopped, or the data being replaced.
STAGE=reading
WORK=''
SAFETY=''

# The note that a restore is under way here (lib.sh, RESTORING): what a person needs to know, and nothing secret.
note() {
	printf '%s\n' "$*" >"$RESTORING.new"
	chmod 0600 "$RESTORING.new"
	mv "$RESTORING.new" "$RESTORING"
}

free_locks() {
	if [[ "$HELD" == 1 ]]; then free_server; fi
	HELD=0
	# With the apps stopped the lock could not be renewed: that is this run's own doing, and no warning.
	if [[ "$STAGE" != reading && -n "$ENV_LOCK_TOKEN" ]]; then : >"$ENV_LOCK_NOTES"; fi
	env_lock_release
}

take_locks() {
	! deploying_now || die 'A release is being deployed here: try again once it is live.'
	env_lock_take "$RELEASE" environment restart "$(env_lock_holder "$RELEASE" restore)" 0 ||
		die "Another change holds the environment: $ENV_LOCK_HELD. Try again once it has finished."
	hold_server 0 || die 'Another change is running on this server: try again once it has finished.'
	HELD=1
}

stop_apps() {
	[[ -n "$APPS" ]] || return 0
	say 'Stopping the apps on this server: visitors see the back-in-a-moment page'
	# shellcheck disable=SC2086 # one service per word
	compose_for "$RELEASE" stop $APPS >/dev/null 2>&1
}

# The shop's login in the database, on the primary: with no role at all, so nothing any app asks is answered.
shut_out() {
	say 'Shutting the apps out of the database'
	on_primary 'if (database.getUser(process.env.APP_USER)) database.updateUser(process.env.APP_USER, { roles: [] });'
}

# Runs a line of JavaScript on the primary, where `database` is the shop's.
on_primary() {
	{
		cat <<'JS'
const read = (name) => encodeURIComponent(require('fs').readFileSync(`/run/secrets/${name}`, 'utf8').replace(/\n+$/, ''));
const hello = db.hello();
if (!hello.isWritablePrimary && !hello.primary) throw new Error('The database has no primary.');
const admin = hello.isWritablePrimary
	? db
	: new Mongo(`mongodb://${read('mongo-root-username')}:${read('mongo-root-password')}@${hello.primary}/admin?authSource=admin&directConnection=true`).getDB('admin');
const database = admin.getSiblingDB(process.env.DATABASE);
JS
		printf '%s\n' "$1"
	} | mongo_js "$RELEASE" -e DATABASE="$DATABASE" -e APP_USER="$APP_USER" >/dev/null
}

# Every part of this server started and checked. The locks go first: bin/boot.sh takes them itself.
start_apps() {
	rm -f "$RESTORING"
	free_locks
	bash "$BIN/boot.sh" --after-restore
}

# The live release's own steps, on data that may be older than the release.
release_steps() {
	say 'Running the release steps on the restored data'
	compose_for "$RELEASE" run --rm --no-deps -T api node dist/release-steps.js --release "$(basename "$RELEASE")"
}

on_exit() {
	local code=$?
	trap - EXIT
	[[ -z "$WORK" ]] || rm -rf "$WORK"
	case "$STAGE" in
	paused)
		printf 'The database was not changed: starting the apps again.\n' >&2
		if ! (ensure_database "$RELEASE") || ! start_apps; then
			printf 'The apps did not all come back. Run: sudo %s resume\n' "/opt/saha-textile/current/bin/restore.sh" >&2
		fi
		;;
	replacing)
		{
			printf 'The restore stopped half-way: the database is not whole, so the apps stay stopped.\n'
			if [[ -n "$SAFETY" ]]; then
				printf 'The way back is the safety copy taken just before it. Put it back with:\n'
				printf '  sudo CONFIRM_REPLACE_DATA=yes /opt/saha-textile/current/bin/restore.sh %s %s\n' "$SAFETY" "$IDENTITY"
			else
				printf 'No safety copy was taken before it: run the restore again, from this copy or another whole one.\n'
			fi
		} >&2
		;;
	restored)
		printf 'The data is whole, but the apps are not started: read the step above, then run: sudo %s resume\n' \
			"/opt/saha-textile/current/bin/restore.sh" >&2
		;;
	esac
	free_locks
	exit "$code"
}

# The database's name and the shop's login, from whichever settings this server has.
read_settings() {
	SETTINGS="$RELEASE/secrets/api.env"
	[[ -f "$SETTINGS" ]] || SETTINGS="$RELEASE/secrets/data.env"
	[[ -f "$SETTINGS" ]] || die 'This release has neither secrets/api.env nor secrets/data.env: the database has no name to restore.'
	DATABASE="$(sed -n 's/^MONGODB_DB_NAME=//p' "$SETTINGS" | tail -n 1)"
	# Without a name the restore's filter would match every database in the archive.
	[[ -n "$DATABASE" ]] || die "MONGODB_DB_NAME is not set in secrets/$(basename "$SETTINGS"): the database has no name to restore."
	APP_USER="$(sed -n 's/^MONGODB_USERNAME=//p' "$SETTINGS" | tail -n 1)"
	[[ -n "$APP_USER" ]] || die "MONGODB_USERNAME is not set in secrets/$(basename "$SETTINGS"): the shop's login has no name."
}

case "${1:-}" in
search)
	[[ "$SERVICES" == *' api '* ]] || die 'This server runs no API copy: run restore.sh search on a server that does.'
	rebuild_search
	say 'Search index rebuilt'
	exit 0
	;;
pause)
	trap on_exit EXIT
	take_locks
	note 'Paused by restore.sh pause: a restore runs on another server. Once it has finished: restore.sh resume.'
	stop_apps
	free_locks
	say 'Paused: this server’s apps are stopped, and no deploy, backup or reboot happens here until restore.sh resume.'
	exit 0
	;;
resume)
	[[ ! -f "$RESTORING" ]] || ! grep -q '^Replacing' "$RESTORING" ||
		die 'The restore on this server stopped half-way, so its data is not whole: run it again, or put the safety copy back.'
	trap on_exit EXIT
	take_locks
	if [[ "$SERVICES" == *' mongo '* ]]; then ensure_database "$RELEASE"; fi
	if [[ "$SERVICES" == *' api '* ]]; then release_steps; fi
	start_apps
	if [[ "$SERVICES" == *' api '* ]]; then rebuild_search; fi
	say 'Resumed: every part of this server is back.'
	exit 0
	;;
esac

COPY="${1:?$USAGE}"
IDENTITY="${2:?$USAGE}"
[[ "$COPY" =~ ^((daily|monthly)/)?[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}Z$ ]] ||
	die 'Name the copy by its folder in the bucket: its time, for example 2026-12-16T21-00-04Z.'
[[ "${CONFIRM_REPLACE_DATA:-}" == yes ]] || die 'Set CONFIRM_REPLACE_DATA=yes: this replaces the database.'
[[ -s "$IDENTITY" ]] || die 'The identity file is missing.'
[[ "$SERVICES" == *' mongo '* ]] || die 'This server runs no database: run the restore on a server that runs MongoDB.'
read_settings
trap on_exit EXIT

# ---- 1. The copy, read to its end before anything is touched ------------------------------------------------
say 'Reading the copy'
LISTED="$(list_copies "$RELEASE")" || die 'The backup bucket could not be read.'
STAMP="${COPY##*/}"
[[ "$COPY" == */* ]] && PLACES="${COPY%%/*}" || PLACES='daily monthly'
COPY=''
for place in $PLACES; do
	SIZE="$(printf '%s\n' "$LISTED" | awk -v name="$place/$STAMP/mongo.archive.gz.age" '$2 == name { print $1 }')"
	[[ -z "$SIZE" ]] || {
		COPY="$place/$STAMP"
		break
	}
done
[[ -n "$COPY" ]] || die "The bucket holds no copy of the database from $STAMP, in daily/ or in monthly/."
WHOLE="$(whole_copies "$LISTED" mongo.archive.gz.age)"
if ! grep -qx "$COPY" <<<"$WHOLE"; then
	# The first mark there is tells copies from before marks apart from a backup that failed.
	FIRST_MARK="$(printf '%s\n' "$LISTED" | sed -nE 's#^[0-9]+ [a-z]+/([^/]+)/whole$#\1#p' | sort | head -n 1)"
	if [[ -n "$FIRST_MARK" && "$FIRST_MARK" < "$STAMP" && "${CONFIRM_COPY_NOT_WHOLE:-}" != yes ]]; then
		die "The copy $COPY has no mark that it is whole: its backup failed. Choose another, or set CONFIRM_COPY_NOT_WHOLE=yes to try it."
	fi
	warn "The copy $COPY has no mark that it is whole: either it is older than the marks, or its backup failed. It is read to its end first, and restored only if that works."
fi

WORK="$SAHA_TEXTILE_ROOT/restore-work"
rm -rf "$WORK"
install -d -m 0700 "$WORK"
# The copy decrypted is a little smaller than in the bucket. A disk that fills would stop the database that still serves.
ROOM_KB="$(df -Pk "$WORK" | awk 'NR == 2 { print $4 }')"
((ROOM_KB > SIZE / 1024 + 1024 * 1024)) || die 'The disk has no room for the copy and 1 GB to spare: make room first.'
(
	umask 077
	ops "$RELEASE" sh -c '
		set -o pipefail
		umask 077
		identity="$(mktemp)"
		cat >"$identity"
		aws s3 cp "s3://$BACKUP_BUCKET/$1/mongo.archive.gz.age" - --endpoint-url "$BACKUP_ENDPOINT" --only-show-errors |
			age -d -i "$identity"
		status=$?
		rm -f "$identity"
		exit $status' sh "$COPY" <"$IDENTITY" >"$WORK/mongo.archive.gz"
) || die 'The copy could not be downloaded and decrypted: nothing was changed. Is it the right identity file?'

# mongorestore in this server's database container, the copy on standard input; more words are its own. Several
# members: the set by its members, so the write goes to its primary. One: this member.
restore_from_copy() {
	compose_for "$RELEASE" exec -T -e MEMBERS="$(layout_value "$RELEASE" MONGO_MEMBERS)" mongo sh -c '
		umask 077
		folder="$(mktemp -d)" || exit 1
		printf "password: %s\n" "$(cat /run/secrets/mongo-root-password)" >"$folder/restore.yaml"
		if [ -n "$MEMBERS" ]; then where="--host=rs0/$MEMBERS"
		else where="--port=${MONGO_PORT:-27017}"; fi
		mongorestore $where --config "$folder/restore.yaml" --username "$(cat /run/secrets/mongo-root-username)" \
			--authenticationDatabase admin --gzip --archive "$@"
		status=$?
		rm -rf "$folder"
		exit $status' sh "$@" <"$WORK/mongo.archive.gz"
}

# With a filter that no database's name matches it reads the whole archive and writes nothing.
restore_from_copy --quiet --nsInclude 'no-database-has-this-name.*' >/dev/null 2>&1 ||
	die 'The copy is not whole: it ends before its data does. Nothing was changed.'
grep -q "\`$DATABASE\." <<<"$(restore_from_copy -v --dryRun --nsInclude "$DATABASE.*" 2>&1)" ||
	die "The copy holds nothing of the database this server uses. Nothing was changed."

# ---- 2. The locks, and the apps stopped ----------------------------------------------------------------------
take_locks
if [[ -f "$RESTORING" ]] && grep -q '^Replacing' "$RESTORING"; then
	# An earlier restore stopped half-way: what is in the database now is no copy to keep, and its safety copy still is.
	SAFETY="$(sed -n 's/^Safety copy: //p' "$RESTORING")"
	STAGE=replacing
	say 'An earlier restore stopped half-way here: no new safety copy of its data is taken.'
	stop_apps
else
	note 'Pausing: a restore is about to replace the database on this server.'
	STAGE=paused
	stop_apps
fi
shut_out

# ---- 3. The way back -----------------------------------------------------------------------------------------
if [[ "$STAGE" == paused ]]; then
	if [[ "${CONFIRM_NO_SAFETY_COPY:-}" == yes ]]; then
		warn 'No safety copy is taken: there is no way back from this restore but another copy.'
	else
		SAFETY="$(date -u +%Y-%m-%dT%H-%M-%SZ)"
		say "Saving the database as it stands now: $SAFETY"
		BACKUP_STAMP="$SAFETY" bash "$BIN/backup.sh" "$RELEASE" safety >/dev/null ||
			die 'The safety copy could not be made (CONFIRM_NO_SAFETY_COPY=yes goes on without one).'
	fi
fi

# ---- 4. The data ---------------------------------------------------------------------------------------------
note "Replacing the database with the copy $COPY. Not finished: run the restore again, or put the safety copy back.
Safety copy: $SAFETY"
STAGE=replacing
say 'Restoring MongoDB'
on_primary 'database.dropDatabase();'
restore_from_copy --quiet --drop --stopOnError --nsInclude "$DATABASE.*" >/dev/null || die 'The copy could not be restored.'

# ---- 5. The apps again ---------------------------------------------------------------------------------------
STAGE=restored
note 'The database is restored; the apps are not started yet: restore.sh resume.'
ensure_database "$RELEASE"
if [[ "$SERVICES" == *' api '* ]]; then release_steps; fi
start_apps
STAGE=done
if [[ "$SERVICES" == *' api '* ]]; then
	rebuild_search || die 'The data is back and the apps run, but the search index was not rebuilt: run restore.sh search.'
fi
say "Restore finished: the database is as it was in $COPY."
[[ -z "$SAFETY" || "$STAMP" == "$SAFETY" ]] || say "As it was before, it is kept as the copy $SAFETY."
if [[ "$SERVICES" != *' api '* ]]; then
	say 'This server runs no API copy. On each server that runs the apps: sudo /opt/saha-textile/current/bin/restore.sh resume'
fi
say 'Delete the identity file from this server now.'
