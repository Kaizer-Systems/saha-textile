import { describe, expect, it } from 'vitest';

import { afterBatch, FEWEST_ROWS, FIRST_PACE, MOST_ROWS, nextTryMs, roomMissing, type ImportPace } from '../src/index';
import { chance } from './file-import-made-files';

const GB = 1024 ** 3;

describe('the pace of an import', () => {
	it('grows at most double while a batch is quick, and up to 1,000 rows', () => {
		let pace: ImportPace = FIRST_PACE;
		const sizes = [pace.rows];
		for (let batch = 0; batch < 8; batch += 1) {
			pace = afterBatch(pace, { rows: pace.rows, tookMs: pace.rows / 10, lookMs: 1 });
			sizes.push(pace.rows);
		}
		expect(sizes).toEqual([20, 40, 80, 160, 320, 640, 1000, 1000, 1000]);
		expect(pace.restMs).toBe(0);
	});

	it('takes fewer rows at once after a slow batch, never below 20', () => {
		const pace = { rows: 800, usualMs: 2, restMs: 0 };
		expect(afterBatch(pace, { rows: 800, tookMs: 1000, lookMs: 1 })).toMatchObject({ rows: 200, restMs: 0 });
		expect(afterBatch(pace, { rows: 800, tookMs: 60_000, lookMs: 1 }).rows).toBe(FEWEST_ROWS);
		// A batch of one row, taken singly, says as little as one of no time at all.
		expect(afterBatch(pace, { rows: 1, tookMs: 0, lookMs: 1 }).rows).toBe(FEWEST_ROWS);
	});

	it('rests while the database is busy: as long as the batch took, then double, up to 5 seconds, and goes on', () => {
		const busy = (pace: ImportPace) => afterBatch(pace, { rows: 100, tookMs: 300, lookMs: 51 });
		let pace = busy({ rows: 100, usualMs: 1, restMs: 0 });
		const rests = [pace.restMs];
		for (let more = 0; more < 6; more += 1) {
			pace = busy(pace);
			rests.push(pace.restMs);
		}
		expect(rests).toEqual([300, 600, 1200, 2400, 4800, 5000, 5000]);
		expect(pace.usualMs).toBe(1);
		expect(afterBatch(pace, { rows: 100, tookMs: 100, lookMs: 50 }).restMs).toBe(0);
		// The batch itself took more than three times its usual time.
		expect(afterBatch({ rows: 100, usualMs: 1, restMs: 0 }, { rows: 100, tookMs: 301, lookMs: 1 }).restMs).toBe(
			301,
		);
		const quick = afterBatch({ rows: 100, usualMs: 1, restMs: 0 }, { rows: 100, tookMs: 300, lookMs: 1 });
		expect(quick.restMs).toBe(0);
		expect(quick.usualMs).toBeCloseTo(1.2);
	});

	it('stays within its bounds whatever happens', () => {
		const next = chance(2027);
		let pace: ImportPace = FIRST_PACE;
		for (let batch = 0; batch < 20_000; batch += 1) {
			pace = afterBatch(pace, { rows: 1 + next(pace.rows), tookMs: next(20_000), lookMs: next(120) });
			expect(pace.rows).toBeGreaterThanOrEqual(FEWEST_ROWS);
			expect(pace.rows).toBeLessThanOrEqual(MOST_ROWS);
			expect(pace.restMs).toBeGreaterThanOrEqual(0);
			expect(pace.restMs).toBeLessThanOrEqual(5_000);
			expect(Number.isInteger(pace.rows)).toBe(true);
		}
	});

	it('keeps a sixth of the disk free, and 5 GB at least', () => {
		const left = { toKeep: 1 * GB, toWrite: 2 * GB };
		const taken = { roomBytes: 2 * GB, fileBytes: 1 * GB };
		// 3 GB of the file are still to come, at 2 bytes each, half as much again: 9 GB. A sixth of 90 GB stays free: 15.
		expect(roomMissing({ totalBytes: 90 * GB, usedBytes: 66 * GB }, left, taken)).toBe(0);
		expect(roomMissing({ totalBytes: 90 * GB, usedBytes: 67 * GB }, left, taken)).toBe(1 * GB);
		// On a small disk 5 GB.
		expect(roomMissing({ totalBytes: 20 * GB, usedBytes: 7 * GB }, left, taken)).toBe(1 * GB);
		// Nothing is known of the rows yet: eight times the file.
		const unknown = { roomBytes: 0, fileBytes: 0 };
		expect(roomMissing({ totalBytes: 20 * GB, usedBytes: 15 * GB }, { toKeep: 1000, toWrite: 1000 }, unknown)).toBe(
			24_000,
		);
	});

	it('looks again after 5 seconds, then later and later, a minute at most', () => {
		expect([1, 2, 3, 4, 5, 6, 1000].map(nextTryMs)).toEqual([5, 10, 20, 40, 60, 60, 60].map((s) => s * 1000));
	});
});
