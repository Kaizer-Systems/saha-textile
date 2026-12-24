#!/usr/bin/env bash
# One step of moving a data part between servers, on this server (Servers Anywhere brief A6):
#   bin/move-step.sh <mongo|redis|search> <step>[=<value>]
# scripts/deploy/move-part.sh runs the steps in order, on the server each belongs to, through receive-release.sh
# (`move <part> <step>`). The values are member names (<server>.<part>.<environment>.internal:<port>) or the
# database's name, never a secret: passwords stay in the containers' own secret files.
#
#   every part   backup · stop (the old copy stops and is kept, with its data, for 7 days) · start-old (undo after
#                that) · remove-old (only after 7 days) · health (the API's readiness through this server's edge) ·
#                ready (this copy's own health check passes: the new search server before the switch) · drop (a new
#                copy that is not kept stops, after a put back or a stop before the switch: no 7-day marker, and any
#                marker left here for this part goes) · forget (this server runs the part now: a marker left here for
#                it is stale and goes, so Undo can never start an old copy from it)
#   mongo        add=<member> · caught-up=<member> · counts=<database> · handover=<member> · demote=<member> ·
#                remove=<member> · primary
#   redis        follow=<member> · synced · pause · unpause · offset · promote · keys · master (whether this copy is
#                the master, as a put back checks before it stops the new one) · workers-stop · workers-start
#   search       rebuild (on the API's server: the release steps build the new index from the database)
#
# Prints names, counts and states only.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

PART="${1:?Usage: move-step.sh <mongo|redis|search> <step>[=<value>]}"
STEP="${2:?Usage: move-step.sh <part> <step>[=<value>]}"
VALUE=''
if [[ "$STEP" == *=* ]]; then
	VALUE="${STEP#*=}"
	STEP="${STEP%%=*}"
	[[ "$VALUE" =~ ^[a-z0-9_.-]+(:[0-9]{1,5})?$ ]] || die 'The step value is not a name.'
fi
CURRENT="$SAHA_TEXTILE_ROOT/current"
MOVES="$SAHA_TEXTILE_ROOT/moves"
KEEP_DAYS=7

case "$PART" in
mongo) SERVICE=mongo VOLUMES='mongo_data mongo_configdb' ;;
redis) SERVICE=redis VOLUMES='redis_data' ;;
search) SERVICE=meilisearch VOLUMES='meili_data' ;;
*) die 'Only the database, Redis and search move.' ;;
esac

# The running container of a Compose service of this server's stack.
container_of() {
	docker ps --quiet --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
		--filter "label=com.docker.compose.service=$1" | head -n 1
}
running() {
	local container
	container="$(container_of "$SERVICE")"
	[[ -n "$container" ]] || die "No $PART runs here."
	printf '%s' "$container"
}
need_value() { [[ -n "$VALUE" ]] || die "$STEP needs a value."; }

# Runs JavaScript in this server's database as its administrator (lib.sh, MONGO_RUN); the script comes on standard
# input. The container is found by its service, not through a release: a new copy may be here before its release is live.
move_js() {
	{
		printf '%s\n' "$MONGO_LOGIN"
		cat
	} | docker exec -i -e VALUE="$VALUE" "$(running)" sh -c "$MONGO_RUN"
}

# Runs one redis-cli command with this server's Redis password (read inside the container).
redis_cli() {
	docker exec -i "$(running)" sh -c 'REDISCLI_AUTH="$(cat /run/secrets/redis-password)" redis-cli -p "${REDIS_PORT:-6379}" --no-auth-warning "$@"' sh "$@"
}
redis_info() { redis_cli INFO replication | tr -d '\r' | sed -n "s/^$1://p"; }
# Says a number that is compared with the other server's: with none, the step fails, so that two servers whose Redis
# does not answer never look alike.
say_number() {
	[[ "$2" =~ ^[0-9]+$ ]] || die "This server's Redis gave no $1."
	say "$1 $2"
}

# The release the API runs here, for the readiness check and the search rebuild.
api_release() {
	[[ -L "$CURRENT" ]] || die 'Nothing runs here.'
	readlink "$CURRENT"
}

case "$PART:$STEP" in
*:backup)
	bash "$(dirname "${BASH_SOURCE[0]}")/backup.sh" "$(api_release)" now
	;;
*:health)
	release="$(api_release)"
	ca='--cacert /certs/origin-ca.pem'
	[[ "$(release_value "$release" EDGE_TLS)" != public ]] || ca=''
	ops "$release" sh -c 'curl -fsS $1 --max-time 10 "$2/health/ready" |
		jq -e "[.dependencies[] | select(.name != \"search\") | .status] | all(. == \"up\")" >/dev/null' \
		sh "$ca" "$(release_value "$release" API_URL)"
	say 'healthy'
	;;
*:ready)
	[[ "$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$(running)")" == healthy ]] ||
		die "The new $PART copy is not healthy yet."
	say 'ready'
	;;
*:drop)
	docker stop --time 30 "$(running)" >/dev/null
	rm -f "$MOVES/$PART"
	say "The new $PART copy is stopped and not kept."
	;;
*:forget)
	rm -f "$MOVES/$PART"
	say "No old $PART copy is kept here."
	;;
*:stop)
	container="$(running)"
	docker stop --time 30 "$container" >/dev/null
	install -d -m 0700 "$MOVES"
	printf 'stopped=%s\ncontainer=%s\n' "$(date -u +%s)" "$container" >"$MOVES/$PART"
	say "The old $PART copy is stopped and kept for $KEEP_DAYS days."
	;;
*:start-old)
	[[ -f "$MOVES/$PART" ]] || die "No old $PART copy is kept here."
	docker start "$(sed -n 's/^container=//p' "$MOVES/$PART")" >/dev/null
	if [[ "$PART" == mongo ]]; then
		need_value
		# Alone again, under its own member name, whatever set it last knew.
		move_js <<'JS'
const conf = rs.conf();
conf.members = [{ _id: 0, host: process.env.VALUE }];
rs.reconfig(conf, { force: true });
for (let i = 0; i < 60 && !db.hello().isWritablePrimary; i += 1) sleep(500);
if (!db.hello().isWritablePrimary) quit(1);
JS
	fi
	[[ "$PART" != redis ]] || redis_cli REPLICAOF NO ONE >/dev/null
	rm -f "$MOVES/$PART"
	say "The old $PART copy runs again."
	;;
*:remove-old)
	[[ -f "$MOVES/$PART" ]] || die "No old $PART copy is kept here."
	stopped="$(sed -n 's/^stopped=//p' "$MOVES/$PART")"
	(($(date -u +%s) - stopped >= KEEP_DAYS * 86400)) || die "The old $PART copy is kept for $KEEP_DAYS days; it is too early."
	docker rm "$(sed -n 's/^container=//p' "$MOVES/$PART")" >/dev/null
	for volume in $VOLUMES; do docker volume rm "${COMPOSE_PROJECT}_$volume" >/dev/null; done
	rm -f "$MOVES/$PART"
	say "The old $PART copy is removed."
	;;
mongo:add)
	need_value
	move_js <<'JS'
const host = process.env.VALUE;
if (!rs.conf().members.some((member) => member.host === host)) rs.add({ host, priority: 0, votes: 0 });
print('added');
JS
	;;
mongo:caught-up)
	need_value
	move_js <<'JS'
const status = rs.status();
const primary = status.members.find((member) => member.stateStr === 'PRIMARY');
const member = status.members.find((item) => item.name === process.env.VALUE);
if (!primary || !member) quit(1);
const behind = primary.optimeDate - member.optimeDate;
print(`${member.stateStr} ${Math.max(0, Math.round(behind / 1000))}s behind`);
if (member.stateStr !== 'SECONDARY' || behind > 5000) quit(1);
JS
	;;
mongo:counts)
	need_value
	# Each collection's documents and indexes, read from this copy (a following copy too).
	move_js <<'JS'
db.getMongo().setReadPref('nearest');
const app = db.getSiblingDB(process.env.VALUE);
const names = app.getCollectionNames().filter((item) => !item.startsWith('system.')).sort();
if (names.length === 0) throw new Error('This copy holds nothing of the database.');
for (const name of names) {
	print(`${name} ${app.getCollection(name).countDocuments({})} ${app.getCollection(name).getIndexes().length}`);
}
JS
	;;
mongo:handover)
	need_value
	move_js <<'JS'
const host = process.env.VALUE;
const conf = rs.conf();
const member = conf.members.find((item) => item.host === host);
if (!member) quit(1);
member.priority = 2;
member.votes = 1;
rs.reconfig(conf);
try { rs.stepDown(60); } catch (error) { /* the connection drops as it steps down */ }
for (let i = 0; i < 120 && db.hello().primary !== host; i += 1) sleep(500);
if (db.hello().primary !== host) quit(1);
print('handed over');
JS
	;;
mongo:demote)
	need_value
	move_js <<'JS'
const conf = rs.conf();
const member = conf.members.find((item) => item.host === process.env.VALUE);
if (!member) quit(1);
member.priority = 0;
member.votes = 0;
rs.reconfig(conf);
print('demoted');
JS
	;;
mongo:remove)
	need_value
	move_js <<'JS'
if (rs.conf().members.some((member) => member.host === process.env.VALUE)) rs.remove(process.env.VALUE);
print('removed');
JS
	;;
mongo:primary)
	move_js <<'JS'
print(db.hello().isWritablePrimary ? 'primary yes' : 'primary no');
JS
	;;
redis:follow)
	need_value
	docker exec -i "$(running)" sh -c 'printf "%s" "$(cat /run/secrets/redis-password)" |
		REDISCLI_AUTH="$(cat /run/secrets/redis-password)" redis-cli -p "${REDIS_PORT:-6379}" --no-auth-warning -x CONFIG SET masterauth >/dev/null'
	redis_cli REPLICAOF "${VALUE%%:*}" "${VALUE##*:}" >/dev/null
	say 'following'
	;;
redis:synced)
	[[ "$(redis_info master_link_status)" == up && "$(redis_info master_sync_in_progress)" == 0 ]] || die 'Not in step yet.'
	say 'in step'
	;;
redis:pause)
	redis_cli CLIENT PAUSE 120000 WRITE >/dev/null
	say 'writes paused'
	;;
redis:unpause)
	redis_cli CLIENT UNPAUSE >/dev/null
	say 'writes resumed'
	;;
redis:offset)
	say_number offset "$(redis_info master_repl_offset)"
	;;
redis:promote)
	redis_cli REPLICAOF NO ONE >/dev/null
	say 'promoted'
	;;
redis:master)
	case "$(redis_info role)" in
	master) say 'master yes' ;;
	slave) say 'master no' ;;
	*) die "This server's Redis gave no role." ;;
	esac
	;;
redis:keys)
	say_number keys "$(redis_cli DBSIZE | tr -d '\r')"
	;;
redis:workers-stop | redis:workers-start)
	workers="$(docker ps --all --quiet --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
		--filter 'label=com.docker.compose.service=worker')"
	[[ -n "$workers" ]] || die 'No worker runs here.'
	# shellcheck disable=SC2086 # one container id per word
	if [[ "$STEP" == workers-stop ]]; then
		# A server that restarts meanwhile leaves its workers stopped while this mark is fresh (bin/boot.sh).
		install -d -m 0700 "$MOVES"
		date -u +%s >"$MOVES/workers"
		# shellcheck disable=SC2086
		docker stop --time 60 $workers >/dev/null
	else
		# shellcheck disable=SC2086
		docker start $workers >/dev/null
		rm -f "$MOVES/workers"
	fi
	say "${STEP#workers-}: background jobs"
	;;
search:rebuild)
	release="$(api_release)"
	compose_for "$release" run --rm --no-deps -T api node dist/release-steps.js --release "$(basename "$release")"
	;;
*) die "$STEP is not a step for $PART." ;;
esac
