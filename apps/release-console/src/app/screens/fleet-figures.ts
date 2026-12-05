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

/** The last full minute against the hour's average: "▲ 12% vs last hour". */
export function versusHour(values: number[]): { text: string; up: boolean } | null {
	if (values.length < 2) return null;
	const last = values[values.length - 1] as number;
	const before = values.slice(0, -1);
	const mean = before.reduce((a, b) => a + b, 0) / before.length;
	if (mean <= 0) return null;
	const change = Math.round(((last - mean) / mean) * 100);
	return { text: `${change >= 0 ? '▲' : '▼'} ${Math.abs(change)}% vs last hour`, up: change >= 0 };
}

/** Requests a second, p95 and the error share, from the edge's per-minute series. */
export function requestFigures(view: RequestsView | null | undefined): FleetFigure[] {
	const series = view?.series ?? [];
	const requests = series.map((m) => m[3] / 60);
	const p95 = series.map((m) => m[1] ?? 0);
	const errors = series.map((m) => m[2] * 100);
	const last = <T>(xs: T[]) => xs[xs.length - 1];
	const rate = versusHour(requests);
	const latency = versusHour(p95);
	const err = last(errors) ?? 0;
	return [
		{
			label: 'Requests / s',
			value: series.length ? (last(requests) as number).toFixed(1) : '—',
			unit: '',
			sub: rate?.text ?? 'no requests read yet',
			tone: 'c',
			subTone: rate ? (rate.up ? 'g' : 'a') : 'm',
			line: requests,
		},
		{
			label: 'p95 response',
			value: series.length ? String(Math.round(last(p95) as number)) : '—',
			unit: series.length ? 'ms' : '',
			sub: latency?.text ?? 'no requests read yet',
			tone: 'v',
			subTone: latency ? (latency.up ? 'a' : 'g') : 'm',
			line: p95,
		},
		{
			label: 'Errors',
			value: series.length ? err.toFixed(2) : '—',
			unit: series.length ? '%' : '',
			sub: 'budget 1%',
			tone: err > 1 ? 'r' : err > 0.5 ? 'a' : 'g',
			subTone: 'm',
			line: errors,
		},
	];
}

/** Containers up, and how many are unhealthy or stopped. */
export function containerFigure(docker: DockerSnapshot | null | undefined): FleetFigure {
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

/** The honeycomb's colour for a container: CPU share, or memory against its limit. */
export function containerLoad(
	stat: { cpuPercent: number | null; memoryBytes: number | null; memoryLimitBytes: number | null },
	mode: 'cpu' | 'memory',
	cpus: number | null,
): number {
	if (mode === 'cpu') return Math.min(100, Math.round((stat.cpuPercent ?? 0) / Math.max(1, cpus ?? 1)));
	return pct(stat.memoryBytes, stat.memoryLimitBytes);
}

/** "This Mac" as a server card: RAM and disk shares, and its words. */
export function macCard(mac: MacSnapshot | null | undefined): { ram: number; disk: number; cpu: number; sub: string } {
	const ram = mac ? pct(mac.memory.used, mac.memory.total) : 0;
	const disk = mac?.disk ? pct(mac.disk.used, mac.disk.total) : 0;
	const cpu = Math.round(mac?.cpu?.used ?? 0);
	return { ram, disk, cpu, sub: `RAM ${ram}% · disk ${disk}% · CPU ${cpu}%` };
}

/**
 * Heartbeat bars for the last hour, 40 slices, oldest first: red where a red alert was open, amber where
 * another was, green where the console was checking and nothing was open, faint where it was not running
 * (no reading in that slice), so no bar claims a check that never happened.
 */
export function alertBeats(
	alerts: Alert[],
	readings: number[],
	now: number,
	only?: (a: Alert) => boolean,
): ('ok' | 'slow' | 'failed' | 'none')[] {
	const slices = 40;
	const step = (60 * 60 * 1000) / slices;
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
export function orbSvg(up: number, total: number, warnings: number): string {
	const outer = 2 * Math.PI * 66;
	const inner = 2 * Math.PI * 48;
	const share = (n: number) => (total > 0 ? Math.max(0, Math.min(1, n / total)) : 0);
	const words = warnings ? `${warnings} warning${warnings === 1 ? '' : 's'}` : 'all healthy';
	return `<svg viewBox="0 0 160 160" width="150" height="150"><defs><linearGradient id="orbg" x1="0" x2="1"><stop offset="0" stop-color="#5ed6ff"/><stop offset="1" stop-color="#9b7bff"/></linearGradient></defs><circle cx="80" cy="80" r="66" fill="none" stroke="rgba(94,214,255,.12)" stroke-width="12"/><circle cx="80" cy="80" r="66" fill="none" stroke="url(#orbg)" stroke-width="12" stroke-linecap="round" stroke-dasharray="${(outer * share(up)).toFixed(0)} ${outer.toFixed(0)}" transform="rotate(-90 80 80)" style="filter:drop-shadow(0 0 8px #5ed6ff)"/><circle cx="80" cy="80" r="48" fill="none" stroke="rgba(255,181,71,.15)" stroke-width="8"/><circle cx="80" cy="80" r="48" fill="none" stroke="#ffb547" stroke-width="8" stroke-linecap="round" stroke-dasharray="${(inner * share(warnings)).toFixed(0)} ${inner.toFixed(0)}" transform="rotate(-90 80 80)"/><g class="xorb"><circle cx="80" cy="14" r="3" fill="#ff4fd8"/></g><text x="80" y="78" text-anchor="middle" font-family="Chakra Petch, sans-serif" font-size="30" font-weight="600" fill="#e2f6ff">${up}/${total}</text><text x="80" y="98" text-anchor="middle" font-family="IBM Plex Mono, monospace" font-size="10" fill="${warnings ? '#ffb547' : '#86a7bb'}">${words}</text></svg>`;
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
