import { computed, signal } from '@angular/core';

import { type RestartState, type ServerRestartRun, restartState } from '@saha-textile/release-console-contracts';

import { FOLLOW_MS, READ_TRIES } from './server-restart';

import type { ConsoleApi, ServerChange } from '../data/console-api';

/** Which change: the repository, the environment on a server, the workflow's change and its own fields. */
export interface ActionTarget {
	projectId: string;
	repoId: string;
	environment: string;
	change: ServerChange;
	/** The change's own fields, as the API takes them (server and copy and direction; or server, part and copies). */
	fields: Record<string, string | number>;
}
/** The longest wait between two reads after failures. */
const MAX_WAIT_MS = 30_000;

/**
 * One change that runs as a GitHub workflow (droplet brief Part 6, "like Restart"): a copy out of traffic or back, a
 * server out of Cloudflare's rotation or back, or a scale. Started with the device check, then followed until it is
 * done or failed; production waits for the owner's approval on its GitHub environment ("Waiting for you"), given here
 * with the device check again. Written as ServerRestartFlow (server-restart.ts) is, for any of the three: one read in
 * flight at a time, the newest counting, a closed dialog stopping everything, failed reads tried again, waiting longer.
 */
export class ServerActionFlow {
	readonly run = signal<ServerRestartRun | null>(null);
	/** Null before the start; then where it stands. */
	readonly state = signal<RestartState | null>(null);
	readonly message = signal('');
	readonly busy = signal(false);
	readonly waiting = computed(() => this.state() === 'waiting');
	readonly runUrl = computed(() => this.run()?.url ?? null);
	/** The change's own id once started: its approval names it. */
	readonly request = signal<string | null>(null);
	private started: { target: ActionTarget; request: string } | null = null;
	private timer: ReturnType<typeof setTimeout> | null = null;
	private inFlight: Promise<void> = Promise.resolve();
	private seq = 0;
	private failures = 0;
	private closed = false;

	constructor(
		private readonly api: ConsoleApi,
		private readonly target: () => ActionTarget,
		/** Told once the change is done. */
		private readonly done: () => void,
		/** The words a failed run says when its log has no FAILED line. */
		private readonly what = 'The change',
	) {}

	async start(pin: string): Promise<boolean> {
		return this.act(async () => {
			const target = this.target();
			const { request } = await this.api.startServerChange(
				target.projectId,
				target.repoId,
				target.environment,
				target.change,
				{
					...target.fields,
					pin,
				},
			);
			if (this.closed) return;
			this.started = { target, request };
			this.request.set(request);
			this.failures = 0;
			this.state.set('starting');
			this.follow(0);
		});
	}

	/** Approves the waiting change with the device check's code; the approval names the run the check showed. */
	async approve(pin: string): Promise<boolean> {
		const run = this.run() as ServerRestartRun;
		const { target, request } = this.started as { target: ActionTarget; request: string };
		return this.act(async () => {
			await this.api.reviewServerChange(target.projectId, target.repoId, target.environment, target.change, {
				...target.fields,
				pin,
				runId: run.id,
				approve: true,
				request,
			});
			if (this.closed) return;
			this.state.set('restarting');
			this.follow(0);
		});
	}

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
		const { target, request } = this.started as { target: ActionTarget; request: string };
		let answer: { run: ServerRestartRun | null };
		try {
			const q = Object.fromEntries(Object.entries(target.fields).map(([k, v]) => [k, String(v)]));
			answer = await this.api.serverChange(target.projectId, target.repoId, target.environment, target.change, {
				...q,
				request,
			});
		} catch (err) {
			if (seq !== this.seq) return;
			this.failures += 1;
			if (this.failures < READ_TRIES) return this.follow(Math.min(FOLLOW_MS * 2 ** this.failures, MAX_WAIT_MS));
			this.state.set('failed');
			this.message.set(
				`The console could not read this change on GitHub (${(err as Error).message}). It may still run there: its run says how it went.`,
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
				(run as ServerRestartRun).failure ?? `${this.what} did not finish on GitHub. Its run says why.`,
			);
			return;
		}
		this.follow(FOLLOW_MS);
	}
}
