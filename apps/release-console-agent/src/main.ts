import { readFile, statfs } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

import { agentNameSchema, agentPaceSchema } from '@saha-textile/release-console-contracts';
import WebSocket from 'ws';
import { z } from 'zod';

import { Agent, type AgentIo } from './agent.js';
import { DiskBacklog } from './backlog.js';
import { dockerGet, dockerLogLines } from './docker.js';
import { ConsoleLink, type LinkIo, type PostAnswer } from './link.js';
import { type Clock, Pace, systemClock } from './pace.js';
import { signer } from './sign.js';

import type { AgentEnvelope } from '@saha-textile/release-console-contracts';

const THIS_MACHINE = /^http:\/\/(127\.0\.0\.1|host\.docker\.internal)(:\d+)?(\/|$)/;

/** The agent's settings, from its environment; the key from Infisical /servers/<name>/AGENT_KEY. */
export const agentEnvSchema = z.object({
	// Plain http only to this same machine: itself, or the machine around its container (a test on a Mac).
	CONSOLE_URL: z.url().refine((u) => u.startsWith('https://') || THIS_MACHINE.test(u), {
		message: 'CONSOLE_URL must be https (or this machine for a test).',
	}),
	AGENT_SERVER: agentNameSchema,
	AGENT_ENVIRONMENT: agentNameSchema,
	AGENT_KEY: z.string().min(40),
	CF_ACCESS_CLIENT_ID: z.string().default(''),
	CF_ACCESS_CLIENT_SECRET: z.string().default(''),
	HOST_PROC: z.string().default('/host/proc'),
	/** The host's cgroup v2 tree, mounted read-only: each container's own counters. */
	CGROUP_ROOT: z.string().default('/host/sys/fs/cgroup'),
	DISK_PATH: z.string().default('/host/disk'),
	/**
	 * The host's /opt/saha-textile/status, mounted read-only: the nightly backup's state (first-boot part backup) and
	 * the clock (F-TIME).
	 */
	STATUS_DIR: z.string().default('/host/status'),
	/** The host's /etc/os-release, mounted read-only: the system D2.3's title names (round-7 brief Q6 A). */
	OS_RELEASE: z.string().default('/host/os-release'),
	/** The server's scaler's out/ folder, mounted read-only: its state, for the frame's three scaler fields. */
	SCALER_DIR: z.string().default('/host/scaler'),
	DOCKER_SOCKET: z.string().default('/var/run/docker.sock'),
	/** The agent's own small volume: its durable backlog (7 days of 30-second frames), the only place it writes. */
	BACKLOG_DIR: z.string().default('/var/lib/release-console-agent'),
});
export type AgentEnv = z.infer<typeof agentEnvSchema>;

/** The console's address with no slash at the end. */
const consoleOf = (env: AgentEnv) => env.CONSOLE_URL.replace(/\/$/, '');

/** The agent's live line: the console's own address, as ws:// or wss://. */
export function streamUrl(env: AgentEnv): string {
	return `${consoleOf(env).replace(/^http/, 'ws')}/api/agent/stream`;
}

/** The server's Cloudflare Access service token, on every request to the console when it is set. */
export function accessHeaders(env: AgentEnv): Record<string, string> {
	const headers: Record<string, string> = {};
	if (env.CF_ACCESS_CLIENT_ID) headers['CF-Access-Client-Id'] = env.CF_ACCESS_CLIENT_ID;
	if (env.CF_ACCESS_CLIENT_SECRET) headers['CF-Access-Client-Secret'] = env.CF_ACCESS_CLIENT_SECRET;
	return headers;
}

/** "Not now" answers: the frame was not refused, so it stays for the next try. */
const NOT_NOW = new Set([408, 429]);

/** The real machine, Docker and console behind the agent's reads and its two ways to send. */
export function realIo(env: AgentEnv, fetcher: typeof fetch = fetch): AgentIo & LinkIo {
	return {
		readFile: (path) => readFile(path, 'utf8'),
		disk: async () => {
			const s = await statfs(env.DISK_PATH);
			const total = s.blocks * s.bsize;
			return { total, used: total - s.bavail * s.bsize };
		},
		docker: (path) => dockerGet(env.DOCKER_SOCKET, path),
		dockerLogs: (path, each) => dockerLogLines(env.DOCKER_SOCKET, path, each),
		now: () => Date.now(),
		// The console's answers are a few dozen bytes; an upgrade that hangs counts as a failed attempt.
		open: (url, headers) => new WebSocket(url, { headers, handshakeTimeout: 15_000, maxPayload: 64 * 1024 }),
		post: async (envelope: AgentEnvelope): Promise<PostAnswer> => {
			const res = await fetcher(`${consoleOf(env)}/api/agent/frames`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', ...accessHeaders(env) },
				body: JSON.stringify(envelope),
				signal: AbortSignal.timeout(10_000),
			});
			if (res.ok) {
				const pace = agentPaceSchema.safeParse(await res.json().catch(() => null));
				return { kind: 'taken', everyMs: pace.success ? pace.data.everyMs : null };
			}
			return res.status >= 400 && res.status < 500 && !NOT_NOW.has(res.status)
				? { kind: 'refused' }
				: { kind: 'failed' };
		},
	};
}

/**
 * Runs the agent until it is stopped: a frame, its backlog copy kept on the disk, the frame handed to the console
 * link, then the wait the pace asks for (cut short when the console pushes a new pace), again.
 */
export async function run(env: AgentEnv, io: AgentIo & LinkIo, clock: Clock, stopped: () => boolean): Promise<void> {
	const pace = new Pace(clock);
	const backlog = new DiskBacklog(env.BACKLOG_DIR, () => clock.now());
	const agent = new Agent(
		{
			server: env.AGENT_SERVER,
			environment: env.AGENT_ENVIRONMENT,
			hostProc: env.HOST_PROC,
			cgroupRoot: env.CGROUP_ROOT.replace(/\/+$/, ''),
			statusDir: env.STATUS_DIR.replace(/\/+$/, ''),
			osRelease: env.OS_RELEASE,
			scalerDir: env.SCALER_DIR.replace(/\/+$/, ''),
		},
		io,
		signer(env.AGENT_KEY),
		backlog.nextSeq,
	);
	const link = new ConsoleLink(streamUrl(env), accessHeaders(env), io, clock, pace, backlog);
	link.start();
	while (!stopped()) {
		const from = clock.now();
		// A frame that cannot be built is skipped; the next one comes at the pace's time.
		const item = await agent.next().catch(() => null);
		if (item) {
			backlog.keep(item.kept);
			link.push(item.live);
		}
		await pace.wait(from);
	}
	link.stop();
}

/**
 * Starts the agent when this file is the program run (`node dist/main.js`), with its settings checked
 * first; imported (by a test) it starts nothing. Answers whether it started.
 */
export function startIfMain(
	entry: string | undefined,
	url: string,
	env: NodeJS.ProcessEnv,
	stopped: () => boolean = forever,
): boolean {
	if (!entry || pathToFileURL(entry).href !== url) return false;
	const checked = agentEnvSchema.parse(env);
	void run(checked, realIo(checked), systemClock, stopped);
	return true;
}

/** The program's own loop never stops by itself; the container's stop ends the process. */
export const forever = (): boolean => false;

startIfMain(process.argv[1], import.meta.url, process.env);
