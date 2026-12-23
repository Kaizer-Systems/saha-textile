/**
 * Each server's DigitalOcean Cloud Firewall, from the layout (Servers Anywhere brief F): it sits outside the server,
 * so Docker's published ports cannot get round it as they get round UFW. In: the edge's port from Cloudflare's
 * ranges only on a server with an edge; each part another server needs, from those servers only (named by droplet
 * tag, so no address is written here). SSH stays closed: it goes through the Cloudflare tunnel. Out: everything.
 *
 * This writes the plan and the request body only; the Release Console applies it with its own DigitalOcean key.
 */
import { LayoutError } from './yaml.mjs';

/** The edge's port, as servers.mjs opens it today. */
export const EDGE_PORT = 443;

/** The edge's private health listener (several servers only): the other servers' watchers ask it each part's readiness. */
export const EDGE_HEALTH_PORT = 8091;

/** The droplet tags of one server: the brand, the environment, and the server itself. */
export function serverTags(environment, server) {
	return ['saha-textile', `saha-textile-${environment}`, `saha-textile-${environment}-${server}`];
}

/**
 * @typedef {{ port: number, from: { cloudflare: true } | { servers: string[], tags: string[] } }} FirewallRule
 * @typedef {{ server: string, name: string, tag: string, inbound: FirewallRule[] }} FirewallPlan
 */

/**
 * @param {import('./plan.mjs').ServerPlan} server
 * @param {string} environment
 * @returns {FirewallPlan}
 */
export function firewallPlan(server, environment) {
	const tag = serverTags(environment, server.name)[2];
	/** @type {FirewallRule[]} */
	const inbound = [];
	if (server.edge) inbound.push({ port: EDGE_PORT, from: { cloudflare: true } });
	if (server.checkedBy.length > 0) {
		inbound.push({
			port: EDGE_HEALTH_PORT,
			from: {
				servers: [...server.checkedBy],
				tags: server.checkedBy.map((name) => serverTags(environment, name)[2]),
			},
		});
	}
	for (const item of server.inbound) {
		inbound.push({
			port: item.port,
			from: { servers: [...item.from], tags: item.from.map((name) => serverTags(environment, name)[2]) },
		});
	}
	return { server: server.name, name: tag, tag, inbound };
}

/**
 * The request body for DigitalOcean's `POST /v2/firewalls` (or PUT to update), with Cloudflare's ranges read when
 * it is applied.
 * @param {FirewallPlan} plan
 * @param {string[]} cloudflareRanges
 */
export function digitalOceanFirewall(plan, cloudflareRanges) {
	const cidrs = cloudflareRanges
		.map((range) => range.trim())
		.filter((range) => /^[0-9a-f.:]+\/\d{1,3}$/i.test(range));
	if (plan.inbound.some((rule) => 'cloudflare' in rule.from) && cidrs.length < 5) {
		throw new LayoutError("Cloudflare's address ranges could not be read.");
	}
	const everywhere = { addresses: ['0.0.0.0/0', '::/0'] };
	return {
		name: plan.name,
		tags: [plan.tag],
		inbound_rules: plan.inbound.map((rule) => ({
			protocol: 'tcp',
			ports: String(rule.port),
			sources: 'cloudflare' in rule.from ? { addresses: cidrs } : { tags: rule.from.tags },
		})),
		outbound_rules: [
			{ protocol: 'tcp', ports: '0', destinations: everywhere },
			{ protocol: 'udp', ports: '0', destinations: everywhere },
			{ protocol: 'icmp', destinations: everywhere },
		],
	};
}
