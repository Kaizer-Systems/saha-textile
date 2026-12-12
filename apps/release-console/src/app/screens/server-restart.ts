import { computed, signal } from '@angular/core';

import { type RestartState, type ServerRestartRun, restartState } from '@saha-textile/release-console-contracts';

import type { ConsoleApi } from '../data/console-api';

/** Which restart: the repository, the environment on a server, the server and the part (`worker-1`). */
export interface RestartTarget {
	projectId: string;
	repoId: string;
	environment: string;
	server: string;
	part: string;
}

/** How often a started restart is read again while it waits or runs. */
export const FOLLOW_MS = 3000;
/** Reads of the run that fail in a row before the sheet says so (each waits twice as long as the last, review R3 #4). */
export const READ_TRIES = 5;
/** The longest wait between two reads after failures. */
const MAX_WAIT_MS = 30_000;

/**
 * One restart of a container on a server (owner, 7 Dec 2026): started with the device check, then followed until it
 * is done or failed. Production waits for the owner's approval on its GitHub environment ("Waiting for you"), given
 * here with the device check again. The restart itself is the Deploy workflow's `restart` action (server-restart.ts in
 * the contracts); this holds where it stands for the Restart sheet and dialog.
 *
 * Review R3 #1, #3, #4: the target is kept as it was when the restart started; one read is in flight at a time and only
 * the newest one counts; closing stops everything, a read still on its way included; a read that fails is tried again,
 * waiting longer each time, and after READ_TRIES the sheet says so with a link to the run.
 */
export class ServerRestartFlow {
	readonly run = signal<ServerRestartRun | null>(null);
	/** Null before the start; then where it stands. */
	readonly state = signal<RestartState | null>(null);
	readonly message = signal('');
	readonly busy = signal(false);
	/** Waiting for the owner's approval. */
	readonly waiting = computed(() => this.state() === 'waiting');
	/** The restart's run on GitHub, once it is listed (for a sheet that can no longer read it). */
	readonly runUrl = computed(() => this.run()?.url ?? null);
	/** The restart's own id once started: its approval names it (and so does the approval's 5-second wait, part A). */
	readonly request = signal<string | null>(null);
	/** The restart as it was started: its target and its own id (review R1 #2). */
	private started: { target: RestartTarget; request: string } | null = null;
	private timer: ReturnType<typeof setTimeout> | null = null;
	/** The read in flight, if any: the next one waits for it. */
	private inFlight: Promise<void> = Promise.resolve();
	/** The newest read asked for: an older one's answer is dropped. */
	private seq = 0;
	private failures = 0;
	private closed = false;

	constructor(
		private readonly api: ConsoleApi,
		private readonly target: () => RestartTarget,
		/** Told once the container restarted. */
		private readonly done: () => void,
	) {}

	/** Starts the restart with the device check's code, then follows it. */
	async start(pin: string): Promise<boolean> {
		return this.act(async () => {
			const target = this.target();
			const { request } = await this.api.restartOnServer(target.projectId, target.repoId, target.environment, {
				pin,
				server: target.server,
				part: target.part,
			});
			if (this.closed) return;
			this.started = { target, request };
			this.request.set(request);
			this.failures = 0;
			this.state.set('starting');
			this.follow(0);
		});
	}

	/** Approves the waiting restart with the device check's code, then follows it on. */
	async approve(pin: string): Promise<boolean> {
		const run = this.run() as ServerRestartRun;
		const { target, request } = this.started as { target: RestartTarget; request: string };
		return this.act(async () => {
			// The approval names the restart the check showed (review R1 #9).
			await this.api.reviewServerRestart(target.projectId, target.repoId, target.environment, {
				pin,
				runId: run.id,
				approve: true,
				server: target.server,
				part: target.part,
				request,
			});
			if (this.closed) return;
			this.state.set('restarting');
			this.follow(0);
		});
	}

	/** Stops for good (the sheet closed): no read is started or counted after this. */
	stop(): void {
		this.closed = true;
		this.seq += 1;
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
	}

	private async act(work: () => Promise<void>): Promise<boolean> {
		if (this.busy()) return false;
		this.busy.set(true);
		this.message.set('');
		try {
			await work();
			return true;
		} catch (err) {
			this.message.set((err as Error).message);
			return false;
		} finally {
			this.busy.set(false);
		}
	}

	/** Reads the run after `after` ms, once the read in flight has answered; any read asked for before is dropped. */
	private follow(after: number): void {
		const seq = (this.seq += 1);
		if (this.timer) clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			this.timer = null;
			this.inFlight = this.inFlight.then(() => this.read(seq));
		}, after);
	}

	private async read(seq: number): Promise<void> {
		if (seq !== this.seq) return;
		const { target, request } = this.started as { target: RestartTarget; request: string };
		let answer: { run: ServerRestartRun | null };
		try {
			answer = await this.api.serverRestart(target.projectId, target.repoId, target.environment, {
				server: target.server,
				part: target.part,
				request,
			});
		} catch (err) {
			if (seq !== this.seq) return;
			this.failures += 1;
			if (this.failures < READ_TRIES) return this.follow(Math.min(FOLLOW_MS * 2 ** this.failures, MAX_WAIT_MS));
			this.state.set('failed');
			this.message.set(
				`The console could not read this restart on GitHub (${(err as Error).message}). It may still run there: its run says how it went.`,
			);
			return;
		}
		if (seq !== this.seq) return;
		this.failures = 0;
		const { run } = answer;
		this.run.set(run);
		const state = restartState(run);
		this.state.set(state);
		if (state === 'done') return this.done();
		if (state === 'failed') {
			this.message.set(
				(run as ServerRestartRun).failure ?? 'The restart did not finish on GitHub. Its run says why.',
			);
			return;
		}
		this.follow(FOLLOW_MS);
	}
}

/** Where a restart on a server goes: the environment and the server, as the layout names it. */
export interface RestartHost {
	environment: string;
	server: string;
}

/** A container a page can restart: its name, the machine P10 names, and its server's host (none on this Mac). */
export interface Restartable {
	name: string;
	server: string;
	host: RestartHost | null;
}

/** The restart's host: an environment on a server and the server named, both known; none otherwise. */
export function restartHost(environment: string | null, server: string | null): RestartHost | null {
	return environment !== null && server !== null ? { environment, server } : null;
}

/**
 * The host of a Fleet page's container (review R3 #3): the server the address names (`mac`: the environment's first
 * server), and only once that server's own agent has sent a reading. Never another server's, never a name guessed.
 */
export function namedHost(environment: string | null, named: string, reading: string | null): RestartHost | null {
	if (reading === null || (named !== 'mac' && named !== reading)) return null;
	return restartHost(environment, reading);
}
