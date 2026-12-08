/**
 * Each container's figures from the kernel's own counters (cgroup v2), read through the host's cgroup tree,
 * mounted read-only at CGROUP_ROOT (AGENT-PROTOCOL.md "Container figures"): its CPU time, its memory without
 * the page cache it could give back (as Docker counts it), its limit, its disk bytes, and the bytes of its
 * own network namespace. When these files cannot be read, Docker's one-shot stats call stands in (agent.ts).
 */
import { CONTAINER_SKIPS, network } from './proc.js';

import type { ContainerFigures } from './docker.js';

/** A container's CPU time (µs) and when it was read (ms), kept between frames for its CPU share. */
export type CpuUsage = [usageUsec: number, atMs: number];

/** One container's reading: its cgroup's folder, its CPU time, and every other figure as the frame carries it. */
export interface CgroupReading {
	/** The folder the files were read in (its `cgroup.procs` lists the container's processes). */
	dir: string;
	usage: CpuUsage;
	figures: Omit<ContainerFigures, 'cpu'>;
}

/** Where one container's files are: the host's cgroup tree and /proc, the container and its main process. */
export interface CgroupPlace {
	cgroupRoot: string;
	hostProc: string;
	id: string;
	pid: number;
}

/** A file holding one whole number (`memory.current`, `memory.max`) → that number; `max`, anything else or no file → null. */
export function wholeNumber(text: string | null): number | null {
	const t = (text ?? '').trim();
	return /^\d+$/.test(t) ? Number(t) : null;
}

/** One `key value` line of a flat keyed file (`cpu.stat`, `memory.stat`) → its value; null when it is not there. */
export function keyed(text: string | null, key: string): number | null {
	const m = new RegExp(`^${key} (\\d+)$`, 'm').exec(text ?? '');
	return m ? Number(m[1]) : null;
}

/** `io.stat` (one line per device, `rbytes=… wbytes=…`) → bytes read and written over every device. */
export function ioBytes(text: string): { read: number; write: number } {
	const sum = (key: string) =>
		[...text.matchAll(new RegExp(`\\b${key}=(\\d+)`, 'g'))].reduce((total, m) => total + Number(m[1]), 0);
	return { read: sum('rbytes'), write: sum('wbytes') };
}

/**
 * `/proc/<pid>/cgroup` → the process's cgroup v2 path (the line `0::<path>`). With Compose's `cgroup: host`
 * the path is the host's own; seen from a namespace of its own it climbs out (`..`), and is no use then.
 */
export function cgroupPathOf(text: string): string | null {
	const path = /^0::(\/.*)$/m.exec(text)?.[1];
	return path && path !== '/' && !path.includes('..') ? path : null;
}

/** Where a container's cgroup is: its process's own path, else systemd's place for it, then cgroupfs's. */
export function cgroupDirs(own: string | null, id: string): string[] {
	return own ? [own] : [`/system.slice/docker-${id}.scope`, `/docker/${id}`];
}

/** One container's cgroup files, read now; null when they cannot be read (no CPU time or no memory figure). */
export async function readCgroup(
	read: (path: string) => Promise<string>,
	place: CgroupPlace,
	now: () => number,
): Promise<CgroupReading | null> {
	const text = (path: string) => read(path).catch(() => null);
	const { cgroupRoot, hostProc, id, pid } = place;
	for (const dir of cgroupDirs(cgroupPathOf((await text(`${hostProc}/${pid}/cgroup`)) ?? ''), id)) {
		const at = `${cgroupRoot}${dir}`;
		const [cpu, current] = await Promise.all([text(`${at}/cpu.stat`), text(`${at}/memory.current`)]);
		const usage = keyed(cpu, 'usage_usec');
		const mem = wholeNumber(current);
		if (usage === null || mem === null) continue;
		const atMs = now();
		const [max, stat, io, dev] = await Promise.all([
			text(`${at}/memory.max`),
			text(`${at}/memory.stat`),
			text(`${at}/io.stat`),
			text(`${hostProc}/${pid}/net/dev`),
		]);
		const disk = io === null ? null : ioBytes(io);
		const net = dev === null ? null : network(dev, CONTAINER_SKIPS);
		return {
			dir: at,
			usage: [usage, atMs],
			figures: {
				mem: Math.max(0, mem - (keyed(stat, 'inactive_file') ?? 0)),
				memLimit: wholeNumber(max),
				netRx: net?.rx ?? null,
				netTx: net?.tx ?? null,
				blkRead: disk?.read ?? null,
				blkWrite: disk?.write ?? null,
			},
		};
	}
	return null;
}

/**
 * CPU in percent of one core between two readings (Δ CPU time µs / Δ wall µs × 100, one decimal); none on the
 * first reading, when no time passed, or when the counter went back (the container started again).
 */
export function cpuShare([usage, at]: CpuUsage, before: CpuUsage | undefined): number | null {
	if (!before || at <= before[1] || usage < before[0]) return null;
	return Math.round(((usage - before[0]) / ((at - before[1]) * 1000)) * 1000) / 10;
}
