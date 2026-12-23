import { AGENT_BACKLOG_MS } from '@saha-textile/release-console-contracts';

import { type EdgeLines, MIN_SPAN_MS, TAIL_MAX, TAIL_MIN, nsOf, sinceOf } from './edge-log.js';

import type { AgentSlowQueries } from '@saha-textile/release-console-contracts';

/**
 * MongoDB's slow queries on a server (round-7 brief part C: "slow queries over 100 ms", from MongoDB's slow-query log
 * on the data server, read only). MongoDB writes its log as JSON lines to its standard output, one "Slow query" line
 * for each operation slower than its slowms (100 ms unless set otherwise). The agent reads those lines through the
 * same read-only logs call as the edge's (docker.ts LOG_CALL), only for the container of Compose service `mongo`, from
 * where its last read ended, and counts them. Only the count leaves the server: never the query, its collection or a
 * value in it.
 */

const NS_PER_MS = 1_000_000n;
const STAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z /;

/** One line of MongoDB's JSON log as Docker gives it with timestamps: its time, and whether it is a slow query. */
export interface MongoLine {
	ns: bigint;
	slow: boolean;
}

/** A line of MongoDB's log (`2026-12-07T05:01:02.123456789Z {"t":…,"msg":"Slow query",…}`), or null for any other. */
export function mongoLine(line: string): MongoLine | null {
	const stamp = STAMP.exec(line);
	if (!stamp) return null;
	const whole = Date.parse(`${stamp[1]}Z`);
	if (!Number.isFinite(whole)) return null;
	let d: unknown;
	try {
		d = JSON.parse(line.slice(stamp[0].length));
	} catch {
		return null;
	}
	if (!d || typeof d !== 'object') return null;
	const msg = (d as Record<string, unknown>)['msg'];
	if (typeof msg !== 'string') return null;
	return {
		ns: BigInt(whole) * NS_PER_MS + BigInt((stamp[2] ?? '0').padEnd(9, '0')),
		slow: msg === 'Slow query',
	};
}

/** Where the mongo container's next read starts, how many lines it asks for, and when its last good read ended. */
interface Cursor {
	id: string;
	since: bigint;
	tail: number;
	from: number;
}

/**
 * Reads the mongo container's log each frame, from where its last read ended, as the edge's reader does: at most `tail`
 * lines back from the log's end, newer than `since`; a read that comes back full covers only the time its lines span,
 * and the next asks for four times as many (up to TAIL_MAX). The count is over its own time, never under MIN_SPAN_MS.
 */
export class SlowQueryReader {
	private cursor: Cursor | null = null;

	constructor(private readonly lines: EdgeLines) {}

	/**
	 * This frame's slow queries from the running mongo container `id`: null on its first read (it only marks where the
	 * next begins), with no mongo, when it could not be read, or when its lines were not MongoDB's JSON log.
	 */
	async read(id: string | null, clock: () => number): Promise<AgentSlowQueries | null> {
		if (id === null) {
			this.cursor = null;
			return null;
		}
		const c = this.cursor;
		if (c?.id !== id) {
			// A mongo new since the last read (a deploy replaced it) starts from now.
			const now = clock();
			this.cursor = { id, since: nsOf(now), tail: TAIL_MIN, from: now };
			return null;
		}
		const seen: MongoLine[] = [];
		let returned: number;
		try {
			returned = await this.lines(
				`/containers/${id}/logs?stdout=1&stderr=0&timestamps=1&since=${sinceOf(c.since)}&tail=${c.tail}`,
				(line) => {
					const m = mongoLine(line);
					if (m) seen.push(m);
				},
			);
		} catch {
			return null;
		}
		const end = clock();
		if (returned > 0 && seen.length === 0) return null;
		const fresh = seen.filter((m) => m.ns > c.since);
		const oldest = seen.reduce<bigint | null>((a, m) => (a === null || m.ns < a ? m.ns : a), null);
		const newest = fresh.reduce((a, m) => (m.ns > a ? m.ns : a), c.since);
		const full = returned >= c.tail && oldest !== null && oldest > c.since;
		const start = full ? Number((oldest as bigint) / NS_PER_MS) : c.from;
		const stop = Math.max(end, Number(newest / NS_PER_MS));
		this.cursor = {
			id,
			since: newest,
			tail: full ? Math.min(TAIL_MAX, c.tail * 4) : Math.min(TAIL_MAX, Math.max(TAIL_MIN, fresh.length * 4)),
			from: stop,
		};
		const spanMs = Math.min(AGENT_BACKLOG_MS, Math.max(MIN_SPAN_MS, stop - start));
		return { seconds: spanMs / 1000, count: fresh.filter((m) => m.slow).length };
	}
}
