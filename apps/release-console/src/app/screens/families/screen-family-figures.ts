import { markAt, thin } from '../fleet-figures';

import type { AreaMark } from '../../kit/area';
import type { Beat } from '../../kit/beats';
import type { HexGroup } from '../../kit/hex';
import type {
	BackupEvent,
	DatabaseRings,
	GhcrImages,
	JobLogFigures,
	OpsJobsView,
	OpsSwitchesView,
	Outdated,
	Overview,
	OverviewEnvironment,
	ReleaseFlags,
} from '@saha-textile/release-console-contracts';

/**
 * The figures of the remaining screen families' pieces (round of 7 December 2026, part G: G-01 to G-11 but G-06),
 * worked out from what the console API read. Nothing here is drawn that was not measured: a figure nothing read is "—"
 * and its beats are the kit's grey.
 */

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const percent = (v: number | null) => (v === null ? '—' : `${v}%`);
/** A time of day on this device's clock, to the second. */
export const clock = (iso: string): string =>
	new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
/** A time of day on this device's clock, to the minute ("read 05:44"). */
export const hhmm = (iso: string): string =>
	new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
/** A time of day in India time (India keeps no summer time): `01:12`, or `01:12:17` with its seconds. */
const india = (ms: number, seconds = false) => new Date(ms + 330 * 60_000).toISOString().slice(11, seconds ? 19 : 16);

/* ===== G-01 Overview ===== */

export interface OverviewFigure {
	label: string;
	value: string;
	tone: string;
	sub: string;
	beats: Beat[] | null;
}

/** The five figures beside the orb: requests, p95 and errors from the servers' edges; containers; open alerts. */
export function overviewFigures(o: Overview): OverviewFigure[] {
	const r = o.requests;
	const agent = 'comes with the server agent';
	const edges = 'servers’ edges · last 5 min';
	return [
		{
			label: 'Requests / s',
			value: r.perSecond === null ? '—' : r.perSecond.toFixed(1),
			tone: r.perSecond === null ? 'tm' : 'tc',
			sub: r.perSecond === null ? agent : edges,
			beats: null,
		},
		{
			label: 'p95 response',
			value: r.p95 === null ? '—' : `${r.p95} ms`,
			tone: r.p95 === null ? 'tm' : 'tv',
			// The agents send a p95 a minute: the figure is the slowest of the five.
			sub: r.p95 === null ? agent : 'the slowest minute’s p95 · last 5 min',
			beats: null,
		},
		{
			label: 'Errors',
			value: r.errorShare === null ? '—' : `${(r.errorShare * 100).toFixed(2)}%`,
			tone: r.errorShare === null ? 'tm' : r.errorShare > 0.01 ? 'tr' : 'tg',
			sub: r.errorShare === null ? agent : 'budget 1%',
			beats: null,
		},
		{
			label: 'Containers',
			value: String(o.containers.up),
			tone: 'tc',
			sub: `/ ${o.containers.total} up · ${o.containers.where}`,
			beats: o.containers.beats.slice(-40),
		},
		{
			label: 'Open alerts',
			value: String(o.alerts.open),
			tone: `t${o.alerts.tone}`,
			sub: o.alerts.line,
			beats: o.alerts.beats.slice(-40),
		},
	];
}

export interface EnvironmentCard {
	name: string;
	label: string;
	pill: { text: string; cls: string };
	/** The memory ring's fill, and "—" in its middle where nothing measured the memory. */
	ram: number;
	ringText: string | null;
	ringTone: string;
	who: string;
	dot: string | null;
	sub: string;
	beats: Beat[];
}

/** An environment's card: its pill, the memory ring, who answers, its line and its 60 checks. */
export function environmentCard(e: OverviewEnvironment): EnvironmentCard {
	const figures = `RAM ${percent(e.ram)} · CPU ${percent(e.cpu)} · disk ${percent(e.disk)}`;
	const where = e.domain ? ` · ${e.domain}` : '';
	const base = {
		name: e.name,
		label: e.label,
		ram: e.ram ?? 0,
		ringText: e.ram === null ? '—' : null,
		who: e.who,
		beats: e.beats,
	};
	if (e.state === 'live')
		return {
			...base,
			pill: { text: 'LIVE', cls: 'xlive' },
			ringTone: 'c',
			dot: 'xdot',
			sub: e.shop === null ? `${figures}${where}` : `${figures} · Shop API ${e.shop}`,
		};
	if (e.state === 'silent')
		return {
			...base,
			pill: { text: 'SILENT', cls: 'tr xpill' },
			ringTone: 'm',
			dot: 'r xdot',
			sub: `${e.silentSince ? `Silent since ${clock(e.silentSince)}` : 'Silent'}${where}`,
		};
	if (e.state === 'down')
		return {
			...base,
			pill: { text: 'NOT ANSWERING', cls: 'tr xpill' },
			ringTone: 'm',
			dot: 'r xdot',
			sub: `the Mac helper is not answering · Shop API ${e.shop ?? 'not running'}`,
		};
	return {
		...base,
		pill: { text: 'NO SERVER', cls: 'tm xpill' },
		ringTone: 'm',
		dot: null,
		sub: `${e.domain ? `${e.domain} · ` : ''}its agent comes with its server`,
	};
}

/** The phone's line under the orb: this Mac's machine and the open alerts. */
export const orbLine = (o: Overview): string =>
	`this Mac · RAM ${percent(o.mac.ram)} · CPU ${percent(o.mac.cpu)} · ${plural(o.alerts.open, 'open alert')}`;

/* ===== G-02 Job logs ===== */

const CONCLUSION: Record<string, [string, string]> = {
	failure: ['failed', 'r'],
	success: ['passed', 'g'],
	cancelled: ['cancelled', 'm'],
	timed_out: ['timed out', 'r'],
};

/** The card's chips, its minutes under the histogram, and the error lines with their step and time (India time). */
export function jobLogView(f: JobLogFigures) {
	const [word, tone] = CONCLUSION[f.conclusion] ?? [f.conclusion.replace(/_/g, ' '), 'c'];
	const first = f.bins[0];
	const last = f.bins.at(-1);
	const middle = f.bins[Math.floor((f.bins.length - 1) / 2)];
	return {
		run: { t: `#${f.run} · ${word}`, tone },
		lines: { t: `${f.lines} lines${first && last ? ` · ${india(first.t)}–${india(last.t)}` : ''}`, tone: 'm' },
		bins: f.bins.map((b) => ({ lines: b.lines, errors: b.errors })),
		times: first && last && middle ? [india(first.t), india(middle.t), india(last.t)] : [],
		errors: f.errors.map((e) => ({ step: e.step, at: india(Date.parse(e.at), true), text: e.text })),
	};
}

/* ===== G-03 Dependencies ===== */

const DISTANCE: [Outdated['packages'][number]['behind'], string, number][] = [
	['major', 'a major behind', 95],
	['minor', 'a minor behind', 82],
	['patch', 'a patch behind', 42],
];

/** The honeycomb by distance, the twelve first of each, and how many of each. */
export function dependencyHoneycomb(o: Outdated): { groups: HexGroup[]; counts: Record<string, number> } {
	const counts: Record<string, number> = { major: 0, minor: 0, patch: 0 };
	for (const p of o.packages) counts[p.behind] = (counts[p.behind] as number) + 1;
	const groups = DISTANCE.flatMap(([kind, name, value]) => {
		const cells = o.packages
			.filter((p) => p.behind === kind)
			.slice(0, 12)
			.map((p) => ({
				label: p.name.replace(/^@[^/]+\//, '').slice(0, 7),
				value,
				title: `${p.name} ${p.current} → ${p.latest}`,
			}));
		return cells.length ? [{ name, cells }] : [];
	});
	return { groups, counts };
}

/** "7 Dec 05:44", on this device's clock. */
export const readOn = (iso: string): string => {
	const d = new Date(iso);
	return `${d.getDate()} ${d.toLocaleString('en-GB', { month: 'short' })} ${d.toTimeString().slice(0, 5)}`;
};

/* ===== G-04 Images ===== */

/** An image's size in its ring: megabytes, or gigabytes with a tenth from 1 GB. */
const ringSize = (bytes: number) =>
	bytes >= 1e9
		? { text: (bytes / 1e9).toFixed(1), label: 'GB' }
		: { text: String(Math.round(bytes / 1e6)), label: 'MB' };

/**
 * Each image's card: its size in the ring's middle, the ring's fill its share of the largest image's; an image GHCR
 * gave no size for has the kit's empty ring.
 */
export function imageCards(g: GhcrImages) {
	const largest = Math.max(0, ...g.images.map((i) => i.bytes ?? 0));
	const tag = (i: GhcrImages['images'][number]) =>
		`${i.tag ?? 'untagged'} · ${i.digest ? `${i.digest.slice(0, 11)}…` : 'no version'}`;
	return g.images.map((i) => {
		const base = { name: i.name, tag: tag(i), url: i.url };
		if (i.bytes === null)
			return {
				...base,
				ring: { pct: 0, text: '—', label: 'MB', tone: 'm' },
				size: 'size — · GHCR gave no size for it',
			};
		return {
			...base,
			ring: { pct: largest ? (i.bytes / largest) * 100 : 0, tone: 'c', ...ringSize(i.bytes) },
			size: `${Math.round(i.bytes / 1e6)} MB · the ring compares it with the largest image`,
		};
	});
}

/* ===== G-05 APM ===== */

/** A chart's violet flags: each release inside its span, at its nearest point, with its changes on hover. */
export function releaseMarks(flags: ReleaseFlags['flags'], times: number[]): AreaMark[] {
	return flags.flatMap((r) => {
		const at = markAt(times, Date.parse(r.at));
		return at === null ? [] : [{ at, label: r.name, title: `${r.name} · ${r.changes}` }];
	});
}

/**
 * A day of p95s drawn as at most 96 points, each the average of its stretch's minutes that had requests: a minute
 * without one has no p95 and is left out, and a stretch without any is no point at all (never 0 ms).
 */
export function p95Line(series: [number, number | null, number, number][]) {
	const per = Math.max(1, series.length / 96);
	const points: { value: number; time: number }[] = [];
	for (let i = 0; i < series.length / per; i++) {
		const part = series.slice(Math.floor(i * per), Math.floor((i + 1) * per));
		const measured = part.flatMap((m) => (m[1] === null ? [] : [m[1]]));
		if (!measured.length) continue;
		points.push({
			value: measured.reduce((a, b) => a + b, 0) / measured.length,
			time: part.reduce((a, m) => a + m[0], 0) / part.length,
		});
	}
	return { values: points.map((p) => p.value), times: points.map((p) => p.time) };
}

/** A day of minutes drawn as 96 points, with each point's time (for the flags). */
export function dayLine(
	series: [number, number | null, number, number][],
	pick: (m: [number, number | null, number, number]) => number,
) {
	return {
		values: thin(series.map(pick), 96),
		times: thin(
			series.map((m) => m[0]),
			96,
		),
	};
}

/* ===== G-07 Health ===== */

const HEALTH_NAMES: Record<string, string> = {
	'health:docker': 'Docker',
	'health:shop-dev': 'Shop API · pnpm dev',
	'health:shop-stack': 'Shop API · stack',
};
/** A Health check's row name, as the screen's tiles name the part. */
export const healthName = (id: string): string =>
	HEALTH_NAMES[id] ?? id.replace(/^health:/, '').replace(/^saha-textile-/, '');

/* ===== G-08 Database ===== */

/** The three rings: open connections against all it can take, the cache's hits, the replica set's healthy members. */
export function databaseCards(d: DatabaseRings) {
	const all = d.open !== null && d.free !== null ? d.open + d.free : null;
	const primary = d.members?.find((m) => m.state === 'PRIMARY') ?? null;
	const up = d.upSeconds ? `up ${Math.round(d.upSeconds / 3600)} h` : null;
	return {
		chip: primary ? 'PRIMARY' : (d.members?.[0]?.state ?? null),
		connections: {
			pct: all ? ((d.open as number) / all) * 100 : 0,
			text: d.open === null ? '—' : String(d.open),
			name: d.open === null ? '— open' : `${d.open} open`,
			sub: `${d.free === null ? '—' : d.free.toLocaleString('en-GB')} free · ${d.where === 'this Mac' ? 'this Mac’s' : `${d.where}’s`} MongoDB${d.version ? ` ${d.version}` : ''}`,
		},
		cache: {
			pct: d.cacheHit ?? 0,
			text: d.cacheHit === null ? '—' : null,
			tone: d.cacheHit === null ? 'm' : d.cacheHit >= 90 ? 'g' : 'a',
			name: d.cacheHit === null ? 'cache hit —' : `cache hit ${d.cacheHit}%`,
			sub:
				d.cacheHit === null
					? 'the server’s report gives no cache figure yet'
					: 'pages found in the cache since MongoDB started',
		},
		members: membersRing(d.members, up),
	};
}

/** The replica set's ring: healthy members of all; none read, or none listed, is the kit's empty ring. */
function membersRing(members: DatabaseRings['members'], up: string | null) {
	if (!members?.length)
		return {
			pct: 0,
			text: '—',
			tone: 'm',
			name: 'replica set —',
			sub:
				members === null
					? [up, 'the server’s report gives no replica set yet'].filter(Boolean).join(' · ')
					: 'the report lists no replica set members',
		};
	const healthy = members.filter((m) => m.healthy).length;
	const primary = members.find((m) => m.state === 'PRIMARY');
	return {
		pct: (healthy / members.length) * 100,
		text: null,
		tone: healthy === members.length ? 'g' : 'a',
		name: `${healthy} of ${members.length} healthy`,
		sub: [primary ? `${primary.name} PRIMARY` : 'no primary', up].filter(Boolean).join(' · '),
	};
}

/* ===== G-10 Data ===== */

/** The last seven nights as beats (oldest first) and their lines (newest first), on this device's clock. */
export function backupNights(events: BackupEvent[]) {
	const seven = events.slice(0, 7);
	const day = (iso: string) => {
		const d = new Date(iso);
		return `${d.getDate()} ${d.toLocaleString('en-GB', { month: 'short' })} · ${d.toTimeString().slice(0, 5)}`;
	};
	return {
		beats: [
			...Array.from({ length: 7 - seven.length }, () => 'none' as const),
			...[...seven].reverse().map((e): Beat => (e.ok ? 'ok' : 'failed')),
		],
		lines: seven.slice(0, 4).map((e) => ({
			when: day(e.at),
			ok: e.ok,
			text: e.ok ? 'backup done' : `backup failed${e.reason ? ` · ${e.reason}` : ''}`,
		})),
	};
}

/** Each queue as a ring (done of all it holds) with a bar (waiting, full at 20). */
export function queueRings(v: OpsJobsView) {
	return v.queues.map((q) => {
		const all = q.completed + q.waiting + q.failed;
		return {
			name: q.queue.replace(/^saha-textile-/, ''),
			pct: all ? (q.completed / all) * 100 : 0,
			// A queue that keeps nothing has no share done: the kit's empty ring.
			text: all ? null : '—',
			tone: !all ? 'm' : q.failed ? 'a' : 'g',
			sub: `${q.completed} done · ${q.waiting} waiting · ${q.failed} failed · kept now`,
			bar: Math.min(100, (q.waiting / 20) * 100),
			barTone: q.waiting > 10 ? 'a' : '',
		};
	});
}

/* ===== G-11 Switches ===== */

const KINDS: [string, string, string][] = [
	['transactional', 'Transactional messages', 'OTPs, order updates'],
	['marketing', 'Marketing messages', 'newsletter and offers'],
];
const CHANNELS: [string, string][] = [
	['sms', 'SMS'],
	['email', 'email'],
	['whatsapp', 'WhatsApp'],
];

/**
 * A switch per kind of message, on while any of its channels sends, and the channels in its line (as drawn: "SMS and
 * email" when all send). SMS and email always count; WhatsApp only once a switch was saved for it (it is on hold). A
 * channel never saved follows its default, on.
 */
export function messageSwitches(v: OpsSwitchesView) {
	const join = (xs: string[]) => xs.join(' and ');
	return KINDS.map(([category, name, what]) => {
		const states = CHANNELS.flatMap(([channel, label]) => {
			const saved = v.switches.find((s) => s.channel === channel && s.category === category);
			return channel === 'whatsapp' && !saved ? [] : [{ label, on: saved ? saved.enabled : true }];
		});
		const on = states.filter((s) => s.on).map((s) => s.label);
		const off = states.filter((s) => !s.on).map((s) => s.label);
		const line = !off.length ? join(on) : !on.length ? `${join(off)} off` : `${join(on)} on · ${join(off)} off`;
		return { key: category, name, on: on.length > 0, sub: `${what} · ${line}` };
	});
}

/* ===== G-09 Run › Logs and traffic ===== */

export interface TrafficRow {
	name: string;
	rx: number | null;
	tx: number | null;
}

/** Where the map's pieces sit: the desktop picture's (900 wide), or the phone's narrower one (380 wide, Q5 A). */
const MAP = {
	desk: { width: 900, top: 20, pitch: 52, box: 34, hostX: 150, from: 200, bend: 300, boxX: 420, boxW: 440, min: 390 },
	phone: { width: 380, top: 12, pitch: 46, box: 38, hostX: 40, from: 66, bend: 104, boxX: 150, boxW: 222, min: 220 },
};

/**
 * The live map of one machine's containers (G-09): the machine at the left, a box a container at the right with what
 * it received and sent since it started, and a dotted line to each, the thicker the more it moved (on a log scale
 * from 1 to 3.2), violet to the data parts (MongoDB, Redis, Meilisearch), cyan to the rest. Busiest first. On the
 * phone the boxes are narrower, the name without the stack's prefix over its figures.
 */
export function trafficMap(rows: TrafficRow[], size: (bytes: number | null) => string, phone = false) {
	const g = phone ? MAP.phone : MAP.desk;
	const moved = (r: TrafficRow) => (r.rx ?? 0) + (r.tx ?? 0);
	const sorted = [...rows].sort((a, b) => moved(b) - moved(a) || a.name.localeCompare(b.name));
	const logs = sorted.map((r) => Math.log(Math.max(1, moved(r))));
	const top = Math.max(0, ...logs);
	const low = Math.min(top, ...logs);
	const mid = g.box / 2;
	const height = Math.max(g.min, sorted.length * g.pitch + 2 * g.top);
	const hostY = Math.round(g.top + mid + ((Math.max(1, sorted.length) - 1) * g.pitch) / 2);
	return {
		width: g.width,
		height,
		hostX: g.hostX,
		hostY,
		boxX: g.boxX,
		boxW: g.boxW,
		boxH: g.box,
		phone,
		boxes: sorted.map((r, i) => {
			const y = g.top + i * g.pitch;
			const w = top > low ? 1 + (2.2 * ((logs[i] as number) - low)) / (top - low) : 1.6;
			return {
				name: phone ? r.name.replace(/^saha-textile-/, '') : r.name,
				key: r.name,
				y,
				text: `in ${size(r.rx)} · out ${size(r.tx)}`,
				width: Math.round(w * 10) / 10,
				slow: w < 1.4,
				colour: /mongo|redis|meili/.test(r.name) ? '#9b7bff' : '#5ed6ff',
				d: `M${g.from},${hostY} C${g.bend},${hostY} ${g.bend},${y + mid} ${g.boxX},${y + mid}`,
			};
		}),
	};
}
