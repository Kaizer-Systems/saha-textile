#!/usr/bin/env bash
# One wave of a layout's deploy on this server (Servers Anywhere brief A5): bin/deploy-wave.sh <wave> <release-folder>
#
# A layout with several servers deploys in waves across them (scripts/deploy/deploy-layout.sh): every server
# receives its own release first, then the database, Redis and search servers, the release steps on the API's
# server, the apps (the API's and worker's servers first), the edges, and last each server goes live. A failure
# puts the finished servers back in reverse order. Each wave does only what this server runs (layout/server.env);
# a release without that file is the one-server arrangement, which bin/deploy.sh runs as before.
#
#   stage   the checks on this server's release, its size and its clock (what keeps the clock is put in place where
#           it is missing), and the image pulls; nothing else changes
#   data    the data services' own secrets, a production backup, the link, the data services, rotation,
#           the database login and the API's search key
#   steps   the release steps, once, from the API's server
#   apps    this server's certificates and apps, swapped side by side (the edge waits for its own wave)
#   edges   the edge, the back-in-a-moment pages, and health through this server's own edge
#   live    the switch to this release: parts this server no longer runs stop, the agent follows
#   undo    puts this server back as it was before this release, whatever waves it ran
#   retire  stops every part of this release but the data services (a server leaving the layout on a rollback)
#   join    (moving a data part) its data services and link, a new copy starting empty to follow the live one
#   link    (moving a data part) the link points the part's name at its new place and drops open connections
#   check   health through this server's own edge, and nothing else (bin/boot.sh, after a start of the server)
#
# Like deploy.sh it prints step names and pass or fail only: never an address, a host, a key or container logs.
WAVE="${1:?Usage: deploy-wave.sh <stage|data|steps|apps|edges|live|undo|retire|join|link|check> <release-folder>}"
# deploy.sh with its functions only (it stops before its own steps when sourced), for this release.
# shellcheck source=deploy.sh
source "$(dirname "${BASH_SOURCE[0]}")/deploy.sh" "${2:?Usage: deploy-wave.sh <wave> <release-folder>}"

[[ -f "$RELEASE/layout/server.env" ]] || die 'This release is not a layout release: bin/deploy.sh deploys it.'
SERVICES=" $(layout_value "$RELEASE" LAYOUT_SERVICES) "
REACHES=" $(layout_value "$RELEASE" LAYOUT_REACHES) "
# Marks kept in the release folder: what this release changed here, for undo.
SWITCHED="$RELEASE/.switched"

runs() { [[ "$SERVICES" == *" $1 "* ]]; }

# rotation.txt applies to the data services' own secrets, so every wave knows whether this release rotates.
read_rotation

# Only the data services this server runs have their files here.
DATA_SECRET_FILES=''
if runs mongo; then DATA_SECRET_FILES+=' mongo-keyfile mongo-root-username mongo-root-password mongo-app-password mongo-monitor-password'; fi
if runs redis || runs redis-sentinel; then DATA_SECRET_FILES+=' redis-password'; fi
if runs redis-sentinel; then DATA_SECRET_FILES+=' redis-sentinel-password'; fi
if runs meilisearch; then DATA_SECRET_FILES+=' meilisearch.toml'; fi
DATA_SECRET_FILES="${DATA_SECRET_FILES# }"

# The release folder's own checks, for this server's parts only.
check_layout_release() {
	say 'Checking the release'
	local name value image
	for image in OPS_IMAGE $(runs api || runs worker && echo API_IMAGE) $(runs storefront && echo STOREFRONT_IMAGE) \
		$(runs admin && echo ADMIN_IMAGE) $(runs portal && echo PORTAL_IMAGE PORTAL_ANSWERS_IMAGE) $(runs console && echo CONSOLE_IMAGE); do
		value="$(release_value "$RELEASE" "$image")"
		[[ "$value" == *@sha256:* ]] || die "$image must be pinned by digest."
	done
	for name in DEPLOY_ENV EDGE_PORT STOREFRONT_HOST ADMIN_HOST API_HOST CDN_HOST SPACES_HOST CCAVENUE_HOST \
		SITE_URL API_URL ADMIN_URL; do
		[[ -n "$(release_value "$RELEASE" "$name")" ]] || die "$name is missing from release.env."
	done
	for name in $DATA_SECRET_FILES; do
		[[ "$name" == mongo-monitor-password ]] && continue
		[[ -s "$SECRETS/$name" ]] || die "secrets/$name is missing or empty."
	done
	if runs mongo; then
		[[ -e "$SECRETS/mongo-monitor-password" ]] || die 'secrets/mongo-monitor-password is missing.'
		[[ -s "$SECRETS/api.env" || -s "$SECRETS/data.env" ]] || die 'secrets/data.env is missing or empty.'
	fi
	if [[ -n "$(layout_value "$RELEASE" PRIVATE_IP)" ]]; then
		[[ -s "$RELEASE/link/nginx.conf" ]] || die 'This server is reached by others but its release has no link/nginx.conf.'
	fi
	for name in nginx.conf certs/ca.pem certs/link.pem certs/link.key; do
		[[ ! -e "$RELEASE/link" || -s "$RELEASE/link/$name" ]] || die "link/$name is missing or empty."
	done
	if runs api || runs worker; then
		[[ -s "$SECRETS/api.env" ]] || die 'secrets/api.env is missing or empty.'
		read_allowed_blank
		local tags deploy_env
		deploy_env="$(release_value "$RELEASE" DEPLOY_ENV)"
		while read -r name tags; do
			[[ -z "$name" || "$name" == \#* ]] && continue
			[[ " $tags " == *' server-only '* && "$deploy_env" == local ]] && continue
			[[ "$ALLOWED_BLANK" == *" $name "* ]] && continue
			grep -q "^$name=." "$SECRETS/api.env" || die "$name has no value in secrets/api.env."
		done <"$RELEASE/required-secrets.txt"
		check_payment_host
		check_addresses
	fi
	if runs edge; then
		check_inputs_certs
		check_release_certs
	fi
	check_agent "$RELEASE"
}

# The edge's certificates, as check_inputs does them, without its whole-release checks.
check_inputs_certs() {
	local name required="$CERT_FILES"
	[[ "$(edge_tls)" == public ]] && required='origin.pem origin.key'
	for name in $required; do
		[[ -s "$SECRETS/$name" || -s "$CERTS/$name" ]] || die "certs/$name is missing or empty."
	done
}

# Health through this server's own edge, for the hosts it answers for (its own parts and those its link reaches).
check_layout_running() {
	say 'Checking health and config'
	local api site admin
	api="$(release_value "$RELEASE" API_URL)"
	site="$(release_value "$RELEASE" SITE_URL)"
	admin="$(release_value "$RELEASE" ADMIN_URL)"
	ops "$RELEASE" sh -s <<SCRIPT
set -eu
fetch() { curl -fsS $(ca_option) --max-time 20 "\$1"; }
case "$REACHES" in *' api '*)
	fetch "$api/health/ready" | jq -e '[.dependencies[] | select(.name != "search") | .status] | all(. == "up")' >/dev/null
	fetch "$api/health/ready" | jq -e '[.dependencies[] | select(.name == "search") | .status] | all(. == "up" or . == "degraded")' >/dev/null ;;
esac
case "$REACHES" in *' shop '*)
	fetch "$site/config.json" | jq -e '.apiUrl == "$api"' >/dev/null
	curl -fsSL $(ca_option) --max-time 20 "$site/" | grep -q '</html>' ;;
esac
case "$REACHES" in *' admin '*)
	fetch "$admin/config.json" | jq -e '.apiUrl == "$api"' >/dev/null
	fetch "$admin/" | grep -q '</html>' ;;
esac
SCRIPT
}

# The data services this server runs, as Compose names them.
local_data_services() {
	local service out=''
	for service in mongo redis meilisearch; do runs "$service" && out+=" $service"; done
	printf '%s' "${out# }"
}

wave_stage() {
	check_layout_release
	# The machine is as large as the layout planned it (lib.sh), before this server pulls or starts anything.
	check_server_size "$RELEASE"
	# Its clock is kept and right (lib.sh), on every server before any server's data services start.
	check_clock "$RELEASE"
	# Each secret and settings file its reader's alone before any wave starts a container: the release arrives root's
	# (receive-release.sh unpacks it as root).
	own_secrets "$SECRETS" "$RELEASE/env"
	mkdir -p "$PUBLIC"
	touch "$PUBLIC/storefront.env" "$PUBLIC/storefront.config.json" "$PUBLIC/admin.config.json"
	if [[ "${PULL_IMAGES:-1}" == 1 ]]; then
		say 'Pulling images'
		compose_for "$RELEASE" --profile ops pull --quiet
	fi
	say 'Staged'
}

# A standby has copied the main (Redis with standbys, owner pick R3-D a): its replication link is up, within
# HEALTH_TIMEOUT seconds. The main itself has nothing to copy, whichever copy that is now: one that the layout starts as
# a standby is a standby from its first moment, and says it is the master only once the Sentinels have made it the main.
redis_synced() {
	local said deadline=$((SECONDS + ${HEALTH_TIMEOUT:-180}))
	[[ "$(layout_value "$RELEASE" REDIS_REPLICA)" == *--replicaof* ]] || return 0
	while :; do
		said="$(compose_for "$RELEASE" exec -T redis sh -c \
			'REDISCLI_AUTH="$(cat /run/secrets/redis-password)" redis-cli -p "${REDIS_PORT:-6379}" --no-auth-warning INFO replication' |
			tr -d '\r')" || said=''
		if grep -qxE 'master_link_status:up|role:master' <<<"$said"; then return 0; fi
		# Asked at least once, however short the time.
		((SECONDS < deadline)) || return 1
		sleep 2
	done
}

wave_data() {
	local services path name
	services="$(local_data_services)"
	[[ -n "$services" ]] || runs redis-sentinel || die 'This server runs no data service.'
	sync_data_secrets
	# The safety copy before the change: Redis where it runs, the database once (its first member's server).
	if [[ "$(release_value "$RELEASE" DEPLOY_ENV)" == production && -L "$CURRENT" ]]; then
		bash "$(dirname "${BASH_SOURCE[0]}")/backup.sh" "$(readlink "$CURRENT")" now
	fi
	path="$(layout_value "$RELEASE" DATA_VOLUME_PATH)"
	if [[ -n "$path" ]]; then
		[[ -d "$path" ]] || die "The data volume is not mounted at $path."
		for name in mongo_data mongo_configdb redis_data meili_data console_data portal_answers; do
			install -d -m 0700 "$path/$name"
		done
		# The portal's program runs as its image's `node` user, which must own its folder.
		if runs portal-service; then chown 1000:1000 "$path/portal_answers"; fi
	fi
	touch "$SWITCHED"
	sync_link "$RELEASE"
	say 'Starting data services'
	# shellcheck disable=SC2086 # one service per word
	[[ -z "$services" ]] || compose_for "$RELEASE" up --detach --wait --wait-timeout "$HEALTH_TIMEOUT" $services
	# A Sentinel starts once this server's Redis, when it is a standby, has copied the main: from one Redis to three,
	# the standbys sync before any Sentinel could choose one of them.
	if runs redis-sentinel; then
		if runs redis; then redis_synced || die "This server's Redis did not finish copying the main."; fi
		say 'Starting the Redis Sentinel'
		compose_for "$RELEASE" up --detach --no-deps --wait --wait-timeout "$HEALTH_TIMEOUT" redis-sentinel
	fi
	set +e
	(
		set -e
		if [[ -n "$ROTATING" ]]; then rotate_data_secrets "$RELEASE" "$DATA_BEFORE" "$RESTART_DATABASE" "$ROTATING"; fi
		if runs mongo; then ensure_database "$RELEASE"; fi
		# Every member holds both keys once the last member's wave runs: each restarts with them (F-MONGO-SET).
		if [[ -f "$RELEASE/.keyfile-two" ]] && last_member "$RELEASE"; then roll_database "$RELEASE"; fi
		if runs meilisearch; then ensure_layout_search_key "$RELEASE"; fi
	)
	local prepared=$?
	set -e
	if [[ "$prepared" -ne 0 ]]; then
		restore_data_secrets "$RELEASE" "$DATA_BEFORE"
		die 'The data services could not be prepared. Every rotated secret is back.'
	fi
}

wave_steps() {
	runs api || die 'The release steps run on the API server.'
	sync_link "$RELEASE"
	say 'Running the release steps'
	compose_for "$RELEASE" run --rm --no-deps -T api node dist/release-steps.js --postal-places \
		--release "$(basename "$RELEASE")"
}

wave_apps() {
	sync_link "$RELEASE"
	render_public_config
	touch "$SWITCHED"
	if runs edge; then install_certs; fi
	say 'Starting the apps'
	swap_apps "$RELEASE" no-edge
}

wave_edges() {
	runs edge || die 'This server runs no edge.'
	sync_link "$RELEASE"
	touch "$SWITCHED"
	[[ -d "$CERTS_BEFORE" ]] || install_certs
	[[ -s "$PUBLIC/storefront.config.json" ]] || render_public_config
	sync_edge "$RELEASE"
	install_fallback_pages
	check_layout_running
}

# join (move-part.sh): the data services this release adds or changes here, with the link and their files. Where
# this server holds the live copy the database login is made sure of (and its member renamed); a copy that is
# joining (MOVE_JOINING) only starts, empty: it follows the live one.
wave_join() {
	local services path name
	services="$(local_data_services)"
	[[ -n "$services" ]] || die 'This server holds no data part of the move.'
	sync_data_secrets
	path="$(layout_value "$RELEASE" DATA_VOLUME_PATH)"
	if [[ -n "$path" ]]; then
		[[ -d "$path" ]] || die "The data volume is not mounted at $path."
		for name in mongo_data mongo_configdb redis_data meili_data; do install -d -m 0700 "$path/$name"; done
	fi
	sync_link "$RELEASE"
	say 'Starting the data services of the move'
	# shellcheck disable=SC2086 # one service per word
	compose_for "$RELEASE" up --detach --no-deps --wait --wait-timeout "$HEALTH_TIMEOUT" $services
	if runs mongo && [[ "$(layout_value "$RELEASE" MOVE_JOINING)" != mongo ]]; then ensure_database "$RELEASE"; fi
	if runs meilisearch; then ensure_layout_search_key "$RELEASE"; fi
}

# link (move-part.sh): the part's name points where this release says, now. The link's files, the data services'
# names here, then a restart of the link that ends every open connection, so the apps reconnect to the new place.
wave_link() {
	local services
	runs link && [[ -f "$RELEASE/link/nginx.conf" ]] || die 'This release has no link/nginx.conf.'
	sync_link "$RELEASE"
	services="$(local_data_services)"
	# shellcheck disable=SC2086 # one service per word
	[[ -z "$services" ]] || compose_for "$RELEASE" up --detach --no-deps --wait --wait-timeout "$HEALTH_TIMEOUT" $services
	compose_for "$RELEASE" restart link >/dev/null
	say 'Link switched'
}

# A database of several members that changed its keyfile drops the old key now that every member runs with both:
# each server keeps the new key alone, and the last member's live step restarts them all once more.
keep_new_keyfile() {
	[[ -f "$RELEASE/.keyfile-two" ]] || return 0
	put_data_secret "$RELEASE/secrets/mongo-keyfile" mongo-keyfile
	rm -f "$RELEASE/.keyfile-two"
	say 'data-secrets/mongo-keyfile holds the new key alone'
	if last_member "$RELEASE"; then roll_database "$RELEASE" || die 'The database members did not all come back with the new key alone: use SSH.'; fi
}

wave_live() {
	local command
	keep_new_keyfile
	for command in receive-release.sh observe.sh; do
		[[ -s "$RELEASE/bin/$command" ]] || continue
		cmp -s "$RELEASE/bin/$command" "$SAHA_TEXTILE_ROOT/bin/$command" && continue
		install -d -m 0755 "$SAHA_TEXTILE_ROOT/bin"
		install -m 0755 "$RELEASE/bin/$command" "$SAHA_TEXTILE_ROOT/bin/$command"
		say "bin/$command brought up to date"
	done
	if [[ -L "$CURRENT" ]]; then
		retire_extra "$(readlink "$CURRENT")" "$RELEASE"
		ln -sfn "$(readlink "$CURRENT")" "$PREVIOUS"
	fi
	ln -sfn "$RELEASE" "$CURRENT"
	# Every copy of Redis has its new password by now (this wave runs after every data wave).
	if [[ -e "$DATA_BEFORE/redis-password" || -e "$DATA_BEFORE/redis-sentinel-password" ]]; then
		sentinel_signs_in "$RELEASE" always ||
			warn "Redis's Sentinel did not sign in with the new password: it tries again within ten minutes."
	fi
	# Only once live, as in deploy.sh: until then a server that stops comes back with the old release (bin/boot.sh).
	rm -rf "$CERTS_BEFORE" "$DATA_BEFORE"
	rm -f "$SWITCHED"
	prune_releases
	say 'Release is live'
	sync_agent "$RELEASE" || warn 'The server agent step stopped early. The release is live all the same.'
	sync_scaler "$RELEASE"
	sync_reboot "$RELEASE"
}

wave_undo() {
	if [[ ! -f "$SWITCHED" ]]; then
		say 'Nothing had changed on this server.'
		return 0
	fi
	restore_certs
	restore_data_secrets "$RELEASE" "$DATA_BEFORE"
	if [[ -L "$CURRENT" && ! -f "$(readlink "$CURRENT")/.retired" ]]; then
		say 'Putting the previous release back'
		sync_link "$(readlink "$CURRENT")"
		swap_apps "$(readlink "$CURRENT")" || die 'The previous release did not come back: use SSH.'
		retire_extra "$RELEASE" "$(readlink "$CURRENT")"
	else
		say 'No previous release on this server: stopping what this release started'
		wave_retire
	fi
	rm -f "$SWITCHED"
	say 'Put back'
}

wave_retire() {
	local service containers
	for service in $(compose_for "$RELEASE" config --services 2>/dev/null); do
		case "$service" in mongo | redis | meilisearch) continue ;; esac
		containers="$(compose_for "$RELEASE" ps --all --quiet "$service")"
		[[ -n "$containers" ]] || continue
		# shellcheck disable=SC2086 # one container id per word; each stops within its own grace
		docker stop $containers >/dev/null && docker rm $containers >/dev/null
		say "Stopped $service"
	done
	# This server runs none of this release's parts now, so its next start brings none back (bin/boot.sh).
	touch "$RELEASE/.retired"
}

case "$WAVE" in
stage) wave_stage ;;
data) wave_data ;;
steps) wave_steps ;;
apps) wave_apps ;;
edges) wave_edges ;;
live) wave_live ;;
join) wave_join ;;
link) wave_link ;;
check) check_layout_running ;;
undo) wave_undo ;;
retire) wave_retire ;;
*) die "$WAVE is not a wave: stage, data, steps, apps, edges, live, undo, retire, join, link or check." ;;
esac
