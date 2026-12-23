import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { AGENT_BACKLOG_MS } from '@saha-textile/release-console-contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { DiskBacklog, NoBacklog, SLOT_MS, TAKEN_EVERY_MS } from './backlog.js';

const HOUR = 60 * 60_000;
/** 6 Dec 2026, 09:00 UTC. */
const T9 = Date.parse('2026-12-06T09:00:00.000Z');
const frame = (seq: number, at: number) => ({ seq, at, envelope: { frame: JSON.stringify({ seq }), sig: 'x' } });

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function folder(): string {
	const dir = mkdtempSync(join(tmpdir(), 'agent-backlog-'));
	dirs.push(dir);
	return dir;
}
const files = (dir: string) => readdirSync(join(dir, 'frames')).sort();
const seqs = (b: DiskBacklog, after = 0, before = Number.POSITIVE_INFINITY, limit = 1000) =>
	b.between(after, before, limit).map((f) => f.seq);

describe('the agent’s durable backlog', () => {
	it('keeps the first frame of every 30 seconds, one file per hour, and hands them back oldest first', () => {
		const dir = folder();
		let now = T9;
		const b = new DiskBacklog(dir, () => now);
		expect(b.nextSeq).toBe(0);
		expect(b.taken).toBe(0);
		expect(seqs(b)).toEqual([]);
		// Every 2 s for a minute: two kept.
		for (let i = 0; i < 30; i++) b.keep(frame(i, T9 + i * 2000));
		expect(seqs(b)).toEqual([0, 15]);
		// The open hour's file is read again after a new frame lands in it.
		b.keep(frame(30, T9 + 2 * SLOT_MS));
		expect(seqs(b)).toEqual([0, 15, 30]);
		// A new hour closes the last one, compressed, and both read back.
		now = T9 + HOUR;
		b.keep(frame(31, T9 + HOUR + 5000));
		expect(files(dir)).toEqual(['2026-12-06T09.jsonl.gz', '2026-12-06T10.jsonl']);
		expect(gunzipSync(readFileSync(join(dir, 'frames', '2026-12-06T09.jsonl.gz'))).toString()).toContain(
			'"seq":30',
		);
		expect(seqs(b)).toEqual([0, 15, 30, 31]);
		// After, before and limit, each one strict.
		expect(seqs(b, T9, T9 + HOUR + 5000)).toEqual([15, 30]);
		expect(seqs(b, T9 + 2 * SLOT_MS)).toEqual([31]);
		expect(seqs(b, 0, T9 + 1)).toEqual([0]);
		expect(seqs(b, 0, Number.POSITIVE_INFINITY, 2)).toEqual([0, 15]);
		// An hour wholly before `after`, or from `before` on, is not read.
		expect(seqs(b, T9 + HOUR, Number.POSITIVE_INFINITY)).toEqual([31]);
		expect(seqs(b, 0, T9)).toEqual([]);
		// A frame from an older 30 seconds (a clock set back) is not kept.
		b.keep(frame(32, T9));
		expect(seqs(b)).toEqual([0, 15, 30, 31]);
	});

	it('goes on after a restart: numbers past the kept frames, the same hour’s file, and what the console took', () => {
		const dir = folder();
		let now = T9;
		const first = new DiskBacklog(dir, () => now);
		first.keep(frame(7, T9 + 1000));
		first.take(T9 + 1000);
		const again = new DiskBacklog(dir, () => now);
		expect(again.nextSeq).toBe(8);
		expect(again.taken).toBe(T9 + 1000);
		// The same 30 seconds is not kept twice; the next one goes into the same open file.
		again.keep(frame(8, T9 + 2000));
		again.keep(frame(9, T9 + SLOT_MS));
		expect(files(dir)).toEqual(['2026-12-06T09.jsonl']);
		expect(seqs(again)).toEqual([7, 9]);
		// A restart after the hour is over: the old file is closed with the next frame.
		now = T9 + 3 * HOUR;
		const later = new DiskBacklog(dir, () => now);
		later.keep(frame(10, now));
		expect(files(dir)).toEqual(['2026-12-06T09.jsonl.gz', '2026-12-06T12.jsonl']);
		// A restart with only closed hours on the disk.
		rmSync(join(dir, 'frames', '2026-12-06T12.jsonl'));
		expect(new DiskBacklog(dir, () => now).nextSeq).toBe(10);
	});

	it('lets go of hours past 7 days, and of the oldest hours past its size cap', () => {
		const dir = folder();
		let now = T9;
		const b = new DiskBacklog(dir, () => now);
		b.keep(frame(1, T9));
		now = T9 + HOUR;
		b.keep(frame(2, now));
		now = T9 + AGENT_BACKLOG_MS + 2 * HOUR;
		b.keep(frame(3, now));
		expect(seqs(b)).toEqual([3]);
		const small = folder();
		// About 85 bytes an hour once compressed: room for one closed hour.
		const capped = new DiskBacklog(small, () => now, 120);
		capped.keep(frame(4, now));
		now += HOUR;
		capped.keep(frame(5, now));
		now += HOUR;
		capped.keep(frame(6, now));
		expect(seqs(capped)).toEqual([5, 6]);
	});

	it('writes down what the console took at most every 30 s, and at once when asked', () => {
		const dir = folder();
		let now = T9;
		const b = new DiskBacklog(dir, () => now);
		const written = () => Number(readFileSync(join(dir, 'taken'), 'utf8'));
		b.take(T9 - 5000);
		expect(written()).toBe(T9 - 5000);
		b.take(T9 - 4000);
		expect(written()).toBe(T9 - 5000);
		// Older than what it holds: nothing changes.
		b.take(T9 - 9000);
		expect(b.taken).toBe(T9 - 4000);
		now += TAKEN_EVERY_MS;
		b.take(T9 - 3000);
		expect(written()).toBe(T9 - 3000);
		b.take(T9 - 2000);
		b.flush();
		expect(written()).toBe(T9 - 2000);
		// A damaged file reads as nothing taken.
		writeFileSync(join(dir, 'taken'), 'not a time');
		expect(new DiskBacklog(dir, () => now).taken).toBe(0);
	});

	it('skips what it cannot read, and never stops the agent when the disk cannot be written', () => {
		const dir = folder();
		mkdirSync(join(dir, 'frames'));
		const good = JSON.stringify(frame(3, T9 + 1000));
		writeFileSync(
			join(dir, 'frames', '2026-12-06T09.jsonl'),
			`${good}\nnot json\n{"seq":"x"}\n{"seq":4,"at":${T9 + 40_000},"envelope":{"fr`,
		);
		// Not an hour file: never read.
		writeFileSync(join(dir, 'frames', 'notes.txt'), 'x');
		const b = new DiskBacklog(dir, () => T9 + 50_000);
		expect(seqs(b)).toEqual([3]);
		expect(b.nextSeq).toBe(4);
		// A folder where an hour's file should be: read as empty, left for the next tidy.
		mkdirSync(join(dir, 'frames', '2026-12-06T08.jsonl'));
		const odd = new DiskBacklog(dir, () => T9 + 2 * HOUR);
		expect(seqs(odd)).toEqual([3]);
		odd.keep(frame(5, T9 + 2 * HOUR));
		expect(existsSync(join(dir, 'frames', '2026-12-06T08.jsonl'))).toBe(true);
		// A backlog folder inside a file: nothing can be made, kept, read or written down.
		const file = join(folder(), 'plain-file');
		writeFileSync(file, 'x');
		const broken = new DiskBacklog(join(file, 'backlog'), () => T9);
		broken.keep(frame(1, T9));
		broken.take(T9);
		broken.flush();
		expect(broken.between(0, Number.POSITIVE_INFINITY, 5)).toEqual([]);
		expect(broken.nextSeq).toBe(0);
	});

	it('keeps nothing when there is no disk, yet remembers what the console took', () => {
		const none = new NoBacklog();
		none.take(5);
		none.take(3);
		none.flush();
		expect(none.taken).toBe(5);
		expect(none.between()).toEqual([]);
	});
});
