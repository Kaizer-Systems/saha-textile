import {
	indiaClock,
	indiaDay,
	indiaDayStart,
	indiaWords,
	type AgentsView,
	type LayoutDataPart,
	type Series,
} from '@saha-textile/release-console-contracts';

/**
 * What Run › Layout learns from the servers' agents (Servers Anywhere brief D1): each server's CPU, memory and free
 * disk now, the data parts it runs and their versions, last week's memory peaks by part (the checks' `peaksMb`), and
 * last week's quietest hour (brief A6: "suggesting the quietest hour from last week's traffic"). Nothing here is
 * read until an agent sends; a server without one has no figures.
 */

/** Each Compose service's part (scripts/deploy/layout/parts.mjs PARTS[part].services). */
export const SERVICE_PARTS: Record<string, string> = {
	storefront: 'shop',
	admin: 'admin',
	api: 'api',
	worker: 'worker',
	mongo: 'mongo',
	redis: 'redis',
	meilisearch: 'search',
	portal: 'portal',
	console: 'console',
	edge: 'edge',
};
const DATA: readonly string[] = ['mongo', 'redis', 'search'];
/** Each data part's Compose volumes (docker/production/parts/<part>.yaml). */
export const VOLUME_PARTS: Record<string, string> = {
	mongo_data: 'mongo',
	mongo_configdb: 'mongo',
	redis_data: 'redis',
	meili_data: 'search',
};
const GB = 1024 ** 3;
/** An agent that sent within this long answers (the console calls one silent after two minutes). */
const ANSWERS_MS = 120_000;

export interface AgentFacts {
	cpu: number | null;
	ram: number | null;
	diskFreeGb: number | null;
	reachable: boolean | null;
	running: { part: LayoutDataPart; version: string }[];
	/** Container names on this server, by part. */
	containers: Record<string, string[]>;
	/** Each data part's volumes on this server, in GB (its agent's Docker volume sizes), where measured. */
	dataGb: Record<string, number>;
	/** Whether a part's containers answer: running, and not reported unhealthy (shop and api: the shop and checkout). */
	up: Record<string, boolean>;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** `mongo:9.0.4` → `mongo 9.0.4`; `getmeili/meilisearch:v1.16.0` → `meilisearch v1.16.0`; `redis:8.8.4-alpine` → `redis 8.8.4`. */
export function versionWords(image: string): string {
	const bare = image.replace(/@.*$/, '');
	const colon = bare.lastIndexOf(':');
	const name = colon < 0 ? bare : bare.slice(0, colon);
	const version = colon < 0 ? '' : bare.slice(colon + 1).replace(/-(alpine|slim|bookworm|jammy|noble)[\w.-]*$/, '');
	const short = name.slice(name.lastIndexOf('/') + 1);
	return version ? `${short} ${version}` : short;
}

/** One server's figures from its agent's latest frame, or none. */
export function agentFacts(view: AgentsView, server: string, now = Date.now()): AgentFacts | null {
	const agent = view.agents.find((a) => a.server === server);
	const frame = agent?.frame;
	if (!agent || !frame) return null;
	const h = frame.host;
	const running: AgentFacts['running'] = [];
	const containers: Record<string, string[]> = {};
	const up: Record<string, boolean> = {};
	for (const c of frame.containers) {
		const part = SERVICE_PARTS[c.service];
		if (!part) continue;
		(containers[part] ??= []).push(c.name);
		up[part] = (up[part] ?? false) || (c.state === 'running' && c.health !== 'unhealthy');
		if (DATA.includes(part) && c.state === 'running' && !running.some((r) => r.part === part))
			running.push({ part: part as LayoutDataPart, version: versionWords(c.image) });
	}
	return {
		cpu: h.cpu === null ? null : Math.round(h.cpu),
		ram: h.memUsed === null || !h.memTotal ? null : Math.round((h.memUsed / h.memTotal) * 100),
		diskFreeGb: h.diskTotal === null || h.diskUsed === null ? null : round1((h.diskTotal - h.diskUsed) / GB),
		reachable: !agent.silent && !!agent.lastAt && now - Date.parse(agent.lastAt) < ANSWERS_MS ? true : null,
		running,
		containers,
		dataGb: volumeGb(frame.volumes ?? []),
		up,
	};
}

/** The data parts' sizes from a server's Docker volumes, in GB to two places; unmeasured volumes add nothing. */
export function volumeGb(volumes: { compose: string; bytes: number | null }[]): Record<string, number> {
	const bytes: Record<string, number> = {};
	for (const v of volumes) {
		const part = VOLUME_PARTS[v.compose];
		if (part && v.bytes !== null) bytes[part] = (bytes[part] ?? 0) + v.bytes;
	}
	return Object.fromEntries(Object.entries(bytes).map(([part, b]) => [part, Math.round((b / GB) * 100) / 100]));
}

/** The highest value of a set of lines, or null when none has a point. */
export function peak(lines: Series[]): number | null {
	const values = lines.flatMap((s) => s.points.map((p) => p[1]));
	return values.length ? Math.max(...values) : null;
}

const HOUR_MS = 3_600_000;
/** The hour of India's week a moment is in: 0 is Sunday's first. */
const slotOf = (at: number): number => new Date(indiaDay(at)).getUTCDay() * 24 + Number(indiaClock(at).slice(0, 2));

/**
 * Last week's quietest hour, from the edge's traffic in 5-minute points: the weekday and hour with the least
 * traffic, and when it next comes (at least an hour from now). Hours are India's, where the shop's visitors sleep.
 */
export function quietestHour(points: [number, number][], now = Date.now()): { label: string; at: string } | null {
	const sums = new Map<number, { sum: number; n: number }>();
	for (const [ts, value] of points) {
		const slot = slotOf(ts);
		const s = sums.get(slot) ?? { sum: 0, n: 0 };
		s.sum += value;
		s.n += 1;
		sums.set(slot, s);
	}
	let best: { slot: number; mean: number } | null = null;
	// In the week's order, so a tie goes to the earlier hour.
	for (const [slot, s] of [...sums].sort((a, b) => a[0] - b[0])) {
		const mean = s.sum / s.n;
		if (!best || mean < best.mean) best = { slot, mean };
	}
	if (!best) return null;
	// The start of this hour in India, then hour by hour to the slot.
	let next = Date.parse(indiaDayStart(indiaDay(now))) + Number(indiaClock(now).slice(0, 2)) * HOUR_MS;
	while (slotOf(next) !== best.slot || next < now + HOUR_MS) next += HOUR_MS;
	return { label: `${indiaWords(next, { weekday: 'short' })} ${indiaClock(next)}`, at: new Date(next).toISOString() };
}
