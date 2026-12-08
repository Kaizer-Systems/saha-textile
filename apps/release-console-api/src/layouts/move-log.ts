import { LAYOUT_MOVE_STEPS, type LayoutMoveStep } from '@saha-textile/release-console-contracts';

/**
 * A move's seven steps (layouts brief D6, A6), read from the Deploy workflow's log of `move-part.sh`: each step
 * prints a line that starts with its name ("Check: …", "Back up: …", "Copy: …", "Verify: …", "Switch: …", "Watch:
 * …", "Keep: …"); the switch phase also prints "switch: <server>". GitHub puts a time in front of every line.
 * The script prints server names, steps and counts only, never an address.
 */
const STAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d+)?Z\s?(.*)$/;
const MOVES = /moves ([a-z][a-z0-9-]*) → ([a-z][a-z0-9-]*)\./;

export interface MoveLog {
	steps: LayoutMoveStep[];
	from: string | null;
	to: string | null;
	failure: string | null;
	/** The run ended with the part put back on its old server. */
	putBack: boolean;
}

/**
 * The steps from a log, or from nothing yet (`null`: GitHub gives the log once the job has ended). `running`: the
 * run has not ended, so the last step begun is under way; `failed`: it ended without success, so that step failed.
 */
export function readMoveLog(log: string | null, state: 'running' | 'failed' | 'success'): MoveLog {
	const seen = LAYOUT_MOVE_STEPS.map((s) => ({ key: s.key, name: `${s.word.toLowerCase()}:`, words: '', at: '' }));
	let last = -1;
	let from: string | null = null;
	let to: string | null = null;
	let failure: string | null = null;
	let putBack = false;
	for (const raw of (log ?? '').split('\n')) {
		const stamped = STAMP.exec(raw.trimEnd());
		const time = stamped ? `${String(stamped[1])}Z` : '';
		const text = (stamped ? String(stamped[2]) : raw).trim();
		if (text.startsWith('FAILED: ')) failure = text.slice('FAILED: '.length);
		if (text.startsWith('Putting ')) putBack = true;
		const moves = MOVES.exec(text);
		if (moves && !from) [, from, to] = moves as unknown as [string, string, string];
		const step = seen.find((s) => text.toLowerCase().startsWith(s.name));
		if (!step) continue;
		// A capitalised line is the step's own words; "switch: <server>" only marks when it began.
		if (!step.words && /^[A-Z]/.test(text)) step.words = text;
		step.at ||= time;
		last = Math.max(last, seen.indexOf(step));
	}
	if (state !== 'success' && last < 0) last = 0;
	const steps = seen.map((s, i) => ({
		key: s.key,
		state:
			state === 'success' || i < last
				? ('done' as const)
				: i === last
					? state === 'running'
						? ('now' as const)
						: ('failed' as const)
					: ('todo' as const),
		words: s.words,
		at: s.at || null,
	}));
	return { steps, from, to, failure, putBack };
}
