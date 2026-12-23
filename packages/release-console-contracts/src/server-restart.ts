import { z } from 'zod';

import { agentNameSchema } from './agent.js';
import { deployJobSchema } from './server-deploy.js';

/**
 * Restarting a container on a server (Servers Anywhere brief D2.4, D2.7, P4, P8, P10; owner, 7 Dec 2026): the console
 * starts the Deploy workflow's `restart` action with the device check, on the environment's own branch; its job reaches
 * the server as a deploy does and the server restarts only a service of its live release
 * (docker/production/bin/receive-release.sh). The environment's GitHub reviewer approves it like a deploy, so
 * production waits for the owner; the console follows the run and approves it with the device check.
 */

/** A part of a server's live release: a Compose service (`worker`) or one copy of it (`api-2`), as Fleet names it. */
export const restartPartSchema = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/);

/** deploy.yml's restart job (its `name`), which the console reads the run's steps from. */
export const RESTART_JOB = 'Restart on';
/** deploy.yml's steps of the restart job, in order (a test keeps them in step with the file). */
export const RESTART_STEPS = [
	'Check the restart',
	"Sign in to Infisical as this environment's deploy identity",
	'Open the way to the server',
	'Restart the container on the server',
] as const;

/**
 * One restart's own id (deploy.yml input `request`, in its run name): the console follows and approves only the run
 * that carries it, never an earlier restart of the same container (review R1 #2).
 */
export const restartRequestSchema = z.string().regex(/^[0-9a-f]{12}$/);

/** The start of a restart run's name (deploy.yml `run-name`): `Restart production · worker-1 on app-1 · <id> · main`. */
export function restartRunTitle(environment: string, part: string, server: string, request: string): string {
	return `Restart ${environment} · ${part} on ${server} · ${request} · `;
}

/** A PIN, a password, or a passkey check's one-time code (the device check, brief D4). */
const confirmation = z.string().min(6).max(200);

export const startServerRestartSchema = z.object({
	pin: confirmation,
	server: agentNameSchema,
	part: restartPartSchema,
});
export type StartServerRestart = z.infer<typeof startServerRestartSchema>;

/** Which restart to follow: the server, the part and the request id the start answered with. */
export const serverRestartQuerySchema = z.object({
	server: agentNameSchema,
	part: restartPartSchema,
	request: restartRequestSchema,
});
export type ServerRestartQuery = z.infer<typeof serverRestartQuerySchema>;
/** A started restart: its request id, which finds its run. */
export const serverRestartStartedSchema = z.object({ request: restartRequestSchema });
export type ServerRestartStarted = z.infer<typeof serverRestartStartedSchema>;

/** An approval names the restart the device check showed: its run, server, part and request id (review R1 #9). */
export const reviewServerRestartSchema = z.object({
	pin: confirmation,
	runId: z.number().int().positive(),
	approve: z.boolean(),
	server: agentNameSchema,
	part: restartPartSchema,
	request: restartRequestSchema,
});
export type ReviewServerRestart = z.infer<typeof reviewServerRestartSchema>;

export const serverRestartRunSchema = z.object({
	id: z.number(),
	url: z.string(),
	status: z.string(),
	conclusion: z.string().nullable(),
	createdAt: z.string(),
	/** Waiting for the owner's approval on its GitHub environment: the ids of the environments it waits on. */
	waiting: z.array(z.number()),
	/** The restart job, when GitHub has started it. */
	job: deployJobSchema.nullable(),
	/** The server's or the job's own "FAILED:" line, for a run that failed. */
	failure: z.string().nullable(),
});
export type ServerRestartRun = z.infer<typeof serverRestartRunSchema>;

/** The restart the console started, once GitHub lists it (null until then). */
export const serverRestartViewSchema = z.object({ run: serverRestartRunSchema.nullable() });
export type ServerRestartView = z.infer<typeof serverRestartViewSchema>;

/** Where a restart run stands, in the words the console shows. */
export type RestartState = 'starting' | 'waiting' | 'restarting' | 'done' | 'failed';
export function restartState(run: ServerRestartRun | null): RestartState {
	if (!run) return 'starting';
	if (run.waiting.length > 0) return 'waiting';
	if (run.status !== 'completed') return 'restarting';
	return run.conclusion === 'success' ? 'done' : 'failed';
}

/** The last "FAILED: …" line of a job's log, without GitHub's time stamp; null when there is none. */
export function restartFailureOf(log: string): string | null {
	const lines = log
		.split('\n')
		.map((line) => /FAILED: (.+)$/.exec(line.trim())?.[1]?.trim())
		.filter((line): line is string => !!line);
	return lines.at(-1) ?? null;
}
