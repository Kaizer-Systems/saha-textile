import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';

import {
	BadRequestException,
	ForbiddenException,
	Injectable,
	NotFoundException,
	type OnModuleDestroy,
	type OnModuleInit,
	ServiceUnavailableException,
} from '@nestjs/common';
import {
	AGENT_BACKLOG_MS,
	AGENT_BACKLOG_SLACK_MS,
	type AgentEnvelope,
	type AgentFrame,
	type AgentPace,
	type AgentsView,
	type AlertRule,
	LATENCY_BUCKETS_MS,
	type RequestsView,
	type Series,
	agentFrameSchema,
} from '@saha-textile/release-console-contracts';

import {
	AGENT_RULES,
	REQUESTS_SOURCE,
	SILENT_MS,
	WATCH_RULES,
	frameFindings,
	frameRows,
	freshMemory,
	latencyName,
	silentFinding,
	watchFindings,
} from './fleet-rules.js';
import type { RuleMemory } from './fleet-rules.js';
import type { Finding } from '../local/local-alerts.js';
import { apdex, percentile } from '../local/request-log.js';
import { thinned } from '../local/stats-collector.js';
import { ConsoleStore } from '../store/console-store.js';

/**
 * A frame may be this far ahead of the console's clock, and this far behind it: the agent keeps what the
 * console did not take (an outage, a restart) and sends it when it can, oldest first. A frame from the agent's
 * durable backlog (marked so inside the signed frame) may be up to 7 days behind, and is kept as history only.
 */
const AHEAD_MS = 120_000;
const BEHIND_MS = 15 * 60_000;
const BACKLOG_BEHIND_MS = AGENT_BACKLOG_MS + AGENT_BACKLOG_SLACK_MS;
/** Live frames kept in memory only (brief D1: "the last 10 minutes"). */
const LIVE_MS = 10 * 60_000;
/** After a copy of the console is brought in, the agents have this long to send their backlog before any is silent. */
const MOVE_GRACE_MS = 10 * 60_000;
/** Fleet counts as open while it asked for the agents within this long; then agents send every 2 s. */
const VIEWER_MS = 15_000;
const FAST_MS = 2_000;
const SLOW_MS = 30_000;
const MINUTE = 60_000;
/** The stored tiers: point length (seconds) and how long they are kept. */
const TIERS = [
	{ tier: 30, keepMs: 24 * 60 * MINUTE },
	{ tier: 300, keepMs: 30 * 24 * 60 * MINUTE },
	{ tier: 3600, keepMs: 365 * 24 * 60 * MINUTE },
] as const;

type Row = [source: string, name: string, value: number];
interface AgentRow {
	environment: string;
	server: string;
	public_key: string;
	enrolled_at: string;
	last_at: string | null;
}
interface AlertRow {
	id: number;
	rule: string;
	subject: string;
}
/** Everything the console holds in memory for one agent. */
interface Live {
	/** The latest live frame (what Fleet shows), and the last frame taken of either kind (rates are against it). */
	frame: AgentFrame | null;
	last: AgentFrame | null;
	recent: { ts: number; rows: Row[] }[];
	bucket: number;
	sums: Map<string, { source: string; name: string; sum: number; n: number }>;
	memory: RuleMemory;
}

const keyOf = (environment: string, server: string) => `${environment}/${server}`;
/** The start of the 30 seconds a time falls in. */
const bucketOf = (at: number) => Math.floor(at / 30_000) * 30_000;
/** The edge's figures in the history (fleet-rules.ts), in this order: requests, 5xx and 4xx a second, then each latency bucket. */
const REQUEST_NAMES = [
	'req_rate',
	'e5_rate',
	'e4_rate',
	...Array.from({ length: LATENCY_BUCKETS_MS.length + 1 }, (_, i) => latencyName(i)),
];
const REQUEST_AT = new Map(REQUEST_NAMES.map((name, i) => [name, i]));
/** The stored tier a span reads: 30-second points up to a day, 5-minute points up to 30 days, hourly beyond. */
const tierOf = (span: number) => (span <= TIERS[0].keepMs ? 30 : span <= TIERS[1].keepMs ? 300 : 3600);

/**
 * The server agents (Servers Anywhere brief D1). Enrolment makes an Ed25519 key pair: the public half is
 * pinned here, the private half is handed out once, for Infisical. Each signed frame is checked against the
 * pinned key, refused when its clock is off or it is not newer than the last one, kept live in memory for
 * 10 minutes and in the database as 30-second, 5-minute and hourly points, and judged by the server rules.
 */
@Injectable()
export class AgentRegistry implements OnModuleInit, OnModuleDestroy {
	private readonly live = new Map<string, Live>();
	private viewerAt = 0;
	/** Browsers holding the live stream open (Fleet on screen). */
	private watchers = 0;
	private lastPace = SLOW_MS;
	private readonly frameListeners = new Set<(environment: string) => void>();
	private readonly paceListeners = new Set<(everyMs: number) => void>();
	private readonly holdListeners = new Set<() => void>();
	/** Why no frame is taken now (the console handed its data over to another), or null while it takes them. */
	private holdReason: string | null = null;
	/** No agent is called silent before this time (just after a copy came in). */
	private quietUntil = 0;
	private timer: NodeJS.Timeout | null = null;

	constructor(private readonly store: ConsoleStore) {}

	onModuleInit(): void {
		this.timer = setInterval(() => this.tick(Date.now()), 5_000);
		this.timer.unref();
	}

	onModuleDestroy(): void {
		if (this.timer) clearInterval(this.timer);
	}

	/** A new key pair for this server's agent; enrolling again replaces the old key, which stops working. */
	enrol(environment: string, server: string, now = Date.now()): { publicKey: string; privateKey: string } {
		const pair = generateKeyPairSync('ed25519');
		const publicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
		const privateKey = pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
		this.pin(environment, server, publicKey, now);
		return { publicKey, privateKey };
	}

	/**
	 * Pins a server's public key made elsewhere (the Mac helper, which saved the private half in Infisical).
	 * Pinning again replaces the old key, which stops working, and starts the server's frames afresh.
	 */
	pin(environment: string, server: string, publicKey: string, now = Date.now()): void {
		this.store
			.db()
			.prepare(
				`INSERT INTO agents (environment, server, public_key, enrolled_at) VALUES (?, ?, ?, ?)
				 ON CONFLICT (environment, server) DO UPDATE SET public_key = excluded.public_key,
				 enrolled_at = excluded.enrolled_at, last_at = NULL, last_seq = NULL`,
			)
			.run(environment, server, publicKey, new Date(now).toISOString());
		this.live.delete(keyOf(environment, server));
	}

	/** The agent a server already has, if any: when it was enrolled and last sent (review R5 F4, a key it replaces). */
	enrolled(environment: string, server: string): { enrolledAt: string; lastAt: string | null } | null {
		const row = this.store
			.db()
			.prepare('SELECT enrolled_at, last_at FROM agents WHERE environment = ? AND server = ?')
			.get(environment, server) as { enrolled_at: string; last_at: string | null } | undefined;
		return row ? { enrolledAt: row.enrolled_at, lastAt: row.last_at } : null;
	}

	/** Forgets a server's agent: its key stops working and its open alerts end. Its history stays until it ages out. */
	revoke(environment: string, server: string, now = Date.now()): void {
		this.store.step(() => {
			const gone = this.store
				.db()
				.prepare('DELETE FROM agents WHERE environment = ? AND server = ?')
				.run(environment, server);
			if (!gone.changes) throw new NotFoundException('No agent for that server.');
			this.apply([], AGENT_RULES, keyOf(environment, server), now);
		});
		this.live.delete(keyOf(environment, server));
	}

	/**
	 * Every few seconds: silent agents (not while this console takes no frames, nor just after a copy came in), and
	 * the pace once nobody has looked for a while.
	 */
	tick(now: number): void {
		if (this.holdReason === null && now >= this.quietUntil) this.checkSilent(now);
		this.paceChanged(now);
	}

	/** Called with an environment each time a frame of one of its servers is taken. */
	onFrame(listener: (environment: string) => void): () => void {
		this.frameListeners.add(listener);
		return () => this.frameListeners.delete(listener);
	}

	/** Called with the new pace whenever it changes (someone opened or closed Fleet). */
	onPace(listener: (everyMs: number) => void): () => void {
		this.paceListeners.add(listener);
		return () => this.paceListeners.delete(listener);
	}

	/**
	 * Stops taking frames (`reason`), or takes them again (null). While held every frame is answered "not now", never
	 * refused, so each agent keeps it on its own disk for the console that takes over (Move the console).
	 */
	hold(reason: string | null): void {
		this.holdReason = reason;
		if (reason !== null) for (const listener of this.holdListeners) listener();
	}

	/** Why no frame is taken now, or null. */
	held(): string | null {
		return this.holdReason;
	}

	/** Called whenever the console stops taking frames (the agents' sockets close). */
	onHold(listener: () => void): () => void {
		this.holdListeners.add(listener);
		return () => this.holdListeners.delete(listener);
	}

	/**
	 * Forgets what memory holds for every agent: the database changed under it (a copy brought in). The agents then
	 * have 10 minutes to send what they kept before any is called silent.
	 */
	forgetLive(now = Date.now()): void {
		this.live.clear();
		this.quietUntil = now + MOVE_GRACE_MS;
	}

	/** A browser opened the live stream: agents send every 2 s until the last one closes. Returns the closer. */
	watch(now = Date.now()): () => void {
		this.watchers += 1;
		this.paceChanged(now);
		let open = true;
		return () => {
			if (!open) return;
			open = false;
			this.watchers -= 1;
			this.paceChanged(Date.now());
		};
	}

	private paceChanged(now: number): void {
		const pace = this.pace(now);
		if (pace === this.lastPace) return;
		this.lastPace = pace;
		for (const listener of this.paceListeners) listener(pace);
	}

	/**
	 * One signed frame from an agent: checked, kept and judged. The answer is its number (the agent's
	 * acknowledgement) and how often to send now. What the database gets of it is one step, and memory follows after it:
	 * a frame that could not be saved is not acknowledged, and is taken as new when the agent sends it again.
	 */
	accept(envelope: AgentEnvelope, now = Date.now()): AgentPace & { seq: number } {
		if (this.holdReason !== null) throw new ServiceUnavailableException(this.holdReason);
		let raw: unknown;
		try {
			raw = JSON.parse(envelope.frame);
		} catch {
			throw new BadRequestException('Not a frame.');
		}
		const parsed = agentFrameSchema.safeParse(raw);
		if (!parsed.success) throw new BadRequestException('Not a frame.');
		const frame = parsed.data;
		const row = this.agent(frame.environment, frame.server);
		// Not linked here (yet): "not now", never "refused", so a console that has not brought the copy of the one
		// before it in (Move the console) cannot make the agents drop the frames they kept.
		if (!row) throw new ServiceUnavailableException('No agent is linked here for that server.');
		if (!signedBy(envelope, row.public_key)) throw new ForbiddenException('Refused.');
		const at = Date.parse(frame.at);
		const backlog = frame.backlog === true;
		if (!(at <= now + AHEAD_MS && at >= now - (backlog ? BACKLOG_BEHIND_MS : BEHIND_MS)))
			throw new ForbiddenException('Refused: the frame’s clock is off.');
		if (row.last_at !== null && at <= Date.parse(row.last_at))
			throw new ForbiddenException('Refused: not newer than the last frame.');
		const key = keyOf(frame.environment, frame.server);
		const live = this.liveOf(key);
		// A frame kept through an outage is judged at its own time, so the rules remember what it saw (a restart
		// days ago is no alert now)…
		const memory = structuredClone(live.memory);
		const findings = frameFindings(frame, memory, at);
		this.store.step(() => {
			this.store
				.db()
				.prepare('UPDATE agents SET last_at = ?, last_seq = ? WHERE environment = ? AND server = ?')
				.run(frame.at, frame.seq, frame.environment, frame.server);
			this.savePoints(key, live, at);
			// …but a backlog frame only fills the history: what it saw is long over, so it raises no alert.
			if (backlog) return;
			this.apply(findings, AGENT_RULES, key, now);
			// The watchers' alerts are the environment's, whichever server's frame carries the matrix.
			const watched = watchFindings(frame);
			if (watched) this.apply(watched, WATCH_RULES, frame.environment, now);
		});
		live.memory = memory;
		this.keep(live, frameRows(frame, live.last), at, !backlog || at >= now - LIVE_MS);
		live.last = frame;
		if (backlog) return { seq: frame.seq, everyMs: this.pace(now) };
		live.frame = frame;
		for (const listener of this.frameListeners) listener(frame.environment);
		return { seq: frame.seq, everyMs: this.pace(now) };
	}

	/** Each agent's latest live frame, without counting as someone watching (the push events read backups in them). */
	frames(): AgentFrame[] {
		return [...this.live.values()].flatMap((l) => (l.frame ? [l.frame] : []));
	}

	/** Every enrolled agent of an environment (or all), with its latest frame; asking keeps the agents fast. */
	view(environment: string | undefined, now = Date.now()): AgentsView {
		this.viewerAt = now;
		this.paceChanged(now);
		const rows = this.store
			.db()
			.prepare('SELECT * FROM agents ORDER BY environment, server')
			.all() as unknown as AgentRow[];
		return {
			agents: rows
				.filter((r) => environment === undefined || r.environment === environment)
				.map((r) => ({
					environment: r.environment,
					server: r.server,
					enrolledAt: r.enrolled_at,
					lastAt: r.last_at,
					silent: r.last_at !== null && now - Date.parse(r.last_at) > SILENT_MS,
					frame: this.live.get(keyOf(r.environment, r.server))?.frame ?? null,
				})),
			everyMs: this.pace(now),
		};
	}

	/**
	 * A server's (or one of its containers') figures over the last `minutes`: the live frames up to 10
	 * minutes, then 30-second points up to a day, 5-minute points up to 30 days, hourly points beyond.
	 * Each line is named as this Mac's history names its own: `server`, or `container:<name>`.
	 */
	history(
		environment: string,
		server: string,
		container: string | undefined,
		names: string[],
		minutes: number,
		now = Date.now(),
	): Series[] {
		const key = keyOf(environment, server);
		const source = container ?? 'server';
		const label = container === undefined ? 'server' : `container:${container}`;
		const span = minutes * MINUTE;
		if (span <= LIVE_MS) {
			const recent = this.live.get(key)?.recent ?? [];
			return names.map((name) => ({
				source: label,
				name,
				points: recent.flatMap(({ ts, rows }) =>
					ts >= now - span
						? rows
								.filter((r) => r[0] === source && r[1] === name)
								.map((r) => [ts, r[2]] as [number, number])
						: [],
				),
			}));
		}
		const stmt = this.store
			.db()
			.prepare(
				'SELECT ts, value FROM fleet_samples WHERE agent = ? AND tier = ? AND source = ? AND name = ? AND ts >= ? ORDER BY ts',
			);
		return names.map((name) => ({
			source: label,
			name,
			points: (stmt.all(key, tierOf(span), source, name, now - span) as { ts: number; value: number }[]).map(
				(r) => [r.ts, r.value] as [number, number],
			),
		}));
	}

	/**
	 * Every container's figures on a server over the last `minutes` at once (Fleet's Server page, D2.3),
	 * each line thinned to at most `points` points, as this Mac's `history/containers` answers.
	 */
	containers(
		environment: string,
		server: string,
		names: string[],
		minutes: number,
		points: number,
		now = Date.now(),
	): Series[] {
		const key = keyOf(environment, server);
		const span = minutes * MINUTE;
		const seen =
			span <= LIVE_MS
				? (this.live.get(key)?.recent ?? []).flatMap((f) => f.rows.map((r) => r[0]))
				: (
						this.store
							.db()
							.prepare(
								'SELECT DISTINCT source FROM fleet_samples WHERE agent = ? AND tier = ? AND ts >= ?',
							)
							.all(key, tierOf(span), now - span) as { source: string }[]
					).map((r) => r.source);
		return (
			[...new Set(seen)]
				// The machine's own lines and the edge's requests are not containers.
				.filter((source) => source !== 'server' && !source.startsWith('@'))
				.sort()
				.flatMap((name) =>
					this.history(environment, server, name, names, minutes, now).map((s) => ({
						...s,
						points: thinned(s.points, points),
					})),
				)
		);
	}

	/**
	 * An environment's requests (or one server's) over the last `minutes`, from its edges' figures (owner, 7 Dec 2026,
	 * msg 53 decision 7), in the shape this Mac's request log answers: up to 10 minutes a point a minute from the live
	 * frames, then the stored 30-second, 5-minute or hourly points. Servers' figures add up. Each series point's
	 * requests are a minute's worth (requests a second × 60), as this Mac's are.
	 */
	requests(environment: string, server: string | undefined, minutes: number, now = Date.now()): RequestsView {
		const keys = (
			this.store
				.db()
				.prepare('SELECT server FROM agents WHERE environment = ? ORDER BY server')
				.all(environment) as unknown as { server: string }[]
		)
			.filter((r) => server === undefined || r.server === server)
			.map((r) => keyOf(environment, r.server));
		const span = minutes * MINUTE;
		/** Per point time: each source's figures (REQUEST_NAMES' order), summed over the servers. */
		const points = new Map<number, Map<string, number[]>>();
		const zero = () => REQUEST_NAMES.map(() => 0);
		const into = (sums: Map<string, number[]>, source: string, name: string, value: number) => {
			const figures = sums.get(source) ?? zero();
			const i = REQUEST_AT.get(name) as number;
			figures[i] = (figures[i] as number) + value;
			sums.set(source, figures);
		};
		const pointAt = (ts: number) => {
			const point = points.get(ts) ?? new Map<string, number[]>();
			points.set(ts, point);
			return point;
		};
		const ours = (source: string) => source === REQUESTS_SOURCE || source.startsWith(`${REQUESTS_SOURCE}:`);
		/**
		 * The seconds each point stands for inside the window: a stored point its whole length; a live minute only the
		 * part of it inside the window, so the first and the current minute are never counted as whole (review R2 #2).
		 */
		const lens = new Map<number, number>();
		if (span <= LIVE_MS) {
			for (const key of keys) {
				// A minute's frames averaged (they are rates), counting only frames that carried requests.
				const minutesOf = new Map<number, { n: number; sums: Map<string, number[]> }>();
				for (const { ts, rows } of this.live.get(key)?.recent ?? []) {
					const mine = rows.filter((r) => ours(r[0]));
					if (ts < now - span || !mine.length) continue;
					const m = Math.floor(ts / MINUTE) * MINUTE;
					const at = minutesOf.get(m) ?? { n: 0, sums: new Map<string, number[]>() };
					at.n += 1;
					for (const [source, name, v] of mine) into(at.sums, source, name, v);
					minutesOf.set(m, at);
				}
				for (const [m, { n, sums }] of minutesOf) {
					lens.set(m, Math.max(0, Math.min(m + MINUTE, now) - Math.max(m, now - span)) / 1000);
					for (const [source, figures] of sums)
						figures.forEach((v, i) => into(pointAt(m), source, REQUEST_NAMES[i] as string, v / n));
				}
			}
		} else {
			const len = tierOf(span);
			// `@requests` and `@requests:<service>` as a range of the index's own columns, never a scan (review R2 #12).
			const stmt = this.store.db().prepare(
				`SELECT ts, source, name, value FROM fleet_samples WHERE agent = ? AND tier = ? AND source >= ?
					 AND source < ? AND ts >= ?`,
			);
			for (const key of keys)
				for (const r of stmt.all(key, len, REQUESTS_SOURCE, `${REQUESTS_SOURCE};`, now - span) as {
					ts: number;
					source: string;
					name: string;
					value: number;
				}[]) {
					lens.set(r.ts, len);
					into(pointAt(r.ts), r.source, r.name, r.value);
				}
		}
		const times = [...points.keys()].sort((a, b) => a - b);
		// Every point holds the whole edge's figures: a frame's requests always carry them.
		const series: RequestsView['series'] = times.map((ts) => {
			const all = (points.get(ts) as Map<string, number[]>).get(REQUESTS_SOURCE) as number[];
			const perSecond = all[0] as number;
			return [
				ts,
				percentile(all.slice(3), 0.95),
				perSecond > 0 ? (all[1] as number) / perSecond : 0,
				perSecond * 60,
			];
		});
		const totals = new Map<string, number[]>();
		for (const [ts, point] of points)
			for (const [source, figures] of point) {
				if (source === REQUESTS_SOURCE) continue;
				const service = source.slice(REQUESTS_SOURCE.length + 1);
				const sum = totals.get(service) ?? zero();
				const seconds = lens.get(ts) as number;
				totals.set(
					service,
					sum.map((v, i) => v + (figures[i] as number) * seconds),
				);
			}
		// A service that served nothing in the window (every frame gives each a row) is not listed, and its shares are
		// never a division by nothing (review R2 #11).
		const services = [...totals.entries()]
			.filter(([, [count]]) => (count as number) > 0)
			.map(([service, [count, e5, e4, ...b]]) => ({
				service,
				count: Math.round(count as number),
				perMinute: Math.round(((count as number) / minutes) * 10) / 10,
				p50: percentile(b, 0.5),
				p95: percentile(b, 0.95),
				p99: percentile(b, 0.99),
				errorRate: (e5 as number) / (count as number),
				clientErrorRate: (e4 as number) / (count as number),
				apdex: apdex(b),
			}))
			.sort((a, b) => b.count - a.count);
		const last = times.at(-1);
		return {
			source: series.length ? 'edge' : 'none',
			note: series.length
				? null
				: 'No request figures yet: no server of this environment runs the edge, or its agent has not sent them.',
			minutes,
			readAt: last === undefined ? null : new Date(last).toISOString(),
			services,
			// The agent sends no paths (nothing of an address leaves the server).
			routes: [],
			series,
		};
	}

	/** How often agents send: every 2 s while someone has Fleet open, every 30 s otherwise. */
	pace(now: number): number {
		return this.watchers > 0 || now - this.viewerAt < VIEWER_MS ? FAST_MS : SLOW_MS;
	}

	/** Raises "agent silent" for each agent that sent before and has been quiet for over 2 minutes. */
	checkSilent(now: number): void {
		const rows = this.store
			.db()
			.prepare('SELECT * FROM agents WHERE last_at IS NOT NULL')
			.all() as unknown as AgentRow[];
		this.store.step(() => {
			for (const r of rows) {
				const lastAt = r.last_at as string;
				const quiet = now - Date.parse(lastAt) > SILENT_MS;
				this.apply(
					quiet ? [silentFinding(r.environment, r.server, lastAt)] : [],
					['agent-silent'],
					keyOf(r.environment, r.server),
					now,
				);
			}
		});
	}

	private agent(environment: string, server: string): AgentRow | undefined {
		return this.store
			.db()
			.prepare('SELECT * FROM agents WHERE environment = ? AND server = ?')
			.get(environment, server) as unknown as AgentRow | undefined;
	}

	private liveOf(key: string): Live {
		let live = this.live.get(key);
		if (!live) {
			live = { frame: null, last: null, recent: [], bucket: 0, sums: new Map(), memory: freshMemory() };
			this.live.set(key, live);
		}
		return live;
	}

	/**
	 * When a frame of this time starts a new 30 seconds, the last 30-second point is written; a new 5 minutes or hour
	 * also writes those points from the tier below, and the oldest points of every tier are let go.
	 */
	private savePoints(key: string, live: Live, at: number): void {
		const bucket = bucketOf(at);
		if (!live.bucket || bucket <= live.bucket) return;
		this.flush(key, live);
		for (const [below, above] of [
			[30, 300],
			[300, 3600],
		] as const) {
			const len = above * 1000;
			const from = Math.floor(live.bucket / len) * len;
			if (Math.floor(bucket / len) * len > from) this.rollUp(key, below, above, from, from + len, at);
		}
	}

	/**
	 * Keeps one frame's figures in memory: live for 10 minutes (`recent`: not a backlog frame older than that), and
	 * averaged into its 30-second point.
	 */
	private keep(live: Live, rows: Row[], at: number, recent: boolean): void {
		if (recent) live.recent.push({ ts: at, rows });
		while (live.recent.length > 0 && (live.recent[0] as { ts: number }).ts < at - LIVE_MS) live.recent.shift();
		const bucket = bucketOf(at);
		if (bucket !== live.bucket) {
			live.bucket = bucket;
			live.sums = new Map();
		}
		for (const [source, name, value] of rows) {
			const k = `${source}|${name}`;
			const s = live.sums.get(k) ?? { source, name, sum: 0, n: 0 };
			s.sum += value;
			s.n += 1;
			live.sums.set(k, s);
		}
	}

	private flush(key: string, live: Live): void {
		const insert = this.store
			.db()
			.prepare('INSERT INTO fleet_samples (tier, ts, agent, source, name, value) VALUES (30, ?, ?, ?, ?, ?)');
		for (const s of live.sums.values()) insert.run(live.bucket, key, s.source, s.name, s.sum / s.n);
	}

	private rollUp(key: string, below: number, above: number, from: number, to: number, now: number): void {
		const db = this.store.db();
		db.prepare(
			`INSERT INTO fleet_samples (tier, ts, agent, source, name, value)
			 SELECT ?, ?, agent, source, name, AVG(value) FROM fleet_samples
			 WHERE agent = ? AND tier = ? AND ts >= ? AND ts < ? GROUP BY source, name`,
		).run(above, from, key, below, from, to);
		for (const t of TIERS)
			db.prepare('DELETE FROM fleet_samples WHERE tier = ? AND ts < ?').run(t.tier, now - t.keepMs);
	}

	/**
	 * Opens, updates and ends alerts for one server: `found` is what is wrong now among `rules`; any open
	 * alert of those rules about this server (or its containers) that is no longer found ends.
	 */
	private apply(found: Finding[], rules: readonly AlertRule[], where: string, now: number): void {
		const db = this.store.db();
		const at = new Date(now).toISOString();
		const open = (
			db.prepare('SELECT id, rule, subject FROM alerts WHERE resolved_at IS NULL').all() as unknown as AlertRow[]
		).filter(
			(a) =>
				(rules as readonly string[]).includes(a.rule) &&
				(a.subject === where || a.subject.startsWith(`${where}/`)),
		);
		for (const f of found) {
			const row = open.find((a) => a.rule === f.rule && a.subject === f.subject);
			if (row)
				db.prepare('UPDATE alerts SET level = ?, title = ?, detail = ? WHERE id = ?').run(
					f.level,
					f.title,
					f.detail,
					row.id,
				);
			else
				db.prepare(
					'INSERT INTO alerts (rule, subject, level, title, detail, fired_at) VALUES (?, ?, ?, ?, ?, ?)',
				).run(f.rule, f.subject, f.level, f.title, f.detail, at);
		}
		for (const a of open)
			if (!found.some((f) => f.rule === a.rule && f.subject === a.subject))
				db.prepare('UPDATE alerts SET resolved_at = ? WHERE id = ?').run(at, a.id);
	}
}

/** Whether the frame was signed by the pinned key; a malformed key or signature is simply not. */
export function signedBy(envelope: AgentEnvelope, publicKey: string): boolean {
	try {
		const key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
		return verify(null, Buffer.from(envelope.frame), key, Buffer.from(envelope.sig, 'base64'));
	} catch {
		return false;
	}
}
