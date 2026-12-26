/** What a provider's sign-in gave: a token and when it ends. An adapter may keep more beside them. */
export interface KeptSession {
	readonly token: string;
	/** Epoch milliseconds. */
	readonly expiresAt: number;
}

/** How a provider answered one sign-in: taken, refused (the keys are wrong) or unanswered. Never a key or a token. */
export type SignInOutcome =
	{ readonly result: 'signedIn' } | { readonly result: 'refused' | 'unavailable'; readonly status: number | null };

/**
 * Signs an adapter in to its provider and keeps the session in this server copy's memory, one per key (an account, a
 * mailbox). The one way every adapter keeps a sign-in, because the rules are easy to get wrong:
 *
 * - **A failed sign-in is never kept.** The caller gets the failure, and the next call signs in again, so one bad
 *   minute at the provider never lasts until a restart.
 * - **Calls at the same moment share one sign-in**, its failure too: a crowd at Pay asks the provider once.
 * - **A token the provider refused (`stale`) is never handed out again**, while a newer one another call already
 *   fetched is used as it is.
 *
 * Each server copy signs in for itself. A provider that allows one session at a time needs a shared one instead
 * (`LeasedEDocSessions`).
 */
export class KeptSignIns<S extends KeptSession = KeptSession> {
	readonly #kept = new Map<string, S>();
	readonly #asking = new Map<string, Promise<S>>();
	readonly #now: () => number;

	constructor(now: () => number = Date.now) {
		this.#now = now;
	}

	/**
	 * The key's session while it has more than `marginMs` left; otherwise a new sign-in, shared by every caller.
	 * `signIn` is told the session it replaces (one about to end), or null.
	 */
	async get(
		key: string,
		signIn: (former: S | null) => Promise<S>,
		options: { marginMs: number; stale?: string },
	): Promise<S> {
		// Dropped, not only passed over: if the next sign-in fails, the refused token must not come back.
		if (options.stale !== undefined && this.#kept.get(key)?.token === options.stale) this.#kept.delete(key);
		const kept = this.#kept.get(key);
		if (kept && kept.expiresAt - options.marginMs > this.#now()) return kept;
		const asking = this.#asking.get(key);
		if (asking) return asking;
		// `then` runs the sign-in after `asked` is registered, so even one that throws at once is cleared below.
		const asked: Promise<S> = Promise.resolve()
			.then(() => signIn(kept ?? null))
			.then((session) => {
				if (this.#asking.get(key) === asked) this.#kept.set(key, session);
				return session;
			})
			.finally(() => {
				if (this.#asking.get(key) === asked) this.#asking.delete(key);
			});
		this.#asking.set(key, asked);
		return asked;
	}

	/** Keeps a session made outside `get` (a mailbox just connected, a Test in Settings). */
	keep(key: string, session: S): void {
		this.#kept.set(key, session);
	}

	/** Drops a key's session (access withdrawn); a sign-in still under way is answered to its callers and not kept. */
	forget(key: string): void {
		this.#kept.delete(key);
		this.#asking.delete(key);
	}
}
