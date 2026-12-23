import type { JobLeasePort } from '../ports/job-lease.port';
import {
	EDocUnavailableError,
	type EDocSession,
	type EDocSessionRequest,
	type EDocSessionShare,
	type EDocSessionStore,
} from '../ports/edocs.port';

export interface LeasedEDocSessionOptions {
	/** How long one copy may hold a sign-in's lease (a sign-in is one call of at most 30 seconds). */
	readonly leaseMs: number;
	/** How long a copy waits for another copy's sign-in before it gives up (the by-hand path then opens). */
	readonly waitMs: number;
	/** How often a waiting copy looks for the other copy's new session. */
	readonly pollMs: number;
	readonly now: () => number;
	readonly sleep: (ms: number) => Promise<void>;
}

/**
 * Shared GST e-document sign-ins (A-08, F-SHARED-SESSION). The session lives in one stored row per key (the path and
 * GSTIN), and a new sign-in happens under the lease `edoc-session:<key>`, so one copy signs in and the others use its
 * token. After a refused token, the copy that holds the lease first reads the row again: when another copy has already
 * signed in again, its token is used, so two copies never force sign-ins on each other in turn.
 */
export class LeasedEDocSessions implements EDocSessionShare {
	constructor(
		private readonly store: EDocSessionStore,
		private readonly leases: JobLeasePort,
		private readonly holder: string,
		private readonly options: LeasedEDocSessionOptions,
	) {}

	async session(
		key: string,
		signIn: (force: boolean) => Promise<EDocSession>,
		request: EDocSessionRequest,
	): Promise<EDocSession> {
		const usable = (session: EDocSession | null): session is EDocSession =>
			!!session && session.token !== request.stale && session.expiresAt - request.marginMs > this.options.now();
		const stored = await this.store.get(key);
		if (usable(stored)) return stored;
		const deadline = this.options.now() + this.options.waitMs;
		for (;;) {
			const lease = await this.leases.acquire(`edoc-session:${key}`, this.holder, this.options.leaseMs);
			if (lease) {
				try {
					const again = await this.store.get(key);
					if (usable(again)) return again;
					const fresh = await signIn(request.stale !== undefined);
					await this.store.put(key, fresh);
					return fresh;
				} finally {
					await this.leases.release(lease);
				}
			}
			if (this.options.now() >= deadline) throw new EDocUnavailableError('edoc_signin_busy');
			await this.options.sleep(this.options.pollMs);
			const waited = await this.store.get(key);
			if (usable(waited)) return waited;
		}
	}
}
