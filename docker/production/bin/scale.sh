#!/usr/bin/env bash
# Changes how many copies of one part run on this server, without a deploy (droplet brief SC4, SC5): the GitHub Scale
# workflow (.github/workflows/scale.yml through scripts/deploy/scale-part.sh) and, later, the server's own scaler. It
# runs only through receive-release.sh's `scale`, which holds the server's lock and refuses while a release is being
# deployed, a move or a restart runs.
#
#   scale.sh <part> <copies> <live release folder> <who> <why> [request]
#
# Up: the room is checked first (about SCALE_IDLE_CORES idle cores, and the copy's memory ceiling plus SCALE_SPARE_MB
# free, per added copy; layout/scaling.env, from the layout's scaling block), and a refusal says the figures. The new
# copies start beside the running ones; each must be ready within HEALTH_TIMEOUT (3 minutes; the API's /health/ready),
# or every new one is removed and the change fails. The edge's list names the service, so they take visitors by
# themselves once ready.
# Down: the highest-numbered copies leave the edge's traffic first, then stop within their own grace.
# Every change is recorded in status/scale.json (the count, who, why, when, the request); a deploy keeps that count,
# never fewer than the layout's own (lib.sh, swap_target). Like lib.sh, it prints names and figures only.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

PART="${1:-}"
COPIES="${2:-}"
RELEASE="${3:?Name the live release folder.}"
WHO="${4:-}"
WHY="${5:-}"
REQUEST="${6:-}"
# Read in place of /proc by the tests.
PROC_ROOT="${PROC_ROOT:-/proc}"
# The two readings of /proc/stat that tell idle cores apart from busy ones.
CPU_SAMPLE_SECONDS="${CPU_SAMPLE_SECONDS:-1}"

case "$PART" in
shop) SERVICE=storefront ;;
api | admin | worker) SERVICE="$PART" ;;
mongo | redis | search) die "$PART's copies each run on a server of their own: they change with the layout, not here." ;;
portal | console | edge) die "$PART runs one copy." ;;
*) die 'Name a part that runs in copies: shop, api, admin or worker.' ;;
esac
[[ "$COPIES" =~ ^[1-4]$ ]] || die 'Copies are a whole number from 1 to 4.'
[[ -n "$WHO" && -n "$WHY" ]] || die 'Say who asks for the change and why.'
[[ " $(release_services "$RELEASE") " == *" $SERVICE "* ]] || die "$PART does not run on this server."
[[ -f "$RELEASE/layout/scaling.env" ]] || die 'The live release cannot scale yet: deploy first.'

running="$(compose_for "$RELEASE" ps --quiet "$SERVICE")"
current="$(printf '%s' "$running" | grep -c . || true)"
((current > 0)) || die "No $PART copy runs here: restart it first."
if ((current == COPIES)); then
	say "$PART already runs $COPIES $( ((COPIES == 1)) && echo copy || echo copies): no change."
	exit 0
fi

# Idle cores now (two readings of /proc/stat, or the average since boot when they cannot be told apart) and the memory
# the kernel says is available, in MB: "<idle cores> <free MB>".
room() {
	python3 - "$PROC_ROOT" "$CPU_SAMPLE_SECONDS" <<'PYTHON'
import sys, time
root, wait = sys.argv[1], float(sys.argv[2])
def reading():
    with open(f'{root}/stat') as stat:
        lines = stat.read().split('\n')
    cores = sum(1 for line in lines if line.startswith('cpu') and line[3:4].isdigit())
    fields = [int(value) for value in lines[0].split()[1:]]
    return cores, fields[3] + fields[4], sum(fields[:8])
cores, idle1, total1 = reading()
time.sleep(wait)
_, idle2, total2 = reading()
share = (idle2 - idle1) / (total2 - total1) if total2 > total1 else idle2 / total2
with open(f'{root}/meminfo') as meminfo:
    free = next(int(line.split()[1]) for line in meminfo if line.startswith('MemAvailable:'))
print(f'{cores * share:.1f} {free // 1024}')
PYTHON
}

# The memory ceiling one copy runs with, in MB (0: none set).
ceiling_mb() {
	local bytes
	bytes="$(docker inspect --format '{{.HostConfig.Memory}}' "$1")"
	printf '%s' "$((bytes / 1048576))"
}

# The change, recorded for the next deploy, the scaler and the Release Console's Scaling › Activity.
record() {
	install -d -m 0755 "$(dirname "$SCALE_STATUS")"
	python3 - "$SCALE_STATUS" "$SERVICE" "$PART" "$current" "$COPIES" \
		"$(scaling_value "$RELEASE" "STANDING_$(printf '%s' "$SERVICE" | tr '[:lower:]' '[:upper:]')")" \
		"$WHO" "$WHY" "$REQUEST" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" <<'PYTHON'
import json, os, sys
path, service, part, was, now, standing, who, why, request, at = sys.argv[1:]
try:
    with open(path) as old:
        status = json.load(old)
except (OSError, ValueError):
    status = {}
if not isinstance(status, dict):
    status = {}
entry = {'part': part, 'copies': int(now), 'from': int(was), 'standing': int(standing) if standing else None,
         'by': who, 'why': why, 'request': request or None, 'at': at}
status.setdefault('services', {})[service] = entry
# The last 200 changes, newest last.
status['history'] = (status.get('history', []) + [dict(entry, service=service)])[-200:]
with open(path + '.new', 'w') as new:
    json.dump(status, new, indent=2)
    new.write('\n')
os.chmod(path + '.new', 0o644)
os.replace(path + '.new', path)
PYTHON
}

if ((COPIES > current)); then
	added=$((COPIES - current))
	ceiling="$(ceiling_mb "$(printf '%s\n' "$running" | head -n 1)")"
	figures="$(room)" || die "The server's CPU and memory could not be read."
	read -r idle free <<<"$figures"
	cores_needed=$((added * $(scaling_value "$RELEASE" SCALE_IDLE_CORES)))
	memory_needed=$((added * (ceiling + $(scaling_value "$RELEASE" SCALE_SPARE_MB))))
	if python3 -c 'import sys; sys.exit(0 if float(sys.argv[1]) >= float(sys.argv[2]) else 1)' "$idle" "$cores_needed" &&
		((free >= memory_needed)); then
		say "Room: $idle idle cores and $free MB free; $added more $PART $( ((added == 1)) && echo copy needs || echo copies need) $cores_needed and $memory_needed MB."
	else
		die "Not enough room for $added more $PART $( ((added == 1)) && echo copy || echo copies): $idle idle cores of $cores_needed needed, $free MB free of $memory_needed MB needed (each copy's ceiling $ceiling MB plus $(scaling_value "$RELEASE" SCALE_SPARE_MB) MB). Resize the server or scale another part down."
	fi
	say "Starting $added more $PART $( ((added == 1)) && echo copy || echo copies)"
	compose_for "$RELEASE" up --detach --no-deps --no-recreate --scale "$SERVICE=$COPIES" "$SERVICE" >/dev/null 2>&1
	new="$(compose_for "$RELEASE" ps --quiet "$SERVICE" | grep -v -x -F "$running" || true)"
	for container in $new; do
		if ! wait_ready "$container" "$SERVICE"; then
			for container in $new; do docker rm --force "$container" >/dev/null 2>&1; done
			die "A new $PART copy did not get ready within ${HEALTH_TIMEOUT:-180} seconds: the new copies were removed and $current keep serving."
		fi
	done
	# The edge's list goes back to naming the service, whatever took a copy out before, so the new copies are in it.
	back_in_traffic "$RELEASE" "$SERVICE"
else
	# The highest-numbered copies go first: Compose numbers a new copy after the highest it has.
	leaving="$(for container in $running; do
		printf '%s %s\n' "$(docker inspect --format '{{index .Config.Labels "com.docker.compose.container-number"}}' "$container")" "$container"
	done | sort -rn | head -n $((current - COPIES)) | awk '{ print $2 }')"
	say "Stopping $((current - COPIES)) $PART $( ((current - COPIES == 1)) && echo copy || echo copies) once the edge stops sending them visitors"
	take_out_of_traffic "$RELEASE" "$SERVICE" "$leaving"
	# Nginx's reload is graceful: give its new workers a moment to take every new request.
	sleep 3
	for container in $leaving; do
		# No --time: the container's own grace, from its stop_grace_period.
		docker stop "$container" >/dev/null
		docker rm "$container" >/dev/null
	done
	back_in_traffic "$RELEASE" "$SERVICE"
fi
record
say "$PART: $current → $COPIES copies."
