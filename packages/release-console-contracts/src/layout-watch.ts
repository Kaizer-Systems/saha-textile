/**
 * Run › Layout's accepted warnings and a data move's 30-minute watch (round-7 brief, approved 7 Dec 2026, parts B
 * and C), shared by the console (Layout, Fleet, the Live map) and its API (the weekly push, the watch that puts a move
 * back on its own).
 */
import { z } from 'zod';

import type { LayoutFinding } from './layout.js';
import type { LayoutPlanAnswer } from './layout-screen.js';

/** "a", "a and b", "a, b and c". */
const list = (words: readonly string[]): string =>
	words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
/** A sentence's first letter in lower case and its last full stop gone. */
const clause = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1).replace(/\.$/, '');

/**
 * A warning the saved layout accepts in writing, for one server (layouts brief A10: "affected servers carry a small
 * amber accepted warning badge in Fleet and Layout"; D2.2 on the Live map): Layout's chip and line, Fleet's pill, the
 * Live map's box and side panel, and the weekly push.
 */
export interface AcceptedWarning {
	/** The guideline's id (`data-volume`). */
	check: string;
	/** The warning's exact words, as the plan printed them and the layout file accepts them. */
	warning: string;
	/** When it was accepted, YYYY-MM-DD. */
	date: string;
	reason: string;
	by: string;
	/** How it ends (B-D3): "on its own, once a volume is attached". */
	ends: string;
	/** The server's parts the warning names (the Live map's box): ['mongo', 'redis', 'search']. */
	parts: string[];
	/** The warning in the pictures' short words (Fleet's hover, the Live map's panel). */
	what: string;
	/** The server it is drawn on. */
	server: string;
}

/** How each warning ends, and its words now (B-D1's line), from the plan's own wording. */
const ACCEPTED: Record<
	string,
	{ ends: string; what?: (parts: string[]) => string; now?: (parts: string[]) => string }
> = {
	'data-volume': {
		ends: 'on its own, once a volume is attached',
		what: (parts) => `${list(parts)} with no attached volume`,
		now: (parts) => `${list(parts)} sit on the server’s own disk, with no attached volume`,
	},
	'api-db-same-region': { ends: 'on its own, once they share a region' },
	'shop-api-same-region': { ends: 'on its own, once they share a region' },
	'console-with-shop': { ends: 'on its own, once the console runs apart from the shop' },
	'server-memory': { ends: 'on its own, once its parts fit its memory' },
	'copies-one': { ends: 'on its own, once there are two copies again' },
};

/** A word of its own in a finding's words (a server or a part name). */
const named = (wording: string, word: string): boolean =>
	new RegExp(`(^|[^a-z0-9-])${word.replace(/-/g, '\\-')}([^a-z0-9-]|$)`).test(wording);
/** A part named in a finding's words; the API and the shop as copies-one writes them. */
const namesPart = (wording: string, part: string): boolean =>
	named(wording, part) ||
	(part === 'api' && wording.includes('the API')) ||
	(part === 'shop' && wording.includes('the shop'));

/**
 * Each server's warnings the saved layout accepts in writing, from the plan of the branch's layout file: a warning
 * counts only while the layout still breaks the guideline (the plan finds it, with its acceptance), so the badge goes
 * everywhere at once when it no longer applies, and a warning that comes back must be accepted again (the plan stops
 * on an acceptance that ended). A warning that names no server (one copy of the API) is drawn on each server running
 * that part.
 */
export function acceptedWarningsOf(answer: LayoutPlanAnswer | null): Map<string, AcceptedWarning[]> {
	const out = new Map<string, AcceptedWarning[]>();
	const layout = answer?.layout;
	for (const f of answer?.plan?.findings ?? []) {
		if (f.level !== 'warn' || !f.accepted || !layout) continue;
		const all = Object.entries(layout.servers);
		const servers = all.filter(([s]) => named(f.wording, s)).map(([s]) => s);
		const on = all.filter(([s, x]) =>
			servers.length ? servers.includes(s) : x.parts.some((p) => namesPart(f.wording, p)),
		);
		for (const [server, x] of on) {
			const mentioned = x.parts.filter((p) => namesPart(f.wording, p));
			const parts: string[] = mentioned.length ? mentioned : [...x.parts];
			out.set(server, [...(out.get(server) ?? []), acceptedOf(f, f.accepted, parts, server)]);
		}
	}
	return out;
}

function acceptedOf(
	f: LayoutFinding,
	a: NonNullable<LayoutFinding['accepted']>,
	parts: string[],
	server: string,
): AcceptedWarning {
	const words = ACCEPTED[f.check];
	return {
		check: f.check,
		warning: f.wording,
		date: a.date,
		reason: a.reason,
		by: a.by,
		ends: words?.ends ?? 'on its own, once the layout meets the guideline',
		parts,
		what:
			words?.what?.(parts) ??
			clause(f.wording)
				.replace(/ would be /, ' ')
				.replace(/ would /, ' '),
		server,
	};
}

/** "7 Dec" from 2026-12-07. */
export function dayMonth(date: string): string {
	return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', {
		day: 'numeric',
		month: 'short',
		timeZone: 'UTC',
	});
}

/** The chip's and the pill's hover (B-D1, B-D2): "mongo, redis and search with no attached volume · accepted 7 Dec". */
export const acceptedTitle = (a: AcceptedWarning): string => `${a.what} · accepted ${dayMonth(a.date)}`;

/**
 * The server card's line (B-D1): "Accepted in writing on 7 Dec: mongo, redis and search sit on the server’s own disk,
 * with no attached volume. Reason: “Staging keeps its data on the droplet until launch.” It ends on its own once a
 * volume is attached."
 */
export function acceptedLine(a: AcceptedWarning): string {
	const now =
		ACCEPTED[a.check]?.now?.(a.parts) ??
		clause(a.warning)
			.replace(/ would be /, ' are ')
			.replace(/ would /, ' ');
	const reason = /[.!?]$/.test(a.reason) ? a.reason : `${a.reason}.`;
	return `Accepted in writing on ${dayMonth(a.date)}: ${now}. Reason: “${reason}” It ends ${a.ends.replace(', ', ' ')}.`;
}

/* ---------- C · the 30-minute watch after a data move's switch ---------- */

/** How long the watch runs after the switch (layouts brief A6, move-part.sh MOVE_WATCH_SECONDS). */
export const MOVE_WATCH_MINUTES = 30;

/**
 * How much there must be since the switch before a share can be judged (owner, 12 Dec, msg 68: "Yes, add minimums"):
 * errors need this many requests, job failures this many finished jobs in the counted queues. Below it a line shows its
 * figures with "too few to judge" and no verdict, so it can never put a move back.
 */
export const MOVE_WATCH_LEAST_REQUESTS = 200;
export const MOVE_WATCH_LEAST_JOBS = 20;

/** Words for a line below its minimum: its chip, and its hover's first sentence. */
export const tooFew = (have: number, least: number, what: string): string =>
	`Too few to judge: ${have} ${what} since the switch, at least ${least} needed.`;

/** The four lines, in the pictures' order, with each one's floor (round-7 brief, "What the screens show, and when"). */
export const MOVE_WATCH_LINES = [
	{ key: 'errors', name: 'Errors (5xx)', up: 'errors up', floor: 0.01 },
	{ key: 'slow', name: 'Slow queries (over 100 ms)', up: 'slow queries up', floor: 10 },
	{ key: 'failures', name: 'Job failures', up: 'job failures up', floor: 0.05 },
	{ key: 'waiting', name: 'Jobs waiting', up: 'jobs waiting up', floor: 100 },
] as const;
export type MoveWatchKey = (typeof MOVE_WATCH_LINES)[number]['key'];

/**
 * Worse: at least twice the hour before AND over its floor; higher: it grew, but is not worse; else the same. A line
 * with no figure on either side has no verdict (the kit's "—").
 */
export function watchVerdict(
	since: number | null,
	before: number | null,
	floor: number,
): 'same' | 'higher' | 'worse' | 'none' {
	if (since === null || before === null) return 'none';
	if (since >= before * 2 && since > floor) return 'worse';
	return since > before ? 'higher' : 'same';
}

/** One line of the watch: its words since the switch and in the hour before, and its verdict. */
export const layoutWatchLineSchema = z.object({
	key: z.enum(['errors', 'slow', 'failures', 'waiting']),
	name: z.string(),
	/** "0.04%", "2", "0 of 96", "3", or "—" without a figure. */
	since: z.string(),
	/** "0.05%", "3 per half hour", "1 of 210 per half hour", "4 on average", or "—". */
	before: z.string(),
	verdict: z.enum(['same', 'higher', 'worse', 'none']),
	/** What the line counts, on hover (job failures: which queues are counted, which are left out and why). */
	hover: z.string().nullable().default(null),
	/** Below its minimum since the switch (errors, job failures): "too few to judge", never a verdict. */
	few: z.boolean().default(false),
});
export type LayoutWatchLine = z.infer<typeof layoutWatchLineSchema>;

/**
 * The shop's queues whose finished jobs stay long enough for the console's minutely readings of /ops/jobs to count
 * them, each with how many it keeps (packages/adapters-queue-bullmq: media keeps completed jobs a day, up to 2,000).
 * Job failures are counted from these only: a queue that drops completed jobs within a minute (documents, 60 seconds)
 * has completions the readings never see, so its failure share would read high and could put a good move back.
 */
export const JOB_QUEUES_COUNTED: Readonly<Record<string, { keeps: number }>> = {
	'saha-textile-media': { keeps: 2000 },
};

/** A queue's short name in the console's words: `saha-textile-media` → `media`. */
export const queueWords = (queue: string): string => queue.replace(/^saha-textile-/, '');

/**
 * The job failures line's hover: which queues it counts, and which it leaves out because their finished jobs are not
 * kept long enough to count (or none counted at all, when the line shows "—"). Null with no queue read.
 */
export function failuresHover(counted: readonly string[], left: readonly string[]): string | null {
	const out = list(left.map(queueWords));
	const why = `${left.length > 1 ? 'their' : 'its'} finished jobs are not kept long enough to count`;
	if (!counted.length)
		return left.length ? `No queue keeps its finished jobs long enough to count failures against: ${out}.` : null;
	return `Counted from ${list(counted.map(queueWords))}${left.length ? `; ${out} left out: ${why}` : ''}.`;
}

/** The watch of the move under way, as the console last read it (every minute for 30 minutes). */
export const layoutWatchSchema = z.object({
	runId: z.number().int(),
	/** When the watch began: the switch had finished. */
	since: z.string(),
	/** Whole minutes of the 30 gone, and left. */
	done: z.number().int().min(0),
	left: z.number().int().min(0),
	lines: z.array(layoutWatchLineSchema),
	readAt: z.string(),
	/** What was worse when the console put the move back on its own ("job failures up"), else null. */
	worse: z.string().nullable(),
	/** When the console asked for the put back. */
	putBackAt: z.string().nullable(),
});
export type LayoutWatch = z.infer<typeof layoutWatchSchema>;

/** "job failures up", "errors and job failures up": the worse lines in one phrase. */
export function worseWords(lines: readonly Pick<LayoutWatchLine, 'key' | 'verdict'>[]): string | null {
	const worse = MOVE_WATCH_LINES.filter((l) => lines.some((x) => x.key === l.key && x.verdict === 'worse'));
	if (!worse.length) return null;
	return `${list(worse.map((l) => l.up.replace(/ up$/, '')))} up`;
}
