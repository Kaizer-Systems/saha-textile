/**
 * The link's settings on one server (Servers Anywhere brief A3, F): Nginx stream blocks. Going out, each name a part
 * on another server answers to (api.production.internal, and its Compose name) listens here and goes to that
 * server's private address over TLS, presenting this server's certificate and checking the other's name against
 * the environment's internal certificate authority. Coming in, each of this server's parts that another server
 * needs listens (on its port plus 10000 inside the container, published on the private address only) for TLS from a
 * certificate of the same authority, and goes on to the part by its Compose name.
 *
 * The file holds the other servers' private addresses, so it is written into the release folder on the runner and
 * never printed (split.mjs).
 */
import { INBOUND_OFFSET, PARTS, internalName } from './parts.mjs';
import { isPublic } from './layout.mjs';
import { LayoutError } from './yaml.mjs';

/** Where the link's files sit inside its container. */
export const LINK_DIR = '/etc/nginx/link';

/** A private IPv4 address (RFC 1918), the only kind a link connects to. */
export const PRIVATE_ADDRESS =
	/^(?:10(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}|172\.(?:1[6-9]|2\d|3[01])(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){2}|192\.168(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){2})$/;

/**
 * @param {import('./plan.mjs').ServerPlan} server
 * @param {{ environment: string, addresses: Record<string, string> }} options
 *   addresses: each server's PRIVATE_IP, from Infisical (/servers/<name>)
 */
export function renderLinkConf(server, { environment, addresses }) {
	const lines = [
		`# ${server.name}'s link (${environment}), written by scripts/deploy/layout/link.mjs for one release. The next`,
		'# release writes it again; changed by hand, it is lost then.',
		'worker_processes 1;',
		'pid /tmp/link.pid;',
		'error_log /dev/stderr warn;',
		'events {',
		'\tworker_connections 1024;',
		'}',
		'stream {',
		"\t# Docker's DNS, so a part's copies are found as they come and go.",
		'\tresolver 127.0.0.11 valid=5s ipv6=off;',
		// A public part's copies are a list kept by name (the `resolve` lines bin/lib.sh writes, the edge's own). While no
		// container answers to that name, Docker's DNS passes the question on to the server's own resolver, and after any
		// answer but "no such name" (a failure, a refusal, none in time) Nginx keeps the list it had and asks again only
		// after this limit, 30 seconds unless set: for that long the other servers' connections went to the address the
		// part had before. A second is also how long a connection to a data part waits for the name's answer.
		"\t# A list by name that could not be read is asked for again a second later, not after Nginx's own 30.",
		'\tresolver_timeout 1s;',
		'\tproxy_connect_timeout 5s;',
		// Database and queue connections stay open and quiet for long stretches.
		'\tproxy_timeout 1h;',
		'\tproxy_socket_keepalive on;',
		'\tssl_protocols TLSv1.3;',
		'\tproxy_ssl_protocols TLSv1.3;',
		`\tssl_certificate ${LINK_DIR}/certs/link.pem;`,
		`\tssl_certificate_key ${LINK_DIR}/certs/link.key;`,
		`\tssl_client_certificate ${LINK_DIR}/certs/ca.pem;`,
		'\tssl_verify_client on;',
		`\tproxy_ssl_certificate ${LINK_DIR}/certs/link.pem;`,
		`\tproxy_ssl_certificate_key ${LINK_DIR}/certs/link.key;`,
		`\tproxy_ssl_trusted_certificate ${LINK_DIR}/certs/ca.pem;`,
		'\tproxy_ssl_verify on;',
		'\tproxy_ssl_verify_depth 2;',
	];
	const addressOf = (/** @type {string} */ name) => {
		const address = addresses[name];
		if (!address || !PRIVATE_ADDRESS.test(address)) {
			throw new LayoutError(`${name} has no private address (PRIVATE_IP in /servers/${name}).`);
		}
		return address;
	};
	// A part on several servers (R3-E d) is one listener with several addresses: a server that does not answer is
	// skipped for 10 seconds and the connection tries the next.
	for (const port of [...new Set(server.outbound.map((out) => out.port))]) {
		const group = server.outbound.filter((out) => out.port === port);
		const [first] = group;
		const names = [...new Set(group.flatMap((out) => out.names))];
		const servers = group.map((out) => out.server);
		if (group.length === 1) {
			lines.push(
				'',
				`\t# Out: ${first.part} on ${first.server}, as ${names.join(' and ')}.`,
				'\tserver {',
				`\t\tlisten ${port};`,
				`\t\tproxy_pass ${addressOf(first.server)}:${port};`,
				'\t\tproxy_ssl on;',
				`\t\tproxy_ssl_name ${internalName(first.part, environment)};`,
				'\t}',
			);
			continue;
		}
		lines.push(
			'',
			`\t# Out: ${first.part} on ${servers.join(', ')}, as ${names.join(' and ')}.`,
			`\tupstream out_${port} {`,
			...servers.map((name) => `\t\tserver ${addressOf(name)}:${port} max_fails=1 fail_timeout=10s;`),
			'\t}',
			'\tserver {',
			`\t\tlisten ${port};`,
			`\t\tproxy_pass out_${port};`,
			'\t\tproxy_next_upstream on;',
			'\t\tproxy_next_upstream_tries 2;',
			'\t\tproxy_next_upstream_timeout 10s;',
			'\t\tproxy_ssl on;',
			`\t\tproxy_ssl_name ${internalName(first.part, environment)};`,
			'\t}',
		);
	}
	for (const item of server.inbound) {
		const service = PARTS[item.part].services[0];
		// A public part goes to the same list of copies as this server's edge (bin/lib.sh writes upstreams/<service>.conf
		// beside it), so a copy taken out of traffic, or stopping within its grace, gets no new connection from the
		// other servers either; the data parts by their Compose name.
		lines.push(
			'',
			`\t# In: ${item.part} here, for ${item.from.join(', ')}.`,
			...(isPublic(item.part)
				? [
						`\tupstream in_${service} {`,
						`\t\tzone in_${service} 64k;`,
						`\t\tinclude ${LINK_DIR}/upstreams/${service}.conf;`,
						'\t}',
						'\tserver {',
						`\t\tlisten ${item.port + INBOUND_OFFSET} ssl;`,
						`\t\tproxy_pass in_${service};`,
						'\t}',
					]
				: [
						'\tserver {',
						`\t\tlisten ${item.port + INBOUND_OFFSET} ssl;`,
						`\t\tset $part ${service}:${item.port};`,
						'\t\tproxy_pass $part;',
						'\t}',
					]),
		);
	}
	if (server.outbound.length === 0 && server.inbound.length === 0) {
		lines.push('', '\t# Nothing crosses servers from here in this layout.');
	}
	lines.push('}');
	return `${lines.join('\n')}\n`;
}
