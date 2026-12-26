import {
	type AgentFrame,
	type AlertRule,
	type AlertsView,
	CLOCK_ALERT_MS,
	CLOCK_QUIET_MS,
	CLOCK_STALE_MS,
	CLOCK_UNSYNCED,
	indiaClock,
} from '@saha-textile/release-console-contracts';
import { isScalerTimeFresh } from '@saha-textile/release-console-contracts/scaler';

import type { Finding } from '../local/local-alerts.js';

/** A server's own rules (brief D1), judged from its agent's frames; `agent-silent` from their absence. */
export const AGENT_RULES = [
	'container-restarting',
	'container-unhealthy',
	'container-memory',
	'server-disk',
	'agent-silent',
	'server-clock',
] as const satisfies readonly AlertRule[];

/**
 * The servers' health watchers' rules (R3-E d), judged from the watchers' matrix every server's frame carries, for the
 * whole environment at once: a server they took out of Cloudflare's rotation, and an unwell one they had to keep in.
 * Its coming back (server-back) ends the alert.
 */
export const WATCH_RULES = ['server-out', 'server-kept'] as const satisfies readonly AlertRule[];

/** How long a restart keeps its alert open, and how long a container must fail its check before it fires. */
const RESTART_HOLD_MS = 10 * 60_000;
const UNHEALTHY_MS = 60_000;
/** No frame for this long, after the agent had sent one, is "agent silent". */
export const SILENT_MS = 2 * 60_000;

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const pct = (part: number, whole: number) => Math.round((part / whole) * 100);

/** What one server's rules remember between its frames: each container's restarts and its trouble since when. */
export interface RuleMemory {
	restarts: Map<string, number>;
	restartedAt: Map<string, number>;
	unhealthySince: Map<string, number>;
	/** Since when nobody can vouch for the server's clock; null while chrony does. */
	clockQuietSince: number | null;
}
export const freshMemory = (): RuleMemory => ({
	restarts: new Map(),
	restartedAt: new Map(),
	unhealthySince: new Map(),
	clockQuietSince: null,
});

type ClockWords = Pick<Finding, 'title' | 'detail'>;
const readAt = (at: string) => `${indiaClock(at)} India time`;

/**
 * Why nobody can vouch for this server's clock now: no report, chrony away, or chrony following no time server (its
 * offset then reads 0, which is not a clock that is right). None while chrony vouches for it, and none from an older
 * agent, which sends neither a clock nor why there is none (withClockNote names it).
 */
function clockQuiet({ server, clock, clockGap }: AgentFrame): ClockWords | null {
	if (clockGap)
		return {
			title: `${server}’s clock is not reported`,
			detail:
				clockGap === 'missing'
					? 'Its agent finds no status/clock.json, which the server writes every minute from what chrony says.'
					: 'Its agent finds a status/clock.json that is not what the server writes there every minute.',
		};
	if (!clock) return null;
	if (clock.offsetMs === null)
		return {
			title: `chrony does not answer on ${server}`,
			detail: `Asked at ${readAt(clock.at)}. Nothing is known to keep this server’s clock.`,
		};
	if (clock.leap === CLOCK_UNSYNCED || clock.stratum === 0 || clock.stratum === 16)
		return {
			title: `${server}’s clock follows no time server`,
			detail: `chrony runs but had no time server’s answer at ${readAt(clock.at)}, so nothing corrects this clock.`,
		};
	return null;
}

/** What is wrong with this server's clock now, if anything (F-TIME): leases, expiries and watermarks lean on it. */
function clockWords(frame: AgentFrame, mem: RuleMemory, now: number): ClockWords | null {
	const { server, clock } = frame;
	// Both times are the server's own, so this is the report's age even on a clock that is far off. A time that cannot
	// be read counts as old.
	const stale = !!clock && !(Date.parse(frame.at) - Date.parse(clock.at) <= CLOCK_STALE_MS);
	const quiet = stale ? null : clockQuiet(frame);
	mem.clockQuietSince = quiet ? (mem.clockQuietSince ?? now) : null;
	if (stale)
		return {
			title: `${server}’s clock report has stopped`,
			detail: `status/clock.json was last written at ${readAt(clock.at)}; the server writes it every minute.`,
		};
	// A restart of chrony is no fault: only a silence that lasts is told.
	if (quiet) return now - (mem.clockQuietSince as number) >= CLOCK_QUIET_MS ? quiet : null;
	const offset = clock?.offsetMs ?? 0;
	if (!clock || Math.abs(offset) <= CLOCK_ALERT_MS) return null;
	return {
		title: `${server}’s clock is ${Math.round(Math.abs(offset)).toLocaleString('en-IN')} ms ${offset > 0 ? 'slow' : 'fast'}`,
		detail: `chrony’s offset at ${readAt(clock.at)}${clock.stratum === null ? '' : `, stratum ${clock.stratum}`}${clock.leap ? `, ${clock.leap.toLowerCase()}` : ''}. Alert past ${CLOCK_ALERT_MS} ms either way.`,
	};
}

/**
 * The alert list with the clock's rule saying which servers' agents are from before the clock report. Their silence is
 * no fault, and it is not a clock that is right either; with no other server reporting, the rule waits.
 */
export function withClockNote(view: AlertsView, frames: AgentFrame[]): AlertsView {
	const older = frames.filter((f) => !f.clock && !f.clockGap).map((f) => `${f.environment}/${f.server}`);
	if (!older.length) return view;
	return {
		...view,
		rules: view.rules.map((r) =>
			r.rule === 'server-clock'
				? {
						...r,
						state: r.state === 'ok' && older.length === frames.length ? 'waiting' : r.state,
						note: `not reported yet by ${older.join(', ')}: an older agent, which the next release updates`,
					}
				: r,
		),
	};
}

/** What is wrong on this server now, from its latest frame (and what the earlier ones left in `mem`). */
export function frameFindings(frame: AgentFrame, mem: RuleMemory, now: number): Finding[] {
	const where = `${frame.environment}/${frame.server}`;
	const out: Finding[] = [];
	const h = frame.host;
	if (h.diskTotal && h.diskUsed !== null) {
		const p = pct(h.diskUsed, h.diskTotal);
		if (p >= 85)
			out.push({
				rule: 'server-disk',
				subject: where,
				level: p >= 95 ? 'red' : 'amber',
				title: `${frame.server} disk ${p}% full`,
				detail: `${((h.diskTotal - h.diskUsed) / GB).toFixed(1)} GB free of ${(h.diskTotal / GB).toFixed(1)} GB.`,
			});
	}
	const clock = clockWords(frame, mem, now);
	if (clock) out.push({ rule: 'server-clock', subject: where, level: 'amber', ...clock });
	for (const c of frame.containers) {
		const subject = `${where}/${c.name}`;
		const before = mem.restarts.get(c.name);
		if (before !== undefined && c.restarts > before) mem.restartedAt.set(c.name, now);
		mem.restarts.set(c.name, c.restarts);
		const restartedAt = mem.restartedAt.get(c.name);
		if (c.state === 'restarting' || (restartedAt !== undefined && now - restartedAt < RESTART_HOLD_MS))
			out.push({
				rule: 'container-restarting',
				subject,
				level: 'red',
				title: `${c.name} is restarting`,
				detail: `${c.restarts} restarts since it was created${c.oomKilled ? '; the last stop ran out of memory' : ''}.`,
			});
		if (c.health === 'unhealthy') {
			const since = mem.unhealthySince.get(c.name) ?? now;
			mem.unhealthySince.set(c.name, since);
			if (now - since >= UNHEALTHY_MS)
				out.push({
					rule: 'container-unhealthy',
					subject,
					// A warning, as brief D1 and D2.8 list it ("unhealthy over 1 min").
					level: 'amber',
					title: `${c.name} fails its health check`,
					detail: `Unhealthy for ${Math.round((now - since) / 60_000)} min.`,
				});
		} else mem.unhealthySince.delete(c.name);
		// Docker reports a container without a limit as the machine's whole memory: that is no limit.
		if (c.mem !== null && c.memLimit && (h.memTotal === null || c.memLimit < h.memTotal)) {
			const p = pct(c.mem, c.memLimit);
			if (p >= 90)
				out.push({
					rule: 'container-memory',
					subject,
					level: p >= 97 ? 'red' : 'amber',
					title: `${c.name} at ${p}% of its memory limit`,
					detail: `${Math.round(c.mem / MB)} MB of ${Math.round(c.memLimit / MB)} MB.`,
				});
		}
	}
	const names = new Set(frame.containers.map((c) => c.name));
	for (const m of [mem.restarts, mem.restartedAt, mem.unhealthySince])
		for (const name of [...m.keys()]) if (!names.has(name)) m.delete(name);
	return out;
}

/**
 * What the watchers' matrix in a frame says is wrong: a server out of the rotation because two watchers saw it fail
 * (not one you took out, which they still see well), and an unwell server kept in as a name's last address. None on a
 * frame without the matrix (one server, no operations key), which leaves the environment's watcher alerts as they are.
 */
export function watchFindings(frame: AgentFrame): Finding[] | null {
	const matrix = frame.scaler?.watchers ?? null;
	// A matrix its watcher could not refresh (the operations address away), or dated ahead of the frame by more than
	// clock skew, says nothing new: the environment's watcher alerts stay as they are.
	if (!matrix || !isScalerTimeFresh(matrix.at, Date.parse(frame.at))) return null;
	return matrix.servers.flatMap((row): Finding[] => {
		const subject = `${frame.environment}/${row.server}`;
		const why = row.note ? ` ${row.note}` : '';
		if (row.rotation === 'out' && row.verdict === 'unwell')
			return [
				{
					rule: 'server-out',
					subject,
					level: 'amber',
					title: `${row.server} is out of Cloudflare’s rotation`,
					detail: `Two watchers saw its ready address fail.${why} It goes back by itself once two see it healthy for a minute.`,
				},
			];
		if (row.verdict === 'kept')
			return [
				{
					rule: 'server-kept',
					subject,
					level: 'amber',
					title: `${row.server} is unwell but kept in the rotation`,
					detail: `Two watchers saw it fail, but it holds a name’s last address, which is never removed.${why}`,
				},
			];
		return [];
	});
}

/** The finding for an agent that has gone quiet. */
export function silentFinding(environment: string, server: string, lastAt: string): Finding {
	return {
		rule: 'agent-silent',
		subject: `${environment}/${server}`,
		// A warning, as brief D1 and D2.8 list it ("agent silent over 2 min").
		level: 'amber',
		title: `${server}’s agent is silent`,
		detail: `No figures since ${indiaClock(lastAt)} India time: the server, its agent or the way out to the console is down.`,
	};
}

type Row = [source: string, name: string, value: number];

/**
 * The history's own source for the edge's requests (all of them, and `@requests:<service>`): never a container's
 * name, which cannot start with `@`. Every figure is a rate a second, so the tiers' averages stay true: requests,
 * server and client errors, and requests per latency bucket (p95 is worked out from those when read).
 */
export const REQUESTS_SOURCE = '@requests';
export const latencyName = (i: number): string => `lat_${i}`;
/**
 * The services the edge sends to (the agent names them from the host asked for). Every frame that carries requests
 * gives each of them a row, 0 when it had none, so a quiet service's rate is averaged over every frame of a point,
 * not only over the frames it had a request in (review R2 #1).
 */
export const EDGE_SERVICES = ['admin', 'api', 'storefront'] as const;

/** Rate per second between two counter readings; none without an earlier one, or when it went back. */
function rate(prev: number | null | undefined, now: number | null, seconds: number): number | null {
	if (prev === null || prev === undefined || now === null || seconds <= 0 || now < prev) return null;
	return (now - prev) / seconds;
}

/**
 * The figures one frame adds to the history: `[source, name, value]`, where source is `server` for the
 * machine or a container's name. Byte counters become rates against the frame before.
 */
export function frameRows(frame: AgentFrame, prev: AgentFrame | null): Row[] {
	const rows: Row[] = [];
	const seconds = prev ? (Date.parse(frame.at) - Date.parse(prev.at)) / 1000 : 0;
	const add = (source: string, name: string, v: number | null) => {
		if (v !== null && Number.isFinite(v)) rows.push([source, name, v]);
	};
	const h = frame.host;
	add('server', 'cpu', h.cpu);
	add('server', 'mem_used', h.memUsed);
	add('server', 'mem_total', h.memTotal);
	add('server', 'disk_used', h.diskUsed);
	add('server', 'disk_total', h.diskTotal);
	add('server', 'load1', h.load1);
	add('server', 'net_rx_rate', rate(prev?.host.netRx, h.netRx, seconds));
	add('server', 'net_tx_rate', rate(prev?.host.netTx, h.netTx, seconds));
	// MongoDB's slow queries a second (round-7 brief part C), over the seconds its log read covered.
	const slow = frame.slowQueries;
	if (slow) add('server', 'slow_rate', slow.count / slow.seconds);
	const r = frame.requests;
	if (r) {
		const none = { count: 0, e5: 0, e4: 0, buckets: r.buckets.map(() => 0) };
		const names = [...new Set([...EDGE_SERVICES, ...r.services.map((s) => s.service)])];
		const groups: [string, { count: number; e5: number; e4: number; buckets: number[] }][] = [
			[REQUESTS_SOURCE, r],
			...names.map((name): [string, typeof none] => [
				`${REQUESTS_SOURCE}:${name}`,
				r.services.find((s) => s.service === name) ?? none,
			]),
		];
		for (const [source, g] of groups) {
			add(source, 'req_rate', g.count / r.seconds);
			add(source, 'e5_rate', g.e5 / r.seconds);
			add(source, 'e4_rate', g.e4 / r.seconds);
			g.buckets.forEach((n, i) => add(source, latencyName(i), n / r.seconds));
		}
	}
	for (const c of frame.containers) {
		const p = prev?.containers.find((x) => x.name === c.name);
		add(c.name, 'cpu', c.cpu);
		add(c.name, 'mem', c.mem);
		add(c.name, 'mem_limit', c.memLimit);
		add(c.name, 'restarts', c.restarts);
		add(c.name, 'net_rx_rate', rate(p?.netRx, c.netRx, seconds));
		add(c.name, 'net_tx_rate', rate(p?.netTx, c.netTx, seconds));
		add(c.name, 'block_read_rate', rate(p?.blkRead, c.blkRead, seconds));
		add(c.name, 'block_write_rate', rate(p?.blkWrite, c.blkWrite, seconds));
	}
	return rows;
}
