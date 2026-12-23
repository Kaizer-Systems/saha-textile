import type { ScalerPart, ScalerTrafficEntry } from '@saha-textile/release-console-contracts/scaler';

/** Every copy is checked this often (droplet brief R2-A: "every 5 seconds"). */
export const CHECK_EVERY_MS = 5_000;
/** A check that has not answered in this long has failed. */
export const CHECK_TIMEOUT_MS = 2_000;
/** Out after this many failed checks in a row, back after this many passing ones (HAProxy's `fall 3 rise 2`). */
export const FALL = 3;
export const RISE = 2;

/**
 * Each part's ready address inside a copy (the same as lib.sh's READY_ROUTES). Readiness means "not started or
 * draining", never "busy": a copy that is merely slow under a crowd stays in.
 */
export const READY_ROUTE: Readonly<Record<ScalerPart, { port: number; path: string }>> = {
	shop: { port: 4200, path: '/health/ready' },
	api: { port: 4000, path: '/health/ready' },
	admin: { port: 8080, path: '/' },
	worker: { port: 4001, path: '/health/ready' },
};

export interface CheckResult {
	ok: boolean;
	ms: number | null;
	/** The status code, or why there was none. */
	detail: string;
}

/** One check of one copy: its ready address answered 2xx within the time. */
export async function probe(
	url: string,
	fetchFn: typeof fetch,
	now: () => number,
	timeoutMs = CHECK_TIMEOUT_MS,
): Promise<CheckResult> {
	const started = now();
	try {
		const answer = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
		await answer.body?.cancel();
		return { ok: answer.status >= 200 && answer.status < 300, ms: now() - started, detail: String(answer.status) };
	} catch (error) {
		const name = error instanceof Error ? error.name : 'Error';
		return { ok: false, ms: null, detail: name === 'TimeoutError' ? 'no answer in time' : 'no connection' };
	}
}

/** A copy's run of checks: passing or failing ones in a row. */
export interface Streak {
	passes: number;
	fails: number;
	last: (CheckResult & { at: string }) | null;
}

/** Each copy's streak, by name; copies that have gone are forgotten. */
export class CheckBook {
	private readonly streaks = new Map<string, Streak>();

	record(name: string, result: CheckResult, at: string): Streak {
		const before = this.streaks.get(name) ?? { passes: 0, fails: 0, last: null };
		const after: Streak = result.ok
			? { passes: before.passes + 1, fails: 0, last: { ...result, at } }
			: { passes: 0, fails: before.fails + 1, last: { ...result, at } };
		this.streaks.set(name, after);
		return after;
	}

	get(name: string): Streak {
		return this.streaks.get(name) ?? { passes: 0, fails: 0, last: null };
	}

	keepOnly(names: ReadonlySet<string>): void {
		for (const name of [...this.streaks.keys()]) if (!names.has(name)) this.streaks.delete(name);
	}
}

/** One copy as the traffic decision sees it. */
export interface CopyInTraffic {
	name: string;
	part: ScalerPart;
	streak: Streak;
	/** Its entry in traffic.json, when it is out. */
	out: ScalerTrafficEntry | null;
}

export interface TrafficMove {
	copy: string;
	part: ScalerPart;
	direction: 'out' | 'in';
	why: string;
}

/**
 * The traffic changes the checks call for: a copy in traffic with `FALL` failed checks goes out, unless it is the last
 * copy of its part in traffic (a crowd must never empty the pool); a copy out as `failing` with `RISE` passing checks
 * comes back. A copy a person held out is never put back here.
 */
export function trafficMoves(copies: readonly CopyInTraffic[]): TrafficMove[] {
	const moves: TrafficMove[] = [];
	const inTraffic = new Map<ScalerPart, number>();
	for (const copy of copies) if (!copy.out) inTraffic.set(copy.part, (inTraffic.get(copy.part) ?? 0) + 1);
	for (const copy of copies) {
		if (!copy.out && copy.streak.fails >= FALL) {
			const left = inTraffic.get(copy.part) as number;
			if (left <= 1) continue;
			inTraffic.set(copy.part, left - 1);
			moves.push({
				copy: copy.name,
				part: copy.part,
				direction: 'out',
				why: `${FALL} failed checks in a row (${copy.streak.fails} so far)`,
			});
		} else if (copy.out?.kind === 'failing' && copy.streak.passes >= RISE) {
			moves.push({ copy: copy.name, part: copy.part, direction: 'in', why: `${RISE} passing checks in a row` });
		}
	}
	return moves;
}
