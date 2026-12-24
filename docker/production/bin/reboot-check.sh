#!/usr/bin/env bash
# The server's own reboot, once a pending one has waited 7 days (F-REBOOT): bin/reboot-check.sh <release-folder>
#
# Run every 10 minutes by the server's timer (/usr/local/sbin/saha-textile-reboot-check, first-boot.yaml and lib.sh's
# sync_reboot), it first looks at the age of this server's backup (bin/backup-check.sh), and then does nothing unless
# security patches have asked for a reboot 7 days ago or more, and it is this server's slot: REBOOT_SLOT minutes after
# 04:00 IST (22:30 UTC), from the layout (layout/server.env; 20 minutes apart in the layout's order, so no two servers
# reboot together), for 20 minutes. With one server the slot is 04:00 IST. The same timer looks again at the parts that
# did not come back after the last start, and ends that report once they have (bin/boot.sh --check).
#
# It never reboots in the middle of a change: a deploy, a restart, a scale or a move holds the environment's change
# lock or the server's own, and a release received in waves is marked (`deploying`). It takes both locks and waits for
# neither: the slot's next look, or the next night, tries again.
#
# A server that runs a member of a database of several members reboots only while every other member is healthy (a
# primary or a secondary); its own member, when it is the primary, steps down first. Then its app copies stop, each
# within its own grace, so the other servers' edges skip them, and the server reboots. A copy stopped so is not started
# again by Docker: bin/boot.sh does that after the start, so without its unit nothing is stopped first and the system's
# own shutdown stops the copies. Prints steps only.
# shellcheck source=env-lock.sh
source "$(dirname "${BASH_SOURCE[0]}")/env-lock.sh"

RELEASE="${1:?Usage: reboot-check.sh <release-folder>}"

# The same ten-minute timer is this server's watch on the age of its backup (bin/backup-check.sh): a backup that is
# too old, or was never made, is reported the way a failed one is. Whatever it finds, the reboot rule below goes on.
bash "$(dirname "${BASH_SOURCE[0]}")/backup-check.sh" "$RELEASE" || true
[[ ! -f "$SAHA_TEXTILE_ROOT/status/last-boot-failed" ]] || bash "$(dirname "${BASH_SOURCE[0]}")/boot.sh" --check || true
# Its Sentinel, where it has one, sees every copy of Redis (lib.sh).
sentinel_signs_in "$RELEASE" if-down || say "Redis's Sentinel did not answer."
FLAG="${REBOOT_FLAG:-/var/run/reboot-required}"
WAIT_DAYS=7
SLOT_MINUTES=20
FIRST_SLOT_UTC=$((22 * 60 + 30))

[[ -f "$FLAG" ]] || exit 0
age=$(($(date +%s) - $(stat -c %Y "$FLAG" 2>/dev/null || stat -f %m "$FLAG")))
((age >= WAIT_DAYS * 86400)) || exit 0
slot="$(layout_value "$RELEASE" REBOOT_SLOT)"
slot="${slot:-0}"
now=$((10#$(date -u +%H) * 60 + 10#$(date -u +%M)))
into=$(((now - FIRST_SLOT_UTC - slot + 2880) % 1440))
((into < SLOT_MINUTES)) || exit 0

HELD=0
on_exit() {
	if [[ "$HELD" == 1 ]]; then free_server; fi
	env_lock_release
}
trap on_exit EXIT
if deploying_now; then
	say 'Not rebooting now: a release is being deployed here.'
	exit 0
fi
if [[ -f "$RESTORING" ]]; then
	say 'Not rebooting now: a restore has not finished here.'
	exit 0
fi
if ! env_lock_take "$RELEASE" environment restart "$(env_lock_holder "$RELEASE" restart reboot)" 0; then
	say "Not rebooting now: another change holds the environment: $ENV_LOCK_HELD."
	exit 0
fi
if ! hold_server 0; then
	say 'Not rebooting now: another change is running on this server.'
	exit 0
fi
HELD=1

# The database's other members healthy, and this one not the primary (it steps down when it is).
if in_member_set "$RELEASE" && [[ "$(release_services "$RELEASE")" == *' mongo '* ]]; then
	say 'Checking the database before the reboot'
	if ! mongo_js "$RELEASE" >/dev/null <<'JS'
const status = rs.status();
const others = status.members.filter((member) => !member.self);
if (others.some((member) => member.health !== 1 || ![1, 2].includes(member.state))) quit(3);
if (db.hello().isWritablePrimary) {
	try { rs.stepDown(60, 15); } catch (error) { /* the connection drops as it steps down */ }
	for (let i = 0; i < 60 && db.hello().isWritablePrimary; i += 1) sleep(1000);
	if (db.hello().isWritablePrimary) quit(4);
}
JS
	then
		say 'Not rebooting now: another database member is not healthy, or this one could not stop leading.'
		exit 0
	fi
fi

services="$(release_services "$RELEASE")"
apps=''
for service in api worker storefront admin; do [[ "$services" != *" $service "* ]] || apps+=" $service"; done
if [[ -n "$apps" ]] && boots_by_itself; then
	say 'Stopping this server’s app copies before the reboot'
	# shellcheck disable=SC2086 # one service per word
	compose_for "$RELEASE" stop $apps >/dev/null 2>&1 || true
fi
say 'Rebooting: a pending reboot waited 7 days'
"${SHUTDOWN:-/sbin/shutdown}" -r now 'Saha Textile: a pending reboot waited 7 days'
