import { createHash } from 'node:crypto';

import { EDocUnavailableError, KeptSignIns, type EDocSession, type EDocSessionShare } from '@saha-textile/core-domain';

/**
 * An adapter's sign-ins (A-08). With a `share` (the API passes one), every API copy uses the one session stored for
 * the key, and only one copy signs in at a time; without it (scripts, tests) the session is kept in this instance.
 * Either way a failed sign-in is never kept, a refused token (`stale`) is never used again, and the next sign-in asks
 * for a fresh one.
 */
export class SignIns {
	private readonly local: KeptSignIns<EDocSession>;

	constructor(
		private readonly share: EDocSessionShare | undefined,
		now: () => number,
	) {
		this.local = new KeptSignIns<EDocSession>(now);
	}

	async get(
		key: string,
		signIn: (force: boolean) => Promise<EDocSession>,
		marginMs: number,
		stale?: string,
	): Promise<EDocSession> {
		const request = { marginMs, ...(stale === undefined ? {} : { stale }) };
		if (this.share) return this.share.session(key, signIn, request);
		return this.local.get(key, () => signIn(stale !== undefined), request);
	}

	/**
	 * A session made outside `get` (Settings › Test signs in to check the keys): kept for this instance's next calls when
	 * there is no share. Never written to the share, which only the lease holder writes.
	 */
	remember(key: string, session: EDocSession): void {
		if (!this.share) this.local.keep(key, session);
	}
}

/** A short, stable name for one account on one host, so sessions of a test host and a live host never mix. */
export function accountKey(baseUrl: string, userName: string): string {
	return createHash('sha256').update(`${baseUrl}\n${userName}`).digest('hex').slice(0, 16);
}

/** NIC's session key from a stored session; a session without one cannot sign NIC's payloads. */
export function sessionKeyOf(session: EDocSession): Buffer {
	if (!session.secret) throw new EDocUnavailableError('edoc_session_secret');
	return Buffer.from(session.secret, 'base64');
}
