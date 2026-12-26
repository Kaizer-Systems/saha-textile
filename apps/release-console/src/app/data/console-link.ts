import { DOCUMENT, DestroyRef, Injectable, computed, inject, signal } from '@angular/core';

import { indiaClock } from '@saha-textile/release-console-contracts';
import { QueryClient, onlineManager } from '@tanstack/angular-query-experimental';

import { CONSOLE_API } from './console-api';

/** How long to wait before the next try after `failures` failed ones in a row: 1 s, 2 s, 4 s … at most 30 s. */
export function backoff(failures: number): number {
	return Math.min(30_000, 1000 * 2 ** Math.max(0, failures));
}

/** While the console answers, how often a live screen asks it whether it is still there. */
export const LINK_EVERY_MS = 10_000;
/** A question the console has not answered in this long counts as no answer. */
export const LINK_TIMEOUT_MS = 8_000;

/**
 * Whether an answer means the console itself did not answer: the request never reached it (the network, a timeout), or
 * the gateway in front of it (Cloudflare's tunnel) said so with a 502, 503, 504 or 52x/530 of its own.
 */
export function consoleSilent(answer: { status: number } | null): boolean {
	if (answer === null) return true;
	const s = answer.status;
	return s === 502 || s === 503 || s === 504 || (s >= 520 && s <= 530);
}

/**
 * Whether the console's server answered with Cloudflare Access instead of the console: its sign-in has ended (Access
 * sends a browser to its sign-in page on another address, which the question does not follow, or refuses with 401 or
 * 403). The status the question asks is open in the console itself, so the console never answers either (review R7 L5).
 */
export function signedOut(answer: { status: number; type: string } | null): boolean {
	return answer !== null && (answer.type === 'opaqueredirect' || answer.status === 401 || answer.status === 403);
}

/** The time of day as the live pill and its line write it ("06:01:54"). */
export function seenAt(ms: number): string {
	return indiaClock(ms, true);
}

/**
 * The console's live state on a live screen (round-7 brief part D; Q3 A): LIVE while the console answers, RECONNECTING
 * from the moment it stops (the agents' live stream drops, its 60-second watchdog fires, or the console stops answering
 * its own short question), with the time it was last seen. The screen then keeps its figures as they were (held in
 * memory, never written to the device) and dims them; it asks again after 1, 2, 4 … seconds, at most every 30, and turns
 * LIVE on the first answer. While a live screen is open (counted, like the stream) and the console answers, the
 * question is asked every 10 seconds; any answer the screens get (a stream event, a query read) counts as seeing it.
 *
 * Review R7 L5: while a live screen waits for the console, every read waits with it (TanStack's online manager is set
 * offline, so the agents' 2-second poll and Fleet's 5-second reads pause instead of hammering a console that does not
 * answer), and they go again on LIVE. An ended Cloudflare Access sign-in is not silence: the state is SIGN IN AGAIN, and
 * the screen offers Reload, since no retry can sign in by itself.
 */
@Injectable({ providedIn: 'root' })
export class ConsoleLink {
	private readonly queries = inject(QueryClient);
	private readonly document = inject(DOCUMENT);
	readonly #down = signal(false);
	/** The last question was answered by Cloudflare Access, not the console. */
	readonly #signedOut = signal(false);
	readonly #seen = signal<number | null>(null);
	/** LIVE, RECONNECTING, or SIGN IN AGAIN (the console's server's Access sign-in has ended). */
	readonly state = computed<'live' | 'reconnecting' | 'signin'>(() =>
		this.#down() ? (this.#signedOut() ? 'signin' : 'reconnecting') : 'live',
	);
	/** When the console last answered, as epoch ms (null before its first answer). */
	readonly lastSeen = this.#seen.asReadonly();
	/** "06:01:54", or "—" before any answer. */
	readonly lastSeenWords = computed(() => {
		const at = this.#seen();
		return at === null ? '—' : seenAt(at);
	});
	private watchers = 0;
	private timer: ReturnType<typeof setTimeout> | null = null;
	private failures = 0;
	/** The question in flight, so two never overlap. */
	private asking = false;

	constructor() {
		// Any answer a screen reads is the console answering.
		this.queries.getQueryCache().subscribe((e) => {
			if (e.type === 'updated' && e.action.type === 'success') this.seen();
		});
	}

	/** A live screen opened: the console is asked while one is open. The answer lets it go again. */
	watch(): () => void {
		this.watchers += 1;
		if (this.watchers === 1) this.schedule(this.#down() ? backoff(this.failures) : LINK_EVERY_MS);
		this.pause();
		let given = false;
		return () => {
			if (given) return;
			given = true;
			this.watchers -= 1;
			if (this.watchers > 0) return;
			this.clear();
			this.pause();
		};
	}

	/** Reloads the page: after an ended Access sign-in, the way back to its sign-in page. */
	reload(): void {
		this.document.defaultView?.location.reload();
	}

	/** Reads wait while a live screen waits for the console; nothing else would ask again, so only then. */
	private pause(): void {
		onlineManager.setOnline(!(this.#down() && this.watchers > 0));
	}

	/** The console answered (a stream event or comment, a read, the question): LIVE again, figures read afresh. */
	seen(at: number = Date.now()): void {
		this.#seen.set(at);
		this.failures = 0;
		this.#signedOut.set(false);
		if (!this.#down()) return;
		this.#down.set(false);
		this.pause();
		// The held figures give way to fresh ones at once.
		void this.queries.refetchQueries({ type: 'active' });
		if (this.watchers > 0) this.schedule(LINK_EVERY_MS);
	}

	/** The console stopped answering (the stream dropped, its watchdog fired, or the question went unanswered). */
	lost(): void {
		if (!this.#down()) {
			this.#down.set(true);
			this.failures = 0;
			this.pause();
		}
		if (this.watchers > 0 && !this.asking) this.schedule(backoff(this.failures));
	}

	private clear(): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
	}

	private schedule(wait: number): void {
		this.clear();
		this.timer = setTimeout(() => {
			this.timer = null;
			void this.ask();
		}, wait);
	}

	/** Asks the console's open, cheap lock status; its answer (or none) moves the state, then the next question waits. */
	private async ask(): Promise<void> {
		this.asking = true;
		let res: { status: number; type: string } | null;
		try {
			// Access's sign-in page is on another address: the question stops at its redirect instead of following it.
			res = await fetch(`${CONSOLE_API}/api/lock/status`, {
				redirect: 'manual',
				signal: AbortSignal.timeout(LINK_TIMEOUT_MS),
			});
		} catch {
			res = null;
		}
		this.asking = false;
		const out = signedOut(res);
		if (out || consoleSilent(res)) {
			this.#signedOut.set(out);
			this.failures += 1;
			this.lost();
			return;
		}
		this.seen();
		if (this.watchers > 0) this.schedule(LINK_EVERY_MS);
	}
}

/** The console's live state for a live screen (Fleet, the Live map, Live deploy): watched while the screen is open. */
export function injectConsoleLink(): ConsoleLink {
	const link = inject(ConsoleLink);
	inject(DestroyRef).onDestroy(link.watch());
	return link;
}
