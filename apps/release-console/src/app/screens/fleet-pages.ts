import type { AreaSeries } from '../kit/area';
import type { DonutPart } from '../kit/donut';
import type {
	DockerDisk,
	DockerSnapshot,
	MacSnapshot,
	Series,
	TracesList,
} from '@saha-textile/release-console-contracts';

/**
 * The figures of Fleet's Server, Container and Live map pages (Servers Anywhere brief D2.2–D2.4,
 * phone P2–P5) for the environment on this computer, worked out from what the console reads: Docker,
 * the Mac, the console's own history, the edge's request log and, when tracing is on, the traces.
 */

const PREFIX = /^saha-textile-/;
const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

/** A container's name without the stack's prefix: what its pages call it ("api", "release-console"). */
export function serviceName(name: string): string {
	return name.replace(PREFIX, '');
}

/** The layout's groups (brief A): front ends, the API and worker, the data parts, and the tools. */
export type Part = 'web' | 'app' | 'data' | 'tools';
export const PART_ORDER: Part[] = ['web', 'app', 'data', 'tools'];
/** Which group a container belongs to, by its service name. */
export function partOf(name: string): Part {
	const s = serviceName(name);
	if (/release-console|portal/.test(s)) return 'tools';
	if (/(^|-)(edge|nginx|storefront|shop|admin)(-|$)/.test(s)) return 'web';
	if (/(^|-)(api|worker)(-\d+)?$|(^|-)(api|worker)-/.test(s)) return 'app';
	if (/mongo|redis|meili|search/.test(s)) return 'data';
	return 'tools';
}
/** Containers in the layout's order (front ends, API, data, tools), then by name: "like a Compose stack". */
export function byPart<T extends { name: string }>(rows: T[]): T[] {
	return [...rows].sort(
		(a, b) =>
			PART_ORDER.indexOf(partOf(a.name)) - PART_ORDER.indexOf(partOf(b.name)) || a.name.localeCompare(b.name),
	);
}

/** Bytes as Docker prints them, in its binary units: "412 MB", "1.4 GB". */
export function size(bytes: number | null | undefined): string {
	if (bytes === null || bytes === undefined) return '—';
	if (bytes >= GIB) return `${(bytes / GIB).toFixed(1)} GB`;
	return `${Math.round(bytes / MIB).toLocaleString('en-IN')} MB`;
}
/** Bytes in whole binary megabytes, for a big figure ("1,402"). */
export function megabytes(bytes: number | null | undefined): string {
	return bytes === null || bytes === undefined ? '—' : Math.round(bytes / MIB).toLocaleString('en-IN');
}
/** Bytes in binary gigabytes, one decimal under 10 ("9.3", "80"). */
export function gigabytes(bytes: number): string {
	const g = bytes / GIB;
	return g < 10 ? g.toFixed(1) : String(Math.round(g));
}
/** Bytes a second as megabytes a second, as D2 writes them ("2.1", "0.01"). */
export function perSecond(bytes: number | null | undefined): string {
	if (bytes === null || bytes === undefined) return '—';
	const m = bytes / MIB;
	return m >= 10 ? m.toFixed(0) : m >= 0.1 ? m.toFixed(1) : m.toFixed(2);
}
/** A share in whole percent; 0 when the whole is unknown. */
export function share(part: number | null | undefined, whole: number | null | undefined): number {
	return part && whole ? Math.round((part / whole) * 100) : 0;
}

/** How long since a moment, as D2's tables write it: "53 min", "5 h", "12 d". */
export function upFor(iso: string | null | undefined, now: number): string {
	if (!iso) return '—';
	const min = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
	if (min < 60) return `${min} min`;
	const h = Math.round(min / 60);
	return h < 48 ? `${h} h` : `${Math.round(h / 24)} d`;
}
/** A moment's local time, to the second ("10:02:14"). */
export function clockSeconds(iso: string): string {
	return new Date(iso).toTimeString().slice(0, 8);
}

/** A history line's values, or nothing when it was not read. */
export function valuesOf(lines: Series[] | undefined, source: string, name: string): number[] {
	return lines?.find((l) => l.source === source && l.name === name)?.points.map((p) => p[1]) ?? [];
}

const STACK_TONES = ['#5ed6ff', '#9b7bff', '#ff4fd8'];
const OTHERS = '#86a7bb';
/**
 * D2.3's "Memory by container": the three biggest containers stacked as shares of the machine's memory,
 * then every other one together, over the same moments (the newest points every line has).
 */
export function memoryStack(lines: Series[], total: number | null): { series: AreaSeries[]; names: string[] } {
	const mem = lines.filter((l) => l.name === 'mem' && l.points.length);
	if (!mem.length || !total) return { series: [], names: [] };
	const n = Math.min(...mem.map((l) => l.points.length));
	const tail = mem
		.map((l) => ({
			name: l.source.replace(/^container:/, ''),
			values: l.points.slice(-n).map((p) => (p[1] / total) * 100),
		}))
		.sort((a, b) => (b.values.at(-1) as number) - (a.values.at(-1) as number));
	const top = tail.slice(0, 3);
	const rest = tail.slice(3);
	const series: AreaSeries[] = top.map((t, i) => ({ colour: STACK_TONES[i] as string, values: t.values }));
	if (rest.length)
		series.push({
			colour: OTHERS,
			values: Array.from({ length: n }, (_, i) => rest.reduce((a, r) => a + (r.values[i] as number), 0)),
		});
	return { series, names: [...top.map((t) => serviceName(t.name)), ...(rest.length ? ['others'] : [])] };
}

/** D2.3's "what fills it": Docker's images, volumes and build cache, the rest, and what is free. */
export function diskParts(
	mac: MacSnapshot | null | undefined,
	disk: DockerDisk | null | undefined,
): { parts: DonutPart[]; centre: string; under: string; line: string; used: number } | null {
	const d = mac?.disk;
	if (!d || !d.total) return null;
	const images = disk?.images ?? 0;
	const volumes = disk?.volumes ?? 0;
	const cache = disk?.buildCache ?? 0;
	const other = Math.max(0, d.used - images - volumes - cache);
	const pct = (b: number) => (b / d.total) * 100;
	const used = share(d.used, d.total);
	return {
		parts: [
			{ label: 'Images', pct: pct(images), tone: 'c' },
			{ label: 'Volumes', pct: pct(volumes), tone: 'v' },
			{ label: 'Build cache', pct: pct(cache), tone: 'p' },
			{ label: 'Other', pct: pct(other), tone: 'g' },
			{ label: 'Free', pct: pct(d.free), tone: 'm' },
		],
		centre: `${used}%`,
		under: `of ${gigabytes(d.total)} GB`,
		line: `${gigabytes(d.used)} of ${gigabytes(d.total)} GB · images ${gigabytes(images)} GB · volumes ${gigabytes(volumes)} GB`,
		used,
	};
}

/* ----- the Live map (D2.2) ----- */

export type MapMode = 'traffic' | 'latency' | 'errors';
const COLOUR: Record<Part, string> = { web: '#5ed6ff', app: '#9b7bff', data: '#ff4fd8', tools: '#5dffa8' };
const BOX: Record<Part, { stroke: string; fill: string; node: string; ink: string }> = {
	web: { stroke: 'rgba(94,214,255,.35)', fill: 'rgba(94,214,255,.03)', node: '#0b2233', ink: '#86a7bb' },
	app: { stroke: 'rgba(94,214,255,.35)', fill: 'rgba(94,214,255,.03)', node: '#0b2233', ink: '#86a7bb' },
	data: { stroke: 'rgba(155,123,255,.45)', fill: 'rgba(155,123,255,.04)', node: '#170f2e', ink: '#9b7bff' },
	tools: { stroke: 'rgba(93,255,168,.35)', fill: 'rgba(93,255,168,.03)', node: '#0b2233', ink: '#86a7bb' },
};
const AMBER = '#ffb547';
const NODE_W = 150;
const NODE_H = 34;
const BOX_W = 190;
const COL_W = 220;
const ROW = 60;

/**
 * A container's name in its box on the map: short enough to sit beside its figure (14 characters),
 * keeping its last parts ("audit-mongo" for saha-textile-fy2526-audit-mongo).
 */
export function mapLabel(name: string): string {
	const parts = serviceName(name).split('-');
	while (parts.length > 1 && parts.join('-').length > 14) parts.shift();
	return parts.join('-').slice(0, 14);
}

/** A tracing service's name for a container ("API" for saha-textile-api), as the traces name them. */
export function tracedAs(name: string): string | null {
	const s = serviceName(name);
	if (partOf(name) === 'tools') return null;
	if (/storefront|shop/.test(s)) return 'shop';
	if (/worker/.test(s)) return 'worker';
	if (/(^|-)api(-\d+)?$/.test(s)) return 'API';
	if (/mongo/.test(s)) return 'MongoDB';
	if (/redis/.test(s)) return 'Redis';
	if (/meili|search/.test(s)) return 'search';
	return null;
}

export interface MapNode {
	name: string;
	label: string;
	part: Part;
	x: number;
	y: number;
	fill: string;
	stroke: string;
	ink: string;
	right: string;
	rightInk: string;
}
export interface MapPath {
	key: string;
	d: string;
	colour: string;
	width: number;
	slow: boolean;
	label: string;
	lx: number;
	ly: number;
	/** Labels before a box end there; labels after a box start there. */
	anchor: 'start' | 'end';
}
export interface LiveMap {
	width: number;
	height: number;
	boxes: {
		part: Part;
		x: number;
		width: number;
		height: number;
		stroke: string;
		fill: string;
		label: string;
		ink: string;
	}[];
	nodes: MapNode[];
	paths: MapPath[];
	/** Where the visitors' circle sits, and the words on its line into the edge. */
	entry: { y: number; label: string };
}
/** What the map knows of the edge's visitors: requests a second, p95 and the error share, last minute. */
export interface EdgeNow {
	perSecond: number;
	p95: number | null;
	errors: number;
}
/** The edge's last minute from its request log's per-minute series, or nothing while it has none. */
export function edgeNow(series: [number, number | null, number, number][] | undefined): EdgeNow | null {
	const m = series?.at(-1);
	return m ? { perSecond: m[3] / 60, p95: m[1] === null ? null : Math.round(m[1]), errors: m[2] * 100 } : null;
}

/**
 * D2.2's live map, drawn from what is true now: every running container in its group's box, a line for
 * each open connection between two of them, and the visitors' line into the edge. The mode picks the
 * words: open connections and CPU, the traces' time per call, or the edge's errors.
 */
export function liveMap(
	docker: DockerSnapshot | null | undefined,
	links: { from: string; to: string; connections: number }[],
	mode: MapMode,
	edge: EdgeNow | null,
	traced: TracesList['edges'],
	where = 'THIS MAC',
): LiveMap {
	const running = byPart((docker?.containers ?? []).filter((c) => c.state === 'running'));
	const parts = PART_ORDER.filter((p) => running.some((c) => partOf(c.name) === p));
	const rows = Math.max(1, ...parts.map((p) => running.filter((c) => partOf(c.name) === p).length));
	const boxH = rows * ROW + 40;
	const stat = new Map((docker?.stats ?? []).map((s) => [s.name, s]));
	const hot = (name: string) => share(stat.get(name)?.memoryBytes, stat.get(name)?.memoryLimitBytes) >= 85;
	const nodes: MapNode[] = [];
	const boxes = parts.map((part, col) => {
		const x = 150 + col * COL_W;
		const inside = running.filter((c) => partOf(c.name) === part);
		const hotOne = inside.find((c) => hot(c.name));
		inside.forEach((c, i) => {
			const s = stat.get(c.name);
			const ram = share(s?.memoryBytes, s?.memoryLimitBytes);
			const isHot = hot(c.name);
			const into = traced.filter((e) => e.to === tracedAs(c.name));
			const ms = into.length ? Math.round(into.reduce((a, e) => a + e.ms, 0) / into.length) : null;
			const isEdge = /edge|nginx/.test(c.name);
			const right =
				mode === 'traffic'
					? isHot
						? `RAM ${ram}%`
						: `${Math.round(s?.cpuPercent ?? 0)}% CPU`
					: mode === 'latency'
						? isEdge && edge?.p95 !== null && edge
							? `● ${edge.p95} ms`
							: ms !== null
								? `${ms} ms`
								: ''
						: isEdge && edge
							? `${edge.errors.toFixed(2)}%`
							: '';
			nodes.push({
				name: c.name,
				label: mapLabel(c.name),
				part,
				x: x + 20,
				y: 80 + i * ROW,
				fill: isHot ? '#2a1d08' : BOX[part].node,
				stroke: isHot ? AMBER : part === 'data' ? '#9b7bff' : '#5ed6ff',
				ink: isHot ? AMBER : '#e2f6ff',
				right,
				rightInk: isHot ? AMBER : isEdge && mode === 'latency' ? '#5dffa8' : '#86a7bb',
			});
		});
		const hotRam = hotOne ? share(stat.get(hotOne.name)?.memoryBytes, stat.get(hotOne.name)?.memoryLimitBytes) : 0;
		return {
			part,
			x,
			width: BOX_W,
			height: boxH,
			stroke: hotOne ? 'rgba(255,181,71,.5)' : BOX[part].stroke,
			fill: hotOne ? 'rgba(255,181,71,.03)' : BOX[part].fill,
			label: `${part.toUpperCase()} · ${where}${hotOne ? ` · RAM ${hotRam}%` : ''}`,
			ink: hotOne ? AMBER : BOX[part].ink,
		};
	});
	const at = new Map(nodes.map((n) => [n.name, n]));
	const cy = (n: MapNode) => n.y + NODE_H / 2;
	const paths: MapPath[] = [];
	for (const l of links) {
		const a = at.get(l.from);
		const b = at.get(l.to);
		if (!a || !b) continue;
		let d: string;
		let lx: number;
		let anchor: MapPath['anchor'] = 'start';
		if (a.x === b.x) {
			// Inside one box: out of the right side and back, as D2.2's edge → shop lines.
			const x = a.x + NODE_W;
			d = `M${x},${cy(a)} C${x + 20},${cy(a)} ${x + 10},${cy(b)} ${x},${cy(b)}`;
			lx = x + 24;
		} else if (a.x < b.x) {
			const x1 = a.x + NODE_W;
			const mid = (x1 + b.x) / 2;
			d = `M${x1},${cy(a)} C${mid},${cy(a)} ${mid},${cy(b)} ${b.x},${cy(b)}`;
			lx = b.x - 6;
			anchor = 'end';
		} else {
			const x2 = b.x + NODE_W;
			const mid = (a.x + x2) / 2;
			d = `M${a.x},${cy(a)} C${mid},${cy(a)} ${mid},${cy(b)} ${x2},${cy(b)}`;
			lx = x2 + 6;
		}
		const fromWorker = /worker/.test(l.from);
		const edgeMs = traced.find((e) => e.from === tracedAs(l.from) && e.to === tracedAs(l.to))?.ms ?? null;
		paths.push({
			key: `${l.from}>${l.to}`,
			d,
			colour: fromWorker ? AMBER : COLOUR[b.part],
			width: Math.min(2.4, 1.4 + l.connections * 0.2),
			slow: fromWorker,
			label:
				mode === 'traffic'
					? `${l.connections} open`
					: mode === 'latency' && edgeMs !== null
						? `${Math.round(edgeMs)} ms`
						: '',
			lx,
			ly: cy(b) - 8,
			anchor,
		});
	}
	const height = boxH + 80;
	const front = nodes.find((n) => /edge|nginx/.test(n.name)) ?? nodes.find((n) => n.part === 'web');
	const entryLabel = !edge
		? ''
		: mode === 'traffic'
			? `${edge.perSecond.toFixed(edge.perSecond < 10 ? 1 : 0)} req/s`
			: mode === 'latency'
				? edge.p95 === null
					? ''
					: `p95 ${edge.p95} ms`
				: `${edge.errors.toFixed(2)}% errors`;
	if (front)
		paths.unshift({
			key: 'visitors',
			d: `M82,${height / 2} C120,${height / 2} 130,${cy(front)} ${front.x},${cy(front)}`,
			colour: '#5ed6ff',
			width: 2.4,
			slow: false,
			label: entryLabel,
			lx: 104,
			ly: (height / 2 + cy(front)) / 2 - 8,
			anchor: 'start',
		});
	return {
		// Never narrower than D2.2's own drawing, so words keep its size.
		width: Math.max(150 + parts.length * COL_W, 760),
		height,
		boxes,
		nodes,
		paths,
		entry: { y: height / 2, label: entryLabel },
	};
}
