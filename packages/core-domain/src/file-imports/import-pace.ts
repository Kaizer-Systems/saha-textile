/**
 * How large the next batch of an import is, and how long it rests before it: it keeps going without ever being in anybody's
 * way (developer, 31 Dec 2026: "the safe limit you decide keeping a buffer and headroom so that things dont crash or block
 * other unrelated operations but all the while keeping up the import work").
 */

/** A batch is to take about this long, so whoever else waits for the database or the worker waits no longer. */
const AIM_MS = 250;
export const FEWEST_ROWS = 20;
export const MOST_ROWS = 1_000;
/**
 * A batch holds no more of the file than this and one row, whatever its rows. While the file is checked its rows are there
 * several times over (read again, waiting, written, and each of them as text), so this is far less than the worker has.
 */
export const BATCH_BYTES = 2 * 1024 * 1024;
/** One look at the import's own record takes longer than this only when the database is busy. */
const QUICK_LOOK_MS = 50;
/** So does a batch that takes so many times its usual time for each row. */
const TIMES_THE_USUAL = 3;
const LONGEST_REST_MS = 5_000;

export interface ImportPace {
	/** How many rows the next batch takes. */
	readonly rows: number;
	/** What a row usually takes; null before the first batch. */
	readonly usualMs: number | null;
	/** How long to rest before the next batch. */
	readonly restMs: number;
}

export const FIRST_PACE: ImportPace = { rows: FEWEST_ROWS, usualMs: null, restMs: 0 };

/**
 * After a batch: quicker than aimed at, the next is larger, at most double; slower, smaller at once. When the database is
 * busy it rests as long as the batch took, and twice as long each time that goes on, up to 5 seconds. It always goes on
 * after a rest: nothing else can stop it for good.
 */
export function afterBatch(pace: ImportPace, batch: { rows: number; tookMs: number; lookMs: number }): ImportPace {
	const tookMs = Math.max(1, batch.tookMs);
	const aimed = Math.floor(batch.rows * Math.min(2, AIM_MS / tookMs));
	const rows = Math.min(MOST_ROWS, Math.max(FEWEST_ROWS, aimed));
	const perRow = tookMs / batch.rows;
	const busy = batch.lookMs > QUICK_LOOK_MS || (pace.usualMs !== null && perRow > pace.usualMs * TIMES_THE_USUAL);
	if (busy) {
		const restMs = Math.min(LONGEST_REST_MS, pace.restMs ? pace.restMs * 2 : tookMs);
		return { rows, usualMs: pace.usualMs, restMs };
	}
	// What is usual follows slowly, so one odd batch doesn't change it.
	return { rows, usualMs: pace.usualMs === null ? perRow : pace.usualMs * 0.9 + perRow * 0.1, restMs: 0 };
}

const GB = 1024 * 1024 * 1024;
/** What always stays free on the database's disk, for everybody else: a sixth of it, and 5 GB at least. */
const KEPT_FREE = { part: 1 / 6, leastBytes: 5 * GB };
/** What is still to come counts half as much again. */
const TO_BE_SAFE = 1.5;
/** Until the first rows stand: a row of 40 letters takes about 340 bytes kept, and as much again written. */
const TIMES_THE_FILE = 8;

/**
 * How many bytes the database's disk is short of for the rest of an import; 0 when there is room. A database whose disk is
 * full ends itself, so an import waits long before that. `left` is the part of the file whose rows aren't kept yet, and the
 * part not written yet, in bytes of the file; `taken` what the rows kept so far have really taken, for how much of it.
 */
export function roomMissing(
	disk: { readonly totalBytes: number; readonly usedBytes: number },
	left: { readonly toKeep: number; readonly toWrite: number },
	taken: { readonly roomBytes: number; readonly fileBytes: number },
): number {
	const aByte = taken.fileBytes > 0 ? taken.roomBytes / taken.fileBytes : TIMES_THE_FILE;
	const needed = (left.toKeep + left.toWrite) * aByte * TO_BE_SAFE;
	const kept = Math.max(disk.totalBytes * KEPT_FREE.part, KEPT_FREE.leastBytes);
	return Math.max(0, Math.ceil(needed + kept - (disk.totalBytes - disk.usedBytes)));
}

const SECOND = 1_000;
/** How long until the storage or the disk is looked at again: 5 seconds, then double each time, up to a minute; without end. */
export const nextTryMs = (times: number): number => Math.min(60 * SECOND, 5 * SECOND * 2 ** Math.min(times - 1, 4));
