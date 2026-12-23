import {
	AGENT_BACKLOG_MS,
	LATENCY_BUCKETS_MS,
	bucketPercentile,
	latencyBucketOf,
} from '@saha-textile/release-console-contracts';

import type { AgentRequests } from '@saha-textile/release-console-contracts';

/**
 * The shop's request figures on a server (owner, 7 Dec 2026, msg 53 decision 7). The edge (Nginx) writes one JSON
 * line per request to its standard output (docker/production/nginx/edge.conf.template, log_format `edge`: the
 * status, `seconds` = $request_time, the host asked for). The agent reads those lines through Docker's read-only
 * logs call, only for the edge, from where its last read ended, and keeps three numbers of each: its service, its
 * status and its time. Nothing else of a line (address, visitor, path, browser) is kept or sent.
 */

/** One request as the figures need it, at Docker's time for its line (nanoseconds since 1970). */
export interface EdgeHit {
	ns: bigint;
	service: string;
	status: number;
	ms: number;
}

/** The fewest and the most lines one read asks Docker for (it reads them back from the log's end). */
export const TAIL_MIN = 256;
export const TAIL_MAX = 20_000;
const NS_PER_MS = 1_000_000n;
const NS_PER_S = 1_000_000_000n;

/** Milliseconds as Docker's nanoseconds. */
export const nsOf = (ms: number): bigint => BigInt(Math.floor(ms)) * NS_PER_MS;

/** Docker's `since`: seconds and nine digits of nanoseconds. */
export function sinceOf(ns: bigint): string {
	return `${ns / NS_PER_S}.${(ns % NS_PER_S).toString().padStart(9, '0')}`;
}

/** The service a host serves, as this Mac's request log names it: `api…`, `admin…`, else the shop. */
export function serviceOfHost(host: string): string {
	const first = host.toLowerCase().split('.')[0] as string;
	if (first.startsWith('api')) return 'api';
	if (first.startsWith('admin')) return 'admin';
	return 'storefront';
}

const STAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z /;

/**
 * One line of the edge's log as Docker gives it with timestamps (`2026-12-07T05:01:02.123456789Z {…}`): the
 * request, or null for anything else (Nginx's own words, a line cut short, a log format of another kind).
 */
export function edgeHit(line: string): EdgeHit | null {
	const stamp = STAMP.exec(line);
	if (!stamp) return null;
	const whole = Date.parse(`${stamp[1]}Z`);
	if (!Number.isFinite(whole)) return null;
	const ns = BigInt(whole) * NS_PER_MS + BigInt((stamp[2] ?? '0').padEnd(9, '0'));
	let d: unknown;
	try {
		d = JSON.parse(line.slice(stamp[0].length));
	} catch {
		return null;
	}
	if (!d || typeof d !== 'object') return null;
	const r = d as Record<string, unknown>;
	const status = Number(r['status']);
	const time = Number(r['seconds']);
	if (r['kind'] !== 'edge' || !Number.isInteger(status) || !Number.isFinite(time) || time < 0) return null;
	return {
		ns,
		service: serviceOfHost(typeof r['host'] === 'string' ? r['host'] : ''),
		status,
		ms: Math.round(time * 1000),
	};
}

/**
 * Counts of one group of requests, and the figures the frame carries for it. Each request counts with a weight: 1,
 * or more when its edge's lines covered less time than the frame (see EdgeReader); figures are whole numbers.
 */
class Tally {
	count = 0;
	e5 = 0;
	e4 = 0;
	readonly buckets = new Array<number>(LATENCY_BUCKETS_MS.length + 1).fill(0);

	add(hit: EdgeHit, weight: number): void {
		this.count += weight;
		if (hit.status >= 500) this.e5 += weight;
		else if (hit.status >= 400) this.e4 += weight;
		const i = latencyBucketOf(hit.ms);
		this.buckets[i] = (this.buckets[i] as number) + weight;
	}

	figures() {
		const count = Math.round(this.count);
		const e5 = Math.round(this.e5);
		const buckets = this.buckets.map((n) => Math.round(n));
		return {
			count,
			e5,
			e4: Math.round(this.e4),
			p95: bucketPercentile(buckets, 0.95),
			errorShare: count ? e5 / count : 0,
			buckets,
		};
	}
}

/**
 * One edge container's cursor: where its next read starts (`since`), how many lines it asks for, and when its last
 * good read ended (`from`, agent time in ms). Each edge keeps its own, so one that could not be read is read from its
 * own last read the next time, over its own time.
 */
interface EdgeState {
	since: bigint;
	tail: number;
	from: number;
}

/** The least time one edge's figures are worked out over: a rate is never taken over a few milliseconds. */
export const MIN_SPAN_MS = 1000;
/** The most a frame may say its figures cover (Docker unreadable for a week). */
const MAX_SPAN_MS = AGENT_BACKLOG_MS;

/** A read of one edge container's lines: Docker's call path, and `each` for every line; answers how many came. */
export type EdgeLines = (path: string, each: (line: string) => void) => Promise<number>;

/**
 * Reads the edge's request log each frame, from where each edge's last read ended. Docker reads at most `tail` lines
 * back from the log's end and drops those older than `since`, so a quiet shop costs a few hundred lines a read; a read
 * that comes back full (more requests than it asked for) covers only the time its lines span, and the next asks for
 * four times as many (up to TAIL_MAX).
 *
 * Each edge's requests are a rate over its own time: from its last good read (or its oldest line, when full) to the
 * end of this read or its newest line, whichever is later, and never under MIN_SPAN_MS. The frame says the longest of
 * those times and each edge's counts scaled to it, so the console's rates are right whatever happened to one edge.
 */
export class EdgeReader {
	private readonly edges = new Map<string, EdgeState>();
	/** When the last read ended (agent time, ms); null before the first. */
	private lastAt: number | null = null;

	constructor(private readonly lines: EdgeLines) {}

	/**
	 * This frame's requests from the running edge containers `ids` (`clock` is read when each read ends): null on the
	 * first read (it only marks where the next begins), when there is no edge, when no edge could be read, or when the
	 * lines that came were none of them a request (another log format): no figures, never a false zero.
	 */
	async read(ids: string[], clock: () => number): Promise<AgentRequests | null> {
		for (const id of [...this.edges.keys()]) if (!ids.includes(id)) this.edges.delete(id);
		const from = this.lastAt;
		if (from === null || ids.length === 0) {
			const now = clock();
			for (const id of ids) this.edges.set(id, { since: nsOf(now), tail: TAIL_MIN, from: now });
			this.lastAt = now;
			return null;
		}
		const taken: { hits: EdgeHit[]; spanMs: number }[] = [];
		for (const id of ids) {
			// An edge new since the last read (a deploy replaced it) is read from where that read ended.
			const state = this.edges.get(id) ?? { since: nsOf(from), tail: TAIL_MIN, from };
			const mine: EdgeHit[] = [];
			let returned: number;
			try {
				returned = await this.lines(
					`/containers/${id}/logs?stdout=1&stderr=0&timestamps=1&since=${sinceOf(state.since)}&tail=${state.tail}`,
					(line) => {
						const hit = edgeHit(line);
						if (hit) mine.push(hit);
					},
				);
			} catch {
				// Not read this time: its lines, and its time, wait for its next read.
				this.edges.set(id, state);
				continue;
			}
			const end = clock();
			// Lines came, and none was a request: not the edge's format. Nothing is said for it, and its lines are read
			// again next time.
			if (returned > 0 && mine.length === 0) {
				this.edges.set(id, state);
				continue;
			}
			const fresh = mine.filter((h) => h.ns > state.since);
			const oldest = mine.reduce<bigint | null>((a, h) => (a === null || h.ns < a ? h.ns : a), null);
			const newest = fresh.reduce((a, h) => (h.ns > a ? h.ns : a), state.since);
			// Full, and the oldest line is new: older new lines may not have fitted.
			const full = returned >= state.tail && oldest !== null && oldest > state.since;
			const start = full ? Number((oldest as bigint) / NS_PER_MS) : state.from;
			const stop = Math.max(end, Number(newest / NS_PER_MS));
			taken.push({ hits: fresh, spanMs: Math.max(MIN_SPAN_MS, stop - start) });
			this.edges.set(id, {
				since: newest,
				tail: full
					? Math.min(TAIL_MAX, state.tail * 4)
					: Math.min(TAIL_MAX, Math.max(TAIL_MIN, fresh.length * 4)),
				from: stop,
			});
		}
		if (!taken.length) return null;
		this.lastAt = clock();
		const spanMs = Math.min(MAX_SPAN_MS, Math.max(...taken.map((t) => t.spanMs)));
		const all = new Tally();
		const services = new Map<string, Tally>();
		for (const { hits, spanMs: own } of taken) {
			const weight = spanMs / own;
			for (const hit of hits) {
				all.add(hit, weight);
				const t = services.get(hit.service) ?? new Tally();
				t.add(hit, weight);
				services.set(hit.service, t);
			}
		}
		return {
			seconds: spanMs / 1000,
			...all.figures(),
			services: [...services.entries()]
				.sort((a, b) => a[0].localeCompare(b[0]))
				.map(([service, t]) => ({ service, ...t.figures() })),
		};
	}
}
