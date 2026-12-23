import {
	type AgentFrame,
	type BalancingChange,
	type BalancingView,
	type DockerSnapshot,
	VISITOR_PARTS,
	type VisitorPart,
	holdersOf,
	visitorPartsOf,
} from '@saha-textile/release-console-contracts';

import type { WatchMatrix } from '@saha-textile/release-console-contracts/scaler';

/**
 * The model behind Run › Load balancing and Server rotation (droplet brief Part 6 and Part 7): what the console API
 * read (the layout, the servers' addresses, Cloudflare's records, the changes) joined with each server's latest agent
 * frame (its copies, their health, the scaler's traffic state and shares), or this Mac's Docker on Local. Every figure
 * that is not measured is null, and the screens show "—".
 */

/** The visitor parts' services, in the screens' order. */
export const VISITOR_SERVICE: Record<VisitorPart, string> = { shop: 'storefront', api: 'api', admin: 'admin' };
const PART_OF_SERVICE: Record<string, VisitorPart> = { storefront: 'shop', api: 'api', admin: 'admin' };
/** The parts behind Nginx, each with its service. */
export const BEHIND_PARTS = ['mongo', 'redis', 'meili', 'worker'] as const;
export type BehindPart = (typeof BEHIND_PARTS)[number];
const BEHIND_OF_SERVICE: Record<string, BehindPart> = {
	mongo: 'mongo',
	redis: 'redis',
	meilisearch: 'meili',
	worker: 'worker',
};
/** The layout's part names for the parts behind Nginx. */
const BEHIND_OF_LAYOUT: Record<string, BehindPart> = {
	mongo: 'mongo',
	redis: 'redis',
	search: 'meili',
	worker: 'worker',
};
/** The prefix every container of the stack carries. */
const PREFIX = 'saha-textile-';
/** This Mac's one server on Local (Q7). */
export const THIS_MAC = 'this Mac';

export type CopyState = 'in' | 'out-you' | 'out-failing' | 'server-out' | 'unknown';
export type Rotation = 'in' | 'out-auto' | 'out-you' | 'unknown';

/** One copy of a visitor part on one server. */
export interface LbCopy {
	server: string;
	part: VisitorPart;
	service: string;
	n: number;
	/** `storefront-1`, as the screens name it. */
	name: string;
	/** `saha-textile-storefront-1`, as Docker and the workflows name it. */
	full: string;
	state: CopyState;
	/** Who took it out, and since when (a person's hold or the scaler's failing checks). */
	by: string | null;
	since: string | null;
	/** Its share of its part's requests over 5 minutes, in %. */
	share: number | null;
	check: { ok: boolean; ms: number | null; at: string; detail: string } | null;
	reqPerS: number | null;
	/** What its server's edge measured of it over 5 minutes: p95 in ms, 5xx in %, and requests open at once. */
	p95: number | null;
	errPct: number | null;
	open: number | null;
	openPeak: number | null;
}
/** One copy of a part behind Nginx (MongoDB, Redis, Meilisearch, the worker). */
export interface LbBehind {
	server: string;
	part: BehindPart;
	/** `mongo`, `redis`, `meilisearch-1`, `worker-1`. */
	name: string;
	full: string;
	role: 'leader' | 'follower' | 'never-leads' | 'main' | 'standby' | null;
	/** Its container's health check: true healthy, false failing, null none or not read. */
	healthy: boolean | null;
	/** When its server's frame was read. */
	at: string | null;
	/** The jobs waiting in the queues (Redis's main). */
	waiting: number | null;
	/** Out of its work by a person or the scaler (a worker held). */
	state: CopyState;
}
export interface LbServer {
	name: string;
	address: string | null;
	/** The visitor parts it runs: its Cloudflare names come from them. */
	names: VisitorPart[];
	/** Out or in Cloudflare's rotation; null for a server with no public part (not in Cloudflare). */
	rotation: Rotation | null;
	/** The layout's parts on it. */
	parts: string[];
	frame: AgentFrame | null;
	silent: boolean;
	/** What the servers' health watchers agree on about it (R3-E d); null before they report, on one server, here. */
	watch: LbWatch | null;
}
/** One server's watcher (R3-E d): its fresh view of each server holding an address, and when it was last heard. */
export interface LbWatcher {
	name: string;
	/** By the server it checks: the view's tick and words, or null when it has no fresh view of it. */
	views: Record<string, { ok: boolean; detail: string } | null>;
	/** Its own server's scaler's last state, the last time it was heard; null when it has not sent. */
	heardAt: string | null;
	/** None of its views is fresh, or its server's agent has gone silent. */
	silent: boolean;
}
/** The watchers' verdict on a server, and how many of their fresh views agree with it. */
export interface LbWatch {
	verdict: WatchMatrix['servers'][number]['verdict'];
	agree: number;
}
export interface LbModel {
	local: boolean;
	/** A plain description of the live placement (Q6: no round-3 letters). */
	placement: string;
	servers: LbServer[];
	copies: LbCopy[];
	behind: LbBehind[];
	/** Each name's servers holding it (in rotation). */
	holders: Record<VisitorPart, string[]>;
	hosts: Record<VisitorPart, string | null>;
	/** The Cloudflare zone the names live in. */
	zone: string | null;
	dns: BalancingView['dns'];
	failover: boolean | null;
	changes: BalancingChange[];
	/** Each server's watcher, from the watchers' matrix; null without it (one server, no operations key, this Mac). */
	watchers: LbWatcher[] | null;
	/** Every server's edge figures together: requests a second, p95 and the server-error share. */
	requests: { perS: number | null; p95: number | null; errPct: number | null };
}

/** `saha-textile-api-2` → `{ service: 'api', n: 2 }`; a name without a number is copy 1. */
export function copyOf(full: string): { service: string; n: number } {
	const bare = full.startsWith(PREFIX) ? full.slice(PREFIX.length) : full;
	const m = /^(.*?)-(\d+)$/.exec(bare);
	return m ? { service: m[1] as string, n: Number(m[2]) } : { service: bare, n: 1 };
}

/** A server's name without the stack's prefix, as the tables and boxes write it (`production-2`). */
export const short = (name: string): string => (name.startsWith(PREFIX) ? name.slice(PREFIX.length) : name);

/** The placement in plain words, from where the visitor parts run (Q6). */
export function placementOf(servers: Pick<LbServer, 'names'>[], copies: Pick<LbCopy, 'part'>[]): string {
	const pub = servers.filter((s) => s.names.length);
	if (servers.length <= 1) {
		const many = VISITOR_PARTS.some((p) => copies.filter((c) => c.part === p).length > 1);
		return many ? 'one server, several copies' : 'one server';
	}
	// Every server taking visitors runs the shop and the API together (the admin may sit on one of them).
	if (pub.length > 1 && pub.every((s) => s.names.includes('shop') && s.names.includes('api')))
		return 'several servers, each the full set';
	if (pub.every((s) => s.names.length === 1)) return 'parts split across servers';
	return 'mixed groupings';
}

/** The copies' state from the scaler's short state (a person's hold, the scaler's failing checks), else in. */
function copyState(
	frame: AgentFrame,
	full: string,
): Pick<LbCopy, 'state' | 'by' | 'since' | 'share' | 'check' | 'p95' | 'errPct' | 'open' | 'openPeak'> {
	const s = frame.scaler;
	const mine = s?.copies?.find((c) => c.name === full) ?? null;
	const out = mine?.out ?? null;
	const listed = s?.out.find((o) => o.name === full) ?? null;
	const kind = out?.kind ?? listed?.kind ?? (mine?.traffic === 'out' ? 'held' : null);
	return {
		state: kind === 'held' ? 'out-you' : kind === 'failing' ? 'out-failing' : 'in',
		by: out?.by ?? listed?.by ?? null,
		since: out?.since ?? null,
		share: mine?.sharePct ?? null,
		p95: mine?.p95Ms ?? null,
		errPct: mine?.errorsPct ?? null,
		open: mine?.open ?? null,
		openPeak: mine?.openPeak ?? null,
		check: mine?.check
			? {
					ok: mine.check.ok,
					ms: mine.check.ms,
					at: mine.check.at,
					detail: mine.check.detail ?? (mine.check.ok ? 'ok' : 'failed'),
				}
			: null,
	};
}

/** A frame's requests a second for one service, from its edge (the frame's requests, over their seconds). */
function serviceRate(frame: AgentFrame | null, service: string): number | null {
	const r = frame?.requests;
	const row = r?.services?.find((x) => x.service === service);
	return r && row && r.seconds > 0 ? row.count / r.seconds : null;
}

/** Each copy's requests a second: its share of its part's requests on its server. */
function withRates(copies: LbCopy[], servers: LbServer[]): LbCopy[] {
	return copies.map((c) => {
		const rate = serviceRate(servers.find((s) => s.name === c.server)?.frame ?? null, c.service);
		return { ...c, reqPerS: rate !== null && c.share !== null ? (rate * c.share) / 100 : null };
	});
}

/** Every server's figures together, from their frames' edge requests. */
function requestsOf(servers: LbServer[]): LbModel['requests'] {
	const reqs = servers.flatMap((s) => (s.frame?.requests ? [s.frame.requests] : []));
	if (!reqs.length) return { perS: null, p95: null, errPct: null };
	const count = reqs.reduce((a, r) => a + r.count, 0);
	const e5 = reqs.reduce((a, r) => a + r.e5, 0);
	const perS = reqs.reduce((a, r) => a + (r.seconds > 0 ? r.count / r.seconds : 0), 0);
	const p95s = reqs.flatMap((r) => (r.p95 === null ? [] : [r.p95]));
	return { perS, p95: p95s.length ? Math.max(...p95s) : null, errPct: count ? (e5 / count) * 100 : 0 };
}

/** A server whose newest rotation change is a person's "taken out" was taken out by you. */
function takenOutByYou(changes: BalancingChange[], server: string): boolean {
	const last = changes.find((c) => c.kind === 'rotation' && c.text.startsWith(`${server} `));
	return !!last && last.text.includes('taken out') && !last.text.endsWith('· rejected');
}

/** The model on an environment that runs on servers: the API's reading and each server's latest frame. */
export function balancingModel(
	view: BalancingView,
	agents: { name: string; frame: AgentFrame | null; silent: boolean }[],
): LbModel {
	const neverLeads = (server: string) => view.servers.some((s) => s.name === server && s.neverLeads);
	const holders = holdersOf(view);
	const dnsRead = view.names.some((n) => n.addresses !== null);
	const matrix = matrixOf(agents.map((a) => a.frame));
	const servers: LbServer[] = view.servers.map((s) => {
		const a = agents.find((x) => x.name === s.name);
		const names = visitorPartsOf(s);
		const held = names.some((p) => holders[p].includes(s.name));
		return {
			name: s.name,
			address: s.address,
			names,
			rotation: !names.length
				? null
				: !dnsRead || !s.address
					? 'unknown'
					: held
						? 'in'
						: takenOutByYou(view.changes, s.name)
							? 'out-you'
							: 'out-auto',
			parts: s.parts,
			frame: a?.frame ?? null,
			silent: a?.silent ?? false,
			watch: watchOf(matrix, s.name),
		};
	});
	const copies: LbCopy[] = [];
	const behind: LbBehind[] = [];
	for (const s of servers) {
		const f = s.frame;
		if (f) {
			const running = f.containers.filter((c) => c.state === 'running');
			for (const c of running) {
				const { service, n } = copyOf(c.name);
				const part = PART_OF_SERVICE[service];
				if (part) {
					const st = copyState(f, c.name);
					copies.push({
						server: s.name,
						part,
						service,
						n,
						name: `${service}-${n}`,
						full: c.name,
						...st,
						state:
							s.rotation === 'out-auto' || s.rotation === 'out-you'
								? st.state === 'in'
									? 'server-out'
									: st.state
								: st.state,
						reqPerS: null,
					});
				}
				const b = BEHIND_OF_SERVICE[service];
				if (b) {
					const st = b === 'worker' ? copyState(f, c.name).state : 'in';
					behind.push({
						server: s.name,
						part: b,
						name: b === 'meili' ? `meilisearch-${n}` : b === 'worker' ? `worker-${n}` : b,
						full: c.name,
						role: null,
						healthy: c.health === 'none' ? null : c.health === 'healthy',
						at: f.at,
						waiting: b === 'redis' ? (f.scaler?.queueWaiting ?? null) : null,
						state: st,
					});
				}
			}
		} else {
			// No frame yet: the layout's own counts, their state unknown.
			for (const part of s.names)
				for (let n = 1; n <= (view.copies[part] ?? 1); n++)
					copies.push({
						server: s.name,
						part,
						service: VISITOR_SERVICE[part],
						n,
						name: `${VISITOR_SERVICE[part]}-${n}`,
						full: `${PREFIX}${VISITOR_SERVICE[part]}-${n}`,
						state: 'unknown',
						by: null,
						since: null,
						share: null,
						check: null,
						reqPerS: null,
						p95: null,
						errPct: null,
						open: null,
						openPeak: null,
					});
			for (const lp of s.parts) {
				const b = BEHIND_OF_LAYOUT[lp];
				if (!b) continue;
				const count = b === 'worker' ? (view.copies['worker'] ?? 1) : 1;
				for (let n = 1; n <= count; n++)
					behind.push({
						server: s.name,
						part: b,
						name: b === 'meili' ? `meilisearch-${n}` : b === 'worker' ? `worker-${n}` : b,
						full: `${PREFIX}${b === 'meili' ? 'meilisearch' : b}-${n}`,
						role: null,
						healthy: null,
						at: null,
						waiting: null,
						state: 'unknown',
					});
			}
		}
	}
	return finish({
		local: false,
		servers,
		copies: withRates(copies, servers),
		behind: rolesOf(behind, neverLeads),
		holders,
		hosts: Object.fromEntries(view.names.map((n) => [n.part, n.host])) as Record<VisitorPart, string | null>,
		zone: view.zone,
		dns: view.dns,
		failover: view.failover,
		changes: view.changes,
		watchers: watchersOf(matrix, servers),
	});
}

/** MongoDB's and Redis's roles where they are certain: one member leads, one Redis is the main; a never-leads server. */
function rolesOf(behind: LbBehind[], neverLeads: (server: string) => boolean): LbBehind[] {
	const mongo = behind.filter((b) => b.part === 'mongo').length;
	const redis = behind.filter((b) => b.part === 'redis').length;
	return behind.map((b) => {
		if (b.part === 'mongo')
			return { ...b, role: neverLeads(b.server) ? 'never-leads' : mongo === 1 ? 'leader' : null };
		if (b.part === 'redis') return { ...b, role: redis === 1 ? 'main' : null };
		return b;
	});
}

function finish(m: Omit<LbModel, 'placement' | 'requests'>): LbModel {
	return { ...m, placement: placementOf(m.servers, m.copies), requests: requestsOf(m.servers) };
}

/** The model on Local (Q7): this Mac's containers as one server, with no Cloudflare and no scaler. */
export function localModel(docker: DockerSnapshot | null): LbModel {
	const running = (docker?.containers ?? []).filter((c) => c.state === 'running');
	const at = docker?.at ?? null;
	const copies: LbCopy[] = [];
	const behind: LbBehind[] = [];
	for (const c of running) {
		const { service, n } = copyOf(c.name);
		const part = PART_OF_SERVICE[service];
		if (part)
			copies.push({
				server: THIS_MAC,
				part,
				service,
				n,
				name: `${service}-${n}`,
				full: c.name,
				state: 'in',
				by: null,
				since: null,
				share: null,
				check: null,
				reqPerS: null,
				p95: null,
				errPct: null,
				open: null,
				openPeak: null,
			});
		const b = BEHIND_OF_SERVICE[service];
		if (b)
			behind.push({
				server: THIS_MAC,
				part: b,
				name: b === 'meili' ? `meilisearch-${n}` : b === 'worker' ? `worker-${n}` : b,
				full: c.name,
				role: null,
				healthy: c.health === 'none' ? null : c.health === 'healthy',
				at,
				waiting: null,
				state: 'in',
			});
	}
	const names = VISITOR_PARTS.filter((p) => copies.some((c) => c.part === p));
	return finish({
		local: true,
		servers: [
			{
				name: THIS_MAC,
				address: null,
				names,
				rotation: null,
				parts: [],
				frame: null,
				silent: false,
				watch: null,
			},
		],
		copies,
		behind: rolesOf(behind, () => false),
		holders: { shop: [], api: [], admin: [] },
		hosts: { shop: null, api: null, admin: null },
		zone: null,
		dns: { state: 'not-connected', message: 'This Mac isn’t behind Cloudflare' },
		failover: null,
		changes: [],
		watchers: null,
	});
}

/* ----------------------------------------------------------------------------------------- the rules on screen -- */

/** Why a copy's Take out is dimmed, or null when it can be pressed. */
export function takeOutRefusal(m: LbModel, c: Pick<LbCopy, 'part' | 'state' | 'full'>): string | null {
	if (m.local) return 'Only on an environment that runs on a server';
	if (c.state !== 'in') return c.state === 'unknown' ? 'Its server’s agent has not sent yet' : null;
	const live = m.copies.filter((x) => x.part === c.part && x.state === 'in');
	if (live.length <= 1) return `${c.full.replace(PREFIX, '')} is the last ${PART_WORDS[c.part]} copy taking traffic`;
	return null;
}
/** Why a copy's Put back is dimmed (the scaler holds it: it comes back by itself), or null. */
export function putBackRefusal(c: Pick<LbCopy, 'state'>): string | null {
	return c.state === 'out-failing' ? 'Still failing its check; it comes back by itself' : null;
}
/** Why a part behind Nginx cannot be taken out: the only copy of it (Q5: search keeps its reason). */
export function behindRefusal(m: LbModel, b: Pick<LbBehind, 'part' | 'state'>): string | null {
	if (m.local) return 'Only on an environment that runs on a server';
	const n = m.behind.filter((x) => x.part === b.part).length;
	if (b.part === 'meili')
		return n === 1
			? 'The only search copy (listings fall back to MongoDB)'
			: 'Search copies have no traffic switch yet';
	if (b.state === 'unknown') return 'Its server’s agent has not sent yet';
	return n === 1 ? 'The only worker: jobs would wait' : null;
}
/** The names a server holds the last address of, or none. */
export function lastNamesOf(m: LbModel, server: string): VisitorPart[] {
	return VISITOR_PARTS.filter((p) => m.holders[p].length === 1 && m.holders[p][0] === server);
}
/** Why a server's Take out is dimmed, or null. */
export function serverRefusal(m: LbModel, s: LbServer): string | null {
	if (s.rotation === 'unknown') return 'Cloudflare’s records could not be read';
	const last = lastNamesOf(m, s.name);
	if (last.length) return `The last address of ${last.map((p) => m.hosts[p] ?? p).join(', ')}`;
	return null;
}

/** Each part's words in the screens ("the last API copy"). */
export const PART_WORDS: Record<VisitorPart, string> = { shop: 'shop', api: 'API', admin: 'admin' };

/** A count with its unit: "1 copy", "2 copies". */
export const copiesWords = (n: number, one = 'copy', many = 'copies'): string => `${n} ${n === 1 ? one : many}`;

/** How long ago, in the screens' words: "2 s ago", "3 min ago". */
export function agoWords(at: string | null, now: number): string {
	if (!at) return '—';
	const s = Math.max(0, Math.round((now - Date.parse(at)) / 1000));
	return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
}

/** A change's time as the events list writes it: today's as 19:00, an older one as "14 Dec". */
export function changeTime(at: string, now: number): string {
	const d = new Date(at);
	const today = new Date(now);
	return d.toDateString() === today.toDateString()
		? d.toTimeString().slice(0, 5)
		: d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

/** A whole number in the console's Indian grouping ("2,600"); "—" when not measured. */
export const fmt = (n: number | null, digits = 0): string =>
	n === null ? '—' : n.toLocaleString('en-IN', { maximumFractionDigits: digits, minimumFractionDigits: digits });

/**
 * A copy's own figures as the Copies tab writes them (picture 7): "6 · 14" open now and at the most, "1,230 ms", "0.4%".
 * "—" without requests in the last 5 minutes; a copy out of traffic has none open.
 */
export function copyFigureWords(c: Pick<LbCopy, 'state' | 'p95' | 'errPct' | 'open' | 'openPeak'>): {
	open: string;
	p95: string;
	errors: string;
} {
	const upTo = (n: number, digits: number) => n.toLocaleString('en-IN', { maximumFractionDigits: digits });
	return {
		open:
			c.open === null || c.openPeak === null
				? c.state === 'in'
					? '—'
					: '0 · 0'
				: `${upTo(c.open, c.open < 10 ? 1 : 0)} · ${upTo(c.openPeak, 0)}`,
		p95: c.p95 === null ? '—' : `${upTo(c.p95, 0)} ms`,
		errors: c.errPct === null ? '—' : c.errPct === 0 ? '0' : `${upTo(c.errPct, 2)}%`,
	};
}

/**
 * The freshest watchers' matrix among the servers' frames (each server's scaler sends the shared one); null on a
 * one-server layout, without the operations key, or before the first round.
 */
export function matrixOf(frames: (AgentFrame | null)[]): WatchMatrix | null {
	let best: WatchMatrix | null = null;
	for (const f of frames) {
		const m = f?.scaler?.watchers ?? null;
		if (m && (!best || Date.parse(m.at) > Date.parse(best.at))) best = m;
	}
	return best;
}

/** A server's verdict in the matrix and the fresh views that agree: healthy or kept in (ok), unwell (not ok). */
export function watchOf(matrix: WatchMatrix | null, server: string): LbWatch | null {
	const row = matrix?.servers.find((r) => r.server === server);
	if (!row) return null;
	const fresh = Object.values(row.views).filter((v) => v.fresh);
	const agree = row.verdict === 'unknown' ? 0 : fresh.filter((v) => v.ok === (row.verdict !== 'unwell')).length;
	return { verdict: row.verdict, agree };
}

/**
 * The watchers cell's words, as the approved pictures write them: a tick for each fresh view that agrees, then
 * healthy or unwell (kept in for a server holding a name's last address, not agreed yet before two agree).
 */
export function watchWords(w: LbWatch): { ticks: string; tone: 'tg' | 'tr' | 'tm'; words: string } {
	const tick = w.verdict === 'unwell' ? '✗' : '✓';
	return {
		ticks: Array.from({ length: w.agree }, () => tick).join(' '),
		tone: w.verdict === 'unwell' ? 'tr' : w.verdict === 'unknown' ? 'tm' : 'tg',
		words: { well: 'healthy', unwell: 'unwell', kept: 'kept in', unknown: 'not agreed yet' }[w.verdict],
	};
}

/**
 * Each server's watcher from the watchers' matrix: its fresh view of each server holding an address (a view older than
 * 30 seconds counts for nothing), and when its own server's scaler was last heard. Null without the matrix.
 */
export function watchersOf(matrix: WatchMatrix | null, servers: LbServer[]): LbWatcher[] | null {
	if (!matrix) return null;
	return servers.map((s) => {
		const mine = matrix.servers.map((row) => [row.server, row.views[s.name] ?? null] as const);
		return {
			name: s.name,
			views: Object.fromEntries(mine.map(([t, v]) => [t, v?.fresh ? { ok: v.ok, detail: v.detail } : null])),
			heardAt: s.frame?.scaler?.at ?? null,
			silent: s.silent || !mine.some(([, v]) => v?.fresh),
		};
	});
}

/** When a watcher was last heard, as the pictures write it: "3 s ago", or "silent 40 s" once it has gone quiet. */
export function heardWords(w: LbWatcher, now: number): string {
	if (w.heardAt === null) return w.silent ? 'silent' : '—';
	const ago = agoWords(w.heardAt, now);
	return w.silent ? `silent ${ago.replace(/ ago$/, '')}` : ago;
}
