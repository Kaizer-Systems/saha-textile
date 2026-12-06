import { request } from 'node:http';

import type { AgentContainer, AgentVolume } from '@saha-textile/release-console-contracts';

/**
 * The agent's fixed list of read-only Docker calls (brief D1: "a fixed list of read-only Docker calls
 * built into it; no socket proxy"): the containers, one container's facts, one container's figures, and the
 * volumes' sizes (Run › Layout's data sizes, layouts brief). Anything else is refused before it reaches the socket.
 */
const ALLOWED = [
	/^\/containers\/json\?all=1$/,
	/^\/containers\/[0-9a-f]{12,64}\/json$/,
	/^\/containers\/[0-9a-f]{12,64}\/stats\?stream=false&one-shot=true$/,
	/^\/system\/df\?type=volume$/,
];

export class DockerRefused extends Error {}

/** One GET to Docker's socket, only on the fixed list; its JSON answer. */
export function dockerGet(socketPath: string, path: string, timeoutMs = 10_000): Promise<unknown> {
	if (!ALLOWED.some((re) => re.test(path))) return Promise.reject(new DockerRefused(`Not on the list: ${path}`));
	return new Promise((resolve, reject) => {
		const req = request({ socketPath, path, method: 'GET', timeout: timeoutMs }, (res) => {
			let body = '';
			res.setEncoding('utf8');
			res.on('data', (chunk: string) => (body += chunk));
			res.on('end', () => {
				// An answer from the socket always carries its status.
				const code = res.statusCode as number;
				if (code >= 400) return reject(new Error(`Docker answered ${code}`));
				try {
					resolve(JSON.parse(body));
				} catch (err) {
					reject(err as Error);
				}
			});
		});
		req.on('timeout', () => req.destroy(new Error('Docker did not answer in time')));
		req.on('error', reject);
		req.end();
	});
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** A container's CPU counters, kept between frames: Docker's one-shot figures carry no earlier reading. */
export type CpuTicks = [container: number, system: number];

/** A container's figures as the frame carries them (from its cgroup files, or Docker's one-shot stats). */
export type ContainerFigures = Pick<
	AgentContainer,
	'cpu' | 'mem' | 'memLimit' | 'netRx' | 'netTx' | 'blkRead' | 'blkWrite'
>;

/**
 * `/containers/{id}/stats` (one shot) → CPU in percent of one core since the last frame, memory without
 * the page cache Docker counts, its limit, and the network and disk byte counters.
 */
export function statsOf(
	stats: unknown,
	prev: CpuTicks | undefined,
): {
	figures: ContainerFigures;
	ticks: CpuTicks | null;
} {
	const s = obj(stats);
	const cpuStats = obj(s['cpu_stats']);
	const usage = num(obj(cpuStats['cpu_usage'])['total_usage']);
	const system = num(cpuStats['system_cpu_usage']);
	const cores = num(cpuStats['online_cpus']) ?? 1;
	const ticks: CpuTicks | null = usage !== null && system !== null ? [usage, system] : null;
	let cpu: number | null = null;
	if (ticks && prev && ticks[1] > prev[1]) cpu = ((ticks[0] - prev[0]) / (ticks[1] - prev[1])) * cores * 100;
	const mem = obj(s['memory_stats']);
	const usageMem = num(mem['usage']);
	const cache = num(obj(mem['stats'])['inactive_file']) ?? 0;
	let netRx: number | null = null;
	let netTx: number | null = null;
	for (const n of Object.values(obj(s['networks']))) {
		netRx = (netRx ?? 0) + (num(obj(n)['rx_bytes']) ?? 0);
		netTx = (netTx ?? 0) + (num(obj(n)['tx_bytes']) ?? 0);
	}
	let blkRead: number | null = null;
	let blkWrite: number | null = null;
	const io = obj(s['blkio_stats'])['io_service_bytes_recursive'];
	for (const e of Array.isArray(io) ? io : []) {
		const op = str(obj(e)['op']).toLowerCase();
		const v = num(obj(e)['value']) ?? 0;
		if (op === 'read') blkRead = (blkRead ?? 0) + v;
		if (op === 'write') blkWrite = (blkWrite ?? 0) + v;
	}
	return {
		figures: {
			cpu: cpu === null ? null : Math.round(cpu * 10) / 10,
			mem: usageMem === null ? null : Math.max(0, usageMem - cache),
			memLimit: num(mem['limit']),
			netRx,
			netTx,
			blkRead,
			blkWrite,
		},
		ticks,
	};
}

/** One container as the frame carries it: from the list, its facts and its figures. */
export function containerOf(listed: unknown, facts: unknown, figures: ContainerFigures | null): AgentContainer {
	const l = obj(listed);
	const f = obj(facts);
	const state = obj(f['State']);
	const names = l['Names'];
	const name = str(Array.isArray(names) ? names[0] : '').replace(/^\//, '');
	const started = str(state['StartedAt']);
	const labels = obj(l['Labels']);
	// A release's containers are started from its own folder (`…/releases/<release>`, docker/production/bin).
	const release = /\/releases\/([A-Za-z0-9._-]{1,120})\/?$/.exec(
		str(labels['com.docker.compose.project.working_dir']),
	);
	return {
		name,
		service: str(labels['com.docker.compose.service']) || name,
		image: str(obj(f['Config'])['Image']) || str(l['Image']),
		digest: str(f['Image']),
		state: str(state['Status']) || str(l['State']),
		health: str(obj(state['Health'])['Status']) || 'none',
		restarts: num(f['RestartCount']) ?? 0,
		startedAt: started && !started.startsWith('0001') ? started : null,
		release: release ? (release[1] as string) : null,
		oomKilled: state['OOMKilled'] === true,
		cpu: figures?.cpu ?? null,
		mem: figures?.mem ?? null,
		memLimit: figures?.memLimit ?? null,
		netRx: figures?.netRx ?? null,
		netTx: figures?.netTx ?? null,
		blkRead: figures?.blkRead ?? null,
		blkWrite: figures?.blkWrite ?? null,
	};
}

/**
 * `/system/df?type=volume` → each volume, Compose's own name for it and the bytes it holds (Docker says -1 when it
 * does not measure one, such as a volume bound to another folder).
 */
export function volumesOf(df: unknown): AgentVolume[] {
	const list = obj(df)['Volumes'];
	return (Array.isArray(list) ? list : []).slice(0, 64).map((v) => {
		const size = num(obj(obj(v)['UsageData'])['Size']);
		return {
			name: str(obj(v)['Name']).slice(0, 200),
			compose: str(obj(obj(v)['Labels'])['com.docker.compose.volume']).slice(0, 64),
			bytes: size !== null && size >= 0 ? Math.round(size) : null,
		};
	});
}

/** A listed container's id and its process id (for its TCP table), from the list and its facts. */
export function idOf(listed: unknown): string {
	return str(obj(listed)['Id']);
}
export function pidOf(facts: unknown): number | null {
	const pid = num(obj(obj(facts)['State'])['Pid']);
	return pid && pid > 0 ? pid : null;
}
