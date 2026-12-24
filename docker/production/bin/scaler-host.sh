#!/usr/bin/env bash
# The scaler's host helper (scaler design §1): the root half of the server's scaler. The scaler itself (the decider,
# apps/server-scaler) runs in a container with no Docker access and no privilege; this helper, a systemd unit
# (saha-textile-scaler-host.service, first-boot.yaml and lib.sh's sync_scaler), does the two things that need root:
#
#   - every 5 s it writes scaler/host/copies.json: the stack's running copies as Docker knows them (service, number,
#     name, id, private address, cgroup folder, health, start), and whether the server is busy (its change lock held,
#     or a release being deployed in waves); and scaler/host/self.json for the scaler's watcher (R3-E d): this
#     server's name in a layout of several servers, its private and public addresses and its public parts;
#   - every second it takes the scaler's requests from scaler/requests/, checks each against the three words it may
#     carry (scale <part> <n>, traffic <copy> out|in, rotation <server> out|in), runs it through receive-release.sh,
#     under the server's lock as every change, and writes the outcome to scaler/host/results/<id>.json. Nothing else
#     is ever run. A rotation runs the scaler image's rotate.js with the Cloudflare key only root reads
#     (env/rotation.env): the scaler itself never holds it.
#
#   scaler-host.sh           runs until stopped (the unit)
#   scaler-host.sh --once    one snapshot and one pass over the requests (the tests)
#
# Like lib.sh, it writes names and outcomes only: never an address outside the private network, a key or a log.
set -uo pipefail
umask 022

SAHA_TEXTILE_ROOT="${SAHA_TEXTILE_ROOT:-/opt/saha-textile}"
COMPOSE_PROJECT="${COMPOSE_PROJECT:-saha-textile}"
# The deploy user's only command, installed by the first-boot file: the same door every change goes through.
RECEIVE_RELEASE="${RECEIVE_RELEASE:-$SAHA_TEXTILE_ROOT/bin/receive-release.sh}"
CGROUP_ROOT="${CGROUP_ROOT:-/sys/fs/cgroup}"
SCALER="$SAHA_TEXTILE_ROOT/scaler"
HOST="$SCALER/host"
REQUESTS="$SCALER/requests"
RESULTS="$HOST/results"
LOCK="$SAHA_TEXTILE_ROOT/change.flock"
DEPLOYING="$SAHA_TEXTILE_ROOT/deploying"
RESTORING="$SAHA_TEXTILE_ROOT/restoring"

say() { printf '%s\n' "$*"; }

# This server's public address (receive-release.sh `address`, from its droplet's metadata): asked once, and again at
# most once a minute while unknown.
PUBLIC_ADDRESS=''
ADDRESS_ASKED=0
public_address() {
	local now
	[[ -z "$PUBLIC_ADDRESS" ]] || return 0
	now="$(date +%s)"
	((now - ADDRESS_ASKED >= 60)) || return 0
	ADDRESS_ASKED="$now"
	PUBLIC_ADDRESS="$(printf 'address\n' | bash "$RECEIVE_RELEASE" 2>/dev/null | tail -n 1)"
	[[ "$PUBLIC_ADDRESS" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || PUBLIC_ADDRESS=''
}

# scaler/host/self.json, written in one move: the live layout's LAYOUT_SERVER, PRIVATE_IP and the public parts of
# LAYOUT_PARTS (shop, api, admin), with the public address. On a one-server layout (no LAYOUT_SERVER) the server is
# null and nothing is asked: its watcher checks nobody.
describe_self() {
	local layout="$SAHA_TEXTILE_ROOT/current/layout/server.env"
	[[ -z "$(sed -n 's/^LAYOUT_SERVER=//p' "$layout" 2>/dev/null)" ]] || public_address
	python3 - "$HOST/self.json" "$layout" "$PUBLIC_ADDRESS" <<'PYTHON'
import json, os, re, sys
path, layout, public = sys.argv[1:]
values = {}
try:
    with open(layout) as f:
        for line in f:
            name, sep, value = line.rstrip('\n').partition('=')
            if sep:
                values[name] = value
except OSError:
    pass
OCTET = r'(?:25[0-5]|2[0-4]\d|1?\d?\d)'
def ipv4(text):
    return text if re.fullmatch(r'%s(?:\.%s){3}' % (OCTET, OCTET), text) else None
server = values.get('LAYOUT_SERVER', '')
if len(server) > 40 or not re.fullmatch(r'[a-z](?:-?[a-z0-9])*', server):
    server = None
named = values.get('LAYOUT_PARTS', '').split()
out = {
    'server': server,
    'privateAddress': ipv4(values.get('PRIVATE_IP', '')) if server else None,
    'publicAddress': ipv4(public) if server else None,
    'parts': [part for part in ('shop', 'api', 'admin') if part in named] if server else [],
}
with open(path + '.new', 'w') as new:
    json.dump(out, new)
    new.write('\n')
os.chmod(path + '.new', 0o644)
os.replace(path + '.new', path)
PYTHON
}

# True while a run holds the server's change lock (bin/lib.sh, hold_server), or a release received in waves is being
# deployed (marked within the last 6 hours, as receive-release.sh reads it). The file is empty when nothing holds it; a
# run that died left its number, so the lock itself is asked, shared and for a moment only.
busy() {
	if [[ -s "$LOCK" ]] && ! python3 -c 'import fcntl, sys
fcntl.flock(open(sys.argv[1]), fcntl.LOCK_SH | fcntl.LOCK_NB)' "$LOCK" 2>/dev/null; then
		return 0
	fi
	[[ ! -f "$RESTORING" ]] || return 0
	[[ -f "$DEPLOYING" && -n "$(find "$DEPLOYING" -mmin -360 2>/dev/null)" ]]
}

# scaler/host/copies.json, written in one move.
snapshot() {
	local ids facts busy_now=false
	busy && busy_now=true
	install -d -m 0755 "$HOST" "$RESULTS"
	ids="$(docker ps --quiet --no-trunc --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" 2>/dev/null || true)"
	facts="$(mktemp)"
	# One JSON line per container (a file, because the Python below reads its own program from standard input).
	# shellcheck disable=SC2086 # one container id per word
	[[ -z "$ids" ]] || docker inspect --format '{{json .}}' $ids >"$facts" 2>/dev/null || true
	python3 - "$HOST/copies.json" "$busy_now" "$COMPOSE_PROJECT" "$CGROUP_ROOT" "$facts" <<'PYTHON'
import json, os, sys
from datetime import datetime, timezone
path, busy, project, cgroup_root, facts = sys.argv[1:]
copies = []
for line in open(facts):
    line = line.strip()
    if not line:
        continue
    try:
        c = json.loads(line)
    except ValueError:
        continue
    labels = (c.get('Config') or {}).get('Labels') or {}
    service = labels.get('com.docker.compose.service')
    number = labels.get('com.docker.compose.container-number', '')
    if not service or not number.isdigit():
        continue
    network = ((c.get('NetworkSettings') or {}).get('Networks') or {}).get(project + '_private') or {}
    full = c.get('Id', '')
    scope = 'system.slice/docker-' + full + '.scope'
    state = c.get('State') or {}
    health = (state.get('Health') or {}).get('Status', 'none')
    copies.append({
        'service': service,
        'number': int(number),
        'name': c.get('Name', '').lstrip('/'),
        'id': full[:12],
        'address': network.get('IPAddress') or None,
        'cgroup': scope if os.path.isdir(os.path.join(cgroup_root, scope)) else None,
        'health': health if health in ('starting', 'healthy', 'unhealthy') else 'none',
        'startedAt': state.get('StartedAt', ''),
    })
copies.sort(key=lambda copy: (copy['service'], copy['number']))
out = {'at': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'), 'busy': busy == 'true', 'copies': copies}
with open(path + '.new', 'w') as new:
    json.dump(out, new)
    new.write('\n')
os.chmod(path + '.new', 0o644)
os.replace(path + '.new', path)
PYTHON
	rm -f "$facts"
	describe_self
}

# The receive-release.sh input for one request file, or nothing with the reason on standard error when the request is
# not one this helper carries.
word_for() {
	python3 - "$1" <<'PYTHON'
import json, os, re, sys
path = sys.argv[1]
name = os.path.basename(path)[:-len('.json')]
def refuse(why):
    print(why, file=sys.stderr)
    sys.exit(2)
try:
    with open(path) as f:
        r = json.load(f)
except (OSError, ValueError):
    refuse('the request is not JSON')
if not isinstance(r, dict) or r.get('id') != name or not re.fullmatch(r'[0-9a-z]{10,40}', name):
    refuse('the request names another id')
why = r.get('why')
if not isinstance(why, str) or not 3 <= len(why) <= 200 or any(ord(ch) < 32 or ord(ch) == 127 for ch in why):
    refuse('why is one line of 3 to 200 characters')
if r.get('word') == 'scale':
    part, copies = r.get('part'), r.get('copies')
    if part not in ('shop', 'api', 'admin', 'worker') or not isinstance(copies, int) or isinstance(copies, bool) or not 1 <= copies <= 4:
        refuse('a scale names shop, api, admin or worker and 1 to 4 copies')
    sys.stdout.write('scale %s %d\nscaler\n%s\n\n' % (part, copies, why))
elif r.get('word') == 'traffic':
    copy, direction = r.get('copy'), r.get('direction')
    if not isinstance(copy, str) or not re.fullmatch(r'[a-z0-9][a-z0-9_.-]{0,127}', copy) or direction not in ('out', 'in'):
        refuse('a traffic change names one copy and out or in')
    sys.stdout.write('traffic %s %s\nscaler\n%s\n' % (copy, direction, why))
elif r.get('word') == 'rotation':
    server, direction, address, parts = r.get('server'), r.get('direction'), r.get('address'), r.get('parts')
    octet = r'(?:25[0-5]|2[0-4]\d|1?\d?\d)'
    if (
        not isinstance(server, str) or len(server) > 40 or not re.fullmatch(r'[a-z](?:-?[a-z0-9])*', server)
        or direction not in ('out', 'in')
        or not isinstance(address, str) or not re.fullmatch(r'%s(?:\.%s){3}' % (octet, octet), address)
        or not isinstance(parts, list) or not 1 <= len(parts) <= 3 or any(part not in ('shop', 'api', 'admin') for part in parts)
    ):
        refuse('a rotation names a server, out or in, its public IPv4 address and its public parts')
    sys.stdout.write('rotation %s %s\nscaler\n%s\n%s\n%s\n' % (server, direction, why, address, ' '.join(parts)))
else:
    refuse('only scale, traffic and rotation are carried')
PYTHON
}

# scaler/host/results/<id>.json: done, refused (receive-release.sh or its script said why) or failed.
result() {
	python3 - "$RESULTS/$1.json" "$1" "$2" "$3" <<'PYTHON'
import json, os, sys
from datetime import datetime, timezone
path, rid, outcome, detail = sys.argv[1:]
detail = ' '.join(detail.split())[:400]
out = {'id': rid, 'at': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'), 'outcome': outcome, 'detail': detail}
with open(path + '.new', 'w') as new:
    json.dump(out, new)
    new.write('\n')
os.chmod(path + '.new', 0o644)
os.replace(path + '.new', path)
PYTHON
}

# A request runs at most this long (a scale waits up to 3 minutes per new copy).
TIMEOUT="$(command -v timeout || true)"

# One pass over the requests, oldest first (their ids begin with the time).
carry() {
	local file id input output status reason refusal
	install -d -m 0755 "$RESULTS"
	refusal="$(mktemp)"
	for file in "$REQUESTS"/*.json; do
		[[ -f "$file" ]] || continue
		id="$(basename "$file" .json)"
		if [[ ! "$id" =~ ^[0-9a-z]{10,40}$ ]]; then
			rm -f "$file"
			continue
		fi
		if ! input="$(word_for "$file" 2>"$refusal")"; then
			result "$id" refused "$(cat "$refusal")"
			rm -f "$file"
			continue
		fi
		rm -f "$file"
		# The input's lines each end with a newline, so receive-release.sh reads every one.
		output="$(printf '%s\n' "$input" | ${TIMEOUT:+$TIMEOUT 900} bash "$RECEIVE_RELEASE" 2>&1)"
		status=$?
		if ((status == 0)); then
			result "$id" done "$(printf '%s\n' "$output" | tail -n 1)"
		else
			reason="$(printf '%s\n' "$output" | sed -n 's/^FAILED: //p' | head -n 1)"
			if [[ -n "$reason" ]]; then result "$id" refused "$reason"; else result "$id" failed "exit $status"; fi
		fi
		say "scaler request $id: $(head -n 1 <<<"$input") -> exit $status"
	done
	rm -f "$refusal"
	# Outcomes the scaler has had an hour to read go.
	find "$RESULTS" -name '*.json' -mmin +60 -delete 2>/dev/null || true
}

if [[ "${1:-}" == --once ]]; then
	snapshot
	carry
	exit 0
fi

say 'Scaler host helper started'
pass=0
while true; do
	if [[ ! -d "$SCALER" ]]; then
		# No release has made the scaler's folder yet: wait for one.
		sleep 30
		continue
	fi
	((pass % 5 == 0)) && snapshot
	carry
	pass=$((pass + 1))
	sleep 1
done
