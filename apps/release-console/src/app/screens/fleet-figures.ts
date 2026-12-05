import type { Alert, DockerSnapshot, MacSnapshot, RequestsView } from '@saha-textile/release-console-contracts';

/**
 * The figures of Fleet Command (Servers Anywhere brief D2.1, phone P1) for the environment on this
 * computer, worked out from what the console already reads every 5 seconds: the edge's request log,
 * Docker and the Mac. Servers join once their agent sends the same figures (C2).
 */

/** One of the five figure tiles: its number, the line under it and its tone. */
export interface FleetFigure {
	label: string;
	value: string;
	unit: string;
	sub: string;
	tone: 'c' | 'g' | 'a' | 'r' | 'v' | 'm';
	subTone: 'c' | 'g' | 'a' | 'r' | 'v' | 'm';
	/** The last hour, a value a minute (requests, p95 or error share); heartbeat bars when `beats`. */
	line: number[];
	beats?: boolean;
}

/** A share in whole percent; an unread figure (null) counts as nothing. */
const pct = (part: number | null, whole: number | null) =>
	whole && whole > 0 ? Math.round(((part ?? 0) / whole) * 100) : 0;

/** Fleet's time ranges (D2.1's 15m · 1h · 24h · 7d): their minutes and how the comparison names them. */
export const RANGES = [
	{ key: '15m', minutes: 15, span: '15 min' },
	{ key: '1h', minutes: 60, span: 'hour' },
	{ key: '24h', minutes: 1440, span: '24 h' },
	{ key: '7d', minutes: 10080, span: '7 days' },
] as const;
export type RangeKey = (typeof RANGES)[number]['key'];

/** A long line thinned to at most `n` values for drawing, each the average of its stretch. */
export function thin(values: number[], n = 120): number[] {
	if (values.length <= n) return values;
	const per = values.length / n;
	return Array.from({ length: n }, (_, i) => {
		const part = values.slice(Math.floor(i * per), Math.floor((i + 1) * per));
		return part.reduce((a, b) => a + b, 0) / part.length;
	});
}

/** The last full minute against the range's average: "▲ 12% vs last hour". */
export function versusHour(values: number[], span = 'hour'): { text: string; up: boolean } | null {
	if (values.length < 2) return null;
	const last = values[values.length - 1] as number;
	const before = values.slice(0, -1);
	const mean = before.reduce((a, b) => a + b, 0) / before.length;
	if (mean <= 0) return null;
	const change = Math.round(((last - mean) / mean) * 100);
	return { text: `${change >= 0 ? '▲' : '▼'} ${Math.abs(change)}% vs last ${span}`, up: change >= 0 };
}

/** Requests a second, p95 and the error share, from the edge's per-minute series. */
export function requestFigures(view: RequestsView | null | undefined, span = 'hour'): FleetFigure[] {
	const series = view?.series ?? [];
	const requests = series.map((m) => m[3] / 60);
	const p95 = series.map((m) => m[1] ?? 0);
	const errors = series.map((m) => m[2] * 100);
	const last = <T>(xs: T[]) => xs[xs.length - 1];
	const rate = versusHour(requests, span);
	const latency = versusHour(p95, span);
	const err = last(errors) ?? 0;
	return [
		{
			label: 'Requests / s',
			value: series.length ? (last(requests) as number).toFixed(1) : '—',
			unit: '',
			sub: rate?.text ?? 'no requests read yet',
			tone: 'c',
			subTone: rate ? (rate.up ? 'g' : 'a') : 'm',
			line: thin(requests),
		},
		{
			label: 'p95 response',
			value: series.length ? String(Math.round(last(p95) as number)) : '—',
			unit: series.length ? 'ms' : '',
			sub: latency?.text ?? 'no requests read yet',
			tone: 'v',
			subTone: latency ? (latency.up ? 'a' : 'g') : 'm',
			line: thin(p95),
		},
		{
			label: 'Errors',
			value: series.length ? err.toFixed(2) : '—',
			unit: series.length ? '%' : '',
			sub: 'budget 1%',
			tone: err > 1 ? 'r' : err > 0.5 ? 'a' : 'g',
			subTone: 'm',
			line: thin(errors),
		},
	];
}

/** Containers up, and how many are unhealthy or stopped. */
export function containerFigure(docker: DockerSnapshot | null | undefined): FleetFigure {
	// Containers that could not be read are not "all healthy".
	if (docker && !docker.reachable)
		return {
			label: 'Containers',
			value: '—',
			unit: '',
			sub: 'not answering',
			tone: 'm',
			subTone: 'm',
			line: [],
			beats: true,
		};
	const all = docker?.containers ?? [];
	const up = all.filter((c) => c.state === 'running').length;
	const warn = all.filter((c) => c.state !== 'running' || /unhealthy/i.test(c.status)).length;
	return {
		label: 'Containers',
		value: String(up),
		unit: `/ ${all.length} up`,
		sub: warn ? `${warn} warning${warn === 1 ? '' : 's'}` : 'all healthy',
		tone: warn ? 'a' : 'c',
		subTone: warn ? 'a' : 'g',
		line: [],
		beats: true,
	};
}

/** Open alerts, naming the first. */
export function alertFigure(firing: Alert[]): FleetFigure {
	const first = firing[0];
	return {
		label: 'Open alerts',
		value: String(firing.length),
		unit: '',
		sub: first ? first.title : 'nothing open',
		tone: firing.some((a) => a.level === 'red') ? 'r' : firing.length ? 'a' : 'g',
		subTone: first ? (first.level === 'red' ? 'r' : 'a') : 'g',
		line: [],
		beats: true,
	};
}

/** What the honeycomb's colour means: CPU, memory, or whether Docker restarted the container. */
export type HexMode = 'cpu' | 'memory' | 'restarts';
/**
 * The honeycomb's colour for a container: CPU share, memory against its limit, or (as D2's map draws
 * restarts) hot when Docker restarted it and cool when it never did.
 */
export function containerLoad(
	stat: { cpuPercent: number | null; memoryBytes: number | null; memoryLimitBytes: number | null },
	mode: HexMode,
	cpus: number | null,
	restarts = 0,
): number {
	if (mode === 'restarts') return restarts > 0 ? 95 : 4;
	if (mode === 'cpu') return Math.min(100, Math.round((stat.cpuPercent ?? 0) / Math.max(1, cpus ?? 1)));
	return pct(stat.memoryBytes, stat.memoryLimitBytes);
}

/** One container's cell on the honeycomb: its figures, its colour in the chosen view and its hover words. */
export interface FleetCell {
	name: string;
	label: string;
	cpu: number;
	ram: number;
	restarts: number;
	hot: boolean;
	value: number;
	title: string;
}
/** Every container Docker measures, as honeycomb cells coloured by the chosen view (D2.1, P2). */
export function hexCells(docker: DockerSnapshot, mode: HexMode): FleetCell[] {
	return docker.stats.map((stat) => {
		// A container with no limit of its own can use the whole machine's memory: its share is of that.
		const s = { ...stat, memoryLimitBytes: stat.memoryLimitBytes ?? docker.memoryTotal ?? null };
		const restarts = docker.containers.find((c) => c.name === s.name)?.restarts ?? 0;
		const cpu = containerLoad(s, 'cpu', docker.cpus);
		const ram = containerLoad(s, 'memory', docker.cpus);
		return {
			name: s.name,
			label: hexLabel(s.name),
			cpu,
			ram,
			restarts,
			hot: ram >= 85,
			value: containerLoad(s, mode, docker.cpus, restarts),
			title: `${s.name} · CPU ${cpu}% · memory ${ram}% · restarts ${restarts}`,
		};
	});
}

/** "This Mac" as a server card: RAM and disk shares, and its words. */
export function macCard(mac: MacSnapshot | null | undefined): {
	ram: number;
	disk: number;
	cpu: number;
	sub: string;
	trouble: string | null;
} {
	const ram = mac ? pct(mac.memory.used, mac.memory.total) : 0;
	const disk = mac?.disk ? pct(mac.disk.used, mac.disk.total) : 0;
	const cpu = Math.round(mac?.cpu?.used ?? 0);
	return { ram, disk, cpu, sub: `RAM ${ram}% · disk ${disk}% · CPU ${cpu}%`, trouble: null };
}

/**
 * Heartbeat bars, oldest first (40 slices of the last hour unless told otherwise): red where a red alert
 * was open, amber where another was, green where the console was checking and nothing was open, faint
 * where it was not running (no reading in that slice), so no bar claims a check that never happened.
 */
export function alertBeats(
	alerts: Alert[],
	readings: number[],
	now: number,
	only?: (a: Alert) => boolean,
	slices = 40,
	spanMs = 60 * 60 * 1000,
): ('ok' | 'slow' | 'failed' | 'none')[] {
	const step = spanMs / slices;
	const start = now - slices * step;
	const mine = only ? alerts.filter(only) : alerts;
	return Array.from({ length: slices }, (_, i) => {
		const from = start + i * step;
		const to = from + step;
		if (!readings.some((t) => t >= from && t < to)) return 'none';
		const open = mine.filter(
			(a) => Date.parse(a.firedAt) < to && (a.resolvedAt === null || Date.parse(a.resolvedAt) > from),
		);
		return open.some((a) => a.level === 'red') ? 'failed' : open.length ? 'slow' : 'ok';
	});
}

/**
 * The phone's health orb (P1): containers up as the outer gradient arc, warnings as the inner amber
 * arc, "13/14" and the warnings under it.
 */
export function orbSvg(up: number, total: number, warnings: number, unread = false): string {
	const outer = 2 * Math.PI * 66;
	const inner = 2 * Math.PI * 48;
	const share = (n: number) => (total > 0 ? Math.max(0, Math.min(1, n / total)) : 0);
	// Containers that could not be read are not "all healthy".
	const words = unread
		? 'not answering'
		: warnings
			? `${warnings} warning${warnings === 1 ? '' : 's'}`
			: 'all healthy';
	const count = unread ? '—' : `${up}/${total}`;
	return `<svg viewBox="0 0 160 160" width="150" height="150"><defs><linearGradient id="orbg" x1="0" x2="1"><stop offset="0" stop-color="#5ed6ff"/><stop offset="1" stop-color="#9b7bff"/></linearGradient></defs><circle cx="80" cy="80" r="66" fill="none" stroke="rgba(94,214,255,.12)" stroke-width="12"/><circle cx="80" cy="80" r="66" fill="none" stroke="url(#orbg)" stroke-width="12" stroke-linecap="round" stroke-dasharray="${(outer * share(up)).toFixed(0)} ${outer.toFixed(0)}" transform="rotate(-90 80 80)" style="filter:drop-shadow(0 0 8px #5ed6ff)"/><circle cx="80" cy="80" r="48" fill="none" stroke="rgba(255,181,71,.15)" stroke-width="8"/><circle cx="80" cy="80" r="48" fill="none" stroke="#ffb547" stroke-width="8" stroke-linecap="round" stroke-dasharray="${(inner * share(warnings)).toFixed(0)} ${inner.toFixed(0)}" transform="rotate(-90 80 80)"/><g class="xorb"><circle cx="80" cy="14" r="3" fill="#ff4fd8"/></g><text x="80" y="78" text-anchor="middle" font-family="Chakra Petch, sans-serif" font-size="30" font-weight="600" fill="#e2f6ff">${count}</text><text x="80" y="98" text-anchor="middle" font-family="IBM Plex Mono, monospace" font-size="10" fill="${warnings ? '#ffb547' : '#86a7bb'}">${words}</text></svg>`;
}

/** A container's name on its hexagon: the service after the stack's prefix, short enough to fit. */
export function hexLabel(name: string): string {
	const short = name.replace(/^saha-textile-/, '');
	if (short.length <= 8) return short;
	const parts = short.split('-');
	const last = parts.pop() as string;
	// A numbered copy keeps its service name: "api-1", not "1".
	return (/^\d+$/.test(last) ? `${parts.pop() as string}-${last}` : last).slice(0, 8);
}

/** One line of the Events feed: when, its dot's tone and what happened. */
export interface FleetEvent {
	at: string;
	tone: 'r' | 'a' | 'g' | 'c' | 'v';
	text: string;
}
/** Alerts raised and ended, and local runs, newest first (D2.1's Events). */
export function fleetEvents(
	alerts: Alert[],
	jobs: { label: string; status: string; startedAt: string; finishedAt: string | null }[],
	limit = 6,
): FleetEvent[] {
	const out: FleetEvent[] = [];
	for (const a of alerts) {
		out.push({ at: a.firedAt, tone: a.level === 'red' ? 'r' : 'a', text: `${a.title} · alert raised` });
		if (a.resolvedAt) out.push({ at: a.resolvedAt, tone: 'g', text: `${a.title} · ended` });
	}
	for (const j of jobs) {
		const tone = j.status === 'failed' ? 'r' : j.status === 'running' ? 'c' : j.status === 'passed' ? 'v' : 'a';
		out.push({ at: j.finishedAt ?? j.startedAt, tone, text: `${j.label} · ${j.status}` });
	}
	return out.sort((x, y) => y.at.localeCompare(x.at)).slice(0, limit);
}
