import { VendorError } from '../vendors/http.js';
import { cfWrites, zoneFor } from '../vendors/cf-writes.js';
import { type DoFirewall, cloudflareRanges, doWrites } from '../vendors/do-writes.js';

/**
 * Run › Layout's edges (layouts brief D3 and A-8; the lead's 7 Dec follow-ups f and g): each server's Cloud Firewall
 * and the public names' Cloudflare records, changed with the console's own write keys and never in a way that cuts a
 * path in use. At Save (after the device check) a server's firewall only gains what the new layout needs; once that
 * layout's deploy has finished on every server, each firewall is set to exactly the layout's rules (the old
 * allowances go) and the names of a public part that moved point at its new server, whose old one forwarded it
 * meanwhile (brief A-8).
 */

/** The writes this file makes; tests stand in for DigitalOcean and Cloudflare. */
export interface EdgeDeps {
	do: Pick<typeof doWrites, 'firewalls' | 'createFirewall' | 'updateFirewall' | 'tagDroplet'>;
	cf: Pick<typeof cfWrites, 'zone' | 'repointHost'>;
	ranges: () => Promise<string[]>;
}
export const liveEdges: EdgeDeps = { do: doWrites, cf: cfWrites, ranges: cloudflareRanges };

/** A layout server's droplet: its id, tags and public address. */
export interface EdgeDroplet {
	id: number;
	tags: string[];
	publicIp: string | null;
}
/** One server's firewall as the layout wants it (scripts/deploy/layout/firewall.mjs digitalOceanFirewall). */
export interface WantedFirewall {
	server: string;
	body: Record<string, unknown>;
}
/** A public part that moved (the plan's `dns`): `host` is its variable (STOREFRONT_HOST, ADMIN_HOST, API_HOST). */
export interface DnsMove {
	part: string;
	host: string;
	from: string;
	to: string;
}

type Rule = Record<string, unknown>;
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const SIDES = ['addresses', 'tags', 'droplet_ids', 'load_balancer_uids', 'kubernetes_ids'];

/** Rules by protocol and ports, each one's sources (or destinations) the union of all that name them. */
export function mergeRules(rules: Rule[], side: 'sources' | 'destinations'): Rule[] {
	const out = new Map<string, Rule>();
	for (const rule of rules) {
		const key = `${String(rule['protocol'])} ${String(rule['ports'] ?? '')}`;
		const kept = out.get(key);
		const from = (rule[side] ?? {}) as Record<string, unknown>;
		if (!kept) {
			out.set(key, { ...rule, [side]: { ...from } });
			continue;
		}
		const into = kept[side] as Record<string, unknown>;
		for (const name of SIDES) {
			const both = [...new Set([...list(into[name]), ...list(from[name])])];
			if (both.length) into[name] = both;
		}
	}
	return [...out.values()];
}

/** A firewall with everything it allows now and everything the layout wants: it only gains. */
export function unionOf(existing: DoFirewall, wanted: Record<string, unknown>): Record<string, unknown> {
	return {
		name: existing.name,
		inbound_rules: mergeRules([...existing.inbound_rules, ...(list(wanted['inbound_rules']) as Rule[])], 'sources'),
		outbound_rules: mergeRules(
			[...existing.outbound_rules, ...(list(wanted['outbound_rules']) as Rule[])],
			'destinations',
		),
		droplet_ids: existing.droplet_ids,
		tags: [...new Set([...existing.tags, ...(list(wanted['tags']) as string[])])],
	};
}

const tagOf = (w: WantedFirewall) => String(list(w.body['tags'])[0] ?? w.body['name']);
const covers = (f: DoFirewall, d: EdgeDroplet) =>
	f.droplet_ids.includes(d.id) || f.tags.some((t) => d.tags.includes(t));

/** What Save's firewall step does to one server: addAllowances runs it, the cloud-change safeguard shows it (R5 F2). */
export interface AllowanceStep {
	server: string;
	/** The server's droplet; none yet holds the step until the deploy has finished. */
	droplet: EdgeDroplet | null;
	/** The layout's tag for the server. */
	tag: string;
	/** The droplet gets the tag now. */
	tagNow: boolean;
	/** The layout's firewall as DigitalOcean holds it now, when there is one. */
	existing: DoFirewall | null;
	/** The firewall as the layout wants it. */
	wanted: Record<string, unknown>;
	/** What Save writes: the union with the firewall it has, or a new one; null when it is held. */
	body: Record<string, unknown> | null;
}

/**
 * At Save: each server whose droplet a firewall already guards gets its layout tag and its layout firewall gains the
 * new allowances (made when missing). A droplet with no firewall at all is held until the deploy has finished,
 * because a first firewall would close everything else it serves; it still gets its tag when no firewall uses that
 * tag yet, so the other servers' new allowances (named by tag) already let it in.
 */
export function allowanceSteps(
	firewalls: DoFirewall[],
	wanted: WantedFirewall[],
	dropletOf: (server: string) => EdgeDroplet | undefined,
): AllowanceStep[] {
	return wanted.map((w) => {
		const d = dropletOf(w.server) ?? null;
		const tag = tagOf(w);
		const existing = firewalls.find((f) => f.name === w.body['name']) ?? null;
		const guarded = d !== null && firewalls.some((f) => covers(f, d));
		return {
			server: w.server,
			droplet: d,
			tag,
			tagNow: d !== null && !d.tags.includes(tag) && (guarded || !firewalls.some((f) => f.tags.includes(tag))),
			existing,
			wanted: w.body,
			body: guarded ? (existing ? unionOf(existing, w.body) : w.body) : null,
		};
	});
}

/** Save's firewall step, as allowanceSteps decides it. */
export async function addAllowances(
	key: string,
	wanted: WantedFirewall[],
	dropletOf: (server: string) => EdgeDroplet | undefined,
	deps: EdgeDeps,
): Promise<{ added: string[]; held: string[] }> {
	const added: string[] = [];
	const held: string[] = [];
	for (const s of allowanceSteps(await deps.do.firewalls(key), wanted, dropletOf)) {
		if (s.tagNow) await deps.do.tagDroplet(key, s.tag, (s.droplet as EdgeDroplet).id);
		if (!s.body) held.push(s.server);
		else {
			if (s.existing) await deps.do.updateFirewall(key, s.existing.id, s.body);
			else await deps.do.createFirewall(key, s.body);
			added.push(s.server);
		}
	}
	return { added, held };
}

/** Once the deploy has finished everywhere: each server's firewall is exactly the layout's (the old allowances go). */
export async function settleFirewalls(
	key: string,
	wanted: WantedFirewall[],
	dropletOf: (server: string) => EdgeDroplet | undefined,
	deps: EdgeDeps,
): Promise<string[]> {
	const firewalls = await deps.do.firewalls(key);
	const words: string[] = [];
	for (const w of wanted) {
		const d = dropletOf(w.server);
		if (!d) {
			words.push(`${w.server} has no droplet, so its firewall waits for it`);
			continue;
		}
		const tag = tagOf(w);
		if (!d.tags.includes(tag)) await deps.do.tagDroplet(key, tag, d.id);
		const existing = firewalls.find((f) => f.name === w.body['name']);
		if (existing) {
			await deps.do.updateFirewall(key, existing.id, w.body);
			words.push(`${w.server}'s firewall holds only this layout's rules`);
		} else {
			await deps.do.createFirewall(key, w.body);
			words.push(`${w.server}'s firewall made`);
		}
	}
	return words;
}

/** An environment's names for a part's host variable: api… for the API, admin… for the admin, the rest the shop's. */
export function hostsOf(variable: string, domains: string[]): string[] {
	const api = (h: string) => /^api[.-]/.test(h);
	const admin = (h: string) => /^admin[.-]/.test(h);
	if (variable === 'API_HOST') return domains.filter(api);
	if (variable === 'ADMIN_HOST') return domains.filter(admin);
	return domains.filter((h) => !api(h) && !admin(h));
}

/** Points each moved public part's names at its new server, in place, in the repository's Cloudflare zones. */
export async function settleDns(
	key: string,
	zones: string[],
	domains: string[],
	moves: DnsMove[],
	ipOf: (server: string) => string | null,
	deps: EdgeDeps,
): Promise<string[]> {
	const words: string[] = [];
	for (const m of moves) {
		const to = ipOf(m.to);
		if (!to) throw new VendorError(`${m.to} has no public address, so ${m.part}'s names stay on ${m.from}.`, 409);
		const from = ipOf(m.from) ?? '';
		for (const host of hostsOf(m.host, domains)) {
			const zone = zoneFor(host, zones);
			if (!zone) {
				words.push(`${host} is not in a Cloudflare zone, so it is left alone`);
				continue;
			}
			const z = await deps.cf.zone(key, zone);
			const r = await deps.cf.repointHost(key, z.id, host, from, to);
			words.push(`${host} ${r === 'moved' ? '→' : 'already →'} ${m.to} (${to})`);
		}
	}
	return words;
}
