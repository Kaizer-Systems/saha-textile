import { arr, num, rec, str } from '../vendors/http.js';

/** One GET to DigitalOcean's API (soft: a refusal or a missing product answers null). */
export type DoRead = (path: string, key: string) => Promise<Record<string, unknown> | null>;

/** Each series' points (time, value) by its labels, from a monitoring answer. */
function series(
	body: Record<string, unknown> | null,
): { labels: Record<string, unknown>; points: [number, number][] }[] {
	return arr(rec(body?.['data'])['result']).map((r) => ({
		labels: rec(rec(r)['metric']),
		points: arr(rec(r)['values']).map((p) => [num(arr(p)[0]), Number(arr(p)[1])] as [number, number]),
	}));
}

const LOOK_BACK_S = 600;

/**
 * A droplet's CPU and memory now from DigitalOcean's own monitoring (its metrics agent), in percent, with three GETs
 * over the last 10 minutes: CPU busy between its last two readings (DigitalOcean reports seconds per CPU mode), and
 * memory used as total less available at the last reading. Null where DigitalOcean has nothing (no metrics agent yet).
 */
export async function dropletNow(
	read: DoRead,
	key: string,
	id: number,
	now: number,
): Promise<{ cpu: number | null; ram: number | null }> {
	const end = Math.floor(now / 1000);
	const q = `host_id=${id}&start=${end - LOOK_BACK_S}&end=${end}`;
	const [cpu, available, total] = await Promise.all([
		read(`/monitoring/metrics/droplet/cpu?${q}`, key),
		read(`/monitoring/metrics/droplet/memory_available?${q}`, key),
		read(`/monitoring/metrics/droplet/memory_total?${q}`, key),
	]);
	const busy = new Map<number, number>();
	const idle = new Map<number, number>();
	for (const s of series(cpu))
		for (const [t, v] of s.points) {
			busy.set(t, (busy.get(t) ?? 0) + v);
			if (str(s.labels['mode']) === 'idle') idle.set(t, (idle.get(t) ?? 0) + v);
		}
	const times = [...busy.keys()].sort((a, b) => a - b).slice(-2);
	let cpuNow: number | null = null;
	if (times.length === 2) {
		const [t0, t1] = times as [number, number];
		const all = (busy.get(t1) as number) - (busy.get(t0) as number);
		const rest = (idle.get(t1) ?? 0) - (idle.get(t0) ?? 0);
		if (all > 0) cpuNow = Math.round(Math.max(0, Math.min(100, (1 - rest / all) * 100)));
	}
	const free = series(available)[0]?.points.at(-1)?.[1];
	const size = series(total)[0]?.points.at(-1)?.[1];
	const ram = free !== undefined && size ? Math.round(Math.max(0, Math.min(100, 100 - (free / size) * 100))) : null;
	return { cpu: cpuNow, ram };
}
