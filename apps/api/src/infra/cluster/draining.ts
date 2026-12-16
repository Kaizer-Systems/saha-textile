import { type BeforeApplicationShutdown, Inject, Injectable, Logger } from '@nestjs/common';

import { type ClusterOptions, errorText, pause } from './cluster-config';
import { CLUSTER_OPTIONS } from './cluster-tokens';

type DrainHook = (reason: string) => Promise<void> | void;

/**
 * Ready, then drain (droplet brief round 3, principle 9). From the first moment of a stop, `/health/ready` answers 503
 * (`bootstrap.ts`), timed jobs stop taking leases and give back the ones they hold, claim code stops claiming new
 * items (it asks `isDraining()`), and the change stream closes. Nest then closes the listener, and Fastify finishes
 * the requests already open before the process ends.
 */
@Injectable()
export class Draining implements BeforeApplicationShutdown {
	private readonly logger = new Logger('Draining');
	private readonly hooks = new Set<DrainHook>();
	private draining: Promise<void> | null = null;

	constructor(@Inject(CLUSTER_OPTIONS) private readonly options: Pick<ClusterOptions, 'drainDelayMs'>) {}

	isDraining(): boolean {
		return this.draining !== null;
	}

	/** Runs `hook` when draining starts, before the listener closes; returns an unsubscribe. */
	onDrain(hook: DrainHook): () => void {
		this.hooks.add(hook);
		return () => this.hooks.delete(hook);
	}

	/** Starts draining once; later calls wait for the same drain. */
	start(reason: string): Promise<void> {
		this.draining ??= this.drain(reason);
		return this.draining;
	}

	/** Nest calls it on SIGTERM or SIGINT (shutdown hooks are on), before the HTTP listener closes. */
	beforeApplicationShutdown(signal?: string): Promise<void> {
		return this.start(signal ?? 'shutdown');
	}

	private async drain(reason: string): Promise<void> {
		this.logger.log(`Draining (${reason}): readiness answers 503; timed jobs and claims stop.`);
		await Promise.all(
			[...this.hooks].map(async (hook) => {
				try {
					await hook(reason);
				} catch (error) {
					this.logger.warn(`A drain step failed: ${errorText(error)}`);
				}
			}),
		);
		if (this.options.drainDelayMs > 0) await pause(this.options.drainDelayMs);
	}
}
