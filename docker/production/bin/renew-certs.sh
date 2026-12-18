#!/usr/bin/env bash
# A public certificate for an environment not behind Cloudflare (EDGE_TLS=public; Release Path brief M10,
# owner 2026-11-23: DigitalOcean DNS available when wanted):
#
#   bin/renew-certs.sh <release-folder>
#
# Gets, or renews when it has fewer than 30 days left, one Let's Encrypt certificate for the shop, admin
# and API hosts by DNS-01 at DigitalOcean DNS (secrets/do-dns-token), then rewrites certs/origin.pem and
# origin.key in place (the edge mounts each as a single file) and reloads the edge. Run by a deploy that
# finds the certificate missing or ending, and daily by the server's timer. Does nothing behind
# Cloudflare. Prints names only.
#
# One renewal per environment (F-CERT-ONCE), however many edges serve the hosts: the API keeps the environment's
# current certificate (GET and PUT /ops/certificates/public, sealed in its database), and an edge takes that copy
# while it has more than 30 days left. Only when it has not does one edge renew, under the environment's
# `certificate` lock (bin/env-lock.sh), and hand the new one to the API; an edge that finds the lock held leaves it to
# that one and takes the copy the next day. With no such address in the API, or no lock to take, each edge renews its
# own as before.
source "$(dirname "${BASH_SOURCE[0]}")/env-lock.sh"

RELEASE="$(cd "${1:?Usage: renew-certs.sh <release-folder>}" && pwd)"
LEGO_IMAGE='goacme/lego:v5.6.0@sha256:6f1583fc026a455ea46a7a5858c576105bb69c2e2de69db391cab7f14750350c'

if [[ "$(release_value "$RELEASE" EDGE_TLS)" != public ]]; then
	say 'Behind Cloudflare: no public certificate to keep.'
	exit 0
fi
email="$(release_value "$RELEASE" ACME_EMAIL)"
[[ -n "$email" ]] || die 'ACME_EMAIL is missing from release.env.'
[[ -s "$RELEASE/secrets/do-dns-token" ]] || die 'secrets/do-dns-token is empty: DNS-01 needs a DigitalOcean DNS token.'
hosts="$(release_value "$RELEASE" STOREFRONT_HOST),$(release_value "$RELEASE" ADMIN_HOST),$(release_value "$RELEASE" API_HOST)"
store="$SAHA_TEXTILE_ROOT/acme"
install -d -m 0700 "$store"

install -d -m 0755 "$SAHA_TEXTILE_ROOT/certs"
changed=0
# Puts <from> in certs/<name> with <mode>, in place (the edge mounts each as a single file).
install_cert() {
	local from="$1" mode="$3" to="$SAHA_TEXTILE_ROOT/certs/$2"
	cmp -s "$from" "$to" && return 0
	if [[ -e "$to" ]]; then
		chmod "$mode" "$to"
		cat "$from" >"$to"
	else
		install -m "$mode" "$from" "$to"
	fi
	changed=1
}
# Reloads the edge when a file changed, and says which happened.
finish() {
	if [[ "$changed" == 1 ]]; then
		edge="$(compose_for "$RELEASE" ps --quiet edge 2>/dev/null | head -n 1)"
		[[ -z "$edge" ]] || docker exec "$edge" nginx -s reload >/dev/null 2>&1 || true
		say "certs/origin.pem renewed${1:+ $1}"
	else
		say 'The public certificate is current.'
	fi
	exit 0
}

work="$(mktemp -d)"
trap 'rm -rf "$work"; env_lock_release' EXIT
# The environment's copy, when the API holds one with more than 30 days left: no order at Let's Encrypt.
if [[ -n "$(ops_lock_key "$RELEASE")" ]]; then
	answer="$(ops_call "$RELEASE" GET /ops/certificates/public)" || true
	if [[ "${answer##*$'\n'}" == 200 ]]; then
		body="${answer%$'\n'*}"
		json_field "$body" pem | base64 -d >"$work/shared.pem" 2>/dev/null || true
		json_field "$body" key | base64 -d >"$work/shared.key" 2>/dev/null || true
		if [[ -s "$work/shared.pem" && -s "$work/shared.key" ]] &&
			openssl x509 -noout -checkend 2592000 -in "$work/shared.pem" >/dev/null 2>&1; then
			install_cert "$work/shared.pem" origin.pem 0644
			install_cert "$work/shared.key" origin.key 0600
			finish "from the environment's copy"
		fi
	fi
fi
if ! env_lock_take "$RELEASE" certificate certificate "$(env_lock_holder "$RELEASE" certificate)" 0; then
	say "Another edge is renewing the certificate: $ENV_LOCK_HELD. This one takes its copy next time."
	exit 0
fi

# The token reaches lego through a private file, never a command line or a log.
envfile="$work/lego.env"
printf 'DO_AUTH_TOKEN=%s\n' "$(cat "$RELEASE/secrets/do-dns-token")" >"$envfile"
say 'Asking Let'"'"'s Encrypt (DNS-01 at DigitalOcean)'
docker run --rm --env-file "$envfile" -e LEGO_PATH=/lego -v "$store:/lego" "$LEGO_IMAGE" \
	run --accept-tos --email "$email" --dns digitalocean --domains "$hosts" --renew-days 30 >/dev/null 2>&1 ||
	die "Let's Encrypt or DigitalOcean DNS refused the certificate. Check the token and the DNS zone."

first="${hosts%%,*}"
crt="$store/certificates/$first.crt"
key="$store/certificates/$first.key"
[[ -s "$crt" && -s "$key" ]] || die 'No certificate was left in the store.'
install_cert "$crt" origin.pem 0644
install_cert "$key" origin.key 0600
# The holder of the lock hands the certificate to the API for the other edges (base64: no escaping on the way).
if [[ -n "$ENV_LOCK_TOKEN" ]]; then
	shared="{\"pem\":\"$(base64 <"$crt" | tr -d '\n')\",\"key\":\"$(base64 <"$key" | tr -d '\n')\"}"
	answer="$(ops_call "$RELEASE" PUT /ops/certificates/public "$shared")" || true
	[[ "${answer##*$'\n'}" =~ ^20[04]$ ]] ||
		warn 'The API did not keep the certificate for the other edges: each renews its own until it does.'
fi
finish
