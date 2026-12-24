/** Held by every tab that has the browser's sign-up on screen. */
const OPEN_SIGNUP_LOCK = 'saha-textile-open-signup';

/**
 * Whether another tab of this browser still has the open sign-up on screen.
 *
 * The tabs share one sign-up, kept by a cookie no page can read, so a tab that is left cannot tell on its own whether it
 * was the last. Each tab holds one shared lock while it shows the sign-up; the browser gives the lock back when a tab is
 * closed or crashes, which a count kept in storage would miss. A browser without Web Locks (or a page served without
 * HTTPS) takes the tab for the last one, so a sign-up is ended rather than left open on a shared computer.
 */
export class OpenSignupTab {
	private readonly locks: LockManager | undefined = globalThis.navigator?.locks;
	/** Gives this tab's share of the lock back; null while it holds none. */
	private letGo: (() => void) | null = null;
	/** Settles once the browser has this tab's share back. */
	private givenBack: Promise<unknown> = Promise.resolve();

	/** This tab shows the sign-up. Said again on every answer of the server, and kept once. */
	hold(): void {
		if (this.letGo || !this.locks) return;
		const shown = new Promise<void>((resolve) => {
			this.letGo = resolve;
		});
		// A browser that refuses the lock leaves this tab uncounted, as one without locks does.
		this.givenBack = this.locks.request(OPEN_SIGNUP_LOCK, { mode: 'shared' }, () => shown).catch(() => undefined);
	}

	/** This tab no longer shows the sign-up. Settles once the browser has its share of the lock back. */
	async release(): Promise<void> {
		this.letGo?.();
		this.letGo = null;
		await this.givenBack;
	}

	/** Leaves the sign-up; `last` runs only when no other tab shows it. */
	async leave(last: () => void): Promise<void> {
		if (!this.locks) return last();
		await this.release();
		// Free for one alone means that no tab holds its share.
		await this.locks
			.request(OPEN_SIGNUP_LOCK, { ifAvailable: true }, (lock) => (lock ? last() : undefined))
			.catch(last);
	}
}
