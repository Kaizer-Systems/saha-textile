#!/usr/bin/env bash
# The server's own reboot, once a pending one has waited 7 days (F-REBOOT): bin/reboot-check.sh <release-folder>
#
# Run every 10 minutes by the server's timer (/usr/local/sbin/saha-textile-reboot-check, first-boot.yaml and lib.sh's
# sync_reboot), it first looks at the age of this server's backup (bin/backup-check.sh), and then does nothing unless
# security patches have asked for a reboot 7 days ago or more, and it is this server's slot: REBOOT_SLOT minutes after 04:00 IST (22:30 UTC), from the layout (layout/server.env; 20 minutes apart
# in the layout's order, so no two servers reboot together), for 20 minutes. With one server the slot is 04:00 IST.
#
# A server that runs a member of a database of several members reboots only while every other member is healthy (a
# primary or a secondary); its own member, when it is the primary, steps down first. Then its app copies stop, each
# within its own grace, so the other servers' edges skip them, and the server reboots. Prints steps only.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

RELEASE="${1:?Usage: reboot-check.sh <release-folder>}"

# The same ten-minute timer is this server's watch on the age of its backup (bin/backup-check.sh): a backup that is
# too old, or was never made, is reported the way a failed one is. Whatever it finds, the reboot rule below goes on.
bash "$(dirname "${BASH_SOURCE[0]}")/backup-check.sh" "$RELEASE" || true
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

# The database's other members healthy, and this one not the primary (it steps down when it is).
if in_member_set "$RELEASE" && [[ "$(release_services "$RELEASE")" == *' mongo '* ]]; then
	say 'Checking the database before the reboot'
	if ! compose_for "$RELEASE" exec -T mongo sh -c 'mongosh --quiet --port "${MONGO_PORT:-27017}" \
		--username "$(cat /run/secrets/mongo-root-username)" --password "$(cat /run/secrets/mongo-root-password)" \
		--authenticationDatabase admin admin --eval "
			const status = rs.status();
			const others = status.members.filter((member) => !member.self);
			if (others.some((member) => member.health !== 1 || ![1, 2].includes(member.state))) quit(3);
			if (db.hello().isWritablePrimary) {
				try { rs.stepDown(60, 15); } catch (error) {}
				for (let i = 0; i < 60 && db.hello().isWritablePrimary; i += 1) sleep(1000);
				if (db.hello().isWritablePrimary) quit(4);
			}" >/dev/null'; then
		say 'Not rebooting now: another database member is not healthy, or this one could not stop leading.'
		exit 0
	fi
fi

services="$(release_services "$RELEASE")"
apps=''
for service in api worker storefront admin; do [[ "$services" != *" $service "* ]] || apps+=" $service"; done
if [[ -n "$apps" ]]; then
	say 'Stopping this server’s app copies before the reboot'
	# shellcheck disable=SC2086 # one service per word
	compose_for "$RELEASE" stop $apps >/dev/null 2>&1 || true
fi
say 'Rebooting: a pending reboot waited 7 days'
"${SHUTDOWN:-/sbin/shutdown}" -r now 'Saha Textile: a pending reboot waited 7 days'
