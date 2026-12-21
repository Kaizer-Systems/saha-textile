import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';

import type { AppConfig } from '../../config/app-config';

/** How the cluster helpers behave in this process. */
export interface ClusterOptions {
	/** False under Vitest and the documentation build: nothing polls and no change stream opens. */
	readonly timers: boolean;
	/** False in the documentation build only: start-up tasks are not run. */
	readonly startupTasks: boolean;
	/** Base poll period per job; each poll adds random jitter of up to the same again (5–10 s). */
	readonly pollMs: number;
	/** JOB_SPEED: every interval is divided by it (the two-copies CI job runs with 60). */
	readonly speed: number;
	/** The re-read of the change records behind the change stream. */
	readonly rereadMs: number;
	/** DRAIN_DELAY_MS: how long a draining copy keeps serving with readiness 503 before closing its listener. */
	readonly drainDelayMs: number;
	/** How long a drain waits for running jobs before leaving their leases to lapse. */
	readonly drainJobWaitMs: number;
}

export const CLUSTER_POLL_MS = 5_000;
export const CHANGE_SIGNAL_REREAD_MS = 30_000;
/** Inside the API's 35 s stop grace, with room for open requests to finish after it. */
export const DRAIN_JOB_WAIT_MS = 20_000;

/** The options for a process, from its configuration and whether it runs under Vitest or the documentation build. */
export function clusterOptionsFrom(
	config: Pick<AppConfig, 'cluster'>,
	env: { readonly VITEST?: string; readonly SAHA_TEXTILE_DOCUMENTATION_BUILD?: string } = process.env,
): ClusterOptions {
	const documentation = env.SAHA_TEXTILE_DOCUMENTATION_BUILD === '1';
	return {
		timers: !documentation && !env.VITEST,
		startupTasks: !documentation,
		pollMs: CLUSTER_POLL_MS,
		speed: config.cluster.jobSpeed,
		rereadMs: CHANGE_SIGNAL_REREAD_MS,
		drainDelayMs: config.cluster.drainDelayMs,
		drainJobWaitMs: DRAIN_JOB_WAIT_MS,
	};
}

/**
 * This process's holder name: its copy's name (`api-2`, or the host name when none is known), the process id and a
 * random part for restarts.
 */
export function clusterHolder(prefix?: string, copy?: string | null): string {
	return [prefix, copy || hostname(), process.pid, randomBytes(4).toString('hex')].filter(Boolean).join(':');
}

export const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Resolves after `ms`, without keeping the process alive, or at once when `signal` aborts (a run's signal aborts when its
 * lease is lost or its copy drains or closes), so a wait inside a run never holds up a drain or a script's exit.
 */
export function pause(ms: number, signal?: AbortSignal): Promise<void> {
	if (signal?.aborted) return Promise.resolve();
	return new Promise((done) => {
		const finish = () => {
			clearTimeout(timer);
			signal?.removeEventListener('abort', finish);
			done();
		};
		const timer = setTimeout(finish, ms);
		timer.unref();
		signal?.addEventListener('abort', finish, { once: true });
	});
}
