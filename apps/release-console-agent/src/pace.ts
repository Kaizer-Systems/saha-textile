/** Time, timers and chance, so every wait and jitter of the agent can run on a test's own clock. */
export interface Clock {
	now(): number;
	/** Calls `fn` once, `ms` from now; the answer cancels it. */
	after(ms: number, fn: () => void): () => void;
	/** A number from 0 up to (not including) 1. */
	random(): number;
}

/** The machine's own clock and timers. */
export const systemClock: Clock = {
	now: () => Date.now(),
	after: (ms, fn) => {
		const timer = setTimeout(fn, ms);
		return () => clearTimeout(timer);
	},
	random: () => Math.random(),
};

/** Does nothing (a cancel with nothing to cancel). */
export const nothing = (): void => undefined;

/** The pace when nobody watches Fleet, and whenever the console cannot be heard. */
export const SLOW_MS = 30_000;

/**
 * How often the agent sends: what the console last said (2 s while someone watches Fleet, else 30 s). A new
 * pace applies at once: the wait under way ends at its new time, so opening Fleet brings the next frame now.
 */
export class Pace {
	private ms = SLOW_MS;
	private rearm: (() => void) | null = null;

	constructor(private readonly clock: Clock) {}

	get everyMs(): number {
		return this.ms;
	}

	/** The console's pace. */
	set(everyMs: number): void {
		if (everyMs === this.ms) return;
		this.ms = everyMs;
		this.rearm?.();
	}

	/** No word from the console: the slow pace. */
	slow(): void {
		this.set(SLOW_MS);
	}

	/** Waits until the pace's time after `from` (when the last frame started), re-timed if the pace changes. */
	wait(from: number): Promise<void> {
		return new Promise((resolve) => {
			let cancel = nothing;
			const arm = () => {
				cancel();
				cancel = this.clock.after(Math.max(0, from + this.ms - this.clock.now()), () => {
					this.rearm = null;
					resolve();
				});
			};
			this.rearm = arm;
			arm();
		});
	}
}
