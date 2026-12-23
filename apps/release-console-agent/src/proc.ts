/**
 * The machine's own figures, read from the host's /proc (mounted read-only into the agent) and the
 * disk the containers live on: per-core CPU, memory, network, load and uptime.
 */

const lines = (text: string) => text.split('\n').filter((l) => l.trim());

/** `/proc/stat`'s per-core lines → `[busy, total]` ticks per core, in core order. */
export function coreTicks(text: string): [number, number][] {
	return lines(text)
		.filter((l) => /^cpu\d+\s/.test(l))
		.map((l) => {
			const n = l.trim().split(/\s+/).slice(1, 9).map(Number);
			const total = n.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
			const idle = (n[3] ?? 0) + (n[4] ?? 0);
			return [total - idle, total];
		});
}

/** Each core's busy share between two readings, in percent (0 when it did not move). */
export function coreShares(before: [number, number][], after: [number, number][]): number[] {
	return after.map(([busy, total], i) => {
		const [b0, t0] = before[i] ?? [busy, total];
		const dt = total - t0;
		return dt > 0 ? Math.round(Math.max(0, Math.min(100, ((busy - b0) / dt) * 100))) : 0;
	});
}

/** `/proc/meminfo` → total and used bytes (used = total − available). */
export function memory(text: string): { total: number | null; used: number | null } {
	const kb = (key: string) => {
		const m = new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(text);
		return m ? Number(m[1]) * 1024 : null;
	};
	const total = kb('MemTotal');
	const available = kb('MemAvailable');
	return { total, used: total !== null && available !== null ? total - available : null };
}

/** The machine's own traffic leaves out the loopback and Docker's bridges (their bytes also cross a real one). */
export const HOST_SKIPS = /^(lo$|docker|br-|veth)/;
/** A container's traffic is every interface of its own network namespace but the loopback. */
export const CONTAINER_SKIPS = /^lo$/;

/** `/proc/net/dev` (or a process's `net/dev`) → bytes in and out over every interface `skip` does not match. */
export function network(text: string, skip: RegExp = HOST_SKIPS): { rx: number; tx: number } {
	let rx = 0;
	let tx = 0;
	for (const l of lines(text).slice(2)) {
		const colon = l.indexOf(':');
		if (colon < 0) continue;
		const iface = l.slice(0, colon).trim();
		if (skip.test(iface)) continue;
		const n = l
			.slice(colon + 1)
			.trim()
			.split(/\s+/)
			.map(Number);
		rx += n[0] as number;
		tx += n[8] ?? 0;
	}
	return { rx, tx };
}

/** `/proc/loadavg` → the last minute's load. */
export function load1(text: string): number | null {
	const v = Number.parseFloat(text.trim().split(/\s+/)[0] as string);
	return Number.isFinite(v) ? v : null;
}

/** `/proc/uptime` → whole seconds since the machine started. */
export function uptime(text: string): number | null {
	const v = Number.parseFloat(text.trim().split(/\s+/)[0] as string);
	return Number.isFinite(v) ? Math.round(v) : null;
}

/** The whole machine's busy share from the per-core shares. */
export function cpuOf(cores: number[]): number | null {
	return cores.length ? Math.round(cores.reduce((a, b) => a + b, 0) / cores.length) : null;
}
