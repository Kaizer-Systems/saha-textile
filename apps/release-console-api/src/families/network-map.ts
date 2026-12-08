import {
	type AgentFrame,
	type Alert,
	type LayoutServerPlan,
	type NetFlow,
	type NetNode,
	type NetVpc,
	LAYOUT_DATA_PARTS,
	LAYOUT_PORTS,
	serverTargetOf,
} from '@saha-textile/release-console-contracts';

import { SERVICE_PARTS } from '../layouts/layout-facts.js';
import { arr, num, rec, str } from '../vendors/http.js';

type Rec = Record<string, unknown>;

/** An agent that sent within this long answers (the console calls one silent after two minutes). */
export const LIVE_MS = 120_000;
/** Memory at or above this share draws a server hot (amber), as Fleet's hot containers. */
const HOT_RAM = 85;
const DATA: readonly string[] = LAYOUT_DATA_PARTS;
/** Each part reached on its fixed port, so a connection into the link container names the part it carries. */
const PART_OF_PORT = new Map(
	Object.entries(LAYOUT_PORTS).flatMap(([part, port]) => (port === null ? [] : [[port, part] as const])),
);

/** A droplet's private address in its VPC, or null. */
export function privateIp(d: Rec): string | null {
	const net = arr(rec(d['networks'])['v4'])
		.map(rec)
		.find((n) => n['type'] === 'private');
	return str(net?.['ip_address']) || null;
}

/**
 * A droplet's environment: the console's own tag for it, else its layout tag (`saha-textile-<target>-<server>`), else
 * its name as the console names an environment's droplet (`saha-textile-<environment>`); null when none says.
 */
export function environmentOf(d: Rec, envs: string[], envTags: Record<string, string>): string | null {
	const tagged = envTags[`do:droplet:${num(d['id'])}`];
	if (tagged && envs.includes(tagged)) return tagged;
	const tags = arr(d['tags']).map((t) => str(t));
	for (const env of envs) {
		const target = serverTargetOf(env);
		if (target && tags.some((t) => t.startsWith(`saha-textile-${target}-`))) return env;
	}
	const name = str(d['name']);
	return envs.find((env) => name === `saha-textile-${env}`) ?? null;
}

/** The layout's server a droplet is (its server tag `saha-textile-<target>-<server>`), else the droplet's own name. */
export function serverName(d: Rec, env: string | null): string {
	const target = env ? serverTargetOf(env) : null;
	const prefix = `saha-textile-${target}-`;
	const tag = target
		? arr(d['tags'])
				.map((t) => str(t))
				.find((t) => t.startsWith(prefix))
		: undefined;
	return tag ? tag.slice(prefix.length) : str(d['name']);
}

/** The agent frame of a droplet's server: its environment's agent named as the server or the droplet. */
export function frameOf(frames: AgentFrame[], env: string | null, server: string, droplet: string): AgentFrame | null {
	return (
		frames.find((f) => (env === null || f.environment === env) && (f.server === server || f.server === droplet)) ??
		null
	);
}

/** The parts a server's agent sees running (Compose services), in the layout's words. */
export function partsOf(frame: AgentFrame): string[] {
	const parts = frame.containers.flatMap((c) => {
		const part = SERVICE_PARTS[c.service];
		return part ? [part] : [];
	});
	return [...new Set(parts)].sort();
}

/** The alerts open now for one server (its agent's: subject `<environment>/<server>` and below). */
export function alertsOf(firing: Alert[], env: string | null, server: string): number {
	if (!env) return 0;
	const at = `${env}/${server}`;
	return firing.filter((a) => a.subject === at || a.subject.startsWith(`${at}/`)).length;
}

/** Memory used now in percent, from a frame; null when the agent does not know it. */
export function ramOf(frame: AgentFrame): number | null {
	const { memUsed, memTotal } = frame.host;
	return memUsed !== null && memTotal ? Math.round((memUsed / memTotal) * 100) : null;
}

/**
 * Connections between servers from their agents: on a server of a layout, a part on another server is reached
 * through its own `link` container on that part's fixed port, so each open connection into the link container names
 * the part it carries, and the server that runs that part is where it goes. Answers `from>to` → parts and count.
 */
export function crossConnections(
	frames: Map<string, AgentFrame>,
	runs: (part: string, except: string) => string | null,
): Map<string, { parts: Set<string>; connections: number }> {
	const out = new Map<string, { parts: Set<string>; connections: number }>();
	for (const [server, f] of frames) {
		const links = new Set(f.containers.filter((c) => c.service === 'link').map((c) => c.name));
		for (const l of f.links) {
			const part = PART_OF_PORT.get(l.port);
			if (!links.has(l.to) || !part) continue;
			const to = runs(part, server);
			if (!to) continue;
			const key = `${server}>${to}`;
			const hit = out.get(key) ?? { parts: new Set<string>(), connections: 0 };
			hit.parts.add(part);
			hit.connections += l.connections;
			out.set(key, hit);
		}
	}
	return out;
}

export interface MapReading {
	droplets: Rec[];
	balancers: Rec[];
	vpcs: Rec[];
	peerings: Rec[];
	firewalls: Rec[];
	/** The repository's environment names, and which one the console tagged each resource with. */
	envs: string[];
	envTags: Record<string, string>;
	/** Each environment's layout plan (its servers and what each reaches elsewhere). */
	plans: Map<string, LayoutServerPlan[]>;
	frames: AgentFrame[];
	firing: Alert[];
	/** Each load balancer's requests a second, last minute (DigitalOcean's monitoring). */
	perSecond: Map<string, number | null>;
	now: number;
}

const flowKind = (parts: Iterable<string>): NetFlow['kind'] =>
	[...parts].some((p) => DATA.includes(p)) ? 'data' : 'app';

/** Every VPC with a droplet or a load balancer in it, as the map draws it, by name. */
export function vpcMaps(m: MapReading): NetVpc[] {
	const fresh = m.frames.filter((f) => m.now - Date.parse(f.at) <= LIVE_MS);
	const byId = new Map(m.vpcs.map((v) => [str(v['id']), v]));
	const ids = [
		...new Set([...m.droplets, ...m.balancers].map((x) => str(x['vpc_uuid'])).filter((id) => byId.has(id))),
	];
	return ids
		.map((id) => {
			const v = byId.get(id) as Rec;
			const droplets = m.droplets.filter((d) => str(d['vpc_uuid']) === id);
			const servers = droplets.map((d) => {
				const env = environmentOf(d, m.envs, m.envTags);
				const plan = (env && m.plans.get(env)) || [];
				const name = serverName(d, env);
				const frame = frameOf(fresh, env, name, str(d['name']));
				const parts = frame ? partsOf(frame) : (plan.find((s) => s.name === name)?.parts ?? []);
				const ram = frame ? ramOf(frame) : null;
				return { d, env, plan, name, frame, parts, ram };
			});
			const nodes: NetNode[] = [];
			const flows: NetFlow[] = [];
			for (const b of m.balancers.filter((x) => str(x['vpc_uuid']) === id))
				nodes.push({
					key: `lb:${str(b['id'])}`,
					kind: 'balancer',
					name: str(b['name']),
					address: str(b['ip']) || null,
					parts: [],
					data: false,
					hot: false,
					live: false,
				});
			for (const s of servers) {
				nodes.push({
					key: s.name,
					kind: 'server',
					name: s.name,
					address: privateIp(s.d),
					parts: s.parts,
					data: s.parts.length > 0 && s.parts.every((p) => DATA.includes(p)),
					hot: (s.ram ?? 0) >= HOT_RAM || alertsOf(m.firing, s.env, s.name) > 0,
					live: s.frame !== null,
				});
			}
			for (const b of m.balancers.filter((x) => str(x['vpc_uuid']) === id)) {
				const key = `lb:${str(b['id'])}`;
				const tag = str(b['tag']);
				const targets = servers.filter(
					(s) =>
						arr(b['droplet_ids']).some((x) => num(x) === num(s.d['id'])) ||
						(tag !== '' && arr(s.d['tags']).some((t) => str(t) === tag)),
				);
				// DigitalOcean measures a balancer's requests as a whole, so its figure goes on its first line only.
				targets.forEach((s, i) =>
					flows.push({
						from: key,
						to: s.name,
						kind: 'web',
						parts: [],
						connections: null,
						perSecond: i === 0 ? (m.perSecond.get(str(b['id'])) ?? null) : null,
					}),
				);
			}
			// Server to server: what the layout says each reaches, and what its agent sees open now.
			const here = new Set(servers.map((s) => s.name));
			const pairs = new Map<string, { from: string; to: string; parts: Set<string> }>();
			for (const s of servers)
				for (const o of s.plan.find((p) => p.name === s.name)?.outbound ?? [])
					if (here.has(o.server) && o.server !== s.name) {
						const k = `${s.name}>${o.server}`;
						const hit = pairs.get(k) ?? { from: s.name, to: o.server, parts: new Set<string>() };
						hit.parts.add(o.part);
						pairs.set(k, hit);
					}
			const live = new Map(servers.flatMap((s) => (s.frame ? [[s.name, s.frame] as const] : [])));
			const seen = crossConnections(
				live,
				(part, except) => servers.find((s) => s.name !== except && s.parts.includes(part))?.name ?? null,
			);
			for (const [k, c] of seen) {
				const [from, to] = k.split('>') as [string, string];
				const hit = pairs.get(k) ?? { from, to, parts: new Set<string>() };
				for (const p of c.parts) hit.parts.add(p);
				pairs.set(k, hit);
			}
			for (const [k, p] of pairs)
				flows.push({
					from: p.from,
					to: p.to,
					kind: flowKind(p.parts),
					parts: [...p.parts].sort(),
					// Measured only where the sending server's agent sends: none open is 0, unmeasured is null.
					connections: live.has(p.from) ? (seen.get(k)?.connections ?? 0) : null,
					perSecond: null,
				});
			for (const p of m.peerings) {
				const pair = arr(p['vpc_ids']).map((x) => str(x));
				if (!pair.includes(id)) continue;
				const other = pair.find((x) => x !== id) as string;
				const peer = byId.get(other);
				const key = `peer:${other}`;
				nodes.push({
					key,
					kind: 'peer',
					name: peer ? str(peer['region']) : str(p['name']),
					address: peer ? str(peer['ip_range']) || null : null,
					parts: [],
					data: false,
					hot: false,
					live: false,
				});
				// The peering joins the whole network: its line leaves the VPC (the map draws it from its last column).
				flows.push({ from: id, to: key, kind: 'peering', parts: [], connections: null, perSecond: null });
			}
			const walls = m.firewalls.filter((f) =>
				droplets.some(
					(d) =>
						arr(f['droplet_ids']).some((x) => num(x) === num(d['id'])) ||
						arr(f['tags']).some((t) => arr(d['tags']).some((u) => str(u) === str(t))),
				),
			);
			const envs = servers.map((s) => s.env).filter((e): e is string => !!e);
			return {
				id,
				name: str(v['name']),
				region: str(v['region']),
				range: str(v['ip_range']),
				environment: envs[0] ?? null,
				firewall: walls.length
					? {
							names: walls.map((f) => str(f['name'])),
							rules: walls.reduce(
								(n, f) => n + arr(f['inbound_rules']).length + arr(f['outbound_rules']).length,
								0,
							),
						}
					: null,
				nodes,
				flows,
				live: live.size > 0,
			};
		})
		.sort((a, b) => a.name.localeCompare(b.name));
}
