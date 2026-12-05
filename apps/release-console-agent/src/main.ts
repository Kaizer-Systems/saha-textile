import { readFile, statfs } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

import { agentNameSchema, agentPaceSchema } from '@saha-textile/release-console-contracts';
import { z } from 'zod';

import { Agent, type AgentIo } from './agent.js';
import { dockerGet } from './docker.js';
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
	DISK_PATH: z.string().default('/host/disk'),
	DOCKER_SOCKET: z.string().default('/var/run/docker.sock'),
});
export type AgentEnv = z.infer<typeof agentEnvSchema>;

/** The real machine, Docker and console behind the agent's reads and its one send. */
export function realIo(env: AgentEnv, fetcher: typeof fetch = fetch): AgentIo {
	return {
		readFile: (path) => readFile(path, 'utf8'),
		disk: async () => {
			const s = await statfs(env.DISK_PATH);
			const total = s.blocks * s.bsize;
			return { total, used: total - s.bavail * s.bsize };
		},
		docker: (path) => dockerGet(env.DOCKER_SOCKET, path),
		post: async (envelope: AgentEnvelope) => {
			const headers: Record<string, string> = { 'content-type': 'application/json' };
			if (env.CF_ACCESS_CLIENT_ID) headers['CF-Access-Client-Id'] = env.CF_ACCESS_CLIENT_ID;
			if (env.CF_ACCESS_CLIENT_SECRET) headers['CF-Access-Client-Secret'] = env.CF_ACCESS_CLIENT_SECRET;
			const res = await fetcher(`${env.CONSOLE_URL.replace(/\/$/, '')}/api/agent/frames`, {
				method: 'POST',
				headers,
				body: JSON.stringify(envelope),
				signal: AbortSignal.timeout(10_000),
			});
			if (!res.ok) return null;
			const pace = agentPaceSchema.safeParse(await res.json().catch(() => null));
			return pace.success ? pace.data : null;
		},
		now: () => Date.now(),
	};
}

/** Waits that long. */
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Runs the agent until it is stopped: a frame, then the wait the console asked for, again. */
export async function run(
	env: AgentEnv,
	io: AgentIo,
	stopped: () => boolean,
	wait: (ms: number) => Promise<void>,
): Promise<void> {
	const agent = new Agent(
		{ server: env.AGENT_SERVER, environment: env.AGENT_ENVIRONMENT, hostProc: env.HOST_PROC },
		io,
		signer(env.AGENT_KEY),
	);
	while (!stopped()) {
		await wait(await agent.tick().catch(() => 30_000));
	}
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
	void run(checked, realIo(checked), stopped, sleep);
	return true;
}

/** The program's own loop never stops by itself; the container's stop ends the process. */
export const forever = (): boolean => false;

startIfMain(process.argv[1], import.meta.url, process.env);
