import type { JobLeasePort } from '@saha-textile/core-domain';

import { keepLease } from './lease-keeper';

/** The one lease every release-steps run takes before its first step (S-07). */
export const RELEASE_LEASE = 'release';
export const RELEASE_LEASE_MS = 120_000;
/** Raised after each successful release-steps run; start-up tasks marked `lease` run once per version. */
export const RELEASE_TOPIC = 'release';

export class ReleaseLeaseHeldError extends Error {
	override readonly name = 'ReleaseLeaseHeldError';
	constructor(holder: string | null, until: Date | null) {
		super(
			holder
				? `Another release-steps run holds the release lock (${holder}, until ${until?.toISOString() ?? 'unknown'}). Nothing was changed; run again once it has finished.`
				: 'The release lock could not be taken. Nothing was changed; run again.',
		);
	}
}

/** What the work under the lease may ask. */
export interface ReleaseGuard {
	readonly holder: string;
	/** The lease's fencing token, written on each migration it claims. */
	readonly token: string;
	/** Throws once the lease is no longer this run's: a second runner may have taken over. */
	assertHeld(): void;
}

/**
 * Runs `work` holding the `release` lease, renewed every third of its time, and gives it back at the end. When another
 * runner holds it, nothing runs and `ReleaseLeaseHeldError` says who holds it and until when.
 */
export async function withReleaseLease<T>(
	leases: JobLeasePort,
	holder: string,
	work: (guard: ReleaseGuard) => Promise<T>,
	ms = RELEASE_LEASE_MS,
): Promise<T> {
	const lease = await leases.acquire(RELEASE_LEASE, holder, ms);
	if (!lease) {
		const held = await leases.read(RELEASE_LEASE);
		throw new ReleaseLeaseHeldError(held?.holder || null, held?.until ?? null);
	}
	const keeper = keepLease(leases, lease, ms);
	try {
		return await work({
			holder,
			token: lease.token,
			assertHeld: () => {
				if (!keeper.held())
					throw new Error(
						'The release lock was lost (another runner may have taken over); the release stops here.',
					);
			},
		});
	} finally {
		keeper.stop();
		await leases.release(keeper.current()).catch(() => undefined);
	}
}
