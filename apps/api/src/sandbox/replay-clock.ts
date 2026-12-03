/**
 * The clock the sandbox's demo orders are placed under (brief 16.5). The orders go through the admin's own
 * routes, which stamp every record with the time it is made: order numbers carry the month, documents their
 * financial year, the books their day. Replaying fourteen months in a few minutes means the process's clock
 * reads the moment each step belongs to, so every record is dated as if it had happened then.
 *
 * `installReplayClock` swaps the process's `Date` for one that reads the replayed moment (time still runs from
 * there, so records made one after another keep their order); `restore` puts the real clock back. Only the
 * demo-orders tool installs it, on a sandbox database, and only after every library has loaded: Mongoose keeps the
 * real `Date` it found at load for its connection checks (a stale-heartbeat test), and those must read real time.
 */
export interface ReplayClock {
	/** From now on the clock reads this moment, running on from it. */
	set(at: Date | string): void;
	/** The clock reads the real time again, the replay still installed. */
	real(): void;
	/** Puts the process's own `Date` back. */
	restore(): void;
}

type DateArgs = [] | [string | number | Date] | [number, number, number?, number?, number?, number?, number?];

export function installReplayClock(host: { Date: DateConstructor } = globalThis): ReplayClock {
	const RealDate = host.Date;
	let shift = 0;
	const current = () => RealDate.now() + shift;
	class ReplayDate extends RealDate {
		constructor(...args: DateArgs) {
			if (args.length === 0) super(current());
			else super(...(args as [number]));
		}

		static override now(): number {
			return current();
		}

		/** A date made before the swap, or by code holding the real `Date`, is still a date. */
		static override [Symbol.hasInstance](value: unknown): boolean {
			return value instanceof RealDate;
		}
	}
	// Libraries look a type up by its name (Mongoose's schema types): it stays `Date`.
	Object.defineProperty(ReplayDate, 'name', { value: 'Date' });
	host.Date = ReplayDate as DateConstructor;
	return {
		set: (at) => {
			shift = new RealDate(at).getTime() - RealDate.now();
		},
		real: () => {
			shift = 0;
		},
		restore: () => {
			host.Date = RealDate;
		},
	};
}
