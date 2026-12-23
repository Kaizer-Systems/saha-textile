import { z } from 'zod';

/**
 * The page queue (droplet brief, tuning; load-test finding L-07). A copy of the shop draws its pages on one thread, and
 * each page in progress holds its HTML and data in memory. With nothing limiting them, a crowd started more pages than
 * the copy could finish, every page slowed down together, and the copy ran out of memory and crashed with every page in
 * progress lost. Now at most `atOnce` pages are drawn at once; the next requests wait in a short queue, first come first
 * served, and past the queue's length or its longest wait the shop answers 503 with `Retry-After`, so a crowd slows
 * pages down instead of crashing copies (and Nginx can send the shopper to another copy).
 */

/** The defaults, measured on 16 Dec 2026 (see the developer portal's shop page server page). */
export const PAGE_QUEUE_DEFAULTS = {
	atOnce: 6,
	length: 24,
	waitMs: 10_000,
	retryAfterS: 5,
} as const;

/** An unset or empty variable takes its default; anything else must be a whole number in range. */
const count = (min: number, max: number, fallback: number) =>
	z.preprocess(
		(value) => (value === '' ? undefined : value),
		z.coerce.number().int().min(min).max(max).default(fallback),
	);

const SETTINGS = z.object({
	ST_PAGE_QUEUE: z.preprocess((value) => (value === '' ? undefined : value), z.enum(['on', 'off']).default('on')),
	ST_PAGE_DRAWS_AT_ONCE: count(1, 256, PAGE_QUEUE_DEFAULTS.atOnce),
	ST_PAGE_QUEUE_LENGTH: count(0, 10_000, PAGE_QUEUE_DEFAULTS.length),
	ST_PAGE_QUEUE_WAIT_MS: count(100, 120_000, PAGE_QUEUE_DEFAULTS.waitMs),
	ST_PAGE_RETRY_AFTER_S: count(1, 3600, PAGE_QUEUE_DEFAULTS.retryAfterS),
});

export interface PageQueueSettings {
	/** Pages drawn at once by this copy. */
	atOnce: number;
	/** Requests that may wait for a turn; 0 turns every request past `atOnce` away at once. */
	length: number;
	/** The longest a request waits for its turn before it is turned away. */
	waitMs: number;
	/** The `Retry-After` of a turned-away request, in seconds. */
	retryAfterS: number;
}

/** The settings from the environment, or null when the queue is switched off. A wrong value stops the start. */
export function pageQueueSettings(env: Record<string, string | undefined> = process.env): PageQueueSettings | null {
	const parsed = SETTINGS.safeParse(env);
	if (!parsed.success) throw new Error(`Page queue settings are wrong: ${z.prettifyError(parsed.error)}`);
	const settings = parsed.data;
	if (settings.ST_PAGE_QUEUE === 'off') return null;
	return {
		atOnce: settings.ST_PAGE_DRAWS_AT_ONCE,
		length: settings.ST_PAGE_QUEUE_LENGTH,
		waitMs: settings.ST_PAGE_QUEUE_WAIT_MS,
		retryAfterS: settings.ST_PAGE_RETRY_AFTER_S,
	};
}

/** What became of a request: its page is drawn, it is turned away, or the visitor left while it waited. */
export type Turn = 'draw' | 'busy' | 'gone';

/** One request's place: `turn` settles once; `leave()` when its answer is done or its visitor has gone. */
export interface Ticket {
	readonly turn: Promise<Turn>;
	leave(): void;
}

/** A request's place: drawing, waiting for a turn, or done (turned away, gone or finished). */
class Place {
	state: 'drawing' | 'waiting' | 'done' = 'done';
	timer: ReturnType<typeof setTimeout> | undefined;
	readonly turn: Promise<Turn>;
	/** Set by the promise's executor, which runs at once. */
	settle: (turn: Turn) => void;

	constructor() {
		this.turn = new Promise<Turn>((resolve) => (this.settle = resolve));
	}
}

/** The counts the shop's log reports while it turns requests away. */
export interface PageQueueCounts {
	drawing: number;
	waiting: number;
	turnedAway: number;
}

export class PageQueue {
	private drawing = 0;
	private turnedAway = 0;
	private readonly waiting: Place[] = [];

	constructor(readonly settings: PageQueueSettings) {}

	counts(): PageQueueCounts {
		return { drawing: this.drawing, waiting: this.waiting.length, turnedAway: this.turnedAway };
	}

	/** Takes a turn now, a place in the queue, or nothing when the queue is full. */
	enter(): Ticket {
		const place = new Place();
		if (this.drawing < this.settings.atOnce) {
			this.drawing += 1;
			place.state = 'drawing';
			place.settle('draw');
		} else if (this.waiting.length < this.settings.length) {
			place.state = 'waiting';
			place.timer = setTimeout(() => {
				this.unqueue(place);
				this.turnedAway += 1;
				place.settle('busy');
			}, this.settings.waitMs);
			this.waiting.push(place);
		} else {
			this.turnedAway += 1;
			place.settle('busy');
		}
		return { turn: place.turn, leave: () => this.leave(place) };
	}

	/** Its answer is done or its visitor has gone: a waiting place is given up, a turn is handed on. */
	private leave(place: Place): void {
		if (place.state === 'waiting') {
			this.unqueue(place);
			place.settle('gone');
		} else if (place.state === 'drawing') {
			place.state = 'done';
			this.finish();
		}
	}

	/** A page is done: its turn goes to the longest waiting request, if any. */
	private finish(): void {
		const next = this.waiting.shift();
		if (!next) {
			this.drawing -= 1;
			return;
		}
		clearTimeout(next.timer);
		next.state = 'drawing';
		next.settle('draw');
	}

	/** Takes a waiting place out of the queue (only a waiting place is in it). */
	private unqueue(place: Place): void {
		clearTimeout(place.timer);
		place.state = 'done';
		this.waiting.splice(this.waiting.indexOf(place), 1);
	}
}

/** Takes a place in the queue for a request, and gives it up when the request's answer closes. */
export function waitForTurn(
	queue: PageQueue,
	res: { once(event: 'close', listener: () => void): unknown },
): Promise<Turn> {
	const ticket = queue.enter();
	res.once('close', () => ticket.leave());
	return ticket.turn;
}

/** Paths that never wait: health checks, the shop's files and Analog's server routes. */
const NEVER_QUEUED = /^\/(?:health|assets|api)(?:\/|$)/;

/**
 * Whether a request draws a page: every address but health checks, the shop's files (`/assets/…`, and any address
 * whose last part has a file extension other than `.html`, such as `/sitemap.xml`, `/sw.js` or a gift card's `.png`)
 * and Analog's server routes. Static files are answered before any middleware, so this only has to keep the shop's
 * own file answers (sitemap, robots, manifest, gift card files) out of the queue.
 */
export function isPageRequest(url: string): boolean {
	const path = url.split(/[?#]/)[0];
	if (NEVER_QUEUED.test(path)) return false;
	const last = path.slice(path.lastIndexOf('/') + 1);
	return !last.includes('.') || last.endsWith('.html');
}

let shared: PageQueue | null | undefined;

/** This copy's queue, made from the environment on first use; null when switched off. */
export function pageQueue(): PageQueue | null {
	if (shared === undefined) {
		const settings = pageQueueSettings();
		shared = settings ? new PageQueue(settings) : null;
	}
	return shared;
}

/** For tests: forget the queue, so the next use reads the environment again. */
export function resetPageQueue(): void {
	shared = undefined;
}

/** How often, at most, the log says that pages were turned away. */
export const BUSY_LOG_EVERY_MS = 10_000;
let lastLog = 0;
let lastTurnedAway = 0;

/** One log line per `BUSY_LOG_EVERY_MS` while requests are turned away, never one per request. */
export function logTurnedAway(queue: PageQueue, now = Date.now()): void {
	if (now - lastLog < BUSY_LOG_EVERY_MS) return;
	const counts = queue.counts();
	console.warn(
		`page queue: ${counts.turnedAway - lastTurnedAway} page request(s) answered 503 since the last report ` +
			`(drawing ${counts.drawing} of ${queue.settings.atOnce}, waiting ${counts.waiting} of ${queue.settings.length})`,
	);
	lastLog = now;
	lastTurnedAway = counts.turnedAway;
}
