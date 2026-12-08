#!/usr/bin/env bash
# The environment's own certificate authority and the links' certificates (Servers Anywhere brief A8, F).
#
#   internal-tls.sh ca <empty folder> <environment>
#       A new authority: ca.pem and ca.key (EC P-256, 10 years, may sign server certificates only). Made once per
#       environment, on the owner's Mac; both go into Infisical /internal-tls as CA_CERT and CA_KEY, where only the
#       deploy identity reads the key. The folder is then deleted.
#   internal-tls.sh issue <authority folder> <empty folder> <name> [<name> ...]
#       One link's certificate for one release: link.pem, link.key and ca.pem, 90 days, its names as DNS names, for
#       both ends of a TLS connection (server and client). The deploy issues a new one for every server on every
#       release, so none comes near its end.
#   internal-tls.sh check <folder> [<name>]
#       Says whether link.pem was signed by ca.pem, belongs to link.key, has the name, and how many days it has left.
#
# openssl only. Prints names and days, never a key.
set -euo pipefail
umask 077

die() {
	printf 'FAILED: %s\n' "$*" >&2
	exit 1
}

command -v openssl >/dev/null 2>&1 || die 'openssl is needed.'

NAME='^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$'

empty_folder() {
	[[ -n "$1" ]] || die 'Name a folder.'
	mkdir -p "$1"
	[[ -z "$(ls -A "$1")" ]] || die "$1 must be empty."
}

new_key() {
	openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$1" 2>/dev/null || die 'The key could not be made.'
	chmod 600 "$1"
}

make_ca() {
	local out="$1" environment="$2" config
	[[ "$environment" =~ ^(development|staging|production|tools)$ ]] || die 'The environment is development, staging, production or tools.'
	empty_folder "$out"
	new_key "$out/ca.key"
	config="$(mktemp)"
	cat >"$config" <<CONFIG
[req]
distinguished_name = name
prompt = no
x509_extensions = authority
[name]
CN = Saha Textile ${environment} internal authority
[authority]
basicConstraints = critical, CA:TRUE, pathlen:0
keyUsage = critical, keyCertSign, cRLSign
subjectKeyIdentifier = hash
CONFIG
	openssl req -x509 -new -key "$out/ca.key" -sha256 -days 3650 -config "$config" -out "$out/ca.pem" 2>/dev/null ||
		{
			rm -f "$config"
			die 'The authority could not be made.'
		}
	rm -f "$config"
	chmod 644 "$out/ca.pem"
	printf 'Made the %s internal authority: store ca.pem as CA_CERT and ca.key as CA_KEY in Infisical /internal-tls.\n' "$environment"
}

issue() {
	local authority="$1" out="$2" name names='' extensions request serial
	shift 2
	[[ -s "$authority/ca.pem" && -s "$authority/ca.key" ]] || die 'The authority folder needs ca.pem and ca.key.'
	(($# > 0)) || die 'Name at least one name.'
	for name in "$@"; do
		[[ "$name" =~ $NAME ]] || die "$name is not a DNS name."
		names+="${names:+,}DNS:$name"
	done
	empty_folder "$out"
	new_key "$out/link.key"
	extensions="$(mktemp)"
	request="$(mktemp)"
	printf 'basicConstraints = critical, CA:FALSE\nkeyUsage = critical, digitalSignature\nextendedKeyUsage = serverAuth, clientAuth\nsubjectAltName = %s\n' \
		"$names" >"$extensions"
	serial="0x$(openssl rand -hex 16)"
	if ! openssl req -new -key "$out/link.key" -subj "/CN=$1" -out "$request" 2>/dev/null ||
		! openssl x509 -req -in "$request" -CA "$authority/ca.pem" -CAkey "$authority/ca.key" -set_serial "$serial" \
			-days 90 -sha256 -extfile "$extensions" -out "$out/link.pem" 2>/dev/null; then
		rm -f "$extensions" "$request"
		die "The certificate for $1 could not be made."
	fi
	rm -f "$extensions" "$request"
	cp "$authority/ca.pem" "$out/ca.pem"
	chmod 644 "$out/link.pem" "$out/ca.pem"
	printf 'Issued %s for 90 days (%d names).\n' "$1" "$#"
}

check() {
	local dir="$1" name="${2:-}" end now days
	[[ -s "$dir/link.pem" && -s "$dir/link.key" && -s "$dir/ca.pem" ]] || die "$dir needs link.pem, link.key and ca.pem."
	openssl verify -CAfile "$dir/ca.pem" "$dir/link.pem" >/dev/null 2>&1 || die 'link.pem was not signed by ca.pem.'
	[[ "$(openssl x509 -noout -pubkey -in "$dir/link.pem")" == "$(openssl pkey -pubout -in "$dir/link.key")" ]] ||
		die 'link.pem and link.key do not belong together.'
	if [[ -n "$name" ]]; then
		openssl x509 -noout -ext subjectAltName -in "$dir/link.pem" 2>/dev/null | grep -qF "DNS:$name" ||
			die "link.pem does not name $name."
	fi
	end="$(openssl x509 -noout -enddate -in "$dir/link.pem" | cut -d= -f2)"
	now="$(date -u +%s)"
	if date -u -d "$end" +%s >/dev/null 2>&1; then
		days=$((($(date -u -d "$end" +%s) - now) / 86400))
	else
		days=$((($(date -j -u -f '%b %e %T %Y %Z' "$end" +%s) - now) / 86400))
	fi
	((days > 0)) || die 'link.pem has expired.'
	printf 'link.pem is good for %d more days.\n' "$days"
}

case "${1:-}" in
ca) make_ca "${2:-}" "${3:-}" ;;
issue)
	(($# >= 4)) || die 'Usage: internal-tls.sh issue <authority folder> <empty folder> <name> [<name> ...]'
	shift
	issue "$@"
	;;
check) check "${2:?Usage: internal-tls.sh check <folder> [<name>]}" "${3:-}" ;;
*) die 'Usage: internal-tls.sh ca|issue|check …' ;;
esac
