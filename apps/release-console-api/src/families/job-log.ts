import type { JobLogFigures } from '@saha-textile/release-console-contracts';

/** A line GitHub prints with its time: `2026-12-05T19:59:17.8567936Z text`. */
const STAMPED = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d+)?Z ?(.*)$/;
// The terminal's colour codes, written as the escape character's code so the pattern holds no control character.
const COLOURS = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
/**
 * An error line: GitHub's own `##[error]`, a test runner's FAIL, pnpm's ELIFECYCLE and npm's ERR!, a ✖, an
 * `Error:` or a TypeScript error. Case matters, so "0 failed" and "no errors" stay plain lines.
 */
const ERROR = /##\[error\]|(?:^|\s)FAIL\s|ERR!|ELIFECYCLE|✖|\bError:|\berror TS\d+/;
const MINUTE = 60_000;
/** The most minutes a log is drawn in (GitHub's own runners stop a job after six hours). */
const MAX_MINUTES = 24 * 60;

export interface JobStep {
	name: string;
	started_at?: string | null;
	completed_at?: string | null;
}

/** Whether a log line (its time taken off) is an error. */
export const isErrorLine = (text: string): boolean => ERROR.test(text);

/**
 * A finished job's log as the Job logs picture draws it (round of 7 Dec, G-02): every line counted in its minute (a
 * line without its own time belongs to the line before), the errors among them, and each error line with the step
 * that was running when it was written.
 */
export function jobLogFigures(
	text: string,
	steps: JobStep[],
	run: { number: number; conclusion: string },
	fallbackStep: string,
): JobLogFigures {
	const lines: { at: number; text: string }[] = [];
	let at: number | null = null;
	for (const raw of text.split('\n')) {
		const clean = raw.replace(COLOURS, '').replace(/\r$/, '');
		const m = STAMPED.exec(clean);
		if (m) at = Date.parse(`${m[1] as string}Z`);
		if (at === null || (!m && !clean.trim())) continue;
		lines.push({ at, text: m ? (m[2] as string) : clean });
	}
	const spans = steps.map((s) => ({
		name: s.name,
		from: s.started_at ? Date.parse(s.started_at) : NaN,
		to: s.completed_at ? Date.parse(s.completed_at) + 1000 : Infinity,
	}));
	const stepAt = (t: number) =>
		spans.filter((s) => Number.isFinite(s.from) && s.from <= t && t <= s.to).at(-1)?.name ?? fallbackStep;
	// The minutes from the earliest line's to the latest's (a line may be stamped out of order), a day at most: a
	// line past the day counts in the last minute.
	let lo = Infinity;
	let hi = -Infinity;
	for (const l of lines) {
		const m = Math.floor(l.at / MINUTE);
		if (m < lo) lo = m;
		if (m > hi) hi = m;
	}
	const count = lines.length ? Math.min(MAX_MINUTES, hi - lo + 1) : 0;
	const bins = Array.from({ length: count }, (_, i) => ({ t: (lo + i) * MINUTE, lines: 0, errors: 0 }));
	const errors: JobLogFigures['errors'] = [];
	for (const l of lines) {
		const bin = bins[Math.min(count - 1, Math.floor(l.at / MINUTE) - lo)] as (typeof bins)[number];
		bin.lines += 1;
		if (!isErrorLine(l.text)) continue;
		bin.errors += 1;
		errors.push({ step: stepAt(l.at), at: new Date(l.at).toISOString(), text: l.text.trim() });
	}
	return { run: run.number, conclusion: run.conclusion, lines: lines.length, bins, errors };
}
