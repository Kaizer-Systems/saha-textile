import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { ChangeSignalPort, JobLeasePort } from '@saha-textile/core-domain';
import { z } from 'zod';

import { type ClusterOptions, errorText } from './cluster-config';
import { CHANGE_SIGNAL_PORT, CLUSTER_HOLDER, CLUSTER_OPTIONS, JOB_LEASES } from './cluster-tokens';
import { Draining } from './draining';
import { keepLease } from './lease-keeper';
import { RELEASE_TOPIC } from './release-lease';

/**
 * Why a start-up task may run in every copy at once, or that it must not:
 *
 * - `keyed`: every effect carries a key, so a second run writes nothing;
 * - `versioned`: a version-checked write, so a second run changes nothing;
 * - `lease`: runs in one copy only, once per release, under the lease `startup:<name>`;
 * - `read`: only loads this copy's own memory.
 */
export type SafeTwice = 'keyed' | 'versioned' | 'lease' | 'read';

export interface StartupTaskContext {
	/** `release-<n>`: the version of change topic `release`, which release-steps raises after each successful run. */
	readonly releaseId: string;
	readonly signal: AbortSignal;
}

export interface StartupTaskDefinition {
	readonly name: string;
	readonly safeTwice: SafeTwice;
	/** Required for `lease`. */
	readonly leaseMs?: number;
	run(context: StartupTaskContext): Promise<string | void>;
}

export interface StartupTaskOutcome {
	readonly name: string;
	readonly outcome: 'done' | 'skipped' | 'failed';
	readonly detail: string;
}

const StartupTaskShape = z
	.object({
		name: z.string().regex(/^[a-z][a-z0-9-]*$/, 'A start-up task name is a kebab-case word.'),
		safeTwice: z.enum(['keyed', 'versioned', 'lease', 'read']),
		leaseMs: z.number().int().min(1_000).optional(),
		run: z.custom<StartupTaskDefinition['run']>(
			(value) => typeof value === 'function',
			'A task needs a run function.',
		),
	})
	.refine((task) => task.safeTwice !== 'lease' || task.leaseMs !== undefined, {
		message: 'A start-up task that runs under a lease needs leaseMs.',
	});

const checked = (task: StartupTaskDefinition): StartupTaskDefinition => {
	StartupTaskShape.parse(task);
	return Object.freeze({ ...task });
};

/** Checks a start-up task's definition and freezes it. */
export function defineStartupTask(task: StartupTaskDefinition): StartupTaskDefinition {
	return checked(task);
}

/**
 * Work every copy does when it starts (droplet brief round 3, §1.6). Each task says why running it in two copies at
 * once is harmless, or runs under a lease once per release. A failure is logged with the task's name and never stops
 * the start.
 */
@Injectable()
export class StartupTasks implements OnApplicationBootstrap {
	private readonly logger = new Logger('StartupTasks');
	private readonly tasks = new Map<string, StartupTaskDefinition>();

	constructor(
		@Inject(JOB_LEASES) private readonly leases: JobLeasePort,
		@Inject(CHANGE_SIGNAL_PORT) private readonly signals: Pick<ChangeSignalPort, 'versions'>,
		@Inject(CLUSTER_HOLDER) private readonly holder: string,
		@Inject(CLUSTER_OPTIONS) private readonly options: Pick<ClusterOptions, 'startupTasks'>,
		private readonly draining: Draining,
	) {}

	/** Called from the owning service's `onModuleInit()`. */
	register(task: StartupTaskDefinition): void {
		const valid = checked(task);
		if (this.tasks.has(valid.name)) throw new Error(`Two start-up tasks are named ${valid.name}.`);
		this.tasks.set(valid.name, valid);
	}

	registered(): readonly StartupTaskDefinition[] {
		return [...this.tasks.values()];
	}

	async onApplicationBootstrap(): Promise<void> {
		if (this.options.startupTasks) await this.runAll();
	}

	/** Every registered task once, in registration order. */
	async runAll(): Promise<StartupTaskOutcome[]> {
		const outcomes: StartupTaskOutcome[] = [];
		for (const task of this.tasks.values()) outcomes.push(await this.runOne(task));
		return outcomes;
	}

	private async runOne(task: StartupTaskDefinition): Promise<StartupTaskOutcome> {
		if (this.draining.isDraining()) return { name: task.name, outcome: 'skipped', detail: 'the copy is stopping' };
		try {
			const releaseId = await this.releaseId(task);
			if (task.safeTwice !== 'lease')
				return this.done(task, await task.run({ releaseId, signal: new AbortController().signal }));
			return await this.underLease(task, releaseId, task.leaseMs as number);
		} catch (error) {
			this.logger.error(`${task.name} failed at start: ${errorText(error)}`);
			return { name: task.name, outcome: 'failed', detail: errorText(error) };
		}
	}

	/** Only a lease task needs to know the release; the others get the placeholder without a database read. */
	private async releaseId(task: StartupTaskDefinition): Promise<string> {
		if (task.safeTwice !== 'lease') return 'release-unread';
		const versions = await this.signals.versions([RELEASE_TOPIC]);
		return `release-${versions[RELEASE_TOPIC] ?? 0}`;
	}

	private async underLease(
		task: StartupTaskDefinition,
		releaseId: string,
		leaseMs: number,
	): Promise<StartupTaskOutcome> {
		const lease = await this.leases.acquire(`startup:${task.name}`, this.holder, leaseMs);
		if (!lease) return { name: task.name, outcome: 'skipped', detail: 'another copy is running it' };
		if (lease.mark === releaseId) {
			await this.leases.release(lease);
			return { name: task.name, outcome: 'skipped', detail: `already ran for ${releaseId}` };
		}
		const keeper = keepLease(this.leases, lease, leaseMs);
		let finished = false;
		try {
			const outcome = this.done(task, await task.run({ releaseId, signal: keeper.signal }));
			finished = true;
			return outcome;
		} finally {
			keeper.stop();
			await this.leases.release(keeper.current(), finished ? { mark: releaseId } : {});
		}
	}

	private done(task: StartupTaskDefinition, said: string | void): StartupTaskOutcome {
		const detail = typeof said === 'string' ? said : '';
		if (detail) this.logger.log(`${task.name}: ${detail}`);
		return { name: task.name, outcome: 'done', detail };
	}
}
