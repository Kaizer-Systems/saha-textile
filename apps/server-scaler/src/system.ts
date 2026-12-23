import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** CPU time counters from /proc/stat's first line, in clock ticks. */
export interface CpuSample {
	busy: number;
	total: number;
}

/** /proc/stat's `cpu` line: busy is everything but idle and iowait. Null when the text has none. */
export function cpuSample(stat: string): CpuSample | null {
	const line = /^cpu\s+(.+)$/m.exec(stat);
	if (!line) return null;
	const values = (line[1] as string).trim().split(/\s+/).map(Number);
	const total = values.slice(0, 8).reduce((sum, value) => sum + value, 0);
	const idle = (values[3] ?? 0) + (values[4] ?? 0);
	return { busy: total - idle, total };
}

/** The share of time busy between two samples, in %; null when no time passed. */
export function cpuPctBetween(before: CpuSample, after: CpuSample): number | null {
	const total = after.total - before.total;
	return total > 0 ? Math.round((1000 * (after.busy - before.busy)) / total) / 10 : null;
}

/** /proc/pressure/cpu's `some avg10`: the share of the last 10 s tasks waited for a core, in %. */
export function cpuPressure(text: string): number | null {
	const value = /^some .*avg10=([\d.]+)/m.exec(text);
	return value ? Number(value[1]) : null;
}

/** /proc/meminfo's MemAvailable, in MB. */
export function memAvailableMb(text: string): number | null {
	const value = /^MemAvailable:\s+(\d+) kB$/m.exec(text);
	return value ? Math.round(Number(value[1]) / 1024) : null;
}

/** A cgroup's cpu.stat `usage_usec`. */
export function cgroupUsageUsec(text: string): number | null {
	const value = /^usage_usec (\d+)$/m.exec(text);
	return value ? Number(value[1]) : null;
}

/** Reads the host's figures from its read-only mounts; any file it cannot read is null. */
export class SystemReader {
	constructor(
		private readonly proc: string,
		private readonly cgroup: string,
		private readonly read: (path: string) => Promise<string> = (path) => readFile(path, 'utf8'),
	) {}

	private async text(path: string): Promise<string | null> {
		try {
			return await this.read(path);
		} catch {
			return null;
		}
	}

	async cpu(): Promise<CpuSample | null> {
		const text = await this.text(join(this.proc, 'stat'));
		return text === null ? null : cpuSample(text);
	}

	async pressure(): Promise<number | null> {
		const text = await this.text(join(this.proc, 'pressure', 'cpu'));
		return text === null ? null : cpuPressure(text);
	}

	async memAvailableMb(): Promise<number | null> {
		const text = await this.text(join(this.proc, 'meminfo'));
		return text === null ? null : memAvailableMb(text);
	}

	/** A copy's CPU used so far, in µs, from its cgroup folder. */
	async copyUsageUsec(cgroup: string): Promise<number | null> {
		const text = await this.text(join(this.cgroup, cgroup, 'cpu.stat'));
		return text === null ? null : cgroupUsageUsec(text);
	}
}
