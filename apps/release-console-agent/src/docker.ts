import { request } from 'node:http';
import { StringDecoder } from 'node:string_decoder';

import type { AgentContainer, AgentVolume } from '@saha-textile/release-console-contracts';

/**
 * The agent's fixed list of read-only Docker calls (brief D1: "a fixed list of read-only Docker calls
 * built into it; no socket proxy"): the containers, one container's facts, one container's figures, the
 * volumes' sizes (Run › Layout's data sizes, layouts brief), Docker's version (round-7 brief Q6 A: D2.3's title tag),
 * and the log call (LOG_CALL: the edge's request log, MongoDB's slow-query log). Anything else is refused before it
 * reaches the socket.
 */
const JSON_CALLS = [
	/^\/containers\/json\?all=1$/,
	/^\/containers\/[0-9a-f]{12,64}\/json$/,
	/^\/containers\/[0-9a-f]{12,64}\/stats\?stream=false&one-shot=true$/,
	/^\/system\/df\?type=volume$/,
	/^\/version$/,
];
/**
 * The log call (owner, 7 Dec 2026, msg 53 decision 7): one container's standard output since a time, with Docker's
 * timestamps, at most `tail` lines from its end. The agent asks it only of the edge (edge-log.ts), whose standard output
 * is its JSON request log (standard error, Nginx's error log, is never read), and of mongo (slow-log.ts), whose
 * standard output is MongoDB's JSON log, of which only the "Slow query" lines are counted.
 */
export const LOG_CALL =
	/^\/containers\/[0-9a-f]{12,64}\/logs\?stdout=1&stderr=0&timestamps=1&since=\d{1,12}\.\d{9}&tail=\d{1,5}$/;
/** The whole list: six read-only calls. */
export const ALLOWED: readonly RegExp[] = [...JSON_CALLS, LOG_CALL];

export class DockerRefused extends Error {}

/** One GET to Docker's socket, only on the fixed list; its JSON answer. */
export function dockerGet(socketPath: string, path: string, timeoutMs = 10_000): Promise<unknown> {
	if (!JSON_CALLS.some((re) => re.test(path))) return Promise.reject(new DockerRefused(`Not on the list: ${path}`));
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

/** The most one log read takes from the socket, and the longest line it keeps (longer ones are skipped whole). */
export const LOG_MAX_BYTES = 32 * 1024 * 1024;
export const LOG_MAX_LINE = 64 * 1024;

/** Docker's stamp at the head of each piece it writes with timestamps=1 (a line over ~16 KB comes in pieces). */
const PIECE_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2}) /;
/** How much of a frame's text is held to tell its stamp (a stamp is at most 36 characters). */
const STAMP_ROOM = 40;

/**
 * Docker's log stream as lines. A container without a terminal sends its output in frames (8 bytes: the stream,
 * three zeros, the length; then that many bytes); one with a terminal sends it raw. The first byte tells which: a
 * frame starts with 0, 1 or 2, a timestamped line with a digit. Frames are read as they arrive, never held whole, so
 * memory stays at one line (at most LOG_MAX_LINE; longer lines are skipped whole) and a few bytes. With `stamped`
 * (timestamps=1), a line Docker cut into pieces is joined again: each piece after the first loses its own stamp.
 */
export class LogLines {
	private framed: boolean | null = null;
	/** The frame header read so far, and how many bytes of the frame's text are still to come. */
	private readonly head = Buffer.alloc(8);
	private headAt = 0;
	private left = 0;
	/** A frame's first characters, held until there are enough to tell Docker's stamp (null once passed on). */
	private start: string | null = null;
	/** Frames and a raw stream may cut a character in two between chunks; the decoder keeps the first half. */
	private decoder = new StringDecoder('utf8');
	private line = '';
	private skipping = false;

	constructor(
		private readonly each: (line: string) => void,
		private readonly stamped = false,
	) {}

	push(chunk: Buffer): void {
		if (!chunk.length) return;
		this.framed ??= (chunk[0] as number) <= 2;
		if (!this.framed) return this.text(this.decoder.write(chunk));
		let at = 0;
		while (at < chunk.length) {
			if (this.left === 0) {
				const n = Math.min(8 - this.headAt, chunk.length - at);
				chunk.copy(this.head, this.headAt, at, at + n);
				this.headAt += n;
				at += n;
				if (this.headAt < 8) return;
				this.headAt = 0;
				this.left = this.head.readUInt32BE(4);
				this.decoder = new StringDecoder('utf8');
				this.start = this.left ? '' : null;
				continue;
			}
			const n = Math.min(this.left, chunk.length - at);
			this.left -= n;
			this.piece(this.decoder.write(chunk.subarray(at, at + n)), this.left === 0);
			at += n;
		}
	}

	/** The last line, when the stream ended without its line break (and a frame's start still held). */
	end(): void {
		if (this.start) this.text(this.start);
		this.start = null;
		if (this.line && !this.skipping) this.each(this.line);
		this.line = '';
	}

	/** Part of a frame's text; its start is held until Docker's stamp can be told, then passed on. */
	private piece(text: string, ended: boolean): void {
		if (this.start === null) return this.text(text);
		this.start += text;
		if (this.start.length < STAMP_ROOM && !ended) return;
		const first = this.start;
		this.start = null;
		// A piece that goes on a line Docker cut: its own stamp is not part of the line.
		const midLine = this.line !== '' || this.skipping;
		this.text(this.stamped && midLine ? first.replace(PIECE_STAMP, '') : first);
	}

	private text(text: string): void {
		const parts = text.split('\n');
		const last = parts.pop() as string;
		for (const part of parts) {
			if (!this.skipping && this.line.length + part.length <= LOG_MAX_LINE) this.each(this.line + part);
			this.line = '';
			this.skipping = false;
		}
		if (this.skipping) return;
		if (this.line.length + last.length > LOG_MAX_LINE) {
			this.line = '';
			this.skipping = true;
		} else this.line += last;
	}
}

/**
 * The log call (LOG_CALL): one container's log lines, handed to `each` as they arrive, never all held at once. It
 * stops taking more after LOG_MAX_BYTES; answers how many lines came.
 */
export function dockerLogLines(
	socketPath: string,
	path: string,
	each: (line: string) => void,
	timeoutMs = 10_000,
	maxBytes = LOG_MAX_BYTES,
): Promise<number> {
	if (!LOG_CALL.test(path)) return Promise.reject(new DockerRefused(`Not on the list: ${path}`));
	return new Promise((resolve, reject) => {
		let count = 0;
		let taken = 0;
		const lines = new LogLines((line) => {
			count++;
			each(line);
		}, true);
		const req = request({ socketPath, path, method: 'GET', timeout: timeoutMs }, (res) => {
			const code = res.statusCode as number;
			if (code >= 400) {
				res.resume();
				return reject(new Error(`Docker answered ${code}`));
			}
			// A read cut short (LOG_MAX_BYTES) ends the answer early; it has been used by then.
			res.on('error', reject);
			const onData = (chunk: Buffer) => {
				taken += chunk.length;
				lines.push(chunk);
				// Enough for one read: what came is used, the rest waits for the next read.
				if (taken >= maxBytes) {
					res.off('data', onData);
					lines.end();
					resolve(count);
					req.destroy();
				}
			};
			res.on('data', onData);
			res.on('end', () => {
				lines.end();
				resolve(count);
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
