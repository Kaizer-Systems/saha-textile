import type { JobLease, JobLeasePort } from '@saha-textile/core-domain';

import { errorText } from './cluster-config';

/** Keeps one lease renewed while its work runs. */
export interface LeaseKeeper {
	/** True until a renewal finds the lease taken over, or no renewal succeeded within the lease time. */
	held(): boolean;
	/** Aborted the moment the lease is lost; long work checks it between items. */
	readonly signal: AbortSignal;
	/** The lease as last renewed. */
	current(): JobLease;
	stop(): void;
}

export interface LeaseKeeperOptions {
	onLost?: (reason: string) => void;
	now?: () => number;
}

/**
 * Renews `lease` every third of `ms`. A renewal that finds another token answers "lost" at once; a renewal that
 * fails (the database briefly away) is tried again, and the lease counts as lost once the last good renewal is older
 * than the lease time, because another copy may take it from then on.
 */
export function keepLease(
	leases: JobLeasePort,
	lease: JobLease,
	ms: number,
	{ onLost, now = Date.now }: LeaseKeeperOptions = {},
): LeaseKeeper {
	const lost = new AbortController();
	let current = lease;
	let deadline = now() + ms;
	let stopped = false;
	let timer: NodeJS.Timeout | undefined;
	const lose = (reason: string) => {
		lost.abort(new Error(reason));
		onLost?.(reason);
	};
	const renew = async () => {
		try {
			const next = await leases.renew(current, ms);
			if (stopped) return;
			if (!next) return lose('taken over by another holder');
			current = next;
			deadline = now() + ms;
		} catch (error) {
			if (stopped) return;
			if (now() >= deadline) return lose(`not renewed within its time: ${errorText(error)}`);
		}
		schedule();
	};
	const schedule = () => {
		timer = setTimeout(() => void renew(), Math.max(1, Math.floor(ms / 3)));
		timer.unref();
	};
	schedule();
	return {
		held: () => !lost.signal.aborted,
		signal: lost.signal,
		current: () => current,
		stop: () => {
			stopped = true;
			clearTimeout(timer);
		},
	};
}
