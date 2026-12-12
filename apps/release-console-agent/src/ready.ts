/**
 * How long a container's last restart took (round-7 brief Q12 A: "The shop pauses while mongo restarts (about N s)"),
 * from Docker's own times in its facts (`/containers/{id}/json`): from its stop (`State.FinishedAt`, when it stopped
 * just before this start) or else its start (`State.StartedAt`, a container made new), to its first passing health
 * check after that start (`State.Health.Log`), or to its start when it has no health check.
 *
 * Docker keeps a container's last five checks only. The first passing one after the start is known for sure while the
 * list still reaches back before the start, or holds fewer than five; once that moment is measured the agent keeps it
 * (by the container and its start) until the container starts again.
 */

/** Docker keeps this many health checks of a container (moby's maxLogEntries). */
export const HEALTH_LOG_KEPT = 5;
/** A stop longer than this before the start is not the same restart (the container sat stopped). */
export const STOP_GAP_MS = 10 * 60_000;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const time = (v: unknown): number | null => {
	if (typeof v !== 'string' || v.startsWith('0001')) return null;
	const t = Date.parse(v);
	return Number.isFinite(t) ? t : null;
};

/** One container's measured restart: its start's time, and the seconds it took. */
export interface Ready {
	started: string;
	seconds: number;
}

/** The seconds a container's last restart took, from its facts; null while it cannot be known (yet). */
export function readySeconds(facts: unknown): Ready | null {
	const state = obj(obj(facts)['State']);
	const startedAt = state['StartedAt'];
	const started = time(startedAt);
	if (started === null || state['Running'] !== true) return null;
	const stopped = time(state['FinishedAt']);
	const from = stopped !== null && stopped <= started && started - stopped <= STOP_GAP_MS ? stopped : started;
	let ready = started;
	const health = state['Health'];
	if (health !== undefined && health !== null) {
		const log = obj(health)['Log'];
		const checks = (Array.isArray(log) ? log : [])
			.map((e) => ({ start: time(obj(e)['Start']), end: time(obj(e)['End']), ok: obj(e)['ExitCode'] === 0 }))
			.filter((c): c is { start: number; end: number; ok: boolean } => c.start !== null && c.end !== null)
			.sort((a, b) => a.start - b.start);
		const whole = checks.length < HEALTH_LOG_KEPT || (checks[0] as { start: number }).start < started;
		const first = checks.find((c) => c.start >= started && c.ok);
		if (!whole || !first) return null;
		ready = first.end;
	}
	return { started: startedAt as string, seconds: Math.max(0, Math.round((ready - from) / 1000)) };
}

/** What the agent keeps between frames: each container's measured restart, by its id. */
export class ReadyMemory {
	private kept = new Map<string, Ready>();
	private next = new Map<string, Ready>();

	/** The container's last restart in seconds: measured now, or kept from when it was (the same start). */
	of(id: string, facts: unknown): number | null {
		const startedAt = obj(obj(facts)['State'])['StartedAt'];
		const kept = this.kept.get(id);
		const r = kept && kept.started === startedAt ? kept : readySeconds(facts);
		if (r === null) return null;
		this.next.set(id, r);
		return r.seconds;
	}

	/** A frame is done: only its containers' measures are kept. */
	turn(): void {
		this.kept = this.next;
		this.next = new Map();
	}
}
