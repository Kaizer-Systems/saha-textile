import { randomBytes } from 'node:crypto';

import type { JobLease, JobLeasePort } from '@saha-textile/core-domain';

import { keepLease } from '../infra/cluster';

/** How a piece of work under a lease ended. `lost` is true when the lease was taken over (or lapsed) while it ran. */
export type LeasedOutcome<T> =
	| { readonly lease: JobLease; readonly lost: boolean; readonly ok: true; readonly value: T }
	| { readonly lease: JobLease; readonly lost: boolean; readonly ok: false; readonly error: unknown };

export interface LeaseRunOptions {
	/** Told why, the moment the lease is lost while the work runs, or when it could not be given back. */
	readonly onTrouble?: (reason: string) => void;
}

/**
 * Runs `work` under the lease `name`: taken first (null when another holder has it), kept renewed while the work lasts
 * (the cluster's lease keeper), and given back at the end, whatever happened. A holder that stops simply lets it lapse
 * after `ms`. Each run holds the lease as `<holder>:<run>`: a lease is re-entrant for its holder, and two runs in the
 * same process (a worker takes two jobs at a time) must not both get it. The lease only keeps runs apart; the work's
 * own keys and claims keep it right if a lease is ever lost mid-run.
 */
export async function runUnderLease<T>(
	leases: JobLeasePort,
	name: string,
	holder: string,
	ms: number,
	work: (lease: JobLease, signal: AbortSignal) => Promise<T>,
	options: LeaseRunOptions = {},
): Promise<LeasedOutcome<T> | null> {
	const taken = await leases.acquire(name, `${holder}:${randomBytes(4).toString('hex')}`, ms);
	if (!taken) return null;
	const keeper = keepLease(leases, taken, ms, {
		onLost: (reason) => options.onTrouble?.(`lease ${name} lost: ${reason}`),
	});
	let outcome: LeasedOutcome<T>;
	try {
		outcome = { lease: taken, lost: false, ok: true, value: await work(taken, keeper.signal) };
	} catch (error) {
		outcome = { lease: taken, lost: false, ok: false, error };
	} finally {
		keeper.stop();
	}
	if (!keeper.held()) return { ...outcome, lost: true };
	await leases
		.release(keeper.current())
		.catch((error: unknown) =>
			options.onTrouble?.(
				`lease ${name} not given back: ${error instanceof Error ? error.message : String(error)}`,
			),
		);
	return outcome;
}
