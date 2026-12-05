#!/bin/sh
# Writes the API sandbox's block for this start of the portal (Servers Anywhere brief B). Nginx's image runs it
# before Nginx starts (/docker-entrypoint.d).
#
# The address was fixed and checked when the image was built (scripts/portal/sandbox-target.mjs: staging's sandbox,
# never production). Here it is only connected when its name resolves on this server, which is the layout's job
# (it maps <name>.staging.internal to staging's private address), and, for https, when staging's internal
# certificate authority is mounted. Otherwise /sandbox/api/ answers 503 and the portal starts anyway.
#
#   40-portal-sandbox.sh [target-file] [ca-file] [out-file] [off-file]    (the defaults are the image's paths)
set -eu

target_file="${1:-/etc/nginx/portal/sandbox-target}"
ca_file="${2:-/etc/portal/tls/internal-ca.pem}"
out="${3:-/tmp/portal-sandbox.conf}"
off="${4:-/etc/nginx/portal/sandbox-off.conf}"

off_with() {
	echo "portal-sandbox: $1; /sandbox/api/ answers 503."
	cp "$off" "$out"
	exit 0
}

target="$(head -n 1 "$target_file" 2>/dev/null || true)"
[ -n "$target" ] || off_with "no sandbox in this build"
# The build checked it already; checked again so nothing but a staging name ever reaches Nginx's configuration.
echo "$target" | grep -Eq '^https?://([a-z0-9-]+\.)+staging\.internal(:[0-9]{1,5})?$' ||
	off_with "the built sandbox address is not staging's"

host_port="${target#*://}"
host="${host_port%%:*}"
getent hosts "$host" >/dev/null 2>&1 || off_with "$host does not resolve on this server"

tls=""
case "$target" in
https://*)
	[ -s "$ca_file" ] || off_with "https needs staging's internal certificate authority at $ca_file"
	tls="	proxy_ssl_server_name on;
	proxy_ssl_name $host;
	proxy_ssl_verify on;
	proxy_ssl_verify_depth 2;
	proxy_ssl_trusted_certificate $ca_file;
"
	;;
esac

cat >"$out" <<EOF
location /sandbox/api/ {
	include /etc/nginx/portal/headers.conf;
	proxy_pass $target/;
	include /etc/nginx/portal/sandbox-proxy.conf;
$tls}
EOF
echo "portal-sandbox: /sandbox/api/ goes to $host."
