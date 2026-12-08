import type { Beat } from '../../kit/beats';
import type { HexGroup } from '../../kit/hex';
import type {
	Droplet,
	DropletFigure,
	EdgeHour,
	PipelineJob,
	PipelineRun,
	PipelinesView,
} from '@saha-textile/release-console-contracts';

/**
 * The figures of the screen families' live pictures (Servers Anywhere brief R2, desktop frames 9 to 11), worked out
 * from what the console API read: nothing here is drawn that was not measured.
 */

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const DAY = 86_400_000;

/* ===== DigitalOcean › Droplets ===== */

/** What colours the honeycomb: CPU now, memory now, or whether the server has an alert open. */
export type DropletMode = 'cpu' | 'memory' | 'alerts';
export const DROPLET_MODES: [DropletMode, string][] = [
	['cpu', 'CPU'],
	['memory', 'Memory'],
	['alerts', 'Alerts'],
];

/** "DigitalOcean · 4 droplets · 2 regions". */
export function dropletsLine(droplets: Droplet[]): string {
	const regions = new Set(droplets.map((d) => d.region)).size;
	return `DigitalOcean · ${plural(droplets.length, 'droplet')} · ${plural(regions, 'region')}`;
}

const pctText = (v: number | null) => (v === null ? '—' : `${v}%`);

/**
 * The droplets on the honeycomb, grouped by region and environment (`blr1 · production`), each cell coloured by the
 * chosen figure: a figure nothing measured yet colours the cell as nothing (and its hover says so); an alert open is
 * the hot end of the scale, none the cold end, as the picture's Alerts view draws them.
 */
export function dropletGroups(droplets: Droplet[], figures: DropletFigure[], mode: DropletMode): HexGroup[] {
	const groups = new Map<string, Droplet[]>();
	for (const d of droplets) {
		const env = figures.find((f) => f.id === d.id)?.environment ?? null;
		const name = env ? `${d.region} · ${env}` : d.region;
		groups.set(name, [...(groups.get(name) ?? []), d]);
	}
	return [...groups.entries()]
		.sort((a, b) => a[0].localeCompare(b[0]))
		.map(([name, list]) => {
			return {
				name,
				cells: list.map((d) => {
					const f = figures.find((x) => x.id === d.id);
					const cpu = f?.cpu ?? null;
					const ram = f?.ram ?? null;
					const alerts = f?.alerts ?? 0;
					// A figure nothing measured yet is no value: the cell is drawn as nothing read, not as idle.
					const value = mode === 'alerts' ? (alerts ? 95 : 4) : mode === 'cpu' ? cpu : ram;
					const from =
						f?.from === 'agent'
							? 'its agent'
							: f?.from === 'monitoring'
								? 'DigitalOcean monitoring'
								: 'not measured yet';
					return {
						label: d.name.replace(/^saha-textile-/, '').slice(0, 10),
						value,
						title: `${d.name} · CPU ${pctText(cpu)} · memory ${pctText(ram)} · alerts ${alerts} · ${from}`,
					};
				}),
			};
		});
}

/** One ring card: the droplet, its memory share and its size and age (`s-2vcpu-4gb · 12 d`). */
export interface DropletRing {
	id: number;
	name: string;
	ram: number;
	tone: 'a' | 'c';
	sub: string;
}
/** The three droplets using the most memory, as the picture's ring cards; those not measured are left out. */
export function dropletRings(droplets: Droplet[], figures: DropletFigure[], now: number): DropletRing[] {
	return droplets
		.flatMap((d) => {
			const ram = figures.find((f) => f.id === d.id)?.ram ?? null;
			if (ram === null) return [];
			const days = Math.max(0, Math.floor((now - Date.parse(d.createdAt)) / DAY));
			return [
				{
					id: d.id,
					name: d.name,
					ram,
					tone: ram >= 80 ? ('a' as const) : ('c' as const),
					sub: `${d.size} · ${days} d`,
				},
			];
		})
		.sort((a, b) => b.ram - a.ram)
		.slice(0, 3);
}

/* ===== Cloudflare › Analytics ===== */

/** A count in the picture's short form: 412 → "412", 1,300 → "1.3" k, 412,000 → "412" k, 2,100,000 → "2.1" M. */
export function shortCount(n: number): { n: string; unit: string } {
	if (n < 1000) return { n: String(n), unit: '' };
	if (n < 100_000) return { n: String(Math.round(n / 100) / 10), unit: 'k' };
	if (n < 1_000_000) return { n: String(Math.round(n / 1000)), unit: 'k' };
	return { n: String(Math.round(n / 100_000) / 10), unit: 'M' };
}

/** The hours from `count` hours ago to the last full hour, each with its reading or none (an hour with no traffic). */
export function hourSlots(hours: EdgeHour[], now: number, count: number): (EdgeHour | null)[] {
	const top = Math.floor(now / 3_600_000) * 3600;
	const at = new Map(hours.map((h) => [h.t, h]));
	return Array.from({ length: count }, (_, i) => at.get(top - (count - 1 - i) * 3600) ?? null);
}

/** The three figures over the last 24 hours: requests, the share served from cache, threats. */
export function edgeFigures(hours: EdgeHour[], now: number) {
	const day = hourSlots(hours, now, 24).filter((h): h is EdgeHour => h !== null);
	const requests = day.reduce((n, h) => n + h.requests, 0);
	const cached = day.reduce((n, h) => n + h.cached, 0);
	return {
		requests: shortCount(requests),
		cached: requests ? String(Math.round((cached / requests) * 100)) : '—',
		threats: shortCount(day.reduce((n, h) => n + h.threats, 0)),
	};
}

/** The chart's two lines over the last 48 hours (requests cyan, cached green) and its top. */
export function edgeChart(hours: EdgeHour[], now: number) {
	const slots = hourSlots(hours, now, 48);
	const requests = slots.map((h) => h?.requests ?? 0);
	return {
		requests,
		cached: slots.map((h) => h?.cached ?? 0),
		max: Math.max(1, ...requests) * 1.1,
	};
}

/**
 * The origin's heartbeat over the last 60 hours, oldest first: the share of answers Cloudflare gave as 5xx (the
 * origin failing or out of reach), red at 5% or more, amber at 1% or more, faint for an hour with no traffic.
 */
export function originBeats(hours: EdgeHour[], now: number): Beat[] {
	return hourSlots(hours, now, 60).map((h) => {
		if (!h || !h.requests) return 'none';
		const share = h.errors / h.requests;
		return share >= 0.05 ? 'failed' : share >= 0.01 ? 'slow' : 'ok';
	});
}

/* ===== GitHub › Pipelines ===== */

const minutes = (from: string, to: number) => Math.max(1, Math.round((to - Date.parse(from)) / 60_000));
const running = (status: string) => status !== 'completed';

/** A job's share of its steps finished, in percent. */
const progress = (j: PipelineJob) => (j.steps ? Math.round((j.stepsDone / j.steps) * 100) : 0);

/** The lane's line for a job: its mark (✓ passed, ◐ running or waiting, ✗ failed, – skipped), its dot and its words. */
export interface LaneEvent {
	mark: string;
	markTone: string;
	dot: string;
	pulse: boolean;
	text: string;
}
export function laneEvent(j: PipelineJob, now: number): LaneEvent {
	if (running(j.status)) {
		const started = j.status === 'in_progress';
		return {
			mark: '◐',
			markTone: started ? 'tc' : 'tm',
			dot: started ? 'xdot xpulse' : 'xdot m',
			pulse: started,
			text: started ? `${j.name} · ${progress(j)}%` : `${j.name} · waiting`,
		};
	}
	const end = j.completedAt ? Date.parse(j.completedAt) : now;
	const took = j.startedAt ? ` · ${minutes(j.startedAt, end)} min` : '';
	if (j.conclusion === 'success')
		return { mark: '✓', markTone: 'tg', dot: 'xdot', pulse: false, text: `${j.name}${took}` };
	if (j.conclusion === 'failure' || j.conclusion === 'timed_out')
		return { mark: '✗', markTone: 'tr', dot: 'xdot r', pulse: false, text: `${j.name}${took}` };
	return { mark: '–', markTone: 'tm', dot: 'xdot m', pulse: false, text: `${j.name} · ${j.conclusion ?? 'done'}` };
}

/** The lane's head: the workflow and its pull request (or branch), how long it has run, and its meter. */
export function laneHead(lane: NonNullable<PipelinesView['lane']>, now: number) {
	const r = lane.run;
	const live = lane.jobs.find((j) => j.status === 'in_progress');
	const done = lane.jobs.filter((j) => !running(j.status)).length;
	return {
		title: `${r.name} · ${r.pullRequest ? `pull request ${r.pullRequest}` : r.branch}`,
		took: `${minutes(r.startedAt, running(r.status) ? now : Date.parse(r.updatedAt))} min`,
		meter: live
			? progress(live)
			: running(r.status)
				? Math.round((done / Math.max(1, lane.jobs.length)) * 100)
				: 100,
	};
}

/** One ring card: a branch's pass rate over the latest runs, or the run going now. */
export interface PipelineRing {
	key: string;
	name: string;
	pct: number;
	tone: 'g' | 'a' | 'r' | 'c';
	label: 'PASS' | 'LIVE';
	sub: string;
}
/**
 * The ring cards: each branch's pass rate over the latest runs that passed or failed (cancelled and skipped runs do
 * not count), the default branch first, then by latest run; with a run going now its live ring takes the third place.
 */
export function pipelineRings(view: PipelinesView, now: number): PipelineRing[] {
	const branches = [...new Set(view.runs.map((r) => r.branch))].sort(
		(a, b) => Number(b === view.defaultBranch) - Number(a === view.defaultBranch),
	);
	const rings = branches.flatMap((branch): PipelineRing[] => {
		const runs = view.runs.filter((r) => r.branch === branch);
		const passed = runs.filter((r) => r.conclusion === 'success').length;
		const failed = runs.filter((r) => r.conclusion === 'failure').length;
		const total = passed + failed;
		if (!total) return [];
		const pct = Math.round((passed / total) * 100);
		return [
			{
				key: `branch:${branch}`,
				name: branch,
				pct,
				tone: pct === 100 ? 'g' : pct >= 50 ? 'a' : 'r',
				label: 'PASS',
				sub: failed ? `${failed} of ${total} failed` : `${plural(total, 'run')} · all green`,
			},
		];
	});
	const going = view.lane && running(view.lane.run.status) ? view.lane : null;
	if (!going) return rings.slice(0, 3);
	const r: PipelineRun = going.run;
	return [
		...rings.slice(0, 2),
		{
			key: `run:${r.id}`,
			name: r.pullRequest ? `#${r.pullRequest}` : r.name,
			pct: laneHead(going, now).meter,
			tone: 'c',
			label: 'LIVE',
			sub: r.status === 'in_progress' ? 'running' : r.status.replace('_', ' '),
		},
	];
}

/** How many runs are going now (started, queued or waiting). */
export const runningCount = (view: PipelinesView) => view.runs.filter((r) => running(r.status)).length;
