#!/usr/bin/env bash
# This server's watch on the age of its backup: bin/backup-check.sh <release-folder>
#
# A backup that fails writes status/last-backup-failed (first-boot.yaml, nightly-backup.sh), which the server agent
# sends and the Release Console alerts on. A backup that never runs writes nothing: a timer that is off, a unit that
# was never installed, a script that stops before its first line. So the server's ten-minute timer (the one that runs
# bin/reboot-check.sh, a different timer from the backup's) also runs this, and a backup that is too old, or was never
# made, is reported through the same file and so the same alert.
#
# Where the nightly backup runs, and only there: production, on a server that runs MongoDB or Redis. "Too old" is
# BACKUP_MAX_AGE_HOURS in release.env (whole hours; 30 when unset: a nightly backup, and six hours for it to be late).
# The age is read from this server's own status/last-backup first. A server that saves nothing itself (a member of a
# database of several members whose turn it is not, a Redis standby) then asks the bucket for the newest whole copy of
# the database (bin/backup.sh marks one whole once every step ended well; one that stopped half-way never counts),
# through the release's tools container, and keeps that answer in status/last-backup-seen so it asks about once a day
# and not every ten minutes. A server watched for less than the limit with no backup yet is not late.
#
# One report a day: a failure already written less than a day ago is left as it is (the nightly script's own says
# more), and an older one is written again while the backup stays old. Once a backup is recent again, a report this
# script wrote is removed; the nightly script removes its own. Prints steps and stamps only.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

RELEASE="${1:?Usage: backup-check.sh <release-folder>}"
STATUS="$SAHA_TEXTILE_ROOT/status"
# How this script's own reports begin, after their time.
OURS='No backup of the database'

[[ "$(release_value "$RELEASE" DEPLOY_ENV)" == production ]] || exit 0
MAX_HOURS="$(release_value "$RELEASE" BACKUP_MAX_AGE_HOURS)"
MAX_HOURS="${MAX_HOURS:-30}"
[[ "$MAX_HOURS" =~ ^[1-9][0-9]{0,3}$ ]] || die 'BACKUP_MAX_AGE_HOURS in release.env must be whole hours, from 1 to 9999.'

# The time <hours> ago, written as backup.sh names its copies (2026-12-16T21-00-04Z), so stamps compare as text.
stamp_ago() {
	local then=$(($(date -u +%s) - $1 * 3600))
	date -u -d "@$then" +%Y-%m-%dT%H-%M-%SZ 2>/dev/null || date -u -r "$then" +%Y-%m-%dT%H-%M-%SZ
}

# The stamp a status file holds, or nothing when the file is missing or holds anything else.
stamp_in() {
	[[ -f "$STATUS/$1" ]] || return 0
	head -n 1 "$STATUS/$1" | cut -d ' ' -f 1 | grep -E '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}Z$' || true
}

# Writes <text> as status/<name>, whole: beside it, then renamed over it.
keep() {
	mkdir -p "$STATUS"
	printf '%s\n' "$2" >"$STATUS/$1.new" && mv "$STATUS/$1.new" "$STATUS/$1"
}

# Recent again: a report this script wrote goes; the nightly script's own stays for it to remove.
recent() {
	if [[ -f "$STATUS/last-backup-failed" ]] && head -n 1 "$STATUS/last-backup-failed" | cut -d ' ' -f 2- | grep -q "^$OURS"; then
		rm -f "$STATUS/last-backup-failed"
	fi
	exit 0
}

CUTOFF="$(stamp_ago "$MAX_HOURS")"
NEWEST="$(printf '%s\n%s\n' "$(stamp_in last-backup)" "$(stamp_in last-backup-seen)" | sort | tail -n 1)"
[[ -z "$NEWEST" || "$NEWEST" < "$CUTOFF" ]] || recent

# Nothing recent in this server's own files: is it a server the nightly backup runs on at all?
SERVICES="$(release_services "$RELEASE")"
[[ "$SERVICES" == *' mongo '* || "$SERVICES" == *' redis '* ]] || exit 0

# The newest whole copy of the database in the bucket, whichever server saved it.
if LISTED="$(list_copies "$RELEASE" 2>/dev/null)"; then
	BUCKET="$(whole_copies "$LISTED" mongo.archive.gz.age | sed 's#^[a-z]*/##' | tail -n 1)"
	READ=yes
else
	BUCKET=''
	READ=no
fi
if [[ -n "$BUCKET" ]]; then
	keep last-backup-seen "$BUCKET"
	[[ -z "$NEWEST" || "$NEWEST" < "$BUCKET" ]] && NEWEST="$BUCKET"
	[[ "$NEWEST" < "$CUTOFF" ]] || recent
fi

# No backup at all yet: late only once this server has been watched for longer than the limit.
if [[ -z "$NEWEST" ]]; then
	SINCE="$(stamp_in backup-watch-since)"
	if [[ -z "$SINCE" ]]; then
		keep backup-watch-since "$(stamp_ago 0)"
		exit 0
	fi
	[[ "$SINCE" < "$CUTOFF" ]] || exit 0
fi

# One report a day.
REPORTED="$(stamp_in last-backup-failed)"
[[ -z "$REPORTED" || "$REPORTED" < "$(stamp_ago 24)" ]] || exit 0

WHY="$OURS in the last $MAX_HOURS hours (BACKUP_MAX_AGE_HOURS):"
if [[ -n "$NEWEST" ]]; then WHY="$WHY the newest is $NEWEST."; else WHY="$WHY none has been made."; fi
[[ "$READ" == yes ]] || WHY="$WHY The backup bucket could not be read."
keep last-backup-failed "$(stamp_ago 0) $WHY"
say "$WHY"
