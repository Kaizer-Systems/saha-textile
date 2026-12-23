import { z } from 'zod';

import { agentNameSchema } from './agent.js';
import { layoutPartSchema } from './layout.js';
import { scalerCopyNameSchema } from './scaler.js';
import { restartRequestSchema } from './server-restart.js';

/**
 * Run › Load balancing and Edge › Cloudflare › Server rotation (droplet brief Part 6 and Part 7, R5-A, R5-B): which
 * server gets each visitor (Cloudflare's part: one address per server for each public name, taking turns) and which
 * copy on that server answers (Nginx's part: the least busy copy). The console API reads the layout, each server's
 * droplet address and the zone's DNS records; the copies, their health and their traffic come live from the agents.
 * Taking a copy out of traffic, or a server out of the rotation, and putting either back go through GitHub workflows
 * (traffic.yml, rotation.yml), whose production environment waits for the owner's approval, like a restart.
 */

/** The parts a visitor's request reaches through Nginx, each under its own public name. */
export const VISITOR_PARTS = ['shop', 'api', 'admin'] as const;
export const visitorPartSchema = z.enum(VISITOR_PARTS);
export type VisitorPart = z.infer<typeof visitorPartSchema>;

/** One server of the environment's layout (or its one server without a layout file). */
export const balancingServerSchema = z.object({
	name: z.string(),
	/** The layout's parts on it; the edge runs on every server that serves a public name. */
	parts: z.array(layoutPartSchema),
	/** Its droplet's public address, or null when DigitalOcean could not be read or has no droplet of that name. */
	address: z.string().nullable(),
	/** Its database member votes but never leads (the layout's `neverLeads`, F-MONGO-SET). */
	neverLeads: z.boolean().default(false),
});
export type BalancingServer = z.infer<typeof balancingServerSchema>;

/** One public name: the part it serves, the environment's host for it, and the addresses Cloudflare holds for it. */
export const balancingNameSchema = z.object({
	part: visitorPartSchema,
	/** The environment's host for that part (sahatextile.com, api.sahatextile.com); null when it lists none. */
	host: z.string().nullable(),
	/** The A and AAAA records' addresses in the zone for that host; null while the zone could not be read. */
	addresses: z.array(z.string()).nullable(),
});
export type BalancingName = z.infer<typeof balancingNameSchema>;

/** One change from both steps, newest first: a person's, a workflow's, or the scaler's. */
export const balancingChangeSchema = z.object({
	at: z.string(),
	text: z.string().max(400),
	/** Its dot: g done or back, a needs a look, r failed, m by itself. */
	tone: z.enum(['g', 'a', 'r', 'm']),
	kind: z.enum(['traffic', 'rotation', 'scale', 'scaler']),
});
export type BalancingChange = z.infer<typeof balancingChangeSchema>;

/** What the console API reads for an environment's Load balancing screens (the live part comes from the agents). */
export const balancingViewSchema = z.object({
	environment: z.string(),
	/** `default`: the branch has no layout file, so every part runs on the environment's one server. */
	source: z.enum(['file', 'default']),
	servers: z.array(balancingServerSchema),
	/** Each part's standing count (the layout's `copies:`, with the defaults filled in). */
	copies: z.record(z.string(), z.number().int()),
	names: z.array(balancingNameSchema),
	/** The Cloudflare zone the names live in, or null when the repository has none. */
	zone: z.string().nullable(),
	/** Whether the zone's records could be read, and why not. */
	dns: z.object({ state: z.enum(['ok', 'not-connected', 'error']), message: z.string() }),
	/** Cloudflare's own retry on the next address, when its API says; null when it does not. */
	failover: z.boolean().nullable(),
	changes: z.array(balancingChangeSchema).max(50),
});
export type BalancingView = z.infer<typeof balancingViewSchema>;

/* ------------------------------------------------------------------------------------------ the two workflows -- */

export const trafficDirectionSchema = z.enum(['out', 'in']);
export type TrafficDirection = z.infer<typeof trafficDirectionSchema>;

/** The workflow that takes one copy out of traffic or puts it back (receive-release.sh `traffic`). */
export const TRAFFIC_WORKFLOW = 'traffic.yml';
/** Its job's name starts with this (`Traffic on production`). */
export const TRAFFIC_JOB = 'Traffic on';
/** The start of a traffic run's name: `Traffic production · saha-textile-api-2 out on saha-textile-production · request <id> · main`. */
export function trafficRunTitle(
	environment: string,
	copy: string,
	direction: TrafficDirection,
	server: string,
	request: string,
): string {
	return `Traffic ${environment} · ${copy} ${direction} on ${server} · request ${request} · `;
}

/** The workflow that takes a server's addresses out of Cloudflare's rotation or puts them back (Phase C). */
export const ROTATION_WORKFLOW = 'rotation.yml';
/** Its job's name starts with this (`Rotation on production`). */
export const ROTATION_JOB = 'Rotation on';
/** The start of a rotation run's name: `Rotation production · saha-textile-production-2 out · request <id> · main`. */
export function rotationRunTitle(
	environment: string,
	server: string,
	direction: TrafficDirection,
	request: string,
): string {
	return `Rotation ${environment} · ${server} ${direction} · request ${request} · `;
}

/** A PIN, a password, or a passkey check's one-time code (the device check). */
const confirmation = z.string().min(6).max(200);
const runId = z.number().int().positive();

/** Take a copy out of traffic, or put it back: which server, which copy, which way, after the device check. */
export const startTrafficSchema = z.object({
	pin: confirmation,
	server: agentNameSchema,
	copy: scalerCopyNameSchema,
	direction: trafficDirectionSchema,
});
export type StartTraffic = z.infer<typeof startTrafficSchema>;
export const trafficQuerySchema = startTrafficSchema.omit({ pin: true }).extend({ request: restartRequestSchema });
export type TrafficQuery = z.infer<typeof trafficQuerySchema>;
export const reviewTrafficSchema = trafficQuerySchema.extend({ pin: confirmation, runId, approve: z.boolean() });
export type ReviewTraffic = z.infer<typeof reviewTrafficSchema>;

/** Take a server out of the rotation, or put it back, after the device check. */
export const startRotationSchema = z.object({
	pin: confirmation,
	server: agentNameSchema,
	direction: trafficDirectionSchema,
});
export type StartRotation = z.infer<typeof startRotationSchema>;
export const rotationQuerySchema = startRotationSchema.omit({ pin: true }).extend({ request: restartRequestSchema });
export type RotationQuery = z.infer<typeof rotationQuerySchema>;
export const reviewRotationSchema = rotationQuerySchema.extend({ pin: confirmation, runId, approve: z.boolean() });
export type ReviewRotation = z.infer<typeof reviewRotationSchema>;

/**
 * Where a server's names point, from the zone's records and the servers' addresses: for each name, the servers that hold
 * it (their address is among its records). A server's own address is matched exactly; one Cloudflare holds for no
 * server of the layout is left out.
 */
export function holdersOf(view: Pick<BalancingView, 'names' | 'servers'>): Record<VisitorPart, string[]> {
	const out = { shop: [], api: [], admin: [] } as Record<VisitorPart, string[]>;
	for (const name of view.names) {
		const addresses = new Set(name.addresses ?? []);
		out[name.part] = view.servers.filter((s) => s.address && addresses.has(s.address)).map((s) => s.name);
	}
	return out;
}

/** The visitor parts a server runs, in the names' order (a server's Cloudflare names come from the parts it runs). */
export function visitorPartsOf(server: Pick<BalancingServer, 'parts'>): VisitorPart[] {
	return VISITOR_PARTS.filter((part) => server.parts.includes(part));
}
